"""小松空港連絡バスのパーサー"""
import json
import os
import glob
import re
import pdfplumber
import pandas as pd


def parse_time(raw):
    """時刻文字列をパース。セミコロン(8;05)もコロンとして扱う"""
    if raw is None:
        return None
    s = str(raw).strip().replace(';', ':')
    m = re.match(r'^(\d{1,2}):(\d{2})$', s)
    if m:
        h, mi = int(m.group(1)), m.group(2)
        return f"{h}:{mi}"
    return None


FROM_AIRPORT_COLS = 6  # 発地・便名・☆印・到着時刻・バスの有無・自動運転バス


def split_tables(tables):
    """ページの表を (小松駅→小松空港, 小松空港→小松駅) の 2 つの DataFrame に分ける

    2026-11-30 までの PDF は左右の表が別の 2 つの表として読める．
    2026-12-01〜12-24 の PDF は左右が 1 つの表として読めるため，右の表の見出し「発地」の列で左右に分ける．
    """
    if len(tables) >= 2:
        return pd.DataFrame(tables[0]), pd.DataFrame(tables[1])
    if len(tables) == 1:
        df = pd.DataFrame(tables[0])
        for r in range(df.shape[0]):
            for c in range(1, df.shape[1]):
                if str(df.iloc[r, c] or '').strip() == '発地' and c + FROM_AIRPORT_COLS <= df.shape[1]:
                    return df.iloc[:, :c], df.iloc[:, c:c + FROM_AIRPORT_COLS]
    raise ValueError(f"小松駅発と小松空港発の表を分けられない（読めた表の数 {len(tables)}）")


def extract_to_airport(df):
    """テーブル0から小松駅→小松空港の便を抽出"""
    trips = []

    for r in range(df.shape[0]):
        cell1 = str(df.iloc[r, 1]) if df.iloc[r, 1] is not None else ''

        # --- 自動運転バス行: 「自動 HH:MM ... HH:MM」形式 ---
        auto_match = re.search(r'自動\s*(\d{1,2}[;:]\d{2})', cell1)
        if auto_match:
            dep_raw = auto_match.group(1)
            dep = parse_time(dep_raw)
            if not dep:
                continue
            # 小松空港着: col8 or セル末尾の時刻
            arr = parse_time(df.iloc[r, 8])
            if not arr:
                # セル内の最後の時刻を探す
                times_in_cell = re.findall(r'(\d{1,2}[;:]\d{2})', cell1)
                if len(times_in_cell) >= 2:
                    arr = parse_time(times_in_cell[-1])
            if dep and arr:
                trip = [""] * len(STOPS_TO_AIRPORT)
                trip[0] = dep   # 小松駅
                trip[7] = arr   # 小松空港
                trips.append({"type": "auto", "times": trip})
            continue

        # --- 通常便: col1に時刻がある行 ---
        # セルに改行区切りで2便入っているケースがある (例: '11:20\n12:20')
        lines = cell1.split('\n')
        for li, line in enumerate(lines):
            dep = parse_time(line.strip())
            if not dep:
                continue

            trip = []
            for ci in range(8):  # col1〜col8
                cell = str(df.iloc[r, ci + 1]) if df.iloc[r, ci + 1] is not None else ''
                cell_lines = cell.split('\n')
                # 同じ行インデックスの時刻を使う
                if li < len(cell_lines):
                    t = parse_time(cell_lines[li].strip())
                else:
                    t = None
                trip.append(t if t else "")

            if any(t for t in trip):
                trips.append({"type": "normal", "times": trip})

    return trips


# 空港発の表のバス情報の列（col4）の分類表．ここに無い文字は ValueError にして自動反映を止める（既定は拒否）．
# 2026-10-25 からの PDF の「ウィンター期間中、運休」を「バスあり」と読み，運休中の便から 12:50 発を作っていた反省による（2026-12-29）．
BUS_INFO_BUS = {'〇', '○'}                     # この行の航空便に合わせたバスが 1 台出る
BUS_INFO_JOINT = {'※'}                         # 次の結合セルの行と合わせて，両便の到着後に 1 台が出る
BUS_INFO_NO_BUS = [                            # この行のバスは無い（自動運転バスの列の定刻便だけは残す）
    re.compile(r'^他の接続バスをご利用ください。?$'),
    re.compile(r'^.{0,20}接続便をご利用ください。?$'),   # 例: 札幌ANA1174接続便をご利用ください。
    re.compile(r'^.{0,20}運休$'),                      # 例: ウィンター期間中、運休
]
MARKS_OK = {'', '☆'}                           # col2 の印（☆ はクローズドドア．便の有無は変わらない）
AUTO_TEXT_OK = {'', '自動運転バスは、', '立席乗車の時は,', '手動運転になります。', '※代替車両にて運行する', '場合がございます。'}


def _cell(df, r, c):
    """セルの文字．結合セルの続き（pdfplumber の None・pandas の NaN）は None を返す"""
    v = df.iloc[r, c]
    if v is None or (isinstance(v, float) and v != v):
        return None
    return str(v).strip()


def _plus(hm, minutes):
    h, m = hm.split(':')
    t = int(h) * 60 + int(m) + minutes
    return f"{t // 60}:{t % 60:02d}"


def classify_bus_info(info):
    """col4 の文字を 'bus'・'joint'・'no_bus'・'merged' に分ける．未登録の文字は ValueError"""
    if info is None:
        return 'merged'
    if info in BUS_INFO_BUS:
        return 'bus'
    if info in BUS_INFO_JOINT:
        return 'joint'
    if any(p.match(info) for p in BUS_INFO_NO_BUS):
        return 'no_bus'
    raise ValueError(f'空港発の表に未登録のバス情報がある: {info!r}（tools/parsers/limo_komatsu.py の分類表に登録するか，人が確認する）')


def extract_from_airport(df, text):
    """テーブル1から小松空港→小松駅の便を抽出

    空港→小松駅のバスは:
    - 航空便到着の約15分後に出発，小松駅まで概ね12分
    - 一部は自動運転バス(定刻発車，col5)
    - バス情報の列（col4）は分類表で読み，未登録の文字があれば ValueError（既定は拒否）
    - 「※」と，その下の結合セルの行は，両便の到着後に 1 台（遅い方の到着の 15 分後）
    """
    trips = []
    group = None  # 「※」の組: 到着時刻のリスト

    def close_group():
        nonlocal group
        if group:
            dep = _plus(max(group, key=lambda t: int(t.split(':')[0]) * 60 + int(t.split(':')[1])), 15)
            trips.append({"type": "normal", "times": [dep, _plus(dep, 12)], "flight": "※"})
        group = None

    for r in range(df.shape[0]):
        # col0=発地, col1=便名, col2=☆マーク等, col3=到着時刻, col4=バス情報, col5=自動運転バス
        origin = _cell(df, r, 0) or ''
        flight = _cell(df, r, 1) or ''
        arr_time = parse_time(_cell(df, r, 3))
        if not arr_time:
            continue
        mark = _cell(df, r, 2) or ''
        if mark not in MARKS_OK:
            raise ValueError(f'空港発の表に未登録の印がある: {mark!r}（{flight}）')
        auto_raw = _cell(df, r, 5) or ''
        auto_time = parse_time(auto_raw)
        if not auto_time and auto_raw not in AUTO_TEXT_OK:
            raise ValueError(f'自動運転バスの列に未登録の文字がある: {auto_raw!r}（{flight}）')
        kind = classify_bus_info(_cell(df, r, 4))
        origin_clean = re.sub(r'[※①②③④⑤○◎☆△□]', '', origin).strip()

        if kind == 'merged':
            if group is None:
                raise ValueError(f'バス情報が結合セルの続きだが，上に「※」の行が無い（{flight}）')
            group.append(arr_time)
        else:
            close_group()
            if kind == 'joint':
                group = [arr_time]
            elif kind == 'bus':
                dep = _plus(arr_time, 15)
                trips.append({"type": "normal", "times": [dep, _plus(dep, 12)], "flight": flight, "origin": origin_clean})
        if auto_time:  # 自動運転バス(定刻発車)は別便
            trips.append({"type": "auto", "times": [auto_time, _plus(auto_time, 12)], "flight": flight, "origin": origin_clean})
    close_group()
    return trips


def find_pdf(data_dir):
    """data_dir内の小松空港バスPDFを探す"""
    candidates = glob.glob(os.path.join(data_dir, "limo_komatsu*.pdf"))
    if candidates:
        return sorted(candidates)[-1]
    return None


STOPS_TO_AIRPORT = [
    "小松駅", "西町", "浜田町", "桜木町", "城南町", "浮柳", "浮柳西", "小松空港",
]

STOPS_FROM_AIRPORT = [
    "小松空港", "小松駅",
]


def generate(data_dir, output_dir):
    """小松空港連絡バスの時刻表JSONを生成"""
    pdf_path = find_pdf(data_dir)
    if not pdf_path:
        print("  警告: 小松空港バスのPDFが見つかりません。")
        return None

    print(f"  小松空港バス: {os.path.basename(pdf_path)}")

    with pdfplumber.open(pdf_path) as pdf:
        page = pdf.pages[0]
        text = page.extract_text()
        tables = page.extract_tables()
        df0, df1 = split_tables(tables)

    # 有効期間を抽出
    version_match = re.search(
        r'(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日\s*[～~]\s*(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日',
        text,
    )
    if version_match:
        valid_from = f"{version_match.group(1)}-{int(version_match.group(2)):02d}-{int(version_match.group(3)):02d}"
        valid_until = f"{version_match.group(4)}-{int(version_match.group(5)):02d}-{int(version_match.group(6)):02d}"
    else:
        valid_from = None
        valid_until = None

    # 小松駅→小松空港
    to_airport_trips = extract_to_airport(df0)
    to_airport_schedule = [trip["times"] for trip in to_airport_trips]

    # 小松空港→小松駅
    from_airport_trips = extract_from_airport(df1, text)
    from_airport_schedule = [trip["times"] for trip in from_airport_trips]
    from_airport_schedule.sort(
        key=lambda t: int(t[0].split(':')[0]) * 60 + int(t[0].split(':')[1])
    )

    routes = [
        {
            "id": "limo_komatsu_to_airport",
            "name": "小松空港連絡バス（小松駅 → 小松空港）",
            "short_name": "空港バス 小松駅発",
            "color": "#6A1B9A",
            "note": "「自動」は自動運転バス（途中バス停通過）",
            "stops": STOPS_TO_AIRPORT,
            "schedules": {
                "weekday": to_airport_schedule,
                "weekend": to_airport_schedule,
            },
        },
        {
            "id": "limo_komatsu_from_airport",
            "name": "小松空港連絡バス（小松空港 → 小松駅）",
            "short_name": "空港バス 小松空港発",
            "color": "#4A148C",
            "note": "航空便到着の約15分後発車。小松駅まで概ね12分。時刻は目安です。",
            "stops": STOPS_FROM_AIRPORT,
            "schedules": {
                "weekday": from_airport_schedule,
                "weekend": from_airport_schedule,
            },
        },
    ]

    final_data = {
        "meta": {
            "valid_from": valid_from,
            "valid_until": valid_until,
            "operator": "小松空港連絡バス",
            "note": "小松空港→小松駅の時刻は航空便到着の約15分後発車・約12分運行の推定値です。正確な時刻は元のPDFデータをご確認ください。",
        },
        "routes": routes,
    }

    output_path = os.path.join(output_dir, "limo_komatsu.json")
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(final_data, f, ensure_ascii=False, indent=2)

    for route in routes:
        print(f"    {route['short_name']}: {len(route['schedules']['weekday'])}便")

    return output_path
