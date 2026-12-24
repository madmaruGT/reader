// EPUB を開く部品。
//   openEpub(bytes) → Book { title, creators, lang, identifier, spine, toc, coverPath, fontFaces,
//                            navPath, read(path), url(path), sizes, section(i), close() }
//   opfPathOf(container.xml の文字) → 本の情報（OPF）の場所か null ／ coverPathOf(OPF の文字, その場所) → 表紙の場所か null
// 題名や目次を読むところは画面がなくても動く（自前の小さな XML 読み取り）。section() と埋め込みフォントはブラウザだけ。
import { unzipSync } from '../vendor/fflate/fflate.js';

const BROKEN = 'ファイルが途中で切れているか、壊れています。もう一度受け取ってください。';
const NOT_EPUB = 'これは EPUB ではありません。EPUB（.epub）の本を選んでください。';
const OPS_NS = 'http://www.idpf.org/2007/ops';

// ------------------------------------------------------------------ 小さな XML 読み取り
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decodeEntities = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e] ?? m;
  const n = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return n <= 0x10ffff ? String.fromCodePoint(n) : m;
});
const local = (name) => name.slice(name.indexOf(':') + 1);

// 要素は { name（接頭辞なし）, attrs, children: [要素か文字列] }。閉じ忘れがあっても読み進める。
function parseXml(src) {
  const root = { name: '', attrs: {}, children: [] };
  const stack = [root];
  const token = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<[?!][^>]*>|<\/\s*([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)[^>]*?(\/?)>|([^<]+)/g;
  for (let m; (m = token.exec(src));) {
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.children.push(m[1]);
    else if (m[2] !== undefined) {
      const i = stack.map((e) => e.name).lastIndexOf(local(m[2]));
      if (i > 0) stack.length = i;
    } else if (m[3] !== undefined) {
      const attrs = {};
      for (const a of m[4].matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
        attrs[a[1]] = decodeEntities(a[2] ?? a[3]);
      }
      const el = { name: local(m[3]), attrs, children: [] };
      top.children.push(el);
      if (!m[5]) stack.push(el);
    } else if (m[6] !== undefined) top.children.push(decodeEntities(m[6]));
  }
  return root;
}
const elements = (el) => el.children.filter((c) => typeof c !== 'string');
function* walk(el) {
  for (const c of elements(el)) {
    yield c;
    yield* walk(c);
  }
}
const find = (el, name) => [...walk(el)].filter((e) => e.name === name);
// 表示する文字（数式の元の TeX は混ぜない）
const textOf = (el) => (typeof el === 'string' ? el : el.name === 'annotation' ? '' : el.children.map(textOf).join(''));
const squash = (s) => s.replace(/[ \t\r\n]+/g, ' ').trim();

// ------------------------------------------------------------------ 場所（パス）
const safeDecode = (s) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
export const hasScheme = (url) => /^\s*(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(url);

// base（ファイルの場所）から見た href を、ZIP の中の場所にする
export function resolvePath(base, href) {
  const [raw, anchor = ''] = href.split('#');
  const file = safeDecode(raw.split('?')[0]);
  if (!file) return { path: base, anchor: safeDecode(anchor) };
  const parts = file.startsWith('/') ? [] : base.split('/').slice(0, -1);
  for (const p of file.split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return { path: parts.join('/'), anchor: safeDecode(anchor) };
}

export function decodeText(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  return new TextDecoder('utf-8').decode(bytes);
}

// ------------------------------------------------------------------ ZIP
function openZip(bytes) {
  const names = new Map(); // 使う名前 → ZIP の中の名前
  const sizes = new Map(); // ZIP の中の名前 → 元の大きさ（目録の値）
  try {
    unzipSync(bytes, {
      filter: (f) => {
        names.set(f.name, f.name);
        sizes.set(f.name, f.originalSize);
        // 文字コードの印が無い ZIP の日本語名は、1文字=1バイトで読まれるので、読み直した名前でも引けるようにする
        if (/[\u0080-\u00ff]/.test(f.name) && !/[^\u0000-\u00ff]/.test(f.name)) {
          try {
            const alias = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(f.name, (c) => c.charCodeAt(0)));
            names.set(alias, f.name);
          } catch { /* UTF-8 でなければそのまま */ }
        }
        return false;
      },
    });
  } catch {
    throw new Error(BROKEN);
  }
  const read = (path) => {
    const real = names.get(path);
    if (real === undefined) throw new Error(`本の中にファイルがありません：${path}`);
    try {
      return unzipSync(bytes, { filter: (f) => f.name === real })[real];
    } catch {
      throw new Error(BROKEN);
    }
  };
  return { has: (p) => names.has(p), read, size: (p) => sizes.get(names.get(p)) ?? 0 };
}

// ------------------------------------------------------------------ 本の情報
const rootfileOf = (container) => find(container, 'rootfile')[0]?.attrs['full-path'];
const metadataOf = (opf) => find(opf, 'metadata')[0] ?? opf;

function manifestOf(opf, opfPath) {
  const manifest = new Map();
  for (const item of find(find(opf, 'manifest')[0] ?? opf, 'item')) {
    if (!item.attrs.href) continue;
    manifest.set(item.attrs.id, {
      path: resolvePath(opfPath, item.attrs.href).path,
      type: item.attrs['media-type'] ?? '',
      properties: (item.attrs.properties ?? '').split(/\s+/),
    });
  }
  return manifest;
}

// 表紙の項目（本の中にあるかは、呼ぶ側で確かめる）
function coverItem(opf, manifest) {
  const coverId = find(metadataOf(opf), 'meta').find((m) => m.attrs.name === 'cover')?.attrs.content;
  return [...manifest.values()].find((i) => i.properties.includes('cover-image')) ?? manifest.get(coverId);
}

export const opfPathOf = (containerText) => rootfileOf(parseXml(containerText)) ?? null;

export function coverPathOf(opfText, opfPath) {
  const opf = parseXml(opfText);
  return coverItem(opf, manifestOf(opf, opfPath))?.path ?? null;
}

function readPackage(zip) {
  if (!zip.has('META-INF/container.xml')) throw new Error(NOT_EPUB);
  const xml = (p) => parseXml(decodeText(zip.read(p)));
  const opfPath = rootfileOf(xml('META-INF/container.xml'));
  if (!opfPath || !zip.has(opfPath)) throw new Error('この EPUB には本の情報のファイルがありません。壊れているか、EPUB の作り方が正しくありません。');
  const opf = xml(opfPath);
  const metadata = metadataOf(opf);
  const metaText = (name) => find(metadata, name).map((e) => squash(textOf(e))).filter(Boolean);

  const manifest = manifestOf(opf, opfPath);
  const spineEl = find(opf, 'spine')[0];
  const spine = spineEl
    ? find(spineEl, 'itemref').map((r) => manifest.get(r.attrs.idref)).filter((i) => i && zip.has(i.path)).map((i) => ({ path: i.path }))
    : [];
  if (!spine.length) throw new Error('この EPUB には読める章がありません。壊れている可能性があります。');

  const identifiers = find(metadata, 'identifier');
  const uid = find(opf, 'package')[0]?.attrs['unique-identifier'];
  const identifier = identifiers.find((e) => e.attrs.id === uid) ?? identifiers[0];

  const items = [...manifest.values()];
  const cover = coverItem(opf, manifest);

  const nav = items.find((i) => i.properties.includes('nav') && zip.has(i.path));
  let toc = nav ? readNav(nav.path, xml(nav.path)) : [];
  if (!toc.length) {
    const ncx = manifest.get(spineEl?.attrs.toc) ?? items.find((i) => i.type === 'application/x-dtbncx+xml');
    if (ncx && zip.has(ncx.path)) toc = readNcx(ncx.path, xml(ncx.path));
  }

  const fontFaces = [];
  for (const css of items.filter((i) => i.type === 'text/css' && zip.has(i.path))) {
    fontFaces.push(...readFontFaces(css.path, decodeText(zip.read(css.path))).filter((f) => zip.has(f.path)));
  }

  return {
    title: metaText('title')[0] ?? '',
    creators: metaText('creator'),
    lang: metaText('language')[0] ?? '',
    identifier: identifier ? squash(textOf(identifier)) : '',
    spine,
    toc,
    navPath: nav?.path ?? null,
    coverPath: cover && zip.has(cover.path) ? cover.path : null,
    fontFaces,
    types: new Map(items.map((i) => [i.path, i.type])),
  };
}

function readNav(path, doc) {
  const navs = find(doc, 'nav');
  const nav = navs.find((n) => /\btoc\b/.test(n.attrs['epub:type'] ?? n.attrs.type ?? '')) ?? navs[0];
  const out = [];
  const list = (ol, depth) => {
    for (const li of elements(ol).filter((e) => e.name === 'li')) {
      const head = elements(li).find((e) => e.name === 'a' || e.name === 'span');
      if (head) {
        const to = head.attrs.href ? resolvePath(path, head.attrs.href) : { path: null, anchor: '' };
        out.push({ label: squash(textOf(head)), path: to.path, anchor: to.anchor, depth });
      }
      for (const sub of elements(li).filter((e) => e.name === 'ol')) list(sub, depth + 1);
    }
  };
  const top = nav && find(nav, 'ol')[0];
  if (top) list(top, 0);
  return out;
}

function readNcx(path, doc) {
  const out = [];
  const points = (el, depth) => {
    for (const p of elements(el).filter((e) => e.name === 'navPoint')) {
      const label = elements(p).find((e) => e.name === 'navLabel');
      const src = elements(p).find((e) => e.name === 'content')?.attrs.src;
      if (label && src) out.push({ label: squash(textOf(label)), ...resolvePath(path, src), depth });
      points(p, depth + 1);
    }
  };
  const map = find(doc, 'navMap')[0];
  if (map) points(map, 0);
  return out;
}

function readFontFaces(cssPath, css) {
  const faces = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const body = m[1];
    const prop = (name) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`, 'i').exec(body)?.[1].trim();
    const family = prop('font-family')?.replace(/^["']|["']$/g, '');
    const url = [...body.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]*))\s*\)/g)].map((u) => u[1] ?? u[2] ?? u[3]).find((u) => !hasScheme(u));
    if (family && url) {
      faces.push({ family, path: resolvePath(cssPath, url).path, weight: prop('font-weight') ?? 'normal', style: prop('font-style') ?? 'normal' });
    }
  }
  return faces;
}

// ------------------------------------------------------------------ 章の中身（ブラウザだけ）
const REMOVE = new Set(['script', 'iframe', 'object', 'embed', 'form', 'link', 'meta', 'base', 'style', 'frame', 'frameset', 'applet', 'template', 'noscript']);
const MEDIA = new Set(['video', 'audio']);
const URL_ATTRS = new Set(['href', 'src', 'action', 'formaction', 'data', 'poster', 'background', 'from', 'to', 'values']);
const isScriptUrl = (v) => /^(?:javascript|vbscript|data:text\/html)/i.test(v.replace(/[\u0000-\u0020]+/g, ''));

export function parseSection(source) {
  const xml = new DOMParser().parseFromString(source, 'application/xhtml+xml');
  if (!xml.getElementsByTagName('parsererror').length && xml.documentElement) return xml;
  // 壊れた XML は HTML として読む。HTML では <span/> が閉じないので、先に閉じタグを足す
  const fixed = source.replace(/<(?!(?:area|br|col|hr|img|input|source|track|wbr|math|svg|m\w+|path|rect|circle|use|image|ellipse|line|polygon|polyline)\b)([A-Za-z][\w-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*\/>/g, '<$1$2></$1>');
  return new DOMParser().parseFromString(fixed, 'text/html');
}

function placeholder(doc, message) {
  const span = doc.createElement('span');
  span.className = 'book-missing';
  span.textContent = message;
  return span;
}

export function sanitize(body, path, blobFor) {
  const doc = body.ownerDocument;
  const all = [...body.getElementsByTagName('*')];
  for (const el of all) {
    const name = el.localName.toLowerCase();
    if (REMOVE.has(name) || MEDIA.has(name) || name === 'source' || name === 'track'
        || ((name === 'animate' || name === 'set') && /href/i.test(el.getAttribute('attributeName') ?? ''))) {
      el.remove();
      continue;
    }
    for (const attr of [...el.attributes]) {
      const a = attr.localName.toLowerCase();
      if (a.startsWith('on') || a === 'srcset' || a === 'ping' || (URL_ATTRS.has(a) && isScriptUrl(attr.value))
          || (a === 'style' && /url|image-set|expression|@|\\|position/i.test(attr.value))) {
        el.removeAttributeNode(attr);
      }
    }
    // 注の中身に目印を付ける（book.css で本文の途中に出さない）
    const type = el.getAttributeNS(OPS_NS, 'type') || el.getAttribute('epub:type') || '';
    const role = el.getAttribute('role') || '';
    if (name === 'aside' && /footnote|rearnote|endnote/.test(`${type} ${role}`)) el.setAttribute('data-note', 'note');
    else if (/(^|\s)footnotes(\s|$)/.test(type)) el.setAttribute('data-note', 'list');

    if (name === 'img') {
      const src = el.getAttribute('src') ?? '';
      if (/^\s*data:image\//i.test(src)) continue;
      if (hasScheme(src)) el.replaceWith(placeholder(doc, '［外部の画像］'));
      else {
        const url = blobFor(resolvePath(path, src).path);
        if (url) el.setAttribute('src', url);
        else el.replaceWith(placeholder(doc, '［画像が見つかりません］'));
      }
    } else if (name === 'image' || name === 'use' || name === 'feimage') {
      for (const attr of [...el.attributes].filter((x) => x.localName === 'href')) {
        if (attr.value.startsWith('#')) continue;
        const url = name === 'use' || hasScheme(attr.value) ? null : blobFor(resolvePath(path, attr.value).path);
        if (url) attr.value = url;
        else el.removeAttributeNode(attr);
      }
    } else if (name === 'input' || name === 'button') {
      el.remove();
    } else if (name === 'a') {
      const href = el.getAttribute('href') ?? '';
      if (hasScheme(href)) {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    }
  }
}

// ------------------------------------------------------------------ 本
export async function openEpub(bytes) {
  if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
  if (bytes.length === 0) throw new Error('ファイルが空です（0バイト）。もう一度受け取ってください。');
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error(NOT_EPUB);
  const zip = openZip(bytes);
  const { types, ...info } = readPackage(zip);

  const urls = new Map();
  const fonts = [];
  let closed = false;

  const blobFor = (path) => {
    if (!zip.has(path)) return null;
    if (!urls.has(path)) {
      const ext = path.split('.').pop().toLowerCase();
      const type = types.get(path) || { svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }[ext] || '';
      urls.set(path, URL.createObjectURL(new Blob([zip.read(path)], { type })));
    }
    return urls.get(path);
  };

  const book = {
    ...info,
    read: (path) => zip.read(path),
    url: (path) => (closed ? null : blobFor(path)),
    sizes: info.spine.map((s) => zip.size(s.path)),
    section(i) {
      if (closed) throw new Error('この本はもう閉じています。');
      const entry = info.spine[i];
      if (!entry) throw new Error(`その章はありません（${i}）。`);
      const doc = parseSection(decodeText(zip.read(entry.path)));
      const body = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
      sanitize(body, entry.path, blobFor);
      const root = document.createDocumentFragment();
      for (const child of [...body.childNodes]) root.appendChild(document.importNode(child, true));
      return { root, path: entry.path };
    },
    close() {
      closed = true;
      for (const url of urls.values()) URL.revokeObjectURL(url);
      urls.clear();
      for (const f of fonts) document.fonts.delete(f);
      fonts.length = 0;
    },
  };

  if (typeof FontFace !== 'undefined') {
    await Promise.all(info.fontFaces.map(async (f) => {
      try {
        const face = new FontFace(f.family, zip.read(f.path), { weight: f.weight, style: f.style });
        document.fonts.add(face);
        fonts.push(face);
        await face.load();
      } catch (e) {
        console.warn(`本に入っているフォントを読めませんでした（${f.family}）`, e);
      }
    }));
  }
  return book;
}
