// ホーム画面とネットなしの土台。使うのは入口（app.js）と本棚。
//   isStandalone()  ホーム画面のアイコンから開いているか
//   deviceKind()    'ipad' | 'iphone' | 'android' | 'pc'
//   startOffline()  sw.js を登録し、全部そろうまで待つ → { ready, files, reason }
//   watchUpdates(onReady)   新しい版がそろったら（開き直すと使える状態になったら）onReady() を呼ぶ
//   applyUpdate()           そろっている新しい版に入れ替える → 入れ替わったら true（呼んだ側で読み込み直す）
//   isOnline()      いま通信があるか（true / false）

const APP = new URL('../', import.meta.url);

export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

export const deviceKind = () => {
  const ua = navigator.userAgent;
  const fingers = navigator.maxTouchPoints ?? 0;
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && fingers > 1)) return 'ipad'; // iPad は Mac を名乗る
  if (/iPhone|iPod/.test(ua)) return 'iphone';
  // 大きい画面の Android は、PC版サイトとして Linux を名乗ることがある
  if (/Android/.test(ua) || (/Linux/.test(ua) && fingers > 1)) return 'android';
  return 'pc';
};

const failed = (reason) => ({ ready: false, files: 0, reason });

// 保存の仕組みに「そろっている？」と聞く
function ask(worker) {
  return new Promise((done) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event) => done(event.data);
    worker.postMessage({ type: 'offline-status' }, [channel.port2]);
  });
}

// 使える状態（activated）か、失敗（redundant）になるまで待つ
function settled(worker) {
  return new Promise((done) => {
    const look = () => {
      if (worker.state === 'activated' || worker.state === 'redundant') done(worker.state);
    };
    worker.addEventListener('statechange', look);
    look();
  });
}

export async function startOffline() {
  let timer;
  const tooLong = new Promise((done) => {
    timer = setTimeout(done, 60000, failed('保存の仕組みから返事がありません。通信できる所で、ページを閉じてから開き直してください。'));
  });
  try {
    return await Promise.race([prepare(), tooLong]);
  } finally {
    clearTimeout(timer);
  }
}

async function prepare() {
  const sw = navigator.serviceWorker;
  if (!sw) return failed('このブラウザは、ネットなしで開く仕組みに対応していません。ブラウザを新しくしてください。');
  let reason = '';
  const couldNot = async () => {
    await new Promise((done) => setTimeout(done, 200)); // 理由の知らせが届くのを待つ
    return failed(reason || '保存できませんでした。通信できる所で、もう一度開いてください。');
  };
  const listen = (event) => {
    if (event.data?.type === 'offline-failed') reason = event.data.reason;
  };
  sw.addEventListener('message', listen);
  sw.startMessages();
  try {
    let registration = await sw.getRegistration(APP);
    // 準備が済んでいれば登録し直さない（通信が無いときや遅いときに待たないように）
    if (registration?.scope !== APP.href || !registration.active) {
      registration = await sw.register(new URL('sw.js', APP), { scope: APP.pathname, updateViaCache: 'none' });
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      if (!worker || (await settled(worker)) === 'redundant') return couldNot();
    } else {
      // 新しい版が無いかは裏で確かめる（待たない。そろったら watchUpdates が知らせる）
      registration.update().catch(() => {});
    }
    return await ask(registration.active ?? (await sw.ready).active);
  } catch {
    return failed('保存の仕組みを始められませんでした。通信できるか、内緒の（プライベート）画面でないかを確かめてください。');
  } finally {
    sw.removeEventListener('message', listen);
  }
}

export async function watchUpdates(onReady) {
  const sw = navigator.serviceWorker;
  if (!sw) return;
  const registration = await sw.getRegistration(APP);
  if (!registration) return;
  const watch = (worker) => {
    if (!worker) return;
    const look = () => {
      // 最初の1回（前の版が無い）は、知らせない
      if (worker.state === 'installed' && sw.controller) onReady();
    };
    worker.addEventListener('statechange', look);
    look();
  };
  registration.addEventListener('updatefound', () => watch(registration.installing));
  watch(registration.installing);
  watch(registration.waiting);
  // ホーム画面のアプリは、閉じずに戻ってくることが多いので、そのたびに確かめる
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') registration.update().catch(() => {});
  });
}

export async function applyUpdate() {
  const sw = navigator.serviceWorker;
  const worker = (await sw?.getRegistration(APP))?.waiting;
  if (!worker) return false;
  let timer;
  const changed = new Promise((done) => {
    sw.addEventListener('controllerchange', () => done(true), { once: true });
    timer = setTimeout(done, 5000, false);
  });
  worker.postMessage({ type: 'activate' });
  const ok = await changed;
  clearTimeout(timer);
  return ok;
}

export async function isOnline() {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), 5000);
  try {
    // HEAD は sw.js が関わらないので、本当に届いたかが分かる
    await fetch(new URL('config.json', APP), { method: 'HEAD', cache: 'no-store', signal: stop.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
