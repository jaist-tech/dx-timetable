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


class SectionOperations(unittest.TestCase):
    def setUp(self):
        # 行 0 は列車番号，行 1〜3 は時刻か印．列 0・2 は列車，列 1・3 は空の列
        self.tb = FakeTable(4, 4)
        self.data = [['10M', '', '20M', ''], ['8:00', '', '9:00', ''], ['8:10', '', '9:10', ''], ['', '', '', '']]
        self.page = type('Page', (), {'chars': []})()

    def mark(self, col, row, text):
        self.data[row][col] = text
        x0, top, x1, _ = self.tb.rows[row].cells[col]
        self.page.chars += [ch(t, (x0 + x1) / 2, top + i * 0.1, 6) for i, t in enumerate(text)]

    def ops(self, cols=range(4)):
        return ir.section_operations(self.page, self.tb, self.data, range(0, 4), 0, cols)

    def test_mark_in_own_column(self):
        self.mark(0, 3, '土休日運休')
        self.assertEqual(self.ops(), {0: 'weekday_only', 2: 'daily'})

    def test_mark_in_empty_column_goes_to_nearest_train(self):
        # 1661M の印は右隣の空の列にある．列 3 の印は最も近い列 2 の列車に当てる
        self.mark(3, 3, '土休日運休')
        self.assertEqual(self.ops(), {0: 'daily', 2: 'weekday_only'})

    def test_mark_between_two_trains_stops(self):
        self.mark(1, 3, '土休日運休')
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


@unittest.skipUnless(os.environ.get('IR_ISHIKAWA_PDF'), 'IR_ISHIKAWA_PDF（2026-03-14 改定の PDF）が無い')
class RealPdf(unittest.TestCase):
    """2026-03-14 改定の PDF．便数は，サブエージェントが PDF の画像で印を読み直して数えた値（2026-12-18）"""
    WANT = {
        'ir_ishikawa_down_south': (49, 45), 'ir_ishikawa_down_north': (65, 57),
        'ir_ishikawa_up_north': (63, 57), 'ir_ishikawa_up_south': (55, 51),
    }

    def test_counts_and_known_trains(self):
        _, routes = ir.extract_ir_ishikawa(os.environ['IR_ISHIKAWA_PDF'])
        by = {r['id']: r['schedules'] for r in routes}
        got = {k: (len(v['weekday']), len(v['weekend'])) for k, v in by.items()}
        self.assertEqual(got, self.WANT)
        first = lambda trips: {next(t for t in trip if t) for trip in trips}  # noqa: E731
        we = {k: first(v['weekend']) for k, v in by.items()}
        self.assertIn('8:38', we['ir_ishikawa_down_north'])        # 837M（土休日運転）
        self.assertIn('18:06', we['ir_ishikawa_down_north'])       # 3009M（隣の空の列の印は 1661M のもの）
        self.assertNotIn('17:03', we['ir_ishikawa_down_south'])    # 1661M（土休日運休）
        self.assertNotIn('17:18', we['ir_ishikawa_down_north'])    # 1459M あいの風ライナー（土休日運転休止）
        for k, v in by.items():
            for d, trips in v.items():
                self.assertEqual(len(trips), len({json.dumps(t) for t in trips}), f'{k}/{d} に重複')


if __name__ == '__main__':
    unittest.main()
