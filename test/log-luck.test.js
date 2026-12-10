// test/log-luck.js: side pots, exact values with known hands, the zero-mean property of a card's correction, and the
// all-in EV that a hand's corrected result comes to when everyone is all-in before the flop.
'use strict';
const assert = require('assert');
const E = require('../src/engine.js');
const { handLuck, checkDown, pots, heroBack } = require('./log-luck.js');

const c = (s) => E.parseCard(s);
const cs = (s) => s.match(/../g).map(c);
let n = 0;
const test = (name, fn) => { fn(); n++; console.log('ok', name); };

test('side pots: layers by the live players\' chips, folded chips in the layers they reach', () => {
  // Hero all-in for 10, two players in for 50, a folded player put 5.
  const L = pots([10, 50, 50, 5], [true, true, true, false]);
  assert.deepStrictEqual(L, [{ chips: 35, elig: [0, 1, 2] }, { chips: 80, elig: [1, 2] }]);
  // Hero best: wins the main pot only; tied with one other in the main pot: half of it.
  assert.strictEqual(heroBack(L, [9, 1, 2, 0], 0), 35);
  assert.strictEqual(heroBack(L, [9, 9, 2, 0], 0), 17.5);
  // A bigger bet nobody matched comes back to its bettor.
  const U = pots([30, 100], [true, true]);
  assert.strictEqual(heroBack(U, [1, 5], 1), 130);
  assert.strictEqual(heroBack(U, [5, 1], 1), 70);
});

test('known hands: exact on the river and the turn, and a card\'s correction has zero mean', () => {
  const put = [20, 20], live = [true, true];
  // Hero's set against an overpair on the river: wins the pot.
  assert.strictEqual(checkDown(put, live, 0, cs('7h7d'), cs('7c2s9dKhQs'), { 1: cs('AsAd') }, 0, null), 20);
  // On the turn: the average over every river card of the river value is the turn value, exactly.
  const turn = cs('7c2s9dKh'), opp = { 1: cs('AsAd') }, hero = cs('8h8d');
  const v0 = checkDown(put, live, 0, hero, turn, opp, 0, null);
  const dead = new Set([...hero, ...turn, ...opp[1]]);
  let s = 0, k = 0;
  for (let x = 0; x < 52; x++) if (!dead.has(x)) { s += checkDown(put, live, 0, hero, turn.concat([x]), opp, 0, null); k++; }
  assert.ok(Math.abs(v0 - s / k) < 1e-9, `${v0} vs ${s / k}`);
  assert.ok(Math.abs(v0 - (2 / 44 * 40 - 20)) < 1e-9, 'two outs of 44: 2/44 of the 40-chip pot, less the 20 put in');
});

// A made-up heads-up hand in the hand-log format (big blind 2).
function hand(log, players, board, hero, heroNet) {
  return { t: 1790000000000, bigBlind: 2, hero, board, log, players, heroNet, heroNetBB: heroNet / 2 };
}

test('all-in before the flop: the corrected result is the all-in EV, whatever the board', () => {
  const log = [
    { st: 'pre', who: 'Mar', hero: true, act: 'sb', amt: 1 },
    { st: 'pre', who: 'V', act: 'bb', amt: 2 },
    { st: 'pre', who: 'Mar', hero: true, act: 'raise', amt: 99, to: 100, pot: 3, facing: 1, stack: 99 },
    { st: 'pre', who: 'V', act: 'call', amt: 98, to: 100, pot: 102, facing: 98, stack: 98 },
  ];
  const players = [{ name: 'Mar', hero: true, stack: 100, shown: [] }, { name: 'V', stack: 100, shown: ['Kd', 'Kc'] }];
  for (const [board, net] of [[['2c', '7d', '9h', 'Js', '3s'], 100], [['Kh', '7d', '9h', 'Js', '3s'], -100]]) {
    const x = handLuck(hand(log, players, board, ['As', 'Ah'], net), { n: 40000 });
    assert.ok(x.chance.length === 3 && x.chance.every((q) => q.model === 'known' && q.scale === 1));
    // AA against KK all-in for 100bb each... 50bb a side here (100 chips): about 0.82 x 100bb - 50bb.
    assert.ok(Math.abs(x.adj - (0.8236 * 100 - 50)) < 1, `adj ${x.adj}`);
    assert.strictEqual(x.decisions.length, 1);
    assert.ok(Math.abs(x.decisions[0].backAdj - (x.adj + 0.5)) < 1e-9, 'his decision came with the small blind in');
  }
});

test('a hand hero folds: no correction after his fold, and a result with nothing to correct stays as played', () => {
  const log = [
    { st: 'pre', who: 'Mar', hero: true, act: 'sb', amt: 1 },
    { st: 'pre', who: 'V', act: 'bb', amt: 2 },
    { st: 'pre', who: 'Mar', hero: true, act: 'call', amt: 1, to: 2, pot: 3, facing: 1, stack: 99 },
    { st: 'pre', who: 'V', act: 'check', amt: 0, to: 0, pot: 4, facing: 0, stack: 98 },
    { st: 'flop', who: 'V', act: 'bet', amt: 3, to: 3, pot: 4, facing: 0, stack: 98, potPct: 75 },
    { st: 'flop', who: 'Mar', hero: true, act: 'fold', amt: 0, to: 0, pot: 7, facing: 3, stack: 98 },
  ];
  const players = [{ name: 'Mar', hero: true, stack: 100, shown: [] }, { name: 'V', stack: 100, shown: [] }];
  const x = handLuck(hand(log, players, ['2c', '7d', '9h'], ['Qs', '4h'], -2), { n: 4000 });
  assert.strictEqual(x.chance.length, 1, 'the flop only');
  assert.strictEqual(x.chance[0].model, 'line');
  assert.ok(x.chance[0].scale > 1, 'betting could go on: the money behind moves with the card');
  assert.strictEqual(x.decisions.length, 2);
  // The flop came after his preflop call, before his flop fold.
  assert.ok(Math.abs(x.decisions[0].backAdj - (x.decisions[0].back - x.chance[0].corr)) < 1e-9);
  assert.strictEqual(x.decisions[1].backAdj, x.decisions[1].back);
});

console.log(`log-luck: ${n} tests passed`);
