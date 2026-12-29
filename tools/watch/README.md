# 時刻表ソース監視 (`tools/watch/`)

公式ページの時刻表PDFの更新と，`public/data/manifest.json` の有効期間切れを自動検知するツール。
共有サーバーの cron（`run_local.sh`，月・木 09:00 に全部，ほかの曜日の 09:00 にお知らせだけ）が実行し，変化があればメールで通知する（Actions では動かさない。state.json の更新が作業ブランチと衝突し，SMTP の秘密情報を共有リポジトリに置くことになるため）。

## ローカルでの使い方

```bash
python3 tools/watch/watch.py                  # レポートを表示（state.json は更新しない）
python3 tools/watch/watch.py --update-state   # 今回の結果を state.json に保存
python3 tools/watch/watch.py --days 30        # 期限警告のしきい値を 30 日に
```

標準ライブラリのみで動作する（pdfplumber 等は不要）。

## 検知する事象

| 事象 | 判定方法 |
|---|---|
| PDF の新規掲載 | 監視ページ上のリンクが `state.json` にない |
| PDF の内容更新 | 同じURLで SHA-256 が変わった（Last-Modified も併記） |
| PDF の消失・リンク切れ | リンクがページから消えた／応答が PDF でない |
| データの期限切れ | manifest の regular に今日を覆うエントリがない（アプリは期限切れデータへフォールバックする） |
| 期限間近 | 21 日以内に全エントリが終了する |

HTML コメント（`<!-- -->`）内のリンクは「掲載されていない」とみなす。
JAIST のページは季節ダイヤ（GW・夏季・ほうらい祭り・年末年始）のリンクをコメントアウトで出し入れしているため，
コメントが外れた時点で「新規掲載」として検知される。

## 監視対象

| ソースID | ページ | 区間 |
|---|---|---|
| jaist_access | https://www.jaist.ac.jp/top/access/ | shuttle_komatsu, shuttle_tsurugi |
| hokutetsu_ishikawa | https://www.hokutetsu.co.jp/railway/ishikawasen/ | ishikawa_line |
| ir_ishikawa | https://www.ishikawa-railway.jp/timetable/ | ir_ishikawa |
| hokutetsu_airport | https://www.hokutetsu.co.jp/airport-bus | limo_komatsu |

| nomibus（のみバス） | https://www.city.nomi.ishikawa.jp/docs/1242.html（バス停一覧から約 140 ページ） | nomi_* の 13 区間 |

のみバスは `run_local.py` が `tools/nomibus/run.py --auto` を実行する。公式の時刻表の PDF（3 個）の更新日時と大きさだけを見て，変わったときと，前回の全ページの確認から 28 日たったときに全ページを取得する（約 8 分）。PDF が変わってから 14 日間は，ページの更新が遅れる場合に備えて実行のたびに全ページを取得し，ページの時刻に変化が無ければ「要手動」で知らせる。
それ以外はキャッシュ `tools/nomibus/cache/`（クローンに残る）から作る。PDF が変わらず HTML だけが修正された場合，検知は最大で約 1 か月遅れる。内容が変われば新しいバージョンのファイルと manifest を書く。

## 自動反映 (`apply.py`)

`watch.py` が `events.json`（新規・更新・期限切れ区間の未反映PDF）を書き，`apply.py` が PDF を取得して
パース → 整合性チェック → `public/data/` と manifest に書き込む。**push はしない**（人が差分を確認して push）。

```bash
python3 tools/watch/watch.py --update-state
uv run --with pdfplumber --with pandas python tools/watch/apply.py --dry-run   # チェックのみ
uv run --with pdfplumber --with pandas python tools/watch/apply.py             # 書き込み
git diff --stat public/data
```

石川線は平日・休日の 2 PDF を組にして読み取る（片方だけ更新されたときは state.json の相方を使う）。
自動で反映しないもの（レポートに「要手動」と出る）: 特別ダイヤ，整合性・検査に落ちたもの，既存の期間の内容が変わったもの（石川線を含む）。

## 検査 (`validate.py`)

取得→読み取り→JSON の各段で正常に動いているかを確かめる。`apply.py` は書き込む前に，`run_local.py` は commit する前（のみバスを含む全区間）に実行し，
落ちたものは commit せず「要手動」としてメールで理由を知らせる。

```bash
python3 tools/watch/validate.py            # 全ファイルと manifest を検査
python3 tools/watch/validate.py --changed  # git で変更されたファイルだけ
python3 -m unittest discover -s tools/watch -p 'test_*.py'   # 試験（過去のデータで通る・壊すと落ちる）
```

| 段 | 検査 |
|---|---|
| 取得 | PDF でない応答・リンク切れ・取得失敗（watch.py），robots.txt の禁止 |
| 読み取り | 例外，便 0 件の路線，路線の組・停留所の並びが直前のバージョンと違う，便数が 0.5〜2 倍の外（同じ名前で上書きしたときは，上書きの前とも比較する） |
| JSON | 時刻の書式，便ごとの時刻数＝停留所数，便内の時刻が単調増加（日またぎは許す），有効期間の日付 |
| manifest | ファイルの実在，期間の重なり（エラー），切れ目・開いたままの旧エントリ（警告） |

公式の資料自体の誤りで落ちる既知の例は `validate.py` の `KNOWN_SOURCE_ANOMALY` に理由つきで登録する（現在は無し）。

## 定期実行の監視

`run_local.py` は毎回の結果（成功・失敗と理由）をクローンの `.git/run_history.json` に残す。公式ページの取得失敗・のみバスの失敗・例外が **2 回続けて**起きたら
メール「定期実行が続けて失敗しています」を 1 回送る（回復すると解除）。cron 自体が動かない場合は自分では検知できない（記録が増えないだけ）。

## アクセスの配慮

- リクエスト間隔 3 秒，`robots.txt` を確認（禁止なら取得しない）
- 取得済み PDF は `If-None-Match` / `If-Modified-Since` の条件付き GET（未更新なら 304 で本体を転送しない）
- 取得の量は，2026-12-29 の通し実行の実測から計算して 1 か月に約 670 リクエスト（変更の前は約 1,600）

| 対象 | 頻度 | 1 か月のリクエスト数 |
|---|---|---|
| 全部の実行（robots.txt・時刻表のページと PDF・のみバスの PDF の更新日時・お知らせの一覧） | 月・木に約 33 | 約 290 |
| お知らせだけの実行（robots.txt と一覧の 3 ページ） | ほかの曜日に 6 | 約 130 |
| 確認済みのお知らせの本文と添付の更新日時 | 7 日ごとに約 19 | 約 80 |
| のみバスの全ページ | 28 日ごとに約 160 | 約 170 |

- 拒否・混雑の応答を受けたサイトには，その場で取得をやめ，401・403・429 は 3 日，503 は 1 日の間は取りに行かない（`Retry-After` が長ければその期限まで，最大 30 日）
- 同じサイトへの接続が 3 回続けて失敗したら，その実行では取得をやめる
- 控えている期限は `~/project/tmp/dx-timetable-watch-state/host_backoff.json` に残る．早く再開するときは，該当のホストの行を消す

## メールによる検知（やらない）

JAIST のメール（受信箱）を読んで改定を検知する案は，個人の受信箱に触れるため採用しない．検知は公式ページの監視のみ．

## 本番への反映の流れ

```
cron（月・木 09:00）→ run_local.py（手元のコード）: クローンを手元の main から作り直し，watch→apply→validate
 → 変化があれば auto/timetable-日付 の新ブランチに commit（ここで止まる．push しない）
 → メール（プレビューの URL・差分・push のコマンド）→ あなた: 確認 → git push -u origin <ブランチ> → PR → merge
 → deploy.yml が public/ を GitHub Pages に公開（Pages の公開元は main のみ）
```

- 実行するコードは手元のリポジトリ（`~/project/dx-timetable`）の commit 済みの内容だけ．クローン `~/project/tmp/dx-timetable-watch` は手元から作り（origin＝手元，pushurl＝GitHub），リモートのコードは取得も実行もしない（cron がリモートのコードを実行する危険は無い）
- プレビューは閲覧サーバー（8800）の `tmp/dx-timetable-watch/public/index.html`．変化が無い・反映できなかったときはブランチを作らず，要手動の行だけをメールする
- 同じ内容のメールは再送しない．確認して問題があれば何もせず，次の改定を待つ
- 反映の内容が，起点の同じ既存の `auto/timetable-*` のブランチと同じときは，新しいブランチを作らずにそのブランチを案内する
- 同じ内容かの判定では，見出しの日付・期限までの残り日数・公式ページ上の表記・JSON の `added_at` を除いて比較する（`test_run_local.py` で試験する）
- 2026-11-26〜12-03 は判定に日付が入っていたため，同じ内容のブランチとメールが実行のたびに作られた（修正済み）
- 反映した時刻表は，commit の前に変更履歴（`public/data/changelog.json`）へ項目として加える（`tools/changelog/changelog.py --add-missing`．文は区間と期間から作り，メールの「変更履歴」の節に出す）．変更履歴は実行の日付を含むため，同じ内容かの判定から除く
- cron: `0 9 * * 1,4 ~/project/dx-timetable/tools/watch/run_local.sh` と `0 9 * * 0,2,3,5,6 ~/project/dx-timetable/tools/watch/run_local.sh --notices`（ログ `~/project/tmp/dx-timetable-watch.log`）．2026-10-10 まで `run_local.sh` の cd が 1 階層多く一度も動いていなかった（修正済み）

## 元資料との照合 (`source_gate.py`)

2026-12-29 に，空港バスの PDF の「ウィンター期間中、運休」の行から運休中の便を作っていた誤りが見つかった．
パーサーの出力と既存の JSON の一致だけを見ていて，元資料との食い違いを検知できなかったため，`apply.py` は書き込みの前に次の 2 つで照合し，どちらかに引っかかれば「要手動: 元資料との照合で止めた」にする．

| 層 | 手段 | 止める条件 |
|---|---|---|
| 1（機械） | PDF の各行から時刻・空白を除き，数字を # にした文字を，区間ごとの登録表 `known_text.json` と比較する | 未登録の行が 1 つでもある（新しい注記・様式の変化）．運休・変更などの条件を書いた行は，日付と時刻も比較する．便が公開済みと同じ資料にも行う |
| 3（AI） | PDF のページの画像を `claude -p`（Read だけ）に書き起こさせ，解析結果と便の単位で比較する | 便が 1 つでも違う，または AI の失敗（1 回再試行） |

- IR の照合は，2026-03-14 改定の PDF の 417 便で一致した（2026-12-29，claude-opus-5-5，effort high，約 1 ドル）．
- AI には時刻を見せず（路線・停留所・曜日区分の骨組みだけ），AI の結果でデータを書き換えない．
- AI の結果は `ai_cache/` に PDF と骨組みのハッシュでキャッシュする（commit しない）．
- 取得した PDF は `pdf_cache/` に残す（commit しない）．
- 止まったときは，その PDF を見て確認してから次で登録する．

```bash
uv run --with pdfplumber python tools/watch/source_gate.py text 区間 tools/watch/pdf_cache/<ファイル>          # 未登録の行を見る
uv run --with pdfplumber python tools/watch/source_gate.py approve-text 区間 tools/watch/pdf_cache/<ファイル>  # 確かめた後に登録する
uv run --with pdfplumber --with pandas python tools/watch/source_gate.py ai 区間 public/data/regular/<JSON> <PDF>  # AI の照合だけを行う
```

パーサーの側も既定を拒否にした．空港バスのバス情報の列（`limo_komatsu.py` の分類表），のみバスの時刻のセル（`tools/nomibus/parse.py` の `NO_STOP` と `corrections.json`），IR の運行条件（凡例の塗りの色で決め，印の文字は照合だけに使う）は，未登録の文字・食い違いで止まる．公式の資料の誤記は検査から外さず，別の資料で確認した値を訂正表で入れる．

## 公式のお知らせの監視 (`notices.py`)

年末年始の運休・土休日ダイヤ・臨時列車は，時刻表の PDF が変わらず，お知らせのページにだけ掲載されることがある．
`run_local.py` は IR いしかわ鉄道・北陸鉄道のお知らせと，のみバスの運行情報を読み，確認の登録がまだの見出しを，登録されるまで週に 1 回以上メールで知らせる．グッズの販売など運行に関係しないと分かる語だけを除き，判断できない見出しは知らせる．

```bash
python3 tools/watch/notices.py                                   # 未確認のお知らせを見る
python3 tools/watch/notices.py ack "キー" --note "反映の要否と理由"   # 確認した後に登録する（notices_ack.json を commit する）
python3 tools/watch/run_local.py --notices --no-mail             # 毎日の実行と同じ確認を，メールなしで行う
```

確認済みのお知らせのうち，見出しに運行の語があり掲載から 90 日以内のものは，7 日ごとに本文と添付の更新日時を読む．確認したときから変わっていれば「確認した後に本文か添付が変わった」と知らせるので，内容を見てから同じキーでもう一度 `ack` する．
添付は，お知らせと同じサイトのものを 1 件につき 5 個まで，更新日時と大きさだけで見る（本体は取得しない）．別のサイトの添付の差し替えは検知できない．

毎日の実行は，同じ内容を同じ週に 2 回送らず，取得の失敗だけのときは続けて 2 回目から知らせる．記録（本文の値・送信済みの内容・取得を控える期限・のみバスの前回の確認日）は `~/project/tmp/dx-timetable-watch-state/` に置く．

12 月から 1/3 までは，年末年始の特別ダイヤが未登録の区間もメールで知らせる（`validate.py` の `year_end_warnings`）．

停留所の移設などの案内は `public/data/stop_notices.json` に登録する．期限の 21 日前から，延長の有無の確認をメールで求める（`validate.py` の `check_stop_notices`）．
