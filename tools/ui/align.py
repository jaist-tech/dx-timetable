# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright", "pillow"]
# ///
"""経路検索のページ（public/route.html）の部品と，全ページの見出しの上下の位置のずれを，画面の画素で測る検査．

部品（ボタン・入力欄・行）ごとに，中の文字や記号を 1 つずつ残して他を見えなくし，描かれた画素（インク）の上端と下端から
中心の高さを求める．文字は一時的に基準の文字「0日」に置き換えて測る（括弧・斜線・英字の下に出る部分で中心が動かないように）．比べ方は 3 通り．
  center:   各部分の中心が，部品の箱（枠線の内側）の中心から何 px ずれるか（1 行の部品の文字と記号）
  same:     部分どうしの中心の差（同じ行に並ぶ記号と文字）
  baseline: 部分どうしの文字の基準線の差（大きさの違う文字を並べた行．画素でなく配置から求める）
差が TOL（既定 1.0 CSS px）を超えたものを「ずれ」として表に出し，1 つでもあれば終了コード 1 を返す．
1 行で出す部品（ONE_LINE）が狭い画面（320 px）と Pixel 7 の幅で折り返していないかも調べ，折り返したものを「ずれ」に含める．
字体の上下の余白は文字の形で違うため，要素の箱の位置でなく画素で比べる（2026-12-08，日時の欄の文字が下にずれていた指摘から）．
JAIST MAP の地点（pins.json）は公開版でなく tools/ui/pins-fixture.json を返し，地点の追加・改名で結果が変わらないようにする．
経路検索は出発 06:30 で開き，検査を回す時刻によって一覧の最初のページ（と開く詳細の経路）が変わらないようにする．

使い方（public/ を自分で配信し，Pixel 7 の画面・明るい表示で測る．字体は Google Fonts から読み込む）:
  uv run tools/ui/align.py [--exe ブラウザのパス] [--tol 1.0] [--all] [--no-webfont]
"""
import argparse, asyncio, datetime, functools, http.server, io, os, sys, threading, urllib.parse
from PIL import Image
from playwright.async_api import async_playwright

PUB_DEFAULT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..', 'public')
PINS_FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'pins-fixture.json')
CSS = """.ua-m *{visibility:hidden!important}
.ua-m .ua-on,.ua-m .ua-on *{visibility:visible!important}
*{caret-color:transparent!important;transition:none!important;animation:none!important}
.ua-m::before,.ua-m::after{visibility:hidden!important}
*:focus,*:focus-visible{outline:none!important}"""

# (名前, 部品の選択子, 部分の一覧, 比べ方)．部分は選択子か，'TEXT'（部品の直下の文字だけ）か，'ALL'（中身の全部）
# 見出しは全ページで共通の形のため，経路検索のほかトップ・時刻表・アプリについてのページでも測る
HEADER = [
    ('見出し', 'header', ['.header-left svg', '#header-time', '#settings-dropdown-btn'], 'center'),
    ('見出しの日付と時刻', 'header .header-center', ['#header-time', '#header-date', '#header-dow'], 'baseline'),
]
HEADER_PAGES = ['index.html', 'timetable.html', 'about.html', 'about-disclaimer.html', 'about-data.html', 'about-license.html', 'about-changelog.html']
FORM = HEADER + [
    ('設定のボタン', '#settings-dropdown-btn', ['svg.settings-icon-lang', '.settings-sep', 'svg.settings-icon-sun'], 'center'),
    ('出発・到着の見出し', '.rt-flabel', ['ALL'], 'center'),
    ('出発の欄', '#rt-from', ['ALL'], 'center'),
    ('到着の欄', '#rt-to', ['ALL'], 'center'),
    ('現在地のボタン', '#rt-here', ['svg'], 'center'),
    ('入れ替えのボタン', '#rt-swap', ['svg'], 'center'),
    ('日時の欄', '#rt-when', ['#rt-when-date', '#rt-when-time', 'svg'], 'center'),
    ('詳細設定', '#rt-adv', ['span[data-i18n]', '#rt-adv-sum', 'svg:last-child'], 'center'),
    ('検索', '#rt-go', ['span'], 'center'),
    ('お気に入りの星', '#fav-dropdown-btn', ['svg'], 'center'),
]
RESULT = [
    ('タブ', '.rt-tab[data-prio]', ['ALL'], 'center'),
    ('タブ（その他）', '.rt-tab-more', ['ALL'], 'center'),
    ('一覧の行の矢印', '.rt-j:nth-child(-n+3) .trip-header', ['.trip-expand-btn svg'], 'center'),
    ('経路の時刻', '.rt-j:nth-child(2) .trip-times', ['.trip-dep', '.trip-arrow', '.trip-arr'], 'same'),
    ('経路の要約', '.rt-j:nth-child(2) .trip-meta', ['span:nth-child(1)', 'span:nth-child(2)', 'span:nth-child(3)'], 'baseline'),
    ('ページ送りのボタン', '.rt-pager-btn', ['svg'], 'center'),
    ('ページ送り', '.rt-pager', ['.rt-pager-num', '.rt-pager-btn:last-child svg'], 'same'),
]
# 経路の詳細ページ（route-detail.html．一覧の 2 行目を押して開く）
DETAIL = [
    ('詳細の時刻', '.rd-head .trip-times', ['.trip-dep', '.trip-arrow', '.trip-arr'], 'same'),
    ('詳細の要約', '.rd-head .trip-meta', ['span:nth-child(1)', 'span:nth-child(2)', 'span:nth-child(3)'], 'baseline'),
    ('時刻の並びの点', '.rd-node', ['.rd-node-text', '.rd-dot'], 'same'),
    ('時刻の並びの記号', '.rd-node .rd-node-name', ['.rd-node-text', '.si-set'], 'same'),
    ('時刻の並びの時刻', '.rd-node:not(.rd-2t) .rd-node-head', ['.rd-node-text', '.rd-node-time'], 'baseline'),
    # 同じ停留所で待つ点（着いた時刻と出る時刻を上下に並べ，その真ん中に名前．2026-12-09）は，時刻が測る範囲の外に出るため flows.py の check_two_times で測る
    # 途中の停留所のボタン（時刻の列の △・数・▽ の縦並び．2026-12-09）は縦に並ぶため，左右の中央は flows.py の check_now_marker で測る
    ('途中の停留所の点', '.rd-mid', ['.rd-mid-stop:first-child .rd-mid-name', '.rd-mid-stop:first-child .rd-mid-dot'], 'same'),
    ('地図で見るのボタン', '.rd-head .rt-mapbtn', ['svg'], 'center'),
]
# 記号は 1 行の名前の行だけで測る（3 行目は 2 行に折り返す名前で，文字を「0日」に置き換えると行の数が変わり比べられない）
SUGGEST = [('停留所の一覧の行', '#rt-to-suggest .stop-suggest-item:nth-child(-n+10)', ['TEXT'], 'center'),
           ('停留所の一覧の記号', '#rt-to-suggest .stop-suggest-item:nth-child(-n+2)', ['TEXT', '.si-set'], 'same')]
# 言語の行は「JA 日本語」（直下の文字と添え字），テーマの行は span 1 つの文字で，部分が違う
LANG_OPT, THEME_OPT = '.settings-option[data-setting="lang"]', '.settings-option[data-setting="theme"]'
SETTINGS = [('設定の言語の行', LANG_OPT, ['TEXT', '.settings-option-sub'], 'baseline'),
            ('設定の言語の印', LANG_OPT, ['TEXT', '.settings-check'], 'same'),
            ('設定のテーマの印', THEME_OPT, ['span[data-i18n]', '.settings-check'], 'same')]
WHEN_POP = [
    ('日時の種類', '#rt-pop .rt-pop-modes button', ['ALL'], 'center'),
    ('日時の回す列', '#rt-pop .rt-wheels', ['.rt-wheel-band', '#rt-pop-hour .wheel-item.on', '.rt-wheel-sep', '#rt-pop-min .wheel-item.on'], 'same'),
    ('日時の回す列の文字', '#rt-pop .rt-wheels', ['#rt-pop-hour .wheel-item.on', '#rt-pop-date .wheel-item.on', '#rt-pop-min .wheel-item.on'], 'baseline'),
    ('日時の操作', '#rt-pop .rt-pop-actions button', ['ALL'], 'center'),
]
# 乗る便の時刻を押して下から開く便の一覧（2026-12-09）．一覧は詳細の大半を覆うため，詳細の測定の後に開いて測る．行は先頭の 3 行だけ測る
SHEET = [
    ('便の一覧の見出し', '.rt-sheet .jm-head', ['h3', '.jm-close svg'], 'center'),
    ('便の一覧の行', '.rt-sheet .rt-alt:nth-child(-n+3)', ['.rt-alt-times', 'small'], 'center'),
]
ADV_POP = [
    ('詳細設定の選択肢', '#rt-adv-pop .rt-seg button', ['ALL'], 'center'),
    ('詳細設定の切替', '#rt-adv-pop .rt-opt-toggle', ['.rt-opt-head b', 'input'], 'same'),
    ('詳細設定の操作', '#rt-adv-pop .rt-pop-actions button', ['ALL'], 'center'),
]

# 1 行で出す部品（折り返すと崩れる）．狭い画面（320 px）と Pixel 7 の幅で，文字の行が 2 つ以上になったものを挙げる
ONE_LINE = ['.rt-flabel', '.rd-node-time', '.rd-dep-time', '.rd-mid-time', '.rt-alt-times', '.rt-pager-num', '.stop-suggest-item small', '#rt-when-date', '#rt-when-time', '#rt-when-text', '.rt-adv>span', '.rt-tab b', '.rt-tab small',
            '.rt-seg button', '.rt-pop-modes button', '.rt-pop-actions button', '.settings-option']


async def wrapped(page):
    """ONE_LINE の部品のうち，見えていて文字が 2 行以上になったもの [(選択子, 文字)]"""
    return await page.evaluate("""sels => {
      const out = [];
      for (const sel of sels) for (const el of document.querySelectorAll(sel)) {
        if (!el.offsetParent && getComputedStyle(el).position !== 'fixed') continue;
        // 文字の矩形を上から並べ，上下が重なるものを同じ行とみなして行の数を数える（大きさの違う文字が並ぶ行を 2 行と数えない）
        const r = document.createRange(); r.selectNodeContents(el);
        const rects = [...r.getClientRects()].filter(x => x.width > 0 && x.height > 0).sort((a, b) => a.top - b.top);
        let lines = 0, bottom = -Infinity;
        for (const x of rects) { if (x.top >= bottom - 2) { lines++; bottom = x.bottom; } else bottom = Math.max(bottom, x.bottom); }
        if (lines > 1) out.push([sel, el.textContent.trim().slice(0, 30) + '（2 行以上）']);
        else if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).textOverflow !== 'ellipsis') out.push([sel, el.textContent.trim().slice(0, 30) + '（はみ出し）']);
      }
      return out;
    }""", ONE_LINE)


def serve(pub):
    class Quiet(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *a):
            pass
    h = functools.partial(Quiet, directory=pub)
    class Srv(http.server.ThreadingHTTPServer):
        def handle_error(self, request, client_address):   # ブラウザが読み込みを途中で止めたときの BrokenPipe を出さない
            pass
    srv = Srv(('127.0.0.1', 0), h)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


async def ink(page, box, part):
    """部分の画素の上端・下端（CSS px）と，箱の上端・下端．画素が無ければ None"""
    await box.evaluate("b => b.scrollIntoView({ block: 'center' })")
    r = await box.evaluate("""(b, part) => {
      document.querySelectorAll('.ua-m,.ua-on').forEach(e => e.classList.remove('ua-m', 'ua-on'));
      if (part !== 'ALL') { b.classList.add('ua-m'); if (part !== 'TEXT') { const t = b.querySelector(part); if (!t) return null; t.classList.add('ua-on'); } }
      // 文字は基準の文字（数字と漢字）に一時的に置き換えて測る．括弧・斜線・英字の下に出る部分で中心が動かないようにする
      const root = part === 'ALL' || part === 'TEXT' ? b : b.querySelector(part);
      window.__uaSaved = [];
      if (root.tagName === 'INPUT') { window.__uaSaved.push([root, 'value', root.value]); root.value = '0日'; }
      else {
        const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: n =>
          (part !== 'TEXT' || n.parentNode === b) && /[\\p{L}\\p{N}]/u.test(n.textContent) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });   // 記号（✓ や :）はそのまま測る
        let n, first = true;
        while ((n = w.nextNode())) { window.__uaSaved.push([n, 'textContent', n.textContent]); n.textContent = first ? '0日' : ''; first = false; }
      }
      const r = b.getBoundingClientRect(), s = getComputedStyle(b);
      // 角の丸みの線が全部の行に掛からないよう，左右は角の半径の分も内側にする
      const rad = Math.max(parseFloat(s.borderTopLeftRadius) || 0, parseFloat(s.borderBottomLeftRadius) || 0, parseFloat(s.borderTopRightRadius) || 0, parseFloat(s.borderBottomRightRadius) || 0);
      const bt = parseFloat(s.borderTopWidth) + 1, bb = parseFloat(s.borderBottomWidth) + 1;
      // 親の枠の丸みに接する部品（並んだ選択肢の両端）もあるため，左右は最低 9 px 内側にする
      const side = Math.min(Math.max(rad, 8) + 1, r.width / 4);
      const bl = Math.max(parseFloat(s.borderLeftWidth) + 1, side), br = Math.max(parseFloat(s.borderRightWidth) + 1, side);
      return { x: r.left + bl, y: r.top + bt, w: r.width - bl - br, h: r.height - bt - bb, top: r.top + bt - 1, bottom: r.bottom - bb + 1 };
    }""", part)
    png = None
    if r and r['w'] >= 2 and r['h'] >= 2:
        png = await page.screenshot(clip={'x': r['x'], 'y': r['y'], 'width': r['w'], 'height': r['h']}, scale='device')
    # 置き換えた文字は，測れずに返るときも戻す
    await box.evaluate("b => { (window.__uaSaved || []).forEach(([n, k, v]) => { n[k] = v; }); window.__uaSaved = []; b.classList.remove('ua-m'); b.querySelectorAll('.ua-on').forEach(e => e.classList.remove('ua-on')); }")
    if png is None:
        return None
    im = Image.open(io.BytesIO(png)).convert('RGB')
    W, H = im.size
    px = im.load()
    cnt = {}
    for y in range(0, H, 2):
        for x in range(0, W, 2):
            cnt[px[x, y]] = cnt.get(px[x, y], 0) + 1
    bg = max(cnt, key=cnt.get)
    rows = [y for y in range(H) if any(sum(abs(a - b) for a, b in zip(px[x, y], bg)) > 90 for x in range(W))]
    if not rows:
        return None
    k = r['h'] / H
    return {'top': r['y'] + rows[0] * k, 'bottom': r['y'] + (rows[-1] + 1) * k, 'box': (r['top'] + r['bottom']) / 2}


async def baseline(box, part):
    """部分の最初の文字の行の基準線（CSS px）．文字を仮の span で包み，高さ 0 の印を基準線に置いて位置を読む"""
    await box.evaluate("b => b.scrollIntoView({ block: 'center' })")
    return await box.evaluate("""(b, part) => {
      const el = part === 'TEXT' ? b : b.querySelector(part);
      if (!el) return null;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode: n =>
        (part !== 'TEXT' || n.parentNode === b) && n.textContent.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP });
      const t = w.nextNode();
      if (!t) return null;
      const wrap = document.createElement('span'), probe = document.createElement('span');
      probe.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
      t.parentNode.insertBefore(wrap, t); wrap.appendChild(probe); wrap.appendChild(t);
      const y = probe.getBoundingClientRect().bottom;
      wrap.parentNode.insertBefore(t, wrap); wrap.remove();
      return y;
    }""", part)


async def line_checks(page, out):
    """経路の詳細の点の間の線の検査（2026-12-08，線路のつなぎ目と，線路と道路の濃さの違いの指摘から）．
    1. 線は区間ごとに 1 本の要素（.rd-seg::before）で描き，点や途中の停留所の行が別に線を持たない（持つと枕木や破線の間隔が途切れる）．
    2. 線路と道路の，背景（カード）との明るさの差の平均が揃っている（小さい方が大きい方の 0.7 倍以上）．明るい表示と暗い表示の両方で測る．"""
    extra = await page.evaluate("""() => [...document.querySelectorAll('.rd-tl *')].filter(e => !e.classList.contains('rd-seg')
      && getComputedStyle(e, '::before').content !== 'none').map(e => e.className)""")
    out.append(('詳細', '線の要素（区間ごとに 1 本）', '-', 99.0 if extra else 0.0, ('別の線: ' + ', '.join(extra[:3])) if extra else ''))
    theme0 = await page.evaluate("document.documentElement.getAttribute('data-theme') || 'light'")
    for theme in ('light', 'dark'):
        await page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme}')")
        diff = {}
        for kind in ('bus', 'train'):
            seg = await page.query_selector(f'.rd-seg.rd-ln-{kind}')
            if not seg:
                continue
            await seg.evaluate("b => b.scrollIntoView({ block: 'center' })")
            r = await seg.evaluate("""b => { const r = b.getBoundingClientRect(), l = getComputedStyle(b, '::before');
              return { x: r.left + parseFloat(l.left), w: parseFloat(l.width), y: r.top + 25, card: getComputedStyle(b.closest('.card')).backgroundColor }; }""")
            png = await page.screenshot(clip={'x': r['x'], 'y': r['y'], 'width': r['w'], 'height': 21}, scale='device')
            im = Image.open(io.BytesIO(png)).convert('L')
            px = list(im.tobytes())
            card = [int(v) for v in r['card'][r['card'].index('(') + 1:-1].split(',')[:3]]
            bg = 0.299 * card[0] + 0.587 * card[1] + 0.114 * card[2]
            diff[kind] = abs(sum(px) / len(px) - bg)
        if len(diff) == 2:
            ratio = min(diff.values()) / max(max(diff.values()), 1e-9)
            note = f'背景との差 道路 {diff["bus"]:.0f}・線路 {diff["train"]:.0f}（比 {ratio:.2f}）'
            out.append(('詳細', f'線路と道路の濃さ（{theme}）', '-', 99.0 if ratio < 0.7 else 0.0, note))
        else:   # 比べる相手が無いまま通らないよう，ずれとして出す（開く経路を変えたときに気付けるように）
            out.append(('詳細', f'線路と道路の濃さ（{theme}）', '-', 99.0, '開いた経路に電車とバスの両方の区間が無い'))
    await page.evaluate(f"document.documentElement.setAttribute('data-theme', '{theme0}')")


async def run_checks(page, checks, out, scene):
    for name, sel, parts, how in checks:
        boxes = await page.query_selector_all(sel)
        boxes = [b for b in boxes if await b.is_visible()]
        if not boxes:
            out.append((scene, name, '-', 99.0, '部品が見つからない'))   # 測れないままずれに数えない状態を避ける
            continue
        for bi, box in enumerate(boxes):
            got, missing = [], []
            for part in parts:
                if how == 'baseline':
                    y = await baseline(box, part)
                    if y is not None:
                        got.append((part, y, None))
                    else:
                        missing.append(part)
                    continue
                m = await ink(page, box, part)
                if m:
                    got.append((part, (m['top'] + m['bottom']) / 2, m['box']))
                else:
                    missing.append(part)
            label = name if len(boxes) == 1 else f'{name} {bi + 1}'
            for part in missing:   # 部分の選択子が外れた・描かれた画素が無いときも，黙って落とさずずれに数える
                out.append((scene, label, part, 99.0, '部分が見つからない（または画素が無い）'))
            if how == 'center':
                for part, c, bc in got:
                    out.append((scene, label, part, c - bc, ''))
            elif len(got) >= 2:
                base = got[0][1]
                for part, c, bc in got[1:]:
                    out.append((scene, label, f'{part} と {got[0][0]}', c - base, ''))


# 時刻を平日の昼に固定する（検査を回す時刻や曜日で一覧の最初のページ・開く詳細の経路が変わらないように．2026-12-09 水曜は祝日でない）
WEEKDAY_NOON = datetime.datetime(2026, 12, 9, 10, 0, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=9)))
ROUTE_URL = 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅') + '&depart=06:30'


async def new_page(br, pw, a):
    """Pixel 7（3 倍）の文脈とページ．場面ごとに別の文脈で並行に測る"""
    dev = dict(pw.devices['Pixel 7'], device_scale_factor=3)
    c = await br.new_context(**dev, locale='ja-JP', timezone_id='Asia/Tokyo')
    await c.add_init_script("localStorage.setItem('favorites', JSON.stringify([{kind:'route', query:'from=JAIST&to=' + encodeURIComponent('金沢駅')}])); localStorage.setItem('tutorialDone', '1')")
    await c.route('**/jaist-map/pins.json', lambda r: r.fulfill(path=PINS_FIXTURE, content_type='application/json',
                                                                headers={'Access-Control-Allow-Origin': '*'}))
    p = await c.new_page()
    await p.clock.install(time=WEEKDAY_NOON)
    if a.no_webfont:   # 字体を読み込めない端末を再現する（端末の字体で表示される）
        await p.route(lambda u: 'fonts.googleapis.com' in u or 'fonts.gstatic.com' in u, lambda r: r.abort())
    return c, p


async def fonts_ready(p, a):
    """Google Fonts の字体（Noto Sans JP）が登録され，使う字体の読み込みが終わるまで待つ．document.fonts.ready だけでは，
    字体の CSS をまだ取得していないとすぐに解決し，端末の字体のまま測っていた（負荷が高いと見出しの時刻が +2.17 px ずれた．2026-12-09）"""
    if not a.no_webfont:
        await p.wait_for_function("() => [...document.fonts].some(f => /Noto Sans JP/.test(f.family))", timeout=20000)
    await p.evaluate("() => { document.body.getBoundingClientRect(); return document.fonts.ready.then(() => 0); }")   # 配置を計算させ，使う字体の読み込みを始めさせてから待つ


async def scene_main(br, pw, a, base):
    """入力・結果・設定・一覧・日時・詳細設定・詳細（便の一覧・線・時刻の列の折り返し）"""
    out = []
    c, p = await new_page(br, pw, a)
    await p.goto(base + ROUTE_URL)
    await p.add_style_tag(content=CSS + a.css)
    await p.wait_for_selector('.rt-j', timeout=30000)
    await fonts_ready(p, a)
    print('字体:', await p.evaluate("[...document.fonts].filter(f => f.status === 'loaded').map(f => f.family + ' ' + f.weight).slice(0, 4).join(', ') || '読み込み無し（端末の字体）'"))
    await run_checks(p, FORM, out, '入力')
    await run_checks(p, RESULT, out, '結果')
    await p.click('#settings-dropdown-btn'); await p.wait_for_selector('.settings-option', state='visible')
    await run_checks(p, SETTINGS, out, '設定')
    await p.click('#settings-backdrop'); await p.wait_for_selector('.settings-option', state='hidden')
    await open_suggest(p)
    await run_checks(p, SUGGEST, out, '一覧')
    await p.keyboard.press('Escape'); await p.click('header'); await p.wait_for_selector('#rt-to-suggest .stop-suggest-item', state='hidden')
    await p.click('#rt-when'); await wheels_ready(p)
    await run_checks(p, WHEN_POP, out, '日時')
    await p.click('#rt-pop-cancel'); await p.click('#rt-adv'); await p.wait_for_selector('#rt-adv-pop .rt-seg button', state='visible')
    await run_checks(p, ADV_POP, out, '詳細設定')
    await p.click('#rt-adv-cancel')
    await p.locator('.rt-j a.rt-jlink').nth(1).click()
    await p.wait_for_selector('.rd-head', timeout=30000)
    await p.add_style_tag(content=CSS + a.css)
    await fonts_ready(p, a)
    for b in await p.query_selector_all('.rd-mid-btn'):   # 途中の停留所を開いて測る
        await b.click()
    # 点の間の線（前の点から次の点の上端まで伸びる）は測る部分に重なるため，詳細では見えなくして測る
    await p.add_style_tag(content='.rd-seg::before{visibility:hidden!important}')
    await run_checks(p, DETAIL, out, '詳細')
    await p.locator('.rd-time-btn').first.click()   # 乗る便の時刻を押して，下から開く便の一覧を測る
    await p.wait_for_selector('.rt-sheet .rt-alt', timeout=30000)
    # 一覧が画面の下端に着くまで待つ
    await p.wait_for_function("() => Math.abs(document.querySelector('.rt-sheet').getBoundingClientRect().bottom - innerHeight) < 1")
    await run_checks(p, SHEET, out, '詳細')
    await p.keyboard.press('Escape')   # 便の一覧を閉じる（後ろを暗くする幕が線の色の測定に重なるため）
    await p.wait_for_selector('.rt-sheet', state='detached')
    await p.add_style_tag(content='.rd-seg::before{visibility:visible!important}')
    await line_checks(p, out)
    # 詳細の時刻の列（幅が決まっている）が折り返し・はみ出しをしないか．日本語と英語，Pixel 7 と 320 px の幅で調べる
    for lang in ('ja', 'en'):
        await p.evaluate(f"localStorage.setItem('lang', '{lang}')"); await p.reload(); await p.wait_for_selector('.rd-node', timeout=30000)
        for b in await p.query_selector_all('.rd-mid-btn'):
            await b.click()
        for w in (412, 320):
            await p.set_viewport_size({'width': w, 'height': 839})
            for sel, text in dict.fromkeys(map(tuple, await wrapped(p))):
                out.append((f'詳細 {lang} {w}px', sel, text, 99.0, ''))
            out.append((f'詳細 {lang} {w}px', '1 行の部品', '-', 0.0, ''))
        await p.set_viewport_size({'width': 412, 'height': 839})
    await c.close()
    return out


async def open_suggest(p):
    """到着の欄を押して地点の一覧（JAIST MAP の地点の添え字つき）を開く．地点の読み込みが済む前に開くと添え字の無い一覧のままのため，
    出ない間は閉じて開き直す（負荷で読み込みが遅れても固定の待ちにしない）"""
    for _ in range(40):
        await p.click('#rt-to')
        try:
            await p.wait_for_selector('#rt-to-suggest .stop-suggest-item small', timeout=500)
            return
        except Exception:
            await p.keyboard.press('Escape'); await p.click('header')
    raise TimeoutError('地点の一覧に JAIST MAP の地点が出ない')


async def wheels_ready(p):
    """日時の回す列が開き，今の値の項目に印が付くまで待つ"""
    await p.wait_for_function("() => ['hour', 'min', 'date'].every(k => document.querySelector(`#rt-pop-${k} .wheel-item.on`))")


async def scene_wrap(br, pw, a, base):
    """折り返しの検査（経路検索のページ．地点の一覧・日時・詳細設定・設定の一覧を開いた状態で．日本語と英語）"""
    out = []
    c, p = await new_page(br, pw, a)
    for lang, w in (('ja', 412), ('ja', 320), ('en', 412), ('en', 320)):
        await p.add_init_script(f"localStorage.setItem('lang', '{lang}')")   # 後に足した方が後に走り，言語が上書きされる
        await p.set_viewport_size({'width': w, 'height': 800})
        await p.goto(base + ROUTE_URL)
        await p.wait_for_selector('.rt-j', timeout=30000)
        await fonts_ready(p, a)
        await open_suggest(p)   # 地点の一覧の取得を待つ
        await p.evaluate("document.getElementById('rt-to-suggest').scrollTop = 0")
        found = await wrapped(p)
        await p.keyboard.press('Escape'); await p.click('header')
        await p.click('#settings-dropdown-btn'); await p.wait_for_selector('.settings-option', state='visible'); found += await wrapped(p); await p.click('#settings-backdrop')
        await p.click('#rt-when'); await wheels_ready(p); found += await wrapped(p); await p.click('#rt-pop-cancel')
        await p.click('#rt-adv'); await p.wait_for_selector('#rt-adv-pop .rt-seg button', state='visible'); found += await wrapped(p); await p.click('#rt-adv-cancel')
        for sel, text in dict.fromkeys(map(tuple, found)):
            out.append((f'折り返し {lang} {w}px', sel, text, 99.0, ''))
        out.append((f'折り返し {lang} {w}px', '1 行の部品', '-', 0.0, ''))
    await c.close()
    return out


async def scene_header(br, pw, a, base):
    """見出し（全ページで共通の形）をトップ・時刻表・アプリについてのページで測る"""
    out = []
    c, p = await new_page(br, pw, a)
    for pg in HEADER_PAGES:
        await p.goto(base + pg)
        await p.add_style_tag(content=CSS + a.css)
        # 初期の「--:--」「--/--」が実際の時刻と日付に変わる（ページの初期化が終わる）まで待つ（初期の文字のままだと見出しの時刻が +2.17 px ずれて測れていた．2026-12-09）
        await p.wait_for_function("() => /\\d\\d:\\d\\d/.test((document.getElementById('header-time') || {}).textContent || '') && /\\d/.test((document.getElementById('header-date') || {}).textContent || '')")
        await fonts_ready(p, a)
        await run_checks(p, HEADER, out, pg)
    await c.close()
    return out


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exe', default=os.environ.get('PLAYWRIGHT_CHROMIUM_EXE'))
    ap.add_argument('--tol', type=float, default=1.0)
    ap.add_argument('--pub', default=PUB_DEFAULT, help='配信する public/ のパス')
    ap.add_argument('--all', action='store_true', help='ずれていない箇所も出す')
    ap.add_argument('--no-webfont', action='store_true', help='Google Fonts を読み込まずに測る')
    ap.add_argument('--css', default='', help='試しに足す CSS（例 ":root{--lift:.1em}"）')
    a = ap.parse_args()
    srv = serve(a.pub)
    base = f'http://127.0.0.1:{srv.server_address[1]}/'
    async with async_playwright() as pw:
        br = await pw.chromium.launch(executable_path=a.exe) if a.exe else await pw.chromium.launch()
        # 場面ごとに別の文脈で並行に測る（結果は場面の順に並べる）
        parts = await asyncio.gather(scene_main(br, pw, a, base), scene_wrap(br, pw, a, base), scene_header(br, pw, a, base))
        await br.close()
    out = [o for part in parts for o in part]
    srv.shutdown()
    bad = [o for o in out if abs(o[3]) > a.tol]
    for scene, name, part, d, note in out:
        if abs(d) > a.tol or a.all:
            print(f'{scene}\t{name}\t{part}\t{d:+.2f}px\t{"ずれ" if abs(d) > a.tol else ""}{(" " + note) if note else ""}')
    print(f'測った箇所 {len(out)}，ずれ {len(bad)}（許容 ±{a.tol}px，+ は下）')
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    asyncio.run(main())
