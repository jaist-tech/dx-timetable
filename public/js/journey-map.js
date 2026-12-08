// ===== route.html: 経路の地図（バス・電車・人の記号が時刻に合わせて動く）=====
// 時刻は 1 つの時計（行程の出発〜到着，分単位）で進め，バス・電車・徒歩・待機のどれも同じ縮尺にする．
// 徒歩の区間の長さは planner が歩く速さから決めた分数（leg.minutes）であるため，その時間で線に沿って進む．
// 乗換の待ちの間は，人の記号が直前の停留所・駅に止まる．
// 経路が今日（日をまたぐ便は前日）なら，開いたときは今の時刻での推定の位置を出し，5 秒ごとに動かす（2026-12-08 のユーザーの指示）．
// 出発前は出発地，到着後は目的地に止まる．再生・つまみを動かすと今の位置から離れ，「今の位置」のボタンで戻る．
// 出発地と目的地には地図のピンを立てる．
(function () {
  'use strict';
  Object.assign(TRANSLATIONS.ja, { 'route.map': '地図で見る', 'route.mapPlay': '再生', 'route.mapPause': '停止', 'route.mapUnverified': 'JAIST↔小松駅のシャトルの経路は未確認（線は目安）',
    'route.mapLive': '今の位置', 'route.mapNow': '今の位置（時刻表からの推定）', 'route.mapBefore': '出発前（出発地で表示）', 'route.mapAfter': '到着済み（目的地で表示）', 'route.mapFrom': '出発地', 'route.mapTo': '目的地' });
  Object.assign(TRANSLATIONS.en, { 'route.map': 'Show on map', 'route.mapPlay': 'Play', 'route.mapPause': 'Pause', 'route.mapUnverified': 'JAIST–Komatsu Station shuttle route is unverified (line is approximate)',
    'route.mapLive': 'Current position', 'route.mapNow': 'Current position (estimated from the timetable)', 'route.mapBefore': 'Before departure (shown at the start)', 'route.mapAfter': 'Arrived (shown at the destination)', 'route.mapFrom': 'Start', 'route.mapTo': 'Destination' });
  const SEC_PER_MIN = 0.5, MIN_SEC = 8; // 1 分を 0.5 秒で再生（短い行程は 8 秒以上）
  const COLORS = { bus: '#43A047', train: '#1976D2', walk: '#E65100' };
  const ICON_PLAY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 4v16l14-8z"/></svg>';
  const ICON_PAUSE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M6 4h4v16H6zM14 4h4v16h-4z"/></svg>';
  // 今の位置（Lucide の locate-fixed．ISC ライセンス）
  const ICON_LIVE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M2 12h3M19 12h3M12 2v3M12 19v3"/><circle cx="12" cy="12" r="7"/><circle cx="12" cy="12" r="3"/></svg>';
  // 出発地・目的地のピン（色の付いた雫の形に白い丸）
  const pinIcon = color => L.divIcon({
    html: `<svg viewBox="0 0 24 32" width="26" height="34"><path d="M12 1C5.9 1 1 5.9 1 12c0 8.3 11 19 11 19s11-10.7 11-19C23 5.9 18.1 1 12 1Z" fill="${color}" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="4.2" fill="#fff"/></svg>`,
    className: 'jm-pin', iconSize: [26, 34], iconAnchor: [13, 33],
  });

  function coordOf(day, name, q) {
    if (name === '出発地' && q.from && typeof q.from.lat === 'number') return [q.from.lat, q.from.lon];
    if (name === '目的地' && q.to && typeof q.to.lat === 'number') return [q.to.lat, q.to.lon];
    const i = day.placeIdx.get(name), c = i != null ? day.coords[i] : null;
    return c ? [c.lat, c.lon] : null;
  }
  const lerp = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];

  // 停留所の隣り合う組ごとの道・線路に沿った形（data/route/shapes.json．tools/route/build_shapes.py が作る）．無いときは直線
  let shapesP = null;
  function loadShapes() {
    if (!shapesP) shapesP = fetch('data/route/shapes.json').then(r => (r.ok ? r.json() : null)).then(d => (d && d.legs) || {}).catch(() => ({}));
    return shapesP;
  }
  const dkm = (a, b) => Math.hypot((a[0] - b[0]) * 111.2, (a[1] - b[1]) * 111.2 * Math.cos(a[0] * Math.PI / 180));
  // 隣り合う 2 停留所 a→b（時刻 ta→tb）の間を形に沿った点列にする．時刻は道のりに比例して割り振る（形が無ければ直線の 2 点）
  // 通過する停留所がある便（a と b が時刻表で隣り合わない）は，隣り合う組の形を幅優先でつなぐ（バスは 6 区間まで）
  const adjCache = new WeakMap();
  function chain(kind, a, b, shapes) {
    let adj = adjCache.get(shapes); if (!adj) adjCache.set(shapes, adj = {});
    if (!adj[kind]) {
      const m = adj[kind] = new Map();
      for (const k of Object.keys(shapes)) {
        const [kd, x, y] = k.split('|'); if (kd !== kind) continue;
        (m.get(x) || m.set(x, []).get(x)).push([y, k, false]);
        if (kind === 'train') (m.get(y) || m.set(y, []).get(y)).push([x, k, true]);
      }
    }
    const prev = new Map([[a, null]]), q = [a], lim = kind === 'train' ? 99 : 6, depth = new Map([[a, 0]]);
    while (q.length && !prev.has(b)) {
      const u = q.shift(); if (depth.get(u) >= lim) continue;
      for (const [v, k, rev] of adj[kind].get(u) || []) if (!prev.has(v)) { prev.set(v, [u, k, rev]); depth.set(v, depth.get(u) + 1); q.push(v); }
    }
    if (!prev.has(b)) return null;
    const parts = []; for (let v = b; prev.get(v); v = prev.get(v)[0]) { const [, k, rev] = prev.get(v); parts.unshift(rev ? shapes[k].slice().reverse() : shapes[k]); }
    return parts.reduce((acc, p) => acc.concat(acc.length ? p.slice(1) : p), []);
  }
  function expand(kind, a, b, shapes) {
    let path = shapes[`${kind}|${a.name}|${b.name}`];
    if (!path) { const r = shapes[`${kind}|${b.name}|${a.name}`]; path = r && kind === 'train' ? r.slice().reverse() : null; }   // 鉄道は往復で同じ線路
    if (!path) path = chain(kind, a.name, b.name, shapes);
    if (!path) { const r = shapes[`${kind}|${b.name}|${a.name}`]; path = r && r.slice().reverse(); }   // バスは一方通行があるため最後の手段（道が少し違っても直線よりよい）
    if (!path || path.length < 2) return [[b.time, b.c]];
    path = [a.c].concat(path.slice(1, -1), [b.c]);
    const cum = [0];
    for (let i = 1; i < path.length; i++) cum.push(cum[i - 1] + dkm(path[i - 1], path[i]));
    const tot = cum[cum.length - 1] || 1;
    return path.slice(1).map((c, i) => [a.time + (b.time - a.time) * (cum[i + 1] / tot), c]);
  }

  // 区間ごとに，[時刻, 座標] の折れ線（時刻の昇順）を作る．座標の無い停留所は前後から補間される
  // JAIST↔小松駅の直通シャトル（小松線）の区間か
  const isKomatsuShuttle = l => [l.from, l.to].sort().join('|') === ['JAIST', '小松駅'].sort().join('|');
  function buildTracks(j, day, q, shapes) {
    return j.legs.map(l => {
      let pts;
      if (l.type === 'walk') pts = [[l.dep, coordOf(day, l.from, q)], [l.arr, coordOf(day, l.to, q)]];
      else {
        pts = l.stops.map(s => [s.time, coordOf(day, s.name, q)]);
        if (!pts.length) pts = [[l.dep, coordOf(day, l.from, q)], [l.arr, coordOf(day, l.to, q)]];
      }
      let known = pts.filter(p => p[1]);
      if (l.type === 'trip' && l.stops.length && known.length >= 2) {   // 道・線路の形に沿わせる
        const st = l.stops.map(x => ({ name: x.name, time: x.time, c: coordOf(day, x.name, q) })).filter(x => x.c);
        known = [[st[0].time, st[0].c]];
        for (let i = 1; i < st.length; i++) known.push(...expand(l.kind, st[i - 1], st[i], shapes));
      }
      return { leg: l, pts: known.length >= 2 ? known : null, all: pts };
    });
  }
  function posAt(track, t) {
    const p = track.pts;
    if (!p) return null;
    if (t <= p[0][0]) return p[0][1];
    for (let i = 1; i < p.length; i++) {
      if (t <= p[i][0]) { const d = p[i][0] - p[i - 1][0]; return lerp(p[i - 1][1], p[i][1], d > 0 ? (t - p[i - 1][0]) / d : 1); }
    }
    return p[p.length - 1][1];
  }
  function endPos(tracks, k) {          // k 番目の区間の終点（待機中の位置）
    const p = tracks[k].pts; return p ? p[p.length - 1][1] : null;
  }

  // opts.nowMin: 今の時刻を経路の日の分で返す関数（経路が今日・前日でなければ null を返す）
  function attach(box, j, net, date, q, onFail, opts) {
    let inner = null, dead = false;
    loadShapes().then(shapes => { if (!dead) inner = attachWith(box, j, net, date, q, onFail, shapes, opts || {}); });
    return { destroy() { dead = true; if (inner) inner.destroy(); } };
  }
  function attachWith(box, j, net, date, q, onFail, shapes, opts) {
    const day = net.day(date), tracks = buildTracks(j, day, q, shapes);
    const t0 = j.legs[0].dep, t1 = j.legs[j.legs.length - 1].arr;
    const dur = Math.max(MIN_SEC, (t1 - t0) * SEC_PER_MIN) * 1000;
    box.innerHTML = '<div class="jm-map"></div><div class="jm-bar"><button type="button" class="jm-live" hidden></button><button type="button" class="jm-play"></button>'
      + '<input type="range" class="jm-slider" min="0" max="1000" value="0"><span class="jm-clock"></span></div><div class="jm-livenote" hidden></div>';
    const el = box.querySelector('.jm-map'), btn = box.querySelector('.jm-play'), sl = box.querySelector('.jm-slider'), clk = box.querySelector('.jm-clock');
    const liveBtn = box.querySelector('.jm-live'), note = box.querySelector('.jm-livenote');
    const map = L.map(el, { center: [36.5, 136.57], zoom: 11, attributionControl: true });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '&copy; OpenStreetMap', maxZoom: 18 }).addTo(map);
    const all = []; let unverified = false;
    tracks.forEach(tr => {
      if (!tr.pts) return;
      const kind = tr.leg.type === 'walk' ? 'walk' : tr.leg.kind;
      const ll = tr.pts.map(p => p[1]); all.push(...ll);
      const unv = tr.leg.type === 'trip' && kind === 'bus' && isKomatsuShuttle(tr.leg);   // 小松線の経路は出典が無く未確認
      if (unv) unverified = true;
      const pl = L.polyline(ll, { color: COLORS[kind], weight: kind === 'walk' ? 3 : 5, opacity: .75, dashArray: kind === 'walk' ? '2 7' : kind === 'train' ? '8 4' : unv ? '4 6' : null }).addTo(map);
      if (unv) pl.bindTooltip(t('route.mapUnverified'), { sticky: true });
      if (tr.leg.type === 'trip') {
        [tr.pts[0][1], ll[ll.length - 1]].forEach(c => L.marker(c, { icon: MapIcons.stop(kind, COLORS[kind], 20), keyboard: false }).addTo(map));
      }
    });
    if (unverified) { const n = document.createElement('div'); n.className = 'jm-note'; n.textContent = t('route.mapUnverified'); n.style.cssText = 'font-size:12px;color:var(--sub);padding:2px 4px'; box.appendChild(n); }
    if (!all.length) { onFail && onFail(); return { destroy() { map.remove(); } }; }
    // 出発地・目的地のピン（最初の区間の始まりと最後の区間の終わり）
    const withPts = tracks.filter(tr => tr.pts);
    L.marker(withPts[0].pts[0][1], { icon: pinIcon('#2E7D32'), keyboard: false, zIndexOffset: 500 }).bindTooltip(t('route.mapFrom')).addTo(map);
    const lastPts = withPts[withPts.length - 1].pts;
    L.marker(lastPts[lastPts.length - 1][1], { icon: pinIcon('#C62828'), keyboard: false, zIndexOffset: 500 }).bindTooltip(t('route.mapTo')).addTo(map);
    map.fitBounds(all, { padding: [30, 30], maxZoom: 15 });
    setTimeout(() => map.invalidateSize(), 50);

    let state = '', marker = null, frac = 0, playing = false, last = 0, raf = 0;
    // tm: 表示する時刻（分）．省略は f（出発 0〜到着 1）から求める
    function render(f, tm) {
      const t = tm !== undefined ? tm : t0 + (t1 - t0) * f;
      let st = 'wait', pos = null;
      for (let k = 0; k < tracks.length; k++) {
        const tr = tracks[k], l = tr.leg;
        if (t >= l.dep && t <= l.arr && tr.pts) { st = l.type === 'walk' ? 'walk' : l.kind; pos = posAt(tr, t); break; }
        if (t > l.arr) pos = endPos(tracks, k) || pos;           // 直前の区間の終点で待つ
        else if (k === 0) pos = tr.pts ? tr.pts[0][1] : pos;
      }
      if (!pos) return;
      if (st !== state) {
        state = st;
        const icon = st === 'bus' ? MapIcons.bus(COLORS.bus, 38) : st === 'train' ? MapIcons.train(COLORS.train, 38) : MapIcons.person(st === 'walk', 32);
        if (marker) marker.setIcon(icon); else marker = L.marker(pos, { icon, keyboard: false, zIndexOffset: 1000 }).addTo(map);
      }
      marker.setLatLng(pos);
      clk.textContent = Planner.fmtTime(Math.floor(t));
      sl.value = Math.round(f * 1000);
    }
    function tick(ts) {
      if (!playing) return;
      if (last && ts - last < 33) { raf = requestAnimationFrame(tick); return; }   // 約 30fps（スマホの負荷を抑える）
      frac = Math.min(1, frac + (last ? ts - last : 0) / dur); last = ts;
      render(frac);
      if (frac >= 1) return setPlaying(false);
      raf = requestAnimationFrame(tick);
    }
    function setPlaying(p) {
      playing = p; last = 0;
      btn.innerHTML = p ? ICON_PAUSE : ICON_PLAY; btn.title = t(p ? 'route.mapPause' : 'route.mapPlay');
      if (p) { if (frac >= 1) frac = 0; raf = requestAnimationFrame(tick); } else cancelAnimationFrame(raf);
    }
    // 今の位置: 経路の日の今の時刻の位置を出し，5 秒ごとに動かす
    const nowMin = typeof opts.nowMin === 'function' ? opts.nowMin : () => null;
    let following = false, timer = 0;
    function showNow() {
      const m = nowMin();
      if (m === null) { setFollow(false); return; }
      frac = Math.min(1, Math.max(0, (m - t0) / ((t1 - t0) || 1)));
      render(frac, Math.min(Math.max(m, t0), t1));
      note.textContent = t(m < t0 ? 'route.mapBefore' : m > t1 ? 'route.mapAfter' : 'route.mapNow');
    }
    function setFollow(on) {
      following = on; clearInterval(timer); timer = 0;
      liveBtn.setAttribute('aria-pressed', String(on)); note.hidden = !on;
      if (on) { setPlaying(false); showNow(); if (following) timer = setInterval(showNow, 5000); }
    }
    liveBtn.innerHTML = ICON_LIVE; liveBtn.title = t('route.mapLive'); liveBtn.setAttribute('aria-label', t('route.mapLive'));
    liveBtn.addEventListener('click', () => setFollow(true));
    btn.addEventListener('click', () => { if (following) setFollow(false); setPlaying(!playing); });
    sl.addEventListener('input', () => { if (following) setFollow(false); frac = sl.value / 1000; render(frac); });
    if (nowMin() !== null) { liveBtn.hidden = false; setPlaying(false); setFollow(true); }   // 今日の経路は今の位置から
    else { render(0); setPlaying(true); }
    return { destroy() { playing = false; cancelAnimationFrame(raf); clearInterval(timer); map.remove(); } };
  }
  window.JourneyMap = { attach };
})();
