// 歩行者の経路網（public/js/walk-graph.js）と，それを使う planner の座標の地点の徒歩の試験: node --test tests/walk-graph.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const WalkGraph = require('../public/js/walk-graph.js');
const Planner = require('../public/js/planner.js');

const SC = 100000;
// 小さな格子の道（0.001 度おきの 3×3 の交差点．緯度 0.001 度 ≒ 111 m）を walkgraph.json と同じ形で作る
function gridRaw() {
  const pts = [];
  for (let y = 0; y < 3; y++) for (let x = 0; x < 3; x++) pts.push([36.4 + y * 0.001, 136.5 + x * 0.001]);
  const nodes = [];
  let pa = 0, po = 0;
  for (const [a, o] of pts) { const A = Math.round(a * SC), O = Math.round(o * SC); nodes.push(A - pa, O - po); pa = A; po = O; }
  const enc = ids => ids.map((v, i) => v - (i ? ids[i - 1] : 0));
  // 横の道 3 本と，左端・右端の縦の道（中央の縦の道は無い）
  const ways = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [2, 5, 8]].map(enc);
  return { version: 1, scale: SC, nodes, ways };
}
const near = (a, b, tol) => Math.abs(a - b) <= tol;

test('経路網: 格子の道で遠回りの道のりと形を返す', () => {
  const g = WalkGraph.build(gridRaw());
  // 下の中央 (0,1) から上の中央 (2,1) へ: 中央の縦の道が無いため，左か右の端を回る（横 111×0.9 m を 2 回 + 縦 222 m）
  const a = { lat: 36.4, lon: 136.501 }, b = { lat: 36.402, lon: 136.501 };
  const r = g.route(a, b, 2000);
  const kx = Math.cos(36.401 * Math.PI / 180);
  const want = 2 * 111.195 * kx + 2 * 111.195;
  assert.ok(near(r.meters, want, 2), `道のり ${r.meters} 期待 ${want}`);
  assert.ok(r.pts.length >= 4, '曲がり角を含む形');
  assert.deepStrictEqual(r.pts[0], [a.lat, a.lon]);
  assert.deepStrictEqual(r.pts[r.pts.length - 1], [b.lat, b.lon]);
  // 上限より遠ければ着かない
  assert.strictEqual(g.route(a, b, 300).meters, Infinity);
});

test('経路網: 道から離れた地点は最寄りの線分まで直線で歩き，同じ線分の上は直接歩く', () => {
  const g = WalkGraph.build(gridRaw());
  // 下の横の道の 50 m 南の 2 点（同じ線分に射影される）
  const a = { lat: 36.4 - 0.00045, lon: 136.5002 }, b = { lat: 36.4 - 0.00045, lon: 136.5008 };
  const r = g.route(a, b, 2000);
  const kx = Math.cos(36.4 * Math.PI / 180);
  const want = 2 * 0.00045 * 111195 + 0.0006 * 111195 * kx;
  assert.ok(near(r.meters, want, 2), `道のり ${r.meters} 期待 ${want}`);
  // 道路から 300 m を超える地点は結べない
  assert.strictEqual(g.route({ lat: 36.39, lon: 136.5 }, b, 2000), null);
  // reach は 1 回の探索で複数の地点への道のりを返す
  const reach = g.reach(a, 2000);
  assert.ok(near(reach.to(b), want, 2));
  assert.ok(reach.to({ lat: 36.402, lon: 136.502 }) > 300);
});

// 実データ（tools/route/build_walkgraph.py が作る）
const GRAPH = path.join(__dirname, '..', 'public', 'data', 'route', 'walkgraph.json');
const BASE = path.join(__dirname, '..', 'public', 'data') + '/';
const readJson = async url => JSON.parse(fs.readFileSync(url.split('?')[0], 'utf8'));

test('実データ: 停留所どうしの道のりが walk.json（build_walk.py）とほぼ一致し，座標のある停留所が道路に結べる', () => {
  const raw = JSON.parse(fs.readFileSync(GRAPH, 'utf8'));
  assert.ok(fs.statSync(GRAPH).size < 4e6, '読み込みの量の上限（4 MB）');
  const g = WalkGraph.build(raw);
  const stops = JSON.parse(fs.readFileSync(BASE + 'route/stops.json', 'utf8')).stops;
  const walk = JSON.parse(fs.readFileSync(BASE + 'route/walk.json', 'utf8'));
  const c = n => ({ lat: stops[n].lat, lon: stops[n].lon });
  const named = Object.keys(stops).filter(n => stops[n].lat != null);
  const unsnapped = named.filter(n => !g.snap(c(n), 60));
  assert.ok(unsnapped.length <= 3, '道路に結べない停留所: ' + unsnapped.join(' '));
  // 道のりの表の組を 60 組おきに照合（OSM の取得日の違い・射影の違いで多少ずれる．中央値で 5% 以内）
  const ratios = [];
  for (let i = 0; i < walk.pairs.length; i += 15) {
    const e = walk.pairs[i];
    if (!stops[e.a] || !stops[e.b] || stops[e.a].lat == null || stops[e.b].lat == null) continue;
    const r = g.route(c(e.a), c(e.b), 3000);
    if (r && isFinite(r.meters)) ratios.push(r.meters / e.m);
  }
  ratios.sort((x, y) => x - y);
  const med = ratios[Math.floor(ratios.length / 2)];
  assert.ok(ratios.length >= 40, '照合した組 ' + ratios.length);
  assert.ok(Math.abs(med - 1) < 0.05, '道のりの比の中央値 ' + med);
});

test('実データ: 座標の地点からの徒歩は経路網の道のりで，直線距離より短くならない', async () => {
  const net = await Planner.load(BASE, readJson);
  const WK = '2026-12-09';
  await net.ensureDate(WK);
  const pt = { lat: 36.5155, lon: 136.6195 };   // 野々市工大前駅の近くの住宅地（地図で選ぶ地点の例）
  const q = { date: WK, from: pt, to: '小松駅', depart: '15:00', window: 120, results: 5 };
  const before = Planner.plan(net, q);
  assert.ok(await net.loadWalkGraph(), '経路網を読める');
  const after = Planner.plan(net, q);
  assert.ok(after.journeys.length && before.journeys.length);
  const first = r => r.journeys[0].legs[0];
  assert.strictEqual(first(after).type, 'walk');
  const stopC = net.stopsExtra.stops[first(after).to];
  const straight = (() => {
    const R = 6371000, d = Math.PI / 180;
    const x = Math.sin((stopC.lat - pt.lat) * d / 2) ** 2 + Math.cos(pt.lat * d) * Math.cos(stopC.lat * d) * Math.sin((stopC.lon - pt.lon) * d / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  })();
  assert.ok(first(after).minutes >= Math.ceil(straight / 80), `徒歩 ${first(after).minutes} 分，直線 ${Math.round(straight)} m`);
  // 地図の線: 道路に沿った折れ線（端点は地点と停留所）
  const wp = Planner.walkPath(net, pt, { lat: stopC.lat, lon: stopC.lon });
  assert.ok(wp && wp.pts.length > 2 && wp.meters >= straight);
});
