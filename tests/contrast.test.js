// 経路検索ページ（route.css）の，主色（--primary）の背景に置く文字の色の検査．
// 暗い表示の主色は明るい水色のため，白い文字では読みにくい（2026-12-08 の指摘）．
// 1. 主色の背景を持つ規則は，文字の色を var(--on-primary) にする（文字の無い部品は NO_TEXT に挙げる）．
// 2. --on-primary と --primary の明暗の差（WCAG のコントラスト比）を，明るい表示と暗い表示の両方で 4.5 以上にする．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const css = f => fs.readFileSync(path.join(__dirname, '..', 'public', 'css', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const base = css('base.css'), route = css('route.css');
const NO_TEXT = ['.rt-switch:checked'];   // 文字を置かない部品

// 規則の一覧 [{ sel, body }]（@media の中も平らに読む）
function rules(s) {
  const out = [], re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  while ((m = re.exec(s))) out.push({ sel: m[1].trim(), body: m[2] });
  return out;
}
// sel の規則で定義した変数 name の値
function cssVar(s, sel, name) {
  const r = rules(s).filter(x => x.sel === sel).map(x => x.body.match(new RegExp(name + '\\s*:\\s*(#[0-9a-fA-F]{3,6})'))).filter(Boolean);
  assert.ok(r.length, sel + ' に ' + name + ' が無い');
  return r[r.length - 1][1];
}
function lum(hex) {
  let h = hex.slice(1);
  if (h.length === 3) h = [...h].map(c => c + c).join('');
  const [r, g, b] = [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a, b) {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

test('主色の背景を持つ規則は，文字の色を --on-primary にする', () => {
  const bad = rules(route)
    .filter(r => /background(-color)?\s*:\s*var\(--primary[,)]/.test(r.body) && !NO_TEXT.includes(r.sel))
    .filter(r => !/(^|;)\s*color\s*:\s*var\(--on-primary\)/.test(r.body))
    .map(r => r.sel);
  assert.deepStrictEqual(bad, []);
});

test('主色と --on-primary の明暗の差が 4.5 以上（明るい表示と暗い表示）', () => {
  for (const sel of [':root', '[data-theme="dark"]']) {
    const bg = cssVar(base, sel, '--primary'), fg = cssVar(route, sel, '--on-primary');
    const r = ratio(bg, fg);
    assert.ok(r >= 4.5, `${sel} の ${fg} と ${bg} の差 ${r.toFixed(2)} が 4.5 未満`);
  }
});
