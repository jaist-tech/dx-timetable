// ===== JAIST MAP の地点（出発・到着の一覧に停留所と並べて出す）=====
// 経路検索のページを開くたびに，JAIST MAP の公開版の pins.json を 1 回取得する（GitHub Pages の設定でブラウザが 10 分保存する）．
// 使う項目は title・lat・lng だけで，場所と項目名は変えないよう JAIST MAP の担当に頼む（docs/map-integration.md の 6 章）．
// 取得の失敗・時間切れ・形の違いでは空の配列を返し，地点が出ないだけで停留所の検索は今までどおり動く．
// 現在地や入力した値は送らない（参照元も送らない）．
// ブラウザは window.MapPins，Node は require で使う（tests/map-pins.test.js）．
(function (root) {
  'use strict';

  const URL = 'https://jaist-tech.github.io/jaist-map/pins.json';
  const TIMEOUT_MS = 8000;   // これより遅ければ諦める
  const MAX_TITLE = 60;      // 表示名の上限（URL の toName と同じ）

  // 取得した JSON を [{ id, title, lat, lon }] にする．stopNames（Set）と同じ名前の地点は停留所を優先して除く
  // 形の合わない項目は飛ばし，配列でなければ空を返す
  function parse(data, stopNames) {
    if (!Array.isArray(data)) return [];
    const out = [], seen = new Set();
    for (const p of data) {
      if (!p || typeof p !== 'object') continue;
      const title = typeof p.title === 'string' ? p.title.trim() : '';
      const lat = p.lat, lon = p.lng;
      if (!title || title.length > MAX_TITLE) continue;
      if (typeof lat !== 'number' || typeof lon !== 'number' || !isFinite(lat) || !isFinite(lon)) continue;
      if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
      if ((stopNames && stopNames.has(title)) || seen.has(title)) continue;
      seen.add(title);
      out.push({ id: typeof p.id === 'string' ? p.id : null, title, lat, lon });
    }
    return out;
  }

  // pins.json を取得して JSON を返す．失敗したときは null（例外は投げない）
  // fetchFn・timeoutMs は試験で差し替える
  async function load(fetchFn, timeoutMs) {
    const f = fetchFn || (typeof fetch === 'function' ? fetch : null);
    if (!f) return null;
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = null;
    const timeout = new Promise(res => { timer = setTimeout(() => { if (ctl) ctl.abort(); res(null); }, timeoutMs || TIMEOUT_MS); });
    const get = (async () => {
      const r = await f(URL, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctl ? ctl.signal : undefined });
      if (!r || !r.ok) return null;
      return await r.json();
    })().catch(() => null);
    try { return await Promise.race([get, timeout]); }
    finally { clearTimeout(timer); }
  }

  const api = { URL, TIMEOUT_MS, MAX_TITLE, parse, load };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MapPins = api;
})(typeof window !== 'undefined' ? window : this);
