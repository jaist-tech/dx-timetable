"""JAIST シャトルバス 特別ダイヤ（臨時ダイヤ）用パーサー

対応フォーマット（別紙1=鶴来線 / 別紙2=小松線 と同じ表構造のPDF）:
- 5月連休鶴来線特別ダイヤ（別紙１）.pdf   / 5月連休小松線特別ダイヤ（別紙２）.pdf   (GW)
- shuttle_turugi-summer.pdf              / shuttle_komatsu-summer.pdf              (夏季)

時刻表の表構造は上記いずれも共通。適用日の抽出は日別運行表（「N日 …特別ダイヤ運行」）を
1行ずつ読む方式なので、GWのような連続期間でも夏季のような飛び日でも正しく反映される。
サマリ行の区切り記号の揺れ（、 . , ～ から）にも依存しない。詳細は _extract_apply_periods を参照。
"""

import re
import pdfplumber
import pandas as pd
from datetime import date, timedelta


# 鶴来線 通常ダイヤの停留所別所要分パターン (中間時刻推定用)
# outbound: JAIST → 鶴来駅 (8 stops)
TSURUGI_OUTBOUND_STOPS = ["JAIST", "ハイテクセンター前", "宮竹ヘルスロード", "灯台笹", "岩本", "本鶴来", "鶴来本町", "鶴来駅"]
TSURUGI_OUTBOUND_OFFSETS = [0, 1, 3, 4, 5, 8, 10, 13]
# inbound: 鶴来駅 → JAIST (8 stops)
TSURUGI_INBOUND_STOPS = ["鶴来駅", "鶴来本町", "本鶴来", "岩本", "灯台笹", "宮竹ヘルスロード", "ハイテクセンター前", "JAIST"]
TSURUGI_INBOUND_OFFSETS = [0, 2, 3, 6, 7, 8, 10, 13]


# ----- 共通ユーティリティ -----

def _normalize_time(s):
    """'8:42' のような時刻文字列を正規化。'-' '空欄' なら None。"""
    if not s:
        return None
    s = str(s).strip()
    if not s or s == '-':
        return None
    m = re.match(r'(\d{1,2}):(\d{2})', s)
    if not m:
        return None
    return f"{int(m.group(1))}:{m.group(2)}"


def _t2m(t):
    h, m = t.split(':')
    return int(h) * 60 + int(m)


def _m2t(x):
    return f"{x // 60}:{x % 60:02d}"


# 全角→半角数字
_ZEN2HAN = str.maketrans('０１２３４５６７８９', '0123456789')

_MONTH_NAMES = {
    'jan': 1, 'january': 1, 'feb': 2, 'february': 2, 'mar': 3, 'march': 3,
    'apr': 4, 'april': 4, 'may': 5, 'jun': 6, 'june': 6,
    'jul': 7, 'july': 7, 'aug': 8, 'august': 8, 'sep': 9, 'sept': 9, 'september': 9,
    'oct': 10, 'october': 10, 'nov': 11, 'november': 11, 'dec': 12, 'december': 12,
}


def _han(s):
    """全角数字を半角に。"""
    return (s or '').translate(_ZEN2HAN)


def _month_name_to_num(name):
    return _MONTH_NAMES.get((name or '').strip().lower())


def _compress_dates(dates):
    """date のリストを連続区間ごとに [{'from','until'}, ...] へまとめる (飛び日対応)。"""
    if not dates:
        return []
    ds = sorted(set(dates))
    ranges = []
    start = prev = ds[0]
    for d in ds[1:]:
        if d == prev + timedelta(days=1):
            prev = d
        else:
            ranges.append((start, prev))
            start = prev = d
    ranges.append((start, prev))
    return [{'from': a.isoformat(), 'until': b.isoformat()} for a, b in ranges]


def _infer_year(text, month, day, ref_date=None):
    """見出しに年が無いときの年を決める。

    本文の西暦（例: 「December.29,2026～January.3,2027」）があればその最小値を使い，
    無ければ ref_date（既定は今日）に最も近い年にする（年末年始の PDF は 11〜12 月に掲載されるため）。
    """
    years = sorted({int(y) for y in re.findall(r'(20\d{2})', _han(text))})
    if years:
        return years[0]
    ref = ref_date or date.today()
    best = None
    for y in (ref.year - 1, ref.year, ref.year + 1):
        try:
            d = date(y, month, day)
        except ValueError:
            continue
        if best is None or abs((d - ref).days) < abs((best - ref).days):
            best = d
    return best.year if best else ref.year


def _parse_header_period(text, ref_date=None):
    """「2026年8月8日から8月16日までの期間は」「12月28日から1月4日までの期間は」
    → (year, (from_month, from_day), (until_month, until_day))。year は開始日の年。

    年が無い見出し（2026 年の年末年始の PDF）は _infer_year で年を決める。
    見つからなければ None。年・月の文脈を得るために使う。
    """
    t = _han(text)
    m = re.search(
        r'(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*から\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日',
        t,
    )
    if not m:
        return None
    sm, sd, em, ed = (int(g) for g in m.groups()[1:])
    y = int(m.group(1)) if m.group(1) else _infer_year(text, sm, sd, ref_date)
    return y, (sm, sd), (em, ed)


def _daily_table_dates(text, ref_date=None):
    """日別運行表 (「N日 … 特別ダイヤ運行」「N日 … 全便運休」) を1行ずつ読み，
    (特別ダイヤの日, 全便運休の日) の date のリストを返す。

    12 月から 1 月へ進んだら年を 1 つ進める（年末年始の PDF は年をまたぐ）。
    """
    hdr = _parse_header_period(text, ref_date)
    if not hdr:
        return [], []
    year, (start_month, _sd), (_em, _ed) = hdr
    cur_year, cur_month = year, start_month
    prev_day = None
    special_dates, suspended_dates = [], []
    for raw in text.splitlines():
        line = _han(raw)
        # 行頭が「(N月) N日」で始まる日別行だけを対象にする (☆行やヘッダ行は弾く)
        # 「N日（曜）」の形に限る（表の下の「12月29日～31日、1月3日の…運行表」のような文の行を日別行と誤らないため）
        m = re.match(r'\s*(?:(\d{1,2})\s*月)?\s*(\d{1,2})\s*日\s*[（(]\s*[月火水木金土日祝]', line)
        if not m:
            continue
        day = int(m.group(2))
        if m.group(1):
            month = int(m.group(1))
            if month < cur_month:
                cur_year += 1  # 12 月 → 1 月
            cur_month = month
        elif prev_day is not None and day < prev_day:
            # 月をまたいだ (日が前の行より小さくなった) → 翌月へ繰り上げ
            if cur_month == 12:
                cur_year += 1
            cur_month = cur_month % 12 + 1
        prev_day = day
        # 「特 別 ダ イ ヤ 運 行」「全 便 運 休」のような字間スペースを潰して判定
        despaced = re.sub(r'\s', '', raw)
        try:
            d = date(cur_year, cur_month, day)
        except ValueError:
            continue  # 不正な日付は無視
        if '全便運休' in despaced:
            suspended_dates.append(d)
        elif '特別ダイヤ' in despaced:
            special_dates.append(d)
    return special_dates, suspended_dates


def _apply_periods_from_daily_table(text, ref_date=None):
    """日別運行表の特別ダイヤ該当日だけを集約する。

    これが最も堅牢。☆サマリ行の区切り記号 (、 . , ～ から) の揺れに依存せず、
    通常運行・土日祝ダイヤの日は自動的に除外されるため飛び日も正しく反映される。
    """
    return _compress_dates(_daily_table_dates(text, ref_date)[0])


def _suspended_periods_from_daily_table(text, ref_date=None):
    """日別運行表の全便運休の日を集約する。"""
    return _compress_dates(_daily_table_dates(text, ref_date)[1])


def _expand_day_list(chunk, year, month):
    """'8,9,11～15' / '8.9.11~15' / '2から6' のような日リストを date 群に展開する。"""
    dates = []
    for tok in re.split(r'[,\.、\s]+', chunk.strip()):
        if not tok:
            continue
        rng = re.match(r'^(\d{1,2})\s*(?:[~～\-–]|から)\s*(\d{1,2})$', tok)
        if rng:
            a, b = int(rng.group(1)), int(rng.group(2))
            for d in range(a, b + 1):
                try:
                    dates.append(date(year, month, d))
                except ValueError:
                    pass
        elif re.match(r'^\d{1,2}$', tok):
            try:
                dates.append(date(year, month, int(tok)))
            except ValueError:
                pass
    return dates


def _apply_periods_from_summary(text):
    """☆サマリの英語行「Aug 8,9,11～15,2026」「May 2～6,2026」から適用日を抽出する (フォールバック)。"""
    t = _han(text)
    m = re.search(r'([A-Za-z]{3,9})\.?\s+([\d,\.、~～\-–\s]+?)\s*,?\s*(\d{4})\b', t)
    if m and _month_name_to_num(m.group(1)):
        month = _month_name_to_num(m.group(1))
        year = int(m.group(3))
        dates = _expand_day_list(m.group(2), year, month)
        if dates:
            return _compress_dates(dates)
    return []


def _apply_periods_from_header(text, ref_date=None):
    """ヘッダの「YYYY年M月D日からM月D日まで」全期間を1区間として返す (最も粗いフォールバック)。"""
    hdr = _parse_header_period(text, ref_date)
    if not hdr:
        return []
    year, (sm, sd), (em, ed) = hdr
    try:
        return [{
            'from': date(year, sm, sd).isoformat(),
            'until': date(year + (1 if em < sm else 0), em, ed).isoformat(),
        }]
    except ValueError:
        return []


def _extract_apply_periods(text, ref_date=None):
    """本文から特別ダイヤの適用日を抽出し apply_periods を返す。

    優先順位 (堅牢な方から):
      1) 日別運行表の「特別ダイヤ運行」行を集約 (飛び日を正確に反映)
      2) ☆サマリの英語行 (Aug 8,9,11～15,2026 等) のリスト・レンジ表記
      3) ヘッダの全期間レンジ (粗い最終手段)

    Returns: list of {'from': 'YYYY-MM-DD', 'until': 'YYYY-MM-DD'}
    """
    # 日別運行表に全便運休の日があれば，ヘッダの全期間（運休日を含む）で代用しない
    has_suspension = bool(_suspended_periods_from_daily_table(text, ref_date))
    for extractor in (
        lambda t: _apply_periods_from_daily_table(t, ref_date),
        _apply_periods_from_summary,
        None if has_suspension else (lambda t: _apply_periods_from_header(t, ref_date)),
    ):
        if extractor is None:
            continue
        periods = extractor(text)
        if periods:
            return periods
    return []


def _segment_key_prefix(segment_id):
    """schedule_key の接頭辞。区間ごとにキーを分けるために使う。

    'shuttle_komatsu' → 'komatsu' / 'shuttle_tsurugi' → 'tsurugi'。
    """
    if segment_id and segment_id.startswith('shuttle_'):
        return segment_id[len('shuttle_'):]
    return segment_id or ''


def _guess_schedule_identity(segment_id, apply_periods):
    """区間と適用期間から schedule_key / label_ja / label_en の初期値を推定する。

    schedule_key は区間ごとに異なるよう接頭辞を付ける
    (例: komatsu_summer_2026 / tsurugi_summer_2026)。月から季節を推定。
    管理画面フォームの下書きとして使うだけで、ユーザーがそのまま編集できる。
    """
    if not apply_periods:
        return {}
    first = apply_periods[0]['from']  # 'YYYY-MM-DD'
    year = int(first[:4])
    month = int(first[5:7])
    if month in (7, 8, 9):
        season, label_ja, label_en = 'summer', '夏季特別ダイヤ', 'Summer Special'
    elif month in (12, 1):
        season, label_ja, label_en = 'year_end', '年末年始特別ダイヤ', 'Year-end / New-year Special'
    elif month in (4, 5):
        season, label_ja, label_en = 'gw', 'GW特別ダイヤ', 'Golden Week Special'
    else:
        season, label_ja, label_en = 'special', '特別ダイヤ', 'Special Schedule'
    prefix = _segment_key_prefix(segment_id)
    schedule_key = f'{prefix}_{season}_{year}' if prefix else f'{season}_{year}'
    return {'schedule_key': schedule_key, 'label_ja': label_ja, 'label_en': label_en}


def _column_times(tbl, ncols):
    """表の各列の時刻を上から順に集める。セル内の改行で区切られた複数の時刻も 1 つずつ数える。"""
    cols = [[] for _ in range(ncols)]
    for row in tbl:
        for i, cell in enumerate((row or [])[:ncols]):
            for part in str(cell or '').split('\n'):
                t = _normalize_time(part)
                if t:
                    cols[i].append(t)
    return cols


def _check_pairs(name, deps, arrs, max_min=40):
    """発と着の時刻の数がそろい，各便の着が発の後で所要が max_min 分以内であることを確かめる。

    列の時刻を上から組にするため，片方の列だけ欠けた行があると組がずれる。そのときは読み取りを止める。
    """
    if len(deps) != len(arrs):
        raise ValueError(f'{name}: 発の時刻 {len(deps)} 個と着の時刻 {len(arrs)} 個が一致しない')
    for d, a in zip(deps, arrs):
        dur = _t2m(a) - _t2m(d)
        if not 0 < dur <= max_min:
            raise ValueError(f'{name}: {d} 発 {a} 着の所要 {dur} 分が範囲外')


# ----- 鶴来線特別ダイヤ -----

def _parse_tsurugi_special(pdf_path, ref_date=None):
    """鶴来線特別ダイヤPDF (別紙1形式) を解析。

    Returns: (apply_periods, [outbound_trips, inbound_trips])
      outbound_trips/inbound_trips: list of trip times (8要素ずつ、推定込み)
    """
    apply_periods = []
    outbound_trips = []
    inbound_trips = []

    with pdfplumber.open(pdf_path) as pdf:
        page = pdf.pages[0]
        text = page.extract_text() or ''
        apply_periods = _extract_apply_periods(text, ref_date)

        tables = page.extract_tables()
        if not tables:
            raise ValueError('no tables found in tsurugi special PDF')

        # 一番大きいテーブルを採用（サマリー表ではなく時刻表）
        tbl = max(tables, key=lambda t: len(t) * (len(t[0]) if t else 0))
        # 構造: 行=便、列=10列の停留所/方向
        # 列の意味:
        #   0: 野町駅(石川線上り)
        #   1: 新西金沢駅(石川線上り)
        #   2: 鶴来駅(石川線上り)
        #   3: 鶴来駅発(シャトルinbound)
        #   4: JAIST着(シャトルinbound)
        #   5: JAIST発(シャトルoutbound)
        #   6: 鶴来駅着(シャトルoutbound)
        #   7: 鶴来駅(石川線下り)
        #   8: 新西金沢駅(石川線下り)
        #   9: 野町駅(石川線下り)
        # 列ごとに時刻を上から集める。GW・夏季の PDF は 1 行 1 便，2026 年の年末年始の PDF は
        # 1 つのセルに全便の時刻が改行で入るため，セルを改行で分けてから列に積む。
        cols = _column_times(tbl, 10)
        out_deps, out_arrs = cols[5], cols[6]
        inb_deps, inb_arrs = cols[3], cols[4]
        for name, deps, arrs in (('JAIST発→鶴来駅着', out_deps, out_arrs), ('鶴来駅発→JAIST着', inb_deps, inb_arrs)):
            _check_pairs(name, deps, arrs)
        outbound_trips = [_expand_with_offsets(d, TSURUGI_OUTBOUND_OFFSETS) for d in out_deps]
        inbound_trips = [_expand_with_offsets(d, TSURUGI_INBOUND_OFFSETS) for d in inb_deps]

    return apply_periods, outbound_trips, inbound_trips


def _expand_with_offsets(start_time, offsets):
    """先頭時刻 + 所要分パターン → 各停留所の時刻リスト"""
    base = _t2m(start_time)
    return [_m2t(base + off) for off in offsets]


# ----- 小松線特別ダイヤ -----

def _parse_komatsu_special(pdf_path, ref_date=None):
    """小松線特別ダイヤPDF (別紙2形式) を解析。

    Returns: (apply_periods, outbound_trips, inbound_trips)
      outbound_trips/inbound_trips: list of [dep_time, arr_time] (2要素ずつ)
    """
    apply_periods = []
    outbound_trips = []
    inbound_trips = []

    with pdfplumber.open(pdf_path) as pdf:
        page = pdf.pages[0]
        text = page.extract_text() or ''
        apply_periods = _extract_apply_periods(text, ref_date)

        tables = page.extract_tables()
        if not tables:
            raise ValueError('no tables found in komatsu special PDF')

        tbl = max(tables, key=lambda t: len(t) * (len(t[0]) if t else 0))
        # 構造:
        #   col0: 便番号 ('１便' 等), col1: 大学発, col2: 小松駅着, col3: 小松駅発, col4: 大学着
        for row in tbl:
            if not row or len(row) < 5:
                continue
            cells = [_normalize_time(c) for c in row]
            out_dep = cells[1]
            out_arr = cells[2]
            inb_dep = cells[3]
            inb_arr = cells[4]
            if out_dep and out_arr:
                outbound_trips.append([out_dep, out_arr])
            if inb_dep and inb_arr:
                inbound_trips.append([inb_dep, inb_arr])

    return apply_periods, outbound_trips, inbound_trips


# ----- 公開API -----

def parse_special(pdf_path, segment_id, ref_date=None):
    """特別ダイヤPDFをパースして共通形式の dict を返す。

    Args:
      pdf_path: PDFファイルパス
      segment_id: 'shuttle_tsurugi' | 'shuttle_komatsu'

    Returns: parser_adapter._build_result と同じ形式
    """
    derived_fields = []  # PDFから取れず推定で埋めたフィールドの記録

    if segment_id == 'shuttle_tsurugi':
        apply_periods, out_trips, in_trips = _parse_tsurugi_special(pdf_path, ref_date)
        routes = [
            {
                "id": "tsurugi_outbound",
                "name": "JAISTシャトル 鶴来線（大学 → 鶴来駅）",
                "short_name": "鶴来線 下り",
                "color": "#4CAF50",
                "stops": list(TSURUGI_OUTBOUND_STOPS),
                "schedules": {"default": out_trips},
            },
            {
                "id": "tsurugi_inbound",
                "name": "JAISTシャトル 鶴来線（鶴来駅 → 大学）",
                "short_name": "鶴来線 上り",
                "color": "#2196F3",
                "stops": list(TSURUGI_INBOUND_STOPS),
                "schedules": {"default": in_trips},
            },
        ]
        # 鶴来線特別ダイヤPDFには中間停留所(JAIST と 鶴来駅 の間の6駅)の時刻が
        # 載っていないため、通常ダイヤの所要分パターンで推定している
        derived_fields.append({
            'field': 'routes[*].schedules.default[*][1..6]',
            'description': '中間停留所（ハイテクセンター前/宮竹ヘルスロード/灯台笹/岩本/本鶴来/鶴来本町）の時刻',
            'reason': 'PDFにはJAIST発と鶴来駅着の時刻のみ記載。通常ダイヤの所要分パターン (out: +0,+1,+3,+4,+5,+8,+10,+13 / in: +0,+2,+3,+6,+7,+8,+10,+13 分) で推定',
        })
    elif segment_id == 'shuttle_komatsu':
        apply_periods, out_trips, in_trips = _parse_komatsu_special(pdf_path, ref_date)
        routes = [
            {
                "id": "komatsu_outbound",
                "name": "JAISTシャトル 小松線（大学 → 小松駅）",
                "short_name": "小松線 下り",
                "color": "#FF9800",
                "stops": ["JAIST", "小松駅"],
                "schedules": {"default": out_trips},
            },
            {
                "id": "komatsu_inbound",
                "name": "JAISTシャトル 小松線（小松駅 → 大学）",
                "short_name": "小松線 上り",
                "color": "#E91E63",
                "stops": ["小松駅", "JAIST"],
                "schedules": {"default": in_trips},
            },
        ]
        # 小松線は始終点のみなので推定なし
    else:
        raise ValueError(f'special parser does not support segment: {segment_id}')

    if not apply_periods:
        valid_from = None
        valid_until = None
    else:
        valid_from = apply_periods[0]['from']
        valid_until = apply_periods[-1]['until']

    meta = {
        'valid_from': valid_from,
        'valid_until': valid_until,
        'apply_periods': apply_periods,
        'operator': 'JAISTシャトルバス',
        'note': '特別ダイヤ運行表（GW・連休等）',
    }
    # schedule_key / label_ja / label_en は管理画面フォームの下書きとして推定値を入れておく
    # (ユーザーがそのまま編集可能)。区間＋季節から区間ごとに異なるキーを付ける。
    meta.update(_guess_schedule_identity(segment_id, apply_periods))
    if derived_fields:
        meta['derived_fields'] = derived_fields

    return {
        'segment': segment_id,
        'kind': 'special',
        'meta': meta,
        'routes': routes,
    }


def _suspension_payload(special, suspended_periods):
    """全便運休の日の payload。路線は特別ダイヤと同じで便は 0。

    0 便のファイルを読み取りの失敗と区別するため meta.suspended を立てる（check_commit が検査する）。
    """
    segment_id = special['segment']
    base_key = special['meta'].get('schedule_key') or (
        f"{_segment_key_prefix(segment_id)}_{suspended_periods[0]['from'][:4]}")
    routes = [dict(r, schedules={'default': []}) for r in special['routes']]
    meta = {
        'valid_from': suspended_periods[0]['from'],
        'valid_until': suspended_periods[-1]['until'],
        'apply_periods': suspended_periods,
        'operator': 'JAISTシャトルバス',
        'note': '全便運休（特別ダイヤの PDF の日別運行表による）',
        'schedule_key': f'{base_key}_no_service',
        'label_ja': '全便運休',
        'label_en': 'No Service',
        'suspended': True,
    }
    return {'segment': segment_id, 'kind': 'special', 'meta': meta, 'routes': routes}


def parse_special_all(pdf_path, segment_id, ref_date=None):
    """特別ダイヤの PDF から，特別ダイヤの payload と（あれば）全便運休の payload を返す。"""
    special = parse_special(pdf_path, segment_id, ref_date)
    with pdfplumber.open(pdf_path) as pdf:
        text = pdf.pages[0].extract_text() or ''
    out = [special]
    suspended = _suspended_periods_from_daily_table(text, ref_date)
    if suspended:
        out.append(_suspension_payload(special, suspended))
    return out
