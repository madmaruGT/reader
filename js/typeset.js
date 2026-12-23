// 本文の下ごしらえ。画面に入れる前の要素を、大きさを測らずに整える。
//   typeset(el) → el
// 見出しの番号と題名を分ける／図表の説明の太字／表の見出し行の印／行の途中の数式を分ける／
// 行の頭に「、」「。」や ⓘ だけが来ないようにする。数式の元の TeX（annotation）は外す。
// 本の文字は変えない（要素を足すだけ。annotation は画面に出ない文字）。

// 自分も含めて探す
const all = (el, selector) => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)];
const make = (doc, tag, className) => {
  const el = doc.createElement(tag);
  el.className = className;
  return el;
};

// ---------------------------------------------------------------- 見出し・説明・表
function numberHeadings(root) {
  for (const h of all(root, 'h1, h2, h3, h4, h5, h6')) {
    const first = h.firstChild;
    const m = first?.nodeType === 3 && /^\s*(\d+(?:\.\d+)*|[A-Z](?:\.\d+)+)\s+/.exec(first.textContent);
    if (!m) continue;
    const doc = h.ownerDocument;
    const num = make(doc, 'span', 'num');
    num.textContent = m[0];
    first.textContent = first.textContent.slice(m[0].length);
    const title = make(doc, 'span', 'title');
    title.append(...h.childNodes);
    h.append(num, title);
    h.classList.add('numbered');
  }
}

// 図・表の説明：太字は「図 3.13」「表 2」だけにする（後ろの「:」は外へ出す）
function captions(root) {
  for (const c of all(root, 'small.caption')) {
    const strong = c.firstElementChild;
    if (strong?.localName !== 'strong') continue;
    const last = strong.lastChild;
    const m = last?.nodeType === 3 && /[:：.]\s*$/.exec(last.textContent);
    if (m) {
      last.textContent = last.textContent.slice(0, m.index);
      strong.after(m[0]);
    }
  }
}

// 表の見出し行：thead、無ければ先頭から「左端が空の行」、それも無ければ1行目
function headerRows(root) {
  for (const table of all(root, 'table')) {
    const rows = [...table.querySelectorAll('tr')].filter((r) => r.closest('table') === table);
    if (!rows.length) continue;
    let n = rows.filter((r) => r.parentElement.localName === 'thead').length;
    if (!n) while (n < rows.length - 1 && !rows[n].firstElementChild?.textContent.trim()) n++;
    n ||= 1;
    rows.slice(0, n).forEach((r) => r.classList.add('hdr'));
    rows[n - 1].classList.add('hdr-last');
  }
}

// ---------------------------------------------------------------- 数式を分ける
const RELATIONS = new Set('=≠≈≃≅∼≡∝<>≤≥≪≫→←⇒⇔∈⊂⊆');
const PLUS_MINUS = new Set('+−');
const OPENERS = new Set('([{⟨⌊⌈');
const CLOSERS = new Set(')]}⟩⌋⌉');
const BARS = new Set('|‖∣∥');
const TERM_MARKS = new Set(['!', '′', '″', '%', '⋯', '…', '∞']); // mo でも「項」として扱う

const isMo = (el) => el.localName === 'mo';
const moText = (el) => el.textContent.trim();

// かっこの外にある、分けてよい記号の位置（その記号の後ろで分ける。先頭と最後は除く）
function cutPoints(items) {
  let depth = 0;
  const out = [];
  items.forEach((el, i) => {
    if (!isMo(el)) return;
    const t = moText(el);
    const form = el.getAttribute('form');
    if (OPENERS.has(t) || (BARS.has(t) && form === 'prefix')) depth++;
    else if (CLOSERS.has(t) || (BARS.has(t) && form === 'postfix')) depth--;
    else if (depth === 0 && i > 0 && i < items.length - 1) {
      if (RELATIONS.has(t)) {
        // 関係の記号が続くとき（:= や ≤≥ など）は、まとめた後ろだけ
        if (!(isMo(items[i + 1]) && RELATIONS.has(moText(items[i + 1])))) out.push(i + 1);
      } else if (PLUS_MINUS.has(t) && form !== 'prefix') {
        const prev = items[i - 1]; // 前に項があるときだけ（符号の − では分けない）
        if (!isMo(prev) || CLOSERS.has(moText(prev)) || TERM_MARKS.has(moText(prev))) out.push(i + 1);
      }
    }
  });
  return out;
}

// items[from..to) だけを持つ <math> を作る。端に来た記号は infix にして、前後のすき間を変えない
function mathPart(math, row, items, from, to) {
  const m = math.cloneNode(false);
  if (from > 0) m.removeAttribute('data-id');
  const r = row ? row.cloneNode(false) : m;
  r.append(...items.slice(from, to).map((e) => e.cloneNode(true)));
  const head = r.firstElementChild;
  if (from > 0 && isMo(head) && !head.hasAttribute('form')) head.setAttribute('form', 'infix');
  const tail = r.lastElementChild;
  if (to < items.length && isMo(tail)) tail.setAttribute('form', 'infix');
  if (row) m.append(r);
  return m;
}

function splitMath(root) {
  for (const math of all(root, 'math')) {
    if (math.getAttribute('display') === 'block' || math.parentElement?.closest('math, h1, h2, h3, h4, h5, h6, table, div.eq')) continue;
    const children = [...math.children];
    const first = children[0]?.localName === 'semantics' ? children[0].firstElementChild : children[0];
    let row = null;
    let items = children;
    if (children.length === 1) {
      if (first?.localName !== 'mrow') continue;
      row = first;
      items = [...row.children];
    }
    const cuts = cutPoints(items);
    if (!cuts.length) continue;
    const edges = [0, ...cuts, items.length];
    const span = make(math.ownerDocument, 'span', 'math-split');
    edges.slice(1).forEach((to, k) => {
      if (k) span.append(math.ownerDocument.createElement('wbr'));
      span.append(mathPart(math, row, items, edges[k], to));
    });
    math.replaceWith(span);
  }
}

// ---------------------------------------------------------------- 行の頭に記号だけが来ないようにする
const PUNCT = /^[、。，．）」』】〕〉》,.;:!?)\]}・]+/;
const ATOMIC = new Set(['math', 'ruby', 'img', 'svg', 'wbr', 'br', 'table']);
const SHORT = 8; // この字数までの要素は、丸ごとひとまとまりにする

const plain = (el) => el.textContent.replace(/\s+/g, '');
// 最後の子（空白だけの文字と <wbr> は飛ばす）
const lastShown = (el) => {
  let last = el.lastChild;
  while (last && (last.nodeType === 3 ? !last.textContent.trim() : last.localName === 'wbr')) last = last.previousSibling;
  return last;
};

// el の最後の「ひとかたまり」を、el のすぐ後ろに取り出して返す。取り出せなければ null
function tailUnit(el) {
  if (ATOMIC.has(el.localName)) return el;
  if (el.localName === 'a' || plain(el).length <= SHORT) return plain(el).length <= 24 ? el : null;
  const last = lastShown(el);
  if (!last) return null;
  let tail;
  if (last.nodeType === 3) {
    const m = /\S{1,2}\s*$/u.exec(last.textContent);
    tail = el.ownerDocument.createTextNode(m[0].trimEnd());
    last.textContent = last.textContent.slice(0, m.index);
  } else if (last.nodeType === 1) {
    tail = tailUnit(last);
    if (!tail) return null;
  } else return null;
  const shell = el.cloneNode(false);
  shell.removeAttribute('data-id');
  shell.append(tail);
  el.after(shell);
  return shell;
}

function nowrap(first, ...rest) {
  const span = make(first.ownerDocument, 'span', 'keep');
  first.before(span);
  span.append(first, ...rest);
  return span;
}

function keepTogether(root) {
  // 数式と、直後の「、。）」
  for (const math of all(root, 'math')) {
    if (math.getAttribute('display') === 'block' || math.parentElement?.closest('math, div.eq')) continue;
    const split = math.parentElement?.closest('.math-split');
    if (split && math !== split.lastElementChild) continue;
    const target = split ? split.lastElementChild : math;
    // 付加部分（span や b）の最後が数式で、記号がその外にあるときは、外側の隣を見る
    let unit = split ?? math;
    while (!unit.nextSibling && unit.parentElement !== root && ['span', 'b', 'strong', 'em', 'i', 'u', 'sup', 'sub'].includes(unit.parentElement?.localName)) {
      unit = unit.parentElement;
    }
    const next = unit.nextSibling;
    const m = next?.nodeType === 3 && PUNCT.exec(next.textContent);
    if (!m) continue;
    next.textContent = next.textContent.slice(m[0].length);
    nowrap(target, root.ownerDocument.createTextNode(m[0]));
  }
  // ⓘ と、直前の1〜2字
  for (const mark of all(root, 'a[data-link="orig"], a.orig-ref')) {
    let prev = mark.previousSibling;
    while (prev?.nodeType === 3 && !prev.textContent.trim()) prev = prev.previousSibling;
    if (!prev) continue;
    if (prev.nodeType === 3) {
      const m = /\S{1,2}\s*$/u.exec(prev.textContent);
      const tail = mark.ownerDocument.createTextNode(m[0].trimEnd());
      prev.textContent = prev.textContent.slice(0, m.index);
      mark.before(tail);
      nowrap(tail, mark);
    } else if (prev.nodeType === 1 && prev.localName !== 'br') {
      // 直前が数式（か、数式と記号のまとまり）で終わるときは、ⓘ をその後ろへ（数式は別の要素に移さない）
      const joined = (e) => e.localName === 'math' || e.classList.contains('keep');
      let end = prev;
      while (end?.nodeType === 1 && !joined(end) && end.localName !== 'a' && end.localName !== 'ruby') end = lastShown(end);
      const unit = end?.nodeType === 1 && joined(end) ? end : tailUnit(prev);
      if (unit) nowrap(unit, mark);
    }
  }
}

export function typeset(el) {
  for (const a of all(el, 'annotation, annotation-xml')) a.remove();
  numberHeadings(el);
  captions(el);
  headerRows(el);
  splitMath(el);
  keepTogether(el);
  return el;
}
