import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../backend/app.js';
import { findActiveArchiveTask } from '../backend/yatte-addon-api.js';
import { DownloadStore } from '../database/index.js';

const token = 'test-api-token';
const addonToken = 'test-addon-token';
const validMagnet = `magnet:?xt=urn:btih:${'b'.repeat(40)}`;

function fakeAria2() {
  const calls = [];
  const task = { gid: '0123456789abcdef', status: 'active', totalLength: '1000', completedLength: '250', downloadSpeed: '125', uploadSpeed: '0', files: [], dir: '/safe/downloads' };
  return {
    calls,
    task,
    lists: async () => [task],
    call: async (method, params = []) => {
      calls.push([method, params]);
      if (method === 'aria2.getVersion') return { version: '1.37.0', enabledFeatures: ['BitTorrent'] };
      if (method === 'aria2.tellActive') return [task];
      if (method === 'aria2.tellWaiting' || method === 'aria2.tellStopped') return [];
      if (method === 'aria2.tellStatus') return task;
      if (method === 'aria2.addUri' || method === 'aria2.addTorrent') return task.gid;
      return 'OK';
    },
    addMagnet: async (...args) => { calls.push(['aria2.addUri', args]); return task.gid; },
    addTorrent: async (...args) => { calls.push(['aria2.addTorrent', args]); return task.gid; },
    pause: async (gid) => { calls.push(['aria2.pause', [gid]]); },
    resume: async (gid) => { calls.push(['aria2.unpause', [gid]]); },
    remove: async (gid) => { calls.push(['aria2.remove', [gid]]); },
    removeResult: async (gid) => { calls.push(['aria2.removeDownloadResult', [gid]]); },
  };
}

async function withApi(run, limits = { maxStorageBytes: 100 * 1024 ** 3, minFreeBytes: 0 }) {
  const aria2 = fakeAria2();
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yatte-api-'));
  const downloadDir = path.join(root, 'downloads');
  await fs.mkdir(downloadDir);
  const store = new DownloadStore(path.join(root, 'state', 'yatte.sqlite'));
  const server = await new Promise((resolve) => {
    const listening = createApp({ aria2, apiToken: token, addonToken, downloadDir, store, storageLimits: limits }).listen(0, '127.0.0.1', () => resolve(listening));
  });
  try { await run(`http://127.0.0.1:${server.address().port}`, aria2, store); }
  finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}

const auth = { authorization: `Bearer ${token}` };
const addonAuth = { authorization: `Bearer ${addonToken}` };

test('requires API bearer token', async () => withApi(async (base) => {
  const response = await fetch(`${base}/api/status`);
  assert.equal(response.status, 401);
}));

test('reports status and calculated task progress', async () => withApi(async (base) => {
  const status = await fetch(`${base}/api/status`, { headers: auth });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).aria2.version, '1.37.0');
  const list = await fetch(`${base}/api/downloads`, { headers: auth });
  const body = await list.json();
  assert.equal(body.downloads[0].progress, 25);
  assert.equal(body.downloads[0].etaSeconds, 6);
  const storage = await fetch(`${base}/api/storage`, { headers: auth });
  assert.equal(storage.status, 200);
  assert.ok((await storage.json()).storage.availableBytes > 0);
}));

test('addon can read an active torrent detail and its progress with the read-only token', async () => withApi(async (base, aria2) => {
  aria2.task.bittorrent = { info: { name: 'Film public' } };
  const response = await fetch(`${base}/api/v1/addon/downloads/${aria2.task.gid}`, { headers: addonAuth });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    item: { id: aria2.task.gid, type: 'movie', name: 'Film public', status: 'active', progress: 25, totalBytes: 1000, completedBytes: 250, downloadSpeedBytesPerSecond: 125, etaSeconds: 6 },
  });
  const invalid = await fetch(`${base}/api/v1/addon/downloads/not-a-gid`, { headers: addonAuth });
  assert.equal(invalid.status, 400);
}));

test('reuses an active download in the dedicated Internet Archive folder', () => {
  const root = path.resolve('downloads');
  const active = { gid: '0123456789abcdef', status: 'active', directory: path.join(root, 'archive-item') };
  assert.equal(findActiveArchiveTask([active], 'archive-item', root), active);
  assert.equal(findActiveArchiveTask([{ ...active, status: 'complete' }], 'archive-item', root), null);
  assert.equal(findActiveArchiveTask([active], '../outside', root), null);
});

test('validates magnet on add and routes pause/resume/delete to aria2', async () => withApi(async (base, aria2) => {
  const unconfirmed = await fetch(`${base}/api/downloads`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ magnet: validMagnet }) });
  assert.equal(unconfirmed.status, 400);
  const invalid = await fetch(`${base}/api/downloads`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ authorized: true, magnet: 'magnet:?dn=nohash' }) });
  assert.equal(invalid.status, 400);
  const created = await fetch(`${base}/api/downloads`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ authorized: true, magnet: validMagnet }) });
  assert.equal(created.status, 201);
  assert.equal((await created.json()).download.id, '0123456789abcdef');
  for (const [path, method] of [['pause', 'POST'], ['resume', 'POST'], ['', 'DELETE']]) {
    const response = await fetch(`${base}/api/downloads/0123456789abcdef/${path}`, { method, headers: auth });
    assert.equal(response.status, method === 'DELETE' ? 204 : 200);
  }
  assert.ok(aria2.calls.some(([method]) => method === 'aria2.pause'));
  assert.ok(aria2.calls.some(([method]) => method === 'aria2.unpause'));
  assert.ok(aria2.calls.some(([method]) => method === 'aria2.removeDownloadResult'));
}));

test('deletes terminal aria2 errors without calling remove on a stopped task', async () => withApi(async (base, aria2, store) => {
  aria2.task.status = 'error';
  store.saveTask(aria2.task);
  const response = await fetch(`${base}/api/downloads/${aria2.task.gid}`, { method: 'DELETE', headers: auth });
  assert.equal(response.status, 204);
  assert.equal(aria2.calls.some(([method]) => method === 'aria2.remove'), false);
  assert.ok(aria2.calls.some(([method]) => method === 'aria2.removeDownloadResult'));
  assert.equal(store.getTask(aria2.task.gid), null);
}));

test('rejects malformed download IDs before calling aria2', async () => withApi(async (base, aria2) => {
  const response = await fetch(`${base}/api/downloads/not-a-gid`, { headers: auth });
  assert.equal(response.status, 400);
  assert.equal(aria2.calls.length, 0);
}));

test('requires exactly one torrent source and returns JSON errors for malformed bodies', async () => withApi(async (base, aria2) => {
  const bothSources = await fetch(`${base}/api/downloads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ authorized: true, magnet: validMagnet, torrentBase64: 'ZDQ6aW5mb2RlZQ==' }),
  });
  assert.equal(bothSources.status, 400);
  assert.equal((await bothSources.json()).error.code, 'INVALID_SOURCE');

  const malformedJson = await fetch(`${base}/api/downloads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: '{',
  });
  assert.equal(malformedJson.status, 400);
  assert.deepEqual((await malformedJson.json()).error.code, 'INVALID_JSON');
  assert.equal(aria2.calls.length, 0);
}));

test('pauses and rejects a torrent that exceeds the configured storage limit', async () => withApi(async (base, aria2, store) => {
  const response = await fetch(`${base}/api/downloads`, {
    method: 'POST',
    headers: { ...auth, 'content-type': 'application/json' },
    body: JSON.stringify({ authorized: true, magnet: validMagnet }),
  });
  assert.equal(response.status, 507);
  assert.equal((await response.json()).error.code, 'STORAGE_LIMIT');
  assert.ok(aria2.calls.some(([method]) => method === 'aria2.pause'));
  assert.equal(store.getTask('0123456789abcdef').status, 'paused');
} , { maxStorageBytes: 1, minFreeBytes: 0 }));
