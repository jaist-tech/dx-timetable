// ===== route.html: 経路検索ページの画面処理 =====
// 探索は planner.js（画面に依存しない），訳語・探索の条件・経路の要約の行は route-common.js．
// この画面は入力・一覧・記憶・URL 引数だけを扱い，一覧の行を押すと経路の詳細ページ（route-detail.html）を開く．
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const MEMORY_KEY = 'routeLastSelection';
  const MEMORY_TTL_MIN = 30;
  let net = null, places = [];
  let mapPins = [];   // JAIST MAP の地点 [{ title, lat, lon }]（map-pins.js．取得できなければ空のまま）
  const stopKinds = new Map();   // 停留所名 → 種類の集合（bus・train）．停留所の一覧の記号に使う
  let herePos = null;   // 「現在地」ボタンで取った座標（保存せず，入力欄には「現在地」の印だけを置く）
  // 入力欄の「現在地」の印か．言語を切り替えた後・別の言語で保存した記憶でも分かるよう，両方の言語の表示名と比べる
  const isHereText = s => ['ja', 'en'].some(l => TRANSLATIONS[l] && TRANSLATIONS[l]['route.hereLabel'] === s);
  const labeled = new Map();   // 表示名 → 座標（URL の toName・fromName．入力欄には表示名を置く）
  let nearMin = RouteCommon.NEAR_MIN;   // 今の検索の候補の停留所までの徒歩の上限（分）．遠い地点では RouteCommon.FAR_MAX_MIN
  let lastState = null;                 // 今の一覧の検索条件（route-common.js の形．詳細ページの URL に入れる）
  // 状態の文．言語を切り替えたときに引き直せるよう，訳語のキーと値を覚えておく（文が無ければ null）
  let statusMsg = null;
  function setStatus(key, params) { statusMsg = key ? [key, params] : null; $('rt-status').textContent = key ? t(key, params) : ''; }
  let cur = null;       // 今の一覧: { journeys, pages, date, q, head, page, count }（pages は 5 件ずつのページの [始め, 終わり]，page は 0 から数える，count は件数の文の [訳の鍵, 引数]）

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
    // 名前の前に駅・バス停・施設の記号を付ける（stop-icons.js．駅とバス停の両方がある名前は 2 つ）
    const stops = places.map(n => {
      const en = STOP_NAMES_EN[n] || null, tn = tStop(n), icon = StopIcons.html([...(stopKinds.get(n) || [])]);
      return tn !== n ? { value: n, label: tn, sub: n, en, icon } : { value: n, en, icon };
    });
    const pinIcon = StopIcons.html(['place']);
    const pins = mapPins.map(p => ({ value: p.title, sub: t('route.pinSub'), top: true, icon: pinIcon }))
      .sort((a, b) => a.value.localeCompare(b.value, 'ja'));
    return pins.concat(stops);
  }
  // 入力を停留所名（または座標）に解決する．曖昧なときは null
  function resolveInput(text) {
    const s = text.trim();
    const m = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(s);
    if (m) return { lat: +m[1], lon: +m[2] };
    if (labeled.has(s)) return labeled.get(s);
    if (herePos && isHereText(s)) return herePos;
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
      $('rt-from').value = isHereText(v.from) ? '' : (v.from || ''); $('rt-to').value = v.to || '';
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
  // &depart=HH:MM | &arrive=HH:MM | &mode=first|last &prio=time|transfers|wait|ride|fare &auto=0（自動で探さない）
  // &maxtr= &maxwait= &speed= &walkonly= &gain=0（詳細設定．一覧が検索のたびに書く URL と詳細ページの戻り先に入る）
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
    else if (u.mode) { $('rt-mode').value = u.mode; $('rt-jump').value = ''; }
    if (u.prio && [...$('rt-prio').options].some(o => o.value === u.prio && !o.disabled)) $('rt-prio').value = u.prio;
    for (const [id, key] of [['rt-maxtr', 'maxtr'], ['rt-speed', 'speed'], ['rt-maxwait', 'maxwait'], ['rt-walkonly', 'walkonly']]) {
      if (u[key] && [...$(id).options].some(o => o.value === u[key])) $(id).value = u[key];
    }
    if (u.gain === false) $('rt-gain').checked = false;
    return u;
  }

  // ---- 現在地（探索は端末の中で完結し，座標は送らない・保存しない）----
  // auto: 取れたら探す（URL の auto=0 では探さない）．位置を待つ間に出発欄を書き換えたら，その入力を優先して上書きしない
  function useHere(auto) {
    if (!navigator.geolocation) { setStatus('route.hereUnsupported'); return; }
    setStatus('route.hereWait');
    const before = $('rt-from').value;
    navigator.geolocation.getCurrentPosition(pos => {
      if ($('rt-from').value !== before) { setStatus(null); return; }
      herePos = { lat: pos.coords.latitude, lon: pos.coords.longitude };
      $('rt-from').value = t('route.hereLabel'); setStatus(null); saveMemory();
      updateFavStar();
      if (auto !== false && $('rt-to').value) search();
    }, () => { if ($('rt-from').value === before) setStatus('route.hereErr'); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  }

  // ---- 検索の実行 ----
  function options() {
    const mt = $('rt-maxtr').value;
    return {
      priority: $('rt-prio').value,
      maxTransfers: mt === 'unlimited' ? null : +mt,
      maxWaitMin: +$('rt-maxwait').value,
      minGainPerTransfer: $('rt-gain').checked ? 3 : 0,
      walk: { enabled: true, maxMeters: RouteCommon.WALK_MAX_METERS, speed: +$('rt-speed').value },
      nearMaxMin: nearMin,
    };
  }

  const planMemo = {};   // 直前の探索（RouteCommon.plan が早・楽の切り替えで候補を使い回す）
  let searchSeq = 0;   // 検索の番号．await の後に新しい検索が始まっていれば，古い検索は一覧を書き換えない
  let keepPage = null;   // 言語の切り替えで探し直すとき，開いていたページの番号（2026-12-09 までは先頭の該当ページへ戻っていた）
  async function search() {
    const my = ++searchSeq;
    const out = $('rt-results');
    const from = resolveInput($('rt-from').value), to = resolveInput($('rt-to').value);
    out.innerHTML = '';
    if (!from) { setStatus('route.unknownPlace', { name: $('rt-from').value }); return; }
    if (!to) { setStatus('route.unknownPlace', { name: $('rt-to').value }); return; }
    $('rt-tabs').hidden = false;
    const date = $('rt-date').value;
    nearMin = RouteCommon.NEAR_MIN;
    setStatus('route.loading');
    try { await net.ensureDate(date); } catch (e) { if (my === searchSeq) setStatus('route.dayErr'); return; }
    // 座標の地点（現在地・地図の地点）から停留所までは歩行者の経路網の道のりで求める（読めなければ直線距離の近似．詳細ページも同じ）
    if (typeof from === 'object' || typeof to === 'object') await net.loadWalkGraph();
    if (my !== searchSeq) return;
    const o = options();
    // 探索の条件は route-common.js で組み立てる（詳細ページも同じ条件で探し直す）
    // 到着は指定の時刻までに着く上位の候補，出発・始発・終電はその日の全出発の一覧（出発は指定の時刻へ，終電は最後の便へ移る）
    const mode = $('rt-mode').value, tm = $('rt-jump').value;
    const arriveAt = mode === 'arrive' && tm ? tm : null;
    lastState = listState();
    // 歩くだけ（上限の分以内なら一覧の先頭に表示する．時間のかかる経路に添えていた「歩く方が早い」は 2026-12-08 に除いた）
    // 距離は「約 n m」だけを示す．道のりと直線距離の近似の別，OSM の出典の表示は 2026-12-12 に除いた（出典はライセンスのページにある）
    const wo = Planner.walkOnly(net, { date, from, to, walk: o.walk, walkOnlyMaxMin: +$('rt-walkonly').value });
    const woCard = wo ? '<div class="card rt-walkonly"><span class="rt-wo-title">' + esc(t('route.walkOnly', { n: wo.minutes })) + '</span><span class="rt-wo-sub">'
      + esc(t('route.walkDist', { m: Math.round(wo.meters / 10) * 10 })) + '</span></div>' : '';
    // 徒歩 15 分以内に停留所が無い地点（JAIST MAP の遠いピンなど）は，候補の停留所を徒歩 30 分まで広げる（RouteCommon.plan）
    const pr = RouteCommon.plan(Planner, net, lastState, from, to, planMemo);
    const q = pr.q, r = pr.r, far = pr.far, hasCoord = pr.hasCoord;
    nearMin = q.nearMaxMin;
    if (r.error === 'same-place') { setStatus('route.samePlace'); return; }
    if (r.error === 'unknown-place') {
      if (hasCoord) setStatus('route.noNearbyFar'); else setStatus('route.unknownPlace', { name: $('rt-from').value + ' / ' + $('rt-to').value });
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
    // 件数の文（「この日の経路 27 件（08:51 以降は 22 件）」など）は一覧の下（ページ送りの下）に出す（2026-12-09 のユーザーの指示）
    setStatus(null);
    const count = !r.journeys.length ? null : arriveAt ? ['route.count', { n: r.count, m: r.journeys.length }]
      : ref === null ? ['route.countDay', { n: r.journeys.length }] : ['route.countDayNow', { n: r.journeys.length, m: remain, t: refStr }];
    const farNote = woCard + (far ? '<p class="rt-note">' + esc(t('route.farStops')) + '</p>' : '');
    if (!r.journeys.length) {
      const msg = noneMessage(r);
      out.innerHTML = farNote + '<p class="rt-note">' + esc(msg) + '</p>'; saveMemory(); saveUrl(); return;
    }
    out.innerHTML = farNote;
    if (r.widened) out.innerHTML += '<p class="rt-note">' + esc(t('route.why.window', { t: Planner.fmtTime(r.edge) })) + '</p>';
    updateFavStar();
    // 始発・終電は一覧で出発が最も早い・遅い経路に印を付ける（始発・終電では時刻の指定が無く，並べ直さない）
    const deps = r.journeys.map(j => j.dep);
    q.edgeIdx = deps.indexOf(mode === 'last' ? Math.max(...deps) : Math.min(...deps));
    // 一覧は 5 件ずつのページにし，過ぎた経路とこれから出る経路を別のページに分けて，これから出る最初のページを開く（RouteCommon.paginate）
    // 安・楽などは各ページの中を時刻順に並べ直すため，印の位置（終電・最上位）は並べ直した後の位置にする
    const pg = RouteCommon.paginate(r.journeys, q);
    q.nextIdx = pg.nextIdx; q.edgeIdx = pg.edgeIdx; q.bestIdx = pg.bestIdx;
    const page = keepPage !== null && keepPage < pg.pages.length ? keepPage : pg.start; keepPage = null;
    cur = { journeys: pg.journeys, pages: pg.pages, date, q, head: out.innerHTML, page, count };
    renderList();
    restoreScroll();
    saveMemory();
    saveUrl();
  }
  // 一覧の条件を URL に書く（詳細ページから戻ったときにブラウザが一覧を保存していなくても，同じ条件で開き直すため）．
  // 今日の一覧は日付を書かない（次の日に開き直すとその日の一覧になる）
  function saveUrl() {
    try { history.replaceState(null, '', '?' + RouteCommon.listParams(lastState, lastState.date === ymd(nowDate()))); } catch (e) { /* 書けなくても一覧はそのまま */ }
  }

  // 一覧の検索条件（route-common.js の形）．地点は保存と同じ形（停留所名・座標と表示名・現在地の here）
  function listState() {
    const f = favSide('rt-from'), to = favSide('rt-to');
    return {
      from: f ? f.value : '', fromName: f ? f.label : null, to: to ? to.value : '', toName: to ? to.label : null,
      date: $('rt-date').value, mode: $('rt-mode').value, time: $('rt-jump').value, prio: $('rt-prio').value,
      maxtr: $('rt-maxtr').value, maxwait: $('rt-maxwait').value, speed: $('rt-speed').value,
      gain: $('rt-gain').checked, walkonly: $('rt-walkonly').value,
    };
  }
  // 詳細ページから戻ったとき（ブラウザが一覧を保存していなかったとき）に，同じ一覧なら押した行のページと位置へ戻す
  const SCROLL_KEY = 'routeListScroll';
  const scroller = () => document.querySelector('.route-main');
  function saveScroll() {
    try { sessionStorage.setItem(SCROLL_KEY, JSON.stringify({ key: RouteCommon.toParams(lastState), page: cur ? cur.page : 0, top: scroller().scrollTop })); } catch (e) { /* 保存できなくても移る */ }
  }
  function restoreScroll() {
    try {
      const v = JSON.parse(sessionStorage.getItem(SCROLL_KEY) || 'null');
      sessionStorage.removeItem(SCROLL_KEY);
      if (!v || v.key !== RouteCommon.toParams(lastState)) return;
      if (cur && Number.isInteger(v.page) && v.page !== cur.page) { cur.page = v.page; renderList(); }
      scroller().scrollTop = v.top;
    } catch (e) { /* 戻せなければ今の位置のまま */ }
  }

  // 一覧の描画．各行は経路の詳細ページ（route-detail.html）へのリンクで，押すと移る（行の中では開かない）
  // 5 件ずつのページの今のページだけを出し，2 ページ以上なら下にページ送り（前の 5 件・今のページ / 全ページ・次の 5 件）を置き，その下に件数の文を置く
  function renderList() {
    const out = $('rt-results'), pages = cur.pages.length;
    cur.page = Math.min(Math.max(0, cur.page || 0), pages - 1);
    const [s, e] = cur.pages[cur.page];
    const rows = cur.journeys.slice(s, e).map((j, k) => renderJourney(j, s + k, cur.q)).join('');
    const btn = (go, key, svg, off) => `<button type="button" class="rt-pager-btn" data-go="${go}" aria-label="${esc(t(key))}" title="${esc(t(key))}"${off ? ' disabled' : ''}>${svg}</button>`;
    const pager = pages < 2 ? '' : `<nav class="rt-pager" aria-label="${esc(t('route.pager'))}">${btn(-1, 'route.pagePrev', CHEVRON_LEFT, cur.page === 0)}`
      + `<span class="rt-pager-num" aria-live="polite">${cur.page + 1} / ${pages}</span>${btn(1, 'route.pageNext', CHEVRON_RIGHT, cur.page === pages - 1)}</nav>`;
    const count = cur.count ? `<p class="rt-count">${esc(t(...cur.count))}</p>` : '';
    out.innerHTML = cur.head + '<div class="card rt-list">' + rows + '</div>' + pager + count;
    out.querySelectorAll('a.rt-jlink').forEach(a => a.addEventListener('click', () => { saveScroll(); handoff(a); }));
    out.querySelectorAll('.rt-pager-btn').forEach(b => b.addEventListener('click', () => goPage(cur.page + +b.dataset.go)));
  }
  // 押した経路を詳細ページへ渡す（RouteCommon.handoffPut）．詳細ページは探し直さずにすぐ表示する
  function handoff(a) {
    if (!cur || lastState.from === 'here') return;
    const j = cur.journeys[+a.closest('.rt-j').dataset.idx];
    if (!j) return;
    try {
      const kinds = StopIcons.kindsByStop(Planner.listLines(net, cur.date));
      RouteCommon.handoffPut(sessionStorage, a.getAttribute('href').split('?')[1], j, cur.q, kinds, Date.now());
    } catch (e) { /* 渡せなければ詳細ページが探し直す */ }
  }
  // ページを移る．一覧の上端が画面より上に隠れていれば，表示順のタブが見える位置まで戻す
  function goPage(p) {
    cur.page = p;
    renderList();
    const tabs = $('rt-tabs'), list = $('rt-results').querySelector('.rt-list');
    if (list && list.getBoundingClientRect().top < scroller().getBoundingClientRect().top) tabs.scrollIntoView({ block: 'start' });
  }

  // 経路が 0 件のときの理由の文（planner.js の reason）．出発の一覧はその日の全部の便を探すため，終発後（after-last）にはならない
  function noneMessage(r) {
    if (r.reason === 'limit') {
      const k = r.needBoth ? 'limitBoth' : r.needTransfers !== null && r.needWait !== null ? 'limitEither' : r.needWait !== null ? 'limitWait' : 'limit';
      return t('route.why.' + k, { n: r.needTransfers, w: r.needWait });
    }
    if (r.reason === 'unconnected' && r.suspended && r.suspended.length) return t('route.why.suspended', { names: r.suspended.map(tSegRouteName).join(currentLang === 'ja' ? '・' : ', ') });
    if (r.reason === 'unconnected') return t('route.why.unconnected');
    if (r.reason === 'before-first') return t('route.why.beforeFirst', { t: Planner.fmtTime(r.edge) });
    return t('route.none');
  }

  const esc = RouteCommon.esc;
  const CHEVRON_RIGHT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M9 6l6 6-6 6"/></svg>';
  const CHEVRON_LEFT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M15 6l-6 6 6 6"/></svg>';

  function renderJourney(j, i, q) {
    const past = q.ref != null && j.dep < q.ref;
    // 次発の印と枠は出さない（2026-12-08 のユーザーの指示．開くページがこれから出る便から始まるため）
    const cls = 'trip-item rt-j' + (past ? ' past' : '');
    // 始発・終電は，一覧で出発が最も早い・遅い経路に印を付ける（search が edgeIdx を求める）
    const edge = (q.mode === 'first' || q.mode === 'last') && i === q.edgeIdx;
    const badge = edge ? `<span class="next-dep-badge">${esc(t('route.mode.' + q.mode))}</span>`
      : (i === q.bestIdx && q.ref == null && q.mode !== 'first' && q.mode !== 'last' ? `<span class="next-dep-badge">${esc(t('route.best'))}</span>` : '');
    const href = 'route-detail.html?' + RouteCommon.toParams(lastState, RouteCommon.sigOf(j.legs));
    return `<div class="${cls}" data-idx="${i}"><a class="trip-header rt-jlink" href="${esc(href)}"><div class="trip-header-content"><div class="trip-times"><span class="trip-dep">${j.depStr}</span><span class="trip-arrow">&rarr;</span><span class="trip-arr">${j.arrStr}</span>${badge}</div><div class="trip-meta">${RouteCommon.metaHtml(j, q.priority)}</div></div><span class="trip-expand-btn">${CHEVRON_RIGHT}</span></a></div>`;
  }

  // ---- お気に入り（route-favorites.js．保存先はメイン画面と同じ localStorage の favorites）----
  // 入力欄の値を保存用の地点にする．表示名の座標は座標と表示名，現在地は 'here'（座標は保存しない），停留所名は解決した名前
  function favSide(id) {
    const s = $(id).value.trim();
    if (!s) return null;
    if (labeled.has(s)) { const c = labeled.get(s); return { value: c.lat + ',' + c.lon, label: s }; }
    if (herePos && isHereText(s)) return { value: 'here', label: null };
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
  // 今の条件が保存済みなら右上の星を塗る
  function updateFavStar() {
    const c = currentFavQuery();
    $('fav-dropdown-btn').classList.toggle('saved', !!c && savedRouteFavs().some(f => f.query === c.query));
  }
  function saveFav() {
    const c = currentFavQuery();
    if (!c) { setStatus('route.favNeed'); return; }
    if (savedRouteFavs().some(f => f.query === c.query)) { setStatus('route.favDup'); return; }
    const name = prompt(t('fav.namePrompt'), favText(c.from) + ' → ' + favText(c.to));
    if (name === null) return;
    try { RouteFav.add(localStorage, { query: c.query, from: favText(c.from), to: favText(c.to), name: name.trim() }); } catch (e) { return; }
    setStatus('route.favSaved');
    renderFavs();
  }
  // 右上の星の一覧（トップと同じ形）．保存した条件を並べ，押すとその条件の URL で開き直す（URL 引数の読み取りと同じ処理で探す）
  const X_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6L6 18M6 6l12 12"/></svg>';
  function renderFavs() {
    const list = $('fav-dropdown-list'), favs = savedRouteFavs();
    list.innerHTML = !favs.length ? `<div class="fav-dropdown-empty">${esc(t('fav.empty'))}</div>` : favs.map((f, i) =>
      `<div class="fav-dropdown-item" data-i="${i}"><span class="fav-dropdown-item-name">${esc(favName(f))}</span><button class="fav-delete-btn" data-del="${i}" aria-label="${esc(t('fav.delete'))}">${X_SVG}</button></div>`).join('');
    list.querySelectorAll('.fav-dropdown-item').forEach(item => item.addEventListener('click', e => {
      if (e.target.closest('.fav-delete-btn')) return;
      const f = favs[+item.dataset.i]; if (f) location.href = RouteFav.url(f);
    }));
    list.querySelectorAll('.fav-delete-btn').forEach(b => b.addEventListener('click', e => {
      e.stopPropagation();
      const f = favs[+b.dataset.del];
      if (f && confirm(t('fav.deleteConfirm', { name: favName(f) }))) { RouteFav.remove(localStorage, f.query); renderFavs(); }
    }));
    updateFavStar();
  }
  function openFavs(on) {
    $('fav-dropdown').classList.toggle('open', on);
    if (on) { closeSettingsDropdown(); renderFavs(); }
  }

  // ---- 日時（押すと開くポップアップ）----
  // 状態は隠した欄 rt-date（日）・rt-mode（出発・到着・始発・終電）・rt-jump（時刻．空なら今日は現在時刻）に持つ
  function updateWhen() {
    const sel = $('rt-date'), o = sel.options[sel.selectedIndex], mode = $('rt-mode').value, tm = $('rt-jump').value;
    // 時刻が空（現在時刻）の今日は今の時刻を表示する（時計の更新のたびに書き直す）
    const n = nowDate();
    const timeTxt = mode === 'first' || mode === 'last' ? '' : (tm || (sel.selectedIndex === TODAY_IDX ? pad(n.getHours()) + ':' + pad(n.getMinutes()) : ''));
    // 2026/12/09(水)   09:05 到着．日付と時刻の間は route.css の #rt-when-text の gap で空ける
    const full = o ? o.textContent : '', d = $('rt-when-date'), box = $('rt-when-text');
    d.textContent = full;
    $('rt-when-time').textContent = [timeTxt, t('route.mode.' + mode)].filter(Boolean).join(' ');
    // 1 行に収まらない幅（英語の 320 px など）では年を省く．以前は時刻が 2 行に折り返していた（2026-12-08）
    if (box.scrollWidth > box.clientWidth) d.textContent = full.replace(/^\d{4}\//, '');
  }
  window.addEventListener('resize', () => updateWhen());
  if (document.fonts) document.fonts.ready.then(() => updateWhen());   // 字体が変わると文字の幅も変わる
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
    if ($('rt-from').value && $('rt-to').value) return search();
    return Promise.resolve();
  }
  // 結果の一覧（とタブ）を横に滑らせると，早・安・楽のタブを切り替える（左へ滑らせると右隣．使えないタブは飛ばす）
  // 縦の動きより十分に大きい横の動き（60 px 以上，縦の 1.5 倍以上）だけを切り替えとみなし，縦のスクロールを妨げない
  function bindSwipe() {
    let sx = 0, sy = 0, on = false;
    const start = e => { on = e.touches.length === 1; if (on) { sx = e.touches[0].clientX; sy = e.touches[0].clientY; } };
    const end = e => {
      if (!on || $('rt-tabs').hidden) return;
      on = false;
      const p = e.changedTouches[0], dx = p.clientX - sx, dy = p.clientY - sy;
      if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      const order = [...document.querySelectorAll('#rt-tabs .rt-tab[data-prio]')].filter(b => !b.disabled).map(b => b.dataset.prio);
      const i = order.indexOf($('rt-prio').value), k = i < 0 ? 0 : i + (dx < 0 ? 1 : -1);
      if (k < 0 || k >= order.length || k === i) return;
      const area = $('rt-results');
      setPrio(order[k]).then(() => {
        area.classList.remove('rt-slide-l', 'rt-slide-r'); void area.offsetWidth;
        area.classList.add(dx < 0 ? 'rt-slide-l' : 'rt-slide-r');
      });
    };
    for (const el of [$('rt-tabs'), $('rt-results')]) {
      el.addEventListener('touchstart', start, { passive: true });
      el.addEventListener('touchend', end, { passive: true });
    }
  }

  // ---- 起動 ----
  function updateFareOption(hasFare) {
    const o = $('rt-prio-fare');
    o.disabled = !hasFare;
    o.textContent = t(hasFare ? 'route.prio.fare' : 'route.prio.fareOff');
    const tab = $('rt-tab-fare'); tab.disabled = !hasFare;
    tab.querySelector('small').textContent = t(hasFare ? 'route.tab.fare' : 'route.tab.fareOff');   // 使えない理由はマウスを重ねなくても見えるようタブの中に出す
  }
  let clockDay = null;
  function updateClock() {
    const n = nowDate();
    $('header-time').textContent = pad(n.getHours()) + ':' + pad(n.getMinutes());
    // 開いたまま 0 時を過ぎたら，日付の選択肢（過去 7 日から 7 日先）と見出しの日付を新しい今日に合わせる．選んでいた日はそのまま
    if (clockDay && clockDay !== ymd(n)) {
      buildDateSelect($('rt-date').value); updateHeaderDate();
      if (net) [...$('rt-date').options].forEach(o => net.ensureDate(o.value).then(() => addDay(o.value), () => { /* その日だけ飛ばす */ }));
    }
    clockDay = ymd(n);
    if ($('rt-when-text')) updateWhen();
  }
  // 待ち・歩くだけの上限の選択肢（20分 など）は値から今の言語の文を作る（HTML の文は日本語の初期値）
  function labelMinutes() {
    for (const id of ['rt-maxwait', 'rt-walkonly']) for (const o of $(id).options) if (!o.dataset.i18n) o.textContent = t('route.minN', { n: o.value });
  }
  function setPlaceholders() { $('rt-from').placeholder = $('rt-to').placeholder = t('route.placeholder'); }
  // 言語切替の再描画（i18n.js の refreshUI を上書き）
  // 固定の文の訳（applyStaticTranslations）は setLang が先に行う
  window.refreshUI = function () {
    setPlaceholders();
    if (statusMsg) setStatus(...statusMsg);
    ['rt-from', 'rt-to'].forEach(id => { if (herePos && isHereText($(id).value)) $(id).value = t('route.hereLabel'); });   // 「現在地」の印を新しい言語の表示名にする
    const keep = $('rt-date').value; buildDateSelect(keep);
    labelMinutes();   // 詳細設定の要約（updateAdvSum）より先に選択肢の文を新しい言語にする
    updateFareOption(!!(net && net.fares));
    renderFavs(); updateWhen(); updateTabs(); updateAdvSum();
    if (!$('rt-adv-pop').hidden) renderAdv();
    if (wheels) { wheels.date.setLabel(t('route.date')); wheels.hour.setLabel(t('route.hour')); wheels.min.setLabel(t('route.minute')); }
    if ($('rt-results').children.length) { keepPage = cur ? cur.page : null; search(); }
  };

  // 停留所の選択肢は，日付の選択肢の全部の日（過去 7 日から 7 日先）の和集合（日により走らない路線があるため）
  // 停留所ごとの種類（駅・バス停）も同じ日の範囲の路線から集める
  const placeSet = new Set();
  function addDay(d) {
    Planner.listPlaces(net, d).forEach(x => placeSet.add(x));
    StopIcons.kindsByStop(Planner.listLines(net, d), stopKinds);
    places = [...placeSet].sort((a, b) => a.localeCompare(b, 'ja'));
  }

  async function init() {
    initSettingsDropdown();
    buildDateSelect();
    applyStaticTranslations(); setPlaceholders(); labelMinutes();
    updateClock(); setInterval(updateClock, 10000);
    updateFareOption(false);   // 運賃の表は読み込んだ後に確かめる（タブと選択肢の文はこの関数だけが書く）
    setStatus('route.loading');
    // 読み込み中に Enter・検索を押してもページを送信し直さない（URL の引数が消えるため）．準備ができるまでは何もしない
    $('rt-form').addEventListener('submit', e => { e.preventDefault(); if (net && places.length) search(); });
    // JAIST MAP の地点は時刻表と並行して取得し，待たない（失敗しても停留所だけで動く）
    const pinsP = window.MapPins ? MapPins.load() : Promise.resolve(null);
    try {
      net = await Planner.load('data/');
    } catch (e) { setStatus('route.dayErr'); return; }
    updateFareOption(!!net.fares);   // 運賃を重視する設定を URL・記憶から戻せるよう，先に選択肢を有効にする
    // 最初の検索は選んだ日だけで始め，残りの日は並行して読み込んで後から足す（2026-12-08．全部の日を順に読み終えるまで検索を待たせていたため）．
    // URL・記憶の日を先に決めてその日の分だけを待ち，読めなければ今日の分で始める（2026-12-09 までは今日の分を読んでから URL の日の分を読み，2 回続けて待っていた）
    const u = applyUrlParams();
    if (!u) restoreMemory();
    let ready = false;
    for (const d of new Set([$('rt-date').value, $('rt-date').options[TODAY_IDX].value])) {
      try { await net.ensureDate(d); addDay(d); ready = true; break; } catch (e) { /* 次の候補の日 */ }
    }
    if (!ready) { setStatus('route.dayErr'); return; }
    ['rt-from', 'rt-to'].forEach(id => StopSuggest.attach($(id), stopItems));
    setStatus(null);
    // 残りの日は，ファイルを並行して取得し，日の組み立ては 1 日ずつ間を空けて行う（最初の検索と画面の操作を 1 つの長い処理で止めないため）
    const allDays = (async () => {
      const days = [...$('rt-date').options].map(o => o.value);
      await Promise.all(days.map(d => net.fetchDate(d).catch(() => { /* その日だけ飛ばす */ })));
      for (const d of days) {
        await new Promise(r => setTimeout(r, 0));
        try { addDay(d); } catch (e) { /* その日だけ飛ばす */ }
      }
    })();
    Promise.all([pinsP, allDays]).then(([raw]) => {
      try {
        mapPins = MapPins.parse(raw, new Set(places));
        // URL や記憶で同じ名前が既にあれば，そちらの座標を優先する
        mapPins.forEach(p => { if (!labeled.has(p.title)) labeled.set(p.title, { lat: p.lat, lon: p.lon }); });
      } catch (e) { mapPins = []; }
    });
    $('rt-swap').addEventListener('click', () => {
      const a = $('rt-from').value; $('rt-from').value = $('rt-to').value; $('rt-to').value = a;
      saveMemory(); updateFavStar();
    });
    // 隠した欄（日時・表示順・詳細設定）はプログラムだけが変え，変えた所で記憶する．ここでは出発・到着の入力欄だけを記憶する
    ['rt-from', 'rt-to'].forEach(id => $(id).addEventListener('change', saveMemory));
    $('rt-here').addEventListener('click', () => useHere(true));
    $('fav-dropdown-btn').addEventListener('click', () => openFavs(!$('fav-dropdown').classList.contains('open')));
    $('fav-dropdown-backdrop').addEventListener('click', () => openFavs(false));
    $('fav-dropdown-save').addEventListener('click', saveFav);
    bindSwipe();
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
      const open = !$('rt-pop').hidden ? $('rt-pop') : !$('rt-adv-pop').hidden ? $('rt-adv-pop') : null;
      if (!open) return;
      if (e.key === 'Tab') RouteCommon.trapTab(e, open);   // aria-modal の中に Tab の移動を閉じ込める
      else if (e.key === 'Escape') { if (open === $('rt-pop')) closeWhen(); else closeAdv(); }
    });
    document.querySelectorAll('#rt-tabs .rt-tab[data-prio]').forEach(b => b.addEventListener('click', () => { if (!b.disabled) setPrio(b.dataset.prio); }));
    $('rt-prio-more').addEventListener('change', e => { if (e.target.value) setPrio(e.target.value); });
    updateWhen(); updateTabs(); updateAdvSum();
    ['rt-from', 'rt-to'].forEach(id => $(id).addEventListener('input', updateFavStar));
    renderFavs();
    if (u && u.from && u.from.kind === 'here') useHere(u.auto);   // from=here: 位置情報の許可を求め，取れたら探す
    else if (u ? u.auto : $('rt-from').value && $('rt-to').value) search();
    // 準備ができた印．ブラウザのコンソールでの確認と tools/ui/flows.py の待ち合わせに使う
    window.JaistRoute = { plan: q => Planner.plan(net, q), net, Planner };
  }
  init();
})();
