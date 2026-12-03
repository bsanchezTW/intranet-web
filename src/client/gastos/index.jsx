/* Entrada del formulario de gastos. scripts/compilar.js lo empaqueta en
   src/public/js/compilado/gastos-form.js, que es lo que carga la vista. */

import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { FormularioGasto } from "./FormularioGasto.jsx";

const overlay = document.getElementById("modalGasto");
const datos = document.getElementById("datosFormularioGasto");
const panel = overlay && overlay.querySelector(".gasto-modal__panel");

if (overlay && datos && panel && window.IntranetModal) {
  const config = JSON.parse(datos.textContent);
  const raiz = createRoot(panel);
  // Síncrono: los botones «Nueva rendición» ya funcionan apenas carga la página.
  flushSync(() => raiz.render(<FormularioGasto config={config} overlay={overlay} />));
}
