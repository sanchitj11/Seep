/* Seep game engine: state, rules, validation, scoring. No DOM access. */
(function (root) {
  'use strict';

  var SUITS = ['S', 'H', 'D', 'C'];
  var SUIT_SYM = { S: '\u2660', H: '\u2665', D: '\u2666', C: '\u2663' };
  var RANK_LABEL = ['', 'A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  var TOTAL_TURNS = 48;

  function teamOf(seat) { return seat % 2; }
  function cardLabel(c) { return RANK_LABEL[c.rank] + SUIT_SYM[c.suit]; }
  function cardValue(c) { return c.rank; } // A=1 ... K=13
  function cardPoints(c) {
    if (c.suit === 'S') return c.rank;
    if (c.rank === 1) return 1;
    if (c.suit === 'D' && c.rank === 10) return 6;
    return 0;
  }
  function sumPoints(cards) { return cards.reduce(function (a, c) { return a + cardPoints(c); }, 0); }
  function sumValues(cards) { return cards.reduce(function (a, c) { return a + c.rank; }, 0); }

  function makeDeck() {
    var d = [];
    SUITS.forEach(function (s) {
      for (var r = 1; r <= 13; r++) d.push({ id: s + r, suit: s, rank: r });
    });
    return d;
  }
  function shuffle(a, rng) {
    rng = rng || Math.random;
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(rng() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  /* ---------- helpers ---------- */

  // Can the values be split into groups that each sum exactly to t?
  function canPartition(vals, t) {
    var n = vals.length;
    if (n === 0) return true;
    var total = vals.reduce(function (a, b) { return a + b; }, 0);
    if (total % t !== 0) return false;
    var used = [];
    for (var k = 0; k < n; k++) used.push(false);
    function go() {
      var i = used.indexOf(false);
      if (i < 0) return true;
      used[i] = true;
      var ok = fill(i + 1, t - vals[i]);
      used[i] = false;
      return ok;
    }
    function fill(start, rem) {
      if (rem === 0) return go();
      for (var j = start; j < n; j++) {
        if (used[j] || vals[j] > rem) continue;
        used[j] = true;
        var ok = fill(j + 1, rem - vals[j]);
        used[j] = false;
        if (ok) return true;
      }
      return false;
    }
    return go();
  }

  // Do any of the values add up exactly to target? (a single value equal to target counts)
  function hasSubsetSum(vals, target) {
    var reach = [true];
    for (var s = 1; s <= target; s++) reach.push(false);
    vals.forEach(function (x) {
      for (var s2 = target; s2 >= x; s2--) if (reach[s2 - x]) reach[s2] = true;
    });
    return target > 0 && reach[target];
  }

  // All non-empty index subsets with sum <= maxSum (capped).
  function subsetsUpTo(vals, maxSum, cap) {
    var out = [];
    function dfs(start, cur, sum) {
      for (var i = start; i < vals.length; i++) {
        if (out.length >= cap) return;
        var s = sum + vals[i];
        if (s > maxSum) continue;
        cur.push(i);
        out.push(cur.slice());
        dfs(i + 1, cur, s);
        cur.pop();
      }
    }
    dfs(0, [], 0);
    return out;
  }

  function fail(error) { return { ok: false, error: error }; }

  /* ---------- round / match creation ---------- */

  function newRound(dealer, rng, mode) {
    mode = mode || 'seep4';
    var n = mode === 'open2' ? 2 : 4;
    var bidder = (dealer + 1) % n;
    var redeals = 0;
    var deck, bidderHand, floor;
    for (;;) {
      deck = shuffle(makeDeck(), rng);
      bidderHand = deck.splice(0, 4);
      floor = deck.splice(0, 4);
      if (bidderHand.some(function (c) { return c.rank >= 9; })) break;
      redeals++;
    }
    var hands = [];
    for (var hi = 0; hi < n; hi++) hands.push([]);
    hands[bidder] = bidderHand;
    if (mode === 'open2') hands[1 - bidder] = deck.splice(0, 4); // Open Seep: each player starts with 4 secret cards
    // Open Seep: then 5 piles of 4 in front of each player; the top card of every pile is face-up for both players.
    var piles = [[], []];
    if (mode === 'open2') {
      for (var ps = 0; ps < 2; ps++) for (var pk = 0; pk < 5; pk++) piles[ps].push(deck.splice(0, 4));
    }
    return {
      mode: mode, n: n, piles: piles,
      dealer: dealer, bidder: bidder, hands: hands,
      floor: { loose: floor, houses: [] },
      deck: deck, floorRevealed: false, bid: null,
      current: bidder, turnCount: 0, phase: 'bid',
      captured: [[], []], seeps: [0, 0], seepCount: [0, 0],
      capturedBy: hands.map(function () { return []; }), lastCapturerSeat: null,
      lastCapturer: null, houseSeq: 0, redeals: redeals,
      log: [], result: null, applied: false
    };
  }

  function newMatch(mode) {
    mode = mode || 'seep4';
    return { mode: mode, wins: [0, 0], nextDealer: null, scores: [0, 0], dealer: mode === 'open2' ? 1 : 3, roundNo: 0, winner: null, reason: '', round: null, history: [] };
  }

  function startRound(match, rng) {
    var dealer = match.nextDealer !== null && match.nextDealer !== undefined ? match.nextDealer
      : (match.round ? (match.round.dealer + 1) % match.round.n : match.dealer);
    match.nextDealer = null;
    match.roundNo++;
    match.round = newRound(dealer, rng, match.mode);
    match.round.log.push('Round ' + match.roundNo + ': dealer Seat ' + dealer + ', bidder Seat ' + match.round.bidder +
      (match.round.redeals ? ' (' + match.round.redeals + ' redeal(s): bidder had no card of 9 or higher)' : ''));
  }

  function bidOptions(r) {
    var vals = {};
    r.hands[r.bidder].forEach(function (c) { if (c.rank >= 9) vals[c.rank] = true; });
    return Object.keys(vals).map(Number).sort(function (a, b) { return a - b; });
  }

  function setBid(r, value) {
    if (r.phase !== 'bid') return fail('Not in bidding phase');
    if (!(value >= 9 && value <= 13)) return fail('Bid must be between 9 and 13');
    if (!r.hands[r.bidder].some(function (c) { return c.rank === value; })) return fail('Bid must match a card in your hand');
    r.bid = value;
    r.floorRevealed = true;
    r.phase = 'play';
    r.current = r.bidder;
    r.log.push('Seat ' + r.bidder + ' bids ' + RANK_LABEL[value] + '. Floor is turned face-up.');
    return { ok: true };
  }

  // Deal remaining 44 cards in batches of 4, counter-clockwise from the bidder.
  function dealRest(r) {
    if (r.mode === 'open2') {
      return;
    }
    for (var pass = 0; pass < 3; pass++) {
      for (var k = 0; k < 4; k++) {
        var seat = (r.bidder + k) % 4;
        if (pass === 2 && seat === r.bidder) continue;
        r.hands[seat] = r.hands[seat].concat(r.deck.splice(0, 4));
      }
    }
  }

  /* ---------- move validation ---------- */

  // Cards a player may play right now: the hand plus the face-up top card of each pile (Open Seep).
  function playable(r, seat) {
    var out = r.hands[seat].slice();
    // pile tops are face-down until the bidder's first play is done
    if (r.turnCount > 0 && r.piles && r.piles[seat]) r.piles[seat].forEach(function (p) { if (p.length) out.push(p[0]); });
    return out;
  }
  // Remove a played card from the hand or from the top of its pile (the next card in that pile is then face-up).
  function takeCard(r, seat, card) {
    var i = r.hands[seat].indexOf(card);
    if (i >= 0) { r.hands[seat].splice(i, 1); return; }
    var ps = r.piles[seat];
    for (var k = 0; k < ps.length; k++) if (ps[k][0] === card) { ps[k].shift(); return; }
  }

  function lookup(r, m) {
    var hand = playable(r, m.seat);
    var card = hand.filter(function (c) { return c.id === m.cardId; })[0];
    if (!card) return fail('Card is not in your hand');
    var loose = [], seen = {};
    var ids = m.looseIds || [];
    for (var i = 0; i < ids.length; i++) {
      var lc = r.floor.loose.filter(function (c) { return c.id === ids[i]; })[0];
      if (!lc || seen[ids[i]]) return fail('Invalid loose card selection');
      seen[ids[i]] = true; loose.push(lc);
    }
    var houses = [], hseen = {};
    var hids = m.houseIds || [];
    for (var j = 0; j < hids.length; j++) {
      var h = r.floor.houses.filter(function (x) { return x.id === hids[j]; })[0];
      if (!h || hseen[hids[j]]) return fail('Invalid house selection');
      hseen[hids[j]] = true; houses.push(h);
    }
    return { ok: true, card: card, rest: hand.filter(function (c) { return c !== card; }), loose: loose, houses: houses };
  }

  function holds(rest, value) { return rest.some(function (c) { return c.rank === value; }); }

  // A new house is the played card plus loose cards forming one set that totals H (9-13), or several sets that
  // each total the same H (that makes it a cemented house straight away). The builder must hold another card of value H.
  // Pick the largest set of other loose cards that form groups each totalling H (a loose card of value H is a group of one).
  // These are pulled into the new house automatically, so every combination of H ends up in one pile.
  function absorbGroups(cards, H) {
    var n = cards.length, vals = cards.map(cardValue), used = [], cur = [], nodes = 0;
    var best = { groups: 0, size: 0, set: [] };
    for (var z = 0; z < n; z++) used.push(false);
    function go(i, groups, size) {
      if (groups > best.groups || (groups === best.groups && size > best.size)) best = { groups: groups, size: size, set: cur.slice() };
      if (i >= n || ++nodes > 60000) return;
      if (used[i]) { go(i + 1, groups, size); return; }
      go(i + 1, groups, size);
      (function grow(j, sum, idxs) {
        if (sum === H) {
          idxs.forEach(function (k) { used[k] = true; cur.push(cards[k]); });
          go(i + 1, groups + 1, size + idxs.length);
          idxs.forEach(function () { cur.pop(); });
          idxs.forEach(function (k) { used[k] = false; });
          return;
        }
        for (var k = j; k < n; k++) {
          if (used[k] || sum + vals[k] > H) continue;
          idxs.push(k); grow(k + 1, sum + vals[k], idxs); idxs.pop();
        }
      })(i + 1, vals[i], [i]);
    }
    go(0, 0, 0);
    return best.set;
  }

  function buildInfo(card, loose, rest, floorLoose, want) {
    var all = [card.rank].concat(loose.map(cardValue));
    var total = sumValues(loose) + card.rank, cands = [];
    for (var H = 13; H >= 9; H--) if ((!want || H === want) && total % H === 0 && canPartition(all, H)) cands.push(H);
    if (!cands.length && want) return { ok: false, error: 'On your first turn this must build a house of your bid value (' + RANK_LABEL[want] + ')' };
    if (!cands.length) {
      return { ok: false, error: 'Cards must total one house value (9 to 13), or be sets that each total the same house value (total ' + total + ')' };
    }
    var held = cands.filter(function (h) { return holds(rest, h); });
    if (!held.length) return { ok: false, error: 'You must hold another ' + RANK_LABEL[cands[0]] + ' to build a house of ' + cands[0] };
    var H2 = held[0], extra = [];
    if (floorLoose) {
      extra = absorbGroups(floorLoose.filter(function (c) { return loose.indexOf(c) < 0; }), H2);
    }
    var extraSum = sumValues(extra);
    return { ok: true, value: H2, extra: extra, cemented: (total + extraSum) / H2 >= 2 || H2 === 13 };
  }
  function validateMove(r, m) {
    if (r.phase !== 'play') return fail('Round is not in play');
    if (m.seat !== r.current) return fail('Not your turn');
    var L = lookup(r, m);
    if (!L.ok) return L;
    var card = L.card, rest = L.rest, loose = L.loose, houses = L.houses, v = card.rank;
    // First turn: play a card of the bid value, or use any other card to build a house of the bid value
    // (the bid card in the hand is the card you hold to capture it later).
    var firstOther = r.turnCount === 0 && v !== r.bid;
    if (firstOther && m.kind !== 'build') return fail('Your first play must be a card of your bid value (' + RANK_LABEL[r.bid] + '), or a build of a house of ' + RANK_LABEL[r.bid]);
    var s = sumValues(loose);
    var open2 = r.mode === 'open2';
    var info = { card: card, loose: loose, houses: houses };
    switch (m.kind) {
      case 'throw':
        if (loose.length || houses.length) return fail('Throw takes no floor cards');
        // Open Seep: if this card can capture anything (a matching card, a house of its value, or loose cards that add up
        // to it), you must capture instead of throwing it.
        if (open2 && (r.floor.houses.some(function (x) { return x.value === v; }) || hasSubsetSum(r.floor.loose.map(cardValue), v)))
          return fail('You cannot throw a ' + RANK_LABEL[v] + ': it can capture cards on the floor, so you must capture them');
        return Object.assign({ ok: true }, info);
      case 'capture':
        if (!loose.length && !houses.length) return fail('Select floor cards to capture');
        for (var i = 0; i < houses.length; i++)
          if (houses[i].value !== v) return fail('A house can only be captured by a single card of its exact value');
        if (loose.length && !canPartition(loose.map(cardValue), v))
          return fail('Selected loose cards must form sets that each total ' + v);
        if (open2) {
          var missL = r.floor.loose.some(function (c) { return c.rank === v && loose.indexOf(c) < 0; });
          // loose cards of the same value must be taken; a house of that value is optional (you may take it or the sets instead)
          if (missL) return fail('You must capture every loose card of value ' + v + ' on the table');
        }
        return Object.assign({ ok: true }, info);
      case 'build': {
        if (!loose.length) {
          // a card of the same value as a house can be built on top of it (the house becomes locked)
          if (houses.length === 1 && houses[0].value === v && v >= 9) {
            if (!holds(rest, v)) return fail('You must hold another ' + RANK_LABEL[v] + ' to build onto the house of ' + v);
            return Object.assign({ ok: true, value: v, cemented: true, extra: [] }, info);
          }
          return fail('A house needs at least one loose floor card');
        }
        var b = buildInfo(card, loose, rest, r.floor.loose, firstOther ? r.bid : 0);
        if (!b.ok) return fail(b.error);
        // Selecting an existing house of the same value is how you build onto it (two builds on one house lock it).
        if (houses.some(function (x) { return x.value !== b.value; }))
          return fail('You can only build onto a house of the same value (' + b.value + ')');
        return Object.assign({ ok: true, value: b.value, cemented: b.cemented, extra: b.extra }, info);
      }
      case 'cement': {
        if (houses.length !== 1) return fail('Select exactly one house to cement');
        var h = houses[0];
        if (v + s !== h.value) return fail('Added cards must total ' + h.value);
        if (!open2 && !holds(rest, h.value)) return fail('You must hold another ' + RANK_LABEL[h.value] + ' to cement');
        return Object.assign({ ok: true, value: h.value }, info);
      }
      case 'upgrade': {
        if (houses.length !== 1) return fail('Select exactly one house to upgrade');
        var uh = houses[0];
        if (uh.cemented) return fail('A cemented house cannot be changed');
        if (uh.owner === m.seat) return fail('You can only raise a house that another player built');
        var nv = uh.value + v + s;
        if (nv < 9 || nv > 13) return fail('New house value must be 9 to 13 (this is ' + nv + ')');
        if (nv === uh.value) return fail('New value must differ from the old value');
        if (!holds(rest, nv)) return fail('You must hold another ' + RANK_LABEL[nv] + ' to make a house of ' + nv);
        return Object.assign({ ok: true, value: nv }, info);
      }
    }
    return fail('Unknown action');
  }

  /* ---------- applying moves ---------- */

  // Two houses of the same value are one house: merge them into a single locked pile.
  function mergeSameValueHouses(r) {
    var byValue = {};
    r.floor.houses = r.floor.houses.filter(function (h) {
      var first = byValue[h.value];
      if (!first) { byValue[h.value] = h; return true; }
      first.cards = first.cards.concat(h.cards);
      first.cemented = true;
      first.owner = h.owner;
      return false;
    });
  }

  function removeFrom(arr, items) {
    items.forEach(function (it) { var i = arr.indexOf(it); if (i >= 0) arr.splice(i, 1); });
  }

  // Split cards into sets that each add up to `target` (for readable text such as "3 + 4, 5 + 2").
  function splitSets(cards, target) {
    var n = cards.length, used = [], res = [], vals = cards.map(cardValue), z;
    for (z = 0; z < n; z++) used.push(false);
    function go() {
      var i = used.indexOf(false);
      if (i < 0) return true;
      used[i] = true;
      if (fill(i + 1, target - vals[i], [cards[i]])) return true;
      used[i] = false;
      return false;
    }
    function fill(start, rem, cur) {
      if (rem === 0) { res.push(cur.slice()); if (go()) return true; res.pop(); return false; }
      for (var j = start; j < n; j++) {
        if (used[j] || vals[j] > rem) continue;
        used[j] = true; cur.push(cards[j]);
        if (fill(j + 1, rem - vals[j], cur)) return true;
        cur.pop(); used[j] = false;
      }
      return false;
    }
    return n && go() ? res : (n ? [cards.slice()] : []);
  }
  function plus(cards) { return cards.map(cardLabel).join(' + '); }

  // Short description of a move, e.g. "Build 2\u2660 + 7\u2666 + 5\u2663 for 13" or "Capture with 7\u2660: 3\u2666 + 4\u2663".
  function describeMove(r, m) {
    var L = lookup(r, m);
    if (!L.ok) return '';
    var base = cardLabel(L.card), v = L.card.rank;
    var houseTxt = L.houses.map(function (h) { return 'House ' + h.value; });
    switch (m.kind) {
      case 'throw': return 'Throw ' + base;
      case 'capture': {
        var sets = splitSets(L.loose, v).map(plus).concat(houseTxt);
        return 'Capture with ' + base + ': ' + sets.join(', ');
      }
      case 'build': {
        if (!L.loose.length && L.houses.length) return 'Build ' + base + ' onto House ' + L.houses[0].value + ' (locks it)';
        var bi = buildInfo(L.card, L.loose, L.rest, r.floor.loose, (r.turnCount === 0 && v !== r.bid) ? r.bid : 0);
        var txt = 'Build ' + plus([L.card].concat(L.loose)) + (L.houses.length ? ' + ' + houseTxt.join(' + ') : '');
        if (!bi.ok) return txt;
        txt += ' for ' + (bi.cemented && bi.value < 13 ? 'locked ' : '') + bi.value; // a 13 is always final, so only the other values say "locked"
        if (bi.extra && bi.extra.length) txt += ' (also takes ' + splitSets(bi.extra, bi.value).map(plus).join(', ') + ')';
        return txt;
      }
      case 'cement': return 'Add ' + plus([L.card].concat(L.loose)) + ' to House ' + L.houses[0].value;
      case 'upgrade': {
        var nv = L.houses[0].value + v + sumValues(L.loose);
        return 'Raise House ' + L.houses[0].value + ' to ' + nv + ' with ' + plus([L.card].concat(L.loose));
      }
    }
    return '';
  }
  function applyMove(r, m) {
    var v = validateMove(r, m);
    if (!v.ok) return v;
    var seat = m.seat, team = teamOf(seat);
    var card = v.card, loose = v.loose, houses = v.houses;
    var text = describeMove(r, m);
    var seepPts = 0;

    takeCard(r, seat, card);
    switch (m.kind) {
      case 'throw':
        r.floor.loose.push(card);
        break;
      case 'capture': {
        removeFrom(r.floor.loose, loose);
        removeFrom(r.floor.houses, houses);
        var got = [card].concat(loose);
        houses.forEach(function (h) { got = got.concat(h.cards); });
        r.captured[team] = r.captured[team].concat(got);
        r.capturedBy[seat] = r.capturedBy[seat].concat(got);
        r.lastCapturer = team;
        r.lastCapturerSeat = seat;
        if (r.floor.loose.length === 0 && r.floor.houses.length === 0) {
          seepPts = r.turnCount === 0 ? r.bid : (r.turnCount === TOTAL_TURNS - 1 ? 0 : 50);
          r.seeps[team] += seepPts;
          r.seepCount[team]++;
        }
        break;
      }
      case 'build':
        removeFrom(r.floor.loose, loose);
        removeFrom(r.floor.loose, v.extra || []);
        r.floor.houses.push({ id: 'house' + (++r.houseSeq), cards: [card].concat(loose, v.extra || []), value: v.value, cemented: !!v.cemented || v.value === 13, owner: seat });
        break;
      case 'cement': {
        removeFrom(r.floor.loose, loose);
        var h = houses[0];
        h.cards = h.cards.concat([card], loose);
        h.cemented = true;
        var joinedC = absorbGroups(r.floor.loose.slice(), h.value);
        if (joinedC.length) { removeFrom(r.floor.loose, joinedC); h.cards = h.cards.concat(joinedC); }
        break;
      }
      case 'upgrade': {
        removeFrom(r.floor.loose, loose);
        var uh = houses[0];
        uh.cards = uh.cards.concat([card], loose);
        uh.value = v.value;
        if (uh.value === 13) uh.cemented = true; // a house of 13 is final: nothing is higher
        uh.owner = seat;
        // loose cards of the new value (or sets that add up to it) join the house, so there is only one pile of that value
        var joined = absorbGroups(r.floor.loose.slice(), uh.value);
        if (joined.length) {
          removeFrom(r.floor.loose, joined);
          uh.cards = uh.cards.concat(joined);
          uh.cemented = true;
        }
        break;
      }
    }
    if (m.kind === 'build' || m.kind === 'cement' || m.kind === 'upgrade') mergeSameValueHouses(r);
    r.log.push('Seat ' + seat + ': ' + text + (m.kind === 'capture' && r.floor.loose.length + r.floor.houses.length === 0
      ? ' \u2014 SWEEP' + (seepPts ? ' (+' + seepPts + ')' : ' (0 points on the final turn)') : ''));

    r.turnCount++;
    if (r.turnCount === 1) dealRest(r);
    if (r.turnCount >= TOTAL_TURNS) finishRound(r);
    else r.current = (r.current + 1) % r.n;
    return { ok: true, seepPts: seepPts };
  }

  /* ---------- scoring ---------- */

  function finishRound(r) {
    var leftover = r.floor.loose.slice();
    r.floor.houses.forEach(function (h) { leftover = leftover.concat(h.cards); });
    if (leftover.length && r.lastCapturer !== null) {
      r.captured[r.lastCapturer] = r.captured[r.lastCapturer].concat(leftover);
      if (r.lastCapturerSeat !== null) r.capturedBy[r.lastCapturerSeat] = r.capturedBy[r.lastCapturerSeat].concat(leftover);
      r.log.push('Remaining floor cards (' + leftover.length + ') go to Team ' + 'AB'[r.lastCapturer]);
    }
    r.floor = { loose: [], houses: [] };
    r.phase = 'over';
    r.result = scoreRound(r.captured, r.seeps, r.mode);
  }

  // Pure scoring: captured = [teamACards, teamBCards], seeps = [bonusA, bonusB]
  function scoreRound(captured, seeps, mode) {
    var cardPts = [sumPoints(captured[0]), sumPoints(captured[1])];
    var totals = [cardPts[0] + seeps[0], cardPts[1] + seeps[1]];
    var under9 = mode === 'open2' ? [false, false] : [cardPts[0] < 9, cardPts[1] < 9];
    var diff = Math.abs(totals[0] - totals[1]);
    var winner = totals[0] === totals[1] ? null : (totals[0] > totals[1] ? 0 : 1);
    var instantLoser = under9[0] ? 0 : (under9[1] ? 1 : null);
    return { cardPoints: cardPts, seeps: seeps.slice(), totals: totals, under9: under9,
      instantLoser: instantLoser, diff: diff, roundWinner: winner };
  }

  // Apply a finished deal's result to the match (idempotent).
  // Every game is a single deal: it ends when all players run out of cards. Higher total wins (-1 = draw).
  // 4-player Seep keeps the under-9 rule: a team with fewer than 9 card points loses regardless of seeps.
  function applyRoundResult(match) {
    var r = match.round;
    if (!r || r.phase !== 'over' || r.applied) return;
    r.applied = true;
    var res = r.result;
    match.scores[0] = res.totals[0];
    match.scores[1] = res.totals[1];
    var who = function (t) { return match.mode === 'open2' ? 'Seat ' + t : 'Team ' + 'AB'[t]; };
    if (match.mode !== 'open2' && res.instantLoser !== null) {
      match.winner = 1 - res.instantLoser;
      match.reason = who(res.instantLoser) + ' scored under 9 card points (' + res.cardPoints[res.instantLoser] + ') and loses the Baazi.';
    } else if (res.totals[0] === res.totals[1]) {
      match.winner = -1;
      match.reason = 'Both sides finished level.';
    } else {
      match.winner = res.totals[0] > res.totals[1] ? 0 : 1;
      match.reason = who(match.winner) + ' wins by ' + res.diff + ' points.';
    }
    // The loser deals the next round (4 players: the first seat of the losing team after the current dealer). A draw rotates the deal.
    if (match.winner >= 0) {
      match.wins[match.winner]++;
      for (var k = 1; k <= r.n; k++) {
        var seat = (r.dealer + k) % r.n;
        if (teamOf(seat) === 1 - match.winner) { match.nextDealer = seat; break; }
      }
    } else match.nextDealer = (r.dealer + 1) % r.n;
    match.history.push({ round: match.roundNo, totals: res.totals.slice(), diff: res.diff, scores: match.scores.slice() });
  }
  /* ---------- move enumeration (hints and bots) ---------- */

  function enumerateMoves(r, seat, cardId) {
    var hand = playable(r, seat);
    var card = hand.filter(function (c) { return c.id === cardId; })[0];
    if (!card) return [];
    var rest = hand.filter(function (c) { return c !== card; });
    var v = card.rank;
    var loose = r.floor.loose;
    var vals = loose.map(cardValue);
    var subs = subsetsUpTo(vals, 13, 3000);
    var withEmpty = [[]].concat(subs);
    var moves = [];
    var seen = {};

    function mk(kind, idxs, houses) {
      return { seat: seat, cardId: cardId, kind: kind,
        looseIds: idxs.map(function (i) { return loose[i].id; }),
        houseIds: houses.map(function (h) { return h.id; }) };
    }
    function push(m) {
      var key = m.kind + '|' + m.looseIds.slice().sort().join(',') + '|' + m.houseIds.join(',');
      if (seen[key]) return;
      seen[key] = true; moves.push(m);
    }
    function sumIdx(ix) { return ix.reduce(function (a, i) { return a + vals[i]; }, 0); }

    push(mk('throw', [], []));

    // captures: disjoint collections of subsets that each sum to v, plus all matching houses
    var hs = r.floor.houses.filter(function (h) { return h.value === v; });
    var forced = [];
    if (r.mode === 'open2') vals.forEach(function (x, i) { if (x === v) forced.push(i); });
    var combos = subs.filter(function (ix) { return sumIdx(ix) === v && !ix.some(function (i) { return forced.indexOf(i) >= 0; }); });
    var budget = 400;
    (function rec(start, used) {
      if (budget <= 0) return;
      if (used.length || hs.length) { budget--; push(mk('capture', used.slice(), hs)); }
      if (used.length && hs.length) { push(mk('capture', used.slice(), [])); } // the house is optional
      for (var k = start; k < combos.length; k++) {
        var combo = combos[k];
        if (combo.some(function (i) { return used.indexOf(i) >= 0; })) continue;
        rec(k + 1, used.concat(combo));
        if (budget <= 0) return;
      }
    })(0, forced.slice());
    // capture everything, if possible
    if (r.floor.houses.every(function (h) { return h.value === v; }) &&
        (loose.length === 0 || canPartition(vals, v)) && (loose.length || r.floor.houses.length)) {
      push(mk('capture', loose.map(function (_, i) { return i; }), r.floor.houses));
    }
    // also: capture matching houses only, or loose only (variants)
    if (hs.length && combos.length) { combos.forEach(function (ix) { push(mk('capture', ix, [])); }); }

    // builds (one set, or several equal sets that make a locked house)
    subsetsUpTo(vals, 38, 6000).forEach(function (ix) {
      var t = v + sumIdx(ix);
      for (var H = 13; H >= 9; H--) {
        if (t % H === 0 && holds(rest, H)) { push(mk('build', ix, [])); break; }
      }
    });
    // build on top of a house of the same value with just this card
    r.floor.houses.forEach(function (h) {
      if (h.value === v && v >= 9 && holds(rest, v)) push(mk('build', [], [h]));
    });
    // upgrade (raise another player's uncemented house)
    r.floor.houses.forEach(function (h) {
      withEmpty.forEach(function (ix) {
        var add = v + sumIdx(ix);
        if (!h.cemented) {
          var nv = h.value + add;
          if (nv >= 9 && nv <= 13 && holds(rest, nv)) push(mk('upgrade', ix, [h]));
        }
      });
    });
    return moves.filter(function (m) { return validateMove(r, m).ok; });
  }

  // All legal moves for a seat (respects the bidder's forced first play).
  function legalMoves(r, seat) {
    if (r.phase !== 'play' || r.current !== seat) return [];
    var out = [];
    playable(r, seat).forEach(function (c) {
      out = out.concat(enumerateMoves(r, seat, c.id));
    });
    return out;
  }

  root.Seep = {
    SUITS: SUITS, SUIT_SYM: SUIT_SYM, RANK_LABEL: RANK_LABEL, TOTAL_TURNS: TOTAL_TURNS,
    teamOf: teamOf, cardLabel: cardLabel, cardValue: cardValue, cardPoints: cardPoints,
    sumPoints: sumPoints, sumValues: sumValues, makeDeck: makeDeck, shuffle: shuffle,
    canPartition: canPartition, newRound: newRound, newMatch: newMatch, startRound: startRound,
    bidOptions: bidOptions, setBid: setBid, validateMove: validateMove, applyMove: applyMove,
    describeMove: describeMove, scoreRound: scoreRound, applyRoundResult: applyRoundResult,
    enumerateMoves: enumerateMoves, legalMoves: legalMoves
  };
})(typeof window !== 'undefined' ? window : globalThis);
