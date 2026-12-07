// ===== route.html: 経路検索ページの画面処理 =====
// 探索は planner.js（画面に依存しない）．この画面は入力・表示・記憶・URL 引数だけを扱う．
(function () {
  'use strict';

  // ---- 翻訳（既存の辞書に，このページ用のキーだけを足す．既存ページは影響を受けない）----
  Object.assign(TRANSLATIONS.ja, {
    'route.title': '経路検索（試験公開）',
    'route.from': '出発', 'route.to': '到着', 'route.date': '日付',
    'route.priority': '表示順',
    'route.prio.time': '早：到着時刻順', 'route.prio.transfers': '楽：乗換回数順', 'route.prio.wait': '待ち時間順',
    'route.prio.ride': '乗車時間順', 'route.prio.fare': '安：安い順', 'route.prio.fareOff': '安：安い順（運賃表の準備中）',
    'route.advanced': '詳細設定', 'route.maxTransfers': '乗換回数の上限', 'route.unlimited': '無制限',
    'route.speed': '歩く速さ',
    'route.speed.slow': 'ゆっくり', 'route.speed.normal': '普通', 'route.speed.fast': '速い',
    'route.maxWait': '乗換待ち時間の上限',
    'route.search': '検索', 'route.placeholder': '駅、バス停',
    'route.note': '時刻表のデータに基づく静的な案内です．遅延・運休は反映されません．小松空港連絡バスの 6 停留所は座標が無く，徒歩の乗換と座標指定の出発地には使えません．',
    'route.unknownPlace': '停留所が見つかりません: ${name}', 'route.loading': '時刻表を読み込み中…',
    'route.none': '条件に合う経路がありません．時刻・日付・乗換回数の上限を変えてみてください．',
    'route.why.limit': '乗換${n}回以上にすると経路があります（今の上限では出ません）．詳細設定の乗換回数の上限か乗換待ち時間の上限を上げてください．',
    'route.why.afterLast': 'この日は ${t} 発が最終で，指定の時刻以降に出る便がありません．',
    'route.why.beforeFirst': 'この日は ${t} 着が最も早く，指定の時刻までに着く便がありません．',
    'route.why.unconnected': 'この日のダイヤでは，この 2 地点を結ぶ路線の組み合わせがありません（徒歩の乗換の範囲も含む）．',
    'route.why.nextDay': '翌日（${d}）の始発は ${t} 発 → ${a} 着です．日付を翌日にして探してください．',
    'route.why.window': '指定の時刻から 3 時間以内に便が無いため，範囲を広げて表示しています（最も近い便は ${t}）．',
    'route.count': '${n} 件の候補のうち上位 ${m} 件', 'route.countDay': 'この日の経路 ${n} 件', 'route.countDayNow': 'この日の経路 ${n} 件（${t} 以降は ${m} 件）', 'route.transfers': '乗換${n}回', 'route.direct': '直通',
    'route.total': '合計', 'route.wait': '待ち', 'route.ride': '乗車', 'route.walkMin': '徒歩', 'route.fare': '運賃',
    'route.basis.road': '道のり約 ${m} m（OSM の歩行者の道）', 'route.basis.approx': '直線距離からの概算 約 ${m} m', 'route.basis.fixed': '個別に決めた値',
    'route.walkLeg': '徒歩', 'route.waitMin': '待ち${n}分', 'route.tight': '乗り遅れに注意',
    'route.walkFaster': '徒歩なしの最良より ${n} 分速い', 'route.walkSame': '徒歩なしの最良と同じ時間',
    'route.best': '最上位', 'route.today': '本日', 'route.min': '分', 'route.yen': '円', 'route.fareUnknown': '運賃は未収集の区間を含みます',
    'route.dayErr': 'この日のダイヤを読み込めませんでした',
    'route.jump': '時刻へ移動', 'route.here': '現在地', 'route.hereLabel': '現在地', 'route.pinSub': 'JAIST MAP の地点', 'route.hereWait': '現在地を取得中…',
    'route.hereErr': '現在地を取得できませんでした（位置情報の許可を確認してください）', 'route.hereUnsupported': 'この端末では現在地を取得できません',
    'route.noNearby': '近くに停留所がありません（徒歩 15 分以内）',
    'route.farStops': '徒歩 15 分以内に停留所が無いため，徒歩 30 分以内の停留所から探しました．',
    'route.noNearbyFar': '徒歩 30 分以内に停留所がありません．', 'route.gmaps': 'Google マップで経路を見る',
    'route.walkOnlyMax': '表示する徒歩のみ経路の時間上限', 'route.walkOnlyOff': '表示しない', 'route.walkOnly': '歩くだけ 約 ${n} 分',
    'route.slowerThanWalk': '歩く方が早い',
    'route.when': '日時', 'route.whenTitle': '日時を指定', 'route.now': '現在時刻', 'route.cancel': 'キャンセル', 'route.ok': '決定',
    'route.hour': '時', 'route.minute': '分', 'route.nowLabel': '現在時刻',
    'route.mode.depart': '出発', 'route.mode.arrive': '到着', 'route.mode.first': '始発', 'route.mode.last': '終電',
    'route.tab.fast': '早', 'route.tab.cheap': '安', 'route.tab.easy': '楽', 'route.tab.time': '到着時刻順', 'route.tab.fare': '運賃順',
    'route.tab.transfers': '乗換回数順', 'route.tab.more': 'その他の順', 'route.fareOff': '運賃表の準備中', 'route.tab.fareOff': '準備中',
    'route.favs': 'お気に入り', 'route.favSave': 'お気に入りに保存', 'route.favDup': 'この条件は保存済みです．',
    'route.favSaved': 'お気に入りに保存しました．メイン画面の星の一覧にも表示されます．', 'route.favNeed': '出発と到着を入力してから保存してください．',
    'route.walkBoard': '徒歩${n}分・${s}から乗車', 'route.walkAlight': '${s}で降りて徒歩${n}分',
    'route.altBtn': '後の便', 'route.altNone': '乗換の時刻以降に選べる便がありません', 'route.altArr': '着',
    'route.gain': '時間がほとんど縮まない乗換を除く',
    'route.advReset': '既定に戻す', 'route.advDefault': '既定', 'route.advSumTr': '乗換 ${v} 回まで', 'route.advSumWait': '乗換待ち ${v}まで',
    'route.advSumSpeed': '歩く速さ ${v}', 'route.advSumWalk': '徒歩のみ ${v}まで', 'route.advSumWalkOff': '徒歩のみ経路なし', 'route.advSumGain': '乗換の絞り込みなし',
  });
  Object.assign(TRANSLATIONS.en, {
    'route.title': 'Route search (trial)',
    'route.from': 'From', 'route.to': 'To', 'route.date': 'Date',
    'route.priority': 'Sort by',
    'route.prio.time': 'Fast: by arrival time', 'route.prio.transfers': 'Easy: by transfers', 'route.prio.wait': 'By waiting time',
    'route.prio.ride': 'By riding time', 'route.prio.fare': 'Cheap: by fare', 'route.prio.fareOff': 'Cheap: by fare (fare table pending)',
    'route.advanced': 'Advanced', 'route.maxTransfers': 'Max transfers', 'route.unlimited': 'Unlimited',
    'route.speed': 'Walking speed',
    'route.speed.slow': 'Slow', 'route.speed.normal': 'Normal', 'route.speed.fast': 'Fast',
    'route.maxWait': 'Max transfer wait',
    'route.search': 'Search', 'route.placeholder': 'Station, bus stop',
    'route.note': 'Static guidance from timetable data. Delays and cancellations are not reflected. The 6 Komatsu Airport bus stops have no coordinates, so they cannot be used for walking transfers or coordinate-based origins.',
    'route.unknownPlace': 'Stop not found: ${name}', 'route.loading': 'Loading timetables…',
    'route.none': 'No route found. Try changing the time, date or transfer limit.',
    'route.why.limit': 'A route exists with ${n}+ transfer(s). Raise the transfer or waiting limit.',
    'route.why.afterLast': 'The last departure that day is ${t}; nothing runs at or after your time.',
    'route.why.beforeFirst': 'The earliest arrival that day is ${t}; nothing arrives by your time.',
    'route.why.unconnected': 'No combination of routes (including walking transfers) connects these two places on this date.',
    'route.why.nextDay': 'Next day (${d}): first departure ${t}, arriving ${a}. Change the date to search it.',
    'route.why.window': 'No service within 3 hours of your time, so the search range was widened (nearest: ${t}).',
    'route.count': 'Top ${m} of ${n} candidates', 'route.countDay': '${n} routes on this day', 'route.countDayNow': '${n} routes on this day (${m} from ${t})', 'route.transfers': '${n} transfer(s)', 'route.direct': 'Direct',
    'route.total': 'Total', 'route.wait': 'Waiting', 'route.ride': 'Riding', 'route.walkMin': 'Walking', 'route.fare': 'Fare',
    'route.basis.road': 'about ${m} m on OSM walking paths', 'route.basis.approx': 'estimated from straight-line distance, about ${m} m', 'route.basis.fixed': 'set individually',
    'route.walkLeg': 'Walk', 'route.waitMin': 'Wait ${n} min', 'route.tight': 'Tight connection',
    'route.walkFaster': '${n} min faster than the best without walking', 'route.walkSame': 'Same time as the best without walking',
    'route.best': 'Top', 'route.today': 'Today', 'route.min': 'min', 'route.yen': 'JPY', 'route.fareUnknown': 'Fare is unknown for some sections',
    'route.dayErr': 'Could not load the timetable for this day',
    'route.jump': 'Jump to time', 'route.here': 'My location', 'route.hereLabel': 'My location', 'route.pinSub': 'JAIST MAP place', 'route.hereWait': 'Getting your location…',
    'route.hereErr': 'Could not get your location (check the location permission)', 'route.hereUnsupported': 'Location is not available on this device',
    'route.noNearby': 'No stop within a 15-minute walk',
    'route.farStops': 'No stop within a 15-minute walk, so routes from stops within a 30-minute walk are shown.',
    'route.noNearbyFar': 'No stop within a 30-minute walk.', 'route.gmaps': 'Open directions in Google Maps',
    'route.walkOnlyMax': 'Max time for walk-only routes', 'route.walkOnlyOff': 'Hide', 'route.walkOnly': 'Walk only: about ${n} min',
    'route.slowerThanWalk': 'Walking is faster',
    'route.when': 'Date & time', 'route.whenTitle': 'Choose date and time', 'route.now': 'Now', 'route.cancel': 'Cancel', 'route.ok': 'OK',
    'route.hour': 'Hour', 'route.minute': 'Minute', 'route.nowLabel': 'now',
    'route.mode.depart': 'Depart', 'route.mode.arrive': 'Arrive', 'route.mode.first': 'First', 'route.mode.last': 'Last',
    'route.tab.fast': 'Fast', 'route.tab.cheap': 'Cheap', 'route.tab.easy': 'Easy', 'route.tab.time': 'by arrival', 'route.tab.fare': 'by fare',
    'route.tab.transfers': 'by transfers', 'route.tab.more': 'Other order', 'route.fareOff': 'fare table pending', 'route.tab.fareOff': 'pending',
    'route.favs': 'Favorites', 'route.favSave': 'Save to favorites', 'route.favDup': 'This search is already saved.',
    'route.favSaved': 'Saved to favorites. It also appears in the star list on the main screen.', 'route.favNeed': 'Enter the origin and destination before saving.',
    'route.walkBoard': 'Walk ${n} min, board at ${s}', 'route.walkAlight': 'Get off at ${s}, walk ${n} min',
    'route.altBtn': 'Later trips', 'route.altNone': 'No later trips from this transfer', 'route.altArr': 'arr.',
    'route.gain': 'Skip transfers that barely save time',
    'route.advReset': 'Reset', 'route.advDefault': 'Default', 'route.advSumTr': 'up to ${v} transfers', 'route.advSumWait': 'transfer wait up to ${v}',
    'route.advSumSpeed': 'walking ${v}', 'route.advSumWalk': 'walk-only up to ${v}', 'route.advSumWalkOff': 'no walk-only route', 'route.advSumGain': 'all transfers',
  });

  const $ = id => document.getElementById(id);
  const MEMORY_KEY = 'routeLastSelection';
  const MEMORY_TTL_MIN = 30;
  const WALK_MAX_METERS = 400;   // 歩く距離の上限（画面からは変えない）
  let net = null, places = [];
  let mapPins = [];   // JAIST MAP の地点 [{ title, lat, lon }]（map-pins.js．取得できなければ空のまま）
  let herePos = null;   // 「現在地」ボタンで取った座標（保存せず，入力欄には「現在地」の印だけを置く）
  const labeled = new Map();   // 表示名 → 座標（URL の toName・fromName．入力欄には表示名を置く）
  const FAR_MAX_MIN = 30;       // 徒歩 15 分以内に停留所が無い地点だけ，候補の停留所をこの分まで広げる
  let nearMin = 15;             // 今の検索の候補の停留所までの徒歩の上限（分）
  let endLabel = { from: null, to: null };   // 結果の「出発地」「目的地」の代わりに表示する名前
  let cur = null;       // 今の一覧: { journeys, date, q, noWalk }   // URL 引数の時刻（最初の検索だけに使う）

  // ---- 日付・時刻 ----
  const pad = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const nowDate = () => (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  // 日付の選択肢は過去 7 日から 7 日先まで（過去は乗った経路の確かめなどに使う）．今日の位置は TODAY_IDX
  const PAST_DAYS = 7, FUTURE_DAYS = 7, TODAY_IDX = PAST_DAYS;
  function buildDateSelect(keep) {
    const sel = $('rt-date'); sel.innerHTML = '';
    const base = nowDate();
    for (let i = -PAST_DAYS; i <= FUTURE_DAYS; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      const o = document.createElement('option');
      o.value = ymd(d);
      const dow = t('header.dow.' + d.getDay());
      o.textContent = d.getFullYear() + '/' + pad(d.getMonth() + 1) + '/' + pad(d.getDate()) + '(' + dow + ')';   // 2026/12/08(火)
      sel.appendChild(o);
    }
    sel.selectedIndex = TODAY_IDX;
    if (keep) sel.value = keep;
  }

  // ---- 停留所の入力 ----
  // 入力欄を押すと開く停留所の一覧（stop-suggest.js）の候補．英語名でも絞り込めるようにし，英語の表示では英語名を主に出す
  // JAIST MAP の地点を先頭にまとめ（名前順），その後に停留所を名前順に並べる．地点には小さな印を添え，選ぶと座標で探す（labeled）
  // 絞り込んだときも地点を先にする（stop-suggest.js の top）
  function stopItems() {
    const stops = places.map(n => {
      const en = STOP_NAMES_EN[n] || null, tn = tStop(n);
      return tn !== n ? { value: n, label: tn, sub: n, en } : { value: n, en };
    });
    const pins = mapPins.map(p => ({ value: p.title, sub: t('route.pinSub'), top: true }))
      .sort((a, b) => a.value.localeCompare(b.value, 'ja'));
    return pins.concat(stops);
  }
  // 入力を停留所名（または座標）に解決する．曖昧なときは null
  function resolveInput(text) {
    const s = text.trim();
    const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s);
    if (m) return { lat: +m[1], lon: +m[2] };
    if (labeled.has(s)) return labeled.get(s);
    if (herePos && s === t('route.hereLabel')) return herePos;
    if (places.includes(s)) return s;
    const low = s.toLowerCase();
    const en = places.filter(n => tStop(n).toLowerCase() === low);
    if (en.length === 1) return en[0];
    const pre = places.filter(n => n.startsWith(s) || tStop(n).toLowerCase().startsWith(low));
    if (pre.length === 1) return pre[0];
    return null;
  }

  // ---- 記憶（直近の選択．30 分以内に戻ったときだけ復元）----
  function saveMemory() {
    try {
      localStorage.setItem(MEMORY_KEY, JSON.stringify({
        from: $('rt-from').value, to: $('rt-to').value, dayOffset: $('rt-date').selectedIndex - TODAY_IDX,
        labeled: [$('rt-from').value, $('rt-to').value].filter(v => labeled.has(v)).map(v => [v, labeled.get(v)]),
        prio: $('rt-prio').value,
        maxtr: $('rt-maxtr').value, speed: $('rt-speed').value,
        maxwait: $('rt-maxwait').value, gain: $('rt-gain').checked, walkonly: $('rt-walkonly').value,
        savedDate: ymd(nowDate()), savedAt: Date.now(),
      }));
    } catch (e) { /* 保存できない環境では何もしない */ }
  }
  function restoreMemory() {
    try {
      const v = JSON.parse(localStorage.getItem(MEMORY_KEY) || 'null');
      if (!v || Date.now() - v.savedAt > MEMORY_TTL_MIN * 60000 || v.savedDate !== ymd(nowDate())) return false;
      (v.labeled || []).forEach(([k, c]) => labeled.set(k, c));
      $('rt-from').value = v.from === t('route.hereLabel') ? '' : (v.from || ''); $('rt-to').value = v.to || '';
      const di = TODAY_IDX + (Number.isInteger(v.dayOffset) ? v.dayOffset : 0);
      if (di >= 0 && di < $('rt-date').options.length) $('rt-date').selectedIndex = di;
      for (const [id, key] of [['rt-prio', 'prio'], ['rt-maxtr', 'maxtr'], ['rt-speed', 'speed'], ['rt-maxwait', 'maxwait'], ['rt-walkonly', 'walkonly']]) {
        const el = $(id);
        if (v[key] !== undefined && [...el.options].some(o => o.value === v[key] && !o.disabled)) el.value = v[key];
      }
      $('rt-gain').checked = v.gain !== false;
      return true;
    } catch (e) { return false; }
  }

  // ---- URL 引数（JAIST MAP などからの起動．読み取りは route-query.js，仕様は docs/map-integration.md）----
  // ?to=名前|緯度,経度 &toName=表示名 &from=名前|緯度,経度|here（省略時は JAIST）&fromName=… &date=YYYY-MM-DD
  // &depart=HH:MM | &arrive=HH:MM &prio=time|transfers|wait|ride|fare &auto=0（自動で探さない）
  // 戻り値: 引数が無ければ null，あれば RouteQuery.parse の結果
  function applyUrlParams() {
    const u = RouteQuery.parse(location.search);
    if (!u) return null;
    const put = (id, p) => {
      if (!p || p.kind === 'here') return;   // 現在地は起動の最後に取得する
      if (p.kind === 'coord' && p.label) { labeled.set(p.label, p.value); $(id).value = p.label; return; }
      $(id).value = p.kind === 'coord' ? p.value.lat + ',' + p.value.lon : p.value;
    };
    put('rt-from', u.from); put('rt-to', u.to);
    if (u.date && [...$('rt-date').options].some(o => o.value === u.date)) $('rt-date').value = u.date;
    // 画面は選んだ日の経路の一覧．depart= はその時刻の位置まで移る目印，arrive= は最初の 1 回だけ到着指定で探す
    // depart= は出発のその時刻，arrive= は到着のその時刻にする（日時の欄に表示し，検索のたびに使う）
    const hm = s => s.replace(/^(\d):/, '0$1:');
    if (u.arrive) { $('rt-mode').value = 'arrive'; $('rt-jump').value = hm(u.arrive); }
    else if (u.depart) { $('rt-mode').value = 'depart'; $('rt-jump').value = hm(u.depart); }
    if (u.prio && [...$('rt-prio').options].some(o => o.value === u.prio && !o.disabled)) $('rt-prio').value = u.prio;
    return u;
  }

  // ---- 現在地（探索は端末の中で完結し，座標は送らない・保存しない）----
  function useHere() {
    const st = $('rt-status');
    if (!navigator.geolocation) { st.textContent = t('route.hereUnsupported'); return; }
    st.textContent = t('route.hereWait');
    navigator.geolocation.getCurrentPosition(pos => {
      herePos = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      $('rt-from').value = t('route.hereLabel'); st.textContent = ''; saveMemory();
      updateFavStar();
      if ($('rt-to').value) search();
    }, () => { st.textContent = t('route.hereErr'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  // ---- 検索の実行 ----
  function options() {
    const mt = $('rt-maxtr').value;
    return {
      priority: $('rt-prio').value,
      maxTransfers: mt === 'unlimited' ? null : +mt,
      maxWaitMin: +$('rt-maxwait').value,
      minGainPerTransfer: $('rt-gain').checked ? 3 : 0,
      walk: { enabled: true, maxMeters: WALK_MAX_METERS, speed: +$('rt-speed').value },
      nearMaxMin: nearMin,
    };
  }

  async function search() {
    const st = $('rt-status'), out = $('rt-results');
    const from = resolveInput($('rt-from').value), to = resolveInput($('rt-to').value);
    openMaps.forEach(m => m.destroy()); openMaps = [];
    out.innerHTML = '';
    if (!from) { st.textContent = t('route.unknownPlace', { name: $('rt-from').value }); return; }
    if (!to) { st.textContent = t('route.unknownPlace', { name: $('rt-to').value }); return; }
    $('rt-tabs').hidden = false;
    const date = $('rt-date').value;
    nearMin = 15;
    st.textContent = t('route.loading');
    try { await net.ensureDate(date); } catch (e) { st.textContent = t('route.dayErr'); return; }
    const o = options();
    const q = Object.assign({ date, from, to }, o);
    // 時刻は指定させず，選んだ日の全出発を一覧にする（到着指定の URL 引数だけは最初の 1 回その時刻で探す）
    // 到着は指定の時刻までに着く上位の候補，出発・始発・終電はその日の全出発の一覧（出発は指定の時刻へ，終電は最後の便へ移る）
    const mode = $('rt-mode').value, tm = $('rt-jump').value;
    const arriveAt = mode === 'arrive' && tm ? tm : null;
    q.mode = mode;
    if (arriveAt) q.arrive = arriveAt; else Object.assign(q, { depart: '00:00', window: 2000, results: 1000 });
    endLabel = { from: labeled.has($('rt-from').value.trim()) ? $('rt-from').value.trim() : null, to: labeled.has($('rt-to').value.trim()) ? $('rt-to').value.trim() : null };
    // 歩くだけ（上限の分以内なら一覧の先頭に表示し，それより時間のかかる経路に「歩く方が早い」と添える）
    const wo = Planner.walkOnly(net, { date, from, to, walk: o.walk, walkOnlyMaxMin: +$('rt-walkonly').value });
    const woCard = wo ? '<div class="card rt-walkonly"><span class="rt-wo-title">' + esc(t('route.walkOnly', { n: wo.minutes })) + '</span><span class="rt-wo-sub">'
      + esc(t('route.basis.' + wo.basis, { m: Math.round(wo.meters / 10) * 10 })) + '</span></div>' : '';
    q.walkOnly = wo;
    let r = Planner.plan(net, q), far = false;
    const hasCoord = typeof from === 'object' || typeof to === 'object';
    if (r.error === 'unknown-place' && hasCoord) {
      // 徒歩 15 分以内に停留所が無い地点（JAIST MAP の遠いピンなど）は，候補の停留所を徒歩 30 分まで広げる
      nearMin = q.nearMaxMin = FAR_MAX_MIN;
      r = Planner.plan(net, q); far = r.error !== 'unknown-place';
    }
    if (r.error === 'unknown-place') {
      st.textContent = hasCoord ? t('route.noNearbyFar') : t('route.unknownPlace', { name: $('rt-from').value + ' / ' + $('rt-to').value });
      // 行き先が座標（現在地を除く）なら Google マップの経路を案内する．現在地の座標は外へ送らない
      if (hasCoord && typeof to === 'object' && to !== herePos) {
        out.innerHTML = '<p class="rt-note"><a href="' + esc(RouteQuery.googleTransitUrl(to)) + '" target="_blank" rel="noopener">' + esc(t('route.gmaps')) + '</a></p>';
      }
      out.innerHTML = woCard + out.innerHTML;
      return;
    }
    // 今日は今の時刻（depart= があればその時刻）より前の出発を薄くし，最初の候補へ移る
    const nd = nowDate();
    const refStr = mode === 'first' || mode === 'last' ? null : tm || (date === ymd(nd) ? pad(nd.getHours()) + ':' + pad(nd.getMinutes()) : null);
    const ref = refStr ? Planner.parseTime(refStr) : null;
    if (!arriveAt) q.ref = ref;
    const remain = ref === null ? 0 : r.journeys.filter(j => j.dep >= ref).length;
    st.textContent = !r.journeys.length ? '' : arriveAt ? t('route.count', { n: r.count, m: r.journeys.length })
      : ref === null ? t('route.countDay', { n: r.journeys.length }) : t('route.countDayNow', { n: r.journeys.length, m: remain, t: refStr });
    const farNote = woCard + (far ? '<p class="rt-note">' + esc(t('route.farStops')) + '</p>' : '');
    if (!r.journeys.length) { out.innerHTML = farNote + '<p class="rt-note">' + esc(await noneMessage(r, date)) + '</p>'; saveMemory(); return; }
    out.innerHTML = farNote;
    if (r.widened) out.innerHTML += '<p class="rt-note">' + esc(t('route.why.window', { t: Planner.fmtTime(r.edge) })) + '</p>';
    // 徒歩を使う候補には，徒歩なしの最良との差を添える
    let noWalk = null;
    if (o.walk.enabled && r.journeys.some(j => j.legs.some(l => l.type === 'walk' && l.from !== '出発地' && l.to !== '目的地'))) {
      const r2 = Planner.plan(net, Object.assign({}, q, { walk: Object.assign({}, o.walk, { enabled: false }), results: 1 }));
      noWalk = r2.journeys[0] || null;
    }
    updateFavStar();
    q.nextIdx = ref === null ? -1 : r.journeys.findIndex(j => j.dep >= ref);
    cur = { journeys: r.journeys.slice(), date, q, noWalk, head: out.innerHTML, picked: false };
    renderList();
    if (mode === 'last') {
      const last = out.querySelector('.rt-j.rt-lastdep');
      if (last) last.scrollIntoView({ block: 'center' });
    } else if (!arriveAt && ref !== null && q.priority === 'time') {
      const first = out.querySelector('.rt-j:not(.rt-past)');
      if (first && first !== out.querySelector('.rt-j')) first.scrollIntoView({ block: 'start' });
    }
    saveMemory();
  }

  // 一覧の描画（乗換の選び直しで経路が変わったときも，開いている行を保ったまま描き直す）
  function renderList(open) {
    const out = $('rt-results');
    openMaps.forEach(m => m.destroy()); openMaps = [];
    const keep = open || new Set();
    const deps = cur.journeys.map(j => j.dep);
    cur.q.edgeIdx = !deps.length ? -1 : deps.indexOf(cur.q.mode === 'last' ? Math.max(...deps) : Math.min(...deps));
    out.innerHTML = cur.head + '<div class="card rt-list">' + cur.journeys.map((j, i) => renderJourney(j, i, cur.noWalk, cur.q)).join('') + '</div>';
    out.querySelectorAll('.rt-j').forEach(row => {
      const hd = row.querySelector('.trip-header');
      if (keep.has(+row.dataset.idx)) { row.classList.add('expanded'); hd.setAttribute('aria-expanded', 'true'); }
      const toggle = () => { const on = row.classList.toggle('expanded'); hd.setAttribute('aria-expanded', on); };
      hd.addEventListener('click', toggle);
      hd.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } });
    });
    out.querySelectorAll('.rt-alt-btn').forEach(b => b.addEventListener('click', () => toggleAlts(b)));
    bindMaps(out, cur.journeys, cur.date, cur.q);
  }

  // 乗換の停留所から先の後の便（降りる区間の番号 data-leg）を 3〜5 件出し，選ぶと詳細の後半が入れ替わる
  function toggleAlts(b) {
    const row = b.closest('.rt-j'), i = +row.dataset.idx, k = +b.dataset.leg;
    const box = b.nextElementSibling;
    if (box && box.classList.contains('rt-alts')) { box.remove(); b.setAttribute('aria-expanded', 'false'); return; }
    const alts = Planner.alternatives(net, cur.q, cur.journeys[i], k, 5);
    const el = document.createElement('div'); el.className = 'rt-alts';
    el.innerHTML = alts.length ? alts.map((a, n) => `<button type="button" class="rt-alt" data-n="${n}"${a.same ? ' aria-current="true"' : ''}><span>${Planner.fmtTime(a.legs[k + 1].dep)}</span><span>${a.arrStr} ${esc(t('route.altArr'))}</span><small>${esc(dur(a.total))}${a.transfers ? ' · ' + esc(t('route.transfers', { n: a.transfers })) : ''}</small></button>`).join('')
      : `<div class="rt-alt-empty">${esc(t('route.altNone'))}</div>`;
    b.after(el); b.setAttribute('aria-expanded', 'true');
    el.querySelectorAll('.rt-alt').forEach(btn => btn.addEventListener('click', () => {
      // 選んだ経路を入れて表示順の条件で並べ直し，開いていた行は経路の同一性で引き継ぐ
      const openJ = [...document.querySelectorAll('.rt-j.expanded')].map(x => cur.journeys[+x.dataset.idx]);
      const picked = alts[+btn.dataset.n];
      openJ.push(picked);
      cur.journeys[i] = picked; cur.picked = true;
      Planner.sortJourneys(cur.journeys, cur.q.priority, false);
      const ref = cur.q.ref;
      cur.q.nextIdx = ref == null ? -1 : cur.journeys.findIndex(j => j.dep >= ref);
      renderList(new Set(openJ.map(j => cur.journeys.indexOf(j)).filter(x => x >= 0)));
    }));
  }

  // 経路が 0 件のときの理由の文（planner.js の reason）．終発後は翌日の始発も添える
  async function noneMessage(r, date) {
    const w = k => t('route.why.' + k, k === 'limit' ? { n: r.needTransfers } : { t: r.edge === undefined ? '' : Planner.fmtTime(r.edge) });
    if (r.reason === 'limit') return w('limit');
    if (r.reason === 'unconnected') return w('unconnected');
    if (r.reason === 'before-first') return w('beforeFirst');
    if (r.reason !== 'after-last') return t('route.none');
    let msg = w('afterLast');
    const opts = [...$('rt-date').options].map(o => o.value), k = opts.indexOf(date);
    if (k >= 0 && k + 1 < opts.length) {
      try {
        const nd = opts[k + 1]; await net.ensureDate(nd);
        const q = Object.assign({ date: nd, from: resolveInput($('rt-from').value), to: resolveInput($('rt-to').value), depart: '00:00' }, options());
        const n = Planner.plan(net, Object.assign(q, { results: 1, window: 1440 }));
        const j = n.journeys[0];
        if (j) msg += t('route.why.nextDay', { d: nd, t: j.depStr, a: j.arrStr });
      } catch (e) { /* 翌日の探索に失敗したときは終発の案内だけ */ }
    }
    return msg;
  }

  // 候補ごとの地図（押すと開き，もう一度押すと閉じる．開いている間だけ動かす）
  let openMaps = [];
  function bindMaps(out, journeys, date, q) {
    openMaps.forEach(m => m.destroy()); openMaps = [];
    if (typeof L === 'undefined' || typeof JourneyMap === 'undefined') { out.querySelectorAll('.rt-mapbtn').forEach(b => b.remove()); return; }
    out.querySelectorAll('.rt-mapbtn').forEach(b => b.addEventListener('click', () => {
      const card = b.closest('.rt-detail'), ex = card.querySelector('.jm-wrap');
      if (ex) {
        const k = openMaps.findIndex(m => m.box === ex); if (k >= 0) { openMaps[k].destroy(); openMaps.splice(k, 1); }
        ex.remove(); b.setAttribute('aria-expanded', 'false'); return;
      }
      const box = document.createElement('div'); box.className = 'jm-wrap';
      card.appendChild(box); b.setAttribute('aria-expanded', 'true');
      const h = JourneyMap.attach(box, journeys[+b.dataset.map], net, date, q, () => { box.remove(); b.setAttribute('aria-expanded', 'false'); });
      h.box = box; openMaps.push(h);
    }));
  }

  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const dur = m => (m >= 60 ? Math.floor(m / 60) + (currentLang === 'ja' ? '時間' : 'h ') : '') + (m % 60) + t('route.min');
  const placeName = n => (n === '出発地' ? endLabel.from || (currentLang === 'ja' ? '出発地' : 'Origin') : n === '目的地' ? endLabel.to || (currentLang === 'ja' ? '目的地' : 'Destination') : tStop(n));

  // 徒歩の根拠: road=OSM の歩行者の道のり，approx=直線距離からの概算，fixed=個別に決めた値
  function walkBasis(l) {
    if (!l.basis) return '';
    const key = 'route.basis.' + l.basis;
    return ' · ' + esc(t(key, { m: l.meters == null ? '' : Math.round(l.meters / 10) * 10 }));
  }

  // 検索タブ（search.js）の trip-item と同じ見た目: 1 行の要約を押すと区間ごとの詳細が開く
  const MAP_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/></svg>';
  const CHEVRON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M6 9l6 6 6-6"/></svg>';

  function renderDetail(j, i, noWalk) {
    const hasWalk = j.legs.some(l => l.type === 'walk');
    const f = Planner.fmtTime;
    const row = (name, times) => `<div class="seg-stop-row${times.length > 1 ? ' seg-stop-transfer' : ''}"><span class="seg-stop-name">${esc(placeName(name))}</span><div class="seg-stop-times-col">${times.join('')}</div></div>`;
    const tm = (x, key) => `<span class="seg-stop-time">${f(x)} ${esc(t(key))}</span>`;
    let h = '<div class="trip-segments">';
    j.legs.forEach((l, k) => {
      const prev = j.legs[k - 1], next = j.legs[k + 1];
      if (!prev) h += row(l.from, [tm(l.dep, 'trip.dep')]);
      if (l.type === 'walk') {
        h += `<div class="seg-transfer walk">${esc(t('route.walkLeg'))} ${l.minutes}${esc(t('route.min'))}${walkBasis(l)}</div>`;
      } else {
        const rname = currentLang === 'ja' ? (l.routeName || l.routeId) : (typeof SEG_ROUTE_NAMES_EN !== 'undefined' && SEG_ROUTE_NAMES_EN[l.routeName]) || l.routeName;
        const via = l.stops.length > 2 ? ' · ' + l.stops.length + ' ' + (currentLang === 'ja' ? '停車' : 'stops') : '';
        h += `<div class="seg-transfer rt-ride">${esc(rname)}${via}</div>`;
      }
      if (!next) { h += row(l.to, [tm(l.arr, 'trip.arr')]); return; }
      const w = next.dep - l.arr;
      const tight = w <= 3 && l.type === 'trip' && next.type === 'trip' ? ' <span class="rt-warn">' + esc(t('route.tight')) + '</span>' : '';
      const parts = [tm(l.arr, 'trip.arr')];
      if (w > 0) parts.push(`<div class="seg-transfer walk">${esc(t('route.waitMin', { n: w }))}${tight}</div>`);
      parts.push(tm(next.dep, 'trip.dep'));
      if (l.type === 'trip' && (next.type === 'trip' || (next.type === 'walk' && k + 2 < j.legs.length))) {
        parts.push(`<button type="button" class="rt-alt-btn" data-leg="${k}" aria-expanded="false" title="${esc(t('route.altBtn'))}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>${esc(t('route.altBtn'))}</button>`);
      }
      h += row(l.to, parts);
    });
    const sum = [];
    if (j.wait) sum.push([t('route.wait'), j.wait]);
    sum.push([t('route.ride'), j.ride]);
    if (j.walk) sum.push([t('route.walkMin'), j.walk]);
    h += `<div class="rt-sum">${sum.map(([k, v]) => esc(k) + ' ' + esc(dur(v))).join(' · ')}</div>`;
    if (noWalk && hasWalk && i === 0) {
      const d = noWalk.arr - j.arr;
      h += `<div class="rt-sum">${esc(d > 0 ? t('route.walkFaster', { n: d }) : t('route.walkSame'))}</div>`;
    }
    h += `<button type="button" class="rt-mapbtn" data-map="${i}" aria-expanded="false" title="${esc(t('route.map'))}">${MAP_SVG}</button></div>`;
    return h;
  }

  function renderJourney(j, i, noWalk, q) {
    const past = q.ref != null && j.dep < q.ref;
    const isNext = q.ref != null && !past && q.priority === 'time' && i === q.nextIdx;
    const cls = 'trip-item rt-j' + (past ? ' past rt-past' : '') + (isNext ? ' next-dep' : '') + (q.mode === 'last' && i === q.edgeIdx ? ' rt-lastdep' : '');
    // 始発・終電は，一覧で出発が最も早い・遅い経路に印を付ける（renderList が edgeIdx を求める）
    const edge = (q.mode === 'first' || q.mode === 'last') && i === q.edgeIdx;
    const badge = edge ? `<span class="next-dep-badge">${esc(t('route.mode.' + q.mode))}</span>`
      : isNext ? `<span class="next-dep-badge">${esc(t('trip.nextDep'))}</span>` : (i === 0 && q.ref == null && q.mode !== 'first' && q.mode !== 'last' ? `<span class="next-dep-badge">${esc(t('route.best'))}</span>` : '');
    const meta = [`<span class="trip-duration">${esc(dur(j.total))}</span>`];
    // 出発・到着の端の徒歩（停留所名の出発地・到着地の隣の停留所，座標の出発地）
    const L = j.legs, aw = L[0].type === 'walk' ? L[0] : null, ew = L.length > 1 && L[L.length - 1].type === 'walk' ? L[L.length - 1] : null;
    if (j.transfers > 0) meta.push(`<span class="trip-transfers">${esc(t('route.transfers', { n: j.transfers }))}</span>`);
    else if (!aw && !ew) meta.push(`<span class="trip-duration">${esc(t('route.direct'))}</span>`);
    if (aw) meta.push(`<span class="rt-walkmeta">${esc(t('route.walkBoard', { n: aw.minutes, s: placeName(L[1].from) }))}</span>`);
    if (ew) meta.push(`<span class="rt-walkmeta">${esc(t('route.walkAlight', { n: ew.minutes, s: placeName(ew.from) }))}</span>`);
    if (j.fare !== null) meta.push(`<span class="trip-duration">${j.fare}${esc(t('route.yen'))}</span>`);
    if (q.walkOnly && j.total > q.walkOnly.minutes) meta.push(`<span class="rt-warn">${esc(t('route.slowerThanWalk'))}</span>`);
    return `<div class="${cls}" data-idx="${i}"><div class="trip-header" role="button" tabindex="0" aria-expanded="false"><div class="trip-header-content"><div class="trip-times"><span class="trip-dep">${j.depStr}</span><span class="trip-arrow">&rarr;</span><span class="trip-arr">${j.arrStr}</span>${badge}</div><div class="trip-meta">${meta.join('')}</div></div><span class="trip-expand-btn">${CHEVRON}</span></div><div class="trip-segments-wrapper"><div class="trip-segments-inner rt-detail">${renderDetail(j, i, noWalk)}</div></div></div>`;
  }

  // ---- お気に入り（route-favorites.js．保存先はメイン画面と同じ localStorage の favorites）----
  // 入力欄の値を保存用の地点にする．表示名の座標は座標と表示名，現在地は 'here'（座標は保存しない），停留所名は解決した名前
  function favSide(id) {
    const s = $(id).value.trim();
    if (!s) return null;
    if (labeled.has(s)) { const c = labeled.get(s); return { value: c.lat + ',' + c.lon, label: s }; }
    if (herePos && s === t('route.hereLabel')) return { value: 'here', label: null };
    const r = resolveInput(s);
    if (!r) return null;
    return typeof r === 'string' ? { value: r, label: null } : { value: r.lat + ',' + r.lon, label: null };
  }
  const favText = p => p.label || (p.value === 'here' ? t('route.hereLabel') : tStop(p.value));
  const favName = f => f.name || (f.from + ' → ' + f.to);
  function currentFavQuery() {
    const from = favSide('rt-from'), to = favSide('rt-to');
    return from && to ? { from, to, query: RouteFav.makeQuery(from, to, $('rt-prio').value) } : null;
  }
  const savedRouteFavs = () => RouteFav.load(localStorage).filter(RouteFav.isRoute);
  // 今の条件が保存済みなら星を塗る
  function updateFavStar() {
    const c = currentFavQuery();
    $('rt-favsave').classList.toggle('saved', !!c && savedRouteFavs().some(f => f.query === c.query));
  }
  function saveFav() {
    const st = $('rt-status'), c = currentFavQuery();
    if (!c) { st.textContent = t('route.favNeed'); return; }
    if (savedRouteFavs().some(f => f.query === c.query)) { st.textContent = t('route.favDup'); return; }
    const name = prompt(t('fav.namePrompt'), favText(c.from) + ' → ' + favText(c.to));
    if (name === null) return;
    try { RouteFav.add(localStorage, { query: c.query, from: favText(c.from), to: favText(c.to), name: name.trim() }); } catch (e) { return; }
    st.textContent = t('route.favSaved');
    renderFavs();
  }
  // 保存した条件の一覧．押すとその条件の URL で開き直す（URL 引数の読み取りと同じ処理で探す）
  function renderFavs() {
    const box = $('rt-favs'), favs = savedRouteFavs();
    box.hidden = !favs.length;
    box.innerHTML = !favs.length ? '' : '<span class="rt-favs-label">' + esc(t('route.favs')) + '</span>' + favs.map((f, i) =>
      `<span class="rt-fav"><a href="${esc(RouteFav.url(f))}">${esc(favName(f))}</a><button type="button" data-i="${i}" aria-label="${esc(t('fav.delete'))}"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg></button></span>`).join('');
    box.querySelectorAll('button[data-i]').forEach(b => b.addEventListener('click', () => {
      const f = favs[+b.dataset.i];
      if (f && confirm(t('fav.deleteConfirm', { name: favName(f) }))) { RouteFav.remove(localStorage, f.query); renderFavs(); }
    }));
    updateFavStar();
  }

  // ---- 日時（押すと開くポップアップ）----
  // 状態は隠した欄 rt-date（日）・rt-mode（出発・到着・始発・終電）・rt-jump（時刻．空なら今日は現在時刻）に持つ
  function updateWhen() {
    const sel = $('rt-date'), o = sel.options[sel.selectedIndex], mode = $('rt-mode').value, tm = $('rt-jump').value;
    // 時刻が空（現在時刻）の今日は今の時刻を表示する（時計の更新のたびに書き直す）
    const n = nowDate();
    const timeTxt = mode === 'first' || mode === 'last' ? '' : (tm || (sel.selectedIndex === TODAY_IDX ? pad(n.getHours()) + ':' + pad(n.getMinutes()) : ''));
    // 2026/12/09(水)   09:05 到着．日付と時刻の間は route.css の #rt-when-text の gap で空ける
    $('rt-when-date').textContent = o ? o.textContent : '';
    $('rt-when-time').textContent = [timeTxt, t('route.mode.' + mode)].filter(Boolean).join(' ');
  }
  let popMode = 'depart', wheels = null;
  function setPopMode(m) {
    popMode = m;
    document.querySelectorAll('.rt-pop-modes [data-mode]').forEach(b => {
      const on = b.dataset.mode === m; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const off = m === 'first' || m === 'last';   // 始発・終電は時刻を使わない
    wheels.hour.setDisabled(off); wheels.min.setDisabled(off);
  }
  function openWhen() {
    if (!wheels) {
      wheels = { date: Wheel.create($('rt-pop-date'), t('route.date')), hour: Wheel.create($('rt-pop-hour'), t('route.hour')), min: Wheel.create($('rt-pop-min'), t('route.minute')) };
      wheels.hour.setItems([...Array(24).keys()].map(pad));
      wheels.min.setItems([...Array(60).keys()].map(pad));
    }
    wheels.date.setItems([...$('rt-date').options].map(o => o.textContent));
    $('rt-pop').hidden = false;   // 表示してから位置を合わせる（隠れている間は回せない）
    const n = nowDate(), [h, m] = ($('rt-jump').value || pad(n.getHours()) + ':' + pad(n.getMinutes())).split(':');
    wheels.date.set($('rt-date').selectedIndex); wheels.hour.set(+h); wheels.min.set(+m);
    setPopMode($('rt-mode').value);
    $('rt-pop-ok').focus();
  }
  function closeWhen() { $('rt-pop').hidden = true; $('rt-when').focus(); }
  function applyWhen(dateIdx, mode, time) {
    $('rt-date').selectedIndex = dateIdx; $('rt-mode').value = mode; $('rt-jump').value = time;
    updateWhen(); saveMemory(); closeWhen();
    if ($('rt-from').value && $('rt-to').value) search();
  }

  // ---- 詳細設定（押すと開くポップアップ）----
  // 値は隠した欄 rt-maxtr・rt-maxwait・rt-speed・rt-walkonly（select）と rt-gain（checkbox）に持ち，記憶・探索はそれを読む．
  // ポップアップの中では下書き（advDraft）を変え，「決定」で隠した欄へ移す．選択肢は隠した欄の option から作る
  const ADV_SELECTS = ['rt-maxtr', 'rt-maxwait', 'rt-speed', 'rt-walkonly'];
  let advDraft = null;
  const optText = (id, v) => { const o = [...$(id).options].find(x => x.value === v); return o ? o.textContent : v; };
  const advDefault = id => { const o = [...$(id).options].find(x => x.defaultSelected); return o ? o.value : $(id).options[0].value; };
  // ボタンの右に，既定から変えた項目だけを短く出す（全部既定なら「既定」）
  function updateAdvSum() {
    const parts = [];
    for (const id of ADV_SELECTS) {
      const v = $(id).value;
      if (v === advDefault(id)) continue;
      const txt = optText(id, v);
      if (id === 'rt-maxtr') parts.push(v === 'unlimited' ? t('route.maxTransfers') + ' ' + txt : t('route.advSumTr', { v: txt }));
      else if (id === 'rt-maxwait') parts.push(v === '1000' ? t('route.maxWait') + ' ' + txt : t('route.advSumWait', { v: txt }));
      else if (id === 'rt-speed') parts.push(t('route.advSumSpeed', { v: txt }));
      else parts.push(v === '0' ? t('route.advSumWalkOff') : t('route.advSumWalk', { v: txt }));
    }
    if (!$('rt-gain').checked) parts.push(t('route.advSumGain'));
    $('rt-adv-sum').textContent = parts.length ? parts.join('・') : t('route.advDefault');
  }
  function renderAdv() {
    document.querySelectorAll('#rt-adv-pop .rt-seg').forEach(seg => {
      const id = seg.dataset.for;
      seg.innerHTML = [...$(id).options].map(o => '<button type="button" data-v="' + esc(o.value) + '" aria-pressed="'
        + (advDraft[id] === o.value) + '">' + esc(o.textContent) + '</button>').join('');
    });
    $('rt-adv-gain').checked = advDraft.gain;
  }
  function openAdv() {
    advDraft = { gain: $('rt-gain').checked };
    for (const id of ADV_SELECTS) advDraft[id] = $(id).value;
    renderAdv();
    $('rt-adv-pop').hidden = false;
    $('rt-adv-ok').focus();
  }
  function closeAdv() { $('rt-adv-pop').hidden = true; $('rt-adv').focus(); }
  function applyAdv() {
    for (const id of ADV_SELECTS) $(id).value = advDraft[id];
    $('rt-gain').checked = advDraft.gain;
    updateAdvSum(); saveMemory(); closeAdv();
    if ($('rt-from').value && $('rt-to').value) search();
  }

  // ---- 表示順のタブ（早・安・楽．待ち時間順・乗車時間順は同じ列の選択）．状態は隠した欄 rt-prio に持つ ----
  function updateTabs() {
    const v = $('rt-prio').value;
    document.querySelectorAll('#rt-tabs .rt-tab[data-prio]').forEach(b => {
      const on = b.dataset.prio === v; b.classList.toggle('active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    const more = $('rt-prio-more'), isMore = v === 'wait' || v === 'ride';
    more.value = isMore ? v : '';
    more.closest('.rt-tab').classList.toggle('active', isMore);
  }
  function setPrio(v) {
    $('rt-prio').value = v; updateTabs(); saveMemory(); updateFavStar();
    if ($('rt-from').value && $('rt-to').value) search();
  }

  // ---- 起動 ----
  function updateFareOption(hasFare) {
    const o = $('rt-prio-fare');
    o.disabled = !hasFare;
    o.textContent = t(hasFare ? 'route.prio.fare' : 'route.prio.fareOff');
    const tab = $('rt-tab-fare'); tab.disabled = !hasFare;
    tab.querySelector('small').textContent = t(hasFare ? 'route.tab.fare' : 'route.tab.fareOff');   // 使えない理由はマウスを重ねなくても見えるようタブの中に出す
  }
  function updateClock() {
    const n = nowDate();
    $('header-time').textContent = pad(n.getHours()) + ':' + pad(n.getMinutes());
    if ($('rt-when-text')) updateWhen();
  }
  function setPlaceholders() { $('rt-from').placeholder = $('rt-to').placeholder = t('route.placeholder'); }
  // 言語切替の再描画（i18n.js の refreshUI を上書き）
  window.refreshUI = function () {
    applyStaticTranslations();
    setPlaceholders();
    const keep = $('rt-date').value; buildDateSelect(keep);
    updateFareOption(!!(net && net.fares));
    // 乗換の選び直しをした一覧は再検索せず，今の経路のまま描き直す（言語だけが変わる）
    renderFavs(); updateWhen(); updateTabs(); updateAdvSum();
    if (!$('rt-adv-pop').hidden) renderAdv();
    if (cur && cur.picked) { renderList(new Set([...document.querySelectorAll('.rt-j.expanded')].map(x => +x.dataset.idx))); return; }
    if ($('rt-results').children.length) search();
  };

  async function init() {
    initSettingsDropdown();
    buildDateSelect();
    applyStaticTranslations(); setPlaceholders();
    updateClock(); setInterval(updateClock, 10000);
    $('rt-status').textContent = t('route.loading');
    // JAIST MAP の地点は時刻表と並行して取得し，待たない（失敗しても停留所だけで動く）
    const pinsP = window.MapPins ? MapPins.load() : Promise.resolve(null);
    try {
      net = await Planner.load('data/');
      await net.ensureDate($('rt-date').value);
    } catch (e) { $('rt-status').textContent = t('route.dayErr'); return; }
    // 停留所の選択肢は，日付の選択肢の全部の日（過去 7 日から 7 日先）の和集合（日により走らない路線があるため）
    const set = new Set();
    for (const o of $('rt-date').options) {
      try { await net.ensureDate(o.value); Planner.listPlaces(net, o.value).forEach(x => set.add(x)); } catch (e) { /* その日だけ飛ばす */ }
    }
    places = [...set].sort((a, b) => a.localeCompare(b, 'ja'));
    updateFareOption(!!net.fares);
    ['rt-from', 'rt-to'].forEach(id => StopSuggest.attach($(id), stopItems));
    pinsP.then(raw => {
      try {
        mapPins = MapPins.parse(raw, new Set(places));
        // URL や記憶で同じ名前が既にあれば，そちらの座標を優先する
        mapPins.forEach(p => { if (!labeled.has(p.title)) labeled.set(p.title, { lat: p.lat, lon: p.lon }); });
      } catch (e) { mapPins = []; }
    });
    $('rt-status').textContent = '';
    const u = applyUrlParams();
    if (!u) restoreMemory();
    $('rt-form').addEventListener('submit', e => { e.preventDefault(); search(); });
    $('rt-swap').addEventListener('click', () => { const a = $('rt-from').value; $('rt-from').value = $('rt-to').value; $('rt-to').value = a; });
    document.querySelectorAll('#rt-form select, #rt-form input').forEach(el => el.addEventListener('change', saveMemory));
    $('rt-jump').addEventListener('change', () => { if ($('rt-from').value && $('rt-to').value) search(); });
    $('rt-here').addEventListener('click', useHere);
    $('rt-favsave').addEventListener('click', saveFav);
    $('rt-when').addEventListener('click', openWhen);
    $('rt-pop-backdrop').addEventListener('click', closeWhen);
    $('rt-pop-cancel').addEventListener('click', closeWhen);
    $('rt-pop-now').addEventListener('click', () => applyWhen(TODAY_IDX, 'depart', ''));
    $('rt-pop-ok').addEventListener('click', () => applyWhen(wheels.date.get(), popMode,
      popMode === 'first' || popMode === 'last' ? '' : pad(wheels.hour.get()) + ':' + pad(wheels.min.get())));
    document.querySelectorAll('.rt-pop-modes [data-mode]').forEach(b => b.addEventListener('click', () => setPopMode(b.dataset.mode)));
    $('rt-adv').addEventListener('click', openAdv);
    $('rt-adv-backdrop').addEventListener('click', closeAdv);
    $('rt-adv-cancel').addEventListener('click', closeAdv);
    $('rt-adv-ok').addEventListener('click', applyAdv);
    $('rt-adv-reset').addEventListener('click', () => {
      for (const id of ADV_SELECTS) advDraft[id] = advDefault(id);
      advDraft.gain = $('rt-gain').defaultChecked; renderAdv();
    });
    $('rt-adv-pop').addEventListener('click', e => {
      const b = e.target.closest('.rt-seg button'); if (!b) return;
      const seg = b.closest('.rt-seg'); advDraft[seg.dataset.for] = b.dataset.v;
      seg.querySelectorAll('button').forEach(x => x.setAttribute('aria-pressed', x === b ? 'true' : 'false'));
    });
    $('rt-adv-gain').addEventListener('change', e => { advDraft.gain = e.target.checked; });
    document.addEventListener('keydown', e => {
      if (e.key !== 'Escape') return;
      if (!$('rt-pop').hidden) closeWhen(); else if (!$('rt-adv-pop').hidden) closeAdv();
    });
    document.querySelectorAll('#rt-tabs .rt-tab[data-prio]').forEach(b => b.addEventListener('click', () => { if (!b.disabled) setPrio(b.dataset.prio); }));
    $('rt-prio-more').addEventListener('change', e => { if (e.target.value) setPrio(e.target.value); });
    updateWhen(); updateTabs(); updateAdvSum();
    ['rt-from', 'rt-to', 'rt-prio'].forEach(id => $(id).addEventListener('input', updateFavStar));
    renderFavs();
    if (u && u.from && u.from.kind === 'here') useHere();   // from=here: 位置情報の許可を求め，取れたら探す
    else if (u ? u.auto : $('rt-from').value && $('rt-to').value) search();
    window.JaistRoute = { plan: q => Planner.plan(net, q), net, Planner };
  }
  init();
})();
