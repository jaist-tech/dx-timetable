// このサービスについてのページ（about.html）と，そこから開く各ページ（about-*.html）に共通の処理．
// 見出しの時計・設定の一覧・訳の反映を行う．ページごとの描き直し（変更履歴など）は renderPage を定義すると言語の切り替えで呼ばれる．
function updateClock() {
  var n = (typeof _getDebugDatetimeNow === 'function' && _getDebugDatetimeNow()) || new Date();
  var h = String(n.getHours()).padStart(2, '0');
  var m = String(n.getMinutes()).padStart(2, '0');
  document.getElementById('header-time').textContent = h + ':' + m;
}
// i18n.js の refreshUI（トップ用）を置き換える．setLang が訳の反映の後に呼ぶ
function refreshUI() {
  applyStaticTranslations();
  if (typeof renderPage === 'function') renderPage();
}
initSettingsDropdown();
applyStaticTranslations();
updateClock();
setInterval(updateClock, 10000);
