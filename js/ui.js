// 画面を作る小さな部品。文字は textContent で入れる。
//   el(tag, className?, text?) → 要素
//   button(text, onClick?, className = 'btn') → 押すボタン

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function button(text, onClick, className = 'btn') {
  const node = el('button', className, text);
  node.type = 'button';
  if (onClick) node.addEventListener('click', onClick);
  return node;
}

// ------------------------------------------------------------------ 読む画面の部品（見た目は css/reader.css）
//   gauge() → { root, set(at), ticks(list) }：本全体の目盛り。at と list は 0〜1
//   panel(ctx, title, className?) → { root, head, body }：全画面の小画面。右上の「閉じる」は ctx.close()
//   hideCutLines(layer, panes, overlays)：上に重ねたもの（帯・小窓）の縁で半分になる行を、白い板で隠す。
//     panes は pager.panes()（段ごとの { content, rect }）。2段のときは、板は重なる段の幅だけ

export function gauge() {
  const root = el('div', 'rd-gauge rd-knobbed');
  const done = el('i', 'rd-done');
  const marks = el('span');
  const here = el('i', 'rd-knob');
  root.append(el('i', 'rd-base'), done, marks, here);
  return {
    root,
    set(at) {
      done.style.width = `${at * 100}%`;
      here.style.left = `${at * 100}%`;
    },
    ticks(list) {
      marks.replaceChildren(...list.map((t) => {
        const tick = el('i', 'rd-tick');
        tick.style.left = `${t * 100}%`;
        return tick;
      }));
    },
  };
}

// 読む画面の上の余白の判断（数字は CSS の画素）。窓の高さが、画面の高さより帯1本分ほど低ければ、アプリは
// 時刻の帯の下から始まっている（iPad のホーム画面のアプリは、そのときも上の安全な余白が0でないことがある）。
// 画面の高さは向きに合わせて選ぶ（iOS の screen.width/height は、向きで入れ替わらない）。
// 分割表示や小さな窓、値が分からないときは false（安全な余白を使い、時刻に重ねない側）
const BAR_MIN = 16;
const BAR_MAX = 100; // これより低い窓は「小さな窓」
export function belowStatusBar({ screenWidth, screenHeight, innerWidth, innerHeight }) {
  const short = Math.min(screenWidth, screenHeight);
  const long = Math.max(screenWidth, screenHeight);
  let full;
  if (Math.abs(innerWidth - short) <= 1) full = long;
  else if (Math.abs(innerWidth - long) <= 1) full = short;
  else return false;
  const gap = full - innerHeight;
  return gap >= BAR_MIN && gap <= BAR_MAX;
}

export function panel(ctx, title, className = '') {
  const root = el('section', `rd-panel ${className}`.trim());
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', title);
  const head = el('div', 'rd-head');
  const close = button('閉じる', () => ctx.close(), 'rd-btn');
  close.dataset.act = 'close';
  head.append(el('h2', '', title), close);
  const body = el('div', 'rd-body');
  root.append(head, body);
  return { root, head, body };
}

// 本文の「行」（ルビは元の字と1つ。数式・画像・表の1行も1つ）のうち、from〜to にかかりうるもの
function screenLines(content, visible, edges) {
  const range = document.createRange();
  const rects = [];
  const visit = (node) => {
    if (node.nodeType === 3) {
      range.selectNodeContents(node);
      rects.push(...range.getClientRects());
    } else if (node.nodeType === 1) {
      // ルビの読み（rt）は元の字の箱の外にあるので、合わせた高さを1つの行にする（読みだけが板の外に残らないように）
      if (node.localName === 'ruby') {
        const all = [node, ...node.querySelectorAll('rt')].map((e) => e.getBoundingClientRect()).filter((r) => r.height);
        if (all.length) rects.push(new DOMRect(all[0].left, Math.min(...all.map((r) => r.top)), all[0].width, Math.max(...all.map((r) => r.bottom)) - Math.min(...all.map((r) => r.top))));
      } else if (['math', 'img', 'svg', 'tr', 'hr', 'button'].includes(node.localName)) rects.push(node.getBoundingClientRect());
      else for (const c of node.childNodes) visit(c);
    }
  };
  for (const block of content.children) {
    const r = block.getBoundingClientRect();
    if (edges.some((y) => r.top - 24 < y && r.bottom + 24 > y)) visit(block);
  }
  const lines = [];
  // 背の高いもの（図や大きな式）は「行」ではないので、隠さない（丸ごと消えてしまう）
  const tall = 6 * parseFloat(getComputedStyle(content).fontSize);
  const seen = rects.filter((r) => r.height > 0.3 && r.height <= tall && r.width > 0.3 && r.bottom > visible.top + 1 && r.top < visible.bottom - 1)
    .sort((a, b) => a.top - b.top || a.bottom - b.bottom);
  for (const r of seen) {
    const u = lines[lines.length - 1];
    if (u && Math.min(u.bottom, r.bottom) - r.top >= 0.5 * Math.min(u.bottom - u.top, r.height)) u.bottom = Math.max(u.bottom, r.bottom);
    else lines.push({ top: r.top, bottom: r.bottom });
  }
  return lines;
}

// overlays の要素に data-mask="8" とあれば、まわりにその分の白い余白も付ける
const SPILL = 24; // 2段のとき、板を段の左右に広げる幅（段の間の半分）

export function hideCutLines(layer, panes, overlays) {
  layer.replaceChildren();
  if (!overlays.length) return;
  const boxes = overlays.map((over) => {
    const r = over.getBoundingClientRect();
    const pad = Number(over.dataset.mask) || 0;
    return { from: r.top - pad, to: r.bottom + pad, left: r.left, right: r.right };
  });
  const two = panes.length > 1;
  for (const { content, rect } of panes) {
    // 2段のときは、その段に重なるものだけ（小窓は片方の段に出るので、反対の段の字は消さない）
    const spans = two ? boxes.filter((b) => b.right > rect.left && b.left < rect.right) : boxes;
    if (spans.length) coverPane(layer, content, rect, spans, two);
  }
}

function coverPane(layer, content, visible, spans, two) {
  const lines = screenLines(content, visible, spans.flatMap((s) => [s.from, s.to]));
  const origin = layer.getBoundingClientRect();
  for (const { from, to } of spans) {
    const hit = lines.filter((u) => u.bottom > from && u.top < to);
    // 書体によっては字の先が行の箱から少し出るので、2px 余分に隠す
    let top = Math.min(from, ...hit.map((u) => u.top - 2));
    let bottom = Math.max(to, ...hit.map((u) => u.bottom + 2));
    // 隠さない隣の行に少し重なるときは、間の真ん中で止める
    for (const u of lines.filter((x) => !hit.includes(x))) {
      if (u.bottom <= from && u.bottom > top) top = (u.bottom + top) / 2;
      if (u.top >= to && u.top < bottom) bottom = (u.top + bottom) / 2;
    }
    const mask = el('div', 'rd-mask');
    mask.style.top = `${top - origin.top}px`;
    mask.style.height = `${bottom - top}px`;
    if (two) {
      mask.style.left = `${visible.left - SPILL - origin.left}px`;
      mask.style.right = 'auto';
      mask.style.width = `${visible.width + 2 * SPILL}px`;
    }
    layer.append(mask);
  }
}

// ------------------------------------------------------------------ 一覧を1画面分ずつ送る ▲▼（見た目は css/toc.css の .rd-scroll）
//   scrollButtons(body) → { root, step(direction), update() }
//     body：縦に動く入れ物。root（▲▼の2つ）は body の下に置く。direction は 1＝下へ・-1＝上へ。
//     動きなしで、ちょうど1画面分を送る。上の端は行の切れ目に合わせ、下で半分になる行は隠す（次の画面に丸ごと出る）。
//     中身を入れ替えたあと・出したとき・大きさが変わったときは update() を呼ぶ。
export function scrollButtons(body) {
  const root = el('div', 'rd-scroll');
  const up = button('▲', () => step(-1), 'rd-btn');
  const down = button('▼', () => step(1), 'rd-btn');
  up.dataset.act = 'up';
  down.dataset.act = 'down';
  up.setAttribute('aria-label', '前を見る');
  down.setAttribute('aria-label', '続きを見る');
  root.append(up, down);

  // 中身の行（上の端からの位置。body の中身の座標）
  function rows() {
    const base = body.getBoundingClientRect().top + body.clientTop - body.scrollTop;
    const range = document.createRange();
    const rects = [];
    const visit = (node) => {
      if (node.nodeType === 3) {
        range.selectNodeContents(node);
        rects.push(...range.getClientRects());
      } else if (node.nodeType === 1) {
        // ボタン・表の1行・画像・数式は、丸ごとで1行
        if (node.matches('button, tr, img, svg, math, ruby, hr')) rects.push(node.getBoundingClientRect());
        else for (const c of node.childNodes) visit(c);
      }
    };
    visit(body);
    const out = [];
    for (const r of rects.filter((x) => x.height > 0.3 && x.width > 0.3).sort((a, b) => a.top - b.top)) {
      const top = r.top - base;
      const bottom = r.bottom - base;
      const u = out[out.length - 1];
      if (u && Math.min(u.bottom, bottom) - top >= 0.5 * Math.min(u.bottom - u.top, bottom - top)) u.bottom = Math.max(u.bottom, bottom);
      else out.push({ top, bottom });
    }
    return out;
  }

  const max = () => Math.max(0, body.scrollHeight - body.clientHeight);
  const SLACK = 0.5; // ここまでの端数は、見えているとみなす（これより大きいと、字の下の先が欠ける）

  // 中の見える高さ（端数まで。clientHeight は整数に丸めてあるので使わない）
  function view() {
    const style = getComputedStyle(body);
    return body.getBoundingClientRect().height - parseFloat(style.borderTopWidth) - parseFloat(style.borderBottomWidth);
  }

  // 下の端で半分になる行は、切り取って見せない（画面より背の高いものは、そのまま）
  function clip() {
    body.style.clipPath = '';
    const list = rows();
    const at = body.scrollTop;
    const height = view();
    const end = at + height;
    const i = list.findIndex((u) => u.top > at + 1 && u.top < end - SLACK && u.bottom > end + SLACK && u.bottom - u.top < height);
    if (i < 0) return;
    // 切るのは次の行の上の端。ただし、前の行（下の罫線まで）は削らない
    const line = Math.max(list[i].top, list[i - 1]?.bottom ?? 0);
    const box = body.getBoundingClientRect().height;
    body.style.clipPath = `inset(0 0 ${Math.max(0, box - body.clientTop - (line - at))}px 0)`;
  }

  function update() {
    const list = rows();
    const end = list.length ? list[list.length - 1].bottom : 0;
    const at = body.scrollTop;
    const height = view();
    root.hidden = at < 1 && end <= height + SLACK; // 全部見えているときは出さない
    up.disabled = at < 1;
    down.disabled = end <= at + height + SLACK;
    clip();
  }

  // いちばん下まで行けるように、足りない分の余白を中に作る
  let spacer = null;
  function reach(top) {
    const short = top - max();
    if (short <= 0) return;
    if (!spacer || spacer.parentNode !== body) {
      spacer = el('div', 'rd-spacer');
      spacer.style.height = '0px';
      body.append(spacer);
    }
    spacer.style.height = `${parseFloat(spacer.style.height) + Math.ceil(short) + 1}px`; // 1 は、丸めで届かない分
  }

  function step(direction) {
    const list = rows();
    if (!list.length) return;
    const at = body.scrollTop;
    const height = view();
    const last = list[list.length - 1].bottom;
    let top;
    if (direction > 0) {
      if (last <= at + height + SLACK) return;
      // 下の端にかかる行（まだ全部は見えていない最初の行）から、次の画面を始める
      const next = list.find((u) => u.bottom > at + height + SLACK);
      top = next.top > at + 1 && next.bottom - next.top < height ? next.top : at + height;
    } else {
      if (at < 1) return;
      // いまの先頭の行より前が、ちょうど1画面に入る所まで
      const first = list.find((u) => u.top >= at - 1);
      const edge = first ? first.top : at;
      const from = list.find((u) => u.top >= edge - height - 0.5 && u.top < at - 1);
      top = from && from !== list[0] ? from.top : from ? 0 : Math.max(0, at - height);
    }
    reach(top);
    body.scrollTop = Math.floor(top);
    update();
  }

  body.addEventListener('scroll', () => update(), { passive: true });
  return { root, step, update };
}
