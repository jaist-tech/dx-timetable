"""apply.py が経路検索の試験の失敗の原因を報告に残す試験

    python3 -m unittest discover -s tools/watch -p 'test_*.py'
"""
import unittest

import apply


class RebuildFailureExcerpt(unittest.TestCase):
    def test_not_ok_lines_and_stderr(self):
        out = "ok 1 - a\nnot ok 2 - route search\n# fail 1\n"
        err = "Traceback ...\nFileNotFoundError: [Errno 2] No such file or directory: 'node'\n"
        ex = apply.rebuild_failure_excerpt(out, err)
        self.assertIn("not ok 2 - route search", ex)
        self.assertIn("FileNotFoundError", ex)
        self.assertNotIn("ok 1 - a", ex)

    def test_falls_back_to_stdout_tail(self):
        ex = apply.rebuild_failure_excerpt("something broke\n", "")
        self.assertIn("something broke", ex)


if __name__ == "__main__":
    unittest.main()
