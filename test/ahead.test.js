// Solving ahead (extension/ahead.js, off in the panel): the spot worked out while a friend is on turn is the one hero really gets, in every
// number, when the friend does what was guessed, and is told apart when he doesn't; and guessing changes nothing in the tracker. Run: npm test
const assert = require('assert');
const fs = require('fs'), path = require('path');
const E = require('../src/engine.js');
const T = require('../src/tracker.js');
const A = require('../extension/ahead.js');
const { rng32, randomHand } = require('./fuzz.js');

let failures = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const HANDS = Array.from({ length: 160 }, (_, i) => randomHand(rng32(4000 + i), {}));

// A tracker with everything the panel gives it (scores of shown hands, predictions, the policy's lists), on a clock of its own.
function tracker(clock) {
  const t = new T({ players: {} });
  t.clock = clock;
  t.scorer = (show, tally) => E.scoreShow(show, tally, 'typical', t.poolTally());
  t.predictor = E.makePredictor(() => 'typical', () => t.poolTally());
  t.policy = E.makePolicyRecorder(() => 'typical', () => t.poolTally());
  t.fitVersion = E.FIT_VERSION;
  return t;
}
// Every hand through one tracker, a second and more between the events. `on(t, m, i, msgs)` before each event is handled, `turn(t, m)` after a turn starts.
function play(hands, on, turn) {
  let now = 1.8e12;
  const t = tracker(() => now);
  for (const h of hands) {
    now += 20000;
    h.msgs.forEach((m, i) => { now += 700 + ((i * 7919) % 1300); t.handle(m.ev, m.data, m.snap); if (m.ev === 'game:player_turn_started' && turn) turn(t, m, i, h.msgs); if (on) on(t, m, i, h.msgs); });
  }
  return t;
}
const inputOf = (t) => { const b = t.solverInput('typical'); return b.error ? null : b.input; };
// What the friend on turn at message i does, and whether hero's turn comes right after it.
function next(msgs, i) {
  const a = msgs.slice(i + 1).find((m) => m.ev === 'player:game:action_taken' || m.ev === 'game:player_turn_started');
  if (!a || a.ev !== 'player:game:action_taken') return null;
  const j = msgs.indexOf(a), b = msgs.slice(j + 1).find((m) => m.ev === 'game:player_turn_started' || m.ev === 'game:stage_began');
  return { act: a.data.actionType, add: a.data.makeBetValue || 0, hero: !!b && b.ev === 'game:player_turn_started' };
}

test('the spot worked out for what the friend then does is the real one, number for number', () => {
  let ahead = null, n = 0, same = 0, up = 0, multi = 0, solved = 0;
  play(HANDS, null, (t, m, i, msgs) => {
    const id = m.data.playerID;
    if (id !== t.heroId()) {
      const x = next(msgs, i);
      ahead = x && x.hero ? A.after(t, id, x, 'typical', { clockMs: 13000 }) : null;
      return;
    }
    const x = inputOf(t), g = ahead;
    ahead = null;
    if (!x || !g) return;
    n++; if (g.act === 'raise') up++; if (x.opponents.length > 1) multi++;
    assert.strictEqual(g.key, A.key(x), `after ${g.act} ${g.add} on a board of ${x.board.length}`);
    same++;
    // The solver's answer is the same to the last digit too (same seed, no clock).
    if (n % 12 === 0) {
      const b = { seed: 7, iterations: 300, planSamples: 20, riverIterations: 20, turnIterations: 5, preflopIterations: 20, timeLeftMs: undefined }, s = (r) => JSON.stringify(r, (k, v) => (k === 'ms' ? undefined : v));
      assert.strictEqual(s(E.analyzeSync(Object.assign({}, g.input, b))), s(E.analyzeSync(Object.assign({}, x, b)))); solved++;
    }
  });
  assert.ok(n > 150 && up > 40 && multi > 60 && solved > 10, `${n} spots, ${up} after a raise, ${multi} with several friends, ${solved} solved`);
});

test('another action or another size is another key', () => {
  let n = 0, ahead = null;
  play(HANDS.slice(0, 60), null, (t, m, i, msgs) => {
    const id = m.data.playerID;
    if (id !== t.heroId()) {
      const x = next(msgs, i);
      ahead = null;
      if (!x || !x.hero) return;
      const p = t.hand.players[id], facing = Math.max(0, t.hand.currentBet - p.stageBet), sp = t.snap.players.find((y) => y.id === id), bb = t.hand.bigBlind;
      const others = [{ act: 'raise', add: facing + 3 * bb }, { act: 'raise', add: facing + 3 * bb + 1 }, facing > 0 ? { act: 'call', add: facing } : { act: 'check', add: 0 }].filter((y) => y.add < sp.stack && !(y.act === x.act && Math.abs(y.add - x.add) < 1e-9));
      ahead = others.map((y) => A.after(t, id, y, 'typical', { clockMs: 13000 })).filter(Boolean);
      return;
    }
    const x = inputOf(t), g = ahead;
    ahead = null;
    if (!x || !g) return;
    for (const y of g) { assert.notStrictEqual(y.key, A.key(x), `${y.act} ${y.add}`); n++; }
  });
  assert.ok(n > 60, n + ' other spots');
});

test('the key leaves out the seed, the clock and the times of this hand, and nothing else', () => {
  const xs = [];
  play(HANDS.slice(0, 40), null, (t, m) => { if (m.data.playerID === t.heroId()) { const x = inputOf(t); if (x) xs.push(JSON.parse(JSON.stringify(x))); } });
  const x = xs[xs.length - 1], k = A.key(x), copy = () => JSON.parse(JSON.stringify(x));
  let y = copy(); y.seed = 1; y.timeLeftMs = 4000; assert.strictEqual(A.key(y), k);
  y = copy(); for (const o of y.opponents) if (o.tally.tt) o.tally.tt.check.sum += 900; assert.strictEqual(A.key(y), k);
  for (const f of ['pot', 'toCall', 'stack', 'heroCommitted', 'heroBet', 'handT']) { y = copy(); y[f] = (y[f] || 0) + 1; assert.notStrictEqual(A.key(y), k, f); }
  y = copy(); y.opponents[0].stack += 1; assert.notStrictEqual(A.key(y), k, 'a stack');
  y = copy(); y.opponents[0].tally.pfCall += 1; assert.notStrictEqual(A.key(y), k, 'a read');
  y = copy(); y.hero = y.hero.map((c) => (c + 4) % 52); assert.notStrictEqual(A.key(y), k, 'hero');
});

test('guessing leaves the tracker as it is: the same inputs and the same reads at the end', () => {
  const run = (guess) => {
    const keys = [];
    const t = play(HANDS, null, (t, m, i, msgs) => {
      if (m.data.playerID === t.heroId()) { const x = inputOf(t); if (x) keys.push(JSON.stringify(x, (k, v) => (k === 'seed' ? undefined : v))); return; }
      if (!guess) return;
      const before = JSON.stringify([t.hand, t.db]);
      A.guesses(t, m.data.playerID, 'typical', { clockMs: 13000, atLeast: 0, most: 5 });
      const x = next(msgs, i);
      if (x) A.after(t, m.data.playerID, x, 'typical', {});
      assert.strictEqual(JSON.stringify([t.hand, t.db]), before);
    });
    return [keys, JSON.stringify(t.db)];
  };
  const [a, da] = run(false), [b, db] = run(true);
  assert.ok(a.length > 250, a.length + ' decisions');
  assert.deepStrictEqual(b, a);
  assert.strictEqual(db, da);
});

test('guesses: his own habits first, at most two, and none when hero is not next', () => {
  const hand = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'synth-showdown.json'), 'utf8'));
  let now = 1.8e12;
  const t = tracker(() => now), hits = [], got = [];
  let g = [];
  for (let k = 0; k < 8; k++) for (const m of hand) {
    if (m.ev === 'hook:attached') continue;
    now += 1000;
    t.handle(m.ev, m.data, m.snap);
    if (m.ev !== 'game:player_turn_started') continue;
    if (m.data.playerID !== t.heroId()) { g = A.guesses(t, m.data.playerID, 'typical', { clockMs: 13000 }); got.push(g.length); assert.ok(g.length <= 2); assert.ok(g.every((x, i) => !i || x.p <= g[i - 1].p)); continue; }
    if (k === 7 && t.hand.street) hits.push(g.findIndex((x) => x.key === A.key(inputOf(t))));
    assert.strictEqual(A.guesses(t, t.heroId(), 'typical').length, 0, 'not on hero\'s own turn');
    g = [];
  }
  // The eighth time through, his check on the flop and his bets of 120 and 60 are what he always does there.
  assert.deepStrictEqual(hits, [0, 0, 0]);
});

test('hero first to act before the flop: the spot is known from the cards on', () => {
  let n = 0, g = null;
  play(HANDS, (t, m) => { if (m.ev === 'game:update_card_data' && !g) { const x = A.firstToAct(t, 'typical', {}); if (x.length) g = x[0]; } if (m.ev === 'game:game_ended') g = null; }, (t, m) => {
    const mine = m.data.playerID === t.heroId();
    if (g) { assert.ok(mine, 'only when hero is the first to act'); assert.strictEqual(g.key, A.key(inputOf(t))); n++; }
    g = null;
  });
  assert.ok(n > 15, n + ' hands');
});

for (const [name, fn] of tests) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.stack || e)); }
}
console.log(failures ? failures + ' failed' : tests.length + ' tests passed');
process.exit(failures ? 1 : 0);
