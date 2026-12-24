// 本を読む画面の枠と操作。body に全画面で重ねる。history（端末の「戻る」）には触らない。
//
//   openReader({ title, versions, version, place, onPlace, onClose }) → Promise<{ close(), place(), back(), offer() }>
//     versions: [{ ver: 'ja'|'enja'|'en'|'', load: async () => Uint8Array }]
//     onPlace(place)：画面が変わって2秒たったとき、閉じるとき、画面が隠れたとき
//     onClose()：どの閉じ方でも1回だけ。開けなかったときは説明の画面を出し、閉じたときに呼ぶ
//     back()：開いている小窓・小画面・メニューを1つ閉じたら true、何も開いていなければ false（下の知らせは数えない）
//     offer({ place, frac, name })：ほかの端末で読んだ場所を、下に知らせる（移るのは「そこへ移る」を押したときだけ）。
//       いまの場所から2画面分より離れているときだけ出す。もう一度呼ぶと差し替える
//
// ================================================================ 部品を作る人へ（reader.js・prefs.js・ui.js・reader.css は変えなくてよい）
// ctx（版を切り替えると book・flow・pager・view は入れ替わるので、覚えておかず毎回 ctx から読む）
//   root      読む画面のいちばん外側。小窓はここに足す（足した所で押しても、ページは送られない）
//   view      本文の枠（.rd-view）。本文は ctx.pager.content（.book-content）。横向きの2段では右の段（写し）もある（pager.contents・panes）
//   title, versions, version, book, flow, pager
//   prefs     いまの設定（読むだけ。変えるときは setPref）
//   setPref(name, value) → Promise   保存し、見た目に反映し、並べ直す（場所は保つ）
//   jump(ref, { char, inside, part }) → Promise<bool>   移る。元の場所を覚え、「元の場所へ」を出す。目次・探すの画面は閉じる。
//                                         ref は { s, k }（flow.locate で作る）か 'end'。null なら「移動先が見つかりませんでした」
//   open(name) / close()   name は 'menu'|'toc'|'text'|'find'。close() は開いている小画面かメニューを閉じる
//   switchTo(ver) → Promise<bool>    版の切り替え。今の画面を出したまま次の版を開き、用意ができたら替える
//   say(text)          下に短い知らせを2秒出す
//   mask()             data-mask の付いた要素（出ている帯・小窓）の縁で、半分になる行を白い板で隠し直す。
//                      出したとき・隠したとき・大きさを変えたときに呼ぶ。data-mask="8" なら、まわりに 8px の余白も
//   on(event, fn) → off()   'show'(here)：画面が描き直された（ハイライトや反転の印は、ここで付け直す）
//                           'turn'：利用者がページを送った（探すの印は、ここで消す）
//                           'book'：版が替わった（覚えている本の中身を捨てる）／'resize'／'prefs'／'close'
// 部品の形（toc・settings・find）：create(ctx) → { root, show(), hide(), key?(event) → 使ったら true }
//   最初に開いたときに作り、本を閉じるまで残る。root は reader が足す。枠は ui.js の panel()。
//   開いている間、ページを送るキーは本文に効かない。小画面の外（本文）を押すと閉じる。
// 小窓（note.js）：create(ctx) → { open(anchor), close(), isOpen() }
//   本文の ⓘ・引用・脚注（a[data-link="orig"|"cite"|"note"]、行き先は data-to="ファイル#id"）を押すと open(anchor)。
//   同じ印で閉じる・別の印に替えるのは open の役目。小窓の外を押す・ページを送るキーでは reader が close() を呼ぶ。
//   章への移動（data-link="jump"）と外の住所は reader が扱う。
// 見た目：小画面は class="rd-panel"（下から出すなら rd-sheet も）、押すものは rd-btn。z-index は reader.css の先頭。
// ================================================================
import { openEpub } from './epub.js';
import { createFlow } from './flow.js';
import { createPager } from './pager.js';
import { createScroller } from './scroller.js';
import { pressMore, syncMore } from './widemath.js';
import { readPrefs, writePrefs } from './prefs.js';
import { prepareFonts } from './fonts.js';
import { placeOf, resolve, textLength } from './place.js';
import { create as createToc } from './toc.js';
import { create as createNote } from './note.js';
import { create as createSettings } from './settings.js';
import { create as createFind } from './find.js';
import { deviceKind } from './pwa.js';
import { el, button, gauge, hideCutLines, belowStatusBar } from './ui.js';

const STYLES = ['book', 'reader', 'toc', 'note', 'settings', 'find'];
const LABEL = { ja: '日本語', enja: '英語＋訳', en: '英語', '': 'そのまま' };
const PANELS = { toc: createToc, text: createSettings, find: createFind };
const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown', 'AudioVolumeDown']);
const PREV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp', 'AudioVolumeUp']);
const SWIPE = 40; // これ以上の払いで送る
const SLOP = 10; // これ以内の動きは「押した」
const WHEEL_GAP = 250;
const BACK_PAGES = 5; // 「元の場所へ」は、これだけ送ると消える
const OFFER_SCREENS = 2; // ほかの端末の場所は、これより離れていれば知らせる。縦にこれだけ動かすと消える
const BIG = 8e6; // これより大きい本は、読み解きの前に「開いています…」を出す
const OPENING = '開いています…';
const DAMAGED = 'ファイルが壊れている可能性があります。もう一度受け取ってください。';

let current = null; // いま開いている読む画面

function ensureStyles() {
  return Promise.all(STYLES.map((name) => {
    const href = new URL(`../css/${name}.css`, import.meta.url).href;
    let link = [...document.querySelectorAll('link[rel=stylesheet]')].find((l) => l.href === href);
    if (link?.sheet) return null;
    return new Promise((done) => {
      if (!link) {
        link = el('link');
        link.rel = 'stylesheet';
        link.href = href;
        document.head.append(link);
      }
      link.addEventListener('load', done, { once: true });
      link.addEventListener('error', done, { once: true });
    });
  }));
}

export async function openReader(options) {
  current?.close();
  const reader = createReader(options);
  current = reader;
  await reader.ready;
  return reader.handle;
}

function createReader({ title = '', versions, version, place = null, onPlace, onClose }) {
  const life = new AbortController();
  const listen = (target, type, handler, extra) => target.addEventListener(type, handler, { signal: life.signal, ...extra });
  const timers = {};
  const later = (name, ms, fn) => {
    clearTimeout(timers[name]);
    timers[name] = setTimeout(fn, ms);
  };
  const events = new Map(); // 出来事の名前 → 聞き役
  const emit = (name, value) => {
    for (const fn of events.get(name) ?? []) {
      try {
        fn(value);
      } catch (e) {
        console.error(e);
      }
    }
  };

  let closed = false;
  let ready = false;
  let book = null;
  let flow = null;
  let pager = null;
  let view = null;
  let ver = (versions.find((v) => v.ver === version) ?? versions[0]).ver;
  const prefs = readPrefs();
  let fonts = null;
  let here = null; // いまの画面（pager の onShow）
  let lastPlace = place;
  let origin = null; // 「元の場所へ」の行き先 { ref, char, inside, part }
  let held = null; // 版を替え続ける間の元の場所。送る・移ると捨てる（替えるたびに少しずつ前へずれないように）
  let turned = 0;
  let open = null; // 'menu'|'toc'|'text'|'find'
  const parts = {}; // 作った小画面
  let note = null;
  let pending = 0; // 送っている途中の数
  let switching = false;
  let mode = prefs.flow; // いまの送り方（'page'＝1画面ずつ、'scroll'＝縦に動かす）
  let swapping = Promise.resolve(); // 送り方の切り替えは1つずつ
  let swaps = 0; // 終わっていない切り替えの数
  let travelled = 0; // 「元の場所へ」を出してから、手で動かした画面の数
  let starts = []; // 大きな章の始まり（本全体の割合）
  let offered = null; // 出している知らせ { place, travelled }

  // ------------------------------------------------------------ 画面の骨組み
  const root = el('div', `rd-root${deviceKind() === 'ipad' ? ' ipad' : ''}`);
  root.tabIndex = -1;
  root.dataset.state = 'opening';
  const page = el('div', 'rd-page');
  const stage = el('div', 'rd-stage');
  page.append(stage);

  const masks = el('div', 'rd-masks');
  const menu = el('div', 'rd-menu');
  menu.hidden = true;
  const upper = el('div', 'rd-bar rd-upper');
  const lower = el('div', 'rd-bar rd-lower');
  upper.dataset.mask = '';
  lower.dataset.mask = '';
  menu.append(upper, lower);

  const act = (name, text, fn, className = 'rd-btn') => {
    const b = button(text, fn, className);
    b.dataset.act = name;
    return b;
  };
  const topRow = el('div', 'rd-row rd-top');
  topRow.append(
    act('shelf', '‹ 本棚', () => close(), 'rd-btn rd-plain'),
    el('span', 'rd-title', title.replace(/^(?:\s*\[[^\]]*\])+\s*/, '')),
    act('toc', '目次', () => openPanel('toc')),
    act('find', '探す', () => openPanel('find')),
    act('text', '文字', () => openPanel('text')),
  );
  upper.append(topRow);
  const versionButtons = [];
  if (versions.length > 1) {
    const row = el('div', 'rd-row rd-vers');
    for (const v of versions) {
      if (!v.ver) continue;
      const b = button(LABEL[v.ver] ?? v.ver, () => switchTo(v.ver), 'rd-btn rd-ver');
      b.dataset.ver = v.ver;
      versionButtons.push(b);
      row.append(b);
    }
    if (versionButtons.length) upper.append(row);
  }
  // 戻る先があるときだけの段。無いときは場所も取らない
  const returnRow = el('div', 'rd-row rd-return');
  returnRow.hidden = true;
  returnRow.append(button('‹ 元の場所へ', () => goBack(), 'rd-btn rd-back'));
  const infoRow = el('div', 'rd-row');
  const menuName = el('span', 'rd-name');
  const left = el('span', 'rd-left');
  const menuPct = el('span', 'rd-pct');
  infoRow.append(menuName, left, menuPct);
  const moveRow = el('div', 'rd-row');
  const menuGauge = gauge();
  moveRow.append(
    act('prev', '‹ 前の章', () => chapter(-1), 'rd-btn rd-plain'),
    menuGauge.root,
    act('next', '次の章 ›', () => chapter(1), 'rd-btn rd-plain'),
  );
  lower.append(returnRow, infoRow, moveRow);

  // ほかの端末で読んだ場所の知らせ
  const offerBar = el('div', 'rd-bar rd-offer');
  offerBar.setAttribute('role', 'status');
  offerBar.dataset.mask = '';
  offerBar.hidden = true;
  const offerName = el('span', 'rd-offer-name');
  const offerRest = el('span');
  const offerText = el('p');
  offerText.append(offerName, offerRest);
  offerBar.append(
    offerText,
    act('offer-go', 'そこへ移る', () => acceptOffer()),
    act('offer-stay', 'このまま', () => {
      dropOffer();
      root.focus({ preventScroll: true });
    }),
  );

  const layer = el('div', 'rd-panels');
  const message = el('div', 'rd-say');
  message.setAttribute('role', 'status');
  message.hidden = true;
  const cover = el('div', 'rd-cover');
  root.append(page, masks, offerBar, menu, layer, message, cover);

  // 端末の下の横棒や角を避けるために、開いている間だけ viewport-fit=cover にする
  const meta = document.querySelector('meta[name=viewport]');
  const viewport = meta?.content;
  if (meta && !viewport.includes('viewport-fit')) meta.content = `${viewport}, viewport-fit=cover`;
  const focused = document.activeElement;
  document.body.append(root);
  root.focus({ preventScroll: true });

  // ------------------------------------------------------------ 上の余白
  // 時刻の帯の下から始まっていれば、上の安全な余白を足さない（reader.css）。指で広げている間は決め直さない
  const fit = () => {
    if (zoomed()) return;
    root.classList.toggle('rd-below-bar', belowStatusBar({ screenWidth: screen.width, screenHeight: screen.height, innerWidth, innerHeight }));
  };

  // ------------------------------------------------------------ 知らせ
  function say(text, ms = 2000) {
    if (closed) return;
    // 下のメニューが出ている間は、その上に出す
    if (open === 'menu') message.style.setProperty('--say-over', `${lower.offsetHeight}px`);
    else message.style.removeProperty('--say-over');
    message.textContent = text;
    message.hidden = false;
    if (ms) later('say', ms, () => { message.hidden = true; });
    else clearTimeout(timers.say);
  }
  const hush = () => {
    clearTimeout(timers.say);
    message.hidden = true;
  };

  function showLoading() {
    if (closed || ready || cover.firstChild) return;
    const box = el('p', 'rd-loading', OPENING);
    cover.append(box, button('‹ 本棚', () => close(), 'rd-btn'));
  }

  // ------------------------------------------------------------ 白い板
  function mask() {
    if (closed || !pager) return;
    // 知らせは、小窓・小画面・メニューの間は引っ込める（重なって押せなくならないように）
    offerBar.hidden = !offered || !!open || !!note?.isOpen();
    root.classList.toggle('rd-offering', !offerBar.hidden);
    const overlays = ready ? [...root.querySelectorAll('[data-mask]')].filter((e) => e.getClientRects().length) : [];
    hideCutLines(masks, pager.panes(), overlays);
  }

  // ------------------------------------------------------------ メニュー
  const percent = (p) => `${Math.round(p * 100)}%`;
  const fraction = () => (here ? (here.atEnd ? 1 : flow.fraction(here.ref, here.inside)) : 0);
  const heading = (ref) => flow.heading(ref)?.label ?? '';

  function update() {
    if (closed || !here) return;
    // 帯の高さが変わるので、出ているときは、縁の行を隠し直す
    if (returnRow.hidden !== !origin) {
      returnRow.hidden = !origin;
      if (open === 'menu') mask();
    }
    if (open !== 'menu') return;
    const p = fraction();
    menuName.textContent = heading(here.ref);
    menuPct.textContent = percent(p);
    menuGauge.set(p);
    const rest = pager.screensLeft();
    left.textContent = rest ? `この章はあと約${rest}画面` : 'この章の最後です';
    for (const b of versionButtons) b.setAttribute('aria-pressed', String(b.dataset.ver === ver));
  }

  // ------------------------------------------------------------ 場所
  function currentPlace() {
    if (ready && !closed) {
      try {
        const now = pager.here();
        if (now) lastPlace = placeOf(flow, now, ver);
      } catch (e) {
        console.warn(e);
      }
    }
    return lastPlace;
  }
  function tell() {
    clearTimeout(timers.place);
    if (!ready || closed) return;
    const spot = currentPlace();
    try {
      if (spot) onPlace?.(spot);
    } catch (e) {
      console.error(e);
    }
  }

  // 縦に動かしたときは info.scrolled（手で動かした画面の数）が付く。ページを送ったのと同じように扱う
  function shown(from, now, info) {
    if (closed || from !== pager) return;
    here = now;
    if (info?.scrolled) {
      closeNote();
      if (open === 'menu') closePanel();
      hush();
      held = null;
      travelled += info.scrolled;
      if (origin && turned + travelled >= BACK_PAGES) origin = null;
      if (offered && (offered.travelled += info.scrolled) >= OFFER_SCREENS) offered = null;
    }
    update();
    mask();
    emit('show', now);
    if (ready) later('place', 2000, tell);
  }

  // ------------------------------------------------------------ ほかの端末の場所の知らせ
  function dropOffer() {
    if (!offered) return;
    offered = null;
    mask();
  }

  // いまの画面の先頭から target まで、OFFER_SCREENS 画面より離れているか。本は並べ直さない：
  // 画面に入れてあるかたまりは実際の高さ、ほかは字数からの見当で足していき、超えた所でやめる
  function isFar(target) {
    const now = pager.here();
    if (!now) return false;
    let from = { ref: now.ref, inside: now.inside };
    let to = { ref: target.ref, inside: target.part === -1 ? 0 : target.char / (textLength(flow, target.ref) || 1) };
    if ((to.ref.s - from.ref.s || to.ref.k - from.ref.k || to.inside - from.inside) < 0) [from, to] = [to, from];
    const height = view.clientHeight;
    // 1段に入る字の数の見当（英字の幅は、かなや漢字の半分）。下の total は段の数で、2段なら2段で1画面
    const letter = prefs.size * (pager.content.lang === 'ja' ? 1 : 0.5);
    const perScreen = Math.max(1, (pager.content.clientWidth / letter) * (height / (prefs.size * prefs.line)));
    const screens = (ref) => {
      const box = pager.elementAt(ref)?.getBoundingClientRect();
      if (!box?.height) return flow.section(ref.s).weight(ref.k) / perScreen;
      // 次のかたまりも入っていれば、間の余白も数える
      const next = flow.next(ref);
      const below = next && pager.elementAt(next)?.getBoundingClientRect();
      return (below ? below.top - box.top : box.height) / height;
    };
    let total = 0;
    let skipped = from.inside;
    for (let ref = from.ref; ref; ref = flow.next(ref)) {
      const last = ref.s === to.ref.s && ref.k === to.ref.k;
      total += screens(ref) * ((last ? to.inside : 1) - skipped);
      if (total > OFFER_SCREENS * pager.columns) return true;
      if (last) return false;
      skipped = 0;
    }
    return true;
  }

  function offer(found) {
    const spot = found?.place;
    if (closed || !ready || !spot || typeof spot !== 'object') return;
    let far = false;
    try {
      far = isFar(resolve(flow, spot));
    } catch (e) {
      console.warn(e);
    }
    offered = far ? { place: spot, travelled: 0 } : null;
    if (far) {
      const name = (typeof found.name === 'string' && found.name.trim()) || '別の端末';
      const frac = Number.isFinite(found.frac) ? found.frac : Number.isFinite(spot.p) ? spot.p : 0;
      offerName.textContent = name;
      offerRest.textContent = `${/[!-~]$/.test(name) ? ' ' : ''}では ${percent(frac).replace('%', '％')}まで読んでいます`;
    }
    mask();
  }

  async function acceptOffer() {
    if (!offered) return;
    const target = resolve(flow, offered.place); // 版を替えた後でも、いまの版の場所にする
    if (!(await jump(target.ref, target))) return;
    tell(); // 2秒待たずに閉じられても残るように
    root.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ 本を開く
  function style(node, set) {
    const v = node.style;
    v.setProperty('--size', `${prefs.size}px`);
    v.setProperty('--line', prefs.line);
    v.setProperty('--font', set.font);
    v.setProperty('--font-bold', set.bold);
  }
  function classes(content, b, which) {
    content.lang = which === 'en' || which === 'enja' ? 'en' : which || b.lang || 'ja';
    content.classList.toggle('justify', prefs.justify);
    content.classList.toggle('dark', prefs.dark);
    content.classList.toggle('no-ruby', !prefs.ruby);
  }

  // 画面の枠と、いまの送り方の送る部品を作る
  function makeView(made, which, behind) {
    made.view = el('div', behind ? 'rd-view rd-behind' : 'rd-view');
    style(made.view, made.fonts);
    stage.append(made.view);
    made.mode = prefs.flow;
    const create = made.mode === 'scroll' ? createScroller : createPager;
    made.pager = create(made.view, made.flow, { spread: true, onShow: (now, info) => shown(made.pager, now, info) });
    for (const content of made.pager.contents) classes(content, made.book, which);
  }

  // 本を読み込んで、画面の枠とページ送りを作る（まだ開かない）
  async function load(which, behind) {
    const bytes = await versions.find((v) => v.ver === which).load();
    if (closed) return null;
    if (!behind && bytes.length > BIG) {
      showLoading();
      await new Promise((done) => setTimeout(done, 50));
    }
    const made = { book: await openEpub(bytes) };
    try {
      if (closed) throw new Error('closed');
      made.flow = createFlow(made.book);
      made.fonts = await prepareFonts(made.book, prefs);
      if (closed) throw new Error('closed');
      makeView(made, which, behind);
    } catch (e) {
      discard(made);
      if (closed) return null;
      throw e;
    }
    return made;
  }
  function discard(made) {
    made?.pager?.destroy();
    made?.view?.remove();
    made?.book?.close();
  }
  function adopt(made, which) {
    ({ book, flow, pager, view, fonts, mode } = made);
    ver = which;
    style(root, fonts);
    starts = flow.chapters();
    menuGauge.ticks(starts);
  }

  async function start() {
    root.classList.toggle('rd-scrolling', prefs.flow === 'scroll');
    later('loading', 300, showLoading);
    try {
      await ensureStyles();
      if (closed) return;
      fit();
      const made = await load(ver, false);
      if (!made) return;
      adopt(made, ver);
      const first = flow.first();
      if (!first) throw new Error('この本には読める文章がありません。');
      const target = place ? resolve(flow, place) : null;
      if (!(await pager.open(target ?? { ref: first })) && !closed) {
        throw new Error('この本には読める文章がありません。');
      }
      if (closed) return;
      ready = true;
      clearTimeout(timers.loading);
      cover.replaceChildren();
      size = stageSize(); // ここからの変化だけを並べ直す（見た目の読み込み前の大きさと比べない）
      root.dataset.state = 'ready';
      here = pager.here();
      shown(pager, here);
    } catch (e) {
      if (closed) return;
      console.warn(e);
      clearTimeout(timers.loading);
      root.dataset.state = 'error';
      const reason = /[぀-ヿ一-鿿]/.test(e?.message) ? e.message : DAMAGED;
      cover.replaceChildren(el('h2', '', '本を開けませんでした'), el('p', '', reason), button('‹ 本棚', () => close(), 'rd-btn'));
    }
  }

  // ------------------------------------------------------------ 小窓・小画面・メニュー
  const closeNote = () => {
    if (!note?.isOpen()) return false;
    note.close();
    mask();
    return true;
  };
  function closePanel() {
    if (!open) return false;
    const was = open;
    open = null;
    if (was === 'menu') menu.hidden = true;
    else parts[was].hide();
    mask();
    return true;
  }
  function openPanel(name) {
    if (!ready || closed || (name !== 'menu' && !PANELS[name])) return;
    closeNote();
    closePanel();
    hush();
    open = name;
    if (name === 'menu') {
      menu.hidden = false;
      update();
    } else {
      if (!parts[name]) {
        parts[name] = PANELS[name](ctx);
        layer.append(parts[name].root);
      }
      parts[name].show();
    }
    mask();
  }
  const back = () => !closed && (closeNote() || closePanel());

  // ------------------------------------------------------------ 送る・移る
  async function turn(direction) {
    if (!ready || closed) return;
    closeNote();
    if (open === 'menu') closePanel();
    const from = pager;
    pending++;
    try {
      const moved = await (direction > 0 ? from.next() : from.prev());
      if (closed || from !== pager) return;
      if (!moved) {
        say(direction > 0 ? '本の終わりです' : '本の始めです');
        return;
      }
      hush();
      held = null;
      if (origin && ++turned + travelled >= BACK_PAGES) origin = null;
      dropOffer();
      update();
      emit('turn');
    } catch (e) {
      console.warn(e);
      if (!closed) say('この先を表示できませんでした');
    } finally {
      pending--;
    }
  }

  async function jump(ref, { char = 0, inside, part } = {}) {
    if (!ready || closed) return false;
    if (!ref) {
      say('移動先が見つかりませんでした');
      return false;
    }
    closeNote();
    if (open !== 'menu') closePanel();
    const from = pager;
    const now = from.here();
    // 続けて移ったときは、最初にいた所を覚えたままにする
    const kept = origin;
    if (now && !(origin && turned === 0 && travelled < 0.5)) origin = { ref: now.ref, char: now.char, inside: now.inside, part: now.part };
    turned = 0;
    travelled = 0;
    try {
      const ok = await from.open(ref === 'end' ? 'end' : { ref, char, inside, part });
      if (closed || from !== pager) return false;
      if (!ok) origin = kept;
      else {
        held = null;
        hush();
        dropOffer();
      }
      update();
      return ok;
    } catch (e) {
      console.warn(e);
      origin = kept;
      if (!closed) say('移動先を表示できませんでした');
      return false;
    }
  }

  // 戻るのは寄り道の終わりなので、目次や「探す」で移るときと同じく、閉じて本文を見せる
  // （前の章・次の章と目盛りは、続けて使うのでメニューを出したままにする）
  async function goBack() {
    const target = origin;
    if (!target) return;
    closePanel();
    root.focus({ preventScroll: true });
    await jump(target.ref, target);
    origin = null;
    update();
  }

  // 大きな章の始まりへ。前は「いまの章の始め」、そこにいれば1つ前の章
  function chapter(direction) {
    const now = pager.here();
    if (!now) return;
    const at = flow.fraction({ s: now.ref.s, k: 0 });
    const all = [0, ...starts];
    let target;
    if (direction > 0) {
      target = all.find((x) => x > at + 1e-9);
      if (target === undefined) return say('これより後の章はありません');
    } else {
      // part が -1 でなければ、章の最初のかたまりの途中（2枚目の図など）
      const atStart = now.ref.k === 0 && now.char === 0 && now.part === -1 && all.some((x) => Math.abs(x - at) < 1e-9);
      target = all.filter((x) => (atStart ? x < at - 1e-9 : x <= at + 1e-9)).pop();
      if (target === undefined || (now.atStart && atStart)) return say('本の始めです');
    }
    return jump(target ? flow.at(target).ref : flow.first());
  }

  // 目盛りで指した所へ
  function seek(value) {
    if (value >= 0.999) return jump('end');
    const { ref, inside } = flow.at(value);
    const length = inside ? textLength(flow, ref) : 0;
    return jump(ref, { char: Math.min(Math.max(0, length - 1), Math.round(inside * length)) });
  }

  // 引いている間の章の名前。まず章のファイルの大きさだけで見当を付け、指が止まったら正しい名前にする（大きい本でも遅れない）
  function roughHeading(value) {
    const skip = book.spine.length > 1 ? book.spine.findIndex((s) => s.path === book.navPath) : -1;
    const sizes = book.sizes.map((n, i) => (i === skip ? 0 : Math.max(1, n)));
    let rest = value * sizes.reduce((a, b) => a + b, 0);
    let s = 0;
    while (s < sizes.length - 1 && rest >= sizes[s]) rest -= sizes[s++];
    let label = '';
    let found = -1;
    for (const entry of book.toc) {
      const at = book.spine.findIndex((x) => x.path === entry.path);
      if (at >= 0 && at <= s && at > found) [found, label] = [at, entry.label];
    }
    return label;
  }

  let drag = null; // 目盛りを引いている間の値
  const valueAt = (event) => {
    const r = menuGauge.root.getBoundingClientRect();
    return Math.min(1, Math.max(0, (event.clientX - r.left) / r.width));
  };
  function preview(value) {
    drag = value;
    menuGauge.set(value);
    menuPct.textContent = percent(value);
    menuName.textContent = roughHeading(value);
    later('preview', 150, () => {
      if (drag !== null) menuName.textContent = heading(flow.at(drag).ref);
    });
  }
  listen(menuGauge.root, 'pointerdown', (event) => {
    if (!event.isPrimary || event.button > 0) return;
    event.preventDefault();
    menuGauge.root.setPointerCapture(event.pointerId);
    preview(valueAt(event));
  });
  listen(menuGauge.root, 'pointermove', (event) => {
    if (drag !== null) preview(valueAt(event));
  });
  listen(menuGauge.root, 'pointerup', (event) => {
    if (drag === null) return;
    const value = valueAt(event);
    drag = null;
    clearTimeout(timers.preview);
    seek(value);
  });
  listen(menuGauge.root, 'pointercancel', () => {
    drag = null;
    clearTimeout(timers.preview);
    update();
  });

  // ------------------------------------------------------------ 指とマウス
  const zoomed = () => (window.visualViewport?.scale ?? 1) > 1.01;
  const selected = () => !(getSelection()?.isCollapsed ?? true);
  const scrollsSideways = (node) => {
    for (let e = node instanceof Element ? node : node?.parentElement; e && e !== page; e = e.parentElement) {
      if (e.classList.contains('book-content')) return false;
      if (e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX)) return true;
    }
    return false;
  };

  const fingers = new Set();
  let press = null;
  listen(page, 'pointerdown', (event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.isPrimary) {
      fingers.clear();
      press = null;
    }
    fingers.add(event.pointerId);
    if (fingers.size > 1) {
      press = null; // 2本の指は、広げる操作
      return;
    }
    if (!event.isPrimary) return;
    press = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      time: event.timeStamp,
      target: event.target,
      mouse: event.pointerType === 'mouse',
      selected: selected(),
      sideways: scrollsSideways(event.target),
      coasting: pager?.coasting?.() ?? false, // 勢いで動いている所に触れたのは、止める操作
      moved: 0,
    };
  });
  listen(window, 'pointermove', (event) => {
    if (press?.id === event.pointerId) press.moved = Math.max(press.moved, Math.hypot(event.clientX - press.x, event.clientY - press.y));
  });
  listen(window, 'pointercancel', (event) => {
    fingers.delete(event.pointerId);
    if (press?.id === event.pointerId) press = null;
  });
  listen(window, 'pointerup', (event) => {
    fingers.delete(event.pointerId);
    if (press?.id !== event.pointerId) return;
    const start = press;
    press = null;
    if (!ready) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const far = Math.max(Math.abs(dx), Math.abs(dy));
    if (!start.mouse && far >= SWIPE) {
      if (mode === 'scroll') return; // 指の払いは、本文を動かすのに使う
      if (zoomed() || start.sideways || start.selected || selected()) return;
      if (open && open !== 'menu') closePanel();
      else turn((Math.abs(dx) > Math.abs(dy) ? dx : dy) < 0 ? 1 : -1);
      return;
    }
    if (far > SLOP || start.moved > SLOP || event.timeStamp - start.time > 700 || start.coasting) return;
    tap(start, event.clientX);
  });
  // 速く2回押したときに、字が選ばれないように
  listen(page, 'mousedown', (event) => {
    if (event.detail > 1) event.preventDefault();
  });

  // 開いているものを閉じようと押した所が外の住所のリンクなら、閉じるだけ
  listen(page, 'click', (event) => {
    if (!event.target.closest('a[href]') || !(open || note?.isOpen())) return;
    event.preventDefault();
    closeNote();
    closePanel();
  }, { capture: true });

  // 本文の「続き ▶」（widemath.js）。右の段は写しなので、ここでまとめて受ける。ページは送らない
  listen(page, 'click', (event) => {
    const more = event.target.closest('.more-btn');
    if (!more) return;
    if (!(closePanel() || closeNote())) pressMore(more); // 開いているものがあれば、本文を押したときと同じで閉じるだけ
    root.focus({ preventScroll: true }); // 横のボタンやキーで、ページを送り続けられるように
  });
  listen(page, 'scroll', (event) => syncMore(event.target), { capture: true, passive: true }); // 指で動かしたとき

  function tap(start, x) {
    const target = start.target;
    if (target.closest('button, input, select, textarea, a[href]')) return;
    if (start.selected || selected()) {
      getSelection().removeAllRanges();
      return;
    }
    if (closePanel()) return;
    const link = target.closest('a[data-link]');
    if (link) {
      if (link.dataset.link === 'jump') {
        const [path, anchor] = link.dataset.to.split('#');
        jump(flow.locate(path, anchor));
      } else {
        note.open(link);
        mask();
      }
      return;
    }
    if (closeNote() || zoomed()) return;
    const third = (x - root.getBoundingClientRect().left) / root.clientWidth;
    if (third < 1 / 3) turn(-1);
    else if (third > 2 / 3) turn(1);
    else openPanel('menu');
  }

  let wheeled = -Infinity;
  listen(page, 'wheel', (event) => {
    if (event.ctrlKey || !ready) return; // ctrl は拡大
    if (mode === 'scroll') {
      // 本文の上はブラウザが動かす。端の余白の上で回したときは、本文に伝える
      if (!view.contains(event.target)) view.scrollTop += event.deltaY * (event.deltaMode === 1 ? 24 : 1);
      return;
    }
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || zoomed()) return;
    event.preventDefault();
    if (performance.now() - wheeled < WHEEL_GAP || Math.abs(event.deltaY) < 4) return;
    wheeled = performance.now();
    turn(event.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  // ------------------------------------------------------------ キー
  listen(window, 'keydown', (event) => {
    if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!back()) close();
      return;
    }
    if (!ready) return;
    if (open && open !== 'menu') {
      parts[open].key?.(event);
      return;
    }
    if (event.target.closest?.('input, textarea, select')) return;
    const space = event.key === ' ';
    let go = null;
    if (NEXT_KEYS.has(event.key) || (space && !event.shiftKey)) go = () => turn(1);
    else if (PREV_KEYS.has(event.key) || space) go = () => turn(-1);
    else if (event.key === 'Home') go = () => jump(flow.first());
    else if (event.key === 'End') go = () => jump('end');
    if (!go) return;
    event.preventDefault();
    if (event.repeat && pending) return; // 押し続けたときに、後から何画面も進まないように
    if (event.key === 'Home' || event.key === 'End') {
      closeNote();
      closePanel();
    }
    go();
  });

  // ------------------------------------------------------------ 大きさ・隠れる
  listen(window, 'resize', fit);
  let size = '';
  const stageSize = () => `${stage.clientWidth}x${stage.clientHeight}`;
  let resizes = 0;
  const watcher = new ResizeObserver(() => {
    if (!ready || closed || stageSize() === size) {
      size = stageSize();
      return;
    }
    size = stageSize();
    const mine = ++resizes;
    page.classList.add('rd-busy'); // 並べ終わるまで、古い形を見せない
    masks.replaceChildren();
    later('resize', 150, async () => {
      closeNote();
      try {
        await pager.relayout();
      } catch (e) {
        console.warn(e);
      }
      if (closed || mine !== resizes) return;
      page.classList.remove('rd-busy');
      mask();
      emit('resize');
    });
  });
  watcher.observe(stage);
  const viewScale = window.visualViewport;
  if (viewScale) listen(viewScale, 'resize', () => root.classList.toggle('rd-zoomed', zoomed()));
  listen(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden') tell();
  });
  listen(window, 'pagehide', () => tell());

  // ------------------------------------------------------------ 設定と版
  // 送り方を prefs.flow に合わせる。今の画面を出したまま次の形を作り、同じ所を開いてから替える
  async function applyFlow() {
    if (closed || !ready || mode === prefs.flow) return;
    closeNote();
    const spot = pager.here();
    const old = { pager, view };
    page.classList.add('rd-busy');
    root.classList.toggle('rd-scrolling', prefs.flow === 'scroll');
    size = stageSize(); // 本の場所の大きさが変わるのは、ここで扱う
    const made = { book, flow, fonts };
    try {
      makeView(made, ver, true);
      const { ref, char, inside, part } = spot;
      await made.pager.open({ ref, char, inside, part });
      if (closed) return discard({ pager: made.pager, view: made.view });
      adopt(made, ver);
      discard({ pager: old.pager, view: old.view });
      view.classList.remove('rd-behind');
      shown(pager, pager.here());
    } finally {
      page.classList.remove('rd-busy');
      mask();
    }
  }
  const changeFlow = () => {
    swaps++;
    swapping = swapping.then(applyFlow).catch((e) => {
      console.warn(e);
      if (!closed) say('送り方を替えられませんでした');
    }).finally(() => { swaps--; });
    return swapping;
  };

  async function setPref(name, value) {
    if (closed) return;
    prefs[name] = value;
    writePrefs(prefs);
    if (!ready) return;
    if (name === 'flow') {
      await changeFlow();
      if (!closed) emit('prefs');
      return;
    }
    // 切り替え中だけ待つ（ふだんは、書体の読み込みをここですぐ始める。設定の画面が「読み込んでいます」を出すため）
    if (swaps) await swapping;
    const next = await prepareFonts(book, prefs);
    if (closed) return;
    fonts = next;
    style(root, fonts);
    style(view, fonts);
    for (const content of pager.contents) classes(content, book, ver);
    closeNote();
    await pager.relayout();
    mask();
    emit('prefs');
  }

  async function switchTo(which) {
    if (!ready || closed || switching || which === ver || !versions.some((v) => v.ver === which)) return false;
    switching = true;
    later('slow', 300, () => say(OPENING, 0));
    let made = null;
    try {
      await swapping;
      made = await load(which, true);
      if (!made) return false;
      const spot = held ?? placeOf(flow, pager.here(), ver);
      if (!(await made.pager.open(resolve(made.flow, spot)))) throw new Error('この版には読める文章がありません。');
      if (closed) {
        discard(made);
        return false;
      }
      closeNote();
      const old = { book, pager, view };
      origin = null;
      held = spot;
      adopt(made, which);
      discard(old);
      view.classList.remove('rd-behind');
      offered = null;
      clearTimeout(timers.slow);
      hush();
      emit('book');
      shown(pager, pager.here());
      if (mode !== prefs.flow) changeFlow(); // 版を開いている間に、送り方が替えられた
      return true;
    } catch (e) {
      discard(made);
      clearTimeout(timers.slow);
      if (!closed) {
        console.warn(e);
        const reason = /[぀-ヿ一-鿿]/.test(e?.message) ? e.message : DAMAGED;
        say(`開けませんでした。${reason}`, 6000);
      }
      return false;
    } finally {
      switching = false;
    }
  }

  // ------------------------------------------------------------ 閉じる
  function close() {
    if (closed) return;
    tell(); // 閉じる前に、場所を知らせる
    emit('close');
    closed = true;
    life.abort();
    watcher.disconnect();
    for (const t of Object.values(timers)) clearTimeout(t);
    events.clear();
    if (note?.isOpen()) note.close();
    pager?.destroy();
    book?.close();
    root.remove();
    if (meta && viewport !== undefined) meta.content = viewport;
    if (focused?.isConnected) focused.focus?.({ preventScroll: true });
    if (current?.close === close) current = null;
    try {
      onClose?.();
    } catch (e) {
      console.error(e);
    }
  }

  const ctx = {
    root,
    get view() { return view; },
    title,
    versions,
    get version() { return ver; },
    get book() { return book; },
    get flow() { return flow; },
    get pager() { return pager; },
    prefs,
    setPref,
    jump,
    open: openPanel,
    close: closePanel,
    switchTo,
    say: (text) => say(text),
    mask,
    on(name, fn) {
      if (!events.has(name)) events.set(name, new Set());
      events.get(name).add(fn);
      return () => events.get(name)?.delete(fn);
    },
  };
  note = createNote(ctx);

  // 開く途中で閉じたときも、開く約束は終わる
  const stopped = new Promise((done) => life.signal.addEventListener('abort', done, { once: true }));
  return {
    ready: Promise.race([start(), stopped]),
    close,
    handle: { close, place: () => currentPlace(), back, offer },
  };
}
