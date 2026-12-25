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
//   --tada ID          Tada mode (v1.8.79): as --mark, with the Tada tag (db.profiles.tada); both can be given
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
//   --fork             the same-reads A/B (playBlockFork below; test/sim/README.md): A plays every hand, B's tracker
//                      watches the same hands, and B replays a hand only from the first decision where its pick
//                      differs. No read drift between the arms, so far less noise for the same compute; it leaves
//                      out what B's own play would have taught it later. Two solver variants, no solver opponents.
//   --fork-check       --fork, and every hand also proves the copy of B's agent that replays use (sum.fork.bad = 0)
//   --fork-rollouts K  --fork, and each side of a forked hand is played K times from the fork (the hand as dealt and
//                      K - 1 other futures: board cards to come and the bots' later draws), their average the hand's result
//   --fork-hands       with --fork-rollouts: each other future also deals the bots still in the hand other cards, drawn from
//                      what they can hold: every hand weighted by how likely their own policy plays it the way they did up
//                      to the fork (game.js handWeights). The cards they were dealt are one draw from the same weights, so
//                      nothing moves on average; a forked hand's result just stops hanging on one hand of theirs
//   --fork-price [JSON]  --fork, in place of the other futures: both sides of a forked hand are priced at the fork against every
//                      hand the bots still in it could hold (rprice.js): their own policies for what they do next, the arm's
//                      own advice for hero's later decisions, the check-down value of all runouts as control. B - A of the
//                      hand is the difference of the two prices: a third of the variance of --fork-rollouts 16 --fork-hands
//                      in about the same time (24 Dec, 16 forks of one piece both ways). JSON: rprice.js settings over PRICE below
//   --fork-flops JSON  --fork-price with --fork-spot flop: a hand with hero and one bot left when the flop comes gets several flops
//                      ([[bb in the middle, how many], ...]: '[[0,1],[4,3],[9,8]]'), its B - A their mean. Pots of 9bb and
//                      more are few and make most of the noise: 3 to 6 times less of it at 1.9 to 2.2 times the time
//   --fork-skip NAMES  B's solver is asked only where A's result says one of these parts acted (e.g. tada: result.tadaMode.
//                      used), for a B that by its own tests answers bit for bit like A everywhere else. Saves nearly half.
//                      post: B is not asked after the flop (a change that acts before the flop only)
//                      pre: B is not asked before the flop (a change that acts after it only)
//   --fork-share       --fork, for two arms that read the table alike (same code, no option that changes a read): B's
//                      solver asks A's tracker instead of watching the table too, and where the two differ in the friend
//                      policy's settings alone, A's analysis for its own pick. The same results in less time
//   --fork-spot NAME   --fork, for a B that can differ only at hero's first decision of the hand, in one kind of spot (SPOTS
//                      below: option, the big blind over two or more limps; first, first in with two or more to act; limp2, the
//                      big blind over the limp at a two-player table; open2, first in on the button there, and reraise, facing the
//                      one raise of the only bot left, both for a B that can only change A's raise, so it is asked where A
//                      raises; jam, below).
//                      Each hand is dealt up to that decision, and only one that reaches such a spot is played: both arms
//                      are asked there, and when they agree the hand stops. Every spot starts from the block's reads after
//                      the warm-up. All other hands count as no difference, which they are, so B - A is still per hand
//                      dealt; the arms' own results mean nothing. 5 to 10 times the changed hands for the same compute
//                      jam: for a B that reads friends' all-in re-raises (20bb or more at risk) otherwise. Every hand is played by A up
//                      to the flop, B is asked wherever hero faces one, and without a change the hand stops there
//                      flop: for a B that can differ only on the flop. Every hand is played by A up to there, B is asked on the
//                      flop alone (with --fork-skip vote or step only where that part has a say), and without a change the hand stops
//                      at hero's first decision on the turn
//   --oracle [RATES]   the option map (playBlockOracle below; test/sim/README.md): one solver plays; at a sample of its
//                      decisions every one of its top options is played out from a copy of the agent as it stood there,
//                      over the same futures, so each option gets a value against the bots' real play and cards.
//                      RATES: the share of decisions sampled by street, e.g. pre=0.02,flop=0.12,turn=0.2,river=0.3
//                      (the default); raised=0.1 gives preflop decisions facing a raise their own rate. One solver
//                      variant, no solver opponents. Rows go to the blocks file (`oracle`); node test/sim/oracle.js
//                      reads them.
//   --oracle-rollouts K  futures per option (default 6: the hand as dealt and 5 others), --oracle-opts N options a
//                      decision (default 5: the solver's top N by EV, its pick always among them; the fold rides along
//                      as one more when it is not)
//   --oracle-check     --oracle, and every replay is proved (sum.oracle.bad = 0): the pick replayed on the hand as dealt
//                      is A's hand to the chip, and a fold is worth the same in every future
// Noise
//   --dup 1|0          duplicate: play every deal once per seat, with the cards and position rotating (default 1)
//   --aivat MODE       call (default) | refund | best | off: value function for the luck correction
//   --warm N           hands played per block (baseline in hero's seat) before measuring, so the solver starts
//                      with reads like Marwin's (default 300; 0 = start every block with no reads)
//   --a-cold, --b-cold that variant skips the warm-up (no reads at the start of each block, like a reinstall)
//   --session N        the table plays sessions of N hands (warm-up included): every tracker's clock runs a minute a
//                      hand with two hours between sessions, and a bot whose profile carries `drift` (exploiters.js
//                      driftBot; profiles-v19r-drift.json) draws a new preflop style each session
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
const { playHand, handWeights, keyed, shuffled, normalizeWith } = require('./game.js');
const bots = require('./bots.js');
const { solverAgent, envSolverOpts, trackerData } = require('./agents.js');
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
    tada: args.tada ? String(args.tada) : null,
    // --session N: sessions of N hands (blockSetup's clock, drifting bots).
    session: args.session ? Math.max(1, Math.round(+args.session)) : 0,
    // --fork: the same-reads A/B (playBlockFork); --fork-check proves its copies on every hand as it goes.
    fork: !!(args.fork || args['fork-check'] || args['fork-rollouts'] || args['fork-price']), forkCheck: !!args['fork-check'], forkRollouts: args['fork-rollouts'] ? Math.max(1, Math.round(+args['fork-rollouts'])) : 1,
    forkHands: !!args['fork-hands'], forkPost: String(args['fork-skip'] || '').split(',').includes('post'), forkShare: !!args['fork-share'],
    forkSpot: args['fork-spot'] ? String(args['fork-spot']) : null,
    forkSkip: ((x) => (x.length ? x.map((y) => (['vote', 'step', 'pre'].includes(y) ? y : y + 'Mode')) : null))(String(args['fork-skip'] || '').split(',').filter((x) => x && x !== 'post')),
    forkFlops: args['fork-flops'] ? JSON.parse(args['fork-flops']) : null,
    forkPrice: args['fork-price'] ? Object.assign({}, PRICE, args['fork-price'] === true ? {} : JSON.parse(args['fork-price'])) : null,
    // --oracle: the option map (playBlockOracle): the share of decisions sampled by street, futures and options each.
    oracle: args.oracle || args['oracle-check'] ? oracleRates(args.oracle || true) : null,
    oracleRollouts: Math.max(1, Math.round(+(args['oracle-rollouts'] || 6))), oracleOpts: Math.max(2, Math.round(+(args['oracle-opts'] || 5))),
    oracleCheck: !!args['oracle-check'],
  };
}
// --oracle's rates: { pre, flop, turn, river }, each the share of hero's decisions on that street that get the option map.
function oracleRates(spec) {
  const r = { pre: 0.02, flop: 0.12, turn: 0.2, river: 0.3 };
  if (spec !== true) for (const part of String(spec).split(',')) {
    const m = /^(pre|raised|flop|turn|river)=([0-9.]+)$/.exec(part.trim());
    if (!m) throw new Error('--oracle: bad rate ' + part + ' (pre=0.02,raised=0.1,flop=0.12,turn=0.2,river=0.3)');
    r[m[1]] = Math.min(1, +m[2]);
  }
  return r;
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
    const ids = Object.keys(cfg.profiles).filter((id) => id !== 'pool' && id !== 'hero' && id !== cfg.mark && id !== cfg.tada);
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

function makeHero(variant, cfg, more) {
  if (variant.agent === 'solver') return solverAgent(Object.assign({ src: variant.src, solver: variant.solver, iters: cfg.iters, riverIters: cfg.riverIters, budget: cfg.budget, blueprint: variant.bp }, more || {}));
  if (variant.agent === 'baseline') return bots.baseline();
  const m = /^bot:(.+)$/.exec(variant.agent);
  if (m) return bots.makeBot(m[1], cfg.profiles);
  throw new Error('unknown agent ' + variant.agent);
}

// A decision's --diag row: street, facing a bet, kind, chips (bb), solver; then (for TD checks of the EVs, audit thread 4 Nov)
// the chosen action's EV, hero's chips in the pot before acting, the pot and the number of opponents (bb), hero's
// equity, and, only where a Mark mode part shaped the advice, what it did (result.markMode.used); in side pots and where
// the Monte Carlo river's made-hand floor applied, a flags object at index 11 (index 10 null when Mark mode didn't).
function diagRow(cfg, vw, input, res) {
  // Tada mode's parts (v1.8.79) ride at index 10 too, under `tada`.
  const mu = res.markMode && res.markMode.used, tu = res.tadaMode && res.tadaMode.used;
  // The friend policy (input.policy) under `pol`, where it decided: [the usual pick's kind, its chips (bb), its equity, 1 if
  // the pick is a bet or raise the guard forbids (hero under half the pot by either model, and the usual pick bets less or
  // not at all), the option the guard took away]. No times here: the same run must give the same rows (selftest.js).
  // `vote`: 1 where FRIEND_POLICY.vote changes the pick or would, 2 where only its fewer folds (vote.behind) do.
  // `step`, where FRIEND_POLICY.step changes the pick or would: 1 first to act, 2 behind his check, 3 facing a bet.
  // `seat`, where the friend has his own level of betting by seat (FRIEND_POLICY.seat): the same three.
  const po = res.policy && res.policy.used ? res.policy : null, r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
  const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && (o.amount || 0) > (input.toCall || 0) + 1e-6);
  const low = po ? Math.min(res.equity ? res.equity.share : 1, po.main.eq == null ? 1 : po.main.eq) : 1;
  const pol = po ? [po.main.kind, Math.round((po.main.amount || 0) / cfg.bb * 10) / 10, r3(po.main.eq),
    low < 0.5 && up(res.best) && !(up(po.main) && (res.best.amount || 0) <= (po.main.amount || 0) + 1e-6) ? 1 : 0,
    po.guard ? po.guard.kind : 0] : null;
  const used = mu || tu || pol ? Object.assign({}, mu || {}, tu ? { tada: tu } : {}, pol ? { pol } : {}, po && po.vote ? { vote: po.vote.more ? 2 : 1 } : {}, po && po.step ? { step: input.toCall > 0 ? 3 : input.inPosition === false ? 1 : 2 } : {}, po && po.seat ? { seat: input.toCall > 0 ? 3 : input.inPosition === false ? 1 : 2 } : {}) : null;
  return [vw.street, input.toCall > 0 ? 1 : 0, res.best.kind, Math.round((res.best.amount || 0) / cfg.bb * 10) / 10, res.solver ? res.solver.kind : '',
    Math.round((res.best.ev || 0) / cfg.bb * 1000) / 1000, Math.round(vw.put / cfg.bb * 1000) / 1000, Math.round(vw.pot / cfg.bb * 1000) / 1000, vw.nOpp,
    res.equity ? Math.round(res.equity.share * 1000) / 1000 : null].concat(used ? [used] : res.sidePot || res.mcRiverFloor ? [null] : [])
    // Side pots (v1.8.66): { sp opponents all-in, able opponents who can act, mf 1 where the Monte Carlo river's made-hand
    // floor was in use }, at index 11.
    .concat(res.sidePot || res.mcRiverFloor ? [{ sp: res.sidePot ? res.sidePot.allin : 0, able: res.sidePot ? res.sidePot.able : vw.nOpp, mf: res.mcRiverFloor ? 1 : 0 }] : []);
}
// Env RIVERDUMP's line for a heads-up river decision facing a bet (null for any other decision).
function riverRow(cfg, name, d, rot, dl, vw, input, res) {
  if (!(vw.street === 5 && input.toCall > 0 && input.opponents.length === 1)) return null;
  return { v: name, d, rot, input, best: res.best && { kind: res.best.kind, amount: res.best.amount, ev: res.best.ev },
    ranked: (res.ranked || []).map((o) => ({ kind: o.kind, amount: o.amount, ev: o.ev, freq: o.freq })), solver: res.solver ? res.solver.kind || 'river' : null,
    eq: res.equity ? res.equity.share : null, hands: dl.hands, names: NAMES.slice(0, cfg.n) };
}
// Env TRUTHDUMP's line for a decision after the flop (null before it).
function truthRow(cfg, name, d, rot, dl, vw, input, res) {
  if (vw.street < 3) return null;
  return { v: name, d, rot, st: vw.street, toCall: input.toCall, pot: input.pot, bb: cfg.bb, stack: input.stack, ip: input.inPosition,
    opps: input.opponents.map((o) => ({ name: o.name, actions: o.actions, committed: o.committed, stack: o.stack })),
    best: res.best && { kind: res.best.kind, amount: res.best.amount, ev: res.best.ev }, solver: res.solver ? res.solver.kind : null,
    rl: res.riverLine || null, cl: res.checkLine || null,
    eq: res.equity ? res.equity.share : null, ranked: (res.ranked || []).map((o) => ({ kind: o.kind, amount: o.amount, ev: o.ev, foldP: o.foldP, ans: o.ans, ansRiver: o.ansRiver })),
    sc: (res.scenarios || []).map((s) => ({ kind: s.kind, amount: s.amount, ev: s.ev, fold: s.foldPct, eqc: s.equityWhenCalled, rr: s.reraisedPct })),
    hands: dl.hands, names: NAMES.slice(0, cfg.n), board: dl.boardAll.slice(0, vw.street), boardAll: dl.boardAll };
}

// A block's table before its first measured deal: the bots, every variant's hero (after the warm-up), the deals and
// the stacks. heroOpts: extra options for the solver heroes; tick: called before every warm-up hand (--fork's clock).
function blockSetup(cfg, block, heroOpts, tick) {
  const n = cfg.n, rots = cfg.dup ? n : 1;
  const specs = lineup(cfg, block);
  const isSolver = (s) => !!(cfg.solverBots && cfg.solverBots[s]);
  // --session: each seat's drift seed (the same in every variant), and one clock for every tracker and copy from the hand
  // number: a minute a hand, two hours between sessions (so a read that looks at session breaks sees them).
  const sess = cfg.session > 0 ? { k: 0 } : null;
  if (sess) heroOpts = Object.assign({}, heroOpts || {}, { clock: () => 1.7e12 + sess.k * 60000 + Math.floor(sess.k / cfg.session) * 7200000 });
  const shared = specs.map((s, j) => (isSolver(s) ? null : makeSeatBot(s, cfg.profiles, { session: cfg.session, seed: Math.floor(keyed(cfg.seed, block, 7919, j) * 4294967296) >>> 0 })));
  // Bots that change with time (exploiters.js switch, drift) get the hand number: warm-up hands, then each deal's
  // rotations (the same number in every variant).
  const onHand = (k) => { if (sess) sess.k = k; for (const b of shared) if (b && b.onHand) b.onHand(k); };
  // Solver opponents keep reads (of hero too), so each variant gets its own copy; they watch the table from their seat.
  const botSets = cfg.variants.map(() => specs.map((s, j) => (isSolver(s)
    ? solverAgent({ src: cfg.solverBots[s].src, iters: cfg.iters, riverIters: cfg.riverIters, budget: cfg.budget, blueprint: '' }) : shared[j])));
  const watchersOf = (set) => set.map((b, j) => (b.onEvent ? { seat: j + 1, onEvent: (ev, data, snapFn) => b.onEvent(ev, data, snapFn) } : null)).filter(Boolean);
  const heroes = []; for (const v of cfg.variants) heroes.push(makeHero(v, cfg, cfg.fork && cfg.forkShare && heroes.length ? Object.assign({}, heroOpts || {}, { share: heroes[0] }) : heroOpts));
  // --mark: the seats Mark's profile plays (seat j + 1 is account 'P' + (j + 1) in game.js) carry the Mark tag in each
  // hero's reads from the start of the block, as on the panel. Trackers without Mark mode ignore it.
  // --tada (v1.8.79): the same for Tada's profile, with the Tada tag.
  for (const [name, who] of [['mark', cfg.mark], ['tada', cfg.tada]]) {
    if (!who) continue;
    const ids = {};
    specs.forEach((s, j) => { if (s === 'home:' + who || String(s).endsWith('@home:' + who)) ids['P' + (j + 1)] = 1; }); // a tag time (truthy)
    if (Object.keys(ids).length) for (const h of heroes) if (h.tracker) h.tracker.db.profiles = Object.assign(h.tracker.db.profiles || {}, { [name]: { ids, by: 'hand', at: 0 } });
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
  const listeners = heroes.filter((h, vi) => h.onEvent && !h.shared && !cfg.variants[vi].cold).concat(warmHero.onEvent ? [warmHero] : []);
  if (cfg.warm > 0 && (listeners.length || allWatchers.length)) {
    for (let w = 0; w < cfg.warm; w++) {
      const dl = deal(block * 100000 + w, 0, 31337);
      onHand(w);
      if (tick) tick();
      playHand(Object.assign({ n, stacks: stacksFor(block * 100000 + w, 31337), sb: cfg.sb, bb: cfg.bb, seats: [warmHero].concat(botSets[0]), hero: 0, names: NAMES, uidBase: 1000, warm: true,
        emit: listeners.length ? (ev, data, snapFn) => { const s = snapFn(); for (const h of listeners) h.tracker.handle(ev, data, s); } : null,
        watchers: allWatchers }, dl));
    }
  }
  // Count the solver opponents' decisions from here on (the warm-up is not part of the result).
  for (const set of botSets) for (const b of set) if (b.stats) Object.assign(b.stats, { decisions: 0, errors: 0, ms: 0, solved: {} });
  return { n, rots, specs, onHand, botSets, watchersOf, heroes, stacksFor, deal, start: block * cfg.block, end: Math.min(cfg.hands, block * cfg.block + cfg.block) };
}

// Plays one block of deals for every variant. Deterministic in (seed, block).
function playBlock(cfg, block) {
  if (cfg.fork) return playBlockFork(cfg, block);
  if (cfg.oracle) return playBlockOracle(cfg, block);
  const { n, rots, specs, onHand, botSets, watchersOf, heroes, stacksFor, deal, start, end } = blockSetup(cfg, block);
  const out = [];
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
        // Each decision's row (diagRow above).
        if (diag && hero.tracker) hero.onDecision = (vw, input, res) => diag.push(diagRow(cfg, vw, input, res));
        // Env RIVERDUMP=<file>: every heads-up river decision of hero's facing a bet, with the solver input, its options,
        // every seat's hole cards and the hand's log afterwards (what the bettor did after hero's raise), one JSON line
        // each, for checking the river solver's raise and call EVs against the bots' real hands (test/sim/river-check.js).
        const rdump = process.env.RIVERDUMP && hero.tracker ? [] : null;
        if (rdump) {
          const prev = diag ? hero.onDecision : null;
          hero.onDecision = (vw, input, res) => {
            if (prev) prev(vw, input, res);
            const x = riverRow(cfg, v.name, d, rot, dl, vw, input, res);
            if (x) rdump.push(x);
          };
        }
        // Env TRUTHDUMP=<file>: every hero decision after the flop with every seat's real cards, for calibrating the reads'
        // equities against the bots' real hands (test/sim/truth.js). One JSON line per decision.
        const tdump = process.env.TRUTHDUMP && hero.tracker ? [] : null;
        if (tdump) {
          const prevT = hero.onDecision;
          hero.onDecision = (vw, input, res) => {
            if (prevT) prevT(vw, input, res);
            const x = truthRow(cfg, v.name, d, rot, dl, vw, input, res);
            if (x) tdump.push(x);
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

// --fork-hands: k deals of a forked hand with other cards for the bots still in it, drawn from what each can hold: its own
// policy's chance of everything it did up to the fork, by hand (game.js handWeights). Against one bot the draws are spread
// evenly over its hands ordered by strength (one uniform shift for all of them), against more each bot in turn draws given
// the cards the others hold. `forced`: the bots' actions up to the fork, by action number.
function otherHands(fork, seats, dl, k) {
  const forced = [], board = dl.boardAll.slice(0, fork.street), stay = dl.hands.filter((h, i) => !fork.live.includes(i)).flat().concat(board);
  for (let j = 0; j < fork.nAct; j++) forced.push(null);
  for (const r of fork.past) forced[r.nAct] = r.did;
  const W = {};
  for (const i of fork.live) {
    const L = handWeights(seats[i - 1], fork.past.filter((r) => r.i === i), new Set(stay));
    if (!L.some((x) => dl.hands[i].includes(x.a) && dl.hands[i].includes(x.b))) throw new Error('--fork-hands: the hand dealt is not among the hands that play this way');
    for (const x of L) x.s = fork.street ? bots.post([x.a, x.b], board).hp : bots.pfStrength([x.a, x.b]);
    W[i] = L.sort((x, y) => x.s - y.s || x.a - y.a || x.b - y.b);
  }
  const draw = (L, u) => { let z = 0; for (const x of L) z += x.w; let t = u * z; for (const x of L) { t -= x.w; if (t < 0) return [x.a, x.b]; } const x = L[L.length - 1]; return [x.a, x.b]; };
  const shift = keyed(dl.seed, 4111), hands = [];
  for (let r = 0; r < k; r++) {
    const H = dl.hands.map((h) => h.slice());
    for (const i of fork.live) {
      const held = new Set(fork.live.filter((j) => j !== i).flatMap((j) => H[j]));
      H[i] = draw(fork.live.length > 1 ? W[i].filter((x) => !held.has(x.a) && !held.has(x.b)) : W[i], fork.live.length > 1 ? keyed(dl.seed, 4111, r, i) : (r + shift) / k);
    }
    hands.push(H);
  }
  return { hands, forced };
}

// --fork: the same-reads A/B. One table history: A plays every hand, and B's tracker watches the same events, so both
// arms start every hand from reads of the same hands (each with its own read model). At each of A's decisions B's
// solver is asked too (same seed). While B picks what A picked, the hand is B's hand as well. At the first decision
// where B picks something else, the hand is played again for B from that point: a copy of B's agent as it stood at
// that decision (agent.clone()), the same cards, stacks and bot random numbers, A's actions up to there, B's pick, then
// the copy's solver for the rest of the hand. B's result for the hand is that replay's; with no such decision it is
// A's, exactly. The copy is dropped afterwards: B's tracker goes on from the hand as A played it.
//
// What it measures: B's decisions against A's from the same states and reads, hand by hand (the reads never drift
// apart, so every difference starts at a decision the change itself made). What it leaves out: what B's own play would
// have taught it over the following hands (other showdowns seen); the classic run has that, under the noise of two
// histories drifting apart. Same compute as the classic run (two solves a decision until a hand forks, then one each).
//
// cfg.forkCheck (--fork-check): also proves the copy on every hand: a copy of B taken at hero's first decision replays
// the hand and must decide exactly as B did at every decision up to the fork, and with no fork end with A's result and
// B's tracker state. Counted in the block's `fork` { hands, forked, checked, bad }.
const FORK_VERSION = 1;
// --fork-price's settings (rprice.js): hands of the bots (joint ones against several), cards a street from the flop (turns x rivers)
// and from the turn (cards), and the budgets of hero's later decisions (replyAt).
const PRICE = { members: 300, turns: 8, rivers: 2, cards: 48, ctl: false, reply: { iterations: 2000, turnIterations: 25 },
  // Turn cards by the pot at the fork (big blinds): the noise of a price grows with the pot.
  byPot: [[0, { turns: 3 }], [6, { turns: 4 }], [15, { turns: 5 }], [30, { turns: 7 }]] };
// --fork-spot. here: what hero sees at his first decision of a hand that is played. street: the one street B is asked on; a hand
// without a change stops at hero's first decision after it. Without a street B is asked at that first decision only (with `only`
// just where A's action passes it), and the hand stops there once both agree. ask: B is asked at every decision before the flop where this holds (v, A's agent), and a hand
// without a change stops at hero's first decision after the flop.
// Hero faces an all-in re-raise that puts 20bb or more at risk (engine.js DEEP_SHOVE; the depth is the raise-to capped by the biggest stack still in).
const facesJam = (v, A) => v.toCall > 0 && ((A.lastInput || {}).opponents || []).some((o) => {
  const s = o.sizes || {};
  return /^\dbet$/.test((o.actions || {}).pre || '') && s.preTo > 0 && s.preBehind != null && s.preBehind <= 0.1 * s.preTo && Math.min(s.preTo, s.preCover != null ? s.preCover : s.preTo) >= 20;
});
const SPOTS = {
  option: { here: (v) => v.street === 0 && v.raises === 0 && v.toCall === 0 && v.nOpp >= 2 },
  first: { here: (v) => v.street === 0 && v.raises === 0 && v.toCall > 0 && v.limpers === 0 && v.nOpp >= 2 },
  limp2: { here: (v) => v.n === 2 && v.street === 0 && v.raises === 0 && v.toCall === 0 && v.nOpp === 1 },
  open2: { here: (v) => v.n === 2 && v.street === 0 && v.raises === 0 && v.toCall > 0 && v.nOpp === 1, only: (a) => a.t === 'raise' },
  reraise: { here: (v) => v.street === 0 && v.raises === 1 && v.toCall > 0 && v.nOpp === 1, only: (a) => a.t === 'raise' },
  flop: { here: () => true, street: 3 },
  jam: { here: (v) => v.street === 0, ask: facesJam },
};
const STOP = new Error('the hand is over for --fork-spot');
// Hero's view at his first decision of a hand, or null when he never has one. Nobody watches the hand.
function firstView(hand) {
  let view = null;
  const look = { act(v) { view = v; throw STOP; } };
  try { playHand(Object.assign({}, hand, { warm: true, aivat: null, trace: null, emit: null, seats: [look].concat(hand.seats.slice(1)) })); } catch (e) { if (e !== STOP) throw e; }
  return view;
}
function playBlockFork(cfg, block) {
  if (cfg.variants.length !== 2 || cfg.variants.some((v) => v.agent !== 'solver')) throw new Error('--fork needs two solver variants (give a --b-* option)');
  if (cfg.solverBots && Object.keys(cfg.solverBots).length) throw new Error('--fork does not take solver opponents');
  if (cfg.forkShare) {
    const reads = (v) => { const x = v.solver || {}, p = x.policy; return JSON.stringify([v.src || null, !!v.cold, x.tiltFit, x.callWidth, x.raiseLink, x.raiseMix, x._decay, x._policyLists, p === false, (p && (p.file || p.params)) || null]); };
    if (reads(cfg.variants[0]) !== reads(cfg.variants[1]) || cfg.variants.some((v) => v.solver && (v.solver._noteAdvice || v.solver._forget))) throw new Error('--fork-share: the two arms do not read the table alike');
  }
  // One clock for every tracker and copy (a minute a hand), so a copy records the same times as the original.
  const clk = { t: 1.7e12 };
  const { n, rots, specs, onHand, botSets, heroes, stacksFor, deal, start, end } = blockSetup(cfg, block, { clock: () => clk.t }, () => { clk.t += 60000; });
  let A = heroes[0], B = heroes[1];
  const seats = botSets[0], rolls = Math.max(1, cfg.forkRollouts || 1), PX = cfg.forkPrice || null;
  if (PX && (rolls > 1 || cfg.forkCheck)) throw new Error('--fork-price goes without --fork-rollouts and --fork-check');
  if (cfg.forkFlops && (!PX || cfg.forkSpot !== 'flop')) throw new Error('--fork-flops goes with --fork-price and --fork-spot flop');
  const fk = { hands: 0, forked: 0, checked: 0, bad: 0, badAt: [], rolled: 0, rollVar: 0 };
  const here = cfg.forkSpot ? SPOTS[cfg.forkSpot] : null, warmed = here ? [A.snapshot(), B.shared ? null : B.snapshot()] : null;
  if (cfg.forkSpot && (!here || cfg.forkCheck || (cfg.forkSkip && !here.street) || (cfg.forkPost && here.street))) throw new Error('--fork-spot: one of ' + Object.keys(SPOTS).join(', ') + ', and not with --fork-check, before the flop not with a part in --fork-skip, on the flop not with post');
  // B's solver work in copies, added to its own counts at the end (and with --fork-spot, whose arms are copies too, A's).
  const extra = { decisions: 0, errors: 0, ms: 0, solved: {} }, ofA = { decisions: 0, errors: 0, ms: 0, solved: {} };
  const addStats = (st, to = extra) => { to.decisions += st.decisions; to.errors += st.errors; to.ms += st.ms; if (st.twins) fk.twins = (fk.twins || 0) + st.twins; for (const [k, c] of Object.entries(st.solved)) to.solved[k] = (to.solved[k] || 0) + c; };
  // What an agent's decisions leave behind in a hand: --diag rows, the dumps' lines, and an exact signature for the check.
  const collect = (agent, name, d, rot, dl) => {
    const c = { diag: [], sig: [], river: [], truth: [] };
    agent.onDecision = (vw, input, res) => {
      c.diag.push(diagRow(cfg, vw, input, res));
      c.sig.push([vw.street, vw.nAct, res.best.kind, res.best.amount || 0, res.best.ev || 0, res.equity ? res.equity.share : null]);
      if (process.env.RIVERDUMP) { const x = riverRow(cfg, name, d, rot, dl, vw, input, res); if (x) c.river.push(x); }
      if (process.env.TRUTHDUMP) { const x = truthRow(cfg, name, d, rot, dl, vw, input, res); if (x) c.truth.push(x); }
    };
    return c;
  };
  const writeDumps = (c, agent, res) => {
    if (!c.river.length && !c.truth.length) return;
    const hist = agent.tracker.db.history || [], last = hist[hist.length - 1];
    for (const x of c.river) { x.log = last ? last.log : null; x.board = last ? last.board : null; x.net = res.net; fs.appendFileSync(process.env.RIVERDUMP, JSON.stringify(x) + '\n'); }
    for (const x of c.truth) { x.net = res.net; x.log = last ? last.log : null; fs.appendFileSync(process.env.TRUTHDUMP, JSON.stringify(x) + '\n'); }
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const out = [];
  for (let d = start; d < end; d++) {
    const rec = { d };
    const rA = { net: 0, adj: 0, chance: 0, action: 0, rots: [] }, rB = { net: 0, adj: 0, chance: 0, action: 0, rots: [] };
    // The deal's B - A from the hands as dealt alone (what --fork-rollouts 1 would give), to see what the rollouts add.
    let d0 = 0;
    for (let rot = 0; rot < rots; rot++) {
      const dl = deal(d, rot, 1);
      onHand(cfg.warm + (d - start) * rots + rot);
      clk.t += 60000;
      const base = { n, stacks: stacksFor(d, 1), sb: cfg.sb, bb: cfg.bb, hero: 0, names: NAMES, uidBase: 1000 + rot * 100, aivat: PX && here ? null : cfg.aivat, parts: cfg.parts, flopinfo: cfg.flopinfo, watchers: [] };
      const row = (res, diag) => {
        const x = [classRank(dl.hands[0]), (n - dl.btn) % n, Math.round(res.adj / cfg.bb * 1000) / 1000, Math.round(res.net / cfg.bb * 1000) / 1000];
        if (cfg.diag) x.push(diag);
        if (cfg.parts) x.push(res.parts);
        if (cfg.flopinfo) x.push({ flop: res.flop || null });
        return x;
      };
      if (here) {
        const v = firstView(Object.assign({}, base, { seats: [null].concat(seats) }, dl));
        if (!v || !here.here(v)) { fk.hands++; for (const r of [rA, rB]) r.rots.push(row({ adj: 0, net: 0 }, [])); continue; }
        // Each spot is played by copies of the two arms as the warm-up left them.
        fk.spots = (fk.spots || 0) + 1;
        A = heroes[0].fromSnapshot(warmed[0]); B = heroes[1].fromSnapshot(warmed[1], heroes[1].shared ? A : null);
      }
      const trace = cfg.forkHands && rolls > 1 ? [] : null;
      const spot = (v) => [v.nAct, v.street, v.pot, v.toCall, v.stack];
      // One play of the hand. more: another flop for the same cards in hand (--fork-flops): { at: which one, known: hero's actions
      // before the flop, fut: { boardAll, reseed } }.
      const play = (A, B, more) => {
      const cA = collect(A, 'A', d, rot, dl), cB = collect(B, 'B', d, rot, dl);
      // A plays; B answers the same decisions until its pick differs. `prefix`: A's actions before that decision.
      const prefix = [], pre = [];
      let k = 0, fork = null, chk = null, seen = null;
      const seatA = { act(v) {
        if (more && v.street === 0) return more.known[k++];
        if (here && !fork && (here.street ? v.street > here.street : here.ask && v.street > 0)) throw STOP;
        const a = A.act(v), jam = here && here.ask && here.ask(v, A);
        if (jam) fk.asked = (fk.asked || 0) + 1;
        if (v.street === 0) pre.push(a);
        if (!fork) {
          let b = a;
          if ((cfg.forkPost && v.street > 0) || (here && here.street && v.street !== here.street) || (here && here.ask && !jam) || (here && here.only && !here.only(a)) || (cfg.forkSkip && A.last && !cfg.forkSkip.some((key) => (key === 'pre' ? v.street > 0 : key === 'vote' || key === 'step' ? A.last.policy && A.last.policy[key] : A.last[key] && A.last[key].used)))) { cB.diag.push(cA.diag[cA.diag.length - 1]); fk.skipped = (fk.skipped || 0) + 1; } else b = B.act(v);
          const st = { cur: v.cur, myBet: v.myBet, stack: v.stack, lastRaise: v.lastRaise, others: v.maxOppStack + v.myBet };
          const na = normalizeWith(st, a), nb = normalizeWith(st, b);
          if (na.t !== nb.t || na.add !== nb.add) {
            if (PX) { fork = { k, act: b, actA: a, na, nb, street: v.street }; k++; return a; }
            fork = { k, act: b, snap: B.snapshot(), spot: spot(v), street: v.street, nAct: v.nAct, foldB: nb.t === 'fold', live: v.liveSeats.filter((i) => i !== 0), past: trace ? trace.slice() : null };
            // --fork-rollouts: A's side of the fork is played again too (unless A folds: nothing left to play).
            if (rolls > 1 && na.t !== 'fold') { fork.actA = a; fork.snapA = A.snapshot(); }
          } else {
            if (here && !here.street && !here.ask) throw STOP;
            if (cfg.forkCheck && !chk) chk = { k, snap: B.snapshot(), from: cB.sig.length - 1, spot: spot(v) };
            prefix.push(a);
          }
        }
        k++;
        return a;
      } };
      let res = null;
      // --fork-price: both sides of the fork, right after A's decision. With --fork-spot the hand is over then.
      const pricer = PX ? Object.assign({}, PX, { at(v, price) {
        if (!fork || fork.priced) return;
        const t0 = Date.now(), at = PX.byPot ? PX.byPot.filter((x) => v.pot / cfg.bb >= x[0]).pop() : null, side = (agent, act) => {
          agent.replyBudget = PX.reply;
          const x = price([act.t === 'raise' ? { kind: v.toCall > 0 ? 'raise' : 'bet', amount: act.to - v.myBet } : { kind: act.t, amount: act.t === 'call' ? v.toCall : 0 }], (evs, vv) => agent.replyAt(evs, vv), at ? at[1] : null);
          if (!x) throw new Error('--fork-price: no range for the bots in deal ' + d + ' rotation ' + rot);
          return { v: x.opts[0].O / cfg.bb, solves: x.stat.solves, err: x.stat.err };
        };
        fork.priced = [side(A, fork.actA), side(B, fork.act)];
        const [a, b] = fork.priced, r3 = (x) => Math.round(x * 1000) / 1000;
        fk.forked++; fk.solves = (fk.solves || 0) + a.solves + b.solves; fk.errors = (fk.errors || 0) + a.err + b.err;
        // The deal, the rotation, the street, each side's action (chips added in big blinds) and price, and the time; which flop.
        (fk.priced || (fk.priced = [])).push([d, rot, fork.street, fork.na.t, r3((fork.na.add || 0) / cfg.bb), r3(a.v), fork.nb.t, r3((fork.nb.add || 0) / cfg.bb), r3(b.v), Date.now() - t0].concat(more ? more.at : []));
        if (here) throw STOP;
      } }) : null;
      const onFlop = cfg.forkFlops && !more ? { onFlop: (x) => { seen = x; } } : {};
      try { res = playHand(Object.assign({}, base, pricer ? { rprice: pricer } : {}, onFlop, { trace, seats: [seatA].concat(seats), emit: (ev, data, snapFn) => { A.onEvent(ev, data, snapFn); B.onEvent(ev, data, snapFn); } }, dl, more ? more.fut : {})); } catch (e) { if (e !== STOP) throw e; }
      A.onDecision = null; B.onDecision = null;
      return { cA, cB, prefix, pre, fork, chk, seen, res };
      };
      const first = play(A, B), { cA, cB, prefix, fork, chk } = first, resA = first.res, diff = (x) => (x.fork ? x.fork.priced[1].v - x.fork.priced[0].v : 0);
      fk.hands++;
      // --fork-flops: a hand with hero and one bot left when the flop comes gets K flops in all, K by what is in the middle (nothing
      // the flop decides): the same cards in hand and the same play before it, the board and the bots' later draws anew. Every one is a
      // fair draw, so the hand's B - A is their mean. Big pots, few and most of the noise, get many.
      let K = 1, sum = 0;
      if (first.seen && first.seen.live === 2) {
        for (const [from, many] of cfg.forkFlops) if (first.seen.pot / cfg.bb >= from) K = many;
        const dead = new Set(dl.hands.flat());
        for (let f = 1; f < K; f++) {
          const seedF = (Math.floor(keyed(dl.seed, f, 5101) * 4294967296)) >>> 0, A2 = heroes[0].fromSnapshot(warmed[0]), B2 = heroes[1].fromSnapshot(warmed[1], heroes[1].shared ? A2 : null);
          const x = play(A2, B2, { at: f, known: first.pre, fut: { boardAll: shuffled(seedF).filter((c) => !dead.has(c)).slice(0, 5), reseed: { at: first.seen.nAct, seed: seedF } } });
          addStats(A2.stats, ofA); addStats(B2.stats); fk.flops = (fk.flops || 0) + 1; sum += diff(x);
          // The hand's own rows are the flop it was dealt; the changed decision of another one goes here: deal, rotation, which flop, A's row, B's row.
          if (x.fork && cfg.diag) (fk.rows || (fk.rows = [])).push([d, rot, f, x.cA.diag[x.cA.diag.length - 1], x.cB.diag[x.cB.diag.length - 1]]);
        }
        if (K > 1) (fk.many || (fk.many = [])).push([d, rot, K]);
      }
      if (here) addStats(A.stats, ofA);
      // --fork-price: B - A of the hand is the difference of the two prices (A's own hand with its own result, as ever).
      if (PX && (fork || K > 1 || !here)) {
        const by = (diff(first) + sum) / K * cfg.bb, own = here || !resA ? { net: 0, adj: 0, chance: 0, action: 0 } : resA, other = Object.assign({}, own, { net: own.net + by, adj: own.adj + by });
        for (const [r, res, diag] of [[rA, own, cA.diag], [rB, other, cB.diag]]) {
          r.net += res.net / rots / cfg.bb; r.adj += res.adj / rots / cfg.bb; r.chance += res.chance / rots / cfg.bb; r.action += res.action / rots / cfg.bb;
          r.rots.push(row(res, diag));
        }
        if (here) addStats(B.stats);
        continue;
      }
      // --fork-spot, both arms of one mind: no difference, and the hand is not played on.
      if (here && !fork) { addStats(B.stats); rA.rots.push(row({ adj: 0, net: 0 }, cA.diag)); rB.rots.push(row({ adj: 0, net: 0 }, cB.diag)); continue; }
      // The hand again from decision `at.k` on a copy: A's actions before it, then `first` (B's pick) or the copy's own
      // pick, then the copy's solver. The copy has heard everything up to that decision, so it listens from there on.
      // (warm: the bots' BOT_DUMP lines stay those of the hand as A played it.)
      // fut (--fork-rollouts): another future from that decision on, { boardAll, reseed }.
      const replay = (at, first, name, fut, src) => {
        const C = (src || B).fromSnapshot(at.snap), c = fut ? { diag: [], sig: [], river: [], truth: [] } : collect(C, name, d, rot, dl);
        let j = 0, muted = true;
        const seat = { act(v) {
          if (j < at.k) return prefix[j++];
          if (j === at.k) {
            if (!same(spot(v), at.spot)) throw new Error('--fork: the replay of deal ' + d + ' rotation ' + rot + ' did not reach the same decision (' + JSON.stringify(spot(v)) + ' vs ' + JSON.stringify(at.spot) + ')');
            muted = false;
            j++;
            return first || C.act(v);
          }
          j++;
          return C.act(v);
        } };
        const res = playHand(Object.assign({}, base, { warm: true, seats: [seat].concat(seats), emit: (ev, data, snapFn) => { if (!muted) C.onEvent(ev, data, snapFn); } }, dl, fut || {}));
        C.onDecision = null;
        if (!src) addStats(C.stats);
        return { res, c, agent: C };
      };
      let resB = resA, diagB = cB.diag, fr = null, outA = resA, outB = resA;
      if (fork) {
        fk.forked++;
        fr = replay(fork, fork.act, 'B');
        resB = fr.res;
        diagB = cB.diag.concat(fr.c.diag);
        writeDumps(cB, fr.agent, resB); writeDumps(fr.c, fr.agent, resB);
        outB = resB;
        d0 += (resB.adj - resA.adj) / rots / cfg.bb;
        // --fork-rollouts K: each side of the fork K times in all, the hand as dealt and K - 1 other futures from the fork
        // (the board cards still to come dealt anew from the cards nobody holds, the bots' later draws from another
        // seed; the same futures for A and B). Every one is a fair draw of what follows the fork, so each side's
        // result for the hand is their average. A side that folds at the fork has nothing more to play.
        if (rolls > 1 && (fork.snapA || !fork.foldB)) {
          const la = [resA], lb = [resB], other = trace ? otherHands(fork, seats, dl, rolls - 1) : null;
          for (let r = 1; r < rolls; r++) {
            const seedR = (Math.floor(keyed(dl.seed, r, 4099) * 4294967296)) >>> 0;
            const hands = other ? other.hands[r - 1] : dl.hands;
            const kept = dl.boardAll.slice(0, fork.street), dead = new Set(hands.flat().concat(kept));
            const fut = { hands, boardAll: kept.concat(shuffled(seedR).filter((c) => !dead.has(c)).slice(0, 5 - fork.street)), reseed: { at: fork.nAct + 1, seed: seedR } };
            if (other) fut.forced = other.forced;
            la.push(fork.snapA ? replay({ k: fork.k, snap: fork.snapA, spot: fork.spot }, fork.actA, 'A', fut, A).res : resA);
            lb.push(fork.foldB ? resB : replay(fork, fork.act, 'B', fut).res);
          }
          const avg = (list, first) => { const o = Object.assign({}, first); for (const key of ['net', 'adj', 'chance', 'action']) o[key] = list.reduce((a, x) => a + x[key], 0) / list.length; return o; };
          outA = avg(la, resA); outB = avg(lb, resB);
          // How much of a forked hand's difference is the future's luck: the spread of B - A over its futures.
          const ds = la.map((x, i) => (lb[i].adj - x.adj) / cfg.bb), m = ds.reduce((a, b) => a + b, 0) / ds.length;
          fk.rolled++; fk.rollVar += ds.reduce((a, x) => a + (x - m) * (x - m), 0) / (ds.length - 1);
        }
      } else writeDumps(cB, B, resB);
      writeDumps(cA, A, resA);
      if (chk) {
        // The copy must repeat B's decisions from its first one to the fork (B's last answer), then, with a fork, the
        // fork's replay; without one, A's hand to the chip and B's tracker to the last count.
        fk.checked++;
        const cr = replay(chk, null, 'B');   // (the check runs on the hand as dealt)
        extra.decisions -= cr.agent.stats.decisions; extra.ms -= cr.agent.stats.ms; extra.errors -= cr.agent.stats.errors;
        for (const [key, c] of Object.entries(cr.agent.stats.solved)) extra.solved[key] -= c;
        const want = cB.sig.slice(chk.from).concat(fr ? fr.c.sig : []);
        let ok = same(cr.c.sig, want) && cr.res.net === resB.net && cr.res.adj === resB.adj;
        if (ok && !fork) ok = same(trackerData(cr.agent.tracker), trackerData(B.tracker));
        if (!ok) { fk.bad++; if (fk.badAt.length < 5) fk.badAt.push({ d, rot, fork: fork ? fork.k : null, from: chk.k, want: want.slice(0, 6), got: cr.c.sig.slice(0, 6), net: [cr.res.net, resB.net] }); }
      }
      for (const [r, res, diag] of [[rA, outA, cA.diag], [rB, outB, diagB]]) {
        r.net += res.net / rots / cfg.bb; r.adj += res.adj / rots / cfg.bb;
        r.chance += res.chance / rots / cfg.bb; r.action += res.action / rots / cfg.bb;
        r.rots.push(row(res, diag));
      }
      if (here) addStats(B.stats);
    }
    for (const r of [rA, rB]) for (const key of ['net', 'adj', 'chance', 'action']) r[key] = Math.round(r[key] * 1000) / 1000;
    rec.A = rA; rec.B = rB;
    if (rolls > 1) rec.d0 = Math.round(d0 * 1000) / 1000;
    out.push(rec);
  }
  if (!here) addStats(B.stats);
  if (!fk.badAt.length) delete fk.badAt;
  if (!cfg.forkCheck) { delete fk.checked; delete fk.bad; }
  if (rolls > 1) fk.rollVar = Math.round(fk.rollVar * 1000) / 1000; else { delete fk.rolled; delete fk.rollVar; }
  return { block, lineup: specs, deals: out, stats: [here ? ofA : A.stats, extra], oppStats: [{ decisions: 0, errors: 0 }, { decisions: 0, errors: 0 }], fork: fk };
}

// --oracle: the option map. One solver (A) plays every hand as in a plain run. At a sample of its decisions (a keyed
// draw by street, cfg.oracle) each of its top options (the solver's ranked list, its pick always among them,
// cfg.oracleOpts) is played out from that decision: a copy of the agent as it stood there (the same copy --fork uses),
// A's actions up to it, the option, then the copy's solver for the rest of the hand. Each option is played over the
// same cfg.oracleRollouts futures (the hand as dealt, then board cards to come dealt anew from the cards nobody holds and
// the bots' later draws from another seed, as --fork-rollouts does), so an option's value is its luck-corrected result
// averaged over those futures, and options compare pair by pair on the same futures.
//
// What it gives: for every sampled decision, what each option was worth against the bots' real play and cards, next to
// the EV the solver gave it. A fixed alternative (the runner-up, the next smaller bet, a check for a bet, ...) that
// beats the pick over many decisions of a kind is a leak with a size, found with no drift and no guess about its cause.
// It is a map of where to look, not a test: a change built on it still needs its own A/B.
// A fold's value does not depend on the future, so it is played once.
const ORACLE_VERSION = 2;   // 2: the fold rides along as an extra option when it is not among the top N
function playBlockOracle(cfg, block) {
  if (cfg.variants.length !== 1 || cfg.variants[0].agent !== 'solver') throw new Error('--oracle takes one solver variant (no --b-* option)');
  if (cfg.solverBots && Object.keys(cfg.solverBots).length) throw new Error('--oracle does not take solver opponents');
  const clk = { t: 1.7e12 };
  const { n, rots, specs, onHand, botSets, heroes, stacksFor, deal, start, end } = blockSetup(cfg, block, { clock: () => clk.t }, () => { clk.t += 60000; });
  const A = heroes[0], seats = botSets[0];
  const K = cfg.oracleRollouts, N = cfg.oracleOpts;
  // Preflop decisions facing a raise (more than a big blind to call) have their own rate (`raised`, else `pre`'s).
  const rateOf = (v) => (v.street >= 5 ? cfg.oracle.river : v.street === 4 ? cfg.oracle.turn : v.street === 3 ? cfg.oracle.flop
    : v.toCall > cfg.bb && cfg.oracle.raised != null ? cfg.oracle.raised : cfg.oracle.pre) || 0;
  // The copies' solver work, kept apart from A's own counts.
  const extra = { decisions: 0, errors: 0, ms: 0, solved: {} };
  const addStats = (st) => { extra.decisions += st.decisions; extra.errors += st.errors; extra.ms += st.ms; for (const [k, c] of Object.entries(st.solved)) extra.solved[k] = (extra.solved[k] || 0) + c; };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const spot = (v) => [v.nAct, v.street, v.pot, v.toCall, v.stack];
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const actOf = (v, o) => (o.kind === 'fold' ? { t: 'fold' } : o.kind === 'check' ? { t: 'check' } : o.kind === 'call' ? { t: 'call' } : { t: 'raise', to: v.myBet + o.amount });
  const out = [], rows = [];
  const chk = { checked: 0, bad: 0, badAt: [] };
  let hands = 0;
  for (let d = start; d < end; d++) {
    const rec = { d };
    const rA = { net: 0, adj: 0, chance: 0, action: 0, rots: [] };
    for (let rot = 0; rot < rots; rot++) {
      const dl = deal(d, rot, 1);
      onHand(cfg.warm + (d - start) * rots + rot);
      clk.t += 60000;
      const base = { n, stacks: stacksFor(d, 1), sb: cfg.sb, bb: cfg.bb, hero: 0, names: NAMES, uidBase: 1000 + rot * 100, aivat: cfg.aivat, parts: cfg.parts, flopinfo: cfg.flopinfo, watchers: [] };
      const diag = [], prefix = [], marks = [];
      let k = 0, last = null;
      A.onDecision = (vw, input, res) => { diag.push(diagRow(cfg, vw, input, res)); last = { input, res }; };
      const seatA = { act(v) {
        last = null;
        const a = A.act(v);
        // A sampled decision the solver made itself (not a fallback): its options as actions, one of each, the pick first
        // found by what the table would do with it.
        const rate = rateOf(v);
        if (last && keyed(dl.seed, k, 60013) < rate) {
          const st = { cur: v.cur, myBet: v.myBet, stack: v.stack, lastRaise: v.lastRaise, others: v.maxOppStack + v.myBet };
          const na = normalizeWith(st, a), opts = [];
          for (const o of last.res.ranked || []) {
            const act = actOf(v, o), nb = normalizeWith(st, act);
            if (opts.some((x) => x.n.t === nb.t && x.n.add === nb.add)) continue;
            opts.push({ act, n: nb, kind: o.kind, amt: r3((o.amount || 0) / cfg.bb), ev: r3((o.ev || 0) / cfg.bb), pick: nb.t === na.t && nb.add === na.add });
          }
          let pick = opts.findIndex((x) => x.pick);
          if (pick >= 0 && opts.length >= 2) {
            // The top N by the solver's order, the pick kept (in place of the last one if it sat lower).
            let list = opts.slice(0, N);
            if (pick >= N) { list[N - 1] = opts[pick]; pick = N - 1; }
            // The fold rides along when it is not among them: it is played once and anchors the EVs facing a bet, and
            // without it strong hands (whose fold ranks below every raise size) would have no anchor.
            const fo = opts.find((x) => x.n.t === 'fold');
            if (fo && !list.includes(fo)) list = list.concat([fo]);
            marks.push({ k, snap: A.snapshot(), spot: spot(v), street: v.street, nAct: v.nAct, opts: list, pick,
              row: { d, rot, k, w: Math.round(1000 / rate) / 1000, st: v.street, toCall: r3(last.input.toCall / cfg.bb), pot: r3(v.pot / cfg.bb), put: r3(v.put / cfg.bb), stack: r3(v.stack / cfg.bb), nOpp: v.nOpp,
                ip: last.input.inPosition ? 1 : 0, eq: last.res.equity ? r3(last.res.equity.share) : null, solver: last.res.solver ? last.res.solver.kind || 'river' : '',
                cls: classRank(dl.hands[0]), pos: (n - dl.btn) % n,
                // Who is still in (the lineup's bots, by seat), whether hero raised last before the flop, who made the last
                // bet or raise of the street before (1 hero, 2 someone else, 0 nobody), and how many players act after him
                // on this street.
                opp: (v.liveSeats || []).filter((j) => j !== 0).map((j) => String(specs[j - 1] || '').replace(/^.*home:/, '')).join(','),
                pfa: v.pfAgg === 0 ? 1 : 0, la: v.prevAgg === 0 ? 1 : v.prevAgg > 0 ? 2 : 0, behind: v.behind } });
          }
        }
        prefix.push(a); k++;
        return a;
      } };
      const resA = playHand(Object.assign({}, base, { seats: [seatA].concat(seats), emit: (ev, data, snapFn) => A.onEvent(ev, data, snapFn) }, dl));
      A.onDecision = null;
      hands++;
      // The hand again from decision m.k on a copy of A as it stood there: A's actions before it, the option, then the
      // copy's solver. fut: another future from that decision on ({ boardAll, reseed }), null for the hand as dealt.
      const replay = (m, first, fut) => {
        const C = A.fromSnapshot(m.snap);
        let j = 0, muted = true;
        const seat = { act(v) {
          if (j < m.k) return prefix[j++];
          if (j === m.k) {
            if (!same(spot(v), m.spot)) throw new Error('--oracle: the replay of deal ' + d + ' rotation ' + rot + ' did not reach the same decision (' + JSON.stringify(spot(v)) + ' vs ' + JSON.stringify(m.spot) + ')');
            muted = false; j++;
            return first;
          }
          j++;
          return C.act(v);
        } };
        const res = playHand(Object.assign({}, base, { warm: true, seats: [seat].concat(seats), emit: (ev, data, snapFn) => { if (!muted) C.onEvent(ev, data, snapFn); } }, dl, fut || {}));
        addStats(C.stats);
        return res;
      };
      for (const m of marks) {
        const vals = m.opts.map(() => []);
        let foldRes = null;
        // On the river an option that ends the hand's betting (a call or a check with nobody left to act: res.acts is
        // the hand's number of actions) leaves nothing to chance, so it is played once.
        const done = m.opts.map(() => null);
        for (let r = 0; r < K; r++) {
          let fut = null;
          if (r > 0) {
            const seedR = (Math.floor(keyed(dl.seed, r, 4099) * 4294967296)) >>> 0;
            const kept = dl.boardAll.slice(0, m.street), dead = new Set(dl.hands.flat().concat(kept));
            fut = { boardAll: kept.concat(shuffled(seedR).filter((c) => !dead.has(c)).slice(0, 5 - m.street)), reseed: { at: m.nAct + 1, seed: seedR } };
          }
          m.opts.forEach((o, oi) => {
            let res;
            if (o.n.t === 'fold' && !cfg.oracleCheck) res = foldRes || (foldRes = oi === m.pick ? resA : replay(m, o.act, null));
            else if (done[oi] && !cfg.oracleCheck) res = done[oi];
            else if (r === 0 && oi === m.pick && !cfg.oracleCheck) res = resA;
            else res = replay(m, o.act, fut);
            if (m.street >= 5 && res.acts === m.nAct + 1) {
              if (cfg.oracleCheck && done[oi] && !(done[oi].net === res.net && done[oi].adj === res.adj)) { chk.bad++; if (chk.badAt.length < 5) chk.badAt.push({ d, rot, k: m.k, closed: [done[oi].adj, res.adj] }); }
              done[oi] = done[oi] || res;
            }
            // --oracle-check: the pick replayed on the hand as dealt must be A's hand to the chip, and a fold must be
            // worth the same in every future.
            if (cfg.oracleCheck) {
              chk.checked++;
              if (r === 0 && oi === m.pick && !(res.net === resA.net && res.adj === resA.adj)) { chk.bad++; if (chk.badAt.length < 5) chk.badAt.push({ d, rot, k: m.k, net: [res.net, resA.net], adj: [res.adj, resA.adj] }); }
              if (o.n.t === 'fold') { if (foldRes && !(foldRes.net === res.net && foldRes.adj === res.adj)) { chk.bad++; if (chk.badAt.length < 5) chk.badAt.push({ d, rot, k: m.k, fold: [foldRes.adj, res.adj] }); } foldRes = foldRes || res; }
            }
            vals[oi].push(Math.round(res.adj / cfg.bb * 100) / 100);
          });
        }
        rows.push(Object.assign(m.row, { pick: m.pick, opts: m.opts.map((o, oi) => ({ kind: o.kind, amt: o.amt, ev: o.ev, v: vals[oi] })) }));
      }
      rA.net += resA.net / rots / cfg.bb; rA.adj += resA.adj / rots / cfg.bb;
      rA.chance += resA.chance / rots / cfg.bb; rA.action += resA.action / rots / cfg.bb;
      const rot3 = [classRank(dl.hands[0]), (n - dl.btn) % n, Math.round(resA.adj / cfg.bb * 1000) / 1000, Math.round(resA.net / cfg.bb * 1000) / 1000];
      if (cfg.diag) rot3.push(diag);
      rA.rots.push(rot3);
    }
    for (const key of ['net', 'adj', 'chance', 'action']) rA[key] = Math.round(rA[key] * 1000) / 1000;
    rec.A = rA;
    out.push(rec);
  }
  return { block, lineup: specs, deals: out, stats: [A.stats], oppStats: [{ decisions: 0, errors: 0 }], oracle: Object.assign({ hands, rates: cfg.oracle, rollouts: K, rows, copies: extra }, cfg.oracleCheck ? { check: chk } : {}) };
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
  // --fork: the same-reads A/B. hands: hands A played; forked: hands B played differently (replayed for B from the
  // first decision where its pick differed); with --fork-check, checked / bad: copies proved against the original.
  if (cfg.fork) {
    const f = Object.assign({ sameReads: true }, cfg.forkSpot ? { spot: cfg.forkSpot } : {}, { hands: 0, forked: 0 });
    for (const b of results) for (const [key, x] of Object.entries(b.fork || {})) { if (typeof x === 'number') f[key] = (f[key] || 0) + x; else if (Array.isArray(x)) f[key] = (f[key] || []).concat(x).slice(0, 5); }
    for (const k of ['priced', 'rows', 'many']) delete f[k];   // --fork-price: every fork's prices are in the blocks file
    // --fork-rollouts: the same deals' difference from the hands as dealt alone, and the spread of a forked hand's
    // B - A over its futures (bb, SD), next to the spread between forked hands that no rollout removes.
    if (cfg.forkRollouts > 1) {
      f.rollouts = cfg.forkRollouts;
      const one = meanSe(deals.map((x) => x.d0 || 0));
      f.asDealt = { aivatBB100: r1(one.mean * 100), aivatSE100: r1(one.se * 100) };
      if (f.rolled) f.futureSD = Math.round(Math.sqrt(f.rollVar / f.rolled) * 100) / 100;
      delete f.rollVar;
    }
    sum.fork = f;
  }
  // --oracle: how many decisions got the option map (the rows are in the blocks file; node test/sim/oracle.js).
  if (cfg.oracle) {
    const rows = results.flatMap((b) => (b.oracle ? b.oracle.rows : []));
    const by = {}; for (const r of rows) { const k = r.st >= 5 ? 'river' : r.st === 4 ? 'turn' : r.st === 3 ? 'flop' : 'pre'; by[k] = (by[k] || 0) + 1; }
    sum.oracle = { rates: cfg.oracle, rollouts: cfg.oracleRollouts, opts: cfg.oracleOpts, hands: results.reduce((a, b) => a + (b.oracle ? b.oracle.hands : 0), 0), decisions: rows.length, byStreet: by,
      copyDecisions: results.reduce((a, b) => a + (b.oracle ? b.oracle.copies.decisions : 0), 0) };
    // --oracle-check: replays proved (the pick on the hand as dealt is A's hand; a fold is worth the same in every future).
    if (cfg.oracleCheck) {
      sum.oracle.checked = results.reduce((a, b) => a + (b.oracle && b.oracle.check ? b.oracle.check.checked : 0), 0);
      sum.oracle.bad = results.reduce((a, b) => a + (b.oracle && b.oracle.check ? b.oracle.check.bad : 0), 0);
      const at = results.flatMap((b) => (b.oracle && b.oracle.check ? b.oracle.check.badAt : [])).slice(0, 5);
      if (at.length) sum.oracle.badAt = at;
    }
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
  if (cfg.tada) k.push({ tada: cfg.tada });
  if (cfg.session) k.push({ session: cfg.session, drift: crypto.createHash('sha1').update(fs.readFileSync(path.join(__dirname, 'exploiters.js'))).update(fs.readFileSync(path.join(__dirname, 'bots.js'))).digest('hex').slice(0, 12) });
  if (cfg.fork) k.push(Object.assign({ fork: FORK_VERSION, check: cfg.forkCheck, rollouts: cfg.forkRollouts }, cfg.forkPrice ? { price: cfg.forkPrice } : {}, cfg.forkFlops ? { flops: cfg.forkFlops } : {}, cfg.forkHands ? { hands: 1 } : {}, cfg.forkSkip ? { skip: cfg.forkSkip } : {}, cfg.forkPost ? { post: 1 } : {}, cfg.forkShare ? { share: 1 } : {}, cfg.forkSpot ? { spot: cfg.forkSpot } : {}));
  if (cfg.oracle) k.push({ oracle: ORACLE_VERSION, rates: cfg.oracle, rollouts: cfg.oracleRollouts, opts: cfg.oracleOpts, check: cfg.oracleCheck });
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
