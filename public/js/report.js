// 連絡のフォーム（Google フォーム「JAISTのりかえ ご連絡フォーム」）への URL を作る．
// フォームは tools/report-form/create_form.gs で作った（2026-12-12 に時刻表の誤りの報告から，目的を選ぶ連絡のフォームにした）．REPORT_FORM_ENTRY は tools/report-form/sync_form.py --write が公開中のフォームから書く．
var REPORT_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSfEH0zKMwIKdEXWUmfsYThBZuKBN9gPLoV0zDon8sVKL78L-A/viewform';
var REPORT_FORM_ENTRY = { route: 'entry.77689200', date: 'entry.1276988168', data: 'entry.22426830' };

// 今日の日付（YYYY-MM-DD）．デバッグ用の日時の指定があればそれを使う
function reportToday() {
  var n = (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
}

// fields: { purpose, url, route, date, data }（どれも省略可）．値のある項目，かつ REPORT_FORM_ENTRY に番号のある項目だけを事前入力する
// purpose はフォームの目的の選択肢（create_form.gs の PURPOSES）と同じ文字にする
function reportFormUrl(fields) {
  var query = ['usp=pp_url'];
  Object.keys(REPORT_FORM_ENTRY).forEach(function(k) {
    if (fields && fields[k]) query.push(REPORT_FORM_ENTRY[k] + '=' + encodeURIComponent(fields[k]));
  });
  return REPORT_FORM_URL + '?' + query.join('&');
}

// 経路検索の画面の「この画面について連絡する」（#rt-report）．押した時点の URL（出発地・到着地・日時・条件を含む）と日付を入れる．
// 現在地は URL に座標でなく here と入るため，位置はフォームに送られない
function bindReportLink(a) {
  if (!a) return;
  var set = function() {
    var d = new URLSearchParams(location.search).get('date') || '';
    a.href = reportFormUrl({ url: location.href, date: /^\d{4}-\d\d-\d\d$/.test(d) ? d : reportToday() });
  };
  set();
  a.addEventListener('pointerdown', set);
  a.addEventListener('focus', set);
  a.addEventListener('click', set);
}
bindReportLink(document.getElementById('rt-report'));
