const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

/*
  Lógica del formulario de gastos en React (src/client/gastos/logica.mjs):
  montos, combustible, período, fondo, cuenta de destino, validación y el
  cuerpo que se envía a /gastos/guardar.
*/

let L;
before(async () => {
  L = await import(pathToFileURL(path.join(__dirname, "..", "src", "client", "gastos", "logica.mjs")).href);
});

function configBase(extra = {}) {
  return {
    hoy: "2026-12-03",
    maxMb: 20,
    moneda: { simbolo: "$", decimales: 0 },
    molde: "$0",
    centros: [
      { id: "1", code: "CC-1", name: "Operaciones" },
      { id: "2", code: "CC-2", name: "Proyectos" },
    ],
    fondos: [
      { id: "40", monto: 100000, montoTexto: "$100.000", titulo: "Viaje", centro: "2", destino: "Antofagasta", desde: "2026-11-01", hasta: "2026-11-05" },
      { id: "41", monto: 50000, montoTexto: "$50.000", titulo: "Insumos", centro: "", destino: "", desde: "", hasta: "" },
    ],
    banco: {
      bancoEstado: "012",
      cuentaRut: "12345678",
      bancos: [{ code: "012", name: "Banco Estado" }, { code: "001", name: "Banco de Chile" }],
      tipos: [{ value: "corriente", label: "Corriente" }, { value: "rut", label: "CuentaRUT" }],
      cuentas: [{ bank_code: "001", bank_name: "Banco de Chile", account_type: "corriente", account_number: "99887766", tipoLabel: "Corriente" }],
    },
    ...extra,
  };
}

function filaCompleta(L, key, extra = {}) {
  return {
    ...L.filaVacia(key),
    item_date: "2026-11-02",
    category: "alimentacion",
    detail: "Almuerzo",
    amount: "12.000",
    adjuntos: [{ name: "boleta.pdf", url: "/content/x.pdf", public_id: "x" }],
    ...extra,
  };
}

describe("montos", () => {
  it("lee miles con punto y decimales con coma, como el servidor", () => {
    assert.equal(L.parseMonto("45.000"), 45000);
    assert.equal(L.parseMonto("45000,50"), 45000.5);
    assert.equal(L.parseMonto("1.234.567"), 1234567);
    assert.equal(L.parseMonto(""), 0);
    assert.equal(L.parseMonto("-5"), 0);
  });

  it("formatea con el símbolo del molde del servidor", () => {
    assert.equal(L.formatearMoneda(1234567, 0, "$0"), "$1.234.567");
    assert.equal(L.formatearMoneda(1234.5, 2, "S/ 0,00"), "S/ 1.234,50");
  });

  it("agrupa miles al salir del campo sólo en monedas sin decimales", () => {
    assert.equal(L.formatearCampoMonto("045000", 0), "45.000");
    assert.equal(L.formatearCampoMonto("abc", 0), "");
    assert.equal(L.formatearCampoMonto("45000,5", 2), "45000,5");
  });

  it("el monto de combustible sale de rendimiento, distancia y precio", () => {
    const fila = { ...L.filaVacia("k1"), category: "combustible", yield_km_l: "12,5", distance_km: "500", price_per_liter: "1.300" };
    assert.equal(L.montoVisible(fila, 0), "52.000");
    assert.equal(L.montoVisible({ ...fila, price_per_liter: "" }, 0), "");
  });

  it("el saldo dice quién le debe a quién", () => {
    assert.deepEqual(L.saldoDe(120000, 100000), { etiqueta: "Te reembolsan", valor: 20000 });
    assert.deepEqual(L.saldoDe(80000, 100000), { etiqueta: "Debes devolver", valor: 20000 });
    assert.deepEqual(L.saldoDe(0, null), { etiqueta: "Sin saldo", valor: 0 });
  });
});

describe("filas del desglose", () => {
  it("una línea nueva no repite la clave de una que trae el borrador", () => {
    assert.equal(L.siguienteClave([{ key: "k1" }, { key: "k7" }]), "k8");
    assert.equal(L.siguienteClave([]), "k1");
  });

  it("al salir de combustible el monto queda con el último calculado y se limpian sus datos", () => {
    const fila = { ...L.filaVacia("k1"), category: "combustible", yield_km_l: "10", distance_km: "100", price_per_liter: "1.000" };
    const nueva = L.cambiarCategoria(fila, "peajes", 0);
    assert.equal(nueva.amount, "10.000");
    assert.equal(nueva.yield_km_l, "");
    assert.equal(nueva.price_per_liter, "");
  });

  it("al salir de hospedaje se borran los días", () => {
    const fila = { ...L.filaVacia("k1"), category: "hospedaje", days: "3" };
    assert.equal(L.cambiarCategoria(fila, "peajes", 0).days, "");
  });

  it("una línea de borrador conserva su clave, monto y comprobantes", () => {
    const fila = L.filaDesdeBorrador(
      { key: "k4", item_date: "2026-11-02", category: "peajes", detail: "Ruta 68", amount: "64990.00", attachments: [{ name: "a.pdf", url: "/u", public_id: "p" }] },
      "k1",
      0,
    );
    assert.equal(fila.key, "k4");
    assert.equal(fila.amount, "64.990");
    assert.deepEqual(fila.adjuntos, [{ name: "a.pdf", url: "/u", public_id: "p" }]);
  });
});

describe("fondo y período", () => {
  it("elegir un fondo con viaje propone su centro y copia destino y período", () => {
    const config = configBase();
    const estado = L.elegirFondo(L.estadoAlAbrir(config, "rendicion", null, null, []), config, "40");
    assert.equal(estado.centroId, "2");
    assert.equal(estado.destino, "Antofagasta");
    assert.deepEqual(L.periodoVisible(estado, config), { desde: "2026-11-01", hasta: "2026-11-05" });
    assert.deepEqual(L.bloqueosDelFondo(estado, config), { destino: true, periodo: true });
  });

  it("en un reembolso el período se deduce del desglose hasta que se escribe", () => {
    const config = configBase();
    let estado = L.estadoAlAbrir(config, "rendicion", null, null, []);
    estado = { ...estado, filas: [filaCompleta(L, "k1", { item_date: "2026-11-09" }), filaCompleta(L, "k2", { item_date: "2026-11-03" })] };
    assert.deepEqual(L.periodoVisible(estado, config), { desde: "2026-11-03", hasta: "2026-11-09" });
    estado = L.cambiarPeriodo(estado, "desde", "2026-11-01");
    assert.equal(L.periodoVisible(estado, config).desde, "2026-11-01");
    estado = L.cambiarPeriodo(estado, "desde", "");
    assert.equal(L.periodoVisible(estado, config).desde, "2026-11-03");
  });

  it("el botón «Rendir» abre con su fondo elegido", () => {
    const config = configBase();
    const estado = L.estadoAlAbrir(config, "rendicion", null, { fondoId: "40" }, []);
    assert.equal(estado.fondoId, "40");
    assert.equal(L.fondoActivo(estado, config).monto, 100000);
  });

  it("un borrador cuyo fondo ya no está por rendir avisa y no elige ninguno", () => {
    const config = configBase();
    const estado = L.estadoAlAbrir(config, "rendicion", { id: 9, fund_request_id: 99, items: [] }, null, []);
    assert.equal(estado.fondoId, "");
    assert.equal(estado.avisoFondo, true);
  });

  it("al retomar un borrador, el extremo igual al desglose sigue automático", () => {
    const config = configBase();
    const borrador = {
      id: 9,
      period_start: "2026-11-02",
      period_end: "2026-11-30",
      items: [{ key: "k1", item_date: "2026-11-02", category: "peajes", detail: "x", amount: "1" }],
    };
    const estado = L.estadoAlAbrir(config, "rendicion", borrador, null, []);
    assert.equal(estado.desdeManual, false);
    assert.equal(estado.hastaManual, true);
  });

  it("los comprobantes de un borrador viejo pasan a la primera línea", () => {
    const config = configBase();
    const borrador = { id: 9, items: [{ key: "k1", detail: "x" }], attachments: [{ name: "a", url: "/a", public_id: "a" }] };
    const estado = L.estadoAlAbrir(config, "rendicion", borrador, null, []);
    assert.equal(estado.filas[0].adjuntos.length, 1);
  });
});

describe("cuenta de destino", () => {
  const config = configBase();
  const { banco } = config;

  it("la CuentaRUT se rellena con el RUT y se borra al dejar Banco Estado", () => {
    let cuenta = L.sincronizarCuenta({ ...L.cuentaVacia([]), codigo: "012", tipo: "rut" }, banco);
    assert.equal(cuenta.numero, "12345678");
    assert.equal(L.esCuentaRut(cuenta, banco), true);
    cuenta = L.sincronizarCuenta({ ...cuenta, codigo: "001" }, banco);
    assert.equal(cuenta.tipo, "");
    assert.equal(cuenta.numero, "");
  });

  it("una cuenta del borrador que está guardada se marca", () => {
    const cuenta = L.cuentaDesdeBorrador(banco.cuentas[0], banco.cuentas, banco);
    assert.equal(L.usandoGuardada(cuenta, banco.cuentas), true);
  });

  it("al eliminar la cuenta elegida pasa a la primera que quede, o a una nueva", () => {
    const cuenta = L.cuentaVacia(banco.cuentas);
    assert.equal(L.seleccionTrasEliminar(cuenta, []).seleccion, "nueva");
  });
});

describe("validación y envío", () => {
  function listo(config, extra = {}) {
    return {
      ...L.estadoAlAbrir(config, "rendicion", null, null, config.banco.cuentas),
      fondoId: "reembolso",
      centroId: "1",
      titulo: "Viaje a terreno",
      filas: [filaCompleta(L, "k1")],
      ...extra,
    };
  }

  it("valida en el orden en que se ven las secciones", () => {
    const config = configBase();
    const vacio = L.estadoAlAbrir(config, "rendicion", null, null, config.banco.cuentas);
    assert.match(L.validar(vacio, config, config.banco.cuentas).msg, /fondo/);
    assert.match(L.validar({ ...vacio, fondoId: "reembolso" }, config, config.banco.cuentas).msg, /centro de costo/);
    assert.equal(L.validar(listo(config), config, config.banco.cuentas), null);
  });

  it("en una rendición cada línea necesita su comprobante", () => {
    const config = configBase();
    const estado = listo(config, { filas: [filaCompleta(L, "k3", { adjuntos: [] })] });
    const problema = L.validar(estado, config, config.banco.cuentas);
    assert.match(problema.msg, /Adjunta el comprobante de «Almuerzo»/);
    assert.equal(problema.campo, '.gasto-item-fila[data-key="k3"] [data-adjuntar]');
  });

  it("en fondos el período del viaje es obligatorio", () => {
    const config = configBase();
    const estado = listo(config, { kind: "fondos", filas: [filaCompleta(L, "k1", { adjuntos: [] })] });
    assert.match(L.validar(estado, config, config.banco.cuentas).msg, /período del viaje/);
  });

  it("el cuerpo omite las líneas vacías y lleva cada comprobante con su línea", () => {
    const config = configBase();
    const estado = listo(config, { filas: [filaCompleta(L, "k1"), L.filaVacia("k2")] });
    const cuerpo = L.cuerpoSolicitud(estado, config, config.banco.cuentas);
    assert.equal(cuerpo.items.length, 1);
    assert.equal(cuerpo.items[0].key, "k1");
    assert.deepEqual(cuerpo.attachments, [{ name: "boleta.pdf", url: "/content/x.pdf", public_id: "x", item_key: "k1" }]);
    assert.equal(cuerpo.period_start, "2026-11-02");
    assert.equal(cuerpo.cost_center_id, "1");
    assert.deepEqual(cuerpo.bank_account, { bank_code: "001", account_type: "corriente", account_number: "99887766" });
    assert.equal(cuerpo.save_bank_account, false);
  });

  it("tras guardar, los comprobantes toman las rutas que devolvió el servidor", () => {
    const config = configBase();
    const estado = L.adjuntosDelServidor(listo(config), [{ name: "b.pdf", url: "/content/9_1.pdf", public_id: "9_1", item_key: "k1" }]);
    assert.deepEqual(estado.filas[0].adjuntos, [{ name: "b.pdf", url: "/content/9_1.pdf", public_id: "9_1" }]);
  });
});
