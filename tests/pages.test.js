// ページの共通の読み込みの検査．
// base.css を読むページ（public/*.html）は，すべてトップ（index.html）と同じ字体の読み込みを持つ．
// 経路検索のページだけ字体を読み込まず，端末の字体で文字の上下の位置がずれていた（2026-12-08 の指摘）．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'public');
const read = f => fs.readFileSync(path.join(PUB, f), 'utf8');
const FONT = /<link href="(https:\/\/fonts\.googleapis\.com\/css2\?family=Noto\+Sans\+JP[^"]*)" rel="stylesheet">/;

test('base.css を読むページは，トップと同じ字体を読み込む', () => {
  const want = read('index.html').match(FONT);
  assert.ok(want, 'index.html に字体の読み込みが無い');
  const pages = fs.readdirSync(PUB).filter(f => f.endsWith('.html') && read(f).includes('css/base.css'));
  const bad = pages.filter(f => { const m = read(f).match(FONT); return !m || m[1] !== want[1]; });
  assert.deepStrictEqual(bad, []);
});
