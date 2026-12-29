"""お知らせの監視（notices.py）と，書き起こしの注記を報告に出すこと（source_gate.gate）の試験

2026-12-29 に，のみバスの 1/1〜1/3 の運休と IR の年末年始の土休日ダイヤが，時刻だけの照合をすり抜けた．
    python3 -m unittest discover -s tools/watch -p 'test_*.py'
"""
import os
import sys
import unittest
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
