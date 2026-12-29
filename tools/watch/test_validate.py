"""validate.py の試験（過去の正しいデータで通り，壊したデータで落ちること）

    python3 -m unittest discover -s tools/watch -p 'test_*.py'
"""
import copy
import json
import os
import subprocess
import tempfile
import unittest

import validate

REG = os.path.join(validate.DATA, "regular")


def load(name):
    with open(os.path.join(REG, name), encoding="utf-8") as f:
        return json.load(f)


class PastData(unittest.TestCase):
    def test_all_existing_files_pass(self):
        with open(os.path.join(validate.DATA, "manifest.json"), encoding="utf-8") as f:
            manifest = json.load(f)
        for n in sorted(os.listdir(REG)):
            if n.endswith(".json"):
                self.assertEqual(validate.check_file(os.path.join(REG, n), manifest), [], n)

    def test_manifest_has_no_errors(self):
        with open(os.path.join(validate.DATA, "manifest.json"), encoding="utf-8") as f:
            errs, _ = validate.check_manifest(json.load(f))
        self.assertEqual(errs, [])


class Broken(unittest.TestCase):
    def setUp(self):
        self.doc = load("ishikawa_line_2026-04-01_null.json")
        self.prev = copy.deepcopy(self.doc)

    def fails(self, key):
        errs = validate.check_doc(self.doc, self.prev)
        self.assertTrue(any(key in e for e in errs), (key, errs))

    def test_baseline_passes(self):
        self.assertEqual(validate.check_doc(self.doc, self.prev), [])

    def test_trip_length_mismatch(self):
        self.doc["routes"][0]["schedules"]["weekday"][3].pop()
        self.fails("停留所の数")

    def test_time_not_monotonic(self):
        t = self.doc["routes"][0]["schedules"]["weekday"][2]
        t[1], t[2] = "9:59", "5:01"
        self.fails("単調増加")

    def test_bad_time_format(self):
        self.doc["routes"][0]["schedules"]["weekday"][0][0] = "5-45"
        self.fails("書式")

    def test_trip_count_halved(self):
        sch = self.doc["routes"][0]["schedules"]
        sch["weekday"] = sch["weekday"][:10]
        self.fails("極端")

    def test_trip_with_single_time(self):
        trip = self.doc["routes"][0]["schedules"]["weekday"][0]
        trip[1:] = [""] * (len(trip) - 1)
        self.fails("時刻が 2 駅に満たない")

    def test_duplicate_trip(self):
        w = self.doc["routes"][0]["schedules"]["weekday"]
        w.insert(5, list(w[4]))
        self.fails("重複")

    def test_stops_reordered(self):
        self.doc["routes"][0]["stops"].reverse()
        self.fails("停留所の並び")

    def test_route_missing(self):
        self.doc["routes"].pop()
        self.fails("路線の組")

    def test_empty_routes(self):
        self.doc["routes"] = []
        self.fails("routes が空")

    def test_bad_dates(self):
        self.doc["meta"]["valid_from"] = "2026/04/01"
        self.fails("valid_from")
        self.doc["meta"].update(valid_from="2026-04-01", valid_until="2026-03-01")
        self.fails("逆転")

    def test_manifest_overlap_and_missing_file(self):
        m = {"regular": {"x": [{"file": "a.json", "valid_from": "2026-01-01", "valid_until": "2026-06-30"},
                               {"file": "b.json", "valid_from": "2026-06-01", "valid_until": None}]}}
        errs, _ = validate.check_manifest(m)
        self.assertTrue(any("重なる" in e for e in errs))
        self.assertTrue(any("存在しない" in e for e in errs))


class Overwritten(unittest.TestCase):
    """同じ名前で上書きされた時刻表を，上書きの前と比較する（工事中の案内のページで，片方の曜日だけ 0 便になる場合）"""
    def test_day_without_trips_is_reported(self):
        doc = {"meta": {"valid_from": "2026-03-14"}, "routes": [{"id": "r", "stops": ["a", "b"], "schedules": {"weekday": [["8:00", "8:10"]], "weekend": [["9:00", "9:10"]]}}]}
        with tempfile.TemporaryDirectory() as d:
            p = os.path.join(d, "x.json")

            def save():
                with open(p, "w", encoding="utf-8") as f:
                    json.dump(doc, f)
            git = lambda *a: subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", *a], cwd=d, check=True, capture_output=True)  # noqa: E731
            git("init", "-q")
            save()
            self.assertEqual(validate.check_overwritten(p, d), [])  # 新しいファイル
            git("add", "."), git("commit", "-q", "-m", "x")
            doc["routes"][0]["schedules"]["weekday"] = [["8:05", "8:15"]]
            save()
            self.assertEqual(validate.check_overwritten(p, d), [])  # 時刻だけの変更
            doc["routes"][0]["schedules"]["weekend"] = []
            save()
            self.assertEqual(len(validate.check_overwritten(p, d)), 1)


class YearEnd(unittest.TestCase):
    def test_missing_year_end_is_reported_only_in_season(self):
        from datetime import date
        m = {"regular": {"nomi_a": [], "ir_ishikawa": [], "limo_komatsu": []},
             "special": {"ir_ishikawa": [{"fallback_to": "weekend", "apply_periods": [{"from": "2026-12-30", "until": "2027-01-03"}]}]}}
        for d in (date(2026, 12, 1), date(2027, 1, 2)):
            w = validate.year_end_warnings(m, d)
            self.assertEqual(len(w), 1)
            self.assertIn("nomi_a", w[0])
        self.assertEqual(validate.year_end_warnings(m, date(2027, 6, 1)), [])

    def test_year_end_partly_registered_is_reported(self):
        from datetime import date
        sp = lambda a, b: [{"apply_periods": [{"from": a, "until": b}]}]  # noqa: E731
        m = {"regular": {"nomi_a": [], "ishikawa_line": []},
             "special": {"nomi_a": sp("2027-01-01", "2027-01-02"), "ishikawa_line": sp("2026-12-31", "2026-12-31")}}
        w = validate.year_end_warnings(m, date(2026, 12, 29))  # のみバスは 1/3 が欠けている．石川線は 1/1〜1/3 が祝日・土・日
        self.assertEqual([x.split(":")[0] for x in w], ["nomi_a"])


class StopNotices(unittest.TestCase):
    N = {"stop": "地域共生交流館", "routes": ["nomi_terai"], "from": "2025-09-01", "until": "2027-02-28", "ja": "x", "en": "x", "source": "x"}

    def check(self, day, **kw):
        from datetime import date
        with open(os.path.join(validate.DATA, "manifest.json"), encoding="utf-8") as f:
            return validate.check_stop_notices(json.load(f), date.fromisoformat(day), notices=[{**self.N, **kw}])

    def test_deadline_is_reported_from_21_days_before(self):
        self.assertEqual(self.check("2027-01-05"), ([], []))
        self.assertEqual([len(x) for x in self.check("2027-02-07")], [0, 1])
        self.assertEqual([len(x) for x in self.check("2027-03-05")], [0, 1])

    def test_unknown_stop_is_warning_and_missing_item_is_error(self):
        self.assertEqual([len(x) for x in self.check("2027-01-05", stop="無い停留所")], [0, 1])
        self.assertEqual(len(self.check("2027-01-05", source="")[0]), 1)


if __name__ == "__main__":
    unittest.main()
