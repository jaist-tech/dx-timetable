"""小松空港連絡バスのパーサーの，空港発の便の読み取りの試験

    uv run --with pdfplumber --with pandas python -m unittest discover -s tools/parsers -p 'test_*.py'

2026-12-25〜2027-01-31 の PDF で，沖縄 JTA036（13:35 着）の行の「札幌ANA1174接続便をご利用ください。」を
自分のバスがある行として読み，札幌 ANA1174（13:35 着）の行と同じ 13:50 発のバスを 2 便にしていた．
"""
import os
import sys
import unittest

import pandas as pd

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import limo_komatsu as lk  # noqa: E402


def table(rows):
    """col0=発地, col1=便名, col2=印, col3=到着時刻, col4=バス情報, col5=自動運転バス"""
    return pd.DataFrame(rows)


class FromAirportTest(unittest.TestCase):
    def times(self, rows):
        return [t["times"] for t in lk.extract_from_airport(table(rows), "")]

    def test_row_pointing_to_another_flight_has_no_own_bus(self):
        rows = [
            ["沖縄", "JTA036", "", "13:35", "札幌ANA1174接続便をご利用ください。", ""],
            ["札幌", "ANA1174", "", "13:35", "〇", "14:05"],
        ]
        self.assertEqual(self.times(rows), [["13:50", "14:02"], ["14:05", "14:17"]])

    def test_other_connection_row_keeps_only_auto_bus(self):
        rows = [["台北", "BR158", "", "10:25", "他の接続バスをご利用ください", "11:20"]]
        self.assertEqual(self.times(rows), [["11:20", "11:32"]])

    def test_suspended_flight_row_has_no_bus(self):
        """2026-10-25 からの PDF で，運休中の上海 MU557（12:35 着）の行から 12:50 発のバスを作っていた"""
        rows = [
            ["□上海", "MU557", "", "12:35", "ウィンター期間中、運休", ""],
            ["福岡", "ANA1234", "", "12:25", "※", ""],
        ]
        self.assertEqual(self.times(rows), [["12:40", "12:52"]])

    def test_joint_rows_make_one_bus_after_both_arrivals(self):
        """「※」と下の結合セルの行は 1 台（遅い方の到着 12:30 の 15 分後）．以前は 12:40 と 12:45 の 2 便にしていた"""
        rows = [
            ["福岡", "ANA1234", "", "12:25", "※", ""],
            ["※②沖縄", "JTA036", "", "12:30", None, ""],
            ["札幌", "ANA1174", "", "13:35", "〇", "14:05"],
        ]
        self.assertEqual(self.times(rows), [["12:45", "12:57"], ["13:50", "14:02"], ["14:05", "14:17"]])

    def test_unknown_bus_info_stops(self):
        """分類表に無い文字は便を作らずに止める（既定は拒否）"""
        rows = [["東京", "JAL999", "", "9:00", "12/28のみ運行", ""]]
        with self.assertRaises(ValueError):
            self.times(rows)

    def test_merged_cell_without_joint_stops(self):
        rows = [["東京", "JAL999", "", "9:00", None, ""]]
        with self.assertRaises(ValueError):
            self.times(rows)

    def test_normal_rows_are_kept(self):
        rows = [
            ["東京", "JAL185", "", "10:25", "〇", ""],
            ["東京", "ANA753", "", "10:45", "〇", ""],
        ]
        self.assertEqual(self.times(rows), [["10:40", "10:52"], ["11:00", "11:12"]])


if __name__ == "__main__":
    unittest.main()
