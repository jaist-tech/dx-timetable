#!/usr/bin/env python3
"""のみバス時刻表 更新ツール

能美市公式サイトから時刻表HTMLを取得・パースし、
public/data/regular/nomi_*.json および manifest.json を更新する。

使い方:
    cd tools/nomibus
    python3 run.py              # キャッシュ再利用 + 差分のみ更新
    python3 run.py --fetch      # キャッシュを破棄して全ページを再取得
    python3 run.py --refresh    # 条件付き GET で更新分だけ再取得
    python3 run.py --auto       # 公式の PDF が変わったときと 28 日ごとだけ --refresh を行う（定期実行用）
    python3 run.py --dry-run    # public/ を書き換えずに変更内容だけ表示

通常の更新フロー:
    1. python3 run.py          # 実行
    2. 出力の "変更あり" / "変更なし" を確認
    3. git diff public/data/   # 差分確認
    4. git add / commit / push

注意:
    --fetch を付けると能美市サーバへHTTPリクエストが発生する。
    ダイヤ改正後など本当に最新データが必要なときだけ使うこと。
    通常は --fetch なし(キャッシュ利用)で十分。
"""
import argparse
import glob
import json
import os
import shutil
import sys
from datetime import datetime, timezone, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC_DATA = os.path.join(HERE, "..", "..", "public", "data")
REGULAR_DIR = os.path.join(PUBLIC_DATA, "regular")
MANIFEST_PATH = os.path.join(PUBLIC_DATA, "manifest.json")
CACHE_DIR = os.path.join(HERE, "cache")
INTERMEDIATE_DIR = os.path.join(HERE, "intermediate")

JST = timezone(timedelta(hours=9))


def step_fetch(force: bool, refresh: bool = False):
    """Step 1: HTML キャッシュ取得"""
    print("=== Step 1: クロール ===")
    import crawl
    crawl.REFRESH = refresh
    if refresh:
        print("  --refresh: 条件付き GET で更新のあったページだけ再取得します（キャッシュは残す）")
    if force:
        print("  --fetch: cache/ を削除して全ページ再取得します")
        if os.path.isdir(CACHE_DIR):
            shutil.rmtree(CACHE_DIR)
    failed = crawl.main()
    if failed:
        print(f"取得に失敗したページが {len(failed)} 件あるため中断します")
        sys.exit(2)


FULL_DAYS = 28  # 公式の PDF に変化が無くても，この日数ごとに全ページを確認する（PDF に出ない HTML だけの修正を拾う）
FOLLOW_DAYS = 14  # PDF が変わってからこの日数は，実行のたびに全ページを確認する（ページの更新が PDF より遅れることがあるため）
GUIDE_URL = "https://www.city.nomi.lg.jp/docs/1760.html"  # 時刻表の PDF を掲載しているページ


def pdf_signature():
    """公式の時刻表 PDF の {URL: [更新日時, 大きさ]}（ページ 1 件の GET と，PDF ごとの HEAD だけ）"""
    import re
    import watch
    _, _, body = watch.fetch(GUIDE_URL)
    page = watch.strip_comments(body.decode("utf-8", "replace"))
    urls = sorted({u for u, t in watch.links(page, GUIDE_URL) if "時刻表" in t and re.search(r"(?i)\.pdf(\?|$)", u)})
    if not urls:
        raise RuntimeError(f"時刻表の PDF のリンクが無い（ページの構造の変更の可能性）{GUIDE_URL}")
    out = {}
    for u in urls:
        _, h, _ = watch.fetch(u, method="HEAD")
        out[u] = [h.get("Last-Modified") or h.get("ETag"), h.get("Content-Length")]
    return out


def need_full(state, sig, today, cached):
    """全ページを確認する理由．不要なら None"""
    from datetime import date
    if not state.get("full_at") or not state.get("pages"):
        return "済んだ全ページの確認の記録が無い"
    if not cached:  # 欠けたまま作ると，路線が廃止されたことになる
        return "前回読めたページのキャッシュが欠けている"
    if state.get("sig") != sig:
        return "公式の時刻表の PDF が変わった"
    if today <= (state.get("follow") or ""):
        return f"公式の時刻表の PDF が変わってから {FOLLOW_DAYS} 日以内（{state['follow']} まで）"
    if (date.fromisoformat(today) - date.fromisoformat(state["full_at"])).days >= FULL_DAYS:
        return f"前回の全ページの確認（{state['full_at']}）から {FULL_DAYS} 日たった"
    return None


def stop_if_line_vanished(results, today):
    """定期実行では，運行中の路線のデータが無くなったら反映しない（工事中の案内のページなどを，路線の廃止と扱わない）"""
    with open(MANIFEST_PATH, encoding="utf-8") as f:
        regular = json.load(f).get("regular", {})
    gone = [seg for _, _, status, seg in results if status == "skipped"
            and any(e.get("valid_until") is None and e.get("valid_from", "") <= today for e in regular.get(seg, []))]
    if gone:
        print("運行中の路線の時刻表を読めないため中断します（廃止なら README の手順で手で反映する）: " + ", ".join(gone))
        sys.exit(3)


def step_auto(today):
    """定期実行: 公式の PDF が変わったときと FULL_DAYS ごとだけ全ページを確認し，それ以外はキャッシュから作る

    戻り値: 変換まで成功した後に保存する記録（全ページを確認しなかったときは None）"""
    import crawl
    import watch
    if not os.environ.get("WATCH_STATE_DIR"):
        sys.exit("--auto は前回の記録の置き場（環境変数 WATCH_STATE_DIR）が要る．手で全ページを確認するときは --refresh を使う")
    state = watch.load_state("nomibus.json", {})
    cached = all(os.path.exists(crawl.cache_path(p)) and os.path.getsize(crawl.cache_path(p)) > 0 for p in state.get("pages", []))
    try:
        sig = pdf_signature()
    except watch.Refused:
        raise
    except Exception:  # noqa: BLE001
        sig = state.get("sig")
        if need_full(state, sig, today, cached) is None:
            raise
    why = need_full(state, sig, today, cached)
    if why is None:
        print(f"公式の時刻表の PDF に変化なし．全ページの確認は省略（前回 {state['full_at']}）")
        crawl.OFFLINE = True
        step_fetch(False)
        return None
    print(f"全ページを確認する: {why}")
    # 途中で失敗したら新旧のページがキャッシュに混ざるため，終わるまで「済んだ記録」を消しておく（次回も全ページを確認する）
    watch.save_state("nomibus.json", {**state, "full_at": None})
    crawl.KNOWN = set(state.get("pages", []))
    crawl.SEEN.clear()
    step_fetch(False, refresh=True)
    follow = state.get("follow") if today <= (state.get("follow") or "") else None
    if state.get("sig") and state["sig"] != sig:
        follow = (datetime.strptime(today, "%Y-%m-%d") + timedelta(days=FOLLOW_DAYS)).strftime("%Y-%m-%d")
    return {"full_at": today, "sig": sig, "pages": sorted(crawl.SEEN), "follow": follow}


def pdf_notice(done, results):
    """PDF が変わったのに，ページの時刻に差が無いときの知らせ（follow の間．文は同じ内容の再送を避けるため変えない）"""
    if not done or not done.get("follow") or any(status in ("written", "new_version") for _, _, status, _ in results):
        return None
    return f"要手動: のみバスの公式の時刻表の PDF が更新されたが，各ページの時刻に変化が無い．PDF を確認する（{done['follow']} までは実行のたびに全ページを確認する）{GUIDE_URL}"


def step_parse():
    """Step 2: HTML → 中間JSON"""
    print("\n=== Step 2: パース ===")
    # intermediate/ をクリアして再生成（前回の残骸を防ぐ）
    if os.path.isdir(INTERMEDIATE_DIR):
        for f in glob.glob(os.path.join(INTERMEDIATE_DIR, "*.json")):
            os.remove(f)
    import parse
    parse.main()


def step_convert(added_at: str, fallback_valid_from: str):
    """Step 3: 中間JSON → nomi_*.json"""
    print("\n=== Step 3: 変換 ===")
    import convert
    convert.ADDED_AT = added_at
    convert.FALLBACK_VALID_FROM = fallback_valid_from
    return convert.convert()  # [(fname, n_routes, status, segment), ...]


def _parse_fname(fname):
    """ファイル名から (segment, valid_from, valid_until) を取得する。
    fname: "nomi_renkei_kitamawari_2026-03-14_null.json"
    """
    parts = fname.replace(".json", "").split("_")
    valid_until_str = parts[-1]   # "null" or "2026-12-31"
    valid_from_str  = parts[-2]   # "2026-03-14"
    segment = "_".join(parts[:-2])
    valid_until = None if valid_until_str == "null" else valid_until_str
    return segment, valid_from_str, valid_until


def update_manifest(convert_results, today_str: str, dry_run: bool):
    """convert() の結果を manifest.json に反映する。

    - 新規ファイル (written): エントリを追加
    - 新バージョン (new_version): 古いエントリの valid_until を前日に設定し、新エントリを追加
    - 変更なし (unchanged): manifest は触らない
    - スキップ (skipped): 路線廃止の可能性。manifest の既存エントリの valid_until を前日に設定する
    """
    print("\n=== Step 4: manifest.json 更新 ===")
    with open(MANIFEST_PATH, encoding="utf-8") as f:
        manifest = json.load(f)
    regular = manifest.setdefault("regular", {})
    changed = False

    from datetime import date, timedelta
    yesterday = (date.fromisoformat(today_str) - timedelta(days=1)).isoformat()

    for rec in convert_results:
        fname, n_routes, status, segment = rec

        if status == "unchanged":
            continue  # manifest は触らない

        if status == "skipped":
            # データなし = 廃止路線の可能性。既存の open-ended エントリを閉じる。
            existing = regular.get(segment, [])
            closed = False
            for e in existing:
                if e.get("valid_until") is None and e.get("valid_from", "") <= today_str:
                    e["valid_until"] = yesterday
                    print(f"  廃止 {segment}: valid_until={yesterday} に設定")
                    closed = True
                    changed = True
            if not closed:
                print(f"  スキップ (データなし): {segment} (manifest 変更なし)")
            regular[segment] = existing
            continue

        # written / new_version
        seg2, valid_from, valid_until = _parse_fname(fname)
        new_entry = {"file": fname, "valid_from": valid_from, "valid_until": valid_until}
        existing = regular.get(segment, [])

        if status == "new_version":
            # 旧エントリのうち valid_until が None のものを閉じる（新バージョンの valid_from の前日．重ならないように）
            day_before_new = (date.fromisoformat(valid_from) - timedelta(days=1)).isoformat()
            for e in existing:
                if e.get("valid_until") is None and e.get("file") != fname:
                    e["valid_until"] = day_before_new
                    print(f"  旧バージョン終了: {e['file']} → valid_until={day_before_new}")
            # 同一ファイル名が既にあれば上書き、なければ追加
            idx = next((i for i, e in enumerate(existing) if e.get("file") == fname), None)
            if idx is not None:
                existing[idx] = new_entry
            else:
                existing.append(new_entry)
            print(f"  新バージョン追加: {fname}")
        else:  # written (初回)
            idx = next((i for i, e in enumerate(existing) if e.get("file") == fname), None)
            if idx is not None:
                existing[idx] = new_entry
                print(f"  UPD {segment}: {fname}")
            else:
                existing.append(new_entry)
                print(f"  NEW {segment}: {fname}")

        regular[segment] = existing
        changed = True

    if not changed:
        print("  変更なし")

    if not dry_run and changed:
        with open(MANIFEST_PATH, "w", encoding="utf-8") as f:
            json.dump(manifest, f, ensure_ascii=False, indent=2)
        print("  manifest.json を更新しました")
    elif dry_run and changed:
        print("  [dry-run] manifest.json は更新しませんでした")


def print_summary(convert_results):
    """実行結果のサマリを表示する"""
    print("\n=== サマリ ===")
    for fname, n_routes, status, segment in convert_results:
        if status == "written":
            print(f"  書き出し:   {fname}  ({n_routes} routes)")
        elif status == "new_version":
            print(f"  新バージョン: {fname}  ({n_routes} routes)")
        elif status == "unchanged":
            print(f"  変更なし:   {fname}")
        elif status == "skipped":
            print(f"  スキップ:   {segment} (データなし)")
    print("\ngit diff public/data/ で変更内容を確認してください")


def main():
    parser = argparse.ArgumentParser(
        description="のみバス時刻表を能美市サイトから取得して public/data/ を更新する"
    )
    parser.add_argument(
        "--fetch", action="store_true",
        help="cache/ を削除して全ページを再取得する（ダイヤ改正後に使用）"
    )
    parser.add_argument(
        "--refresh", action="store_true",
        help="キャッシュを残し，条件付き GET（ETag / Last-Modified）で更新のあったページだけ再取得する（定期実行用）"
    )
    parser.add_argument(
        "--auto", action="store_true",
        help="公式の時刻表の PDF が変わったときと 28 日ごとだけ --refresh を行い，それ以外は取得しない（定期実行用）"
    )
    parser.add_argument(
        "--dry-run", action="store_true",
        help="manifest.json を書き換えずに変換結果だけ表示する"
    )
    args = parser.parse_args()

    # カレントディレクトリを tools/nomibus/ に変更（import が通るように）
    os.chdir(HERE)
    sys.path.insert(0, HERE)
    sys.path.insert(0, os.path.join(HERE, "..", "watch"))

    now = datetime.now(JST)
    added_at = now.strftime("%Y-%m-%dT%H:%M:%S+09:00")
    today_str = now.strftime("%Y-%m-%d")
    print(f"のみバス時刻表更新ツール  実行時刻: {added_at}")
    print(f"出力先: {os.path.relpath(REGULAR_DIR)}\n")

    done = None
    if args.auto:
        done = step_auto(today_str)
    else:
        step_fetch(args.fetch, args.refresh)
    step_parse()
    results = step_convert(added_at, today_str)
    if args.auto:
        stop_if_line_vanished(results, today_str)
    update_manifest(results, today_str, args.dry_run)
    note = pdf_notice(done, results)
    if note:
        print(note)
    if done:  # 読み取り・変換に失敗したときは，次回も全ページを確認する
        import watch
        watch.save_state("nomibus.json", done)
    print_summary(results)


if __name__ == "__main__":
    main()
