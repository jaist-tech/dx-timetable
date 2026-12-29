#!/usr/bin/env python3
"""共有サーバーの cron から呼ぶ．検知→新しいブランチ→解析→commit→プレビュー→メール通知（push はしない）

専用のクローン（既定 ~/project/tmp/dx-timetable-watch）は，手元のリポジトリ（~/project/dx-timetable）から作る．
リモート（GitHub）のコードは取得も実行もしない（cron がリモートの任意のコードを実行する危険を避ける）．
起点（既定は手元の main）から，変化の都度 auto/timetable-日付 の新しいブランチを作って watch.py と apply.py を実行し，
public/ をプレビュー（閲覧サーバーの URL）として案内する．変化（新規・更新・期限切れ・要手動）があり，
前回のメールと内容が違うときだけ，morning-paper の SMTP（Simple Mail Transfer Protocol）設定でメールを送る．
反映の内容が起点と内容の同じ既存のブランチと一致するときは，新しいブランチを作らずにそのブランチを案内する．
内容の比較では，実行の日付・残り日数・公式ページ上の表記・JSON の added_at のように実行ごとに変わる値を除く．
push と PR（Pull Request）はユーザーが行う．

    uv run --with pdfplumber --with pandas python tools/watch/run_local.py [--no-mail] [--clone DIR]
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tomllib
import traceback
from datetime import datetime

REMOTE = "git@github.com:jaist-tech/dx-timetable.git"  # push 先（クローンの pushurl にだけ設定．取得はしない）
LOCAL_REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
MORNING = os.path.expanduser("~/project/morning-paper")
CHANGELOG = "public/data/changelog.json"  # 変更履歴．反映した時刻表の項目を tools/changelog/changelog.py が加える


def sh(args, cwd, check=True, **kw):
    return subprocess.run(args, cwd=cwd, check=check, text=True, capture_output=True, **kw)


def send_mail(subject, body):
    import smtplib
    import ssl
    from email.message import EmailMessage
    from email.utils import formatdate
    with open(os.path.join(MORNING, "secrets.toml"), "rb") as f:
        n = tomllib.load(f)["notify"]
    msg = EmailMessage()
    msg["Subject"], msg["Date"] = subject, formatdate(localtime=True)
    msg["From"], msg["To"] = n.get("mail_from") or n["smtp_user"], n["mail_to"]
    msg.set_content(body)
    with smtplib.SMTP(n["smtp_host"], int(n.get("smtp_port", 587)), timeout=60) as s:
        s.starttls(context=ssl.create_default_context())  # 証明書とホスト名を検証してからパスワードを送る
        s.login(n["smtp_user"], n["smtp_pass"])
        s.send_message(msg)


PENDING = []  # run() が例外で止まっても知らせる内容（未確認のお知らせなど）
FAIL_STREAK_MAIL = 2  # 続けてこの回数失敗したらメールで知らせる


def record_run(d, ok, note):
    """実行の結果を <clone>/.git/run_history.json に残す．続けて失敗したら (件数, 初回か) を返す"""
    path = os.path.join(d, ".git", "run_history.json")
    try:
        with open(path, encoding="utf-8") as f:
            hist = json.load(f)
    except (OSError, ValueError):
        hist = {"runs": [], "alerted": False}
    hist["runs"] = (hist["runs"] + [{"at": datetime.now().isoformat(timespec="seconds"), "ok": ok, "note": note[:300]}])[-30:]
    streak = 0
    for r in reversed(hist["runs"]):
        if r["ok"]:
            break
        streak += 1
    first = streak >= FAIL_STREAK_MAIL and not hist.get("alerted")
    if streak < FAIL_STREAK_MAIL:
        hist["alerted"] = False  # 回復したら解除（次の失敗の連続でまた知らせる）
    with open(path, "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=1)
    return streak, first, path


def mark_alerted(path):
    with open(path, encoding="utf-8") as f:
        hist = json.load(f)
    hist["alerted"] = True
    with open(path, "w", encoding="utf-8") as f:
        json.dump(hist, f, ensure_ascii=False, indent=1)


def new_branch_name(d):
    base = "auto/timetable-" + datetime.now().strftime("%Y%m%d")
    name, i = base, 1
    while sh(["git", "rev-parse", "-q", "--verify", f"refs/heads/{name}"], cwd=d, check=False).returncode == 0:
        i += 1
        name = f"{base}-{i}"
    return name


def _normalize(text):
    """JSON から実行の時刻（added_at）を除いた文字列．同じ反映を同じ内容と判定するため"""
    try:
        obj = json.loads(text)
    except ValueError:
        return text

    def strip(o):
        if isinstance(o, dict):
            return {k: strip(v) for k, v in o.items() if k != "added_at"}
        if isinstance(o, list):
            return [strip(v) for v in o]
        return o
    return json.dumps(strip(obj), ensure_ascii=False, sort_keys=True)


def data_fingerprint(d, base, ref=None):
    """起点 base から見た public/data の変更の内容のハッシュ．ref が None なら index（git add 済みの作業ツリー）"""
    if ref is None:
        names = sh(["git", "diff", "--cached", "--name-only", base, "--", "public/data"], cwd=d).stdout.split()
    else:
        names = sh(["git", "diff", "--name-only", base, ref, "--", "public/data"], cwd=d).stdout.split()
    h = hashlib.sha256()
    # 変更履歴（changelog.json）は反映の日付を含み実行の日ごとに変わるため，同じ反映かの判定から除く（項目は manifest のファイルから決まる）
    for name in sorted(n for n in names if n != CHANGELOG):
        r = sh(["git", "show", f"{ref or ''}:{name}"], cwd=d, check=False)
        body = _normalize(r.stdout) if r.returncode == 0 else "<deleted>"
        h.update(f"{name}\0{body}\0".encode())
    return h.hexdigest()


def same_branch(d, base, fp):
    """起点が base の 1 commit だけの auto/timetable-* のブランチで，public/data の変更の内容が fp と同じもの（新しい順）"""
    base_rev = sh(["git", "rev-parse", base], cwd=d).stdout.strip()
    refs = sh(["git", "for-each-ref", "--sort=-committerdate", "--format=%(refname:short)",
               "refs/heads/auto/"], cwd=d).stdout.split()
    for b in refs:
        if b.startswith("auto/timetable-") and \
                sh(["git", "rev-parse", f"{b}^"], cwd=d, check=False).stdout.strip() == base_rev and \
                data_fingerprint(d, base, b) == fp:
            return b
    return None


def mail_key(fp, w_out, a_out, gate, flags):
    """メールを送るかの判定に使う内容のハッシュ

    含めるもの: public/data の変更の内容，公式の PDF の新規・更新・消失・異常，反映の要手動・失敗の行，期限切れ・期限間近の区間と状態，検査の結果，異常の種類．
    含めないもの: 見出しの日付，期限までの残り日数，公式ページ上の表記（ページの更新で変わる）．
    """
    items = [fp, gate, *flags]
    items += sorted(l for l in a_out.splitlines() if l.startswith("|") and ("要手動" in l or "失敗" in l))
    items += sorted(l for l in a_out.partition("## 元資料の注記")[2].splitlines() if l.startswith("- "))  # 便が同じで注記だけが変わったとき
    items += sorted(l.split("失敗")[0] for l in w_out.partition("## エラー")[2].splitlines() if l.startswith("- "))  # 取得に失敗した資料（理由の文は含めない）
    for l in w_out.splitlines():
        m = re.match(r"^\| (\S+) \| ([⚠✖] \S+) \|", l)
        if m:
            items.append(f"{m.group(1)} {m.group(2)}")
        c = [x.strip() for x in l.strip("|").split("|")]
        if len(c) >= 4 and c[0] in ("new", "changed", "removed", "broken"):
            items.append(" ".join(c[:4]))  # ページ上の表記（5 列目）は含めない
    return hashlib.sha256("\n".join(items).encode()).hexdigest()


def preview_url(d):
    """閲覧サーバー（127.0.0.1:8800）の URL．~/project 配下のクローンの public/ を見る"""
    try:
        with open(os.path.expanduser("~/.config/viewserver.token")) as f:
            tok = f.read().strip()
        rel = os.path.relpath(os.path.join(d, "public", "index.html"), os.path.expanduser("~/project"))
        return f"http://localhost:8800/{tok}/{rel}"
    except OSError:
        return f"{d}/public/index.html（閲覧サーバーのトークンを読めなかった）"


def main():
    args = parse_args()
    if getattr(args, "notices", False):
        return run_notices(args)
    d = args.clone
    try:
        rc, ok, note = run(args)
    except Exception:  # noqa: BLE001
        rc, ok, note = 1, False, traceback.format_exc()
        print(note)
    if os.path.isdir(os.path.join(d, ".git")):
        streak, first, hpath = record_run(d, ok, note)
        week = this_week()  # 同じ内容でも週に 1 回は知らせ直す
        pend, sent = "\n".join([week, *PENDING]) if PENDING else "", os.path.join(d, ".git", "last_pending")
        if pend and not ok and not first and not args.no_mail and not (os.path.exists(sent) and open(sent, encoding="utf-8").read() == pend):
            # 通常のメールの前に止まった．お知らせを次回まで待たせない（同じ週の同じ内容は 1 回だけ）
            send_mail("[時刻表] 定期実行が途中で失敗しました（要手動の内容あり）", pend + f"\n\n失敗の理由:\n{note}")
            with open(sent, "w", encoding="utf-8") as f:
                f.write(pend)
            mark_notices(args.state, "\n".join(PENDING))
        if first and not args.no_mail:
            send_mail("[時刻表] 定期実行が続けて失敗しています",
                      f"run_local.py が {streak} 回続けて失敗しました（直近の理由）．\n\n{note}\n\n" + "\n".join(PENDING) + "\n\n"
                      f"履歴: {d}/.git/run_history.json\nログ: ~/project/tmp/dx-timetable-watch.log")
            mark_notices(args.state, "\n".join(PENDING))
            mark_alerted(hpath)  # 送れなかったとき（例外）は印を付けず，次回に再送する
    return rc


def notice_lines(text):
    """「要手動」の行（次の行にキーがあれば，それも合わせた 1 件）"""
    ls = text.splitlines()
    return sorted({l + (nx if nx.startswith("  キー: ") else "") for l, nx in zip(ls, [*ls[1:], ""]) if l.startswith("要手動")})


def notice_text(nt):
    if nt.returncode in (0, 10):
        return nt.stdout
    cause = (nt.stderr.strip().splitlines() or [""])[-1][:200]
    return f"要手動: notices.py が異常終了（終了コード {nt.returncode}）{cause}\n{nt.stderr[-800:]}"


def mailed_this_week(state, text):
    """このお知らせを，今週のメール（毎日の実行・通常の実行のどちらか）で全部知らせたか"""
    import watch
    os.environ["WATCH_STATE_DIR"] = state
    old = watch.load_state("notices_mailed.json", {})
    return old.get("week") == this_week() and set(notice_lines(text)) <= set(old.get("lines", []))


def this_week():
    return "-".join(map(str, datetime.now().isocalendar()[:2]))


def mark_notices(state, text):
    """お知らせをメールで知らせた記録（同じ週に同じものを送らない．--notices と通常の実行で共用する）"""
    import watch
    os.environ["WATCH_STATE_DIR"] = state
    old = watch.load_state("notices_mailed.json", {})
    lines = set(notice_lines(text)) | (set(old.get("lines", [])) if old.get("week") == this_week() else set())
    watch.save_state("notices_mailed.json", {"week": this_week(), "lines": sorted(lines)})


def run_notices(args):
    """お知らせの確認だけを行う（毎日）．時刻表の PDF・のみバスは取得せず，クローンにも触らない（プレビューの内容を変えないため）"""
    import watch
    os.environ["WATCH_STATE_DIR"] = args.state
    nt = sh([sys.executable, "tools/watch/notices.py"], cwd=LOCAL_REPO, check=False)
    text = notice_text(nt)
    print(datetime.now().isoformat(timespec="seconds"), "お知らせの確認", text, sep="\n")
    if nt.returncode == 0:
        watch.save_state("notices_fail.json", {"streak": 0})
        return 0
    # 取得の失敗だけなら，続けて 2 回目から知らせる（一時的な接続の失敗でメールを送らない）
    only_fail = nt.returncode == 10 and "  キー: " not in text
    streak = watch.load_state("notices_fail.json", {}).get("streak", 0) + 1 if only_fail else 0
    watch.save_state("notices_fail.json", {"streak": streak})
    if only_fail and streak < FAIL_STREAK_MAIL:
        return 0
    if mailed_this_week(args.state, text):
        print("今週のメールで知らせた内容のため，送らない")
        return 0
    if args.no_mail:
        return 0
    send_mail("[時刻表] 公式のお知らせ（要手動）", text + "\n時刻表に反映が要るかを確認し，notices.py ack で登録してください（tools/watch/README.md）．")
    mark_notices(args.state, text)
    print("メールを送信した")
    return 0


def parse_args():
    ap = argparse.ArgumentParser()
    ap.add_argument("--clone", default=os.path.expanduser("~/project/tmp/dx-timetable-watch"))
    ap.add_argument("--source", default=LOCAL_REPO, help="クローン元（手元のリポジトリ）")
    ap.add_argument("--base", default="origin/main", help="作業ブランチの起点（クローン元の main．時刻表のデータだけを変えるブランチにするため）")
    ap.add_argument("--no-mail", action="store_true")
    ap.add_argument("--notices", action="store_true", help="公式のお知らせの確認だけを行う（毎日の実行用．取得は一覧 3 ページと，7 日ごとの本文だけ）")
    ap.add_argument("--state", default=None, help="定期実行の記録の置き場（既定は <clone>-state）")
    a = ap.parse_args()
    a.state = os.path.abspath(a.state or a.clone.rstrip("/") + "-state")  # 子のプロセスは別のディレクトリで動く
    return a


def run(args):
    """戻り値: (終了コード, 正常に動いたか, 失敗の理由)"""
    d = args.clone
    os.environ["WATCH_STATE_DIR"] = args.state  # 子のプロセス（watch.py・apply.py・run.py・notices.py）に渡す
    if not os.path.isdir(os.path.join(d, ".git")):
        os.makedirs(os.path.dirname(d), exist_ok=True)
        sh(["git", "clone", "-q", args.source, d], cwd=os.path.dirname(d))
    sh(["git", "remote", "set-url", "origin", args.source], cwd=d)
    sh(["git", "remote", "set-url", "--push", "origin", REMOTE], cwd=d)  # 取得は手元，push だけ GitHub
    sh(["git", "fetch", "-q", "origin"], cwd=d)  # 手元のリポジトリから（リモートのコードは入れない）
    # 作業はクローン上の一時的な状態（detached）で行い，変化があれば新しいブランチを作る
    sh(["git", "checkout", "-q", "-f", "--detach", args.base], cwd=d)
    sh(["git", "clean", "-qfd", "public/data"], cwd=d)

    w = sh([sys.executable, "tools/watch/watch.py", "--update-state"], cwd=d, check=False)
    a = sh([sys.executable, "tools/watch/apply.py"], cwd=d, check=False)
    # のみバス: 公式の時刻表の PDF が変わったときと 28 日ごとだけ全ページを確認する（キャッシュはクローンの cache/ に残る）
    n = sh([sys.executable, "run.py", "--auto"], cwd=os.path.join(d, "tools", "nomibus"), check=False)
    nomi_report = f"## のみバス\n" + (n.stdout[-1500:] if n.returncode == 0 else f"要手動: 取得・読み取りに失敗（終了コード {n.returncode}）\n{(n.stdout + n.stderr)[-1500:]}")
    if n.returncode != 0:  # 途中まで書いたのみバスの時刻表を反映しない
        for c in (["checkout", "-q", "--"], ["clean", "-qfd", "--"]):
            sh(["git", *c, "public/data/regular/nomi_*"], cwd=d, check=False)
    # 検査: 取得→読み取り→JSON の結果（変更・追加されたファイルと manifest）を検査し，落ちたら commit しない
    v = sh([sys.executable, "tools/watch/validate.py", "--changed"], cwd=d, check=False)
    gate = ""
    if v.returncode != 0:
        sh(["git", "checkout", "-q", "--", "public/data"], cwd=d, check=False)
        sh(["git", "clean", "-qfd", "public/data"], cwd=d, check=False)
        gate = f"## 検査に落ちたため反映していません（要手動）\n{v.stdout}"
        if any(l.startswith("✖") and "nomi_" in l for l in v.stdout.splitlines()):  # 公式の誤記が直ったことを拾うため，次回も全ページを確認する
            import watch
            watch.save_state("nomibus.json", {**watch.load_state("nomibus.json", {}), "full_at": None})
    missing = [x for x in v.stdout.splitlines() if "特別ダイヤが未登録" in x]  # validate.year_end_warnings．エラーではないため反映は止めず，メールで知らせる
    if missing:
        gate += "\n## 年末年始の特別ダイヤが未登録（要手動）\n" + "\n".join(missing) + "\n"
    pdf_note = [x for x in n.stdout.splitlines() if x.startswith("要手動")] if n.returncode == 0 else []
    if pdf_note:
        gate += "\n## のみバスの PDF の更新（要手動）\n" + "\n".join(pdf_note) + "\n"
    expiring = [x for x in v.stdout.splitlines() if "停留所の案内" in x]
    if expiring:
        gate += "\n## 停留所の案内（要手動）\n" + "\n".join(expiring) + "\n"
    # 公式のお知らせ: 時刻表の PDF が変わらない運休・土休日ダイヤ・臨時列車を，確認（ack）されるまで知らせる
    nt = sh([sys.executable, "tools/watch/notices.py"], cwd=d, check=False)
    unsent = nt.returncode != 0 and not mailed_this_week(args.state, notice_text(nt))
    other_gate = gate
    if nt.returncode != 0:
        gate += "\n## 未確認のお知らせ（要手動）\n" + notice_text(nt)
    PENDING[:] = [gate if unsent else other_gate] if unsent or other_gate else []
    changed = sh(["git", "status", "--porcelain", "public/data"], cwd=d).stdout.strip()
    src_err = "## エラー" in w.stdout  # 公式ページの取得失敗
    nomi_bad = n.returncode != 0
    crashed = [x for x in (("watch.py", w), ("apply.py", a), ("validate.py", v)) if x[1].returncode not in (0, 10, 1) or (x[0] != "validate.py" and x[1].returncode == 1)]
    ok = not src_err and not nomi_bad and not crashed
    note = "".join(f"{n} が異常終了（終了コード {r.returncode}）: {r.stderr[-300:]}\n" for n, r in crashed) + ("公式ページの取得失敗: " + w.stdout.split("## エラー")[-1][:300] if src_err else "") + (nomi_report if nomi_bad else "")
    needs = w.returncode == 10 or a.returncode == 10 or bool(changed) or bool(other_gate) or nomi_bad or bool(crashed) or unsent
    print(w.stdout, a.stdout, nomi_report, gate, sep="\n")
    if not needs:
        if ok and nt.returncode == 0 and os.path.exists(os.path.join(d, ".git", "last_mailed")):
            os.remove(os.path.join(d, ".git", "last_mailed"))  # 解消した後に同じことが起きたら，また知らせる
        return 0, ok, note
    fp = ""
    cl_report = ""
    if changed:
        # 変更履歴に，反映した時刻表の項目を加える（文は manifest の区間と期間から作る．公開の前にプレビューで確かめる）
        tool = os.path.join(d, "tools", "changelog", "changelog.py")
        if os.path.exists(tool):
            c = sh([sys.executable, tool, "--add-missing", datetime.now().strftime("%Y-%m-%d")], cwd=d, check=False)
            cl_report = "## 変更履歴\n" + (c.stdout if c.returncode == 0 else f"要手動: 変更履歴の項目を加えられなかった（終了コード {c.returncode}）\n{c.stderr[-500:]}")
        sh(["git", "add", "public/data", "tools/watch/state.json"], cwd=d)
        fp = data_fingerprint(d, args.base)
    flags = [f"nomi_bad={nomi_bad}", f"src_err={src_err}", "crashed=" + ",".join(x[0] for x in crashed)]
    digest = mail_key(fp, w.stdout, a.stdout, other_gate, flags)
    mark = os.path.join(d, ".git", "last_mailed")
    # 未確認のお知らせは，内容が同じでも週に 1 回は知らせ直す（unsent）
    if not unsent and os.path.exists(mark) and open(mark).read() == digest:
        PENDING.clear()
        print("前回のメールと同じ内容のため，ブランチも作らずメールも送らない")
        return 0, ok, note
    branch = "（ブランチなし．public/data の変更なし）"
    existing = same_branch(d, args.base, fp) if changed else None
    if existing:
        branch = existing
        sh(["git", "checkout", "-q", "-f", branch], cwd=d)  # プレビューと差分の案内が，既存のブランチの内容を指すようにする
        print(f"反映の内容が既存のブランチ {branch} と同じため，新しいブランチは作らない")
    elif changed:
        branch = new_branch_name(d)
        sh(["git", "switch", "-q", "-c", branch], cwd=d)
        sh(["git", "-c", "user.name=msato", "-c", "user.email=s2510070@jaist.ac.jp", "commit", "-q", "-m",
            "時刻表の改定を自動で反映（検知・解析．要確認）"], cwd=d)
    if changed:
        stat = sh(["git", "diff", "--stat", f"{args.base}..HEAD", "--", "public/data"], cwd=d).stdout
    else:
        stat = "（public/data の変更なし）"
    preview = preview_url(d)
    if existing:
        head = f"時刻表ソースの更新または期限切れを検知しました．反映の内容は既存のブランチ {branch} と同じため，新しいブランチは作っていません（push はしていません）．"
    elif changed:
        head = f"時刻表ソースの更新または期限切れを検知しました．ブランチ {branch} に反映して止めています（push はしていません）．"
    if changed:  # 既存のブランチのときも手順を入れる（以前は steps が未定義で例外になり，メールが届かなかった）
        steps = f"""## 確認と反映の流れ（あなたの作業は 1〜3）
1. プレビューで見る（手元の端末から ssh -L 8800:127.0.0.1:8800 <共有サーバー> のあとで開く）:
   {preview}
   差分: cd {d} && git show --stat HEAD && git diff {args.base} -- public/data/manifest.json
2. 問題なければ push する: cd {d} && git push -u origin {branch}
3. GitHub で {branch} → main の PR（Pull Request）を作り，確認して merge する（main への push で deploy.yml が GitHub Pages に公開する）
問題があれば何もしなくてよい（次回の実行で同じ内容は再送しない）．起点は手元の main（{args.base}）で，PR には時刻表のデータの変更だけが含まれる．main へのマージはあなたの確認と承認を取ってから行う．"""
    else:
        head = "時刻表ソースの更新または期限切れまたは未確認のお知らせを検知しましたが，自動で反映できたデータはありません（ブランチは作っていません）．"
        steps = "## あなたの作業\n下の「要手動」「検知レポート」の行を確認し，必要なら tools/admin/ で PDF を追加してください．"
    body = f"""{head}

{steps}
「要手動」の行は自動で反映していません．tools/admin/ で PDF を追加してください．

## 変更ファイル
{stat}
## 検知レポート
{w.stdout}
## 解析レポート
{a.stdout}
{nomi_report}
{cl_report}
{gate}"""
    if args.no_mail:
        print(body)
        return 0, ok, note
    send_mail(f"[時刻表] 更新を検知・確認待ち（{branch}）", body)
    with open(mark, "w") as f:
        f.write(digest)
    if nt.returncode != 0:
        mark_notices(args.state, notice_text(nt))
    PENDING.clear()
    print("メールを送信した")
    return 0, ok, note


if __name__ == "__main__":
    sys.exit(main())
