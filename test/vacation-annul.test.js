const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

process.env.COUNTRY = process.env.COUNTRY || "PE";

/**
 * Anulación por RR.HH. (annulRequest): con una base falsa que guarda en
 * memoria la solicitud y los períodos, comprueba que devuelve los días
 * exactos al período, marca la fila como anulada y no toca lo que no debe.
 */

const SRC = path.join(__dirname, "..", "src");
const dbId = require.resolve(path.join(SRC, "db.js"));
const serviceId = require.resolve(path.join(SRC, "services/vacations/vacationRequestService.js"));

function fakeDb(state) {
  const log = [];
  const client = {
    async query(sql, params = []) {
      const s = String(sql).replace(/\s+/g, " ").trim();
      log.push(s);
      if (/^(BEGIN|COMMIT|ROLLBACK)/.test(s)) return { rows: [] };
      if (s.startsWith("SELECT * FROM vacation_requests WHERE id = $1 FOR UPDATE")) {
        const r = state.requests.find((x) => String(x.id) === String(params[0]));
        return { rows: r ? [{ ...r }] : [] };
      }
      if (s.startsWith("UPDATE vacation_periods SET used_days = GREATEST")) {
        const [take, prot, flex, id] = params;
        const p = state.periods.find((x) => x.id === id);
        p.used_days = Math.max(0, p.used_days - take);
        p.protected_block_days_used = Math.max(0, p.protected_block_days_used - prot);
        p.flexible_block_days_used = Math.max(0, p.flexible_block_days_used - flex);
        return { rows: [] };
      }
      if (s.startsWith("UPDATE vacation_requests SET status = $1, annulled_by")) {
        const [status, by, reason, id] = params;
        const r = state.requests.find((x) => String(x.id) === String(id));
        Object.assign(r, { status, annulled_by: by, annul_reason: reason, annulled_at: new Date() });
        return { rows: [{ ...r }] };
      }
      if (s.startsWith("SELECT * FROM vacation_periods WHERE user_id = $1")) {
        return { rows: state.periods.map((p) => ({ ...p })) };
      }
      if (s.startsWith("SELECT period_allocations FROM vacation_requests")) {
        const vivos = state.requests.filter(
          (r) => r.user_id === params[0] && params[1].includes(r.status) && r.period_allocations,
        );
        return { rows: vivos.map((r) => ({ period_allocations: r.period_allocations })) };
      }
      if (s.startsWith("SELECT id, period_year, period_month, days_used FROM vacation_history")) {
        return { rows: [] };
      }
      if (s.startsWith("UPDATE vacation_periods SET historical_used_days")) {
        const [hist, prot, flex, id] = params;
        Object.assign(state.periods.find((x) => x.id === id), {
          historical_used_days: hist,
          protected_block_days_used: prot,
          flexible_block_days_used: flex,
        });
        return { rows: [] };
      }
      throw new Error(`Consulta no esperada en la prueba: ${s}`);
    },
    release() {},
  };
  return { log, exports: { getClient: async () => client, query: client.query } };
}

function freshState() {
  return {
    requests: [
      {
        id: 170008,
        user_id: 146830,
        country_code: "PE",
        start_date: "2026-11-23",
        end_date: "2026-11-25",
        calendar_days: 3,
        business_days: null,
        status: "approved",
        vacation_period_id: 152,
        period_allocations: [{ days: 3, periodId: 152, flexibleDelta: 3, protectedDelta: 0 }],
      },
      {
        id: 170009,
        user_id: 146830,
        country_code: "PE",
        start_date: "2026-12-01",
        end_date: "2026-12-03",
        calendar_days: 3,
        status: "pending",
      },
    ],
    periods: [
      {
        id: 152,
        user_id: 146830,
        period_start: "2025-07-21",
        period_end: "2026-07-20",
        entitled_days: 30,
        adjusted_days: 0,
        used_days: 3,
        historical_used_days: 0,
        protected_block_days_used: 0,
        flexible_block_days_used: 3,
        record_met: true,
      },
    ],
  };
}

describe("annulRequest", () => {
  let state;
  let fake;
  let service;
  let prevDb;

  function load() {
    state = freshState();
    fake = fakeDb(state);
    require.cache[dbId] = { id: dbId, filename: dbId, loaded: true, exports: fake.exports };
    delete require.cache[serviceId];
    service = require(serviceId);
  }

  before(() => {
    prevDb = require.cache[dbId];
  });
  after(() => {
    if (prevDb) require.cache[dbId] = prevDb;
    else delete require.cache[dbId];
    delete require.cache[serviceId];
  });

  it("devuelve los días al período y deja la solicitud anulada con motivo", async () => {
    load();
    const out = await service.annulRequest({
      requestId: 170008,
      annulledBy: 1,
      reason: "No corresponde",
      userId: 146830,
    });
    assert.equal(out.ok, true);
    assert.equal(out.previousStatus, "approved");
    const req = state.requests[0];
    assert.equal(req.status, "cancelled");
    assert.equal(req.annulled_by, 1);
    assert.equal(req.annul_reason, "No corresponde");
    const p = state.periods[0];
    assert.equal(p.used_days, 0);
    assert.equal(p.flexible_block_days_used, 0);
    assert.equal(p.protected_block_days_used, 0);
    assert.ok(fake.log.includes("COMMIT"));
  });

  it("exige motivo y no toca la base sin él", async () => {
    load();
    const out = await service.annulRequest({ requestId: 170008, annulledBy: 1, reason: "  " });
    assert.equal(out.ok, false);
    assert.equal(fake.log.length, 0);
    assert.equal(state.periods[0].used_days, 3);
  });

  it("no anula una pendiente (eso es rechazar)", async () => {
    load();
    const out = await service.annulRequest({ requestId: 170009, annulledBy: 1, reason: "x" });
    assert.equal(out.ok, false);
    assert.ok(fake.log.includes("ROLLBACK"));
    assert.equal(state.requests[1].status, "pending");
  });

  it("no anula la solicitud de otra persona desde una ficha ajena", async () => {
    load();
    const out = await service.annulRequest({
      requestId: 170008,
      annulledBy: 1,
      reason: "x",
      userId: 999,
    });
    assert.equal(out.ok, false);
    assert.equal(state.requests[0].status, "approved");
    assert.equal(state.periods[0].used_days, 3);
  });

  it("una anulada se lee «Anulada»; una cancelada por el colaborador, «Cancelada»", () => {
    const { vacationStatusLabel } = require("../src/constants/vacationStatuses");
    assert.equal(vacationStatusLabel("cancelled", new Date()), "Anulada");
    assert.equal(vacationStatusLabel("cancelled"), "Cancelada");
  });
});
