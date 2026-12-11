// 変更履歴（data/changelog.json）を日付ごとにまとめて表示する．
// 項目の種類は app（アプリの機能）と timetable（時刻表の追加）．文は人が書いたもので，git の記録からは作らない（2026-12-12 のユーザーの指示）．
// 項目の追加の規則と検査は tools/check_changelog.py．
var CHANGELOG = null, CHANGELOG_ERR = false;

function clEsc(s) {
  return String(s).replace(/[&<>"]/g, function(c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; });
}

function renderPage() {
  var box = document.getElementById('changelog');
  if (!box) return;
  if (CHANGELOG_ERR) { box.textContent = t('about.changelog.loadErr'); return; }
  if (!CHANGELOG) return;
  var lang = currentLang === 'en' ? 'en' : 'ja';
  var days = [];
  CHANGELOG.forEach(function(e) {
    var last = days[days.length - 1];
    if (!last || last.date !== e.date) days.push(last = { date: e.date, items: [] });
    last.items.push(e);
  });
  box.innerHTML = days.map(function(d) {
    return '<section class="cl-day"><h3 class="cl-date">' + clEsc(d.date.replace(/-/g, '/')) + '</h3><ul class="cl-list">'
      + d.items.map(function(e) {
        return '<li><span class="cl-kind cl-kind-' + clEsc(e.kind) + '">' + clEsc(t('about.changelog.' + e.kind)) + '</span><span>' + clEsc(e[lang] || e.ja) + '</span></li>';
      }).join('') + '</ul></section>';
  }).join('');
}

fetch('data/changelog.json')
  .then(function(r) { if (!r.ok) throw new Error(r.status); return r.json(); })
  .then(function(d) { CHANGELOG = d.entries; renderPage(); })
  .catch(function() { CHANGELOG_ERR = true; renderPage(); });
