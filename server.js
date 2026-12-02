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
```[cite: 8]

---

### `public/index.html`

```html
<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Archivo de Cómics — Repositorio</title>
  <link rel="stylesheet" href="/styles.css" />
  <style>
    .header-actions {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }

    /* Tarjetas uniformes con botón siempre abajo */
    .grid {
      align-items: stretch;
    }
    .card {
      display: flex;
      flex-direction: column;
      height: 100%;
    }
    .card img,
    .cover-fallback {
      width: 100%;
      aspect-ratio: 2 / 3;
      object-fit: cover;
      flex-shrink: 0;
    }
    .card-body {
      display: flex;
      flex-direction: column;
      flex: 1;
    }
    .card-body h2 {
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      min-height: 2.6em;
    }

    /* Sinopsis recortada que se muestra completa y permite scroll al pasar el cursor encima */
    .synopsis-wrap {
      position: relative;
      margin-bottom: 12px;
      flex: 1;
    }
    .synopsis-preview {
      margin: 0;
      display: -webkit-box;
      -webkit-line-clamp: 3;
      -webkit-box-orient: vertical;
      overflow: hidden;
      line-height: 1.45;
      max-height: calc(1.45em * 3);
      cursor: default;
    }
    .synopsis-tooltip {
      display: none;
      position: absolute;
      left: 0;
      right: 0;
      bottom: 100%;
      background: #0f1116;
      color: var(--text, #f3f4f6);
      border: 1px solid var(--border, #3a4052);
      border-radius: 8px;
      padding: 10px 12px;
      font-size: 0.85rem;
      line-height: 1.45;
      max-height: 240px;
      overflow-y: auto;
      box-shadow: 0 12px 28px rgba(0, 0, 0, 0.65);
      z-index: 30;
    }
    .synopsis-wrap:hover .synopsis-tooltip,
    .synopsis-tooltip:hover {
      display: block;
    }

    .card-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: auto;
    }
    .btn-danger {
      background: #7f1d1d;
      color: #fff;
      border-color: #991b1b;
    }
    .btn-danger:hover {
      background: #991b1b;
    }
    .btn-report {
      background: transparent;
      color: #fca5a5;
      border: 1px solid rgba(248, 113, 113, 0.35);
    }
    .btn-report:hover {
      background: rgba(127, 29, 29, 0.35);
      color: #fff;
      border-color: rgba(248, 113, 113, 0.65);
    }
    .reason-group {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 10px;
    }
    .reason-option {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--surface-2, #1d2028);
      border: 1px solid var(--border, #2a2e39);
      cursor: pointer;
      font-size: 0.9rem;
    }
    .reason-option input {
      margin: 0;
    }
    .cover-fallback {
      background: var(--surface-2, #1d2028);
      display: flex;
      align-items: center;
      justify-content: center;
      text-align: center;
      padding: 16px;
      color: var(--muted, #9ca3af);
      font-size: 0.9rem;
      font-weight: 600;
    }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(0, 0, 0, 0.75);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 16px;
      z-index: 50;
    }
    .modal-backdrop.open {
      display: flex;
    }
    .modal {
      width: 100%;
      max-width: 620px;
      max-height: 90vh;
      overflow-y: auto;
      background: var(--surface, #15171c);
      border: 1px solid var(--border, #2a2e39);
      border-radius: 12px;
      padding: 20px;
    }
    .modal-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 14px;
      padding-bottom: 10px;
      border-bottom: 1px solid var(--border, #2a2e39);
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
      gap: 12px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      margin-bottom: 12px;
    }
    .field label {
      font-size: 0.85rem;
      color: var(--muted, #9ca3af);
    }
    .field textarea {
      background: var(--surface-2, #1d2028);
      color: var(--text, #f3f4f6);
      border: 1px solid var(--border, #2a2e39);
      border-radius: 8px;
      padding: 9px 12px;
      font-size: 0.92rem;
      min-height: 76px;
      resize: vertical;
      font-family: inherit;
    }
    .hint {
      font-size: 0.78rem;
      color: var(--muted, #9ca3af);
    }
    .status-msg {
      margin-bottom: 12px;
      font-size: 0.88rem;
      color: #fda4af;
    }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div>
        <h1>Archivo de Cómics</h1>
        <p>Catálogo organizado por editorial, personaje y colección</p>
      </div>
      <div class="header-actions">
        <button id="openUploadBtn" class="btn btn-primary" type="button">+ Compartir enlace</button>
        <button id="adminModeBtn" type="button">Admin</button>
        <span id="counter" class="badge">Cargando...</span>
      </div>
    </header>

    <section class="filters">
      <input id="searchInput" type="search" placeholder="Buscar título, saga o personaje..." />
      <select id="publisherSelect">
        <option value="all">Todas las editoriales</option>
      </select>
      <select id="characterSelect">
        <option value="all">Todos los personajes</option>
      </select>
      <select id="collectionSelect">
        <option value="all">Todas las colecciones</option>
      </select>
      <button id="resetBtn" type="button">Limpiar filtros</button>
    </section>

    <main id="comicsGrid" class="grid"></main>
  </div>

  <div id="uploadModal" class="modal-backdrop" aria-hidden="true">
    <div class="modal">
      <div class="modal-header">
        <h2>Compartir un cómic</h2>
        <button id="closeUploadBtn" type="button">✕</button>
      </div>

      <form id="uploadForm" enctype="multipart/form-data">
        <div class="form-grid">
          <div class="field">
            <label for="titleInput">Título del cómic *</label>
            <input id="titleInput" name="title" type="text" required placeholder="Ej. Batman: El Largo Halloween #1" />
          </div>
          <div class="field">
            <label for="yearInput">Año</label>
            <input id="yearInput" name="year" type="number" min="1900" max="2099" placeholder="2026" />
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label for="publisherInput">Editorial (elige o escribe una nueva)</label>
            <input id="publisherInput" name="publisher" type="text" list="publishersList" placeholder="Ej. DC Comics, Image, Nueva..." />
            <datalist id="publishersList"></datalist>
          </div>
          <div class="field">
            <label for="characterInput">Personaje (elige o escribe uno nuevo)</label>
            <input id="characterInput" name="character" type="text" list="charactersList" placeholder="Ej. Batman, Talion, Nuevo..." />
            <datalist id="charactersList"></datalist>
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label for="collectionInput">Colección / Saga</label>
            <input id="collectionInput" name="collection" type="text" list="collectionsList" placeholder="Ej. Clásicos, Saga Principal..." />
            <datalist id="collectionsList"></datalist>
          </div>
          <div class="field">
            <label for="uploadedByInput">Tu nombre o apodo</label>
            <input id="uploadedByInput" name="uploadedBy" type="text" placeholder="Ej. Samael" />
          </div>
        </div>

        <div class="field">
          <label for="cloudReadUrlInput">Enlace de descarga (Mega, MediaFire, Google Drive, etc.) *</label>
          <input id="cloudReadUrlInput" name="cloudReadUrl" type="url" required placeholder="https://mega.nz/... o https://drive.google.com/..." />
          <span class="hint">No se permiten acortadores (bit.ly, tinyurl, linkvertise, etc.); si se detecta uno, se borra al instante.</span>
        </div>

        <div class="field">
          <label for="synopsisInput">Sinopsis</label>
          <textarea id="synopsisInput" name="synopsis" placeholder="Breve descripción de la historia..."></textarea>
        </div>

        <div class="field">
          <label for="coverInput">Portada * (sube imagen o pega URL)</label>
          <input id="coverInput" name="cover" type="file" accept=".webp,.jpg,.jpeg,.png,image/webp,image/jpeg,image/png" />
          <input id="coverUrlInput" name="coverUrl" type="url" placeholder="O pega URL de portada (https://...)" style="margin-top: 6px;" />
          <span class="hint">Obligatoria: selecciona una imagen o ingresa un enlace directo de portada.</span>
        </div>

        <div id="uploadKeyField" class="field" style="display: none;">
          <label for="uploadKeyInput">Clave de subida</label>
          <input id="uploadKeyInput" type="password" placeholder="Ingresa la clave configurada" />
        </div>

        <p id="uploadStatus" class="status-msg"></p>

        <div style="display: flex; justify-content: flex-end; gap: 10px;">
          <button id="cancelUploadBtn" type="button">Cancelar</button>
          <button id="submitUploadBtn" class="btn btn-primary" type="submit">Publicar cómic</button>
        </div>
      </form>
    </div>
  </div>

  <div id="reportModal" class="modal-backdrop" aria-hidden="true">
    <div class="modal">
      <div class="modal-header">
        <h2>Reportar contenido</h2>
        <button id="closeReportBtn" type="button">✕</button>
      </div>

      <form id="reportForm">
        <input id="reportComicIdInput" name="comicId" type="hidden" />

        <div class="field">
          <label>Cómic</label>
          <strong id="reportComicTitle" style="font-size: 0.98rem;">—</strong>
        </div>

        <div class="field">
          <label>Motivo del reporte *</label>
          <div class="reason-group">
            <label class="reason-option">
              <input type="radio" name="reason" value="broken_link" checked />
              <span>Link caído</span>
            </label>
            <label class="reason-option">
              <input type="radio" name="reason" value="inappropriate_content" />
              <span>Contenido inapropiado</span>
            </label>
          </div>
        </div>

        <div class="field">
          <label for="reportedByInput">Tu nombre o apodo (opcional)</label>
          <input id="reportedByInput" name="reportedBy" type="text" placeholder="Ej. Samael" />
        </div>

        <div class="field">
          <label for="reportDetailsInput">Detalles adicionales (opcional)</label>
          <textarea id="reportDetailsInput" name="details" placeholder="Ej. El enlace de descarga está borrado o el archivo no corresponde..."></textarea>
        </div>

        <p id="reportStatus" class="status-msg"></p>

        <div style="display: flex; justify-content: flex-end; gap: 10px;">
          <button id="cancelReportBtn" type="button">Cancelar</button>
          <button id="submitReportBtn" class="btn btn-primary" type="submit">Enviar reporte</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    const SHORTENERS = new Set([
      'bit.ly', 'j.mp', 'bitly.com', 'tinyurl.com', 't.co', 'goo.gl', 'ow.ly',
      'is.gd', 'v.gd', 'buff.ly', 'cutt.ly', 'rb.gy', 'shorturl.at', 'tiny.cc',
      'lnkd.in', 'adf.ly', 'j.gs', 'q.gs', 'ulvis.net', 'ity.im', 'soo.gd',
      'ouo.io', 'ouo.press', 'shrinke.me', 'exe.io', 'bc.vc', 'za.gl',
      'linkvertise.com', 'link-to.net', 'rebrand.ly', 't.ly', 'chilp.it',
      'clck.ru', 'rotf.lol'
    ]);

    let allComics = [];
    let requiresUploadKey = false;

    const searchInput = document.getElementById('searchInput');
    const publisherSelect = document.getElementById('publisherSelect');
    const characterSelect = document.getElementById('characterSelect');
    const collectionSelect = document.getElementById('collectionSelect');
    const resetBtn = document.getElementById('resetBtn');
    const comicsGrid = document.getElementById('comicsGrid');
    const counter = document.getElementById('counter');

    const openUploadBtn = document.getElementById('openUploadBtn');
    const adminModeBtn = document.getElementById('adminModeBtn');
    const closeUploadBtn = document.getElementById('closeUploadBtn');
    const cancelUploadBtn = document.getElementById('cancelUploadBtn');
    const uploadModal = document.getElementById('uploadModal');
    const uploadForm = document.getElementById('uploadForm');
    const cloudReadUrlInput = document.getElementById('cloudReadUrlInput');
    const coverInput = document.getElementById('coverInput');
    const coverUrlInput = document.getElementById('coverUrlInput');
    const submitUploadBtn = document.getElementById('submitUploadBtn');
    const uploadStatus = document.getElementById('uploadStatus');
    const uploadKeyField = document.getElementById('uploadKeyField');
    const uploadKeyInput = document.getElementById('uploadKeyInput');

    const reportModal = document.getElementById('reportModal');
    const closeReportBtn = document.getElementById('closeReportBtn');
    const cancelReportBtn = document.getElementById('cancelReportBtn');
    const reportForm = document.getElementById('reportForm');
    const reportComicIdInput = document.getElementById('reportComicIdInput');
    const reportComicTitle = document.getElementById('reportComicTitle');
    const reportDetailsInput = document.getElementById('reportDetailsInput');
    const reportStatus = document.getElementById('reportStatus');
    const submitReportBtn = document.getElementById('submitReportBtn');

    const publishersList = document.getElementById('publishersList');
    const charactersList = document.getElementById('charactersList');
    const collectionsList = document.getElementById('collectionsList');

    function isAdminActive() {
      return Boolean(sessionStorage.getItem('comics_admin_key'));
    }

    function syncAdminButtonText() {
      adminModeBtn.textContent = isAdminActive() ? 'Salir Admin' : 'Admin';
    }

    function isShortenerUrl(val) {
      const raw = String(val || '').trim();
      if (!raw) return false;
      try {
        const u = new URL(raw.startsWith('http') ? raw : `https://${raw}`);
        const host = u.hostname.toLowerCase().replace(/^www\./, '');
        if (SHORTENERS.has(host)) return true;
        for (const d of SHORTENERS) {
          if (host.endsWith(`.${d}`)) return true;
        }
        return false;
      } catch (_) {
        return false;
      }
    }

    function purgeIfShortener() {
      if (isShortenerUrl(cloudReadUrlInput.value)) {
        cloudReadUrlInput.value = '';
        uploadStatus.textContent = 'Acortador detectado: el enlace se borró automáticamente. Usa Mega, MediaFire, Drive u otro enlace directo.';
      }
      if (isShortenerUrl(coverUrlInput.value)) {
        coverUrlInput.value = '';
        uploadStatus.textContent = 'Acortador detectado en la URL de portada: se borró automáticamente.';
      }
    }

    cloudReadUrlInput.addEventListener('input', purgeIfShortener);
    cloudReadUrlInput.addEventListener('paste', () => setTimeout(purgeIfShortener, 0));
    coverUrlInput.addEventListener('input', purgeIfShortener);
    coverUrlInput.addEventListener('paste', () => setTimeout(purgeIfShortener, 0));

    function escapeHtml(str) {
      return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function populateOptions(selectEl, values) {
      const current = selectEl.value;
      const firstOption = selectEl.options[0];
      selectEl.innerHTML = '';
      selectEl.appendChild(firstOption);
      [...new Set(values.filter(Boolean))].sort().forEach((val) => {
        const opt = document.createElement('option');
        opt.value = val;
        opt.textContent = val;
        selectEl.appendChild(opt);
      });
      if ([...selectEl.options].some((o) => o.value === current)) {
        selectEl.value = current;
      }
    }

    function populateDatalist(listEl, values) {
      listEl.innerHTML = '';
      [...new Set(values.filter(Boolean))].sort().forEach((val) => {
        const opt = document.createElement('option');
        opt.value = val;
        listEl.appendChild(opt);
      });
    }

    function renderComics(list) {
      counter.textContent = `${list.length} ${list.length === 1 ? 'cómic' : 'cómics'}`;
      if (!list.length) {
        comicsGrid.innerHTML = '<p>No hay cómics que coincidan con los filtros.</p>';
        return;
      }

      const showDelete = isAdminActive();

      comicsGrid.innerHTML = list
        .map((c) => {
          const safeTitle = escapeHtml(c.title);
          const safeId = escapeHtml(c.id);
          const safeSynopsis = escapeHtml(c.synopsis || 'Sin sinopsis disponible.');
          const downloadUrl = c.cloudReadUrl || `/leer/${encodeURIComponent(c.id)}`;

          const coverHtml = c.coverUrl
            ? `<img src="${escapeHtml(c.coverUrl)}" alt="${safeTitle}" loading="lazy" onerror="this.outerHTML='<div class=\\'cover-fallback\\'>${safeTitle}</div>'" />`
            : `<div class="cover-fallback">${safeTitle}</div>`;

          const deleteHtml = showDelete
            ? `<button type="button" class="btn-danger" onclick="deleteComic('${safeId}')">Eliminar</button>`
            : '';

          return `
            <article class="card">
              ${coverHtml}
              <div class="card-body">
                <div class="badges">
                  <span class="badge">${escapeHtml(c.publisher || 'General')}</span>
                  <span class="badge">${escapeHtml(c.character || 'Varios')}</span>
                  <span class="badge">${escapeHtml(c.collection || 'Sin colección')}</span>
                </div>
                <h2 title="${safeTitle}">${safeTitle}</h2>
                <div class="synopsis-wrap">
                  <p class="synopsis-preview">${safeSynopsis}</p>
                  <div class="synopsis-tooltip">${safeSynopsis}</div>
                </div>
                <div class="card-actions">
                  <a class="btn btn-primary" href="${escapeHtml(downloadUrl)}" target="_blank" rel="noopener noreferrer">Descargar</a>
                  <button type="button" class="btn-report" onclick="openReportModal('${safeId}')">Reportar</button>
                  ${deleteHtml}
                </div>
              </div>
            </article>
          `;
        })
        .join('');
    }

    function applyFilters() {
      const q = searchInput.value.trim().toLowerCase();
      const pub = publisherSelect.value;
      const charName = characterSelect.value;
      const col = collectionSelect.value;

      const filtered = allComics.filter((c) => {
        if (pub !== 'all' && c.publisher !== pub) return false;
        if (charName !== 'all' && c.character !== charName) return false;
        if (col !== 'all' && c.collection !== col) return false;
        if (q) {
          const haystack = `${c.title} ${c.publisher} ${c.character} ${c.collection} ${c.synopsis || ''}`.toLowerCase();
          if (!haystack.includes(q)) return false;
        }
        return true;
      });

      renderComics(filtered);
    }

    function syncCatalogMetadata() {
      const pubs = allComics.map((c) => c.publisher);
      const chars = allComics.map((c) => c.character);
      const cols = allComics.map((c) => c.collection);

      populateOptions(publisherSelect, pubs);
      populateOptions(characterSelect, chars);
      populateOptions(collectionSelect, cols);

      populateDatalist(publishersList, pubs);
      populateDatalist(charactersList, chars);
      populateDatalist(collectionsList, cols);
    }

    function toggleModal(open) {
      uploadModal.classList.toggle('open', open);
      uploadModal.setAttribute('aria-hidden', String(!open));
      if (open) uploadStatus.textContent = '';
    }

    function toggleReportModal(open) {
      reportModal.classList.toggle('open', open);
      reportModal.setAttribute('aria-hidden', String(!open));
      if (open) reportStatus.textContent = '';
    }

    window.openReportModal = function (comicId) {
      const comic = allComics.find((c) => c.id === comicId);
      if (!comic) return;
      reportComicIdInput.value = comic.id;
      reportComicTitle.textContent = comic.title || comic.id;
      reportDetailsInput.value = '';
      const defaultRadio = reportForm.querySelector('input[name="reason"][value="broken_link"]');
      if (defaultRadio) defaultRadio.checked = true;
      toggleReportModal(true);
    };

    closeReportBtn.addEventListener('click', () => toggleReportModal(false));
    cancelReportBtn.addEventListener('click', () => toggleReportModal(false));
    reportModal.addEventListener('click', (e) => {
      if (e.target === reportModal) toggleReportModal(false);
    });

    reportForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      reportStatus.textContent = '';

      const comicId = reportComicIdInput.value;
      const reason = reportForm.querySelector('input[name="reason"]:checked')?.value || '';
      const details = reportDetailsInput.value.trim();
      const reportedBy = document.getElementById('reportedByInput').value.trim();

      if (!reason) {
        reportStatus.textContent = 'Selecciona un motivo para el reporte.';
        return;
      }

      submitReportBtn.disabled = true;
      reportStatus.textContent = 'Enviando reporte...';

      try {
        const res = await fetch('/api/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ comicId, reason, details, reportedBy })
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'No se pudo enviar el reporte.');
        }

        reportStatus.style.color = '#86efac';
        reportStatus.textContent = '¡Reporte enviado! Gracias por ayudar a mantener el catálogo limpio.';
        setTimeout(() => {
          reportStatus.style.color = '';
          toggleReportModal(false);
        }, 900);
      } catch (err) {
        reportStatus.style.color = '';
        reportStatus.textContent = err.message;
      } finally {
        submitReportBtn.disabled = false;
      }
    });

    adminModeBtn.addEventListener('click', () => {
      if (isAdminActive()) {
        sessionStorage.removeItem('comics_admin_key');
        syncAdminButtonText();
        applyFilters();
        return;
      }

      const key = prompt('Ingresa la clave de administrador:');
      if (key && key.trim()) {
        sessionStorage.setItem('comics_admin_key', key.trim());
        syncAdminButtonText();
        applyFilters();
      }
    });

    window.deleteComic = async function (id) {
      const adminKey = sessionStorage.getItem('comics_admin_key') || '';
      if (!adminKey) return;
      if (!confirm('¿Seguro que quieres eliminar este cómic de forma permanente?')) return;

      try {
        const res = await fetch(`/api/comics/${encodeURIComponent(id)}`, {
          method: 'DELETE',
          headers: { 'x-admin-key': adminKey }
        });
        const data = await res.json();

        if (!res.ok) {
          alert(data.error || 'No se pudo eliminar el cómic.');
          if (res.status === 401) {
            sessionStorage.removeItem('comics_admin_key');
            syncAdminButtonText();
            applyFilters();
          }
          return;
        }

        allComics = allComics.filter((c) => c.id !== id);
        syncCatalogMetadata();
        applyFilters();
      } catch (_) {
        alert('Error de red al intentar eliminar el cómic.');
      }
    };

    openUploadBtn.addEventListener('click', () => toggleModal(true));
    closeUploadBtn.addEventListener('click', () => toggleModal(false));
    cancelUploadBtn.addEventListener('click', () => toggleModal(false));
    uploadModal.addEventListener('click', (e) => {
      if (e.target === uploadModal) toggleModal(false);
    });

    uploadForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      purgeIfShortener();
      uploadStatus.textContent = '';

      if (!cloudReadUrlInput.value.trim()) {
        uploadStatus.textContent = 'Debes ingresar un enlace de descarga válido.';
        return;
      }

      const hasCoverFile = Boolean(coverInput.files && coverInput.files.length > 0);
      const hasCoverUrl = Boolean(coverUrlInput.value.trim());
      if (!hasCoverFile && !hasCoverUrl) {
        uploadStatus.textContent = 'La portada es obligatoria: sube una imagen o pega una URL de portada.';
        return;
      }

      uploadStatus.textContent = 'Publicando en el catálogo...';
      submitUploadBtn.disabled = true;

      try {
        const formData = new FormData(uploadForm);
        const headers = {};
        if (requiresUploadKey && uploadKeyInput.value.trim()) {
          headers['x-upload-key'] = uploadKeyInput.value.trim();
        }

        const res = await fetch('/api/comics', {
          method: 'POST',
          headers,
          body: formData
        });

        const data = await res.json();
        if (!res.ok) {
          if (data.blockedShortener) {
            purgeIfShortener();
          }
          throw new Error(data.error || 'No se pudo publicar el cómic.');
        }

        allComics.unshift(data.comic);
        syncCatalogMetadata();
        applyFilters();
        uploadForm.reset();
        toggleModal(false);
      } catch (err) {
        uploadStatus.textContent = err.message;
      } finally {
        submitUploadBtn.disabled = false;
      }
    });

    async function init() {
      syncAdminButtonText();
      const [comicsRes, metaRes] = await Promise.all([
        fetch('/api/comics'),
        fetch('/api/meta')
      ]);
      const data = await comicsRes.json();
      const meta = metaRes.ok ? await metaRes.json() : {};

      requiresUploadKey = Boolean(meta.requiresUploadKey);
      if (requiresUploadKey) {
        uploadKeyField.style.display = 'flex';
      }

      allComics = data.comics || [];
      syncCatalogMetadata();
      renderComics(allComics);
    }

    [searchInput, publisherSelect, characterSelect, collectionSelect].forEach((el) => {
      el.addEventListener('input', applyFilters);
      el.addEventListener('change', applyFilters);
    });

    resetBtn.addEventListener('click', () => {
      searchInput.value = '';
      publisherSelect.value = 'all';
      characterSelect.value = 'all';
      collectionSelect.value = 'all';
      renderComics(allComics);
    });

    init();
  </script>
</body>
</html>
```[cite: 10]
