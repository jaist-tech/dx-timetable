// 連絡のフォーム（Google フォーム「JAISTのりかえ ご連絡フォーム」）への URL を作る．
// フォームは tools/report-form/create_form.gs で作った（2026-12-12 に時刻表の誤りの報告から，目的を選ぶ連絡のフォームにした）．REPORT_FORM_ENTRY は tools/report-form/sync_form.py --write が公開中のフォームから書く．
// URL を変えないため，フォームは作り直さずに create_form.gs の updateContactForm で更新する（2026-12-12）
var REPORT_FORM_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSfEH0zKMwIKdEXWUmfsYThBZuKBN9gPLoV0zDon8sVKL78L-A/viewform';
var REPORT_FORM_ENTRY = { purpose: 'entry.298711717', url: 'entry.1515415373' };

// fields: { purpose, url }（どれも省略可）．値のある項目，かつ REPORT_FORM_ENTRY に番号のある項目だけを事前入力する
// purpose はフォームの目的の選択肢（create_form.gs の PURPOSES）と同じ文字にする
function reportFormUrl(fields) {
  var query = ['usp=pp_url'];
  Object.keys(REPORT_FORM_ENTRY).forEach(function(k) {
    if (fields && fields[k]) query.push(REPORT_FORM_ENTRY[k] + '=' + encodeURIComponent(fields[k]));
  });
  return REPORT_FORM_URL + '?' + query.join('&');
}
