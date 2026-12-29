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
  let netReady = null;   // 時刻表の読み込み（便の一覧・地図が待つ）．失敗したら null に戻し，次に押したときに取り直す
  function needNet() {
    if (net) return Promise.resolve(net);
    if (!netReady) {
      netReady = (async () => {
        const n = await Planner.load('data/');
        await n.ensureDate(state.date);
        stopKinds = StopIcons.kindsByStop(Planner.listLines(n, state.date));
        net = n;
        return n;
      })().catch(e => { netReady = null; throw e; });
    }
    return netReady;
  }
  // 停留所の移設などの案内．読めなくても経路は出す．表示の後に読めたときは案内の行だけを足す（描き直すと，開いた地図や一覧が閉じるため）
  let notices = [];
  const noticeHtml = name => RouteCommon.stopNotices(notices, journey.legs, name, state.date)
    .map(x => `<div class="rd-node-sub rd-sub-notice"><span class="rt-warn">${esc(currentLang === 'ja' ? x.ja : x.en)}</span></div>`).join('');
  fetch('data/stop_notices.json').then(r => (r.ok ? r.json() : null)).then(d => {
    if (!d) return;
    notices = d.notices;
    let added = false;
    document.querySelectorAll('#rd-body .rd-node').forEach(el => {
      const h = noticeHtml(el.dataset.stop), btn = el.querySelector('.rd-mid-btn');
      if (!h || el.querySelector('.rd-sub-notice')) return;
      if (btn) btn.insertAdjacentHTML('beforebegin', h); else el.insertAdjacentHTML('beforeend', h);
      added = true;
    });
    if (added) { placeMid(); placeNow(false); }
  }).catch(() => {});
  let endLabel = { from: null, to: null };
  let stopKinds = new Map();   // 停留所名 → 種類（bus・train）の集合．徒歩で始まる・終わる停留所の記号に使う
  const placeName = n => RouteCommon.placeName(n, endLabel);

  let clockDay = null;
  function updateClock() {
    const n = nowDate();
    $('header-time').textContent = pad(n.getHours()) + ':' + pad(n.getMinutes());
    if (clockDay && clockDay !== ymd(n) && typeof updateHeaderDate === 'function') updateHeaderDate();   // 開いたまま 0 時を過ぎたとき（一覧の画面と同じ）
    clockDay = ymd(n);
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
  const TRI_UP = '<svg class="rd-tri" viewBox="0 0 10 6" width="10" height="6" fill="currentColor" aria-hidden="true"><path d="M5 0L10 6H0Z"/></svg>';
  const TRI_DOWN = '<svg class="rd-tri" viewBox="0 0 10 6" width="10" height="6" fill="currentColor" aria-hidden="true"><path d="M5 6L10 0H0Z"/></svg>';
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
      // 同じ停留所で待つ点（two）は，着いた時刻を上，出る時刻を下に並べ，その真ん中の高さに停留所の名前と点を置く（2026-12-09 のユーザーの指示．それまでは出る時刻を路線名の行に置いた）
      const two = n.dep !== null && !n.depOnly;
      const alt = n.subs.find(x => x.type === 'alt'), altOnDep = alt && two;
      const time = (cls, m, lab, btn) => btn
        ? `<button type="button" class="${cls} rd-time-btn" data-leg="${alt.leg}" aria-haspopup="dialog" aria-label="${esc(t('route.altTime', { time: f(m) }))}" title="${esc(t('route.altTime', { time: f(m) }))}">${f(m)}</button>`
        : `<span class="${cls}" aria-label="${esc(f(m) + ' ' + t(lab))}">${f(m)}</span>`;
      // data-t・data-dep は今の位置の印に使う着・発の時刻（分）
      h += `<div class="rd-node${two ? ' rd-2t' : ''}" data-stop="${esc(n.name)}" data-t="${n.time}"${n.dep !== null ? ` data-dep="${n.dep}"` : ''}><span class="rd-dot"></span>`
        + `<div class="rd-node-head"><span class="rd-node-name">${StopIcons.html(n.kinds)}<span class="rd-node-text">${esc(placeName(n.name))}</span></span>`
        // 発・着は画面に出さない（2026-12-08 のユーザーの指示）．読み上げには付ける．徒歩で着いて待つ点は出る時刻だけを出す（depOnly）
        + (n.depOnly ? time('rd-node-time', n.dep, 'trip.dep', !!alt) : time('rd-node-time', n.time, n.lab, alt && !altOnDep))
        + (two ? time('rd-dep-time', n.dep, 'trip.dep', altOnDep) : '') + '</div>'
        // 待ちの行は乗換が 3 分以下のときの「乗り遅れに注意」だけ．便を選ぶ操作は出る時刻のボタンにある
        + n.subs.map(x => x.type === 'wait' ? (x.tight ? `<div class="rd-node-sub rd-sub-wait">${subHtml(x)}</div>` : '')
          : x.type === 'alt' ? '' : `<div class="rd-node-sub rd-sub-${x.type}">${subHtml(x)}</div>`).join('')
        + noticeHtml(n.name)
        + midBtn + '</div>';   // 途中の停留所のボタンは点の中に置き，上下の位置は placeMid が決める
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
    placeMid(); placeNow(false);   // 開閉の直後にその場で置き直す（ボタンと今の位置の印が 1 コマ遅れて動かないように）
  }

  function render() {
    const j = journey;
    closeOverlay(false);
    const title = esc(sideName(state.from, state.fromName, '出発地')) + ' → ' + esc(sideName(state.to, state.toName, '目的地'));
    $('rd-body').innerHTML = `<div class="card rd-head"><div class="rd-route">${title}</div><div class="rd-date">${esc(RouteCommon.dateLabel(state.date))}</div>`
      + `<div class="rd-timerow"><div class="trip-times rd-times"><span class="trip-dep">${j.depStr}</span><span class="trip-arrow">&rarr;</span><span class="trip-arr">${j.arrStr}</span></div>`
      + `<button type="button" class="rt-mapbtn" aria-haspopup="dialog" aria-label="${esc(t('route.map'))}" title="${esc(t('route.map'))}">${MAP_SVG}</button></div>`   // 地図のボタンは見出しのカードの時刻の右（2026-12-08 のユーザーの指示）
      + `<div class="trip-meta">${RouteCommon.metaHtml(j, state.prio)}</div></div>`
      + `<div class="card rt-detail">${renderDetail(j)}</div>`;
    $('rd-body').querySelectorAll('.rd-time-btn').forEach(b => b.addEventListener('click', () => openAlts(b)));
    $('rd-body').querySelectorAll('.rd-mid-btn').forEach(b => b.addEventListener('click', () => toggleMid(b)));
    bindMap();
    placeMid(); placeNow(false);
    // 字体の読み込みや画面の幅の変化で並びの高さが変わったら，次の描画の前に置き直す．
    // ResizeObserver の通知の中で書き込むと並びの高さが同じコマの中でまた変わり，「ResizeObserver loop completed with undelivered
    // notifications」のエラーが出ていた（2026-12-09 のレビューで確認）．開閉は toggleMid がその場で置き直す
    if (nowObs) nowObs.disconnect();
    if (typeof ResizeObserver === 'function') {
      let queued = false;
      nowObs = new ResizeObserver(() => {
        if (queued) return;
        queued = true;
        requestAnimationFrame(() => { queued = false; placeMid(); placeNow(false); });
      });
      nowObs.observe($('rd-body').querySelector('.rd-tl'));
    }
  }
  // 途中の停留所のボタン（時刻の列の「▲ 数 ▼」）は，閉じているときの上の時刻（点の時刻．待った後に出る時刻があればそれ）と
  // 下の時刻（次の点の時刻）の真ん中に置く（2026-12-09 のユーザーの指示）．真ん中は字形（下線を含む）の間の真ん中にし，上下の見える間隔をそろえる．
  // 間隔が MID_PAD より狭くなるときは点の下の余白を追加する（2026-12-09 のユーザーの指示．時刻とボタンが近すぎた）．
  // 開いている間も同じ位置に置き（開閉でボタンが動かないように．2026-12-09 のユーザーの指示），開いた一覧はボタンの下から始める．
  // 閉じているときの次の点の位置は，開いた一覧の高さを引いて求める．
  // ボタンの上端はページの整数の px にそろえる（端末の倍率で数と三角の描く位置の丸め方が違い，数が上下に約 1 px ずれるため）
  // 時刻の字形の上端（数字の高さ）と下端（基準線．下線があれば下線の下端）．基準線は幅と高さ 0 の inline-block の下端で求め，数字の高さは使っている字体で測る．
  // 全部の時刻に目印を入れてからまとめて測り，その後でまとめて書き込む（2026-12-09 までは時刻ごとに目印の追加・測定・書き込みを繰り返し，
  // ボタン 3 個で約 24 回のレイアウトの計算と 18 個の canvas を作っていた）
  const scroller = () => document.querySelector('.route-main');
  function inkMap(els) {
    const cv = document.createElement('canvas').getContext('2d'), asc = new Map(), out = new Map();
    const marks = els.map(e => { const s = document.createElement('span'); s.style.cssText = 'display:inline-block;width:0;height:0'; e.appendChild(s); return [e, s]; });
    for (const [e, s] of marks) {
      const base = s.getBoundingClientRect().bottom, cs = getComputedStyle(e), font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      if (!asc.has(font)) { cv.font = font; asc.set(font, cv.measureText('0123456789').actualBoundingBoxAscent); }
      const ul = cs.textDecorationLine.includes('underline') ? (parseFloat(cs.textUnderlineOffset) || 0) + (parseFloat(cs.textDecorationThickness) || 1) : 0;
      out.set(e, [base - asc.get(font), base + ul]);
    }
    marks.forEach(([, s]) => s.remove());
    return out;
  }
  function placeMid() {
    const tl = $('rd-body') && $('rd-body').querySelector('.rd-tl');
    if (!tl) return;
    const nodes = [...tl.querySelectorAll('.rd-node')], items = [];
    tl.querySelectorAll('.rd-mid-btn').forEach(b => {
      const node = b.parentElement, list = document.getElementById(b.getAttribute('aria-controls'));
      const ups = node.querySelectorAll('.rd-node-time, .rd-dep-time'), up = ups[ups.length - 1];
      const next = nodes[nodes.indexOf(node) + 1], low = next && next.querySelector('.rd-node-time');
      if (up && low) items.push({ b, node, list, up, low });
    });
    if (!items.length) return;
    // 読み取り
    const ink = inkMap([...new Set(items.flatMap(x => [x.up, x.low]))]);
    const sc = scroller(), off = sc ? sc.scrollTop - sc.getBoundingClientRect().top : 0;   // 並びの内容の上端からの位置にする（スクロールの位置によらない）
    items.forEach(x => {
      x.h = x.b.getBoundingClientRect().height; x.lh = x.list && !x.list.hidden ? x.list.getBoundingClientRect().height : 0;
      x.nr = x.node.getBoundingClientRect(); x.extra0 = +(x.node.dataset.extra || 0);
    });
    // 書き込み．前の点の余白を変えた分（shift）だけ後の点は下へずれる
    let shift = 0;
    for (const x of items) {
      const upB = ink.get(x.up)[1] + shift, lowT0 = ink.get(x.low)[0] - x.lh + shift;
      const extra = Math.max(0, Math.ceil(x.h + 2 * MID_PAD - (lowT0 - upB - x.extra0))), d = extra - x.extra0;
      if (d) { x.node.dataset.extra = extra; x.node.style.paddingBottom = extra ? `calc(22px + ${extra}px)` : ''; }
      const nTop = x.nr.top + shift, nBottom = x.nr.bottom + shift + d, lowT = lowT0 + d;
      const top = Math.round((upB + lowT) / 2 - x.h / 2 + off) - off;   // 整数の px にそろえる
      x.b.style.top = (top - nTop).toFixed(2) + 'px';
      if (x.lh) x.list.style.paddingTop = Math.max(0, top + x.h + MID_GAP - nBottom).toFixed(2) + 'px';
      shift += d;
    }
  }
  // 字体（Noto Sans JP）の読み込みが描画の後に終わると，並びの高さが変わらずに字形の位置だけが変わり，ResizeObserver は通知しない．
  // 読み込みが終わるたびに置き直す（2026-12-09 のレビュー．一覧から渡した直後の表示でボタンが 2 px ずれたまま残っていた）
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { placeMid(); placeNow(false); });
  const MID_GAP = 4, MID_PAD = 7;   // 開いた一覧の最初の途中の停留所の行とボタンの下端の間，ボタンと上下の時刻の字形の間の最小（px）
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
  // ---- 乗る便の一覧（2026-12-08 の「便をずらす」から．2026-12-09 のユーザーの指示でずらす時間の −・＋ をやめ，一覧にした）----
  // 乗換の停留所で降りた後に乗れる便を，その日の最後の便まで出発の時刻順に並べる（Planner.alternatives の探す幅を 1 日にする）．
  // 着く時刻の最も早い便に「最速」を添え，今の経路の便に印（aria-current）を付ける
  const ALT_MAX = 200, ALT_WINDOW = 1500;
  const rideDep = (a, k) => (a.legs.slice(k + 1).find(x => x.type === 'trip') || a.legs[k + 1]).dep;
  function renderAlts(el, k) {
    const alts = Planner.alternatives(net, q, journey, k, ALT_MAX, 0, ALT_WINDOW);
    const best = alts.reduce((m, a) => (m === null || a.arr < m.arr ? a : m), null);
    alts.sort((x, y) => rideDep(x, k) - rideDep(y, k) || x.arr - y.arr);
    el.innerHTML = alts.length ? alts.map((a, n) => {
      const tag = a === best ? `<span class="rt-alt-tag">${esc(t('route.fastest'))}</span>` : '';
      // 乗る時刻 → 着く時刻（一覧の行と同じ形）
      return `<button type="button" class="rt-alt" data-n="${n}"${a.same ? ' aria-current="true"' : ''}><span class="rt-alt-times">${Planner.fmtTime(rideDep(a, k))}<span class="rt-alt-arrow" aria-hidden="true">→</span>${a.arrStr}</span>${tag}`
        + `<small>${esc(dur(a.total))}${a.transfers ? ' · ' + esc(t('route.transfers', { n: a.transfers })) : ''}</small></button>`;
    }).join('') : `<div class="rt-alt-empty">${esc(t('route.altNone'))}</div>`;
    el.querySelectorAll('.rt-alt').forEach(btn => btn.addEventListener('click', () => {
      const next = alts[+btn.dataset.n];
      if (next.same) { dismiss(); return; }
      closeOverlay(false);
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
    // 一覧を開くときに積んだ履歴（overlay）は，選んだ経路の履歴に置き換える（戻る 1 回で元の経路へ戻る）
    const st = { depth: histDepth() + 1 }, url = '?' + RouteCommon.toParams(state, sig);
    if (history.state && history.state.overlay) history.replaceState(st, '', url); else history.pushState(st, '', url);
    render();
    const sc = scroller(); if (sc) sc.scrollTop = 0;   // スクロールするのは .route-main（body は overflow:hidden．window.scrollTo は効果が無かった）
  }
  const histDepth = () => (history.state && history.state.depth) || 0;
  window.addEventListener('popstate', () => {
    closeOverlay();   // 便の一覧・地図を開いた後の戻る操作は，それを閉じるだけ
    const p = RouteCommon.fromParams(location.search);
    if (journey && p.sig === RouteCommon.sigOf(journey.legs)) return;
    const j = seen.get(p.sig);
    if (!j) { location.reload(); return; }
    journey = j;
    render();
  });
  // 下から開く便の一覧（シート）と地図（ポップアップ）は，開くときに履歴を 1 つ積み，端末の戻る操作で閉じる
  // （2026-12-09．Android の戻る操作で閉じずに一覧のページへ戻っていた）．閉じると押したボタンへ戻る．
  // 開いている間は Tab の移動をその中に閉じ込める（aria-modal）
  let overlay = null;   // { pop, from, onKey, onClose, leaving }
  function openOverlay(pop, from, onClose) {
    document.body.appendChild(pop);
    const onKey = e => { if (e.key === 'Escape') dismiss(); else if (e.key === 'Tab') RouteCommon.trapTab(e, pop); };
    overlay = { pop, from, onKey, onClose, leaving: false };
    document.addEventListener('keydown', onKey);
    pop.querySelector('.rt-pop-backdrop').addEventListener('click', dismiss);
    pop.querySelector('.jm-close').addEventListener('click', dismiss);
    history.pushState({ depth: histDepth(), overlay: true }, '');
  }
  // 閉じる（履歴は触らない）．refocus が false でなければ開いたボタンへフォーカスを戻す
  function closeOverlay(refocus) {
    if (!overlay) return;
    const { pop, from, onKey, onClose } = overlay;
    overlay = null;
    if (onClose) onClose();
    pop.remove(); document.removeEventListener('keydown', onKey);
    if (refocus !== false && from.isConnected) from.focus();
  }
  // 閉じるボタン・背景・Escape: 積んだ履歴を戻し，popstate で閉じる（端末の戻る操作と同じ道．2 回押しても 2 つ戻らないようにする）
  function dismiss() {
    if (!overlay || overlay.leaving) return;
    if (history.state && history.state.overlay) { overlay.leaving = true; history.back(); } else closeOverlay();
  }
  async function openAlts(b) {
    const k = +b.dataset.leg;
    if (overlay || b.getAttribute('aria-busy') === 'true') return;
    if (!net) {
      b.setAttribute('aria-busy', 'true');
      try { await needNet(); } catch (e) { /* 下で知らせる */ }
      b.removeAttribute('aria-busy');
      if (!b.isConnected) return;
      if (!net) { setStatus('route.dayErr'); return; }
    }
    if (overlay) return;
    const ride = journey.legs.slice(k + 1).find(x => x.type === 'trip'), stop = ride ? ride.from : journey.legs[k].to;   // 歩いて乗り換えるときは歩いた先の乗る停留所
    const pop = document.createElement('div'); pop.className = 'rt-pop rt-sheet-pop';
    pop.innerHTML = '<div class="rt-pop-backdrop"></div><div class="rt-sheet" role="dialog" aria-modal="true" aria-labelledby="rt-sheet-title">'
      + `<div class="jm-head"><h3 id="rt-sheet-title">${esc(t('route.altTitle', { stop: placeName(stop) }))}</h3><button type="button" class="jm-close" aria-label="${esc(t('route.close'))}" title="${esc(t('route.close'))}">${CLOSE_SVG}</button></div>`
      + '<div class="rt-alts"></div></div>';
    openOverlay(pop, b, null);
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
      if (b.getAttribute('aria-busy') === 'true' || overlay) return;
      b.setAttribute('aria-busy', 'true');
      try { await Promise.all([loadLeaflet(), needNet()]); } catch (e) { /* 下で判定する */ }
      b.removeAttribute('aria-busy');
      if (!b.isConnected || overlay) return;
      if (!net) { setStatus('route.dayErr'); return; }
      // 地図の部品を取得できない（通信の不調など）．ボタンは残し，押し直すと取り直す（2026-12-09 までは知らせずにボタンを消していた）
      if (typeof L === 'undefined') { setStatus('route.mapErr'); return; }
      const title = sideName(state.from, state.fromName, '出発地') + ' → ' + sideName(state.to, state.toName, '目的地');
      const pop = document.createElement('div'); pop.className = 'rt-pop jm-pop';
      pop.innerHTML = '<div class="rt-pop-backdrop"></div><div class="rt-pop-card jm-card" role="dialog" aria-modal="true" aria-labelledby="jm-title">'
        + `<div class="jm-head"><h3 id="jm-title">${esc(title)}</h3><button type="button" class="jm-close" aria-label="${esc(t('route.close'))}" title="${esc(t('route.close'))}">${CLOSE_SVG}</button></div>`
        + '<div class="jm-wrap"></div></div>';
      openOverlay(pop, b, () => { if (mapHandle) { mapHandle.destroy(); mapHandle = null; } });
      pop.querySelector('.jm-close').focus();
      mapHandle = JourneyMap.attach(pop.querySelector('.jm-wrap'), journey, net, state.date, q, dismiss, { nowMin });   // 座標が無く開けなかったときは閉じる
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
    // 一覧が渡した経路があれば，すぐ表示し，時刻表は後ろで読む
    const pass = state.from === 'here' ? null : RouteCommon.handoffTake(sessionStorage, location.search.replace(/^\?/, ''), Date.now());
    if (pass && RouteCommon.sigOf(pass.journey.legs) === p.sig) {
      journey = pass.journey; q = pass.q; stopKinds = pass.kinds;
      setStatus(null);
      render();
      needNet().catch(() => { /* 便の一覧・地図を押したときに取り直す */ });
      return;
    }
    // 時刻表の読み込みと現在地の取得は並行する（2026-12-09 までは時刻表を読み終えてから位置を取っていた）
    if (state.from === 'here') setStatus('route.hereWait');
    const places = Promise.all([resolvePlace(state.from), resolvePlace(state.to)]);
    try { await needNet(); } catch (e) { fail('route.dayErr'); return; }
    const [from, to] = await places;
    if (!from || !to) { fail(state.from === 'here' && !from ? 'route.hereErr' : 'route.detail.missing'); return; }
    if (typeof from === 'object' || typeof to === 'object') await net.loadWalkGraph();   // 一覧と同じ道のりで探し直す（route.js の search）
    const pr = RouteCommon.plan(Planner, net, state, from, to);
    q = pr.q;
    if (pr.r.error) { fail('route.detail.missing'); return; }
    journey = RouteCommon.findJourney(Planner, net, q, pr.r.journeys, p.sig);
    if (!journey) { fail('route.detail.missing'); return; }
    setStatus(null);
    render();
  }
  init();
})();
