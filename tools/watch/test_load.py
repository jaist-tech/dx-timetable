"""取得の回数を抑える仕組みの試験（拒否の応答で止める・のみバスの全ページの確認を省く・お知らせだけの実行のメール）"""
import argparse
import email.message
import io
import os
import sys
import tempfile
import unittest
import urllib.error
from unittest import mock

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path[:0] = [HERE, os.path.join(HERE, "..", "nomibus")]
import crawl  # noqa: E402
import run as nomi_run  # noqa: E402
import run_local  # noqa: E402
import watch  # noqa: E402


def http_error(url, code, retry=None):
    h = email.message.Message()
    if retry:
        h["Retry-After"] = retry
    return urllib.error.HTTPError(url, code, "x", h, io.BytesIO(b""))


class State(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        for p in (mock.patch.dict(os.environ, {"WATCH_STATE_DIR": self.tmp.name}), mock.patch.object(watch, "DELAY", 0), mock.patch.object(crawl, "SLEEP", 0),
                  mock.patch.dict(watch._robots, clear=True), mock.patch.dict(watch._refused, clear=True), mock.patch.dict(watch._conn_fail, clear=True),
                  mock.patch.object(crawl, "_robots", []), mock.patch("builtins.print")):
            p.start()
            self.addCleanup(p.stop)


class Refusal(State):
    def opener(self, make):
        self.sent = []

        def urlopen(req, timeout=None):
            self.sent.append(req.full_url)
            if req.full_url.endswith("/robots.txt"):
                r = mock.MagicMock(status=200, headers={})
                r.__enter__.return_value = r
                r.read.return_value = b"User-agent: *\n"
                return r
            raise make(req.full_url)
        return mock.patch("urllib.request.urlopen", urlopen)

    def test_refused_site_is_left_alone_even_in_next_run(self):
        for code in (403, 429, 503):
            watch._refused.clear(), watch._robots.clear()
            host = f"https://s{code}.example"
            with self.opener(lambda u: http_error(u, code)):
                with self.assertRaises(watch.Refused):
                    watch.fetch(host + "/a")
                n = len(self.sent)
                watch._refused.clear()  # 次の実行（別のプロセス）では，保存した期限だけを見る
                with self.assertRaises(watch.Refused):
                    watch.fetch(host + "/b")
                self.assertEqual(len(self.sent), n)

    def test_retry_after_longer_than_default_is_respected(self):
        with self.opener(lambda u: http_error(u, 503, str(10 * 86400))), self.assertRaises(watch.Refused):
            watch.fetch("https://r.example/a")
        self.assertGreater(watch.load_state("host_backoff.json", {})["r.example"], (watch.datetime.now(watch.JST) + watch.timedelta(days=9)).isoformat())

    def test_repeated_connection_failures_stop(self):
        with self.opener(lambda u: urllib.error.URLError("refused")):
            for i in range(watch.MAX_CONN_FAIL):
                with self.assertRaises(urllib.error.URLError):
                    watch.fetch(f"https://c.example/{i}")
            n = len(self.sent)
            with self.assertRaises(watch.Refused):
                watch.fetch("https://c.example/x")
            self.assertEqual(len(self.sent), n)

    def test_both_host_names_of_nomi_city_stop(self):
        with self.opener(lambda u: http_error(u, 403)):
            with self.assertRaises(watch.Refused):
                watch.fetch("https://www.city.nomi.lg.jp/docs/1760.html")
            n = len(self.sent)
            with self.assertRaises(watch.Refused):
                watch.fetch("https://www.city.nomi.ishikawa.jp/docs/1242.html")
            self.assertEqual(len(self.sent), n)

    def test_404_does_not_stop(self):
        with self.opener(lambda u: http_error(u, 404)):
            for i in range(5):
                with self.assertRaises(urllib.error.HTTPError):
                    watch.fetch(f"https://n.example/{i}")

    def test_nomibus_crawl_stops_at_first_refusal(self):
        index = "".join(f'<a href="/docs/{i}.html">停留所{i}</a>' for i in range(5000, 5050))
        with tempfile.TemporaryDirectory() as d, mock.patch.object(crawl, "CACHE_DIR", d), mock.patch.object(crawl, "REFRESH", False):
            with open(os.path.join(d, "1242.html"), "w", encoding="utf-8") as f:
                f.write(index)
            with self.opener(lambda u: http_error(u, 403)), self.assertRaises(watch.Refused):
                crawl.main()
        self.assertEqual(len([u for u in self.sent if "/docs/" in u]), 1)


class NomiAuto(State):
    SIG = {"u": ["Mon", "1"]}

    def test_reasons(self):
        st = {"full_at": "2027-01-01", "sig": self.SIG}
        self.assertIsNone(nomi_run.need_full(st, self.SIG, "2027-01-28", True))
        for args in ((st, self.SIG, "2027-01-29", True), (st, {"u": ["Tue", "1"]}, "2027-01-02", True), ({}, self.SIG, "2027-01-02", True), (st, self.SIG, "2027-01-02", False)):
            self.assertTrue(nomi_run.need_full(*args))

    def run_auto(self, fail=False):
        calls = []

        def step(force, refresh=False):
            calls.append(refresh)
            if fail:
                sys.exit(2)
        with mock.patch.object(nomi_run, "pdf_signature", return_value=self.SIG), mock.patch.object(nomi_run, "step_fetch", step), \
                mock.patch.object(crawl, "OFFLINE", False), mock.patch("os.path.exists", side_effect=lambda p, _e=os.path.exists: True if str(p).endswith("1242.html") else _e(p)):
            try:
                nomi_run.step_auto("2027-01-05")
            except SystemExit:
                pass
            return calls, crawl.OFFLINE

    def test_full_then_offline_and_failure_is_retried(self):
        self.assertEqual(self.run_auto(fail=True), ([True], False))
        self.assertEqual(self.run_auto(), ([True], False))  # 失敗した全ページの確認は，済んだことにしない
        self.assertEqual(self.run_auto(), ([False], True))


class NoticesOnly(State):
    NEW = "要手動: ir: 2026.12.30 臨時列車\n  キー: k1\n"

    def go(self, rc, out):
        r = mock.Mock(returncode=rc, stdout=out, stderr="")
        with mock.patch.object(run_local, "sh", return_value=r), mock.patch.object(run_local, "send_mail") as send:
            run_local.run_notices(argparse.Namespace(state=self.tmp.name, no_mail=False))
        return send.call_count

    def test_same_notice_is_mailed_once_a_week(self):
        self.assertEqual(self.go(10, self.NEW), 1)
        self.assertEqual(self.go(10, self.NEW), 0)
        self.assertEqual(self.go(10, self.NEW + "要手動: ir: 別のお知らせ\n  キー: k2\n"), 1)
        with mock.patch.object(run_local, "this_week", return_value="2099-1"):
            self.assertEqual(self.go(10, self.NEW), 1)

    def test_fetch_failure_is_mailed_from_second_time(self):
        out = "要手動: ir: お知らせの取得に失敗（timeout）\n"
        self.assertEqual([self.go(10, out), self.go(10, out), self.go(10, out)], [0, 1, 0])
        self.go(0, "")
        with mock.patch.object(run_local, "this_week", return_value="2099-1"):
            self.assertEqual(self.go(10, out), 0)

    def test_crash_is_mailed(self):
        self.assertEqual(self.go(1, ""), 1)


if __name__ == "__main__":
    unittest.main()
