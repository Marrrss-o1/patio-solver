// Hero agents for the simulator: the real solver, driven through the real tracker the way the
// overlay drives it, from any copy of src/ (so two versions can be compared on the same deals).
'use strict';
const path = require('path');
const fs = require('fs');
const zlib = require('zlib');
const { keyed } = require('./game.js');
const bots = require('./bots.js');

// Solver budgets (`--budget`): what the advice Marwin plays is computed with, instead of the simulator's
// cheap default (3,000 Monte Carlo iterations, river solver 120, no turn solver).
//   phone: the phone, and the computer's quick read: the tracker's 24,000 (16,000 against 3+ opponents)
//          Monte Carlo iterations and the engine's default solver budgets (river 250, preflop 300, plan 500).
//   live:  the computer's full solve (extension/offscreen.js), what Marwin plays: the phone's budget plus the
//          turn solver (heads-up and against the field) at 100 iterations (about what each worker's 1-1.5 s turn
//          solve gets on a fast computer; the full solve averages 8 of them). On the 292 logged decisions this picks
//          the full solve's action on 44 of 44 turns (the simulator's default: 36-42%), 87-95% of flops (default
//          53-79%; the full solve's 24x Monte Carlo is the rest), and preflop and river as the full solve does
//          (98-100%: the full solve's bigger preflop and river budgets change no decisions). About 6x the
//          default's time per decision, mostly the turn solves (phone about 2.6x).
const BUDGETS = {
  phone: {},
  live: { turnSolver: true, turnIterations: 100 },
};

// A tracker's own data (everything but its functions and listeners) as one copied graph, so parts that share an object
// (the last hand's log entry is both in the hand and in db.history) still share it in the copy.
function trackerData(tr) {
  const o = {};
  for (const k of Object.keys(tr)) if (typeof tr[k] !== 'function' && k !== 'listeners') o[k] = tr[k];
  return structuredClone(o);
}

// opts: { src: directory holding engine.js and tracker.js (default: this checkout's src/),
//         solver: extra analyzeSync input (e.g. { preflopSolver: false }), iters, riverIters, budget, tableStyle, db,
//         clock: a function for the tracker's time (run.js --fork: the same times in a copy as in the original),
//         state: another agent's snapshot() to start from (agent.clone()),
//         share: another agent whose tracker this one asks instead of keeping its own (run.js --fork-share: the same table
//         history and the same reads, watched once; copies of it get their own tracker) }
// Without a budget, iters and riverIters default to 3,000 and 120; with one they override the budget's.
function solverAgent(opts = {}) {
  const src = opts.src || path.join(__dirname, '..', '..', 'src');
  const E = require(path.join(src, 'engine.js'));
  const T = require(path.join(src, 'tracker.js'));
  // Blueprint strategies for engines that support them: BP=<file>[,<file>] (.gz files are gunzipped).
  // Passed with each solve (input.blueprintObj) where the engine takes that, because A and B on the same src/
  // share one engine module and setBlueprint() is module-wide; older engines get setBlueprint().
  const bpFiles = (opts.blueprint != null ? opts.blueprint : process.env.BP || '').split(',').filter(Boolean);
  let bpObj = null;
  if (bpFiles.length && typeof E.setBlueprint === 'function' && fs.existsSync(path.join(src, 'blueprint.js'))) {
    const BPmod = require(path.join(src, 'blueprint.js'));
    const read = (f) => (f.endsWith('.gz') ? zlib.gunzipSync(fs.readFileSync(f)) : fs.readFileSync(f));
    const loaded = bpFiles.map((f) => BPmod.load(read(f)));
    if (fs.readFileSync(path.join(src, 'engine.js'), 'utf8').includes('input.blueprintObj')) bpObj = loaded;
    else E.setBlueprint(loaded);
  }
  const shared = opts.share || null;
  const tracker = shared ? shared.tracker : new T(opts.db && !opts.state ? JSON.parse(JSON.stringify(opts.db)) : { players: {} });
  // agent.clone(): the other agent's tracker, mid-hand or between hands, as it stood when the snapshot was taken.
  if (opts.state) Object.assign(tracker, structuredClone(opts.state.tracker));
  if (opts.clock) tracker.clock = opts.clock;
  // Wired like the overlay: shows scored against the pooled table prior, per-action read accuracy (engines that have them).
  const style = opts.tableStyle || 'typical';
  const pool = () => (typeof tracker.poolTally === 'function' ? tracker.poolTally() : undefined);
  // The predictor keeps the average player's read until the pool's preflop folds change (engine.js makePredictor), so
  // what it holds depends on when it last refreshed. predPool mirrors that rule and remembers the pool it refreshed on;
  // a clone starts its own predictor on that same pool (below), so both score every later action alike.
  const pred = { seen: false, n: undefined, pool: undefined, primed: null };
  const predPool = () => {
    const pl = pred.primed || pool(), n = pl && pl.pfFold;
    if (!pred.seen || pred.n !== n) { pred.seen = true; pred.n = n; pred.pool = pl; }
    return pl;
  };
  // The variant's tilt fit (input.tiltFit) for the tilted range a show is scored on, so an A/B of it scores like each side.
  const tfOpt = opts.solver && opts.solver.tiltFit;
  let scoreCtx = tfOpt !== undefined && typeof E.tiltFitScale === 'function' ? { tiltFit: E.tiltFitScale(tfOpt) } : undefined;
  // And its preflop call widths (input.callWidth, CALL_WIDTH), which the shows' ranges start from.
  const cwOpt = opts.solver && opts.solver.callWidth;
  if (cwOpt !== undefined) scoreCtx = Object.assign({}, scoreCtx || {}, { callWidth: cwOpt });
  // And its raise read's link to preflop aggression (input.raiseLink, RAISE_LINK), which raise lines' ranges use.
  const rlOpt = opts.solver && opts.solver.raiseLink;
  if (rlOpt !== undefined) scoreCtx = Object.assign({}, scoreCtx || {}, { raiseLink: rlOpt });
  // And its mixed raise ranges (input.raiseMix, RAISE_MIX), which the shows of raisers are scored on.
  const rmOpt = opts.solver && opts.solver.raiseMix;
  if (rmOpt !== undefined) scoreCtx = Object.assign({}, scoreCtx || {}, { raiseMix: rmOpt });
  if (!shared) tracker.scorer = (show, tally) => E.scoreShow(show, tally, style, pool(), scoreCtx);
  if (!shared && typeof E.makePredictor === 'function') {
    tracker.predictor = E.makePredictor(() => style, predPool, rlOpt !== undefined ? { raiseLink: rlOpt } : undefined); tracker.fitVersion = E.FIT_VERSION;
    // A clone: one throwaway prediction on the pool the original's predictor last refreshed on.
    if (opts.state && opts.state.pred && opts.state.pred.seen) { pred.primed = opts.state.pred.pool; tracker.predictor({}, { kind: 'pf' }); pred.primed = null; }
  }
  tracker.rawKeep = 0;
  const fallback = bots.baseline();
  const stats = { decisions: 0, errors: 0, ms: 0, solved: {} };
  const extra = Object.assign({}, opts.solver || {});
  // An agent that shares another's tracker and differs from it in the friend policy's settings alone (run.js --fork-share) asks the
  // other's analysis of the same decision for its own pick: the usual advice is worked out once (engine.js `again`). PATIO_SIM_TWIN=0
  // works it out twice, with the same results (selftest.js).
  const others = JSON.stringify([src, Object.assign({}, extra, { policy: null }), opts.budget || null, opts.iters || 0, opts.riverIters || 0, opts.blueprint || null]);
  if (shared && process.env.PATIO_SIM_TWIN !== '0' && shared.others === others) shared.keepRun = true;
  // The friend policy (input.policy, FRIEND_POLICY): { file } reads its coefficients from a JSON file { KN, KP, Q, Sp, sub }.
  // The tracker keeps each player's newest decisions for it (tally.fpFold and the others, FP_OWN) when the variant plays it,
  // or with _policyLists (measurement only: the lists fill in, the advice stays main's).
  if (extra.policy && extra.policy.file) {
    const raw = JSON.parse(fs.readFileSync(extra.policy.file, 'utf8'));
    extra.policy = Object.assign({}, extra.policy, { params: { KN: raw.KN, KP: raw.KP, Q: raw.Q, Sp: raw.Sp, sub: raw.sub || raw.final } });
  }
  const pol = typeof E.policyOf === 'function' ? E.policyOf(extra) : null;
  if (!shared && (pol || extra._policyLists) && typeof E.makePolicyRecorder === 'function') tracker.policy = E.makePolicyRecorder(() => style, pool, pol ? pol.params : null);
  // Measurement only: _decay sets the tracker's per-hand decay of counts (0.997); _forget { id, every } drops the read of
  // one player every `every` measured hands, as if they came back on a new account nobody linked.
  if (extra._decay && !shared) tracker.decay = +extra._decay;
  const forget = extra._forget || null;
  let handsSeen = opts.state ? opts.state.handsSeen || 0 : 0;
  if (opts.budget && !BUDGETS[opts.budget]) throw new Error('unknown budget ' + opts.budget + ' (' + Object.keys(BUDGETS).join(', ') + ')');
  const budget = opts.budget
    ? Object.assign({}, BUDGETS[opts.budget], opts.iters ? { iterations: opts.iters } : {}, opts.riverIters ? { riverIterations: opts.riverIters } : {})
    : { iterations: opts.iters || 3000, riverIterations: opts.riverIters || 120 };
  const agent = {
    E, T, tracker, stats, shared: !!shared, others,
    // The agent's whole state, and a second agent that starts from it (same code and options, its own tracker): run.js
    // --fork plays a hand's other branch on a copy while the original goes on watching the hand as it was played.
    snapshot() { return shared ? shared.snapshot() : { tracker: trackerData(tracker), pred: { seen: pred.seen, pool: pred.seen ? structuredClone(pred.pool) : undefined }, handsSeen }; },
    clone() { return agent.fromSnapshot(agent.snapshot()); },
    // share: an agent whose tracker the copy asks instead of having one of its own (state is then not used).
    fromSnapshot(state, share) { return solverAgent(Object.assign({}, opts, { db: null, state: share ? null : state, share: share || null })); },
    onEvent(ev, data, snapFn) {
      if (shared) return;
      if (forget && ev === 'game:stage_began' && data && data.stageType === 'set_blinds' && ++handsSeen % forget.every === 0) {
        for (const id of [].concat(forget.id)) delete tracker.db.players[id];
      }
      tracker.handle(ev, data, snapFn());
    },
    // Hero's advice at a point the hand did not reach (rprice.js): a copy of the tracker hears the path's events and is asked
    // as act() asks, with replyBudget's budgets; the live tracker is untouched. The best option is played, without the mix.
    replyAt(events, v) {
      const c = structuredClone({ db: Object.assign({}, tracker.db, { history: [] }), hand: tracker.hand, snap: tracker.snap, pendingRaw: tracker.pendingRaw, rawStart: tracker.rawStart, settingsBB: tracker.settingsBB });
      const t2 = Object.assign(Object.create(Object.getPrototypeOf(tracker)), tracker, c, { listeners: [] }, agent.replyLists ? {} : { policy: null });
      try { for (const x of events) t2.handle(x.e, x.d, x.snap); } catch (e) { stats.freshErr = (stats.freshErr || 0) + 1; return null; }
      const b = t2.solverInput(style);
      if (b.error) { stats.freshErr = (stats.freshErr || 0) + 1; return null; }
      const input = Object.assign({}, b.input, budget, agent.replyBudget || {}, { seed: Math.floor(keyed(v.rk, v.nAct, 4242) * 4294967296) >>> 0, mix: false }, extra);
      if (bpObj) input.blueprintObj = bpObj;
      const best = E.analyzeSync(input).best;
      stats.fresh = (stats.fresh || 0) + 1;
      return best.kind === 'fold' || best.kind === 'check' || best.kind === 'call' ? { t: best.kind } : { t: 'raise', to: v.myBet + best.amount };
    },
    act(v) {
      const b = tracker.solverInput(style);
      if (b.error) { stats.errors++; return fallback.act(v); }
      const t0 = Date.now();
      const input = Object.assign({}, b.input, budget, {
        seed: Math.floor(keyed(v.rk, v.nAct, 4242) * 4294967296) >>> 0,
      }, extra);
      if (bpObj) input.blueprintObj = bpObj;
      agent.lastInput = input;
      const twin = shared && shared.keepRun && shared.others === others && shared.run && shared.run.v === v ? shared.run.a : null;
      let a = null;
      if (agent.keepRun && !twin && typeof E.createAnalysis === 'function') { a = E.createAnalysis(input); while (a.step(5000) < 1); if (typeof a.again !== 'function') a = null; else agent.run = { v, a }; }
      const res = agent.last = twin ? twin.again(extra.policy) : a ? a.result() : E.analyzeSync(input);
      stats.ms += Date.now() - t0; stats.decisions++; if (twin) stats.twins = (stats.twins || 0) + 1;
      const bump = (k) => { stats.solved[k] = (stats.solved[k] || 0) + 1; };
      if (res.solver) bump(res.solver.kind || 'river');
      if (res.blueprint) bump(res.blueprint.used ? 'bp' : 'bp-off:' + res.blueprint.why);
      const best = res.best;
      if (agent.onDecision) agent.onDecision(v, b.input, res);
      // Measurement only (_noteAdvice): report each piece of advice to the tracker as the panels do, so the lists that keep
      // the advice's equity (tally.tnAns, EQ_FOLD's and TURN_RAISE's per-player reads) fill in as at the table.
      if (extra._noteAdvice) tracker.noteAdvice('', 0, res);
      if (best.kind === 'fold') return { t: 'fold' };
      if (best.kind === 'check') return { t: 'check' };
      if (best.kind === 'call') return { t: 'call' };
      // Measurement only (opts _shrink, _shrinkEq, _shrinkP): play the advice but bet/raise only a share of the
      // advised size (with equity >= _shrinkEq, on a share _shrinkP of bets), the way the 1 Nov log shows hero
      // under-sizing (18 of 43 bets/raises under 0.7x the advice, median about 0.4x).
      if (extra._shrink && best.amount > v.toCall && (extra._shrinkEq == null || (res.equity && res.equity.share >= extra._shrinkEq))
        && (extra._shrinkP == null || keyed(v.rk, v.nAct, 9191) < extra._shrinkP)) {
        return { t: 'raise', to: v.myBet + v.toCall + (best.amount - v.toCall) * extra._shrink };
      }
      return { t: 'raise', to: v.myBet + best.amount };
    },
  };
  return agent;
}

// Solver options from the environment flags the old simulators use (PF, PFIT, TURN, TURNIT).
function envSolverOpts(env = process.env) {
  const o = {};
  if (env.PF === '0') o.preflopSolver = false;
  if (env.PFIT) o.preflopIterations = +env.PFIT;
  if (env.TURN === '1') { o.turnSolver = true; o.turnIterations = +(env.TURNIT || 30); }
  return o;
}

module.exports = { solverAgent, envSolverOpts, BUDGETS, trackerData };
