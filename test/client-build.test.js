const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const ejs = require("ejs");

process.env.COUNTRY = process.env.COUNTRY || "CL";

const { huellaFuentes, huellasCompiladas, ENTRADAS, SALIDA } = require("../scripts/compilar");

/*
  El JS compilado de src/client se versiona y se despliega tal cual: si alguien
  cambia un componente y no corre `npm run build`, producción seguiría con el
  JS viejo. Este test lo detecta.
*/

describe("componentes React compilados", () => {
  it("lo compilado corresponde a las fuentes de src/client", () => {
    const esperada = huellaFuentes();
    for (const [nombre, huella] of Object.entries(huellasCompiladas())) {
      assert.equal(huella, esperada, `${nombre}.js está desactualizado: corre npm run build y commitea el resultado`);
    }
  });

  it("cada entrada tiene su archivo compilado", () => {
    for (const nombre of Object.keys(ENTRADAS)) {
      assert.ok(fs.existsSync(path.join(SALIDA, nombre + ".js")), `falta ${nombre}.js`);
    }
  });
});

describe("datos del formulario de gastos", () => {
  it("viajan como JSON que no puede cerrar el <script>", async () => {
    const malicioso = "</script><script>alert(1)</script>";
    const html = await ejs.renderFile(
      path.join(__dirname, "..", "src", "views", "gastos", "partials", "formulario_modal.ejs"),
      {
        formulario: {
          maxAdjuntoMb: 20,
          maxDiasHospedaje: 30,
          fondosPorRendir: [{ id: 5, total_amount: "1000.00", title: malicioso, cost_center_id: 2 }],
          categoriaGrupos: [{ label: "Viaje", codes: ["hospedaje"] }],
          categoriasOcultas: [],
          bancos: [],
          tiposCuenta: [],
          cuentasGuardadas: [],
        },
        requisitos: { centros: [{ id: 2, code: "CC", name: "Centro" }], documento: null, documentoLabel: "RUT", area: { area_name: "TI" }, manager: null },
        usuario: { nombre: "Ana", email: "ana@example.com" },
        countryConfig: { currency: { symbol: "$", decimals: 0 } },
        formatNationalId: () => "",
        formatMoney: (v) => "$" + Number(v),
        expenseCategoryLabel: (c) => c,
        bankAccountTypeLabel: (t) => t,
      },
    );
    const json = html.match(/<script type="application\/json" id="datosFormularioGasto">([\s\S]*?)<\/script>/);
    assert.ok(json, "el bloque de datos está");
    assert.doesNotMatch(json[1], /<\/script/i);
    const datos = JSON.parse(json[1]);
    assert.equal(datos.fondos[0].titulo, malicioso, "el título llega tal cual, como dato");
    assert.equal(datos.fondos[0].centro, "2");
    assert.equal(datos.banco, null);
    assert.match(datos.iconos.paperclip, /^<svg/);
  });
});
