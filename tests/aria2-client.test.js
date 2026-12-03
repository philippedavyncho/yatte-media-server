import test from 'node:test';
import assert from 'node:assert/strict';
import { Aria2Client } from '../torrent-engine/aria2-client.js';

test('keeps JSON-RPC error details when aria2 responds with HTTP 400', async () => {
  const client = new Aria2Client({
    url: 'http://127.0.0.1:16800/jsonrpc',
    secret: 'test-secret',
    fetchImpl: async () => new Response(JSON.stringify({
      jsonrpc: '2.0', id: 'yatte-1', error: { code: 1, message: 'Download already stopped' },
    }), { status: 400, headers: { 'content-type': 'application/json' } }),
  });
  await assert.rejects(client.call('aria2.remove'), (error) => error.message === 'Download already stopped' && error.code === '1');
});
