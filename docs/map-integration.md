<!-- doc-kind: spec -->
# JAIST MAP との連携の設計（2026-12-07 の見直し）

## 要約

:::message
質問は「JAIST MAP と連携するとき，のりかえ側の実装・形式・API・構成は何がよいか．今の設計を更新する必要はないか」．

結論として，構成（静的配信と端末の中の探索）は今のままでよい．連携の主な形は「地図のピンから URL で経路検索を開く」に改め，これまで推奨していた「地図が planner.js とデータを読み込む」形は保留にする．URL の約束には 5 点の更新が要り，最大の障害は経路検索が本番（main）に無いことである．
:::

```mermaid
flowchart LR
  P[JAIST MAP のピン] -->|"乗り換え検索<br>route.html?to=緯度,経度&toName=店名&pin=ID"| R[のりかえ route.html]
  R -->|"JAIST MAP で見る<br>?pin=ID"| P
  R --> D[(public/data の時刻表 JSON)]
```

## 1 前提（2026-12-07 に確認した事実）

| 項目 | JAIST MAP | JAISTのりかえ |
|---|---|---|
| 置き場 | 学内のサイト https://tech.jaist.ac.jp/map/ （ログイン・ピンの追加），公開のサイト https://jaist-tech.github.io/jaist-map/ （見るだけ．学内から自動でコピーする予定） | https://jaist-tech.github.io/dx-timetable/ （GitHub Pages） |
| 技術 | Leaflet 1.9.4・MapLibre GL 5.24.0，`static/js/app.js` | 静的な HTML と JS，`public/js/planner.js` |
| データ | `pins.json`（15 件．`id`・`lat`・`lng`・`title`・`description`・`google_maps_url`・`tags`・`board_path`・`created_at`） | `public/data/`（合計 約 570 KB，39 ファイル．古いバージョンを含む） |
| 受け付ける URL | `?pin=ID`，`#map=ズーム/緯度/経度` | `route.html?from=…&to=…`（feature/route-search にだけある） |
| CORS（Cross-Origin Resource Sharing） | `Access-Control-Allow-Origin: *` | `Access-Control-Allow-Origin: *` |

- JAIST MAP の各ピンには「バスアプリを開く」ボタンがあり，`busUrl(pin)` はのりかえのトップを返すだけである．
- `app.js` のコメントには「目的地を渡せるようになったら busUrl(pin) で pin.lat / pin.lng を付ける」とあり，地図側は座標を渡す準備ができている．
- 経路検索（`route.html`・`planner.js`）は feature/route-search にだけあり，main より 49 commit 先・2 commit 後ろである．

## 2 連携の形の比較（0 から）

| 案 | 地図側の手間 | 両者の結び付き | 判定 |
|---|---|---|---|
| A URL で経路検索を開く | `busUrl` の 1 関数 | URL の引数だけ | **採用**（最初に行う） |
| B planner.js と data/ を地図が読み込む | 部品の読み込みと結果の描画 | のりかえ内部のデータの形が約束になる | 保留（地図の中に経路を描くときに検討） |
| C 停留所の一覧の JSON を公開 | 停留所の層の描画 | 小さな JSON の形だけ | 次の段階（地図に停留所を表示するとき） |
| D iframe で画面ごと埋め込む | 枠の配置 | 画面の全体 | 不採用（スマホでは地図の画面が狭い） |
| E サーバーの API | 取得だけ | サーバーの運用 | 不採用（静的配信を外れ，現在地をサーバーへ送ることになる） |
| F GTFS-JP で出力 | 変換の処理 | 標準の形 | 不採用（地図の用途には重い．他のサービスへ提供するときに検討） |

これまでの設計（route-search-plan.md の 6 章）は B を推奨していた．A を主にする理由は次の 3 つである．

- 地図側に必要なのはピンのボタンのリンクだけで，A なら 1 関数の変更で十分である．
- B では `manifest.json` や `regular/` の形まで地図との約束になり，のりかえ側の形式の変更が地図を壊す．
- A では時刻表の更新も探索の改良ものりかえ側だけで完結し，地図側の更新は要らない．

## 3 URL の約束（バージョン 1）

```
https://jaist-tech.github.io/dx-timetable/route.html?to=36.453705,136.623073&toName=若竹&pin=pin_3bab4c36
```

| 引数 | 形 | 省略したとき | 状態 |
|---|---|---|---|
| `to` | 停留所名か `緯度,経度`（WGS84 の 10 進．地図の `lat,lng` と同じ順） | 自動では探さない | 実装済み |
| `toName` | 行き先の表示名（60 字まで．文字列として表示する） | 座標を表示する | 実装済み（未 push） |
| `from` | 停留所名・`緯度,経度`・`here`（現在地） | JAIST | 実装済み（未 push） |
| `fromName` | 出発地の表示名 | 停留所名か座標 | 実装済み（未 push） |
| `date`・`depart`・`arrive`・`prio` | `YYYY-MM-DD`・`HH:MM`・`HH:MM`・`time` など | 今日・今の時刻・早い順 | 実装済み |
| `pin` | JAIST MAP のピンの ID | 戻るリンクを表示しない | 読み取りだけ実装済み．戻るリンクは作らない（2026-12-10 のユーザーの判断．地図は経路検索を新しいタブで開き，元のタブへ戻れるため） |

- のりかえ側は知らない引数を無視し，引数の追加で互換を保つ．
- 引数の意味を変えるときは，別の名前の引数を新しく作る．
- `pin` から作る戻るリンクの URL の基底はのりかえ側に固定し，任意の戻り先の URL は受け付けない（他のサイトへ誘導する悪用を防ぐ）．
- 現在地の座標は端末の中だけで使い，保存も送信もしない（今の route.html と同じ）．

## 4 今の実装から更新が要る点

| 順 | 点 | 根拠 | 対応 |
|---|---|---|---|
| 1 | 経路検索が本番に無い | main に `route.html` が無い | feature/route-search を main に合わせ，PR を作る（マージは承認の後） |
| 2 | `from` を省略できない | `route.js` は `from` と `to` の両方があるときだけ自動で探す．地図は行き先しか知らない | 省略時は JAIST，`here` で現在地 |
| 3 | 行き先が座標で表示される | 表示名を受け付ける引数が無い | `toName`・`fromName` を追加 |
| 4 | 停留所から遠いピンは 0 件 | 15 件のうち 4 件は徒歩 15 分以内に停留所が無い（下の表） | 0 件のときだけ 30 分まで広げて「徒歩が長い」と表示し，それでも無いときは Google マップの経路のリンクを表示 |
| 5 | 戻るリンクが無い | | 作らない（2026-12-10 のユーザーの判断） |
| 6 | URL の読み取りに試験が無い | 読み取りが画面のコードの中にある | 読み取りを純関数に分け，`tests/` に Node の試験を追加 |

2〜4 と 6 は 2026-12-07 に feature/route-search へ実装した（未 push）．URL の読み取りは `public/js/route-query.js`，試験は `tests/route-query.test.js` と `tests/planner.test.js` の「遠い地点」である．候補の停留所までの徒歩の上限は `Planner.plan` の `nearMaxMin`（既定 15 分）で指定する．

B を後で使うときのため，`planner.js` の座標は `lon` に加えて地図と同じ `lng` も受け付ける．

### 停留所から遠いピン（徒歩は planner.js と同じく直線 ×1.3 ÷ 分速 80 m で計算）

| ピン | 最寄りの停留所 | 直線 | 徒歩 |
|---|---|---|---|
| 魚がし食堂東力店 | 西金沢駅 | 1047 m | 17 分 |
| ジョイフル小松店 | 小杉公民館 | 1004 m | 16 分 |
| 中華料理 昇龍 金沢店 | 野町駅 | 983 m | 16 分 |
| 牛乳村夢番地 | 三ツ口 | 3090 m | 50 分 |

残りの 11 件は徒歩 8 分以内に停留所がある．

## 5 地図側の変更（上の 1〜3 が本番に入った後に JAIST MAP の担当が行う）

```js
const BUS_APP_URL = 'https://jaist-tech.github.io/dx-timetable/route.html';
const BUS_LABEL = '乗り換え検索';   // 鉄道（IR・石川線）も含むため，バスに限らない名前にする
function busUrl(pin) {
  const q = new URLSearchParams({ to: `${pin.lat},${pin.lng}`, toName: pin.title || '', pin: pin.id || '' });
  return `${BUS_APP_URL}?${q}`;
}
```

## 6 次の段階（必要になったとき）

| 段階 | 内容 | 条件 |
|---|---|---|
| C 停留所の層 | `api/v1/stops.json`（`apiVersion`・停留所の固定の ID・名前・`lat`・`lng`・路線）を公開し，地図が停留所を表示する | 停留所の固定の ID を決定する（今は名前で識別しており，名前の変更で壊れる） |
| B 地図の中の経路 | 地図が `Planner.plan()` を呼び，結果（`apiVersion: 1`）を地図に描く | 地図側が経路の描画を求めたとき |
| ピンを行き先の候補に | のりかえの行き先の入力で JAIST MAP の `pins.json` を候補に表示する | 実装済み（2026-12-08，未 push）．公開版は学内版から数分おきに自動で更新される |

- のりかえは JAIST MAP の公開版の `https://jaist-tech.github.io/jaist-map/pins.json` の `title`・`lat`・`lng` だけを読む．この場所と項目名を変えないよう，JAIST MAP の担当にユーザーが伝える（2026-12-08 に決定）．形を約束した別のファイル（`api/v1/pins.json` など）は作らない．
