// 入口の画面。端末に合わせた「ホーム画面に追加」の案内と、ネットなしの準備の様子を出す。
import { deviceKind, isStandalone, startOffline } from './pwa.js';

const $ = (selector) => document.querySelector(selector);
const make = (tag, text) => {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
};

function appleGuide(name) {
  return {
    title: '最初に、ホーム画面に追加してください',
    lead: [
      `${name} では、端末の登録より先に、この操作をしてください。Safari で開いたときと、追加したアイコンから開いたときでは、保存場所が別になるためです。Safari で登録したことや保存した本は、アイコンには引き継がれません。`,
    ],
    steps: [
      'このページを Safari で開きます。',
      '共有ボタン（四角から上向きの矢印が出た形）を押します。',
      '「ホーム画面に追加」を押します。見当たらないときは「表示を増やす」を押すと出ます。',
      '「ウェブアプリとして開く」という項目が出たら、オンにします。',
      '「追加」を押します。',
    ],
    tail: ['追加したアイコンから開き直してください。通信できる所で開いて、下に「できました」と出れば、その後は通信が無くても開けます。'],
  };
}

const ANDROID = {
  title: 'ホーム画面に追加するのがおすすめです',
  lead: ['画面を広く使えます。追加しなくても使えます。'],
  steps: [
    'Chrome で、右上の「︙」（その他）を押します。',
    '「ホーム画面に追加」または「インストールしてショートカットを作成」を押します。',
    '「インストール」を押し、画面の案内に従います。',
  ],
  tail: ['追加した後は、ホーム画面の「本棚」のアイコンから開きます。'],
};

function showGuide() {
  if (isStandalone()) return;
  const kind = deviceKind();
  const guide = { ipad: appleGuide('iPad'), iphone: appleGuide('iPhone'), android: ANDROID }[kind];
  if (!guide) return; // PC はそのままでよい
  const list = document.createElement('ol');
  list.append(...guide.steps.map((step) => make('li', step)));
  const box = $('#guide');
  box.append(make('h2', guide.title), ...guide.lead.map((t) => make('p', t)), list, ...guide.tail.map((t) => make('p', t)));
  box.hidden = false;
}

async function showOffline() {
  const { ready, reason } = await startOffline();
  const line = $('#offline-status');
  line.textContent = ready ? 'ネットなしで開く準備：できました' : `ネットなしで開く準備：できませんでした。${reason}`;
  line.dataset.state = ready ? 'ready' : 'failed';
}

showGuide();
$('#load-message').remove();
document.body.dataset.ready = '1';
showOffline();
