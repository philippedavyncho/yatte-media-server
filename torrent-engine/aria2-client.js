export class Aria2Error extends Error {
  constructor(message, code = 'ARIA2_ERROR') {
    super(message);
    this.name = 'Aria2Error';
    this.code = code;
  }
}

export class Aria2Client {
  constructor({ url, secret, timeoutMs = 5000 }) {
    this.url = url;
    this.secret = secret;
    this.timeoutMs = timeoutMs;
    this.sequence = 0;
  }

  async call(method, params = []) {
    const id = `yatte-${++this.sequence}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params: [`token:${this.secret}`, ...params] }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Aria2Error(`aria2 RPC HTTP ${response.status}`, 'ARIA2_UNAVAILABLE');
      const payload = await response.json();
      if (payload.error) throw new Aria2Error(payload.error.message || 'Erreur aria2 RPC', String(payload.error.code));
      if (payload.id !== id || !Object.hasOwn(payload, 'result')) throw new Aria2Error('Réponse aria2 RPC invalide');
      return payload.result;
    } catch (error) {
      if (error.name === 'AbortError') throw new Aria2Error('Délai dépassé en parlant à aria2', 'ARIA2_TIMEOUT');
      if (error instanceof Aria2Error) throw error;
      throw new Aria2Error(`aria2 RPC indisponible : ${error.message}`, 'ARIA2_UNAVAILABLE');
    } finally {
      clearTimeout(timer);
    }
  }

  addMagnet(uri, options) { return this.call('aria2.addUri', [[uri], options]); }
  addTorrent(base64, options) { return this.call('aria2.addTorrent', [base64, [], options]); }
  pause(gid) { return this.call('aria2.pause', [gid]); }
  resume(gid) { return this.call('aria2.unpause', [gid]); }
  remove(gid) { return this.call('aria2.remove', [gid]); }
  removeResult(gid) { return this.call('aria2.removeDownloadResult', [gid]); }
  async lists() {
    const keys = ['gid', 'status', 'totalLength', 'completedLength', 'downloadSpeed', 'uploadSpeed', 'errorCode', 'errorMessage', 'dir', 'files', 'bittorrent'];
    const [active, waiting, stopped] = await Promise.all([
      this.call('aria2.tellActive', [keys]),
      this.call('aria2.tellWaiting', [0, 1000, keys]),
      this.call('aria2.tellStopped', [0, 1000, keys]),
    ]);
    return [...active, ...waiting, ...stopped];
  }
}
