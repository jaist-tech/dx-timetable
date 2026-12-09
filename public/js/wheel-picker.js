// ===== 回して選ぶ縦の一覧（ドラムロール）=====
// 標準の select は Android では一覧の窓になるため，日付・時・分を iPhone と同じく指で回して選べるようにする．
// 縦にスクロールする一覧を 1 項目ずつ吸着させ（CSS の scroll-snap），中央の項目を選んだ値とする．
// キーボードは上下の矢印で 1 つずつ動かし，項目を押すとその項目へ回る．
(function (root) {
  'use strict';

  const ITEM = 40;   // 1 項目の高さ（px）．route.css の .wheel-item と同じ
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // el: 一覧を入れる要素．label: 読み上げ用の名前
  function create(el, label) {
    let count = 0, timer = null;
    el.classList.add('wheel');
    el.tabIndex = 0;
    el.setAttribute('role', 'listbox');
    el.setAttribute('aria-label', label);
    const list = document.createElement('div');
    list.className = 'wheel-list';
    el.appendChild(list);

    const clamp = i => Math.max(0, Math.min(count - 1, i));
    const get = () => clamp(Math.round(el.scrollTop / ITEM));   // 回している途中でも，今の中央の項目
    function mark() {
      const k = get();
      [...list.children].forEach((c, i) => { c.classList.toggle('on', i === k); c.setAttribute('aria-selected', i === k ? 'true' : 'false'); });
    }
    function set(i, smooth) {
      el.scrollTo({ top: clamp(i) * ITEM, behavior: smooth ? 'smooth' : 'auto' });
      mark();
    }
    function setItems(labels) {
      count = labels.length;
      list.innerHTML = labels.map((l, i) => `<div class="wheel-item" role="option" data-i="${i}">${esc(l)}</div>`).join('');
      mark();
    }
    el.addEventListener('scroll', () => { clearTimeout(timer); timer = setTimeout(mark, 60); });
    el.addEventListener('keydown', e => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      set(get() + (e.key === 'ArrowDown' ? 1 : -1), true);
    });
    list.addEventListener('click', e => { const it = e.target.closest('.wheel-item'); if (it) set(+it.dataset.i, true); });
    return {
      setItems, set, get,
      setLabel(l) { el.setAttribute('aria-label', l); },   // 言語の切り替え（route.js の refreshUI）
      setDisabled(off) { el.classList.toggle('disabled', off); el.setAttribute('aria-disabled', off ? 'true' : 'false'); el.tabIndex = off ? -1 : 0; },
    };
  }

  root.Wheel = { create, ITEM };
})(window);
