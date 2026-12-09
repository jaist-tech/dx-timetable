// 経路検索のお気に入りの試験: node --test tests/route-favorites.test.js
const test = require('node:test');
const assert = require('node:assert');
const RF = require('../public/js/route-favorites.js');
const RQ = require('../public/js/route-query.js');

const mem = init => { const m = new Map(init ? [[RF.KEY, init]] : []); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('条件は route.html の URL 引数になり，URL 引数の読み取りで元に戻る（表示名・現在地・表示順）', () => {
  const q = RF.makeQuery({ value: 'here', label: null }, { value: '36.4537046,136.6230726', label: '若竹' }, 'transfers');
  const u = RQ.parse('?' + q);
  assert.equal(u.from.kind, 'here');
  assert.deepEqual(u.to, { kind: 'coord', value: { lat: 36.4537046, lon: 136.6230726 }, label: '若竹' });
  assert.equal(u.prio, 'transfers');
  assert.equal(u.auto, true);
  assert.equal(RF.makeQuery({ value: 'JAIST', label: null }, { value: '金沢駅', label: null }, 'time'), 'from=JAIST&to=%E9%87%91%E6%B2%A2%E9%A7%85');
});

test('追加・重複・削除．メイン画面の固定 6 経路の項目は変えない', () => {
  const old = [{ route: 'komatsu_outbound', from: 'JAIST', to: '小松駅', name: '' }];
  const st = mem(JSON.stringify(old));
  const fav = { query: 'from=JAIST&to=%E9%87%91%E6%B2%A2%E9%A7%85', from: 'JAIST', to: '金沢駅', name: '金沢' };
  assert.equal(RF.add(st, fav), true);
  assert.equal(RF.add(st, fav), false);
  const all = RF.load(st);
  assert.deepEqual(all[0], old[0]);
  assert.equal(all.length, 2);
  assert.equal(RF.isRoute(all[1]), true);
  assert.equal(RF.isRoute(all[0]), false);
  assert.equal(RF.url(all[1]), 'route.html?' + fav.query);
  assert.equal(RF.remove(st, fav.query), true);
  assert.deepEqual(RF.load(st), old);
});

test('壊れた保存内容は空として読む', () => {
  assert.deepEqual(RF.load(mem('{')), []);
  assert.deepEqual(RF.load(mem('{"a":1}')), []);
  assert.deepEqual(RF.load(mem()), []);
});
