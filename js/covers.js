// 本を丸ごと受け取らずに、表紙の部分だけを読む（画面を使わないので、Node でも動く）。
//   readCover(relay, file, { signal }) → { path, bytes }。表紙が無い・読めない形なら null
//       file は中継の一覧の1件。通信の失敗・中止・中身が変わったときは RelayError。
// EPUB は ZIP なので、終わりにある目録を読むと、必要なファイルの場所が分かる。
import { inflateSync } from '../vendor/fflate/fflate.js';
import { RelayError } from './relay.js';
import { opfPathOf, coverPathOf, decodeText } from './epub.js';

const TAIL = 128 * 1024;          // 最初に受け取る、本の終わりの部分
const CHUNK = 4 * 1024 * 1024;    // 1回の要求で受け取れる大きさ
const MAX_DIRECTORY = 4 * 1024 * 1024;
const MAX_PACKED = 4 * 1024 * 1024;   // 圧縮した大きさの上限
const MAX_PLAIN = 30 * 1024 * 1024;   // 解いた大きさの上限
const EXTRA = 128 * 1024;             // ファイルの前後に付く情報の分の余裕

const viewOf = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);

// 名前：UTF-8 として読めなければ、1文字=1バイト
function nameOf(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return String.fromCharCode(...bytes);
  }
}

// 本の終わりの部分から、目録の場所を読む。読めない形（zip64 を含む）は null
function endOf(tail, tailAt) {
  const view = viewOf(tail);
  for (let p = tail.length - 22; p >= 0; p--) {
    if (view.getUint32(p, true) !== 0x06054b50 || p + 22 + view.getUint16(p + 20, true) !== tail.length) continue;
    const count = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 12, true);
    const at = view.getUint32(p + 16, true);
    if (view.getUint32(p + 4, true) !== 0 || count === 0xffff || size > MAX_DIRECTORY || at + size > tailAt + p) return null;
    return { count, size, at };
  }
  return null;
}

// 目録 → 名前 → { method, packed, plain, at, end }。end は次のファイルの頭（最後は目録の頭）
function entriesOf(directory, { count, at: directoryAt }) {
  const view = viewOf(directory);
  const entries = new Map();
  const heads = [directoryAt];
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > directory.length || view.getUint32(p, true) !== 0x02014b50) return null;
    const length = view.getUint16(p + 28, true);
    const next = p + 46 + length + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    if (next > directory.length) return null;
    const at = view.getUint32(p + 42, true);
    if (at >= directoryAt) return null;
    entries.set(nameOf(directory.subarray(p + 46, p + 46 + length)), {
      method: view.getUint16(p + 10, true),
      packed: view.getUint32(p + 20, true),
      plain: view.getUint32(p + 24, true),
      at,
    });
    heads.push(at);
    p = next;
  }
  heads.sort((a, b) => a - b);
  const after = new Map(heads.map((head, i) => [head, heads[i + 1]]));
  for (const entry of entries.values()) entry.end = after.get(entry.at) ?? directoryAt;
  return entries;
}

export async function readCover(relay, file, { signal } = {}) {
  const size = file.size;
  if (!Number.isInteger(size) || size < 22) return null;
  const held = []; // 受け取った範囲 { at, bytes }

  async function range(at, length) {
    const found = held.find((h) => h.at <= at && at + length <= h.at + h.bytes.length);
    if (found) return found.bytes.subarray(at - found.at, at - found.at + length);
    const bytes = new Uint8Array(length);
    try {
      for (let done = 0; done < length; done += CHUNK) {
        bytes.set(await relay.part(file, at + done, Math.min(CHUNK, length - done), { signal }), done);
      }
    } catch (e) {
      // 一覧の後で本が小さくなると、中継は「範囲が大きさを超えた」と返すことがある
      if (e.code === 'bad_request') throw new RelayError('sha_mismatch', '本棚の本が更新された可能性があります。');
      throw e;
    }
    held.push({ at, bytes });
    return bytes;
  }

  const tailAt = Math.max(0, size - TAIL);
  const end = endOf(await range(tailAt, size - tailAt), tailAt);
  if (!end) return null;
  const entries = entriesOf(await range(end.at, end.size), end);
  if (!entries) return null;

  async function extract(name) {
    const entry = entries.get(name);
    if (!entry || (entry.method !== 0 && entry.method !== 8) || entry.packed > MAX_PACKED || entry.plain > MAX_PLAIN) return null;
    const length = entry.end - entry.at;
    if (length < 30 + entry.packed || length > MAX_PACKED + EXTRA) return null;
    const bytes = await range(entry.at, length);
    const view = viewOf(bytes);
    if (view.getUint32(0, true) !== 0x04034b50) return null;
    const start = 30 + view.getUint16(26, true) + view.getUint16(28, true);
    if (start + entry.packed > length) return null;
    const packed = bytes.subarray(start, start + entry.packed);
    if (entry.method === 0) return packed.slice();
    try {
      return inflateSync(packed, { out: new Uint8Array(entry.plain) });
    } catch {
      return null;
    }
  }

  const packages = [...entries.keys()].filter((name) => /\.opf$/i.test(name));
  let opfPath = packages.length === 1 ? packages[0] : null;
  if (!opfPath) {
    const container = await extract('META-INF/container.xml');
    opfPath = container && opfPathOf(decodeText(container));
  }
  const opf = opfPath && await extract(opfPath);
  const path = opf && coverPathOf(decodeText(opf), opfPath);
  const bytes = path && await extract(path);
  return bytes ? { path, bytes } : null;
}
