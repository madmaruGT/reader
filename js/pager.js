// ページ送り：本全体の「かたまり」の1本の並び（flow.js）のうち、読んでいる所の前後だけを画面に入れて、1画面ずつ送る。
//   createPager(view, flow, { onShow, spread }) → { content, contents, columns, open, next, prev, relayout, here, screensLeft,
//                                                   rectOf, elementAt, elementsAt, visibleRect, panes, destroy }
//   open('end' | { ref, char, inside, part })：here() が返す形をそのまま渡すと、同じ画面に戻れる
//
// 2段（見開き）：spread が真で、view の親（本の場所）が横長、かつ1段が文字の大きさの16倍以上のとき。
//   左の段は content（かたまりの本体）。右の段は、表示にかかるかたまりの写し（contents[1]）。どちらも同じ形の
//   「画面」{ item, delta, first, end, cut, hide }（page と right）を持ち、next は右の続きから2段、prev は左の手前の2段へ。
//   ここでの「画面」は1段ぶん。1回の送りは、2段のとき2画面ぶん。
//   here() の ref・char・inside・part は左の段の先頭、last・atEnd は右の段（空なら左）で決める。
//   panes()：見えている段の [{ content, rect }]。elementsAt(ref)：段ごとの [{ el, rect }]（rect はその段の見える範囲）。
//
// 切ってはいけない「部品」は、文字の行（ルビは元の字と1つ）・別行の式・画像・表の1行（縦にまたがるセルでつながった行は1組）。
// 部品の位置は、かたまりの上端からの距離で覚える。前に足したり外したりしても変わらないので、
// いまの画面は「かたまりと、その上端からの距離」で持ち、本文全体の上端からの値はそのつど計算し直す。
// 出さない所は clip-path で切り抜く。
// 前に足したり外したりしたときは、本文の上の余白（padding-top）で打ち消して、入っている中身の座標を変えない。
// ずらし量（transform）で追いかけると、画面の倍率が半端なとき、文字の縁の描き方が変わって絵が動くため。

import { wrapTable, fitWide } from './widemath.js';

const EPS = 0.6; // この大きさの誤差は「同じ位置」とみなす
const OPEN_SCREENS = 1.5; // 開くときに、先頭から入れる画面の数
const BEHIND = 2; // 先読み：画面の前
const AHEAD = 3; //         画面の先
const FAR = 8; // これより離れたら外す
const LIMIT = 12000; // 画面に入れる要素の数の上限
const BATCH = 300; // 先読み1回の要素の数（上限は800。表や図の多い所でも1回が短くなるように少なめ）
const BUDGET = 15; // 先読み1回で、要素を作るのに使う時間の目安（ms）
const MEASURE_BUDGET = 25; // 部品を測る回の時間の目安（ms）
const PAUSE = 30; // 先読みの間（ms）
const OVERLAP = 6; // 行の箱の重なりとみなす大きさ
const TRIM = 1.5; // そのとき、切り抜きを内側へ寄せる最大の大きさ
const REACH = 4; // 字の下の先（( ) g y や下付き文字）が行の箱より下に出る量と、そのとき切り抜きを動かす量の上限
const EDGE = 1; // 字の先を削らないための残し（字の基準線は画素に丸めて描かれるので、その分）
const CLASH = 3; // 行の箱がこれより大きく重なる所は、画面の切れ目にしない
const ROOM = 65536; // 本文の上の余白。倍率を掛けても整数になる大きさ
const MATH_FONT = '24px "STIX Two Math"';
const GUTTER = 48; // 2段のときの、段の間
const WIDEST = 46; // 1段の幅の上限（文字の大きさの倍数。reader.css の .rd-view と同じ）
const NARROWEST = 16; // 2段にする、1段の幅の下限（文字の大きさの倍数）
const ATOMIC = new Set(['img', 'svg', 'math', 'video', 'hr']);
const HEADING = /^h[1-6]$/;
// 横にはみ出すと、その部分だけ横に動く箱
const SCROLLS = 'table, .hscroll-inline, div.eq > p:first-child, p:has(> math[display="block"])';

const snap = (v) => Math.round(v * 64) / 64; // ブラウザが並べる位置の細かさ

// 字の無いことがある部品（図・数式・横線）。本の中の順番は並べ方で変わらないので、場所の番号に使える（place.js も使う）
const PARTS = 'img, svg, video, hr, math';
// data-part の付いた math は、折った式の2行目より後（widemath.js）。数えない
export const partsOf = (el) => [...(el.matches(PARTS) ? [el] : []), ...el.querySelectorAll(PARTS)].filter((e) => !e.hasAttribute('data-part'));
// 部品の場所。折った式は、まとまり全体
export const partBox = (e) => (e.closest('.eq-fold') ?? e).getBoundingClientRect();

// ------------------------------------------------------------------ 部品の測定
const range = document.createRange();
const box = (r, glue) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, glue });
const join = (a, b) => ({ left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom), glue: a.glue || b.glue });
const textRects = (node) => {
  range.selectNodeContents(node);
  return [...range.getClientRects()].filter((r) => r.width > 0.3 && r.height > 0.3);
};
const hidden = (el) => el.hidden || getComputedStyle(el).display === 'none';
const overflows = (el) => el.scrollWidth > el.clientWidth + 1;

// ルビの読み（rt）は元の字と別の箱になるので、真下の元の字の箱にまとめる
function rubyRects(ruby, out, glue) {
  const base = [];
  const above = [];
  const visit = (node, into) => {
    if (node.nodeType === 3) into.push(...textRects(node).map((r) => box(r, glue)));
    else if (node.nodeType === 1 && node.localName !== 'rp' && !hidden(node)) {
      if (ATOMIC.has(node.localName)) into.push(box(node.getBoundingClientRect(), glue));
      else for (const c of node.childNodes) visit(c, node.localName === 'rt' ? above : into);
    }
  };
  for (const c of ruby.childNodes) visit(c, base);
  if (!base.length) base.push(...above.splice(0));
  for (const r of above) {
    let best = 0;
    let score = Infinity;
    base.forEach((b, i) => {
      const s = Math.abs(b.top - r.bottom) + Math.max(0, b.left - r.right, r.left - b.right);
      if (s < score) [best, score] = [i, s];
    });
    base[best] = join(base[best], r);
  }
  out.push(...base);
}

// 表の行。縦にまたがるセル（rowspan）でつながった行は1つの組にする。表の題は、最初の行と離さない
function tableRects(table, out, glue, height) {
  const whole = table.getBoundingClientRect();
  const wide = overflows(table);
  // 横に動く表で1画面に入る高さのものは、行どうしに 'table' の印を付けて、なるべく分けない。
  // 題（直前の説明）や見出しと合わせて入らないときは、この印を外して行で分ける（block）
  const box_ = table.parentElement.classList.contains('more-table') ? table.parentElement.getBoundingClientRect() : whole; // 下の「続き ▶」も含めて
  const keep = wide && box_.height <= height - 2;
  const from = out.length;
  for (const c of table.children) if (c.localName === 'caption') collect(c, out, true, height);
  const rows = [...table.rows];
  let group = null;
  let end = -1;
  rows.forEach((row, i) => {
    let r = box(row.getBoundingClientRect(), glue);
    for (const cell of row.cells) {
      r = join(r, box(cell.getBoundingClientRect()));
      end = Math.max(end, i + (cell.rowSpan || rows.length - i) - 1);
    }
    end = Math.max(end, i);
    group = group ? join(group, r) : r;
    if (i >= end || i === rows.length - 1) {
      // 見出し行（typeset.js の印）で終わる組は、次の行と離さない
      if (i < rows.length - 1) group.glue ||= row.classList.contains('hdr') ? 'hdr' : keep && 'table';
      out.push(group);
      group = null;
    }
  });
  // 横に動く表は、下の横送りの帯も含めて箱の端まで
  if (wide && out.length > from) {
    out[from].top = Math.min(out[from].top, whole.top);
    out[out.length - 1].bottom = Math.max(out[out.length - 1].bottom, whole.bottom);
  }
}

// node の中の「切ってはいけない箱」を画面の座標で集める。glue の箱は、次の部品と同じ画面に置きたいもの
function collect(node, out, glue, height) {
  if (node.nodeType === 3) {
    for (const r of textRects(node)) out.push(box(r, glue));
    return;
  }
  if (node.nodeType !== 1 || hidden(node)) return;
  const tag = node.localName;
  if (ATOMIC.has(tag)) {
    out.push(box(node.getBoundingClientRect(), glue));
    return;
  }
  if (tag === 'br') return;
  if (tag === 'button') {
    // 「続き ▶」は、直前の行と離さない。合わせると画面より高くなるときは、別の部品にする（行が2回出ないように）
    const r = node.getBoundingClientRect();
    const last = out[out.length - 1];
    if (last && r.bottom - last.top <= height - 2) last.bottom = Math.max(last.bottom, r.bottom);
    else out.push(box(r, glue));
    return;
  }
  // 折った式と、ボタンの付いた式は、1画面に入る高さなら分けない（表の箱は、行で分ける）
  if (node.matches('.eq-fold, .more-box:not(.more-table)') && node.getBoundingClientRect().height <= height - 2) {
    out.push(box(node.getBoundingClientRect(), glue));
    return;
  }
  if (tag === 'ruby') rubyRects(node, out, glue);
  else if (tag === 'table') tableRects(node, out, glue, height);
  else if (tag === 'figure' && node.getBoundingClientRect().height <= height - 2) out.push(box(node.getBoundingClientRect(), glue));
  else if (node.matches(SCROLLS) && overflows(node) && node.getBoundingClientRect().height <= height - 2) out.push(box(node.getBoundingClientRect(), glue));
  // 番号の付いた式は分けない。折って画面より高くなったものだけは、行で分ける
  else if (tag === 'div' && node.classList.contains('eq') && (node.getBoundingClientRect().height <= height - 2 || !node.querySelector('.eq-fold'))) out.push(box(node.getBoundingClientRect(), glue));
  else for (const c of node.childNodes) collect(c, out, glue || HEADING.test(tag), height);
}

// 縦に大きく重なる箱を1行にまとめる。少し重なるだけではまとめない（行が次々つながらないように）
function mergeLines(rects) {
  rects.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const units = [];
  for (const r of rects) {
    const u = units[units.length - 1];
    if (u && Math.min(u.bottom, r.bottom) - r.top >= 0.5 * Math.min(u.bottom - u.top, r.bottom - r.top)) {
      u.bottom = Math.max(u.bottom, r.bottom);
      u.glue ||= r.glue;
    } else units.push({ top: r.top, bottom: r.bottom, glue: r.glue });
  }
  return units;
}

const isCaption = (el) => el.localName === 'p' && el.childElementCount === 1 && el.firstElementChild.matches('small.caption');
const isTable = (el) => el.localName === 'table' || el.querySelector(':scope > table, :scope > .more-table') !== null;

// ------------------------------------------------------------------ 行の字の上の空き（薄い点を消すのに使う）
// 画面の座標で from〜to の行について、字や線が始まりうる一番上を返す。字は、行の箱の上に空きがある。
// 空きは書体と字の並びで違うので、その行の字を実際に測る。図・式・表・ボタンは、箱の上端から字や線がある
const WHOLE = 'img, svg, video, hr, math, table, button, div.eq, .eq-fold, .more-box';
let ruler = null;
function inkOf(el, from, to) {
  const inLine = (r) => r.height > 0.3 && (r.top + r.bottom) / 2 > from && (r.top + r.bottom) / 2 < to;
  let ink = Infinity;
  const visit = (node) => {
    if (node.nodeType === 1) {
      if (hidden(node) || node.localName === 'rp') return;
      if (!node.matches(WHOLE)) for (const c of node.childNodes) visit(c);
      else if (inLine(node.getBoundingClientRect())) ink = Math.min(ink, node.getBoundingClientRect().top);
      return;
    }
    if (node.nodeType !== 3 || !textRects(node).some(inLine)) return;
    let text = '';
    let top = Infinity;
    for (let i = 0; i < node.length; i++) {
      const r = charRect(node, i);
      if (!r || !inLine(r)) continue;
      text += node.data[i];
      top = Math.min(top, r.top);
    }
    if (!text) return;
    const style = getComputedStyle(node.parentElement);
    ruler ??= document.createElement('canvas').getContext('2d');
    ruler.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const m = ruler.measureText(text);
    ink = Math.min(ink, top + (Math.max(0, m.fontBoundingBoxAscent - m.actualBoundingBoxAscent) || 0)); // 分からなければ、空きは無いとする
  };
  visit(el);
  return Number.isFinite(ink) ? ink : from;
}

// ------------------------------------------------------------------ 読んでいる場所（文字の位置）
const textNodes = (el) => {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const list = [];
  for (let n; (n = walker.nextNode());) list.push(n);
  return list;
};
function charRect(node, i) {
  range.setStart(node, i);
  range.setEnd(node, i + 1);
  return range.getClientRects()[0];
}

// el の中で、isAfter(箱) が初めて成り立つ文字の位置
function firstCharAt(el, isAfter) {
  let before = 0;
  for (const node of textNodes(el)) {
    const rects = textRects(node);
    if (rects.length && isAfter(rects[rects.length - 1])) {
      let lo = 0;
      let hi = node.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        let r;
        for (let i = mid; i <= hi && !r; i++) r = charRect(node, i);
        if (r && isAfter(r)) hi = mid;
        else lo = mid + 1;
      }
      return before + lo;
    }
    before += node.length;
  }
  return 0;
}

// el の先頭から offset 文字目の箱（文字が無ければ el の箱）
function rectOfChar(el, offset) {
  let rest = offset;
  for (const node of textNodes(el)) {
    if (rest < node.length) {
      for (let i = rest; i < node.length; i++) {
        const r = charRect(node, i);
        if (r && r.height > 0) return r;
      }
      rest = 0;
      continue;
    }
    rest -= node.length;
  }
  return el.getBoundingClientRect();
}

// ------------------------------------------------------------------ ページ送り
export function createPager(view, flow, { onShow, spread = false } = {}) {
  const saved = view.getAttribute('style');
  view.style.overflow = 'hidden';
  view.style.overflowAnchor = 'none';
  if (getComputedStyle(view).position === 'static') view.style.position = 'relative';
  const content = document.createElement('div');
  content.className = 'book-content';
  Object.assign(content.style, { position: 'absolute', top: '0', left: '0', width: '100%', overflowAnchor: 'none' });
  view.append(content);
  // 右の段（2段のときだけ view に入れる）。中身は content のかたまりの写し
  const side = document.createElement('div');
  side.className = 'book-content';
  Object.assign(side.style, { position: 'absolute', top: '0', left: `calc(50% + ${GUTTER / 2}px)`, width: `calc(50% - ${GUTTER / 2}px)`, overflowAnchor: 'none' });
  let columns = 1;
  let copies = new Map(); // かたまり → 右の段の写し
  let copied = ''; // 写しの中身の目印
  let generation = 0; // 並べ直すと増える（同じかたまりでも写し直す）
  let pad = 0;
  const setPad = (value) => {
    pad = value;
    content.style.paddingTop = `${pad}px`;
  };

  // 画面に入れているかたまり。並びは本の順で、間は抜けない。{ ref, el, i, count, newPage, y, h, units }
  let items = [];
  let total = 0; // 要素の数
  let stale = true; // かたまりの位置（y・h）を測り直す必要がある
  let height = 0;
  const seen = [{ hide: 0, visible: 0 }, { hide: 0, visible: 0 }]; // 段ごとの、見えている上下
  // いまの画面（左の段）。item の上端からの距離で持つ：delta = 画面の上端、first = 先頭の部品の上端、end = ここより下は次の画面。
  // hide・cut は切り抜きの上下（行の箱が重なる所だけ、delta・end より少し内側になる）
  let page = null;
  let right = null; // 右の段の画面。1段のとき・本の終わりは null
  let history = []; // next() で通った [左, 右]
  let anchor = null; // 読んでいる場所 { ref, char }
  let bookFirst = null;
  const sums = new Map(); // 章の番号 → かたまりの重さの積み上げ
  const weighed = new Map(); // 章の番号 → 数え終えたかたまりの数
  let timer = 0;
  let queue = Promise.resolve();
  let destroyed = false;

  const same = (a, b) => !!a && !!b && a.s === b.s && a.k === b.k;
  const firstRef = () => (bookFirst ??= flow.first());

  // -------------------------------------------------- 画面に入れる・外す
  const make = (ref) => {
    const el = wrapTable(flow.render(ref));
    return { ref, el, i: 0, count: el.getElementsByTagName('*').length + 1, newPage: flow.newPage(ref), y: 0, h: 0, units: null };
  };
  const reindex = () => {
    items.forEach((item, i) => { item.i = i; });
    stale = true;
  };
  const topOf = (item) => item.el.getBoundingClientRect().top - content.getBoundingClientRect().top;
  // change() の前後で、mark の本文の中の位置を変えない
  const holding = (mark, change) => {
    const was = mark ? snap(topOf(mark)) : 0;
    change();
    if (!mark) return;
    const moved = snap(topOf(mark)) - was;
    if (!moved) return;
    setPad(pad - moved); // 足し外しの後も、見えている画面は動かさない
    // 余白が足りなくなった・増えすぎたとき（長く読み進めたとき）は、整数の画素になる幅だけ戻す
    const back = pad < ROOM / 4 ? ROOM : pad > ROOM * 3 ? -ROOM : 0;
    if (back && page) {
      setPad(pad + back);
      stale = true;
      paint();
    }
    stale = true;
  };
  const add = (list, atStart) => {
    if (!list.length) return;
    const mark = atStart ? (page?.item ?? items[0]) : null;
    holding(mark, () => insert(list, atStart));
  };
  const insert = (list, atStart) => {
    if (atStart) {
      content.prepend(...list.map((x) => x.el));
      items.unshift(...list);
    } else {
      content.append(...list.map((x) => x.el));
      items.push(...list);
    }
    for (const item of list) {
      total += item.count;
      // 大きさが前もって分からない画像は、届いたら測り直す
      for (const img of item.el.querySelectorAll('img:not([width])')) {
        if (!img.complete) img.addEventListener('load', () => late(item), { once: true });
      }
    }
    reindex();
    fitWide(list.map((x) => x.el), content);
  };
  const remove = (from, to) => {
    if (to <= from) return;
    holding(from === 0 ? (page?.item ?? items[to]) : null, () => {
      for (const item of items.splice(from, to - from)) {
        total -= item.count;
        item.el.remove();
      }
      reindex();
    });
  };
  const clear = () => {
    content.textContent = '';
    setPad(ROOM);
    items = [];
    total = 0;
    page = null;
    right = null;
    generation++;
    side.textContent = '';
    copies = new Map();
    copied = '';
    stale = true;
  };
  function late(item) {
    if (destroyed || !item.el.isConnected) return;
    item.units = null;
    history = [];
    generation++;
    stale = true;
    if (!page) return;
    if (columns < 2) return paint();
    tops(); // 画像の分だけずれた位置を、先に測り直す
    // 2段：左の始めから並べ直して、右はその続きにする
    const left = layout(page.item.y + page.delta, page.item.y + page.first);
    commit(left, after(left));
    told();
  }

  const tops = () => {
    if (!stale) return;
    const origin = content.getBoundingClientRect().top;
    for (const item of items) {
      const r = item.el.getBoundingClientRect();
      item.y = snap(r.top - origin);
      item.h = snap(r.height);
    }
    stale = false;
  };

  const unitsOf = (item) => {
    if (item.units) return item.units;
    const top = item.el.getBoundingClientRect().top;
    const rects = [];
    collect(item.el, rects, false, height);
    item.units = mergeLines(rects).map((u) => ({ top: snap(u.top - top), bottom: snap(u.bottom - top), glue: u.glue, caption: false }));
    if (isCaption(item.el)) {
      // 表の直前の説明は、表の最初の行と離さない
      item.units.forEach((u, j) => {
        u.glue = j < item.units.length - 1;
        u.caption = j === item.units.length - 1;
      });
    }
    return item.units;
  };

  // -------------------------------------------------- 部品をたどる。部品は [かたまり, 番号]
  const step = (ref, dir) => {
    let [item, j] = ref;
    j += dir;
    for (;;) {
      if (j >= 0 && j < unitsOf(item).length) return [item, j];
      item = items[item.i + dir];
      if (!item) return null;
      j = dir > 0 ? 0 : unitsOf(item).length - 1;
    }
  };
  const unit = ([item, j]) => unitsOf(item)[j];
  const top = (ref) => ref[0].y + unit(ref).top;
  const bottom = (ref) => ref[0].y + unit(ref).bottom;
  const inkTop = (ref) => {
    const u = unit(ref);
    const at = ref[0].el.getBoundingClientRect().top + u.top;
    return top(ref) + Math.max(0, inkOf(ref[0].el, at, at + u.bottom - u.top) - at);
  };
  const equal = (a, b) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
  const lastUnit = () => (items.length ? step([items[items.length - 1], unitsOf(items[items.length - 1]).length], -1) : null);
  // test が初めて成り立つ部品。y より前のかたまりは飛ばす
  const firstWhere = (y, test) => {
    tops();
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].y + items[mid].h > y) hi = mid;
      else lo = mid + 1;
    }
    const item = items[Math.max(0, lo - 2)]; // 行の箱はかたまりの箱から少しはみ出すことがある
    if (!item) return null;
    let ref = step([item, -1], 1);
    while (ref && !test(ref)) ref = step(ref, 1);
    return ref;
  };
  // 2つの部品の間（a が先）に、改ページがあるか
  const breakBetween = (a, b) => {
    for (let i = a[0].i + 1; i <= b[0].i; i++) if (items[i].newPage) return true;
    return false;
  };
  // a を次の部品と離したくないときは、その次の部品。
  // level が1以上なら横に動く表の印（'table'）を、2なら表の見出し行の印（'hdr'）も数えない
  const gluedNext = (a, level) => {
    const u = unit(a);
    const b = step(a, 1);
    if (!b || breakBetween(a, b)) return null;
    // 行の箱が大きく重なる所（背の高い数式の下付き文字と、次の行のルビなど）は、横一文字に切ると
    // どちらかの字が欠けるので、画面の切れ目にしない
    const glued = u.glue && !(level >= 1 && u.glue === 'table') && !(level >= 2 && u.glue === 'hdr');
    if (glued || bottom(a) - top(b) > CLASH) return b;
    if (!u.caption) return null;
    return b[0] !== a[0] && isTable(b[0].el) ? b : null;
  };
  // ref を含む、離したくない部品のまとまり。1画面に入らないときは、まとめない。
  // 入らないときは、先に横に動く表の行どうしの印を、次に表の見出し行の印を外す（表の説明と最初の行は離さない）
  const block = (ref, level = 0) => {
    let start = ref;
    for (;;) {
      const a = step(start, -1);
      if (!a || !equal(gluedNext(a, level), start)) break;
      start = a;
    }
    let end = ref;
    for (let b; (b = gluedNext(end, level));) end = b;
    if (bottom(end) - top(start) > height - 2) return level < 2 ? block(ref, level + 1) : { start: ref, end: ref };
    return { start, end };
  };
  // 画面の上端をこの部品に合わせるときの位置。上の行が覗かないように、すき間の半分（最大4画素）だけ上。
  // 画面ぎりぎりの高さの部品は、下が欠けないように余白を詰める
  const offsetFor = (ref) => {
    const t = top(ref);
    const end = bottom(block(ref).end);
    const above = step(ref, -1);
    const gap = t - (above ? bottom(above) : t - 8);
    return t - Math.max(0, Math.min(4, gap / 2, height - (end - t) - 1));
  };

  // -------------------------------------------------- 画面に出す
  // 段の中身 el を、offset を上端にして pg の範囲だけ見せる。段の間の側は、隣の段にかからない幅まで
  const place = (el, pg, offset, n) => {
    const dpr = window.devicePixelRatio || 1;
    const visible = Math.max(0, Math.min(height, Math.round((pg.cut - pg.delta) * dpr) / dpr));
    const hide = Math.min(visible, Math.round((pg.hide - pg.delta) * dpr) / dpr);
    seen[n] = { hide, visible };
    const near = columns < 2 ? [100, 100] : n ? [100, GUTTER / 2] : [GUTTER / 2, 100];
    el.style.visibility = '';
    el.style.transform = `translateY(${-offset}px)`;
    el.style.clipPath = `inset(${offset + hide}px -${near[0]}px calc(100% - ${offset + visible}px) -${near[1]}px)`;
  };

  function paint() {
    tops();
    place(content, page, page.item.y + page.delta, 0);
    if (right) {
      copy();
      align();
    } else side.style.visibility = 'hidden';
  }

  // 右の段に、見せる範囲にかかるかたまりを写す。同じ範囲なら写し直さない（横に送った表などが戻らないように）
  function copy() {
    const from = right.item.y + right.delta;
    const to = right.item.y + right.cut;
    let a = right.item.i;
    while (a > 0 && items[a].y > from - OVERLAP) a--;
    let b = right.item.i;
    while (b + 1 < items.length && items[b].y < to + OVERLAP) b++;
    const list = items.slice(Math.max(0, a - 1), Math.min(items.length, b + 2));
    const key = `${generation} ${list.map((x) => `${x.ref.s}:${x.ref.k}`).join(' ')}`;
    if (key === copied) return;
    copied = key;
    copies = new Map(list.map((x) => [x, x.el.cloneNode(true)]));
    side.replaceChildren(...copies.values());
    for (const e of side.querySelectorAll('.at-end')) e.classList.remove('at-end'); // 写しは左端から（横の位置は写らない）
    // 写しの画像の大きさが後で決まったら、位置を合わせ直す
    for (const img of side.querySelectorAll('img:not([width])')) {
      if (!img.complete) img.addEventListener('load', () => { if (right && side.contains(img)) align(); }, { once: true });
    }
  }

  // 写しを、左と同じ部品の位置（かたまりの上端からの距離）に合わせる
  function align() {
    const el = copies.get(right.item);
    const top = el.getBoundingClientRect().top - side.getBoundingClientRect().top;
    place(side, right, snap(top) + right.delta, 1);
  }

  // 左右の段を決めて、描く（描くのはここだけ）
  const commit = (left, next = null) => {
    page = left;
    right = columns > 1 ? next : null;
    paint();
  };

  // 改ページや画面の下端を考えて、offset から見せる画面で最初に出し切れない部品
  const overflow = (offset, first, bound) => {
    let ref = firstWhere(offset, (r) => bottom(r) > offset + EPS);
    for (; ref; ref = step(ref, 1)) {
      const prev = step(ref, -1);
      if (prev && top(ref) > first + EPS && breakBetween(prev, ref)) return ref;
      if (bottom(ref) > bound + EPS) {
        const start = block(ref).start;
        return top(start) > first + EPS ? start : ref;
      }
    }
    return null;
  };

  // offset から始まる画面（1段ぶん）を決める。first は先頭の部品の上端。limit より下は出さない
  const layout = (offset, first, limit = Infinity) => {
    tops();
    const dpr = window.devicePixelRatio || 1;
    const lead = firstWhere(offset, (r) => bottom(r) > offset + EPS);
    const item = lead ? lead[0] : items[items.length - 1];
    const delta = Math.floor((offset - item.y) * dpr + 0.01) / dpr;
    const from = item.y + delta;
    const bound = Math.min(from + height, limit);
    // 戻るとき：ここまでは必ず全部入る
    const over = overflow(from, first, bound === limit ? Infinity : bound);
    let end = bound;
    if (over && (bound !== limit || top(over) < limit - EPS)) {
      // 画面の先頭から入らないほど高い部品は、見える所まで出す。途中からの部品は隠す
      if (top(over) > first + EPS) {
        const prev = step(over, -1);
        const prevBottom = prev ? bottom(prev) : -Infinity;
        end = Math.min(bound, Math.max(prevBottom, (Math.max(prevBottom, top(over) - 8) + top(over)) / 2));
      }
    }
    // 背の高い数式などで行の箱が少し重なる所は、隣の行の端が覗かないように、重なりの中ほどで切る
    const next = firstWhere(end, (r) => bottom(r) > end + EPS);
    let cut = next && top(next) < end && end - top(next) < OVERLAP ? Math.max(end - TRIM, (end + top(next)) / 2) : end;
    let hide = from;
    const above = firstWhere(from - height, (r) => bottom(r) > from - OVERLAP && top(r) < from - EPS);
    if (above && bottom(above) > from && bottom(above) - from < OVERLAP) hide = Math.min(from + TRIM, (from + bottom(above)) / 2);
    // 前の行とのすき間がほとんど無いと、字の下の先が点になって残る。1行目の字の上の空きの中で、切り抜きを下げる
    // （ルビ・数式・画像・表・ボタンは、箱の上端が字や線の先なので、その分は動かない）
    const head = firstWhere(from, (r) => top(r) >= from - EPS);
    const prior = head && step(head, -1);
    if (prior && bottom(prior) > from - REACH && bottom(prior) - from < OVERLAP) hide = Math.max(hide, Math.min(inkTop(head) - EDGE, bottom(prior) + REACH));
    // 下の端も同じ：次の行との間がほとんど無いときは、次の行の字が始まる手前まで見せる（最後の行の下の先が欠けない）
    const last = next && step(next, -1);
    if (last && bottom(last) <= end + EPS && top(next) - bottom(last) < REACH && end - top(next) < OVERLAP) cut = Math.max(cut, Math.min(inkTop(next) - EDGE, bottom(last) + REACH));
    return { item, delta, first: first - item.y, end: end - item.y, cut: cut - item.y, hide: hide - item.y };
  };
  const layoutFrom = (ref, limit) => layout(offsetFor(ref), top(ref), limit);

  // p を最後の部品にする画面（戻るとき・本の終わり）
  const layoutUpTo = (p, limit) => {
    let start = block(p).start;
    const end = bottom(p);
    if (end - offsetFor(start) > height - 1 + EPS) {
      const from = (Number.isFinite(limit) ? limit : end) - height * 0.9;
      return layout(from, from, limit);
    }
    for (;;) {
      const a = step(start, -1);
      if (!a || breakBetween(a, start)) break;
      const s = block(a).start;
      if (end - offsetFor(s) > height - 1 + EPS) break;
      start = s;
    }
    // p までは全部入る。次の画面との間の余白が画面の下にはみ出すときは、画面の下端で切る
    // （そうしないと「入りきらない」とみなして、離したくない見出しごと隠してしまう）
    return layoutFrom(start, Math.min(limit, offsetFor(start) + height - 1));
  };

  // pg の次の画面。本の終わりなら null
  const after = (pg) => {
    tops();
    // 次の画面とその先の分が入っていることを確かめる
    reachDown(() => pg.item.y + pg.delta + (1 + OPEN_SCREENS) * height);
    const find = () => overflow(pg.item.y + pg.delta, pg.item.y + pg.first, pg.item.y + pg.end);
    let over = find();
    while (!over && appendOne()) over = find();
    if (!over) return null;
    const offset = top(over) > pg.item.y + pg.first + EPS ? offsetFor(over) : -Infinity;
    const now = pg.item.y + pg.delta;
    if (offset > now + EPS) return layoutFrom(over);
    const from = now + height * 0.9; // 画面より高い部品は9割ずつ
    return layout(from, from);
  };

  // pg の前の画面。本の始めなら null
  const before = (pg) => {
    reachUp(() => pg.item.y + pg.first - BEHIND * height);
    const lead = () => {
      tops();
      return pg.item.y + pg.first;
    };
    const find = () => {
      const f = firstWhere(lead() - height, (r) => top(r) >= lead() - EPS);
      return f ? step(f, -1) : lastUnit();
    };
    let p = find();
    while (!p && prependOne()) p = find();
    if (!p) return null;
    const first = lead();
    if (bottom(p) > first + EPS) {
      // 高い部品の途中にいる
      const from = Math.max(offsetFor(p), pg.item.y + pg.delta - height * 0.9);
      return layout(from, Math.max(top(p), from), bottom(p));
    }
    return layoutUpTo(p, Math.max(bottom(p), (Math.max(bottom(p), first - 8) + first) / 2));
  };

  // 本の始めを左の段にした見開き
  const fromStart = () => {
    while (prependOne());
    const left = layoutFrom(step([items[0], -1], 1));
    commit(left, after(left));
  };
  // 本の終わりを出す（2段なら、終わりを右の段に。手前が無ければ始めから）
  const toEnd = (p) => {
    const last = layoutUpTo(p, Infinity);
    if (columns < 2) return commit(last);
    const left = before(last);
    if (left) commit(left, last);
    else fromStart();
  };
  // left を左の段にして出す
  const openFrom = (left) => commit(left, columns > 1 ? after(left) : null);

  // -------------------------------------------------- 足りない分を入れる
  const appendOne = () => {
    const ref = items.length ? flow.next(items[items.length - 1].ref) : null;
    if (!ref) return false;
    add([make(ref)], false);
    return true;
  };
  const prependOne = () => {
    const ref = items.length ? flow.prev(items[0].ref) : null;
    if (!ref) return false;
    add([make(ref)], true);
    return true;
  };
  // 本文の下端が y()（本文の上端からの値）を超えるまで足す
  const reachDown = (y) => {
    for (;;) {
      tops();
      const last = items[items.length - 1];
      if (last.y + last.h > y()) return;
      if (!appendOne()) return;
    }
  };
  // 本文の上端が y() より上になるまで足す（足すと本文の上端からの値がずれるので、毎回計算し直す）
  const reachUp = (y) => {
    for (;;) {
      tops();
      if (items[0].y < y()) return;
      if (!prependOne()) return;
    }
  };
  // ref の周りを入れ直す
  const load = (ref) => {
    clear();
    add([make(ref)], false);
  };

  // -------------------------------------------------- 場所
  // 画面 pg の先頭の部品と、最後の部品
  const span = (pg) => {
    const offset = pg.item.y + pg.delta;
    const end = pg.item.y + pg.end;
    const first = firstWhere(offset, (r) => bottom(r) > offset + EPS + 1);
    if (!first) return null;
    let last = first;
    for (let r = first; r && bottom(r) <= end + EPS; r = step(r, 1)) last = r;
    return { first, last };
  };
  const current = () => {
    tops();
    const offset = page.item.y + page.delta;
    const mine = span(page);
    if (!mine) return null;
    const { first } = mine;
    const [item] = first;
    const tail = right ?? page; // 見開きの終わりの側
    const last = (right && span(right)?.last) || mine.last;
    const start = Math.max(top(first), offset);
    let char = 0;
    // part：先頭が何か。-1＝かたまりの始め、null＝字、0以上＝字より前にある図など（partsOf の番号）
    let part = -1;
    if (first[1] > 0 || start > top(first) + 1) {
      const origin = content.getBoundingClientRect().top;
      char = firstCharAt(item.el, (r) => (r.top + r.bottom) / 2 - origin > start);
      part = partAt(item.el, char, start, bottom(first), top(first), origin);
    }
    const inside = item.h ? Math.min(0.9999, Math.max(0, (start - item.y) / item.h)) : 0;
    const previous = firstWhere(page.item.y + page.first - height, (r) => top(r) >= page.item.y + page.first - EPS);
    const unseen = previous ? step(previous, -1) : lastUnit();
    // flow.prev は前の章を読み解くことがあるので呼ばない（先読みが前を入れれば、本の最初まで正しくなる）
    const atStart = !unseen && same(items[0].ref, firstRef());
    const over = overflow(tail.item.y + tail.delta, tail.item.y + tail.first, tail.item.y + tail.end);
    const atEnd = !over && !flow.next(items[items.length - 1].ref);
    return { ref: { ...item.ref }, char, inside, part, last: { ...last[0].ref }, atStart, atEnd };
  };

  // 画面の先頭の部品（上端 from〜下端 to）が、字より上にある図などなら、その番号。字なら null
  const partAt = (el, char, start, to, from, origin) => {
    const r = el.textContent.trim() ? rectOfChar(el, char) : null;
    const middle = r ? (r.top + r.bottom) / 2 - origin : -Infinity;
    const textual = middle > start && middle < to;
    const boxes = partsOf(el).map(partBox);
    const at = boxes.findIndex((b) => {
      const c = (b.top + b.bottom) / 2 - origin;
      return b.height > 0 && c > from - 1 && c < to + 1;
    });
    if (at >= 0 && (!textual || boxes[at].bottom <= r.top + 1)) return at;
    return textual ? null : undefined;
  };

  const told = () => {
    const here = current();
    if (here) onShow?.(here);
    return here;
  };

  // -------------------------------------------------- 先読み
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(prefetch, PAUSE);
  };

  // 遠い側を外す。外したら true
  const trim = () => {
    tops();
    const offset = page.item.y + page.delta;
    let from = 0;
    while (from < page.item.i && items[from].y + items[from].h < offset - FAR * height) from++;
    let to = items.length;
    while (to - 1 > page.item.i && items[to - 1].y > offset + height + FAR * height) to--;
    let count = total;
    for (let i = 0; i < from; i++) count -= items[i].count;
    for (let i = to; i < items.length; i++) count -= items[i].count;
    while (count > LIMIT) {
      const behind = offset - (items[from].y + items[from].h);
      const ahead = items[to - 1].y - (offset + height);
      if (Math.max(behind, ahead) <= BEHIND * columns * height) break;
      if (behind > ahead && from < page.item.i) count -= items[from++].count;
      else if (to - 1 > page.item.i) count -= items[--to].count;
      else break;
    }
    if (from === 0 && to === items.length) return false;
    remove(to, items.length);
    remove(0, from);
    return true;
  };

  // 片側に、まとめて足す。章の読み解きに時間がかかったときは、並べるのは次の回にする
  const grow = (atStart) => {
    const began = performance.now();
    const list = [];
    let edge = atStart ? items[0].ref : items[items.length - 1].ref;
    let count = 0;
    while (count < BATCH) {
      const ref = atStart ? flow.prev(edge) : flow.next(edge);
      if (!ref) break;
      if (!list.length && performance.now() - began > BUDGET) return true;
      const item = make(ref);
      if (list.length && count + item.count > BATCH) break;
      list.push(item);
      count += item.count;
      edge = ref;
      if (performance.now() - began > BUDGET) break;
    }
    if (!list.length) return false;
    if (atStart) list.reverse();
    add(list, atStart);
    return true;
  };

  // 押されたときに待たせないように、部品を測っておく。並べるのと同じ回にはしない。測ったら true
  const measure = () => {
    const began = performance.now();
    let done = false;
    // 画面に近いものから
    const near = items.filter((x) => !x.units).sort((a, b) => Math.abs(a.i - page.item.i) - Math.abs(b.i - page.item.i));
    for (const item of near) {
      unitsOf(item);
      done = true;
      if (performance.now() - began > MEASURE_BUDGET) break;
    }
    return done;
  };

  function prefetch() {
    if (destroyed || !page) return;
    if (measure() || trim()) return later();
    tops();
    const offset = page.item.y + page.delta;
    const behind = offset - items[0].y;
    const last = items[items.length - 1];
    const ahead = last.y + last.h - (offset + height);
    const room = total < LIMIT;
    // 2段では1回に2画面ぶん送るので、先読みも倍
    if (ahead < AHEAD * columns * height && (room || ahead < BEHIND * columns * height) && grow(false)) return later();
    if (behind < BEHIND * columns * height && grow(true)) return later();
    if (weighing(page.item.ref.s)) later();
  }

  // 章のかたまりの重さ（残りの画面数の目安に使う）を、何回かに分けて数えておく。まだ残っていれば true
  function weighing(s) {
    if (sums.has(s)) return false;
    const began = performance.now();
    const section = flow.section(s);
    for (let k = weighed.get(s) ?? 0; k < section.count; k++) {
      section.weight(k);
      if (performance.now() - began > MEASURE_BUDGET) {
        weighed.set(s, k + 1);
        return true;
      }
    }
    sumOf(s);
    return false;
  }

  // -------------------------------------------------- 操作
  const run = (task) => {
    const done = queue.then(() => (destroyed ? false : task()));
    queue = done.catch(() => {});
    return done;
  };

  // 開き直すための場所。char が 0 で inside だけのときは、かたまりの高さの inside の所にある部品
  const spotOf = ({ ref, char = 0, inside = 0, part }) => ({ ref: { ...ref }, char, inside, part });

  const finish = (keepAnchor) => {
    const here = told();
    if (here && !keepAnchor) anchor = spotOf(here);
    later();
  };

  async function openAt(target) {
    clearTimeout(timer);
    await document.fonts.load(MATH_FONT);
    if (destroyed) return false;
    clear();
    content.style.visibility = 'hidden';
    side.style.visibility = 'hidden';
    setColumns();
    height = view.clientHeight;
    view.style.setProperty('--page-height', `${height}px`);
    if (target === 'end') {
      const ref = flow.last();
      if (!ref) return false;
      load(ref);
      while (!lastUnit() && prependOne());
      reachUp(() => items[items.length - 1].y - BEHIND * height);
      const p = lastUnit();
      if (!p) return false;
      toEnd(p);
      return true;
    }
    const { ref, char = 0, inside = 0, part } = target;
    load(ref);
    // 章の途中なら、前のかたまりも1つは入れる（見出しとの関係と、上の余白のため）。
    // 章のファイルの先頭では入れない（前の章の読み解きで、最初の画面が遅くなる。先読みがすぐ入れる）
    while (items[0].ref.k > 0 && prependOne() && !unitsOf(items[0]).length);
    const item = items.find((x) => same(x.ref, ref));
    tops();
    let found = unitsOf(item).length ? [item, 0] : step([item, -1], 1);
    while (!found && appendOne()) found = step([item, -1], 1);
    if (!found) {
      found = lastUnit();
      while (!found && prependOne()) found = lastUnit();
      if (!found) return false;
      toEnd(found);
      return true;
    }
    let charTop = null;
    if (part !== -1 && found[0] === item) {
      const origin = content.getBoundingClientRect().top;
      const middle = (r) => (r.top + r.bottom) / 2 - origin;
      const parts = part !== null && part >= 0 ? partsOf(item.el) : [];
      let y = null;
      if (parts.length) y = middle(partBox(parts[part] ?? parts[parts.length - 1]));
      else if (char > 0 || part === null) {
        const r = rectOfChar(item.el, char);
        y = middle(r);
        charTop = r.top - origin - 4 - item.y;
      } else if (inside > 0) y = item.y + inside * item.h;
      for (let n = found; y !== null && n && n[0] === item; n = step(n, 1)) {
        found = n;
        if (bottom(n) > y + EPS) break;
      }
    }
    reachDown(() => top(found) + OPEN_SCREENS * height);
    // 画面より高い部品の途中の文字は、その行の少し上から出す
    if (charTop !== null && bottom(found) - top(found) > height - 1 && item.y + charTop > top(found)) {
      const from = item.y + charTop;
      openFrom(layout(from, from));
    } else openFrom(layoutFrom(block(found).start));
    return true;
  }

  // 段の数を決め、幅をそろえる（2段にする条件はここだけ）
  function setColumns() {
    const stage = view.parentElement;
    const size = parseFloat(getComputedStyle(content).fontSize);
    columns = spread && stage.clientWidth > stage.clientHeight && (stage.clientWidth - GUTTER) / 2 >= NARROWEST * size ? 2 : 1;
    if (columns > 1) {
      view.style.maxWidth = `calc(${2 * WIDEST} * var(--size, 24px) + ${GUTTER}px)`;
      content.style.width = `calc(50% - ${GUTTER / 2}px)`;
      view.append(side);
    } else {
      view.style.maxWidth = '';
      content.style.width = '100%';
      side.remove();
    }
  }

  // history に残す形（かたまりは ref で覚える）
  const keep = (pg) => pg && { ...pg, item: null, ref: pg.item.ref };

  const forward = () => {
    if (!page) return false;
    const left = after(right ?? page);
    if (!left) return false;
    const next = columns > 1 ? after(left) : null;
    history.push([keep(page), keep(right)]);
    commit(left, next);
    finish(false);
    return true;
  };

  const backward = () => {
    if (!page) return false;
    const past = history.pop();
    if (past) {
      const find = (ref) => items.find((x) => same(x.ref, ref));
      if (!find(past[0].ref)) load(past[0].ref);
      while (past[1] && !find(past[1].ref) && appendOne());
      const restore = (kept) => {
        if (!kept) return null;
        const { ref, ...rest } = kept;
        return { ...rest, item: find(ref) };
      };
      const left = restore(past[0]);
      const next = restore(past[1]);
      // 描く前に、右の段に写すかたまりまで入れておく
      const end = next ?? left;
      reachDown(() => end.item.y + end.delta + OPEN_SCREENS * height);
      commit(left, next);
      finish(false);
      return true;
    }
    const near = before(page);
    if (!near) return false;
    if (columns < 2) commit(near);
    else {
      // 左の手前の2段。左に出すものが無ければ、本の始めから左に並べ直す
      const far = before(near);
      if (far) commit(far, near);
      else fromStart();
    }
    finish(false);
    return true;
  };

  // -------------------------------------------------- 残りの画面数の目安
  function sumOf(s) {
    let out = sums.get(s);
    if (!out) {
      const section = flow.section(s);
      out = [0];
      for (let k = 0; k < section.count; k++) out.push(out[k] + section.weight(k));
      sums.set(s, out);
    }
    return out;
  }

  function screensLeft() {
    if (!page) return 0;
    tops();
    const s = page.item.ref.s;
    const sum = sumOf(s);
    const tail = right ?? page;
    const end = tail.item.y + tail.end;
    const mine = items.filter((x) => x.ref.s === s);
    if (!mine.length) return 0;
    // 画面の下端までに読んだ重さ
    let read = sum[mine[0].ref.k];
    for (const x of mine) {
      if (x.y >= end) break;
      read = sum[x.ref.k] + (sum[x.ref.k + 1] - sum[x.ref.k]) * Math.min(1, (end - x.y) / (x.h || 1));
    }
    const last = mine[mine.length - 1];
    const span = last.y + last.h - mine[0].y;
    const perPixel = (sum[last.ref.k + 1] - sum[mine[0].ref.k]) / (span || 1);
    const rest = sum[sum.length - 1] - read;
    if (rest <= 0.5) return 0;
    return Math.max(1, Math.ceil(rest / (perPixel * height * columns) - 0.1)); // 2段なら見開きの数
  }

  // n 段目の見えている範囲（1段のときは view の幅いっぱい）
  function paneRect(n) {
    const v = view.getBoundingClientRect();
    const { hide, visible } = page ? seen[n] : { hide: 0, visible: 0 };
    const column = columns > 1 ? (n ? side : content).getBoundingClientRect() : v;
    return new DOMRect(column.left, v.top + hide, column.width, Math.max(0, Math.min(v.height, visible) - hide));
  }
  // 見えている段
  const panes = () => (right ? [content, side] : [content]).map((el, n) => ({ content: el, rect: paneRect(n) }));
  // ref のかたまりの、段ごとの要素。右の段は写し
  function elementsAt(ref) {
    const item = items.find((x) => same(x.ref, ref));
    if (!item) return [];
    const out = [{ el: item.el, rect: paneRect(0) }];
    if (right && copies.has(item)) out.push({ el: copies.get(item), rect: paneRect(1) });
    return out;
  }

  return {
    content,
    contents: [content, side],
    get columns() {
      return columns;
    },
    open: (target) => run(async () => {
      history = [];
      if (!(await openAt(target))) return false;
      anchor = target === 'end' ? null : spotOf(target);
      finish(anchor !== null);
      return true;
    }),
    next: () => run(forward),
    prev: () => run(backward),
    relayout: () => run(async () => {
      history = [];
      if (!anchor) return false;
      if (!(await openAt(anchor))) return false;
      finish(true);
      return true;
    }),
    here: () => (page ? current() : null),
    screensLeft,
    rectOf(ref, char = 0) {
      const found = elementsAt(ref);
      const rects = found.map((x) => rectOfChar(x.el, char));
      const i = rects.findIndex((r, n) => r.bottom > found[n].rect.top && r.top < found[n].rect.bottom);
      return rects[Math.max(0, i)] ?? null;
    },
    elementAt: (ref) => items.find((x) => same(x.ref, ref))?.el ?? null,
    elementsAt,
    visibleRect: () => paneRect(0),
    panes,
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      content.remove();
      side.remove();
      items = [];
      if (saved === null) view.removeAttribute('style');
      else view.setAttribute('style', saved);
    },
  };
}
