/* Llamadas del formulario de gastos al servidor (routes/gastos.js). */

const JSON_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  "X-Requested-With": "fetch",
};

async function leerRespuestaJson(res) {
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) throw new Error("Tu sesión expiró. Recarga la página e inicia sesión.");
  return data;
}

function postJson(url, cuerpo) {
  return fetch(url, {
    method: "POST",
    headers: JSON_HEADERS,
    credentials: "same-origin",
    body: JSON.stringify(cuerpo),
  });
}

export async function abrirBorrador(id) {
  const res = await fetch("/gastos/" + id + "/borrador", {
    credentials: "same-origin",
    headers: { Accept: "application/json", "X-Requested-With": "fetch" },
  });
  const data = await leerRespuestaJson(res);
  if (!res.ok) throw new Error(data.error || "No se pudo abrir el borrador.");
  return data;
}

export async function guardarSolicitud(cuerpo) {
  const res = await postJson("/gastos/guardar", cuerpo);
  const data = await leerRespuestaJson(res);
  if (!res.ok) throw new Error(data.error || "No se pudo guardar la solicitud.");
  return data;
}

export async function eliminarBorrador(id) {
  const res = await postJson("/gastos/" + id + "/borrador/eliminar", {});
  const data = await leerRespuestaJson(res);
  // 404: ya no existía; para la pantalla es lo mismo.
  if (!res.ok && res.status !== 404) throw new Error(data.error || "No se pudo eliminar el borrador.");
}

export async function eliminarCuenta(cuenta) {
  const res = await postJson("/gastos/cuentas/eliminar", {
    bank_code: cuenta.bank_code,
    account_type: cuenta.account_type,
    account_number: cuenta.account_number,
  });
  const data = await leerRespuestaJson(res);
  if (!res.ok && res.status !== 404) throw new Error(data.error || "No se pudo eliminar la cuenta.");
}

export async function subirArchivo(file) {
  const datos = new FormData();
  datos.append("archivo", file);
  const res = await fetch("/gastos/adjuntos/upload", {
    method: "POST",
    headers: { Accept: "application/json", "X-Requested-With": "fetch" },
    body: datos,
    credentials: "same-origin",
  });
  const data = await leerRespuestaJson(res);
  if (!res.ok || !data.secure_url) throw new Error(data.error || 'No se pudo subir "' + file.name + '".');
  return data;
}

/* Borra del bucket archivos subidos que no llegaron a guardarse. Al abandonar
   la página un fetch normal se cancela; el beacon no. */
export function descartarArchivos(refs, alSalir) {
  if (!refs.length) return;
  const cuerpo = JSON.stringify({ refs });
  if (alSalir && navigator.sendBeacon) {
    navigator.sendBeacon("/gastos/adjuntos/descartar", new Blob([cuerpo], { type: "application/json" }));
    return;
  }
  fetch("/gastos/adjuntos/descartar", {
    method: "POST",
    headers: JSON_HEADERS,
    credentials: "same-origin",
    body: cuerpo,
    keepalive: true,
  }).catch(() => {});
}
