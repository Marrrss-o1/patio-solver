// Simulator runner: 2-6 seats, duplicate deals, AIVAT luck correction, worker threads, and paired
// A/B comparisons on identical deals (two solver configurations, two git refs, or solver vs baseline).
//
//   node test/sim/run.js [--hands 1000] [--players 2] [--bots typical] [--seed 1] [options]
//
// Seats and opponents
//   --players N        2-6 seats (hero + N-1 bots)
//   --bots SPEC        typical | station | maniac | mixed (old bots), home (average friend), friends (a lineup of
//                      bots calibrated to Marwin's friends, a different lineup per block), home:<id> (one friend
//                      profile from profiles.json), solver (the solver itself, with its own tracker and reads;
//                      solver@REF runs src/ of a git ref), or a comma list, one spec per bot seat
//                      xp:<preset>[@home:<id>] is an exploiter bot (exploiters.js, base default home:pool), and
//                      'friends' inside a comma list is the block's rotating friend lineup (e.g. xp:trap,friends)
//   --stack BB         starting stacks in big blinds (default 150 with friends/home bots, 100 otherwise)
//   --seat-stacks LIST stacks in big blinds for the bot seats, every hand (e.g. 20 = seat 1 at 20bb, the rest --stack)
//   --stack-mix FILE   draw every seat's stack each deal from a file of quantiles by table size (`real`:
//                      stacks-real.json, the stacks at Marwin's tables since 21 Nov, his own and the others'), between
//                      5 and 500bb; the same stacks for every rotation and variant of a deal (--seat-stacks wins)
//   --bot-params JSON  overrides for every friend profile's bot parameters (friends, home:<id>), e.g.
//                      '{"sizeTell":-0.6}' (bigger bets with weaker hands, as in the logs; see bots.js)
//   --bb CHIPS         big blind in chips (default 2, like the real lobby; small blind is half)
//   --mark ID          Mark mode (v1.8.56): every seat played by profile ID (home:ID, or an exploiter on @home:ID) is
//                      tagged as Mark in hero's reads, as the panel tags his accounts, so the solver gets his profile
// What is measured
//   --agent X          solver (default) | baseline | bot:<spec>
//   --a-opts JSON      extra analyzeSync input for A, e.g. '{"preflopSolver":false}'
//   --b-opts JSON      ... for B; giving any --b-* option turns on the paired A/B run
//   --a-ref REF        git ref whose src/ A runs (default: the working tree); --b-ref likewise
//   --a-patch JSON     solver settings changed by text edits to a copy of engine.js (knobs.js), e.g. '{"robust":0.5}'
//   --b-agent X        agent for B (default: same as A)
//   --a-bp FILES       blueprint files for A (comma list; --a-bp alone = none), --b-bp likewise; default: env BP
//   Env PF=0, PFIT=n, TURN=1, TURNIT=n set solver options for both A and B (the old simulators' flags).
// Noise
//   --dup 1|0          duplicate: play every deal once per seat, with the cards and position rotating (default 1)
//   --aivat MODE       call (default) | refund | best | off: value function for the luck correction
//   --warm N           hands played per block (baseline in hero's seat) before measuring, so the solver starts
//                      with reads like Marwin's (default 300; 0 = start every block with no reads)
//   --a-cold, --b-cold that variant skips the warm-up (no reads at the start of each block, like a reinstall)
// Speed
//   --workers N        worker threads (default: all cores)
//   --block N          deals per block (default 100); results do not depend on the number of workers
//   --iters N          solver Monte Carlo iterations (default 3000), --river-iters N (default 120)
//   --budget NAME      play with the budget the advice is really computed with: phone (the phone and the
//                      computer's quick read) or live (the computer's full solve, what Marwin plays); see
//                      agents.js BUDGETS. --iters / --river-iters then override only those two settings.
// Output
//   --tag NAME         output file test/out/sim-<tag>.json (per-deal results), summary printed as JSON
//   --quiet            no progress lines
//   --flopinfo         per-hand state when the flop comes (pot, hero's chips in, value before, luck so far), for
//                      checking the preflop solver's flop leaves
//   Env BOTCLIFF=0 drops the friend bots' big-raise cliff, BOTPROFILES=<file> reads another profiles file.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { execSync } = require('child_process');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const { playHand, keyed, shuffled } = require('./game.js');
const bots = require('./bots.js');
const { solverAgent, envSolverOpts } = require('./agents.js');
const { patchedSrc } = require('./knobs.js');
const { makeSeatBot } = require('./exploiters.js');
const E0 = require('../../src/engine.js');
const ORDER = {}; E0.PREFLOP_ORDER.forEach((nm, i) => { ORDER[nm] = i; });
// Preflop-order rank of a starting hand (0 = AA).
function classRank(h) {
  const R = '23456789TJQKA', a = Math.max(h[0] >> 2, h[1] >> 2), b = Math.min(h[0] >> 2, h[1] >> 2);
  return ORDER[a === b ? R[a] + R[b] : R[a] + R[b] + ((h[0] & 3) === (h[1] & 3) ? 's' : 'o')];
}

const ROOT = path.join(__dirname, '..', '..');
const NAMES = ['Hero', 'Ann', 'Ben', 'Cat', 'Dan', 'Eve'];
const MIX = ['typical', 'station', 'maniac', 'typical', 'station'];

function parseArgs(argv) {
  const a = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (!k.startsWith('--')) continue;
    const key = k.slice(2);
    const next = argv[i + 1];
    if (next == null || next.startsWith('--')) a[key] = true; else { a[key] = next; i++; }
  }
  return a;
}

function loadProfiles(over) {
  const f = process.env.BOTPROFILES ? path.resolve(process.env.BOTPROFILES) : path.join(__dirname, 'profiles.json');
  const profiles = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  if (over) for (const [id, pr] of Object.entries(profiles)) if (id !== 'hero' && pr && pr.params) pr.params = Object.assign({}, pr.params, over);
  return profiles;
}

// Copies src/ of a git ref into test/out/refs/<ref>/src so a worker can require it.
function srcForRef(ref) {
  if (!ref) return path.join(ROOT, 'src');
  const safe = ref.replace(/[^\w.-]/g, '_');
  const dir = path.join(ROOT, 'test', 'out', 'refs', safe);
  fs.mkdirSync(dir, { recursive: true });
  execSync(`git archive ${ref} src | tar -x -C ${JSON.stringify(dir)}`, { cwd: ROOT });
  return path.join(dir, 'src');
}
// What a variant's code is, for the resume key: a ref's commit, or for the working tree a hash of src/ itself (so
// committing other files during a long run doesn't orphan its saved blocks).
function commitOf(ref) {
  if (!ref) {
    const dir = path.join(ROOT, 'src'), h = require('crypto').createHash('sha1');
    for (const f of fs.readdirSync(dir).sort()) if (fs.statSync(path.join(dir, f)).isFile()) h.update(f + '\0').update(fs.readFileSync(path.join(dir, f)));
    return 'src:' + h.digest('hex').slice(0, 16);
  }
  try { return execSync(`git rev-parse ${ref}`, { cwd: ROOT }).toString().trim(); } catch (e) { return String(ref); }
}

function buildConfig(args) {
  const n = +(args.players || 2);
  if (n < 2 || n > 6) throw new Error('--players must be 2-6');
  const botsSpec = String(args.bots || 'typical');
  const home = /^(friends|home|xp:)/.test(botsSpec) || /(^|,)friends(,|$)/.test(botsSpec);
  const bb = +(args.bb || 2);
  const env = envSolverOpts();
  const parse = (s) => (s ? JSON.parse(s) : {});
  const bp = (k) => (args[k] === true ? '' : args[k] != null ? String(args[k]) : undefined);
  // A variant's src/: a git ref's (or the working tree's), with knobs.js edits on top for --a-patch / --b-patch.
  const variant = (name, x, agent) => {
    const patch = parse(args[x + '-patch']);
    const p = Object.keys(patch).length ? patch : null;
    return { name, agent, src: patchedSrc(srcForRef(args[x + '-ref']), p, path.join(ROOT, 'test', 'out', 'tune')),
      ref: (args[x + '-ref'] || 'working tree') + (p ? ' + ' + JSON.stringify(p) : ''), commit: commitOf(args[x + '-ref']) + (p ? ' ' + JSON.stringify(p) : ''),
      solver: Object.assign({}, env, parse(args[x + '-opts'])), bp: bp(x + '-bp'), cold: !!args[x + '-cold'] };
  };
  const variants = [variant('A', 'a', String(args.agent || 'solver'))];
  if (args['b-opts'] || args['b-ref'] || args['b-agent'] || args['b-bp'] != null || args['b-patch'] || args['b-cold']) variants.push(variant('B', 'b', String(args['b-agent'] || args.agent || 'solver')));
  // Solver opponents: src/ for each solver@ref named in --bots.
  const solverBots = {};
  for (const t of botsSpec.split(',')) {
    const m = /^solver(?:@(.+))?$/.exec(t);
    if (m && !solverBots[t]) solverBots[t] = { src: srcForRef(m[1]), commit: commitOf(m[1]) };
  }
  return {
    n, bots: botsSpec, solverBots, bb, sb: bb / 2, stack: Math.round(+(args.stack || (home ? 150 : 100)) * bb),
    hands: +(args.hands || 1000), seed: +(args.seed || 1), dup: args.dup !== '0',
    aivat: args.aivat === 'off' ? null : { pending: args.aivat && args.aivat !== true ? args.aivat : 'call', pfSamples: +(args['pf-samples'] || 2000), future: args.future != null ? +args.future : 0.8, cap: args.cap != null ? +args.cap : 1.5 },
    warm: args.warm != null ? +args.warm : 300, block: +(args.block || 100),
    workers: Math.max(1, +(args.workers || os.cpus().length)),
    // With --budget, iters / river-iters are only set when given (the budget has its own).
    budget: args.budget ? String(args.budget) : null,
    iters: args.budget ? (args.iters ? +args.iters : null) : +(args.iters || 3000),
    riverIters: args.budget ? (args['river-iters'] ? +args['river-iters'] : null) : +(args['river-iters'] || 120),
    seatStacks: args['seat-stacks'] ? String(args['seat-stacks']).split(',').map((x) => (x === '' ? 0 : Math.round(+x * bb))) : null,
    stackMix: args['stack-mix'] ? loadStackMix(String(args['stack-mix']), n) : null,
    tag: args.tag || null, quiet: !!args.quiet, variants, profiles: loadProfiles(args['bot-params'] ? JSON.parse(args['bot-params']) : null),
    diag: !!args.diag, parts: !!args.parts, flopinfo: !!args.flopinfo,
    mark: args.mark ? String(args.mark) : null,
  };
}

// --stack-mix: { hero: [41 quantiles], others: [...] } for this table size (5+ handed tables share the 5 row).
function loadStackMix(spec, n) {
  const file = spec === 'real' ? path.join(__dirname, 'stacks-real.json') : spec;
  const t = JSON.parse(fs.readFileSync(file, 'utf8')).tables[String(Math.min(5, n))];
  if (!t) throw new Error('--stack-mix: no row for ' + n + ' players in ' + file);
  return { file: path.basename(file), hero: t.hero, others: t.others };
}
// A deal's stacks in chips: each seat drawn from the quantiles (linear between them), keyed by the deal and seat.
function mixStacks(cfg, d, salt) {
  const q = (Q, u) => { const x = u * (Q.length - 1), j = Math.min(Q.length - 2, Math.floor(x)); return Q[j] + (Q[j + 1] - Q[j]) * (x - j); };
  const out = [];
  for (let i = 0; i < cfg.n; i++) {
    const bbs = Math.min(500, Math.max(5, q(i === 0 ? cfg.stackMix.hero : cfg.stackMix.others, keyed(cfg.seed, d, salt, 9100 + i))));
    out.push(Math.round(bbs * 2) / 2 * cfg.bb);
  }
  return out;
}

// The bot spec for each opponent seat in this block.
function lineup(cfg, block) {
  const k = cfg.n - 1;
  const s = cfg.bots;
  if (s === 'mixed') return Array.from({ length: k }, (_, i) => MIX[i % MIX.length]);
  if (s === 'friends') {
    // --mark: Mark's profile sits in its own seat (home:<id> in the list), never in the friends' rotation too.
    const ids = Object.keys(cfg.profiles).filter((id) => id !== 'pool' && id !== 'hero' && id !== cfg.mark);
    if (!ids.length) return Array.from({ length: k }, () => 'home');
    // v17r: profiles with `seatWeight` ({ '2' | '3' | '4' | '5': w }, 5 = 5 or more, or one number) sit in proportion to
    // it (a weighted draw without replacement: each seat's key is an exponential race, -ln(u) / w), so a block's lineup
    // follows how often each regular played at that table size. Without seatWeight every regular is equally likely.
    const swOf = (id) => { const w = cfg.profiles[id].seatWeight; return w == null ? null : typeof w === 'number' ? w : (w[String(Math.min(5, cfg.n))] || 0); };
    const weighted = ids.some((id) => cfg.profiles[id].seatWeight != null);
    const order = ids.map((id, i) => {
      const u = keyed(cfg.seed, block, i, 5150);
      if (!weighted) return [u, id];
      const w = swOf(id) || 0;
      return [w > 0 ? -Math.log(Math.max(1e-12, u)) / w : Infinity, id];
    }).sort((x, y) => x[0] - y[0]).map((x) => 'home:' + x[1]);
    return Array.from({ length: k }, (_, i) => order[i % order.length]);
  }
  if (s.includes(',')) {
    const list = s.split(',');
    // 'friends' in the list: those seats take the block's friend lineup, in order.
    const fr = list.includes('friends') ? lineup(Object.assign({}, cfg, { bots: 'friends' }), block) : null;
    let fi = 0;
    return Array.from({ length: k }, (_, i) => (list[i % list.length] === 'friends' ? fr[fi++] : list[i % list.length]));
  }
  return Array.from({ length: k }, () => s);
}

function makeHero(variant, cfg) {
  if (variant.agent === 'solver') return solverAgent({ src: variant.src, solver: variant.solver, iters: cfg.iters, riverIters: cfg.riverIters, budget: cfg.budget, blueprint: variant.bp });
  if (variant.agent === 'baseline') return bots.baseline();
  const m = /^bot:(.+)$/.exec(variant.agent);
  if (m) return bots.makeBot(m[1], cfg.profiles);
  throw new Error('unknown agent ' + variant.agent);
}

// Plays one block of deals for every variant. Deterministic in (seed, block).
function playBlock(cfg, block) {
  const n = cfg.n, rots = cfg.dup ? n : 1;
  const specs = lineup(cfg, block);
  const isSolver = (s) => !!(cfg.solverBots && cfg.solverBots[s]);
  const shared = specs.map((s) => (isSolver(s) ? null : makeSeatBot(s, cfg.profiles)));
  // Bots that change with time (exploiters.js switch) get the hand number: warm-up hands, then each deal's rotations
  // (the same number in every variant).
  const onHand = (k) => { for (const b of shared) if (b && b.onHand) b.onHand(k); };
  // Solver opponents keep reads (of hero too), so each variant gets its own copy; they watch the table from their seat.
  const botSets = cfg.variants.map(() => specs.map((s, j) => (isSolver(s)
    ? solverAgent({ src: cfg.solverBots[s].src, iters: cfg.iters, riverIters: cfg.riverIters, budget: cfg.budget, blueprint: '' }) : shared[j])));
  const watchersOf = (set) => set.map((b, j) => (b.onEvent ? { seat: j + 1, onEvent: (ev, data, snapFn) => b.onEvent(ev, data, snapFn) } : null)).filter(Boolean);
  const heroes = cfg.variants.map((v) => makeHero(v, cfg));
  // --mark: the seats Mark's profile plays (seat j + 1 is account 'P' + (j + 1) in game.js) carry the Mark tag in each
  // hero's reads from the start of the block, as on the panel. Trackers without Mark mode ignore it.
  if (cfg.mark) {
    const ids = {};
    specs.forEach((s, j) => { if (s === 'home:' + cfg.mark || String(s).endsWith('@home:' + cfg.mark)) ids['P' + (j + 1)] = 1; }); // a tag time (truthy)
    if (Object.keys(ids).length) for (const h of heroes) if (h.tracker) h.tracker.db.profiles = { mark: { ids, by: 'hand', at: 0 } };
  }
  const stacks0 = new Array(n).fill(cfg.stack);
  if (cfg.seatStacks) cfg.seatStacks.forEach((x, i) => { if (x > 0 && i + 1 < n) stacks0[i + 1] = x; });
  const stacksFor = (d, salt) => {
    if (!cfg.stackMix) return stacks0;
    const st = mixStacks(cfg, d, salt);
    if (cfg.seatStacks) cfg.seatStacks.forEach((x, i) => { if (x > 0 && i + 1 < n) st[i + 1] = x; });
    return st;
  };
  const deal = (d, rot, salt) => {
    const dealSeed = (Math.floor(keyed(cfg.seed, d, salt) * 4294967296)) >>> 0;
    const deck = shuffled(dealSeed);
    const hands = [];
    for (let i = 0; i < n; i++) { const j = (i + rot) % n; hands.push([deck[2 * j], deck[2 * j + 1]]); }
    const btn0 = d % n;
    return { hands, boardAll: deck.slice(2 * n, 2 * n + 5), btn: cfg.dup ? (btn0 - rot + n) % n : btn0, seed: (Math.floor(keyed(dealSeed, rot, 7) * 4294967296)) >>> 0 };
  };
  // Warm-up: a baseline player in hero's seat, every hero's tracker watching, so reads start warm.
  // Solver opponents play the warm-up too (the first variant's copies act; the others watch the same hands).
  // With solver opponents, hero's seat is warmed up by the solver as well (variant A's code): their reads of hero
  // then come from solver-like play, as hero's reads of them do (a simple player there gave the solver copies
  // wrong reads of hero, worth about +70 bb/100 to hero in self-play).
  const allWatchers = botSets.flatMap(watchersOf);
  const v0 = cfg.variants[0];
  const warmHero = allWatchers.length && v0.agent === 'solver'
    ? solverAgent({ src: v0.src, solver: v0.solver, iters: cfg.iters, riverIters: cfg.riverIters, budget: cfg.budget, blueprint: v0.bp }) : bots.baseline();
  // --b-cold / --a-cold: that variant does not watch the warm-up, so every block starts with no reads (a reinstall).
  const listeners = heroes.filter((h, vi) => h.onEvent && !cfg.variants[vi].cold).concat(warmHero.onEvent ? [warmHero] : []);
  if (cfg.warm > 0 && (listeners.length || allWatchers.length)) {
    for (let w = 0; w < cfg.warm; w++) {
      const dl = deal(block * 100000 + w, 0, 31337);
      onHand(w);
      playHand(Object.assign({ n, stacks: stacksFor(block * 100000 + w, 31337), sb: cfg.sb, bb: cfg.bb, seats: [warmHero].concat(botSets[0]), hero: 0, names: NAMES, uidBase: 1000, warm: true,
        emit: listeners.length ? (ev, data, snapFn) => { const s = snapFn(); for (const h of listeners) h.tracker.handle(ev, data, s); } : null,
        watchers: allWatchers }, dl));
    }
  }
  // Count the solver opponents' decisions from here on (the warm-up is not part of the result).
  for (const set of botSets) for (const b of set) if (b.stats) Object.assign(b.stats, { decisions: 0, errors: 0, ms: 0, solved: {} });
  const out = [];
  const start = block * cfg.block, end = Math.min(cfg.hands, start + cfg.block);
  for (let d = start; d < end; d++) {
    const rec = { d };
    cfg.variants.forEach((v, vi) => {
      const hero = heroes[vi];
      const r = { net: 0, adj: 0, chance: 0, action: 0 };
      r.rots = [];
      for (let rot = 0; rot < rots; rot++) {
        const dl = deal(d, rot, 1);
        onHand(cfg.warm + (d - start) * rots + rot);
        const diag = cfg.diag ? [] : null;
        // Each decision: street, facing a bet, kind, chips (bb), solver; then (for TD checks of the EVs, audit thread 4 Nov)
        // the chosen action's EV, hero's chips in the pot before acting, the pot and the number of opponents (bb), hero's
        // equity, and, only where a Mark mode part shaped the advice, what it did (result.markMode.used); in side pots and where
        // the Monte Carlo river's made-hand floor applied, a flags object at index 11 (index 10 null when Mark mode didn't).
        if (diag && hero.tracker) hero.onDecision = (vw, input, res) => diag.push([vw.street, input.toCall > 0 ? 1 : 0, res.best.kind, Math.round((res.best.amount || 0) / cfg.bb * 10) / 10, res.solver ? res.solver.kind : '',
          Math.round((res.best.ev || 0) / cfg.bb * 1000) / 1000, Math.round(vw.put / cfg.bb * 1000) / 1000, Math.round(vw.pot / cfg.bb * 1000) / 1000, vw.nOpp,
          res.equity ? Math.round(res.equity.share * 1000) / 1000 : null].concat(res.markMode && res.markMode.used ? [res.markMode.used] : res.sidePot || res.mcRiverFloor ? [null] : [])
          // Side pots (v1.8.66): { sp opponents all-in, able opponents who can act, mf 1 where the Monte Carlo river's made-hand
          // floor was in use }, at index 11.
          .concat(res.sidePot || res.mcRiverFloor ? [{ sp: res.sidePot ? res.sidePot.allin : 0, able: res.sidePot ? res.sidePot.able : vw.nOpp, mf: res.mcRiverFloor ? 1 : 0 }] : []));
        // Env RIVERDUMP=<file>: every heads-up river decision of hero's facing a bet, with the solver input, its options,
        // every seat's hole cards and the hand's log afterwards (what the bettor did after hero's raise), one JSON line
        // each, for checking the river solver's raise and call EVs against the bots' real hands (test/sim/river-check.js).
        const rdump = process.env.RIVERDUMP && hero.tracker ? [] : null;
        if (rdump) {
          const prev = diag ? hero.onDecision : null;
          hero.onDecision = (vw, input, res) => {
            if (prev) prev(vw, input, res);
            if (vw.street === 5 && input.toCall > 0 && input.opponents.length === 1) {
              rdump.push({ v: v.name, d, rot, input, best: res.best && { kind: res.best.kind, amount: res.best.amount, ev: res.best.ev },
                ranked: (res.ranked || []).map((o) => ({ kind: o.kind, amount: o.amount, ev: o.ev, freq: o.freq })), solver: res.solver ? res.solver.kind || 'river' : null,
                eq: res.equity ? res.equity.share : null, hands: dl.hands, names: NAMES.slice(0, n) });
            }
          };
        }
        // Env TRUTHDUMP=<file>: every hero decision after the flop with every seat's real cards, for calibrating the reads'
        // equities against the bots' real hands (test/sim/truth.js). One JSON line per decision.
        const tdump = process.env.TRUTHDUMP && hero.tracker ? [] : null;
        if (tdump) {
          const prevT = hero.onDecision;
          hero.onDecision = (vw, input, res) => {
            if (prevT) prevT(vw, input, res);
            if (vw.street < 3) return;
            tdump.push({ v: v.name, d, rot, st: vw.street, toCall: input.toCall, pot: input.pot, bb: cfg.bb, stack: input.stack, ip: input.inPosition,
              opps: input.opponents.map((o) => ({ name: o.name, actions: o.actions, committed: o.committed, stack: o.stack })),
              best: res.best && { kind: res.best.kind, amount: res.best.amount, ev: res.best.ev }, solver: res.solver ? res.solver.kind : null,
              rl: res.riverLine || null, cl: res.checkLine || null,
              eq: res.equity ? res.equity.share : null, ranked: (res.ranked || []).map((o) => ({ kind: o.kind, amount: o.amount, ev: o.ev, foldP: o.foldP, ans: o.ans, ansRiver: o.ansRiver })),
              sc: (res.scenarios || []).map((s) => ({ kind: s.kind, amount: s.amount, ev: s.ev, fold: s.foldPct, eqc: s.equityWhenCalled, rr: s.reraisedPct })),
              hands: dl.hands, names: NAMES.slice(0, n), board: dl.boardAll.slice(0, vw.street), boardAll: dl.boardAll });
          };
        }
        const res = playHand(Object.assign({ n, stacks: stacksFor(d, 1), sb: cfg.sb, bb: cfg.bb, seats: [hero].concat(botSets[vi]), hero: 0, names: NAMES, uidBase: 1000 + rot * 100,
          aivat: cfg.aivat, parts: cfg.parts, flopinfo: cfg.flopinfo, emit: hero.onEvent ? (ev, data, snapFn) => hero.onEvent(ev, data, snapFn) : null, watchers: watchersOf(botSets[vi]) }, dl));
        if (rdump && rdump.length) {
          const hist = hero.tracker.db.history || [], last = hist[hist.length - 1];
          for (const x of rdump) { x.log = last ? last.log : null; x.board = last ? last.board : null; x.net = res.net; fs.appendFileSync(process.env.RIVERDUMP, JSON.stringify(x) + '\n'); }
        }
        if (tdump && tdump.length) { const hist = hero.tracker.db.history || [], last = hist[hist.length - 1]; for (const x of tdump) { x.net = res.net; x.log = last ? last.log : null; fs.appendFileSync(process.env.TRUTHDUMP, JSON.stringify(x) + '\n'); } }
        r.net += res.net / rots / cfg.bb; r.adj += res.adj / rots / cfg.bb;
        r.chance += res.chance / rots / cfg.bb; r.action += res.action / rots / cfg.bb;
        // Per rotation: hero's hand (preflop-order rank), position (0 = button, 1 = next seat, ...), corrected result.
        const rot3 = [classRank(dl.hands[0]), (n - dl.btn) % n, Math.round(res.adj / cfg.bb * 1000) / 1000, Math.round(res.net / cfg.bb * 1000) / 1000];
        if (diag) rot3.push(diag);
        if (cfg.parts) rot3.push(res.parts);
        if (cfg.flopinfo) rot3.push({ flop: res.flop || null });
        r.rots.push(rot3);
      }
      for (const k of ['net', 'adj', 'chance', 'action']) r[k] = Math.round(r[k] * 1000) / 1000;
      rec[v.name] = r;
    });
    out.push(rec);
  }
  const hs = heroes.map((h) => (h.stats ? h.stats : null));
  // Solver opponents' own counts, per variant: decisions and fallbacks to the simple player.
  const os = botSets.map((set) => set.filter((b) => b.stats).reduce((a, b) => ({ decisions: a.decisions + b.stats.decisions, errors: a.errors + b.stats.errors }), { decisions: 0, errors: 0 }));
  return { block, lineup: specs, deals: out, stats: hs, oppStats: os };
}

function meanSe(xs) {
  const n = xs.length;
  if (!n) return { mean: 0, se: 0 };
  const m = xs.reduce((a, b) => a + b, 0) / n;
  const v = n > 1 ? xs.reduce((a, b) => a + (b - m) * (b - m), 0) / (n - 1) : 0;
  return { mean: m, se: Math.sqrt(v / n), sd: Math.sqrt(v) };
}
const r1 = (x) => Math.round(x * 10) / 10;

function summarize(cfg, results, sec) {
  const deals = results.flatMap((b) => b.deals).sort((a, b) => a.d - b.d);
  const sum = { players: cfg.n, bots: cfg.bots, deals: deals.length, handsPlayed: deals.length * (cfg.dup ? cfg.n : 1) * cfg.variants.length,
    stackBB: cfg.stack / cfg.bb, stackMix: cfg.stackMix ? cfg.stackMix.file : undefined, dup: cfg.dup, aivat: cfg.aivat ? cfg.aivat.pending : 'off', warm: cfg.warm, sec: Math.round(sec), variants: {} };
  if (cfg.budget) sum.budget = cfg.budget;
  for (const v of cfg.variants) {
    const raw = meanSe(deals.map((x) => x[v.name].net)), adj = meanSe(deals.map((x) => x[v.name].adj));
    const st = results.map((b) => b.stats[cfg.variants.indexOf(v)]).filter(Boolean);
    const dec = st.reduce((a, s) => a + s.decisions, 0), ms = st.reduce((a, s) => a + s.ms, 0);
    const solved = {}; for (const s of st) for (const [k, c] of Object.entries(s.solved || {})) solved[k] = (solved[k] || 0) + c;
    sum.variants[v.name] = { agent: v.agent, ref: v.ref, solver: v.solver,
      bb100: r1(raw.mean * 100), se100: r1(raw.se * 100), aivatBB100: r1(adj.mean * 100), aivatSE100: r1(adj.se * 100),
      seRatio: adj.se > 0 ? Math.round((raw.se / adj.se) * 100) / 100 : null,
      decisions: dec, msPerDecision: dec ? Math.round(ms / dec) : 0, errors: st.reduce((a, s) => a + s.errors, 0), solved };
    if (cfg.solverBots && Object.keys(cfg.solverBots).length) {
      const vi = cfg.variants.indexOf(v), o = results.map((b) => (b.oppStats || [])[vi]).filter(Boolean);
      sum.variants[v.name].solverOpponents = { decisions: o.reduce((a, x) => a + x.decisions, 0), errors: o.reduce((a, x) => a + x.errors, 0) };
    }
  }
  if (cfg.variants.length === 2) {
    const raw = meanSe(deals.map((x) => x.B.net - x.A.net)), adj = meanSe(deals.map((x) => x.B.adj - x.A.adj));
    sum.diff = { 'B-A bb100': r1(raw.mean * 100), se100: r1(raw.se * 100), aivatBB100: r1(adj.mean * 100), aivatSE100: r1(adj.se * 100),
      seRatio: adj.se > 0 ? Math.round((raw.se / adj.se) * 100) / 100 : null };
  }
  return { sum, deals };
}

// Finished blocks are appended to test/out/sim-<tag>.blocks.jsonl, keyed by everything that affects them, so a
// run that was cut off (the cloud container can be reclaimed) picks up where it stopped when started again.
// Bumped when a change to the simulator changes results, so saved blocks from before are not mixed in.
const SIM_VERSION = 2;
function blockKey(cfg) {
  const crypto = require('crypto');
  const v = cfg.variants.map((x) => [x.agent, x.agent === 'solver' ? x.commit : null, x.solver, x.bp].concat(x.cold ? ['cold'] : []));
  const k = [SIM_VERSION, cfg.n, cfg.bots, Object.values(cfg.solverBots || {}).map((x) => x.commit), cfg.bb, cfg.stack, cfg.seed, cfg.dup, cfg.aivat, cfg.warm, cfg.block, cfg.iters, cfg.riverIters, v, cfg.profiles];
  // Only runs with a budget get it in the key, so blocks saved by runs without one still resume.
  if (cfg.budget) k.push({ budget: cfg.budget, settings: require('./agents.js').BUDGETS[cfg.budget] });
  if (process.env.BOTCLIFF === '0') k.push('noBotCliff');
  if (cfg.seatStacks) k.push({ seatStacks: cfg.seatStacks });
  if (cfg.stackMix) k.push({ stackMix: cfg.stackMix });
  if (cfg.mark) k.push({ mark: cfg.mark });
  // Exploiter seats: the exploiter code's hash, so a changed preset doesn't resume old blocks.
  if (/(^|,)xp:/.test(cfg.bots)) k.push(require('crypto').createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'exploiters.js'))).digest('hex').slice(0, 12));
  return crypto.createHash('sha1').update(JSON.stringify(k)).digest('hex').slice(0, 16);
}
function runMain(cfg) {
  const blocks = Math.ceil(cfg.hands / cfg.block);
  const results = [];
  let saveFile = null;
  const key = blockKey(cfg);
  if (cfg.tag) {
    saveFile = path.join(ROOT, 'test', 'out', `sim-${cfg.tag}.blocks.jsonl`);
    fs.mkdirSync(path.dirname(saveFile), { recursive: true });
    if (fs.existsSync(saveFile)) {
      for (const line of fs.readFileSync(saveFile, 'utf8').split('\n')) {
        if (!line) continue;
        try { const r = JSON.parse(line); if (r.key === key && r.block < blocks && !results.some((x) => x.block === r.block)) results.push(r); } catch (e) { /* torn line */ }
      }
      if (results.length && !cfg.quiet) process.stderr.write(`resuming: ${results.length} blocks already done\n`);
    }
  }
  const queue = Array.from({ length: blocks }, (_, i) => i).filter((b) => !results.some((x) => x.block === b));
  if (!queue.length) return Promise.resolve(summarize(cfg, results, 0));
  const t0 = Date.now();
  const nw = Math.min(cfg.workers, queue.length);
  return new Promise((resolve, reject) => {
    let live = nw;
    for (let w = 0; w < nw; w++) {
      const worker = new Worker(__filename, { workerData: { cfg } });
      const feed = () => { if (queue.length) worker.postMessage(queue.shift()); else worker.postMessage(null); };
      worker.on('message', (m) => {
        results.push(m);
        if (saveFile) fs.appendFileSync(saveFile, JSON.stringify(Object.assign({ key }, m)) + '\n');
        if (!cfg.quiet) {
          const done = results.reduce((a, b) => a + b.deals.length, 0);
          const partial = summarize(cfg, results, (Date.now() - t0) / 1000).sum;
          const line = Object.entries(partial.variants).map(([k, v]) => `${k} ${v.aivatBB100}±${v.aivatSE100}`).join('  ') + (partial.diff ? `  B-A ${partial.diff.aivatBB100}±${partial.diff.aivatSE100}` : '');
          process.stderr.write(`[${done}/${cfg.hands} deals, ${Math.round((Date.now() - t0) / 1000)}s] ${line}\n`);
        }
        feed();
      });
      worker.on('error', reject);
      worker.on('exit', () => { if (--live === 0) resolve(results); });
      feed();
    }
  }).then((res) => summarize(cfg, res, (Date.now() - t0) / 1000));
}

if (!isMainThread) {
  const { cfg } = workerData;
  parentPort.on('message', (block) => {
    if (block == null) { process.exit(0); return; }
    parentPort.postMessage(playBlock(cfg, block));
  });
} else if (require.main === module) {
  const cfg = buildConfig(parseArgs(process.argv.slice(2)));
  runMain(cfg).then(({ sum, deals }) => {
    const outDir = path.join(ROOT, 'test', 'out');
    fs.mkdirSync(outDir, { recursive: true });
    const tag = cfg.tag || `${cfg.variants.map((v) => v.agent).join('-')}_${cfg.n}p_${cfg.bots.replace(/[^\w]/g, '')}_${cfg.seed}`;
    fs.writeFileSync(path.join(outDir, `sim-${tag}.json`), JSON.stringify({ sum, deals }));
    console.log(JSON.stringify(sum, null, 1));
  }).catch((e) => { console.error(e); process.exit(1); });
}

module.exports = { buildConfig, parseArgs, playBlock, summarize, lineup, meanSe, blockKey };
