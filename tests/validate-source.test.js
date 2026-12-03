import test from 'node:test';
import assert from 'node:assert/strict';
import { validateMagnet, validateTorrentBase64 } from '../torrent-engine/validate-source.js';

test('accepts a magnet URI with a valid 40-character infohash', () => {
  const magnet = `magnet:?xt=urn:btih:${'a'.repeat(40)}&dn=legal-test`;
  assert.equal(validateMagnet(magnet), magnet);
});

test('rejects non-magnet and magnet without a valid infohash', () => {
  assert.throws(() => validateMagnet('https://example.test/file.torrent'), { code: 'INVALID_SOURCE' });
  assert.throws(() => validateMagnet('magnet:?xt=urn:btih:bad'), { code: 'INVALID_SOURCE' });
});

test('accepts a small base64 torrent payload and rejects malformed data', () => {
  assert.equal(validateTorrentBase64(Buffer.from('d4:infodee').toString('base64')), Buffer.from('d4:infodee').toString('base64'));
  assert.throws(() => validateTorrentBase64('not-base64!'), { code: 'INVALID_SOURCE' });
});
