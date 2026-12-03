import crypto from 'node:crypto';
import express from 'express';
import { Aria2Error } from '../torrent-engine/aria2-client.js';
import { validateMagnet, validateTorrentBase64 } from '../torrent-engine/validate-source.js';
import { assertStorageAvailable, inspectStorage } from './storage.js';
import { registerYatteAddonApi, verifyPublicDomainSignature, verifyStreamSignature } from './yatte-addon-api.js';

const TASK_KEYS = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'uploadSpeed', 'errorCode', 'errorMessage', 'dir', 'files', 'bittorrent'];

function taskView(task) {
  const total = Number(task.totalLength || 0);
  const completed = Number(task.completedLength || 0);
  const speed = Number(task.downloadSpeed || 0);
  return {
    id: task.gid,
    status: task.status,
    name: task.bittorrent?.info?.name || task.files?.[0]?.path?.split(/[\\/]/).at(-1) || 'Torrent sans nom',
    totalBytes: total,
    completedBytes: completed,
    progress: total > 0 ? Math.min(100, Math.round(completed / total * 10000) / 100) : 0,
    downloadSpeedBytesPerSecond: speed,
    uploadSpeedBytesPerSecond: Number(task.uploadSpeed || 0),
    etaSeconds: speed > 0 && total >= completed ? Math.ceil((total - completed) / speed) : null,
    error: task.errorCode && task.errorCode !== '0' ? { code: task.errorCode, message: task.errorMessage } : null,
    directory: task.dir,
    files: (task.files || []).map((file) => ({
      path: file.path,
      lengthBytes: Number(file.length || 0),
      completedBytes: Number(file.completedLength || 0),
      selected: file.selected === 'true',
    })),
  };
}

function authorized(req, token) {
  const header = req.get('authorization') || '';
  const given = /^Bearer\s+(.+)$/i.exec(header)?.[1] || '';
  const left = Buffer.from(given);
  const right = Buffer.from(token);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function createApp({ aria2, apiToken, downloadDir, store = null, storageLimits = { maxStorageBytes: Number.MAX_SAFE_INTEGER, minFreeBytes: 0 }, addonToken = '', streamSecret = '', streamBaseUrl = '' }) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    const signedStream = /^\/api\/v1\/addon\/streams\/([a-f\d]{64})$/.exec(req.path);
    if (signedStream && ['GET', 'HEAD'].includes(req.method)) {
      const valid = verifyStreamSignature(signedStream[1], req.query.expires, req.query.signature, streamSecret);
      if (!valid) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Lien de lecture expiré ou invalide' } });
      res.set('cache-control', 'private, no-store');
      req.yatteSignedStream = true;
      return next();
    }
    const publicDomainStream = /^\/api\/v1\/addon\/public-domain\/([\w-]{5,80})$/.exec(req.path);
    if (publicDomainStream && ['GET', 'HEAD'].includes(req.method)) {
      const valid = verifyPublicDomainSignature(publicDomainStream[1], req.query.file, req.query.expires, req.query.signature, addonToken);
      if (!valid) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Lien de téléchargement domaine public invalide ou expiré' } });
      res.set('cache-control', 'private, no-store');
      req.yatteSignedPublicDomainStream = true;
      return next();
    }
    const token = req.path.startsWith('/api/v1/addon/') ? addonToken : apiToken;
    if (!authorized(req, token)) return res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Jeton Bearer requis' } });
    res.set('cache-control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '3mb', strict: true }));

  app.param('id', (req, res, next, id) => {
    if (!/^[a-f\d]{16}$/i.test(id)) return res.status(400).json({ error: { code: 'INVALID_ID', message: 'Identifiant aria2 invalide' } });
    next();
  });

  app.get('/api/status', async (_req, res, next) => {
    try {
      const version = await aria2.call('aria2.getVersion');
      res.json({ status: 'ok', backend: 'yatte-media-server', aria2: { connected: true, version: version.version, enabledFeatures: version.enabledFeatures } });
    } catch (error) { next(error); }
  });

  app.get('/api/downloads', async (_req, res, next) => {
    try {
      const tasks = await aria2.lists();
      for (const task of tasks) store?.saveTask(task);
      res.json({ downloads: tasks.map(taskView) });
    } catch (error) { next(error); }
  });

  app.get('/api/storage', async (_req, res, next) => {
    try { res.json({ storage: await inspectStorage(downloadDir, store, storageLimits) }); }
    catch (error) { next(error); }
  });

  app.post('/api/downloads', async (req, res, next) => {
    try {
      if (req.body?.authorized !== true) {
        throw new Aria2Error('Confirmer explicitement que vous êtes autorisé à télécharger cette source avec authorized: true', 'INVALID_SOURCE');
      }
      const hasMagnet = typeof req.body?.magnet === 'string';
      const hasTorrent = typeof req.body?.torrentBase64 === 'string';
      if (hasMagnet === hasTorrent) {
        throw new Aria2Error('Fournir exactement un champ magnet ou torrentBase64', 'INVALID_SOURCE');
      }
      await assertStorageAvailable(downloadDir, store, storageLimits);
      let gid;
      let sourceType;
      if (hasMagnet) {
        sourceType = 'magnet';
        gid = await aria2.addMagnet(validateMagnet(req.body.magnet), { dir: downloadDir });
      } else {
        sourceType = 'torrent';
        gid = await aria2.addTorrent(validateTorrentBase64(req.body.torrentBase64), { dir: downloadDir });
      }
      const task = await aria2.call('aria2.tellStatus', [gid, TASK_KEYS]);
      if (Number(task.totalLength || 0) > 0) {
        try { await assertStorageAvailable(downloadDir, store, storageLimits, Number(task.totalLength)); }
        catch (error) {
          await aria2.pause(gid).catch(() => {});
          const paused = { ...task, status: 'paused' };
          store?.saveTask(paused, sourceType);
          throw error;
        }
      }
      store?.saveTask(task, sourceType);
      res.status(201).json({ download: taskView(task) });
    } catch (error) { next(error); }
  });

  app.get('/api/downloads/:id', async (req, res, next) => {
    try {
      const task = await aria2.call('aria2.tellStatus', [req.params.id, TASK_KEYS]);
      store?.saveTask(task);
      res.json({ download: taskView(task) });
    } catch (error) { next(error); }
  });

  app.post('/api/downloads/:id/pause', async (req, res, next) => {
    try {
      await aria2.pause(req.params.id);
      const task = await aria2.call('aria2.tellStatus', [req.params.id, TASK_KEYS]);
      store?.saveTask(task);
      res.json({ id: req.params.id, status: task.status });
    }
    catch (error) { next(error); }
  });

  app.post('/api/downloads/:id/resume', async (req, res, next) => {
    try {
      const prior = store?.getTask(req.params.id);
      const remaining = Math.max(0, Number(prior?.total_bytes || 0) - Number(prior?.completed_bytes || 0));
      await assertStorageAvailable(downloadDir, store, storageLimits, remaining, req.params.id);
      await aria2.resume(req.params.id);
      const task = await aria2.call('aria2.tellStatus', [req.params.id, TASK_KEYS]);
      store?.saveTask(task, prior?.source_type || 'magnet');
      res.json({ id: req.params.id, status: task.status });
    }
    catch (error) { next(error); }
  });

  app.delete('/api/downloads/:id', async (req, res, next) => {
    try {
      const prior = store?.getTask(req.params.id);
      if (!prior || ['active', 'waiting', 'paused'].includes(prior.status)) {
        try { await aria2.remove(req.params.id); }
        catch (error) {
          if (!/not found|not active|already removed/i.test(error.message)) throw error;
        }
      }
      await aria2.removeResult(req.params.id).catch((error) => {
        if (!/not found|not active|already removed/i.test(error.message)) throw error;
      });
      store?.removeTask(req.params.id);
      res.status(204).end();
    } catch (error) { next(error); }
  });

  registerYatteAddonApi(app, { aria2, store, downloadDir, storageLimits, addonToken, streamSecret, streamBaseUrl });

  app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route introuvable' } }));
  app.use((error, _req, res, _next) => {
    const status = error.code === 'INVALID_SOURCE' || error.type === 'entity.parse.failed' ? 400
      : error.code === 'INSUFFICIENT_STORAGE' || error.code === 'STORAGE_LIMIT' ? 507
      : error.type === 'entity.too.large' ? 413
      : error.code === 'ARIA2_TIMEOUT' || error.code === 'ARIA2_UNAVAILABLE' ? 503
          : 500;
    const code = error.code || (error.type === 'entity.parse.failed' ? 'INVALID_JSON' : error.type === 'entity.too.large' ? 'BODY_TOO_LARGE' : 'INTERNAL');
    const message = status === 500 ? 'Erreur interne'
      : error.type === 'entity.parse.failed' ? 'Corps JSON invalide'
        : error.type === 'entity.too.large' ? 'Corps de requête trop volumineux'
          : error.message;
    console.error(JSON.stringify({ level: 'error', code, message }));
    res.status(status).json({ error: { code, message } });
  });
  return app;
}
