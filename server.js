const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || process.env.COMICS_PORT || 3050;
const DATA_PATH = path.join(__dirname, 'data', 'comics.json');
const REPORTS_PATH = path.join(__dirname, 'data', 'reports.json');
const STORAGE_PATH = path.join(__dirname, 'storage');
const UPLOAD_KEY = process.env.UPLOAD_KEY || '';
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const MAX_COVER_SIZE = 10 * 1024 * 1024; // 10 MB máximo para portada
const IMAGE_EXTS = new Set(['.webp', '.jpg', '.jpeg', '.png']);
const VALID_REPORT_REASONS = new Set(['broken_link', 'inappropriate_content']);

// Dominios acortadores comunes (se comprueba dominio exacto y subdominios)
const SHORTENER_DOMAINS = new Set([
  'bit.ly',
  'j.mp',
  'bitly.com',
  'tinyurl.com',
  't.co',
  'goo.gl',
  'ow.ly',
  'is.gd',
  'v.gd',
  'buff.ly',
  'cutt.ly',
  'rb.gy',
  'shorturl.at',
  'tiny.cc',
  'lnkd.in',
  'adf.ly',
  'j.gs',
  'q.gs',
  'ulvis.net',
  'ity.im',
  'soo.gd',
  'ouo.io',
  'ouo.press',
  'shrinke.me',
  'exe.io',
  'bc.vc',
  'za.gl',
  'linkvertise.com',
  'link-to.net',
  'rebrand.ly',
  't.ly',
  'chilp.it',
  'clck.ru',
  'rotf.lol'
]);

fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
fs.mkdirSync(STORAGE_PATH, { recursive: true });

function readComics() {
  try {
    if (!fs.existsSync(DATA_PATH)) return [];
    const raw = fs.readFileSync(DATA_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[ComicsWeb] Error leyendo comics.json:', err.message);
    return [];
  }
}

function writeComics(comics) {
  const tempPath = `${DATA_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(comics, null, 2), 'utf8');
  fs.renameSync(tempPath, DATA_PATH);
}

function readReports() {
  try {
    if (!fs.existsSync(REPORTS_PATH)) return [];
    const raw = fs.readFileSync(REPORTS_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error('[ComicsWeb] Error leyendo reports.json:', err.message);
    return [];
  }
}

function writeReports(reports) {
  const tempPath = `${REPORTS_PATH}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(reports, null, 2), 'utf8');
  fs.renameSync(tempPath, REPORTS_PATH);
}

function slugify(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function isShortenerHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^www\./, '');
  if (!host) return false;
  if (SHORTENER_DOMAINS.has(host)) return true;

  for (const domain of SHORTENER_DOMAINS) {
    if (host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

function validateHttpUrl(rawUrl) {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: true, url: '', blockedShortener: false };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch (_) {
    return { valid: false, url: '', blockedShortener: false, error: 'El enlace no tiene un formato válido.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, url: '', blockedShortener: false, error: 'Solo se permiten enlaces http o https.' };
  }

  if (isShortenerHostname(parsed.hostname)) {
    return {
      valid: false,
      url: '',
      blockedShortener: true,
      error: 'No se permiten enlaces acortados. El enlace fue bloqueado y descartado.'
    };
  }

  return { valid: true, url: parsed.toString(), blockedShortener: false };
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (!req.uploadFolderName) {
      const baseSlug = slugify(req.body?.title) || 'comic';
      req.uploadFolderName = `${baseSlug}-${Date.now().toString(36)}`;
    }
    const targetDir = path.join(STORAGE_PATH, req.uploadFolderName);
    fs.mkdirSync(targetDir, { recursive: true });
    cb(null, targetDir);
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    cb(null, `cover${ext}`);
  }
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_COVER_SIZE,
    files: 1
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!IMAGE_EXTS.has(ext)) {
      return cb(new Error('Solo se permiten imágenes WEBP, JPG, JPEG o PNG para la portada.'));
    }
    cb(null, true);
  }
});

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/media', express.static(STORAGE_PATH));

app.get('/api/meta', (req, res) => {
  const comics = readComics();
  const publishers = [...new Set(comics.map((c) => c.publisher).filter(Boolean))].sort();
  const characters = [...new Set(comics.map((c) => c.character).filter(Boolean))].sort();
  const collections = [...new Set(comics.map((c) => c.collection).filter(Boolean))].sort();

  res.json({
    publishers,
    characters,
    collections,
    requiresUploadKey: Boolean(UPLOAD_KEY),
    adminEnabled: Boolean(ADMIN_KEY)
  });
});

app.get('/api/comics', (req, res) => {
  const { publisher, character, collection, q } = req.query;
  let list = readComics();

  if (publisher && publisher !== 'all') {
    list = list.filter((c) => String(c.publisher || '').toLowerCase() === String(publisher).toLowerCase());
  }
  if (character && character !== 'all') {
    list = list.filter((c) => String(c.character || '').toLowerCase() === String(character).toLowerCase());
  }
  if (collection && collection !== 'all') {
    list = list.filter((c) => String(c.collection || '').toLowerCase() === String(collection).toLowerCase());
  }
  if (q && String(q).trim()) {
    const needle = String(q).trim().toLowerCase();
    list = list.filter(
      (c) =>
        String(c.title || '').toLowerCase().includes(needle) ||
        String(c.character || '').toLowerCase().includes(needle) ||
        String(c.collection || '').toLowerCase().includes(needle) ||
        String(c.publisher || '').toLowerCase().includes(needle)
    );
  }

  res.json({ total: list.length, comics: list });
});

app.get('/api/comics/:id', (req, res) => {
  const comic = readComics().find((c) => c.id === req.params.id);
  if (!comic) {
    return res.status(404).json({ error: 'Cómic no encontrado' });
  }
  res.json(comic);
});

app.post('/api/comics', (req, res) => {
  if (UPLOAD_KEY) {
    const provided = req.get('x-upload-key') || '';
    if (provided !== UPLOAD_KEY) {
      return res.status(401).json({ error: 'Clave de subida inválida.' });
    }
  }

  const handler = upload.single('cover');

  handler(req, res, (err) => {
    const cleanup = () => {
      if (req.uploadFolderName) {
        fs.rmSync(path.join(STORAGE_PATH, req.uploadFolderName), { recursive: true, force: true });
      }
    };

    if (err) {
      cleanup();
      return res.status(400).json({ error: err.message || 'Error al procesar la portada.' });
    }

    const title = String(req.body?.title || '').trim();
    const publisher = String(req.body?.publisher || '').trim() || 'Independiente';
    const character = String(req.body?.character || '').trim() || 'Varios';
    const collection = String(req.body?.collection || '').trim() || 'General';
    const synopsis = String(req.body?.synopsis || '').trim();
    const uploadedBy = String(req.body?.uploadedBy || '').trim() || 'Comunidad';
    const coverUrlInput = String(req.body?.coverUrl || '').trim();
    const rawCloudUrl = String(req.body?.cloudReadUrl || '').trim();
    const yearRaw = parseInt(req.body?.year, 10);
    const year = Number.isFinite(yearRaw) ? yearRaw : new Date().getFullYear();

    if (!title) {
      cleanup();
      return res.status(400).json({ error: 'El título del cómic es obligatorio.' });
    }

    const linkCheck = validateHttpUrl(rawCloudUrl);
    if (!linkCheck.valid) {
      cleanup();
      return res.status(400).json({
        error: linkCheck.error,
        blockedShortener: linkCheck.blockedShortener
      });
    }

    if (!linkCheck.url) {
      cleanup();
      return res.status(400).json({ error: 'Debes agregar un enlace directo de descarga (Mega, MediaFire, Drive, etc.).' });
    }

    const coverUrlCheck = validateHttpUrl(coverUrlInput);
    if (!coverUrlCheck.valid) {
      cleanup();
      return res.status(400).json({
        error: coverUrlCheck.error,
        blockedShortener: coverUrlCheck.blockedShortener
      });
    }

    const folder = req.uploadFolderName || `${slugify(title) || 'comic'}-${Date.now().toString(36)}`;
    const coverUrl = req.file ? `/media/${folder}/${req.file.filename}` : coverUrlCheck.url;

    // Portada obligatoria
    if (!coverUrl) {
      cleanup();
      return res.status(400).json({ error: 'La portada es obligatoria: sube una imagen o pega una URL válida.' });
    }

    const newComic = {
      id: folder,
      title,
      publisher,
      character,
      collection,
      year,
      synopsis,
      uploadedBy,
      coverUrl,
      pages: [],
      cloudReadUrl: linkCheck.url
    };

    const comics = readComics();
    comics.unshift(newComic);
    writeComics(comics);

    res.status(201).json({ comic: newComic });
  });
});

app.delete('/api/comics/:id', (req, res) => {
  if (!ADMIN_KEY) {
    return res.status(403).json({ error: 'El borrado de administrador no está configurado (define ADMIN_KEY).' });
  }

  const providedKey = req.get('x-admin-key') || '';
  if (providedKey !== ADMIN_KEY) {
    return res.status(401).json({ error: 'Clave de administrador incorrecta.' });
  }

  const comics = readComics();
  const index = comics.findIndex((c) => c.id === req.params.id);
  if (index === -1) {
    return res.status(404).json({ error: 'Cómic no encontrado.' });
  }

  const [removed] = comics.splice(index, 1);
  writeComics(comics);

  const safeId = path.basename(String(removed.id || ''));
  if (safeId) {
    const comicDir = path.join(STORAGE_PATH, safeId);
    if (fs.existsSync(comicDir)) {
      fs.rmSync(comicDir, { recursive: true, force: true });
    }
  }

  res.json({ deleted: removed.id });
});

app.post('/api/report', (req, res) => {
  const comicId = String(req.body?.comicId || '').trim();
  const reason = String(req.body?.reason || '').trim();
  const details = String(req.body?.details || '').trim().slice(0, 500);
  const reportedBy = String(req.body?.reportedBy || '').trim().slice(0, 80) || 'Anónimo';

  if (!comicId) {
    return res.status(400).json({ error: 'Falta el ID del cómic a reportar.' });
  }

  if (!VALID_REPORT_REASONS.has(reason)) {
    return res.status(400).json({
      error: 'Selecciona un motivo válido: Link caído o Contenido inapropiado.'
    });
  }

  const comic = readComics().find((c) => c.id === comicId);
  if (!comic) {
    return res.status(404).json({ error: 'El cómic reportado no existe.' });
  }

  const report = {
    id: `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    comicId: comic.id,
    comicTitle: comic.title,
    cloudReadUrl: comic.cloudReadUrl || '',
    reason,
    reasonLabel: reason === 'broken_link' ? 'Link caído' : 'Contenido inapropiado',
    details,
    reportedBy,
    status: 'pending',
    createdAt: new Date().toISOString()
  };

  const reports = readReports();
  reports.unshift(report);
  writeReports(reports);

  return res.status(201).json({ ok: true, report });
});

app.get('/api/reports', (req, res) => {
  if (!ADMIN_KEY) {
    return res.status(403).json({ error: 'ADMIN_KEY no configurado.' });
  }
  const providedKey = req.get('x-admin-key') || '';
  if (providedKey !== ADMIN_KEY) {
    return res.status(401).json({ error: 'Clave de administrador incorrecta.' });
  }

  const onlyPending = req.query.status === 'pending';
  const reports = readReports();
  const filtered = onlyPending ? reports.filter((r) => r.status === 'pending') : reports;

  return res.json({ total: filtered.length, reports: filtered });
});

app.get('/leer/:id', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'reader.html'));
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[ComicsWeb] Servidor activo en http://localhost:${PORT}`);
});
