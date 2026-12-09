// ===== 経路検索のお気に入り（route.html で保存し，route.html とメイン画面のお気に入りの一覧に表示する）=====
// 保存先はメイン画面と同じ localStorage の 'favorites'．経路検索の項目は kind: 'route' を持ち，query（route.html の URL 引数．
// docs/map-integration.md の 3 章の約束）で開く．kind の無い項目はメイン画面の固定 6 経路の項目で，ここでは変えない．
// 現在地は座標を保存せず 'here' だけを保存する（開くたびに位置を取り直す）．
// ブラウザは window.RouteFav，Node は require で使う（tests/route-favorites.test.js）．
(function (root) {
  'use strict';

  const KEY = 'favorites';
  const isRoute = f => !!f && f.kind === 'route' && typeof f.query === 'string';

  function load(st) {
    try { const v = JSON.parse(st.getItem(KEY)); return Array.isArray(v) ? v : []; } catch (e) { return []; }
  }
  function save(st, favs) { st.setItem(KEY, JSON.stringify(favs)); }

  // from / to: { value: 停留所名 | '緯度,経度' | 'here', label: 表示名 | null }．prio は既定（time）なら省く
  function makeQuery(from, to, prio) {
    const q = new URLSearchParams();
    q.set('from', from.value);
    if (from.label) q.set('fromName', from.label);
    q.set('to', to.value);
    if (to.label) q.set('toName', to.label);
    if (prio && prio !== 'time') q.set('prio', prio);
    return q.toString();
  }

  // 同じ条件（query）が保存済みなら追加せず false を返す
  function add(st, fav) {
    const favs = load(st);
    if (favs.some(f => isRoute(f) && f.query === fav.query)) return false;
    favs.push(Object.assign({ kind: 'route' }, fav));
    save(st, favs);
    return true;
  }
  function remove(st, query) {
    const favs = load(st);
    const i = favs.findIndex(f => isRoute(f) && f.query === query);
    if (i < 0) return false;
    favs.splice(i, 1);
    save(st, favs);
    return true;
  }
  const url = fav => 'route.html?' + fav.query;

  const api = { KEY, isRoute, load, save, makeQuery, add, remove, url };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RouteFav = api;
})(typeof window !== 'undefined' ? window : this);
