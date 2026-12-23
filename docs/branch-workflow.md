<!-- doc-kind: guide -->
# ブランチの分け方とマージの順番

dx-timetable は，時刻表のデータの更新と機能の追加を別のブランチで扱う．
main は GitHub Pages と Vercel に紐づくため，main へのマージ・push はユーザーが確認して承認する．

## ブランチ

| ブランチ | 起点 | 内容 | 触るファイル |
|---|---|---|---|
| `auto/timetable-日付` | main | 時刻表のデータと自動更新の仕組み（監視・解析・検査・のみバス取得・メール通知） | `public/data/manifest.json`，`public/data/regular/`，`tools/watch/`，`tools/nomibus/`，`tools/parsers/`，`tools/admin/parser_adapter.py` |
| `feature/route-search` | main | のみバスを含む経路検索（route.html・planner.js・運賃・地図・徒歩の乗換・試験・設計の文書） | `public/route.html`，`public/js/`，`public/css/`，`public/data/fares.json`，`public/data/routes.json`，`public/data/route/`，`public/data/geo/`，`tools/route/`，`tests/`，`docs/` |

両ブランチが変更するファイルは `.gitignore` だけで，行の位置を離してあり衝突しない．
経路検索が読む `fares.json`・`stops.json`・`walk.json` などは機能のブランチだけが変更する．
上の 2 つが混ざった従来のブランチ `dev` は，内容がすべて 2 つのブランチに入ったことを確認して 2026-11-24 に削除した．
削除前の `dev` は，共有サーバーの `~/project/tmp/dx-timetable-deleted-branches-20261124.bundle` に退避してある．

## マージの順番

1. 時刻表のブランチと機能のブランチは，どちらを先にマージしてもよい．
2. 機能のブランチは時刻表のデータのファイルを変更しないため，後からマージしても main の新しい時刻表はそのまま残り，過去のデータには戻らない．
3. 両方をマージしたあと，`python3 tools/route/rebuild.py` を実行して座標表とデータのバージョン（`public/data/route/version.json`）を作り直し，変更があれば commit する．

手順 3 が要る理由は，`version.json` が時刻表のデータの内容から計算される値であるため．
機能のブランチが main に入った後は，時刻表の自動更新（`tools/watch/apply.py`）が反映のたびに `rebuild.py` を呼ぶため，この手順は不要になる．

## 時刻表の自動更新

- 共有サーバーの cron（月・木 09:00）が `tools/watch/run_local.sh` を実行する．
- cron は手元の取り出し（`~/project/dx-timetable`）にある `run_local.sh` を実行するため，取り出しは main にしておく．
- 起点は手元の main で，変化があるときだけ `auto/timetable-日付` の新しいブランチを作って commit する（push しない）．
- ユーザーがプレビューで確認して push し，GitHub で main への PR を作り，承認してマージする．
- 手元の main が GitHub の main より古いと，古い起点でブランチが作られる．
- 新しい main を起点に実行されるよう，ユーザーが main を手元に取り込んだ後に確認する．

## 変更履歴

「このサービスについて」の変更履歴のページ（`about-changelog.html`）は `public/data/changelog.json` を表示する．

| 項目の種類 | 書く人・時 | 日付 |
|---|---|---|
| アプリ（`app`） | 機能のブランチを main に入れる人が，PR の前に利用者向けの文で書く | main に入った日（日本時間） |
| 時刻表（`timetable`） | 時刻表の自動更新が，反映した区間と期間から決まった形の文で加える．手で追加した時刻表は `python3 tools/changelog/changelog.py --add-missing 日付` で加える | 反映を準備した日 |

- 文は git の記録から作らず，利用者が読んで分かる形にする（2026-12-12 のユーザーの指示）．
- 文は最初から備えた機能として「〜できるようにしました」「〜を追加しました」の形で書き，「直しました」「見直しました」のような修正の書き方は，利用者が気付く明らかな不具合を修正した項目だけに使う（2026-12-23 のユーザーの指示）．
- 修正の書き方の項目には `"bugfix": true` を付け，付けていない項目に修正の書き方があると `tools/changelog/changelog.py` の検査が失敗する．
- `tools/ui/all.sh` の最後に `tools/changelog/changelog.py` が走り，manifest の時刻表のファイルが変更履歴に記載されていないと失敗する．
- 機能のブランチの項目の日付は，main に入れる日に合わせて直す．
