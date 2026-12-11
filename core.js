// 就活ボード：判断だけを置く（シート・メール・通信には触らない）。
// Google Apps Script でも Node（試験・見本サーバー）でも同じファイルが動く。
// 画面（index.html）も読み込む。Apps Script では main.js と同じ場所に並ぶので、関数名は main.js と重ねない（main.js 側は名前の最後に _ を付ける）。

var SK_STATUSES = ['', '応募済', '見送り'];

// シートの列の並び（1行目は見出し）。
var SK_COLS = {
  deadlines: ['id', 'date', 'company', 'what', 'memo', 'important', 'status'],
  todos: ['id', 'text', 'due', 'done'],
  preds: ['when', 'company', 'what']
};
var SK_HEADERS = {
  deadlines: ['ID', '締切日', '会社', '内容', 'メモ', '重要', '状態（空=まだ／応募済／見送り）'],
  todos: ['ID', 'やること', '期限', '済'],
  preds: ['時期', '業界・会社', '内容']
};

// 日付を yyyy-MM-dd にそろえる。シートが日付型に変えてしまったもの、2026/12/16 の形も読む。
function skDate(v) {
  if (v === null || v === undefined || v === '') return '';
  if (Object.prototype.toString.call(v) === '[object Date]') {
    if (isNaN(v.getTime())) return '';
    return new Date(v.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
  }
  var m = /^\s*(\d{4})[-\/.](\d{1,2})[-\/.](\d{1,2})/.exec(String(v));
  if (!m) return '';
  return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
}

function skBool(v) {
  if (v === true) return true;
  var s = String(v === null || v === undefined ? '' : v).trim().toLowerCase();
  return s === 'true' || s === '○' || s === '◯' || s === '1' || s === 'y' || s === 'yes' || s === '済' || s === '✓';
}

// シートの行（見出しを除く）を中身の一覧にする。空の行は飛ばす。
function skRows(kind, rows) {
  var cols = SK_COLS[kind], out = [];
  for (var i = 1; i < rows.length; i++) {
    var r = rows[i], o = {}, blank = true;
    for (var c = 0; c < cols.length; c++) {
      var v = r[c] === undefined || r[c] === null ? '' : r[c];
      if (String(v).trim() !== '') blank = false;
      o[cols[c]] = v;
    }
    if (blank) continue;
    if (kind === 'deadlines') {
      o.id = String(o.id).trim() || 'row' + (i + 1);
      o.date = skDate(o.date);
      o.company = String(o.company).trim(); o.what = String(o.what).trim(); o.memo = String(o.memo).trim();
      o.important = skBool(o.important);
      o.status = SK_STATUSES.indexOf(String(o.status).trim()) >= 0 ? String(o.status).trim() : '';
    } else if (kind === 'todos') {
      o.id = String(o.id).trim() || 'row' + (i + 1);
      o.text = String(o.text).trim(); o.due = skDate(o.due); o.done = skBool(o.done);
    } else {
      o.when = String(o.when).trim(); o.company = String(o.company).trim(); o.what = String(o.what).trim();
    }
    out.push(o);
  }
  return out;
}

// 中身1件をシートの1行にする（書き込み用）。
function skRow(kind, o) {
  if (kind === 'deadlines') return [o.id, o.date, o.company || '', o.what || '', o.memo || '', o.important ? '○' : '', o.status || ''];
  if (kind === 'todos') return [o.id, o.text || '', o.due || '', o.done ? '済' : ''];
  return [o.when || '', o.company || '', o.what || ''];
}

function skDays(fromYmd, toYmd) {
  return Math.round((Date.parse(toYmd + 'T00:00:00Z') - Date.parse(fromYmd + 'T00:00:00Z')) / 86400e3);
}

// 今日から within 日以内に締切が来る、まだ手をつけていないもの。近い順。
function skDueSoon(data, today, within) {
  var out = [];
  (data.deadlines || []).forEach(function (d) {
    if (!d.date || d.status) return;
    var n = skDays(today, d.date);
    if (n >= 0 && n <= within) out.push({kind: '締切', date: d.date, days: n, title: d.company + '：' + d.what, important: d.important});
  });
  (data.todos || []).forEach(function (t) {
    if (!t.due || t.done) return;
    var n = skDays(today, t.due);
    if (n >= 0 && n <= within) out.push({kind: 'やること', date: t.due, days: n, title: t.text, important: false});
  });
  out.sort(function (a, b) { return a.days - b.days || (b.important ? 1 : 0) - (a.important ? 1 : 0); });
  return out;
}

function skMd(ymd) { var p = ymd.split('-'); return Number(p[1]) + '/' + Number(p[2]); }

// 朝のメール。知らせるものが無ければ null（送らない）。
function skMail(items, today, appUrl) {
  if (!items.length) return null;
  var lines = items.map(function (it) {
    var when = it.days === 0 ? '今日' : it.days === 1 ? '明日' : 'あと' + it.days + '日';
    return '・' + when + '（' + skMd(it.date) + '）' + (it.important ? '【重要】' : '') + it.title;
  });
  var first = items[0].days === 0 ? '今日' : items[0].days === 1 ? '明日' : 'あと' + items[0].days + '日';
  return {
    subject: '就活ボード：' + first + '締切 ほか' + items.length + '件',
    body: skMd(today) + ' の就活ボード\n\n' + lines.join('\n') + '\n' + (appUrl ? '\n開く: ' + appUrl + '\n' : '')
  };
}

// 画面からの変更1件を、データに当てる。同じ変更が2回届いても結果は同じになる（送信待ちの再送に備える）。
// 戻り値は変わったかどうか。data はその場で書き換える。
function skApply(data, op) {
  if (!op || !op.type) return false;
  var list = op.type.indexOf('Todo') >= 0 || op.type === 'todo' ? data.todos : data.deadlines;
  var find = function () { for (var i = 0; i < list.length; i++) if (list[i].id === op.id) return i; return -1; };
  var i = find();
  switch (op.type) {
    case 'status':
      if (i < 0 || SK_STATUSES.indexOf(op.status) < 0 || list[i].status === op.status) return false;
      list[i].status = op.status; return true;
    case 'addDeadline':
      if (i >= 0 || !skDate(op.date) || !String(op.company || '').trim()) return false;
      list.push({id: op.id, date: skDate(op.date), company: String(op.company).trim(), what: String(op.what || '').trim(),
                 memo: String(op.memo || '').trim(), important: !!op.important, status: ''});
      return true;
    case 'delDeadline':
    case 'delTodo':
      if (i < 0) return false;
      list.splice(i, 1); return true;
    case 'todo':
      if (i < 0 || list[i].done === !!op.done) return false;
      list[i].done = !!op.done; return true;
    case 'addTodo':
      if (i >= 0 || !String(op.text || '').trim()) return false;
      list.push({id: op.id, text: String(op.text).trim(), due: skDate(op.due), done: false});
      return true;
  }
  return false;
}

// 受け付け口。deps は読み書きの道具（GAS ならシート、見本サーバーならメモリ）。
//   deps.secret: 合言葉 / deps.read(): {deadlines, todos, preds} / deps.write(op, data): 変更を保存
function skHandle(req, deps) {
  if (!req || typeof req !== 'object') return {ok: false, error: 'bad'};
  if (!deps.secret || req.key !== deps.secret) return {ok: false, error: 'key'};
  if (req.action === 'all') return {ok: true, data: deps.read()};
  if (req.action === 'op') {
    var data = deps.read();
    var changed = skApply(data, req.op);
    if (changed) deps.write(req.op, data);
    return {ok: true, changed: changed};
  }
  return {ok: false, error: 'action'};
}

// 最初にシートへ入れる中身（2026-12-11 時点。外資就活ドットコムの 12/10 掲載と、28卒実績からの予測）。
var SK_SEED = {
  deadlines: [
    ['d01', '2026-12-12', 'リブ・コンサルティング', '3daysインターン（ES不要・選考直結）', '中堅の経営コンサル', false],
    ['d02', '2026-12-14', 'プロレド・パートナーズ', 'ロジカルシンキング・ケース面接入門', 'ケース面接の入門に', false],
    ['d03', '2026-12-15', 'キャディ', 'ファーストキャリアの選び方セミナー', '', false],
    ['d04', '2026-12-16', 'P&Gジャパン', 'PGQUEST（ビジネスコンテスト）', '外資メーカー本命なら最優先', true],
    ['d05', '2026-12-21', 'GMOインターネットグループ', 'オンライン説明会（経営幹部候補）', '', false],
    ['d06', '2026-12-21', 'プロレド・パートナーズ', 'コンサル業界セミナー', '業界研究に', false],
    ['d07', '2026-12-31', 'GMOインターネットグループ', '超早期1dayインターン（選考直結）', '面接の練習に', false],
    ['d08', '2027-01-08', 'キャディ', '1-Dayインターン（本選考直結）', '', false],
    ['d09', '2027-01-10', '外資就活ドットコム', 'Meetup KICK OFF 2027 東京', 'デロイトほか座談会', false],
    ['d10', '2027-01-15', '外資就活ドットコム', '外資就活Expo 東京（1/17 渋谷）締切15:00', 'Amazon・P&G・三菱商事・SMBC・MS・BCG講演', true],
    ['d11', '2027-01-20', 'レイヤーズ・コンサルティング', '1日GDインターン（本選考優遇）', 'GDの練習に', false],
    ['d12', '2027-02-01', 'アビームコンサルティング', '29卒プレエントリー', '登録だけでOK', false],
    ['d13', '2027-02-24', '外資就活ドットコム', '外資就活Expo 関西', '', false],
    ['d14', '2027-03-31', 'GMOインターネットグループ', '1か月ビジネスインターンほか', 'ガクチカ作りに', false]
  ].map(function (r) { return {id: r[0], date: r[1], company: r[2], what: r[3], memo: r[4], important: r[5], status: ''}; }),
  todos: [
    ['t01', '外資就活ドットコム・ONE CAREER に29卒で登録し、志望企業をフォロー', ''],
    ['t02', 'P&G「PGQUEST」を見て出るか決める', '2026-12-16'],
    ['t03', '外資就活Expo 東京にエントリー（15:00まで）', '2027-01-15'],
    ['t04', 'ケース面接入門（12/14）か GMO 1dayインターン（12/31）に1つ申し込む', '2026-12-14'],
    ['t05', '玉手箱の問題集を1冊買う', ''],
    ['t06', '業界リサーチを読んで、気になる業界を3つに絞る', ''],
    ['t07', '自己分析シートの「基本」を埋める（学部・英語・得意不得意）', '']
  ].map(function (r) { return {id: r[0], text: r[1], due: r[2], done: false}; }),
  preds: [
    ['2027年1月〜', '戦略コンサル（BCG ほか）', '29卒向け募集が出始める'],
    ['2027年2〜3月', 'Big4・総合コンサル', '募集の山（3月）'],
    ['2027年3月〜', '外銀（GS・MS・JPM ほか）', 'サマージョブ募集開始'],
    ['2027年4月', '外資メーカー（P&G・ユニリーバ ほか）', '募集の山'],
    ['2027年4〜5月', '外資IT（Google・Amazon・MS）', '職種により5月上旬に終了'],
    ['2027年3〜6月', '外銀', 'サマー ES（28卒のGSは6/18）'],
    ['2027年5〜7月', 'MBB・A.T.カーニー', 'サマー ES'],
    ['2027年5月中旬', '伊藤忠・三菱商事', '夏インターン締切'],
    ['2027年5月下旬', '住友商事・丸紅・野村・大和', '夏インターン締切'],
    ['2027年6月上旬', 'メガバンク3行', '夏インターン締切'],
    ['2027年6月中旬', '三井不動産・三菱地所・トヨタ', '夏インターン締切'],
    ['2027年7月', 'NTTデータ・日立・電通・博報堂', '夏インターン締切'],
    ['2027年9〜10月', '外銀・戦略コンサル', 'サマー経由の内定'],
    ['2027年10月〜', '総合商社', '秋冬インターン（2〜3割が内定）'],
    ['2027年12月〜', '三井物産', 'インターン第1クール締切（参加しないと入社不可）'],
    ['2028年3〜6月', '日系大手・商社', '本選考']
  ].map(function (r) { return {when: r[0], company: r[1], what: r[2]}; })
};

if (typeof module !== 'undefined') {
  module.exports = {SK_STATUSES: SK_STATUSES, SK_COLS: SK_COLS, SK_HEADERS: SK_HEADERS, SK_SEED: SK_SEED,
    skDate: skDate, skBool: skBool, skRows: skRows, skRow: skRow, skDays: skDays, skDueSoon: skDueSoon,
    skMail: skMail, skApply: skApply, skHandle: skHandle};
}
