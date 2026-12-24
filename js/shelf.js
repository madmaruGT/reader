// 本棚の画面。覚えている一覧をすぐ出し、裏で新しい一覧を取る。
//   createShelf({ root, store, device, relayUrl, sync, openReader, onReregister, onUnregistered }) → { ready, destroy() }
//       sync：読んだ位置の送り受け（sync.js）。読んだ位置の書き込みも、これを通す
//   読む画面の handle に offer({ place, frac, name }) があれば、ほかの端末で後から読んだ位置を知らせる（移るかは読む人が決める）
// 電子ペーパーで余計に書き換えないように、変わった本の枠だけを作り直す。
// 端末に無い本の表紙は、本の一部だけを裏で読んで保存する（gather）。読書中・受け取り中は休み、失敗しても何も言わない。
// 様子は page.dataset.covers（busy：読んでいる／done：残りなし／rest：休み）。
import { Relay } from './relay.js';
import { createFetcher } from './fetcher.js';
import { readMeta, coverImage } from './bookmeta.js';
import { readCover } from './covers.js';
import { usage } from './store.js';
import { isOnline } from './pwa.js';
import { buildShelf, sortBooks, searchBooks, shelvesOf, coverMarkOf, coverToFetch } from './library.js';
import { samePlace } from './sync.js';
import { el, button } from './ui.js';

const LABEL = { ja: '日本語', enja: '英語＋訳', en: '英語', '': 'そのまま' };
const ORDER = ['ja', 'enja', 'en', ''];
const SORTS = [['read', '最近読んだ順'], ['added', '新しい順'], ['title', '題名の順']];
const OFFLINE = '通信がありません。この端末に保存した本は読めます。';
const OFFLINE_BOOK = '通信がありません。この本はまだ端末に保存していないので、つながる所で開いてください。';
// 端末の通信は生きているのに、中継が返事をしないとき
const SILENT = '本棚から返事がありません。少し待ってから、もう一度開いてください。この端末に保存した本は読めます。';
const REVOKED = 'この端末の登録が取り消されています。もう一度登録してください。';
const UNSTABLE = new Set(['network', 'timeout', 'bad_response']);
const SEND_EVERY = 120000; // 読んでいる間に位置を送る間隔
const COVER_JOBS = 4; // 同時に表紙を読む冊数
const GONE = new Set(['not_found', 'out_of_shelf', 'sha_mismatch']); // その本だけ飛ばす失敗

const size = (bytes) => (bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1e3))}KB` : `${(bytes / 1e6).toFixed(1)}MB`);
const total = (versions) => versions.reduce((sum, v) => sum + v.size, 0);
const isLocal = (v) => v.state !== 'cloud';
const localId = (v) => v.savedId ?? v.id;

export function createShelf({ root, store, device, relayUrl, sync, openReader, onReregister, onUnregistered }) {
  const relay = relayUrl ? new Relay({ url: relayUrl, key: device.key }) : null;
  const fetcher = createFetcher({ relay, store });
  const life = new AbortController();
  const listen = (target, type, run, options) => target.addEventListener(type, run, { ...options, signal: life.signal });

  let list = null; // 覚えている一覧 { shelves, files, at }
  let saved = []; // 端末の本の目録
  let places = new Map(); // key → 読んだ位置
  let books = [];
  let offline = navigator.onLine === false;
  let silent = false; // 中継が返事をしないだけで、通信はある
  let probing = Promise.resolve();
  let probes = 0;
  let revoked = false;
  let listError = '';
  let message = '';
  let sorting = 'read';
  let tab = 'all';
  let query = '';
  let visible = [];
  let shown = 0;
  let viewKey = '';
  let syncing = null;
  let synced = 0;
  let panel = null; // 開いている小窓
  let reading = null; // 読んでいる本
  let backing = null; // 「戻る」を自分で呼んで、終わるのを待っている
  let backDone = null;
  let written = Promise.resolve(); // 読んだ位置の書き込み
  const cards = new Map(); // key → { sig, node }
  const covers = new Map(); // 表紙の目印 → blob の住所
  const tried = new Set(); // 本の中の情報を読もうとした本
  const kept = new Set(); // 端末に保存した本棚の表紙の名前（cloud:… none:…）
  const jobs = new Map(); // 読んでいる表紙：本の印 → 中止の道具
  const skipped = new Set(); // この起動では飛ばす本の印
  let listed = false; // この起動で一覧を受け取った
  let resting = false; // 表紙の受け取りに失敗して、休んでいる
  let unsaved = false; // 端末に保存できないので、表紙はあきらめる
  let receiving = 0; // 受け取り中の数
  // 保存してある表紙の名前は、最初に1回だけ読む
  const coversRead = store.coverKeys().then(
    (keys) => keys.forEach((key) => kept.add(key)),
    () => { unsaved = true; },
  );

  // ------------------------------------------------------------ 画面の骨組み
  const page = el('main', 'sh-shelf');
  page.dataset.screen = 'shelf';
  const header = el('header', 'sh-head');
  const search = el('input', 'sh-search');
  search.type = 'search';
  search.placeholder = '題名で探す';
  search.setAttribute('aria-label', '題名で探す');
  search.autocomplete = 'off';
  search.dataset.act = 'search';
  const sortBox = el('select', 'sh-sort');
  sortBox.dataset.act = 'sort';
  sortBox.setAttribute('aria-label', '並べ方');
  for (const [value, text] of SORTS) sortBox.append(new Option(text, value));
  const deviceButton = button('この端末', () => showDevice(), 'btn sh-device');
  deviceButton.dataset.act = 'device';
  const refreshButton = button('更新', () => refresh(), 'btn sh-refresh');
  refreshButton.dataset.act = 'refresh';
  header.append(el('h1', '', '本棚'), search, sortBox, refreshButton, deviceButton);
  const tabs = el('nav', 'sh-tabs');
  const notices = el('div', 'sh-notices');
  notices.setAttribute('role', 'status');
  const grid = el('div', 'sh-grid');
  grid.dataset.role = 'grid';
  const empty = el('p', 'sh-empty');
  empty.dataset.role = 'empty';
  page.append(header, tabs, notices, grid, empty);
  root.replaceChildren(page);

  // ------------------------------------------------------------ 中身を読む
  async function reload() {
    await sync.load(); // 閉じる直前の控えを、先に戻す
    const [kept, records, marks] = await Promise.all([store.getList(), store.listBooks(), store.getPlaces()]);
    list = kept;
    saved = records;
    places = new Map(marks.map((p) => [p.key, p]));
    arrange();
  }

  function arrange() {
    books = buildShelf({ files: list?.files, saved, places: sync.latest(), covers: kept });
  }

  // ------------------------------------------------------------ 本の枠
  // 開くときに選ぶ版：最後に読んだ版、無ければ 日本語 → 英語＋訳 → 英語 → 版なし
  function preferred(book, localOnly = false) {
    const last = (sync.mine(book.key) ?? places.get(book.key))?.place?.ver;
    const order = [last, ...ORDER];
    const found = order.map((ver) => book.versions.find((v) => v.ver === ver)).filter(Boolean);
    return (localOnly && found.find(isLocal)) || found[0];
  }

  function stateText(book) {
    if (book.versions.some((v) => v.state === 'update')) return '更新あり';
    if (book.versions.some(isLocal)) return '端末に保存済み';
    return size(preferred(book).size);
  }

  function coverMark(book) {
    if (!book.cover) return '';
    if (book.coverId.startsWith('cloud:')) return book.coverId; // 名前に中身の印が入っている
    const record = saved.find((r) => r.id === book.coverId);
    return `${book.coverId}:${record?.sha256 ?? ''}`;
  }

  async function coverUrl(id, mark) {
    if (!covers.has(mark)) {
      const blob = await store.getCover(id);
      if (!blob) return null;
      if (!covers.has(mark)) covers.set(mark, URL.createObjectURL(blob));
    }
    return covers.get(mark);
  }

  // 枠の中に表紙を入れる。swap は、出ている枠の絵だけを替えるとき（絵の準備ができるまで、前のまま）
  function draw(frame, book, ver, mark, swap) {
    frame.dataset.mark = mark;
    const current = () => frame.dataset.mark === mark;
    const bare = () => {
      frame.className = `sh-cover sh-bare ${ver || 'none'}`;
      frame.replaceChildren(el('span', 'sh-cover-title', book.title));
    };
    if (!mark) return bare();
    const image = el('img');
    image.alt = '';
    const show = () => {
      frame.className = 'sh-cover';
      frame.replaceChildren(image);
    };
    const ready = covers.get(mark);
    if (!swap) {
      show();
      if (ready) {
        image.src = ready;
        return;
      }
    }
    coverUrl(book.coverId, mark).then(async (url) => {
      if (!current()) return;
      if (!url) return bare();
      image.src = url;
      if (!swap) return;
      await image.decode();
      if (current()) show();
    }).catch(() => { if (current()) bare(); });
  }

  function card(book) {
    const mark = coverMark(book);
    const state = stateText(book);
    const percent = book.frac === null ? '' : `${Math.round(book.frac * 100)}%`;
    const ver = preferred(book).ver;
    const sig = JSON.stringify([book.title, book.creators, state, percent, ver, book.versions.map((v) => v.ver)]);
    const old = cards.get(book.key);
    // 表紙だけが変わったときは、枠を作り直さない（押している最中に替わらないように）
    if (old?.sig === sig) {
      if (old.mark !== mark) {
        old.mark = mark;
        draw(old.node.querySelector('.sh-cover'), book, ver, mark, true);
      }
      return old.node;
    }

    const node = el('article', 'sh-card');
    node.dataset.key = book.key;
    const openButton = button('', () => open(book.key), 'sh-open');
    openButton.dataset.act = 'open';
    const cover = el('span', 'sh-cover');
    draw(cover, book, ver, mark, false);
    openButton.append(cover, el('span', 'sh-title', book.title), el('span', 'sh-by', book.creators.join('、')));

    const foot = el('div', 'sh-foot');
    const info = el('div', 'sh-info');
    const badges = el('div', 'sh-badges');
    for (const v of book.versions) if (v.ver) badges.append(el('span', `sh-badge ${v.ver}`, LABEL[v.ver]));
    const line = el('span', 'sh-state', state);
    line.dataset.role = 'state';
    info.append(badges, el('span', 'sh-percent', percent && `読んだ ${percent}`), line);
    const more = button('⋯', () => showMenu(book.key), 'btn sh-more');
    more.dataset.act = 'more';
    more.setAttribute('aria-label', `「${book.title}」の操作`);
    foot.append(info, more);
    node.append(openButton, foot);
    cards.set(book.key, { sig, mark, node });
    return node;
  }

  // ------------------------------------------------------------ 並べる
  const columns = () => getComputedStyle(grid).gridTemplateColumns.split(' ').length;

  // 見えている分と、次の1画面分までを描く
  function place() {
    const wanted = visible.slice(0, shown);
    wanted.forEach((book, i) => {
      const node = card(book);
      const now = grid.children[i];
      if (now === node) return;
      // 同じ本の古い枠は、その場で入れ替える
      if (now && now.dataset.key === book.key) now.replaceWith(node);
      else grid.insertBefore(node, now ?? null);
    });
    while (grid.children.length > wanted.length) grid.lastElementChild.remove();
  }

  function fill() {
    const step = columns();
    if (shown < step && visible.length) {
      shown = step;
      place();
    }
    while (shown < visible.length && grid.lastElementChild?.getBoundingClientRect().top < innerHeight * 2) {
      shown += step;
      place();
    }
  }

  function renderTabs() {
    const wanted = [['all', 'すべて'], ...shelvesOf(books).map((s) => [`shelf:${s}`, s]), ['saved', 'この端末にある本']];
    if (books.length && !wanted.some(([id]) => id === tab)) tab = 'all';
    const sig = JSON.stringify([wanted, tab]);
    if (tabs.dataset.sig === sig) return;
    tabs.dataset.sig = sig;
    tabs.replaceChildren(...wanted.map(([id, text]) => {
      const b = button(text, () => {
        tab = id;
        store.setSetting('shelf.tab', id).catch(() => {});
        render();
      }, 'btn');
      b.dataset.tab = id;
      b.setAttribute('aria-pressed', String(id === tab));
      return b;
    }));
  }

  function render() {
    renderTabs();
    let found = books;
    if (tab === 'saved') found = books.filter((b) => b.versions.some(isLocal));
    else if (tab.startsWith('shelf:')) found = books.filter((b) => b.shelf === tab.slice(6));
    visible = sortBooks(searchBooks(found, query), sorting);
    const now = JSON.stringify([tab, sorting, query]);
    if (now !== viewKey) {
      viewKey = now;
      shown = 0;
      if (scrollY > 0) scrollTo(0, 0);
    }
    place();
    fill();
    let text = '';
    if (!visible.length) {
      if (!books.length) {
        if (list || !relay) text = '本棚に本がありません。';
        else if (!offline && !revoked && !listError) text = '本棚を読んでいます…';
      } else if (query) text = '見つかりません。';
      else if (tab === 'saved') text = 'この端末に保存した本はまだありません。';
      else text = 'この棚に本はありません。';
    }
    if (empty.textContent !== text) empty.textContent = text;
    renderNotices();
    backfill();
    gather();
  }

  function renderNotices() {
    const sig = JSON.stringify([offline, silent, revoked, listError, message]);
    if (notices.dataset.sig === sig) return;
    notices.dataset.sig = sig;
    notices.replaceChildren();
    if (revoked) {
      const box = el('p', 'sh-notice', REVOKED);
      box.dataset.role = 'revoked';
      const again = button('登録の画面へ', () => onReregister());
      again.dataset.act = 'reregister';
      box.append(again);
      notices.append(box);
    } else if (offline) notices.append(el('p', 'sh-notice', silent ? SILENT : OFFLINE));
    else if (listError) notices.append(el('p', 'sh-notice', listError));
    if (message) notices.append(el('p', 'sh-notice', message));
  }

  // 端末にあるのに、題名や表紙をまだ読んでいない本（前の版のアプリで受け取った本）を、1冊ずつ読む
  let filling = false;
  async function backfill() {
    if (filling) return;
    filling = true;
    try {
      for (;;) {
        const record = saved.find((r) => !r.info && !tried.has(r.id));
        if (!record || life.signal.aborted || reading) break;
        tried.add(record.id);
        await new Promise((done) => setTimeout(done, 50));
        const bytes = await store.getBook(record.id);
        if (!bytes) continue;
        const meta = await readMeta(bytes).catch(() => ({ title: '', creators: [], lang: '', cover: null }));
        await store.saveMeta(record.id, meta);
        await reload();
        render();
      }
    } catch { /* 次に開いたときに、もう一度試す */ } finally {
      filling = false;
    }
  }

  // ------------------------------------------------------------ 端末に無い本の表紙
  const canGather = () => !!relay && listed && !revoked && !offline && !resting && !unsaved && !reading && !opening
    && !receiving && navigator.onLine !== false && document.visibilityState !== 'hidden' && !life.signal.aborted;

  // 次に読む本：画面に見えている本 → いまの並び → 残りの本
  function nextCover() {
    const onScreen = visible.filter((book, i) => {
      const box = grid.children[i]?.getBoundingClientRect();
      return box && box.bottom > 0 && box.top < innerHeight;
    });
    for (const book of [...onScreen, ...visible, ...books]) {
      const file = coverToFetch(book, list.files, kept);
      if (!file) continue;
      const mark = coverMarkOf(file);
      if (!jobs.has(mark) && !skipped.has(mark)) return { file, mark };
    }
    return null;
  }

  function gather() {
    while (canGather() && jobs.size < COVER_JOBS) {
      const next = nextCover();
      if (!next) break;
      const stop = new AbortController();
      jobs.set(next.mark, stop);
      fetchCover(next.file, next.mark, stop.signal);
    }
    page.dataset.covers = jobs.size ? 'busy' : canGather() ? 'done' : 'rest';
  }

  // 読んでいる分を中止する（失敗には数えない）
  function pause() {
    for (const stop of jobs.values()) stop.abort();
  }

  async function fetchCover(file, mark, signal) {
    try {
      const found = await readCover(relay, file, { signal });
      const image = found && await coverImage(found.path, found.bytes);
      if (life.signal.aborted) return;
      if (found && !image) {
        skipped.add(mark);
        return;
      }
      const name = `${image ? 'cloud' : 'none'}:${mark}`;
      try {
        await store.saveCover(name, image);
      } catch (e) {
        unsaved = true;
        pause();
        console.warn(e);
        return;
      }
      kept.add(name);
      if (!image || life.signal.aborted) return;
      arrange();
      if (!reading) render(); // 読んでいる間は覚えるだけ（閉じたときに描く）
    } catch (e) {
      if (e.code === 'aborted' || life.signal.aborted) return;
      if (GONE.has(e.code)) {
        skipped.add(mark);
        return;
      }
      resting = true;
      pause();
      if (e.code === 'unauthorized') {
        fault(e);
        renderNotices();
      } else console.warn(e);
    } finally {
      jobs.delete(mark);
      gather();
    }
  }

  // 本棚から無くなった本・中身が変わった本の表紙を消す
  function prune(files) {
    if (!files.length) return;
    const marks = new Set(files.map(coverMarkOf));
    const stale = [...kept].filter((name) => !marks.has(name.slice(name.indexOf(':') + 1)));
    if (!stale.length) return;
    for (const name of stale) kept.delete(name);
    store.deleteCovers(stale).catch(() => {});
  }

  // ------------------------------------------------------------ 新しい一覧
  function refresh() {
    if (!relay || life.signal.aborted) return Promise.resolve();
    syncing ??= (async () => {
      page.dataset.sync = 'busy';
      refreshButton.disabled = true;
      let changed = false;
      try {
        const got = await relay.list();
        offline = false;
        silent = false;
        revoked = false;
        listError = '';
        synced = Date.now();
        await coversRead;
        prune(got.files);
        const same = (l) => JSON.stringify([[...l.shelves].sort(), [...l.files].sort((a, b) => (a.id < b.id ? -1 : 1))]);
        if (!list || same(list) !== same(got)) {
          await store.saveList({ shelves: got.shelves, files: got.files, at: Date.now() });
          await reload();
          changed = true;
        }
        listed = true;
        resting = false;
        page.dataset.sync = 'done';
      } catch (e) {
        fault(e);
        page.dataset.sync = 'failed';
      } finally {
        syncing = null;
        refreshButton.disabled = false;
      }
      if (life.signal.aborted) return;
      if (changed || !books.length) render();
      else {
        renderNotices();
        gather();
      }
    })();
    return syncing;
  }

  function fault(e) {
    if (e.code === 'unauthorized') revoked = true;
    else if (UNSTABLE.has(e.code)) {
      if (!offline) silent = false;
      offline = true;
      probe();
    } else listError = `本棚の一覧を読み込めませんでした。${e.message}`;
  }

  // 中継に届かなかったとき、端末の通信が生きているかを裏で確かめる（待たせず、分かったら文を替える）
  function probe() {
    const mine = ++probes;
    probing = (navigator.onLine === false ? Promise.resolve(false) : isOnline()).then((alive) => {
      if (mine !== probes || !offline || life.signal.aborted) return;
      silent = alive;
      renderNotices();
    });
    return probing;
  }

  // ------------------------------------------------------------ 読んだ位置の送り受け
  // 失敗しても何も言わない。登録の取り消しだけは、一覧と同じ扱いにする
  function syncFailed(e) {
    if (e.code !== 'unauthorized') return console.warn(e);
    if (life.signal.aborted) return;
    fault(e);
    renderNotices();
  }

  const send = () => (revoked || life.signal.aborted ? Promise.resolve() : sync.push().catch(syncFailed));

  // 送ってから受け取り、本棚か読む画面に反映する
  async function exchange() {
    if (revoked || life.signal.aborted) return;
    await send();
    const changed = await sync.pull().catch(syncFailed);
    if (life.signal.aborted) return;
    if (reading) offer(reading);
    else if (changed) {
      await reload();
      render();
    }
  }

  // ほかの端末で後から読んだ場所が、今の場所と違えば、読む画面に知らせてもらう（同じ知らせは1回だけ）
  function offer(session) {
    if (session !== reading || !session.handle?.offer) return;
    const found = sync.other(session.key);
    if (!found) return;
    const here = session.handle.place?.() ?? sync.mine(session.key)?.place;
    const mark = `${found.at} ${found.name}`;
    if (session.offered === mark || samePlace(found.place, here)) return;
    session.offered = mark;
    try {
      session.handle.offer({ place: found.place, frac: found.frac, name: found.name });
    } catch (e) {
      console.warn(e);
    }
  }

  // 読む画面から届いた場所を覚える。開いた所から動いていなければ、時刻は変えない
  // （開いただけで、ほかの端末より新しい位置にしないため）
  function record(session, spot) {
    if (!spot) return;
    const mine = sync.mine(session.key);
    const frac = Number.isFinite(spot.p) ? spot.p : 0;
    let at = Date.now();
    if (session.seen ? samePlace(spot, session.seen) : !mine && frac === 0) {
      if (spot.ver === (session.seen?.ver ?? session.ver)) return;
      at = mine?.at ?? 0; // 版を替えただけ
    }
    session.seen = spot;
    written = sync.keep(session.key, { place: spot, frac, at }).catch((e) => { message = e.message; });
    if (document.visibilityState === 'hidden') written.then(send);
  }

  // ------------------------------------------------------------ 履歴
  // 小窓か本を開いている間だけ、履歴を1つ足す（端末の「戻る」で閉じられるように）。重ねては足さない。
  // 本の中で閉じるものがあったときは、足した1つへ戻しておく。
  // 閉じてすぐ別のものを開く流れでは、同じ1つを使い回すので、調べるのは少し後にする
  function syncHistory() {
    if (backDone || life.signal.aborted) return;
    const wanted = !!(panel || reading);
    const has = !!history.state?.shelfLayer;
    if (wanted && !has) history.pushState({ shelfLayer: true }, '');
    else if (!wanted && has) goBack();
  }
  const syncSoon = () => setTimeout(syncHistory, 0);

  // 自分で履歴を動かして、終わるのを待つ
  function move(run) {
    backing = new Promise((done) => {
      const settle = () => {
        clearTimeout(timer);
        backDone = null;
        done();
        syncSoon(); // 戻っている間に、また何か開いたかもしれない
      };
      const timer = setTimeout(settle, 1000);
      backDone = settle;
    });
    run();
  }
  const goBack = () => move(() => history.back());

  // ------------------------------------------------------------ 小窓
  function closePanel() {
    if (!panel) return;
    panel.onClose?.();
    panel.veil.remove();
    panel = null;
    page.inert = !!reading;
    syncSoon();
  }

  function showPanel(title, { wide = false, onClose } = {}) {
    closePanel();
    const veil = el('div', `sh-veil${wide ? ' sh-wide' : ''}`);
    const box = el('section', 'sh-panel');
    box.dataset.role = 'panel';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', title);
    box.append(el('h2', '', title));
    veil.append(box);
    veil.addEventListener('click', (event) => {
      if (event.target === veil) closePanel();
    });
    page.inert = true;
    root.append(veil);
    panel = { veil, box, onClose };
    syncSoon();
    return box;
  }

  function closeButton(text = '閉じる') {
    const b = button(text, closePanel);
    b.dataset.act = 'close';
    return b;
  }

  function say(title, text) {
    const box = showPanel(title);
    const line = el('p', '', text);
    box.append(line, closeButton());
    return line;
  }

  // 1回目で何が起きるかを出し、2回目で実行する
  function twice(label, again, explain, act, run) {
    const wrap = el('div', 'sh-twice');
    const note = el('p', 'sh-warn');
    let armed = false;
    const b = button(label, async () => {
      if (!armed) {
        armed = true;
        note.textContent = explain;
        b.textContent = again;
        b.classList.add('sh-armed');
        return;
      }
      b.disabled = true;
      try {
        await run();
      } catch (e) {
        note.textContent = e.message;
        b.disabled = false;
      }
    });
    b.dataset.act = act;
    wrap.append(note, b);
    return wrap;
  }

  // ------------------------------------------------------------ ⋯ のメニュー
  function showMenu(key) {
    const book = books.find((b) => b.key === key);
    if (!book) return;
    const box = showPanel(book.title);
    box.append(el('p', 'sh-label', '版を選んで開く'));
    const vers = el('div', 'sh-vers');
    for (const v of book.versions) {
      const b = button(`${LABEL[v.ver]}で開く`, () => {
        closePanel();
        open(key, v.ver);
      }, `btn sh-ver ${v.ver}`);
      if (!v.ver) b.textContent = 'そのまま開く';
      b.dataset.act = 'open-ver';
      b.dataset.ver = v.ver;
      vers.append(b);
    }
    box.append(vers);
    const updates = book.versions.filter((v) => v.state === 'update');
    const missing = book.versions.filter((v) => v.state === 'cloud');
    const fetchButton = (text, act, versions, done) => {
      const b = button(`${text}（${size(total(versions))}）`, async () => {
        closePanel();
        if (cannotReceive()) return;
        if (await receive(key, versions)) {
          message = done;
          renderNotices();
        }
      });
      b.dataset.act = act;
      box.append(b);
    };
    if (updates.length) fetchButton('新しい版を受け取る', 'update', updates, '新しい版を受け取りました。');
    if (missing.length) fetchButton('端末に保存しておく', 'keep', missing, '端末に保存しました。');
    if (book.versions.some(isLocal)) {
      const gone = book.versions.some((v) => v.state === 'gone');
      box.append(twice('この端末から消す', 'もう一度押すと、端末から消えます',
        gone ? 'この本は本棚にはもうありません。消すと読めなくなります。' : '消しても、本棚には残ります。',
        'delete', () => erase(book)));
    }
    box.append(closeButton());
  }

  async function erase(book) {
    const ids = new Set(book.versions.filter(isLocal).flatMap((v) => [v.id, localId(v)]));
    // 同じ版の古い控えも残さない
    for (const r of saved) {
      if ((r.shelf ?? '') === book.shelf && book.names.includes(r.name)) ids.add(r.id);
    }
    for (const id of ids) await store.deleteBook(id);
    message = '';
    closePanel();
    await reload();
    render();
  }

  // ------------------------------------------------------------ この端末
  async function showDevice() {
    const box = showPanel('この端末', { wide: true });
    const local = books.filter((b) => b.versions.some(isLocal));
    const used = saved.reduce((sum, r) => sum + r.size, 0);
    const summary = el('p', 'sh-used', `${local.length}冊を保存しています（${saved.length ? `約${size(used)}` : '0KB'}）`);
    summary.dataset.role = 'used';
    box.append(summary);
    const keep = el('p', 'sh-persist');
    keep.dataset.role = 'persist';
    box.append(keep);
    const removeAll = twice('この端末の本を全部消す', 'もう一度押すと、全部消えます',
      '端末に保存した本を全部消します。本棚の本と、読んだ位置は残ります。', 'delete-all', async () => {
        for (const r of await store.listBooks()) await store.deleteBook(r.id);
        await reload();
        render();
        await showDevice();
      });
    if (saved.length) box.append(removeAll);
    box.append(twice('登録を消す', 'もう一度押すと、登録を消します',
      'この端末の登録を消します。保存した本は残ります。もう一度使うには、新しい登録コードが必要です。', 'unregister', async () => {
        await store.clearDevice();
        closePanel();
        onUnregistered();
      }));
    const licenses = el('a', 'sh-link', '使っている部品の使用条件');
    licenses.href = new URL('../licenses/README.md', import.meta.url).href;
    licenses.target = '_blank';
    licenses.rel = 'noopener';
    licenses.dataset.role = 'licenses';
    box.append(licenses, closeButton());

    const answer = await store.getSetting('persist').catch(() => null);
    keep.textContent = {
      yes: '保存した本は、端末が勝手に消さない設定になっています。',
      no: '端末の空きが少なくなると、保存した本が消されることがあります。',
    }[answer] ?? 'この端末では、保存した本を消さない設定は使えません。';
    const space = await usage();
    if (space?.quota) summary.append(el('span', 'sh-quota', `端末で使える空きは約${((space.quota - space.used) / 1e9).toFixed(1)}GBです`));
  }

  // ------------------------------------------------------------ 受け取り
  function cannotReceive() {
    if (revoked) {
      say('受け取れません', REVOKED);
      return true;
    }
    if (offline || navigator.onLine === false || !relay) {
      if (!offline) {
        offline = true;
        silent = false;
        probe();
      }
      renderNotices();
      const line = say('受け取れません', silent ? SILENT : OFFLINE_BOOK);
      probing.then(() => { if (silent) line.textContent = SILENT; });
      refresh(); // 戻っていれば、次に押したときに受け取れる
      return true;
    }
    return false;
  }

  // 1つの版を受け取って保存し、番号が変わった古い分を消す
  async function take(v, options) {
    const file = list?.files.find((f) => f.id === v.id);
    if (!file) throw new Error('この本が本棚の一覧に見当たりません。少し待ってから、もう一度試してください。');
    const bytes = await fetcher.get(file, options);
    if (v.savedId && v.savedId !== v.id) await store.deleteBook(v.savedId);
    return bytes;
  }

  async function receive(key, versions) {
    receiving++;
    pause(); // 本の受け取りを先にする
    const stop = new AbortController();
    const box = showPanel('受け取り', { onClose: () => stop.abort() });
    const progress = el('p', 'sh-progress');
    progress.dataset.role = 'progress';
    const cancel = button('中止', closePanel);
    cancel.dataset.act = 'cancel';
    box.append(progress, cancel);
    const mine = panel;
    const all = total(versions);
    let done = 0;
    let painted = 0;
    // 電子ペーパーでは書き換えが目立つので、1秒に1回まで
    const paint = (got, force) => {
      if (!force && performance.now() - painted < 1000) return;
      painted = performance.now();
      progress.textContent = got >= all ? '端末に保存しています…' : `受け取っています… ${Math.floor((got / all) * 100)}％`;
    };
    paint(0, true);
    let wake = null;
    try {
      navigator.wakeLock?.request('screen').then((w) => { wake = w; if (panel !== mine) w.release(); }).catch(() => {});
      for (const v of versions) {
        await take(v, { signal: stop.signal, onProgress: (got) => paint(done + got) });
        done += v.size;
      }
      await reload();
      render();
      if (panel === mine) closePanel();
      return true;
    } catch (e) {
      await reload().catch(() => {});
      render();
      if (e.code === 'aborted') return false;
      fault(e.code === 'sha_mismatch' ? {} : e);
      listError = '';
      renderNotices();
      if (panel !== mine) return false;
      panel.onClose = null;
      progress.textContent = e.message;
      cancel.textContent = '閉じる';
      cancel.dataset.act = 'close';
      if (e.code === 'sha_mismatch') refresh();
      if (UNSTABLE.has(e.code)) probing.then(() => { if (silent) progress.textContent = SILENT; });
      return false;
    } finally {
      wake?.release().catch(() => {});
      receiving--;
      gather();
    }
  }

  // ------------------------------------------------------------ 開く
  let opening = false;
  async function open(key, ver) {
    if (opening || reading) return;
    let book = books.find((b) => b.key === key);
    if (!book) return;
    opening = true;
    pause();
    try {
      message = '';
      const away = offline || revoked || navigator.onLine === false;
      let v = ver === undefined ? preferred(book, away) : book.versions.find((x) => x.ver === ver);
      if (!isLocal(v)) {
        if (cannotReceive()) return;
        if (!(await receive(key, [v]))) return;
        book = books.find((b) => b.key === key) ?? book;
        v = book.versions.find((x) => x.ver === v.ver) ?? v;
      }
      await read(book, v.ver);
    } finally {
      opening = false;
      gather();
    }
  }

  // 読む画面が版の中身を求めたとき：端末にあればそれ、無ければ受け取る
  async function load(key, ver, first) {
    const book = books.find((b) => b.key === key) ?? first;
    const v = book.versions.find((x) => x.ver === ver);
    if (isLocal(v)) {
      const bytes = await store.getBook(localId(v));
      if (bytes) return bytes;
    }
    if (revoked) throw new Error(REVOKED);
    if (offline || navigator.onLine === false || !relay) throw new Error(silent ? SILENT : OFFLINE_BOOK);
    try {
      const bytes = await take(v);
      await reload();
      return bytes;
    } catch (e) {
      fault(e);
      if (UNSTABLE.has(e.code)) {
        await probing;
        if (silent) throw new Error(SILENT);
      }
      throw e;
    }
  }

  async function read(book, ver) {
    await backing;
    const before = sync.mine(book.key)?.place ?? null;
    const session = { key: book.key, ver, seen: before, offered: '', handle: null, closed: false, timer: 0 };
    reading = session;
    pause();
    syncHistory(); // 小窓から開いたときは、足してある1つをそのまま使う
    // 本棚はそのまま残す（戻ったときに同じ位置）。下で動かないようにするだけ
    page.inert = true;
    document.documentElement.style.overflow = 'hidden';
    try {
      const handle = await openReader({
        title: book.title,
        versions: book.versions.map((v) => ({ ver: v.ver, load: () => load(book.key, v.ver, book) })),
        version: ver,
        place: before,
        onPlace: (spot) => record(session, spot),
        onClose: () => finish(session),
      });
      session.handle = handle;
      // 開いている途中で「戻る」が押されていた
      if (session.closed) return handle?.close();
      // 画面の大きさが違うと、開いた所は覚えた場所と少しずれる。そこからの動きを見る
      if (session.seen === before) session.seen = handle?.place?.() ?? before;
      session.timer = setInterval(send, SEND_EVERY);
      offer(session); // 覚えている分ですぐ知らせ、受け取り直して新しければもう一度
      exchange();
    } catch (e) {
      say('本を開けませんでした', e.message);
      await finish(session);
    }
  }

  async function finish(session) {
    if (reading !== session) return;
    reading = null;
    session.closed = true;
    clearInterval(session.timer);
    page.inert = !!panel;
    document.documentElement.style.overflow = '';
    syncSoon();
    await written;
    if (life.signal.aborted) return;
    await reload();
    render();
    send();
  }

  // ------------------------------------------------------------ 操作
  listen(window, 'popstate', () => {
    if (backDone) { // 自分で呼んだ「戻る」「進む」
      backDone();
      return;
    }
    if (history.state?.shelfLayer) return;
    if (reading) {
      const session = reading;
      const handle = session.handle;
      // 本の中の小窓やメニューを閉じただけなら、本は開いたまま。
      // 足し直すと、次の「戻る」でアプリの外へ出ることがあるので、足してあった所へ「進む」
      if (handle?.back?.()) {
        move(() => history.forward());
        return;
      }
      finish(session);
      handle?.close();
    } else closePanel(); // 受け取り中なら「中止」と同じ
  });

  // 1画面分ずつ動かす（BOOX の横のボタンは PageUp・PageDown）。行の頭にそろえる
  function turn(direction) {
    const tops = [...grid.children].map((c) => c.getBoundingClientRect());
    let to;
    if (direction > 0) {
      const cut = tops.find((r) => r.bottom > innerHeight + 1);
      to = cut ? scrollY + cut.top - 8 : scrollY + innerHeight * 0.9;
      if (to <= scrollY + 1) to = scrollY + innerHeight * 0.9;
    } else {
      const want = scrollY - innerHeight;
      const row = tops.map((r) => scrollY + r.top - 8).find((t) => t >= want && t < scrollY - 1);
      to = want <= 0 ? 0 : row ?? want;
    }
    scrollTo({ top: to, behavior: 'instant' });
    fill();
  }

  listen(window, 'keydown', (event) => {
    if (reading) return;
    if (event.key === 'Escape' && panel) {
      closePanel();
      return;
    }
    if (event.key !== 'PageDown' && event.key !== 'PageUp') return;
    event.preventDefault();
    const direction = event.key === 'PageDown' ? 1 : -1;
    if (panel) panel.veil.scrollBy({ top: direction * innerHeight * 0.8, behavior: 'instant' });
    else turn(direction);
  });
  listen(window, 'scroll', () => { if (!reading) fill(); }, { passive: true });
  listen(window, 'resize', () => { if (!reading) fill(); });
  listen(window, 'online', () => {
    offline = false;
    silent = false;
    renderNotices();
    refresh();
    exchange();
  });
  listen(window, 'offline', () => {
    offline = true;
    silent = false;
    renderNotices();
    pause();
  });
  listen(document, 'visibilitychange', () => {
    // 隠れるとき：読む画面が場所を知らせた後で送る（聞き役の順は、こちらが先）
    if (document.visibilityState === 'hidden') {
      pause();
      setTimeout(() => written.then(send), 0);
      return;
    }
    resting = false;
    gather();
    if (!reading && Date.now() - synced > 60000) refresh();
    exchange();
  });
  let typing = 0;
  listen(search, 'input', () => {
    clearTimeout(typing);
    typing = setTimeout(() => {
      query = search.value.trim();
      render();
    }, 400);
  });
  listen(search, 'keydown', (event) => {
    if (event.key === 'Enter' && !event.isComposing) search.blur();
  });
  listen(sortBox, 'change', () => {
    sorting = sortBox.value;
    store.setSetting('shelf.sort', sorting).catch(() => {});
    render();
  });

  // ------------------------------------------------------------ 始め
  async function init() {
    history.scrollRestoration = 'manual';
    // 読んでいる途中で読み込み直したときは、履歴に残った分を戻る
    if (history.state?.shelfLayer) goBack();
    try {
      const [s, t] = await Promise.all([store.getSetting('shelf.sort'), store.getSetting('shelf.tab')]);
      if (SORTS.some(([value]) => value === s)) sorting = s;
      if (typeof t === 'string') tab = t;
      sortBox.value = sorting;
      await coversRead;
      await reload();
    } catch (e) {
      message = e.message;
    }
    render();
    refresh();
    exchange();
  }

  return {
    ready: init(),
    destroy() {
      life.abort();
      pause();
      clearInterval(reading?.timer);
      closePanel();
      if (history.state?.shelfLayer) history.back();
      clearTimeout(typing);
      for (const url of covers.values()) URL.revokeObjectURL(url);
      covers.clear();
      root.replaceChildren();
    },
  };
}
