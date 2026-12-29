#!/usr/bin/env python3
"""公式の「お知らせ」の監視（標準ライブラリのみ）

時刻表の PDF が変わらなくても，年末年始の運休・土休日ダイヤ・臨時列車はお知らせのページにだけ載る．
2026-12-29 に，のみバスの運休と IR の土休日ダイヤの登録漏れがこの経路で起きたため，
お知らせの見出しを読み，人が確認して登録（ack）するまで毎回「要手動」に出す．
運行に関係しないと判定する語（IGNORE）に当たるもの以外は，すべて要手動にする（分からないものは知らせる側に倒す）．

使い方:
    python3 tools/watch/notices.py                       # 未確認のお知らせを出す
    python3 tools/watch/notices.py ack KEY --note 判断    # 確認済みとして notices_ack.json に登録する

終了コード: 0 = 未確認なし，10 = 未確認または取得の失敗あり
"""
import argparse
import datetime
import hashlib
import html
import json
import os
import re
import sys
from urllib.parse import urljoin

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import watch  # noqa: E402

ACK_PATH = os.path.join(HERE, "notices_ack.json")
PAGES = [  # (id, URL, 形式)
    ("ir_ishikawa", "https://www.ishikawa-railway.jp/news/", "list"),
    ("hokutetsu", "https://www.hokutetsu.co.jp/news/", "list"),
    ("nomibus", "https://www.city.nomi.lg.jp/docs/4032.html", "table"),
]
SERVICE = re.compile(r"ダイヤ|運休|運行|運転|時刻|臨時|増便|減便|年末年始|停留所|バス停|のりば|休止")
IGNORE = re.compile(r"発売|販売|グッズ|キーホルダー|クリアファイル|入場券|運賃改定|タッチ決済|定期券予約|採用|見学会|インターン|カレンダー運賃|ツアー|スタンプ|デザイン|待合室|運転士|窓口営業時間|ホームページ")


def text_of(s):
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", s))).strip()


def parse_list(page, base):
    """お知らせの一覧から (キー, 見出し) を返す．見出しの変更も拾うため，キーに見出しを含める"""
    out = {}
    for m in re.finditer(r'(?s)<a\s[^>]*href=["\']([^"\']*/news/(?:news-)?\d+/?)(?:[?#][^"\']*)?["\'][^>]*>(.*?)</a>', page):
        t = text_of(m.group(2))
        d = re.match(r"(20\d\d\.\d{1,2}\.\d{1,2})\s+(?:\S+\s+)?(.+)", t)
        if d:  # 日付の無いものはメニューのリンク
            out[f"{urljoin(base, m.group(1)).rstrip('/')} {d.group(2)}"] = t
    read = {k.split(" ", 1)[0] for k in out}
    for m in re.finditer(r'href=["\']?([^"\'\s>?#]*/news/(?:news-)?\d+/?)', page):  # 日付の形などが違って読めなかったものも落とさない
        u = urljoin(base, m.group(1)).rstrip("/")
        if u not in read:
            out[f"{u} （見出しを読めない）"] = f"見出しを読めないお知らせ {u}"
    return out


def parse_table(page, base):
    """のみバス運行情報の「運行内容の変更」の表の行"""
    out = {}
    for tb in re.findall(r"(?s)<table.*?</table>", page):
        rows = [[text_of(c) for c in re.findall(r"(?s)<t[dh].*?</t[dh]>", r)] for r in re.findall(r"(?s)<tr.*?</tr>", tb)]
        if rows and "対象ルート" in rows[0] and "期間" in rows[0]:
            for r in rows[1:]:
                t = " ／ ".join(c for c in r if c)
                if t:
                    out[f"{base} {t}"] = t
    if not out:  # 変更が無くなったのか，ページの構造が変わったのかを人が確認する
        body = text_of(re.split(r"(?i)<h[12]", page.partition("運行内容の変更")[2])[0])  # 確認した後に内容が変われば，また知らせる
        out[f"{base} （運行内容の変更の表が 0 行 {hashlib.sha256(body.encode()).hexdigest()[:8]}）"] = "「運行内容の変更」の表の行を 1 件も読めない"
    return out


def relevant(sid, title):
    return sid == "nomibus" or not IGNORE.search(title) or bool(SERVICE.search(IGNORE.sub("", title)))


def load_ack():
    if not os.path.exists(ACK_PATH):
        return {}
    with open(ACK_PATH, encoding="utf-8") as f:
        return json.load(f)


def scan(fetch=watch.fetch):
    """戻り値は（未確認の一覧 [(id, キー, 見出し)]，問題の一覧）"""
    ack, todo, errors = load_ack(), [], []
    for sid, url, kind in PAGES:
        try:
            _, _, body = fetch(url)
            page = watch.strip_comments(body.decode("utf-8", "replace"))
        except Exception as e:  # noqa: BLE001
            errors.append(f"{sid}: お知らせの取得に失敗（{e}）")
            continue
        items = (parse_list if kind == "list" else parse_table)(page, url)
        if not items or (kind == "table" and "運行内容の変更" not in page):  # 0 件を「お知らせなし」と扱わない
            errors.append(f"{sid}: お知らせを 1 件も読み取れない（ページの構造の変更の可能性）{url}")
        todo += [(sid, k, t) for k, t in items.items() if relevant(sid, t) and k not in ack]
    return todo, errors


def report(todo, errors):
    return [f"要手動: {e}" for e in errors] + [f"要手動: {sid}: {t}\n  キー: {k}" for sid, k, t in todo]


def main(argv):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd")
    a = sub.add_parser("ack")
    a.add_argument("key")
    a.add_argument("--note", required=True, help="データへの反映の要否と理由")
    args = ap.parse_args(argv)
    if args.cmd == "ack":
        ack = load_ack()
        ack[args.key] = {"note": args.note, "at": datetime.date.today().isoformat()}
        with open(ACK_PATH, "w", encoding="utf-8") as f:
            json.dump(ack, f, ensure_ascii=False, indent=1, sort_keys=True)
            f.write("\n")
        return 0
    lines = report(*scan())
    print("\n".join(lines) or "未確認のお知らせはありません．")
    return 10 if lines else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
