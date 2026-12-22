// 「本棚から受け取る」（端末の登録と、本の受け取り）、「端末に残した本」、「結果を送る」。
// 鍵はこの端末の保存場所だけに置き、画面・結果・住所・エラーの文には出さない。結果に本の題名は書かない。
//   initShelf({ openSection, checkBook }) → { ready, record }
import { openReader } from './reader_view.js';
import { report } from './report.js';
import { Relay } from '../js/relay.js';
import { openStore, usage } from '../js/store.js';
import { deviceKind, isOnline, isStandalone } from '../js/pwa.js';

const FETCH = '本棚から受け取る';
const KEPT = '端末に残した本';
const OFFLINE_OPENED = '通信なしで本を開けた';
const MAX_REPORT = 60000; // 中継が受け付ける文字数

const $ = (selector) => document.querySelector(selector);
const make = (tag, className, text) => {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  return el;
};
const button = (text, act, onClick) => {
  const b = make('button', '', text);
  b.type = 'button';
  b.dataset.act = act;
  b.addEventListener('click', () => {
    b.blur();
    onClick(b);
  });
  return b;
};

const mb = (bytes) => `${(bytes / 1e6).toFixed(1)}MB`;
const seconds = (ms) => `${(ms / 1000).toFixed(1)}秒`;
const now = () => new Date().toLocaleString('ja-JP');
const day = (value) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleDateString('ja-JP');
};
// 結果に書く呼び名（題名の代わり）
const label = (book) => `本（${mb(book.size)}・${book.shelf || '本棚'}）`;
const sha256 = async (bytes) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) => b.toString(16).padStart(2, '0')).join('');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// 1回目は聞き直し、4秒以内の2回目で実行する
function twice(el, run) {
  const text = el.textContent;
  let armed = 0;
  el.addEventListener('click', () => {
    if (!armed) {
      el.textContent = 'もう一度押すと消えます';
      armed = setTimeout(() => {
        armed = 0;
        el.textContent = text;
      }, 4000);
      return;
    }
    clearTimeout(armed);
    armed = 0;
    el.textContent = text;
    run();
  });
}

export function initShelf({ openSection, checkBook }) {
  let store = null;
  let storeError = '';
  let relayUrl = '';
  let relay = null;
  let device = null;
  let unsaved = null; // 登録はできたが、端末に書けなかった分（コードを無駄にしない）
  let persisted = '';
  let online = true;
  let busy = false;
  let opening = false;

  // ---------------------------------------------------------------- 結果
  const note = (item, key, value) => report.set(item, { ...report.get(item), [key]: value });
  function trouble(item, what, message) {
    note(item, '失敗', [...(report.get(item)?.['失敗'] ?? []), `${now()} ${what}：${message}`].slice(-8));
  }
  function recordDevice() {
    note(FETCH, '登録', device ? `登録済みです（${device.name}）` : 'まだです');
    if (persisted) note(FETCH, '端末の保存を消さない設定', persisted);
  }

  // ---------------------------------------------------------------- 画面の切り替え
  function show() {
    $('#relay-unready').hidden = !!relayUrl;
    $('#relay-offline').hidden = !relayUrl || online;
    $('#relay-online').hidden = !relayUrl || !online;
    $('#register-form').hidden = !!device;
    $('#registered').hidden = !device;
    $('#registered-name').textContent = device ? `登録済みです（${device.name}）` : '';
    $('#send').hidden = !device || !relayUrl;
    // 案内の文だけを入れ替える（「送りました」などは残す）
    const status = $('#send-status');
    const guide = !relayUrl ? 'まだ準備中です。上の「コピー」を押して、貼り付けて返してください。'
      : !device ? 'この端末は登録していないので、上の「コピー」を押して、貼り付けて返してください。' : '';
    if (guide || status.dataset.guide) status.textContent = guide;
    status.dataset.guide = guide ? '1' : '';
    // 通信が無いときは、前の一覧やエラーを出さない（受け取りの途中は、その様子を残す）
    const quiet = !!relayUrl && !online && !busy;
    for (const id of ['#persist-message', '#relay-status', '#shelf-list']) $(id).hidden = quiet;
    $('#relay-error').hidden = quiet && !storeError;
    lock();
  }
  // 受け取り・登録の途中は、ほかの操作を押せなくする
  function lock() {
    const appleFirst = ['ipad', 'iphone'].includes(deviceKind()) && !isStandalone();
    $('#ipad-first').hidden = !appleFirst;
    $('#register').disabled = busy || appleFirst || !store;
    for (const el of document.querySelectorAll('[data-lock]')) el.disabled = busy;
  }
  const setBusy = (value) => {
    busy = value;
    lock();
  };

  function fail(box, error) {
    box.textContent = error.message;
    if (error.code === 'unauthorized') {
      const redo = button('登録をやり直す', 'redo', () => unregister());
      redo.dataset.lock = '1';
      box.append(make('br'), redo);
    }
  }

  async function checkOnline() {
    online = await isOnline();
    show();
  }

  // ---------------------------------------------------------------- 登録
  async function register() {
    if (busy || !store) return;
    const code = $('#code').value.trim();
    const name = $('#device-name').value.trim();
    const error = $('#relay-error');
    error.textContent = '';
    if (!unsaved && (!code || !name)) {
      error.textContent = '登録コードと、端末の名前を入れてください。';
      return;
    }
    setBusy(true);
    $('#relay-status').textContent = '登録しています…';
    try {
      // 返事が届かなかったときは、同じ relay でやり直す（同じコードがそのまま使える）
      relay ??= new Relay({ url: relayUrl });
      if (!unsaved) unsaved = await relay.register(code, name);
      await store.setDevice(unsaved);
      device = { key: unsaved.key, deviceId: unsaved.deviceId, name: unsaved.name };
      unsaved = null;
      $('#code').value = '';
      recordDevice();
      show();
      persist();
    } catch (e) {
      fail(error, e);
      trouble(FETCH, '登録', e.message);
    } finally {
      $('#relay-status').textContent = '';
      setBusy(false);
    }
  }

  // 端末に「保存した本を勝手に消さないで」と頼む
  async function persist() {
    let answer = 'この端末では頼めません';
    try {
      if (navigator.storage?.persist) {
        answer = (await navigator.storage.persist()) ? 'できました（端末が勝手に消しません）' : 'できませんでした（端末の空きが少なくなると、消されることがあります）';
      }
    } catch { /* 頼めないブラウザもある */ }
    persisted = answer;
    $('#persist-message').textContent = `保存した本を消さない設定：${answer}`;
    recordDevice();
  }

  async function unregister() {
    if (busy) return;
    try {
      await store.clearDevice();
    } catch (e) {
      $('#relay-error').textContent = e.message;
      return;
    }
    device = null;
    relay = null;
    for (const id of ['#relay-error', '#relay-status', '#persist-message', '#shelf-list']) $(id).textContent = '';
    persisted = '';
    recordDevice();
    show();
  }

  const connected = () => {
    relay ??= new Relay({ url: relayUrl });
    relay.key = device.key;
    return relay;
  };

  // ---------------------------------------------------------------- 一覧と受け取り
  async function list() {
    if (busy || !device) return;
    setBusy(true);
    const box = $('#shelf-list');
    const status = $('#relay-status');
    $('#relay-error').textContent = '';
    box.textContent = '';
    status.textContent = '一覧を読んでいます…';
    try {
      const t0 = performance.now();
      const { shelves, files } = await connected().list();
      const kept = new Set((await store.listBooks()).map((b) => b.sha256));
      status.textContent = files.length ? '' : '本棚に本がありません。';
      const names = [...new Set([...shelves, ...files.map((f) => f.shelf)])];
      for (const shelf of names) {
        const books = files.filter((f) => f.shelf === shelf).sort((a, b) => a.name.localeCompare(b.name, 'ja'));
        if (books.length) box.append(make('h3', '', shelf || '本棚'), ...books.map((f) => shelfRow(f, kept.has(f.sha256))));
      }
      note(FETCH, '一覧', `${files.length}冊（${seconds(performance.now() - t0)}）`);
    } catch (e) {
      status.textContent = '';
      await checkOnline();
      if (online) {
        fail($('#relay-error'), e);
        trouble(FETCH, '一覧', e.message);
      }
    } finally {
      setBusy(false);
    }
  }

  function shelfRow(file, kept) {
    const row = make('div', 'book');
    const result = make('p', 'book-result');
    result.setAttribute('role', 'status');
    const actions = make('div', 'book-buttons');
    const get = button('受け取る', 'receive', () => receive(file, actions, result));
    get.dataset.lock = '1';
    actions.append(get);
    row.append(
      make('p', 'book-name', file.name),
      make('p', 'small', [mb(file.size), day(file.modified), kept ? 'この端末に保存してあります' : ''].filter(Boolean).join('・')),
      actions,
      result,
    );
    return row;
  }

  async function receive(file, actions, result) {
    if (busy || !device) return;
    setBusy(true);
    const stop = new AbortController();
    const cancel = button('中止', 'cancel', () => stop.abort());
    actions.append(cancel);
    const progress = (got) => {
      result.textContent = `受け取っています… ${file.size ? Math.floor((got / file.size) * 100) : 0}％（${mb(got)}／${mb(file.size)}）`;
    };
    progress(0);
    let wake = null;
    try {
      try {
        wake = await navigator.wakeLock?.request('screen');
      } catch { /* 画面を消さない機能が無くても続ける */ }
      const got = await connected().download(file, { signal: stop.signal, onProgress: progress });
      cancel.remove();
      result.textContent = '端末に保存しています…';
      let t0 = performance.now();
      await store.saveBook({ ...file, sha256: got.sha256 }, got.bytes);
      const saveMs = performance.now() - t0;
      // 保存した中身を読み戻して、同じかを確かめる
      t0 = performance.now();
      const back = await store.getBook(file.id);
      if (!back || (await sha256(back)) !== got.sha256) {
        await store.deleteBook(file.id);
        throw new Error('保存した中身が、受け取ったものと違いました。保存を取り消しました。もう一度受け取ってください。');
      }
      const times = `受け取り ${seconds(got.ms)}、保存 ${seconds(saveMs)}、読み戻して確かめる ${seconds(performance.now() - t0)}`;
      result.textContent = `終わりました。大きさ ${mb(file.size)}、${times}。中身は元と同じです。`;
      note(FETCH, '受け取り', { ...report.get(FETCH)?.['受け取り'], [label(file)]: `${times}。中身は元と同じです` });
      await showSaved();
    } catch (e) {
      result.textContent = '';
      // 一覧の後で本が小さくなると、中継は「範囲が大きさを超えた」と返すことがある
      const error = e.code === 'bad_request' ? new Error('本棚の本が更新された可能性があります。一覧を読み直してください。') : e;
      fail(result, error);
      trouble(FETCH, `受け取り（${label(file)}）`, error.message);
    } finally {
      cancel.remove();
      wake?.release().catch(() => {});
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------- 端末に残した本
  async function showSpace() {
    const space = await usage();
    $('#store-usage').textContent = space ? `使っている容量：約${mb(space.used)}（使える容量 約${(space.quota / 1e9).toFixed(1)}GB）` : '使っている容量は、この端末では分かりません。';
  }

  async function showSaved() {
    if (!store) return;
    const box = $('#saved-list');
    let books;
    try {
      books = await store.listBooks();
    } catch (e) {
      $('#store-error').textContent = e.message;
      return;
    }
    box.replaceChildren(...books.map(savedRow));
    if (!books.length) box.append(make('p', '', 'まだ本がありません。「本棚から受け取る」で受け取ってください。'));
    note(KEPT, '保存している本', books.length ? `${books.length}冊：${books.map(label).join('、')}` : '0冊');
    lock();
    await showSpace();
  }

  function savedRow(book) {
    const row = make('div', 'book');
    const actions = make('div', 'book-buttons');
    const remove = button('消す', 'delete', () => {});
    remove.dataset.lock = '1';
    twice(remove, () => erase(book));
    actions.append(
      button('開く', 'open', () => open(book)),
      button('調べる', 'check', () => check(book)),
      remove,
    );
    row.append(make('p', 'book-name', book.name), make('p', 'small', `${book.shelf || '本棚'}・${mb(book.size)}・保存した日 ${day(book.savedAt)}`), actions);
    return row;
  }

  async function read(book) {
    const bytes = await store.getBook(book.id);
    if (!bytes) throw new Error('この本の中身が見つかりません。「消す」で消してから、もう一度受け取ってください。');
    return bytes;
  }

  async function open(book) {
    if (opening || $('.rv')) return;
    opening = true;
    const status = $('#store-status');
    status.textContent = '開いています…';
    try {
      await openReader(await read(book), { title: book.name, label: label(book) });
      status.textContent = '';
      // 通信が無いときに開けたことを、自動で記録する
      isOnline().then((ok) => {
        if (ok) return;
        note(KEPT, OFFLINE_OPENED, `はい（${now()}）`);
        showOpened();
      });
    } catch (e) {
      status.textContent = `開けませんでした。${e.message}`;
      trouble(KEPT, `開く（${label(book)}）`, '開けませんでした');
    } finally {
      opening = false;
    }
  }

  function showOpened() {
    const value = report.get(KEPT)?.[OFFLINE_OPENED];
    $('#offline-opened').textContent = value ? `${OFFLINE_OPENED}：${value}` : '';
  }

  async function check(book) {
    if ($('.rv')) return;
    openSection('selfcheck'); // 結果はそこに出る
    await checkBook(() => read(book), label(book));
  }

  async function erase(book) {
    if (busy) return;
    setBusy(true);
    const status = $('#store-status');
    try {
      const before = await usage();
      await store.deleteBook(book.id);
      status.textContent = '消しました。容量が減るのを確かめています…';
      await showSaved();
      let after = await usage();
      const t0 = performance.now();
      // すぐには減らない端末があるので、減るまで最大10秒待って測り直す
      while (before && after && after.used >= before.used && performance.now() - t0 < 10000) {
        await sleep(500);
        after = await usage();
      }
      let line = '消しました。';
      if (before && after) {
        const waited = seconds(performance.now() - t0);
        line += `使っている容量 ${mb(before.used)} → ${mb(after.used)}（${after.used < before.used ? `待った時間 ${waited}` : `${waited}待っても減りませんでした`}）`;
      }
      status.textContent = line;
      note(KEPT, '消した', `${label(book)}。${line}`);
      await showSpace();
    } catch (e) {
      status.textContent = e.message;
      trouble(KEPT, '消す', e.message);
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------- 結果を送る
  async function send() {
    const status = $('#send-status');
    const el = $('#send');
    el.disabled = true;
    status.textContent = '送っています…';
    try {
      if (!(await isOnline())) throw new Error('いまは通信がありません。つながる所で、もう一度押してください。');
      let text = report.text();
      if (text.length > MAX_REPORT) text = `${text.slice(0, MAX_REPORT - 30)}\n（長いので、後ろを省きました）`;
      // 自動でやり直すと同じものが2つ届くことがあるので、やり直しは手で押す
      await connected().call('diagPut', { text }, { retries: 0 });
      status.textContent = `送りました（${new Date().toLocaleTimeString('ja-JP')}）。チャットに『送りました』と書いてください。`;
    } catch (e) {
      status.textContent = '';
      fail(status, e);
    } finally {
      el.disabled = false;
    }
  }

  // ---------------------------------------------------------------- 始め
  function record() {
    recordDevice();
    showOpened();
    return showSaved();
  }

  async function init() {
    const kind = deviceKind();
    // Android は、画面の広いものを BOOX と見なす（直せる）
    $('#device-name').value = { ipad: 'iPad', iphone: 'iPhone', pc: 'PC' }[kind] ?? (Math.min(screen.width, screen.height) >= 600 ? 'BOOX' : 'スマホ');
    $('#register').addEventListener('click', register);
    $('#list-books').addEventListener('click', list);
    twice($('#unregister'), unregister);
    $('#send').addEventListener('click', send);
    for (const key of ['relay', 'result']) $(`.item[data-key="${key}"] > h2 > button`).addEventListener('click', checkOnline);
    $('.item[data-key="store"] > h2 > button').addEventListener('click', showSaved);
    addEventListener('online', checkOnline);
    addEventListener('offline', checkOnline);

    try {
      // 住所は config.json から読む。空のときは「まだ準備中です」
      const config = await (await fetch(new URL('../config.json', import.meta.url))).json();
      relayUrl = typeof config.relay === 'string' ? config.relay : '';
    } catch { /* 読めないときも準備中の扱い */ }
    try {
      store = await openStore();
      device = await store.getDevice();
    } catch (e) {
      storeError = e.message;
    }
    $('#relay-error').textContent = storeError;
    $('#store-error').textContent = storeError;
    show();
    await record();
  }

  return { ready: init(), record };
}
