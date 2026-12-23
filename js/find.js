// 本の中を探す画面。 create(ctx) → { root, show(), hide(), key(event) }。探す中身は search.js、見た目は css/find.css
// 言葉と結果は、本を閉じるまで残る（版を替えたら結果は捨てる）。画面を閉じている間は、探すのを休む。
// 移った先の字には CSS の Custom Highlight（名前は 'found'）で印を付ける。無いブラウザでは付けない。
import { panel, el, button, scrollButtons } from './ui.js';
import { createFlow } from './flow.js';
import { searchBook, normalize, tooShort, textSpans } from './search.js';

const MARK = 'found';
const DOWN = new Set(['PageDown', 'ArrowDown', 'AudioVolumeDown']);
const UP = new Set(['PageUp', 'ArrowUp', 'AudioVolumeUp']);

export function create(ctx) {
  const { root, head, body } = panel(ctx, '探す', 'rd-find');
  root.hidden = true;
  root.dataset.state = 'idle';

  const form = el('form', 'rd-ask');
  const input = el('input');
  input.type = 'search';
  input.enterKeyHint = 'search';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.setAttribute('aria-label', '探す言葉');
  input.placeholder = '探す言葉';
  const go = button('探す', null, 'rd-btn');
  go.type = 'submit';
  go.dataset.act = 'search';
  form.append(input, go);
  head.insertBefore(form, head.lastElementChild);

  const status = el('p', 'rd-found');
  status.setAttribute('role', 'status');
  root.insertBefore(status, body);
  const list = el('div', 'rd-list');
  body.append(list);
  const scroll = scrollButtons(body);
  scroll.root.hidden = true;
  root.append(scroll.root);

  let flow = null; // 探すためだけの流れ（読む画面が覚えている章を追い出さないように分ける）
  let control = null; // いまの探し
  let resume = null; // 休んでいる探しを起こす
  let searched = null; // 結果の出ている言葉
  let chapter = null; // 最後に出した章の名前
  let count = 0;
  let kept = 0; // 閉じる前の一覧の位置
  let mark = null; // 印を付けている所

  const wake = () => {
    resume?.();
    resume = null;
  };
  function stop() {
    control?.abort();
    control = null;
    wake();
  }
  function clear() {
    stop();
    searched = null;
    chapter = null;
    count = 0;
    kept = 0;
    list.replaceChildren();
    body.replaceChildren(list); // ▲▼が足した余白も外す
    body.scrollTop = 0;
    scroll.update();
    root.dataset.state = 'idle';
    status.textContent = '';
  }

  // ------------------------------------------------------------ 結果
  function item(hit) {
    const b = button('', () => visit(hit), 'rd-btn rd-hit');
    b.append(hit.before, el('b', '', hit.match));
    if (hit.inRuby) b.append(el('span', 'rd-reading', `（${hit.reading}）`));
    b.append(hit.after);
    return b;
  }
  function add(hits) {
    for (const hit of hits) {
      if (hit.label !== chapter) {
        chapter = hit.label;
        list.append(el('h3', '', hit.label || '本のはじめ'));
      }
      list.append(item(hit));
      count++;
    }
    if (!root.hidden) scroll.update();
  }

  function percent({ s, k, count: blocks }) {
    const sizes = ctx.book.sizes;
    let done = 0;
    let whole = 0;
    sizes.forEach((n, i) => {
      whole += n;
      if (i < s) done += n;
    });
    done += sizes[s] * (k / (blocks || 1));
    return Math.min(99, Math.floor((done / (whole || 1)) * 100));
  }

  async function run() {
    const word = input.value;
    if (!normalize(word)) return clear();
    clear();
    searched = word;
    // キーボードを引っ込め、横のボタンで一覧を送れるようにする
    input.blur();
    ctx.root.focus({ preventScroll: true });
    if (tooShort(word)) {
      status.textContent = '2文字以上で探してください';
      root.dataset.state = 'done';
      return;
    }
    const mine = (control = new AbortController());
    root.dataset.state = 'busy';
    status.textContent = '探しています…';
    let out;
    try {
      flow ??= createFlow(ctx.book);
      out = await searchBook(flow, word, {
        signal: mine.signal,
        onHits: (hits) => {
          if (mine === control) add(hits);
        },
        onProgress: (at) => {
          if (mine !== control) return null;
          status.textContent = `探しています…（${percent(at)}%）${count ? ` ${count}件` : ''}`;
          return root.hidden ? new Promise((done) => { resume = done; }) : null;
        },
      });
    } catch (e) {
      console.warn(e);
      out = { failed: true };
    }
    if (mine !== control) return;
    control = null;
    let text = count ? `${count}件` : '見つかりませんでした';
    if (out.stopped) text = '200件より先は出していません';
    if (out.failed) text += '（読めない所があり、そこは探していません）';
    status.textContent = text;
    root.dataset.state = 'done';
    if (!root.hidden) scroll.update();
  }

  // ------------------------------------------------------------ 印
  function unmark() {
    mark = null;
    globalThis.CSS?.highlights?.delete(MARK);
  }

  function rangesOf(block, { char, length }) {
    const out = [];
    for (const { node, from } of textSpans(block)) {
      const a = Math.max(0, char - from);
      const b = Math.min(node.length, char + length - from);
      if (a >= b) continue;
      const range = document.createRange();
      range.setStart(node, a);
      range.setEnd(node, b);
      out.push(range);
    }
    return out;
  }

  // 横に動く表や式の中なら、その部分を横に送って見せる
  function reveal(range) {
    for (let e = range.startContainer.parentElement; e && !e.classList.contains('book-content'); e = e.parentElement) {
      if (e.scrollWidth <= e.clientWidth + 1 || !/auto|scroll/.test(getComputedStyle(e).overflowX)) continue;
      const r = range.getBoundingClientRect();
      const box = e.getBoundingClientRect();
      if (r.left < box.left || r.right > box.right) e.scrollLeft += r.left - box.left - Math.max(0, (box.width - r.width) / 2);
    }
  }

  // いまの画面の字に印を付け直す。その所が画面から外れていたら、印をやめる
  function paint() {
    if (!mark) return;
    if (!globalThis.Highlight || !globalThis.CSS?.highlights) return;
    // 2段のときは、同じかたまりが左右の段にある（右は写し）。両方に付けて、どちらかで見えていれば残す
    const all = [];
    let seen = null;
    for (const { el: block, rect: view } of ctx.pager.elementsAt(mark.ref)) {
      const ranges = rangesOf(block, mark);
      all.push(...ranges);
      seen ??= ranges.find((range) => [...range.getClientRects()].some((r) => r.bottom > view.top + 1 && r.top < view.bottom - 1));
    }
    if (!seen) return unmark();
    reveal(seen);
    CSS.highlights.set(MARK, new Highlight(...all));
    ctx.mask();
  }

  async function visit(hit) {
    unmark();
    const book = ctx.book;
    if (!(await ctx.jump(hit.ref, { char: hit.char })) || book !== ctx.book) return;
    mark = { ref: hit.ref, char: hit.char, length: hit.length };
    paint();
  }

  // ------------------------------------------------------------ 操作
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    run();
  });
  // かなや漢字に変えている途中の Enter では探さない
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && (event.isComposing || event.keyCode === 229)) event.preventDefault();
  });

  ctx.on('show', paint);
  ctx.on('turn', unmark);
  ctx.on('resize', () => {
    if (!root.hidden) scroll.update();
  });
  ctx.on('book', () => {
    const had = searched !== null;
    unmark();
    clear();
    flow = null;
    if (had) status.textContent = '版が替わりました。「探す」を押すと、もう一度探します。';
  });
  ctx.on('close', () => {
    unmark();
    stop();
  });

  return {
    root,
    show() {
      root.hidden = false;
      body.scrollTop = kept;
      scroll.update();
      input.focus({ preventScroll: true });
      input.select(); // 前の言葉は残して、打てばそのまま置き換わる
      wake();
    },
    hide() {
      kept = body.scrollTop;
      root.hidden = true;
      ctx.root.focus({ preventScroll: true });
    },
    key(event) {
      const down = DOWN.has(event.key) || (event.key === ' ' && !event.shiftKey);
      const up = UP.has(event.key) || (event.key === ' ' && event.shiftKey);
      // 字を入れている間は横取りしない。結果が出たままなら、横のボタン（PageUp・PageDown）だけは一覧を送る
      if (event.target === input && !(/^Page/.test(event.key) && count && input.value === searched)) return false;
      if (!down && !up) return false;
      event.preventDefault();
      scroll.step(down ? 1 : -1);
      return true;
    },
  };
}
