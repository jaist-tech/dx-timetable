"""公開中の連絡のフォームから entry の番号を読み取り，public/js/report.js の REPORT_FORM_ENTRY に書く

    python3 tools/report-form/sync_form.py          # 読み取った番号と検査の結果を表示する（書き込まない）
    python3 tools/report-form/sync_form.py --write  # report.js に書き込む

フォームの回答のページ（ログイン不要）に埋め込まれた項目の一覧（FB_PUBLIC_LOAD_DATA_）を読む．
Apps Script の実行ログを貼る手間をなくすため．あわせて，路線が選択式で時刻表一覧の路線を全て含むか，
日付がカレンダー（日付の項目）かを検査し，違えば終了コード 1 を返す．
"""
import argparse
import json
import os
import re
import sys
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from test_routes import ROOT, timetable_routes  # noqa: E402

REPORT_JS = os.path.join(ROOT, "public", "js", "report.js")
GS = os.path.join(ROOT, "tools", "report-form", "create_form.gs")
TYPE_CHOICE, TYPE_LIST, TYPE_DATE = 2, 3, 9  # FB_PUBLIC_LOAD_DATA_ の項目の種類（2 ラジオボタン，3 プルダウン，9 日付）
# 事前入力する項目（report.js の REPORT_FORM_ENTRY の名前: フォームの題の候補）．目的と URL は 2026-12-12 の連絡のフォームで加えた
TITLES = {"purpose": ["目的"], "url": ["開いていたページの URL"], "route": ["路線"],
          "date": ["時刻表の日付", "表示していた日付"], "data": ["データ"]}


TYPE_PAGE = 8  # ページ区切り


def form_data(url):
    """回答のページに埋め込まれた項目の一覧（ページ区切りを含む，並びのまま）"""
    req = urllib.request.Request(url, headers={"User-Agent": "report-form-sync"})
    html = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
    m = re.search(r"FB_PUBLIC_LOAD_DATA_ = (.*?);</script>", html, re.S)
    if not m:
        raise SystemExit(f"フォームの項目を読めない（公開されていないか，ページの形が変わった）: {url}")
    return json.loads(m.group(1))[1][1]


def pages(raw):
    """{ページの題（1 ページ目は ''）: [項目の題]}"""
    out, cur = {"": []}, ""
    for it in raw:
        if it[3] == TYPE_PAGE:
            cur = it[1]
            out[cur] = []
        else:
            out[cur].append(it[1])
    return out


def form_items(raw):
    """項目を {題: (種類, entry の番号, 選択肢)} で返す"""
    items = {}
    for it in raw:
        if not it[4]:
            continue  # 見出し・説明など回答の無い項目
        entry = it[4][0]
        choices = [c[0] for c in (entry[1] or [])] if len(entry) > 1 else []
        items[it[1]] = (it[3], entry[0], choices)
    return items


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--write", action="store_true", help="report.js に書き込む")
    args = ap.parse_args()

    js = open(REPORT_JS, encoding="utf-8").read()
    url = re.search(r"REPORT_FORM_URL = '([^']+)'", js).group(1)
    raw = form_data(url)
    items = form_items(raw)
    # 1 ページ目は目的だけ．URL は時刻表の誤りとバグ報告のページにだけ置く（2026-12-12 のユーザーの指示）
    pg = pages(raw)
    if pg[""] != ["目的"]:
        problems_first = [f"1 ページ目に目的のほかの項目がある: {pg['']}（Apps Script の updateContactForm を実行する）"]
    else:
        problems_first = []
    url_pages = sorted(t for t, its in pg.items() for i in its if "URL" in i)
    if url_pages != ["バグ報告", "時刻表の誤り"]:
        problems_first.append(f"URL の項目のあるページが時刻表の誤りとバグ報告でない: {url_pages}")

    entries, problems = {}, problems_first
    for key, titles in TITLES.items():
        title = next((t for t in titles if t in items), None)
        if title is None:
            problems.append(f"項目「{'」「'.join(titles)}」が無い")
            continue
        kind, entry, choices = items[title]
        entries[key] = f"entry.{entry}"
        print(f"{key}: {title} → entry.{entry}（種類 {kind}）")
        if key == "route":
            missing = [r for r in timetable_routes() if r not in choices]
            if kind != TYPE_LIST:
                problems.append("路線が選択式でない（Apps Script の updateContactForm を実行する）")
            elif missing:
                problems.append(f"路線の選択肢に無い路線: {missing}（ROUTES に追加して updateContactForm を実行する）")
        if key == "purpose":
            want = re.findall(r"'([^']+)'", re.search(r"const PURPOSES = \[(.*?)\];", open(GS, encoding="utf-8").read(), re.S).group(1))
            if kind != TYPE_CHOICE or choices != want:
                problems.append(f"目的の選択肢が create_form.gs の PURPOSES と違う（{choices}．Apps Script の updateContactForm を実行する）")
        if key == "date" and kind != TYPE_DATE:
            problems.append("日付がカレンダーでない（Apps Script の updateContactForm を実行する）")

    if len(entries) == len(TITLES):
        line = "var REPORT_FORM_ENTRY = { " + ", ".join(f"{k}: '{v}'" for k, v in entries.items()) + " };"
        new = re.sub(r"var REPORT_FORM_ENTRY = \{[^}]*\};", line, js)
        if new == js:
            print("report.js の番号は今のフォームと同じ")
        elif args.write:
            open(REPORT_JS, "w", encoding="utf-8").write(new)
            print("report.js に書き込んだ: " + line)
        else:
            print("report.js と違う（--write で書き込む）: " + line)

    for p in problems:
        print("問題: " + p)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
