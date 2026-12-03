/* Una línea del desglose: fecha, categoría, detalle y monto, más los datos
   extra de hospedaje y combustible y, en una rendición, sus comprobantes. */

import { useId } from "react";
import {
  CATEGORIA_CON_DIAS,
  CATEGORIA_COMBUSTIBLE,
  montoVisible,
  placeholderDetalle,
} from "./logica.mjs";
import { ChipsAdjuntos, Icono, traeArchivos } from "./piezas.jsx";

export function FilaDesglose({
  fila,
  config,
  esRendicion,
  unica,
  bloqueado,
  sobre,
  acciones,
}) {
  const id = useId();
  const { moneda, categorias } = config;
  const conDias = fila.category === CATEGORIA_CON_DIAS;
  const conCombustible = fila.category === CATEGORIA_COMBUSTIBLE;
  const inputModeMonto = moneda.decimales ? "decimal" : "numeric";
  const cambiar = (campo) => (e) => acciones.cambiarFila(fila.key, campo, e.target.value);

  function arrastrando(e) {
    if (!esRendicion || !traeArchivos(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    acciones.marcarZona(fila.key);
  }

  return (
    <div
      className={"gasto-item-fila" + (conDias || conCombustible ? " gasto-item-fila--extra" : "")}
      data-key={fila.key}
    >
      <div data-col="date">
        <label className="sr-only" htmlFor={id + "fecha"}>Fecha</label>
        <input
          type="date"
          id={id + "fecha"}
          data-campo="item_date"
          max={esRendicion ? config.hoy : undefined}
          value={fila.item_date}
          onChange={cambiar("item_date")}
        />
      </div>
      <div data-col="category">
        <label className="sr-only" htmlFor={id + "categoria"}>Categoría</label>
        <select
          id={id + "categoria"}
          data-campo="category"
          value={fila.category}
          onChange={(e) => acciones.cambiarCategoria(fila.key, e.target.value)}
        >
          <option value="">Categoría…</option>
          {categorias.grupos.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.opciones.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </optgroup>
          ))}
          {categorias.ocultas.map((o) => (
            <option key={o.value} value={o.value} hidden>{o.label}</option>
          ))}
        </select>
      </div>
      <div data-col="detail">
        <label className="sr-only" htmlFor={id + "detalle"}>Detalle</label>
        <input
          type="text"
          id={id + "detalle"}
          data-campo="detail"
          maxLength={300}
          placeholder={placeholderDetalle(fila.category)}
          value={fila.detail}
          onChange={cambiar("detail")}
        />
      </div>
      <div data-col="amount" className="gasto-monto">
        <label className="sr-only" htmlFor={id + "monto"}>Monto</label>
        <span className="gasto-monto__simbolo" aria-hidden="true">{moneda.simbolo}</span>
        {/* En combustible el monto lo calculan los tres campos extra. */}
        <input
          type="text"
          id={id + "monto"}
          data-campo="amount"
          inputMode={inputModeMonto}
          placeholder="0"
          value={montoVisible(fila, moneda.decimales)}
          readOnly={conCombustible}
          tabIndex={conCombustible ? -1 : 0}
          aria-readonly={conCombustible ? "true" : undefined}
          onChange={conCombustible ? undefined : cambiar("amount")}
          onBlur={() => acciones.formatearMonto(fila.key)}
        />
      </div>
      {/* Con una sola línea quitarla dejaría el desglose vacío, que es justo
          lo que el servidor rechaza. */}
      <button
        type="button"
        className="gasto-item-fila__quitar"
        data-quitar-fila
        aria-label="Quitar esta línea"
        disabled={unica}
        onClick={() => acciones.quitarFila(fila.key)}
      >
        ×
      </button>

      <div className="gasto-item-extra" data-extra hidden={!(conDias || conCombustible)}>
        <div className="gasto-item-extra__linea" data-extra-combustible hidden={!conCombustible}>
          <div className="campo-form">
            <label htmlFor={id + "rendimiento"}>km/L</label>
            <input
              type="text"
              id={id + "rendimiento"}
              data-campo="yield_km_l"
              inputMode="decimal"
              placeholder="12,5"
              value={fila.yield_km_l}
              onChange={cambiar("yield_km_l")}
            />
          </div>
          <div className="campo-form">
            <label htmlFor={id + "distancia"}>Distancia</label>
            <input
              type="text"
              id={id + "distancia"}
              data-campo="distance_km"
              inputMode="decimal"
              placeholder="530 km"
              value={fila.distance_km}
              onChange={cambiar("distance_km")}
            />
          </div>
          <div className="campo-form">
            <label htmlFor={id + "precio"}>Precio/L</label>
            <input
              type="text"
              id={id + "precio"}
              data-campo="price_per_liter"
              inputMode={inputModeMonto}
              placeholder="1.349"
              value={fila.price_per_liter}
              onChange={cambiar("price_per_liter")}
            />
          </div>
        </div>
        <div className="gasto-item-extra__linea gasto-item-extra__linea--dias" data-extra-hospedaje hidden={!conDias}>
          <div className="campo-form">
            <label htmlFor={id + "dias"}>Días</label>
            <input
              type="number"
              id={id + "dias"}
              data-campo="days"
              min="1"
              max={config.maxDiasHospedaje}
              step="1"
              inputMode="numeric"
              placeholder="3"
              value={fila.days}
              onChange={cambiar("days")}
            />
          </div>
        </div>
      </div>

      <div
        className={"gasto-item-adjuntos" + (sobre ? " is-over" : "")}
        data-col="attachments"
        data-solo="rendicion"
        hidden={!esRendicion}
        onDragEnter={arrastrando}
        onDragOver={arrastrando}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) acciones.marcarZona(null);
        }}
        onDrop={(e) => {
          if (!esRendicion || !traeArchivos(e)) return;
          e.preventDefault();
          acciones.marcarZona(null);
          acciones.adjuntar(Array.from(e.dataTransfer.files), fila.key);
        }}
      >
        <ul className="gasto-item-adjuntos__lista" data-adjuntos-lista>
          <ChipsAdjuntos
            adjuntos={fila.adjuntos}
            enLinea
            bloqueado={bloqueado}
            onQuitar={(index) => acciones.quitarAdjunto(fila.key, index)}
          />
        </ul>
        <button
          type="button"
          className="gasto-item-adjuntos__boton"
          data-adjuntar
          title={"Máx. " + config.maxMb + " MB por archivo"}
          onClick={() => acciones.elegirArchivos(fila.key)}
        >
          <Icono className="gasto-item-adjuntos__icono" svg={config.iconos.paperclip} />
          <span data-adjuntar-texto>{fila.adjuntos.length ? "Adjuntar otro" : "Adjuntar comprobante"}</span>
          <span className="required-mark">*</span>
        </button>
      </div>
    </div>
  );
}
