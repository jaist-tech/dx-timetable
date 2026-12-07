// ===== 停留所の種類のアイコン（経路検索の画面だけで使う．2026-12-08 から試験的に）=====
// 名前の横に，駅・バス停・施設（JAIST MAP の地点）・現在地・地点（名前の無い座標）を，塗りつぶしのシルエットだけで示す（枠や背景の色は付けない）．
// バス停は丸い標識の付いた柱，駅は電車の正面，施設は窓のある建物の形にする（2026-12-08 のユーザーの指示）．
// 「小松駅」のように駅とバス停の両方がある名前は，電車とバス停の 2 つを並べる．形はこのファイルで描いたもので，外部の素材は使っていない．
// ブラウザは window.StopIcons，Node は require で使う（tests/route-common.test.js）．
(function (root) {
  'use strict';

  // スマホの小さな表示でも形が分かるよう，穴や細部を入れず中まで塗りつぶした太い形にする（2026-12-08 のユーザーの指示）
  const PATHS = {
    // 電車: 正面の車体と 2 本の脚．窓は大きな 1 つだけ抜く（窓の無い形は小さいと四角い塊に見えるため）
    train: '<path fill-rule="evenodd" d="M6.5 1.8h11a3.5 3.5 0 0 1 3.5 3.5v10.4a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V5.3a3.5 3.5 0 0 1 3.5-3.5ZM6.2 5.2v5.6h11.6V5.2Z"/>'
      + '<path d="M7 18.2h3l-2.4 4.4H4.4Z"/><path d="M14 18.2h3l3 4.4h-3.2Z"/>',
    // バス停: 丸い標識，柱，台
    bus: '<circle cx="12" cy="7" r="6"/><rect x="10.4" y="11" width="3.2" height="10.5"/><rect x="6" y="19.6" width="12" height="3.4" rx="1.7"/>',
    // 施設: 窓 4 つと戸口のある建物（窓の無い家の形は上向きの矢印に見えるため．2026-12-08 のユーザーの指摘）
    place: '<path fill-rule="evenodd" d="M4 2h16v20H4ZM7 5v3.4h3.6V5Zm6.4 0v3.4H17V5ZM7 11v3.4h3.6V11Zm6.4 0v3.4H17V11Zm-3 6.2V22h3.2v-4.8Z"/>',
    // 現在地: 進む向きの矢印
    here: '<path d="M22 2 2 10.6l8.4 3 3 8.4Z"/>',
    // 地点（名前の無い座標）: 地図のピン
    point: '<path d="M12 1.2a7.6 7.6 0 0 0-7.6 7.6c0 5.6 7.6 14 7.6 14s7.6-8.4 7.6-14A7.6 7.6 0 0 0 12 1.2Z"/>',
  };
  const ORDER = ['train', 'bus', 'place', 'here', 'point'];
  const label = k => (typeof t === 'function' ? t('route.kind.' + k) : k);

  // 種類 1 つの記号．読み上げと tooltip には種類の名前（駅・バス停など）を入れる
  function one(kind) {
    if (!PATHS[kind]) return '';
    const name = label(kind);
    return `<span class="si si-${kind}" role="img" aria-label="${name}" title="${name}"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">${PATHS[kind]}</svg></span>`;
  }
  // 種類の並び（重なりは 1 つにし，駅・バス停・施設・現在地・地点の順）をまとめた記号．種類が無ければ空
  function html(kinds) {
    const ks = ORDER.filter(k => (kinds || []).includes(k));
    return ks.length ? `<span class="si-set">${ks.map(one).join('')}</span>` : '';
  }
  // 路線の一覧（Planner.listLines の [{ kind, stops }]）から，停留所名ごとの種類（bus・train）の集合を作る
  function kindsByStop(lines, into) {
    const m = into || new Map();
    for (const l of lines || []) for (const s of l.stops || []) {
      if (!m.has(s)) m.set(s, new Set());
      m.get(s).add(l.kind);
    }
    return m;
  }

  const api = { ORDER, one, html, kindsByStop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StopIcons = api;
})(typeof window !== 'undefined' ? window : this);
