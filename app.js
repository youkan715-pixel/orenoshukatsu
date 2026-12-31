// 画面。データには store を通してだけ触る。文字はすべて textContent で入れる（シートの中身をそのまま HTML にしない）。

var store = createStore({
  storage: window.localStorage, fetch: window.fetch.bind(window), now: Date.now, random: Math.random, apply: skApply
});
var ui = {tab: 'dead', filter: 'open', ivTab: 'practice', infoTab: 'note', pracTab: 'web', drill: null, drillDone: null, caseId: null, voice: {qid: null, text: '', rec: null, on: false, secs: 0}, settings: false, busy: false, msg: '',
          armed: null, triage: {last: null, later: []}, open: {}, thinking: {}, aiErr: {}};
var TABS = ['dead', 'todo', 'self', 'es', 'iv', 'prac', 'info'];
var AI_ERRORS = {nokey: 'AI のキーがまだ入っていません（Apps Script の ANTHROPIC_API_KEY）', offline: '電波がつながっていません',
                 empty: '先に本文を書いてください', key: '合言葉が違います', ai: 'AI が答えられませんでした。少しおいてもう一度',
                 form: '採点できませんでした。もう一度「採点する」を押してください'};

// 業界の絞り込み。全ページ共通で、端末に覚えておく。知らない業界なら「すべて」に戻す。
var IND_STORE = 'shukatsu-v1:ind';
ui.ind = (function () { var v = ''; try { v = localStorage.getItem(IND_STORE) || ''; } catch (e) {}
  return INDUSTRIES.some(function (i) { return i.key === v; }) ? v : ''; })();

function indChips() {
  return h('div', {class: 'chips scroll', role: 'group', 'aria-label': '業界'}, [['', 'すべて']].concat(INDUSTRIES.map(function (i) { return [i.key, i.key]; })).map(function (o) {
    return h('button', {class: 'chip', type: 'button', 'aria-pressed': String(ui.ind === o[0]), onclick: function () {
      ui.ind = o[0]; try { localStorage.setItem(IND_STORE, o[0]); } catch (e) {} render(true);
    }}, o[1]);
  }));
}
function indEmpty(what) { return h('p', {class: 'note'}, ui.ind ? '「' + ui.ind + '」の' + what + 'はまだありません。' : 'まだありません。'); }

function todayYmd() { return new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10); }
function md(ymd) { var p = ymd.split('-'); return Number(p[1]) + '/' + Number(p[2]); }
function leftLabel(n) { return n === 0 ? '今日' : n === 1 ? '明日' : n > 0 ? 'あと' + n + '日' : n + '日'; }

// 小さな部品づくり。子は文字か要素。
function h(tag, attrs, kids) {
  var el = document.createElement(tag);
  Object.keys(attrs || {}).forEach(function (k) {
    var v = attrs[k];
    if (v === null || v === undefined || v === false) return;
    if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  });
  [].concat(kids || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  });
  return el;
}

// 開け閉めできる箱。開いているかを覚えておき、描き直しても戻す。
function fold(key, summary, body, cls) {
  var d = h('details', {class: cls || 'fold', open: !!ui.open[key]}, [h('summary', {}, summary)].concat(body));
  d.addEventListener('toggle', function () { ui.open[key] = d.open; });
  return d;
}

// 書いている途中は描き直さない（文字が消えたり、キーボードが閉じたりしないように）。
function editing() {
  var a = document.activeElement;
  return a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && a.type !== 'checkbox')) && document.getElementById('main').contains(a);
}

// 書いた文字が保存される前に消えないよう、離れた時（change）に保存する。
function area(id, value, rows, onsave, placeholder, oninput) {
  return h('textarea', {id: id, rows: rows || 4, value: value || '', placeholder: placeholder || '',
    onchange: function (e) { onsave(e.target.value); }, oninput: oninput || null});
}

// ---------- 上の帯 ----------

function renderStatus() {
  var el = document.getElementById('status'), box = store.outbox().length, at = store.savedAt();
  var parts = [], warn = false;
  if (ui.msg === 'offline') { parts.push('電波なし・保存した内容'); warn = true; }
  else if (ui.msg === 'key') { parts.push('合言葉が違います'); warn = true; }
  else if (at) {
    var d = new Date(at + 9 * 3600e3);
    parts.push(md(d.toISOString().slice(0, 10)) + ' ' + d.toISOString().slice(11, 16) + ' 更新');
  }
  if (box) { parts.push('送信待ち ' + box + '件'); warn = true; }
  el.textContent = parts.join(' / ');
  el.className = 'status' + (warn ? ' warn' : '');
  document.getElementById('reload').classList.toggle('spin', ui.busy);
}

function renderBadge(data) {
  var b = document.getElementById('b-dead'), t = todayYmd();
  var n = data ? (data.deadlines || []).filter(function (d) { var x = skDays(t, skDueDate(d, t)); return skActive(d) && x >= 0 && x <= 3; }).length : 0;
  b.hidden = !n; b.textContent = n;
}

function delButton(kind, id) {
  var key = kind + ':' + id, armed = ui.armed === key;
  return h('button', {class: 'del' + (armed ? ' armed' : ''), type: 'button', onclick: function () {
    if (ui.armed !== key) { ui.armed = key; render(true); setTimeout(function () { if (ui.armed === key) { ui.armed = null; render(); } }, 3000); return; }
    ui.armed = null; change({type: 'del', kind: kind, id: id});
  }}, armed ? 'もう一度で消す' : '消す');
}

function chips(group, value, options, onpick) {
  return h('div', {class: 'chips', role: 'group', 'aria-label': group}, options.map(function (o) {
    return h('button', {class: 'chip', type: 'button', 'aria-pressed': String(value === o[0]), onclick: function () { onpick(o[0]); }}, o[1]);
  }));
}

// AI ボタンと答え。kind は es か iv。
function aiBlock(kind, item, label, spoken) {
  var key = kind + ':' + item.id, busy = !!ui.thinking[key];
  var btn = h('button', {class: 'ai-btn', type: 'button', disabled: busy, onclick: async function () {
    // 書きかけの文字を先に保存する。
    var a = document.activeElement; if (a && a.blur) a.blur();
    ui.thinking[key] = true; ui.aiErr[key] = ''; render(true);
    var r = await store.ai(kind, item.id, spoken ? spoken() : 0);
    ui.thinking[key] = false;
    if (r.error) ui.aiErr[key] = AI_ERRORS[r.error] || AI_ERRORS.ai; else ui.open['fb:' + key] = true;
    render(true);
  }}, busy ? '考えています…（30秒ほど）' : label);
  var out = [btn];
  if (ui.aiErr[key]) out.push(h('p', {class: 'err'}, ui.aiErr[key]));
  if (item.feedback) out.push(fold('fb:' + key, 'AI の答えを見る', [h('div', {class: 'feedback'}, item.feedback)], 'fold fb'));
  return h('div', {class: 'ai'}, out);
}

// ---------- 締切 ----------

function placeTags(d) {
  return skPlaceKind(d.place).map(function (k) {
    return h('span', {class: 'tag place' + (k === 'tokyo' ? ' far' : ' ok')}, {online: 'オンライン', osaka: '大阪', tokyo: '東京'}[k]);
  });
}

// 折りたたみの中身（どんなもの・手順・場所・申込ページ）。何も無ければ null。
function deadlineMore(d) {
  var safeUrl = /^https:\/\//.test(d.url || '') ? d.url : '';
  return d.about || d.growth || d.apply || safeUrl || d.place ? fold('dl:' + d.id, '中身・申し込み方・場所', [
    d.about ? h('div', {class: 'para'}, [h('b', {}, 'どんなもの'), h('p', {}, d.about)]) : null,
    d.growth ? h('div', {class: 'para'}, [h('b', {}, '成長・就活へのつながり'), h('p', {}, d.growth)]) : null,
    d.place ? h('div', {class: 'para'}, [h('b', {}, '開催場所'), h('p', {}, d.place)]) : null,
    d.apply ? h('div', {class: 'para'}, [h('b', {}, '申し込みの手順'), h('p', {}, d.apply)]) : null,
    safeUrl ? h('a', {class: 'apply-link', href: safeUrl, target: '_blank', rel: 'noopener'}, '申込ページを開く ↗') : null
  ], 'fold more') : null;
}

// 気をつけること：募集ページで確かめられていない、会社の締切が別にある。
function deadlineNotes(d) {
  return [skUnchecked(d) ? h('p', {class: 'warn-line'}, '未確認：募集ページを開けていません。応募の前に公式ページで確かめてください') : null,
    d.companyDate && d.companyDate !== d.date ? h('p', {class: 'note'}, '就活サイトの締切 ' + md(d.date) + '／会社の締切 ' + md(d.companyDate)) : null];
}

function deadlineCard(d, today) {
  var due = skDueDate(d, today), n = skDays(today, due), off = !skActive(d), note = skNoteOf(store.data() || {}, d.company);
  var seg = h('div', {class: 'seg', role: 'group', 'aria-label': '状態'}, [['', 'まだ'], ['要る', '要る'], ['応募済', '応募済'], ['見送り', 'いらない']].map(function (s) {
    return h('button', {type: 'button', 'aria-pressed': String(d.status === s[0]), onclick: function () { change({type: 'set', kind: 'deadlines', id: d.id, fields: {status: s[0]}}); }}, s[1]);
  }));
  var more = deadlineMore(d);
  return h('li', {class: 'card' + (d.important ? ' imp' : '') + (off ? ' done' : '')}, [
    h('div', {class: 'date'}, [h('span', {class: 'md'}, md(due)), h('span', {class: 'left' + (n > 7 || off ? ' far' : '')}, off ? '' : leftLabel(n))]),
    h('div', {class: 'co'}, [d.important ? h('span', {class: 'tag'}, '重要') : null, d.status ? h('span', {class: 'tag ok'}, d.status === '見送り' ? 'いらない' : d.status) : null].concat(placeTags(d), [d.company])),
    h('div', {class: 'what'}, d.what),
    d.memo ? h('div', {class: 'memo'}, d.memo) : h('div'),
    h('div', {class: 'full'}, deadlineNotes(d)),
    more ? h('div', {class: 'full'}, more) : null,
    note ? h('div', {class: 'full'}, h('button', {class: 'chip', type: 'button', onclick: function () { openNote(note.id); }}, '企業ノートを見る')) : null,
    h('div', {class: 'actions'}, [seg, delButton('deadlines', d.id)])
  ]);
}

function addDeadlineForm() {
  var err = h('p', {class: 'err', hidden: true});
  var form = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target;
    if (!f.elements.date.value || !f.elements.company.value.trim()) { err.textContent = '日付と会社は必ず入れてください'; err.hidden = false; return; }
    var ok = change({type: 'add', kind: 'deadlines', item: {id: store.newId('a'), date: f.elements.date.value, company: f.elements.company.value,
      what: f.elements.what.value, memo: f.elements.memo.value, important: f.elements.important.checked}});
    if (ok) f.reset();
  }}, [
    h('label', {}, ['締切日', h('input', {type: 'date', name: 'date', id: 'add-date', required: true})]),
    h('label', {}, ['会社', h('input', {type: 'text', name: 'company', id: 'add-company', required: true, placeholder: '例：マッキンゼー'})]),
    h('label', {}, ['内容', h('input', {type: 'text', name: 'what', id: 'add-what', placeholder: '例：サマージョブ ES'})]),
    h('label', {}, ['メモ', h('input', {type: 'text', name: 'memo', id: 'add-memo', placeholder: '例：Webテストは玉手箱'})]),
    h('label', {class: 'inline'}, [h('input', {type: 'checkbox', name: 'important', id: 'add-imp'}), '重要']),
    err,
    h('button', {class: 'primary', type: 'submit'}, '締切を足す')
  ]);
  return fold('add-deadline', '＋ 締切を足す', [form], 'add');
}

// 仕分け。未仕分けを締切の近い順に1件ずつ出し、「要る」「いらない」を押すと次へ進む。
// 「あとで」は列の最後に回すだけ（保存しない）。「ひとつ戻す」は直前の1件。
function triageBox(list, today) {
  var g = ui.triage, all = skUnsorted(list, today);
  var rank = function (d) { return g.later.indexOf(d.id); };
  var queue = all.filter(function (d) { return rank(d) < 0; }).concat(all.filter(function (d) { return rank(d) >= 0; }).sort(function (a, b) { return rank(a) - rank(b); }));
  if (!queue.length && !g.last) return null;
  var after = function () { render(true); var el = document.getElementById('triage'); if (el) el.focus({preventScroll: true}); };
  var pick = function (d, status) { g.last = {id: d.id}; change({type: 'set', kind: 'deadlines', id: d.id, fields: {status: status}}); after(); };
  var kids = [h('div', {class: 'row2'}, [h('h2', {}, '仕分け'), h('span', {class: 'count', 'aria-live': 'polite'}, queue.length ? '残り' + queue.length + '件' : 'ぜんぶ終わりました')])];
  if (queue.length) {
    var d = queue[0], due = skDueDate(d, today), n = skDays(today, due);
    kids.push(
      h('div', {class: 'triage-facts'}, [h('span', {class: 'days' + (n > 7 ? ' far' : '')}, md(due) + '　' + leftLabel(n)), d.important ? h('span', {class: 'tag'}, '重要') : null].concat(placeTags(d))),
      h('div', {class: 'co'}, d.company), h('div', {class: 'what'}, d.what),
      h('p', {class: 'verdict' + ({'要りそう': ' yes', '要らなそう': ' no'}[d.verdict] || '')}, d.verdict ? [h('b', {}, 'AIの見立て：' + d.verdict), d.reason ? '　' + d.reason : ''] : 'AIの見立てはまだありません'));
    deadlineNotes(d).concat([deadlineMore(d)]).forEach(function (x) { if (x) kids.push(x); });
    kids.push(h('div', {class: 'triage-btns'}, [
      h('button', {type: 'button', class: 'pick-no', onclick: function () { pick(d, '見送り'); }}, 'いらない'),
      h('button', {type: 'button', class: 'primary', onclick: function () { pick(d, '要る'); }}, '要る')]));
  }
  kids.push(h('div', {class: 'chips'}, [
    g.last ? h('button', {type: 'button', class: 'chip', onclick: function () {
      var l = g.last; g.last = null; g.later = g.later.filter(function (x) { return x !== l.id; });
      change({type: 'set', kind: 'deadlines', id: l.id, fields: {status: ''}}); after();
    }}, 'ひとつ戻す') : null,
    queue.length > 1 ? h('button', {type: 'button', class: 'chip', onclick: function () { g.later = g.later.filter(function (x) { return x !== queue[0].id; }).concat([queue[0].id]); after(); }}, 'あとで') : null]));
  return h('section', {class: 'triage', id: 'triage', tabindex: '-1', 'aria-label': '締切の仕分け'}, kids);
}

function renderDead(data, root) {
  var t = todayYmd();
  var open = [], done = [], past = [], mine = skByInd(data, 'deadlines', ui.ind);
  root.appendChild(indChips());
  var box = triageBox(mine, t);
  if (box) root.appendChild(box);
  mine.slice().sort(function (a, b) { var x = skDueDate(a, t), y = skDueDate(b, t); return x < y ? -1 : x > y ? 1 : 0; }).forEach(function (d) {
    if (!skActive(d)) done.push(d); else if (skDays(t, skDueDate(d, t)) < 0) past.push(d); else open.push(d);
  });
  var want = open.filter(function (d) { return d.status === '要る'; });
  var soon = open.filter(function (d) { return skDays(t, skDueDate(d, t)) <= 7; });
  if (soon.length) {
    root.appendChild(h('section', {class: 'next', 'aria-label': '1週間以内の締切'}, [h('h2', {style: 'margin:0'}, '1週間以内')].concat(soon.map(function (d) {
      var n = skDays(t, skDueDate(d, t));
      return h('div', {class: 'row'}, [h('span', {class: 'days' + (n > 3 ? ' far' : '')}, leftLabel(n)), h('span', {}, [h('b', {}, d.company), ' ' + d.what])]);
    }))));
  }
  var lists = {open: open, want: want, done: done, past: past};
  root.appendChild(chips('表示', ui.filter, [['open', 'これから ' + open.length], ['want', '要る ' + want.length], ['done', '応募済・いらない ' + done.length], ['past', '過ぎた ' + past.length]],
    function (k) { ui.filter = k; render(true); }));
  var shown = lists[ui.filter];
  if (ui.filter === 'past' || ui.filter === 'done') shown = shown.slice().reverse();
  root.appendChild(shown.length ? h('ul', {class: 'list'}, shown.map(function (d) { return deadlineCard(d, t); }))
    : ui.ind ? indEmpty(ui.filter === 'open' ? 'これからの締切' : '締切') : h('p', {class: 'note'}, ui.filter === 'open' ? 'これからの締切はありません。下から足せます。' : 'ありません。'));
  root.appendChild(addDeadlineForm());
}

// ---------- やること ----------

function renderTodo(data, root) {
  var t = todayYmd();
  var items = data.todos.slice().sort(function (a, b) {
    if (a.done !== b.done) return a.done ? 1 : -1;
    return (a.due || '9999') < (b.due || '9999') ? -1 : (a.due || '9999') > (b.due || '9999') ? 1 : 0;
  });
  root.appendChild(items.length ? h('ul', {class: 'list'}, items.map(function (x) {
    var n = x.due ? skDays(t, x.due) : null;
    return h('li', {class: 'todo' + (x.done ? ' done' : '')}, [
      h('input', {type: 'checkbox', id: 'todo-' + x.id, checked: x.done, 'aria-label': x.text,
        onchange: function (e) { change({type: 'set', kind: 'todos', id: x.id, fields: {done: e.target.checked}}); }}),
      h('label', {class: 't', for: 'todo-' + x.id}, [x.text, x.due && !x.done ? h('span', {class: 'due'}, md(x.due) + 'まで（' + leftLabel(n) + '）') : null]),
      delButton('todos', x.id)
    ]);
  })) : h('p', {class: 'note'}, 'やることはありません。'));

  var form = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target;
    if (!f.elements.text.value.trim()) return;
    if (change({type: 'add', kind: 'todos', item: {id: store.newId('b'), text: f.elements.text.value, due: f.elements.due.value}})) f.reset();
  }}, [
    h('label', {}, ['やること', h('input', {type: 'text', name: 'text', id: 'todo-text', required: true})]),
    h('label', {}, ['期限（なくてもよい）', h('input', {type: 'date', name: 'due', id: 'todo-due'})]),
    h('button', {class: 'primary', type: 'submit'}, 'やることを足す')
  ]);
  root.appendChild(fold('add-todo', '＋ やることを足す', [form], 'add'));
}

// ---------- 自己分析 ----------

function renderSelf(data, root) {
  var list = data.self || [], done = list.filter(function (s) { return s.a; }).length;
  root.appendChild(h('div', {class: 'progress'}, [h('b', {}, done + ' / ' + list.length), ' 問に答えました',
    h('div', {class: 'bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': list.length, 'aria-valuenow': done},
      h('span', {style: 'width:' + (list.length ? Math.round(done / list.length * 100) : 0) + '%'}))]));
  root.appendChild(h('p', {class: 'note'}, '書いたら枠の外を押すと保存されます。箇条書きでかまいません。ここに書いたことは ES の添削や面接の練習で AI が参考にします。'));
  var groups = [];
  list.forEach(function (s) { if (groups.indexOf(s.group) < 0) groups.push(s.group); });
  groups.forEach(function (g) {
    var qs = list.filter(function (s) { return s.group === g; });
    var n = qs.filter(function (s) { return s.a; }).length;
    root.appendChild(fold('self:' + g, g + '（' + n + '/' + qs.length + '）', qs.map(function (s) {
      return h('div', {class: 'qa'}, [h('label', {for: 'self-' + s.id}, s.q),
        area('self-' + s.id, s.a, 3, function (v) { change({type: 'set', kind: 'self', id: s.id, fields: {a: v}}); })]);
    }), 'fold group'));
  });
}

// ---------- ES ----------

function esCard(es) {
  var count = h('span', {class: 'count' + (es.limit && es.text.length > es.limit ? ' over' : '')}, es.text.length + (es.limit ? ' / ' + es.limit : '') + '字');
  var set = function (fields) { change({type: 'set', kind: 'es', id: es.id, fields: fields}); };
  var body = [
    h('div', {class: 'grid2'}, [
      h('label', {}, ['会社', h('input', {type: 'text', id: 'es-co-' + es.id, value: es.company, onchange: function (e) { set({company: e.target.value}); }})]),
      h('label', {}, ['字数', h('input', {type: 'number', id: 'es-lim-' + es.id, inputmode: 'numeric', min: 0, value: es.limit, onchange: function (e) { set({limit: e.target.value}); }})])
    ]),
    h('label', {}, ['設問', h('input', {type: 'text', id: 'es-q-' + es.id, value: es.question, onchange: function (e) { set({question: e.target.value}); }})]),
    h('label', {for: 'es-t-' + es.id}, ['本文 ', count]),
    area('es-t-' + es.id, es.text, 8, function (v) { set({text: v}); }, 'ここに下書きを書く', function (e) {
      var n = e.target.value.length; count.textContent = n + (es.limit ? ' / ' + es.limit : '') + '字';
      count.className = 'count' + (es.limit && n > es.limit ? ' over' : '');
    }),
    h('div', {class: 'actions'}, [
      h('div', {class: 'seg', role: 'group', 'aria-label': '状態'}, SK_ES_STATUSES.map(function (s) {
        return h('button', {type: 'button', 'aria-pressed': String(es.status === s), onclick: function () { set({status: s}); }}, s);
      })),
      delButton('es', es.id)
    ]),
    aiBlock('es', es, 'AI に添削してもらう')
  ];
  var title = [es.status === '提出済' ? h('span', {class: 'tag ok'}, '提出済') : null, (es.company || '会社未記入') + '：' + (es.question || '設問未記入')];
  return h('li', {class: 'escard'}, fold('es:' + es.id, title, [h('div', {class: 'f'}, body)], 'fold es'));
}

function renderEs(data, root) {
  root.appendChild(h('p', {class: 'note'}, 'ES の下書きをためる場所です。同じ設問（ガクチカ・自己PR・志望動機）は使い回せるので、まず「練習」の会社名で書いてみるのもおすすめです。'));
  root.appendChild(indChips());
  var list = skByInd(data, 'es', ui.ind).slice().reverse();
  root.appendChild(list.length ? h('ul', {class: 'list'}, list.map(esCard)) : ui.ind ? indEmpty('ES') : h('p', {class: 'note'}, 'まだありません。下から足せます。'));
  var form = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target, id = store.newId('e');
    if (!f.elements.company.value.trim() && !f.elements.question.value.trim()) return;
    if (change({type: 'add', kind: 'es', item: {id: id, company: f.elements.company.value, question: f.elements.question.value, limit: f.elements.limit.value, text: ''}})) {
      f.reset(); ui.open['es:' + id] = true; ui.open['add-es'] = false; render(true);
    }
  }}, [
    h('label', {}, ['会社', h('input', {type: 'text', name: 'company', id: 'es-new-co', placeholder: '例：練習／P&G'})]),
    h('label', {}, ['設問', h('input', {type: 'text', name: 'question', id: 'es-new-q', placeholder: '例：学生時代に力を入れたこと'})]),
    h('label', {}, ['字数（なくてもよい）', h('input', {type: 'number', name: 'limit', id: 'es-new-lim', inputmode: 'numeric', min: 0, placeholder: '400'})]),
    h('button', {class: 'primary', type: 'submit'}, 'ES を足す')
  ]);
  root.appendChild(fold('add-es', '＋ ES を足す', [form], 'add'));
}

// ---------- 面接 ----------

function renderIv(data, root) {
  root.appendChild(chips('面接', ui.ivTab, [['chase', '追いかける面接官'], ['practice', '書いて練習 ' + (data.iv || []).length], ['voice', '声で模擬面接'], ['logs', '本番の記録 ' + (data.logs || []).length]],
    function (k) {
      if (k === ui.ivTab) return;
      // 声の文は、面接官への答えと「声で模擬面接」で混ぜない。
      var v = ui.voice;
      if (v.on) voiceStop();
      if (ui.ivTab === 'chase') { ui.chaseDraft = (ui.chaseDraft || '') + v.text; v.text = ui.voiceKept || ''; ui.voiceKept = ''; }
      else if (k === 'chase') { ui.voiceKept = v.text; v.text = ''; }
      ui.ivTab = k; render(true);
    }));
  if (ui.ivTab === 'chase') { renderChase(data, root); return; }
  if (ui.ivTab === 'voice') { renderVoice(data, root); return; }
  if (ui.ivTab === 'practice') {
    root.appendChild(h('p', {class: 'note'}, 'よく聞かれる質問に、話すつもりで答えを書きます。「面接官に聞く」で AI が面接官として感想と深掘りの質問を返します。'));
    root.appendChild(h('ul', {class: 'list'}, (data.iv || []).map(function (q) {
      var title = [q.a ? h('span', {class: 'tag ok'}, '答えた') : null, q.q];
      return h('li', {class: 'escard'}, fold('iv:' + q.id, title, [h('div', {class: 'f'}, [
        area('iv-' + q.id, q.a, 6, function (v) { change({type: 'set', kind: 'iv', id: q.id, fields: {a: v}}); }, '話すつもりで書く（1分＝300字ほど）'),
        h('div', {class: 'actions'}, [aiBlock('iv', q, '面接官に聞く'), delButton('iv', q.id)])
      ])], 'fold es'));
    })));
    var form = h('form', {class: 'f', onsubmit: function (e) {
      e.preventDefault();
      var f = e.target;
      if (change({type: 'add', kind: 'iv', item: {id: store.newId('q'), q: f.elements.q.value}})) f.reset();
    }}, [h('label', {}, ['質問', h('input', {type: 'text', name: 'q', id: 'iv-new', required: true, placeholder: '例：なぜ外資なのですか'})]),
         h('button', {class: 'primary', type: 'submit'}, '質問を足す')]);
    root.appendChild(fold('add-iv', '＋ 自分で質問を足す', [form], 'add'));
    return;
  }
  root.appendChild(h('p', {class: 'note'}, '本番の面接やインターンの選考のあとに、聞かれたことと反省を残します。次の面接の前に見返すと、同じ失敗をしにくくなります。'));
  root.appendChild(indChips());
  var logs = skByInd(data, 'logs', ui.ind).slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  root.appendChild(logs.length ? h('ul', {class: 'list'}, logs.map(function (l) {
    return h('li', {class: 'escard'}, fold('log:' + l.id, [l.date ? h('span', {class: 'mono'}, md(l.date) + ' ') : null, l.company || '会社未記入'], [
      h('div', {class: 'para'}, [h('b', {}, '聞かれたこと'), h('p', {}, l.asked || '—')]),
      h('div', {class: 'para'}, [h('b', {}, '答えたこと'), h('p', {}, l.answer || '—')]),
      h('div', {class: 'para'}, [h('b', {}, '反省・次に直すこと'), h('p', {}, l.reflect || '—')]),
      h('div', {class: 'actions'}, [delButton('logs', l.id)])
    ], 'fold es'));
  })) : indEmpty('面接の記録'));
  var form2 = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target;
    if (change({type: 'add', kind: 'logs', item: {id: store.newId('l'), date: f.elements.date.value, company: f.elements.company.value,
      asked: f.elements.asked.value, answer: f.elements.answer.value, reflect: f.elements.reflect.value}})) f.reset();
  }}, [
    h('div', {class: 'grid2'}, [h('label', {}, ['日付', h('input', {type: 'date', name: 'date', id: 'log-date', value: todayYmd()})]),
      h('label', {}, ['会社', h('input', {type: 'text', name: 'company', id: 'log-co'})])]),
    h('label', {}, ['聞かれたこと', h('textarea', {name: 'asked', id: 'log-asked', rows: 3})]),
    h('label', {}, ['答えたこと', h('textarea', {name: 'answer', id: 'log-answer', rows: 3})]),
    h('label', {}, ['反省・次に直すこと', h('textarea', {name: 'reflect', id: 'log-reflect', rows: 3})]),
    h('button', {class: 'primary', type: 'submit'}, '記録を足す')
  ]);
  root.appendChild(fold('add-log', '＋ 面接の記録を足す', [form2], 'add'));
}


// ---------- 声で模擬面接 ----------
// 端末の音声入力（Web Speech API）で文字にし、面接練習の答えとして保存して AI に評価してもらう。

var Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
var VOICE_LIMIT = 60;

// v は話した文の入れ物。書かなければ「声で模擬面接」と「追いかける面接官」のもの。v.limit で止まる秒数を変えられる。
function voiceStop(v) {
  v = v || ui.voice;
  v.on = false;
  if (v.timer) { clearInterval(v.timer); v.timer = null; }
  if (v.rec) { try { v.rec.stop(); } catch (e) {} }
}

function voiceStart(q, v) {
  v = v || ui.voice;
  var limit = v.limit || VOICE_LIMIT;
  v.text = ''; v.secs = 0; v.on = true; v.interim = '';
  var rec = new Speech();
  rec.lang = /^[A-Za-z]/.test(q.q) ? 'en-US' : 'ja-JP';
  rec.continuous = true; rec.interimResults = true;
  rec.onresult = function (e) {
    var interim = '';
    for (var i = e.resultIndex; i < e.results.length; i++) {
      if (e.results[i].isFinal) v.text += e.results[i][0].transcript + (rec.lang === 'ja-JP' ? '' : ' ');
      else interim += e.results[i][0].transcript;
    }
    v.interim = interim;
    var el = document.getElementById('voice-live');
    if (el) el.textContent = v.text + interim;
  };
  // 黙ると止まる端末があるので、時間内ならつなぎ直す。
  rec.onend = function () { if (v.on) { try { rec.start(); } catch (e) {} } else render(); };     // 止めた後に届いた最後の言葉も出す
  rec.onerror = function (e) {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { v.err = 'マイクが使えません。ブラウザの設定でマイクを許可してください'; voiceStop(v); render(true); }
  };
  v.rec = rec;
  try { rec.start(); } catch (e) { v.err = '音声入力を始められませんでした'; v.on = false; render(true); return; }
  v.timer = setInterval(function () {
    v.secs++;
    var t = document.getElementById('voice-time');
    if (t) t.textContent = v.secs + ' / ' + limit + '秒';
    var bar = document.getElementById('voice-bar');
    if (bar) bar.style.width = Math.min(100, v.secs / limit * 100) + '%';
    if (v.secs >= limit) { voiceStop(v); render(true); }
  }, 1000);
  render(true);
}

function renderVoice(data, root) {
  var v = ui.voice, list = data.iv || [];
  if (!list.length) { root.appendChild(h('p', {class: 'note'}, '質問がありません。「書いて練習」から足してください。')); return; }
  if (!v.qid || skFind(list, v.qid) < 0) v.qid = list[0].id;
  var q = list[skFind(list, v.qid)];
  root.appendChild(h('p', {class: 'note'}, '質問を選んで「話しはじめる」を押し、1分で答えます。話した言葉が文字になり、面接官役の AI が評価します。英語の質問は英語で聞き取ります。'));
  var sel = h('select', {id: 'voice-q', 'aria-label': '質問', disabled: v.on, onchange: function (e) { v.qid = e.target.value; v.text = ''; render(true); }},
    list.map(function (x) { var o = h('option', {value: x.id}, x.q); if (x.id === v.qid) o.selected = true; return o; }));
  root.appendChild(h('div', {class: 'voice-pick'}, [sel, h('button', {class: 'chip', type: 'button', disabled: v.on, onclick: function () {
    v.qid = list[Math.floor(Math.random() * list.length)].id; v.text = ''; render(true);
  }}, 'おまかせ')]));
  root.appendChild(h('section', {class: 'voice-card'}, [h('span', {class: 'voice-label'}, '面接官'), h('p', {class: 'voice-q'}, q.q)]));

  if (!Speech) {
    root.appendChild(h('p', {class: 'err'}, 'この端末のブラウザは音声入力に対応していません。キーボードのマイクボタンで話して入力してください。'));
  } else if (v.on) {
    root.appendChild(h('div', {class: 'progress'}, [h('b', {id: 'voice-time'}, v.secs + ' / ' + VOICE_LIMIT + '秒'),
      h('div', {class: 'bar'}, h('span', {id: 'voice-bar', style: 'width:' + (v.secs / VOICE_LIMIT * 100) + '%'})),
      h('p', {class: 'voice-live', id: 'voice-live', 'aria-live': 'polite'}, v.text + (v.interim || '') || '（聞き取っています…）')]));
    root.appendChild(h('button', {class: 'primary rec on', type: 'button', onclick: function () { voiceStop(); render(true); }}, '■ 話し終わった'));
    return;
  } else {
    root.appendChild(h('button', {class: 'primary rec', type: 'button', onclick: function () { v.err = ''; voiceStart(q); }}, '● 話しはじめる'));
  }
  if (v.err) root.appendChild(h('p', {class: 'err'}, v.err));
  if (v.text) {
    var box = area('voice-text', v.text, 6, function (val) { v.text = val; });
    root.appendChild(h('div', {class: 'f'}, [h('label', {for: 'voice-text'}, '聞き取った答え（直してから送れます。' + v.secs + '秒話しました）'), box,
      h('button', {class: 'ai-btn', type: 'button', disabled: !!ui.thinking['iv:' + q.id], onclick: async function () {
        var a = document.activeElement; if (a && a.blur) a.blur();
        change({type: 'set', kind: 'iv', id: q.id, fields: {a: v.text}});
        ui.thinking['iv:' + q.id] = true; ui.aiErr['iv:' + q.id] = ''; render(true);
        var r = await store.ai('iv', q.id, v.secs || 1);
        ui.thinking['iv:' + q.id] = false;
        if (r.error) ui.aiErr['iv:' + q.id] = AI_ERRORS[r.error] || AI_ERRORS.ai; else { ui.open['fb:iv:' + q.id] = true; v.text = ''; }
        render(true);
      }}, ui.thinking['iv:' + q.id] ? '面接官が考えています…' : '面接官に評価してもらう（前の答えは上書き）')]));
  }
  if (ui.aiErr['iv:' + q.id]) root.appendChild(h('p', {class: 'err'}, ui.aiErr['iv:' + q.id]));
  if (q.feedback) root.appendChild(fold('fb:iv:' + q.id, '面接官の評価を見る', [h('div', {class: 'feedback'}, q.feedback)], 'fold fb'));
}

// ---------- 追いかける面接官 ----------
// AI が面接官になり、答えのあいまいな所を続けて突く。決まった回数で終わり、評価と弱点が残る。

var CHASE_THEMES = ['志望動機', 'ガクチカ（学生時代に力を入れたこと）', '自己PR', '挫折・失敗の経験', 'チームでの役割', '将来やりたいこと'];

async function chaseNext(c, end) {
  ui.chaseBusy = true; ui.chaseErr = ''; c.ending = end; store.chaseSave(c); render(true);      // 評価の途中で切れたら、評価からやり直す
  var r = await store.chase(c, end), now = store.chaseSaved();
  ui.chaseBusy = false;
  if (!now || now.id !== c.id) { render(true); return; }      // 待っている間にやめた
  if (r.error) ui.chaseErr = AI_ERRORS[r.error] || AI_ERRORS.ai;
  else if (end) { store.chaseSave(null); ui.open['chase:' + r.item.id] = true; ui.chaseDone = true; }
  else { c.messages = c.messages.concat([{role: 'assistant', content: r.reply}]); store.chaseSave(c); }
  render(ui.tab === 'iv' && ui.ivTab === 'chase');      // ほかのページで書いている文を消さない
}

function chaseBegin(theme, company, esId) {
  ui.chaseDone = false; ui.chaseDraft = '';
  chaseNext({id: store.newId('k'), theme: theme, company: company, esId: esId, messages: [{role: 'user', content: SK_CHASE_START}]}, false);
}

function renderChase(data, root) {
  var c = store.chaseSaved();
  if (c) { renderChaseTalk(c, root); return; }
  root.appendChild(h('p', {class: 'note'}, '面接官が、答えのあいまいな所を' + SK_CHASE_TURNS + '回続けて深掘りします。最後に評価と弱点が残り、次の回はその弱点も確かめに来ます。'));
  if (ui.chaseDone) root.appendChild(h('p', {class: 'note'}, h('b', {}, '終わりました。評価は下にあります。')));
  var es = (data.es || []).filter(function (e) { return e.text; }), names = {};
  (data.notes || []).concat(data.deadlines || []).forEach(function (x) { if (x.company) names[x.company] = 1; });
  root.appendChild(h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target.elements, v = f.theme.value, own = f.own.value.trim(), co = f.company.value.trim();
    var pick = v.slice(0, 3) === 'es:' ? es[skFind(es, v.slice(3))] : null;
    chaseBegin(own || (pick ? 'ES「' + (pick.question || '設問なし') + '」' : v), co || (pick ? pick.company : ''), pick && !own ? pick.id : '');
  }}, [
    h('label', {}, ['テーマ', h('select', {name: 'theme', id: 'chase-theme'}, CHASE_THEMES.map(function (t) { return h('option', {value: t}, t); })
      .concat(es.map(function (e) { return h('option', {value: 'es:' + e.id}, 'ES：' + (e.company || '会社未記入') + ' ' + (e.question || '')); })))]),
    h('label', {}, ['自分で決めたテーマ（あれば、こちらを使う）', h('input', {type: 'text', name: 'own', id: 'chase-own', maxlength: 200, placeholder: '例：なぜ外資なのか'})]),
    h('label', {}, ['会社（なくてもよい）', h('input', {type: 'text', name: 'company', id: 'chase-co', list: 'chase-cos', maxlength: 60}),
      h('datalist', {id: 'chase-cos'}, Object.keys(names).sort().map(function (n) { return h('option', {value: n}); }))]),
    h('button', {class: 'primary', type: 'submit'}, '面接を始める')
  ]));
  var past = (data.chases || []).slice().reverse();
  if (past.length) root.appendChild(h('h2', {}, 'これまでの面接'));
  root.appendChild(h('ul', {class: 'list'}, past.map(function (p) {
    return h('li', {class: 'escard'}, fold('chase:' + p.id, [h('span', {class: 'mono'}, md(p.date) + ' '), (p.company ? p.company + '・' : '') + p.theme], [
      h('div', {class: 'feedback'}, p.result),
      fold('chaselog:' + p.id, 'やりとりを見る', [h('div', {class: 'feedback'}, p.log)], 'fold fb'),
      h('div', {class: 'actions'}, [delButton('chases', p.id)])
    ], 'fold es'));
  })));
}

function renderChaseTalk(c, root) {
  var v = ui.voice, busy = !!ui.chaseBusy, msgs = c.messages, answered = (msgs.length - (msgs.length % 2 ? 1 : 2)) / 2;
  var waiting = msgs[msgs.length - 1].role === 'assistant';
  if (!v.on && v.text) { ui.chaseDraft = (ui.chaseDraft || '') + v.text; v.text = ''; }
  root.appendChild(h('p', {class: 'note'}, (c.company ? c.company + '・' : '') + c.theme + '（答えた数 ' + answered + ' / ' + SK_CHASE_TURNS + '）'));
  root.appendChild(h('div', {class: 'chat-log', 'aria-live': 'polite'}, msgs.slice(1).map(function (m) { return h('div', {class: 'msg ' + m.role}, m.content); })
    .concat(busy ? [h('div', {class: 'msg assistant thinking'}, c.ending ? '評価を書いています…（30秒ほど）' : '面接官が考えています…')] : [])));
  if (ui.chaseErr) root.appendChild(h('p', {class: 'err'}, ui.chaseErr));
  if (v.err) root.appendChild(h('p', {class: 'err'}, v.err));
  var end = function () {      // 評価は、最後の自分の答えまでを見る
    if (v.on) voiceStop();
    c.messages = waiting ? msgs.slice(0, -1) : msgs;
    chaseNext(c, true);
  };
  if (!busy && waiting && v.on) {
    root.appendChild(h('p', {class: 'voice-live', id: 'voice-live', 'aria-live': 'polite'}, v.text + (v.interim || '') || '（聞き取っています…）'));
    root.appendChild(h('button', {class: 'primary rec on', type: 'button', onclick: function () { voiceStop(); render(true); }}, '■ 話し終わった'));
    return;
  }
  if (!busy && waiting) {
    var box = h('textarea', {id: 'chase-a', rows: 5, 'aria-label': '答え', maxlength: 4000, placeholder: '話すつもりで答える', value: ui.chaseDraft || '',
      oninput: function (e) { ui.chaseDraft = e.target.value; }});
    root.appendChild(h('form', {class: 'f', onsubmit: function (e) {
      e.preventDefault();
      var t = box.value.trim();
      if (!t || ui.chaseBusy) return;
      box.blur(); ui.chaseDraft = '';
      c.messages = msgs.concat([{role: 'user', content: t}]);
      chaseNext(c, answered + 1 >= SK_CHASE_TURNS);
    }}, [box, h('button', {class: 'primary', type: 'submit'}, answered + 1 >= SK_CHASE_TURNS ? '答えて、評価をもらう' : '答える')]));
    if (Speech) root.appendChild(h('button', {class: 'chip', type: 'button', onclick: function () { v.err = ''; voiceStart({q: '面接'}); }}, '● 声で答える'));
  } else if (!busy) {
    root.appendChild(h('button', {class: 'primary', type: 'button', onclick: function () { if (answered >= SK_CHASE_TURNS || c.ending) end(); else chaseNext(c, false); }}, 'もう一度たのむ'));
  }
  if (!busy) root.appendChild(h('div', {class: 'actions'}, [
    answered && answered < SK_CHASE_TURNS ? h('button', {class: 'chip', type: 'button', onclick: end}, 'ここで終えて評価をもらう') : null,
    h('button', {class: 'del' + (ui.armed === 'chase' ? ' armed' : ''), type: 'button', onclick: function () {
      if (ui.armed !== 'chase') { ui.armed = 'chase'; render(true); return; }
      ui.armed = null; ui.chaseErr = ''; ui.chaseDraft = ''; store.chaseSave(null); render(true);
    }}, ui.armed === 'chase' ? 'もう一度で、残さずやめる' : 'やめる')]));
}

// ---------- 練習（Webテスト・ケース・言い切る） ----------

function renderPrac(data, root) {
  root.appendChild(chips('練習', ui.pracTab, [['web', 'Webテスト'], ['case', 'ケース・フェルミ'], ['iki', '言い切る']], function (k) { ikiPause(); ui.pracTab = k; render(true); }));
  if (ui.pracTab === 'web') renderWeb(data, root); else if (ui.pracTab === 'case') renderCases(data, root); else renderIki(data, root);
}

// ---------- 言い切る練習 ----------
// お題 → 考える → 30秒で話す → 採点 → 同じお題を言い直す → 採点を並べる。
// ui.iki は {id, q, turn: 1か2, phase: 'think' | 'talk' | 'busy' | 'result', v: 話した文, item: 採点された1行}。

var IKI_LIMIT = 30, IKI_THINK_STORE = 'shukatsu-v1:ikiThink';
function ikiThink() { var n = 0; try { n = Number(localStorage.getItem(IKI_THINK_STORE)); } catch (e) {} return [20, 10, 5].indexOf(n) >= 0 ? n : 10; }
function ikiVoice() { return {text: '', interim: '', rec: null, on: false, secs: 0, limit: IKI_LIMIT}; }

// ほかの画面へ移る時。数えるのもマイクも止め、戻ったら話す所から続ける。
function ikiPause() {
  var s = ui.iki;
  if (!s) return;
  if (s.v.on) voiceStop(s.v);
  if (s.phase === 'think') { clearInterval(s.timer); s.phase = 'talk'; }
}

function ikiBegin(q) {
  var s = ui.iki = {id: store.newId('i'), q: q, turn: 1, phase: 'think', v: ikiVoice(), item: null, until: Date.now() + ikiThink() * 1000};
  s.timer = setInterval(function () {
    var left = Math.max(0, Math.ceil((s.until - Date.now()) / 1000)), el = document.getElementById('iki-left');
    if (el) el.textContent = 'あと ' + left + ' 秒';
    if (!left) ikiTalk(s, true);
  }, 250);
  render(true); window.scrollTo(0, 0);
}

// 話しはじめる。auto は時間切れで自動に始める時（端末によっては、押さないとマイクが使えない）。
function ikiTalk(s, auto) {
  clearInterval(s.timer);
  s.phase = 'talk'; s.err = ''; s.v = ikiVoice();
  if (!Speech) { render(true); return; }
  voiceStart({q: 'お題'}, s.v);
  if (auto && s.v.err) s.v.err = '自動で始められませんでした。「● 話す」を押してください';
}

async function ikiScore(s) {
  s.phase = 'busy'; s.err = ''; render(true);
  var r = await store.iikiri({id: s.id, turn: s.turn, q: s.q, text: s.v.text, secs: s.v.secs});
  if (r.error) { s.phase = 'talk'; s.err = AI_ERRORS[r.error] || AI_ERRORS.ai; }
  else { s.phase = 'result'; s.item = r.item; }
  render(ui.tab === 'prac' && ui.pracTab === 'iki' && !ui.settings);      // ほかのページで書いている文を消さない
}

function ikiMark(m) { return h('b', {class: 'mark ' + ({'○': 'good', '△': 'mid', '×': 'bad'}[m] || '')}, m); }

// 採点の表。2回目がある時は1回目の印と並べる。
function ikiResult(item) {
  var two = !!item.m2, lines = (two ? item.f2 : item.f1).split('\n').map(function (l) { var i = l.indexOf('：'); return [l.slice(0, i), l.slice(i + 1)]; });
  return h('section', {class: 'progress'}, lines.slice(0, 3).map(function (l, i) {
    return h('div', {class: 'iki-row'}, [h('span', {class: 'iki-marks'}, two ? [ikiMark(item.m1.charAt(i)), h('span', {class: 'note'}, '→'), ikiMark(item.m2.charAt(i))] : [ikiMark(item.m1.charAt(i))]),
      h('div', {}, [h('b', {}, l[0]), h('p', {class: 'note'}, l[1])])]);
  }).concat(lines.slice(3).map(function (l) { return h('div', {class: 'para'}, [h('b', {}, l[0] === '例' ? '言い方の例' : '直すのは1つ'), h('p', {}, l[1])]); }))
    .concat([fold('iki-said', '自分の答えを見る', [h('div', {class: 'feedback'}, (two ? '1回目：' + item.a1 + '\n\n2回目：' + item.a2 : item.a1))], 'fold more')]));
}

function renderIki(data, root) {
  var recs = data.iikiri, today = todayYmd(), last = recs[recs.length - 1], s = ui.iki;
  // 1回目の採点のあとで閉じた時は、言い直しから続ける。
  if (!s && last && last.date === today && last.m1 && !last.m2)
    s = ui.iki = {id: last.id, q: {id: last.qid, scene: last.scene, type: last.type, q: last.q}, turn: 1, phase: 'result', v: ikiVoice(), item: last};
  var done = recs.filter(function (r) { return r.date === today; }).length;

  if (!s) {
    var st = skIkiStats(recs), think = ikiThink();
    root.appendChild(h('p', {class: 'note'}, 'お題を見て、結論から' + IKI_LIMIT + '秒で答えます。採点を見て、同じお題をもう一度言い直すまでが1問です。'));
    if (st.total) root.appendChild(h('section', {class: 'stat'}, [h('div', {class: 'row2'}, [h('b', {}, '結論を最初に言えた'), h('span', {}, '直近' + st.total + '問中 ' + st.first + '問')]),
      st.weak ? h('div', {class: 'row2'}, [h('b', {}, '苦手な種類'), h('span', {}, st.weak)]) : null]));
    root.appendChild(h('div', {class: 'row2'}, [h('span', {class: 'note'}, '考える時間'), chips('考える時間', think, [[20, '20秒'], [10, '10秒'], [5, '5秒']], function (n) {
      try { localStorage.setItem(IKI_THINK_STORE, String(n)); } catch (e) {} render(true); })]));
    if (done >= SK_IKI_DAY) root.appendChild(h('p', {}, h('b', {}, '今日はここまで。' + done + '問できました。')));
    root.appendChild(h('button', {class: done >= SK_IKI_DAY ? 'chip' : 'primary rec', type: 'button', onclick: function () { ikiBegin(skIkiNext(IIKIRI, recs, today)); }},
      done >= SK_IKI_DAY ? 'もう1問' : done ? '次のお題（' + (done + 1) + ' / ' + SK_IKI_DAY + '）' : '始める（今日は' + SK_IKI_DAY + '問）'));
    return;
  }

  var v = s.v, retry = s.turn === 2, n = done + (s.item ? 0 : 1);
  root.appendChild(h('section', {class: 'voice-card'}, [h('span', {class: 'voice-label'}, (n <= SK_IKI_DAY ? '今日 ' + n + ' / ' + SK_IKI_DAY : n + '問目') + '・' + (s.q.scene === '面接' ? '面接' : '普段の会話') + '・' + s.q.type + (retry ? '（言い直し）' : '')),
    h('p', {class: 'voice-q'}, s.q.q)]));

  if (s.phase === 'think') {
    root.appendChild(h('div', {class: 'progress'}, [h('span', {class: 'note'}, '考える時間。最初の一文だけ決める'), h('b', {class: 'iki-left mono', id: 'iki-left'}, 'あと ' + Math.max(0, Math.ceil((s.until - Date.now()) / 1000)) + ' 秒')]));
    root.appendChild(h('button', {class: 'primary rec', type: 'button', onclick: function () { ikiTalk(s); }}, 'もう話せる'));
    return;
  }
  if (s.phase === 'busy') { root.appendChild(h('p', {class: 'note', role: 'status'}, '採点しています…')); return; }
  if (s.phase === 'result') {
    root.appendChild(ikiResult(s.item));
    root.appendChild(retry
      ? h('button', {class: 'primary rec', type: 'button', onclick: function () { ui.iki = null; render(true); window.scrollTo(0, 0); }}, done >= SK_IKI_DAY ? '終わる' : '次へ')
      : h('button', {class: 'primary rec', type: 'button', onclick: function () { s.turn = 2; ikiTalk(s); window.scrollTo(0, 0); }}, Speech ? '● もう一度話す' : 'もう一度答える'));
    return;
  }

  if (retry) root.appendChild(h('p', {class: 'note'}, (/^直す：(.*)$/m.exec(s.item.f1) || [''])[0]));
  if (v.on) {
    root.appendChild(h('div', {class: 'progress'}, [h('b', {id: 'voice-time'}, v.secs + ' / ' + IKI_LIMIT + '秒'),
      h('div', {class: 'bar'}, h('span', {id: 'voice-bar', style: 'width:' + (v.secs / IKI_LIMIT * 100) + '%'})),
      h('p', {class: 'voice-live', id: 'voice-live', 'aria-live': 'polite'}, v.text + (v.interim || '') || '（聞き取っています…）')]));
    root.appendChild(h('button', {class: 'primary rec on', type: 'button', onclick: function () { voiceStop(v); render(true); }}, '■ 話し終わった'));
    return;
  }
  if (Speech) root.appendChild(h('button', {class: v.text ? 'chip' : 'primary rec', type: 'button', onclick: function () { ikiTalk(s); }}, v.text ? '● 話し直す' : '● 話す'));
  if (v.err) root.appendChild(h('p', {class: 'err'}, v.err));
  var box = area('iki-text', v.text, 4, function () {}, '結論から', function (e) { v.text = e.target.value; });
  root.appendChild(h('form', {class: 'f', onsubmit: function (e) { e.preventDefault(); if (!v.text.trim()) return; box.blur(); ikiScore(s); }}, [
    h('label', {for: 'iki-text'}, v.secs && v.text ? '聞き取った答え（' + v.secs + '秒。聞き間違いは直せます）' : Speech ? '声を出せない時は、ここに打つ' : '話すつもりで打つ'), box,
    h('button', {class: Speech && !v.text ? 'ai-btn' : 'primary', type: 'submit'}, '採点する')]));
  if (s.err) root.appendChild(h('p', {class: 'err'}, s.err));
}

function drillStart(type) {
  var qs = drillSet(type, 10), limit = DRILL_TIME[type] * qs.length;
  ui.drill = {type: type, qs: qs, i: 0, picks: [], start: Date.now(), limit: limit};
  ui.drillDone = null;
  ui.drill.timer = setInterval(function () {
    var d = ui.drill; if (!d) return;
    var left = d.limit - Math.floor((Date.now() - d.start) / 1000);
    var t = document.getElementById('drill-time');
    if (t) t.textContent = '残り ' + Math.floor(Math.max(0, left) / 60) + '分' + ('0' + Math.max(0, left) % 60).slice(-2) + '秒';
    var bar = document.getElementById('drill-bar');
    if (bar) bar.style.width = Math.max(0, left / d.limit * 100) + '%';
    if (left <= 0) drillFinish();
  }, 500);
  render(true); window.scrollTo(0, 0);
}

function drillFinish() {
  var d = ui.drill; if (!d) return;
  clearInterval(d.timer);
  var correct = d.picks.filter(function (p, i) { return p === d.qs[i].answer; }).length;
  var secs = Math.min(d.limit, Math.round((Date.now() - d.start) / 1000));
  ui.drillDone = {type: d.type, qs: d.qs, picks: d.picks, correct: correct, secs: secs};
  ui.drill = null;
  change({type: 'add', kind: 'drill', item: {id: store.newId('w'), date: todayYmd(), type: d.type === 'calc' ? '計数' : '言語', correct: correct, total: d.qs.length, seconds: secs}});
  render(true); window.scrollTo(0, 0);
}

function renderWeb(data, root) {
  var d = ui.drill;
  if (d) {
    var q = d.qs[d.i], left = d.limit - Math.floor((Date.now() - d.start) / 1000);
    root.appendChild(h('div', {class: 'progress'}, [h('div', {class: 'row2'}, [h('b', {}, (d.i + 1) + ' / ' + d.qs.length + ' 問'),
      h('span', {class: 'mono', id: 'drill-time'}, '残り ' + Math.floor(Math.max(0, left) / 60) + '分' + ('0' + Math.max(0, left) % 60).slice(-2) + '秒')]),
      h('div', {class: 'bar'}, h('span', {id: 'drill-bar', style: 'width:' + Math.max(0, left / d.limit * 100) + '%'}))]));
    if (q.passage) root.appendChild(h('section', {class: 'passage'}, q.passage));
    root.appendChild(h('p', {class: 'drill-q'}, q.q));
    root.appendChild(h('div', {class: 'answers'}, q.choices.map(function (c) {
      return h('button', {class: 'answer', type: 'button', onclick: function () {
        d.picks[d.i] = c;
        if (d.i + 1 >= d.qs.length) drillFinish(); else { d.i++; render(true); }
      }}, c);
    })));
    root.appendChild(h('button', {class: 'chip', type: 'button', onclick: function () { drillFinish(); }}, 'ここで終わる'));
    return;
  }
  if (ui.drillDone) {
    var r = ui.drillDone;
    root.appendChild(h('section', {class: 'progress'}, [h('b', {}, (r.type === 'calc' ? '計数' : '言語') + '：' + r.correct + ' / ' + r.qs.length + ' 問正解（' + r.secs + '秒）'),
      h('p', {class: 'note'}, r.correct >= 8 ? '外資・商社のボーダー（8割前後）に届いています。' : 'ボーダーの目安は8割前後。まちがえた問題の説明を読んでから、もう1セット。')]));
    root.appendChild(h('ul', {class: 'list'}, r.qs.map(function (q, i) {
      var ok = r.picks[i] === q.answer;
      return h('li', {class: 'review' + (ok ? ' ok' : ' ng')}, [h('b', {}, (ok ? '○ ' : '× ') + (i + 1) + '. '), q.passage ? h('span', {class: 'note'}, q.passage + ' ') : null, q.q,
        h('div', {class: 'memo'}, ok ? '' : 'あなた：' + (r.picks[i] || '（時間切れ）') + '　正解：' + q.answer), h('div', {class: 'memo'}, q.explain)]);
    })));
  }
  root.appendChild(h('div', {class: 'start'}, [
    h('button', {class: 'primary', type: 'button', onclick: function () { drillStart('calc'); }}, '計数 10問（' + DRILL_TIME.calc * 10 / 60 + '分）'),
    h('button', {class: 'primary', type: 'button', onclick: function () { drillStart('lang'); }}, '言語 10問（' + DRILL_TIME.lang * 10 / 60 + '分）')]));
  root.appendChild(h('p', {class: 'note'}, '玉手箱・GAB の形をまねた自作の問題です。計数は毎回ちがう数で出ます。本番は1問10秒前後の速さなので、時間内に解き切る練習をします。'));
  ['計数', '言語'].forEach(function (type) {
    var recs = (data.drill || []).filter(function (x) { return x.type === type; }).slice(-14);
    if (!recs.length) return;
    var avg = Math.round(recs.slice(-5).reduce(function (a, x) { return a + x.correct / x.total; }, 0) / Math.min(5, recs.length) * 100);
    root.appendChild(h('section', {class: 'stat'}, [h('div', {class: 'row2'}, [h('b', {}, type), h('span', {}, '直近の正答率 ' + avg + '%（' + recs.length + '回）')]),
      h('div', {class: 'bars', role: 'img', 'aria-label': type + 'の正答率の推移'}, recs.map(function (x) {
        var p = Math.round(x.correct / x.total * 100);
        return h('span', {class: 'b' + (p >= 80 ? ' good' : ''), style: 'height:' + Math.max(4, p) + '%', title: md(x.date) + ' ' + p + '%'});
      })), h('div', {class: 'axis'}, [h('span', {}, md(recs[0].date)), h('span', {}, '80%の線'), h('span', {}, md(recs[recs.length - 1].date))])]));
  });
}

function dayIndex() { return Math.floor(Date.parse(todayYmd() + 'T00:00:00Z') / 86400e3); }

function renderCases(data, root) {
  var list = data.cases || [];
  if (!list.length) { root.appendChild(h('p', {class: 'note'}, 'まだ問題がありません。右上の矢印で読み込み直してください。')); return; }
  var todays = list[dayIndex() % list.length];
  var cur = list[skFind(list, ui.caseId)] || todays;
  root.appendChild(h('p', {class: 'note'}, '1日1問。フェルミは「分ける→数字を置く→計算→ざっくり確かめる」、ケースは「目的→現状を分ける→一番効く所→打ち手」の順で書くのが基本です。'));
  root.appendChild(h('section', {class: 'voice-card'}, [h('span', {class: 'voice-label'}, (cur === todays ? '今日の1問・' : '') + cur.type), h('p', {class: 'voice-q'}, cur.q)]));
  root.appendChild(h('div', {class: 'f'}, [
    area('case-' + cur.id, cur.a, 8, function (v) { change({type: 'set', kind: 'cases', id: cur.id, fields: {a: v}}); }, '考え方を箇条書きで（例：人口1.2億人 × …）'),
    aiBlock('cases', cur, 'AI に採点してもらう')]));
  root.appendChild(fold('case-list', 'ほかの問題を選ぶ（' + list.filter(function (c) { return c.a; }).length + '/' + list.length + ' 問に答えた）', [
    h('ul', {class: 'pick-list'}, list.map(function (c) {
      return h('li', {}, h('button', {class: 'pick' + (c.id === cur.id ? ' on' : ''), type: 'button', onclick: function () { ui.caseId = c.id; ui.open['case-list'] = false; render(true); window.scrollTo(0, 0); }},
        [c.a ? h('span', {class: 'tag ok'}, '答えた') : null, h('span', {class: 'tag'}, c.type), c.q]));
    }))], 'fold group'));
}

// ---------- 情報（予測・道のり・業界） ----------

// 締切のカードから、その会社の企業ノートを開く。
function openNote(id) {
  ui.tab = 'info'; ui.infoTab = 'note'; ui.open['note:' + id] = true;
  var n = ((store.data() || {}).notes || []).filter(function (x) { return x.id === id; })[0];
  if (ui.ind && n && n.industry !== ui.ind) { ui.ind = ''; try { localStorage.setItem(IND_STORE, ''); } catch (e) {} }
  history.replaceState(null, '', '#info');
  render(true);
  var el = document.getElementById('note-' + id);
  if (el) el.scrollIntoView({block: 'start'});
}

function deepTag(n) {
  var d = skDeepOf(store.data() || {}, n.company);
  return d ? h('span', {class: 'tag'}, d.text ? '詳しく調べた' : d.state === 'だめ' ? '調べられず' : '調べる予定') : null;
}

// 企業研究「詳しく調べる」。頼む・取り消す・結果を読む。中身は夜に Apps Script が書く。
function deepBlock(n) {
  var d = skDeepOf(store.data() || {}, n.company), id = 'dp-' + n.id;
  var btn = function (label, op) { return h('button', {class: 'chip', type: 'button', onclick: function () { change(op); render(true); }}, label); };
  var again = function (label) { return btn(label, {type: 'set', kind: 'deep', id: d.id, fields: {state: '待ち', asked: todayYmd()}}); };
  var kids = [h('b', {}, '詳しい企業研究')];
  if (!d) kids.push(h('p', {class: 'note'}, '稼ぎ方の数字・競合とのちがい・この1年の動き・社員の声・聞くとよいことを、夜に調べて、ふつうは翌朝ここに出します。'),
    btn('詳しく調べる', {type: 'add', kind: 'deep', item: {id: id, company: n.company, asked: todayYmd()}}));
  else if (d.state === '待ち') kids.push(h('p', {class: 'note'}, (d.tries ? '1回うまくいかなかったので、次の夜にもう一度調べます。' : '次の夜に調べます。') + '一晩に3社まで、押した順です。'),
    btn('取り消す', {type: 'del', kind: 'deep', id: d.id}));
  else if (d.state === '調べ中') kids.push(h('p', {class: 'note'}, '調べています。ふつうは朝までに、混んでいる日は翌日中にここに出ます。'));
  else if (d.state === 'だめ') kids.push(h('p', {class: 'note'}, '調べられませんでした。'), again('もう一度調べる'));
  if (d && d.text) {
    var src = d.sources.split('\n').filter(function (u) { return /^https?:\/\//.test(u); });
    kids.push(h('div', {class: 'deep'}, d.text.split(/(?=【[^】]+】)/).map(function (part) {
      var m = /^【([^】]+)】\s*([\s\S]*)$/.exec(part.trim());
      return m ? h('section', {}, [h('h4', {}, m[1]), h('p', {}, m[2].trim())]) : null;
    })));
    kids.push(fold('deep-src:' + d.id, '出典 ' + src.length + '件（番号は文の後ろの [1] と同じ）', h('ol', {class: 'src'}, src.map(function (u) {
      return h('li', {}, h('a', {href: u, target: '_blank', rel: 'noopener'}, u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)));
    }))));
    kids.push(h('p', {class: 'note'}, d.doneOn + ' に AI が調べた内容です。大事な数字は出典で確かめてください。'));
    if (d.state === 'できた') kids.push(again('もう一度調べる'));
  }
  return h('div', {class: 'para deep-box'}, kids);
}

function noteBody(n) {
  var part = function (title, text) { return text ? h('div', {class: 'para'}, [h('b', {}, title), h('p', {}, text)]) : null; };
  var links = n.sources.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
  return [part('何をしている会社か', n.business), part('社風・働き方', n.culture), part('選考の流れ', n.selection),
    part('よく聞かれる質問', n.questions), part('自分とのつながり', n.fit), deepBlock(n),
    links.length ? h('div', {class: 'para'}, [h('b', {}, '出典'), h('ul', {class: 'src'}, links.map(function (u) {
      return h('li', {}, /^https?:\/\//.test(u) ? h('a', {href: u, target: '_blank', rel: 'noopener'}, u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 60)) : u);
    }))]) : null,
    n.updated ? h('p', {class: 'note'}, n.updated + ' に調べた内容です。選考の細かい点は各社の採用ページで確かめてください。') : null];
}

function renderInfo(data, root) {
  root.appendChild(chips('情報', ui.infoTab, [['note', '企業ノート'], ['ind', '業界と対策'], ['pred', '予測'], ['road', '道のり']], function (k) { ui.infoTab = k; render(true); }));
  if (ui.infoTab === 'note') {
    root.appendChild(indChips());
    var notes = skNotesOrder({notes: skByInd(data, 'notes', ui.ind), deadlines: data.deadlines});
    root.appendChild(h('p', {class: 'note'}, notes.length ? '締切の近い会社から並べています。新しい会社は、毎朝の締切集めのついでに Claude が調べて足します。' : ui.ind ? '「' + ui.ind + '」の企業ノートはまだありません。' : 'まだノートがありません。Claude が調べて書き込むと、ここに出ます。'));
    root.appendChild(h('div', {class: 'list'}, notes.map(function (x) {
      var n = x.note;
      return h('div', {id: 'note-' + n.id}, fold('note:' + n.id, [h('b', {}, n.company), n.industry && !ui.ind ? h('span', {class: 'tag'}, n.industry) : null, x.next ? h('span', {class: 'tag'}, '締切 ' + md(x.next)) : null, deepTag(n)], noteBody(n), 'fold group'));
    })));
  } else if (ui.infoTab === 'pred') {
    root.appendChild(indChips());
    var preds = skByInd(data, 'preds', ui.ind);
    root.appendChild(h('p', {class: 'note'}, '28卒の実績を1年ずらした予測です。応募前に各社の採用ページで確かめてください。'));
    root.appendChild(preds.length ? h('ul', {class: 'list'}, preds.map(function (p) {
      return h('li', {class: 'pred'}, [h('span', {class: 'when'}, p.when), h('b', {}, p.company), h('span', {}, p.what)]);
    })) : indEmpty('予測'));
  } else if (ui.infoTab === 'road') {
    root.appendChild(h('div', {class: 'list'}, ROADMAP.map(function (r) {
      return h('section', {class: 'phase' + (r.peak ? ' peak' : '')}, [h('span', {class: 'when'}, r.when),
        h('h3', {}, [r.peak ? h('span', {class: 'tag'}, '一番大事') : null, r.title]),
        h('ul', {}, r.items.map(function (i) { return h('li', {}, i); }))]);
    })));
  } else {
    renderIndustries(data, root);
  }
}

// 業界と対策。業界ごとに 対策・その業界の会社・近い締切。選んでいる業界は開いておく。
function renderIndustries(data, root) {
  var t = todayYmd(), st = function (n) { return '★'.repeat(n) + '☆'.repeat(3 - n); };
  root.appendChild(h('p', {class: 'note'}, '星は若手のうちの評価（主観、3つが最高）。対策は一般的な傾向なので、会社ごとの違いは企業ノートで確かめてください。'));
  root.appendChild(h('div', {class: 'list'}, INDUSTRIES.map(function (x) {
    var notes = skByInd(data, 'notes', x.key);
    var dls = skByInd(data, 'deadlines', x.key).filter(function (d) { return skActive(d) && skDays(t, skDueDate(d, t)) >= 0; })
      .sort(function (a, b) { return skDueDate(a, t) < skDueDate(b, t) ? -1 : 1; }).slice(0, 3);
    var part = function (title, text) { return h('div', {class: 'para'}, [h('b', {}, title), h('p', {}, text)]); };
    var key = 'ind:' + x.key;
    if (ui.ind === x.key && ui.open[key] === undefined) ui.open[key] = true;
    return fold(key, [h('span', {class: 'name'}, x.name), h('span', {class: 'meta'}, ' ' + notes.length + '社')], [
      h('div', {class: 'stars'}, [['人脈', 0], ['お金', 1], ['裁量', 2]].map(function (p) { return h('span', {}, [p[0] + ' ', h('b', {}, st(x.s[p[1]]))]); })),
      part('最初の山', x.first + '（' + x.how + '）'), part('Webテスト', x.test), part('面接', x.interview), part('今やること', x.now),
      h('div', {class: 'para'}, [h('b', {}, '会社（企業ノート）'), notes.length ? h('div', {class: 'chips'}, notes.map(function (n) {
        return h('button', {class: 'chip', type: 'button', onclick: function () { openNote(n.id); }}, n.company);
      })) : h('p', {}, 'まだありません。')]),
      h('div', {class: 'para'}, [h('b', {}, '近い締切'), dls.length ? h('ul', {class: 'src'}, dls.map(function (d) {
        return h('li', {}, md(skDueDate(d, t)) + '　' + d.company + '　' + d.what);
      })) : h('p', {}, '今はありません。')])
    ], 'fold group');
  })));
}

// ---------- 設定 ----------

function renderSettings(root) {
  var c = store.config() || {url: '', key: ''};
  var err = h('p', {class: 'err', hidden: true});
  root.appendChild(h('h2', {}, '設定'));
  root.appendChild(h('p', {class: 'note'}, 'Apps Script の「ウェブアプリの URL」と、合言葉（スクリプト プロパティの APP_SECRET）を貼ります。この端末の中にだけ保存します。'));
  root.appendChild(h('form', {class: 'f', onsubmit: async function (e) {
    e.preventDefault();
    var f = e.target, url = f.elements.url.value.trim(), key = f.elements.key.value.trim();
    if (!/^https:\/\/|^\/api$/.test(url) || !key) { err.textContent = 'URL（https:// で始まる）と合言葉を入れてください'; err.hidden = false; return; }
    store.setConfig(url, key);
    ui.settings = false;
    await refresh();
  }}, [
    h('label', {}, ['ウェブアプリの URL', h('input', {type: 'url', name: 'url', id: 'cfg-url', value: c.url, placeholder: 'https://script.google.com/macros/s/…/exec', required: true})]),
    h('label', {}, ['合言葉', h('input', {type: 'password', name: 'key', id: 'cfg-key', value: c.key, required: true})]),
    err,
    h('button', {class: 'primary', type: 'submit'}, '保存して読み込む')
  ]));
  if (store.config()) root.appendChild(h('button', {class: 'chip', type: 'button', onclick: function () { ui.settings = false; render(true); }}, '戻る'));
}

// ---------- ページごとのチャット（各ページの一番上） ----------
// 会話はこの端末にだけ残す（ページごと・最大20件）。AI にはそのページの中身のまとめも一緒に渡る。

var CHAT_HINTS = {
  dead: '例：今週どれから申し込めばいい？／大阪から行けるのはどれ？',
  todo: '例：今日やることを3つに絞って',
  self: '例：ガクチカに使えそうな経験はどれ？',
  es: '例：この ES の書き出しをもっと強くするには？',
  iv: '例：「なぜ外資？」にどう答えるといい？',
  prac: '例：計数の正答率を上げるには何から？',
  info: '例：商社と戦略コンサル、自分に合うのはどっち？'
};

function chatKey(page) { return 'shukatsu-v1:chat:' + page; }
function chatLoad(page) { try { return JSON.parse(localStorage.getItem(chatKey(page))) || []; } catch (e) { return []; } }
function chatSave(page, list) { try { localStorage.setItem(chatKey(page), JSON.stringify(list.slice(-20))); } catch (e) {} }

async function chatSend(page, text) {
  var list = chatLoad(page).concat([{role: 'user', content: text}]);
  while (list.length > 20 || (list.length && list[0].role !== 'user')) list.shift();
  chatSave(page, list);
  ui.chatBusy = page; ui.chatErr = ''; render(true);
  var r = await store.chat(page, list, todayYmd());
  ui.chatBusy = null;
  if (r.error) {
    ui.chatErr = AI_ERRORS[r.error] || AI_ERRORS.ai;
    chatSave(page, list.slice(0, -1)); ui.chatDraft = text;
  } else {
    chatSave(page, list.concat([{role: 'assistant', content: r.reply, sources: r.sources || []}]));
    ui.chatDraft = '';
  }
  ui.open['chat:' + page] = true;
  render(true);
}

// 見出しの右を走る小さな路線。電車は飾りで、AI が考えている間は速く走る
var RAIL = '<svg class="rail" viewBox="0 0 170 22" preserveAspectRatio="xMaxYMid slice" aria-hidden="true"><path d="M-160 15H52L64 7H112L122 15H176"/><path class="train" pathLength="100" d="M-160 15H52L64 7H112L122 15H176"/>' +
  '<circle cx="30" cy="15" r="3.4"/><circle cx="88" cy="7" r="3.4"/><circle cx="146" cy="15" r="3.4"/></svg>';

function chatBox(page) {
  var list = chatLoad(page), busy = ui.chatBusy === page;
  var log = list.map(function (m) {
    var src = (m.sources || []).filter(function (x) { return /^https:\/\//.test(x.url || ''); });
    return h('div', {class: 'msg ' + m.role}, [m.content, src.length ? h('div', {class: 'sources'}, [h('b', {}, '出典')].concat(src.map(function (x) {
      return h('a', {href: x.url, target: '_blank', rel: 'noopener'}, x.title || x.url);
    }))) : null]);
  });
  if (busy) log.push(h('div', {class: 'msg assistant thinking'}, '考えています…（ネットで調べる時は30秒ほど）'));
  var input = h('textarea', {id: 'chat-' + page, rows: 2, 'aria-label': '質問', placeholder: '質問を書く', value: ui.chatDraft || '',
    oninput: function (e) { ui.chatDraft = e.target.value; }});
  var form = h('form', {class: 'chat-form', onsubmit: function (e) {
    e.preventDefault();
    var t = input.value.trim();
    if (!t || busy) return;
    input.blur();
    chatSend(page, t);
  }}, [input, h('button', {class: 'primary', type: 'submit', disabled: busy}, busy ? '考え中' : '送る')]);
  var asks = [h('p', {class: 'note'}, 'このページの中身を見て答えます。')].concat((CHAT_HINTS[page] || '').replace(/^例：/, '').split('／').filter(Boolean).map(function (t) {
    return h('button', {class: 'ask', type: 'button', onclick: function () { input.value = ui.chatDraft = t; input.focus(); }}, t);
  }));
  var body = [h('div', {class: 'chat-log', 'aria-live': 'polite'}, log.length ? log : asks), form];
  if (ui.chatErr) body.push(h('p', {class: 'err'}, ui.chatErr));
  if (list.length) body.push(h('button', {class: 'chip', type: 'button', onclick: function () { chatSave(page, []); render(true); }}, '会話を消す'));
  var box = fold('chat:' + page, 'AI に質問する' + (list.length ? '（' + Math.ceil(list.length / 2) + '）' : ''), body, 'fold group chat' + (busy ? ' busy' : ''));
  box.firstChild.insertAdjacentHTML('beforeend', RAIL);
  return box;
}

// ---------- 全体 ----------

function render(force) {
  var data = store.data();
  renderStatus();
  renderBadge(data);
  if (!force && editing()) return;
  var root = document.getElementById('main');
  root.textContent = '';
  document.querySelectorAll('#tabs [role=tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab)); });

  if (ui.settings || !store.config()) { renderSettings(root); return; }
  if (ui.msg === 'key') root.appendChild(h('div', {class: 'banner'}, [h('b', {}, '合言葉が違うようです'), '右上の歯車から、合言葉を貼り直してください。']));
  if (!data) {
    root.appendChild(h('p', {class: 'note'}, ui.busy ? '読み込んでいます…' : ui.msg === 'offline' ? '電波がつながったら、右上の矢印で読み込みます。' : '右上の矢印で読み込みます。'));
    return;
  }
  ['deadlines', 'todos', 'preds', 'self', 'es', 'iv', 'logs', 'cases', 'drill', 'chases', 'iikiri'].forEach(function (k) { if (!data[k]) data[k] = []; });
  root.appendChild(chatBox(ui.tab));
  if (ui.tab === 'dead') renderDead(data, root);
  else if (ui.tab === 'todo') renderTodo(data, root);
  else if (ui.tab === 'self') renderSelf(data, root);
  else if (ui.tab === 'es') renderEs(data, root);
  else if (ui.tab === 'iv') renderIv(data, root);
  else if (ui.tab === 'prac') renderPrac(data, root);
  else renderInfo(data, root);
}

function change(op) {
  var ok = store.change(op);
  render();
  if (ok) store.flush().then(function (r) { if (r.error) ui.msg = r.error; else if (ui.msg !== 'key') ui.msg = ''; render(); });
  return ok;
}

async function refresh() {
  if (ui.busy) return;
  ui.busy = true; render();
  var r = await store.refresh();
  ui.busy = false;
  ui.msg = r.error === 'config' ? '' : r.error || '';
  render();
}

document.getElementById('tabs').addEventListener('click', function (e) {
  var b = e.target.closest('[role=tab]');
  if (!b) return;
  var a = document.activeElement; if (a && a.blur) a.blur();
  ikiPause();
  ui.tab = b.dataset.tab; ui.settings = false;
  if (location.hash !== '#' + ui.tab) history.replaceState(null, '', '#' + ui.tab);
  render(true); window.scrollTo(0, 0);
});
document.getElementById('reload').addEventListener('click', refresh);
document.getElementById('gear').addEventListener('click', function () { ikiPause(); ui.settings = !ui.settings; render(true); });
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
window.addEventListener('online', refresh);

if (TABS.indexOf(location.hash.slice(1)) >= 0) ui.tab = location.hash.slice(1);
render(true);
refresh();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
