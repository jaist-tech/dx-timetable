#!/usr/bin/env python3
"""読み取った時刻表 JSON の検査（取得→読み取り→JSON の各段で正常に動いているかの確認）

使い方:
    python3 tools/watch/validate.py            # public/data の全ファイルと manifest を検査
    python3 tools/watch/validate.py --changed  # git で変更・追加された public/data のファイルだけ検査

検査の内容（落ちたものは commit せず「要手動」にする）:
  形式      路線・停留所・便の構造，時刻の書式，便ごとの時刻数＝停留所数（アプリが読める形）
  内容      便内の時刻が単調増加，有効期間の日付，各曜日の便が 0 件でない，同じ便が重複していない
  前回比    同じ区間の直前のバージョンと，路線の組・停留所の並び・便数（0.5〜2 倍）を比べる
  manifest  ファイルの実在，同じ区間の期間の重なり，期間の切れ目（警告）
"""
import argparse
import json
import os
import re
import subprocess
import sys
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
DATA = os.path.join(REPO, "public", "data")
TIME_RE = re.compile(r"^(\d{1,2}):([0-5]\d)$")
RATIO = (0.5, 2.0)
# 公式の資料そのものに誤りがあり，読み取りは正しいと確認済みの異常（ファイル名 → 路線 id）．増やすときは理由を書く
# 2026-12-29: 能美市の南廻りの 7:50 をここで検査から外していたが，路線の全部の誤りを隠すうえ，PDF の 6:50 で直せた．
# 公式の誤記は検査から外さず，別の資料で確かめた値を tools/nomibus/corrections.json などの訂正表で入れる．
KNOWN_SOURCE_ANOMALY = {}


def _minutes(t):
    m = TIME_RE.match(t)
    return int(m.group(1)) * 60 + int(m.group(2))


def check_doc(doc, prev=None):
    """1 ファイル分（{meta, routes}）の検査．エラーの文のリストを返す．prev は直前のバージョンの doc"""
    errs = []
    meta, routes = doc.get("meta") or {}, doc.get("routes")
    vf, vu = meta.get("valid_from"), meta.get("valid_until")
    for k, v in (("valid_from", vf), ("valid_until", vu)):
        if v is not None:
            try:
                date.fromisoformat(v)
            except (TypeError, ValueError):
                errs.append(f"{k} が日付でない: {v!r}")
    if vf is None and doc.get("meta", {}).get("apply_periods") is None:
        errs.append("valid_from が無い")
    if vf and vu and not errs and vu < vf:
        errs.append(f"有効期間が逆転: {vf}〜{vu}")
    if not routes or not isinstance(routes, list):
        return errs + ["routes が空"]
    for r in routes:
        rid = r.get("id", "?")
        stops, sch = r.get("stops"), r.get("schedules")
        if not stops or not all(isinstance(s, str) and s for s in stops):
            errs.append(f"{rid}: stops が不正")
            continue
        if not isinstance(sch, dict) or not sch:
            errs.append(f"{rid}: schedules が不正")
            continue
        for day, trips in sch.items():
            if not isinstance(trips, list):
                errs.append(f"{rid}/{day}: 便の一覧が配列でない")
                continue
            for i, trip in enumerate(trips):
                if len(trip) != len(stops):
                    errs.append(f"{rid}/{day} 便{i}: 時刻の数 {len(trip)} ≠ 停留所の数 {len(stops)}")
                    break
                times = [t for t in trip if t]
                bad = [t for t in times if not (isinstance(t, str) and TIME_RE.match(t))]
                if bad:
                    errs.append(f"{rid}/{day} 便{i}: 時刻の書式が不正 {bad[:2]}")
                    break
                if len(times) < 1:
                    errs.append(f"{rid}/{day} 便{i}: 時刻が 1 つも無い")
                    break
                mins = [_minutes(t) for t in times]
                # 日またぎ（23:59 → 0:02）は 12 時間以上戻ったときだけ許す
                if any(0 < a - b < 720 for a, b in zip(mins, mins[1:])):
                    errs.append(f"{rid}/{day} 便{i}: 時刻が単調増加でない {times[:6]}")
                    break
            # 時刻が 1 駅だけの便には乗車できない（2026-12-29．区間の中を通過する特急の列が IR の時刻表に残っていた）
            for i, trip in enumerate(trips):
                if isinstance(trip, list) and sum(1 for t in trip if t) < 2:
                    errs.append(f"{rid}/{day} 便{i}: 時刻が 2 駅に満たない {[t for t in trip if t]}")
                    break
            # 読み取りで同じ行を 2 回拾うと便数が水増しされる（2026-12-17 のリムジンの空港発 13:50 の例）
            seen = {}
            for i, trip in enumerate(trips):
                if not isinstance(trip, list):
                    continue
                key = tuple(trip)
                if key in seen:
                    errs.append(f"{rid}/{day} 便{i}: 便{seen[key]} と同じ便が重複 {[t for t in trip if t][:3]}")
                else:
                    seen[key] = i
        if not any(sch.get(d) for d in sch):
            errs.append(f"{rid}: すべての曜日で便が 0 件")
    if prev:
        pr = {r["id"]: r for r in prev.get("routes", [])}
        nr = {r["id"]: r for r in routes}
        if set(pr) != set(nr):
            errs.append(f"前回と路線の組が違う: 消えた {sorted(set(pr) - set(nr))} 増えた {sorted(set(nr) - set(pr))}")
        for rid in set(pr) & set(nr):
            if pr[rid]["stops"] != nr[rid]["stops"]:
                errs.append(f"{rid}: 停留所の並びが前回と違う")
            for day, old in pr[rid]["schedules"].items():
                new = nr[rid]["schedules"].get(day, [])
                if old and not (RATIO[0] <= len(new) / len(old) <= RATIO[1]):
                    errs.append(f"{rid}/{day}: 便数が前回 {len(old)} → {len(new)} と極端に変わった")
    return errs


def check_manifest(manifest, data_dir=DATA):
    """manifest の検査．(errors, warnings)"""
    errs, warns = [], []
    for kind in ("regular",):
        for seg, entries in (manifest.get(kind) or {}).items():
            for e in entries:
                if not os.path.exists(os.path.join(data_dir, kind, e["file"])):
                    errs.append(f"{seg}: {e['file']} が存在しない")
            es = sorted(entries, key=lambda e: e["valid_from"])
            for a, b in zip(es, es[1:]):
                au = a.get("valid_until")
                if au is None:  # 開いたままの旧エントリ（既存データにある．アプリは新しい方を選ぶ）
                    warns.append(f"{seg}: {a['file']} の valid_until が空のまま次の {b['file']} がある")
                elif au >= b["valid_from"]:
                    errs.append(f"{seg}: 期間が重なる {a['file']} と {b['file']}")
                elif date.fromisoformat(au) + timedelta(days=1) < date.fromisoformat(b["valid_from"]):
                    warns.append(f"{seg}: {au} から {b['valid_from']} の間に切れ目")
    nerr, nwarn = check_stop_notices(manifest, date.today(), data_dir)
    return errs + nerr, warns + year_end_warnings(manifest, date.today()) + nwarn


def check_stop_notices(manifest, today, data_dir=DATA, notices=None):
    """停留所の移設などの案内（stop_notices.json）の検査．戻り値は（エラー，警告）．
    until は公式の予定日のため，21 日前から過ぎた後まで，延長の有無の確認を求める（終わったら項目を消す）"""
    if notices is None:
        path = os.path.join(data_dir, "stop_notices.json")
        if not os.path.exists(path):
            return [], []
        with open(path, encoding="utf-8") as f:
            notices = json.load(f)["notices"]
    stops = {}
    for entries in (manifest.get("regular") or {}).values():
        for e in entries:
            p = os.path.join(data_dir, "regular", e["file"])
            if e["valid_until"] is None or e["valid_until"] >= today.isoformat():
                if os.path.exists(p):
                    with open(p, encoding="utf-8") as f:
                        for r in json.load(f)["routes"]:
                            stops.setdefault(r["id"], set()).update(r["stops"])
    errs, warns = [], []
    for n in notices:
        lack = [k for k in ("stop", "routes", "from", "until", "ja", "en", "source") if not n.get(k)]
        if lack or date.fromisoformat(n["from"]) > date.fromisoformat(n["until"]):
            errs.append(f"stop_notices {n.get('stop')}: 項目が足りないか期間が逆（{lack}）")
            continue
        miss = [r for r in n["routes"] if n["stop"] not in stops.get(r, set())]
        if miss and n["until"] >= today.isoformat():  # 改定で停留所が無くなったときに，時刻表の反映まで止めない
            warns.append(f"停留所の案内: {n['stop']} が路線の停留所の並びに無い {miss}．stop_notices.json を直す")
        if date.fromisoformat(n["until"]) - today <= timedelta(days=21):
            warns.append(f"停留所の案内の期限: {n['stop']} は {n['until']} まで．延長の有無を確認し，stop_notices.json を直すか消す（{n['source']}）")
    return errs, warns


# 年末年始に通常と違うダイヤになる区間（のみバスは毎年 1/1〜1/3 運休，鉄道とシャトルは毎年のお知らせで決まる）
YEAR_END_SEGMENTS = re.compile(r"^(nomi_|ir_ishikawa$|ishikawa_line$|shuttle_)")


def year_end_warnings(manifest, today):
    """12 月〜1/3 に，年末年始（12/29〜1/3）の特別ダイヤが未登録の区間を知らせる．
    2026-12-29 に，のみバスの運休と IR の土休日ダイヤの登録漏れが，書き起こしの注記から見つかった"""
    if not (today.month == 12 or (today.month == 1 and today.day <= 3)):
        return []
    y = today.year if today.month == 12 else today.year - 1
    lo, hi = f"{y}-12-29", f"{y + 1}-01-03"
    core = [date(y + 1, 1, d) for d in (1, 2, 3)]  # 三が日は 1 日でも欠けたら知らせる
    with open(os.path.join(DATA, "holidays.json"), encoding="utf-8") as f:
        holidays = set(json.load(f))
    # 鉄道は三が日に土休日ダイヤで走るため，土日・祝日に当たる日は登録が無くてよい（バスは運休するため登録が要る）
    auto = lambda seg, d: seg in ("ir_ishikawa", "ishikawa_line") and (d.weekday() >= 5 or d.isoformat() in holidays)  # noqa: E731
    sp = manifest.get("special") or {}
    periods = lambda seg: [p for e in sp.get(seg, []) for p in e.get("apply_periods") or []]  # noqa: E731
    miss = [seg for seg in manifest.get("regular") or {} if YEAR_END_SEGMENTS.match(seg)
            and not (any(p["from"] <= hi and p["until"] >= lo for p in periods(seg))
                     and all(auto(seg, d) or any(p["from"] <= d.isoformat() <= p["until"] for p in periods(seg)) for d in core))]
    return [f"{seg}: 年末年始（{lo}〜{hi}）の特別ダイヤが未登録．公式のお知らせを確認する" for seg in miss]


def previous_doc(manifest, seg, entry_file, data_dir=DATA, kind="regular"):
    """同じ区間で entry_file の 1 つ前のバージョンの doc（無ければ None）"""
    es = sorted((manifest.get(kind) or {}).get(seg, []), key=lambda e: e["valid_from"])
    names = [e["file"] for e in es]
    if entry_file in names:
        names = names[:names.index(entry_file)]
    if not names:
        return None
    with open(os.path.join(data_dir, kind, names[-1]), encoding="utf-8") as f:
        return json.load(f)


def seg_of(fname):
    return re.sub(r"_\d{4}-\d{2}-\d{2}_(\d{4}-\d{2}-\d{2}|null)\.json$", "", fname)


def check_file(path, manifest, data_dir=DATA):
    fname = os.path.basename(path)
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    errs = check_doc(doc, previous_doc(manifest, seg_of(fname), fname, data_dir))
    known = KNOWN_SOURCE_ANOMALY.get(fname, set())
    return [e for e in errs if not any(e.startswith(r + "/") for r in known)]


def committed_doc(path, repo=REPO):
    """同じファイル名で上書きされたときの，上書きの前の doc（commit 済みの内容．無ければ None）"""
    r = subprocess.run(["git", "show", "HEAD:" + os.path.relpath(path, repo)], cwd=repo, text=True, capture_output=True)
    return json.loads(r.stdout) if r.returncode == 0 else None


def check_overwritten(path, repo=REPO):
    """上書きで，路線・停留所の並び・便数が極端に変わっていないか（のみバスは，更新日が同じなら同じ名前で書く）"""
    old = committed_doc(path, repo)
    if old is None:
        return []
    with open(path, encoding="utf-8") as f:
        doc = json.load(f)
    return [e for e in check_doc(doc, old) if e not in check_doc(doc)]


def changed_files():
    out = subprocess.run(["git", "status", "--porcelain", "--untracked-files=all", "public/data/regular"],
                         cwd=REPO, text=True, capture_output=True).stdout
    return [os.path.join(REPO, l[3:].strip()) for l in out.splitlines() if l[3:].strip().endswith(".json")]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--changed", action="store_true")
    args = ap.parse_args()
    with open(os.path.join(DATA, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    files = changed_files() if args.changed else [
        os.path.join(DATA, "regular", n) for n in sorted(os.listdir(os.path.join(DATA, "regular"))) if n.endswith(".json")]
    bad = 0
    for p in files:
        if not os.path.exists(p):
            continue
        errs = check_file(p, manifest)
        if args.changed:
            errs += [e for e in check_overwritten(p) if e not in errs]
        for e in errs:
            print(f"✖ {os.path.basename(p)}: {e}")
            bad += 1
    me, mw = check_manifest(manifest)
    for e in me:
        print(f"✖ manifest {e}")
        bad += 1
    for w in mw:
        print(f"⚠ manifest {w}")
    print(f"検査 {len(files)} ファイル: エラー {bad} 件")
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
