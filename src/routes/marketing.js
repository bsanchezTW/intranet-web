const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const db = require('../db');
const fileStorage = require('../services/fileStorage');
const eventThumbnails = require('../services/media/eventThumbnails');
const eventPhotoReduce = require('../services/media/eventPhotoReduce');
const contentCache = require('../services/storage/contentCache');
const requirePermission = require('../middlewares/requirePermission');
const { UPLOAD_LIMITS_BYTES } = require('../config/uploadLimits');
const { EVENTO_VIEW_COLUMNS } = require('../utils/schemaMappers');
const { getCurrentCountry } = require('../config/country');
const { isPrivateFlag, hasPrivacyField, hasWebField } = require('../utils/eventAccess');

const router = express.Router();

const ASSET_VERSION = '20261019a';
const ASSETS_LISTA = {
  extraCss: [`/css/galeria.css?v=${ASSET_VERSION}`],
  extraJs: [`/js/galeria.js?v=${ASSET_VERSION}`],
};
const ASSETS_DETALLE = {
  extraCss: ASSETS_LISTA.extraCss,
  extraJs: [...ASSETS_LISTA.extraJs, `/js/galeria-evento.js?v=${ASSET_VERSION}`],
};

// Los modales de Galería envían con fetch y esperan JSON; un formulario
// clásico (sin JS) sigue recibiendo redirects.
function wantsJsonResponse(req) {
  const accept = req.headers.accept || '';
  return req.xhr || accept.includes('application/json');
}

const EVENT_UPLOAD_TEMP_DIR = path.join(os.tmpdir(), 'transworld-intranet-events');
const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(EVENT_UPLOAD_TEMP_DIR, { recursive: true })
      .then(() => cb(null, EVENT_UPLOAD_TEMP_DIR), cb);
  },
  filename: (_req, _file, cb) => {
    cb(null, `${Date.now()}-${crypto.randomUUID()}.upload`);
  },
});
const upload = multer({
  storage,
  limits: { fileSize: UPLOAD_LIMITS_BYTES.EVENT_MEDIA },
});

/**
 * ¿`ref` (public_id, /content/… o /media/…) es un archivo de la carpeta de
 * este evento? Lo que llega en el formulario no se usa para borrar ni para
 * fijar la portada si apunta a otra parte del bucket.
 */
function isEventObject(slug, ref) {
  const relativePath = fileStorage.resolveStoredPath(ref);
  return Boolean(slug && relativePath) && relativePath.startsWith(`eventos/${slug}/`);
}

function createSlug(text) {
  return String(text || '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]+/g, '')
    .replace(/\-\-+/g, '-');
}

function eventFieldsFromBody(body = {}) {
  const name = String(body.name ?? body.nombre ?? '').trim();
  const description = body.description ?? body.descripcion ?? null;
  const isPrivate = isPrivateFlag(body.is_private ?? body.privado);
  // Mismo parser que el de privado: acepta el hidden "0" y el checkbox "1" juntos.
  const visibleWeb = isPrivateFlag(body.visible_web);
  return { name, description, isPrivate, hasPrivacy: hasPrivacyField(body), visibleWeb, hasWeb: hasWebField(body) };
}

// Normaliza imágenes enviadas desde el front
function parseDirectUploadedImages(body) {
  if (!body) return [];
  let candidate = body.images || body.uploadedImages || body.fotos || body.photos;
  if (typeof candidate === 'string') {
    try { candidate = JSON.parse(candidate); } catch (e) { candidate = null; }
  }
  if (candidate && !Array.isArray(candidate) && typeof candidate === 'object') {
    candidate = [candidate];
  }
  if (!Array.isArray(candidate)) return [];

  return candidate
    .map((img) => {
      const secure_url = img.secure_url || img.url || img.secureUrl;
      const public_id = img.public_id || img.publicId;
      const resource_type = img.resource_type || 'image'; 
      return { secure_url, public_id, resource_type };
    })
    .filter((img) => img.secure_url && img.public_id);
}

// ==========================================
// RUTAS
// ==========================================

// Galería de eventos: sin «eventos.acceso» no se entra.
router.use('/eventos', requirePermission('eventos.acceso'));

router.get('/', (req, res) => res.redirect('/marketing/eventos'));

router.get('/eventos', requirePermission('eventos.evento.ver'), async (req, res) => {
  try {
    const { rows } = await db.query(`SELECT ${EVENTO_VIEW_COLUMNS} FROM events ORDER BY created_at DESC`);
    res.render('marketing/eventos', { titulo: 'Galería', eventos: rows, ...ASSETS_LISTA });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error cargando eventos');
  }
});

router.get('/eventos/nuevo', requirePermission('eventos.evento.crear'), (req, res) => {
  res.redirect('/marketing/eventos?modal=nuevo');
});

router.post('/eventos/nuevo', requirePermission('eventos.evento.crear'), async (req, res) => {
  const { name, description, isPrivate, visibleWeb } = eventFieldsFromBody(req.body);
  const responderError = (status, error) => {
    if (wantsJsonResponse(req)) return res.status(status).json({ error });
    return res.redirect(`/marketing/eventos?modal=nuevo&error=${encodeURIComponent(error)}`);
  };

  try {
    if (!name) {
      return responderError(400, 'El nombre del evento es obligatorio.');
    }

    const slug = createSlug(name);
    if (!slug) {
      return responderError(400, 'El nombre no genera un identificador válido. Usa letras o números.');
    }

    await db.queryRetryIdCollision(
      `INSERT INTO events (name, slug, description, country_code, is_private, visible_web)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      // Un álbum privado nunca se publica en la web (también lo impide la base).
      [name, slug, description, getCurrentCountry(), isPrivate, visibleWeb && !isPrivate],
    );
    if (wantsJsonResponse(req)) return res.json({ ok: true, slug });
    res.redirect(`/marketing/eventos/${encodeURIComponent(slug)}?ok=Evento creado`);
  } catch (err) {
    console.error(err);
    if (err.code === '23505') return responderError(409, 'Ya existe un evento con ese nombre.');
    if (err.code === '44000') {
      return responderError(400, 'Un evento privado solo puede quedar en el país que lo crea.');
    }
    return responderError(500, 'No se pudo crear el evento.');
  }
});

// GET DETALLE
router.get('/eventos/:slug', requirePermission('eventos.evento.ver'), async (req, res) => {
  const { slug } = req.params;
  try {
    const { rows } = await db.query(`SELECT ${EVENTO_VIEW_COLUMNS} FROM events WHERE slug = $1`, [slug]);
    if (rows.length === 0) return res.status(404).send('Evento no encontrado');

    const folder = `eventos/${slug}/`;

    // Obtener imágenes y videos locales
    const imagenes = await fileStorage.listFiles(folder);
    let todos = imagenes.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    res.render('marketing/evento_detalle', {
      titulo: rows[0].name,
      evento: rows[0],
      imagenes: todos,
      ...ASSETS_DETALLE,
    });
  } catch (err) {
    console.error(err);
    res.status(500).send('Error al cargar detalle');
  }
});


// SIGNATURE - Endpoint para obtener datos de subida
router.get('/eventos/:slug/fotos/signature', requirePermission('eventos.fotos.subir'), async (req, res) => {
  const { slug } = req.params;
  try {
    // Ya no se necesita firma para almacenamiento local
    res.json({
      timestamp: Math.round(Date.now() / 1000),
      folder: `eventos/${slug}`
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error generando datos' });
  }
});

// ENDPOINT PARA SUBIR ARCHIVOS
router.post('/eventos/:slug/fotos/upload', requirePermission('eventos.fotos.subir'), upload.single('archivo'), async (req, res) => {
  const { slug } = req.params;
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'No se subió archivo' });
    }

    const resourceType = fileStorage.getResourceType(req.file.originalname);
    const isVideo =
      resourceType === 'video' && req.file.mimetype?.startsWith('video/');
    const isImage =
      resourceType === 'image' && req.file.mimetype?.startsWith('image/');
    if (!isVideo && !isImage) {
      return res.status(400).json({ error: 'Solo se admiten imágenes o videos.' });
    }
    const maxBytes = isVideo
      ? UPLOAD_LIMITS_BYTES.EVENT_VIDEO
      : UPLOAD_LIMITS_BYTES.EVENT_IMAGE;
    if (req.file.size > maxBytes) {
      const maxMb = isVideo ? 100 : 10;
      return res.status(413).json({
        error: `El archivo supera el máximo de ${maxMb} MiB para este tipo.`,
      });
    }

    // Las fotos se guardan reducidas (lado mayor 2560 px, JPEG): una foto de
    // teléfono pasa de 4-10 MB a menos de 1 MB. Si no se puede reducir, se
    // guarda la original.
    let fileName = req.file.originalname;
    if (isImage) {
      try {
        const source = await fs.readFile(req.file.path);
        const reduced = await eventPhotoReduce.reduce(source, fileName);
        if (reduced) {
          await fs.writeFile(req.file.path, reduced.buffer);
          fileName = reduced.fileName;
        }
      } catch (reduceErr) {
        console.warn('[Eventos] No se pudo reducir la foto:', reduceErr.message || reduceErr);
      }
    }

    const folder = `eventos/${slug}`;
    const result = await fileStorage.saveFileFromPath(
      req.file.path,
      folder,
      fileName
    );

    if (isImage) {
      try {
        await eventThumbnails.createFromLocalFile(req.file.path, result.public_id);
      } catch (thumbErr) {
        console.warn(
          '[Eventos] No se pudo generar la miniatura:',
          thumbErr.message || thumbErr,
        );
      }
    }

    res.json(result);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Error al subir archivo' });
  } finally {
    if (req.file?.path) {
      await fs.unlink(req.file.path).catch((cleanupError) => {
        console.warn(
          '[Eventos] No se pudo limpiar el temporal de subida:',
          cleanupError.message || cleanupError,
        );
      });
    }
  }
});

// SUBIR - Compatibilidad con uploads directos
router.post('/eventos/:slug/fotos', requirePermission('eventos.fotos.subir'), upload.none(), async (req, res) => {
  const { slug } = req.params;
  const directFiles = parseDirectUploadedImages(req.body);

  if (directFiles.length > 0) {
    try {
      const firstImage = directFiles.find(
        f => (f.resource_type === 'image' || !f.resource_type) && isEventObject(slug, f.secure_url),
      );
      if (firstImage) {
        await db.query(
          `UPDATE events SET image = $1 WHERE slug = $2 AND (image IS NULL OR image = '')`,
          [firstImage.secure_url, slug]
        );
      }

      if (req.session.user && req.session.user.id) {
        await db.query(
          'INSERT INTO change_log (user_id, action, section, link_path) VALUES ($1, $2, $3, $4)',
          [req.session.user.id, 'subió contenido multimedia', 'Galería de Eventos', `/marketing/eventos/${slug}`]
        );
      }
      return res.redirect(`/marketing/eventos/${slug}`);
    } catch (err) {
      console.error(err);
      return res.status(500).send('Error registrando multimedia');
    }
  }

  res.redirect(`/marketing/eventos/${slug}`);
});

// DEFINIR PORTADA
router.post('/eventos/:slug/portada', requirePermission('eventos.fotos.subir'), async (req, res) => {
  const { slug } = req.params;
  const { url_imagen } = req.body;
  if (!isEventObject(slug, url_imagen)) {
    if (wantsJsonResponse(req)) return res.status(400).json({ error: 'La portada tiene que ser una foto de este evento.' });
    return res.status(400).send('La portada tiene que ser una foto de este evento');
  }
  try {
    await db.query('UPDATE events SET image = $1 WHERE slug = $2', [url_imagen, slug]);
    if (wantsJsonResponse(req)) return res.json({ ok: true, image: url_imagen });
    res.redirect(`/marketing/eventos/${slug}`);
  } catch (err) {
    console.error(err);
    if (wantsJsonResponse(req)) return res.status(500).json({ error: 'No se pudo definir la portada.' });
    res.status(500).send('Error al definir portada');
  }
});

// ELIMINAR FOTO O VIDEO
router.post('/eventos/:slug/fotos/eliminar', requirePermission('eventos.fotos.eliminar'), async (req, res) => {
  const { public_id, resource_type } = req.body; 
  const { slug } = req.params;
  if (!isEventObject(slug, public_id)) {
    if (wantsJsonResponse(req)) return res.status(400).json({ error: 'El archivo no pertenece a este evento.' });
    return res.status(400).send('El archivo no pertenece a este evento');
  }

  try {
    await eventThumbnails.removeStored(public_id);

    const { rows } = await db.query('SELECT image FROM events WHERE slug = $1', [slug]);
    if (rows.length > 0 && rows[0].image && rows[0].image.includes(public_id)) {
        await db.query('UPDATE events SET image = NULL WHERE slug = $1', [slug]);
    }
    if (wantsJsonResponse(req)) return res.json({ ok: true });
    res.redirect(`/marketing/eventos/${slug}`);
  } catch (err) {
    console.error(err);
    if (wantsJsonResponse(req)) return res.status(500).json({ error: 'No se pudo eliminar el archivo.' });
    res.status(500).send('Error eliminando archivo');
  }
});

// ELIMINAR EVENTO COMPLETO
router.post('/eventos/:slug/eliminar', requirePermission('eventos.evento.eliminar'), async (req, res) => {
  const { slug } = req.params;
  try {
    await fileStorage.deleteFolder(`eventos/${slug}`);
    await contentCache.forgetPrefix(`eventos/${slug}`);
    
    await db.query('DELETE FROM events WHERE slug = $1', [slug]);
    const redirect = '/marketing/eventos?ok=Evento eliminado';
    if (wantsJsonResponse(req)) return res.json({ ok: true, redirect });
    res.redirect(redirect);
  } catch (err) {
    console.error(err);
    if (wantsJsonResponse(req)) return res.status(500).json({ error: 'No se pudo eliminar el evento.' });
    res.status(500).send('Error eliminando evento');
  }
});

// RUTAS EDITAR
router.get('/eventos/:slug/editar', requirePermission('eventos.evento.editar'), (req, res) => {
  res.redirect(`/marketing/eventos/${encodeURIComponent(req.params.slug)}?modal=editar`);
});

router.post('/eventos/:slug/editar', requirePermission('eventos.evento.editar'), async (req, res) => {
  const { slug } = req.params;
  const { name, description, isPrivate, hasPrivacy, visibleWeb, hasWeb } = eventFieldsFromBody(req.body);
  const responderError = (status, error) => {
    if (wantsJsonResponse(req)) return res.status(status).json({ error });
    return res.status(status).send(error);
  };

  try {
    if (!name) {
      return responderError(400, 'El nombre del evento es obligatorio.');
    }

    const { rows } = await db.query(
      `SELECT country_code, is_private, visible_web FROM events WHERE slug = $1`,
      [slug],
    );
    if (!rows.length) return responderError(404, 'Evento no encontrado');

    const actual = rows[0];
    const propio = actual.country_code === getCurrentCountry();
    const privado = propio && hasPrivacy ? isPrivate : actual.is_private;
    const enWeb = !privado && (hasWeb ? visibleWeb : actual.visible_web);

    await db.query(
      'UPDATE events SET name = $1, description = $2, is_private = $3, visible_web = $4 WHERE slug = $5',
      [name, description, privado, enWeb, slug],
    );
    if (req.session.user && req.session.user.id) {
      await db.query('INSERT INTO change_log (user_id, action, section, link_path) VALUES ($1, $2, $3, $4)',
        [req.session.user.id, 'editó información del evento', 'Galería de Eventos', `/marketing/eventos/${slug}`]);
    }
    if (wantsJsonResponse(req)) return res.json({ ok: true });
    res.redirect(`/marketing/eventos/${slug}?ok=Evento actualizado correctamente`);
  } catch (err) {
    console.error(err);
    if (err.code === '44000') {
      return responderError(400, 'Un evento privado solo puede quedar en el país que lo creó.');
    }
    return responderError(500, 'No se pudo actualizar el evento.');
  }
});

module.exports = router;
