// 読んだ場所。閉じて開き直す・向きや文字の大きさを変える・版を替える・端末どうしで分け合う、のすべてに使う形。
//
//   placeOf(flow, here, ver) → place = { v: 1, id, after, in, s, k, n, p, ver }（JSON で400字以内）
//       here：pager.here() が返すもの（ref・char・inside・part）
//       id・after：いちばん近い手前の目印と、そこから何個後ろのかたまりか（無ければ ''・0）
//       in ：画面の先頭が、「もと」のどこか。もと＝かたまり（先頭が目印の付いた li の中なら、その li。id はその li、after は 0）
//              0 以上 1 以下 … 字の割合。もとの何割目の字か（小数3桁。1万字をこえるもとは5桁）。切り上げる（前の行に戻らないように）
//                              0 は、もとの始め
//              -0.5          … もとの最初の字（その前に図などがあって、もとの始めではない）
//              -1 以下の整数  … 字の無い部品が先頭。-n は、もとの中の n 番目の図・数式・横線（pager.js の partsOf の順）
//       s・k・n：章の番号・かたまりの番号・その章のかたまりの数  p：本全体の割合 0..1（小数4桁）  ver：版
//   resolve(flow, place) → { ref, char, part, how: 'id'|'same'|'near' }。どんな値が来ても、どこかを返す
//       戻り値はそのまま pager.open に渡せる。part：-1＝かたまりの始め、null＝char の字、0以上＝その番号の図など
//       how：id＝目印で、same＝章とかたまりの番号で、near＝本全体の割合で見つけた
import { partsOf } from './pager.js';

const MARK = /^bH?\d+$/;
const FIRST_TEXT = -0.5;
const LONG = 10000; // これより長いもとは、割合を細かくする
const GIVE_UP = 6; // 目印の無い章がこれだけ続き、1つも見ていなければ、目印の無い本とみなす

const round = (value, digits) => Number(value.toFixed(digits));
const unit = (value) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);

export const textLength = (flow, ref) => flow.render(ref).textContent.length;

// el の始めから node の前までの字の数
function offsetIn(el, node) {
  const range = document.createRange();
  range.setStart(el, 0);
  range.setEnd(node, 0);
  return range.toString().length;
}
const markedItems = (el) => [...el.querySelectorAll('li[data-id]')].filter((li) => MARK.test(li.dataset.id));

export function placeOf(flow, here, ver) {
  const { ref, char = 0, inside = 0, part } = here;
  const section = flow.section(ref.s);
  let { id, after } = section.mark(ref.k);
  const atPart = Number.isInteger(part) && part >= 0;
  let value = 0;
  if (char > 0 || atPart || part === null) {
    const el = flow.render(ref);
    const items = markedItems(el);
    const target = atPart ? partsOf(el)[part] : null;
    // 先頭を含む、目印の付いた li（入れ子なら内側）
    const li = atPart ? items.findLast((x) => x.contains(target)) : items.findLast((x) => {
      const start = offsetIn(el, x);
      return start <= char && char < start + x.textContent.length;
    });
    const base = li ?? el;
    if (li) [id, after] = [li.dataset.id, 0];
    if (target) value = -(partsOf(base).indexOf(target) + 1);
    else {
      const at = char - (li ? offsetIn(el, li) : 0);
      const length = base.textContent.length || 1;
      const scale = length > LONG ? 1e5 : 1e3;
      if (at > 0) value = Math.min(1, Math.ceil((at / length) * scale - 1e-6) / scale);
      else if (part === null && !li) value = FIRST_TEXT;
    }
  }
  return {
    v: 1,
    id,
    after,
    in: value,
    s: ref.s,
    k: ref.k,
    n: section.count,
    p: here.atEnd ? 1 : round(unit(flow.fraction(ref, inside)), 4),
    ver: String(ver ?? '').slice(0, 8),
  };
}

// かたまり ref の中の、in の所。id は、目印の付いた li を探すとき
function point(flow, ref, value, id) {
  const v = Number.isFinite(value) ? value : 0;
  if (v === 0 && !id) return { ref, char: 0, part: -1 };
  const el = flow.render(ref);
  const li = id ? markedItems(el).find((x) => x.dataset.id === id) : null;
  if (v === 0 && !li) return { ref, char: 0, part: -1 };
  const base = li ?? el;
  const start = li ? offsetIn(el, li) : 0;
  if (v <= -1) {
    const parts = partsOf(base);
    const target = parts[Math.min(parts.length, Math.round(-v)) - 1];
    return { ref, char: start, part: target ? partsOf(el).indexOf(target) : -1 };
  }
  const length = base.textContent.length;
  return { ref, char: start + Math.min(Math.max(0, length - 1), Math.round(unit(v) * length)), part: null };
}

// 目印で探す。章は s から外側へ順に
function byMark(flow, spot) {
  const { id } = spot;
  if (typeof id !== 'string' || !MARK.test(id)) return null;
  const last = flow.last().s;
  const from = Number.isInteger(spot.s) ? Math.min(last, Math.max(0, spot.s)) : 0;
  let marked = false;
  let looked = 0;
  for (let d = 0; d <= last; d++) {
    for (const s of d ? [from + d, from - d] : [from]) {
      if (s < 0 || s > last) continue;
      const section = flow.section(s);
      let k = section.find(id);
      if (k >= 0) {
        const after = Number.isInteger(spot.after) && spot.after > 0 ? spot.after : 0;
        // after 個後ろ。次の目印は越えない
        for (let i = 0; i < after && k + 1 < section.count; i++, k++) {
          const next = section.mark(k + 1);
          if (next.id && next.after === 0) break;
        }
        return point(flow, { s, k }, spot.in, after ? null : id);
      }
      if (!marked && section.count) {
        for (let i = 0; i < section.count && !marked; i++) marked = section.mark(i).id !== '';
        if (!marked && ++looked >= GIVE_UP) return null;
      }
    }
  }
  return null;
}

// 章とかたまりの番号で。章のかたまりの数が同じときだけ
function byNumber(flow, spot) {
  const { s, k, n } = spot;
  if (!Number.isInteger(s) || !Number.isInteger(k) || s < 0 || k < 0 || k >= n) return null;
  if (s > flow.last().s || flow.section(s).count !== n) return null;
  // 流れに出さない章（本の目次）は、重さが無い
  if (!(flow.fraction({ s, k }, 1) > flow.fraction({ s, k }, 0))) return null;
  return point(flow, { s, k }, spot.in, null);
}

function byFraction(flow, spot) {
  const { ref, inside } = flow.at(unit(spot.p));
  if (!inside) return { ref, char: 0, part: -1 };
  return point(flow, ref, inside, null);
}

export function resolve(flow, place) {
  const spot = place && typeof place === 'object' ? place : {};
  for (const [find, how] of [[byMark, 'id'], [byNumber, 'same'], [byFraction, 'near']]) {
    try {
      const found = find(flow, spot);
      if (found) return { ...found, how };
    } catch (e) {
      console.warn(e); // 読めない章があっても、次の探し方へ
    }
  }
  return { ref: flow.first(), char: 0, part: -1, how: 'near' };
}
