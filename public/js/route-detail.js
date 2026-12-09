// ===== route-detail.html: 経路の詳細ページ =====
// 一覧（route.html）の行から開く．一覧が渡した経路（RouteCommon.handoffTake）があればそれをすぐ出し，時刻表は後から読む（後の便・地図に使う）．
// 渡された経路が無ければ（共有された URL など），URL の検索条件で同じ探索をし直し，経路の同一性 j の経路を出す（route-common.js）．
// 乗換の停留所で後の便を選ぶと経路を入れ替え，URL の j も書き換える（再読み込み・共有でも同じ経路になる）．
// 現在地（from=here）の座標は URL に入れず，このページで位置を取り直す（保存も送信もしない）．
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  const { esc, dur } = RouteCommon;
  const pad = n => String(n).padStart(2, '0');
  const nowDate = () => (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  const ymd = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  // 今の時刻を経路の日の分（0 時からの分．日をまたぐ便は 24 時以降）で返す．経路が今日・前日でなければ null（地図の今の位置に使う）
  function nowMin() {
    const n = nowDate(), m = n.getHours() * 60 + n.getMinutes() + n.getSeconds() / 60;
    if (state.date === ymd(n)) return m;
    const y = new Date(n.getFullYear(), n.getMonth(), n.getDate() - 1);
    return state.date === ymd(y) ? m + 1440 : null;
  }
  let net = null, state = null, q = null, journey = null, mapHandle = null;
  let netReady = null;   // 時刻表の読み込み（後の便・地図・徒歩なしとの比較が待つ）
  let endLabel = { from: null, to: null };
  let stopKinds = new Map();   // 停留所名 → 種類（bus・train）の集合．徒歩で始まる・終わる停留所の記号に使う
  const placeName = n => RouteCommon.placeName(n, endLabel);

  function updateClock() {
    const n = nowDate();
    $('header-time').textContent = pad(n.getHours()) + ':' + pad(n.getMinutes());
  }
  // 状態の文．言語を切り替えたときに引き直せるよう，訳語のキーを覚えておく（文が無ければ null）
  let statusKey = null, failed = false;
  function setStatus(key) { statusKey = key; $('rd-status').textContent = key ? t(key) : ''; }
  function fail(key) {
    failed = true;
    setStatus(key);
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

  const CLOSE_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
  const MAP_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z"/><path d="M15 5.764v15"/><path d="M9 3.236v15"/></svg>';

  // ---- 経路の時刻の並び（トップの「詳細」の時刻の並びと同じ形．経路検索の画面だけ線の種類を分ける）----
  // 停留所ごとに点を置き，点の間の線を区間の種類で描き分ける（電車は線路，バスは道路，徒歩は点線．同じ停留所での待ちは点 1 つで線を引かない）．
  // 停留所の名前の横には駅・バス停・施設などの記号（stop-icons.js）を付ける．
  // 途中の停留所は「途中 n 駅」のボタンで開く．乗換の停留所から乗る行には「後の便」のボタンを置く．
  // 途中の停留所の数の上下の三角（字体によらず同じ形にするため記号で描く．小さくても形が分かるよう塗る）
  const TRI_UP = '<svg class="rd-tri" viewBox="0 0 8 5" width="8" height="5" fill="currentColor" aria-hidden="true"><path d="M4 0L8 5H0Z"/></svg>';
  const TRI_DOWN = '<svg class="rd-tri" viewBox="0 0 8 5" width="8" height="5" fill="currentColor" aria-hidden="true"><path d="M4 5L8 0H0Z"/></svg>';
  // 出発地・目的地（座標）の記号: 現在地，名前の付いた地点（JAIST MAP の施設など），名前の無い座標
  function endKind(side) {
    const v = state[side];
    if (v === 'here') return 'here';
    return RouteQuery.parseCoord(v) ? (state[side + 'Name'] ? 'place' : 'point') : null;
  }
  // 点の列は route-common.js の timelineNodes が作る（試験は tests/route-common.test.js）．ここでは添え書きを HTML にする
  // 待ちの分（「乗換（11分待）」）は出さない．着いた時刻と次に出る時刻の 2 つで分かるため（2026-12-08 のユーザーの指示）．
  // 乗換が 3 分以下のときだけ「乗り遅れに注意」を残す
  function subHtml(sub) {
    if (sub.type === 'wait') return '<span class="rt-warn">' + esc(t('route.tight')) + '</span>';
    // 徒歩の分はどの根拠（道のり・直線の概算・個別の値）でも「（概算）」とだけ添える（2026-12-08 のユーザーの指示．距離と出典は出さない）
    if (sub.type === 'move') return esc(t('route.walkLeg'));   // 電車とバスの乗換の駅とバス停の間は「徒歩」だけ（RouteCommon.timelineNodes）
    if (sub.type === 'walk') return esc(t('route.walkLeg')) + ' ' + sub.leg.minutes + esc(t('route.min')) + esc(t('route.approx'));
    const l = sub.leg;
    const rname = RouteCommon.legRouteName(l, currentLang !== 'ja');   // 電車は行き先を添える
    return esc(rname) + (l.base === 'shuttle_komatsu' ? ' ' + t('status.reserveLink') : '');   // 小松線は予約制（トップの詳細と同じ案内）
  }
  function renderDetail(j) {
    const f = Planner.fmtTime;
    let h = '<div class="rd-tl">';
    const nodes = RouteCommon.timelineNodes(j.legs, { from: endKind('from'), to: endKind('to') }, stopKinds);
    nodes.forEach((n, ni) => {
      // 途中の停留所の開閉のボタン（時刻の列の「△ 数 ▽」）と，開く一覧の id
      const mids = n.mid ? n.mid.stops.slice(1, -1) : [], midId = 'rd-mid-' + ni;
      const midLabel = n.mid ? t(n.mid.kind === 'train' ? 'route.midTrain' : 'route.midBus', { n: mids.length }) : '';
      const midBtn = n.mid ? `<button type="button" class="rd-mid-btn" aria-expanded="false" aria-controls="${midId}" aria-label="${esc(midLabel)}" title="${esc(midLabel)}">${TRI_UP}<span class="rd-mid-n">${mids.length}</span>${TRI_DOWN}</button>` : '';
      // 線は区間ごとに 1 本の要素（rd-seg）で描き，乗る点と途中の停留所の行をまたいでも枕木や破線の間隔が途切れないようにする
      if (n.line) h += `<div class="rd-seg rd-ln-${n.line}">`;
      // 乗換の後に乗る便は，その出る時刻を青いボタンにし，押すと下から便の一覧を開く（2026-12-09 のユーザーの指示．それまでは路線名の下の「便をずらす」のボタン）．
      // 出る時刻は，同じ停留所で待つ点では路線名の行の時刻，それ以外（待たない・徒歩で着いて待つ・駅とバス停の 2 点）では点の時刻
      const alt = n.subs.find(x => x.type === 'alt'), altOnDep = alt && n.dep !== null && !n.depOnly;
      const time = (cls, m, lab, btn) => btn
        ? `<button type="button" class="${cls} rd-time-btn" data-leg="${alt.leg}" aria-haspopup="dialog" aria-label="${esc(t('route.altTime', { time: f(m) }))}" title="${esc(t('route.altBtn'))}">${f(m)}</button>`
        : `<span class="${cls}" aria-label="${esc(f(m) + ' ' + t(lab))}">${f(m)}</span>`;
      // data-t・data-dep は今の位置の印に使う着・発の時刻（分）
      h += `<div class="rd-node" data-t="${n.time}"${n.dep !== null ? ` data-dep="${n.dep}"` : ''}><span class="rd-dot"></span>`
        + `<div class="rd-node-head"><span class="rd-node-name">${StopIcons.html(n.kinds)}<span class="rd-node-text">${esc(placeName(n.name))}</span></span>`
        // 発・着は画面に出さない（2026-12-08 のユーザーの指示）．読み上げには付ける．徒歩で着いて待つ点は出る時刻だけを出す（depOnly）
        + (n.depOnly ? time('rd-node-time', n.dep, 'trip.dep', !!alt) : time('rd-node-time', n.time, n.lab, alt && !altOnDep)) + '</div>'
        + (() => {
          // 待ってから出る時刻は，待ちの次の行（乗る路線名・徒歩）の左の時刻の列に置く
          let afterWait = false;
          return n.subs.map(x => {
            if (x.type === 'wait') { afterWait = true; return x.tight ? `<div class="rd-node-sub rd-sub-wait">${subHtml(x)}</div>` : ''; }
            if (x.type === 'alt') return '';
            const dep = n.dep !== null && afterWait && !n.depOnly ? time('rd-dep-time', n.dep, 'trip.dep', altOnDep) : '';
            afterWait = false;
            return `<div class="rd-node-sub rd-sub-${x.type}">${dep}${subHtml(x)}</div>`;
          }).join('');
        })() + midBtn + '</div>';   // 途中の停留所のボタンは点の中に置き，上下の位置は placeMid が決める
      if (n.mid) {
        // 途中の停留所の一覧（閉じている間は高さを取らない）
        h += `<div class="rd-mid" id="${midId}" hidden><div class="rd-mid-list">${mids.map(s => `<div class="rd-mid-stop" data-t="${s.time}"><span class="rd-mid-dot"></span><span class="rd-mid-name">${esc(tStop(s.name))}</span><span class="rd-mid-time">${f(s.time)}</span></div>`).join('')}</div></div>`;
      }
      if (n.line) h += '</div>';
    });
    // 今の位置の印は下向きの三角（進む向きが分かるように．2026-12-09 のユーザーの指示）
    h += `<span class="rd-now" hidden role="img" aria-label="${esc(t('route.nowPos'))}" title="${esc(t('route.nowPos'))}"><svg viewBox="0 0 26 22" width="26" height="22" aria-hidden="true"><path d="M2.5 3H23.5L13 19.5Z"/></svg></span></div>`;
    // 時刻の並びの下の待ち・乗車・徒歩の合計と「徒歩なしの最良より n 分速い」は出さない（2026-12-09 のユーザーの指示）
    return h;
  }
  // 途中の停留所の開閉
  function toggleMid(b) {
    const list = document.getElementById(b.getAttribute('aria-controls')), open = list.hidden;
    list.hidden = !open;
    b.setAttribute('aria-expanded', String(open));
  }

  function render() {
    const j = journey;
    if (mapHandle) { mapHandle.destroy(); mapHandle = null; }
    document.querySelectorAll('.jm-pop').forEach(p => p.remove());
    const title = esc(sideName(state.from, state.fromName, '出発地')) + ' → ' + esc(sideName(state.to, state.toName, '目的地'));
    $('rd-body').innerHTML = `<div class="card rd-head"><div class="rd-route">${title}</div><div class="rd-date">${esc(RouteCommon.dateLabel(state.date))}</div>`
      + `<div class="rd-timerow"><div class="trip-times rd-times"><span class="trip-dep">${j.depStr}</span><span class="trip-arrow">&rarr;</span><span class="trip-arr">${j.arrStr}</span></div>`
      + `<button type="button" class="rt-mapbtn" aria-haspopup="dialog" aria-label="${esc(t('route.map'))}" title="${esc(t('route.map'))}">${MAP_SVG}</button></div>`   // 地図のボタンは見出しのカードの時刻の右（2026-12-08 のユーザーの指示）
      + `<div class="trip-meta">${RouteCommon.metaHtml(j, state.prio)}</div></div>`
      + `<div class="card rt-detail">${renderDetail(j)}</div>`;
    $('rd-body').querySelectorAll('.rd-time-btn').forEach(b => b.addEventListener('click', () => openAlts(b)));
    $('rd-body').querySelectorAll('.rd-mid-btn').forEach(b => b.addEventListener('click', () => toggleMid(b)));
    bindMap();
    placeMid();
    placeNow(false);
    // 途中の停留所・便をずらす欄の開閉や字体の読み込みで並びの高さが変わったら，途中の停留所のボタンと今の位置の印をすぐに置き直す
    if (nowObs) nowObs.disconnect();
    if (typeof ResizeObserver === 'function') { nowObs = new ResizeObserver(() => { placeMid(); placeNow(false); }); nowObs.observe($('rd-body').querySelector('.rd-tl')); }
  }
  // 途中の停留所のボタン（時刻の列の「▲ 数 ▼」）は，上の時刻（点の時刻．待った後に出る時刻があればそれ）と下の時刻（次の点の時刻．
  // 一覧を開いていれば最初の途中の停留所の時刻）の中心の真ん中に置く（2026-12-09 のユーザーの指示）
  function placeMid() {
    const tl = $('rd-body') && $('rd-body').querySelector('.rd-tl');
    if (!tl) return;
    const nodes = [...tl.querySelectorAll('.rd-node')], mid = e => { const r = e.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
    tl.querySelectorAll('.rd-mid-btn').forEach(b => {
      const node = b.parentElement, list = document.getElementById(b.getAttribute('aria-controls'));
      const ups = node.querySelectorAll('.rd-node-time, .rd-dep-time'), up = ups[ups.length - 1];
      const next = nodes[nodes.indexOf(node) + 1], low = list && !list.hidden ? list.querySelector('.rd-mid-time') : next && next.querySelector('.rd-node-time');
      if (up && low) b.style.top = ((mid(up) + mid(low)) / 2 - node.getBoundingClientRect().top).toFixed(1) + 'px';
    });
  }
  // 時刻の並びの今の位置の印（2026-12-09 のユーザーの指示）．今日（日をまたぐ便は前日）の経路の出発から到着までの間だけ出し，
  // 停留所の点（着・発）と開いた途中の停留所の時刻の間に比例して置く（RouteCommon.progressY）．10 秒ごとに動かす
  let nowObs = null;
  // animate: 時刻が進んだときだけ滑らかに動かし，開閉などで並びが変わったときは移動の効果を付けずにすぐ置く（2026-12-09 のユーザーの指示．
  // 開閉の後に 0.8 秒かけて正しい位置へ動いていた）
  function placeNow(animate) {
    const tl = $('rd-body') && $('rd-body').querySelector('.rd-tl'), mk = tl && tl.querySelector('.rd-now');
    if (!mk) return;
    const top = tl.getBoundingClientRect().top, pts = [];
    tl.querySelectorAll('.rd-node > .rd-dot, .rd-mid:not([hidden]) .rd-mid-dot').forEach(d => {
      const host = d.parentElement, r = d.getBoundingClientRect(), y = r.top + r.height / 2 - top;
      pts.push([+host.dataset.t, y]);
      if (host.dataset.dep) pts.push([+host.dataset.dep, y]);
    });
    const y = RouteCommon.progressY(pts, nowMin());
    mk.hidden = y === null;
    if (y === null) return;
    if (!animate) mk.style.transition = 'none';
    mk.style.top = y.toFixed(1) + 'px';
    if (!animate) { void mk.offsetTop; mk.style.transition = ''; }   // 置いた位置を確定してから効果を戻す
  }

  // 乗換の停留所から先の後の便を 5 件まで出し，選ぶと経路を入れ替える（URL の j も書き換える）
  // ---- 便をずらす（2026-12-08 のユーザーの指示．旧「後の便」）----
  // 乗換の停留所で降りた後に乗る便を，最速の便とその後の 2 本から選ぶ．降りた停留所で過ごす時間（店に入るなど）を
  // 15 分刻みで指定すると，降りた時刻からその時間をずらした以降の 3 本を出す（Planner.alternatives の shiftMin）．
  // ずらす時間は乗換ごとにこのページの中だけで覚える（URL には選んだ経路だけを入れる）
  const ALT_COUNT = 3, SHIFT_STEP = 15, SHIFT_MAX = 6 * 60;
  const shiftByLeg = new Map();
  const MINUS_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14"/></svg>';
  const PLUS_SVG = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>';
  function shiftText(m) {
    if (!m) return t('route.shiftNone');
    const h = Math.floor(m / 60), mm = m % 60;
    return '+' + (currentLang === 'ja' ? (h ? h + '時間' : '') + (mm ? mm + '分' : '') : [h ? h + ' h' : '', mm ? mm + ' min' : ''].filter(Boolean).join(' '));
  }
  function renderAlts(el, k, focusD) {
    const s = shiftByLeg.get(k) || 0;
    const alts = Planner.alternatives(net, q, journey, k, ALT_COUNT, s);
    const step = (d, svg, key, off) => `<button type="button" class="rt-shift-btn" data-d="${d}" aria-label="${esc(t(key))}" title="${esc(t(key))}"${off ? ' disabled' : ''}>${svg}</button>`;
    el.innerHTML = `<div class="rt-shift"><span class="rt-shift-label">${esc(t('route.shift'))}</span>${step(-SHIFT_STEP, MINUS_SVG, 'route.shiftLess', s <= 0)}`
      + `<span class="rt-shift-val" aria-live="polite">${esc(shiftText(s))}</span>${step(SHIFT_STEP, PLUS_SVG, 'route.shiftMore', s >= SHIFT_MAX)}</div>`
      // ずらすときは何時以降の便かを出す（15 分ずらしても次の便が同じなら候補は変わらないため，変わらない理由が分かるようにする）
      + `<div class="rt-shift-from">${s ? esc(t('route.shiftFrom', { time: Planner.fmtTime(journey.legs[k].arr + s) })) : ''}</div>`
      + (alts.length ? alts.map((a, n) => {
        const tag = n === 0 && s === 0 ? `<span class="rt-alt-tag">${esc(t('route.fastest'))}</span>` : '';
        const dep = Planner.fmtTime((a.legs.slice(k + 1).find(x => x.type === 'trip') || a.legs[k + 1]).dep);
        // 乗る時刻 → 着く時刻（一覧の行と同じ形）
        return `<button type="button" class="rt-alt" data-n="${n}"${a.same ? ' aria-current="true"' : ''}><span class="rt-alt-times">${dep}<span class="rt-alt-arrow" aria-hidden="true">→</span>${a.arrStr}</span>${tag}`
          + `<small>${esc(dur(a.total))}${a.transfers ? ' · ' + esc(t('route.transfers', { n: a.transfers })) : ''}</small></button>`;
      }).join('') : `<div class="rt-alt-empty">${esc(t('route.altNone'))}</div>`);
    el.querySelectorAll('.rt-shift-btn').forEach(btn => btn.addEventListener('click', () => {
      const d = +btn.dataset.d;
      shiftByLeg.set(k, Math.min(SHIFT_MAX, Math.max(0, s + d)));
      renderAlts(el, k, d);
    }));
    if (focusD) { const f = el.querySelector(`.rt-shift-btn[data-d="${focusD}"]:not([disabled])`) || el.querySelector('.rt-shift-btn:not([disabled])'); if (f) f.focus(); }
    el.querySelectorAll('.rt-alt').forEach(btn => btn.addEventListener('click', () => {
      const next = alts[+btn.dataset.n];
      closeSheet(false);
      if (next.same) return;
      for (const key of [...shiftByLeg.keys()]) if (key > k) shiftByLeg.delete(key);   // 後ろの乗換は経路が変わるため覚えた時間を消す
      goJourney(next);
    }));
  }
  // 便を選ぶと，その乗換から後だけを変えた経路の詳細へ移る（2026-12-09 のユーザーの指示）．履歴を 1 つ進め，ブラウザの戻るで元の経路に戻る．
  // 選んだ経路は seen に覚え，戻る・進むでは探し直さずに出す（覚えていなければ読み込み直す）
  const seen = new Map();
  function goJourney(next) {
    seen.set(RouteCommon.sigOf(journey.legs), journey);
    journey = next;
    const sig = RouteCommon.sigOf(journey.legs);
    seen.set(sig, journey);
    history.pushState({ depth: histDepth() + 1 }, '', '?' + RouteCommon.toParams(state, sig));
    render();
    window.scrollTo(0, 0);
  }
  const histDepth = () => (history.state && history.state.depth) || 0;
  window.addEventListener('popstate', () => {
    const p = RouteCommon.fromParams(location.search), j = seen.get(p.sig);
    if (!j) { location.reload(); return; }
    closeSheet(false);
    journey = j;
    render();
  });
  // 下から開く便の一覧（シート）．閉じると押した時刻のボタンへ戻る
  let sheet = null;
  function closeSheet(refocus) {
    if (!sheet) return;
    const { pop, from, onKey } = sheet;
    sheet = null;
    pop.remove(); document.removeEventListener('keydown', onKey);
    if (refocus !== false && from.isConnected) from.focus();
  }
  async function openAlts(b) {
    const k = +b.dataset.leg;
    if (sheet || b.getAttribute('aria-busy') === 'true') return;
    if (!net) {
      b.setAttribute('aria-busy', 'true');
      try { await netReady; } catch (e) { /* 下で何もしない */ }
      b.removeAttribute('aria-busy');
      if (!b.isConnected) return;
      if (!net) { setStatus('route.dayErr'); return; }
    }
    if (sheet) return;
    const ride = journey.legs.slice(k + 1).find(x => x.type === 'trip'), stop = ride ? ride.from : journey.legs[k].to;   // 歩いて乗り換えるときは歩いた先の乗る停留所
    const pop = document.createElement('div'); pop.className = 'rt-pop rt-sheet-pop';
    pop.innerHTML = '<div class="rt-pop-backdrop"></div><div class="rt-sheet" role="dialog" aria-modal="true" aria-labelledby="rt-sheet-title">'
      + `<div class="jm-head"><h3 id="rt-sheet-title">${esc(t('route.altTitle', { stop: placeName(stop) }))}</h3><button type="button" class="jm-close" aria-label="${esc(t('route.close'))}" title="${esc(t('route.close'))}">${CLOSE_SVG}</button></div>`
      + '<div class="rt-alts"></div></div>';
    document.body.appendChild(pop);
    const onKey = e => { if (e.key === 'Escape') closeSheet(); };
    sheet = { pop, from: b, onKey };
    document.addEventListener('keydown', onKey);
    pop.querySelector('.rt-pop-backdrop').addEventListener('click', () => closeSheet());
    pop.querySelector('.jm-close').addEventListener('click', () => closeSheet());
    renderAlts(pop.querySelector('.rt-alts'), k);
    (pop.querySelector('.rt-alt[aria-current="true"]') || pop.querySelector('.jm-close')).focus();
  }

  // 地図（押すとポップアップで開き，閉じると止める）．見出しのカードの中に開くとページの表示がずれるため，ポップアップにした（2026-12-08 のユーザーの指示）
  // 地図の部品（Leaflet）は地図を初めて開くときに読み込む（2026-12-08．ページの表示を Leaflet の取得で待たせないため）
  const LEAFLET = {
    css: ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.css', 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='],
    js: ['https://unpkg.com/leaflet@1.9.4/dist/leaflet.js', 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='],
  };
  let leafletP = null;
  function loadLeaflet() {
    if (typeof L !== 'undefined') return Promise.resolve();
    if (!leafletP) {
      const add = (tag, [url, sri]) => new Promise((res, rej) => {
        const el = document.createElement(tag);
        if (tag === 'link') { el.rel = 'stylesheet'; el.href = url; } else el.src = url;
        el.integrity = sri; el.crossOrigin = ''; el.onload = res; el.onerror = rej;
        document.head.appendChild(el);
      });
      leafletP = Promise.all([add('link', LEAFLET.css), add('script', LEAFLET.js)]).catch(e => { leafletP = null; throw e; });
    }
    return leafletP;
  }
  function bindMap() {
    const b = $('rd-body').querySelector('.rt-mapbtn');
    if (!b) return;
    if (typeof JourneyMap === 'undefined') { b.remove(); return; }
    b.addEventListener('click', async () => {
      if (b.getAttribute('aria-busy') === 'true' || document.querySelector('.jm-pop')) return;
      b.setAttribute('aria-busy', 'true');
      try { await Promise.all([loadLeaflet(), netReady]); } catch (e) { /* 下で判定する */ }
      b.removeAttribute('aria-busy');
      if (!b.isConnected || document.querySelector('.jm-pop')) return;
      if (!net) { setStatus('route.dayErr'); return; }
      if (typeof L === 'undefined') { b.remove(); return; }   // 地図の部品を取得できない（通信の不調など）
      const title = sideName(state.from, state.fromName, '出発地') + ' → ' + sideName(state.to, state.toName, '目的地');
      const pop = document.createElement('div'); pop.className = 'rt-pop jm-pop';
      pop.innerHTML = '<div class="rt-pop-backdrop"></div><div class="rt-pop-card jm-card" role="dialog" aria-modal="true" aria-labelledby="jm-title">'
        + `<div class="jm-head"><h3 id="jm-title">${esc(title)}</h3><button type="button" class="jm-close" aria-label="${esc(t('route.close'))}" title="${esc(t('route.close'))}">${CLOSE_SVG}</button></div>`
        + '<div class="jm-wrap"></div></div>';
      document.body.appendChild(pop);
      const close = () => {
        if (mapHandle) { mapHandle.destroy(); mapHandle = null; }
        pop.remove(); document.removeEventListener('keydown', onKey);
        if (b.isConnected) b.focus();
      };
      const onKey = e => { if (e.key === 'Escape') close(); };
      document.addEventListener('keydown', onKey);
      pop.querySelector('.rt-pop-backdrop').addEventListener('click', close);
      pop.querySelector('.jm-close').addEventListener('click', close);
      pop.querySelector('.jm-close').focus();
      mapHandle = JourneyMap.attach(pop.querySelector('.jm-wrap'), journey, net, state.date, q, close, { nowMin });   // 座標が無く開けなかったときは閉じる
    });
  }

  // 戻る: 一覧から開いたときは履歴で戻り（一覧の位置もそのまま），共有などで直接開いたときは同じ条件の検索の画面を開く
  function bindBack() {
    const a = $('rd-back');
    a.href = 'route.html?' + RouteCommon.listParams(state);   // 始発・終電と詳細設定も同じ一覧に戻す
    a.addEventListener('click', e => {
      let fromList = false;
      try { const r = new URL(document.referrer); fromList = r.origin === location.origin && /\/route\.html$/.test(r.pathname); } catch (err) { /* 直接開いた */ }
      if (fromList && history.length > 1) { e.preventDefault(); history.go(-1 - histDepth()); }   // 便を選んで進めた分（goJourney）も戻る
    });
  }

  // 言語切替の再描画（i18n.js の refreshUI を上書き）
  // 固定の文の訳（applyStaticTranslations）は setLang が先に行う
  window.refreshUI = function () {
    if (failed) { fail(statusKey); return; }
    setStatus(statusKey);
    if (journey) render();
  };

  async function init() {
    initSettingsDropdown();
    applyStaticTranslations();
    updateClock(); setInterval(() => { updateClock(); placeNow(true); }, 10000);
    setStatus('route.detail.loading');
    const p = RouteCommon.fromParams(location.search);
    state = p.state;
    if (!state.from || !state.to || !state.date || !p.sig) { fail('route.detail.bad'); return; }
    bindBack();
    endLabel = { from: state.fromName, to: state.toName };
    const loadNet = async () => {
      const n = await Planner.load('data/');
      await n.ensureDate(state.date);
      stopKinds = StopIcons.kindsByStop(Planner.listLines(n, state.date));
      net = n;
    };
    // 一覧が渡した経路があれば，すぐ表示し，時刻表は後ろで読む
    const pass = state.from === 'here' ? null : RouteCommon.handoffTake(sessionStorage, location.search.replace(/^\?/, ''), Date.now());
    if (pass && RouteCommon.sigOf(pass.journey.legs) === p.sig) {
      journey = pass.journey; q = pass.q; stopKinds = pass.kinds;
      setStatus(null);
      render();
      netReady = loadNet();
      netReady.catch(() => { /* 後の便・地図を押したときに知らせる */ });
      return;
    }
    netReady = loadNet();
    try { await netReady; } catch (e) { fail('route.dayErr'); return; }
    if (state.from === 'here') setStatus('route.hereWait');
    const [from, to] = await Promise.all([resolvePlace(state.from), resolvePlace(state.to)]);
    if (!from || !to) { fail(state.from === 'here' && !from ? 'route.hereErr' : 'route.detail.missing'); return; }
    if (typeof from === 'object' || typeof to === 'object') await net.loadWalkGraph();   // 一覧と同じ道のりで探し直す（route.js の search）
    const pr = RouteCommon.plan(Planner, net, state, from, to);
    q = pr.q;
    if (pr.r.error) { fail('route.detail.missing'); return; }
    q.walkOnly = Planner.walkOnly(net, { date: state.date, from, to, walk: q.walk, walkOnlyMaxMin: +state.walkonly });
    journey = RouteCommon.findJourney(Planner, net, q, pr.r.journeys, p.sig);
    if (!journey) { fail('route.detail.missing'); return; }
    setStatus(null);
    render();
  }
  init();
})();
