// 端末の中の保存場所（IndexedDB の 'bookshelf'、版1）。登録した端末の鍵と、受け取った本を置く。
//   openStore() → Store。使えないときは、日本語の理由を付けた Error
//   store.getDevice() / setDevice({ key, deviceId, name }) / clearDevice()
//   store.saveBook(file, bytes) / listBooks() / getBook(id) / deleteBook(id)
//   usage() → { used, quota } か null
// 本の目録（books）と中身（files）は分けて置き、書くときも消すときも1回のまとまりにする。
// 中身は ArrayBuffer で置く（古い Safari で、Blob の保存に不具合があったため）。

const NAME = 'bookshelf';
const PRIVATE = 'プライベート（内緒の）画面では、保存できないことがあります。';

function explain(error, what) {
  if (error?.name === 'QuotaExceededError') {
    return new Error(`端末の空き容量が足りないため、${what}できませんでした。いらない本を消すか、端末の空きを作ってください。`);
  }
  return new Error(`この端末に${what}できません。${PRIVATE}（理由の記号：${error?.name || '不明'}）`);
}

function connect() {
  return new Promise((done, fail) => {
    if (!globalThis.indexedDB) {
      fail(new Error(`このブラウザでは保存できません。${PRIVATE}ブラウザを新しくするか、ふつうの画面で開いてください。`));
      return;
    }
    // 返事が無いまま待ち続けないようにする
    const timer = setTimeout(() => fail(new Error('保存の仕組みから返事がありません。ページを閉じてから、開き直してください。')), 10000);
    const finish = (fn, value) => {
      clearTimeout(timer);
      fn(value);
    };
    let request;
    try {
      request = indexedDB.open(NAME, 1);
    } catch (e) {
      finish(fail, explain(e, '保存'));
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('device');
      db.createObjectStore('books', { keyPath: 'id' });
      db.createObjectStore('files');
    };
    request.onsuccess = () => finish(done, request.result);
    request.onerror = () => finish(fail, explain(request.error, '保存'));
  });
}

// 1回のまとまり。途中で失敗したら、全部を取り消す。
// 端末が使わないつながりを切ることがあるので（iPad）、つなぐのは毎回にする
async function run(names, mode, what, work) {
  const db = await connect();
  try {
    return await new Promise((done, fail) => {
      const tx = db.transaction(names, mode);
      let request;
      let thrown = null;
      tx.oncomplete = () => done(request?.result);
      tx.onabort = () => fail(explain(thrown ?? tx.error, what));
      try {
        request = work(tx);
      } catch (e) {
        thrown = e;
        tx.abort();
      }
    });
  } finally {
    db.close();
  }
}

export async function openStore() {
  (await connect()).close();
  return {
    getDevice: async () => (await run('device', 'readonly', '読み出し', (tx) => tx.objectStore('device').get('device'))) ?? null,
    setDevice: ({ key, deviceId, name }) => run('device', 'readwrite', '保存', (tx) => tx.objectStore('device').put({ key, deviceId, name }, 'device')),
    clearDevice: () => run('device', 'readwrite', '保存', (tx) => tx.objectStore('device').delete('device')),
    saveBook(file, bytes) {
      const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
      const { id, name, shelf, size, sha256 } = file;
      return run(['books', 'files'], 'readwrite', '保存', (tx) => {
        tx.objectStore('files').put(data, id);
        tx.objectStore('books').put({ id, name, shelf, size, sha256, savedAt: Date.now() });
      });
    },
    async listBooks() {
      const books = await run('books', 'readonly', '読み出し', (tx) => tx.objectStore('books').getAll());
      return books.sort((a, b) => b.savedAt - a.savedAt);
    },
    async getBook(id) {
      const data = await run('files', 'readonly', '読み出し', (tx) => tx.objectStore('files').get(id));
      return data ? new Uint8Array(data) : null;
    },
    deleteBook: (id) => run(['books', 'files'], 'readwrite', '削除', (tx) => {
      tx.objectStore('books').delete(id);
      tx.objectStore('files').delete(id);
    }),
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
