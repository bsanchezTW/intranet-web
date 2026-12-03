/* Lógica del formulario de gastos sin React ni DOM: montos, filas, período,
   validación y el cuerpo que se envía. Va aparte para probarla con node:test
   (test/gastos-form-logica.test.js).

   El total, el saldo, el período y el número de la CuentaRUT que se calculan
   aquí son conveniencias: el servidor los recalcula y nunca confía en lo que
   llegue del cliente. */

export const MAX_FILAS = 50;
export const MAX_ADJUNTOS = 50;
export const CATEGORIA_CON_DIAS = "hospedaje";
export const CATEGORIA_COMBUSTIBLE = "combustible";
export const TIPO_CUENTA_RUT = "rut";
export const TITULOS = { rendicion: "Rendición de gastos", fondos: "Solicitud de fondos" };
const CAMPOS_COMBUSTIBLE = ["yield_km_l", "distance_km", "price_per_liter"];

// ── Montos ─────────────────────────────────────────────────────────────────

/* Acepta "45.000" y "45000,50": se descartan los separadores de miles y la
   coma se trata como decimal. Es la misma normalización que hace el servidor
   en expenseRequestService.parseAmount. */
export function parseMonto(valor) {
  const raw = String(valor || "").trim();
  if (!raw) return 0;
  const n = Number(raw.replace(/\s/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? n : 0;
}

export function agruparMiles(digitos) {
  return digitos.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/* El símbolo de la moneda sale del molde que el servidor formatea
   (formatMoney(0)), así no se duplica la config de país en el cliente. */
export function formatearMoneda(valor, decimales, molde) {
  const partes = String(molde || "").match(/^([^\d]*)/);
  const prefijo = partes ? partes[1] : "";
  const numero = valor.toFixed(decimales);
  const enteros = agruparMiles(numero.split(".")[0]);
  const resto = decimales ? "," + numero.split(".")[1] : "";
  return prefijo + enteros + resto;
}

/* En monedas sin decimales el monto se deja con puntos de miles al salir del
   campo: "45000" se lee "45.000". Con decimales se respeta lo tecleado. */
export function formatearCampoMonto(valor, decimales) {
  if (decimales) return valor;
  const digitos = String(valor || "").replace(/\D/g, "").replace(/^0+(?=\d)/, "");
  return digitos ? agruparMiles(digitos) : "";
}

/* Monto guardado ("64990.00") tal como se escribiría en el campo. Una línea
   de borrador sin monto llega como null y queda vacía; un 0 escrito, como 0. */
export function montoParaCampo(valor, decimales) {
  if (valor === null || valor === undefined || valor === "") return "";
  const n = Number(valor);
  if (!Number.isFinite(n)) return "";
  return decimales ? String(n).replace(".", ",") : agruparMiles(String(Math.round(n)));
}

export function decimalParaCampo(valor) {
  if (valor === null || valor === undefined || valor === "") return "";
  const n = Number(valor);
  if (!Number.isFinite(n)) return "";
  return String(n).replace(".", ",");
}

export function parseDecimalCampo(valor) {
  if (!String(valor || "").trim()) return null;
  const n = parseMonto(valor);
  return n > 0 ? n : null;
}

function redondearMoneda(valor, decimales) {
  const factor = Math.pow(10, decimales);
  return Math.round(valor * factor) / factor;
}

/* En combustible el monto sale de rendimiento, distancia y precio por litro:
   no se escribe a mano. */
export function montoSugeridoCombustible(fila, decimales) {
  const rendimiento = parseDecimalCampo(fila.yield_km_l);
  const distancia = parseDecimalCampo(fila.distance_km);
  if (!rendimiento || !distancia) return null;
  const litros = Math.round((distancia / rendimiento) * 100) / 100;
  const precio = parseDecimalCampo(fila.price_per_liter);
  if (!precio) return null;
  return redondearMoneda(litros * precio, decimales);
}

/* Lo que muestra el campo de monto de una fila. */
export function montoVisible(fila, decimales) {
  if (fila.category !== CATEGORIA_COMBUSTIBLE) return fila.amount;
  const sugerido = montoSugeridoCombustible(fila, decimales);
  return sugerido != null ? montoParaCampo(sugerido, decimales) : "";
}

export function totalFilas(filas, decimales) {
  return filas.reduce((total, fila) => total + parseMonto(montoVisible(fila, decimales)), 0);
}

/* Saldo = gastado - asignado. Positivo: la empresa le paga al colaborador;
   negativo: el colaborador devuelve lo que sobró. */
export function saldoDe(total, asignado) {
  const saldo = Math.round((total - (asignado || 0)) * 100) / 100;
  return {
    etiqueta: saldo < 0 ? "Debes devolver" : saldo > 0 ? "Te reembolsan" : "Sin saldo",
    valor: Math.abs(saldo),
  };
}

// ── Filas ──────────────────────────────────────────────────────────────────

/* Las claves enlazan cada línea con sus comprobantes. Las nuevas siguen a la
   mayor de las que trae un borrador, para no repetir una ("k1" dos veces
   mezclaría los comprobantes de dos líneas). */
export function siguienteClave(filas) {
  const mayor = filas.reduce((max, fila) => {
    const m = /^k(\d+)$/.exec(String(fila.key || ""));
    return m ? Math.max(max, Number(m[1])) : max;
  }, 0);
  return "k" + (mayor + 1);
}

export function filaVacia(key) {
  return {
    key,
    item_date: "",
    category: "",
    detail: "",
    amount: "",
    days: "",
    yield_km_l: "",
    distance_km: "",
    price_per_liter: "",
    adjuntos: [],
  };
}

function copiaAdjunto(a) {
  return { name: a.name, url: a.url, public_id: a.public_id };
}

export function filaDesdeBorrador(item, key, decimales) {
  const fila = filaVacia(item.key ? String(item.key) : key);
  fila.item_date = item.item_date || "";
  fila.category = item.category || "";
  fila.detail = item.detail || "";
  if (fila.category === CATEGORIA_CON_DIAS && item.days) fila.days = String(item.days);
  if (fila.category === CATEGORIA_COMBUSTIBLE && item.details) {
    fila.yield_km_l = decimalParaCampo(item.details.yield_km_l);
    fila.distance_km = decimalParaCampo(item.details.distance_km);
    fila.price_per_liter = montoParaCampo(item.details.price_per_liter, decimales);
  }
  const tieneMonto = item.amount !== null && item.amount !== undefined && item.amount !== "";
  if (tieneMonto && fila.category !== CATEGORIA_COMBUSTIBLE) {
    fila.amount = montoParaCampo(item.amount, decimales);
  }
  if (Array.isArray(item.attachments)) fila.adjuntos = item.attachments.map(copiaAdjunto);
  return fila;
}

/* Hospedaje y combustible piden datos extra; al cambiar de categoría se
   limpian los que dejan de aplicar. Al salir de combustible el monto queda
   con el último valor calculado, ya editable. */
export function cambiarCategoria(fila, categoria, decimales) {
  const nueva = { ...fila, category: categoria };
  if (categoria !== CATEGORIA_CON_DIAS) nueva.days = "";
  if (categoria !== CATEGORIA_COMBUSTIBLE) {
    if (fila.category === CATEGORIA_COMBUSTIBLE) nueva.amount = montoVisible(fila, decimales);
    CAMPOS_COMBUSTIBLE.forEach((campo) => { nueva[campo] = ""; });
  }
  return nueva;
}

export function placeholderDetalle(categoria) {
  if (categoria === CATEGORIA_COMBUSTIBLE) return "Ej: Copec Ruta 5 · patente ABCD12";
  if (categoria === CATEGORIA_CON_DIAS) return "Ej: Hotel Antofagasta";
  return "Ej: Disco SSD 1 TB";
}

// ── Fondo, período y centro ────────────────────────────────────────────────

export function fondoPorId(config, id) {
  return config.fondos.find((f) => f.id === String(id)) || null;
}

/* El fondo que se rinde, o null si es un reembolso o no se eligió. */
export function fondoActivo(estado, config) {
  if (estado.kind !== "rendicion" || !estado.fondoId || estado.fondoId === "reembolso") return null;
  return fondoPorId(config, estado.fondoId);
}

function centroValido(config, id) {
  return config.centros.length > 1 && config.centros.some((c) => c.id === String(id || ""));
}

/* Elegir un fondo propone su centro de costo (el usuario puede cambiarlo) y,
   si el fondo tiene viaje, copia su destino y período, que ya no se editan. */
export function elegirFondo(estado, config, id) {
  const fondo = id === "reembolso" ? null : fondoPorId(config, id);
  if (id !== "reembolso" && !fondo) return estado;
  const nuevo = { ...estado, fondoId: String(id), avisoFondo: false };
  if (fondo && centroValido(config, fondo.centro)) nuevo.centroId = fondo.centro;
  return aplicarViajeDelFondo(nuevo, config);
}

function aplicarViajeDelFondo(estado, config) {
  const fondo = fondoActivo(estado, config);
  if (!fondo) return estado;
  const nuevo = { ...estado };
  if (fondo.destino) nuevo.destino = fondo.destino;
  if (fondo.desde || fondo.hasta) {
    nuevo.desde = fondo.desde || "";
    nuevo.hasta = fondo.hasta || "";
    nuevo.desdeManual = true;
    nuevo.hastaManual = true;
  }
  return nuevo;
}

/* Lo que se bloquea mientras se rinde un fondo con viaje. */
export function bloqueosDelFondo(estado, config) {
  const fondo = fondoActivo(estado, config);
  return {
    destino: Boolean(fondo && fondo.destino),
    periodo: Boolean(fondo && (fondo.desde || fondo.hasta)),
  };
}

export function fechasDesglose(filas) {
  return filas.map((f) => f.item_date).filter(Boolean).sort();
}

/* Mientras el usuario no lo toque, en un reembolso el período va de la
   primera a la última fecha del desglose. En fondos es el viaje: no se
   deduce. Si rinde un fondo con viaje, se copia de ese viaje. */
export function periodoVisible(estado, config) {
  if (estado.kind === "fondos" || bloqueosDelFondo(estado, config).periodo) {
    return { desde: estado.desde, hasta: estado.hasta };
  }
  const fechas = fechasDesglose(estado.filas);
  return {
    desde: estado.desdeManual ? estado.desde : fechas[0] || "",
    hasta: estado.hastaManual ? estado.hasta : fechas[fechas.length - 1] || "",
  };
}

/* Escribir una fecha la fija; borrarla vuelve a la deducida. */
export function cambiarPeriodo(estado, extremo, valor) {
  return { ...estado, [extremo]: valor, [extremo + "Manual"]: Boolean(valor) };
}

export function centroElegido(estado, config) {
  if (config.centros.length === 1) return config.centros[0].id;
  return estado.centroId || "";
}

// ── Cuenta de destino ──────────────────────────────────────────────────────

export function claveCuenta(c) {
  return [c.bank_code, c.account_type, c.account_number].join("|");
}

export function cuentaVacia(cuentas) {
  return {
    seleccion: cuentas.length ? claveCuenta(cuentas[0]) : "nueva",
    codigo: "",
    tipo: "",
    numero: "",
    numeroAuto: false,
    guardar: true,
  };
}

export function usandoGuardada(cuenta, cuentas) {
  return cuenta.seleccion !== "nueva" && cuentas.some((c) => claveCuenta(c) === cuenta.seleccion);
}

/* La CuentaRUT sólo existe en Banco Estado y su número es el RUT sin dígito
   verificador: se rellena solo y no se edita. Al salir de ese caso se borra
   el número calculado para no dejar un RUT donde va otra cuenta. */
export function sincronizarCuenta(cuenta, banco) {
  const nueva = { ...cuenta };
  if (nueva.codigo !== banco.bancoEstado && nueva.tipo === TIPO_CUENTA_RUT) nueva.tipo = "";
  const esRut = nueva.codigo === banco.bancoEstado && nueva.tipo === TIPO_CUENTA_RUT;
  if (esRut) {
    nueva.numero = banco.cuentaRut;
    nueva.numeroAuto = true;
  } else if (nueva.numeroAuto) {
    nueva.numero = "";
    nueva.numeroAuto = false;
  }
  return nueva;
}

export function esCuentaRut(cuenta, banco) {
  return cuenta.codigo === banco.bancoEstado && cuenta.tipo === TIPO_CUENTA_RUT;
}

/* La cuenta de un borrador: si es una guardada se marca; si no, se rellena
   como cuenta nueva. */
export function cuentaDesdeBorrador(guardada, cuentas, banco) {
  const base = cuentaVacia(cuentas);
  if (!guardada) return base;
  const existente = cuentas.find((c) => claveCuenta(c) === claveCuenta(guardada));
  if (existente) return { ...base, seleccion: claveCuenta(existente) };
  const nueva = sincronizarCuenta(
    { ...base, seleccion: "nueva", codigo: guardada.bank_code || "", tipo: guardada.account_type || "" },
    banco,
  );
  if (!nueva.numeroAuto) nueva.numero = guardada.account_number || "";
  return nueva;
}

/* Tras eliminar una cuenta guardada: si era la elegida, pasa a la primera que
   quede; si no queda ninguna, a cuenta nueva. */
export function seleccionTrasEliminar(cuenta, restantes) {
  if (cuenta.seleccion === "nueva" || restantes.some((c) => claveCuenta(c) === cuenta.seleccion)) {
    return cuenta;
  }
  return { ...cuenta, seleccion: restantes.length ? claveCuenta(restantes[0]) : "nueva" };
}

// ── Estado al abrir ────────────────────────────────────────────────────────

/* Todo lo que el formulario muestra al abrirse: vacío, desde un borrador o
   con un fondo ya elegido (botón «Rendir»). */
export function estadoAlAbrir(config, kind, borrador, opciones, cuentas) {
  const decimales = config.moneda.decimales;
  let estado = {
    kind: kind === "fondos" ? "fondos" : "rendicion",
    borradorId: null,
    borradorFecha: null,
    fondoId: "",
    avisoFondo: false,
    centroId: "",
    titulo: "",
    destino: "",
    descripcion: "",
    desde: "",
    hasta: "",
    desdeManual: false,
    hastaManual: false,
    filas: [],
    sueltos: [],
    cuenta: cuentaVacia(cuentas),
  };

  if (borrador) {
    estado.borradorId = borrador.id;
    estado.borradorFecha = borrador.updated_at || null;
    estado.titulo = borrador.title || "";
    estado.descripcion = borrador.description || "";
    estado.destino = borrador.destination || "";

    // Primero el fondo (propone su centro) y después el centro guardado, que manda.
    if (borrador.fund_request_id && estado.kind === "rendicion") {
      const elegido = elegirFondo(estado, config, String(borrador.fund_request_id));
      if (elegido === estado) estado.avisoFondo = true;
      else estado = elegido;
    }
    if (centroValido(config, borrador.cost_center_id)) estado.centroId = String(borrador.cost_center_id);

    const filas = [];
    (borrador.items || []).forEach((item) => {
      if (filas.length < MAX_FILAS) filas.push(filaDesdeBorrador(item, siguienteClave(filas), decimales));
    });
    if (!filas.length) filas.push(filaVacia("k1"));
    estado.filas = filas;

    // Un extremo que coincide con las fechas del desglose sigue siendo
    // automático; sólo uno distinto se considera escrito a mano.
    if (!bloqueosDelFondo(estado, config).periodo) {
      const fechas = estado.kind === "fondos" ? [] : fechasDesglose(filas);
      const derivadoDesde = fechas[0] || "";
      const derivadoHasta = fechas[fechas.length - 1] || "";
      estado.desde = borrador.period_start || derivadoDesde;
      estado.hasta = borrador.period_end || derivadoHasta;
      estado.desdeManual = Boolean(borrador.period_start && borrador.period_start !== derivadoDesde);
      estado.hastaManual = Boolean(borrador.period_end && borrador.period_end !== derivadoHasta);
    }

    const sueltos = (borrador.attachments || []).map(copiaAdjunto);
    if (estado.kind === "fondos") {
      estado.sueltos = sueltos;
    } else if (sueltos.length) {
      // Borradores viejos: los comprobantes eran de la solicitud, no de la línea.
      filas[0] = { ...filas[0], adjuntos: filas[0].adjuntos.concat(sueltos) };
    }

    if (config.banco) estado.cuenta = cuentaDesdeBorrador(borrador.bank_account, cuentas, config.banco);
  } else {
    estado.filas = [filaVacia("k1")];
  }

  if (opciones && opciones.fondoId && estado.kind === "rendicion") {
    estado = elegirFondo(estado, config, String(opciones.fondoId));
  }
  return estado;
}

// ── Comprobantes ───────────────────────────────────────────────────────────

export function todosLosAdjuntos(estado) {
  if (estado.kind !== "rendicion") return estado.sueltos;
  return estado.filas.flatMap((f) => f.adjuntos);
}

export function esAdjuntoLocal(adj) {
  return Boolean(adj && adj.file);
}

/* Aplica fn a cada comprobante (de las líneas o sueltos) y devuelve el estado
   nuevo. */
export function mapearAdjuntos(estado, fn) {
  return {
    ...estado,
    sueltos: estado.sueltos.map(fn),
    filas: estado.filas.map((f) => ({ ...f, adjuntos: f.adjuntos.map(fn) })),
  };
}

/* Tras guardar un borrador el servidor renombra los comprobantes: el próximo
   guardado debe mandar las rutas nuevas, porque las temporales ya no existen. */
export function adjuntosDelServidor(estado, adjuntos) {
  if (estado.kind !== "rendicion") {
    return { ...estado, sueltos: adjuntos.map(copiaAdjunto) };
  }
  const porClave = {};
  adjuntos.forEach((a) => {
    if (!a.item_key) return;
    (porClave[a.item_key] = porClave[a.item_key] || []).push(copiaAdjunto(a));
  });
  return { ...estado, filas: estado.filas.map((f) => ({ ...f, adjuntos: porClave[f.key] || [] })) };
}

// ── Lo que se envía ────────────────────────────────────────────────────────

function filaUsada(fila, decimales) {
  return Boolean(
    fila.detail.trim() ||
    String(montoVisible(fila, decimales)).trim() ||
    fila.category ||
    fila.item_date ||
    fila.adjuntos.length,
  );
}

export function leerItems(estado, decimales) {
  return estado.filas
    .map((fila, index) => ({ fila, index }))
    .filter(({ fila }) => filaUsada(fila, decimales))
    .map(({ fila, index }) => ({
      key: fila.key,
      item_date: fila.item_date,
      category: fila.category,
      days: fila.category === CATEGORIA_CON_DIAS ? fila.days : "",
      detail: fila.detail,
      amount: montoVisible(fila, decimales),
      details: fila.category === CATEGORIA_COMBUSTIBLE
        ? {
            yield_km_l: fila.yield_km_l,
            distance_km: fila.distance_km,
            price_per_liter: fila.price_per_liter,
          }
        : null,
      sort_order: index,
    }));
}

function leerAdjuntosPorItem(estado) {
  return estado.filas.flatMap((fila) =>
    fila.adjuntos.map((a) => ({ name: a.name, url: a.url, public_id: a.public_id, item_key: fila.key })),
  );
}

function leerCuenta(estado, cuentas) {
  const cuenta = estado.cuenta;
  if (usandoGuardada(cuenta, cuentas)) {
    const c = cuentas.find((x) => claveCuenta(x) === cuenta.seleccion);
    return {
      bank_account: { bank_code: c.bank_code, account_type: c.account_type, account_number: c.account_number },
      save_bank_account: false,
    };
  }
  return {
    bank_account: { bank_code: cuenta.codigo, account_type: cuenta.tipo, account_number: cuenta.numero },
    save_bank_account: cuenta.guardar,
  };
}

export function cuerpoSolicitud(estado, config, cuentas) {
  const periodo = periodoVisible(estado, config);
  const cuerpo = {
    id: estado.borradorId,
    kind: estado.kind,
    // "" sin elegir, "reembolso" o el id del fondo. El servidor lo valida.
    fund_request_id: estado.kind === "rendicion" ? estado.fondoId : "",
    title: estado.titulo,
    destination: estado.destino,
    period_start: periodo.desde || periodo.hasta,
    period_end: periodo.hasta || periodo.desde,
    description: estado.descripcion,
    items: leerItems(estado, config.moneda.decimales),
    attachments: estado.kind === "rendicion"
      ? leerAdjuntosPorItem(estado)
      : estado.sueltos.map(copiaAdjunto),
    needed_by: "",
    cost_center_id: centroElegido(estado, config),
  };
  if (config.banco) Object.assign(cuerpo, leerCuenta(estado, cuentas));
  return cuerpo;
}

// ── Validación ─────────────────────────────────────────────────────────────

const enFila = (key, selector) => `.gasto-item-fila[data-key="${key}"] ${selector}`;
const campoDeFila = (key, campo) => enFila(key, `[data-campo="${campo}"]`);

/* Misma validación que normalizeItems, para señalar la fila exacta sin ir al
   servidor. Devuelve el mensaje y el selector del campo a enfocar, o null. */
function validarItems(estado, decimales) {
  let alguna = false;
  for (let i = 0; i < estado.filas.length; i += 1) {
    const fila = estado.filas[i];
    const detalle = fila.detail.trim();
    const monto = String(montoVisible(fila, decimales)).trim();
    const categoria = fila.category;
    const conAdjunto = fila.adjuntos.length > 0;
    if (!detalle && !monto && !categoria && !conAdjunto) continue;
    alguna = true;
    const nombre = detalle ? "«" + detalle + "»" : "la línea " + (i + 1);
    const campo = (c) => campoDeFila(fila.key, c);

    if (!categoria) return { msg: "Elige la categoría de " + nombre + ".", campo: campo("category") };
    if (categoria === CATEGORIA_CON_DIAS) {
      const dias = Number(fila.days);
      if (!Number.isInteger(dias) || dias < 1) {
        return { msg: "Indica los días de hospedaje de " + nombre + ".", campo: campo("days") };
      }
    }
    if (categoria === CATEGORIA_COMBUSTIBLE) {
      if (!parseDecimalCampo(fila.yield_km_l)) {
        return { msg: "Indica el rendimiento (km/L) de " + nombre + ".", campo: campo("yield_km_l") };
      }
      if (!parseDecimalCampo(fila.distance_km)) {
        return { msg: "Indica la distancia recorrida de " + nombre + ".", campo: campo("distance_km") };
      }
      if (!parseDecimalCampo(fila.price_per_liter)) {
        return { msg: "Indica el precio por litro de " + nombre + ".", campo: campo("price_per_liter") };
      }
    }
    if (!detalle) return { msg: "Agrega el detalle de la línea " + (i + 1) + ".", campo: campo("detail") };
    if (categoria !== CATEGORIA_COMBUSTIBLE && !monto) {
      return { msg: "Indica el monto de " + nombre + ".", campo: campo("amount") };
    }
    if (estado.kind === "rendicion" && !conAdjunto) {
      return { msg: "Adjunta el comprobante de " + nombre + ".", campo: enFila(fila.key, "[data-adjuntar]") };
    }
  }
  if (!alguna) {
    return { msg: "Agrega al menos una línea al desglose.", campo: "#gastoItems select, #gastoItems input" };
  }
  return null;
}

function validarCuenta(estado, cuentas) {
  const cuenta = estado.cuenta;
  if (usandoGuardada(cuenta, cuentas)) return null;
  if (!cuenta.codigo) return { msg: "Elige el banco de destino.", campo: "#bancoCodigo" };
  if (!cuenta.tipo) return { msg: "Elige el tipo de cuenta.", campo: "#bancoTipo" };
  const digitos = cuenta.numero.replace(/[\s.\-]/g, "");
  if (!/^\d{4,20}$/.test(digitos)) {
    return { msg: "El número de cuenta debe tener entre 4 y 20 dígitos.", campo: "#bancoNumero" };
  }
  return null;
}

/* Valida en el orden en que se ven las secciones, para que el primer error
   sea el que el usuario tiene más arriba. */
export function validar(estado, config, cuentas) {
  if (estado.kind === "rendicion" && config.fondos.length && !estado.fondoId) {
    return { msg: "Elige qué fondo vas a rendir o marca «Sin fondo».", campo: 'input[name="fund_request_id"]' };
  }
  if (!centroElegido(estado, config)) {
    return { msg: "Elige el centro de costo.", campo: 'input[name="cost_center_id"]' };
  }
  if (!estado.titulo.trim()) return { msg: "Indica el asunto.", campo: "#titulo" };

  const problemaItems = validarItems(estado, config.moneda.decimales);
  if (problemaItems) return problemaItems;

  const { desde, hasta } = periodoVisible(estado, config);
  if (estado.kind === "fondos") {
    if (!desde || !hasta) {
      return {
        msg: "Indica el período del viaje (desde y hasta).",
        campo: desde ? "#periodoHasta" : "#periodoDesde",
      };
    }
    if (desde > hasta) return { msg: "El período del viaje termina antes de empezar.", campo: "#periodoHasta" };
  } else if (desde && hasta && desde > hasta) {
    return { msg: "El período de gastos termina antes de empezar.", campo: "#periodoHasta" };
  }

  return config.banco ? validarCuenta(estado, cuentas) : null;
}

// ── Textos ─────────────────────────────────────────────────────────────────

export function mensajeDeRed(err, fallback) {
  const msg = err && err.message ? String(err.message) : "";
  if (/NetworkError|Failed to fetch|Load failed|network error/i.test(msg)) {
    return "No se pudo conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.";
  }
  return msg || fallback || "No se pudo completar la operación.";
}

export function textoBorrador(id, fecha) {
  const d = fecha ? new Date(fecha) : new Date();
  const cuando = Number.isNaN(d.getTime())
    ? ""
    : " · guardado " +
      d.toLocaleDateString(undefined, { day: "2-digit", month: "2-digit" }) + " " +
      d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return "Borrador #" + id + cuando;
}
