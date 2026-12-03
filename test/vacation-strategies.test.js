const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const ChileVacationStrategy = require("../src/services/vacations/strategies/ChileVacationStrategy");
const PeruVacationStrategy = require("../src/services/vacations/strategies/PeruVacationStrategy");
const {
  effectiveEntitled,
  periodAvailable,
  detectAccumulationAlert,
} = require("../src/services/vacations/vacationBalanceService");
const { countBusinessDays } = require("../src/utils/vacationDateUtils");

const cl = new ChileVacationStrategy();
const pe = new PeruVacationStrategy();

describe("ChileVacationStrategy — progresivo art. 68", () => {
  it("CL-01: 3 años → 15 días base", () => {
    assert.equal(cl.getAnnualEntitlement({ yearsOfService: 3 }), 15);
  });

  it("CL-02: 13 años → 16 días", () => {
    assert.equal(cl.getProgressiveDays(13), 1);
    assert.equal(cl.getAnnualEntitlement({ yearsOfService: 13 }), 16);
  });

  it("CL-03: 19 años → 18 días", () => {
    assert.equal(cl.getProgressiveDays(19), 3);
    assert.equal(cl.getAnnualEntitlement({ yearsOfService: 19 }), 18);
  });

  it("CL-04: 25 años → 20 días", () => {
    assert.equal(cl.getProgressiveDays(25), 5);
    assert.equal(cl.getAnnualEntitlement({ yearsOfService: 25 }), 20);
  });

  it("CL-05: 8 en empresa + 6 previos acreditados → 16 días", () => {
    assert.equal(
      cl.getAnnualEntitlement({ yearsOfService: 8, priorYearsCredited: 6 }),
      16,
    );
  });

  it("T-01: no caduca — getExpirationDate null", () => {
    assert.equal(cl.getExpirationDate({ periodEnd: "2024-12-31" }), null);
  });

  it("CL-06: lunes a lunes → 6 días hábiles", () => {
    const days = countBusinessDays("2026-08-03", "2026-08-10", new Set());
    assert.equal(days, 6);
  });
});

describe("PeruVacationStrategy — fraccionamiento art. 17", () => {
  const emptyPeriod = {
    protected_block_days_used: 0,
    flexible_block_days_used: 0,
  };

  it("PE-05: 1 día con bloque flexible disponible → aceptada", () => {
    const r = pe.validateFractionAgainstPeriod(1, emptyPeriod);
    assert.equal(r.valid, true);
  });

  it("PE-06: 5 días con bloque flexible agotado → rechazada", () => {
    const period = {
      protected_block_days_used: 15,
      flexible_block_days_used: 15,
    };
    const r = pe.validateFractionAgainstPeriod(5, period);
    assert.equal(r.valid, false);
    assert.match(r.error, /tramos cortos/);
  });

  it("PE-07: tramo 7 + tramo 6 sobre bloque protegido → segunda rechazada", () => {
    const afterSeven = {
      protected_block_days_used: 7,
      flexible_block_days_used: 0,
    };
    const r = pe.validateFractionAgainstPeriod(6, afterSeven);
    assert.equal(r.valid, false);
    assert.match(r.error, /7 u 8 días/);
  });

  it("T-04: min sugerido genera warning, no error", () => {
    const result = pe.validateRequest({
      request: { startDate: "2026-09-01", endDate: "2026-09-01" },
      availableBalance: 30,
      existingActiveRequests: [],
      referenceDate: "2026-08-03",
      config: { suggestedMinFractionDaysPE: 7 },
      primaryPeriod: emptyPeriod,
      fractionAcknowledged: true,
    });
    assert.equal(result.valid, true);
    assert.ok(result.warnings.length > 0);
  });
});

describe("PeruVacationStrategy — casilla «en partes» y anticipación", () => {
  const fresh = () => ({
    entitled_days: 30,
    adjusted_days: 0,
    used_days: 0,
    record_met: true,
    available: 30,
    protected_block_days_used: 0,
    flexible_block_days_used: 0,
  });
  // Lunes 3 de agosto de 2026; las fechas de inicio se eligen con holgura.
  const base = {
    availableBalance: 60,
    existingActiveRequests: [],
    referenceDate: "2026-08-03",
    config: { minNoticeDaysPE: 7, suggestedMinFractionDaysPE: 7 },
  };

  it("PE-ack-01: 30 días seguidos en un período nuevo no piden la casilla", () => {
    const r = pe.validateRequest({
      ...base,
      request: { startDate: "2026-09-01", endDate: "2026-09-30" },
      fifoPeriods: [fresh()],
    });
    assert.equal(r.requiresFractionAck, false);
    assert.equal(r.valid, true);
  });

  it("PE-ack-02: 30 días que se descuentan de dos períodos tampoco", () => {
    const first = { ...fresh(), available: 12, historical_used_days: 18, protected_block_days_used: 15, flexible_block_days_used: 3 };
    const r = pe.validateRequest({
      ...base,
      request: { startDate: "2026-09-01", endDate: "2026-09-30" },
      fifoPeriods: [first, fresh()],
    });
    assert.equal(r.requiresFractionAck, false);
    assert.equal(r.valid, true);
  });

  it("PE-ack-03: 20 días sí piden la casilla", () => {
    const r = pe.validateRequest({
      ...base,
      request: { startDate: "2026-09-01", endDate: "2026-09-20" },
      fifoPeriods: [fresh()],
    });
    assert.equal(r.requiresFractionAck, true);
    assert.equal(r.valid, false);
    assert.ok(r.errors.some((e) => /casilla/.test(e)));
  });

  it("PE-notice-01: con menos de 7 días hábiles la solicitud es válida y solo avisa", () => {
    // Del martes 4 al viernes 7 hay 4 días hábiles antes de empezar el lunes 10.
    const r = pe.validateRequest({
      ...base,
      request: { startDate: "2026-08-10", endDate: "2026-09-08" },
      fifoPeriods: [fresh()],
    });
    assert.equal(r.valid, true);
    assert.equal(r.errors.length, 0);
    assert.equal(r.warnings.length, 0);
    assert.equal(r.notices.length, 1);
    assert.match(r.notices[0], /4 día\(s\) hábil\(es\)/);
  });

  it("PE-notice-02: los feriados no cuentan como días de anticipación", () => {
    const r = pe.validateRequest({
      ...base,
      request: { startDate: "2026-08-14", endDate: "2026-09-12" },
      fifoPeriods: [fresh()],
      noticeHolidays: new Set(["2026-08-06"]),
    });
    // 4..13 de agosto: 8 hábiles menos el feriado = 7, ya no avisa.
    assert.equal(r.notices.length, 0);
    const r2 = pe.validateRequest({
      ...base,
      request: { startDate: "2026-08-13", endDate: "2026-09-11" },
      fifoPeriods: [fresh()],
      noticeHolidays: new Set(["2026-08-06"]),
    });
    assert.equal(r2.notices.length, 1);
  });
});

describe("PeruVacationStrategy — allocateBlockDays", () => {
  const emptyPeriod = {
    protected_block_days_used: 0,
    flexible_block_days_used: 0,
  };

  it("PE-alloc-01: 1–6 días → solo bloque flexible (art. 17.ii)", () => {
    const alloc = pe.allocateBlockDays(emptyPeriod, 5);
    assert.equal(alloc.protectedDelta, 0);
    assert.equal(alloc.flexibleDelta, 5);
  });

  it("PE-alloc-02: 7–14 días → solo bloque protegido (art. 17.i)", () => {
    const alloc = pe.allocateBlockDays(emptyPeriod, 7);
    assert.equal(alloc.protectedDelta, 7);
    assert.equal(alloc.flexibleDelta, 0);
  });

  it("PE-alloc-03: ≥15 días → protegido primero, excedente a flexible", () => {
    const alloc = pe.allocateBlockDays(emptyPeriod, 20);
    assert.equal(alloc.protectedDelta, 15);
    assert.equal(alloc.flexibleDelta, 5);
  });

  it("PE-alloc-04: 1 día no consume protegido (regresión bug FIFO)", () => {
    const alloc = pe.allocateBlockDays(emptyPeriod, 1);
    assert.equal(alloc.protectedDelta, 0);
    assert.equal(alloc.flexibleDelta, 1);
  });

  it("PE-alloc-05: tramo 8 tras 7 protegidos → completa protegido", () => {
    const afterSeven = {
      protected_block_days_used: 7,
      flexible_block_days_used: 0,
    };
    const alloc = pe.allocateBlockDays(afterSeven, 8);
    assert.equal(alloc.protectedDelta, 8);
    assert.equal(alloc.flexibleDelta, 0);
  });

  it("PE-fifo-01: validación multi-período imputa tramos por período", () => {
    const periods = [
      {
        entitled_days: 3,
        adjusted_days: 0,
        used_days: 0,
        record_met: true,
        available: 3,
        protected_block_days_used: 0,
        flexible_block_days_used: 0,
      },
      {
        entitled_days: 30,
        adjusted_days: 0,
        used_days: 0,
        record_met: true,
        available: 30,
        protected_block_days_used: 0,
        flexible_block_days_used: 0,
      },
    ];
    // 5 días: 3 flex en P1 + 2 flex en P2 (antes fallaba validando 5 contra P1)
    const r = pe.validateFractionAcrossPeriods(5, periods);
    assert.equal(r.valid, true);
  });

  it("PE-fifo-02: tramo flexible agotado en período que absorbe → rechaza", () => {
    const periods = [
      {
        entitled_days: 10,
        adjusted_days: 0,
        used_days: 0,
        record_met: true,
        available: 10,
        protected_block_days_used: 0,
        flexible_block_days_used: 15,
      },
    ];
    const r = pe.validateFractionAcrossPeriods(5, periods);
    assert.equal(r.valid, false);
    assert.match(r.error, /tramos cortos/);
  });
});

describe("vacationBalanceService — récord y acumulación", () => {
  it("PE-12: record_met=false → entitled efectivo 0", () => {
    const period = {
      entitled_days: 30,
      adjusted_days: 0,
      used_days: 0,
      record_met: false,
    };
    assert.equal(effectiveEntitled(period), 0);
    assert.equal(periodAvailable(period), 0);
  });

  it("T-01: alerta acumulación CL con ≥2 períodos con saldo", () => {
    const periods = [
      { entitled_days: 15, adjusted_days: 0, used_days: 0, record_met: true },
      { entitled_days: 15, adjusted_days: 0, used_days: 0, record_met: true },
    ];
    const r = detectAccumulationAlert(periods, "CL");
    assert.equal(r.alert, true);
    assert.equal(r.periodsWithBalance, 2);
  });
});

describe("Resumen — días vencidos y plazo legal (Perú)", () => {
  const { enjoymentDeadlines } = require("../src/services/vacations/vacationReportService");
  const { summarizePeriods } = require("../src/services/vacations/vacationBalanceService");

  // Ramón (reunión RR.HH. 25/09/2026): ingresó el 08/04/2024, lleva dos años
  // cumplidos (60 días) y gozó 29. RR.HH. espera ver 31 días vencidos.
  const periodo = (start, end, historical) => ({
    period_start: start,
    period_end: end,
    entitled_days: 30,
    adjusted_days: 0,
    used_days: 0,
    historical_used_days: historical,
    record_met: true,
  });
  const periods = [
    periodo("2024-04-08", "2025-04-07", 29),
    periodo("2025-04-08", "2026-04-07", 0),
    periodo("2026-04-08", "2027-04-07", 0),
  ];
  const today = "2026-09-28";

  it("los días vencidos son todo el saldo de años cumplidos (31)", () => {
    const summary = summarizePeriods({ periods, country: "PE", referenceDate: today });
    assert.equal(summary.availableDays, 31);
  });

  it("solo 1 día pasó el plazo legal y el próximo plazo es el del 2.º período", () => {
    const d = enjoymentDeadlines(periods, pe, today);
    assert.equal(d.overdueDays, 1);
    assert.equal(d.dueSoonDays, 0);
    assert.equal(d.nextDeadline, "2027-04-07");
  });

  it("el plazo más próximo se informa aunque todavía no venza pronto", () => {
    const d = enjoymentDeadlines([periodo("2025-04-08", "2026-04-07", 21)], pe, today);
    assert.equal(d.overdueDays, 0);
    assert.equal(d.nextDeadline, "2027-04-07");
  });

  it("sin saldo no hay plazo que mostrar", () => {
    const d = enjoymentDeadlines([periodo("2025-04-08", "2026-04-07", 30)], pe, today);
    assert.equal(d.nextDeadline, null);
  });
});

describe("Aviso manual de días vencidos (correo)", () => {
  const { buildPendingReminder } = require("../src/services/vacations/vacationNotificationService");
  const user = { first_name: "Ramón", last_name: "Cerna", email: "ramon@transworld.pe" };
  const periods = [
    { periodLabel: "2024–2025", available: 1, overdue: true, enjoyByFmt: "07-04-2026", inProgress: false },
    { periodLabel: "2025–2026", available: 30, overdue: false, enjoyByFmt: "07-04-2027", inProgress: false },
    { periodLabel: "2026–2027", available: 12.5, overdue: false, enjoyByFmt: null, inProgress: true },
  ];

  it("va al colaborador con el total y el detalle por período, sin el trunco", () => {
    const mail = buildPendingReminder({ user, summary: { availableDays: 31 }, periods });
    assert.equal(mail.to, "ramon@transworld.pe");
    assert.match(mail.subject, /31 día\(s\)/);
    assert.match(mail.html, /2024–2025/);
    assert.match(mail.html, /Fuera de plazo/);
    assert.match(mail.html, /Tomar antes del 07-04-2027/);
    assert.doesNotMatch(mail.html, /2026–2027/);
    assert.equal(mail.cta.href, "/RRHH/vacaciones/mis-vacaciones");
  });

  it("incluye el mensaje de RR.HH. escapado", () => {
    const mail = buildPendingReminder({ user, summary: { availableDays: 31 }, periods, note: "Coordina <b>octubre</b>" });
    assert.match(mail.html, /Coordina &lt;b&gt;octubre&lt;\/b&gt;/);
    assert.match(mail.text, /Coordina <b>octubre<\/b>/);
  });
});

describe("PeruVacationStrategy — adelanto de lo devengado en el año en curso", () => {
  const { summarizePeriods } = require("../src/services/vacations/vacationBalanceService");

  // Ingresó el 01/04/2026: al 02/12/2026 lleva 8 meses completos → 20 días truncos.
  const user = { hire_date: "2026-04-01" };
  const enCurso = {
    period_start: "2026-04-01",
    period_end: "2027-03-31",
    entitled_days: 20,
    adjusted_days: 0,
    used_days: 0,
    historical_used_days: 0,
    record_met: true,
    available: 20,
    protected_block_days_used: 0,
    flexible_block_days_used: 0,
  };
  const today = "2026-12-02";
  const request = { startDate: "2027-01-04", endDate: "2027-01-13" }; // 10 días

  it("TR-01: sin el adelanto (regla legal), sin el año cumplido no se puede pedir", () => {
    const r = pe.validateRequest({
      user,
      request,
      availableBalance: 0,
      existingActiveRequests: [],
      referenceDate: today,
      config: {},
      fifoPeriods: [],
      fractionAcknowledged: true,
    });
    assert.equal(r.valid, false);
    assert.match(r.errors[0], /un año de servicio/);
  });

  it("TR-02: con el adelanto, se piden días del año en curso hasta lo devengado", () => {
    const r = pe.validateRequest({
      user,
      request,
      availableBalance: 20,
      existingActiveRequests: [],
      referenceDate: today,
      config: { allowTruncoPE: true },
      fifoPeriods: [enCurso],
      fractionAcknowledged: true,
    });
    assert.equal(r.valid, true, r.errors.join(" "));
    assert.equal(r.days, 10);
  });

  it("TR-03: con el adelanto, no se puede pedir más que lo devengado", () => {
    const r = pe.validateRequest({
      user,
      request: { startDate: "2027-01-04", endDate: "2027-01-28" }, // 25 días
      availableBalance: 20,
      existingActiveRequests: [],
      referenceDate: today,
      config: { allowTruncoPE: true },
      fifoPeriods: [enCurso],
      fractionAcknowledged: true,
    });
    assert.equal(r.valid, false);
  });

  it("TR-04: el año en curso es pedible solo con el adelanto", () => {
    assert.equal(pe.isPeriodRequestable({ period: enCurso, referenceDate: today }), false);
    assert.equal(
      pe.isPeriodRequestable({ period: enCurso, referenceDate: today, allowTrunco: true }),
      true,
    );
    // Un período que aún no empieza nunca se pide.
    const futuro = { ...enCurso, period_start: "2027-04-01", period_end: "2028-03-31" };
    assert.equal(
      pe.isPeriodRequestable({ period: futuro, referenceDate: today, allowTrunco: true }),
      false,
    );
  });

  it("TR-05: el resumen sigue separando vencidos y trunco, y expone lo adelantable", () => {
    const s = summarizePeriods({
      periods: [{ ...enCurso, used_days: 6 }],
      country: "PE",
      referenceDate: today,
    });
    assert.equal(s.availableDays, 0);
    assert.equal(s.truncoDays, 20);
    assert.equal(s.truncoAvailableDays, 14);
  });

  it("TR-06: Perú siempre deja adelantar el año en curso; Chile no", () => {
    assert.equal(pe.allowsCurrentYearAdvance(), true);
    assert.equal(cl.allowsCurrentYearAdvance(), false);
  });
});
