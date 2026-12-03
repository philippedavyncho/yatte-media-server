import { Aria2Error } from './aria2-client.js';

const MAX_TORRENT_BYTES = 2 * 1024 * 1024;
const BTIH_HEX = /^[a-f\d]{40}$/i;
const BTIH_BASE32 = /^[a-z2-7]{32}$/i;

export function validateMagnet(value) {
  if (typeof value !== 'string' || value.length > 8192) {
    throw new Aria2Error('Le magnet doit être une chaîne de 1 à 8192 caractères', 'INVALID_SOURCE');
  }
  let url;
  try { url = new URL(value); } catch { throw new Aria2Error('URI magnet invalide', 'INVALID_SOURCE'); }
  if (url.protocol !== 'magnet:' || url.hostname || url.pathname) {
    throw new Aria2Error('Seuls les liens magnet sont acceptés', 'INVALID_SOURCE');
  }
  const xts = url.searchParams.getAll('xt');
  const valid = xts.some((xt) => {
    const match = /^urn:btih:(.+)$/i.exec(xt);
    return match && (BTIH_HEX.test(match[1]) || BTIH_BASE32.test(match[1]));
  });
  if (!valid) throw new Aria2Error('Le magnet doit inclure un infohash BitTorrent valide (xt=urn:btih)', 'INVALID_SOURCE');
  return url.href;
}

export function validateTorrentBase64(value) {
  if (typeof value !== 'string' || value.length < 8 || value.length > Math.ceil(MAX_TORRENT_BYTES * 4 / 3) + 8) {
    throw new Aria2Error('Le torrent encodé dépasse la limite de 2 Mio ou est vide', 'INVALID_SOURCE');
  }
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Aria2Error('torrentBase64 doit être du Base64 valide', 'INVALID_SOURCE');
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_TORRENT_BYTES || bytes.toString('base64') !== value) {
    throw new Aria2Error('Le fichier torrent doit peser au maximum 2 Mio', 'INVALID_SOURCE');
  }
  return value;
}
