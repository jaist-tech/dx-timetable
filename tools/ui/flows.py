# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright", "pillow"]
# ///
"""経路検索のページの操作の検査（2026-12-08．速くした変更で表示や動作が変わらないことを確かめる）．

1. 一覧から渡した経路で出した詳細ページと，受け渡しを消して探し直した詳細ページの HTML が同じ（5 つの検索 × 3 行）．
2. 「現在地」で探した後に言語を切り替えても，一覧が消えない（入力欄の印は新しい言語の表示名になる）．
3. 一覧のページで，最初の一覧が出た後に残りの日の組み立てが 1 つの長い処理（200 ms 以上）にならない．
4. 一覧の条件（表示順）を変えると URL に残り，詳細ページの戻り先に始発・終電と詳細設定が入る．
5. 運賃の表が無いとき，テーマを切り替えても運賃のタブの「準備中」が残る．
6. 読み込み中に言語を切り替えると，状態の文が新しい言語になる．
7. 開いたまま 0 時を過ぎると，日付の選択肢の今日と見出しの日付が新しい日になり，選んでいた日はそのまま．
8. 入れ替えのボタンで，直近の選択の記憶も入れ替わる．
9. 位置情報を待つ間に出発欄を書き換えると，その入力を「現在地」で上書きしない．URL の from=here&auto=0 では探さない．
10. 一覧の行と詳細の見出しの添え書きは所要時間・運賃・乗換回数だけ（乗車・降車の徒歩を書かない）．「その他の順」の見出しは開いた一覧に出さない．
11. 乗換の後に乗る便の出る時刻は主色のボタンで，押すと画面の下端から便の一覧が開き（Escape で閉じて時刻のボタンへ戻る），ずらす時間の欄は無く，その日の最後の便まで出発の時刻順に並べる．
    1 時間以上後の便を選ぶと履歴を 1 つ進めてその経路を出し，戻る・進むで行き来でき，選んだ経路は再読み込みしても同じで，「検索の結果へ戻る」で一覧へ戻る．
12. 見出しのカードの地図のボタンでポップアップの地図を開くと，出発地・目的地のピン（文字 S・G）と，今日の経路では今の位置（推定）の記号と，地図の右下に重ねた今の位置のボタンを出し，再生のバーは無い．
13. 時刻の並びは同じ停留所の点を 2 つ続けず（電車とバスの乗換は駅とバス停の記号の違う 2 点），同じ停留所で待つ点は着いた時刻と出る時刻を上下に並べ（路線名の行には時刻を置かない），徒歩で着いて待つ点は出る時刻だけを出す．
14. 途中の停留所のボタンは時刻の列の中央に ▲・数・▼ を縦に並べ（開いている間は三角を逆向き），閉じているときの上下の時刻の真ん中に置き（字形との間は画素で 6 px 以上，上下の差 2 px 以内），開いても動かず，時刻とは重ならず，数と上下の三角の間隔がそろう．途中の停留所の名前は停留所の名前と同じ本文の色で，路線名の灰色と違う．
    詳細ページの今の位置の印は出発前は出さず，乗っている間は前後の点の間を時計に合わせて下へ動き，到着後は消える．
    地図の今の位置の記号は移動中だけ影と明るさが強弱し（miMoving），出発前・乗換の待ち・到着後は動かない．
15. 停留所名だけの検索では歩行者の経路網（walkgraph.json）を読まず，座標の地点の検索では 1 回だけ読む．
    地図の徒歩の線は道路に沿った折れ線（3 点以上）になる．

使い方: uv run tools/ui/flows.py --exe <chrome-headless-shell のパス> [public のパス]
"""
import argparse
import asyncio
import datetime
import os
import re
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import align  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402

CASES = [('JAIST', '金沢駅', ''), ('JAIST', '小松空港', '&prio=fare'), ('金沢駅', '鶴来駅', '&prio=transfers'),
         ('36.4537,136.6230', '金沢駅', '&fromName=' + urllib.parse.quote('若竹')), ('JAIST', '能美根上駅', '')]


# 時刻に依存する検査は平日の昼に固定する（夜に走らせると一覧の行が減る．2026-12-09 水曜は祝日でない）
JST = datetime.timezone(datetime.timedelta(hours=9))
WEEKDAY_NOON = datetime.datetime(2026, 12, 9, 10, 0, 0, tzinfo=JST)


TIMES = {}   # 検査ごとの所要時間（秒）．--times で出す
WEBFONT = False   # --webfont で Google Fonts を読み込む．既定は読み込まない（下の new_ctx）


async def new_ctx(br, pw, **kw):
    """Pixel 7 の文脈．外部の JAIST MAP の pins.json は固定の見本に差し替える（align.py と同じ）．
    字体（Google Fonts）は既定で読み込まない．読み込みの遅れで，途中の停留所のボタンの最初の置き方が 2 px ずれたまま残り
    （字体の読み込み前の寸法で置き，高さが変わらないため置き直されない），検査が負荷で不安定になるため（2026-12-09）"""
    c = await br.new_context(**pw.devices['Pixel 7'], locale='ja-JP', timezone_id='Asia/Tokyo', **kw)
    if not WEBFONT:
        await c.route(lambda u: 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u, lambda r: r.abort())
    await c.route('**/jaist-map/pins.json', lambda r: r.fulfill(path=align.PINS_FIXTURE, content_type='application/json',
                                                                headers={'Access-Control-Allow-Origin': '*'}))
    return c


async def settled(p):
    """字体の読み込みと，その後の描き直し（途中の停留所の位置の置き直し）が済むまで待つ"""
    await p.evaluate("document.fonts.ready.then(() => new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok))))")


async def detail_html(p):
    await p.wait_for_selector('.rd-node', timeout=20000)
    await settled(p)
    # 今の位置の印は時計で動き，2 回の読み込みの間に位置が変わるため，位置を除いて比べる（2026-12-09．移動中の経路で 0.1 px 違った）
    return await p.evaluate("(() => { const b = document.getElementById('rd-body').cloneNode(true); b.querySelectorAll('.rd-now').forEach(e => e.removeAttribute('style')); return b.innerHTML; })()")


def make_handoff(case, idx, ci):
    """検索 case の一覧の idx 行目を開いて，受け渡しの詳細と探し直した詳細を比べる検査（行ごとに別の検査として並行に走らせる）"""
    a, b, extra = case

    async def check_handoff(br, pw, base):
        c = await new_ctx(br, pw)
        p = await c.new_page()
        await p.clock.install(time=WEEKDAY_NOON)
        bad = []
        await p.goto(base + f'route.html?from={urllib.parse.quote(a)}&to={urllib.parse.quote(b)}{extra}')
        await p.wait_for_selector('.rt-j', timeout=20000)
        rows = await p.locator('.rt-j').count()
        if rows <= idx:   # 固定した時刻では 5 行以上ある．少ないと照合できない（0 件でも合格しないように NG にする）
            await c.close()
            return 0, [f'{a}→{b}{extra}: 一覧の行が {rows} 件で，{idx + 1} 行目を照合できない']
        await p.locator('.rt-j').nth(idx).locator('a').click()
        h1 = await detail_html(p)
        if not await p.evaluate("!!sessionStorage.getItem('routeDetailHandoff')"):
            bad.append(f'{a}→{b} {idx}: 受け渡しが無い')
        await p.evaluate('sessionStorage.clear()')
        await p.reload()
        h2 = await detail_html(p)
        if h1 != h2:
            bad.append(f'{a}→{b}{extra} の {idx} 行目: 受け渡しと探し直しで詳細の表示が違う')
        await c.close()
        return 1, bad
    check_handoff.__name__ = f'check_handoff_{ci}_{idx}'
    return check_handoff


async def check_here_lang(br, pw, base):
    c = await new_ctx(br, pw, geolocation={'latitude': 36.4446, 'longitude': 136.5925}, permissions=['geolocation'])
    p = await c.new_page()
    await p.clock.install(time=WEEKDAY_NOON)
    await p.goto(base + 'route.html?to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_function('() => window.JaistRoute')
    await p.click('#rt-here')
    await p.wait_for_selector('.rt-j', timeout=20000)
    # 最初の一覧の後に残りの日の組み立てで一覧を描き直すため，描き直しを待ってから数える（2026-12-09．直後に数えると 0 件になることがあった）
    await p.wait_for_timeout(800)
    await p.wait_for_selector('.rt-j', timeout=20000)
    n0 = await p.locator('.rt-j').count()
    await p.evaluate("setLang('en')")
    await p.wait_for_timeout(800)
    n1 = await p.locator('.rt-j').count()
    v1 = await p.input_value('#rt-from')
    await c.close()
    return [] if n0 and n1 == n0 and v1 == 'My location' else [f'現在地で探した後に言語を切り替えると一覧が {n0} → {n1} 件，入力欄は {v1}']


async def check_long_task(br, pw, base):
    c = await new_ctx(br, pw)
    await c.add_init_script("""window.__lt = []; new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push([e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true });
      new MutationObserver(() => { if (!window.__list && document.querySelector('.rt-j')) window.__list = performance.now(); }).observe(document, { childList: true, subtree: true });""")
    p = await c.new_page()
    # 長い処理の時刻は performance.now で測るため，時計は固定せず出発時刻だけ指定する（夜でも一覧が出るように）
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&depart=10:00')
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.wait_for_timeout(3000)
    after = await p.evaluate('window.__lt.filter(([s, d]) => s > window.__list && d >= 200).map(([s, d]) => Math.round(d))')
    await c.close()
    return [] if not after else [f'一覧が出た後に長い処理 {after} ms']


async def page(br, pw, clock=True, **kw):
    """clock=True なら時刻を平日の昼に固定する（自前の時刻を使う検査は clock=False）"""
    c = await new_ctx(br, pw, **kw)
    p = await c.new_page()
    if clock:
        await p.clock.install(time=WEEKDAY_NOON)
    return c, p


async def check_url_and_back(br, pw, base):
    bad = []
    c, p = await page(br, pw)
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.click('#rt-tabs .rt-tab[data-prio="transfers"]')
    await p.wait_for_timeout(500)
    if 'prio=transfers' not in p.url:
        bad.append('表示順を変えても URL に残らない: ' + p.url.split('?')[1])
    await p.goto(base + 'route-detail.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&date=2026-12-08&mode=last&maxtr=1&gain=0&j=x')
    await p.wait_for_selector('#rd-back[href*="route.html"]', state='attached', timeout=20000)
    href = await p.get_attribute('#rd-back', 'href')
    if not all(x in href for x in ('mode=last', 'maxtr=1', 'gain=0')):
        bad.append('詳細ページの戻り先に条件が抜ける: ' + href)
    await c.close()
    return bad


async def check_fare_theme(br, pw, base):
    c, p = await page(br, pw)
    await p.route('**/data/fares.json*', lambda r: r.fulfill(status=404, body=''))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    before = await p.text_content('#rt-tab-fare small')
    await p.click('#settings-dropdown-btn')
    await p.click('.settings-option[data-setting="theme"][data-value="dark"]')
    await p.wait_for_timeout(300)
    after = await p.text_content('#rt-tab-fare small')
    out = [] if before == after == '準備中' else [f'運賃の表が無いときのタブの文が テーマ切替の前 {before}，後 {after}']
    # 暗いテーマで，select の開いた一覧の文字と背景のコントラスト比が 4.5 以上か（背景が透明なら color-scheme の Canvas の色）
    low = await p.evaluate("""() => {
      const rgb = c => (c.match(/[\\d.]+/g) || []).map(Number);
      const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4; }).reduce((s, v, i) => s + v * [.2126, .7152, .0722][i], 0);
      const out = [document.documentElement.style.colorScheme || getComputedStyle(document.documentElement).colorScheme];
      for (const s of document.querySelectorAll('select')) for (const o of s.options) {
        if (o.hidden) continue;
        let bg = rgb(getComputedStyle(o).backgroundColor);
        if (bg.length > 3 && bg[3] === 0) bg = rgb(getComputedStyle(s).backgroundColor);
        if (bg.length > 3 && bg[3] === 0) { const d = document.createElement('div'); d.style.background = 'Canvas'; s.parentNode.appendChild(d); bg = rgb(getComputedStyle(d).backgroundColor); d.remove(); }
        const a = lum(rgb(getComputedStyle(o).color)), b = lum(bg), r = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
        if (r < 4.5) out.push(`${s.id || s.className}/${o.value}: ${r.toFixed(2)}`);
      }
      return out;
    }""")
    if low[0] != 'dark':
        out.append(f'暗いテーマの color-scheme: {low[0]}')
    out += [f'暗いテーマの select の一覧の文字のコントラスト比が 4.5 未満: {x}' for x in low[1:]]
    await c.close()
    return out


async def check_loading_lang(br, pw, base):
    c, p = await page(br, pw)

    async def slow(r):
        await asyncio.sleep(2)
        await r.continue_()
    await p.route('**/data/route/version.json*', slow)
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'), wait_until='domcontentloaded')
    await p.wait_for_function("() => typeof setLang === 'function' && document.getElementById('rt-status').textContent")
    await p.evaluate("setLang('en')")
    txt = await p.text_content('#rt-status')
    await c.close()
    return [] if txt == 'Loading timetables…' else [f'読み込み中に言語を切り替えた後の状態の文: {txt}']


async def check_midnight(br, pw, base):
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 8, 23, 59, 50, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    sel0 = await p.input_value('#rt-date')
    await p.clock.fast_forward('00:30')
    await p.wait_for_timeout(500)
    today = await p.evaluate("document.getElementById('rt-date').options[7].value")
    sel1 = await p.input_value('#rt-date')
    head = await p.text_content('#header-date')
    await c.close()
    ok = sel0 == sel1 == '2026-12-08' and today == '2026-12-09' and head.strip() == '12/9'
    return [] if ok else [f'0 時を過ぎた後: 選んだ日 {sel0}→{sel1}，今日の選択肢 {today}，見出し {head}']


async def check_suspended_day(br, pw, base):
    """全便運休の日（2027-01-01，シャトルは 0 便）のトップの便検索は，「出発済み」ではなく全便運休と示す．
    翌々日の特別ダイヤの日（2027-01-03）は便が並ぶ"""
    out = []
    for when, want_suspended in ((datetime.datetime(2027, 1, 1, 10, 0, tzinfo=JST), True),
                                 (datetime.datetime(2027, 1, 3, 10, 0, tzinfo=JST), False)):
        c, p = await page(br, pw, clock=False)
        await p.clock.install(time=when)
        await p.add_init_script("localStorage.setItem('tutorialDone', '1')")
        await p.goto(base + 'index.html')
        res = {}
        for rid in ('komatsu_outbound', 'jaist_komatsu_kanazawa'):
            await p.wait_for_function("document.querySelector('.route-select') && document.querySelector('.route-select').options.length > 0")
            await p.select_option('.route-select >> nth=0', rid)
            await p.wait_for_timeout(300)
            res[rid] = (await p.inner_text('#trip-list'), await p.inner_text('#countdown-time'))
        await c.close()
        for rid, (lst, hero) in res.items():
            if want_suspended and not ('全便運休' in lst and hero == '全便運休'):
                out.append(f'{when:%m/%d} {rid}: 全便運休と出ない（一覧 {lst[:40]!r}，上部 {hero!r}）')
            if 'すべて出発済み' in lst and want_suspended:
                out.append(f'{when:%m/%d} {rid}: 運休の日に「すべて出発済み」と出る')
            if not want_suspended and ('全便運休' in lst or not re.search(r'\d{1,2}:\d{2}', lst)):
                out.append(f'{when:%m/%d} {rid}: 特別ダイヤの日に便が並ばない（一覧 {lst[:40]!r}）')
    # 経路検索: 全便運休の日も JAIST を地点として扱い，「停留所が見つかりません」にしない
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 31, 12, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&date=2027-01-01&arrive=22:15')
    await p.wait_for_function("(() => { const s = document.getElementById('rt-status').textContent.trim(); "
                              "return document.querySelector('.rt-j, #rt-results .rt-note') || (s && !s.includes('読み込み')); })()", timeout=20000)
    status, results = await p.inner_text('#rt-status'), await p.inner_text('#rt-results')
    await c.close()
    if '見つかりません' in status:
        out.append(f'01/01 経路検索: {status!r}')
    if not ('結ぶ経路がありません' in results and re.search(r'この日は (JAISTシャトル・のみバス|のみバス・JAISTシャトル) が全便運休です', results)):
        out.append(f'01/01 経路検索: 運休の案内が出ない {results[:120]!r}')
    return out


async def check_stop_notice(br, pw, base):
    """停留所の移設の案内（data/stop_notices.json）は，期間の中の経路の詳細と時刻表に出て，期間の後には出ない"""
    out, want = [], '「地域共生交流館前」で乗り降り'
    for when, show in ((datetime.datetime(2027, 1, 5, 8, 0, tzinfo=JST), True), (datetime.datetime(2027, 3, 1, 8, 0, tzinfo=JST), False)):
        c, p = await page(br, pw, clock=False)
        await p.clock.install(time=when)
        await p.goto(base + 'route.html?from=' + urllib.parse.quote('先端大学') + '&to=' + urllib.parse.quote('地域共生交流館') + f'&date={when:%Y-%m-%d}')
        await p.wait_for_selector('.rt-j', timeout=20000)
        await p.click('.rt-j a >> nth=0') if await p.locator('.rt-j a').count() else await p.click('.rt-j >> nth=0')
        await p.wait_for_selector('.rd-tl', timeout=20000)
        await p.wait_for_timeout(500)
        got = (await p.inner_text('.rd-tl')).count(want)
        if got != (1 if show else 0):
            out.append(f'{when:%m/%d} 経路の詳細: 案内が {got} 件')
        if show:   # 案内が遅れて読めても，開いた途中の停留所の一覧を閉じずに足す
            async def late(route):
                await asyncio.sleep(1.5)
                await route.continue_()
            await p.route('**/stop_notices.json', late)
            await p.reload()
            await p.click('.rd-mid-btn >> nth=0')
            await p.wait_for_selector('.rd-sub-notice', timeout=20000)
            if await p.locator('.rd-mid:not([hidden])').count() != 1:
                out.append('案内を足したときに，開いた途中の停留所の一覧が閉じる')
            await p.unroute('**/stop_notices.json')
        await p.goto(base + 'timetable.html')
        await p.select_option('#jsonSelect', 'nomi_renkei_nichu')
        await p.wait_for_selector('.route-header', timeout=20000)
        await p.wait_for_timeout(300)
        got = (await p.inner_text('#content')).count(want)
        if got != (2 if show else 0):
            out.append(f'{when:%m/%d} 時刻表: 案内が {got} 件')
        await c.close()
    # 全便運休の表（元日．タブは適用日の当日だけに出る）には出さない
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2027, 1, 1, 8, 0, tzinfo=JST))
    await p.goto(base + 'timetable.html')
    await p.select_option('#jsonSelect', 'nomi_renkei_nichu')
    await p.wait_for_selector('.route-note', timeout=20000)
    tabs = await p.locator('.tabs button').all_inner_texts()
    if len(tabs) < 3:
        out.append(f'全便運休のタブが無い {tabs}')
    else:
        await p.click('.tabs button >> nth=2')
        await p.wait_for_timeout(500)
        if want in await p.inner_text('#content'):
            out.append('全便運休の表に案内が出る')
    await c.close()
    return out


async def check_swap(br, pw, base):
    c, p = await page(br, pw)
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.click('#rt-swap')
    mem = await p.evaluate("JSON.parse(localStorage.getItem('routeLastSelection'))")
    await c.close()
    return [] if mem['from'] == '金沢駅' and mem['to'] == 'JAIST' else [f"入れ替えた後の記憶: {mem['from']} → {mem['to']}"]


# 位置情報の応答を 1.5 秒遅らせる（待つ間の操作を確かめるため）
SLOW_GEO = """navigator.geolocation.getCurrentPosition = (ok) => setTimeout(() => ok({ coords: { latitude: 36.4446, longitude: 136.5925 } }), 1500);"""


async def check_here_wait(br, pw, base):
    bad = []
    c, p = await page(br, pw)
    await c.add_init_script(SLOW_GEO)
    await p.goto(base + 'route.html?to=' + urllib.parse.quote('金沢駅') + '&auto=0')
    await p.wait_for_function('() => window.JaistRoute')
    await p.click('#rt-here')
    await p.fill('#rt-from', '小松駅')
    await p.wait_for_timeout(2500)
    v = await p.input_value('#rt-from')
    if v != '小松駅':
        bad.append(f'位置を待つ間に書いた出発欄が {v} になる')
    await p.goto(base + 'route.html?from=here&to=' + urllib.parse.quote('金沢駅') + '&auto=0')
    await p.wait_for_function('() => window.JaistRoute')
    await p.wait_for_timeout(2500)
    n = await p.locator('.rt-j').count()
    if n:
        bad.append(f'from=here&auto=0 で {n} 件を探した')
    await c.close()
    return bad


async def check_meta(br, pw, base):
    c, p = await page(br, pw)
    await p.goto(base + 'route.html?from=' + urllib.parse.quote('辰口温泉') + '&to=' + urllib.parse.quote('小松駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    metas = [await x.inner_text() for x in await p.locator('.rt-j .trip-meta').all()]
    # 早のタブはどの行も所要時間だけがオレンジ（trip-key）で，乗換はオレンジにしない（2026-12-09 のユーザーの指示）
    keys = [await x.locator('.trip-key').all_inner_texts() for x in await p.locator('.rt-j .trip-meta').all()]
    orange_tr = await p.locator('.rt-j .trip-transfers').count()
    # 件数の文は一覧の最後（ページ送りの下）にあり，検索の窓の下の状態の欄には出さない
    last = await p.evaluate("() => { const r = document.getElementById('rt-results'); return [r.lastElementChild && r.lastElementChild.className, document.getElementById('rt-status').textContent]; }")
    # 「その他の順」の見出しは閉じた欄に出し，開いた一覧には出さない（2026-12-09 のユーザーの指示）
    more = await p.evaluate("() => { const s = document.getElementById('rt-prio-more'); return [s.value, s.selectedOptions[0].text, [...s.options].filter(o => !o.hidden).map(o => o.value)]; }")
    await c.close()
    out = []
    if more != ['', 'その他の順', ['wait', 'ride']]:
        out.append(f'その他の順の欄（値・閉じた欄の文字・開いた一覧の値）: {more}')
    bad = [m for m in metas if re.search('徒歩|乗車|降りて|Walk|board', m)]
    if bad:
        out.append(f'一覧の添え書きに徒歩の説明: {bad[0]}')
    if orange_tr or any(len(k) != 1 or not re.fullmatch(r'(\d+時間)?\d+分', k[0]) for k in keys):
        out.append(f'早のタブのオレンジの項目: {keys[:2]}，乗換のオレンジ {orange_tr}')
    if last[0] != 'rt-count' or '件' in last[1]:
        out.append(f'件数の文の位置: 一覧の最後の要素 {last[0]}，状態の欄 {last[1]!r}')
    return out


async def check_shift_and_map(br, pw, base):
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 8, 10, 12, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&depart=09:00')
    await p.wait_for_selector('.rt-j', timeout=20000)
    rows = p.locator('.rt-j')
    i = None
    for k in range(await rows.count()):
        if '乗換' in await rows.nth(k).inner_text():
            i = k
            break
    if i is None:
        await c.close()
        return ['乗換のある行が一覧に無い（検査の前提が崩れた）']
    await rows.nth(i).locator('a').click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    await p.wait_for_timeout(1200)
    if '徒歩' in await p.inner_text('.rd-head .trip-meta'):
        bad.append('詳細の見出しの添え書きに徒歩の説明')
    # 乗換の後に乗る便の出る時刻は青いボタンで，押すと下から便の一覧（シート）が開く（2026-12-09 のユーザーの指示．「便をずらす」のボタンは無い）
    b = p.locator('.rd-time-btn').first
    look = await b.evaluate("""e => { const k = document.createElement('i'); k.style.color = 'var(--primary)'; document.body.appendChild(k); const prim = getComputedStyle(k).color; k.remove();
      return [e.tagName, getComputedStyle(e).color, prim, /^\\d\\d:\\d\\d$/.test(e.textContent), document.querySelectorAll('.rt-alt-btn, .rd-sub-alt').length]; }""")
    if look[0] != 'BUTTON' or look[1] != look[2] or not look[3] or look[4]:
        bad.append(f'乗る便の時刻のボタン（要素・色・主色・時刻の形・便をずらすの旧ボタン）: {look}')
    # 一覧を初めて開く前の履歴の数．開くと履歴を 1 つ積み，閉じても前方の履歴として数に残り，便を選ぶとそれを選んだ経路の履歴に置き換える
    hist0 = await p.evaluate('history.length')
    await b.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    await p.wait_for_timeout(400)
    sb = await p.evaluate("() => [document.querySelector('.rt-sheet').getBoundingClientRect().bottom, innerHeight, document.activeElement.className]")
    if abs(sb[0] - sb[1]) > 1:
        bad.append(f'便の一覧が画面の下端に無い: 下端 {sb[0]}，画面の高さ {sb[1]}')
    await p.keyboard.press('Escape')   # Escape で閉じ，押した時刻のボタンへ戻る（開くときに積んだ履歴を戻して閉じるため，閉じるのを待つ）
    try:
        await p.wait_for_function("() => !document.querySelector('.rt-sheet')", timeout=3000)
    except Exception:
        pass
    if await p.locator('.rt-sheet').count() or not await p.evaluate("() => document.activeElement.classList.contains('rd-time-btn')"):
        bad.append('Escape で便の一覧が閉じない，または時刻のボタンへ戻らない')
    await b.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    # 便の一覧はずらす時間の −・＋ を持たず，その日の最後の便まで出発の時刻順に並べ，最速の印と今の便の印は 1 つずつ（2026-12-09 のユーザーの指示）
    alts = await p.locator('.rt-alts .rt-alt').evaluate_all("els => els.map(e => [e.querySelector('.rt-alt-times').textContent, !!e.querySelector('.rt-alt-tag'), e.getAttribute('aria-current') === 'true'])")
    mins = lambda s: int(s[:2]) * 60 + int(s[3:5])
    deps = [mins(a[0].split('→')[0]) for a in alts]
    cur = next((i for i, a in enumerate(alts) if a[2]), None)
    if (await p.locator('.rt-shift, .rt-shift-btn').count() or len(alts) < 5 or deps != sorted(deps) or sum(a[1] for a in alts) != 1
            or cur is None or sum(a[2] for a in alts) != 1 or deps[-1] - deps[0] < 6 * 60):
        bad.append(f'便の一覧: {len(alts)} 本，時刻順 {deps == sorted(deps)}，最速 {sum(a[1] for a in alts)}，今の便 {cur}，最初と最後 {alts[0][0] if alts else None}・{alts[-1][0] if alts else None}')
    # 今の便より 1 時間以上後の便を選ぶ（乗換で待つため，待ちの後に乗る時刻が出る）
    pick = next((i for i, d in enumerate(deps) if cur is not None and d >= deps[cur] + 60), None)
    if pick is None:
        bad.append('今の便より 1 時間以上後の便が一覧に無い（検査の前提が崩れた）')
        await c.close()
        return bad
    # 便を選ぶと履歴を 1 つ進めてその経路の詳細へ移り，ブラウザの戻る・進むで元の経路と選んだ経路を行き来する
    times0, url0 = await p.inner_text('.rd-times'), p.url
    await p.locator('.rt-alts .rt-alt').nth(pick).click()
    await p.wait_for_selector('.rd-node')
    want = await p.inner_text('.rd-times')
    if await p.locator('.rt-sheet').count() or p.url == url0 or await p.evaluate('history.length') != hist0 + 1 or want == times0:
        bad.append(f'便を選んだ後（一覧が閉じる・URL・履歴の数・時刻）: {await p.locator(".rt-sheet").count()}，{p.url == url0}，{await p.evaluate("history.length")} / {hist0}，{want} / {times0}')
    await p.go_back()
    await p.wait_for_selector('.rd-node')
    if await p.inner_text('.rd-times') != times0 or p.url != url0:
        bad.append('ブラウザの戻るで元の経路に戻らない: ' + await p.inner_text('.rd-times'))
    await p.go_forward()
    await p.wait_for_selector('.rd-node')
    if await p.inner_text('.rd-times') != want:
        bad.append('ブラウザの進むで選んだ経路に移らない: ' + await p.inner_text('.rd-times'))
    await p.evaluate('sessionStorage.clear()')
    await p.reload()
    await p.wait_for_selector('.rd-node', timeout=20000)
    if await p.inner_text('.rd-times') != want:
        bad.append('ずらして選んだ経路が再読み込みで変わる')
    await p.click('.rd-head .rt-mapbtn')
    await p.wait_for_selector('.jm-pop .leaflet-tile-pane', state='attached', timeout=30000)
    await p.wait_for_timeout(1500)
    pins = await p.locator('.jm-pop .jm-pin').count()
    live = await p.locator('.jm-pop .leaflet-bottom.leaflet-right .jm-live').count()
    bar = await p.locator('.jm-pop .jm-play, .jm-pop .jm-slider, .jm-pop .jm-livenote').count()
    if pins != 2 or live != 1 or bar:
        bad.append(f'地図: ピン {pins}，右下の今の位置のボタン {live}，再生のバーなど {bar}')
    # 出発地のピンは S，目的地のピンは G（2026-12-09 のユーザーの指示）
    labels = await p.locator('.jm-pop .jm-pin text').all_text_contents()
    if labels != ['S', 'G']:
        bad.append(f'地図のピンの文字: {labels}')
    # ピンは乗り物の記号・停留所の記号より上に重なる（2026-12-09 のユーザーの指示）
    zs = await p.evaluate("() => { const all = [...document.querySelectorAll('.jm-pop .leaflet-marker-icon')], z = e => +e.style.zIndex; return [Math.min(...all.filter(e => e.classList.contains('jm-pin')).map(z)), Math.max(...all.filter(e => !e.classList.contains('jm-pin')).map(z))]; }")
    if not zs[0] > zs[1]:
        bad.append(f'地図のピンの重なり: ピンの最小 {zs[0]}，ほかの記号の最大 {zs[1]}')
    await p.keyboard.press('Escape')   # 地図を閉じる（下の時刻の並びの画素の測定に重ならないように）
    # 同じ名前の点が続いてよいのは，電車とバスの乗換で駅とバス停の記号が違うときだけ（2026-12-09 のユーザーの指示）
    names = await p.locator('.rd-node .rd-node-head').evaluate_all("els => els.map(e => [e.querySelector('.rd-node-text').textContent, [...e.querySelectorAll('.si')].map(x => x.className).join(' ')])")
    if any(a == b for a, b in zip(names, names[1:])):
        bad.append('同じ停留所の点が 2 つ続く: ' + ' / '.join(n for n, _ in names))
    # 徒歩の文は路線名と同じ色で，徒歩の点線はオレンジ（2026-12-09 のユーザーの指示）．開いた経路に徒歩が無くても測れるよう，見えない見本の行で比べる
    cols = await p.evaluate("""() => {
      const box = document.querySelector('#rd-body'), mk = cls => { const d = document.createElement('div'); d.className = cls; d.style.visibility = 'hidden'; d.textContent = 'x'; box.appendChild(d); return d; };
      const ds = ['rd-node-sub rd-sub-route', 'rd-node-sub rd-sub-walk', 'rd-node-sub rd-sub-move', 'rd-seg rd-ln-walk'].map(mk);
      const out = ds.slice(0, 3).map(d => getComputedStyle(d).color).concat([getComputedStyle(ds[3], '::before').backgroundImage]);
      const st = mk('rd-mid-stop'), nm = mk('rd-node-name'); st.innerHTML = '<span class="rd-mid-name">x</span><span class="rd-mid-time">0</span>';
      out.push(getComputedStyle(st.firstChild).color, getComputedStyle(st.lastChild).color, getComputedStyle(nm).color); st.remove(); nm.remove();
      ds.forEach(d => d.remove()); return out; }""")
    if not (cols[0] == cols[1] == cols[2]) or 'rgb(230, 81, 0)' not in cols[3]:
        bad.append(f'徒歩の文の色 {cols[1]}・{cols[2]}（路線名 {cols[0]}），点線 {cols[3][:60]}')
    # 途中の停留所の名前は停留所の名前と同じ本文の色で，路線名・途中の時刻の灰色と違う（2026-12-09 のユーザーの指示）
    if cols[4] != cols[6] or cols[4] in (cols[0], cols[5]):
        bad.append(f'途中の停留所の名前の色 {cols[4]}（停留所 {cols[6]}，路線名 {cols[0]}，途中の時刻 {cols[5]}）')
    # 駅とバス停の間の線に添える文は「徒歩」だけ（2026-12-09 のユーザーの指示）
    moves = await p.locator('.rd-sub-move').all_inner_texts()
    if any(m.strip() != '徒歩' for m in moves):
        bad.append('駅とバス停の間の行: ' + ' / '.join(moves))
    subs = await p.locator('.rd-node-sub').all_inner_texts()
    if any(re.search(r'分待|待ち\s*\d|Wait \d|min wait', s) for s in subs):
        bad.append('待ちの分の行が残る: ' + ' / '.join(s for s in subs if '待' in s))
    walks = await p.locator('.rd-sub-walk').all_inner_texts()
    if any(not re.fullmatch(r'徒歩 \d+分（概算）', w.strip()) for w in walks):
        bad.append('徒歩の行が「徒歩 n分（概算）」でない: ' + ' / '.join(walks))
    bad += (await mid_buttons(p))['bad']   # 待った後に出る時刻の行がある詳細で，途中の停留所のボタンが時刻と重ならない
    # 1 時間ずらして選んだ経路は乗換で待つため，待ちの後に乗る時刻を出す
    # 徒歩で着いて待つ点は出る時刻を点の時刻に出す（2026-12-09）ため，待つ点のどれかが出る時刻を出していればよい
    shown = await p.locator('.rd-node[data-dep]').evaluate_all("els => els.map(e => { const m = +e.dataset.dep, s = String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); return [...e.querySelectorAll('.rd-node-time, .rd-dep-time')].some(x => x.textContent === s); })")
    if not shown or not all(shown):
        bad.append(f'ずらして待ちのある経路で，待ちの後に乗る時刻が無い: {shown}')
    # 出る時刻は路線名の行に置かない（2026-12-09 のユーザーの指示．同じ停留所で待つ点の並びは check_two_times で測る）
    if await p.locator('.rd-node-sub .rd-dep-time').count():
        bad.append('路線名の行に出る時刻が残る')
    # 時刻の並びの下の待ち・乗車・徒歩の合計と徒歩なしの比較は出さない（2026-12-09 のユーザーの指示）
    if await p.locator('.rt-sum, .rd-nowalk').count() or re.search(r'徒歩なしの最良|乗車 \d', await p.inner_text('#rd-body')):
        bad.append('詳細に待ち・乗車・徒歩の合計か徒歩なしの比較が残る')
    # 「検索の結果へ戻る」は，便を選んで進めた詳細（再読み込みの後も）からでも一覧へ戻る
    await p.click('#rd-back')
    await p.wait_for_selector('.rt-j', timeout=20000)
    if not p.url.split('?')[0].endswith('/route.html'):
        bad.append('便を選んだ後の「検索の結果へ戻る」が一覧へ戻らない: ' + p.url)
    await c.close()
    return bad


async def mid_buttons(p):
    await settled(p)   # 字体の読み込みが終わった直後は，置き直し（loadingdone）の前の 1 コマを測ることがあるため，2 コマ待つ（2026-12-09）
    # 途中の停留所のボタン: 時刻の列の中央に ▲・数・▼ を上から縦に並べ，閉じているときの上の時刻（点の時刻．待った後に出る時刻があればそれ）と
    # 下の時刻（次の点の時刻）の中心の真ん中に置き（開いている間も同じ位置），見えている時刻とは重ならない（2026-12-09 のユーザーの指示）
    got = await p.evaluate("""() => { const vis = e => e.getClientRects().length > 0, c = r => (r.top + r.bottom) / 2;
      const glyph = e => { const q = document.createRange(); q.selectNodeContents(e); const g = q.getBoundingClientRect(), r = e.getBoundingClientRect(); return [g.top, g.bottom, r.left, r.right]; };
      const boxes = [...document.querySelectorAll('.rd-node-time, .rd-dep-time, .rd-mid-time')].filter(vis).map(glyph), nodes = [...document.querySelectorAll('.rd-node')];
      return [...document.querySelectorAll('.rd-mid-btn')].map(b => {
        const col = b.closest('.rd-tl').querySelector('.rd-node-time').getBoundingClientRect(), k = [...b.children].map(e => e.getBoundingClientRect()), r = b.getBoundingClientRect();
        const node = b.closest('.rd-node'), ups = [...node.querySelectorAll('.rd-node-time, .rd-dep-time')], open = b.getAttribute('aria-expanded') === 'true';
        // 開いている間も閉じているときの位置に置く．閉じているときの次の点の時刻の位置は，開いた一覧の高さを引いて求める
        const lr = nodes[nodes.indexOf(node) + 1].querySelector('.rd-node-time').getBoundingClientRect(), lh = open ? document.getElementById(b.getAttribute('aria-controls')).getBoundingClientRect().height : 0;
        const low = { top: lr.top - lh, bottom: lr.bottom - lh, getBoundingClientRect() { return this; } };
        return { kids: [...b.children].map(e => e.tagName.toLowerCase() + (e.textContent || '')), cx: k.map(q => q.left + q.width / 2), top: k.map(q => q.top), col: col.left + col.width / 2,
          label: b.getAttribute('aria-label'), open, flip: [...b.querySelectorAll('svg')].map(e => getComputedStyle(e).transform !== 'none'), off: c(r) - (c(ups[ups.length - 1].getBoundingClientRect()) + c(low.getBoundingClientRect())) / 2,
          hit: boxes.filter(([t, bo, l, ri]) => t < r.bottom && bo > r.top && l < r.right && ri > r.left).length }; }); }""")
    bad = []
    for b in got:
        if not (len(b['kids']) == 3 and b['kids'][0] == b['kids'][2] == 'svg' and re.fullmatch(r'span\d+', b['kids'][1])
                and b['top'][0] < b['top'][1] < b['top'][2] and max(abs(x - b['col']) for x in b['cx']) < 1.0 and re.fullmatch(r'途中\d+(駅|停留所)', b['label'] or '')
                and not b['hit'] and b['flip'] == [b['open'], b['open']]):
            bad.append(f'途中の停留所のボタン: {b}')
    return {'n': len(got), 'bad': bad + await mid_gaps(p)}


async def mid_gaps(p):
    # ボタンと上下の時刻の字形（下線を含む）の間を画素で測る（2026-12-09 のユーザーの指示．近すぎた）．どちらも 6 px 以上あけ，
    # 閉じているときは上下の差を 2 px 以内にする（上下の時刻の真ん中．位置は数字の高さと下線から計算し，画素の字形とは縁のぼかしの分 1 px 程度違う）．開いているときの下は最初の途中の停留所の時刻
    import io
    from PIL import Image
    out = []
    for i in range(await p.locator('.rd-mid-btn').count()):
        b = p.locator('.rd-mid-btn').nth(i)
        await b.evaluate("e => e.scrollIntoView({ block: 'center' })")
        top, bot, left, right, dpr, open_ = await b.evaluate("b => { const r = b.getBoundingClientRect(), c = b.closest('.rd-tl').querySelector('.rd-node-time').getBoundingClientRect(); return [r.top, r.bottom, c.left, c.right, devicePixelRatio, b.getAttribute('aria-expanded') === 'true']; }")
        y0, y1 = max(0.0, top - 150), bot + 150   # 150 px より遠い時刻は十分に離れているとみなす
        vh = await p.evaluate('innerHeight')
        im = Image.open(io.BytesIO(await p.screenshot(clip={'x': left, 'y': y0, 'width': right - left, 'height': min(y1, vh) - y0}))).convert('L')
        w, h = im.size
        px = im.load()
        bg = max(px[x, y] for x in range(w) for y in range(h))
        dark = [max(bg - px[x, y] for x in range(w)) > 80 for y in range(h)]
        t, bt = int((top - y0) * dpr), int((bot - y0) * dpr + 0.999)
        above = [y for y in range(0, t) if dark[y]]
        below = [y for y in range(bt, h) if dark[y]]
        up = (t - above[-1] - 1) / dpr if above else 150.0
        down = (below[0] - bt) / dpr if below else 150.0
        if min(up, down) >= 150:   # 上下どちらの時刻も見つからなければ測れない．片方だけ見つかったときはその側で 6 px 以上を判定する
            continue
        if min(up, down) < 6 or (not open_ and max(up, down) < 150 and abs(up - down) > 2):
            out.append(f'途中の停留所のボタン {i}（{"開" if open_ else "閉"}）と時刻の字形の間: 上 {up:.1f} px，下 {down:.1f} px')
    return out


async def mid_ink(p):
    # 途中の停留所のボタンの ▲・数・▼ の上下の間隔（2026-12-09 のユーザーの指示）．ボタンを撮り，字形の行の帯を画素で求め，
    # 数と上の三角の間隔と，数と下の三角の間隔の差を 0.75 px 以内にする．撮る範囲は整数の位置に丸められるため，枠と三角の間隔は要素の位置で比べる
    import io
    from PIL import Image
    out = []
    for i in range(await p.locator('.rd-mid-btn').count()):
        b = p.locator('.rd-mid-btn').nth(i)
        frame = await b.evaluate("b => { const r = b.getBoundingClientRect(), s = [...b.querySelectorAll('svg')].map(e => e.getBoundingClientRect()); return [s[0].top - r.top, r.bottom - s[1].bottom, r.height]; }")
        im = Image.open(io.BytesIO(await b.screenshot())).convert('L')
        w, h = im.size
        px, dpr = im.load(), h / frame[2]
        bg = max(px[w // 2, y] for y in range(h))   # 中央の列の最も明るい画素を背景とする
        rows = [max(0, max(bg - px[x, y] for x in range(w // 4, 3 * w // 4))) for y in range(h)]
        th = max(rows) / 2
        bands, cur = [], None
        for y, d in enumerate(rows):
            if d > th and cur is None:
                cur = y
            elif d <= th and cur is not None:
                bands.append((cur, y)); cur = None
        if cur is not None:
            bands.append((cur, h))
        edge = 2.5 * dpr   # 開いている間は枠も主色のため，上下の端の枠の帯を除く
        bands = [x for x in bands if x[0] >= edge and x[1] <= h - edge]
        if len(bands) != 3:
            out.append(f'途中の停留所のボタンの字形の帯が 3 つでない: {bands}')
            continue
        up, down = (bands[1][0] - bands[0][1]) / dpr, (bands[2][0] - bands[1][1]) / dpr
        if abs(up - down) > 0.75 or abs(frame[0] - frame[1]) > 0.5:
            out.append(f'途中の停留所のボタンの上下の間隔がそろわない（数の上 {up:.2f}・下 {down:.2f} px，枠の上 {frame[0]:.2f}・下 {frame[1]:.2f} px）')
    return out


async def check_now_marker(br, pw, base):
    # 詳細ページの時刻の並びの今の位置の印（2026-12-09 のユーザーの指示）: 出発前は出さず，乗っている間は前後の点の間に置き，時計が進むと下へ動き，到着後は消える
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 9, 7, 55, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=' + urllib.parse.quote('野町駅') + '&to=JAIST')
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.locator('.rt-j a').first.click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    state = "() => { const tl = document.querySelector('.rd-tl'), mk = tl.querySelector('.rd-now'), top = tl.getBoundingClientRect().top; return { shown: !mk.hidden, y: parseFloat(mk.style.top), nodes: [...tl.querySelectorAll('.rd-node')].map(n => { const r = n.querySelector('.rd-dot').getBoundingClientRect(); return [+n.dataset.t, n.dataset.dep ? +n.dataset.dep : null, r.top + r.height / 2 - top]; }) }; }"
    s0 = await p.evaluate(state)
    nodes = s0['nodes']
    # 途中の停留所のボタンは時刻の列に △・数・▽ を上から縦に並べ，左右の中央を時刻の列の中央にそろえる（2026-12-09 のユーザーの指示）
    mb = await mid_buttons(p)
    bad += mb['bad'] + await mid_ink(p)
    if not mb['n']:
        bad.append('途中の停留所のボタンが無い')
    # 開いた後も閉じているときと同じ位置で，開いた一覧の時刻とは重ならない（2026-12-09 のユーザーの指示）
    y0 = await p.locator('.rd-mid-btn').first.evaluate('e => e.getBoundingClientRect().top + scrollY')
    await p.locator('.rd-mid-btn').first.click()
    await p.wait_for_timeout(300)
    y1 = await p.locator('.rd-mid-btn').first.evaluate('e => e.getBoundingClientRect().top + scrollY')
    if abs(y1 - y0) > 0.5:
        bad.append(f'途中の停留所のボタンが開くと動く: {y0:.1f} → {y1:.1f}')
    bad += (await mid_buttons(p))['bad'] + await mid_ink(p)
    await p.locator('.rd-mid-btn').first.click()
    await p.wait_for_timeout(300)
    if s0['shown'] and nodes[0][0] > 7 * 60 + 55:
        bad.append('出発前に今の位置の印が出る')
    now = 7 * 60 + 55
    ys = []
    for frac in (0.3, 0.7):   # 最初の区間の 3 割・7 割の時刻へ進める（10 秒ごとの置き直しを待つ）
        target = nodes[0][0] + (nodes[1][0] - nodes[0][0]) * frac
        await p.clock.fast_forward(int((target - now) * 60000) + 11000)
        now = target + 11 / 60
        st = await p.evaluate(state)
        ys.append(st['y'] if st['shown'] else None)
    if None in ys or not (nodes[0][2] < ys[0] < ys[1] < nodes[1][2]):
        bad.append(f'乗っている間の今の位置の印: {ys}（前後の点 {nodes[0][2]:.0f}・{nodes[1][2]:.0f}）')
    # 開閉で並びが変わったときは，移動の効果を待たずにすぐ正しい位置へ置く（2026-12-09 のユーザーの指示）
    if await p.locator('.rd-mid-btn').count():
        await p.locator('.rd-mid-btn').first.click()
        lag = await p.evaluate("() => new Promise(ok => requestAnimationFrame(() => { const mk = document.querySelector('.rd-now'); ok([parseFloat(mk.style.top), mk.getBoundingClientRect().top + mk.offsetHeight / 2 - mk.parentElement.getBoundingClientRect().top]); }))")
        if abs(lag[0] - lag[1]) > 1:
            bad.append(f'開いた直後の今の位置の印が正しい位置に無い: 置く位置 {lag[0]:.1f}，描いた位置 {lag[1]:.1f}')
        await p.locator('.rd-mid-btn').first.click()
    await p.clock.fast_forward(int((nodes[-1][0] - now) * 60000) + 71000)
    if (await p.evaluate(state))['shown']:
        bad.append('到着後も今の位置の印が出る')
    await c.close()
    return bad


async def check_map_motion(br, pw, base):
    # 地図の今の位置の記号は移動中だけ影と明るさを強弱させ，止まっている間は動かさない（2026-12-09 のユーザーの指示）
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 9, 7, 55, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=' + urllib.parse.quote('野町駅') + '&to=JAIST')
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.locator('.rt-j a').first.click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    ts = await p.locator('.rd-tl .rd-node').evaluate_all('els => els.map(e => [+e.dataset.t, e.dataset.dep ? +e.dataset.dep : null])')
    await p.click('.rd-head .rt-mapbtn')
    await p.wait_for_selector('.jm-pop .leaflet-marker-icon .mi-vehicle', state='attached', timeout=30000)
    probe = "() => { const m = document.querySelector('.jm-pop .leaflet-marker-icon:has(.mi-vehicle)'); return [m.querySelector('.mi-person') ? 'person' : 'vehicle', getComputedStyle(m).animationName]; }"
    now = 7 * 60 + 55
    # 乗換の待ち: 電車を降りた点の時刻と，次に乗る点の時刻（待った後に出る時刻があればそれ）の間
    gap = next(((a[0], (b[1] or b[0])) for a, b in zip(ts[1:], ts[2:]) if (b[1] or b[0]) - a[0] >= 2), None)
    steps = [('出発前', None, 'none'), ('最初の区間の途中', (ts[0][0] + ts[1][0]) / 2, 'miMoving')]
    if gap:
        steps.append(('乗換の待ち', (gap[0] + gap[1]) / 2, 'none'))
    steps.append(('到着後', ts[-1][0] + 2, 'none'))
    for name, at, want in steps:
        if at is not None:
            await p.clock.fast_forward(int((at - now) * 60000) + 6000)
            now = at + 0.1
        got = await p.evaluate(probe)
        if got[1] != want:
            bad.append(f'地図の今の位置の記号（{name}，{got[0]}）の動き {got[1]}，期待 {want}')
    if not gap:
        bad.append('乗換の待ちのある経路でない（検査の前提が崩れた）')
    await c.close()
    return bad


async def check_walk_wait(br, pw, base):
    # 徒歩で着いて待つ点（新西金沢駅から歩いた西金沢駅）は着いた時刻を出さず，出る時刻だけを点の時刻に出す（2026-12-09 のユーザーの指示）
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 9, 6, 0, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=' + urllib.parse.quote('野町駅') + '&to=' + urllib.parse.quote('松任駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.locator('.rt-j a').first.click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    got = await p.locator('.rd-node').evaluate_all("els => els.filter(e => e.querySelector('.rd-node-text').textContent === '西金沢駅').map(e => [e.dataset.dep || null, [...e.querySelectorAll('.rd-node-time, .rd-dep-time')].map(x => x.textContent)])")
    fmt = lambda m: f'{int(m) // 60:02d}:{int(m) % 60:02d}'
    if len(got) != 1 or not got[0][0] or got[0][1] != [fmt(got[0][0])]:
        bad.append(f'徒歩で着いて待つ西金沢駅の時刻（出る時刻・出した時刻）: {got}')
    # その時刻はボタンで，開いた便の一覧の見出しは歩いた先の乗る停留所（2026-12-09）
    await p.locator('.rd-time-btn').first.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    if (await p.inner_text('#rt-sheet-title')).strip() != '西金沢駅 から乗る便':
        bad.append('歩いて乗り換える便の一覧の見出し: ' + await p.inner_text('#rt-sheet-title'))
    await c.close()
    return bad


async def check_two_times(br, pw, base):
    # 同じ停留所で待つ点（JAIST→小松空港の小松駅のバスの乗り継ぎ）は，着いた時刻を上，出る時刻を下に並べ，
    # 停留所の名前をその真ん中の高さに置く（2026-12-09 のユーザーの指示）．3 つは同じ字体・大きさのため，文字の箱の中心で比べる
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 9, 6, 0, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('小松空港'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.locator('.rt-j a').first.click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    await p.evaluate('document.fonts.ready.then(() => 0)')
    got = await p.locator('.rd-2t').evaluate_all("""els => els.map(e => {
      const c = x => { const q = document.createRange(); q.selectNodeContents(x); const r = q.getBoundingClientRect(); return (r.top + r.bottom) / 2; };
      const name = e.querySelector('.rd-node-text'), arr = e.querySelector('.rd-node-head > .rd-node-time'), dep = e.querySelector('.rd-node-head > .rd-dep-time');
      const dot = e.querySelector('.rd-dot').getBoundingClientRect();
      return [name.textContent, arr.textContent, dep.textContent, c(name) - (c(arr) + c(dep)) / 2, c(dep) - c(arr), dep.tagName, arr.tagName, (dot.top + dot.bottom) / 2 - c(name)]; })""")
    if not got:
        bad.append('JAIST→小松空港の最初の経路に同じ停留所で待つ点が無い（検査の前提が崩れた）')
    for name, arr, dep, off, gap, dtag, atag, dot in got:
        if abs(off) > 0.5 or not 15 <= gap <= 25 or dtag != 'BUTTON' or atag == 'BUTTON' or abs(dot) > 2:
            bad.append(f'待つ点 {name} {arr}・{dep}: 名前と真ん中の差 {off:.2f}，時刻の間隔 {gap:.1f}，出る時刻 {dtag}，着いた時刻 {atag}，点と名前の差 {dot:.1f}')
    bad += (await mid_buttons(p))['bad']
    await c.close()
    return bad


async def check_walk_graph(br, pw, base):
    c, p = await page(br, pw)
    got = []
    p.on('request', lambda r: got.append(r.url) if 'walkgraph.json' in r.url else None)
    bad = []
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    if got:
        bad.append('停留所名だけの検索で経路網を読む')
    await p.goto(base + 'route.html?from=36.5155,136.6195&to=' + urllib.parse.quote('小松駅') + '&depart=15:00')
    await p.wait_for_selector('.rt-j', timeout=30000)
    if len(got) != 1:
        bad.append(f'座標の地点の検索で経路網を読んだ回数 {len(got)}')
    await p.locator('.rt-j').first.locator('a').click()
    await p.wait_for_selector('.rd-node', timeout=20000)
    await p.click('.rd-head .rt-mapbtn')
    await p.wait_for_selector('.jm-pop .leaflet-tile-pane', state='attached', timeout=30000)
    await p.wait_for_timeout(1500)
    # 徒歩の線（橙の点線）の点の数
    n = await p.evaluate("""() => [...document.querySelectorAll('.jm-pop path.leaflet-interactive')]
        .filter(e => e.getAttribute('stroke') === '#E65100').map(e => (e.getAttribute('d') || '').split(/[ML]/).length - 1)""")
    if not n or min(n) < 3:
        bad.append(f'地図の徒歩の線が道路に沿わない（点の数 {n}）')
    await c.close()
    return bad



async def check_overlay_back(br, pw, base):
    """便の一覧と地図は端末の戻る操作で閉じ，ページは移らない．Tab は中に閉じ込める．便を選ぶと並びの先頭へ戻る（2026-12-09 のレビュー）"""
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 8, 10, 12, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&depart=09:00')
    await p.wait_for_selector('.rt-j', timeout=20000)
    rows = p.locator('.rt-j')
    idx = None
    for i in range(await rows.count()):
        if '乗換' in await rows.nth(i).inner_text():
            idx = i
            break
    if idx is None:
        await c.close()
        return ['戻る操作の検査: 乗換のある経路が一覧に無い']
    await rows.nth(idx).locator('a').click()
    await p.wait_for_selector('.rd-time-btn', timeout=20000)
    url0, times0 = p.url, await p.inner_text('.rd-times')
    sheet_gone = "() => !document.querySelector('.rt-sheet')"
    # 便の一覧: 戻る操作で閉じ，同じ経路の詳細に残る
    await p.locator('.rd-time-btn').first.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    # Tab・Shift+Tab を一覧の要素の数より多く押しても，フォーカスは一覧の中に留まる
    n = await p.locator('.rt-sheet button').count()
    out = 0
    for key in ['Tab'] * (n + 2) + ['Shift+Tab'] * 3:
        await p.keyboard.press(key)
        if not await p.evaluate("() => !!document.activeElement.closest('.rt-sheet')"):
            out += 1
    if out:
        bad.append(f'便の一覧を開いている間に Tab でフォーカスが外へ出た: {out} 回')
    await p.go_back()
    try:
        await p.wait_for_function(sheet_gone, timeout=3000)
    except Exception:
        bad.append('端末の戻る操作で便の一覧が閉じない')
    if p.url != url0 or await p.inner_text('.rd-times') != times0:
        bad.append(f'便の一覧を戻る操作で閉じた後に別のページ・経路になった: {p.url}')
        await c.close()
        return bad
    # 地図: 戻る操作で閉じる
    await p.click('.rd-head .rt-mapbtn')
    await p.wait_for_selector('.jm-pop', timeout=30000)
    await p.go_back()
    try:
        await p.wait_for_function("() => !document.querySelector('.jm-pop')", timeout=3000)
    except Exception:
        bad.append('端末の戻る操作で地図が閉じない')
    if p.url != url0:
        bad.append(f'地図を戻る操作で閉じた後に別のページになった: {p.url}')
        await c.close()
        return bad
    # Escape で閉じた後は，開いた分の履歴が残らない
    await p.locator('.rd-time-btn').first.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    await p.keyboard.press('Escape')
    await p.wait_for_function(sheet_gone, timeout=3000)
    if await p.evaluate('!!(history.state && history.state.overlay)'):
        bad.append('Escape で閉じた後に便の一覧の履歴が残った')
    # 便を選ぶと並びの先頭へ戻り，戻る操作 1 回で元の経路へ戻る
    await p.evaluate("() => { const m = document.querySelector('.route-main'); m.scrollTop = m.scrollHeight; }")
    await p.locator('.rd-time-btn').first.click()
    await p.wait_for_selector('.rt-sheet .rt-alt')
    other = p.locator('.rt-alts .rt-alt:not([aria-current="true"])').first
    await other.click()
    await p.wait_for_function(sheet_gone, timeout=3000)
    await p.wait_for_selector('.rd-node')
    st = await p.evaluate("() => document.querySelector('.route-main').scrollTop")
    if st != 0:
        bad.append(f'便を選んだ後に並びの先頭へ戻らない: scrollTop {st}')
    await p.go_back()
    await p.wait_for_selector('.rd-node')
    if p.url != url0 or await p.inner_text('.rd-times') != times0:
        bad.append(f'便を選んだ後の戻る操作 1 回で元の経路に戻らない: {p.url}')
    await c.close()
    return bad


async def check_list_lang_and_reasons(br, pw, base):
    """英語の分の選択肢，言語の切り替えでページを保つ，同じ地点，待ちの上限が原因の文（2026-12-09 のレビュー）"""
    bad = []
    c, p = await page(br, pw, clock=False)
    await p.clock.install(time=datetime.datetime(2026, 12, 8, 6, 0, 0, tzinfo=JST))
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&maxwait=20&walkonly=30')
    await p.wait_for_selector('.rt-j', timeout=20000)
    nxt = p.locator('.rt-pager-btn[data-go="1"]')
    if not await nxt.count():
        bad.append('ページ送りが無い（言語の切り替えでページを保つ検査ができない）')
    else:
        await nxt.click()
        num = await p.inner_text('.rt-pager-num')
        await p.evaluate("setLang('en')")
        try:
            await p.wait_for_function("() => /min/.test(document.getElementById('rt-adv-sum').textContent)", timeout=5000)
        except Exception:
            bad.append('英語に切り替えても詳細設定の要約に min が出ない')
        await p.wait_for_selector('.rt-pager-num')
        if await p.inner_text('.rt-pager-num') != num:
            bad.append(f'言語を切り替えると開いていたページが変わる: {num} → {await p.inner_text(".rt-pager-num")}')
        txt = await p.evaluate("() => ['rt-maxwait', 'rt-walkonly'].flatMap(id => [...document.getElementById(id).options].map(o => o.textContent)).concat(document.getElementById('rt-adv-sum').textContent)")
        if any('分' in x for x in txt):
            bad.append(f'英語の表示に「分」が残る: {txt}')
        await p.evaluate("setLang('ja')")
    await p.goto(base + 'route.html?from=JAIST&to=JAIST')
    await p.wait_for_function("() => document.getElementById('rt-status').textContent && !/読み込み/.test(document.getElementById('rt-status').textContent) || document.querySelector('#rt-results .rt-j')", timeout=20000)
    st = await p.inner_text('#rt-status')
    if '同じ' not in st or await p.locator('.rt-j').count():
        bad.append(f'出発地と目的地が同じときの文: {st!r}，経路 {await p.locator(".rt-j").count()} 件')
    await p.goto(base + 'route.html?from=' + urllib.parse.quote('能美根上駅') + '&to=' + urllib.parse.quote('末寺') + '&maxwait=20&maxtr=3')
    await p.wait_for_selector('#rt-results .rt-note', timeout=20000)
    note = await p.inner_text('#rt-results')
    if '乗換待ち' not in note or '乗換1回以上' in note:
        bad.append(f'待ちの上限が原因のときの文: {note!r}')
    await c.close()
    return bad

async def check_detail_errors(br, pw, base):
    """途中の停留所を開閉してもページのエラーが出ない（ResizeObserver の通知の中で書き込むとエラーになっていた．2026-12-09 のレビュー）"""
    c, p = await page(br, pw)
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    p.on('console', lambda m: errs.append(m.text) if m.type == 'error' and m.text.startswith('winerr') else None)
    await p.add_init_script("window.addEventListener('error', e => console.error('winerr ' + e.message))")   # ResizeObserver のエラーは pageerror に出ない
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&depart=09:00')
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.locator('.rt-j a').first.click()
    await p.wait_for_selector('.rd-mid-btn', timeout=20000)
    for b in range(await p.locator('.rd-mid-btn').count()):
        await p.locator('.rd-mid-btn').nth(b).click(); await p.wait_for_timeout(200)
        await p.locator('.rd-mid-btn').nth(b).click(); await p.wait_for_timeout(200)
    await c.close()
    return [f'詳細ページのエラー: {e}' for e in errs]

ABOUT_HEADS = ['このサービスについて', '時刻表一覧', '時刻表データの出典', '連絡', '経路検索（試験公開）', '開発']
ABOUT_LINKS = [('about-disclaimer.html', '免責事項'), ('about-data.html', 'データと仕組みについて'),
               ('about-license.html', 'ライセンス・帰属表示'), ('about-changelog.html', '変更履歴')]


async def check_about_pages(br, pw, base):
    """このサービスについての並びと，連絡の下の見出しの無い一覧から開く 4 つのページ（2026-12-12 のユーザーの指示）．
    変更履歴は日付ごとに並び，英語に切り替えると種類の名前も変わる．上部の最終更新は変更履歴の最新の日付．歩くだけの候補の距離は「約 n m」だけを示す"""
    bad = []
    c, p = await page(br, pw)
    errs = []
    p.on('pageerror', lambda e: errs.append(str(e)))
    await p.goto(base + 'about.html')
    heads = await p.locator('.content > .card > h2').all_text_contents()
    if heads != ABOUT_HEADS:
        bad.append(f'このサービスについての見出しの並び {heads}')
    links = await p.evaluate("""() => { const n = document.querySelector('nav.about-links');
        return n ? { prev: n.previousElementSibling.querySelector('h2').textContent, title: !!n.querySelector('h2'),
                     items: [...n.querySelectorAll('a')].map(a => [a.getAttribute('href'), a.textContent.trim()]) } : null }""")
    if not links or links['prev'] != '連絡' or links['title'] or [tuple(x) for x in links['items']] != ABOUT_LINKS:
        bad.append(f'連絡の下の一覧 {links}')
    await p.wait_for_function("/^最終更新 \\d{4}\\/\\d\\d\\/\\d\\d$/.test(document.getElementById('last-updated').textContent)", timeout=10000)
    newest = await p.evaluate("fetch('data/changelog.json').then(r => r.json()).then(d => d.entries[0].date)")
    if await p.locator('#last-updated').text_content() != '最終更新 ' + newest.replace('-', '/'):
        bad.append('最終更新の日付が変更履歴の最新の日付と違う')
    first = await p.locator('.content > .card').first.inner_text()
    if '使い方ガイドを表示する' not in first or 'のみバス' not in first:
        bad.append('このサービスについての欄に使い方ガイドのリンクかのみバスが無い')
    for href, name in ABOUT_LINKS:
        await p.goto(base + 'about.html')
        await p.click(f'nav.about-links a[href="{href}"]')
        await p.wait_for_load_state()
        h = await p.locator('.content h2').first.text_content()
        back = await p.get_attribute('.back-btn', 'href')
        if h != name or back != 'about.html' or not (await p.title()).startswith(name):
            bad.append(f'{href}: 見出し {h}・戻り先 {back}・題 {await p.title()}')
    await p.wait_for_selector('.cl-day', timeout=10000)
    days = await p.locator('.cl-date').all_text_contents()
    kinds = set(await p.locator('.cl-kind').all_text_contents())
    if len(days) < 5 or days != sorted(days, reverse=True) or kinds != {'アプリ', '時刻表'}:
        bad.append(f'変更履歴の日付 {days[:3]}… 種類 {kinds}')
    await p.evaluate("setLang('en')")
    kinds = set(await p.locator('.cl-kind').all_text_contents())
    if kinds != {'App', 'Timetable'} or await p.title() != 'Changelog - JAIST Norikae':
        bad.append(f'英語の変更履歴 {kinds} {await p.title()}')
    await p.evaluate("setLang('ja')")
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('先端大学'))
    await p.wait_for_selector('.rt-walkonly', timeout=20000)
    sub = await p.locator('.rt-walkonly .rt-wo-sub').text_content()
    if not re.fullmatch(r'約 \d+ m', sub or ''):
        bad.append(f'歩くだけの候補の距離の表示 {sub!r}')
    await c.close()
    return bad + [f'情報のページのエラー: {e}' for e in errs]


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exe', required=True)
    ap.add_argument('pub', nargs='?', default=align.PUB_DEFAULT)
    ap.add_argument('--only', default='', help='名前に含む語で検査を選ぶ（コンマ区切り．例 two,mid,shift）．空なら全部')
    ap.add_argument('--skip', default='', help='名前に含む語の検査を除く（コンマ区切り．all.sh が check_long_task だけ先に単独で走らせるときに使う）')
    ap.add_argument('--times', action='store_true', help='検査ごとの所要時間を出す')
    ap.add_argument('--webfont', action='store_true', help='Google Fonts を読み込む（既定は読み込まない）')
    ap.add_argument('--jobs', type=int, default=6, help='同時に走らせる検査の数')
    a = ap.parse_args()
    global WEBFONT
    WEBFONT = a.webfont
    srv = align.serve(a.pub)
    base = f'http://127.0.0.1:{srv.server_address[1]}/'
    handoffs = [make_handoff(c, i, ci) for ci, c in enumerate(CASES) for i in (0, 2, 4)]
    checks = [check_here_lang, check_url_and_back, check_fare_theme, check_loading_lang, check_midnight, check_suspended_day, check_stop_notice, check_swap, check_here_wait, check_meta,
              check_shift_and_map, check_now_marker, check_map_motion, check_walk_wait, check_two_times, check_walk_graph,
              check_overlay_back, check_list_lang_and_reasons, check_detail_errors, check_about_pages]
    want = [w for w in a.only.split(',') if w]
    skip = [w for w in a.skip.split(',') if w]
    pick = (lambda f: (not want or any(w in f.__name__ for w in want)) and not any(w in f.__name__ for w in skip))
    async with async_playwright() as pw:
        br = await pw.chromium.launch(executable_path=a.exe)
        # 長い処理の検査は計算の時間を測るため，ほかの検査と重ねずに先に 1 つだけ走らせる
        bad = []
        if pick(check_long_task):
            bad += await safe(check_long_task, br, pw, base)
        # ほかの検査はそれぞれ別のブラウザの文脈で動くため，同時に走らせる（2026-12-09．1 つずつでは 62 秒かかった）
        sem = asyncio.Semaphore(a.jobs)

        async def run(f):
            async with sem:
                return await safe(f, br, pw, base)
        n = 0
        todo = [f for f in handoffs + checks if pick(f)]
        for f, r in zip(todo, await asyncio.gather(*[run(f) for f in todo])):
            if f in handoffs:
                n += r[0]
                bad += r[1]
            else:
                bad += r
        await br.close()
    if a.times:
        for k, v in sorted(TIMES.items(), key=lambda kv: -kv[1]):
            print(f'{v:6.1f} 秒 {k}')
    for b in bad:
        print('NG', b)
    print(f'受け渡しの照合 {n} 件，問題 {len(bad)} 件')
    sys.exit(1 if bad else 0)


async def safe(f, br, pw, base):
    """検査が例外で終わったときは「NG <検査名>: <例外>」として数える（gather 全体を止めない）．受け渡しの照合は (件数, 問題の一覧) を返す"""
    t0 = time.monotonic()
    try:
        return await f(br, pw, base)
    except Exception as e:
        msg = f'{f.__name__}: {type(e).__name__}: {str(e).splitlines()[0] if str(e) else ""}'
        return (0, [msg]) if f.__name__.startswith('check_handoff') else [msg]
    finally:
        TIMES[f.__name__] = time.monotonic() - t0


asyncio.run(main())
