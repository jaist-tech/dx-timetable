#!/usr/bin/env python3
"""元資料（PDF）と解析結果を，パーサーと別の経路で照合し，食い違えば自動反映を止める検査（2026-12-29）

空港バスのパーサーが「ウィンター期間中、運休」の行を「バスあり」と読み，運休中の便から 12:50 発を作っていた．
パーサーの出力と既存の JSON の一致だけを見ていたため，元資料との食い違いを検知できなかった．その反省で 2 つの層を置く．

層 1（機械）: PDF の各行から時刻・空白を除いた文字（残りの文字）を，区間ごとの登録表 known_text.json と比べる．
       未登録の行が 1 つでもあれば止める．新しい注記（運休・日付限定の変更など）が加わった PDF は，必ず人が見る．
層 3（AI）: PDF のページの画像を claude -p に書き起こさせ，解析結果と便の単位で比べる．
       AI は公開を止める判定にだけ使い，AI の結果でデータを書き換えない．失敗・タイムアウトも止める側に倒す．
       結果は PDF のハッシュ・解析結果のハッシュ・プロンプトの版でキャッシュし，同じ資料を 2 回読ませない．

使い方（要 pdfplumber．uv run --with pdfplumber --with pandas python tools/watch/source_gate.py ...）:
    source_gate.py text 区間 PDF...            # 層 1: 未登録の行を表示
    source_gate.py approve-text 区間 PDF...    # 層 1: 人が PDF を見て確かめた後，その PDF の行を登録する
    source_gate.py ai 区間 JSON PDF...         # 層 3: 公開データの JSON と PDF を AI の書き起こしで照合する
環境変数 SOURCE_GATE_AI=0 で層 3 を止める（試験用．止めた場合は「AI 照合なし」として要手動にする）．
"""
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
KNOWN_TEXT = os.path.join(HERE, "known_text.json")
AI_CACHE = os.path.join(HERE, "ai_cache")
PROMPT_VERSION = "2026-12-29.1"
AI_MODEL = os.environ.get("SOURCE_GATE_MODEL", "claude-opus-5-5")
AI_BUDGET_USD = 5
AI_TIMEOUT_S = 1800

TIME_RE = re.compile(r"\d{1,2}\s*[:;：]\s*\d{2}")


# 運行の条件を書いた行．日付・時刻の違いも止める条件にする（「12/1 は運休」が「12/8 は運休」に変わっても便の時刻は変わらない）
CONDITION_RE = re.compile(r"運休|休止|休業|変更|臨時|遅|早発|除く|限定|限り|通過|\d分|所要|運転日|運行日|運行しな|運行いたしま")


# ---------- 層 1: 残りの文字の登録表 ----------

def residual(line):
    """行から時刻と空白を除き，数字を # にし，NFKC で正規化した文字．数字と記号だけの行は '' にする．
    運行の条件を書いた行（CONDITION_RE）は，日付と時刻を残す"""
    s = unicodedata.normalize("NFKC", line)
    if CONDITION_RE.search(re.sub(r"\s+", "", s)):
        return re.sub(r"\s+", "", s)
    s = TIME_RE.sub("", s)
    s = re.sub(r"\s+", "", s)
    s = re.sub(r"\d+", "#", s)  # 日付・便名の数字の違いでは止めない（毎月の期間の書き換えで止まり続けないように．時刻と便は層 3 が見る）
    if not re.search(r"[^\d\W_]", s):  # 文字（かな・漢字・英字）を含まない
        return ""
    return s


def residual_lines(pdf_paths):
    """PDF の全ページの行の残りの文字の一覧（重複を除き，出た順）"""
    import pdfplumber
    out = []
    for p in pdf_paths:
        with pdfplumber.open(p) as pdf:
            for page in pdf.pages:
                for line in (page.extract_text() or "").splitlines():
                    r = residual(line)
                    if r and r not in out:
                        out.append(r)
    return out


def load_known():
    if not os.path.exists(KNOWN_TEXT):
        return {}
    with open(KNOWN_TEXT, encoding="utf-8") as f:
        return json.load(f)


def unknown_lines(segment, pdf_paths):
    known = set(load_known().get(segment, {}))
    return [r for r in residual_lines(pdf_paths) if r not in known]


def source_name(path):
    """資料のファイル名（apply.py が pdf_cache に付けるハッシュを除く）"""
    return re.sub(r"^[0-9a-f]{12}_", "", os.path.basename(path))


def removed_conditions(segment, pdf_paths):
    """前に登録した同じ名前の資料にあり，今の資料から消えた運行の条件の行（運休の取り消しなど）"""
    names, now = {source_name(p) for p in pdf_paths}, set(residual_lines(pdf_paths))
    return [r for r, v in load_known().get(segment, {}).items()
            if names & set(v["source"]) and r not in now and CONDITION_RE.search(r)]


def approve_text(segment, pdf_paths):
    known = load_known()
    seg = known.setdefault(segment, {})
    added = 0
    for p in pdf_paths:
        lines = residual_lines([p])
        for r in [r for r, v in seg.items() if source_name(p) in v["source"] and r not in lines]:  # 同じ名前の資料から消えた行
            seg[r]["source"].remove(source_name(p))
            if not seg[r]["source"]:  # 同じ文言が復活したときに，また未登録として止める
                del seg[r]
        for r in lines:
            if r not in seg:
                seg[r] = {"source": [], "approved": datetime.date.today().isoformat()}
                added += 1
            if source_name(p) not in seg[r]["source"]:
                seg[r]["source"].append(source_name(p))
    with open(KNOWN_TEXT, "w", encoding="utf-8") as f:
        json.dump(known, f, ensure_ascii=False, indent=1, sort_keys=True)
        f.write("\n")
    return added


# ---------- 層 3: AI の書き起こしとの照合 ----------

SEGMENT_HINTS = {
    "limo_komatsu": (
        "北鉄の小松空港連絡バス．小松駅→小松空港は表の時刻をそのまま書く（「自動」の行は自動運転バスで途中の停留所を通過するため，途中は \"\"）．"
        "小松空港→小松駅は PDF の記載どおり航空便の到着のおよそ 15 分後に出て小松駅まで 12 分とし，バスが出る行ごとに [到着+15分, 到着+27分] を書く．"
        "「他の接続バスをご利用ください」「…接続便をご利用ください」「運休」の行はバスを書かない．"
        "「※」の行とその下の結合セルの行は，両便の到着後に 1 台が出るため，遅い方の到着の 15 分後の 1 便にする．"
        "自動運転バスの列（定刻発車）の時刻は，別の便 [その時刻, その時刻+12分] として書く．"
        "注記にある日付限定の遅着・早発・運休は便の列に反映せず，表の時刻で書き，service_notes に原文を残す．"
        "weekday と weekend は同じ便にする（PDF に曜日の区別が無いため）．"
    ),
    "shuttle_komatsu": "JAIST シャトル小松線．表の発車・到着の時刻を書く．曜日・日付で運行しない便の注記に注意し，service_notes に原文を残す．",
    "shuttle_tsurugi": "JAIST シャトル鶴来線．表の時刻を停留所の順に書く．通過・停車しない欄は \"\"．曜日・日付で運行しない便の注記に注意する．",
    "ishikawa_line": "北陸鉄道石川線．平日の PDF を weekday，土休日の PDF を weekend に書く．通過・始発前・終着後の欄は \"\"．",
    "ir_ishikawa": "IR いしかわ鉄道．停留所の並びに出てくる駅だけを書く．運転日の印（平日のみ・土休日運休など）に従って weekday・weekend に分ける．"
        "赤色の列車番号の列車（特急）と，路線の停留所のうち 1 駅にしか時刻が無い列車は書かない．"
        "金沢 → 倶利伽羅の路線の津幡駅は「着」の時刻を書く（ほかの路線は「発」．終着駅は「着」）．",
}

SCHEMA = {
    "type": "object",
    "properties": {
        "routes": {"type": "array", "items": {"type": "object", "properties": {
            "id": {"type": "string"},
            "schedules": {"type": "object", "additionalProperties": {
                "type": "array", "items": {"type": "array", "items": {"type": "string"}}}},
        }, "required": ["id", "schedules"]}},
        "service_notes": {"type": "array", "items": {"type": "string"}},
        "uncertain": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["routes", "service_notes", "uncertain"],
}


def skeleton(payload):
    """解析結果から時刻を抜いた骨組み（AI に時刻を見せないため）"""
    return {"meta": {k: v for k, v in (payload.get("meta") or {}).items() if k in ("valid_from", "valid_until", "apply_periods", "label_ja")},
            "routes": [{"id": r["id"], "name": r.get("name"), "stops": r["stops"], "schedule_keys": list(r["schedules"])}
                       for r in payload["routes"]]}


def _sha(b):
    return hashlib.sha256(b).hexdigest()


def render_pages(pdf_paths, out_dir, resolution=160):
    import pdfplumber
    names = []
    for i, p in enumerate(pdf_paths):
        with pdfplumber.open(p) as pdf:
            for j, page in enumerate(pdf.pages):
                n = f"src{i + 1}_page{j + 1}.png"
                page.to_image(resolution=resolution).save(os.path.join(out_dir, n))
                names.append(n)
    return names


def build_prompt(segment, sk, images):
    return (
        "あなたは時刻表の書き起こし係です．作業の場所にある次の画像（PDF のページ）を Read で開き，表を正確に書き起こしてください．\n"
        f"画像: {', '.join(images)}\n"
        "細かい数字は，必要なら同じ画像を何度も見て確かめてください．推測で埋めず，自信の無い箇所は uncertain に書いてください．\n"
        f"区間の説明: {SEGMENT_HINTS.get(segment, '')}\n"
        "出力の形: routes の各要素は下の骨組みの id ごとに 1 つ．schedules のキーは骨組みの schedule_keys と同じにし，"
        "各便は停留所（stops）の順に時刻 H:MM（0 埋めしない．例 8:05）を並べ，通過・停車しない・記載なしは \"\" にする．便は出発の順に並べる．\n"
        "運行に影響する注記（運休・休止・日付限定・曜日限定など）は service_notes に原文で書く．\n"
        "骨組み（時刻は含めていない）:\n" + json.dumps(sk, ensure_ascii=False, indent=1)
    )


def run_claude(work_dir, prompt):
    cmd = ["claude", "-p", "--restricted", "--tools", "Read", "--allowedTools", "Read", "--permission-mode", "dontAsk",
           "--strict-mcp-config", "--no-session-persistence", "--model", AI_MODEL, "--effort", "high",
           "--max-budget-usd", str(AI_BUDGET_USD), "--output-format", "json", "--json-schema", json.dumps(SCHEMA, ensure_ascii=False),
           prompt]
    env = dict(os.environ)
    env.pop("BOARD_HUB_ID", None)
    r = subprocess.run(cmd, cwd=work_dir, env=env, text=True, capture_output=True, timeout=AI_TIMEOUT_S, stdin=subprocess.DEVNULL)
    if r.returncode:
        raise RuntimeError(f"claude -p が終了コード {r.returncode}: {r.stderr[-300:]}")
    res = json.loads(r.stdout)
    so = res.get("structured_output")
    if not isinstance(so, dict):
        raise RuntimeError(f"構造化出力が無い: {str(res.get('result'))[:300]}")
    return so, {"cost_usd": res.get("total_cost_usd"), "model": AI_MODEL}


def _norm_trip(trip):
    out = []
    for t in trip:
        t = (t or "").strip()
        if t:
            m = re.match(r"^(\d{1,2}):(\d{2})$", t)
            t = f"{int(m.group(1))}:{m.group(2)}" if m else t
        out.append(t)
    return tuple(out)


def derived_columns(payload):
    """解析が推定で埋めた停留所の位置（JAIST シャトル鶴来線の特別ダイヤの中間の 6 停留所．derived_fields の「[1..6]」）"""
    out = set()
    for f in payload.get("derived_fields") or (payload.get("meta") or {}).get("derived_fields") or []:
        m = re.search(r"\[(\d+)\.\.(\d+)\]$", f.get("field", ""))
        if m:
            out |= set(range(int(m.group(1)), int(m.group(2)) + 1))
    return out


def compare(payload, transcript):
    """解析結果と書き起こしの便の食い違いの一覧（空なら一致）"""
    problems = []
    skip = derived_columns(payload)  # PDF に無く，所要の分から作った停留所の時刻は比較しない
    norm = lambda x: tuple(t for i, t in enumerate(_norm_trip(x)) if i not in skip)  # noqa: E731
    tr = {r.get("id"): r for r in transcript.get("routes") or []}
    have = {r["id"]: set(r["schedules"]) for r in payload["routes"]}
    for rid, t in tr.items():  # 書き起こしにだけある路線・曜日区分（解析の欠落）
        extra = sorted(k for k, v in (t.get("schedules") or {}).items() if v and k not in have.get(rid, set()))
        if rid not in have or extra:
            problems.append(f"{rid}: 解析に無い路線・曜日区分が書き起こしにある {extra}")
    for r in payload["routes"]:
        t = tr.get(r["id"])
        if t is None:
            problems.append(f"{r['id']}: 書き起こしに路線が無い")
            continue
        for k, trips in r["schedules"].items():
            if k not in (t.get("schedules") or {}):
                problems.append(f"{r['id']} {k}: 書き起こしに曜日区分が無い")
                continue
            a = sorted(norm(x) for x in trips)
            b = sorted(norm(x) for x in t["schedules"][k])
            only_a = [x for x in a if x not in b]
            only_b = [x for x in b if x not in a]
            if only_a or only_b or len(a) != len(b):
                problems.append(f"{r['id']} {k}: 解析のみ {['/'.join(x) for x in only_a]} 書き起こしのみ {['/'.join(x) for x in only_b]}（便数 {len(a)}・{len(b)}）")
    return problems


def ai_check(segment, pdf_paths, payload):
    """層 3．戻り値は（食い違いの一覧，記録）．AI の失敗は食い違い 1 件として返す（止める側に倒す）"""
    if os.environ.get("SOURCE_GATE_AI", "1") == "0":
        return ["AI 照合なし（SOURCE_GATE_AI=0）"], {}
    sk = skeleton(payload)
    blobs = b"".join(open(p, "rb").read() for p in pdf_paths)
    # 書き起こしは時刻を見せずに作るため，キーは PDF・骨組み・プロンプトの版・区間の説明・モデルだけにする（誤りを仕込んだ試験で AI を呼び直さない）
    key = _sha(blobs + json.dumps(sk, ensure_ascii=False, sort_keys=True).encode() + PROMPT_VERSION.encode() + SEGMENT_HINTS.get(segment, "").encode() + AI_MODEL.encode())
    os.makedirs(AI_CACHE, exist_ok=True)
    cache = os.path.join(AI_CACHE, f"{segment}_{key[:16]}.json")
    if os.path.exists(cache):
        with open(cache, encoding="utf-8") as f:
            rec = json.load(f)
    else:
        rec = {"segment": segment, "pdfs": [os.path.basename(p) for p in pdf_paths], "pdf_sha256": _sha(blobs),
               "prompt_version": PROMPT_VERSION, "at": datetime.datetime.now().isoformat(timespec="seconds")}
        err = None
        for _attempt in range(2):  # 失敗は 1 回だけ再試行する
            try:
                with tempfile.TemporaryDirectory() as td:
                    images = render_pages(pdf_paths, td)
                    rec["transcript"], rec["run"] = run_claude(td, build_prompt(segment, sk, images))
                err = None
                break
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {e}"
        if err:
            return [f"AI 照合に失敗（{err[:300]}）"], rec
        with open(cache, "w", encoding="utf-8") as f:
            json.dump(rec, f, ensure_ascii=False, indent=1)
    problems = compare(payload, rec["transcript"])
    if rec["transcript"].get("uncertain"):
        rec["uncertain"] = rec["transcript"]["uncertain"]
    return problems, rec


def text_reasons(segment, pdf_paths):
    """層 1 だけの止める理由"""
    unk = unknown_lines(segment, pdf_paths)
    out = [f"未登録の文言 {len(unk)} 行（例: {' ／ '.join(unk[:5])[:300]}）．人が PDF を確かめた後に approve-text で登録する"] if unk else []
    gone = removed_conditions(segment, pdf_paths)
    if gone:
        out.append(f"登録済みの条件の行が資料から消えた {len(gone)} 行（例: {' ／ '.join(gone[:3])[:300]}）")
    return out


def gate(segment, pdf_paths, payload, notes=None):
    """層 1 と層 3 をまとめて行う．戻り値は止める理由の一覧（空なら通す）．
    notes に list を渡すと，書き起こしの注記（運休・日付限定）と自信の無い箇所を加える．便の時刻が一致しても
    日付限定の運休は時刻の照合では見つからない（2026-12-29 に注記を読み捨てて漏れた）ため，呼ぶ側が必ず報告に出す"""
    reasons = text_reasons(segment, pdf_paths)
    problems, rec = ai_check(segment, pdf_paths, payload)
    if notes is not None:
        tr = rec.get("transcript") or {}
        one = lambda x: re.sub(r"\s+", " ", x)  # 1 件を 1 行にする（run_local.py が行の単位で変化を見る）  # noqa: E731
        notes += [f"{segment}: 注記: {one(x)}" for x in tr.get("service_notes") or []] + [f"{segment}: 自信の無い箇所: {one(x)}" for x in tr.get("uncertain") or []]
    reasons += [f"AI の書き起こしと不一致: {p}" for p in problems]
    return reasons


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    cmd, seg = argv[0], argv[1]
    if cmd == "text":
        for r in unknown_lines(seg, argv[2:]):
            print(r)
        return 0
    if cmd == "approve-text":
        print(f"登録 {approve_text(seg, argv[2:])} 行（{KNOWN_TEXT}）")
        return 0
    if cmd == "ai":
        with open(argv[2], encoding="utf-8") as f:
            payload = json.load(f)
        problems, rec = ai_check(seg, argv[3:], payload)
        print(json.dumps({"problems": problems, "uncertain": rec.get("uncertain"), "run": rec.get("run")}, ensure_ascii=False, indent=1))
        return 1 if problems else 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
