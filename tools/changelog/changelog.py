#!/usr/bin/env python3
"""変更履歴（public/data/changelog.json）の検査と，時刻表の項目の追記．

    python3 tools/changelog/changelog.py                       # 検査．問題があれば一覧を出して 1 で終わる
    python3 tools/changelog/changelog.py --add-missing 2026-12-15  # 変更履歴に無い時刻表のファイルの項目を，その日付で先頭に加える

変更履歴の文は利用者向けに人が書き，git の記録からは作らない（2026-12-12 のユーザーの指示）．
時刻表の項目だけは，manifest のファイルから決まった形の文を作れるため，時刻表の自動更新（tools/watch/run_local.py）が
--add-missing で加える．検査は公開の前の検査（tools/ui/all.sh）で走らせる．

検査の内容: 日付の形と新しい順，種類（app・timetable），日本語と英語の文，timetable の files が manifest にあること，
manifest の全ファイルがどれかの項目の files に載っていること，修正の書き方の文に bugfix の印があること．

文は，最初から備えた機能として「〜できるようにしました」「〜を追加しました」の形で書く．
「直しました」「見直しました」「統一しました」のような修正の書き方は，利用者が気付く明らかな不具合を修正した項目だけに使い，
その項目には "bugfix": true を付ける（2026-12-23 のユーザーの指示）．
"""
import argparse
import datetime
import json
import os
import re
import sys

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..')
DATA = os.path.join(ROOT, 'public', 'data')
KINDS = ('app', 'timetable')
# 修正の書き方（「修正しました」「直しました」「見直しました」「統一し」など）．bugfix の印が無い項目では使わない
FIX_WORDING = re.compile(r'(修正|直|見直|統一|改善|訂正)し(まし)?た|(修正|直|見直|統一|改善|訂正)し、|整理し')

# 区間の表示名（日本語，英語）．のみバスは区間が多いため，まとめて「のみバス（n 路線）」と書く
NAMES = {
    'shuttle_komatsu': ('JAIST シャトル小松線', 'JAIST Shuttle Komatsu Line'),
    'shuttle_tsurugi': ('JAIST シャトル鶴来線', 'JAIST Shuttle Tsurugi Line'),
    'limo_komatsu': ('小松空港連絡バス', 'Komatsu Airport Shuttle'),
    'ir_ishikawa': ('IR いしかわ鉄道', 'IR Ishikawa Railway'),
    'ishikawa_line': ('北陸鉄道石川線', 'Hokuriku Railway Ishikawa Line'),
}
NOMI = ('のみバス', 'Nomibus')
FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']


def load(name):
    with open(os.path.join(DATA, name), encoding='utf-8') as f:
        return json.load(f)


def manifest_files(manifest):
    """{'regular/…json' か 'special/…json': (区間, manifest の項目)}．ファイルの無い項目（平日扱いの日など）は除く"""
    out = {}
    for kind in ('regular', 'special'):
        for seg, lst in manifest.get(kind, {}).items():
            for e in lst:
                if e.get('file'):
                    out[kind + '/' + e['file']] = (seg, e)
    return out


def check(log, manifest):
    files = manifest_files(manifest)
    errs = []
    entries = log.get('entries')
    if not isinstance(entries, list) or not entries:
        return ['entries が無い'], []
    seen = set()
    prev = None
    for i, e in enumerate(entries):
        d = e.get('date', '')
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', d):
            errs.append(f'{i} 番目: 日付の形が YYYY-MM-DD でない（{d!r}）')
        elif prev and d > prev:
            errs.append(f'{i} 番目: 新しい順でない（{d} が {prev} の後にある）')
        prev = d or prev
        if e.get('kind') not in KINDS:
            errs.append(f'{i} 番目: 種類が {KINDS} のどれでもない（{e.get("kind")!r}）')
        for lang in ('ja', 'en'):
            if not str(e.get(lang, '')).strip():
                errs.append(f'{i} 番目: {lang} の文が無い')
        for f in e.get('files', []):
            if f not in files:
                errs.append(f'{i} 番目: files の {f} が manifest に無い')
            seen.add(f)
        if not e.get('bugfix') and FIX_WORDING.search(str(e.get('ja', ''))):
            errs.append(f'{i} 番目: 修正の書き方の文に bugfix の印が無い（{FIX_WORDING.search(e["ja"]).group(0)}）．'
                        '機能として書くか，明らかな不具合を修正した項目なら "bugfix": true を付ける')
        if e.get('kind') == 'timetable' and not e.get('files'):
            errs.append(f'{i} 番目: 時刻表の項目に files が無い')
    missing = sorted(set(files) - seen)
    errs += [f'変更履歴に載っていない時刻表のファイル: {f}' for f in missing]
    return errs, missing


def md(s, lang):
    y, m, d = (int(x) for x in s.split('-'))
    return f'{m}/{d}' if lang == 'ja' else f'{MONTHS[m - 1]} {d}'


def span(a, b, lang):
    """a〜b（YYYY-MM-DD）．1 日なら日付だけ，月の初日から末日なら「12 月」，同じ月の英語は「Dec 1–24」と短く書く"""
    if a == b:
        return md(a, lang)
    da, db = datetime.date.fromisoformat(a), datetime.date.fromisoformat(b)
    if da.day == 1 and (da.year, da.month) == (db.year, db.month) and (db + datetime.timedelta(days=1)).day == 1:
        return f'{da.month} 月' if lang == 'ja' else FULL_MONTHS[da.month - 1]
    if lang == 'ja':
        return md(a, lang) + '〜' + md(b, lang)
    return md(a, lang) + '–' + (str(db.day) if da.month == db.month else md(b, lang))


def period(e, lang):
    """manifest の項目の期間．特別ダイヤは適用の期間（複数なら並べる），通常は有効の期間（終わりが無ければ「〜から」）"""
    if 'apply_periods' in e:
        return ('、' if lang == 'ja' else ', ').join(span(p['from'], p['until'], lang) for p in e['apply_periods'])
    if not e.get('valid_until'):
        return md(e['valid_from'], lang) + ('〜' if lang == 'ja' else ' onward')
    return span(e['valid_from'], e['valid_until'], lang)


def draft(files, manifest):
    """files（manifest のファイル）の時刻表の項目の {ja, en}．区間ごとに期間を並べ，のみバスは路線の数でまとめる"""
    allf = manifest_files(manifest)
    groups = {}   # 表示名 → [期間（ja, en）]
    nomi = 0
    for f in files:
        seg, e = allf[f]
        if seg.startswith('nomi_'):
            nomi += 1
            continue
        ja, en = NAMES.get(seg, (seg, seg))
        if 'apply_periods' in e:
            ja += 'の' + (e.get('label_ja') or '特別ダイヤ')
            en += ' ' + (e.get('label_en') or 'special schedule')
        groups.setdefault((ja, en), []).append((period(e, 'ja'), period(e, 'en')))
    parts_ja = [f'{ja}（{"、".join(p[0] for p in ps)}）' for (ja, en), ps in groups.items()]
    parts_en = [f'{en} ({", ".join(p[1] for p in ps)})' for (ja, en), ps in groups.items()]
    if nomi:
        parts_ja.append(f'{NOMI[0]}（{nomi} 路線）')
        parts_en.append(f'{NOMI[1]} ({nomi} routes)')
    return {'ja': '・'.join(parts_ja) + 'の時刻表を追加しました。',
            'en': 'Added timetables: ' + '; '.join(parts_en) + '.'}


def add_missing(log, manifest, date):
    """変更履歴に無い時刻表のファイルの項目を先頭に加える．加えた項目（無ければ None）を返す"""
    _, missing = check(log, manifest)
    if not missing:
        return None
    entry = {'date': date, 'kind': 'timetable', **draft(missing, manifest), 'files': missing}
    log['entries'].insert(0, entry)
    return entry


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--add-missing', metavar='YYYY-MM-DD', nargs='?', const=datetime.date.today().isoformat())
    a = ap.parse_args()
    log, manifest = load('changelog.json'), load('manifest.json')
    if a.add_missing:
        entry = add_missing(log, manifest, a.add_missing)
        if entry:
            with open(os.path.join(DATA, 'changelog.json'), 'w', encoding='utf-8') as f:
                f.write(json.dumps(log, ensure_ascii=False, indent=1) + '\n')
            print(f'変更履歴に時刻表の項目を加えた: {entry["ja"]}')
        else:
            print('変更履歴に加える時刻表の項目は無い')
        return 0
    errs, _ = check(log, manifest)
    for e in errs:
        print('NG', e)
    print(f'変更履歴の検査: {len(log.get("entries", []))} 項目，問題 {len(errs)} 件')
    return 1 if errs else 0


if __name__ == '__main__':
    sys.exit(main())
