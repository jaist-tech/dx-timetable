// JAIST MAP の地点の読み込み（public/js/map-pins.js）の試験．
// 取得に失敗しても例外を出さず，形の合わない項目だけを飛ばすことを確かめる．
const test = require('node:test');
const assert = require('node:assert');
const MapPins = require('../public/js/map-pins.js');

const pin = (o) => Object.assign({ id: 'pin_x', title: '若竹', lat: 36.4537046, lng: 136.6230726 }, o);

test('名前と座標を取り出す', () => {
  assert.deepStrictEqual(MapPins.parse([pin()], new Set()), [{ id: 'pin_x', title: '若竹', lat: 36.4537046, lon: 136.6230726 }]);
});

test('形の合わない項目は飛ばし，残りは使う', () => {
  const bad = [null, 1, pin({ title: '' }), pin({ title: '  ' }), pin({ title: 3 }), pin({ lat: '36.4' }), pin({ lng: undefined }),
    pin({ lat: NaN }), pin({ lat: 91 }), pin({ lng: -181 }), pin({ title: 'あ'.repeat(61) })];
  const got = MapPins.parse(bad.concat([pin({ title: '北野食堂' })]), new Set());
  assert.deepStrictEqual(got.map(p => p.title), ['北野食堂']);
});

test('停留所と同じ名前と，重なった名前は 1 つにする', () => {
  const got = MapPins.parse([pin({ title: 'JAIST' }), pin(), pin({ lat: 36 })], new Set(['JAIST']));
  assert.deepStrictEqual(got.map(p => [p.title, p.lat]), [['若竹', 36.4537046]]);
});

test('配列でなければ空', () => {
  for (const d of [null, undefined, {}, 'x', { pins: [pin()] }]) assert.deepStrictEqual(MapPins.parse(d, new Set()), []);
});

test('取得に成功すれば JSON を返し，送り方は参照元と認証情報を送らない形', async () => {
  let opts = null;
  const got = await MapPins.load(async (url, o) => { opts = o; return { ok: true, json: async () => [pin()] }; }, 1000);
  assert.deepStrictEqual(got, [pin()]);
  assert.strictEqual(opts.credentials, 'omit');
  assert.strictEqual(opts.referrerPolicy, 'no-referrer');
});

test('通信の失敗・404・壊れた JSON・時間切れでは null を返し，例外を出さない', async () => {
  const cases = [
    async () => { throw new TypeError('Failed to fetch'); },
    async () => ({ ok: false, status: 404, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => { throw new SyntaxError('bad'); } }),
    () => new Promise(() => {}),   // 返事が来ない
  ];
  for (const f of cases) assert.strictEqual(await MapPins.load(f, 50), null);
});
