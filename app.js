// 画面。データには store を通してだけ触る。文字はすべて textContent で入れる（シートの中身をそのまま HTML にしない）。

var store = createStore({
  storage: window.localStorage, fetch: window.fetch.bind(window), now: Date.now, random: Math.random, apply: skApply
});
var ui = {tab: 'dead', filter: 'open', settings: false, busy: false, msg: '', armed: null};
var TABS = ['dead', 'todo', 'pred', 'road', 'ind'];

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
    else el.setAttribute(k, v === true ? '' : v);
  });
  [].concat(kids || []).forEach(function (c) {
    if (c === null || c === undefined || c === false) return;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  });
  return el;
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
  var n = data ? data.deadlines.filter(function (d) { var x = skDays(t, d.date); return !d.status && x >= 0 && x <= 3; }).length : 0;
  b.hidden = !n; b.textContent = n;
}

// ---------- 締切 ----------

function delButton(id, type) {
  var armed = ui.armed === id;
  return h('button', {class: 'del' + (armed ? ' armed' : ''), onclick: function () {
    if (ui.armed !== id) { ui.armed = id; render(); setTimeout(function () { if (ui.armed === id) { ui.armed = null; render(); } }, 3000); return; }
    ui.armed = null; change({type: type, id: id});
  }}, armed ? 'もう一度で消す' : '消す');
}

function deadlineCard(d, today) {
  var n = skDays(today, d.date);
  var seg = h('div', {class: 'seg', role: 'group', 'aria-label': '状態'}, [['', 'まだ'], ['応募済', '応募済'], ['見送り', '見送り']].map(function (s) {
    return h('button', {'aria-pressed': String(d.status === s[0]), onclick: function () { change({type: 'status', id: d.id, status: s[0]}); }}, s[1]);
  }));
  return h('li', {class: 'card' + (d.important ? ' imp' : '') + (d.status ? ' done' : '')}, [
    h('div', {class: 'date'}, [h('span', {class: 'md'}, md(d.date)), h('span', {class: 'left' + (n > 7 || d.status ? ' far' : '')}, d.status ? '' : leftLabel(n))]),
    h('div', {class: 'co'}, [d.important ? h('span', {class: 'tag'}, '重要') : null, d.status ? h('span', {class: 'tag ok'}, d.status) : null, d.company]),
    h('div', {class: 'what'}, d.what),
    d.memo ? h('div', {class: 'memo'}, d.memo) : h('div'),
    h('div', {class: 'actions'}, [seg, delButton(d.id, 'delDeadline')])
  ]);
}

function addDeadlineForm() {
  var err = h('p', {class: 'err', hidden: true});
  var form = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target;
    if (!f.elements.date.value || !f.elements.company.value.trim()) { err.textContent = '日付と会社は必ず入れてください'; err.hidden = false; return; }
    var ok = change({type: 'addDeadline', id: store.newId('a'), date: f.elements.date.value, company: f.elements.company.value,
      what: f.elements.what.value, memo: f.elements.memo.value, important: f.elements.important.checked});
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
  return h('details', {class: 'add', id: 'add-deadline'}, [h('summary', {}, '＋ 締切を足す'), form]);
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
  var names = {open: 'これから ' + open.length, done: '応募済・見送り ' + done.length, past: '過ぎた ' + past.length};
  root.appendChild(h('div', {class: 'chips', role: 'group', 'aria-label': '表示'}, Object.keys(names).map(function (k) {
    return h('button', {class: 'chip', 'aria-pressed': String(ui.filter === k), onclick: function () { ui.filter = k; render(); }}, names[k]);
  })));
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
        onchange: function (e) { change({type: 'todo', id: x.id, done: e.target.checked}); }}),
      h('label', {class: 't', for: 'todo-' + x.id}, [x.text, x.due && !x.done ? h('span', {class: 'due'}, md(x.due) + 'まで（' + leftLabel(n) + '）') : null]),
      delButton(x.id, 'delTodo')
    ]);
  })) : h('p', {class: 'note'}, 'やることはありません。'));

  var form = h('form', {class: 'f', onsubmit: function (e) {
    e.preventDefault();
    var f = e.target;
    if (!f.elements.text.value.trim()) return;
    if (change({type: 'addTodo', id: store.newId('b'), text: f.elements.text.value, due: f.elements.due.value})) f.reset();
  }}, [
    h('label', {}, ['やること', h('input', {type: 'text', name: 'text', id: 'todo-text', required: true})]),
    h('label', {}, ['期限（なくてもよい）', h('input', {type: 'date', name: 'due', id: 'todo-due'})]),
    h('button', {class: 'primary', type: 'submit'}, 'やることを足す')
  ]);
  root.appendChild(h('details', {class: 'add', id: 'add-todo'}, [h('summary', {}, '＋ やることを足す'), form]));
}

// ---------- 読みもの ----------

function renderPred(data, root) {
  root.appendChild(h('p', {class: 'note'}, '28卒の実績を1年ずらした予測です。応募前に各社の採用ページで確かめてください。'));
  root.appendChild(h('ul', {class: 'list'}, data.preds.map(function (p) {
    return h('li', {class: 'pred'}, [h('span', {class: 'when'}, p.when), h('b', {}, p.company), h('span', {}, p.what)]);
  })));
}

function renderRoad(root) {
  root.appendChild(h('div', {class: 'list'}, ROADMAP.map(function (r) {
    return h('section', {class: 'phase' + (r.peak ? ' peak' : '')}, [h('span', {class: 'when'}, r.when),
      h('h3', {}, [r.peak ? h('span', {class: 'tag'}, '一番大事') : null, r.title]),
      h('ul', {}, r.items.map(function (i) { return h('li', {}, i); }))]);
  })));
}

function renderInd(root) {
  var st = function (n) { return '★'.repeat(n) + '☆'.repeat(3 - n); };
  root.appendChild(h('p', {class: 'note'}, '星は若手のうちの評価（主観、3つが最高）。時期の早い順に、外資メーカー・ベンチャー（今）→ コンサル（1〜3月）→ 外銀（3〜6月）→ 商社（5〜6月）。'));
  root.appendChild(h('div', {class: 'list'}, INDUSTRIES.map(function (x) {
    return h('section', {class: 'ind'}, [h('span', {class: 'name'}, x.name), h('span', {class: 'meta'}, '最初の山：' + x.first + '　' + x.how),
      h('div', {class: 'stars'}, [['人脈', 0], ['お金', 1], ['裁量', 2]].map(function (p) { return h('span', {}, [p[0] + ' ', h('b', {}, st(x.s[p[1]]))]); }))]);
  })));
}

// ---------- 設定 ----------

function renderSettings(root) {
  var c = store.config() || {url: '', key: ''};
  var err = h('p', {class: 'err', hidden: true});
  root.appendChild(h('h2', {}, '設定'));
  root.appendChild(h('p', {class: 'note'}, 'Apps Script の「ウェブアプリの URL」と、setup を動かした時にログに出た合言葉を貼ります。この端末の中にだけ保存します。'));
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
  if (store.config()) root.appendChild(h('button', {class: 'chip', onclick: function () { ui.settings = false; render(); }}, '戻る'));
}

// ---------- 全体 ----------

function render() {
  var root = document.getElementById('main'), data = store.data();
  var open = {};
  ['add-deadline', 'add-todo'].forEach(function (id) { var el = document.getElementById(id); if (el && el.open) open[id] = true; });
  root.textContent = '';
  renderStatus();
  renderBadge(data);
  document.querySelectorAll('#tabs [role=tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.tab === ui.tab)); });

  if (ui.settings || !store.config()) { renderSettings(root); return; }
  if (ui.msg === 'key') root.appendChild(h('div', {class: 'banner'}, [h('b', {}, '合言葉が違うようです'), '右上の歯車から、合言葉を貼り直してください。']));
  if (!data) {
    root.appendChild(h('p', {class: 'note'}, ui.busy ? '読み込んでいます…' : ui.msg === 'offline' ? '電波がつながったら、右上の矢印で読み込みます。' : '右上の矢印で読み込みます。'));
    return;
  }
  if (ui.tab === 'dead') renderDead(data, root);
  else if (ui.tab === 'todo') renderTodo(data, root);
  else if (ui.tab === 'pred') renderPred(data, root);
  else if (ui.tab === 'road') renderRoad(root);
  else renderInd(root);
  Object.keys(open).forEach(function (id) { var el = document.getElementById(id); if (el) el.open = true; });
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
  ui.tab = b.dataset.tab; ui.settings = false;
  if (location.hash !== '#' + ui.tab) history.replaceState(null, '', '#' + ui.tab);
  render(); window.scrollTo(0, 0);
});
document.getElementById('reload').addEventListener('click', refresh);
document.getElementById('gear').addEventListener('click', function () { ui.settings = !ui.settings; render(); });
document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') refresh(); });
window.addEventListener('online', refresh);

if (TABS.indexOf(location.hash.slice(1)) >= 0) ui.tab = location.hash.slice(1);
render();
refresh();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js');
