// ===== 経路検索の一覧（route.html）と経路の詳細（route-detail.html）の共通部分 =====
// 訳語，検索条件と URL の変換，探索の条件の組み立て，経路の要約の行，経路の作り直しを持つ．
// 一覧の行を押すと，検索条件と経路の同一性（乗る便の並び）を URL に入れて詳細ページを開く．
// 詳細ページは同じ条件で探し直して同じ経路を取り出す（URL だけで開けるため，共有・再読み込みでも同じ経路になる）．
// 画面に依存しない部分は tests/route-common.test.js で試験する．ブラウザは window.RouteCommon，Node は require で使う．
(function (root) {
  'use strict';

  if (typeof TRANSLATIONS !== 'undefined') {
    // ---- 翻訳（既存の辞書に，経路検索のページ用のキーだけを足す．既存ページは影響を受けない）----
    Object.assign(TRANSLATIONS.ja, {
      'route.title': '経路検索（試験公開）',
      'route.from': '出発', 'route.to': '到着', 'route.date': '日付',
      'route.prio.time': '早：到着時刻順', 'route.prio.transfers': '楽：乗換回数順', 'route.prio.wait': '待ち時間順',
      'route.prio.ride': '乗車時間順', 'route.prio.fare': '安：安い順', 'route.prio.fareOff': '安：安い順（運賃表の準備中）',
      'route.advanced': '詳細設定', 'route.maxTransfers': '乗換回数の上限', 'route.unlimited': '無制限',
      'route.speed': '歩く速さ',
      'route.speed.slow': 'ゆっくり', 'route.speed.normal': '普通', 'route.speed.fast': '速い',
      'route.maxWait': '乗換待ち時間の上限',
      'route.search': '検索', 'route.placeholder': '駅、バス停',
      'route.note': '時刻表のデータに基づく静的な案内です。遅延・運休は反映されません。',
      'route.unknownPlace': '停留所が見つかりません: ${name}', 'route.loading': '時刻表を読み込み中…',
      'route.none': '条件に合う経路がありません。時刻・日付・乗換回数の上限を変えてみてください。',
      'route.why.limit': '乗換${n}回以上にすると経路があります（今の上限では出ません）。詳細設定の乗換回数の上限を上げてください。',
      'route.why.limitWait': '乗換待ちを${w}分以上にすると経路があります（今の上限では出ません）。詳細設定の乗換待ち時間の上限を上げてください。',
      'route.why.limitEither': '乗換${n}回以上か、乗換待ち${w}分以上にすると経路があります（今の上限では出ません）。詳細設定のどちらかの上限を上げてください。',
      'route.why.limitBoth': '乗換回数の上限と乗換待ち時間の上限の両方を上げると経路があります（乗換${n}回・乗換待ち${w}分以上）。',
      'route.samePlace': '出発地と目的地が同じです。どちらかを変えてください。', 'route.minN': '${n}分',
      'route.why.beforeFirst': 'この日は ${t} 着が最も早く、指定の時刻までに着く便がありません。',
      'route.why.unconnected': 'この日のダイヤでは、この 2 地点を結ぶ路線の組み合わせがありません（徒歩の乗換の範囲も含む）。',
      'route.why.suspended': 'この日のダイヤでは、この 2 地点を結ぶ経路がありません。この日は ${names} が全便運休です。',
      'route.why.window': '指定の時刻から 3 時間以内に便が無いため、範囲を広げて表示しています（最も近い便は ${t}）。',
      'route.count': '${n} 件の候補のうち上位 ${m} 件', 'route.countDay': 'この日の経路 ${n} 件', 'route.countDayNow': 'この日の経路 ${n} 件（${t} 以降は ${m} 件）', 'route.transfers': '乗換${n}回', 'route.direct': '直通',
      'route.walkDist': '約 ${m} m',
      'route.walkLeg': '徒歩', 'route.tight': '乗り遅れに注意', 'route.nowPos': '今の位置（時刻表からの推定）',
      'route.best': '最上位', 'route.min': '分', 'route.approx': '（概算）', 'route.yen': '円',
      'route.dayErr': 'この日のダイヤを読み込めませんでした',
      'route.here': '現在地', 'route.hereLabel': '現在地', 'route.pinSub': 'J-MAP', 'route.hereWait': '現在地を取得中…',
      'route.hereErr': '現在地を取得できませんでした（位置情報の許可を確認してください）', 'route.hereUnsupported': 'この端末では現在地を取得できません',
      'route.farStops': '徒歩 15 分以内に便のある停留所が無いため、徒歩 30 分以内の停留所から探しました。',
      'route.noNearbyFar': '徒歩 30 分以内に停留所がありません。', 'route.gmaps': 'Google マップで経路を見る',
      'route.walkOnlyMax': '表示する徒歩のみ経路の時間上限', 'route.walkOnlyOff': '表示しない', 'route.walkOnly': '歩くだけ 約 ${n} 分',
      'route.whenTitle': '日時を指定', 'route.now': '現在時刻', 'route.cancel': 'キャンセル', 'route.close': '閉じる', 'route.ok': '決定',
      'route.hour': '時', 'route.minute': '分',
      'route.mode.depart': '出発', 'route.mode.arrive': '到着', 'route.mode.first': '始発', 'route.mode.last': '終電',
      'route.tab.fast': '早', 'route.tab.cheap': '安', 'route.tab.easy': '楽', 'route.tab.time': '到着時刻順', 'route.tab.fare': '運賃順',
      'route.tab.transfers': '乗換回数順', 'route.tab.more': 'その他の順', 'route.tab.fareOff': '準備中',
      'route.favSave': 'お気に入りに保存', 'route.favDup': 'この条件は保存済みです。',
      'route.favSaved': 'お気に入りに保存しました。メイン画面の星の一覧にも表示されます。', 'route.favNeed': '出発と到着を入力してから保存してください。',
      'route.mapErr': '地図の部品を読み込めませんでした。通信の状態を確認して、もう一度押してください。', 'route.altTitle': '${stop} から乗る便', 'route.altTime': '${time} 発。乗る便を選ぶ', 'route.altNone': 'この時刻以降に乗れる便がありません',
      'route.fastest': '最速',
      'route.gain': '時間がほとんど縮まない乗換を除く',
      'route.advReset': '既定に戻す', 'route.advDefault': '既定', 'route.advSumTr': '乗換 ${v} 回まで', 'route.advSumWait': '乗換待ち ${v}まで',
      'route.advSumSpeed': '歩く速さ ${v}', 'route.advSumWalk': '徒歩のみ ${v}まで', 'route.advSumWalkOff': '徒歩のみ経路なし', 'route.advSumGain': '乗換の絞り込みなし',
    });
    Object.assign(TRANSLATIONS.en, {
      'route.title': 'Route search (trial)',
      'route.from': 'From', 'route.to': 'To', 'route.date': 'Date',
      'route.prio.time': 'Fast: by arrival time', 'route.prio.transfers': 'Easy: by transfers', 'route.prio.wait': 'By waiting time',
      'route.prio.ride': 'By riding time', 'route.prio.fare': 'Cheap: by fare', 'route.prio.fareOff': 'Cheap: by fare (fare table pending)',
      'route.advanced': 'Advanced', 'route.maxTransfers': 'Max transfers', 'route.unlimited': 'Unlimited',
      'route.speed': 'Walking speed',
      'route.speed.slow': 'Slow', 'route.speed.normal': 'Normal', 'route.speed.fast': 'Fast',
      'route.maxWait': 'Max transfer wait',
      'route.search': 'Search', 'route.placeholder': 'Station, bus stop',
      'route.note': 'Static guidance from timetable data. Delays and cancellations are not reflected.',
      'route.unknownPlace': 'Stop not found: ${name}', 'route.loading': 'Loading timetables…',
      'route.none': 'No route found. Try changing the time, date or transfer limit.',
      'route.why.limit': 'A route exists with ${n}+ transfer(s). Raise the transfer limit in the advanced settings.',
      'route.why.limitWait': 'A route exists if you allow waits of ${w} min or more. Raise the waiting limit in the advanced settings.',
      'route.why.limitEither': 'A route exists with ${n}+ transfer(s) or with waits of ${w} min or more. Raise either limit in the advanced settings.',
      'route.why.limitBoth': 'A route exists if you raise both the transfer limit and the waiting limit (${n}+ transfer(s), waits of ${w} min or more).',
      'route.samePlace': 'The origin and destination are the same. Change one of them.', 'route.minN': '${n} min',
      'route.why.beforeFirst': 'The earliest arrival that day is ${t}; nothing arrives by your time.',
      'route.why.unconnected': 'No combination of routes (including walking transfers) connects these two places on this date.',
      'route.why.suspended': 'No route connects these two places on this date. No service on this date: ${names}.',
      'route.why.window': 'No service within 3 hours of your time, so the search range was widened (nearest: ${t}).',
      'route.count': 'Top ${m} of ${n} candidates', 'route.countDay': '${n} routes on this day', 'route.countDayNow': '${n} routes on this day (${m} from ${t})', 'route.transfers': '${n} transfer(s)', 'route.direct': 'Direct',
      'route.walkDist': 'about ${m} m',
      'route.walkLeg': 'Walk', 'route.tight': 'Tight connection', 'route.nowPos': 'Current position (estimated from the timetable)',
      'route.best': 'Top', 'route.min': 'min', 'route.approx': ' (approx.)', 'route.yen': 'JPY',
      'route.dayErr': 'Could not load the timetable for this day',
      'route.here': 'My location', 'route.hereLabel': 'My location', 'route.pinSub': 'J-MAP', 'route.hereWait': 'Getting your location…',
      'route.hereErr': 'Could not get your location (check the location permission)', 'route.hereUnsupported': 'Location is not available on this device',
      'route.farStops': 'No stop with service within a 15-minute walk, so routes from stops within a 30-minute walk are shown.',
      'route.noNearbyFar': 'No stop within a 30-minute walk.', 'route.gmaps': 'Open directions in Google Maps',
      'route.walkOnlyMax': 'Max time for walk-only routes', 'route.walkOnlyOff': 'Hide', 'route.walkOnly': 'Walk only: about ${n} min',
      'route.whenTitle': 'Choose date and time', 'route.now': 'Now', 'route.cancel': 'Cancel', 'route.close': 'Close', 'route.ok': 'OK',
      'route.hour': 'Hour', 'route.minute': 'Minute',
      'route.mode.depart': 'Depart', 'route.mode.arrive': 'Arrive', 'route.mode.first': 'First', 'route.mode.last': 'Last',
      'route.tab.fast': 'Fast', 'route.tab.cheap': 'Cheap', 'route.tab.easy': 'Easy', 'route.tab.time': 'by arrival', 'route.tab.fare': 'by fare',
      'route.tab.transfers': 'by transfers', 'route.tab.more': 'Other order', 'route.tab.fareOff': 'pending',
      'route.favSave': 'Save to favorites', 'route.favDup': 'This search is already saved.',
      'route.favSaved': 'Saved to favorites. It also appears in the star list on the main screen.', 'route.favNeed': 'Enter the origin and destination before saving.',
      'route.mapErr': 'Could not load the map. Check your connection and tap again.', 'route.altTitle': 'Trips from ${stop}', 'route.altTime': 'Departs ${time}. Choose another trip', 'route.altNone': 'No trips after this time',
      'route.fastest': 'Fastest',
      'route.gain': 'Skip transfers that barely save time',
      'route.advReset': 'Reset', 'route.advDefault': 'Default', 'route.advSumTr': 'up to ${v} transfers', 'route.advSumWait': 'transfer wait up to ${v}',
      'route.advSumSpeed': 'walking ${v}', 'route.advSumWalk': 'walk-only up to ${v}', 'route.advSumWalkOff': 'no walk-only route', 'route.advSumGain': 'all transfers',
    });
    Object.assign(TRANSLATIONS.ja, {
      'route.detail.title': '経路の詳細', 'route.detail.loading': '経路を読み込み中…',
      'route.detail.missing': 'この経路は見つかりませんでした。検索の画面から選び直してください。',
      'route.detail.bad': '経路の条件が足りません。検索の画面から選んでください。',
      'route.detail.back': '検索の結果へ戻る', 'route.detail.toList': '検索の画面へ',
      'route.pagePrev': '前の 5 件', 'route.pageNext': '次の 5 件', 'route.pager': '一覧のページ',
      'route.kind.train': '駅', 'route.kind.bus': 'バス停', 'route.kind.place': '施設', 'route.kind.here': '現在地', 'route.kind.point': '地点',
      'route.midTrain': '途中${n}駅', 'route.midBus': '途中${n}停留所',
    });
    Object.assign(TRANSLATIONS.en, {
      'route.detail.title': 'Route details', 'route.detail.loading': 'Loading the route…',
      'route.detail.missing': 'This route was not found. Please choose it again from the search page.',
      'route.detail.bad': 'The route conditions are missing. Please choose a route from the search page.',
      'route.detail.back': 'Back to results', 'route.detail.toList': 'Go to search',
      'route.pagePrev': 'Previous 5', 'route.pageNext': 'Next 5', 'route.pager': 'Result pages',
      'route.kind.train': 'Station', 'route.kind.bus': 'Bus stop', 'route.kind.place': 'Facility', 'route.kind.here': 'My location', 'route.kind.point': 'Point',
      'route.midTrain': '${n} stops', 'route.midBus': '${n} stops',
    });
  }

  const WALK_MAX_METERS = 400;   // 歩く距離の上限（画面からは変えない）
  const NEAR_MIN = 15;           // 座標で指定した地点から候補にする停留所までの徒歩の上限（分）
  const FAR_MAX_MIN = 30;        // 徒歩 15 分以内に停留所が無い地点だけ，候補の停留所をこの分まで広げる
  const MODES = ['depart', 'arrive', 'first', 'last'];
  const PRIOS = ['time', 'transfers', 'wait', 'ride', 'fare'];
  // 検索条件．一覧の画面の入力と同じ項目で，詳細ページの URL に入れて渡す
  //   from / to: 停留所名 | '緯度,経度' | 'here'（現在地．座標は URL に入れず，詳細ページで取り直す）
  //   fromName / toName: 座標の地点の表示名，date: YYYY-MM-DD，mode: depart | arrive | first | last，time: 到着の指定の時刻
  const DEFAULTS = { from: '', fromName: null, to: '', toName: null, date: '', mode: 'depart', time: '', prio: 'time',
    maxtr: '3', maxwait: '40', speed: '80', gain: true, walkonly: '20' };

  const clean = s => { const v = [...String(s || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()].slice(0, 60).join('').trim(); return v || null; };

  // 検索条件と経路の同一性 sig を URL の引数の文字列にする（既定の値の項目は省く）
  function toParams(st, sig) {
    const p = new URLSearchParams();
    p.set('from', st.from); if (st.fromName) p.set('fromName', st.fromName);
    p.set('to', st.to); if (st.toName) p.set('toName', st.toName);
    p.set('date', st.date);
    if (st.mode !== DEFAULTS.mode) p.set('mode', st.mode);
    if (st.mode === 'arrive' && st.time) p.set('time', st.time);
    for (const k of ['prio', 'maxtr', 'maxwait', 'speed', 'walkonly']) if (String(st[k]) !== DEFAULTS[k]) p.set(k, st[k]);
    if (!st.gain) p.set('gain', '0');
    if (sig) p.set('j', sig);
    return p.toString();
  }
  // URL の引数の文字列を { state, sig } にする．形の違う値は既定に戻す
  function fromParams(search) {
    const p = new URLSearchParams(search || '');
    const g = k => (p.get(k) || '').trim();
    const num = (k, re) => (re.test(g(k)) ? g(k) : DEFAULTS[k]);
    const state = {
      from: g('from'), fromName: clean(p.get('fromName')), to: g('to'), toName: clean(p.get('toName')),
      date: /^\d{4}-\d{2}-\d{2}$/.test(g('date')) ? g('date') : '',
      mode: MODES.includes(g('mode')) ? g('mode') : DEFAULTS.mode,
      time: /^\d{1,2}:\d{2}$/.test(g('time')) ? g('time') : '',
      prio: PRIOS.includes(g('prio')) ? g('prio') : DEFAULTS.prio,
      maxtr: num('maxtr', /^(\d{1,2}|unlimited)$/), maxwait: num('maxwait', /^\d{1,4}$/), speed: num('speed', /^\d{2,3}$/),
      walkonly: num('walkonly', /^\d{1,3}$/), gain: g('gain') !== '0',
    };
    return { state, sig: g('j') };
  }

  // 探索の条件（planner.js の plan に渡す q）．出発・始発・終電はその日の全出発，到着は指定の時刻までに着く上位の候補
  function makeQuery(st, from, to, nearMaxMin) {
    const q = {
      date: st.date, from, to, mode: st.mode, priority: st.prio,
      maxTransfers: st.maxtr === 'unlimited' ? null : +st.maxtr,
      maxWaitMin: +st.maxwait,
      minGainPerTransfer: st.gain ? 3 : 0,
      walk: { enabled: true, maxMeters: WALK_MAX_METERS, speed: +st.speed },
      nearMaxMin: nearMaxMin || NEAR_MIN,
    };
    if (st.mode === 'arrive' && st.time) q.arrive = st.time;
    else Object.assign(q, { depart: '00:00', window: 2000, results: 1000 });
    return q;
  }
  // 一覧（route.html）の URL の引数．route-query.js の parse が読む形にする（出発・到着の時刻は depart・arrive，mode は始発・終電だけ）．
  // 詳細ページの「検索の結果へ戻る」と，一覧が検索のたびに書く URL に使う．omitDate は日付を書かない（今日の一覧）
  function listParams(st, omitDate) {
    const p = new URLSearchParams();
    p.set('from', st.from); if (st.fromName) p.set('fromName', st.fromName);
    p.set('to', st.to); if (st.toName) p.set('toName', st.toName);
    if (st.date && !omitDate) p.set('date', st.date);
    if (st.mode === 'arrive' && st.time) p.set('arrive', st.time);
    else if (st.mode === 'depart' && st.time) p.set('depart', st.time);
    else if (st.mode === 'first' || st.mode === 'last') p.set('mode', st.mode);
    for (const k of ['prio', 'maxtr', 'maxwait', 'speed', 'walkonly']) if (String(st[k]) !== DEFAULTS[k]) p.set(k, st[k]);
    if (!st.gain) p.set('gain', '0');
    return p.toString();
  }

  // 探す．座標の地点で徒歩 15 分以内に停留所が無ければ，候補の停留所を徒歩 30 分まで広げて探し直す．
  // memo（呼び出し側の空のオブジェクト）を渡すと直前の探索を覚え，早（time）と楽（transfers）の切り替えでは探し直さずに候補を並べ直す．
  // 2 つは同じ候補の集合（劣る候補を除く条件が同じ）で，並べ替えの同順位は探索の順（planner.js の _ord）で決まるため，探し直した結果と同じになる
  // （到着の指定は上位の件数で切るため使い回さない．tests/route-common.test.js で照合）
  function plan(Planner, net, st, from, to, memo) {
    const key = memo && !(st.mode === 'arrive' && st.time) && (st.prio === 'time' || st.prio === 'transfers')
      ? JSON.stringify([Object.assign({}, st, { prio: '' }), from, to]) : null;
    if (key && memo.key === key) {
      const m = memo.pr;
      return { q: Object.assign({}, m.q, { priority: st.prio }), r: Object.assign({}, m.r, { journeys: Planner.sortJourneys(m.r.journeys.slice(), st.prio, false) }), far: m.far, hasCoord: m.hasCoord };
    }
    const pr = planOnce(Planner, net, st, from, to);
    if (memo) {
      const ok = key && !pr.r.error && pr.r.journeys.length;
      memo.key = ok ? key : null;
      memo.pr = ok ? Object.assign({}, pr, { q: Object.assign({}, pr.q) }) : null;   // 呼び出し側が q に書き足すため写しを持つ
    }
    return pr;
  }
  function planOnce(Planner, net, st, from, to) {
    const hasCoord = typeof from === 'object' || typeof to === 'object';
    let q = makeQuery(st, from, to, NEAR_MIN), r = Planner.plan(net, q), far = false;
    if (r.error === 'unknown-place' && hasCoord) {
      q = makeQuery(st, from, to, FAR_MAX_MIN); r = Planner.plan(net, q); far = r.error !== 'unknown-place';
      // 全便運休の停留所しか近くに無いときは，「停留所が無い」ではなく運休の路線を示す
      if (!far && net.day(st.date).suspended.length) {
        const s = Planner.plan(net, Object.assign({}, q, { suspendedStops: true }));
        if (s.error !== 'unknown-place') r = s;
      }
    }
    return { q, r, far, hasCoord };
  }

  // 経路の同一性: 乗る便の並び（路線・乗る時刻・降りる停留所）．planner.js の sigOf と同じ形
  const sigOf = legs => legs.filter(l => l.type === 'trip').map(l => l.routeId + '@' + l.dep + '>' + l.to).join('/');
  // 探した結果 journeys から sig の経路を取り出す．無ければ（便をずらして選び直した経路），一致する所までの経路から
  // 次の乗車を Planner.alternatives でたどって作る．ずらす時間は URL に無いため，ずらさない候補で見つからなければ，
  // sig の次の乗車の時刻までの 15 分刻みのずらし方を長い方から試す．見つからなければ null
  function findJourney(Planner, net, q, journeys, sig) {
    const target = sig ? sig.split('/') : [];
    if (!target.length) return null;
    const common = j => {
      const a = sigOf(j.legs).split('/');
      let n = 0;
      while (n < a.length && n < target.length && a[n] === target[n]) n++;
      return { n, full: n === target.length && a.length === target.length };
    };
    let best = null, bn = 0;
    for (const j of journeys) {
      const c = common(j);
      if (c.full) return j;
      if (c.n > bn) { bn = c.n; best = j; }
    }
    for (let step = 0; best && step < 10; step++) {
      const tripLegs = best.legs.map((l, i) => (l.type === 'trip' ? i : -1)).filter(i => i >= 0);
      const kk = tripLegs[bn - 1];
      let next = null, nn = bn;
      for (const s of shiftsToward(best.legs[kk].arr, target[bn])) {
        for (const a of Planner.alternatives(net, q, best, kk, 30, s)) {
          const c = common(a);
          if (c.full) return a;
          if (c.n > nn) { nn = c.n; next = a; }
        }
        if (next) break;
      }
      if (!next) break;
      best = next; bn = nn;
    }
    return null;
  }

  // 降りた時刻 arr から，sig の次の乗車（'路線@乗る時刻>降りる停留所'）までに試すずらす時間（分）: 0 と，15 分刻みの長い方から
  const SHIFT_STEP = 15;
  function shiftsToward(arr, want) {
    const m = /@(-?\d+)>/.exec(want || '');
    const out = [0];
    if (m) for (let s = Math.floor((+m[1] - arr) / SHIFT_STEP) * SHIFT_STEP; s >= SHIFT_STEP; s -= SHIFT_STEP) out.push(s);
    return out;
  }

  // 一覧を 5 件ずつのページに分ける．
  // 出発の時刻の指定（今日は今の時刻）q.ref があれば，過ぎた経路と，これから出る経路を別のページに分け，
  // これから出る経路の最初のページを開く．過ぎた経路は前のページに残す（乗った経路の確認用）．全部過ぎていれば最後のページを開く．
  // 時刻の指定が無ければ表示順のまま分け，始発・終電は印を付けた経路（q.edgeIdx）のページ，それ以外は 1 ページ目を開く．
  // 安・楽・待ち時間順・乗車時間順は，表示順で分けた後に各ページの中を出発の時刻順に並べる．1 ページ目は条件の最も良い 5 件になり，
  // ページの中は時刻順に読める（2026-12-08 のユーザーの指示．1 日全体を運賃順に並べると 12 時台に探して 19:58 発が先頭に来たため）．早はそのまま
  // 戻り値: { journeys: 並べ直した経路, pages: [[始め, 終わり（含まない）]], start: 開くページ（0 から）, nextIdx: これから出る最初の経路（無ければ -1），
  //   bestIdx: 表示順で最上位の経路の位置，edgeIdx: q.edgeIdx の経路の並べ直した後の位置（無ければ -1）}
  // 2026-12-08，楽（乗換回数順）で最初のページに過ぎた便が並んだ指摘から，表示順によらず分けるようにした
  const PAGE_SIZE = 5;
  function paginate(journeys, q) {
    const chunk = (s, e) => { const out = []; for (let i = s; i < e; i += PAGE_SIZE) out.push([i, Math.min(e, i + PAGE_SIZE)]); return out; };
    const n = journeys.length;
    let out, pages, start, nextIdx = -1;
    if (q.ref != null) {
      const past = journeys.filter(j => j.dep < q.ref), up = journeys.filter(j => j.dep >= q.ref);
      out = past.concat(up);
      pages = chunk(0, past.length).concat(chunk(past.length, n));
      start = up.length ? Math.ceil(past.length / PAGE_SIZE) : Math.max(0, pages.length - 1);
      nextIdx = up.length ? past.length : -1;
    } else {
      out = journeys.slice();
      pages = chunk(0, n);
      const s = (q.mode === 'first' || q.mode === 'last') && q.edgeIdx >= 0 ? Math.floor(q.edgeIdx / PAGE_SIZE) : 0;
      start = Math.min(s, Math.max(0, pages.length - 1));
    }
    if (q.priority && q.priority !== 'time') {
      for (const [s, e] of pages) out.splice(s, e - s, ...out.slice(s, e).sort((a, b) => a.dep - b.dep || a.arr - b.arr));
    }
    const edge = q.edgeIdx >= 0 ? journeys[q.edgeIdx] : null;
    return { journeys: out, pages: pages.length ? pages : [[0, 0]], start, nextIdx,
      bestIdx: n ? out.indexOf(journeys[0]) : -1, edgeIdx: edge ? out.indexOf(edge) : -1 };
  }

  // ---- 経路の詳細の時刻の並び（route-detail.js）----
  // 経路の区間 legs を，時刻の並びの点の列にする．点は停留所に着く・出る時刻ごとに置き，同じ停留所で待つときは着と発の 2 点にする
  //   ends: { from, to } 出発地・目的地（座標）の記号の種類（here・place・point．停留所なら null）
  //   stopKinds: 停留所名 → 種類（bus・train）の集合．徒歩で始まる・終わる停留所の記号に使う
  // 点: { name, time（分）, lab（'trip.dep' | 'trip.arr'）, kinds（記号の種類）, tag（乗車・降車の訳語キー）, subs, line, mid }
  //   subs: 添え書き [{ type: 'route', leg } | { type: 'alt', leg: 後の便を選ぶ乗車の番号 } | { type: 'walk', leg } | { type: 'move' }（駅とバス停の間の徒歩）| { type: 'wait', min, transfer, tight }]
  //   line: 次の点までの線（bus・train・walk・wait．最後の点は null），mid: 途中の停留所を持つ乗車の区間
  // 乗る停留所と降りる停留所の記号は乗る区間の種類にし，「小松駅」のバス停と駅を分ける
  // 電車とバスの乗換は，同じ名前でも駅とバス停を別の点にし，間を徒歩の点線と「徒歩」の文（move）でつなぐ（2026-12-09 のユーザーの指示．
  // 駅と同じ名前のバス停が乗換に十分なほど近いとは限らないため．探索は同じ名前の 1 地点のまま routes.json の乗換の分を使い，地図・便検索タブは変えない）
  function timelineNodes(legs, ends, stopKinds) {
    const L = legs, nodes = [], E = ends || {};
    const tripIdx = L.map((l, k) => (l.type === 'trip' ? k : -1)).filter(k => k >= 0);
    // time は着いた（出発点では出る）時刻，dep は同じ停留所で待ってから出る時刻（待たなければ null）．
    // depOnly は徒歩で着いて待つ点で，着いた時刻を出さず出る時刻だけを点の時刻に出す（2026-12-09 のユーザーの指示）
    // 乗車・降車の印は付けない（2026-12-08 のユーザーの指示）
    const node = (name, time, lab) => ({ name, time, lab, dep: null, depOnly: false, kinds: [], subs: [], line: null, mid: null });
    const endKinds = name => (name === '出発地' && E.from ? [E.from] : name === '目的地' && E.to ? [E.to] : []);
    L.forEach((l, k) => {
      const prev = L[k - 1];
      let start;
      if (!prev) { start = node(l.from, l.dep, 'trip.dep'); start.kinds = endKinds(l.from); nodes.push(start); }
      else {
        start = nodes[nodes.length - 1];
        const w = l.dep - prev.arr;
        if (prev.type === 'trip' && l.type === 'trip' && prev.kind !== l.kind) {
          // 電車とバスの乗換: 着いた点（降りた区間の種類の記号）から徒歩の線で，乗る区間の種類の記号の点へつなぐ．出る時刻は次の点の時刻．
          // 線に添える文は「徒歩」だけにする（分・距離は出さない．2026-12-09 のユーザーの指示で「徒歩（駅とバス停の間）」から変更）
          start.subs.push({ type: 'move' });
          if (w <= 3) start.subs.push({ type: 'wait', min: w, transfer: true, tight: true });
          start.line = 'walk';
          start = node(l.from, l.dep, 'trip.dep');
          nodes.push(start);
        } else if (w > 0) {
          // 同じ停留所で待つ: 点は 1 つのまま，着いた時刻の下に待ちの時間を書き，出る時刻は次の区間の行に置く．
          // 点と点を結ぶ線は移動だけを表す（待ちを 2 点と破線で描かない．2026-12-08 のユーザーの指示）
          start.subs.push({ type: 'wait', min: w, transfer: tripIdx.some(i => i < k), tight: w <= 3 && prev.type === 'trip' && l.type === 'trip' });
          start.dep = l.dep;
          if (prev.type === 'walk') start.depOnly = true;
        } else if (l.type === 'trip') start.lab = 'trip.dep';
      }
      if (l.type === 'trip') {
        // 記号は着いた区間と乗る区間の種類を合わせる（電車とバスの乗換は上で点を分けるため，ここで合わさるのはバス同士・電車同士）
        if (!endKinds(l.from).length) start.kinds = [...new Set([...start.kinds, l.kind])];
        start.subs.push({ type: 'route', leg: l });
        // 乗換の停留所から乗る点には，前の乗車の後の便を選ぶボタンを置く（前が徒歩なら，その前の乗車）
        const pk = prev && prev.type === 'trip' ? k - 1 : prev && prev.type === 'walk' && L[k - 2] && L[k - 2].type === 'trip' ? k - 2 : -1;
        if (pk >= 0) start.subs.push({ type: 'alt', leg: pk });
        start.line = l.kind === 'train' ? 'train' : 'bus';
        if (l.stops && l.stops.length > 2) start.mid = l;
      } else {
        start.subs.push({ type: 'walk', leg: l });
        start.line = 'walk';
      }
      const end = node(l.to, l.arr, 'trip.arr');
      end.kinds = endKinds(l.to).length ? endKinds(l.to) : l.type === 'trip' ? [l.kind] : [];
      nodes.push(end);
    });
    // 徒歩で着いて待つ停留所は，そこから乗る区間の種類．徒歩で始まる・終わる停留所は，その停留所に止まる路線の種類
    nodes.forEach((n, i) => {
      if (!n.kinds.length && nodes[i + 1] && nodes[i + 1].name === n.name) n.kinds = nodes[i + 1].kinds.slice();
      if (!n.kinds.length && n.name !== '出発地' && n.name !== '目的地' && stopKinds) n.kinds = [...(stopKinds.get(n.name) || [])];
    });
    return nodes;
  }

  // 停留所の移設などの案内（data/stop_notices.json）のうち，乗り降りする停留所・路線・日付に当たるもの．途中を通るだけの停留所には出さない
  function stopNotices(notices, legs, stop, date) {
    const ids = legs.filter(l => l.type === 'trip' && (l.from === stop || l.to === stop)).map(l => l.routeId);
    return (notices || []).filter(n => n.stop === stop && n.from <= date && date <= n.until && n.routes.some(r => ids.includes(r)));
  }

  // 時刻の並びの今の位置の印の上下の位置（route-detail.js．2026-12-09 のユーザーの指示）．
  // pts は画面の上から順の [時刻（分）, 位置]（停留所の点の着・発と，開いた途中の停留所）．間は時刻に比例して置き，同じ位置の着と発の間（待ち）は点に止まる．
  // 今日の経路でない（now が null）・最初の時刻より前・最後の時刻より後は null（印を出さない）
  function progressY(pts, now) {
    if (now === null || now === undefined || pts.length < 2 || now < pts[0][0] || now > pts[pts.length - 1][0]) return null;
    for (let i = 1; i < pts.length; i++) {
      const [t0, y0] = pts[i - 1], [t1, y1] = pts[i];
      if (now <= t1) return t1 > t0 ? y0 + (y1 - y0) * (now - t0) / (t1 - t0) : y1;
    }
    return null;
  }

  // ---- 表示の部品（ブラウザだけで使う）----
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const lang = () => (typeof currentLang !== 'undefined' ? currentLang : 'ja');
  const dur = m => (m >= 60 ? Math.floor(m / 60) + (lang() === 'ja' ? '時間' : 'h ') : '') + (m % 60) + t('route.min');
  // 端の地点の名前（出発地・目的地は表示名 endLabel があればそれ）．停留所名は言語に合わせる
  const placeName = (n, endLabel) => (n === '出発地' ? (endLabel && endLabel.from) || (lang() === 'ja' ? '出発地' : 'Origin')
    : n === '目的地' ? (endLabel && endLabel.to) || (lang() === 'ja' ? '目的地' : 'Destination') : tStop(n));
  const pad = n => String(n).padStart(2, '0');
  // 2026-12-08 → 2026/12/08(火)
  function dateLabel(ymd) {
    const [y, m, d] = ymd.split('-').map(Number), dt = new Date(y, m - 1, d);
    return y + '/' + pad(m) + '/' + pad(d) + '(' + t('header.dow.' + dt.getDay()) + ')';
  }
  // 区間の路線名．電車は行き先（その便の終点）を添えて「北陸鉄道 石川線（鶴来行）」にする（駅の行先表示で電車を見分けるため．2026-12-08 のユーザーの指示）．
  // 終点が時刻表の端の駅で，その先へ直通しうる便（IR の大聖寺・金沢・倶利伽羅）は「方面」にする．バスは今までどおり系統名
  const baseName = s => s.replace(/\s*[（(][^（）()]*[→⇒][^（）()]*[）)]\s*$/, '').trim();
  function legRouteName(l, en) {
    const ja = l.routeName || l.routeId;
    const full = en ? ((typeof SEG_ROUTE_NAMES_EN !== 'undefined' && SEG_ROUTE_NAMES_EN[ja]) || ja) : ja;
    if (l.kind !== 'train' || !l.terminal) return full;
    if (en) return `${baseName(full)} (${l.terminalOpen ? 'toward' : 'for'} ${tStop(l.terminal).replace(/\s*Sta\.?$/, '')})`;
    return `${baseName(full)}（${l.terminal.replace(/駅$/, '')}${l.terminalOpen ? '方面' : '行'}）`;
  }
  // 経路の要約の行（所要・運賃・乗換）．一覧と詳細で同じ
  // prio（今のタブの並び）の基準の項目だけをオレンジ（trip-key）にする．早は所要時間，楽は乗換回数（直通を含む），安は運賃（2026-12-09 のユーザーの指示）．
  // 以前は乗換だけがオレンジだった（時刻表の検索タブの表示を引き継いだもので，理由の記録は無い）．待ち時間順・乗車時間順は要約に項目が無いため色を付けない
  function metaHtml(j, prio) {
    // 所要時間・乗換回数（無ければ直通）・運賃だけを出す．乗車・降車の徒歩（「徒歩5分・鶴来本町から乗車」など）は時刻の並びにあるため出さない（2026-12-08 のユーザーの指示）
    const item = (key, s) => `<span class="${key === prio ? 'trip-key' : 'trip-duration'}">${esc(s)}</span>`;
    // 並びは所要時間・運賃・乗換回数（タブの早・安・楽と同じ順．2026-12-09 のユーザーの指示で乗換回数と運賃を入れ替え）
    const meta = [item('time', dur(j.total))];
    if (j.fare !== null) meta.push(item('fare', j.fare + t('route.yen')));
    meta.push(item('transfers', j.transfers > 0 ? t('route.transfers', { n: j.transfers }) : t('route.direct')));
    return meta.join('');
  }

  // ---- 一覧から詳細ページへの経路の受け渡し（2026-12-08）----
  // 一覧で押した経路・探索の条件・停留所の種類を sessionStorage（同じタブの中だけ）に 1 件だけ置き，
  // 詳細ページは URL の引数が同じで 30 分以内なら，時刻表の読み込みと探索を待たずにそれを表示する．
  // 無い・合わないとき（共有された URL・再読み込み後に後の便を選んだ URL など）は今までどおり探し直す．
  // 現在地（from=here）の経路は座標を残さないため渡さない
  const HANDOFF_KEY = 'routeDetailHandoff', HANDOFF_MS = 30 * 60 * 1000;
  function handoffPut(store, params, journey, q, kinds, now) {
    const names = new Set();
    for (const l of journey.legs) { names.add(l.from); names.add(l.to); (l.stops || []).forEach(x => names.add(x.name)); }
    const k = [...names].filter(n => kinds.has(n)).map(n => [n, [...kinds.get(n)]]);
    const { ref, edgeIdx, nextIdx, bestIdx, ...rest } = q;   // 一覧の表示だけに使う項目は渡さない
    try { store.setItem(HANDOFF_KEY, JSON.stringify({ params, at: now, journey, q: rest, kinds: k })); return true; } catch (e) { return false; }
  }
  function handoffTake(store, params, now) {
    let v = null;
    try { v = JSON.parse(store.getItem(HANDOFF_KEY) || 'null'); } catch (e) { return null; }
    if (!v || v.params !== params || !(now - v.at >= 0 && now - v.at <= HANDOFF_MS) || !v.journey || !v.q) return null;
    return { journey: v.journey, q: v.q, kinds: new Map((v.kinds || []).map(([n, a]) => [n, new Set(a)])) };
  }

  // aria-modal のポップアップの中に Tab の移動を閉じ込める（端の要素から先へ進むと反対の端へ戻す．一覧と詳細のポップアップで共通．2026-12-09）
  function trapTab(e, box) {
    const f = [...box.querySelectorAll('button, [href], input, select, [tabindex]:not([tabindex="-1"])')].filter(x => !x.disabled && x.getClientRects().length);
    if (!f.length) return;
    const first = f[0], last = f[f.length - 1], a = document.activeElement;
    if (!box.contains(a) || (e.shiftKey ? a === first : a === last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
  }
  const api = { trapTab, DEFAULTS, NEAR_MIN, FAR_MAX_MIN, WALK_MAX_METERS, PAGE_SIZE, toParams, fromParams, makeQuery, plan, sigOf, findJourney, paginate, timelineNodes, stopNotices,
    esc, dur, placeName, dateLabel, metaHtml, progressY, legRouteName, handoffPut, handoffTake, listParams };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RouteCommon = api;
})(typeof window !== 'undefined' ? window : this);
