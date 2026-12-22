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
  assert.ok(!E.policyRuns(at(3, 2)[0]), 'two opponents on the flop: not yet');
  assert.ok(!E.policyRuns(at(0, 1)[0]), 'preflop: not yet');
  assert.ok(!E.policyRuns(Object.assign({}, at(5, 1)[0], off)), 'switched off');
  // The old advice stands where the policy has no answer, and says why.
  const x = at(3, 2)[0], a = E.analyzeSync(Object.assign({}, x, small, off)), b = E.analyzeSync(Object.assign({}, x, small));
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

test('policy: legal advice with EVs inside what can be won or lost on random hands, and no new weak bet', () => {
  const cnt = {}; let used = 0, guarded = 0;
  for (const x of ALL) {
    const n = x.board.length, k = x.opponents.length, key = n + ':' + k; if (n < 3) continue;
    cnt[key] = (cnt[key] || 0) + 1; if (cnt[key] > (n === 3 ? 4 : 14)) continue;
    const inp = Object.assign({}, x, small, { policy: true, turnSolver: k === 1 }), r = E.analyzeSync(inp), bad = adviceProblems(inp, r);
    assert.deepStrictEqual(bad, [], `${key} pot ${x.pot} call ${x.toCall} stack ${x.stack}: ${bad.join('; ')}`);
    assert.ok(r.policy, 'the result says whether the policy was used');
    if (!r.policy.used) { assert.ok(['players'].includes(r.policy.why) || k > 2, key + ' ' + r.policy.why); continue; }
    used++; const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > x.toCall + 1e-9), m = r.policy.main, eq = Math.min(r.equity.share, m.eq);
    if (r.policy.guard) guarded++;
    if (eq < 0.5 && up(r.best)) assert.ok(up(m) && r.best.amount <= m.amount + 1e-6, `${key}: a new weak bet, equity ${eq}`);
    for (const a of r.policy.acts) if (a[0] !== 'fold') assert.ok(isFinite(a[2]) && a[2] >= -x.stack - 1e-6, JSON.stringify(a));
    const chk = r.policy.acts.find((a) => a[0] === 'check'); if (chk) assert.ok(chk[2] >= -1e-6, 'a check can be followed by a fold');
  }
  assert.ok(used >= 40 && guarded >= 1, `${used} used, ${guarded} guarded`);
});

// ---- The tracker's lists ----
const rec = (t) => E.makePolicyRecorder(() => 'typical', () => t.poolTally());
// A session of random hands, each on its own clock (a minute apart), as the panel keeps them.
function session(seeds, opt) {
  const o = opt || {}, t = new T({ players: {} }); let now = 1.76e12;
  t.linkReads = false; t.markSeed = false; t.clock = () => now; if (o.record !== false) t.policy = rec(t);
  t.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical');
  seeds.forEach((s, i) => { const h = randomHand(rng32(s), Object.assign({ players: 4, bb: 2 }, loose, { reveal: true })); now = 1.76e12 + i * 6e4; for (const m of h.msgs) { now += 50; t.handle(m.ev, m.data, m.snap); } if (o.after) o.after(t, i); });
  return t;
}
const LISTS = Object.values(T.FP_LISTS);

test('hand log: both models\' EVs of every option are kept, through both panels\' slim', () => {
  const fs = require('fs'), path = require('path'), vm = require('vm');
  const extSlim = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../extension/slim.js'), 'utf8') + '\nslim', {});
  const us = fs.readFileSync(path.join(__dirname, '../src/userscript-core.js'), 'utf8'), i0 = us.indexOf('function slim(r) {');
  const usSlim = vm.runInNewContext(us.slice(i0, us.indexOf('\n}\n', i0) + 2) + '\nslim', { isFinite });
  const log = (x, res) => { const t = new T({ players: {} }); t.hand = { board: x.board, finished: false }; t.noteAdvice('Bet', 1, res, (sc) => sc.kind); return JSON.parse(JSON.stringify(t.hand.advice[0])); };
  for (const x of [at(5, 1)[1], at(4, 2)[0], at(3, 2)[0]]) {
    const r = E.analyzeSync(Object.assign({}, x, small, { policy: true })), a = log(x, r);
    if (x.board.length === 3) assert.deepStrictEqual(a.policy, { off: 'players' });
    else {
      assert.strictEqual(a.policy.w, x.opponents.length > 1 ? 0.85 : 0.7); assert.strictEqual(a.solve, 'policy');
      assert.ok(a.policy.acts.length >= 2 && a.policy.acts.every((q) => q.length === 5 && typeof q[2] === 'number' && typeof q[3] === 'number'), JSON.stringify(a.policy));
      assert.ok(a.policy.was.length === 4 && a.policy.acts.some((q) => q[0] === a.policy.was[0] && q[1] === a.policy.was[1] && q[3] === a.policy.was[3]), JSON.stringify(a.policy));
    }
    assert.deepStrictEqual(log(x, extSlim(r)), a, 'extension'); assert.deepStrictEqual(log(x, usSlim(r)), a, 'userscript');
  }
});

test('tracker: each decision of a friend goes on his lists with the prediction before it, once the hand is over', () => {
  const seen = []; let during = 0;
  const t = session([1, 2, 3, 4, 5, 6, 7, 8].map((x) => 400 + x), { after: (q) => seen.push(Object.values(q.db.players).reduce((a, r) => a + LISTS.reduce((b, k) => b + (r.tally[k] || []).length, 0), 0)) });
  assert.ok(seen.every((v, i) => !i || v >= seen[i - 1]) && seen[seen.length - 1] > 40, seen.join(' '));
  for (const r of Object.values(t.db.players)) for (const k of LISTS) for (const e of r.tally[k] || []) {
    assert.ok(isFinite(e.l) && (e.y === 0 || e.y === 1) && e.t >= 1.76e12); during++;
    // The situation goes along where a habit looks at it (FP_HABITS), and it is one the habit can read.
    const step = Object.keys(T.FP_LISTS).find((q) => T.FP_LISTS[q] === k), H = E.FP_HABITS.steps[step === 'pfold' ? 'pcont' : step];
    assert.deepStrictEqual(Object.keys(e).sort(), e.x ? ['l', 't', 'x', 'y'] : ['l', 't', 'y'], k);
    assert.strictEqual(!!e.x, !['fpRaise', 'fpBigR', 'fpHugeO', 'fpBigQ', 'fpHugeQ'].includes(k), k);
    if (H) { const c = F.habCols(step === 'pfold' ? 'pcont' : step, e.x); assert.ok(c.length === H.sd.length && c[0] === 1 && c.every(isFinite), k + ' ' + c); }
  }
  assert.strictEqual(during, seen[seen.length - 1]);
  assert.ok(!Object.values(t.db.players).some((r) => r.name === 'Hero' && LISTS.some((k) => (r.tally[k] || []).length)), 'not hero');
  const off = session([401, 402], { record: false });
  assert.ok(Object.values(off.db.players).every((r) => LISTS.every((k) => !(r.tally[k] || []).length)), 'no recorder, no lists');
});

test('tracker: two accounts of one player read as one list by time, the newest 240', () => {
  const L = (t0, n) => Array.from({ length: n }, (_, i) => ({ l: 0.1, y: i % 2, t: t0 + 2 * i }));
  const m = T.mergeTallies([{ hands: 9, fpFold: L(0, 150) }, { hands: 9, fpFold: L(1, 150) }]);
  assert.strictEqual(m.fpFold.length, 240);
  assert.ok(m.fpFold.every((e, i) => !i || e.t >= m.fpFold[i - 1].t) && m.fpFold[239].t === 299);
});

test('tracker: hands stored before the lists existed fill them in once, the same as live', async () => {
  const seeds = Array.from({ length: 14 }, (_, i) => 700 + i), live = session(seeds), bare = session(seeds, { record: false });
  const hands = bare.db.history.slice().sort((a, b) => a.t - b.t);
  assert.ok(hands.length >= 12 && hands.every((h) => h.raw), 'raw hands stored');
  const r = await T.fillPolicy(bare, hands, { policy: rec, heroAuth: 'H', setup: (q) => { q.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical'); } });
  assert.ok(r.added > 60, JSON.stringify(r));
  for (const [id, p] of Object.entries(live.db.players)) for (const k of LISTS) {
    const a = p.tally[k] || [], b = (bare.db.players[id] || { tally: {} }).tally[k] || [];
    assert.strictEqual(b.length, a.length, `${id} ${k}`); a.forEach((e, i) => { assert.strictEqual(b[i].y, e.y); assert.deepStrictEqual(b[i].x, e.x); close(b[i].l, e.l, 1e-6, `${id} ${k} ${i}`); });
  }
  // Lists from v1.9.0 (no situations, no sizes): the replayed entries take their place, and what the panel has counted
  // with situations since stays.
  const old = session(seeds), cut = hands[9].t;
  for (const p of Object.values(old.db.players)) for (const k of LISTS) p.tally[k] = ['fpFold', 'fpRaise', 'fpBet', 'fpPfold', 'fpPraise'].includes(k) ? p.tally[k].map((e) => (e.t < cut ? { l: 9, y: e.y, t: e.t } : e)) : p.tally[k].filter((e) => e.t >= cut);
  await T.fillPolicy(old, hands, { policy: rec, heroAuth: 'H', setup: (q) => { q.scorer = (sh, tl) => E.scoreShow(sh, tl, 'typical'); } });
  for (const [id, p] of Object.entries(live.db.players)) for (const k of LISTS) if (k !== 'fpRaise') {
    const a = p.tally[k] || [], b = old.db.players[id].tally[k] || []; assert.strictEqual(b.length, a.length, `${id} ${k}, over v1.9.0's`);
    a.forEach((e, i) => { assert.deepStrictEqual([b[i].y, b[i].x], [e.y, e.x]); close(b[i].l, e.l, 1e-6); close(b[i].t, e.t, 1000); });
  }
});

// ---- A player's own habits (FP_HABITS, input.policy: { habits: true }) ----
const bets = (n, x, y, o) => Array.from({ length: n }, (_, i) => ({ l: 0, y: typeof y === 'function' ? y(i) : y, t: 1.7e12 + i * 6e4, x: typeof x === 'function' ? x(i) : x }));
const shift = (list, step, x, now) => { const b = F.habFit(list, now == null ? 1.7e12 + 1e9 : now, step, F.habitsOf(true)), c = F.habCols(step, x); return b ? c.reduce((s, v, k) => s + v * b[k], now == null ? 0 : b[b.length - 1]) : 0; };

test('habits: off by default, and a player with no decisions of his own is the policy\'s player', () => {
  assert.strictEqual(E.FRIEND_POLICY.habits, false); assert.strictEqual(F.habitsOf(false), null); assert.strictEqual(F.habitsOf(true), E.FP_HABITS);
  for (const x of [at(5, 1)[2], at(4, 1)[2], at(4, 2)[1], at(3, 1)[1]]) {
    const o = x.opponents.map((q) => { const t = Object.assign({}, q.tally); for (const k of LISTS) t[k] = []; return Object.assign({}, q, { tally: t }); }), y = Object.assign({}, x, { opponents: o });
    const a = run(y, { habits: false }), b = run(y, { habits: true });
    a.acts.forEach((q, i) => assert.strictEqual(b.acts[i].ev, q.ev)); assert.strictEqual(a.eq, b.eq);
  }
});

test('habits: what he does after hero\'s check says little about when he is first to act', () => {
  // [street, who bet last street, 1 after hero's check / 2 first against hero, several in, the pot]: never bets after
  // hero's check, always when he is first.
  const L = bets(80, (i) => [4, 0, 1 + (i % 2), 0, 1], (i) => i % 2), after = shift(L, 'bet', [4, 0, 1, 0, 1]), first = shift(L, 'bet', [4, 0, 2, 0, 1]);
  assert.ok(after < -1 && first > 1, `${after} ${first}`);
  // One level for both would have been about none; a few decisions move him little, and no decisions not at all.
  const few = shift(L.slice(0, 4), 'bet', [4, 0, 1, 0, 1]); assert.ok(few < -0.05 && few > -0.9, String(few)); assert.strictEqual(shift([], 'bet', [4, 0, 1, 0, 1]), 0);
  // Folding before the flop: the shift is on continuing, so a player who always folds to raises gets a negative one.
  assert.ok(shift(bets(60, [1, 0.5, 0, 0, 0.3], 1), 'pcont', [1, 0.5, 0, 0, 0.3]) < -1 && shift(bets(60, [1, 0.5, 0, 0, 0.3], 0), 'pcont', [1, 0.5, 0, 0, 0.3]) > 0.7);
});

test('habits: old decisions fade, and tonight\'s count most', () => {
  const x = [3, 0, 0, 0, 0.5], old = bets(200, x, 0), now = bets(40, x, 1).map((e, i) => Object.assign({}, e, { t: 1.7e12 + 3 * 864e5 + i * 6e4 })), at1 = 1.7e12 + 3 * 864e5 + 41 * 6e4;
  const a = shift(old, 'bet', x, 1.7e12 + 201 * 6e4), b = shift(old.concat(now), 'bet', x, at1), c = shift(old.concat(now).slice(-60), 'bet', x, at1);
  assert.ok(a < -1.5 && b > a + 0.5 && c > b, `${a} ${b} ${c}`);
  // The session's own level doesn't carry over a break.
  const H = F.habitsOf(true), tonight = F.habFit(now, at1, 'bet', H), later = F.habFit(now, at1 + 864e5, 'bet', H);
  assert.ok(tonight[tonight.length - 1] > 0.05 && Math.abs(later[later.length - 1]) < 1e-9);
});

test('habits: a friend who seldom bets after hero\'s check makes hero\'s check worth less with a strong hand', () => {
  let n = 0;
  for (const x0 of at(4, 1, (q) => q.toCall === 0 && !q.inPosition).concat(at(5, 1, (q) => q.toCall === 0 && !q.inPosition))) {
    // Hero with a set of the board's highest card.
    const top = Math.max(...x0.board.map((c) => c >> 2)), own = [0, 1, 2, 3].map((k) => top * 4 + k).filter((c) => !x0.board.includes(c)).slice(0, 2);
    if (own.length < 2) continue;
    const x = Object.assign({}, x0, { hero: own }), with_ = (y) => Object.assign({}, x, { handT: 1.7e12 + 200 * 6e4, opponents: x.opponents.map((o) => Object.assign({}, o, { tally: Object.assign({}, o.tally, { fpBet: bets(200, [x.board.length, 0, 1, 0, 1], y) }) })) });
    const opts = [{ kind: 'check', amount: 0 }], lo = run(with_(0), { habits: true }, opts), hi = run(with_(1), { habits: true }, opts), un = run(with_(0), { habits: false }, opts);
    if (lo.why || lo.eq < 0.7) continue;
    n++; assert.ok(lo.acts[0].ev < hi.acts[0].ev, `${lo.acts[0].ev} ${hi.acts[0].ev}`); assert.ok(isFinite(un.acts[0].ev));
    if (n >= 12) break;
  }
  assert.ok(n >= 5, 'spots ' + n);
});

(async () => {
  for (const [name, fn] of tests) {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failures++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); if (process.env.STACK) console.log(e.stack); }
  }
  if (failures) { console.log(`\n${failures} test(s) failed`); process.exit(1); }
  console.log('\nAll tests passed');
})();
