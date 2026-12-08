// 歩行者の経路網（data/route/walkgraph.json．tools/route/build_walkgraph.py が OSM から作る）で，
// 2 地点の間の徒歩の道のりと形を求める．ブラウザと Node（試験）の両方で使う．
//   const g = WalkGraph.build(raw);
//   g.route(a, b, maxM)  → { meters, pts: [[lat, lon], ...] } | { meters: Infinity }（maxM 以内に着かない）| null（道路に結べない）
//   g.reach(a, maxM)     → { to(c) → meters | null } | null．1 地点から多数の停留所への道のりを 1 回の探索で引く
// 地点は { lat, lon }．地点から最寄りの道路の線分までは直線で歩くものとし，その距離も道のりに含める．
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WalkGraph = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const RAD = Math.PI / 180, M_PER_DEG = 111195;
  const GRID = 0.002;          // 線分を入れる格子（度．約 200 m）
  const SNAP_POINT_M = 300;    // 地点を道路に結ぶ距離の上限（敷地の奥や地図に道の無い場所を考える．停留所の大半は 60 m 以内）

  function build(raw) {
    const sc = raw.scale, nd = raw.nodes, n = nd.length / 2;
    const lat = new Float64Array(n), lon = new Float64Array(n);
    for (let i = 0, a = 0, b = 0; i < n; i++) { a += nd[2 * i]; b += nd[2 * i + 1]; lat[i] = a / sc; lon[i] = b / sc; }
    const len = (i, j) => {
      const kx = Math.cos((lat[i] + lat[j]) / 2 * RAD);
      return M_PER_DEG * Math.hypot((lon[j] - lon[i]) * kx, lat[j] - lat[i]);
    };
    // 線分（道の隣り合う点の組）
    const sa = [], sb = [];
    for (const w of raw.ways) {
      let p = 0, prev = -1;
      for (const d of w) { p += d; if (prev >= 0 && prev !== p) { sa.push(prev); sb.push(p); } prev = p; }
    }
    const ns = sa.length;
    const segLen = new Float64Array(ns);
    for (let s = 0; s < ns; s++) segLen[s] = len(sa[s], sb[s]);
    // 隣接表（CSR）
    const deg = new Int32Array(n + 1);
    for (let s = 0; s < ns; s++) { deg[sa[s] + 1]++; deg[sb[s] + 1]++; }
    for (let i = 0; i < n; i++) deg[i + 1] += deg[i];
    const adjTo = new Int32Array(deg[n]), adjW = new Float64Array(deg[n]), fill = deg.slice(0, n);
    for (let s = 0; s < ns; s++) {
      adjTo[fill[sa[s]]] = sb[s]; adjW[fill[sa[s]]++] = segLen[s];
      adjTo[fill[sb[s]]] = sa[s]; adjW[fill[sb[s]]++] = segLen[s];
    }
    // 線分の格子
    const grid = new Map();
    const cellKey = (gy, gx) => gy * 1000000 + gx;
    for (let s = 0; s < ns; s++) {
      const a = sa[s], b = sb[s];
      const y0 = Math.floor(Math.min(lat[a], lat[b]) / GRID), y1 = Math.floor(Math.max(lat[a], lat[b]) / GRID);
      const x0 = Math.floor(Math.min(lon[a], lon[b]) / GRID), x1 = Math.floor(Math.max(lon[a], lon[b]) / GRID);
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        const k = cellKey(y, x);
        let l = grid.get(k);
        if (!l) grid.set(k, (l = []));
        l.push(s);
      }
    }

    // 地点 c から maxM 以内で最も近い線分への射影．{ s, a, b, t, off, da, db, q } | null
    function snap(c, maxM) {
      const kx = Math.cos(c.lat * RAD);
      const ry = Math.ceil(maxM / (M_PER_DEG * GRID)), rx = Math.ceil(maxM / (M_PER_DEG * GRID * kx));
      const gy = Math.floor(c.lat / GRID), gx = Math.floor(c.lon / GRID);
      let best = null;
      for (let y = gy - ry; y <= gy + ry; y++) for (let x = gx - rx; x <= gx + rx; x++) {
        const l = grid.get(cellKey(y, x));
        if (!l) continue;
        for (const s of l) {
          const a = sa[s], b = sb[s];
          const ax = (lon[a] - c.lon) * kx, ay = lat[a] - c.lat, bx = (lon[b] - c.lon) * kx, by = lat[b] - c.lat;
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          const t = L === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L));
          const off = M_PER_DEG * Math.hypot(ax + t * dx, ay + t * dy);
          if (off <= maxM && (!best || off < best.off)) best = { s, a, b, t, off };
        }
      }
      if (!best) return null;
      best.da = segLen[best.s] * best.t; best.db = segLen[best.s] * (1 - best.t);
      best.q = [lat[best.a] + (lat[best.b] - lat[best.a]) * best.t, lon[best.a] + (lon[best.b] - lon[best.a]) * best.t];
      return best;
    }

    // 射影した点からの Dijkstra（maxM で打ち切る）．訪れた点だけの Map（点 → [距離, 直前の点]）を返す
    function search(src, maxM) {
      const dist = new Map();
      const heap = [];   // [距離, 点, 直前の点] の二分ヒープ
      const push = e => {
        heap.push(e);
        for (let i = heap.length - 1; i > 0;) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; }
      };
      const pop = () => {
        const top = heap[0], last = heap.pop();
        if (heap.length) {
          heap[0] = last;
          for (let i = 0; ;) {
            const l = 2 * i + 1, r = l + 1;
            let m = i;
            if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
            if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
            if (m === i) break;
            [heap[m], heap[i]] = [heap[i], heap[m]]; i = m;
          }
        }
        return top;
      };
      push([src.off + src.da, src.a, -1]); push([src.off + src.db, src.b, -1]);
      while (heap.length) {
        const [d, u, from] = pop();
        if (dist.has(u)) continue;
        dist.set(u, [d, from]);
        for (let k = deg[u]; k < deg[u + 1]; k++) {
          const v = adjTo[k], nd2 = d + adjW[k];
          if (nd2 <= maxM && !dist.has(v)) push([nd2, v, u]);
        }
      }
      return dist;
    }

    // 探索の結果 dist で，射影した点 dst までの道のりと最後の点（a か b）．同じ線分の上なら線分の上を直接歩く
    function arrive(src, dist, dst) {
      let best = { d: Infinity, via: -1 };
      const ea = dist.get(dst.a), eb = dist.get(dst.b);
      if (ea && ea[0] + dst.da < best.d) best = { d: ea[0] + dst.da, via: dst.a };
      if (eb && eb[0] + dst.db < best.d) best = { d: eb[0] + dst.db, via: dst.b };
      if (src.s === dst.s) {
        const direct = src.off + Math.abs(src.t - dst.t) * segLen[src.s];
        if (direct < best.d) best = { d: direct, via: -1 };
      }
      return { d: best.d + dst.off, via: best.via };
    }

    const cache = new Map();   // 直近の探索（同じ地点から何度も引くため）
    function searchCached(src, c, maxM) {
      const k = c.lat.toFixed(6) + ',' + c.lon.toFixed(6) + ',' + maxM;
      if (cache.has(k)) return cache.get(k);
      const d = search(src, maxM);
      if (cache.size > 20) cache.delete(cache.keys().next().value);
      cache.set(k, d);
      return d;
    }
    const snaps = new Map();   // 停留所の射影（停留所の数だけ．同じ座標を何度も引くため）
    const snapStop = c => {
      const k = c.lat + ',' + c.lon;
      if (!snaps.has(k)) snaps.set(k, snap(c, SNAP_POINT_M));
      return snaps.get(k);
    };

    function reach(c, maxM) {
      const src = snap(c, SNAP_POINT_M);
      if (!src) return null;
      const dist = searchCached(src, c, maxM);
      return {
        to(t) {
          const dst = snapStop(t);
          if (!dst) return null;
          const r = arrive(src, dist, dst);
          return isFinite(r.d) ? r.d : null;
        },
      };
    }

    function route(a, b, maxM) {
      const src = snap(a, SNAP_POINT_M), dst = snapStop(b);
      if (!src || !dst) return null;
      const dist = searchCached(src, a, maxM);
      const r = arrive(src, dist, dst);
      if (!isFinite(r.d)) return { meters: Infinity };
      const mid = [];
      for (let u = r.via; u >= 0; u = dist.get(u)[1]) mid.push([lat[u], lon[u]]);
      mid.reverse();
      const pts = [[a.lat, a.lon], src.q, ...mid, dst.q, [b.lat, b.lon]]
        .filter((p, i, arr) => i === 0 || p[0] !== arr[i - 1][0] || p[1] !== arr[i - 1][1]);
      return { meters: r.d, pts };
    }

    return { route, reach, snap, nodes: n, segments: ns };
  }

  return { build, SNAP_POINT_M };
});
