import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.mkv', '.webm', '.mov', '.avi', '.ts', '.m2ts']);
const SERIES_PATTERN = /^(.*?)[ ._-]+(?:s(\d{1,2})e(\d{1,3})|(\d{1,2})x(\d{1,3}))(.*)$/i;

function safeFilePath(file, downloadDir) {
  const full = path.resolve(file.path);
  const relative = path.relative(path.resolve(downloadDir), full);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === '..' || path.isAbsolute(relative)) return null;
  return full;
}

function fileId(gid, filePath) {
  return crypto.createHash('sha256').update(`${gid}\0${filePath}`).digest('hex');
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
        const stat = await fs.stat(realPath);
        if (!stat.isFile() || stat.size < length) continue;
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

export function registerYatteAddonApi(app, { aria2, store, downloadDir, addonToken, streamSecret, streamBaseUrl }) {
  if (!addonToken) return;
  let lastTaskSync = 0;
  let taskSyncInFlight;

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
      }));
      if (req.path.endsWith('/downloads')) return res.json({ items: downloads });
      res.json({ items: filtered.map(({ _path, _gid, _index, ...item }) => item) });
    } catch (error) { next(error); }
  }

  app.get('/api/v1/addon/health', (_req, res) => res.json({ status: 'ok', service: 'yatte-media-server-addon-api', version: 1 }));
  app.get('/api/v1/addon/library', list);
  app.get('/api/v1/addon/downloads', list);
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
  return ({ '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska', '.webm': 'video/webm', '.mov': 'video/quicktime', '.avi': 'video/x-msvideo', '.ts': 'video/mp2t', '.m2ts': 'video/mp2t' })[path.extname(filename).toLowerCase()] || 'application/octet-stream';
}
