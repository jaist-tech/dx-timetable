"""IR いしかわ鉄道のパーサーの運行条件（土休日運休・土休日運転など）の試験

    uv run --with pdfplumber --with pandas python -m unittest discover -s tools/parsers -p 'test_*.py'
    IR_ISHIKAWA_PDF=…/20260314.pdf を付けると，実物の PDF の便数も確かめる（PDF は commit しない）

2026-12-18 に，縦書きの印の崩れた文字列の部分一致と，南北の列での印の共有のため，土休日の 16 便を誤っていた．
"""
import json
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import ir_ishikawa as ir  # noqa: E402


def ch(text, x, top, w=6.0):
    return {'text': text, 'x0': x - w / 2, 'x1': x + w / 2, 'top': top, 'bottom': top + w}


def column(text, x, top=0.0, w=6.0):
    """縦書きの 1 行（上から text）"""
    return [ch(t, x, top + i * w, w) for i, t in enumerate(text)]


class VerticalLines(unittest.TestCase):
    def test_reads_right_line_first(self):
        # 「土休日」が右の行，「運休」が左の行（pdfplumber のセルの文字列では「土運休休日」と崩れる）
        chars = column('運休', 452) + column('土休日', 458)
        self.assertEqual(ir.vertical_lines(chars), ['土休日', '運休'])


class ClassifyMark(unittest.TestCase):
    def test_words(self):
        self.assertEqual(ir.classify_mark(['土休日運休⑦直']), 'weekday_only')
        self.assertEqual(ir.classify_mark(['土休日', '⑤運休']), 'weekday_only')
        self.assertEqual(ir.classify_mark(['土休日', '⑤運転']), 'weekend_only')
        self.assertEqual(ir.classify_mark(['あいの風ライナ１号', '⑦ー', '（土休日運転休止）']), 'weekday_only')
        self.assertEqual(ir.classify_mark(['松', '土休日③', '高運休']), 'weekday_only')
        self.assertEqual(ir.classify_mark(['⑦能登かがり火９号']), 'daily')
        self.assertEqual(ir.classify_mark([]), 'daily')

    def test_unknown_mark_stops(self):
        for lines in (['土休日', '⑤臨時'], ['土曜運休'], ['運休']):
            with self.assertRaises(ir.MarkError, msg=lines):
                ir.classify_mark(lines)


class FakeTable:
    """section_operations が使う table.rows[r].cells[c]（x0, top, x1, bottom）だけを持つ"""
    def __init__(self, nrows, ncols, w=25.0, h=10.0):
        self.rows = [type('Row', (), {'cells': [(c * w, r * h, (c + 1) * w, (r + 1) * h) for c in range(ncols)]})()
                     for r in range(nrows)]


BLUE, ORANGE = (0.741, 0.843, 0.933), (0.973, 0.796, 0.678)


class SectionOperations(unittest.TestCase):
    """運行条件は列の塗り（凡例の色）で決め，印の文字は照合にだけ使う（2026-12-29）"""
    def setUp(self):
        # 行 0 は列車番号，行 1〜3 は時刻か印．列 0・2 は列車，列 1・3 は空の列．凡例は表の下（y 100）に置く
        self.tb = FakeTable(4, 4)
        self.data = [['10M', '', '20M', ''], ['8:00', '', '9:00', ''], ['8:10', '', '9:10', ''], ['', '', '', '']]
        self.page = type('Page', (), {'chars': [], 'rects': []})()
        for i, (color, label) in enumerate(((BLUE, '・・・土休日運転休止列車'), (ORANGE, '・・・土休日運転列車'))):
            y = 100 + i * 20
            self.page.rects.append({'fill': True, 'non_stroking_color': color, 'x0': 0, 'x1': 10, 'top': y, 'bottom': y + 8})
            self.page.chars += [ch(t, 14 + k * 6, y + 1) for k, t in enumerate(label)]

    def fill(self, col, color):
        x0, _, x1, _ = self.tb.rows[1].cells[col]
        self.page.rects.append({'fill': True, 'non_stroking_color': color, 'x0': x0, 'x1': x1, 'top': 10, 'bottom': 40})

    def mark(self, col, row, text):
        self.data[row][col] = text
        x0, top, x1, _ = self.tb.rows[row].cells[col]
        self.page.chars += [ch(t, (x0 + x1) / 2, top + i * 0.1, 6) for i, t in enumerate(text)]

    def ops(self, cols=range(4)):
        return ir.section_operations(self.page, self.tb, self.data, range(0, 4), 0, cols)

    def test_fill_decides_operation(self):
        self.fill(0, BLUE)
        self.fill(2, ORANGE)
        self.assertEqual(self.ops(), {0: 'weekday_only', 2: 'weekend_only'})

    def test_mark_spilling_into_neighbor_column_does_not_move_operation(self):
        # 1656M（青の塗り）の印の文字が左隣の 654M の列にある．塗りで決めるため 654M は毎日のまま
        self.data[0][1], self.data[1][1], self.data[2][1] = '30M', '8:30', '8:40'
        self.fill(1, BLUE)
        self.mark(0, 3, '土休日運休')
        self.assertEqual(self.ops(), {0: 'daily', 1: 'weekday_only', 2: 'daily'})

    def test_mark_without_matching_fill_stops(self):
        self.mark(0, 3, '土休日運休')
        with self.assertRaises(ir.MarkError):
            self.ops()

    def test_unknown_fill_stops(self):
        self.fill(0, (0.5, 0.9, 0.5))
        with self.assertRaises(ir.MarkError):
            self.ops()

    def test_missing_legend_stops(self):
        self.page.rects = []
        with self.assertRaises(ir.MarkError):
            self.ops()


class ShareThrough(unittest.TestCase):
    def test_only_same_train_id_shares(self):
        north = [{'train_id': '629M', 'operation': 'weekday_only', 'col': 14},
                 {'train_id': '835M', 'operation': 'weekday_only', 'col': 16}]
        south = [{'train_id': '629M', 'operation': 'daily', 'col': 14},
                 {'train_id': '327M', 'operation': 'daily', 'col': 16}]
        ir.share_through_operation(north, south)
        self.assertEqual([t['operation'] for t in south], ['weekday_only', 'daily'])

    def test_conflict_stops(self):
        with self.assertRaises(ir.MarkError):
            ir.share_through_operation([{'train_id': '1M', 'operation': 'weekday_only', 'col': 3}],
                                       [{'train_id': '1M', 'operation': 'weekend_only', 'col': 3}])


class WithoutExpress(unittest.TestCase):
    """列車番号の文字の色が凡例の「赤色列車番号・・・特急列車」と同じ列車を除く（2026-12-29）"""
    RED, BLACK = (1.0, 0.0, 0.0), (0.0,)

    def setUp(self):
        self.tb = FakeTable(4, 4)
        self.trains = [{'train_id': '3004M', 'col': 0}, {'train_id': '444M', 'col': 2}]

    def page(self, *colors):
        chars = []
        for col, color in zip((0, 2), colors):
            x0, top, _, _ = self.tb.rows[0].cells[col]
            chars.append(dict(ch('3', x0 + 1, top + 1), non_stroking_color=color))
        return type('Page', (), {'chars': chars})()

    def test_red_number_is_dropped(self):
        got = ir.without_express(self.trains, self.page(self.RED, self.BLACK), self.tb, 0, self.RED)
        self.assertEqual([t['train_id'] for t in got], ['444M'])

    def test_unknown_color_stops(self):
        with self.assertRaises(ir.MarkError):
            ir.without_express(self.trains, self.page((0.0, 0.0, 1.0), self.BLACK), self.tb, 0, self.RED)

    def test_missing_legend_stops(self):
        with self.assertRaises(ir.MarkError):
            ir.express_color(self.page(self.RED, self.BLACK))


@unittest.skipUnless(os.environ.get('IR_ISHIKAWA_PDF'), 'IR_ISHIKAWA_PDF（2026-03-14 改定の PDF）が無い')
class RealPdf(unittest.TestCase):
    """2026-03-14 改定の PDF．便数は，サブエージェントが PDF の画像で印を読み直して数えた値（2026-12-18）から，
    特急 10 本と，金沢だけに時刻があるあいの風ライナー 5 本を除いたもの（2026-12-29）"""
    WANT = {
        'ir_ishikawa_down_south': (49, 45), 'ir_ishikawa_down_north': (57, 52),
        'ir_ishikawa_up_north': (56, 52), 'ir_ishikawa_up_south': (55, 51),
    }

    def test_counts_and_known_trains(self):
        _, routes = ir.extract_ir_ishikawa(os.environ['IR_ISHIKAWA_PDF'])
        by = {r['id']: r['schedules'] for r in routes}
        got = {k: (len(v['weekday']), len(v['weekend'])) for k, v in by.items()}
        self.assertEqual(got, self.WANT)
        first = lambda trips: {next(t for t in trip if t) for trip in trips}  # noqa: E731
        we = {k: first(v['weekend']) for k, v in by.items()}
        self.assertIn('8:38', we['ir_ishikawa_down_north'])        # 837M（土休日運転）
        self.assertIn('15:55', we['ir_ishikawa_up_south'])         # 654M（毎日．隣の 1656M の印の文字がこの列にある）
        self.assertNotIn('16:06', we['ir_ishikawa_up_south'])      # 1656M（土休日運休，青の塗り）
        self.assertNotIn('18:06', we['ir_ishikawa_down_north'])    # 特急 3009M（赤色の番号）
        self.assertNotIn('11:24', we['ir_ishikawa_up_north'])      # 特急 3004M（赤色の番号）
        self.assertNotIn('17:03', we['ir_ishikawa_down_south'])    # 1661M（土休日運休）
        self.assertNotIn('17:18', we['ir_ishikawa_down_north'])    # 1459M あいの風ライナー（土休日運転休止）
        for k, v in by.items():
            for d, trips in v.items():
                self.assertEqual(len(trips), len({json.dumps(t) for t in trips}), f'{k}/{d} に重複')


if __name__ == '__main__':
    unittest.main()
