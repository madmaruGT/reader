// 画像ファイルの中身（先頭）から、縦横の大きさを読む。PNG・JPEG・GIF・WebP・SVG。
//   imageSize(bytes) → { width, height } | null
// JPEG の向きの指定（EXIF）は、ブラウザが見せる向きに合わせて縦横を入れ替える。

const size = (width, height) => (width > 0 && height > 0 ? { width, height } : null);

// EXIF の中から、向き（1〜8）を読む。分からなければ 1
function orientation(view, start, length) {
  if (length < 14 || view.getUint32(start) !== 0x45786966) return 1; // "Exif"
  const tiff = start + 6;
  const little = view.getUint16(tiff) === 0x4949;
  const u16 = (p) => view.getUint16(p, little);
  const u32 = (p) => view.getUint32(p, little);
  const ifd = tiff + u32(tiff + 4);
  const end = start + length;
  if (ifd + 2 > end) return 1;
  const count = u16(ifd);
  for (let i = 0; i < count; i++) {
    const p = ifd + 2 + i * 12;
    if (p + 12 > end) break;
    if (u16(p) === 0x0112) return u16(p + 8);
  }
  return 1;
}

function jpeg(view) {
  let turned = false;
  let p = 2;
  while (p + 4 <= view.byteLength) {
    if (view.getUint8(p) !== 0xff) { p++; continue; }
    const marker = view.getUint8(p + 1);
    if (marker === 0xff) { p++; continue; }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) { p += 2; continue; }
    const length = view.getUint16(p + 2);
    if (marker === 0xe1) turned = turned || orientation(view, p + 4, Math.min(length - 2, view.byteLength - p - 4)) >= 5;
    // SOF（C4・C8・CC は違う）
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (p + 9 > view.byteLength) return null;
      const h = view.getUint16(p + 5);
      const w = view.getUint16(p + 7);
      return turned ? size(h, w) : size(w, h);
    }
    p += 2 + length;
  }
  return null;
}

function webp(view) {
  if (view.byteLength < 30) return null;
  const kind = view.getUint32(12);
  if (kind === 0x56503820) return size(view.getUint16(26, true) & 0x3fff, view.getUint16(28, true) & 0x3fff); // VP8
  if (kind === 0x5650384c) { // VP8L
    const bits = view.getUint32(21, true);
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (kind === 0x56503858) { // VP8X
    const u24 = (p) => view.getUint16(p, true) + (view.getUint8(p + 2) << 16);
    return size(u24(24) + 1, u24(27) + 1);
  }
  return null;
}

const UNITS = { '': 1, px: 1, pt: 96 / 72, pc: 16, in: 96, cm: 96 / 2.54, mm: 96 / 25.4, q: 96 / 101.6 };

function svg(text) {
  const tag = /<svg\b(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(text)?.[0];
  if (!tag) return null;
  const attr = (name) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1].trim();
  const length = (v) => {
    const m = /^([0-9.]+)\s*([a-z]*)$/i.exec(v ?? '');
    const unit = m && UNITS[m[2].toLowerCase()];
    return unit ? Number(m[1]) * unit : 0;
  };
  const w = length(attr('width'));
  const h = length(attr('height'));
  const box = (attr('viewBox') ?? '').split(/[\s,]+/).map(Number);
  const ratio = box.length === 4 && box[2] > 0 && box[3] > 0 ? box[3] / box[2] : 0;
  if (w && h) return size(Math.round(w), Math.round(h));
  if (ratio && w) return size(Math.round(w), Math.round(w * ratio));
  if (ratio && h) return size(Math.round(h / ratio), Math.round(h));
  if (ratio) return size(Math.round(box[2]), Math.round(box[3]));
  return null;
}

export function imageSize(bytes) {
  if (!bytes || bytes.length < 10) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const first = view.getUint32(0);
  if (first === 0x89504e47 && bytes.length >= 24) return size(view.getUint32(16), view.getUint32(20));
  if (first === 0x47494638) return size(view.getUint16(6, true), view.getUint16(8, true));
  if (view.getUint16(0) === 0xffd8) return jpeg(view);
  if (first === 0x52494646 && bytes.length >= 16 && view.getUint32(8) === 0x57454250) return webp(view);
  const head = new TextDecoder().decode(bytes.subarray(0, 4096));
  return head.includes('<svg') ? svg(head) : null;
}
