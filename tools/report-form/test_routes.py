"""報告のフォームの路線の選択肢が，時刻表一覧の路線（日本語名）を全て含むかの試験

    python3 -m unittest discover -s tools/report-form -p 'test_*.py'

時刻表一覧の「誤りを報告」は路線の日本語名をフォームに事前入力する．選択肢に無い名前は選ばれないため，
路線を追加したら create_form.gs の ROUTES にも追加し，updateReportForm を実行する．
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


if __name__ == "__main__":
    unittest.main()
