// 通信が無くても開くための仕組み（サービスワーカー）。
// 一覧 FILES のファイルは、最初に全部保存して、その後は保存したものをすぐ出す（通信を待たない）。
// 新しい版は、裏で全部そろってから「待ち」になる。開いている画面には前の版のまま出し、
// アプリを開き直したとき（か、本棚の「開き直す」を押したとき）に入れ替わる。
// 大きい書体（LAZY）は、使ったときに保存する。アプリの版が変わっても、書体が同じなら取り直さない。

// ファイルを足した・消したら、下の一覧 FILES か LAZY を直す。
// app/ の中身を変えたら、公開する前に「node tools/stamp_sw.mjs」を実行する（2つの番号が中身から計算した値に変わる。手では直さない）。
// --check を付けると、一覧の漏れ・余計と番号の合っていないことを調べるだけになる。
const VERSION = '7f160e4dc9f1';
const LAZY_VERSION = '7d05430c506b';
const FILES = [
  'index.html',
  'manifest.webmanifest',
  'config.json',
  'css/app.css',
  'css/shelf.css',
  'css/book.css',
  'css/reader.css',
  'css/toc.css',
  'css/note.css',
  'css/settings.css',
  'css/find.css',
  'icons/apple-touch-icon.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'icons/icon-maskable-512.png',
  'js/app.js',
  'js/bookmeta.js',
  'js/covers.js',
  'js/epub.js',
  'js/fetcher.js',
  'js/find.js',
  'js/flow.js',
  'js/fonts.js',
  'js/imagesize.js',
  'js/library.js',
  'js/main.js',
  'js/note.js',
  'js/pager.js',
  'js/place.js',
  'js/prefs.js',
  'js/pwa.js',
  'js/reader.js',
  'js/register.js',
  'js/relay.js',
  'js/scroller.js',
  'js/search.js',
  'js/section.js',
  'js/settings.js',
  'js/shelf.js',
  'js/store.js',
  'js/sync.js',
  'js/toc.js',
  'js/typeset.js',
  'js/ui.js',
  'js/widemath.js',
  'vendor/fflate/fflate.js',
  'vendor/fflate/LICENSE.txt',
  'fonts/STIXTwoMath-Regular.woff2',
  'licenses/README.md',
  'licenses/LICENSE-DejaVu.txt',
  'licenses/OFL-BIZUDPGothic.txt',
  'licenses/OFL-KleeOne.txt',
  'licenses/OFL-STIXTwoMath.txt',
];
const LAZY = [
  'fonts/KleeOne-Regular.woff',
  'fonts/BIZUDPGothic-Regular.woff',
  'fonts/DejaVuSans.woff',
];

const SCOPE = new URL('./', self.location.href);
// 同じ場所のほかの公開ページの保存と混ざらない名前にする（消すのも、この頭の名前だけ）
const PREFIX = `epub-reader-app:${SCOPE.pathname}:`;
const CACHE = PREFIX + VERSION;
const LAZY_CACHE = `${PREFIX}lazy:${LAZY_VERSION}`;
const address = (file) => new URL(file, SCOPE).href;
const KEYS = new Set(FILES.map(address));
const LAZY_KEYS = new Set(LAZY.map(address));
const GIVE_UP = 60000; // 返事が無いままの取得は打ち切る
// 別の所へ回された返事（公衆 Wi-Fi の案内画面など）は、保存しない
const usable = (response) => response.status === 200 && !response.redirected;

async function download(file) {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), GIVE_UP);
  try {
    const response = await fetch(address(file), { cache: 'no-cache', signal: stop.signal });
    if (!usable(response)) throw new Error();
    // 中身まで受け取ってから使う（途中で止まった返事を保存しない）
    return { file, response, bytes: new Uint8Array(await response.clone().arrayBuffer()) };
  } catch {
    throw new Error(`「${file}」を受け取れませんでした。通信できる所で、もう一度開いてください。`);
  } finally {
    clearTimeout(timer);
  }
}

// 受け取った中身から、tools/stamp_sw.mjs と同じ計算をする
async function versionOf(got) {
  const text = new TextEncoder();
  const parts = [];
  for (const { file, bytes } of [...got].sort((a, b) => (a.file < b.file ? -1 : 1))) {
    parts.push(text.encode(`${file}\0${bytes.length}\0`), bytes);
  }
  if (LAZY.length) parts.push(text.encode(`lazy:${LAZY_VERSION}`));
  const digest = await crypto.subtle.digest('SHA-256', await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').slice(0, 12);
}

// 全部取る。1つでも取れないか、版の番号と中身が合わなければ、何も保存しない
async function fill() {
  const got = await Promise.all(FILES.map(download));
  if (await versionOf(got) !== VERSION) {
    throw new Error('新しいアプリの準備ができていません。少し時間をおいて、もう一度開いてください。');
  }
  const had = await caches.has(CACHE);
  try {
    const cache = await caches.open(CACHE);
    for (const { file, response } of got) await cache.put(address(file), response);
  } catch {
    if (!had) await caches.delete(CACHE);
    throw new Error('この端末に保存できませんでした。空き容量を確かめてください。');
  }
}

async function missing() {
  const cache = await caches.open(CACHE);
  const found = await Promise.all([...KEYS].map((url) => cache.match(url, { ignoreVary: true })));
  return found.filter((response) => !response).length;
}

// 試作ページのころの仕組み（VERSION 49b88dd561fa など）の保存が残っているか
async function replacingTrial() {
  for (const name of await caches.keys()) {
    if (!name.startsWith(PREFIX) || name === CACHE) continue;
    if (await (await caches.open(name)).match(address('proto/index.html'), { ignoreVary: true })) return true;
  }
  return false;
}

const windows = () => self.clients.matchAll({ includeUncontrolled: true, type: 'window' });

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      await fill();
      // 試作ページのころの仕組みは「つながれば新しいもの」なので、待つと新旧が混ざる。すぐ入れ替わる
      if (await replacingTrial()) await self.skipWaiting();
    } catch (error) {
      for (const client of await windows()) client.postMessage({ type: 'offline-failed', reason: error.message });
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const fromTrial = await replacingTrial();
    for (const name of await caches.keys()) {
      if (name.startsWith(PREFIX) && name !== CACHE && name !== LAZY_CACHE) await caches.delete(name);
    }
    await self.clients.claim();
    if (!fromTrial) return;
    // 前の版の入口の画面が開いたままなら、新しい画面に替える（待つと、入れ替えが終わらなくなる）
    for (const client of await windows()) {
      const { pathname } = new URL(client.url);
      if (pathname === SCOPE.pathname || pathname === `${SCOPE.pathname}index.html`) client.navigate(client.url).catch(() => {});
    }
  })());
});

self.addEventListener('message', (event) => {
  // 本棚の「開き直す」
  if (event.data?.type === 'activate') {
    self.skipWaiting();
    return;
  }
  // ページからの「そろっている？」に答える。端末が保存を消していたら、取り直す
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

async function saved(key, request) {
  const found = await (await caches.open(CACHE)).match(key, { ignoreVary: true });
  return found ?? fetch(request);
}

async function lazy(event, key) {
  const cache = await caches.open(LAZY_CACHE);
  const found = await cache.match(key, { ignoreVary: true });
  if (found) return found;
  const response = await fetch(key, { cache: 'no-cache' });
  // 途中で切れた分は、保存に失敗するので残らない
  if (usable(response)) event.waitUntil(cache.put(key, response.clone()).catch(() => {}));
  return response;
}

// 関わるのは、一覧にあるファイルの GET だけ。中継との通信、POST、HEAD、別の場所への通信はそのまま通す
self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  const path = url.pathname.endsWith('/') ? `${url.pathname}index.html` : url.pathname;
  const key = url.origin + path;
  if (KEYS.has(key)) event.respondWith(saved(key, request));
  else if (LAZY_KEYS.has(key)) event.respondWith(lazy(event, key));
});
