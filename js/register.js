// 登録の画面。打つのは登録コードだけ（端末の名前は自動）。
//   showRegister({ root, session, onDone(device), onBack? })
//       session = { store, relayUrl, relay, unsaved }：やり直しのために、呼ぶ側が持ち続ける
//       onBack があれば「本棚に戻る」を出す（登録し直すとき）
import { Relay } from './relay.js';
import { deviceKind, isStandalone } from './pwa.js';
import { el, button } from './ui.js';

const HOW = 'PC の『登録コードを出す』を開くと、8文字のコードが出ます';
const ANDROID_NOTE = '前に登録したのに本が見えないときは、Chrome を一度開いてから、ホーム画面の『本棚』を押し直してください。';
const RETRY = '同じコードのまま、もう一度「登録する」を押してください。';
const temporary = new Set(['network', 'timeout', 'bad_response', 'busy']);

const deviceName = () => ({ ipad: 'iPad', iphone: 'iPhone', pc: 'PC' }[deviceKind()]
  ?? (Math.min(screen.width, screen.height) >= 600 ? 'BOOX' : 'Android'));

// 全角で打っても、空白やハイフンが入っていてもよい
const normalize = (text) => text.normalize('NFKC').replace(/[\s\-‐‑‒–—―−ー]/g, '').toUpperCase();

function appleGuide(name) {
  const box = el('section', 'sh-guide');
  const steps = el('ol');
  steps.append(...[
    'このページを Safari で開きます。',
    '共有ボタン（四角から上向きの矢印が出た形）を押します。',
    '「ホーム画面に追加」を押します。見当たらないときは「表示を増やす」を押すと出ます。',
    '「ウェブアプリとして開く」という項目が出たら、オンにします。',
    '「追加」を押します。',
  ].map((step) => el('li', '', step)));
  box.append(
    el('h2', '', '最初に、ホーム画面に追加してください'),
    el('p', '', `${name} では、端末の登録より先に、この操作をしてください。Safari で開いたときと、追加したアイコンから開いたときでは、保存場所が別になるためです。Safari で登録したことや保存した本は、アイコンには引き継がれません。`),
    steps,
    el('p', '', '追加したアイコンから開き直してください。'),
  );
  return box;
}

export function showRegister({ root, session, onDone, onBack }) {
  const kind = deviceKind();
  const appleFirst = (kind === 'ipad' || kind === 'iphone') && !isStandalone();
  const page = el('main', 'sh-register');
  page.dataset.screen = 'register';
  page.append(el('h1', '', '本棚'));
  // Safari のまま開いた iPad では、ホーム画面への追加の案内だけを出す
  const backButton = () => {
    const back = button('本棚に戻る', onBack);
    back.dataset.act = 'back-shelf';
    return back;
  };
  if (appleFirst) {
    page.append(appleGuide(kind === 'ipad' ? 'iPad' : 'iPhone'));
    if (onBack) page.append(backButton());
    root.replaceChildren(page);
    scrollTo(0, 0);
    return;
  }

  const form = el('form');
  const label = el('label', 'sh-label', '登録コード');
  const input = el('input', 'sh-code');
  input.dataset.act = 'code';
  input.type = 'text';
  input.placeholder = 'ABCD-EFGH';
  input.setAttribute('autocapitalize', 'characters');
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocomplete', 'off');
  input.spellcheck = false;
  input.enterKeyHint = 'go';
  label.append(input);
  const go = button('登録する', null, 'btn sh-primary');
  go.type = 'submit';
  go.dataset.act = 'register';
  go.disabled = !session.relayUrl;
  const status = el('p', 'sh-status');
  status.setAttribute('role', 'status');
  const error = el('p', 'sh-error');
  error.dataset.role = 'error';
  error.setAttribute('role', 'alert');
  form.append(label, go);
  page.append(el('p', '', HOW), form, status, error);
  if (!session.relayUrl) page.append(el('p', '', 'まだ準備中です。'));
  if (kind === 'android' && !isStandalone()) page.append(el('p', 'sh-note', ANDROID_NOTE));
  if (onBack) page.append(backButton());

  let busy = false;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || go.disabled) return;
    error.textContent = '';
    const code = normalize(input.value);
    if (!session.unsaved && code.length !== 8) {
      error.textContent = '8文字の登録コードを入れてください。';
      return;
    }
    busy = true;
    go.disabled = true;
    input.blur();
    status.textContent = '登録しています…';
    try {
      // 返事が届かなかったときは、同じ relay でやり直す（同じコードがそのまま使える）
      session.relay ??= new Relay({ url: session.relayUrl });
      // 登録できたのに端末に書けなかった分は、コードを使い直さずに書き直す
      session.unsaved ??= await session.relay.register(`${code.slice(0, 4)}-${code.slice(4)}`, deviceName());
      const { key, deviceId, name } = session.unsaved;
      await session.store.setDevice({ key, deviceId, name });
      session.unsaved = null;
      session.relay = null;
      input.value = '';
      await onDone({ key, deviceId, name });
    } catch (e) {
      error.textContent = temporary.has(e.code) ? `${e.message} ${RETRY}` : e.message;
    } finally {
      busy = false;
      go.disabled = false;
      status.textContent = '';
    }
  });

  root.replaceChildren(page);
  scrollTo(0, 0);
}
