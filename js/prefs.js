// 文字の設定。この端末に覚える（localStorage 'bookshelf-reader'）。
//   readPrefs() → prefs, writePrefs(prefs)
//   prefs = { size, jp, en, line, justify, dark, ruby, flow }。line は行の間（1.2〜2.4、0.1刻みの数）
import { deviceKind } from './pwa.js';

const KEY = 'bookshelf-reader';
export const LINE = { min: 1.2, max: 2.4, step: 0.1 };
const OLD_LINES = { narrow: 1.5, normal: 1.7, wide: 1.9 }; // 前の版の保存値（せまい・ふつう・ひろい）
// 行の間は小数1桁に丸めて、範囲に収める
export const lineValue = (v) => Math.round(Math.min(LINE.max, Math.max(LINE.min, v)) * 10) / 10;
const CHOICES = { jp: ['ud', 'klee', 'biz'], en: ['verdana', 'dejavu'], flow: ['page', 'scroll'] };

function defaults() {
  const size = { ipad: 26, android: 24 }[deviceKind()] ?? 20;
  return { size, jp: 'ud', en: 'verdana', line: 1.7, justify: true, dark: false, ruby: true, flow: 'page' };
}

// 覚えてある値のうち、おかしなものは最初の値にする
function clean(saved) {
  const out = defaults();
  for (const [name, kept] of Object.entries(saved ?? {})) {
    const value = name === 'line' && Object.hasOwn(OLD_LINES, kept) ? OLD_LINES[kept] : kept;
    if (!(name in out) || typeof value !== typeof out[name]) continue;
    if (CHOICES[name] && !CHOICES[name].includes(value)) continue;
    if (name === 'size') out.size = Math.min(40, Math.max(14, Math.round(value))) || out.size;
    else if (name === 'line') out.line = Number.isFinite(value) ? lineValue(value) : out.line;
    else out[name] = value;
  }
  return out;
}

export function readPrefs() {
  try {
    return clean(JSON.parse(localStorage.getItem(KEY)));
  } catch {
    return defaults();
  }
}

export function writePrefs(prefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(clean(prefs)));
  } catch { /* 覚えられない端末でも読める */ }
}
