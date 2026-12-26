// The friend policy (FRIEND_POLICY in src/engine.js; on since v1.9.0, input.policy: false is the old advice) and the
// tracker's lists of each player's recent decisions behind it. Run: npm test
const assert = require('assert');
const E = require('../src/engine.js');
const T = require('../src/tracker.js');
const { rng32, randomHand, adviceProblems } = require('./fuzz.js');

let failures = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} ${a} != ${b}`);
const F = E._fp, N = 1326;

// Random hands in the socket format through the tracker: every hero decision's input.
function inputs(seeds, opts) {
  const out = [];
  for (const s of seeds) {
    const h = randomHand(rng32(s), opts), t = new T({ players: {} });
    t.on((type, p) => { if (type === 'turn' && p.isHero) { const b = t.solverInput('typical'); if (!b.error) out.push(Object.assign(b.input, { mix: false, seed: 5 })); } });
    for (const m of h.msgs) t.handle(m.ev, m.data, m.snap);
  }
  return out;
}
const styles = { fold: 0.12, call: 0.72, check: 0.6 };
const loose = { styles: Object.fromEntries(['H'].concat([1, 2, 3, 4, 5, 6, 7].map((i) => 'A' + i)).map((a) => [a, styles])) };
const ALL = inputs(Array.from({ length: 260 }, (_, i) => 9000 + i), loose);
const at = (n, k, more) => ALL.filter((x) => x.board.length === n && x.opponents.length === k && (!more || more(x)));
const small = { iterations: 400, riverIterations: 30, turnIterations: 5, preflopIterations: 30 };
const menuOf = (x) => (x.toCall > 0 ? [{ kind: 'fold', amount: 0 }, { kind: 'call', amount: x.toCall }, { kind: 'raise', amount: Math.min(x.stack, Math.max(2 * x.toCall, x.toCall + 0.75 * (x.pot + x.toCall))) }]
  : [{ kind: 'check', amount: 0 }, { kind: 'bet', amount: Math.min(x.stack, Math.max(x.bigBlind, 0.4 * x.pot)) }, { kind: 'bet', amount: Math.min(x.stack, Math.max(x.bigBlind, x.pot)) }]);
const run = (x, cfg, opts, aux) => E.policySolve(x, E.policyOf({ policy: cfg || true }), opts || menuOf(x), aux || {});

test('policy: on by default, and switched off the advice is the old one', () => {
  assert.strictEqual(E.policyOf({}), E.FRIEND_POLICY);
  assert.strictEqual(E.policyOf({ policy: true }), E.FRIEND_POLICY);
  assert.strictEqual(E.policyOf({ policy: false }), null);
  assert.strictEqual(E.policyOf({ policy: { w: 1 } }).w, 1);
  for (const x of [at(5, 1)[0], at(4, 1)[0], at(3, 1)[0], at(5, 2)[0]]) {
    const on = E.analyzeSync(Object.assign({}, x, small)), off = E.analyzeSync(Object.assign({}, x, small, { policy: false }));
    assert.ok(on.policy && on.policy.used, JSON.stringify(on.policy));
    assert.ok(!('policy' in off));
    // Its own EV and the old one are logged for every option, and the EV shown is the two mixed (a fold is worth 0).
    const w = on.policy.w, was = new Map(off.ranked.map((o) => [o.kind + '|' + o.amount.toFixed(3), o.ev]));
    assert.strictEqual(on.ranked.length, off.ranked.length);
    assert.strictEqual(on.policy.acts.length, off.ranked.length);
    for (const o of on.ranked) {
      const a = on.policy.acts.find((q) => q[0] === o.kind && Math.abs(q[1] - o.amount) < 0.01), id = o.kind + '|' + o.amount.toFixed(3);
      assert.ok(a && was.has(id), 'the same options');
      close(a[3], was.get(id), 1e-3 * (1 + Math.abs(a[3])), 'the old EV is kept');
      close(o.ev, o.kind === 'fold' ? 0 : w * a[2] + (1 - w) * a[3], 2e-3 * (1 + Math.abs(o.ev)), 'the mix');
    }
    // The old advice's own pick, and nothing else of it, goes along.
    assert.ok(on.policy.main.kind === off.best.kind && Math.abs(on.policy.main.amount - off.best.amount) < 0.01);
  }
});

test('policy: which spots it takes', () => {
  const off = { policy: false };
  assert.ok(E.policyRuns(at(5, 1)[0]) && E.policyRuns(at(4, 2)[0]) && E.policyRuns(at(3, 1)[0]));
  assert.ok(E.policyRuns(at(3, 2)[0]) && E.policyRuns(at(3, 4)[0]) && E.policyRuns(at(4, 3)[0]) && E.policyRuns(at(5, 3)[0]), 'several friends (v1.9.1)');
  assert.ok(!E.policyRuns(at(3, 5)[0]), 'five opponents: not yet');
  assert.ok(E.policyRuns(at(0, 2)[0]) && !E.policyRuns(Object.assign({}, at(0, 2)[0], { policy: { preflop: false } })), 'before the flop too (v1.9.3)');
  assert.ok(!E.policyRuns(Object.assign({}, at(5, 1)[0], off)), 'switched off');
  // The old advice stands where the policy has no answer, and says why.
  const x = at(3, 5)[0], a = E.analyzeSync(Object.assign({}, x, small, off)), b = E.analyzeSync(Object.assign({}, x, small));
  assert.deepStrictEqual(b.policy, { used: false, why: 'players' });
  delete b.policy; assert.deepStrictEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)));
  // Before the flop nothing changes and nothing is said.
  const p = at(0, 1)[0], p0 = E.analyzeSync(Object.assign({}, p, small, off)), p1 = E.analyzeSync(Object.assign({}, p, small));
  if (p1.policy) { assert.strictEqual(p1.policy.used, false); delete p1.policy; }
  assert.deepStrictEqual(JSON.parse(JSON.stringify(p0)), JSON.parse(JSON.stringify(p1)));
  // No history, no policy.
  const y = Object.assign({}, at(5, 1)[0], small); delete y.history;
  assert.strictEqual(E.analyzeSync(y).policy.why, 'history');
});

test('policy: the pick, the mix of the two EVs and the no-bluff guard', () => {
  const cfg = E.FRIEND_POLICY, A = (l) => l.map(([kind, amount, ev]) => ({ kind, amount, ev }));
  assert.strictEqual(E.policyWeight(cfg, 1), 0.7);
  assert.strictEqual(E.policyWeight(cfg, 2), 0.85);
  assert.strictEqual(E.policyWeight(cfg, 4), 0.85);
  assert.strictEqual(E.policyWeight({ w: 1 }, 1), 1);
  assert.strictEqual(E.policyWeight({}, 1), 1);
  const acts = A([['check', 0, 3], ['bet', 10, 4], ['bet', 30, 6]]), pick = (main, eq, n) => E.policyPick(acts, main, eq, n || 5, cfg, 0);
  assert.strictEqual(pick({ kind: 'check', amount: 0 }, 0.6).best.amount, 30, 'a strong hand takes the best EV');
  let p = pick({ kind: 'check', amount: 0 }, 0.49);
  assert.ok(p.best.kind === 'check' && p.guard.amount === 30, 'no new bet with under half the pot');
  p = pick({ kind: 'bet', amount: 10 }, 0.49);
  assert.ok(p.best.amount === 10 && p.guard.amount === 30, 'and none bigger than the usual one');
  assert.strictEqual(pick({ kind: 'bet', amount: 30 }, 0.2).best.amount, 30, 'the usual bet stays allowed');
  assert.strictEqual(E.policyPick(acts, { kind: 'check', amount: 0 }, 0.2, 5, Object.assign({}, cfg, { guard: {} }), 0).best.amount, 30, 'guard off');
  // Facing a bet: a raise is new when the usual advice calls; an all-in that only calls is not a raise.
  const f = A([['fold', 0, 0], ['call', 20, 1], ['raise', 60, 5]]);
  assert.strictEqual(E.policyPick(f, { kind: 'call', amount: 20 }, 0.3, 4, cfg, 20).best.kind, 'call');
  assert.strictEqual(E.policyPick(A([['fold', 0, 0], ['allin', 20, 1]]), { kind: 'fold', amount: 0 }, 0.3, 4, cfg, 25).best.kind, 'allin');
});

test('policy: a river worked out by hand, every hand of the friend by itself', () => {
  let n = 0;
  for (const x of at(5, 1)) {
    const m = F.model(F.params), R = F.ranges(m, x, { own: true });
    if (!R || !R.opps.length) continue;
    const S = R.S, h = R.hero, o = R.opps[0], i = o.i, fc = Math.max(0, S.cur - S.stg[h]), room = Math.min(S.beh[h], S.beh[i] + S.stg[i] - S.stg[h]);
    if (!(room > fc + 1e-6)) continue;
    const live = [];
    for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) if (![a, b].some((c) => x.board.includes(c) || x.hero.includes(c))) live.push([E.comboIndex(a, b), a, b]);
    const score = (c) => E.evaluate([...x.board, ...c], 7), mine = score(x.hero), bin = F.bins(x.board);
    const D = F.copy(S); F.act(D, h, fc > 0 ? 'raise' : 'bet', room, room >= S.beh[h] - 1e-9);
    const pc = F.post(m, 'cont', F.facePost(D, i, o.rd), 5), owe = D.cur - D.stg[i];
    let z = 0, fold = 0, v = 0, share = 0;
    for (const [k, a, b] of live) {
      const w = o.w[k]; if (!(w > 0)) continue;
      const s = score([a, b]), won = mine > s ? 1 : mine === s ? 0.5 : 0, c = pc[bin[k]];
      z += w; share += w * won; fold += w * (1 - c); v += w * ((1 - c) * (S.pot + room) + c * won * (S.pot + room + owe));
    }
    const r = run(x, { tilt: null }, [{ kind: 'allin', amount: S.beh[h] }].concat(fc > 0 ? [{ kind: 'call', amount: fc }] : []));
    if (r.why) continue;
    close(r.eq, share / z, 1e-9, 'share'); close(r.acts[0].foldP, fold / z, 1e-9, 'folds'); close(r.acts[0].ev, v / z - room, 1e-6 * S.pot, 'all-in');
    // Facing a bet, a call is the showdown.
    if (fc > 0) close(r.acts[1].ev, share / z * (S.pot + Math.min(fc, S.beh[h])) - Math.min(fc, S.beh[h]), 1e-6 * S.pot, 'call');
    n++;
  }
  assert.ok(n >= 12, `only ${n} spots`);
});

test('policy: the fast walk against the plain one, hand by hand and card by card', () => {
  const plain = (x, opts) => {
    const cfg = E.policyOf({ policy: true }), m = F.model(F.params), R = F.ranges(m, x, { own: true }), S = R.S, n = x.board.length;
    for (let i = 0; i < R.P; i++) if (i !== R.hero && !S.out[i] && !R.opps.some((o) => o.i === i)) S.out[i] = 1;
    const last = {}; if (n === 5) for (const e of x.history) if (e.st === 'river') last[R.names.indexOf(e.who)] = e.act === 'bet' ? e.amt / e.pot : 0;
    const X = { m, hero: R.hero, rd: {}, menu: cfg.menu, cap: (s) => (s.n === n ? cfg.menu.cap0 : cfg.menu.cap), n: 0, n0: n, tilt: cfg.tilt, last, guard: cfg.tree };
    const W = R.names.map(() => null); let z = 1;
    for (const o of R.opps) { X.rd[o.i] = o.rd; const w = Float64Array.from(o.w); for (const c of x.board.concat(x.hero)) for (let a = 0; a < 52; a++) if (a !== c) w[E.comboIndex(Math.min(a, c), Math.max(a, c))] = 0; W[o.i] = w; z *= w.reduce((p, q) => p + q, 0); }
    const memo = {};
    return opts.map((o) => { const kind = o.kind, amt = kind === 'check' ? 0 : Math.min(o.amount, S.beh[R.hero]); return F.refEval(X, F.act1(X, S, R.hero, kind, amt), W, x.board, x.hero, memo) / z - amt; });
  };
  const pick = at(5, 1).slice(0, 5).concat(at(5, 2).slice(0, 2), at(4, 1, (x) => x.toCall > 0 && x.stack > x.toCall).slice(0, 1)); let n = 0;
  for (const x of pick) {
    const opts = (x.toCall > 0 ? [{ kind: 'call', amount: x.toCall }] : [{ kind: 'check', amount: 0 }, { kind: 'bet', amount: Math.min(x.stack, Math.max(x.bigBlind, 0.6 * x.pot)) }]);
    const r = run(x, true, opts); if (r.why) continue; const p = plain(x, opts); n++;
    r.acts.forEach((a, j) => close(a.ev, p[j], 1e-7 * (x.pot + x.stack), `${x.board.length} cards, ${a.kind}`));
  }
  assert.ok(n >= 6, `only ${n} spots`);
});

test('policy: a flop shared out over workers adds up to the whole', () => {
  const x = at(3, 1, (y) => y.stack > y.toCall && y.stack < 6 * y.pot)[0], opts = menuOf(x).slice(0, 2), whole = run(x, true, opts), of = 3;
  assert.ok(!whole.why, whole.why);
  const parts = [0, 1, 2].map((k) => JSON.parse(JSON.stringify(run(x, true, opts, { share: { k, of } }).part)));
  for (const got of [parts, [parts[2], null, parts[0]], []]) {
    const r = run(x, true, opts, { parts: got });
    close(r.eq, whole.eq, 1e-12); r.acts.forEach((a, j) => close(a.ev, whole.acts[j].ev, 1e-9 * x.pot, 'EV'));
  }
  // The same through the advice: the workers' partial runs and the final pass.
  const inp = Object.assign({}, x, small, { policy: true }), one = E.analyzeSync(Object.assign({}, inp, { iterations: 800 }));
  const ps = [0, 1].map((k) => E.analyzeSync(Object.assign({}, inp, { seed: 5 + k, partial: true, policyShare: { k, of: 2 } })));
  ps.forEach((p) => assert.ok(p.partial && p.policy && p.policy.of === 2));
  const fin = E.analyzeSync(Object.assign({}, inp, { merge: ps.map((p) => p.partial), policyParts: ps.map((p) => p.policy) }));
  assert.ok(fin.policy.used && one.policy.used);
  fin.policy.acts.forEach((a, j) => close(a[2], one.policy.acts[j][2], 0.0021, 'the policy EV of ' + a[0]));
});

// Pots with several friends go card by card (fpWalk). FEW: the reach of v1.9.0, without them on the flop, two at most later.
const FEW = { opps: { 3: 1, 4: 2, 5: 2 } }, FAR = { 3: 7, 4: 7, 5: 7 };
const shallow = (q) => (x) => x.stack > x.toCall && x.stack < q * x.pot && x.history && x.history.length > 0;

test('policy, several friends: with every card and every line taken it is the plain evaluation', () => {
  const every = { cards: 99, rivers: 99, per: 1e12, eps0: 0, thin0: 0, eps: 0, thin: 0, rel: 0, cvT: 0, cvR: 0, most: 1e12, work: 1e15, fixed: true };
  const spots = at(5, 2).slice(0, 3).concat(at(5, 3).slice(0, 2), at(4, 1, shallow(2)).slice(0, 1), at(4, 2, shallow(1.2)).slice(0, 2), at(3, 1, shallow(0.8)).slice(0, 1)); let n = 0;
  for (const x of spots) {
    const opts = menuOf(x).slice(0, 2), p = run(x, { opps: FAR, walk: {} }, opts), c = run(x, { opps: FAR, walk: { 3: 1, 4: 1, 5: 1 }, cards: every }, opts);
    if (p.why) continue; assert.ok(!c.why, c.why); n++;
    c.acts.forEach((a, j) => { close(a.ev, p.acts[j].ev, 1e-9 * (x.pot + x.stack), `${x.board.length} cards, ${x.opponents.length} friends, ${a.kind}`); assert.strictEqual(a.foldP, p.acts[j].foldP); });
  }
  assert.ok(n >= 8, `only ${n} spots`);
});

test('policy, several friends: the shares of the cards add up to the whole, and a clock that has run out', () => {
  for (const x of [at(3, 2, shallow(4))[0], at(4, 3, shallow(4))[0]]) {
    const opts = menuOf(x).slice(0, 2), whole = run(x, true, opts), of = 3, past = Date.now() - 10;
    assert.ok(!whole.why, whole.why);
    const parts = [0, 1, 2].map((k) => structuredClone(run(x, true, opts, { share: { k, of } }).part));
    const full = run(x, true, opts, { parts, until: past });   // nothing left to do for the final pass
    assert.strictEqual(full.cards, whole.cards); close(full.eq, whole.eq, 1e-12);
    full.acts.forEach((a, j) => close(a.ev, whole.acts[j].ev, 1e-9 * x.pot, 'EV'));
    const two = run(x, true, opts, { parts: [parts[2], null, parts[0]] });   // a share that got lost is done again
    two.acts.forEach((a, j) => close(a.ev, whole.acts[j].ev, 1e-9 * x.pot, 'EV'));
    const some = run(x, true, opts, { parts: [parts[1]], until: past });   // or left out when there is no time
    assert.ok(!some.why && some.cards < whole.cards && some.cards > 0);
    some.acts.forEach((a, j) => close(a.ev, whole.acts[j].ev, 0.25 * x.pot, 'EV from a third of the cards'));
    assert.deepStrictEqual(run(x, true, opts, { until: past }), { why: 'time' });
  }
  // The same through the advice, as the two panels ask for it: workers with a share and a clock, then the final pass.
  const x = at(3, 2, shallow(4))[0], inp = Object.assign({}, x, small), one = E.analyzeSync(Object.assign({}, inp, { iterations: 800 }));
  const ps = [0, 1].map((k) => structuredClone(E.analyzeSync(Object.assign({}, inp, { seed: 5 + k, partial: true, policyShare: { k, of: 2 }, policyMs: 60000 }))));
  const fin = E.analyzeSync(Object.assign({}, inp, { merge: ps.map((p) => p.partial), policyParts: ps.map((p) => p.policy), policyMs: 300 }));
  assert.ok(fin.policy.used && one.policy.used && fin.policy.cards === one.policy.cards);
  fin.policy.acts.forEach((a, j) => close(a[2], one.policy.acts[j][2], 0.0021, 'the policy EV of ' + a[0]));
  // No time at all: the old advice stands and the result says why.
  const late = E.analyzeSync(Object.assign({}, inp, { policyMs: 1e-3 })), off = E.analyzeSync(Object.assign({}, inp, { policy: false }));
  assert.deepStrictEqual(late.policy, { used: false, why: 'time' }); delete late.policy;
  assert.deepStrictEqual(JSON.parse(JSON.stringify(late)), JSON.parse(JSON.stringify(off)));
});

test('policy, several friends: which decisions the workers share', () => {
  const on = (n, k, cfg) => E.policyShared(Object.assign({}, at(n, k)[0], cfg === undefined ? {} : { policy: cfg }));
  assert.ok(on(3, 1) && !on(4, 1) && !on(4, 2) && !on(5, 1) && !on(5, 2) && !on(0, 1));
  assert.ok(on(3, 2) && on(3, 4) && on(4, 3) && !on(5, 3) && !on(3, 5), 'several friends (v1.9.1)');
  assert.ok(!on(3, 2, FEW) && !on(4, 3, FEW) && on(3, 1, FEW));
  assert.ok(!on(3, 2, false) && !on(3, 1, false));
});

test('policy: relabelling the suits changes nothing', () => {
  const p = [2, 0, 3, 1], f = (c) => (c & ~3) | p[c & 3];
  for (const x of [at(5, 1)[2], at(4, 1)[1], at(5, 2)[0]]) {
    const a = run(x), b = run(Object.assign({}, x, { hero: x.hero.map(f), board: x.board.map(f) }));
    assert.ok(!a.why); close(a.eq, b.eq, 1e-9); a.acts.forEach((q, j) => close(q.ev, b.acts[j].ev, 1e-7 * x.pot, q.kind));
  }
});

test('policy: a friend who folds more, by his counts or by his own recent answers, is read folding more', () => {
  const x = at(5, 1, (y) => !(y.toCall > 0) && y.stack > y.pot)[0], who = x.opponents[0], bet = [{ kind: 'bet', amount: 0.6 * x.pot }], day = 864e5;
  const fold = (tally, now) => run(Object.assign({}, x, { handT: now, opponents: [Object.assign({}, who, { tally })] }), true, bet).acts[0].foldP;
  const st = (f) => { const c = { check: 40, bet: 20, call: 80 * (1 - f), raise: 4, fold: 80 * f }; return Object.assign(T.blankTally(), { pfFold: 60, pfCall: 80, pfRaise: 40 }, c, { st: { flop: Object.assign({}, c), turn: Object.assign({}, c), river: Object.assign({}, c) } }); };
  assert.ok(fold(st(0.7)) > fold(st(0.2)) + 0.05, `${fold(st(0.7))} ${fold(st(0.2))}`);
  const own = (y, t) => ({ fpFold: Array.from({ length: 40 }, (_, i) => ({ l: -0.4, y, t: t + i })) });
  const base = fold({}, 10 * day), hi = fold(own(1, 10 * day - 1e6), 10 * day), lo = fold(own(0, 10 * day - 1e6), 10 * day), old = fold(own(1, 9 * day), 10 * day);
  assert.ok(hi > base + 0.03 && lo < base - 0.03, `${lo} ${base} ${hi}`);
  assert.ok(old > base && old < hi, 'answers from an earlier session count less');
  assert.deepStrictEqual(E._fp.own({}, 0), {}, 'no list, no offset');
});

// ---- Tada mode's and Mark mode's own numbers handed to the policy (FRIEND_POLICY.modes) ----
// Heads-up hands: spots where hero acts first after the flop, both with more than the pot behind.
const DUEL = inputs(Array.from({ length: 200 }, (_, i) => 12000 + i), Object.assign({ players: 2 }, loose));
const lead = (n, more) => DUEL.filter((y) => y.board.length === n && !(y.toCall > 0) && !y.inPosition && y.stack > y.pot && y.opponents[0].stack > y.pot && (!more || more(y)));

test('policy modes: his bets after hero\'s check and his folds to hero\'s lead land on the numbers handed over', () => {
  let n = 0;
  for (const st of [5, 4, 3]) for (const x of lead(st).slice(0, st === 5 ? 8 : 2)) {
    const opts = [{ kind: 'check', amount: 0 }, { kind: 'bet', amount: Math.min(x.stack, Math.max(x.bigBlind, 0.6 * x.pot)) }], md = (m, who) => run(x, { modes: true }, opts, { modes: Object.assign({ who: who || 'tada' }, m) });
    const a = run(x, { modes: true }, opts); if (a.why) continue; n++;
    // Off, for the other friend only, or with nothing handed over: the same to the last digit.
    const same = (b, msg) => { b.acts.forEach((q, j) => assert.strictEqual(q.ev, a.acts[j].ev, msg)); assert.ok(!('modes' in b), msg); };
    same(run(x, { modes: false }, opts), 'off'); same(run(x, { modes: false }, opts, { modes: { who: 'tada', bet: 0.01, odds: 0.1 } }), 'off, with numbers');
    same(run(x, true, opts, { modes: { who: 'mark', bet: 0.01 } }), 'as shipped, Mark\'s numbers do nothing');
    same(run(x, { modes: { tada: false, mark: true } }, opts, { modes: { who: 'tada', bet: 0.01, odds: 0.1 } }), 'the other friend');
    // One way only: a bet rate above his own and odds of one or more change nothing.
    same(md({ bet: 0.999 }), 'more bets'); same(md({ odds: 1 }), 'odds of one'); same(md({ odds: 3 }), 'more folds');
    // He never bets after hero's check: on the river the check is the showdown.
    const c0 = md({ bet: 1e-9 });
    if (st === 5) close(c0.acts[0].ev, c0.eq * x.pot, 1e-6 * x.pot, 'a river checked down');
    assert.strictEqual(c0.acts[1].ev, a.acts[1].ev, 'the bet\'s EV is not the check\'s business');
    // The rate lands on the number, and what it says it did is what it did.
    const from = c0.modes.bet[0][0], half = md({ bet: from / 2 }, 'mark'); close(half.modes.bet[0][1], from / 2, 6e-4); close(half.modes.bet[0][0], from, 1e-9);
    // The fold: the odds on the policy's fold without his general offset (none here, so his fold at this size), less the
    // raise's share of it is a fold all the same.
    const f0 = a.acts[1].foldP, h = md({ odds: 0.5 });
    assert.strictEqual(h.acts[0].ev, a.acts[0].ev, 'the check\'s EV is not the bet\'s business');
    if (f0 > 0) { close(h.acts[1].foldP / (1 - h.acts[1].foldP), 0.5 * f0 / (1 - f0), 1e-6, 'half the odds'); close(md({ odds: 1e-9 }).acts[1].foldP, 0, 1e-6, 'no folds'); }
  }
  assert.ok(n >= 9, `only ${n} spots`);
});

test('policy modes: his own recent answers count once: the odds stand in for his general fold offset where they fold him less', () => {
  const x = lead(3)[0], who = x.opponents[0], bet = [{ kind: 'bet', amount: 0.6 * x.pot }], now = 1.76e12;
  const own = (y) => Object.assign({}, x, { handT: now, opponents: [Object.assign({}, who, { tally: Object.assign({}, who.tally, { fpFold: Array.from({ length: 60 }, (_, i) => ({ l: -0.4, y, t: now - 1e6 + i })) }) })] });
  const fold = (y, odds) => run(own(y), { modes: true }, bet, odds ? { modes: { who: 'tada', odds } } : {}).acts[0].foldP, plain = run(Object.assign({}, x, { opponents: [Object.assign({}, who, { tally: Object.assign({}, who.tally, { fpFold: [] }) })] }), true, bet).acts[0].foldP;
  const od = (p) => p / (1 - p);
  // He has been folding a lot: his own answers to hero's leads say half the odds of the policy's fold without that.
  assert.ok(fold(1) > plain + 0.02); close(od(fold(1, 0.5)), 0.5 * od(plain), 1e-6);
  // He has been calling a lot, more than the odds say: the lower fold stays.
  assert.ok(fold(0) < plain - 0.02); const mild = od(fold(0)) / od(plain) + 0.5 * (1 - od(fold(0)) / od(plain)); assert.strictEqual(fold(0, mild), fold(0));
});

test('policy modes: the two modes\' parts feed it (Tada\'s as shipped), at the tagged friend only, on this street only, and the hand log keeps it', () => {
  const chk = (n, st, y) => Array.from({ length: n }, (_, i) => ({ n: st, y, t: i + 1 })), ans = (n, y) => Array.from({ length: n }, (_, i) => ({ n: 3, f: 0.5, b: 6, k: 2, h: 1, c: 'u', p: 0.4, y, t: i + 1 }));
  const tag = (x, profile, st) => Object.assign({}, x, small, { opponents: [Object.assign({}, x.opponents[0], { profile, tally: Object.assign({}, x.opponents[0].tally, { chkTo: chk(40, st, 0), ansHero: ans(30, 1) }) })] });
  const J = (r) => JSON.parse(JSON.stringify(r, (k, v) => (k === 'ms' ? undefined : v))), used = { bet: 0, cont: 0, log: 0 };
  assert.deepStrictEqual(E.FRIEND_POLICY.modes, { tada: true, mark: false });
  for (const st of [3, 4, 5]) for (const x of lead(st).slice(0, 4)) {
    const go = (profile, modes, more) => E.analyzeSync(Object.assign(tag(x, profile, st), { policy: modes == null ? true : { modes } }, more));
    const off = go('tada', false), on = go('tada', true), one = go('tada', { tada: true }); if (!off.policy.used) continue;
    assert.deepStrictEqual(J(go('tada', { mark: true })), J(off)); assert.deepStrictEqual(J(one), J(on));
    // As shipped: Tada's numbers in, Mark's out.
    assert.deepStrictEqual(J(go('tada')), J(on)); assert.deepStrictEqual(J(go('mark')), J(go('mark', false)));
    assert.deepStrictEqual(J(go(undefined, true)), J(go(undefined)), 'no tag, nothing');
    assert.deepStrictEqual(J(go('tada', true, { tadaMode: false })), J(go('tada', null, { tadaMode: false })), 'Tada mode ignored, nothing');
    const u = on.tadaMode.used || {}, m = on.policy.modes || {};
    assert.ok(!('modes' in off.policy)); assert.ok(!m.bet || u.checkedTo); assert.ok(!m.cont || u.foldBefore);
    if (!u.checkedTo && !u.foldBefore) assert.deepStrictEqual(J(on), J(off), 'no part, nothing');
    // The usual advice's half is untouched: only the policy's own EVs move.
    on.policy.acts.forEach((a, j) => { assert.strictEqual(a[0], off.policy.acts[j][0]); assert.strictEqual(a[3], off.policy.acts[j][3]); if (a[0] === 'check' && !m.bet) assert.strictEqual(a[2], off.policy.acts[j][2]); if (a[0] !== 'check' && !m.cont) assert.strictEqual(a[2], off.policy.acts[j][2]); });
    assert.deepStrictEqual(adviceProblems(tag(x, 'tada', st), on), []);
    if (m.bet) { used.bet++; for (const [from, to] of m.bet) { close(to, u.checkedTo.rate, 2e-3); assert.ok(to < from); } }
    if (m.cont) { used.cont++; assert.strictEqual(st, 3); for (const [from, to] of m.cont) assert.ok(to > from); }
    if (m.bet || m.cont) { const t = new T({ players: {} }); t.hand = { board: x.board, finished: false }; t.noteAdvice('Bet', 1, on, (sc) => sc.kind); assert.deepStrictEqual(J(t.hand.advice[0].policy.modes), J(m)); used.log++; }
    // Mark's part is the same code.
    const mk = go('mark', true); if (mk.policy.modes) { assert.ok(mk.markMode.used.checkedTo && !mk.policy.modes.cont); assert.deepStrictEqual(J(mk.policy.modes.bet), J(m.bet)); }
  }
  assert.ok(used.bet >= 4 && used.cont >= 3 && used.log >= 5, JSON.stringify(used));
});

test('policy modes: a flop shared out over workers still adds up to the whole', () => {
  const x = lead(3, (y) => y.stack < 8 * y.pot)[0], opts = menuOf(x).slice(0, 2), aux = { modes: { who: 'tada', bet: 0.1, odds: 0.4 } }, cfg = { modes: true }, whole = run(x, cfg, opts, aux), of = 3;
  assert.ok(!whole.why && whole.modes.bet && whole.modes.cont, JSON.stringify(whole.modes));
  const parts = [0, 1, 2].map((k) => JSON.parse(JSON.stringify(run(x, cfg, opts, Object.assign({ share: { k, of } }, aux)).part))), r = run(x, cfg, opts, Object.assign({ parts }, aux));
  close(r.eq, whole.eq, 1e-12); r.acts.forEach((a, j) => close(a.ev, whole.acts[j].ev, 1e-9 * x.pot, 'EV'));
});

test('policy: legal advice with EVs inside what can be won or lost on random hands, and no new weak bet', () => {
  const cnt = {}; let used = 0, guarded = 0, many = 0;
  for (const x of ALL) {
    const n = x.board.length, k = x.opponents.length, key = n + ':' + k, several = k > (n === 3 ? 1 : 2); if (n < 3) continue;
    cnt[key] = (cnt[key] || 0) + 1; if (cnt[key] > (several ? 6 : n === 3 ? 4 : 14)) continue;
    const inp = Object.assign({}, x, small, { policy: true, turnSolver: k === 1 }), r = E.analyzeSync(inp), bad = adviceProblems(inp, r);
    assert.deepStrictEqual(bad, [], `${key} pot ${x.pot} call ${x.toCall} stack ${x.stack}: ${bad.join('; ')}`);
    assert.ok(r.policy, 'the result says whether the policy was used');
    if (!r.policy.used) { assert.ok(r.policy.why === 'players' && k > 4, key + ' ' + r.policy.why); continue; }
    if (several) many++;
    used++; const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > x.toCall + 1e-9), m = r.policy.main, eq = Math.min(r.equity.share, m.eq);
    if (r.policy.guard) guarded++;
    if (eq < 0.5 && up(r.best)) assert.ok(up(m) && r.best.amount <= m.amount + 1e-6, `${key}: a new weak bet, equity ${eq}`);
    for (const a of r.policy.acts) if (a[0] !== 'fold') assert.ok(isFinite(a[2]) && a[2] >= -x.stack - 1e-6, JSON.stringify(a));
    const chk = r.policy.acts.find((a) => a[0] === 'check'); if (chk) assert.ok(chk[2] >= -1e-6, 'a check can be followed by a fold');
  }
  assert.ok(used >= 60 && guarded >= 1 && many >= 20, `${used} used, ${guarded} guarded, ${many} with several friends`);
});

// ---- Before the flop (FRIEND_POLICY.preflop) ----
const PF = { preflop: true, w0: 0.7, margin0: 0, lone: true, many: true, fair: 1, big: null, limp: null, pf: { flop: null } }, NO = { preflop: false }; // all of it, and none, whatever is on by default
const SP = (cl) => { const r = Math.floor(cl / 13), c = cl % 13, hi = 12 - Math.min(r, c), lo = 12 - Math.max(r, c); return F.params.Sp[r < c ? hi * 13 + lo : lo * 13 + hi]; }; // a class's place among all hands
// The walk before the flop written plainly: the same deals, every line followed to its end, the friends' answers worked
// out one class at a time, hero's later decision the best of his options over all the deals.
let leans = 0;
function plainPre(x, opts, more) {
  const cfg = E.policyOf({ policy: Object.assign({}, PF, more) }), T = Object.assign({}, F.preDefaults, cfg.pf || {}), m = F.model(F.params), R = F.ranges(m, x, { own: true }), h = R.hero, P = R.P, EPS = 1e-6;
  for (let i = 0; i < P; i++) if (i !== h && !R.S.out[i] && !R.opps.some((o) => o.i === i)) R.S.out[i] = 1;
  const D = F.deals(R.opps, x.hero, T, x.seed || 1), of = (i) => R.opps.findIndex((o) => o.i === i), bb = x.bigBlind, copy = (S) => JSON.parse(JSON.stringify(S));
  const put = (S, i, kind, amt) => { const d = copy(S); F.act(d, i, kind, amt, amt > 0 && amt >= S.beh[i] - 1e-9); return d; };
  const inn = (S) => S.out.map((o, i) => (o ? -1 : i)).filter((i) => i >= 0), owes = (S, i) => Math.max(0, S.cur - S.stg[i]);
  const room = (S, i) => Math.max(0, Math.min(S.beh[i], Math.max(...inn(S).filter((j) => j !== i).map((j) => S.beh[j] + S.stg[j])) - S.stg[i]));
  const next = (S, from) => { const can = inn(S).filter((j) => !S.ai[j]).length; for (let k = 1; k <= P; k++) { const j = (from + k) % P; if (S.out[j] || S.ai[j]) continue; if (S.stg[j] < S.cur - 1e-9 || (!S.act[j] && can > 1)) return j; } return -1; };
  const share = (S, k) => { const q = inn(S).filter((i) => i !== h); return D.share(q.reduce((a, i) => a | (1 << of(i)), 0))[k]; };
  // Friends with more than T.tilt.from big blinds in lean to stronger hands.
  const lean = (S, w) => {
    const q = T.tilt ? inn(S).filter((i) => i !== h && S.tot[i] > T.tilt.from * bb) : [], y = w.map((v, k) => v * q.reduce((p, i) => p * (S.tot[i] / bb / T.tilt.from) ** (T.tilt.c * (SP(D.cls[of(i)][k]) - 0.5)), 1));
    const a = w.reduce((p, v) => p + v, 0), b = y.reduce((p, v) => p + v, 0); if (q.length) leans++; return q.length && b > 0 ? y.map((v) => v * a / b) : w;
  };
  // Hero's pots, one layer of chips at a time.
  const end = (S, w0) => {
    const w = lean(S, w0), lv = [...new Set(inn(S).map((i) => S.tot[i]))].sort((a, b) => a - b), tot = w.reduce((a, b) => a + b, 0); let v = 0, prev = 0, seen = 0;
    lv.forEach((c, n) => {
      let amt = S.tot.reduce((a, t) => a + Math.min(t, c) - Math.min(t, prev), 0); prev = c; seen += amt; if (n === lv.length - 1) amt += S.pot - seen;
      if (S.tot[h] < c - EPS) return;
      const q = inn(S).filter((i) => i !== h && S.tot[i] >= c - EPS); if (!q.length) { v += amt * tot; return; }
      const s = D.share(q.reduce((a, i) => a | (1 << of(i)), 0)); for (let k = 0; k < w.length; k++) v += w[k] * amt * s[k];
    });
    const act = inn(S).filter((i) => i !== h && !S.ai[i]); if (S.ai[h] || !act.length) return v;
    const spr = Math.min(S.beh[h], Math.max(...act.map((i) => S.beh[i]))) / S.pot; if (!(spr > 0)) return v;
    const last = S.pfr < 0 ? 0 : S.pfr === h ? 1 : S.out[S.pfr] ? 3 : 2, c = [...x.hero].sort((a, b) => b - a), nm = '23456789TJQKA'[c[0] >> 2] + '23456789TJQKA'[c[1] >> 2] + ((c[0] >> 2) === (c[1] >> 2) ? '' : (c[0] & 3) === (c[1] & 3) ? 's' : 'o');
    return v + S.pot * tot * F.flopEdge(T, { s: v / tot / S.pot, spr, n: inn(S).length - 1, after: act.filter((i) => i > h).length, last, raises: S.pre.raises, hc: E._pf.classIndex(nm), pot: S.pot / bb });
  };
  const go = (S, from, w) => {
    const tot = w.reduce((a, b) => a + b, 0); if (S.out[h] || !(tot > 0)) return 0; if (inn(S).length === 1) return S.pot * tot;
    const j = next(S, from); if (j < 0) return end(S, w);
    const fc = owes(S, j), rm = room(S, j);
    if (j === h) {
      const c = Math.min(fc, S.beh[h]), vs = [go(put(S, h, fc > 0 ? 'call' : 'check', c), h, w) - c * tot]; if (fc > 0) vs.push(0);
      const eq = w.reduce((a, q, k) => a + q * share(S, k), 0) / tot;
      if (rm > fc + EPS && S.pre.raises < T.cap && eq >= Math.max(cfg.fair || 0, T.later || 0) / inn(S).length) {
        let a = Math.max(2 * fc, fc + T.raise * (S.pot + fc)); if (a >= T.heroJam * rm) a = rm;
        for (const z of new Set([a, rm])) vs.push(go(put(S, h, 'raise', z), h, w) - z * tot);
      }
      return Math.max(...vs);
    }
    const f = of(j), c = F.facePre(S, j, R.opps[f].rd), cls = D.cls[f], one = (n) => F.pre(m, n, c), rs = S.pre.raises, can = c.canr && rm > fc + EPS && rs < T.cap;
    const few = Math.min(1, c.fc / (c.pot + c.fc) / T.tiny), pc = c.fc > 0 ? Array.from(one('pcont'), (q) => 1 - (1 - q) * few) : null, pr = can ? one('praise') : null, big = pr && one(rs ? 'bigQ' : 'bigO'), huge = pr && one(rs ? 'hugeQ' : 'hugeO');
    const line = (kind, amt, g) => { const v = w.map((q, k) => q * g(cls[k])); return go(put(S, j, kind, amt), j, v); };
    let v = pc ? line('fold', 0, (k) => 1 - pc[k]) : 0; const stay = (k) => (pc ? pc[k] : 1);
    v += line(fc > 0 ? 'call' : 'check', Math.min(fc, S.beh[j]), (k) => stay(k) * (pr ? 1 - pr[k] : 1));
    if (pr) {
      const amt = (to) => { const a = Math.max(to - S.stg[j], fc + Math.min(bb, rm - fc)); return a >= T.jam * rm ? rm : a; }, jam = rs ? T.reJam : T.openJam;
      const to = rs ? [(rs > 1 ? T.re2 : T.re[0]) * S.cur, T.re[1] * S.cur, T.re[2] * S.cur] : T.open.map((q) => q * bb);
      v += line('raise', amt(to[0]), (k) => stay(k) * pr[k] * (1 - big[k])) + line('raise', amt(to[1]), (k) => stay(k) * pr[k] * big[k] * (1 - huge[k]));
      v += line('raise', amt(to[2]), (k) => stay(k) * pr[k] * big[k] * huge[k] * (1 - jam)) + line('raise', rm, (k) => stay(k) * pr[k] * big[k] * huge[k] * jam);
    }
    return v;
  };
  return opts.map((o) => { const kind = o.kind === 'bet' ? 'raise' : o.kind, a = kind === 'check' ? 0 : Math.min(o.amount, S0max(R, h, room)); return kind === 'fold' ? 0 : go(put(R.S, h, kind, a), h, Array.from(D.w)) - a; });
}
const S0max = (R, h, room) => Math.max(room(R.S, h), Math.min(R.S.beh[h], Math.max(0, R.S.cur - R.S.stg[h])));

test('policy before the flop: what is on by default, and the pick and its guard before the flop', () => {
  const x = at(0, 1)[0], D = E.FRIEND_POLICY; assert.deepStrictEqual([D.preflop, D.lone, D.many, D.limp, D.big, D.w0, D.margin0, D.fair], [true, false, 1.01, 0.25, null, 0.7, 0, 1]);
  assert.ok(!E.policyRuns(Object.assign({}, x, { policy: NO })) && E.policyRuns(Object.assign({}, x, { policy: PF })) && E.policyRuns(Object.assign({}, at(0, 4)[0], { policy: PF })));
  const cfg = E.policyOf({ policy: PF }), A = (l) => l.map(([kind, amount, ev]) => ({ kind, amount, ev }));
  assert.strictEqual(E.policyWeight(cfg, 1, 0), cfg.w0); assert.strictEqual(E.policyWeight(cfg, 5, 0), cfg.w0); assert.strictEqual(E.policyWeight(cfg, 1, 5), 0.7);
  // A raise with less than hero's fair share of the pot only where the usual advice raises, and no bigger.
  const f = A([['fold', 0, 0], ['call', 2, 1], ['raise', 8, 3], ['raise', 12, 5]]), pick = (main, eq, k) => E.policyPick(f, main, eq, 0, cfg, 2, k);
  assert.strictEqual(pick({ kind: 'call', amount: 2 }, 0.49, 1).best.kind, 'call'); assert.strictEqual(pick({ kind: 'call', amount: 2 }, 0.51, 1).best.amount, 12);
  assert.strictEqual(pick({ kind: 'raise', amount: 8 }, 0.3, 1).best.amount, 8); assert.strictEqual(pick({ kind: 'fold', amount: 0 }, 0.26, 3).best.amount, 12); assert.strictEqual(pick({ kind: 'fold', amount: 0 }, 0.24, 3).best.kind, 'call');
  // The usual pick stands unless the other is worth margin0 big blinds more (here one is 2 chips), after the guard too, and only before the flop.
  const wide = E.policyOf({ policy: Object.assign({}, PF, { margin0: 1.6 }) }), far = (main, eq, n) => E.policyPick(f, main, eq, n || 0, wide, 2, 1, 2).best;
  assert.strictEqual(far({ kind: 'raise', amount: 8 }, 0.6).amount, 8); assert.strictEqual(far({ kind: 'call', amount: 2 }, 0.6).amount, 12); assert.strictEqual(far({ kind: 'fold', amount: 0 }, 0.3).kind, 'fold');
  assert.strictEqual(far({ kind: 'raise', amount: 8 }, 0.6, 5).amount, 12);
});

test('policy before the flop: with one friend left it can leave the usual advice alone, everywhere or where nobody raised', () => {
  const up = (x) => x.history.some((e) => e.act === 'raise' || /bet$/.test(e.act)), n = { lone: 0, one: 0, more: 0 };
  for (const x of at(0, 1).concat(at(0, 2).slice(0, 4))) {
    const inp = Object.assign({}, x, small, { preflopIterations: 60, mix: false }), one = x.opponents.length === 1; n[!one ? 'more' : up(x) ? 'one' : 'lone']++; let off = null;
    for (const [lone, stays] of [['raised', one && !up(x)], [false, one], [true, false]]) {
      const r = E.analyzeSync(Object.assign({}, inp, { policy: Object.assign({}, PF, { lone }) })); assert.strictEqual(r.policy.used, !stays, `lone ${lone}`); if (!stays) continue;
      assert.strictEqual(r.policy.why, 'lone'); off = off || E.analyzeSync(Object.assign({}, inp, { policy: NO })); assert.deepStrictEqual([r.best.kind, r.best.amount, r.best.ev], [off.best.kind, off.best.amount, off.best.ev]);
    }
  }
  assert.ok(n.lone >= 2 && n.one >= 2 && n.more >= 2, JSON.stringify(n));
});

test('policy before the flop: with several friends left it can play only where a call costs more than so many big blinds', () => {
  const n = { one: 0, cheap: 0, raised: 0 }, pick = (r) => [r.best.kind, r.best.amount, r.best.ev];
  for (const x of at(0, 1).slice(0, 4).concat(at(0, 2).slice(0, 8), at(0, 3).slice(0, 6), at(0, 4).slice(0, 4))) {
    const k = x.opponents.length, plays = k > 1 && x.toCall / x.bigBlind > 1.01; n[k < 2 ? 'one' : plays ? 'raised' : 'cheap']++;
    const go = (policy) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy })), r = go(Object.assign({}, PF, { lone: false, many: 1.01 }));
    assert.strictEqual(r.policy.used, plays);
    if (plays) { const all = go(PF); assert.deepStrictEqual([pick(r), r.policy.acts], [pick(all), all.policy.acts]); }
    else { const off = go(NO); assert.strictEqual(r.policy.why, k < 2 ? 'lone' : 'many'); assert.deepStrictEqual([pick(r), r.ranked.map((o) => [o.kind, o.amount, o.ev])], [pick(off), off.ranked.map((o) => [o.kind, o.amount, o.ev])]); }
    if (k > 1) assert.strictEqual(go(Object.assign({}, PF, { many: false })).policy.why, 'many');
  }
  assert.ok(n.one >= 2 && n.cheap >= 3 && n.raised >= 3, JSON.stringify(n));
});

test('policy before the flop: just calling the big blind first in (FRIEND_POLICY.limp) in place of a fold, today\'s advice everywhere else', () => {
  const first = (x) => x.opponents.length > 1 && !(x.heroBet > 0) && x.stack > x.toCall && x.history.every((e) => ['sb', 'bb', 'fold'].includes(e.act)), hands = [[17, 13], [30, 26], [1, 20], [28, 25], [50, 49]];
  const n = { first: 0, limp: 0, fold: 0, raise: 0, other: 0 }, opens = at(0, 2, first).slice(0, 5).concat(at(0, 3, first).slice(0, 5), at(0, 4, first).slice(0, 3));
  const spots = opens.flatMap((x, i) => [x].concat(hands.slice(0, i % 2 ? 5 : 3).map((h) => Object.assign({}, x, { hero: h })))).concat(at(0, 1).slice(0, 3), at(0, 2, (x) => !first(x)).slice(0, 5), at(0, 3, (x) => !first(x)).slice(0, 5), at(3, 2).slice(0, 1));
  for (const x of spots) {
    const bb = x.bigBlind, cfg = (o) => Object.assign({}, PF, { lone: false, many: false }, o), go = (o) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy: cfg(o) }));
    const off = go({}), on = go({ limp: 0.25 }), list = (r) => r.ranked.map((o) => [o.kind, o.amount, o.ev + 0]);
    if (!first(x) || off.best.kind !== 'fold') { assert.deepStrictEqual([list(on), on.policy, on.equity], [list(off), off.policy, off.equity]); n[first(x) ? 'raise' : 'other']++; continue; }
    // A fold first in: the policy's own EV of the call decides.
    assert.deepStrictEqual(off.policy, { used: false, why: 'many' }); assert.ok(!list(off).some((o) => o[0] === 'call')); n.first++;
    const q = E.policySolve(x, E.policyOf({ policy: cfg() }), [{ kind: 'fold', amount: 0 }, { kind: 'call', amount: x.toCall }], { alone: true }), ev = q.acts[1].ev, never = go({ limp: 1e6 });
    assert.deepStrictEqual(list(never), list(off)); close(never.policy.limp, ev, 1e-3);
    if (ev < 0.25 * bb) { n.fold++; assert.deepStrictEqual(list(on), list(off)); assert.deepStrictEqual(on.policy, { used: false, why: 'many', limp: Math.round(ev * 1000) / 1000 }); continue; }
    n.limp++; assert.deepStrictEqual([on.best.kind, on.best.amount, on.best.label], ['call', x.toCall, 'Call']); close(on.best.ev, ev, 1e-9); close(on.margin, ev - on.runnerUp.ev, 1e-9); assert.ok(on.policy.used && !on.mix && on.runnerUp.kind !== 'call'); close(on.policy.limp, ev, 1e-3); close(on.equity.share, q.eq, 1e-12);
    assert.deepStrictEqual([on.policy.main.kind, on.policy.w, on.policy.acts.length], ['fold', 1, 2]); assert.deepStrictEqual(list(on).slice(1).sort(), list(off).sort(), 'the usual options stay on the list');
    const t = new T({ players: {} }); t.hand = { board: [], finished: false }; t.noteAdvice('Call', 1, on, (sc) => sc.kind); const a = t.hand.advice[0]; close(a.policy.limp, ev, 0.01, 'the hand log'); assert.strictEqual(a.kind, 'call'); assert.deepStrictEqual(adviceProblems(x, on), []);
  }
  assert.ok(n.limp >= 5 && n.fold >= 5 && n.raise >= 3 && n.other >= 8, JSON.stringify(n));
});

test('policy before the flop: as shipped it plays where hero faces a raise with several friends left and limps for a fold first in, the usual advice stands everywhere else', () => {
  const n = { plays: 0, limps: 0, lone: 0, stays: 0 }, list = (r) => r.ranked.map((o) => [o.kind, o.amount, o.ev + 0]);
  for (const x of [1, 2, 3, 4, 5].flatMap((k) => at(0, k).slice(0, 9))) {
    const k = x.opponents.length, go = (o) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false }, o)), r = go({}), off = go({ policy: NO }), old = go({ policy: false });
    assert.deepStrictEqual(adviceProblems(x, r), []); assert.deepStrictEqual([list(off), off.policy], [list(old), { used: false, why: 'street' }], 'switched off: today\'s advice');
    if (r.policy.used && x.toCall > x.bigBlind) { n.plays++; assert.ok(k > 1); const all = go({ policy: Object.assign({}, PF, { pf: null }) }); assert.deepStrictEqual([list(r), r.policy.acts], [list(all), all.policy.acts]); continue; }
    if (r.policy.used) { n.limps++; assert.ok(k > 1 && off.best.kind === 'fold' && r.best.kind === 'call' && r.best.ev >= 0.25 * x.bigBlind - 1e-9); continue; }
    n[k < 2 ? 'lone' : 'stays']++; assert.strictEqual(r.policy.why, k < 2 ? 'lone' : 'many'); assert.deepStrictEqual([list(r), r.equity], [list(off), off.equity]);
  }
  assert.ok(n.plays >= 6 && n.lone >= 6 && n.stays >= 6, JSON.stringify(n));
});

test('policy before the flop: bigger first raises (FRIEND_POLICY.big, off) where nobody raised, on top of the usual pick or the policy\'s', () => {
  const B = { f: [2.2, 3, 4], to: 12, over: 0.5 }, up = (x) => x.history.some((e) => e.act === 'raise' || /bet$/.test(e.act)), bet = (o) => o.kind === 'bet' || o.kind === 'raise'; assert.strictEqual(E.FRIEND_POLICY.big, null);
  const n = { none: 0, sizes: 0, grown: 0, same: 0, weak: 0, both: 0, onBoth: 0 }, first = [2, 3, 4, 5].flatMap((k) => at(0, k, (x) => !up(x)).slice(0, 9)), strong = [[50, 49], [47, 46], [51, 47], [44, 40]];
  const spots = first.concat(first.slice(0, 12).map((x, i) => Object.assign({}, x, { hero: strong[i % 4] })), at(0, 1).slice(0, 6), at(0, 2, up).slice(0, 6), at(3, 2).slice(0, 2)), cfg = (o) => E.policyOf({ policy: Object.assign({}, PF, { big: B, lone: false, w0: 0 }, o) });
  for (const x of spots) {
    // The sizes: past the menu's, up to `to`, in the usual steps.
    const menu = menuOf(x), got = E.policyBig(x, cfg(), menu), k = x.opponents.length, bb = x.bigBlind, ups = menu.filter(bet), step = Math.max(1, Math.round(bb / 2));
    assert.deepStrictEqual(E.policyBig(x, cfg({ big: null }), menu), []); assert.deepStrictEqual(E.policyBig(x, cfg({ preflop: false }), menu), []);
    if (k < 2 || up(x) || x.toCall > bb || !ups.length) { assert.deepStrictEqual(got, []); n.none++; } else {
      n.sizes += got.length ? 1 : 0; got.forEach((o, j) => { assert.ok(o.kind === ups[0].kind && o.amount > Math.max(...ups.map((a) => a.amount)) && (x.heroBet || 0) + o.amount <= 12 * bb + 1e-9 && o.amount < 0.9 * x.stack && (!j || o.amount > got[j - 1].amount), JSON.stringify(o)); if (bb >= 1) close(o.amount / step, Math.round(o.amount / step), 1e-9, 'steps of half a big blind'); });
    }
    if (x.board.length) continue;
    // The pick: today's unless it raises with a fair share and a bigger one is worth `over` big blinds more by the policy.
    const go = (o) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy: Object.assign({}, PF, { lone: false, w0: 0 }, o) })), usual = E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy: NO })).best;
    const off = go({}), on = go({ big: B }), lot = go({ big: Object.assign({}, B, { over: 1e6 }) }), pick = (r) => [r.best.kind, r.best.amount]; assert.deepStrictEqual(pick(off), [usual.kind, usual.amount], 'w0 0: the usual pick'); assert.deepStrictEqual(pick(lot), pick(off)); assert.ok(!off.policy.big && !lot.policy.big);
    if (!on.policy.used) { assert.ok(k < 2); continue; }
    const eq = Math.min(on.equity.share, on.policy.main.eq), g = on.policy.big, ev = (r, o) => r.policy.acts.find((a) => a[0] === o.kind && Math.abs(a[1] - o.amount) < 2e-3)[2];
    if (g || n.both < 4) { const p = go({ w0: 0.7 }), q = go({ w0: 0.7, big: B }); n.both++; if (q.policy.big) { n.onBoth++; assert.ok(bet(p.best) && q.best.amount > p.best.amount); assert.deepStrictEqual([q.policy.big.kind, q.policy.big.amount], pick(p)); } else assert.deepStrictEqual(pick(q), pick(p)); }
    if (!g) { assert.deepStrictEqual(pick(on), pick(off)); if (bet(usual) && eq < 1 / (k + 1)) n.weak++; else n.same++; continue; }
    n.grown++; assert.ok(bet(usual) && !(eq < 1 / (k + 1)) && k >= 2 && !up(x), 'only a raise with a fair share grows'); assert.deepStrictEqual([g.kind, g.amount], pick(off)); assert.strictEqual(on.best.kind, usual.kind); assert.ok(on.best.amount > 1.03 * usual.amount && (x.heroBet || 0) + on.best.amount <= 12 * bb + 1e-9);
    const more = ev(on, on.best) - ev(on, usual); close(more, g.by, 3e-3); assert.ok(more >= 0.5 * bb - 3e-3); close(on.best.ev, off.best.ev + more, 5e-3, 'the shown EV'); assert.ok(on.ranked[0] === on.best || on.ranked[0].amount === on.best.amount);
    assert.ok(E.policyBig(x, cfg(), menu).every((o) => ev(on, on.best) >= ev(on, o) - 2e-3), 'the best of them');
    const t = new T({ players: {} }); t.hand = { board: [], finished: false }; t.noteAdvice('Raise', 1, on, (sc) => sc.kind); close(t.hand.advice[0].policy.big[1], usual.amount, 0.01, 'the hand log');
  }
  assert.ok(n.none >= 10 && n.sizes >= 15 && n.grown >= 5 && n.same >= 5 && n.weak >= 1 && n.onBoth >= 1, JSON.stringify(n)); if (process.env.SHOW) console.log(JSON.stringify(n));
});

test('policy before the flop: bigger raises only from the big blind over several limps (big.option, off), today\'s advice everywhere else', () => {
  const B = { f: [2.2, 3, 4], to: 12, over: 0.5, option: true }, up = (x) => x.history.some((e) => e.act === 'raise' || /bet$/.test(e.act)), bet = (o) => o.kind === 'bet' || o.kind === 'raise', here = (x) => !x.board.length && x.opponents.length > 1 && !(x.toCall > 0) && !up(x);
  const strong = [[50, 49], [47, 46], [51, 47], [44, 40], [36, 37]], opt = [2, 3, 4].flatMap((k) => at(0, k, here).slice(0, 8)), n = { grown: 0, same: 0, weak: 0, check: 0, other: 0 };
  const spots = opt.concat(opt.map((x, i) => Object.assign({}, x, { hero: strong[i % 5] })), at(0, 2, (x) => !here(x)).slice(0, 8), at(0, 3, (x) => !here(x)).slice(0, 6), at(0, 1).slice(0, 6), at(3, 2).slice(0, 1)), pick = (r) => [r.best.kind, r.best.amount], list = (r) => r.ranked.map((o) => [o.kind, o.amount, o.ev + 0]);
  for (const x of spots) {
    const bb = x.bigBlind, k = x.opponents.length, cfg = (o) => Object.assign({}, PF, { lone: false, many: 1.01 }, o), go = (o) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy: cfg(o) })), off = go({}), on = go({ big: B });
    if (!here(x) || !bet(off.best)) { assert.deepStrictEqual([list(on), on.policy, on.equity], [list(off), off.policy, off.equity]); n[here(x) ? 'check' : 'other']++; if (here(x)) assert.deepStrictEqual(E.policyBig(x, E.policyOf({ policy: cfg({ big: B }) }), menuOf(x), off.best), []); continue; }
    assert.deepStrictEqual(off.policy, { used: false, why: 'many' }); const g = on.policy.big;
    if (!g) { assert.deepStrictEqual([list(on), on.policy, on.equity], [list(off), off.policy, off.equity]); n[off.equity.share < 1 / (k + 1) ? 'weak' : 'same']++; continue; }
    // Today's raise with a fair share, one of the bigger sizes, `over` big blinds better by the policy; nothing else of the policy's.
    n.grown++; assert.ok(!(Math.min(on.equity.share, off.equity.share) < 1 / (k + 1))); assert.deepStrictEqual([g.kind, g.amount], pick(off)); assert.strictEqual(on.best.kind, off.best.kind); assert.ok(on.best.amount > 1.6 * x.pot - bb && x.heroBet + on.best.amount <= 12 * bb + 1e-9 && on.best.amount < 0.9 * x.stack);
    const ev = (o) => on.policy.acts.find((a) => a[0] === o.kind && Math.abs(a[1] - o.amount) < 2e-3)[2], more = ev(on.best) - ev(off.best); close(more, g.by, 3e-3); assert.ok(more >= 0.5 * bb - 3e-3); close(on.best.ev, off.best.ev + more, 5e-3, 'the shown EV'); assert.strictEqual(on.ranked[0], on.best); assert.strictEqual(on.policy.w, 0);
    assert.ok(E.policyBig(x, E.policyOf({ policy: cfg({ big: B }) }), menuOf(x), off.best).every((o) => ev(on.best) >= ev(o) - 2e-3), 'the best of them'); assert.deepStrictEqual(pick(go({ big: Object.assign({}, B, { over: 1e6 }) })), pick(off), 'worth too little more');
    // Without `option` the policy stays out there, as before.
    assert.deepStrictEqual([pick(go({ big: Object.assign({}, B, { option: false }) })), go({ big: Object.assign({}, B, { option: false }) }).policy], [pick(off), off.policy]); assert.deepStrictEqual(adviceProblems(x, on), []);
  }
  if (process.env.SHOW) console.log(JSON.stringify(n)); assert.ok(n.grown >= 8 && n.same >= 2 && n.check >= 3 && n.other >= 15, JSON.stringify(n));
});

test('policy before the flop: bigger first raises with one friend left (big.one, off), today\'s advice everywhere else', () => {
  const up = (x) => x.history.some((e) => e.act === 'raise' || /bet$/.test(e.act)), bet = (o) => o.kind === 'bet' || o.kind === 'raise', strong = [[50, 49], [47, 46], [51, 47], [44, 40], [36, 37]];
  const first = at(0, 1, (x) => !up(x)).slice(0, 14), spots = first.concat(first.map((x, i) => Object.assign({}, x, { hero: strong[i % 5] })), at(0, 1, up).slice(0, 4), at(0, 2, (x) => !up(x)).slice(0, 4)), n = { grown: 0, same: 0, weak: 0, other: 0, limp: 0, open: 0, fixed: 0, own: 0 };
  const go = (x, big, o) => E.analyzeSync(Object.assign({}, x, small, { preflopIterations: 60, mix: false, policy: Object.assign({}, PF, { lone: false, w0: 0.7, big }, o) })), pick = (r) => [r.best.kind, r.best.amount];
  for (const x of spots) {
    const bb = x.bigBlind, hb = x.heroBet || 0, step = Math.max(1, Math.round(bb / 2)), k = x.opponents.length, one = { to: [6, 8, 10, 12], over: 0 }, off = go(x, null), on = go(x, { one }), to = (r) => (hb + r.best.amount) / bb;
    if (k > 1 || up(x)) { assert.deepStrictEqual(pick(on), pick(off)); assert.ok(!on.policy.big); n.other++; continue; }
    const eq = Math.min(off.equity.share, on.equity.share), g = on.policy.big; assert.deepStrictEqual(off.policy, { used: false, why: 'lone' });
    if (!g) { assert.deepStrictEqual(on.policy, { used: false, why: 'lone' }); assert.deepStrictEqual(on.ranked.map((a) => [a.kind, a.amount, a.ev]), off.ranked.map((a) => [a.kind, a.amount, a.ev])); assert.deepStrictEqual(pick(on), pick(off)); if (bet(off.best) && eq < 0.5) n.weak++; else n.same++; } else {
      n.grown++; n[x.toCall > 0 ? 'open' : 'limp']++; assert.ok(bet(off.best) && !(eq < 0.5), 'only a raise with half the pot grows'); assert.deepStrictEqual([g.kind, g.amount], pick(off)); assert.strictEqual(on.best.kind, off.best.kind);
      assert.ok(to(on) > 1.15 * to(off) - 1e-9 && to(on) <= 12 + step / bb && on.best.amount < 0.9 * x.stack, `to ${to(off)} -> ${to(on)}bb`); close(on.best.amount / step, Math.round(on.best.amount / step), 1e-9);
      const ev = (o) => on.policy.acts.find((a) => a[0] === o.kind && Math.abs(a[1] - o.amount) < 2e-3)[2], more = ev(on.best) - ev(off.best); assert.ok(more > 0); close(more, g.by, 3e-3); close(on.best.ev, off.best.ev + more, 5e-3, 'the shown EV'); assert.strictEqual(on.ranked[0], on.best);
      assert.ok(E.policyBig(x, E.policyOf({ policy: Object.assign({}, PF, { big: { one } }) }), menuOf(x), off.best).every((o) => ev(on.best) >= ev(o) - 2e-3), 'the best of them');
      assert.deepStrictEqual(pick(go(x, { one: Object.assign({}, one, { over: 1e6 }) })), pick(off), 'worth too little more'); assert.deepStrictEqual(pick(go(x, { one: Object.assign({}, one, { eq: 0.99 }) })), pick(off), 'a share asked for');
      assert.deepStrictEqual(pick(go(x, { one: Object.assign({}, one, { [x.toCall > 0 ? 'open' : 'limp']: { to: [] } }) })), pick(off), 'by spot');
      for (const m of [2, 3]) assert.deepStrictEqual(pick(go(x, { one: Object.assign({}, one, { table: m }) })), x.seats.length <= m ? pick(on) : pick(off), 'only at tables of at most that many'); if (!(x.toCall > 0)) {
        // folds [p, k, max]: a friend whose own folds to such raises are above max gets the usual raise again; first in it asks for nothing.
        const w = (n, f) => pick(go(Object.assign({}, x, { opponents: [Object.assign({}, x.opponents[0], { tally: Object.assign({}, x.opponents[0].tally, { limpBigN: n, limpBigF: f }) })] }), { one: Object.assign({}, one, { folds: [0.2, 10, 0.36] }) }));
        assert.deepStrictEqual([w(0, 0), w(10, 5), w(10, 6), w(3, 3), w(40, 14)], [pick(on), pick(on), pick(off), pick(off), pick(on)], 'his own folds'); n.own++;
      }
      for (const seats of [undefined, x.seats.concat([Object.assign({}, x.seats[0], { name: 'Z9' })])]) { const y = Object.assign({}, x, { seats }); assert.deepStrictEqual(pick(go(y, { one: Object.assign({}, one, { table: 2 }) })), pick(go(y, null)), 'a third seat, or no list of seats'); }
    }
    // One size whatever the policy says (over: null): taken with half the pot, where it is more than 1.15 x today's; it may be the menu's own.
    for (const t of [5, 8]) { const f = go(x, { one: { to: [t], over: null } }), a = Math.round((t * bb - hb) / step) * step, ok = bet(off.best) && !(Math.min(off.equity.share, f.policy.used ? f.equity.share : 1) < 0.5) && hb + a > 1.15 * (hb + off.best.amount) && a < 0.9 * x.stack; if (f.policy.used) { n.fixed++; assert.ok(ok); close(f.best.amount, a, step + 1e-9); if (menuOf(x).some((o) => bet(o) && o.amount === f.best.amount)) n.own++; } else assert.deepStrictEqual(pick(f), pick(off)); }
  }
  assert.strictEqual(E.FRIEND_POLICY.big, null); if (process.env.SHOW) console.log(JSON.stringify(n)); assert.ok(n.grown >= 6 && n.same + n.weak >= 3 && n.other >= 6 && n.limp >= 2 && n.open >= 2 && n.fixed >= 6 && n.own >= 2, JSON.stringify(n));
});

test('policy before the flop: a friend with chips in hardly folds to a few chips more', () => {
  let n = 0, before = 0;
  for (const x of at(0, 1, (y) => y.toCall > 4 * y.bigBlind && y.opponents[0].stack > 0.2 * y.pot && y.stack > y.toCall + 0.2 * y.pot).slice(0, 12)) {
    const opts = [{ kind: 'call', amount: x.toCall }, { kind: 'raise', amount: x.toCall + 0.02 * x.pot }], go = (pf) => run(x, Object.assign({}, PF, { pf }), opts), r = go({}), old = go({ tiny: 0 }); if (r.why) continue; n++;
    const [c, few] = r.acts, was = old.acts[1]; close(old.acts[0].ev, c.ev, 0.02 * x.pot, 'the call'); before = Math.max(before, was.foldP);
    assert.ok(few.foldP <= 0.2 * was.foldP + 1e-9 && few.foldP < 0.03, `folds ${was.foldP} -> ${few.foldP}`); assert.ok(few.ev <= was.ev + 1e-6 * x.pot, 'worth no more than with those folds');
  }
  assert.ok(n >= 4 && before > 0.05, `${n} spots, folds before ${before}`);
});

test('policy before the flop: what a flop brings, by hand', () => {
  const T0 = Object.assign({}, F.preDefaults, { flop: null }), hc = (n) => E._pf.classIndex(n), q = { s: 0.5, spr: 8, n: 1, after: 1, last: 0, raises: 0, hc: hc('K7o'), pot: 6 };
  close(F.flopEdge(T0, q), T0.edge[0], 1e-12); close(F.flopEdge(T0, Object.assign({}, q, { n: 3, spr: 2 })), T0.edge[1] / 2, 1e-12); close(F.flopEdge(T0, Object.assign({}, q, { spr: 0 })), 0, 1e-12);
  const flop = { one: 0.1, x: 0.01, xp: 0.2, n: -0.03, conn: 0.08, su: 0.05, hr: 0.007, fr: -0.009, ip: 0.004, rr: -0.02 }, f = (o) => F.flopEdge(Object.assign({}, T0, { flop }), Object.assign({}, q, o));
  close(f({}), 0.1, 1e-12, 'a fair share heads-up'); close(f({ hc: hc('98s') }), 0.1 + 0.08 + 0.05, 1e-12, 'one gap apart, suited'); close(f({ hc: hc('J8o') }), 0.1 + 0.04, 1e-12, 'three apart'); close(f({ hc: hc('T5s') }), 0.15, 1e-12); close(f({ hc: hc('77') }), 0.1, 1e-12, 'a pair is not connected');
  close(f({ s: 0.75 }), 0.1 + 0.21 * Math.log(3), 1e-12, 'ahead'); close(f({ s: 0.25 }), 0.1 - 0.01 * Math.log(3), 1e-12, 'behind'); close(f({ s: 0.25, n: 3 }), 0.1 - 0.03 * Math.log2(3), 1e-12, 'fair with three in');
  close(f({ last: 1 }), 0.107, 1e-12); close(f({ last: 2 }), 0.091, 1e-12); close(f({ last: 3 }), 0.091, 1e-12); close(f({ after: 0 }), 0.104, 1e-12); close(f({ raises: 1, last: 1 }), 0.107, 1e-12); close(f({ raises: 2, last: 2 }), 0.071, 1e-12, 're-raised'); close(f({ spr: 1 }), 0.025, 1e-12);
});

test('policy before the flop: the fast walk against the plain one', () => {
  const spots = at(0, 1).slice(0, 14).concat(at(0, 2).slice(0, 4), at(0, 3).slice(0, 2)), pf = { eps: 0, deals: 60, boards: 3, cap: 3 }; let n = 0, facing = 0;
  for (const x of spots) {
    const flop = n & 1 ? { one: 0.05, xp: 0.4, n: -0.05, conn: 0.08, su: 0.03, hr: 0.02, ip: 0.03, rr: -0.04 } : null, more = { pf: Object.assign({}, pf, x.opponents.length > 1 ? { cap: 2 } : {}, { flop, later: n % 3 ? 1.2 : 0 }) }, opts = menuOf(x).filter((o) => o.kind !== 'raise' || o.amount < x.stack), r = run(x, Object.assign({}, PF, more), opts); if (r.why) continue;
    const p = plainPre(x, opts, more); n++; if (x.toCall > 0) facing++;
    r.acts.forEach((a) => { const j = opts.findIndex((o) => o.kind === a.kind && o.amount === a.amount); close(a.ev, p[j], 1e-6 * (x.pot + x.stack), `${x.opponents.length} friends, ${a.kind} ${a.amount}`); });
  }
  assert.ok(n >= 16 && facing >= 4 && leans > 50, `only ${n} spots, ${facing} facing a bet, ${leans} pots leaned`);
});

test('policy before the flop: calling an all-in is the pot by equity, and the deals follow the ranges', () => {
  let n = 0, tilted = 0;
  for (const x of at(0, 1, (y) => y.toCall >= y.stack - 1e-9 || y.opponents[0].stack <= 1e-9)) {
    const two = [{ kind: 'fold', amount: 0 }, { kind: 'call', amount: Math.min(x.toCall, x.stack) }], r = run(x, Object.assign({}, PF, { pf: { tilt: null } }), two); if (r.why || !(x.toCall > 0)) continue; n++;
    const o = F.ranges(F.model(F.params), x, { own: true }).opps[0]; let z = 0, v = 0; const rng = rng32(7);
    for (let k = 0; k < 60000; k++) {   // hands by weight, boards at random
      const a = Math.floor(rng() * 52), b = Math.floor(rng() * 52); if (a === b || x.hero.includes(a) || x.hero.includes(b)) continue;
      const w = o.w[E.comboIndex(Math.min(a, b), Math.max(a, b))]; if (!(w > 0)) continue;
      const used = new Set([a, b, ...x.hero]), B = []; while (B.length < 5) { const c = Math.floor(rng() * 52); if (!used.has(c)) { used.add(c); B.push(c); } }
      const s = E.evaluate([...B, ...x.hero], 7), t = E.evaluate([...B, a, b], 7); z += w; v += w * (s > t ? 1 : s === t ? 0.5 : 0);
    }
    const c = Math.min(x.toCall, x.stack), S = F.ranges(F.model(F.params), x, { own: true }).S; close(r.eq, v / z, 0.02, 'equity');
    let pot = 0; for (const t of S.tot) pot += Math.min(t, S.tot[S.stg.length ? x.seats.indexOf(x.heroName) : 0] + c); close(r.acts[1].ev, r.eq * (pot + c) - c, 1e-6 * (x.pot + x.stack), 'the call');
    // With more than 15bb in he holds stronger hands than his range says (FP_PF.tilt), so the call is worth a little less; with less in, the same.
    const deep = S.tot.some((t, i) => i !== x.seats.indexOf(x.heroName) && !S.out[i] && t > 15 * x.bigBlind), q = run(x, PF, two).acts[1].ev; if (deep) tilted++;
    assert.ok(deep ? q < r.acts[1].ev && q > r.acts[1].ev - 0.12 * (pot + c) : Math.abs(q - r.acts[1].ev) < 1e-6 * (x.pot + x.stack), `the tilt: ${r.acts[1].ev} -> ${q}`);
  }
  assert.ok(n >= 3 && tilted >= 1, `only ${n} all-ins, ${tilted} with many chips in`);
  // Several friends: each one's cards come as his range has them, and hero's share is the one a plain deal gives.
  const x = at(0, 3)[0], R = F.ranges(F.model(F.params), x, { own: true }), D = F.deals(R.opps, x.hero, F.preDefaults, 3); close(D.w.reduce((a, b) => a + b, 0), 1, 1e-9);
  const rng = rng32(11), deck = (used) => { let c; do c = Math.floor(rng() * 52); while (used.has(c)); used.add(c); return c; }; let z = 0, v = 0;
  for (let k = 0; k < 40000; k++) {
    const used = new Set(x.hero), hands = R.opps.map(() => [deck(used), deck(used)]), w = hands.reduce((p, q, j) => p * R.opps[j].w[E.comboIndex(Math.min(...q), Math.max(...q))], 1); if (!(w > 0)) continue;
    const B = [1, 2, 3, 4, 5].map(() => deck(used)), s = E.evaluate([...B, ...x.hero], 7), t = hands.map((q) => E.evaluate([...B, ...q], 7)); z += w; if (t.every((q) => q <= s)) v += w / (1 + t.filter((q) => q === s).length);
  }
  let sh = 0; const s = D.share(7); for (let k = 0; k < D.M; k++) sh += D.w[k] * s[k]; close(sh, v / z, 0.02, 'three friends');
});

test('policy before the flop: legal advice with EVs inside what can be won or lost, and no new raise with less than a fair share', () => {
  const cnt = {}; let used = 0, guarded = 0, moved = 0;
  for (const x of ALL) {
    const k = x.opponents.length; if (x.board.length) continue; cnt[k] = (cnt[k] || 0) + 1; if (cnt[k] > 16) continue;
    const inp = Object.assign({}, x, small, { preflopIterations: 120, policy: PF }), r = E.analyzeSync(inp), bad = adviceProblems(inp, r);
    assert.deepStrictEqual(bad, [], `${k} friends, pot ${x.pot} call ${x.toCall} stack ${x.stack}: ${bad.join('; ')}`);
    if (!r.policy.used) { assert.ok(k > E.FRIEND_POLICY.opps[0], r.policy.why); continue; }
    used++; const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > x.toCall + 1e-9), m = r.policy.main, eq = Math.min(r.equity.share, m.eq);
    assert.strictEqual(r.policy.w, PF.w0); if (r.policy.guard) guarded++; if (r.best.kind !== m.kind || Math.abs(r.best.amount - m.amount) > 0.01) moved++;
    if (eq < 1 / (k + 1) && up(r.best)) assert.ok(up(m) && r.best.amount <= m.amount + 1e-6, `${k} friends: a new weak raise, equity ${eq}`);
    for (const a of r.policy.acts) assert.ok(a[0] === 'fold' ? a[2] === 0 : isFinite(a[2]) && a[2] >= -x.stack - 1e-6 && a[2] <= x.pot + x.stack * k, JSON.stringify(a));
    const chk = r.policy.acts.find((a) => a[0] === 'check'); if (chk) assert.ok(chk[2] >= -1e-6, 'a check can be followed by a fold');
    // Off, the usual advice: its pick is the one the policy's result names as main's.
    const off = E.analyzeSync(Object.assign({}, inp, { policy: NO })); assert.ok(off.best.kind === m.kind && Math.abs(off.best.amount - m.amount) < 0.01, 'the usual pick');
  }
  assert.ok(used >= 40 && guarded >= 1 && moved >= 3, `${used} used, ${guarded} guarded, ${moved} moved`);
});

// ---- The tracker's lists ----
const rec = (t) => E.makePolicyRecorder(() => 'typical', () => t.poolTally());
// A session of random hands, each on its own clock (a minute apart), as the panel keeps them.
function session(seeds, opt) {
  const o = opt || {}, t = new T({ players: {} }); let now = 1.76e12;
  t.linkReads = false; t.markSeed = false; t.clock = () => now; if (o.record !== false) t.policy = rec(t);
  t.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical');
  seeds.forEach((s, i) => { const h = randomHand(rng32(s), Object.assign({ players: o.players || 4, bb: 2 }, loose, { reveal: true })); now = 1.76e12 + i * 6e4; for (const m of h.msgs) { now += 50; t.handle(m.ev, m.data, m.snap); } if (o.after) o.after(t, i); });
  return t;
}
const LISTS = Object.values(T.FP_LISTS);

// What the hand log keeps of a result, straight and through each panel's slim (extension/slim.js, src/userscript-core.js): all three the same.
function logged(x, res) {
  const fs = require('fs'), path = require('path'), vm = require('vm'), S = logged.slims || (logged.slims = (() => {
    const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8'), i0 = us.indexOf('function slim(r) {');
    return { extension: vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {}), userscript: vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite }) };
  })());
  const log = (r) => { const t = new T({ players: {} }); t.hand = { board: x.board, finished: false }; t.noteAdvice('Bet', 1, r, (sc) => sc.kind); return JSON.parse(JSON.stringify(t.hand.advice[0])); }, a = log(res);
  for (const k in S) assert.deepStrictEqual(log(S[k](res)), a, k);
  return a;
}
test('hand log: both models\' EVs of every option are kept, through both panels\' slim', () => {
  for (const x of [at(5, 1)[1], at(4, 2)[0], at(3, 2)[0], at(3, 5)[0]]) {
    const r = E.analyzeSync(Object.assign({}, x, small, { policy: true })), a = logged(x, r);
    if (x.opponents.length > 4) assert.deepStrictEqual(a.policy, { off: 'players' });
    else {
      assert.strictEqual(a.policy.w, x.opponents.length > 1 ? 0.85 : 0.7); assert.strictEqual(a.solve, 'policy');
      assert.ok(a.policy.acts.length >= 2 && a.policy.acts.every((q) => q.length === 5 && typeof q[2] === 'number' && typeof q[3] === 'number'), JSON.stringify(a.policy));
      assert.ok(a.policy.was.length === 4 && a.policy.acts.some((q) => q[0] === a.policy.was[0] && q[1] === a.policy.was[1] && q[3] === a.policy.was[3]), JSON.stringify(a.policy));
    }
  }
});

test('policy: the vote for a call or a check behind one friend (FRIEND_POLICY.vote, off), and nothing else', () => {
  assert.strictEqual(E.FRIEND_POLICY.vote, null);
  // The rule on made-up options: [kind, amount, the mix's EV, the policy's EV]; the pick is the mix's best.
  const cfg = E.policyOf({ policy: { vote: null } }), up = [['fold', 0, 0, 0], ['call', 10, 5, 6], ['raise', 40, 7, 4]], out = [['fold', 0, 0, 0], ['call', 10, -1, 2], ['raise', 40, -3, -2]];
  const v = (l, o) => { const acts = l.map(([kind, amount, ev, policyEv, foldP]) => ({ kind, amount, ev, policyEv, foldP })), q = Object.assign({ n: 3, eq: 0.6, k: 1, tc: 10, main: { kind: 'raise', amount: 40 } }, o), best = acts.slice().sort((x, y) => y.ev - x.ev)[0], r = E.policyVote(acts, q.main, q.eq, q.n, q.behind ? E.policyOf({ policy: { vote: { 3: true, behind: q.behind } } }) : cfg, q.tc, q.k, 1, best, q.ip, 10, q.known); assert.ok(!r || acts.includes(r.act)); return r && r.act.kind + ' ' + r.act.amount + (r.more ? ' more' : ''); };
  assert.deepStrictEqual([v(up), v(up, { n: 4 }), v(up, { n: 5 }), v(up, { k: 2 }), v(up, { tc: 0 }), v([up[0], up[1], ['raise', 40, 7, 6.5]])], ['call 10', null, null, null, null, null]);
  assert.deepStrictEqual([v(out, { n: 5 }), v(out), v(out, { n: 4 }), v(out, { n: 5, k: 2 }), v([out[0], ['call', 10, -1, -0.5], out[2]], { n: 5 })], ['call 10', null, null, null, null]);
  assert.strictEqual(v([up[0], up[1], ['allin', 40, 7, 4]]), 'call 10'); assert.strictEqual(v([out[0], ['allin', 8, -1, 2]], { n: 5 }), 'allin 8', 'a call that takes the stack'); assert.strictEqual(v([up[0], ['call', 10, 5, -1], up[2]]), null, 'never a fold');
  const free = [['check', 0, 3, 5], ['bet', 10, 4, 4.5], ['bet', 5, 3.5, 4]], open = (o, l) => v(l || free, Object.assign({ tc: 0, main: { kind: 'bet', amount: 10 }, ip: true }, o));
  assert.deepStrictEqual([open(), open({ ip: false }), open({ n: 4 }), open({ n: 5 }), open({ k: 2 }), open({}, [free[0], ['bet', 10, 4, 5.5], free[2]]), open({}, [['check', 0, 6, 5], free[1], free[2]]), v(up, { ip: true })], ['check 0', null, null, null, null, null, null, 'call 10']);
  // vote.behind: fewer folds to a bet behind his check. Half the folds of a bet worth 3.2 in a pot of 10 gone to 0.411: 1.99, less than the check's 3.
  const near = (p, ev, f) => [['check', 0, 3, 3], ['bet', 10, 4, ev, f]].concat(p ? [p] : []);
  assert.deepStrictEqual([open({}, near(null, 3.2, 0.5)), open({ behind: 0.36 }, near(null, 3.2, 0.5)), open({ behind: 0.36 }, near(null, 4.3, 0.5)), open({ behind: 0.36 }, near(null, 12, 0.5)), open({ behind: 0.36 }, near(null, 3.2, 0)), open({ behind: 0.36 }), open({ behind: 0.36, ip: false }, near(null, 3.2, 0.5)), open({ behind: 0.36, k: 2 }, near(null, 3.2, 0.5)), open({ behind: 0.36, known: true }, near(null, 3.2, 0.5)),
    open({ behind: 0.36 }, near(['bet', 5, 3.5, 3.3, 0.01], 3.2, 0.5)), v([up[0], up[1], ['raise', 40, 7, 6.1, 0.5]], { behind: 0.36 })], [null, 'check 0 more', null, null, null, 'check 0', null, null, null, null, null]);
  // At the table: off, the advice is the one without it and says where the vote would change it; on, that choice is played, nothing else changes.
  // (Without the step, which decides the flop before the vote is asked.)
  const go = (x, vote) => E.analyzeSync(Object.assign({}, x, small, { policy: { vote, step: null } })), list = (r) => r.ranked.map((o) => [o.kind, o.amount, o.ev + 0].join()).sort(), n = { flop: 0, behind: 0, more: 0, river: 0, no: 0 };
  const facing = (s, k, m, L) => (L || at(s, k)).filter((x) => x.board.length === s && x.opponents.length === k && x.toCall > 0).slice(0, m), more = inputs([10413, 11836, 12272, 12415], loose), open3 = (L, m, ip) => L.filter((x) => x.board.length === 3 && x.opponents.length === 1 && !(x.toCall > 0) && (x.inPosition !== false) === ip).slice(0, m); // (hands that show it on the river, and below behind him)
  for (const [s, k, L] of [[3, 1, facing(3, 1, 60)], [5, 1, facing(5, 1, 9, more).concat(facing(5, 1, 4))], [4, 1, facing(4, 1, 4)], [3, 2, facing(3, 2, 3)], [3, 1, open3(inputs([12000, 12061, 12172, 15073, 15204, 15234], loose).concat(ALL), 12, true)], [3, 1, open3(ALL, 8, false)]]) for (const x of L) {
    const off = go(x, null), on = go(x, { 3: true, 5: true }), w = off.policy.used ? off.policy.vote : null;
    // With vote.behind: the same choices, and behind his check some more of them, marked.
    const wide = go(x, { 3: true, 5: true, behind: 0.36 }), z = wide.policy.used ? wide.policy.vote : null, now = [wide.best.kind, wide.best.amount]; assert.deepStrictEqual(list(wide), list(off)); assert.deepStrictEqual(adviceProblems(x, wide), []);
    if (w || !z) { assert.deepStrictEqual(z, on.policy.vote); assert.deepStrictEqual(now, [on.best.kind, on.best.amount]); }
    else { n.more++; assert.ok(s === 3 && k === 1 && !(x.toCall > 0) && x.inPosition !== false && z.on && z.more && z.kind === 'check'); assert.deepStrictEqual(now, ['check', 0]); assert.deepStrictEqual([off.best.kind, off.best.amount], z.mix); }
    assert.deepStrictEqual(list(on), list(off)); assert.deepStrictEqual(adviceProblems(x, on), []);
    if (!w) { n.no++; assert.ok(!on.policy.vote); assert.deepStrictEqual([on.best.kind, on.best.amount, on.margin], [off.best.kind, off.best.amount, off.margin]); continue; }
    n[s === 3 ? (x.toCall > 0 ? 'flop' : 'behind') : 'river']++; assert.ok(k === 1 && s !== 4 && !w.on && on.policy.vote.on && w.by >= 0 && (x.toCall > 0 || (x.inPosition !== false && w.kind === 'check')), JSON.stringify(w));
    assert.deepStrictEqual([on.best.kind, on.best.amount], [w.kind, w.amount]); assert.deepStrictEqual([off.best.kind, off.best.amount], w.mix); assert.ok((on.best.amount || 0) <= x.toCall + 1e-9 && on.best.kind !== 'fold'); assert.ok(s === 3 ? off.best.amount > x.toCall : off.best.kind === 'fold');
    const only = go(x, { [s === 3 ? 5 : 3]: true }); assert.deepStrictEqual([only.best.kind, only.best.amount], w.mix, 'each street has its own switch');
    if (s === 3) for (const kind of ['call', 'check']) { const r = go(x, { 3: kind }), mine = (kind === 'call') === x.toCall > 0; assert.deepStrictEqual([r.best.kind, r.best.amount], mine ? [w.kind, w.amount] : w.mix, 'and so has each of the two flop choices'); assert.strictEqual(r.policy.vote.on, mine); }
    const t = new T({ players: {} }); t.hand = { board: [], finished: false }; t.noteAdvice('Call', 1, on, (sc) => sc.kind); const a = t.hand.advice[0].policy.vote; assert.ok(a[0] === w.kind && a[3] === 1); close(a[2], w.by, 0.01, 'the hand log');
  }
  if (process.env.SHOW) console.log(JSON.stringify(n)); assert.ok(n.flop >= 2 && n.behind >= 3 && n.more >= 2 && n.river >= 2 && n.no >= 30, JSON.stringify(n));
});

test('policy: on the flop with one friend left the policy alone between a bet or raise and the quiet choice (FRIEND_POLICY.step)', () => {
  assert.deepStrictEqual(E.FRIEND_POLICY.step, { 3: 1 });
  // The rule on made-up options: [kind, amount, the policy's EV, the usual advice's]; the mix is 0.7 / 0.3, the pick after the step the best EV.
  const cfg = E.policyOf({ policy: {} }), s = (l, o) => {
    const q = Object.assign({ n: 3, eq: 0.6, tc: 0, main: { kind: 'bet', amount: 10 }, x: 1 }, o), acts = l.map(([kind, amount, policyEv, usualEv]) => ({ kind, amount, policyEv, usualEv, ev: 0.7 * policyEv + 0.3 * usualEv }));
    const r = E.policyStep(acts, q.main, q.eq, q.n, cfg, q.tc, 1, q.x), b = E.policyPick(r, q.main, q.eq, q.n, cfg, q.tc, 1, 1).best; assert.ok(r.length === acts.length && r.every((a, i) => a.kind === acts[i].kind && a.policyEv === acts[i].policyEv && (a.ev === acts[i].ev || a.kind !== 'check' && a.kind !== 'call' && a.kind !== 'fold')));
    return b.kind + ' ' + b.amount;
  };
  const less = [['check', 0, 3, 1], ['bet', 10, 2.5, 4], ['bet', 5, 2.4, 3]], more = [['check', 0, 3, 4], ['bet', 10, 3.5, 2], ['bet', 5, 3.4, 2.1]], raise = [['fold', 0, 0, 0], ['call', 10, 6, 3], ['raise', 40, 5, 9]];
  assert.deepStrictEqual([s(less, { x: 0.7 }), s(less), s(more, { x: 0.7 }), s(more), s(raise, { tc: 10, main: { kind: 'raise', amount: 40 }, x: 0.7 }), s(raise, { tc: 10, main: { kind: 'raise', amount: 40 } })], ['bet 10', 'check 0', 'check 0', 'bet 10', 'raise 40', 'call 10']);
  // With under half the pot it takes a bet away but never gives one, and none bigger than the usual advice's.
  assert.deepStrictEqual([s(less, { eq: 0.4 }), s(more, { eq: 0.4, main: { kind: 'check', amount: 0 } }), s(more, { eq: 0.4 }), s(more, { eq: 0.4, main: { kind: 'bet', amount: 5 } })], ['check 0', 'check 0', 'check 0', 'check 0']);
  assert.strictEqual(s([['fold', 0, 0, 0], ['call', 10, -2, 1], ['raise', 40, -1, -3]], { tc: 10 }), 'fold 0', 'a call against a fold stays with the mix'); assert.strictEqual(s([['check', 0, 3, 1], ['allin', 90, 2, 6]]), 'check 0'); assert.strictEqual(s([['fold', 0, 0, 0], ['allin', 8, 1, -1]], { tc: 10 }), 'allin 8', 'a call that takes the stack');
  // It swaps a bet or raise for the quiet choice, or the other way, and nothing else: where either pick is a fold, today's pick and its numbers stay
  // (the first run: 3 all-ins of 4,459 changes became folds). [options, today's pick, what the moved numbers alone would pick].
  const tc = 10, pickOf = (l) => E.policyPick(l, null, 0.6, 3, cfg, tc, 1, 1), to = (l, p, folds) => E.policyStepPick(l, p, { kind: 'raise', amount: 40 }, 0.6, 3, cfg, tc, 1, 1, 1, folds), opt = (l) => l.map(([kind, amount, policyEv, usualEv]) => ({ kind, amount, policyEv, usualEv, ev: 0.7 * policyEv + 0.3 * usualEv }));
  for (const [l, a, b] of [[[['fold', 0, 0, 0], ['call', 10, -0.5, -3], ['raise', 40, 0.1, 2]], 'raise', 'fold'], [[['fold', 0, 0, 0], ['call', 10, 1, -4], ['raise', 40, 3, -8]], 'fold', 'raise'], [[['fold', 0, 0, 0], ['call', 10, -2, -12], ['allin', 90, 1.5, 0.3]], 'allin', 'fold']]) {
    const x = opt(l), p = pickOf(x); assert.deepStrictEqual([p.best.kind, pickOf(E.policyStep(x, null, 0.6, 3, cfg, tc, 1, 1)).best.kind], [a, b]);
    const r = to(x, p); assert.ok(r.acts === x && r.pick === p, 'a fold is never touched');
  }
  // Everywhere else it is the pick of the moved numbers, and with the same pick today's numbers stay. An all-in that the near-tie rule ends as a fold counts as one (`folds`).
  const rnd = rng32(77), many = { fold: 0, same: 0, moved: 0, none: 0, tie: 0 };
  for (let i = 0; i < 20000; i++) {
    const r1 = () => Math.round((rnd() * 16 - 8) * 100) / 100, x = opt([['fold', 0, 0, 0], ['call', 10, r1(), r1()], ['raise', 30, r1(), r1()], ['raise', 60, r1(), r1()]].concat(rnd() < 0.5 ? [['allin', 90, r1(), r1()]] : [])), p = pickOf(x);
    const low = rnd() < 0.3 ? 0.4 : 0.6, usual = rnd() < 0.5 ? { kind: 'raise', amount: 30 } : { kind: 'call', amount: 10 }, q = E.policyPick(x, usual, low, 3, cfg, tc, 1, 1), moved = E.policyStep(x, usual, low, 3, cfg, tc, 1, 1), alt = E.policyPick(moved, usual, low, 3, cfg, tc, 1, 1);
    const r = E.policyStepPick(x, q, usual, low, 3, cfg, tc, 1, 1, 1), one = (o) => o.kind + ' ' + o.amount, folds = [q.best, alt.best].some((o) => o.kind === 'fold');
    if (moved === x) many.none++; else if (folds) many.fold++; else if (one(q.best) === one(alt.best)) many.same++; else many.moved++;
    if (moved === x || folds || one(q.best) === one(alt.best)) assert.ok(r.acts === x && r.pick === q); else { assert.deepStrictEqual([r.acts, r.pick], [moved, alt]); assert.ok(up(r.pick.best) !== up(q.best)); }
    if (p.best.kind === 'raise') { const t = to(x, p, (l, o) => o.kind === 'call'); if (one(E.policyPick(E.policyStep(x, { kind: 'raise', amount: 40 }, 0.6, 3, cfg, tc, 1, 1), null, 0.6, 3, cfg, tc, 1, 1).best) === 'call 10') { many.tie++; assert.ok(t.acts === x && t.pick === p); } }
  }
  assert.ok(Object.values(many).every((v) => v > 300), JSON.stringify(many)); function up(o) { return o.kind === 'raise' || o.kind === 'allin'; }
  // At the table: off, the advice is the one without it and says where the switch would change it; on, that pick is played.
  const go = (x, step) => E.analyzeSync(Object.assign({}, x, small, { mix: false, policy: { step } })), pick = (r) => [r.best.kind, r.best.amount], bets = (r, x) => r.best.kind !== 'fold' && r.best.kind !== 'check' && r.best.amount > x.toCall + 1e-9, n = { less: 0, more: 0, low: 0, no: 0, other: 0, tie: 0, fold: 0 };
  // What the moved numbers alone would pick there, from the options in the result.
  const raw = (r, x) => { const p = r.policy, l = p.acts.map(([kind, amount, policyEv, usualEv]) => ({ kind, amount, policyEv, usualEv, ev: p.w * policyEv + (1 - p.w) * usualEv })), e = Math.min(r.equity.share, p.main.eq == null ? 1 : p.main.eq); return E.policyPick(E.policyStep(l, p.main, e, 3, cfg, x.toCall, 1, 1), p.main, e, 3, cfg, x.toCall, 1, x.bigBlind).best.kind; };
  for (const x of ALL.filter((y) => y.board.length === 3 && y.opponents.length === 1).slice(0, 110).concat(at(4, 1).slice(0, 5), at(5, 1).slice(0, 4), at(3, 2).slice(0, 4), at(0, 1).slice(0, 2))) {
    const off = go(x, null), on = go(x, { 3: 1 }), w = off.policy.used ? off.policy.step : null, eq = off.policy.used ? Math.min(off.equity.share, off.policy.main.eq == null ? 1 : off.policy.main.eq) : null; assert.deepStrictEqual(adviceProblems(x, on), []);
    if (!w) { // The switch has no say: not one number moves.
      n[x.board.length === 3 && x.opponents.length === 1 ? 'no' : 'other']++; assert.ok(!on.policy.step); assert.deepStrictEqual([pick(on), on.ranked.map((o) => o.ev), on.margin, on.allinTie], [pick(off), off.ranked.map((o) => o.ev), off.margin, off.allinTie]);
      if (off.policy.used && x.board.length === 3 && x.opponents.length === 1 && x.toCall > 0 && (off.best.kind === 'fold') !== (raw(off, x) === 'fold')) n.fold++; continue;
    }
    if (on.allinTie) { n.tie++; assert.ok(w.kind === 'allin' && !bets(on, x) && on.best.kind !== 'fold', 'a near tie is still not played all-in'); continue; }
    assert.ok(x.board.length === 3 && x.opponents.length === 1 && !w.on && on.policy.step.on && bets(on, x) !== bets(off, x) && on.best.kind !== 'fold' && off.best.kind !== 'fold', JSON.stringify(w)); assert.deepStrictEqual([pick(on), pick(off)], [[w.kind, w.amount], w.mix]); assert.deepStrictEqual(on.policy.acts, off.policy.acts);
    n[bets(on, x) ? 'more' : 'less']++; if (eq < 0.5) { n.low++; assert.ok(!bets(on, x), 'a bet with under half the pot that was not there'); }
    const act = (o) => off.policy.acts.find((a) => a[0] === o[0] && Math.abs(a[1] - o[1]) < 2e-3), [a, b] = [act(pick(on)), act(pick(off))]; assert.ok(a[2] >= b[2] - 2e-3, 'the policy puts the new pick above the old one'); close(w.by, a[2] - b[2], 3e-3);
    assert.deepStrictEqual(pick(go(x, { 3: 0.7 })), pick(off), "at the mix's own share nothing moves"); assert.deepStrictEqual(pick(go(x, { 4: 1, 5: 1 })), pick(off), 'each street has its own switch');
    const t = new T({ players: {} }); t.hand = { board: [], finished: false }; t.noteAdvice('Check', 1, on, (sc) => sc.kind); const g = t.hand.advice[0].policy.step; assert.ok(g[0] === w.kind && g[3] === 1 && g[4] === w.mix[0]); close(g[2], w.by, 0.01, 'the hand log');
  }
  if (process.env.SHOW) console.log(JSON.stringify(n)); assert.ok(n.less >= 3 && n.more >= 1 && n.low >= 1 && n.no >= 40 && n.other >= 12 && n.tie >= 1, JSON.stringify(n));
});

// ---- His own betting numbers by seat and street (FRIEND_POLICY.seat, FP_SEAT) ----
const NOW = 1.79e12, bets = (o) => Object.entries(o).flatMap(([s, [yes, no]]) => Array.from({ length: yes + no }, (_, i) => ({ l: 0, y: i < yes ? 1 : 0, t: NOW - 1e6 + i, s }))); // { l4: [bets, checks] }
const tagged = (x, profile, list) => Object.assign({}, x, { handT: NOW, opponents: [Object.assign({}, x.opponents[0], { profile, tally: Object.assign({}, x.opponents[0].tally, { fpBet: list }) })] });
test('small-edge re-raises (pfReraiseEdge, off): over one friend\'s raise a re-raise within the edge becomes the call, and nothing else moves', () => {
  const up = (x) => x.history.filter((e) => e.act === 'raise' || /bet$/.test(e.act)), acted = (x) => x.history.some((e) => e.who === x.heroName && e.act !== 'sb' && e.act !== 'bb');
  const first = (x) => x.toCall > 0 && up(x).length === 1 && up(x)[0].who === x.opponents[0].name && !acted(x), hands = [[50, 49], [35, 34], [22, 23], [46, 41], [48, 33], [40, 32]];
  const spots = ALL.filter((x) => !x.board.length && x.toCall > 0), here = spots.filter((x) => x.opponents.length === 1 && first(x));
  const not = [spots.find((x) => x.opponents.length === 2 && up(x).length === 1 && !acted(x)), spots.find((x) => x.opponents.length === 1 && up(x).length > 1), spots.find((x) => x.opponents.length === 1 && up(x).length === 1 && acted(x))].filter(Boolean);
  const bare = (r) => JSON.stringify(r, (k, v) => (k === 'ms' ? undefined : v)), go = (x, e) => E.analyzeSync(Object.assign({}, x, small, e === undefined ? {} : { pfReraiseEdge: e }));
  let cut = 0, kept = 0, jams = 0;
  assert.ok(here.length >= 5 && not.length >= 2, here.length + ' ' + not.length);
  for (const x0 of here) for (const h of hands) {
    const x = Object.assign({}, x0, { hero: h }), off = go(x), on = go(x, 3), call = off.ranked.find((o) => o.kind === 'call'), b = off.best;
    assert.strictEqual(bare(go(x, false)), bare(off)); assert.ok(!('reraiseCut' in off));
    const thin = b.kind === 'raise' && call && b.ev - call.ev < 3 * x.bigBlind;
    if (!thin) { assert.strictEqual(bare(on), bare(off), 'nothing moves'); if (b.kind === 'raise') kept++; if (b.kind === 'allin') jams++; continue; }
    cut++;
    assert.strictEqual(on.best.kind, 'call');
    assert.ok(on.reraiseCut && on.reraiseCut.kind === 'raise' && on.reraiseCut.amount === b.amount && Math.abs(on.reraiseCut.by - (b.ev - call.ev)) < 1e-9);
    if (cut < 4) { const g = logged(x, on).reraiseCut; assert.ok(g[0] === 'raise' && Math.abs(g[1] - b.amount) < 0.01 && Math.abs(g[2] - on.reraiseCut.by) < 0.01 && !logged(x, off).reraiseCut, 'the hand log'); }
    assert.strictEqual(JSON.stringify(on.ranked), JSON.stringify(off.ranked), 'no number moves');
  }
  if (process.env.SHOW) console.log(here.length, not.length, cut, kept, jams);
  assert.ok(cut >= 10 && kept >= 3 && jams >= 5, `${cut} cut, ${kept} kept, ${jams} all-in`);
  // Two friends left, a re-raise already in, or hero raised himself before: as it was, whatever the edge.
  for (const x of not) for (const h of hands) { const y = Object.assign({}, x, { hero: h }); assert.strictEqual(bare(go(y, 1000)), bare(go(y))); }
  // A mix of raises and the call: what the thin raises had goes to the call.
  let mixed = 0;
  for (const x0 of here) for (const h of hands.concat([[41, 36], [39, 12]])) for (const seed of [6, 8]) {
    const x = Object.assign({}, x0, { hero: h, mix: true, seed }), off = go(x), on = go(x, 3), c = off.ranked.find((o) => o.kind === 'call');
    if (!c || !off.mix || !off.mix.some((o) => o.kind === 'raise')) continue;
    const ev = (o) => (off.ranked.find((q) => q.kind === o.kind && Math.abs(q.amount - o.amount) < 1e-9) || o).ev; mixed++;
    if (on.mix) { close(on.mix.reduce((a, o) => a + o.freq, 0), off.mix.reduce((a, o) => a + o.freq, 0), 1e-6); assert.ok(!on.mix.some((o) => o.kind === 'raise' && ev(o) - c.ev < 3 * x.bigBlind)); }
  }
  if (process.env.SHOW) console.log('mixes', mixed);
  assert.ok(mixed >= 1, 'mixes seen ' + mixed);
});

test('smaller opens against Tada at a table of two (pfOpenCap): 5bb or more becomes the biggest raise below, under his number alone', () => {
  const blinds = (x) => x.history.every((e) => e.act === 'sb' || e.act === 'bb'), pre = ALL.filter((x) => !x.board.length && x.toCall > 0);
  const tag = (x, t, h, more) => Object.assign({}, x, small, { hero: h, mix: false, opponents: x.opponents.map((o) => (t ? Object.assign({}, o, { profile: t }) : o)) }, more);
  const here = pre.filter((x) => x.opponents.length === 1 && x.seats.length === 2 && blinds(x)).slice(0, 12), hands = [[48, 33], [40, 32], [47, 22], [46, 41], [50, 49], [51, 50]], cap = { tada: { to: 5, under: 0.64 } };
  const not = [pre.find((x) => x.opponents.length === 1 && x.seats.length === 2 && !blinds(x)), pre.find((x) => x.seats.length === 3), ALL.find((x) => !x.board.length && !(x.toCall > 0) && x.opponents.length === 1), ALL.find((x) => x.board.length && x.opponents.length === 1)].filter(Boolean);
  const bare = (r) => JSON.stringify(r, (k, v) => (k === 'ms' ? undefined : v)), go = (x, c) => E.analyzeSync(c === undefined ? x : Object.assign({}, x, { pfOpenCap: c })), sum = (m) => m.reduce((w, o) => w + o.freq, 0);
  let cut = 0, strong = 0, low = 0, mixed = 0, moved = 0;
  assert.ok(here.length >= 3 && not.length >= 3, here.length + ' ' + not.length);
  for (const x0 of here) for (const h of hands) for (const more of [{}, { mix: true, seed: 6 }]) {
    const x = tag(x0, 'tada', h, more), off = go(x, false), on = go(x), b = off.best, big = (o) => o.kind === 'raise' && x.heroBet + o.amount >= 4.95 * x.bigBlind;
    const less = off.ranked.filter((o) => o.kind === 'raise' && !big(o)).sort((p, q) => q.amount - p.amount)[0], acts = !!less && off.equity.share < 0.64;
    assert.strictEqual(bare(go(x, cap)), bare(on), 'his numbers are the default'); assert.ok(!('openCut' in off));
    for (const t of more.mix ? [] : ['mark', null]) { const y = tag(x0, t, h); assert.strictEqual(bare(go(y)), bare(go(y, false)), 'his alone'); }
    // A mix of opens: what the big ones had goes to the smaller one, and the rest stays.
    if (acts && off.mix && off.mix.some(big)) { mixed++; if (on.mix) { close(sum(on.mix), sum(off.mix), 1e-6); assert.ok(!on.mix.some(big)); } } else assert.strictEqual(JSON.stringify(on.mix), JSON.stringify(off.mix));
    // The list of options: the same options with the same EVs, and what the big opens were played goes to the smaller one, which moves up with it.
    const list = (r) => r.ranked.map((o) => bare(Object.assign({}, o, { freq: 0 }))).sort().join(), often = off.ranked.filter(big).reduce((w, o) => w + o.freq, 0), moves = acts && often > 0 && (big(b) || !!(off.mix && off.mix.some(big))), opt = (r) => bare(moves ? [list(r), r.best.amount, bare(Object.assign({}, r.best, { freq: 0 }))] : [r.ranked, r.best, r.runnerUp]);
    if (moves) {
      const at = (r, a) => r.ranked.find((o) => o.kind === 'raise' && o.amount === a); moved++;
      close(at(on, less.amount).freq, at(off, less.amount).freq + often, 1e-12); assert.ok(on.ranked.every((o) => !big(o) || o.freq === 0));
      const one = (o) => o.kind + o.amount, i = off.ranked.findIndex(big), was = off.ranked.map(one), sm = one(less), want = was.indexOf(sm) > i ? was.slice(0, i).concat(sm, was.slice(i).filter((k) => k !== sm)) : was; assert.deepStrictEqual(on.ranked.map(one), want, 'its place in the list'); assert.ok(on.ranked.includes(on.best) && (!on.runnerUp || on.ranked.includes(on.runnerUp)));
    }
    assert.strictEqual(list(on), list(off), 'no EV moves');
    const rest = (r) => bare(Object.assign({}, r, { mix: null, ranked: null, best: null, runnerUp: null })) + opt(r);
    if (!big(b) || !acts) { assert.strictEqual(rest(on), rest(off), 'nothing moves'); if (big(b)) strong++; else low++; continue; }
    cut++;
    assert.ok(on.best.kind === 'raise' && on.best.amount === less.amount && on.best.amount < b.amount);
    assert.ok(on.openCut && on.openCut.amount === b.amount && Math.abs(on.openCut.by - (b.ev - less.ev)) < 1e-9);
    if (cut < 4) { const g = logged(x, on).openCut; assert.ok(g[0] === 'raise' && Math.abs(g[1] - b.amount) < 0.01 && Math.abs(g[2] - on.openCut.by) < 0.01 && !logged(x, off).openCut, 'the hand log'); }
  }
  if (process.env.SHOW) console.log(here.length, not.length, cut, strong, low, mixed, moved);
  assert.ok(cut >= 5 && strong >= 2 && low >= 3 && mixed >= 2 && moved >= cut, `${cut} cut, ${strong} strong, ${low} low, ${mixed} mixes, ${moved} lists`);
  for (const x of not) for (const h of hands.slice(0, 4)) { if (x.board.some((c) => h.includes(c))) continue; const y = tag(x, 'tada', h); assert.strictEqual(bare(go(y)), bare(go(y, false))); }
});

test('policy: his own level of opening the betting by seat and street (FRIEND_POLICY.seat, on at tables of two), the tagged friend\'s alone', () => {
  assert.deepStrictEqual(E.FRIEND_POLICY.seat, { tada: 2 }); assert.deepStrictEqual(E.FP_SEAT, { sd: 1 });
  // each number is the fit on his own decisions there, on top of his general level, and stays put without any
  const L = bets({ l4: [0, 30], f4: [20, 5], l5: [12, 12] }), u = F.seat({ fpBet: L }, NOW, 0.4);
  for (const [k, n] of [['l4', [0, 30]], ['f4', [20, 5]], ['l5', [12, 12]]]) close(u[k], F.offset(L.filter((e) => e.s === k).map((e) => ({ l: 0.4, y: e.y, t: e.t })), NOW, 1), 1e-12, k);
  assert.ok(u.l4 < -1.5 && u.f4 > 0.3 && u.l5 < 0 && u.f3 === 0 && u.l3 === 0 && u.f5 === 0, JSON.stringify(u));
  assert.strictEqual(F.seat({ fpBet: L.map((e) => ({ l: e.l, y: e.y, t: e.t })) }, NOW, 0), null, 'lists from before the seat code'); assert.strictEqual(F.seat({}, NOW, 0), null);
  let n = 0, moved = 0;
  for (const st of [4, 5]) for (const x of lead(st).slice(0, 14)) {
    const opts = [{ kind: 'check', amount: 0 }, { kind: 'bet', amount: Math.min(x.stack, Math.max(x.bigBlind, 0.6 * x.pot)) }], ev = (b) => b.acts.map((a) => a.ev), go = (profile, seat, list) => run(tagged(x, profile, list), seat === undefined ? true : { seat }, opts);
    const never = bets({ l4: [0, 40], l5: [0, 40] }), a = go('tada', null, never); if (a.why) continue; n++;
    // the general level sees the same decisions, so only the seats' own part may differ from a list without the code
    assert.deepStrictEqual(ev(go('tada', undefined, never)), ev(go('tada', { tada: x.seats.length === 2 }, never)), 'as shipped'); assert.deepStrictEqual(ev(go('mark', undefined, never)), ev(a), 'as shipped, the other friend'); assert.deepStrictEqual(ev(go('mark', { tada: true }, never)), ev(a), 'the other friend'); assert.deepStrictEqual(ev(go(null, { tada: true }, never)), ev(a), 'nobody tagged');
    assert.deepStrictEqual(ev(go('tada', { mark: true }, never)), ev(a), 'the other switch'); assert.deepStrictEqual(ev(go('tada', { tada: true }, never.map((e) => ({ l: e.l, y: e.y, t: e.t })))), ev(a), 'no seats on the list'); assert.ok(!('seat' in a) && !('seat' in go('mark', { tada: true }, never)));
    const b = go('tada', { tada: true }, never); assert.deepStrictEqual(Object.keys(b.seat).sort(), ['f3', 'f4', 'f5', 'l3', 'l4', 'l5']); assert.ok(b.seat.l4 < -1 && b.seat.l5 < -1 && b.seat.f4 === 0);
    // a friend who never bets when checked to: hero's check ends the street, whatever the friend holds
    const S0 = b.R.S, i = b.R.opps[0].i, D = F.copy(S0), h = b.R.hero; F.act(D, h, 'check', 0, false); const seen = (rd) => { const c = F.facePost(D, i, rd); return c.uO; };
    close(seen(b.R.opps[0].rd) - seen(a.R.opps[0].rd), b.seat['l' + st], 0.006, 'after the check');
    if (ev(b).some((v, j) => Math.abs(v - ev(a)[j]) > 1e-9)) moved++;
  }
  assert.ok(n >= 16 && moved >= n - 2, `${moved} of ${n}`);
  // { tada: 2 }: at a table of two the same as { tada: true }, at a bigger one (or one of an unknown size) as if it were off, down to the whole advice
  let two = 0, big = 0; const three = inputs(Array.from({ length: 160 }, (_, i) => 15000 + i), { players: 3, styles: { H: styles, A1: { fold: 0.45, call: 0.4, check: 0.6 }, A2: styles } }), list2 = bets({ l3: [0, 20], l4: [0, 40], l5: [20, 20], f3: [30, 10], f4: [30, 8], f5: [20, 20] }), full = (x, seat) => { const r = E.analyzeSync(Object.assign({}, x, small, { seed: 5, mix: false, policy: { seat } })); return JSON.stringify(r, clean); }, clean = (k, v) => (/(^|[a-z])ms$|Ms$/.test(k) ? undefined : v);
  for (const st of [3, 4, 5]) for (const x0 of lead(st).slice(0, 4).concat(three.filter((y) => y.board.length === st && y.opponents.length === 1 && y.stack > y.pot && y.opponents[0].stack > y.pot).slice(0, 6))) {
    const x = tagged(x0, 'tada', list2), hu = x.seats.length <= 2, at2 = full(x, { tada: 2 }); assert.strictEqual(at2, full(x, hu ? { tada: true } : null), hu ? 'a table of two' : 'a bigger table'); assert.strictEqual(at2, JSON.stringify(E.analyzeSync(Object.assign({}, x, small, { seed: 5, mix: false })), clean), 'as shipped');
    if (hu) { two++; const y = Object.assign({}, x, { seats: undefined }); assert.strictEqual(full(y, { tada: 2 }), full(y, null), 'an unknown table'); } else { big++; assert.notStrictEqual(full(x, { tada: true }), at2, 'the first version was on there'); }
  }
  assert.ok(two >= 10 && big >= 10, `${two} tables of two, ${big} bigger`);
  // first to act: he has checked the flop to hero, hero checks behind, and the turn starts with him
  for (const x of DUEL.filter((y) => y.board.length === 3 && y.inPosition && !(y.toCall > 0) && y.stack > y.pot && y.opponents[0].stack > y.pot).slice(0, 5)) {
    const list = bets({ f4: [30, 2] }), a = run(tagged(x, 'tada', list), { seat: null }), b = run(tagged(x, 'tada', list), { seat: { tada: true } }); assert.ok(!a.why && b.seat.f4 > 0.5);
    const D = F.copy(b.R.S), i = b.R.opps[0].i; F.act(D, b.R.hero, 'check', 0, false); F.street(D, 4); close(F.facePost(D, i, b.R.opps[0].rd).uO - F.facePost(D, i, a.R.opps[0].rd).uO, b.seat.f4, 0.006, 'first to act');
  }
  // what he did so far: a check behind on the turn from a friend who never bets there says nothing about his cards, so his river range is stronger
  const back = DUEL.filter((x) => x.board.length === 5 && !(x.toCall > 0) && !x.inPosition && x.history.filter((e) => e.st === 'turn').length === 2 && x.history.filter((e) => e.st === 'turn').every((e) => e.act === 'check')); let up = 0, k = 0;
  for (const x of back.slice(0, 12)) { const list = bets({ l4: [0, 40] }), a = run(tagged(x, 'tada', list), { seat: null }), b = run(tagged(x, 'tada', list), { seat: { tada: true } }); if (a.why || b.why) continue; k++; if (b.eq < a.eq + 1e-9) up++; }
  assert.ok(k >= 5 && up === k, `${up} of ${k} river ranges after a check behind are stronger`);
  // the whole advice: on the result and in the hand log
  const x = lead(4)[0], on = E.analyzeSync(Object.assign(tagged(x, 'tada', bets({ l4: [0, 40] })), small, { seed: 5, mix: false, policy: { seat: { tada: true } } })); assert.ok(on.policy.used && on.policy.seat.l4 < -1);
  const t = new T({ players: {} }); t.hand = { board: x.board, finished: false }; t.noteAdvice('Bet', 1, on, (sc) => sc.kind); assert.deepStrictEqual(t.hand.advice[0].policy.seat, on.policy.seat, 'the hand log');
});

test('tracker: each decision of a friend goes on his lists with the prediction before it, once the hand is over', () => {
  const seen = [], seats = {}; let during = 0;
  const t = session([1, 2, 3, 4, 5, 6, 7, 8].map((x) => 400 + x), { after: (q) => seen.push(Object.values(q.db.players).reduce((a, r) => a + LISTS.reduce((b, k) => b + (r.tally[k] || []).length, 0), 0)) });
  assert.ok(seen.every((v, i) => !i || v >= seen[i - 1]) && seen[seen.length - 1] > 40, seen.join(' '));
  for (const r of Object.values(t.db.players)) for (const k of LISTS) for (const e of r.tally[k] || []) { assert.ok(isFinite(e.l) && (e.y === 0 || e.y === 1) && e.t >= 1.76e12); assert.deepStrictEqual(Object.keys(e).filter((x) => x !== 's').sort(), ['l', 't', 'y']); if (e.s) { assert.ok(k === 'fpBet' && /^[fl][345]$/.test(e.s), e.s); seats[e.s] = (seats[e.s] || 0) + 1; } during++; }
  assert.strictEqual(during, seen[seen.length - 1]);
  // alone with hero after the flop: every chance to open the betting carries the seat and the street, nothing else does
  const count = (q) => { const o = {}; for (const r of Object.values(q.db.players)) for (const e of r.tally.fpBet || []) if (e.s) o[e.s] = (o[e.s] || 0) + 1; return Object.entries(o).sort(); }, want = {};
  const two = session(Array.from({ length: 14 }, (_, i) => 900 + i), { players: 2 });
  for (const h of two.db.history) {
    const me = h.players.find((p) => p.hero).name; let st = null, acted = false, bet = false;
    for (const e of h.log) {
      if (e.st !== st) { st = e.st; acted = bet = false; }
      if (st !== 'pre' && !bet && e.who !== me) { const k = (acted ? 'l' : 'f') + { flop: 3, turn: 4, river: 5 }[st]; want[k] = (want[k] || 0) + 1; }
      if (/bet|raise|allin/.test(e.act)) bet = true; if (e.who === me) acted = true;
    }
  }
  assert.deepStrictEqual(count(two), Object.entries(want).sort()); assert.ok(Object.keys(want).length === 6, JSON.stringify(want));
  assert.ok(!Object.values(t.db.players).some((r) => r.name === 'Hero' && LISTS.some((k) => (r.tally[k] || []).length)), 'not hero');
  const off = session([401, 402], { record: false });
  assert.ok(Object.values(off.db.players).every((r) => LISTS.every((k) => !(r.tally[k] || []).length)), 'no recorder, no lists');
});

test('tracker: two accounts of one player read as one list by time, the newest 150', () => {
  const L = (t0, n) => Array.from({ length: n }, (_, i) => ({ l: 0.1, y: i % 2, t: t0 + 2 * i }));
  const m = T.mergeTallies([{ hands: 9, fpFold: L(0, 100) }, { hands: 9, fpFold: L(1, 100) }]);
  assert.strictEqual(m.fpFold.length, 150);
  assert.ok(m.fpFold.every((e, i) => !i || e.t >= m.fpFold[i - 1].t) && m.fpFold[149].t === 199);
});

test('tracker: hands stored before the lists existed fill them in once, the same as live', async () => {
  const seeds = Array.from({ length: 14 }, (_, i) => 700 + i), live = session(seeds), bare = session(seeds, { record: false });
  const hands = bare.db.history.slice().sort((a, b) => a.t - b.t);
  assert.ok(hands.length >= 12 && hands.every((h) => h.raw), 'raw hands stored');
  const r = await T.fillPolicy(bare, hands, { policy: rec, heroAuth: 'H', setup: (q) => { q.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical'); } });
  assert.ok(r.added > 60, JSON.stringify(r));
  for (const [id, p] of Object.entries(live.db.players)) for (const k of LISTS) {
    const a = p.tally[k] || [], b = (bare.db.players[id] || { tally: {} }).tally[k] || [];
    assert.strictEqual(b.length, a.length, `${id} ${k}`); a.forEach((e, i) => { assert.strictEqual(b[i].y, e.y); close(b[i].l, e.l, 1e-6, `${id} ${k} ${i}`); });
  }
  // lists filled before the seat code was kept (v1.9.0 to v1.9.3) get it from the same hands, once each, and keep what came from others
  const two = Array.from({ length: 14 }, (_, i) => 900 + i), full = session(two, { players: 2 }), old = session(two, { players: 2 }), J = (x) => x.map((e) => [Math.round(e.l * 500), e.y, e.s || '', Math.round((e.t - 1.7e12) / 1e4)]), mine = Object.keys(full.db.players).find((id) => (full.db.players[id].tally.fpBet || []).some((e) => e.s));
  for (const p of Object.values(old.db.players)) for (const k of LISTS) p.tally[k] = (p.tally[k] || []).map((e) => ({ l: e.l, y: e.y, t: e.t }));
  const extra = { l: 0.5, y: 1, t: 1.7e12 }; old.db.players[mine].tally.fpBet.unshift(extra);
  const q = await T.fillPolicy(old, full.db.history.slice(), { policy: rec, heroAuth: 'H', setup: (z) => { z.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical'); } });
  assert.ok(q.added >= 5); for (const [id, p] of Object.entries(full.db.players)) for (const k of LISTS) assert.deepStrictEqual(J(old.db.players[id].tally[k] || []), J((id === mine && k === 'fpBet' ? [extra] : []).concat(p.tally[k] || [])), `${id} ${k}`);
  assert.strictEqual((await T.fillPolicy(old, full.db.history.slice(), { policy: rec, heroAuth: 'H', setup: (z) => { z.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical'); } })).added, 0, 'nothing more the second time');
});

(async () => {
  for (const [name, fn] of tests) {
    if (process.env.ONLY && !name.includes(process.env.ONLY)) continue; // ONLY='part of a name'
    try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); if (process.env.STACK) console.log(e.stack); }
  }
  if (failures) { console.log(`\n${failures} test(s) failed`); process.exit(1); }
  console.log('\nAll tests passed');
})();
