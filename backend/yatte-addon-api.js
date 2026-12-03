import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { validateTorrentBase64 } from '../torrent-engine/validate-source.js';
import { assertStorageAvailable } from './storage.js';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ogv', '.ts', '.m2ts']);
const SERIES_PATTERN = /^(.*?)[ ._-]+(?:s(\d{1,2})e(\d{1,3})|(\d{1,2})x(\d{1,3}))(.*)$/i;
const PUBLIC_DOMAIN_LICENSES = new Set([
  'https://creativecommons.org/publicdomain/mark/1.0/',
  'http://creativecommons.org/publicdomain/mark/1.0/',
  'https://creativecommons.org/publicdomain/zero/1.0/',
  'http://creativecommons.org/publicdomain/zero/1.0/',
]);
const ARCHIVE_VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ogv', '.ts', '.m2ts']);
const TASK_KEYS = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'uploadSpeed', 'errorCode', 'errorMessage', 'dir', 'files', 'bittorrent'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function verifyPublicDomainSignature(identifier, videoFile, expires, signature, secret) {
  if (!/^[\w-]{5,80}$/.test(identifier || '') || typeof videoFile !== 'string' || videoFile.length > 1024
    || !/^\d{10}$/.test(expires || '') || !/^[\w-]{43}$/.test(signature || '') || !secret) return false;
  const expiry = Number(expires);
  const now = Math.floor(Date.now() / 1000);
  if (expiry < now || expiry > now + 6 * 60 * 60 + 60) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${identifier}.${videoFile}.${expires}`).digest('base64url');
  const left = Buffer.from(expected);
  const right = Buffer.from(signature);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function archiveJson(identifier) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const response = await fetch(`https://archive.org/metadata/${encodeURIComponent(identifier)}`, {
      headers: { accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) throw new Error(`Internet Archive a répondu ${response.status}`);
    const text = await response.text();
    if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error('Métadonnées Internet Archive trop volumineuses.');
    return JSON.parse(text);
  } finally { clearTimeout(timer); }
}

async function archiveTorrent(identifier, filename) {
  const parts = filename.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) throw new Error('Fichier torrent Internet Archive invalide.');
  const encodedPath = parts.map(encodeURIComponent).join('/');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetch(`https://archive.org/download/${encodeURIComponent(identifier)}/${encodedPath}`, { signal: controller.signal });
    if (!response.ok) throw new Error(`Torrent Internet Archive indisponible (${response.status}).`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Torrent Internet Archive vide.');
    const chunks = [];
    let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2 * 1024 * 1024) {
        await reader.cancel();
        throw new Error('Fichier torrent Internet Archive supérieur à 2 Mio.');
      }
      chunks.push(Buffer.from(value));
    }
    return validateTorrentBase64(Buffer.concat(chunks).toString('base64'));
  } finally { clearTimeout(timer); }
}

function safeFilePath(file, downloadDir) {
  const full = path.resolve(file.path);
  const relative = path.relative(path.resolve(downloadDir), full);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) return null;
  return full;
}

function fileId(gid, filePath) {
  return crypto.createHash('sha256').update(`${gid}\0${filePath}`).digest('hex');
}

export function findActiveArchiveTask(tasks, identifier, downloadDir) {
  if (!/^[\w-]{5,80}$/.test(identifier || '')) return null;
  const archiveDir = path.resolve(downloadDir, identifier);
  return (tasks || []).find((task) => !['complete', 'removed', 'error'].includes(task.status)
    && path.resolve(task.directory || '') === archiveDir) || null;
}

function inspectEpisode(name) {
  const match = SERIES_PATTERN.exec(name.replace(/\.[^.]+$/, ''));
  if (!match) return null;
  return {
    show: match[1].replace(/[._]+/g, ' ').trim(),
    season: Number(match[2] || match[4]),
    episode: Number(match[3] || match[5]),
    title: match[6].replace(/[._]+/g, ' ').trim(),
  };
}

function hmac(secret, input) {
  return crypto.createHmac('sha256', secret).update(input).digest('base64url');
}

function signStreamUrl(baseUrl, id, secret) {
  const expires = Math.floor(Date.now() / 1000) + 6 * 60 * 60;
  const signature = hmac(secret, `${id}.${expires}`);
  const url = new URL(`/api/v1/addon/streams/${id}`, baseUrl);
  url.searchParams.set('expires', String(expires));
  url.searchParams.set('signature', signature);
  return url.href;
}

export function verifyStreamSignature(id, expires, signature, secret) {
  if (!/^[a-f\d]{64}$/.test(id) || !/^\d{10}$/.test(expires) || !/^[\w-]{43}$/.test(signature)) return false;
  const expiry = Number(expires);
  const now = Math.floor(Date.now() / 1000);
  if (expiry < now || expiry > now + 6 * 60 * 60 + 60) return false;
  const expected = Buffer.from(hmac(secret, `${id}.${expires}`));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

export async function completedVideoEntries(store, downloadDir, baseUrl, streamSecret) {
  const items = [];
  const seenPaths = new Set();
  for (const task of store?.listTasks() || []) {
    if (task.status !== 'complete') continue;
    for (const [index, file] of task.files.entries()) {
      const length = Number(file.length || 0);
      const completed = Number(file.completedLength || 0);
      if (!file.path || length < 1 || completed < length || !VIDEO_EXTENSIONS.has(path.extname(file.path).toLowerCase())) continue;
      const fullPath = safeFilePath(file, downloadDir);
      if (!fullPath) continue;
      try {
        const id = fileId(task.gid, path.relative(path.resolve(downloadDir), fullPath));
        const realPath = await fs.realpath(fullPath);
        const relative = path.relative(path.resolve(downloadDir), realPath);
        if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) continue;
        const pathKey = process.platform === 'win32' ? realPath.toLocaleLowerCase('en-US') : realPath;
        if (seenPaths.has(pathKey)) continue;
        const stat = await fs.stat(realPath);
        if (!stat.isFile() || stat.size < length) continue;
        seenPaths.add(pathKey);
        const filename = path.basename(realPath);
        const parsed = inspectEpisode(filename);
        const streamUrl = signStreamUrl(baseUrl, id, streamSecret);
        items.push({
          id, type: parsed ? 'series' : 'movie', name: parsed?.show || filename.replace(/\.[^.]+$/, '').replace(/[._]+/g, ' '),
          filename, sizeBytes: length, completed: true, streamUrl,
          video: parsed ? { id: `yatte:video:${id}`, title: parsed.title || `Épisode ${parsed.episode}`, season: parsed.season, episode: parsed.episode } : undefined,
          _path: realPath, _gid: task.gid, _index: index,
        });
      } catch { /* A disappeared, unreadable, or incomplete file is not a library item. */ }
    }
  }
  return items;
}

function toMeta(item, { id = item.id, videos } = {}) {
  return {
    id: `yatte:library:${id}`,
    type: item.type,
    name: item.name,
    description: `${videos?.length ? `${videos.length} épisode(s) · ` : ''}${formatBytes(item.sizeBytes)} · Disponible sur votre serveur Yatte`,
    releaseInfo: item.releaseInfo,
    videos,
  };
}

function formatBytes(value) {
  const units = ['o', 'Kio', 'Mio', 'Gio', 'Tio'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit++; }
  return `${size.toFixed(unit ? 1 : 0)} ${units[unit]}`;
}

export function registerYatteAddonApi(app, { aria2, store, downloadDir, storageLimits = { maxStorageBytes: Number.MAX_SAFE_INTEGER, minFreeBytes: 0 }, addonToken, streamSecret, streamBaseUrl }) {
  if (!addonToken) return;
  let lastTaskSync = 0;
  let taskSyncInFlight;
  const publicDomainDownloads = new Map();

  async function refreshTaskState() {
    if (!aria2 || Date.now() - lastTaskSync < 5000) return;
    if (taskSyncInFlight) return taskSyncInFlight;
    taskSyncInFlight = (async () => {
      try {
        for (const task of await aria2.lists()) store?.saveTask(task);
      } catch { /* Continue with the last persisted snapshot while aria2 is offline. */ }
      finally { lastTaskSync = Date.now(); taskSyncInFlight = null; }
    })();
    return taskSyncInFlight;
  }

  async function list(req, res, next) {
    try {
      await refreshTaskState();
      const entries = await completedVideoEntries(store, downloadDir, streamBaseUrl || `${req.protocol}://${req.get('host')}`, streamSecret);
      const movies = entries.filter((entry) => entry.type === 'movie').map((entry) => ({ ...entry, meta: toMeta(entry) }));
      const groups = new Map();
      for (const entry of entries.filter((item) => item.type === 'series')) {
        const key = entry.name.toLocaleLowerCase('fr');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(entry);
      }
      const series = [...groups.values()].map((episodes) => {
        episodes.sort((a, b) => a.video.season - b.video.season || a.video.episode - b.video.episode);
        const id = crypto.createHash('sha256').update(`series:${episodes[0].name.toLocaleLowerCase('fr')}`).digest('hex');
        const videos = episodes.map((entry) => ({ ...entry.video, released: undefined }));
        return { id, type: 'series', name: episodes[0].name, completed: true, videos, meta: toMeta(episodes[0], { id, videos }) };
      });
      const all = [...movies, ...series];
      const type = req.query.type;
      const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 100).toLocaleLowerCase('fr') : '';
      const filtered = all.filter((item) => (!type || item.type === type) && (!search || item.name.toLocaleLowerCase('fr').includes(search)));
      const downloads = (store?.listTasks() || []).filter((task) => !['complete', 'removed', 'error'].includes(task.status)).map((task) => ({
        id: task.gid,
        type: task.files.some((file) => SERIES_PATTERN.test(path.basename(file.path || ''))) ? 'series' : 'movie',
        name: task.name,
        status: task.status,
        progress: task.total_bytes ? Math.round(task.completed_bytes / task.total_bytes * 10000) / 100 : 0,
        totalBytes: task.total_bytes,
        completedBytes: task.completed_bytes,
        downloadSpeedBytesPerSecond: task.download_speed,
        etaSeconds: task.download_speed > 0 && task.total_bytes >= task.completed_bytes
          ? Math.ceil((task.total_bytes - task.completed_bytes) / task.download_speed) : null,
      }));
      if (req.path.endsWith('/downloads')) return res.json({ items: downloads });
      res.json({ items: filtered.map(({ _path, _gid, _index, ...item }) => item) });
    } catch (error) { next(error); }
  }

  app.get('/api/v1/addon/health', (_req, res) => res.json({ status: 'ok', service: 'yatte-media-server-addon-api', version: 1 }));
  app.get('/api/v1/addon/library', list);
  app.get('/api/v1/addon/downloads', list);
  app.get('/api/v1/addon/downloads/:gid', async (req, res, next) => {
    try {
      if (!/^[a-f\d]{16}$/i.test(req.params.gid)) {
        return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Identifiant aria2 invalide' } });
      }
      await refreshTaskState();
      const task = (store?.listTasks() || []).find((item) => item.gid === req.params.gid);
      if (!task || ['complete', 'removed', 'error'].includes(task.status)) {
        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Téléchargement actif introuvable' } });
      }
      const totalBytes = Number(task.total_bytes || 0);
      const completedBytes = Number(task.completed_bytes || 0);
      res.json({ item: {
        id: task.gid,
        type: task.files.some((file) => SERIES_PATTERN.test(path.basename(file.path || ''))) ? 'series' : 'movie',
        name: task.name,
        status: task.status,
        progress: totalBytes ? Math.round(completedBytes / totalBytes * 10000) / 100 : 0,
        totalBytes,
        completedBytes,
        downloadSpeedBytesPerSecond: Number(task.download_speed || 0),
        etaSeconds: Number(task.download_speed || 0) > 0 && totalBytes >= completedBytes
          ? Math.ceil((totalBytes - completedBytes) / Number(task.download_speed)) : null,
      } });
    } catch (error) { next(error); }
  });
  app.get('/api/v1/addon/library/:fileId', async (req, res, next) => {
    try {
      const entries = await completedVideoEntries(store, downloadDir, streamBaseUrl || `${req.protocol}://${req.get('host')}`, streamSecret);
      const item = entries.find((entry) => entry.id === req.params.fileId);
      if (item) {
        const { _path, _gid, _index, ...publicItem } = item;
        return res.json({ item: publicItem, meta: toMeta(publicItem) });
      }
      const groups = new Map();
      for (const episode of entries.filter((entry) => entry.type === 'series')) {
        const key = episode.name.toLocaleLowerCase('fr');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(episode);
      }
      const episodes = [...groups.values()].find((group) => crypto.createHash('sha256').update(`series:${group[0].name.toLocaleLowerCase('fr')}`).digest('hex') === req.params.fileId);
      if (!episodes) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Élément absent de la bibliothèque' } });
      const videos = episodes.map((entry) => ({ ...entry.video, released: undefined }));
      return res.json({ meta: toMeta(episodes[0], { id: req.params.fileId, videos }) });
    } catch (error) { next(error); }
  });

  app.route('/api/v1/addon/streams/:fileId').get((req, res, next) => sendVideo(req, res, next, store, downloadDir)).head((req, res, next) => sendVideo(req, res, next, store, downloadDir));
  app.route('/api/v1/addon/public-domain/:identifier').get(handlePublicDomainStream).head(handlePublicDomainStream);

  async function handlePublicDomainStream(req, res, next) {
    try {
      const { identifier } = req.params;
      const requestedFile = req.query.file;
      const key = `${identifier}\0${requestedFile}`;
      let pending = publicDomainDownloads.get(key);
      if (!pending) {
        if (publicDomainDownloads.size >= 2) throw new Error('Deux téléchargements domaine public sont déjà en cours. Réessayez plus tard.');
        pending = startPublicDomainDownload(identifier, requestedFile);
        publicDomainDownloads.set(key, pending);
        pending.finally(() => publicDomainDownloads.delete(key)).catch(() => {});
      }
      const video = await pending;
      if (res.destroyed) return;
      req.params.fileId = video.id;
      await sendVideo(req, res, next, store, downloadDir);
    } catch (error) { next(error); }
  }

  async function startPublicDomainDownload(identifier, requestedFile) {
    if (!aria2 || !/^[\w-]{5,80}$/.test(identifier || '') || typeof requestedFile !== 'string') {
      throw new Error('Source Internet Archive invalide.');
    }
    const item = await archiveJson(identifier);
    const metadata = item?.metadata;
    if (metadata?.identifier !== identifier || metadata?.mediatype !== 'movies'
      || !PUBLIC_DOMAIN_LICENSES.has(String(metadata.licenseurl || '').toLowerCase())) {
      throw new Error('Cette œuvre n’est pas déclarée domaine public dans les métadonnées Internet Archive.');
    }
    const files = Array.isArray(item.files) ? item.files : [];
    const selectedVideo = files.find((file) => file.name === requestedFile
      && ARCHIVE_VIDEO_EXTENSIONS.has(path.extname(file.name).toLowerCase()));
    const torrent = files.find((file) => typeof file.name === 'string' && file.name.toLowerCase().endsWith('.torrent'));
    if (!selectedVideo || !torrent) throw new Error('Torrent ou fichier vidéo absent de cet élément Internet Archive.');
    const wantedName = path.basename(requestedFile);
    const existing = (await completedVideoEntries(store, downloadDir, streamBaseUrl || 'http://127.0.0.1', streamSecret))
      .find((entry) => entry.filename === wantedName
        && path.relative(path.resolve(downloadDir), entry._path).split(path.sep)[0] === identifier);
    if (existing) return existing;
    const archiveDir = path.resolve(downloadDir, identifier);
    await refreshTaskState();
    const existingTask = findActiveArchiveTask(store?.listTasks(), identifier, downloadDir);
    let gid = existingTask?.gid;
    if (!gid) {
      const base64Torrent = await archiveTorrent(identifier, torrent.name);
      await assertStorageAvailable(downloadDir, store, storageLimits, Number(selectedVideo.size || 0));
      await fs.mkdir(archiveDir, { recursive: true });
      gid = await aria2.addTorrent(base64Torrent, { dir: archiveDir });
    }
    let task = await aria2.call('aria2.tellStatus', [gid, TASK_KEYS]);
    store?.saveTask(task, 'torrent');
    if (Number(task.totalLength || 0) > 0) {
      try { await assertStorageAvailable(downloadDir, store, storageLimits, Number(task.totalLength), gid); }
      catch (error) { await aria2.pause(gid).catch(() => {}); throw error; }
    }
    const startedAt = Date.now();
    while (task.status !== 'complete') {
      if (task.status === 'error' || task.status === 'removed') throw new Error(task.errorMessage || 'Téléchargement Internet Archive interrompu.');
      if (Date.now() - startedAt > 12 * 60 * 60 * 1000) throw new Error('Le téléchargement dépasse le délai maximal de 12 heures.');
      await sleep(1500);
      task = await aria2.call('aria2.tellStatus', [gid, TASK_KEYS]);
      store?.saveTask(task, 'torrent');
    }
    const entries = await completedVideoEntries(store, downloadDir, streamBaseUrl || 'http://127.0.0.1', streamSecret);
    const filename = path.basename(requestedFile);
    const video = entries.find((entry) => entry.filename === filename
      && path.relative(path.resolve(downloadDir), entry._path).split(path.sep)[0] === identifier);
    if (!video) throw new Error('Le téléchargement est terminé, mais le fichier vidéo n’a pas été reconnu.');
    return video;
  }
}

async function sendVideo(req, res, next, store, downloadDir) {
  try {
    const entry = await findCompletedVideoEntry(store, downloadDir, req.params.fileId);
    if (!entry) return res.status(404).end();
    const size = (await fs.stat(entry._path)).size;
    res.setHeader('cache-control', 'private, no-store');
    const range = req.headers.range;
    res.setHeader('accept-ranges', 'bytes');
    res.setHeader('content-type', mimeType(entry._path));
    if (!range) {
      res.status(200).setHeader('content-length', size);
      if (req.method === 'HEAD') return res.end();
      return createReadStream(entry._path).on('error', next).pipe(res);
    }
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (!match[1] && !match[2])) {
      res.setHeader('content-range', `bytes */${size}`);
      return res.status(416).end();
    }
    let start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    let end = match[2] && match[1] ? Number(match[2]) : size - 1;
    if (start >= size || end < start) {
      res.setHeader('content-range', `bytes */${size}`);
      return res.status(416).end();
    }
    end = Math.min(end, size - 1);
    res.status(206).set({ 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}` });
    if (req.method === 'HEAD') return res.end();
    return createReadStream(entry._path, { start, end }).on('error', next).pipe(res);
  } catch (error) { next(error); }
}

async function findCompletedVideoEntry(store, downloadDir, targetId) {
  for (const task of store?.listTasks() || []) {
    if (task.status !== 'complete') continue;
    for (const file of task.files) {
      const length = Number(file.length || 0);
      const completed = Number(file.completedLength || 0);
      if (!file.path || length < 1 || completed < length || !VIDEO_EXTENSIONS.has(path.extname(file.path).toLowerCase())) continue;
      const fullPath = safeFilePath(file, downloadDir);
      if (!fullPath || fileId(task.gid, path.relative(path.resolve(downloadDir), fullPath)) !== targetId) continue;
      try {
        const realPath = await fs.realpath(fullPath);
        const relative = path.relative(path.resolve(downloadDir), realPath);
        if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) return null;
        const stat = await fs.stat(realPath);
        if (!stat.isFile() || stat.size < length) return null;
        return { _path: realPath, length };
      } catch { return null; }
    }
  }
  return null;
}

function mimeType(filename) {
  return ({ '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.ogv': 'video/ogg', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t' })[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}
