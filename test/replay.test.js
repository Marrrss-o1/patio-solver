// Replays recorded and synthetic Poker Patio event streams through the tracker
// and solver, and checks the numbers the solver is given. Run: npm test
const assert = require('assert');
const path = require('path');
const E = require('../src/engine.js');
const T = require('../src/tracker.js');

let failures = 0;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); }
  catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}

// Feed a list of {ev, data, snap} messages; collect solver inputs at each hero turn.
function replay(msgs, db) {
  const t = new T(db || { players: {} });
  const turns = [];
  t.on((type, p) => {
    if (type === 'turn' && p.isHero) {
      const b = t.solverInput('typical');
      turns.push(b);
    }
  });
  for (const m of msgs) {
    if (m.ev === 'hook:attached') { t.snap = m.snap; continue; }
    t.handle(m.ev, m.data, m.snap);
  }
  return { t, turns };
}

// ---------------------------------------------------------------------------
// 1. Real heads-up hand recorded from a private lobby (Hero = s1, button/SB)
// ---------------------------------------------------------------------------
const real = require(path.join(__dirname, 'fixtures/real-hand.json'));

test('real hand: three hero decisions found', () => {
  const { turns } = replay(real);
  assert.strictEqual(turns.length, 3);
  turns.forEach((x) => assert.ok(!x.error, x.error));
});

test('real hand: preflop numbers', () => {
  const x = replay(real).turns[0];
  assert.deepStrictEqual(x.heroCards, ['2h', 'Jc']);
  assert.strictEqual(x.input.pot, 15);
  assert.strictEqual(x.input.toCall, 5);
  assert.strictEqual(x.input.inPosition, true);
  assert.strictEqual(x.input.opponents[0].actions.pre, 'pending');
});

test('real hand: flop facing a bet', () => {
  const x = replay(real).turns[1];
  assert.deepStrictEqual(x.board, ['4s', '9s', 'Js']);
  assert.strictEqual(x.input.pot, 50);
  assert.strictEqual(x.input.toCall, 30);
  assert.deepStrictEqual(x.input.opponents[0].actions, { pre: 'check', flop: 'bet' });
});

test('real hand: turn facing a small bet', () => {
  const x = replay(real).turns[2];
  assert.strictEqual(x.input.pot, 90);
  assert.strictEqual(x.input.toCall, 10);
  assert.deepStrictEqual(x.input.opponents[0].actions, { pre: 'check', flop: 'bet', turn: 'bet' });
});

test('real hand: opponent tally after the hand', () => {
  const { t } = replay(real);
  const tally = t.db.players.V.tally;
  // BB checked preflop (pfFold); bet flop, bet turn, folded to the raise.
  // The fixture ends with the next hand's set_blinds, which ages counts by one decay step.
  near(tally.pfFold, T.DECAY);
  near(tally.bet, 2 * T.DECAY);
  near(tally.fold, T.DECAY);
});

test('tracker: preflop raises carry the raise-to, the chips left behind and the biggest stack still in, in big blinds (sizes.preTo / preBehind / preCover)', () => {
  const { turns } = replay(require(path.join(__dirname, 'fixtures/three-hand-150bb.json')));
  const ann = turns.find((b) => b.input && b.input.board.length === 0).input.opponents.find((o) => o.name === 'Ann');
  assert.deepStrictEqual(ann.sizes, { pre: 2, preTo: 3, preBehind: 147, preCover: 150 });
});

test('tracker: shown preflop all-in re-raises go in tally.jamShows at any board; raises with chips behind do not', () => {
  const t = new T({ players: {} });
  t.snap = { players: [], heroAuthId: 'H' };
  const pl = (pos, id, preBehind) => ({ pos, id, auth: id, name: id, shown: [], seq: { pre: ['raise', '3bet'] }, preTop: 3, sizes: { pre: 25, preTo: 500, preBehind, preCover: 258 } });
  t.hand = { board: [], players: { M: pl('s1', 'M', 0), K: pl('s2', 'K', 200) } };
  for (const [pos, c] of [['s1', 'Jh'], ['s1', 'Js'], ['s2', 'Ah'], ['s2', 'Kh']]) t.onReveal(pos, c);
  assert.deepStrictEqual(t.db.players.M.tally.jamShows.map(({ at, ...x }) => x), [{ cards: ['Jh', 'Js'], pre: '4bet', to: 500, cover: 258 }]);
  assert.ok(t.db.players.M.tally.jamShows[0].at > 0, 'time recorded (v1.8.46)');
  assert.ok(!t.db.players.K || !(t.db.players.K.tally.jamShows || []).length);
});

test('tracker: tagJamShows fills in shown all-in re-raises from stored hands, once', () => {
  const t = new T({ players: { M: { name: 'Mark', tally: {} }, J: { name: 'Jo', tally: {} } } });
  const hand = (t0, cards, behind) => ({
    t: t0, bigBlind: 2, board: [],
    players: [{ name: 'Hero', hero: true, stack: 260, shown: [] }, { name: 'Mark', stack: 600, shown: cards }, { name: 'Jo', stack: 400, shown: ['Ah', 'Kh'] }],
    log: [
      { st: 'pre', who: 'Hero', act: 'sb', amt: 1 }, { st: 'pre', who: 'Mark', act: 'bb', amt: 2 },
      { st: 'pre', who: 'Jo', act: 'raise', amt: 6, to: 6, stack: 400 }, { st: 'pre', who: 'Hero', act: 'fold', amt: 0 },
      { st: 'pre', who: 'Mark', act: '3bet', amt: 598 - behind, to: 600 - behind, stack: 598, allin: !behind }, { st: 'pre', who: 'Jo', act: 'call', amt: 394, to: 400, stack: 394 },
    ],
  });
  // Jo's open isn't a re-raise; Mark's 3-bet keeping 100bb behind isn't all-in.
  assert.strictEqual(t.tagJamShows([hand(2, ['Jh', 'Js'], 0), hand(1, ['Qd', 'Qs'], 200)]), 1);
  assert.deepStrictEqual(t.db.players.M.tally.jamShows, [{ cards: ['Jh', 'Js'], pre: '3bet', to: 300, cover: 200, at: 2 }]);
  assert.ok(!(t.db.players.J.tally.jamShows || []).length);
  assert.strictEqual(t.tagJamShows([hand(2, ['Jh', 'Js'], 0)]), 0, 'already there');
});

test('hand log: every action with amount, pot, stack, advice match and result', () => {
  const t = new T({ players: {} });
  t.on((type, p) => {
    if (type === 'turn' && p.isHero) {
      const b = t.solverInput('typical');
      const r = E.analyzeSync(Object.assign({}, b.input, { iterations: 800, riverIterations: 50, mix: false, seed: 1 }));
      t.noteAdvice(r.best.kind, r.best.ev, r, (sc) => sc.kind + ' ' + Math.round(sc.amount || 0));
    }
  });
  for (const m of real) {
    if (m.ev === 'hook:attached') { t.snap = m.snap; continue; }
    t.handle(m.ev, m.data, m.snap);
  }
  const e = t.db.history[0];
  const acts = e.log.map((x) => `${x.st} ${x.who} ${x.act} ${x.amt}`);
  assert.deepStrictEqual(acts, [
    'pre Hero sb 5', 'pre Testforyou bb 10', 'pre Hero call 5', 'pre Testforyou check 0',
    'flop Testforyou bet 30', 'flop Hero call 30', 'turn Testforyou bet 10', 'turn Hero raise 40', 'turn Testforyou fold 0',
  ]);
  const flopBet = e.log[4];
  assert.strictEqual(flopBet.pot, 20);
  assert.strictEqual(flopBet.potPct, 150);
  assert.strictEqual(flopBet.stack, 980);
  const heroRaise = e.log[7];
  assert.strictEqual(heroRaise.facing, 10);
  assert.strictEqual(heroRaise.pot, 90);
  assert.strictEqual(e.advice.length, 3);
  for (const a of e.advice) {
    assert.ok(a.did, 'hero action matched to advice');
    assert.ok(typeof a.followed === 'boolean');
    assert.ok(a.options.length >= 2 && a.pot > 0 && a.equity > 0);
  }
  assert.strictEqual(e.advice[2].did, 'raise 40');
  assert.strictEqual(e.players.find((p) => p.hero).stack, 1010);
  assert.deepStrictEqual(e.net, { Hero: 50, Testforyou: -50 });
  assert.strictEqual(e.heroNetBB, 5);
});

test('followed: a call matches "Call all-in" advice but not an all-in raise', () => {
  const f = T.followedAdvice;
  assert.strictEqual(f({ kind: 'allin', amount: 40, toCall: 40 }, 'call'), true);
  assert.strictEqual(f({ kind: 'allin', amount: 300, toCall: 40 }, 'call'), false);
  assert.strictEqual(f({ kind: 'allin', amount: 300, toCall: 40 }, 'raise'), true);
  assert.strictEqual(f({ kind: 'raise', amount: 120, toCall: 40 }, 'allin'), true);
  assert.strictEqual(f({ kind: 'call', amount: 40, toCall: 40 }, 'call'), true);
  assert.strictEqual(f({ kind: 'check', amount: 0, toCall: 0 }, 'bet'), false);
});

test('real hand: solver returns a sane recommendation on the turn', () => {
  const x = replay(real).turns[2];
  const r = E.analyzeSync(Object.assign({}, x.input, { iterations: 6000 }));
  assert.ok(['call', 'raise', 'allin'].includes(r.best.kind), 'two pair should not fold to a $10 bet, got ' + r.best.kind);
});

// ---------------------------------------------------------------------------
// 2. Synthetic 3-handed hand: checks seat order, position and opponent order
//    Seats: s1 Hero, s3 Ann (button), s7 Bob. Clockwise = ascending seat number.
//    Button s3 -> SB s7 -> BB s1 (Hero).
// ---------------------------------------------------------------------------
function snap3(h, a, b, states) {
  states = states || {};
  return {
    tableType: 'private', heroAuthId: 'H', bigBlind: 10,
    players: [
      { id: 1, authUserId: 'H', name: 'Hero', stack: h, posType: 's1', playState: states.h || 'playing' },
      { id: 3, authUserId: 'A', name: 'Ann', stack: a, posType: 's3', playState: states.a || 'playing' },
      { id: 7, authUserId: 'B', name: 'Bob', stack: b, posType: 's7', playState: states.b || 'playing' },
    ],
  };
}
const three = [];
const push = (ev, data, snap) => three.push({ ev, data, snap });
let s = snap3(1000, 1000, 1000);
push('game:stage_began', { stageType: 'set_blinds' }, s);
push('game:dealer_updated', { dealerSeatPos: 's3' }, s);
push('game:small_blind_paid', { amount: 5, playerId: 7 }, s);
push('game:big_blind_paid', { amount: 10, playerId: 1 }, s);
push('game:cards_dealt_to_player', [{ playerPos: 's1', cardData: { uniqueID: 11 } }, { playerPos: 's1', cardData: { uniqueID: 12 } }], s);
push('game:update_card_data', { cardData: { uniqueID: 11, suite: 'spades', value: 'A' } }, s);
push('game:update_card_data', { cardData: { uniqueID: 12, suite: 'hearts', value: 'K' } }, s);
push('game:stage_began', { stageType: 'pre_flop' }, s);
push('player:game:action_taken', { playerID: 3, actionType: 'raise', makeBetValue: 30 }, s); // Ann opens to 30
push('player:game:action_taken', { playerID: 7, actionType: 'call', makeBetValue: 25 }, snap3(990, 1000, 995)); // Bob calls from SB
s = snap3(990, 970, 970);
push('game:player_turn_started', { playerID: 1 }, s); // Hero in BB facing 30
push('player:game:action_taken', { playerID: 1, actionType: 'call', makeBetValue: 20 }, s);
push('game:stage_began', { stageType: 'flop' }, snap3(970, 970, 970));
push('game:cards_deal_to_stack', [
  { emitData: { stackID: 'community_stack', cardData: { suite: 'diamonds', value: 'K' } } },
  { emitData: { stackID: 'community_stack', cardData: { suite: 'clubs', value: '7' } } },
  { emitData: { stackID: 'community_stack', cardData: { suite: 'hearts', value: '2' } } },
], snap3(970, 970, 970));
push('player:game:action_taken', { playerID: 7, actionType: 'check', makeBetValue: 0 }, snap3(970, 970, 970)); // Bob (SB) first
push('game:player_turn_started', { playerID: 1 }, snap3(970, 970, 970)); // Hero next, Ann (button) behind

test('3-handed: preflop pot, price and opponent order', () => {
  const { turns } = replay(three);
  const x = turns[0];
  assert.ok(!x.error, x.error);
  assert.strictEqual(x.input.pot, 70);       // 30 + 30 + 10
  assert.strictEqual(x.input.toCall, 20);
  assert.deepStrictEqual(x.input.opponents.map((o) => o.name), ['Ann', 'Bob']); // act after hero: s3 then s7
  assert.strictEqual(x.input.opponents[0].actions.pre, 'raise');
  assert.strictEqual(x.input.opponents[1].actions.pre, 'call');
});

test('3-handed: hero is out of position on the flop (button still to act)', () => {
  const x = replay(three).turns[1];
  assert.strictEqual(x.input.pot, 90);
  assert.strictEqual(x.input.toCall, 0);
  assert.strictEqual(x.input.inPosition, false);
  assert.deepStrictEqual(x.input.opponents.map((o) => o.name), ['Ann', 'Bob']);
  assert.deepStrictEqual(x.input.opponents[1].actions, { pre: 'call', flop: 'check' });
  assert.strictEqual(x.input.opponents[0].actions.flop, '');
});

test('3-handed: solver handles two opponents', () => {
  const x = replay(three).turns[1];
  const r = E.analyzeSync(Object.assign({}, x.input, { iterations: 4000 }));
  assert.strictEqual(r.opponents.length, 2);
  assert.ok(r.best && typeof r.best.ev === 'number');
});

// ---------------------------------------------------------------------------
// 3. Synthetic heads-up hand to showdown: Vic calls an open, check-calls the
//    c-bet, bets pot on the turn and 1/6 pot on the river, then shows 7c6c.
// ---------------------------------------------------------------------------
const sd = require(path.join(__dirname, 'fixtures/synth-showdown.json'));

test('showdown hand: detailed tallies', () => {
  const t = replay(sd).t.db.players.V.tally;
  assert.strictEqual(t.pf3betOpp, 1);
  assert.strictEqual(t.pf3bet, 0);
  assert.deepStrictEqual(t.st.flop, { check: 1, bet: 0, call: 1, raise: 0, fold: 0 });
  assert.strictEqual(t.st.turn.bet, 1);
  assert.strictEqual(t.st.river.bet, 1);
  assert.strictEqual(t.vs.medium.call, 1);            // called 30 into 60
  assert.strictEqual(t.vs.medium.fn, 1);              // ... a half-pot bet, kept for the size read
  assert.ok(Math.abs(t.vs.medium.fs - 0.5) < 1e-9);
  assert.strictEqual(t.vsCbet, 1);
  assert.strictEqual(t.foldCbet, 0);
  assert.strictEqual(t.betSize.n, 2);
  assert.ok(Math.abs(t.betSize.sum - (1 + 60 / 360)) < 1e-9);
  assert.strictEqual(t.sawFlop, 1);
  assert.strictEqual(t.wtsd, 1);
});

test('showdown hand: revealed cards are logged with their bets', () => {
  const shows = replay(sd).t.db.players.V.tally.shows;
  assert.strictEqual(shows.length, 1);
  assert.deepStrictEqual(shows[0].cards, ['7c', '6c']);
  assert.deepStrictEqual(shows[0].board, ['Kd', '8h', '2s', '3d', 'Ac']);
  assert.deepStrictEqual(shows[0].agg, [{ n: 4, frac: 1 }, { n: 5, frac: 0.17 }]);
});

test('showdown hand: the show records whether hero was in and what they put in (heroPotShows)', () => {
  const t = new T({ players: {} });
  t.scorer = (show, tally) => E.scoreShow(show, tally, 'typical', t.poolTally());
  t.fitVersion = E.FIT_VERSION;
  for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
  const sh = t.db.players.V.tally.shows[0];
  assert.deepStrictEqual(sh.hp, { in: true, put: 24 }); // check-called the flop, 24bb in, hero to showdown
  const hps = t.heroPotShows();
  assert.strictEqual(hps.hiN, 1); assert.strictEqual(hps.hoN, 0);
  assert.deepStrictEqual(hps.hi, sh.fit.tl);
  sh.actions.flop = 'bet'; // flop aggression: not counted
  assert.strictEqual(t.heroPotShows().hiN, 0);
});

test('shows saved before v1.8.9 get their hp from the stored hands (tagHeroPot)', () => {
  const t = new T({ players: {} });
  for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
  const sh = t.db.players.V.tally.shows[0], hist = t.db.history;
  const want = sh.hp;
  delete sh.hp;
  assert.strictEqual(t.tagHeroPot([]), 0);
  assert.strictEqual(sh.hp, undefined);
  assert.strictEqual(t.tagHeroPot(JSON.parse(JSON.stringify(hist))), 1);
  assert.deepStrictEqual(sh.hp, want);
  assert.strictEqual(t.tagHeroPot(hist), 0, 'tagged shows are left alone');
  // A show made before the river (an all-in) matches the hand by the board's first cards.
  delete sh.hp; const full = sh.board; sh.board = full.slice(0, 3);
  assert.strictEqual(t.tagHeroPot(hist), 1);
  assert.deepStrictEqual(sh.hp, want);
  delete sh.hp; sh.board = ['Kd', '8h', '3s']; // a different board: no match
  assert.strictEqual(t.tagHeroPot(hist), 0);
  sh.board = full;
});

test('showdown hand: bet sizes reach the solver input', () => {
  const x = replay(sd).turns[3];
  assert.strictEqual(x.input.pot, 420);
  assert.strictEqual(x.input.toCall, 60);
  // preCallTo (v1.8.65, CALL_WIDTH): the raise-to they called preflop, in big blinds.
  assert.deepStrictEqual(x.input.opponents[0].sizes, { preCallTo: 3, turn: 1, river: 0.17 });
});

test('showdown hand: hero c-bet is counted as hero being the preflop raiser', () => {
  const x = replay(sd).turns[1];
  assert.strictEqual(x.input.opponents[0].pfAggressor, false);
});

test('hand log: shown hands carry how well the read fit, and running accuracy', () => {
  const t = new T({ players: {} });
  t.scorer = (show, tally) => E.scoreShow(show, tally, 'typical');
  for (const m of sd) {
    if (m.ev === 'hook:attached') { t.snap = m.snap; continue; }
    t.handle(m.ev, m.data, m.snap);
  }
  const v = t.db.history[0].players.find((p) => !p.hero);
  assert.ok(v.fit && v.fit.top >= 0 && v.fit.top <= 1, JSON.stringify(v.fit));
  assert.strictEqual(v.accuracy.n, 1);
});

test('preflop: big raises faced and called are counted', () => {
  const snap = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 100, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 100, posType: 's2', playState: 'playing' }] };
  const t = new T({ players: {} });
  t.snap = snap;
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 29 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 28 }],
  ]) t.handle(ev, data, snap);
  const tally = t.db.players.V.tally;
  assert.strictEqual(tally.pfBigOpp, 1);
  assert.strictEqual(tally.pfBigCall, 1);
});

test('old saved reads get the new fields', () => {
  const db = { players: { V: { name: 'Vic', tally: { pfFold: 3, pfCall: 2, pfRaise: 1, check: 4, bet: 2, call: 1, raise: 0, fold: 3 } } } };
  const t = replay(sd, db).t.db.players.V.tally;
  near(t.pfFold, 3 * T.DECAY);
  near(t.pfCall, 2 * T.DECAY + 1);
  assert.strictEqual(t.shows.length, 1);
  assert.strictEqual(t.st.river.bet, 1);
});

// ---------------------------------------------------------------------------
// 4. Engine: opponent modelling from the new reads
// ---------------------------------------------------------------------------
const C = (s) => s.split(' ').map(E.parseCard);
const tallyWith = (extra) => Object.assign(T.blankTally(), { pfFold: 60, pfCall: 45, pfRaise: 25, check: 60, bet: 36, call: 30, raise: 6, fold: 36 }, extra);
const bluffShow = { cards: ['7c', '6c'], board: ['Kd', '8h', '2s', '3d', 'Ac'], agg: [{ n: 4, frac: 1 }, { n: 5, frac: 1 }] };
const valueShow = { cards: ['Ah', 'Kc'], board: ['Kd', '8h', '2s', '3d', 'Ac'], agg: [{ n: 4, frac: 1 }, { n: 5, frac: 1 }] };

test('engine: shown hands are classified as value or bluff', () => {
  const c = E.classifyShows([bluffShow, valueShow]);
  assert.strictEqual(c.bluff, 2);
  assert.strictEqual(c.value, 2);
  assert.strictEqual(c.bigBluff, 2);
});

test('engine: bluffs at showdown lower the value share of big bets', () => {
  const plain = E.computeStats(tallyWith({}), 'typical');
  const bluffer = E.computeStats(tallyWith({ shows: Array(6).fill(0).map(() => ({ ...bluffShow })) }), 'typical');
  const honest = E.computeStats(tallyWith({ shows: Array(6).fill(0).map(() => ({ ...valueShow })) }), 'typical');
  assert.ok(bluffer.valueShareBig < plain.valueShareBig - 0.15, `${bluffer.valueShareBig} vs ${plain.valueShareBig}`);
  assert.ok(honest.valueShareBig > plain.valueShareBig);
  assert.strictEqual(bluffer.shown.bluffs, 12);
});

test('engine: fold rate follows the bet sizes they actually fold to, slowly', () => {
  // Never folds to small bets, always folds to big ones, seen n times at each size.
  const sized = (n) => E.computeStats(tallyWith({ vs: { small: { fold: 0, call: n, raise: 0 }, medium: { fold: n / 2, call: n / 2, raise: 0 }, large: { fold: n, call: 0, raise: 0 } } }), 'typical');
  const base = E.computeStats(tallyWith({}), 'typical');
  const st = sized(30);
  assert.ok(E.foldAtSize(st, 0.33, 3) < E.foldAtSize(base, 0.33, 3) - 0.1);
  assert.ok(E.foldAtSize(st, 1.2, 3) > E.foldAtSize(base, 1.2, 3) + 0.06);
  assert.ok(E.foldAtSize(st, 0.33, 3) < E.foldAtSize(st, 0.66, 3));
  assert.ok(E.foldAtSize(st, 0.66, 3) < E.foldAtSize(st, 1.2, 3));
  // A few bets of each size barely move it: in the logs, how a friend answers one size compared
  // with the others was noise at home-game sample sizes (their fold rate by street is not).
  const few = sized(5);
  for (const f of [0.33, 0.66, 1.2]) assert.ok(Math.abs(E.foldAtSize(few, f, 3) - E.foldAtSize(base, f, 3)) < 0.04, `size ${f}`);
});

test('engine: per-street reads move that street most, and the others a little', () => {
  const base = E.computeStats({}, 'typical');
  const st = E.computeStats(tallyWith({ fold: 76, st: { flop: { check: 0, bet: 0, call: 0, raise: 0, fold: 0 }, turn: { check: 0, bet: 0, call: 0, raise: 0, fold: 0 }, river: { check: 0, bet: 0, call: 0, raise: 0, fold: 40 } } }), 'typical');
  const moved = (n) => st.byStreet[n].foldToBet - base.byStreet[n].foldToBet;
  assert.ok(st.byStreet[5].foldToBet > st.byStreet[3].foldToBet + 0.2);
  // Folding every river bet says something about their flop folds too (one fold tendency per
  // player), but much less than about the river.
  assert.ok(moved(3) > 0 && moved(5) > 2 * moved(3), `${moved(3)} ${moved(5)}`);
});

test('reads: a new player starts as the average home player, with street and position effects', () => {
  const st = E.computeStats({}, 'typical');
  const H = E.READ_PRIORS.home;
  assert.ok(Math.abs(st.vpip - H.vpip.mu.all) < 1e-9);
  assert.ok(st.byPos.late.vpip > st.byPos.blinds.vpip);
  assert.ok(st.byStreet[5].betFreq > st.byStreet[3].betFreq, 'friends bet the river more often than the flop');
  // A few hands move the read part of the way; many hands move it close to what they do.
  const loose = (n) => E.computeStats(Object.assign(T.blankTally(), { pfCall: n, pos: { late: { n, vpip: n, pfr: 0 }, early: { n: 0, vpip: 0, pfr: 0 }, blinds: { n: 0, vpip: 0, pfr: 0 } } }), 'typical');
  assert.ok(loose(5).vpip > st.vpip && loose(5).vpip < loose(50).vpip && loose(50).vpip > 0.9);
  // Solid (hero's own range) is the old, tighter typical prior.
  assert.ok(E.computeStats({}, 'solid').vpip < 0.3);
});

test('reads: pooled counts from the table move a new player toward this table', () => {
  const tight = tallyWith({ pfFold: 150, pfCall: 30, pfRaise: 20, pos: { early: { n: 0, vpip: 0, pfr: 0 }, late: { n: 0, vpip: 0, pfr: 0 }, blinds: { n: 0, vpip: 0, pfr: 0 } } });
  const fresh = E.computeStats({}, 'typical', E.poolTally([tight, tight]));
  assert.ok(fresh.vpip < E.computeStats({}, 'typical').vpip - 0.1, String(fresh.vpip));
  // The player's own counts are taken back out of the pool, so they are not counted twice.
  const self = E.computeStats(tight, 'typical', E.poolTally([tight]));
  near(self.vpip, E.computeStats(tight, 'typical').vpip);
});

test('reads: predictAction gives a distribution, and the tracker scores reads on every action', () => {
  const st = E.computeStats({}, 'typical');
  for (const d of [{ kind: 'pf', pos: 'late' }, { kind: 'open', n: 3, cbet: true }, { kind: 'face', n: 5, frac: 0.5, aggLine: true }]) {
    const p = E.predictAction(st, d);
    const tot = Object.values(p).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(tot - 1) < 1e-9 && Object.values(p).every((x) => x >= 0), JSON.stringify(p));
  }
  const t = new T({ players: {} });
  t.predictor = E.makePredictor(() => 'typical', () => t.poolTally());
  for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
  const pred = t.db.players.V.tally.pred;
  assert.ok(pred.n >= 4 && pred.read > 0 && pred.pop > 0, JSON.stringify(pred));
  assert.ok(T.predSummary(t.db.players.V.tally).n >= 4);
});

test('reads: after checking a street they fold more and check-raise less; facing a lead they raise more', () => {
  const base = E.computeStats(tallyWith({}), 'typical');
  const checked = E.computeStats(tallyWith({}), 'typical', null, { street: 4, line: 'checked' });
  const unacted = E.computeStats(tallyWith({}), 'typical', null, { street: 4, line: 'unacted' });
  assert.ok(checked.byStreet[4].foldToBet > base.byStreet[4].foldToBet + 0.02);
  assert.ok(checked.byStreet[4].raiseFreq < 0.7 * base.byStreet[4].raiseFreq);
  assert.ok(unacted.byStreet[4].raiseFreq > 1.2 * base.byStreet[4].raiseFreq);
  assert.ok(Math.abs(unacted.byStreet[4].foldToBet - base.byStreet[4].foldToBet) < 1e-9);
  // Only that street moves.
  for (const n of [3, 5]) assert.ok(Math.abs(checked.byStreet[n].foldToBet - base.byStreet[n].foldToBet) < 1e-9 && Math.abs(checked.byStreet[n].raiseFreq - base.byStreet[n].raiseFreq) < 1e-9);
  assert.ok(E.foldAtSize(checked, 0.5, 4) > E.foldAtSize(base, 0.5, 4));
  // predictAction reads the same thing from d.checked.
  const st = E.computeStats({}, 'typical');
  const d = { kind: 'face', n: 4, frac: 0.5 };
  const p0 = E.predictAction(st, d), pc = E.predictAction(st, Object.assign({ checked: true }, d)), pu = E.predictAction(st, Object.assign({ checked: false }, d));
  assert.ok(pc.fold > p0.fold && pc.raise < p0.raise && pu.raise > p0.raise && Math.abs(pu.fold - p0.fold) < 1e-12);
  // The tracker tells the predictor which of the two it was.
  const mk = () => ({ tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 200, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' }] });
  const t = new T({ players: {} });
  const seen = [];
  t.predictor = (tally, dd) => { if (dd.kind === 'face') seen.push([dd.n, dd.checked]); return [{ fold: 0.5, call: 0.4, raise: 0.1 }, { fold: 0.5, call: 0.4, raise: 0.1 }]; };
  const snap = mk();
  // Heads-up the dealer (s1, Hero) posts the small blind and acts last after the flop.
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'call', makeBetValue: 1 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'check', makeBetValue: 0 }],
    ['game:stage_began', { stageType: 'flop' }],
    ['player:game:action_taken', { playerID: 2, actionType: 'check', makeBetValue: 0 }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 2 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 2 }],
    ['game:stage_began', { stageType: 'turn' }],
    ['player:game:action_taken', { playerID: 2, actionType: 'check', makeBetValue: 0 }],
    ['player:game:action_taken', { playerID: 1, actionType: 'check', makeBetValue: 0 }],
    ['game:stage_began', { stageType: 'river' }],
  ]) t.handle(ev, data, snap);
  assert.deepStrictEqual(seen, [[3, true]], JSON.stringify(seen));
});

test('reads: vsOpen counts the response to a single open by its size', () => {
  const mk = () => ({ tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 200, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' }] });
  const t = new T({ players: {} });
  const snap = mk();
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 7 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 6 }],
  ]) t.handle(ev, data, snap);
  const vo = t.db.players.V.tally.vsOpen;
  assert.strictEqual(vo.large.call, 1, JSON.stringify(vo));
  // A limper calling a raise is not a response to an open (they keep most of their limping range).
  const t3 = new T({ players: {} });
  const snap3 = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 200, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' },
    { id: 3, authUserId: 'W', name: 'Wes', stack: 200, posType: 's3', playState: 'playing' }] };
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 2 }], ['game:big_blind_paid', { amount: 2, playerId: 3 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'fold', makeBetValue: 0 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 1 }],
    ['player:game:action_taken', { playerID: 3, actionType: 'raise', makeBetValue: 6 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 6 }],
  ]) t3.handle(ev, data, snap3);
  const vo3 = t3.db.players.V.tally.vsOpen;
  assert.strictEqual(vo3.large.call + vo3.medium.call + vo3.small.call, 0, JSON.stringify(vo3));
  const st = E.computeStats(Object.assign(T.blankTally(), { vsOpen: { small: { fold: 0, call: 0, raise: 0 }, medium: { fold: 0, call: 0, raise: 0 }, large: { fold: 20, call: 0, raise: 0 } } }), 'typical');
  assert.ok(st.vsOpen.large.cont < 0.2 && st.vsOpen.small.cont > 0.5, JSON.stringify(st.vsOpen));
});

test('reads: answers to 8bb+ opens and shoves are kept apart from 4bb opens (vsOpenSplit, v1.8.20, off by default)', () => {
  // A 10bb shove answered: counted in 'huge', not in 'large'.
  const t = new T({ players: {} });
  const snap = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 20, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' }] };
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 19 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'fold', makeBetValue: 0 }],
  ]) t.handle(ev, data, snap);
  const vo = t.db.players.V.tally.vsOpen;
  assert.strictEqual(vo.huge.fold, 1, JSON.stringify(vo));
  assert.strictEqual(vo.large.fold + vo.large.call + vo.large.raise, 0, JSON.stringify(vo));
  // A player who calls 4bb opens and folds every shove: each size gets its own read.
  const f = (n) => ({ fold: n, call: 0, raise: 0 }), c = (n) => ({ fold: 0, call: n, raise: 0 });
  const tally = Object.assign(T.blankTally(), { pfBigOpp: 20, pfBigCall: 0, vsOpen: { small: f(0), medium: f(0), large: c(20), huge: f(20) } });
  const st = E.computeStats(tally, 'typical');
  const open4 = E.predictAction(st, { kind: 'vo', toBB: 4, vsOpenSplit: true }), shove = E.predictAction(st, { kind: 'vo', toBB: 15, vsOpenSplit: true });
  assert.ok(open4.fold < 0.25, JSON.stringify(open4));
  assert.ok(shove.fold > 0.75, JSON.stringify(shove));
  // The old single bucket ('largeAll', the default) mixes the two.
  assert.ok(st.vsOpen.largeAll.cont > 0.35 && st.vsOpen.largeAll.cont < 0.65, JSON.stringify(st.vsOpen.largeAll));
  const off4 = E.predictAction(st, { kind: 'vo', toBB: 4 }), offFalse = E.predictAction(st, { kind: 'vo', toBB: 4, vsOpenSplit: false });
  assert.deepStrictEqual(off4, offFalse);
  assert.ok(off4.fold > open4.fold + 0.2, JSON.stringify(off4));
});

test('preflop: a big blind yet to act holds an untilted dealt hand (pendingTilt: false, off by default)', () => {
  // Small blind opens to 4bb heads-up; the big blind's learned answer to opens that size continues 37%.
  const tally = Object.assign(T.blankTally(), { vsOpen: { small: { fold: 0, call: 0, raise: 0 }, medium: { fold: 0, call: 0, raise: 0 }, large: { fold: 25, call: 15, raise: 0 } } });
  const spot = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah 6h'), board: [], pot: 3, toCall: 1, stack: 120, bigBlind: 2, mix: false, seed: 1,
    heroPosition: 'blinds', inPosition: true, opponents: [{ name: 'V', tally, actions: { pre: 'pending' }, position: 'blinds' }], iterations: 6000 }, extra));
  const foldAt = (r) => r.scenarios.find((s) => s.kind !== 'fold' && s.amount === 7).foldPct;
  const cont = E.computeStats(tally, 'typical').vsOpen.largeAll.cont;
  const tilted = foldAt(spot()), untilted = foldAt(spot({ pendingTilt: false }));
  // With the home prior's passive tilt the dealt hand leans weak, so the Monte Carlo folded far more than the read says.
  assert.ok(Math.abs(untilted - (1 - cont)) < 0.04, `untilted ${untilted} vs read ${1 - cont}`);
  assert.ok(tilted > untilted + 0.05, `tilted ${tilted} vs untilted ${untilted}`);
  // Off by default: no input and pendingTilt true read the same.
  assert.strictEqual(foldAt(spot({ pendingTilt: true })), tilted);
});

test('preflop: on a two-player table both switches are on (pendingTilt false, pfLimpCurve), elsewhere off', () => {
  const tally = Object.assign(T.blankTally(), { vsOpen: { small: { fold: 0, call: 0, raise: 0 }, medium: { fold: 0, call: 0, raise: 0 }, large: { fold: 25, call: 15, raise: 0 } } });
  const open = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah 6h'), board: [], pot: 3, toCall: 1, stack: 120, bigBlind: 2, mix: false, seed: 1,
    heroPosition: 'blinds', inPosition: true, opponents: [{ name: 'V', tally, actions: { pre: 'pending' }, position: 'blinds' }], iterations: 6000 }, extra));
  const foldAt = (r) => r.scenarios.find((s) => s.kind !== 'fold' && s.amount === 7).foldPct;
  const two = ['Hero', 'V'], three = ['X', 'Hero', 'V'];
  const base = foldAt(open());
  assert.strictEqual(foldAt(open({ seats: two })), foldAt(open({ seats: two, pendingTilt: false, pfLimpCurve: true })));
  assert.ok(foldAt(open({ seats: two })) < base - 0.05, `${foldAt(open({ seats: two }))} vs ${base}`);
  // Off with pfHeadsUp false, an explicit pendingTilt, or a bigger table.
  assert.strictEqual(foldAt(open({ seats: two, pfHeadsUp: false })), base);
  assert.strictEqual(foldAt(open({ seats: two, pendingTilt: true })), base);
  assert.strictEqual(foldAt(open({ seats: three })), base);
  // Hero raises over the small blind's limp: the limper answers from the size curve on two seats only.
  const limp = (extra) => E.analyzeSync(Object.assign({ hero: C('Kd 9s'), board: [], pot: 4, toCall: 0, stack: 120, bigBlind: 2, heroBet: 2, mix: false,
    seed: 1, heroPosition: 'blinds', inPosition: false, opponents: [{ name: 'V', tally: T.blankTally(), actions: { pre: 'call' }, position: 'button', bet: 2 }],
    iterations: 6000 }, extra));
  const folds = (r) => r.scenarios.filter((s) => s.kind === 'bet' || s.kind === 'raise').map((s) => s.foldPct);
  assert.deepStrictEqual(folds(limp({ seats: two })), folds(limp({ pfLimpCurve: true })));
  assert.deepStrictEqual(folds(limp({ seats: three })), folds(limp()));
  assert.ok(folds(limp({ seats: two }))[0] < folds(limp())[0] - 0.2, JSON.stringify([folds(limp({ seats: two })), folds(limp())]));
});

test('reads: a bet that then calls a raise reads stronger than a plain bet', () => {
  assert.strictEqual(T.streetAction(['bet', 'call'], 4), 'betcall');
  assert.strictEqual(T.streetAction(['bet'], 4), 'bet');
  assert.strictEqual(T.streetAction(['check', 'call'], 4), 'checkcall');
  const board = C('Ks 9d Kh 6d');
  const st = E.computeStats(T.blankTally(), 'typical');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board.slice(0, 3)), 4: E.boardStrength(board) };
  const mean = (W) => { let a = 0, w = 0; for (let k = 0; k < W.length; k++) if (W[k] > 0 && strengths[4].hs[k] >= 0) { a += W[k] * strengths[4].hs[k]; w += W[k]; } return a / w; };
  const bet = E.buildRange(st, { pre: 'call', flop: 'check', turn: 'bet' }, strengths, board);
  const betcall = E.buildRange(st, { pre: 'call', flop: 'check', turn: 'betcall' }, strengths, board);
  assert.ok(mean(betcall) > mean(bet) + 0.03, mean(bet) + ' vs ' + mean(betcall));
});

test('reads: a raise that then calls a re-raise reads stronger than a plain raise (v1.8.10)', () => {
  assert.strictEqual(T.streetAction(['raise', 'call'], 3), 'raisecall');
  assert.strictEqual(T.streetAction(['check', 'raise', 'call'], 3), 'checkraisecall');
  assert.strictEqual(T.streetAction(['bet', 'raise'], 3), 'betraise');
  assert.strictEqual(T.streetAction(['raise', 'raise'], 3), 'reraise');
  assert.strictEqual(T.streetAction(['check', 'raise', 'raise', 'call'], 3), 'reraisecall');
  assert.strictEqual(T.streetAction(['raise'], 3), 'raise');
  assert.strictEqual(T.streetAction(['call', 'raise'], 3), 'raise');
  const board = C('8h Td 3h');
  const st = E.computeStats(T.blankTally(), 'typical');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board) };
  const mean = (W) => { let a = 0, w = 0; for (let k = 0; k < W.length; k++) if (W[k] > 0 && strengths[3].hs[k] >= 0) { a += W[k] * strengths[3].hs[k]; w += W[k]; } return a / w; };
  const raise = E.buildRange(st, { pre: 'raise', flop: 'raise' }, strengths, board);
  const raisecall = E.buildRange(st, { pre: 'raise', flop: 'raisecall' }, strengths, board);
  assert.ok(mean(raisecall) > mean(raise) + 0.02, mean(raise) + ' vs ' + mean(raisecall));
});

test('reads: a re-raise war after the flop reads stronger than one raise (v1.8.10)', () => {
  // 2 Nov: meww raised hero's flop bet on 4h 6c 7d and re-raised hero's raise; K6 (one pair) was read at 61%.
  const board = C('4h 6c 7d');
  const st = E.computeStats(T.blankTally(), 'typical');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board) };
  const mean = (W) => { let a = 0, w = 0; for (let k = 0; k < W.length; k++) if (W[k] > 0 && strengths[3].hs[k] >= 0) { a += W[k] * strengths[3].hs[k]; w += W[k]; } return a / w; };
  const raise = mean(E.buildRange(st, { pre: 'call', flop: 'raise' }, strengths, board, { flop: 0.5 }));
  const reraise = mean(E.buildRange(st, { pre: 'call', flop: 'reraise' }, strengths, board, { flop: 0.5 }));
  const betraise = mean(E.buildRange(st, { pre: 'call', flop: 'betraise' }, strengths, board, { flop: 0.5 }));
  assert.ok(reraise > raise + 0.05, raise + ' vs ' + reraise);
  assert.ok(betraise > raise + 0.05, raise + ' vs ' + betraise);
  const off = Object.assign({}, st, { reraiseLines: false });
  assert.ok(Math.abs(mean(E.buildRange(off, { pre: 'call', flop: 'reraise' }, strengths, board, { flop: 0.5 })) - raise) < 1e-9);
});

test('a player who checked and still owes the bet answers hero\'s call (v1.8.10)', () => {
  // 2 Nov: Dew666 checked, etestraight bet, hero to call with Dew666 still to answer. The call treated Dew666 as in for free.
  const tally = Object.assign(T.blankTally(), { check: 20, bet: 10, call: 10, raise: 3, fold: 15 });
  const input = {
    hero: C('Ad Js'), board: C('2s Qs 9s'), pot: 60, toCall: 20, stack: 300, bigBlind: 2, iterations: 4000, mix: false, seed: 3,
    heroBet: 0, heroCommitted: 20,
    opponents: [
      { name: 'Checker', tally, actions: { pre: 'raise', flop: 'check' }, committed: 20, stack: 280, bet: 0, heroIP: false },
      { name: 'Bettor', tally, actions: { pre: 'call', flop: 'bet' }, committed: 40, stack: 260, bet: 20, heroIP: true },
    ],
  };
  const call = (r) => r.ranked.find((s) => s.kind === 'call');
  const on = call(E.analyzeSync(input)), off = call(E.analyzeSync(Object.assign({}, input, { checkersFace: false })));
  assert.ok(on.oppFolds[0] > 0.2 * on.n, 'checker folds to the bet ' + on.oppFolds[0] / on.n);
  assert.strictEqual(off.oppFolds[0], 0);
});

test('commitment: players with most of their stack in fold less; a bet leaving 2 chips is an all-in (v1.8.10)', () => {
  // 2 Nov: KQs king-high on 8h Td 3h 6d against meww, who raised the flop and called a re-raise (163 in, 110 behind).
  const tally = Object.assign(T.blankTally(), { check: 27, bet: 16, call: 9, raise: 6, fold: 22 });
  const input = (extra) => Object.assign({
    hero: C('Qc Kc'), board: C('8h Td 3h 6d'), pot: 327, toCall: 0, stack: 110, bigBlind: 2, inPosition: false,
    opponents: [{ name: 'V', tally, actions: { pre: 'raise', flop: 'raisecall', turn: '' }, sizes: { pre: 2, flop: 0.3 }, committed: 163, stack: 110, bet: 0 }],
    heroActions: { pre: '3bet', flop: 'raise', turn: '' }, heroBet: 0, heroCommitted: 163, iterations: 6000, chipTilt: false, mix: false, seed: 1,
  }, extra || {});
  const on = E.analyzeSync(input()), off = E.analyzeSync(input({ commitFold: false }));
  const bet = (r) => r.ranked.find((s) => s.kind !== 'check');
  assert.ok(on.ranked.every((s) => s.kind === 'check' || s.kind === 'allin'), on.ranked.map((s) => s.kind + ' ' + s.amount).join(', '));
  assert.ok(bet(on).foldPct < bet(off).foldPct - 0.08, bet(on).foldPct + ' vs ' + bet(off).foldPct);
  assert.strictEqual(on.best.kind, 'check', on.ranked.map((s) => s.label + ' ' + s.amount + ' ' + Math.round(s.ev)).join(', '));
  // Multiway decisions keep the plain read unless input.commitHUOnly is false (it lost multiway in the simulator).
  const mw = (extra) => input(Object.assign({
    pot: 490, stack: 300, heroCommitted: 163,
    opponents: [
      { name: 'V', tally, actions: { pre: 'raise', flop: 'raisecall', turn: '' }, sizes: { pre: 2, flop: 0.3 }, committed: 163, stack: 110, bet: 0 },
      { name: 'W', tally, actions: { pre: 'call', flop: 'call', turn: '' }, committed: 163, stack: 300, bet: 0, heroIP: true },
    ],
  }, extra || {}));
  const mwOn = bet(E.analyzeSync(mw())), mwOff = bet(E.analyzeSync(mw({ commitFold: false }))), mwAll = bet(E.analyzeSync(mw({ commitHUOnly: false })));
  assert.strictEqual(mwOn.foldPct, mwOff.foldPct);
  assert.ok(mwAll.foldPct < mwOff.foldPct - 0.03, mwAll.foldPct + ' vs ' + mwOff.foldPct);
});

test('re-raising a flop raiser: they rarely fold, so king-high calls instead of re-raising (v1.8.10)', () => {
  // 2 Nov: hero c-bet 16 with KQs on 8h Td 3h, meww raised to 40 (23 in before the flop, 250 behind).
  const tally = Object.assign(T.blankTally(), { check: 27, bet: 16, call: 9, raise: 6, fold: 22 });
  const input = (extra) => Object.assign({
    hero: C('Qc Kc'), board: C('8h Td 3h'), pot: 103, toCall: 24, stack: 234, bigBlind: 2, inPosition: false,
    opponents: [{ name: 'V', tally, actions: { pre: 'raise', flop: 'raise' }, sizes: { pre: 2, flop: 0.3 }, committed: 63, stack: 210, bet: 40 }],
    heroActions: { pre: '3bet', flop: 'bet' }, heroBet: 16, heroCommitted: 39, iterations: 6000, mix: false, seed: 1,
  }, extra || {});
  const raise = (r) => r.ranked.find((s) => s.kind === 'raise');
  const on = E.analyzeSync(input()), old = E.analyzeSync(input({ reraiseRaiserFold: false }));
  assert.ok(raise(on).foldPct < raise(old).foldPct - 0.1, raise(on).foldPct + ' vs ' + raise(old).foldPct);
  assert.notStrictEqual(on.best.kind, 'raise', on.ranked.map((s) => s.label + ' ' + s.amount + ' ' + Math.round(s.ev)).join(', '));
});

test('preflop: a player with a quarter of the raise-to in is not faded by the big-raise cliff (v1.8.10)', () => {
  // Hero shoves 150bb over a 3-bettor who put 40bb in: they continue far more than a cold caller would.
  const tally = Object.assign(T.blankTally(), { pfFold: 20, pfCall: 15, pfRaise: 8 });
  const input = (extra) => Object.assign({
    hero: C('As 5s'), board: [], pot: 103, toCall: 60, stack: 280, bigBlind: 2, inPosition: true,
    opponents: [{ name: 'V', tally, actions: { pre: '3bet' }, committed: 80, stack: 220, bet: 80, position: 'late' }],
    heroActions: { pre: 'raise' }, heroBet: 20, heroCommitted: 20, iterations: 4000, preflopSolver: false, mix: false, seed: 1,
    pfCommitRamp: false, // a quarter of their stack in: the ramp (v1.8.18) would already move "off" halfway
    pfReraiserRead: false, // a 3-bettor: since v1.8.49 it keeps its read above 30bb, before pfCommit's cliff lift
  }, extra || {});
  const shove = (r) => r.ranked.find((s) => s.kind === 'allin');
  const on = E.analyzeSync(input({ pfCommit: true })), off = E.analyzeSync(input());
  assert.ok(shove(on).foldPct < shove(off).foldPct - 0.15, shove(on).foldPct + ' vs ' + shove(off).foldPct);
});

test('reads: players who re-raised preflop fold less after the flop', () => {
  const t = T.blankTally();
  const flat = E.computeStats(t, 'typical');
  const rr = E.computeStats(t, 'typical', null, { reraised: true });
  assert.ok(rr.foldToBet < flat.foldToBet - 0.04, flat.foldToBet + ' vs ' + rr.foldToBet);
  assert.ok(rr.byStreet[4].foldToBet < flat.byStreet[4].foldToBet && rr.foldBySize.large < flat.foldBySize.large);
  // The unblended read is left as it is; predictAction applies the same shift by decision.
  assert.strictEqual(rr.read.foldToBet, flat.read.foldToBet);
  const d = { kind: 'face', n: 4, frac: 0.5, mw: false };
  assert.ok(E.predictAction(flat, Object.assign({ reraised: true }, d)).fold < E.predictAction(flat, d).fold);
});

test('reads: limpers facing a raise are counted, and their fold rate is learned', () => {
  const t = new T({ players: {} });
  const snap = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: 200, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' },
    { id: 3, authUserId: 'W', name: 'Wes', stack: 200, posType: 's3', playState: 'playing' }] };
  for (const [ev, data] of [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's3' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 3, actionType: 'call', makeBetValue: 2 }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 9 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'fold', makeBetValue: 0 }],
    ['player:game:action_taken', { playerID: 3, actionType: 'fold', makeBetValue: 0 }],
  ]) t.handle(ev, data, snap);
  const w = t.db.players.W.tally;
  assert.deepStrictEqual([w.limp, w.limpFaceN, w.limpFold], [1, 1, 1]);
  const folder = E.computeStats(Object.assign(T.blankTally(), { limpFaceN: 12, limpFold: 11 }), 'typical');
  const sticky = E.computeStats(Object.assign(T.blankTally(), { limpFaceN: 12, limpFold: 2 }), 'typical');
  assert.ok(folder.limpFold > 0.65 && sticky.limpFold < 0.35, folder.limpFold + ' ' + sticky.limpFold);
});

test('reads: at a table of two, his answers to a raise to 5.5bb or more over his limp are counted apart', () => {
  // Hero in the big blind; Vic on the button limps, hero raises to `to` big blinds, Vic answers. [times, folds] after it.
  const play = (to, answer, o) => {
    const q = Object.assign({ stack: 200, third: false }, o), t = new T({ players: {} });
    const snap = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
      { id: 1, authUserId: 'H', name: 'Hero', stack: 200, posType: 's1', playState: 'playing' },
      { id: 2, authUserId: 'V', name: 'Vic', stack: q.stack, posType: 's2', playState: 'playing' }].concat(q.third ? [{ id: 3, authUserId: 'W', name: 'Wes', stack: 200, posType: 's3', playState: 'playing' }] : []) };
    const act = (id, actionType, makeBetValue) => t.handle('player:game:action_taken', { playerID: id, actionType, makeBetValue }, snap);
    t.handle('game:stage_began', { stageType: 'set_blinds' }, snap); t.handle('game:dealer_updated', { dealerSeatPos: q.third ? 's3' : 's2' }, snap);
    t.handle('game:small_blind_paid', { amount: 1, playerId: q.third ? 1 : 2 }, snap); t.handle('game:big_blind_paid', { amount: 2, playerId: q.third ? 2 : 1 }, snap); t.handle('game:stage_began', { stageType: 'pre_flop' }, snap);
    if (q.third) { act(3, 'fold', 0); act(1, 'call', 1); act(2, 'raise', 2 * to - 2); act(1, answer, answer === 'fold' ? 0 : 2 * to - 2); const w = t.db.players.H; return w ? [w.tally.limpBigN, w.tally.limpBigF] : [0, 0]; }
    act(2, 'call', 1); act(1, 'raise', 2 * to - 2); act(2, answer, answer === 'fold' ? 0 : 2 * to - 2);
    const v = t.db.players.V.tally; assert.strictEqual(v.limpFaceN, 1); return [v.limpBigN, v.limpBigF];
  };
  assert.deepStrictEqual([play(10, 'fold'), play(10, 'call'), play(6, 'fold'), play(4, 'fold')], [[1, 1], [1, 0], [1, 1], [0, 0]]);
  assert.deepStrictEqual(play(10, 'fold', { stack: 24 }), [0, 0], 'hardly any chips behind'); assert.deepStrictEqual(play(10, 'fold', { third: true }), [0, 0], 'three players');
  assert.deepStrictEqual([T.blankTally().limpBigN, T.blankTally().limpBigF], [0, 0]);
});

test('reads: range noise keeps unusual lines possible, and is learned from showdowns', () => {
  const board = C('6d As Qc');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board) };
  const weight = (st) => {
    const W = E.buildRange(st, { pre: 'raise', flop: 'checkraise' }, strengths, board);
    let tot = 0; for (let k = 0; k < W.length; k++) tot += W[k];
    return W[E.comboIndex(E.parseCard('Ah'), E.parseCard('5c'))] / tot;
  };
  const st = E.computeStats({}, 'typical');
  assert.ok(weight(st) > 3 * weight(Object.assign({}, st, { rangeNoise: 0, rangeNoiseAgg: 0 })), 'A5 check-raising A-Q-6 stays in the range');
  // Shows that fit a low noise level better pull this player's noise down.
  const fit = { top: 0.3, lr: 2, sq: 0.5, tl: E.TILTS.map(() => 0), nl: E.NOISES.map((x) => -8 * x), agg: false, v: E.FIT_VERSION };
  const shows = Array(15).fill(0).map(() => ({ cards: ['2c', '3d'], board: ['Kd', '8h', '2s'], agg: [], fit }));
  assert.ok(E.computeStats(tallyWith({ shows }), 'typical').rangeNoise < st.rangeNoise - 0.1);
});

test('engine: 3-bet range follows the observed 3-bet rate', () => {
  const tight = E.computeStats(tallyWith({ pf3betOpp: 30, pf3bet: 1 }), 'typical');
  const loose = E.computeStats(tallyWith({ pf3betOpp: 30, pf3bet: 9 }), 'typical');
  const width = (st) => E.preflopRange(st, '3bet').reduce((a, b) => a + b, 0);
  assert.ok(width(loose) > 2 * width(tight));
});

test('more tendencies: check-raise, think time, pots won without showdown, raw events', () => {
  const mk = (h, v) => ({ tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'H', name: 'Hero', stack: h, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: v, posType: 's2', playState: 'playing' }] });
  const t = new T({ players: {} });
  const snap = mk(100, 100);
  t.snap = snap;
  const evs = [
    ['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1' }],
    ['game:small_blind_paid', { amount: 1, playerId: 1 }], ['game:big_blind_paid', { amount: 2, playerId: 2 }],
    ['game:stage_began', { stageType: 'pre_flop' }],
    ['player:game:action_taken', { playerID: 1, actionType: 'call', makeBetValue: 1 }],
    ['game:player_turn_started', { playerID: 2 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'check', makeBetValue: 0 }],
    ['game:stage_began', { stageType: 'flop' }],
    ['game:cards_deal_to_stack', [{ emitData: { stackID: 'community_stack', cardData: { uniqueID: 1, suite: 'spades', value: '4' } } }]],
    ['player:game:action_taken', { playerID: 2, actionType: 'check', makeBetValue: 0 }],
    ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 4 }],
    ['game:some_new_event', { x: 1 }],
    ['player:game:action_taken', { playerID: 2, actionType: 'raise', makeBetValue: 12 }],
    ['player:game:action_taken', { playerID: 1, actionType: 'fold', makeBetValue: 0 }],
    ['game:stage_began', { stageType: 'showdown' }],
    ['game:game_ended', {}],
  ];
  for (const [ev, data] of evs) t.handle(ev, data, snap);
  t.handle('game:stage_began', { stageType: 'set_blinds' }, mk(94, 106));
  const tally = t.db.players.V.tally;
  assert.ok(Math.abs(tally.xrOpp - T.DECAY) < 1e-9 && Math.abs(tally.xr - T.DECAY) < 1e-9, `xr ${tally.xr}/${tally.xrOpp}`);
  assert.ok(Math.abs(tally.wonNoSD - T.DECAY) < 1e-9, 'won without showdown ' + tally.wonNoSD);
  assert.ok(tally.tt.check.n > 0.9, 'think time counted');
  const e = t.db.history[0];
  assert.deepStrictEqual(e.net, { Hero: -6, Vic: 6 });
  assert.ok(e.raw.some((x) => x.ev === 'game:some_new_event'), 'unknown events are recorded raw');
  assert.ok(e.raw[0].ev === 'game:stage_began' && e.raw[0].s.length === 2, 'hand starts with the set_blinds snapshot');
  assert.ok(e.log.find((x) => x.who === 'Vic' && x.act === 'check').ms != null);
});

test('preflop: no 25bb shove with 9-5 offsuit, but aces still shove', () => {
  const spot = (h, bb, extra) => E.analyzeSync(Object.assign({ hero: C(h), board: [], pot: 3, toCall: 1, stack: bb * 2, bigBlind: 2, mix: false, seed: 1,
    heroPosition: 'blinds', inPosition: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }], iterations: 3000 }, extra));
  for (const bb of [20, 25]) {
    assert.notStrictEqual(spot('9d 5c', bb).best.kind, 'allin', bb + 'bb');
    assert.notStrictEqual(spot('9d 5c', bb, { preflopSolver: false }).best.kind, 'allin', bb + 'bb, Monte Carlo');
  }
  // The Monte Carlo (still used for multiway spots it can't solve) shoves aces; the preflop
  // solver may limp or raise small with them instead (trapping), but never folds them.
  assert.strictEqual(spot('Ah As', 25, { preflopSolver: false }).best.kind, 'allin');
  const aa = spot('Ah As', 25);
  assert.ok(aa.solver && aa.solver.kind === 'preflop');
  assert.notStrictEqual(aa.best.kind, 'fold');
  assert.ok(aa.ranked.find((x) => x.kind === 'allin').ev > 0);
  const caller = E.computeStats(tallyWith({ pfBigOpp: 20, pfBigCall: 16 }), 'typical');
  const folder = E.computeStats(tallyWith({ pfBigOpp: 20, pfBigCall: 2 }), 'typical');
  assert.ok(caller.callBig > folder.callBig + 0.3, `${caller.callBig} vs ${folder.callBig}`);
});

test('multiway: the river is solved against the whole field', () => {
  const r = E.analyzeSync({ hero: C('Ad Kc'), board: C('Kd 8h 2s 3c 7c'), pot: 120, toCall: 0, stack: 800, bigBlind: 10, mix: false, seed: 3, inPosition: true,
    opponents: [0, 1].map((i) => ({ name: 'V' + i, tally: {}, actions: { pre: 'call', flop: 'call', turn: 'check', river: 'check' } })), iterations: 3000, riverIterations: 100 });
  assert.ok(r.solver, 'river solver ran');
  assert.ok(['bet', 'raise'].includes(r.best.kind), 'top pair top kicker value-bets into two checked ranges, got ' + r.best.kind);
});

test('multiway: look-ahead with raises gives sane, ordered bet EVs', () => {
  // Against solid callers: against the home game's loose limpers A-Q high is not air on K-8-4.
  const spot = (h) => E.analyzeSync({ hero: C(h), board: C('Kd 8h 4s'), pot: 60, toCall: 0, stack: 1000, bigBlind: 10, mix: false, seed: 5, inPosition: false, tableStyle: 'solid',
    opponents: ['A', 'B', 'C'].map((n) => ({ name: n, tally: tallyWith({ raise: 20 }), actions: { pre: 'call', flop: 'pending' } })), iterations: 3000 });
  const betEv = (r) => Math.max(...r.ranked.filter((x) => x.kind === 'bet').map((x) => x.ev));
  const set = spot('8c 8d'), pair = spot('Kh Jc'), air = spot('Ah Qd');
  for (const r of [set, pair, air]) { assert.ok(r.lookahead); r.ranked.forEach((x) => assert.ok(isFinite(x.ev))); }
  assert.ok(betEv(set) > betEv(pair) && betEv(pair) > betEv(air));
  assert.strictEqual(air.best.kind, 'check');
});

test('engine: a known bluffer is read as bluffing more often', () => {
  const input = (tally) => ({
    hero: C('Qs Qd'), board: C('Kd 8h 2s 3c Ac'), pot: 200, toCall: 200, stack: 1000, bigBlind: 10,
    opponents: [{ name: 'V', tally, actions: { pre: 'call', flop: 'checkcall', turn: 'bet', river: 'bet' }, sizes: { turn: 1, river: 1 } }],
    iterations: 3000,
  });
  const honest = E.analyzeSync(input(tallyWith({ shows: Array(8).fill(0).map(() => ({ ...valueShow })) })));
  const bluffer = E.analyzeSync(input(tallyWith({ shows: Array(8).fill(0).map(() => ({ ...bluffShow })) })));
  assert.ok(bluffer.opponents[0].bluffChance > honest.opponents[0].bluffChance + 0.1,
    `${bluffer.opponents[0].bluffChance} vs ${honest.opponents[0].bluffChance}`);
  assert.ok(bluffer.ranked.find((s) => s.kind === 'call').ev > honest.ranked.find((s) => s.kind === 'call').ev);
});

// ---------------------------------------------------------------------------
// 5. Engine: lookahead over later streets
// ---------------------------------------------------------------------------
const flopSpot = (hero, extra) => Object.assign({
  hero: C(hero), board: C('7s Kc 2d'), pot: 100, toCall: 0, stack: 1000, bigBlind: 10, inPosition: true,
  opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'check' } }], iterations: 6000,
}, extra);

test('lookahead: used heads-up on the flop and turn, not preflop or river', () => {
  assert.strictEqual(E.analyzeSync(flopSpot('7h 7d')).lookahead, true);
  assert.strictEqual(E.analyzeSync(flopSpot('7h 7d', { board: C('7s Kc 2d 9h') })).lookahead, true);
  assert.strictEqual(E.analyzeSync(flopSpot('7h 7d', { board: C('7s Kc 2d 9h 3c') })).lookahead, false);
  assert.strictEqual(E.analyzeSync(flopSpot('7h 7d', { board: [], opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }] })).lookahead, false);
});

test('lookahead: a set is worth more than this street alone, and betting beats checking', () => {
  const now = E.analyzeSync(flopSpot('7h 7d', { lookahead: false }));
  const ahead = E.analyzeSync(flopSpot('7h 7d'));
  const ev = (r, k) => Math.max(...r.ranked.filter((s) => s.kind === k).map((s) => s.ev));
  assert.ok(ev(ahead, 'bet') > ev(now, 'bet') + 50, `${ev(ahead, 'bet')} vs ${ev(now, 'bet')}`);
  assert.ok(ev(ahead, 'bet') > ev(ahead, 'check'));
});

test('lookahead: an open-ended draw can call a pot-size bet on implied odds', () => {
  const spot = flopSpot('6c 5d', { board: C('8h 9s Kc'), pot: 200, toCall: 100, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'bet' } }] });
  const now = E.analyzeSync(Object.assign({}, spot, { lookahead: false }));
  const ahead = E.analyzeSync(spot);
  const call = (r) => r.ranked.find((s) => s.kind === 'call').ev;
  // 8, not 15: with medium hands in the betting range the draw has a little more equity right
  // away, and in the home prior fitted on three logs a bettor folds more later in the hand
  // (foldAfterAgg 0.35, 94 spots), so hitting pays a little less. The lookahead still adds ~9.
  assert.ok(call(ahead) > call(now) + 8, `${call(ahead)} vs ${call(now)}`);
});

test('lookahead: real hand flop decision stays sane', () => {
  const x = replay(real).turns[1];
  const r = E.analyzeSync(Object.assign({}, x.input, { iterations: 6000, mix: false, seed: 7 }));
  assert.strictEqual(r.lookahead, true);
  // Top pair on a monotone board facing a 1.5x pot lead: calling is close, never a clear fold.
  // (Friends lead the flop only about one time in five, so a big lead reads fairly strong.)
  const call = r.ranked.find((s) => s.kind === 'call');
  assert.ok(call.ev > -0.1 * r.pot, 'call EV ' + call.ev);
  r.ranked.forEach((s) => assert.ok(isFinite(s.ev)));
});

// ---------------------------------------------------------------------------
// 6. Ideas from the poker-AI research write-up
// ---------------------------------------------------------------------------
test('mixing: close spots come back as frequencies, and the seed picks one', () => {
  // A flop spot where checking and a small bet come out close.
  const base = flopSpot('Ah 5c', { board: C('As 9c 4d'), iterations: 3000, tableStyle: 'solid' });
  let mixed = null;
  for (let seed = 1; seed < 40 && !mixed; seed++) {
    const r = E.analyzeSync(Object.assign({}, base, { seed, board: C(['As 9c 4d', 'Kd 8s 3c', '7h 6h 2c', 'Qs Jd 5h'][seed % 4]) }));
    if (r.mix) mixed = r;
  }
  assert.ok(mixed, 'expected at least one close spot');
  assert.strictEqual(mixed.mix.length, 2);
  assert.ok(Math.abs(mixed.mix[0].freq + mixed.mix[1].freq - 1) < 1e-9);
  assert.ok(mixed.mix[0].freq >= 0.5);
  assert.ok(mixed.mix.some((m) => m.kind === mixed.best.kind && m.amount === mixed.best.amount));
});

test('tracker passes a fresh seed with each decision', () => {
  const t = replay(real).turns;
  assert.ok(t.every((x) => Number.isInteger(x.input.seed)));
});

test('no 2x-pot overbets: they lost money at a real table', () => {
  const has2x = (b) => {
    const r = E.analyzeSync(flopSpot('7h 7d', { board: C(b), iterations: 500, riverIterations: 50 }));
    return r.ranked.some((s) => (s.kind === 'bet') && s.amount >= 200);
  };
  assert.strictEqual(has2x('7s Kc 2d'), false);
  assert.strictEqual(has2x('7s Kc 2d 9h'), false);
  assert.strictEqual(has2x('7s Kc 2d 9h 3c'), false);
});

test('size reads sit at the bets actually seen: folds to min-bets do not pull down the third-pot read', () => {
  // Folded 2 of 10 min-bets (0.1 pot) and nothing else seen in the small bucket.
  const minBets = Object.assign(T.blankTally(), { vs: { small: { fold: 2, call: 8, raise: 0, fs: 1, fn: 10 }, medium: { fold: 0, call: 0, raise: 0, fs: 0, fn: 0 }, large: { fold: 0, call: 0, raise: 0, fs: 0, fn: 0 } } });
  const st = E.computeStats(minBets, 'typical');
  const at = (s, f) => E.foldAtSize(s, f, 3);
  // Read at the min-bets' size, the low fold count says little about a third-pot bet.
  const old = E.computeStats(Object.assign(T.blankTally(), { vs: { small: { fold: 2, call: 8, raise: 0 } } }), 'typical');
  assert.ok(st.sizeAnchor.small < 0.2, String(st.sizeAnchor.small));
  assert.ok(at(st, 0.33) > at(old, 0.33), `${at(st, 0.33)} vs ${at(old, 0.33)}`);
});

test('fold rates rise with bet size up to about pot, then barely (overbets buy no folds)', () => {
  const st = E.computeStats({}, 'typical');
  const f = (x) => E.foldAtSize(st, x, 5);
  // The logs: 20% folds to min-bets, 44% to a third of the pot, 67-74% to 0.55-0.9 pot, the same above.
  assert.ok(f(0.33) - f(0.1) > 0.12 && f(0.75) - f(0.33) > 0.1, `${f(0.1)} ${f(0.33)} ${f(0.75)}`);
  assert.ok(f(2) - f(1) < 0.05, `${f(1)} vs ${f(2)}`);
  assert.ok(f(2) - f(0.5) < 0.2);
});

test('bet size: a solid player\'s big bet reads polarized, a friend\'s pot-size bet keeps the medium hands', () => {
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(C('Kd 8h 2s')) };
  const avg = (style, size) => {
    const W = E.buildRange(E.computeStats({}, style), { pre: 'call', flop: 'bet' }, strengths, C('Kd 8h 2s'), { flop: size });
    let a = 0, t = 0;
    for (let k = 0; k < W.length; k++) { t += W[k]; if (strengths[3].hs[k] > 0.45 && strengths[3].hs[k] < 0.75) a += W[k]; }
    return a / t;
  };
  // Hero's own range (solid): fewer medium hands the bigger the bet.
  assert.ok(avg('solid', 1.2) < avg('solid', 0.3) - 0.05, `${avg('solid', 1.2)} vs ${avg('solid', 0.3)}`);
  // The home game (READ_PRIORS.home.bigBetMedium): the friends' pot-size bets showed medium pairs about as often
  // as their small bets, so a pot-size bet holds more medium hands than a 60% one.
  assert.ok(avg('home', 1.2) > avg('home', 0.6) + 0.02, `${avg('home', 1.2)} vs ${avg('home', 0.6)}`);
  const off = E.computeStats({}, 'home');
  off.bigBetMedium = null;
  const W = E.buildRange(off, { pre: 'call', flop: 'bet' }, strengths, C('Kd 8h 2s'), { flop: 1.2 });
  let a = 0, t = 0;
  for (let k = 0; k < W.length; k++) { t += W[k]; if (strengths[3].hs[k] > 0.45 && strengths[3].hs[k] < 0.75) a += W[k]; }
  assert.ok(a / t < avg('home', 1.2) - 0.02, `off ${a / t} vs on ${avg('home', 1.2)}`);
});

test('a turn bet after calling the flop is read stronger (READ_PRIORS.home.afterCall); off without it', () => {
  // leballs' line on 2 Nov: called a flop bet and hero's raise on Qs Kh 2s, then led 55% pot on the Td (he had J9).
  const board = C('Qs Kh 2s Td');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board.slice(0, 3)), 4: E.boardStrength(board) };
  const strong = (stats, actions) => {
    const W = E.buildRange(stats, actions, strengths, board.concat(C('Kc 3h')), { turn: 0.55 });
    let a = 0, t = 0;
    for (let k = 0; k < W.length; k++) { t += W[k]; if (strengths[4].hs[k] >= 0.9) a += W[k]; }
    return a / t;
  };
  const on = E.computeStats({}, 'home'), off = E.computeStats({}, 'home');
  off.afterCall = null;
  const lead = { pre: 'call', flop: 'checkcall', turn: 'bet' };
  assert.ok(strong(on, lead) > strong(off, lead) + 0.15, `two pair or better ${strong(on, lead)} vs ${strong(off, lead)}`);
  // A bet after betting the flop, or after a checked flop, is read as before.
  for (const flop of ['bet', 'check']) near(strong(on, { pre: 'call', flop, turn: 'bet' }), strong(off, { pre: 'call', flop, turn: 'bet' }));
  // Hero's own range (solid) has no afterCall.
  assert.strictEqual(E.computeStats({}, 'solid').afterCall, null);
});

test('confidence: thin reads lean toward balanced folding, big samples follow the read', () => {
  const never = (n) => E.computeStats(Object.assign(T.blankTally(), { pfFold: n, pfCall: n, check: n, bet: n, call: 2 * n, fold: 0 }), 'typical');
  assert.ok(never(2).exploitWeight < never(60).exploitWeight);
  assert.ok(never(2).foldToBet > never(60).foldToBet);
});

test('lookahead: robust EV sits between the read and the worst opponent version', () => {
  const r = E.analyzeSync(flopSpot('Ah Kd', { board: C('Kc 7s 2d 9h') }));
  assert.ok(r.robustWeight > 0);
  for (const sc of r.ranked) {
    if (sc.kind === 'fold') continue;
    assert.ok(sc.evWorst <= sc.evRead + 1e-9);
    assert.ok(sc.ev <= sc.evRead + 1e-9 && sc.ev >= sc.evWorst - 1e-9);
  }
});

test('position: preflop ranges follow position reads', () => {
  const tight = Object.assign(T.blankTally(), { pfFold: 40, pfCall: 15, pfRaise: 5, pos: { early: { n: 30, vpip: 2, pfr: 1 }, late: { n: 30, vpip: 18, pfr: 4 }, blinds: { n: 0, vpip: 0, pfr: 0 } } });
  const st = E.computeStats(tight, 'typical');
  assert.ok(st.byPos.late.vpip > 2 * st.byPos.early.vpip);
  const strengths = { 0: E.boardStrength([]) };
  const width = (pos) => E.buildRange(st, { pre: 'call' }, strengths, [], null, null, pos).reduce((a, b) => a + b, 0);
  assert.ok(width('late') > width('early'));
});

test('position: tracker groups seats and counts preflop by position', () => {
  const { t, turns } = replay(three);
  // Button s3 (Ann) is late; Bob (SB) and Hero (BB) are blinds.
  assert.strictEqual(turns[0].input.opponents.find((o) => o.name === 'Ann').position, 'late');
  assert.strictEqual(turns[0].input.opponents.find((o) => o.name === 'Bob').position, 'blinds');
  const { t: t2 } = replay(sd);
  assert.deepStrictEqual(t2.db.players.V.tally.pos.blinds, { n: 1, vpip: 1, pfr: 0 });
});

test('read accuracy: shown hands are scored against the predicted range', () => {
  const t = new T({ players: {} });
  t.scorer = (show, tally) => E.scoreShow(show, tally, 'typical');
  for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
  const show = t.db.players.V.tally.shows[0];
  assert.deepStrictEqual(show.actions, { pre: 'call', flop: 'checkcall', turn: 'bet', river: 'bet' });
  assert.ok(show.fit && show.fit.top >= 0 && show.fit.top <= 1 && show.fit.lr >= 0, JSON.stringify(show.fit));
  const st = E.computeStats(t.db.players.V.tally, 'typical');
  assert.strictEqual(st.accuracy.n, 1);
  assert.ok(/range read right/.test(E.readSummary(st)));
});

test('read accuracy: ranges that keep missing get less trust', () => {
  const base = { pfFold: 30, pfCall: 20, pfRaise: 10, check: 30, bet: 15, call: 15, fold: 15 };
  const shows = (top) => Array(10).fill(0).map(() => ({ cards: ['2c', '3d'], board: ['Kd', '8h', '2s'], agg: [], fit: { top, lr: top < 0.5 ? 2 : 0.2, v: E.FIT_VERSION } }));
  const good = E.computeStats(Object.assign(T.blankTally(), base, { shows: shows(0.3) }), 'typical');
  const bad = E.computeStats(Object.assign(T.blankTally(), base, { shows: shows(0.9) }), 'typical');
  assert.ok(good.exploitWeight > bad.exploitWeight + 0.1);
  assert.ok(good.accuracy.vsGuess > 1 && bad.accuracy.vsGuess < 1);
});

test('read accuracy: players who keep showing weaker hands get weaker ranges', () => {
  const base = { pfFold: 30, pfCall: 20, pfRaise: 10, check: 30, bet: 15, call: 15, fold: 15 };
  // Learned from each show's likelihood under weaker and stronger ranges (fit.tl), here
  // shows that fit the weakest tilt best.
  const shows = (sq) => Array(12).fill(0).map(() => ({ cards: ['2c', '3d'], board: ['Kd', '8h', '2s'], agg: [], fit: { top: 0.5, lr: 1, sq, tl: E.TILTS.map((x) => -3 * x), agg: false, v: E.FIT_VERSION } }));
  const weak = E.computeStats(Object.assign(T.blankTally(), base, { shows: shows(0.2) }), 'typical');
  const plain = E.computeStats(Object.assign(T.blankTally(), base), 'typical');
  assert.ok(weak.strengthBias < -0.15);
  const board = C('Kd 8h 2s');
  const strengths = { 0: E.boardStrength([]), 3: E.boardStrength(board) };
  const avg = (st) => {
    const W = E.buildRange(st, { pre: 'call', flop: 'call' }, strengths, board);
    let a = 0, t = 0;
    for (let k = 0; k < W.length; k++) { a += W[k] * strengths[3].ehs[k]; t += W[k]; }
    return a / t;
  };
  assert.ok(avg(weak) < avg(plain) - 0.03, `${avg(weak)} vs ${avg(plain)}`);
});

test('recency: older counts fade a little each hand the player is dealt into', () => {
  const db = { players: { V: { name: 'Vic', tally: Object.assign(T.blankTally(), { fold: 100 }) } } };
  const t = replay(sd, db).t;
  near(t.db.players.V.tally.fold, 100 * T.DECAY);
});

test('hand log: hands are kept with actions, shown cards and advice', () => {
  const t = new T({ players: {} });
  t.on((type, p) => { if (type === 'turn' && p.isHero) t.noteAdvice('Call $60', 12.5); });
  for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
  const log = t.db.history;
  assert.strictEqual(log.length, 1);
  assert.deepStrictEqual(log[0].hero, ['Ks', 'Qh']);
  assert.strictEqual(log[0].pot, 480);
  assert.strictEqual(log[0].advice.length, 4);
  const vic = log[0].players.find((p) => p.name === 'Vic');
  assert.deepStrictEqual(vic.shown, ['7c', '6c']);
  assert.deepStrictEqual(vic.actions.river, ['bet']);
});

test('hand log: the panel and its version, how long he waited and how long the solver took', () => {
  const run = (by, ms) => {
    const t = new T({ players: {} }); let now = 5e6; t.clock = () => now;
    if (by) t.by = by;
    t.on((type, p) => { if (type === 'turn' && p.isHero) { now += 120; t.noteAdvice('Call $60', 12.5, Object.assign({ best: { kind: 'call', amount: 60 }, pot: 100, toCall: 60, ahead: true }, ms != null ? { ms } : {})); } });
    for (const m of sd) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); }
    return t.db.history[0];
  };
  const h = run('computer 1.9.9', 812.6);
  assert.strictEqual(h.by, 'computer 1.9.9');
  assert.ok(h.advice.length === 4 && h.advice.every((a) => a.ms === 813 && a.wait === 120 && a.ahead === true), JSON.stringify(h.advice));
  const old = run(null, null);
  assert.ok(old.by === undefined && old.advice.every((a) => a.ms === undefined && a.wait === 120));
});

test('list of options: the rule that keeps a higher value from being the advice', () => {
  const o = (kind, amount, ev) => ({ kind, amount, ev }), why = (r) => r.ranked.map((s) => T.whyNot(r, s));
  const guard = { toCall: 36, best: o('call', 36, 9.2), ranked: [o('call', 36, 9.2), o('allin', 109, 15.8), o('raise', 80, 3), o('fold', 0, 0)], policy: { used: true, guard: { kind: 'allin', amount: 109 } } };
  assert.deepStrictEqual(why(guard), [null, 'no-bluff rule', null, null]);
  // No guard at work: nothing to say, and nothing about a call that is all-in or a smaller bet.
  assert.deepStrictEqual(why(Object.assign({}, guard, { policy: { used: true, guard: null } })), [null, null, null, null]);
  assert.strictEqual(T.whyNot({ toCall: 36, best: o('fold', 0, 0), ranked: [], policy: guard.policy }, o('allin', 36, 2)), null);
  const tie = { toCall: 0, best: o('bet', 24, 35.1), ranked: [o('bet', 24, 35.1), o('allin', 62, 37.7), o('bet', 48, 37.2), o('bet', 16, 34.8), o('check', 0, 33)], allinTie: { kind: 'allin', amount: 62 }, policy: { used: true, guard: null } };
  assert.deepStrictEqual(why(tie), [null, 'near tie, more risk', 'near tie, more risk', null, null]);
  const open = { toCall: 1, best: o('raise', 7, 2), ranked: [o('raise', 7, 2), o('raise', 11, 2.3), o('raise', 5, 2.1), o('call', 1, 1), o('allin', 99, -4)], openCut: { kind: 'raise', amount: 11 } };
  assert.deepStrictEqual(why(open), [null, 'smaller works better', 'about the same', null, null]);
  assert.strictEqual(T.whyNot(null, o('bet', 1, 1)), null);
});

// ---------------------------------------------------------------------------
// 7. River solver (PR 2)
// ---------------------------------------------------------------------------
const riverSpot = (hero, extra) => Object.assign({
  hero: C(hero), board: C('Kd 8h 2s 3c Ac'), pot: 320, toCall: 120, stack: 1000, bigBlind: 10, inPosition: false, mix: false,
  opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 0.6 } }],
  heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: 'check' }, iterations: 2000, riverIterations: 150,
}, extra);

test('river solver: runs on the river only, heads-up and multiway', () => {
  assert.ok(E.analyzeSync(riverSpot('As Kc')).solver);
  assert.strictEqual(E.analyzeSync(riverSpot('As Kc', { board: C('Kd 8h 2s 3c') })).solver, null);
  const multi = riverSpot('As Kc');
  multi.opponents = multi.opponents.concat([{ name: 'W', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'call' } }]);
  assert.ok(E.analyzeSync(multi).solver);
});

test('river solver: raises the nuts-ish hand, folds the bluff-catcher that cannot win', () => {
  const big = E.analyzeSync(riverSpot('As Kc'));
  assert.strictEqual(big.best.kind, 'raise');
  const weak = E.analyzeSync(riverSpot('7c 6d', { opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 1.5 } }] }));
  assert.strictEqual(weak.best.kind, 'fold');
  const total = big.ranked.reduce((a, s) => a + s.freq, 0);
  assert.ok(Math.abs(total - 1) < 1e-6);
});

test('river solver: riverRaiseFold (off): a bettor facing a pot-size raise folds at least half its range, less to a small all-in', () => {
  const ev = (r, kind) => r.ranked.find((s) => s.kind === kind).ev;
  // The check-bet tilt (hero checked this river) is off here: this is about the bettor's answer to hero's raise.
  const riverSpot0 = (hero, extra) => riverSpot(hero, Object.assign({ checkBetTilt: false }, extra));
  const on = E.analyzeSync(riverSpot0('As Kc', { riverRaiseFold: true })), off = E.analyzeSync(riverSpot0('As Kc'));
  // Value raises get paid less; calling is unchanged.
  assert.ok(ev(on, 'raise') < ev(off, 'raise') - 0.1 * 320, `${ev(on, 'raise')} vs ${ev(off, 'raise')}`);
  assert.ok(Math.abs(ev(on, 'call') - ev(off, 'call')) < 1e-6);
  // A second pair that raised before (K-Q on K-8-2-3-A) now calls by a clear margin.
  const kq = E.analyzeSync(riverSpot0('Kh Qh', { riverRaiseFold: true }));
  assert.strictEqual(kq.best.kind, 'call');
  assert.ok(ev(kq, 'call') > ev(kq, 'raise') + 0.1 * 320);
  // An all-in for under the pot is scaled down: 300 into 320 moves little.
  const short = (o) => E.analyzeSync(riverSpot0('As Kc', Object.assign({ stack: 300 }, o)));
  assert.ok(ev(short({}), 'allin') - ev(short({ riverRaiseFold: true }), 'allin') < 0.03 * 320);
});

test('river solver: an all-in raise over hero\'s bet is read at the raise rate, so a bet\'s EV has no step where the raise becomes all-in (riverAllinRaise)', () => {
  // Hero bets the pot (200) in position. The read's pot-size raise over it is to 800: a raise with 840 behind, all-in with
  // 780. Before, the read's call and all-in each got the whole continuing range there (half of every continuing hand
  // shoved), so the nuts' bet was paid far more and a bluff was raised far more than a few chips deeper.
  const spot = (hero, stack, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, stack, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'check' } }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: '' } }, extra));
  const potBet = (r) => r.ranked.find((s) => (s.kind === 'bet' || s.kind === 'allin') && s.amount === 200).ev;
  for (const hero of ['As Ah', '7c 6d']) {
    const deep = potBet(E.analyzeSync(spot(hero, 840))), shallow = potBet(E.analyzeSync(spot(hero, 780)));
    assert.ok(Math.abs(shallow - deep) < 0.02 * 200, `${hero}: ${deep} with 840 behind, ${shallow} with 780`);
    // Where the raise is a raise either way, the switch changes nothing.
    near(potBet(E.analyzeSync(spot(hero, 840, { riverAllinRaise: false }))), deep);
  }
  // The old rule (riverAllinRaise: false): the set's pot bet jumps by over a fifth of the pot, the bluff's drops.
  const old = (hero, stack) => potBet(E.analyzeSync(spot(hero, stack, { riverAllinRaise: false })));
  assert.ok(old('As Ah', 780) - old('As Ah', 840) > 0.2 * 200, `${old('As Ah', 840)} -> ${old('As Ah', 780)}`);
  assert.ok(old('7c 6d', 840) - old('7c 6d', 780) > 0.04 * 200, `${old('7c 6d', 840)} -> ${old('7c 6d', 780)}`);
  // When the call itself is all-in (60 behind: every bet is the all-in) there is no raise to read, and nothing changes.
  const jam = (o) => E.analyzeSync(spot('As Ah', 60, o)).ranked.find((s) => s.kind === 'allin').ev;
  near(jam({}), jam({ riverAllinRaise: false }));
});

test('river solver: checking it down is worth equity x pot (showdown math with blockers)', () => {
  const spot = riverSpot('Ah Qd', { toCall: 0, pot: 200, inPosition: true, iterations: 20000,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'check' } }] });
  const r = E.analyzeSync(spot);
  const check = r.ranked.find((s) => s.kind === 'check');
  const expect = r.equity.share * 200;
  assert.ok(Math.abs(check.ev - expect) < 0.04 * 200, `${check.ev} vs ${expect}`);
});

test('river solver: calls a known bluffer more often than an honest bettor', () => {
  const callFreq = (shows) => {
    const tally = Object.assign(T.blankTally(), { pfFold: 60, pfCall: 45, pfRaise: 25, check: 60, bet: 36, call: 30, raise: 6, fold: 36, shows });
    // Solid table: the home game's average player bets the river so often that K-Q calls both.
    const r = E.analyzeSync(riverSpot('Kh Qh', { tableStyle: 'solid', opponents: [{ name: 'V', tally, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 1 } }] }));
    return r.ranked.filter((s) => s.kind === 'call').reduce((a, s) => a + s.freq, 0);
  };
  const bluffer = callFreq(Array(10).fill(0).map(() => ({ ...bluffShow })));
  const honest = callFreq(Array(10).fill(0).map(() => ({ ...valueShow })));
  assert.ok(bluffer > honest + 0.2, `${bluffer} vs ${honest}`);
});

test('river solver: a player who bet earlier and then checks folds like anyone else (aggroFold)', () => {
  // They bet the flop, then checked the turn and the river; hero has air. Players who bet an earlier
  // street and then check fold more than their read, not less, so the old fold-after-aggression scale
  // ('all') no longer applies once they checked on this street.
  const betEV = (r) => Math.max(...r.ranked.filter((s) => s.kind === 'bet').map((s) => s.ev));
  // riverMadeCall off: with it, made hands call whatever the scale, so the scale only moves the weakest hands.
  // raiseMix off: the bar below was set on the v1.8.69 read of a preflop raiser. With RAISE_MIX (v1.8.74) the raiser's
  // range is wider, the bluff is worth more either way (21.7 against 13.2 chips) and the scale moves it less (1.6 chips
  // against 5.5), so with the default only the direction is checked.
  const spot = (opp, heroActions, extra) => riverSpot('6d 5d', Object.assign({ toCall: 0, pot: 200, board: C('Ks 9h 2c 7s 3h'), seed: 3, heroPotTilt: false, riverMadeCall: false, raiseMix: false,
    opponents: [Object.assign({ name: 'V', tally: {}, pfAggressor: true }, opp)], heroActions }, extra));
  const gaveUp = (extra) => spot({ actions: { pre: 'raise', flop: 'bet', turn: 'check', river: 'check' }, sizes: { flop: 0.5 } },
    { pre: 'call', flop: 'call', turn: 'check' }, Object.assign({ inPosition: true }, extra));
  const now = betEV(E.analyzeSync(gaveUp())), old = betEV(E.analyzeSync(gaveUp({ aggroFold: 'all' })));
  assert.ok(now > old + 0.01 * 200, `${now} vs ${old}`);
  const nowMix = betEV(E.analyzeSync(gaveUp({ raiseMix: true }))), oldMix = betEV(E.analyzeSync(gaveUp({ raiseMix: true, aggroFold: 'all' })));
  assert.ok(nowMix > oldMix && nowMix > now, `with RAISE_MIX ${nowMix} vs ${oldMix}`);
  // Before they act on the street (hero leads into the turn bettor) the scale still applies.
  const lead = (extra) => spot({ actions: { pre: 'raise', flop: 'check', turn: 'bet', river: '' }, sizes: { turn: 0.5 } },
    { pre: 'call', flop: 'check', turn: 'call' }, Object.assign({ inPosition: false }, extra));
  assert.strictEqual(betEV(E.analyzeSync(lead())), betEV(E.analyzeSync(lead({ aggroFold: 'all' }))));
  assert.ok(betEV(E.analyzeSync(lead({ aggroFold: 'none' }))) > betEV(E.analyzeSync(lead())));
});

test('reads: a few shown bluffs move a player\'s value share a little, many move it a lot', () => {
  const vs = (n) => E.computeStats(Object.assign(T.blankTally(), { pfFold: 60, pfCall: 45, pfRaise: 25, check: 60, bet: 36, call: 30, raise: 6, fold: 36,
    shows: Array(n).fill(0).map(() => ({ ...bluffShow })) }), 'typical').valueShare;
  const v0 = vs(0), v3 = vs(3), v30 = vs(30);
  // Each show here has two bets (turn and river); with 5 pseudo-shows three of them took it down by 0.47.
  assert.ok(v0 - v3 > 0.05 && v0 - v3 < 0.2, `${v0} ${v3}`);
  assert.ok(v0 - v30 > 0.4, `${v0} ${v30}`);
});

test('river solver: tracker passes hero\'s own line', () => {
  const x = replay(sd).turns[3];
  assert.deepStrictEqual(x.input.heroActions, { pre: 'raise', flop: 'bet', turn: 'call', river: '' });
  assert.strictEqual(x.input.heroPfAggressor, true);
});

// ---------------------------------------------------------------------------
// 8. Everything else (PR 2)
// ---------------------------------------------------------------------------
test('lookahead: raises are played (a set gains from check-raising)', () => {
  const r = E.analyzeSync(flopSpot('7h 7d', { inPosition: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: '' } }], mix: false }));
  const check = r.ranked.find((s) => s.kind === 'check');
  const now = E.analyzeSync(flopSpot('7h 7d', { inPosition: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: '' } }], lookahead: false, mix: false }));
  assert.ok(check.ev > now.ranked.find((s) => s.kind === 'check').ev + 50);
});

test('lookahead: also runs with two opponents left', () => {
  const r = E.analyzeSync(flopSpot('Ah Kd', { board: C('Kc 7s 2d'), mix: false, opponents: [
    { name: 'V', tally: {}, actions: { pre: 'call', flop: 'check' } }, { name: 'W', tally: {}, actions: { pre: 'call', flop: 'check' } }] }));
  const check = r.ranked.find((s) => s.kind === 'check');
  assert.ok(check.lookedPct > 0.9, String(check.lookedPct));
  r.ranked.forEach((s) => assert.ok(isFinite(s.ev)));
});

test('side pots: a short all-in opponent can only pay what they have', () => {
  const spot = riverSpot('As Kc', { riverSolver: false, toCall: 0, pot: 300, inPosition: true, iterations: 4000, heroPotTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'check' }, stack: 50, committed: 150 }],
    heroCommitted: 150 });
  const r = E.analyzeSync(spot);
  r.ranked.filter((s) => s.kind !== 'fold').forEach((s) => assert.ok(s.ev <= 300 + 50 + 1e-6, `${s.kind} ${s.amount}: ${s.ev}`));
  const noCap = E.analyzeSync(Object.assign({}, spot, { opponents: [Object.assign({}, spot.opponents[0], { stack: null })], heroCommitted: undefined }));
  assert.ok(Math.max(...noCap.ranked.map((s) => s.ev)) > 400);
});

test('side pots: three-way all-in pays each pot to the best eligible hand', () => {
  // Hero has the nuts; short opponent all-in for 100 more, deep opponent calls.
  const r = E.analyzeSync({
    hero: C('As Ad'), board: C('Ac Ah 7d 2c 9s'), pot: 300, toCall: 0, stack: 1000, bigBlind: 10, inPosition: true,
    riverSolver: false, mix: false, iterations: 3000, heroCommitted: 100,
    opponents: [
      { name: 'Short', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' }, stack: 0, committed: 100 },
      { name: 'Deep', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' }, stack: 2000, committed: 100 },
    ],
  });
  const check = r.ranked.find((s) => s.kind === 'check');
  assert.ok(Math.abs(check.ev - 300) < 1e-6, String(check.ev));
});

test("side-pot river (10 Dec #114): made hands call hero's bets in the Monte Carlo too (mcMadeCall)", () => {
  // KK on an ace and four spades, one player all-in for the main pot, the other checked to hero: no solver runs. Without
  // the made-hand floor the checker's pairs of aces fold like the rest of the range and a pot-size bluff reads best.
  // The side-pot answer (sidePotHU) is off here, to see the floor alone; with both on (the default) it checks too.
  const spot = {
    hero: C('Kd Kc'), board: C('9s 6s Ah 4s Js'), pot: 102, toCall: 0, stack: 300, bigBlind: 2, inPosition: true, sidePotHU: false,
    mix: false, seed: 5, iterations: 6000, heroCommitted: 46, heroActions: { pre: 'raise', flop: 'bet', turn: 'bet', river: '' },
    opponents: [
      { name: 'Short', tally: {}, actions: { pre: 'call', flop: '', turn: '', river: '' }, stack: 0, committed: 10 },
      { name: 'Deep', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' }, stack: 310, committed: 46 },
    ],
  };
  const off = E.analyzeSync(Object.assign({}, spot, { mcMadeCall: false }));
  const on = E.analyzeSync(spot);
  assert.strictEqual(off.solver, null);
  assert.strictEqual(on.solver, null);
  assert.strictEqual(off.best.kind, 'bet');
  assert.strictEqual(on.best.kind, 'check');
  const both = E.analyzeSync(Object.assign({}, spot, { sidePotHU: true }));
  assert.strictEqual(both.best.kind, 'check');
  assert.strictEqual(both.mcRiverFloor, true);
  assert.strictEqual(off.mcRiverFloor, false);
  const ev = (r, k, a) => r.ranked.find((o) => o.kind === k && (a == null || o.amount === a)).ev;
  assert.strictEqual(ev(on, 'check'), ev(off, 'check'));
  for (const o of off.ranked.filter((x) => x.kind === 'bet' && x.amount <= spot.pot)) assert.ok(ev(on, 'bet', o.amount) < o.ev - 1, `bet ${o.amount}`);
  // Bets stop at the pot where the floor applies (the river solver's biggest size); mcRiverCap: false keeps the 1.5x bet.
  assert.ok(off.ranked.some((o) => o.amount > spot.pot), 'v1.8.65 offers an overbet here');
  assert.ok(!on.ranked.some((o) => o.amount > spot.pot), on.ranked.map((o) => o.amount).join(' '));
  const wide = E.analyzeSync(Object.assign({}, spot, { mcRiverCap: false }));
  assert.deepStrictEqual(wide.ranked.map((o) => o.amount).sort((a, b) => a - b), off.ranked.map((o) => o.amount).sort((a, b) => a - b));
  for (const o of on.ranked) assert.strictEqual(ev(wide, o.kind, o.amount), o.ev, `${o.kind} ${o.amount}`);
  // The workers' Monte Carlo shares (riverSolver false, partial) count the same deals as the final pass.
  const part = E.analyzeSync(Object.assign({}, spot, { riverSolver: false, partial: true }));
  assert.deepStrictEqual(part.partial.map((x) => [x.kind, x.amount]), on.scenarios.map((x) => [x.kind, x.amount]));
  // riverMadeCall: false turns it off with the rest.
  assert.deepStrictEqual(E.analyzeSync(Object.assign({}, spot, { riverMadeCall: false })).ranked.map((o) => o.ev), off.ranked.map((o) => o.ev));
  // Where the river solver decides, nothing moves.
  const hu = riverSpot('Kd Kc', { board: C('9s 6s Ah 4s Js'), toCall: 0, pot: 100, seed: 2 });
  const a = E.analyzeSync(Object.assign({}, hu, { mcMadeCall: false })), b = E.analyzeSync(hu);
  assert.ok(b.solver);
  assert.deepStrictEqual(b.ranked.map((o) => [o.kind, o.amount, o.ev]), a.ranked.map((o) => [o.kind, o.amount, o.ev]));
  // Its workers' Monte Carlo shares are untouched too (the final pass runs the river solver).
  const pa = E.analyzeSync(Object.assign({}, hu, { mcMadeCall: false, riverSolver: false, partial: true }));
  const pb = E.analyzeSync(Object.assign({}, hu, { riverSolver: false, partial: true }));
  assert.deepStrictEqual(pb.partial, pa.partial);
});

test('side pots (sidePotHU): the one player who can act answers hero\'s bet as heads-up; nothing moves without an all-in', () => {
  // A player all-in for the main pot can't answer anything: the player left answers hero's flop bet with the heads-up
  // read, not as an answer after a call (multiway read, fold odds x OVERCALL_FOLD) as in v1.8.65.
  const base = { hero: C('Ad Qc'), board: C('Qs 7h 3d'), pot: 60, toCall: 0, stack: 300, bigBlind: 2, inPosition: true, mix: false, seed: 3,
    iterations: 6000, lookahead: false, turnSolver: false, heroCommitted: 20, heroActions: { pre: 'raise', flop: '' }, riverSolver: false, partial: true };
  const deep = { name: 'Deep', tally: {}, actions: { pre: 'call', flop: 'check' }, stack: 400, committed: 20 };
  const short = { name: 'Short', tally: {}, actions: { pre: 'call', flop: '' }, stack: 0, committed: 20 };
  const side = Object.assign({}, base, { opponents: [short, deep] });
  const folds = (r, i) => r.partial.filter((x) => x.kind === 'bet').map((x) => x.oppFolds[i] / x.n);
  const on = folds(E.analyzeSync(side), 1), old = folds(E.analyzeSync(Object.assign({}, side, { sidePotHU: false })), 1);
  const hu = folds(E.analyzeSync(Object.assign({}, base, { opponents: [deep] })), 0);
  assert.strictEqual(on.length, hu.length);
  on.forEach((f, j) => {
    assert.ok(Math.abs(f - hu[j]) < 0.03, `bet ${j}: side pot ${f.toFixed(3)}, heads-up ${hu[j].toFixed(3)}`);
    assert.ok(old[j] > f + 0.05, `bet ${j}: v1.8.65 ${old[j].toFixed(3)}, now ${f.toFixed(3)}`);
  });
  const full = E.analyzeSync(Object.assign({}, side, { partial: false, riverSolver: true }));
  assert.deepStrictEqual(full.sidePot, { allin: 1, able: 1 });
  assert.strictEqual(full.mcRiverFloor, false);
  // Without an all-in player nothing changes, multiway or heads-up.
  const mw = Object.assign({}, base, { partial: false, riverSolver: true, lookahead: true, opponents: [Object.assign({}, short, { stack: 250 }), deep] });
  const a = E.analyzeSync(Object.assign({}, mw, { sidePotHU: false })), b = E.analyzeSync(mw);
  assert.strictEqual(b.sidePot, null);
  assert.deepStrictEqual(b.ranked.map((o) => [o.kind, o.amount, o.ev]), a.ranked.map((o) => [o.kind, o.amount, o.ev]));
  // Two who can act and one all-in: reported, and it runs.
  const three = E.analyzeSync(Object.assign({}, base, { partial: false, riverSolver: true, opponents: [short, deep, Object.assign({}, deep, { name: 'Deep2' })] }));
  assert.deepStrictEqual(three.sidePot, { allin: 1, able: 2 });
});

test('hero story: a strong-looking line makes opponents fold more', () => {
  const base = flopSpot('5c 4c', { board: C('Kc 7s 2d 9h'), mix: false, lookahead: false });
  const strong = E.analyzeSync(Object.assign({}, base, { heroActions: { pre: 'raise', flop: 'bet', turn: '' } }));
  const weak = E.analyzeSync(Object.assign({}, base, { heroActions: { pre: 'call', flop: 'checkcall', turn: '' } }));
  assert.ok(strong.credibility > weak.credibility);
  // Same bet size in both (the best-ranked size can differ).
  const fold = (r) => r.ranked.find((s) => s.kind === 'bet' && s.amount === 75).foldPct;
  assert.ok(fold(strong) > fold(weak));
});

test('preflop: suited connectors realize more than offsuit junk', () => {
  const pre = (h) => E.analyzeSync({ hero: C(h), board: [], pot: 15, toCall: 5, stack: 1000, bigBlind: 10, iterations: 500,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }] }).realize;
  assert.ok(pre('9h 8h') > pre('9h 3c') + 0.05);
});

test('preflop equity table: known matchups, and the two sides add up to 1', () => {
  const EQ = E._pf.preflopEquityTable();
  const cls = (n) => E.CLASS_NAMES.indexOf(n);
  const eq = (a, b) => EQ[cls(a) * 169 + cls(b)];
  assert.ok(Math.abs(eq('AA', 'KK') - 0.82) < 0.01, 'AA vs KK ' + eq('AA', 'KK'));
  assert.ok(Math.abs(eq('AKs', 'QQ') - 0.46) < 0.01, 'AKs vs QQ ' + eq('AKs', 'QQ'));
  assert.ok(Math.abs(eq('72o', 'AA') - 0.12) < 0.01, '72o vs AA ' + eq('72o', 'AA'));
  for (let i = 0; i < 300; i++) {
    const a = (i * 37) % 169, b = (i * 91 + 7) % 169;
    assert.ok(Math.abs(EQ[a * 169 + b] + EQ[b * 169 + a] - 1) < 1e-9);
  }
  // Blocker-aware class totals match the brute-force count of compatible combo pairs.
  const M = E._pf.preflopCompat(), r = new Float64Array(169).map((_, i) => ((i * 7919) % 101) / 100);
  const fast = new Float64Array(169);
  E._pf.classMass(r, fast, 1);
  for (let a = 0; a < 169; a++) {
    let slow = 0;
    for (let b = 0; b < 169; b++) slow += M[a * 169 + b] * r[b];
    assert.ok(Math.abs(slow - fast[a]) < 1e-6 * Math.max(1, slow));
  }
});

const pfSpot = (h, extra) => E.analyzeSync(Object.assign({ hero: C(h), board: [], pot: 1.5, toCall: 0.5, stack: 99.5, bigBlind: 1, inPosition: true, mix: false, seed: 3,
  iterations: 2000, preflopIterations: 200, opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }], heroActions: { pre: 'pending' } }, extra));

test('preflop solver: heads-up spots are solved range against range', () => {
  // A solid opponent: against the home game's passive big blind the solver limps 7-2 for a sliver. Without hero's flop
  // edge (pfFlopEdge, below) 7-2 folds; with it the heads-up button opens everything.
  const aa = pfSpot('Ah As'), junk = pfSpot('7c 2d', { tableStyle: 'solid', pfFlopEdge: false });
  assert.strictEqual(aa.solver.kind, 'preflop');
  assert.notStrictEqual(aa.best.kind, 'fold');
  assert.strictEqual(junk.best.kind, 'fold');
  assert.ok(aa.ranked.every((x) => isFinite(x.ev) && x.freq >= 0 && x.freq <= 1));
  // Big blind facing a raise: aces re-raise, 7-2 folds.
  const bb = (h) => pfSpot(h, { pot: 3.5, toCall: 1.5, stack: 99, inPosition: false, pfFlopEdge: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise' } }] });
  assert.ok(['raise', 'allin'].includes(bb('Ad Ac').best.kind));
  assert.strictEqual(bb('7h 2s').best.kind, 'fold');
  // Facing a shove the solve is plain equity against the shoving range, as the Monte Carlo says.
  const shove = (h, extra) => pfSpot(h, Object.assign({ pot: 28, toCall: 22, stack: 22, inPosition: false, iterations: 20000, opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise' } }] }, extra));
  for (const h of ['Ah Jc', '6s 6d', 'Kh 9c']) {
    const a = shove(h), b = shove(h, { preflopSolver: false });
    const call = (r) => r.ranked.find((x) => x.kind === 'allin').ev;
    assert.ok(Math.abs(call(a) - call(b)) < 0.8, `${h}: ${call(a)} vs ${call(b)}`);
  }
});

test('preflop solver: an open with several players behind is solved against the field', () => {
  const open = (h) => pfSpot(h, { toCall: 1, stack: 100, inPosition: false, opponents: [1, 2, 3, 4, 5].map((i) => ({ name: 'P' + i, tally: {}, actions: { pre: 'pending' } })) });
  const aa = open('Ks Kd'), junk = open('9s 4d');
  assert.strictEqual(aa.solver.field, 5);
  assert.ok(['raise', 'allin'].includes(aa.best.kind));
  assert.strictEqual(junk.best.kind, 'fold');
  // Limpers in front: solved against the field too, with multiway equity (or the Monte Carlo if asked).
  const limpedIn = { toCall: 1, pot: 3.5, stack: 100, opponents: [{ name: 'L', tally: {}, actions: { pre: 'call' } }, { name: 'B', tally: {}, actions: { pre: 'pending' } }] };
  const limped = pfSpot('Ks Kd', limpedIn);
  assert.strictEqual(limped.solver.kind, 'preflop');
  assert.strictEqual(limped.solver.field, 2);
  assert.ok(['raise', 'allin'].includes(limped.best.kind));
  assert.strictEqual(pfSpot('Ks Kd', Object.assign({ preflopMultiway: false }, limpedIn)).solver, null);
});

test('preflop solver: hero\'s flop edge (pfFlopEdge) makes marginal opens worth playing, not junk', () => {
  // The flop leaves give hero PF_FLOP_EDGE x t of the pot on top of the realized share (audit, 4 Nov: the postflop
  // solver values the flops hero sees above the old leaves). K9o first in with three players behind folds without it.
  const open = (h, extra) => pfSpot(h, Object.assign({ toCall: 1, stack: 100, inPosition: false, opponents: [1, 2, 3].map((i) => ({ name: 'P' + i, tally: {}, actions: { pre: 'pending' } })) }, extra));
  const k9 = open('Ks 9h'), k9off = open('Ks 9h', { pfFlopEdge: false });
  assert.strictEqual(k9off.best.kind, 'fold');
  assert.ok(['raise', 'allin'].includes(k9.best.kind), k9.best.kind);
  const ev = (r) => Math.max(...r.ranked.filter((x) => x.kind === 'raise').map((x) => x.ev));
  assert.ok(ev(k9) > ev(k9off) + 0.2, ev(k9) + ' vs ' + ev(k9off));
  assert.strictEqual(open('7c 2d').best.kind, 'fold');
  assert.strictEqual(open('9s 4d', { opponents: [1, 2, 3, 4, 5].map((i) => ({ name: 'P' + i, tally: {}, actions: { pre: 'pending' } })) }).best.kind, 'fold');
  // A number replaces the default; 0 and false are the old leaves.
  assert.strictEqual(ev(open('Ks 9h', { pfFlopEdge: 0 })), ev(k9off));
  assert.ok(ev(open('Ks 9h', { pfFlopEdge: 0.15 })) > ev(k9));
  // Multiway spots take PF_FLOP_EDGE_MW (0.10; 0.14 in v1.8.36-38); pfFlopEdgeMw false gives them the heads-up
  // edge (0.06).
  assert.strictEqual(ev(open('Ks 9h', { pfFlopEdgeMw: 0.10 })), ev(k9));
  assert.ok(ev(open('Ks 9h', { pfFlopEdgeMw: 0.14 })) > ev(k9));
  const k9hu = open('Ks 9h', { pfFlopEdgeMw: false });
  assert.strictEqual(ev(k9hu), ev(open('Ks 9h', { pfFlopEdge: 0.06 })));
  assert.ok(ev(k9) > ev(k9hu), ev(k9) + ' vs ' + ev(k9hu));
  // Heads-up spots keep 0.06.
  const hu = (extra) => pfSpot('Ks 9h', Object.assign({ toCall: 1, stack: 100, inPosition: false, opponents: [{ name: 'P1', tally: {}, actions: { pre: 'pending' } }] }, extra));
  assert.strictEqual(ev(hu()), ev(hu({ pfFlopEdgeMw: false })));
});

test('preflop solver: limped and raised multiway pots use multiway equity', () => {
  const bb = (h) => pfSpot(h, { pot: 3.5, toCall: 0, inPosition: false, heroActions: {},
    opponents: [{ name: 'L1', tally: {}, actions: { pre: 'call' } }, { name: 'L2', tally: {}, actions: { pre: 'call' } }] });
  const aa = bb('As Ad'), junk = bb('9c 4d');
  assert.ok(['raise', 'bet', 'allin'].includes(aa.best.kind));
  assert.strictEqual(junk.best.kind, 'check');
  const vsRaise = (h, extra) => pfSpot(h, Object.assign({ pot: 7.5, toCall: 2, inPosition: false, heroActions: {},
    opponents: [{ name: 'R', tally: {}, actions: { pre: 'raise' }, pfAggressor: true }, { name: 'C', tally: {}, actions: { pre: 'call' } }] }, extra));
  // 7-2 offsuit folds at the 0.06 edge. 9-4 offsuit did too on the v1.8.69 read of the raiser (the call -0.02bb); with
  // RAISE_MIX (v1.8.74: a share of the raiser's range is everything they play) its call is +0.18bb there.
  const big = vsRaise('As Ad'), weak = vsRaise('7c 2d', { pfFlopEdgeMw: false });
  assert.strictEqual(big.solver.kind, 'preflop');
  assert.ok(['raise', 'allin'].includes(big.best.kind));
  assert.strictEqual(weak.best.kind, 'fold');
  assert.strictEqual(vsRaise('9c 4d', { pfFlopEdgeMw: false, raiseMix: false }).best.kind, 'fold');
  // With the multiway flop edge (0.10) the big blind's 9-4 offsuit call is a near tie (about +0.45bb; +0.25bb on the
  // v1.8.69 read of the raiser, +0.5bb there at 0.14).
  const weakCall = vsRaise('9c 4d').ranked.find((x) => x.kind === 'call');
  assert.ok(weakCall && Math.abs(weakCall.ev) < 0.6, weakCall && weakCall.ev);
  // Hero's multiway share is below the share against the strongest single hand.
  const opps = [0, 1, 2].map(() => ({ W: new Float64Array(1326).fill(1), pending: false }));
  const m = E._pf.preflopMulti(opps, [], [], (x) => x, 0, 400, 7);
  const cls = (n) => E.PREFLOP_ORDER.indexOf(n) >= 0 && E._pf.classIndex(n);
  assert.ok(m.kappa[cls('AA')] < 1 && m.kappa[cls('AA')] > 0.7);
  assert.ok(m.kappa[cls('72o')] < m.kappa[cls('AA')]);
});

const turnSpot = (h, extra) => Object.assign({
  hero: C(h), board: C('Ts 9s 4d 2c'), pot: 20, toCall: 8, stack: 80, bigBlind: 1, inPosition: true, mix: false, seed: 5, iterations: 2000,
  opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet' } }], heroActions: { pre: 'call', flop: 'call' },
}, extra);

test('turn solver: computer mode only; raises a big draw, gives up on air', () => {
  assert.strictEqual(E.analyzeSync(turnSpot('Qs Js')).solver, null);
  const solve = (h) => E.analyzeSync(turnSpot(h, { turnSolver: true, turnIterations: 40 }));
  const draw = solve('Qs Js'), air = solve('Ah Kh');
  assert.strictEqual(draw.solver.kind, 'turn');
  assert.notStrictEqual(draw.best.kind, 'fold');
  assert.strictEqual(air.best.kind, 'fold');
  for (const r of [draw, air]) assert.ok(r.ranked.every((x) => isFinite(x.ev)));
});

test('turn solver: workers\' solves are averaged in the final pass', () => {
  const parts = [1, 2].map((seed) => E.analyzeSync(turnSpot('Qs Js', { turnSolver: true, turnIterations: 20, seed, partial: true })));
  assert.ok(parts.every((p) => p.partial && p.solved && p.solved.kind === 'turn'));
  const fin = E.analyzeSync(turnSpot('Qs Js', { merge: parts.map((p) => p.partial), solvedMerge: parts.map((p) => p.solved) }));
  assert.strictEqual(fin.solver.kind, 'turn');
  assert.strictEqual(fin.solver.runs, 2);
  const ev = (list, kind) => list.find((a) => a.kind === kind).ev;
  const mean = (ev(parts[0].solved.actions, 'call') + ev(parts[1].solved.actions, 'call')) / 2;
  assert.ok(Math.abs(fin.ranked.find((x) => x.kind === 'call').ev - mean) < 1e-9);
});

test('multiway: the field folds only when every player folds', () => {
  const a = E._pf.computeStats({}, 'typical'), b = E._pf.computeStats({}, 'loose');
  const f = E._pf.fieldStats([a, b], a);
  const want = E._pf.foldAtSize(a, 0.66, 5) * E._pf.foldAtSize(b, 0.66, 5);
  assert.ok(Math.abs(E._pf.foldAtSize(f, 0.66, 5) - want) < 1e-9);
  assert.ok(f.betFreq > Math.max(a.betFreq, b.betFreq));
});

test('multiway: until someone stays, everyone folds as often as each heads-up read folds, multiplied', () => {
  // #39: a bet into two players is answered with each one's heads-up read until one of them stays,
  // so the chance that both fold is the product of their heads-up fold rates (same pot, same bet).
  // The multiway first answers' extra folds (MW_BET_SLOPE since v1.8.52, mwBetFold before) are off for that; with
  // them on, bets of 40% of the pot or more get folded more than the product, and a third of the pot as often.
  const T2 = { bet: 10, check: 20, call: 14, raise: 2, fold: 6 };
  const A = { name: 'A', tally: {}, actions: { pre: 'call', flop: '' }, committed: 6, stack: 300 };
  const B = { name: 'B', tally: T2, actions: { pre: 'raise', flop: '' }, committed: 6, stack: 300 };
  const spot = (opponents, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 5h'), board: C('Kc 7d 2s'), pot: 18, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: false, mix: false, seed: 7, iterations: 6000, lookahead: false, mwBetFold: false, mwBetSlope: false, opponents }, extra));
  const ra = spot([A]), rb = spot([B]), rab = spot([A, B]), rabOn = spot([A, B], { mwBetFold: true });
  const fold = (r, amt) => r.ranked.find((s) => s.kind === 'bet' && s.amount === amt).foldPct;
  for (const amt of [6, 14, 27]) {
    const want = fold(ra, amt) * fold(rb, amt), got = fold(rab, amt);
    assert.ok(Math.abs(got - want) < 0.02, `bet ${amt}: both fold ${got}, heads-up rates multiplied ${want}`);
  }
  assert.ok(Math.abs(fold(rabOn, 6) - fold(rab, 6)) < 0.04, `mwBetFold, bet 6: both fold ${fold(rabOn, 6)} vs ${fold(rab, 6)}`);
  for (const amt of [14, 27]) assert.ok(fold(rabOn, amt) > fold(rab, amt) + 0.08, `mwBetFold, bet ${amt}: both fold ${fold(rabOn, amt)} vs ${fold(rab, amt)}`);
  // MW_BET_SLOPE (the default): a third of the pot exactly as the product, more folds the bigger the bet, and more
  // again into three players (two of A plus B) than into two.
  const rabS = spot([A, B], { mwBetSlope: true }), A2 = Object.assign({}, A, { name: 'A2' });
  assert.strictEqual(fold(rabS, 6), fold(rab, 6), 'mwBetSlope, bet 6');
  const g14 = fold(rabS, 14) - fold(rab, 14), g27 = fold(rabS, 27) - fold(rab, 27);
  assert.ok(g14 > 0.02 && g27 > g14 + 0.02, `mwBetSlope: both fold +${g14} at 14, +${g27} at 27`);
  const r3 = spot([A, B, A2]), r3S = spot([A, B, A2], { mwBetSlope: true });
  assert.ok(fold(r3S, 27) / fold(r3, 27) > 2 * fold(rabS, 27) / fold(rab, 27), `mwBetSlope, three players at 27: ${fold(r3S, 27)} vs ${fold(r3, 27)}`);
});

test('mwBetSlope (v1.8.52): the shift grows with size from 40% of the pot, more into three players, per player', () => {
  const cfg = E.MW_BET_SLOPE;
  assert.strictEqual(E.mwBetShift(cfg, 0.4, 2), 0);
  assert.strictEqual(E.mwBetShift(cfg, 0.25, 3), 0);
  assert.ok(Math.abs(E.mwBetShift(cfg, 0.8, 2) - cfg.slope * Math.log(2)) < 1e-12);
  assert.ok(Math.abs(E.mwBetShift(cfg, 0.8, 3) - (cfg.slope + cfg.slope3) * Math.log(2)) < 1e-12);
  assert.strictEqual(E.mwBetShift(cfg, 3, 2), E.mwBetShift(cfg, cfg.cap, 2), 'capped');
  // A player's own first answers (tally.mwFolds) scale the group's shift: none read as the group, folds at big sizes
  // raise it, calls lower it; answers under 40% of the pot carry no shift, so they don't count.
  const st = E.computeStats({}, 'typical');
  const ans = (y, m, f, k) => Array.from({ length: m }, () => ({ y, f: f || 1, n: 3, ck: 0, ag: 0, rr: 0, k: k || 2 }));
  assert.strictEqual(E.mwBetSlopeOwn(st, cfg, []).mult, 1);
  assert.strictEqual(E.mwBetSlopeOwn(st, cfg, undefined).mult, 1);
  assert.strictEqual(E.mwBetSlopeOwn(st, Object.assign({}, cfg, { tau: 0 }), ans(1, 10)).mult, 1);
  assert.strictEqual(E.mwBetSlopeOwn(st, cfg, ans(1, 10, 0.35)).n, 0, 'under 40% of the pot');
  assert.strictEqual(E.mwBetSlopeOwn(st, cfg, ans(1, 10).map((a) => Object.assign(a, { n: 1 }))).n, 0, 'preflop');
  const folds = E.mwBetSlopeOwn(st, cfg, ans(1, 10)), calls = E.mwBetSlopeOwn(st, cfg, ans(0, 10));
  assert.ok(folds.mult > 1.2 && folds.n === 10, 'ten folds: x' + folds.mult);
  assert.ok(calls.mult < 0.8, 'ten calls: x' + calls.mult);
  assert.ok(E.mwBetSlopeOwn(st, cfg, ans(0, 30)).mult < calls.mult, 'more calls move it further');
  // Through the engine: hero opening the betting only (raises are COLD_RAISE's), the player's own answers move it.
  const T2 = { bet: 10, check: 20, call: 14, raise: 2, fold: 6 };
  const A = (mw) => ({ name: 'A', tally: Object.assign({}, T2, { mwFolds: mw }), actions: { pre: 'call', flop: '' }, committed: 6, stack: 300 });
  const B = { name: 'B', tally: T2, actions: { pre: 'raise', flop: '' }, committed: 6, stack: 300 };
  const spot = (mw, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 5h'), board: C('Kc 7d 2s'), pot: 18, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: false, mix: false, seed: 7, iterations: 6000, lookahead: false, opponents: [A(mw), B] }, extra));
  const fold = (r) => r.ranked.find((s) => s.kind === 'bet' && s.amount === 27).foldPct;
  const r0 = spot([]), rf = spot(ans(1, 12)), rc = spot(ans(0, 12)), roff = spot([], { mwBetSlope: false });
  assert.ok(fold(r0) > fold(roff) + 0.02, `group shift at 27: ${fold(r0)} vs off ${fold(roff)}`);
  assert.ok(fold(rf) > fold(r0) + 0.02 && fold(rc) < fold(r0) - 0.02, `all-fold at 27: folder ${fold(rf)}, none ${fold(r0)}, caller ${fold(rc)}`);
  const mb = r0.opponents[0].stats.mwBet;
  assert.ok(mb && mb.mult === 1 && mb.n === 0 && Math.abs(mb.shift - cfg.slope) < 1e-12, 'stats.mwBet ' + JSON.stringify(mb));
  // Facing a bet (hero raising), the shift is off.
  const raise = spot([], { toCall: 6, pot: 24, opponents: [Object.assign(A([]), { bet: 6 }), B] });
  assert.ok(!raise.opponents[0].stats.mwBet, 'no shift facing a bet');
});

test('mwBetSlope chip (v1.8.64): the shift only for bets big in chips, per player from answers to such bets', () => {
  const cfg = Object.assign({}, E.MW_BET_SLOPE, { chip: [5, 25] });
  assert.strictEqual(E.mwChipRamp(null, 3), 1);
  assert.strictEqual(E.mwChipRamp([5, 25], undefined), 1, 'unknown bet: the full shift, as before');
  assert.strictEqual(E.mwChipRamp([5, 25], 5), 0);
  assert.strictEqual(E.mwChipRamp([5, 25], 2), 0);
  assert.strictEqual(E.mwChipRamp([5, 25], 40), 1);
  assert.ok(Math.abs(E.mwChipRamp([5, 25], Math.sqrt(125)) - 0.5) < 1e-12, 'half way in ln(bet)');
  assert.strictEqual(E.mwBetShift(cfg, 1.5, 3, 4), 0, 'a 4bb bet: no shift');
  assert.strictEqual(E.mwBetShift(cfg, 1.5, 3, 30), E.mwBetShift(E.MW_BET_SLOPE, 1.5, 3), '30bb: the full shift');
  // Per player: answers to bets under `lo` carry no shift, so they don't move the player's multiplier.
  const st = E.computeStats({}, 'typical');
  const ans = (y, m, b) => Array.from({ length: m }, () => ({ y, f: 1, n: 3, ck: 0, ag: 0, rr: 0, k: 3, b }));
  assert.strictEqual(E.mwBetSlopeOwn(st, cfg, ans(0, 10, 4)).n, 0, 'small bets');
  assert.ok(E.mwBetSlopeOwn(st, cfg, ans(0, 10, 30)).mult < 0.8, 'big bets called');
  assert.ok(E.mwBetSlopeOwn(st, cfg, ans(0, 10)).mult < 0.8, 'no b: as before');
  // Through the engine: the biggest bet (1.5 pots) into three players at 2bb blinds (27 chips, 13.5bb: part of the shift)
  // and at 10bb blinds (25 chips, 2.5bb: none, as off).
  const T2 = { bet: 10, check: 20, call: 14, raise: 2, fold: 6 };
  const O = (nm) => ({ name: nm, tally: T2, actions: { pre: 'call', flop: '' }, committed: 6, stack: 300 });
  const spot = (bb, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 5h'), board: C('Kc 7d 2s'), pot: 18, toCall: 0, stack: 300, bigBlind: bb,
    inPosition: false, mix: false, seed: 7, iterations: 6000, lookahead: false, opponents: [O('A'), O('B'), O('D')] }, extra));
  const fold = (r) => r.ranked.filter((s) => s.kind === 'bet').sort((x, y) => y.amount - x.amount)[0].foldPct;
  const on2 = fold(spot(2)), ch2 = fold(spot(2, { mwBetSlope: { chip: [5, 25] } })), off2 = fold(spot(2, { mwBetSlope: false }));
  assert.ok(on2 > ch2 + 0.02 && ch2 > off2 + 0.02, `13.5bb: on ${on2}, chip ${ch2}, off ${off2}`);
  const ch10 = fold(spot(10, { mwBetSlope: { chip: [5, 25] } })), off10 = fold(spot(10, { mwBetSlope: false }));
  assert.ok(Math.abs(ch10 - off10) < 1e-9, `2.5bb: chip ${ch10}, off ${off10}`);
  assert.strictEqual(JSON.stringify(spot(2, { mwBetSlope: { chip: null } }).ranked), JSON.stringify(spot(2).ranked), 'chip null is the v1.8.63 rule');
});

test('mwBetFold per player (v1.8.29): no answers read as the table, folds raise the odds, calls lower them', () => {
  // A player's own first answers to hero's multiway bets (tally.mwFolds) move the table's x2 (MW_BET_FOLD); with
  // none, or with tau 0, everyone gets x2. Answers under 30% of the pot, preflop ones and answers to someone else
  // don't count.
  const st = E.computeStats({}, 'typical');
  const cfg = E.MW_BET_FOLD;
  const ans = (y, m, f) => Array.from({ length: m }, () => ({ y, f: f || 0.66, n: 3, ck: 0, ag: 0, rr: 0, k: 2 }));
  assert.strictEqual(E.mwBetOdds(st, cfg, []).odds, cfg.odds);
  assert.strictEqual(E.mwBetOdds(st, cfg, undefined).odds, cfg.odds);
  assert.strictEqual(E.mwBetOdds(st, Object.assign({}, cfg, { tau: 0 }), ans(1, 10)).odds, cfg.odds);
  assert.strictEqual(E.mwBetOdds(st, cfg, ans(1, 10, 0.25)).n, 0, 'under 30% of the pot');
  const folds = E.mwBetOdds(st, cfg, ans(1, 10)), calls = E.mwBetOdds(st, cfg, ans(0, 10));
  assert.ok(folds.odds > cfg.odds * 1.3 && folds.n === 10, 'ten folds: x' + folds.odds);
  assert.ok(calls.odds < cfg.odds / 1.3, 'ten calls: x' + calls.odds);
  // More answers move it further, and the prior keeps it within reach of the table.
  assert.ok(E.mwBetOdds(st, cfg, ans(1, 30)).odds > folds.odds);
  assert.ok(E.mwBetOdds(st, cfg, ans(1, 3)).odds < folds.odds);
  // Through the engine: one player who always folds to hero's multiway bets, one who always calls; the same tallies otherwise.
  const T2 = { bet: 10, check: 20, call: 14, raise: 2, fold: 6 };
  const A = (mw) => ({ name: 'A', tally: Object.assign({}, T2, { mwFolds: mw }), actions: { pre: 'call', flop: '' }, committed: 6, stack: 300 });
  const B = { name: 'B', tally: T2, actions: { pre: 'raise', flop: '' }, committed: 6, stack: 300 };
  const spot = (mw, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 5h'), board: C('Kc 7d 2s'), pot: 18, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: false, mix: false, seed: 7, iterations: 6000, lookahead: false, mwBetFold: true, opponents: [A(mw), B] }, extra));
  const fold = (r) => r.ranked.find((s) => s.kind === 'bet' && s.amount === 14).foldPct;
  const r0 = spot([]), rf = spot(ans(1, 12)), rc = spot(ans(0, 12)), rflat = spot(ans(1, 12), { mwBetFold: { tau: 0 } });
  assert.ok(fold(rf) > fold(r0) + 0.02 && fold(rc) < fold(r0) - 0.02, `all-fold at 14: folder ${fold(rf)}, none ${fold(r0)}, caller ${fold(rc)}`);
  assert.strictEqual(fold(rflat), fold(r0), 'tau 0 is the flat v1.8.28 rule');
});

test('checkBetTilt per player (v1.8.29): the table tilt without shows, the shows move it', () => {
  const cfg = E.CHECK_BET_TILT;
  assert.strictEqual(E.checkBetLearned([], cfg).tilt, cfg.tilt);
  assert.strictEqual(E.checkBetLearned(undefined, cfg).tilt, cfg.tilt);
  // A show whose likelihood peaks at no tilt, and one that peaks at the top; only river bets after hero's check count.
  const show = (peak, extra) => Object.assign({ hck: true, sd: true, actions: { river: 'bet' }, fit: { v: E.FIT_VERSION, tl: E.TILTS.map((x) => -4 * (x - peak) * (x - peak)) } }, extra);
  const weak = Array.from({ length: 6 }, () => show(0)), strong = Array.from({ length: 6 }, () => show(0.75));
  const w = E.checkBetLearned(weak, cfg), s = E.checkBetLearned(strong, cfg);
  assert.ok(w.tilt < cfg.tilt - 0.02 && w.n === 6, 'weak shows: ' + w.tilt);
  assert.ok(s.tilt > cfg.tilt + 0.02, 'strong shows: ' + s.tilt);
  assert.strictEqual(E.checkBetLearned(weak.map((x) => Object.assign({}, x, { hck: false })), cfg).n, 0, 'hero did not check');
  assert.strictEqual(E.checkBetLearned(weak.map((x) => Object.assign({}, x, { actions: { river: 'call' } })), cfg).n, 0, 'not a bet');
  assert.strictEqual(E.checkBetLearned(weak, Object.assign({}, cfg, { learn: false })).tilt, cfg.tilt);
});

test('checkBetTilt (v1.8.36): learned from showdowns only, 0.3 for the table', () => {
  const cfg = E.CHECK_BET_TILT;
  assert.strictEqual(cfg.tilt, 0.3);
  assert.strictEqual(cfg.sd, true);
  const show = (peak, extra) => Object.assign({ hck: true, actions: { river: 'bet' }, fit: { v: E.FIT_VERSION, tl: E.TILTS.map((x) => -4 * (x - peak) * (x - peak)) } }, extra);
  // Bluffs shown after everyone folded (sd false) don't move the read; showdowns do.
  const bragged = Array.from({ length: 6 }, () => show(-0.5, { sd: false }));
  assert.deepStrictEqual(E.checkBetLearned(bragged, cfg), { tilt: cfg.tilt, n: 0 });
  assert.strictEqual(E.checkBetLearned(bragged.map((x) => Object.assign({}, x, { sd: true })), cfg).n, 6);
  // Shows saved before v1.8.36 (no sd) count when hero was still in when they were turned up.
  assert.strictEqual(E.checkBetLearned(bragged.map((x) => Object.assign({}, x, { sd: undefined, hp: { in: true, put: 10 } })), cfg).n, 6);
  assert.strictEqual(E.checkBetLearned(bragged.map((x) => Object.assign({}, x, { sd: undefined, hp: { in: false, put: 10 } })), cfg).n, 0);
  // { sd: false } learns from every show, as in v1.8.35.
  const old = E.checkBetLearned(bragged, Object.assign({}, cfg, { sd: false, tilt: 0.2 }));
  assert.ok(old.n === 6 && old.tilt < 0.2 - 0.02, 'every show: ' + JSON.stringify(old));
});

test('checkBetTilt.tree (v1.8.40, off): after hero checks the river first, the river solver\'s opponent bets fewer bluffs by their check-bet read', () => {
  assert.strictEqual(E.CHECK_BET_TILT.tree, false);
  assert.ok(Math.abs(E.checkBetBluffs(0.3, 0.6) - 0.287) < 0.002, String(E.checkBetBluffs(0.3, 0.6)));
  assert.strictEqual(E.checkBetBluffs(0, 0.6), 1);
  assert.ok(E.checkBetBluffs(-0.3, 0.6) > 1);
  const spot = (hero, extra) => E.analyzeSync(riverSpot(hero, Object.assign({ toCall: 0, pot: 200, riverIterations: 300, seed: 1,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: '' }, sizes: {}, committed: 100, stack: 900 }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'check' } }, extra)));
  const evs = (r) => r.ranked.map((s) => s.kind + s.amount + ':' + s.ev.toFixed(6)).join(' ');
  const chk = (r) => r.ranked.find((s) => s.kind === 'check').ev;
  // A tilt of 0 in the tree is the old tree exactly; a strong one moves the solve.
  assert.strictEqual(evs(spot('Kh Jd', { checkBetTilt: { tree: false } })), evs(spot('Kh Jd', { checkBetTilt: { tilt: 0, learn: false, tree: true } })));
  assert.strictEqual(evs(spot('Kh Jd', {})), evs(spot('Kh Jd', { checkBetTilt: { tree: false } })), 'off by default');
  // Fewer bluffs after hero's check: a weaker check-back range, so hero's air shows down better.
  const air = (x) => chk(spot('7c 6d', { checkBetTilt: x }));
  assert.ok(air({ tilt: 0.75, learn: false, tree: true }) > air({ tree: false }) + 1, `air check ${air({ tree: false })} -> ${air({ tilt: 0.75, learn: false, tree: true })}`);
  // Hero facing the bet, or acting last: no change.
  const ip = (x) => evs(E.analyzeSync(riverSpot('Kh Jd', { seed: 1, checkBetTilt: x })));
  assert.strictEqual(ip({ tilt: 0.3, learn: false, tree: false }), ip({ tilt: 0.3, learn: false, tree: true }));
});

test('tracker: a show records whether it reached a showdown (sd); tagShowdown fills older shows in, once', () => {
  const live = replay(sd).t.db.players.V.tally.shows[0];
  assert.strictEqual(live.sd, true, 'called the river bet, cards turned up at the showdown');
  // The same hand with hero folding to the river bet: V shows anyway.
  const folded = sd.filter((m, i) => i !== 33).map((m, i) => (i === 32 ? Object.assign({}, m, { data: Object.assign({}, m.data, { actionType: 'fold', makeBetValue: 0 }) }) : m));
  const vol = replay(folded).t.db.players.V.tally.shows[0];
  assert.deepStrictEqual(vol.cards, ['7c', '6c']);
  assert.strictEqual(vol.sd, false, 'shown after hero folded');
  assert.strictEqual(vol.hp.in, false);
  const t = new T({ players: { B: { name: 'Bo', tally: { shows: [
    { cards: ['Kd', 'Qd'], board: ['Kc', '7d', '2s', '9h', '3c'], actions: { river: 'bet' } },
    { cards: ['5d', '5c'], board: ['Kc', '7d', '2s', '9h', '3c'], actions: { river: 'bet' } },
    { cards: ['Ah', 'Jh'], board: ['Kc', '7d', '2s', '9h', '3c'], actions: { river: 'bet' } },
  ] } } } });
  const entry = (shown, others, boFolded) => ({ t: 1, bigBlind: 2, board: ['Kc', '7d', '2s', '9h', '3c'], log: [],
    players: [{ name: 'Hero', hero: true, folded: others, shown: [] }, { name: 'Bo', folded: !!boFolded, shown }, { name: 'Cy', folded: !boFolded, shown: [] }] });
  // The third: Bo folded (to a raise) and showed while Hero and Cy went on to the showdown.
  assert.strictEqual(t.tagShowdown([entry(['Kd', 'Qd'], false), entry(['5c', '5d'], true), entry(['Ah', 'Jh'], false, true)]), 3);
  assert.deepStrictEqual(t.db.players.B.tally.shows.map((x) => x.sd), [true, false, false]);
  assert.strictEqual(t.tagShowdown([entry(['Kd', 'Qd'], false)]), 0, 'already there');
});

test('riverRaiseTilt per player (v1.8.32): the table tilt without shows, the player\'s river raises move it', () => {
  const cfg = E.RIVER_RAISE_TILT;
  assert.strictEqual(E.riverRaiseLearned([], cfg).tilt, cfg.tilt);
  const show = (peak, extra) => Object.assign({ actions: { river: 'raise' }, fit: { v: E.FIT_VERSION, tl: E.TILTS.map((x) => -4 * (x - peak) * (x - peak)) } }, extra);
  const weak = Array.from({ length: 6 }, () => show(0)), strong = Array.from({ length: 6 }, () => show(0.75));
  const w = E.riverRaiseLearned(weak, cfg), s = E.riverRaiseLearned(strong, cfg);
  assert.ok(w.tilt < cfg.tilt - 0.02 && w.tilt >= 0 && w.n === 6, 'weak raises: ' + w.tilt);
  assert.ok(s.tilt > cfg.tilt + 0.02, 'strong raises: ' + s.tilt);
  assert.strictEqual(E.riverRaiseLearned(weak.map((x) => Object.assign({}, x, { actions: { river: 'checkraise' } })), cfg).n, 6, 'check-raises count');
  assert.strictEqual(E.riverRaiseLearned(weak.map((x) => Object.assign({}, x, { actions: { river: 'bet' } })), cfg).n, 0, 'bets do not');
  assert.strictEqual(E.riverRaiseLearned(weak, Object.assign({}, cfg, { learn: false })).tilt, cfg.tilt);
  // In a spot: hero facing a river raise from a player whose shown raises were weak reads them weaker than the table's 0.3.
  const spot = (shows, extra) => E.analyzeSync(Object.assign({
    hero: [E.parseCard('Ks'), E.parseCard('Qd')], board: ['Kh', '8c', '4d', '2s', '7h'].map(E.parseCard), pot: 80, toCall: 40, stack: 300, bigBlind: 2,
    inPosition: false, tableStyle: 'typical', heroActions: { pre: 'raise', flop: 'bet', turn: 'bet', river: 'bet' }, heroSizes: {}, heroPosition: 'early',
    heroPfAggressor: true, opponents: [{ name: 'V', tally: { shows }, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'raise' }, sizes: { river: 0.5 },
      position: 'late', committed: 60, stack: 240, bet: 60 }], iterations: 3000, chipTilt: false, mix: false, seed: 2, heroPotTilt: false,
  }, extra));
  const eqTable = spot([]).equity.share, eqWeak = spot(weak).equity.share, eqFlat = spot(weak, { riverRaiseTilt: { learn: false } }).equity.share;
  assert.ok(eqWeak > eqTable + 0.01, `weak raiser ${eqWeak} vs table ${eqTable}`);
  assert.strictEqual(eqFlat, eqTable);
});

test('tracker: tagMwFolds and tagCheckBet fill in multiway answers and river checks from stored hands, once', () => {
  const t = new T({ players: { A: { name: 'Al', tally: {} }, B: { name: 'Bo', tally: {} } } });
  const hand = (t0, betAmt, bAct) => ({
    t: t0, bigBlind: 2, board: ['Kc', '7d', '2s', '9h', '3c'],
    players: [{ name: 'Hero', hero: true, stack: 300, shown: [] }, { name: 'Al', stack: 300, shown: [] }, { name: 'Bo', stack: 300, shown: ['Kd', 'Qd'] }],
    log: [
      { st: 'pre', who: 'Hero', act: 'sb', amt: 1 }, { st: 'pre', who: 'Al', act: 'bb', amt: 2 }, { st: 'pre', who: 'Bo', act: 'call', amt: 2 },
      { st: 'pre', who: 'Hero', act: 'call', amt: 1 }, { st: 'pre', who: 'Al', act: 'check', amt: 0 },
      { st: 'flop', who: 'Hero', act: 'bet', amt: betAmt, pot: 6, hero: true }, { st: 'flop', who: 'Al', act: 'fold', amt: 0 },
      { st: 'flop', who: 'Bo', act: bAct, amt: betAmt },
      { st: 'river', who: 'Hero', act: 'check', amt: 0, hero: true }, { st: 'river', who: 'Bo', act: 'bet', amt: 10 },
    ],
  });
  // Bo's show is in his read with no hck; the second hand's flop bet is under 30% of the pot.
  t.db.players.B.tally.shows = [{ cards: ['Kd', 'Qd'], board: ['Kc', '7d', '2s', '9h', '3c'], actions: { river: 'bet' } }];
  assert.strictEqual(t.tagMwFolds([hand(2, 1, 'call'), hand(1, 4, 'call')]), 2);
  assert.deepStrictEqual(t.db.players.A.tally.mwFolds, [{ y: 1, f: 0.667, n: 3, ck: 0, ag: 0, rr: 0, k: 2, b: 2, at: 1 }]);
  assert.deepStrictEqual(t.db.players.B.tally.mwFolds, [{ y: 0, f: 0.667, n: 3, ck: 0, ag: 0, rr: 0, k: 2, b: 2, at: 1 }]);
  // tagMwChips (v1.8.64): an entry stored without its bet in big blinds gets it from its hand, once; others stay as they are.
  delete t.db.players.A.tally.mwFolds[0].b;
  t.db.players.B.tally.mwFolds.push({ y: 1, f: 0.5, n: 3, ck: 0, ag: 0, rr: 0, k: 2, at: 1 });
  assert.strictEqual(t.tagMwChips([hand(1, 4, 'call')]), 1);
  assert.strictEqual(t.db.players.A.tally.mwFolds[0].b, 2);
  assert.strictEqual(t.db.players.B.tally.mwFolds[1].b, undefined, 'no stored answer of that size');
  assert.strictEqual(t.tagMwChips([hand(1, 4, 'call')]), 0, 'already there');
  assert.strictEqual(t.tagCheckBet([hand(1, 4, 'call')]), 1);
  assert.strictEqual(t.db.players.B.tally.shows[0].hck, true);
  assert.strictEqual(t.tagCheckBet([hand(1, 4, 'call')]), 0, 'already there');
});

test('trustShows (off): read trust from the table\'s showdown hit rate, not the player\'s own', () => {
  const tally = (hits) => {
    const t = T.blankTally();
    t.pfFold = 10; t.pfCall = 15; t.pfRaise = 2;
    t.shows = Array.from({ length: 5 }, (_, i) => ({ cards: ['As', 'Kd'], board: ['2c', '3c', '4c'], fit: { top: i < hits ? 0.2 : 0.8, lr: 1, sq: 0.5, v: E.FIT_VERSION } }));
    return t;
  };
  const ew = (hits, ctx) => E.computeStats(tally(hits), 'typical', null, ctx).exploitWeight;
  assert.ok(ew(4) > ew(1) + 0.1, 'by default one player\'s hits move it: ' + ew(1) + ' ' + ew(4));
  near(ew(1, { hitTrust: 0.9 }), ew(4, { hitTrust: 0.9 }));
  near(ew(1, { hitTrust: 0.9 }), Math.max(0.3, Math.min(0.95, (0.5 + (0.4 * 27) / 120) * 0.9)), 0.01);
});

test('tiltFit (v1.8.54, on): learned range tilts pulled 8x harder to the population, so near-flat shows keep the centre', () => {
  // Shows whose log-likelihood rises by a per tilt unit (tl linear in the tilt), passive or betting lines.
  const tally = (n, a, agg) => {
    const t = T.blankTally();
    t.pfFold = 10; t.pfCall = 15; t.pfRaise = 2;
    t.shows = Array.from({ length: n }, () => ({ cards: ['As', 'Kd'], board: ['2c', '3c', '4c'],
      fit: { top: 0.5, lr: 1, sq: 0.5, tl: E.TILTS.map((x) => a * x), nl: E.NOISES.map(() => 0), agg, v: E.FIT_VERSION } }));
    return t;
  };
  const pas = (t, ctx) => E.computeStats(t, 'typical', null, ctx).tiltPas;
  const agg = (t, ctx) => E.computeStats(t, 'typical', null, ctx).tiltAgg;
  assert.strictEqual(E.tiltFitScale(undefined), E.TILT_FIT.scale);
  assert.strictEqual(E.TILT_FIT.scale, 8);
  assert.strictEqual(E.tiltFitScale(false), 1);
  assert.strictEqual(E.tiltFitScale(4), 4);
  // 8 Dec #123: Mark's 13 passive shows put 0 about 0.6 nats ahead of -0.15. The old fit moved off the centre on that.
  const mark = tally(13, 0.32, false);
  assert.ok(pas(mark, { tiltFit: 1 }) >= -0.1, 'old rule moves: ' + pas(mark, { tiltFit: 1 }));
  near(pas(mark), -0.15, 0.03);
  near(pas(mark), pas(mark, { tiltFit: 8 }), 1e-9);
  // 40 shows that each lean 0.2 nats toward 0 still move the read, by less than the old fit.
  const lean = tally(40, 0.2 / 0.15, false);
  assert.ok(pas(lean) > -0.08 && pas(lean) < pas(lean, { tiltFit: 1 }), pas(lean) + ' ' + pas(lean, { tiltFit: 1 }));
  // Betting lines: the same pull, around 0 (kUp above it).
  const bets = tally(30, 1, true);
  assert.ok(agg(bets) > 0 && agg(bets) < agg(bets, { tiltFit: 1 }), agg(bets) + ' ' + agg(bets, { tiltFit: 1 }));
  // No shows: the centre either way.
  assert.strictEqual(pas(tally(0, 0, false)), -0.15);
  // scoreShow takes the scale for its tilted range; the TILTS likelihoods (untilted range) don't depend on it.
  const sh = { cards: ['Ah', 'Kh'], board: ['Qh', '7d', '2c', '9s', '3h'], actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' }, position: 'bb' };
  const s1 = E.scoreShow(sh, lean, 'typical', null, { tiltFit: 1 }), s8 = E.scoreShow(sh, lean, 'typical', null);
  assert.deepStrictEqual(s1.tl, s8.tl);
});

test('vsRaise (v1.8.44, on): answers to raises after the flop by role, the same from stored hands; per-player reads', () => {
  // A bets, B calls, C raises: A answers as the bettor, B as having called, D (not acted) cold.
  const L = [{ st: 'pre', who: 'A', act: 'call' }, { st: 'flop', who: 'D0', act: 'check' }, { st: 'flop', who: 'A', act: 'bet', amt: 4 },
    { st: 'flop', who: 'B', act: 'call', amt: 4 }, { st: 'flop', who: 'C', act: 'raise', amt: 16, hero: true }];
  const at = (who, act) => T.vsRaiseEntry(L, { st: 'flop', who, act });
  assert.strictEqual(at('A', 'call').role, 'b');
  assert.strictEqual(at('B', 'fold').role, 'c');
  assert.strictEqual(at('D', 'fold').role, 'u');
  assert.strictEqual(at('D0', 'fold').role, 'k');
  assert.strictEqual(at('D0', 'fold').ck, 1);
  assert.strictEqual(at('A', 'raise').y, 'r');
  assert.strictEqual(at('A', 'call').h, 1);
  assert.strictEqual(T.vsRaiseEntry(L.slice(0, 4), { st: 'flop', who: 'D', act: 'fold' }), null, 'one bet only');
  assert.strictEqual(T.vsRaiseEntry(L, { st: 'pre', who: 'D', act: 'fold' }), null, 'preflop');
  // Live tracker and stored hands agree (tagVsRaise), and the list stays out of decay.
  const t = new T({ players: { A: { name: 'Al', tally: {} }, B: { name: 'Bo', tally: {} } } });
  const hand = {
    t: 1, bigBlind: 2, board: ['Kc', '7d', '2s'],
    players: [{ name: 'Hero', hero: true, stack: 300 }, { name: 'Al', stack: 300 }, { name: 'Bo', stack: 300 }],
    log: [{ st: 'pre', who: 'Hero', act: 'sb', amt: 1 }, { st: 'pre', who: 'Al', act: 'bb', amt: 2 }, { st: 'pre', who: 'Bo', act: 'call', amt: 2 },
      { st: 'pre', who: 'Hero', act: 'call', amt: 1 }, { st: 'pre', who: 'Al', act: 'check', amt: 0 },
      { st: 'flop', who: 'Hero', act: 'check', amt: 0, hero: true }, { st: 'flop', who: 'Al', act: 'bet', amt: 4, pot: 6, facing: 0 },
      { st: 'flop', who: 'Bo', act: 'raise', amt: 14, pot: 10, facing: 4 }, { st: 'flop', who: 'Hero', act: 'fold', amt: 0, hero: true, pot: 24, facing: 14 },
      { st: 'flop', who: 'Al', act: 'call', amt: 10, pot: 24, facing: 10 }],
  };
  assert.strictEqual(t.tagVsRaise([hand]), 1);
  assert.deepStrictEqual(t.db.players.A.tally.vsRaise, [{ y: 'c', f: 0.714, n: 3, role: 'b', ck: 0, ag: 1, rr: 0, h: 0, at: 1 }]);
  // Per-player reads: none read as the table; folds raise the cold odds, calls lower them; re-raises raise the bettor's mult.
  const st = E.computeStats({}, 'typical');
  const cold = (y, m) => Array.from({ length: m }, () => ({ y, f: 0.8, n: 3, role: 'u', ck: 0, ag: 0, rr: 0 }));
  const bet = (y, m) => Array.from({ length: m }, () => ({ y, f: 0.6, n: 3, role: 'b', ck: 0, ag: 1, rr: 0 }));
  const R = (list) => E.vsRaiseReads(st, E.COLD_RAISE, E.RAISED_RR, list);
  assert.strictEqual(R([]).odds, E.COLD_RAISE.odds);
  assert.strictEqual(R([]).mult, E.RAISED_RR.mult);
  assert.ok(R(cold('f', 15)).odds > E.COLD_RAISE.odds * 1.2 && R(cold('f', 15)).nCold === 15, 'folds: x' + R(cold('f', 15)).odds);
  assert.ok(R(cold('c', 15)).odds < E.COLD_RAISE.odds / 1.2, 'calls: x' + R(cold('c', 15)).odds);
  assert.ok(R(bet('r', 10)).mult > E.RAISED_RR.mult * 1.5, 're-raises: x' + R(bet('r', 10)).mult);
  assert.ok(R(bet('c', 20)).mult < E.RAISED_RR.mult, 'calls: x' + R(bet('c', 20)).mult);
  assert.strictEqual(R(bet('r', 10)).odds, E.COLD_RAISE.odds, 'bettor answers leave the cold odds');
  // Through the engine: hero raises a bet with two players behind; on, everyone folds more and hero is re-raised less.
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6 };
  const spot = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah Kh'), board: C('Qh 8h 3c'), pot: 24, toCall: 8, stack: 300, bigBlind: 2,
    inPosition: true, mix: false, seed: 7, iterations: 6000, lookahead: false, turnSolver: false,
    opponents: [{ name: 'A', tally: T2, actions: { pre: 'call', flop: 'bet' }, committed: 12, stack: 290 },
      { name: 'B', tally: T2, actions: { pre: 'call', flop: '' }, committed: 4, stack: 290 },
      { name: 'D', tally: T2, actions: { pre: 'call', flop: '' }, committed: 4, stack: 290 }] }, extra));
  const off = spot({ coldRaise: false, raisedRR: false }), on = spot();
  const raise = (r) => r.ranked.filter((x) => x.kind === 'raise').sort((a, b) => a.amount - b.amount)[0];
  assert.ok(raise(on).foldPct > raise(off).foldPct * 1.5, `all fold ${raise(off).foldPct} -> ${raise(on).foldPct}`);
  assert.ok(raise(on).reraisedPct < raise(off).reraisedPct, `re-raised ${raise(off).reraisedPct} -> ${raise(on).reraisedPct}`);
  assert.strictEqual(JSON.stringify(spot({ coldRaise: false, raisedRR: false, reraiseAgg: 2 }).ranked.map((x) => x.ev)), JSON.stringify(off.ranked.map((x) => x.ev)), 'off is the old rule');
});

test('betRecent (v1.8.45): chances to bet after the flop kept per player, the same from stored hands; the offset', () => {
  // Live tracker and stored hands agree (tagBetRecent): the same chances, in order, with the read's P(bet).
  const live = new T({ players: {} });
  live.predictor = E.makePredictor(() => 'typical', () => live.poolTally());
  for (const m of real) { if (m.ev === 'hook:attached') { live.snap = m.snap; continue; } live.handle(m.ev, m.data, m.snap); }
  const ids = Object.keys(live.db.players).filter((id) => (live.db.players[id].tally.betRecent || []).length);
  assert.ok(ids.length >= 1, 'someone had a chance to bet');
  for (const a of live.db.players[ids[0]].tally.betRecent) assert.ok(a.p > 0 && a.p < 1 && (a.y === 0 || a.y === 1) && a.t > 0, JSON.stringify(a));
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const r of Object.values(t2.db.players)) r.tally.betRecent = [];
  t2.predictor = E.makePredictor(() => 'typical', () => t2.poolTally());
  assert.strictEqual(t2.tagBetRecent(live.db.history), live.db.players[ids[0]].tally.betRecent.length);
  assert.deepStrictEqual(t2.db.players[ids[0]].tally.betRecent.map((a) => a.y), live.db.players[ids[0]].tally.betRecent.map((a) => a.y));
  assert.strictEqual(new T({ players: {} }).tagBetRecent(live.db.history), 0, 'no predictor, nothing');
  // Out of decay, and merged over linked ids in time order.
  const tl = T.blankTally ? T.blankTally() : { betRecent: [] };
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { betRecent: [{ p: 0.3, y: 1, t: 1 }, { p: 0.3, y: 0, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { betRecent: [{ p: 0.4, y: 1, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').betRecent.map((x) => x.t), [1, 3, 5]);
  // The offset: none without a list, up after bets, down after checks, the newest weighing most.
  const L = (ys, p) => ys.split('').map((y, i) => ({ p: p || 0.4, y: +y, t: i }));
  const O = (list) => E.betRecentOdds(list, E.BET_RECENT);
  assert.strictEqual(O([]).odds, 1);
  assert.strictEqual(O(undefined).n, 0);
  assert.ok(O(L('1'.repeat(20))).odds > 2, 'bets: x' + O(L('1'.repeat(20))).odds);
  assert.ok(O(L('0'.repeat(20))).odds < 0.6, 'checks: x' + O(L('0'.repeat(20))).odds);
  assert.ok(O(L('1111111111' + '0000000000')).odds < 1 && O(L('0000000000' + '1111111111')).odds > 1, 'newest first');
  assert.ok(Math.abs(Math.log(O(L('0110100101', 0.5)).odds)) < 0.15, 'on target: x' + O(L('0110100101', 0.5)).odds);
  assert.strictEqual(O(L('1'.repeat(200))).n, E.BET_RECENT.max);
  // Through the engine (input.betRecent true; off by default since its simulator runs): an opponent who has been
  // betting reads as betting more (and so as weaker when they bet). Off, the offset is still reported (on: false) and
  // the advice is the old read's.
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6 };
  const facing = (list, extra) => E.analyzeSync(Object.assign({ hero: C('Qd Jc'), board: C('Qh 8h 3c 2s'), pot: 40, toCall: 20, stack: 280, bigBlind: 2,
    inPosition: true, mix: false, seed: 7, iterations: 8000, lookahead: false, turnSolver: false, betRecent: true,
    opponents: [{ name: 'A', tally: Object.assign({}, T2, { betRecent: list }), actions: { pre: 'call', flop: 'check', turn: 'bet' }, committed: 40, stack: 260 }] }, extra));
  const plain = facing([]), aggro = facing(L('1'.repeat(20))), passive = facing(L('0'.repeat(20)));
  assert.ok(aggro.opponents[0].stats.betFreq > plain.opponents[0].stats.betFreq + 0.1);
  assert.ok(aggro.equity.share > plain.equity.share && passive.equity.share < plain.equity.share,
    `equity ${passive.equity.share} / ${plain.equity.share} / ${aggro.equity.share}`);
  const offR = facing(L('1'.repeat(20)), { betRecent: undefined }), offF = facing(L('1'.repeat(20)), { betRecent: false });
  assert.strictEqual(JSON.stringify(offR.ranked.map((x) => x.ev)), JSON.stringify(plain.ranked.map((x) => x.ev)), 'off by default: the old read');
  assert.strictEqual(JSON.stringify(offF.ranked.map((x) => x.ev)), JSON.stringify(plain.ranked.map((x) => x.ev)), 'false: the old read');
  assert.strictEqual(offR.opponents[0].stats.betRecent.on, false, 'off still reports the offset');
  assert.ok(Math.abs(offR.opponents[0].stats.betRecent.odds - aggro.opponents[0].stats.betRecent.odds) < 1e-12);
  assert.strictEqual(offF.opponents[0].stats.betRecent, undefined);
  assert.strictEqual(plain.opponents[0].stats.betRecent, undefined);
  assert.deepStrictEqual(Object.keys(aggro.opponents[0].stats.betRecent), ['odds', 'n', 'on']);
  assert.strictEqual(aggro.opponents[0].stats.betRecent.on, true);
  assert.ok(facing(L('1'.repeat(20)), { betRecent: { sd: 0.5 } }).opponents[0].stats.betRecent.on, 'an object turns it on');
  // Preflop is untouched.
  const pf = (list) => E.analyzeSync({ hero: C('9c 8c'), board: [], pot: 3, toCall: 1, stack: 200, bigBlind: 2, inPosition: false, mix: false, seed: 7,
    iterations: 3000, betRecent: true, opponents: [{ name: 'A', tally: Object.assign({}, T2, { betRecent: list }), actions: { pre: 'raise' }, committed: 2, stack: 198 }] });
  assert.strictEqual(JSON.stringify(pf(L('1'.repeat(20))).ranked.map((x) => x.ev)), JSON.stringify(pf([]).ranked.map((x) => x.ev)));
});

test('pfRecent (v1.8.48): each hand\'s preflop kept per player, the same from stored hands; the offsets', () => {
  // Live tracker and stored hands agree (tagPfRecent): the same hands, in order, with what they did.
  const live = new T({ players: {} });
  live.predictor = E.makePredictor(() => 'typical', () => live.poolTally());
  for (const m of real) { if (m.ev === 'hook:attached') { live.snap = m.snap; continue; } live.handle(m.ev, m.data, m.snap); }
  const ids = Object.keys(live.db.players).filter((id) => (live.db.players[id].tally.pfRecent || []).length);
  assert.ok(ids.length >= 1, 'someone was dealt in');
  for (const a of live.db.players[ids[0]].tally.pfRecent) assert.ok(a.f >= 0 && a.r >= 0 && a.f + a.r <= 1 && [0, 1, 2].includes(a.y) && a.t > 0, JSON.stringify(a));
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const r of Object.values(t2.db.players)) r.tally.pfRecent = [];
  t2.predictor = E.makePredictor(() => 'typical', () => t2.poolTally());
  const nLive = ids.reduce((a, id) => a + live.db.players[id].tally.pfRecent.length, 0);
  assert.strictEqual(t2.tagPfRecent(live.db.history), nLive);
  for (const id of ids) assert.deepStrictEqual(t2.db.players[id].tally.pfRecent.map((a) => a.y), live.db.players[id].tally.pfRecent.map((a) => a.y), id);
  assert.strictEqual(new T({ players: {} }).tagPfRecent(live.db.history), 0, 'no predictor, nothing');
  // Out of decay, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.pfRecent, []);
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { pfRecent: [{ f: 0.5, r: 0.2, y: 2, t: 1 }, { f: 0.5, r: 0.2, y: 0, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { pfRecent: [{ f: 0.5, r: 0.2, y: 1, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').pfRecent.map((x) => x.t), [1, 3, 5]);
  // The offsets: none without a list, raise odds up after raises, fold odds down after playing, the newest weighing most.
  const L = (ys, f, r) => ys.split('').map((y, i) => ({ f: f || 0.5, r: r || 0.2, y: +y, t: i }));
  const O = (list) => E.pfRecentOdds(list, E.PF_RECENT);
  assert.deepStrictEqual(O([]), { raise: 1, fold: 1, n: 0 });
  assert.strictEqual(O(undefined).n, 0);
  assert.ok(O(L('2'.repeat(20))).raise > 2 && O(L('2'.repeat(20))).fold < 0.7, 'raises: ' + JSON.stringify(O(L('2'.repeat(20)))));
  assert.ok(O(L('0'.repeat(20))).fold > 1.4 && O(L('0'.repeat(20))).raise < 0.7, 'folds: ' + JSON.stringify(O(L('0'.repeat(20)))));
  assert.ok(O(L('2222222222' + '0000000000')).raise < O(L('0000000000' + '2222222222')).raise, 'newest first');
  assert.ok(Math.abs(Math.log(O(L('2')).raise)) < Math.abs(Math.log(O(L('2'.repeat(20))).raise)) / 3, 'one hand moves it little');
  assert.strictEqual(O(L('1'.repeat(200))).n, E.PF_RECENT.max);
  // Through the engine (input.pfRecent true; off by default): an opponent who has been raising lately reads as raising
  // more (a wider raising range, so hero's hand does better against their open). Off, the offsets are still reported.
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6, pfFold: 30, pfCall: 15, pfRaise: 5 };
  const facing = (list, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 9d'), board: [], pot: 9, toCall: 4, stack: 300, bigBlind: 2, inPosition: true,
    mix: false, seed: 7, iterations: 3000, pfRecent: true,
    opponents: [{ name: 'A', tally: Object.assign({}, T2, { pfRecent: list }), actions: { pre: 'raise' }, committed: 6, stack: 294 }] }, extra));
  const plain = facing([]), aggro = facing(L('2'.repeat(20), 0.6, 0.1)), nitty = facing(L('0'.repeat(20), 0.6, 0.1));
  assert.ok(aggro.opponents[0].stats.pfr > plain.opponents[0].stats.pfr * 1.5, `pfr ${plain.opponents[0].stats.pfr} -> ${aggro.opponents[0].stats.pfr}`);
  assert.ok(nitty.opponents[0].stats.vpip < plain.opponents[0].stats.vpip, 'folds lately: tighter');
  for (const r of [plain, aggro, nitty]) assert.ok(r.opponents[0].stats.pfr <= r.opponents[0].stats.vpip);
  assert.ok(aggro.equity.share > plain.equity.share && nitty.equity.share < plain.equity.share,
    `equity ${nitty.equity.share} / ${plain.equity.share} / ${aggro.equity.share}`);
  const offR = facing(L('2'.repeat(20), 0.6, 0.1), { pfRecent: undefined }), offF = facing(L('2'.repeat(20), 0.6, 0.1), { pfRecent: false });
  assert.strictEqual(JSON.stringify(offR.ranked.map((x) => x.ev)), JSON.stringify(plain.ranked.map((x) => x.ev)), 'off by default: the old read');
  assert.strictEqual(JSON.stringify(offF.ranked.map((x) => x.ev)), JSON.stringify(plain.ranked.map((x) => x.ev)), 'false: the old read');
  assert.strictEqual(offR.opponents[0].stats.pfRecent.on, false, 'off still reports the offsets');
  assert.ok(Math.abs(offR.opponents[0].stats.pfRecent.raise - aggro.opponents[0].stats.pfRecent.raise) < 1e-12);
  assert.strictEqual(offF.opponents[0].stats.pfRecent, undefined);
  assert.strictEqual(plain.opponents[0].stats.pfRecent, undefined);
  assert.deepStrictEqual(Object.keys(aggro.opponents[0].stats.pfRecent), ['raise', 'fold', 'n', 'sess', 'on']);
  assert.ok(facing(L('2'.repeat(20)), { pfRecent: { sd: 0.5 } }).opponents[0].stats.pfRecent.on, 'an object turns it on');
});

test('pfRecent by session (v1.8.77): hands before a 45-minute break count a tenth; the hand time decides', () => {
  const MIN = 60 * 1000, H = 60 * MIN;
  // A list of hands a minute apart, starting at t0; ys: 0 fold, 1 call, 2 raise.
  const L = (ys, t0, f, r) => ys.split('').map((y, i) => ({ f: f || 0.5, r: r || 0.2, y: +y, t: t0 + i * MIN }));
  const O = (list, now, cfg) => E.pfRecentOdds(list, Object.assign({}, E.PF_RECENT, cfg || {}), now);
  assert.strictEqual(E.PF_RECENT.max, 150);
  assert.strictEqual(E.PF_RECENT.carry, 0.1);
  // Yesterday he raised everything, today he has folded 10 hands in a row: today's hands rule the read.
  const old = L('2'.repeat(40), 1e12), today = L('0'.repeat(10), 1e12 + 24 * H);
  const both = old.concat(today), nowT = today[today.length - 1].t + MIN;
  const sess = O(both, nowT), flat = O(both, nowT, { carry: 1 });
  assert.strictEqual(sess.sess, 10, 'ten hands this session');
  assert.ok(sess.raise < 1 && flat.raise > sess.raise, `raise odds by session ${sess.raise}, without ${flat.raise}`);
  assert.ok(sess.fold > flat.fold, `fold odds by session ${sess.fold}, without ${flat.fold}`);
  // A new session that has not started for him yet (an hour since his newest hand): everything is an earlier session,
  // so the offsets shrink toward the plain read.
  const fresh = O(old, old[old.length - 1].t + H), same = O(old, old[old.length - 1].t + MIN);
  assert.strictEqual(fresh.sess, 0);
  assert.strictEqual(same.sess, 40);
  assert.ok(Math.log(fresh.raise) > 0 && Math.log(fresh.raise) < Math.log(same.raise) / 2, `fresh ${fresh.raise}, same session ${same.raise}`);
  // Without a hand time the newest hand counts as this session; a list without times is one session.
  assert.strictEqual(O(both).sess, 10);
  const untimed = both.map((a) => Object.assign({}, a, { t: 0 }));
  assert.strictEqual(O(untimed, nowT).sess, 50);
  // carry 1 ignores the times (the v1.8.48 rule's weights).
  assert.strictEqual(JSON.stringify(O(both, nowT, { carry: 1 })), JSON.stringify(O(untimed, nowT, { carry: 1 })));
  // Through the engine: input.handT is the hand's time. With his hands an hour old his recent raising counts a tenth.
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6, pfFold: 30, pfCall: 15, pfRaise: 5 };
  const facing = (handT) => E.analyzeSync({ hero: C('Ah 9d'), board: [], pot: 9, toCall: 4, stack: 300, bigBlind: 2, inPosition: true,
    mix: false, seed: 7, iterations: 3000, pfRecent: true, handT,
    opponents: [{ name: 'A', tally: Object.assign({}, T2, { pfRecent: L('2'.repeat(20), 1e12, 0.6, 0.1) }), actions: { pre: 'raise' }, committed: 6, stack: 294 }] });
  const lastT = 1e12 + 19 * MIN;
  const inSess = facing(lastT + MIN), later = facing(lastT + 2 * H);
  assert.strictEqual(inSess.opponents[0].stats.pfRecent.sess, 20);
  assert.strictEqual(later.opponents[0].stats.pfRecent.sess, 0);
  assert.ok(later.opponents[0].stats.pfr < inSess.opponents[0].stats.pfr, `pfr ${later.opponents[0].stats.pfr} after a break, ${inSess.opponents[0].stats.pfr} in the session`);
  // The tracker passes the hand's start time (h.t0), at every decision of the recorded hand.
  const tk = new T({ players: {} }); let clockT = 5e11; tk.clock = () => clockT;
  const got = [];
  tk.on((type, p) => { if (type === 'turn' && p.isHero) got.push(tk.solverInput('typical')); });
  for (const m of real) { clockT += 1000; if (m.ev === 'hook:attached') { tk.snap = m.snap; continue; } tk.handle(m.ev, m.data, m.snap); }
  const inputs = got.filter((b) => b && b.input);
  assert.ok(inputs.length >= 1, 'hero decided');
  for (const b of inputs) assert.ok(b.input.handT > 5e11 && b.input.handT <= clockT, 'handT ' + b.input.handT);
});

test('short raises (v1.8.48): an all-in a few chips over the call is worth the call plus those chips', () => {
  // 26 Nov #145: Mark bet 223 into 24 with 2 behind; hero's all-in (2 over the call) read +48.4 against the call's +31.4,
  // because a bettor facing any raise kept at most value share + 0.1 of the range. Now the 2 chips are always called.
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6 };
  const spot = (hero, left, extra) => E.analyzeSync(Object.assign({ hero: C(hero), board: C('As Ks 7s'), pot: 247, toCall: 223, stack: 225, heroCommitted: 12,
    bigBlind: 2, inPosition: true, mix: false, seed: 7, iterations: 8000, lookahead: false, turnSolver: false,
    opponents: [{ name: 'A', tally: T2, actions: { pre: 'call', flop: 'bet' }, committed: 235, bet: 223, stack: left }] }, extra));
  const ev = (r, k) => r.ranked.find((x) => x.kind === k).ev;
  for (const h of ['Ad 2s', 'Qs Jd', '7h 7d']) {
    const on = spot(h, 2), off = spot(h, 2, { shortRaise: false });
    const fair = ev(on, 'call') + 2 * (2 * on.equity.share - 1);
    assert.ok(Math.abs(ev(on, 'allin') - fair) < 0.5, `${h}: all-in ${ev(on, 'allin')} vs call + 2 chips ${fair}`);
    assert.ok(ev(off, 'allin') - fair > 3, `${h}: the old rule overvalued it (${ev(off, 'allin')} vs ${fair})`);
    assert.strictEqual(ev(off, 'call'), ev(on, 'call'));
  }
  // Under half the equity the 2 chips lose: the old rule shoved Ad2s there, now it calls.
  assert.strictEqual(spot('Ad 2s', 2, { shortRaise: false }).best.kind, 'allin');
  assert.strictEqual(spot('Ad 2s', 2).best.kind, 'call');
  // A real raise (the opponent has chips behind) is untouched, after the flop and preflop.
  const deep = spot('Qs Jd', 200, { stack: 400 }), deepOff = spot('Qs Jd', 200, { stack: 400, shortRaise: false });
  assert.strictEqual(JSON.stringify(deep.ranked.map((x) => x.ev)), JSON.stringify(deepOff.ranked.map((x) => x.ev)), 'deep flop');
  const pf = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah Qd'), board: [], pot: 9, toCall: 4, stack: 300, bigBlind: 2, inPosition: true,
    mix: false, seed: 7, iterations: 3000, opponents: [{ name: 'A', tally: T2, actions: { pre: 'raise' }, committed: 6, stack: 294 }] }, extra));
  assert.strictEqual(JSON.stringify(pf().ranked.map((x) => x.ev)), JSON.stringify(pf({ shortRaise: false }).ranked.map((x) => x.ev)), 'deep preflop');
  assert.ok(E.SHORT_RAISE.frac === 0.25 && E.SHORT_RAISE.call === 0.02);
});

test('hand log: the per-player read fields survive both panels\' slim (v1.8.45)', () => {
  const fs = require('fs'), vm = require('vm');
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8');
  const i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6, pred: { n: 40, read: 30, pop: 33 },
    vsRaise: [{ y: 'f', f: 0.8, n: 3, role: 'u', ck: 0, ag: 0, rr: 0 }], betRecent: [{ p: 0.4, y: 1, t: 1 }, { p: 0.4, y: 1, t: 2 }],
    pfRecent: [{ f: 0.5, r: 0.2, y: 2, t: 1 }, { f: 0.5, r: 0.2, y: 2, t: 2 }],
    // A shown raise at a showdown with its log-likelihood at each RAISE_MIX share (fit.ml), for the `rm` read.
    shows: [{ cards: ['9c', '7c'], board: ['Kd', '8h', '2s', '3d', 'Ac'], actions: { pre: 'raise' }, sd: true, fit: { ml: [-1.2, -0.6, -0.3, -0.1, 0, 0.1] } }] };
  const r = E.analyzeSync({ hero: C('Qd Jc'), board: C('Qh 8h 3c 2s'), pot: 120, toCall: 30, stack: 200, bigBlind: 2, inPosition: true, mix: false,
    seed: 7, iterations: 4000, lookahead: false, turnSolver: false,
    opponents: [{ name: 'A', tally: T2, actions: { pre: 'call', flop: 'bet', turn: 'bet' }, committed: 60, stack: 200 }] });
  const reads = (res) => {
    const t = new T({ players: {} });
    t.hand = { board: C('Qh 8h 3c 2s'), finished: false };
    t.noteAdvice('Call', 1, res, (sc) => sc.kind);
    return t.hand.advice[0].reads;
  };
  const full = reads(r);
  for (const k of ['chTilt', 'vr', 'br', 'pr', 'rm', 'act', 'noise', 'certainty', 'trust', 'callBig']) assert.ok(full[0][k] !== undefined, k + ' in the full result');
  assert.deepStrictEqual(Object.keys(full[0].rm), ['m', 'rr', 'n', 'nrr', 'on']);
  assert.ok(full[0].rm.n === 1 && full[0].rm.on === true, JSON.stringify(full[0].rm));
  assert.deepStrictEqual(reads(extSlim(r)), full, 'extension');
  assert.deepStrictEqual(reads(usSlim(r)), full, 'userscript');
});

test('hand log: side pots and the Monte Carlo river floor are logged, through both panels\' slim (v1.8.66)', () => {
  const fs = require('fs'), vm = require('vm');
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8');
  const i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  const r = E.analyzeSync({ hero: C('Kd Kc'), board: C('9s 6s Ah 4s Js'), pot: 102, toCall: 0, stack: 300, bigBlind: 2, inPosition: true,
    mix: false, seed: 5, iterations: 3000, heroCommitted: 46, heroActions: { pre: 'raise', flop: 'bet', turn: 'bet', river: '' },
    opponents: [{ name: 'Short', tally: {}, actions: { pre: 'call', flop: '', turn: '', river: '' }, stack: 0, committed: 10 },
      { name: 'Deep', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' }, stack: 310, committed: 46 }] });
  const logged = (res) => {
    const t = new T({ players: {} });
    t.hand = { board: C('9s 6s Ah 4s Js'), finished: false };
    t.noteAdvice('Check', 1, res, (sc) => sc.kind);
    const a = t.hand.advice[0];
    return { sidePot: a.sidePot, mcFloor: a.mcFloor };
  };
  assert.deepStrictEqual(logged(r), { sidePot: { allin: 1, able: 1 }, mcFloor: true });
  assert.deepStrictEqual(logged(extSlim(r)), logged(r), 'extension');
  assert.deepStrictEqual(logged(usSlim(r)), logged(r), 'userscript');
});

test("multiway: hero's story moves every player's folds, as heads-up", () => {
  // The credibility shift (hero's line looks strong) used to reach only o.stats; multiway bets are
  // answered with the heads-up read until someone stays (#39), so all-fold rates ignored it.
  const spot = (n, heroActions, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 5h'), board: C('Kc 7d 2s'), pot: 6 * (n + 1), toCall: 0, stack: 300,
    bigBlind: 2, inPosition: false, heroActions, heroPfAggressor: true, heroCommitted: 6, mix: false, seed: 7, iterations: 4000, lookahead: false,
    opponents: Array.from({ length: n }, (_, i) => ({ name: 'P' + i, tally: {}, actions: { pre: 'call', flop: '' }, committed: 6, stack: 300 })) }, extra));
  const bet = (r) => r.ranked.filter((s) => s.kind === 'bet').sort((a, b) => b.amount - a.amount)[0];
  for (const n of [1, 2]) {
    const plain = spot(n), story = spot(n, { pre: 'raise', flop: '' }, { storyCentre: false });
    assert.ok(story.credibility > 0.1, 'credibility ' + story.credibility);
    assert.strictEqual(bet(plain).amount, bet(story).amount);
    const d = bet(story).foldPct - bet(plain).foldPct;
    assert.ok(d > 0.04, `${n} opponent(s): all fold ${bet(plain).foldPct} without the story, ${bet(story).foldPct} with it`);
  }
  // Heads-up the shift is recentred by STORY_CENTRE (0.05); multiway keeps it.
  const hu = spot(1, { pre: 'raise', flop: '' }, { storyCentre: false }), huC = spot(1, { pre: 'raise', flop: '' });
  const dc = bet(hu).foldPct - bet(huC).foldPct;
  assert.ok(dc > 0.03 && dc < 0.07, `heads-up all fold ${bet(hu).foldPct} as built, ${bet(huC).foldPct} recentred`);
  assert.ok(bet(spot(1, { pre: 'raise', flop: '' }, { storyCentre: 0 })).foldPct === bet(hu).foldPct);
  const mw = spot(2, { pre: 'raise', flop: '' }, { storyCentre: false }), mwC = spot(2, { pre: 'raise', flop: '' });
  assert.strictEqual(bet(mw).foldPct, bet(mwC).foldPct);
  assert.strictEqual(mw.best.kind + mw.best.amount, mwC.best.kind + mwC.best.amount);
});

test('turn solver: multiway turns are solved against the field on the computer', () => {
  const two = (h, extra) => E.analyzeSync(Object.assign({
    hero: C(h), board: C('Ts 9s 4d 2c'), pot: 30, toCall: 15, stack: 150, bigBlind: 1, inPosition: true, mix: false, seed: 5,
    iterations: 2000, turnSolver: true, turnIterations: 30, heroActions: { pre: 'call', flop: 'call' },
    opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet' }, pfAggressor: true },
      { name: 'B', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'pending' } }],
  }, extra));
  const weak = two('Ah Td'), set = two('4c 4h');
  assert.strictEqual(weak.solver.kind, 'turn');
  assert.strictEqual(weak.solver.field, 2);
  assert.strictEqual(weak.best.kind, 'fold');
  assert.notStrictEqual(set.best.kind, 'fold');
  assert.strictEqual(two('Ah Td', { turnSolver: false }).solver, null);
});

test('flop solver: computer mode only; heads-up and against the field', () => {
  const flop = (h, extra) => E.analyzeSync(Object.assign({
    hero: C(h), board: C('Kh 8h 4c'), pot: 20, toCall: 8, stack: 100, bigBlind: 1, inPosition: true, mix: false, seed: 5,
    iterations: 2000, flopIterations: 8, heroActions: { pre: 'call' },
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true }],
  }, extra));
  assert.strictEqual(flop('Ah 5h').solver, null);
  assert.strictEqual(E.solvableSpot({ board: C('Kh 8h 4c'), opponents: [{}] }), null);
  assert.strictEqual(E.solvableSpot({ board: C('Kh 8h 4c'), opponents: [{}], flopSolver: true }), 'flop');
  const draw = flop('Ah 5h', { flopSolver: true }), air = flop('Qc 2d', { flopSolver: true });
  assert.strictEqual(draw.solver.kind, 'flop');
  assert.notStrictEqual(draw.best.kind, 'fold');
  assert.strictEqual(air.best.kind, 'fold');
  for (const r of [draw, air]) assert.ok(r.ranked.every((x) => isFinite(x.ev)));
  const field = flop('Ah 5h', { flopSolver: true, pot: 34, opponents: [
    { name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true },
    { name: 'B', tally: {}, actions: { pre: 'call', flop: 'call' } }] });
  assert.strictEqual(field.solver.kind, 'flop');
  assert.strictEqual(field.solver.field, 2);
  assert.ok(field.ranked.every((x) => isFinite(x.ev)));
  // River betting at the end of the turn lines (flopRiverBet): a made flush draw gets paid. The gain
  // is small next to the solver's noise at a few iterations, so this compares 30-iteration solves.
  const rb = flop('Ah 5h', { flopSolver: true, flopRiverBet: 0.5, flopIterations: 30 });
  const draw30 = flop('Ah 5h', { flopSolver: true, flopIterations: 30 });
  const ev = (r, k) => r.ranked.find((x) => x.kind === k).ev;
  assert.ok(rb.ranked.every((x) => isFinite(x.ev)));
  assert.ok(ev(rb, 'call') > ev(draw30, 'call'));
});

test('river: hands that play a straight-or-better board call, so bluffing into them is no edge', () => {
  // Marwin's log, hand 93: three passive players, board 8-Q straight, hero 2d7h plays the board.
  const opps = ['A', 'B', 'C'].map((name) => ({ name, tally: {}, actions: { pre: 'call', flop: 'check', turn: 'check', river: '' } }));
  const spot = (extra) => E.analyzeSync(Object.assign({ hero: C('2d 7h'), board: C('Jd Qc Tc 9h 8c'), pot: 8, toCall: 0, stack: 300,
    bigBlind: 2, inPosition: false, mix: false, seed: 1, iterations: 6000, opponents: opps,
    heroActions: { pre: 'call', flop: 'check', turn: 'check' } }, extra));
  assert.strictEqual(spot({ riverSolver: false }).best.kind, 'check');
  assert.strictEqual(spot({ riverSolver: false, opponents: [opps[0]] }).best.kind, 'check');
  for (const r of [spot({}), spot({ opponents: [opps[0]] })]) {
    const ev = (k) => Math.max(...r.ranked.filter((a) => a.kind === k).map((a) => a.ev));
    assert.ok(ev('bet') - ev('check') < 0.25, `bet ${ev('bet')} vs check ${ev('check')}`);
  }
});

test('multiway solves run when every shorter stack still has a few pots behind', () => {
  const opps = (short) => [130, 335, short].map((stack, i) => ({ name: 'P' + i, tally: {}, stack, committed: 2,
    actions: { pre: 'call', flop: 'check', turn: 'check', river: '' } }));
  const spot = (short) => ({ hero: C('Ah Kd'), board: C('Jd 7c 4c 9h 2s'), pot: 8, toCall: 0, stack: 300, heroCommitted: 2,
    bigBlind: 2, inPosition: false, mix: false, seed: 1, iterations: 3000, opponents: opps(short),
    heroActions: { pre: 'call', flop: 'check', turn: 'check' } });
  const deep = E.analyzeSync(spot(218));
  assert.strictEqual(deep.solver && deep.solver.kind, 'river');
  assert.strictEqual(E.solvableSpot(spot(218)), 'river');
  // One player with less than a pot behind: side pots matter, the Monte Carlo decides.
  assert.strictEqual(E.analyzeSync(spot(5)).solver, null);
  assert.strictEqual(E.solvableSpot(spot(5)), null);
});

test('multiway lookahead: no stabs or raises with weak hands that only win when opponents pay off too much', () => {
  // Three real 3-4 way flops (names removed) where v1.6.0 bet or raised: J-high stab into three
  // players on 7-7-3, raising middle pair weak kicker into a bet and a check-raise, raising K-high
  // into a bet and a call. Players who had called once kept calling at whole-range rates later.
  const spots = require('./fixtures/real-multiway-flops.json');
  const run = (x) => E.analyzeSync(Object.assign({}, x, { mix: false, seed: 1, iterations: 6000 }));
  const ev = (r, kind) => Math.max(...r.ranked.filter((s) => s.kind === kind).map((s) => s.ev));
  // The J-high stab: v1.6.0 had the bets above check from later streets (bet 8 was 1.72 over check
  // with 3% everyone-folds, 0.72 chips of fold equity). A stab may win on folds the logs support (the
  // fitted fold curve, per-player size reads shrunk toward it), but J-high gains little when called,
  // so no bet may beat checking by more than its immediate fold equity (plus 1.5 SE of noise).
  const stab = run(spots.stabJackHigh);
  const chk = stab.ranked.find((s) => s.kind === 'check');
  for (const b of stab.ranked.filter((s) => s.kind === 'bet' || s.kind === 'allin')) {
    const fe = b.foldPct * spots.stabJackHigh.pot;
    assert.ok(b.ev - chk.ev <= fe + 1.5 * (b.se || 0), `J-high 4-way: bet ${b.amount} EV ${b.ev} vs check ${chk.ev}, fold equity ${fe} (SE ${b.se})`);
  }
  // Since v1.8.44 players facing the bet and hero's raise fold more (COLD_RAISE, as in the logs) and the bettor
  // re-raises less (RAISED_RR), so K-high's raise comes out about even (+0.8 chips, call +3.8); it must stay well
  // below the best option, and below 0 with both reads off. Its gap to the best option moves with the seed (48,000
  // iterations, seeds 1-3: 2.3 / 0.8 / 1.2 chips on v1.8.52; 1.5 / 1.0 / 1.1 with v1.8.54's steadier tilt fit, which puts
  // P1's learned tilts back at the population's), so the bar is 1 chip. One run at 6,000 iterations was too noisy for it
  // (v1.8.63, seeds 1-12: gaps 0 to 2.7, raise best at seeds 11 and 12; mean 1.47), so since v1.8.65 the EVs are averaged
  // over seeds 1-3 at 18,000 iterations (v1.8.64 1.14, v1.8.65 1.22; 48,000 over nine seeds 1.38 / 1.33).
  const avg = (x) => {
    const rs = [1, 2, 3].map((seed) => E.analyzeSync(Object.assign({}, x, { mix: false, seed, iterations: 18000 })));
    const m = {};
    for (const r of rs) for (const s of r.ranked) { const key = s.kind + ' ' + (s.amount || 0); m[key] = (m[key] || 0) + s.ev / rs.length; }
    return Object.entries(m).map(([key, e]) => ({ kind: key.split(' ')[0], amount: +key.split(' ')[1], ev: e })).sort((a, b) => b.ev - a.ev);
  };
  for (const k of ['raiseMiddlePair', 'raiseKingHigh']) {
    const r = avg(spots[k]), old = run(Object.assign({}, spots[k], { coldRaise: false, raisedRR: false }));
    const rEv = Math.max(...r.filter((s) => s.kind === 'raise').map((s) => s.ev));
    assert.notStrictEqual(r[0].kind, 'raise', k + ': best was raise ' + r[0].amount);
    assert.ok(rEv < r[0].ev - 1, k + ': raise EV ' + rEv + ' vs best ' + r[0].ev);
    assert.ok(ev(old, 'raise') < 0, k + ': raise EV with the reads off ' + ev(old, 'raise'));
  }
  // A strong hand still wins a lot, and betting it is about as good as anything (the lookahead alone: with
  // heroPotTilt the bet is about 93% of checking here). With the multiway first answers' extra folds (mwBetFold,
  // v1.8.28: in the logs everyone folded to hero's multiway bets of 40%+ of the pot 47% of the time, read 28%)
  // the pot-and-a-half bet is everyone-folded 56% of the time instead of 35%, so checking to let them bet comes out
  // ahead (the bet about 77% of checking); top set still wins about as much. Off by default since v1.8.42.
  const qqSpot = (extra) => run(Object.assign({ hero: C('Qs Qc'), board: C('Qh 8d 3c'), pot: 24, toCall: 0, stack: 250, bigBlind: 2, inPosition: false, heroPotTilt: false,
    heroActions: { pre: 'call', flop: '' }, heroCommitted: 8,
    opponents: [0, 1].map((i) => ({ name: 'P' + i, tally: {}, actions: { pre: i ? 'call' : 'raise', flop: '' }, committed: 8, stack: 250 })) }, extra));
  // MW_BET_SLOPE (v1.8.52, the default) reads the pot-and-a-half bet everyone-folded 49% of the time instead of 35%
  // (two players; the logs' first answers to hero's 85%+ bets into two fold 0.63), the bet about 86% of checking.
  // These bars are on the v1.8.69 read of the preflop raiser (raiseMix off).
  const old = { raiseMix: false };
  const qq = qqSpot(Object.assign({ mwBetSlope: false }, old)), qqOn = qqSpot(Object.assign({ mwBetFold: true }, old)), qqS = qqSpot(old);
  assert.ok(qq.ranked[0].ev > 50, 'top set EV ' + qq.ranked[0].ev);
  assert.ok(ev(qq, 'bet') >= 0.95 * qq.ranked[0].ev, 'top set bet EV ' + ev(qq, 'bet') + ' vs best ' + qq.ranked[0].ev);
  assert.ok(qqOn.ranked[0].ev > 0.95 * qq.ranked[0].ev, 'mwBetFold: top set EV ' + qqOn.ranked[0].ev + ' vs ' + qq.ranked[0].ev);
  assert.ok(ev(qqOn, 'bet') >= 0.7 * qqOn.ranked[0].ev, 'mwBetFold: top set bet EV ' + ev(qqOn, 'bet') + ' vs best ' + qqOn.ranked[0].ev);
  assert.ok(qqS.ranked[0].ev > 0.95 * qq.ranked[0].ev, 'mwBetSlope: top set EV ' + qqS.ranked[0].ev + ' vs ' + qq.ranked[0].ev);
  assert.ok(ev(qqS, 'bet') >= 0.8 * qqS.ranked[0].ev, 'mwBetSlope: top set bet EV ' + ev(qqS, 'bet') + ' vs best ' + qqS.ranked[0].ev);
  // RAISE_MIX (v1.8.74, the default): a share of the raiser's hands is everything they play, so the hands that call a
  // pot-and-a-half bet pay less on later streets (the bet 89 chips against 96) and checking to them is worth a little
  // more (114 against 111): the bet about 78% of checking. Top set wins as much as before.
  const qqM = qqSpot({});
  assert.ok(qqM.ranked[0].ev > 0.95 * qq.ranked[0].ev, 'raiseMix: top set EV ' + qqM.ranked[0].ev + ' vs ' + qq.ranked[0].ev);
  assert.ok(ev(qqM, 'bet') >= 0.7 * qqM.ranked[0].ev, 'raiseMix: top set bet EV ' + ev(qqM, 'bet') + ' vs best ' + qqM.ranked[0].ev);
});

test('multiway stabs from the logs: a stab alone loses, and the lookahead adds only a small edge', () => {
  // Four real spots (names removed; 2026-10-31 log hands 35, 101, 112, 125): air checked to hero in
  // a pot with two or three friends. Everyone folded to such bets only 14-35% of the time in the logs.
  // The advice bets small in all four. On its own the bet loses about 1.8 chips: its edge over
  // checking is a river bluff after a call, which the logs support (players who called a flop or turn
  // bet in a multiway pot folded to a river bet 70-80% of the time, 25 spots) and which the river
  // advice makes. Before #35 the lookahead checked all four. If a reads change makes these stabs win
  // on the spot, or the lookahead's edge grows past a small one, this fails. The limit was 1.2 chips;
  // overcall folds (v1.7.7: players still to act fold more once someone has called, logs 54% vs 47%)
  // put the flop king-high stab at 1.34 through more heads-up river bluffs, so it is 1.5 now.
  // The multiway first answers' extra folds (mwBetFold, v1.8.28) are fitted on all of hero's multiway bets in the logs
  // to 5 Nov: at 40%+ of the pot everyone folded 47% of the time (n 34), the read without it said 28%, with it 46%.
  // With it the stabs alone are about even (flop king-high -0.01, the turns -0.2 and +0.16, flop seven-high -1.0) and
  // the king-high half-pot stab comes out 0.6 over checking with the lookahead; without it the old limits still hold.
  // MW_BET_SLOPE (v1.8.52, the default): bets of half the pot or less read as before, and the two-player spot's stabs
  // still lose on their own. Into three players a pot-and-a-half bet is everyone-folded 54-63% of the time, so those
  // come out about even with checking (with slope3 1.24, fitted with a weaker prior, 72-76% and 2-3 chips over checking).
  // In the logs everyone folded to hero's bets of a pot or more into three or more friends 7 of 8 times, and their first
  // answers to 85%+ bets 19 of 20. The read may not go past what the logs show, and the lookahead may not add much on
  // top of the spot.
  const spots = require('./fixtures/real-multiway-stabs.json');
  for (const [name, x] of Object.entries(spots)) {
    const run = (extra) => E.analyzeSync(Object.assign({}, x, { mix: false, seed: 1, iterations: 6000 }, extra));
    const gap = (r, most) => Math.max(...r.ranked.filter((s) => (s.kind === 'bet' && (!most || s.amount <= most)) || (!most && s.kind === 'allin')).map((s) => s.ev)) - r.ranked.find((s) => s.kind === 'check').ev;
    for (const mwBetFold of [false, true]) {
      const now = run({ lookahead: false, mwBetFold, mwBetSlope: false }), later = run({ mwBetFold, mwBetSlope: false });
      const tag = mwBetFold ? ' (mwBetFold)' : '';
      assert.ok(gap(now) < (mwBetFold ? 0.5 : -1), `${name}${tag}: without the lookahead the best stab is ${gap(now).toFixed(2)} chips over checking`);
      assert.ok(gap(later) < 1.5, `${name}${tag}: with the lookahead the best stab is ${gap(later).toFixed(2)} chips over checking`);
      for (const s of later.ranked.filter((b) => b.kind === 'bet' && b.amount <= 0.5 * x.pot)) {
        assert.ok(s.foldPct < 0.35, `${name}${tag}: everyone folds ${s.foldPct} to ${s.amount} into ${x.pot}`);
      }
    }
    const now = run({ lookahead: false }), later = run({}), tag = ' (mwBetSlope)';
    assert.ok(gap(now, 0.5 * x.pot) < -1, `${name}${tag}: without the lookahead the best stab up to half the pot is ${gap(now, 0.5 * x.pot).toFixed(2)} chips over checking`);
    if (x.opponents.length < 3) assert.ok(gap(now) < -1, `${name}${tag}: two players, the best stab alone is ${gap(now).toFixed(2)} chips over checking`);
    assert.ok(gap(later) < Math.max(0, gap(now)) + 1, `${name}${tag}: the lookahead adds ${(gap(later) - gap(now)).toFixed(2)} chips to the best stab`);
    for (const s of later.ranked.filter((b) => b.kind === 'bet')) {
      assert.ok(s.foldPct < (s.amount <= 0.5 * x.pot ? 0.35 : 0.85), `${name}${tag}: everyone folds ${s.foldPct} to ${s.amount} into ${x.pot}`);
    }
  }
});

test('tracker passes chips committed and behind for side pots', () => {
  const x = replay(three).turns[1];
  assert.strictEqual(x.input.heroCommitted, 30);
  assert.deepStrictEqual(x.input.opponents.map((o) => [o.committed, o.stack]), [[30, 970], [30, 970]]);
});

// ---------------------------------------------------------------------------
// WebAssembly kernels: the same numbers as the JS loops
// ---------------------------------------------------------------------------
test('sorts: the radix and packed sorts give the stable comparator order', () => {
  let seed = 12345;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) >>> 0) / 4294967296);
  const pools = [[0, -0, 0.5, 0.25, 1, -1, Infinity, -Infinity, 1e-300, -1e-300, 3.5, 0.1 + 0.2, 0.3], [0, 1, 2]];
  for (let trial = 0; trial < 300; trial++) {
    const n = 1 + Math.floor(rnd() * 1326);
    const score = new Float64Array(1326), pool = pools[trial % 2];
    for (let k = 0; k < 1326; k++) score[k] = trial % 3 === 2 ? rnd() * 2 - 1 : pool[Math.floor(rnd() * pool.length)];
    const list = [];
    for (let k = 0; k < 1326 && list.length < n; k++) if (rnd() < 0.8) list.push(k);
    const want = list.slice().sort((a, b) => score[a] - score[b]);
    assert.deepStrictEqual(Array.from(E._pf.sortByValue(list, score)), want);
    const ints = Int32Array.from(score, (x) => (isFinite(x) ? Math.floor(Math.abs(x) * 1e6) : 7) % (1 << 24));
    assert.deepStrictEqual(Array.from(E._pf.sortByScore(list, ints)), list.slice().sort((a, b) => ints[a] - ints[b]));
  }
  const nan = new Float64Array([0.5, NaN, 0.1]);
  assert.deepStrictEqual(Array.from(E._pf.sortByValue([0, 1, 2], nan)), [0, 1, 2].sort((a, b) => nan[a] - nan[b]));
});

test('kernels: river, preflop, turn and flop solves give bit-identical results with and without WebAssembly', () => {
  if (!E.kernelsActive()) { console.log('     (no WebAssembly SIMD here, JS loops only)'); return; }
  const spots = [
    riverSpot('As Kc', { riverIterations: 60 }),
    riverSpot('7c 6d', { toCall: 0, inPosition: true, riverIterations: 60,
      opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'check' } }, { name: 'W', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: 'check' } }] }),
    { hero: C('Ah Qd'), board: [], pot: 15, toCall: 5, stack: 1000, bigBlind: 10, inPosition: true, mix: false, seed: 3, iterations: 2000, preflopIterations: 60,
      opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }] },
    { hero: C('Kh Td'), board: [], pot: 15, toCall: 10, stack: 400, bigBlind: 10, inPosition: false, mix: false, seed: 4, iterations: 2000, preflopIterations: 60,
      opponents: ['A', 'B', 'C'].map((n) => ({ name: n, tally: {}, actions: { pre: 'pending' } })) },
    // Multiway preflop leaves (a raise and a caller in front).
    { hero: C('9s 8s'), board: [], pot: 75, toCall: 20, stack: 1000, bigBlind: 10, inPosition: false, mix: false, seed: 5, iterations: 2000, preflopIterations: 60,
      opponents: [{ name: 'R', tally: {}, actions: { pre: 'raise' }, pfAggressor: true }, { name: 'C', tally: {}, actions: { pre: 'call' } }] },
    // Turn solver: facing a bet, first to act (odd and even hand counts), and multiway.
    turnSpot('Qs Js', { turnSolver: true, turnIterations: 6, heroActions: { pre: 'raise', flop: 'call' } }),
    turnSpot('Ah Kd', { turnSolver: true, turnIterations: 6, toCall: 0, inPosition: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: '' } }], heroActions: { pre: 'raise', flop: 'bet' } }),
    // Boards where a straight can be (or is) on the board: ties for every hand that plays it.
    turnSpot('As Qd', { turnSolver: true, turnIterations: 6, board: C('Ts 9d 8c 7h') }),
    riverSpot('As Qd', { riverIterations: 60, board: C('Ts 9d 8c 7h 6s') }),
    turnSpot('4c 4h', { turnSolver: true, turnIterations: 6, pot: 30, toCall: 15, stack: 150,
      opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet' }, pfAggressor: true }, { name: 'B', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'pending' } }] }),
    // The read's lines in the turn solver (TURN_LINES): facing a bet, first to act out of position, checked to in position.
    turnSpot('Qs Js', { turnSolver: true, turnIterations: 6, turnLines: true }),
    turnSpot('Ah Kd', { turnSolver: true, turnIterations: 6, turnLines: true, toCall: 0, inPosition: false, pot: 70, stack: 200,
      opponents: [{ name: 'V', tally: {}, committed: 30, actions: { pre: 'call', flop: 'call', turn: '' } }], heroActions: { pre: 'raise', flop: 'bet' } }),
    turnSpot('9h 9d', { turnSolver: true, turnIterations: 6, turnLines: true, toCall: 0, pot: 60, stack: 200,
      opponents: [{ name: 'V', tally: {}, committed: 25, actions: { pre: 'raise', flop: 'bet', turn: 'check' }, pfAggressor: true }] }),
    // Flop solver: facing a bet, first to act, river bets (flopRiverBet), all-ins on the flop
    // (short stack), and against the field with and without river bets.
    ...[
      { hero: C('Ah 5h'), extra: {} },
      { hero: C('Ah 5h'), extra: { flopRiverBet: 0.5 } },
      { hero: C('Qs Jd'), extra: { toCall: 0, inPosition: false, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: '' } }], heroActions: { pre: 'raise' } } },
      { hero: C('9h 9d'), extra: { stack: 25, flopRiverBet: 0.5 } },
      { hero: C('Ah 5h'), extra: { pot: 34, opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true }, { name: 'B', tally: {}, actions: { pre: 'call', flop: 'call' } }] } },
      { hero: C('7c 7d'), extra: { pot: 30, toCall: 0, inPosition: false, flopRiverBet: 0.5,
        opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: '' }, pfAggressor: true }, { name: 'B', tally: {}, actions: { pre: 'call', flop: '' } }] } },
    ].map(({ hero, extra }) => Object.assign({ hero, board: C('Kh 8h 4c'), pot: 20, toCall: 8, stack: 100, bigBlind: 1, inPosition: true, mix: false, seed: 5,
      iterations: 2000, flopSolver: true, flopIterations: 4, heroActions: { pre: 'call' },
      opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true }] }, extra)),
  ];
  const json = (x) => JSON.stringify(x, (k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v));
  for (const sp of spots) {
    const withK = E.analyzeSync(sp);
    E.useKernels(false);
    let noK;
    try { noK = E.analyzeSync(sp); } finally { E.useKernels(true); }
    assert.ok(withK.solver, 'a solver ran');
    assert.strictEqual(json(withK), json(noK));
  }
});

test('preflop sizes: a 2.6x raise with one opponent left, up to a 30bb raise-to (v1.8.6)', () => {
  const raises = (r) => r.scenarios.filter((s) => s.kind === 'raise' || s.kind === 'allin').map((s) => s.amount).sort((a, b) => a - b);
  // Heads-up (small blind against the big blind, blinds 5/10): 2.5bb, 3.5bb, 5bb and the new 7.5bb.
  const hu = { hero: C('Ac Kc'), board: [], pot: 15, toCall: 5, stack: 1500, bigBlind: 10, heroBet: 5, inPosition: false, mix: false, seed: 3, iterations: 2000, preflopIterations: 60,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }] };
  const r = E.analyzeSync(hu);
  assert.deepStrictEqual(raises(r), [15, 25, 35, 55]);
  assert.ok(r.solver && r.solver.kind === 'preflop', 'the preflop solver ran with the extra size');
  assert.deepStrictEqual(raises(E.analyzeSync(Object.assign({}, hu, { pfBigRaise: false }))), [15, 25, 35]);
  if (E.kernelsActive()) {
    E.useKernels(false);
    let noK;
    try { noK = E.analyzeSync(hu); } finally { E.useKernels(true); }
    assert.strictEqual(JSON.stringify(noK.ranked), JSON.stringify(r.ranked));
  }
  // Facing a 4-bet heads-up the 2.6x size would go past 30bb, so only the usual sizes.
  const deep = Object.assign({}, hu, { pot: 360, toCall: 150, heroBet: 100, opponents: [{ name: 'V', tally: {}, actions: { pre: '4bet' }, pfAggressor: true }] });
  assert.strictEqual(raises(E.analyzeSync(deep)).length, raises(E.analyzeSync(Object.assign({}, deep, { pfBigRaise: false }))).length);
  // Multiway (two limpers and a player behind): the usual three sizes; pfRaiseHUOnly: false adds the 2.6x one.
  const spot = { hero: C('Ac Kc'), board: [], pot: 55, toCall: 10, stack: 1500, bigBlind: 10, inPosition: true, mix: false, seed: 3, iterations: 2000, preflopIterations: 60,
    opponents: [{ name: 'L1', tally: {}, actions: { pre: 'call' } }, { name: 'L2', tally: {}, actions: { pre: 'call' } }, { name: 'P', tally: {}, actions: { pre: 'pending' } }] };
  assert.deepStrictEqual(raises(E.analyzeSync(spot)), [50, 75, 115]);
  assert.deepStrictEqual(raises(E.analyzeSync(Object.assign({}, spot, { pfRaiseHUOnly: false }))), [50, 75, 115, 180]);
  // The cap (180 chips = 18bb here) and a list of sizes for the simulator.
  assert.deepStrictEqual(raises(E.analyzeSync(Object.assign({}, spot, { pfRaiseHUOnly: false, pfRaiseCapBB: 15 }))), [50, 75, 115]);
  assert.deepStrictEqual(raises(E.analyzeSync(Object.assign({}, spot, { pfRaiseFracs: [0.6, 1, 1.6, 2.6, 4], pfRaiseHUOnly: false, pfRaiseCapBB: 100 }))), [50, 75, 115, 180, 270]);
  // The big blind's option (nothing to call): opening-bet fractions of the pot.
  const opt = { hero: C('Qh Qd'), board: [], pot: 40, toCall: 0, stack: 1500, bigBlind: 10, inPosition: false, mix: false, seed: 3, iterations: 2000, preflopIterations: 60,
    opponents: [{ name: 'L1', tally: {}, actions: { pre: 'call' } }, { name: 'L2', tally: {}, actions: { pre: 'call' } }] };
  const bets = (x) => x.scenarios.filter((s) => s.kind === 'bet').map((s) => s.amount).sort((a, b) => a - b);
  assert.deepStrictEqual(bets(E.analyzeSync(opt)), [30, 40, 60]);
  assert.deepStrictEqual(bets(E.analyzeSync(Object.assign({}, opt, { pfBetFracs: [0.75, 1, 1.5, 2.5] }))), [30, 40, 60, 100]);
});

test('mwRaiseEq: no raise against a bet in a multiway pot below that showdown share (simulator option, off by default)', () => {
  const mk = (hero, board, extra) => Object.assign({ hero: C(hero), board: C(board), pot: 30, toCall: 10, stack: 300, bigBlind: 2, inPosition: false, mix: false, seed: 5, iterations: 6000,
    heroActions: { pre: 'call' }, opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true }, { name: 'B', tally: {}, actions: { pre: 'call', flop: 'pending' } }] }, extra);
  // A strong hand still raises; the gate leaves it alone.
  const kk = E.analyzeSync(mk('Kc Kd', 'Kh 8h 4c', { mwRaiseEq: 0.5 }));
  assert.strictEqual(kk.best.kind, 'raise');
  // A draw: raises go below the passive options.
  const r = E.analyzeSync(mk('Ah 5h', 'Kh 8h 4c', { mwRaiseEq: 0.5 }));
  assert.ok(r.equity.share < 0.5);
  assert.notStrictEqual(r.best.kind, 'raise');
  const firstRaise = r.ranked.findIndex((s) => s.kind === 'raise');
  assert.ok(r.ranked.slice(0, firstRaise).every((s) => s.kind === 'fold' || s.kind === 'call'));
  // A solver's raise share moves to the other actions (turn solver against the field).
  const t = E.analyzeSync(mk('Kd Qd', 'Kh 8h 4c 2s', { mwRaiseEq: 0.5, turnSolver: true, turnIterations: 6, iterations: 4000,
    opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet' }, pfAggressor: true }, { name: 'B', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'pending' } }] }));
  if (t.solver && t.equity.share < 0.5) {
    const raised = t.ranked.filter((a) => a.kind === 'raise' || (a.kind === 'allin' && a.amount > 10)).reduce((x, a) => x + a.freq, 0);
    assert.strictEqual(raised, 0);
    assert.ok(Math.abs(t.ranked.reduce((x, a) => x + a.freq, 0) - 1) < 1e-9);
  }
  // Heads-up the option does nothing.
  const hu = mk('Ah 5h', 'Kh 8h 4c', { opponents: [{ name: 'A', tally: {}, actions: { pre: 'raise', flop: 'bet' }, pfAggressor: true }] });
  assert.strictEqual(JSON.stringify(E.analyzeSync(Object.assign({}, hu, { mwRaiseEq: 0.5 })).ranked), JSON.stringify(E.analyzeSync(hu).ranked));
});

// ---------------------------------------------------------------------------
// 9. Audit: chip accounting (pot odds, side pots, all-ins, blinds)
// ---------------------------------------------------------------------------
test('short hero vs a bigger bet: the part hero cannot match is not in the pot', () => {
  // Pot 300, a deep opponent bets 300, hero has only 100 behind. Calling all-in plays for
  // 300 + 100 + 100 = 500 (the other 200 goes back to them), so the price is 100 / 500.
  const spot = { hero: C('Th 9h'), board: C('Kd 8h 2s 3c'), pot: 600, toCall: 100, stack: 100, bigBlind: 10, mix: false, seed: 1, iterations: 6000,
    heroCommitted: 50, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'bet' }, stack: 700, committed: 350 }] };
  const r = E.analyzeSync(spot);
  assert.strictEqual(r.potWin, 400);
  assert.ok(Math.abs(r.potOdds - 0.2) < 1e-9, String(r.potOdds));
  const call = r.ranked.find((s) => s.kind === 'allin');
  assert.ok(Math.abs(call.ev - (r.equity.share * 500 - 100)) < 1e-6, `${call.ev} vs ${r.equity.share * 500 - 100}`);
  // The river solver plays for the same pot.
  const river = E.analyzeSync(Object.assign({}, spot, { board: C('Kd 8h 2s 3c 7d'), opponents: [Object.assign({}, spot.opponents[0], { actions: { pre: 'call', flop: 'call', turn: 'call', river: 'bet' } })] }));
  assert.ok(river.solver);
  river.ranked.forEach((s) => assert.ok(s.ev <= 400 + 1e-6, `${s.kind}: ${s.ev}`));
  assert.strictEqual(E.solvableSpot(Object.assign({}, spot, { board: C('Kd 8h 2s 3c 7d'), opponents: [spot.opponents[0], Object.assign({}, spot.opponents[0], { name: 'W' })] })), null);
});

test('an opponent who is already all-in cannot fold to a bet', () => {
  const r = E.analyzeSync({ hero: C('Ah Qd'), board: C('Kd 8h 2s 3c'), pot: 300, toCall: 0, stack: 1000, bigBlind: 10, mix: false, seed: 1, iterations: 3000, inPosition: true,
    heroCommitted: 100, opponents: [
      { name: 'Short', tally: {}, actions: { pre: 'call', flop: 'call', turn: '' }, stack: 0, committed: 100 },
      { name: 'Deep', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'check' }, stack: 2000, committed: 100 }] });
  for (const s of r.ranked.filter((x) => x.kind === 'bet' || x.kind === 'allin')) {
    assert.strictEqual(s.oppFolds[0], 0, `${s.kind} ${s.amount}: Short folded ${s.oppFolds[0]} times`);
    assert.strictEqual(s.foldPct, 0, 'nobody can fold everyone out of an all-in pot');
  }
});

test('blinds already posted are not counted twice when they call', () => {
  // CO opens to 6 (bb 2), hero on the button calls, SB (1 in) and BB (2 in) still to act.
  const r = E.analyzeSync({ hero: C('9h 8h'), board: [], pot: 9, toCall: 6, stack: 200, bigBlind: 2, mix: false, seed: 1, iterations: 500, inPosition: true,
    heroBet: 0, opponents: [
      { name: 'SB', tally: {}, actions: { pre: 'pending' }, bet: 1 },
      { name: 'BB', tally: {}, actions: { pre: 'pending' }, bet: 2 },
      { name: 'CO', tally: {}, actions: { pre: 'raise' }, bet: 6 }] });
  const call = r.scenarios.find((s) => s.kind === 'call');
  assert.deepStrictEqual(call.opp.map((o) => o.add), [5, 4, 0]);
  const raise = r.scenarios.find((s) => s.kind === 'raise');
  assert.deepStrictEqual(raise.opp.map((o) => o.add), [raise.amount - 1, raise.amount - 2, raise.amount - 6]);
  // The tracker passes what each player has in on this street.
  const x = replay(three).turns[0];
  assert.strictEqual(x.input.heroBet, 10);
  assert.deepStrictEqual(x.input.opponents.map((o) => o.bet), [30, 30]);
});

test('no discount for later streets when nobody can bet any more', () => {
  // The opponent is all-in: calling just runs the board out, so EV = equity x pot - call.
  const r = E.analyzeSync({ hero: C('Ah Kh'), board: C('Qh 7h 2c'), pot: 300, toCall: 100, stack: 1000, bigBlind: 10, mix: false, seed: 2, iterations: 4000, inPosition: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'raise' }, stack: 0 }] });
  const call = r.ranked.find((s) => s.kind === 'call');
  assert.ok(Math.abs(call.ev - (r.equity.share * 400 - 100)) < 1e-6, `${call.ev} vs ${r.equity.share * 400 - 100}`);
});

test('look-ahead bets stop at the chips the opponent has left', () => {
  // Hero has top set; the opponent has 20 behind after their bet. Hero can win at most the
  // pot (with their bet) plus those 20.
  const r = E.analyzeSync({ hero: C('Kh Ks'), board: C('Kd 7c 2s'), pot: 200, toCall: 100, stack: 1000, bigBlind: 10, mix: false, seed: 4, iterations: 4000, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'bet' }, stack: 20 }] });
  const call = r.ranked.find((s) => s.kind === 'call');
  assert.ok(call.lookedPct > 0.9);
  assert.ok(call.evRead <= 200 + 20 + 1e-6, String(call.evRead));
});

test('robust EV: shoves on the flop and turn are stress-tested like other bets', () => {
  // A draw with a short stack: the all-in leans on fold equity, so an opponent who calls
  // more than the read says must cost it, as it costs the smaller bets.
  const r = E.analyzeSync({ hero: C('9c 8c'), board: C('Tc 7d 2h 3s'), pot: 150, toCall: 0, stack: 300, bigBlind: 10, mix: false, seed: 3, iterations: 6000, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'check' } }] });
  assert.ok(r.robustWeight > 0);
  const shove = r.ranked.find((s) => s.kind === 'allin');
  assert.ok(shove.evWorst < shove.evRead - 10, `${shove.evWorst} vs ${shove.evRead}`);
  assert.ok(shove.ev < shove.evRead);
  assert.notStrictEqual(r.best.kind, 'allin');
});

test('multiway: position is taken against each opponent, not the whole table', () => {
  // Hero in the big blind on the flop: the small blind acts before hero, the button after.
  const x = replay(three).turns[1];
  assert.strictEqual(x.input.inPosition, false);
  assert.deepStrictEqual(x.input.opponents.map((o) => [o.name, o.heroIP]), [['Ann', false], ['Bob', true]]);
  // The play-outs (multiway, and heads-up once one folds) use hero's position against each
  // opponent: a draw that bets is worth more acting last against both than acting first.
  const spot = (ip) => E.analyzeSync({ hero: C('9h 8h'), board: C('Kd 7c 2h'), pot: 90, toCall: 0, stack: 970, bigBlind: 10, mix: false, seed: 6, iterations: 8000, inPosition: false,
    opponents: ['A', 'B'].map((n) => ({ name: n, tally: {}, actions: { pre: 'call', flop: 'check' }, heroIP: ip })) });
  const bet = (r) => r.ranked.find((s) => s.kind === 'bet').evRead;
  const ip = spot(true), oop = spot(false);
  assert.ok(bet(ip) > bet(oop) + 3, `${bet(ip)} vs ${bet(oop)}`);
});

// Real 5-handed hand (names anonymized). Seats s1, s7, s8, s3_v2, s10; the server's blinds
// and preflop action order put s3_v2 between s8 and s10, although its digits read as 32.
const fiveV2 = require(path.join(__dirname, 'fixtures/real-5handed-seat-v2.json'));
function seatsAtFirstTurn(msgs) {
  const t = new T({ players: {} });
  let first = null;
  t.on((type, p) => {
    if (type === 'turn' && p.isHero && !first) first = { order: t.seatOrder().map((x) => x.pos), b: t.solverInput('typical') };
  });
  for (const m of msgs) t.handle(m.ev, m.data, m.snap);
  return first;
}

test('seat order: the s3_v2 seat sits between s9 and s10, blinds and UTG come from the server', () => {
  const x = seatsAtFirstTurn(fiveV2);
  assert.deepStrictEqual(x.order, ['s10', 's1', 's7', 's8', 's3_v2']);
  const i = x.b.input;
  assert.strictEqual(i.heroPosition, 'early');
  assert.strictEqual(i.inPosition, false);
  assert.deepStrictEqual(i.opponents.map((o) => [o.name, o.position, o.heroIP]),
    [['P2', 'late', false], ['P4', 'late', false], ['P3', 'blinds', true], ['P1', 'blinds', true]]);
  // Without the blinds and UTG in dealer_updated (older recordings), the seat order alone
  // gives the same ring.
  const bare = fiveV2.map((m) => (m.ev === 'game:dealer_updated' ? Object.assign({}, m, { data: { dealerSeatPos: m.data.dealerSeatPos } }) : m));
  assert.deepStrictEqual(seatsAtFirstTurn(bare).order, x.order);
});

// ---------------------------------------------------------------------------
// 10. Property tests: random spots and random hands (test/fuzz.js)
// ---------------------------------------------------------------------------
const F = require('./fuzz.js');

test('fuzz: advice is legal and EVs stay within what can be lost or won (random spots)', () => {
  const bad = [];
  const run = (seed, n, extra) => {
    const r = F.rng32(seed);
    for (let k = 0; k < n;) {
      const s = F.randomSpot(r, extra);
      if (!s) continue;
      k++;
      for (const x of F.adviceProblems(s, E.analyzeSync(s))) bad.push(`seed ${seed} spot ${k} (street ${s.board.length}, ${s.opponents.length} opp): ${x}`);
    }
  };
  run(11, 200);
  // Computer mode: turn and flop solvers too.
  run(12, 30, { turnSolver: true, turnIterations: 3, turnTimeMs: 200, flopSolver: true, flopIterations: 2, flopTimeMs: 200 });
  assert.deepStrictEqual(bad, []);
});

// A multiway solve plays to what the shortest stack can match (multiwayStack). Its all-in there used to reach the panel as
// "All-in" for less than hero's stack (extended fuzz, 8 Nov: 4 of 6,300 random spots; none of the 2,168 logged decisions).
test('multiway river solve capped at a short stack: its all-in is a bet or a min-raise or more, not "All-in"', () => {
  const opp = (name, extra) => Object.assign({ name, tally: {}, actions: { pre: 'call', flop: 'call', turn: 'check' } }, extra);
  const base = { hero: C('Ah Kd'), board: C('Ks 8d 2c 7h 3s'), bigBlind: 2, inPosition: false, heroBet: 0, mix: false, seed: 3, iterations: 2000,
    riverIterations: 60, heroActions: { pre: 'raise', flop: 'bet', turn: 'check' } };
  // B has 30 behind, the pot: the solve's pot-size bet puts B all-in.
  const bet = Object.assign({}, base, { pot: 30, toCall: 0, stack: 40, heroCommitted: 10,
    opponents: [opp('A', { stack: 200, committed: 10 }), opp('B', { stack: 30, committed: 10 })] });
  // A overbets 15 into 10; B can match 25 in all, under a min-raise (30).
  const raise = Object.assign({}, base, { pot: 25, toCall: 15, stack: 100, heroCommitted: 5,
    opponents: [opp('A', { stack: 180, committed: 20, bet: 15, actions: { pre: 'call', flop: 'call', turn: 'check', river: 'bet' }, sizes: { river: 1.5 } }),
      opp('B', { stack: 25, committed: 5 })] });
  for (const [name, input, kind, amount] of [['bet', bet, 'bet', 30], ['raise', raise, 'raise', 30]]) {
    const res = E.analyzeSync(input);
    assert.strictEqual(res.solver && res.solver.kind, 'river', name);
    assert.strictEqual(res.solver.field, 2, name);
    assert.ok(res.ranked.some((s) => s.kind === kind && Math.abs(s.amount - amount) < 1e-9), `${name}: ${res.ranked.map((s) => s.kind + ' ' + s.amount)}`);
    assert.deepStrictEqual(F.adviceProblems(input, res), [], name);
  }
});

// The multiway preflop solve (preflopMulti's capAt / capCall): a player who is all-in or short adds only what they have,
// hero gets back what nobody can match, and a pot against all-in players is a showdown. Before, each caller counted the
// full raise: shoving AQo over a 31bb all-in with both blinds behind read +62 chips with the shover all-in and +39 with
// him 300 deep, and two random spots of the 8 Nov extended fuzz had EVs above everything at the table.
test('multiway preflop: an all-in or short player adds only their chips at the leaves (shove EVs stay within the table)', () => {
  const spot = (jStack) => ({ hero: C('Qc Ad'), board: [], pot: 65, toCall: 62, stack: 367, bigBlind: 2, inPosition: false, heroBet: 0, heroCommitted: 0,
    mix: false, seed: 3, heroActions: { pre: 'pending' },
    opponents: [
      { name: 'SB', tally: {}, actions: { pre: 'pending' }, stack: 283, bet: 1, committed: 1 },
      { name: 'BB', tally: {}, actions: { pre: 'pending' }, stack: 365, bet: 2, committed: 2 },
      { name: 'J', tally: {}, actions: { pre: 'raise' }, stack: jStack, bet: 62, committed: 62, sizes: { pre: 30, preTo: 31, preBehind: jStack / 2, preCover: 668 } }] });
  const shove = (jStack) => {
    const res = E.analyzeSync(spot(jStack));
    assert.strictEqual(res.solver && res.solver.kind, 'preflop');
    assert.strictEqual(res.solver.field, 3);
    return res.ranked.find((s) => s.kind === 'allin').ev;
  };
  const allIn = shove(0), deep = shove(300);
  assert.ok(allIn < deep, `shove over the all-in player ${allIn.toFixed(1)}, over him with 300 behind ${deep.toFixed(1)}`);
  // Random spots from the fuzz: short and all-in players around hero's raises.
  for (const [seed, k] of [[5002, 25], [5222, 38]]) {
    const r = F.rng32(seed);
    let s = null;
    for (let n = 0; n < k;) { s = F.randomSpot(r); if (s) n++; }
    assert.deepStrictEqual(F.adviceProblems(s, E.analyzeSync(s)), [], `seed ${seed} spot ${k}`);
  }
});

// A player who raises most bets they face (and bets a lot): re-raises of hero's bets come up often.
const RAISER_ST = { bet: 8, check: 4, call: 4, raise: 14, fold: 3 };
const RAISER = { bet: 24, check: 12, call: 12, raise: 42, fold: 9, pfCall: 20, pfRaise: 10, pfFold: 10,
  st: { flop: Object.assign({}, RAISER_ST), turn: Object.assign({}, RAISER_ST), river: Object.assign({}, RAISER_ST) } };

test('fuzz: random spots against players who re-raise a lot give legal advice (re-raise play-out)', () => {
  const r = F.rng32(14);
  const bad = [];
  let rr = 0;
  for (let k = 0; k < 120;) {
    const s = F.randomSpot(r);
    if (!s) continue;
    k++;
    for (const o of s.opponents) o.tally = RAISER;
    const res = E.analyzeSync(s);
    rr += res.ranked.reduce((a, x) => a + (x.rrN || 0), 0);
    for (const x of F.adviceProblems(s, res)) bad.push(`spot ${k} (street ${s.board.length}, ${s.opponents.length} opp): ${x}`);
  }
  assert.deepStrictEqual(bad, []);
  assert.ok(rr > 1000, 're-raised deals played out: ' + rr);
});

test('re-raises after the flop: strong hands call them, air folds, and preflop has no play-out', () => {
  const spot = (h, extra) => E.analyzeSync(Object.assign({ hero: C(h), board: C('Ks 8d 2c'), pot: 20, toCall: 0, stack: 290, bigBlind: 2,
    inPosition: true, mix: false, seed: 3, iterations: 3000, heroActions: { pre: 'raise' }, heroPfAggressor: true,
    opponents: [{ name: 'M', tally: RAISER, actions: { pre: 'call', flop: 'check' }, committed: 10, stack: 290 }] }, extra));
  const bets = (r) => r.ranked.filter((x) => x.kind === 'bet');
  const strong = spot('Ah Kd'), air = spot('7c 3d');
  for (const x of bets(strong).concat(bets(air))) assert.ok(x.rrN > 0.15 * x.n, `bet ${x.amount}: ${x.rrN} of ${x.n} deals re-raised`);
  for (const x of bets(strong)) assert.strictEqual(x.callsReraise, true, 'top pair top kicker folds to a re-raise of ' + x.amount);
  for (const x of bets(air)) assert.strictEqual(x.callsReraise, false, '7-high calls a re-raise of ' + x.amount);
  // A bluff that folds to every re-raise loses at most its bet.
  for (const x of bets(air)) assert.ok(x.ev > -x.amount - 1e-9, `7-high bet ${x.amount}: EV ${x.ev}`);
  const off = spot('Ah Kd', { reraiseModel: false });
  assert.ok(off.ranked.every((x) => !x.rrN), 'reraiseModel: false still played re-raises out');
  const pre = E.analyzeSync({ hero: C('Ah Kd'), board: [], pot: 3, toCall: 1, stack: 298, bigBlind: 2, inPosition: true, mix: false, seed: 3,
    iterations: 2000, heroActions: {}, opponents: [{ name: 'M', tally: RAISER, actions: { pre: 'pending' }, stack: 298 }] });
  assert.ok(pre.ranked.every((x) => !x.rrN), 'preflop re-raises were played out');
});

// The computer's worker pool (offscreen.js): each worker returns its Monte Carlo tallies
// (partial), and one final analysis adds them up (merge). A tally the merge leaves out (the
// re-raise play-out's rrN/rrCall were new in #40) would change the advice on the computer only.
test('worker pool: merging one worker\'s tallies gives that worker\'s own result', () => {
  const stabs = require('./fixtures/real-multiway-stabs.json');
  const spots = {
    'flop bet into a re-raiser': flopSpot('Ah Kd', { iterations: 2000, opponents: [{ name: 'V', tally: RAISER, actions: { pre: 'call', flop: 'check' } }] }),
    'flop facing a bet': flopSpot('Qh Qd', { iterations: 2000, toCall: 60, opponents: [{ name: 'V', tally: RAISER, actions: { pre: 'raise', flop: 'bet' }, sizes: { flop: 0.6 } }] }),
    'flop without lookahead': flopSpot('9h 8h', { iterations: 2000, lookahead: false }),
    'river solver': riverSpot('As Kc'),
    'preflop solver': { hero: C('Ah Qs'), board: [], pot: 1.5, toCall: 0.5, stack: 99.5, bigBlind: 1, inPosition: true, iterations: 2000, preflopIterations: 200,
      opponents: [{ name: 'V', tally: {}, actions: { pre: 'pending' } }], heroActions: { pre: 'pending' } },
    'multiway flop from the logs': Object.assign({}, stabs.flopKingHighBoard, { iterations: 2000 }),
  };
  for (const [name, x] of Object.entries(spots)) {
    const input = Object.assign({}, x, { mix: false, seed: 7 });
    const own = E.analyzeSync(input);
    const part = E.analyzeSync(Object.assign({}, input, { partial: true }));
    const merged = E.analyzeSync(Object.assign({}, input, { merge: [part.partial], solvedMerge: [part.solved] }));
    assert.strictEqual(merged.ranked.length, own.ranked.length, name);
    for (const sc of own.ranked) {
      const m = merged.ranked.find((y) => y.kind === sc.kind && Math.abs(y.amount - sc.amount) < 1e-9);
      assert.ok(m, `${name}: ${sc.kind} ${sc.amount} is missing after the merge`);
      for (const f of ['ev', 'evRead', 'evWorst', 'se', 'n', 'foldPct', 'equityWhenCalled', 'reraisedPct', 'rrN', 'callsReraise']) {
        assert.ok(sc[f] === m[f] || Math.abs(sc[f] - m[f]) < 1e-9, `${name}: ${sc.kind} ${sc.amount} ${f} is ${sc[f]} alone, ${m[f]} merged`);
      }
    }
    assert.deepStrictEqual([merged.best.kind, merged.best.amount], [own.best.kind, own.best.amount], name);
  }
  // The spots above really exercise the re-raise play-out and both solvers.
  assert.ok(E.analyzeSync(Object.assign({}, spots['flop facing a bet'], { mix: false, seed: 7 })).ranked.some((s) => s.rrN > 0));
  assert.strictEqual(E.analyzeSync(Object.assign({}, spots['river solver'], { mix: false, seed: 7 })).solver.kind, 'river');
});

test('fuzz: random hands through the tracker match the table (chips, price, stacks, seats) and get legal advice', () => {
  const r = F.rng32(5);
  const db = { players: {} };
  const bad = [];
  let turns = 0;
  for (let h = 0; h < 150; h++) {
    const hand = F.randomHand(r);
    const t = new T(db);
    t.scorer = (show, tally) => E.scoreShow(show, tally, 'typical');
    const got = [];
    t.on((type, p) => { if (type === 'turn' && p.isHero) got.push(t.solverInput('typical')); });
    for (const m of hand.msgs) t.handle(m.ev, m.data, m.snap);
    if (got.length !== hand.truth.length) { bad.push(`hand ${h}: ${got.length} hero turns, expected ${hand.truth.length}`); continue; }
    got.forEach((b, k) => {
      turns++;
      const w = hand.truth[k], tag = `hand ${h} turn ${k}`;
      if (b.error) { bad.push(`${tag}: ${b.error}`); return; }
      const i = b.input;
      for (const f of ['pot', 'toCall', 'stack']) if (Math.abs(i[f] - w[f]) > 1e-9) bad.push(`${tag}: ${f} ${i[f]}, table says ${w[f]}`);
      // pending: no action yet on this street.
      const nm = ['pre', null, null, 'flop', 'turn', 'river'][i.board.length];
      const pending = (o) => (nm === 'pre' ? (o.actions.pre || 'pending') === 'pending' : !o.actions[nm]);
      const mine = JSON.stringify(i.opponents.map((o) => [o.name, o.committed, o.stack, o.bet, o.heroIP, pending(o)]));
      const real = JSON.stringify(w.opponents.map((o) => [o.name, o.committed, o.stack, o.bet, o.heroIP, o.pending]));
      if (mine !== real) bad.push(`${tag}: opponents ${mine}, table says ${real}`);
      if (h % 3 === 0) {
        const res = E.analyzeSync(Object.assign({}, i, { iterations: 400, riverIterations: 20, preflopIterations: 20, mix: false, seed: 1 }));
        for (const x of F.adviceProblems(i, res)) bad.push(`${tag}: ${x}`);
      }
    });
  }
  assert.ok(turns > 250, String(turns));
  assert.deepStrictEqual(bad, []);
});

test('fuzz: extreme players (nit, maniac, station, always-raise, always-fold) keep reads finite and advice legal', () => {
  const styles = {
    A1: { fold: 0.85, call: 0.98, check: 0.95 }, A2: { fold: 0.02, call: 0.3, check: 0.1 }, A3: { fold: 0, call: 1, check: 0.9 },
    A4: { fold: 0, call: 0, check: 0 }, A5: { fold: 1, call: 1, check: 1 }, A6: { fold: 0.5, call: 0.5, check: 0 },
  };
  const r = F.rng32(9);
  const db = { players: {} };
  const bad = [];
  let checked = 0;
  for (let h = 0; h < 120; h++) {
    const hand = F.randomHand(r, { styles });
    const t = new T(db);
    t.scorer = (show, tally) => E.scoreShow(show, tally, 'home');
    const got = [];
    t.on((type, p) => { if (type === 'turn' && p.isHero) got.push(t.solverInput('home')); });
    for (const m of hand.msgs) t.handle(m.ev, m.data, m.snap);
    if (h < 60 || h % 2) continue; // reads build up first
    got.forEach((b, k) => {
      if (b.error) { bad.push(`hand ${h} turn ${k}: ${b.error}`); return; }
      const i = b.input;
      const res = E.analyzeSync(Object.assign({}, i, { iterations: 400, riverIterations: 20, preflopIterations: 20, mix: false, seed: 1,
        turnSolver: true, turnIterations: 4, flopSolver: true, flopIterations: 2 }));
      checked++;
      for (const x of F.adviceProblems(i, res)) bad.push(`hand ${h} turn ${k}: ${x}`);
      for (const o of res.opponents || []) for (const [key, v] of Object.entries(o.stats || {})) if (typeof v === 'number' && !isFinite(v)) bad.push(`hand ${h}: ${o.name} ${key} = ${v}`);
    });
  }
  assert.ok(checked > 40, String(checked));
  assert.deepStrictEqual(bad, []);
});

test('solver bets are at least the big blind (small pots on the river)', () => {
  // Heads-up limped pot checked to the river: 2 big blinds. A third of the pot is less than a big blind.
  const r = E.analyzeSync({ hero: C('Ah 7d'), board: C('Kd 8h 4s 2c 7c'), pot: 20, toCall: 0, stack: 990, bigBlind: 10, mix: false, seed: 1, iterations: 3000, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'check', turn: 'check', river: 'check' } }] });
  assert.ok(r.solver, 'river solver ran');
  for (const s of r.ranked) if (s.kind === 'bet') assert.ok(s.amount >= 10, `bet ${s.amount}`);
});

test('solver EVs: an option hero never takes is valued with good play after it (check-fold is not a loss)', () => {
  // Air, first to act on the river. The solver bets it as a bluff every time, so its average
  // strategy after a check never trained on this hand and stayed near uniform: it called and
  // shoved 2 times in 3 after checking, and checking showed -18 chips. Checking and then folding
  // to a bet loses nothing.
  const spot = { hero: C('6h 2d'), board: C('5c 5d Kc 3d Ac'), pot: 176, toCall: 0, stack: 180, bigBlind: 10, inPosition: false, mix: false, seed: 1,
    iterations: 3000, riverIterations: 150, heroCommitted: 6,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'check', flop: 'check', turn: 'call', river: '' }, stack: 200, committed: 134, heroIP: false }] };
  for (const extra of [{}, { riverIterations: 1500 }]) {
    const r = E.analyzeSync(Object.assign({}, spot, extra));
    assert.strictEqual(r.solver && r.solver.kind, 'river');
    const check = r.ranked.find((s) => s.kind === 'check');
    assert.ok(check.ev >= 0, `check EV ${check.ev}`);
  }
  // The same on the turn (turn and river in one solve) and preflop: every check is worth at least 0.
  const turn = E.analyzeSync(Object.assign({}, spot, { board: C('5c 5d Kc 3d'), turnSolver: true, turnIterations: 12,
    opponents: [Object.assign({}, spot.opponents[0], { actions: { pre: 'check', flop: 'check', turn: '' } })] }));
  assert.strictEqual(turn.solver && turn.solver.kind, 'turn');
  assert.ok(turn.ranked.find((s) => s.kind === 'check').ev >= 0);
  const bb = E.analyzeSync({ hero: C('7h 2d'), board: [], pot: 20, toCall: 0, stack: 990, bigBlind: 10, inPosition: false, mix: false, seed: 1, iterations: 2000,
    preflopIterations: 200, heroActions: { pre: 'pending' }, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call' } }] });
  assert.strictEqual(bb.solver && bb.solver.kind, 'preflop');
  assert.ok(bb.ranked.find((s) => s.kind === 'check').ev >= 0);
});

test('hand log: results come from the payout, so a bust and a rebuy is a loss (and a player who left still has one)', () => {
  const mk = (heroStack, players) => ({ tableType: 'private', heroAuthId: 'H', bigBlind: 10, players: players || [
    { id: 1, authUserId: 'H', name: 'Hero', stack: heroStack, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 300, posType: 's5', playState: 'playing' },
    { id: 3, authUserId: 'W', name: 'Wes', stack: 50, posType: 's7', playState: 'playing' }] });
  const play = (ended) => {
    const t = new T({ players: {} });
    const s = mk(100);
    for (const [ev, data] of [
      ['game:stage_began', { stageType: 'set_blinds' }],
      ['game:dealer_updated', { dealerSeatPos: 's7', smallBlindSeatPos: 's1', bigBlindSeatPos: 's5', underTheGunSeatPos: 's7' }],
      ['game:small_blind_paid', { amount: 5, playerId: 1 }], ['game:big_blind_paid', { amount: 10, playerId: 2 }],
      ['game:stage_began', { stageType: 'pre_flop' }],
      ['player:game:action_taken', { playerID: 3, actionType: 'call', makeBetValue: 10 }],
      ['player:game:action_taken', { playerID: 1, actionType: 'raise', makeBetValue: 95 }],
      ['player:game:action_taken', { playerID: 2, actionType: 'call', makeBetValue: 90 }],
      ['player:game:player_play_state_changed', { newPlayState: 'folded', userId: 'W' }],
      ['player:game:action_taken', { playerID: 3, actionType: 'fold', makeBetValue: 0 }],
      ['game:stage_began', { stageType: 'flop' }], ['game:stage_began', { stageType: 'turn' }], ['game:stage_began', { stageType: 'river' }],
      ['game:stage_began', { stageType: 'showdown' }],
      ['game:game_ended', ended],
    ]) t.handle(ev, data, s);
    // Hero busted and buys back in for 200; Wes has left.
    t.handle('game:stage_began', { stageType: 'set_blinds' }, mk(200, mk(200).players.slice(0, 2)));
    return t.db.history[0];
  };
  const paid = (won) => ({ endPopupData: { gameResults: {
    winnersInfo: { V: { playerData: { authUserId: 'V', posType: 's5' }, wonAmount: won, refundUncalledBetsAmount: 0 } },
    sidePotsWithWinners: [{ isMainPot: true, potAmount: won, potRake: 0, netPotAmount: won }] } } });
  const e = play(paid(210));
  assert.deepStrictEqual(e.net, { Hero: -100, Vic: 110, Wes: -10 });
  assert.strictEqual(e.heroNet, -100);
  assert.strictEqual(e.heroNetBB, -10);
  // A payout that doesn't account for the chips in the pot (or none at all): the stacks decide.
  assert.deepStrictEqual(play(paid(150)).net, { Hero: 100, Vic: 0 });
  assert.deepStrictEqual(play({}).net, { Hero: 100, Vic: 0 });
});

test('blinds: a big blind posted short (all-in for less) does not change the big blind', () => {
  // Ann (s3) is the big blind with 4 chips left; the table's big blind is 10.
  const msgs = [];
  const add = (ev, data, snap) => msgs.push({ ev, data, snap });
  const s0 = snap3(1000, 4, 1000);
  add('admin:game:new_hand_started', { gameSettings: { big_blind: 10, small_blind: 5 } }, s0);
  add('game:stage_began', { stageType: 'set_blinds' }, s0);
  add('game:dealer_updated', { dealerSeatPos: 's7', smallBlindSeatPos: 's1', bigBlindSeatPos: 's3', underTheGunSeatPos: 's7' }, s0);
  add('game:small_blind_paid', { amount: 5, playerId: 1 }, s0);
  add('game:big_blind_paid', { amount: 4, playerId: 3 }, snap3(995, 4, 1000));
  add('game:cards_dealt_to_player', [{ playerPos: 's1', cardData: { uniqueID: 11 } }, { playerPos: 's1', cardData: { uniqueID: 12 } }], snap3(995, 0, 1000));
  add('game:update_card_data', { cardData: { uniqueID: 11, suite: 'spades', value: 'A' } }, snap3(995, 0, 1000));
  add('game:update_card_data', { cardData: { uniqueID: 12, suite: 'hearts', value: 'K' } }, snap3(995, 0, 1000));
  add('game:stage_began', { stageType: 'pre_flop' }, snap3(995, 0, 1000));
  add('player:game:action_taken', { playerID: 7, actionType: 'raise', makeBetValue: 30 }, snap3(995, 0, 1000));
  add('game:player_turn_started', { playerID: 1 }, snap3(995, 0, 970));
  const { t, turns } = replay(msgs);
  assert.strictEqual(t.hand.bigBlind, 10);
  assert.strictEqual(turns[0].input.bigBlind, 10);
  // Without the settings event, the snapshot's big blind is used for the short post.
  const { t: t2 } = replay(msgs.slice(1));
  assert.strictEqual(t2.hand.bigBlind, 10);
});

test('blinds: a settings event from before an earlier hand does not set the big blind', () => {
  // 15 Dec #0: the panel stayed open overnight; its last settings event said 3 (last night's $1.50/$3), the event before
  // the morning's first hand was missed, and 1/2 was posted. The hand read big blind 3.
  const s0 = Object.assign(snap3(1000, 1000, 1000), { bigBlind: 2 });
  const msgs = [];
  const add = (ev, data, snap) => msgs.push({ ev, data, snap });
  add('admin:game:new_hand_started', { gameSettings: { big_blind: 3, small_blind: 2 } }, s0);
  add('game:stage_began', { stageType: 'set_blinds' }, s0);
  add('game:dealer_updated', { dealerSeatPos: 's7', smallBlindSeatPos: 's1', bigBlindSeatPos: 's3', underTheGunSeatPos: 's7' }, s0);
  add('game:small_blind_paid', { amount: 2, playerId: 1 }, s0);
  add('game:big_blind_paid', { amount: 3, playerId: 3 }, s0);
  add('game:game_ended', {}, s0);
  // The next hand at 1/2, its settings event missed.
  add('game:stage_began', { stageType: 'set_blinds' }, s0);
  add('game:dealer_updated', { dealerSeatPos: 's1', smallBlindSeatPos: 's3', bigBlindSeatPos: 's7', underTheGunSeatPos: 's1' }, s0);
  add('game:small_blind_paid', { amount: 1, playerId: 3 }, s0);
  add('game:big_blind_paid', { amount: 2, playerId: 7 }, s0);
  const { t } = replay(msgs);
  assert.strictEqual(t.hand.bigBlind, 2);
  // A short post the first hand after a stale event: the snapshot's big blind, not the stale one.
  const short = msgs.slice(0, 9).concat([{ ev: 'game:big_blind_paid', data: { amount: 1, playerId: 7 }, snap: Object.assign(snap3(1000, 1000, 1), { bigBlind: 2 }) }]);
  assert.strictEqual(replay(short).t.hand.bigBlind, 2);
  // An event that came after set_blinds still counts for that hand's short post.
  const late = msgs.slice(1, 4).concat([{ ev: 'admin:game:new_hand_started', data: { gameSettings: { big_blind: 3 } }, snap: s0 },
    { ev: 'game:big_blind_paid', data: { amount: 1, playerId: 3 }, snap: Object.assign(snap3(1000, 1, 1000), { bigBlind: 2 }) }]);
  assert.strictEqual(replay(late).t.hand.bigBlind, 3);
});

// ---------------------------------------------------------------------------
// Reading the table at the edges: all-ins, players who leave, missed events
// ---------------------------------------------------------------------------
// 3-handed: Ann (s3) button, Bob (s7) small blind with `bob` chips, Hero (s1) big blind.
// Ann opens to 30, Bob calls all-in (or is all-in from the blind), Hero calls; on the flop the
// server gives Bob a turn on each betting round and checks for him (wasServerAutoAction), as it
// did for an all-in player in Marwin's log, even when there is a bet to call.
function allinHand(bob, opts) {
  opts = opts || {};
  const msgs = [];
  const add = (ev, data, snap) => msgs.push({ ev, data, snap });
  const hero0 = opts.heroStack || 1000;
  let h = hero0, a = 1000, b = bob;
  const S = () => snap3(h, a, b);
  add('game:stage_began', { stageType: 'set_blinds' }, S());
  add('game:dealer_updated', { dealerSeatPos: 's3', smallBlindSeatPos: 's7', bigBlindSeatPos: 's1', underTheGunSeatPos: 's3' }, S());
  const sb = Math.min(5, b);
  add('game:small_blind_paid', { amount: sb, playerId: 7 }, S()); b -= sb;
  add('game:big_blind_paid', { amount: 10, playerId: 1 }, S()); h -= 10;
  add('game:cards_dealt_to_player', [{ playerPos: 's1', cardData: { uniqueID: 11 } }, { playerPos: 's1', cardData: { uniqueID: 12 } }], S());
  add('game:update_card_data', { cardData: { uniqueID: 11, suite: 'spades', value: 'A' } }, S());
  add('game:update_card_data', { cardData: { uniqueID: 12, suite: 'hearts', value: 'K' } }, S());
  add('game:stage_began', { stageType: 'pre_flop' }, S());
  add('game:player_turn_started', { playerID: 3 }, S());
  add('player:game:action_taken', { playerID: 3, actionType: 'raise', makeBetValue: 30, wasServerAutoAction: false }, S()); a -= 30;
  add('game:player_turn_started', { playerID: 7 }, S());
  if (b > 0) { const x = b; add('player:game:action_taken', { playerID: 7, actionType: 'call', makeBetValue: x, wasServerAutoAction: false }, S()); b = 0; }
  else add('player:game:action_taken', { playerID: 7, actionType: 'check', makeBetValue: 0, wasServerAutoAction: true }, S());
  add('game:player_turn_started', { playerID: 1 }, S());
  const heroCall = Math.min(h, 20);
  add('player:game:action_taken', { playerID: 1, actionType: 'call', makeBetValue: heroCall, wasServerAutoAction: false }, S()); h -= heroCall;
  add('game:stage_began', { stageType: 'flop' }, S());
  add('game:cards_deal_to_stack', [
    { emitData: { stackID: 'community_stack', cardData: { suite: 'diamonds', value: 'K' } } },
    { emitData: { stackID: 'community_stack', cardData: { suite: 'clubs', value: '7' } } },
    { emitData: { stackID: 'community_stack', cardData: { suite: 'hearts', value: '2' } } },
  ], S());
  add('game:player_turn_started', { playerID: 7 }, S());
  add('player:game:action_taken', { playerID: 7, actionType: 'check', makeBetValue: 0, wasServerAutoAction: true }, S());
  add('game:player_turn_started', { playerID: 1 }, S());
  add('player:game:action_taken', { playerID: 1, actionType: 'check', makeBetValue: 0, wasServerAutoAction: !!opts.heroAllin }, S());
  add('game:player_turn_started', { playerID: 3 }, S());
  add('player:game:action_taken', { playerID: 3, actionType: 'raise', makeBetValue: 50, wasServerAutoAction: false }, S()); a -= 50;
  add('game:player_turn_started', { playerID: 7 }, S());
  add('player:game:action_taken', { playerID: 7, actionType: 'check', makeBetValue: 0, wasServerAutoAction: true }, S());
  add('game:player_turn_started', { playerID: 1 }, S()); // hero faces Ann's 50
  return msgs;
}

test('all-in player: the server\'s automatic checks are no decisions (range, reads and hand log)', () => {
  const { t, turns } = replay(allinHand(40));
  assert.strictEqual(turns.length, 3);
  const x = turns[2].input;
  assert.ok(!turns[2].error, turns[2].error);
  assert.strictEqual(x.toCall, 50);
  assert.strictEqual(x.pot, 30 + 40 + 30 + 50);
  const bob = x.opponents.find((o) => o.name === 'Bob');
  assert.strictEqual(bob.stack, 0);
  assert.strictEqual(bob.actions.flop, '', 'an automatic check narrowed the all-in player\'s range');
  const tally = t.db.players.B.tally;
  assert.strictEqual(tally.check, 0);
  assert.strictEqual(tally.st.flop.check, 0);
  assert.strictEqual(t.hand.log.filter((e) => e.who === 'Bob' && e.st === 'flop').length, 0);
  assert.ok(t.hand.log.every((e) => !(e.act === 'check' && e.facing > 0)), 'the hand log has a check facing a bet');
  // Ann's real actions still count.
  assert.strictEqual(t.db.players.A.tally.st.flop.bet, 1);
});

test('all-in player: a blind that takes the whole stack is all-in from the start', () => {
  const { t, turns } = replay(allinHand(5));
  assert.ok(t.hand.players[7].allin);
  // No preflop choice: any two cards ('pending'), not a calling range.
  assert.strictEqual(turns[2].input.opponents.find((o) => o.name === 'Bob').actions.pre, 'pending');
  assert.strictEqual(t.db.players.B.tally.st.flop.check, 0);
  assert.strictEqual(t.db.players.B.tally.check, 0);
});

test('all-in hero: no advice for the server\'s automatic turns', () => {
  // Hero has 40 chips: posts 10, calls 20 preflop... and 10 more is all-in. Use 30 so the call is all-in.
  const msgs = allinHand(1000, { heroStack: 30, heroAllin: true });
  const { t, turns } = replay(msgs);
  assert.ok(t.hand.players[1].allin);
  // Only the preflop decision asks for advice; the flop turns are the server's.
  assert.strictEqual(turns.length, 1);
  assert.match(t.solverInput('typical').error, /all-in/);
});

test('a player who leaves mid-hand is out of the hand (no fold is sent for them)', () => {
  const msgs = three.slice(0, -1);
  // The game is paused on the flop and Ann leaves the table, as a live player did in Marwin's log.
  msgs.push({ ev: 'admin:game:game_paused', data: {}, snap: snap3(970, 970, 970) });
  msgs.push({ ev: 'player:game:player_play_state_changed', data: { newPlayState: 'exiting', userId: 'A', wasKickedByUsername: false }, snap: snap3(970, 970, 970, { a: 'playing' }) });
  msgs.push({ ev: 'admin:game:game_unpaused', data: { turnTimeLeft: 20000 }, snap: snap3(970, 970, 970, { a: 'exiting' }) });
  msgs.push({ ev: 'game:player_turn_started', data: { playerID: 1 }, snap: snap3(970, 970, 970, { a: 'exiting' }) });
  const { t, turns } = replay(msgs);
  const x = turns[1];
  assert.ok(!x.error, x.error);
  assert.deepStrictEqual(x.input.opponents.map((o) => o.name), ['Bob']);
  assert.strictEqual(x.input.pot, 90, 'Ann\'s chips stay in the pot');
  assert.strictEqual(x.input.inPosition, true);
  t.handle('game:game_ended', {}, snap3(1060, 970, 970, { a: 'exiting' }));
  assert.strictEqual(t.db.history[0].players.find((p) => p.name === 'Ann').left, true);
  // A play state change for a player who already folded, or after the hand, changes nothing.
  const r2 = replay(three);
  r2.t.handle('player:game:player_play_state_changed', { newPlayState: 'away', userId: 'A' }, null);
  assert.ok(!r2.t.hand.players[3].folded);
});

test('a stack the host sets mid-hand moves that player\'s chips, and advice keeps running', () => {
  // 6 Nov afternoon: the host paused during a hand and set two stacks (game log "pss"); the tracker lost the chips and
  // gave no advice for the hand.
  const pss = (pid, nick, amt, ostk) => ({ ev: 'chat_message', data: { msgType: 'game_log', userId: pid, username: nick, log: { e: 'pss', pid, nick, amt, ostk } }, snap: snap3(970, 970, 970) });
  const msgs = three.slice(0, -1);
  msgs.push({ ev: 'admin:game:game_paused', data: {}, snap: snap3(970, 970, 970) });
  msgs.push(pss('H', 'Hero', 1200, 970));
  msgs.push(pss('A', 'Ann', 1500, 970));
  msgs.push({ ev: 'admin:game:game_unpaused', data: { turnTimeLeft: 20000 }, snap: snap3(1200, 1500, 970) });
  msgs.push({ ev: 'game:player_turn_started', data: { playerID: 1 }, snap: snap3(1200, 1500, 970) });
  const { t, turns } = replay(msgs);
  const x = turns[1];
  assert.ok(!x.error, x.error);
  assert.strictEqual(x.input.stack, 1200, 'effective stack: hero 1200 against Ann 1500');
  assert.strictEqual(x.input.opponents.find((o) => o.name === 'Ann').stack, 1500);
  assert.strictEqual(x.input.pot, 90);
  // Without the game log lines the chips don't add up, as before.
  assert.match(replay(msgs.filter((m) => m.ev !== 'chat_message')).turns[1].error, /Lost track of the chips/);
  // The hand log has the change; the starting stacks are the ones the hand was played with.
  t.handle('game:game_ended', {}, snap3(1200, 1500, 970));
  const ps = t.db.history[0].players;
  assert.deepStrictEqual(ps.map((p) => [p.name, p.stack, p.adminStack]), [['Hero', 1230, 230], ['Ann', 1530, 530], ['Bob', 1000, undefined]]);
  // Other game log lines and a change for someone not in the hand change nothing.
  const r2 = replay(three.slice(0, -1).concat([pss('Z', 'Zed', 5, 500), { ev: 'chat_message', data: { msgType: 'game_log', log: { e: 'w', pid: 'A', amt: 40 } } }]));
  assert.ok(Object.values(r2.t.hand.players).every((p) => p.start === 1000 && !p.adminStack));
  // After a hand that was paid out, a change is the next hand's business.
  const paid = { endPopupData: { gameResults: { winnersInfo: { A: { playerData: { authUserId: 'A' }, wonAmount: 90 } } } } };
  r2.t.handle('game:game_ended', paid, snap3(970, 970, 970));
  r2.t.handle(pss('A', 'Ann', 100, 1060).ev, pss('A', 'Ann', 100, 1060).data, null);
  assert.strictEqual(r2.t.hand.players[3].start, 1000);
  assert.deepStrictEqual(r2.t.db.history[0].net, { Hero: -30, Ann: 60, Bob: -30 });
  // After a hand whose result waits for the next hand's stacks, the change stays out of that result.
  const r3 = replay(three.slice(0, -1));
  r3.t.handle('game:game_ended', {}, snap3(970, 970, 970));
  r3.t.handle(pss('A', 'Ann', 100, 1060).ev, pss('A', 'Ann', 100, 1060).data, null);
  r3.t.handle('game:stage_began', { stageType: 'set_blinds' }, snap3(970, 100, 970));
  const e3 = r3.t.db.history[0];
  assert.deepStrictEqual(e3.net, { Hero: -30, Ann: 60, Bob: -30 });
  assert.strictEqual(e3.players.find((p) => p.name === 'Ann').adminStack, -960);
});

test('a hand the host stops, then resets every stack: the hand log\'s result is 0, not the reset', () => {
  // 6 Nov afternoon: the host stopped the game during a hand and reset all stacks to $200; the hand log took the next
  // hand's stacks as the result (hero -152bb for a hand that cost nothing).
  const reset = { ev: 'admin:game:player_stacks_reset', data: { newStackAmount: 2000, onlyResetBankrupted: false } };
  const next = { ev: 'game:stage_began', data: { stageType: 'set_blinds' }, snap: snap3(2000, 2000, 2000) };
  const stop = { ev: 'admin:game:game_stopped', data: { cut: 5714 } };
  const run = (msgs) => { const { t } = replay(three.slice(0, -1).concat(msgs)); return t.db.history[0]; };
  const a = run([stop, reset, next]);
  assert.deepStrictEqual(a.net, { Hero: 0, Ann: 0, Bob: 0 });
  assert.strictEqual(a.heroNet, 0);
  assert.strictEqual(a.stackReset, 2000);
  // Before: the reset counted as the result.
  assert.deepStrictEqual(run([stop, next]).net, { Hero: 1000, Ann: 1000, Bob: 1000 });
  // A stopped hand without a reset: the next hand's stacks (every bet handed back), as before.
  assert.deepStrictEqual(run([stop, Object.assign({}, next, { snap: snap3(1000, 1000, 1000) })]).net, { Hero: 0, Ann: 0, Bob: 0 });
  // A hand that ended without a usable payout and then a reset: no result rather than a wrong one.
  const b = run([{ ev: 'game:game_ended', data: {}, snap: snap3(970, 970, 970) }, reset, next]);
  assert.strictEqual(b.net, undefined);
  assert.strictEqual(b.heroNet, undefined);
  assert.strictEqual(b.stackReset, 2000);
  // A paid-out hand keeps its result.
  const paid = { endPopupData: { gameResults: { winnersInfo: { A: { playerData: { authUserId: 'A' }, wonAmount: 90 } } } } };
  const c = run([{ ev: 'game:game_ended', data: paid, snap: snap3(970, 970, 970) }, reset, next]);
  assert.deepStrictEqual(c.net, { Hero: -30, Ann: 60, Bob: -30 });
  assert.strictEqual(c.stackReset, undefined);
});

test('safety net: when the chips stop matching the table, advice stops for the hand', () => {
  // Bob's flop check is lost (as after a reconnect) and so is a bet: the table shows Ann 40 lower.
  const msgs = three.slice(0, -2);
  msgs.push({ ev: 'game:player_turn_started', data: { playerID: 1 }, snap: snap3(970, 930, 970) });
  const { t, turns } = replay(msgs);
  assert.match(turns[1].error, /Lost track of the chips this hand \(Ann: 970 counted, 930 at the table\)/);
  assert.deepStrictEqual(t.hand.desync, { who: 'Ann', tracked: 970, table: 930, street: 3 });
  // The hand log keeps it, and the next hand starts clean.
  t.handle('game:game_ended', {}, snap3(970, 1050, 970));
  assert.strictEqual(t.db.history[0].desync.who, 'Ann');
  const next = replay(three, t.db);
  assert.ok(next.turns.every((y) => !y.error));
  // The recorded hands all match the table at every turn.
  for (const fx of [real, three, sd]) assert.ok(!replay(fx).t.hand.desync);
});

test('safety net: a missed fold is taken from the table, a missed board card stops advice', () => {
  // Bob's flop fold is lost; the table shows him folded at hero's turn.
  const fold = three.slice(0, -2);
  fold.push({ ev: 'game:player_turn_started', data: { playerID: 1 }, snap: snap3(970, 970, 970, { b: 'folded' }) });
  const x = replay(fold).turns[1];
  assert.ok(!x.error, x.error);
  assert.deepStrictEqual(x.input.opponents.map((o) => o.name), ['Ann']);
  // The flop's third card is lost: two cards on the flop is no board to advise on.
  const card = three.map((m) => (m.ev === 'game:cards_deal_to_stack' ? Object.assign({}, m, { data: m.data.slice(0, 2) }) : m));
  assert.strictEqual(replay(card).turns[1].error, 'Waiting for the board.');
  // The flop never starts (stage_began lost) but its cards come: last street's bets would stay.
  const stage = three.filter((m) => !(m.ev === 'game:stage_began' && m.data.stageType === 'flop'));
  assert.strictEqual(replay(stage).turns[1].error, 'Waiting for the board.');
});

// Hero opened to 3bb and faces a 3-bet to 12bb heads-up: hero's 4-bets to 26.5bb, 36.5bb and 51bb.
const fourBetSpot = (extra) => E.analyzeSync(Object.assign({
  hero: [48, 49], board: [], pot: 31, toCall: 18, stack: 294, bigBlind: 2, inPosition: true, tableStyle: 'typical',
  heroActions: { pre: 'raise' }, heroSizes: {}, heroPfAggressor: false, heroPosition: 'late', heroCommitted: 6, heroBet: 6,
  opponents: [{ name: 'V', tally: {}, actions: { pre: '3bet' }, sizes: {}, pfAggressor: true, position: 'blinds', committed: 24, stack: 276, bet: 24, heroIP: true }],
  iterations: 2000, mix: false, seed: 1,
}, extra)).scenarios.filter((s) => s.kind === 'raise').sort((a, b) => a.amount - b.amount).map((s) => s.opp[0]);

test('big preflop re-raises: friends fold to raises above 30bb (bigCliff), old size-blind floor without it', () => {
  // pfCommit off: the 3-bettor has 12bb in, a quarter of a 4-bet to 51bb, which lifts the cliff (tested below).
  const on = fourBetSpot({ pfRaisedRead: false, pfCommit: false }), off = fourBetSpot({ bigCliff: false, pfRaisedRead: false, pfCommit: false });
  assert.ok(on.length >= 3, 'three 4-bet sizes');
  near(on[0].cont, off[0].cont); // to 26.5bb: no change
  assert.ok(off[2].cont > 0.7 && Math.abs(off[2].cont - off[0].cont) < 1e-9, 'without the cliff a 51bb 4-bet is called like a 26.5bb one');
  assert.ok(on[1].cont < off[1].cont - 0.1 && on[2].cont < on[1].cont, `${on.map((o) => o.cont.toFixed(2))}`);
  assert.ok(on[2].cont >= 0.25 * off[2].cont - 1e-9, 'the fade stops at a quarter of the floor');
});

test('raisers facing a re-raise to 30bb or less answer with their foldTo3bet / fourBet reads (pfRaisedRead false: old rule)', () => {
  // pfReraiserRead false: the opener's rule (the step at 30bb). V here 3-bet, so by default it keeps the read at every
  // size (next test).
  const R = { pfCommit: false, pfReraiserRead: false };
  const on = fourBetSpot(R), off = fourBetSpot(Object.assign({ pfRaisedRead: false }, R));
  assert.ok(on[0].cont > 0.8 && on[0].reraise > 0.4, `cont ${on[0].cont} reraise ${on[0].reraise}`); // home prior: fold 13%, re-raise 50%
  assert.ok(off[0].reraise < 0.2);
  near(on[1].cont, off[1].cont); near(on[2].cont, off[2].cont); // bigger re-raises keep the old rule
  // pfRaisedReadBB 45 (v1.8.17, off by default): from 30bb the read fades into the old rule by 45bb, so 36.5bb is in
  // between and 51bb keeps the old rule.
  const fade = fourBetSpot(Object.assign({ pfRaisedReadBB: 45 }, R)), w = (45 - 36.5) / 15;
  near(fade[0].cont, on[0].cont);
  near(fade[1].cont, w * on[0].cont + (1 - w) * off[1].cont); near(fade[1].reraise, w * on[0].reraise + (1 - w) * off[1].reraise);
  near(fade[2].cont, off[2].cont);
});

test('re-raisers facing a re-raise above 30bb keep their foldTo3bet / fourBet read; openers keep the step (v1.8.49)', () => {
  // 27 Nov: friends who had 3-bet folded 1 of 9 times to re-raises above 30bb, openers 8 of 11 above 45bb. V 3-bet here;
  // hero's 4-bets go to 26.5, 36.5 and 51bb.
  const on = fourBetSpot({ pfCommit: false }), off = fourBetSpot({ pfCommit: false, pfReraiserRead: false });
  near(on[0].cont, off[0].cont); near(on[0].reraise, off[0].reraise); // up to 30bb: the same read either way
  near(on[1].cont, on[0].cont); near(on[2].cont, on[0].cont); near(on[2].reraise, on[0].reraise);
  assert.ok(off[2].cont < on[2].cont - 0.3, `51bb: ${off[2].cont.toFixed(2)} (old rule) vs ${on[2].cont.toFixed(2)}`);
  // The same spot with V as the opener ('raise'): the switch changes nothing.
  const V = { name: 'V', tally: {}, actions: { pre: 'raise' }, sizes: {}, pfAggressor: true, position: 'blinds', committed: 24, stack: 276, bet: 24, heroIP: true };
  const oOn = fourBetSpot({ pfCommit: false, opponents: [V] }), oOff = fourBetSpot({ pfCommit: false, pfReraiserRead: false, opponents: [V] });
  for (let i = 0; i < 3; i++) { near(oOn[i].cont, oOff[i].cont); near(oOn[i].reraise, oOff[i].reraise); }
  assert.ok(oOn[2].cont < oOn[0].cont - 0.3, 'an opener facing 51bb keeps the cliff');
});

test('27 Nov #66: K9o no longer 4-bets 75.5bb into a 3-bettor; near-tie all-ins skip raises that leave little behind (v1.8.49)', () => {
  // V (a friend who calls nearly every 4-bet after 3-betting) 3-bet hero's 6bb open to 18bb, effective 89.5bb.
  const { input } = require('./fixtures/real-4bet-reraiser.json');
  const run = (x) => E.analyzeSync(Object.assign({}, input, { mix: false, seed: 1, iterations: 4000 }, x));
  const big = (r) => r.scenarios.filter((s) => s.kind === 'raise').sort((a, b) => b.amount - a.amount)[0];
  // The old rule, on the v1.8.69 read of his 3-bet (raiseMix off; with RAISE_MIX his re-raising range is wider and K9o
  // calls even on the old rule).
  const old = run({ pfReraiserRead: false, allinTieLeft: false, raiseMix: false });
  // The old rule: V folds 57% to the 4-bet to 75.5bb, the shove is the pick, and allinTie plays the 4-bet that leaves
  // 28 chips behind into a 302-chip pot instead.
  assert.ok(old.best.kind === 'raise' && old.best.amount === 139 && old.allinTie, `${old.best.kind} ${old.best.amount}`);
  assert.ok(big(old).opp[0].cont < 0.5);
  const tie = run({ pfReraiserRead: false, raiseMix: false });
  assert.ok(tie.best.kind === 'call' && tie.allinTie, 'with allinTieLeft the 4-bet counts as all-in: the call is played');
  const now = run({});
  assert.ok(now.best.kind === 'call' && !now.allinTie, now.best.kind);
  assert.ok(big(now).opp[0].cont > 0.8, 'V keeps the read: ' + big(now).opp[0].cont);
});

test('the re-raiser read is for re-raises made at the table; in-tree re-raises read as opens (pfReraiserTree true: v1.8.49)', () => {
  // 27 Nov #66: V really 3-bet, so v1.8.50 plays it exactly as v1.8.49 (the call).
  const { input } = require('./fixtures/real-4bet-reraiser.json');
  const run = (inp, x) => E.analyzeSync(Object.assign({}, inp, { mix: false, seed: 1, iterations: 4000 }, x));
  const evs = (r) => r.ranked.map((s) => s.kind + ' ' + s.amount + ' ' + s.ev);
  const real = run(input, {}), realTree = run(input, { pfReraiserTree: true });
  assert.deepStrictEqual(evs(real), evs(realTree));
  assert.strictEqual(real.best.kind, 'call');
  // A heads-up open: V's 3-bet happens only inside the preflop solver's tree. By default V answers hero's 4-bet there
  // as an opener (v1.8.48); with pfReraiserTree true as a re-raiser, so AA's open is worth more (its 4-bets get called).
  const open = { hero: [48, 49], board: [], pot: 3, toCall: 1, stack: 299, bigBlind: 2, inPosition: true, tableStyle: 'typical', seats: 2,
    heroActions: {}, heroSizes: {}, heroPosition: 'late', heroCommitted: 1, heroBet: 1,
    opponents: [{ name: 'V', tally: {}, actions: {}, sizes: {}, position: 'blinds', committed: 2, stack: 298, bet: 2, pending: true }] };
  const now = run(open, {}), tree = run(open, { pfReraiserTree: true }), old = run(open, { pfReraiserRead: false });
  assert.ok(tree.best.ev > now.best.ev + 0.5, `AA open ${tree.best.ev.toFixed(2)} vs ${now.best.ev.toFixed(2)}`);
  // Nobody re-raised at the table, so the default plays the open as v1.8.48 did; with the re-raiser read off the
  // switch changes nothing.
  assert.deepStrictEqual(evs(now), evs(old));
  assert.deepStrictEqual(evs(run(open, { pfReraiserRead: false, pfReraiserTree: true })), evs(old));
});

test('pfRaisedReadBB 45: no step in the raiser\'s answer either side of a re-raise to 30bb (default 30: the step)', () => {
  // 1 Nov (#396 in the audit): AKo in the big blind against an open to 4bb and two callers. A re-raise to 29.5bb and one
  // to 30.5bb (pot one chip bigger) were answered 93% / 72% by the opener, and the biggest re-raise's EV fell 8bb.
  const spot = (pot, extra) => E.analyzeSync(Object.assign({
    hero: C('Kc As'), board: [], pot, toCall: 6, stack: 367, bigBlind: 2, inPosition: false, tableStyle: 'typical',
    heroActions: { pre: 'pending' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [
      { name: 'R', tally: {}, actions: { pre: 'raise' }, sizes: { pre: 3, preTo: 4, preBehind: 180.5 }, pfAggressor: true, position: 'early', committed: 8, stack: 361, bet: 8, heroIP: false },
      { name: 'C1', tally: {}, actions: { pre: 'call' }, sizes: {}, position: 'late', committed: 8, stack: 280, bet: 8, heroIP: false },
      { name: 'C2', tally: {}, actions: { pre: 'call' }, sizes: {}, position: 'blinds', committed: 8, stack: 102, bet: 8, heroIP: true }],
    iterations: 1000, preflopIterations: 300, mix: false, seed: 1,
  }, extra)).scenarios.filter((s) => s.kind === 'raise').sort((a, b) => b.amount - a.amount)[0];
  const a = spot(26, { pfRaisedReadBB: 45 }), b = spot(27, { pfRaisedReadBB: 45 });
  assert.ok(a.amount + 2 <= 60 && b.amount + 2 > 60, `raise-to ${a.amount + 2} / ${b.amount + 2} chips`);
  assert.ok(Math.abs(a.opp[0].cont - b.opp[0].cont) < 0.02 && Math.abs(a.opp[0].reraise - b.opp[0].reraise) < 0.03, `${a.opp[0].cont} -> ${b.opp[0].cont}`);
  const s0 = spot(26), s1 = spot(27);
  assert.ok(s0.opp[0].cont - s1.opp[0].cont > 0.1 && s0.opp[0].reraise - s1.opp[0].reraise > 0.3, 'the old step');
});

test('shoveRange: all-in preflop re-raises read as 0.7 x VPIP, not the narrow re-raise range (false: off)', () => {
  // Hero opened to 2.5bb from late position; a loose player (VPIP about 0.6) shoves 40bb from the big blind.
  const loose = { pfFold: 40, pfCall: 40, pfRaise: 40, hands: 120 };
  const spot = (preBehind, extra, pre = '3bet', hero = 'Ah 8d') => E.analyzeSync(Object.assign({
    hero: C(hero), board: [], pot: 86, toCall: 75, stack: 75 + (preBehind ? 2 * preBehind : 0), bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 2.5, preBehind: 37.5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: loose, actions: { pre }, sizes: { pre: 25, preTo: 40, preBehind }, pfAggressor: true, position: 'blinds', committed: 80, stack: 2 * preBehind, bet: 80, heroIP: false }],
    iterations: 3000, mix: false, seed: 1,
  }, extra));
  const on = spot(0), off = spot(0, { shoveRange: false });
  assert.ok(on.equity.share > off.equity.share + 0.04, `A8o vs a 40bb shove: on ${on.equity.share} off ${off.equity.share}`);
  assert.ok(spot(0, { shoveRange: 1 }).equity.share > on.equity.share + 0.01, 'a number sets the share of VPIP');
  // A near all-in (under a tenth of the raise-to behind) reads the same; a re-raise with chips behind keeps the narrow range.
  assert.ok(spot(3).equity.share > spot(3, { shoveRange: false }).equity.share + 0.03, '3bb behind a 40bb raise-to');
  near(spot(20).equity.share, spot(20, { shoveRange: false }).equity.share);
  // Opens (not re-raises) are unchanged.
  near(spot(0, {}, 'raise').equity.share, spot(0, { shoveRange: false }, 'raise').equity.share);
});

test('deepShove by trust ({ byDepth: false }, the rule to v1.9.4): deep all-in re-raises read tighter from 40bb, fully from 100bb, depth capped by the cover', () => {
  // Hero opened to 2.5bb; a loose player (VPIP about 0.6) re-raises all-in to `to` bb. cover: the biggest stack still in
  // that could call it, in bb (sizes.preCover, from the tracker). prior 1: every player's deep shoves read tight.
  const loose = { pfFold: 40, pfCall: 40, pfRaise: 40, hands: 120 };
  const spot = (to, extra, cover, hero = 'Ah 8d', jamShows) => E.analyzeSync(Object.assign({
    hero: C(hero), board: [], pot: 2 * to + 6, toCall: 2 * to - 5, stack: 2 * to - 5, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 2.5, preBehind: to - 2.5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: Object.assign({}, loose, jamShows ? { jamShows } : {}), actions: { pre: '3bet' }, sizes: Object.assign({ pre: 25, preTo: to, preBehind: 0 }, cover != null ? { preCover: cover } : {}), pfAggressor: true, position: 'blinds', committed: 2 * to, stack: 0, bet: 2 * to, heroIP: false }],
    iterations: 3000, mix: false, seed: 1,
  }, extra)).equity.share;
  const trust = (o) => ({ deepShove: Object.assign({ byDepth: false }, o) }), all = trust({ prior: 1 }), none = { deepShove: false };
  const off = spot(150, none), on = spot(150, all), def = spot(150, trust());
  assert.ok(on < off - 0.08, `A8o vs a 150bb shove: on ${on} off ${off}`);
  // Its prior: a player with no shown deep shoves is the tight kind with chance 0.3.
  assert.ok(def < off - 0.01 && def > on + 0.03, `prior 0.3 ${def} between ${on} and ${off}`);
  assert.ok(spot(150, trust({ prior: 1, width: 0.2 })) > on + 0.02, 'an object replaces the numbers');
  // The ramp: nothing at 40bb, part of it at 70bb.
  near(spot(40, all), spot(40, none));
  near(spot(40, trust()), spot(40, none));
  const mid = spot(70, all), midOff = spot(70, none);
  assert.ok(mid < midOff - 0.02 && mid > spot(70, trust({ prior: 1, from: 40, to: 41 })) + 0.01, `70bb: ${midOff} -> ${mid}`);
  // A 150bb shove that only a 30bb stack can call is a 30bb shove.
  near(spot(150, all, 30), spot(150, none, 30));
});

test('deepShove by trust learns per player: shown deep shoves of strong hands tighten the read, weak ones loosen it (prior 0.1)', () => {
  const loose = { pfFold: 40, pfCall: 40, pfRaise: 40, hands: 120 };
  const spot = (jamShows, extra) => E.analyzeSync(Object.assign({
    hero: C('Ah 8d'), board: [], pot: 306, toCall: 295, stack: 295, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 2.5, preBehind: 147.5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: Object.assign({}, loose, { jamShows }), actions: { pre: '3bet' }, sizes: { pre: 25, preTo: 150, preBehind: 0 }, pfAggressor: true, position: 'blinds', committed: 300, stack: 0, bet: 300, heroIP: false }],
    iterations: 3000, mix: false, seed: 1, deepShove: { byDepth: false, prior: 0.1 },
  }, extra));
  const trust = (r) => r.opponents[0].stats.deepShove.trust;
  near(trust(spot([], { deepShove: { byDepth: false } })), 0.3);
  const strong = [{ cards: ['As', 'Ks'], pre: '3bet', to: 130, cover: 170 }, { cards: ['Jh', 'Js'], pre: '4bet', to: 500, cover: 250 }];
  const weak = [{ cards: ['2c', 'Qd'], pre: '3bet', to: 85, cover: 220 }];
  const none = spot([]), s1 = spot(strong.slice(0, 1)), s2 = spot(strong), w = spot(weak);
  assert.ok(Math.abs(trust(none) - 0.1) < 1e-9, `prior ${trust(none)}`);
  assert.ok(trust(s1) > 0.3 && trust(s2) > trust(s1) + 0.2 && trust(w) < 0.08, `${trust(s1)} ${trust(s2)} ${trust(w)}`);
  const off = spot([], { deepShove: false }).equity.share;
  assert.ok(s2.equity.share < none.equity.share - 0.04 && w.equity.share > s2.equity.share + 0.04 && Math.abs(w.equity.share - off) < 0.02,
    `${off} ${none.equity.share} ${s2.equity.share} ${w.equity.share}`);
  // Shows under `low` (20bb) say nothing; from 20bb they count (v1.8.30). { low: false }: only past `from` (v1.8.29).
  const ak30 = [{ cards: ['As', 'Ks'], pre: '3bet', to: 30, cover: 200 }];
  near(trust(spot([{ cards: ['As', 'Ks'], pre: '3bet', to: 15, cover: 200 }])), trust(none));
  assert.ok(trust(spot(ak30)) > trust(none) + 0.15, `30bb AKs: ${trust(spot(ak30))}`);
  near(trust(spot(ak30, { deepShove: { byDepth: false, prior: 0.1, low: false } })), trust(none));
});

test('deepShove by trust from 20bb (v1.8.30): a player whose own shows lift the trust reads tight at any depth from 20bb', () => {
  // Mark at #21 (6 Nov): hero opens QJo, a 0.65-VPIP player re-raises all-in to 47.5bb after three shown deep shoves of
  // top hands. The depth ramp alone (nothing at 40bb, full at 100bb) gave the tight read an eighth of the range.
  const loose = { pfFold: 35, pfCall: 45, pfRaise: 40, hands: 120 };
  const mark = [{ cards: ['As', 'Ks'], pre: '3bet', to: 130.5, cover: 169.5 }, { cards: ['Jh', 'Js'], pre: '4bet', to: 513, cover: 258.5 },
    { cards: ['Jc', 'Ac'], pre: '3bet', to: 692, cover: 230.5 }];
  const spot = (to, jamShows, extra) => E.analyzeSync(Object.assign({
    hero: C('Qs Jd'), board: [], pot: to + 11, toCall: to - 5, stack: to - 5, bigBlind: 1, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 5, preBehind: to - 5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: Object.assign({}, loose, { jamShows }), actions: { pre: '3bet' }, sizes: { pre: 9, preTo: to, preBehind: 0, preCover: 113.5 }, pfAggressor: true, position: 'blinds', committed: to, stack: 0, bet: to, heroIP: false }],
    iterations: 3000, mix: false, seed: 1, deepShove: { byDepth: false },
  }, extra));
  const old = { deepShove: { byDepth: false, low: false } };
  const eq = (r) => r.equity.share;
  const on = spot(47.5, mark), was = spot(47.5, mark, old);
  assert.ok(on.opponents[0].stats.deepShove.trust > 0.95, `trust ${on.opponents[0].stats.deepShove.trust}`);
  assert.ok(eq(on) < eq(was) - 0.06, `47.5bb: ${eq(was)} -> ${eq(on)}`);
  assert.strictEqual(was.best.kind, 'allin');
  assert.strictEqual(on.best.kind, 'fold');
  // From 20bb, not under it.
  assert.ok(eq(spot(25, mark)) < eq(spot(25, mark, old)) - 0.05, '25bb');
  assert.strictEqual(eq(spot(18, mark)), eq(spot(18, mark, old)));
  // No shows: exactly the v1.8.29 read at every depth.
  for (const to of [18, 30, 47.5, 70, 150]) assert.strictEqual(eq(spot(to, [])), eq(spot(to, [], old)), `${to}bb, no shows`);
  // Shows that say wider than the group keep the ramp: nothing under 40bb.
  const wide = [{ cards: ['2c', 'Qd'], pre: '3bet', to: 84.5, cover: 222.5 }, { cards: ['Qh', '6d'], pre: '3bet', to: 25, cover: 292 }];
  assert.ok(spot(30, wide).opponents[0].stats.deepShove.trust < 0.3);
  assert.strictEqual(eq(spot(30, wide)), eq(spot(30, [])));
});

test('deepShove (on, by depth since v1.9.5): the tight kind grows with the depth of the all-in, and each show counts at its own depth', () => {
  const loose = { pfFold: 40, pfCall: 40, pfRaise: 40, hands: 120 };
  const spot = (to, jamShows, extra, cover) => E.analyzeSync(Object.assign({
    hero: C('Ah 8d'), board: [], pot: 2 * to + 6, toCall: 2 * to - 5, stack: 2 * to - 5, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 2.5, preBehind: to - 2.5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: Object.assign({}, loose, { jamShows }), actions: { pre: '3bet' }, sizes: Object.assign({ pre: 25, preTo: to, preBehind: 0 }, cover != null ? { preCover: cover } : {}), pfAggressor: true, position: 'blinds', committed: 2 * to, stack: 0, bet: 2 * to, heroIP: false }],
    iterations: 3000, mix: false, seed: 1,
  }, extra));
  const eq = (r) => r.equity.share, usual = { deepShove: false }, trust = { deepShove: { byDepth: false } };
  for (const on of [true, { byDepth: true }, {}]) near(eq(spot(150, [], { deepShove: on })), eq(spot(150, [])));
  // Off is the rule by trust, and its settings in the results are v1.9.4's (no byDepth, no own).
  near(eq(spot(150, [], trust)), eq(spot(150, [], { deepShove: { byDepth: null } })));
  assert.deepStrictEqual(Object.keys(spot(150, [], trust).opponents[0].stats.deepShove).sort(), ['from', 'low', 'prior', 'to', 'trust', 'width']);
  // The group's curve: nothing at 20bb, a sixth at 40bb, half at 60bb, most of it from 100bb on; the depth is capped by the biggest stack still in.
  const D = E.DEEP_SHOVE_DEPTH, share = (d) => E.deepShoveShare(d, D);
  assert.ok(share(20) < 0.03 && share(40) > 0.1 && share(40) < 0.25 && share(60) > 0.4 && share(60) < 0.62 && share(100) > 0.75 && share(150) > 0.82 && share(1000) <= D.top, [20, 40, 60, 100, 150, 1000].map(share).join(' '));
  for (const [a, b] of [[20, 40], [40, 60], [60, 100], [100, 150]]) assert.ok(share(b) > share(a) + 0.02, `${a} ${b}`);
  assert.ok(eq(spot(150, [])) < eq(spot(150, [], usual)) - 0.08, `150bb ${eq(spot(150, [], usual))} -> ${eq(spot(150, []))}`);
  assert.ok(Math.abs(eq(spot(20, [])) - eq(spot(20, [], usual))) < 0.012, `20bb ${eq(spot(20, [], usual))} -> ${eq(spot(20, []))}`);
  assert.ok(Math.abs(eq(spot(150, [], null, 20)) - eq(spot(150, [], usual, 20))) < 0.012, 'a 150bb shove that only a 20bb stack can call is a 20bb shove');
  // Six shown short shoves of weak hands: by trust they took the deep read away (0.3 -> about 0); at their own depth they say nothing about 150bb.
  const weak = (to) => ['2c Qd', 'Th 6d', '9s 4s', 'Kc 5d', 'Jh 3c', '8d 7c'].map((h) => ({ cards: h.split(' '), pre: '3bet', to, cover: 220 }));
  const strong = (to) => ['As Ks', 'Jh Js', 'Qc Qd', 'Ad Kc'].map((h) => ({ cards: h.split(' '), pre: '3bet', to, cover: 220 }));
  const own = (shows) => { const st = spot(150, shows).opponents[0].stats; return (d) => E.deepShoveShare(d, st.deepShove.byDepth, st.deepShove.own); };
  assert.ok(spot(150, weak(25), trust).opponents[0].stats.deepShove.trust < 0.02);
  const none = own([]), short = own(weak(25)), deep = own(weak(150)), tight = own(strong(45));
  near(none(150), share(150));
  assert.ok(short(150) > none(150) - 0.03 && short(30) < none(30), `short weak shows: ${none(150)} -> ${short(150)}`);
  assert.ok(deep(150) < 0.55 && deep(80) < 0.45 && own(weak(150).slice(0, 2))(150) < none(150) - 0.08, `deep weak shows: ${none(150)} -> ${deep(150)}`);
  assert.ok(tight(45) > none(45) + 0.2 && tight(150) >= none(150), `strong shows at 45bb: ${none(45)} -> ${tight(45)}`);
  assert.ok(eq(spot(150, weak(25))) < eq(spot(150, weak(25), trust)) - 0.06 && eq(spot(150, weak(150))) > eq(spot(150, weak(25))) + 0.03);
  // An object replaces the numbers.
  assert.ok(E.deepShoveShare(150, Object.assign({}, D, { top: 0.3 })) < 0.35 && eq(spot(150, [], { deepShove: { byDepth: { top: 0.3 } } })) > eq(spot(150, [])) + 0.02);
});

test('allinTie (on, 1bb): an all-in pick gives way to the best option that is not all-in within the margin (false: off)', () => {
  const spot = (extra, stack = 75, hero = 'Ac Kd') => E.analyzeSync(Object.assign({
    hero: C(hero), board: [], pot: 86, toCall: 75, stack, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'raise' }, heroSizes: { pre: 1.5, preTo: 2.5, preBehind: 37.5 }, heroPosition: 'late', heroPfAggressor: false, heroCommitted: 5, heroBet: 5,
    opponents: [{ name: 'V', tally: {}, actions: { pre: '3bet' }, sizes: { pre: 25, preTo: 40, preBehind: 0 }, pfAggressor: true, position: 'blinds', committed: 80, stack: 0, bet: 80, heroIP: false }],
    iterations: 3000, mix: false, seed: 1,
  }, extra));
  const base = spot({ allinTie: false });
  assert.strictEqual(base.best.kind, 'allin', 'AK calls the 40bb shove');
  assert.strictEqual(base.allinTie, null);
  // The call is far ahead of folding: the default 1bb margin keeps it.
  assert.strictEqual(spot({}).best.kind, 'allin');
  assert.strictEqual(spot({ allinTie: true }).best.kind, 'allin');
  // A margin bigger than the gap folds, and says what it gave up (allinTieRisk off: the margin is bigger than the 75 chips
  // the call risks, which allinTieRisk would keep).
  const wide = spot({ allinTie: 1000, allinTieRisk: false });
  assert.strictEqual(wide.best.kind, 'fold');
  assert.strictEqual(wide.allinTie.kind, 'allin');
  near(wide.allinTie.by, base.best.ev);
  // Hero covers the shover: the call is not hero's whole stack, but it ends the betting, so it counts as all-in too.
  const deep = spot({ allinTie: 1000, allinTieRisk: false }, 400);
  assert.notStrictEqual(spot({ allinTie: false }, 400).best.kind, 'fold');
  assert.strictEqual(deep.best.kind, 'fold');
});

test('allinTieRisk (on): an all-in that puts less than the margin at risk keeps its pick (false: the v1.8.61 rule)', () => {
  // 10 Dec #62 style: 1 chip left in the small blind at $2/$3, the call of the last chip is worth about +1 chip.
  const spot = (extra, stack = 1) => E.analyzeSync(Object.assign({
    hero: C('5d 4s'), board: [], pot: 6, toCall: 1, stack, bigBlind: 3, inPosition: false, tableStyle: 'typical',
    heroActions: { pre: '' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [
      { name: 'V', tally: {}, actions: { pre: 'call' }, sizes: {}, position: 'late', committed: 3, stack: 300, bet: 3, heroIP: false },
      { name: 'W', tally: {}, actions: { pre: '' }, sizes: {}, position: 'blinds', committed: 3, stack: 200, bet: 3, heroIP: true },
    ],
    iterations: 3000, mix: false, seed: 1,
  }, extra));
  const old = spot({ allinTieRisk: false });
  assert.strictEqual(old.best.kind, 'fold', 'the old rule folds the +EV call of the last chip');
  assert.ok(old.allinTie && old.allinTie.kind === 'allin' && old.allinTie.by > 0);
  const now = spot({});
  assert.strictEqual(now.best.kind, 'allin', now.best.kind);
  assert.strictEqual(now.allinTie, null);
  assert.ok(now.allinTieKept && now.allinTieKept.kind === 'fold' && now.allinTieKept.small, JSON.stringify(now.allinTieKept));
  assert.strictEqual(now.best.ev, spot({ allinTie: false }).best.ev);
});

test('heroPotTilt: flop-passive opponents read stronger in hero\'s pots from 10bb, full tilt from 25bb (false: off)', () => {
  const spot = (pot, extra, flop) => E.analyzeSync(Object.assign({
    hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d', '4h', '2s'].map(E.parseCard), pot, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: true, tableStyle: 'typical', heroActions: { pre: 'raise', flop: flop ? 'call' : 'bet', turn: 'check', river: '' }, heroSizes: {},
    heroPosition: 'late', heroPfAggressor: true, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: flop || 'call', turn: 'check', river: 'check' },
      sizes: {}, position: 'blinds', committed: pot / 2, stack: 300 - pot / 2, bet: 0, heroIP: true }],
    iterations: 4000, chipTilt: false, mix: false, seed: 1,
  }, extra)).equity.share;
  near(spot(16, { heroPotTilt: 0.3 }), spot(16, { heroPotTilt: false })); // 8bb: below the ramp
  const on = spot(60, { heroPotTilt: 0.3 }), off = spot(60, { heroPotTilt: false }), more = spot(60, { heroPotTilt: 0.5 });
  assert.ok(on < off - 0.05 && more < on - 0.02, `30bb pot: on ${on} off ${off} 0.5 ${more}`);
  near(spot(60, {}), off); // the default learns from a prior of 0: no shows from the tracker, no tilt
  // They bet the flop: no tilt (those lines are on target in the logs).
  near(spot(60, { heroPotTilt: 0.3 }, 'bet'), spot(60, { heroPotTilt: false }, 'bet'));
  // street 4: turn and river only (this river spot keeps its tilt; a flop spot loses it).
  near(spot(60, { heroPotTilt: { street: 4, tilt: 0.3, learn: false } }), on);
  const flop = (extra) => E.analyzeSync(Object.assign({ hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d'].map(E.parseCard),
    pot: 60, toCall: 0, stack: 300, bigBlind: 2, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: '' }, bet: 0 }],
    iterations: 500, mix: false, seed: 1 }, extra)).heroPot.ramp;
  assert.strictEqual(flop({}), 1);
  assert.strictEqual(flop({ heroPotTilt: { street: 4 } }), 0);
});

test('riverMadeCall: made hands call hero\'s river bets, so bluffs into a strong range lose their folds (false: off)', () => {
  // A player who check-called the flop and the turn: most of their range has a pair or better by the river.
  const spot = (hero, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'bet' }, riverIterations: 300 }, extra));
  const pot = (r) => r.ranked.find((s) => s.kind === 'bet' && s.amount === 200) || r.ranked.find((s) => s.kind === 'bet' || s.kind === 'allin');
  const on = E.analyzeSync(spot('Qs Js')), off = E.analyzeSync(spot('Qs Js', { riverMadeCall: false }));
  assert.ok(pot(off).foldP > pot(on).foldP + 0.1, `fold ${pot(off).foldP} -> ${pot(on).foldP}`);
  assert.ok(pot(on).ev < pot(off).ev - 0.05 * 200, `bluff EV ${pot(off).ev} -> ${pot(on).ev}`);
  // A bar no hand reaches (nothing counts as made) is the read as before.
  const strict = E.analyzeSync(spot('Qs Js', { riverMadeCall: 2 }));
  assert.ok(Math.abs(pot(strict).foldP - pot(off).foldP) < 1e-9 && Math.abs(pot(strict).ev - pot(off).ev) < 1e-9);
  // Value: the same made hands pay off, so a strong hand's bet is worth more.
  const vOn = E.analyzeSync(spot('Ah Ad')), vOff = E.analyzeSync(spot('Ah Ad', { riverMadeCall: false }));
  assert.ok(pot(vOn).ev > pot(vOff).ev, `value ${pot(vOff).ev} -> ${pot(vOn).ev}`);
  // Facing a bet (hero's raise is a raise, not a bet): the made-hand floor does not apply to the raised bettor.
  const facing = (extra) => E.analyzeSync(riverSpot('Qs Js', Object.assign({ seed: 5, heroPotTilt: false }, extra)));
  const rOn = facing().ranked.find((s) => s.kind === 'raise' || s.kind === 'allin'), rOff = facing({ riverMadeCall: false }).ranked.find((s) => s.kind === 'raise' || s.kind === 'allin');
  assert.ok(Math.abs(rOn.foldP - rOff.foldP) < 1e-9, `${rOn.foldP} ${rOff.foldP}`);
});

test('overbetTilt: river bets and raises of 3x pot or more read stronger, not other streets or sizes (false: off)', () => {
  // 4 Nov #382: sevens and fives on a paired board facing a 21x-pot river bet (the tracker caps sizes at 3).
  const spot = (size, extra, street = 5) => E.analyzeSync(Object.assign({
    hero: C('Qc 7h'), board: C(street === 5 ? 'Jh 5s 7s 3d 5h' : 'Jh 5s 7s 3d'), pot: 132, toCall: 126, stack: 420, bigBlind: 2, inPosition: false,
    tableStyle: 'typical', heroActions: { pre: 'check', flop: 'check', turn: 'check', river: street === 5 ? 'check' : '' }, heroSizes: {},
    heroPosition: 'blinds', heroPfAggressor: false, heroPotTilt: false, checkBetTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'check', turn: street === 5 ? 'check' : 'bet', river: street === 5 ? 'bet' : '' },
      sizes: street === 5 ? { river: size } : { turn: size }, position: 'early', committed: 64, stack: 293, bet: 126 }],
    iterations: 4000, riverIterations: 200, chipTilt: false, mix: false, seed: 1,
  }, extra));
  const on = spot(3), off = spot(3, { overbetTilt: false });
  assert.ok(on.equity.share < off.equity.share - 0.05, `3x: on ${on.equity.share} off ${off.equity.share}`);
  assert.ok(spot(3, { overbetTilt: 0.5 }).equity.share < on.equity.share - 0.02);
  near(spot(2, {}).equity.share, spot(2, { overbetTilt: false }).equity.share); // 2x pot: no tilt
  near(spot(3, {}, 4).equity.share, spot(3, { overbetTilt: false }, 4).equity.share); // a turn overbet: no tilt
  // It doesn't stack on the hero-pot tilt: the larger of the two applies.
  near(spot(3, { heroPotTilt: 0.2 }).equity.share, on.equity.share);
  near(spot(3, { heroPotTilt: 0.5 }).equity.share, spot(3, { heroPotTilt: 0.5, overbetTilt: false }).equity.share);
});

test('riverRaiseTilt: river raises of any size read stronger, river bets do not; no stacking on the overbet tilt (false: off)', () => {
  // 31 Oct #126: AK on Tc Td 8s 2s Kd, hero bets 12 into 25 and MaPokerrk check-raises to 49 (he had KcTh).
  const spot = (riverAct, size, extra, heroRiver = 'bet') => E.analyzeSync(Object.assign({
    hero: C('Kh Ac'), board: C('Tc Td 8s 2s Kd'), pot: 74, toCall: 37, stack: 300, bigBlind: 2, inPosition: true,
    tableStyle: 'typical', heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: heroRiver }, heroSizes: {},
    heroPosition: 'late', heroPfAggressor: true, heroPotTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: riverAct },
      sizes: { river: size }, position: 'blinds', committed: 61, stack: 250, bet: 49 }],
    iterations: 4000, riverIterations: 200, chipTilt: false, mix: false, seed: 1,
  }, extra));
  const on = spot('checkraise', 1.2), off = spot('checkraise', 1.2, { riverRaiseTilt: false });
  assert.ok(on.equity.share < off.equity.share - 0.03, `check-raise: on ${on.equity.share} off ${off.equity.share}`);
  assert.ok(spot('checkraise', 1.2, { riverRaiseTilt: 0.5 }).equity.share < on.equity.share - 0.01);
  near(spot('raise', 0.5).equity.share, spot('raise', 0.5, { overbetTilt: false }).equity.share); // a small raise: this tilt, not the overbet one
  assert.ok(spot('raise', 0.5).equity.share < spot('raise', 0.5, { riverRaiseTilt: false }).equity.share - 0.03);
  // A river bet (hero checked to them): no tilt.
  near(spot('bet', 1.2, {}, 'check').equity.share, spot('bet', 1.2, { riverRaiseTilt: false }, 'check').equity.share);
  // A 3x+ raise gets 0.3 from either tilt, once.
  near(spot('checkraise', 3).equity.share, spot('checkraise', 3, { riverRaiseTilt: false }).equity.share);
  near(spot('checkraise', 3).equity.share, spot('checkraise', 3, { overbetTilt: false }).equity.share);
});

test('chipTilt (v1.8.40): ranges read stronger with the chips a player has put in, from 15bb after the flop (false: off)', () => {
  // Second pair facing a river bet into hero's check; only the opponent's chips in move. checkBetTilt off unless asked.
  const spot = (committed, extra) => E.analyzeSync(riverSpot('Kh Jd', Object.assign({ seed: 3, checkBetTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 0.6 }, committed, stack: 1000 - committed }],
  }, extra)));
  const share = (r) => r.equity.share;
  const off = (committed, extra) => share(spot(committed, Object.assign({ chipTilt: false }, extra)));
  const small = spot(140), big = spot(600), huge = spot(900);
  near(share(small), off(140)); // 14bb in: below the start
  assert.ok(share(big) < off(600) - 0.02, `60bb: on ${share(big)} off ${off(600)}`);
  assert.ok(share(huge) < share(big) - 0.01, `90bb ${share(huge)} vs 60bb ${share(big)}`);
  assert.ok(share(spot(600, { chipTilt: 0.3 })) < share(big) - 0.01, 'a number sets the slope');
  const c = big.opponents[0].stats.chipTilt;
  assert.ok(c && c.put === 60 && c.slope === E.CHIP_TILT.slope && c.n === 0 && Math.abs(c.tilt - 0.14 * Math.log(4)) < 1e-3, JSON.stringify(c));
  // It replaces the hero-pot tilt (and the overbet and river-raise tilts): a fixed hero-pot tilt only counts with it off.
  near(share(spot(600, { heroPotTilt: 0.5 })), share(big));
  assert.ok(off(600, { heroPotTilt: 0.5 }) < off(600) - 0.02);
  assert.ok(!big.opponents[0].stats.tiltHero && !big.opponents[0].stats.tiltRaise && !big.opponents[0].stats.tiltOver);
  // The check-bet tilt (a bet into hero's river check) stays and adds to it.
  const cb = (committed, extra) => share(spot(committed, Object.assign({ checkBetTilt: undefined }, extra)));
  assert.ok(cb(140) < share(small) - 0.05, `14bb: check-bet tilt ${cb(140)} vs none ${share(small)}`);
  assert.ok(cb(600) < share(big) - 0.02 && cb(600) < cb(600, { chipTilt: false }) - 0.01, `60bb: both ${cb(600)}, chips ${share(big)}, check-bet ${cb(600, { chipTilt: false })}`);
  // Preflop: nothing.
  const pf = E.analyzeSync({ hero: C('Ah Kd'), board: [], pot: 600, toCall: 300, stack: 1000, bigBlind: 10, mix: false, seed: 1, iterations: 500,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise' }, committed: 400, stack: 600, bet: 400 }] });
  assert.ok(!pf.opponents[0].stats.chipTilt);
});

test('chipSlope: the group slope without shows; a player\'s own big-pot shows move it a little (own 0: the group slope)', () => {
  const cfg = E.CHIP_TILT;
  assert.deepStrictEqual(E.chipSlope([], {}, cfg), { slope: cfg.slope, n: 0 });
  assert.deepStrictEqual(E.chipSlope(undefined, {}, cfg), { slope: cfg.slope, n: 0 });
  // Shows whose likelihood peaks at a total tilt of 0 (weak for their chips) or 0.75 (strong), with 60bb in.
  const show = (peak, put = 60, extra) => Object.assign({ hp: { in: true, put }, actions: { river: 'call' },
    fit: { v: E.FIT_VERSION, tl: E.TILTS.map((x) => -4 * (x - peak) * (x - peak)) } }, extra);
  const weak = Array.from({ length: 40 }, () => show(0)), strong = Array.from({ length: 40 }, () => show(0.75));
  const w = E.chipSlope(weak, {}, cfg), s = E.chipSlope(strong, {}, cfg);
  assert.ok(w.n === 40 && w.slope < cfg.slope - 0.01, 'weak: ' + JSON.stringify(w));
  assert.ok(s.slope > cfg.slope + 0.01, 'strong: ' + JSON.stringify(s));
  assert.strictEqual(E.chipSlope(weak.map((x) => show(0, 10)), {}, cfg).n, 0, 'under 15bb in: not counted');
  assert.strictEqual(E.chipSlope(weak.map((x) => Object.assign({}, x, { actions: { river: 'fold' } })), {}, cfg).n, 0, 'folded hands');
  assert.strictEqual(E.chipSlope(weak.map((x) => Object.assign({}, x, { sd: false })), {}, cfg).n, 0, 'shown after everyone folded');
  assert.strictEqual(E.chipSlope(weak.map((x) => Object.assign({}, x, { sd: false })), {}, Object.assign({}, cfg, { sd: false })).n, 40);
  assert.deepStrictEqual(E.chipSlope(weak, {}, Object.assign({}, cfg, { own: 0 })), { slope: cfg.slope, n: 0 });
  // The player's learned line tilt is the base the slope is measured on: a strong base leaves less for the chips.
  assert.ok(E.chipSlope(strong, { tiltPas: 0.3 }, cfg).slope < s.slope);
});

test('bigRaiseRange: an open to 30bb+ that keeps chips behind reads as the top 12%, not shoves or re-raises (false: off)', () => {
  // 4 Nov #390: A9s in the big blind against a 131bb open with 124bb behind. A wide raiser (pfr ~33%).
  const wide = { pfFold: 40, pfCall: 40, pfRaise: 40, hands: 120 };
  const spot = (sizes, extra, pre = 'raise') => E.analyzeSync(Object.assign({
    hero: C('Ah 9h'), board: [], pot: 265, toCall: 260, stack: 493, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'pending' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [{ name: 'V', tally: wide, actions: { pre }, sizes, pfAggressor: true, position: 'early', committed: 262, stack: 248, bet: 262, heroIP: true }],
    iterations: 3000, mix: false, seed: 1,
  }, extra));
  const big = { pre: 130, preTo: 131, preBehind: 124 };
  const on = spot(big), off = spot(big, { bigRaiseRange: false });
  assert.ok(on.equity.share < off.equity.share - 0.04, `on ${on.equity.share} off ${off.equity.share}`);
  assert.ok(spot(big, { bigRaiseRange: 0.05 }).equity.share < on.equity.share - 0.02, 'a number sets the width');
  // Under a quarter of the raise-to behind (a near shove), under 30bb, or no size from the tracker: the usual range.
  near(spot({ pre: 130, preTo: 131, preBehind: 20 }).equity.share, spot({ pre: 130, preTo: 131, preBehind: 20 }, { bigRaiseRange: false }).equity.share);
  near(spot({ pre: 24, preTo: 25, preBehind: 124 }).equity.share, spot({ pre: 24, preTo: 25, preBehind: 124 }, { bigRaiseRange: false }).equity.share);
  near(spot({ pre: 130 }).equity.share, spot({ pre: 130 }, { bigRaiseRange: false }).equity.share);
  // Re-raises read narrow already: unchanged.
  near(spot(big, {}, '3bet').equity.share, spot(big, { bigRaiseRange: false }, '3bet').equity.share);
});

test('pfCommitCall: a preflop raiser or caller with a third of their stack in calls hero\'s shove (false: old rule)', () => {
  const spot = (committed, stack, extra) => E.analyzeSync(Object.assign({
    hero: C('Ah 9h'), board: [], pot: committed + 3, toCall: committed - 2, stack: 493, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'pending' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise' }, sizes: { pre: committed / 2 - 1 }, pfAggressor: true, position: 'early', committed, stack, bet: committed, heroIP: true }],
    iterations: 1000, mix: false, seed: 1, bigRaiseRange: false,
  }, extra)).scenarios.filter((s) => s.kind === 'allin' || s.kind === 'raise').sort((a, b) => b.amount - a.amount)[0].opp[0].cont;
  assert.ok(spot(262, 248) >= 0.95, 'half the stack in: calls');
  assert.ok(spot(262, 248, { pfCommitCall: false }) < 0.9, 'old rule folds some');
  assert.ok(spot(60, 450) < 0.9, 'an eighth of the stack in: the usual rule (its biggest raise)');
  // Callers too (v1.8.16): 1 Nov, Jagger called a 32bb open with 92bb.
  const caller = (committed, stack, extra) => E.analyzeSync(Object.assign({
    hero: C('As Jd'), board: [], pot: 131, toCall: 62, stack: 502, bigBlind: 2, inPosition: false, tableStyle: 'typical',
    heroActions: { pre: 'pending' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [
      { name: 'R', tally: {}, actions: { pre: 'raise' }, sizes: { pre: 31 }, pfAggressor: true, position: 'late', committed: 64, stack: 998, bet: 64, heroIP: true },
      { name: 'K', tally: {}, actions: { pre: 'call' }, sizes: {}, position: 'late', committed, stack, bet: committed, heroIP: true }],
    iterations: 1000, mix: false, seed: 1, bigRaiseRange: false,
  }, extra)).scenarios.filter((s) => s.kind === 'allin' || s.kind === 'raise').sort((a, b) => b.amount - a.amount)[0].opp[1].cont;
  assert.ok(caller(64, 120) >= 0.95, 'a caller with a third of the stack in calls');
  assert.ok(caller(64, 120, { pfCommitCall: false }) < 0.9);
  assert.ok(caller(64, 900) < 0.9, 'a deep caller: the usual rule');
});

test('pfCommitRamp: between a fifth and a third of the stack in, the call rate ramps up to the committed one (false: the old step)', () => {
  const spot = (committed, stack, extra) => E.analyzeSync(Object.assign({
    hero: C('Ah 9h'), board: [], pot: committed + 3, toCall: committed - 2, stack: 493, bigBlind: 2, inPosition: true, tableStyle: 'typical',
    heroActions: { pre: 'pending' }, heroSizes: {}, heroPosition: 'blinds', heroPfAggressor: false, heroCommitted: 2, heroBet: 2,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise' }, sizes: { pre: committed / 2 - 1 }, pfAggressor: true, position: 'early', committed, stack, bet: committed, heroIP: true }],
    iterations: 1000, mix: false, seed: 1, bigRaiseRange: false,
  }, extra)).scenarios.filter((s) => s.kind === 'allin' || s.kind === 'raise').sort((a, b) => b.amount - a.amount)[0].opp[0].cont;
  // A quarter in: above the old rule, below a committed player's call.
  const q = spot(120, 360), qOld = spot(120, 360, { pfCommitRamp: false });
  assert.ok(q > qOld + 0.1 && q < 0.95, `quarter ${q} old ${qOld}`);
  // Just under a third: nearly the committed rate, where the old rule jumped from qOld-like to 0.97.
  const t = spot(120, 250), tOld = spot(120, 250, { pfCommitRamp: false });
  assert.ok(t > 0.9 && t < 0.97 && tOld < 0.9, `third ${t} old ${tOld}`);
  // Under a fifth, or a third and more: as before.
  near(spot(60, 450), spot(60, 450, { pfCommitRamp: false }));
  near(spot(262, 248), spot(262, 248, { pfCommitRamp: false }));
});

test('heroPotTilt: learned from the table\'s shows in hero\'s pots, on top of the tilt that fits the rest', () => {
  const run = (hps) => E.analyzeSync({
    hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d', '4h', '2s'].map(E.parseCard), pot: 60, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: true, tableStyle: 'typical', heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: '' }, heroSizes: {},
    heroPosition: 'late', heroPfAggressor: true, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'check', river: 'check' },
      sizes: {}, position: 'blinds', committed: 30, stack: 270, bet: 0, heroIP: true }],
    iterations: 2000, mix: false, seed: 1, heroPotShows: hps,
  });
  // n shows whose log-likelihood peaks at tilt `peak` (about the curvature of the logs' shows).
  const curve = (n, peak) => E.TILTS.map((t) => -2.5 * n * (t - peak) * (t - peak));
  const tilt = (hps) => run(hps).heroPot.tilt;
  assert.strictEqual(run(undefined).heroPot.tilt, 0); // no shows from the tracker: the prior (0)
  assert.strictEqual(tilt({ hi: null, hiN: 0, ho: curve(30, 0), hoN: 30 }), 0);
  const calibrated = tilt({ hi: curve(60, 0), hiN: 60, ho: curve(60, 0), hoN: 60 });
  assert.ok(calibrated < 0.06, `calibrated table ${calibrated}`); // the bots: learns about 0
  const trap = tilt({ hi: curve(60, 0.3), hiN: 60, ho: curve(60, 0), hoN: 60 });
  assert.ok(trap > 0.25 && trap <= 0.3, `trapping table ${trap}`); // learned from 0, held back a little by the prior
  // Ranges off everywhere by the same amount: not a hero-pot effect.
  const offAll = tilt({ hi: curve(60, -0.15), hiN: 60, ho: curve(60, -0.15), hoN: 60 });
  assert.ok(Math.abs(offAll) < 0.06, `off everywhere ${offAll}`);
  // Weaker in hero's pots than elsewhere: held at 0 by default (min), learned below 0 only with a lower min.
  const weaker = { hi: curve(60, -0.2), hiN: 60, ho: curve(60, 0), hoN: 60 };
  assert.strictEqual(tilt(weaker), 0);
  const below = E.analyzeSync({ hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d', '4h'].map(E.parseCard), pot: 60,
    toCall: 0, stack: 300, bigBlind: 2, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: '' }, bet: 0 }], iterations: 500, mix: false,
    seed: 1, heroPotTilt: { min: -0.3 }, heroPotShows: weaker }).heroPot.tilt;
  assert.ok(below < -0.1, `below 0 with min -0.3: ${below}`);
  const few = tilt({ hi: curve(4, 0.3), hiN: 4, ho: curve(60, 0), hoN: 60 });
  assert.ok(few >= 0.06 && few < 0.2, `four shows ${few}`); // a few shows move it part of the way
  // The prior is an option: a prior of 0.3 with shows that fit no tilt in hero's pots moves only part of the way down.
  assert.ok(E.analyzeSync({ hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d'].map(E.parseCard), pot: 60, toCall: 0, stack: 300,
    bigBlind: 2, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: '' }, bet: 0 }], iterations: 500, mix: false, seed: 1,
    heroPotTilt: { tilt: 0.3 }, heroPotShows: { hi: curve(4, 0), hiN: 4, ho: curve(60, 0), hoN: 60 } }).heroPot.tilt >= 0.12);
  assert.strictEqual(E.analyzeSync(Object.assign({}, { hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d'].map(E.parseCard), pot: 60, toCall: 0,
    stack: 300, bigBlind: 2, inPosition: true, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: '' }, bet: 0 }], iterations: 500, mix: false, seed: 1,
    heroPotTilt: 0.2, heroPotShows: { hi: curve(60, 0), hiN: 60, ho: curve(60, 0), hoN: 60 } })).heroPot.tilt, 0.2); // a number: fixed
});

test('heroPotTilt per player: the table\'s tilt moved by the player\'s own shows in hero\'s pots (own 0: the table\'s)', () => {
  const curve = (n, peak) => E.TILTS.map((t) => -2.5 * n * (t - peak) * (t - peak));
  const show = (peak, extra) => Object.assign({ cards: ['2c', '3d'], board: ['Ks', 'Jc', '7d', '4h', '2s'], actions: { pre: 'call', flop: 'call', turn: 'check', river: 'call' },
    hp: { in: true, put: 30 }, fit: { v: E.FIT_VERSION, tl: curve(1, peak) } }, extra);
  const run = (shows, extra) => E.analyzeSync(Object.assign({
    hero: [E.parseCard('Ah'), E.parseCard('Jd')], board: ['Ks', 'Jc', '7d', '4h', '2s'].map(E.parseCard), pot: 60, toCall: 0, stack: 300, bigBlind: 2,
    inPosition: true, tableStyle: 'typical', heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: '' }, heroSizes: {},
    heroPosition: 'late', heroPfAggressor: true, opponents: [{ name: 'V', tally: { shows }, actions: { pre: 'call', flop: 'call', turn: 'check', river: 'check' },
      sizes: {}, position: 'blinds', committed: 30, stack: 270, bet: 0, heroIP: true }],
    iterations: 2000, chipTilt: false, mix: false, seed: 1, heroPotShows: { hi: curve(60, 0.3), hiN: 60, ho: curve(60, 0), hoN: 60 },
  }, extra)).heroPot;
  const table = run([]);
  assert.ok(table.tilt > 0.25, `table ${table.tilt}`);
  assert.strictEqual(table.own[0].tilt, table.tilt); // no shows of their own: the table's tilt
  assert.strictEqual(table.own[0].n, 0);
  const calm = run(Array.from({ length: 20 }, () => show(0)));
  assert.ok(calm.own[0].tilt < 0.15 && calm.own[0].tilt >= 0, `20 own shows at 0: ${calm.own[0].tilt}`); // moves most of the way down, never below min
  assert.strictEqual(calm.own[0].n, 20);
  const few = run([show(0), show(0)]);
  assert.ok(few.own[0].tilt > calm.own[0].tilt && few.own[0].tilt < table.tilt, `two own shows ${few.own[0].tilt}`);
  // Shows that don't count: hero not in, under 15bb in, a flop bet, folded, stale fit.
  const other = run([show(0, { hp: { in: false, put: 30 } }), show(0, { hp: { in: true, put: 10 } }), show(0, { actions: { pre: 'call', flop: 'bet', turn: 'check', river: 'call' } }),
    show(0, { folded: true }), show(0, { fit: { v: -1, tl: curve(1, 0) } })]);
  assert.strictEqual(other.own[0].n, 0);
  assert.strictEqual(run(Array.from({ length: 20 }, () => show(0)), { heroPotTilt: { own: 0 } }).own[0].tilt, table.tilt); // own 0: v1.8.30's rule
});

// ---------------------------------------------------------------------------
// Linked reads: a friend on a new account id (Jagger, 2 Nov) or a new name
// ---------------------------------------------------------------------------
// The heads-up showdown hand with Vic's account id and name swapped.
const asPlayer = (msgs, id, name) => JSON.parse(JSON.stringify(msgs).replace(/"authUserId":"V"/g, `"authUserId":"${id}"`).replace(/"name":"Vic"/g, `"name":"${name}"`));
const feedAll = (t, msgs) => { for (const m of msgs) { if (m.ev === 'hook:attached') { t.snap = m.snap; continue; } t.handle(m.ev, m.data, m.snap); } };
const handsOf = (tally) => (tally.pfFold || 0) + (tally.pfCall || 0) + (tally.pfRaise || 0);
const sdHand = require(path.join(__dirname, 'fixtures/synth-showdown.json'));
const threeHand = require(path.join(__dirname, 'fixtures/three-hand-150bb.json'));

test('linked reads: same name on a new account id is suggested, and joined only when hero says so', () => {
  const t = new T({ players: {} });
  const asks = [];
  t.on((type, p) => { if (type === 'linkAsk') asks.push(JSON.parse(JSON.stringify(p))); });
  for (let i = 0; i < 3; i++) feedAll(t, asPlayer(sdHand, 'J1', 'Jagger'));
  assert.strictEqual(asks.length, 0);
  let input = null;
  t.on((type, p) => { if (type === 'turn' && p.isHero && !input) input = t.solverInput('typical').input; });
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.strictEqual(asks.length, 1, 'one question');
  assert.deepStrictEqual(Object.keys(asks[0]), ['J2']);
  assert.strictEqual(asks[0].J2.matches[0].id, 'J1');
  near(asks[0].J2.matches[0].hands, handsOf(t.db.players.J1.tally));
  // Nothing joined before the answer: the new id reads as a new player.
  assert.strictEqual(t.canon('J2'), 'J2');
  near(handsOf(input.opponents[0].tally), 0);
  near(handsOf(t.readTally('J2')), 1);
  // "Same player": the read is both ids added up; each id keeps its own counts.
  const old = handsOf(t.db.players.J1.tally);
  assert.ok(t.link('J2', 'J1').ok);
  assert.strictEqual(t.canon('J2'), 'J1');
  assert.deepStrictEqual(t.linkAsks, {});
  near(handsOf(t.db.players.J2.tally), 1);
  near(handsOf(t.readTally('J2')), old + 1);
  assert.strictEqual(t.readTally('J1').shows.length, 4);
  input = null;
  const before = t.db.players.J1.tally.bet;
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.strictEqual(asks.length, 1, 'not asked again once linked');
  near(handsOf(input.opponents[0].tally), (old + 1) * T.DECAY);
  // Both ids' counts decay while the player plays on (once each per hand).
  near(t.db.players.J1.tally.bet, before * T.DECAY);
  assert.strictEqual(t.db.history[t.db.history.length - 1].players.find((x) => !x.hero).accounts, 2);
});

test('linked reads: a player not linked reads exactly as before (the same tally object)', () => {
  const t = new T({ players: {} });
  feedAll(t, sdHand);
  assert.strictEqual(t.readTally('V'), t.db.players.V.tally);
  assert.deepStrictEqual(t.groupOf('V'), ['V']);
});

test('linked reads: "different players" is not asked again', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'J1', 'Jagger'));
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.ok(t.linkAsks.J2);
  t.refuseLink('J2', 'J1');
  assert.ok(!t.linkAsks.J2);
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.ok(!t.linkAsks.J2, 'not suggested again');
  assert.strictEqual(t.canon('J2'), 'J2');
  // Linking by hand still works and overrides the answer.
  assert.ok(t.link('J2', 'J1').ok);
  assert.strictEqual(t.canon('J2'), 'J1');
});

test('linked reads: two ids that played the same hand never link or get suggested', () => {
  const t = new T({ players: {} });
  feedAll(t, threeHand); // Ann (A) and Bob (B) at one table
  const r = t.link('A', 'B');
  assert.ok(!r.ok && /same hand/.test(r.error), r.error);
  assert.strictEqual(t.canon('B'), 'B');
  // Two older reads called Bob who played together: a new Bob gets both offered, and only one can join.
  const t2 = new T({ players: {} });
  feedAll(t2, JSON.parse(JSON.stringify(threeHand).replace(/"name":"Ann"/g, '"name":"Bob"')));
  feedAll(t2, asPlayer(sdHand, 'B9', 'Bob'));
  assert.deepStrictEqual(t2.linkAsks.B9.matches.map((m) => m.id).sort(), ['A', 'B']);
  assert.ok(t2.link('B9', 'A').ok);
  assert.ok(!t2.link('B9', 'B').ok, 'B played with A');
  // A Bob sitting with an older Bob is not that Bob.
  const t3 = new T({ players: {} });
  feedAll(t3, asPlayer(sdHand, 'V1', 'Bob'));
  feedAll(t3, JSON.parse(JSON.stringify(threeHand).replace(/"authUserId":"A"/g, '"authUserId":"V1"').replace(/"name":"Ann"/g, '"name":"Bob"')));
  assert.ok(!(t3.linkAsks && t3.linkAsks.B), 'B sat with V1 (named Bob): no question');
});

test('linked reads: unlinking splits them back with their own counts', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'J1', 'Jagger'));
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.ok(t.link('J2', 'J1').ok);
  assert.ok(t.unlink('J2'));
  assert.deepStrictEqual(t.groupOf('J2'), ['J2']);
  near(handsOf(t.readTally('J2')), 1);
  feedAll(t, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.ok(!(t.linkAsks && t.linkAsks.J2), 'not suggested again after unlinking');
  assert.ok(t.link('J2', 'J1').ok, 'by hand again');
  // A new name and a new id, linked by hand; unlinking the root keeps the rest together.
  feedAll(t, asPlayer(sdHand, 'J3', 'Jag'));
  assert.ok(!(t.linkAsks && t.linkAsks.J3), 'another name: no suggestion');
  assert.ok(t.link('J3', 'J2').ok);
  assert.deepStrictEqual(t.groupOf('J3').sort(), ['J1', 'J2', 'J3']);
  t.unlink('J1');
  assert.deepStrictEqual(t.groupOf('J3').sort(), ['J2', 'J3']);
  assert.deepStrictEqual(t.groupOf('J1'), ['J1']);
  assert.strictEqual(t.readGroups().length, 2);
});

test('linked reads: a name change keeps the read; old names count; generic names and hero never match', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'P1', 'phuketdemon'));
  feedAll(t, asPlayer(sdHand, 'P1', 'Jagger')); // a name change on the same id: same read, no question
  assert.ok(!(t.linkAsks && t.linkAsks.P1));
  near(handsOf(t.readTally('P1')), 1 * T.DECAY + 1);
  assert.deepStrictEqual(t.namesOf('P1'), ['Jagger', 'phuketdemon']);
  feedAll(t, asPlayer(sdHand, 'P2', 'phuketdemon'));
  assert.strictEqual(t.linkAsks.P2.matches[0].id, 'P1', 'a new id under the old name');
  const g = new T({ players: {} });
  feedAll(g, asPlayer(sdHand, 'G1', 'Guest 12'));
  feedAll(g, asPlayer(sdHand, 'G2', 'guest 12'));
  assert.ok(!(g.linkAsks && g.linkAsks.G2));
  const h = new T({ players: {} });
  feedAll(h, asPlayer(sdHand, 'V1', 'Hero'));
  assert.ok(!(h.linkAsks && h.linkAsks.V1));
  assert.ok(!h.link('V1', 'H').ok);
  // linkReads false: no seat notes, no questions.
  const off = new T({ players: {} });
  off.linkReads = false;
  feedAll(off, asPlayer(sdHand, 'J1', 'Jagger'));
  feedAll(off, asPlayer(sdHand, 'J2', 'Jagger'));
  assert.ok(!off.linkAsks && !off.db.seen);
});

test('who is this: a new account is offered the known players not at the table, until answered', () => {
  assert.deepStrictEqual(T.WHO, { hands: 10, minHands: 10, max: 8 });
  const t = new T({ players: {} });
  const whos = [];
  t.on((type, p) => { if (type === 'whoAsk') whos.push(JSON.parse(JSON.stringify(p))); });
  for (let i = 0; i < 12; i++) feedAll(t, asPlayer(sdHand, 'J1', 'Jagger'));
  assert.strictEqual(whos.length, 0, 'nobody known yet while J1 was new');
  for (let i = 0; i < 3; i++) feedAll(t, asPlayer(sdHand, 'D1', 'Dew'));
  assert.deepStrictEqual(t.whoAsks.D1.matches.map((m) => m.id), ['J1']);
  // A new account under a new name: Jagger is offered (Dew has 3 hands, under WHO.minHands); nothing joined yet.
  feedAll(t, asPlayer(sdHand, 'X1', 'Pumpkin'));
  assert.deepStrictEqual(Object.keys(t.whoAsks), ['X1']);
  assert.deepStrictEqual(t.whoAsks.X1.matches.map((m) => m.id), ['J1']);
  assert.ok(!t.linkAsks.X1);
  assert.strictEqual(t.canon('X1'), 'X1');
  // "Someone new": not asked again.
  t.markNew('X1');
  assert.ok(!t.whoAsks.X1);
  feedAll(t, asPlayer(sdHand, 'X1', 'Pumpkin'));
  assert.ok(!t.whoAsks.X1, 'not asked again');
  assert.ok(t.db.newOk.X1);
  // Picking a player links them, and the question goes.
  feedAll(t, asPlayer(sdHand, 'X2', 'Pumpkin2'));
  assert.ok(t.whoAsks.X2);
  assert.ok(t.link('X2', 'J1').ok);
  assert.ok(!t.whoAsks.X2);
  feedAll(t, asPlayer(sdHand, 'X2', 'Pumpkin2'));
  assert.ok(!t.whoAsks.X2, 'linked: not asked');
  // A same-name account gets the "Same player?" question instead.
  feedAll(t, asPlayer(sdHand, 'J9', 'Jagger'));
  assert.ok(t.linkAsks.J9 && !t.whoAsks.J9);
  // Asked only while the account is new (under WHO.hands of its own hands).
  const asked = [];
  for (let i = 0; i < 13; i++) { feedAll(t, asPlayer(sdHand, 'X3', 'Late')); asked.push(!!t.whoAsks.X3); }
  assert.ok(asked[0] && !asked[12], asked.join(','));
  // Players dealt into this hand are not offered; one who is not at the table is.
  const u = new T({ players: {} });
  for (let i = 0; i < 12; i++) feedAll(u, asPlayer(sdHand, 'J1', 'Jagger'));
  for (let i = 0; i < 12; i++) feedAll(u, asPlayer(sdHand, 'K1', 'Kim'));
  // Jagger sits in Ann's seat, a new account in Bob's: Kim is offered, Jagger is not (he is at the table).
  feedAll(u, JSON.parse(JSON.stringify(threeHand).replace(/"authUserId":"A"/g, '"authUserId":"J1"').replace(/"name":"Ann"/g, '"name":"Jagger"')
    .replace(/"authUserId":"B"/g, '"authUserId":"X5"').replace(/"name":"Bob"/g, '"name":"Zed"')));
  assert.deepStrictEqual(u.whoAsks.X5.matches.map((m) => m.id), ['K1']);
  assert.ok(!u.whoAsks.J1);
  // linkReads false: no questions.
  const off = new T({ players: {} });
  off.linkReads = false;
  for (let i = 0; i < 12; i++) feedAll(off, asPlayer(sdHand, 'J1', 'Jagger'));
  feedAll(off, asPlayer(sdHand, 'X1', 'Pumpkin'));
  assert.ok(!off.whoAsks);
});

test('linked reads: seats learned from stored hands', () => {
  const t = new T({ players: {} });
  feedAll(t, threeHand);
  t.finishHand();
  const hist = JSON.parse(JSON.stringify(t.db.history));
  const fresh = new T({ players: JSON.parse(JSON.stringify(t.db.players)) });
  fresh.learnSeats(hist);
  assert.ok(fresh.db.seen.A.met.B && fresh.db.seen.B.met.A && !fresh.db.seen.H, JSON.stringify(fresh.db.seen));
  assert.ok(!fresh.link('A', 'B').ok);
});

test('linked reads: merged tallies add every count and keep the newest shows', () => {
  const a = T.blankTally(), b = T.blankTally();
  a.bet = 2; a.st.flop.bet = 1; a.vs.small.fs = 0.5; a.pred.n = 3; a.shows = [{ n: 1 }, { n: 2 }];
  b.bet = 1.5; b.st.flop.bet = 2; b.tt.call.n = 4; b.shows = Array.from({ length: 80 }, (_, i) => ({ n: 10 + i }));
  const m = T.mergeTallies([a, b]);
  near(m.bet, 3.5); near(m.st.flop.bet, 3); near(m.vs.small.fs, 0.5); near(m.pred.n, 3); near(m.tt.call.n, 4);
  assert.strictEqual(m.shows.length, 80);
  assert.strictEqual(m.shows[0].n, 10);
  assert.strictEqual(a.bet, 2, 'inputs unchanged');
});

test('linked reads (v1.8.46): the newest shows by time, whichever account they are on', () => {
  // a was seen first but holds the newest shows (a friend back on their oldest account, Jagger on 23-24 Nov).
  const a = T.blankTally(), b = T.blankTally();
  a.shows = Array.from({ length: 50 }, (_, i) => ({ n: 'a' + i, at: 1000 + i }));
  b.shows = Array.from({ length: 50 }, (_, i) => ({ n: 'b' + i, at: 10 + i }));
  a.vsRaise = Array.from({ length: 50 }, (_, i) => ({ y: 'f', at: 1000 + i }));
  b.vsRaise = Array.from({ length: 50 }, (_, i) => ({ y: 'c', at: 10 + i }));
  const m = T.mergeTallies([a, b], [1049, 59]);
  assert.strictEqual(m.shows.length, 80);
  assert.deepStrictEqual(m.shows.slice(-50).map((x) => x.n), a.shows.map((x) => x.n), 'every one of the newest account\'s shows');
  assert.strictEqual(m.shows[0].n, 'b20');
  assert.strictEqual(m.vsRaise.length, 60);
  assert.strictEqual(m.vsRaise.filter((x) => x.y === 'f').length, 50);
  // Untagged lists (saved before v1.8.46) line up by when each account was last seen.
  const c = T.blankTally(), d = T.blankTally();
  c.shows = Array.from({ length: 50 }, (_, i) => ({ n: 'c' + i }));
  d.shows = Array.from({ length: 50 }, (_, i) => ({ n: 'd' + i }));
  const m2 = T.mergeTallies([c, d], [5000, 100]);
  assert.deepStrictEqual(m2.shows.slice(-50).map((x) => x.n), c.shows.map((x) => x.n));
  // An untagged show sorts just before the next tagged one of its own list.
  c.shows[49].at = 50;
  const m3 = T.mergeTallies([c, d], [5000, 100]);
  assert.strictEqual(m3.shows[m3.shows.length - 1].n, 'd49', 'd last seen at 100, after c\'s newest show at 50');
  // Through readTally: the group's seen times are passed.
  const t = new T({ players: { A: { name: 'Jag', tally: c }, B: { name: 'Jag2', tally: d } } });
  t.db.seen = { A: { first: 1, last: 5000, names: { Jag: 1 } }, B: { first: 2, last: 100, names: { Jag2: 1 } } };
  delete c.shows[49].at;
  assert.ok(t.link('B', 'A').ok);
  assert.deepStrictEqual(t.readTally('A').shows.slice(-50).map((x) => x.n), c.shows.map((x) => x.n));
});

test('tagShowTimes (v1.8.46): shows and shown all-in re-raises get their hand\'s time from stored hands, once', () => {
  const t = new T({ players: { M: { name: 'Mark', tally: T.blankTally() } } });
  const tl = t.db.players.M.tally;
  tl.shows = [{ cards: ['Kd', 'Qd'], board: ['Kc', '7d', '2s', '9h', '3c'] }, { cards: ['Ah', 'Ad'], board: ['2c', '3c', '4c'] }, { cards: ['5h', '5d'], board: ['Js', 'Td', '8h'] }];
  tl.jamShows = [{ cards: ['Jh', 'Js'], pre: '3bet', to: 30, cover: 200 }];
  const e = (t0, shown, board, log) => ({ t: t0, bigBlind: 2, board, players: [{ name: 'Hero', hero: true, shown: [] }, { name: 'Mark', shown }], log: log || [] });
  const hands = [
    e(100, ['Qd', 'Kd'], ['Kc', '7d', '2s', '9h', '3c']),
    // AA shown on two boards starting 2c 3c 4c: not one match, left alone.
    e(200, ['Ah', 'Ad'], ['2c', '3c', '4c', '5d', '9s']), e(210, ['Ah', 'Ad'], ['2c', '3c', '4c', '6d', '9s']),
    e(300, ['Js', 'Jh'], [], [{ st: 'pre', who: 'Mark', act: '3bet', to: 60, amt: 60 }]),
    e(310, ['Js', 'Jh'], [], [{ st: 'pre', who: 'Mark', act: '3bet', to: 20, amt: 20 }]),
  ];
  assert.strictEqual(t.tagShowTimes(hands), 2);
  assert.deepStrictEqual(tl.shows.map((x) => x.at), [100, undefined, undefined]);
  assert.strictEqual(tl.jamShows[0].at, 300, 'the hand re-raised to the same 30bb');
  assert.strictEqual(t.tagShowTimes(hands), 0, 'already tagged');
});

// ---------------------------------------------------------------------------
// Mark mode (v1.8.56): a tag on Mark's read group, carried into the solver input; parts 1 to 3 on since v1.8.61
// ---------------------------------------------------------------------------
test('Mark mode: the first-start pick tags the read group with one of Mark\'s names and the most hands (100+), once', () => {
  const t = new T({ players: {} });
  const events = [];
  t.on((type, p) => { if (type === 'markMode') events.push(p); });
  for (let i = 0; i < 3; i++) feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  assert.strictEqual(t.markInfo(), null, 'under 100 hands: no pick at the new hands');
  assert.strictEqual(t.profileOf('M1'), null);
  // A bigger group named Marker (another player) is never picked: names match whole.
  for (let i = 0; i < 4; i++) feedAll(t, asPlayer(sdHand, 'K1', 'Marker'));
  const info = t.seedMark({ minHands: 2 });
  assert.ok(info && info.ids.includes('M1'), 'tagged');
  assert.strictEqual(info.by, 'auto');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(t.profileOf('M1'), 'mark');
  assert.strictEqual(t.profileOf('K1'), null);
  // Decided once: no second pick, even when Mark mode is off.
  assert.ok(t.setMarkOn(false));
  assert.strictEqual(t.profileOf('M1'), null, 'off');
  assert.strictEqual(t.seedMark({ minHands: 1 }), null);
  assert.ok(t.setMarkOn(true));
  assert.strictEqual(t.profileOf('M1'), 'mark', 'on again with the same tag');
  // The tag is part of the reads (reads files and the site's backup copy every key but the history).
  assert.ok(T.readsFile(t.db).reads.profiles.mark.ids.M1);
});

test('Mark mode: linking an account to Mark turns it on for it; splitting one off turns it off for that one', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  feedAll(t, asPlayer(sdHand, 'M2', 'Yiu'));
  feedAll(t, asPlayer(sdHand, 'X1', 'Someone'));
  assert.ok(t.setMark('M1').ok);
  assert.strictEqual(t.markInfo().by, 'hand');
  assert.strictEqual(t.profileOf('M2'), null);
  assert.ok(t.link('M2', 'M1').ok, '"Who is this?" or "Same player" answered with Mark');
  assert.strictEqual(t.profileOf('M2'), 'mark');
  assert.ok(t.markProfile().ids.M2, 'the tag follows the group');
  assert.ok(t.unlink('M2'));
  assert.strictEqual(t.profileOf('M2'), null, 'split off: not Mark');
  assert.strictEqual(t.profileOf('M1'), 'mark');
  // Splitting off the account first tagged leaves the rest of his group in Mark mode.
  assert.ok(t.link('M2', 'M1').ok);
  assert.ok(t.unlink('M1'));
  assert.strictEqual(t.profileOf('M1'), null);
  assert.strictEqual(t.profileOf('M2'), 'mark');
  // Moving the tag to someone else; never on hero.
  assert.ok(t.setMark('X1').ok);
  assert.strictEqual(t.profileOf('M2'), null);
  assert.strictEqual(t.profileOf('X1'), 'mark');
  assert.ok(/That's you/.test(t.setMark('H').error), "hero's own account");
});

test('Mark mode: the solver input and the hand log name Mark\'s profile; other players and Mark mode off carry none', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  t.setMark('M1');
  let input = null;
  t.on((type, p) => { if (type === 'turn' && p.isHero && !input) input = t.solverInput('typical').input; });
  feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  assert.strictEqual(input.opponents[0].profile, 'mark');
  assert.strictEqual(t.db.history[t.db.history.length - 1].players.find((x) => !x.hero).markMode, true);
  t.setMarkOn(false);
  input = null;
  feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  assert.strictEqual(input.opponents[0].profile, undefined);
  assert.strictEqual(t.db.history[t.db.history.length - 1].players.find((x) => !x.hero).markMode, undefined);
  input = null;
  feedAll(t, asPlayer(sdHand, 'X1', 'Someone'));
  assert.strictEqual(input.opponents[0].profile, undefined);
});

test('Mark mode: with every part off, the advice is identical with and without the tag (result says when it was on)', () => {
  const NONE = { markMode: { riverAnswer: false, checkedTo: false, riverBets: false } };
  const spots = [
    // river, flop and preflop spots against one opponent; a multiway flop
    { hero: ['Kh', 'Jd'], board: ['4c', 'As', 'Ah', '6c', 'Ad'], pot: 98, toCall: 0, actions: { pre: 'call', flop: 'check', turn: 'call', river: 'check' } },
    { hero: ['Ah', 'Td'], board: ['Ks', 'Tc', '7d'], pot: 30, toCall: 10, actions: { pre: 'call', flop: 'bet' } },
    { hero: ['Qh', 'Jh'], board: [], pot: 3, toCall: 1, actions: { pre: 'pending' } },
  ];
  for (const sp of spots) {
    const base = (profile, extra) => E.analyzeSync(Object.assign({
      hero: sp.hero.map(E.parseCard), board: sp.board.map(E.parseCard), pot: sp.pot, toCall: sp.toCall, stack: 300, bigBlind: 2, inPosition: true,
      heroActions: { pre: 'raise', flop: sp.board.length ? 'bet' : undefined }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'late',
      opponents: [{ name: 'M', tally: {}, actions: sp.actions, sizes: {}, position: 'blinds', bet: 0, stack: 300, profile }],
      iterations: 1500, riverIterations: 150, preflopIterations: 150, mix: false, seed: 3,
    }, extra || {}));
    const a = base(undefined), b = base('mark', NONE), off = base('mark', { markMode: false });
    assert.deepStrictEqual(b.ranked.map((x) => [x.kind, x.amount, x.ev]), a.ranked.map((x) => [x.kind, x.amount, x.ev]), `spot ${sp.board.length}`);
    assert.strictEqual(a.markMode, null);
    assert.deepStrictEqual(b.markMode, { parts: [] });
    assert.strictEqual(b.opponents[0].profile, 'mark');
    assert.strictEqual(off.markMode, null);
    assert.strictEqual(off.opponents[0].profile, undefined);
  }
  const mw = (profile) => E.analyzeSync(Object.assign({ hero: ['Ah', 'Kd'].map(E.parseCard), board: ['Kc', '8h', '3s'].map(E.parseCard), pot: 36, toCall: 0, stack: 300, bigBlind: 2,
    opponents: [{ name: 'M', tally: {}, actions: { pre: 'call', flop: '' }, profile }, { name: 'J', tally: {}, actions: { pre: 'call', flop: '' } }], iterations: 1500, mix: false, seed: 4 }, NONE));
  const m0 = mw(undefined), m1 = mw('mark');
  assert.deepStrictEqual(m1.ranked.map((x) => x.ev), m0.ranked.map((x) => x.ev));
  assert.deepStrictEqual(m1.opponents.map((o) => o.profile), ['mark', undefined]);
  // The hand log's advice records Mark mode and each read's profile.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Check', 0, m1);
  assert.deepStrictEqual(t.hand.advice[0].markMode, { on: true, parts: [] });
  assert.deepStrictEqual(t.hand.advice[0].reads.map((r) => r.profile), ['mark', undefined]);
});

// ---------------------------------------------------------------------------
// Tada mode (v1.8.79): Mark mode's frame for Tada; no parts yet, so it changes no advice
// ---------------------------------------------------------------------------
test('Tada mode: the first-start pick tags the group with Tada\'s names; a group that used more of Mark\'s names stays Mark\'s', () => {
  const t = new T({ players: {} });
  const events = [];
  t.on((type, p) => { if (type === 'tadaMode') events.push(p); });
  for (let i = 0; i < 3; i++) feedAll(t, asPlayer(sdHand, 'T1', 'PrimeTada'));
  for (let i = 0; i < 4; i++) feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  // 'Tad' is not a seed name (Jelonte's account sat as 'Tad' on 31 Oct): a bigger group that used only it is not picked.
  for (let i = 0; i < 5; i++) feedAll(t, asPlayer(sdHand, 'J1', 'Tad'));
  assert.strictEqual(t.tadaInfo(), null, 'under 100 hands: no pick at the new hands');
  // One of Tada's accounts once sat as 'primechoo' (Mark's name): it has used more of Tada's names, so it stays Tada's.
  t.db.seen = t.db.seen || {};
  t.db.seen.T1 = Object.assign(t.db.seen.T1 || { met: {}, first: 1, last: 1 }, { names: { PrimeTada: 1, Tada: 2, primechoo: 3 } });
  assert.ok(t.namesOf('T1').includes('primechoo'));
  const mk = t.seedMark({ minHands: 2 });
  assert.ok(mk && mk.ids.includes('M1') && !mk.ids.includes('T1'), 'Mark mode on Mark\'s group');
  const info = t.seedTada({ minHands: 2 });
  assert.ok(info && info.ids.includes('T1'), 'tagged');
  assert.strictEqual(info.by, 'auto');
  assert.strictEqual(info.profile, 'tada');
  assert.strictEqual(events.length, 1);
  assert.strictEqual(t.profileOf('T1'), 'tada');
  assert.strictEqual(t.profileOf('M1'), 'mark');
  // Decided once, off and on as Mark mode.
  assert.ok(t.setTadaOn(false));
  assert.strictEqual(t.profileOf('T1'), null, 'off');
  assert.strictEqual(t.profileOf('M1'), 'mark', 'Mark mode is its own switch');
  assert.strictEqual(t.seedTada({ minHands: 1 }), null);
  assert.ok(t.setTadaOn(true));
  assert.strictEqual(t.profileOf('T1'), 'tada');
  assert.ok(T.readsFile(t.db).reads.profiles.tada.ids.T1);
  // The Mark pick never takes a group already tagged as Tada, and the reverse.
  const t2 = new T({ players: {} });
  for (let i = 0; i < 3; i++) feedAll(t2, asPlayer(sdHand, 'T1', 'Primechoo'));
  assert.ok(t2.setTada('T1').ok);
  assert.strictEqual(t2.seedMark({ minHands: 2 }), null);
  assert.strictEqual(t2.profileOf('T1'), 'tada');
});

test('Tada mode: links and splits carry the tag; tagging a player by hand moves them out of Mark mode', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'T1', 'PrimeTada'));
  feedAll(t, asPlayer(sdHand, 'T2', 'Tad'));
  feedAll(t, asPlayer(sdHand, 'M1', 'Primechoo'));
  assert.ok(t.setTada('T1').ok);
  assert.ok(t.setMark('M1').ok);
  assert.ok(t.link('T2', 'T1').ok);
  assert.strictEqual(t.profileOf('T2'), 'tada');
  assert.ok(t.unlink('T2'));
  assert.strictEqual(t.profileOf('T2'), null);
  assert.strictEqual(t.profileOf('T1'), 'tada');
  // "This is Tada" on Mark's account: the group is Tada's now, and Mark mode has nobody.
  assert.ok(t.setTada('M1').ok);
  assert.strictEqual(t.profileOf('M1'), 'tada');
  assert.strictEqual(t.profileOf('T1'), null, 'the tag moved');
  assert.strictEqual(t.markInfo(), null);
  assert.ok(/That's you/.test(t.setTada('H').error), "hero's own account");
  assert.ok(!t.setProfile('nobody', 'T1').ok);
});

test('Tada mode: the solver input, the result and the hand log name Tada\'s profile; with no parts the advice is identical; T1 and T2 on by default', () => {
  const t = new T({ players: {} });
  feedAll(t, asPlayer(sdHand, 'T1', 'PrimeTada'));
  t.setTada('T1');
  let input = null;
  t.on((type, p) => { if (type === 'turn' && p.isHero && !input) input = t.solverInput('typical').input; });
  feedAll(t, asPlayer(sdHand, 'T1', 'PrimeTada'));
  assert.strictEqual(input.opponents[0].profile, 'tada');
  const last = t.db.history[t.db.history.length - 1].players.find((x) => !x.hero);
  assert.strictEqual(last.tadaMode, true);
  assert.strictEqual(last.markMode, undefined);
  t.setTadaOn(false);
  input = null;
  feedAll(t, asPlayer(sdHand, 'T1', 'PrimeTada'));
  assert.strictEqual(input.opponents[0].profile, undefined);
  // The engine: T1 and T2 on the flop are on since v1.8.80, for the account tagged Tada alone. With every part off the
  // advice is the same with the tag on, off or ignored; these spots are none the default parts act on (the river with him
  // done, facing a bet, preflop), so the default gives the same advice too.
  assert.deepStrictEqual(E.TADA_MODE.parts, { checkedTo: true, foldBefore: { streets: [3] }, huPre: false, lines: false });
  const NONE = { checkedTo: false, foldBefore: false };
  const spots = [
    { hero: ['Kh', 'Jd'], board: ['4c', 'As', 'Ah', '6c', 'Ad'], pot: 98, toCall: 0, actions: { pre: 'call', flop: 'check', turn: 'call', river: 'check' } },
    { hero: ['Ah', 'Td'], board: ['Ks', 'Tc', '7d'], pot: 30, toCall: 10, actions: { pre: 'call', flop: 'bet' } },
    { hero: ['Qh', 'Jh'], board: [], pot: 3, toCall: 1, actions: { pre: 'pending' } },
  ];
  for (const sp of spots) {
    const base = (profile, extra) => E.analyzeSync(Object.assign({
      hero: sp.hero.map(E.parseCard), board: sp.board.map(E.parseCard), pot: sp.pot, toCall: sp.toCall, stack: 300, bigBlind: 2, inPosition: true,
      heroActions: { pre: 'raise', flop: sp.board.length ? 'bet' : undefined }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'late',
      opponents: [{ name: 'T', tally: {}, actions: sp.actions, sizes: {}, position: 'blinds', bet: 0, stack: 300, profile }],
      iterations: 1500, riverIterations: 150, preflopIterations: 150, mix: false, seed: 3,
    }, extra || {}));
    const a = base(undefined), b = base('tada', { tadaMode: NONE }), off = base('tada', { tadaMode: false }), dflt = base('tada');
    assert.deepStrictEqual(b.ranked.map((x) => [x.kind, x.amount, x.ev]), a.ranked.map((x) => [x.kind, x.amount, x.ev]), `spot ${sp.board.length}`);
    assert.deepStrictEqual(dflt.ranked.map((x) => [x.kind, x.amount, x.ev]), a.ranked.map((x) => [x.kind, x.amount, x.ev]), `default, spot ${sp.board.length}`);
    assert.ok(!('tadaMode' in a), 'no tag: no tadaMode key at all');
    assert.deepStrictEqual(b.tadaMode, { parts: [] });
    assert.deepStrictEqual(dflt.tadaMode, { parts: ['checkedTo', 'foldBefore'] });
    assert.strictEqual(b.markMode, null);
    assert.strictEqual(b.opponents[0].profile, 'tada');
    assert.ok(!('tadaMode' in off));
    assert.strictEqual(off.opponents[0].profile, undefined);
  }
  // The hand log's advice records Tada mode, through both panels' slim.
  const fs = require('fs'), vm = require('vm');
  const r = E.analyzeSync({ hero: ['Ah', 'Kd'].map(E.parseCard), board: ['Kc', '8h', '3s'].map(E.parseCard), pot: 36, toCall: 0, stack: 300, bigBlind: 2,
    opponents: [{ name: 'T', tally: {}, actions: { pre: 'call', flop: '' }, profile: 'tada' }, { name: 'J', tally: {}, actions: { pre: 'call', flop: '' } }], iterations: 1500, mix: false, seed: 4 });
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8');
  const i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  for (const sl of [(x) => x, extSlim, usSlim]) {
    const t2 = new T({ players: {} });
    t2.hand = { board: [], finished: false };
    t2.noteAdvice('Check', 0, sl(r));
    assert.deepStrictEqual(t2.hand.advice[0].tadaMode, { on: true, parts: ['checkedTo', 'foldBefore'] });
    assert.strictEqual(t2.hand.advice[0].markMode, undefined);
    assert.deepStrictEqual(t2.hand.advice[0].reads.map((x) => x.profile), ['tada', undefined]);
  }
});

test('Mark mode part 1 (riverAnswer): hero\'s heads-up river bets into Mark meet his read without the made-hand floor, never adding a bluff', () => {
  // The riverMadeCall test's spot: a player who check-called the flop and the turn and checks the river to hero.
  const spot = (hero, profile, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {}, profile }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'bet' }, riverIterations: 300 }, extra));
  // Part 1 alone (parts 2 and 3 are on by default since v1.8.61 and have their own tests).
  const on = { markMode: { riverAnswer: true, checkedTo: false, riverBets: false } };
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev, x.foldP]);
  // On from v1.8.57, off by default since v1.8.68 (MARK_MODE.parts.riverAnswer; the v19r re-check, sims/2026-12-11-markriver-v19r/);
  // switched off, the tag alone changes nothing.
  assert.strictEqual(E.MARK_MODE.parts.riverAnswer, false);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ah Ad', 'mark', { markMode: { riverAnswer: false, checkedTo: false, riverBets: false } }))), evs(E.analyzeSync(spot('Ah Ad'))));
  // The default (part 2 on) is main's advice here: hero is in position with nothing to call, so it doesn't apply.
  const dflt = E.analyzeSync(spot('Ah Ad', 'mark'));
  assert.deepStrictEqual(evs(dflt), evs(E.analyzeSync(spot('Ah Ad'))));
  assert.deepStrictEqual(dflt.markMode.parts, ['checkedTo']);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ah Ad', 'mark', { markMode: { riverAnswer: true } }))), evs(E.analyzeSync(spot('Ah Ad', 'mark', on))));
  // A value bet: the solve is the one without the floor, so he folds more and the bet is worth less.
  const v = E.analyzeSync(spot('Ah Ad', 'mark', on)), vOff = E.analyzeSync(spot('Ah Ad', undefined, { riverMadeCall: false })), vMain = E.analyzeSync(spot('Ah Ad'));
  assert.deepStrictEqual(evs(v), evs(vOff));
  assert.ok(v.ranked[0].foldP > vMain.ranked[0].foldP + 0.05, `${vMain.ranked[0].foldP} -> ${v.ranked[0].foldP}`);
  assert.deepStrictEqual(v.markMode, { parts: ['riverAnswer'], used: { riverAnswer: 'on', eq: v.markMode.used.eq } });
  assert.ok(v.markMode.used.eq > 0.95);
  // Top pair: the pot-size bet main makes is a check now (his made hands fold to it).
  const kq = E.analyzeSync(spot('Ks Qs', 'mark', on));
  assert.strictEqual(E.analyzeSync(spot('Ks Qs')).best.kind, 'bet');
  assert.strictEqual(kq.best.kind, 'check');
  // Air: without the floor he folds more, so the solve would bluff more; the guard keeps main's solve (no bluff added).
  for (const h of ['Qs Js', '6d 5d']) {
    const a = E.analyzeSync(spot(h, 'mark', on)), m = E.analyzeSync(spot(h)), o = E.analyzeSync(spot(h, undefined, { riverMadeCall: false }));
    assert.ok(o.ranked[0].ev > m.ranked[0].ev + 20, `${h}: the floorless solve bluffs for more`);
    assert.deepStrictEqual(evs(a), evs(m), h);
    assert.strictEqual(a.markMode.used.riverAnswer, 'guard');
    assert.ok(a.markMode.used.eq < E.MARK_RIVER.guard);
  }
  // Facing his bet, against anyone else, or with Mark mode off: identical to main, and nothing used.
  const facing = (profile, extra) => E.analyzeSync(riverSpot('Qs Js', Object.assign({ seed: 5, heroPotTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 0.6 }, profile }] }, extra)));
  const f = facing('mark', on);
  assert.deepStrictEqual(evs(f), evs(facing()));
  assert.deepStrictEqual(f.markMode, { parts: ['riverAnswer'] });
  const other = E.analyzeSync(spot('Ks Qs', undefined, on));
  assert.deepStrictEqual(evs(other), evs(E.analyzeSync(spot('Ks Qs'))));
  assert.strictEqual(other.markMode, null);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', 'mark', { markMode: false }))), evs(E.analyzeSync(spot('Ks Qs'))));
  // Multiway rivers are unchanged (the part is heads-up only).
  const mw = (profile, extra) => E.analyzeSync(Object.assign(spot('Ks Qs', profile, extra), { iterations: 1500 }, {
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {}, profile },
      { name: 'W', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }] }));
  assert.deepStrictEqual(evs(mw('mark', on)), evs(mw()));
  // The hand log's advice says what the part did.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Check', 0, kq);
  assert.deepStrictEqual(t.hand.advice[0].markMode, { on: true, parts: ['riverAnswer'], used: { riverAnswer: 'on', eq: kq.markMode.used.eq } });
});

test('riverValue: hero\'s heads-up river value bets meet each read without the made-hand floor; behind the range nothing changes', () => {
  // The Mark part 1 test's spot, for any player.
  const spot = (hero, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'bet' }, riverIterations: 300 }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev, x.foldP]);
  // Off by default (RIVER_VALUE.on) until the simulator has judged it; false and the default are the same.
  assert.strictEqual(E.RIVER_VALUE.on, false);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ah Ad', { riverValue: false }))), evs(E.analyzeSync(spot('Ah Ad'))));
  assert.strictEqual(E.analyzeSync(spot('Ah Ad')).riverValue, undefined);
  // A value bet: the solve is the one without the floor (riverMadeCall false), so the bet is worth less.
  const v = E.analyzeSync(spot('Ah Ad', { riverValue: true })), vMain = E.analyzeSync(spot('Ah Ad'));
  assert.deepStrictEqual(evs(v), evs(E.analyzeSync(spot('Ah Ad', { riverMadeCall: false }))));
  assert.ok(v.ranked[0].foldP > vMain.ranked[0].foldP + 0.05, `${vMain.ranked[0].foldP} -> ${v.ranked[0].foldP}`);
  assert.ok(v.riverValue.eq > 0.95);
  // Top pair: main's pot-size bet is a check (made hands fold to it).
  const kq = E.analyzeSync(spot('Ks Qs', { riverValue: true }));
  assert.strictEqual(E.analyzeSync(spot('Ks Qs')).best.kind, 'bet');
  assert.strictEqual(kq.best.kind, 'check');
  assert.ok(kq.riverValue.eq >= E.RIVER_VALUE.guard);
  // Air: behind the range the advice is main's, bit for bit (the floorless solve would bluff for more).
  for (const h of ['Qs Js', '6d 5d']) {
    const a = E.analyzeSync(spot(h, { riverValue: true })), m = E.analyzeSync(spot(h)), o = E.analyzeSync(spot(h, { riverMadeCall: false }));
    assert.ok(o.ranked[0].ev > m.ranked[0].ev + 20, `${h}: the floorless solve bluffs for more`);
    assert.deepStrictEqual(evs(a), evs(m), h);
    assert.strictEqual(a.riverValue, undefined);
  }
  // A guard of 1 turns it into main everywhere; an object turns it on.
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', { riverValue: { guard: 1.01 } }))), evs(E.analyzeSync(spot('Ks Qs'))));
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', { riverValue: {} }))), evs(kq));
  // Facing a bet and multiway: unchanged.
  const facing = (extra) => E.analyzeSync(riverSpot('Ks Qs', Object.assign({ seed: 5, heroPotTilt: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 0.6 } }] }, extra)));
  assert.deepStrictEqual(evs(facing({ riverValue: true })), evs(facing()));
  const mw = (extra) => E.analyzeSync(Object.assign(spot('Ks Qs', extra), { iterations: 1500 }, {
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} },
      { name: 'W', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }] }));
  assert.deepStrictEqual(evs(mw({ riverValue: true })), evs(mw()));
  // Mark mode part 1, when on (off by default since v1.8.68), keeps Mark's spots (its own guard on bets): the same solve here.
  const mk = E.analyzeSync(spot('Ks Qs', { riverValue: true, markMode: { riverAnswer: true }, opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {}, profile: 'mark' }] }));
  assert.deepStrictEqual(evs(mk), evs(kq));
  assert.strictEqual(mk.riverValue, undefined);
  assert.strictEqual(mk.markMode.used.riverAnswer, 'on');
  // The hand log keeps it.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Check', 0, kq);
  assert.deepStrictEqual(t.hand.advice[0].riverValue, { eq: kq.riverValue.eq });
});

test('riverValue turn: the turn solver\'s river subgames read the answer without the floor on cards where hero\'s hand is ahead', () => {
  // raiseMix off: the spot was built on the v1.8.69 read of a preflop raiser. With RAISE_MIX the raiser's range is wider,
  // ace-high is ahead of it on more rivers, and its 26-chip bet gains from the missing floor there instead of losing.
  const spot = (h, x) => E.analyzeSync(turnSpot(h, Object.assign({ turnSolver: true, turnIterations: 20, toCall: 0, inPosition: false, pot: 40, stack: 120, raiseMix: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'call', turn: '' } }], heroActions: { pre: 'call', flop: 'bet' } }, x)));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  assert.strictEqual(E.RIVER_VALUE.turn, false);
  for (const h of ['Th Td', 'Ad Kd']) {
    const m = spot(h), t = spot(h, { riverValue: { turn: true } });
    assert.strictEqual(m.solver.kind, 'turn');
    // The river part alone and a guard nobody reaches leave the turn as it was.
    assert.deepStrictEqual(evs(spot(h, { riverValue: true })), evs(m), h);
    assert.deepStrictEqual(evs(spot(h, { riverValue: { turn: true, guard: 1.01 } })), evs(m), h);
    // Ahead on most rivers: made hands no longer pay off every bet, so each bet is worth less.
    for (const [k, a, ev] of evs(t)) if (k === 'bet') assert.ok(ev < m.ranked.find((x) => x.kind === k && x.amount === a).ev, `${h} bet ${a}`);
  }
  // Without the floor everywhere (turnMadeCall false) ace-high's river bluffs would pay; value only they don't.
  const ak = spot('Ad Kd', { riverValue: { turn: true } }), nf = spot('Ad Kd', { turnMadeCall: false });
  assert.ok(nf.ranked[0].ev > ak.ranked[0].ev + 1, `${nf.ranked[0].ev} vs ${ak.ranked[0].ev}`);
});

test('RIVER_LINE: the tracker keeps each player\'s first answers to hero\'s heads-up river bets, the same from stored hands', () => {
  // Random two- to four-handed hands through one tracker; the list against the hand log read on its own.
  const r = F.rng32(20261211);
  const live = new T({ players: {} });
  // Under 150 hands (the log keeps the newest 150); hero bets often and the others call often, so rivers come heads-up.
  const villain = { fold: 0.25, call: 0.9, check: 0.7 };
  const styles = { H: { fold: 0.03, call: 0.97, check: 0.35 }, A1: villain, A2: villain, A3: villain, A4: villain };
  for (let h = 0; h < 140; h++) { const hand = F.randomHand(r, { players: 2 + (h % 3), styles }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const want = {};
  for (const e of live.db.history) {
    const out = new Set();
    let open = null;
    for (const x of e.log) {
      if (!x.act || x.act === 'sb' || x.act === 'bb') continue;
      if (x.st === 'river') {
        const left = e.players.filter((p) => !out.has(p.name));
        if (x.hero) open = x.act === 'bet' && !(x.facing > 0) && left.length === 2 ? left.find((p) => !p.hero).name : null;
        else if (open === x.who && x.facing > 0 && ['fold', 'call', 'raise'].includes(x.act)) {
          (want[x.who] || (want[x.who] = [])).push([x.act === 'fold' ? 1 : 0, Math.round((x.facing / e.bigBlind) * 10) / 10]);
          open = null;
        }
      }
      if (x.act === 'fold') out.add(x.who);
    }
  }
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.rvAns || []).length) got[rec.name] = rec.tally.rvAns.map((a) => [a.y, a.b]);
  const total = Object.values(want).reduce((a, l) => a + l.length, 0);
  assert.ok(total >= 12, 'enough answers: ' + total);
  assert.ok(Object.values(want).some((l) => l.some((a) => a[0] === 1)) && Object.values(want).some((l) => l.some((a) => a[0] === 0)), 'folds and calls');
  assert.deepStrictEqual(got, want);
  for (const rec of Object.values(live.db.players)) for (const a of rec.tally.rvAns || []) assert.ok((a.y === 0 || a.y === 1) && a.b > 0 && a.t > 0, JSON.stringify(a));
  // Stored hands give the same lists (tagRvAns), for reads saved before this version; a second pass would add them again,
  // so the panels run it once (db.raTagged).
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.rvAns = [];
  assert.strictEqual(t2.tagRvAns(live.db.history), total);
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.rvAns.map((a) => [a.y, a.b]), (rec.tally.rvAns || []).map((a) => [a.y, a.b]), rec.name);
  // Out of decay, part of a blank tally, capped, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.rvAns, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).rvAns, []);
  const cap = { rvAns: [] };
  for (let i = 0; i < 70; i++) T.addRvAns(cap, i % 2 === 0, 12.34, i + 1);
  assert.strictEqual(cap.rvAns.length, 60);
  assert.deepStrictEqual(cap.rvAns[0], { y: 1, b: 12.3, t: 11 });
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { rvAns: [{ y: 1, b: 10, t: 1 }, { y: 0, b: 30, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { rvAns: [{ y: 1, b: 20, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').rvAns.map((x) => x.t), [1, 3, 5]);
});

test('tnAns: the tracker keeps each player\'s first answers to hero\'s heads-up turn bets, the same from stored hands', () => {
  // Random two- to four-handed hands through one tracker; the list against the hand log read on its own.
  const r = F.rng32(20261212);
  const live = new T({ players: {} });
  const villain = { fold: 0.25, call: 0.8, check: 0.7 };
  const styles = { H: { fold: 0.03, call: 0.97, check: 0.35 }, A1: villain, A2: villain, A3: villain, A4: villain };
  // Advice for every hero decision, as the panel gives it (equity by street), so the list carries hero's equity.
  let eqN = 0;
  const hands = [];
  for (let h = 0; h < 140; h++) {
    const hand = F.randomHand(r, { players: 2 + (h % 3), styles });
    for (const m of hand.msgs) {
      if (m.ev === 'game:player_turn_started' && live.hand && m.data && live.hand.players[m.data.playerID] && m.data.playerID === live.heroId()) {
        live.noteAdvice('x', 0, { pot: 1, toCall: 0, equity: { share: 0.5 + (eqN++ % 40) / 100 } });
      }
      live.handle(m.ev, m.data, m.snap);
    }
  }
  const want = {};
  for (const e of live.db.history) {
    const out = new Set(), ck = new Set();
    const adv = (e.advice || []).filter((a) => a.street === 4 && /^bet/.test(a.did || ''));
    let open = null;
    for (const x of e.log) {
      if (!x.act || x.act === 'sb' || x.act === 'bb') continue;
      if (x.st === 'turn') {
        const left = e.players.filter((p) => !out.has(p.name));
        if (x.hero) open = x.act === 'bet' && !(x.facing > 0) && left.length === 2 ? { who: left.find((p) => !p.hero).name, b: Math.round((x.amt / e.bigBlind) * 10) / 10, ck: ck.has(left.find((p) => !p.hero).name) ? 1 : 0, eq: adv.length ? adv[adv.length - 1].equity : null } : null;
        else if (open && open.who === x.who && x.facing > 0 && ['fold', 'call', 'raise'].includes(x.act)) {
          (want[x.who] || (want[x.who] = [])).push([x.act === 'fold' ? 0 : x.act === 'call' ? 1 : 2, open.b, open.ck, open.eq]);
          open = null;
        }
        if (!x.hero && x.act === 'check') ck.add(x.who);
      }
      if (x.act === 'fold') out.add(x.who);
    }
  }
  const row = (a) => [a.y, a.b, a.ck, a.eq];
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.tnAns || []).length) got[rec.name] = rec.tally.tnAns.map(row);
  const total = Object.values(want).reduce((a, l) => a + l.length, 0);
  assert.ok(total >= 12, 'enough answers: ' + total);
  for (const y of [0, 1]) assert.ok(Object.values(want).some((l) => l.some((a) => a[0] === y)), 'answers ' + y);
  assert.ok(Object.values(want).some((l) => l.some((a) => a[2] === 1)) && Object.values(want).some((l) => l.some((a) => a[2] === 0)), 'checked to hero and not');
  assert.ok(Object.values(want).every((l) => l.every((a) => a[3] >= 0.5 && a[3] < 0.9)), 'every bet had advice');
  assert.deepStrictEqual(got, want);
  for (const rec of Object.values(live.db.players)) for (const a of rec.tally.tnAns || []) assert.ok([0, 1, 2].includes(a.y) && a.b > 0 && a.f > 0 && a.t > 0, JSON.stringify(a));
  // Stored hands give the same lists (tagTnAns), for reads saved before this version; the panels run it once (db.tnTagged).
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.tnAns = [];
  assert.strictEqual(t2.tagTnAns(live.db.history), total);
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.tnAns.map(row), (rec.tally.tnAns || []).map(row), rec.name);
  // Out of decay, part of a blank tally, capped, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.tnAns, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).tnAns, []);
  const cap = { tnAns: [] };
  for (let i = 0; i < 130; i++) T.addTnAns(cap, i % 3, 0.5, 12.34, i % 2, i % 5 ? 0.61234 : null, i + 1);
  assert.strictEqual(cap.tnAns.length, 120);
  assert.deepStrictEqual(cap.tnAns[0], { y: 1, f: 0.5, b: 12.3, ck: 0, eq: null, t: 11 });
  assert.deepStrictEqual(cap.tnAns[1], { y: 2, f: 0.5, b: 12.3, ck: 1, eq: 0.612, t: 12 });
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { tnAns: [{ y: 0, t: 1 }, { y: 1, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { tnAns: [{ y: 2, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').tnAns.map((x) => x.t), [1, 3, 5]);
});

test('showWin (Tada mode F2): the tracker keeps each player\'s pots won without a showdown and whether they showed, the same from stored hands', () => {
  // Random two- and three-handed hands; a lone winner shows half the time, every other hand after the payout (a late show).
  const r = F.rng32(20261215);
  const live = new T({ players: {} });
  const folder = { fold: 0.3, call: 0.8, check: 0.5 };
  const all = [], kept = new Set();
  for (let h = 0; h < 1200; h++) {
    const hand = F.randomHand(r, { players: h % 3 ? 2 : 3, reveal: true, styles: { A1: folder, A2: folder, H: folder } });
    let msgs = hand.msgs;
    if (h % 2) {
      const end = msgs.findIndex((m) => m.ev === 'game:game_ended');
      const shows = msgs.filter((m, i) => i < end && m.ev === 'game:update_card_data' && m.data && m.data.flipCard);
      msgs = msgs.filter((m) => !shows.includes(m)).concat(shows);
    }
    for (const m of msgs) live.handle(m.ev, m.data, m.snap);
    for (const e of live.db.history || []) if (!kept.has(e)) { kept.add(e); all.push(e); }
  }
  const want = {};
  for (const e of all) {
    if (!e.net) continue;
    const out = new Set(e.log.filter((x) => x.act === 'fold').map((x) => x.who));
    const left = e.players.filter((q) => !out.has(q.name));
    if (left.length === 1 && !left[0].hero && e.net[left[0].name] > 0) (want[left[0].name] || (want[left[0].name] = [])).push([left[0].shown.length === 2 ? 1 : 0, e.board.length]);
  }
  const row = (a) => [a.y, a.n];
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.showWin || []).length) got[rec.name] = rec.tally.showWin.map(row);
  const total = Object.values(want).reduce((a, l) => a + l.length, 0);
  assert.ok(total >= 100, 'enough pots: ' + total);
  for (const y of [0, 1]) for (const n of [0, 3, 4, 5]) assert.ok(Object.values(want).some((l) => l.some((a) => a[0] === y && a[1] === n)), 'pots ' + y + ' ' + n);
  assert.deepStrictEqual(got, want);
  // Stored hands give the same lists (tagShowWin), for reads saved before this version; the panels run it once (db.swTagged).
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.showWin = [];
  assert.strictEqual(t2.tagShowWin(all), total);
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.showWin.map(row), (rec.tally.showWin || []).map(row), rec.name);
  // Out of decay, part of a blank tally, capped, and merged over linked ids in time order.
  assert.deepStrictEqual(T.blankTally().showWin, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).showWin, []);
  const cap = {};
  for (let i = 0; i < 250; i++) T.addShowWin(cap, i % 3 === 0, 3 + (i % 3), i + 1);
  assert.strictEqual(cap.showWin.length, 240);
  assert.deepStrictEqual(cap.showWin[0], { y: 0, n: 4, t: 11 });
  const tl = T.blankTally();
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { showWin: [{ y: 1, n: 3, t: 1 }, { y: 0, n: 5, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { showWin: [{ y: 1, n: 4, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').showWin.map((x) => x.t), [1, 3, 5]);
  // (Out of decay: the live lists above match the hand log's whole numbers after 1,200 hands of decay.)
  // The engine's rate (SHOW_WIN): pots won after the flop only, on at 0.8+ over 20+.
  assert.deepStrictEqual(E.SHOW_WIN, { min: 20, rate: 0.8, from: 3 });
  const sw = (k, y, extra) => Array.from({ length: k }, (_, i) => ({ y: i < y ? 1 : 0, n: 3 + (i % 3), t: i })).concat(extra || []);
  assert.deepStrictEqual(E.showWinRate(undefined), { n: 0, shown: 0, rate: null, on: false });
  assert.deepStrictEqual(E.showWinRate(sw(20, 16, [{ y: 0, n: 0, t: 99 }])), { n: 20, shown: 16, rate: 0.8, on: true });
  assert.strictEqual(E.showWinRate(sw(19, 19)).on, false);
  assert.strictEqual(E.showWinRate(sw(40, 31)).on, false);
  assert.strictEqual(E.showWinRate(sw(40, 31), { rate: 0.75 }).on, true);
});

test('open, ans and lineShows (Tada mode F3): every betting chance, answer and shown line after the flop, the same from stored hands', () => {
  const r = F.rng32(20261216);
  const live = new T({ players: {} });
  live.predictor = E.makePredictor(() => 'typical', () => live.poolTally());
  live.scorer = (show, tally) => E.scoreShow(show, tally, 'typical', live.poolTally());
  const all = [], kept = new Set();
  for (let h = 0; h < 500; h++) {
    const hand = F.randomHand(r, { players: 2 + (h % 3), reveal: true });
    for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap);
    for (const e of live.db.history || []) if (!kept.has(e)) { kept.add(e); all.push(e); }
  }
  // Every non-hero action after the flop is one chance or one answer; counted from the hand log on its own.
  const want = { open: {}, ans: {} };
  for (const e of all) for (const x of e.log) {
    if (x.hero || !['flop', 'turn', 'river'].includes(x.st)) continue;
    if (!(x.facing > 0) && (x.act === 'check' || x.act === 'bet')) want.open[x.who] = (want.open[x.who] || 0) + 1;
    if (x.facing > 0 && ['fold', 'call', 'raise'].includes(x.act)) want.ans[x.who] = (want.ans[x.who] || 0) + 1;
  }
  const rec = Object.values(live.db.players).filter((q) => q.name !== 'Hero');
  for (const k of ['open', 'ans']) {
    const got = {};
    for (const q of rec) if ((q.tally[k] || []).length) got[q.name] = q.tally[k].length;
    // (Every list here is under its cap: 240.)
    assert.deepStrictEqual(got, Object.fromEntries(Object.entries(want[k]).map(([n, c]) => [n, Math.min(240, c)])), k);
  }
  const O = rec.flatMap((q) => q.tally.open), A = rec.flatMap((q) => q.tally.ans);
  for (const s0 of ['f', 'k']) for (const pv of ['s', 'h', 'o', '-']) assert.ok(O.some((x) => x.s === s0 && x.pv === pv), 'open ' + s0 + pv);
  for (const c of ['u', 'k', 'b', 'c']) for (const y of [0, 1, 2]) assert.ok(A.some((x) => x.c === c && x.y === y) || (c === 'b' && y === 2) || (c === 'c' && y === 2), 'ans ' + c + y);
  for (const x of O) assert.ok(x.p > 0 && x.p < 1 && [3, 4, 5].includes(x.n) && x.k >= 2 && x.t > 0, JSON.stringify(x));
  for (const x of A) assert.ok(x.p > 0 && x.p < 1 && x.f > 0 && x.b > 0 && x.k >= 2, JSON.stringify(x));
  // ansHero (v1.8.81, T2's list) is ans's heads-up answers to hero, entry for entry (every list here is under its cap).
  for (const q of rec) assert.deepStrictEqual(q.tally.ansHero, q.tally.ans.filter((x) => x.h === 1 && x.k === 2), q.name);
  assert.ok(rec.reduce((a, q) => a + q.tally.ansHero.length, 0) > 20, 'heads-up answers to hero');
  // The heads-up slice after hero's check is chkTo, entry for entry.
  for (const q of rec) assert.deepStrictEqual(q.tally.open.filter((x) => x.k === 2 && x.h && x.s === 'k').map((x) => [x.n, x.y]), q.tally.chkTo.slice(-240).map((x) => [x.n, x.y]).slice(-q.tally.open.filter((x) => x.k === 2 && x.h && x.s === 'k').length), q.name);
  // Stored hands give the same entries but the read's probability, which is the current read's there.
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  t2.predictor = E.makePredictor(() => 'typical', () => t2.poolTally());
  for (const q of Object.values(t2.db.players)) { q.tally.open = []; q.tally.ans = []; q.tally.ansHero = []; }
  const nP = Object.values(want.open).reduce((a, c) => a + c, 0) + Object.values(want.ans).reduce((a, c) => a + c, 0);
  assert.strictEqual(t2.tagOpenAns(all), nP);
  const noP = (x) => Object.assign({}, x, { p: undefined, t: undefined });
  for (const [id, q] of Object.entries(live.db.players)) for (const k of ['open', 'ans', 'ansHero']) {
    assert.deepStrictEqual(t2.db.players[id].tally[k].map(noP), (q.tally[k] || []).map(noP), q.name + ' ' + k);
  }
  // Reads tagged by v1.8.79-80 (open and ans filled, no ansHero): 'ansHero' fills that list alone, the same entries.
  const tAh = new T(JSON.parse(JSON.stringify(live.db)));
  tAh.predictor = E.makePredictor(() => 'typical', () => tAh.poolTally());
  for (const q of Object.values(tAh.db.players)) q.tally.ansHero = [];
  assert.strictEqual(tAh.tagOpenAns(all, 'ansHero'), rec.reduce((a, q) => a + q.tally.ansHero.length, 0));
  for (const [id, q] of Object.entries(live.db.players)) {
    assert.deepStrictEqual(tAh.db.players[id].tally.ansHero.map(noP), (q.tally.ansHero || []).map(noP), q.name + ' ansHero');
    for (const k of ['open', 'ans']) assert.deepStrictEqual(tAh.db.players[id].tally[k], q.tally[k], q.name + ' ' + k + ' untouched');
  }
  // ans keeps the newest 240 of everyone's bets; ansHero keeps his answers to hero heads-up apart from them.
  const cap = T.blankTally();
  const rd0 = { fold: 0.4, call: 0.5, raise: 0.1 };
  for (let i = 0; i < 300; i++) T.addAns(cap, rd0, 3, { k: i % 10 ? 3 : 2, heroBet: i % 10 === 0, prior: [] }, 0.5, 5, 'call', i + 1);
  assert.strictEqual(cap.ans.length, 240);
  assert.strictEqual(cap.ans.filter((x) => x.h === 1 && x.k === 2).length, 24);
  assert.strictEqual(cap.ansHero.length, 30);
  assert.deepStrictEqual(cap.ansHero.map((x) => x.t), Array.from({ length: 30 }, (_, j) => j * 10 + 1));
  T.addAns(cap, rd0, 3, { k: 2, heroBet: true, prior: [] }, 0.5, 5, 'fold', 999, 'ansHero');
  assert.strictEqual(cap.ans.length, 240);
  assert.strictEqual(cap.ansHero.length, 31);
  assert.strictEqual(new T({ players: {} }).tagOpenAns(all), 0, 'no predictor, nothing');
  // Shown lines: one for every show after the flop, with the scorer's fit when it scored one.
  for (const q of rec) {
    const sh = q.tally.shows.filter((x) => x.board.length >= 3);
    const ls = q.tally.lineShows.slice(-sh.length);
    assert.deepStrictEqual(ls.map((x) => [x.c, x.b, x.f]), sh.map((x) => [x.cards.join(''), x.board.join(''), x.folded ? 1 : 0]), q.name);
    for (let i = 0; i < sh.length; i++) if (sh[i].fit) assert.deepStrictEqual([ls[i].tl, ls[i].nl, ls[i].top], [sh[i].fit.tl, sh[i].fit.nl, sh[i].fit.top]);
  }
  assert.ok(rec.some((q) => q.tally.lineShows.some((x) => x.tl && x.sd === 1)), 'scored showdowns');
  // Reads saved before: the kept shows start the list.
  const t3 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const q of Object.values(t3.db.players)) q.tally.lineShows = [];
  const nS = Object.values(live.db.players).reduce((a, q) => a + q.tally.shows.filter((x) => x.board.length >= 3).length, 0);
  assert.strictEqual(t3.tagLineShows(), nS);
  assert.strictEqual(t3.tagLineShows(), 0, 'only once');
  // Out of decay, part of a blank tally, merged over linked ids in time order.
  for (const k of ['open', 'ans', 'ansHero', 'lineShows']) { assert.deepStrictEqual(T.blankTally()[k], []); assert.deepStrictEqual(T.upgradeTally({ bet: 1 })[k], []); }
  const tl = T.blankTally();
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { ans: [{ n: 3, y: 0, t: 1 }, { n: 4, y: 1, t: 5 }] }) }, b: { name: 'X2', tally: Object.assign({}, tl, { ans: [{ n: 5, y: 2, t: 3 }] }) } } };
  const t4 = new T(db);
  t4.link('a', 'b');
  assert.deepStrictEqual(t4.readTally('a').ans.map((x) => x.t), [1, 3, 5]);
});

test('acRiv: the tracker keeps each player\'s river leads and stabs after only calling hero\'s turn bet, the same from stored hands', () => {
  // Random two- and three-handed hands through one tracker; the list against the hand log read on its own.
  const r = F.rng32(20261213);
  const live = new T({ players: {} });
  live.predictor = E.makePredictor(() => 'typical', () => live.poolTally());
  const villain = { fold: 0.1, call: 0.97, check: 0.8 };
  const styles = { H: { fold: 0.03, call: 0.97, check: 0.4 }, A1: villain, A2: villain, A3: villain };
  // The page keeps 150 hands (db.history); every entry is kept here as it comes, so the check covers every hand.
  const all = [], kept = new Set();
  for (let h = 0; h < 1500; h++) {
    const hand = F.randomHand(r, { players: h % 4 ? 2 : 3, styles });
    for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap);
    for (const e of live.db.history || []) if (!kept.has(e)) { kept.add(e); all.push(e); }
  }
  const want = {};
  for (const e of all) {
    const out = new Set(), seq = {};
    const S = (n) => seq[n] || (seq[n] = { flop: [], turn: [], river: [] });
    const hero = e.players.find((q) => q.hero).name;
    for (const x of e.log) {
      if (!x.act || x.act === 'sb' || x.act === 'bb') continue;
      if (x.st === 'river' && !x.hero && !(x.facing > 0) && !S(x.who).river.length && !out.has(hero) && e.players.filter((q) => !out.has(q.name)).length === 2) {
        const me = S(x.who), hs = S(hero);
        const quiet = !me.flop.concat(me.turn).some((k) => k === 'bet' || k === 'raise');
        if (quiet && me.turn[me.turn.length - 1] === 'call' && hs.turn.join() === 'bet' && (hs.river.length === 0 || hs.river.join() === 'check')) {
          (want[x.who] || (want[x.who] = [])).push([hs.river.length ? 'k' : 'l', x.act === 'bet' ? 1 : 0]);
        }
      }
      if (x.st === 'flop' || x.st === 'turn' || x.st === 'river') S(x.who)[x.st].push(x.act);
      if (x.act === 'fold') out.add(x.who);
    }
  }
  const row = (a) => [a.s, a.y];
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.acRiv || []).length) got[rec.name] = rec.tally.acRiv.map(row);
  const total = Object.values(want).reduce((a, l) => a + l.length, 0);
  assert.ok(total >= 30, 'enough chances: ' + total);
  for (const s of ['l', 'k']) for (const y of [0, 1]) assert.ok(Object.values(want).some((l) => l.some((a) => a[0] === s && a[1] === y)), 'chances ' + s + y);
  const newest = (o) => Object.fromEntries(Object.entries(o).map(([k, l]) => [k, l.slice(-60)]));
  assert.deepStrictEqual(got, newest(want));
  for (const rec of Object.values(live.db.players)) for (const a of rec.tally.acRiv || []) assert.ok(a.p > 0 && a.p < 1 && a.t > 0, JSON.stringify(a));
  // Stored hands give the same lists (tagAcRiv), for reads saved before this version; the panels run it once (db.acTagged).
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  t2.predictor = E.makePredictor(() => 'typical', () => t2.poolTally());
  for (const rec of Object.values(t2.db.players)) rec.tally.acRiv = [];
  assert.strictEqual(t2.tagAcRiv(all), total);
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.acRiv.map(row), (rec.tally.acRiv || []).map(row), rec.name);
  assert.strictEqual(new T({ players: {} }).tagAcRiv(live.db.history), 0, 'no predictor, nothing');
  // Out of decay, part of a blank tally, capped, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.acRiv, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).acRiv, []);
  const cap = { acRiv: [] };
  for (let i = 0; i < 70; i++) T.addAcRiv(cap, { check: 2, bet: 1 }, i % 2 ? 'k' : 'l', i % 3 === 0, i + 1);
  assert.strictEqual(cap.acRiv.length, 60);
  assert.deepStrictEqual(cap.acRiv[0], { s: 'l', p: 0.3333, y: 0, t: 11 });
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { acRiv: [{ s: 'l', y: 0, t: 1 }, { s: 'k', y: 1, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { acRiv: [{ s: 'l', y: 1, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').acRiv.map((x) => x.t), [1, 3, 5]);
  // The roles: hero bet the turn and the player only called; 'l' before hero's river action, 'k' after his check.
  const role = (f, tn, ht, hr) => T.afterCallRole({ flop: f, turn: tn, river: ['check'] }, { turn: ht, river: hr });
  assert.strictEqual(role(['check'], ['call'], ['bet'], []), 'l');
  assert.strictEqual(role(['call'], ['check', 'call'], ['bet'], ['check']), 'k');
  assert.strictEqual(role(['bet'], ['call'], ['bet'], []), null, 'bet the flop');
  assert.strictEqual(role(['check'], ['raise', 'call'], ['bet'], []), null, 'raised the turn');
  assert.strictEqual(role(['check'], ['check'], ['check'], []), null, 'checked through');
  assert.strictEqual(role(['check'], ['call'], ['bet'], ['bet']), null, 'facing hero\'s river bet');
});

test('AFTER_CALL_TREE: the shown-equity check solves again without it, the per-player offset follows the player\'s own chances', () => {
  const spot = (extra) => turnSpot('Ah Kd', Object.assign({ turnSolver: true, turnIterations: 12, toCall: 0, inPosition: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'call', turn: '' } }], heroActions: { pre: 'raise', flop: 'bet' } }, extra));
  const evs = (res) => res.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const main = E.analyzeSync(spot({}));
  const ac = E.analyzeSync(spot({ afterCallTree: { guard: 0.01 } }));
  assert.strictEqual(ac.solver.kind, 'turn');
  assert.notDeepStrictEqual(evs(ac), evs(main), 'the after-call tree moves the EVs here');
  // Shown equity under the check's level: main's solve, bit for bit; over it: the after-call solve.
  const redo = E.analyzeSync(spot({ afterCallTree: { guard: 0.01, shown: true, shownGuard: 0.999 } }));
  assert.deepStrictEqual(evs(redo), evs(main));
  assert.ok(redo.afterCallShown && redo.afterCallShown.share > 0 && redo.afterCallShown.share < 0.999);
  const kept = E.analyzeSync(spot({ afterCallTree: { guard: 0.01, shown: true, shownGuard: 0 } }));
  assert.deepStrictEqual(evs(kept), evs(ac));
  assert.strictEqual(kept.afterCallShown, undefined);
  // The final pass of the workers' solves does the same, with turnRedoMs.
  const parts = [1, 2].map((seed) => E.analyzeSync(spot({ afterCallTree: { guard: 0.01 }, seed, partial: true })));
  assert.ok(parts.every((p) => p.solved && p.solved.ac === true));
  const fin = E.analyzeSync(spot({ afterCallTree: { guard: 0.01, shown: true, shownGuard: 0.999 }, turnRedoMs: 2000,
    merge: parts.map((p) => p.partial), solvedMerge: parts.map((p) => p.solved) }));
  assert.ok(fin.afterCallShown, 'solved again in the final pass');
  assert.strictEqual(fin.solver.runs, 1);
  // Off, and with every new part unset, the results carry nothing new.
  assert.strictEqual(main.afterCallShown, undefined);
  assert.strictEqual(main.afterCallOwn, undefined);
  assert.strictEqual(E.analyzeSync(spot({})).solver.kind, 'turn');
  const offParts = E.analyzeSync(spot({ partial: true }));
  assert.strictEqual(offParts.solved.ac, undefined);
  // Per player: no chances, no offset (the group's odds); a player who led every time moves both odds up, one who
  // never did down, shrunk by the prior.
  const AC = E.afterCallTreeOf({ afterCallTree: { own: { tau: 0.3 } } });
  assert.deepStrictEqual(E.afterCallOwn(AC, []), { u: 0, n: 0 });
  assert.deepStrictEqual(E.afterCallOwn(E.afterCallTreeOf({ afterCallTree: true }), [{ s: 'l', p: 0.4, y: 1 }]), { u: 0, n: 0 }, 'own off');
  const all = (y, n) => Array.from({ length: n }, (_, i) => ({ s: i % 2 ? 'k' : 'l', p: 0.45, y, t: i }));
  const up = E.afterCallOwn(AC, all(1, 20)), down = E.afterCallOwn(AC, all(0, 20)), few = E.afterCallOwn(AC, all(1, 4));
  assert.ok(up.u > 0.3 && up.u < 1.5 && up.n === 20, JSON.stringify(up));
  assert.ok(down.u < 0 && down.u > -1.5, JSON.stringify(down));
  assert.ok(few.u > 0 && few.u < up.u, 'fewer chances move it less');
  const withOwn = (list) => E.analyzeSync(spot({ afterCallTree: { guard: 0.01, own: { tau: 0.3 } }, opponents: [{ name: 'V', tally: { acRiv: list }, actions: { pre: 'call', flop: 'call', turn: '' } }] }));
  const none = withOwn([]);
  assert.deepStrictEqual(evs(none), evs(ac), 'no chances: the group\'s odds');
  assert.deepStrictEqual(none.afterCallOwn, { u: 0, n: 0 });
  const leader = withOwn(all(1, 30));
  assert.ok(leader.afterCallOwn.u > 0 && leader.afterCallOwn.n === 30);
  assert.notDeepStrictEqual(evs(leader), evs(ac));
});

test('RIVER_LINE: answers to hero\'s heads-up river value bets follow a line in hand strength by the bet in big blinds; behind the range nothing changes', () => {
  // riverValue's spot (bets of 6.5 / 13 / 20bb).
  const spot = (hero, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'bet' }, riverIterations: 300 }, extra));
  const withList = (list, extra) => Object.assign({ riverLine: true, opponents: [{ name: 'V', tally: { rvAns: list }, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }] }, extra);
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev, x.foldP]);
  const bets = (r) => r.ranked.filter((x) => x.kind === 'bet').sort((a, b) => a.amount - b.amount);
  // Off by default (RIVER_LINE.on) until the simulator has judged it; false and the default are the same.
  assert.strictEqual(E.RIVER_LINE.on, false);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', { riverLine: false }))), evs(E.analyzeSync(spot('Ks Qs'))));
  assert.strictEqual(E.analyzeSync(spot('Ks Qs')).riverLine, undefined);
  // A value bet: the answers move (more folds to the small bet, which the read's floor had calling), and the result says so.
  const m = E.analyzeSync(spot('Ks Qs')), l = E.analyzeSync(spot('Ks Qs', { riverLine: true }));
  assert.notDeepStrictEqual(evs(l), evs(m));
  assert.ok(bets(l)[0].foldP > bets(m)[0].foldP + 0.01, `${bets(m)[0].foldP} -> ${bets(l)[0].foldP}`);
  assert.deepStrictEqual(l.riverLine, { eq: l.riverLine.eq, u: 0, n: 0 });
  assert.ok(l.riverLine.eq >= E.RIVER_LINE.guard);
  // The player's own answers move their line: one who folded every 20bb bet folds more at every size, one who called less.
  const nF = Array.from({ length: 30 }, (_, i) => ({ y: 1, b: 20, t: i + 1 })), nC = nF.map((a) => Object.assign({}, a, { y: 0 }));
  const lf = E.analyzeSync(spot('Ks Qs', withList(nF))), lc = E.analyzeSync(spot('Ks Qs', withList(nC)));
  assert.ok(lf.riverLine.u > 0.2 && lf.riverLine.n === 30 && lc.riverLine.u < -0.2, JSON.stringify([lf.riverLine, lc.riverLine]));
  for (let i = 0; i < 3; i++) {
    assert.ok(bets(lf)[i].foldP > bets(l)[i].foldP + 0.02, 'folder ' + i);
    assert.ok(bets(lc)[i].foldP < bets(l)[i].foldP - 0.02, 'caller ' + i);
  }
  // Air and bluff-catchers: behind the range the advice is main's, bit for bit, whatever the player's answers.
  for (const h of ['Qs Js', '6d 5d']) {
    const a = E.analyzeSync(spot(h, withList(nF))), mm = E.analyzeSync(spot(h));
    assert.deepStrictEqual(evs(a), evs(mm), h);
    assert.strictEqual(a.riverLine, undefined);
  }
  // A guard nobody reaches turns it into main everywhere; an object turns it on.
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', { riverLine: { guard: 1.01 } }))), evs(m));
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Ks Qs', { riverLine: {} }))), evs(l));
  // Facing a bet and multiway: unchanged.
  const facing = (extra) => E.analyzeSync(riverSpot('Ks Qs', Object.assign({ seed: 5, heroPotTilt: false,
    opponents: [{ name: 'V', tally: { rvAns: nF }, actions: { pre: 'call', flop: 'checkcall', turn: 'check', river: 'bet' }, sizes: { river: 0.6 } }] }, extra)));
  assert.deepStrictEqual(evs(facing({ riverLine: true })), evs(facing()));
  const mw = (extra) => E.analyzeSync(Object.assign(spot('Ks Qs', extra), { iterations: 1500 }, {
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} },
      { name: 'W', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }] }));
  assert.deepStrictEqual(evs(mw({ riverLine: true })), evs(mw()));
  // The hand log keeps it, through both panels' slim.
  const fs = require('fs'), vm = require('vm');
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8');
  const i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  const logged = (res) => {
    const t = new T({ players: {} });
    t.hand = { board: [], finished: false };
    t.noteAdvice('Bet', 1, res);
    return t.hand.advice[0].riverLine;
  };
  assert.deepStrictEqual(logged(lf), lf.riverLine);
  assert.deepStrictEqual(logged(extSlim(lf)), lf.riverLine, 'extension');
  assert.deepStrictEqual(logged(usSlim(lf)), lf.riverLine, 'userscript');
  assert.strictEqual(logged(m), undefined);
});

test('RIVER_LINE: the player\'s own offset (riverLineOwn) and the shift of the line (riverLineShift)', () => {
  const L = E.RIVER_LINE;
  assert.deepStrictEqual(E.riverLineOwn(L, []), { u: 0, n: 0 });
  assert.deepStrictEqual(E.riverLineOwn(L, null), { u: 0, n: 0 });
  assert.deepStrictEqual(E.riverLineOwn(L, [{ y: 1, b: 0 }]), { u: 0, n: 0 });
  assert.deepStrictEqual(E.riverLineOwn(Object.assign({}, L, { own: null }), [{ y: 1, b: 10 }]), { u: 0, n: 0 });
  // Answers at the group's fold by size give about no offset; more folds a positive one, shrunk by tau.
  const g = (b) => 1 / (1 + Math.exp(-(L.own.g0 + L.own.g1 * Math.log(b / 8))));
  const mk = (n, f, b) => Array.from({ length: n }, (_, i) => ({ y: i < Math.round(n * f) ? 1 : 0, b, t: i }));
  assert.ok(Math.abs(E.riverLineOwn(L, mk(50, g(20), 20)).u) < 0.05);
  const f8 = E.riverLineOwn(L, mk(40, 0.8, 20)), c8 = E.riverLineOwn(L, mk(40, 0.1, 20));
  assert.ok(f8.u > 0.3 && f8.n === 40 && c8.u < -0.3, JSON.stringify([f8, c8]));
  assert.ok(E.riverLineOwn(L, mk(4, 0.8, 20)).u < f8.u, 'few answers move it less');
  assert.ok(E.riverLineOwn(Object.assign({}, L, { own: Object.assign({}, L.own, { tau: 1 }) }), mk(40, 0.8, 20)).u > f8.u, 'a wider prior moves it more');
  // Only the newest `max` count.
  assert.strictEqual(E.riverLineOwn(L, mk(100, 0.5, 20)).n, 60);
  // The shift moves the fold over the range by u in log-odds.
  const n = 200, abs = new Float64Array(n), w = new Float64Array(n);
  for (let i = 0; i < n; i++) { abs[i] = i / n; w[i] = 1 + (i % 7); }
  const fold = (t) => { let W = 0, F = 0; for (let i = 0; i < n; i++) { W += w[i]; F += w[i] * (1 - 1 / (1 + Math.exp(-(abs[i] - t) / L.w))); } return F / W; };
  const lg = (p) => Math.log(p / (1 - p));
  assert.strictEqual(E.riverLineShift(0.5, L.w, 0, w, abs, n), 0);
  for (const u of [-0.8, -0.3, 0.3, 0.8]) {
    const d = E.riverLineShift(0.5, L.w, u, w, abs, n);
    assert.ok(Math.sign(d) === Math.sign(u), 'direction ' + u);
    assert.ok(Math.abs(lg(fold(0.5 + d)) - lg(fold(0.5)) - u) < 1e-3, 'u ' + u);
  }
});

test('RIVER_LINE turn: the turn solver\'s river subgames read the line on cards where hero\'s hand is ahead', () => {
  const spot = (h, x) => E.analyzeSync(turnSpot(h, Object.assign({ turnSolver: true, turnIterations: 20, toCall: 0, inPosition: false, pot: 40, stack: 120,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'call', turn: '' } }], heroActions: { pre: 'call', flop: 'bet' } }, x)));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  assert.strictEqual(E.RIVER_LINE.turn, true);
  for (const h of ['Th Td', 'Ad Kd']) {
    const m = spot(h), t = spot(h, { riverLine: true });
    assert.strictEqual(m.solver.kind, 'turn');
    assert.notDeepStrictEqual(evs(t), evs(m), h);
    // Without the turn part, or with a guard nobody reaches, the turn is as it was.
    assert.deepStrictEqual(evs(spot(h, { riverLine: { turn: false } })), evs(m), h);
    assert.deepStrictEqual(evs(spot(h, { riverLine: { guard: 1.01 } })), evs(m), h);
    // The player's own answers reach the turn too.
    const list = Array.from({ length: 30 }, (_, i) => ({ y: 1, b: 40, t: i + 1 }));
    const own = spot(h, { riverLine: true, opponents: [{ name: 'V', tally: { rvAns: list }, actions: { pre: 'raise', flop: 'call', turn: '' } }] });
    assert.notDeepStrictEqual(evs(own), evs(t), h + ' own');
  }
});

test('RIVER_LINE oop: out of position only; in position the advice is main\'s, bit for bit', () => {
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev, x.foldP]);
  assert.strictEqual(E.RIVER_LINE.oop, false);
  // River, in position (checked to hero): main's advice; with oop off the line applies as before.
  const ip = (hero, extra) => E.analyzeSync(riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'call', flop: 'checkcall', turn: 'checkcall', river: 'check' }, sizes: {} }],
    heroActions: { pre: 'raise', flop: 'bet', turn: 'bet' }, riverIterations: 300 }, extra)));
  const mIP = ip('Ks Qs'), oIP = ip('Ks Qs', { riverLine: { oop: true } });
  assert.deepStrictEqual(evs(oIP), evs(mIP));
  assert.strictEqual(oIP.riverLine, undefined);
  assert.notDeepStrictEqual(evs(ip('Ks Qs', { riverLine: true })), evs(mIP));
  // River, out of position (hero first to act): the same as the line everywhere.
  const oop = (hero, extra) => E.analyzeSync(riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'check', river: '' }, sizes: {} }],
    heroActions: { pre: 'call', flop: 'call', turn: 'bet' }, riverIterations: 300 }, extra)));
  const lO = oop('Ks Qs', { riverLine: true }), oO = oop('Ks Qs', { riverLine: { oop: true } });
  assert.notDeepStrictEqual(evs(lO), evs(oop('Ks Qs')));
  assert.deepStrictEqual(evs(oO), evs(lO));
  assert.deepStrictEqual(oO.riverLine, lO.riverLine);
  assert.ok(oO.riverLine && oO.riverLine.eq >= E.RIVER_LINE.guard);
  // Behind the range, main's.
  assert.deepStrictEqual(evs(oop('6d 5d', { riverLine: { oop: true } })), evs(oop('6d 5d')));
  // Turn: in position the turn part is off; out of position it is the turn part as before.
  const turn = (h, ipos, x) => E.analyzeSync(turnSpot(h, Object.assign({ turnSolver: true, turnIterations: 20, toCall: 0, inPosition: ipos, pot: 40, stack: 120,
    opponents: [{ name: 'V', tally: {}, actions: ipos ? { pre: 'raise', flop: 'call', turn: 'check' } : { pre: 'raise', flop: 'call', turn: '' } }],
    heroActions: { pre: 'call', flop: 'bet' } }, x)));
  const tevs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const tO = turn('Th Td', false, { riverLine: { oop: true } });
  assert.strictEqual(tO.solver.kind, 'turn');
  assert.deepStrictEqual(tevs(tO), tevs(turn('Th Td', false, { riverLine: true })));
  assert.notDeepStrictEqual(tevs(tO), tevs(turn('Th Td', false)));
  const tI = turn('Th Td', true, { riverLine: { oop: true } });
  assert.strictEqual(tI.solver.kind, 'turn');
  assert.deepStrictEqual(tevs(tI), tevs(turn('Th Td', true)));
  assert.notDeepStrictEqual(tevs(turn('Th Td', true, { riverLine: true })), tevs(turn('Th Td', true)));
});

test('RIVER_CHECK_LINE: after hero\'s out-of-position river check their bet follows a line in hand strength at the read\'s rate; behind the range nothing changes', () => {
  // Hero out of position on the river against a player who bet the flop and turn.
  const spot = (hero, extra) => riverSpot(hero, Object.assign({ toCall: 0, pot: 200, seed: 5, heroPotTilt: false, inPosition: false,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet', river: '' }, sizes: {} }],
    heroActions: { pre: 'call', flop: 'call', turn: 'call' }, riverIterations: 300 }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev, x.foldP]);
  // Off by default (RIVER_CHECK_LINE.on) until the simulator has judged it; false and the default are the same.
  assert.strictEqual(E.RIVER_CHECK_LINE.on, false);
  assert.deepStrictEqual(evs(E.analyzeSync(spot('Kc 8c', { riverCheckLine: false }))), evs(E.analyzeSync(spot('Kc 8c'))));
  assert.strictEqual(E.analyzeSync(spot('Kc 8c')).checkLine, undefined);
  // Ahead of their range: the check's value moves, and the result says so.
  for (const h of ['Kc 8c', 'As 9s']) {
    const m = E.analyzeSync(spot(h)), c = E.analyzeSync(spot(h, { riverCheckLine: true }));
    const chk = (r) => r.ranked.find((x) => x.kind === 'check').ev;
    assert.ok(Math.abs(chk(c) - chk(m)) > 0.5, `${h} ${chk(m)} -> ${chk(c)}`);
    assert.ok(c.checkLine && c.checkLine.eq >= E.RIVER_CHECK_LINE.guard, h);
    // A guard nobody reaches turns it into main; an object turns it on.
    assert.deepStrictEqual(evs(E.analyzeSync(spot(h, { riverCheckLine: { guard: 1.01 } }))), evs(m), h);
    assert.deepStrictEqual(evs(E.analyzeSync(spot(h, { riverCheckLine: {} }))), evs(c), h);
  }
  // Air and bluff-catchers: behind the range the advice is main's, bit for bit.
  for (const h of ['Qs Js', '6d 5d']) {
    const a = E.analyzeSync(spot(h, { riverCheckLine: true }));
    assert.deepStrictEqual(evs(a), evs(E.analyzeSync(spot(h))), h);
    assert.strictEqual(a.checkLine, undefined);
  }
  // In position (they checked to hero), facing a bet and multiway: unchanged.
  const ip = (extra) => E.analyzeSync(spot('Kc 8c', Object.assign({ inPosition: true,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet', river: 'check' }, sizes: {} }] }, extra)));
  assert.deepStrictEqual(evs(ip({ riverCheckLine: true })), evs(ip()));
  const facing = (extra) => E.analyzeSync(riverSpot('Kc 8c', Object.assign({ seed: 5, heroPotTilt: false }, extra)));
  assert.deepStrictEqual(evs(facing({ riverCheckLine: true })), evs(facing()));
  const mw = (extra) => E.analyzeSync(Object.assign(spot('Kc 8c', extra), { iterations: 1500 }, {
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'bet', turn: 'bet', river: '' }, sizes: {} },
      { name: 'W', tally: {}, actions: { pre: 'call', flop: 'call', turn: 'call', river: '' }, sizes: {} }] }));
  assert.deepStrictEqual(evs(mw({ riverCheckLine: true })), evs(mw()));
  // With the answer line too: one solve carries both.
  const both = E.analyzeSync(spot('Kc 8c', { riverCheckLine: true, riverLine: true }));
  assert.ok(both.checkLine && both.riverLine, JSON.stringify([both.checkLine, both.riverLine]));
  // The hand log keeps it, through both panels' slim.
  const c = E.analyzeSync(spot('Kc 8c', { riverCheckLine: true }));
  const fs = require('fs'), vm = require('vm');
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8');
  const i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  const logged = (res) => {
    const t = new T({ players: {} });
    t.hand = { board: [], finished: false };
    t.noteAdvice('Check', 0, res);
    return t.hand.advice[0].checkLine;
  };
  assert.deepStrictEqual(logged(c), c.checkLine);
  assert.deepStrictEqual(logged(extSlim(c)), c.checkLine, 'extension');
  assert.deepStrictEqual(logged(usSlim(c)), c.checkLine, 'userscript');
  assert.strictEqual(logged(E.analyzeSync(spot('Kc 8c'))), undefined);
});

test('RIVER_CHECK_LINE: the line (checkLineBet) and the shift that keeps a bet rate (checkLineShift)', () => {
  const L = E.RIVER_CHECK_LINE;
  // Rises with strength (soft: a strong hand checks now and then), with a small bluff part at the bottom.
  const val = (a) => 1 / (1 + Math.exp(-(a - L.tv) / L.wv));
  assert.ok(E.checkLineBet(L, 0.95, 0) > 0.75 && E.checkLineBet(L, 0.5, 0) < 0.3 && E.checkLineBet(L, 0.8, 0) > E.checkLineBet(L, 0.6, 0));
  assert.ok(E.checkLineBet(L, 0.1, 0) - val(0.1) > 0.08 && E.checkLineBet(L, 0.5, 0) - val(0.5) < 0.01);
  assert.ok(E.checkLineBet(L, 0.1, 0) <= L.bl + 0.1);
  // A positive shift bets less at every strength.
  for (const a of [0.2, 0.5, 0.8]) assert.ok(E.checkLineBet(L, a, 0.2) < E.checkLineBet(L, a, 0));
  const n = 300, abs = new Float64Array(n), w = new Float64Array(n);
  for (let i = 0; i < n; i++) { abs[i] = i / n; w[i] = (i % 5) + (i > 200 ? 3 : 0); }
  const rate = (sh) => { let W = 0, B = 0; for (let i = 0; i < n; i++) { W += w[i]; B += w[i] * E.checkLineBet(L, abs[i], sh); } return B / W; };
  for (const t of [0.15, 0.3, 0.45, 0.6]) assert.ok(Math.abs(rate(E.checkLineShift(L, w, abs, n, t)) - t) < 1e-6, 'target ' + t);
});

test('RIVER_CHECK_LINE turn: the turn solver\'s river subgames read the line after hero\'s river check where hero\'s hand is ahead', () => {
  const spot = (h, x) => E.analyzeSync(turnSpot(h, Object.assign({ turnSolver: true, turnIterations: 20, toCall: 0, inPosition: false, pot: 40, stack: 120,
    opponents: [{ name: 'V', tally: {}, actions: { pre: 'raise', flop: 'call', turn: '' } }], heroActions: { pre: 'call', flop: 'bet' } }, x)));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  assert.strictEqual(E.RIVER_CHECK_LINE.turn, true);
  for (const h of ['Th Td', 'Ad Kd']) {
    const m = spot(h), t = spot(h, { riverCheckLine: true });
    assert.strictEqual(m.solver.kind, 'turn');
    assert.notDeepStrictEqual(evs(t), evs(m), h);
    // Without the turn part, or with a guard nobody reaches, the turn is as it was.
    assert.deepStrictEqual(evs(spot(h, { riverCheckLine: { turn: false } })), evs(m), h);
    assert.deepStrictEqual(evs(spot(h, { riverCheckLine: { guard: 1.01 } })), evs(m), h);
  }
  // In position hero never checks first on the river: unchanged.
  const ip = (x) => E.analyzeSync(turnSpot('Th Td', Object.assign({ turnSolver: true, turnIterations: 20 }, x)));
  assert.deepStrictEqual(evs(ip({ riverCheckLine: true })), evs(ip()));
});

test('Mark mode part 2 (checkedTo): the tracker keeps each player\'s chances to bet after hero\'s check heads-up, the same from stored hands', () => {
  // Random two- and three-handed hands through one tracker; the list against the hand log read on its own.
  const r = F.rng32(20261209);
  const live = new T({ players: {} });
  for (let h = 0; h < 120; h++) { const hand = F.randomHand(r, { players: 2 + (h % 2) }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const want = {};
  for (const e of live.db.history) {
    const out = new Set();
    let st = null, heroChecked = false;
    for (const x of e.log) {
      if (!x.act || x.act === 'sb' || x.act === 'bb') continue;
      if (x.st !== st) { st = x.st; heroChecked = false; }
      const liveNow = e.players.filter((p) => !out.has(p.name)).length;
      if (x.st !== 'pre' && !x.hero && !(x.facing > 0) && (x.act === 'check' || x.act === 'bet') && heroChecked && liveNow === 2) (want[x.who] || (want[x.who] = [])).push([{ flop: 3, turn: 4, river: 5 }[x.st], x.act === 'bet' ? 1 : 0]);
      if (x.hero && x.act === 'check') heroChecked = true;
      if (x.act === 'fold') out.add(x.who);
    }
  }
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.chkTo || []).length) got[rec.name] = rec.tally.chkTo.map((a) => [a.n, a.y]);
  assert.ok(Object.values(want).reduce((a, l) => a + l.length, 0) >= 20, 'enough chances: ' + JSON.stringify(Object.values(want).map((l) => l.length)));
  assert.deepStrictEqual(got, want);
  for (const rec of Object.values(live.db.players)) for (const a of rec.tally.chkTo || []) assert.ok([3, 4, 5].includes(a.n) && (a.y === 0 || a.y === 1) && a.t > 0, JSON.stringify(a));
  // Stored hands give the same lists (tagChkTo), for reads saved before this version.
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.chkTo = [];
  assert.strictEqual(t2.tagChkTo(live.db.history), Object.values(want).reduce((a, l) => a + l.length, 0));
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.chkTo.map((a) => [a.n, a.y]), (rec.tally.chkTo || []).map((a) => [a.n, a.y]), rec.name);
  // Out of decay, part of a blank tally, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.chkTo, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).chkTo, []);
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { chkTo: [{ n: 4, y: 1, t: 1 }, { n: 5, y: 0, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { chkTo: [{ n: 3, y: 1, t: 3 }] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').chkTo.map((x) => x.t), [1, 3, 5]);
});

test('Mark mode part 2 (checkedTo): hero first to act against Mark alone meets his own bet rate after a check', () => {
  const C2 = (s) => s.split(' ').map(E.parseCard);
  const L = (n, st, y) => Array.from({ length: n }, (_, i) => ({ n: st, y, t: i + 1 }));
  // The rate: his own count on that street with k chances at the read's rate behind it.
  assert.deepStrictEqual(E.markCheckedRate(undefined, 4, 0.4), { rate: 0.4, n: 0, bets: 0 });
  assert.deepStrictEqual(E.markCheckedRate(L(30, 4, 0).concat(L(10, 4, 1), L(50, 5, 1)), 4, 0.4), { rate: (10 + E.MARK_CHECKED.k * 0.4) / (40 + E.MARK_CHECKED.k), n: 40, bets: 10 });
  assert.ok(Math.abs(E.markCheckedRate(L(20, 3, 1), 3, 0.2, { k: 20 }).rate - 0.6) < 1e-12);
  const T2 = { bet: 30, check: 30, call: 20, raise: 5, fold: 10 };
  const raw = (hero, list, extra, opp) => E.analyzeSync(Object.assign({ hero: C2(hero), board: C2('Kh 8d 3c 5s'), pot: 40, toCall: 0, stack: 280, bigBlind: 2, inPosition: false,
    heroActions: { pre: 'raise', flop: 'bet' }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'blinds', mix: false, seed: 7, iterations: 4000,
    opponents: [Object.assign({ name: 'M', tally: Object.assign({}, T2, { chkTo: list }), actions: { pre: 'call', flop: 'call', turn: '' }, sizes: {}, position: 'late', committed: 20, stack: 280, profile: 'mark' }, opp)] }, extra));
  // Part 2 alone: `spot` switches it off unless `extra` says otherwise, and part 3 off throughout (its own test below).
  const OFF = { markMode: { checkedTo: false, riverBets: false } }, ON = { markMode: { checkedTo: true, riverBets: false } };
  const G0 = { markMode: { checkedTo: { guard: 0 }, riverBets: false } };
  const spot = (hero, list, extra, opp) => raw(hero, list, Object.assign({}, OFF, extra), opp);
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const chk = (r) => r.ranked.find((x) => x.kind === 'check').ev;
  // On by default since v1.8.61 (MARK_MODE.parts.checkedTo). Switched off, his list alone changes nothing.
  assert.strictEqual(E.MARK_MODE.parts.checkedTo, true);
  const off = spot('Ks Kd', L(40, 4, 0));
  assert.deepStrictEqual(evs(off), evs(spot('Ks Kd', [])));
  assert.deepStrictEqual(off.markMode, { parts: [] });
  // On: a set checks to a player who bets the turn about half the time by the read; against one who never bets when
  // checked to, the check is worth far less and the bet is the pick.
  const never = spot('Ks Kd', L(40, 4, 0), ON);
  assert.strictEqual(off.best.kind, 'check');
  assert.strictEqual(never.best.kind, 'bet');
  // The default (no markMode in the input) is that bet.
  const dflt = raw('Ks Kd', L(40, 4, 0));
  assert.deepStrictEqual(evs(dflt), evs(never));
  assert.deepStrictEqual(dflt.markMode.parts, ['checkedTo']);
  assert.deepStrictEqual(dflt.markMode.used, never.markMode.used);
  assert.ok(chk(never) < chk(off) - 10, `check ${chk(off)} -> ${chk(never)}`);
  // One way only: a player who bets more than the read when checked to keeps the read's rate (a higher one would add
  // weak bets, not value bets), and weak hands gain no bet from the part.
  const always = spot('Ks Kd', L(40, 4, 1), ON);
  assert.deepStrictEqual(evs(always), evs(off));
  assert.deepStrictEqual(always.markMode, { parts: ['checkedTo'] });
  // Only with a made hand ahead of his range (v1.8.59, MARK_CHECKED.guard 0.5): behind it the advice is main's, so the
  // part can't add a bet with a weak hand. { guard: 0 } is the v1.8.58 rule, where a weak hand's check gained (he bets
  // less, so it sees more free cards) and its bets' EVs stayed.
  assert.strictEqual(E.MARK_CHECKED.guard, 0.5);
  const airOff = spot('7s 6s', L(40, 4, 0));
  for (const hand of ['7s 6s', 'Qd Jc', 'Ad 2c']) {
    const g = spot(hand, L(40, 4, 0), ON);
    assert.deepStrictEqual(evs(g), evs(spot(hand, L(40, 4, 0))), hand);
    assert.deepStrictEqual(g.markMode, { parts: ['checkedTo'] }, hand);
  }
  const air = spot('7s 6s', L(40, 4, 0), G0);
  assert.ok(chk(air) > chk(airOff), `air's check ${chk(airOff)} -> ${chk(air)}`);
  assert.deepStrictEqual(evs(air).filter((x) => x[0] !== 'check'), evs(airOff).filter((x) => x[0] !== 'check'));
  assert.strictEqual(air.markMode.used.checkedTo.ahead, undefined);
  const u = never.markMode.used.checkedTo;
  assert.deepStrictEqual(never.markMode.parts, ['checkedTo']);
  assert.strictEqual(u.n, 40);
  assert.ok(u.ahead > 0.9, JSON.stringify(u));
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 0), G0)), evs(never));
  assert.ok(Math.abs(u.rate - (E.MARK_CHECKED.k * u.read) / (40 + E.MARK_CHECKED.k)) < 2e-3 && u.read > 0.2, JSON.stringify(u));
  // The bets' EVs don't move (only what follows hero's check does).
  assert.deepStrictEqual(evs(never).filter((x) => x[0] !== 'check'), evs(off).filter((x) => x[0] !== 'check'));
  // The turn solver takes the rate too.
  const ts = { turnSolver: true, turnIterations: 12 };
  const tOff = spot('Ks Kd', L(40, 4, 0), ts), tOn = spot('Ks Kd', L(40, 4, 0), Object.assign({}, ON, ts));
  assert.strictEqual(tOn.solver.kind, 'turn');
  assert.ok(chk(tOn) < chk(tOff) - 5, `turn solver check ${chk(tOff)} -> ${chk(tOn)}`);
  // Only his chances on this street count; with none the read stands and nothing is used.
  for (const list of [L(40, 5, 0), L(40, 3, 0), []]) {
    const r = spot('Ks Kd', list, ON);
    assert.deepStrictEqual(evs(r), evs(off));
    assert.deepStrictEqual(r.markMode, { parts: ['checkedTo'] });
  }
  // Not for anyone else, with Mark mode off, once he has acted on the street, facing his bet, or with a third player in.
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 0), ON, { profile: undefined })), evs(spot('Ks Kd', [], null, { profile: undefined })));
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 0), { markMode: false })), evs(spot('Ks Kd', [], null, { profile: undefined })));
  const ip = (extra) => spot('Ks Kd', L(40, 4, 0), Object.assign({ inPosition: true }, extra), { actions: { pre: 'call', flop: 'call', turn: 'check' } });
  assert.deepStrictEqual(evs(ip(ON)), evs(ip()));
  assert.strictEqual(ip(ON).markMode.used, undefined);
  const facing = (extra) => spot('Ks Kd', L(40, 4, 0), Object.assign({ inPosition: true, toCall: 20, pot: 60 }, extra), { actions: { pre: 'call', flop: 'call', turn: 'bet' }, sizes: { turn: 0.5 }, bet: 20 });
  assert.deepStrictEqual(evs(facing(ON)), evs(facing()));
  const mw = (extra) => E.analyzeSync(Object.assign({ hero: C2('Ks Kd'), board: C2('Kh 8d 3c 5s'), pot: 60, toCall: 0, stack: 280, bigBlind: 2, inPosition: false, mix: false, seed: 7, iterations: 3000,
    opponents: [{ name: 'M', tally: Object.assign({}, T2, { chkTo: L(40, 4, 0) }), actions: { pre: 'call', flop: 'call', turn: '' }, profile: 'mark' }, { name: 'J', tally: T2, actions: { pre: 'call', flop: 'call', turn: '' } }] }, extra));
  assert.deepStrictEqual(evs(mw(ON)), evs(mw(OFF)));
  // The hand log's advice says what the part did.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Bet', 60, never);
  assert.deepStrictEqual(t.hand.advice[0].markMode, { on: true, parts: ['checkedTo'], used: { checkedTo: u } });
});

test('Tada mode T1 (checkedTo): Mark mode part 2\'s rule for Tada, on for him since v1.8.80, from his own chances after hero\'s check, once he has 20 (v1.8.81)', () => {
  const C2 = (s) => s.split(' ').map(E.parseCard);
  const L = (n, st, y) => Array.from({ length: n }, (_, i) => ({ n: st, y, t: i + 1 }));
  const T2 = { bet: 30, check: 30, call: 20, raise: 5, fold: 10 };
  const spot = (hero, list, profile, extra, opp) => E.analyzeSync(Object.assign({ hero: C2(hero), board: C2('Kh 8d 3c 5s'), pot: 40, toCall: 0, stack: 280, bigBlind: 2, inPosition: false,
    heroActions: { pre: 'raise', flop: 'bet' }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'blinds', mix: false, seed: 7, iterations: 4000,
    markMode: { checkedTo: false, riverBets: false }, tadaMode: { checkedTo: false, foldBefore: false },
    opponents: [Object.assign({ name: 'T', tally: Object.assign({}, T2, { chkTo: list }), actions: { pre: 'call', flop: 'call', turn: '' }, sizes: {}, position: 'late', committed: 20, stack: 280, profile }, opp)] }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const ON = { tadaMode: { checkedTo: true, foldBefore: false } };
  assert.strictEqual(E.TADA_MODE.parts.checkedTo, true);
  assert.deepStrictEqual(E.TADA_CHECKED, { k: 10, guard: 0.5, min: 20 });
  // Off: his list changes nothing.
  const off = spot('Ks Kd', L(40, 4, 0), 'tada');
  assert.deepStrictEqual(evs(off), evs(spot('Ks Kd', [], 'tada')));
  assert.deepStrictEqual(off.tadaMode, { parts: [] });
  // The gate (`min`, 20 since v1.8.81): under 20 of his chances on this street the part waits, main's advice bit for bit;
  // chances on other streets don't count. { min: 0 } is v1.8.80's rule (no gate).
  for (const list of [L(19, 4, 0), L(19, 4, 0).concat(L(30, 3, 0), L(30, 5, 0))]) {
    const w = spot('Ks Kd', list, 'tada', ON);
    assert.deepStrictEqual(evs(w), evs(off));
    assert.ok(!w.tadaMode.used, JSON.stringify(w.tadaMode));
  }
  assert.strictEqual(spot('Ks Kd', L(20, 4, 0), 'tada', ON).tadaMode.used.checkedTo.n, 20);
  assert.strictEqual(spot('Ks Kd', L(19, 4, 0), 'tada', { tadaMode: { checkedTo: { min: 0 }, foldBefore: false } }).tadaMode.used.checkedTo.n, 19);
  // On: the same advice as Mark mode's part 2 on the same spot and list, with Tada mode's own `used`.
  const on = spot('Ks Kd', L(40, 4, 0), 'tada', ON);
  const mk = spot('Ks Kd', L(40, 4, 0), 'mark', { markMode: { checkedTo: true, riverBets: false } });
  assert.deepStrictEqual(evs(on), evs(mk));
  assert.strictEqual(on.best.kind, 'bet');
  assert.strictEqual(off.best.kind, 'check');
  assert.deepStrictEqual(on.tadaMode, { parts: ['checkedTo'], used: { checkedTo: mk.markMode.used.checkedTo } });
  assert.strictEqual(on.markMode, null);
  // On by default since v1.8.80 (T2 on the flop rides along and doesn't act on the turn).
  const dflt = spot('Ks Kd', L(40, 4, 0), 'tada', { tadaMode: undefined });
  assert.deepStrictEqual(evs(dflt), evs(on));
  assert.deepStrictEqual(dflt.tadaMode, { parts: ['checkedTo', 'foldBefore'], used: on.tadaMode.used });
  // k and guard from the input: k 3 moves the rate further from the read.
  const k3 = spot('Ks Kd', L(40, 4, 0), 'tada', { tadaMode: { checkedTo: { k: 3 }, foldBefore: false } });
  assert.ok(k3.tadaMode.used.checkedTo.rate < on.tadaMode.used.checkedTo.rate, JSON.stringify([k3.tadaMode.used, on.tadaMode.used]));
  // Value only: behind his range the advice is main's bit for bit, and one way only (a player who bets more keeps the read).
  for (const hand of ['7s 6s', 'Qd Jc']) assert.deepStrictEqual(evs(spot(hand, L(40, 4, 0), 'tada', ON)), evs(spot(hand, L(40, 4, 0), 'tada')), hand);
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 1), 'tada', ON)), evs(off));
  // Flop and river too; not for an untagged player, with Tada mode ignored, or in position.
  const flop = (extra) => spot('Ks Kd', L(40, 3, 0), 'tada', Object.assign({ board: C2('Kh 8d 3c'), heroActions: { pre: 'raise' } }, extra), { actions: { pre: 'call', flop: '' } });
  assert.ok(flop(ON).tadaMode.used && flop(ON).tadaMode.used.checkedTo.n === 40);
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 0), undefined, ON)), evs(spot('Ks Kd', [], undefined)));
  assert.deepStrictEqual(evs(spot('Ks Kd', L(40, 4, 0), 'tada', Object.assign({ tadaMode: false }, {}))), evs(spot('Ks Kd', [], undefined)));
  const ip = (extra) => spot('Ks Kd', L(40, 4, 0), 'tada', Object.assign({ inPosition: true }, extra), { actions: { pre: 'call', flop: 'call', turn: 'check' } });
  assert.deepStrictEqual(evs(ip(ON)), evs(ip()));
  // The hand log keeps it.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Bet', 60, on);
  assert.deepStrictEqual(t.hand.advice[0].tadaMode, { on: true, parts: ['checkedTo'], used: { checkedTo: on.tadaMode.used.checkedTo } });
});

test('Tada mode T2 cell 1 (foldBefore): his fold to hero\'s bet before he has acted, from his own answers, down only; on for the flop since v1.8.80, once he has 20 answers (v1.8.81)', () => {
  const C2 = (s) => s.split(' ').map(E.parseCard);
  // His answers: cell 'u' (not acted), hero the bettor, heads-up, on street n, at the read's P(fold) p; y 0 fold / 1 call.
  const A = (cnt, n, y, extra) => Array.from({ length: cnt }, (_, i) => Object.assign({ n, f: 0.5, b: 6, k: 2, h: 1, c: 'u', p: 0.4, y, t: i + 1 }, extra));
  const T2 = { bet: 30, check: 30, call: 20, raise: 5, fold: 10 };
  const spot = (hero, list, profile, extra, opp) => E.analyzeSync(Object.assign({ hero: C2(hero), board: C2('Kh 8d 3c'), pot: 20, toCall: 0, stack: 290, bigBlind: 2, inPosition: false,
    heroActions: { pre: 'raise' }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'blinds', mix: false, seed: 7, iterations: 4000,
    markMode: { checkedTo: false, riverBets: false }, tadaMode: { checkedTo: false, foldBefore: false },
    opponents: [Object.assign({ name: 'T', tally: Object.assign({}, T2, { ans: list }), actions: { pre: 'call', flop: '' }, sizes: {}, position: 'late', committed: 10, stack: 290, profile }, opp)] }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const folds = (r) => r.scenarios.filter((x) => x.kind === 'bet').map((x) => x.foldPct);
  const ON = { tadaMode: { checkedTo: false, foldBefore: true } };
  assert.deepStrictEqual(E.TADA_FOLD_BEFORE, { sd: 0.5, streets: [3, 4], min: 20, list: 'ansHero' });
  // The offset: calls at a read of 0.4 pull it down, folds can't push it up, other cells and multiway answers don't count.
  const o1 = E.foldBeforeOdds(A(30, 3, 1), E.TADA_FOLD_BEFORE);
  assert.ok(o1.u < -0.5 && o1.n === 30 && o1.fold === 0 && Math.abs(o1.read - 0.4) < 1e-9, JSON.stringify(o1));
  const o0 = E.foldBeforeOdds(A(30, 3, 0), E.TADA_FOLD_BEFORE);
  assert.ok(o0.u === 0 && o0.odds === 1 && o0.n === 30 && o0.fold === 1 && Math.abs(o0.read - 0.4) < 1e-9, JSON.stringify(o0));
  assert.strictEqual(E.foldBeforeOdds(A(10, 3, 1, { c: 'k' }).concat(A(10, 3, 1, { k: 3 }), A(10, 3, 1, { h: 0 }), A(10, 5, 1)), E.TADA_FOLD_BEFORE).n, 0);
  assert.ok(E.foldBeforeOdds(A(30, 3, 1), { sd: 0.2, streets: [3, 4] }).u > o1.u);
  // Off: his list changes nothing.
  const off = spot('Ks Qd', A(30, 3, 1), 'tada');
  assert.deepStrictEqual(evs(off), evs(spot('Ks Qd', [], 'tada')));
  // On: he folds less to every bet size this street, and the result says by how much and from what.
  const on = spot('Ks Qd', A(30, 3, 1), 'tada', ON);
  const fOn = folds(on), fOff = folds(off);
  assert.ok(fOn.length > 0 && fOn.every((x, i) => x < fOff[i] - 1e-9), JSON.stringify([fOn, fOff]));
  assert.deepStrictEqual(on.tadaMode.parts, ['foldBefore']);
  assert.deepStrictEqual(on.tadaMode.used.foldBefore, { u: Math.round(o1.u * 1000) / 1000, n: 30, fold: 0, read: 0.4 });
  // On by default since v1.8.80 on the flop only (T1 rides along; no list of his checks here, so it waits).
  const dflt = spot('Ks Qd', A(30, 3, 1), 'tada', { tadaMode: undefined });
  assert.deepStrictEqual(evs(dflt), evs(on));
  assert.deepStrictEqual(dflt.tadaMode, { parts: ['checkedTo', 'foldBefore'], used: on.tadaMode.used });
  // Down only: a player who folds more than read keeps the read, bit for bit.
  assert.deepStrictEqual(evs(spot('Ks Qd', A(30, 3, 0), 'tada', ON)), evs(off));
  // The gate (`min`, 20 since v1.8.81): under 20 answers on these streets the part waits, main's advice bit for bit;
  // answers on a street the part leaves out don't open it (flop only, 19 flop and 30 turn answers). { min: 0 } is
  // v1.8.80's rule (no gate).
  const G = (o) => ({ tadaMode: { checkedTo: false, foldBefore: Object.assign({}, o) } });
  const w19 = spot('Ks Qd', A(19, 3, 1), 'tada', ON);
  assert.deepStrictEqual(evs(w19), evs(off));
  assert.ok(!w19.tadaMode.used, JSON.stringify(w19.tadaMode));
  assert.strictEqual(spot('Ks Qd', A(20, 3, 1), 'tada', ON).tadaMode.used.foldBefore.n, 20);
  assert.strictEqual(spot('Ks Qd', A(19, 3, 1), 'tada', G({ min: 0 })).tadaMode.used.foldBefore.n, 19);
  assert.ok(!spot('Ks Qd', A(19, 3, 1).concat(A(30, 4, 1)), 'tada', G({ streets: [3] })).tadaMode.used);
  // `list` 'ansHero' (the default since v1.8.81) reads his answers from tally.ansHero; 'ans' (v1.8.80) from tally.ans. A
  // tally without ansHero (an input from an older tracker) is read from tally.ans.
  const sep = { tally: Object.assign({}, T2, { ans: [], ansHero: A(30, 3, 1) }) };
  assert.ok(!spot('Ks Qd', [], 'tada', G({ list: 'ans' }), sep).tadaMode.used);
  const viaHero = spot('Ks Qd', [], 'tada', ON, sep);
  assert.deepStrictEqual(viaHero.tadaMode.used.foldBefore, on.tadaMode.used.foldBefore);
  assert.deepStrictEqual(evs(viaHero), evs(on));
  assert.deepStrictEqual(evs(spot('Ks Qd', [], 'tada', G({ list: 'ans' }), { tally: Object.assign({}, T2, { ans: A(30, 3, 1), ansHero: [] }) })), evs(on));
  // The turn too; not the river, not after he checked (hero in position), not for an untagged player or with Tada mode off.
  const turn = (extra, list) => spot('Ks Qd', list, 'tada', Object.assign({ board: C2('Kh 8d 3c 5s'), heroActions: { pre: 'raise', flop: 'bet' } }, extra), { actions: { pre: 'call', flop: 'call', turn: '' } });
  assert.ok(turn(ON, A(30, 4, 1)).tadaMode.used.foldBefore.n === 30);
  assert.ok(folds(turn(ON, A(30, 4, 1))).every((x, i) => x < folds(turn({}, A(30, 4, 1)))[i]));
  const turnDflt = turn({ tadaMode: undefined }, A(30, 4, 1));
  assert.deepStrictEqual(evs(turnDflt), evs(turn({}, A(30, 4, 1))));
  assert.ok(!turnDflt.tadaMode.used, JSON.stringify(turnDflt.tadaMode));
  const river = (extra) => spot('Ks Qd', A(30, 5, 1).concat(A(30, 3, 1)), 'tada', Object.assign({ board: C2('Kh 8d 3c 5s 2h'), heroActions: { pre: 'raise', flop: 'bet', turn: 'check' } }, extra), { actions: { pre: 'call', flop: 'call', turn: 'check', river: '' } });
  assert.deepStrictEqual(evs(river(ON)), evs(river()));
  assert.ok(!river(ON).tadaMode.used);
  const ip = (extra) => spot('Ks Qd', A(30, 3, 1), 'tada', Object.assign({ inPosition: true }, extra), { actions: { pre: 'call', flop: 'check' } });
  assert.deepStrictEqual(evs(ip(ON)), evs(ip()));
  assert.deepStrictEqual(evs(spot('Ks Qd', A(30, 3, 1), undefined, ON)), evs(spot('Ks Qd', [], undefined)));
  assert.deepStrictEqual(evs(spot('Ks Qd', A(30, 3, 1), 'tada', { tadaMode: false })), evs(spot('Ks Qd', [], undefined)));
  // With T1 on as well both apply (his check-to rate on this street is T1's, his answer to the bet T2's).
  const both = spot('Ks Qd', A(30, 3, 1), 'tada', { tadaMode: { foldBefore: true, checkedTo: true } });
  assert.deepStrictEqual(both.tadaMode.parts, ['checkedTo', 'foldBefore']);
  assert.ok(both.tadaMode.used.foldBefore);
});

test('Tada mode F4 (pf2, huPre): preflop at two-player tables kept apart, the same from stored hands; his read moved there', () => {
  // Random two- to four-handed hands: pf2 holds the two-player hands' entries of pfRecent, in order; stored hands agree.
  const r = F.rng32(20261215);
  const live = new T({ players: {} });
  live.predictor = E.makePredictor(() => 'typical', () => live.poolTally());
  const seats = [];
  for (let h = 0; h < 140; h++) { const n = 2 + (h % 3); seats.push(n); const hand = F.randomHand(r, { players: n }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const ids = Object.keys(live.db.players).filter((id) => (live.db.players[id].tally.pfRecent || []).length);
  assert.ok(ids.length >= 2);
  let n2 = 0;
  for (const id of ids) {
    const t = live.db.players[id].tally;
    const two = live.db.history.filter((e) => e.players.length === 2 && e.players.some((p) => !p.hero && p.name === live.db.players[id].name));
    assert.strictEqual(t.pf2.length, two.length, id);
    n2 += t.pf2.length;
    // Each pf2 entry is the pfRecent entry of the same hand (same read and action).
    const key = (a) => [a.f, a.r, a.y, a.t].join('|');
    const pr = new Set(t.pfRecent.map(key));
    for (const a of t.pf2) assert.ok(pr.has(key(a)), JSON.stringify(a));
  }
  assert.ok(n2 > 20, 'two-player hands: ' + n2);
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rr of Object.values(t2.db.players)) rr.tally.pf2 = [];
  t2.predictor = E.makePredictor(() => 'typical', () => t2.poolTally());
  assert.strictEqual(t2.tagPfRecent(live.db.history, 'pf2'), n2);
  // By name (the fuzz reuses names over accounts, so stored hands map a name to one of them): the same hands, in order.
  const byName = (db) => { const o = {}; for (const rr of Object.values(db.players)) for (const a of rr.tally.pf2 || []) (o[rr.name] || (o[rr.name] = [])).push(a); for (const k of Object.keys(o)) o[k] = o[k].sort((x, y) => x.t - y.t).map((a) => a.y); return o; };
  assert.deepStrictEqual(byName(t2.db), byName(live.db));
  for (const id of ids) assert.deepStrictEqual(t2.db.players[id].tally.pfRecent, live.db.players[id].tally.pfRecent, 'pfRecent untouched');
  assert.deepStrictEqual(T.blankTally().pf2, []);
  const tl = T.blankTally();
  const t3 = new T({ players: { a: { name: 'X', tally: Object.assign({}, tl, { pf2: [{ f: 0.5, r: 0.2, y: 2, t: 1 }, { f: 0.5, r: 0.2, y: 0, t: 5 }] }) },
    b: { name: 'X2', tally: Object.assign({}, tl, { pf2: [{ f: 0.5, r: 0.2, y: 1, t: 3 }] }) } } });
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').pf2.map((x) => x.t), [1, 3, 5]);
  // The engine (TADA_MODE.parts.huPre, off): at a two-player table his own two-player hands move his preflop read.
  assert.deepStrictEqual(E.TADA_HU_PRE, { sd: 0.5, sdFold: 0.3, lam: 1, max: 240, carry: 1 });
  const L = (ys, f, rr) => ys.split('').map((y, i) => ({ f: f || 0.5, r: rr || 0.2, y: +y, t: i + 1 }));
  const T2 = { bet: 10, check: 20, call: 14, raise: 4, fold: 6, pfFold: 30, pfCall: 15, pfRaise: 5 };
  const facing = (list, profile, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 9d'), board: [], pot: 9, toCall: 4, stack: 300, bigBlind: 2, inPosition: true,
    mix: false, seed: 7, iterations: 3000, seats: ['A', 'Hero'],
    opponents: [{ name: 'A', tally: Object.assign({}, T2, { pf2: list }), actions: { pre: 'raise' }, committed: 6, stack: 294, profile }] }, extra));
  const ON = { tadaMode: { huPre: true } };
  const evs = (x) => JSON.stringify(x.ranked.map((o) => [o.kind, o.amount, o.ev]));
  const plain = facing([], 'tada'), aggro = facing(L('2'.repeat(30), 0.6, 0.1), 'tada', ON);
  assert.strictEqual(evs(facing(L('2'.repeat(30), 0.6, 0.1), 'tada')), evs(plain), 'off by default');
  assert.ok(aggro.opponents[0].stats.pfr > plain.opponents[0].stats.pfr * 1.5, `pfr ${plain.opponents[0].stats.pfr} -> ${aggro.opponents[0].stats.pfr}`);
  assert.ok(aggro.equity.share > plain.equity.share);
  assert.deepStrictEqual(Object.keys(aggro.tadaMode.used.huPre), ['raise', 'fold', 'n']);
  assert.strictEqual(aggro.tadaMode.used.huPre.n, 30);
  // The same as PF_RECENT's offsets with TADA_HU_PRE's settings.
  const pr = E.pfRecentOdds(L('2'.repeat(30), 0.6, 0.1), E.TADA_HU_PRE);
  assert.strictEqual(aggro.tadaMode.used.huPre.raise, Math.round(pr.raise * 1000) / 1000);
  // Not at a bigger table, not for an untagged player, not with Tada mode off.
  assert.strictEqual(evs(facing(L('2'.repeat(30), 0.6, 0.1), 'tada', Object.assign({ seats: ['A', 'B', 'Hero'] }, ON))), evs(facing([], 'tada', { seats: ['A', 'B', 'Hero'] })));
  assert.strictEqual(evs(facing(L('2'.repeat(30), 0.6, 0.1), undefined, ON)), evs(facing([], undefined)));
  assert.strictEqual(evs(facing(L('2'.repeat(30), 0.6, 0.1), 'tada', { tadaMode: false })), evs(facing([], undefined)));
});

test('Tada mode T3 cell 2 (lines): facing his big third barrel heads-up, his range at his own tilt for it; folds first', () => {
  const C2 = (s) => s.split(' ').map(E.parseCard);
  assert.deepStrictEqual(E.TADA_LINES, { cells: ['barrel'], size: 0.45, k: 15, min: 0, max: 0.75 });
  assert.strictEqual(E.TADA_MODE.parts.lines, false);
  // The cells: a river bet of 45%+ after betting or raising the flop and the turn; a raise after the flop only when asked.
  const BAR = { pre: 'call', flop: 'bet', turn: 'bet', river: 'bet' };
  assert.deepStrictEqual(E.tadaLineCells(BAR, { river: 0.75 }, E.TADA_LINES), ['barrel']);
  assert.deepStrictEqual(E.tadaLineCells(Object.assign({}, BAR, { flop: 'betraise', turn: 'betcall' }), { river: 0.45 }, E.TADA_LINES), ['barrel']);
  assert.deepStrictEqual(E.tadaLineCells(BAR, { river: 0.44 }, E.TADA_LINES), []);
  assert.deepStrictEqual(E.tadaLineCells(Object.assign({}, BAR, { flop: 'check' }), { river: 1 }, E.TADA_LINES), []);
  assert.deepStrictEqual(E.tadaLineCells(Object.assign({}, BAR, { river: 'betraise' }), { river: 1 }, E.TADA_LINES), []);
  assert.deepStrictEqual(E.tadaLineCells({ pre: 'call', flop: 'call', turn: 'raise' }, {}, E.TADA_LINES), []);
  assert.deepStrictEqual(E.tadaLineCells({ pre: 'call', flop: 'call', turn: 'raise' }, {}, Object.assign({}, E.TADA_LINES, { cells: ['barrel', 'raise'] })), ['raise']);
  // His tilt from his line shows: shows that ask for a stronger range lift it (capped, shrunk by k), weaker ones can't
  // push it under none; only shows in the cell, not folded, at a showdown unless every show counts.
  const UP = [-2, -1.4, -0.9, -0.4, 0, 0.4, 0.8, 1.2, 1.5], DOWN = UP.slice().reverse();
  const S = (n, tl, extra) => Array.from({ length: n }, (_, i) => Object.assign({ c: 'AhAd', b: 'Kh8d3c5s2d', a: BAR, z: { flop: 0.5, turn: 0.6, river: 0.8 }, put: 40, sd: 1, f: 0, tl: tl.slice(), t: i + 1 }, extra));
  const st = { tiltAgg: 0, tiltPas: -0.15 }, chip = { slope: 0.14, from: 15 };
  const up = E.tadaLineTilt(S(10, UP), 'barrel', st, chip, E.TADA_LINES, true);
  assert.ok(up.tilt > 0.2 && up.tilt <= 0.75 && up.n === 10 && up.gain > 0, JSON.stringify(up));
  assert.ok(E.tadaLineTilt(S(10, UP), 'barrel', st, chip, Object.assign({}, E.TADA_LINES, { k: 60 }), true).tilt < up.tilt);
  assert.deepStrictEqual(E.tadaLineTilt(S(10, DOWN), 'barrel', st, chip, E.TADA_LINES, true), { tilt: 0, n: 10, gain: 0 });
  assert.strictEqual(E.tadaLineTilt(S(10, UP, { sd: 0 }), 'barrel', st, chip, E.TADA_LINES, false).n, 0);
  assert.strictEqual(E.tadaLineTilt(S(10, UP, { sd: 0 }), 'barrel', st, chip, E.TADA_LINES, true).n, 10);
  assert.strictEqual(E.tadaLineTilt(S(5, UP, { f: 1 }).concat(S(5, UP, { z: { river: 0.3 } }), S(5, UP, { tl: null }), S(5, UP, { a: { pre: 'call', flop: 'check', turn: 'bet', river: 'bet' } })), 'barrel', st, chip, E.TADA_LINES, true).n, 0);
  assert.deepStrictEqual(E.tadaLineTilt(undefined, 'barrel', st, chip, E.TADA_LINES, true), { tilt: 0, n: 0, gain: 0 });
  // The engine: heads-up river, his 75% third barrel, hero with top pair.
  const T2 = { bet: 30, check: 30, call: 20, raise: 5, fold: 10 };
  const SW = Array.from({ length: 25 }, (_, i) => ({ n: 3, y: 1, t: i + 1 }));
  const spot = (hero, list, extra, opp) => E.analyzeSync(Object.assign({ hero: C2(hero), board: C2('Kh 8d 3c 5s 2d'), pot: 105, toCall: 45, stack: 200, bigBlind: 2, inPosition: true,
    heroActions: { pre: 'raise', flop: 'call', turn: 'call' }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'late', mix: false, seed: 7, iterations: 4000,
    tadaMode: { checkedTo: false, foldBefore: false },
    opponents: [Object.assign({ name: 'T', tally: Object.assign({}, T2, { lineShows: list, showWin: SW }), actions: BAR, sizes: { flop: 0.5, turn: 0.6, river: 0.75 }, position: 'blinds', committed: 75, bet: 45, stack: 200, profile: 'tada' }, opp)] }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const ev = (r, k) => r.ranked.find((x) => x.kind === k).ev;
  const ON = { tadaMode: { checkedTo: false, foldBefore: false, lines: true } };
  const shows = S(10, UP);
  // Off: his shows change nothing.
  const off = spot('Kd 9h', shows);
  assert.deepStrictEqual(evs(off), evs(spot('Kd 9h', [])));
  assert.deepStrictEqual(off.tadaMode, { parts: [] });
  // On: his range is stronger, so calling is worth less; the result says what was used.
  const on = spot('Kd 9h', shows, ON);
  assert.deepStrictEqual(on.tadaMode.parts, ['lines']);
  const u = on.tadaMode.used.lines;
  assert.ok(u.cell === 'barrel' && u.n === 10 && u.tilt > 0.2 && u.all === true, JSON.stringify(u));
  assert.ok(ev(on, 'call') < ev(off, 'call') - 1, `call ${ev(off, 'call')} -> ${ev(on, 'call')}`);
  assert.ok(on.equity.share < off.equity.share, `equity ${off.equity.share} -> ${on.equity.share}`);
  // Showdowns only where he doesn't show his wins: these shows (showdowns) still count, and shows after a fold don't.
  assert.strictEqual(spot('Kd 9h', S(10, UP, { sd: 0 }), ON, { tally: Object.assign({}, T2, { lineShows: S(10, UP, { sd: 0 }), showWin: [] }) }).tadaMode.used, undefined);
  // One way: shows that ask for a weaker range keep the read's.
  assert.deepStrictEqual(evs(spot('Kd 9h', S(10, DOWN), ON)), evs(off));
  // Not for a smaller river bet, not for an untagged player, not with Tada mode off, not multiway.
  const small = (extra) => spot('Kd 9h', shows, extra, { sizes: { flop: 0.5, turn: 0.6, river: 0.3 } });
  assert.deepStrictEqual(evs(small(ON)), evs(small()));
  assert.deepStrictEqual(evs(spot('Kd 9h', shows, ON, { profile: undefined })), evs(spot('Kd 9h', [], {}, { profile: undefined })));
  assert.deepStrictEqual(evs(spot('Kd 9h', shows, { tadaMode: false })), evs(spot('Kd 9h', [], { tadaMode: false })));
  const mw = (extra) => spot('Kd 9h', shows, Object.assign({ opponents: [
    { name: 'T', tally: Object.assign({}, T2, { lineShows: shows, showWin: SW }), actions: BAR, sizes: { flop: 0.5, turn: 0.6, river: 0.75 }, position: 'blinds', committed: 75, bet: 45, stack: 200, profile: 'tada' },
    { name: 'X', tally: T2, actions: { pre: 'call', flop: 'call', turn: 'call', river: '' }, sizes: {}, position: 'early', committed: 30, stack: 200 }] }, extra));
  assert.ok(!(mw(ON).tadaMode.used && mw(ON).tadaMode.used.lines));
  // Folds first: over hands from air to the nuts the part never raises where the read's solve doesn't.
  const isUp = (b) => b.kind === 'raise' || (b.kind === 'allin' && b.amount > 45);
  for (const h of ['Ah 9h', 'Kd 9h', 'Kd Qh', '8h 8s', '4c 4d', 'Kd 8c', '6h 7h', 'Qs Js']) {
    const a = spot(h, shows), b = spot(h, shows, ON);
    assert.ok(!(isUp(b.best) && !isUp(a.best)), `${h}: ${a.best.kind} -> ${b.best.kind}`);
  }
});

test('Mark mode part 3 (riverBets): the tracker keeps each player\'s shown river first bets, the same from stored hands', () => {
  // Random two- to four-handed hands with the cards turned up at the end; the list against the hand log read on its own.
  const r = F.rng32(20261210);
  const live = new T({ players: {} });
  for (let h = 0; h < 140; h++) { const hand = F.randomHand(r, { players: 2 + (h % 3), reveal: true }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const want = {};
  for (const e of live.db.history) {
    if (!e.board || e.board.length < 5) continue;
    const liveN = e.players.filter((p) => !p.folded).length;
    for (const p of e.players) {
      if (p.hero || p.folded || !p.shown || p.shown.length !== 2) continue;
      const seq = e.log.filter((x) => x.st === 'river' && x.who === p.name).map((x) => x.act);
      if (seq[0] !== 'bet' || seq.includes('raise')) continue;
      (want[p.name] || (want[p.name] = [])).push([p.shown.join(''), e.board.join(''), Math.round((p.put / e.bigBlind) * 10) / 10, liveN >= 2 ? 1 : 0]);
    }
  }
  const got = {};
  for (const rec of Object.values(live.db.players)) if ((rec.tally.rvBets || []).length) got[rec.name] = rec.tally.rvBets.map((a) => [a.c, a.b, a.put, a.sd]);
  const all = Object.values(want).reduce((a, l) => a.concat(l), []);
  assert.ok(all.length >= 8 && all.some((x) => x[3] === 0) && all.some((x) => x[3] === 1), 'enough shown river bets of both kinds: ' + JSON.stringify(all.map((x) => x[3])));
  assert.deepStrictEqual(got, want);
  for (const rec of Object.values(live.db.players)) for (const a of rec.tally.rvBets || []) assert.ok(a.c.length === 4 && a.b.length === 10 && a.put > 0 && a.t > 0, JSON.stringify(a));
  // Stored hands give the same lists (tagRvBets), for reads saved before this version; a second pass adds nothing.
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.rvBets = [];
  assert.strictEqual(t2.tagRvBets(live.db.history), all.length);
  for (const [id, rec] of Object.entries(live.db.players)) assert.deepStrictEqual(t2.db.players[id].tally.rvBets.map((a) => [a.c, a.b, a.put, a.sd]), (rec.tally.rvBets || []).map((a) => [a.c, a.b, a.put, a.sd]), rec.name);
  assert.strictEqual(t2.tagRvBets(live.db.history), 0);
  // Only a bet that opened the river betting counts; a raise, a call or a shorter board doesn't.
  assert.ok(T.firstBet('bet') && T.firstBet('betcall') && !T.firstBet('raise') && !T.firstBet('checkraise') && !T.firstBet('betraise') && !T.firstBet('call') && !T.firstBet(''));
  const one = T.blankTally();
  assert.strictEqual(T.addRvBet(one, ['Ah', 'Kd'], ['2c', '7d', '9h', 'Js'], 20, true, 5), false);
  assert.strictEqual(T.addRvBet(one, ['Ah', 'Kd'], ['2c', '7d', '9h', 'Js', '3s'], 20.04, true, 5), true);
  assert.deepStrictEqual(one.rvBets, [{ c: 'AhKd', b: '2c7d9hJs3s', put: 20, sd: 1, t: 5 }]);
  // Out of decay, part of a blank tally, and merged over linked ids in time order.
  const tl = T.blankTally();
  assert.deepStrictEqual(tl.rvBets, []);
  assert.deepStrictEqual(T.upgradeTally({ bet: 1 }).rvBets, []);
  const E1 = (t) => ({ c: 'AhKd', b: '2c7d9hJs3s', put: 20, sd: 1, t });
  const db = { players: { a: { name: 'X', tally: Object.assign({}, tl, { rvBets: [E1(1), E1(5)] }) }, b: { name: 'X2', tally: Object.assign({}, tl, { rvBets: [E1(3)] }) } } };
  const t3 = new T(db);
  t3.link('a', 'b');
  assert.deepStrictEqual(t3.readTally('a').rvBets.map((x) => x.t), [1, 3, 5]);
});

test('Mark mode part 3 (riverBets): facing Mark\'s big river bet heads-up, his range holds his own share of weak hands', () => {
  const C2 = (s) => s.split(' ').map(E.parseCard);
  // His shown river first bets: aces full (strong) or seven-high (weak) on As Kd Qh 9s 4d.
  const R = (n, c, put, sd) => Array.from({ length: n }, (_, i) => ({ c, b: 'AsKdQh9s4d', put, sd, t: i + 1 }));
  const strong = R(40, 'AhAd', 20, 1), weak = R(40, '7h2c', 20, 1);
  // The count: shows with `from` big blinds or more in, every show or showdowns only, weak below `cut`.
  assert.deepStrictEqual(E.markWeakBets(undefined), { n: 0, weak: 0 });
  assert.deepStrictEqual(E.markWeakBets(strong.concat(R(10, '7h2c', 20, 0), R(5, '7h2c', 14.9, 1))), { n: 50, weak: 10 });
  assert.deepStrictEqual(E.markWeakBets(strong.concat(R(10, '7h2c', 20, 0)), { sd: true }), { n: 40, weak: 0 });
  assert.deepStrictEqual(E.markWeakBets(R(3, '7h2c', 8, 1), { from: 5 }), { n: 3, weak: 3 });
  assert.deepStrictEqual(E.markWeakBets([{ c: 'AsAd', b: 'AsKdQh9s4d', put: 20, sd: 1 }, { c: 'xx', b: 'AsKdQh9s4d', put: 20 }, null, { c: 'AhAd', b: 'AsKdQh', put: 20 }]), { n: 0, weak: 0 });
  const T2 = { bet: 30, check: 30, call: 20, raise: 5, fold: 10 };
  const raw = (hero, list, extra, opp) => E.analyzeSync(Object.assign({ hero: C2(hero), board: C2('Kh 8d 3c 5s 2d'), pot: 60, toCall: 20, stack: 260, bigBlind: 2, inPosition: true,
    heroActions: { pre: 'raise', flop: 'bet', turn: 'check' }, heroSizes: {}, heroPfAggressor: true, heroPosition: 'late', mix: false, seed: 7, iterations: 4000,
    opponents: [Object.assign({ name: 'M', tally: Object.assign({}, T2, { rvBets: list }), actions: { pre: 'call', flop: 'call', turn: 'check', river: 'bet' }, sizes: { river: 0.5 }, position: 'blinds', committed: 40, bet: 20, stack: 260, profile: 'mark' }, opp)] }, extra));
  // Part 3 alone: `spot` switches it off unless `extra` says otherwise, and part 2 off throughout (its own test above).
  const OFF = { markMode: { checkedTo: false, riverBets: false } }, ON = { markMode: { checkedTo: false, riverBets: true } };
  const spot = (hero, list, extra, opp) => raw(hero, list, Object.assign({}, OFF, extra), opp);
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, x.ev]);
  const ev = (r, k) => r.ranked.find((x) => x.kind === k).ev;
  // On by default in v1.8.61-75, off since v1.8.76 (MARK_MODE.parts.riverBets). Switched off, his list alone changes nothing.
  assert.strictEqual(E.MARK_MODE.parts.riverBets, false);
  const off = spot('Ah 9h', strong);
  assert.deepStrictEqual(evs(off), evs(spot('Ah 9h', [])));
  assert.deepStrictEqual(off.markMode, { parts: [] });
  // On: ace-high calls a half-pot river bet against the read (bluffs and noise in his range); against a player whose
  // big river bets were never weak it folds.
  const on = spot('Ah 9h', strong, ON);
  assert.strictEqual(off.best.kind, 'call');
  assert.strictEqual(on.best.kind, 'fold');
  assert.ok(ev(on, 'call') < ev(off, 'call') - 8, `call ${ev(off, 'call')} -> ${ev(on, 'call')}`);
  // The default (no markMode in the input) is the read's call: part 3 is off, and part 2 doesn't apply facing a bet.
  const dflt = raw('Ah 9h', strong);
  assert.deepStrictEqual(evs(dflt), evs(off));
  assert.deepStrictEqual(dflt.markMode.parts, ['checkedTo']);
  assert.ok(!(dflt.markMode.used && dflt.markMode.used.riverBets), JSON.stringify(dflt.markMode));
  assert.deepStrictEqual(on.markMode.parts, ['riverBets']);
  const u = on.markMode.used.riverBets;
  assert.strictEqual(u.n, 40); assert.strictEqual(u.weak, 0);
  assert.ok(u.read > 0.15 && Math.abs(u.rate - (E.MARK_RIVER_BETS.k * u.read) / (40 + E.MARK_RIVER_BETS.k)) < 2e-3, JSON.stringify(u));
  assert.ok(on.markMode.used.eq < off.equity.share - 0.1, `equity ${off.equity.share} -> ${on.markMode.used.eq}`);
  // One way only: a player whose big river bets were all weak keeps the read's range.
  const bluffy = spot('Ah 9h', weak, ON);
  assert.deepStrictEqual(evs(bluffy), evs(off));
  assert.deepStrictEqual(bluffy.markMode, { parts: ['riverBets'] });
  // No bluff added: over a spread of hands a raise never becomes the pick with hero behind his range, and a raise's EV
  // never rises by more than noise.
  for (const hero of ['8s 7s', 'Kd Qd', '3s 3d', '9s 9d', 'Js Ts', 'Ac 4c', 'Qs Jd', '8c 6c']) {
    const a = spot(hero, strong), b = spot(hero, strong, ON);
    assert.ok(b.markMode.used && b.markMode.used.riverBets, hero);
    assert.ok(ev(b, 'call') <= ev(a, 'call') + 0.5, `${hero}: call ${ev(a, 'call')} -> ${ev(b, 'call')}`);
    assert.ok(ev(b, 'raise') <= ev(a, 'raise') + 2.5, `${hero}: raise ${ev(a, 'raise')} -> ${ev(b, 'raise')}`);
    if (b.best.kind === 'raise') assert.ok(a.best.kind === 'raise' || b.markMode.used.eq >= E.MARK_RIVER.guard, `${hero}: a new raise with equity ${b.markMode.used.eq}`);
  }
  // Folds only (v1.8.60): where main raises, the advice is main's unless the part folds. Nines for second pair raise
  // thinly against the read; the v1.8.59 rule (`folds: false`) turned that into a call, and now it stays main's raise.
  assert.strictEqual(E.MARK_RIVER_BETS.folds, true);
  const thin = spot('9s 9d', strong), thinOn = spot('9s 9d', strong, ON), thinOld = spot('9s 9d', strong, { markMode: { checkedTo: false, riverBets: { folds: false } } });
  assert.strictEqual(thin.best.kind, 'raise');
  assert.strictEqual(thinOld.best.kind, 'call');
  assert.strictEqual(thinOld.markMode.used.riverBets.kept, undefined);
  assert.deepStrictEqual(evs(thinOn), evs(thin));
  assert.strictEqual(thinOn.markMode.used.riverBets.kept, true);
  // Over a spread of spots the pick is main's or a fold, never anything else; a short all-in that main makes with a
  // weak pair becomes a fold.
  const tight = (hero, extra) => spot(hero, strong, Object.assign({ pot: 80, toCall: 40, stack: 60 }, extra), { committed: 60, bet: 40, stack: 60, sizes: { river: 1 } });
  assert.strictEqual(tight('7d 5d').best.kind, 'allin');
  assert.strictEqual(tight('7d 5d', ON).best.kind, 'fold');
  for (const hero of ['8s 7s', 'Kd Qd', '3s 3d', '9s 9d', 'Js Ts', 'Ac 4c', 'Qs Jd', '8c 6c', 'Kc Tc', '6s 4s']) {
    for (const mk of [spot, (h, l, x) => tight(h, x)]) {
      const a = mk(hero, strong), b = mk(hero, strong, ON);
      assert.ok(b.best.kind === 'fold' || (b.best.kind === a.best.kind && b.best.amount === a.best.amount), `${hero}: ${a.best.kind} ${a.best.amount} -> ${b.best.kind} ${b.best.amount}`);
    }
  }
  // Every show counts by default (his picks after a fold too); `sd: true` counts showdowns only.
  const vol = R(40, 'AhAd', 20, 0);
  assert.deepStrictEqual(evs(spot('Ah 9h', vol, ON)), evs(on));
  assert.deepStrictEqual(evs(spot('Ah 9h', vol, { markMode: { checkedTo: false, riverBets: { sd: true } } })), evs(off));
  // Not with under 15bb in (his own or the shows'), for anyone else, with Mark mode off, facing his raise, when hero
  // has nothing to call, or with a third player in.
  assert.deepStrictEqual(evs(spot('Ah 9h', R(40, 'AhAd', 14, 1), ON)), evs(off));
  const small = (extra) => spot('Ah 9h', strong, extra, { committed: 28 });
  assert.deepStrictEqual(evs(small(ON)), evs(small()));
  assert.deepStrictEqual(evs(spot('Ah 9h', strong, ON, { profile: undefined })), evs(spot('Ah 9h', [], null, { profile: undefined })));
  assert.deepStrictEqual(evs(spot('Ah 9h', strong, { markMode: false })), evs(spot('Ah 9h', [], null, { profile: undefined })));
  const raised = (extra) => spot('Ah 9h', strong, Object.assign({ heroActions: { pre: 'raise', flop: 'bet', turn: 'check', river: 'bet' }, heroBet: 10, pot: 90, toCall: 30 }, extra), { actions: { pre: 'call', flop: 'call', turn: 'check', river: 'checkraise' }, committed: 60, bet: 40 });
  assert.deepStrictEqual(evs(raised(ON)), evs(raised()));
  assert.strictEqual(raised(ON).markMode.used, undefined);
  const first = (extra) => spot('Ah 9h', strong, Object.assign({ pot: 40, toCall: 0, inPosition: false, markMode: { riverAnswer: false, checkedTo: false, riverBets: false } }, extra), { actions: { pre: 'call', flop: 'call', turn: 'check', river: '' }, committed: 20, bet: 0 });
  assert.deepStrictEqual(evs(first({ markMode: { riverAnswer: false, checkedTo: false, riverBets: true } })), evs(first()));
  const mw = (extra) => E.analyzeSync(Object.assign({ hero: C2('Ah 9h'), board: C2('Kh 8d 3c 5s 2d'), pot: 80, toCall: 20, stack: 260, bigBlind: 2, inPosition: true, mix: false, seed: 7, iterations: 3000,
    opponents: [{ name: 'M', tally: Object.assign({}, T2, { rvBets: strong }), actions: { pre: 'call', flop: 'call', turn: 'check', river: 'bet' }, sizes: { river: 0.33 }, committed: 40, bet: 20, stack: 260, profile: 'mark' },
      { name: 'J', tally: T2, actions: { pre: 'call', flop: 'call', turn: 'check', river: '' }, committed: 20, bet: 0, stack: 260, heroIP: false }] }, extra));
  assert.deepStrictEqual(evs(mw(ON)), evs(mw(OFF)));
  // The hand log's advice says what the part did.
  const t = new T({ players: {} });
  t.hand = { board: [], finished: false };
  t.noteAdvice('Fold', 0, on);
  assert.deepStrictEqual(t.hand.advice[0].markMode, { on: true, parts: ['riverBets'], used: on.markMode.used });
});

test('tracker (v1.8.64): first answers to hero\'s multiway bets record the bet in big blinds, the same from stored hands', () => {
  // Random three- and four-handed hands through one tracker: every mwFolds entry carries b (hero's bet in big blinds),
  // tagMwFolds on the stored hands gives the same entries, and tagMwChips puts b back on entries saved without it.
  const r = F.rng32(20261210);
  const live = new T({ players: {} });
  for (let h = 0; h < 140; h++) { const hand = F.randomHand(r, { players: 3 + (h % 2) }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const key = (a) => [a.y, a.f, a.n, a.k, a.b];
  const got = {};
  for (const [id, rec] of Object.entries(live.db.players)) if ((rec.tally.mwFolds || []).length) got[id] = rec.tally.mwFolds.map(key);
  const all = Object.values(got).reduce((a, l) => a.concat(l), []);
  assert.ok(all.length >= 10, 'enough answers: ' + all.length);
  for (const x of all) assert.ok(x[4] > 0, 'b on every live entry: ' + JSON.stringify(x));
  const t2 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t2.db.players)) rec.tally.mwFolds = [];
  assert.strictEqual(t2.tagMwFolds(live.db.history), all.length);
  for (const [id, l] of Object.entries(got)) assert.deepStrictEqual(t2.db.players[id].tally.mwFolds.map(key), l, id);
  const t3 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t3.db.players)) for (const a of rec.tally.mwFolds || []) delete a.b;
  assert.strictEqual(t3.tagMwChips(live.db.history), all.length);
  for (const [id, l] of Object.entries(got)) assert.deepStrictEqual(t3.db.players[id].tally.mwFolds.map(key), l, id);
  assert.strictEqual(t3.tagMwChips(live.db.history), 0, 'once');
});

test('CALL_WIDTH (v1.8.65): the small blind\'s play is counted (the same from stored hands) and what a call was reaches the sizes', () => {
  // Three-handed: Bob (button) folds, Vic completes the small blind, hero is in the big blind.
  const snap = { tableType: 'private', heroAuthId: 'H', bigBlind: 2, players: [
    { id: 1, authUserId: 'B', name: 'Bob', stack: 200, posType: 's1', playState: 'playing' },
    { id: 2, authUserId: 'V', name: 'Vic', stack: 200, posType: 's2', playState: 'playing' },
    { id: 3, authUserId: 'H', name: 'Hero', stack: 200, posType: 's3', playState: 'playing' }] };
  const t = new T({ players: {} });
  t.snap = snap;
  const start = [['game:stage_began', { stageType: 'set_blinds' }], ['game:dealer_updated', { dealerSeatPos: 's1', smallBlindSeatPos: 's2', bigBlindSeatPos: 's3' }],
    ['game:small_blind_paid', { amount: 1, playerId: 2 }], ['game:big_blind_paid', { amount: 2, playerId: 3 }], ['game:stage_began', { stageType: 'pre_flop' }]];
  const act = (id, type, v) => ['player:game:action_taken', { playerID: id, actionType: type, makeBetValue: v }];
  for (const [ev, data] of start.concat([act(1, 'fold', 0), act(2, 'call', 1)])) t.handle(ev, data, snap);
  const v = t.db.players.V.tally;
  assert.deepStrictEqual([v.sbOpp, v.sbCall, v.sbRaise], [1, 1, 0]);
  assert.strictEqual(t.db.players.B.tally.sbOpp, 0, 'the button had no small blind');
  assert.deepStrictEqual(t.hand.players[2].sizes, { preSb: 1 });
  // A raise before the small blind acts: no small-blind chance; the call is a call of a raise to 10bb.
  const t2 = new T({ players: {} });
  t2.snap = snap;
  for (const [ev, data] of start.concat([act(1, 'raise', 20), act(2, 'call', 19)])) t2.handle(ev, data, snap);
  assert.strictEqual(t2.db.players.V.tally.sbOpp, 0);
  assert.deepStrictEqual(t2.hand.players[2].sizes, { preCallTo: 10 });
  // Random hands through one tracker: the counts against the hand log read on its own, and tagSbPlay from stored hands
  // gives the same decayed counts.
  const r = F.rng32(20261210);
  const live = new T({ players: {} });
  for (let h = 0; h < 140; h++) { const hand = F.randomHand(r, { players: 2 + (h % 3) }); for (const m of hand.msgs) live.handle(m.ev, m.data, m.snap); }
  const want = {};
  for (const e of live.db.history) {
    const log = e.log.filter((x) => x.st === 'pre');
    const sb = log.find((x) => x.act === 'sb');
    if (!sb || sb.hero) continue;
    let raises = 0;
    for (const x of log) {
      if (x.act === 'sb' || x.act === 'bb') continue;
      if (x.who === sb.who) { if (!raises) { const w = want[x.who] || (want[x.who] = [0, 0, 0]); w[0]++; if (x.act === 'call') w[1]++; else if (/raise|bet/.test(x.act)) w[2]++; } break; }
      if (/raise|bet/.test(x.act)) raises++;
    }
  }
  const n = Object.values(want).reduce((a, w) => a + w[0], 0);
  assert.ok(n >= 40 && Object.values(want).some((w) => w[1] > 0) && Object.values(want).some((w) => w[2] > 0), JSON.stringify(want));
  const t3 = new T(JSON.parse(JSON.stringify(live.db)));
  for (const rec of Object.values(t3.db.players)) { rec.tally.sbOpp = 0; rec.tally.sbCall = 0; rec.tally.sbRaise = 0; }
  assert.strictEqual(t3.tagSbPlay(live.db.history), n);
  for (const [id, rec] of Object.entries(live.db.players)) {
    for (const k of ['sbOpp', 'sbCall', 'sbRaise']) near(t3.db.players[id].tally[k], rec.tally[k] || 0, 1e-9);
    const w = want[rec.name] || [0, 0, 0];
    assert.ok(rec.tally.sbOpp <= w[0] + 1e-9 && rec.tally.sbOpp >= w[0] * Math.pow(T.DECAY, 140) - 1e-9, rec.name);
  }
  // Older reads get the fields.
  const up = new T({ players: { V: { name: 'Vic', tally: { pfFold: 1 } } } });
  up.record('V', 'Vic');
  assert.strictEqual(up.db.players.V.tally.sbOpp, 0);
});

test('CALL_WIDTH (v1.8.65, off): small-blind completes read at the player\'s own share of small blinds played, 8bb+ calls at callBig', () => {
  const base = Object.assign(T.blankTally(), { pfFold: 60, pfCall: 45, pfRaise: 15, pfBigOpp: 20, pfBigCall: 4 });
  const loose = Object.assign({}, base, { sbOpp: 40, sbCall: 32, sbRaise: 4 });
  const tight = Object.assign({}, base, { sbOpp: 40, sbCall: 8, sbRaise: 2 });
  const ON = { callWidth: true };
  const sL = E.computeStats(loose, 'typical', undefined, ON), sT = E.computeStats(tight, 'typical', undefined, ON), s0 = E.computeStats(base, 'typical', undefined, ON);
  assert.ok(sL.sbPlay > 0.8 && sT.sbPlay < 0.45 && s0.sbPlay > 0.7, `${sL.sbPlay} ${sT.sbPlay} ${s0.sbPlay}`);
  // A new player sits near the table's share, moved by how loose the pool says they are.
  const pool = Object.assign(T.blankTally(), { sbOpp: 300, sbCall: 120, sbRaise: 30 });
  assert.ok(E.computeStats({}, 'typical', pool).sbPlay < E.computeStats({}, 'typical').sbPlay - 0.1);
  const st = E.boardStrength([]);
  const strengths = { 0: st, 3: E.boardStrength(C('Kd 8h 2s')) };
  const mass = (stats, sizes, extra) => { const W = E.buildRange(stats, Object.assign({ pre: 'call' }, extra), strengths, [], sizes, false, 'blinds'); let m = 0; for (let k = 0; k < W.length; k++) m += W[k]; return m; };
  // Completes: wider for the loose small blind, narrower for the tight one, than the VPIP read (no sizes, or the switch off).
  assert.ok(mass(sL, { preSb: 1 }) > mass(sL, {}) * 1.2, 'loose');
  assert.ok(mass(sT, { preSb: 1 }) < mass(sT, {}) * 0.8, 'tight');
  const off = E.computeStats(loose, 'typical', undefined, { callWidth: false });
  assert.strictEqual(off.sbPlay, undefined);
  assert.deepStrictEqual(Array.from(E.buildRange(off, { pre: 'call' }, strengths, [], { preSb: 1 }, false, 'blinds')), Array.from(E.buildRange(off, { pre: 'call' }, strengths, [], {}, false, 'blinds')));
  // Off by default: the read still carries sbPlay (for the hand log) and the ranges are the v1.8.64 ones; an object turns it
  // on and replaces fields.
  const dflt = E.computeStats(loose, 'typical');
  assert.strictEqual(dflt.sbPlay, sL.sbPlay);
  assert.strictEqual(dflt.callWidth, undefined);
  assert.deepStrictEqual(Array.from(E.buildRange(dflt, { pre: 'call' }, strengths, [], { preSb: 1, preCallTo: 10 }, false, 'blinds')), Array.from(E.buildRange(off, { pre: 'call' }, strengths, [], {}, false, 'blinds')));
  assert.strictEqual(E.computeStats(loose, 'typical', undefined, { callWidth: { big: 12 } }).callWidth.big, 12);
  // Completed, then called a raise: the VPIP read; a call of a raise to 8bb+ the callBig read.
  assert.strictEqual(mass(sL, { preSb: 1, preCallTo: 4 }), mass(sL, {}));
  assert.ok(mass(sL, { preCallTo: 10 }) < mass(sL, {}) * 0.8, 'big call narrower: callBig ' + sL.callBig + ' vpip ' + sL.byPos.blinds.vpip);
  assert.strictEqual(mass(sL, { preCallTo: 7.5 }), mass(sL, {}));
  // Only calls; hero's own range (the solid style) is unchanged.
  assert.strictEqual(mass(sL, { preSb: 1 }, { pre: 'raise' }), mass(sL, {}, { pre: 'raise' }));
  const hero = E.computeStats({}, 'solid', undefined, ON);
  assert.strictEqual(hero.callWidth, undefined);
  // Through the engine: by default and with input.callWidth false the old rule (the same as no sizes); true turns it on.
  const spot = (sizes, extra) => E.analyzeSync(Object.assign({ hero: C('Ah 9h'), board: C('Kh 8d 3c'), pot: 4, toCall: 0, stack: 198, bigBlind: 2, inPosition: false, mix: false, seed: 3, iterations: 3000,
    opponents: [{ name: 'V', tally: loose, actions: { pre: 'call', flop: '' }, sizes, position: 'blinds', committed: 2, bet: 0, stack: 198 }] }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, Math.round(x.ev * 1000) / 1000]);
  assert.deepStrictEqual(evs(spot({ preSb: 1 }, { callWidth: false })), evs(spot({})));
  assert.deepStrictEqual(evs(spot({ preSb: 1 })), evs(spot({})));
  assert.notDeepStrictEqual(evs(spot({ preSb: 1 }, ON)), evs(spot({})));
});

test('RAISE_LINK (v1.8.65): a player\'s raises after the flop start from their preflop aggression', () => {
  const post = { check: 30, bet: 20, fold: 30, call: 30, raise: 4 };
  const passive = Object.assign(T.blankTally(), { pfFold: 50, pfCall: 45, pfRaise: 3 }, post);
  const active = Object.assign(T.blankTally(), { pfFold: 50, pfCall: 20, pfRaise: 28 }, post);
  const on = (t, x) => E.computeStats(t, 'typical', undefined, x), off = (t) => on(t, { raiseLink: false });
  assert.ok(on(passive).raiseFreq < off(passive).raiseFreq - 0.003, `passive ${on(passive).raiseFreq} vs ${off(passive).raiseFreq}`);
  assert.ok(on(active).raiseFreq > off(active).raiseFreq + 0.003, `active ${on(active).raiseFreq} vs ${off(active).raiseFreq}`);
  // A bigger slope moves it further; nothing but the raise read moves.
  assert.ok(on(passive, { raiseLink: 0.8 }).raiseFreq < on(passive).raiseFreq);
  for (const k of ['vpip', 'pfr', 'betFreq', 'foldToBet']) assert.strictEqual(on(passive)[k], off(passive)[k], k);
  // No preflop data: no offset, so the same read; hero's own style (solid) has no link.
  assert.strictEqual(on({}).raiseFreq, off({}).raiseFreq);
  assert.strictEqual(E.computeStats({}, 'solid').raiseFreq, E.computeStats({}, 'solid', undefined, { raiseLink: false }).raiseFreq);
  // With many raises of their own, the player's count decides: the link moves the read less.
  const many = (t) => Object.assign({}, t, { fold: 300, call: 300, raise: 40 });
  const gap = (t) => Math.abs(on(t).raiseFreq - off(t).raiseFreq);
  assert.ok(gap(many(passive)) < gap(passive), `${gap(many(passive))} vs ${gap(passive)}`);
  // The tracker's predictor takes the same switch (the simulator scores each side of an A/B with its own read).
  const d = { kind: 'face', n: 3, frac: 0.5 };
  const pOff = E.makePredictor(() => 'typical', () => null, { raiseLink: false })(passive, d)[0];
  const pOn = E.makePredictor(() => 'typical', () => null)(passive, d)[0];
  assert.deepStrictEqual(pOff, E.predictAction(off(passive), d));
  assert.ok(pOn.raise < pOff.raise, `${pOn.raise} vs ${pOff.raise}`);
});

test('RAISE_MIX: a share of a player\'s raises and first re-raises is read as coming from everything they play, per player from their own showdowns', () => {
  const tally = Object.assign(T.blankTally(), { pfFold: 50, pfCall: 40, pfRaise: 15, pf3betOpp: 30, pf3bet: 3 });
  const strengths = { 0: E.boardStrength([]) };
  const rng = (stats, pre, sizes) => E.buildRange(stats, { pre }, strengths, [], sizes, true, 'late');
  const share = (W, cards) => { let tot = 0; for (let k = 0; k < W.length; k++) tot += W[k]; const c = C(cards); return W[E.comboIndex(c[0], c[1])] / tot; };
  const on = E.computeStats(tally, 'typical'), off = E.computeStats(tally, 'typical', undefined, { raiseMix: false });
  // On by default (the home prior's raiseMix); false is the v1.8.69 rule: no field on the read, the old ranges. Hero's
  // own range (the solid prior) keeps the old read unless asked.
  assert.strictEqual(off.raiseMix, undefined);
  assert.deepStrictEqual({ m: on.raiseMix.m, rr: on.raiseMix.rr, n: on.raiseMix.n, nrr: on.raiseMix.nrr }, { m: E.RAISE_MIX.m, rr: E.RAISE_MIX.rr, n: 0, nrr: 0 });
  assert.deepStrictEqual(E.computeStats(tally, 'typical', undefined, { raiseMix: true }).raiseMix, on.raiseMix);
  assert.deepStrictEqual(E.computeStats(tally, 'tight').raiseMix, on.raiseMix);
  assert.strictEqual(E.computeStats({}, 'solid').raiseMix, undefined);
  assert.strictEqual(E.computeStats({}, 'solid', undefined, { raiseMix: true }).raiseMix.m, E.RAISE_MIX.m);
  assert.strictEqual(E.READ_PRIORS.home.raiseMix, E.RAISE_MIX);
  // An ordinary playing hand gets more of a 3bb raiser's range and a premium less; a raise to 8bb+ reads as before,
  // and a 6.5bb one in between.
  const s3 = { preTo: 3, preBehind: 100 };
  assert.ok(share(rng(on, 'raise', s3), '9h 8h') > 2 * share(rng(off, 'raise', s3), '9h 8h'));
  assert.ok(share(rng(on, 'raise', s3), 'Ah Ad') < 0.85 * share(rng(off, 'raise', s3), 'Ah Ad'));
  assert.deepStrictEqual(Array.from(rng(on, 'raise', { preTo: 9, preBehind: 100 })), Array.from(rng(off, 'raise', { preTo: 9, preBehind: 100 })));
  const mid = share(rng(on, 'raise', { preTo: 6.5, preBehind: 100 }), '9h 8h');
  assert.ok(mid > share(rng(off, 'raise', s3), '9h 8h') && mid < share(rng(on, 'raise', s3), '9h 8h'));
  // First re-raises with chips behind take the re-raise share; all-in re-raises, 4-bets and calls are untouched.
  const r3 = { preTo: 11, preBehind: 100 };
  assert.ok(share(rng(on, '3bet', r3), '9h 8h') > 1.5 * share(rng(off, '3bet', r3), '9h 8h'));
  assert.deepStrictEqual(Array.from(rng(on, '3bet', { preTo: 40, preBehind: 0 })), Array.from(rng(off, '3bet', { preTo: 40, preBehind: 0 })));
  for (const pre of ['4bet', 'call', 'pending']) assert.deepStrictEqual(Array.from(rng(on, pre, s3)), Array.from(rng(off, pre, s3)), pre);
  assert.strictEqual(E.raiseMixOf('raise', s3, on.raiseMix, false), 0.4);
  assert.strictEqual(E.raiseMixOf('3bet', r3, on.raiseMix, true), 0);
  // An object replaces fields.
  assert.strictEqual(E.computeStats(tally, 'typical', undefined, { raiseMix: { m: 0.2 } }).raiseMix.m, 0.2);
  assert.strictEqual(E.computeStats(tally, 'typical', undefined, { raiseMix: { m: 0.2 } }).raiseMix.rr, E.RAISE_MIX.rr);
  // scoreShow keeps the shown hand's log-likelihood at each share (fit.ml), on or off: an ordinary raising hand fits
  // better the bigger the share, a premium worse. The rest of the fit is scored on the read in use.
  const show = (cards, sd) => ({ cards, board: ['Kd', '8h', '2s', '3d', 'Ac'], actions: { pre: 'raise', flop: 'check', turn: 'check', river: 'check' }, sizes: { preTo: 3, preBehind: 100 }, position: 'late', pfAggressor: true, sd });
  const fit = (sh, ctx) => E.scoreShow(sh, tally, 'typical', undefined, ctx);
  const weak = fit(show(['9c', '7c'], true)), strong = fit(show(['Qh', 'Qc'], true));
  assert.strictEqual(weak.ml.length, E.RAISE_MIXES.length);
  assert.ok(weak.ml[3] > weak.ml[0] + 0.5 && strong.ml[3] < strong.ml[0], `${weak.ml} / ${strong.ml}`);
  const weakOld = fit(show(['9c', '7c'], true), { raiseMix: false });
  assert.deepStrictEqual(weakOld.ml, weak.ml);
  assert.ok(weak.lr > weakOld.lr, `an ordinary raising hand is likelier in the mixed read: ${weak.lr} vs ${weakOld.lr}`);
  assert.strictEqual(fit(Object.assign(show(['9c', '7c'], true), { actions: { pre: 'call', flop: 'check', turn: 'check', river: 'check' } })).ml, undefined);
  // Per player: showdowns of ordinary raising hands move the player's share up, premiums down; shows after everyone
  // folded don't count; { sd: 0 } is the group's share for everyone.
  const shown = (cards, n, sd) => Array.from({ length: n }, () => { const sh = show(cards, sd); sh.fit = fit(sh); return sh; });
  const own = (shows, x) => E.computeStats(Object.assign({}, tally, { shows }), 'typical', undefined, x ? { raiseMix: x } : undefined).raiseMix;
  const up = own(shown(['9c', '7c'], 8, true)), down = own(shown(['Qh', 'Qc'], 8, true));
  assert.ok(up.m > 0.45 && up.n === 8 && down.m < 0.35 && down.n === 8, `${up.m} ${down.m}`);
  assert.strictEqual(up.rr, E.RAISE_MIX.rr);
  assert.strictEqual(own(shown(['9c', '7c'], 8, false)).m, E.RAISE_MIX.m);
  assert.strictEqual(own(shown(['9c', '7c'], 8, true), { sd: 0 }).m, E.RAISE_MIX.m);
  // Through the engine: on by default (true is the same advice); false is the old read of a raiser.
  const spot = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah 9h'), board: C('Kh 8d 3c'), pot: 14, toCall: 0, stack: 194, bigBlind: 2, inPosition: true, mix: false, seed: 3, iterations: 3000,
    opponents: [{ name: 'V', tally, actions: { pre: 'raise', flop: 'check' }, sizes: { preTo: 3, preBehind: 97 }, position: 'late', pfAggressor: true, committed: 6, bet: 0, stack: 194 }] }, extra));
  const evs = (r) => r.ranked.map((x) => [x.kind, x.amount, Math.round(x.ev * 1000) / 1000]);
  assert.deepStrictEqual(evs(spot({ raiseMix: true })), evs(spot({})));
  assert.notDeepStrictEqual(evs(spot({ raiseMix: false })), evs(spot({})));
  assert.ok(spot({}).equity.share > spot({ raiseMix: false }).equity.share, 'hero\'s equity against a raiser read wider');
  // The player's own shares are reported (stats.raiseMixOwn, the hand log's `rm`) once they have showdown raises;
  // input.raiseMix false skips them.
  assert.strictEqual(spot({}).opponents[0].stats.raiseMixOwn, undefined, 'no shown raises, nothing to report');
  const withShows = Object.assign({}, tally, { shows: shown(['9c', '7c'], 8, true) });
  const spot2 = (extra) => E.analyzeSync(Object.assign({ hero: C('Ah 9h'), board: C('Kh 8d 3c'), pot: 14, toCall: 0, stack: 194, bigBlind: 2, inPosition: true, mix: false, seed: 3, iterations: 3000,
    opponents: [{ name: 'V', tally: withShows, actions: { pre: 'raise', flop: 'check' }, sizes: { preTo: 3, preBehind: 97 }, position: 'late', pfAggressor: true, committed: 6, bet: 0, stack: 194 }] }, extra));
  assert.deepStrictEqual(spot2({}).opponents[0].stats.raiseMixOwn, { m: up.m, rr: E.RAISE_MIX.rr, n: 8, nrr: 0, on: true });
  assert.strictEqual(spot2({ raiseMix: false }).opponents[0].stats.raiseMixOwn, undefined);
});

test('RAISE_MIX: shows scored before v1.8.74 are scored again on the mixed read a few a hand, the players at the table first; other shows keep their fits', () => {
  const tally = Object.assign(T.blankTally(), { pfFold: 50, pfCall: 40, pfRaise: 15, pf3betOpp: 30, pf3bet: 3 });
  const show = (cards, pre, sizes) => ({ cards, board: ['Kd', '8h', '2s', '3d', 'Ac'], actions: { pre, flop: 'check', turn: 'check', river: 'check' }, sizes: sizes || { preTo: 3, preBehind: 100 }, position: 'late', pfAggressor: pre !== 'call', sd: true });
  // A fit as v1.8.69 and older stored it: scored on the old read of raises, no fit.ml.
  const old = (sh) => { const f = E.scoreShow(sh, tally, 'typical', undefined, { raiseMix: false }); if (f) delete f.ml; sh.fit = f; return sh; };
  const mk = (shows) => ({ name: 'P', tally: Object.assign(T.blankTally(), tally, { shows }) });
  const db = { players: {
    a: mk([old(show(['9c', '7c'], 'raise')), old(show(['Qh', 'Qc'], 'raise')), old(show(['7d', '6d'], 'call'))]),
    b: mk([old(show(['Jc', 'Tc'], 'raise')), old(show(['Ah', 'Kh'], '3bet', { preTo: 40, preBehind: 0 })), old(show(['Th', 'Td'], '3bet', { preTo: 11, preBehind: 100 }))]),
  } };
  const before = JSON.parse(JSON.stringify(db));
  const t = new T(db);
  assert.strictEqual(t.fillRaiseMl(6, ['b']), 0, 'no scorer, nothing done');
  t.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical');
  assert.strictEqual(t.fillRaiseMl(0, ['b']), 0);
  // One show a call: b (at the table) goes first.
  assert.strictEqual(t.fillRaiseMl(1, ['b']), 1);
  assert.ok(Array.isArray(db.players.b.tally.shows[0].fit.ml) && !db.players.a.tally.shows[0].fit.ml);
  assert.strictEqual(t.fillRaiseMl(10, ['b']), 4);
  assert.strictEqual(t.fillRaiseMl(10, ['b']), 0, 'each show is tried once');
  const A = db.players.a.tally.shows, B = db.players.b.tally.shows;
  for (const sh of [A[0], A[1], B[0], B[2]]) assert.strictEqual(sh.fit.ml.length, E.RAISE_MIXES.length);
  // A call line and an all-in re-raise read as before: their fits are untouched (the all-in is tried once).
  assert.deepStrictEqual(A[2].fit, before.players.a.tally.shows[2].fit, 'a call line keeps its fit');
  assert.deepStrictEqual(B[1].fit, before.players.b.tally.shows[1].fit, 'an all-in re-raise keeps its fit');
  assert.ok(B[1].mlTried === 1 && A[2].mlTried === undefined);
  // A rescored show's whole fit is a fresh score on the current read with the show itself left out; an ordinary raising
  // hand is likelier there than on the old read. The player's own share now moves with their showdown raises.
  // (a's first show was scored while the other two still had their old fits.)
  const b4 = before.players.a.tally;
  assert.deepStrictEqual(A[0].fit, E.scoreShow(b4.shows[0], Object.assign({}, b4, { shows: b4.shows.slice(1) }), 'typical'));
  assert.ok(A[0].fit.lr > before.players.a.tally.shows[0].fit.lr);
  assert.strictEqual(A[0].fit.v, E.FIT_VERSION);
  assert.strictEqual(E.computeStats(db.players.a.tally, 'typical').raiseMix.n, 2);
  assert.strictEqual(E.computeStats(before.players.a.tally, 'typical').raiseMix.n, 0);
});

if (failures) { console.log(`\n${failures} test(s) failed`); process.exit(1); }
console.log('\nAll tests passed');
