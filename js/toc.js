// 目次の画面。 create(ctx) → { root, show(), hide(), key(event) }。見た目は css/toc.css
//   いまいる章に印を付け、見える画面まで送って出す。▲▼（と端末の横のボタン）で1画面分ずつ送る。
import { el, button, panel, scrollButtons } from './ui.js';

const NONE = 'この本には目次がありません';
const DOWN = new Set(['PageDown', 'ArrowDown', 'AudioVolumeDown']);
const UP = new Set(['PageUp', 'ArrowUp', 'AudioVolumeUp']);

export function create(ctx) {
  const { root, body } = panel(ctx, '目次', 'rd-toc');
  root.hidden = true;
  const scroll = scrollButtons(body);
  root.append(scroll.root);

  let book = null; // 一覧を作ってある本
  let items = []; // book.toc と同じ順

  function build() {
    if (book === ctx.book) return;
    book = ctx.book;
    items = book.toc.map((entry) => {
      // 行き先を持たない項目（まとまりの名前）は、押せない字にする
      const item = entry.path === null
        ? el('div', 'rd-toc-item', entry.label)
        : button(entry.label, () => ctx.jump(ctx.flow.locate(entry.path, entry.anchor)), 'rd-toc-item');
      item.dataset.depth = Math.min(2, entry.depth);
      return item;
    });
    body.replaceChildren(...(items.length ? items : [el('p', 'rd-toc-none', NONE)]));
  }

  function mark() {
    body.querySelector('[aria-current]')?.removeAttribute('aria-current');
    body.querySelector('.rd-spacer')?.remove();
    body.scrollTop = 0;
    const here = ctx.pager.here();
    const current = here ? items[ctx.flow.heading(here.ref)?.index] : null;
    if (!current) return;
    current.setAttribute('aria-current', 'true');
    // ▲▼ と同じ区切りで、いまの章がある画面まで送る
    for (let n = 0; n < items.length; n++) {
      if (current.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 0.5) break;
      const before = body.scrollTop;
      scroll.step(1);
      if (body.scrollTop === before) break;
    }
  }

  // 画面の向きが変わったときなどに、▲▼ と下の端を合わせ直す
  const watcher = new ResizeObserver(() => {
    if (!root.hidden) scroll.update();
  });
  watcher.observe(body);
  ctx.on('close', () => watcher.disconnect());

  return {
    root,
    show() {
      root.hidden = false;
      build();
      mark();
      scroll.update();
    },
    hide() {
      root.hidden = true;
    },
    key(event) {
      const space = event.key === ' ';
      let direction = 0;
      if (DOWN.has(event.key) || (space && !event.shiftKey)) direction = 1;
      else if (UP.has(event.key) || space) direction = -1;
      if (!direction) return false;
      event.preventDefault();
      scroll.step(direction);
      return true;
    },
  };
}
