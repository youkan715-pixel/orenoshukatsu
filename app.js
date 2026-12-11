// 画面。データには store を通してだけ触る。文字はすべて textContent で入れる（シートの中身をそのまま HTML にしない）。

var store = createStore({
  storage: window.localStorage, fetch: window.fetch.bind(window), now: Date.now, random: Math.random, apply: skApply
});
var ui = {tab: 'dead', filter: 'open', ivTab: 'practice', infoTab: 'pred', settings: false, busy: false, msg: '',
          armed: null, open: {}, thinking: {}, aiErr: {}};
var TABS = ['dead', 'todo', 'self', 'es', 'iv', 'info'];
var AI_ERRORS = {nokey: 'AI のキーがまだ入っていません（Apps Script の ANTHROPIC_API_KEY）', offline: '電波がつながっていません',
                 empty: '先に本文を書いてください', key: '合言葉が違います', ai: 'AI が答えられませんでした。少しおいてもう一度'};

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
  var n = data ? (data.deadlines || []).filter(function (d) { var x = skDays(t, d.date); return !d.status && x >= 0 && x <= 3; }).length : 0;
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
function aiBlock(kind, item, label) {
  var key = kind + ':' + item.id, busy = !!ui.thinking[key];
  var btn = h('button', {class: 'ai-btn', type: 'button', disabled: busy, onclick: async function () {
    // 書きかけの文字を先に保存する。
    var a = document.activeElement; if (a && a.blur) a.blur();
    ui.thinking[key] = true; ui.aiErr[key] = ''; render(true);
    var r = await store.ai(kind, item.id);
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

function deadlineCard(d, today) {
  var n = skDays(today, d.date);
  var seg = h('div', {class: 'seg', role: 'group', 'aria-label': '状態'}, [['', 'まだ'], ['応募済', '応募済'], ['見送り', '見送り']].map(function (s) {
    return h('button', {type: 'button', 'aria-pressed': String(d.status === s[0]), onclick: function () { change({type: 'set', kind: 'deadlines', id: d.id, fields: {status: s[0]}}); }}, s[1]);
  }));
  var more = d.about || d.growth ? fold('dl:' + d.id, 'どんなもの・何につながる？', [
    d.about ? h('div', {class: 'para'}, [h('b', {}, 'どんなもの'), h('p', {}, d.about)]) : null,
    d.growth ? h('div', {class: 'para'}, [h('b', {}, '成長・就活へのつながり'), h('p', {}, d.growth)]) : null
  ], 'fold more') : null;
  return h('li', {class: 'card' + (d.important ? ' imp' : '') + (d.status ? ' done' : '')}, [
    h('div', {class: 'date'}, [h('span', {class: 'md'}, md(d.date)), h('span', {class: 'left' + (n > 7 || d.status ? ' far' : '')}, d.status ? '' : leftLabel(n))]),
    h('div', {class: 'co'}, [d.important ? h('span', {class: 'tag'}, '重要') : null, d.status ? h('span', {class: 'tag ok'}, d.status) : null, d.company]),
    h('div', {class: 'what'}, d.what),
    d.memo ? h('div', {class: 'memo'}, d.memo) : h('div'),
    more ? h('div', {class: 'full'}, more) : null,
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

function renderDead(data, root) {
  var t = todayYmd();
  var open = [], done = [], past = [];
  data.deadlines.slice().sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; }).forEach(function (d) {
    if (d.status) done.push(d); else if (skDays(t, d.date) < 0) past.push(d); else open.push(d);
  });
  var soon = open.filter(function (d) { return skDays(t, d.date) <= 7; });
  if (soon.length) {
    root.appendChild(h('section', {class: 'next', 'aria-label': '1週間以内の締切'}, [h('h2', {style: 'margin:0'}, '1週間以内')].concat(soon.map(function (d) {
      var n = skDays(t, d.date);
      return h('div', {class: 'row'}, [h('span', {class: 'days' + (n > 3 ? ' far' : '')}, leftLabel(n)), h('span', {}, [h('b', {}, d.company), ' ' + d.what])]);
    }))));
  }
  var lists = {open: open, done: done, past: past};
  root.appendChild(chips('表示', ui.filter, [['open', 'これから ' + open.length], ['done', '応募済・見送り ' + done.length], ['past', '過ぎた ' + past.length]],
    function (k) { ui.filter = k; render(true); }));
  var shown = lists[ui.filter];
  if (ui.filter === 'past' || ui.filter === 'done') shown = shown.slice().reverse();
  root.appendChild(shown.length ? h('ul', {class: 'list'}, shown.map(function (d) { return deadlineCard(d, t); }))
    : h('p', {class: 'note'}, ui.filter === 'open' ? 'これからの締切はありません。下から足せます。' : 'ありません。'));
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
  var list = (data.es || []).slice().reverse();
  root.appendChild(list.length ? h('ul', {class: 'list'}, list.map(esCard)) : h('p', {class: 'note'}, 'まだありません。下から足せます。'));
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
  root.appendChild(chips('面接', ui.ivTab, [['practice', '練習 ' + (data.iv || []).length], ['logs', '本番の記録 ' + (data.logs || []).length]],
    function (k) { ui.ivTab = k; render(true); }));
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
  var logs = (data.logs || []).slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  root.appendChild(logs.length ? h('ul', {class: 'list'}, logs.map(function (l) {
    return h('li', {class: 'escard'}, fold('log:' + l.id, [l.date ? h('span', {class: 'mono'}, md(l.date) + ' ') : null, l.company || '会社未記入'], [
      h('div', {class: 'para'}, [h('b', {}, '聞かれたこと'), h('p', {}, l.asked || '—')]),
      h('div', {class: 'para'}, [h('b', {}, '答えたこと'), h('p', {}, l.answer || '—')]),
      h('div', {class: 'para'}, [h('b', {}, '反省・次に直すこと'), h('p', {}, l.reflect || '—')]),
      h('div', {class: 'actions'}, [delButton('logs', l.id)])
    ], 'fold es'));
  })) : h('p', {class: 'note'}, 'まだありません。'));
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

// ---------- 情報（予測・道のり・業界） ----------

function renderInfo(data, root) {
  root.appendChild(chips('情報', ui.infoTab, [['pred', '予測'], ['road', '道のり'], ['ind', '業界']], function (k) { ui.infoTab = k; render(true); }));
  if (ui.infoTab === 'pred') {
    root.appendChild(h('p', {class: 'note'}, '28卒の実績を1年ずらした予測です。応募前に各社の採用ページで確かめてください。'));
    root.appendChild(h('ul', {class: 'list'}, (data.preds || []).map(function (p) {
      return h('li', {class: 'pred'}, [h('span', {class: 'when'}, p.when), h('b', {}, p.company), h('span', {}, p.what)]);
    })));
  } else if (ui.infoTab === 'road') {
    root.appendChild(h('div', {class: 'list'}, ROADMAP.map(function (r) {
      return h('section', {class: 'phase' + (r.peak ? ' peak' : '')}, [h('span', {class: 'when'}, r.when),
        h('h3', {}, [r.peak ? h('span', {class: 'tag'}, '一番大事') : null, r.title]),
        h('ul', {}, r.items.map(function (i) { return h('li', {}, i); }))]);
    })));
  } else {
    var st = function (n) { return '★'.repeat(n) + '☆'.repeat(3 - n); };
    root.appendChild(h('p', {class: 'note'}, '星は若手のうちの評価（主観、3つが最高）。時期の早い順に、外資メーカー・ベンチャー（今）→ コンサル（1〜3月）→ 外銀（3〜6月）→ 商社（5〜6月）。'));
    root.appendChild(h('div', {class: 'list'}, INDUSTRIES.map(function (x) {
      return h('section', {class: 'ind'}, [h('span', {class: 'name'}, x.name), h('span', {class: 'meta'}, '最初の山：' + x.first + '　' + x.how),
        h('div', {class: 'stars'}, [['人脈', 0], ['お金', 1], ['裁量', 2]].map(function (p) { return h('span', {}, [p[0] + ' ', h('b', {}, st(x.s[p[1]]))]); }))]);
    })));
  }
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
  ['deadlines', 'todos', 'preds', 'self', 'es', 'iv', 'logs'].forEach(function (k) { if (!data[k]) data[k] = []; });
  if (ui.tab === 'dead') renderDead(data, root);
  else if (ui.tab === 'todo') renderTodo(data, root);
  else if (ui.tab === 'self') renderSelf(data, root);
  else if (ui.tab === 'es') renderEs(data, root);
  else if (ui.tab === 'iv') renderIv(data, root);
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
  ui.tab = b.dataset.tab; ui.settings = false;
  if (location.hash !== '#' + ui.tab) history.replaceState(null, '', '#' + ui.tab);
  render(true); window.scrollTo(0, 0);
});
document.getElementById('reload').addEventListener('click', refresh);
document.getElementById('gear').addEventListener('click', function () { ui.settings = !ui.settings; render(true); });
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
window.addEventListener('online', refresh);

if (TABS.indexOf(location.hash.slice(1)) >= 0) ui.tab = location.hash.slice(1);
render(true);
refresh();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
