const {
  vacationStatusLabel,
  vacationStatusBadge,
  countryLabel,
} = require("../constants/vacationStatuses");
const {
  HISTORY_AUDIT_ACTION,
  HISTORY_AUDIT_ACTION_LABELS,
  historyOriginLabel,
  historyOriginBadge,
  monthLabel,
} = require("../constants/vacationHistory");
const {
  formatDisplay,
  toDateOnly,
  todayInCountry,
} = require("./vacationDateUtils");
const { getStrategy } = require("../services/vacations/VacationEngine");

const TICKET_STATUS_TO_DB = {
  Abierto: "open",
  "En curso": "in_progress",
  "Pendiente de cierre": "pending_close",
  Cerrado: "closed",
};

const TICKET_STATUS_FROM_DB = {
  open: "Abierto",
  in_progress: "En curso",
  pending_close: "Pendiente de cierre",
  closed: "Cerrado",
};

const TICKET_PRIORITY_TO_DB = {
  Baja: "low",
  Media: "medium",
  Alta: "high",
};

const TICKET_PRIORITY_FROM_DB = {
  low: "Baja",
  medium: "Media",
  high: "Alta",
};

const COURSE_STATUS_TO_DB = {
  "En curso": "in_progress",
  Evaluado: "evaluated",
};

const COURSE_STATUS_FROM_DB = {
  in_progress: "En curso",
  evaluated: "Evaluado",
};

function ticketStatusToDb(status) {
  return TICKET_STATUS_TO_DB[status] || status;
}

function ticketStatusFromDb(status) {
  return TICKET_STATUS_FROM_DB[status] || status;
}

function ticketPriorityToDb(priority) {
  return TICKET_PRIORITY_TO_DB[priority] || priority;
}

function ticketPriorityFromDb(priority) {
  return TICKET_PRIORITY_FROM_DB[priority] || priority;
}

function courseStatusToDb(status) {
  return COURSE_STATUS_TO_DB[status] || status;
}

function courseStatusFromDb(status) {
  return COURSE_STATUS_FROM_DB[status] || status;
}

const NOTICIA_VIEW_COLUMNS = `
  id, title, subtitle, slug, content, image, attachments, author,
  created_at, featured
`;

const EVENTO_VIEW_COLUMNS = `
  id, name, slug, description, image, created_at, country_code, is_private, visible_web
`;

const APPLICATION_VIEW_COLUMNS = `
  id, name AS nombre, description AS descripcion, url_pc, url_apk, url_ios, url_web,
  icon_url, created_at AS fecha_creacion, updated_at AS ultima_actualizacion,
  changelog AS cambios, notified AS notificado
`;

const MATERIAL_VIEW_COLUMNS = `
  id, section AS seccion, name AS nombre, file_url AS archivo_url, public_id,
  resource_type AS tipo_recurso, created_at AS fecha_creacion
`;

const TICKET_SENDER_FROM_DB = {
  Support: "Soporte",
  System: "Sistema",
};

function mapTicketForView(row) {
  if (!row) return row;
  return {
    ...row,
    titulo: row.title ?? row.titulo,
    descripcion: row.description ?? row.descripcion,
    categoria: row.category ?? row.categoria,
    prioridad: ticketPriorityFromDb(row.priority ?? row.prioridad),
    estado: ticketStatusFromDb(row.status ?? row.estado),
    solicitante_nombre: row.requester_name ?? row.solicitante_nombre,
    solicitante_email: row.requester_email ?? row.solicitante_email,
    adjuntos: row.attachments ?? row.adjuntos,
    leido_admin: row.read_by_admin ?? row.leido_admin,
    leido_usuario: row.read_by_user ?? row.leido_usuario,
    asignado_a: row.assigned_to ?? row.asignado_a,
    fecha_creacion: row.fecha_creacion ?? row.created_at,
    fecha_resolucion: row.fecha_resolucion ?? row.resolved_at,
    fecha_cierre: row.fecha_cierre ?? row.closed_at,
    cierre_automatico: row.auto_closed ?? row.cierre_automatico,
  };
}

function ticketSenderFromDb(sender) {
  return TICKET_SENDER_FROM_DB[sender] || sender;
}

function mapTicketReplyForView(row) {
  if (!row) return row;
  return {
    ...row,
    mensaje: row.message ?? row.mensaje,
    remitente: ticketSenderFromDb(row.sender ?? row.remitente),
    archivo_url: row.file_url ?? row.archivo_url,
    archivo_nombre: row.file_name ?? row.archivo_nombre,
    archivo_tipo: row.file_type ?? row.archivo_tipo,
    adjuntos: row.attachments ?? row.adjuntos,
    fecha: row.fecha ?? row.created_at,
  };
}

function mapPersonaForView(row) {
  if (!row) return row;
  const photo = row.photo ?? row.foto;
  return {
    ...row,
    photo,
    foto: photo,
    birth_date: row.birth_date ?? row.fecha_nacimiento,
    work_area_id: row.work_area_id ?? row.area_trabajo_id,
    phone: row.phone ?? row.telefono,
    is_intranet_user: row.is_intranet_user ?? row.usuario_intranet,
    area: row.area ?? row.area_name,
  };
}

function vacationRequestDays(row) {
  return row.country_code === "PE"
    ? Number(row.calendar_days || 0)
    : Number(row.business_days || 0);
}

function mapVacationRequestForView(row) {
  if (!row) return row;
  const reviewerName =
    [row.reviewer_first_name, row.reviewer_last_name].filter(Boolean).join(" ") ||
    null;
  const collaboratorName =
    [row.first_name, row.last_name].filter(Boolean).join(" ") || null;
  return {
    ...row,
    collaboratorName,
    startDateFmt: formatDisplay(row.start_date),
    endDateFmt: formatDisplay(row.end_date),
    days: vacationRequestDays(row),
    dayUnit: row.country_code === "PE" ? "calendario" : "hábiles",
    statusLabel: vacationStatusLabel(row.status, row.annulled_at),
    annulled: Boolean(row.annulled_at),
    annulledAtFmt: row.annulled_at ? formatDisplay(row.annulled_at) : null,
    annulledByName:
      [row.annulled_by_first_name, row.annulled_by_last_name].filter(Boolean).join(" ") ||
      null,
    statusBadge: vacationStatusBadge(row.status),
    countryLabel: countryLabel(row.country_code),
    reviewerName,
    reviewedAtFmt: row.reviewed_at ? formatDisplay(row.reviewed_at) : null,
  };
}

/**
 * "2023–2024": los años que cubre un período, como las columnas
 * "VACACIONES 2023-2024" del Excel de RR.HH.
 */
function periodShortLabel(row) {
  const start = toDateOnly(row?.period_start);
  const end = toDateOnly(row?.period_end);
  if (!start || !end) return "—";
  return `${start.slice(0, 4)}–${end.slice(0, 4)}`;
}

function mapVacationPeriodForView(row) {
  if (!row) return row;
  const recordMet = row.record_met !== false;
  const entitledEffective = recordMet ? Number(row.entitled_days) : 0;
  const historicalUsed = Number(row.historical_used_days || 0);
  const available =
    entitledEffective +
    Number(row.adjusted_days) -
    Number(row.used_days) -
    historicalUsed;
  const today = todayInCountry();
  const isChile = row.country_code === "CL";
  // Ni Chile ni Perú caducan: el derecho no se extingue por no gozarlo.
  const protectedBlockUsed = Number(row.protected_block_days_used || 0);
  const flexibleBlockUsed = Number(row.flexible_block_days_used || 0);
  const round2 = (n) => Math.round(n * 100) / 100;
  // Un período "en curso" (todavía no termina) devenga proporcional: eso es
  // trunco de liquidación, no días que el colaborador pueda pedir.
  const periodEnd = toDateOnly(row.period_end);
  const inProgress = !isChile && Boolean(periodEnd) && periodEnd >= today;
  // Plazo legal para gozarlo (Perú, art. 23): alerta, no caducidad.
  const enjoyment = inProgress
    ? { enjoyBy: null, overdue: false, dueSoon: false }
    : getStrategy(row.country_code).getEnjoymentStatus({
        period: row,
        available,
        referenceDate: today,
      });
  return {
    ...row,
    periodLabel: periodShortLabel(row),
    periodStartFmt: formatDisplay(row.period_start),
    periodEndFmt: formatDisplay(row.period_end),
    enjoyBy: enjoyment.enjoyBy,
    enjoyByFmt: enjoyment.enjoyBy ? formatDisplay(enjoyment.enjoyBy) : null,
    overdue: enjoyment.overdue,
    dueSoon: enjoyment.dueSoon,
    expiresAtFmt: null,
    available: round2(available),
    entitled: Number(row.entitled_days),
    entitledEffective,
    used: Number(row.used_days),
    historicalUsed: round2(historicalUsed),
    totalUsed: round2(historicalUsed + Number(row.used_days)),
    adjusted: Number(row.adjusted_days),
    protectedBlockUsed,
    flexibleBlockUsed,
    protectedBlockRemaining: Math.max(0, round2(15 - protectedBlockUsed)),
    flexibleBlockRemaining: Math.max(0, round2(15 - flexibleBlockUsed)),
    recordMet,
    inProgress,
    expired: false,
    noExpiry: true,
  };
}

/**
 * Registro del historial previo a la intranet para la tabla de RR.HH.
 *
 * Cuando no hay fechas exactas se muestra "—": el Excel de RR.HH. guarda mes y
 * cantidad de días, y rellenarlo con un rango inventado sería inventar datos.
 */
/**
 * A qué períodos se descontó un registro histórico, para mostrarlo como las
 * columnas por período del Excel. `periodLabels`: Map periodId → "2023–2024".
 * Lo que no cupo en ningún período sale como `unallocated`.
 */
function historyAllocationsForView(row, periodLabels) {
  let allocations = row.period_allocations;
  if (typeof allocations === "string") {
    try {
      allocations = JSON.parse(allocations);
    } catch {
      allocations = null;
    }
  }
  const list = (Array.isArray(allocations) ? allocations : [])
    .map((a) => ({
      label: periodLabels.get(Number(a.periodId ?? a.period_id)) || "—",
      days: Math.round(Number(a.days || 0) * 100) / 100,
    }))
    .filter((a) => a.days > 0);
  const allocated = list.reduce((sum, a) => sum + a.days, 0);
  const unallocated = Math.round((Number(row.days_used) - allocated) * 100) / 100;
  return { allocations: list, unallocated: unallocated > 0.001 ? unallocated : 0 };
}

function mapVacationHistoryForView(row, periodLabels = new Map()) {
  if (!row) return row;
  const employeeName =
    [row.first_name, row.last_name].filter(Boolean).join(" ") || null;
  const month = monthLabel(row.period_month);
  return {
    ...row,
    ...historyAllocationsForView(row, periodLabels),
    monthValue: row.period_month
      ? `${row.period_year}-${String(row.period_month).padStart(2, "0")}`
      : "",
    employeeName,
    periodLabel: month ? `${month} ${row.period_year}` : String(row.period_year),
    monthLabel: month || "—",
    startDateFmt: row.start_date ? formatDisplay(row.start_date) : "—",
    endDateFmt: row.end_date ? formatDisplay(row.end_date) : "—",
    startDateValue: toDateOnly(row.start_date) || "",
    endDateValue: toDateOnly(row.end_date) || "",
    hasDates: Boolean(row.start_date),
    days: Number(row.days_used),
    originLabel: historyOriginLabel(row.origin),
    originBadge: historyOriginBadge(row.origin),
    createdByName:
      [row.created_by_first_name, row.created_by_last_name].filter(Boolean).join(" ") ||
      null,
    createdAtFmt: row.created_at ? formatDisplay(row.created_at) : "—",
  };
}

/**
 * Una entrada de la bitácora del historial en palabras: qué cambió, de qué a
 * qué. old_value/new_value son JSON con forma distinta según la acción.
 */
function mapHistoryAuditForView(row) {
  if (!row) return row;
  const parse = (v) => {
    if (!v) return null;
    if (typeof v !== "string") return v;
    try {
      return JSON.parse(v);
    } catch {
      return null;
    }
  };
  const before = parse(row.old_value);
  const after = parse(row.new_value);
  const details = [];

  const historyLine = (h) => {
    const month = monthLabel(h.period_month);
    const when = month ? `${month} ${h.period_year}` : String(h.period_year);
    return `${when} · ${Number(h.days_used)} día(s)`;
  };

  if (row.action === HISTORY_AUDIT_ACTION.PROFILE) {
    const b = before || {};
    const a = after || {};
    if (b.hire_date !== a.hire_date) {
      details.push(
        `Fecha de ingreso: ${b.hire_date ? formatDisplay(b.hire_date) : "sin dato"} → ${a.hire_date ? formatDisplay(a.hire_date) : "sin dato"}`,
      );
    }
    if (b.national_id !== a.national_id) {
      details.push(`Documento: ${b.national_id || "sin dato"} → ${a.national_id || "sin dato"}`);
    }
  } else if (row.action === HISTORY_AUDIT_ACTION.REMINDER) {
    if (after) {
      details.push(`Correo a ${after.email || "—"} · ${Number(after.days)} día(s) vencidos`);
    }
  } else if (row.action === HISTORY_AUDIT_ACTION.REFERENCE) {
    const ref = after || before;
    if (ref) {
      const verb = after ? "Registrado" : "Eliminado";
      details.push(
        `${verb}: ${Number(ref.expected_days)} día(s) al ${formatDisplay(ref.as_of_date)}`,
      );
    }
  } else {
    if (before && before.days_used != null) details.push(`Antes: ${historyLine(before)}`);
    if (after && after.days_used != null) details.push(`Después: ${historyLine(after)}`);
  }

  return {
    ...row,
    actionLabel: HISTORY_AUDIT_ACTION_LABELS[row.action] || row.action,
    actorName:
      [row.actor_first_name, row.actor_last_name].filter(Boolean).join(" ") || "Sistema",
    createdAtFmt: row.created_at
      ? new Date(row.created_at).toLocaleString("es-PE", {
          dateStyle: "short",
          timeStyle: "short",
        })
      : "",
    details,
    // En PROFILE y REFERENCE `source` es el motivo o la nota que se escribió;
    // en REMINDER, el mensaje que RR.HH. agregó al aviso.
    note: row.source || null,
  };
}

function normalizeCourseStatus(status) {
  if (!status) return "in_progress";
  if (status === "Evaluado" || status === "evaluated") return "evaluated";
  if (status === "En curso" || status === "in_progress") return "in_progress";
  return status;
}

function courseStatusLabel(status) {
  const normalized = normalizeCourseStatus(status);
  if (normalized === "evaluated") return "Completado";
  if (normalized === "in_progress") return "En curso";
  return "Sin iniciar";
}

function mapCourseCatalogRow(row) {
  if (!row) return row;
  return {
    id: row.id,
    title: row.title ?? row.titulo,
    section: row.section ?? row.seccion ?? null,
    subsection: row.subsection ?? row.subseccion ?? null,
  };
}

function mapIntegranteCourseProgress(row) {
  if (!row) return row;
  const status = row.status
    ? normalizeCourseStatus(row.status)
    : row.progress_id
      ? "in_progress"
      : null;
  return {
    course_id: row.course_id,
    title: row.title,
    section: row.section ?? null,
    subsection: row.subsection ?? null,
    required_watch_seconds: Number(row.required_watch_seconds ?? 0),
    status,
    status_label: status ? courseStatusLabel(status) : "Sin iniciar",
    score: row.score != null ? Number(row.score) : null,
    attempts: row.attempts != null ? Number(row.attempts) : null,
    seconds_watched: Number(row.seconds_watched ?? 0),
    started_at: row.started_at ?? null,
    completed_at: row.completed_at ?? null,
  };
}

function mapCourseListRow(row) {
  if (!row) return row;
  return {
    id: row.id,
    title: row.title ?? row.titulo,
    subsection: row.subsection ?? row.subseccion,
    image_url: row.image_url ?? row.imagen_url ?? null,
  };
}

function mapCourseProgressForView(row) {
  if (!row) return row;
  return {
    course_id: row.course_id ?? row.curso_id,
    seconds_watched: Number(row.seconds_watched ?? row.segundos_vistos ?? 0),
    status: normalizeCourseStatus(row.status ?? row.estado_db ?? row.estado),
    score: row.score ?? row.nota ?? null,
    attempts: row.attempts ?? row.intentos ?? null,
    completed_at: row.completed_at ?? row.fecha_completado ?? null,
  };
}

function mapCourseForView(row) {
  if (!row) return row;
  const title = row.title ?? row.titulo;
  const description = row.description ?? row.descripcion;
  return {
    ...row,
    id: row.id,
    title,
    description,
    subsection: row.subsection ?? row.subseccion,
    section: row.section ?? row.seccion,
    commercial_tips: row.commercial_tips ?? row.consejos_comerciales,
    required_watch_seconds:
      row.required_watch_seconds ?? row.tiempo_requerido_segundos,
    video_url: row.video_url,
    is_active: row.is_active ?? row.activo,
    titulo: title,
    descripcion: description,
    subseccion: row.subsection ?? row.subseccion,
    seccion: row.section ?? row.seccion,
    consejos_comerciales: row.commercial_tips ?? row.consejos_comerciales,
    tiempo_requerido_segundos:
      row.required_watch_seconds ?? row.tiempo_requerido_segundos,
  };
}

function mapStudyMaterialForView(row) {
  if (!row) return row;
  const name = row.name ?? row.nombre;
  const fileUrl = row.file_url ?? row.archivo_url;
  return {
    ...row,
    id: row.id,
    name,
    file_url: fileUrl,
    section: row.section ?? row.seccion,
    created_at: row.created_at ?? row.fecha_creacion,
    nombre: name,
    archivo_url: fileUrl,
    seccion: row.section ?? row.seccion,
    fecha_creacion: row.created_at ?? row.fecha_creacion,
  };
}

function mapQuestionOptionForView(row) {
  if (!row) return row;
  const text = row.text ?? row.texto;
  return {
    id: row.id,
    text,
    texto: text,
  };
}

function mapQuestionForView(row) {
  if (!row) return row;
  const questionText = row.question_text ?? row.enunciado;
  return {
    id: row.id,
    question_text: questionText,
    sort_order: row.sort_order ?? row.orden,
    enunciado: questionText,
    orden: row.sort_order ?? row.orden,
    alternativas: (row.alternativas || []).map(mapQuestionOptionForView),
  };
}

function mapCompletedCourseForView(row) {
  if (!row) return row;
  const courseId = row.course_id ?? row.curso_id ?? row.id;
  return {
    course_id: courseId,
    id: courseId,
    title: row.title ?? row.titulo,
    score: row.score ?? row.nota,
    attempts: row.attempts ?? row.intentos,
    completed_at: row.completed_at ?? row.fecha_completado,
    status: "evaluated",
  };
}

function buildCourseProgressMap(rows) {
  const progresoMap = {};
  rows.forEach((row) => {
    const mapped = mapCourseProgressForView(row);
    progresoMap[mapped.course_id] = mapped;
  });
  return progresoMap;
}

function groupCoursesBySubsection(rows) {
  const grouped = {};
  rows.map(mapCourseListRow).forEach((curso) => {
    const sub = curso.subsection || "Otros";
    if (!grouped[sub]) grouped[sub] = [];
    grouped[sub].push(curso);
  });
  return grouped;
}

module.exports = {
  ticketStatusToDb,
  ticketStatusFromDb,
  ticketPriorityToDb,
  ticketPriorityFromDb,
  courseStatusToDb,
  courseStatusFromDb,
  NOTICIA_VIEW_COLUMNS,
  EVENTO_VIEW_COLUMNS,
  APPLICATION_VIEW_COLUMNS,
  MATERIAL_VIEW_COLUMNS,
  mapTicketForView,
  mapTicketReplyForView,
  mapPersonaForView,
  mapVacationRequestForView,
  mapVacationPeriodForView,
  mapVacationHistoryForView,
  mapHistoryAuditForView,
  periodShortLabel,
  mapCourseListRow,
  mapCourseProgressForView,
  mapCourseForView,
  mapStudyMaterialForView,
  mapQuestionForView,
  mapQuestionOptionForView,
  mapCompletedCourseForView,
  buildCourseProgressMap,
  groupCoursesBySubsection,
  mapCourseCatalogRow,
  mapIntegranteCourseProgress,
};
