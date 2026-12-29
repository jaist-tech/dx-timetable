#!/usr/bin/env python3
"""公式の「お知らせ」の監視（標準ライブラリのみ）

時刻表の PDF が変わらなくても，年末年始の運休・土休日ダイヤ・臨時列車はお知らせのページにだけ載る．
2026-12-29 に，のみバスの運休と IR の土休日ダイヤの登録漏れがこの経路で起きたため，
お知らせの見出しを読み，人が確認して登録（ack）するまで毎回「要手動」に出す．
運行に関係しないと判定する語（IGNORE）に当たるもの以外は，すべて要手動にする（分からないものは知らせる側に倒す）．

使い方:
    python3 tools/watch/notices.py                       # 未確認のお知らせを出す
    python3 tools/watch/notices.py ack KEY --note 判断    # 確認済みとして notices_ack.json に登録する（本文と添付の値も記録する）
    python3 tools/watch/notices.py baseline              # 確認済みで本文の値が無いものに，今の本文の値を記録する

確認済みのお知らせも，運行の語があるものは 7 日ごとに本文と添付を読み，確認したときから変わっていれば知らせる
（定期実行のときだけ．前に読んだ値は WATCH_STATE_DIR の notices_body.json に残す）．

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


HREFS = {}  # キー → 表の行の添付の URL（parse_table が入れる）


def parse_table(page, base):
    """のみバス運行情報の「運行内容の変更」の表の行"""
    out = {}
    for tb in re.findall(r"(?s)<table.*?</table>", page):
        raw = re.findall(r"(?s)<tr.*?</tr>", tb)
        rows = [[text_of(c) for c in re.findall(r"(?s)<t[dh].*?</t[dh]>", r)] for r in raw]
        if rows and "対象ルート" in rows[0] and "期間" in rows[0]:
            for r, src in zip(rows[1:], raw[1:]):
                t = " ／ ".join(c for c in r if c)
                if t:
                    out[f"{base} {t}"] = t
                    HREFS[f"{base} {t}"] = [u for u, _ in watch.links(src, base)]
    if not out:  # 変更が無くなったのか，ページの構造が変わったのかを人が確認する
        body = text_of(re.split(r"(?i)<h[12]", page.partition("運行内容の変更")[2])[0])  # 確認した後に内容が変われば，また知らせる
        out[f"{base} （運行内容の変更の表が 0 行 {hashlib.sha256(body.encode()).hexdigest()[:8]}）"] = "「運行内容の変更」の表の行を 1 件も読めない"
    return out


def relevant(sid, title):
    return sid == "nomibus" or not IGNORE.search(title) or bool(SERVICE.search(IGNORE.sub("", title)))


BODY_DAYS = 7  # 確認済みのお知らせの本文を読み直す間隔（日）
BODY_MAX_AGE = 90  # 掲載からこの日数を過ぎたお知らせの本文は読まない（日付の無いのみバスの表の行は，掲載中ずっと見る）
MAX_FILES = 5  # 1 件のお知らせで更新日を見る添付の数
FILE = re.compile(r"\.pdf(\?|$)|/uploads/media/|/fs/", re.I)


def body_value(key, fetch, errors=None):
    """お知らせの本文と添付（更新日時・大きさ）から計算した値「本文-添付1.添付2…」．添付は HEAD だけで本体を取得しない

    読めない添付は値を ? にして errors に理由を加える（本文とほかの添付の変化は知らせられるようにする）"""
    url = key.split(" ", 1)[0]
    if key in HREFS:
        text, files = "", [u for u in HREFS[key] if FILE.search(u)]
    else:
        _, _, body = fetch(url)
        page = watch.strip_comments(body.decode("utf-8", "replace"))
        m = re.search(r"(?s)<(main|article)\b.*?</\1>", page)
        if not m:
            raise ValueError("本文の場所が分からない（ページの構造の変更の可能性）")
        area = re.sub(r"(?s)<(script|style)\b.*?</\1>", "", m.group(0))
        refs = sorted({u for u, _ in watch.links(area, url)})
        text, files = "\n".join([text_of(area), *refs]), [u for u in refs if FILE.search(u)]
    # 同じサイトの添付だけを見る（北陸鉄道の本文に，403 を返す試験用サーバーへのリンクがあった．2026-12-29）
    meta = []
    for u in [u for u in files if watch.host_of(u) == watch.host_of(url)][:MAX_FILES]:
        try:
            _, h, _ = fetch(u, method="HEAD")
        except Exception as e:  # noqa: BLE001
            if getattr(e, "code", None) in (404, 410):
                meta.append(f"{u} {e.code}")  # 添付が消えたことも変化として扱う
                continue
            if errors is None:
                raise
            errors.append(f"添付を読めない（{e}）{u}")
            meta.append("?")
            continue
        meta.append(f"{u} {h.get('Last-Modified') or h.get('ETag')} {h.get('Content-Length')}")

    def digest(t):
        return hashlib.sha256(t.encode()).hexdigest()[:12]
    return digest(text) + "-" + (".".join(x if x == "?" else digest(x) for x in meta) or digest(""))


def differs(a, b):
    """本文か添付が違うか（読めなかった添付は比較しない）"""
    (ta, _, fa), (tb, _, fb) = a.partition("-"), b.partition("-")
    la, lb = fa.split("."), fb.split(".")
    return ta != tb or len(la) != len(lb) or any(x != y and "?" not in (x, y) for x, y in zip(la, lb))


def recent(title, today):
    d = re.match(r"(20\d\d)\.(\d{1,2})\.(\d{1,2})", title)
    try:
        return not d or (today - datetime.date(*map(int, d.groups()))).days <= BODY_MAX_AGE
    except ValueError:  # 公式の日付の誤記
        return True


def changed_bodies(items, ack, fetch, today=None):
    """確認済みで，本文か添付が確認したときから変わったお知らせ．戻り値は（一覧，問題の一覧）"""
    if not watch.state_path("notices_body.json"):
        return [], []
    today = today or datetime.date.today()
    seen, todo, errors = watch.load_state("notices_body.json", {}), [], []
    keep = {}
    for sid, k, t in items:
        base = ack.get(k, {}).get("body")
        if not base or not SERVICE.search(t) or not recent(t, today):
            continue
        rec = seen.get(k)
        try:
            due = differs(rec["value"], base) or (today - datetime.date.fromisoformat(rec["at"])).days >= BODY_DAYS
        except (TypeError, KeyError, ValueError, AttributeError):  # 記録が無い・壊れている
            rec, due = None, True
        if due:  # 変わったままの間は毎回読み，元に戻った・登録し直したことを拾う
            bad = []
            try:
                rec = {"value": body_value(k, fetch, bad), "at": today.isoformat()}
                if bad:  # 添付を読めなかったときは，次の実行で読み直す
                    rec["at"] = (today - datetime.timedelta(days=BODY_DAYS)).isoformat()
                errors += [f"{sid}: お知らせの{b}" for b in bad]
            except Exception as e:  # noqa: BLE001
                errors.append(f"{sid}: お知らせの本文を読めない（{e}）{k.split(' ', 1)[0]}")
                if rec:
                    keep[k] = rec
                continue
        keep[k] = rec
        if differs(rec["value"], base):
            todo.append((sid, k, f"（確認した後に本文か添付が変わった {rec['value']}）{t}"))
    watch.save_state("notices_body.json", keep)
    return todo, errors


def load_ack():
    if not os.path.exists(ACK_PATH):
        return {}
    with open(ACK_PATH, encoding="utf-8") as f:
        return json.load(f)


def scan(fetch=watch.fetch):
    """戻り値は（未確認の一覧 [(id, キー, 見出し)]，問題の一覧）"""
    ack, todo, errors, done = load_ack(), [], [], []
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
        done += [(sid, k, t) for k, t in items.items() if relevant(sid, t) and k in ack]
    changed, berr = changed_bodies(done, ack, fetch)
    return todo + changed, errors + berr


def report(todo, errors):
    return [f"要手動: {e}" for e in errors] + [f"要手動: {sid}: {t}\n  キー: {k}" for sid, k, t in todo]


def save_ack(ack):
    with open(ACK_PATH, "w", encoding="utf-8") as f:
        json.dump(ack, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")


def listed(fetch=watch.fetch):
    """今掲載されているお知らせ {キー: (区分, 見出し)}"""
    out = {}
    for sid, url, kind in PAGES:
        page = watch.strip_comments(fetch(url)[2].decode("utf-8", "replace"))
        out.update({k: (sid, t) for k, t in (parse_list if kind == "list" else parse_table)(page, url).items()})
    return out


def main(argv):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd")
    a = sub.add_parser("ack")
    a.add_argument("key")
    a.add_argument("--note", required=True, help="データへの反映の要否と理由")
    sub.add_parser("baseline")
    args = ap.parse_args(argv)
    if args.cmd == "baseline":
        ack, n = load_ack(), 0
        for k, (sid, t) in listed().items():
            if k in ack and "-" not in ack[k].get("body", "") and relevant(sid, t) and SERVICE.search(t):
                ack[k]["body"] = body_value(k, watch.fetch)
                n += 1
        save_ack(ack)
        print(f"本文の値を記録した: {n} 件")
        return 0
    if args.cmd == "ack":
        ack = load_ack()
        now = listed()
        if args.key not in now:
            print("このキーのお知らせは掲載されていない（キーは notices.py の出力の「キー:」の後の全体）")
            return 2
        rec = {"note": args.note, "at": datetime.date.today().isoformat()}
        if SERVICE.search(now[args.key][1]) and "（見出しを読めない）" not in args.key:
            rec["body"] = body_value(args.key, watch.fetch)
        ack[args.key] = rec
        save_ack(ack)
        return 0
    lines = report(*scan())
    print("\n".join(lines) or "未確認のお知らせはありません．")
    return 10 if lines else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
