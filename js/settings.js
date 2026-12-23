// 文字の設定の画面（下から出る）。create(ctx) → { root, show(), hide() }。見た目は css/settings.css
// 変えるとすぐ ctx.setPref で本文に反映する。
import { el, button, panel } from './ui.js';
import { describeFonts, fontsLoading, fontsSettled } from './fonts.js';
import { LINE, lineValue } from './prefs.js';

const MIN = 14;
const MAX = 40;
const STEP = 2;

// [設定の名前, 見出し, [[値, ボタンの言葉]]]。行の間だけは「− 数 ＋」の形（値の並びは無い）
const ROWS = [
  ['jp', '日本語の書体', [['ud', 'UDデジタル教科書体'], ['klee', 'Klee One'], ['biz', 'BIZ UDPゴシック']]],
  ['en', '英字の書体', [['verdana', 'Verdana'], ['dejavu', 'DejaVu Sans']]],
  ['line', '行の間'],
  ['justify', '右端', [[true, 'そろえる'], [false, 'そろえない']]], // 英語の版と、狭い画面（settings.css）では出さない
  ['dark', '文字の濃さ', [[false, 'ふつう'], [true, '濃い']]],
  ['ruby', '英語のルビ', [[true, '出す'], [false, '出さない']]],
  ['flow', '送り方', [['page', '1画面ずつ'], ['scroll', '縦に動かす']]],
];
const NAMES = { klee: 'Klee One', dejavu: 'DejaVu Sans', biz: 'BIZ UDPゴシック' };

export function create(ctx) {
  const { root, body } = panel(ctx, '文字', 'rd-settings rd-sheet');
  root.dataset.mask = '';
  root.hidden = true;
  const list = el('div', 'st-list');
  body.append(list);

  const row = (name, label) => {
    const box = el('div', 'st-row');
    box.dataset.row = name;
    const items = el('div', 'st-items');
    box.append(el('span', 'st-label', label), items);
    list.append(box);
    return items;
  };
  const press = (items, pref, value, text, fn) => {
    const b = button(text, fn, 'rd-btn');
    b.dataset.pref = pref;
    b.dataset.value = String(value);
    items.append(b);
    return b;
  };

  // 「− 数 ＋」の行（文字の大きさ・行の間）。next(向き) は、いまの値から1つ動かした値
  const stepper = (name, label, amount, [less, more], next) => {
    const items = row(name, label);
    const make = (sign, text, word) => {
      const b = press(items, name, sign * amount, text, () => choose(name, next(sign)));
      b.setAttribute('aria-label', word);
      return b;
    };
    const smaller = make(-1, '−', less);
    const number = el('span', 'st-value');
    items.append(number);
    return { smaller, number, bigger: make(1, '＋', more) };
  };
  const size = stepper('size', '文字の大きさ', STEP, ['文字を小さく', '文字を大きく'],
    (sign) => Math.min(MAX, Math.max(MIN, ctx.prefs.size + sign * STEP)));
  let line = null;

  const choices = [];
  const notes = {};
  for (const [name, label, options] of ROWS) {
    if (name === 'line') {
      line = stepper(name, label, LINE.step, ['行の間をせまく', '行の間を広く'], (sign) => lineValue(ctx.prefs.line + sign * LINE.step));
      continue;
    }
    const items = row(name, label);
    for (const [value, text] of options) choices.push([press(items, name, value, text, () => choose(name, value)), name, value]);
    if (name === 'jp' || name === 'en') {
      notes[name] = el('p', 'st-note');
      notes[name].dataset.note = name;
      notes[name].hidden = true;
      list.append(notes[name]);
    }
  }

  function note(name, text, loading = false) {
    const p = notes[name];
    p.textContent = text;
    p.hidden = !text;
    p.toggleAttribute('data-loading', loading);
  }

  // いまの書体が出せず、代わりを使っているとき（と、読み込んでいる間）の説明
  function explain({ jp, en }) {
    for (const [name, { want, used, loading }] of Object.entries({ jp, en })) {
      if (loading) note(name, '書体を読み込んでいます…', true);
      else if (used === 'sans-serif') note(name, '書体を読み込めなかったため、端末の標準の字で出しています');
      else if (used !== want) note(name, `この本にもこの端末にも入っていないため、${NAMES[used]} で出しています`);
      else note(name, '');
    }
  }

  function render() {
    for (const [step, value, min, max, text] of [
      [size, ctx.prefs.size, MIN, MAX, String(ctx.prefs.size)],
      [line, ctx.prefs.line, LINE.min, LINE.max, ctx.prefs.line.toFixed(1)],
    ]) {
      step.number.textContent = text;
      step.smaller.disabled = value <= min;
      step.bigger.disabled = value >= max;
    }
    for (const [b, name, value] of choices) b.setAttribute('aria-pressed', String(ctx.prefs[name] === value));
  }

  let waiting = false;
  function refresh() {
    if (root.hidden || !root.isConnected) return;
    render();
    // 英語の版は右端をそろえないので（book.css）、項目を出さない
    list.querySelector('[data-row=justify]').hidden = ctx.pager.content.lang.startsWith('en');
    const fonts = describeFonts(ctx.book, ctx.prefs);
    explain(fonts);
    ctx.mask();
    // 待つのをやめた後で読み終わった書体は、同じ値を入れ直して本文にも使う（閉じていれば、次に開いたとき）
    if (ctx.view.style.getPropertyValue('--font').trim() !== fonts.font) ctx.setPref('jp', ctx.prefs.jp);
    if (fontsLoading() && !waiting) {
      waiting = true;
      fontsSettled().then(() => {
        waiting = false;
        refresh();
      });
    }
  }

  let latest = 0;
  async function choose(name, value) {
    const mine = ++latest;
    const done = ctx.setPref(name, value); // 設定の値と、書体の読み込みの開始は、ここですぐ済む
    render();
    explain(describeFonts(ctx.book, ctx.prefs));
    ctx.mask();
    try {
      await done;
    } catch (e) {
      console.warn(e);
    }
    if (mine === latest) refresh();
  }

  ctx.on('prefs', refresh);
  ctx.on('book', refresh);

  return {
    root,
    show: () => {
      root.hidden = false;
      refresh();
    },
    hide: () => { root.hidden = true; },
  };
}
