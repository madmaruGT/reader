// 通信が無くても開くための仕組み（サービスワーカー）。
// 最初に開いたときに、ページに要るファイルを全部保存する。その後は「つながれば新しいもの、だめなら保存済みのもの」。

// ファイルを足した・消したら、下の一覧 FILES を直す。
// app/ の中身を変えたら、公開する前に「node tools/stamp_sw.mjs」を実行する（VERSION が中身から計算した値に変わる。手では直さない）。
// --check を付けると、一覧の漏れ・余計と VERSION の合っていないことを調べるだけになる。
// VERSION が変わると、端末は全部のファイルを取り直し、そろったらすぐ新しい版に入れ替わる。
const VERSION = '49b88dd561fa';
const FILES = [
  'index.html',
  'manifest.webmanifest',
  'config.json',
  'css/home.css',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'js/epub.js',
  'js/home.js',
  'js/pwa.js',
  'js/relay.js',
  'js/store.js',
  'vendor/fflate/fflate.js',
  'vendor/fflate/LICENSE.txt',
  'fonts/STIXTwoMath-Regular.woff2',
  'fonts/KleeOne-Regular-sample.ttf',
  'fonts/BIZUDPGothic-Regular-sample.ttf',
  'fonts/DejaVuSans-sample.ttf',
  'samples/sample.epub',
  'proto/index.html',
  'proto/proto.css',
  'proto/book.css',
  'proto/proto.js',
  'proto/report.js',
  'proto/reader_view.js',
  'proto/selfcheck.js',
  'proto/shelf_view.js',
  'proto/pager_scroll.js',
  'proto/pager_columns.js',
  'proto/font_sample.txt',
];

const SCOPE = new URL('./', self.location.href);
// 同じ場所のほかの公開ページの保存と混ざらない名前にする（消すのも、この頭の名前だけ）
const PREFIX = `epub-reader-app:${SCOPE.pathname}:`;
const CACHE = PREFIX + VERSION;
const KEYS = new Set(FILES.map((file) => new URL(file, SCOPE).href));
const WAIT = 3000;   // 返事をここまで待ってだめなら、保存済みを使う
const PAUSE = 30000; // 一度だめだったら、この間は待たずに保存済みを使う
const GIVE_UP = 30000; // 返事が無いままの取得は打ち切る（新しい版への入れ替えが、終わらない取得を待たないように）
let slowUntil = 0;

async function fromNetwork(url) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), GIVE_UP);
  try {
    const response = await fetch(url, { cache: 'no-cache', signal: stop.signal });
    // 中身まで受け取ってから返す（途中で止まった返事を、保存したり画面に渡したりしない）
    const body = await response.clone().arrayBuffer();
    return { response, ok: usable(response) && body !== null };
  } finally {
    clearTimeout(timer);
  }
}
// 別の所へ回された返事（公衆 Wi-Fi の案内画面など）は、保存しない
const usable = (response) => response.status === 200 && !response.redirected;

// 足りないものを全部取る。1つでも取れなければ、何も保存しない
async function fill() {
  const cache = await caches.open(CACHE);
  const got = await Promise.all(FILES.map(async (file) => {
    const url = new URL(file, SCOPE).href;
    const { response, ok } = await fromNetwork(url).catch(() => ({ ok: false }));
    if (!ok) {
      throw new Error(`「${file}」を受け取れませんでした。通信できる所で、もう一度開いてください。`);
    }
    return [url, response];
  }));
  try {
    for (const [url, response] of got) await cache.put(url, response);
  } catch {
    await caches.delete(CACHE);
    throw new Error('この端末に保存できませんでした。空き容量を確かめてください。');
  }
}

async function missing() {
  const cache = await caches.open(CACHE);
  const found = await Promise.all([...KEYS].map((url) => cache.match(url, { ignoreVary: true })));
  return found.filter((response) => !response).length;
}

async function tellPages(message) {
  for (const client of await self.clients.matchAll({ includeUncontrolled: true, type: 'window' })) client.postMessage(message);
}

self.addEventListener('install', (event) => {
  // 全部そろったら、古い版の画面が閉じるのを待たずに入れ替わる
  event.waitUntil(fill().then(() => self.skipWaiting()).catch(async (error) => {
    if (!(await caches.open(CACHE).then((c) => c.keys())).length) await caches.delete(CACHE);
    await tellPages({ type: 'offline-failed', reason: error.message });
    throw error;
  }));
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE) await caches.delete(name);
    }
  })());
});

// ページからの「そろっている？」に答える。端末が保存を消していたら、取り直す
self.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (event.data?.type !== 'offline-status' || !port) return;
  event.waitUntil((async () => {
    try {
      if (await missing()) await fill();
      port.postMessage({ ready: true, files: FILES.length, reason: '' });
    } catch (error) {
      port.postMessage({ ready: false, files: 0, reason: error.message });
    }
  })());
});

async function answer(event, key) {
  const cache = await caches.open(CACHE);
  const saved = await cache.match(key, { ignoreVary: true });
  if (!saved) return fetch(event.request); // 保存済みが無いものは、見切らずに待つ
  if (Date.now() < slowUntil) return saved;

  const fresh = fromNetwork(key).then(async ({ response, ok }) => {
    if (!ok) return null;
    await cache.put(key, response.clone()).catch(() => {});
    return response;
  }).catch(() => null);
  event.waitUntil(fresh); // 見切った後に届いた分は、次に使う

  let timer;
  const response = await Promise.race([fresh, new Promise((done) => { timer = setTimeout(done, WAIT, null); })]);
  clearTimeout(timer);
  if (response) return response;
  slowUntil = Date.now() + PAUSE;
  return saved;
}

// 関わるのは、一覧にあるファイルの GET だけ。中継との通信、POST、HEAD、別の場所への通信はそのまま通す
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const path = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
  const key = url.origin + path;
  if (KEYS.has(key)) event.respondWith(answer(event, key));
});
