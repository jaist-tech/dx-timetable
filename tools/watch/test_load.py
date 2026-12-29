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

    def test_retry_after_date(self):
        when = watch.datetime.now(watch.timezone.utc) + watch.timedelta(days=10)
        with self.opener(lambda u: http_error(u, 503, when.strftime("%a, %d %b %Y %H:%M:%S GMT"))), self.assertRaises(watch.Refused):
            watch.fetch("https://d.example/a")
        self.assertGreater(watch.load_state("host_backoff.json", {})["d.example"], (watch.datetime.now(watch.JST) + watch.timedelta(days=9)).isoformat())

    def test_redirect_to_refused_site_is_not_followed(self):
        with self.opener(lambda u: http_error("https://B.example.:443/x", 429)), self.assertRaises(watch.Refused):  # 転送先が拒否した
            watch.fetch("https://a.example/a")
        self.assertEqual(list(watch.load_state("host_backoff.json", {})), ["b.example"])
        req = watch.urllib.request.Request("https://a.example/a")
        with self.assertRaises(watch.Refused):
            watch.CheckedRedirect().redirect_request(req, None, 302, "x", {}, "https://b.example/y")
        self.assertTrue(any(isinstance(h, watch.CheckedRedirect) for h in watch.urllib.request._opener.handlers))

    def test_broken_state_file_does_not_stop(self):
        with open(os.path.join(self.tmp.name, "host_backoff.json"), "w", encoding="utf-8") as f:
            f.write("{")
        self.assertEqual(watch.load_state("host_backoff.json", {}), {})
        watch.save_state("notices_mailed.json", [])
        self.assertEqual(watch.load_state("notices_mailed.json", {}), {})

    def test_manual_run_shares_refusal_record(self):
        with mock.patch.dict(os.environ), mock.patch.object(watch, "CRON_STATE", self.tmp.name):
            del os.environ["WATCH_STATE_DIR"]
            with self.opener(lambda u: http_error(u, 429)), self.assertRaises(watch.Refused):
                watch.fetch("https://m.example/a")
        self.assertIn("m.example", watch.load_state("host_backoff.json", {}))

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

    def setUp(self):
        super().setUp()
        self.cache = tempfile.TemporaryDirectory()
        self.addCleanup(self.cache.cleanup)
        for p in (mock.patch.object(crawl, "CACHE_DIR", self.cache.name), mock.patch.object(crawl, "OFFLINE", False), mock.patch.object(crawl, "SEEN", set())):
            p.start()
            self.addCleanup(p.stop)
        self.page("1242"), self.page("1221")

    def page(self, i):
        with open(crawl.cache_path(i), "w", encoding="utf-8") as f:
            f.write("x")

    def test_reasons(self):
        st = {"full_at": "2027-01-01", "sig": self.SIG, "pages": ["1242"]}
        self.assertIsNone(nomi_run.need_full(st, self.SIG, "2027-01-28", True))
        for args in ((st, self.SIG, "2027-01-29", True), (st, {"u": ["Tue", "1"]}, "2027-01-02", True), ({}, self.SIG, "2027-01-02", True), (st, self.SIG, "2027-01-02", False)):
            self.assertTrue(nomi_run.need_full(*args))

    def run_main(self, day, parse_error=False, sig=None):
        """run.py --auto を，取得・変換を差し替えて通す．戻り値は（全ページを確認したか，記録）"""
        calls = []

        def step(force, refresh=False):
            calls.append(refresh)
            crawl.SEEN.update({"1242", "1221"})
        clock = mock.Mock(wraps=nomi_run.datetime)
        clock.now.return_value = nomi_run.datetime.fromisoformat(day + "T09:00:00+09:00")
        cwd = os.getcwd()
        with mock.patch.object(nomi_run, "pdf_signature", side_effect=sig or (lambda: self.SIG)), mock.patch.object(nomi_run, "step_fetch", step), \
                mock.patch.object(nomi_run, "step_parse", side_effect=ValueError("時刻") if parse_error else None), mock.patch.object(nomi_run, "step_convert", return_value={}), \
                mock.patch.object(nomi_run, "update_manifest"), mock.patch.object(nomi_run, "datetime", clock), mock.patch.object(sys, "argv", ["run.py", "--auto"]):
            try:
                nomi_run.main()
            except (ValueError, OSError):
                pass
            finally:
                os.chdir(cwd)
        return calls, watch.load_state("nomibus.json", {}).get("full_at")

    def test_full_then_cache_only(self):
        self.assertEqual(self.run_main("2027-01-05", parse_error=True), ([True], None))  # 読み取りに失敗したら済んだことにしない
        self.assertEqual(self.run_main("2027-01-05"), ([True], "2027-01-05"))
        self.assertEqual(self.run_main("2027-01-12"), ([False], "2027-01-05"))
        self.assertTrue(crawl.OFFLINE)

    def test_missing_cache_is_not_treated_as_abolished_line(self):
        self.run_main("2027-01-05")
        os.remove(crawl.cache_path("1221"))
        self.assertEqual(self.run_main("2027-01-07")[0], [True])

    def test_pdf_check_failure_does_not_block_due_full_check(self):
        self.run_main("2027-01-05")

        def broken():
            raise http_error("https://www.city.nomi.lg.jp/a.pdf", 405)
        self.assertEqual(self.run_main("2027-01-12", sig=broken)[0], [])  # 期限の前は失敗として知らせる
        self.assertEqual(self.run_main("2027-02-05", sig=broken), ([True], "2027-02-05"))

    def test_failed_full_check_after_success_is_repeated(self):
        self.run_main("2027-01-05")
        os.remove(crawl.cache_path("1221"))
        self.run_main("2027-01-07", parse_error=True)  # キャッシュだけが新しくなって失敗した
        self.page("1221")
        self.assertEqual(self.run_main("2027-01-08"), ([True], "2027-01-08"))

    def test_pdf_change_is_followed_for_two_weeks(self):
        self.run_main("2027-01-05")
        new = lambda: {"u": ["Tue", "2"]}  # noqa: E731
        self.assertEqual(self.run_main("2027-01-07", sig=new)[0], [True])
        self.assertEqual(self.run_main("2027-01-14", sig=new)[0], [True])  # ページの更新が遅れても拾う
        done = watch.load_state("nomibus.json", {})
        self.assertEqual(done["follow"], "2027-01-21")
        self.assertIn("要手動", nomi_run.pdf_notice(done, [("x", 1, "unchanged", "s")]))
        self.assertIsNone(nomi_run.pdf_notice(done, [("x", 1, "new_version", "s")]))
        self.assertEqual(self.run_main("2027-01-22", sig=new)[0], [False])
        self.assertIsNone(nomi_run.pdf_notice(None, []))

    def test_page_read_before_is_not_dead_link(self):
        links = {"1242": '<a href="/docs/5000.html">停留所</a>', "5000": '<a href="/docs/1221.html">時刻表</a><a href="/docs/1224.html">時刻表</a>'}

        def fetch(i):
            if i in links:
                return links[i], False
            raise http_error(i, 404)
        os.remove(crawl.cache_path("1221"))
        with mock.patch.object(crawl, "fetch", fetch), mock.patch.object(crawl, "KNOWN", {"1221"}), mock.patch.object(crawl, "__file__", os.path.join(self.cache.name, "crawl.py")):
            self.assertEqual([i for i, _ in crawl.main()], ["1221"])

    def test_running_line_without_data_stops(self):
        with self.assertRaises(SystemExit):
            nomi_run.stop_if_line_vanished([(None, 0, "skipped", "nomi_renkei_kitamawari")], "2027-01-05")
        nomi_run.stop_if_line_vanished([("x", 1, "unchanged", "nomi_renkei_kitamawari"), (None, 0, "skipped", "nomi_none")], "2027-01-05")

    def test_auto_needs_state_dir(self):
        with mock.patch.dict(os.environ), self.assertRaises(SystemExit):
            del os.environ["WATCH_STATE_DIR"]
            nomi_run.step_auto("2027-01-05")


class NewPdfFailure(unittest.TestCase):
    def test_failure_of_new_pdf_is_reported(self):
        def fetch(url, prev=None, **k):
            if url.endswith(".pdf"):
                raise watch.Refused("403")
            return 200, {}, b'<a href="/x/new.pdf">x</a>'
        with mock.patch.object(watch, "fetch", fetch), mock.patch.object(watch, "SOURCES", [("s", "https://a.example/", r"/x/[a-z]+\.pdf", ["seg"])]):
            self.assertEqual(len(watch.scan_sources({})[1]), 1)


class Coverage(unittest.TestCase):
    def test_special_timetable_covers_the_day(self):
        with tempfile.TemporaryDirectory() as d:
            m = os.path.join(d, "manifest.json")
            with open(m, "w", encoding="utf-8") as f:
                f.write('{"regular": {"s": [{"valid_from": "2026-12-01", "valid_until": "2026-12-28"}, {"valid_from": "2027-01-04", "valid_until": null}]},'
                        ' "special": {"s": [{"file": "x.json", "apply_periods": [{"from": "2026-12-29", "until": "2026-12-31"}]}]}}')
            with mock.patch.object(watch, "MANIFEST_PATH", m):
                self.assertEqual([watch.coverage_warnings(watch.date.fromisoformat(x), 21)[0][1] for x in ("2026-12-29", "2027-01-02")], ["ok", "expired"])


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

    def test_same_heading_with_other_key_is_mailed(self):
        self.go(10, self.NEW)
        self.assertEqual(self.go(10, self.NEW + self.NEW.replace("k1", "k9")), 1)

    def test_shared_with_full_run(self):
        self.assertFalse(run_local.mailed_this_week(self.tmp.name, self.NEW))
        self.go(10, self.NEW)
        self.assertTrue(run_local.mailed_this_week(self.tmp.name, self.NEW))

    def test_state_dir_is_absolute(self):
        with mock.patch.object(sys, "argv", ["run_local.py", "--state", "state"]):
            self.assertTrue(os.path.isabs(run_local.parse_args().state))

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
