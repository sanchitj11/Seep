/* Authoritative game controller. Runs in the host player's browser.
   Receives messages from players (by token), applies rules via Seep engine, builds per-player views
   that contain only what that player may see. */
(function (root) {
  'use strict';
  var S = root.Seep;
  var KINDS = ['throw', 'capture', 'build', 'cement', 'upgrade'];

  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function strArr(a) {
    if (!Array.isArray(a)) return [];
    return a.filter(function (x) { return typeof x === 'string'; }).slice(0, 60);
  }

  function createHost(code, hostToken, saved, mode) {
    mode = (saved && saved.mode) || mode || 'seep4';
    var N = mode === 'open2' ? 2 : 4;
    var H = {
      code: code, hostToken: hostToken, phase: 'lobby', mode: mode, n: N,
      players: {}, seats: [], match: null, seq: Date.now(), vacated: {}, notices: [], nseq: Date.now(),
      vote: null, chat: [], cseq: Date.now(),
      timer: { on: false, secs: 45 }, deadline: 0, actorKey: '', lastTick: 0,
      showScore: true, scoreGrants: {}, scoreReqs: []
    };
    for (var i = 0; i < N; i++) H.seats.push(null);
    if (saved) {
      H.phase = saved.phase; H.seats = saved.seats; H.match = saved.match; H.vacated = saved.vacated || {}; H.chat = saved.chat || []; if (saved.timer) H.timer = saved.timer;
      if (typeof saved.showScore === 'boolean') H.showScore = saved.showScore;
      H.scoreGrants = saved.scoreGrants || {};
      Object.keys(saved.players).forEach(function (t) {
        H.players[t] = { name: saved.players[t].name, online: false };
      });
    }

    function player(token) {
      if (!H.players[token]) H.players[token] = { name: 'Player', online: false };
      return H.players[token];
    }
    function isHost(token) { return token === H.hostToken; }
    function seatOf(token) { return H.seats.indexOf(token); }

    function notice(text) {
      H.notices.push({ id: ++H.nseq, text: text });
      if (H.notices.length > 20) H.notices.shift();
    }

    H.setOnline = function (token, online) {
      var p = player(token);
      online = !!online;
      var changed = p.online !== online;
      p.online = online;
      if (changed && seatOf(token) >= 0 && token !== H.hostToken) notice(p.name + (online ? ' reconnected.' : ' lost connection.'));
    };

    // Returns { ok:true } or { ok:false, error }
    function handleRaw(token, msg) {
      if (!msg || typeof msg !== 'object') return { ok: false, error: 'Bad message' };
      var p = player(token);
      var seat = seatOf(token);
      var r = H.match && H.match.round;
      switch (msg.type) {
        case 'hello':
          if (typeof msg.name === 'string') p.name = msg.name.replace(/[\u0000-\u001f<>&"']/g, '').trim().slice(0, 16) || 'Player';
          return { ok: true };
        case 'sit': {
          var s = msg.seat;
          if (!(s === Math.floor(s) && s >= 0 && s < H.n)) return { ok: false, error: 'Bad seat' };
          if (H.phase === 'game' && seat >= 0) return { ok: false, error: 'You already have a seat' };
          if (H.seats[s] && H.seats[s] !== token) return { ok: false, error: 'Seat is taken' };
          if (seat >= 0) H.seats[seat] = null;
          H.seats[s] = token;
          if (H.phase === 'game') { delete H.vacated[s]; notice(p.name + ' took Seat ' + s + '.'); }
          return { ok: true };
        }
        case 'leave':
          // The host leaving closes the table (others see 'host offline'), so only guests vacate a seat.
          if (seat < 0 || isHost(token)) return { ok: true };
          H.seats[seat] = null;
          H.vote = null;
          if (H.phase === 'game') H.vacated[seat] = p.name;
          notice(p.name + (H.phase === 'game' ? ' left the game.' : ' left the lobby.'));
          return { ok: true };
        case 'start':
          if (!isHost(token)) return { ok: false, error: 'Only the host can start' };
          if (H.phase !== 'lobby') return { ok: false, error: 'Already started' };
          if (H.seats.some(function (t) { return !t; })) return { ok: false, error: 'All ' + H.n + ' seats must be filled' };
          H.phase = 'game';
          H.match = S.newMatch(H.mode);
          S.startRound(H.match);
          return { ok: true };
        case 'bid':
          if (H.phase !== 'game' || r.phase !== 'bid') return { ok: false, error: 'Not bidding now' };
          if (seat !== r.bidder) return { ok: false, error: 'Only the bidder can bid' };
          return S.setBid(r, Number(msg.value));
        case 'move': {
          if (H.phase !== 'game' || r.phase !== 'play') return { ok: false, error: 'Not in play' };
          if (seat < 0 || seat !== r.current) return { ok: false, error: 'Not your turn' };
          var m = msg.move || {};
          if (KINDS.indexOf(m.kind) < 0 || typeof m.cardId !== 'string') return { ok: false, error: 'Bad move' };
          var res = S.applyMove(r, { seat: seat, cardId: m.cardId, kind: m.kind, looseIds: strArr(m.looseIds), houseIds: strArr(m.houseIds) });
          if (res.ok) S.applyRoundResult(H.match);
          return res;
        }
        case 'next':
          if (H.phase !== 'game' || seat < 0) return { ok: false, error: 'Not allowed' };
          if (r.phase !== 'over' || H.match.winner === null) return { ok: false, error: 'The game is not finished yet' };
          H.match.winner = null; H.match.reason = '';
          S.startRound(H.match);
          return { ok: true };
        // Resetting needs every player to agree (nobody can reset alone, not even the host).
        // Score visibility: the host decides; other players can ask, and the host can approve them one by one.
        case 'scoreset':
          if (!isHost(token)) return { ok: false, error: 'Only the host can change score visibility' };
          H.showScore = !!msg.on;
          if (H.showScore) H.scoreReqs = [];
          notice(H.showScore ? 'The host made the score visible.' : 'The host hid the score during the game.');
          return { ok: true };
        case 'scorereq':
          if (seat < 0 || isHost(token)) return { ok: false, error: 'Only players can ask to see the score' };
          if (canSeeScore(token)) return { ok: false, error: 'You can already see the score' };
          if (H.scoreReqs.indexOf(token) >= 0) return { ok: false, error: 'You already asked the host' };
          H.scoreReqs.push(token);
          notice(p.name + ' asked the host to show the score.');
          return { ok: true };
        case 'scoreanswer': {
          if (!isHost(token)) return { ok: false, error: 'Only the host can answer' };
          var rt = H.seats[msg.seat];
          if (!rt || H.scoreReqs.indexOf(rt) < 0) return { ok: false, error: 'No such request' };
          H.scoreReqs.splice(H.scoreReqs.indexOf(rt), 1);
          if (msg.allow) { H.scoreGrants[rt] = true; notice('The host allowed ' + H.players[rt].name + ' to see the score.'); }
          else notice('The host declined ' + H.players[rt].name + '\'s request to see the score.');
          return { ok: true };
        }
        case 'timer':
          if (!isHost(token)) return { ok: false, error: 'Only the host can change the timer' };
          if (typeof msg.on === 'boolean') H.timer.on = msg.on;
          if ([20, 30, 45, 60, 90, 120].indexOf(Number(msg.secs)) >= 0) H.timer.secs = Number(msg.secs);
          notice(H.timer.on ? 'The host turned the turn timer on: ' + H.timer.secs + ' seconds per turn.' : 'The host turned the turn timer off.');
          return { ok: true };
        case 'resetreq':
          if (H.phase !== 'game' || seat < 0) return { ok: false, error: 'Only players in a running game can ask for a reset' };
          if (H.vote) return { ok: false, error: 'A reset vote is already open' };
          H.vote = { by: seat, yes: [seat] };
          notice(p.name + ' asked to reset the game. Everyone must agree.');
          return { ok: true };
        case 'resetvote': {
          if (!H.vote || seat < 0) return { ok: false, error: 'There is no reset vote open' };
          if (msg.agree) {
            if (H.vote.yes.indexOf(seat) < 0) H.vote.yes.push(seat);
            if (H.vote.yes.length >= H.n && H.seats.every(function (t) { return !!t; })) {
              H.vote = null;
              H.match = S.newMatch(H.mode);
              S.startRound(H.match);
              notice('Everyone agreed. The game was reset with a new deal.');
            }
          } else {
            H.vote = null;
            notice(p.name + ' declined the reset. The game continues.');
          }
          return { ok: true };
        }
        case 'resetcancel':
          if (!H.vote || H.vote.by !== seat) return { ok: false, error: 'Only the player who asked can cancel' };
          H.vote = null;
          notice(p.name + ' cancelled the reset request.');
          return { ok: true };
        case 'chat': {
          if (seat < 0) return { ok: false, error: 'Only seated players can chat' };
          var text = typeof msg.text === 'string' ? msg.text.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) : '';
          if (!text) return { ok: false, error: 'Empty message' };
          var now = Date.now();
          if (p.lastChat && now - p.lastChat < 400) return { ok: false, error: 'Slow down a little' };
          p.lastChat = now;
          H.chat.push({ id: ++H.cseq, seat: seat, name: p.name, text: text });
          if (H.chat.length > 60) H.chat.shift();
          return { ok: true };
        }
        case 'newmatch':
          if (!isHost(token)) return { ok: false, error: 'Only the host can start a new match' };
          if (H.phase !== 'game' || H.match.winner === null) return { ok: false, error: 'Match is not finished' };
          H.match = S.newMatch(H.mode);
          S.startRound(H.match);
          return { ok: true };
      }
      return { ok: false, error: 'Unknown message' };
    }

    /* ---------- optional turn timer (only the host can switch it on) ---------- */

    var CARDS = {};
    S.makeDeck().forEach(function (c) { CARDS[c.id] = c; });

    function actorKey() {
      if (H.phase !== 'game' || !H.match) return '';
      var r = H.match.round;
      if (H.match.winner !== null) return '';
      if (r.phase === 'bid') return 'b' + H.match.roundNo + ':' + r.bidder;
      if (r.phase === 'play') return 'p' + H.match.roundNo + ':' + r.turnCount;
      return '';
    }
    function sync() {
      var k = actorKey();
      if (k !== H.actorKey) { H.actorKey = k; H.deadline = (k && H.timer.on) ? Date.now() + H.timer.secs * 1000 : 0; }
      if (!H.timer.on) H.deadline = 0;
      else if (k && !H.deadline) H.deadline = Date.now() + H.timer.secs * 1000;
    }
    function timerPaused() { return !!H.vote || H.seats.some(function (t) { return !t; }); }

    H.handle = function (token, msg) {
      var res = handleRaw(token, msg);
      sync();
      return res;
    };

    // When time runs out the game plays for the player: the cheapest legal throw if there is one, otherwise a capture/build.
    function autoPlay() {
      var r = H.match.round, who;
      if (r.phase === 'bid') {
        who = H.seats[r.bidder] && H.players[H.seats[r.bidder]] ? H.players[H.seats[r.bidder]].name : 'Seat ' + r.bidder;
        S.setBid(r, S.bidOptions(r)[0]);
        notice('Time is up: a bid was made for ' + who + '.');
        return true;
      }
      if (r.phase !== 'play') return false;
      who = H.seats[r.current] && H.players[H.seats[r.current]] ? H.players[H.seats[r.current]].name : 'Seat ' + r.current;
      var order = { throw: 0, capture: 1, build: 2, upgrade: 3, cement: 4 };
      var moves = S.legalMoves(r, r.current).sort(function (a, b) {
        var ca = CARDS[a.cardId], cb = CARDS[b.cardId];
        return (order[a.kind] - order[b.kind]) || (S.cardPoints(ca) - S.cardPoints(cb)) || (ca.rank - cb.rank);
      });
      if (!moves.length) return false;
      var res = S.applyMove(r, moves[0]);
      if (res.ok) { S.applyRoundResult(H.match); notice('Time is up: a move was played for ' + who + '.'); }
      return !!res.ok;
    }

    // Call a few times a second from the host's page. Returns true when it changed the game.
    H.tick = function () {
      var now = Date.now(), dt = H.lastTick ? now - H.lastTick : 0;
      H.lastTick = now;
      if (!H.timer.on || !H.actorKey || !H.deadline) return false;
      if (timerPaused()) { H.deadline += dt; return false; }
      if (now < H.deadline) return false;
      var changed = autoPlay();
      sync();
      return changed;
    };

    // When the score is hidden it is hidden from everybody, the host included, unless the host approved that player's request.
    function canSeeScore(token) { return H.showScore || (!isHost(token) && !!H.scoreGrants[token]); }

    function timerView() {
      var v = { on: H.timer.on, secs: H.timer.secs, active: false, left: 0, paused: false };
      if (H.timer.on && H.phase === 'game' && H.actorKey && H.deadline) {
        v.active = true;
        v.left = Math.max(0, H.deadline - Date.now());
        v.paused = timerPaused();
      }
      return v;
    }

    H.tokens = function () { return Object.keys(H.players); };

    H.viewFor = function (token) {
      var p = player(token);
      var seat = seatOf(token);
      var v = {
        seq: ++H.seq, kind: H.phase, code: H.code, mode: H.mode, n: H.n,
        vacated: H.vacated, notices: H.notices.slice(-8),
        chat: H.chat.slice(-40),
        score: { setting: H.showScore, visible: canSeeScore(token), requested: H.scoreReqs.indexOf(token) >= 0,
          canRequest: seat >= 0 && !isHost(token) && !canSeeScore(token) },
        scoreReqs: isHost(token) ? H.scoreReqs.map(function (t) { return { seat: seatOf(t), name: H.players[t].name }; }).filter(function (q) { return q.seat >= 0; }) : [],
        timer: timerView(),
        reset: H.vote ? { by: H.vote.by, yes: H.vote.yes.slice(), needed: H.n } : null,
        you: { seat: seat, name: p.name, host: isHost(token) },
        seats: H.seats.map(function (t) { return t ? { name: H.players[t].name, online: !!H.players[t].online } : null; })
      };
      if (H.phase === 'game') {
        var m = H.match, r = m.round;
        v.match = { mode: m.mode, wins: m.wins, nextDealer: m.nextDealer, scores: m.scores.slice(), roundNo: m.roundNo, winner: m.winner, reason: m.reason };
        var revealed = r.floorRevealed;
        // the score stays hidden for players who cannot see it, until the game is over
        var scoreVisible = canSeeScore(token) || r.phase === 'over';
        v.score.visible = scoreVisible;
        if (!scoreVisible) v.match.scores = null;
        v.round = {
          dealer: r.dealer, bidder: r.bidder, bid: r.bid, current: r.current, turnCount: r.turnCount, phase: r.phase,
          floorRevealed: revealed,
          stacks: r.mode === 'open2' ? r.piles.map(function (ps) { return ps.map(function (p) { return { top: (r.turnCount > 0 && p[0]) || null, count: p.length }; }); }) : null,
          floor: revealed ? r.floor : { loose: [], houses: [] },
          hiddenFloorCount: revealed ? 0 : r.floor.loose.length,
          hand: seat >= 0 ? r.hands[seat] : [],
          handCounts: r.hands.map(function (h, i) {
            return h.length + (r.mode === 'open2' ? (r.piles[i] || []).reduce(function (a, p) { return a + p.length; }, 0) : 0);
          }),
          handOnlyCounts: r.hands.map(function (h) { return h.length; }),
          piles: [0, 1].map(function (t) { return { count: r.captured[t].length, points: scoreVisible ? S.sumPoints(r.captured[t]) : null }; }),
          seeps: scoreVisible ? r.seeps : null, seepCount: scoreVisible ? r.seepCount : null, redeals: r.redeals,
          log: r.log.slice(-60).map(function (l) { return scoreVisible ? l : l.replace(/ \(\+\d+\)/g, '').replace(/ \(0 points on the final turn\)/, ''); }), result: r.result,
          captures: r.phase === 'over' ? r.capturedBy.map(function (cs) {
            return cs.slice().sort(function (a, b) { return (S.cardPoints(b) - S.cardPoints(a)) || (b.rank - a.rank); });
          }) : null,
          bidOptions: (seat === r.bidder && r.phase === 'bid') ? S.bidOptions(r) : []
        };
      }
      return clone(v);
    };

    H.serialize = function () {
      var pl = {};
      Object.keys(H.players).forEach(function (t) { pl[t] = { name: H.players[t].name }; });
      return clone({ showScore: H.showScore, scoreGrants: H.scoreGrants, timer: H.timer, chat: H.chat, mode: H.mode, vacated: H.vacated, phase: H.phase, seats: H.seats, match: H.match, players: pl });
    };

    return H;
  }

  root.SeepHost = { createHost: createHost };
})(typeof window !== 'undefined' ? window : globalThis);
