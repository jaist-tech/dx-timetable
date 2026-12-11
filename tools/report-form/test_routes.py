"""連絡のフォームの試験（路線の選択肢が時刻表一覧の路線を全て含むか，説明のリンク名，目的の選択肢）

    python3 -m unittest discover -s tools/report-form -p 'test_*.py'

時刻表一覧の「誤りを報告」は路線の日本語名をフォームに事前入力する．選択肢に無い名前は選ばれないため，
路線を追加したら create_form.gs の ROUTES にも追加し，updateContactForm を実行する．
"""
import os
import re
import unittest

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")


def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def form_routes():
    block = re.search(r"const ROUTES = \[(.*?)\];", read("tools/report-form/create_form.gs"), re.S).group(1)
    return re.findall(r"'([^']+)'", block)


def timetable_routes():
    """timetable.html の JSON_FILES の i18nKey を，i18n.js の日本語の表で名前にする"""
    keys = re.findall(r"i18nKey: '([^']+)'", read("public/timetable.html"))
    i18n = read("public/js/i18n.js")
    ja = i18n[i18n.index("  ja: {"):i18n.index("  en: {")]
    names = dict(re.findall(r"'([^']+)':\s*'([^']*)'", ja))
    return [names[k] for k in keys]


class FormRoutes(unittest.TestCase):
    def test_all_timetable_routes_are_choices(self):
        routes = timetable_routes()
        self.assertGreater(len(routes), 10)
        self.assertEqual([r for r in routes if r not in form_routes()], [])

    def test_choices_are_unique(self):
        self.assertEqual(len(form_routes()), len(set(form_routes())))


def gs_consts():
    """create_form.gs の文字の定数（'…' か，'…' を + でつないだもの・配列を join したもの）を {名前: 文字} で返す"""
    gs = read("tools/report-form/create_form.gs")
    out = {}
    for name, body in re.findall(r"const (\w+) = (.*?);\n", gs, re.S):
        parts = re.findall(r"'([^']*)'", body)
        if parts and not body.lstrip().startswith("FormApp"):
            out[name] = ("\n" if ".join(" in body else "").join(parts)
    return out


def i18n_ja_values():
    i18n = read("public/js/i18n.js") + read("public/js/route-common.js")
    return set(re.findall(r"':\s*'([^']*)'", i18n))


class FormHelp(unittest.TestCase):
    """項目の説明は，フォームを開くリンクを画面の表示名（「誤りを報告」など）で示す（2026-12-12．「アプリから開いた場合」では場所が分からないと指摘された）"""

    def test_link_names_exist_on_screen(self):
        c = gs_consts()
        self.assertIn("「誤りを報告」", c["ROUTE_HELP"])
        self.assertIn("「誤りを報告」", c["DATA_HELP"])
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


if __name__ == "__main__":
    unittest.main()
