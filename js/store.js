// 端末の中の保存場所（IndexedDB の 'bookshelf'、版2）。登録した端末の鍵、受け取った本、本の情報、読んだ位置を置く。
//   openStore() → Store。使えないときは、日本語の理由を付けた Error
//   端末：getDevice() / setDevice({ key, deviceId, name }) / clearDevice()
//   本  ：saveBook(file, bytes) / listBooks() / getBook(id) / deleteBook(id)
//   情報：saveMeta(id, { title, creators, lang, cover }) / getMeta(id) / getCover(id) → Blob | null
//   本棚の表紙（端末に無い本の分）：saveCover(名前, Blob | null) / coverKeys() → 名前の配列 / deleteCovers(名前の配列)
//       名前は cloud:<本の印>（絵）か none:<本の印>（表紙の無い本。絵なし）。絵は getCover(名前) で読む。置き場は covers
//   一覧：saveList({ shelves, files, at }) / getList()
//   位置：savePlace(key, { place, frac, at, sent }) / getPlaces()（本を消しても残す）
//   設定：getSetting(name) / setSetting(name, value)
//   usage() → { used, quota } か null
// 本の目録（books）と中身（files）は分けて置き、書くときも消すときも1回のまとまりにする。
// 中身と表紙は ArrayBuffer で置く（古い Safari で、Blob の保存に不具合があったため）。
// 版1（device・books・files）からは、置き場を足すだけで、前の中身には触れない。

const NAME = 'bookshelf';
const VERSION = 2;
const PRIVATE = 'プライベート（内緒の）画面では、保存できないことがあります。';
const NO_ANSWER = '保存の仕組みから返事がありません。ページを閉じてから、開き直してください。';
const BLOCKED = 'ほかの画面で、前の版の本棚が開いたままです。ほかのタブや画面を閉じてから、開き直してください。';

function explain(error, what) {
  if (error?.name === 'QuotaExceededError') {
    return new Error(`端末の空き容量が足りないため、${what}できませんでした。いらない本を消すか、端末の空きを作ってください。`);
  }
  if (error?.name === 'VersionError') {
    return new Error('この画面のアプリが古くなっています。ページを閉じてから、開き直してください。');
  }
  return new Error(`この端末に${what}できません。${PRIVATE}（理由の記号：${error?.name || '不明'}）`);
}

function upgrade(db) {
  const add = (name, options) => {
    if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, options);
  };
  add('device');
  add('books', { keyPath: 'id' });
  add('files');
  add('meta', { keyPath: 'id' });
  add('covers', { keyPath: 'id' });
  add('list');
  add('places', { keyPath: 'key' });
  add('settings');
}

function connect() {
  return new Promise((done, fail) => {
    if (!globalThis.indexedDB) {
      fail(new Error(`このブラウザでは保存できません。${PRIVATE}ブラウザを新しくするか、ふつうの画面で開いてください。`));
      return;
    }
    let over = false;
    let timer;
    const finish = (fn, value) => {
      over = true;
      clearTimeout(timer);
      fn(value);
    };
    // 返事が無いまま待ち続けないようにする
    const wait = (ms, message) => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(fail, new Error(message)), ms);
    };
    wait(10000, NO_ANSWER);
    let request;
    try {
      request = indexedDB.open(NAME, VERSION);
    } catch (e) {
      finish(fail, explain(e, '保存'));
      return;
    }
    request.onupgradeneeded = () => upgrade(request.result);
    // 前の版を開いたままの画面がある。すぐ閉じることもあるので、少しだけ待つ
    request.onblocked = () => {
      if (!over) wait(4000, BLOCKED);
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close(); // 次の版への入れ替えを待たせない
      if (over) db.close();                  // あきらめた後で開けた分
      else finish(done, db);
    };
    request.onerror = () => finish(fail, explain(request.error, '保存'));
  });
}

// 1回のまとまり。途中で失敗したら、全部を取り消す。
// 端末が使わないつながりを切ることがあるので（iPad）、つなぐのは毎回にする。
// work が返すのは、要求（その結果を返す）か、結果を取り出す関数
async function run(names, mode, what, work) {
  const db = await connect();
  try {
    return await new Promise((done, fail) => {
      let tx;
      try {
        tx = db.transaction(names, mode);
      } catch (e) {
        fail(explain(e, what));
        return;
      }
      let request;
      let thrown = null;
      tx.oncomplete = () => done(typeof request === 'function' ? request() : request?.result);
      tx.onabort = () => fail(explain(thrown ?? tx.error, what));
      // 途中の失敗は、理由を控えて全部を取り消す（後から動く部分も、これで包む）
      const attempt = (step) => {
        try {
          return step();
        } catch (e) {
          thrown = e;
          tx.abort();
          return undefined;
        }
      };
      request = attempt(() => work(tx, attempt));
    });
  } finally {
    db.close();
  }
}

const read = (name, key) => run(name, 'readonly', '読み出し', (tx) => tx.objectStore(name).get(key));
const write = (name, value, key) => run(name, 'readwrite', '保存', (tx) => tx.objectStore(name).put(value, key));
// 本の情報のうち、外に見せる項目
const about = ({ title, creators, lang, cover }) => ({ title, creators, lang, cover });

export async function openStore() {
  (await connect()).close();
  return {
    getDevice: async () => (await read('device', 'device')) ?? null,
    setDevice: ({ key, deviceId, name }) => write('device', { key, deviceId, name }, 'device'),
    clearDevice: () => run('device', 'readwrite', '保存', (tx) => tx.objectStore('device').delete('device')),

    saveBook(file, bytes) {
      const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      const { id, name, shelf, size, sha256, modified, meta, props } = file;
      const record = { id, name, shelf, size, sha256, savedAt: Date.now() };
      // 通信が無いときも本棚に同じように並べられるように、一覧の情報も残す
      if (props?.book) record.book = props.book;
      if (modified) record.modified = modified;
      if (meta) record.meta = meta;
      return run(['books', 'files', 'meta', 'covers'], 'readwrite', '保存', (tx, attempt) => {
        const books = tx.objectStore('books');
        const before = books.get(id);
        before.onsuccess = () => attempt(() => {
          // 中身が変わったら、前の中身から読んだ情報と表紙は捨てる
          if (before.result && before.result.sha256 !== sha256) {
            tx.objectStore('meta').delete(id);
            tx.objectStore('covers').delete(id);
          }
          tx.objectStore('files').put(data, id);
          books.put(record);
        });
      });
    },
    async listBooks() {
      const books = await run(['books', 'meta'], 'readonly', '読み出し', (tx) => {
        const list = tx.objectStore('books').getAll();
        const metas = tx.objectStore('meta').getAll();
        return () => {
          const info = new Map(metas.result.map((m) => [m.id, about(m)]));
          return list.result.map((b) => (info.has(b.id) ? { ...b, info: info.get(b.id) } : b));
        };
      });
      return books.sort((a, b) => b.savedAt - a.savedAt);
    },
    async getBook(id) {
      const data = await read('files', id);
      return data ? new Uint8Array(data) : null;
    },
    deleteBook: (id) => run(['books', 'files', 'meta', 'covers'], 'readwrite', '削除', (tx) => {
      for (const name of ['books', 'files', 'meta', 'covers']) tx.objectStore(name).delete(id);
    }),

    async saveMeta(id, { title = '', creators = [], lang = '', cover = null } = {}) {
      const image = cover ? { id, data: await cover.arrayBuffer(), type: cover.type } : null;
      await run(['meta', 'covers'], 'readwrite', '保存', (tx) => {
        tx.objectStore('meta').put({ id, title, creators, lang, cover: !!image });
        if (image) tx.objectStore('covers').put(image);
        else tx.objectStore('covers').delete(id);
      });
    },
    async getMeta(id) {
      const meta = await read('meta', id);
      return meta ? about(meta) : null;
    },
    async getCover(id) {
      const image = await read('covers', id);
      return image?.data ? new Blob([image.data], { type: image.type }) : null;
    },

    async saveCover(key, blob) {
      const record = blob ? { id: key, data: await blob.arrayBuffer(), type: blob.type } : { id: key };
      await write('covers', record);
    },
    async coverKeys() {
      const keys = await run('covers', 'readonly', '読み出し', (tx) => tx.objectStore('covers').getAllKeys());
      return keys.filter((key) => /^(cloud|none):/.test(key));
    },
    deleteCovers: (keys) => run('covers', 'readwrite', '削除', (tx) => {
      for (const key of keys) tx.objectStore('covers').delete(key);
    }),

    saveList: ({ shelves, files, at }) => write('list', { shelves, files, at }, 'last'),
    getList: async () => (await read('list', 'last')) ?? null,

    savePlace: (key, { place, frac, at, sent }) => run('places', 'readwrite', '保存', (tx) => tx.objectStore('places').put({ key, place, frac, at, sent })),
    getPlaces: () => run('places', 'readonly', '読み出し', (tx) => tx.objectStore('places').getAll()),

    getSetting: async (name) => (await read('settings', name)) ?? null,
    setSetting: (name, value) => write('settings', value, name),
  };
}

export async function usage() {
  try {
    const { usage: used, quota } = await navigator.storage.estimate();
    return { used, quota };
  } catch {
    return null;
  }
}
