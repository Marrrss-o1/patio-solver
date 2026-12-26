// Checks the simulator itself: hand logs identical to the real tracker's, chips conserved, side pots,
// AIVAT corrections with zero mean, results that do not depend on the number of workers, and tuning knobs that
// still match the engine.
//   node test/sim/selftest.js
'use strict';
const assert = require('assert');
const path = require('path');
const T = require('../../src/tracker.js');
const { playHand, payouts, shuffled } = require('./game.js');
const bots = require('./bots.js');
const { buildConfig, playBlock, summarize } = require('./run.js');

let checks = 0;
const ok = (c, msg) => { assert.ok(c, msg); checks++; };

// 1. The simulator's own hand-log entries match what the real tracker records from its events.
for (const n of [2, 3, 4, 6]) {
  const tr = new T({ players: {} });
  const seats = [bots.baseline()].concat(Array.from({ length: n - 1 }, (_, i) => bots.makeBot(['home', 'maniac', 'station', 'typical', 'home'][i])));
  for (let d = 0; d < 120; d++) {
    const deck = shuffled(d + 1);
    const hands = []; for (let i = 0; i < n; i++) hands.push([deck[2 * i], deck[2 * i + 1]]);
    const res = playHand({ n, btn: d % n, hands, boardAll: deck.slice(2 * n, 2 * n + 5), stacks: new Array(n).fill(200 + (d % 7) * 40), sb: 1, bb: 2, seats, hero: 0,
      names: ['Hero', 'A', 'B', 'C', 'D', 'E'], seed: d, log: true, emit: (ev, data, snapFn) => tr.handle(ev, data, snapFn()) });
    tr.handle('game:stage_began', { stageType: 'set_blinds' }, { tableType: 'private', heroAuthId: 'P0', bigBlind: 2, players: [] });
    const te = tr.db.history[tr.db.history.length - 1], ge = res.entry;
    const strip = (l) => l.map((e) => { const o = Object.assign({}, e); delete o.ms; delete o.hero; return JSON.stringify(o); });
    const pl = (e) => JSON.stringify(e.players.map((p) => [p.name, p.position, p.folded, p.put, p.actions, p.shown]));
    ok(JSON.stringify(strip(te.log)) === JSON.stringify(strip(ge.log)), `log differs from the tracker's (n=${n}, deal ${d})`);
    ok(pl(te) === pl(ge) && JSON.stringify(te.board) === JSON.stringify(ge.board), `players differ from the tracker's (n=${n}, deal ${d})`);
    ok(Math.abs(res.nets.reduce((a, b) => a + b, 0)) < 1e-9, 'chips not conserved');
  }
}

// 1b. A seat watching with its own tracker (solver opponents) records the same hand as hero's overlay would
//     from that seat: same log, players and board as a tracker fed the hand with that seat as hero.
for (const n of [2, 4]) {
  const w = new T({ players: {} }), ref = new T({ players: {} });
  const seats = [bots.baseline()].concat(Array.from({ length: n - 1 }, (_, i) => bots.makeBot(['home', 'maniac', 'station'][i])));
  const end = (tr, me) => tr.handle('game:stage_began', { stageType: 'set_blinds' }, { tableType: 'private', heroAuthId: 'P' + me, bigBlind: 2, players: [] });
  for (let d = 0; d < 60; d++) {
    const deck = shuffled(d + 777);
    const hands = []; for (let i = 0; i < n; i++) hands.push([deck[2 * i], deck[2 * i + 1]]);
    const base = { n, btn: d % n, hands, boardAll: deck.slice(2 * n, 2 * n + 5), stacks: new Array(n).fill(300), sb: 1, bb: 2, seats, names: ['Hero', 'A', 'B', 'C'], seed: d };
    playHand(Object.assign({ hero: 0, watchers: [{ seat: 1, onEvent: (ev, data, snapFn) => w.handle(ev, data, snapFn()) }] }, base));
    playHand(Object.assign({ hero: 1, emit: (ev, data, snapFn) => ref.handle(ev, data, snapFn()) }, base));
    end(w, 1); end(ref, 1);
    const a = w.db.history[w.db.history.length - 1], b = ref.db.history[ref.db.history.length - 1];
    const strip = (e) => JSON.stringify([e.hero, e.board, e.log.map((x) => { const o = Object.assign({}, x); delete o.ms; return o; }), e.players.map((p) => [p.name, p.position, p.folded, p.put, p.actions, p.shown])]);
    ok(a && b && strip(a) === strip(b), `watching seat's tracker differs (n=${n}, deal ${d})`);
  }
}

// 1c. Blinds are announced before the chips move, as at the table: a poster is all-in only when the blind takes the
//     whole stack. (Announced after, the tracker saw any poster with two blinds or less as all-in, and the solver had a
//     player who never acts; found on logged hands played back with their real, tiny stacks.)
for (const [stack, allin] of [[1, true], [2, true], [3, false], [4, false], [5, false]]) {
  for (const n of [2, 3]) {
    const tr = new T({ players: {} });
    const bbSeat = n === 2 ? 1 : 2, stacks = new Array(n).fill(200); stacks[bbSeat] = stack;
    const deck = shuffled(31 + n), hands = []; for (let i = 0; i < n; i++) hands.push([deck[2 * i], deck[2 * i + 1]]);
    let got = null;
    playHand({ n, btn: 0, hands, boardAll: deck.slice(2 * n, 2 * n + 5), stacks, sb: 1, bb: 2, hero: 0, seed: 1, names: ['Hero', 'A', 'B'],
      seats: Array.from({ length: n }, () => bots.baseline()),
      emit: (ev, data, snapFn) => {
        tr.handle(ev, data, snapFn());
        if (ev === 'game:big_blind_paid') { const p = tr.hand.players[data.playerId]; got = { allin: !!p.blindAllin, bb: tr.hand.bigBlind, total: p.total }; }
      } });
    ok(got && got.allin === allin && got.bb === 2 && got.total === Math.min(stack, 2),
      `a big blind posted from ${stack} chips reads wrong (n=${n}): ${JSON.stringify(got)}`);
  }
}

// 2. Side pots: a short all-in can only win the main pot.
{
  const out = new Float64Array(3);
  payouts([50, 100, 100], [false, false, false], [9, 5, 1], out);
  ok(out[0] === 150 && out[1] === 100 && out[2] === 0, 'side pot split wrong: ' + Array.from(out));
  payouts([50, 100, 100], [false, false, true], [1, 5, 9], out);
  ok(out[0] === 0 && out[1] === 250, 'folded player won a pot');
}

// 3. AIVAT corrections average to zero (bots with known strategies in every seat, so it is fast).
{
  const cfg = buildConfig({ hands: '3000', players: '3', bots: 'friends', agent: 'baseline', workers: '1', quiet: true, warm: '0' });
  const res = [];
  for (let b = 0; b < 30; b++) res.push(playBlock(cfg, b));
  const deals = res.flatMap((r) => r.deals);
  for (const k of ['chance', 'action']) {
    const xs = deals.map((d) => d.A[k]);
    const m = xs.reduce((a, b) => a + b, 0) / xs.length;
    const se = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1) / xs.length);
    ok(Math.abs(m) < 3.5 * se + 1e-9, `${k} correction mean ${m.toFixed(3)} bb is not zero (se ${se.toFixed(3)})`);
  }
  const s = summarize(cfg, res, 0).sum.variants.A;
  ok(s.aivatSE100 < s.se100, 'AIVAT did not reduce the noise');
  console.log(`AIVAT check: raw ${s.bb100} ± ${s.se100}, corrected ${s.aivatBB100} ± ${s.aivatSE100} bb/100 (3,000 deals, 3-handed, baseline vs friends)`);
}

// 4. Same seed, same results, however the blocks are spread over workers (blocks are independent).
{
  const cfg = buildConfig({ hands: '40', players: '4', bots: 'mixed', agent: 'baseline', block: '10', quiet: true });
  const a = JSON.stringify([0, 1, 2, 3].map((b) => playBlock(cfg, b).deals));
  const b = JSON.stringify([3, 1, 0, 2].map((x) => playBlock(cfg, x)).sort((x, y) => x.block - y.block).map((x) => x.deals));
  ok(a === b, 'results depend on block order');
}
// 5. Tuning knobs (knobs.js): every edit still matches the engine, and each knob at its default value leaves the
//    engine's numbers as they are (same text, or a multiply by 1).
{
  const fs = require('fs');
  const { KNOBS, applyKnobs } = require('./knobs.js');
  const code = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'engine.js'), 'utf8');
  for (const [k, knob] of Object.entries(KNOBS)) {
    const out = applyKnobs(code, { [k]: knob.def });
    ok(out === code || out.replace(/ \* 1,/g, ',') === code, `knob ${k} at its default changes the engine`);
  }
  let threw = false; try { applyKnobs(code, { nope: 1 }); } catch (e) { threw = true; }
  ok(threw, 'unknown knob accepted');
}
// 6. Budgets (--budget): the solver gets the budget's settings (the explicit flags and --a-opts on top), and runs
//    without one keep the old 3,000 / 120 default and the same block key, so saved blocks still resume.
{
  const { solverAgent } = require('./agents.js');
  const { blockKey } = require('./run.js');
  const base = { hands: '10', players: '2', bots: 'typical', quiet: true };
  const def = buildConfig(base), live = buildConfig(Object.assign({ budget: 'live' }, base));
  ok(def.budget === null && def.iters === 3000 && def.riverIters === 120, 'default budget changed');
  ok(blockKey(def) === blockKey(Object.assign({}, def, { budget: undefined })), 'block key changed for runs without a budget');
  ok(blockKey(live) !== blockKey(def), 'budget not in the block key');
  const seen = [];
  const inputOf = (opts) => {
    const agent = solverAgent(opts);
    const orig = agent.E.analyzeSync;
    agent.E.analyzeSync = (input) => { seen.push(input); return orig(Object.assign({}, input, { iterations: 200, turnSolver: false, riverIterations: 20, preflopIterations: 20 })); };
    try {
      const deck = shuffled(7);
      playHand({ n: 2, btn: 0, hands: [[deck[0], deck[1]], [deck[2], deck[3]]], boardAll: deck.slice(4, 9), stacks: [300, 300], sb: 1, bb: 2,
        seats: [agent, bots.makeBot('station')], hero: 0, names: ['Hero', 'A'], seed: 3, emit: (ev, data, snapFn) => agent.tracker.handle(ev, data, snapFn()) });
    } finally { agent.E.analyzeSync = orig; }
    return seen.pop();
  };
  const d = inputOf({}), p = inputOf({ budget: 'phone' }), l = inputOf({ budget: 'live' }), o = inputOf({ budget: 'live', iters: 5000, solver: { turnIterations: 7 } });
  ok(d && d.iterations === 3000 && d.riverIterations === 120 && !d.turnSolver, 'default budget input');
  ok(p && (p.iterations === 24000 || p.iterations === 16000) && p.riverIterations === undefined && !p.turnSolver, 'phone budget input');
  ok(l && l.turnSolver === true && l.turnIterations === 100 && (l.iterations === 24000 || l.iterations === 16000), 'live budget input');
  ok(o && o.iterations === 5000 && o.turnIterations === 7 && o.turnSolver === true, 'flags and opts on top of a budget');
  let threw = false; try { solverAgent({ budget: 'nope' }); } catch (e) { threw = true; }
  ok(threw, 'unknown budget accepted');
}
// 7. The same-reads A/B (--fork): a version against itself is the same to the chip with no hand replayed; against a
//    different version, hands B plays as A did keep A's result exactly, and every copy of B's agent decides as B did
//    (--fork-check); the classic run's A is the same A; and it refuses what it can't pair. Its options --fork-rollouts,
//    --fork-hands and --fork-skip change which futures are played and what is asked, never which hands fork.
{
  const { blockKey } = require('./run.js');
  const base = { hands: '6', players: '3', bots: 'typical', block: '6', warm: '30', iters: '300', 'river-iters': '30', seed: '5', diag: true, quiet: true };
  const same = playBlock(buildConfig(Object.assign({ 'fork-check': true, 'b-opts': '{}' }, base)), 0);
  ok(same.fork.hands === 18 && same.fork.forked === 0, 'a version against itself replayed a hand');
  ok(same.fork.checked > 0 && same.fork.bad === 0, 'a copy of the agent decided differently: ' + JSON.stringify(same.fork.badAt));
  ok(same.deals.every((x) => JSON.stringify(x.A) === JSON.stringify(x.B)), 'a version against itself differs');
  const bOpts = '{"preflopSolver":false}';
  const fk = playBlock(buildConfig(Object.assign({ 'fork-check': true, 'b-opts': bOpts }, base)), 0);
  ok(fk.fork.forked > 0 && fk.fork.forked < fk.fork.hands, 'expected some hands to fork, not ' + fk.fork.forked + ' of ' + fk.fork.hands);
  ok(fk.fork.bad === 0, 'a copy of the agent decided differently: ' + JSON.stringify(fk.fork.badAt));
  let kept = 0, moved = 0;
  for (const x of fk.deals) x.A.rots.forEach((a, i) => {
    const b = x.B.rots[i], sameRows = JSON.stringify(a[4].map((r) => r.slice(2, 4))) === JSON.stringify(b[4].map((r) => r.slice(2, 4)));
    if (sameRows) { kept++; ok(a[2] === b[2] && a[3] === b[3], 'a hand B played as A did has another result'); } else moved++;
  });
  ok(kept > 0 && moved > 0, 'no hands kept or none replayed');
  const classic = playBlock(buildConfig(Object.assign({ 'b-opts': bOpts }, base)), 0);
  ok(JSON.stringify(classic.deals.map((x) => x.A)) === JSON.stringify(fk.deals.map((x) => x.A)), "--fork changed A's play");
  ok(blockKey(buildConfig(Object.assign({ fork: true, 'b-opts': bOpts }, base))) !== blockKey(buildConfig(Object.assign({ 'b-opts': bOpts }, base))), '--fork not in the block key');
  let threw = false; try { playBlock(buildConfig(Object.assign({ fork: true, 'b-agent': 'baseline' }, base)), 0); } catch (e) { threw = true; }
  ok(threw, '--fork accepted a hero that is not the solver');
  // --fork-rollouts: the hands as dealt are the plain run's (d0 is its B - A), the same hands fork, and a hand that did
  // not fork keeps A's result.
  const ro = playBlock(buildConfig(Object.assign({ 'fork-rollouts': '3', 'b-opts': bOpts }, base)), 0);
  ok(ro.fork.forked === fk.fork.forked && ro.fork.rolled > 0, 'rollouts changed which hands fork');
  ro.deals.forEach((x, i) => {
    const y = fk.deals[i];
    ok(Math.abs(x.d0 - (y.B.adj - y.A.adj)) < 0.0021, 'rollouts changed the hands as dealt');
    x.A.rots.forEach((a, j) => { if (JSON.stringify(y.A.rots[j][4].map((r) => r.slice(2, 4))) === JSON.stringify(y.B.rots[j][4].map((r) => r.slice(2, 4)))) ok(a[2] === x.B.rots[j][2] && a[2] === y.A.rots[j][2], 'rollouts touched a hand that did not fork'); });
  });
  // --fork-hands: the same hands fork, the hands as dealt and the hands that did not fork stay as they were, and the
  // other futures do deal other cards.
  const oh = playBlock(buildConfig(Object.assign({ 'fork-rollouts': '3', 'fork-hands': true, 'b-opts': bOpts }, base)), 0);
  ok(oh.fork.forked === ro.fork.forked && oh.fork.rolled === ro.fork.rolled, 'other hands changed which hands fork');
  ok(oh.deals.every((x, i) => x.d0 === ro.deals[i].d0), 'other hands changed the hands as dealt');
  ok(oh.deals.some((x, i) => JSON.stringify(x.B.rots) !== JSON.stringify(ro.deals[i].B.rots)), 'the other futures dealt the same cards');
  oh.deals.forEach((x, i) => x.A.rots.forEach((a, j) => { if (JSON.stringify(a[4].map((r) => r.slice(2, 4))) === JSON.stringify(x.B.rots[j][4].map((r) => r.slice(2, 4)))) ok(a[2] === x.B.rots[j][2] && a[2] === ro.deals[i].A.rots[j][2], 'other hands touched a hand that did not fork'); }));
  ok(blockKey(buildConfig(Object.assign({ 'fork-rollouts': '3', 'fork-hands': true, 'b-opts': bOpts }, base))) !== blockKey(buildConfig(Object.assign({ 'fork-rollouts': '3', 'b-opts': bOpts }, base))), '--fork-hands not in the block key');
  // --fork-skip: a switch that can only act where a mode's part did gives the same block, asked there alone.
  const was = process.env.BOTPROFILES; process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r.json');
  const mk = Object.assign({}, base, { hands: '5', block: '5', players: '2', bots: 'home:f1', mark: 'f1', warm: '80', seed: '6', 'fork-rollouts': '2', 'fork-hands': true, 'b-opts': '{"policy":{"modes":{"mark":true}}}' });
  const all = playBlock(buildConfig(mk), 0), few = playBlock(buildConfig(Object.assign({ 'fork-skip': 'mark' }, mk)), 0);
  if (was == null) delete process.env.BOTPROFILES; else process.env.BOTPROFILES = was;
  ok(few.fork.skipped > 0 && !all.fork.skipped && all.fork.forked > 0, 'nothing skipped, or nothing forked');
  ok(JSON.stringify(all.deals) === JSON.stringify(few.deals), '--fork-skip changed the block');
  // --fork-share and --fork-skip post: a change before the flop only, both arms on one tracker and B not asked after the flop.
  process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r.json');
  const pk = Object.assign({}, base, { hands: '4', block: '4', players: '3', bots: 'friends', warm: '40', seed: '8', 'fork-rollouts': '2', 'fork-hands': true, 'a-opts': '{"policy":{"preflop":false}}', 'b-opts': '{"policy":{"preflop":true,"w0":1,"lone":true,"many":true,"limp":null}}' });
  const two = playBlock(buildConfig(pk), 0), one = playBlock(buildConfig(Object.assign({ 'fork-skip': 'post', 'fork-share': true }, pk)), 0); let refused = false;
  if (was == null) delete process.env.BOTPROFILES; else process.env.BOTPROFILES = was;
  ok(one.fork.skipped > 0 && two.fork.forked > 0 && JSON.stringify(two.deals) === JSON.stringify(one.deals), '--fork-share or --fork-skip post changed the block');
  try { playBlock(buildConfig(Object.assign({}, pk, { 'fork-share': true, 'b-opts': '{"raiseMix":false}' })), 0); } catch (e) { refused = /do not read the table alike/.test(e.message); }
  ok(refused, '--fork-share took two arms with different reads');
  // Two arms of --fork-share that differ in the friend policy alone: B asks A's analysis for its pick (agents.js). The same block as with
  // two full solves and as with two trackers; here Tada's own betting by seat (FRIEND_POLICY.seat) on a tagged bot.
  process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r.json');
  const tk = Object.assign({}, base, { hands: '8', block: '8', dup: '0', players: '2', bots: 'home:f5', tada: 'f5', warm: '120', seed: '12', 'fork-rollouts': '2', 'fork-hands': true, 'a-opts': '{"policy":{"step":null,"seat":null}}', 'b-opts': '{"policy":{"step":null,"seat":{"tada":true}}}' });
  const own = playBlock(buildConfig(tk), 0), twin = playBlock(buildConfig(Object.assign({ 'fork-share': true }, tk)), 0);
  // --fork-skip pre: B not asked before the flop, at a table of three.
  const t3 = Object.assign({}, tk, { hands: '6', block: '6', players: '3', bots: 'home:f5,friends', seed: '22', 'fork-share': true }), al = playBlock(buildConfig(t3), 0), al2 = playBlock(buildConfig(Object.assign({ 'fork-skip': 'pre' }, t3)), 0);
  process.env.PATIO_SIM_TWIN = '0'; const twice = playBlock(buildConfig(Object.assign({ 'fork-share': true }, tk)), 0); delete process.env.PATIO_SIM_TWIN;
  if (was == null) delete process.env.BOTPROFILES; else process.env.BOTPROFILES = was;
  ok(own.fork.forked > 0 && twin.fork.twins > 0 && !twice.fork.twins && !own.fork.twins, 'no hand forked, or B did not ask A: ' + JSON.stringify([own.fork, twin.fork, twice.fork]));
  ok(JSON.stringify(own.deals) === JSON.stringify(twin.deals) && JSON.stringify(own.deals) === JSON.stringify(twice.deals), "B's pick from A's analysis changed the block");
  ok(al.fork.forked > 0 && al2.fork.skipped > 0 && al2.fork.twins < al.fork.twins && al2.fork.twins > 0 && JSON.stringify(al.deals) === JSON.stringify(al2.deals), '--fork-skip pre changed the block: ' + JSON.stringify([al.fork, al2.fork]));
  console.log(`fork check: ${fk.fork.forked} of ${fk.fork.hands} hands replayed for B, ${same.fork.checked + fk.fork.checked} copies proved, ${ro.fork.rolled} hands rolled out (${oh.fork.rolled} with other hands), ${all.fork.forked} of ${all.fork.hands} forked on Mark's part, ${few.fork.skipped} decisions skipped`);
}
// --fork-spot: only hands whose first decision is of one kind are played. A block's first hand starts from the same reads as in
// the plain same-reads run, so there it gives the same hand to the chip when it forks and the same decision when it doesn't.
{
  const { blockKey } = require('./run.js');
  const was = process.env.BOTPROFILES; process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r.json');
  const base = { hands: '400', players: '4', bots: 'friends', block: '1', dup: '0', warm: '20', iters: '300', 'river-iters': '30', seed: '5', diag: true, quiet: true, 'fork-rollouts': '2', 'fork-hands': true, 'a-opts': '{"policy":false}', 'b-opts': '{"policy":false,"pfBetFracs":[2.6]}' };
  const plain = buildConfig(base), spot = buildConfig(Object.assign({ 'fork-spot': 'option', 'fork-share': true, 'fork-skip': 'post' }, base)), n = { blocks: 0, spots: 0, forked: 0 };
  // Every fourth deal has hero in the big blind.
  for (let b = 2; b < 110; b += 4) {
    const s = playBlock(spot, b), y = s.deals[0], x = playBlock(plain, b), z = x.deals[0], seen = z.A.rots[0][4][0], opt = !!seen && seen[0] === 0 && !(seen[1] > 0) && seen[8] >= 2; n.blocks++;
    ok(s.fork.hands === 1 && !!s.fork.spots === opt, '--fork-spot played a hand of another kind, or missed one: ' + JSON.stringify([s.fork, seen]));
    if (!s.fork.spots) { ok(y.A.adj === 0 && y.B.adj === 0 && !y.A.rots[0][4].length, 'a hand of another kind has a result'); continue; }
    n.spots++; ok(JSON.stringify(y.A.rots[0][4][0]) === JSON.stringify(seen), "--fork-spot changed A's decision");
    if (s.fork.forked) { n.forked++; ok(z.A.adj === y.A.adj && z.B.adj === y.B.adj && z.d0 === y.d0 && JSON.stringify(z.B.rots) === JSON.stringify(y.B.rots), '--fork-spot gave a changed hand another result'); } else ok(y.A.adj === 0 && y.B.adj === 0 && !(x.fork.forked && JSON.stringify(z.B.rots[0][4][0]) !== JSON.stringify(seen)), '--fork-spot stopped a hand B plays differently');
  }
  ok(n.spots >= 6 && n.forked >= 3, 'too few hands for --fork-spot: ' + JSON.stringify(n));
  // More hands in one block: every one from the reads of the warm-up, the same whatever was played before it.
  const more = (h, o) => playBlock(buildConfig(Object.assign({}, base, { 'fork-spot': 'option', 'fork-share': true, 'fork-skip': 'post', block: String(h), hands: String(h), seed: '6' }, o || {})), 0), few = more(7), many = more(15);
  ok(many.fork.hands === 15 && many.fork.spots > 1 && few.deals.every((r, i) => JSON.stringify(r) === JSON.stringify(many.deals[i])), 'a hand of --fork-spot depends on those before it');
  ok(blockKey(spot) !== blockKey(buildConfig(Object.assign({ 'fork-share': true, 'fork-skip': 'post' }, base))), '--fork-spot not in the block key');
  let threw = 0; for (const o of [{ 'fork-spot': 'other' }, { 'fork-check': true }, { 'fork-spot': 'flop' }]) try { more(1, o); } catch (e) { if (/--fork-spot/.test(e.message)) threw++; }
  ok(threw === 3, '--fork-spot accepted an unknown spot, --fork-check, or flop with --fork-skip post');
  // flop: every hand is A's up to the turn, B is asked on the flop alone, and a hand without a change stops there. The plain run, asking
  // B everywhere, changes the same hands to the chip: for a B without the policy on the flop, and for one whose vote (FRIEND_POLICY.vote)
  // is asked only where A's result carries it.
  const fl = { forked: 0, stopped: 0 };
  for (const [opts, skip, list] of [['{"policy":{"step":null,"streets":[4,5]}}', null, [0, 1, 2, 3, 4, 5, 6, 7]], ['{"policy":{"step":null,"vote":{"3":true}}}', 'vote', [0, 16, 98, 266, 332]]]) for (const b of list) {
    const q = Object.assign({}, base, { hands: '600', players: '2', 'a-opts': '{"policy":{"step":null}}', 'b-opts': opts }), s = playBlock(buildConfig(Object.assign({ 'fork-spot': 'flop', 'fork-share': true }, skip ? { 'fork-skip': skip } : {}, q)), b);
    const x = playBlock(buildConfig(q), b), y = s.deals[0], z = x.deals[0];
    ok(s.fork.forked === x.fork.forked, '--fork-spot flop missed a change on the flop, or made one up');
    if (s.fork.forked) { fl.forked++; ok(z.A.adj === y.A.adj && z.B.adj === y.B.adj && z.d0 === y.d0 && JSON.stringify([z.A.rots, z.B.rots]) === JSON.stringify([y.A.rots, y.B.rots]), '--fork-spot flop gave a changed hand another result'); } else {
      fl.stopped++; ok(y.A.adj === 0 && y.B.adj === 0 && JSON.stringify(z.A.rots[0][4].filter((r) => r[0] <= 3)) === JSON.stringify(y.A.rots[0][4]), "--fork-spot flop changed A's play before the turn");
    }
  }
  ok(fl.forked >= 5 && fl.stopped >= 4, 'too few hands for --fork-spot flop: ' + JSON.stringify(fl));
  // --fork-price: the same hands change, at the same decision, and B - A is the difference of their two prices. --fork-flops: the hand
  // as dealt stays the first of its flops, B - A is the mean over all of them, and a version against itself still makes no difference.
  const pq = Object.assign({}, base, { hands: '600', players: '2', 'a-opts': '{"policy":{"step":null}}', 'b-opts': '{"policy":{"step":{"3":1}}}', 'fork-spot': 'flop', 'fork-share': true, 'fork-skip': 'step' }), pr = { forked: 0, flops: 0, more: 0 };
  const light = { 'fork-price': '{"members":40,"turns":1,"rivers":1,"byPot":null,"reply":{"iterations":200,"turnSolver":false}}' }, noRoll = (o) => { const x = Object.assign({}, pq, light, o || {}); delete x['fork-rollouts']; delete x['fork-hands']; return buildConfig(x); };
  for (const b of [16, 26, 27, 105]) {
    const x = playBlock(buildConfig(pq), b), y = playBlock(noRoll(), b), z = playBlock(noRoll({ 'fork-flops': '[[0,3]]' }), b), rows = (s) => JSON.stringify([s.deals[0].A.rots, s.deals[0].B.rots].map((r) => r.map((h) => h[4]))), last = (l) => l[l.length - 1];
    const d = (r) => r[8] - r[5], by = (s) => s.deals[0].B.adj - s.deals[0].A.adj, all = z.fork.priced || [], own = all.filter((r) => r.length === 10), saw = z.fork.many ? z.fork.many[0][2] : 1;
    ok(JSON.stringify(rows(y)) === JSON.stringify(rows(z)) && x.fork.forked === y.fork.forked && (!y.fork.forked || JSON.stringify(last(x.deals[0].A.rots[0][4].filter((r) => r[0] === 3 && r[10] && r[10].step))) === JSON.stringify(last(y.deals[0].A.rots[0][4]))), '--fork-price or --fork-flops changed which decision forks');
    if (y.fork.forked) { pr.forked++; ok(Math.abs(by(y) - d(y.fork.priced[0])) < 2e-3 && own.length === 1 && JSON.stringify(own[0].slice(0, 9)) === JSON.stringify(y.fork.priced[0].slice(0, 9)), '--fork-price: B - A is not the difference of the prices'); } else ok(by(y) === 0 && !own.length, 'a price without a fork');
    ok(Math.abs(by(z) - all.reduce((s, r) => s + d(r), 0) / saw) < 2e-3 && (saw === 1 || saw === 3) && (z.fork.rows || []).length === all.length - own.length, '--fork-flops: B - A is not the mean over the flops'); pr.flops += z.fork.flops || 0; pr.more += all.length - own.length;
    ok(JSON.stringify(z.deals) === JSON.stringify(playBlock(noRoll({ 'fork-flops': '[[0,3]]' }), b).deals), 'the same run of --fork-flops gave another result');
  }
  const none = playBlock(noRoll({ 'fork-flops': '[[0,4]]', 'b-opts': pq['a-opts'] }), 16); ok(none.fork.flops === 3 && !none.fork.forked && none.deals[0].B.adj === 0, 'a version against itself has a price difference');
  ok(pr.forked === 3 && pr.flops >= 6, 'too few hands for --fork-price: ' + JSON.stringify(pr));
  // limp2: the big blind over the limp at a two-player table, both sides priced before the flop; only a raise over the limp changes, to a bigger one.
  const lq = Object.assign({}, base, { hands: '40', block: '20', players: '2', bots: 'home:f5', 'bot-params': '{"sbPlay":{"hu":[0.82,0.09]},"huLimp":[-2.94,1.7]}', 'a-opts': '{}', 'b-opts': '{"policy":{"big":{"one":{"to":[8],"over":-1000,"table":2,"open":{"to":[]}}}}}', 'fork-spot': 'limp2', 'fork-share': true, 'fork-price': '{"alloc":1,"maxFlops":1,"pre":100,"turns":1,"rivers":1,"reply":{"iterations":100,"turnSolver":false}}' }); delete lq['fork-rollouts']; delete lq['fork-hands'];
  const ls = playBlock(buildConfig(lq), 0), lrows = ls.deals.flatMap((x) => x.A.rots.map((r, i) => [r[4][0], x.B.rots[i][4][0]])).filter((x) => x[0]), lp = ls.fork.priced || [];
  ok(ls.fork.spots >= 6 && lrows.length === ls.fork.spots && lrows.every(([a]) => a[0] === 0 && !(a[1] > 0) && a[8] === 1), 'limp2 played another kind of spot: ' + JSON.stringify([ls.fork.spots, lrows.length]));
  ok(lp.length >= 2 && lp.length === ls.fork.forked && lp.every((r) => r[2] === 0 && r[3] === 'raise' && r[6] === 'raise' && r[7] > r[4] && Math.abs(r[7] - 7) < 0.6) && !(ls.stats || []).some((s) => s.errors), 'limp2: a change that is not a bigger raise: ' + JSON.stringify(lp.map((r) => r.slice(2, 8))));
  // reraise: hero facing the one raise of the only bot left. B, who never re-raises there (pfReraiseEdge), is asked where A does; the plain run changes the same hands.
  const rq = Object.assign({}, base, { hands: '40', block: '40', players: '2', bots: 'home:f1', 'bot-params': '{"sbPlay":{"hu":[0.9,0.7]}}', 'a-opts': '{"policy":false}', 'b-opts': '{"policy":false,"pfReraiseEdge":1000}', fork: true, 'fork-share': true, 'fork-skip': 'post' }); for (const k of ['fork-rollouts', 'fork-hands', 'fork-price']) delete rq[k];
  const r1 = playBlock(buildConfig(rq), 0), r2 = playBlock(buildConfig(Object.assign({ 'fork-spot': 'reraise' }, rq)), 0), rrows = r2.deals.flatMap((x) => x.A.rots.map((r, i) => [r[4][0], x.B.rots[i][4][0]])).filter((x) => x[0]);
  ok(r2.fork.spots >= 10 && rrows.length === r2.fork.spots && rrows.every(([a]) => a[0] === 0 && a[1] > 0 && a[8] === 1) && r2.fork.skipped > 0, 'reraise played another kind of spot: ' + JSON.stringify([r2.fork, rrows.length]));
  const first = (r) => (r[4][0] || []).slice(2, 4).join(), moved = (x) => x.deals.flatMap((y) => y.A.rots.map((r, i) => first(r) !== first(y.B.rots[i]) && [y.d, i, first(r), first(y.B.rots[i])])).filter(Boolean);
  ok(r2.fork.forked >= 3 && JSON.stringify(moved(r1)) === JSON.stringify(moved(r2)) && moved(r2).length === r2.fork.forked && moved(r2).every((x) => /^raise/.test(x[2]) && /^call/.test(x[3])), 'reraise changed other hands than the plain run, or not a raise to a call: ' + JSON.stringify([moved(r1), moved(r2)]));
  // open2: hero first in on the button at a two-player table. B makes every open to 5bb or more against the tagged friend smaller (pfOpenCap), and only those. (No plain
  // run next to it: the size of an open goes by reads that grow through a plain run and stay at the block's start here.)
  // Tada's own two-player bot: against the usual one the older solver doesn't open that big.
  process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r-tada.json');
  const oq = Object.assign({}, rq, { bots: 'home:tada', tada: 'tada', warm: '200', 'bot-params': '{}', 'fork-spot': 'open2', 'a-opts': '{"policy":false,"pfOpenCap":false}', 'b-opts': '{"policy":false,"pfOpenCap":{"tada":{"to":5,"under":2}}}' });
  const o2 = playBlock(buildConfig(oq), 0), orows = o2.deals.flatMap((x) => x.A.rots.map((r) => r[4][0])).filter(Boolean), added = (t) => +t.split(',')[1];
  ok(o2.fork.spots >= 10 && orows.length === o2.fork.spots && orows.every((a) => a[0] === 0 && a[1] > 0 && a[8] === 1) && o2.fork.skipped > 0, 'open2 played another kind of spot: ' + JSON.stringify([o2.fork, orows.length]));
  ok(o2.fork.forked >= 3 && moved(o2).length === o2.fork.forked && moved(o2).every((x) => /^raise/.test(x[2]) && /^raise/.test(x[3]) && added(x[2]) >= 4.45 && added(x[3]) < 4.45) && orows.filter((a) => a[2] === 'raise' && a[3] >= 4.45).length === o2.fork.forked, 'open2: a change that is not a big open made smaller, or a big one left: ' + JSON.stringify([moved(o2), orows.map((a) => a.slice(2, 4))]));
  process.env.BOTPROFILES = path.join(__dirname, 'profiles-v19r.json');
  // jam: hero's answers to all-in re-raises. Every hand is A's up to the flop and stops there; the plain run changes the same hands at the same
  // price. Bots that shove over half of the raises they face (jamBy), and an A that reads every deep one as the tight kind.
  const jamP = '{"jamBy":{"at":50,"wide":[0,0],"tight":[0,0]}}', jq = Object.assign({}, base, { hands: '400', players: '3', 'bot-params': jamP, 'a-opts': '{"deepShove":{"byDepth":false,"prior":1,"low":false}}', 'b-opts': '{"deepShove":false}', 'fork-share': true, 'fork-skip': 'post', 'fork-price': '{"alloc":1,"maxFlops":1,"pre":100,"turns":1,"rivers":1}' });
  delete jq['fork-rollouts']; delete jq['fork-hands'];
  const j1 = buildConfig(jq), j2 = buildConfig(Object.assign({ 'fork-spot': 'jam' }, jq)), ja = { asked: 0, forked: 0, hands: 0 }, bare = (f) => JSON.stringify((f.priced || []).map((x) => x.slice(0, 9)));
  for (let b = 0; b < 60; b++) {
    const x = playBlock(j1, b), y = playBlock(j2, b); ja.hands++; ja.asked += y.fork.asked || 0; ja.forked += y.fork.forked;
    ok(bare(x.fork) === bare(y.fork) && Math.abs((x.deals[0].B.adj - x.deals[0].A.adj) - (y.deals[0].B.adj - y.deals[0].A.adj)) < 0.003, '--fork-spot jam changed other hands than the plain run: ' + bare(x.fork) + ' ' + bare(y.fork));
    ok(y.deals[0].A.rots[0][4].every((r) => r[0] === 0), '--fork-spot jam played on after the flop');
  }
  ok(ja.asked >= 8 && ja.forked >= 2, 'too few all-ins for --fork-spot jam: ' + JSON.stringify(ja));
  {
    // jamBy's shares: facing one raise 100bb deep the wide kind goes all-in at sig(a + b ln 2) in all, the tight one only with the top hands; null is the old bot.
    const { makeBot, pfPct } = require('./bots.js'), P1 = require('./profiles-v19r.json').f1.params, bot = (o) => makeBot('home:f1', { f1: { params: Object.assign({}, P1, o) } }), bb = 20, sg = (x) => 1 / (1 + Math.exp(-x));
    const v = { seat: 0, n: 2, board: [], street: 0, bb, sb: 10, nLive: 2, nOpp: 1, liveSeats: [0, 1], btn: 1, isBtn: false, pos: 'blinds', potAtStreet: 0, behind: 0, callsNow: 0, foldsNow: 0, toAnswer: 0, rk: 1, nAct: 1, heroSeat: 1, heroIn: true, heroChecked: false, actedNow: 1, prevAgg: -1, prevAggActed: false, hist: [], pot: 80, toCall: 40, cur: 60, myBet: 20, stack: 1980, put: 20, lastRaise: 40, raises: 1, pfAgg: 1, lastAgg: 1, limpers: 0, limped: false, maxOppStack: 1940, seq: { pre: [], flop: [], turn: [], river: [] } };
    const hands = []; for (let a = 0; a < 52; a++) for (let c = a + 1; c < 52; c++) hands.push([a, c]);
    const jam = (b, h) => b.policy(Object.assign({}, v, { hand: h })).reduce((t, d) => t + (d.t === 'raise' && d.to >= 2000 ? d.p : 0), 0), rate = (b, f) => { const L = hands.filter(f || (() => true)); return L.reduce((t, h) => t + jam(b, h), 0) / hands.length; };
    const x = Math.log(1960 / bb / 50), wide = bot({ jamBy: { at: 50, wide: [-2, -1], tight: [-99, 0] } }), tight = bot({ jamBy: { at: 50, wide: [-99, 0], tight: [0, 0], top: 0.07 } });
    ok(Math.abs(rate(wide) - sg(-2 - x)) < 0.01, `jamBy: the wide kind shoves ${rate(wide)}, wanted ${sg(-2 - x)}`);
    ok(rate(tight) > 0.01 && rate(tight, (h) => pfPct(h) > 0.15) < 0.02 * rate(tight), 'jamBy: weak hands in the tight kind');
    const old = bot({}), off = bot({ jamBy: null }); ok(hands.every((h) => JSON.stringify(old.policy(Object.assign({}, v, { hand: h }))) === JSON.stringify(off.policy(Object.assign({}, v, { hand: h })))), 'jamBy off changed the bot');
  }
  console.log(`all-in re-raises: ${ja.asked} faced in ${ja.hands} hands, ${ja.forked} answered otherwise, as in the plain run`);
  if (was == null) delete process.env.BOTPROFILES; else process.env.BOTPROFILES = was;
  console.log(`over the limp at a two-player table: ${ls.fork.spots} of ${ls.fork.hands} hands, ${lp.length} raises made bigger`);
  // huLimp: of the hands the bot limps there, the share it folds to hero's raise by its size; off, the bot is the old one.
  {
    const { makeBot } = require('./bots.js'), P5 = require('./profiles-v19r.json').f5.params, bot = (o) => makeBot('home:f5', { f5: { params: Object.assign({}, P5, o) } }), sb = { sbPlay: { hu: [0.82, 0.09] } }, bb = 20;
    const v0 = { seat: 0, n: 2, board: [], street: 0, bb, sb: 10, nLive: 2, nOpp: 1, liveSeats: [0, 1], btn: 0, isBtn: true, pos: 'late', potAtStreet: 0, behind: 0, callsNow: 0, foldsNow: 0, toAnswer: 0, rk: 1, nAct: 0, heroSeat: 1, heroIn: true, heroChecked: false, actedNow: 0, prevAgg: -1, prevAggActed: false, hist: [], pot: 30, toCall: 10, cur: 20, myBet: 10, stack: 1990, put: 10, lastRaise: 20, raises: 0, pfAgg: -1, lastAgg: -1, limpers: 0, limped: false, maxOppStack: 1990, seq: { pre: [], flop: [], turn: [], river: [] } };
    const facing = (X) => Object.assign({}, v0, { pot: 20 + X * bb, toCall: (X - 1) * bb, cur: X * bb, myBet: 20, stack: 1980, put: 20, lastRaise: (X - 1) * bb, raises: 1, pfAgg: 1, lastAgg: 1, limpers: 1, limped: true, maxOppStack: 1980, actedNow: 2, nAct: 2, seq: { pre: ['call'], flop: [], turn: [], river: [] } });
    const chance = (b, v, hand, what) => b.policy(Object.assign({}, v, { hand })).reduce((s, d) => s + (what.includes(d.t) ? d.p : 0), 0), hands = []; for (let a = 0; a < 52; a += 1) for (let c = a + 1; c < 52; c += 3) hands.push([a, c]);
    const folds = (b, X) => { let f = 0, w = 0; for (const h of hands) { const l = chance(b, v0, h, ['call', 'check']); if (l > 0) { w += l; f += l * chance(b, facing(X), h, ['fold']); } } return f / w; };
    const on = bot(Object.assign({ huLimp: [-2.94, 1.7] }, sb)), old = bot(sb), off = bot(Object.assign({ huLimp: null }, sb)), want = (X) => 1 / (1 + Math.exp(2.94 - 1.7 * Math.log(X / 4)));
    for (const X of [4, 8, 10]) ok(Math.abs(folds(on, X) - want(X)) < 0.02, `huLimp: folds ${folds(on, X)} of its limps to ${X}bb, wanted ${want(X)}`);
    ok(hands.every((h) => JSON.stringify(old.policy(Object.assign({}, facing(8), { hand: h }))) === JSON.stringify(off.policy(Object.assign({}, facing(8), { hand: h })))), 'huLimp off changed the bot'); ok(folds(old, 8) > 0.4, 'the bot without huLimp folds ' + folds(old, 8));
  }
  // openRR: of the hands the bot opens there, the share it folds to hero's re-raise by its size and the share it re-raises with, the strongest; off, the bot is the old one.
  {
    const { makeBot, pfPct } = require('./bots.js'), P1 = require('./profiles-v19r.json').f1.params, bot = (o) => makeBot('home:f1', { f1: { params: Object.assign({}, P1, o) } }), bb = 20, X0 = 2.5;
    const v0 = { seat: 0, n: 2, board: [], street: 0, bb, sb: 10, nLive: 2, nOpp: 1, liveSeats: [0, 1], btn: 0, isBtn: true, pos: 'late', potAtStreet: 0, behind: 0, callsNow: 0, foldsNow: 0, toAnswer: 0, rk: 1, nAct: 0, heroSeat: 1, heroIn: true, heroChecked: false, actedNow: 0, prevAgg: -1, prevAggActed: false, hist: [], pot: 30, toCall: 10, cur: 20, myBet: 10, stack: 1990, put: 10, lastRaise: 20, raises: 0, pfAgg: -1, lastAgg: -1, limpers: 0, limped: false, maxOppStack: 1980, seq: { pre: [], flop: [], turn: [], river: [] } };
    const facing = (R) => Object.assign({}, v0, { pot: (X0 + R) * bb, toCall: (R - X0) * bb, cur: R * bb, myBet: X0 * bb, stack: 2000 - X0 * bb, put: X0 * bb, lastRaise: (R - X0) * bb, raises: 2, pfAgg: 1, lastAgg: 1, maxOppStack: 2000 - R * bb, actedNow: 2, nAct: 2, seq: { pre: ['raise'], flop: [], turn: [], river: [] } });
    const chance = (b, v, hand, what) => b.policy(Object.assign({}, v, { hand })).reduce((s, d) => s + (what.includes(d.t) ? d.p : 0), 0), hands = []; for (let a = 0; a < 52; a += 1) for (let c = a + 1; c < 52; c += 3) hands.push([a, c]);
    const share = (b, R, what, f) => { let x = 0, w = 0; for (const h of hands) { const l = chance(b, v0, h, ['raise']); if (l > 0) { w += l; if (!f || f(h)) x += l * chance(b, facing(R), h, what); } } return x / w; };
    const on = bot({ openRR: { hu: [-1.7, 1.2, 0.12] } }), old = bot({}), off = bot({ openRR: null }), mw = bot({ openRR: { mw: [3, 0, 0] } }), want = (R) => 1 / (1 + Math.exp(1.7 - 1.2 * Math.log(R / 15)));
    for (const R of [8, 15, 30]) { const f = share(on, R, ['fold']), r = share(on, R, ['raise']); ok(Math.abs(f - want(R)) < 0.03 && Math.abs(r - 0.12) < 0.03, `openRR: folds ${f} and re-raises ${r} of its opens to ${R}bb, wanted ${want(R)} and 0.12`); }
    const weak = (h) => pfPct(h) > 0.4; ok(share(on, 15, ['raise'], weak) < 0.1 * share(on, 15, ['raise']) && share(on, 15, ['fold'], weak) > 0.6 * share(on, 15, ['fold']), 'openRR: not its weakest hands fold, or not its strongest re-raise');
    const same = (a, b, R) => hands.every((h) => JSON.stringify(a.policy(Object.assign({}, facing(R), { hand: h }))) === JSON.stringify(b.policy(Object.assign({}, facing(R), { hand: h })))); ok(same(old, off, 15) && same(old, mw, 15), 'openRR off, or set for bigger tables only, changed the bot at a table of two');
  }
  console.log(`facing one bot's raise: ${r2.fork.spots} of ${r2.fork.hands} hands played, ${r2.fork.forked} re-raises called instead, as in the plain run`);
  console.log(`first in at a two-player table: ${o2.fork.spots} of ${o2.fork.hands} hands played, ${o2.fork.forked} big opens made smaller`);
  console.log(`one kind of spot: ${n.spots} of ${n.blocks} hands played, ${n.forked} forked, each as in the plain run; the flop alone: ${fl.forked} forked, ${fl.stopped} stopped at the turn; ${pr.forked} hands priced, ${pr.flops} more flops with ${pr.more} changes`);
}
// The weights behind --fork-hands (game.js handWeights): the hand a bot was dealt is one draw from them, so its place in
// them (hands in one fixed order) is uniform.
{
  const { handWeights, keyed } = require('./game.js'), U = [];
  let hands = 0;
  for (let h = 0; h < 160; h++) {
    const deck = shuffled(9000 + h), btn = h % 2, seats = [bots.baseline(), bots.makeBot('home')], trace = [];
    playHand({ n: 2, btn, hands: [deck.slice(0, 2), deck.slice(2, 4)], boardAll: deck.slice(4, 9), stacks: [300, 300], sb: 1, bb: 2, seats, hero: 0, emit: () => {}, seed: 700 + h, aivat: null, trace });
    const rows = trace.filter((r) => r.i === 1), last = rows[rows.length - 1]; if (!last || last.v.street < 3) continue;
    const L = handWeights(seats[1], rows, new Set(deck.slice(0, 2).concat(deck.slice(4, 4 + last.v.street)))), mine = deck.slice(2, 4).sort((a, b) => a - b), at = L.findIndex((x) => x.a === mine[0] && x.b === mine[1]);
    ok(at >= 0, 'the hand dealt is not among the hands that play this way'); if (at < 0) continue;
    let z = 0, below = 0; L.forEach((x, j) => { z += x.w; if (j < at) below += x.w; }); U.push((below + L[at].w * keyed(h, 5)) / z); hands++;
  }
  const m = U.reduce((a, b) => a + b, 0) / U.length;
  ok(hands > 40 && Math.abs(m - 0.5) < 4 / Math.sqrt(12 * hands), `the dealt hand sits at ${m.toFixed(3)} of its weights over ${hands} hands`);
  console.log(`hand weights: the dealt hand at ${m.toFixed(3)} of them over ${hands} hands`);
}
// 8. The option map (--oracle): the solver's play is the plain run's to the chip; every replay is proved (--oracle-check:
//    the pick replayed on the hand as dealt is A's hand, a fold and a river option that ends the betting are worth the
//    same in every future); the rows are the same with and without the proof; each row has its pick among 2+ options
//    with one value per future, and its fold when there is a bet to call; and it refuses a second variant.
{
  const { blockKey } = require('./run.js');
  const base = { hands: '6', players: '3', bots: 'typical', block: '6', warm: '30', iters: '300', 'river-iters': '30', seed: '5', diag: true, quiet: true };
  const rates = 'pre=0.3,flop=1,turn=1,river=1';
  const plain = playBlock(buildConfig(Object.assign({}, base)), 0);
  const or = playBlock(buildConfig(Object.assign({ oracle: rates, 'oracle-rollouts': '3' }, base)), 0);
  const orc = playBlock(buildConfig(Object.assign({ oracle: rates, 'oracle-rollouts': '3', 'oracle-check': true }, base)), 0);
  ok(JSON.stringify(or.deals) === JSON.stringify(plain.deals), "--oracle changed the solver's play");
  ok(orc.oracle.check.checked > 0 && orc.oracle.check.bad === 0, 'an option-map replay was not exact: ' + JSON.stringify(orc.oracle.check.badAt));
  ok(JSON.stringify(or.oracle.rows) === JSON.stringify(orc.oracle.rows), 'the option map differs with the proof on');
  ok(or.oracle.rows.length > 5 && or.oracle.hands === 18, 'expected option-map rows, got ' + or.oracle.rows.length);
  for (const r of or.oracle.rows) {
    ok(r.opts.length >= 2 && r.opts.length <= 6 && r.pick >= 0 && r.pick < r.opts.length, 'a row without its pick among 2-5 options (and the fold)');
    ok(r.opts.length <= 5 || r.opts[5].kind === 'fold', 'a sixth option that is not the fold riding along');
    ok(!(r.toCall > 0) || r.opts.some((o) => o.kind === 'fold'), 'a row facing a bet without its fold');
    ok(r.opts.every((o) => o.v.length === 3 && o.v.every(Number.isFinite)), 'an option without a value per future');
    const fold = r.opts.find((o) => o.kind === 'fold');
    if (fold) ok(fold.v.every((x) => x === fold.v[0]), 'a fold worth different amounts in different futures');
  }
  ok(or.oracle.rows.some((r) => r.opts.some((o) => o.v.some((x) => x !== o.v[0]))), 'no option moved with its future');
  ok(blockKey(buildConfig(Object.assign({ oracle: rates }, base))) !== blockKey(buildConfig(Object.assign({}, base))), '--oracle not in the block key');
  let threw = false; try { playBlock(buildConfig(Object.assign({ oracle: rates, 'b-opts': '{}' }, base)), 0); } catch (e) { threw = true; }
  ok(threw, '--oracle accepted two variants');
  console.log(`option map check: ${or.oracle.rows.length} decisions of ${or.oracle.hands} hands, ${orc.oracle.check.checked} replays proved`);
}
console.log(`sim selftest: ${checks} checks passed (${path.basename(__filename)})`);
