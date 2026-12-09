// テーマの「端末に合わせる」設定の検査（2026-12-08 に追加）．
// 設定の一覧を持つページ（public/*.html）のすべてで，次の 2 点がそろっているかを確かめる．
// 1. テーマの選択肢に「端末に合わせる」（data-value="system"）があり，先頭に置く（2026-12-09 のユーザーの指示．並びは端末に合わせる・ライト・ダーク）．
// 2. 最初に読み込む小さな script が 'system' を端末の明暗（prefers-color-scheme）に置き換える．
// 置き換えが無いと data-theme="system" になり，ページが明るい表示のまま切り替わらない．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const pages = fs.readdirSync(PUB).filter(f => f.endsWith('.html'))
  .filter(f => fs.readFileSync(path.join(PUB, f), 'utf8').includes('settings-dropdown-menu'));

test('設定の一覧を持つページがある', () => {
  assert.ok(pages.includes('index.html'), pages.join(','));
});

for (const f of pages) {
  test(f + ' に端末に合わせる選択肢と，その初期化がある', () => {
    const s = fs.readFileSync(path.join(PUB, f), 'utf8');
    assert.match(s, /data-setting="theme" data-value="system"/);
    assert.deepStrictEqual([...s.matchAll(/data-setting="theme" data-value="(\w+)"/g)].map(m => m[1]), ['system', 'light', 'dark']);
    const inits = [...s.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1])
      .filter(js => js.includes("localStorage.getItem('theme')"));
    assert.strictEqual(inits.length, 1, 'テーマを読む script が 1 つでない');
    assert.match(inits[0], /=== 'system'/);
    assert.match(inits[0], /prefers-color-scheme: dark/);
  });
}

test('i18n.js に選択肢の表示名（日本語と英語）と切り替えの処理がある', () => {
  const s = fs.readFileSync(path.join(PUB, 'js', 'i18n.js'), 'utf8');
  assert.strictEqual((s.match(/'settings\.system':/g) || []).length, 2);
  assert.match(s, /function applyTheme\(/);
  assert.match(s, /prefers-color-scheme: dark/);
});
