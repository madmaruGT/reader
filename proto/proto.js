// 試作ページの本体。項目の開け閉め、端末の情報、数式と書体の見本、ボタンの確認、結果のまとめ。
import { openReader } from './reader_view.js';
import { runSelfCheck } from './selfcheck.js';
import { report } from './report.js';
import { initShelf } from './shelf_view.js';
import { isOnline, isStandalone, startOffline } from '../js/pwa.js';

const $ = (s, from = document) => from.querySelector(s);
const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};

// 思わぬ不具合は、画面と結果の両方に出す
const troubles = [];
function trouble(message) {
  troubles.push(String(message).slice(0, 200));
  report.set('起きた不具合', troubles.slice(-10));
}
addEventListener('error', (e) => trouble(e.message));
addEventListener('unhandledrejection', (e) => trouble(e.reason?.message ?? e.reason));
addEventListener('securitypolicyviolation', (e) => trouble(`読み込みを止めました（${e.violatedDirective}）`));

// ------------------------------------------------------------------ 端末の情報
function mathWorks() {
  const probe = make('div', 'probe');
  probe.innerHTML = '<math><mfrac><mn>1</mn><mn>2</mn></mfrac></math>';
  document.body.append(probe);
  const [top, bottom] = [...probe.querySelectorAll('mn')].map((e) => e.getBoundingClientRect());
  probe.remove();
  return top.height > 0 && top.bottom <= bottom.top + 1;
}

// ネットなしの準備と通信の有無は時間がかかることがあるので、分かったら端末の情報を書き直す
let offline = null;
let onlineAtOpen = null;
function watchNetwork() {
  isOnline().then((ok) => { onlineAtOpen = ok; return deviceInfo(); });
  startOffline().then((result) => { offline = result; return deviceInfo(); });
}

async function deviceInfo() {
  const rows = [['ブラウザとOS（名乗り）', navigator.userAgent]];
  try {
    const data = await navigator.userAgentData?.getHighEntropyValues(['platformVersion', 'model', 'fullVersionList']);
    if (data) {
      const browsers = (data.fullVersionList ?? []).filter((b) => !/not.?a.?brand/i.test(b.brand)).map((b) => `${b.brand} ${b.version}`);
      rows.push(['版と機種', `${browsers.join('、')}／${data.platform} ${data.platformVersion}${data.model ? `／機種 ${data.model}` : ''}`]);
    }
  } catch { /* 教えてくれないブラウザもある */ }
  let space = '分かりません';
  try {
    const { quota, usage } = await navigator.storage.estimate();
    space = `約${(quota / 1e9).toFixed(1)}GB（いま使っている分 ${(usage / 1e6).toFixed(1)}MB）`;
  } catch { /* 同上 */ }
  rows.push(
    ['ページが使える画面の大きさ', `${innerWidth}×${innerHeight}（画面全体 ${screen.width}×${screen.height}）`],
    ['画面の細かさ（倍率）', String(Math.round(devicePixelRatio * 100) / 100)],
    ['ホーム画面から開いたか', isStandalone() ? 'はい' : 'いいえ（ブラウザで開いています）'],
    ['数式の標準表示（MathML）', mathWorks() ? '効きます（分数が上下に並びます）' : '効きません'],
    ['使える容量', space],
    ['ネットなしの準備', !offline ? '準備中です' : offline.ready ? `できました（${offline.files}個のファイルを保存）` : `できませんでした。${offline.reason}`],
    ['開いたときの通信', onlineAtOpen === null ? '確かめています' : onlineAtOpen ? 'ありました' : 'ありませんでした'],
  );
  const list = $('#device');
  list.textContent = '';
  for (const [name, value] of rows) list.append(make('dt', '', name), make('dd', '', value));
  report.set('端末の情報', Object.fromEntries(rows));
}

// ------------------------------------------------------------------ 数式の見本
const MATHS = [
  ['分数', '<mfrac><mrow><mi>a</mi><mo>+</mo><mi>b</mi></mrow><mrow><mn>1</mn><mo>+</mo><mfrac><mi>c</mi><mi>d</mi></mfrac></mrow></mfrac>'],
  ['根号（ルート）', '<mi>x</mi><mo>=</mo><msqrt><mrow><msup><mi>a</mi><mn>2</mn></msup><mo>+</mo><msup><mi>b</mi><mn>2</mn></msup></mrow></msqrt><mo>+</mo><mroot><mi>y</mi><mn>3</mn></mroot>'],
  ['総和と積分', '<munderover><mo>∑</mo><mrow><mi>k</mi><mo>=</mo><mn>1</mn></mrow><mi>N</mi></munderover><msub><mi>x</mi><mi>k</mi></msub><mo>≤</mo><msubsup><mo>∫</mo><mn>0</mn><mi>∞</mi></msubsup><msup><mi>e</mi><mrow><mo>−</mo><mi>t</mi></mrow></msup><mi>d</mi><mi>t</mi>'],
  ['行列', '<mi>A</mi><mo>=</mo><mrow><mo>(</mo><mtable><mtr><mtd><mn>1</mn></mtd><mtd><mn>0</mn></mtd><mtd><mi>α</mi></mtd></mtr><mtr><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd><mtd><mi>β</mi></mtd></mtr><mtr><mtd><mi>γ</mi></mtd><mtd><mn>0</mn></mtd><mtd><mn>1</mn></mtd></mtr></mtable><mo>)</mo></mrow>'],
  ['複数行の式', '<mtable><mtr><mtd><mi>P</mi><mo>(</mo><mi>H</mi><mo>|</mo><mi>D</mi><mo>)</mo></mtd><mtd><mo>=</mo><mfrac><mrow><mi>P</mi><mo>(</mo><mi>D</mi><mo>|</mo><mi>H</mi><mo>)</mo><mi>P</mi><mo>(</mo><mi>H</mi><mo>)</mo></mrow><mrow><mi>P</mi><mo>(</mo><mi>D</mi><mo>)</mo></mrow></mfrac></mtd></mtr><mtr><mtd></mtd><mtd><mo>∝</mo><mi>P</mi><mo>(</mo><mi>D</mi><mo>|</mo><mi>H</mi><mo>)</mo><mi>P</mi><mo>(</mo><mi>H</mi><mo>)</mo></mtd></mtr></mtable>'],
];

async function mathSamples() {
  const box = $('#math');
  for (const [name, body] of MATHS) {
    const row = make('div', 'math-row');
    row.append(make('h3', '', name));
    for (const [className, label] of [['mf-stix', 'このページに入れてある数式の字（STIX Two Math）'], ['mf-device', '端末の標準の数式の字']]) {
      const cell = make('div', `math-cell ${className}`);
      const formula = make('div', 'formula');
      formula.innerHTML = `<math display="block">${body}</math>`;
      cell.append(make('p', 'small', label), formula);
      row.append(cell);
    }
    box.append(row);
  }
  const loaded = await document.fonts.load('16px "STIX Two Math"').then((f) => f.length > 0, () => false);
  report.set('数式の見本', {
    数式の標準表示: mathWorks() ? '効きます' : '効きません',
    入れてある数式の字: loaded ? '読み込めました' : '読み込めませんでした',
  });
}

// ------------------------------------------------------------------ 書体の見本
// 代わりの書体と文章の幅が違えば、その書体は端末に入っている
export function hasFont(name) {
  const span = make('span', 'probe', 'mmmmmmmmmmlli WQ@ 0123456789 あいう漢字');
  span.style.fontSize = '72px';
  document.body.append(span);
  const found = ['monospace', 'serif', 'sans-serif'].some((base) => {
    span.style.fontFamily = base;
    const before = span.getBoundingClientRect().width;
    span.style.fontFamily = `"${name}", ${base}`;
    return Math.abs(span.getBoundingClientRect().width - before) > 0.5;
  });
  span.remove();
  return found;
}

const NO_JA = '日本語の字は入っていないので、日本語は端末の字で出ます。';
const FONTS = [
  { title: 'UDデジタル教科書体', device: ['UD デジタル 教科書体 NP', 'UD Digi Kyokasho NP', 'UD デジタル 教科書体 NP-R', 'UD Digi Kyokasho NP-R'] },
  { title: 'Klee One', web: '見本 Klee One' },
  { title: 'BIZ UDPゴシック', web: '見本 BIZ UDPGothic' },
  { title: 'Verdana', device: ['Verdana'], note: NO_JA },
  { title: 'DejaVu Sans', web: '見本 DejaVu Sans', note: NO_JA },
];

async function fontSamples() {
  const text = await fetch(new URL('./font_sample.txt', import.meta.url)).then((r) => (r.ok ? r.text() : Promise.reject(new Error('見本の文章を受け取れませんでした'))));
  const result = {};
  for (const font of FONTS) {
    let family;
    let status;
    if (font.web) {
      family = font.web;
      const ok = await document.fonts.load(`16px "${family}"`, '雨a').then((f) => f.length > 0, () => false);
      status = ok ? 'このページに入れてある書体です（読み込めました）' : '読み込めませんでした。下の文章は代わりの字です';
    } else {
      family = font.device.find(hasFont);
      status = family ? `この端末に入っています（名前：${family}）` : 'この端末には入っていません。下の文章は代わりの字です';
    }
    const block = make('div', 'font-sample');
    const body = make('p', 'sample-text', text.trim());
    body.style.fontFamily = family ? `"${family}", sans-serif` : 'sans-serif';
    block.append(make('h3', '', font.title), make('p', 'small', `${status}${font.note ? `。${font.note}` : ''}`), body);
    block.dataset.loaded = '1';
    $('#fonts').append(block);
    result[font.title] = status;
  }
  report.set('フォントの見本', result);
}

// ------------------------------------------------------------------ 本を読む
let lastBook = null; // さっき開いた端末の本（中身はこの画面を閉じるまでだけ持つ）
let opening = false;

async function open(getBytes, label, keep) {
  if (opening || $('.rv')) return;
  opening = true;
  $('#open-message').textContent = '';
  $('#open-busy').textContent = '開いています…';
  try {
    const bytes = await getBytes();
    await openReader(bytes, { title: label, label });
    if (keep) {
      lastBook = bytes;
      $('#run-last').disabled = false;
    }
  } catch (e) {
    $('#open-message').textContent = `開けませんでした。${e.message}`;
  } finally {
    opening = false;
    $('#open-busy').textContent = '';
  }
}

async function sampleBytes() {
  const response = await fetch(new URL('../samples/sample.epub', import.meta.url)).catch(() => null);
  if (!response?.ok) throw new Error('見本の本を受け取れませんでした。通信できるか確かめてください。');
  return new Uint8Array(await response.arrayBuffer());
}

// ------------------------------------------------------------------ 自動で調べる
function showCheck() {
  const list = $('#check-result');
  list.textContent = '';
  for (const [name, lines] of Object.entries(report.get('自動で調べる') ?? {})) {
    list.append(make('li', 'heading', name), ...lines.map((line) => make('li', '', line)));
  }
}

async function check(getBytes, label, all) {
  if ($('.rv')) return;
  const buttons = [$('#run-sample'), $('#run-last')];
  for (const b of buttons) {
    b.blur();
    b.disabled = true;
  }
  $('#check-message').textContent = '';
  try {
    const result = await runSelfCheck(await getBytes(), { label, all });
    const kept = { ...report.get('自動で調べる') };
    // 中止した結果で、前に最後まで調べた結果を消さない
    const halfway = `${label}（途中で中止）`;
    delete kept[halfway];
    kept[result.stopped ? halfway : label] = [`調べた日時：${new Date().toLocaleString('ja-JP')}`, ...result.lines];
    report.set('自動で調べる', kept);
    showCheck();
    $('#check-result').scrollIntoView();
  } catch (e) {
    $('#check-message').textContent = `調べられませんでした。${e.message}`;
    trouble(`自動で調べる：${e.message}`);
  } finally {
    $('#run-sample').disabled = false;
    $('#run-last').disabled = !lastBook;
  }
}

// 項目を開く（閉じていれば押したのと同じ）
const openSection = (key) => {
  const head = $(`.item[data-key="${key}"] > h2 > button`);
  if (head.getAttribute('aria-expanded') !== 'true') head.click();
};

// ------------------------------------------------------------------ ボタンの確認
function keyCheck() {
  const root = make('div', 'kc');
  const scroller = make('div', 'kc-scroll');
  const filler = make('div', 'kc-filler');
  const panel = make('div', 'kc-panel');
  const end = make('button', '', '確認を終える');
  end.type = 'button';
  end.id = 'key-end';
  const list = make('ul', 'kc-log');
  panel.append(end, make('p', '', 'ボタンを押したり、指でなぞったりしてください。新しいものが上に出ます。終わるときは、上のボタンを指で押してください。'), list);
  filler.append(panel);
  scroller.append(filler);
  root.append(scroller);
  document.documentElement.classList.add('rv-open');
  document.body.append(root);

  const entries = [];
  const add = (text) => {
    if (entries[0]?.text === text) entries[0].count++;
    else entries.unshift({ text, count: 1 });
    entries.length = Math.min(entries.length, 30);
    const lines = entries.map((e) => (e.count > 1 ? `${e.text} ×${e.count}` : e.text));
    list.replaceChildren(...lines.map((line) => make('li', '', line)));
    report.set('ボタンの確認', ['新しい順：', ...lines]);
  };
  const direction = (dx, dy) => (Math.abs(dx) > Math.abs(dy) ? (dx < 0 ? '左' : '右') : (dy < 0 ? '上' : '下'));

  const MIDDLE = 2000;
  scroller.scrollTop = MIDDLE;
  let moved = 0;
  let timer = 0;
  scroller.addEventListener('scroll', () => {
    const d = scroller.scrollTop - MIDDLE;
    if (Math.abs(d) < 2) return;
    moved = d;
    clearTimeout(timer);
    timer = setTimeout(() => {
      add(`スクロール（${moved > 0 ? '下' : '上'}へ ${Math.round(Math.abs(moved))}）`);
      scroller.scrollTop = MIDDLE;
    }, 200);
  });

  const stopper = new AbortController();
  const on = (target, type, fn, options) => target.addEventListener(type, fn, { ...options, signal: stopper.signal });
  const name = (key) => (key === ' ' ? '（空白）' : key);
  const down = new Set();
  const onKey = (e) => {
    if (e.ctrlKey || e.metaKey) return; // ブラウザ自身の操作はじゃましない
    e.preventDefault();
    e.stopPropagation();
    const id = `key=${name(e.key)}　code=${e.code || '（なし）'}`;
    if (e.type === 'keydown') {
      down.add(id);
      add(`キーを押した：${id}`);
    } else if (!down.delete(id)) add(`キーを離した（押した合図なし）：${id}`);
  };
  on(window, 'keydown', onKey, { capture: true });
  on(window, 'keyup', onKey, { capture: true });
  on(root, 'wheel', (e) => {
    e.preventDefault();
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    add(`ホイール（${direction(e.deltaX, e.deltaY)}へ ${Math.round(Math.abs(d))}）`);
  }, { passive: false });
  let touch = null;
  on(root, 'touchstart', (e) => {
    const t = e.changedTouches[0];
    touch = { x: t.clientX, y: t.clientY, dx: 0, dy: 0 };
  }, { passive: true });
  on(root, 'touchmove', (e) => {
    if (!touch) return;
    touch.dx = e.changedTouches[0].clientX - touch.x;
    touch.dy = e.changedTouches[0].clientY - touch.y;
  }, { passive: true });
  const lift = () => {
    if (touch && Math.hypot(touch.dx, touch.dy) >= 20) {
      add(`指で${direction(touch.dx, touch.dy)}へなぞった（横 ${Math.round(touch.dx)}、縦 ${Math.round(touch.dy)}）`);
    }
    touch = null;
  };
  on(root, 'touchend', lift);
  on(root, 'touchcancel', lift);
  on(root, 'click', (e) => {
    if (e.target !== end) add(`画面を押した（横 ${Math.round(e.clientX)}、縦 ${Math.round(e.clientY)}）`);
  });
  on(root, 'contextmenu', (e) => {
    e.preventDefault();
    add('長押しまたは右クリック');
  });
  // 「戻る」の操作でページから出ないようにする
  history.pushState({ keyCheck: true }, '');
  on(window, 'popstate', () => {
    add('戻る操作（戻るボタンや、画面の端からのなぞり）');
    history.pushState({ keyCheck: true }, '');
  });

  end.addEventListener('click', () => {
    clearTimeout(timer);
    stopper.abort();
    if (history.state?.keyCheck) history.back();
    root.remove();
    document.documentElement.classList.remove('rv-open');
    if (!entries.length) report.set('ボタンの確認', '確認したが、何も届きませんでした');
  });
}

// ------------------------------------------------------------------ 項目の開け閉め・感想・結果
function setUpItems() {
  for (const item of document.querySelectorAll('.item')) {
    const head = $('h2 > button', item);
    const body = $('.body', item);
    head.addEventListener('click', () => {
      body.hidden = !body.hidden;
      head.setAttribute('aria-expanded', String(!body.hidden));
      if (item.dataset.key === 'result') showReport();
    });
    const name = item.dataset.name;
    if (!name) continue;
    const rating = make('fieldset', 'rating');
    rating.append(make('legend', '', 'この項目の感想'));
    const note = make('input', 'note');
    note.type = 'text';
    note.placeholder = 'ひとこと（なくてもよい）';
    note.setAttribute('aria-label', `${name}のひとこと`);
    const buttons = ['よい', '気になる', 'だめ'].map((rate) => {
      const b = make('button', '', rate);
      b.type = 'button';
      b.dataset.rate = rate;
      b.addEventListener('click', () => {
        const next = report.rating(name).rate === rate ? '' : rate;
        report.rate(name, next, note.value);
        showRatings();
      });
      return b;
    });
    note.addEventListener('input', () => report.rate(name, report.rating(name).rate, note.value));
    const group = make('div', 'rating-buttons');
    group.append(...buttons);
    rating.append(group, note);
    body.append(rating);
  }
}

function showRatings() {
  for (const item of document.querySelectorAll('.item[data-name]')) {
    const { rate, note } = report.rating(item.dataset.name);
    for (const b of item.querySelectorAll('[data-rate]')) b.setAttribute('aria-pressed', String(b.dataset.rate === rate));
    $('input.note', item).value = note;
  }
}

function showReport() {
  $('#report-text').value = report.text();
  $('#kept-message').hidden = report.kept;
}

async function copy() {
  const area = $('#report-text');
  showReport();
  let ok = false;
  try {
    await navigator.clipboard.writeText(area.value);
    ok = true;
  } catch {
    // 古いブラウザ向け：文字を選んでコピーする
    area.focus();
    area.select();
    area.setSelectionRange(0, area.value.length);
    ok = document.execCommand('copy');
  }
  $('#copy-status').textContent = ok
    ? 'コピーしました。そのまま貼り付けて返してください。'
    : 'コピーできませんでした。下の文字を長押しして全部選び、コピーしてください。';
}

async function record() {
  const tasks = await Promise.allSettled([deviceInfo(), mathSamples(), fontSamples()]);
  for (const t of tasks) if (t.status === 'rejected') trouble(t.reason?.message ?? t.reason);
}

async function start() {
  setUpItems();
  showRatings();
  showCheck();
  showReport();
  addEventListener('report-change', showReport);
  const shelf = initShelf({ openSection, checkBook: (getBytes, label) => check(getBytes, label, false) });

  $('#open-sample').addEventListener('click', (e) => {
    e.currentTarget.blur();
    open(sampleBytes, '見本の本', false);
  });
  $('#open-file-button').addEventListener('click', () => $('#open-file').click());
  $('#open-file').addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    open(async () => new Uint8Array(await file.arrayBuffer()), '端末の本', true)
      .then(() => { e.target.value = ''; });
  });
  $('#run-sample').addEventListener('click', () => check(sampleBytes, '見本の本', true));
  $('#run-last').addEventListener('click', () => check(async () => lastBook, '端末の本', false));
  $('#key-start').addEventListener('click', (e) => {
    e.currentTarget.blur();
    keyCheck();
  });
  $('#copy').addEventListener('click', copy);
  let armed = 0;
  const clearButton = $('#clear');
  const label = clearButton.textContent;
  clearButton.addEventListener('click', async () => {
    if (!armed) {
      clearButton.textContent = 'もう一度押すと消えます';
      armed = setTimeout(() => {
        armed = 0;
        clearButton.textContent = label;
      }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = 0;
    clearButton.textContent = label;
    report.clear();
    showRatings();
    showCheck();
    $('#copy-status').textContent = '';
    // 数式と書体の見本は作り直さず、結果だけ書き直す
    $('#math').textContent = '';
    $('#fonts').textContent = '';
    await Promise.all([record(), shelf.record()]);
  });

  watchNetwork();
  await Promise.all([record(), shelf.ready]);
  $('#load-message').remove();
  document.body.dataset.ready = '1';
}

start();
