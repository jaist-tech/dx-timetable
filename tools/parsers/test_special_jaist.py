"""JAIST シャトルの特別ダイヤのパーサーの試験（年末年始・GW・夏季）

    uv run --with pdfplumber --with pandas python -m unittest discover -s tools/parsers -p 'test_*.py'

2026 年の年末年始の PDF で，次の 3 点を読めていなかった．
- 見出し「12月28日から1月4日までの期間は」に年が無く，適用日が空になった．
- 「全 便 運 休」の日（1/1・1/2）を表す形が無く，通常の便が出ていた．
- 鶴来線の表は 1 つのセルに全便の時刻が改行で入っており，1 便しか読めなかった．
"""
import json
import os
import sys
import unittest
from datetime import date

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", ".."))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(ROOT, "tools", "admin"))
import special_jaist as sj  # noqa: E402

DATA = os.path.join(ROOT, "tools", "data")
SPECIAL = os.path.join(ROOT, "public", "data", "special")

WINTER_TEXT = """JAIST Shuttle 小松線の運行について
１２月２８日から１月４日までの期間は 下記の運行となります。
１２月 ２８日 （月） 通 常 運 行 Dec 28 (Mon) Regular weekday schedule
２９日 （火） 特 別 ダ イ ヤ 運 行 29 (Tue) Special holiday schedule
３０日 （水） 特 別 ダ イ ヤ 運 行
３１日 （木） 特 別 ダ イ ヤ 運 行
１月 １日 （金） 全 便 運 休 Jan 1 (Fri) No shuttle Service
２日 （土） 全 便 運 休
３日 （日） 特 別 ダ イ ヤ 運 行
４日 （月） 通 常 運 行
１２月２９日～３１日、１月３日の小松線特別ダイヤ運行表
"""


class YearEndTextTest(unittest.TestCase):
    def test_year_from_reference_date_and_rollover(self):
        sp, su = sj._daily_table_dates(WINTER_TEXT, ref_date=date(2026, 11, 13))
        self.assertEqual(sp, [date(2026, 12, 29), date(2026, 12, 30), date(2026, 12, 31), date(2027, 1, 3)])
        self.assertEqual(su, [date(2027, 1, 1), date(2027, 1, 2)])

    def test_year_written_in_text_wins(self):
        text = WINTER_TEXT + "December.29,2026～January.3,2027\n"
        sp, _ = sj._daily_table_dates(text, ref_date=date(2030, 6, 1))
        self.assertEqual(sp[0], date(2026, 12, 29))

    def test_reference_date_in_january_keeps_december_of_previous_year(self):
        sp, su = sj._daily_table_dates(WINTER_TEXT, ref_date=date(2027, 1, 2))
        self.assertEqual(sp[0], date(2026, 12, 29))
        self.assertEqual(su[0], date(2027, 1, 1))

    def test_suspension_days_are_not_filled_by_header_period(self):
        periods = sj._extract_apply_periods(WINTER_TEXT, ref_date=date(2026, 11, 13))
        self.assertEqual(periods, [{"from": "2026-12-29", "until": "2026-12-31"},
                                   {"from": "2027-01-03", "until": "2027-01-03"}])


class ColumnTimesTest(unittest.TestCase):
    def test_multiline_cells_and_one_trip_per_row_give_the_same_columns(self):
        stacked = [["9:20\n9:55", "9:33\n10:08"]]
        rows = [["9:20", "9:33"], ["9:55", "10:08"], ["―", "―"]]
        self.assertEqual(sj._column_times(stacked, 2), sj._column_times(rows, 2))

    def test_missing_arrival_stops_reading(self):
        with self.assertRaises(ValueError):
            sj._check_pairs("JAIST発→鶴来駅着", ["9:20", "9:55"], ["9:33"])
        with self.assertRaises(ValueError):
            sj._check_pairs("JAIST発→鶴来駅着", ["9:20"], ["9:10"])


def pdf(name):
    path = os.path.join(DATA, name)
    return path if os.path.exists(path) else None


class YearEnd2026PdfTest(unittest.TestCase):
    """2026 年の年末年始の公式 PDF（tools/data に保存）"""

    def check(self, name, seg, n_out, n_in, first_out, last_out):
        path = pdf(name)
        if not path:
            self.skipTest(f"{name} が無い")
        special, suspension = sj.parse_special_all(path, seg, ref_date=date(2026, 12, 23))
        self.assertEqual(special["meta"]["apply_periods"],
                         [{"from": "2026-12-29", "until": "2026-12-31"}, {"from": "2027-01-03", "until": "2027-01-03"}])
        out, inb = (r["schedules"]["default"] for r in special["routes"])
        self.assertEqual((len(out), len(inb)), (n_out, n_in))
        self.assertEqual((out[0][0], out[-1][0]), (first_out, last_out))
        self.assertTrue(suspension["meta"]["suspended"])
        self.assertEqual(suspension["meta"]["apply_periods"], [{"from": "2027-01-01", "until": "2027-01-02"}])
        self.assertEqual([len(r["schedules"]["default"]) for r in suspension["routes"]], [0, 0])

    def test_komatsu(self):
        self.check("shuttle_komatsu-winter-2026.pdf", "shuttle_komatsu", 6, 6, "9:00", "17:25")

    def test_tsurugi(self):
        self.check("shuttle_turugi-winter-2026.pdf", "shuttle_tsurugi", 11, 11, "9:20", "18:32")


class EarlierSpecialPdfTest(unittest.TestCase):
    """GW・夏季の PDF の読み取り結果が，公開中のデータと変わらない"""

    CASES = [
        ("shuttle_komatsu-summer.pdf", "shuttle_komatsu", "shuttle_komatsu_2026-08-08_2026-08-15.json"),
        ("shuttle_turugi-summer.pdf", "shuttle_tsurugi", "shuttle_tsurugi_2026-08-08_2026-08-15.json"),
        ("5月連休小松線特別ダイヤ（別紙２）.pdf", "shuttle_komatsu", "shuttle_komatsu_2026-05-02_2026-05-06.json"),
        ("5月連休鶴来線特別ダイヤ（別紙１） (1).pdf", "shuttle_tsurugi", "shuttle_tsurugi_2026-05-02_2026-05-06.json"),
    ]

    def test_same_as_published(self):
        for name, seg, published in self.CASES:
            with self.subTest(name=name):
                path = pdf(name)
                if not path:
                    self.skipTest(f"{name} が無い")
                with open(os.path.join(SPECIAL, published), encoding="utf-8") as f:
                    old = json.load(f)
                out = sj.parse_special_all(path, seg)
                self.assertEqual(len(out), 1)  # 運休の日は無い
                self.assertEqual(out[0]["routes"], old["routes"])
                self.assertEqual(out[0]["meta"]["apply_periods"], old["meta"]["apply_periods"])


class SuspensionCheckTest(unittest.TestCase):
    """0 便の特別ダイヤは，運休の印があるときだけ検査を通る"""

    def payload(self, trips, suspended):
        meta = {"apply_periods": [{"from": "2027-01-01", "until": "2027-01-02"}],
                "schedule_key": "komatsu_test_no_service", "label_ja": "全便運休"}
        if suspended:
            meta["suspended"] = True
        return {"segment": "shuttle_komatsu", "kind": "special", "meta": meta,
                "routes": [{"id": "komatsu_outbound", "stops": ["JAIST", "小松駅"], "schedules": {"default": trips}}]}

    def errors(self, pl):
        import check_commit
        return [e["msg"] for e in check_commit.check_payload(pl, {"regular": {}, "special": {}})["errors"]]

    def test_zero_trips_need_suspended_flag(self):
        self.assertTrue(any("0 件" in m for m in self.errors(self.payload([], False))))
        self.assertEqual(self.errors(self.payload([], True)), [])

    def test_suspended_must_have_no_trips(self):
        self.assertTrue(any("全便運休" in m for m in self.errors(self.payload([["9:00", "9:35"]], True))))


if __name__ == "__main__":
    unittest.main()
