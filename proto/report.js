// 結果のまとめ。調べた結果と、項目ごとの感想を端末に残し、文字にして返せるようにする。
//   report.set(項目の名前, 値)  値は文字列・文字列の配列・{ 見出し: 値 }
//   report.get(項目の名前) / report.rate(項目の名前, 'よい'|'気になる'|'だめ'|'', ひとこと) / report.text() / report.clear()
const KEY = 'epub-reader-proto-report';

// 結果に並べる順。項目を足すときは、ここに名前を足す
export const ITEMS = ['端末の情報', '数式の見本', 'フォントの見本', '本を読む', '自動で調べる', 'ボタンの確認', '本棚から受け取る', '端末に残した本'];

let kept = true; // 端末に書き残せるか
const empty = () => ({ values: {}, ratings: {} });
let data = empty();
try {
  const saved = JSON.parse(localStorage.getItem(KEY));
  if (saved?.values && saved?.ratings) data = saved;
} catch {
  kept = false;
}

function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(data));
    kept = true;
  } catch {
    kept = false;
  }
  dispatchEvent(new CustomEvent('report-change'));
}

function lines(value, indent) {
  if (Array.isArray(value)) return value.flatMap((v) => lines(v, indent));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([key, v]) => (
      v && typeof v === 'object' ? [`${indent}${key}：`, ...lines(v, `${indent}  `)] : [`${indent}${key}：${v}`]
    ));
  }
  return [`${indent}${value}`];
}

export const report = {
  get kept() {
    return kept;
  },
  set(name, value) {
    data.values[name] = value;
    save();
  },
  get(name) {
    return data.values[name];
  },
  rate(name, rate, note) {
    data.ratings[name] = { rate, note };
    save();
  },
  rating(name) {
    return data.ratings[name] ?? { rate: '', note: '' };
  },
  clear() {
    data = empty();
    save();
  },
  text() {
    const names = [...ITEMS, ...Object.keys(data.values).filter((n) => !ITEMS.includes(n))];
    const out = ['【試作ページの結果】'];
    for (const name of names) {
      const { rate, note } = this.rating(name);
      out.push('', `■ ${name}`);
      if (ITEMS.includes(name)) out.push(`感想：${rate || '未選択'}${note ? `／ひとこと：${note}` : ''}`);
      const value = data.values[name];
      out.push(...(value === undefined ? ['まだ調べていません'] : lines(value, '')));
    }
    return out.join('\n');
  },
};
