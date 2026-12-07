// route.html の URL 引数の試験（JAIST MAP からの起動の約束．docs/map-integration.md の 3 章）: node --test tests/route-query.test.js
const test = require('node:test');
const assert = require('node:assert');
const RQ = require('../public/js/route-query.js');

test('引数が無ければ null', () => {
  assert.equal(RQ.parse(''), null);
  assert.equal(RQ.parse('?'), null);
});

test('JAIST MAP のピン: to の座標と表示名だけで，出発地は JAIST・自動で探す', () => {
  const u = RQ.parse('?to=36.453705,136.623073&toName=%E8%8B%A5%E7%AB%B9&pin=pin_3bab4c36');
  assert.deepEqual(u.to, { kind: 'coord', value: { lat: 36.453705, lon: 136.623073 }, label: '若竹' });
  assert.deepEqual(u.from, { kind: 'name', value: 'JAIST', label: null });
  assert.equal(u.pin, 'pin_3bab4c36');
  assert.equal(u.auto, true);
});

test('from=here は現在地，停留所名はそのまま，auto=0 は自動で探さない', () => {
  assert.equal(RQ.parse('?from=here&to=金沢駅').from.kind, 'here');
  assert.deepEqual(RQ.parse('?from=小松駅&to=金沢駅').from, { kind: 'name', value: '小松駅', label: null });
  assert.equal(RQ.parse('?from=小松駅&to=金沢駅&auto=0').auto, false);
});

test('to が無ければ出発地を補わず，自動で探さない', () => {
  const u = RQ.parse('?date=2026-12-08');
  assert.equal(u.from, null);
  assert.equal(u.auto, false);
  assert.equal(u.date, '2026-12-08');
});

test('座標の形・範囲が違えば停留所名として扱う（探索で「停留所が見つかりません」になる）', () => {
  assert.equal(RQ.parse('?to=91,136').to.kind, 'name');
  assert.equal(RQ.parse('?to=36.4,abc').to.kind, 'name');
  assert.deepEqual(RQ.parseCoord(' 36.4 , -136.5 '), { lat: 36.4, lon: -136.5 });
});

test('表示名: 制御文字を除き，60 字で切り，座標でない地点には付けない', () => {
  assert.equal(RQ.parse('?to=36.4,136.5&toName=' + encodeURIComponent('若\n竹')).to.label, '若 竹');
  assert.equal([...RQ.parse('?to=36.4,136.5&toName=' + 'あ'.repeat(80)).to.label].length, RQ.LABEL_MAX);
  assert.equal(RQ.parse('?to=36.4,136.5&toName=%20%20').to.label, null);
  assert.equal(RQ.parse('?to=金沢駅&toName=x').to.label, null);
});

test('時刻・日付の形が違えば無視する', () => {
  const u = RQ.parse('?to=金沢駅&depart=8:5&arrive=18:30&date=2026/12/08');
  assert.equal(u.depart, null);
  assert.equal(u.arrive, '18:30');
  assert.equal(u.date, null);
});

test('Google マップの案内は行き先の座標だけを渡す', () => {
  assert.equal(RQ.googleTransitUrl({ lat: 36.5, lon: 136.6 }), 'https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=36.5%2C136.6');
});
