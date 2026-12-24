// 画面の幅からはみ出す数式と表だけを直す。pager.js と scroller.js が、かたまりを画面に入れるたびに呼ぶ。
//   wrapTable(el) → el か、el を入れた箱（かたまりそのものが表のとき。幅に関係なく同じ形にする）
//   fitWide(elements, content) → [{ el, kind: 'eq'|'inline'|'table', mode: 'fold'|'scale'|'more', lines, scale }]
//   pressMore(button)：「続き ▶」を押した。 syncMore(入れ物)：横に動いた後、ボタンの字を合わせる
// 別行の式：① 記号の前で折る → ② 式だけを MIN_SCALE まで縮める → ③ 元の形のまま、横に動かして「続き ▶」
// 行の中の式：②→③。表：③だけ。
// 本の字の並び（textContent）と、図や数式の番号（pager.js の partsOf）は変えない。

const RELATIONS = new Set('=≈≃≅∼≡∝<>≤≥≪≫→'); // この前で折る
const MINOR = new Set('+−±×·⋅'); // 入らないまとまりだけ、この前でも折る
const OPENERS = new Set('([{⟨⌊⌈');
const CLOSERS = new Set(')]}⟩⌋⌉');
const BARS = new Set('|‖∣∥');
const TERM_MARKS = new Set(['!', '′', '″', '%', '⋯', '…', '∞']); // mo でも「項」として扱う
const MIN_SCALE = 0.7;
const EPS = 0.5;
const HOLDER = 'p, li, dd, dt, blockquote, figure, pre, div, h1, h2, h3, h4, h5, h6';

const isMo = (el) => !!el && el.localName === 'mo';
const moText = (el) => el.textContent.trim();
const make = (doc, tag, className) => {
  const el = doc.createElement(tag);
  el.className = className;
  return el;
};

export function wrapTable(el) {
  if (el.localName !== 'table') return el;
  const box = make(el.ownerDocument, 'div', 'more-box more-table');
  // 場所の番号は、かたまりの外側に付ける
  for (const name of ['data-s', 'data-k']) {
    if (!el.hasAttribute(name)) continue;
    box.setAttribute(name, el.getAttribute(name));
    el.removeAttribute(name);
  }
  box.append(el);
  return box;
}

// ---------------------------------------------------------------- 折る
// 式の、横に並んでいる部品の親。外側の入れ物（semantics・1つだけの mrow）は外す
function rowOf(math) {
  let row = math;
  for (;;) {
    const kids = row.children;
    if (kids.length === 1 && (kids[0].localName === 'semantics' || kids[0].localName === 'mrow')) row = kids[0];
    else return row;
  }
}

// かっこの外で、前で折ってよい記号の位置。major は関係の記号、minor は足し算・掛け算の記号
function breakPoints(items) {
  let depth = 0;
  const major = [];
  const minor = [];
  items.forEach((el, i) => {
    if (!isMo(el)) return;
    const t = moText(el);
    const form = el.getAttribute('form');
    const fence = BARS.has(t) && el.getAttribute('stretchy') !== 'false'; // stretchy="false" の「|」は条件付き確率の縦線
    if (OPENERS.has(t) || (fence && form === 'prefix')) depth++;
    else if (CLOSERS.has(t) || (fence && form === 'postfix')) depth = Math.max(0, depth - 1);
    else if (depth === 0 && i > 0 && i < items.length - 1) {
      const prev = items[i - 1];
      if (RELATIONS.has(t)) {
        if (!(isMo(prev) && RELATIONS.has(moText(prev)))) major.push(i); // 記号が続くときは、間で折らない
      } else if (MINOR.has(t) && form !== 'prefix') {
        if (!isMo(prev) || CLOSERS.has(moText(prev)) || TERM_MARKS.has(moText(prev))) minor.push(i); // 符号の − では折らない
      }
    }
  });
  return { major, minor };
}

// 行の先頭の部品の番号。width(from, to) は items[from..to) の幅
function chooseLines(items, width, room, indent) {
  const { major, minor } = breakPoints(items);
  const fits = (from, to) => width(from, to) <= room - (from ? indent : 0) + EPS;
  // 関係の記号で切ったまとまり。入らないまとまりだけ、minor でも切る
  const cuts = [0, ...major, items.length];
  const atoms = [];
  for (let k = 0; k + 1 < cuts.length; k++) {
    const [from, to] = [cuts[k], cuts[k + 1]];
    const inside = minor.filter((i) => i > from && i < to);
    if (inside.length && !fits(from, to)) {
      const edges = [from, ...inside, to];
      for (let j = 0; j + 1 < edges.length; j++) atoms.push([edges[j], edges[j + 1]]);
    } else atoms.push([from, to]);
  }
  const starts = [0];
  let start = 0;
  for (let k = 1; k < atoms.length; k++) {
    if (!fits(start, atoms[k][1])) {
      start = atoms[k][0];
      starts.push(start);
    }
  }
  return starts;
}

// 行ごとの <math>。部品の間の空白の字も、順番のまま分けて入れる（本の字の並びを変えない）
function split(math, row, items, starts) {
  const nodes = [...row.childNodes];
  const at = starts.map((from, i) => (i ? nodes.indexOf(items[from]) : 0));
  // row の外側にある字（改行など）は、最初の行の前と、最後の行の後ろへ
  const before = [];
  const after = [];
  for (let node = row; node !== math; node = node.parentNode) {
    for (let n = node.previousSibling; n; n = n.previousSibling) before.unshift(n.cloneNode(true));
    for (let n = node.nextSibling; n; n = n.nextSibling) after.push(n.cloneNode(true));
  }
  return starts.map((from, i) => {
    const to = starts[i + 1] ?? items.length;
    const m = math.cloneNode(false);
    const line = row === math ? math.ownerDocument.createElementNS(math.namespaceURI, 'mrow') : row.cloneNode(false);
    line.append(...nodes.slice(at[i], at[i + 1] ?? nodes.length).map((n) => n.cloneNode(true)));
    // 端に来た記号は infix にして、すき間を変えない（かっこや読点まで infix にすると、手前が空く）
    const head = line.firstElementChild;
    if (from > 0 && isMo(head)) head.setAttribute('form', 'infix');
    const tail = line.lastElementChild;
    if (to < items.length && isMo(tail) && (RELATIONS.has(moText(tail)) || MINOR.has(moText(tail)))) tail.setAttribute('form', 'infix');
    if (i === 0) m.append(...before);
    m.append(line);
    if (i === starts.length - 1) m.append(...after);
    if (i) {
      m.removeAttribute('data-id');
      m.removeAttribute('id');
      m.setAttribute('data-part', 'cont'); // 2つ目からは、図や数式の数に入れない
    }
    return m;
  });
}

// ---------------------------------------------------------------- 「続き ▶」
// math（か表）を、横に動く入れ物に入れて、下にボタンを付ける。字は CSS が出す（本の字の数に入れない）
function moreButton(doc) {
  const button = make(doc, 'button', 'more-btn');
  button.type = 'button';
  button.setAttribute('aria-label', '続きを見る');
  return button;
}
function addMore(math, className) {
  const doc = math.ownerDocument;
  const box = make(doc, 'span', 'more-box');
  const scroller = make(doc, 'span', className);
  math.replaceWith(box);
  scroller.append(math);
  box.append(scroller, moreButton(doc));
  return box;
}
function addTableMore(table) {
  let box = table.parentElement;
  if (!box.classList.contains('more-table')) {
    box = make(table.ownerDocument, 'div', 'more-box more-table');
    table.replaceWith(box);
    box.append(table);
  }
  table.classList.add('more-scroll');
  table.after(moreButton(table.ownerDocument));
}

const atEnd = (s) => s.scrollLeft >= s.scrollWidth - s.clientWidth - 1;

export function syncMore(scroller) {
  if (scroller.classList?.contains('more-scroll')) scroller.parentElement.classList.toggle('at-end', atEnd(scroller));
}
export function pressMore(button) {
  const scroller = button.parentElement.querySelector(':scope > .more-scroll');
  // 動きは付けない（電子ペーパー）
  scroller.scrollLeft = atEnd(scroller) ? 0 : scroller.scrollLeft + scroller.clientWidth * 0.8;
  syncMore(scroller);
}

// ---------------------------------------------------------------- まとめて直す
// 並べ直しが何度も起きないように、「全部測る → 全部変える」をくり返す
export function fitWide(elements, content) {
  const limit = content.clientWidth;
  const inners = new Map();
  const inner = (el) => {
    if (!inners.has(el)) {
      const style = getComputedStyle(el);
      inners.set(el, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    }
    return inners.get(el);
  };
  const widthOf = (e) => e.getBoundingClientRect().width;
  const all = (el, selector) => [...(el.matches(selector) ? [el] : []), ...el.querySelectorAll(selector)];

  const blocks = [];
  const inlines = [];
  const tables = [];
  for (const el of elements) {
    for (const math of all(el, 'math')) {
      if (math.closest('table')) continue;
      const holder = math.parentElement.closest(HOLDER) ?? el;
      if (math.getAttribute('display') === 'block') blocks.push({ math, holder });
      else if (!math.closest('.hscroll-inline, div.eq')) {
        const width = widthOf(math);
        if (width <= limit * 0.6) continue;
        // 直後の「、。」とひとまとまりのときは、その分も空けておく
        const keep = math.closest('.keep');
        const extra = keep ? widthOf(keep) - width : 0;
        if (width + extra > inner(holder) + 1) inlines.push({ math, holder, width, room: inner(holder) - extra });
      }
    }
    for (const table of all(el, 'table')) {
      if (table.scrollWidth > table.clientWidth + 1) tables.push(table);
    }
  }

  // 別行の式：折らないときの幅を測り、はみ出すものは、部品の位置も測る
  for (const b of blocks) b.math.style.width = 'max-content';
  const wide = blocks.filter((b) => {
    b.room = inner(b.holder);
    return widthOf(b.math) > b.room + EPS;
  });
  for (const e of wide) {
    e.row = rowOf(e.math);
    e.items = [...e.row.children];
    const rects = e.items.map((x) => x.getBoundingClientRect());
    // edges[i]：i 番目の部品の手前のすき間が始まる所
    // 最初と最後は式の端（記号の前後の空きや、斜体のはみ出しも含める）
    const whole = e.math.getBoundingClientRect();
    e.edges = [whole.left, ...rects.slice(0, -1).map((r) => r.right), whole.right];
    e.size = parseFloat(getComputedStyle(e.math).fontSize);
    e.indent = 1.5 * parseFloat(getComputedStyle(e.holder).fontSize);
  }
  for (const b of blocks) b.math.style.width = '';
  for (const e of wide) {
    const starts = e.items.length > 1 ? chooseLines(e.items, (from, to) => e.edges[to] - e.edges[from], e.room, e.indent) : [0];
    if (starts.length > 1) {
      const doc = e.math.ownerDocument;
      e.box = make(doc, 'span', 'eq-fold');
      e.maths = split(e.math, e.row, e.items, starts);
      for (const m of e.maths) {
        const line = make(doc, 'span', 'eq-line');
        line.append(m);
        e.box.append(line);
      }
      e.math.replaceWith(e.box);
    } else {
      e.maths = [e.math];
      e.math.style.width = 'max-content';
      e.math.style.marginInline = 'auto';
    }
  }

  // 縮める（別行の式と、行の中の式）
  for (const e of inlines) {
    e.size = parseFloat(getComputedStyle(e.math).fontSize);
    e.maths = [e.math];
    e.indent = 0;
  }
  const fitting = [...wide, ...inlines];
  const pad = (e, i) => (i ? e.indent : 0);
  const fits = (e) => e.maths.every((m, i) => pad(e, i) + widthOf(m) <= e.room + EPS);
  const shrink = (e, scale) => {
    e.scale = scale;
    for (const m of e.maths) m.style.fontSize = scale < 1 ? `${e.size * scale}px` : '';
  };
  const needs = fitting.map((e) => Math.min(1, ...e.maths.map((m, i) => (e.room - pad(e, i)) / widthOf(m))));
  fitting.forEach((e, i) => {
    const scale = needs[i] > 1 - 1e-3 ? 1 : Math.floor(needs[i] * 100) / 100;
    e.failed = scale < MIN_SCALE;
    shrink(e, e.failed ? 1 : scale);
  });
  // 字の大きさと幅は、きっちりは比例しない。はみ出したら少しずつ縮め直す
  for (const e of fitting.filter((x) => !x.failed && x.scale < 1 && !fits(x))) {
    while (!fits(e) && e.scale > MIN_SCALE) shrink(e, Math.round(e.scale * 100 - 1) / 100);
    e.failed = !fits(e);
  }

  // 付けた見た目を外して、元の形に戻す
  const restore = (math) => Object.assign(math.style, { width: '', marginInline: '', fontSize: '' });
  const out = [];
  const report = (el, kind, mode, lines = 1, scale = 1) => out.push({ el, kind, mode, lines, scale });
  for (const e of wide) {
    if (!e.failed) {
      report(e.box ?? e.math, 'eq', e.scale < 1 ? 'scale' : 'fold', e.maths.length, e.scale);
      continue;
    }
    e.box?.replaceWith(e.math);
    restore(e.math);
    report(addMore(e.math, 'more-scroll'), 'eq', 'more');
  }
  for (const e of inlines) {
    if (!e.failed) {
      report(e.math, 'inline', 'scale', 1, e.scale);
      continue;
    }
    restore(e.math);
    report(addMore(e.math, 'hscroll-inline more-scroll'), 'inline', 'more');
  }
  for (const table of tables) {
    addTableMore(table);
    report(table, 'table', 'more', 0);
  }

  // 改行させないまとまり（記号とのまとまり・長い読みのルビ）が行より広いときは、折り返しを許す
  const loose = [];
  for (const el of elements) {
    for (const keep of el.querySelectorAll('.keep, ruby')) {
      const width = widthOf(keep);
      if (width <= limit * 0.6) continue;
      if (width > inner(keep.closest(HOLDER) ?? el) + 1) loose.push(keep);
    }
  }
  for (const keep of loose) {
    for (const e of [keep, ...keep.querySelectorAll('rt')]) e.style.whiteSpace = 'normal';
  }
  return out;
}
