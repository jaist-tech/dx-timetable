// Node の自動試験: node --test tests/planner.test.js
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Planner = require('../public/js/planner.js');

const BASE = path.join(__dirname, '..', 'public', 'data') + '/';
const readJson = async url => JSON.parse(fs.readFileSync(url.split('?')[0], 'utf8'));
let netP;
const getNet = () => (netP = netP || Planner.load(BASE, readJson));
const WK = '2026-10-09'; // 金
const WE = '2026-10-10'; // 土

test('既存 6 経路: JAIST → 小松駅 は直通 1 本で、時刻表の便と一致する', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '小松駅', depart: '08:00', results: 20, minGainPerTransfer: 0 });
  assert.ok(r.journeys.length > 0);
  // 時刻表のデータは別のブランチで更新されるため，ファイル名を固定せず manifest から WK を覆う（無ければ最後の）エントリを選ぶ
  const entries = JSON.parse(fs.readFileSync(BASE + 'manifest.json')).regular.shuttle_komatsu;
  const entry = entries.find(e => e.valid_from <= WK && (!e.valid_until || WK <= e.valid_until)) || entries[entries.length - 1];
  const sched = JSON.parse(fs.readFileSync(BASE + 'regular/' + entry.file));
  const out = sched.routes.find(x => x.id === 'komatsu_outbound').schedules.weekday;
  const deps = new Set(out.map(t => t[0]));
  const direct = r.journeys.filter(j => j.transfers === 0);
  assert.ok(direct.length > 0);
  for (const j of direct) {
    assert.equal(j.legs.length, 1);
    assert.ok(deps.has(Planner.fmtTime(j.legs[0].dep).replace(/^0/, '')), 'dep ' + j.depStr);
  }
});

test('JAIST → 金沢駅（小松経由 / 鶴来経由）が見つかる', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00', minGainPerTransfer: 0, maxTransfers: 3 });
  assert.ok(r.journeys.length > 0);
  for (const j of r.journeys) { assert.ok(j.arr > j.dep); assert.ok(j.transfers >= 1); }
});

test('のみバス: 辰口福祉会館 → 岩本（循環系統の往路）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: '辰口福祉会館', to: '岩本', depart: '08:00' });
  assert.ok(r.journeys.length > 0);
  assert.equal(r.journeys[0].legs[0].routeId.startsWith('nomi_'), true);
});

test('乗換の最小時間: 到着直後の便には乗り換えない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '06:00', results: 30, minGainPerTransfer: 0 });
  for (const j of r.journeys) {
    for (let i = 1; i < j.legs.length; i++) {
      const a = j.legs[i - 1], b = j.legs[i];
      assert.ok(b.dep - a.arr >= (b.type === 'walk' || a.type === 'walk' ? 0 : 1), 'gap ' + (b.dep - a.arr));   // 端の徒歩（出発地から乗り場）は余裕を持たない
    }
    const trips = j.legs.filter(l => l.type === 'trip');
    for (let i = 1; i < trips.length; i++) assert.ok(trips[i].dep - trips[i - 1].arr >= 1);
  }
});

test('乗換上限 0 では乗換のある経路を返さない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00', maxTransfers: 0 });
  assert.equal(r.journeys.length, 0);
});

test('到着指定: 到着時刻以前に着く', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '小松駅', arrive: '12:00' });
  assert.ok(r.journeys.length > 0);
  for (const j of r.journeys) assert.ok(j.arr <= 12 * 60);
});

test('土曜はのみバス観光ルート（土日祝のみ）が走る', async () => {
  const net = await getNet(); await net.ensureDate(WE);
  const day = net.day(WE);
  assert.ok(day.patterns.some(p => p.id === 'nomi_matsui'));
  const wk = net.day(WK);
  assert.ok(!wk.patterns.some(p => p.id === 'nomi_matsui'));
});

// 独立実装との突合: 単純な時間展開（全便を時刻順に走査）で最早到着を求め，RAPTOR（乗換上限なし・徒歩なし）と比べる
function bruteEarliest(net, dateStr, from, to, depMin) {
  const day = net.day(dateStr);
  const o = day.placeIdx.get(from), d = day.placeIdx.get(to);
  const arr = new Array(day.places.length).fill(Infinity);   // 乗れる最早時刻（乗換時間込み）
  const real = new Array(day.places.length).fill(Infinity);  // 実到着
  arr[o] = depMin; real[o] = depMin;
  const events = []; // [dep, pat, trip]
  day.patterns.forEach((p, pi) => p.trips.forEach(t => events.push({ pi, t, start: t.find(x => x !== null) })));
  events.sort((a, b) => a.start - b.start);
  for (let round = 0; round < 12; round++) {
    let changed = false;
    for (const e of events) {
      const p = day.patterns[e.pi]; let on = false;
      for (let i = 0; i < p.stops.length; i++) {
        const s = p.stops[i], t = e.t[i];
        if (t === null) continue;
        if (on) {
          if (t < real[s]) { real[s] = t; changed = true; }
          const r = t + day.sameMin[s];
          if (r < arr[s]) { arr[s] = r; changed = true; }
        }
        if (!on && t >= arr[s]) {
          if (s === o || true) on = true;
        }
      }
    }
    if (!changed) break;
  }
  return real[d];
}

test('突合: 最早到着が時間展開の全探索と一致（徒歩なし・乗換上限なし。待ち上限なし）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const day = net.day(WK);
  const names = day.places.map(p => p.name);
  let seed = 12345; const rnd = n => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  let checked = 0;
  for (let i = 0; i < 150; i++) {
    const a = names[rnd(names.length)], b = names[rnd(names.length)];
    if (a === b) continue;
    const dep = 6 * 60 + rnd(14 * 60);
    const want = bruteEarliest(net, WK, a, b, dep);
    const r = Planner.plan(net, { date: WK, from: a, to: b, depart: Planner.fmtTime(dep), maxTransfers: null, walk: { enabled: false }, maxWaitMin: 100000, window: 24 * 60, results: 1000, minGainPerTransfer: 0 });
    const got = r.journeys.length ? Math.min(...r.journeys.filter(j => j.dep >= dep).map(j => j.arr)) : Infinity;
    if (want === Infinity) { assert.equal(got, Infinity, `${a}→${b}@${dep}`); }
    else { assert.equal(got, want, `${a}→${b}@${dep}`); }
    checked++;
  }
  assert.ok(checked > 100);
});

test('性能: 1 回の探索（Node）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00' });
  const per = (performance.now() - t0) / 20;
  console.log('plan() 平均', per.toFixed(1), 'ms');
  assert.ok(per < 200);
});

// ---- 合成データでの回帰試験（レビューで指摘された誤りの再発防止）----
function synth(order) {
  const files = {
    r1: { routes: [{ id: 'r1', name: 'r1', stops: ['A', 'B'], schedules: { weekday: [['8:20', '9:00'], ['8:25', '8:40']], weekend: [] } }] },
    r2: { routes: [{ id: 'r2', name: 'r2', stops: ['C', 'D'], schedules: { weekday: [['8:50', '9:10']], weekend: [] } }] },
  };
  const regular = {}, manifest = { regular: {}, special: {} };
  for (const k of order) {
    manifest.regular[k] = [{ file: k + '.json', valid_from: '2020-01-01', valid_until: null }];
    regular[k + '.json'] = files[k];
  }
  return Planner.createNetwork({
    manifest, holidays: [], regular, special: {},
    routes: { default_transfer_min: 5, transfers: [{ from: 'B', to: 'C', min: 3, walk: true }] },
  });
}

test('追い越し: 後発で先着する便に乗る経路を取り逃がさない', () => {
  const net = synth(['r1', 'r2']);
  const r = Planner.plan(net, { date: WK, from: 'A', to: 'B', depart: '08:00', minGainPerTransfer: 0, results: 10 });
  assert.equal(Math.min(...r.journeys.map(j => j.arr)), 8 * 60 + 40);
});

test('徒歩の乗換は路線の登録順に依存しない', () => {
  for (const order of [['r1', 'r2'], ['r2', 'r1']]) {
    const net = synth(order);
    const r = Planner.plan(net, { date: WK, from: 'A', to: 'D', depart: '08:00', minGainPerTransfer: 0 });
    assert.ok(r.journeys.length > 0, order.join());
    assert.ok(r.journeys[0].legs.some(l => l.type === 'walk' && l.minutes === 3));
    assert.equal(r.journeys[0].arrStr, '09:10');
  }
});

// 道のりの表（walk.json）: 座標のある 2 停留所の徒歩の分は，直線距離の近似ではなく道のり÷速さで決まる
function synthRoad(walkData) {
  const net = synth(['r1', 'r2']);
  net.stopsExtra = { stops: { B: { lat: 36.0, lon: 136.0 }, C: { lat: 36.0, lon: 136.0036 } }, links: [] };  // 直線約 320 m
  net.walkData = walkData;
  net.raw.routes = { default_transfer_min: 5, transfers: [] };
  return net;
}
test('徒歩: 道のりの表があれば道のり÷速さの分と根拠 road を返す', () => {
  const net = synthRoad({ pairs: [{ a: 'B', b: 'C', m: 640, straight: 320 }], unsnapped: [] });
  const w = Planner.plan(net, { date: WK, from: 'A', to: 'D', depart: '08:00', minGainPerTransfer: 0, walk: { maxMeters: 1200 } }).journeys[0].legs.find(l => l.type === 'walk');
  assert.equal(w.minutes, 8); assert.equal(w.basis, 'road'); assert.equal(w.meters, 640);
});
test('徒歩: 道のりの表にある組以外（道のりが上限超）は歩かず、表に無い停留所だけ直線の近似 approx', () => {
  const none = synthRoad({ pairs: [], unsnapped: [] });
  assert.equal(Planner.plan(none, { date: WK, from: 'A', to: 'D', depart: '08:00', walk: { maxMeters: 1200 } }).journeys.length, 0);
  const apx = synthRoad({ pairs: [], unsnapped: ['C'] });
  const w = Planner.plan(apx, { date: WK, from: 'A', to: 'D', depart: '08:00', walk: { maxMeters: 1200 } }).journeys[0].legs.find(l => l.type === 'walk');
  assert.equal(w.basis, 'approx');
});

test('徒歩を使わない設定では徒歩の乗換経路を返さない', () => {
  const net = synth(['r1', 'r2']);
  const r = Planner.plan(net, { date: WK, from: 'A', to: 'D', depart: '08:00', walk: { enabled: false } });
  assert.equal(r.journeys.length, 0);
});

test('運賃: JAIST→小松駅→金沢駅は 0+580 円、のみバス同士の乗継は 2 本目が無料', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  assert.ok(net.fares, 'fares.json が読まれる');
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00', results: 30, minGainPerTransfer: 0, priority: 'fare' });
  const viaKomatsu = r.journeys.find(j => j.legs.some(l => l.base === 'shuttle_komatsu') && j.legs.some(l => l.base === 'ir_ishikawa'));
  assert.ok(viaKomatsu);
  assert.equal(viaKomatsu.fare, 580);
  const n = Planner.plan(net, { date: WK, from: '辰口福祉会館', to: '岩本', depart: '08:00', results: 10 });
  for (const j of n.journeys) {
    const trips = j.legs.filter(l => l.type === 'trip');
    assert.ok(j.fare === (trips.length >= 2 && trips.every(l => l.base.startsWith('nomi_')) ? 100 : j.fare));
  }
});

test('データのバージョンがあれば読み込みの URL に ?v= が付き、無くても動く', async () => {
  const urls = [];
  const ver = JSON.parse(fs.readFileSync(BASE + 'route/version.json', 'utf8')).version;
  await Planner.load(BASE, async u => { urls.push(u); return readJson(u); });
  assert.ok(urls.filter(u => !/route\/version\.json$/.test(u)).every(u => u.endsWith('?v=' + ver)));
  const noVer = u => (u.endsWith('route/version.json') ? Promise.reject(new Error('404')) : readJson(u));
  const net = await Planner.load(BASE, noVer);
  assert.ok(net.raw.manifest);
});

test('listRoutes: 往復の系統が路線ごと 1 項目にまとまり、端から端へ重複なく並ぶ', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const routes = Planner.listRoutes(net, WK);
  assert.ok(!routes.some(r => /→/.test(r.name)), '方向の表記が残る');
  const ir = routes.find(r => r.name === 'IRいしかわ鉄道');
  assert.ok(ir);
  assert.equal(new Set(ir.stops).size, ir.stops.length);
  const ends = [ir.stops[0], ir.stops[ir.stops.length - 1]].sort();
  assert.deepEqual(ends, ['倶利伽羅駅', '大聖寺駅']);
  assert.ok(ir.stops.indexOf('津幡駅') > ir.stops.indexOf('金沢駅'));
  assert.equal(routes.filter(r => r.name === '北陸鉄道 石川線').length, 1);
  const all = new Set(Planner.listPlaces(net, WK));
  const cov = new Set(routes.flatMap(r => r.stops));
  assert.deepEqual([...all].filter(s => !cov.has(s)), []);
});

test('listLines: 路線ごとの停留所が重複なく並び、全停留所を覆う', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const lines = Planner.listLines(net, WK);
  assert.ok(lines.length >= 10);
  const all = new Set(Planner.listPlaces(net, WK));
  const covered = new Set();
  for (const l of lines) {
    assert.equal(new Set(l.stops).size, l.stops.length, l.name + ' に重複');
    l.stops.forEach(s => covered.add(s));
  }
  assert.deepEqual([...all].filter(s => !covered.has(s)), []);
  const tsurugi = lines.find(l => l.stops[0] === 'JAIST' || l.stops.includes('鶴来駅'));
  assert.ok(tsurugi);
});

test('運賃: 同じ IR の運賃区間を続けて乗るときは通しの運賃（加賀温泉駅 → 津幡駅 = 1130）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: '加賀温泉駅', to: '津幡駅', depart: '08:00', results: 10, minGainPerTransfer: 0 });
  const j = r.journeys.find(x => x.legs.filter(l => l.type === 'trip').every(l => l.base.startsWith('ir_')));
  assert.ok(j, 'IR だけの経路がある');
  assert.equal(j.fare, 1130);
});

test('0 件のときは原因を返す（終発後・探す幅の外・乗換上限・つながらない）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const late = Planner.plan(net, { date: WK, from: 'JAIST', to: '小松空港', depart: '20:00' });
  assert.equal(late.journeys.length, 0);
  assert.equal(late.reason, 'after-last');
  assert.ok(late.edge > 0 && late.edge < 20 * 60);
  const early = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '01:00' });
  assert.equal(early.reason, 'window');           // 3 時間の外だが始発はある
  assert.ok(early.journeys.length > 0 && early.widened);
  assert.ok(early.journeys.every(j => j.dep >= 60));
  const lim = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00', maxTransfers: 0 });
  assert.equal(lim.reason, 'limit');
  assert.ok(lim.needTransfers >= 1);
  const arr = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', arrive: '04:00' });
  assert.ok(['before-first', 'window'].includes(arr.reason));
});

test('全停留所が 1 つにつながる（徒歩なし・平日・土曜・日曜）', async () => {
  const net = await getNet();
  for (const d of [WK, WE, '2026-10-11']) {
    await net.ensureDate(d);
    const day = net.day(d), n = day.places.length, par = [...Array(n).keys()];
    const f = x => (par[x] === x ? x : (par[x] = f(par[x])));
    for (const p of day.patterns) for (const s of p.stops) par[f(s)] = f(p.stops[0]);
    assert.equal(new Set(par.map((_, i) => f(i))).size, 1, d + ' に孤立した停留所群がある');
  }
});

test('野々市駅: IR と北鉄は別の地点で、北鉄側の運賃・座標を持ち、乗換で結ばれない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const d = net.day(WK);
  assert.ok(d.placeIdx.has('野々市駅') && d.placeIdx.has('野々市駅（北鉄）'));
  const a = d.coords[d.placeIdx.get('野々市駅')], b = d.coords[d.placeIdx.get('野々市駅（北鉄）')];
  assert.ok(a && b && Math.abs(a.lon - b.lon) > 0.01, '座標が別');
  const r = Planner.plan(net, { date: WK, from: '野々市駅（北鉄）', to: '野町駅', depart: '08:00', walk: { enabled: false } });
  assert.ok(r.journeys.length > 0);
  for (const j of r.journeys) {
    assert.ok(j.legs.every(l => l.base === 'ishikawa_line'), '石川線だけ');
    assert.ok(typeof j.fare === 'number' && j.fare > 0, '運賃あり');
  }
  const ir = Planner.plan(net, { date: WK, from: '野々市駅', to: '金沢駅', depart: '08:00', walk: { enabled: false } });
  assert.ok(ir.journeys.length > 0 && ir.journeys.every(j => j.legs.every(l => l.base === 'ir_ishikawa')), 'IR の野々市駅は IR だけ');
});

// ---- 経路検索ページ: 時刻を指定せず 1 日分を一覧にする（route.js の呼び方）----
test('1 日の一覧: 00:00 起点・window 2000 で全出発が昇順に並び、探索は 2 秒未満', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const t0 = performance.now();
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '00:00', window: 2000, results: 1000, maxTransfers: 3, maxWaitMin: 120, minGainPerTransfer: 3 });
  const ms = performance.now() - t0;
  console.log('1 日一覧', r.journeys.length, '件', ms.toFixed(0), 'ms');
  assert.ok(r.journeys.length >= 10);
  assert.equal(r.count, r.journeys.length);
  const deps = r.journeys.map(j => j.dep);
  assert.ok(Math.min(...deps) < 8 * 60 && Math.max(...deps) > 17 * 60);
  const part = Planner.plan(net, { date: WK, from: 'JAIST', to: '金沢駅', depart: '08:00', results: 1000, maxTransfers: 3 });
  assert.ok(part.journeys.every(j => r.journeys.some(x => x.dep === j.dep && x.arr === j.arr)), '時刻指定の候補は 1 日一覧に含まれる');
  assert.ok(ms < 2000);
});

test('出発地の徒歩: JAIST → 能美根上駅 で、隣の先端大学から乗る経路が端点・根拠つきで出る', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: 'JAIST', to: '能美根上駅', depart: '00:00', window: 2000, results: 1000 });
  const j = r.journeys.find(x => x.legs[0].type === 'walk' && x.legs[0].to === '先端大学');
  assert.ok(j, '先端大学から乗る経路');
  assert.equal(j.legs[0].from, 'JAIST');
  assert.ok(j.legs[0].basis, '徒歩の根拠');
  assert.ok(j.legs[0].minutes > 0);
  assert.equal(j.dep, j.legs[0].dep);
  // 出発前の待ちを除いた乗換の待ちは短い（以前は 53 分待ちの経路が出ていた）
  assert.ok(Math.max(...r.journeys.map(x => x.wait)) < 53);
});

test('到着地の徒歩: 到着地の隣の停留所で降りて歩く経路の端点は実際の停留所名', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: '能美根上駅', to: 'JAIST', depart: '00:00', window: 2000, results: 1000 });
  const j = r.journeys.find(x => x.legs[x.legs.length - 1].type === 'walk');
  assert.ok(j, '最後に歩く経路');
  const last = j.legs[j.legs.length - 1];
  assert.equal(last.to, 'JAIST');
  assert.notEqual(last.from, 'JAIST');
  assert.ok(last.basis);
});

test('乗換の足切り: 離れた時刻の直通と比べて経路を除かない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = { date: WK, from: '先端大学前', to: '能美警察署前', depart: '00:00', window: 2000, results: 1000 };
  const on = Planner.plan(net, q).journeys, off = Planner.plan(net, Object.assign({}, q, { minGainPerTransfer: 0 })).journeys;
  // 乗換あり（昼）と直通（夕方）が 60 分以上離れているとき，乗換ありを除かない
  for (const j of off.filter(x => x.transfers > 0)) {
    const rival = off.find(x => x.transfers < j.transfers && x.dep >= j.dep && x.arr <= j.arr + 3 * (j.transfers - x.transfers));
    if (!rival) assert.ok(on.some(x => x.dep === j.dep && x.arr === j.arr), 'kept ' + j.depStr);
  }
});

test('乗換の選び直し: 乗換の停留所から後の便を選ぶと、前半はそのまま・待ちと運賃が結合後に計算し直される', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = { date: WK, from: 'JAIST', to: '金沢駅', depart: '00:00', window: 2000, results: 1000, maxTransfers: 3 };
  const j = Planner.plan(net, q).journeys.find(x => x.transfers === 1 && x.legs.length === 2);
  assert.ok(j, '乗換 1 回の経路');
  const alts = Planner.alternatives(net, q, j, 0, 5);
  assert.ok(alts.length >= 1 && alts.length <= 5);
  for (const a of alts) {
    assert.deepEqual(a.legs[0], j.legs[0]);
    assert.ok(a.legs[1].dep >= j.legs[0].arr + 1, '乗換の最小時間');
    assert.equal(a.dep, j.dep);
    assert.equal(a.transfers, 1);
    assert.equal(a.wait, a.legs[1].dep - a.legs[0].arr);
  }
  assert.ok(alts.some(a => a.same), '元の経路が候補に含まれる');
  // 乗換の上限を使い切っているときは乗換を増やす候補を出さない
  const alts0 = Planner.alternatives(net, Object.assign({}, q, { maxTransfers: 1 }), j, 0, 5);
  for (const a of alts0) assert.ok(a.transfers <= 1);
  assert.deepEqual(Planner.alternatives(net, Object.assign({}, q, { maxTransfers: 0 }), j, 0, 5), []);
  // 探す幅（第 7 引数）を 1 日にすると，既定の 3 時間より後の便も出る（詳細ページの便の一覧．2026-12-09）
  const day = Planner.alternatives(net, q, j, 0, 200, 0, 1500);
  const ride = a => a.legs[1].dep;
  assert.ok(day.length > alts.length && day.every(a => ride(a) >= j.legs[0].arr), day.length + ' 本');
  assert.ok(Math.max(...day.map(ride)) > j.legs[0].arr + 180, '3 時間より後の便');
});

test('乗換の選び直し: 乗換回数の上限を省略しても既定値（3 回）を超えない・並べ替えは plan と同じ', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = { date: WK, from: 'JAIST', to: '金沢駅', depart: '00:00', window: 2000, results: 1000 };
  const j = Planner.plan(net, q).journeys.find(x => x.transfers === 1 && x.legs.length === 2);
  for (const a of Planner.alternatives(net, q, j, 0, 20)) assert.ok(a.transfers <= 3);
  const list = Planner.plan(net, q).journeys.slice().reverse();
  Planner.sortJourneys(list, 'time', false);
  assert.deepEqual(list.map(x => x.arr), list.map(x => x.arr).slice().sort((a, b) => a - b));
});

test('乗換の選び直し: 徒歩の乗換の後の便は、徒歩の余裕を空けて乗れる便だけ', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = { date: WK, from: 'JAIST', to: '能美根上駅', depart: '00:00', window: 2000, results: 1000 };
  const j = Planner.plan(net, q).journeys.find(x => x.legs[0].type === 'walk' && x.legs.length === 2);
  // 出発側の徒歩を含む経路の選び直しは，乗車 1 回の経路では候補を返さない（降りた先が到着地）
  assert.deepEqual(Planner.alternatives(net, q, j, 1, 5), []);
  const k = Planner.plan(net, Object.assign({}, q, { to: '金沢駅' })).journeys.find(x => x.legs.some(l => l.type === 'walk' && l.from === '新西金沢駅'));
  if (k) {
    const idx = k.legs.findIndex(l => l.type === 'trip' && k.legs[k.legs.indexOf(l) + 1] && k.legs[k.legs.indexOf(l) + 1].type === 'walk');
    for (const a of Planner.alternatives(net, Object.assign({}, q, { to: '金沢駅' }), k, idx, 5)) {
      for (let i = idx + 1; i < a.legs.length; i++) assert.ok(a.legs[i].dep >= a.legs[i - 1].arr, 'gap');
    }
  }
});

test('到着地の徒歩: 片方向だけの接続でも、隣の停留所→到着地の向きで探す', () => {
  const walks = [[{ q: 1, walk: 3, basis: 'fixed', meters: null }], []];   // 停留所 0→1 の接続だけ
  const dst = [{ p: 1, walk: 0 }], src = [{ p: 0, walk: 0 }];
  Planner._addNeighbors(dst, walks, true);
  Planner._addNeighbors(src, walks, false);
  assert.deepEqual(dst.map(x => x.p), [1, 0]);   // 到着地 1 へは 0 で降りて歩ける
  assert.equal(dst[1].via.p, 1);
  assert.deepEqual(src.map(x => x.p), [0, 1]);   // 出発地 0 からは 1 へ歩ける
  const dst0 = [{ p: 0, walk: 0 }];
  Planner._addNeighbors(dst0, walks, true);
  assert.deepEqual(dst0.map(x => x.p), [0]);     // 1→0 の接続は無いため，到着地 0 には足さない
});

test('遠い地点: 徒歩 15 分以内に停留所が無い座標は nearMaxMin: 30 で候補が見つかり、50 分の地点は見つからない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = to => ({ date: WK, from: 'JAIST', to, depart: '00:00', window: 2000, results: 1000 });
  const uogashi = { lat: 36.5626256, lon: 136.6203741 };   // JAIST MAP のピン「魚がし食堂東力店」（西金沢駅まで直線 約 1050 m）
  assert.equal(Planner.plan(net, q(uogashi)).error, 'unknown-place');
  const r = Planner.plan(net, Object.assign(q(uogashi), { nearMaxMin: 30 }));
  assert.ok(r.journeys.length > 0);
  const last = r.journeys[0].legs[r.journeys[0].legs.length - 1];
  assert.equal(last.type, 'walk'); assert.equal(last.to, '目的地');
  assert.ok(last.minutes > 15 && last.minutes <= 30, 'minutes ' + last.minutes);
  const gyunyu = { lat: 36.481909, lon: 136.577027 };   // JAIST MAP のピン「牛乳村夢番地」（三ツ口まで直線 約 3.1 km）
  assert.equal(Planner.plan(net, Object.assign(q(gyunyu), { nearMaxMin: 30 })).error, 'unknown-place');
});

test('歩くだけ: 上限の分以内なら所要を返し、上限 0・上限超・同じ停留所では返さない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const jaist = { lat: 36.4442912, lon: 136.5924337 }, yasuragi = { lat: 36.4449653, lon: 136.589964 };   // JAIST MAP のピン（直線 約 233 m）
  const w = Planner.walkOnly(net, { date: WK, from: jaist, to: yasuragi, walkOnlyMaxMin: 20 });
  assert.deepEqual(w, { minutes: 4, meters: 303, basis: 'approx' });   // 233 m × 1.3 ÷ 分速 80 m
  assert.equal(Planner.walkOnly(net, { date: WK, from: jaist, to: yasuragi, walkOnlyMaxMin: 0 }), null);
  assert.equal(Planner.walkOnly(net, { date: WK, from: jaist, to: yasuragi, walkOnlyMaxMin: 3 }), null);
  assert.equal(Planner.walkOnly(net, { date: WK, from: 'JAIST', to: '金沢駅', walkOnlyMaxMin: 30 }), null);
  assert.equal(Planner.walkOnly(net, { date: WK, from: 'JAIST', to: 'JAIST', walkOnlyMaxMin: 30 }), null);
  const s = Planner.walkOnly(net, { date: WK, from: 'JAIST', to: '先端大学', walkOnlyMaxMin: 30 });   // 停留所どうしは道のりの表を使う
  assert.equal(s.basis, 'road'); assert.ok(s.minutes <= 10);
});

// 2026-12-08 の高速化: 乗る便を二分探索で引く（firstTripFrom）．便の全件をなめる元の方法と，全系統・全位置・全時刻で同じ便を返す
test('乗る便の二分探索は、全件をなめる方法と同じ便を返す', async () => {
  const net = await getNet();
  for (const d of [WK, WE]) {
    await net.ensureDate(d);
    const day = net.day(d);
    let n = 0;
    for (const pat of day.patterns) for (let i = 0; i < pat.stops.length; i++) {
      const ts = new Set([-1, 1e9]);
      for (const tr of pat.trips) if (tr[i] !== null) { ts.add(tr[i] - 1); ts.add(tr[i]); ts.add(tr[i] + 1); }
      for (const r of ts) {
        let bt = null, bd = Infinity;
        for (const tr of pat.trips) { const x = tr[i]; if (x === null || x < r) continue; if (x < bd) { bd = x; bt = tr; } }
        assert.strictEqual(Planner._firstTripFrom(pat, i, r), bt);
        n++;
      }
    }
    assert.ok(n > 1000);
  }
});

test('複数の日を同時に読み込んでも、同じファイルは 1 回だけ取得する', async () => {
  const count = new Map();
  const net = await Planner.load(BASE, async url => { count.set(url, (count.get(url) || 0) + 1); return readJson(url); });
  const days = [];
  for (let i = 0; i < 15; i++) days.push(new Date(Date.UTC(2026, 9, 3 + i)).toISOString().slice(0, 10));
  await Promise.all(days.map(d => net.ensureDate(d)));
  const twice = [...count].filter(([, c]) => c > 1).map(([u]) => u);
  assert.deepStrictEqual(twice, []);
  assert.ok([...count.keys()].some(u => u.includes('/regular/')));
});

// 便をずらす（2026-12-08）: 降りた停留所で過ごす時間 shiftMin を指定すると，次に乗る便はその時間の後
test('便をずらす: 過ごす時間の後に乗る便だけを出し、0 は指定しないときと同じ', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const q = { date: WK, from: 'JAIST', to: '金沢駅', depart: '00:00', window: 2000, results: 1000, maxTransfers: 3 };
  const j = Planner.plan(net, q).journeys.find(x => x.transfers >= 1 && x.legs[0].type === 'trip' && x.dep < 12 * 60);
  assert.ok(j, '朝の乗換のある経路');
  const sig = a => a.legs.map(l => l.type + (l.routeId || '') + l.dep + '>' + l.to).join('/');
  assert.deepStrictEqual(Planner.alternatives(net, q, j, 0, 3, 0).map(sig), Planner.alternatives(net, q, j, 0, 3).map(sig));
  for (const s of [15, 60, 180]) {
    const alts = Planner.alternatives(net, q, j, 0, 3, s);
    assert.ok(alts.length > 0, s + ' 分ずらした便がある');
    for (const a of alts) {
      const next = a.legs.slice(1).find(l => l.type === 'trip');
      const firstMove = a.legs[1];
      assert.ok(firstMove.dep >= j.legs[0].arr + s, `${s} 分ずらすと ${Planner.fmtTime(j.legs[0].arr + s)} 以降に動く（${Planner.fmtTime(firstMove.dep)}）`);
      assert.ok(next.dep >= j.legs[0].arr + s);
      assert.deepEqual(a.legs[0], j.legs[0]);
    }
  }
});

// 安い順・待ち時間順・乗車時間順は，出発・到着・乗換に加えてその値でも他に劣る候補を残さない
// （2026-12-08 までは JAIST → 能美根上駅の安い順の 55 件のうち 26 件が，時間・乗換・運賃のすべてで他に劣っていた）
test('重視する条件の値を加えた 4 点で他に劣る候補を一覧に残さない', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  const val = { fare: j => (j.fare === null ? Infinity : j.fare), wait: j => j.wait, ride: j => j.ride, time: () => 0 };
  for (const [from, to] of [['JAIST', '能美根上駅'], ['JAIST', '金沢駅']]) {
    const counts = {};
    for (const priority of ['time', 'fare', 'wait', 'ride']) {
      const r = Planner.plan(net, { date: WK, from, to, depart: '06:00', window: 18 * 60, results: 1000, priority });
      const v = val[priority];
      for (const a of r.journeys) {
        const b = r.journeys.find(x => x !== a && x.dep >= a.dep && x.arr <= a.arr && x.transfers <= a.transfers && v(x) <= v(a)
          && (x.dep > a.dep || x.arr < a.arr || x.transfers < a.transfers || v(x) < v(a)));
        assert.ok(!b, `${from}→${to} ${priority}: ${a.depStr}→${a.arrStr}（乗換 ${a.transfers}）が ${b && b.depStr}→${b && b.arrStr} に劣る`);
      }
      counts[priority] = r.journeys.length;
    }
    // 安い順は早い順に「遅いが安い経路」を加えた程度の件数になる（すべてで劣る候補が残ると 2 倍近くになる）
    assert.ok(counts.fare <= counts.time * 1.3, `${from}→${to}: 早い順 ${counts.time} 件、安い順 ${counts.fare} 件`);
  }
});

test('一度通った停留所へ別の便で戻る経路を返さない（待ちの上限を避けて先へ乗って戻る経路など）', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  // 区間ごとの停留所（乗換の停留所は前の区間の最後と次の区間の最初で 1 回と数える）
  const revisit = j => {
    const seen = new Set();
    for (const l of j.legs) {
      const names = l.type === 'trip' ? l.stops.map(s => s.name) : [l.from, l.to];
      const again = names.slice(1).find(n => seen.has(n));
      if (again) return again;
      names.forEach(n => seen.add(n));
    }
    return null;
  };
  let n = 0;
  for (const [from, to] of [['G-Hills前', '粟津駅'], ['JAIST', '金沢駅'], ['JAIST', '小松駅'], ['辰口福祉会館', '能美根上駅'], ['野々市工大前駅', '小松駅']]) {
    for (const maxWaitMin of [20, 40, 120]) {
      const r = Planner.plan(net, { date: WK, from, to, depart: '05:00', window: 19 * 60, results: 1000, maxWaitMin });
      for (const j of r.journeys) {
        n++;
        const p = revisit(j);
        assert.ok(!p, `${from}→${to}（待ち ${maxWaitMin} 分まで）${j.depStr}→${j.arrStr} が ${p} を 2 回通る`);
      }
    }
  }
  assert.ok(n > 100, `調べた経路 ${n} 件`);
});

test('乗換の待ちは着いた時刻から数え、上限を超える待ちの経路を返さない', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  const longest = j => j.legs.reduce((m, l, i) => (i ? Math.max(m, l.dep - j.legs[i - 1].arr) : m), 0);
  for (const [from, to] of [['JAIST', '金沢駅'], ['金沢駅', 'JAIST']]) {
    const r = Planner.plan(net, { date: WK, from, to, depart: '00:00', window: 2000, results: 1000, maxWaitMin: 20 });
    assert.ok(r.journeys.length > 10, `${from}→${to} ${r.journeys.length} 件`);
    for (const j of r.journeys) assert.ok(longest(j) <= 20, `${from}→${to} ${j.depStr}→${j.arrStr} の待ち ${longest(j)} 分`);
  }
});

test('経路が無い原因が待ちの上限なら needWait を返し、乗換の回数を求めない', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  const r = Planner.plan(net, { date: WK, from: '能美根上駅', to: '末寺', depart: '00:00', window: 2000, results: 1000, maxTransfers: 3, maxWaitMin: 20 });
  assert.strictEqual(r.reason, 'limit');
  assert.strictEqual(r.needTransfers, null);
  assert.ok(r.needWait > 20, `needWait ${r.needWait}`);
  assert.strictEqual(r.needBoth, false);
});

test('出発地と到着地が同じなら探さずに same-place を返す', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  for (const [from, to] of [['JAIST', 'JAIST'], ['金沢駅', '金沢駅'], [{ lat: 36.44, lon: 136.59 }, { lat: 36.44, lon: 136.59 }]]) {
    const r = Planner.plan(net, { date: WK, from, to, depart: '08:00' });
    assert.strictEqual(r.error, 'same-place', JSON.stringify(from));
    assert.strictEqual(r.journeys.length, 0);
  }
});

test('0 時を過ぎてから出る便はその日の 24 時以降として扱い、12 時間未満で戻る時刻の誤記は欠けにする', async () => {
  const net = await getNet();
  await net.ensureDate(WK);
  const k = Planner.plan(net, { date: WK, from: '倶利伽羅駅', to: '金沢駅', depart: '23:50', window: 180 });
  assert.ok(k.journeys.some(j => j.dep === 24 * 60 + 13), k.journeys.map(j => j.dep).join(','));
  // のみバスの公式の時刻表の誤記（6:49・7:50・6:52）の便は，6:31 発・6:52 着の便として残す
  const n = Planner.plan(net, { date: WK, from: '先端大学', to: '地域共生交流館前', depart: '06:00', window: 120 });
  assert.ok(n.journeys.some(j => j.depStr === '06:31' && j.arrStr === '06:52'), n.journeys.map(j => j.depStr + '→' + j.arrStr).join(' '));
  for (const day of Object.values(net.days)) {
    for (const pat of day.patterns) for (const tr of pat.trips) {
      const v = tr.filter(x => x !== null);
      v.forEach((x, i) => assert.ok(i === 0 || x >= v[i - 1], `${pat.routeId || ''} の便の時刻が戻る`));
      assert.ok(v[v.length - 1] - v[0] < 6 * 60, `${pat.routeId || ''} の便が 6 時間以上かかる`);
    }
  }
});

test('取得に失敗したファイルを飛ばして組んだ日は覚えず、取り直した後は全部のファイルで組む', async () => {
  const files = new Set();
  let fail = true;
  const fj = async url => {
    const f = url.split('?')[0];
    if (fail && /\/regular\/ir_/.test(f)) throw new Error('fail ' + f);
    files.add(f);
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  };
  const net = await Planner.load(BASE, fj);
  await net.fetchDate(WK).catch(() => {});
  const partial = net.day(WK);
  fail = false;
  const full = await net.ensureDate(WK);
  assert.notStrictEqual(partial, full);
  assert.ok(full.patterns.length > partial.patterns.length, `${partial.patterns.length} → ${full.patterns.length}`);
  assert.strictEqual(net.day(WK), full);
});

test('全便運休の日（2027-01-01 のシャトルとのみバス）も JAIST を停留所として扱い，運休の便を使わない', async () => {
  const net = await getNet(); const D = '2027-01-01'; await net.ensureDate(D);
  const day = net.day(D);
  assert.ok(day.placeIdx.has('JAIST'));
  assert.deepStrictEqual(day.suspended.slice().sort(), ['JAISTシャトル', 'のみバス']);   // 全路線が運休の事業者は名前だけにまとめる
  for (const to of ['鶴来駅', '小松駅', '金沢駅']) {
    const r = Planner.plan(net, { date: D, from: 'JAIST', to, depart: '08:00' });
    assert.notStrictEqual(r.error, 'unknown-place', to);
    for (const j of r.journeys) for (const l of j.legs) if (l.type === 'trip') assert.ok(!/^(komatsu|tsurugi|nomi)_/.test(l.routeId), to + ' ' + l.routeId);
  }
  // 1/3 はのみバスだけが運休．シャトルは特別ダイヤで走る
  await net.ensureDate('2027-01-03');
  assert.deepStrictEqual(net.day('2027-01-03').suspended, ['のみバス']);
  // 経路が無いときは運休の名前を返す
  const none = Planner.plan(net, { date: D, from: 'JAIST', to: '金沢駅', depart: '08:00' });
  assert.strictEqual(none.journeys.length, 0);
  // 通常の日は運休の路線が無い
  await net.ensureDate('2027-01-04');
  assert.deepStrictEqual(net.day('2027-01-04').suspended, []);
});

test('全便運休の日の座標からの検索: 運休の停留所を候補に入れず，近くの運行中の駅から探す', async () => {
  const net = await getNet(); const D = '2027-01-01'; await net.ensureDate(D);
  const day = net.day(D), at = n => net.stopsExtra.stops[n];
  // 能美根上駅の近く（のみバスの停留所が 5 か所以上ある）から金沢駅へ行ける
  const near = { lat: at('根上郵便局').lat, lon: at('根上郵便局').lon };
  const r = Planner.plan(net, { date: D, from: near, to: '金沢駅', depart: '08:00', nearMaxMin: 30 });
  assert.ok(!r.error && r.journeys.length > 0);
  assert.strictEqual(r.journeys[0].legs.find(l => l.type === 'trip').from, '能美根上駅');
  // 運休の停留所しか近くに無い地点は，指定したときだけ候補にする
  const jaist = { lat: at('JAIST').lat, lon: at('JAIST').lon };
  assert.strictEqual(Planner.plan(net, { date: D, from: jaist, to: '金沢駅', depart: '08:00' }).error, 'unknown-place');
  const s = Planner.plan(net, { date: D, from: jaist, to: '金沢駅', depart: '08:00', suspendedStops: true });
  assert.strictEqual(s.reason, 'unconnected');
  assert.deepStrictEqual(s.suspended.slice().sort(), ['JAISTシャトル', 'のみバス']);
  assert.ok(day.byPlace[day.placeIdx.get('JAIST')].length === 0);
});
