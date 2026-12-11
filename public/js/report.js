// 連絡のフォーム（Google フォーム「JAISTのりかえ ご連絡フォーム」）への URL を作る．
// フォームは tools/report-form/create_form.gs で作った（2026-12-12 に時刻表の誤りの報告から，目的を選ぶ連絡のフォームにした）．REPORT_FORM_ENTRY は tools/report-form/sync_form.py --write が公開中のフォームから書く．
// 2026-12-12 に createContactForm で作り直した連絡のフォーム（以前の時刻表の誤りの報告フォームは回答の受付を終えている）
var REPORT_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSfuzIkwCzyrTlSQWqLiTwSLKKPLTjQzMsIwdmeldG2rx2SEzQ/viewform';
var REPORT_FORM_ENTRY = { purpose: 'entry.1783810940', url: 'entry.1167737361', route: 'entry.61963624', date: 'entry.117954982', data: 'entry.1415973680' };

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
