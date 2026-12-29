"""元資料との照合（source_gate.py）の試験

    uv run --with pdfplumber python -m unittest tools/watch/test_source_gate.py

2026-10-25 からの空港バスの PDF で，運休中の上海 MU557 の行から 12:50 発を作っていた誤りと，
「※」の 2 便を 2 台と数えていた誤りを，AI の書き起こしとの照合で止められることを，書き起こしの固定の値で確かめる．
"""
import copy
import os
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import source_gate as sg  # noqa: E402

TRANSCRIPT = {"routes": [{"id": "from_airport", "schedules": {
    "weekday": [["11:45", "11:57"], ["12:45", "12:57"], ["13:50", "14:02"]]}}],
    "service_notes": [], "uncertain": []}


def payload(trips):
    return {"meta": {}, "routes": [{"id": "from_airport", "stops": ["小松空港", "小松駅"], "schedules": {"weekday": trips}}]}


class Compare(unittest.TestCase):
    def test_same_trips_pass(self):
        self.assertEqual(sg.compare(payload([["11:45", "11:57"], ["12:45", "12:57"], ["13:50", "14:02"]]), TRANSCRIPT), [])

    def test_trip_from_suspended_flight_is_caught(self):
        p = payload([["11:45", "11:57"], ["12:45", "12:57"], ["12:50", "13:02"], ["13:50", "14:02"]])
        self.assertTrue(sg.compare(p, TRANSCRIPT))

    def test_joint_bus_counted_twice_is_caught(self):
        p = payload([["11:45", "11:57"], ["12:40", "12:52"], ["12:45", "12:57"], ["13:50", "14:02"]])
        self.assertTrue(sg.compare(p, TRANSCRIPT))

    def test_missing_trip_and_changed_time_are_caught(self):
        self.assertTrue(sg.compare(payload([["11:45", "11:57"], ["13:50", "14:02"]]), TRANSCRIPT))
        self.assertTrue(sg.compare(payload([["11:45", "11:57"], ["12:45", "12:57"], ["13:55", "14:07"]]), TRANSCRIPT))

    def test_missing_day_key_is_caught(self):
        t = copy.deepcopy(TRANSCRIPT)
        t["routes"][0]["schedules"] = {"weekend": t["routes"][0]["schedules"]["weekday"]}
        self.assertTrue(sg.compare(payload(TRANSCRIPT["routes"][0]["schedules"]["weekday"]), t))

    def test_route_and_day_missing_in_parse_are_caught(self):
        t = copy.deepcopy(TRANSCRIPT)
        trips = t["routes"][0]["schedules"]["weekday"]
        t["routes"][0]["schedules"]["weekend"] = trips
        self.assertTrue(sg.compare(payload(trips), t))
        t = copy.deepcopy(TRANSCRIPT)
        t["routes"].append({"id": "to_airport", "schedules": {"weekday": trips}})
        self.assertTrue(sg.compare(payload(trips), t))

    def test_derived_stops_are_not_compared(self):
        p = {"meta": {}, "derived_fields": [{"field": "routes[*].schedules.default[*][1..2]"}],
             "routes": [{"id": "x", "stops": list("abcd"), "schedules": {"default": [["8:00", "8:01", "8:03", "8:10"]]}}]}
        t = lambda last: {"routes": [{"id": "x", "schedules": {"default": [["8:00", "", "", last]]}}]}  # noqa: E731
        self.assertEqual(sg.compare(p, t("8:10")), [])
        self.assertTrue(sg.compare(p, t("8:11")))

    def test_zero_padding_is_ignored(self):
        self.assertEqual(sg.compare(payload([["11:45", "11:57"], ["12:45", "12:57"], ["13:50", "14:02"]]),
                                    {"routes": [{"id": "from_airport", "schedules": {"weekday": [
                                        ["11:45", "11:57"], ["12:45", "12:57"], ["13:50", "14:02"]]}}]}), [])


class Residual(unittest.TestCase):
    def test_times_and_spaces_are_removed(self):
        self.assertEqual(sg.residual("□上海 MU557 12:35 ウィンター期間中、運休"), "□上海MU55712:35ウィンター期間中、運休")
        self.assertEqual(sg.residual("□上海 MU557 12:35"), "□上海MU#")

    def test_removed_condition_is_reported(self):
        known = {"seg": {"12月1日は運休": {"source": ["a.pdf"]}, "別の資料の運休": {"source": ["b.pdf"]}}}
        with mock.patch.object(sg, "load_known", return_value=known), mock.patch.object(sg, "residual_lines", return_value=[]):
            self.assertEqual(sg.removed_conditions("seg", ["/x/0123456789ab_a.pdf"]), ["12月1日は運休"])

    def test_removed_condition_is_forgotten_after_approval(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(sg, "KNOWN_TEXT", os.path.join(d, "k.json")):
            for lines in (["12月1日は運休"], []):
                with mock.patch.object(sg, "residual_lines", return_value=lines):
                    sg.approve_text("seg", ["a.pdf"])
            with mock.patch.object(sg, "residual_lines", return_value=["12月1日は運休"]):
                self.assertEqual(sg.unknown_lines("seg", ["a.pdf"]), ["12月1日は運休"])

    def test_minutes_are_kept(self):
        self.assertNotEqual(sg.residual("小松駅まで約12分"), sg.residual("小松駅まで約15分"))

    def test_date_of_condition_is_kept(self):
        self.assertNotEqual(sg.residual("12月1日(火)全便運休"), sg.residual("12月8日(火)全便運休"))

    def test_number_only_line_is_empty(self):
        self.assertEqual(sg.residual("8:00 8:01 8:02 310"), "")


class Skeleton(unittest.TestCase):
    def test_skeleton_has_no_times(self):
        sk = sg.skeleton(payload([["12:50", "13:02"]]))
        self.assertNotIn("12:50", str(sk))


class AiOff(unittest.TestCase):
    def test_ai_off_holds(self):
        os.environ["SOURCE_GATE_AI"] = "0"
        try:
            problems, _ = sg.ai_check("limo_komatsu", [], payload([]))
        finally:
            del os.environ["SOURCE_GATE_AI"]
        self.assertTrue(problems)


if __name__ == "__main__":
    unittest.main()
