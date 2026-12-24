// 本棚に並べる形を作る部品（計算だけ。画面も通信も持たない）。
//   splitName(name) → { stem, ver }
//   buildShelf({ files, saved, places, covers }) → [book]
//       files：中継の一覧（一覧が無いときは []）、saved：store.listBooks()、places：store.getPlaces()
//       covers：store.coverKeys() の Set（省けば空）
//   book = { key, shelf, title, creators, year, cover, coverId, added, readAt, frac, names,
//            versions: [{ ver, id, size, sha256, state, savedId? }] }
//       cover が true のとき、絵は store.getCover(coverId)。names はファイル名（検索用）。
//       savedId は、本棚で番号が変わった本の、端末に残っている古い分の番号（中身はこちらの番号で読む）。
//   sortBooks(books, by) / searchBooks(books, words) / shelvesOf(books)
//   sameContent(record, file)   端末の本が、本棚のものと同じ中身か
//   coverMarkOf(file) → 本棚の本の印（中身が変われば変わる）。表紙の保存の名前に使う
//   coverToFetch(book, files, covers) → 表紙を読みに行くファイル。要らなければ null

const VERSIONS = ['ja', 'enja', 'en', ''];
const SHELVES = ['論文', '書籍', '会社', 'その他'];
const KEY_MAX = 200; // 中継が読んだ位置の名前として受け付ける長さ
const japanese = new Intl.Collator('ja', { numeric: true });

export function splitName(name) {
  const base = String(name).replace(/\.epub$/i, '');
  const found = /^(.+)_(ja|enja|en)$/i.exec(base);
  return found ? { stem: found[1], ver: found[2].toLowerCase() } : { stem: base, ver: '' };
}

export function sameContent(record, file) {
  if (file.sha256) return String(record.sha256).toLowerCase() === file.sha256.toLowerCase();
  return record.size === file.size && (!record.modified || !file.modified || record.modified === file.modified);
}

export const coverMarkOf = (file) => `${file.id}:${file.sha256 || `${file.size}@${file.modified}`}`;

// 端末に1冊も無い作品で、先頭の版の表紙をまだ調べていないときだけ、そのファイル
export function coverToFetch(book, files, covers) {
  if (!book.versions.every((v) => v.state === 'cloud')) return null;
  const file = files.find((f) => f.id === book.versions[0].id);
  if (!file) return null;
  const mark = coverMarkOf(file);
  return covers.has(`cloud:${mark}`) || covers.has(`none:${mark}`) ? null : file;
}

// 長すぎる名前を切る（2文字で1字を表す所の真ん中では切らない）
const cut = (text, max) => text.slice(0, max).replace(/[\ud800-\udbff]$/, '');

const shelfRank = (shelf) => {
  const i = SHELVES.indexOf(shelf);
  return i < 0 ? SHELVES.length : i;
};
const byShelf = (a, b) => shelfRank(a) - shelfRank(b) || japanese.compare(a, b);

const text = (value) => (typeof value === 'string' ? value.trim() : '');
const people = (value) => (Array.isArray(value) ? value : [value]).map(text).filter(Boolean);
const time = (value) => {
  const ms = typeof value === 'number' ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

// 1つの版にいくつも候補があるときは、新しいものを使う
function newest(entries, when) {
  return [...entries].sort((a, b) => (when(b) ?? 0) - (when(a) ?? 0) || Number(!!b.record) - Number(!!a.record)
    || String((a.file ?? a.record).id).localeCompare(String((b.file ?? b.record).id)))[0];
}

function version(ver, entries, listed) {
  const onShelf = entries.filter((e) => e.file);
  if (!onShelf.length) {
    const { record } = newest(entries, (e) => e.record.savedAt);
    return {
      shown: { ver, id: record.id, size: record.size, sha256: record.sha256, state: listed ? 'gone' : 'saved' },
      file: null, record, name: record.name,
    };
  }
  const chosen = newest(onShelf, (e) => time(e.file.modified));
  const { file } = chosen;
  const shown = { ver, id: file.id, size: file.size, sha256: file.sha256, state: 'cloud' };
  let { record } = chosen;
  if (record) {
    shown.state = sameContent(record, file) ? 'saved' : 'update';
  } else {
    const older = entries.filter((e) => e.record);
    if (older.length) {
      record = newest(older, (e) => e.record.savedAt).record;
      shown.state = 'update';
      shown.savedId = record.id;
    }
  }
  return { shown, file, record: record ?? null, name: file.name };
}

function makeBook({ shelf, versions: groups }, listed, covers) {
  const found = VERSIONS.filter((v) => groups.has(v)).map((v) => version(v, groups.get(v), listed));
  // 送る側が付けた情報（一覧。本棚に無い本は、保存したときの控え）と、本の中から読んだ情報
  const sent = found.map((v) => (v.file ? v.file.meta : v.record.meta)).filter(Boolean);
  const inside = found.map((v) => v.record?.info).filter(Boolean);
  const first = (list, pick) => list.map(pick).find((x) => x?.length);
  const modified = found.map((v) => time(v.file ? v.file.modified : v.record.modified)).filter((t) => t !== null);
  const savedAt = found.map((v) => v.record?.savedAt).filter((t) => t !== undefined);
  // 表紙：端末の本の中の絵、無ければ本棚から読んで保存した絵
  const fromShelf = () => found.map((v) => v.file && `cloud:${coverMarkOf(v.file)}`).find((name) => covers.has(name));
  const coverId = found.find((v) => v.record?.info?.cover)?.record.id ?? fromShelf() ?? null;
  return {
    shelf,
    title: first(sent, (m) => text(m.title)) ?? first(inside, (m) => text(m.title)) ?? splitName(found[0].name).stem.replace(/_/g, ' '),
    creators: first(sent, (m) => people(m.creators ?? [])) ?? first(inside, (m) => people(m.creators ?? [])) ?? [],
    year: sent.find((m) => m.year)?.year ?? null,
    cover: coverId !== null,
    coverId,
    added: modified.length ? Math.max(...modified) : savedAt.length ? Math.max(...savedAt) : 0,
    names: [...new Set(found.map((v) => v.name))],
    versions: found.map((v) => v.shown),
  };
}

export function buildShelf({ files, saved = [], places = [], covers = new Set() } = {}) {
  const onShelf = files ?? [];
  const listed = onShelf.length > 0; // 一覧が無いときは「本棚から消えた」とは言えない
  const records = new Map(saved.map((r) => [r.id, r]));
  const groups = new Map();
  const add = (shelf, base, ver, entry) => {
    const at = JSON.stringify([shelf, base]);
    if (!groups.has(at)) groups.set(at, { shelf, base, versions: new Map() });
    const { versions } = groups.get(at);
    if (!versions.has(ver)) versions.set(ver, []);
    versions.get(ver).push(entry);
  };
  const matched = new Set();
  for (const file of onShelf) {
    const { stem, ver } = splitName(file.name);
    const record = records.get(file.id);
    if (record) matched.add(file.id);
    add(file.shelf ?? '', cut(file.props?.book || stem, KEY_MAX), ver, { file, record });
  }
  for (const record of saved) {
    if (matched.has(record.id)) continue;
    const { stem, ver } = splitName(record.name);
    add(record.shelf ?? '', cut(record.book || stem, KEY_MAX), ver, { file: null, record });
  }

  const at = new Map(places.map((p) => [p.key, p]));
  const used = new Set();
  // 一覧の並びに左右されず、どの端末でも同じ名前になるように、棚の順で決める
  return [...groups.values()]
    .sort((a, b) => byShelf(a.shelf, b.shelf) || (a.base < b.base ? -1 : a.base > b.base ? 1 : 0))
    .map((group) => {
      let key = group.base;
      for (let n = 1; used.has(key); n++) {
        const tail = ` [${group.shelf || '本棚'}]${n > 1 ? ` ${n}` : ''}`;
        key = cut(group.base, KEY_MAX - tail.length) + tail;
      }
      used.add(key);
      const place = at.get(key);
      return { key, ...makeBook(group, listed, covers), readAt: place?.at ?? null, frac: place?.frac ?? null };
    });
}

const byTitle = (a, b) => japanese.compare(a.title, b.title) || japanese.compare(a.key, b.key);
const byAdded = (a, b) => b.added - a.added || byTitle(a, b);
const byRead = (a, b) => {
  if (a.readAt === null || b.readAt === null) return Number(a.readAt === null) - Number(b.readAt === null) || byAdded(a, b);
  return b.readAt - a.readAt || byAdded(a, b);
};

export function sortBooks(books, by) {
  return [...books].sort({ added: byAdded, title: byTitle }[by] ?? byRead);
}

const plain = (value) => String(value).normalize('NFKC').toLowerCase();

export function searchBooks(books, words) {
  const wanted = plain(words ?? '').split(/\s+/).filter(Boolean);
  return books.filter((book) => {
    // 項目をまたいで当たらないように、改行で区切る
    const all = [book.title, ...book.creators, ...book.names].map((v) => plain(v).replace(/\s+/g, '')).join('\n');
    return wanted.every((word) => all.includes(word));
  });
}

export function shelvesOf(books) {
  return [...new Set(books.map((b) => b.shelf).filter(Boolean))].sort(byShelf);
}
