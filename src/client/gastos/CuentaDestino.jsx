/* Transferencia: sólo a cuentas propias. Se elige una cuenta guardada o se
   escribe otra. El número de la CuentaRUT lo vuelve a calcular el servidor a
   partir del RUT. */

import { useRef } from "react";
import { flushSync } from "react-dom";
import {
  claveCuenta,
  esCuentaRut,
  sincronizarCuenta,
  TIPO_CUENTA_RUT,
  usandoGuardada,
} from "./logica.mjs";
import { Obligatorio } from "./piezas.jsx";

export function CuentaDestino({ banco, cuentas, cuenta, onCuenta, titular, iconoBasura, eliminando, onEliminar }) {
  const codigoRef = useRef(null);
  const guardada = usandoGuardada(cuenta, cuentas);
  const esRut = esCuentaRut(cuenta, banco);
  const permiteRut = cuenta.codigo === banco.bancoEstado;

  function elegir(seleccion) {
    flushSync(() => onCuenta((c) => ({ ...c, seleccion })));
    if (seleccion === "nueva" && codigoRef.current) codigoRef.current.focus();
  }

  return (
    <section className="gasto-ficha" id="datosBancarios" aria-labelledby="secBanco">
      <h3 className="gasto-ficha__titulo" id="secBanco">Transferencia</h3>
      <p className="gasto-titular">
        A nombre de <strong>{titular.nombre}</strong> · {titular.documento} · {titular.email}
      </p>

      {cuentas.length > 0 && (
        <div className="gasto-cuentas" id="cuentasGuardadas" role="radiogroup" aria-label="Cuenta de destino">
          {cuentas.map((c) => {
            const clave = claveCuenta(c);
            return (
              <div className="gasto-cuenta" data-cuenta key={clave}>
                <label className="gasto-cuenta__opcion">
                  <input
                    type="radio"
                    name="cuentaDestino"
                    value="guardada"
                    checked={cuenta.seleccion === clave}
                    onChange={() => elegir(clave)}
                  />
                  <span className="gasto-cuenta__texto">
                    <strong>{c.bank_name}</strong>
                    <span>{c.tipoLabel} · {c.account_number}</span>
                  </span>
                </label>
                <button
                  type="button"
                  className="gasto-cuenta__eliminar"
                  data-eliminar-cuenta
                  title="Eliminar cuenta guardada"
                  aria-label={"Eliminar cuenta " + c.bank_name + " " + c.account_number}
                  disabled={eliminando === clave}
                  onClick={() => onEliminar(c)}
                  dangerouslySetInnerHTML={{ __html: iconoBasura }}
                />
              </div>
            );
          })}
          <label className="gasto-cuenta gasto-cuenta--nueva">
            <input type="radio" name="cuentaDestino" value="nueva" checked={!guardada} onChange={() => elegir("nueva")} />
            <span className="gasto-cuenta__texto"><strong>+ Otra cuenta</strong></span>
          </label>
        </div>
      )}

      {/* Con una cuenta guardada elegida los campos de cuenta nueva sobran. */}
      <div id="cuentaNueva" hidden={guardada}>
        <div className="gasto-banco__campos">
          <div className="campo-form">
            <label htmlFor="bancoCodigo">Banco <Obligatorio /></label>
            <select
              id="bancoCodigo"
              ref={codigoRef}
              value={cuenta.codigo}
              onChange={(e) => onCuenta((c) => sincronizarCuenta({ ...c, codigo: e.target.value }, banco))}
            >
              <option value="">Elige…</option>
              {banco.bancos.map((b) => (
                <option key={b.code} value={b.code}>{b.name}</option>
              ))}
            </select>
          </div>
          <div className="campo-form">
            <label htmlFor="bancoTipo">Tipo de cuenta <Obligatorio /></label>
            <select
              id="bancoTipo"
              value={cuenta.tipo}
              onChange={(e) => onCuenta((c) => sincronizarCuenta({ ...c, tipo: e.target.value }, banco))}
            >
              <option value="">Elige…</option>
              {banco.tipos.map((t) => {
                // La CuentaRUT sólo existe en Banco Estado.
                const oculta = t.value === TIPO_CUENTA_RUT && !permiteRut;
                return (
                  <option key={t.value} value={t.value} hidden={oculta} disabled={oculta}>{t.label}</option>
                );
              })}
            </select>
          </div>
          <div className="campo-form">
            <label htmlFor="bancoNumero">Número de cuenta <Obligatorio /></label>
            <input
              type="text"
              id="bancoNumero"
              inputMode="numeric"
              maxLength={24}
              autoComplete="off"
              value={cuenta.numero}
              readOnly={esRut}
              onChange={(e) => onCuenta((c) => ({ ...c, numero: e.target.value }))}
            />
            <span className="campo-form__ayuda" id="bancoNumeroAyuda" hidden={!esRut}>
              Tu RUT sin dígito verificador.
            </span>
          </div>
        </div>
        <label className="gasto-banco__guardar">
          <input
            type="checkbox"
            id="guardarCuenta"
            checked={cuenta.guardar}
            onChange={(e) => onCuenta((c) => ({ ...c, guardar: e.target.checked }))}
          />
          <span>Guardar para próximas solicitudes</span>
        </label>
      </div>
    </section>
  );
}
