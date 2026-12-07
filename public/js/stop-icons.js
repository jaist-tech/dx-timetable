// ===== 停留所の種類のアイコン（経路検索の画面だけで使う．2026-12-08 から試験的に）=====
// 名前の横に，駅（電車が止まる）・バス停・施設（JAIST MAP の地点）・現在地・地点（名前の無い座標）を小さな記号で示す．
// 「小松駅」のように駅とバス停の両方がある名前は，駅とバス停の 2 つを並べる．
// 記号は Lucide（ISC ライセンス）の train-front・bus-front・building-2・navigation・map-pin．地図の記号（map-icons.js）と同じ色と形
// （駅は角丸の四角，バス停は丸）にする．ブラウザは window.StopIcons，Node は require で使う．
(function (root) {
  'use strict';

  const PATHS = {
    train: '<path d="M8 3.1V7a4 4 0 0 0 8 0V3.1"/><path d="m9 15-1-1"/><path d="m15 15 1-1"/><path d="M9 19c-2.8 0-5-2.2-5-5v-4a8 8 0 0 1 16 0v4c0 2.8-2.2 5-5 5Z"/><path d="m8 19-2 3"/><path d="m16 19 2 3"/>',
    bus: '<path d="M4 6 2 7"/><path d="M10 6h4"/><path d="m22 7-2-1"/><rect width="16" height="16" x="4" y="3" rx="2"/><path d="M4 11h16"/><path d="M8 15h.01"/><path d="M16 15h.01"/><path d="M6 19v2"/><path d="M18 21v-2"/>',
    place: '<path d="M6 22V4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v18Z"/><path d="M6 12H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h2"/><path d="M18 9h2a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-2"/><path d="M10 6h4"/><path d="M10 10h4"/><path d="M10 14h4"/><path d="M10 18h4"/>',
    here: '<polygon points="3 11 22 2 13 21 11 13 3 11"/>',
    point: '<path d="M20 10c0 4.993-5.539 10.193-7.399 11.799a1 1 0 0 1-1.202 0C9.539 20.193 4 14.993 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/>',
  };
  const ORDER = ['train', 'bus', 'place', 'here', 'point'];
  const label = k => (typeof t === 'function' ? t('route.kind.' + k) : k);

  // 種類 1 つの記号．読み上げと tooltip には種類の名前（駅・バス停など）を入れる
  function one(kind) {
    if (!PATHS[kind]) return '';
    const name = label(kind);
    return `<span class="si si-${kind}" role="img" aria-label="${name}" title="${name}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[kind]}</svg></span>`;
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
