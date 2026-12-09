// ===== route.html の URL 引数（JAIST MAP などからの起動）=====
// 仕様は docs/map-integration.md の 3 章．画面に依存しない純関数にし，tests/route-query.test.js で試験する．
// ブラウザは window.RouteQuery，Node は require で使う．
(function (root) {
  'use strict';

  const DEFAULT_FROM = 'JAIST';   // 出発地を省略したとき（地図のピンは行き先しか知らないため）
  const LABEL_MAX = 60;           // 表示名の長さの上限（字）
  const TIME_RE = /^\d{1,2}:\d{2}$/;
  const COORD_RE = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/;

  // 「緯度,経度」を {lat, lon} にする．形・範囲が違えば null
  function parseCoord(s) {
    const m = COORD_RE.exec((s || '').trim());
    if (!m) return null;
    const lat = +m[1], lon = +m[2];
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
    return { lat, lon };
  }

  // 表示名: 制御文字を除き，前後の空白を詰め，上限の字数で切る．空なら null
  function cleanLabel(s) {
    const v = [...(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, LABEL_MAX).join('').trim();
    return v || null;
  }

  // 地点の引数を { kind: 'here' | 'coord' | 'name', value, label } にする
  function place(raw, label) {
    const s = (raw || '').trim();
    if (!s) return null;
    if (s === 'here') return { kind: 'here', value: null, label: null };
    const c = parseCoord(s);
    if (c) return { kind: 'coord', value: c, label: cleanLabel(label) };
    return { kind: 'name', value: s, label: null };
  }

  // search: location.search の文字列．引数が 1 つも無ければ null
  function parse(search) {
    const q = new URLSearchParams(search || '');
    if (![...q.keys()].length) return null;
    const to = place(q.get('to'), q.get('toName'));
    let from = place(q.get('from'), q.get('fromName'));
    if (!from && to) from = { kind: 'name', value: DEFAULT_FROM, label: null };
    const time = k => (TIME_RE.test(q.get(k) || '') ? q.get(k) : null);
    return {
      from, to,
      date: /^\d{4}-\d{2}-\d{2}$/.test(q.get('date') || '') ? q.get('date') : null,
      depart: time('depart'), arrive: time('arrive'),
      prio: q.get('prio') || null,
      // 一覧が書く URL の引数（RouteCommon.listParams）: 始発・終電と詳細設定．値の確かめは画面の選択肢で行う
      mode: ['first', 'last'].includes(q.get('mode')) ? q.get('mode') : null,
      maxtr: q.get('maxtr') || null, maxwait: q.get('maxwait') || null, speed: q.get('speed') || null, walkonly: q.get('walkonly') || null,
      gain: q.get('gain') === '0' ? false : null,
      pin: q.get('pin') || null,
      auto: !!(from && to) && q.get('auto') !== '0',
    };
  }

  // 停留所が遠いときの案内: Google マップの公共交通の経路（行き先の座標だけを渡す．出発地は端末の側で決まる）
  function googleTransitUrl(to) {
    return 'https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=' + encodeURIComponent(to.lat + ',' + to.lon);
  }

  const api = { parse, parseCoord, cleanLabel, googleTransitUrl, DEFAULT_FROM, LABEL_MAX };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RouteQuery = api;
})(typeof window !== 'undefined' ? window : this);
