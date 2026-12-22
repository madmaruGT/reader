// 方式B（本命）：中身を普通に縦に並べ、1画面ずつ送る。行・別行の数式・画像・表の1行を「切ってはいけない部品」とする。
// createPager(view, content, { onChange }) → { layout, next, prev, toStart, toEnd, current, goTo, visibleRect, destroy }
// 位置の単位はすべて content の上端からの画素（content.style.transform で上にずらし、clipPath で出す所を決める）。
// この前半の共通部品は pager_columns.js も使う。

const EPS = 0.6; // この大きさの誤差は「同じ位置」とみなす
const ATOMIC = new Set(['img', 'svg', 'math', 'video']);
const tagOf = (el) => el.localName;
const isAtomicBlock = (el) => tagOf(el) === 'table' || ATOMIC.has(tagOf(el)) || (tagOf(el) === 'div' && el.classList.contains('eq'));
const isInline = (display) => display === 'contents' || display === 'math' || display.startsWith('inline') || display.startsWith('ruby');

// ------------------------------------------------------------------ 中身を「かたまり」（段落・表など）に分ける
export function buildChunks(content) {
  const chunks = [];
  const visit = (el) => {
    let run = [];
    const flush = () => {
      if (run.some((n) => n.nodeType === 1 || n.textContent.trim())) chunks.push({ el, nodes: run });
      run = [];
    };
    for (const node of el.childNodes) {
      if (node.nodeType === 3) run.push(node);
      else if (node.nodeType === 1) {
        const display = getComputedStyle(node).display;
        if (display === 'none') continue;
        if (isAtomicBlock(node) && !(ATOMIC.has(tagOf(node)) && isInline(display))) {
          flush();
          chunks.push({ el: node, nodes: [node] });
        } else if (isInline(display)) run.push(node);
        else {
          flush();
          visit(node);
        }
      }
    }
    flush();
  };
  visit(content);
  return chunks;
}

const range = document.createRange();
const textRects = (node) => {
  range.selectNodeContents(node);
  return [...range.getClientRects()].filter((r) => r.width > 0.3 && r.height > 0.3);
};
const box = (r) => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
const join = (a, b) => ({ left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) });

// ルビの読み（rt）は元の字と別の箱になるので、真下の元の字の箱にまとめる
function rubyRects(ruby, out) {
  const base = [];
  const above = [];
  const visit = (node, into) => {
    if (node.nodeType === 3) into.push(...textRects(node).map(box));
    else if (node.nodeType === 1 && tagOf(node) !== 'rp' && getComputedStyle(node).display !== 'none') {
      if (ATOMIC.has(tagOf(node))) into.push(box(node.getBoundingClientRect()));
      else for (const c of node.childNodes) visit(c, tagOf(node) === 'rt' ? above : into);
    }
  };
  for (const c of ruby.childNodes) visit(c, base);
  if (!base.length) base.push(...above.splice(0));
  for (const r of above) {
    let best = 0;
    let score = Infinity;
    base.forEach((b, i) => {
      const gapX = Math.max(0, b.left - r.right, r.left - b.right);
      const s = Math.abs(b.top - r.bottom) + gapX;
      if (s < score) [best, score] = [i, s];
    });
    base[best] = join(base[best], r);
  }
  out.push(...base);
}

// 表の行。縦にまたがるセル（rowspan）でつながった行は1つの組にする
function tableRects(table, out) {
  for (const c of table.children) if (tagOf(c) === 'caption') collect(c, out);
  const rows = [...table.rows];
  let group = null;
  let end = -1;
  rows.forEach((row, i) => {
    let r = box(row.getBoundingClientRect());
    for (const cell of row.cells) {
      r = join(r, box(cell.getBoundingClientRect()));
      end = Math.max(end, i + (cell.rowSpan || rows.length - i) - 1);
    }
    end = Math.max(end, i);
    group = group ? join(group, r) : r;
    if (i >= end || i === rows.length - 1) {
      out.push({ ...group, solid: true });
      group = null;
    }
  });
}

// node の中の「切ってはいけない箱」を画面の座標で集める
function collect(node, out) {
  if (node.nodeType === 3) {
    out.push(...textRects(node).map(box));
    return;
  }
  if (node.nodeType !== 1) return;
  if (getComputedStyle(node).display === 'none') return;
  const tag = tagOf(node);
  if (ATOMIC.has(tag) || (tag === 'div' && node.classList.contains('eq')) || tag === 'br') {
    if (tag !== 'br') out.push({ ...box(node.getBoundingClientRect()), solid: true });
  } else if (tag === 'ruby') rubyRects(node, out);
  else if (tag === 'table') tableRects(node, out);
  else for (const c of node.childNodes) collect(c, out);
}

// 縦に大きく重なる箱を1行にまとめる。少し重なるだけではまとめない（行が次々つながらないように）
export function mergeLines(rects) {
  rects.sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  const units = [];
  for (const r of rects) {
    const u = units[units.length - 1];
    if (u && Math.min(u.bottom, r.bottom) - r.top >= 0.5 * Math.min(u.bottom - u.top, r.bottom - r.top)) {
      u.bottom = Math.max(u.bottom, r.bottom);
    } else units.push({ top: r.top, bottom: r.bottom });
  }
  return units;
}

export function chunkRect(chunk) {
  if (chunk.nodes.length === 1 && chunk.nodes[0].nodeType === 1) return chunk.nodes[0].getBoundingClientRect();
  range.setStartBefore(chunk.nodes[0]);
  range.setEndAfter(chunk.nodes[chunk.nodes.length - 1]);
  return range.getBoundingClientRect();
}

export function chunkFragments(chunk) {
  const out = [];
  for (const n of chunk.nodes) collect(n, out);
  return out;
}

// ------------------------------------------------------------------ 読み込み待ちと、横に長い数式
export function widenInlineMath(content) {
  const limit = content.clientWidth - parseFloat(getComputedStyle(content).paddingLeft) * 2;
  for (const math of content.querySelectorAll('math:not([display="block"])')) {
    if (math.parentElement.classList.contains('hscroll-inline')) continue;
    if (math.getBoundingClientRect().width > limit + 1) {
      const span = document.createElement('span');
      span.className = 'hscroll-inline';
      math.replaceWith(span);
      span.appendChild(math);
    }
  }
}

// フォントと画像を待つ（画像は最大3秒）。遅れて届いた画像があれば onLate を呼ぶ
export async function waitReady(content, onLate) {
  content.getBoundingClientRect(); // 一度並べて、要るフォントの読み込みを始めさせる
  const pending = [...content.querySelectorAll('img')].filter((img) => !img.complete);
  const images = Promise.all(pending.map((img) => new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  })));
  let timer;
  let late = false;
  await Promise.race([images, new Promise((r) => { timer = setTimeout(() => { late = true; r(); }, 3000); })]);
  clearTimeout(timer);
  await document.fonts.ready;
  if (late) for (const img of pending) if (!img.complete) img.addEventListener('load', onLate, { once: true });
}

// ------------------------------------------------------------------ 読んでいる場所（段落と文字の位置）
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
export function firstCharAt(el, isAfter) {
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

// el の先頭から charOffset 文字目の箱（文字が無ければ el の箱）
export function rectOfChar(el, charOffset) {
  let rest = charOffset;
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

// ------------------------------------------------------------------ 方式B
export function createPager(view, content, { onChange } = {}) {
  const saved = { view: view.getAttribute('style'), content: content.getAttribute('style') };
  view.style.overflow = 'hidden';
  if (getComputedStyle(view).position === 'static') view.style.position = 'relative';
  Object.assign(content.style, { position: 'absolute', top: '0', left: '0', width: '100%' });
  content.classList.add('book-content');

  let chunks = [];
  let ready = false;
  let height = 0;
  let base = 0; // content の画面上の上端（ずらし込み）
  let shown = 0; // 画面の上端から、本の中身を出している高さ
  let page = null; // { offset: 画面上端の位置, first: 先頭の部品の上端, end: ここより下は隠す }
  let anchor = null;
  let destroyed = false;

  const origin = () => content.getBoundingClientRect().top;
  const rectAt = (i) => {
    const c = chunks[i];
    if (!c.rect) {
      const r = chunkRect(c);
      c.rect = { top: r.top - base, bottom: r.bottom - base };
    }
    return c.rect;
  };
  const unitsOf = (i) => {
    const c = chunks[i];
    c.units ??= mergeLines(chunkFragments(c).map((r) => ({ top: r.top - base, bottom: r.bottom - base })));
    return c.units;
  };
  // y より下に終わる最初のかたまりの番号（かたまりは上から順に並んでいる）
  const chunkFrom = (y) => {
    let lo = 0;
    let hi = chunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rectAt(mid).bottom > y) hi = mid;
      else lo = mid + 1;
    }
    return Math.max(0, lo - 2); // 行の箱はかたまりの箱から少しはみ出すことがある
  };
  // 部品を [かたまり番号, 部品番号] で指す。前後へ1つずつたどる
  const step = (ref, dir) => {
    let [i, j] = ref;
    j += dir;
    while (i >= 0 && i < chunks.length) {
      if (j >= 0 && j < unitsOf(i).length) return [i, j];
      i += dir;
      if (i < 0 || i >= chunks.length) break;
      j = dir > 0 ? 0 : unitsOf(i).length - 1;
    }
    return null;
  };
  const unit = (ref) => unitsOf(ref[0])[ref[1]];
  const firstWhere = (y, test) => {
    if (!chunks.length) return null;
    let ref = step([chunkFrom(y), -1], 1);
    while (ref && !test(unit(ref))) ref = step(ref, 1);
    return ref;
  };
  const lastRef = () => (chunks.length ? step([chunks.length - 1, unitsOf(chunks.length - 1).length], -1) : null);
  // 先頭の部品より上の、いちばん近い部品
  const lastBefore = (top) => {
    const ref = firstWhere(top, (u) => u.top >= top - EPS);
    return ref ? step(ref, -1) : lastRef();
  };
  // 部品を先頭にするときの画面上端。上の行が覗かないように、すき間の半分（最大4画素）だけ上。
  // 画面ぎりぎりの高さの部品は、下が欠けないように余白を詰める（画素への切り捨て分の1画素を残す）
  const offsetFor = (ref) => {
    const u = unit(ref);
    const above = step(ref, -1);
    const gap = u.top - (above ? unit(above).bottom : u.top - 8);
    return u.top - Math.max(0, Math.min(4, gap / 2, height - (u.bottom - u.top) - 1));
  };

  // offset から表示する。limit より下は出さない
  const show = (offset, first, limit = Infinity) => {
    const dpr = window.devicePixelRatio || 1;
    const top = Math.floor(offset * dpr + 0.01) / dpr;
    const bound = Math.min(top + height, limit);
    const over = firstWhere(top, (u) => u.bottom > bound + EPS);
    let end = bound;
    if (over) {
      const u = unit(over);
      const prevRef = step(over, -1);
      const prevBottom = prevRef ? unit(prevRef).bottom : -Infinity;
      // 画面の先頭から入らないほど高い部品は、見える所まで出す。途中からの部品は白い板で隠す
      if (u.top > first + EPS) end = Math.min(bound, Math.max(prevBottom, (Math.max(prevBottom, u.top - 8) + u.top) / 2));
    }
    page = { offset: top, first, end };
    content.style.transform = `translateY(${-top}px)`;
    const visible = Math.max(0, Math.min(height, Math.round((end - top) * dpr) / dpr));
    shown = visible;
    // 出さない所は、上に白い板を重ねるのではなく、本の中身そのものを切り抜く。
    // 板だと、画面の倍率や高さの端数の丸め方で、端の1画素に下の中身が見えることがある
    content.style.clipPath = `inset(${top}px -100px calc(100% - ${top + visible}px) -100px)`;
    base = origin();
    onChange?.({ atStart: atStart(), atEnd: atEnd() });
  };
  const showUnit = (ref, limit) => show(offsetFor(ref), unit(ref).top, limit);

  const atStart = () => !page || !lastBefore(page.first);
  const atEnd = () => !page || !firstWhere(page.end, (u) => u.bottom > page.end + EPS);

  const rememberPlace = () => {
    anchor = current();
  };

  function current() {
    if (!page) return { element: null, charOffset: 0, atStart: true, atEnd: true };
    const ref = firstWhere(page.offset, (u) => u.bottom > page.offset + EPS + 1);
    let element = ref ? chunks[ref[0]].el : content;
    let charOffset = 0;
    if (ref) {
      const u = unit(ref);
      if (element.localName === 'table') {
        element = [...element.rows].find((r) => r.getBoundingClientRect().bottom - base > u.top + EPS) ?? element;
      } else if (element.localName !== 'math' && element.localName !== 'img') {
        // 高い部品の途中なら、いま見えている最初の文字
        const line = Math.max(u.top, page.offset);
        charOffset = firstCharAt(element, (r) => (r.top + r.bottom) / 2 - base > line);
      }
    }
    return { element, charOffset, atStart: atStart(), atEnd: atEnd() };
  }

  function goTo({ element, charOffset = 0 }) {
    if (!ready || !element || !content.contains(element)) return false;
    const r = rectOfChar(element, charOffset);
    const y = (r.top + r.bottom) / 2 - base;
    const ref = firstWhere(y, (u) => u.bottom > y) ?? lastRef();
    if (!ref) return false;
    const u = unit(ref);
    // 画面より高い部品の途中の文字は、その行の少し上から出す
    const from = r.top - base - 4;
    if (u.bottom - u.top > height - 1 && from > u.top) show(from, from);
    else showUnit(ref);
    anchor = { element, charOffset };
    return true;
  }

  const toStart = () => {
    if (!ready) return;
    const ref = firstWhere(0, () => true);
    if (ref) showUnit(ref);
    else show(0, 0);
    rememberPlace();
  };

  const measure = () => {
    height = view.clientHeight;
    view.style.setProperty('--page-height', `${height}px`);
    widenInlineMath(content);
    base = origin();
    chunks = buildChunks(content);
  };

  const relayout = () => {
    const keep = anchor;
    measure();
    if (!keep || !goTo(keep)) toStart();
  };

  return {
    layout() {
      if (ready) {
        relayout();
        return Promise.resolve();
      }
      view.style.setProperty('--page-height', `${view.clientHeight}px`);
      return waitReady(content, () => !destroyed && relayout()).then(() => {
        if (destroyed) return;
        ready = true;
        measure();
        toStart();
      });
    },
    next() {
      if (!ready || !page) return false;
      const over = firstWhere(page.end, (u) => u.bottom > page.end + EPS);
      if (!over) return false;
      const u = unit(over);
      const offset = u.top > page.first + EPS ? offsetFor(over) : -Infinity;
      if (offset > page.offset + EPS) showUnit(over);
      else show(page.offset + height * 0.9, page.offset + height * 0.9); // 画面より高い部品は9割ずつ
      rememberPlace();
      return true;
    },
    prev() {
      if (!ready || !page) return false;
      const last = lastBefore(page.first);
      if (!last) return false;
      const u = unit(last);
      if (u.bottom > page.first + EPS) {
        // 高い部品の途中にいる
        const top = Math.max(offsetFor(last), page.offset - height * 0.9);
        show(top, Math.max(u.top, top), u.bottom);
      } else {
        const limit = Math.max(u.bottom, (Math.max(u.bottom, page.first - 8) + page.first) / 2);
        if (u.bottom - offsetFor(last) > height - 1 + EPS) {
          const top = limit - height * 0.9;
          show(top, top, limit);
        } else {
          let ref = last;
          for (let above = step(ref, -1); above && u.bottom - offsetFor(above) <= height - 1 + EPS; above = step(above, -1)) ref = above;
          // 章の先頭まで来たときは、画面いっぱいに出す（次のページと重なってよい）
          showUnit(ref, step(ref, -1) ? limit : Infinity);
        }
      }
      rememberPlace();
      return true;
    },
    toStart,
    toEnd() {
      if (!ready) return;
      const last = lastRef();
      if (!last) return;
      const bottom = unit(last).bottom;
      let ref = last;
      for (let above = step(ref, -1); above && bottom - offsetFor(above) <= height - 1 + EPS; above = step(above, -1)) ref = above;
      if (bottom - offsetFor(ref) > height - 1 + EPS) show(bottom - height, bottom - height);
      else showUnit(ref);
      rememberPlace();
    },
    current,
    goTo,
    visibleRect() {
      const v = view.getBoundingClientRect();
      return { left: v.left, top: v.top, right: v.right, bottom: Math.min(v.bottom, v.top + shown) };
    },
    destroy() {
      destroyed = true;
      for (const [el, style] of [[view, saved.view], [content, saved.content]]) {
        if (style === null) el.removeAttribute('style');
        else el.setAttribute('style', style);
      }
    },
  };
}
