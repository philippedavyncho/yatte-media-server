import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DownloadStore } from '../database/index.js';

test('applies migrations and preserves download records after reopening SQLite', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'yatte-db-'));
  const filename = path.join(root, 'state', 'yatte.sqlite');
  const task = {
    gid: '0123456789abcdef', status: 'active', totalLength: '4096', completedLength: '512', downloadSpeed: '128',
    files: [{ path: '/media/example.mp4', length: '4096', completedLength: '512', selected: 'true' }], dir: '/media',
    bittorrent: { info: { name: 'example.mp4' } },
  };
  try {
    const first = new DownloadStore(filename);
    first.saveTask(task, 'torrent');
    assert.equal(first.getReservedBytes(), 4096);
    first.close();

    const reopened = new DownloadStore(filename);
    const saved = reopened.getTask(task.gid);
    assert.equal(saved.name, 'example.mp4');
    assert.equal(saved.source_type, 'torrent');
    assert.equal(saved.completed_bytes, 512);
    assert.equal(saved.files[0].path, '/media/example.mp4');
    assert.equal(reopened.getReservedBytes(), 4096);
    reopened.close();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
