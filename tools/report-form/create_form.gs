/**
 * JAISTのりかえ「時刻表の誤りの報告」の Google フォームを作る（Google Apps Script）．
 *
 * 使い方: サークルの Google アカウントで https://script.google.com/home を開き，
 * 「新しいプロジェクト」に このファイルの全文を貼り，関数 createReportForm を 1 回実行する．
 * 実行ログに出る 3 行（編集の URL・回答の URL・事前入力の URL）を，アプリのリンクの作成に使う．
 *
 * 事前入力の URL の __ROUTE__・__DATE__・__DATA__ を，アプリが表示中の路線・日付・データのファイル名に置き換えて開く．
 * 名前・メールアドレスは集めない（回答にログインを求めない）．
 */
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

  const route = form.addTextItem()
    .setTitle('路線')
    .setHelpText('アプリから開いた場合は自動で入ります．')
    .setRequired(true);
  const date = form.addTextItem()
    .setTitle('表示していた日付')
    .setHelpText('例: 2026-12-04');
  const data = form.addTextItem()
    .setTitle('データ')
    .setHelpText('アプリから開いた場合は自動で入ります．そのままにしてください．');
  form.addParagraphTextItem()
    .setTitle('違っていた内容')
    .setHelpText('例: 小松駅 8:20 発と表示されたが，公式の時刻表では 8:25 発．')
    .setRequired(true);
  form.addCheckboxItem()
    .setTitle('正しい情報の根拠')
    .setChoiceValues(['公式の時刻表', '停留所の掲示', '実際に乗った', 'その他']);

  const prefill = form.createResponse()
    .withItemResponse(route.createResponse('__ROUTE__'))
    .withItemResponse(date.createResponse('__DATE__'))
    .withItemResponse(data.createResponse('__DATA__'))
    .toPrefilledUrl();

  Logger.log('編集の URL: ' + form.getEditUrl());
  Logger.log('回答の URL: ' + form.getPublishedUrl());
  Logger.log('事前入力の URL: ' + prefill);
}
