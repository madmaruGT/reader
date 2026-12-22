// 端末の中で、ページ送りを自分で調べる部品。tests/browser/pager_check.py も measure() と walk() を使う。
// 行・数式・画像・表の行の位置は、ここで画面の上の実物を測る。ページ送りの内部の値は使わない。
// ページ送りから使うのは visibleRect() と next/prev/toStart/toEnd だけ。
import { openEpub } from '../js/epub.js';
import { PAGERS, buildContent, createStage, fontName, nextFrame, readPrefs } from './reader_view.js';

// ------------------------------------------------------------------ 画面の中で測る
export function measure(content) {
  const c = content.getBoundingClientRect(), F = [];
  const rel = (r) => ({ l: r.left - c.left, t: r.top - c.top, r: r.right - c.left, b: r.bottom - c.top });
  // 横に動く箱の中のものは、その箱を覚える（同じ要素を何度も調べないように控える）
  const known = new Map();
  const scroller = (el) => {
    if (!el || el === content) return null;
    if (!known.has(el)) {
      const moves = /(auto|scroll)/.test(getComputedStyle(el).overflowX) && el.scrollWidth > el.clientWidth + 1;
      known.set(el, moves ? rel(el.getBoundingClientRect()) : scroller(el.parentElement));
    }
    return known.get(el);
  };
  const add = (kind, rect, el) => {
    if (rect.width < 0.3 || rect.height < 0.3) return;
    F.push({ kind, ...rel(rect), clip: scroller(el), el });
  };
  const range = document.createRange();
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  for (let n; (n = walker.nextNode());) {
    const p = n.parentElement;
    if (!n.textContent.trim() || p.closest('math, svg, tr')) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) add('text', r, p);
  }
  for (const el of content.querySelectorAll('math, img, svg')) {
    if (el.closest('tr') || el.parentElement.closest('svg')) continue;
    add(el.localName, el.getBoundingClientRect(), el);
  }
  for (const table of content.querySelectorAll('table')) {
    const rows = [...table.querySelectorAll('tr')].filter((tr) => tr.closest('table') === table);
    let start = 0, reach = 0;
    rows.forEach((tr, i) => {
      for (const cell of tr.children) reach = Math.max(reach, i + (cell.rowSpan || 1) - 1);
      reach = Math.max(reach, i);
      if (i < reach && i < rows.length - 1) return;
      const rects = rows.slice(start, i + 1).flatMap((row) => [...row.children].map((x) => x.getBoundingClientRect()));
      const u = {
        left: Math.min(...rects.map((r) => r.left)), right: Math.max(...rects.map((r) => r.right)),
        top: Math.min(...rects.map((r) => r.top)), bottom: Math.max(...rects.map((r) => r.bottom)),
      };
      add('row', { ...u, width: u.right - u.left, height: u.bottom - u.top }, tr);
      start = i + 1;
    });
  }
  return F;
}

// 行の箱が高い書体では、となりの行の箱の端が数画素だけ画面に入ることがある
const SLIGHT = 3;

// 章の端から端まで1ページずつ送り、measure() で測ったものが全部ちょうど1回見えるかを数える。dir は 'fwd' か 'back'。
// view は本を映している箱。調べている間は、その上に何も重ねないこと（画面の点を調べるため）。
// pause() を渡すと、ページの合間に呼ぶ（画面を固まらせないため・中止するため）。
export async function walk({ pager: P, content, view }, F, dir, { pause } = {}) {
  const height = view.clientHeight;
  const state = F.map(() => ({ pages: [], cut: 0, shown: 0, seen: [] }));
  const lastPage = new Set();
  let pages = 0, stuck = 0, dishonest = 0, prevPos = null;
  dir === 'fwd' ? P.toStart() : P.toEnd();
  for (;;) {
    const v = P.visibleRect(), c = content.getBoundingClientRect();
    const pos = c.top + c.left;
    if (prevPos !== null && (dir === 'fwd' ? pos >= prevPos - 0.5 : pos <= prevPos + 0.5)) { stuck++; break; }
    prevPos = pos;
    const here = [];
    F.forEach((f, i) => {
      let l = c.left + f.l, r = c.left + f.r;
      const t = c.top + f.t, b = c.top + f.b;
      if (f.clip) {
        const a = c.left + f.clip.l, z = c.left + f.clip.r;
        [l, r] = Math.min(r, z) > Math.max(l, a) ? [Math.max(l, a), Math.min(r, z)] : [a, z];
      }
      if (r <= v.left + 1 || l >= v.right - 1) return;
      const full = t >= v.top - 1 && b <= v.bottom + 1 && l >= v.left - 1 && r <= v.right + 1;
      const touches = b > v.top + 1 && t < v.bottom - 1;
      if (f.b - f.t > height - 1) {
        if (touches) state[i].seen.push([Math.max(t, v.top) - t, Math.min(b, v.bottom) - t]);
        return;
      }
      if (full) { state[i].pages.push(pages); here.push(i); }
      else if (touches) {
        state[i].cut++;
        state[i].shown = Math.max(state[i].shown, Math.min(b, v.bottom) - Math.max(t, v.top));
      }
      // visibleRect が本当のことを言っているか：隠した所に本の中身が見えていないか、見える所は見えるか
      const x = (l + r) / 2, y = (t + b) / 2;
      if (y > v.bottom + 1.5 && y < view.getBoundingClientRect().bottom - 1 && x > 0 && x < innerWidth) {
        if (content.contains(document.elementFromPoint(x, y))) dishonest++;
      } else if (full && i % 7 === 0 && !content.contains(document.elementFromPoint(x, y))) dishonest++;
    });
    pages++;
    if (pages > 8000) { stuck++; break; }
    if (pause) await pause(pages);
    const moved = dir === 'fwd' ? P.next() : P.prev();
    if (!moved) { here.forEach((i) => lastPage.add(i)); break; }
  }
  const res = { pages, stuck, dishonest, missing: 0, dup: 0, cut: 0, slight: 0, tall: 0, tallGaps: 0, rubySplit: 0, kinds: {} };
  const bad = (name, f) => { res[name]++; res.kinds[name + ':' + f.kind] = (res.kinds[name + ':' + f.kind] || 0) + 1; };
  F.forEach((f, i) => {
    const s = state[i], h = f.b - f.t;
    if (h > height - 1) {
      res.tall++;
      let reach = 0;
      for (const [a, b] of s.seen.sort((x, y) => x[0] - y[0])) if (a <= reach + 1) reach = Math.max(reach, b);
      if (reach < h - 1.5) bad('tallGaps', f);
      return;
    }
    if (s.pages.length === 0) bad('missing', f);
    else if (s.pages.length > 1 && !(dir === 'back' && lastPage.has(i))) bad('dup', f);
    if (s.cut) {
      bad('cut', f);
      // cut のうち、ほかのページで全部見えていて、はみ出して見えるのが3画素以内のもの（字の枠の端が重なるだけ）
      if (s.pages.length && s.shown <= SLIGHT) res.slight++;
    }
  });
  // ルビの読みと元の字は同じページ
  const rubies = new Map();
  F.forEach((f, i) => {
    if (f.kind !== 'text') return;
    for (let r = f.el.closest('ruby'); r && content.contains(r); r = r.parentElement.closest('ruby')) {
      if (!rubies.has(r)) rubies.set(r, []);
      rubies.get(r).push(i);
    }
  });
  for (const mine of rubies.values()) {
    const rt = mine.filter((i) => F[i].el.closest('rt')), base = mine.filter((i) => !F[i].el.closest('rt'));
    const basePages = new Set(base.flatMap((i) => state[i].pages));
    if (rt.some((i) => state[i].pages.length && !state[i].pages.some((p) => basePages.has(p)))) res.rubySplit++;
  }
  return res;
}

// 大きさが0で見えない数式の数（隠してある注の中のものは数えない）
export function zeroMath(content) {
  return [...content.querySelectorAll('math')].filter((m) => {
    if (m.closest('[data-note], section.footnotes')) return false;
    const r = m.getBoundingClientRect();
    return r.width < 1 || r.height < 1;
  }).length;
}

// ------------------------------------------------------------------ 本を通して調べる
const NAMES = [['missing', '欠け'], ['tallGaps', '高いものの欠け'], ['cut', '切れ'], ['dup', '二重'], ['stuck', '止まり'],
  ['rubySplit', 'ルビの分かれ'], ['zeroMath', '大きさ0の数式'], ['dishonest', '見え方の食い違い']];
const SIZES = [18, 26];
const ms = (v) => (v < 1000 ? `${Math.round(v)}ミリ秒` : `${(v / 1000).toFixed(1)}秒`);
const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];

class Stopped extends Error {}

// bytes の本を調べる。all なら全部の章、そうでなければいちばん大きい章。
// 結果は { lines, stopped, problemsB }。本の文章は結果に入れない（数だけ）。
export async function runSelfCheck(bytes, { label, all, onStart }) {
  const prefs = readPrefs();
  let aborted = false;
  let away = false; // 途中で画面が消えた・別のアプリに移った
  let awayEver = false;
  const leave = () => { away = awayEver = true; };
  const onVisibility = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onVisibility);
  addEventListener('blur', leave);

  const stage = createStage({ kind: 'check' });
  const status = document.createElement('p');
  status.className = 'rv-status';
  status.setAttribute('role', 'status');
  const stop = document.createElement('button');
  stop.type = 'button';
  stop.textContent = '中止';
  stop.className = 'rv-stop';
  stop.addEventListener('click', () => { aborted = true; status.textContent = '中止しています…'; });
  stage.bar.append(status, stop);
  stage.footer.textContent = '調べている間は、画面に触れず、このままお待ちください。';
  onStart?.();

  let wake = null;
  try {
    wake = await navigator.wakeLock?.request('screen');
  } catch { /* 画面を消さない機能が無くても続ける */ }

  const say = (text) => { if (!aborted) status.textContent = text; };
  const check = () => { if (aborted) throw new Stopped(); };
  let painted = performance.now();
  const breathe = async (force) => {
    if (force || performance.now() - painted > 100) {
      await new Promise((r) => setTimeout(r, 0));
      painted = performance.now();
    }
    check();
  };

  const lines = [];
  let problemsB = 0;
  let book = null;
  let pager = null;
  let content = null;
  const clear = () => {
    pager?.destroy();
    pager = null;
    stage.view.textContent = '';
  };
  // 章 i を出して、出るまでの時間を返す
  const show = async (i, mode, size) => {
    clear();
    stage.setFontSize(size);
    const t0 = performance.now();
    content = buildContent(stage.view, book, i, { ...prefs, size });
    pager = PAGERS[mode](stage.view, content);
    await pager.layout();
    await nextFrame();
    return performance.now() - t0;
  };
  try {
    say('本を開いています…');
    await breathe(true);
    const t0 = performance.now();
    book = await openEpub(bytes);
    const openMs = performance.now() - t0;
    const lengths = book.spine.map((s) => book.read(s.path).length);
    const largest = lengths.indexOf(Math.max(...lengths));
    const chapters = all ? book.spine.map((_, i) => i) : [largest];
    lines.push(`調べた本：${label}（${all ? `全部の章 ${book.spine.length}` : `いちばん大きい章だけ。${book.spine.length}章のうち${largest + 1}番目`}）`);
    lines.push(`書体：${fontName(prefs.font, book)}`);
    lines.push(`本を開く：${ms(openMs)}`);

    for (const mode of ['B', 'A']) {
      for (const size of SIZES) {
        const total = { fwd: 0, back: 0 };
        let area = '';
        for (const [n, i] of chapters.entries()) {
          for (let attempt = 0; ; attempt++) {
            say(`調べています：方式${mode}・文字${size}・章 ${n + 1}/${chapters.length}`);
            await breathe(true);
            await show(i, mode, size);
            check();
            const before = `${stage.view.clientWidth}×${stage.view.clientHeight}`;
            const F = measure(content);
            const count = { zeroMath: zeroMath(content) };
            let turned = 0;
            const pages = {};
            for (const dir of ['fwd', 'back']) {
              const res = await walk({ pager, content, view: stage.view }, F, dir, {
                pause: async (p) => {
                  if (p % 10 === 0) say(`調べています：方式${mode}・文字${size}・章 ${n + 1}/${chapters.length}・${dir === 'fwd' ? '送り' : '戻り'} ${p}ページ`);
                  turned++;
                  await breathe();
                },
              });
              pages[dir] = res.pages;
              for (const [key] of NAMES) if (key !== 'zeroMath') count[key] = (count[key] || 0) + res[key];
              count.cut -= res.slight;
              count.slight = (count.slight || 0) + res.slight;
            }
            const after = `${stage.view.clientWidth}×${stage.view.clientHeight}`;
            // 途中で画面の大きさや向きが変わると測った位置が使えないので、その章をやり直す
            if (before !== after && attempt < 2) continue;
            area = before === after ? after : `${after}（途中で画面の大きさが変わった）`;
            total.fwd += pages.fwd;
            total.back += pages.back;
            for (const key of [...NAMES.map(([k]) => k), 'slight']) total[key] = (total[key] || 0) + (count[key] || 0);
            break;
          }
        }
        const found = NAMES.filter(([key]) => total[key]).map(([key, name]) => `${name}${total[key]}`);
        if (mode === 'B') problemsB += NAMES.reduce((sum, [key]) => sum + (total[key] || 0), 0);
        lines.push(`方式${mode}・文字${size}：${found.length ? found.join('、') : '問題なし'}（ページ数 送り${total.fwd}・戻り${total.back}、本の広さ${area}）${total.slight ? `。参考：となりの行の端が${SLIGHT}画素以内だけ入り込む所 ${total.slight}` : ''}`);
      }
    }

    // 時間（文字18、いちばん大きい章）
    for (const mode of ['B', 'A']) {
      say(`時間を測っています：方式${mode}（画面はそのままにしてください）`);
      await breathe(true);
      away = document.visibilityState === 'hidden';
      const first = await show(largest, mode, 18);
      check();
      const times = [];
      for (const turn of ['next', 'prev']) {
        for (let k = 0; k < 20; k++) {
          await nextFrame();
          check();
          const a = performance.now();
          if (!pager[turn]()) break;
          await nextFrame();
          times.push(performance.now() - a);
        }
      }
      const note = away ? '　※途中で画面が消えたか別のアプリに移ったので、この時間は参考になりません' : '';
      lines.push(`方式${mode}の時間：大きい章を最初に出す ${ms(first)}、送り（${times.length}回）中央 ${times.length ? ms(median(times)) : '－'}・最大 ${times.length ? ms(Math.max(...times)) : '－'}${note}`);
    }
    if (awayEver) lines.push('途中で、画面が消えたか別のアプリに移りました。');
    return { lines, stopped: false, problemsB };
  } catch (e) {
    if (!(e instanceof Stopped)) throw e;
    lines.push('途中で中止しました（ここまでの結果です）。');
    return { lines, stopped: true, problemsB };
  } finally {
    clear();
    book?.close();
    stage.close();
    document.removeEventListener('visibilitychange', onVisibility);
    removeEventListener('blur', leave);
    wake?.release().catch(() => {});
  }
}
