/**
 * 家計ダッシュボード用 Google Apps Script
 *
 * スプレッドシートに紐づけて使います（拡張機能 > Apps Script に貼り付け）。
 * - Gmail の利用通知メールを読んで「取引」シートに追記
 * - Google ドライブの「家計CSV」フォルダに置いた CSV を取り込み
 * - トークン付きの JSON API（doGet / doPost）で画面にデータを返す
 *
 * 家計データやトークンはこのファイルには書きません。
 * トークンはスクリプトプロパティ API_TOKEN に保存されます。
 */

// ===== 定数 =====

var SHEET_TX = '取引';
var SHEET_BAL = '残高';
var SHEET_RULES = '分類ルール';
var SHEET_HOLD = '保有数量';
var HOLD_HEADERS = ['銘柄', '数量', '口座', '種類', '価格ID', '単価（円）', '評価額（円）', '価格の更新日時'];

// 暗号資産の銘柄 → CoinGecko の ID（足りない銘柄は「保有数量」シートの「価格ID」に直接書けます）
var COINGECKO_IDS = {
  BTC: 'bitcoin', ETH: 'ethereum', XRP: 'ripple', SOL: 'solana', ADA: 'cardano',
  XDC: 'xdce-crowd-sale', DOGE: 'dogecoin', DOT: 'polkadot', LTC: 'litecoin',
  BCH: 'bitcoin-cash', LINK: 'chainlink', AVAX: 'avalanche-2', XLM: 'stellar',
  ATOM: 'cosmos', SHIB: 'shiba-inu', TRX: 'tron', XTZ: 'tezos', APT: 'aptos',
  SUI: 'sui', HBAR: 'hedera-hashgraph', POL: 'polygon-ecosystem-token', ETC: 'ethereum-classic',
  OAS: 'oasys', NEAR: 'near', ARB: 'arbitrum', OP: 'optimism'
};

var TX_HEADERS = ['ID', '日付', '種別', 'カテゴリ', '金額', '内容', '支払い手段', '取り込み元', 'メモ'];
var BAL_HEADERS = ['日付', '口座', '種類', '金額', 'メモ'];
var RULE_HEADERS = ['キーワード', 'カテゴリ'];

var EXPENSE_CATS = ['食費', '外食', '日用品', '交通', '住居', '水道光熱', '通信', 'サブスク',
  '趣味・娯楽', '衣服・美容', '医療', '交際費', '旅行', '税・保険', 'その他'];
var INCOME_CATS = ['給与', '賞与', '臨時収入'];
var TRANSFER_CATS = ['振替'];
var BALANCE_KINDS = ['銀行', '証券', '暗号資産', '電子マネー', 'ポイント', 'その他'];

// 画面（GitHub Pages）の URL
var PAGES_URL = 'https://ayunaku0318-commits.github.io/Money/';

var CSV_FOLDER = '家計CSV';
var CSV_DONE_FOLDER = '取込済';

var FIRST_IMPORT_DAYS = 90; // 初回はさかのぼって取り込む日数
var REGULAR_IMPORT_DAYS = 4; // 2回目以降に見る日数（重複は ID で除外）

// 最初に入れておく分類ルール（あとはシートで自由に足してください）
// 上から順に見て、最初に当たったものを使います。
var DEFAULT_RULES = [
  ['カード', '振替'], // カード代の引き落とし（銀行明細側）
  ['メルペイ', '振替'],
  ['証券', '振替'],
  ['給与', '給与'], ['キュウヨ', '給与'],
  ['賞与', '賞与'], ['ショウヨ', '賞与'],
  ['スターバックス', '外食'], ['STARBUCKS', '外食'], ['マクドナルド', '外食'], ['ドトール', '外食'],
  ['タリーズ', '外食'], ['スシロー', '外食'], ['すき家', '外食'], ['吉野家', '外食'], ['松屋', '外食'],
  ['ガスト', '外食'], ['サイゼリヤ', '外食'], ['UBER EATS', '外食'], ['出前館', '外食'],
  ['セブン', '食費'], ['ファミリーマート', '食費'], ['ローソン', '食費'], ['ミニストップ', '食費'],
  ['イオン', '食費'], ['マックスバリュ', '食費'], ['西友', '食費'], ['業務スーパー', '食費'],
  ['マツモトキヨシ', '日用品'], ['ウエルシア', '日用品'], ['スギ薬局', '日用品'], ['ダイソー', '日用品'],
  ['ニトリ', '日用品'], ['無印', '日用品'],
  ['クリニック', '医療'], ['CLINIC', '医療'], ['KURINIT', '医療'], ['病院', '医療'], ['歯科', '医療'],
  ['楽天モバイル', '通信'], ['ドコモ', '通信'], ['DOCOMO', '通信'], ['ソフトバンク', '通信'], ['AU ', '通信'],
  ['NETFLIX', 'サブスク'], ['SPOTIFY', 'サブスク'], ['APPLE.COM', 'サブスク'], ['YOUTUBE', 'サブスク'],
  ['AMAZON PRIME', 'サブスク'], ['GOOGLE', 'サブスク'], ['ANTHROPIC', 'サブスク'], ['CLAUDE', 'サブスク'],
  ['JR', '交通'], ['SUICA', '交通'], ['ENEOS', '交通'], ['タクシー', '交通'], ['ETC', '交通'],
  ['電力', '水道光熱'], ['でんき', '水道光熱'], ['ガス', '水道光熱'], ['水道', '水道光熱'],
  ['ユニクロ', '衣服・美容'], ['美容', '衣服・美容'],
  ['ホテル', '旅行'], ['HOTEL', '旅行'], ['じゃらん', '旅行'], ['楽天トラベル', '旅行']
];

// あとから足した初期ルール。すでにシートがある場合も、取り込み時に一度だけ末尾へ追加します。
var RULES_VERSION = 2;
var DEFAULT_RULES_V2 = [
  ['ペイペイ', '振替'], ['PAYPAY', '振替'], // PayPay へのチャージ・PayPayカードの引き落とし
  ['ヨキンキ', '振替'], // ATM での入金
  ['CD:', '振替'], // ATM での引き出し（ほかの口座へ移す用途）
  ['エスビ-アイ', '振替'], // SBI 系（証券・暗号資産）への入出金
  ['リソク', '臨時収入'], // 利息
  ['ヤチン', '住居']
];

// メールの取り込み設定
var MAIL_SOURCES = [
  {
    name: '三井住友カード',
    query: 'from:statement@vpass.ne.jp subject:ご利用のお知らせ',
    parse: parseSmbcCard_
  },
  {
    name: 'Oliveデビット',
    query: 'from:smbc-debit@smbc-card.com subject:ご利用のお知らせ',
    parse: parseSmbcCard_
  },
  {
    name: '楽天カード',
    query: 'from:info@mail.rakuten-card.co.jp subject:カード利用のお知らせ',
    parse: parseRakutenCard_
  }
];

// ===== メニューと初期設定 =====

function onOpen() {
  SpreadsheetApp.getUi().createMenu('家計')
    .addItem('初期設定', 'setup')
    .addItem('iPhone と接続（QRコード）', 'showConnectQr')
    .addItem('今すぐ取り込み（メール＋CSV）', 'importAll')
    .addItem('トークンを表示', 'showToken')
    .addItem('トークンを作り直す', 'resetToken')
    .addToUi();
}

/** シート作成、CSV フォルダ作成、トークン発行、1時間ごとの自動取り込みを設定 */
function setup() {
  var ss = SpreadsheetApp.getActive();
  ensureSheet_(ss, SHEET_TX, TX_HEADERS);
  ensureSheet_(ss, SHEET_BAL, BAL_HEADERS);
  var rules = ensureSheet_(ss, SHEET_RULES, RULE_HEADERS);
  if (rules.getLastRow() < 2) {
    rules.getRange(2, 1, DEFAULT_RULES.length, 2).setValues(DEFAULT_RULES);
    rules.getRange(rules.getLastRow() + 1, 1, DEFAULT_RULES_V2.length, 2).setValues(DEFAULT_RULES_V2);
    PropertiesService.getScriptProperties().setProperty('RULES_VERSION', String(RULES_VERSION));
  }
  getCsvFolder_();

  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty('API_TOKEN')) props.setProperty('API_TOKEN', newToken_());

  var exists = ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === 'importAll';
  });
  if (!exists) ScriptApp.newTrigger('importAll').timeBased().everyHours(1).create();

  importAll();
  alert_('初期設定が終わりました。次に「デプロイ > 新しいデプロイ」でウェブアプリとして公開し、' +
    'そのあとメニューの「家計 > iPhone と接続（QRコード）」を開いてください。');
}

function showToken() {
  var token = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  var msg = '画面に接続するためのトークンです。他人に見せないでください。\n\n' + token;
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}

/**
 * iPhone で読み取る QR コードを表示します。
 * QR には画面の URL と、API の URL・トークンが入っています（# 以降なのでサーバーには送られません）。
 */
function showConnectQr() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('API_TOKEN');
  if (!token) { ui.alert('先に「初期設定」を実行してください。'); return; }

  var apiUrl = props.getProperty('WEBAPP_URL');
  if (!apiUrl) {
    var auto = ScriptApp.getService().getUrl() || '';
    if (/\/exec$/.test(auto)) apiUrl = auto;
  }
  if (!apiUrl) {
    var res = ui.prompt('ウェブアプリの URL',
      'デプロイ時に表示された https://script.google.com/macros/s/…/exec の URL を貼り付けてください。', ui.ButtonSet.OK_CANCEL);
    if (res.getSelectedButton() !== ui.Button.OK) return;
    apiUrl = res.getResponseText().trim();
  }
  if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(apiUrl)) {
    ui.alert('URL の形が違います。https://script.google.com/macros/s/…/exec の形で入れてください。');
    return;
  }
  props.setProperty('WEBAPP_URL', apiUrl);

  var link = PAGES_URL + '#u=' + encodeURIComponent(apiUrl) + '&t=' + encodeURIComponent(token);
  var html = HtmlService.createHtmlOutput(
    '<div style="font-family:sans-serif;text-align:center">' +
    '<p>iPhone のカメラでこの QR コードを読み取り、出てきたリンクを Safari で開いてください。</p>' +
    '<div id="qr" style="display:inline-block;background:#fff;padding:8px"></div>' +
    '<p style="font-size:12px;color:#666">接続できたら、Safari の共有ボタンから「ホーム画面に追加」を選びます。<br>' +
    'この QR コードにはトークンが入っているので、人に見せないでください。</p>' +
    '<script src="' + PAGES_URL + 'vendor/qrcode.js"></script>' +
    '<script>var q=qrcode(0,"M");q.addData(' + JSON.stringify(link) + ');q.make();' +
    'document.getElementById("qr").innerHTML=q.createSvgTag(5,4);</script></div>'
  ).setWidth(380).setHeight(520);
  ui.showModalDialog(html, 'iPhone と接続');
}

function resetToken() {
  PropertiesService.getScriptProperties().setProperty('API_TOKEN', newToken_());
  alert_('トークンを作り直しました。iPhone は「iPhone と接続（QRコード）」でつなぎ直してください。');
}

function alert_(msg) {
  try { SpreadsheetApp.getUi().alert(msg); } catch (e) { Logger.log(msg); }
}

function newToken_() {
  return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
}

function ensureSheet_(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) sh = ss.insertSheet(name);
  if (sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sh.setFrozenRows(1);
  }
  return sh;
}

// ===== 取り込み =====

function importAll() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return { mail: 0, csv: 0, skipped: true };
  try {
    upgradeRules_();
    var mail = importMail_();
    var csv = importCsv_();
    var hold = updateHoldings_();
    return { mail: mail, csv: csv, holdings: hold };
  } finally {
    lock.releaseLock();
  }
}

function importMail_() {
  var props = PropertiesService.getScriptProperties();
  var days = props.getProperty('MAIL_IMPORTED_ONCE') ? REGULAR_IMPORT_DAYS : FIRST_IMPORT_DAYS;
  var since = new Date(Date.now() - days * 86400000);
  var existing = existingIds_();
  var rules = loadRules_();
  var rows = [];

  MAIL_SOURCES.forEach(function (src) {
    var start = 0;
    while (true) {
      var threads = GmailApp.search(src.query + ' newer_than:' + days + 'd', start, 100);
      threads.forEach(function (th) {
        th.getMessages().forEach(function (msg) {
          if (msg.getDate() < since) return;
          var items;
          try {
            items = src.parse(msg.getPlainBody() || '', msg);
          } catch (e) {
            Logger.log('解析失敗 ' + src.name + ' ' + msg.getId() + ': ' + e);
            return;
          }
          items.forEach(function (it, i) {
            var id = 'mail:' + msg.getId() + '#' + i;
            if (existing[id]) return;
            existing[id] = true;
            var cat = categorize_(it.desc, rules, 'expense');
            var type = typeOf_(cat);
            rows.push([id, it.date, type, cat, it.amount, it.desc, src.name, 'メール', it.memo || '']);
          });
        });
      });
      if (threads.length < 100) break;
      start += 100;
    }
  });

  appendTx_(rows);
  props.setProperty('MAIL_IMPORTED_ONCE', '1');
  return rows.length;
}

/** 三井住友カード（クレジット）と Olive デビットの利用通知 */
function parseSmbcCard_(body, msg) {
  var t = normalize_(body);
  var m = t.match(/◇利用日\s*:\s*(\d{4}\/\d{1,2}\/\d{1,2})(?:\s+(\d{1,2}:\d{2}))?/);
  var shop = t.match(/◇利用先\s*:\s*(.+)/);
  var kind = t.match(/◇利用取引\s*:\s*(.+)/);
  var amt = t.match(/◇利用金額\s*:\s*([\d,]+)\s*円/);
  if (!m || !amt) {
    // HTML 版の書式: ご利用日時:2026/12/20 12:03 店名(買物) 430円
    var h = t.match(/ご利用日時\s*:\s*(\d{4}\/\d{1,2}\/\d{1,2})\s+(\d{1,2}:\d{2})\s+(.+?)\((.+?)\)\s*([\d,]+)\s*円/);
    if (!h) return [];
    return [cardItem_(h[1], h[2], h[3], h[4], h[5])];
  }
  return [cardItem_(m[1], m[2], shop ? shop[1] : '', kind ? kind[1] : '', amt[1])];
}

function cardItem_(date, time, shop, kind, amount) {
  var a = toNumber_(amount);
  kind = (kind || '').trim();
  if (/取消|返品|キャンセル/.test(kind)) a = -a; // 取り消しは支出を減らす
  return {
    date: toDate_(date, time),
    desc: (shop || '').trim(),
    amount: a,
    memo: kind && kind !== '買物' ? kind : ''
  };
}

/** 楽天カードの利用お知らせ（1通に複数件あることがある） */
function parseRakutenCard_(body) {
  var t = normalize_(body);
  var re = /■利用日:\s*(\d{4}\/\d{1,2}\/\d{1,2})[\s\S]*?■利用先:\s*(.+)[\s\S]*?■利用金額:\s*([\d,]+)\s*円/g;
  var out = [];
  var m;
  while ((m = re.exec(t)) !== null) {
    out.push({ date: toDate_(m[1]), desc: m[2].trim(), amount: toNumber_(m[3]) });
  }
  return out;
}

// ----- CSV -----

var MONEY_FOLDER = 'Money';

/**
 * ドライブの整理: スプレッドシートを「Money」フォルダに入れ、
 * CSV 置き場「家計CSV」もその中に置く。何度呼んでも同じ状態になる。
 *   （スプレッドシートの元の親）/Money/ スプレッドシート
 *                                     /家計CSV/取込済/
 */
function getMoneyFolder_() {
  var file = DriveApp.getFileById(SpreadsheetApp.getActive().getId());
  var parents = file.getParents();
  var parent = parents.hasNext() ? parents.next() : DriveApp.getRootFolder();
  if (parent.getName() === MONEY_FOLDER) return parent;
  var it = parent.getFoldersByName(MONEY_FOLDER);
  var money = it.hasNext() ? it.next() : parent.createFolder(MONEY_FOLDER);
  file.moveTo(money);
  return money;
}

function getCsvFolder_() {
  var money = getMoneyFolder_();
  var inMoney = money.getFoldersByName(CSV_FOLDER);
  var folder;
  if (inMoney.hasNext()) {
    folder = inMoney.next();
  } else {
    // 以前はマイドライブ直下に作っていたので、あればそれを移す
    var old = DriveApp.getFoldersByName(CSV_FOLDER);
    folder = old.hasNext() ? old.next() : money.createFolder(CSV_FOLDER);
    folder.moveTo(money);
  }
  var d = folder.getFoldersByName(CSV_DONE_FOLDER);
  var done = d.hasNext() ? d.next() : folder.createFolder(CSV_DONE_FOLDER);
  return { folder: folder, done: done };
}

/**
 * 「家計CSV」フォルダの CSV を取り込みます。
 * ファイル名の先頭（_ より前）を支払い手段・口座名として使います。
 * 例: PayPayカード_202612.csv、静岡銀行_202612.csv
 */
function importCsv_() {
  var f = getCsvFolder_();
  var files = f.folder.getFiles();
  var existing = existingIds_();
  var rules = loadRules_();
  var total = 0;
  while (files.hasNext()) {
    var file = files.next();
    if (!/\.csv$/i.test(file.getName())) continue;
    var source = file.getName().replace(/\.csv$/i, '').split('_')[0];
    if (source === '保有') {
      try {
        total += importHoldingsCsv_(file.getBlob());
        file.moveTo(f.done);
      } catch (e) {
        Logger.log('保有 CSV 取り込み失敗 ' + file.getName() + ': ' + e);
      }
      continue;
    }
    if (source === '残高') {
      try {
        total += importBalanceCsv_(file.getBlob());
        file.moveTo(f.done);
      } catch (e) {
        Logger.log('残高 CSV 取り込み失敗 ' + file.getName() + ': ' + e);
      }
      continue;
    }
    var rows;
    try {
      rows = parseCsvFile_(file.getBlob(), source, rules, existing);
    } catch (e) {
      Logger.log('CSV 取り込み失敗 ' + file.getName() + ': ' + e);
      continue;
    }
    appendTx_(rows);
    total += rows.length;
    file.moveTo(f.done);
  }
  return total;
}

/**
 * 「残高_….csv」は取引ではなく残高の記録として読みます。
 * 列: 日付, 口座, 種類, 金額, メモ（1 行目は見出し）
 */
function importBalanceCsv_(blob) {
  var text = blob.getDataAsString('UTF-8').replace(/^\uFEFF/, '');
  var data = Utilities.parseCsv(text);
  var sh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_BAL, BAL_HEADERS);
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var d = toDate_(r[0]);
    var amount = toNumber_(r[3]);
    if (!d || !r[1] || !isNumeric_(r[3])) continue;
    var kind = BALANCE_KINDS.indexOf(String(r[2]).trim()) >= 0 ? String(r[2]).trim() : 'その他';
    rows.push([d, String(r[1]).trim().slice(0, 50), kind, amount, String(r[4] || '').slice(0, 500)]);
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, BAL_HEADERS.length).setValues(rows);
  return rows.length;
}

// ===== 保有数量 × 時価 =====

/**
 * 「保有_….csv」で保有数量を登録します（列: 銘柄, 数量, 口座, 種類。1 行目は見出し）。
 * 同じ口座の行はファイルの内容で置き換えます。
 */
function importHoldingsCsv_(blob) {
  var data = Utilities.parseCsv(blob.getDataAsString('UTF-8').replace(/^\uFEFF/, ''));
  var incoming = [];
  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var sym = String(r[0] || '').trim().toUpperCase();
    if (!sym || !isNumeric_(r[1])) continue;
    var account = String(r[2] || '暗号資産').trim();
    var kind = BALANCE_KINDS.indexOf(String(r[3] || '').trim()) >= 0 ? String(r[3]).trim() : '暗号資産';
    incoming.push([sym, toNumber_(r[1]), account, kind, COINGECKO_IDS[sym] || '', '', '', '']);
  }
  if (!incoming.length) return 0;
  var accounts = {};
  incoming.forEach(function (r) { accounts[r[2]] = true; });
  var sh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_HOLD, HOLD_HEADERS);
  var keep = [];
  if (sh.getLastRow() >= 2) {
    keep = sh.getRange(2, 1, sh.getLastRow() - 1, HOLD_HEADERS.length).getValues()
      .filter(function (r) { return r[0] && !accounts[r[2]]; });
    sh.getRange(2, 1, sh.getLastRow() - 1, HOLD_HEADERS.length).clearContent();
  }
  var rows = keep.concat(incoming);
  sh.getRange(2, 1, rows.length, HOLD_HEADERS.length).setValues(rows);
  return incoming.length;
}

/**
 * 保有数量に最新の円建て価格を掛けて評価額を出し、口座ごとの合計を
 * 「残高」シートに今日の日付で記録します（同じ日の行は上書き）。
 */
function updateHoldings_() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(SHEET_HOLD);
  if (!sh || sh.getLastRow() < 2) return 0;
  var range = sh.getRange(2, 1, sh.getLastRow() - 1, HOLD_HEADERS.length);
  var rows = range.getValues();

  var ids = {};
  rows.forEach(function (r) {
    if (!r[4] && COINGECKO_IDS[String(r[0]).toUpperCase()]) r[4] = COINGECKO_IDS[String(r[0]).toUpperCase()];
    if (r[4]) ids[r[4]] = true;
  });
  var idList = Object.keys(ids);
  if (!idList.length) return 0;

  var prices;
  try {
    var res = UrlFetchApp.fetch('https://api.coingecko.com/api/v3/simple/price?vs_currencies=jpy&ids=' +
      encodeURIComponent(idList.join(',')), { muteHttpExceptions: true, headers: { accept: 'application/json' } });
    if (res.getResponseCode() !== 200) throw new Error('HTTP ' + res.getResponseCode());
    prices = JSON.parse(res.getContentText());
  } catch (e) {
    Logger.log('価格の取得に失敗（前回の価格を使います）: ' + e);
    prices = {};
  }

  var now = new Date();
  var totals = {};
  rows.forEach(function (r) {
    var p = prices[r[4]] && prices[r[4]].jpy;
    if (p) { r[5] = p; r[7] = now; }
    var price = Number(r[5]) || 0;
    r[6] = Math.round(Number(r[1]) * price);
    if (!totals[r[2]]) totals[r[2]] = { kind: r[3], amount: 0, memo: [] };
    totals[r[2]].amount += r[6];
    totals[r[2]].memo.push(r[0] + ' ' + r[1] + '（' + r[6].toLocaleString() + '円）');
  });
  range.setValues(rows);

  var bsh = ensureSheet_(ss, SHEET_BAL, BAL_HEADERS);
  var today = ymd_(now);
  var existing = bsh.getLastRow() >= 2 ? bsh.getRange(2, 1, bsh.getLastRow() - 1, 2).getValues() : [];
  Object.keys(totals).forEach(function (account) {
    var t = totals[account];
    var row = [toDate_(today), account, t.kind, t.amount, '自動: ' + t.memo.join(', ')];
    for (var i = existing.length - 1; i >= 0; i--) {
      var d = existing[i][0] instanceof Date ? ymd_(existing[i][0]) : String(existing[i][0]);
      if (d === today && existing[i][1] === account) {
        bsh.getRange(i + 2, 1, 1, BAL_HEADERS.length).setValues([row]);
        return;
      }
    }
    bsh.appendRow(row);
  });
  return Object.keys(totals).length;
}

var COL_KEYS = {
  date: ['ご利用日', '利用日', 'お取引日', '取引日', '取扱日', '年月日', '日付', '約定日'],
  desc: ['ご利用店名', '利用店名', 'ご利用先', '利用先', '加盟店', '店名', 'お取引内容', '取引内容', '摘要', '内容', '明細', '取引先'],
  out: ['出金金額', '出金額', 'お引出', '引出金額', 'お支払い金額', '支払い金額', '出金'],
  in_: ['入金金額', '入金額', 'お預入', '預入金額', 'お預かり金額', '預かり金額', '入金'],
  amount: ['ご利用金額', '利用金額', 'お支払金額', '支払金額', '取引金額', '金額']
};

function findCol_(header, keys) {
  for (var k = 0; k < keys.length; k++) {
    for (var c = 0; c < header.length; c++) {
      if (header[c].indexOf(keys[k]) >= 0) return c;
    }
  }
  return -1;
}

function parseCsvFile_(blob, source, rules, existing) {
  var text = blob.getDataAsString('UTF-8');
  if (text.indexOf('\uFFFD') >= 0) text = blob.getDataAsString('Shift_JIS');
  text = text.replace(/^\uFEFF/, '');
  var data = Utilities.parseCsv(text);

  var hi = -1, col;
  for (var r = 0; r < Math.min(data.length, 15); r++) {
    var header = data[r].map(function (s) { return normalize_(String(s)).trim(); });
    var c = {
      date: findCol_(header, COL_KEYS.date),
      desc: findCol_(header, COL_KEYS.desc),
      out: findCol_(header, COL_KEYS.out),
      in_: findCol_(header, COL_KEYS.in_),
      amount: findCol_(header, COL_KEYS.amount)
    };
    if (c.date >= 0 && (c.amount >= 0 || c.out >= 0 || c.in_ >= 0)) { hi = r; col = c; break; }
  }
  if (hi < 0) throw new Error('見出し行（日付と金額の列）が見つかりません');

  var seen = {};
  var rows = [];
  for (var i = hi + 1; i < data.length; i++) {
    var row = data[i];
    var date = toDate_(row[col.date]);
    if (!date) continue;
    var desc = col.desc >= 0 ? String(row[col.desc] || '').trim() : '';
    var type, amount, fallback;
    var outRaw = col.out >= 0 ? String(row[col.out] || '').trim() : '';
    var inRaw = col.in_ >= 0 ? String(row[col.in_] || '').trim() : '';
    var outV = isNumeric_(outRaw) ? toNumber_(outRaw) : 0;
    var inV = isNumeric_(inRaw) ? toNumber_(inRaw) : 0;
    // 静岡銀行の CSV は「摘要」の列がなく、出金の行は 支払い金額・摘要、
    // 入金の行は 摘要・預かり金額 の順に詰めて出力される。数字でない方を摘要として読む。
    if (!desc && col.out >= 0 && col.in_ >= 0) {
      if (outV && inRaw && !isNumeric_(inRaw)) desc = inRaw;
      else if (inV && outRaw && !isNumeric_(outRaw)) desc = outRaw;
    }
    if (outV || inV) {
      if (outV) { amount = outV; fallback = 'expense'; } else { amount = inV; fallback = 'income'; }
    } else if (col.amount >= 0) {
      amount = toNumber_(row[col.amount]);
      fallback = 'expense';
    }
    if (!amount) continue;

    desc = normalize_(desc); // 半角カナを全角にして読みやすく
    var key = [source, ymd_(date), desc, amount, fallback].join('|');
    seen[key] = (seen[key] || 0) + 1;
    var id = 'csv:' + md5_(key + '|' + seen[key]);
    if (existing[id]) continue;
    existing[id] = true;

    var cat = categorize_(desc, rules, fallback);
    type = typeOf_(cat);
    if (fallback === 'income' && type === '支出') { cat = '臨時収入'; type = '収入'; }
    if (fallback === 'expense' && type === '収入') { cat = 'その他'; type = '支出'; }
    rows.push([id, date, type, cat, amount, desc, source, 'CSV', '']);
  }
  return rows;
}

// ===== 分類 =====

function upgradeRules_() {
  var props = PropertiesService.getScriptProperties();
  if (Number(props.getProperty('RULES_VERSION') || 1) >= RULES_VERSION) return;
  var sh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_RULES, RULE_HEADERS);
  var have = {};
  loadRules_().forEach(function (r) { have[r[0]] = true; });
  var add = DEFAULT_RULES_V2.filter(function (r) { return !have[matchKey_(r[0])]; });
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 2).setValues(add);
  props.setProperty('RULES_VERSION', String(RULES_VERSION));
}

function loadRules_() {
  var sh = SpreadsheetApp.getActive().getSheetByName(SHEET_RULES);
  if (!sh || sh.getLastRow() < 2) return [];
  return sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues()
    .filter(function (r) { return r[0] && r[1]; })
    .map(function (r) { return [matchKey_(r[0]), String(r[1])]; });
}

function categorize_(desc, rules, fallback) {
  var d = matchKey_(desc);
  for (var i = 0; i < rules.length; i++) {
    if (d.indexOf(rules[i][0]) >= 0) return rules[i][1];
  }
  return fallback === 'income' ? '臨時収入' : 'その他';
}

function typeOf_(cat) {
  if (INCOME_CATS.indexOf(cat) >= 0) return '収入';
  if (TRANSFER_CATS.indexOf(cat) >= 0) return '振替';
  return '支出';
}

// ===== シート読み書き =====

function txSheet_() {
  return ensureSheet_(SpreadsheetApp.getActive(), SHEET_TX, TX_HEADERS);
}

function existingIds_() {
  var sh = txSheet_();
  var map = {};
  if (sh.getLastRow() < 2) return map;
  sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { map[r[0]] = true; });
  return map;
}

function appendTx_(rows) {
  if (!rows.length) return;
  var sh = txSheet_();
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, TX_HEADERS.length).setValues(rows);
  sh.getRange(2, 2, sh.getLastRow() - 1, 1).setNumberFormat('yyyy-mm-dd hh:mm');
}

function findTxRow_(id) {
  var sh = txSheet_();
  if (sh.getLastRow() < 2) return -1;
  var ids = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (ids[i][0] === id) return i + 2;
  return -1;
}

// ===== API =====

function doGet(e) {
  var p = (e && e.parameter) || {};
  if (!checkToken_(p.token)) return json_({ ok: false, error: 'unauthorized' });
  try {
    if ((p.action || 'data') === 'data') return json_(getData_(Number(p.months) || 13));
    return json_({ ok: false, error: 'unknown action' });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  var body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: 'bad request' }); }
  if (!checkToken_(body.token)) return json_({ ok: false, error: 'unauthorized' });

  if (body.action === 'import') return json_({ ok: true, result: importAll() });

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return json_({ ok: false, error: 'busy' });
  try {
    switch (body.action) {
      case 'setCategory': return json_(setCategory_(body));
      case 'addTx': return json_(addTx_(body));
      case 'deleteTx': return json_(deleteTx_(body));
      case 'addBalance': return json_(addBalance_(body));
      case 'addRule': return json_(addRule_(body));
      default: return json_({ ok: false, error: 'unknown action' });
    }
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function checkToken_(given) {
  var token = PropertiesService.getScriptProperties().getProperty('API_TOKEN');
  if (!token || typeof given !== 'string' || given.length !== token.length) return false;
  var diff = 0;
  for (var i = 0; i < token.length; i++) diff |= token.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function getData_(months) {
  var since = new Date();
  since.setMonth(since.getMonth() - months + 1, 1);
  since.setHours(0, 0, 0, 0);

  var sh = txSheet_();
  var tx = [];
  if (sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, TX_HEADERS.length).getValues().forEach(function (r) {
      var d = r[1] instanceof Date ? r[1] : toDate_(r[1]);
      if (!d || d < since) return;
      tx.push({
        id: String(r[0]), date: ymd_(d), time: Utilities.formatDate(d, 'Asia/Tokyo', 'HH:mm'),
        type: r[2], category: r[3], amount: Number(r[4]) || 0, desc: String(r[5]),
        method: String(r[6]), source: String(r[7]), memo: String(r[8])
      });
    });
  }
  tx.sort(function (a, b) { return (b.date + b.time).localeCompare(a.date + a.time); });

  var bsh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_BAL, BAL_HEADERS);
  var balances = [];
  if (bsh.getLastRow() >= 2) {
    bsh.getRange(2, 1, bsh.getLastRow() - 1, BAL_HEADERS.length).getValues().forEach(function (r) {
      var d = r[0] instanceof Date ? r[0] : toDate_(r[0]);
      if (!d) return;
      balances.push({ date: ymd_(d), account: String(r[1]), kind: String(r[2]), amount: Number(r[3]) || 0 });
    });
  }

  return {
    ok: true,
    generatedAt: new Date().toISOString(),
    categories: { expense: EXPENSE_CATS, income: INCOME_CATS, transfer: TRANSFER_CATS },
    balanceKinds: BALANCE_KINDS,
    transactions: tx,
    balances: balances
  };
}

function validCategory_(cat) {
  return EXPENSE_CATS.concat(INCOME_CATS, TRANSFER_CATS).indexOf(cat) >= 0;
}

function setCategory_(b) {
  if (!validCategory_(b.category)) return { ok: false, error: 'カテゴリが不正です' };
  var row = findTxRow_(b.id);
  if (row < 0) return { ok: false, error: '取引が見つかりません' };
  var sh = txSheet_();
  sh.getRange(row, 3, 1, 2).setValues([[typeOf_(b.category), b.category]]);
  return { ok: true };
}

function addTx_(b) {
  if (!validCategory_(b.category)) return { ok: false, error: 'カテゴリが不正です' };
  var d = toDate_(b.date);
  var amount = Number(b.amount);
  if (!d || !amount) return { ok: false, error: '日付と金額を入れてください' };
  var id = 'manual:' + Utilities.getUuid();
  appendTx_([[id, d, typeOf_(b.category), b.category, amount, String(b.desc || '').slice(0, 200),
    String(b.method || '手入力').slice(0, 50), '手入力', String(b.memo || '').slice(0, 200)]]);
  return { ok: true, id: id };
}

function deleteTx_(b) {
  var row = findTxRow_(b.id);
  if (row < 0) return { ok: false, error: '取引が見つかりません' };
  // メール・CSV 由来は行を消すと次の取り込みで復活するため、種別を「除外」にする
  if (String(b.id).indexOf('manual:') === 0) txSheet_().deleteRow(row);
  else txSheet_().getRange(row, 3).setValue('除外');
  return { ok: true };
}

function addBalance_(b) {
  var d = toDate_(b.date);
  var amount = Number(b.amount);
  if (!d || !b.account || isNaN(amount)) return { ok: false, error: '日付・口座・金額を入れてください' };
  var kind = BALANCE_KINDS.indexOf(b.kind) >= 0 ? b.kind : 'その他';
  var sh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_BAL, BAL_HEADERS);
  sh.appendRow([d, String(b.account).slice(0, 50), kind, amount, String(b.memo || '').slice(0, 200)]);
  return { ok: true };
}

/** 画面でカテゴリを直したとき、同じ店を次から自動でそのカテゴリにする */
function addRule_(b) {
  if (!validCategory_(b.category) || !b.keyword) return { ok: false, error: '不正な入力です' };
  var sh = ensureSheet_(SpreadsheetApp.getActive(), SHEET_RULES, RULE_HEADERS);
  // 新しいルールを先頭に入れて優先させる
  sh.insertRowAfter(1);
  sh.getRange(2, 1, 1, 2).setValues([[String(b.keyword).slice(0, 100), b.category]]);
  return { ok: true };
}

// ===== ユーティリティ =====

/** 全角英数・記号を半角に（NFKC） */
function normalize_(s) {
  return String(s).normalize('NFKC');
}

function isNumeric_(v) {
  var t = normalize_(String(v || '')).replace(/[,円¥\s]/g, '');
  return /^-?\d+(\.\d+)?$/.test(t);
}

/**
 * 分類ルールの照合用に表記ゆれをそろえる。
 * 銀行の明細は半角カナで小さい文字がなく（キュウヨ → キユウヨ）、長音が - になる（カード → カ-ド）ため。
 */
function matchKey_(s) {
  return normalize_(String(s || '')).toUpperCase()
    .replace(/[ー－−–—‐]/g, '-')
    .replace(/[ァィゥェォッャュョヮ]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 1); });
}

function toNumber_(v) {
  if (typeof v === 'number') return v;
  var s = normalize_(String(v || '')).replace(/[,円¥\\\s]/g, '');
  var n = Number(s);
  return isNaN(n) ? 0 : n;
}

function toDate_(v, time) {
  if (v instanceof Date) return v;
  var s = normalize_(String(v || '')).trim();
  var m = s.match(/^(\d{4})[\/\-年.](\d{1,2})[\/\-月.](\d{1,2})日?(?:\s+(\d{1,2}):(\d{2}))?/) ||
          s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  var hh = m[4], mm = m[5];
  if (time) { var t = time.split(':'); hh = t[0]; mm = t[1]; }
  var d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(hh || 0), Number(mm || 0));
  return isNaN(d.getTime()) ? null : d;
}

function ymd_(d) {
  return Utilities.formatDate(d, 'Asia/Tokyo', 'yyyy-MM-dd');
}

function md5_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('').slice(0, 20);
}
