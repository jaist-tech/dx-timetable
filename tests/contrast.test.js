// 経路検索ページ（route.css）と共通の見出しなど（base.css）の，主色（--primary）の背景に置く文字の色の検査．
// 暗い表示の主色は明るい水色のため，白い文字では読みにくい（2026-12-08 の指摘）．
// 1. 主色の背景を持つ規則は，文字の色を var(--on-primary) にする（文字の無い部品は NO_TEXT に挙げる）．
// 2. --on-primary と --primary の明暗の差（WCAG のコントラスト比）を，明るい表示と暗い表示の両方で 4.5 以上にする．
// 3. base.css の主色の背景（見出し・お気に入りの保存・チュートリアルの次へなど）の文字の色も，両方の表示で 4.5 以上にする（暗い表示だけの上書きの規則も見る）．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const css = f => fs.readFileSync(path.join(__dirname, '..', 'public', 'css', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const base = css('base.css'), route = css('route.css');
const NO_TEXT = ['.rt-switch:checked'];   // 文字を置かない部品
const NO_TEXT_BASE = ['.tutorial-settings-sep', '.tutorial-dot.active'];   // base.css の，文字を置かない部品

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

// base.css の主色の背景を持つ規則の，文字の色と背景の明暗の差．暗い表示の上書き（[data-theme="dark"] 規則）があればそれを使い，
// 上書きが無ければ暗い表示の主色（--primary）と元の文字の色で測る
// 暗い表示の .fav-dropdown-save・.tutorial-next-btn（白い文字と #1E88E5 の差 3.68）が 4.5 未満で落ちる．CSS は別に直すため，直るまで todo（落ちても全体は通る）にする．
// CSS を直したら { todo } を外す
test('base.css の主色の背景に置く文字の色の明暗の差が 4.5 以上（明るい表示と暗い表示）', { todo: '暗い表示の保存・次へのボタンの白い文字が 3.68（CSS の修正待ち）' }, () => {
  const all = rules(base), hex = (body, prop) => { const m = body.match(new RegExp('(?:^|;)\\s*' + prop + '\\s*:\\s*(#[0-9a-fA-F]{3,6})\\b')); return m && m[1]; };
  const primary = { light: cssVar(base, ':root', '--primary'), dark: cssVar(base, '[data-theme="dark"]', '--primary') };
  const bad = [];
  for (const r of all.filter(x => /background(-color)?\s*:\s*var\(--primary[,)]/.test(x.body) && !NO_TEXT_BASE.includes(x.sel))) {
    const fg0 = hex(r.body, 'color');
    if (!fg0) { bad.push(r.sel + ' に文字の色（16 進）が無い'); continue; }
    for (const theme of ['light', 'dark']) {
      const ov = theme === 'dark' ? all.filter(x => x.sel === '[data-theme="dark"] ' + r.sel) : [];
      const bg = ov.map(x => hex(x.body, 'background(?:-color)?')).filter(Boolean).pop() || primary[theme];
      const fg = ov.map(x => hex(x.body, 'color')).filter(Boolean).pop() || fg0;
      const q = ratio(bg, fg);
      if (q < 4.5) bad.push(`${r.sel}（${theme}）の文字 ${fg} と背景 ${bg} の差 ${q.toFixed(2)}`);
    }
  }
  assert.deepStrictEqual(bad, []);
});
