// 本の受け取り：受け取り → 照合（relay.download の中）→ 端末に保存 → 本の情報を保存。
//   createFetcher({ relay, store }) → { get(file, { onProgress, signal }) → bytes, busy(id) }
//   file は中継の一覧の1件。onProgress(受け取った大きさ, 全体)。端末に最新があれば、受け取らずに返す。
// 同じ本を同時に頼まれたら受け取りは1回。中止は頼んだ人ごとで、全員が中止したときに受け取りを止める。
import { RelayError } from './relay.js';
import { readMeta } from './bookmeta.js';
import { sameContent } from './library.js';
import { keepFonts } from './fonts.js';
import { readPrefs } from './prefs.js';

const aborted = () => new RelayError('aborted', '中止しました。');

// 中止されたら、仕事の終わりを待たずに返す
function until(promise, signal) {
  if (!signal) return promise;
  return new Promise((done, fail) => {
    const stop = () => fail(aborted());
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    promise.then(done, fail).finally(() => signal.removeEventListener('abort', stop));
  });
}

export function createFetcher({ relay, store }) {
  const jobs = new Map(); // id → 進んでいる仕事

  async function saved(file) {
    const record = (await store.listBooks()).find((b) => b.id === file.id);
    return record && sameContent(record, file) ? store.getBook(file.id) : null;
  }

  // 本の情報が無ければ、読んで保存する（壊れた本は空で保存し、題名はファイル名になる）。失敗しても本は読める
  async function describe(id, bytes) {
    try {
      if (await store.getMeta(id)) return;
      const meta = await readMeta(bytes).catch(() => ({ title: '', creators: [], lang: '', cover: null }));
      await store.saveMeta(id, meta);
    } catch { /* 次に開くときに、もう一度試す */ }
  }

  // 本棚で番号が変わった本の、端末に残った古い分を消す（覚えている一覧で、無くなったと分かるものだけ）
  async function dropReplaced(file) {
    try {
      const list = await store.getList();
      const ids = new Set(list?.files?.map((f) => f.id));
      if (!ids.has(file.id)) return;
      for (const b of await store.listBooks()) {
        if (b.name === file.name && b.shelf === file.shelf && !ids.has(b.id)) await store.deleteBook(b.id);
      }
    } catch { /* 古い分が残るだけ */ }
  }

  async function fetchBook(job, file) {
    const kept = await saved(file);
    if (kept) {
      await describe(file.id, kept);
      return kept;
    }
    if (job.stop.signal.aborted) throw aborted();
    let got;
    try {
      got = await relay.download(file, {
        signal: job.stop.signal,
        onProgress: (received, total) => {
          job.progress = [received, total];
          for (const tell of job.listeners) tell(received, total);
        },
      });
    } catch (e) {
      // 一覧の後で本が小さくなると、中継は「範囲が大きさを超えた」と返すことがある
      if (e.code === 'bad_request') throw new RelayError('sha_mismatch', '本棚の本が更新された可能性があります。一覧を読み直してください。');
      throw e;
    }
    if (job.stop.signal.aborted) throw aborted();
    await store.saveBook({ ...file, sha256: got.sha256 }, got.bytes);
    keepFonts(readPrefs()).catch(() => {}); // 通信なしで読むときの書体。待たない。失敗しても本の保存は成功
    await describe(file.id, got.bytes);
    await dropReplaced(file);
    return got.bytes;
  }

  const versionOf = (file) => `${file.sha256}:${file.size}:${file.modified}`;

  function start(file) {
    const job = { version: versionOf(file), stop: new AbortController(), listeners: new Set(), waiting: 0, progress: null };
    jobs.set(file.id, job);
    job.done = fetchBook(job, file).finally(() => {
      if (jobs.get(file.id) === job) jobs.delete(file.id);
    });
    job.done.catch(() => {}); // 全員が中止した後の失敗は、受け取る人がいない
    return job;
  }

  async function get(file, { onProgress, signal } = {}) {
    if (signal?.aborted) throw aborted();
    let job = jobs.get(file.id);
    // 違う中身の受け取りが進んでいれば、終わってから始める
    while (job && job.version !== versionOf(file)) {
      await until(job.done.catch(() => {}), signal);
      job = jobs.get(file.id);
    }
    job ??= start(file);
    // 進み具合を出す側の失敗で、受け取りを止めない
    const listener = onProgress && ((received, total) => {
      try {
        onProgress(received, total);
      } catch (e) {
        console.error(e);
      }
    });
    if (listener) {
      job.listeners.add(listener);
      if (job.progress) listener(...job.progress);
    }
    job.waiting++;
    try {
      return await until(job.done, signal);
    } finally {
      job.listeners.delete(listener);
      job.waiting--;
      if (signal?.aborted && job.waiting === 0 && jobs.get(file.id) === job) {
        jobs.delete(file.id);
        job.stop.abort();
      }
    }
  }

  return { get, busy: (id) => jobs.has(id) };
}
