"""public/data を直した後に version.json を作り直したかの試験．忘れるとブラウザが古い時刻表を使い続ける（2026-12-29 の PR #18 で忘れた）"""
import os
import subprocess
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))


class DataVersion(unittest.TestCase):
    def test_version_matches_data(self):
        r = subprocess.run([sys.executable, os.path.join(ROOT, "tools", "route", "build_version.py"), "--check"], text=True, capture_output=True)
        self.assertEqual(r.returncode, 0, r.stdout + r.stderr)


if __name__ == "__main__":
    unittest.main()
