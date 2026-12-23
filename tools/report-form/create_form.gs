/**
 * 「JAISTのりかえ ご連絡フォーム」の Google フォームを作る・更新する（Google Apps Script）．
 *
 * 使い方: サークルの Google アカウントで https://script.google.com/home を開き，
 * プロジェクトにこのファイルの全文を貼って，次のどちらかの関数を実行する．
 *   updateContactForm  作成済みのフォーム（FORM_ID）を下の構成に合わせる（何回実行してもよい．既存の項目と回答は残す）
 *   createContactForm  フォームを新しく作る（回答の URL が変わり，アプリのリンクも替える必要があるため，ふつうは実行しない）
 * 実行の後，python3 tools/report-form/sync_form.py --write で public/js/report.js の entry の番号を公開中のフォームに合わせる．
 *
 * 構成（2026-12-12 のユーザーの指示で，時刻表の誤りの報告から，目的を選ぶ連絡のフォームにした）
 *   1 ページ目     目的（PURPOSES から 1 つ）．目的で次のページへ分岐する
 *   時刻表の誤り   違っていた内容 → 送信
 *   不具合         発生した事象・端末とブラウザ → 送信
 *   ご要望         ご要望の内容 → 送信
 *   ご意見・ご感想 ご意見・ご感想の内容 → 送信
 *   その他         内容 → 送信
 *   ご要望・ご意見・ご感想・その他は，それぞれ別のページと文言にする（2026-12-12 のユーザーの指示）
 * URL の項目は置かない．不具合のページでは URL を「発生した事象」に書いてもらう（2026-12-12 のユーザーの指示．sync_form.py が確認する）
 * 名前・メールアドレスは集めない（回答にログインを求めない）．このため画像の添付（ファイルのアップロードの項目）は使わない．
 * ファイルのアップロードの項目は回答者に Google アカウントへのログインを求めるため．
 *
 * PURPOSES はアプリが事前入力する値と同じにする（tools/report-form/test_form.py で試験する）．
 * 路線・時刻表の日付・正しい情報の根拠・データの項目と，時刻表の誤りのページの注意書きは，2026-12-12 のユーザーの指示で除いた（REMOVED_TITLES）．
 */
// 本番のアプリがリンクしているフォーム．URL を変えないため，作り直さずに updateContactForm で更新する（2026-12-12 のユーザーの判断）．
// 2026-12-12 に誤って createContactForm で作った別のフォーム（1Y0JSHO9…）は使わない
const FORM_ID = '16Mjs3Eo4Lv6uBnCXNtcA2uaaGYU0GDFgKgGcBdIMyA8';

const TITLE = 'JAISTのりかえ ご連絡フォーム';
const DESCRIPTION = [
  'JAISTのりかえは、JAIST Techサークルが開発している、JAIST 周辺の時刻表・乗換案内の非公式サービスです。',
  'このフォームでは、時刻表の誤り、不具合、ご要望、ご意見・ご感想を受け付けています。',
  '',
  '【お送りいただいた内容の取り扱い】',
  '・時刻表の修正、不具合の修正、サービスの改善の検討に利用します。',
  '・内容を確認するのは開発メンバーのみで、外部には公開しません。',
  '・氏名・メールアドレス等は収集しないため、匿名で投稿できます。ただし、個別の返信はできません。',
  '・氏名・学籍番号・連絡先など、個人を特定できる情報は記入しないでください。',
  '・すべてのご要望・ご意見にお応えできるとは限りません。あらかじめご了承ください。',
].join('\n');
const CONFIRMATION = 'ご連絡ありがとうございました。いただいた内容は開発メンバーが確認し、時刻表の修正やサービスの改善に役立てます。';

const PURPOSE_TITLE = '目的';
const PURPOSES = ['時刻表の誤り', '不具合の報告', '本サービスに関するご要望', '本サービスに関するご意見・ご感想', 'その他'];


// 各ページの説明（注意書き）と項目の説明．「」の中はアプリの画面のリンクの表示名（test_form.py が i18n.js にあるかを確認する）
const TIMETABLE_SECTION = '時刻表の誤り';
const WRONG_TITLE = '誤りの内容';
const WRONG_HELP = '路線・日付・停留所・時刻と、何と比べて違っていたか（公式の時刻表、停留所の掲示、実際の運行など）をご記入ください。\n'
  + '例: 12/10（水）の小松線で、JAIST 8:20 発と表示されたが、公式の時刻表では 8:25 発だった。';
// 消す項目の題．以前のバージョンで作った項目が残っていれば updateContactForm が消す（その項目への過去の回答もフォームから消える）
const REMOVED_TITLES = ['路線', '時刻表の日付', '表示していた日付', '正しい情報の根拠', 'データ', '開いていたページの URL', 'バグのあったページの URL'];

const BUG_SECTION = '不具合';
const BUG_NOTE = [
  '画面の表示や動作がおかしいときにご記入ください。',
  '・もう一度同じ操作を行い、同じことが起きるかをご確認のうえ送信いただくと、原因を特定しやすくなります。',
  '・開いていたページの URL（ブラウザのアドレス欄）を「発生した事象」に書き添えていただくと、経路検索などの同じ画面を再現できます。',
  '・画像は添付できません。エラーメッセージなど画面に表示された文は、そのまま書き写してください。',
].join('\n');
const BUG_TITLE = '発生した事象';
const BUG_HELP = '「行った操作」「起きたこと」「期待した動作」の順にご記入ください。\n'
  + '例: 経路検索で JAIST から金沢駅まで、12/10 9:00 出発で検索した。一覧が空のまま「読み込み中」が消えない。経路の一覧が表示されると思った。';
const DEVICE_TITLE = '端末とブラウザ';
const DEVICE_HELP = '分かる範囲でご記入ください。例: iPhone・Safari、Android・Chrome、Windows・Edge';

const REQUEST_SECTION = 'ご要望';
const REQUEST_NOTE = 'あると便利な機能、対応してほしい路線、見やすくしてほしい画面などをご記入ください。\nすべてにお応えできるとは限りませんが、今後の改善の参考にします。';
const REQUEST_TITLE = 'ご要望の内容';
const REQUEST_HELP = '例: 時刻表一覧で、よく使う路線を先頭に表示できるようにしてほしい。';
const OPINION_SECTION = 'ご意見・ご感想';
const OPINION_NOTE = '本サービスをご利用になった感想や、良かった点・使いにくかった点をご自由にご記入ください。';
const OPINION_TITLE = 'ご意見・ご感想';
const OTHER_SECTION = 'その他';
const OTHER_NOTE = '時刻表の誤り・不具合・ご要望・ご意見のいずれにも当たらないご連絡をご記入ください。';
const OTHER_TITLE = '内容';

function updateContactForm() {
  buildForm_(FormApp.openById(FORM_ID));
}

function createContactForm() {
  buildForm_(FormApp.create(TITLE));   // 公開は buildForm_ が行う（API で作るフォームは未公開で作られることがある）
}

// 項目を題で探し，無ければ作って，上の構成の順に並べ直す．REMOVED_TITLES のほかの既存の項目は消さない（回答を残すため）
function buildForm_(form) {
  form.setTitle(TITLE).setDescription(DESCRIPTION).setConfirmationMessage(CONFIRMATION);
  form.setCollectEmail(false);
  form.setLimitOneResponsePerUser(false);
  form.setAllowResponseEdits(false);
  // 2026-12-12 に本番のフォームで，受付を開いても回答者に「受け付けは終了しました」と出た．公開が止まっていたためと推察し，
  // 先に公開にする（setPublished は 2025 年からの機能で，無い環境では呼ばない）
  if (typeof form.setPublished === 'function') form.setPublished(true);
  form.setAcceptingResponses(true);

  const T = FormApp.ItemType;
  const purpose = ensure_(form, PURPOSE_TITLE, T.MULTIPLE_CHOICE, function() { return form.addMultipleChoiceItem(); }).asMultipleChoiceItem();
  const ttPage = ensure_(form, TIMETABLE_SECTION, T.PAGE_BREAK, function() { return form.addPageBreakItem(); }).asPageBreakItem();
  const wrong = ensure_(form, [WRONG_TITLE, '違っていた内容'], T.PARAGRAPH_TEXT, function() { return form.addParagraphTextItem(); });
  // 2026-12-18 にユーザーが題を手で変えた（バグ報告→不具合，違っていた内容→誤りの内容，起きたこと→発生した事象，ご意見・ご感想の内容→ご意見・ご感想）．
  // 以前の題の項目も見つけて題を替えて使う（作り直すと回答が分かれるため）
  const bugPage = ensure_(form, [BUG_SECTION, '不具合の報告', 'バグ報告'], T.PAGE_BREAK, function() { return form.addPageBreakItem(); }).asPageBreakItem();
  const bug = ensure_(form, [BUG_TITLE, '起きたこと'], T.PARAGRAPH_TEXT, function() { return form.addParagraphTextItem(); });
  const device = ensure_(form, DEVICE_TITLE, T.TEXT, function() { return form.addTextItem(); });
  // ご要望のページは，以前の「ご要望・ご意見・ご感想」のページ（3 つの目的で共通だった）を題を替えて使う
  const reqPage = ensure_(form, [REQUEST_SECTION, 'ご要望・ご意見・ご感想'], T.PAGE_BREAK, function() { return form.addPageBreakItem(); }).asPageBreakItem();
  const req = ensure_(form, REQUEST_TITLE, T.PARAGRAPH_TEXT, function() { return form.addParagraphTextItem(); });
  const opPage = ensure_(form, OPINION_SECTION, T.PAGE_BREAK, function() { return form.addPageBreakItem(); }).asPageBreakItem();
  const op = ensure_(form, [OPINION_TITLE, 'ご意見・ご感想の内容'], T.PARAGRAPH_TEXT, function() { return form.addParagraphTextItem(); });
  const otherPage = ensure_(form, OTHER_SECTION, T.PAGE_BREAK, function() { return form.addPageBreakItem(); }).asPageBreakItem();
  const other = ensure_(form, OTHER_TITLE, T.PARAGRAPH_TEXT, function() { return form.addParagraphTextItem(); });

  form.getItems().filter(function(i) { return REMOVED_TITLES.indexOf(i.getTitle()) >= 0; })
    .forEach(function(i) { form.deleteItem(i); });
  const order = [purpose, ttPage, wrong, bugPage, bug, device, reqPage, req, opPage, op, otherPage, other];
  order.forEach(function(item, i) { form.moveItem(item.getIndex(), i); });

  ttPage.setTitle(TIMETABLE_SECTION).setHelpText('');
  wrong.setTitle(WRONG_TITLE).setHelpText(WRONG_HELP).asParagraphTextItem().setRequired(true);
  bugPage.setTitle(BUG_SECTION).setHelpText(BUG_NOTE);
  bug.setTitle(BUG_TITLE).setHelpText(BUG_HELP).asParagraphTextItem().setRequired(true);
  device.setHelpText(DEVICE_HELP);
  reqPage.setTitle(REQUEST_SECTION).setHelpText(REQUEST_NOTE);
  req.setHelpText(REQUEST_HELP).asParagraphTextItem().setRequired(true);
  opPage.setTitle(OPINION_SECTION).setHelpText(OPINION_NOTE);
  op.setTitle(OPINION_TITLE).setHelpText('').asParagraphTextItem().setRequired(true);
  otherPage.setTitle(OTHER_SECTION).setHelpText(OTHER_NOTE);
  other.setHelpText('').asParagraphTextItem().setRequired(true);

  // 目的で分岐する．各ページの終わりは送信へ（ページ区切りの setGoToPage は，その直前のページを終えたときの行き先）
  purpose.setTitle(PURPOSE_TITLE).setRequired(true).setChoices([
    purpose.createChoice(PURPOSES[0], ttPage),
    purpose.createChoice(PURPOSES[1], bugPage),
    purpose.createChoice(PURPOSES[2], reqPage),
    purpose.createChoice(PURPOSES[3], opPage),
    purpose.createChoice(PURPOSES[4], otherPage),
  ]);
  [bugPage, reqPage, opPage, otherPage].forEach(function(p) { p.setGoToPage(FormApp.PageNavigationType.SUBMIT); });

  logUrls_(form);
}

// titles は題の候補（文字列か配列）．題と種類が合う最初の項目を返し，無ければ make() で作って題を付ける．
// 返すのは種類を問わない Item（asListItem などで種類ごとの操作に移る）．add〜Item が返す種類ごとの項目には as〜Item が無いため，番号で引き直す
function ensure_(form, titles, type, make) {
  const list = [].concat(titles);
  // 種類も合わせて探す．ご意見・ご感想はページと項目が同じ題のため（2026-12-18 にユーザーが項目の題を変えた）
  const found = form.getItems().find(function(i) { return list.indexOf(i.getTitle()) >= 0 && i.getType() === type; });
  if (found) return found;
  const made = make();
  made.setTitle(list[0]);
  return form.getItemById(made.getId());
}

function findItem_(form, title) {
  const item = form.getItems().find(function(i) { return i.getTitle() === title; });
  if (!item) throw new Error('項目「' + title + '」が見つからない');
  return item;
}

// 編集・回答・事前入力の URL を実行ログに出す．entry の番号は sync_form.py が回答のページから読むため，ここでは確認用
function logUrls_(form) {
  const prefill = form.createResponse()
    .withItemResponse(findItem_(form, PURPOSE_TITLE).asMultipleChoiceItem().createResponse(PURPOSES[0]))
    .toPrefilledUrl();
  Logger.log('公開: ' + (typeof form.isPublished === 'function' ? form.isPublished() : '（確認できない環境）') + '、受付: ' + form.isAcceptingResponses());
  Logger.log('編集の URL: ' + form.getEditUrl());
  Logger.log('回答の URL: ' + form.getPublishedUrl());
  Logger.log('事前入力の URL: ' + prefill);
}
