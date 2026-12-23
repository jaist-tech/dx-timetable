#!/usr/bin/env python3
"""時刻表の更新後に，経路探索の派生データを作り直して試験を回す．

順序: 停留所の座標表 → データのバージョン → Node の試験．tools/watch/apply.py の反映後に呼ぶ．
終了コード: 試験に落ちたら 1，node が見つからず試験を始められないなら 2．
"""
import os, shutil, subprocess, sys
HERE = os.path.dirname(__file__)
ROOT = os.path.join(HERE, '..', '..')


def find_node():
    """node の実行ファイルを探す．cron の PATH（/usr/bin:/bin）には ~/.local/bin が無いため，PATH に無ければそこも見る．"""
    return shutil.which('node') or shutil.which('node', path=os.path.expanduser('~/.local/bin'))


node = find_node()
if not node:
    print('node が見つからないため経路検索の試験を始められない（PATH と ~/.local/bin を確認）．', file=sys.stderr)
    sys.exit(2)
for s in ('build_stops.py', 'build_version.py'):
    subprocess.run([sys.executable, os.path.join(HERE, s)], check=True)
# shell の展開が無いため，tests/ の *.test.js を並べて渡す（座標表の作り直しで，探索以外の試験（地図・徒歩の経路網など）も影響を受ける）
tests = sorted(os.path.join('tests', n) for n in os.listdir(os.path.join(ROOT, 'tests')) if n.endswith('.test.js'))
r = subprocess.run([node, '--test', *tests], cwd=ROOT)
sys.exit(1 if r.returncode else 0)
