// 入口。登録していなければ登録の画面、していれば本棚を出す。読む画面は openReader（reader.js）を呼ぶ。
//   start({ root, config, openReader }) → Promise<void>
//       root：画面を入れる要素。config：{ relay: 中継の住所 }。見た目は css/shelf.css。
// 読んだ位置の送り受け（sync.js）は、ここで端末の鍵を付けて作り、本棚に渡す。
import { openStore } from './store.js';
import { Relay } from './relay.js';
import { createSync } from './sync.js';
import { deviceKind } from './pwa.js';
import { showRegister } from './register.js';
import { createShelf } from './shelf.js';
import { el } from './ui.js';

// 「保存した本を勝手に消さないで」と端末に頼み、結果を覚える
async function askToKeep(store) {
  let answer = 'none';
  try {
    if (navigator.storage?.persist) answer = (await navigator.storage.persist()) ? 'yes' : 'no';
  } catch { /* 頼めないブラウザもある */ }
  await store.setSetting('persist', answer).catch(() => {});
}

export async function start({ root, config, openReader }) {
  root.classList.add('shelf-app');
  if (deviceKind() === 'ipad') root.classList.add('ipad');
  const relayUrl = typeof config?.relay === 'string' ? config.relay : '';

  let store;
  let device;
  try {
    store = await openStore();
    device = await store.getDevice();
  } catch (e) {
    root.replaceChildren(el('p', 'sh-error', e.message));
    return;
  }

  const session = { store, relayUrl, relay: null, unsaved: null };
  let shelf = null;

  function register(back) {
    shelf?.destroy();
    shelf = null;
    showRegister({
      root,
      session,
      onBack: back,
      onDone: async (made) => {
        device = made;
        await askToKeep(store);
        await show();
      },
    });
  }

  async function show() {
    shelf?.destroy();
    shelf = createShelf({
      root,
      store,
      device,
      relayUrl,
      sync: createSync({ relay: relayUrl ? new Relay({ url: relayUrl, key: device.key }) : null, store, deviceId: device.deviceId }),
      openReader,
      onReregister: () => register(show),
      onUnregistered: () => {
        device = null;
        register();
      },
    });
    await shelf.ready;
  }

  if (!device) {
    register();
    return;
  }
  // 前のアプリで登録した端末は、まだ頼んでいないかもしれない
  if ((await store.getSetting('persist').catch(() => null)) === null) askToKeep(store);
  await show();
}
