// 本全体を、かたまりの1本の流れにする。場所は ref = { s, k }（章の番号とかたまりの番号。0 から）。
//   createFlow(book) → { section, first, last, next, prev, newPage, render, locate, fraction, at, heading, chapters }
// 章は使うときに読み、直近の3章分だけを覚えておく。
// 本の中の位置の割合は、章の重みは章のファイルの大きさ、章の中はかたまりの重さで出す（全部の章は読まない）。
import { openSection } from './section.js';

const KEEP = 3;
const EPS = 1e-6;

// 目次の項目のうち、大きな章の題
const NUMBERED = /^\s*(?:\d+(?!\d|[.．]\d)[.．]?(?:\s|$)|第\s*[0-9０-９一二三四五六七八九十]+\s*[章部]|(?:Chapter|CHAPTER|Part|PART)\s*[0-9IVXL]+|[IVX]+[.\s])/;
const APPENDIX = /^\s*(?:付録|Appendix\b|APPENDIX\b|[A-Z](?:\.\s*|\s+)\S)/;
const REFERENCES = /^\s*(?:参考文献|Bibliography|BIBLIOGRAPHY|References|REFERENCES)/;

export function createFlow(book) {
  const cache = new Map(); // 章の番号 → 章（古い順）
  const sums = new WeakMap(); // 章 → かたまりの重さの積み上げ
  const last = book.spine.length - 1;
  const sizes = book.spine.map((_, i) => Math.max(1, book.sizes[i] || 1));
  const before = [];
  let whole = 0;
  for (const n of sizes) {
    before.push(whole);
    whole += n;
  }

  function section(s) {
    let found = cache.get(s);
    if (found) cache.delete(s);
    else found = openSection(book, s);
    cache.set(s, found);
    if (cache.size > KEEP) cache.delete(cache.keys().next().value);
    return found;
  }

  // 目次のページは、アプリが目次の画面を持つので流れに出さない（ほかに中身の無い本では外さない）
  const navAt = book.spine.findIndex((e) => e.path === book.navPath);
  const skip = navAt >= 0 && book.spine.some((_, i) => i !== navAt && section(i).count > 0) ? navAt : -1;
  const count = (s) => (s === skip ? 0 : section(s).count);
  if (skip >= 0) { // 割合と目盛りでは、目次のページの重さを 0 にする
    whole -= sizes[skip];
    for (let i = skip + 1; i <= last; i++) before[i] -= sizes[skip];
    sizes[skip] = 0;
  }

  // s から step の向きに、中身のある章を探す
  const seek = (s, step) => {
    for (; s >= 0 && s <= last; s += step) if (count(s)) return s;
    return -1;
  };
  const head = (s) => (s < 0 ? null : { s, k: 0 });
  const tail = (s) => (s < 0 ? null : { s, k: count(s) - 1 });

  const first = () => head(seek(0, 1));
  const end = () => tail(seek(last, -1));
  const next = ({ s, k }) => (k + 1 < count(s) ? { s, k: k + 1 } : head(seek(s + 1, 1)));
  const prev = ({ s, k }) => (k > 0 ? { s, k: k - 1 } : tail(seek(s - 1, -1)));

  function render({ s, k }) {
    const el = section(s).render(k);
    el.setAttribute('data-s', s);
    el.setAttribute('data-k', k);
    return el;
  }

  const indexOf = (path) => book.spine.findIndex((e) => e.path === path);

  function locate(path, id) {
    const s = indexOf(path);
    if (s < 0) return null;
    if (!count(s)) return head(seek(s, 1)) ?? tail(seek(s, -1));
    return { s, k: Math.max(0, id ? section(s).find(id) : 0) };
  }

  function cumulative(c) {
    let out = sums.get(c);
    if (!out) {
      out = [0];
      for (let k = 0; k < c.count; k++) out.push(out[k] + c.weight(k));
      sums.set(c, out);
    }
    return out;
  }

  function fraction({ s, k }, inside = 0) {
    const c = section(s);
    const sum = cumulative(c);
    return (before[s] + sizes[s] * (sum[k] + inside * c.weight(k)) / sum[c.count]) / whole;
  }

  function at(value) {
    const target = Math.min(1, Math.max(0, value)) * whole;
    let s = 0;
    while (s < last && before[s + 1] <= target + EPS) s++;
    if (!count(s)) {
      const forward = head(seek(s + 1, 1));
      return forward ? { ref: forward, inside: 0 } : { ref: tail(seek(s - 1, -1)), inside: 1 };
    }
    const c = section(s);
    const sum = cumulative(c);
    const w = (target - before[s]) / sizes[s] * sum[c.count];
    let k = 0;
    let hi = c.count - 1;
    while (k < hi) {
      const mid = (k + hi + 1) >> 1;
      if (sum[mid] <= w + EPS) k = mid;
      else hi = mid - 1;
    }
    const inside = (w - sum[k]) / c.weight(k);
    return { ref: { s, k }, inside: inside < EPS ? 0 : Math.min(1, inside) };
  }

  // いまの場所より手前（同じ場所を含む）で、いちばん近い目次の項目
  function heading({ s, k }) {
    let best = null;
    book.toc.forEach((entry, index) => {
      const es = entry.path ? indexOf(entry.path) : -1;
      if (es < 0 || es > s || es === skip) return;
      let ek = 0;
      if (es === s) {
        ek = Math.max(0, entry.anchor ? section(s).find(entry.anchor) : 0);
        if (ek > k) return;
      } else if (best && es === best.es) ek = best.ek;
      if (!best || es > best.es || (es === best.es && ek >= best.ek)) best = { es, ek, index };
    });
    return best ? { label: book.toc[best.index].label, index: best.index } : null;
  }

  function chapters() {
    const entries = book.toc.map((e) => ({ ...e, s: e.path ? indexOf(e.path) : -1 })).filter((e) => e.s >= 0 && e.s !== skip);
    const numbered = entries.filter((e) => NUMBERED.test(e.label));
    let picked;
    if (numbered.length) {
      const depth = Math.min(...numbered.map((e) => e.depth));
      const from = entries.indexOf(numbered[0]);
      picked = entries.filter((e, i) => e.depth <= depth && (NUMBERED.test(e.label)
        || (i > from && APPENDIX.test(e.label))
        // 参考文献は、後ろに番号の章が無いとき（本の最後のもの）だけ
        || (i > from && REFERENCES.test(e.label) && !entries.slice(i + 1).some((x) => NUMBERED.test(x.label)))));
    } else {
      const depths = [...new Set(entries.map((e) => e.depth))].sort((a, b) => a - b);
      const depth = depths.find((d) => entries.filter((e) => e.depth === d).length >= 2);
      picked = entries.filter((e) => e.depth === depth);
    }
    return [...new Set(picked.map((e) => before[e.s] / whole).filter((x) => x > 0 && x < 1))].sort((a, b) => a - b);
  }

  return {
    section,
    first,
    last: end,
    next,
    prev,
    newPage: ({ s, k }) => k === 0 && section(s).newPage,
    render,
    locate,
    fraction,
    at,
    heading,
    chapters,
  };
}
