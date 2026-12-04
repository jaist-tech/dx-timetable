// 時刻表の誤りの報告（Google フォーム）への URL を作る．
// フォームは tools/report-form/create_form.gs で作った．REPORT_FORM_ENTRY は tools/report-form/sync_form.py --write が公開中のフォームから書く．
var REPORT_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSdMHRSRYBMQm2kjWJQkb76_KOB_AmFNJowx6jF1MMQ1C09rAw/viewform';
var REPORT_FORM_ENTRY = { route: 'entry.1202590496', date: 'entry.1515036001', data: 'entry.258480246' };

// 今日の日付（YYYY-MM-DD）．デバッグ用の日時の指定があればそれを使う
function reportToday() {
  var n = (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  return n.getFullYear() + '-' + String(n.getMonth() + 1).padStart(2, '0') + '-' + String(n.getDate()).padStart(2, '0');
}

// fields: { route, date, data }（どれも省略可）．値のある項目だけを事前入力する
function reportFormUrl(fields) {
  var query = ['usp=pp_url'];
  Object.keys(REPORT_FORM_ENTRY).forEach(function(k) {
    if (fields && fields[k]) query.push(REPORT_FORM_ENTRY[k] + '=' + encodeURIComponent(fields[k]));
  });
  return REPORT_FORM_URL + '?' + query.join('&');
}
