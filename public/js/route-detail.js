// ===== route-detail.html: 経路の詳細ページ =====
// 一覧（route.html）の行から開く．URL の検索条件で同じ探索をし直し，経路の同一性 j の経路を出す（route-common.js）．
// 乗換の停留所で後の便を選ぶと経路を入れ替え，URL の j も書き換える（再読み込み・共有でも同じ経路になる）．
// 現在地（from=here）の座標は URL に入れず，このページで位置を取り直す（保存も送信もしない）．
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const { esc, dur } = RouteCommon;
  const pad = n => String(n).padStart(2, '0');
  const nowDate = () => (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  let net = null, state = null, q = null, journey = null, mapHandle = null;
  let endLabel = { from: null, to: null };
  let stopKinds = new Map();   // 停留所名 → 種類（bus・train）の集合．徒歩で始まる・終わる停留所の記号に使う
  const placeName = n => RouteCommon.placeName(n, endLabel);

  function updateClock() {
    const n = nowDate();
    $('header-time').textContent = pad(n.getHours()) + ':' + pad(n.getMinutes());
  }
  function fail(key) {
    $('rd-status').textContent = t(key);
    $('rd-body').innerHTML = '<p class="rt-note"><a href="route.html">' + esc(t('route.detail.toList')) + '</a></p>';
  }

  // 地点の文字列を探索の地点にする．'here' は端末の位置を取り直す
  function resolvePlace(v) {
    if (v !== 'here') return Promise.resolve(RouteQuery.parseCoord(v) || v || null);
    return new Promise(res => {
      if (!navigator.geolocation) { res(null); return; }
      navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude }), () => res(null),
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
    });
  }
  // 見出しの「出発 → 到着」の名前（表示名，現在地，停留所名．名前の無い座標は出発地・目的地）
  function sideName(v, name, end) {
    if (name) return name;
    if (v === 'here') return t('route.hereLabel');
    if (RouteQuery.parseCoord(v)) return placeName(end);
    return tStop(v);
  }

  // 徒歩の根拠: road=OSM の歩行者の道のり，approx=直線距離からの概算，fixed=個別に決めた値
  function walkBasis(l) {
    if (!l.basis) return '';
    return ' · ' + esc(t('route.basis.' + l.basis, { m: l.meters == null ? '' : Math.round(l.meters / 10) * 10 }));
  }
  const MAP_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/></svg>';
  const CLOCK_SVG = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

  // ---- 経路の時刻の並び（トップの「詳細」の時刻の並びと同じ形．経路検索の画面だけ線の種類を分ける）----
  // 停留所ごとに点を置き，点の間の線を区間の種類で描き分ける（電車は線路，バスは道路，徒歩は点線，同じ停留所での待ちは破線）．
  // 停留所の名前の横には駅・バス停・施設などの記号（stop-icons.js）を付ける．乗る停留所は「乗車」，最後に降りる停留所は「降車」．
  // 途中の停留所は「途中 n 駅」のボタンで開く．乗換の停留所から乗る行には「後の便」のボタンを置く．
  const CHEV_SVG = '<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  // 出発地・目的地（座標）の記号: 現在地，名前の付いた地点（JAIST MAP の施設など），名前の無い座標
  function endKind(side) {
    const v = state[side];
    if (v === 'here') return 'here';
    return RouteQuery.parseCoord(v) ? (state[side + 'Name'] ? 'place' : 'point') : null;
  }
  // 点の列は route-common.js の timelineNodes が作る（試験は tests/route-common.test.js）．ここでは添え書きを HTML にする
  function subHtml(sub) {
    if (sub.type === 'wait') {
      const tight = sub.tight ? ' <span class="rt-warn">' + esc(t('route.tight')) + '</span>' : '';
      return esc(sub.transfer ? t('status.waitTransfer', { n: sub.min }) : t('route.waitMin', { n: sub.min })) + tight;
    }
    if (sub.type === 'walk') return esc(t('route.walkLeg')) + ' ' + sub.leg.minutes + esc(t('route.min')) + walkBasis(sub.leg);
    if (sub.type === 'alt') return `<button type="button" class="rt-alt-btn" data-leg="${sub.leg}" aria-expanded="false" title="${esc(t('route.altBtn'))}">${CLOCK_SVG}${esc(t('route.altBtn'))}</button>`;
    const l = sub.leg;
    const rname = currentLang === 'ja' ? (l.routeName || l.routeId) : (typeof SEG_ROUTE_NAMES_EN !== 'undefined' && SEG_ROUTE_NAMES_EN[l.routeName]) || l.routeName;
    return esc(rname) + (l.base === 'shuttle_komatsu' ? ' ' + t('status.reserveLink') : '');   // 小松線は予約制（トップの詳細と同じ案内）
  }
  function renderDetail(j, noWalk) {
    const f = Planner.fmtTime;
    let h = '<div class="rd-tl">';
    const nodes = RouteCommon.timelineNodes(j.legs, { from: endKind('from'), to: endKind('to') }, stopKinds);
    for (const n of nodes) {
      const tag = n.tag ? `<span class="rd-tag">${esc(t(n.tag))}</span>` : '';
      // 線は区間ごとに 1 本の要素（rd-seg）で描き，乗る点と途中の停留所の行をまたいでも枕木や破線の間隔が途切れないようにする
      if (n.line) h += `<div class="rd-seg rd-ln-${n.line}">`;
      h += `<div class="rd-node"><span class="rd-dot"></span>`
        + `<div class="rd-node-head"><span class="rd-node-name">${StopIcons.html(n.kinds)}<span class="rd-node-text">${esc(placeName(n.name))}</span>${tag}</span>`
        + `<span class="rd-node-time" aria-label="${esc(f(n.time) + ' ' + t(n.lab))}">${f(n.time)}</span></div>`   // 発・着は画面に出さない（2026-12-08 のユーザーの指示）．読み上げには付ける
        + n.subs.map(x => `<div class="rd-node-sub rd-sub-${x.type}">${subHtml(x)}</div>`).join('') + '</div>';
      if (n.mid) {
        const mids = n.mid.stops.slice(1, -1);
        const label = t(n.mid.kind === 'train' ? 'route.midTrain' : 'route.midBus', { n: mids.length });
        h += `<div class="rd-mid"><button type="button" class="rd-mid-btn" aria-expanded="false">${CHEV_SVG}<span>${esc(label)}</span></button>`
          + `<div class="rd-mid-list" hidden>${mids.map(s => `<div class="rd-mid-stop"><span class="rd-mid-dot"></span><span class="rd-mid-name">${esc(tStop(s.name))}</span><span class="rd-mid-time">${f(s.time)}</span></div>`).join('')}</div></div>`;
      }
      if (n.line) h += '</div>';
    }
    h += '</div>';
    const sum = [];
    if (j.wait) sum.push([t('route.wait'), j.wait]);
    sum.push([t('route.ride'), j.ride]);
    if (j.walk) sum.push([t('route.walkMin'), j.walk]);
    h += `<div class="rt-sum">${sum.map(([k, v]) => esc(k) + ' ' + esc(dur(v))).join(' · ')}</div>`;
    if (noWalk) {
      const d = noWalk.arr - j.arr;
      h += `<div class="rt-sum">${esc(d > 0 ? t('route.walkFaster', { n: d }) : t('route.walkSame'))}</div>`;
    }
    h += `<button type="button" class="rt-mapbtn" aria-expanded="false" title="${esc(t('route.map'))}">${MAP_SVG}</button>`;
    return h;
  }
  // 途中の停留所の開閉
  function toggleMid(b) {
    const list = b.nextElementSibling, open = list.hidden;
    list.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
  }

  // 乗換の徒歩を使う経路は，同じ時刻以降に出る徒歩なしの最良と到着を比べる
  function noWalkBest(j) {
    if (!j.legs.some(l => l.type === 'walk' && l.from !== '出発地' && l.to !== '目的地')) return null;
    const r = Planner.plan(net, Object.assign({}, q, { walk: Object.assign({}, q.walk, { enabled: false }), arrive: undefined,
      depart: Planner.fmtTime(j.dep), window: 2000, results: 1, priority: 'time' }));
    return r.journeys[0] || null;
  }

  function render() {
    const j = journey;
    if (mapHandle) { mapHandle.destroy(); mapHandle = null; }
    const title = esc(sideName(state.from, state.fromName, '出発地')) + ' → ' + esc(sideName(state.to, state.toName, '目的地'));
    $('rd-body').innerHTML = `<div class="card rd-head"><div class="rd-route">${title}</div><div class="rd-date">${esc(RouteCommon.dateLabel(state.date))}</div>`
      + `<div class="trip-times rd-times"><span class="trip-dep">${j.depStr}</span><span class="trip-arrow">&rarr;</span><span class="trip-arr">${j.arrStr}</span></div>`
      + `<div class="trip-meta">${RouteCommon.metaHtml(j, q, endLabel)}</div></div>`
      + `<div class="card rt-detail">${renderDetail(j, noWalkBest(j))}</div>`;
    $('rd-body').querySelectorAll('.rt-alt-btn').forEach(b => b.addEventListener('click', () => toggleAlts(b)));
    $('rd-body').querySelectorAll('.rd-mid-btn').forEach(b => b.addEventListener('click', () => toggleMid(b)));
    bindMap();
  }

  // 乗換の停留所から先の後の便を 5 件まで出し，選ぶと経路を入れ替える（URL の j も書き換える）
  function toggleAlts(b) {
    const k = +b.dataset.leg, box = b.nextElementSibling;
    if (box && box.classList.contains('rt-alts')) { box.remove(); b.setAttribute('aria-expanded', 'false'); return; }
    const alts = Planner.alternatives(net, q, journey, k, 5);
    const el = document.createElement('div'); el.className = 'rt-alts';
    el.innerHTML = alts.length ? alts.map((a, n) => `<button type="button" class="rt-alt" data-n="${n}"${a.same ? ' aria-current="true"' : ''}><span>${Planner.fmtTime(a.legs[k + 1].dep)}</span><span>${a.arrStr} ${esc(t('route.altArr'))}</span><small>${esc(dur(a.total))}${a.transfers ? ' · ' + esc(t('route.transfers', { n: a.transfers })) : ''}</small></button>`).join('')
      : `<div class="rt-alt-empty">${esc(t('route.altNone'))}</div>`;
    b.after(el); b.setAttribute('aria-expanded', 'true');
    el.querySelectorAll('.rt-alt').forEach(btn => btn.addEventListener('click', () => {
      journey = alts[+btn.dataset.n];
      history.replaceState(null, '', '?' + RouteCommon.toParams(state, RouteCommon.sigOf(journey.legs)));
      render();
    }));
  }

  // 地図（押すと開き，もう一度押すと閉じる．開いている間だけ動かす）
  function bindMap() {
    const b = $('rd-body').querySelector('.rt-mapbtn');
    if (!b) return;
    if (typeof L === 'undefined' || typeof JourneyMap === 'undefined') { b.remove(); return; }
    b.addEventListener('click', () => {
      const card = b.closest('.rt-detail'), ex = card.querySelector('.jm-wrap');
      if (ex) { if (mapHandle) { mapHandle.destroy(); mapHandle = null; } ex.remove(); b.setAttribute('aria-expanded', 'false'); return; }
      const box = document.createElement('div'); box.className = 'jm-wrap';
      card.appendChild(box); b.setAttribute('aria-expanded', 'true');
      mapHandle = JourneyMap.attach(box, journey, net, state.date, q, () => { box.remove(); b.setAttribute('aria-expanded', 'false'); });
    });
  }

  // 戻る: 一覧から開いたときは履歴で戻り（一覧の位置もそのまま），共有などで直接開いたときは同じ条件の検索の画面を開く
  function bindBack() {
    const a = $('rd-back');
    const p = new URLSearchParams();
    p.set('from', state.from); if (state.fromName) p.set('fromName', state.fromName);
    p.set('to', state.to); if (state.toName) p.set('toName', state.toName);
    if (state.date) p.set('date', state.date);
    if (state.mode === 'arrive' && state.time) p.set('arrive', state.time);
    if (state.prio !== 'time') p.set('prio', state.prio);
    a.href = 'route.html?' + p.toString();
    a.addEventListener('click', e => {
      let fromList = false;
      try { const r = new URL(document.referrer); fromList = r.origin === location.origin && /\/route\.html$/.test(r.pathname); } catch (err) { /* 直接開いた */ }
      if (fromList && history.length > 1) { e.preventDefault(); history.back(); }
    });
  }

  // 言語切替の再描画（i18n.js の refreshUI を上書き）
  window.refreshUI = function () {
    applyStaticTranslations();
    if (journey) { $('rd-status').textContent = ''; render(); }
  };

  async function init() {
    initSettingsDropdown();
    applyStaticTranslations();
    updateClock(); setInterval(updateClock, 10000);
    $('rd-status').textContent = t('route.detail.loading');
    const p = RouteCommon.fromParams(location.search);
    state = p.state;
    if (!state.from || !state.to || !state.date || !p.sig) { fail('route.detail.bad'); return; }
    bindBack();
    endLabel = { from: state.fromName, to: state.toName };
    try {
      net = await Planner.load('data/');
      await net.ensureDate(state.date);
      stopKinds = StopIcons.kindsByStop(Planner.listLines(net, state.date));
    } catch (e) { fail('route.dayErr'); return; }
    if (state.from === 'here') $('rd-status').textContent = t('route.hereWait');
    const [from, to] = await Promise.all([resolvePlace(state.from), resolvePlace(state.to)]);
    if (!from || !to) { fail(state.from === 'here' && !from ? 'route.hereErr' : 'route.detail.missing'); return; }
    const pr = RouteCommon.plan(Planner, net, state, from, to);
    q = pr.q;
    if (pr.r.error) { fail('route.detail.missing'); return; }
    q.walkOnly = Planner.walkOnly(net, { date: state.date, from, to, walk: q.walk, walkOnlyMaxMin: +state.walkonly });
    journey = RouteCommon.findJourney(Planner, net, q, pr.r.journeys, p.sig);
    if (!journey) { fail('route.detail.missing'); return; }
    $('rd-status').textContent = '';
    render();
  }
  init();
})();
