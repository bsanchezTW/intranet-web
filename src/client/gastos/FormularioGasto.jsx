/* Formulario del centro de gastos, en el modal de Mis solicitudes.
   Un solo modal para rendiciones y solicitudes de fondos, que además guarda y
   retoma borradores. La lógica sin DOM está en logica.mjs.

   El overlay y el panel del modal los pinta la vista
   (gastos/partials/formulario_modal.ejs); este componente llena el panel y
   lo abre o cierra con IntranetModal (modal.js), como el resto de los modales
   de la intranet. */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import * as L from "./logica.mjs";
import * as api from "./api.mjs";
import { FilaDesglose } from "./FilaDesglose.jsx";
import { CuentaDestino } from "./CuentaDestino.jsx";
import { BotonOcupable, ChipsAdjuntos, Icono, Obligatorio, traeArchivos } from "./piezas.jsx";

const ZONA_SUELTOS = "dropzone";

function avisar(msg, tono) {
  if (window.IntranetToast) window.IntranetToast.show(msg, { tone: tono || "ok" });
}

function liberarBlob(adj) {
  if (!adj || !adj.url || adj.url.indexOf("blob:") !== 0) return;
  try {
    URL.revokeObjectURL(adj.url);
  } catch (err) { /* ya liberado */ }
}

function quitarDeLista(lista, index) {
  return lista.filter((_, i) => i !== index);
}

export function FormularioGasto({ config, overlay }) {
  const decimales = config.moneda.decimales;
  const maxBytes = Number(config.maxMb || 20) * 1024 * 1024;

  const [cuentas, setCuentas] = useState(config.banco ? config.banco.cuentas : []);
  const [estado, setEstado] = useState(() => L.estadoAlAbrir(config, "rendicion", null, null, cuentas));
  // null o el botón que está trabajando: "enviar", "borrador" o "eliminar".
  const [ocupado, setOcupado] = useState(null);
  const [textoEstado, setTextoEstado] = useState("");
  const [error, setError] = useState("");
  // Zona de comprobantes con un archivo encima: "dropzone" o la clave de una línea.
  const [zonaSobre, setZonaSobre] = useState(null);
  const [eliminandoCuenta, setEliminandoCuenta] = useState(null);

  const formRef = useRef(null);
  const archivoRef = useRef(null);
  // A qué se adjunta lo que se elija en el selector: "" (sueltos) o una línea.
  const destinoAdjunto = useRef("");
  // Hay cambios que se perderían al cerrar.
  const sucio = useRef(false);
  // Se guardó o borró algo: la lista de detrás ya no está al día.
  const listaDesactualizada = useRef(false);
  const confirmandoCierre = useRef(false);
  /* Subidos al bucket en este guardado, todavía no persistidos. Si el POST
     falla o el usuario cierra, se borran. Los del borrador los administra
     el servidor. */
  const pendientes = useRef([]);

  // Lo último que se pintó, para los oyentes globales y los pasos async.
  const vivo = useRef(null);
  useLayoutEffect(() => {
    vivo.current = { estado, cuentas, ocupado };
  });

  const esRendicion = estado.kind === "rendicion";
  const bloqueado = ocupado !== null;
  const moneda = (valor) => L.formatearMoneda(valor, decimales, config.molde);

  function marcarSucio() {
    sucio.current = true;
  }

  function mostrarError(problema) {
    const el = problema.campo && formRef.current ? formRef.current.querySelector(problema.campo) : null;
    if (el) {
      el.focus();
      if (el.scrollIntoView) el.scrollIntoView({ block: "center" });
    }
    setError(problema.msg);
  }

  // ── Comprobantes pendientes ──────────────────────────────────────────────

  function descartarPendientes(alSalir) {
    const refs = pendientes.current;
    pendientes.current = [];
    api.descartarArchivos(refs, alSalir);
  }

  function liberarBlobsLocales(e) {
    L.todosLosAdjuntos(e).filter(L.esAdjuntoLocal).forEach(liberarBlob);
  }

  function descartarSiPendiente(adj) {
    if (L.esAdjuntoLocal(adj)) {
      liberarBlob(adj);
      return;
    }
    const ref = adj.public_id || adj.url;
    const i = pendientes.current.indexOf(ref);
    if (i !== -1) {
      pendientes.current.splice(i, 1);
      api.descartarArchivos([ref]);
    }
  }

  // ── Abrir y cerrar ───────────────────────────────────────────────────────

  function abrir(kind, borrador, opciones) {
    const actual = vivo.current;
    liberarBlobsLocales(actual.estado);
    descartarPendientes();
    flushSync(() => {
      setEstado(L.estadoAlAbrir(config, kind, borrador, opciones, actual.cuentas));
      setOcupado(null);
      setError("");
      setZonaSobre(null);
      setTextoEstado(borrador ? L.textoBorrador(borrador.id, borrador.updated_at) : "");
    });
    sucio.current = false;

    window.IntranetModal.open(overlay);
    const cuerpo = overlay.querySelector(".gasto-modal__body");
    if (cuerpo) cuerpo.scrollTop = 0;
    // En móvil enfocar abriría el teclado encima de todo el formulario.
    if (window.matchMedia("(min-width: 769px)").matches) {
      setTimeout(() => {
        const titulo = document.getElementById("titulo");
        if (titulo) titulo.focus();
      }, 80);
    }
  }

  async function abrirBorrador(id) {
    if (!/^\d+$/.test(String(id))) return;
    try {
      const borrador = await api.abrirBorrador(id);
      abrir(borrador.kind, borrador);
    } catch (err) {
      avisar(L.mensajeDeRed(err, "No se pudo abrir el borrador"), "error");
    }
  }

  async function cerrar() {
    if (vivo.current.ocupado || confirmandoCierre.current) return;
    if (sucio.current) {
      confirmandoCierre.current = true;
      const salir = await window.IntranetDialog.confirm({
        title: "¿Cerrar sin guardar?",
        message: "Tienes cambios sin guardar en esta solicitud. Si cierras, se pierden.",
        acceptLabel: "Cerrar sin guardar",
        cancelLabel: "Seguir editando",
        tone: "peligro",
      });
      confirmandoCierre.current = false;
      if (!salir) return;
    }
    sucio.current = false;
    // Los File locales se sueltan; lo subido en un guardado fallido se borra.
    liberarBlobsLocales(vivo.current.estado);
    descartarPendientes();
    window.IntranetModal.close(overlay);
    if (listaDesactualizada.current) {
      setTimeout(() => window.location.reload(), window.IntranetModal.ANIM_MS);
    }
  }

  // Los oyentes globales se registran una vez y llaman siempre a la versión
  // más reciente de abrir y cerrar.
  const acciones = useRef(null);
  acciones.current = { abrir, abrirBorrador, cerrar };

  useEffect(() => {
    function alHacerClic(e) {
      const nueva = e.target.closest("[data-abrir-gasto]");
      if (nueva) {
        e.preventDefault();
        acciones.current.abrir(nueva.dataset.abrirGasto, null, { fondoId: nueva.dataset.fondo });
        return;
      }
      const borrador = e.target.closest("[data-abrir-borrador]");
      if (borrador) {
        e.preventDefault();
        acciones.current.abrirBorrador(borrador.dataset.abrirBorrador);
      }
    }

    // data-dismiss="false" apaga el Escape genérico de modal.js: aquí se
    // cierra igual, pero preguntando si hay cambios. Sólo si este modal es el
    // de arriba: con el aviso de cambios abierto, Escape es para el aviso.
    function alPulsarTecla(e) {
      if (e.key !== "Escape" || e.defaultPrevented || !window.IntranetModal.isOpen(overlay)) return;
      if (window.IntranetModal.top && window.IntranetModal.top() !== overlay) return;
      acciones.current.cerrar();
    }

    function antesDeSalir(e) {
      if (window.IntranetModal.isOpen(overlay) && sucio.current) {
        e.preventDefault();
        e.returnValue = "";
      }
    }

    // pagehide y no beforeunload: éste se dispara aunque el usuario luego
    // cancele la salida, y borraría archivos de un formulario que sigue abierto.
    function alOcultarPagina() {
      descartarPendientes(true);
    }

    /* Un archivo soltado fuera de las zonas no debe abrirse en la pestaña y
       hacer perder todo lo escrito. */
    function fueraDeZona(e) {
      if (!traeArchivos(e)) return;
      if (e.target.closest && e.target.closest("#dropzone, [data-col='attachments']")) return;
      e.preventDefault();
    }

    document.addEventListener("click", alHacerClic);
    document.addEventListener("keydown", alPulsarTecla);
    window.addEventListener("beforeunload", antesDeSalir);
    window.addEventListener("pagehide", alOcultarPagina);
    window.addEventListener("dragover", fueraDeZona);
    window.addEventListener("drop", fueraDeZona);

    // Enlaces directos: /gastos?nueva=rendicion o /gastos?borrador=123456.
    const params = new URLSearchParams(window.location.search);
    const nueva = params.get("nueva");
    const borrador = params.get("borrador");
    if (nueva || borrador) {
      params.delete("nueva");
      params.delete("borrador");
      const query = params.toString();
      window.history.replaceState(null, "", window.location.pathname + (query ? "?" + query : ""));
      if (borrador) acciones.current.abrirBorrador(borrador);
      else if (nueva === "rendicion" || nueva === "fondos") acciones.current.abrir(nueva);
    }

    return () => {
      document.removeEventListener("click", alHacerClic);
      document.removeEventListener("keydown", alPulsarTecla);
      window.removeEventListener("beforeunload", antesDeSalir);
      window.removeEventListener("pagehide", alOcultarPagina);
      window.removeEventListener("dragover", fueraDeZona);
      window.removeEventListener("drop", fueraDeZona);
    };
  }, []);

  // ── Desglose ─────────────────────────────────────────────────────────────

  function actualizarFila(key, fn) {
    setEstado((s) => ({ ...s, filas: s.filas.map((f) => (f.key === key ? fn(f) : f)) }));
  }

  function enfocar(selector) {
    const el = formRef.current && formRef.current.querySelector(selector);
    if (el) el.focus();
  }

  const accionesFila = {
    cambiarFila(key, campo, valor) {
      actualizarFila(key, (f) => ({ ...f, [campo]: valor }));
    },
    cambiarCategoria(key, categoria) {
      flushSync(() => actualizarFila(key, (f) => L.cambiarCategoria(f, categoria, decimales)));
      const fila = `.gasto-item-fila[data-key="${key}"] `;
      if (categoria === L.CATEGORIA_CON_DIAS) enfocar(fila + '[data-campo="days"]');
      if (categoria === L.CATEGORIA_COMBUSTIBLE) enfocar(fila + '[data-campo="yield_km_l"]');
    },
    formatearMonto(key) {
      actualizarFila(key, (f) =>
        f.category === L.CATEGORIA_COMBUSTIBLE ? f : { ...f, amount: L.formatearCampoMonto(f.amount, decimales) },
      );
    },
    quitarFila(key) {
      const fila = estado.filas.find((f) => f.key === key);
      if (!fila || estado.filas.length <= 1) return;
      fila.adjuntos.forEach(descartarSiPendiente);
      setEstado((s) => ({ ...s, filas: s.filas.filter((f) => f.key !== key) }));
      marcarSucio();
    },
    quitarAdjunto(key, index) {
      const fila = estado.filas.find((f) => f.key === key);
      if (!fila || !fila.adjuntos[index]) return;
      descartarSiPendiente(fila.adjuntos[index]);
      actualizarFila(key, (f) => ({ ...f, adjuntos: quitarDeLista(f.adjuntos, index) }));
      marcarSucio();
    },
    elegirArchivos,
    adjuntar,
    marcarZona: setZonaSobre,
  };

  function agregarFila() {
    if (estado.filas.length >= L.MAX_FILAS) return;
    const key = L.siguienteClave(estado.filas);
    flushSync(() => setEstado((s) => ({ ...s, filas: s.filas.concat(L.filaVacia(key)) })));
    enfocar(`.gasto-item-fila[data-key="${key}"] input, .gasto-item-fila[data-key="${key}"] select`);
  }

  // ── Comprobantes ─────────────────────────────────────────────────────────

  function elegirArchivos(destino) {
    if (ocupado) return;
    destinoAdjunto.current = destino || "";
    archivoRef.current.click();
  }

  /* Los File se quedan en el navegador (con una url blob: para verlos) hasta
     guardar o enviar. */
  function adjuntar(archivos, key) {
    if (ocupado || !archivos.length) return;
    setError("");
    let cuantos = L.todosLosAdjuntos(estado).length;
    let problema = "";
    const nuevos = [];
    for (const file of archivos) {
      if (cuantos >= L.MAX_ADJUNTOS) {
        problema = "Máximo " + L.MAX_ADJUNTOS + " comprobantes por solicitud.";
        break;
      }
      if (file.size > maxBytes) {
        problema = '"' + file.name + '" supera los ' + config.maxMb + " MB.";
        continue;
      }
      nuevos.push({ name: file.name, url: URL.createObjectURL(file), public_id: null, file });
      cuantos += 1;
    }
    if (problema) setError(problema);
    if (!nuevos.length) return;
    if (key) actualizarFila(key, (f) => ({ ...f, adjuntos: f.adjuntos.concat(nuevos) }));
    else setEstado((s) => ({ ...s, sueltos: s.sueltos.concat(nuevos) }));
    marcarSucio();
  }

  function quitarSuelto(index) {
    const adj = estado.sueltos[index];
    if (!adj) return;
    descartarSiPendiente(adj);
    setEstado((s) => ({ ...s, sueltos: quitarDeLista(s.sueltos, index) }));
    marcarSucio();
  }

  function arrastrandoSobreZona(e) {
    if (!traeArchivos(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setZonaSobre(ZONA_SUELTOS);
  }

  /* Sube los File que siguen en el navegador. Cada uno se reemplaza por su
     versión subida apenas termina, así un fallo a medias no repite los que
     ya subieron. */
  async function persistirAdjuntosLocales() {
    const locales = L.todosLosAdjuntos(vivo.current.estado).filter(L.esAdjuntoLocal);
    for (const adj of locales) {
      const data = await api.subirArchivo(adj.file);
      const subido = { name: adj.name, url: data.secure_url, public_id: data.public_id };
      pendientes.current.push(data.public_id || data.secure_url);
      flushSync(() => setEstado((s) => L.mapearAdjuntos(s, (a) => (a === adj ? subido : a))));
      liberarBlob(adj);
    }
  }

  // ── Guardar, enviar, eliminar ────────────────────────────────────────────

  /* Mientras sube, guarda o envía, los tres botones se bloquean y el que
     corresponde muestra el spinner; el subtítulo dice qué está pasando. */
  function ocupar(boton, texto) {
    flushSync(() => {
      setOcupado(boton);
      setTextoEstado(texto);
    });
  }

  function cuerpoActual(draft) {
    const { estado: e, cuentas: c } = vivo.current;
    return { ...L.cuerpoSolicitud(e, config, c), draft };
  }

  async function guardarBorrador() {
    if (ocupado) return;
    setError("");
    const textoPrevio = textoEstado;
    const hayLocales = L.todosLosAdjuntos(estado).some(L.esAdjuntoLocal);
    try {
      ocupar("borrador", hayLocales ? "Subiendo comprobantes…" : "Guardando…");
      await persistirAdjuntosLocales();
      ocupar("borrador", "Guardando…");
      const data = await api.guardarSolicitud(cuerpoActual(true));
      // Ya viven en el borrador: dejan de ser descartables desde el cliente.
      pendientes.current = [];
      setEstado((s) => {
        const conId = { ...s, borradorId: data.id };
        return Array.isArray(data.attachments) ? L.adjuntosDelServidor(conId, data.attachments) : conId;
      });
      sucio.current = false;
      listaDesactualizada.current = true;
      setTextoEstado(L.textoBorrador(data.id, data.updatedAt));
      avisar("Borrador guardado");
    } catch (err) {
      setTextoEstado(textoPrevio);
      avisar(L.mensajeDeRed(err, "No se pudo guardar el borrador"), "error");
    } finally {
      setOcupado(null);
    }
  }

  async function enviar(e) {
    e.preventDefault();
    if (ocupado) return;
    setError("");

    const problema = L.validar(estado, config, cuentas);
    if (problema) {
      mostrarError(problema);
      return;
    }

    const textoPrevio = textoEstado;
    const hayLocales = L.todosLosAdjuntos(estado).some(L.esAdjuntoLocal);
    try {
      ocupar("enviar", hayLocales ? "Subiendo comprobantes…" : "Enviando…");
      await persistirAdjuntosLocales();
      ocupar("enviar", "Enviando…");
      await api.guardarSolicitud(cuerpoActual(false));
      pendientes.current = [];
      sucio.current = false;
      window.location.href = "/gastos?ok=1&msg=" + encodeURIComponent("Solicitud enviada");
    } catch (err) {
      setTextoEstado(textoPrevio);
      avisar(L.mensajeDeRed(err, "No se pudo enviar la solicitud"), "error");
      setOcupado(null);
    }
  }

  async function eliminarBorrador() {
    if (!estado.borradorId || ocupado) return;
    const descartar = await window.IntranetDialog.confirm({
      title: "¿Descartar el borrador?",
      message: "Se borran también sus comprobantes. Esta acción no se puede deshacer.",
      acceptLabel: "Descartar",
      tone: "peligro",
    });
    if (!descartar) return;
    const textoPrevio = textoEstado;
    try {
      ocupar("eliminar", "Eliminando…");
      // Los guardados los borra el servidor con el borrador; los subidos
      // después del último guardado sólo los conoce el cliente.
      descartarPendientes();
      await api.eliminarBorrador(estado.borradorId);
      sucio.current = false;
      window.location.href = "/gastos?ok=1&msg=" + encodeURIComponent("Borrador eliminado");
    } catch (err) {
      setTextoEstado(textoPrevio);
      avisar(L.mensajeDeRed(err, "No se pudo eliminar el borrador"), "error");
      setOcupado(null);
    }
  }

  async function eliminarCuenta(cuenta) {
    const ok = await window.IntranetDialog.confirm({
      title: "¿Eliminar la cuenta guardada?",
      message: "Dejará de ofrecerse en tus próximas solicitudes.",
      acceptLabel: "Eliminar",
      tone: "peligro",
    });
    if (!ok) return;
    const clave = L.claveCuenta(cuenta);
    setEliminandoCuenta(clave);
    setError("");
    try {
      await api.eliminarCuenta(cuenta);
      const restantes = vivo.current.cuentas.filter((c) => L.claveCuenta(c) !== clave);
      setCuentas(restantes);
      setEstado((s) => ({ ...s, cuenta: L.seleccionTrasEliminar(s.cuenta, restantes) }));
      avisar("Cuenta eliminada");
    } catch (err) {
      avisar(L.mensajeDeRed(err, "No se pudo eliminar la cuenta"), "error");
    } finally {
      setEliminandoCuenta(null);
    }
  }

  // ── Vista ────────────────────────────────────────────────────────────────

  const s = config.solicitante;
  const centroUnico = config.centros.length === 1 ? config.centros[0] : null;
  const periodo = L.periodoVisible(estado, config);
  const bloqueos = L.bloqueosDelFondo(estado, config);
  const total = L.totalFilas(estado.filas, decimales);
  const fondo = L.fondoActivo(estado, config);
  const asignado = fondo ? fondo.monto : null;
  const saldo = L.saldoDe(total, asignado);
  const maxPeriodo = esRendicion ? config.hoy : undefined;

  return (
    <>
      {/* Sin data-modal-close: el cierre pregunta si hay cambios sin guardar. */}
      <button type="button" className="modal-close" data-gasto-cerrar aria-label="Cerrar" onClick={cerrar}>
        ×
      </button>

      <div className="modal-head">
        <h2 className="modal-title" id="modalGastoTitulo">{L.TITULOS[estado.kind]}</h2>
        <p className="modal-subtitle gasto-modal__estado" id="modalGastoEstado" aria-live="polite">{textoEstado}</p>
      </div>

      <form
        className="gasto-form"
        id="formGasto"
        noValidate
        data-kind={estado.kind}
        ref={formRef}
        onSubmit={enviar}
        onChange={marcarSucio}
      >
        <div className="modal-body gasto-modal__body">

          {/* 0. Fondo que se rinde (sólo rendiciones y sólo si hay fondos por
              rendir). Relación 1:1: cada fondo aprobado se rinde en una
              rendición. Sin fondos por rendir no se pregunta: la rendición
              es un reembolso. */}
          {config.fondos.length > 0 && (
            <section className="gasto-seccion" id="seccionFondo" data-solo="rendicion" hidden={!esRendicion} aria-labelledby="secFondo">
              <h3 className="gasto-seccion__titulo" id="secFondo">¿Qué vas a rendir? <Obligatorio /></h3>
              <div className="gasto-cuentas" role="radiogroup" aria-labelledby="secFondo">
                {config.fondos.map((fd) => (
                  <label key={fd.id} className="gasto-cuenta gasto-cuenta__opcion gasto-fondo">
                    <input
                      type="radio"
                      name="fund_request_id"
                      value={fd.id}
                      checked={estado.fondoId === fd.id}
                      onChange={() => setEstado((st) => L.elegirFondo(st, config, fd.id))}
                    />
                    <span className="gasto-cuenta__texto">
                      <strong>#{fd.id} · {fd.montoTexto}</strong>
                      <span>{fd.titulo}</span>
                    </span>
                  </label>
                ))}
                <label className="gasto-cuenta gasto-cuenta--nueva">
                  <input
                    type="radio"
                    name="fund_request_id"
                    value="reembolso"
                    checked={estado.fondoId === "reembolso"}
                    onChange={() => setEstado((st) => L.elegirFondo(st, config, "reembolso"))}
                  />
                  <span className="gasto-cuenta__texto">
                    <strong>Sin fondo</strong>
                    <span>Reembolso de lo que pagaste</span>
                  </span>
                </label>
              </div>
              <p className="gasto-fondo-aviso" id="avisoFondo" hidden={!estado.avisoFondo}>
                El fondo de este borrador ya no está por rendir. Elige otro o marca «Sin fondo».
              </p>
            </section>
          )}

          {/* 1. Solicitante: datos de la ficha, sólo lectura. */}
          <section className="gasto-ficha" aria-labelledby="secSolicitante">
            <h3 className="gasto-ficha__titulo" id="secSolicitante">Solicitante</h3>
            <dl className="gasto-resumen">
              <div><dt>Nombre</dt><dd>{s.nombre}</dd></div>
              <div><dt>{s.documentoLabel}</dt><dd>{s.documento}</dd></div>
              <div><dt>Área</dt><dd>{s.area}</dd></div>
              <div><dt>Jefatura</dt><dd>{s.jefatura}</dd></div>
              {centroUnico && (
                <div><dt>Centro de costo</dt><dd>{centroUnico.code} · {centroUnico.name}</dd></div>
              )}
            </dl>
            {!centroUnico && (
              <div className="gasto-centros-campo">
                <span className="gasto-label" id="labelCentro">Centro de costo <Obligatorio /></span>
                <div className="gasto-centros" role="radiogroup" aria-labelledby="labelCentro">
                  {config.centros.map((c) => (
                    <label key={c.id} className="gasto-centro">
                      <input
                        type="radio"
                        name="cost_center_id"
                        value={c.id}
                        checked={estado.centroId === c.id}
                        onChange={() => setEstado((st) => ({ ...st, centroId: c.id }))}
                      />
                      <span className="gasto-centro__texto">
                        <strong>{c.code}</strong>
                        <span>{c.name}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* 2. Solicitud. En fondos el período es el viaje (obligatorio al
              enviar). En un reembolso sigue siendo opcional. */}
          <section className="gasto-seccion" aria-labelledby="secSolicitud">
            <h3 className="gasto-seccion__titulo" id="secSolicitud">Solicitud</h3>

            <div className="campo-form">
              <label htmlFor="titulo">Asunto <Obligatorio /></label>
              <input
                type="text"
                id="titulo"
                maxLength={200}
                placeholder={esRendicion ? "Ej: Compra de disco SSD para notebook" : "Ej: Compra de insumos de bodega"}
                value={estado.titulo}
                onChange={(e) => setEstado((st) => ({ ...st, titulo: e.target.value }))}
              />
            </div>

            <div className="gasto-grid-2">
              <div className="campo-form">
                <label htmlFor="destino">Lugar de destino</label>
                <input
                  type="text"
                  id="destino"
                  maxLength={150}
                  placeholder="Ej: Antofagasta"
                  value={estado.destino}
                  readOnly={bloqueos.destino}
                  onChange={(e) => setEstado((st) => ({ ...st, destino: e.target.value }))}
                />
              </div>
              <div className="campo-form">
                <span className="gasto-label" id="labelPeriodo">
                  <span data-solo="fondos" hidden={esRendicion}>Período del viaje <Obligatorio /></span>
                  <span data-solo="rendicion" hidden={!esRendicion}>Período de gastos</span>
                </span>
                <div className="gasto-periodo" role="group" aria-labelledby="labelPeriodo">
                  <input
                    type="date"
                    id="periodoDesde"
                    aria-label="Desde"
                    max={maxPeriodo}
                    value={periodo.desde}
                    readOnly={bloqueos.periodo}
                    onChange={(e) => setEstado((st) => L.cambiarPeriodo(st, "desde", e.target.value))}
                  />
                  <span aria-hidden="true">a</span>
                  <input
                    type="date"
                    id="periodoHasta"
                    aria-label="Hasta"
                    max={maxPeriodo}
                    value={periodo.hasta}
                    readOnly={bloqueos.periodo}
                    onChange={(e) => setEstado((st) => L.cambiarPeriodo(st, "hasta", e.target.value))}
                  />
                </div>
              </div>
            </div>

            <div className="campo-form">
              <label htmlFor="descripcion">Descripción</label>
              <textarea
                id="descripcion"
                maxLength={4000}
                rows={2}
                value={estado.descripcion}
                onChange={(e) => setEstado((st) => ({ ...st, descripcion: e.target.value }))}
              />
            </div>
          </section>

          {/* 3. Desglose */}
          <section className="gasto-seccion" aria-labelledby="secDesglose">
            <h3 className="gasto-seccion__titulo" id="secDesglose">Desglose <Obligatorio /></h3>

            <div className="gasto-items" id="gastoItems" role="group" aria-labelledby="secDesglose">
              <div className="gasto-items__head" aria-hidden="true">
                <span>Fecha</span>
                <span>Categoría</span>
                <span>Detalle</span>
                <span>Monto</span>
                <span></span>
              </div>
              {estado.filas.map((fila) => (
                <FilaDesglose
                  key={fila.key}
                  fila={fila}
                  config={config}
                  esRendicion={esRendicion}
                  unica={estado.filas.length <= 1}
                  bloqueado={bloqueado}
                  sobre={zonaSobre === fila.key}
                  acciones={accionesFila}
                />
              ))}
            </div>

            <div className="gasto-items__pie">
              <button type="button" className="gasto-btn-secundario" id="btnAgregarFila" onClick={agregarFila}>
                + Agregar línea
              </button>
              {/* Pie de la planilla. El saldo lo calcula el cliente; el servidor lo deriva. */}
              <dl className="gasto-montos">
                <div className="gasto-montos__total">
                  <dt>Total gastos</dt>
                  <dd><strong id="totalCalculado">{moneda(total)}</strong></dd>
                </div>
                {/* El asignado lo pone el sistema (monto del fondo elegido); no se escribe. */}
                <div data-solo="rendicion" hidden={!esRendicion}>
                  <dt>Fondo asignado</dt>
                  <dd id="fondoAsignadoValor">{asignado === null ? "Sin fondo" : moneda(asignado)}</dd>
                </div>
                <div className="gasto-montos__saldo" data-solo="rendicion" hidden={!esRendicion}>
                  <dt id="saldoEtiqueta">{saldo.etiqueta}</dt>
                  <dd id="saldoValor" aria-live="polite">{moneda(saldo.valor)}</dd>
                </div>
              </dl>
            </div>
          </section>

          {/* 4. Comprobantes de la solicitud de fondos (opcionales). En una
              rendición cada línea del desglose lleva el suyo. El input queda
              fuera de la zona: su click programático burbujearía hasta la
              zona y volvería a abrir el selector. */}
          <input
            type="file"
            id="adjuntoInput"
            multiple
            hidden
            ref={archivoRef}
            onChange={(e) => {
              const archivos = Array.from(e.target.files);
              e.target.value = "";
              const destino = destinoAdjunto.current;
              destinoAdjunto.current = "";
              adjuntar(archivos, destino || undefined);
            }}
          />
          <section className="gasto-seccion" aria-labelledby="secComprobantes" data-solo="fondos" hidden={esRendicion}>
            <h3 className="gasto-seccion__titulo" id="secComprobantes">Comprobantes</h3>
            <div
              className={"gasto-dropzone" + (zonaSobre === ZONA_SUELTOS ? " is-over" : "")}
              id="dropzone"
              onClick={() => elegirArchivos("")}
              onDragEnter={arrastrandoSobreZona}
              onDragOver={arrastrandoSobreZona}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) setZonaSobre(null);
              }}
              onDrop={(e) => {
                if (!traeArchivos(e)) return;
                e.preventDefault();
                setZonaSobre(null);
                adjuntar(Array.from(e.dataTransfer.files));
              }}
            >
              <Icono className="gasto-dropzone__icono" svg={config.iconos.uploadCloud} />
              <p id="dropzoneTexto">
                Arrastra tus archivos aquí o{" "}
                <button type="button" className="gasto-dropzone__boton">elige archivos</button>
              </p>
              <span className="gasto-dropzone__nota">Máx. {config.maxMb} MB por archivo</span>
            </div>
            <ul className="gasto-adjuntos" id="listaAdjuntos">
              <ChipsAdjuntos adjuntos={estado.sueltos} bloqueado={bloqueado} onQuitar={quitarSuelto} />
            </ul>
          </section>

          {/* 5. Transferencia */}
          {config.banco && (
            <CuentaDestino
              banco={config.banco}
              cuentas={cuentas}
              cuenta={estado.cuenta}
              onCuenta={(fn) => setEstado((st) => ({ ...st, cuenta: fn(st.cuenta) }))}
              titular={{ nombre: s.nombre, documento: s.documento, email: s.email }}
              iconoBasura={config.iconos.trash}
              eliminando={eliminandoCuenta}
              onEliminar={eliminarCuenta}
            />
          )}
        </div>

        <div className="modal-foot gasto-modal__foot">
          <div className="gasto-form-error" id="formError" role="alert" style={{ display: error ? "block" : "none" }}>
            {error}
          </div>
          <div className="modal-foot__start">
            <BotonOcupable
              type="button"
              className="btn-peligro-suave"
              id="btnEliminarBorrador"
              hidden={!estado.borradorId}
              ocupado={ocupado === "eliminar"}
              bloqueado={bloqueado}
              onClick={eliminarBorrador}
            >
              Eliminar borrador
            </BotonOcupable>
          </div>
          <BotonOcupable
            type="button"
            className="btn-secundario"
            id="btnGuardarBorrador"
            ocupado={ocupado === "borrador"}
            bloqueado={bloqueado}
            onClick={guardarBorrador}
          >
            Guardar borrador
          </BotonOcupable>
          <BotonOcupable
            type="submit"
            className="btn-primario"
            id="btnEnviar"
            ocupado={ocupado === "enviar"}
            bloqueado={bloqueado}
          >
            Enviar solicitud
          </BotonOcupable>
        </div>
      </form>
    </>
  );
}
