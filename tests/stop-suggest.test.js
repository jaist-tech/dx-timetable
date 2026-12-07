// 停留所の一覧の絞り込み（public/js/stop-suggest.js の filter・norm）の試験
const test = require('node:test');
const assert = require('node:assert');
const S = require('../public/js/stop-suggest.js');

const items = [
  { value: 'JAIST', en: 'JAIST' },
  { value: '金沢駅', en: 'Kanazawa Sta.' },
  { value: '金沢駅西口', en: 'Kanazawa Sta. West Exit' },
  { value: '西金沢駅', en: 'Nishi-Kanazawa Sta.' },
  { value: 'スワガット(SWAGAT)' },
  { value: 'いしかわ動物園' },
];
const vals = r => r.map(x => x.value);

test('空の入力では全部をそのままの順で返す', () => {
  assert.deepStrictEqual(vals(S.filter(items, '')), vals(items));
  assert.deepStrictEqual(vals(S.filter(items, '  ')), vals(items));
});

test('前方一致を先に，部分一致を後に並べる', () => {
  assert.deepStrictEqual(vals(S.filter(items, '金沢')), ['金沢駅', '金沢駅西口', '西金沢駅']);
});

test('ひらがなでカタカナの停留所を絞り込める', () => {
  assert.deepStrictEqual(vals(S.filter(items, 'すわがっと')), ['スワガット(SWAGAT)']);
  assert.deepStrictEqual(vals(S.filter(items, 'イシカワ')), ['いしかわ動物園']);
});

test('全角・大文字・英語名でも絞り込める', () => {
  assert.deepStrictEqual(vals(S.filter(items, 'ｊａｉｓｔ')), ['JAIST']);
  assert.deepStrictEqual(vals(S.filter(items, 'swagat')), ['スワガット(SWAGAT)']);
  assert.deepStrictEqual(vals(S.filter(items, 'kanazawa')), ['金沢駅', '金沢駅西口', '西金沢駅']);
});

test('当たらなければ空', () => {
  assert.deepStrictEqual(S.filter(items, '東京'), []);
});

test('top の付いた項目（JAIST MAP の地点）は，絞り込んでも先に出る', () => {
  const items = [{ value: '金沢店', top: true }, { value: '中華料理 昇龍 金沢店', top: true }, { value: '金沢駅' }, { value: '西金沢' }];
  assert.deepStrictEqual(S.filter(items, '金沢').map(x => x.value), ['金沢店', '中華料理 昇龍 金沢店', '金沢駅', '西金沢']);
  assert.deepStrictEqual(S.filter(items.slice(1), '金沢').map(x => x.value), ['中華料理 昇龍 金沢店', '金沢駅', '西金沢']);
});
