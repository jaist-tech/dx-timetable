"""変更履歴（public/data/changelog.json）の検査と，時刻表の項目の文の試験

    python3 -m unittest discover -s tools/changelog -p 'test_*.py'
"""
import copy
import unittest

import changelog as c

MANIFEST = {
    'regular': {
        'shuttle_komatsu': [{'file': 'shuttle_komatsu_2026-12-01_2026-12-31.json', 'valid_from': '2026-12-01', 'valid_until': '2026-12-31'}],
        'limo_komatsu': [{'file': 'limo_komatsu_2026-12-01_2026-12-24.json', 'valid_from': '2026-12-01', 'valid_until': '2026-12-24'},
                         {'file': 'limo_komatsu_2026-12-25_2027-01-10.json', 'valid_from': '2026-12-25', 'valid_until': '2027-01-10'}],
        'ir_ishikawa': [{'file': 'ir_ishikawa_2027-03-14_null.json', 'valid_from': '2027-03-14', 'valid_until': None}],
        'nomi_junkan_negami': [{'file': 'nomi_junkan_negami_2027-03-14_null.json', 'valid_from': '2027-03-14', 'valid_until': None}],
        'nomi_junkan_terai': [{'file': 'nomi_junkan_terai_2027-03-14_null.json', 'valid_from': '2027-03-14', 'valid_until': None}],
    },
    'special': {
        'shuttle_tsurugi': [{'file': 'shuttle_tsurugi_2026-12-26_2027-01-04.json', 'label_ja': '年末年始ダイヤ', 'label_en': 'New Year Holidays',
                             'apply_periods': [{'from': '2026-12-26', 'until': '2026-12-31'}, {'from': '2027-01-04', 'until': '2027-01-04'}]},
                            {'fallback_to': 'weekday', 'apply_periods': [{'from': '2026-12-28', 'until': '2026-12-28'}]}],
    },
}
ALL = sorted(c.manifest_files(MANIFEST))


def log(*entries):
    return {'entries': [dict(e) for e in entries]}


APP = {'date': '2026-12-01', 'kind': 'app', 'ja': '機能を追加しました。', 'en': 'Added a feature.'}


class Check(unittest.TestCase):
    def test_repository_changelog_is_valid(self):
        errs, _ = c.check(c.load('changelog.json'), c.load('manifest.json'))
        self.assertEqual(errs, [])

    def test_missing_unknown_order_kind(self):
        tt = {'date': '2026-12-05', 'kind': 'timetable', 'ja': 'あ', 'en': 'a', 'files': ALL[:-1] + ['regular/none.json']}
        errs, missing = c.check(log(APP, tt, dict(APP, kind='other', en='')), MANIFEST)
        self.assertEqual(missing, ALL[-1:])
        text = '\n'.join(errs)
        for want in ('新しい順でない', 'none.json が manifest に無い', '種類が', 'en の文が無い', '載っていない時刻表のファイル'):
            self.assertIn(want, text)

    def test_fix_wording_needs_bugfix_flag(self):
        tt = {'date': '2026-11-30', 'kind': 'timetable', 'ja': 'あ', 'en': 'a', 'files': ALL}
        fixed = dict(APP, ja='画面の文の句読点を統一し、案内を見直しました。')
        errs, _ = c.check(log(fixed, tt), MANIFEST)
        self.assertTrue(any('bugfix の印が無い' in e for e in errs))
        errs, _ = c.check(log(dict(fixed, bugfix=True), tt), MANIFEST)
        self.assertEqual(errs, [])
        # 名詞の「誤り」（報告フォームの説明）は直した書き方ではない
        errs, _ = c.check(log(dict(APP, ja='時刻表の誤りを報告するフォームへのリンクを追加しました。'), tt), MANIFEST)
        self.assertEqual(errs, [])

    def test_file_less_entry_is_not_required(self):
        # ファイルの無い項目（平日扱いの日）は変更履歴に載せなくてよい
        self.assertNotIn(None, ALL)
        self.assertEqual(len(ALL), 7)


class Draft(unittest.TestCase):
    def test_text(self):
        d = c.draft(ALL, MANIFEST)
        self.assertEqual(d['ja'], 'IR いしかわ鉄道（3/14〜）・小松空港連絡バス（12/1〜12/24、12/25〜1/10）・JAIST シャトル小松線（12 月）'
                         '・JAIST シャトル鶴来線の年末年始ダイヤ（12/26〜12/31、1/4）・のみバス（2 路線）の時刻表を追加しました。')
        self.assertEqual(d['en'], 'Added timetables: IR Ishikawa Railway (Mar 14 onward); Komatsu Airport Shuttle (Dec 1–24, Dec 25–Jan 10); '
                         'JAIST Shuttle Komatsu Line (December); JAIST Shuttle Tsurugi Line New Year Holidays (Dec 26–31, Jan 4); Nomibus (2 routes).')

    def test_add_missing(self):
        l = log(APP)
        e = c.add_missing(l, MANIFEST, '2026-12-15')
        self.assertEqual((l['entries'][0], e['files'], e['date'], e['kind']), (e, ALL, '2026-12-15', 'timetable'))
        self.assertEqual(c.check(l, MANIFEST)[0], [])
        before = copy.deepcopy(l)
        self.assertIsNone(c.add_missing(l, MANIFEST, '2026-12-16'))
        self.assertEqual(l, before)


if __name__ == '__main__':
    unittest.main()
