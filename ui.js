(function () {
  'use strict';
  var S = window.Seep, HostLib = window.SeepHost;
  var app = document.getElementById('app');
  var TEAM = ['A', 'B'];
  var KIND_NAME = { capture: 'Capture', build: 'Build', cement: 'Cement', upgrade: 'Upgrade', throw: 'Throw' };

  var ui = { sess: null, host: null, es: null, view: null, lastSeq: 0, conn: 'offline', hostOnline: true,
    sel: null, floorSel: [], hints: [], msg: '', ips: [], screenMsg: '', noticeSeen: 0, noticeInit: false };

  var toastBox = document.createElement('div');
  toastBox.id = 'toasts';
  document.body.appendChild(toastBox);
  function showToast(text) {
    var d = document.createElement('div');
    d.className = 'toast';
    d.textContent = text;
    toastBox.appendChild(d);
    setTimeout(function () { d.classList.add('out'); setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, 400); }, 6000);
  }

  /* ---------- chat (kept outside #app so typing is never interrupted by game updates) ---------- */

  var chatEl = document.createElement('div');
  chatEl.id = 'chat';
  chatEl.className = 'chat hidden';
  chatEl.innerHTML = '<div class="chat-head"><b>Chat</b><button type="button" class="chat-x" aria-label="Close chat">\u00D7</button></div>' +
    '<div class="chat-msgs"></div><form class="chat-form"><input maxlength="200" placeholder="Type a message" autocomplete="off"><button class="btn sm" type="submit">Send</button></form>';
  document.body.appendChild(chatEl);
  var chatMsgs = chatEl.querySelector('.chat-msgs'), chatInput = chatEl.querySelector('input');

  function lastChatId(v) { return v && v.chat && v.chat.length ? v.chat[v.chat.length - 1].id : 0; }
  function unreadChat(v) {
    if (!v || !v.chat) return 0;
    return v.chat.filter(function (m) { return m.id > (ui.chatSeen || 0) && m.seat !== v.you.seat; }).length;
  }
  function updateChat(v) {
    var list = (v && v.chat) || [];
    chatMsgs.innerHTML = '';
    if (!list.length) {
      var e = document.createElement('div'); e.className = 'chat-empty'; e.textContent = 'No messages yet. Say hi!'; chatMsgs.appendChild(e);
    }
    list.forEach(function (m) {
      var d = document.createElement('div');
      d.className = 'm ' + (v.you && m.seat === v.you.seat ? 'me' : 'them');
      var b = document.createElement('b'); b.textContent = m.name;
      var t = document.createElement('span'); t.textContent = m.text;
      d.appendChild(b); d.appendChild(t); chatMsgs.appendChild(d);
    });
    chatMsgs.scrollTop = chatMsgs.scrollHeight;
    if (ui.chatOpen) ui.chatSeen = lastChatId(v);
  }
  function openChat() {
    ui.chatOpen = true; ui.chatSeen = lastChatId(ui.view);
    chatEl.classList.remove('hidden');
    updateChat(ui.view); render();
    setTimeout(function () { try { chatInput.focus(); } catch (e) { /* ignore */ } }, 50);
  }
  function closeChat() { ui.chatOpen = false; chatEl.classList.add('hidden'); render(); }
  chatEl.querySelector('.chat-x').addEventListener('click', closeChat);
  chatEl.querySelector('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var text = chatInput.value.trim();
    if (!text || !ui.sess) return;
    chatInput.value = '';
    dispatch({ type: 'chat', text: text });
  });

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function rndToken() {
    var a = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789', t = '';
    for (var i = 0; i < 20; i++) t += a.charAt(Math.floor(Math.random() * a.length));
    return t;
  }
  function rndCode() {
    var a = 'ABCDEFGHJKLMNPQRSTUVWXYZ', t = '';
    for (var i = 0; i < 4; i++) t += a.charAt(Math.floor(Math.random() * a.length));
    return t;
  }
  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  function save(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* ignore */ } }

  /* ---------- networking ---------- */

  function url(path, params) {
    return path + '?' + Object.keys(params).map(function (k) { return k + '=' + encodeURIComponent(params[k]); }).join('&');
  }
  function post(to, msg) {
    return fetch(url('/api/send', { room: ui.sess.room, token: ui.sess.token, to: to }), { method: 'POST', body: JSON.stringify(msg) })
      .catch(function () { ui.conn = 'reconnecting'; render(); });
  }

  function connect() {
    if (ui.es) ui.es.close();
    var s = ui.sess;
    var es = new EventSource(url('/api/events', { room: s.room, token: s.token }));
    ui.es = es;
    es.onopen = function () {
      ui.conn = 'online';
      if (s.host) { ui.host.setOnline(s.token, true); ui.host.handle(s.token, { type: 'hello', name: s.name }); broadcast(); }
      else post('h', { type: 'hello', name: s.name });
      render();
    };
    es.onerror = function () { ui.conn = 'reconnecting'; render(); };
    es.onmessage = function (e) {
      var m;
      try { m = JSON.parse(e.data); } catch (x) { return; }
      onServer(m);
    };
  }

  function onServer(m) {
    if (ui.sess.host) {
      if (m.type === 'presence') { ui.host.setOnline(m.token, m.online); broadcast(); }
      else if (m.type === 'from') {
        var res = ui.host.handle(m.token, m.msg);
        if (!res.ok) post(m.token, { type: 'error', text: res.error });
        broadcast();
      }
    } else {
      if (m.type === 'view') setView(m.view);
      else if (m.type === 'error') { ui.msg = m.text; render(); }
      else if (m.type === 'host-status') { ui.hostOnline = m.online; render(); }
    }
  }

  function broadcast() {
    var h = ui.host, me = ui.sess.token;
    h.tokens().forEach(function (t) {
      if (t === me) setView(h.viewFor(t));
      else post(t, { type: 'view', view: h.viewFor(t) });
    });
    save('seep-host-' + ui.sess.room, h.serialize());
  }

  function dispatch(msg) {
    ui.msg = '';
    if (ui.sess.host) {
      var res = ui.host.handle(ui.sess.token, msg);
      if (!res.ok) ui.msg = res.error;
      broadcast();
      render();
    } else post('h', msg);
  }

  function setView(v) {
    if (v.seq <= ui.lastSeq) return;
    ui.lastSeq = v.seq;
    var prev = ui.view;
    if (v.notices) {
      var maxId = ui.noticeSeen;
      v.notices.forEach(function (n) {
        if (n.id > ui.noticeSeen && ui.noticeInit) { showToast(n.text); playSound('notice'); }
        if (n.id > maxId) maxId = n.id;
      });
      ui.noticeSeen = maxId; ui.noticeInit = true;
    }
    if (prev && prev.round && v.round && !prev.round.bid && v.round.bid && v.round.phase === 'play') {
      showToast(((v.you.seat === v.round.bidder) ? 'You' : (v.seats[v.round.bidder] ? v.seats[v.round.bidder].name : 'Seat ' + v.round.bidder)) + (v.you.seat === v.round.bidder ? ' bid ' : ' bid ') + bidName(v.round.bid) + '.');
      playSound('notice');
    }
    var wasMine = prev && prev.round && prev.round.phase === 'play' && prev.round.current === prev.you.seat;
    // new chat from someone else
    var oldChatMax = prev ? lastChatId(prev) : lastChatId(v);
    if (v.chat && v.chat.some(function (m) { return m.id > oldChatMax && m.seat !== v.you.seat; })) playSound('chat');
    // a new chat message also pops up under its sender's name
    ui.bubbles = ui.bubbles || {};
    if (v.chat) {
      if (ui.bubbleSeen === undefined) ui.bubbleSeen = lastChatId(v);
      v.chat.forEach(function (m) {
        if (m.id <= ui.bubbleSeen) return;
        ui.bubbleSeen = m.id;
        ui.bubbles[m.seat] = { text: m.text.length > 90 ? m.text.slice(0, 88) + '\u2026' : m.text, until: Date.now() + 6500 };
        (function (seatNo, until) { setTimeout(function () { if (ui.bubbles[seatNo] && ui.bubbles[seatNo].until === until) { render(); } }, 6600); })(m.seat, ui.bubbles[m.seat].until);
      });
    }
    ui.view = v;
    updateChat(v);
    syncReminder(v);
    ui.timerBase = (v.timer && v.timer.active) ? { left: v.timer.left, at: Date.now(), secs: v.timer.secs, paused: v.timer.paused,
      mine: !!v.round && ((v.round.phase === 'bid' ? v.round.bidder : v.round.current) === v.you.seat) } : null;
    if (v.round) {
      var mine = v.round.phase === 'play' && v.round.current === v.you.seat;
      var bidNow = v.round.phase === 'bid' && v.round.bidder === v.you.seat;
      
      if ((mine && !wasMine) || (bidNow && !(prev && prev.round && prev.round.phase === 'bid'))) { playSound('turn'); pushNotify(); flashTurn(); }
      if (v.match && v.match.winner !== null && !(prev && prev.match && prev.match.winner !== null && prev.match.roundNo === v.match.roundNo)) {
        var me2 = v.you.seat;
        var iWon = me2 >= 0 && (v.mode === 'open2' ? me2 === v.match.winner : S.teamOf(me2) === v.match.winner);
        if (v.match.winner < 0 || me2 < 0) playSound('notice'); else playSound(iWon ? 'win' : 'lose');
      }
      var ids = {};
      myPlayable(v).forEach(function (c) { ids[c.id] = true; });
      if (ui.sel && !ids[ui.sel]) ui.sel = null;
      var fl = {};
      v.round.floor.loose.forEach(function (c) { fl[c.id] = true; });
      v.round.floor.houses.forEach(function (h) { fl[h.id] = true; });
      ui.floorSel = ui.floorSel.filter(function (id) { return fl[id]; });
      if (!mine) { ui.sel = null; ui.floorSel = []; }
    }
    render();
  }

  /* ---------- session ---------- */

  function startHostSession(name, mode) {
    var token = rndToken(), tries = 0;
    function attempt() {
      var code = rndCode();
      return fetch(url('/api/room', { code: code, token: token })).then(function (r) { return r.text(); }).then(function (t) {
        if (t === 'conflict' && tries++ < 10) return attempt();
        if (t !== 'ok') throw new Error('Could not create room');
        return code;
      });
    }
    attempt().then(function (code) {
      ui.sess = { token: token, name: name, room: code, host: true };
      save('seep-session', ui.sess);
      ui.host = HostLib.createHost(code, token, null, mode);
      ui.lastSeq = 0; ui.view = null;
      connect();
      loadIps();
    }).catch(function (e) { ui.screenMsg = e.message; render(); });
  }

  function joinSession(name, code) {
    code = (code || '').toUpperCase().trim();
    fetch(url('/api/check', { room: code })).then(function (r) {
      if (!r.ok) throw new Error('No game found with code ' + code + '. Check the code and that the host is running.');
      var old = load('seep-session');
      var token = old && old.room === code && !old.host ? old.token : rndToken();
      ui.sess = { token: token, name: name, room: code, host: false };
      save('seep-session', ui.sess);
      ui.lastSeq = 0; ui.view = null;
      connect();
    }).catch(function (e) { ui.screenMsg = e.message; render(); });
  }

  function resume() {
    var s = load('seep-session');
    if (!s) return false;
    ui.sess = s;
    if (s.host) {
      var saved = load('seep-host-' + s.room);
      ui.host = HostLib.createHost(s.room, s.token, saved);
      fetch(url('/api/room', { code: s.room, token: s.token })).then(function (r) { return r.text(); }).then(function (t) {
        if (t !== 'ok') throw new Error('room');
        connect(); loadIps();
      }).catch(function () { leave(); });
    } else connect();
    return true;
  }

  function leave() {
    if (ui.sess && !ui.sess.host) { try { post('h', { type: 'leave' }); } catch (e) { /* ignore */ } }
    ui.noticeSeen = 0; ui.noticeInit = false; ui.chatOpen = false; ui.chatSeen = 0; ui.bubbles = {}; ui.bubbleSeen = undefined;
    chatEl.classList.add('hidden'); chatMsgs.innerHTML = '';
    if (remindTimer) { clearInterval(remindTimer); remindTimer = null; }
    hidePop();
    document.title = 'Sweep';
    if (ui.es) ui.es.close();
    try { localStorage.removeItem('seep-session'); } catch (e) { /* ignore */ }
    ui.es = null; ui.sess = null; ui.host = null; ui.view = null; ui.lastSeq = 0; ui.sel = null; ui.floorSel = [];
    render();
  }

  function loadIps() {
    fetch('/api/info').then(function (r) { return r.json(); }).then(function (a) { ui.ips = a; render(); }).catch(function () { /* ignore */ });
  }

  /* ---------- rendering helpers ---------- */

  function cardHtml(c, cls, attrs) {
    var red = c.suit === 'H' || c.suit === 'D';
    var lbl = S.RANK_LABEL[c.rank], sym = S.SUIT_SYM[c.suit];
    var p = S.cardPoints(c);
    var corner = '<b>' + lbl + '</b><i>' + sym + '</i>';
    return '<div class="card ' + (red ? 'red ' : '') + (cls || '') + '" ' + (attrs || '') + '>' +
      '<span class="c tl">' + corner + '</span><span class="mid">' + sym + '</span><span class="c br">' + corner + '</span>' +
      (p ? '<span class="pt">' + p + '</span>' : '') + '</div>';
  }
  function fanStyle(i, n) {
    var mid = (n - 1) / 2, d = i - mid;
    return 'style="--r:' + (d * 2.2).toFixed(1) + 'deg;--y:' + (d * d * 0.35).toFixed(1) + 'px;z-index:' + i + '"';
  }
  function backHtml() { return '<div class="card back"></div>'; }

  function tn(v, t) { return v.mode === 'open2' ? sname(v, t) : 'Team ' + TEAM[t]; }
  function sname(v, s) { return v.seats[s] ? esc(v.seats[s].name) : (v.vacated && v.vacated[s] ? esc(v.vacated[s]) + ' (left)' : 'Seat ' + s); }
  function logText(v, line) {
    return esc(line).replace(/Seat (\d)/g, function (_, d) { return '<b>' + sname(v, Number(d)) + '</b>'; });
  }
  function initial(v, s) { return v.seats[s] && v.seats[s].name ? esc(v.seats[s].name.charAt(0).toUpperCase()) : '?'; }
  function avatar(v, s) {
    var o = v.seats[s];
    return '<div class="av ' + (o ? 't' + TEAM[S.teamOf(s)] : 'empty') + '">' + initial(v, s) +
      (o ? '<span class="on ' + (o.online ? 'ok' : '') + '"></span>' : '') + '</div>';
  }

  // Every card the player may play now: hand cards plus the face-up top card of each of their piles.
  function myPlayable(v) {
    var r = v.round, out = r.hand.slice();
    if (r.stacks && v.you.seat >= 0 && r.stacks[v.you.seat]) r.stacks[v.you.seat].forEach(function (s) { if (s.top) out.push(s.top); });
    return out;
  }

  // Face-down cards of a pile peek out behind the face-up top card (cascade).
  function cascade(k) {
    var h = '';
    for (var i = 1; i <= k; i++) h += '<span class="bk" style="--i:' + i + '"></span>';
    return h;
  }

  function stacksHtml(v, seat, mine, myTurn) {
    var st = v.round.stacks && v.round.stacks[seat];
    if (!st) return '';
    var h = '<div class="stacks' + (mine ? '' : ' opp') + '">' + st.map(function (s) {
      if (!s.count) return '<div class="stack empty"></div>';
      if (!s.top) {
        // piles are face-down until the bidder has made their first play (throw, capture or build)
        return '<div class="stack" style="--k:' + (s.count - 1) + '">' + cascade(s.count - 1) + backHtml() + '<span class="scnt">' + s.count + '</span></div>';
      }
      var can = mine && myTurn;
      return '<div class="stack" style="--k:' + (s.count - 1) + '">' + cascade(s.count - 1) +
        cardHtml(s.top, (can ? 'clickable ' : '') + (ui.sel === s.top.id ? 'sel' : ''), can ? 'data-card="' + s.top.id + '"' : '') +
        '<span class="scnt">' + s.count + '</span></div>';
    }).join('') + '</div>';
    return h;
  }

  function pseudo(v) {
    var r = v.round, hands = [[], [], [], []];
    if (v.you.seat >= 0) hands[v.you.seat] = myPlayable(v);
    return { mode: v.mode, phase: r.phase, current: r.current, turnCount: r.turnCount, bid: r.bid, floor: r.floor, hands: hands };
  }

  function buildMove(v, kind) {
    var loose = [], houses = [];
    ui.floorSel.forEach(function (id) { (id.indexOf('house') === 0 ? houses : loose).push(id); });
    if (kind === 'throw') { loose = []; houses = []; }
    return { seat: v.you.seat, cardId: ui.sel, kind: kind, looseIds: loose, houseIds: houses };
  }

  /* ---------- screens ---------- */

  function render() {
    // keep typed values on the home screen across re-renders
    if (!ui.sess) { app.innerHTML = homeHtml(); return; }
    var v = ui.view;
    if (!v) {
      app.innerHTML = '<div class="hero"><h1>SWEEP</h1><p>Connecting to game <b>' + esc(ui.sess.room) + '</b>... (' + esc(ui.conn) + ')</p><br><button class="btn ghost" data-leave>Cancel</button></div>';
      return;
    }
    var scroll = window.scrollY;
    app.innerHTML = (v.kind === 'lobby' ? lobbyHtml(v) : gameHtml(v)) + settingsModal();
    window.scrollTo(0, scroll);
    refreshPop();
    tickTimer();
  }

  /* ---------- display settings (per device) ---------- */

  ui.prefs = Object.assign({ ts: 100, cs: 100, zoom: 100, sound: true, flash: true, turnSign: true }, load('seep-prefs') || {});
  delete ui.prefs.vibrate; // vibration was removed from the game


  /* ---------- sound (a short tone per event; each player can switch it off) ---------- */

  var audioCtx = null, sndEl = null, sndUnlocked = false, sndCache = {};
  var SILENT = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQAAAAA=';

  // Short tones. They are built as small WAV files and played through an <audio> element, which keeps working on
  // iPhones even with the silent switch on (Web Audio is muted there). Web Audio is the fallback.
  var TUNES = {
    turn: [[660, .14], [880, .14], [1175, .24]], chat: [[740, .09], [988, .12]], notice: [[330, .14]],
    win: [[523, .12], [659, .12], [784, .12], [1047, .3]], lose: [[392, .18], [330, .18], [262, .35]],
    sweep: [[880, .08], [1109, .08], [1319, .2]], drop: [[300, .05]], tick: [[1500, .03]]
  };

  function makeWav(notes) {
    var rate = 22050, total = 0, i;
    notes.forEach(function (n) { total += n[1] * 0.9; });
    var samples = Math.ceil((total + 0.2) * rate), data = new Int16Array(samples), pos = 0;
    notes.forEach(function (n) {
      var len = Math.floor(n[1] * rate);
      for (i = 0; i < len && pos + i < samples; i++) {
        var tt = i / rate, env = Math.min(1, i / (0.01 * rate)) * Math.exp(-2.5 * tt / n[1]);
        data[pos + i] = Math.round(Math.sin(2 * Math.PI * n[0] * tt) * env * 0.75 * 32767);
      }
      pos += Math.floor(len * 0.9);
    });
    var buf = new ArrayBuffer(44 + samples * 2), dv = new DataView(buf);
    function ws(o, s) { for (var k = 0; k < s.length; k++) dv.setUint8(o + k, s.charCodeAt(k)); }
    ws(0, 'RIFF'); dv.setUint32(4, 36 + samples * 2, true); ws(8, 'WAVE'); ws(12, 'fmt ');
    dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true); dv.setUint32(24, rate, true);
    dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); ws(36, 'data'); dv.setUint32(40, samples * 2, true);
    for (i = 0; i < samples; i++) dv.setInt16(44 + i * 2, data[i], true);
    var bytes = new Uint8Array(buf), bin = '';
    for (i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return 'data:audio/wav;base64,' + btoa(bin);
  }

  function unlockAudio() {
    try {
      if (!sndUnlocked) {
        sndEl = sndEl || new Audio();
        sndEl.src = SILENT;
        var p = sndEl.play();
        if (p && p.then) p.then(function () { sndUnlocked = true; }).catch(function () { /* will retry on the next tap */ });
        else sndUnlocked = true;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (AC) {
        if (!audioCtx) audioCtx = new AC();
        if (audioCtx.state === 'suspended') audioCtx.resume();
      }
    } catch (e) { /* ignore */ }
  }
  ['pointerdown', 'keydown', 'touchstart', 'click'].forEach(function (ev) { document.addEventListener(ev, unlockAudio, { passive: true }); });

  function beepFallback(kind) {
    try {
      if (!audioCtx) return;
      var t = audioCtx.currentTime + 0.02;
      (TUNES[kind] || []).forEach(function (n) {
        var o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = 'sine'; o.frequency.value = n[0];
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(0.4, t + 0.02);
        g.gain.exponentialRampToValueAtTime(0.0001, t + n[1]);
        o.connect(g); g.connect(audioCtx.destination);
        o.start(t); o.stop(t + n[1] + 0.02);
        t += n[1] * 0.9;
      });
    } catch (e) { /* ignore */ }
  }

  function playSound(kind, force) {
    if (!ui.prefs.sound && !force) return;
    try {
      if (!TUNES[kind]) return;
      if (!sndCache[kind]) sndCache[kind] = makeWav(TUNES[kind]);
      sndEl = sndEl || new Audio();
      sndEl.src = sndCache[kind];
      sndEl.volume = 1;
      var p = sndEl.play();
      if (p && p.catch) p.catch(function () { beepFallback(kind); });
    } catch (e) { beepFallback(kind); }
  }

  /* ---------- "your turn" reminder: a chime when it becomes your turn, then again every 15 seconds until you play ---------- */

  var remindTimer = null;
  function isMyAction(v) {
    return !!(v && v.round && v.match && v.match.winner === null && v.you.seat >= 0 &&
      ((v.round.phase === 'play' && v.round.current === v.you.seat) || (v.round.phase === 'bid' && v.round.bidder === v.you.seat)));
  }
  function pushNotify() {
    try {
      if (ui.prefs.sound && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
        new Notification('Sweep', { body: 'It is your turn', tag: 'sweep-turn' });
      }
    } catch (e) { /* ignore */ }
  }
  function syncReminder(v) {
    if (isMyAction(v)) {
      document.title = '\uD83D\uDD14 Your turn \u2013 Sweep';
      if (!remindTimer) {
        remindTimer = setInterval(function () {
          if (!isMyAction(ui.view)) { clearInterval(remindTimer); remindTimer = null; return; }
          playSound('turn');
          pushNotify();
        }, 15000);
      }
    } else {
      if (remindTimer) { clearInterval(remindTimer); remindTimer = null; }
      document.title = 'Sweep';
    }
  }

  function applyPrefs() {
    var d = document.documentElement;
    var z = (ui.prefs.zoom || 100) / 100; // zoom scales the text and the cards together
    d.style.setProperty('--ts', (ui.prefs.ts / 100) * z);
    d.style.setProperty('--cs', (ui.prefs.cs / 100) * z);
  }
  applyPrefs();

  function settingsHtml() {
    return '<h3>Settings</h3><p>These only change your own device.</p>' +
      '<label class="switch"><input type="checkbox" data-sound' + (ui.prefs.sound ? ' checked' : '') + '><span class="knob"></span><span>Sound notifications</span></label>' +
      '<label class="switch"><input type="checkbox" data-turnsign' + (ui.prefs.turnSign ? ' checked' : '') + '><span class="knob"></span><span>Show the "Your turn" sign</span></label>' +
      '<label class="switch"><input type="checkbox" data-flash' + (ui.prefs.flash ? ' checked' : '') + '><span class="knob"></span><span>Flash the table on my turn</span></label>' +

      '<div class="field"><label>Zoom (text and cards together) <b data-prefval="zoom">' + ui.prefs.zoom + '%</b></label><input type="range" min="50" max="170" step="5" value="' + ui.prefs.zoom + '" data-pref="zoom"></div>' +
      '<div class="field"><label>Text size <b data-prefval="ts">' + ui.prefs.ts + '%</b></label><input type="range" min="80" max="160" step="5" value="' + ui.prefs.ts + '" data-pref="ts"></div>' +
      '<div class="field"><label>Card size <b data-prefval="cs">' + ui.prefs.cs + '%</b></label><input type="range" min="70" max="160" step="5" value="' + ui.prefs.cs + '" data-pref="cs"></div>' +
      '<div class="prefprev">' + cardHtml({ id: 'QH', suit: 'H', rank: 12 }, '') + cardHtml({ id: 'KS', suit: 'S', rank: 13 }, '') + '<span class="sample">Sample text</span></div>';
  }

  var RANK_NAME = { 9: 'a 9', 10: 'a 10', 11: 'a Jack (J)', 12: 'a Queen (Q)', 13: 'a King (K)' };
  function bidName(rank) { return RANK_NAME[rank] || ('a ' + S.RANK_LABEL[rank]); }

  // Score visibility: the host decides; other players can ask and the host answers.
  function scoreControlsHtml() {
    var v = ui.view;
    if (!v || !v.score) return '';
    if (!v.you.host) {
      return '<h3 style="margin-top:14px">Score during the game</h3><p>' + (v.score.visible ? 'You can see the score.' : (v.score.requested ? 'Hidden. You asked the host to show it.' : 'Hidden by the host. You can ask the host to show it on the scoreboard.')) + '</p>';
    }
    return '<h3 style="margin-top:14px">Score during the game <small>(host only)</small></h3><p>Turn this off to hide the running score from everyone, including you. Players can ask you to show it, and you can approve each request. Everyone sees the score when the game ends.</p>' +
      '<label class="switch"><input type="checkbox" data-showscore' + (v.score.setting ? ' checked' : '') + '><span class="knob"></span><span>Show the score during the game</span></label>';
  }

  // The host approves or declines a player's request to see the score.
  function scoreRequestModal(v) {
    if (!v.you.host || !v.scoreReqs || !v.scoreReqs.length) return '';
    var q = v.scoreReqs[0];
    return '<div class="modal"><div class="box"><h3>Show the score?</h3><p><b>' + esc(q.name) + '</b> asks to see the score during the game.</p>' +
      '<div class="row" style="justify-content:center"><button class="btn" data-scoreans="' + q.seat + ':1">Allow</button><button class="btn ghost" data-scoreans="' + q.seat + ':0">Deny</button></div></div></div>';
  }

  // Turn timer: only the host can change it; everybody sees whether it is on.
  function timerControlsHtml() {
    var v = ui.view;
    if (!v) return '';
    var t = v.timer || { on: false, secs: 45 };
    if (!v.you.host) {
      return '<h3 style="margin-top:14px">Turn timer</h3><p>' + (t.on ? 'On: ' + t.secs + ' seconds per turn. When time runs out, the game plays a move for that player.' : 'Off. Only the host can turn it on.') + '</p>';
    }
    return '<h3 style="margin-top:14px">Turn timer <small>(host only)</small></h3><p>When time runs out, the game plays a move for that player. It pauses while a seat is empty or a reset vote is open.</p>' +
      '<label class="switch"><input type="checkbox" data-timer' + (t.on ? ' checked' : '') + '><span class="knob"></span><span>Enable turn timer</span></label>' +
      '<div class="secs">' + [20, 30, 45, 60, 90, 120].map(function (s) {
        return '<button class="chip' + (t.secs === s ? ' on' : '') + '" data-timersecs="' + s + '">' + s + 's</button>';
      }).join('') + '</div>';
  }

  function timerHtml(v) {
    var t = v.timer;
    if (!t || !t.active) return '';
    var who = v.round.phase === 'bid' ? v.round.bidder : v.round.current, mine = who === v.you.seat;
    return '<div class="timer' + (mine ? ' mine' : '') + '"><span class="twho">' + (mine ? 'Your time' : sname(v, who) + ' has') + '</span>' +
      '<div class="tbar"><i></i></div><span class="tnum">&nbsp;</span></div>';
  }

  var lastTickSec = -1;
  function tickTimer() {
    var els = document.querySelectorAll('.timer'), b = ui.timerBase;
    if (!els.length || !b) return;
    var left = b.paused ? b.left : Math.max(0, b.left - (Date.now() - b.at));
    var pct = Math.max(0, Math.min(100, left / (b.secs * 1000) * 100)), secs = Math.ceil(left / 1000);
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      el.classList.toggle('low', left <= 10000);
      el.classList.toggle('paused', !!b.paused);
      el.querySelector('i').style.width = pct + '%';
      el.querySelector('.tnum').textContent = b.paused ? '\u23F8' : (Math.floor(secs / 60) + ':' + ('0' + (secs % 60)).slice(-2));
    }
    // last five seconds of YOUR turn: a quiet tick each second
    if (!b.paused && b.mine && left > 0 && left <= 5000 && secs !== lastTickSec) { lastTickSec = secs; playSound('tick'); }
  }
  setInterval(tickTimer, 250);

  // The host's page runs the clock: when time runs out it plays for the player and tells everyone.
  setInterval(function () {
    if (ui.sess && ui.sess.host && ui.host && ui.view && ui.view.kind === 'game') {
      if (ui.host.tick()) broadcast();
    }
  }, 500);

  // A bright flash across the screen the moment it becomes your turn.
  function flashTurn() {
    if (!ui.prefs.flash) return;
    var f = document.createElement('div');
    f.className = 'turnflash';
    document.body.appendChild(f);
    setTimeout(function () { if (f.parentNode) f.parentNode.removeChild(f); }, 1200);
  }

  function settingsModal() {
    if (!ui.showSettings) return '';
    return '<div class="modal" data-closeset><div class="box">' + settingsHtml() + timerControlsHtml() + scoreControlsHtml() + '<br><button class="btn" data-closeset>Done</button></div></div>';
  }

  function homeHtml() {
    var name = load('seep-name') || '';
    var room = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
    return '<div class="hero"><div class="suits">\u2660 \u2665 \u2666 \u2663</div><h1>SWEEP</h1>' +
      '<p>The classic four-player partnership card game. Everyone plays from their own phone.</p></div>' +
      '<div class="card-panel"><div class="field"><label>Your name</label><input id="name" maxlength="16" value="' + esc(name) + '" placeholder="Enter your name" autocomplete="off"></div>' +
      '<div class="err">' + esc(ui.screenMsg) + '</div></div>' +
      '<div class="card-panel">' + settingsHtml() + '</div>' +
      '<div class="card-panel"><h3>Host a game</h3><p>Start a table and share the code. Keep this page open while you play.</p>' +
      '<div class="modes"><button class="mode" data-create="seep4"><b>4-Player Sweep</b></button>' +
      '<button class="mode" data-create="open2"><b>2-Player Open Sweep</b></button></div></div>' +
      '<div class="card-panel"><h3>Join a game</h3><p>Enter the 4-letter code from your host.</p>' +
      '<div class="joinrow"><input id="code" maxlength="4" value="' + esc(room) + '" placeholder="CODE" autocomplete="off"><button class="btn lg" data-join>Join</button></div></div>';
  }

  function topbar(v) {
    var conn = ui.sess.host ? ui.conn : (ui.conn === 'online' && !ui.hostOnline ? 'host offline' : ui.conn);
    return '<div class="topbar"><span class="brand">SWEEP</span><span class="pill hide-sm">' + (v.mode === 'open2' ? 'Open 2P' : '4P') + '</span><span class="pill">Table <b>' + esc(v.code) + '</b></span>' +
      '<span class="pill"><span class="dot ' + (conn === 'online' ? 'ok' : 'bad') + '"></span>' + (conn === 'online' ? '<span class="hide-sm">online</span>' : esc(conn)) + '</span><span class="spacer"></span>' +
      '<button class="btn ghost sm ico" data-chat title="Chat">\uD83D\uDCAC' + (unreadChat(v) ? '<span class="badge">' + unreadChat(v) + '</span>' : '') + '</button>' +
      '<button class="btn ghost sm ico" data-zoom="-1" title="Zoom out: see more at once" aria-label="Zoom out">\u2212</button>' +
      '<button class="btn ghost sm ico" data-zoom="1" title="Zoom in: bigger text and cards" aria-label="Zoom in">+</button>' +
      '<button class="btn ghost sm ico" data-settings title="Settings: sound, text size, card size">\u2699</button>' +
      (v.kind === 'game' && v.you.seat >= 0 ? '<button class="btn ghost sm" data-reset title="Ask everyone to reset the game">Reset</button>' : '') +
      '<button class="btn ghost sm" data-leave>Leave</button></div>';
  }

  function lobbyHtml(v) {
    var h = topbar(v);
    h += '<div class="card-panel"><div class="codebox"><div class="lbl">Game code</div><div class="code">' + esc(v.code) + '</div></div>';
    if (v.you.host) {
      var local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
      var port = location.port ? ':' + location.port : '';
      var bases = local ? (ui.ips.length ? ui.ips : [location.hostname]).map(function (ip) { return 'http://' + ip + port; }) : [location.origin];
      h += '<p class="note" style="text-align:center">' + (local ? 'Players open one of these links on their phones (same Wi-Fi):' : 'Share this link with the other players:') + '</p>' +
        bases.map(function (b) { return '<div class="link">' + esc(b) + '/?room=' + esc(v.code) + '</div>'; }).join('');
    } else h += '<p class="note" style="text-align:center">You are in. Pick a seat.</p>';
    h += '</div><div class="card-panel"><h3>Choose your seat</h3><p>' + (v.mode === 'open2' ? 'Two players head to head. Seat 0 bids first.' : (v.you.seat >= 0 ? 'You are at the bottom and your partner sits straight across from you. The table is shown the way you will see it in the game. ' : 'Partners sit across from each other: seat 0 faces seat 2 (Team A) and seat 1 faces seat 3 (Team B). Pick your seat and the table turns so you are at the bottom. ') + 'Turns go counter-clockwise: 0 &rarr; 1 &rarr; 2 &rarr; 3.') + '</p><div class="' + (v.mode === 'open2' ? 'seatgrid' : 'seatring') + '">';
    for (var s = 0; s < v.n; s++) {
      var o = v.seats[s], mine = v.you.seat === s;
      h += '<button class="seatbtn t' + TEAM[S.teamOf(s)] + (mine ? ' mine' : '') + (o ? '' : ' empty') + '" ' + (v.mode === 'open2' ? '' : 'style="grid-area:p' + ((s - (v.you.seat >= 0 ? v.you.seat : 0) + 4) % 4) + '"') + ' data-sit="' + s + '"' + (o && !mine ? ' disabled' : '') + '>' +
        (mine ? '<span class="you">YOU</span>' : (v.mode !== 'open2' && v.you.seat >= 0 && s === (v.you.seat + 2) % 4 ? '<span class="you partner">PARTNER</span>' : '')) + avatar(v, s) + '<div class="team">Seat ' + s + (v.mode === 'open2' ? '' : ' &middot; Team ' + TEAM[S.teamOf(s)]) + '</div>' +
        '<span class="nm">' + (o ? esc(o.name) + (o.online ? '' : ' (offline)') : 'Tap to sit') + '</span></button>';
    }
    if (v.mode !== 'open2') h += '<div class="ringfelt" style="grid-area:felt"><span>Table</span><small>Team A: seats 0 &amp; 2<br>Team B: seats 1 &amp; 3</small></div>';
    h += '</div>';
    var full = v.seats.every(Boolean);
    if (v.you.host) h += '<button class="btn lg" data-start style="width:100%"' + (full ? '' : ' disabled') + '>Start game</button>' + (full ? '' : '<p class="note" style="text-align:center">Waiting for all ' + v.n + ' seats to be filled</p>');
    else h += '<p class="note" style="text-align:center">Waiting for the host to start...</p>';
    return h + '<div class="err">' + esc(ui.msg) + '</div></div>' + '<div class="card-panel">' + timerControlsHtml() + scoreControlsHtml() + '</div>';
  }

  function gameHtml(v) {
    var r = v.round, me = v.you.seat, base = me >= 0 ? me : 0;
    var h = topbar(v);
    h += alertsHtml(v);
    h += resetVoteHtml(v);
    var hidden = !v.score.visible;
    var sc = hidden ? [0, 0] : (r.phase !== 'over' ? [r.piles[0].points + r.seeps[0], r.piles[1].points + r.seeps[1]] : v.match.scores.slice());
    var lead = sc[0] - sc[1];
    var pct = Math.min(Math.abs(lead), 100) / 2;
    var open2 = v.mode === 'open2';
    var tag = function (t) { return me >= 0 && S.teamOf(me) === t ? ' (you)' : ''; };
    h += '<div class="scoreboard' + (hidden ? ' hiddenscore' : '') + '"><div class="team A"><span>' + tn(v, 0) + tag(0) + '</span><b>' + (hidden ? '?' : sc[0]) + '</b><small>' + v.match.wins[0] + ' won</small></div>' +
      '<div><div class="leadbar"><div class="mid"></div>' + (!hidden && lead > 0 ? '<div class="fill A" style="width:' + pct + '%"></div>' : '') + (!hidden && lead < 0 ? '<div class="fill B" style="width:' + pct + '%"></div>' : '') + '</div>' +
      '<span class="leadtxt">' + (hidden ? 'The score is hidden until the game ends' : (lead === 0 ? 'Tied' : tn(v, lead > 0 ? 0 : 1) + ' +' + Math.abs(lead)) + ' &middot; one deal, highest total wins') + '</span>' +
      (hidden && v.score.canRequest ? '<div style="text-align:center;margin-top:6px"><button class="btn sm ghost" data-scorereq>Ask the host to show it</button></div>' : '') +
      (hidden && v.you.host ? '<div style="text-align:center;margin-top:6px"><button class="btn sm ghost" data-showscorenow>Show the score to everyone</button></div>' : '') +
      (hidden && v.score.requested ? '<div class="leadtxt" style="margin-top:4px">Request sent. Waiting for the host.</div>' : '') + '</div>' +
      '<div class="team B"><span>' + tn(v, 1) + tag(1) + '</span><b>' + (hidden ? '?' : sc[1]) + '</b><small>' + v.match.wins[1] + ' won</small></div></div>';
    h += '<div class="meta">Round <b>' + v.match.roundNo + '</b>' +
      (r.bid ? ' &middot; <b>' + sname(v, r.bidder) + '</b> bid <b>' + S.RANK_LABEL[r.bid] + '</b>' : '') + '</div>';
    h += scoreRequestModal(v);
    if (v.match.winner !== null) h += summaryHtml(v);
    h += houseViewer(v);

    var myTurn = r.phase === 'play' && r.current === me;
    if (open2) {
      // two players: the opponent sits across the table, you sit at the near edge
      h += '<div class="opps two open">' + seatHtml(v, (base + 1) % 2, base, 'top') + '</div>';
      if (r.stacks) h += '<div class="oppstacks">' + stacksHtml(v, (base + 1) % 2, false, false) + '</div>';
      h += tableHtml(v, myTurn);
    } else {
      // four players: everybody sits around the table, your partner straight across
      h += '<div class="ring4">' + seatHtml(v, (base + 2) % 4, base, 'top') + seatHtml(v, (base + 3) % 4, base, 'left compact') +
        '<div class="rc">' + tableHtml(v, myTurn) + '</div>' + seatHtml(v, (base + 1) % 4, base, 'right compact') +
        (me >= 0 ? '<div class="meCell">' + mePillHtml(v) + '</div>' : '') + '</div>';
    }    if (open2 && r.stacks && me >= 0) h += '<div class="mystacks">' + stacksHtml(v, me, true, myTurn) + '</div>';
    h += handHtml(v, myTurn);
    var pileLine = function (i) {
      return '<b>' + r.piles[i].count + '</b> cards' + (r.piles[i].points === null ? '' : ' &middot; <b>' + r.piles[i].points + '</b> pts &middot; sweep <b>' + r.seeps[i] + '</b>');
    };
    h += '<div class="piles"><div class="pile A"><div class="t">' + tn(v, 0) + ' pile</div>' + pileLine(0) + '</div>' +
      '<div class="pile B"><div class="t">' + tn(v, 1) + ' pile</div>' + pileLine(1) + '</div></div>';    return h;
  }

  // Resetting needs every player to agree.
  function resetVoteHtml(v) {
    if (!v.reset) return '';
    var me = v.you.seat, vr = v.reset, who = sname(v, vr.by), count = vr.yes.length + ' of ' + vr.needed + ' agreed';
    if (me < 0) return '<div class="alert"><b>' + who + '</b> asked to reset the game (' + count + ').</div>';
    if (vr.yes.indexOf(me) < 0) {
      return '<div class="modal"><div class="box"><h3>Reset the game?</h3><p><b>' + who + '</b> wants to throw away this deal and start a fresh one. Everyone has to agree.</p>' +
        '<p class="note">' + count + '</p><div class="row" style="justify-content:center"><button class="btn" data-vote="1">Agree</button><button class="btn ghost" data-vote="0">Decline</button></div></div></div>';
    }
    return '<div class="alert"><b>Reset requested</b> (' + count + '). Waiting for the other players.' +
      (vr.by === me ? ' <button class="btn sm ghost" data-votecancel>Cancel request</button>' : '') + '</div>';
  }

  function alertsHtml(v) {
    var h = '';
    for (var s = 0; s < v.n; s++) {
      var o = v.seats[s];
      if (!o) {
        h += '<div class="alert"><b>' + (v.vacated && v.vacated[s] ? esc(v.vacated[s]) + ' left the game.' : 'Seat ' + s + ' is empty.') + '</b> The game is paused until someone takes the seat.' +
          (v.you.seat < 0 ? ' <button class="btn sm" data-sit="' + s + '">Take Seat ' + s + '</button>' : '') + '</div>';
      } else if (!o.online) {
        h += '<div class="alert"><b>' + esc(o.name) + ' lost connection.</b> Waiting for them to reconnect.</div>';
      }
    }
    return h;
  }

  function seatHtml(v, s, base, pos) {
    var r = v.round;
    var rel = v.mode !== 'open2' && s === (base + 2) % 4 ? 'Partner' : 'Opponent';
    return '<div class="pl ' + (pos || 'top') + (r.phase === 'play' && r.current === s ? ' active' : '') + '">' + bubbleHtml(s) +
      '<div class="tags">' + (s === r.dealer ? '<span class="tg d">D</span>' : '') + (s === r.bidder ? '<span class="tg b">BID</span>' : '') + '</div>' +
      avatar(v, s) + '<div class="nm">' + sname(v, s) + '</div><div class="rl">' + rel + '</div>' +
      '<div class="cnt">' + miniBacks(v.mode === 'open2' ? r.handOnlyCounts[s] : r.handCounts[s], v.mode === 'open2') + '</div></div>';
  }

  // Your own seat at the near edge of the table.
  function mePillHtml(v) {
    var me = v.you.seat, r = v.round;
    return '<div class="pl me' + (r.phase === 'play' && r.current === me ? ' active' : '') + '">' + avatar(v, me) +
      '<div class="who"><span class="nm">' + sname(v, me) + '</span><span class="rl">You' + (v.mode === 'open2' ? '' : ' &middot; Team ' + TEAM[S.teamOf(me)]) + '</span></div>' +
      '<span class="tags">' + (me === r.dealer ? '<span class="tg d">D</span>' : '') + (me === r.bidder ? '<span class="tg b">BID</span>' : '') + '</span></div>';
  }

  // A chat message pops up under the sender's name for a few seconds.
  function bubbleHtml(seat) {
    var b = ui.bubbles && ui.bubbles[seat];
    if (!b || Date.now() > b.until) return '';
    return '<div class="bubble" role="status">' + esc(b.text) + '</div>';
  }

  // The opponent's hidden cards, drawn as a small fan of card backs (one per card).
  function miniBacks(n, secret) {
    if (!n) return '<span class="nocards">' + (secret ? 'no secret cards left' : 'no cards left') + '</span>';
    var h = '<span class="backs" title="' + n + (secret ? ' secret card' : ' card') + (n === 1 ? '' : 's') + '" aria-label="' + n + ' hidden cards" style="--step:' + (n > 1 ? Math.min(9, 84 / (n - 1)) : 9).toFixed(1) + 'px">';
    var mid = (n - 1) / 2;
    for (var i = 0; i < n; i++) h += '<span class="mini-back" style="--r:' + ((i - mid) * 6).toFixed(1) + 'deg"></span>';
    return h + '</span>';
  }

  function statusHtml(v, myTurn) {
    var r = v.round;
    if (!ui.prefs.turnSign && isMyAction(v)) return '';
    if (r.phase === 'bid') return r.bidder === v.you.seat ? '<span class="s mine">You are the bidder</span>' : '<span class="s">' + sname(v, r.bidder) + ' is bidding...</span>';
    if (r.phase === 'play') return myTurn ? '<span class="s mine">Your turn</span>' : '<span class="s">Waiting for ' + sname(v, r.current) + '</span>';
    return '<span class="s">Round over</span>';
  }

  function tableHtml(v, myTurn) {
    var r = v.round;
    var hint = {};
    var sc = myTurn ? myPlayable(v).filter(function (c) { return c.id === ui.sel; })[0] : null;
    function mark(id, cls) { if ((hint[id] || '').indexOf(cls) < 0) hint[id] = (hint[id] || '') + ' ' + cls; }
    if (sc) {
      S.enumerateMoves(pseudo(v), v.you.seat, sc.id).forEach(function (m) {
        if (m.kind === 'throw') return;
        var cls = m.kind === 'capture' ? 'hint-cap' : (m.kind === 'cement' ? 'hint-cement' : 'hint-build');
        m.looseIds.concat(m.houseIds).forEach(function (id) { mark(id, cls); });
      });
    }
    var last = r.log.length ? r.log[r.log.length - 1] : '';
    var h = '<div class="table' + (isMyAction(v) && ui.prefs.flash ? ' myturn' : '') + (isMyAction(v) ? ' mine' : '') + '">' + (r.floorRevealed && r.turnCount > 0 ? '<div class="ticker">' + logText(v, last) + '</div>' : '') +
      '<div class="status">' + statusHtml(v, myTurn) + '</div>' + timerHtml(v) +
      (r.bid && r.turnCount === 0 ? '<div class="bidbanner">\uD83C\uDCCF <b>' + sname(v, r.bidder) + '</b> bid <b>' + esc(bidName(r.bid)) + '</b><small>The first play is a card of that value, or a house of ' + S.RANK_LABEL[r.bid] + '</small></div>' : '');
    if (!r.floorRevealed) {
      h += '<div class="zone"><h4>Floor &middot; face down</h4><div class="row">';
      for (var i = 0; i < r.hiddenFloorCount; i++) h += backHtml();
      return h + '</div></div><div class="ticker" style="position:static;max-width:none;text-align:center;margin-top:8px">Cards turn face-up when the bidder announces a bid.</div></div>';
    }
    var click = sc ? 'clickable ' : '';
    // one row for everything on the table: loose cards first, then house piles
    var items = r.floor.loose.map(function (c) {
      return cardHtml(c, click + (ui.floorSel.indexOf(c.id) >= 0 ? 'fsel ' : '') + (hint[c.id] || ''), 'data-floor="' + c.id + '"');
    }).concat(r.floor.houses.map(function (x) {
      var cls = (x.cemented ? 'locked ' : '') + (sc ? 'clickable ' : '') + (ui.floorSel.indexOf(x.id) >= 0 ? 'fsel ' : '') + (hint[x.id] || '');
      var hp = S.sumPoints(x.cards);
      return '<div class="hp" data-floor="' + x.id + '"><div class="hpts' + (hp ? ' has' : '') + '">' + hp + ' pt' + (hp === 1 ? '' : 's') + '</div><div class="face ' + cls + '"><b>' + x.value + '</b>' + (x.cemented ? '<span class="lk">\uD83D\uDD12</span>' : '') +
        '<span class="hcnt">' + x.cards.length + '</span></div></div>';
    }));
    h += '<div class="zone"><div class="row board">' + (items.length ? items.join('') : '<span class="empty-note">The table is clear</span>') + '</div></div>';
    if (sc) h += '<div class="legend"><span><i style="background:#ffd84a"></i>capture</span><span><i style="background:#46e39b"></i>build / upgrade</span><span><i style="background:#4aa8ff"></i>selected</span></div>';
    return h + '</div>';
  }

  function handHtml(v, myTurn) {
    var r = v.round, me = v.you.seat;
    if (me < 0) return '<div class="handwrap"><p class="tip">You are watching this game.</p></div>';
    var hand = r.hand.slice().sort(function (a, b) { return a.suit === b.suit ? a.rank - b.rank : S.SUITS.indexOf(a.suit) - S.SUITS.indexOf(b.suit); });
    var h = '<div class="handwrap">' + bubbleHtml(me).replace('class="bubble"', 'class="bubble mine"') + '<h4><span>Your hand</span><span>' + hand.length + (hand.length === 1 ? ' card' : ' cards') + '</span></h4>';
    if (r.phase === 'bid') {
      if (r.bidder !== me) {
        if (hand.length) return h + '<div class="hand" style="--n:' + hand.length + '">' + hand.map(function (c, i) { return cardHtml(c, 'fan', fanStyle(i, hand.length)); }).join('') + '</div><p class="tip">Waiting for ' + sname(v, r.bidder) + ' to bid.</p></div>';
        return h + '<p class="tip">The bidder is choosing a bid.</p></div>';
      }
      h += '<div class="hand" style="--n:' + hand.length + '">' + hand.map(function (c, i) { return c.rank >= 9 ? cardHtml(c, 'fan clickable', 'data-bid="' + c.rank + '" ' + fanStyle(i, hand.length)) : cardHtml(c, 'fan disabled', fanStyle(i, hand.length)); }).join('') + '</div>' +
        '<p class="tip">' + 'Floor is face-down. ' + 'Tap a card of 9 or higher to announce its value as your bid. You must then play a card of that value first.</p>' +
        '<div class="msg">' + esc(ui.msg) + '</div></div>';
      return h;
    }
    h += '<div class="hand" style="--n:' + hand.length + '">' + hand.map(function (c, i) {
      var can = myTurn;
      return cardHtml(c, 'fan ' + (can ? 'clickable ' : (myTurn ? 'disabled ' : '')) + (ui.sel === c.id ? 'sel' : ''), (can ? 'data-card="' + c.id + '" ' : '') + fanStyle(i, hand.length));
    }).join('') + '</div>';
    if (!myTurn) return h + '</div>';
    if (r.turnCount === 0) h += '<p class="tip">First play: play a card of your bid value (' + S.RANK_LABEL[r.bid] + '), or use any other card to build a house of ' + S.RANK_LABEL[r.bid] + '.</p>';
    var sel = myPlayable(v).filter(function (c) { return c.id === ui.sel; })[0];
    if (!sel) return h + '<p class="tip">Tap a card to play it. Matching captures and builds light up on the table.</p><div class="msg">' + esc(ui.msg) + '</div></div>';
    h += '</div>';
    var ps = pseudo(v);
    h += '<div class="tray"><div class="ttl">Playing <b>' + S.cardLabel(sel) + '</b> &middot; tap table cards to select them, then choose:</div><div class="acts">';
    var all = S.enumerateMoves(ps, me, sel.id), avail = {};
    all.forEach(function (m) { avail[m.kind] = true; });
    // only offer the actions this card can actually do (for example just Capture and Build)
    ['capture', 'build', 'upgrade', 'throw'].forEach(function (k) {
      if (!avail[k]) return;
      var res = S.validateMove(ps, buildMove(v, k));
      h += '<button class="btn a-' + k + '" data-act="' + k + '"' + (res.ok ? '' : ' disabled title="' + esc(res.error) + '"') + '>' + KIND_NAME[k] + '</button>';
    });
    h += '<button class="btn ghost" data-clear>Clear</button></div>';
    ui.hints = all.filter(function (m) { return m.kind !== 'throw'; });
    if (ui.hints.length) {
      h += '<div class="chips">' + ui.hints.slice(0, 40).map(function (m, i) {
        return '<button class="chip k-' + m.kind + '" data-hint="' + i + '">' + esc(S.describeMove(ps, Object.assign({ seat: me }, m))) + '</button>';
      }).join('') + '</div>';
    } else h += '<div class="ttl" style="margin-top:8px">No captures or builds for this card. You can throw it.</div>';
    return h + '<div class="msg">' + esc(ui.msg) + '</div></div>';
  }

  // Tap a house pile (or its magnifier) to see every card inside it.
  function houseViewer(v) {
    if (!ui.viewHouse || !v.round || !v.round.floor) return '';
    var x = v.round.floor.houses.filter(function (hh) { return hh.id === ui.viewHouse; })[0];
    if (!x) { ui.viewHouse = null; return ''; }
    return '<div class="modal" data-closeview><div class="box"><h3>' + (x.cemented ? '\uD83D\uDD12 Locked House: ' : 'House: ') + x.value + '</h3><p>' + x.cards.length + ' cards' +
      (x.cemented ? '. Only a card of value ' + x.value + ' can capture this pile.' : '.') + '</p><div class="row" style="justify-content:center">' +
      x.cards.map(function (c) { return cardHtml(c, ''); }).join('') + '</div><br><button class="btn" data-closeview>Close</button></div></div>';
  }

  // End of game: which player picked up which cards (scoring cards are outlined in gold).
  function capturesHtml(v) {
    var caps = v.round.captures;
    if (!caps) return '';
    var h = '<div class="caps"><div class="stklbl" style="text-align:left">Who picked up what</div>';
    for (var s = 0; s < caps.length; s++) {
      var cs = caps[s], pts = S.sumPoints(cs);
      h += '<details class="capdet"><summary><b>' + sname(v, s) + '</b>' + (v.mode === 'open2' ? '' : ' (Team ' + TEAM[S.teamOf(s)] + ')') +
        ' &middot; ' + cs.length + ' cards &middot; <b>' + pts + '</b> pts</summary><div class="row" style="justify-content:flex-start;margin-top:8px">' +
        (cs.length ? cs.map(function (c) { return cardHtml(c, 'mini' + (S.cardPoints(c) ? ' scoring' : '')); }).join('') : '<span class="empty-note">Nothing picked up</span>') +
        '</div></details>';
    }
    return h + '</div>';
  }

  // Falling confetti for the winners, slow grey rain for the losers (fixed positions so re-renders look steady).
  function endFx(kind) {
    if (kind === 'draw') return '';
    var colors = ['#f6dc8e', '#3fd6c3', '#ff6b8b', '#8cf0bf', '#ffb77a', '#9ab8ff'];
    var n = kind === 'win' ? 48 : 30, h = '<div class="fx ' + kind + '" aria-hidden="true">';
    for (var i = 0; i < n; i++) {
      var left = (i * 37) % 100, delay = ((i * 53) % 30) / 10, dur = kind === 'win' ? 2.6 + ((i * 17) % 20) / 10 : 3.2 + ((i * 17) % 20) / 10;
      h += '<i style="left:' + left + '%;animation-delay:' + delay + 's;animation-duration:' + dur + 's' + (kind === 'win' ? ';background:' + colors[i % colors.length] : '') + '"></i>';
    }
    return h + '</div>';
  }

  function summaryHtml(v) {
    var x = v.round.result, open2 = v.mode === 'open2', won = v.match.winner;
    var winnerLine = won < 0 ? 'It\'s a draw!' : (open2 ? esc(sname(v, won)) + ' wins!' : 'Team ' + TEAM[won] + ' wins!');
    var me = v.you.seat;
    var iWon = won >= 0 && me >= 0 && (open2 ? me === won : S.teamOf(me) === won);
    var outcome = won < 0 || me < 0 ? 'draw' : (iWon ? 'win' : 'lose');
    var head = { win: ['\uD83C\uDFC6', 'Victory!'], lose: ['\uD83D\uDE1E', 'Defeat'], draw: [won < 0 ? '\uD83E\uDD1D' : '\uD83C\uDFC1', won < 0 ? 'A draw' : 'Game over'] }[outcome];
    var h = '<div class="modal ' + outcome + '">' + endFx(outcome) + '<div class="box ' + outcome + '"><div class="trophy">' + head[0] + '</div><h3 class="endtitle">' + head[1] + '</h3><p class="winline">' + winnerLine + ' ' + esc(open2 ? '' : v.match.reason) + '</p>' +
      '<table><tr><th></th><th class="A">' + tn(v, 0) + '</th><th class="B">' + tn(v, 1) + '</th></tr>' +
      '<tr><td>Card points</td><td>' + x.cardPoints[0] + '</td><td>' + x.cardPoints[1] + '</td></tr>' +
      '<tr><td>Sweep bonus</td><td>' + x.seeps[0] + '</td><td>' + x.seeps[1] + '</td></tr>' +
      '<tr class="tot"><td>Total</td><td>' + x.totals[0] + '</td><td>' + x.totals[1] + '</td></tr></table>';
    h += capturesHtml(v);
    h += '<p class="note">' + (v.match.nextDealer === null || v.match.nextDealer === undefined ? '' : sname(v, v.match.nextDealer) + ' deals next.') + '</p>';
    h += v.you.seat >= 0 ? '<button class="btn lg" data-next>Start a new round</button>' : '';
    return h + '</div></div>';
  }
  /* ---------- drag and drop ----------
     - drag one of your cards onto a table card or house to combine them
     - drag a table card onto another table card or house to build a group (after you have picked your card)
     - drag your card onto an empty part of the table to throw it
     When the cards you combined make a legal play, a small pop-up appears right there: Capture / Build / Raise. */

  var drag = null;

  function clearDragMarks() {
    var els = document.querySelectorAll('.droptarget,.dropover,.dropzone,.dragging');
    for (var i = 0; i < els.length; i++) els[i].classList.remove('droptarget', 'dropover', 'dropzone', 'dragging');
  }

  // pop-up with the legal actions for the cards you just combined (lives outside #app so updates do not close it)
  var popEl = document.createElement('div');
  popEl.id = 'pop';
  popEl.className = 'pop hidden';
  document.body.appendChild(popEl);

  function hidePop() { ui.popPos = null; popEl.classList.add('hidden'); popEl.innerHTML = ''; }

  // Every legal play (capture / build / raise) that uses exactly the table cards in `ids`, for any card you can play now.
  function groupOptions(v, ids) {
    var ps = pseudo(v), opts = [], key = ids.slice().sort().join(',');
    myPlayable(v).forEach(function (c) {
      S.enumerateMoves(ps, v.you.seat, c.id).forEach(function (m) {
        if (m.kind === 'throw' || m.kind === 'cement') return;
        if (m.looseIds.concat(m.houseIds).sort().join(',') !== key) return;
        var res = S.validateMove(ps, m);
        if (!res.ok) return;
        var label = m.kind === 'capture' ? 'Capture' : (m.kind === 'build' ? 'Build ' + res.value + (res.cemented ? ' \uD83D\uDD12' : '') : 'Raise to ' + res.value);
        opts.push({ move: m, card: c, label: label, kind: m.kind, first: c.id === ui.sel });
      });
    });
    opts.sort(function (a, b) { return (b.first ? 1 : 0) - (a.first ? 1 : 0); });
    return opts;
  }

  function placePop() {
    var w = popEl.offsetWidth, h = popEl.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    var x = Math.max(8, Math.min(ui.popPos.x - w / 2, vw - w - 8));
    var y = ui.popPos.y - h - 18;
    if (y < 8) y = Math.min(ui.popPos.y + 18, vh - h - 8);
    popEl.style.left = x + 'px';
    popEl.style.top = y + 'px';
  }

  function refreshPop() {
    var v = ui.view;
    if (!ui.popPos || !v || !v.round || v.round.phase !== 'play' || v.round.current !== v.you.seat) { hidePop(); return; }
    var ps = pseudo(v), btns = '', first = null;
    if (ui.popMode === 'group') {
      // table cards were combined by dragging them together: offer every play that uses exactly those cards
      if (!ui.floorSel.length) { hidePop(); return; }
      ui.popOpts = groupOptions(v, ui.floorSel);
      if (!ui.popOpts.length) { hidePop(); return; }
      ui.popOpts.forEach(function (o, i) {
        btns += '<button class="btn pop-' + o.kind + '" data-popopt="' + i + '"><span class="pc">' + esc(S.cardLabel(o.card)) + '</span> ' + o.label + '</button>';
      });
      popEl.innerHTML = '<button class="pop-x" data-popclose aria-label="Close">\u00D7</button><div class="pop-t">Play these table cards with:</div><div class="pop-b">' + btns + '</div>';
      popEl.classList.remove('hidden');
      placePop();
      return;
    }
    if (!ui.sel) { hidePop(); return; }
    ['capture', 'build', 'upgrade'].forEach(function (k) {
      var mv = buildMove(v, k), res = S.validateMove(ps, mv);
      if (!res.ok) return;
      if (!first) first = mv;
      var label = k === 'capture' ? 'Capture' : (k === 'build' ? 'Build ' + res.value + (res.cemented ? ' \uD83D\uDD12' : '') : 'Raise to ' + res.value);
      btns += '<button class="btn pop-' + k + '" data-popact="' + k + '">' + label + '</button>';
    });
    if (!btns) { hidePop(); return; }
    popEl.innerHTML = '<button class="pop-x" data-popclose aria-label="Close">\u00D7</button><div class="pop-t">' + esc(S.describeMove(ps, first)) + '</div><div class="pop-b">' + btns + '</div>';
    popEl.classList.remove('hidden');
    placePop();
  }

  popEl.addEventListener('click', function (e) {
    var b = e.target.closest('[data-popact],[data-popopt],[data-popclose]');
    if (!b) return;
    if (b.hasAttribute('data-popclose')) { hidePop(); return; }
    var v = ui.view;
    if (!v) { hidePop(); return; }
    if (b.hasAttribute('data-popopt')) {
      var o = (ui.popOpts || [])[Number(b.getAttribute('data-popopt'))];
      if (!o) { hidePop(); return; }
      var r2 = S.validateMove(pseudo(v), o.move);
      if (!r2.ok) { showToast(r2.error); hidePop(); return; }
      ui.sel = null; ui.floorSel = []; hidePop();
      dispatch({ type: 'move', move: o.move });
      return;
    }
    if (!ui.sel) { hidePop(); return; }
    var mv = buildMove(v, b.getAttribute('data-popact')), res = S.validateMove(pseudo(v), mv);
    if (!res.ok) { showToast(res.error); hidePop(); return; }
    ui.sel = null; ui.floorSel = []; hidePop();
    dispatch({ type: 'move', move: mv });
  });
  function canDrag(v) {
    return !!(v && v.round && v.round.phase === 'play' && v.you.seat >= 0 && v.round.current === v.you.seat);
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!e.target.closest || !canDrag(ui.view)) return;
    if (e.target.closest('button')) return;
    var cardEl = e.target.closest('[data-card]');
    if (cardEl && app.contains(cardEl)) {
      drag = { kind: 'hand', id: cardEl.getAttribute('data-card'), el: cardEl, sx: e.clientX, sy: e.clientY, active: false, ghost: null, hover: null };
      return;
    }
    var floorEl = e.target.closest('[data-floor]');
    if (floorEl && app.contains(floorEl)) {
      drag = { kind: 'floor', id: floorEl.getAttribute('data-floor'), el: floorEl, sx: e.clientX, sy: e.clientY, active: false, ghost: null, hover: null };
    }
  });

  document.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.active) {
      if (dx * dx + dy * dy < 100) return;
      var v = ui.view;
      drag.active = true;
      hidePop();
      var rect = drag.el.getBoundingClientRect();
      drag.ghost = drag.el.cloneNode(true);
      drag.ghost.removeAttribute('data-card');
      drag.ghost.removeAttribute('data-floor');
      drag.ghost.className += ' dragghost';
      drag.ghost.style.width = rect.width + 'px';
      drag.ghost.style.height = rect.height + 'px';
      drag.ghost.style.margin = '0';
      document.body.appendChild(drag.ghost);
      drag.el.classList.add('dragging');
      var floorEls = app.querySelectorAll('[data-floor]'), i;
      if (drag.kind === 'hand') {
        ui.sel = drag.id; ui.floorSel = [];
        drag.moves = S.enumerateMoves(pseudo(v), v.you.seat, drag.id);
        var ok = {};
        drag.moves.forEach(function (m) { if (m.kind !== 'throw') m.looseIds.concat(m.houseIds).forEach(function (id) { ok[id] = true; }); });
        for (i = 0; i < floorEls.length; i++) if (ok[floorEls[i].getAttribute('data-floor')]) floorEls[i].classList.add('droptarget');
        if (drag.moves.some(function (m) { return m.kind === 'throw'; })) { var tbl = app.querySelector('.table'); if (tbl) tbl.classList.add('dropzone'); }
      } else {
        // dragging a table card: every other table card or house is a place to drop it
        for (i = 0; i < floorEls.length; i++) if (floorEls[i] !== drag.el) floorEls[i].classList.add('droptarget');
      }
    }
    var gw = drag.ghost.offsetWidth, gh = drag.ghost.offsetHeight;
    drag.ghost.style.left = (e.clientX - gw / 2) + 'px';
    drag.ghost.style.top = (e.clientY - gh * 0.6) + 'px';
    var under = document.elementFromPoint(e.clientX, e.clientY);
    var f = under && under.closest ? under.closest('[data-floor]') : null;
    if (f === drag.el) f = null;
    if (drag.hover !== f) {
      if (drag.hover) drag.hover.classList.remove('dropover');
      if (f) f.classList.add('dropover');
      drag.hover = f;
    }
    e.preventDefault();
  }, { passive: false });

  function finishDrag(e, cancelled) {
    if (!drag) return;
    var d = drag;
    drag = null;
    if (!d.active) return;
    if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
    ui.suppressClick = Date.now();
    var under = cancelled ? null : document.elementFromPoint(e.clientX, e.clientY);
    clearDragMarks();
    var v = ui.view;
    if (!v || !v.round) return;
    var fl = under && under.closest ? under.closest('[data-floor]') : null;
    if (fl === d.el) fl = null;
    var tblEl = app.querySelector('.table'), tr = tblEl ? tblEl.getBoundingClientRect() : null;
    var onTable = !!(tr && e.clientX >= tr.left && e.clientX <= tr.right && e.clientY >= tr.top && e.clientY <= tr.bottom);
    ui.msg = '';

    if (d.kind === 'hand') {
      if (fl) {
        var fid = fl.getAttribute('data-floor');
        var ms = d.moves.filter(function (m) { return m.kind !== 'throw' && m.looseIds.concat(m.houseIds).indexOf(fid) >= 0; });
        if (!ms.length) showToast('That card cannot be used with the one you dropped it on.');
        else {
          // if exactly one play uses that card, select the whole play; otherwise just the card you dropped on
          ui.floorSel = ms.length === 1 ? ms[0].looseIds.concat(ms[0].houseIds) : [fid];
          playSound('drop');
          ui.popMode = 'sel';
          ui.popPos = { x: e.clientX, y: e.clientY };
        }
      } else if (onTable) {
        // dropped on empty table: throw it
        var th = buildMove(v, 'throw'), chk = S.validateMove(pseudo(v), th);
        if (chk.ok) { ui.sel = null; ui.floorSel = []; hidePop(); dispatch({ type: 'move', move: th }); return; }
        showToast(chk.error);
      }
    } else if (fl) {
      // combine two table cards (plus anything already picked) into one group
      var add = [d.id, fl.getAttribute('data-floor')];
      add.forEach(function (id) { if (ui.floorSel.indexOf(id) < 0) ui.floorSel.push(id); });
      playSound('drop');
      ui.popMode = 'group';
      ui.popPos = { x: e.clientX, y: e.clientY };
    }
    var wantedPop = !!ui.popPos;
    render();
    if (wantedPop && popEl.classList.contains('hidden')) showToast(d.kind === 'floor' ? 'None of your cards can play exactly those table cards. Drag more cards in, or tap them to change the group.' : 'Keep adding table cards until they make a play, or pick a different card.');
  }
  document.addEventListener('pointerup', function (e) { finishDrag(e, false); });
  document.addEventListener('pointercancel', function (e) { finishDrag(e, true); });

  /* ---------- events ---------- */

  app.addEventListener('click', function (e) {
    if (ui.suppressClick && Date.now() - ui.suppressClick < 400) { ui.suppressClick = 0; return; }
    var t = e.target.closest('[data-showscorenow],[data-scorereq],[data-scoreans],[data-timersecs],[data-zoom],[data-chat],[data-vote],[data-votecancel],[data-settings],[data-closeset],[data-reset],[data-viewhouse],[data-closeview],[data-bid],[data-card],[data-floor],[data-act],[data-hint],[data-clear],[data-next],[data-newmatch],[data-sit],[data-start],[data-leave],[data-create],[data-join]');
    if (!t || t.disabled) return;
    var v = ui.view;
    ui.msg = '';
    if (t.hasAttribute('data-create') || t.hasAttribute('data-join')) {
      var name = (document.getElementById('name').value || '').trim().slice(0, 16);
      if (!name) { ui.screenMsg = 'Enter your name first.'; render(); return; }
      save('seep-name', name);
      ui.screenMsg = '';
      if (t.hasAttribute('data-create')) startHostSession(name, t.getAttribute('data-create') || 'seep4');
      else joinSession(name, document.getElementById('code').value);
      return;
    }
    if (t.hasAttribute('data-leave')) { if (confirm('Leave this game?')) leave(); return; }
    if (!v) return;
    if (t.hasAttribute('data-settings')) { ui.showSettings = true; render(); return; }
    if (t.hasAttribute('data-closeset')) {
      if (e.target.closest('.box') && !e.target.closest('button')) return;
      ui.showSettings = false; render(); return;
    }
    if (t.hasAttribute('data-showscorenow')) { dispatch({ type: 'scoreset', on: true }); return; }
    if (t.hasAttribute('data-scorereq')) { dispatch({ type: 'scorereq' }); return; }
    if (t.hasAttribute('data-scoreans')) { var pr = t.getAttribute('data-scoreans').split(':'); dispatch({ type: 'scoreanswer', seat: Number(pr[0]), allow: pr[1] === '1' }); return; }
    if (t.hasAttribute('data-timersecs')) { dispatch({ type: 'timer', secs: Number(t.getAttribute('data-timersecs')) }); return; }
    if (t.hasAttribute('data-zoom')) {
      var nz = Math.max(50, Math.min(170, (ui.prefs.zoom || 100) + 10 * Number(t.getAttribute('data-zoom'))));
      ui.prefs.zoom = nz; save('seep-prefs', ui.prefs); applyPrefs();
      showToast('Zoom ' + nz + '%');
      return;
    }
    if (t.hasAttribute('data-chat')) { if (ui.chatOpen) closeChat(); else openChat(); return; }
    if (t.hasAttribute('data-reset')) {
      if (confirm('Ask everyone to reset the game? Every player has to agree before the deal is thrown away.')) dispatch({ type: 'resetreq' });
      return;
    }
    if (t.hasAttribute('data-vote')) { dispatch({ type: 'resetvote', agree: t.getAttribute('data-vote') === '1' }); return; }
    if (t.hasAttribute('data-votecancel')) { dispatch({ type: 'resetcancel' }); return; }
    if (t.hasAttribute('data-viewhouse')) { ui.viewHouse = t.getAttribute('data-viewhouse'); render(); return; }
    if (t.hasAttribute('data-closeview')) {
      if (e.target.closest('.box') && !e.target.closest('button')) return;
      ui.viewHouse = null; render(); return;
    }
    if (t.hasAttribute('data-sit')) { dispatch({ type: 'sit', seat: Number(t.getAttribute('data-sit')) }); return; }
    if (t.hasAttribute('data-start')) { dispatch({ type: 'start' }); return; }
    if (t.hasAttribute('data-next')) { dispatch({ type: 'next' }); return; }
    if (t.hasAttribute('data-newmatch')) { dispatch({ type: 'newmatch' }); return; }
    if (t.hasAttribute('data-bid')) { dispatch({ type: 'bid', value: Number(t.getAttribute('data-bid')) }); return; }
    if (t.hasAttribute('data-card')) {
      var id = t.getAttribute('data-card');
      ui.sel = ui.sel === id ? null : id; ui.floorSel = [];
    } else if (t.hasAttribute('data-floor')) {
      var fid = t.getAttribute('data-floor'), i = ui.floorSel.indexOf(fid);
      if (!ui.sel) { if (fid.indexOf('house') === 0) { ui.viewHouse = fid; render(); } return; }
      if (i >= 0) ui.floorSel.splice(i, 1); else ui.floorSel.push(fid);
    } else if (t.hasAttribute('data-clear')) {
      ui.floorSel = []; hidePop();
    } else if (t.hasAttribute('data-hint')) {
      var m = ui.hints[Number(t.getAttribute('data-hint'))];
      if (m) ui.floorSel = m.looseIds.concat(m.houseIds);
    } else if (t.hasAttribute('data-act')) {
      var mv = buildMove(v, t.getAttribute('data-act'));
      var chk = S.validateMove(pseudo(v), mv);
      if (!chk.ok) ui.msg = chk.error;
      else { ui.sel = null; ui.floorSel = []; dispatch({ type: 'move', move: mv }); return; }
    }
    render();
  });

  app.addEventListener('change', function (e) {
    if (e.target.hasAttribute && e.target.hasAttribute('data-timer')) dispatch({ type: 'timer', on: !!e.target.checked });
    if (e.target.hasAttribute && e.target.hasAttribute('data-showscore')) dispatch({ type: 'scoreset', on: !!e.target.checked });
    if (e.target.hasAttribute && e.target.hasAttribute('data-flash')) { ui.prefs.flash = !!e.target.checked; save('seep-prefs', ui.prefs); render(); return; }
    if (e.target.hasAttribute && e.target.hasAttribute('data-turnsign')) { ui.prefs.turnSign = !!e.target.checked; save('seep-prefs', ui.prefs); render(); return; }
    if (e.target.hasAttribute && e.target.hasAttribute('data-sound')) {
      ui.prefs.sound = !!e.target.checked;
      save('seep-prefs', ui.prefs);
      if (ui.prefs.sound) {
        playSound('turn', true);
        try { if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission(); } catch (er) { /* ignore */ }
      }
    }
  });

  // live text/card size sliders (no re-render while dragging)
  app.addEventListener('input', function (e) {
    var k = e.target.getAttribute && e.target.getAttribute('data-pref');
    if (!k) return;
    ui.prefs[k] = Number(e.target.value);
    save('seep-prefs', ui.prefs);
    applyPrefs();
    var labels = app.querySelectorAll('[data-prefval="' + k + '"]');
    for (var i = 0; i < labels.length; i++) labels[i].textContent = ui.prefs[k] + '%';
  });

  if (!resume()) render();
})();
