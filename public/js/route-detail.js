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

  // 区間ごとの詳細（停留所の行・乗る路線・待ち・徒歩・乗換の後の便のボタン）
  function renderDetail(j, noWalk) {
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
        parts.push(`<button type="button" class="rt-alt-btn" data-leg="${k}" aria-expanded="false" title="${esc(t('route.altBtn'))}">${CLOCK_SVG}${esc(t('route.altBtn'))}</button>`);
      }
      h += row(l.to, parts);
    });
    const sum = [];
    if (j.wait) sum.push([t('route.wait'), j.wait]);
    sum.push([t('route.ride'), j.ride]);
    if (j.walk) sum.push([t('route.walkMin'), j.walk]);
    h += `<div class="rt-sum">${sum.map(([k, v]) => esc(k) + ' ' + esc(dur(v))).join(' · ')}</div>`;
    if (noWalk) {
      const d = noWalk.arr - j.arr;
      h += `<div class="rt-sum">${esc(d > 0 ? t('route.walkFaster', { n: d }) : t('route.walkSame'))}</div>`;
    }
    h += `<button type="button" class="rt-mapbtn" aria-expanded="false" title="${esc(t('route.map'))}">${MAP_SVG}</button></div>`;
    return h;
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
