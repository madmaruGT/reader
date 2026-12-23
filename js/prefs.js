// 文字の設定。この端末に覚える（localStorage 'bookshelf-reader'）。
//   readPrefs() → prefs, writePrefs(prefs)
//   prefs = { size, jp, en, line, justify, dark, ruby, flow }
import { deviceKind } from './pwa.js';

const KEY = 'bookshelf-reader';
const CHOICES = { jp: ['ud', 'klee', 'biz'], en: ['verdana', 'dejavu'], line: ['narrow', 'normal', 'wide'], flow: ['page', 'scroll'] };

function defaults() {
  const size = { ipad: 26, android: 24 }[deviceKind()] ?? 20;
  return { size, jp: 'ud', en: 'verdana', line: 'normal', justify: true, dark: false, ruby: true, flow: 'page' };
}

// 覚えてある値のうち、おかしなものは最初の値にする
function clean(saved) {
  const out = defaults();
  for (const [name, value] of Object.entries(saved ?? {})) {
    if (!(name in out) || typeof value !== typeof out[name]) continue;
    if (CHOICES[name] && !CHOICES[name].includes(value)) continue;
    out[name] = name === 'size' ? Math.min(40, Math.max(14, Math.round(value))) || out.size : value;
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
