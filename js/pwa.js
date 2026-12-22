// ホーム画面とネットなしの土台。使うのは入口（index.html）と試作ページ。
//   isStandalone()  ホーム画面のアイコンから開いているか
//   deviceKind()    'ipad' | 'iphone' | 'android' | 'pc'
//   startOffline()  sw.js を登録し、全部そろうまで待つ → { ready, files, reason }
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

// 新しい版が無いかを確かめ、あれば入れ替わるまで待つ → 失敗したら false
async function bringUpToDate(registration) {
  let incoming = null;
  const found = () => { incoming = registration.installing; };
  registration.addEventListener('updatefound', found);
  if (navigator.onLine !== false) {
    let timer;
    // 通信が無ければすぐ失敗して次へ。返事が遅いときは5秒で見切る
    await Promise.race([registration.update().catch(() => {}), new Promise((done) => { timer = setTimeout(done, 5000); })]);
    clearTimeout(timer);
  }
  registration.removeEventListener('updatefound', found);
  incoming ??= registration.installing ?? registration.waiting;
  return !incoming || (await settled(incoming)) === 'activated';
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
      // 端末に「保存を勝手に消さないで」と頼むのは、登録のとき（次の作業）に入れる
    } else if (!(await bringUpToDate(registration)) || reason) {
      return couldNot();
    }
    return await ask(registration.active ?? (await sw.ready).active);
  } catch {
    return failed('保存の仕組みを始められませんでした。通信できるか、内緒の（プライベート）画面でないかを確かめてください。');
  } finally {
    sw.removeEventListener('message', listen);
  }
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
