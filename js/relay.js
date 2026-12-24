// 中継プログラムを呼ぶ部品（ブラウザと Node の両方で動く）

export class RelayError extends Error {
  constructor(code, message, data = null) {
    super(message);
    this.name = 'RelayError';
    this.code = code;
    this.data = data;   // 中継が返した応答（exists の fileId など）
  }
}

const MAX_CHUNK = 4 * 1024 * 1024;

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
const sha256Hex = async (bytes) => toHex(await crypto.subtle.digest('SHA-256', bytes));
const aborted = () => new RelayError('aborted', '中止しました。');
const changed = () => new RelayError('sha_mismatch', '受け取った中身が本棚のものと一致しません。本が更新された可能性があります。一覧を読み直してください。');

function newSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64(text) {
  const bin = atob(text);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class Relay {
  constructor({ url, key = null, fetchImpl = globalThis.fetch }) {
    this.url = url;
    this.key = key;
    this.fetchImpl = fetchImpl;
    this.pending = null;   // 登録をやり直すときに、同じ秘密を使うための控え
  }

  async call(op, params = {}, { retries = 2, timeoutMs = 90000, signal } = {}) {
    const request = { ...params, v: 1, op };
    delete request.key;
    if (this.key) request.key = this.key;
    const body = JSON.stringify(request);
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await this.#once(body, timeoutMs, signal);
        if (res.ok) return res;
        throw new RelayError(res.error || 'bad_response', res.message || '中継プログラムが失敗を返しました。', res);
      } catch (e) {
        const temporary = ['network', 'timeout', 'bad_response', 'busy'].includes(e.code);
        if (!temporary || attempt >= retries) throw e;
        await sleep(500 * 2 ** attempt);
      }
    }
  }

  async #once(body, timeoutMs, signal) {
    if (signal?.aborted) throw aborted();
    const ac = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort);
    const send = this.fetchImpl;   // ブラウザの fetch は、this を付けて呼ぶと失敗する
    let text;
    try {
      const res = await send(this.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body,
        credentials: 'omit',
        cache: 'no-store',
        referrerPolicy: 'no-referrer',
        signal: ac.signal,
      });
      text = await res.text();
    } catch {
      if (signal?.aborted) throw aborted();
      if (timedOut) throw new RelayError('timeout', '中継プログラムからの応答がありません。通信の状態を確かめてください。');
      throw new RelayError('network', '通信に失敗しました。インターネットの接続を確かめてください。');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
    let json = null;
    try { json = JSON.parse(text); } catch { /* 下でまとめて扱う */ }
    if (!json || typeof json.ok !== 'boolean') {
      throw new RelayError('bad_response', '中継プログラムから正しい返事がありません。時間をおいて、もう一度試してください。');
    }
    return json;
  }

  async register(code, name) {
    const normalized = String(code).toUpperCase().replace(/[\s-]/g, '');
    if (this.pending?.code !== normalized) this.pending = { code: normalized, secret: newSecret() };
    const { secret } = this.pending;
    const secretHash = await sha256Hex(new TextEncoder().encode(secret));
    const previous = this.key;
    this.key = null;
    let res;
    try {
      res = await this.call('register', { code, name, secretHash });
    } catch (e) {
      this.key = previous;
      throw e;
    }
    this.pending = null;
    this.key = `esk1_${res.deviceId}_${secret}`;
    return { key: this.key, deviceId: res.deviceId, role: res.role, name: res.name };
  }

  async list() {
    const { shelves, files } = await this.call('list');
    return { shelves, files };
  }

  // 本の一部（offset から length バイト。length は 4MB まで）
  async part(file, offset, length, { signal } = {}) {
    const res = await this.call('get', { id: file.id, offset, length }, { signal });
    if (res.total !== file.size) throw changed();
    const part = fromBase64(res.data);
    if (part.length !== length) throw new RelayError('bad_response', '本の一部が欠けて届きました。もう一度試してください。');
    return part;
  }

  async download(file, { onProgress, concurrency = 6, chunkBytes = 2 * 1024 * 1024, signal } = {}) {
    const started = Date.now();
    const size = file.size;
    const step = Math.min(Math.max(1, Math.floor(chunkBytes)), MAX_CHUNK);
    const chunks = Math.ceil(size / step);
    const bytes = new Uint8Array(size);

    const stop = new AbortController();
    const onAbort = () => stop.abort();
    signal?.addEventListener('abort', onAbort);
    if (signal?.aborted) stop.abort();

    let next = 0;
    let received = 0;
    let failure = null;
    const worker = async () => {
      while (!failure && next < chunks) {
        const offset = next++ * step;
        const length = Math.min(step, size - offset);
        try {
          bytes.set(await this.part(file, offset, length, { signal: stop.signal }), offset);
          received += length;
          onProgress?.(received, size);
        } catch (e) {
          failure ??= e;
          stop.abort();   // ほかの受け取りも止める
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
      if (signal?.aborted) throw aborted();
      if (failure) throw failure;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
    const sha256 = await sha256Hex(bytes);
    if (file.sha256 && sha256 !== file.sha256.toLowerCase()) throw changed();
    return { bytes, sha256, ms: Date.now() - started, chunks };
  }
}
