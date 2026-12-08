// トップページ（index.html）の読み込みを速くした前提の検査（feature/top-speed．2026-12-08）．
// 他の枝と合わせると index.html の <head> が衝突し，解消のときに Leaflet の静的な読み込みが戻ると，
// 便の一覧が地図の部品の取得を待つ状態に戻るため，合わせた後の `node --test tests/*.test.js` で検出する．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const pub = path.join(__dirname, '..', 'public');
const html = fs.readFileSync(path.join(pub, 'index.html'), 'utf8');

test('トップは Leaflet を静的に読まず，地図を開くときに map.js が読む', () => {
  assert.doesNotMatch(html, /<link[^>]*leaflet[^>]*>/i);
  assert.doesNotMatch(html, /<script[^>]*leaflet[^>]*>/i);
  const map = fs.readFileSync(path.join(pub, 'js', 'map.js'), 'utf8');
  assert.match(map, /leaflet@[\d.]+\/dist\/leaflet\.js/);
  assert.match(map, /leaflet@[\d.]+\/dist\/leaflet\.css/);
});

test('トップは最初に読むデータを preload する', () => {
  for (const f of ['manifest', 'routes', 'holidays']) {
    assert.match(html, new RegExp(`<link rel="preload" href="data/${f}\\.json" as="fetch" crossorigin>`));
  }
});
