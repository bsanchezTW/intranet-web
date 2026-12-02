const db = require("../../db");
const policy = require("./vacationPolicy");
const { getStrategy, resolveCountryForUser } = require("./VacationEngine");
const { getCurrentCountry } = require("../../config/country");
const balanceService = require("./vacationBalanceService");
const holidayService = require("./holidayService");
const settingsService = require("./vacationSettingsService");
const {
  VACATION_STATUS,
  VACATION_ACTIVE_STATUSES,
  VACATION_ANNULLABLE_STATUSES,
} = require("../../constants/vacationStatuses");
const { VACATION_CONFIG } = require("../../constants/vacationConfig");
const { VACATION_MESSAGES } = require("../../constants/vacationMessages");
const { toDateOnly, todayInCountry } = require("../../utils/vacationDateUtils");
const areaManager = require("../expenses/areaManager");

function requestBelongsToInstance(request) {
  return !request?.country_code || request.country_code === getCurrentCountry();
}

/**
 * Lógica de solicitudes de vacaciones: creación con validación por país,
 * aprobación transaccional con consumo de saldo, rechazo y cancelación.
 */

async function getRequestById(id) {
  // Con el área actual de la persona: los permisos miden su alcance con ella.
  const { rows } = await db.query(
    `SELECT r.*, u.work_area_id
       FROM vacation_requests r
       LEFT JOIN users u ON u.id = r.user_id
      WHERE r.id = $1`,
    [id],
  );
  return rows[0] || null;
}

/** Solicitudes activas de un usuario (para solapamiento y fraccionamiento). */
async function getActiveRequests(userId, excludeRequestId = null) {
  const params = [userId, VACATION_ACTIVE_STATUSES];
  let sql = `SELECT id, start_date, end_date, business_days, calendar_days, status, vacation_period_id
             FROM vacation_requests
             WHERE user_id = $1 AND status = ANY($2)`;
  if (excludeRequestId) {
    params.push(excludeRequestId);
    sql += ` AND id <> $3`;
  }
  const { rows } = await db.query(sql, params);
  return rows;
}

/**
 * Feriados entre mañana y el inicio: Perú cuenta en días calendario, pero la
 * anticipación recomendada se mide en días hábiles.
 */
async function noticeHolidaysFor(country, start) {
  if (country !== "PE" || !start) return new Set();
  const today = todayInCountry();
  if (start <= today) return new Set();
  return holidayService.getHolidaySet(country, today, start);
}

function vacationConfigForValidation({ allowTrunco = false } = {}) {
  return {
    // Perú: RR.HH. habilitó pedir días truncos del año en curso.
    allowTruncoPE: Boolean(allowTrunco),
    minNoticeDaysCL: VACATION_CONFIG.minNoticeDaysCL,
    minNoticeDaysPE: VACATION_CONFIG.minNoticeDaysPE,
    minLongFractionCL: VACATION_CONFIG.minLongFractionCL,
    suggestedMinFractionDaysPE: VACATION_CONFIG.suggestedMinFractionDaysPE,
  };
}

/**
 * Crea una solicitud (estado pending) tras validar las reglas del país.
 * @returns {{ ok: boolean, errors?: string[], warnings?: string[], request?: object, days?: number }}
 */
async function createRequest({
  userId,
  startDate,
  endDate,
  notes,
  allowPast = false,
  fractionAcknowledged = false,
  policyWarningAck = false,
}) {
  const user = await balanceService.getUserVacationProfile(userId);
  if (!user) return { ok: false, errors: [VACATION_MESSAGES.collaboratorNotFound] };
  if (!user.hire_date) {
    return {
      ok: false,
      errors: [VACATION_MESSAGES.noHireDate],
    };
  }

  const country = resolveCountryForUser(user);
  const strategy = getStrategy(country);

  await balanceService.recalculatePeriods(userId);
  // El historial previo a la intranet se reimputa solo si dejó de cuadrar
  // (p. ej. tras un aniversario que amplía el derecho). Cuesta dos SUM.
  await balanceService.ensureHistoryImputed(userId);
  const allowTrunco = country === "PE" && (await settingsService.allowsTruncoRequests());
  const availableBalance = await balanceService.getAvailableBalance(userId, { allowTrunco });
  const existingActiveRequests = await getActiveRequests(userId);
  const fifoPeriods =
    country === "PE"
      ? (await balanceService.listClaimablePeriodsFifo(userId, undefined, { allowTrunco })).map((p) => ({
          ...p,
          available: balanceService.periodAvailable(p),
        }))
      : null;
  const primaryPeriod =
    country === "PE"
      ? fifoPeriods?.find((p) => p.available > 0.001) || null
      : null;

  const start = toDateOnly(startDate);
  const end = toDateOnly(endDate);
  const holidays =
    strategy.getDayUnit() === "business"
      ? await holidayService.getHolidaySet(country, start, end)
      : new Set();

  const result = strategy.validateRequest({
    user,
    request: { startDate: start, endDate: end },
    holidays,
    availableBalance,
    existingActiveRequests,
    referenceDate: todayInCountry(),
    config: vacationConfigForValidation({ allowTrunco }),
    allowPast,
    primaryPeriod,
    fifoPeriods,
    fractionAcknowledged,
    noticeHolidays: await noticeHolidaysFor(country, start),
  });

  if (!result.valid) {
    return { ok: false, errors: result.errors, warnings: result.warnings || [] };
  }

  const warnings = result.warnings || [];
  if (warnings.length > 0 && !policyWarningAck) {
    return {
      ok: false,
      errors: [VACATION_MESSAGES.policyAckRequired],
      warnings,
      requiresPolicyAck: true,
    };
  }

  const isBusiness = strategy.getDayUnit() === "business";
  const businessDays = isBusiness ? result.days : null;
  const calendarDays = isBusiness ? null : result.days;
  const fractionAckAt =
    country === "PE" && result.requiresFractionAck && fractionAcknowledged
      ? new Date()
      : null;

  // La ficha se copia en la solicitud: si mañana se elimina al colaborador,
  // su historial sigue mostrando de quién era.
  const { rows: areaRows } = await db.query(
    `SELECT w.id, w.area_name
       FROM users u
       LEFT JOIN work_areas w ON w.id = u.work_area_id
      WHERE u.id = $1`,
    [userId],
  );

  // El jefe que da el organigrama queda en la solicitud como dato: quién
  // aprueba lo deciden los permisos en el momento (vacationPolicy). Si no hay
  // jefe disponible no se bloquea: aprueba quien tenga el permiso o, si
  // nadie, el superadmin.
  const area = areaRows[0] && areaRows[0].id != null ? areaRows[0] : null;
  if (!area) return { ok: false, errors: [VACATION_MESSAGES.noArea] };
  const resuelto = await areaManager.resolveApprover(userId, area.id);
  const approver = resuelto.ok ? resuelto : { ok: true, managerId: null, manager: null };

  const { rows } = await db.queryRetryIdCollision(
    `INSERT INTO vacation_requests
       (user_id, country_code, start_date, end_date, business_days, calendar_days,
        status, requester_notes, fraction_ack_at, policy_warning_ack,
        requester_first_name, requester_last_name, requester_email, requester_area_name,
        approver_user_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     RETURNING *`,
    [
      userId,
      country,
      start,
      end,
      businessDays,
      calendarDays,
      VACATION_STATUS.PENDING,
      notes ? String(notes).trim() : null,
      fractionAckAt,
      Boolean(policyWarningAck),
      user.first_name || null,
      user.last_name || null,
      user.email || null,
      area.area_name,
      approver.managerId,
    ],
  );

  return {
    ok: true,
    request: rows[0],
    approver: approver.manager,
    days: result.days,
    warnings,
    notices: result.notices || [],
    accumulationAlert: (await balanceService.getBalanceSummary(userId)).accumulationAlert,
  };
}

/** Días que consume una solicitud según su país. */
function requestDays(request) {
  return request.country_code === "PE"
    ? Number(request.calendar_days || 0)
    : Number(request.business_days || 0);
}

/** Normaliza period_allocations (JSONB / string / null) a array. */
function parsePeriodAllocations(raw) {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Aprueba una solicitud: consume saldo FIFO dentro de una transacción.
 */
async function approveRequest({ requestId, reviewerId, notes }) {
  const client = await db.getClient();
  try {
    await client.query("BEGIN");

    const { rows: lockRows } = await client.query(
      `SELECT * FROM vacation_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    const request = lockRows[0];
    if (!request) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.requestNotFound };
    }
    if (request.status !== VACATION_STATUS.PENDING) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.onlyPendingApprove };
    }
    if (!requestBelongsToInstance(request)) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.requestNotFound };
    }
    // Colaborador eliminado: sus períodos ya no son de nadie, así que no hay
    // saldo que consumir. La solicitud sólo puede rechazarse.
    if (request.user_id == null) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.collaboratorDeleted };
    }

    const days = requestDays(request);
    // Si RR.HH. habilitó el trunco, la aprobación también puede descontar del
    // año en curso. Si lo apagó después de crearse la solicitud, ya no: la
    // aprobación falla por saldo insuficiente y la jefatura la rechaza.
    const allowTrunco =
      request.country_code === "PE" && (await settingsService.allowsTruncoRequests());
    const { firstPeriodId, allocations } = await balanceService.consumeDaysFifo(
      client,
      request.user_id,
      days,
      request.country_code,
      { allowTrunco },
    );

    const { rows: updated } = await client.query(
      `UPDATE vacation_requests
       SET status = $1, reviewed_by = $2, reviewed_at = NOW(),
           reviewer_notes = $3, vacation_period_id = COALESCE($4, vacation_period_id),
           period_allocations = $5::jsonb,
           updated_at = NOW()
       WHERE id = $6
       RETURNING *`,
      [
        VACATION_STATUS.APPROVED,
        reviewerId,
        notes ? String(notes).trim() : null,
        firstPeriodId,
        JSON.stringify(allocations || []),
        requestId,
      ],
    );

    await client.query("COMMIT");
    return { ok: true, request: updated[0] };
  } catch (err) {
    await client.query("ROLLBACK");
    if (/[Ss]aldo insuficiente/.test(err.message)) {
      return { ok: false, error: VACATION_MESSAGES.insufficientToApprove };
    }
    throw err;
  } finally {
    client.release();
  }
}

async function rejectRequest({ requestId, reviewerId, reason }) {
  const request = await getRequestById(requestId);
  if (!request) return { ok: false, error: VACATION_MESSAGES.requestNotFound };
  if (!requestBelongsToInstance(request)) {
    return { ok: false, error: VACATION_MESSAGES.requestNotFound };
  }
  if (request.status !== VACATION_STATUS.PENDING) {
    return { ok: false, error: VACATION_MESSAGES.onlyPendingReject };
  }
  if (!reason || !String(reason).trim()) {
    return { ok: false, error: VACATION_MESSAGES.rejectReasonRequired };
  }

  const { rows } = await db.query(
    `UPDATE vacation_requests
     SET status = $1, reviewed_by = $2, reviewed_at = NOW(),
         reviewer_notes = $3, updated_at = NOW()
     WHERE id = $4 RETURNING *`,
    [VACATION_STATUS.REJECTED, reviewerId, String(reason).trim(), requestId],
  );
  return { ok: true, request: rows[0] };
}

async function cancelRequest({ requestId, userId }) {
  const client = await db.getClient();
  try {
    await client.query("BEGIN");
    const { rows: lockRows } = await client.query(
      `SELECT * FROM vacation_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    const request = lockRows[0];
    if (!request) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.requestNotFound };
    }
    if (String(request.user_id) !== String(userId)) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.cancelOthers };
    }

    const today = todayInCountry();
    if (request.status === VACATION_STATUS.PENDING) {
      // Solo cambia estado.
    } else if (request.status === VACATION_STATUS.APPROVED) {
      if (toDateOnly(request.start_date) <= today) {
        await client.query("ROLLBACK");
        return {
          ok: false,
          error: VACATION_MESSAGES.cancelAlreadyStarted,
        };
      }
      await releaseRequestDays(client, request);
    } else {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.cannotCancel };
    }

    const { rows } = await client.query(
      `UPDATE vacation_requests SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [VACATION_STATUS.CANCELLED, requestId],
    );
    await client.query("COMMIT");
    return { ok: true, request: rows[0] };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

/** Devuelve a sus períodos los días que consumió una solicitud aprobada. */
async function releaseRequestDays(client, request) {
  const storedAllocations = parsePeriodAllocations(request.period_allocations);
  if (storedAllocations.length > 0) {
    await balanceService.releaseAllocations(client, storedAllocations, request.country_code);
  } else {
    // Solicitudes aprobadas antes de period_allocations.
    await balanceService.releaseDays(
      client,
      request.vacation_period_id,
      requestDays(request),
      request.country_code,
    );
  }
}

/**
 * Anulación por RR.HH.: deja sin efecto una solicitud que ya consumió días
 * (aprobada, en curso o completada), aunque ya haya empezado. Devuelve los
 * días a los períodos de los que salieron y guarda quién, cuándo y por qué.
 *
 * La fila no se borra: queda en 'cancelled' con annulled_at, y la ficha la
 * muestra como «Anulada». `userId` (opcional) exige que sea de esa persona:
 * la ruta llega desde su ficha.
 */
async function annulRequest({ requestId, annulledBy, reason, userId = null }) {
  const motivo = reason ? String(reason).trim() : "";
  if (!motivo) return { ok: false, error: VACATION_MESSAGES.annulReasonRequired };

  const client = await db.getClient();
  try {
    await client.query("BEGIN");
    const { rows: lockRows } = await client.query(
      `SELECT * FROM vacation_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    const request = lockRows[0];
    if (
      !request ||
      !requestBelongsToInstance(request) ||
      (userId != null && String(request.user_id) !== String(userId))
    ) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.requestNotFound };
    }
    if (!VACATION_ANNULLABLE_STATUSES.includes(request.status)) {
      await client.query("ROLLBACK");
      return { ok: false, error: VACATION_MESSAGES.cannotAnnul };
    }

    await releaseRequestDays(client, request);

    const { rows } = await client.query(
      `UPDATE vacation_requests
          SET status = $1, annulled_by = $2, annulled_at = NOW(), annul_reason = $3,
              updated_at = NOW()
        WHERE id = $4
        RETURNING *`,
      [VACATION_STATUS.CANCELLED, annulledBy, motivo, requestId],
    );

    // Perú: los bloques 15+15 se rehacen desde las solicitudes vigentes (ya
    // sin esta) y el historial, que puede caber mejor con los días liberados.
    if (request.user_id != null) {
      await balanceService.reimputeHistoricalDays(request.user_id, client);
    }

    await client.query("COMMIT");
    return { ok: true, request: rows[0], previousStatus: request.status };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/** Preview de validación sin persistir (API). */
async function previewRequest({
  userId,
  startDate,
  endDate,
  fractionAcknowledged = false,
}) {
  const user = await balanceService.getUserVacationProfile(userId);
  if (!user || !user.hire_date) {
    return { ok: false, error: VACATION_MESSAGES.incompleteProfile };
  }

  const country = resolveCountryForUser(user);
  const strategy = getStrategy(country);
  const allowTrunco = country === "PE" && (await settingsService.allowsTruncoRequests());
  const availableBalance = await balanceService.getAvailableBalance(userId, { allowTrunco });
  const existingActiveRequests = await getActiveRequests(userId);
  const fifoPeriods =
    country === "PE"
      ? (await balanceService.listClaimablePeriodsFifo(userId, undefined, { allowTrunco })).map((p) => ({
          ...p,
          available: balanceService.periodAvailable(p),
        }))
      : null;
  const primaryPeriod =
    country === "PE"
      ? fifoPeriods?.find((p) => p.available > 0.001) || null
      : null;

  const start = toDateOnly(startDate);
  const end = toDateOnly(endDate);
  const holidays =
    strategy.getDayUnit() === "business"
      ? await holidayService.getHolidaySet(country, start, end)
      : new Set();

  const result = strategy.validateRequest({
    user,
    request: { startDate: start, endDate: end },
    holidays,
    availableBalance,
    existingActiveRequests,
    referenceDate: todayInCountry(),
    config: vacationConfigForValidation({ allowTrunco }),
    primaryPeriod,
    fifoPeriods,
    fractionAcknowledged,
    noticeHolidays: await noticeHolidaysFor(country, start),
  });

  return {
    ok: result.valid,
    days: result.days,
    errors: result.errors,
    warnings: result.warnings || [],
    notices: result.notices || [],
    requiresFractionAck: Boolean(result.requiresFractionAck),
    unit: strategy.getDayUnit(),
    unitLabel:
      strategy.getDayUnit() === "business" ? "días hábiles" : "días calendario",
  };
}

async function listForUser(userId) {
  const { rows } = await db.query(
    `SELECT r.*, rv.first_name AS reviewer_first_name, rv.last_name AS reviewer_last_name,
            an.first_name AS annulled_by_first_name, an.last_name AS annulled_by_last_name
     FROM vacation_requests r
     LEFT JOIN users rv ON rv.id = r.reviewed_by
     LEFT JOIN users an ON an.id = r.annulled_by
     WHERE r.user_id = $1
     ORDER BY r.created_at DESC`,
    [userId],
  );
  return rows;
}

/** ¿Puede `reviewerId` aprobar o rechazar esta solicitud? (vacationPolicy). */
function canReviewRequest(request, reviewerId, { perms } = {}) {
  return policy.puedeRevisar(request, reviewerId, perms);
}

/**
 * Bandeja de quien aprueba: las pendientes que sus permisos alcanzan (sin
 * las propias) y lo último que ya resolvió.
 */
async function listForApprover(approverId, { perms, historyLimit = 50 } = {}) {
  const filtro = policy.pendingFilter(perms, approverId, 3);
  const SELECT = `SELECT r.*,
             COALESCE(u.first_name, r.requester_first_name) AS first_name,
             COALESCE(u.last_name, r.requester_last_name)   AS last_name,
             COALESCE(wa.area_name, r.requester_area_name)  AS area,
             u.work_area_id,
             (r.user_id IS NULL) AS requester_deleted
        FROM vacation_requests r
        LEFT JOIN users u ON u.id = r.user_id
        LEFT JOIN work_areas wa ON wa.id = u.work_area_id`;
  const [pendientes, historial] = await Promise.all([
    db.query(
      `${SELECT}
       WHERE r.country_code = $1 AND r.status = $2 AND ${filtro.clause}
       ORDER BY r.start_date ASC`,
      [getCurrentCountry(), VACATION_STATUS.PENDING, ...filtro.params],
    ),
    db.query(
      `${SELECT}
       WHERE r.country_code = $1 AND r.status <> $2 AND r.reviewed_by = $3
       ORDER BY r.reviewed_at DESC NULLS LAST
       LIMIT $4`,
      [getCurrentCountry(), VACATION_STATUS.PENDING, approverId, historyLimit],
    ),
  ]);
  return { pending: pendientes.rows, history: historial.rows };
}

async function listForAdmin({ workAreaId, status, perms } = {}) {
  const conditions = ["r.country_code = $1"];
  const params = [getCurrentCountry()];
  // Sólo lo que alcanza «Ver solicitudes».
  if (perms) {
    const ver = policy.verFilter(perms, params.length + 1);
    conditions.push(ver.clause);
    params.push(...ver.params);
  }

  if (workAreaId) {
    params.push(workAreaId);
    conditions.push(`u.work_area_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`r.status = $${params.length}`);
  }

  const where = `WHERE ${conditions.join(" AND ")}`;
  // LEFT JOIN: la solicitud de un colaborador eliminado (user_id NULL) sigue
  // en la gestión, con la ficha que se copió al crearla.
  const { rows } = await db.query(
    `SELECT r.*,
            COALESCE(u.first_name, r.requester_first_name) AS first_name,
            COALESCE(u.last_name, r.requester_last_name)   AS last_name,
            COALESCE(u.email, r.requester_email)           AS email,
            u.work_area_id,
            COALESCE(wa.area_name, r.requester_area_name)  AS area,
            (r.user_id IS NULL) AS requester_deleted,
            NULLIF(TRIM(CONCAT_WS(' ', ap.first_name, ap.last_name)), '') AS approver_name
     FROM vacation_requests r
     LEFT JOIN users u ON u.id = r.user_id
     LEFT JOIN work_areas wa ON wa.id = u.work_area_id
     LEFT JOIN users ap ON ap.id = r.approver_user_id
     ${where}
     ORDER BY
       CASE WHEN r.status = 'pending' THEN 0 ELSE 1 END,
       r.start_date ASC`,
    params,
  );
  return rows;
}

async function listApprovedInRange({ startDate, endDate, userId, perms } = {}) {
  const params = [
    toDateOnly(startDate),
    toDateOnly(endDate),
    [VACATION_STATUS.APPROVED, VACATION_STATUS.IN_PROGRESS, VACATION_STATUS.COMPLETED],
    getCurrentCountry(),
  ];
  let sql = `SELECT r.*,
                    COALESCE(u.first_name, r.requester_first_name) AS first_name,
                    COALESCE(u.last_name, r.requester_last_name)   AS last_name,
                    (r.user_id IS NULL) AS requester_deleted
             FROM vacation_requests r
             LEFT JOIN users u ON u.id = r.user_id
             WHERE r.status = ANY($3)
               AND r.start_date <= $2 AND r.end_date >= $1
               AND r.country_code = $4`;
  if (userId) {
    params.push(userId);
    sql += ` AND r.user_id = $${params.length}`;
  }
  // Calendario: sólo a quienes alcanza «Ver el calendario de vacaciones».
  if (perms) {
    const cal = perms.sqlFilter(policy.KEYS.CALENDARIO, { ownerColumn: "r.user_id", areaColumn: "u.work_area_id", firstParam: params.length + 1 });
    params.push(...cal.params);
    sql += ` AND ${cal.clause}`;
  }
  sql += ` ORDER BY r.start_date ASC`;
  const { rows } = await db.query(sql, params);
  return rows;
}

async function runDailyStatusTransitions() {
  const today = todayInCountry();
  const country = getCurrentCountry();
  const toProgress = await db.query(
    `UPDATE vacation_requests SET status = 'in_progress', updated_at = NOW()
     WHERE status = 'approved' AND start_date <= $1 AND end_date >= $1
       AND country_code = $2`,
    [today, country],
  );
  const toCompleted = await db.query(
    `UPDATE vacation_requests SET status = 'completed', updated_at = NOW()
     WHERE status IN ('approved','in_progress') AND end_date < $1
       AND country_code = $2`,
    [today, country],
  );
  return {
    inProgress: toProgress.rowCount || 0,
    completed: toCompleted.rowCount || 0,
  };
}

module.exports = {
  getRequestById,
  getActiveRequests,
  createRequest,
  approveRequest,
  rejectRequest,
  cancelRequest,
  annulRequest,
  previewRequest,
  listForUser,
  listForAdmin,
  listForApprover,
  canReviewRequest,
  listApprovedInRange,
  runDailyStatusTransitions,
  requestDays,
};
