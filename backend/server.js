import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { config, validateConfig } from '../config/defaults.js';
import { createApp } from './app.js';
import { Aria2Client } from '../torrent-engine/aria2-client.js';
import { DownloadStore } from '../database/index.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const rpcSecret = config.aria2Secret || crypto.randomBytes(32).toString('hex');
const apiToken = config.apiToken || crypto.randomBytes(32).toString('base64url');
const addonToken = config.addonToken;
const streamSecret = config.addonStreamSecret || crypto.createHmac('sha256', apiToken).update('yatte-stream-url').digest('hex');

async function waitForAria2(client, child) {
  let lastError;
  for (let i = 0; i < 30; i++) {
    if (child.exitCode !== null) throw new Error(`aria2 s’est arrêté (code ${child.exitCode})`);
    try { await client.call('aria2.getVersion'); return; }
    catch (error) { lastError = error; await sleep(250); }
  }
  throw new Error(`aria2 ne répond pas : ${lastError?.message || 'délai dépassé'}`);
}

export async function startServer() {
  validateConfig();
  await fs.mkdir(config.downloadDir, { recursive: true });
  await fs.mkdir(config.stateDir, { recursive: true });
  const sessionFile = path.join(config.stateDir, 'aria2.session');
  await fs.writeFile(sessionFile, '', { flag: 'a' });
  const child = spawn(config.aria2Path, [
    '--enable-rpc=true', '--rpc-listen-all=false', '--rpc-listen-port=' + config.aria2RpcPort,
    '--rpc-secret=' + rpcSecret, '--rpc-allow-origin-all=false',
    '--continue=true', '--input-file=' + sessionFile, '--save-session=' + sessionFile,
    '--save-session-interval=30', '--force-save=true', '--rpc-save-upload-metadata=true',
    '--seed-time=0',
    '--dir=' + config.downloadDir, '--max-concurrent-downloads=' + config.maxConcurrent,
    '--summary-interval=0', '--console-log-level=warn',
  ], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
  child.stderr.on('data', (chunk) => process.stderr.write(`[aria2] ${chunk}`));
  child.on('error', (error) => console.error(`[aria2] impossible de démarrer : ${error.message}`));
  const aria2 = new Aria2Client({ url: config.rpcUrl, secret: rpcSecret });
  try { await waitForAria2(aria2, child); }
  catch (error) { child.kill(); throw error; }

  const store = new DownloadStore(path.join(config.stateDir, 'yatte.sqlite'));
  const storageLimits = { maxStorageBytes: config.maxStorageBytes, minFreeBytes: config.minFreeBytes };
  for (const task of await aria2.lists()) store.saveTask(task);
  const app = createApp({ aria2, apiToken, addonToken, streamSecret, streamBaseUrl: config.addonStreamBaseUrl, downloadDir: config.downloadDir, store, storageLimits });
  const server = await new Promise((resolve, reject) => {
    const listener = app.listen(config.port, config.host, () => resolve(listener));
    listener.once('error', reject);
  });
  console.log(JSON.stringify({ level: 'info', message: 'Yatte Media Server prêt', host: config.host, port: config.port, aria2Rpc: '127.0.0.1:' + config.aria2RpcPort, database: path.join(config.stateDir, 'yatte.sqlite') }));
  console.log(`Jeton API (à conserver) : ${apiToken}`);
  if (!config.apiToken) console.warn('YATTE_API_TOKEN absent : le jeton est temporaire et changera au prochain redémarrage.');
  if (config.host !== '127.0.0.1' && config.host !== '::1') console.warn('API accessible sur le réseau ; protéger le jeton et utiliser uniquement le Wi-Fi local de confiance.');

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    await new Promise((resolve) => server.close(resolve));
    await aria2.call('aria2.saveSession').catch(() => {});
    await aria2.call('aria2.shutdown').catch(() => child.kill());
    store.close();
    setTimeout(() => child.kill(), 3000).unref();
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
  return { server, child, aria2, shutdown, apiToken };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  startServer().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
