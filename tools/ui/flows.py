# /// script
# requires-python = ">=3.10"
# dependencies = ["playwright", "pillow"]
# ///
"""経路検索のページの操作の検査（2026-12-08．速くした変更で表示や動作が変わらないことを確かめる）．

1. 一覧から渡した経路で出した詳細ページと，受け渡しを消して探し直した詳細ページの HTML が同じ（5 つの検索 × 3 行）．
2. 「現在地」で探した後に言語を切り替えても，一覧が消えない（入力欄の印は新しい言語の表示名になる）．
3. 一覧のページで，最初の一覧が出た後に残りの日の組み立てが 1 つの長い処理（200 ms 以上）にならない．

使い方: uv run tools/ui/flows.py --exe <chrome-headless-shell のパス> [public のパス]
"""
import argparse
import asyncio
import os
import sys
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import align  # noqa: E402
from playwright.async_api import async_playwright  # noqa: E402

CASES = [('JAIST', '金沢駅', ''), ('JAIST', '小松空港', '&prio=fare'), ('金沢駅', '鶴来駅', '&prio=transfers'),
         ('36.4537,136.6230', '金沢駅', '&fromName=' + urllib.parse.quote('若竹')), ('JAIST', '能美根上駅', '')]


async def detail_html(p):
    await p.wait_for_selector('.rd-node', timeout=20000)
    await p.wait_for_timeout(1500)   # 時刻表の読み込みと徒歩なしとの比較を待つ
    return await p.evaluate("document.getElementById('rd-body').innerHTML")


async def check_handoff(br, pw, base):
    c = await br.new_context(**pw.devices['Pixel 7'], locale='ja-JP')
    p = await c.new_page()
    bad = []
    n = 0
    for a, b, extra in CASES:
        for idx in (0, 2, 4):
            await p.goto(base + f'route.html?from={urllib.parse.quote(a)}&to={urllib.parse.quote(b)}{extra}')
            await p.wait_for_selector('.rt-j', timeout=20000)
            rows = p.locator('.rt-j')
            if await rows.count() <= idx:
                continue
            await rows.nth(idx).locator('a').click()
            h1 = await detail_html(p)
            if not await p.evaluate("!!sessionStorage.getItem('routeDetailHandoff')"):
                bad.append(f'{a}→{b} {idx}: 受け渡しが無い')
            await p.evaluate('sessionStorage.clear()')
            await p.reload()
            h2 = await detail_html(p)
            n += 1
            if h1 != h2:
                bad.append(f'{a}→{b}{extra} の {idx} 行目: 受け渡しと探し直しで詳細の表示が違う')
    await c.close()
    return n, bad


async def check_here_lang(br, pw, base):
    c = await br.new_context(**pw.devices['Pixel 7'], locale='ja-JP',
                             geolocation={'latitude': 36.4446, 'longitude': 136.5925}, permissions=['geolocation'])
    p = await c.new_page()
    await p.goto(base + 'route.html?to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_function('() => window.JaistRoute')
    await p.click('#rt-here')
    await p.wait_for_selector('.rt-j', timeout=20000)
    n0 = await p.locator('.rt-j').count()
    await p.evaluate("setLang('en')")
    await p.wait_for_timeout(800)
    n1 = await p.locator('.rt-j').count()
    v1 = await p.input_value('#rt-from')
    await c.close()
    return [] if n0 and n1 == n0 and v1 == 'My location' else [f'現在地で探した後に言語を切り替えると一覧が {n0} → {n1} 件，入力欄は {v1}']


async def check_long_task(br, pw, base):
    c = await br.new_context(**pw.devices['Pixel 7'], locale='ja-JP')
    await c.add_init_script("""window.__lt = []; new PerformanceObserver(l => l.getEntries().forEach(e => window.__lt.push([e.startTime, e.duration]))).observe({ type: 'longtask', buffered: true });
      new MutationObserver(() => { if (!window.__list && document.querySelector('.rt-j')) window.__list = performance.now(); }).observe(document, { childList: true, subtree: true });""")
    p = await c.new_page()
    await p.goto(base + 'route.html?from=JAIST&to=' + urllib.parse.quote('金沢駅'))
    await p.wait_for_selector('.rt-j', timeout=20000)
    await p.wait_for_timeout(3000)
    after = await p.evaluate('window.__lt.filter(([s, d]) => s > window.__list && d >= 200).map(([s, d]) => Math.round(d))')
    await c.close()
    return [] if not after else [f'一覧が出た後に長い処理 {after} ms']


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--exe', required=True)
    ap.add_argument('pub', nargs='?', default=align.PUB_DEFAULT)
    a = ap.parse_args()
    srv = align.serve(a.pub)
    base = f'http://127.0.0.1:{srv.server_address[1]}/'
    async with async_playwright() as pw:
        br = await pw.chromium.launch(executable_path=a.exe)
        n, bad = await check_handoff(br, pw, base)
        bad += await check_here_lang(br, pw, base)
        bad += await check_long_task(br, pw, base)
        await br.close()
    for b in bad:
        print('NG', b)
    print(f'受け渡しの照合 {n} 件，問題 {len(bad)} 件')
    sys.exit(1 if bad else 0)


asyncio.run(main())
