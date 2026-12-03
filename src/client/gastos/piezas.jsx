/* Piezas pequeñas del formulario de gastos. */

import { useLayoutEffect, useRef } from "react";

/* Los íconos SVG los arma el servidor con partials/icon.ejs (una sola fuente
   para toda la intranet) y llegan como texto en los datos de la página. */
export function Icono({ svg, className }) {
  return <span className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: svg }} />;
}

export function Obligatorio() {
  return <span className="required-mark">*</span>;
}

/* Lista de comprobantes con su botón para quitar cada uno. */
export function ChipsAdjuntos({ adjuntos, enLinea, bloqueado, onQuitar }) {
  return adjuntos.map((adj, index) => (
    <li key={adj.url + index} className={"gasto-adjunto" + (enLinea ? " gasto-adjunto--linea" : "")}>
      <a className="gasto-adjunto__nombre" href={adj.url} target="_blank" rel="noopener">
        {adj.name}
      </a>
      <button
        type="button"
        className="gasto-adjunto__quitar"
        aria-label={"Quitar " + adj.name}
        disabled={bloqueado}
        onClick={() => onQuitar(index)}
      >
        ×
      </button>
    </li>
  ));
}

/* Botón del pie que muestra el spinner de modal.css mientras trabaja, igual
   que IntranetModal.ocuparBoton: el texto queda invisible pero ocupa su
   lugar, así el botón no cambia de tamaño. */
export function BotonOcupable({ ocupado, bloqueado, children, ...props }) {
  const ref = useRef(null);
  // Con .is-enviando el texto pasa a transparente: el color del spinner se
  // toma antes, mientras el botón está libre.
  useLayoutEffect(() => {
    if (!ocupado && ref.current) {
      ref.current.style.setProperty("--spinner-color", window.getComputedStyle(ref.current).color);
    }
  }, [ocupado]);
  return (
    <button
      ref={ref}
      {...props}
      className={props.className + (ocupado ? " is-enviando" : "")}
      disabled={bloqueado}
      aria-busy={ocupado ? "true" : undefined}
    >
      {children}
      {ocupado && <span className="btn-submit-spinner" aria-hidden="true" />}
    </button>
  );
}

export function traeArchivos(e) {
  return Boolean(e.dataTransfer) && Array.prototype.indexOf.call(e.dataTransfer.types, "Files") !== -1;
}
