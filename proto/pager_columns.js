// 方式A（比較用）：CSS の段組みで横に並べ、1段ずつずらす。外に見せる形は pager_scroll.js と同じ。
import { buildChunks, chunkFragments, firstCharAt, rectOfChar, waitReady, widenInlineMath } from './pager_scroll.js';

export function createPager(view, content, { onChange } = {}) {
  const saved = { view: view.getAttribute('style'), content: content.getAttribute('style') };
  view.style.overflow = 'hidden';
  if (getComputedStyle(view).position === 'static') view.style.position = 'relative';
  content.classList.add('book-content', 'book-columns');

  let chunks = [];
  let ready = false;
  let destroyed = false;
  let width = 0; // 1段の幅
  let step = 0; // 段の間隔こみ
  let count = 1;
  let index = 0;
  let anchor = null;

  const left = () => content.getBoundingClientRect().left;
  const columnOf = (x) => Math.floor((x - left() + 2) / step);

  const show = (i) => {
    index = Math.max(0, Math.min(count - 1, i));
    content.style.transform = `translateX(${-index * step}px)`;
    onChange?.({ atStart: index === 0, atEnd: index === count - 1 });
  };

  const measure = () => {
    const pad = 16;
    width = view.clientWidth - pad * 2;
    step = width + pad * 2;
    view.style.setProperty('--page-height', `${view.clientHeight}px`);
    Object.assign(content.style, {
      position: 'absolute', top: '0', left: `${pad}px`, width: `${width}px`, height: `${view.clientHeight}px`,
      padding: '0', columnWidth: `${width}px`, columnGap: `${pad * 2}px`, columnFill: 'auto', transform: 'none',
    });
    widenInlineMath(content);
    chunks = buildChunks(content);
    count = Math.max(1, Math.round((content.scrollWidth + pad * 2) / step));
  };

  const columnsOfChunk = (i) => chunkFragments(chunks[i]).map((r) => columnOf(r.left));
  // いまの段に最初に出るかたまり（かたまりは段の順に並んでいる）
  const firstChunk = () => {
    let lo = 0;
    let hi = chunks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const columns = columnsOfChunk(mid);
      if (columns.length && Math.max(...columns) >= index) hi = mid;
      else lo = mid + 1;
    }
    return chunks[lo];
  };

  function current() {
    const flags = { atStart: index === 0, atEnd: index === count - 1 };
    const chunk = ready ? firstChunk() : null;
    if (!chunk) return { element: ready ? content : null, charOffset: 0, ...flags };
    let element = chunk.el;
    let charOffset = 0;
    if (element.localName === 'table') {
      element = [...element.rows].find((r) => columnOf(r.getBoundingClientRect().left) >= index) ?? element;
    } else if (element.localName !== 'math' && element.localName !== 'img') {
      charOffset = firstCharAt(element, (r) => columnOf(r.left) >= index);
    }
    return { element, charOffset, ...flags };
  }

  function goTo({ element, charOffset = 0 }) {
    if (!ready || !element || !content.contains(element)) return false;
    show(columnOf(rectOfChar(element, charOffset).left));
    anchor = { element, charOffset };
    return true;
  }

  const turn = (i) => {
    show(i);
    anchor = current();
  };

  const relayout = () => {
    const keep = anchor;
    measure();
    if (!keep || !goTo(keep)) turn(0);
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
        turn(0);
      });
    },
    next() {
      if (!ready || index >= count - 1) return false;
      turn(index + 1);
      return true;
    },
    prev() {
      if (!ready || index <= 0) return false;
      turn(index - 1);
      return true;
    },
    toStart: () => ready && turn(0),
    toEnd: () => ready && turn(count - 1),
    current,
    goTo,
    visibleRect() {
      const v = view.getBoundingClientRect();
      const x = v.left + (view.clientWidth - width) / 2;
      return { left: x, top: v.top, right: x + width, bottom: v.bottom };
    },
    destroy() {
      destroyed = true;
      content.classList.remove('book-columns');
      for (const [el, style] of [[view, saved.view], [content, saved.content]]) {
        if (style === null) el.removeAttribute('style');
        else el.setAttribute('style', style);
      }
    },
  };
}
