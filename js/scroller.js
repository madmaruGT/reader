// 縦に動かす読み方：本全体の「かたまり」の並び（flow.js）のうち、読んでいる所の前後だけを画面に入れて、指やホイールで縦に動かす。
//   createScroller(view, flow, { onShow }) → pager.js の createPager と同じ形
//     { content, contents, columns, open, next, prev, relayout, here, screensLeft, rectOf, elementAt, elementsAt, visibleRect, panes, destroy }
//     縦に動かすときは、いつも1段（contents は content だけ）
//   ほかに coasting()：指やホイールで動かしている最中か（その時に触れたのは「止める」操作とみなす）
//   onShow(here, { scrolled })：scrolled は、前に知らせてから利用者が動かした量（画面の数）
//
// 画面の中で動くのは view だけ。下は、残り2画面を切ったら動いている間にも足す。上に足す・遠くを外すのは、
// 動きが0.2秒止まり、指が離れているときだけ（動いている最中に位置を直すと、勢いが止まるため）。
// 位置を直すときは、見えているかたまりの画面の上の位置が変わらないように scrollTop を合わせる。
import { partsOf } from './pager.js';

const STILL = 200; // これだけ動きが無ければ「止まった」
const PAUSE = 30; // 続けて足すときの間（ms）
const BEHIND = 2; // 画面の上に持っておく画面の数
const NEAR = 2; // 下の残りがこれを切ったら、動いている間も足す
const AHEAD = 3; // 止まっている間に、下に持っておく画面の数
const FAR = 8; // これより離れたら外す
const LIMIT = 12000; // 画面に入れる要素の数の上限
const BATCH = 60; // 1回に足す要素の数の目安（少なめ。大きいと、並べる間、動きが止まって見える）
const BUDGET = 15; // 1回で、要素を作るのに使う時間の目安（ms）
const SOON = 60; // 章の残りのかたまりがこれ以下なら、次の章を読み解いておく
const GAP = 2; // 行を画面の上端に合わせるときの、すき間
const MATH_FONT = '24px "STIX Two Math"';

// ------------------------------------------------------------------ 行と部品（pager.js の測り方を、縦に動かすのに要る分だけ）
const range = document.createRange();
const textRects = (node) => {
  range.selectNodeContents(node);
  return [...range.getClientRects()].filter((r) => r.width > 0.3 && r.height > 0.3);
};

// el の中の行・図・表の1行。上端と下端は el の上端からの距離
function linesOf(el) {
  const rects = [];
  const visit = (node) => {
    if (node.nodeType === 3) rects.push(...textRects(node));
    else if (node.nodeType === 1 && !node.hidden) {
      const tag = node.localName;
      if (tag === 'ruby') {
        const all = [node, ...node.querySelectorAll('rt')].map((e) => e.getBoundingClientRect()).filter((r) => r.height > 0.3);
        if (all.length) rects.push({ top: Math.min(...all.map((r) => r.top)), bottom: Math.max(...all.map((r) => r.bottom)) });
      } else if (['img', 'svg', 'math', 'video', 'hr', 'tr'].includes(tag)) {
        const r = node.getBoundingClientRect();
        if (r.height > 0.3) rects.push(r);
      } else for (const c of node.childNodes) visit(c);
    }
  };
  visit(el);
  const base = el.getBoundingClientRect().top;
  rects.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const out = [];
  for (const r of rects) {
    const u = out[out.length - 1];
    const top = r.top - base;
    const bottom = r.bottom - base;
    if (u && Math.min(u.bottom, bottom) - top >= 0.5 * Math.min(u.bottom - u.top, bottom - top)) u.bottom = Math.max(u.bottom, bottom);
    else out.push({ top, bottom });
  }
  return out;
}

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

// 列より広い、行の途中の数式は、その部分だけ横に動かせるようにする（pager.js の widen と同じ扱い）
function widen(elements, content) {
  const limit = content.clientWidth;
  const inners = new Map();
  const inner = (el) => {
    if (!inners.has(el)) {
      const style = getComputedStyle(el);
      inners.set(el, el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight));
    }
    return inners.get(el);
  };
  const holderOf = (node, el) => node.closest('p, li, dd, dt, blockquote, figure, pre, div, h1, h2, h3, h4, h5, h6') ?? el;
  const wide = [];
  const loose = [];
  for (const el of elements) {
    for (const math of el.localName === 'math' ? [el] : el.getElementsByTagName('math')) {
      if (math.getAttribute('display') === 'block' || math.closest('table, .hscroll-inline, div.eq')) continue;
      const width = math.getBoundingClientRect().width;
      if (width > limit * 0.6 && width > inner(holderOf(math, el)) + 1) wide.push(math);
    }
    for (const keep of el.querySelectorAll('.keep, ruby')) {
      const width = keep.getBoundingClientRect().width;
      if (width > limit * 0.6 && width > inner(holderOf(keep, el)) + 1) loose.push(keep);
    }
  }
  for (const keep of loose) {
    for (const e of [keep, ...keep.querySelectorAll('rt')]) e.style.whiteSpace = 'normal';
  }
  for (const math of wide) {
    const span = document.createElement('span');
    span.className = 'hscroll-inline';
    math.replaceWith(span);
    span.append(math);
  }
}

// ------------------------------------------------------------------ 縦に動かす
export function createScroller(view, flow, { onShow } = {}) {
  const saved = view.getAttribute('style');
  Object.assign(view.style, { overflowX: 'hidden', overflowY: 'auto', overflowAnchor: 'none', overscrollBehavior: 'contain' });
  if (getComputedStyle(view).position === 'static') view.style.position = 'relative';
  const content = document.createElement('div');
  content.className = 'book-content';
  Object.assign(content.style, { display: 'flow-root', position: 'relative', overflowAnchor: 'none' });
  view.append(content);
  const life = new AbortController();
  const listen = (target, type, fn) => target.addEventListener(type, fn, { signal: life.signal, passive: true });

  let items = []; // 画面に入れているかたまり（本の順で、間は抜けない）{ ref, el, count, lines }
  let total = 0;
  let height = 0;
  let expected = 0; // こちらで合わせた scrollTop。これと違えば、利用者が動かした
  let lastScroll = -Infinity; // 利用者が動かした時
  let scrolled = 0; // 知らせていない、利用者が動かした量（画面の数）
  let touching = false;
  let history = []; // next() で通った画面 { ref, top }
  let anchor = null; // 読んでいる場所
  let bookFirst = null;
  const sums = new Map(); // 章の番号 → かたまりの重さの積み上げ
  let timer = 0;
  let queue = Promise.resolve();
  let destroyed = false;

  const same = (a, b) => !!a && !!b && a.s === b.s && a.k === b.k;
  const firstRef = () => (bookFirst ??= flow.first());
  const origin = () => view.getBoundingClientRect().top;
  const boxOf = (item) => {
    const r = item.el.getBoundingClientRect();
    const o = origin();
    return { top: r.top - o, bottom: r.bottom - o };
  };

  // -------------------------------------------------- 位置
  // 利用者が動かした分を数える
  const track = () => {
    const at = view.scrollTop;
    if (Math.abs(at - expected) <= 1) return false;
    scrolled += Math.abs(at - expected) / (height || 1);
    expected = at;
    lastScroll = performance.now();
    history = [];
    return true;
  };
  const setTop = (value) => {
    view.scrollTop = value;
    expected = view.scrollTop;
  };
  // いちばん上に見えているかたまりの番号
  const firstShown = (y = 0) => {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (boxOf(items[mid]).bottom > y) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  // change() の前後で、見えている所を動かさない
  const holding = (change) => {
    track();
    const mark = items[Math.min(firstShown(1), items.length - 1)];
    const was = mark ? boxOf(mark).top : 0;
    change();
    if (mark?.el.isConnected) {
      const moved = boxOf(mark).top - was;
      if (Math.abs(moved) > 0.01) setTop(view.scrollTop + moved);
    }
    expected = view.scrollTop;
  };

  // -------------------------------------------------- 画面に入れる・外す
  const make = (ref) => {
    const el = flow.render(ref);
    // 大きな章の前は、改ページの代わりに広めの余白
    if (flow.newPage(ref) && !same(ref, firstRef())) el.classList.add('rd-break');
    return { ref, el, count: el.getElementsByTagName('*').length + 1, lines: null };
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
      for (const img of item.el.querySelectorAll('img:not([width])')) {
        if (!img.complete) img.addEventListener('load', () => { item.lines = null; }, { once: true });
      }
    }
    widen(list.map((x) => x.el), content);
  };
  const add = (list, atStart) => {
    if (atStart) holding(() => insert(list, true));
    else insert(list, false);
  };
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
  const below = () => boxOf(items[items.length - 1]).bottom - height; // 画面より下にある分
  const above = () => -boxOf(items[0]).top;
  const reachDown = (px) => {
    while (below() < px && appendOne());
  };
  const reachUp = (px) => {
    while (above() < px && prependOne());
  };
  const clear = () => {
    content.textContent = '';
    content.style.paddingBottom = '';
    items = [];
    total = 0;
    setTop(0);
  };
  const load = (ref) => {
    clear();
    add([make(ref)], false);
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

  // 遠い側を外す。外したら true
  const trim = () => {
    const now = firstShown(1);
    const boxes = items.map(boxOf);
    let from = 0;
    let to = items.length;
    let count = total;
    while (from < now - 1 && boxes[from].bottom < -FAR * height) count -= items[from++].count;
    while (to - 1 > now + 1 && boxes[to - 1].top > (FAR + 1) * height) count -= items[--to].count;
    while (count > LIMIT) {
      const behind = -boxes[from].bottom;
      const ahead = boxes[to - 1].top - height;
      if (Math.max(behind, ahead) <= AHEAD * height) break;
      if (behind > ahead && from < now - 1) count -= items[from++].count;
      else if (to - 1 > now + 1) count -= items[--to].count;
      else break;
    }
    if (from === 0 && to === items.length) return false;
    const drop = (list) => {
      for (const item of list) {
        total -= item.count;
        item.el.remove();
      }
    };
    drop(items.splice(to));
    if (from) holding(() => drop(items.splice(0, from)));
    return true;
  };

  // -------------------------------------------------- 行
  const lines = (item) => (item.lines ??= linesOf(item.el));
  // 画面の座標（view の上端が 0）で from〜to にかかる行
  const linesIn = (from, to) => {
    const out = [];
    for (let i = firstShown(from - 1); i < items.length; i++) {
      const item = items[i];
      const box = boxOf(item);
      if (box.top > to) break;
      lines(item).forEach((u, j) => {
        const top = box.top + u.top;
        const bottom = box.top + u.bottom;
        if (bottom > from && top < to) out.push({ item, j, top, bottom });
      });
    }
    return out;
  };

  // -------------------------------------------------- 場所
  // 字より上にある図などが先頭なら、その番号。字なら null
  const partAt = (el, char, from, to) => {
    const o = origin();
    const r = el.textContent.trim() ? rectOfChar(el, char) : null;
    const middle = r ? (r.top + r.bottom) / 2 - o : -Infinity;
    const textual = middle > from - 1 && middle < to + 1;
    const boxes = partsOf(el).map((e) => e.getBoundingClientRect());
    const at = boxes.findIndex((b) => {
      const c = (b.top + b.bottom) / 2 - o;
      return b.height > 0 && c > from - 1 && c < to + 1;
    });
    if (at >= 0 && (!textual || boxes[at].bottom <= r.top + 1)) return at;
    return textual ? null : undefined;
  };

  const current = () => {
    if (!items.length) return null;
    const seen = linesIn(0, height);
    let first = seen.find((u) => (u.top + u.bottom) / 2 > 0) ?? seen[0];
    if (!first) { // 余白だけが見えているときは、次の行
      first = linesIn(0, height * 3)[0] ?? linesIn(-height * 3, height).at(-1);
      if (!first) return null;
    }
    const { item } = first;
    const box = boxOf(item);
    let char = 0;
    let part = -1;
    if (first.j > 0 || first.top < -1) {
      const o = origin();
      const start = first.top - 0.5;
      char = firstCharAt(item.el, (r) => (r.top + r.bottom) / 2 - o > start);
      part = partAt(item.el, char, start, first.bottom);
    }
    const size = box.bottom - box.top;
    const inside = size ? Math.min(0.9999, Math.max(0, (Math.max(first.top, 0) - box.top) / size)) : 0;
    const whole = seen.filter((u) => u.bottom <= height + 1);
    const last = whole.length ? whole[whole.length - 1].item : item;
    const atStart = view.scrollTop <= 1 && same(items[0].ref, firstRef());
    const atEnd = view.scrollTop >= view.scrollHeight - view.clientHeight - 1.5 && !flow.next(items[items.length - 1].ref);
    return { ref: { ...item.ref }, char, inside, part, last: { ...last.ref }, atStart, atEnd };
  };

  const spotOf = ({ ref, char = 0, inside = 0, part }) => ({ ref: { ...ref }, char, inside, part });
  const told = (keepAnchor) => {
    const here = current();
    if (!here) return;
    if (!keepAnchor) anchor = spotOf(here);
    const info = { scrolled };
    scrolled = 0;
    onShow?.(here, info);
  };

  // -------------------------------------------------- 止まるのを待って、知らせる・足す・外す
  let dirty = false;
  const schedule = (ms) => {
    if (!timer && !destroyed) timer = setTimeout(tick, ms);
  };
  function tick() {
    timer = 0;
    if (destroyed || !items.length) return;
    if (track()) dirty = true;
    const still = !touching && performance.now() - lastScroll >= STILL;
    if (dirty && still) {
      dirty = false;
      told(false);
    }
    if (below() < NEAR * height && grow(false)) return schedule(PAUSE);
    if (!still) return schedule(PAUSE * 2);
    if (below() < AHEAD * height && total < LIMIT && grow(false)) return schedule(PAUSE);
    if (above() < BEHIND * height && grow(true)) return schedule(PAUSE);
    if (trim()) return schedule(PAUSE);
    if (prepare()) return schedule(PAUSE);
  }
  // かたまりの重さ（割合の表示に使う）は、止まっている間に少しずつ数えておく。章の終わりが近ければ、
  // 次の章もここで読み解く（動かしている最中に待たせない。読み解きは分けられないので、近くなるまではしない）。
  // まだ残っていれば true
  const weighed = new Map(); // 章の番号 → 数え終えたかたまりの数
  function prepare() {
    const { s, k } = items[Math.min(firstShown(1), items.length - 1)].ref;
    const count = flow.section(s).count;
    const next = count - k <= SOON ? flow.next({ s, k: count - 1 }) : null;
    const began = performance.now();
    for (const n of next ? [s, next.s] : [s]) {
      const section = flow.section(n);
      for (let i = weighed.get(n) ?? 0; i < section.count; i++) {
        if (performance.now() - began > BUDGET) {
          weighed.set(n, i);
          return true;
        }
        section.weight(i);
      }
      weighed.set(n, section.count);
    }
    return false;
  }

  listen(view, 'scroll', () => {
    if (!track()) return;
    dirty = true;
    schedule(PAUSE);
  });
  listen(view, 'touchstart', () => { touching = true; });
  for (const type of ['touchend', 'touchcancel']) {
    listen(view, type, (event) => {
      if (event.touches.length) return;
      touching = false;
      schedule(STILL);
    });
  }
  // PC で、横の送り棒をつかんでいる間も「指が離れていない」
  listen(view, 'pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.target === view) touching = true;
  });
  listen(window, 'pointerup', (event) => {
    if (event.pointerType === 'mouse') touching = false;
  });

  // -------------------------------------------------- 操作
  const run = (task) => {
    const done = queue.then(() => (destroyed ? false : task()));
    queue = done.catch(() => {});
    return done;
  };
  const finish = (keepAnchor) => {
    dirty = false;
    told(keepAnchor);
    schedule(PAUSE);
  };

  async function openAt(target) {
    clearTimeout(timer);
    timer = 0;
    await document.fonts.load(MATH_FONT);
    if (destroyed) return false;
    clear();
    height = view.clientHeight;
    view.style.setProperty('--page-height', `${height}px`);
    if (target === 'end') {
      const ref = flow.last();
      if (!ref) return false;
      load(ref);
      reachUp(BEHIND * height);
      setTop(view.scrollHeight);
      scrolled = 0;
      return true;
    }
    const { ref, char = 0, inside = 0, part } = target;
    load(ref);
    const item = items[0];
    // 章の途中なら、前のかたまりも1つは入れる（前の章は、止まってから）
    if (ref.k > 0) prependOne();
    reachDown(height);
    let y = boxOf(item).top;
    if (part !== -1) {
      const o = origin();
      const parts = part !== null && part >= 0 ? partsOf(item.el) : [];
      let spot = null;
      if (parts.length) spot = (parts[part] ?? parts[parts.length - 1]).getBoundingClientRect();
      else if (char > 0 || part === null) spot = rectOfChar(item.el, char);
      let middle = spot ? (spot.top + spot.bottom) / 2 - o : null;
      if (middle === null && inside > 0) middle = y + inside * (boxOf(item).bottom - y);
      if (middle !== null) {
        const top = y;
        const line = lines(item).find((u) => top + u.bottom > middle);
        if (line) {
          y = top + line.top - GAP;
          // 画面より高い部品の途中の文字は、その行の少し上から出す
          if (line.bottom - line.top > height && spot) y = Math.max(y, spot.top - o - 4);
        }
      }
    }
    reachDown(Math.max(height, y + height));
    // 本の始めは、見出しの上の余白も出す
    const bookStart = same(ref, firstRef()) && !char && (part === -1 || (part === undefined && !inside));
    const top = bookStart ? 0 : view.scrollTop + y;
    // 本の終わりの近くでも、指した所が画面の上に来るように、足りない分の余白を下に足す
    const short = top - (view.scrollHeight - view.clientHeight);
    if (short > 0.5 && !flow.next(items[items.length - 1].ref)) content.style.paddingBottom = `${Math.ceil(short)}px`;
    setTop(top);
    scrolled = 0;
    return true;
  }

  const forward = () => {
    if (!items.length) return false;
    track();
    reachDown(2 * height);
    const max = view.scrollHeight - view.clientHeight;
    if (view.scrollTop >= max - 1) return false;
    const seen = linesIn(-1, height * 2);
    const kept = seen.filter((u) => u.top >= -1 && u.bottom <= height + 1).at(-1);
    const cut = seen.find((u) => u.bottom > height + 1 && u.top > -1);
    let delta = kept ? kept.top - GAP : 0;
    // 残す1行のせいで次のもの（図など）が入りきらないときは、そのものから
    if (kept && cut && cut.bottom - cut.top <= height && cut.bottom - kept.top + GAP > height) delta = cut.top - GAP;
    if (delta <= 1) delta = cut && cut.top > 8 ? cut.top - GAP : height * 0.9;
    const item = items[firstShown(1)];
    history.push({ ref: { ...item.ref }, top: boxOf(item).top });
    setTop(view.scrollTop + delta);
    finish(false);
    return true;
  };

  const backward = () => {
    if (!items.length) return false;
    track();
    const past = history.pop();
    if (past) {
      let item = items.find((x) => same(x.ref, past.ref));
      if (!item) {
        load(past.ref);
        [item] = items;
      }
      reachUp(height);
      reachDown(2 * height);
      setTop(view.scrollTop + boxOf(item).top - past.top);
      finish(false);
      return true;
    }
    reachUp(BEHIND * height);
    if (view.scrollTop <= 1) return false;
    content.style.paddingBottom = '';
    const first = linesIn(-GAP - 1, height).find((u) => u.top >= -GAP - 1);
    let delta = (first && first.bottom - first.top < height * 0.9 ? first.bottom : 0) - height;
    if (delta >= -1) delta = -height * 0.9;
    const line = linesIn(delta, delta + height).find((u) => u.top >= delta - 0.5);
    if (line && line.top < -1 && line.top - delta < height / 2) delta = line.top - GAP;
    setTop(view.scrollTop + delta);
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
    if (!items.length) return 0;
    const s = items[Math.min(firstShown(1), items.length - 1)].ref.s;
    const sum = sumOf(s);
    const mine = items.filter((x) => x.ref.s === s);
    const boxes = mine.map(boxOf);
    let read = sum[mine[0].ref.k];
    mine.forEach((x, i) => {
      const b = boxes[i];
      if (b.top < height) read = sum[x.ref.k] + (sum[x.ref.k + 1] - sum[x.ref.k]) * Math.min(1, (height - b.top) / (b.bottom - b.top || 1));
    });
    const last = mine[mine.length - 1];
    const perPixel = (sum[last.ref.k + 1] - sum[mine[0].ref.k]) / (boxes[boxes.length - 1].bottom - boxes[0].top || 1);
    const rest = sum[sum.length - 1] - read;
    if (rest <= 0.5) return 0;
    return Math.max(1, Math.ceil(rest / (perPixel * height) - 0.1));
  }

  const visibleRect = () => {
    const v = view.getBoundingClientRect();
    return new DOMRect(v.left, v.top, v.width, v.height);
  };
  const elementAt = (ref) => items.find((x) => same(x.ref, ref))?.el ?? null;

  return {
    content,
    contents: [content],
    columns: 1,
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
    here: () => current(),
    screensLeft,
    coasting: () => performance.now() - lastScroll < STILL,
    rectOf(ref, char = 0) {
      const item = items.find((x) => same(x.ref, ref));
      return item ? rectOfChar(item.el, char) : null;
    },
    elementAt,
    elementsAt(ref) {
      const el = elementAt(ref);
      return el ? [{ el, rect: visibleRect() }] : [];
    },
    visibleRect,
    panes: () => [{ content, rect: visibleRect() }],
    destroy() {
      destroyed = true;
      clearTimeout(timer);
      life.abort();
      content.remove();
      items = [];
      if (saved === null) view.removeAttribute('style');
      else view.setAttribute('style', saved);
    },
  };
}
