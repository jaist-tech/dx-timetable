"""IRいしかわ鉄道のパーサー"""
import json
import os
import glob
import re
import pdfplumber
import pandas as pd


# IR石川線の全駅（大聖寺→倶利伽羅の順 = 下り方向）
# 金沢を境に南側（大聖寺〜金沢）と北側（金沢〜倶利伽羅）に分かれる
STATIONS_SOUTH = [
    "大聖寺駅", "加賀温泉駅", "動橋駅", "粟津駅", "小松駅", "明峰駅", "能美根上駅",
    "小舞子駅", "美川駅", "加賀笠間駅", "西松任駅", "松任駅", "野々市駅", "西金沢駅", "金沢駅",
]
STATIONS_NORTH = [
    "金沢駅", "東金沢駅", "森本駅", "津幡駅", "倶利伽羅駅",
]

# PDFの駅名表記 → 正規化名のマッピング
STATION_NAME_MAP = {
    "大 聖 寺": "大聖寺駅",
    "加賀温泉": "加賀温泉駅",
    "動 橋": "動橋駅",
    "粟 津": "粟津駅",
    "小 松": "小松駅",
    "明 峰": "明峰駅",
    "能美根上": "能美根上駅",
    "小 舞 子": "小舞子駅",
    "美 川": "美川駅",
    "加賀笠間": "加賀笠間駅",
    "西 松 任": "西松任駅",
    "松 任": "松任駅",
    "野 々 市": "野々市駅",
    "西 金 沢": "西金沢駅",
    "金 沢": "金沢駅",
    "東 金 沢": "東金沢駅",
    "森 本": "森本駅",
    "津 幡": "津幡駅",
    "倶利伽羅": "倶利伽羅駅",
    "敦 賀": "敦賀駅",
    "福 井": "福井駅",
    "七 尾": "七尾駅",
    "富 山": "富山駅",
}


def normalize_station(raw):
    """PDF駅名を正規化"""
    if raw is None:
        return None
    s = str(raw).strip().replace("\n", "")
    if s == '' or s == 'nan' or s == 'None':
        return None
    return STATION_NAME_MAP.get(s, s)


def parse_time(raw, prefer_first=True):
    """時刻文字列をパース。'5:18' -> '5:18', None/空 -> None
    セルに改行区切りで複数時刻がある場合(例: '16:12\\n16:40'):
      prefer_first=True: 最初の時刻(着)を返す
      prefer_first=False: 最後の時刻(発)を返す
    """
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s == 'nan':
        return None
    # 改行区切りで複数時刻があるケース
    parts = s.split('\n')
    target = parts[0].strip() if prefer_first else parts[-1].strip()
    target = target.replace(" ", "")
    m = re.match(r'^(\d{1,2}):(\d{2})$', target)
    if m:
        h, mi = int(m.group(1)), m.group(2)
        return f"{h}:{mi}"
    # 単一値のケース（改行なし）
    s_clean = s.replace("\n", "").replace(" ", "")
    m = re.match(r'^(\d{1,2}):(\d{2})$', s_clean)
    if m:
        h, mi = int(m.group(1)), m.group(2)
        return f"{h}:{mi}"
    return None


class MarkError(ValueError):
    """運行条件の印を読めない・列車に割り当てられないとき．分類表（OPERATION_WORDS）に無い印も含む"""


# 「土休日」の後に続く語 → 運行条件．縦書きの印は pdfplumber のセルの文字列では崩れる（「土運休転日」など）ため，
# 文字の座標から縦の行を復元し，「土休日」の残りとその左の行からこの語を探す（2026-12-18．崩れた文字列の部分一致で 837M などを誤った）
OPERATION_WORDS = [
    ('運転休止', 'weekday_only'),   # あいの風ライナー（土休日運転休止）
    ('運休', 'weekday_only'),
    ('運転', 'weekend_only'),
    ('ワンマン', None),             # 土休日ワンマン（運行条件ではない）
]
TIME_CELL = re.compile(r'^\s*\d\s?\d?\s*:\s*\d\s?\d(\s*\n\s*\d\s?\d?\s*:\s*\d\s?\d)?\s*$')


def vertical_lines(chars):
    """文字を縦の行に分け，右の行から順に，行ごとに上から読んだ文字列のリストを返す（縦書きは右から読む）．
    同じ行とみなす x の差は文字の幅の半分まで（固定の pt にしないのは，改定で文字の大きさが変わっても合うようにするため）"""
    lines = []
    for c in sorted(chars, key=lambda c: (c['x0'] + c['x1']) / 2):
        xc, w = (c['x0'] + c['x1']) / 2, c['x1'] - c['x0']
        if lines and abs(lines[-1][0] - xc) < w * 0.5:
            lines[-1][1].append(c)
        else:
            lines.append([xc, [c]])
    return [''.join(c['text'] for c in sorted(cs, key=lambda c: c['top'])) for _, cs in reversed(lines)]


def classify_mark(lines):
    """縦の行（右から順）から運行条件を返す．印が無ければ 'daily'．
    「土休日」の後に OPERATION_WORDS の語が無い，語が食い違う，「土休日」の外に「土」「運」が残るときは MarkError"""
    ops = set()
    rest_text = ''.join(lines)
    for i, line in enumerate(lines):
        pos = line.find('土休日')
        if pos < 0:
            continue
        follow = line[pos + 3:] + (lines[i + 1] if i + 1 < len(lines) else '')
        for word, op in OPERATION_WORDS:
            if word in follow:
                if op:
                    ops.add(op)
                rest_text = rest_text.replace('土休日', '', 1).replace(word, '', 1)
                break
        else:
            raise MarkError(f"「土休日」の後の語が分類表に無い: {lines}")
    if '土' in rest_text or '運' in rest_text:
        raise MarkError(f"分類表に無い印: {lines}")
    if len(ops) > 1:
        raise MarkError(f"運行条件が食い違う印: {lines}")
    return ops.pop() if ops else 'daily'


def section_operations(page, table, data, row_range, id_row, columns, where=''):
    """1 区間（下りの南側・北側など）の列ごとの運行条件 {列: 条件}．
    印は列の中の，時刻でも列車番号でもないセルの文字から読む．列車の無い列に出た印は，
    x 方向で最も近い列車の列が 1 つに決まるときだけその列に割り当てる（1661M の印が右隣の空の列にある）"""
    def has_train(c):
        return any(data[r][c] and TIME_CELL.match(data[r][c]) for r in row_range)

    marks = {}
    for c in columns:
        chars = []
        for r in row_range:
            cell = table.rows[r].cells[c]
            txt = data[r][c] or ''
            if r == id_row or not cell or not txt.strip() or TIME_CELL.match(txt):
                continue
            x0, top, x1, bottom = cell
            chars += [ch for ch in page.chars if ch['text'].strip()
                      and x0 <= (ch['x0'] + ch['x1']) / 2 <= x1 and top <= (ch['top'] + ch['bottom']) / 2 <= bottom]
        lines = vertical_lines(chars)
        try:
            marks[c] = classify_mark(lines)
        except MarkError as e:
            raise MarkError(f"{where} 列{c}: {e}") from None

    # 運行条件は列の塗り（凡例の色）で決め，印の文字は照合にだけ使う（2026-12-29）．
    # 1656M（土休日運休，青の塗り）の印の文字が左隣の 654M の列にはみ出していて，文字の位置で割り当てると
    # 654M を土休日運休に，1656M を毎日にしていた．
    legend = legend_colors(page)
    ops = {}
    for c in columns:
        if not has_train(c):
            continue
        found = set()
        for r in row_range:
            if r == id_row or not (data[r][c] and TIME_CELL.match(data[r][c])):
                continue
            x0, top, x1, bottom = table.rows[r].cells[c]
            found.add(fill_operation(page, legend, (x0 + x1) / 2, (top + bottom) / 2))
        if len(found) != 1:
            raise MarkError(f"{where} 列{c}: 時刻のセルの塗りがそろわない（{sorted(map(str, found))}）")
        ops[c] = found.pop()
    trains = sorted(ops)
    for c in columns:  # 印の文字は，その列か左右の列車の列の塗りと合うことを確かめる．合わなければ止める
        if marks[c] == 'daily':
            continue
        near = [t for t in trains if abs(t - c) <= 1]
        if not any(ops[t] == marks[c] for t in near):
            raise MarkError(f"{where} 列{c}: 印（{marks[c]}）と合う塗りの列車が近くに無い（列 {near} の塗り {[ops[t] for t in near]}）")
    return ops


def legend_colors(page):
    """凡例の塗りの色 → 運行条件．凡例の矩形の右に「土休日運転休止」「土休日運転列車」の文字がある"""
    out = {}
    for r in page.rects:
        if not r.get('fill') or r.get('non_stroking_color') in (None, 0, 0.0, 1, 1.0, [0], [1]):
            continue
        cy = (r['top'] + r['bottom']) / 2
        txt = ''.join(ch['text'] for ch in sorted(page.chars, key=lambda ch: ch['x0'])
                      if r['x1'] < ch['x0'] < r['x1'] + 90 and abs((ch['top'] + ch['bottom']) / 2 - cy) < 6)
        if '土休日運転休止' in txt:
            out[tuple(r['non_stroking_color'])] = 'weekday_only'
        elif '土休日運転列車' in txt:
            out[tuple(r['non_stroking_color'])] = 'weekend_only'
    if set(out.values()) != {'weekday_only', 'weekend_only'}:
        raise MarkError(f"凡例の塗りの色を読めない（{out}）")
    return out


def fill_operation(page, legend, x, y):
    """点 (x, y) を覆う塗りの色から運行条件を返す．塗りが無いか白なら 'daily'，凡例に無い色なら止める"""
    colors = set()
    for r in page.rects:
        if r.get('fill') and r['x0'] <= x <= r['x1'] and r['top'] <= y <= r['bottom']:
            c = r.get('non_stroking_color')
            colors.add(tuple(c) if isinstance(c, (list, tuple)) else (c,))
    colors = {c for c in colors if any(v != 1 for v in c)}
    if colors - set(legend):
        raise MarkError(f"({x:.0f}, {y:.0f}) に凡例に無い塗りの色がある（{sorted(map(str, colors - set(legend)))}）")
    ops = {legend[c] for c in colors}
    if len(ops) > 1:
        raise MarkError(f"({x:.0f}, {y:.0f}) に凡例の色が 2 つ重なる")
    return ops.pop() if ops else 'daily'


def express_color(page):
    """凡例「赤色列車番号・・・特急列車」の文字の色．特急は別の料金が要るため時刻表に入れない（2026-12-29．
    3004M の津幡 11:24 発が普通列車として検索に出ていた）"""
    chars = sorted((c for c in page.chars if c['text'].strip()), key=lambda c: (round(c['top']), c['x0']))
    text = ''.join(c['text'] for c in chars)
    m = re.search(r'赤色列車番号・*特急列車', text)
    colors = {tuple(c['non_stroking_color']) for c in chars[m.start():m.end()]} if m else set()
    if len(colors) != 1:
        raise MarkError(f"凡例の特急の色を読めない（{colors}）")
    return colors.pop()


def without_express(trains, page, table, id_row, express, where=''):
    """列車番号が凡例の特急の色のものを除く．黒でも特急の色でもない番号は止める"""
    out = []
    for t in trains:
        x0, top, x1, bottom = table.rows[id_row].cells[t['col']]
        colors = {tuple(c['non_stroking_color']) for c in page.chars if c['text'].strip()
                  and x0 <= (c['x0'] + c['x1']) / 2 <= x1 and top <= (c['top'] + c['bottom']) / 2 <= bottom}
        if colors == {express}:
            continue
        if any(any(v != 0 for v in c) for c in colors) or not colors:
            raise MarkError(f"{where} {t['train_id']}: 列車番号の色が分からない（{colors}）")
        out.append(t)
    return out


def extract_trains_from_table(df, station_rows, col_start, col_end,
                              train_id_row=0, terminal_row=None):
    """
    テーブルから列車ごとのデータを抽出。
    station_rows: [(row_idx, station_name), ...] 駅の行位置と名前
    train_id_row: 列車番号が入っている行番号
    terminal_row: 終着駅の行番号（着時刻を使う）。Noneなら全駅で発時刻を使う。
    Returns: [{train_id, operation, times: {station: time}, col: int}, ...]
    """
    trains = []
    for c in range(col_start, col_end):
        # 列車番号を取得
        train_id_raw = str(df.iloc[train_id_row, c]).strip() if df.iloc[train_id_row, c] else ''
        # 列車番号がない列はスキップ（空列や特急の直通元情報）
        train_id_clean = re.sub(r'[^\dA-Za-zＭ]', '', train_id_raw.replace('\n', ''))
        if not train_id_clean:
            continue
        # Ｍ→Mに正規化
        train_id_clean = train_id_clean.replace('Ｍ', 'M')

        # 運行条件は呼び出し側が section_operations で決める
        operation = 'daily'

        # 各駅の時刻を取得
        times = {}
        has_any_time = False
        for row_idx, station_name in station_rows:
            # 終着駅は着時刻(prefer_first=True)、それ以外は発時刻
            # 改行区切りで「着\n発」の場合: 着=最初, 発=最後
            if row_idx == terminal_row:
                t = parse_time(df.iloc[row_idx, c], prefer_first=True)
            else:
                t = parse_time(df.iloc[row_idx, c], prefer_first=False)
            if t:
                times[station_name] = t
                has_any_time = True

        if has_any_time:
            trains.append({
                'train_id': train_id_clean,
                'operation': operation,
                'times': times,
                'col': c,
            })

    return trains


def apply_operations(trains, ops):
    for train in trains:
        if train['col'] not in ops:
            raise MarkError(f"{train['train_id']}: 時刻はあるが，運行条件を判定できない（列 {train['col']}）")
        train['operation'] = ops[train['col']]


def share_through_operation(north_trains, south_trains):
    """南側と北側で列車番号が同じ（直通）列車だけ，片側にある運行条件を他方にも当てる．
    同じ列でも南北で別の列車であることが多いため，列では共有しない（2026-12-18．327M などが 835M の印で平日のみになっていた）"""
    by_id = {}
    for t in north_trains + south_trains:
        by_id.setdefault(t['train_id'], []).append(t)
    for tid, ts in by_id.items():
        ops = {t['operation'] for t in ts} - {'daily'}
        if len(ops) > 1:
            raise MarkError(f"直通の列車 {tid} の運行条件が南北で食い違う: {sorted(ops)}")
        if ops:
            op = ops.pop()
            for t in ts:
                t['operation'] = op


def build_downbound_station_rows(df):
    """下りテーブルの駅行マッピングを構築"""
    rows = []
    for r in range(df.shape[0]):
        station = normalize_station(df.iloc[r, 1])
        dep_arr = str(df.iloc[r, 2]).strip() if df.iloc[r, 2] else ''
        if station in STATION_NAME_MAP.values():
            # 金沢の「着」と金沢以北の「発」を区別
            if station == "金沢駅":
                if dep_arr == '着':
                    rows.append((r, "金沢駅"))
                elif dep_arr == '列車':
                    # 金沢以北セクションの列車番号行 → スキップ
                    pass
            elif station == "津幡駅":
                # 津幡は着行と発行がある。発の時刻を使う
                if dep_arr == '発' or (df.iloc[r, 2] is None and r > 0):
                    # 発の行を探す
                    pass
                if dep_arr == '着':
                    rows.append((r, "津幡駅"))
            else:
                if dep_arr in ('発', '着'):
                    rows.append((r, station))
    return rows


def build_upbound_station_rows(df):
    """上りテーブルの駅行マッピングを構築"""
    rows = []
    for r in range(df.shape[0]):
        station = normalize_station(df.iloc[r, 1])
        dep_arr = str(df.iloc[r, 2]).strip() if df.iloc[r, 2] else ''
        if station in STATION_NAME_MAP.values():
            if station == "金沢駅":
                if dep_arr == '着':
                    rows.append((r, "金沢駅"))
                # 金沢の「列車」行はスキップ
            elif station == "津幡駅":
                if dep_arr == '着':
                    rows.append((r, "津幡駅"))
            else:
                if dep_arr in ('発', '発\n着', '着'):
                    rows.append((r, station))
    return rows


def merge_tables(trains_list_a, trains_list_b):
    """2つのテーブル（前半・後半）の列車リストを結合"""
    return trains_list_a + trains_list_b


def trains_to_schedule(trains, stations, day_type):
    """
    列車リストからスケジュール配列を構築。
    day_type: 'weekday' or 'weekend'
    """
    trips = []
    for train in trains:
        op = train['operation']
        # 日種に合わない列車は除外
        if day_type == 'weekday' and op == 'weekend_only':
            continue
        if day_type == 'weekend' and op == 'weekday_only':
            continue

        trip = [train['times'].get(station, '') for station in stations]
        if sum(1 for t in trip if t) >= 2:  # 区間の中の 1 駅だけに止まる列車（あいの風ライナーの金沢など）には乗車できない
            trips.append(trip)

    return trips


def sort_trips(trips, stations):
    """始発駅の時刻でソート"""
    def sort_key(trip):
        for t in trip:
            if t:
                parts = t.split(':')
                h = int(parts[0])
                m = int(parts[1])
                # 0〜3時台は翌日扱い
                if h < 4:
                    h += 24
                return h * 60 + m
        return 9999
    return sorted(trips, key=sort_key)


def extract_ir_ishikawa(pdf_path):
    """IR石川線のPDFから時刻表データを抽出"""
    valid_from = None

    all_down_south_trains = []  # 下り南側（大聖寺→金沢）
    all_down_north_trains = []  # 下り北側（金沢→倶利伽羅）
    all_up_north_trains = []    # 上り北側（倶利伽羅→金沢）
    all_up_south_trains = []    # 上り南側（金沢→大聖寺）

    with pdfplumber.open(pdf_path) as pdf:
        # バージョン情報 → valid_from
        text = pdf.pages[0].extract_text()
        m = re.search(r'(\d{4})年(\d{1,2})月(\d{1,2})日', text)
        if m:
            valid_from = f"{int(m.group(1))}-{int(m.group(2)):02d}-{int(m.group(3)):02d}"

        # ===== ページ0: 下り =====
        page0 = pdf.pages[0]
        page0_tables = page0.find_tables()   # 印の文字の座標を読むため，表の物を残す
        express = express_color(page0)

        for ti in [1, 2]:  # テーブル0は凡例、テーブル1,2が時刻表
            if ti >= len(page0_tables):
                continue
            data0 = page0_tables[ti].extract()
            df = pd.DataFrame(data0)
            station_rows = build_downbound_station_rows(df)

            # 南側区間（大聖寺〜金沢着）の駅行 — 列車番号はrow0
            south_rows = [(r, s) for r, s in station_rows
                          if s in STATIONS_SOUTH]

            # 北側区間（金沢発〜倶利伽羅）— 列車番号はrow20
            # 始発=金沢(発), 途中=東金沢,森本(発), 津幡(着),
            # 終着=倶利伽羅(発だが実質終着)
            north_rows = []
            tsubata_arr_row = None
            kanazawa_dep_found = False
            for r in range(df.shape[0]):
                if r <= 19:
                    continue
                dep_arr = str(df.iloc[r, 2]).strip() if df.iloc[r, 2] else ''
                station = normalize_station(df.iloc[r, 1])
                if dep_arr == '発':
                    if station and station in STATION_NAME_MAP.values():
                        north_rows.append((r, station))
                    elif station is None and not kanazawa_dep_found:
                        # 最初のstation=None+発 = 金沢発
                        north_rows.append((r, "金沢駅"))
                        kanazawa_dep_found = True
                    # 2回目のstation=None+発(=津幡発)は無視
                elif dep_arr == '着':
                    if station == "津幡駅":
                        tsubata_arr_row = r
            # 津幡: 着を使う（終着便は着のみ、通過便は着も発もある）
            if tsubata_arr_row is not None:
                north_rows.append((tsubata_arr_row, "津幡駅"))

            col_end = df.shape[1] - 1

            # 南側の終着駅=金沢着の行を特定
            south_terminal = None
            for row_idx, sname in south_rows:
                if sname == "金沢駅":
                    south_terminal = row_idx

            # 南側と北側を別々に抽出
            south_trains = extract_trains_from_table(
                df, south_rows, 3, col_end, train_id_row=0,
                terminal_row=south_terminal
            )
            # 北側: 倶利伽羅が終着だが「発」しかない。津幡着を終着扱い。
            north_trains = extract_trains_from_table(
                df, north_rows, 3, col_end, train_id_row=20,
                terminal_row=tsubata_arr_row
            )
            # 運行条件: 南側は行 0〜19（列車番号は行 0），北側は行 20 から（列車番号は行 20）
            cols = range(3, col_end)
            apply_operations(south_trains, section_operations(
                page0, page0_tables[ti], data0, range(0, 20), 0, cols, where=f'下り 表{ti} 南側'))
            apply_operations(north_trains, section_operations(
                page0, page0_tables[ti], data0, range(20, df.shape[0]), 20, cols, where=f'下り 表{ti} 北側'))
            share_through_operation(north_trains, south_trains)
            south_trains = without_express(south_trains, page0, page0_tables[ti], 0, express, f'下り 表{ti} 南側')
            north_trains = without_express(north_trains, page0, page0_tables[ti], 20, express, f'下り 表{ti} 北側')
            all_down_south_trains.extend(south_trains)
            all_down_north_trains.extend(north_trains)

        # ===== ページ1: 上り =====
        page1 = pdf.pages[1]
        page1_tables = page1.find_tables()

        for ti in range(len(page1_tables)):
            data1 = page1_tables[ti].extract()
            df = pd.DataFrame(data1)

            # 北側区間（倶利伽羅〜金沢着）— 列車番号はrow0
            # 始発=倶利伽羅(発), 途中=森本,東金沢(発), 津幡(発),
            # 終着=金沢(着)
            north_rows = []
            tsubata_arr_row = None
            tsubata_dep_row = None
            kanazawa_arr_row = None
            for r in range(df.shape[0]):
                if r > 11:
                    break
                station = normalize_station(df.iloc[r, 1])
                dep_arr = str(df.iloc[r, 2]).strip() if df.iloc[r, 2] else ''
                if station == "金沢駅" and dep_arr == '着':
                    kanazawa_arr_row = r
                    north_rows.append((r, "金沢駅"))
                elif station == "津幡駅":
                    if dep_arr == '着':
                        tsubata_arr_row = r
                    elif dep_arr == '発':
                        tsubata_dep_row = r
                elif station and station in STATION_NAME_MAP.values():
                    if dep_arr in ('発',):
                        north_rows.append((r, station))
                elif station is None and dep_arr == '発' and tsubata_arr_row is not None and tsubata_dep_row is None:
                    # 津幡着の直後のstation=None+発 = 津幡発
                    tsubata_dep_row = r
            # 津幡: 発を使う（途中駅）
            if tsubata_dep_row is not None:
                north_rows.append((tsubata_dep_row, "津幡駅"))
            elif tsubata_arr_row is not None:
                north_rows.append((tsubata_arr_row, "津幡駅"))

            # 南側区間（金沢発〜大聖寺）— 列車番号はrow12
            south_rows = []
            for r in range(12, df.shape[0]):
                station = normalize_station(df.iloc[r, 1])
                dep_arr = str(df.iloc[r, 2]).strip() if df.iloc[r, 2] else ''
                if station == "金沢駅" and dep_arr == '列車':
                    pass  # 列車番号行
                elif dep_arr == '発' and station is None:
                    # 金沢発（駅名セルが結合で空）
                    south_rows.append((r, "金沢駅"))
                elif station and station in STATION_NAME_MAP.values():
                    if dep_arr in ('発', '発\n着'):
                        south_rows.append((r, station))

            col_start = 3
            col_end = df.shape[1] - 1

            # 北側の終着駅=金沢着の行を特定
            north_terminal = None
            for row_idx, sname in north_rows:
                if sname == "金沢駅":
                    north_terminal = row_idx

            # 南側の終着駅=大聖寺の行を特定
            south_terminal = None
            for row_idx, sname in south_rows:
                if sname == "大聖寺駅":
                    south_terminal = row_idx

            # 北側と南側を別々に抽出
            north_trains = extract_trains_from_table(
                df, north_rows, col_start, col_end, train_id_row=0,
                terminal_row=north_terminal
            )
            south_trains = extract_trains_from_table(
                df, south_rows, col_start, col_end, train_id_row=12,
                terminal_row=south_terminal
            )
            # 運行条件: 北側は行 0〜11（列車番号は行 0），南側は行 12 から（列車番号は行 12）
            cols = range(col_start, col_end)
            apply_operations(north_trains, section_operations(
                page1, page1_tables[ti], data1, range(0, 12), 0, cols, where=f'上り 表{ti} 北側'))
            apply_operations(south_trains, section_operations(
                page1, page1_tables[ti], data1, range(12, df.shape[0]), 12, cols, where=f'上り 表{ti} 南側'))
            share_through_operation(north_trains, south_trains)
            north_trains = without_express(north_trains, page1, page1_tables[ti], 0, express, f'上り 表{ti} 北側')
            south_trains = without_express(south_trains, page1, page1_tables[ti], 12, express, f'上り 表{ti} 南側')
            all_up_north_trains.extend(north_trains)
            all_up_south_trains.extend(south_trains)

    # スケジュール構築 — 南側・北側を独立した路線として出力
    # 上り方向の駅順
    stations_up_north = list(reversed(STATIONS_NORTH))  # 倶利伽羅→金沢
    stations_up_south = list(reversed(STATIONS_SOUTH))   # 金沢→大聖寺

    route_configs = [
        ("ir_ishikawa_down_south", "IRいしかわ鉄道（大聖寺 → 金沢）",
         "IR石川 下り南", "#1565C0", STATIONS_SOUTH, all_down_south_trains),
        ("ir_ishikawa_down_north", "IRいしかわ鉄道（金沢 → 倶利伽羅）",
         "IR石川 下り北", "#1976D2", STATIONS_NORTH, all_down_north_trains),
        ("ir_ishikawa_up_north", "IRいしかわ鉄道（倶利伽羅 → 金沢）",
         "IR石川 上り北", "#C62828", stations_up_north, all_up_north_trains),
        ("ir_ishikawa_up_south", "IRいしかわ鉄道（金沢 → 大聖寺）",
         "IR石川 上り南", "#D32F2F", stations_up_south, all_up_south_trains),
    ]

    routes = []
    for route_id, name, short_name, color, stations, trains in route_configs:
        schedules = {}
        for day_type in ['weekday', 'weekend']:
            trips = trains_to_schedule(trains, stations, day_type)
            trips = sort_trips(trips, stations)
            schedules[day_type] = trips
        routes.append({
            "id": route_id,
            "name": name,
            "short_name": short_name,
            "color": color,
            "stops": stations,
            "schedules": schedules,
        })

    return valid_from, routes


def find_pdf(data_dir):
    """data_dir内のIR石川線PDFを探す"""
    candidates = glob.glob(os.path.join(data_dir, "IR_ishikawa*.pdf"))
    if candidates:
        return sorted(candidates)[-1]
    return None


def generate(data_dir, output_dir):
    """IR石川線の時刻表JSONを生成"""
    pdf_path = find_pdf(data_dir)
    if not pdf_path:
        print("  警告: IR石川線のPDFが見つかりません。")
        return None

    print(f"  IR石川線: {os.path.basename(pdf_path)}")
    version_date, routes = extract_ir_ishikawa(pdf_path)

    valid_from = version_date  # already in "YYYY-MM-DD" format from extract_ir_ishikawa

    final_data = {
        "meta": {
            "valid_from": valid_from,
            "valid_until": None,
            "operator": "IRいしかわ鉄道",
            "note": "時刻が空欄の箇所は、通過または停車設定なしです。",
        },
        "routes": routes,
    }

    output_path = os.path.join(output_dir, "ir_ishikawa.json")
    with open(output_path, 'w', encoding='utf-8') as f:
        json.dump(final_data, f, ensure_ascii=False, indent=2)

    for route in routes:
        for day_type in ['weekday', 'weekend']:
            trips = route['schedules'].get(day_type, [])
            print(f"    {route['short_name']} ({day_type}): {len(trips)}便")

    return output_path
