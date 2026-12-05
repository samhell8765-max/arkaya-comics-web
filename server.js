const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || process.env.COMICS_PORT || 3050;
const DATA_PATH = path.join(__dirname, 'data', 'comics.json');
const FOLDERS_PATH = path.join(__dirname, 'data', 'folders.json');
const REPORTS_PATH = path.join(__dirname, 'data', 'reports.json');
const STORAGE_PATH = path.join(__dirname, 'storage');
const UPLOAD_KEY = process.env.UPLOAD_KEY || '';
const ADMIN_KEY = process.env.ADMIN_KEY || '';

const GITHUB_TOKEN = process.env.GITHUB_TOKEN || '';
const GITHUB_REPO = process.env.GITHUB_REPO || '';
const GITHUB_BRANCH = process.env.GITHUB_BRANCH || 'main';
const GITHUB_COMICS_PATH = process.env.GITHUB_COMICS_PATH || 'data/comics.json';

const MAX_COVER_SIZE = 10 * 1024 * 1024; // 10 MB máximo para portada
const IMAGE_EXTS = new Set(['.webp', '.jpg', '.jpeg', '.png']);
const VALID_REPORT_REASONS = new Set(['broken_link', 'inappropriate_content']);

const SHORTENER_DOMAINS = new Set([
  // Acortadores clásicos, marketing y redes
  'bit.ly', 'bitly.com', 'j.mp', 'tinyurl.com', 'tiny.cc', 'ow.ly', 't.co',
  'goo.gl', 'cutt.ly', 'rebrand.ly', 'rb.gy', 'short.io', 'shorturl.at',
  'bl.ink', 't.ly', 'dub.sh', 'is.gd', 'v.gd', 'soo.gd', 'clck.ru',
  'buff.ly', 'dlvr.it', 'lnkd.in', 'youtu.be', 'amzn.to', 'spoti.fi',
  'x.co', 'u.to', 'qps.ru', 'ity.im', 'chilp.it', 'budurl.com', 'po.st',
  'trib.al', 'ift.tt', 'fb.me', 'ulvis.net', 'rotf.lol', 'snip.ly',
  'yourls.org', 'tr.im', 'cli.gs', 'twurl.nl', 'ff.im', 'mcaf.ee',
  'urlz.fr', 'zpr.io', 'bc.vc', 'sh.st', 'shorte.st',

  // Acortadores de monetización, anuncios y descargas
  'adf.ly', 'j.gs', 'q.gs', 'u.bb', 'linkvertise.com', 'link-to.net',
  'link-hub.net', 'link-center.net', 'direct-link.net', 'ouo.io', 'ouo.press',
  'shrinkme.io', 'shrinke.me', 'shrinkearn.com', 'shrtfly.com', 'exe.io',
  'adshrink.it', 'clicksfly.com', 'za.gl', 'fc.lc', 'clk.sh', 'gplinks.co',
  'droplink.co', 'cutwin.com', 'ay.gy', 'gestyy.com', 'corneey.com',
  'adfoc.us', 'tmearn.com', 'megaurl.in', 'earn.gg', 'loot-link.com',
  'loot-links.com', 'lootdest.org', 'sub2get.com', 'sub2unlock.com',
  'boost.ink', 'mboost.me', 'paster.so', 'exeo.app'
]);

async function loadExternalServerShorteners() {
  if (typeof fetch !== 'function') return;
  const sources = [
    'https://raw.githubusercontent.com/PeterDaveHello/url-shorteners/master/list',
    'https://raw.githubusercontent.com/korlabsio/urlshortener/refs/heads/main/names.txt'
  ];

  let added = 0;
  for (const url of sources) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(url, { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const text = await res.text();
      text.split(/\r?\n/).forEach((line) => {
        const clean = line
          .trim()
          .toLowerCase()
          .replace(/^#.*$/, '')
          .replace(/^\|\|/, '')
          .replace(/\^.*$/, '')
          .replace(/^www\./, '');
        if (clean && clean.includes('.') && !clean.includes(' ') && !SHORTENER_DOMAINS.has(clean)) {
          SHORTENER_DOMAINS.add(clean);
          added += 1;
        }
      });
    } catch (_) {
      // Continúa sin interrumpir el servidor si falla la consulta externa
    }
  }

  if (added > 0) {
    console.log(`[ComicsWeb] Bloqueador de acortadores actualizado (+${added} dominios; total: ${SHORTENER_DOMAINS.size})`);
  }
}

loadExternalServerShorteners();
setInterval(loadExternalServerShorteners, 12 * 60 * 60 * 1000);

fs.mkdirSync(path.dirname(DATA_PATH), { recursive: true });
fs.mkdirSync(STORAGE_PATH, { recursive: true });

function readJsonArray(filePath, label) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`[ComicsWeb] Error leyendo ${label}:`, err.message);
    return [];
  }
}

function writeJsonArray(filePath, data) {
  const tempPath = `${filePath}.tmp`;
  fs.writeFileSync(tempPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tempPath, filePath);
}

function readComics() {
  return readJsonArray(DATA_PATH, 'comics.json');
}

function writeComics(comics) {
  writeJsonArray(DATA_PATH, comics);
}

function readFolders() {
  return readJsonArray(FOLDERS_PATH, 'folders.json');
}

function writeFolders(folders) {
  writeJsonArray(FOLDERS_PATH, folders);
}

function readReports() {
  return readJsonArray(REPORTS_PATH, 'reports.json');
}

function writeReports(reports) {
  writeJsonArray(REPORTS_PATH, reports);
}

async function syncComicsToGitHub(commitMessage = 'chore: sync comics catalog') {
  if (!GITHUB_TOKEN || !GITHUB_REPO) return;
  if (typeof fetch !== 'function') {
    console.warn('[ComicsWeb] fetch no disponible en esta versión de Node para sincronizar con GitHub.');
    return;
  }

  try {
    const comics = readComics();
    const folders = readFolders().map((f) => ({
      ...f,
      isFolder: true,
      issues: Array.isArray(f.issues) ? f.issues : []
    }));
    const payloadData = {
      updatedAt: new Date().toISOString(),
      comics,
      folders
    };

    const apiBase = `https://api.github.com/repos/${GITHUB_REPO}/contents/${encodeURIComponent(GITHUB_COMICS_PATH).replace(/%2F/g, '/')}`;
    const headers = {
      Authorization: `Bearer ${GITHUB_TOKEN}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'User-Agent': 'crow-comics-web'
    };

    let sha;
    const getRes = await fetch(`${apiBase}?ref=${encodeURIComponent(GITHUB_BRANCH)}`, { headers });
    if (getRes.ok) {
      const existing = await getRes.json();
      if (existing && existing.sha) sha = existing.sha;
    } else if (getRes.status !== 404) {
      const errText = await getRes.text();
      console.error(`[ComicsWeb] Error consultando archivo en GitHub (${getRes.status}): ${errText}`);
      return;
    }

    const contentBase64 = Buffer.from(JSON.stringify(payloadData, null, 2), 'utf8').toString('base64');
    const body = {
      message: commitMessage,
      content: contentBase64,
      branch: GITHUB_BRANCH
    };
    if (sha) body.sha = sha;

    const putRes = await fetch(apiBase, {
      method: 'PUT',
      headers,
      body: JSON.stringify(body)
    });

    if (!putRes.ok) {
      const putErr = await putRes.text();
      console.error(`[ComicsWeb] Error sincronizando con GitHub (${putRes.status}): ${putErr}`);
      return;
    }

    console.log(`[ComicsWeb] Sincronizado con GitHub (${GITHUB_REPO}@${GITHUB_BRANCH}:${GITHUB_COMICS_PATH})`);
  } catch (err) {
    console.error('[ComicsWeb] Excepción al sincronizar con GitHub:', err.message);
  }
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

function createCoverUploader(prefixName = 'cover') {
  const storage = multer.diskStorage({
    destination: (req, file, cb) => {
      if (!req.uploadFolderName) {
        const baseName = req.body?.title || req.body?.folderTitle || 'comic';
        const baseSlug = slugify(baseName) || 'comic';
        req.uploadFolderName = `${baseSlug}-${Date.now().toString(36)}`;
      }
      const targetDir = path.join(STORAGE_PATH, req.uploadFolderName);
      fs.mkdirSync(targetDir, { recursive: true });
      cb(null, targetDir);
    },
    filename: (req, file, cb) => {
      const ext = path.extname(file.originalname || '').toLowerCase();
      cb(null, `${prefixName}-${Date.now().toString(36)}${ext}`);
    }
  });

  return multer({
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
}

const uploadCover = createCoverUploader('cover');
const uploadIssueCover = createCoverUploader('issue');

function hasValidUploadKey(req) {
  if (!UPLOAD_KEY) return true;
  const provided = req.get('x-upload-key') || '';
  return provided === UPLOAD_KEY;
}

function hasValidAdminKey(req) {
  if (!ADMIN_KEY) return { ok: false, status: 403, error: 'El borrado de administrador no está configurado (define ADMIN_KEY).' };
  const providedKey = req.get('x-admin-key') || '';
  if (providedKey !== ADMIN_KEY) {
    return { ok: false, status: 401, error: 'Clave de administrador incorrecta.' };
  }
  return { ok: true };
}

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use('/media', express.static(STORAGE_PATH));

app.get('/api/meta', (req, res) => {
  const comics = readComics();
  const folders = readFolders();
  const allItems = [...comics, ...folders];

  const publishers = [...new Set(allItems.map((c) => c.publisher).filter(Boolean))].sort();
  const characters = [...new Set(allItems.map((c) => c.character).filter(Boolean))].sort();
  const collections = [...new Set(allItems.map((c) => c.collection).filter(Boolean))].sort();

  res.json({
    publishers,
    characters,
    collections,
    folders: folders.map((f) => ({
      id: f.id,
      title: f.title,
      publisher: f.publisher,
      character: f.character,
      collection: f.collection,
      coverUrl: f.coverUrl,
      issueCount: Array.isArray(f.issues) ? f.issues.length : 0
    })),
    requiresUploadKey: Boolean(UPLOAD_KEY),
    adminEnabled: Boolean(ADMIN_KEY)
  });
});

app.get('/api/comics', (req, res) => {
  const { publisher, character, collection, q } = req.query;
  const comics = readComics();
  const folders = readFolders().map((f) => ({
    ...f,
    isFolder: true,
    issues: Array.isArray(f.issues) ? f.issues : []
  }));

  let list = [...folders, ...comics];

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
    list = list.filter((c) => {
      const issueMatch = Array.isArray(c.issues)
        ? c.issues.some(
            (iss) =>
              String(iss.title || '').toLowerCase().includes(needle) ||
              String(iss.issueNumber || '').toLowerCase().includes(needle)
          )
        : false;
      return (
        issueMatch ||
        String(c.title || '').toLowerCase().includes(needle) ||
        String(c.character || '').toLowerCase().includes(needle) ||
        String(c.collection || '').toLowerCase().includes(needle) ||
        String(c.publisher || '').toLowerCase().includes(needle)
      );
    });
  }

  res.json({ total: list.length, comics: list });
});

app.get('/api/comics/:id', (req, res) => {
  const comic = readComics().find((c) => c.id === req.params.id);
  if (comic) return res.json(comic);

  const folder = readFolders().find((f) => f.id === req.params.id);
  if (folder) return res.json({ ...folder, isFolder: true });

  return res.status(404).json({ error: 'Elemento no encontrado' });
});

app.post('/api/folders', (req, res) => {
  if (!hasValidUploadKey(req)) {
    return res.status(401).json({ error: 'Clave de subida inválida.' });
  }

  const handler = uploadCover.single('cover');
  handler(req, res, (err) => {
    const cleanup = () => {
      if (req.uploadFolderName) {
        fs.rmSync(path.join(STORAGE_PATH, req.uploadFolderName), { recursive: true, force: true });
      }
    };

    if (err) {
      cleanup();
      return res.status(400).json({ error: err.message || 'Error al procesar la portada de la carpeta.' });
    }

    const title = String(req.body?.title || '').trim();
    const publisher = String(req.body?.publisher || '').trim() || 'Independiente';
    const character = String(req.body?.character || '').trim() || 'Varios';
    const collection = String(req.body?.collection || '').trim() || 'Grapas';
    const synopsis = String(req.body?.synopsis || '').trim();
    const uploadedBy = String(req.body?.uploadedBy || '').trim() || 'Comunidad';
    const coverUrlInput = String(req.body?.coverUrl || '').trim();
    const yearRaw = parseInt(req.body?.year, 10);
    const year = Number.isFinite(yearRaw) ? yearRaw : new Date().getFullYear();

    if (!title) {
      cleanup();
      return res.status(400).json({ error: 'El nombre de la carpeta / serie es obligatorio.' });
    }

    const coverUrlCheck = validateHttpUrl(coverUrlInput);
    if (!coverUrlCheck.valid) {
      cleanup();
      return res.status(400).json({
        error: coverUrlCheck.error,
        blockedShortener: coverUrlCheck.blockedShortener
      });
    }

    const folderId = req.uploadFolderName || `folder-${slugify(title) || 'serie'}-${Date.now().toString(36)}`;
    const coverUrl = req.file ? `/media/${folderId}/${req.file.filename}` : coverUrlCheck.url;

    if (!coverUrl) {
      cleanup();
      return res.status(400).json({ error: 'La portada de la carpeta es obligatoria: sube una imagen o pega una URL válida.' });
    }

    const newFolder = {
      id: folderId,
      isFolder: true,
      title,
      publisher,
      character,
      collection,
      year,
      synopsis,
      uploadedBy,
      coverUrl,
      issues: [],
      createdAt: new Date().toISOString()
    };

    const folders = readFolders();
    folders.unshift(newFolder);
    writeFolders(folders);
    syncComicsToGitHub(`feat: add folder "${title}"`);

    return res.status(201).json({ folder: newFolder });
  });
});

app.post('/api/folders/:folderId/issues', (req, res) => {
  if (!hasValidUploadKey(req)) {
    return res.status(401).json({ error: 'Clave de subida inválida.' });
  }

  const folders = readFolders();
  const folderIndex = folders.findIndex((f) => f.id === req.params.folderId);
  if (folderIndex === -1) {
    return res.status(404).json({ error: 'La carpeta seleccionada no existe.' });
  }

  const folder = folders[folderIndex];
  req.uploadFolderName = path.basename(String(folder.id || 'folder'));

  const handler = uploadIssueCover.single('cover');
  handler(req, res, (err) => {
    const cleanupUploadedFile = () => {
      if (req.file && req.file.path && fs.existsSync(req.file.path)) {
        fs.rmSync(req.file.path, { force: true });
      }
    };

    if (err) {
      cleanupUploadedFile();
      return res.status(400).json({ error: err.message || 'Error al procesar la portada de la grapa.' });
    }

    const issueNumber = String(req.body?.issueNumber || '').trim();
    const title = String(req.body?.title || '').trim() || (issueNumber ? `${folder.title} #${issueNumber}` : 'Grapa');
    const rawCloudUrl = String(req.body?.cloudReadUrl || '').trim();
    const uploadedBy = String(req.body?.uploadedBy || '').trim() || folder.uploadedBy || 'Comunidad';
    const notes = String(req.body?.notes || '').trim();
    const coverUrlInput = String(req.body?.coverUrl || '').trim();

    const linkCheck = validateHttpUrl(rawCloudUrl);
    if (!linkCheck.valid) {
      cleanupUploadedFile();
      return res.status(400).json({
        error: linkCheck.error,
        blockedShortener: linkCheck.blockedShortener
      });
    }

    if (!linkCheck.url) {
      cleanupUploadedFile();
      return res.status(400).json({ error: 'Debes agregar un enlace directo de descarga para la grapa.' });
    }

    const coverUrlCheck = validateHttpUrl(coverUrlInput);
    if (!coverUrlCheck.valid) {
      cleanupUploadedFile();
      return res.status(400).json({
        error: coverUrlCheck.error,
        blockedShortener: coverUrlCheck.blockedShortener
      });
    }

    const coverUrl = req.file
      ? `/media/${req.uploadFolderName}/${req.file.filename}`
      : coverUrlCheck.url;

    if (!coverUrl) {
      cleanupUploadedFile();
      return res.status(400).json({ error: 'La portada/carátula de la grapa es obligatoria: sube una imagen o pega una URL válida.' });
    }

    if (!Array.isArray(folder.issues)) {
      folder.issues = [];
    }

    const issue = {
      id: `iss_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      issueNumber: issueNumber || String(folder.issues.length + 1),
      title,
      coverUrl,
      cloudReadUrl: linkCheck.url,
      uploadedBy,
      notes,
      createdAt: new Date().toISOString()
    };

    folder.issues.push(issue);
    folders[folderIndex] = folder;
    writeFolders(folders);
    syncComicsToGitHub(`feat: add issue "${title}" to ${folder.title}`);

    return res.status(201).json({ folder, issue });
  });
});

app.delete('/api/folders/:folderId/issues/:issueId', (req, res) => {
  const adminCheck = hasValidAdminKey(req);
  if (!adminCheck.ok) {
    return res.status(adminCheck.status).json({ error: adminCheck.error });
  }

  const folders = readFolders();
  const folderIndex = folders.findIndex((f) => f.id === req.params.folderId);
  if (folderIndex === -1) {
    return res.status(404).json({ error: 'Carpeta no encontrada.' });
  }

  const folder = folders[folderIndex];
  const issues = Array.isArray(folder.issues) ? folder.issues : [];
  const issueIndex = issues.findIndex((iss) => iss.id === req.params.issueId);
  if (issueIndex === -1) {
    return res.status(404).json({ error: 'Grapa no encontrada.' });
  }

  const [removedIssue] = issues.splice(issueIndex, 1);
  folder.issues = issues;
  folders[folderIndex] = folder;
  writeFolders(folders);
  syncComicsToGitHub(`chore: remove issue "${removedIssue.title}" from ${folder.title}`);

  const safeFolderId = path.basename(String(folder.id || ''));
  if (safeFolderId && typeof removedIssue.coverUrl === 'string' && removedIssue.coverUrl.startsWith(`/media/${safeFolderId}/`)) {
    const fileName = path.basename(removedIssue.coverUrl);
    const coverFile = path.join(STORAGE_PATH, safeFolderId, fileName);
    if (fs.existsSync(coverFile)) {
      fs.rmSync(coverFile, { force: true });
    }
  }

  return res.json({ deleted: removedIssue.id, folder });
});

app.post('/api/comics', (req, res) => {
  if (!hasValidUploadKey(req)) {
    return res.status(401).json({ error: 'Clave de subida inválida.' });
  }

  const handler = uploadCover.single('cover');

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
    syncComicsToGitHub(`feat: add comic "${title}"`);

    return res.status(201).json({ comic: newComic });
  });
});

app.put('/api/comics/:id', (req, res) => {
  const adminCheck = hasValidAdminKey(req);
  if (!adminCheck.ok) {
    return res.status(adminCheck.status).json({ error: adminCheck.error });
  }

  const comics = readComics();
  const comicIndex = comics.findIndex((c) => c.id === req.params.id);
  const folders = comicIndex === -1 ? readFolders() : null;
  const folderIndex = folders ? folders.findIndex((f) => f.id === req.params.id) : -1;

  if (comicIndex === -1 && folderIndex === -1) {
    return res.status(404).json({ error: 'Elemento no encontrado.' });
  }

  const target = comicIndex !== -1 ? comics[comicIndex] : folders[folderIndex];
  const isFolderItem = comicIndex === -1;
  const safeFolder = path.basename(String(target.id || 'comic'));
  req.uploadFolderName = safeFolder;

  const handler = uploadCover.single('cover');
  handler(req, res, (err) => {
    const cleanupUploadedFile = () => {
      if (req.file && req.file.path && fs.existsSync(req.file.path)) {
        fs.rmSync(req.file.path, { force: true });
      }
    };

    if (err) {
      cleanupUploadedFile();
      return res.status(400).json({ error: err.message || 'Error al procesar la portada.' });
    }

    if (req.body?.cloudReadUrl !== undefined) {
      const linkCheck = validateHttpUrl(req.body.cloudReadUrl);
      if (!linkCheck.valid) {
        cleanupUploadedFile();
        return res.status(400).json({
          error: linkCheck.error,
          blockedShortener: linkCheck.blockedShortener
        });
      }
      target.cloudReadUrl = linkCheck.url;
    }

    if (req.body?.coverUrl !== undefined) {
      const coverCheck = validateHttpUrl(req.body.coverUrl);
      if (!coverCheck.valid) {
        cleanupUploadedFile();
        return res.status(400).json({
          error: coverCheck.error,
          blockedShortener: coverCheck.blockedShortener
        });
      }
      if (coverCheck.url) {
        target.coverUrl = coverCheck.url;
      }
    }

    if (req.file) {
      const targetDir = path.join(STORAGE_PATH, safeFolder);
      fs.mkdirSync(targetDir, { recursive: true });
      const destPath = path.join(targetDir, req.file.filename);
      if (req.file.path !== destPath) {
        fs.renameSync(req.file.path, destPath);
      }
      target.coverUrl = `/media/${safeFolder}/${req.file.filename}`;
    }

    if (req.body?.title !== undefined) {
      const nextTitle = String(req.body.title).trim();
      if (!nextTitle) {
        cleanupUploadedFile();
        return res.status(400).json({ error: 'El título no puede estar vacío.' });
      }
      target.title = nextTitle;
    }

    if (req.body?.publisher !== undefined) {
      target.publisher = String(req.body.publisher).trim() || target.publisher;
    }
    if (req.body?.character !== undefined) {
      target.character = String(req.body.character).trim() || target.character;
    }
    if (req.body?.collection !== undefined) {
      target.collection = String(req.body.collection).trim() || target.collection;
    }
    if (req.body?.synopsis !== undefined) {
      target.synopsis = String(req.body.synopsis).trim();
    }
    if (req.body?.uploadedBy !== undefined) {
      target.uploadedBy = String(req.body.uploadedBy).trim() || target.uploadedBy;
    }
    if (req.body?.year !== undefined) {
      const parsedYear = parseInt(req.body.year, 10);
      if (Number.isFinite(parsedYear)) {
        target.year = parsedYear;
      }
    }

    target.updatedAt = new Date().toISOString();

    if (isFolderItem) {
      folders[folderIndex] = target;
      writeFolders(folders);
      syncComicsToGitHub(`chore: update folder "${target.title}"`);
      return res.json({ folder: { ...target, isFolder: true } });
    }

    comics[comicIndex] = target;
    writeComics(comics);
    syncComicsToGitHub(`chore: update comic "${target.title}"`);
    return res.json({ comic: target });
  });
});

app.delete('/api/comics/:id', (req, res) => {
  const adminCheck = hasValidAdminKey(req);
  if (!adminCheck.ok) {
    return res.status(adminCheck.status).json({ error: adminCheck.error });
  }

  const comics = readComics();
  const comicIndex = comics.findIndex((c) => c.id === req.params.id);
  if (comicIndex !== -1) {
    const [removed] = comics.splice(comicIndex, 1);
    writeComics(comics);
    syncComicsToGitHub(`chore: delete comic "${removed.title}"`);

    const safeId = path.basename(String(removed.id || ''));
    if (safeId) {
      const comicDir = path.join(STORAGE_PATH, safeId);
      if (fs.existsSync(comicDir)) {
        fs.rmSync(comicDir, { recursive: true, force: true });
      }
    }
    return res.json({ deleted: removed.id });
  }

  const folders = readFolders();
  const folderIndex = folders.findIndex((f) => f.id === req.params.id);
  if (folderIndex !== -1) {
    const [removedFolder] = folders.splice(folderIndex, 1);
    writeFolders(folders);
    syncComicsToGitHub(`chore: delete folder "${removedFolder.title}"`);

    const safeId = path.basename(String(removedFolder.id || ''));
    if (safeId) {
      const folderDir = path.join(STORAGE_PATH, safeId);
      if (fs.existsSync(folderDir)) {
        fs.rmSync(folderDir, { recursive: true, force: true });
      }
    }
    return res.json({ deleted: removedFolder.id, type: 'folder' });
  }

  return res.status(404).json({ error: 'Elemento no encontrado.' });
});

app.post('/api/report', (req, res) => {
  const comicId = String(req.body?.comicId || '').trim();
  const reason = String(req.body?.reason || '').trim();
  const details = String(req.body?.details || '').trim().slice(0, 500);
  const reportedBy = String(req.body?.reportedBy || '').trim().slice(0, 80) || 'Anónimo';

  if (!comicId) {
    return res.status(400).json({ error: 'Falta el ID del elemento a reportar.' });
  }

  if (!VALID_REPORT_REASONS.has(reason)) {
    return res.status(400).json({
      error: 'Selecciona un motivo válido: Link caído o Contenido inapropiado.'
    });
  }

  const comic = readComics().find((c) => c.id === comicId);
  const folder = !comic ? readFolders().find((f) => f.id === comicId) : null;
  const target = comic || folder;

  if (!target) {
    return res.status(404).json({ error: 'El cómic o carpeta reportada no existe.' });
  }

  const report = {
    id: `rep_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    comicId: target.id,
    comicTitle: target.title,
    cloudReadUrl: target.cloudReadUrl || '',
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
  const adminCheck = hasValidAdminKey(req);
  if (!adminCheck.ok) {
    return res.status(adminCheck.status).json({ error: adminCheck.error });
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
