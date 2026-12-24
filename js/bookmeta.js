// 本の中から、本棚に出す情報を読む（ブラウザ用）。
//   readMeta(bytes) → { title, creators, lang, cover: Blob | null }。本が壊れていれば、日本語の理由の Error
//   coverImage(path, bytes) → 本の中の表紙を縮めた絵（JPEG の Blob）。絵として読めなければ null
import { openEpub } from './epub.js';

const WIDTH = 320;
// 翻訳の道具が題名の頭に付ける印
const MARKS = /^\s*(?:\[(?:JA1?|EN\+JA|ENJA|EN)\]\s*)+/i;
const TYPES = { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };

async function viaElement(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    return { image, width: image.naturalWidth, height: image.naturalHeight, done: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

async function picture(blob) {
  if (globalThis.createImageBitmap) {
    try {
      const image = await createImageBitmap(blob);
      return { image, width: image.width, height: image.height, done: () => image.close() };
    } catch { /* SVG などは、下のやり方で読む */ }
  }
  return viaElement(blob);
}

// OffscreenCanvas が無い（または2次元の絵を描けない）端末では、画面の canvas を使う
function canvasFor(width, height) {
  if (globalThis.OffscreenCanvas) {
    const canvas = new OffscreenCanvas(width, height);
    const pen = canvas.getContext('2d');
    if (pen && canvas.convertToBlob) return { pen, jpeg: () => canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 }) };
  }
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  return {
    pen: canvas.getContext('2d'),
    jpeg: () => new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85)),
  };
}

async function shrink(blob) {
  const source = await picture(blob);
  try {
    if (!source.width || !source.height) return null;
    const width = Math.min(WIDTH, source.width); // 小さい絵は広げない
    const height = Math.max(1, Math.round((source.height * width) / source.width));
    const { pen, jpeg } = canvasFor(width, height);
    pen.fillStyle = '#fff'; // JPEG は透けないので、透けた所は白にする
    pen.fillRect(0, 0, width, height);
    pen.drawImage(source.image, 0, 0, width, height);
    return await jpeg();
  } finally {
    source.done();
  }
}

export async function coverImage(path, bytes) {
  try {
    const type = TYPES[path.split('.').pop().toLowerCase()] ?? '';
    return await shrink(new Blob([bytes], { type }));
  } catch {
    return null;
  }
}

export async function readMeta(bytes) {
  const book = await openEpub(bytes);
  try {
    let cover = null;
    if (book.coverPath) {
      try {
        cover = await coverImage(book.coverPath, book.read(book.coverPath));
      } catch { /* 表紙が読めなくても、本は読める */ }
    }
    return { title: book.title.replace(MARKS, ''), creators: book.creators, lang: book.lang, cover };
  } finally {
    book.close();
  }
}
