"""run_local.py の重複の判定の試験（同じ反映で新しいブランチ・メールを作らないこと）

    python3 -m unittest discover -s tools/watch -p 'test_*.py'
"""
import argparse
import json
import os
import subprocess
import tempfile
import unittest
from unittest import mock

import run_local


def git(d, *args):
    return subprocess.run(["git", *args], cwd=d, check=True, text=True, capture_output=True).stdout


def write(d, name, obj):
    path = os.path.join(d, name)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False)


WATCH = """# 時刻表ソース監視レポート（{date}）

| 区間 | 状態 | 備考 |
|---|---|---|
| ir_ishikawa | OK | 無期限 |
| limo_komatsu | {status} | {note} |

| 状態 | ソース | ファイル | Last-Modified | ページ上の表記 |
|---|---|---|---|---|
| new | hokutetsu_airport | [a.pdf](https://example.com/a.pdf) | Wed, 25 Nov 2026 07:22:15 GMT | {label} |
"""
APPLY = """| PDF | 区間 | 結果 |
|---|---|---|
| winter.pdf | shuttle_komatsu | 要手動: 特別ダイヤの可能性（tools/admin で種別を確認） |
| a.pdf | limo_komatsu 2026-10-25〜2026-11-30 | 反映済み（limo_komatsu_2026-10-25_2026-11-30.json） |
"""


class SameBranch(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        d = self.d = self.tmp.name
        git(d, "init", "-q", "-b", "main")
        git(d, "config", "user.name", "t")
        git(d, "config", "user.email", "t@example.com")
        write(d, "public/data/manifest.json", {"segments": {}})
        git(d, "add", ".")
        git(d, "commit", "-q", "-m", "base")
        # 前回の実行が作ったブランチ（起点 main に 1 commit）
        git(d, "switch", "-q", "-c", "auto/timetable-20261126")
        write(d, "public/data/regular/x.json", {"meta": {"added_at": "2026-11-26T09:00:00"}, "routes": [1]})
        git(d, "add", ".")
        git(d, "commit", "-q", "-m", "auto")
        git(d, "checkout", "-q", "--detach", "main")

    def tearDown(self):
        self.tmp.cleanup()

    def stage(self, routes, added_at):
        write(self.d, "public/data/regular/x.json", {"meta": {"added_at": added_at}, "routes": routes})
        git(self.d, "add", "public/data")
        return run_local.data_fingerprint(self.d, "main")

    def test_same_content_reuses_branch(self):
        fp = self.stage([1], "2026-12-03T09:00:00")  # added_at だけが違う
        self.assertEqual(run_local.same_branch(self.d, "main", fp), "auto/timetable-20261126")

    def test_different_content_makes_new_branch(self):
        fp = self.stage([1, 2], "2026-12-03T09:00:00")
        self.assertIsNone(run_local.same_branch(self.d, "main", fp))

    def test_changelog_is_ignored(self):
        # 変更履歴（changelog.json）は反映の日付を含むため，日の違う実行でも同じ反映と判定する
        write(self.d, "public/data/changelog.json", {"entries": [{"date": "2026-12-03", "kind": "timetable"}]})
        fp = self.stage([1], "2026-12-03T09:00:00")
        self.assertEqual(run_local.same_branch(self.d, "main", fp), "auto/timetable-20261126")

    def test_other_base_is_not_reused(self):
        write(self.d, "public/data/manifest.json", {"segments": {"a": 1}})
        git(self.d, "add", ".")
        git(self.d, "commit", "-q", "-m", "main moved")
        fp = self.stage([1], "2026-12-03T09:00:00")
        self.assertIsNone(run_local.same_branch(self.d, "HEAD", fp))


class MailKey(unittest.TestCase):
    def key(self, date="2026-11-26", status="⚠ 期限間近", note="2026-11-30 で終了（4 日後）", label="x", apply=APPLY, fp="f"):
        return run_local.mail_key(fp, WATCH.format(date=date, status=status, note=note, label=label), apply, "", ["a"])

    def test_ignores_date_days_and_label(self):
        self.assertEqual(self.key(), self.key(date="2026-11-30", note="2026-11-30 で終了（0 日後）", label="新着情報"))

    def test_detects_expiry_manual_and_data(self):
        base = self.key()
        self.assertNotEqual(base, self.key(status="✖ 期限切れ", note="今日を覆うデータなし"))
        self.assertNotEqual(base, self.key(apply=APPLY + "| b.pdf | limo_komatsu | 失敗: 解析できない |\n"))
        self.assertNotEqual(base, self.key(fp="g"))
        self.assertNotEqual(run_local.mail_key("f", "| removed | jaist_access | a.pdf | - | ページから消失 |", "", "", []), run_local.mail_key("f", "", "", "", []))
        err = lambda t: run_local.mail_key("f", f"## エラー\n\n- {t}", "", "", [])  # noqa: E731
        self.assertNotEqual(err("ir: ページ取得失敗 timeout"), err("jaist: new.pdf 取得失敗 403"))
        self.assertEqual(err("ir: ページ取得失敗 timeout"), err("ir: ページ取得失敗 refused"))

    def test_detects_changed_note(self):
        note = "\n## 元資料の注記（確認する）\n- limo_komatsu: 注記: "
        self.assertNotEqual(self.key(apply=APPLY + note + "12/1 は運休"), self.key(apply=APPLY + note + "12/8 は運休"))


class FailureAfterNotices(unittest.TestCase):
    """お知らせを読んだ後に例外で止まっても，その内容を 1 回目の失敗で知らせる"""
    def test_pending_is_mailed_at_first_failure(self):
        with tempfile.TemporaryDirectory() as d:
            os.makedirs(os.path.join(d, ".git"))

            def broken(_):
                run_local.PENDING[:] = ["未確認のお知らせ X"]
                raise RuntimeError("commit に失敗")
            with mock.patch.object(run_local, "parse_args", return_value=argparse.Namespace(clone=d, no_mail=False, state=os.path.join(d, "state"))), \
                    mock.patch.object(run_local, "run", broken), mock.patch.object(run_local, "send_mail") as send, mock.patch("builtins.print"):
                run_local.main()
            self.assertEqual(send.call_count, 1)
            self.assertIn("未確認のお知らせ X", send.call_args[0][1])
            run_local.PENDING.clear()


if __name__ == "__main__":
    unittest.main()
