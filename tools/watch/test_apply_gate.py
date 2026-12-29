"""apply.py が，便が同じでも注記の変わった資料と，照合で止まった資料の全便運休を自動で通さないことの試験（2026-12-29 の点検の指摘）"""
import contextlib
import datetime
import io
import os
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import apply  # noqa: E402


def quiet(f, *a, **k):
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        r = f(*a, **k)
    return r, out.getvalue()


class SameTripsNewNote(unittest.TestCase):
    def test_new_note_needs_manual_check(self):
        with mock.patch.object(apply.source_gate, "unknown_lines", return_value=["12月8日は運休"]):
            n, out = quiet(apply.report_applied, "a.pdf", "seg", "f.json", "seg", [])
        self.assertEqual(n, 1)
        self.assertIn("要手動", out)
        with mock.patch.object(apply.source_gate, "unknown_lines", return_value=[]):
            self.assertEqual(quiet(apply.report_applied, "a.pdf", "seg", "f.json", "seg", [])[0], 0)


class SuspendedWithFailedSibling(unittest.TestCase):
    def run_special(self, gate):
        import special_jaist
        route = lambda trips: [{"id": "x", "name": "x", "stops": ["a", "b"], "schedules": {"default": trips}}]  # noqa: E731
        meta = lambda d: {"label_ja": d, "apply_periods": [{"from": d, "until": d}]}  # noqa: E731
        payloads = [{"meta": meta("2030-01-01"), "routes": route([])}, {"meta": meta("2030-01-02"), "routes": route([["8:00", "8:10"]])}]
        commit = mock.Mock(return_value={"data_file": "f"})
        with mock.patch.object(apply, "fetch_pdf", return_value="p"), mock.patch.object(special_jaist, "parse_special_all", return_value=payloads), \
                mock.patch.object(apply.check_commit, "check_payload", return_value={"errors": []}), mock.patch.object(apply.check_commit, "commit_payload", commit), \
                mock.patch.object(apply, "gate_reasons", return_value=gate), mock.patch.object(apply.source_gate, "text_reasons", return_value=[]):
            n, _ = quiet(apply.apply_jaist_special, "u", "n.pdf", "shuttle_komatsu", False, today=datetime.date(2029, 12, 20))
        return n, commit.call_count

    def test_suspension_is_held_with_its_sibling(self):
        self.assertEqual(self.run_special(["不一致"]), (2, 0))
        self.assertEqual(self.run_special([]), (0, 2))


if __name__ == "__main__":
    unittest.main()
