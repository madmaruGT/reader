// 本文の書体の使い分け。英字の書体を先に、日本語の書体を後に並べる（書体に無い字は、字ごとに次の書体になる）。
//   prepareFonts(book, prefs) → Promise<{ font, bold, jp: { want, used }, en: { want, used } }>
//       font・bold は CSS の font-family の文字。used は実際に使う書体（'ud'|'klee'|'biz'、'verdana'|'dejavu'、
//       読み込めなかったときは 'sans-serif'）。要るアプリの書体は読み終わってから返すが、読み始めて6秒たったら待たない
//       （その書体を抜いた並びを返し、読み込みは裏で続ける）
//   describeFonts(book, prefs) → { font, jp, en }：いまの様子を、読み込まずに調べる（設定の画面用）。
//       アプリの書体を読み込んでいる最中の jp・en には loading: true が付く
//   fontsLoading() → boolean：アプリの書体を読み込んでいる間は真
//   fontsSettled() → Promise：いま読み込んでいる書体が、読めるか失敗するまで待つ
//   isReal(family) → boolean：端末に本物が入っているか
//   keepFonts(prefs) → Promise：代わりに使うアプリの書体を、通信なしでも使えるように裏で取っておく
// Verdana と UDデジタル教科書体は公開が許されないので、アプリには入れない。端末か、本に入ったものだけを使う。

// アプリに入れた書体。端末の同じ名前の書体と混ざらないように、呼び名を変える。要るときだけ読み込む
const APP = {
  klee: { family: 'App Klee One', file: 'KleeOne-Regular.woff' },
  biz: { family: 'App BIZ UDPGothic', file: 'BIZUDPGothic-Regular.woff' },
  dejavu: { family: 'App DejaVu Sans', file: 'DejaVuSans.woff' },
};

// 端末の UDデジタル教科書体の名前。太さごとに名前が分かれる PC と、「NP」1つの PC がある
const udNames = (first) => [first, ''].flatMap((face) => ['UD デジタル 教科書体 NP', 'UD Digi Kyokasho NP'].map((n) => (face ? `${n}-${face}` : n)));
const UD = { R: udNames('R'), B: udNames('B') };

// 本物の見分け方：1000px のときの字の幅（この値は Windows の本物を測ったもの）。
// DejaVu Sans は Verdana と幅がよく似ているので、何文字も比べる。教科書体の「NP」はかなが全部同じ幅なので、英字で比べる
const REAL = [
  [/^verdana$/i, [{ m: 972.66, W: 988.77, i: 274.41, a: 600.59, '.': 363.77 }]],
  [/(教科書体|kyokasho) NP/i, [
    { m: 799.8, W: 923.83, i: 279.79, a: 607.91, '.': 328.12 },
    { m: 874.02, W: 950.2, i: 328.12, a: 645.02, '.': 372.07 },
  ]],
];

export function isReal(family) {
  const pen = document.createElement('canvas').getContext('2d');
  const width = (font, text) => {
    pen.font = `1000px ${font}`;
    return pen.measureText(text).width;
  };
  const known = REAL.find(([name]) => name.test(family))?.[1];
  if (known) {
    return ['monospace', 'serif'].some((base) => known.some((widths) => Object.entries(widths)
      .every(([ch, w]) => Math.abs(width(`"${family}", ${base}`, ch) - w) < 1)));
  }
  return ['monospace', 'serif'].some((base) => width(`"${family}", ${base}`, 'mWiいう永') !== width(base, 'mWiいう永'));
}

// 本を端末に保存したときに呼ぶ。取るだけで sw.js が保存する（LAZY）。サービスワーカーが効いていて、未保存のときだけ
const keeping = new Set();
export async function keepFonts(prefs) {
  if (!globalThis.navigator?.serviceWorker?.controller || !globalThis.caches) return;
  await Promise.all([prefs.jp === 'biz' ? 'biz' : 'klee', 'dejavu'].map(async (key) => {
    const url = new URL(`../fonts/${APP[key].file}`, import.meta.url).href;
    if (keeping.has(url)) return;
    keeping.add(url);
    try {
      if (!(await caches.match(url, { ignoreVary: true }))) await (await fetch(url)).arrayBuffer();
    } catch { /* 取れなければ、使うときにもう一度取る */ } finally {
      keeping.delete(url);
    }
  }));
}

const WAIT = 6000; // 通信が遅くても本が開けるように、書体を待つのはここまで
const states = {}; // 'loading' | 'ok' | 'failed'
const jobs = {};
const started = {};

export const fontsLoading = () => Object.values(states).includes('loading');
export const fontsSettled = () => Promise.all(Object.values(jobs));

// 失敗したものは、次に呼ばれたときにもう一度読む
function load(key) {
  if (states[key] === 'ok') return null;
  jobs[key] ??= (async () => {
    states[key] = 'loading';
    started[key] = Date.now();
    try {
      const { family, file } = APP[key];
      const face = new FontFace(family, `url("${new URL(`../fonts/${file}`, import.meta.url).href}")`);
      await face.load();
      document.fonts.add(face);
      states[key] = 'ok';
    } catch (e) {
      console.warn(`書体を読み込めませんでした（${key}）`, e);
      states[key] = 'failed';
    } finally {
      delete jobs[key];
    }
  })();
  return jobs[key];
}

// 読み始めから WAIT までだけ待つ（前から読んでいるものを、何度も待ち直さない）
function wait(key) {
  const job = load(key);
  if (!job) return null;
  return new Promise((done) => {
    const timer = setTimeout(done, Math.max(0, started[key] + WAIT - Date.now()));
    job.then(() => {
      clearTimeout(timer);
      done();
    });
  });
}

// どの書体を、どの順で使うか。「代わりを使うか」は、本か端末に書体のセットがあるかで決める（字の不足では決めない）
function plan(book, prefs) {
  const faces = (name) => book.fontFaces.filter((f) => f.family === name);
  const need = [];
  // 本に入った書体と端末の書体の組。本に太字が無いときは、端末の本物を太字に先に使う
  const own = (bookName, regular, bold) => {
    const inBook = faces(bookName).length ? [bookName] : [];
    const bookBold = faces(bookName).some((f) => /^(bold|[6-9]00)/.test(f.weight));
    return {
      regular: [...inBook, ...regular],
      bold: bookBold || !bold.length ? [...inBook, ...bold] : [...bold, ...inBook],
    };
  };
  const app = (key) => {
    need.push(key);
    const list = states[key] === 'ok' ? [APP[key].family] : [];
    return { regular: list, bold: list, used: states[key] === 'failed' ? 'sans-serif' : key, loading: states[key] === 'loading' };
  };

  let en = null;
  if (prefs.en === 'verdana') {
    const device = ['Verdana'].filter(isReal);
    const set = own('BookLatin', device, device);
    if (set.regular.length) en = { ...set, used: 'verdana' };
  }
  en ??= app('dejavu');

  // 本に英字の書体だけが入っているのは、日本語の字が無い本。そのために大きい書体は読み込まない
  const noJapanese = faces('BookLatin').length > 0 && !faces('BookJP').length;
  let jp = null;
  if (prefs.jp === 'ud') {
    const set = own('BookJP', UD.R.filter(isReal), UD.B.filter(isReal));
    if (set.regular.length || noJapanese) jp = { ...set, used: 'ud' };
  } else if (noJapanese) {
    jp = { regular: [], bold: [], used: prefs.jp };
  }
  jp ??= app(prefs.jp === 'biz' ? 'biz' : 'klee');

  const stack = (weight) => [...en[weight], ...jp[weight]].map((n) => `"${n}"`).concat('sans-serif').join(', ');
  const told = (want, set) => ({ want, used: set.used, ...(set.loading && { loading: true }) });
  return {
    need,
    fonts: { font: stack('regular'), bold: stack('bold'), jp: told(prefs.jp, jp), en: told(prefs.en, en) },
  };
}

export function describeFonts(book, prefs) {
  const { font, jp, en } = plan(book, prefs).fonts;
  return { font, jp, en };
}

export async function prepareFonts(book, prefs) {
  await Promise.all(plan(book, prefs).need.map(wait));
  // 読み込んでいる間に選び直されることがある（prefs は同じ入れ物）。いまの設定で、まだ読み始めていないものがあれば読む
  const now = plan(book, prefs);
  if (now.need.some((key) => states[key] === undefined)) return prepareFonts(book, prefs);
  return now.fonts;
}
