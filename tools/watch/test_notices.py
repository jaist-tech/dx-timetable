"""お知らせの監視（notices.py）と，書き起こしの注記を報告に出すこと（source_gate.gate）の試験

2026-12-29 に，のみバスの 1/1〜1/3 の運休と IR の年末年始の土休日ダイヤが，時刻だけの照合をすり抜けた．
    python3 -m unittest discover -s tools/watch -p 'test_*.py'
"""
import datetime
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import notices  # noqa: E402
import source_gate  # noqa: E402

IR = '<a href="/news/9001"><span>2026.12.24</span> 運行関連 年末年始におけるダイヤ設定について</a><a href="/news/9002">2026.12.25 お知らせ 駅名標グッズの販売内容変更について</a>'
HK = '<a href="/news/news-1/">2026.12.09 鉄道 初詣電車の運行と記念グッズの発売について</a><a href="/news/news-2/">2026.12.09 バス 見たことの無い件名</a>'
NOMI = '<h2>運行内容の変更</h2><table><tr><th>対象ルート</th><th>バス停</th><th>内容</th><th>期間</th></tr><tr><td>全路線</td><td>全バス停</td><td>年始による運休</td><td>令和9年1月1日～3日</td></tr></table>'


def fake(pages):
    def fetch(url):
        for k, v in pages.items():
            if k in url:
                if isinstance(v, Exception):
                    raise v
                return 200, {}, v.encode()
        raise AssertionError(url)
    return fetch


class Notices(unittest.TestCase):
    def scan(self, ack=None, **pages):
        p = {"ishikawa-railway": IR, "hokutetsu": HK, "city.nomi": NOMI, **pages}
        with mock.patch.object(notices, "load_ack", return_value=ack or {}):
            return notices.scan(fake(p))

    def test_service_notices_and_unknown_titles_are_reported(self):
        todo, err = self.scan()
        text = "\n".join(t for _, _, t in todo)
        for w in ("年末年始におけるダイヤ設定", "初詣電車の運行", "見たことの無い件名", "年始による運休"):
            self.assertIn(w, text)
        self.assertNotIn("駅名標グッズ", text)
        self.assertEqual(err, [])

    def test_ack_silences_only_the_same_title(self):
        todo, _ = self.scan()
        ack = {k: {} for _, k, _ in todo}
        self.assertEqual(self.scan(ack)[0], [])
        changed = IR.replace("ダイヤ設定について", "ダイヤ設定について（変更）")
        self.assertEqual(len(self.scan(ack, **{"ishikawa-railway": changed})[0]), 1)

    def test_unreadable_heading_and_empty_table_are_reported(self):
        todo, _ = self.scan(**{"ishikawa-railway": IR + '<a href="/news/9003">日付の無い見出し</a>', "city.nomi": "<h2>運行内容の変更</h2><p>別の形</p>"})
        text = "\n".join(t for _, _, t in todo)
        self.assertIn("/news/9003", text)
        self.assertIn("表の行を 1 件も読めない", text)

    def test_empty_page_and_fetch_failure_are_not_silent(self):
        _, err = self.scan(**{"ishikawa-railway": "<html></html>", "hokutetsu": OSError("x")})
        self.assertEqual(len(err), 2)


class Bodies(unittest.TestCase):
    """確認済みのお知らせの本文・添付の変化（見出しは同じまま）を知らせる"""
    KEY = "https://www.ishikawa-railway.jp/news/9001 年末年始におけるダイヤ設定について"
    TITLE = "2026.12.24 運行関連 年末年始におけるダイヤ設定について"

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        p = mock.patch.dict(os.environ, {"WATCH_STATE_DIR": self.tmp.name})
        p.start()
        self.addCleanup(p.stop)
        self.calls, self.text, self.modified = [], "1/1 は運休", "A"

    def fetch(self, url, method="GET"):
        self.calls.append((method, url))
        page = f'<nav>時刻 {len(self.calls)}</nav><main><p>{self.text}</p><a href="/uploads/media/x">PDF</a><a href="https://test.example/a.pdf">別サイト</a></main>'
        return 200, {"Last-Modified": self.modified, "Content-Length": "1"}, page.encode()

    def check(self, day, base):
        return notices.changed_bodies([("ir_ishikawa", self.KEY, self.TITLE)], {self.KEY: {"body": base}}, self.fetch, datetime.date.fromisoformat(day))

    def test_text_and_attachment_changes_are_reported_weekly(self):
        base = notices.body_value(self.KEY, self.fetch)
        self.assertFalse([u for _, u in self.calls if "test.example" in u])  # 別のサイトの添付は取得しない
        self.assertEqual(self.check("2026-12-29", base), ([], []))
        n = len(self.calls)
        self.text = "1/1〜1/2 は運休"
        self.assertEqual(self.check("2027-01-02", base), ([], []))  # 7 日以内は読み直さない
        self.assertEqual(len(self.calls), n)
        self.assertEqual(len(self.check("2027-01-05", base)[0]), 1)
        self.assertEqual(len(self.check("2027-01-06", base)[0]), 1)  # 登録し直すまで知らせ続ける
        self.assertEqual(self.check("2027-01-06", notices.body_value(self.KEY, self.fetch)), ([], []))
        base, self.modified = notices.body_value(self.KEY, self.fetch), "B"
        self.assertEqual(len(self.check("2027-01-20", base)[0]), 1)  # 添付だけの差し替え

    def test_second_change_is_a_different_report(self):
        self.text = "運休"
        a = self.check("2026-12-29", "x")[0]
        self.text = "減便"
        self.assertNotEqual(a, self.check("2026-12-30", "x")[0])

    def test_text_change_is_reported_even_if_attachment_is_gone(self):
        base, orig = notices.body_value(self.KEY, self.fetch), self.fetch
        for code, text, want in ((404, "1/1 は運休", [1, 0]), (500, "1/1 は運休", [0, 1]), (500, "1/2 も運休", [1, 1])):
            def fetch(url, method="GET"):
                if method == "HEAD":
                    raise urllib.error.HTTPError(url, code, "x", None, None)
                return orig(url, method)
            self.text = text
            with mock.patch.object(self, "fetch", fetch):
                self.assertEqual([len(x) for x in self.check("2026-12-29", base)], want)

    def test_one_unreadable_attachment_does_not_hide_the_other(self):
        a, b, c = "t-1.2", "t-9.?", "t-1.?"
        self.assertEqual([notices.differs(b, a), notices.differs(c, a), notices.differs("t-1", a), notices.differs("u-1.2", a)], [True, False, True, True])

    def test_wrong_date_in_heading_does_not_stop(self):
        with mock.patch.object(self, "TITLE", "2026.02.30 運行関連 運休について"):
            self.assertEqual(len(self.check("2026-12-29", "x")[0]), 1)

    def test_attachment_link_forms(self):
        for link in ("href='/a.pdf'", 'href="/a.pdf?v=3"', 'href="/driver\'s.pdf"', 'href="/a.pdf#page=2"', 'href="https://[bad/x.pdf"></a><a href=/b.pdf'):
            self.calls = []
            notices.body_value(self.KEY, lambda url, method="GET": (self.calls.append(method), (200, {}, f"<main><a {link}>x</a></main>".encode()))[1])
            self.assertEqual(self.calls, ["GET", "HEAD"])

    def test_old_notice_is_not_read(self):
        self.assertEqual(self.check("2027-04-01", "x"), ([], []))
        self.assertEqual(self.calls, [])

    def test_unreadable_body_is_reported(self):
        with mock.patch.object(self, "fetch", lambda url, method="GET": (200, {}, b"<div>x</div>")):
            self.assertEqual(len(self.check("2026-12-29", "x")[1]), 1)


class GateNotes(unittest.TestCase):
    def test_notes_reach_the_caller_even_when_trips_match(self):
        rec = {"transcript": {"routes": [], "service_notes": ["1月1日〜3日は運休"], "uncertain": ["3 便目"]}}
        out = []
        with mock.patch.object(source_gate, "unknown_lines", return_value=[]), mock.patch.object(source_gate, "ai_check", return_value=([], rec)):
            self.assertEqual(source_gate.gate("nomi", [], {}, out), [])
        self.assertEqual(len(out), 2)
        self.assertIn("1月1日〜3日は運休", out[0])


if __name__ == "__main__":
    unittest.main()
