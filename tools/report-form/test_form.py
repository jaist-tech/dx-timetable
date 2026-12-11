"""連絡のフォーム（create_form.gs）の試験（説明のリンク名，目的の選択肢，除いた項目）

    python3 -m unittest discover -s tools/report-form -p 'test_*.py'

時刻表一覧の「誤りを報告」は，目的と開いていたページの URL をフォームに事前入力する．
路線・時刻表の日付・正しい情報の根拠・データの項目は 2026-12-12 のユーザーの指示で除いた．
"""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def gs_consts():
    """create_form.gs の文字の定数（'…' か，'…' を + でつないだもの・配列を join したもの）を {名前: 文字} で返す"""
    gs = read("tools/report-form/create_form.gs")
    out = {}
    for name, body in re.findall(r"const (\w+) = (.*?);\n", gs, re.S):
        parts = re.findall(r"'([^']*)'", body)
        if parts and not body.lstrip().startswith("FormApp"):
            out[name] = ("\n" if ".join(" in body else "").join(parts)
    return out


REMOVED = re.findall(r"'([^']+)'", re.search(r"const REMOVED_TITLES = \[(.*?)\];", read("tools/report-form/create_form.gs"), re.S).group(1))


def i18n_ja_values():
    i18n = read("public/js/i18n.js") + read("public/js/route-common.js")
    return set(re.findall(r"':\s*'([^']*)'", i18n))


class FormHelp(unittest.TestCase):
    """項目の説明は，フォームを開くリンクを画面の表示名（「誤りを報告」など）で示す（2026-12-12．「アプリから開いた場合」では場所が分からないと指摘された）"""

    def test_link_names_exist_on_screen(self):
        c = gs_consts()
        self.assertIn("「誤りを報告」", c["URL_HELP"])
        ja = i18n_ja_values()
        for name, text in c.items():
            self.assertNotIn("アプリから開いた", text, name)
            # 「…」から・「…」など〜から の形はリンクの表示名．画面の訳の表に無ければ，利用者が見つけられない
            links = re.findall(r"「([^」]+)」(?:など[^「．]*?)?から", text)
            self.assertEqual([q for q in links if q not in ja], [], f"{name} のリンクの表示名が画面に無い")


class Purposes(unittest.TestCase):
    """目的の選択肢（PURPOSES）と，アプリが事前入力する目的（timetable.html の purpose）が一致する"""

    def test_prefilled_purpose_is_a_choice(self):
        purposes = re.findall(r"'([^']+)'", re.search(r"const PURPOSES = \[(.*?)\];", read("tools/report-form/create_form.gs"), re.S).group(1))
        self.assertEqual(purposes, ["時刻表の誤り", "バグ報告", "本サービスに関するご要望", "本サービスに関するご意見・ご感想", "その他"])
        used = re.findall(r"purpose: '([^']+)'", read("public/timetable.html"))
        self.assertTrue(used)
        self.assertEqual([u for u in used if u not in purposes], [])


class Pages(unittest.TestCase):
    """目的ごとに別のページへ分岐する（ご要望・ご意見・ご感想・その他も別々．2026-12-12 のユーザーの指示）"""

    def test_each_purpose_has_its_own_page(self):
        gs = read("tools/report-form/create_form.gs")
        nav = re.findall(r"purpose\.createChoice\(PURPOSES\[(\d)\], (\w+)\)", gs)
        self.assertEqual([int(i) for i, _ in nav], [0, 1, 2, 3, 4])
        self.assertEqual(len({p for _, p in nav}), 5, nav)
        c = gs_consts()
        notes = [c[k] for k in ("REQUEST_NOTE", "OPINION_NOTE", "OTHER_NOTE")]
        self.assertEqual(len(set(notes)), 3)


class Removed(unittest.TestCase):
    """除いた項目は，フォームを作る処理にもアプリの事前入力にも残さない"""

    def test_removed_items_are_not_built_or_prefilled(self):
        self.assertEqual(REMOVED, ["路線", "時刻表の日付", "表示していた日付", "正しい情報の根拠", "データ", "バグのあったページの URL"])
        gs = read("tools/report-form/create_form.gs")
        for t in REMOVED:
            self.assertNotIn(f"ensure_(form, '{t}'", gs)
        js = read("public/js/report.js")
        self.assertRegex(js, r"var REPORT_FORM_ENTRY = \{ purpose: 'entry\.\d+', url: 'entry\.\d+' \};")


if __name__ == "__main__":
    unittest.main()
