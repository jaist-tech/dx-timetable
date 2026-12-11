/**
 * JAISTのりかえ「時刻表の誤りの報告」の Google フォームを作る・更新する（Google Apps Script）．
 *
 * 使い方: サークルの Google アカウントで https://script.google.com/home を開き，
 * 新しいプロジェクトに このファイルの全文を貼って，次のどちらかの関数を実行する．
 *   createReportForm  フォームを新しく作る（作成済み．2026-12-04 に選択式・カレンダーの形で作り直した）
 *   updateReportForm  作成済みのフォーム（FORM_ID）の「路線」を選択式に，「時刻表の日付」をカレンダーにし，
 *                     路線の選択肢を ROUTES に，各項目の説明を ROUTE_HELP・DATE_HELP・DATA_HELP に合わせる（何回実行してもよい）
 * 実行の後，python3 tools/report-form/sync_form.py --write で public/js/report.js の entry の番号を公開中のフォームに合わせる．
 *
 * ROUTES は public/timetable.html の路線の一覧（日本語名）と同じにする（tools/report-form/test_routes.py で試験する）．
 * 名前・メールアドレスは集めない（回答にログインを求めない）．
 */
const FORM_ID = '16Mjs3Eo4Lv6uBnCXNtcA2uaaGYU0GDFgKgGcBdIMyA8';

const ROUTES = [
  'JAIST Shuttle 鶴来線',
  'JAIST Shuttle 小松線',
  '北陸鉄道 石川線',
  'IRいしかわ鉄道',
  '小松空港連絡バス',
  'のみバス 連携（朝夕・北廻り）',
  'のみバス 連携（朝夕・南廻り）',
  'のみバス 連携（日中）',
  'のみバス 連携（朝・寺井高校）',
  'のみバス 観光（松井ミュージアム行）',
  'のみバス 観光（陶芸村・辰口温泉行）',
  'のみバス 循環（根上地区）',
  'のみバス 循環（寺井地区）',
  'のみバス 循環（岩本方面）',
  'のみバス 循環（高座方面）',
  'のみバス 循環（鍋谷方面）',
  'のみバス 循環（坪野方面）',
  'その他（経路検索・地図など）',
];

function createReportForm() {
  const form = FormApp.create('JAISTのりかえ 時刻表の誤りの報告');
  form.setDescription(
    'JAISTのりかえの時刻表が，公式の時刻表や実際の運行と違っていたときに知らせてください．\n' +
    '名前・メールアドレスは集めません．'
  );
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false);
  form.setAllowResponseEdits(false);
  form.setAcceptingResponses(true);
  form.setConfirmationMessage('報告をありがとうございます．確認して修正します．');
  // 2025 年以降に API で作るフォームは未公開で作られることがあるため，対応している環境では公開にする
  if (typeof form.setPublished === 'function') form.setPublished(true);

  addRouteItem_(form);
  addDateItem_(form);
  form.addTextItem()
    .setTitle('データ')
    .setHelpText(DATA_HELP);
  form.addParagraphTextItem()
    .setTitle('違っていた内容')
    .setHelpText('例: 小松駅 8:20 発と表示されたが，公式の時刻表では 8:25 発．')
    .setRequired(true);
  form.addCheckboxItem()
    .setTitle('正しい情報の根拠')
    .setChoiceValues(['公式の時刻表', '停留所の掲示', '実際に乗った', 'その他']);

  logUrls_(form);
}

function updateReportForm() {
  const form = FormApp.openById(FORM_ID);

  // 路線: 選択式でなければ同じ位置で選択式に置き換え，選択式なら選択肢だけを ROUTES にする
  const route = findItem_(form, '路線');
  if (route.getType() === FormApp.ItemType.LIST) {
    route.asListItem().setChoiceValues(ROUTES).setHelpText(ROUTE_HELP);
  } else {
    const index = route.getIndex();
    form.deleteItem(route);
    form.moveItem(addRouteItem_(form).getIndex(), index);
  }

  // 時刻表の日付: カレンダー（日付の項目）でなければ同じ位置で置き換え，日付の項目なら題と説明だけを今のものにする
  // 2026-12-04 に作ったフォームでは題が「表示していた日付」の記述式だった
  const date = findItem_(form, ['時刻表の日付', '表示していた日付']);
  if (date.getType() === FormApp.ItemType.DATE) {
    date.setTitle(DATE_TITLE).setHelpText(DATE_HELP);
  } else {
    const index = date.getIndex();
    form.deleteItem(date);
    form.moveItem(addDateItem_(form).getIndex(), index);
  }

  findItem_(form, 'データ').setHelpText(DATA_HELP);

  logUrls_(form);
}

function addRouteItem_(form) {
  return form.addListItem()
    .setTitle('路線')
    .setHelpText(ROUTE_HELP)
    .setChoiceValues(ROUTES)
    .setRequired(true);
}

// 時刻表の日付は，誤りのあった時刻表がどの日のものかを示す．開発側はこの日付から，アプリが使ったデータのファイルと
// 平日・土日祝・特別ダイヤの別を求め，同じ日の公式の時刻表と比較する
const DATE_TITLE = '時刻表の日付';
const DATE_HELP = '誤りのあった時刻表の日付です．ふつうは見た日で，経路検索で日付を選んだときはその日です．「誤りを報告」や「報告のフォームを開く」から開いた場合は今日の日付が入ります．';

// 説明の「誤りを報告」は時刻表一覧（timetable.html）の各時刻表の下のリンク，「報告のフォームを開く」は「このサービスについて」の連絡の欄のリンク．
// 以前は「アプリから開いた場合」と書いていたが，どこから開いた場合かが分からないと指摘された（2026-12-12）
const ROUTE_HELP = '時刻表一覧の「誤りを報告」から開いた場合は，自動で選ばれます．';
const DATA_HELP = '時刻表一覧の「誤りを報告」から開いた場合は，表示していた時刻表のファイルが自動で入ります．そのままにしてください．';

function addDateItem_(form) {
  return form.addDateItem().setTitle(DATE_TITLE).setHelpText(DATE_HELP);
}

// titles は題の候補（文字列か配列）．最初に見つかった項目を返す
function findItem_(form, titles) {
  const list = [].concat(titles);
  const item = form.getItems().find(function(i) { return list.indexOf(i.getTitle()) >= 0; });
  if (!item) throw new Error('項目「' + list.join('」「') + '」が見つからない');
  return item;
}

// 編集・回答・事前入力の URL を実行ログに出す．事前入力の URL から entry の番号を読み取る
function logUrls_(form) {
  const prefill = form.createResponse()
    .withItemResponse(findItem_(form, '路線').asListItem().createResponse(ROUTES[0]))
    .withItemResponse(findItem_(form, DATE_TITLE).asDateItem().createResponse(new Date(2026, 11, 4)))
    .withItemResponse(findItem_(form, 'データ').asTextItem().createResponse('__DATA__'))
    .toPrefilledUrl();
  Logger.log('編集の URL: ' + form.getEditUrl());
  Logger.log('回答の URL: ' + form.getPublishedUrl());
  Logger.log('事前入力の URL: ' + prefill);
}
