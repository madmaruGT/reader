// 入口（index.html）から最初に動く部分。本棚（main.js）・読む画面（reader.js）・通信なしの準備（pwa.js）をつなぐ。
//
// ここでは、ほかの部品を最初に読み込まない（import を上に書かない）。
// 試作ページのころの仕組みが残っている端末では、新しい部品と前の部品が混ざって届くことがあるので、
// 新しい仕組みに入れ替わってから読み込む。
const APP = new URL('../', import.meta.url);
const boot = document.querySelector('#boot');
const message = document.querySelector('#boot-message');
const bar = document.querySelector('#update-bar');

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function stop(text) {
  if (message) message.textContent = text;
}

// 試作ページのころの保存が残っているか（新しい仕組みに入れ替わると消える）
async function trialLeft() {
  if (!globalThis.caches) return false;
  const prefix = `epub-reader-app:${APP.pathname}:`;
  for (const name of await caches.keys()) {
    if (name.startsWith(prefix) && await (await caches.open(name)).match(new URL('proto/index.html', APP).href, { ignoreVary: true })) return true;
  }
  return false;
}

// 新しい仕組みに入れ替わるまで待つ → 入れ替わったら true
async function replaceTrial() {
  const sw = navigator.serviceWorker;
  const registration = await sw.register(new URL('sw.js', APP), { scope: APP.pathname, updateViaCache: 'none' });
  await registration.update().catch(() => {});
  let idle = 0;
  for (const end = Date.now() + 90000; Date.now() < end; await wait(300)) {
    if (!(await trialLeft())) return true;
    registration.waiting?.postMessage({ type: 'activate' });
    const busy = registration.installing || registration.waiting || registration.active?.state === 'activating';
    idle = busy ? 0 : idle + 1;
    if (idle >= 10) break; // そろえるのに失敗した
  }
  return false;
}

// アプリを閉じている間などに、新しい版がそろっていた場合は、画面を出す前に入れ替える
async function takeWaiting() {
  const registration = await navigator.serviceWorker.getRegistration(APP);
  if (!registration?.waiting || !navigator.serviceWorker.controller) return false;
  const { applyUpdate } = await import('./pwa.js');
  return applyUpdate();
}

async function main() {
  const sw = navigator.serviceWorker;
  if (sw?.controller) {
    if (await trialLeft()) {
      stop('アプリを新しくしています…');
      if (await replaceTrial()) location.reload();
      else stop('新しくする途中で止まりました。通信できる所で、少し待ってから「開き直す」を押してください。保存した本と登録は、そのままです。');
      return;
    }
    if (await takeWaiting()) {
      location.reload();
      return;
    }
  }

  const [{ start }, { openReader }, pwa] = await Promise.all([import('./main.js'), import('./reader.js'), import('./pwa.js')]);
  const config = await fetch(new URL('config.json', APP)).then((r) => r.json()).catch(() => ({}));

  // 下の帯の知らせ（新しい版・通信なしの準備の失敗）。本を読んでいる間は出さない
  let reading = false;
  let updated = false;
  let unready = false;
  const paint = () => {
    line.textContent = updated ? 'アプリが新しくなりました' : '通信なしで読む準備ができませんでした。通信できる所で開き直してください。';
    bar.hidden = !(updated || unready) || reading;
  };
  const line = document.createElement('span');
  const again = document.createElement('button');
  again.type = 'button';
  again.textContent = '開き直す';
  again.addEventListener('click', async () => {
    again.disabled = true;
    await pwa.applyUpdate();
    location.reload();
  });
  bar.append(line, again);

  const read = async (options) => {
    reading = true;
    paint();
    const closed = () => {
      reading = false;
      paint();
      options.onClose?.();
    };
    try {
      return await openReader({ ...options, onClose: closed });
    } catch (e) {
      reading = false;
      paint();
      throw e;
    }
  };

  // 準備が済んでいる端末は、通信が無くても ready になる（知らせは出ない）
  pwa.startOffline().then(({ ready }) => {
    unready = !ready;
    paint();
    return pwa.watchUpdates(() => {
      updated = true;
      paint();
    });
  });
  boot.remove();
  await start({ root: document.querySelector('#app'), config, openReader: read });
}

main().catch((e) => {
  console.warn(e);
  if (!boot.isConnected) document.body.prepend(boot);
  stop('アプリを読み込めませんでした。通信できる所で、「開き直す」を押してください。');
});
