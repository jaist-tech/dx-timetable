// ===== planner.js: 全路線をつなぐ経路探索（画面・グローバル状態に依存しない）=====
// ブラウザでは window.Planner，Node では module.exports として使える．
// 使い方（詳細は docs/route-planner.md）:
//   const net = await Planner.load('data/');             // 静的ファイルを読む（fetch）
//   await net.ensureDate('2026-10-09');                  // その日のダイヤを組む
//   const res = Planner.plan(net, { date, from, to, depart: '08:30', priority: 'time' });
// RAPTOR（乗車回数ごとの最早到着）を，出発時刻ごとに繰り返して候補（プロファイル）を作り，
// 乗換回数・到着・出発が他に劣る候補を除いて，重視する条件で並べ替える．
(function (root) {
  'use strict';

  const API_VERSION = 1;
  const DEFAULTS = {
    maxTransfers: 3,        // 乗換回数の上限（null = 無制限）
    maxWaitMin: 120,        // 乗換での待ちの上限（分）
    window: 180,            // 出発（到着）指定から探す幅（分）
    results: 5,             // 返す候補の数
    walk: { enabled: true, maxMeters: 400, speed: 80, margin: 2, detour: 1.3 },
    minGainPerTransfer: 3,  // 乗換 1 回増えるごとに，これ以上短縮しない候補は除く（0 で無効）
    priority: 'time',       // time | transfers | wait | ride | fare
    nearMaxMin: 15,         // 座標で指定した地点から候補にする停留所までの徒歩の上限（分）
  };
  const UNLIMITED_ROUNDS = 8;
  const DAY = 1440;
  const SERVICE_START = 180;   // 始発がこの時刻（3:00）より前の便は，0 時を過ぎてから出る前日の扱いの便
  const DEFAULTS_TRANSFER_MIN = 5;

  // ---------- 時刻・日付 ----------
  function parseTime(s) {
    if (s === null || s === undefined || s === '') return null;
    const m = /^(\d{1,2}):(\d{2})$/.exec(s);
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  }
  function fmtTime(min) {
    const m = ((min % DAY) + DAY) % DAY;
    return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
  }
  function dateParts(dateStr) { const [y, m, d] = dateStr.split('-').map(Number); return new Date(y, m - 1, d); }

  // ---------- 既存の getDayType・pickRegularEntry と同じ規則 ----------
  function pickRegularEntry(entries, today) {
    if (!entries || !entries.length) return undefined;
    const cover = entries.filter(e => e.valid_from <= today && (e.valid_until === null || today <= e.valid_until));
    if (cover.length) return cover.reduce((a, b) => (a.valid_from > b.valid_from ? a : b));
    const expired = entries.filter(e => e.valid_from <= today && e.valid_until !== null && e.valid_until < today);
    if (expired.length) return expired.reduce((a, b) => (a.valid_from > b.valid_from ? a : b));
    return undefined;
  }
  function matchesPeriods(dateStr, periods) {
    return Array.isArray(periods) && periods.some(p => p.from <= dateStr && dateStr <= p.until);
  }
  // base: manifest のキー（例 shuttle_komatsu）．戻り値 {key, specialFile?}
  function dayKeyFor(base, dateStr, manifest, holidays) {
    for (const e of (manifest.special && manifest.special[base]) || []) {
      if (matchesPeriods(dateStr, e.apply_periods)) {
        if (e.fallback_to) return { key: e.fallback_to };
        if (e.schedule_key) return { key: e.schedule_key, specialFile: e.file };
      }
    }
    const d = dateParts(dateStr).getDay();
    if (d === 0 || d === 6 || holidays.has(dateStr)) return { key: 'weekend' };
    return { key: 'weekday' };
  }

  // ---------- 停留所名の正規化 ----------
  function normName(s) { return String(s).replace(/\(折り返し\)/g, '').trim(); }
  // 路線ごとの停留所名の別名（routes.json の place_aliases）．別の場所なのに同じ名前の駅（野々市駅の IR と北鉄）を別の地点に分ける
  function aliasName(routes, base, name) {
    const n = normName(name), a = routes && routes.place_aliases && routes.place_aliases[base];
    return (a && a[n]) || n;
  }
  function kindOf(base) { return /^(ir_|ishikawa_line)/.test(base) ? 'train' : 'bus'; }
  const OPEN_END = /^ir_/;

  // ---------- ネットワーク ----------
  // raw: { manifest, routes, holidays:[], stopsExtra, fares, regular:{file:json}, special:{file:json} }
  function createNetwork(raw) {
    const net = {
      raw, fares: raw.fares || null, days: {},
      stopsExtra: raw.stopsExtra || { stops: {}, links: [] },
      walkData: raw.walkData || null,   // tools/route/build_walk.py の道のり表（無ければ直線距離の近似）
      needFiles(dateStr) {
        const holidays = new Set(raw.holidays || []);
        const reg = [], spe = [];
        for (const base of Object.keys(raw.manifest.regular || {})) {
          const e = pickRegularEntry(raw.manifest.regular[base], dateStr);
          if (e) reg.push(e.file);
          const dk = dayKeyFor(base, dateStr, raw.manifest, holidays);
          if (dk.specialFile) spe.push(dk.specialFile);
        }
        return { regular: reg, special: spe };
      },
      // その日のファイルがそろっているときだけ組んだ日を覚える（取得に失敗したファイルを飛ばした日を覚えると，
      // 後で取り直しても欠けたダイヤのままになっていた．2026-12-09）
      day(dateStr) {
        if (net.days[dateStr]) return net.days[dateStr];
        const d = buildDay(net, dateStr), need = net.needFiles(dateStr);
        if (need.regular.every(f => raw.regular[f]) && need.special.every(f => raw.special[f])) net.days[dateStr] = d;
        return d;
      },
    };
    return net;
  }

  function buildDay(net, dateStr) {
    const { manifest, routes: rcfg } = net.raw;
    const holidays = new Set(net.raw.holidays || []);
    const placeIdx = new Map(), places = [];
    const place = (name, base) => {
      const n = aliasName(net.raw.routes, base, name);
      if (!placeIdx.has(n)) { placeIdx.set(n, places.length); places.push({ name: n }); }
      return placeIdx.get(n);
    };
    const patterns = [];
    const suspendedLines = new Set(), runningOps = new Set();   // この日が全便運休（特別ダイヤの meta.suspended）の路線の名前と，便がある事業者
    for (const base of Object.keys(manifest.regular || {})) {
      const entry = pickRegularEntry(manifest.regular[base], dateStr);
      if (!entry) continue;
      const json = net.raw.regular[entry.file];
      if (!json) continue;
      const dk = dayKeyFor(base, dateStr, manifest, holidays);
      const spJson = dk.specialFile ? net.raw.special[dk.specialFile] : null;
      for (const r of json.routes) {
        // 全便運休の日も，その路線の停留所は地点として残す（JAIST が「停留所が見つかりません」にならず，隣の停留所へ歩く経路を探せるように）．
        // 便の無い停留所を登録するのは運休の路線だけにする（ほかの日の地点の一覧と，停留所のつながりを変えないため）
        if (spJson && spJson.meta && spJson.meta.suspended) {
          r.stops.forEach(s => place(s, base));
          suspendedLines.add(routeBaseName(r.name));
        }
        let trips;
        if (spJson) {
          const sr = spJson.routes.find(x => x.id === r.id);
          trips = sr && sr.schedules && sr.schedules.default;
          if (!trips) continue;
        } else {
          trips = r.schedules && r.schedules[dk.key];
        }
        if (!trips || !trips.length) continue;
        runningOps.add(operatorOf(r.name));
        const stops = r.stops.map(s => place(s, base));
        const tl = [];
        for (const raw of trips) {
          const times = []; let prev = -1, add = 0;
          for (let i = 0; i < stops.length; i++) {
            let v = parseTime(raw[i]);
            if (v === null) { times.push(null); continue; }
            if (prev < 0 && v < SERVICE_START) add = DAY;   // 0 時を過ぎてから出る便（IR の 0:13 発）は，その日の 24 時以降
            v += add;
            if (prev - v >= DAY / 2) { add += DAY; v += DAY; }   // 日またぎ（12 時間以上戻る．tools/watch/validate.py と同じ基準）
            prev = Math.max(prev, v); times.push(v);
          }
          // 12 時間未満で時刻が戻る誤記（のみバスの公式の時刻表の 6:49・7:50・6:52．validate.py の KNOWN_SOURCE_ANOMALY）は，
          // 後ろの時刻より遅い時刻を欠けとして扱う（2026-12-09 までは日またぎと見なし，以降の時刻が 24 時間ずれた便になっていた）
          for (let i = times.length - 1, min = Infinity; i >= 0; i--) {
            if (times[i] === null) continue;
            if (times[i] > min) times[i] = null; else min = times[i];
          }
          if (times.filter(x => x !== null).length >= 2) tl.push(times);
        }
        if (!tl.length) continue;
        // 停車する停留所の組が同じ便ごとに系統（pattern）を分ける（通過する便を同じ系統に混ぜると，最早の便が目的地に止まらない場合を誤る）
        const groups = new Map();
        for (const times of tl) {
          const mask = times.map(x => (x === null ? 0 : 1)).join('');
          if (!groups.has(mask)) groups.set(mask, []);
          groups.get(mask).push(times);
        }
        for (const [mask, list] of groups) {
          const keep = [];
          for (let i = 0; i < mask.length; i++) if (mask[i] === '1') keep.push(i);
          const trimmed = list.map(times => keep.map(i => times[i])).sort((a, b) => a[0] - b[0]);
          // 追い越しのない列（どの停留所でも前の便より遅い便の並び）に分ける（最早の便に乗れば最先着になる前提を成り立たせる）
          const chains = [];
          for (const tr of trimmed) {
            const ch = chains.find(c => { const last = c[c.length - 1]; return tr.every((v, i) => v >= last[i]); });
            if (ch) ch.push(tr); else chains.push([tr]);
          }
          // 便の終点（行き先）が時刻表の端の駅で，その先へ直通する便がありうる路線（IR は大聖寺・金沢・倶利伽羅で表が切れる）か
          const openEnd = OPEN_END.test(base) && keep[keep.length - 1] === stops.length - 1;
          for (const ch of chains) {
            patterns.push({ id: r.id, name: r.name, base, kind: kindOf(base), stops: keep.map(i => stops[i]), trips: ch, openEnd });
          }
        }
      }
    }
    // 停留所ごとの「通る系統」
    const byPlace = places.map(() => []);
    patterns.forEach((p, pi) => {
      const seen = new Set();
      p.stops.forEach((s, i) => { if (!seen.has(s)) { seen.add(s); byPlace[s].push(pi); } });
    });
    // 座標
    const coords = places.map(p => {
      const s = net.stopsExtra.stops[p.name];
      return s && s.lat != null ? { lat: s.lat, lon: s.lon } : null;
    });
    // 徒歩・乗換の表
    const explicit = []; // {a,b,min}
    const defMin = (rcfg && rcfg.default_transfer_min) || 5;
    const sameMin = places.map(() => defMin);
    for (const t of (rcfg && rcfg.transfers) || []) {
      if (t.from === t.to) { if (placeIdx.has(t.from)) sameMin[placeIdx.get(t.from)] = t.min; }
      else if (t.walk && placeIdx.has(t.from) && placeIdx.has(t.to)) explicit.push({ a: placeIdx.get(t.from), b: placeIdx.get(t.to), min: t.min });
    }
    for (const l of net.stopsExtra.links || []) {
      if (placeIdx.has(l.a) && placeIdx.has(l.b)) {
        explicit.push({ a: placeIdx.get(l.a), b: placeIdx.get(l.b), min: l.min });
        explicit.push({ a: placeIdx.get(l.b), b: placeIdx.get(l.a), min: l.min });
      }
    }
    // 道のりの表（OSM の歩行者経路．m）と，道に結べなかった停留所（直線距離の近似を使う）
    const road = new Map(), unsnapped = new Set();
    const wd = net.walkData;
    if (wd) {
      for (const e of wd.pairs || []) {
        if (!placeIdx.has(e.a) || !placeIdx.has(e.b)) continue;
        const a = placeIdx.get(e.a), b = placeIdx.get(e.b);
        road.set(a * 100000 + b, e.m); road.set(b * 100000 + a, e.m);
      }
      for (const n of wd.unsnapped || []) if (placeIdx.has(n)) unsnapped.add(placeIdx.get(n));
    }
    return { dateStr, places, placeIdx, patterns, byPlace, coords, sameMin, explicit, road, unsnapped, hasRoad: !!wd,
      suspended: suspendedNames([...suspendedLines], runningOps) };
  }
  // 2 路線以上ある事業者の全路線が運休なら，路線を並べず事業者の名前だけにする（元日ののみバスは 12 路線）
  function suspendedNames(lines, runningOps) {
    const all = n => !runningOps.has(operatorOf(n)) && lines.filter(x => operatorOf(x) === operatorOf(n)).length >= 2;
    return [...new Set(lines.map(n => (all(n) ? operatorOf(n) : n)))];
  }
  // 路線の名前の先頭（「のみバス 連携（日中）」→「のみバス」）
  function operatorOf(name) { return name.split(' ')[0]; }

  function distM(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }

  // 設定に応じた徒歩の隣接表: adj[p] = [{q, walk(分)}]
  function buildWalks(day, w) {
    const adj = day.places.map(() => []);
    if (!w.enabled) return adj;
    const best = new Map();
    // basis: fixed（routes.json・stops.json の個別の値）・road（OSM の道のり）・approx（直線距離×係数の近似）
    const put = (a, b, min, basis, meters) => {
      const k = a * 100000 + b;
      if (!best.has(k) || best.get(k).min > min) best.set(k, { min, basis, meters });
    };
    const maxM = w.maxMeters != null ? w.maxMeters : (w.maxMin != null ? w.maxMin * w.speed : 400);   // maxMin（分）は旧指定．距離 = 分 × 速さ
    const fixed = new Set();
    // 個別に決めた徒歩の分は，歩く速さによらず既定の速さで距離の上限と比べる（速い設定ほど長い固定の乗換が消えていた．2026-12-09）
    for (const e of day.explicit) { fixed.add(e.a * 100000 + e.b); if (e.min * DEFAULTS.walk.speed <= maxM) put(e.a, e.b, e.min, 'fixed', null); }
    const idx = day.coords.map((c, i) => (c ? i : -1)).filter(i => i >= 0);
    const maxStraight = maxM / w.detour;
    for (let x = 0; x < idx.length; x++) for (let y = x + 1; y < idx.length; y++) {
      const a = idx[x], b = idx[y];
      const d = distM(day.coords[a], day.coords[b]);
      const rd = day.road.get(a * 100000 + b);
      if (rd == null && d > maxStraight) continue;   // 道のりの表にある組は直線距離で絞らない（近似だけ迂回係数で絞る）
      let m, basis, meters = null;
      if (rd != null) { m = Math.max(1, Math.ceil(rd / w.speed)); basis = 'road'; meters = rd; }
      else if (!day.hasRoad || day.unsnapped.has(a) || day.unsnapped.has(b)) { m = Math.max(1, Math.ceil((d * w.detour) / w.speed)); basis = 'approx'; meters = Math.round(d * w.detour); }
      else continue;   // 道のりの表にあり，道のりが上限を超える組は歩かない
      if ((meters != null ? meters : Infinity) <= maxM) {
        if (!fixed.has(a * 100000 + b)) put(a, b, m, basis, meters);   // routes.json 等で決めた徒歩の分は，道のり・近似で上書きしない
        if (!fixed.has(b * 100000 + a)) put(b, a, m, basis, meters);
      }
    }
    for (const [k, v] of best) adj[Math.floor(k / 100000)].push({ q: k % 100000, walk: v.min, basis: v.basis, meters: v.meters });
    return adj;
  }

  // 系統 pat の中で停留所 p が最初に出る位置（無ければ Infinity）．系統ごとに 1 回だけ表を作る
  function firstPos(pat, p) {
    if (!pat._pos) { pat._pos = new Map(); pat.stops.forEach((x, i) => { if (!pat._pos.has(x)) pat._pos.set(x, i); }); }
    const i = pat._pos.get(p);
    return i === undefined ? Infinity : i;
  }
  // 系統 pat の位置 i で，時刻 r 以降に出る最も早い便（同じ時刻なら pat.trips の並びで前の便）．無ければ null
  // 位置ごとに出発時刻の昇順の並びを 1 回だけ作り，二分探索で引く（便の全件を毎回なめない）
  function firstTripFrom(pat, i, r) {
    if (!pat._dep) pat._dep = [];
    let col = pat._dep[i];
    if (!col) {
      const idx = [];
      pat.trips.forEach((tr, n) => { if (tr[i] !== null) idx.push(n); });
      idx.sort((a, b) => pat.trips[a][i] - pat.trips[b][i] || a - b);
      col = pat._dep[i] = { t: idx.map(n => pat.trips[n][i]), trips: idx.map(n => pat.trips[n]) };
    }
    let lo = 0, hi = col.t.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (col.t[m] < r) lo = m + 1; else hi = m; }
    return lo < col.t.length ? col.trips[lo] : null;
  }

  // 徒歩の隣接表を日と徒歩の設定ごとに 1 回だけ作る（plan は原因調べ・後の便・詳細ページの照合で何度も呼ばれるため）．
  // 表は作った後に書き換えない（raptor・addNeighbors は読むだけ）
  function walksFor(day, w) {
    const key = [w.enabled, w.maxMeters, w.maxMin, w.speed, w.detour].join('|');
    if (!day._walks) day._walks = new Map();
    if (!day._walks.has(key)) day._walks.set(key, buildWalks(day, w));
    return day._walks.get(key);
  }

  // ---------- RAPTOR（1 回分）----------
  // srcs: [{p, t, access}]（出発地の候補．t はそこで乗れる時刻）
  // dests: Map(place -> egress 分)
  // 戻り値: 乗車回数 k（1..K）ごとの，目的地への最良ラベル（transit で到着したもの）
  function raptor(day, walks, srcs, dests, K, o) {
    const P = day.places.length;
    const lab = [], wlabs = [], arrRec = [];
    const bestReady = new Float64Array(P).fill(Infinity);
    lab.push(new Array(P).fill(null));
    wlabs.push(new Array(P).fill(null));
    let marked = new Set();
    for (const s of srcs) {
      const l = { kind: 'org', p: s.p, arr: s.t, ready: s.t, access: s.access || 0, prev: null };
      if (l.ready < bestReady[s.p]) { bestReady[s.p] = l.ready; lab[0][s.p] = l; marked.add(s.p); }
    }
    for (let k = 1; k <= K; k++) {
      const cur = new Array(P).fill(null);
      const arrK = new Array(P).fill(null);
      const curW = new Array(P).fill(null);
      lab.push(cur); wlabs.push(curW); arrRec.push(arrK);
      const prevT = lab[k - 1], prevW = wlabs[k - 1];
      // 通る系統ごとの，最初の印付き位置
      const q = new Map();
      for (const p of marked) for (const pi of day.byPlace[p]) {
        const first = firstPos(day.patterns[pi], p);
        if (!q.has(pi) || q.get(pi) > first) q.set(pi, first);
      }
      const newMarked = new Set();
      for (const [pi, from] of q) {
        const pat = day.patterns[pi];
        let trip = null, tripBoard = null, bPos = -1;
        for (let i = from; i < pat.stops.length; i++) {
          const p = pat.stops[i];
          if (trip) {
            const arr = trip[i];
            if (arr !== null) {
              const ready = arr + day.sameMin[p];
              const l = { kind: 'trip', p, arr, ready, pat: pi, trip, bPos, aPos: i, prev: tripBoard };
              if (dests.has(p) && (!arrK[p] || arr < arrK[p].arr)) {
                let better = true;
                for (let kk = 0; kk < k - 1; kk++) { const o2 = arrRec[kk][p]; if (o2 && o2.arr <= arr) { better = false; break; } }
                if (better) arrK[p] = l;
              }
              if (ready < bestReady[p]) { bestReady[p] = ready; cur[p] = l; newMarked.add(p); }
            }
          }
          const a1 = prevT[p], a2 = prevW[p];
          const pl = a1 && a2 ? (a2.ready < a1.ready ? a2 : a1) : (a1 || a2);
          if (pl && marked.has(p)) {
            const r = pl.ready;
            // r 以降で最も早く出る便（同じ時刻なら pat.trips の前の便）．待ちの上限を超えれば乗らない．
            // 待ちは画面と同じく着いた時刻（pl.arr）から数える（2026-12-09 までは乗換の最小時間の後から数え，上限 20 分で待ち 22 分が出ていた）．
            // 乗っている便にこの停留所からも乗れるなら，ここから乗り直す（着く時刻は同じで乗る時間が短い．
            // 先の停留所まで乗って同じ停留所を通って戻る経路を作らない．revisits を参照．2026-12-08）
            const bt = firstTripFrom(pat, i, r);
            if (bt && !(pl.kind !== 'org' && bt[i] - pl.arr > o.maxWaitMin) && (!trip || bt[i] <= trip[i])) { trip = bt; tripBoard = pl; bPos = i; }
          }
        }
      }
      // 徒歩の乗換（この round で到着した停留所から 1 回だけ）
      for (const p of [...newMarked]) {
        const l = cur[p];
        if (!l || l.kind !== 'trip') continue;
        for (const w of walks[p]) {
          const arr = l.arr + w.walk;
          const ready = arr + o.walk.margin;
          if (ready < bestReady[w.q]) {
            bestReady[w.q] = ready;
            curW[w.q] = { kind: 'walk', p: w.q, from: p, walk: w.walk, basis: w.basis, meters: w.meters, arr, ready, prev: l };
            newMarked.add(w.q);
          }
        }
      }
      marked = newMarked;
      if (!marked.size) break;
    }
    arrRec.lab = lab; arrRec.wlabs = wlabs;
    return arrRec;
  }

  // ラベル鎖から行程を作る
  function legsFrom(day, label) {
    const chain = [];
    for (let l = label; l; l = l.prev) chain.push(l);
    chain.reverse();
    const legs = [];
    for (const l of chain) {
      if (l.kind === 'trip') {
        const pat = day.patterns[l.pat];
        const stopsPassed = [];
        for (let i = l.bPos; i <= l.aPos; i++) if (l.trip[i] !== null) stopsPassed.push({ name: day.places[pat.stops[i]].name, time: l.trip[i] });
        legs.push({
          type: 'trip', kind: pat.kind, routeId: pat.id, routeName: pat.name, base: pat.base,
          // 便の終点（電車の行き先の表示に使う）と，その先へ直通しうるか
          terminal: day.places[pat.stops[pat.stops.length - 1]].name, terminalOpen: !!pat.openEnd,
          from: day.places[pat.stops[l.bPos]].name, to: day.places[pat.stops[l.aPos]].name,
          dep: l.trip[l.bPos], arr: l.trip[l.aPos], stops: stopsPassed,
        });
      } else if (l.kind === 'walk') {
        legs.push({ type: 'walk', from: day.places[l.from].name, to: day.places[l.p].name, minutes: l.walk, basis: l.basis, meters: l.meters, dep: l.arr - l.walk, arr: l.arr });
      }
    }
    return legs;
  }

  // 一度通った停留所へ別の便で戻る経路か．待ちの上限（既定 40 分）を超えないように，先の駅まで乗って同じ線で戻る経路
  // （能美根上駅で 46 分待つ代わりに美川駅まで往復する等）が見つかるため除く．通った停留所で待てば同じ便に乗れる（2026-12-08）．
  // 乗換の停留所は前の区間の最後と次の区間の最初で 1 回と数え，1 つの便の中で同じ停留所を 2 回通る循環の系統は除かない
  function revisits(legs) {
    const seen = new Set();
    for (const l of legs) {
      const names = l.type === 'trip' ? l.stops.map(s => s.name) : [l.from, l.to];
      for (let i = 1; i < names.length; i++) if (seen.has(names[i])) return true;
      names.forEach(n => seen.add(n));
    }
    return false;
  }

  // ---------- 運賃 ----------
  // data/fares.json（docs/fares.md）: segments.<名前>.kind = flat(fare) | matrix(fares[出発][到着]) | table(pairs["出発>到着"])
  const FARE_SEGMENT = base => (/^nomi_/.test(base) ? 'nomibus' : base === 'ir_ishikawa' ? 'ir_ishikawa_south' : base);
  function legFare(fares, leg) {
    if (!fares || !fares.segments) return null;
    const seg = fares.segments[FARE_SEGMENT(leg.base)];
    if (!seg) return null;
    if (seg.kind === 'flat') return typeof seg.fare === 'number' ? seg.fare : null;
    if (seg.kind === 'matrix') {
      const v = seg.fares && seg.fares[leg.from] && seg.fares[leg.from][leg.to];
      return typeof v === 'number' ? v : null;
    }
    if (seg.kind === 'table') {
      const p = seg.pairs || {};
      const v = p[leg.from + '>' + leg.to];
      return typeof v === 'number' ? v : null;
    }
    return null;
  }
  // 運賃の合計．のみバス同士の乗継は 2 本目が無料（乗継券．同日・降車時に申し出）．不明な区間があれば null
  function journeyFare(fares, legs) {
    if (!fares) return null;
    // 同じ鉄道の運賃区間（matrix）で徒歩を挟まず続けて乗る便は，通しの 1 区間として引く（合算より安い場合がある）
    const parts = [];
    let cut = true;
    for (const l of legs) {
      if (l.type !== 'trip') { cut = true; continue; }
      const last = parts[parts.length - 1];
      const seg = fares.segments && fares.segments[FARE_SEGMENT(l.base)];
      if (!cut && last && seg && seg.kind === 'matrix' && FARE_SEGMENT(last.base) === FARE_SEGMENT(l.base)) last.to = l.to;
      else parts.push({ base: l.base, from: l.from, to: l.to });
      cut = false;
    }
    let sum = 0, prev = null;
    for (const l of parts) {
      const f = legFare(fares, l);
      if (f === null) return null;
      const free = prev && /^nomi_/.test(prev.base) && /^nomi_/.test(l.base);
      sum += free ? 0 : f;
      prev = l;
    }
    return sum;
  }

  // ---------- 候補の指標 ----------
  function summarize(legs, net, accessMin, egressMin) {
    const trips = legs.filter(l => l.type === 'trip');
    const first = legs[0], last = legs[legs.length - 1];
    const dep = first.dep - accessMin;
    const arr = last.arr + egressMin;
    let wait = 0, ride = 0, walk = accessMin + egressMin;
    for (let i = 0; i < legs.length; i++) {
      const l = legs[i];
      if (l.type === 'trip') ride += l.arr - l.dep; else walk += l.minutes;
      if (i > 0) wait += Math.max(0, l.dep - legs[i - 1].arr);
    }
    // 徒歩の前後の待ち: 徒歩の leg は到着直後に歩き始めるものとして dep を置いているため，上の差は待ちを含む乗換の隙間のみ
    const fare = journeyFare(net.fares, legs);
    return { dep, arr, total: arr - dep, transfers: trips.length - 1, wait, ride, walk, fare, depStr: fmtTime(dep), arrStr: fmtTime(arr) };
  }

  function sigOf(legs) { return legs.filter(l => l.type === 'trip').map(l => l.routeId + '@' + l.dep + '>' + l.to).join('/'); }

  // b が a を支配する（出発が遅く，到着が早く，乗換が少ない．どれかは厳密に良い）．
  // extra（小さいほど良い値．運賃・待ち時間・乗車時間）を渡すと，その値も含む 4 点で判定する
  function dominated(a, b, extra) {
    const ea = extra ? extra(a) : 0, eb = extra ? extra(b) : 0;
    return b.dep >= a.dep && b.arr <= a.arr && b.transfers <= a.transfers && eb <= ea &&
      (b.dep > a.dep || b.arr < a.arr || b.transfers < a.transfers || eb < ea);
  }
  // 重視する条件ごとに支配の判定に加える値（時間・乗換は 3 点に含まれるため無し）
  const DOMINANCE_EXTRA = { fare: j => (j.fare === null ? Infinity : j.fare), wait: j => j.wait, ride: j => j.ride };

  // 重視する条件で並べ替える（辞書式．list を直接並べ替える）
  function sortJourneys(list, pr, arriveMode) {
    const keyOf = j => {
      const first = pr === 'transfers' ? j.transfers : pr === 'wait' ? j.wait : pr === 'ride' ? j.ride : pr === 'fare' ? (j.fare === null ? Infinity : j.fare) : (arriveMode ? -j.dep : j.arr);
      return [first, j.arr, j.total, j.transfers, j.fare === null ? Infinity : j.fare, -j.dep];
    };
    // 全部の値が同じなら探索の順（plan が付ける _ord．無ければ元の並び）．並べ直しても探し直したときと同じ順になる
    return list.sort((a, b) => { const x = keyOf(a), y = keyOf(b); for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i]; return (a._ord || 0) - (b._ord || 0); });
  }

  // ---------- 探索（公開）----------
  // q: { date, from, to, depart|arrive ('HH:MM'), priority, maxTransfers, walk:{...}, results, window, maxWaitMin }
  //   from / to: 停留所名 | {lat, lon} | 配列（複数候補）．座標は徒歩 nearMaxMin 分（既定 15）以内の近い 5 つを候補にする
  function plan(net, q) {
    const o = Object.assign({}, DEFAULTS, q);
    o.walk = Object.assign({}, DEFAULTS.walk, q.walk || {});
    const day = net.day(q.date);
    const walks = walksFor(day, o.walk);
    const src = resolvePlaces(day, q.from, o.walk, o.nearMaxMin, net.walkGraph, q.suspendedStops), dst = resolvePlaces(day, q.to, o.walk, o.nearMaxMin, net.walkGraph, q.suspendedStops);
    if (!src.length || !dst.length) return { apiVersion: API_VERSION, date: q.date, journeys: [], error: 'unknown-place' };
    // 出発地と到着地が同じなら探さない（2026-12-09 までは JAIST→JAIST で行って戻る経路が 25 件出ていた）
    const same = typeof q.from === 'string' && typeof q.to === 'string' ? normName(q.from) === normName(q.to) : JSON.stringify(q.from) === JSON.stringify(q.to);
    if (same) return { apiVersion: API_VERSION, date: q.date, journeys: [], count: 0, error: 'same-place' };
    // 停留所名で指定した出発地・到着地は，徒歩の上限（既定 400 m）以内の隣の停留所も候補にする
    addNeighbors(src, walks, false); addNeighbors(dst, walks, true);
    const srcInfo = new Map(src.map(s => [s.p, s])), dstInfo = new Map(dst.map(d => [d.p, d]));
    const dests = new Map(dst.map(d => [d.p, d.walk]));
    const K = o.maxTransfers === null || o.maxTransfers === undefined || o.maxTransfers === Infinity ? UNLIMITED_ROUNDS : o.maxTransfers + 1;
    const arriveMode = q.arrive !== undefined && q.arrive !== null;
    const T = parseTime(arriveMode ? q.arrive : (q.depart !== undefined ? q.depart : '00:00'));
    // 出発時刻の候補: 出発地の停留所で乗れる便の出発時刻
    const lo = arriveMode ? Math.max(0, T - o.window) : T;
    const hi = arriveMode ? T : T + o.window;
    // _lag（乗換の選び直し用）: 出発地の停留所で乗るまでに空ける時間（同じ停留所 stay・隣の停留所 via）
    const lagOf = s => (q._lag ? (s.via ? q._lag.via : q._lag.stay) : 0);
    const depSet = new Set();   // 出発地を出る時刻
    for (const s of src) {
      for (const pi of day.byPlace[s.p]) {
        const pat = day.patterns[pi];
        pat.stops.forEach((sp, i) => {
          if (sp !== s.p) return;
          for (const tr of pat.trips) {
            const d = tr[i];
            if (d === null) continue;
            const t = d - s.walk;            // 出発地を出る時刻
            if (t < lo + lagOf(s) || t > hi) continue;
            depSet.add(t);
          }
        });
      }
    }
    const times = [...depSet].sort((a, b) => b - a);
    const found = new Map();
    for (const t of times) {
      const srcs = src.filter(s => t >= lo + lagOf(s)).map(s => ({ p: s.p, t: t + s.walk, access: s.walk }));
      const recs = raptor(day, walks, srcs, dests, K, o);
      recs.forEach(arrK => {
        // この round の，目的地候補ごとの最良ラベルから最も早く着くものを 1 つ採る
        let best = null;
        for (const [d, eg] of dests) {
          const l = arrK[d];
          if (l && (!best || l.arr + eg < best.l.arr + best.eg)) best = { l, eg };
        }
        if (!best) return;
        const legs = legsFrom(day, best.l);
        if (revisits(legs)) return;
        const org = (function () { let x = best.l; while (x.prev) x = x.prev; return x; })();
        const access = org.access || 0;
        const si = srcInfo.get(org.p), di = dstInfo.get(best.l.p);
        const first = legs[0];
        if (!first) return;
        const s = summarize(legs, net, access, best.eg);
        // 出発地側の徒歩（座標指定）を行程に加える
        const out = [];
        if (access) out.push(edgeWalk(si && si.via ? day.places[si.via.p].name : '出発地', first.from, access, si && si.via, first.dep - access, first.dep));
        out.push(...legs);
        if (best.eg) { const lastL = legs[legs.length - 1]; out.push(edgeWalk(lastL.to, di && di.via ? day.places[di.via.p].name : '目的地', best.eg, di && di.via, lastL.arr, lastL.arr + best.eg)); }
        const key = sigOf(legs);
        if (!found.has(key)) found.set(key, Object.assign({ legs: out }, s));
      });
    }
    let list = [...found.values()];
    list = list.filter(j => arriveMode ? j.arr <= T : (j.dep >= T && j.dep <= T + o.window));   // 到着指定の出発は T−window 以降に限っているため，到着の下限は要らない
    // 出発・到着・乗換の 3 点で他に劣る候補を除く．運賃・待ち時間・乗車時間を重視するときは，その値を加えた 4 点で劣る候補だけを除く
    // （遅くても安い経路は残し，遅くて安くもない経路は除く．2026-12-08 までは 4 点目の比較が無く，すべてで劣る候補も一覧に残っていた）
    const extra = DOMINANCE_EXTRA[o.priority];
    list = list.filter(j => !list.some(x => x !== j && dominated(j, x, extra)));
    if (o.minGainPerTransfer > 0 && (o.priority === 'time' || o.priority === 'transfers')) {
      // 乗換が増えても 3 分/回 以上は短くならない候補を除く
      // 比較の相手は，出発が同じか遅く，到着が 3 分/回 の範囲を超えて遅くはならない経路に限る（離れた時刻の経路とは比べない）
      list = list.filter(j => !list.some(x => {
        const g = o.minGainPerTransfer * (j.transfers - x.transfers);
        return x.transfers < j.transfers && x.dep >= j.dep && x.arr <= j.arr + g && j.total > x.total - g;
      }));
    }
    // 探索の順を，並べ替えの同順位を決める値として残す（数えない・JSON に出ない属性）
    list.forEach((j, i) => Object.defineProperty(j, '_ord', { value: i, configurable: true }));
    sortJourneys(list, o.priority, arriveMode);
    const journeys = list.slice(0, o.results);
    if (!journeys.length && !q._diag) return Object.assign({ apiVersion: API_VERSION, date: q.date, dayKind: null, journeys, count: 0 }, diagnose(net, q, arriveMode));
    return { apiVersion: API_VERSION, date: q.date, dayKind: null, journeys, count: list.length };
  }

  // 経路が 0 件のときの原因を調べる．reason:
  //   window: 探す幅（既定 3 時間）の外に便がある → 幅を広げた結果を journeys に入れ，widened=true
  //   limit: 乗換・待ちの上限が厳しい → needTransfers / needWait（その上限だけを外すと出る経路の，乗換回数・最長の待ちの最小値．
  //          片方だけを外しても出ないときは needBoth=true で，両方の値を両方の上限を外した経路から求める）
  //   after-last / before-first: その日はこの時刻以降（以前）の便が無い → lastDep / firstArr
  //   unconnected: 日のダイヤ全体でも 2 地点をつなぐ経路が無い．suspended にその日の全便運休の路線（全路線が運休なら「のみバス」など）の名前を入れる
  function diagnose(net, q, arriveMode) {
    const run = extra => plan(net, Object.assign({}, q, { _diag: true, results: 200, minGainPerTransfer: 0 }, extra));
    // 幅を広げて探す（元の幅が既に 1500 分以上なら同じ結果のため省く．一覧の出発の検索は 2000 分）
    const W = Math.max(q.window || 0, 1500);
    if (W > (q.window || 0)) {
      const rw = plan(net, Object.assign({}, q, { _diag: true, window: W }));
      if (rw.journeys.length) {
        const first = arriveMode ? Math.max(...rw.journeys.map(j => j.arr)) : Math.min(...rw.journeys.map(j => j.dep));
        return { reason: 'window', widened: true, journeys: rw.journeys, count: rw.count, edge: first };
      }
    }
    const NO_WAIT = 100000;
    const rl = run({ window: W, maxTransfers: null, maxWaitMin: NO_WAIT });
    if (rl.journeys.length) {
      // 乗換の上限だけ・待ちの上限だけを外して探し，どちらの上限が原因かを分ける（2026-12-09 までは乗換の回数だけを返し，
      // 待ちの上限が原因でも「乗換 1 回以上にすると経路があります」と出ていた）
      const longestWait = j => j.legs.reduce((m, l, i) => (i ? Math.max(m, l.dep - j.legs[i - 1].arr) : m), 0);
      const minTr = r => Math.min(...r.journeys.map(j => j.transfers)), minWait = r => Math.min(...r.journeys.map(longestWait));
      const rt = run({ window: W, maxTransfers: null }), rwt = run({ window: W, maxWaitMin: NO_WAIT });
      const both = !rt.journeys.length && !rwt.journeys.length;
      return {
        reason: 'limit', needBoth: both,
        needTransfers: rt.journeys.length ? minTr(rt) : both ? minTr(rl) : null,
        needWait: rwt.journeys.length ? minWait(rwt) : both ? minWait(rl) : null,
      };
    }
    const ra = arriveMode ? run({ arrive: '47:59', window: 2879, maxTransfers: null, maxWaitMin: NO_WAIT })
                          : run({ depart: '00:00', window: 2879, maxTransfers: null, maxWaitMin: NO_WAIT });
    if (ra.journeys.length) {
      return arriveMode ? { reason: 'before-first', edge: Math.min(...ra.journeys.map(j => j.arr)) }
                        : { reason: 'after-last', edge: Math.max(...ra.journeys.map(j => j.dep)) };
    }
    // 全便運休の路線がある日は，その名前を添える．運休が経路の無い理由とは限らない（ふだんから結ばれていない 2 地点もある）ため，画面は事実として並べるだけにする
    return { reason: 'unconnected', suspended: net.day(q.date).suspended.slice() };
  }

  // 経路 j の k 番目の区間（乗車）で降りた停留所から先を，乗換の時刻以降で選び直す候補（前半は j のまま）
  // 乗換回数の上限は全体から前半の乗車回数を引いた値，待ち・乗換回数・運賃は結合後に計算し直す
  // shiftMin: 降りた停留所で過ごす時間（分．省略は 0）．次に乗るのは「降りた時刻 + shiftMin」以降にし，
  // 乗換の最小時間・徒歩の余裕のほうが長ければそちらを空ける（詳細ページの「便をずらす」．2026-12-08）
  // windowMin: 降りた時刻（＋ shiftMin）から探す幅（分．既定 180．詳細ページの便の一覧はその日の最後の便まで探す）
  function alternatives(net, q, j, k, n, shiftMin, windowMin) {
    const l = j.legs[k];
    if (!l || l.type !== 'trip' || k >= j.legs.length - 1) return [];
    const day = net.day(q.date);
    const prefix = j.legs.slice(0, k + 1);
    const used = prefix.filter(x => x.type === 'trip').length;
    const mtq = q.maxTransfers === undefined ? DEFAULTS.maxTransfers : q.maxTransfers;   // plan と同じ既定値
    const unlimited = mtq === null || mtq === Infinity;
    const mt = unlimited ? null : mtq - used;
    if (!unlimited && mt < 0) return [];
    // 降りた時刻から数える．同じ停留所の便は乗換の最小時間，隣の停留所へ歩く場合は徒歩の余裕（margin）を空ける
    const pi = day.placeIdx.get(l.to);
    const stay = pi !== undefined ? day.sameMin[pi] : DEFAULTS_TRANSFER_MIN;
    const margin = Object.assign({}, DEFAULTS.walk, q.walk || {}).margin;
    const s = Math.max(0, Math.round(shiftMin || 0));
    const t0 = l.arr + s;
    const dep = Math.floor(t0 / 60) + ':' + String(t0 % 60).padStart(2, '0');
    const r = plan(net, Object.assign({}, q, { from: l.to, depart: dep, arrive: undefined, window: windowMin || 180, results: n, priority: 'time', maxTransfers: mt, _diag: true, _lag: { stay: Math.max(0, stay - s), via: Math.max(0, margin - s) } }));
    const cur = sigOf(j.legs);
    return r.journeys.map(x => {
      const legs = prefix.concat(x.legs);
      return Object.assign({ legs, same: sigOf(legs) === cur }, summarize(legs, net, 0, 0));
    });
  }

  // 出発地・到着地の端の徒歩の行．via があれば根拠と距離を引き継ぐ
  function edgeWalk(from, to, minutes, via, dep, arr) {
    const l = { type: 'walk', from, to, minutes, dep, arr };
    if (via && via.basis) { l.basis = via.basis; l.meters = via.meters; }
    return l;
  }
  // 停留所名で指定した地点（walk 0）から歩ける隣の停留所を足す．via = 元の停留所 p と徒歩の根拠
  // reverse: 到着地は「隣の停留所で降りて到着地へ歩く」向き（隣→到着地の接続）で探す
  function addNeighbors(list, walks, reverse) {
    const have = new Set(list.map(x => x.p));
    const add = [];
    let rev = null;
    if (reverse) {
      rev = walks.map(() => []);
      walks.forEach((es, a) => es.forEach(e => rev[e.q].push({ q: a, walk: e.walk, basis: e.basis, meters: e.meters })));
    }
    for (const x of list) {
      if (x.walk !== 0 || x.via) continue;
      for (const e of (reverse ? rev : walks)[x.p]) {
        if (have.has(e.q)) continue;
        have.add(e.q);
        add.push({ p: e.q, walk: e.walk, via: { p: x.p, basis: e.basis, meters: e.meters } });
      }
    }
    list.push(...add);
  }

  // 座標の地点から歩く分: 歩行者の経路網（graph．net.walkGraph，walk-graph.js）があれば道のり，無いか道路に結べなければ直線距離×迂回係数
  // 候補は，その日に便のある停留所だけにする（全便運休の停留所が上位 5 件を占めて，運行中の駅を落とさないように）．
  // suspendedToo なら便の無い停留所も入れる（運休の停留所しか近くに無い地点で，理由を示すため）
  function resolvePlaces(day, spec, w, nearMaxMin, graph, suspendedToo) {
    const usable = i => day.coords[i] && (suspendedToo || day.byPlace[i].length > 0);
    const arr = Array.isArray(spec) ? spec : [spec];
    const out = new Map();
    for (const s of arr) {
      if (typeof s === 'string') {
        const n = normName(s);
        if (day.placeIdx.has(n)) out.set(day.placeIdx.get(n), 0);
      } else if (s && typeof s.lat === 'number') {
        const maxM = nearMaxMin * w.speed;
        const reach = graph ? graph.reach(s, maxM) : null;
        let cand = [];
        if (reach) {
          day.coords.forEach((c, i) => {
            if (!usable(i) || distM(s, c) > maxM) return;   // 道のりは直線距離より短くならない
            const d = reach.to(c);
            if (d === null) return;
            const m = Math.max(1, Math.ceil(d / w.speed));
            if (m <= nearMaxMin) cand.push({ p: i, walk: m, d });
          });
        }
        // 経路網の範囲の外（停留所から遠い地点）・道路に結べない地点は近似（経路網で 1 つも届かないときも近似で探す）
        if (!cand.length) {
          day.coords.forEach((c, i) => {
            if (!usable(i)) return;
            const d = distM(s, c);
            const m = Math.max(1, Math.ceil((d * w.detour) / w.speed));
            if (m <= nearMaxMin) cand.push({ p: i, walk: m, d });
          });
        }
        cand.sort((a, b) => a.d - b.d).slice(0, 5).forEach(c => out.set(c.p, Math.min(c.walk, out.has(c.p) ? out.get(c.p) : Infinity)));
      }
    }
    return [...out].map(([p, walk]) => ({ p, walk }));
  }

  // ---------- 歩くだけ ----------
  // 出発地から目的地まで歩くだけの所要．q.walkOnlyMaxMin 分（0・省略は求めない）以内のときだけ {minutes, meters, basis} を返す
  // 端点は停留所名（座標のある停留所）か {lat, lon}．両方が停留所で道のりの表（walk.json）にあれば道のり（road），
  // それ以外は直線距離×迂回係数（approx）．速さ・迂回係数は q.walk（省略時は DEFAULTS.walk）
  function walkOnly(net, q) {
    const lim = q.walkOnlyMaxMin;
    if (!lim) return null;
    const w = Object.assign({}, DEFAULTS.walk, q.walk || {});
    const day = net.day(q.date);
    const pt = s => {
      if (s && typeof s.lat === 'number') return { c: s, p: -1 };
      if (typeof s !== 'string') return null;
      const i = day.placeIdx.get(normName(s));
      return i !== undefined && day.coords[i] ? { c: day.coords[i], p: i } : null;
    };
    const a = pt(q.from), b = pt(q.to);
    if (!a || !b || (a.p >= 0 && a.p === b.p)) return null;
    let rd = a.p >= 0 && b.p >= 0 ? day.road.get(a.p * 100000 + b.p) : undefined;
    // 座標を含むときは歩行者の経路網（net.walkGraph）の道のり．上限の距離までに着かなければ歩くだけの候補にしない
    if (rd == null && net.walkGraph) {
      const r = net.walkGraph.route(a.c, b.c, lim * w.speed);
      if (r && !isFinite(r.meters)) return null;
      if (r) rd = Math.round(r.meters);
    }
    const meters = rd != null ? rd : Math.round(distM(a.c, b.c) * w.detour);
    const minutes = Math.max(1, Math.ceil(meters / w.speed));
    return minutes <= lim ? { minutes, meters, basis: rd != null ? 'road' : 'approx' } : null;
  }

  // 徒歩の区間の形（地図の線）．a・b は { lat, lon }．経路網が無い・道路に結べない・maxM（既定 4000 m）以内に着かないときは null
  function walkPath(net, a, b, maxM) {
    if (!net.walkGraph || !a || !b) return null;
    const r = net.walkGraph.route(a, b, maxM || 4000);
    return r && isFinite(r.meters) ? r : null;
  }

  // 運行のある停留所名（画面の選択肢用）
  function listPlaces(net, dateStr) {
    const day = net.day(dateStr);
    return day.places.map(p => p.name);
  }

  // 路線ごとの停留所（画面の「路線から選ぶ」用）．[{id,name,kind,stops:[停留所名（路線の並び順）]}]
  function listLines(net, dateStr) {
    const day = net.day(dateStr);
    const byId = new Map();
    for (const p of day.patterns) {
      const names = p.stops.map(i => day.places[i].name);
      let e = byId.get(p.id);
      if (!e) { e = { id: p.id, name: p.name, kind: p.kind, stops: [] }; byId.set(p.id, e); }
      // 最長の並びを土台にし，足りない停留所を元の位置の直後へ挿入する
      if (names.length > e.stops.length) { const old = e.stops; e.stops = names.slice(); mergeStops(e.stops, old); }
      else mergeStops(e.stops, names);
    }
    // 循環・折り返しで同じ停留所が 2 回出るときは最初の位置だけ残す
    for (const e of byId.values()) e.stops = e.stops.filter((n, i) => e.stops.indexOf(n) === i);
    return [...byId.values()];
  }
  // 地点を選ぶ一覧用: 往復の方向別の系統を路線ごと 1 項目にまとめ，停留所を端から端へ重複なく並べる
  // （探索・時刻表の内部の単位は変えない．listLines の結果を加工するだけ）
  function routeBaseName(name) {
    return name.replace(/（[^（）]*[→⇒][^（）]*）\s*$/, '').replace(/\s*[^\s（）]+→[^\s（）]+$/, '').trim();
  }
  function listRoutes(net, dateStr) {
    const groups = new Map();
    for (const l of listLines(net, dateStr)) {
      const key = l.kind + '|' + routeBaseName(l.name);
      const g = groups.get(key);
      if (!g) { groups.set(key, { name: routeBaseName(l.name), kind: l.kind, stops: l.stops.slice(), ids: [l.id] }); continue; }
      g.ids.push(l.id);
      let ex = l.stops.slice();
      const shared = ex.filter(n => g.stops.includes(n));
      if (shared.length >= 2) {
        // 共通の停留所の並びが逆なら反転する
        if (g.stops.indexOf(shared[0]) > g.stops.indexOf(shared[shared.length - 1])) ex.reverse();
      } else if (shared.length === 1) {
        // 共通の停留所が路線の先頭側なら新しい区間を前へ，末尾側なら後ろへつなぐ
        const front = g.stops.indexOf(shared[0]) < g.stops.length / 2;
        if (front !== (ex.indexOf(shared[0]) === ex.length - 1)) ex.reverse();
      }
      mergeStops(g.stops, ex);
    }
    return [...groups.values()];
  }
  function mergeStops(base, extra) {
    let at = -1;
    for (const n of extra) {
      const i = base.indexOf(n);
      if (i >= 0) { at = i; continue; }
      base.splice(at + 1, 0, n); at++;
    }
  }

  // ---------- 読み込み（ブラウザ・Node 共通．fetchJson を差し替え可）----------
  async function load(base, fetchJson) {
    const fj0 = fetchJson || (async url => { const r = await fetch(url); if (!r.ok) throw new Error(url + ' ' + r.status); return r.json(); });
    // データのバージョン（tools/route/build_version.py）．あれば ?v= を付けて更新後の古いキャッシュを避ける
    const ver = await fj0(base + 'route/version.json').catch(() => null);
    const fj = ver && ver.version ? url => fj0(url + '?v=' + ver.version) : fj0;
    const opt = async url => { try { return await fj(url); } catch (e) { return null; } };
    const [manifest, routes, holidays, stopsExtra, fares, walkData] = await Promise.all([
      fj(base + 'manifest.json'), fj(base + 'routes.json'), opt(base + 'holidays.json'),
      opt(base + 'route/stops.json'), opt(base + 'fares.json'), opt(base + 'route/walk.json'),
    ]);
    const net = createNetwork({ manifest, routes, holidays: holidays || [], stopsExtra: stopsExtra || { stops: {}, links: [] }, fares, walkData, regular: {}, special: {} });
    net.dataVersion = ver && ver.version ? ver.version : null;   // 地図の形（journey-map.js の shapes.json）にも同じ ?v= を付ける
    // 同じファイルを複数の日から同時に求めても 1 回だけ取得する（取得中の Promise を共有する．失敗したら次の呼び出しで取り直す）
    const pending = new Map();
    const get = (kind, f) => {
      if (net.raw[kind][f]) return null;
      const key = kind + '/' + f;
      if (!pending.has(key)) {
        pending.set(key, fj(base + key).then(j => { net.raw[kind][f] = j; }).finally(() => pending.delete(key)));
      }
      return pending.get(key);
    };
    // その日のファイルを取得するだけ（日の組み立ては net.day が最初に使うときに行う）
    net.fetchDate = async function (dateStr) {
      const need = net.needFiles(dateStr);
      await Promise.all([...need.regular.map(f => get('regular', f)), ...need.special.map(f => get('special', f))].filter(Boolean));
    };
    net.ensureDate = async function (dateStr) {
      await net.fetchDate(dateStr);
      return net.day(dateStr);
    };
    // 歩行者の経路網（route/walkgraph.json．約 1.7 MB・圧縮後 約 0.6 MB のため，座標の地点を探すときと地図を開くときだけ読む）．
    // 読めたら net.walkGraph に置く．失敗しても例外を出さず null（直線距離の近似のまま探す）
    let graphP = null;
    net.loadWalkGraph = function () {
      if (net.walkGraph) return Promise.resolve(net.walkGraph);
      const WG = typeof WalkGraph !== 'undefined' ? WalkGraph : (typeof require === 'function' ? require('./walk-graph.js') : null);
      if (!WG) return Promise.resolve(null);
      if (!graphP) {
        graphP = fj(base + 'route/walkgraph.json').then(raw => (net.walkGraph = WG.build(raw)))
          .catch(() => { graphP = null; return null; });
      }
      return graphP;
    };
    return net;
  }

  const Planner = { alternatives, walkOnly, walkPath, sortJourneys, _addNeighbors: addNeighbors, _firstTripFrom: firstTripFrom, API_VERSION, DEFAULTS, load, createNetwork, plan, listPlaces, listLines, listRoutes, parseTime, fmtTime, pickRegularEntry, dayKeyFor, normName };
  if (typeof module !== 'undefined' && module.exports) module.exports = Planner;
  else root.Planner = Planner;
})(typeof window !== 'undefined' ? window : globalThis);
