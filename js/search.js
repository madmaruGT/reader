// 本の中を探す（画面は find.js）。
//   searchBook(flow, query, { signal, onHits, onProgress }) → Promise<{ total, stopped, short, failed }>
//     本の順に、見つかった分を少しずつ onHits([hit]) で返す。200件より先があれば、そこで止めて stopped = true。
//     short：英数字1文字なので探さなかった。failed：読めなくて探せなかった所がある。
//     onProgress({ s, k, count })：いま調べている所。Promise を返すと、終わるまで次へ進まない（休ませるのに使う）。
//   hit = { ref, char, length, before, match, after, label, inRuby, reading }
//     char・length：画面に写したかたまりの文字の数え方（pager.js と同じ）。reading はルビで見つかったときの読み。
//   tooShort(query) → 英数字1文字か／normalize(text) → 比べるための文字（全角半角・大文字小文字・空白をそろえる）
//   textSpans(el) → 画面の字の一覧 [{ node, from }]（from はかたまりの先頭からの位置。本文でない字は入れない）
// 数式の中と、原文（注）は探さない。かたまりや表のますをまたぐ一致は数えない。

const LIMIT = 200;
const SLICE = 40; // 続けて働く時間の目安（ms）
const AROUND = 20; // 前後に出す字の数
const IGNORED = /[\s\u00ad\u200b-\u200d\u2060\ufeff]+/g;
const CLUSTER = /\P{M}[\p{M}\uff9e\uff9f]*|\p{M}+/gu; // 濁点などは前の字とまとめて直す
const APART = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'td', 'th', 'tr', 'dt', 'dd', 'div', 'section', 'table', 'thead', 'tbody',
  'tfoot', 'figure', 'figcaption', 'caption', 'ul', 'ol', 'dl', 'pre', 'blockquote', 'aside', 'nav', 'hr']);
const WALL = '\u0000'; // ここをまたぐ一致は無い
const FORMULA = '〔式〕';

export const normalize = (text) => String(text).normalize('NFKC').toLowerCase().replace(IGNORED, '');
export const tooShort = (query) => /^[\p{Script=Latin}\p{Nd}]$/u.test(normalize(query));

const isNoteMark = (el) => el.localName === 'a' && el.matches('.footnote-ref, .orig-ref, [data-link="orig"]');
const skipped = (el) => el.localName === 'rt' || el.localName === 'rp' || el.hasAttribute('hidden') || isNoteMark(el);

// 本文の字を、前から順にたどる。text(node, from)、apart()、formula()、ruby(el, 中をたどる)
function walk(el, { text, apart, formula, ruby }) {
  let at = 0;
  const visit = (node, quiet) => {
    if (node.nodeType === 3) {
      if (!quiet) text?.(node, at);
      at += node.length;
      return;
    }
    if (node.nodeType !== 1) return;
    const name = node.localName;
    const math = name === 'math';
    const mute = quiet || math || skipped(node);
    if (math && !quiet) formula?.();
    const wall = !mute && APART.has(name);
    if (wall) apart?.();
    const inside = () => {
      for (const child of node.childNodes) visit(child, mute);
    };
    if (name === 'ruby' && !mute && ruby) ruby(node, inside, () => at);
    else inside();
    if (wall) apart?.();
  };
  visit(el, false);
}

export function textSpans(el) {
  const spans = [];
  walk(el, { text: (node, from) => spans.push({ node, from }) });
  return spans;
}

// かたまりを、探すための字（norm）と、画面に出す字（shown）にする。map は norm の1字ごとの位置
function read(el) {
  let norm = '';
  let shown = '';
  const map = []; // { from, to（かたまりの中の位置）, a, b（shown の中の位置） }
  const rubies = [];
  const push = (char, entry) => {
    norm += char;
    map.push(entry);
  };
  const wall = (mark) => {
    push(WALL, null);
    shown += mark;
  };
  walk(el, {
    text(node, at) {
      for (const m of node.data.matchAll(CLUSTER)) {
        const a = shown.length;
        shown += m[0];
        const entry = { from: at + m.index, to: at + m.index + m[0].length, a, b: shown.length };
        for (const char of normalize(m[0])) {
          for (let i = 0; i < char.length; i++) push(char[i], entry);
        }
      }
    },
    apart: () => wall(' '),
    formula: () => wall(shown.endsWith(FORMULA) ? '' : FORMULA),
    ruby(node, inside, position) {
      const first = map.length;
      inside();
      const reading = [...node.querySelectorAll('rt')].map((e) => e.textContent).join('').trim();
      const base = map.slice(first).filter(Boolean);
      if (reading && base.length) {
        const last = base[base.length - 1];
        rubies.push({ from: base[0].from, to: last.to, a: base[0].a, b: last.b, reading, end: position() });
      }
    },
  });
  return { norm, shown, map, rubies };
}

const tail = (text) => Array.from(text.slice(-AROUND * 2)).slice(-AROUND).join('').trimStart();
const head = (text) => Array.from(text.slice(0, AROUND * 2)).slice(0, AROUND).join('').trimEnd();

// 画面に写したかたまりの中の、一致を前から順に
function matches(el, q) {
  const { norm, shown, map, rubies } = read(el);
  const found = [];
  const hit = (from, to, a, b, reading = '') => found.push({
    char: from,
    length: to - from,
    before: tail(shown.slice(0, a)),
    match: shown.slice(a, b),
    after: head(shown.slice(b)),
    inRuby: !!reading,
    reading,
  });
  for (let i = norm.indexOf(q); i >= 0; i = norm.indexOf(q, i + q.length)) {
    const first = map[i];
    const last = map[i + q.length - 1];
    hit(first.from, last.to, first.a, last.b);
  }
  const direct = found.slice();
  for (const r of rubies) {
    if (!normalize(r.reading).includes(q)) continue;
    if (direct.some((h) => h.char < r.to && h.char + h.length > r.from)) continue; // 字の方で数えた
    hit(r.from, r.to, r.a, r.b, r.reading);
  }
  return found.sort((x, y) => x.char - y.char);
}

export async function searchBook(flow, query, { signal, onHits, onProgress } = {}) {
  const q = normalize(query);
  const result = { total: 0, stopped: false, short: tooShort(query), failed: false };
  if (!q || result.short) return result;

  let batch = [];
  let began = 0;
  const flush = () => {
    if (batch.length && !signal?.aborted) onHits?.(batch);
    batch = [];
  };
  // 手を止めて、画面を描かせる
  const breathe = async (ref) => {
    flush();
    if (ref && !signal?.aborted) await onProgress?.({ ...ref, count: flow.section(ref.s).count });
    await new Promise((done) => setTimeout(done, 0));
    began = performance.now();
  };

  await breathe(null);
  let ref = null;
  try {
    if (!signal?.aborted) ref = flow.first();
  } catch (e) {
    console.warn(e);
    result.failed = true;
  }
  while (ref && !signal?.aborted && !result.stopped) {
    const had = result.total;
    try {
      const words = flow.section(ref.s).words(ref.k);
      // まず軽く調べ、ありそうなかたまりだけを画面の形にして位置を数える
      if (normalize(words.text).includes(q) || words.ruby.some((r) => normalize(r).includes(q))) {
        const list = matches(flow.render(ref), q);
        const label = list.length ? flow.heading(ref)?.label ?? '' : '';
        for (const hit of list) {
          if (result.total >= LIMIT) {
            result.stopped = true;
            break;
          }
          result.total++;
          batch.push({ ref: { ...ref }, ...hit, label });
        }
      }
    } catch (e) {
      console.warn(e);
      result.failed = true;
    }
    if (result.stopped) break;
    // 最初の1件はすぐ出す。章の終わりの前にも手を止める（次の章の読み解きは分けられないので）
    const atEdge = ref.k + 1 >= flow.section(ref.s).count;
    if ((!had && result.total) || atEdge || performance.now() - began > SLICE) await breathe(ref);
    if (signal?.aborted) break;
    try {
      ref = flow.next(ref);
    } catch (e) {
      console.warn(e);
      result.failed = true;
      ref = null;
    }
    if (performance.now() - began > SLICE) await breathe(ref);
  }
  flush();
  return result;
}
