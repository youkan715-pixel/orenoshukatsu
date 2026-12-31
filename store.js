// スマホ側の保存・送信待ち・通信。画面（app.js）はここを通してだけデータに触る。
// 変更はまず手元に当てて保存し、送信待ちに積む。電波が戻ったら順に送る。
// ブラウザでも Node（試験用）でも同じファイルが動く。skApply は gas/core.js のものを使う。

function createStore(env) {
  var storage = env.storage, P = 'shukatsu-v1:', flushing = null;

  function read(k) { try { return JSON.parse(storage.getItem(P + k)); } catch (e) { return null; } }
  function write(k, v) { try { storage.setItem(P + k, JSON.stringify(v)); } catch (e) {} }

  function config() { var c = read('config'); return c && c.url && c.key ? c : null; }
  function setConfig(url, key) { write('config', {url: String(url).trim(), key: String(key).trim()}); }

  function data() { return read('data'); }
  function savedAt() { return read('savedAt'); }
  function outbox() { return read('outbox') || []; }

  async function call(req) {
    var c = config();
    var res = await env.fetch(c.url, {
      method: 'POST',
      headers: {'Content-Type': 'text/plain;charset=utf-8'},
      body: JSON.stringify(Object.assign({key: c.key}, req))
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  }

  // 送信待ちを古い順に送る。通信できない時はそこで止め、残りは次の機会に。
  // 合言葉が違う時は送っても無駄なので止める（消さない）。
  function flush() {
    if (flushing) return flushing;
    flushing = (async function () {
      var sent = 0, error = null;
      while (config() && outbox().length) {
        var op = outbox()[0], r;
        try { r = await call({action: 'op', op: op}); } catch (e) { error = 'offline'; break; }
        if (!r || !r.ok) { error = (r && r.error) || 'offline'; break; }
        write('outbox', outbox().slice(1));
        sent++;
      }
      return {sent: sent, error: error};
    })();
    // 送り終えたら次の flush を受け付ける（中で null にすると、送るものが無い時に先に走って消せない）。
    var mine = flushing;
    mine.then(function () { if (flushing === mine) flushing = null; });
    return mine;
  }

  // 最新を取りに行く。取れなければ保存済みを返す。
  // まだ送れていない変更は、取ってきた中身にもう一度当てる（画面で戻って見えないように）。
  async function refresh() {
    if (!config()) return {data: data(), error: 'config'};
    var f = await flush();
    var r;
    try { r = await call({action: 'all'}); } catch (e) { return {data: data(), from: 'cache', error: 'offline'}; }
    if (!r || !r.ok) return {data: data(), from: 'cache', error: (r && r.error) || 'offline'};
    var d = r.data;
    outbox().forEach(function (op) { env.apply(d, op); });
    write('data', d);
    write('savedAt', env.now());
    return {data: d, from: 'net', error: f.error};
  }

  // 画面からの変更1件。手元にすぐ当てて、送信待ちに積む。
  function change(op) {
    var d = data();
    if (!d) return false;
    if (!env.apply(d, op)) return false;
    write('data', d);
    write('outbox', outbox().concat([op]));
    return true;
  }

  // AI に添削・感想をたのむ。先に送信待ちを送ってから（最新の本文で見てもらうため）。答えは手元にも保存する。
  async function ai(kind, id, spoken) {
    if (!config()) return {error: 'config'};
    var f = await flush();
    if (f.error) return {error: f.error};
    var r;
    try { r = await call({action: 'ai', kind: kind, id: id, spoken: spoken || 0}); } catch (e) { return {error: 'offline'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'offline'};
    var d = data();
    if (d && d[kind]) d[kind].forEach(function (x) { if (x.id === id) x.feedback = r.feedback; });
    write('data', d);
    return {feedback: r.feedback};
  }

  // ページごとのチャット。会話の配列を送って、AI の返事を受け取る（保存はしない）。
  async function chat(page, messages, today) {
    if (!config()) return {error: 'config'};
    var r;
    try { r = await call({action: 'chat', page: page, today: today,
      messages: messages.map(function (m) { return {role: m.role, content: m.content}; })}); } catch (e) { return {error: 'offline'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'offline'};
    return {reply: r.reply, sources: r.sources || []};
  }

  // 追いかける面接官。c は {id, company, theme, esId, messages}。次の質問 {reply, last} か、終わりの評価 {item} が返る。
  async function chase(c, end) {
    if (!config()) return {error: 'config'};
    var f = await flush();      // 直したばかりの ES で聞いてもらうため
    if (f.error) return {error: f.error};
    var r;
    try { r = await call({action: end ? 'chaseEnd' : 'chase', id: c.id, company: c.company, theme: c.theme, esId: c.esId, messages: c.messages}); }
    catch (e) { return {error: 'offline'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'offline'};
    if (!end) return {reply: r.reply, last: r.last};
    var d = data();
    if (d) {
      d.chases = (d.chases || []).filter(function (x) { return x.id !== r.item.id; }).concat([r.item]);
      write('data', d);
    }
    return {item: r.item};
  }

  // やりかけの面接。画面を閉じても続きからできるように端末に残す。
  function chaseSaved() { return read('chase'); }
  function chaseSave(c) { write('chase', c); }

  // 言い切る練習の採点。req は {id, turn, q, text, secs}。保存された1行が返るので、手元にも入れる。
  async function iikiri(req) {
    if (!config()) return {error: 'config'};
    var r;
    try { r = await call(Object.assign({action: 'iikiri'}, req)); } catch (e) { return {error: 'offline'}; }
    if (!r || !r.ok) return {error: (r && r.error) || 'offline'};
    var d = data();
    if (d) {
      var list = d.iikiri || [], at = list.map(function (x) { return x.id; }).indexOf(r.item.id);
      if (at < 0) list.push(r.item); else list[at] = r.item;
      d.iikiri = list; write('data', d);
    }
    return {item: r.item};
  }

  function newId(prefix) { return prefix + env.now().toString(36) + Math.floor(env.random() * 1296).toString(36); }

  return {config: config, setConfig: setConfig, data: data, savedAt: savedAt, outbox: outbox,
          refresh: refresh, flush: flush, change: change, ai: ai, chat: chat, chase: chase, chaseSaved: chaseSaved, chaseSave: chaseSave, iikiri: iikiri, newId: newId};
}

if (typeof module !== 'undefined') module.exports = {createStore: createStore};
