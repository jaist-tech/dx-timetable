// 経路検索の一覧と詳細ページの共通部分（public/js/route-common.js）の試験: node --test tests/route-common.test.js
// 詳細ページは URL の検索条件で探し直して同じ経路を取り出すため，URL の変換と経路の取り出しが崩れないことを確かめる．
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const Planner = require('../public/js/planner.js');
const RC = require('../public/js/route-common.js');

const BASE = path.join(__dirname, '..', 'public', 'data') + '/';
const readJson = async url => JSON.parse(fs.readFileSync(url.split('?')[0], 'utf8'));
let netP;
const getNet = () => (netP = netP || Planner.load(BASE, readJson));
const WK = '2026-10-09'; // 金

const st = o => Object.assign({}, RC.DEFAULTS, { from: 'JAIST', to: '金沢駅', date: WK }, o);

test('URL の変換: 既定の値は省き，戻すと同じ条件になる', () => {
  assert.strictEqual(RC.toParams(st()), 'from=JAIST&to=%E9%87%91%E6%B2%A2%E9%A7%85&date=2026-10-09');
  const s = st({ from: '36.45,136.59', fromName: '若竹', mode: 'arrive', time: '9:30', prio: 'fare', maxtr: 'unlimited',
    maxwait: '60', speed: '100', walkonly: '0', gain: false });
  const back = RC.fromParams(RC.toParams(s, 'a@1>b/c@2>d'));
  assert.deepStrictEqual(back.state, s);
  assert.strictEqual(back.sig, 'a@1>b/c@2>d');
});

test('URL の変換: 形の違う値は既定に戻し，表示名の制御文字を除いて 60 字で切る', () => {
  const { state, sig } = RC.fromParams('from=JAIST&to=x&date=2026/10/09&mode=fly&time=9時&prio=zzz&maxtr=-1&speed=9&fromName=' +
    encodeURIComponent('\u0007' + 'あ'.repeat(70)));
  assert.strictEqual(state.date, '');
  assert.strictEqual(state.mode, 'depart');
  assert.strictEqual(state.time, '');
  assert.strictEqual(state.prio, 'time');
  assert.strictEqual(state.maxtr, '3');
  assert.strictEqual(state.speed, '80');
  assert.strictEqual(state.fromName, 'あ'.repeat(60));
  assert.strictEqual(sig, '');
});

test('経路の取り出し: 一覧の経路は sig から同じ経路が出る', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const { q, r } = RC.plan(Planner, net, st(), 'JAIST', '金沢駅');
  assert.ok(r.journeys.length > 3);
  for (const j of r.journeys.slice(0, 20)) {
    const got = RC.findJourney(Planner, net, q, r.journeys, RC.sigOf(j.legs));
    assert.ok(got, 'found ' + j.depStr);
    assert.strictEqual(RC.sigOf(got.legs), RC.sigOf(j.legs));
  }
});

test('経路の取り出し: 後の便で選び直した経路も sig から作り直せる', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const { q, r } = RC.plan(Planner, net, st(), 'JAIST', '金沢駅');
  const j = r.journeys.find(x => x.transfers === 1 && x.legs.length === 2);
  assert.ok(j, '乗換 1 回の経路');
  const listed = new Set(r.journeys.map(x => RC.sigOf(x.legs)));
  const alts = Planner.alternatives(net, q, j, 0, 10).filter(a => !a.same);
  assert.ok(alts.length > 0, '後の便がある');
  for (const a of alts) {
    const sig = RC.sigOf(a.legs);
    const got = RC.findJourney(Planner, net, q, r.journeys, sig);
    assert.ok(got, 'alt ' + sig + (listed.has(sig) ? '（一覧にもある）' : ''));
    assert.strictEqual(RC.sigOf(got.legs), sig);
    assert.strictEqual(got.arr, a.arr);
  }
});

test('経路の取り出し: 無い便・空の sig は null', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const { q, r } = RC.plan(Planner, net, st(), 'JAIST', '金沢駅');
  assert.strictEqual(RC.findJourney(Planner, net, q, r.journeys, 'no_route@1>どこか'), null);
  assert.strictEqual(RC.findJourney(Planner, net, q, r.journeys, ''), null);
});

test('探索の条件: 到着の指定は時刻まで，それ以外はその日の全出発', () => {
  const a = RC.makeQuery(st({ mode: 'arrive', time: '9:30' }), 'JAIST', '金沢駅');
  assert.strictEqual(a.arrive, '9:30');
  assert.strictEqual(a.depart, undefined);
  const d = RC.makeQuery(st({ maxtr: 'unlimited', gain: false }), 'JAIST', '金沢駅');
  assert.deepStrictEqual([d.depart, d.window, d.maxTransfers, d.minGainPerTransfer, d.nearMaxMin], ['00:00', 2000, null, 0, RC.NEAR_MIN]);
});

test('一覧のページ: 最初に開くページは指定の時刻以降の最初の経路，始発・終電は印の経路のページ', () => {
  const P = RC.PAGE_SIZE;
  assert.strictEqual(P, 5);
  const q = o => Object.assign({ mode: 'depart', priority: 'time', ref: null, nextIdx: -1, edgeIdx: -1 }, o);
  assert.strictEqual(RC.initialPage(37, q()), 0);                                   // 時刻の指定なし（今日以外）
  assert.strictEqual(RC.initialPage(37, q({ ref: 600, nextIdx: 4 })), 0);
  assert.strictEqual(RC.initialPage(37, q({ ref: 600, nextIdx: 5 })), 1);
  assert.strictEqual(RC.initialPage(37, q({ ref: 600, nextIdx: 36 })), 7);
  assert.strictEqual(RC.initialPage(37, q({ ref: 1400, nextIdx: -1 })), 7);         // 全部過ぎていれば最後のページ
  assert.strictEqual(RC.initialPage(37, q({ ref: 600, nextIdx: 12, priority: 'fare' })), 0);   // 到着時刻順以外は 1 ページ目
  assert.strictEqual(RC.initialPage(37, q({ mode: 'last', edgeIdx: 36 })), 7);
  assert.strictEqual(RC.initialPage(37, q({ mode: 'first', edgeIdx: 0 })), 0);
  assert.strictEqual(RC.initialPage(37, q({ mode: 'last', edgeIdx: 2, priority: 'fare' })), 0);
  assert.strictEqual(RC.initialPage(5, q({ ref: 600, nextIdx: 4 })), 0);
  assert.strictEqual(RC.initialPage(0, q({ ref: 600 })), 0);
});
