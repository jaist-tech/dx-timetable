// ===== 停留所の一覧（出発・到着の入力欄を押すと開く）=====
// 標準の datalist は，マウスを重ねたときだけ三角の印が出て，スマホでは開き方が機種で違うため，自前の一覧にする．
// 欄を押すと全部の停留所を出し，文字を打つと絞り込む（前方一致を先，部分一致を後．ひらがなとカタカナ，全角と半角，英語名も同じに扱う）．
// 絞り込みの関数 filter は画面に依存しないため，tests/stop-suggest.test.js で試験する．
// ブラウザは window.StopSuggest，Node は require で使う．
(function (root) {
  'use strict';

  // 比べる前にそろえる: 全角英数を半角に，大文字を小文字に，ひらがなをカタカナにし，空白を除く
  function norm(s) {
    return String(s || '').normalize('NFKC').toLowerCase()
      .replace(/[ぁ-ゖ]/g, c => String.fromCharCode(c.charCodeAt(0) + 0x60))
      .replace(/\s+/g, '');
  }

  // items: [{ value, label?, en?, top?, icon? }]（icon は名前の前に置く記号の HTML．呼び出し側が作った固定の SVG だけを渡す）．q が空なら全部をそのままの順で返す
  // 絞り込んだ結果は，top の付いた項目（JAIST MAP の地点）を先にし，その中と残りの中をそれぞれ前方一致・部分一致の順にする
  function filter(items, q) {
    const k = norm(q);
    if (!k) return items.slice();
    const pre = [], mid = [];
    for (const it of items) {
      const keys = [it.value, it.label, it.en].filter(Boolean).map(norm);
      if (keys.some(x => x.startsWith(k))) pre.push(it);
      else if (keys.some(x => x.includes(k))) mid.push(it);
    }
    const all = pre.concat(mid);
    return all.filter(it => it.top).concat(all.filter(it => !it.top));
  }

  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // input: 入力欄．getItems: 今の候補の配列を返す関数．onPick(value): 選んだ後に呼ぶ
  // 一覧は入力欄の親（position:relative）の中に置く
  function attach(input, getItems, onPick) {
    const box = document.createElement('div');
    box.className = 'stop-suggest';
    box.id = input.id + '-suggest';
    box.setAttribute('role', 'listbox');
    box.hidden = true;
    input.parentNode.appendChild(box);
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-controls', box.id);
    input.setAttribute('aria-expanded', 'false');
    input.setAttribute('autocomplete', 'off');

    let typed = false, active = -1, shown = [];
    function render() {
      // 押した直後は今の値で絞らず全部を出す（行き先を変えるときに一覧から選べるように）
      shown = filter(getItems(), typed ? input.value : '');
      active = -1;
      box.innerHTML = shown.length
        ? shown.map((it, i) => '<div class="stop-suggest-item" role="option" id="' + box.id + '-' + i + '" data-i="' + i + '">'
          + (it.icon || '') + esc(it.label || it.value) + (it.sub ? '<small>' + esc(it.sub) + '</small>' : '') + '</div>').join('')
        : '';
      box.hidden = !shown.length;
      input.setAttribute('aria-expanded', box.hidden ? 'false' : 'true');
      // 今の値と同じ停留所に印を付け，そこまで送る
      const cur = shown.findIndex(it => it.value === input.value.trim());
      if (!typed && cur >= 0) {
        const el = box.children[cur]; el.classList.add('current');
        box.scrollTop = Math.max(0, el.offsetTop - box.clientHeight / 2 + el.offsetHeight / 2);
      } else box.scrollTop = 0;
    }
    function open() { typed = false; render(); }
    function close() { box.hidden = true; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
    function pick(i) {
      const it = shown[i]; if (!it) return;
      input.value = it.value; close();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (onPick) onPick(it.value);
    }
    function move(d) {
      if (box.hidden || !shown.length) return;
      if (active >= 0) box.children[active].classList.remove('active');
      active = (active + d + shown.length) % shown.length;
      const el = box.children[active]; el.classList.add('active');
      input.setAttribute('aria-activedescendant', el.id);
      el.scrollIntoView({ block: 'nearest' });
    }

    input.addEventListener('focus', open);
    input.addEventListener('click', () => { if (box.hidden) open(); });   // 開いたまま欄を押しても閉じない
    input.addEventListener('input', e => { if (e.isTrusted) { typed = true; render(); } });
    input.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (box.hidden) open(); else move(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
      else if (e.key === 'Enter' && !box.hidden && active >= 0) { e.preventDefault(); pick(active); }
      else if (e.key === 'Escape' && !box.hidden) { e.stopPropagation(); close(); }
    });
    // 一覧を押した瞬間に入力欄の focus が外れて閉じないよう，pointerdown の既定の動作を止める（スクロールは止めない）
    box.addEventListener('mousedown', e => e.preventDefault());
    // 一覧は入力欄の label の中にあるため，押すと label が入力欄を押した扱いにして一覧を開き直す．その既定の動作を止める
    box.addEventListener('click', e => { e.preventDefault(); const it = e.target.closest('.stop-suggest-item'); if (it) pick(+it.dataset.i); });
    document.addEventListener('pointerdown', e => { if (!box.hidden && e.target !== input && !box.contains(e.target)) close(); });
    input.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== input && !box.matches(':active')) close(); }, 150));
    return { open, close, render };
  }

  const api = { norm, filter, attach };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.StopSuggest = api;
})(typeof window !== 'undefined' ? window : this);
