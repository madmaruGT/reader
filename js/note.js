// 原文などの小窓。 create(ctx) → { open(anchorElement), close(), isOpen() }。見た目は css/note.css
//   押した印の行のすぐ下（入らなければ上、どちらにも入らなければ広いほうに画面の6割まで）に出す。
//   幅と左右の位置は、押した印のある段（2段のときは左か右）に合わせる。
//   中身は章の note(id)。長いときは「▲ 前へ」「▼ 続き」で1画面分ずつ送る（指でも送れる）。
//   小窓の中の引用・脚注を押すと中身が替わり、「‹ 戻る」で前の中身の読んでいた所に戻る。外を押すと丸ごと閉じる。
import { el, button, scrollButtons } from './ui.js';

const NOT_FOUND = '原文が見つかりませんでした';
const GAP = 12; // 印の行と小窓の間（とがった所が入る）
const EDGE = 8; // 画面の上の端との間
const MOST = 0.6; // 入らないときの高さ（画面の割合）

export function create(ctx) {
  const root = el('div', 'rd-note');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', '原文');
  root.dataset.mask = '4';
  root.hidden = true;
  const tail = el('i', 'rd-note-tail');
  const scroller = el('div', 'rd-note-scroll');
  const content = el('div', 'book-content');
  scroller.append(content);
  const foot = el('div', 'rd-note-more');
  const scroll = scrollButtons(scroller);
  const control = (act, text, fn) => {
    const b = button(text, fn, 'rd-btn');
    b.dataset.act = act;
    foot.append(b);
    return b;
  };
  const turn = (direction) => {
    scroll.step(direction);
    sync();
  };
  const back = control('note-back', '‹ 戻る', () => goBack());
  const prev = control('note-prev', '▲ 前へ', () => turn(-1));
  const more = control('note-more', '▼ 続き', () => turn(1));
  root.append(tail, scroller, foot);

  let anchor = null;
  const history = []; // 前の中身（いちばん後ろが直前）{ nodes, lang, top, spacer }

  // 「前へ」「続き」は押せるときだけ見せる（場所は空けたままにして、高さを変えない）
  function sync() {
    if (!anchor || more.hidden) return;
    scroll.update();
    for (const [b, act] of [[prev, 'up'], [more, 'down']]) {
      b.style.visibility = scroll.root.querySelector(`[data-act=${act}]`).disabled ? 'hidden' : '';
    }
  }
  scroller.addEventListener('scroll', sync, { passive: true });

  // 印のある行の上の端と下の端（同じ行の数式やルビも含める。表の中では、表の1行）
  function lineOf(mark) {
    const own = mark.getBoundingClientRect();
    const row = mark.closest('tr');
    if (row) return row.getBoundingClientRect();
    const middle = (own.top + own.bottom) / 2;
    const tall = 6 * parseFloat(getComputedStyle(mark).fontSize);
    let { top, bottom } = own;
    const block = mark.closest('p, li, dd, dt, h1, h2, h3, h4, h5, h6, figure, div') ?? mark.parentElement;
    const range = document.createRange();
    const rects = [];
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (node.parentElement.closest('math')) continue;
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    }
    for (const e of block.querySelectorAll('math, ruby, img')) rects.push(e.getBoundingClientRect());
    for (const r of rects) {
      if (r.top < middle && r.bottom > middle && r.height <= tall) {
        top = Math.min(top, r.top);
        bottom = Math.max(bottom, r.bottom);
      }
    }
    return { top, bottom };
  }

  function place() {
    const frame = ctx.root.getBoundingClientRect();
    const column = anchor.closest('.book-content').getBoundingClientRect();
    const floor = ctx.view.getBoundingClientRect().bottom - frame.top; // 本文の枠より下（下の安全な余白）には出さない
    const line = lineOf(anchor);
    const lineTop = line.top - frame.top;
    const lineBottom = line.bottom - frame.top;
    const at = scroller.scrollTop;

    root.style.left = `${column.left - frame.left}px`;
    root.style.width = `${column.width}px`;
    root.style.top = '0';
    root.style.height = '';
    content.style.setProperty('--page-height', `${Math.round(frame.height * MOST)}px`);
    // 下の段：「戻る」は前の中身があるとき、「前へ」「続き」は長いとき
    back.hidden = !history.length;
    foot.hidden = !history.length;
    prev.hidden = true;
    more.hidden = true;
    scroller.style.clipPath = '';
    scroller.style.overflowY = 'hidden'; // 全部入るときは、縦に動かさない（書体の端数で 1〜2px 動くのを防ぐ）
    let height = root.offsetHeight;

    const below = floor - lineBottom - GAP;
    const above = lineTop - GAP - EDGE;
    let under = height <= below || (height > above && below >= above);
    let top;
    if (height <= below || height <= above) {
      top = under ? lineBottom + GAP : lineTop - GAP - height;
    } else {
      height = Math.min(under ? below : above, frame.height * MOST);
      top = under ? lineBottom + GAP : lineTop - GAP - height;
      if (height < 140) { // 行の上下がどちらも狭すぎるとき（大きく広げた画面など）は、下の端に重ねて出す
        height = Math.min(frame.height * MOST, floor - EDGE);
        top = floor - height;
        under = false;
      }
      root.style.height = `${height}px`;
      scroller.style.overflowY = '';
      foot.hidden = false;
      prev.hidden = false;
      more.hidden = false;
      // 画像は、小窓の中の見える高さに収める（収まらないと、全体を一度に見られない）
      content.style.setProperty('--page-height', `${Math.round(height - (root.offsetHeight - scroller.clientHeight))}px`);
    }
    root.style.top = `${top}px`;

    const mark = anchor.getBoundingClientRect();
    const x = (mark.left + mark.right) / 2 - column.left;
    tail.style.left = `${Math.min(Math.max(10, x - 7), column.width - 24) - 2}px`;
    tail.classList.toggle('rd-up', !under);
    scroller.scrollTop = at;
    sync();
  }

  // 行き先の中身。引用は、参考文献の章から取り出す
  function lookup(to) {
    const [path, id] = to.split('#');
    try {
      const s = ctx.book.spine.findIndex((e) => e.path === path);
      return s < 0 || !id ? null : ctx.flow.section(s).note(id);
    } catch (e) {
      console.warn(e);
      return null;
    }
  }

  function close() {
    if (!anchor) return;
    anchor.classList.remove('rd-pressed');
    anchor = null;
    history.length = 0;
    root.hidden = true;
    content.replaceChildren();
  }

  // 中身を入れて、置き直す。spacer は、下の端まで送るために足してあった余白（scrollButtons）
  function fill(nodes, lang, top = 0, spacer = null) {
    const mark = anchor;
    content.lang = lang;
    content.replaceChildren(...nodes);
    scroller.querySelector('.rd-spacer')?.remove();
    if (spacer) scroller.append(spacer);
    scroller.scrollTop = 0;
    place();
    scroller.scrollTop = top;
    sync();
    // 大きさの分からない画像は、届いてから置き直す
    for (const img of content.querySelectorAll('img:not([width])')) {
      img.addEventListener('load', () => {
        if (anchor !== mark || !content.contains(img)) return;
        place();
        ctx.mask();
      }, { once: true });
    }
  }

  // 行き先 to の原文や参考文献を出す
  function show(to) {
    const found = lookup(to);
    fill([found ? found.body : el('p', '', NOT_FOUND)], found && found.kind !== 'note' ? 'en' : ctx.pager.content.lang);
  }

  function goBack() {
    const last = history.pop();
    if (!last) return;
    fill(last.nodes, last.lang, last.top, last.spacer);
    ctx.mask();
  }

  function open(mark) {
    const same = mark === anchor;
    close();
    if (same) return;
    anchor = mark;
    mark.classList.add('rd-pressed');
    const page = ctx.pager.content;
    for (const name of ['justify', 'dark', 'no-ruby']) content.classList.toggle(name, page.classList.contains(name));
    ctx.root.append(root);
    root.hidden = false;
    show(mark.dataset.to ?? '');
  }

  root.addEventListener('click', (event) => {
    const link = event.target.closest('a[data-link]');
    if (!link || !anchor) return;
    if (link.dataset.link === 'jump') {
      const [path, id] = link.dataset.to.split('#');
      ctx.jump(ctx.flow.locate(path, id));
      return;
    }
    history.push({
      nodes: [...content.childNodes],
      lang: content.lang,
      top: scroller.scrollTop,
      spacer: scroller.querySelector('.rd-spacer'),
    });
    show(link.dataset.to);
    ctx.mask();
  });
  // 小窓の縁の白い板も「小窓の外」
  ctx.root.addEventListener('click', (event) => {
    if (!anchor || !event.target.classList.contains('rd-mask')) return;
    close();
    ctx.mask();
  });
  ctx.on('show', () => {
    if (!anchor) return;
    if (anchor.isConnected) place();
    else close();
    ctx.mask();
  });
  ctx.on('book', close);

  return { open, close, isOpen: () => anchor !== null };
}
