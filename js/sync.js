// 読んだ位置を、ほかの端末と分け合う部品（画面は持たない）。
//   createSync({ relay, store, deviceId, now, journal }) → {
//     load()          端末に覚えている分を読み込む（push・pull の中でも呼ぶ）
//     keep(key, { place, frac, at }) → Promise   自分が読んだ位置を端末に覚える。位置の書き込みは、必ずこれを通す
//     mine(key)       自分の位置 { key, place, frac, at, sent } か null
//     push()          まだ送っていない位置を送る（50件ずつ）。通信なしなら何もしない
//     pull() → bool   ほかの端末の位置を受け取り、端末に覚える。変わったら true
//     other(key)      自分より後に、ほかの端末で読んだ位置 { place, frac, at, name } か null
//     latest()        本ごとの、いちばん新しい端末の { key, frac, at }（本棚の割合と「最近読んだ順」に使う）
//   }
//   samePlace(a, b)   同じ場所か（place.js の場所どうし）
// 送り受けの失敗のうち、通信や混雑は何も言わずに後で試す。ほか（unauthorized など）は、呼んだ側へ返す。
//
// 端末の places には自分の位置だけを置く。ほかの端末の位置と「どこまで送ったか」は settings に置くので、
// 受け取った位置を送り返すことも、送っている間にできた新しい位置を送信済みにすることもない。

const SENT = 'sync.sent'; // { deviceId, at: Map 本の名前 → 送った位置の時刻 }
const GOT = 'sync.got'; // { deviceId, since, books: Map 本の名前 → Map 端末 → 位置 }
const JOURNAL = 'bookshelf.place'; // 保存し終える前に画面が閉じたときの控え
const BATCH = 50; // ここから4つは、中継（relay/Code.gs）の上限
const NAME_MAX = 200;
const LOC_MAX = 500;
const PASSING = new Set(['network', 'timeout', 'bad_response', 'busy', 'aborted']); // 後で試せば通るもの
const REFUSED = new Set(['bad_request', 'too_large']);
const CALL = { timeoutMs: 30000 };

export function samePlace(a, b) {
  if (!a || !b) return false;
  if (a.ver === b.ver && Number.isInteger(a.s) && Number.isInteger(b.s)) return a.s === b.s && a.k === b.k && a.in === b.in;
  if (a.id || b.id) return a.id === b.id && a.after === b.after;
  return Math.abs(a.p - b.p) < 0.0005;
}

// 送るのは、場所を表す項目だけ（題名や本文がまぎれ込まないように）
function location(place) {
  const out = {};
  for (const name of ['v', 'after', 'in', 's', 'k', 'n', 'p']) if (Number.isFinite(place?.[name])) out[name] = place[name];
  for (const name of ['id', 'ver']) if (typeof place?.[name] === 'string') out[name] = place[name].slice(0, 16);
  return out;
}

// 中継に送れる形。送れないものは null
function item({ key, place, frac, at }) {
  if (typeof key !== 'string' || !key || key.length > NAME_MAX || !(at > 0) || !Number.isFinite(at) || !Number.isFinite(frac)) return null;
  const loc = location(place);
  if (JSON.stringify(loc).length > LOC_MAX) return null;
  return { book: key, loc, frac: Math.min(1, Math.max(0, frac)), at };
}

function localJournal() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function createSync({ relay, store, deviceId, now = Date.now, journal = localJournal() }) {
  const own = new Map(); // 本の名前 → 自分の位置
  let sent = new Map();
  let got = { since: null, books: new Map() };
  let loading = null;
  let writes = Promise.resolve();
  let pushing = null;
  let again = false;
  let pulling = null;

  const offline = () => globalThis.navigator?.onLine === false;

  function note(entry) {
    try {
      journal?.setItem(JOURNAL, JSON.stringify(entry));
    } catch { /* 控えられなくても、ふつうの保存はする */ }
  }
  function noted() {
    try {
      return JSON.parse(journal?.getItem(JOURNAL) ?? 'null');
    } catch {
      return null;
    }
  }
  function forget(entry) {
    const kept = noted();
    if (kept?.key === entry.key && kept.at === entry.at) {
      try {
        journal.removeItem(JOURNAL);
      } catch { /* 次に読み込んだときに、もう一度確かめる */ }
    }
  }

  function write(entry) {
    const done = writes.then(() => store.savePlace(entry.key, entry)).then(() => forget(entry));
    writes = done.catch(() => {});
    return done;
  }

  function load() {
    loading ??= (async () => {
      const [places, s, g] = await Promise.all([store.getPlaces(), store.getSetting(SENT), store.getSetting(GOT)]);
      // 前から持っている位置より、読み込む前にこの画面でできた位置が新しい
      for (const p of places) if (!own.has(p.key)) own.set(p.key, p);
      // 登録し直した端末は、番号が変わるので、始めから送り受けする
      if (s?.deviceId === deviceId) sent = s.at;
      if (g?.deviceId === deviceId) got = { since: g.since, books: g.books };
      const left = noted();
      if (left?.key && left.place && !(own.get(left.key)?.at >= left.at)) {
        own.set(left.key, left);
        await write(left).catch(() => {}); // 保存できなくても、本棚は出す。控えは残る
      }
    })().catch((e) => {
      loading = null;
      throw e;
    });
    return loading;
  }

  function keep(key, { place, frac, at }) {
    const entry = { key, place, frac, at, sent: false };
    own.set(key, entry);
    note(entry);
    return write(entry);
  }

  const unsent = () => [...own.values()].filter((p) => p.sent !== true && sent.get(p.key) !== p.at).map(item).filter(Boolean);

  async function mark(items) {
    for (const it of items) sent.set(it.book, it.at);
    await store.setSetting(SENT, { deviceId, at: sent });
  }

  async function sendAll() {
    await load();
    await writes;
    const items = unsent();
    for (let i = 0; i < items.length; i += BATCH) {
      const batch = items.slice(i, i + BATCH);
      try {
        await relay.call('posPut', { items: batch }, CALL);
        await mark(batch);
      } catch (e) {
        if (!REFUSED.has(e.code)) throw e;
        // 1件が断られても、ほかの本は送る
        for (const one of batch) {
          try {
            await relay.call('posPut', { items: [one] }, CALL);
            await mark([one]);
          } catch (error) {
            if (!REFUSED.has(error.code)) throw error;
          }
        }
      }
    }
  }

  const quietly = (value) => (e) => {
    if (PASSING.has(e.code)) return value;
    throw e;
  };

  // 送っている間にまた呼ばれたら、終わってからもう一度調べる
  function push() {
    if (!relay || offline()) return Promise.resolve();
    again = true;
    pushing ??= (async () => {
      try {
        while (again) {
          again = false;
          await sendAll();
        }
      } finally {
        pushing = null;
      }
    })().catch(quietly(undefined));
    return pushing;
  }

  async function receive() {
    await load();
    const answer = await relay.call('posGet', got.since === null ? {} : { since: got.since }, CALL);
    let changed = false;
    for (const p of answer.positions) {
      if (p.deviceId === deviceId || typeof p.book !== 'string' || !p.loc || !Number.isFinite(p.at) || !Number.isFinite(p.frac)) continue;
      if (!got.books.has(p.book)) got.books.set(p.book, new Map());
      const devices = got.books.get(p.book);
      const old = devices.get(p.deviceId);
      // 未来の時刻は、受け取った時刻にする。同じものがまた届いても、時刻を進めない
      const at = old?.raw === p.at ? old.at : Math.min(p.at, now());
      const entry = { place: p.loc, frac: p.frac, at, raw: p.at, name: String(p.name ?? '') };
      if (JSON.stringify(entry) === JSON.stringify(old)) continue;
      devices.set(p.deviceId, entry);
      changed = true;
    }
    got.since = answer.now;
    await store.setSetting(GOT, { deviceId, since: got.since, books: got.books });
    return changed;
  }

  function pull() {
    if (!relay || offline()) return Promise.resolve(false);
    pulling ??= receive().catch(quietly(false)).finally(() => { pulling = null; });
    return pulling;
  }

  const newest = (key) => [...(got.books.get(key)?.values() ?? [])].sort((a, b) => b.at - a.at)[0] ?? null;

  function other(key) {
    const found = newest(key);
    if (!found || found.at <= (own.get(key)?.at ?? -1)) return null;
    const { place, frac, at, name } = found;
    return { place, frac, at, name };
  }

  function latest() {
    return [...new Set([...own.keys(), ...got.books.keys()])].map((key) => {
      const { frac, at } = other(key) ?? own.get(key) ?? newest(key);
      return { key, frac, at };
    });
  }

  return { load, keep, mine: (key) => own.get(key) ?? null, push, pull, other, latest };
}
