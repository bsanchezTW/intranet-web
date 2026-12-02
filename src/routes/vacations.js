const express = require("express");
const router = express.Router();
const db = require("../db");
const requirePermission = require("../middlewares/requirePermission");
const { denyForbidden } = require("../utils/httpResponses");
const policy = require("../services/vacations/vacationPolicy");
const {
  getStrategy,
  resolveCountryForUser,
} = require("../services/vacations/VacationEngine");
const balanceService = require("../services/vacations/vacationBalanceService");
const requestService = require("../services/vacations/vacationRequestService");
const historyService = require("../services/vacations/vacationHistoryService");
const referenceService = require("../services/vacations/vacationReferenceService");
const profileService = require("../services/vacations/vacationProfileService");
const settingsService = require("../services/vacations/vacationSettingsService");
const reportService = require("../services/vacations/vacationReportService");
const notificationService = require("../services/vacations/vacationNotificationService");
const { excelFileName, sendWorkbook } = require("../services/exports/excelWorkbook");
const {
  mapVacationRequestForView,
  mapVacationPeriodForView,
  mapVacationHistoryForView,
  mapHistoryAuditForView,
} = require("../utils/schemaMappers");
const { nationalIdClientConfig } = require("../utils/nationalId");
const { countryLabel } = require("../constants/vacationStatuses");
const { VACATION_MESSAGES } = require("../constants/vacationMessages");
const { MONTH_NAMES } = require("../constants/vacationHistory");
const {
  toDateOnly,
  addDays,
  parseDateOnly,
  eachDay,
  formatDisplay,
  todayInCountry,
  zonedDateOnly,
} = require("../utils/vacationDateUtils");
const { getTimezone } = require("../config/country");

// ---------- helpers de redirect con flash ----------
// La ruta puede traer "#pestaña": la query va antes del hash para que el
// navegador la lea y la vista abra esa sección.
// ---------------------------------------------------------------------------
// Permisos (vacationPolicy). Todo el módulo exige «Entrar a Vacaciones».
// ---------------------------------------------------------------------------
router.use(requirePermission(policy.KEYS.ACCESO));

const P = policy.KEYS;
const exige = (key) => requirePermission(key);

/** La gestión de RRHH: solicitudes o saldos de otros (alcance más allá de lo propio). */
function requireGestion(req, res, next) {
  if (policy.veGestion(req.perms)) return next();
  return denyForbidden(req, res);
}

/** Área actual de una persona (para medir el alcance de una acción sobre ella). */
async function personaDe(userId) {
  const { rows } = await db.query("SELECT id, work_area_id FROM users WHERE id = $1", [userId]);
  return rows[0] || null;
}

/**
 * Acción sobre la ficha de una persona (/gestion/:userId…): `key` tiene que
 * alcanzarla. Sin eso, 403.
 */
function sobrePersona(key) {
  return async (req, res, next) => {
    try {
      const persona = await personaDe(req.params.userId);
      if (persona && policy.sobrePersona(req.perms, key, persona)) return next();
      return denyForbidden(req, res);
    } catch (err) {
      return next(err);
    }
  };
}

function withQuery(path, query) {
  const [base, hash] = String(path).split("#");
  return `${base}?${query}${hash ? `#${hash}` : ""}`;
}
function redirectOk(res, path, msg) {
  return res.redirect(withQuery(path, `ok=1&msg=${encodeURIComponent(msg)}`));
}
function redirectErr(res, path, msg) {
  return res.redirect(withQuery(path, `error=${encodeURIComponent(msg)}`));
}
function readFlash(req) {
  return {
    success: req.query.ok === "1" ? decodeURIComponent(req.query.msg || VACATION_MESSAGES.defaultSuccess) : null,
    error: req.query.error ? decodeURIComponent(req.query.error) : null,
  };
}

async function logChange(req, action, linkPath) {
  if (!req.session.user || !req.session.user.id) return;
  try {
    await db.query(
      "INSERT INTO change_log (user_id, action, section, link_path) VALUES ($1, $2, $3, $4)",
      [req.session.user.id, action, "Vacaciones", linkPath],
    );
  } catch (err) {
    console.error("[Vacaciones] Error en change_log:", err.message);
  }
}

/**
 * Correos y bitácora que siguen a una solicitud, aprobación o rechazo.
 *
 * Corren después de responder: antes la redirección esperaba a que se
 * leyeran la ficha y el saldo del colaborador (cuatro idas y vueltas a la
 * base, el doble si el pooler obliga a fijar search_path en cada consulta) y
 * recién entonces salía el correo.
 * Así el correo parte apenas termina la operación y la pantalla no lo espera.
 */
function afterResponse(label, task) {
  setImmediate(() => {
    Promise.resolve()
      .then(task)
      .catch((err) => console.error(`[Vacaciones] ${label}:`, err.message || err));
  });
}

/** Último aviso de días vencidos, listo para la vista ("28-09-2026 · Patricia"). */
function reminderForView(row) {
  if (!row) return null;
  return {
    dateFmt: formatDisplay(zonedDateOnly(row.created_at, getTimezone())),
    actorName: [row.actor_first_name, row.actor_last_name].filter(Boolean).join(" ") || null,
  };
}

async function getAreas() {
  const { rows } = await db.query(
    "SELECT id, area_name FROM work_areas ORDER BY area_name ASC",
  );
  return rows;
}

// ==========================================================
// INDEX
// ==========================================================
router.get("/", (req, res) => {
  res.render("RRHH/vacaciones/index", {
    titulo: "Vacaciones",
    user: req.session.user,
    ...readFlash(req),
  });
});

// ==========================================================
// MIS VACACIONES
// ==========================================================
router.get("/mis-vacaciones", async (req, res) => {
  const userId = req.session.user.id;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (profile && profile.hire_date) {
      await balanceService.recalculatePeriods(userId);
      // Mantiene al día el historial previo a la intranet (dos SUM; solo
      // reimputa cuando dejó de cuadrar, p. ej. tras un aniversario).
      await balanceService.ensureHistoryImputed(userId);
    }

    const [summary, periods, requests, allowTrunco] = await Promise.all([
      balanceService.getBalanceSummary(userId),
      balanceService.listPeriods(userId),
      requestService.listForUser(userId),
      settingsService.allowsTruncoRequests(),
    ]);

    const country = resolveCountryForUser(profile);
    const strategy = getStrategy(country);

    res.render("RRHH/vacaciones/mis_vacaciones", {
      titulo: "Mis vacaciones",
      user: req.session.user,
      profile,
      summary,
      periods: periods.map(mapVacationPeriodForView),
      requests: requests.map(mapVacationRequestForView),
      country,
      countryLabel: countryLabel(country),
      dayUnit: strategy.getDayUnit(),
      dayUnitLabel: strategy.getDayUnit() === "business" ? "días hábiles" : "días calendario",
      hasHireDate: Boolean(profile?.hire_date),
      // Perú: RR.HH. habilitó pedir el trunco del año en curso como adelanto.
      allowTrunco: country === "PE" && allowTrunco,
      nextAccrualFmt: summary.nextAccrualDate
        ? formatDisplay(summary.nextAccrualDate)
        : null,
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en mis-vacaciones:", err);
    res.status(500).send(VACATION_MESSAGES.loadMineFailed);
  }
});

router.post("/mis-vacaciones/solicitar", exige(P.CREAR), async (req, res) => {
  const userId = req.session.user.id;
  const {
    start_date,
    end_date,
    notes,
    fraction_ack,
    policy_warning_ack,
  } = req.body;
  try {
    const result = await requestService.createRequest({
      userId,
      startDate: start_date,
      endDate: end_date,
      notes,
      fractionAcknowledged: fraction_ack === "on" || fraction_ack === "1",
      policyWarningAck: policy_warning_ack === "on" || policy_warning_ack === "1",
    });

    if (!result.ok) {
      return redirectErr(res, "/RRHH/vacaciones/mis-vacaciones", result.errors.join(" "));
    }

    redirectOk(
      res,
      "/RRHH/vacaciones/mis-vacaciones#solicitudes",
      VACATION_MESSAGES.requestSent,
    );
    afterResponse("aviso de nueva solicitud", async () => {
      const profile = await balanceService.getUserVacationProfile(userId);
      await Promise.all([
        notificationService.notifyNewRequest({
          request: result.request,
          user: profile,
          accumulationAlert: Boolean(result.accumulationAlert),
        }),
        notificationService.notifyApprover({
          request: result.request,
          user: { ...profile, work_area_id: (await personaDe(userId) || {}).work_area_id },
        }),
      ]);
    });
    return undefined;
  } catch (err) {
    console.error("Error creando solicitud:", err);
    return redirectErr(res, "/RRHH/vacaciones/mis-vacaciones", VACATION_MESSAGES.sendFailed);
  }
});

router.post("/mis-vacaciones/cancelar/:id", async (req, res) => {
  const userId = req.session.user.id;
  try {
    const result = await requestService.cancelRequest({
      requestId: req.params.id,
      userId,
    });
    if (!result.ok) {
      return redirectErr(res, "/RRHH/vacaciones/mis-vacaciones#solicitudes", result.error);
    }
    return redirectOk(res, "/RRHH/vacaciones/mis-vacaciones#solicitudes", VACATION_MESSAGES.requestCancelled);
  } catch (err) {
    console.error("Error cancelando solicitud:", err);
    return redirectErr(res, "/RRHH/vacaciones/mis-vacaciones#solicitudes", VACATION_MESSAGES.cancelFailed);
  }
});

// ==========================================================
// GESTIÓN (ADMIN)
// ==========================================================
router.get("/gestion", requireGestion, async (req, res) => {
  try {
    const { area, status } = req.query;
    const [requests, areas] = await Promise.all([
      requestService.listForAdmin({
        workAreaId: area || null,
        status: status || null,
        perms: req.perms,
      }),
      getAreas(),
    ]);

    res.render("RRHH/vacaciones/gestion", {
      titulo: "Gestión de vacaciones",
      user: req.session.user,
      // Aprobar o rechazar en la gestión sólo donde los permisos alcanzan.
      requests: requests.map((r) => ({
        ...mapVacationRequestForView(r),
        puedeRevisar: policy.puedeRevisar(r, req.session.user.id, req.perms),
      })),
      areas,
      puedeExportar: Boolean(req.perms && req.perms.can(P.EXPORTAR)),
      filtros: { area: area || "", status: status || "" },
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en gestión vacaciones:", err);
    res.status(500).send(VACATION_MESSAGES.loadGestionFailed);
  }
});

// ==========================================================
// RESUMEN CONSOLIDADO Y EXPORTACIONES (ADMIN)
// ==========================================================
// Ojo con el orden: estas rutas tienen que declararse ANTES de
// /gestion/:userId, si no "resumen" y "historial" se interpretan como el id
// de un colaborador.

const RESUMEN_PATH = "/RRHH/vacaciones/gestion/resumen";

router.get("/gestion/resumen", requireGestion, async (req, res) => {
  try {
    const search = req.query.q || "";
    const [report, settings] = await Promise.all([
      reportService.buildTeamReport({
        search,
        allow: (u) => policy.sobrePersona(req.perms, P.SALDO_VER, u),
      }),
      settingsService.getSettings(),
    ]);
    const reminders = await historyService.lastRemindersByUser(report.rows.map((r) => r.id));

    res.render("RRHH/vacaciones/resumen", {
      titulo: "Resumen de vacaciones",
      user: req.session.user,
      rows: report.rows.map((r) => ({ ...r, lastReminder: reminderForView(reminders.get(r.id)) })),
      totals: report.totals,
      referenceDateFmt: formatDisplay(report.referenceDate),
      cutoffDate: settings.historyCutoffDate,
      cutoffDateFmt: settings.historyCutoffDate
        ? formatDisplay(settings.historyCutoffDate)
        : null,
      isPeru: settings.countryCode === "PE",
      allowTruncoRequests: settings.allowTruncoRequests,
      search,
      puede: {
        exportar: Boolean(req.perms && req.perms.can(P.EXPORTAR)),
        configurar: Boolean(req.perms && req.perms.can(P.CONFIGURAR)),
      },
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en resumen de vacaciones:", err);
    res.status(500).send(VACATION_MESSAGES.loadReportFailed);
  }
});

router.get("/gestion/resumen/exportar", exige(P.EXPORTAR), async (req, res) => {
  try {
    const buffer = await reportService.exportTeamReport();
    await logChange(req, "exportó el resumen de vacaciones", RESUMEN_PATH);
    return sendWorkbook(res, buffer, excelFileName("vacaciones-resumen"));
  } catch (err) {
    console.error("Error exportando resumen:", err);
    return redirectErr(res, RESUMEN_PATH, VACATION_MESSAGES.exportFailed);
  }
});

router.get("/gestion/exportar", exige(P.EXPORTAR), async (req, res) => {
  try {
    const buffer = await reportService.exportRequests({
      workAreaId: req.query.area || null,
      status: req.query.status || null,
    });
    await logChange(req, "exportó el historial de solicitudes", "/RRHH/vacaciones/gestion");
    return sendWorkbook(res, buffer, excelFileName("vacaciones-solicitudes"));
  } catch (err) {
    console.error("Error exportando solicitudes:", err);
    return redirectErr(res, "/RRHH/vacaciones/gestion", VACATION_MESSAGES.exportFailed);
  }
});

router.get("/gestion/historial/exportar", exige(P.EXPORTAR), async (req, res) => {
  try {
    const buffer = await reportService.exportHistory();
    await logChange(req, "exportó el historial de vacaciones", RESUMEN_PATH);
    return sendWorkbook(res, buffer, excelFileName("vacaciones-historial"));
  } catch (err) {
    console.error("Error exportando historial:", err);
    return redirectErr(res, RESUMEN_PATH, VACATION_MESSAGES.exportFailed);
  }
});

router.post("/gestion/corte", exige(P.CONFIGURAR), async (req, res) => {
  const backTo = RESUMEN_PATH;
  try {
    const result = await settingsService.setCutoffDate({
      cutoffDate: req.body.cutoff_date,
      updatedBy: req.session.user.id,
    });
    if (!result.ok) return redirectErr(res, backTo, VACATION_MESSAGES.cutoffInvalid);
    await logChange(req, "actualizó la fecha de corte del historial", backTo);
    return redirectOk(res, backTo, VACATION_MESSAGES.cutoffSaved);
  } catch (err) {
    console.error("Error guardando fecha de corte:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.cutoffFailed);
  }
});

// Perú: habilita (o deshabilita) pedir días truncos del año en curso.
router.post("/gestion/trunco", exige(P.CONFIGURAR), async (req, res) => {
  const backTo = RESUMEN_PATH;
  try {
    const enabled = req.body.allow_trunco === "1";
    const result = await settingsService.setAllowTruncoRequests({
      enabled,
      updatedBy: req.session.user.id,
    });
    if (!result.ok) return redirectErr(res, backTo, VACATION_MESSAGES.truncoFailed);
    await logChange(
      req,
      enabled
        ? "habilitó pedir días truncos de vacaciones"
        : "deshabilitó pedir días truncos de vacaciones",
      backTo,
    );
    return redirectOk(
      res,
      backTo,
      enabled ? VACATION_MESSAGES.truncoEnabled : VACATION_MESSAGES.truncoDisabled,
    );
  } catch (err) {
    console.error("Error guardando opción de días truncos:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.truncoFailed);
  }
});

router.get("/gestion/:userId", sobrePersona(P.SALDO_VER), async (req, res) => {
  const { userId } = req.params;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (!profile) return res.status(404).send(VACATION_MESSAGES.collaboratorNotFound);
    let periodsBlocked = false;
    if (profile.hire_date) {
      const recalc = await balanceService.recalculatePeriods(userId);
      periodsBlocked = recalc.blocked.length > 0;
      await balanceService.ensureHistoryImputed(userId);
    }

    const [summary, periods, requests, history, historyAudit, settings, references, consuming, reminders] =
      await Promise.all([
        balanceService.getBalanceSummary(userId),
        balanceService.listPeriods(userId),
        requestService.listForUser(userId),
        historyService.listForUser(userId),
        historyService.listAudit(userId, 50),
        settingsService.getSettings(),
        referenceService.listForUser(userId),
        referenceService.consumingRequestsByUser([Number(userId)]),
        historyService.lastRemindersByUser([Number(userId)]),
      ]);

    const country = resolveCountryForUser(profile);
    const today = todayInCountry();

    // Días del historial que no caben en ningún período devengado. La
    // imputación FIFO llena hasta donde hay derecho; sin esto, cargar de más
    // deja el saldo en cero y el sobrante desaparece sin avisar.
    const historyTotalDays =
      Math.round(history.reduce((sum, h) => sum + Number(h.days_used), 0) * 100) / 100;
    const unimputedDays =
      Math.round((historyTotalDays - summary.historicalUsedDays) * 100) / 100;

    const periodViews = periods.map(mapVacationPeriodForView);
    const periodLabels = new Map(periodViews.map((p) => [p.id, p.periodLabel]));
    const requestsForBalance = consuming.get(Number(userId)) || [];
    const referenceViews = references.map((r) => ({
      ...r,
      asOfFmt: formatDisplay(r.as_of_date),
      createdByName:
        [r.created_by_first_name, r.created_by_last_name].filter(Boolean).join(" ") || null,
      ...referenceService.compareReference({
        reference: r,
        periods,
        history,
        requests: requestsForBalance,
      }),
    }));

    const persona = await personaDe(userId);
    const sobre = (key) => Boolean(persona && policy.sobrePersona(req.perms, key, persona));
    res.render("RRHH/vacaciones/detalle_colaborador", {
      titulo: "Detalle de vacaciones",
      user: req.session.user,
      puede: {
        ajustar: sobre(P.SALDO_AJUSTAR),
        historial: sobre(P.HISTORIAL),
        recalcular: sobre(P.RECALCULAR),
        exportar: Boolean(req.perms && req.perms.can(P.EXPORTAR)),
      },
      profile,
      summary,
      periods: periodViews,
      overduePeriods: periodViews.filter((p) => p.overdue),
      dueSoonPeriods: periodViews.filter((p) => p.dueSoon),
      periodsBlockedMessage: periodsBlocked ? VACATION_MESSAGES.periodsBlocked : null,
      requests: requests.map(mapVacationRequestForView),
      history: history.map((h) => mapVacationHistoryForView(h, periodLabels)),
      historyAudit: historyAudit.map(mapHistoryAuditForView),
      historyTotalDays,
      unimputedDays: unimputedDays > 0.001 ? unimputedDays : 0,
      references: referenceViews,
      today,
      serviceTime: reportService.serviceTimeLabel(profile.hire_date, today),
      hireDateValue: toDateOnly(profile.hire_date) || "",
      nextAccrualFmt: summary.nextAccrualDate
        ? formatDisplay(summary.nextAccrualDate)
        : null,
      cutoffDateFmt: settings.historyCutoffDate
        ? formatDisplay(settings.historyCutoffDate)
        : null,
      currentMonth: today.slice(0, 7),
      monthNames: MONTH_NAMES,
      lastReminder: reminderForView(reminders.get(Number(userId))),
      hasEmail: Boolean(profile.email),
      documentLabel: nationalIdClientConfig().label,
      employmentCountry: country,
      countryLabel: countryLabel(country),
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en detalle colaborador:", err);
    res.status(500).send(VACATION_MESSAGES.loadDetailFailed);
  }
});

// ---------- aviso manual de días vencidos ----------

/**
 * RR.HH. avisa por correo al colaborador los días vencidos que debe tomar.
 * Es manual a propósito (así lo pidió RR.HH.): decide a quién y cuándo.
 * `volver=resumen` regresa al resumen en vez de a la ficha.
 */
router.post("/gestion/:userId/avisar-vencidos", sobrePersona(P.SALDO_VER), async (req, res) => {
  const { userId } = req.params;
  const fichaPath = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}`;
  const backTo = req.body.volver === "resumen" ? RESUMEN_PATH : fichaPath;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (!profile) return redirectErr(res, RESUMEN_PATH, VACATION_MESSAGES.collaboratorNotFound);
    if (!profile.hire_date) return redirectErr(res, backTo, VACATION_MESSAGES.reminderNoHireDate);
    if (!profile.email) return redirectErr(res, backTo, VACATION_MESSAGES.reminderNoEmail);

    await balanceService.recalculatePeriods(userId);
    await balanceService.ensureHistoryImputed(userId);
    const [summary, periods] = await Promise.all([
      balanceService.getBalanceSummary(userId),
      balanceService.listPeriods(userId),
    ]);
    if (!(summary.availableDays > 0)) {
      return redirectErr(res, backTo, VACATION_MESSAGES.reminderNoPending);
    }

    const note = String(req.body.nota || "").trim().slice(0, 500);
    await notificationService.sendPendingReminder({
      user: profile,
      summary,
      periods: periods.map(mapVacationPeriodForView),
      note,
    });
    await historyService.recordReminder({
      userId: Number(userId),
      actorId: req.session.user.id,
      email: profile.email,
      days: summary.availableDays,
      note: note || null,
    });
    await logChange(req, "avisó días de vacaciones vencidos", fichaPath);
    return redirectOk(res, backTo, VACATION_MESSAGES.reminderSent(profile.email));
  } catch (err) {
    console.error("Error enviando aviso de días vencidos:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.reminderFailed);
  }
});

// ---------- historial previo a la intranet, por colaborador ----------

/** Campos del modal de edición → entrada del servicio. */
function historyInputFromBody(body) {
  return {
    yearMonth: body.month,
    startDate: body.start_date || null,
    endDate: body.end_date || null,
    daysUsed: body.days_used,
    observation: body.observation,
  };
}

/** La vista previa sin los valores normalizados, que solo usa el servidor. */
function publicPreview({ values, ...preview }) {
  return preview;
}

/** Filas de la carga por lotes, tal como las manda vacaciones-historial.js. */
function batchRowsFromBody(body) {
  return Array.isArray(body?.rows)
    ? body.rows.map((r) => ({
        month: r?.month,
        days: r?.days,
        start: r?.start,
        end: r?.end,
        observation: r?.observation,
      }))
    : null;
}

router.post(
  "/gestion/:userId/historial/lote/previsualizar",
  sobrePersona(P.HISTORIAL),
  async (req, res) => {
    try {
      const result = await historyService.previewHistoryBatch({
        userId: req.params.userId,
        rows: batchRowsFromBody(req.body),
        cutoffDate: await settingsService.getCutoffDate(),
      });
      if (!result.ok) return res.status(400).json({ errors: result.errors });
      return res.json(publicPreview(result.preview));
    } catch (err) {
      console.error("Error en vista previa del lote:", err);
      return res.status(500).json({ errors: [VACATION_MESSAGES.historyCreateFailed] });
    }
  },
);

router.post("/gestion/:userId/historial/lote", sobrePersona(P.HISTORIAL), async (req, res) => {
  const { userId } = req.params;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}`;
  try {
    const result = await historyService.createHistoryBatch({
      userId,
      rows: batchRowsFromBody(req.body),
      actorId: req.session.user.id,
      cutoffDate: await settingsService.getCutoffDate(),
    });
    if (!result.ok) {
      return res.status(400).json({
        errors: result.errors,
        preview: result.preview ? publicPreview(result.preview) : null,
      });
    }
    await logChange(req, "registró vacaciones históricas", backTo);
    const msg = VACATION_MESSAGES.historyBatchCreated(result.created);
    return res.json({
      ok: true,
      redirect: `${backTo}?ok=1&msg=${encodeURIComponent(msg)}#historial`,
    });
  } catch (err) {
    console.error("Error registrando historial:", err);
    return res.status(500).json({ errors: [VACATION_MESSAGES.historyCreateFailed] });
  }
});

router.post(
  "/gestion/:userId/historial/:historyId/editar",
  sobrePersona(P.HISTORIAL),
  async (req, res) => {
    const { userId, historyId } = req.params;
    const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#historial`;
    try {
      const cutoffDate = await settingsService.getCutoffDate();
      const result = await historyService.updateHistory({
        historyId,
        userId,
        input: historyInputFromBody(req.body),
        actorId: req.session.user.id,
        cutoffDate,
      });
      if (!result.ok) {
        return redirectErr(res, backTo, result.errors.join(" "));
      }
      await logChange(req, "editó un período histórico de vacaciones", backTo);
      return redirectOk(res, backTo, VACATION_MESSAGES.historyUpdated);
    } catch (err) {
      console.error("Error editando historial:", err);
      return redirectErr(res, backTo, VACATION_MESSAGES.historyUpdateFailed);
    }
  },
);

router.post(
  "/gestion/:userId/historial/:historyId/eliminar",
  sobrePersona(P.HISTORIAL),
  async (req, res) => {
    const { userId, historyId } = req.params;
    const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#historial`;
    try {
      const result = await historyService.deleteHistory({
        historyId,
        userId,
        actorId: req.session.user.id,
      });
      if (!result.ok) return redirectErr(res, backTo, result.error);
      await logChange(req, "eliminó un período histórico de vacaciones", backTo);
      return redirectOk(res, backTo, VACATION_MESSAGES.historyDeleted);
    } catch (err) {
      console.error("Error eliminando historial:", err);
      return redirectErr(res, backTo, VACATION_MESSAGES.historyDeleteFailed);
    }
  },
);

// ---------- datos del cálculo y saldo de referencia ----------

router.post("/gestion/:userId/datos", sobrePersona(P.SALDO_AJUSTAR), async (req, res) => {
  const { userId } = req.params;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}`;
  try {
    const result = await profileService.updateCalculationData({
      userId,
      hireDate: req.body.hire_date,
      nationalId: req.body.national_id,
      reason: req.body.reason,
      actorId: req.session.user.id,
    });
    if (!result.ok) return redirectErr(res, backTo, result.errors.join(" "));
    await logChange(req, "corrigió los datos de cálculo de vacaciones", backTo);
    return redirectOk(
      res,
      backTo,
      [VACATION_MESSAGES.profileSaved, ...result.warnings].join(" "),
    );
  } catch (err) {
    console.error("Error actualizando datos de cálculo:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.profileFailed);
  }
});

router.post("/gestion/:userId/referencia", sobrePersona(P.SALDO_AJUSTAR), async (req, res) => {
  const { userId } = req.params;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#conciliacion`;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (!profile) {
      return redirectErr(res, RESUMEN_PATH, VACATION_MESSAGES.collaboratorNotFound);
    }
    const result = await referenceService.createReference({
      userId,
      asOfDate: req.body.as_of_date,
      expectedDays: req.body.expected_days,
      note: req.body.note,
      actorId: req.session.user.id,
    });
    if (!result.ok) return redirectErr(res, backTo, result.errors.join(" "));
    await logChange(req, "registró un saldo de referencia de vacaciones", backTo);
    return redirectOk(res, backTo, VACATION_MESSAGES.referenceSaved);
  } catch (err) {
    console.error("Error guardando saldo de referencia:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.referenceFailed);
  }
});

router.post(
  "/gestion/:userId/referencia/:referenceId/eliminar",
  sobrePersona(P.SALDO_AJUSTAR),
  async (req, res) => {
    const { userId, referenceId } = req.params;
    const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#conciliacion`;
    try {
      const result = await referenceService.deleteReference({
        userId,
        referenceId,
        actorId: req.session.user.id,
      });
      if (!result.ok) return redirectErr(res, backTo, result.error);
      await logChange(req, "eliminó un saldo de referencia de vacaciones", backTo);
      return redirectOk(res, backTo, VACATION_MESSAGES.referenceDeleted);
    } catch (err) {
      console.error("Error eliminando saldo de referencia:", err);
      return redirectErr(res, backTo, VACATION_MESSAGES.referenceFailed);
    }
  },
);

/** Rehace períodos e imputación del historial desde cero. */
router.post("/gestion/:userId/recalcular", sobrePersona(P.RECALCULAR), async (req, res) => {
  const { userId } = req.params;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#periodos`;
  try {
    await balanceService.recalculatePeriods(userId);
    const result = await balanceService.reimputeHistoricalDays(userId);
    await logChange(req, "recalculó el saldo de vacaciones", backTo);
    const extra =
      result.overflow > 0
        ? ` Quedaron ${result.overflow} día(s) del historial sin período que los respalde: revisa la fecha de ingreso.`
        : "";
    return redirectOk(res, backTo, `Saldo recalculado.${extra}`);
  } catch (err) {
    console.error("Error recalculando saldo:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.adjustFailed);
  }
});

router.post("/gestion/:userId/ajustar", sobrePersona(P.SALDO_AJUSTAR), async (req, res) => {
  const { userId } = req.params;
  const { period_id, days_delta, reason } = req.body;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#periodos`;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (!profile) {
      return redirectErr(res, "/RRHH/vacaciones/gestion", VACATION_MESSAGES.collaboratorNotFound);
    }
    const delta = Number(days_delta);
    if (!period_id || !Number.isFinite(delta) || delta === 0) {
      return redirectErr(res, backTo, VACATION_MESSAGES.adjustNeedPeriod);
    }
    if (!reason || !String(reason).trim()) {
      return redirectErr(res, backTo, VACATION_MESSAGES.adjustNeedReason);
    }

    await balanceService.applyAdjustment({
      periodId: period_id,
      adjustedBy: req.session.user.id,
      daysDelta: delta,
      reason,
    });
    await logChange(req, "ajustó saldo de vacaciones", backTo);

    return redirectOk(res, backTo, VACATION_MESSAGES.adjustOk);
  } catch (err) {
    console.error("Error ajustando saldo:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.adjustFailed);
  }
});

/**
 * Anula una solicitud ya aprobada (aunque haya empezado o terminado) y
 * devuelve sus días. La puede hacer quien ajusta saldos sobre esa persona.
 */
router.post(
  "/gestion/:userId/solicitud/:id/anular",
  sobrePersona(P.SALDO_AJUSTAR),
  async (req, res) => {
    const { userId, id } = req.params;
    const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#solicitudes`;
    try {
      const result = await requestService.annulRequest({
        requestId: id,
        annulledBy: req.session.user.id,
        reason: req.body.reason,
        userId,
      });
      if (!result.ok) return redirectErr(res, backTo, result.error);

      redirectOk(res, backTo, VACATION_MESSAGES.requestAnnulled);
      afterResponse("aviso de anulación", async () => {
        const profile = await balanceService.getUserVacationProfile(userId);
        await Promise.all([
          notificationService.notifyAnnulled({ request: result.request, user: profile }),
          logChange(req, "anuló una solicitud de vacaciones", backTo),
        ]);
      });
      return undefined;
    } catch (err) {
      console.error("Error anulando solicitud:", err);
      return redirectErr(res, backTo, VACATION_MESSAGES.annulFailed);
    }
  },
);

router.post("/gestion/:userId/periodo/:periodId/record", sobrePersona(P.SALDO_AJUSTAR), async (req, res) => {
  const { userId, periodId } = req.params;
  const { record_met, record_notes } = req.body;
  const backTo = `/RRHH/vacaciones/gestion/${encodeURIComponent(userId)}#periodos`;
  try {
    const profile = await balanceService.getUserVacationProfile(userId);
    if (!profile) {
      return redirectErr(res, "/RRHH/vacaciones/gestion", VACATION_MESSAGES.collaboratorNotFound);
    }
    const met = record_met === "on" || record_met === "1" || record_met === "true";
    if (!met && (!record_notes || !String(record_notes).trim())) {
      return redirectErr(res, backTo, VACATION_MESSAGES.recordNeedReason);
    }
    await balanceService.updatePeriodRecord({
      periodId,
      recordMet: met,
      validatedBy: req.session.user.id,
      notes: record_notes,
    });
    await logChange(req, "actualizó récord vacacional", backTo);
    return redirectOk(res, backTo, VACATION_MESSAGES.recordOk);
  } catch (err) {
    console.error("Error actualizando récord:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.recordFailed);
  }
});

// ==========================================================
// APROBACIONES DEL JEFE (organigrama)
// ==========================================================
// La gestión completa sigue siendo de RRHH. Aquí el jefe sólo ve lo que el
// organigrama le asignó al crearse la solicitud.

const APROBACIONES_PATH = "/RRHH/vacaciones/aprobaciones";

router.get("/aprobaciones", async (req, res) => {
  const user = req.session.user;
  try {
    // La bandeja de quien aprueba (con su alcance). Sin el permiso, sólo si
    // aún tiene historial de lo que resolvió.
    const inbox = await requestService.listForApprover(user.id, { perms: req.perms });
    if (!policy.aprueba(req.perms) && !inbox.pending.length && !inbox.history.length) {
      return res.status(403).render("acceso_no_permitido", { titulo: "Acceso no permitido" });
    }
    res.render("RRHH/vacaciones/aprobaciones", {
      titulo: "Aprobaciones de vacaciones",
      user,
      pending: inbox.pending.map(mapVacationRequestForView),
      history: inbox.history.map(mapVacationRequestForView),
      esRrhh: false,
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en aprobaciones de vacaciones:", err);
    res.status(500).send(VACATION_MESSAGES.loadGestionFailed);
  }
});

/**
 * Aprobar y rechazar: quien tenga «Aprobar» sobre esa solicitud (con
 * Jefatura, los jefes de la cadena). Nadie resuelve lo propio.
 */
function requireVacationReviewer() {
  return async (req, res, next) => {
    const backTo = reviewBackTo(req);
    try {
      const request = await requestService.getRequestById(req.params.id);
      if (!request) return redirectErr(res, backTo, VACATION_MESSAGES.requestNotFound);
      if (!requestService.canReviewRequest(request, req.session.user.id, { perms: req.perms })) {
        return redirectErr(res, backTo, VACATION_MESSAGES.notYourApproval);
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

function reviewBackTo(req) {
  return req.body && req.body.volver === "aprobaciones"
    ? APROBACIONES_PATH
    : "/RRHH/vacaciones/gestion";
}

const reviewGuards = [requireVacationReviewer()];

router.post("/gestion/solicitud/:id/aprobar", ...reviewGuards, async (req, res) => {
  const backTo = reviewBackTo(req);
  try {
    const result = await requestService.approveRequest({
      requestId: req.params.id,
      reviewerId: req.session.user.id,
      notes: req.body.notes,
    });
    if (!result.ok) return redirectErr(res, backTo, result.error);

    redirectOk(res, backTo, VACATION_MESSAGES.requestApproved);
    afterResponse("constancia de aprobación", async () => {
      const userId = result.request.user_id;
      const profile = await balanceService.getUserVacationProfile(userId);
      // El saldo ya descontado va en la constancia: es lo primero que pregunta
      // el colaborador al recibirla.
      const balance = profile
        ? await balanceService.getBalanceSummary(userId, { user: profile })
        : null;
      await Promise.all([
        notificationService.notifyApproved({ request: result.request, user: profile, balance }),
        logChange(req, "aprobó una solicitud de vacaciones", backTo),
      ]);
    });
    return undefined;
  } catch (err) {
    console.error("Error aprobando solicitud:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.approveFailed);
  }
});

router.post("/gestion/solicitud/:id/rechazar", ...reviewGuards, async (req, res) => {
  const backTo = reviewBackTo(req);
  try {
    const result = await requestService.rejectRequest({
      requestId: req.params.id,
      reviewerId: req.session.user.id,
      reason: req.body.reason,
    });
    if (!result.ok) return redirectErr(res, backTo, result.error);

    redirectOk(res, backTo, VACATION_MESSAGES.requestRejected);
    afterResponse("aviso de rechazo", async () => {
      const profile = await balanceService.getUserVacationProfile(result.request.user_id);
      await Promise.all([
        notificationService.notifyRejected({ request: result.request, user: profile }),
        logChange(req, "rechazó una solicitud de vacaciones", backTo),
      ]);
    });
    return undefined;
  } catch (err) {
    console.error("Error rechazando solicitud:", err);
    return redirectErr(res, backTo, VACATION_MESSAGES.rejectFailed);
  }
});

// ==========================================================
// CALENDARIO
// ==========================================================

const CALENDAR_VISIBLE = 3;
const CALENDAR_WEEKDAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];

function monthParam(year, month) {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function shiftMonth(year, month, delta) {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1, 12));
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function parseCalendarMonth(value, today) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(value || ""));
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    if (month >= 1 && month <= 12 && year >= 2000 && year <= 2100) {
      return { year, month };
    }
  }
  const iso = toDateOnly(today);
  return { year: Number(iso.slice(0, 4)), month: Number(iso.slice(5, 7)) };
}

function calendarMonthLabel(year, month) {
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

function personChip(event) {
  const full = event.collaboratorName || "Colaborador";
  return {
    label: full.split(/\s+/)[0] || full,
    title: `${full} · ${event.startDateFmt} → ${event.endDateFmt}`,
    sort: full,
  };
}

function eventCoversDay(event, iso) {
  const start = toDateOnly(event.start_date);
  const end = toDateOnly(event.end_date);
  return Boolean(start && end && start <= iso && end >= iso);
}

/** Semanas lun–dom del mes, con los días del mes anterior y siguiente que cierran la grilla. */
function buildCalendarWeeks({ year, month, today, events }) {
  const start = `${monthParam(year, month)}-01`;
  const lead = (parseDateOnly(start).getUTCDay() + 6) % 7;
  const next = shiftMonth(year, month, 1);
  const end = addDays(`${monthParam(next.year, next.month)}-01`, -1);
  const trail = (7 - ((parseDateOnly(end).getUTCDay() + 6) % 7) - 1) % 7;
  const prefix = monthParam(year, month);
  const days = eachDay(addDays(start, -lead), addDays(end, trail)).map((iso) => {
    const people = events
      .filter((event) => eventCoversDay(event, iso))
      .map(personChip)
      .sort((a, b) => a.sort.localeCompare(b.sort, "es"));
    const hidden = people.slice(CALENDAR_VISIBLE);
    return {
      iso,
      number: Number(iso.slice(8)),
      inMonth: iso.startsWith(prefix),
      isToday: iso === today,
      people: people.slice(0, CALENDAR_VISIBLE),
      extra: hidden.length,
      extraTitle: hidden.map((person) => person.title).join(" · "),
    };
  });
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return weeks;
}

router.get("/calendario", exige(P.CALENDARIO), async (req, res) => {
  try {
    const today = todayInCountry();
    const { year, month } = parseCalendarMonth(req.query.mes, today);
    const next = shiftMonth(year, month, 1);
    const rangeEnd = addDays(`${monthParam(next.year, next.month)}-01`, -1);

    const events = await requestService.listApprovedInRange({
      startDate: `${monthParam(year, month)}-01`,
      endDate: rangeEnd,
      perms: req.perms,
    });

    const prev = shiftMonth(year, month, -1);
    res.render("RRHH/vacaciones/calendario", {
      titulo: "Calendario de vacaciones",
      user: req.session.user,
      monthLabel: calendarMonthLabel(year, month),
      prevMes: monthParam(prev.year, prev.month),
      nextMes: monthParam(next.year, next.month),
      weekdays: CALENDAR_WEEKDAYS,
      weeks: buildCalendarWeeks({
        year,
        month,
        today,
        events: events.map(mapVacationRequestForView),
      }),
      ...readFlash(req),
    });
  } catch (err) {
    console.error("Error en calendario:", err);
    res.status(500).send(VACATION_MESSAGES.loadCalendarFailed);
  }
});

// ==========================================================
// API JSON
// ==========================================================
router.get("/api/saldo", async (req, res) => {
  try {
    const userId = req.session.user.id;
    const summary = await balanceService.getBalanceSummary(userId);
    res.json(summary);
  } catch (err) {
    console.error("Error api saldo:", err);
    res.status(500).json({ error: VACATION_MESSAGES.saldoApiFailed });
  }
});

router.get("/api/preview-dias", exige(P.CREAR), async (req, res) => {
  try {
    const { start_date, end_date, fraction_ack } = req.query;
    const start = toDateOnly(start_date);
    const end = toDateOnly(end_date);
    if (!start || !end) {
      return res.status(400).json({ error: VACATION_MESSAGES.invalidDates });
    }

    const preview = await requestService.previewRequest({
      userId: req.session.user.id,
      startDate: start,
      endDate: end,
      fractionAcknowledged: fraction_ack === "1" || fraction_ack === "true",
    });

    if (preview.error) {
      return res.status(400).json({ error: preview.error });
    }

    res.json(preview);
  } catch (err) {
    console.error("Error api preview-dias:", err);
    res.status(500).json({ error: VACATION_MESSAGES.previewFailed });
  }
});

module.exports = router;
