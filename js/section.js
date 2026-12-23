// 章（spine の1ファイル）を、段落・式・図などの「かたまり」の並びにする。
//   openSection(book, s) → { s, path, count, newPage, weight(k), total, find(id), mark(k), render(k), words(k), note(id) }
// 章は画面につながっていない文書に読み込み、画面へ写すのは render() / note() で作る分だけ。
import { decodeText, parseSection, resolvePath, hasScheme, sanitize } from './epub.js';
import { imageSize } from './imagesize.js';
import { typeset } from './typeset.js';

const OPS_NS = 'http://www.idpf.org/2007/ops';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

// 掃除で丸ごと消える要素。かたまりに分ける前に外す（中の文字が本文にならないように）
const DROP = 'script, iframe, object, embed, form, link, meta, base, style, frame, frameset, applet, template, noscript, video, audio, source, track, input, button';
// 中身をたどる「箱」
const BOXES = new Set(['body', 'section', 'article', 'main', 'header', 'footer', 'center', 'div']);
// 1つでかたまりになる要素
const BLOCKS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'dl', 'table', 'pre', 'blockquote', 'figure', 'hr', 'aside',
  'nav', 'address', 'fieldset', 'details', 'summary', 'figcaption', 'li', 'dt', 'dd', 'tr', 'tbody', 'thead', 'tfoot', 'caption', 'menu', 'dialog']);
const BLOCK_INSIDE = 'p, div, section, article, ul, ol, dl, table, pre, blockquote, figure, aside, h1, h2, h3, h4, h5, h6, hr';
const CONTENT = 'img, svg, image, math, hr, table';
const MARK = /^bH?\d+$/;
// 番号が整数だけの見出し（3 …・第3章・Chapter 3）
const WHOLE_NUMBER = /^\s*(?:第\s*[0-9０-９一二三四五六七八九十]+\s*章|Chapter\s+\d+(?![.\d])|[0-9０-９]+(?![0-9０-９]|[.．][0-9０-９])[.．]?(?=\s|$))/i;

const typeOf = (el) => el.getAttributeNS(OPS_NS, 'type') || el.getAttribute('epub:type') || '';
const kindText = (el) => `${typeOf(el)} ${el.getAttribute('role') ?? ''}`;
const isNoteAside = (el) => el.localName === 'aside' && /footnote|rearnote|endnote/.test(kindText(el));
const isNoteBox = (el) => el.classList?.contains('footnotes') || /(^|\s)(footnotes|rearnotes)(\s|$)/.test(typeOf(el));
const within = (el, test) => {
  for (let e = el.parentElement; e; e = e.parentElement) if (test(e)) return true;
  return false;
};
// 自分も含めて探す
const all = (el, selector) => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)];
const idsIn = (el) => all(el, '[id]').map((e) => e.getAttribute('id'));
// 画面に出る中身があるか（hidden の付いた要素の中だけのものは数えない）
const hasContent = (el) => {
  if (el.hasAttribute('hidden')) return false;
  let shown = el;
  if (el.querySelector('[hidden]')) {
    shown = el.cloneNode(true);
    shown.querySelectorAll('[hidden]').forEach((e) => e.remove());
  }
  return shown.textContent.trim() !== '' || shown.matches(CONTENT) || shown.querySelector(CONTENT) !== null;
};

// ---------------------------------------------------------------- 注
// 同じ章の中からリンクされている注を、並びから外して返す（id → { el, kind }）
function takeNotes(body, path) {
  const links = new Map(); // このファイルの中の行き先 → リンク
  for (const a of body.querySelectorAll('a')) {
    const href = a.getAttribute('href') ?? a.getAttributeNS(XLINK_NS, 'href');
    if (!href || hasScheme(href)) continue;
    const to = resolvePath(path, href);
    if (to.path !== path || !to.anchor) continue;
    if (!links.has(to.anchor)) links.set(to.anchor, []);
    links.get(to.anchor).push(a);
  }
  const isCandidate = (el) => isNoteAside(el) || (el.localName === 'li' && within(el, isNoteBox));
  const candidates = [...body.getElementsByTagName('*')].filter((el) => isCandidate(el) && !within(el, isCandidate));
  const linked = [];
  for (const el of candidates) {
    const ids = idsIn(el);
    const from = ids.flatMap((id) => links.get(id) ?? []).filter((a) => !el.contains(a));
    if (from.length) linked.push({ el, ids, from });
  }
  const notes = new Map();
  const boxes = new Set();
  for (const { el, ids, from } of linked) {
    const has = (name) => from.some((a) => a.classList.contains(name));
    const kind = has('orig-ref') ? 'orig' : has('cite-ref') ? 'cite' : el.querySelector('.orig-label') ? 'orig' : 'note';
    for (let e = el.parentElement; e && e !== body; e = e.parentElement) if (isNoteBox(e)) boxes.add(e);
    el.remove();
    for (const id of ids) notes.set(id, { el, kind });
  }
  // 中身が無くなった箱には、区切りの線も残さない
  for (const box of boxes) {
    for (const list of box.querySelectorAll('ol, ul')) if (!list.firstElementChild) list.remove();
    if (!box.textContent.trim() && !box.querySelector('img, svg, math, table')) box.querySelectorAll('hr').forEach((hr) => hr.remove());
  }
  return notes;
}

// ---------------------------------------------------------------- かたまりに分ける
const isBox = (el) => {
  const name = el.localName;
  if (BOXES.has(name)) return !(name === 'div' && el.classList.contains('eq'));
  if (BLOCKS.has(name) || name === 'math' || name === 'svg' || name === 'ruby') return false;
  // 段落を包んでしまっている行内の要素（壊れた本）は、箱として外す
  return [...el.querySelectorAll(BLOCK_INSIDE)].some((c) => !c.closest('math, svg'));
};
const isBlock = (el) => BLOCKS.has(el.localName) || (el.localName === 'div')
  || (el.localName === 'math' && el.getAttribute('display') === 'block');

function split(body) {
  const chunks = []; // { el, ids }
  const hidden = []; // hidden の付いた要素（並びには入れない。注の小窓では引ける）
  let pending = [];
  let run = [];
  const emit = (el) => {
    if (!hasContent(el)) {
      pending.push(...idsIn(el));
      return;
    }
    chunks.push({ el, ids: [...pending, ...idsIn(el)] });
    pending = [];
  };
  const flush = () => {
    if (!run.length) return;
    const p = body.ownerDocument.createElement('p');
    p.append(...run);
    run = [];
    emit(p);
  };
  const walk = (box) => {
    for (const node of [...box.childNodes]) {
      if (node.nodeType === 3 || node.nodeType === 4) {
        if (run.length || /\S/.test(node.textContent)) run.push(node);
      } else if (node.nodeType !== 1) continue;
      else if (node.hasAttribute('hidden')) {
        hidden.push(node);
        pending.push(...idsIn(node));
      } else if (isBox(node)) {
        flush();
        if (node.getAttribute('id')) pending.push(node.getAttribute('id'));
        walk(node);
        flush();
      } else if (isBlock(node)) {
        flush();
        if (node.localName === 'math') {
          run.push(node);
          flush();
        } else emit(node);
      } else run.push(node);
    }
  };
  if (body.getAttribute('id')) pending.push(body.getAttribute('id'));
  walk(body);
  flush();
  return { chunks, hidden, rest: pending }; // rest：最後のかたまりより後ろにあった id
}

// ---------------------------------------------------------------- 重さと検索用の文字
// 読み（rt）・かっこ（rp）・数式の TeX を除いた文字
function visibleText(el) {
  if (['rt', 'rp', 'annotation', 'annotation-xml'].includes(el.localName)) return '';
  let out = '';
  for (const c of el.childNodes) {
    if (c.nodeType === 3 || c.nodeType === 4) out += c.textContent;
    else if (c.nodeType === 1) out += visibleText(c);
  }
  return out;
}

const length = (el) => el.textContent.replace(/\s+/g, '').length;

function weigh(el) {
  // 読み（rt・rp）と数式の TeX は字数に入れない
  let chars = length(el);
  for (const hidden of el.querySelectorAll('rt, rp, annotation, annotation-xml')) chars -= length(hidden);
  const eqs = all(el, 'math[display="block"]').length + all(el, 'div.eq').filter((d) => !d.querySelector('math[display="block"]')).length;
  let figures = all(el, 'figure').length;
  if (!figures && !chars && all(el, 'img, svg').length) figures = 1;
  return Math.max(1, chars + 30 * (eqs + figures) + 10 * all(el, 'tr').length);
}

function searchWords(el) {
  let text = '';
  const ruby = [];
  const visit = (node) => {
    const name = node.localName;
    if (name === 'rt') ruby.push(node.textContent.trim());
    if (['rt', 'rp', 'math', 'annotation'].includes(name) || (name === 'a' && node.matches('.footnote-ref, .orig-ref'))) return;
    const apart = BLOCKS.has(name) || name === 'br' || name === 'td' || name === 'th';
    if (apart) text += ' ';
    for (const c of node.childNodes) {
      if (c.nodeType === 3 || c.nodeType === 4) text += c.textContent;
      else if (c.nodeType === 1) visit(c);
    }
    if (apart) text += ' ';
  };
  visit(el);
  return { text: text.replace(/\s+/g, ' ').trim(), ruby };
}

// ---------------------------------------------------------------- 画面に写す前の準備
const sizeCache = new WeakMap(); // 本 → (src の場所 → 大きさ)

function pictureSize(book, path, src) {
  const data = /^\s*data:image\/[^;,]*;base64,(.*)$/is.exec(src);
  if (data) {
    try {
      return imageSize(Uint8Array.from(atob(data[1].replace(/\s+/g, '')), (c) => c.charCodeAt(0)));
    } catch {
      return null;
    }
  }
  if (!src || hasScheme(src)) return null;
  const file = resolvePath(path, src).path;
  if (!sizeCache.has(book)) sizeCache.set(book, new Map());
  const cache = sizeCache.get(book);
  if (!cache.has(file)) {
    let size = null;
    try {
      size = imageSize(book.read(file));
    } catch { /* 本の中に無い */ }
    cache.set(file, size);
  }
  return cache.get(file);
}

const linkKind = (a) => (a.classList.contains('orig-ref') ? 'orig'
  : a.classList.contains('cite-ref') ? 'cite'
    : /noteref|biblioref/.test(kindText(a)) ? 'note' : 'jump');

// source（章の文書の中の要素）の写しを作り、掃除と下ごしらえをして、画面の文書の要素にする
function prepare(book, path, source, before) {
  const doc = source.ownerDocument;
  const holder = doc.createElement('div'); // 掃除がかたまり自身にも効くように、入れ物に入れる
  holder.append(source.cloneNode(true));
  before?.(holder.firstElementChild);

  const sizes = [...holder.querySelectorAll('img')].map((img) => [img, pictureSize(book, path, img.getAttribute('src') ?? '')]);
  sanitize(holder, path, (p) => book.url(p));
  const el = holder.firstElementChild;
  if (!el) return document.createElement('div');

  for (const e of all(el, '*')) {
    for (const name of ['data-id', 'data-to', 'data-link']) e.removeAttribute(name);
    const id = e.getAttribute('id');
    if (id !== null && !e.parentElement?.closest('svg')) {
      e.setAttribute('data-id', id);
      e.removeAttribute('id');
    }
    if (e.localName === 'a') {
      const href = e.getAttribute('href') ?? e.getAttributeNS(XLINK_NS, 'href');
      if (href === null || hasScheme(href)) continue;
      const to = resolvePath(path, href);
      e.setAttribute('data-to', `${to.path}#${to.anchor}`);
      e.setAttribute('data-link', linkKind(e));
      e.removeAttribute('href');
      e.removeAttributeNS(XLINK_NS, 'href');
    } else if (e.namespaceURI === 'http://www.w3.org/1998/Math/MathML') e.removeAttribute('href');
  }
  // 画像は、届く前から場所の大きさが決まるようにする：元の幅・列の幅（book.css の max-width）・画面の高さの95% の小さい方
  for (const [img, size] of sizes) {
    if (!size || !el.parentNode || !(el === img || el.contains(img))) continue;
    img.setAttribute('width', size.width);
    img.setAttribute('height', size.height);
    img.style.width = `min(${size.width}px, calc(var(--page-height, 100vh) * ${(0.95 * size.width / size.height).toFixed(5)}))`;
    img.style.height = 'auto';
  }
  typeset(el);
  return document.importNode(el, true);
}

// 小窓には要らないもの（「戻る」と「原文」の見出し）
function trimNote(el) {
  for (const x of el.querySelectorAll('a.footnote-back, .orig-label')) {
    const space = x.classList.contains('orig-label') ? x.nextSibling : x.previousSibling;
    if (space?.nodeType === 3) space.textContent = x.classList.contains('orig-label') ? space.textContent.trimStart() : space.textContent.trimEnd();
    x.remove();
  }
}

// ---------------------------------------------------------------- 章
export function openSection(book, s) {
  const entry = book.spine[s];
  if (!entry) throw new Error(`その章はありません（${s}）。`);
  const path = entry.path;
  const doc = parseSection(decodeText(book.read(path)));
  const body = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
  body.querySelectorAll(DROP).forEach((e) => e.remove());
  const notes = takeNotes(body, path);
  const { chunks, hidden, rest } = split(body);
  const count = chunks.length;

  const where = new Map(); // id → かたまりの番号
  const marks = []; // かたまりごとの { id, after }
  let last = null; // 直前の目印 { id, k }
  chunks.forEach((chunk, k) => {
    for (const id of chunk.ids) if (!where.has(id)) where.set(id, k);
    const own = chunk.ids.filter((id) => MARK.test(id));
    marks.push(own.length ? { id: own[0], after: 0 } : last ? { id: last.id, after: k - last.k } : { id: '', after: 0 });
    if (own.length) last = { id: own[own.length - 1], k };
  });
  if (count) for (const id of rest) if (!where.has(id)) where.set(id, count - 1);

  const first = chunks[0]?.el;
  const newPage = !(first && /^h[3-6]$/.test(first.localName) && !WHOLE_NUMBER.test(visibleText(first)));

  const weights = new Array(count);
  const weight = (k) => (weights[k] ??= weigh(chunks[k].el));
  let total = null;
  let elements = null; // id → 要素（注の小窓で、並びに残っているものを引く）

  function note(id) {
    let found = notes.get(id);
    if (!found) {
      if (!elements) {
        elements = new Map();
        for (const root of [...chunks.map((c) => c.el), ...hidden]) for (const e of all(root, '[id]')) if (!elements.has(e.getAttribute('id'))) elements.set(e.getAttribute('id'), e);
      }
      const el = elements.get(id);
      if (!el) return null;
      const inRefs = (e) => e.classList.contains('refs') || /bibliography/.test(kindText(e));
      // 参考文献は cite、並びに残っている注は orig か note
      const kind = /(^|\s)endnote(\s|$)|biblioentry/.test(kindText(el)) && el.localName !== 'aside' || within(el, inRefs) ? 'cite'
        : isNoteAside(el) || (el.localName === 'li' && within(el, isNoteBox)) ? (el.querySelector('.orig-label') ? 'orig' : 'note')
          : null;
      if (!kind) return null;
      found = { el, kind };
    }
    const el = prepare(book, path, found.el, trimNote);
    const fragment = document.createDocumentFragment();
    if (el.localName === 'aside' || el.localName === 'li') fragment.append(...el.childNodes);
    else fragment.append(el);
    return { kind: found.kind, body: fragment };
  }

  return {
    s,
    path,
    count,
    newPage,
    weight,
    get total() {
      if (total === null) {
        total = 0;
        for (let k = 0; k < count; k++) total += weight(k);
      }
      return total;
    },
    find: (id) => where.get(id) ?? -1,
    mark: (k) => ({ ...marks[k] }),
    render: (k) => prepare(book, path, chunks[k].el),
    words: (k) => searchWords(chunks[k].el),
    note,
  };
}
