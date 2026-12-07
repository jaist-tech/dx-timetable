#!/usr/bin/env python3
"""国土数値情報「バス停留所データ」（P11）から，空港連絡バスの停留所の座標を取り出し tools/route/ksj_busstops_snapshot.json に書く．

    python3 -I tools/route/extract_ksj_busstops.py              # 国土数値情報のサイトから石川県分の zip を取得して取り出す
    python3 -I tools/route/extract_ksj_busstops.py --zip X.zip  # 取得済みの zip から取り出す

対象: 事業者「北鉄加賀バス（株）」の路線「空港連絡線」の停留所（小松駅 → 小松空港 の途中の停留所の座標が OSM に無いため）．
build_stops.py は，既存の座標（geojson・のみバス公式・OSM）で決まらなかった停留所だけをこの表で補う．
ライセンスは CC BY 4.0．画面（about.html）に「国土数値情報（バス停留所データ）（国土交通省）を加工して作成」と出典を表示する．
"""
import argparse, datetime, io, json, os, re, urllib.request, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'ksj_busstops_snapshot.json')
ZIP_URL = 'https://nlftp.mlit.go.jp/ksj/gml/data/P11/P11-22/P11-22_17_GML.zip'   # 令和 4 年度・石川県
PAGE_URL = 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-P11-2022.html'
OPERATOR, ROUTE = '北鉄加賀バス（株）', '空港連絡線'


def read_xml(zip_bytes):
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as z:
        name = next(n for n in z.namelist() if re.search(r'P11-22_17\.xml$', n))
        return z.read(name).decode('utf-8')


def extract(xml):
    # 座標は gml:Point（"緯度 経度"），停留所は ksj:BusStop（名前 bsn・事業者 boc・路線 brn）で，loc が Point の id を指す
    pos = {m.group(1): tuple(map(float, m.group(2).split()))
           for m in re.finditer(r'<gml:Point gml:id="(n\d+)">\s*<gml:pos>([^<]+)</gml:pos>', xml)}
    out = []
    for m in re.finditer(r'<ksj:BusStop gml:id="(bs\d+)">(.*?)</ksj:BusStop>', xml, re.S):
        body = m.group(2)
        op = re.search(r'<ksj:boc>([^<]*)</ksj:boc>', body).group(1)
        routes = re.findall(r'<ksj:brn>([^<]*)</ksj:brn>', body)
        if op != OPERATOR or ROUTE not in routes:
            continue
        lat, lon = pos[re.search(r'xlink:href="#(n\d+)"', body).group(1)]
        out.append({'name': re.search(r'<ksj:bsn>([^<]*)</ksj:bsn>', body).group(1), 'lat': lat, 'lon': lon,
                    'id': m.group(1), 'operator': op, 'routes': routes})
    return sorted(out, key=lambda s: -s['lon'])   # 小松駅（東）→ 小松空港（西）の順


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--zip', help='取得済みの zip（省略時は国土数値情報のサイトから取得）')
    args = ap.parse_args()
    if args.zip:
        data = open(args.zip, 'rb').read()
    else:
        req = urllib.request.Request(ZIP_URL, headers={'User-Agent': 'dx-timetable-ksj/1.0'})
        data = urllib.request.urlopen(req, timeout=60).read()
    stops = extract(read_xml(data))
    if not stops:
        raise SystemExit(f'{OPERATOR} の {ROUTE} の停留所が見つからない（データの形が変わった可能性）')
    snap = {'source': '国土数値情報（バス停留所データ）令和4年度（P11-22）石川県', 'page': PAGE_URL, 'zip': ZIP_URL,
            'license': 'CC BY 4.0', 'retrieved': datetime.date.today().isoformat(), 'stops': stops}
    json.dump(snap, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(stops), 'stops:', ' → '.join(s['name'] for s in stops))


if __name__ == '__main__':
    main()
