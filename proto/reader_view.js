// 本を読む画面。
//   openReader(bytes, { title, label }) → { close }
//   title は画面の説明（読み上げ用）に使うだけ。label は結果に書く呼び名（本の題名や文章は入れないこと）。
// selfcheck.js は、同じ画面の枠（createStage）と本の入れ方（buildContent）を使う。
import { openEpub } from '../js/epub.js';
import { createPager as scrollPager } from './pager_scroll.js';
import { createPager as columnsPager } from './pager_columns.js';
import { report } from './report.js';

export const PAGERS = { B: scrollPager, A: columnsPager };

const PREFS = 'epub-reader-proto-view';
const MIN_SIZE = 14;
const MAX_SIZE = 34;
const UD = '"UD デジタル 教科書体 NP-R", "UD デジタル 教科書体 NP", "UD Digi Kyokasho NP-R", "UD Digi Kyokasho NP"';
const FONT_NAMES = { book: '本に入っているフォント', ud: '端末の UDデジタル教科書体＋Verdana', std: '端末の標準' };
const INTERNAL_LINK = '本の中のリンクは、次の段階で動くようにします';

export function readPrefs() {
  let saved = {};
  try {
    saved = JSON.parse(localStorage.getItem(PREFS)) ?? {};
  } catch { /* 覚えていなければ最初の値 */ }
  return {
    size: saved.size >= MIN_SIZE && saved.size <= MAX_SIZE ? saved.size : 18,
    font: saved.font in FONT_NAMES ? saved.font : 'book',
    mode: saved.mode in PAGERS ? saved.mode : 'B',
  };
}
const writePrefs = (prefs) => {
  try {
    localStorage.setItem(PREFS, JSON.stringify(prefs));
  } catch { /* 残せなくても読める */ }
};

// 本にフォントが無いのに「本に入っているフォント」が選ばれていたら、UDデジタル教科書体にする
const usable = (font, book) => (font === 'book' && !book.fontFaces.length ? 'ud' : font);
export const fontName = (font, book) => FONT_NAMES[usable(font, book)];
function fontCss(font, book) {
  const use = usable(font, book);
  if (use === 'std') return 'sans-serif';
  if (use === 'ud') return `Verdana, ${UD}, sans-serif`;
  // 英字用（名前に Latin を含むもの）を先に並べる
  const names = [...new Set(book.fontFaces.map((f) => f.family))];
  names.sort((a, b) => Number(/latin/i.test(b)) - Number(/latin/i.test(a)));
  return [...names.map((n) => `"${n.replace(/["\\]/g, '')}"`), 'serif'].join(', ');
}

export const nextFrame = () => new Promise((resolve) => {
  // 画面が隠れていると描き替えの知らせが来ないので、時間でも先へ進む
  const timer = setTimeout(resolve, 1000);
  requestAnimationFrame(() => setTimeout(() => {
    clearTimeout(timer);
    resolve();
  }, 0));
});

const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

// 画面いっぱいの枠：上に操作の帯、その下に余白つきの本の場所、いちばん下に小さな表示
export function createStage({ kind }) {
  const root = make('div', `rv rv-${kind}`);
  const bar = make('div', 'rv-bar');
  const box = make('div', 'rv-box');
  const sheet = make('div', 'rv-sheet');
  const view = make('div', 'rv-view');
  const footer = make('div', 'rv-footer');
  sheet.append(view);
  box.append(sheet);
  root.append(bar, box, footer);
  // 後ろの画面や、画面全体が引っぱられて動かないようにする（横に動く表と数式の横移動だけは通す）
  let from = null;
  root.addEventListener('touchstart', (e) => {
    from = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, sideways: null } : null;
  }, { passive: true });
  root.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 1 || !from) return;
    from.sideways ??= Math.abs(e.touches[0].clientX - from.x) > Math.abs(e.touches[0].clientY - from.y);
    if (!(from.sideways && e.target.closest?.('.rv-wide')) && e.cancelable) e.preventDefault();
  }, { passive: false });
  root.addEventListener('wheel', (e) => {
    if (!e.target.closest?.('.rv-wide') && !e.ctrlKey && e.cancelable) e.preventDefault();
  }, { passive: false });
  document.documentElement.classList.add('rv-open');
  document.body.append(root);
  return {
    root, bar, box, sheet, view, footer,
    // 本文の幅は46文字分まで（左右の 32px は本の中の余白）
    setFontSize(size) {
      sheet.style.maxWidth = `${46 * size + 32}px`;
    },
    close() {
      root.remove();
      if (!document.querySelector('.rv')) document.documentElement.classList.remove('rv-open');
    },
  };
}

// 章 i を view の中に入れる。本の中のリンクは、押しても移動しない形にしておく
export function buildContent(view, book, i, prefs) {
  const content = document.createElement('div');
  content.style.fontSize = `${prefs.size}px`;
  content.style.setProperty('--book-font', fontCss(prefs.font, book));
  view.textContent = '';
  view.appendChild(content);
  content.appendChild(book.section(i).root);
  for (const a of content.querySelectorAll('a, area')) {
    for (const attr of [...a.attributes]) {
      // 外の住所（http: など）へのリンクだけを残す。それは別の画面で開く（epub.js が指定を付ける）
      if (attr.localName !== 'href' || /^\s*(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(attr.value)) continue;
      a.removeAttributeNode(attr);
      a.setAttribute('data-href', attr.value);
    }
  }
  return content;
}

// はみ出して横に動く部分に目印を付ける
function markWide(content) {
  const candidates = new Set(content.querySelectorAll('table, .hscroll-inline, div.eq > p:first-child'));
  for (const m of content.querySelectorAll('math[display="block"]')) candidates.add(m.parentElement);
  for (const el of candidates) {
    el.classList.toggle('rv-wide', el.scrollWidth > el.clientWidth + 1 && /(auto|scroll)/.test(getComputedStyle(el).overflowX));
  }
}

function chapterNames(book) {
  return book.spine.map((s, i) => {
    const entry = book.toc.find((t) => t.path === s.path && t.label);
    return `${i + 1}. ${entry ? entry.label : i === 0 ? '表紙' : '（見出しなし）'}`;
  });
}

export async function openReader(bytes, { title = '', label = '端末の本' } = {}) {
  const t0 = performance.now();
  const book = await openEpub(bytes);
  const times = { open: performance.now() - t0, first: null, turn: null };
  const prefs = readPrefs();
  const stage = createStage({ kind: 'read' });
  stage.root.setAttribute('aria-label', title || '本を読む画面');

  let pager = null;
  let content = null;
  let section = 0;
  let busy = false;
  let closed = false;
  let size = ''; // 並べたときの本の場所の大きさ
  let timer = 0;
  let toastTimer = 0;

  // ---------------------------------------------------------------- 操作の帯
  const button = (text, name, onClick) => {
    const b = make('button', '', text);
    b.type = 'button';
    b.dataset.act = name;
    b.addEventListener('click', () => {
      b.blur(); // 続けて矢印キーやスペースでページを送れるようにする
      onClick();
    });
    return b;
  };
  const select = (name, ariaLabel, onChange) => {
    const s = make('select');
    s.dataset.act = name;
    s.setAttribute('aria-label', ariaLabel);
    s.addEventListener('change', () => {
      s.blur();
      onChange(s.value);
    });
    return s;
  };
  const group = (...children) => {
    const g = make('div', 'rv-group');
    g.append(...children);
    return g;
  };

  const chapterSelect = select('chapter', '章を選ぶ', (v) => load(Number(v)));
  chapterNames(book).forEach((name, i) => chapterSelect.add(new Option(name, i)));
  const prevChapter = button('前の章', 'prev-chapter', () => load(section - 1));
  const nextChapter = button('次の章', 'next-chapter', () => load(section + 1));
  const smaller = button('文字−', 'smaller', () => resize(prefs.size - 2));
  const larger = button('文字＋', 'larger', () => resize(prefs.size + 2));
  const fontSelect = select('font', '書体を選ぶ', setFont);
  for (const [key, name] of Object.entries(FONT_NAMES)) {
    const none = key === 'book' && !book.fontFaces.length;
    const option = new Option(none ? `${name}（この本には無い）` : name, key);
    option.disabled = none;
    fontSelect.add(option);
  }
  fontSelect.value = usable(prefs.font, book);
  const modes = ['B', 'A'].map((m) => button(`方式${m}`, `mode-${m}`, () => setMode(m)));
  stage.bar.append(
    group(button('閉じる', 'close', close)),
    group(prevChapter, chapterSelect, nextChapter),
    group(smaller, larger),
    group(fontSelect),
    group(make('span', 'rv-label', '送り方'), ...modes),
  );
  stage.bar.children[1].classList.add('rv-grow');

  const toast = make('div', 'rv-toast');
  toast.setAttribute('role', 'status');
  toast.hidden = true;
  stage.root.append(toast);
  const say = (text) => {
    clearTimeout(toastTimer);
    toast.textContent = text;
    toast.hidden = false;
    toastTimer = setTimeout(() => { toast.hidden = true; }, 2500);
  };

  // ---------------------------------------------------------------- 表示
  const seconds = (v) => (v === null ? '－' : v < 1000 ? `${Math.round(v)}ミリ秒` : `${(v / 1000).toFixed(1)}秒`);
  function update() {
    const line = `開く ${seconds(times.open)}・最初の章 ${seconds(times.first)}・直前の送り ${seconds(times.turn)}`;
    stage.footer.textContent = line;
    chapterSelect.value = String(section);
    prevChapter.disabled = section <= 0;
    nextChapter.disabled = section >= book.spine.length - 1;
    smaller.disabled = prefs.size <= MIN_SIZE;
    larger.disabled = prefs.size >= MAX_SIZE;
    for (const b of modes) b.setAttribute('aria-pressed', String(b.dataset.act === `mode-${prefs.mode}`));
    stage.root.dataset.section = section;
    stage.root.dataset.size = prefs.size;
    stage.root.dataset.mode = prefs.mode;
    if (label) {
      report.set('本を読む', {
        ...report.get('本を読む'),
        [label]: `${line}（方式${prefs.mode}、文字${prefs.size}、書体：${fontName(prefs.font, book)}、本の広さ${stage.view.clientWidth}×${stage.view.clientHeight}）`,
      });
    }
  }
  const sizeNow = () => `${stage.view.clientWidth}×${stage.view.clientHeight}`;
  const settled = () => {
    size = sizeNow();
    markWide(content);
    update();
  };
  // 並べ終わるまで本の中身を見せない（途中の形が見えると、電子ペーパーでは余計な書き換えになる）。
  // visibility なので、大きさの測定や書体の読み込みは変わらない
  const hide = () => { stage.sheet.style.visibility = 'hidden'; };
  const reveal = () => { stage.sheet.style.visibility = ''; };
  // 時間のかかる並べ直し。終わるまで次の操作を受けない
  async function exclusive(work) {
    if (busy || closed) return;
    busy = true;
    stage.root.dataset.busy = '1';
    try {
      await work();
    } catch (e) {
      if (!closed) say(`表示できませんでした：${e.message}`);
      console.error(e);
    } finally {
      busy = false;
      reveal();
      delete stage.root.dataset.busy;
      if (!closed && content && size !== sizeNow()) relayout();
    }
  }

  const load = (i, where = 'start') => {
    if (i < 0 || i >= book.spine.length) return undefined;
    return exclusive(async () => {
      const t = performance.now();
      stage.footer.textContent = '章を出しています…';
      await nextFrame(); // ここまでは、前のページをそのまま見せておく
      if (closed) return;
      hide();
      pager?.destroy();
      pager = null;
      section = i;
      stage.setFontSize(prefs.size);
      content = buildContent(stage.view, book, i, prefs);
      pager = PAGERS[prefs.mode](stage.view, content);
      await pager.layout();
      if (closed) return;
      if (where === 'end') pager.toEnd();
      reveal();
      await nextFrame();
      if (times.first === null) times.first = performance.now() - t;
      else times.turn = performance.now() - t;
      settled();
    });
  };

  async function turn(dir) {
    if (busy || closed || !pager) return;
    const t = performance.now();
    const moved = dir > 0 ? pager.next() : pager.prev();
    if (!moved) {
      const to = section + dir;
      if (to < 0) say('本の始めです');
      else if (to >= book.spine.length) say('本の終わりです');
      else {
        await load(to, dir > 0 ? 'start' : 'end');
        times.turn = performance.now() - t;
        if (!closed) update();
      }
      return;
    }
    await nextFrame();
    times.turn = performance.now() - t;
    if (!closed) update();
  }

  const relayout = () => exclusive(async () => {
    markWide(content);
    await pager?.layout();
    if (!closed) settled();
  });
  function resize(next) {
    if (next < MIN_SIZE || next > MAX_SIZE || busy || !pager) return;
    prefs.size = next;
    writePrefs(prefs);
    hide();
    content.style.fontSize = `${next}px`;
    stage.setFontSize(next);
    relayout();
  }
  function setFont(font) {
    if (busy || !pager) return;
    prefs.font = font;
    writePrefs(prefs);
    hide();
    content.style.setProperty('--book-font', fontCss(font, book));
    exclusive(async () => {
      await document.fonts.ready;
      await pager.layout();
      if (!closed) settled();
    });
  }
  function setMode(mode) {
    if (busy || !pager || mode === prefs.mode) return;
    prefs.mode = mode;
    writePrefs(prefs);
    exclusive(async () => {
      const place = pager.current();
      hide();
      pager.destroy();
      // destroy() は作ったときの見た目に戻すので、いまの文字サイズと書体を付け直す
      content.style.fontSize = `${prefs.size}px`;
      content.style.setProperty('--book-font', fontCss(prefs.font, book));
      pager = PAGERS[mode](stage.view, content);
      await pager.layout();
      if (closed) return;
      pager.goTo(place);
      settled();
    });
  }

  // ---------------------------------------------------------------- 指・マウス・キー
  stage.view.addEventListener('click', (e) => {
    const a = e.target.closest('a, area');
    if (!a) return;
    e.stopPropagation(); // リンクを押したときはページを送らない
    if (a.hasAttribute('data-href')) {
      e.preventDefault();
      say(INTERNAL_LINK);
    }
  });
  let swiped = 0;
  stage.box.addEventListener('click', (e) => {
    if (performance.now() - swiped < 400 || String(getSelection()) !== '') return;
    const r = stage.box.getBoundingClientRect();
    turn(e.clientX < r.left + r.width / 3 ? -1 : 1);
  });
  let start = null;
  stage.box.addEventListener('touchstart', (e) => {
    start = e.touches.length === 1
      ? { x: e.touches[0].clientX, y: e.touches[0].clientY, wide: !!e.target.closest?.('.rv-wide') }
      : null;
  }, { passive: true });
  stage.box.addEventListener('touchend', (e) => {
    if (!start || e.touches.length) return;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    const { wide } = start;
    start = null;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return;
    swiped = performance.now();
    if (!wide) turn(dx < 0 ? 1 : -1); // 横に動く部分の上で始めたときは、その部分が動くだけ
  });
  stage.box.addEventListener('touchcancel', () => { start = null; });

  const KEYS = { ArrowRight: 1, ArrowDown: 1, PageDown: 1, ' ': 1, ArrowLeft: -1, ArrowUp: -1, PageUp: -1 };
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === 'Escape') return void close();
    if (e.target.tagName === 'SELECT' || !(e.key in KEYS)) return;
    e.preventDefault();
    turn(KEYS[e.key]);
  };
  addEventListener('keydown', onKey);

  // 画面の大きさや向きが変わったら、並べ直す（読んでいた段落は見えたまま）
  const observer = new ResizeObserver(() => {
    clearTimeout(timer);
    // この知らせは描き替えの前に来るので、ここで隠せば、並べ直す前の形は画面に出ない
    if (!closed && !busy && content && size !== sizeNow()) hide();
    timer = setTimeout(() => {
      if (closed || busy || !content) return;
      if (size !== sizeNow()) relayout();
      else reveal(); // 大きさが元に戻った
    }, 150);
  });
  observer.observe(stage.view);

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(toastTimer);
    observer.disconnect();
    removeEventListener('keydown', onKey);
    pager?.destroy();
    book.close();
    stage.close();
    dispatchEvent(new CustomEvent('reader-close'));
  }

  update();
  await load(0);
  return { close };
}
