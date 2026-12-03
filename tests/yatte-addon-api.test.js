import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../backend/app.js';
import { DownloadStore } from '../database/index.js';
import { completedVideoEntries } from '../backend/yatte-addon-api.js';

const adminToken = 'admin-token';
const addonToken = 'read-only-token';
const streamSecret = 'a-long-test-secret-used-to-sign-local-streams';

test('read-only Yatte addon API hides incomplete files and serves signed byte ranges', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yatte-addon-api-'));
  const downloadDir = path.join(root, 'downloads');
  await fs.mkdir(downloadDir);
  const videoPath = path.join(downloadDir, 'Authorized Sample.mp4');
  await fs.writeFile(videoPath, Buffer.from('Yatte sample video bytes'));
  const store = new DownloadStore(path.join(root, 'state', 'yatte.sqlite'));
  const videoSize = (await fs.stat(videoPath)).size;
  store.saveTask({
    gid: '0123456789abcdef', status: 'complete', totalLength: String(videoSize), completedLength: String(videoSize), downloadSpeed: '0', dir: downloadDir,
    files: [{ path: videoPath, length: String(videoSize), completedLength: String(videoSize), selected: 'true' }],
    bittorrent: { info: { name: 'Authorized Sample.mp4' } },
  }, 'torrent');
  store.saveTask({
    gid: '1123456789abcdef', status: 'active', totalLength: '200', completedLength: '4', downloadSpeed: '10', dir: downloadDir,
    files: [{ path: path.join(downloadDir, 'incomplete.mp4'), length: '200', completedLength: '4', selected: 'true' }],
    bittorrent: { info: { name: 'incomplete.mp4' } },
  }, 'magnet');
  const outsidePath = path.join(root, 'outside.mp4');
  await fs.writeFile(outsidePath, Buffer.from('outside storage'));
  store.saveTask({
    gid: '2123456789abcdef', status: 'complete', totalLength: '16', completedLength: '16', downloadSpeed: '0', dir: root,
    files: [{ path: outsidePath, length: '16', completedLength: '16', selected: 'true' }],
    bittorrent: { info: { name: 'outside.mp4' } },
  }, 'torrent');
  const candidates = await completedVideoEntries(store, downloadDir, 'http://localhost', streamSecret);
  assert.equal(candidates.length, 1, JSON.stringify(candidates));
  const aria2 = { lists: async () => [] };
  const app = createApp({ aria2, apiToken: adminToken, addonToken, streamSecret, downloadDir, streamBaseUrl: '', store });
  const server = await new Promise((resolve) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const adminCannotUseAddonScope = await fetch(`${base}/api/v1/addon/health`, { headers: { authorization: `Bearer ${adminToken}` } });
    assert.equal(adminCannotUseAddonScope.status, 401);
    const addonCannotUseAdminScope = await fetch(`${base}/api/downloads`, { headers: { authorization: `Bearer ${addonToken}` } });
    assert.equal(addonCannotUseAdminScope.status, 401);
    const health = await fetch(`${base}/api/v1/addon/health`, { headers: { authorization: `Bearer ${addonToken}` } });
    assert.equal(health.status, 200);
    const library = await fetch(`${base}/api/v1/addon/library`, { headers: { authorization: `Bearer ${addonToken}` } });
    const { items } = await library.json();
    assert.equal(items.length, 1, JSON.stringify({ items, tasks: store.listTasks() }));
    assert.equal(items[0].completed, true);
    assert.equal(items[0].name, 'Authorized Sample');

    const file = await fetch(items[0].streamUrl, { headers: { range: 'bytes=0-5' } });
    assert.equal(file.status, 206);
    assert.equal(file.headers.get('content-range'), `bytes 0-5/${videoSize}`);
    assert.equal(file.headers.get('content-type'), 'video/mp4');
    assert.equal(await file.text(), 'Yatte ');
    const head = await fetch(items[0].streamUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(videoSize));

    const invalidSignature = new URL(items[0].streamUrl);
    invalidSignature.searchParams.set('signature', 'bad');
    const rejected = await fetch(invalidSignature);
    assert.equal(rejected.status, 401);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    store.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
