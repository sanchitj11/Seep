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
      vote: null, chat: [], cseq: Date.now()
    };
    for (var i = 0; i < N; i++) H.seats.push(null);
    if (saved) {
      H.phase = saved.phase; H.seats = saved.seats; H.match = saved.match; H.vacated = saved.vacated || {}; H.chat = saved.chat || [];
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
    H.handle = function (token, msg) {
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
    };

    H.tokens = function () { return Object.keys(H.players); };

    H.viewFor = function (token) {
      var p = player(token);
      var seat = seatOf(token);
      var v = {
        seq: ++H.seq, kind: H.phase, code: H.code, mode: H.mode, n: H.n,
        vacated: H.vacated, notices: H.notices.slice(-8),
        chat: H.chat.slice(-40),
        reset: H.vote ? { by: H.vote.by, yes: H.vote.yes.slice(), needed: H.n } : null,
        you: { seat: seat, name: p.name, host: isHost(token) },
        seats: H.seats.map(function (t) { return t ? { name: H.players[t].name, online: !!H.players[t].online } : null; })
      };
      if (H.phase === 'game') {
        var m = H.match, r = m.round;
        v.match = { mode: m.mode, wins: m.wins, nextDealer: m.nextDealer, scores: m.scores.slice(), roundNo: m.roundNo, winner: m.winner, reason: m.reason };
        var revealed = r.floorRevealed;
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
          piles: [0, 1].map(function (t) { return { count: r.captured[t].length, points: S.sumPoints(r.captured[t]) }; }),
          seeps: r.seeps, seepCount: r.seepCount, redeals: r.redeals,
          log: r.log.slice(-60), result: r.result,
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
      return clone({ chat: H.chat, mode: H.mode, vacated: H.vacated, phase: H.phase, seats: H.seats, match: H.match, players: pl });
    };

    return H;
  }

  root.SeepHost = { createHost: createHost };
})(typeof window !== 'undefined' ? window : globalThis);
