# /// script
# requires-python = ">=3.10"
# ///
"""停留所の周りの歩行者の経路網 public/data/route/walkgraph.json を作る．

用途: 地図の徒歩の線を道路の形で描くことと，出発地・目的地が座標（現在地・地図の地点）のときに
停留所までの徒歩の距離を道路に沿って求めること（public/js/walk-graph.js が読む）．
停留所どうしの徒歩の分は従来どおり walk.json（build_walk.py）を使う．

方法は次のとおり．
  1. 停留所（route/stops.json の座標）を 0.05 度の格子で分け，格子ごとに停留所の範囲を FETCH_M 広げた範囲の
     歩行者が通れる道路（build_walk.py と同じ highway の種類．foot・access が no・private の道は除く）を Overpass API から取得する．
  2. どの停留所からも直線 KEEP_M を超える点を除き，道路の点を表にする（途中で切れた道は分ける）．
  3. 停留所から SNAP_M 以内に道路が無い連結成分（停留所へ行けない島）を除く．
  4. 点は 1e-5 度の整数の差分，道は点の番号の差分で書く（読み込みの量を減らすため）．
取得結果は tools/route/osm_walkgraph_cache/（git 管理外）に保存し，--refresh で取り直す．
データ: OpenStreetMap contributors（ODbL）．

実行: uv run tools/route/build_walkgraph.py [--refresh]
"""
import argparse
import hashlib
import json
import math
import os
import sys
import time
import urllib.parse
import urllib.request

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
STOPS = os.path.join(ROOT, 'public', 'data', 'route', 'stops.json')
OUT = os.path.join(ROOT, 'public', 'data', 'route', 'walkgraph.json')
CACHE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'osm_walkgraph_cache')
# 混雑で 502・504 を返すことがあるため，順に試す（どれも OSM の同じデータを返す公開の Overpass API）
OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter',
            'https://maps.mail.ru/osm/tools/overpass/api/interpreter']
USER_AGENT = 'dx-timetable-walkgraph/1.0'
CELL = 0.05          # 停留所を分ける格子（度）
TILE = 0.045        # 取得済みでない範囲を分けて取得するときの 1 回の大きさ（度）
FETCH_M = 2200       # 取得する範囲を停留所の範囲から広げる幅（m）
KEEP_M = 2000        # 残す点の停留所からの直線距離の上限（m）．徒歩 15 分・分速 100 m の 1500 m に迂回の余裕を加えた値
SNAP_M = 60          # 停留所を道路に結ぶ距離の上限（m．build_walk.py と同じ）
SCALE = 100000       # 座標の整数化（1e-5 度 ≒ 1.1 m）
WALKABLE = ('^(footway|path|pedestrian|steps|living_street|residential|service|unclassified|tertiary|tertiary_link|'
            'secondary|secondary_link|primary|primary_link|track|cycleway|road)$')


def dist(a, b):
    r = math.pi / 180
    x = (b[1] - a[1]) * r * math.cos((a[0] + b[0]) / 2 * r)
    y = (b[0] - a[0]) * r
    return 6371000 * math.hypot(x, y)


FAILED = []   # 取得できなかった範囲


def inside(bbox, way):
    """道 way の点が範囲 bbox（"lat0,lon0,lat1,lon1"）に 1 つでも入るか"""
    lat0, lon0, lat1, lon1 = map(float, bbox.split(','))
    return any(lat0 <= g['lat'] <= lat1 and lon0 <= g['lon'] <= lon1 for g in way['geometry'])


def query(bbox):
    return (f'[out:json][timeout:180];way[highway~"{WALKABLE}"]["foot"!~"^(no|private)$"]["access"!~"^(no|private)$"]'
            f'({bbox});out geom;')


def cached(bbox):
    return os.path.exists(os.path.join(CACHE, hashlib.sha256(query(bbox).encode()).hexdigest()[:12] + '.json'))


def fetch_split(lat0, lon0, lat1, lon1, refresh):
    """範囲を取得する．取得済みでなく範囲が TILE 度より広ければ，混雑時に失敗しにくいよう小さく分けて取得する．要素の並びを返す"""
    bbox = f'{lat0:.5f},{lon0:.5f},{lat1:.5f},{lon1:.5f}'
    if cached(bbox) and not refresh:
        d = fetch(bbox, False)
        return d['elements'], d.get('osm3s', {}).get('timestamp_osm_base')
    ny, nx = math.ceil((lat1 - lat0) / TILE), math.ceil((lon1 - lon0) / TILE)
    els, base = [], None
    for y in range(ny):
        for x in range(nx):
            b = (f'{lat0 + (lat1 - lat0) * y / ny:.5f},{lon0 + (lon1 - lon0) * x / nx:.5f},'
                 f'{lat0 + (lat1 - lat0) * (y + 1) / ny:.5f},{lon0 + (lon1 - lon0) * (x + 1) / nx:.5f}')
            d = fetch(b, refresh)
            if d is None:
                FAILED.append(b)
                continue
            els += d['elements']
            base = base or d.get('osm3s', {}).get('timestamp_osm_base')
    return els, base


def fetch(bbox, refresh):
    q = query(bbox)
    os.makedirs(CACHE, exist_ok=True)
    path = os.path.join(CACHE, hashlib.sha256(q.encode()).hexdigest()[:12] + '.json')
    if os.path.exists(path) and not refresh:
        return json.load(open(path))
    for attempt in range(6):
        url = OVERPASS[attempt % len(OVERPASS)]
        try:
            req = urllib.request.Request(url, data=urllib.parse.urlencode({'data': q}).encode(),
                                         headers={'User-Agent': USER_AGENT})
            d = json.load(urllib.request.urlopen(req, timeout=240))
            json.dump(d, open(path, 'w'))
            time.sleep(2)
            return d
        except Exception as e:  # 混雑時は待って取り直す
            print('  取得の失敗', attempt + 1, url, e, file=sys.stderr)
            time.sleep(10 * (attempt + 1))
    return None   # 取得できない（呼び出し側が --extra-cache で補えるか判定する）


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--refresh', action='store_true')
    ap.add_argument('--extra-cache', help='取得済みの Overpass の結果（同じ highway の条件の out geom）の置き場．'
                    'Overpass が混雑して取得できない範囲を補う（例: build_walk.py の osm_walk_cache）')
    a = ap.parse_args()
    stops = {n: (v['lat'], v['lon']) for n, v in json.load(open(STOPS))['stops'].items() if v.get('lat') is not None}
    cells = {}
    for n, c in stops.items():
        cells.setdefault((math.floor(c[0] / CELL), math.floor(c[1] / CELL)), []).append(c)
    dlat = FETCH_M / 111000
    ways, base = {}, None
    for i, (k, cs) in enumerate(sorted(cells.items())):
        lat0, lat1 = min(c[0] for c in cs), max(c[0] for c in cs)
        lon0, lon1 = min(c[1] for c in cs), max(c[1] for c in cs)
        dlon = FETCH_M / (111000 * math.cos(math.radians((lat0 + lat1) / 2)))
        els, b = fetch_split(lat0 - dlat, lon0 - dlon, lat1 + dlat, lon1 + dlon, a.refresh)
        base = base or b
        for e in els:
            if e['type'] == 'way' and 'geometry' in e:
                ways[e['id']] = e
        print(f'格子 {i + 1}/{len(cells)} 停留所 {len(cs)} 道 {len(els)}', file=sys.stderr)

    extra = {}   # --extra-cache から足した道
    if a.extra_cache:
        for f in sorted(os.listdir(a.extra_cache)):
            if f.endswith('.json'):
                for e in json.load(open(os.path.join(a.extra_cache, f))).get('elements', []):
                    if e['type'] == 'way' and 'geometry' in e and e['id'] not in ways:
                        extra[e['id']] = ways[e['id']] = e
        print(f'--extra-cache から道 {len(extra)} を追加', file=sys.stderr)
    if FAILED:
        print('取得できなかった範囲: ' + ' / '.join(FAILED), file=sys.stderr)
        # 取得に失敗した範囲を --extra-cache の道で補えないまま書き出すと，欠けた経路網で徒歩の道のりが直線の概算に戻る．書き出さずに終える
        left = [b for b in FAILED if not any(inside(b, e) for e in extra.values())]
        if left:
            print('--extra-cache で補えない範囲があるため，walkgraph.json を書き出さない: ' + ' / '.join(left), file=sys.stderr)
            sys.exit(1)

    # 停留所から KEEP_M 以内の点だけを残す（停留所を 0.02 度の格子に入れて近いものだけ測る）
    sgrid = {}
    for c in stops.values():
        sgrid.setdefault((math.floor(c[0] / 0.02), math.floor(c[1] / 0.02)), []).append(c)

    def near_stop(p):
        gy, gx = math.floor(p[0] / 0.02), math.floor(p[1] / 0.02)
        for y in range(gy - 1, gy + 2):
            for x in range(gx - 2, gx + 3):
                for c in sgrid.get((y, x), ()):
                    if dist(p, c) <= KEEP_M:
                        return True
        return False

    coord, keep = {}, {}
    for w in ways.values():
        for nid, g in zip(w['nodes'], w['geometry']):
            coord[nid] = (g['lat'], g['lon'])
    for nid, p in coord.items():
        keep[nid] = near_stop(p)
    runs = []   # 残す点が続く区間ごとの道（点の id の並び）
    for w in sorted(ways.values(), key=lambda w: (coord[w['nodes'][0]][0], coord[w['nodes'][0]][1])):
        cur = []
        for nid in w['nodes']:
            if keep[nid]:
                if not cur or cur[-1] != nid:
                    cur.append(nid)
            else:
                if len(cur) >= 2:
                    runs.append(cur)
                cur = []
        if len(cur) >= 2:
            runs.append(cur)

    # 連結成分（union-find）
    parent = {}

    def find(x):
        parent.setdefault(x, x)
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x
    for r in runs:
        for u, v in zip(r, r[1:]):
            ru, rv = find(u), find(v)
            if ru != rv:
                parent[ru] = rv
    # 停留所から SNAP_M 以内の線分を持つ成分だけを残す（線分を 0.002 度の格子に入れて引く）
    seg_grid = {}
    for r in runs:
        for u, v in zip(r, r[1:]):
            pu, pv = coord[u], coord[v]
            for gy in range(math.floor(min(pu[0], pv[0]) / 0.002), math.floor(max(pu[0], pv[0]) / 0.002) + 1):
                for gx in range(math.floor(min(pu[1], pv[1]) / 0.002), math.floor(max(pu[1], pv[1]) / 0.002) + 1):
                    seg_grid.setdefault((gy, gx), []).append((u, v))

    def seg_dist(p, a, b):
        ky = 111000
        kx = 111000 * math.cos(math.radians(p[0]))
        ax, ay = (a[1] - p[1]) * kx, (a[0] - p[0]) * ky
        bx, by = (b[1] - p[1]) * kx, (b[0] - p[0]) * ky
        dx, dy = bx - ax, by - ay
        L = dx * dx + dy * dy
        t = 0 if L == 0 else max(0, min(1, -(ax * dx + ay * dy) / L))
        return math.hypot(ax + t * dx, ay + t * dy)

    good, unsnapped = set(), []
    for n, c in stops.items():
        gy, gx = math.floor(c[0] / 0.002), math.floor(c[1] / 0.002)
        best = None
        for y in range(gy - 1, gy + 2):
            for x in range(gx - 1, gx + 2):
                for u, v in seg_grid.get((y, x), ()):
                    dd = seg_dist(c, coord[u], coord[v])
                    if dd <= SNAP_M and (best is None or dd < best[0]):
                        best = (dd, u)
        if best:
            good.add(find(best[1]))
        else:
            unsnapped.append(n)
    runs = [r for r in runs if find(r[0]) in good]

    # 範囲の欠け（取得できなかった範囲など）の目安: 停留所の 4 方向（800 m 先の周り 300 m）に道路の点が無い停留所
    kept = [coord[n] for r in runs for n in r]
    kgrid = {}
    for c in kept:
        kgrid.setdefault((math.floor(c[0] / 0.005), math.floor(c[1] / 0.005)), []).append(c)

    def has_point(p, rad):
        gy, gx = math.floor(p[0] / 0.005), math.floor(p[1] / 0.005)
        return any(dist(p, c) <= rad for y in range(gy - 1, gy + 2) for x in range(gx - 1, gx + 2) for c in kgrid.get((y, x), ()))
    gaps = []
    for n, c in stops.items():
        miss = [dname for dname, (dy, dx) in (('北', (1, 0)), ('南', (-1, 0)), ('東', (0, 1)), ('西', (0, -1)))
                if not has_point((c[0] + dy * 800 / 111000, c[1] + dx * 800 / (111000 * math.cos(math.radians(c[0])))), 300)]
        if miss:
            gaps.append(n + '（' + ''.join(miss) + '）')
    print('周りに道路の点が無い方向のある停留所（海・山・田畑の可能性もある）: ' + ' '.join(gaps), file=sys.stderr)

    # 書き出し: 点は道の並びで初めて出た順に番号を付け，座標と番号を差分で書く
    idx, nodes, out_ways = {}, [], []
    plat = plon = 0
    for r in runs:
        row, prev = [], 0
        for nid in r:
            if nid not in idx:
                idx[nid] = len(idx)
                la, lo = round(coord[nid][0] * SCALE), round(coord[nid][1] * SCALE)
                nodes += [la - plat, lo - plon]
                plat, plon = la, lo
            row.append(idx[nid] - prev)
            prev = idx[nid]
        out_ways.append(row)
    out = {'version': 1, 'source': 'OpenStreetMap contributors (ODbL), Overpass API', 'osm_base': base,
           'extra_cache': bool(a.extra_cache), 'failed_bbox': FAILED,
           'note': 'nodes は 1e-5 度の整数の差分（緯度・経度の組），ways は点の番号の差分．build_walkgraph.py が作る',
           'scale': SCALE, 'unsnapped': sorted(unsnapped), 'nodes': nodes, 'ways': out_ways}
    s = json.dumps(out, ensure_ascii=False, separators=(',', ':'))
    open(OUT, 'w').write(s)
    print(f'点 {len(idx)} 道 {len(out_ways)} 停留所 {len(stops)}（道路に結べない {len(unsnapped)}: {" ".join(sorted(unsnapped))}）'
          f' {len(s) / 1e6:.2f} MB', file=sys.stderr)


if __name__ == '__main__':
    main()
