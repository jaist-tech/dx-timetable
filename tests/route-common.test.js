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

test('URL の変換: 既定の値は省き、戻すと同じ条件になる', () => {
  assert.strictEqual(RC.toParams(st()), 'from=JAIST&to=%E9%87%91%E6%B2%A2%E9%A7%85&date=2026-10-09');
  const s = st({ from: '36.45,136.59', fromName: '若竹', mode: 'arrive', time: '9:30', prio: 'fare', maxtr: 'unlimited',
    maxwait: '20', speed: '100', walkonly: '0', gain: false });
  const back = RC.fromParams(RC.toParams(s, 'a@1>b/c@2>d'));
  assert.deepStrictEqual(back.state, s);
  assert.strictEqual(back.sig, 'a@1>b/c@2>d');
});

test('URL の変換: 形の違う値は既定に戻し、表示名の制御文字を除いて 60 字で切る', () => {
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

test('探索の条件: 到着の指定は時刻まで、それ以外はその日の全出発', () => {
  const a = RC.makeQuery(st({ mode: 'arrive', time: '9:30' }), 'JAIST', '金沢駅');
  assert.strictEqual(a.arrive, '9:30');
  assert.strictEqual(a.depart, undefined);
  const d = RC.makeQuery(st({ maxtr: 'unlimited', gain: false }), 'JAIST', '金沢駅');
  assert.deepStrictEqual([d.depart, d.window, d.maxTransfers, d.minGainPerTransfer, d.nearMaxMin], ['00:00', 2000, null, 0, RC.NEAR_MIN]);
});

test('一覧のページ: 過ぎた経路とこれから出る経路を別のページに分け、これから出る最初のページを開く（表示順によらない）', () => {
  assert.strictEqual(RC.PAGE_SIZE, 5);
  // 乗換回数順のように出発の時刻と並びが一致しない一覧（dep は分）
  const js = [700, 500, 720, 510, 520, 730, 530, 540, 740, 550, 560, 750].map((dep, i) => ({ dep, id: i }));
  const p = RC.paginate(js, { mode: 'depart', priority: 'transfers', ref: 600 });
  const past = p.journeys.slice(0, 7), up = p.journeys.slice(7);
  assert.ok(past.every(j => j.dep < 600) && up.every(j => j.dep >= 600));
  assert.deepStrictEqual(up.map(j => j.id), [0, 2, 5, 8, 11]);          // それぞれの中は表示順のまま
  assert.deepStrictEqual(p.pages, [[0, 5], [5, 7], [7, 12]]);            // 過ぎた経路の最後のページは 5 件に満たなくてよい
  assert.strictEqual(p.start, 2);
  assert.strictEqual(p.nextIdx, 7);
  const opened = p.journeys.slice(...p.pages[p.start]);
  assert.ok(opened.every(j => j.dep >= 600), '開いたページに過ぎた経路が無い');
  // 全部過ぎていれば最後のページ，全部これからなら 1 ページ目
  const all = RC.paginate(js, { mode: 'depart', priority: 'time', ref: 900 });
  assert.deepStrictEqual([all.start, all.nextIdx, all.pages.length], [2, -1, 3]);
  const none = RC.paginate(js, { mode: 'depart', priority: 'time', ref: 0 });
  assert.deepStrictEqual([none.start, none.nextIdx, none.pages.length], [0, 0, 3]);
  // 時刻の指定が無ければ表示順のまま．終電は印の経路のページ
  const last = RC.paginate(js, { mode: 'last', priority: 'time', ref: null, edgeIdx: 11 });
  assert.deepStrictEqual([last.journeys.map(j => j.id).join(), last.start], [js.map(j => j.id).join(), 2]);
  assert.strictEqual(RC.paginate(js, { mode: 'depart', priority: 'time' }).start, 0);
  assert.deepStrictEqual(RC.paginate([], { mode: 'depart', ref: 600 }).pages, [[0, 0]]);
});

test('一覧のページ: 安・楽などは表示順で 5 件ずつに分けた後、各ページの中を出発の時刻順に並べる（早はそのまま）', () => {
  // 安い順に並んだ一覧（fare の昇順）．19:58 発が最も安い
  const js = [[1198, 320], [735, 370], [795, 370], [855, 370], [975, 370], [1035, 370], [1095, 370], [1153, 1310]]
    .map(([dep, fare], i) => ({ dep, arr: dep + 60, fare, id: i }));
  const p = RC.paginate(js, { mode: 'depart', priority: 'fare', ref: 731 });
  assert.deepStrictEqual(p.pages, [[0, 5], [5, 8]]);
  // 1 ページ目は最も安い 5 件で，中は時刻順（19:58 発は 5 件目）．2 ページ目も時刻順
  assert.deepStrictEqual(p.journeys.map(j => j.id), [1, 2, 3, 4, 0, 5, 6, 7]);
  assert.strictEqual(p.bestIdx, 4);
  // 時刻の指定が無い日（印は最上位の経路に付く）と，終電の印の位置
  const q = RC.paginate(js, { mode: 'last', priority: 'fare', ref: null, edgeIdx: 0 });
  assert.deepStrictEqual([q.start, q.edgeIdx, q.journeys[q.edgeIdx].id], [0, 4, 0]);
  // 早は表示順のまま
  const t = RC.paginate(js, { mode: 'depart', priority: 'time', ref: 731 });
  assert.deepStrictEqual([t.journeys.map(j => j.id).join(), t.bestIdx], [js.map(j => j.id).join(), 0]);
  // 過ぎた経路のページも中は時刻順
  const r = RC.paginate(js, { mode: 'depart', priority: 'fare', ref: 1000 });
  assert.deepStrictEqual(r.journeys.slice(0, r.nextIdx).map(j => j.dep), [735, 795, 855, 975]);
});

const StopIcons = require('../public/js/stop-icons.js');
const pick = n => ({ name: n.name, kinds: n.kinds.join('+'), line: n.line, lab: n.lab, subs: n.subs.map(s => s.type + (s.type === 'alt' ? s.leg : '')).join(','), dep: n.dep !== null });

test('時刻の並び: 小松駅でバスから電車に乗り換えると、バス停と駅を 2 つの点にし、間を徒歩の線でつなぐ（2026-12-09）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const { r } = RC.plan(Planner, net, st({ prio: 'transfers' }), 'JAIST', '金沢駅');
  const j = r.journeys.find(x => x.legs.length === 2 && x.legs[0].base === 'shuttle_komatsu' && x.legs[1].kind === 'train');
  assert.ok(j, '小松線と電車の経路');
  const kinds = StopIcons.kindsByStop(Planner.listLines(net, WK));
  const nodes = RC.timelineNodes(j.legs, {}, kinds);
  const w = j.legs[1].dep - j.legs[0].arr;
  assert.deepStrictEqual(nodes.map(pick), [
    { name: 'JAIST', kinds: 'bus', line: 'bus', lab: 'trip.dep', subs: 'route', dep: false },
    { name: '小松駅', kinds: 'bus', line: 'walk', lab: 'trip.arr', subs: w <= 3 ? 'move,wait' : 'move', dep: false },
    { name: '小松駅', kinds: 'train', line: 'train', lab: 'trip.dep', subs: 'route,alt0', dep: false },
    { name: '金沢駅', kinds: 'train', line: null, lab: 'trip.arr', subs: '', dep: false },
  ]);
  assert.deepStrictEqual([nodes[1].time, nodes[2].time], [j.legs[0].arr, j.legs[1].dep]);   // バス停は着いた時刻，駅は出る時刻
  assert.strictEqual(nodes[2].mid, j.legs[1]);   // 途中の駅を開くボタン
  // 同じ停留所の点が続くのは，電車とバスの乗換で記号の違う 2 点を徒歩の線でつなぐときだけ（点と点を結ぶ線は移動だけ）
  let split = 0;
  for (const jj of r.journeys) {
    const ns = RC.timelineNodes(jj.legs, {}, kinds);
    ns.forEach((n, i) => {
      if (i === 0 || ns[i - 1].name !== n.name) return;
      split++;
      const a = ns[i - 1];
      assert.ok(a.line === 'walk' && a.kinds.join() !== n.kinds.join() && a.subs[0].type === 'move', '同じ停留所の点が 2 つ: ' + n.name);
    });
    assert.ok(ns.every(n => n.line !== 'wait'));
  }
  assert.ok(split > 0);
  assert.deepStrictEqual([...kinds.get('小松駅')].sort(), ['bus', 'train']);
});

test('時刻の並び: 鶴来駅で電車から JAIST シャトルに乗り換えると駅とバス停の 2 点になり、線に「徒歩」を添え、2 分の乗換は乗り遅れに注意を添える', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const kinds = StopIcons.kindsByStop(Planner.listLines(net, WK));
  const { r } = RC.plan(Planner, net, st({ time: '07:00', mode: 'depart' }), '野町駅', 'JAIST');
  const j = r.journeys.find(x => x.legs.length === 2 && x.legs[0].kind === 'train' && x.legs[1].base === 'shuttle_tsurugi' && x.legs[1].dep - x.legs[0].arr <= 3);
  assert.ok(j, '石川線から鶴来線へ 3 分以内に乗り換える経路');
  const ns = RC.timelineNodes(j.legs, {}, kinds);
  assert.deepStrictEqual(ns.map(n => [n.name, n.kinds.join('+'), n.line, n.subs.map(s => s.type).join(',')]), [
    ['野町駅', 'train', 'train', 'route'],
    ['鶴来駅', 'train', 'walk', 'move,wait'],
    ['鶴来駅', 'bus', 'bus', 'route,alt'],
    ['JAIST', 'bus', null, ''],
  ]);
  assert.strictEqual(ns[1].subs[1].tight, true);
  // バス同士・電車同士の乗換は今までどおり 1 つの点
  const b = RC.plan(Planner, net, st(), 'JAIST', '金沢駅').r.journeys.find(x => x.legs.some((l, i) => i > 0 && l.type === 'trip' && x.legs[i - 1].type === 'trip' && x.legs[i - 1].kind === l.kind));
  if (b) {
    const bn = RC.timelineNodes(b.legs, {}, kinds);
    assert.ok(bn.every((n, i) => i === 0 || bn[i - 1].name !== n.name));
  }
});

test('時刻の並び: 徒歩で着いて待つ点は着いた時刻を出さず、出る時刻だけを出す（depOnly）', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const kinds = StopIcons.kindsByStop(Planner.listLines(net, WK));
  const { r } = RC.plan(Planner, net, st({ time: '06:00', mode: 'depart' }), '野町駅', '松任駅');
  const j = r.journeys.find(x => x.legs.some((l, k) => k > 0 && x.legs[k - 1].type === 'walk' && l.type === 'trip' && l.dep > x.legs[k - 1].arr));
  assert.ok(j, '新西金沢駅から西金沢駅へ歩いて待つ経路');
  const ns = RC.timelineNodes(j.legs, {}, kinds);
  const w = ns.find(n => n.depOnly);
  assert.ok(w && w.name === '西金沢駅' && w.dep > w.time, JSON.stringify(ns.map(n => [n.name, n.time, n.dep, n.depOnly])));
  // 電車・バスで着いて待つ点は今までどおり着いた時刻を出す
  assert.ok(ns.filter(n => n !== w).every(n => !n.depOnly));
});

test('時刻の並び: 徒歩の乗換は点線、徒歩で始まる停留所は止まる路線の記号、座標の出発地は施設の記号', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const kinds = StopIcons.kindsByStop(Planner.listLines(net, WK));
  const { r } = RC.plan(Planner, net, st(), 'JAIST', '金沢駅');
  const w = r.journeys.find(x => x.legs.some((l, i) => l.type === 'walk' && i > 0 && i < x.legs.length - 1));
  assert.ok(w, '徒歩の乗換を含む経路');
  const wi = w.legs.findIndex((l, i) => l.type === 'walk' && i > 0);
  const nodes = RC.timelineNodes(w.legs, {}, kinds);
  const at = nodes.findIndex(n => n.line === 'walk' && n.name === w.legs[wi].from);
  assert.ok(at > 0);
  const after = nodes[at + 1];
  assert.strictEqual(after.name, w.legs[wi].to);
  assert.deepStrictEqual(after.kinds, [w.legs[wi + 1].kind]);   // 歩いて着いた停留所は，そこから乗る区間の種類
  assert.ok(nodes.some(n => n.subs.some(s => s.type === 'alt' && s.leg === wi - 1)), '徒歩の前の乗車の後の便');
  const s0 = r.journeys.find(x => x.legs[0].type === 'walk');
  if (s0) {
    const n0 = RC.timelineNodes(s0.legs, {}, kinds)[0];
    assert.strictEqual(n0.line, 'walk');
    assert.deepStrictEqual(n0.kinds, [...(kinds.get(s0.legs[0].from) || [])]);
  }
  const c = RC.plan(Planner, net, st(), { lat: 36.4541, lon: 136.5921 }, '小松駅');
  const cj = c.r.journeys[0];
  assert.ok(cj && cj.legs[0].type === 'walk');
  const cn = RC.timelineNodes(cj.legs, { from: 'place' }, kinds);
  assert.deepStrictEqual([cn[0].name, cn[0].kinds, cn[0].line], ['出発地', ['place'], 'walk']);
  assert.ok(cn.every(n => !('tag' in n)));   // 乗車・降車の印は付けない
  assert.strictEqual(cn[cn.length - 1].line, null);
});

test('停留所の種類の記号: 駅・バス停の順に並べ、重なりは 1 つ、知らない種類は出さない', () => {
  const h = StopIcons.html(['bus', 'train', 'bus', 'x']);
  assert.deepStrictEqual([...h.matchAll(/si si-(\w+)/g)].map(m => m[1]), ['train', 'bus']);
  assert.strictEqual(StopIcons.html([]), '');
  assert.match(StopIcons.one('place'), /role="img" aria-label="place"/);
});

test('経路検索の一覧は次発の印と枠を出さない（2026-12-08 のユーザーの指示）', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'public', 'js', 'route.js'), 'utf8');
  assert.ok(!src.includes("t('trip.nextDep')"), '次発の印');
  assert.ok(!/'\s*next-dep'/.test(src), '次発の枠（next-dep のクラス）');
});

// 一覧から詳細ページへの受け渡し（2026-12-08．詳細ページが探し直さずにすぐ表示するため）
const memStore = () => { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };
test('受け渡し: 同じ引数なら、探し直した経路と同じものを受け取れる。引数が違う・30 分を過ぎたら受け取らない', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const s = st({ from: '36.4537,136.6230', fromName: '若竹' });
  const pr = RC.plan(Planner, net, s, { lat: 36.4537, lon: 136.6230 }, '金沢駅');
  const j = pr.r.journeys[2];
  const params = RC.toParams(s, RC.sigOf(j.legs));
  const kinds = require('../public/js/stop-icons.js').kindsByStop(Planner.listLines(net, WK));
  const store = memStore();
  const q = Object.assign({}, pr.q, { ref: 600, edgeIdx: -1, nextIdx: 3 });
  assert.ok(RC.handoffPut(store, params, j, q, kinds, 1000));
  const got = RC.handoffTake(store, params, 1000 + 29 * 60000);
  // 詳細ページが探し直して取り出す経路と同じ
  assert.deepStrictEqual(got.journey, JSON.parse(JSON.stringify(RC.findJourney(Planner, net, pr.q, pr.r.journeys, RC.sigOf(j.legs)))));
  assert.deepStrictEqual(got.q, JSON.parse(JSON.stringify(pr.q)));   // 一覧の表示用の項目（ref など）は渡さない
  for (const l of j.legs) for (const n of [l.from, l.to]) if (kinds.has(n)) assert.deepStrictEqual(got.kinds.get(n), kinds.get(n));
  assert.strictEqual(RC.handoffTake(store, params + 'x', 1000), null);
  assert.strictEqual(RC.handoffTake(store, params, 1000 + 31 * 60000), null);
  assert.strictEqual(RC.handoffTake(memStore(), params, 1000), null);
});

test('詳細ページは Leaflet を同期で読まず、地図を開くときに読む', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'route-detail.html'), 'utf8');
  assert.ok(!/leaflet/i.test(html));
  assert.ok(/function loadLeaflet/.test(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'route-detail.js'), 'utf8')));
});

// 早・楽の切り替えで候補を使い回す（RouteCommon.plan の memo．2026-12-08）．探し直した結果と経路・順・条件が同じ
test('早・楽の切り替え: 使い回した一覧は探し直した一覧と同じ（出発・始発・終電）', async () => {
  const net = await getNet();
  const places = ['JAIST', '金沢駅', '小松空港', '鶴来駅', '能美根上駅', '小松駅', '辰口温泉'];
  let n = 0;
  for (const date of [WK, '2026-10-10']) {
    await net.ensureDate(date);
    for (const a of places) for (const b of places) {
      if (a === b) continue;
      for (const extra of [{}, { mode: 'first' }, { mode: 'last' }, { mode: 'depart', time: '08:00' }, { maxtr: '1', gain: false }]) {
        const memo = {};
        for (const [p1, p2] of [['time', 'transfers'], ['transfers', 'time']]) {
          RC.plan(Planner, net, st(Object.assign({ from: a, to: b, date, prio: p1 }, extra)), a, b, memo);
          const s2 = st(Object.assign({ from: a, to: b, date, prio: p2 }, extra));
          const reused = RC.plan(Planner, net, s2, a, b, memo), fresh = RC.plan(Planner, net, s2, a, b);
          assert.deepStrictEqual(reused.r.journeys.map(j => RC.sigOf(j.legs) + '|' + j.dep), fresh.r.journeys.map(j => RC.sigOf(j.legs) + '|' + j.dep));
          assert.deepStrictEqual(reused.q, fresh.q);
          n++;
        }
      }
    }
  }
  assert.ok(n > 300);
  // 到着の指定は上位の件数で切るため使い回さない
  const memo = {};
  RC.plan(Planner, net, st({ prio: 'time', mode: 'arrive', time: '12:00' }), 'JAIST', '金沢駅', memo);
  assert.strictEqual(memo.key, null);
});

test('一覧の URL: 詳細ページの戻り先と一覧が書く URL を route-query.js が同じ条件に読む', () => {
  const RQ = require('../public/js/route-query.js');
  const s = st({ from: '36.45,136.59', fromName: '若竹', mode: 'last', prio: 'transfers', maxtr: 'unlimited', maxwait: '20', speed: '100', walkonly: '0', gain: false });
  const u = RQ.parse('?' + RC.listParams(s));
  assert.deepStrictEqual(u.from, { kind: 'coord', value: { lat: 36.45, lon: 136.59 }, label: '若竹' });
  assert.strictEqual(u.to.value, '金沢駅');
  assert.deepStrictEqual([u.date, u.mode, u.prio, u.maxtr, u.maxwait, u.speed, u.walkonly, u.gain, u.auto], [WK, 'last', 'transfers', 'unlimited', '20', '100', '0', false, true]);
  const d = RQ.parse('?' + RC.listParams(st({ mode: 'depart', time: '8:05' }), true));
  assert.deepStrictEqual([d.date, d.depart, d.arrive, d.mode, d.maxtr, d.gain], [null, '8:05', null, null, null, null]);
  assert.strictEqual(RQ.parse('?' + RC.listParams(st({ mode: 'arrive', time: '9:30' }))).arrive, '9:30');
});

test('経路の取り出し: 便をずらして選んだ経路（1〜5 時間後）も sig から作り直せる', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const { q, r } = RC.plan(Planner, net, st(), 'JAIST', '金沢駅');
  const j = r.journeys.find(x => x.transfers >= 1 && x.legs[0].type === 'trip' && x.dep < 10 * 60);
  let n = 0;
  for (const s of [60, 135, 300]) {
    for (const a of Planner.alternatives(net, q, j, 0, 3, s)) {
      const got = RC.findJourney(Planner, net, q, r.journeys, RC.sigOf(a.legs));
      assert.ok(got, s + ' 分ずらした ' + RC.sigOf(a.legs));
      assert.strictEqual(RC.sigOf(got.legs), RC.sigOf(a.legs));
      n++;
    }
  }
  assert.ok(n >= 6);
});

test('路線名: 電車は行き先（便の終点）を添え、時刻表の端の駅で終わる IR の便は「方面」にする', async () => {
  const net = await getNet(); await net.ensureDate(WK);
  const seen = new Map();
  for (const [a, b] of [['JAIST', '野町駅'], ['野町駅', '鶴来駅'], ['小松駅', '金沢駅'], ['金沢駅', '小松駅'], ['金沢駅', '松任駅']]) {
    const { r } = RC.plan(Planner, net, st({ prio: 'transfers' }), a, b);
    for (const j of r.journeys) for (const l of j.legs) if (l.type === 'trip' && l.kind === 'train') seen.set(RC.legRouteName(l, false), l);
  }
  const names = [...seen.keys()];
  assert.ok(names.includes('北陸鉄道 石川線（鶴来行）') && names.includes('北陸鉄道 石川線（野町行）'), names.join(' / '));
  assert.ok(names.includes('IRいしかわ鉄道（金沢方面）'), names.join(' / '));
  assert.ok(names.some(n => /^IRいしかわ鉄道（(小松|松任|美川)行）$/.test(n)), names.join(' / '));
  for (const [n, l] of seen) {
    // 便の終点は乗った区間の降りる駅と同じか先にある
    assert.ok(l.stops[l.stops.length - 1].name === l.to);
    assert.ok(!/→/.test(n), n);
  }
  // バスは系統名のまま
  const bus = { type: 'trip', kind: 'bus', routeName: 'のみバス 連携（日中）先端大学→能美根上駅', terminal: '能美根上駅', terminalOpen: false };
  assert.strictEqual(RC.legRouteName(bus, false), bus.routeName);
});

test('訳語の差し込みは ${名前} の書式だけを使う（{名前} は t() が置き換えず、そのまま画面に出る）', () => {
  const fs = require('fs'), path = require('path');
  for (const f of ['route-common.js', 'route-detail.js', 'journey-map.js', 'route.js']) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8');
    for (const m of src.matchAll(/'route\.[\w.]+': '((?:[^'\\]|\\.)*)'/g)) {
      assert.doesNotMatch(m[1], /(^|[^$])\{\w+\}/, `${f}: ${m[0]}`);
    }
  }
});

// 詳細設定の画面の既定（route.html の selected）と URL の省略時の既定（RouteCommon.DEFAULTS）がずれると，
// 一覧が省いた値を詳細ページが別の値で探し直す．選択肢を変えたときに両方を揃えるための照合
test('詳細設定: route.html の既定の選択肢と RouteCommon.DEFAULTS が一致する', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '../public/route.html'), 'utf8');
  for (const [id, key] of [['rt-maxtr', 'maxtr'], ['rt-maxwait', 'maxwait'], ['rt-speed', 'speed'], ['rt-walkonly', 'walkonly'], ['rt-prio', 'prio']]) {
    const sel = html.match(new RegExp(`<select id="${id}"[^>]*>([\\s\\S]*?)</select>`));
    assert.ok(sel, id + ' が無い');
    const opts = [...sel[1].matchAll(/<option value="([^"]*)"([^>]*)>/g)];
    const def = (opts.find(o => /\bselected\b/.test(o[2])) || opts[0])[1];
    assert.strictEqual(def, String(RC.DEFAULTS[key]), id);
  }
});

test('経路の要約: 今のタブの並びの基準（早＝所要時間、楽＝乗換、安＝運賃）だけをオレンジ（trip-key）にする', () => {
  // 画面では i18n.js の t() を使う．ここは日本語の 4 語だけの代わり
  global.t = (k, p) => ({ 'route.min': '分', 'route.transfers': '乗換${n}回', 'route.direct': '直通', 'route.yen': '円' }[k]).replace(/\$\{(\w+)\}/g, (_, x) => p[x]);
  const j = { total: 77, transfers: 2, fare: 590 }, d = { total: 30, transfers: 0, fare: 210 };
  const keys = (x, p) => [...RC.metaHtml(x, p).matchAll(/<span class="([\w-]+)">([^<]*)<\/span>/g)].filter(m => m[1] === 'trip-key').map(m => m[2]);
  assert.deepStrictEqual(keys(j, 'time'), ['1時間17分']);
  assert.deepStrictEqual(keys(j, 'transfers'), ['乗換2回']);
  assert.deepStrictEqual(keys(d, 'transfers'), ['直通']);
  assert.deepStrictEqual(keys(j, 'fare'), ['590円']);
  for (const p of ['wait', 'ride', undefined]) assert.deepStrictEqual(keys(j, p), []);
  assert.ok(!RC.metaHtml(j, 'time').includes('trip-transfers'));   // 乗換は楽のタブのときだけオレンジ
  // 並びは所要時間・運賃・乗換回数（タブの早・安・楽と同じ順）．運賃が無ければ所要時間・乗換回数
  const texts = x => [...RC.metaHtml(x, 'time').matchAll(/>([^<]+)<\/span>/g)].map(m => m[1]);
  assert.deepStrictEqual(texts(j), ['1時間17分', '590円', '乗換2回']);
  assert.deepStrictEqual(texts({ total: 44, transfers: 0, fare: null }), ['44分', '直通']);
  delete global.t;
});

test('詳細設定のボタンは左の記号を付けず、文字と右の矢印だけ（2026-12-09 のユーザーの指示）', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'route.html'), 'utf8');
  const btn = html.slice(html.indexOf('id="rt-adv"'), html.indexOf('</button>', html.indexOf('id="rt-adv"')));
  assert.strictEqual((btn.match(/<svg/g) || []).length, 1);
  assert.ok(btn.indexOf('<svg') > btn.indexOf('rt-adv-sum'));
});

test('今の位置の印: 時刻に比例して置き、待つ間は点に止まり、出発前・到着後・今日でない経路は出さない', () => {
  const pts = [[480, 0], [500, 100], [510, 100], [530, 300]];   // 8:00 発，8:20 着，8:30 発，8:50 着
  assert.strictEqual(RC.progressY(pts, 479), null);
  assert.strictEqual(RC.progressY(pts, 480), 0);
  assert.strictEqual(RC.progressY(pts, 490), 50);
  assert.strictEqual(RC.progressY(pts, 505), 100);
  assert.strictEqual(RC.progressY(pts, 520), 200);
  assert.strictEqual(RC.progressY(pts, 530), 300);
  assert.strictEqual(RC.progressY(pts, 531), null);
  assert.strictEqual(RC.progressY(pts, null), null);
});

test('停留所の移設の案内: 乗り降りする停留所・路線・期間に当たるときだけ出す．対象の停留所は路線の停留所の並びにある', async () => {
  const { notices } = await readJson(BASE + 'stop_notices.json');
  const X = '地域共生交流館', leg = (from, to, routeId) => ({ type: 'trip', from, to, routeId });
  const got = (legs, stop, date) => RC.stopNotices(notices, legs, stop, date).length;
  const ride = [leg('先端大学', X, 'nomi_nichu_from_jaist')];
  assert.strictEqual(got(ride, X, '2027-02-28'), 1);
  assert.strictEqual(got(ride, X, '2027-03-01'), 0);
  assert.strictEqual(got(ride, '先端大学', '2027-01-05'), 0);
  assert.strictEqual(got([leg('先端大学', '能美根上駅', 'nomi_nichu_from_jaist')], X, '2027-01-05'), 0);   // 途中を通るだけ
  assert.strictEqual(got([leg(X, '寺井', 'other')], X, '2027-01-05'), 0);
  assert.strictEqual(RC.stopNotices(null, ride, X, '2027-01-05').length, 0);
  const net = await getNet(); await net.ensureDate('2027-01-05');
  const stops = new Map();
  for (const j of Object.values(net.raw.regular)) for (const r of j.routes) stops.set(r.id, (stops.get(r.id) || []).concat(r.stops));
  for (const n of notices) {
    assert.ok(n.ja && n.en && n.source && n.from <= n.until);
    for (const r of n.routes) assert.ok((stops.get(r) || []).includes(n.stop), `${r} に ${n.stop} が無い`);
  }
});

test('運休の停留所しか近くに無い座標からの検索は，停留所が無いとせず運休の路線を返す', async () => {
  const net = await getNet(), D = '2027-01-01'; await net.ensureDate(D);
  const c = net.stopsExtra.stops.JAIST, { r } = RC.plan(Planner, net, st({ date: D }), { lat: c.lat, lon: c.lon }, '金沢駅');
  assert.ok(!r.error);
  assert.strictEqual(r.reason, 'unconnected');
  assert.ok(r.suspended.includes('JAISTシャトル'));
  const same = { lat: c.lat, lon: c.lon };
  assert.strictEqual(RC.plan(Planner, net, st({ date: D }), same, same).r.error, 'same-place');
});
