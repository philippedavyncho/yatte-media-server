import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = process.env.HOME || os.homedir();
const isTermux = Boolean(process.env.PREFIX?.includes('com.termux'));

export const config = Object.freeze({
  host: process.env.YATTE_HOST || '127.0.0.1',
  port: Number.parseInt(process.env.YATTE_PORT || '8787', 10),
  apiToken: process.env.YATTE_API_TOKEN || '',
  addonToken: process.env.YATTE_ADDON_TOKEN || '',
  addonStreamSecret: process.env.YATTE_STREAM_SECRET || '',
  addonStreamBaseUrl: process.env.YATTE_STREAM_BASE_URL || '',
  aria2Path: process.env.ARIA2_PATH || 'aria2c',
  aria2RpcPort: Number.parseInt(process.env.ARIA2_RPC_PORT || '16800', 10),
  aria2Secret: process.env.ARIA2_RPC_SECRET || '',
  maxConcurrent: Number.parseInt(process.env.MAX_CONCURRENT_DOWNLOADS || '2', 10),
  maxStorageBytes: Number.parseInt(process.env.YATTE_MAX_STORAGE_BYTES || String(100 * 1024 ** 3), 10),
  minFreeBytes: Number.parseInt(process.env.YATTE_MIN_FREE_BYTES || String(2 * 1024 ** 3), 10),
  downloadDir: path.resolve(process.env.YATTE_DOWNLOAD_DIR || (isTermux
    ? path.join(home, 'storage', 'downloads', 'Yatte Media Server')
    : path.join(projectRoot, 'data', 'downloads'))),
  stateDir: path.resolve(process.env.YATTE_STATE_DIR || path.join(projectRoot, 'data', 'aria2')),
  rpcUrl: `http://127.0.0.1:${process.env.ARIA2_RPC_PORT || '16800'}/jsonrpc`,
});

export function validateConfig() {
  for (const [name, value] of Object.entries({
    YATTE_PORT: config.port,
    ARIA2_RPC_PORT: config.aria2RpcPort,
    MAX_CONCURRENT_DOWNLOADS: config.maxConcurrent,
  })) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) {
      throw new Error(`${name} doit être un entier entre 1 et 65535`);
    }
  }
  if (config.maxConcurrent > 8) throw new Error('MAX_CONCURRENT_DOWNLOADS ne peut pas dépasser 8');
  if (!Number.isSafeInteger(config.maxStorageBytes) || config.maxStorageBytes < 1) throw new Error('YATTE_MAX_STORAGE_BYTES doit être un entier positif');
  if (!Number.isSafeInteger(config.minFreeBytes) || config.minFreeBytes < 0) throw new Error('YATTE_MIN_FREE_BYTES doit être un entier positif ou nul');
}
