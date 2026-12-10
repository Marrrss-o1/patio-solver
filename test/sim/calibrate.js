// Fits home-bot parameters so simulated friends play like the real ones in the hand logs.
//
//   node test/sim/calibrate.js <export.json> [more.json ...] [--rounds 14] [--hands 8000] [--players 4]
//        [--min-hands 15] [--out test/sim/profiles.json] [--names names.json] [--fixed '{"sizeTell":-0.6}']
//        [--workers 4] [--init <profiles of the same logs>] [--fit-raised] [--fit-husize] [--fit-betw] [--fit-pot]
//        [--only <name>] [--from <ISO time>]
//
// --only <name> (Mark mode, v1.8.56): one player's bot from that player's hands alone. Only that name is profiled, so
// `pool` is the same player and every pooled fit (sizing, calling softness, fold by size, ...) comes from their own
// hands too; f1 and pool sit at the table with the hero bot (use --players 3). --from keeps hands from that time on.
// Each friend with enough hands becomes a profile f1, f2, ... (most hands first) plus `pool` (everyone together).
// Targets are the friend's numbers from profile.js, shrunk toward the pool by sample size. The bots then play
// 4-handed tables (a baseline player in the fourth seat, rotating lineups) and every round each parameter moves
// toward its target, measured with the same profile.js code. Names stay out of the repo (it is public):
// --names writes the id -> name mapping to a separate file.
'use strict';
const fs = require('fs');
const path = require('path');
const os = require('os');
const { Worker, isMainThread, parentPort, workerData } = require('worker_threads');
const prof = require('./profile.js');
const bots = require('./bots.js');
const { playHand, shuffled, keyed } = require('./game.js');

// One block of 100 hands with these parameters (a lineup per block; the pool bot fills in too).
function playBlock(params, ids, round, blk, NP, BB, STACK) {
  const hero = params.hero ? bots.homeBot(params.hero) : bots.baseline();
  const opp = ids.filter((x) => x !== 'hero');
  const order = opp.map((id, i) => [keyed(round, blk, i, 99), id]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  const line = order.slice(0, NP - 1);
  const seats = [hero].concat(line.map((id) => bots.homeBot(params[id])));
  const nm = [params.hero ? 'hero' : 'Hero'].concat(line);
  const out = [];
  for (let h = 0; h < 100; h++) {
    const d = blk * 100 + h;
    const deck = shuffled((round * 7919 + d * 104729) >>> 0);
    const hands = []; for (let i = 0; i < NP; i++) hands.push([deck[2 * i], deck[2 * i + 1]]);
    const res = playHand({ n: NP, btn: d % NP, hands, boardAll: deck.slice(2 * NP, 2 * NP + 5), stacks: new Array(NP).fill(STACK), sb: BB / 2, bb: BB,
      seats, hero: 0, names: nm, seed: (round * 1000003 + d) >>> 0, log: true });
    out.push(res.entry);
  }
  return out;
}
// --workers n: blocks are played on n threads (the hands are the same as on one).
if (!isMainThread) {
  parentPort.on('message', (m) => {
    const out = [];
    for (const blk of m.blocks) out.push(...playBlock(m.params, m.ids, m.round, blk, m.NP, m.BB, m.STACK));
    parentPort.postMessage(out);
  });
  return;
}

const args = process.argv.slice(2);
const opt = (k, d) => (args.includes('--' + k) ? args[args.indexOf('--' + k) + 1] : d);
const files = args.filter((a, i) => !a.startsWith('--') && !(args[i - 1] || '').startsWith('--'));
const ROUNDS = +opt('rounds', 14), HANDS = +opt('hands', 8000), NP = +opt('players', 4), MIN_HANDS = +opt('min-hands', 15);
const OUT = opt('out', path.join(__dirname, 'profiles.json'));
const NAMES_OUT = opt('names', null);
// --fixed '{"sizeTell":-0.6}': friend parameters held at these values (not fitted), e.g. sizeTell from the shown bets.
const FIXED = JSON.parse(opt('fixed', '{}'));
// --fixed-by <file.json> (v17r): parameters held per player, { name | 'pool': {...} }, on top of --fixed (e.g. sbPlay, the
// small blind's play in unraised pots, from each player's own hands).
const FIXED_BY = opt('fixed-by', null) ? JSON.parse(fs.readFileSync(opt('fixed-by', null), 'utf8')) : {};
const BB = 2, STACK = 300;

// ---------- targets ----------
// Exports overlap (each holds the last 150 hands), so hands are taken once by their time stamp.
const seenT = new Set();
// Hands in test/exclude-hands.json (deliberate chip dumps, sessions not played for real) and hands an export marks
// `excluded` are left out, as in loadHands.
const DROP = require('../merge-logs.js').excluder();
const FROM = opt('from', null) ? Date.parse(opt('from', null)) : null;
const ONLY = opt('only', null);
const entries = files.flatMap((f) => JSON.parse(fs.readFileSync(f, 'utf8'))).filter((h) => (h.t == null || !seenT.has(h.t)) && (seenT.add(h.t), true))
  .filter((h) => !DROP(h)).filter((h) => FROM == null || (h.t != null && h.t >= FROM));
const tallies = prof.profileEntries(entries);
if (ONLY) for (const k of Object.keys(tallies)) if (k !== ONLY) delete tallies[k];
const names = Object.keys(tallies).filter((n) => tallies[n].hands >= MIN_HANDS).sort((a, b) => tallies[b].hands - tallies[a].hands);
const pool = prof.summarize(prof.mergeTallies(Object.values(tallies)));
const real = {};
for (const n of names) real[n] = prof.summarize(tallies[n]);

// Stats the calibration matches: [key, getter, sample-size getter, prior (for the pool), shrink K]
const STATS = [
  ['vpip', (s) => s.vpip, (s) => s.hands, null, 15],
  ['pfr', (s) => s.pfr, (s) => s.hands, null, 15],
  ['vsOpenFold', (s) => s.vsOpenFold, (s) => s.vsOpenN, 0.4, 10],
  ['vsOpen3b', (s) => s.vsOpen3b, (s) => s.vsOpenN, 0.12, 10],
  ['callBig', (s) => s.callBig, (s) => s.callBigN, 0.45, 10],
  ['openSize', (s) => s.openSize, (s) => s.unopenedN * (s.openRaise || 0), 4, 6],
  ['openShove', (s) => s.openShove, (s) => s.openShoveN, 0.02, 8],
  ['limpFold', (s) => s.limpFold, (s) => s.limpFaceN, 0.4, 10],
  ['vs3bFold', (s) => s.vs3bFold, (s) => s.vs3bN, 0.3, 10],
  ['betPct', (s) => s.betPct, (s) => s.betPctN, 0.5, 8],
];
for (const st of ['flop', 'turn', 'river']) {
  STATS.push([st + 'Bet', (s) => s.st[st].betFreq, (s) => s.st[st].u, null, 20]);
  STATS.push([st + 'Fold', (s) => s.st[st].foldToBet, (s) => s.st[st].f, null, 20]);
  STATS.push([st + 'Raise', (s) => s.st[st].raiseFreq, (s) => s.st[st].f, null, 20]);
}
// The pool's own numbers, shrunk toward a prior where the pool is thin.
const poolT = {};
for (const [k, get, nOf, prior, K] of STATS) {
  const x = get(pool), n = nOf(pool) || 0;
  poolT[k] = x == null ? prior : prior == null ? x : (n * x + K * prior) / (n + K);
}
// Shove-opening is one or two players' habit, not the table's: for players without their own numbers it
// comes from the average friend (each shrunk toward the prior), not from everyone's opens lumped together.
{
  const [k, get, nOf, prior, K] = STATS.find((x) => x[0] === 'openShove');
  const per = names.map((nm) => real[nm]).filter((s) => nOf(s) > 0).map((s) => (nOf(s) * get(s) + K * prior) / (nOf(s) + K));
  if (per.length) poolT[k] = per.reduce((a, b) => a + b, 0) / per.length;
}
function targetsFor(s) {
  const t = {};
  for (const [k, get, nOf, , K] of STATS) {
    const x = s ? get(s) : null, n = s ? nOf(s) || 0 : 0;
    t[k] = x == null || !n ? poolT[k] : (n * x + K * poolT[k]) / (n + K);
  }
  return t;
}
const ids = names.map((_, i) => 'f' + (i + 1)).concat(['pool']);
const fixedBy = (id) => clone(FIXED_BY[id === 'pool' ? 'pool' : names[ids.indexOf(id)]] || {});
const targets = {};
names.forEach((n, i) => { targets[ids[i]] = targetsFor(real[n]); });
targets.pool = Object.assign({}, poolT);
// The hero (Marwin following the advice) is calibrated too and sits in the fourth seat, so the
// friends face bets about as often as they did at the real table.
const heroTallies = prof.profileEntries(entries, { includeHero: true });
// Hero's screen name changes between sessions: pool every name hero played under.
const heroNames = [...new Set(entries.flatMap((h) => h.players.filter((p) => p.hero).map((p) => p.name)))];
if (heroNames.some((n) => heroTallies[n])) {
  real.__hero = prof.summarize(prof.mergeTallies(heroNames.filter((n) => heroTallies[n]).map((n) => heroTallies[n])));
  ids.push('hero');
  targets.hero = targetsFor(real.__hero);
}

// How much more often they fold to bigger bets, pooled over friends (too few spots each): fold share facing a bet of
// 45% pot or more minus facing a smaller one. Real friends: about 0.36 below 45% pot, 0.65 above.
const foldGap = (s) => {
  const big = s.vs.medium.n + s.vs.large.n;
  if (!s.vs.small.n || !big) return null;
  return (s.vs.medium.fold * s.vs.medium.n + s.vs.large.fold * s.vs.large.n) / big - s.vs.small.fold;
};
const SIZE_GAP = foldGap(pool);
// v8 (--fit-husize): heads-up first answers to bets of 50-110% pot minus 25-50% pot set callHuLog, pooled.
const huGap = (s) => (s.huAnsSN && s.huAnsLN ? s.huAnsLFold - s.huAnsSFold : null);
const FIT_HU = args.includes('--fit-husize');
const HU_GAP = huGap(pool);
// v8 (--fit-pot): answers to 25-110% pot bets in pots of 20bb+ minus pots under 10bb set potCall, pooled.
const potGap = (s) => (s.potSN && s.potLN ? s.potLFold - s.potSFold : null);
const FIT_POT = args.includes('--fit-pot');
const POT_GAP = potGap(pool);
// v8 (--fit-betw): how strong river bettors are at showdown sets the softness of betting (w), pooled.
const FIT_BW = args.includes('--fit-betw');
// Sizing, pooled over friends (too few raises each): re-raise and postflop raise mix (min-raise / all-in / bigger,
// and how big the bigger ones are), min-bets and the spread of bet sizes. Real friends: about 4 in 5 re-raises are
// min-raises, postflop raises are a little over half min-raises with some all-ins, and bet sizes shrink as the pot grows
// (about pot-size bets in pots under 6bb, a fifth of the pot above 25bb; log-sd about 0.64 around that).
const shrink = (x, n, prior, K) => (x == null || !n ? prior : (n * x + K * prior) / (n + K));
const SIZING = [
  // [stat, param, prior, K, step, lo, hi, mode]
  ['rrMinShare', 'rrMin', 0.5, 8, 1, 0.05, 0.98],
  ['rrShoveShare', 'rrShove', 0.03, 8, 0.8, 0, 0.5],
  ['raiseMinShare', 'raiseMin', 0.3, 8, 1, 0, 0.9],
  ['raiseShoveShare', 'raiseShove', 0.05, 8, 0.8, 0, 0.5],
  ['raiseOtherRatio', 'raiseX', 3, 4, 0.7, 2, 8, 'ratio'],
  ['minBetShare', 'minBet', 0.1, 8, 0.9, 0, 0.5],
  ['betSizeSlope', 'potSlope', -0.3, 8, 0.8, -1.2, 0.3],
  ['betSizeResid', 'sizeSd', 0.6, 8, 0.8, 0.1, 1.2],
  // Raised after betting on the same street: friends re-raise 3 of 21 (the bots, before this was fitted, 26%).
  ['vsRaiseRe', 'reRaise', 0.2, 8, 3, 0.1, 1.5],
  // ... and fold: friends 19% (all logs to 4 Nov), the v7 bots 33% (not fitted before v8; --fit-raised turns it on).
  ...(args.includes('--fit-raised') ? [['vsRaiseFold', 'raisedCut', 0.25, 8, 1, -0.4, 0.4]] : []),
  // Answering a first bet multiway (25-110% pot): friends answer a bet nobody has called about as heads-up and fold
  // more once someone has called; the bots with one shift per opponent did the opposite.
  ['mwFirstFold', 'callMw', 0.55, 4, 1, -0.3, 0.4, null, 0],
  ['mwLastFoldedFold', 'callMw', 0.55, 4, 1, -0.3, 0.4, null, 1],
  ['mwLastStayedFold', 'callMw', 0.55, 4, 1, -0.3, 0.4, null, 2],
  // Heads-up first answers to the same bets (friends 52%, n 61; bots fitted without this, 63%).
  ['huAnsFold', 'callHu', 0.55, 4, 1, -0.4, 0.4],
  // Checked to on the turn / river after calling the street before, or after betting it (log-odds shifts; a checked
  // street has none, and each friend's own value threshold keeps their overall betting rate): friends who called
  // lead the turn 10% (n 68) and the river 26% (57); the bots before this was fitted, 25% and 49%.
  ['openCalledTurn', 'lineBet', 0.15, 8, 1, -6, 2, 'logit', 0],
  ['openAggrTurn', 'lineBet', 0.45, 8, 1, -6, 2, 'logit', 1],
  ['openCalledRiver', 'lineBet', 0.3, 8, 1, -6, 2, 'logit', 2],
  ['openAggrRiver', 'lineBet', 0.5, 8, 1, -6, 2, 'logit', 3],
];
const sizingN = { rrMinShare: 'rrN', rrShoveShare: 'rrN', raiseMinShare: 'raiseN', raiseShoveShare: 'raiseN', raiseOtherRatio: 'raiseN', minBetShare: 'betN', betSizeSlope: 'betLogN', betSizeResid: 'betLogN', vsRaiseRe: 'vsRaiseN', vsRaiseFold: 'vsRaiseN', mwFirstFold: 'mwFirstN', mwLastFoldedFold: 'mwLastFoldedN', mwLastStayedFold: 'mwLastStayedN', huAnsFold: 'huAnsN', openCalledTurn: 'openCalledTurnN', openAggrTurn: 'openAggrTurnN', openCalledRiver: 'openCalledRiverN', openAggrRiver: 'openAggrRiverN' };
const SIZING_T = {};
for (const [k, , prior, K] of SIZING) SIZING_T[k] = shrink(pool[k], pool[sizingN[k]], prior, K);
// River callers' strength at showdown, pooled over friends (shrunk toward the old bots' 0.76).
const SD_CALL = pool.sdRiverCall == null ? null : (pool.sdRiverCallN * pool.sdRiverCall + 10 * 0.76) / (pool.sdRiverCallN + 10);
// River bettors' strength at showdown, pooled (shrunk toward the v7 bots' 0.79), for --fit-betw.
const SD_BET = pool.sdRiverBet == null ? null : (pool.sdRiverBetN * pool.sdRiverBet + 10 * 0.79) / (pool.sdRiverBetN + 10);

// ---------- parameters ----------
const clone = (o) => JSON.parse(JSON.stringify(o));
const params = {};
for (const id of ids) {
  const t = targets[id];
  const p = clone(bots.HOME_DEFAULT);
  p.vpip = t.vpip; p.pfr = t.pfr; p.cont = 1 - t.vsOpenFold; p.threeBet = t.vsOpen3b; p.callBig = t.callBig;
  p.openBB = t.openSize; p.betSize = t.betPct; p.openShove = t.openShove;
  if (id !== 'hero') { p.callMw = [0, 0, 0]; p.lineBet = [0, 0, 0, 0]; p.callHu = 0; Object.assign(p, FIXED, fixedBy(id)); }
  params[id] = p;
}
// --init <profiles.json>: start from a fit of the same logs (same ids), with the small steps of a late round.
const INIT = opt('init', null);
if (INIT) {
  const init = JSON.parse(fs.readFileSync(INIT, 'utf8'));
  for (const id of ids) if (init[id]) params[id] = Object.assign(clone(bots.HOME_DEFAULT), init[id].params, id !== 'hero' ? Object.assign({}, FIXED, fixedBy(id)) : {});
}
// [stat, param, index or null, direction, step, lo, hi, mode]
const CTRL = [
  ['vpip', 'vpip', null, 1, 0.9, 0.08, 0.97],
  ['pfr', 'pfr', null, 1, 0.9, 0.01, 0.6],
  ['vsOpenFold', 'cont', null, -1, 0.8, 0.05, 0.97],
  ['vsOpen3b', 'threeBet', null, 1, 0.8, 0.005, 0.5],
  ['callBig', 'callBig', null, 1, 0.6, 0.05, 1.5], // above 1 (v17r): the cliff and the (8bb / call)^0.25 fade keep 20-35bb calls under it
  ['openSize', 'openBB', null, 1, 0.7, 2, 10, 'ratio'],
  ['openShove', 'openShove', null, 1, 0.8, 0, 0.8],
  ['limpFold', 'limpCont', null, -1, 0.9, 0.1, 1.5],
  ['vs3bFold', 'cont3b', null, -1, 0.5, -0.3, 0.6],
  ['betPct', 'betSize', null, 1, 0.7, 0.15, 1.2, 'ratio'],
];
['flop', 'turn', 'river'].forEach((st, i) => {
  CTRL.push([st + 'Bet', 'val', i, -1, 0.7, 0.15, 0.995]);
  CTRL.push([st + 'Fold', 'call', i, 1, 0.7, 0.05, 0.97]);
  CTRL.push([st + 'Raise', 'raise', i, -1, 0.5, 0.4, 0.999]);
});

// ---------- simulate and measure ----------
const WORKERS = Math.max(1, +opt('workers', 1));
const workers = WORKERS > 1 ? Array.from({ length: WORKERS }, () => new Worker(__filename)) : null;
async function measure(round) {
  const nBlk = Math.ceil(HANDS / 100);
  let entriesSim = [];
  if (!workers) for (let blk = 0; blk < nBlk; blk++) entriesSim.push(...playBlock(params, ids, round, blk, NP, BB, STACK));
  else {
    const parts = await Promise.all(workers.map((w, i) => new Promise((res) => {
      w.once('message', res);
      w.postMessage({ params, ids, round, NP, BB, STACK, blocks: Array.from({ length: nBlk }, (_, b) => b).filter((b) => b % WORKERS === i) });
    })));
    // Back in block order, as on one thread.
    const byBlk = [];
    parts.forEach((p, i) => { let j = 0; for (let b = i; b < nBlk; b += WORKERS) { byBlk[b] = p.slice(j * 100, j * 100 + 100); j++; } });
    entriesSim = byBlk.flat();
  }
  const t = prof.profileEntries(entriesSim, { includeHero: true });
  const out = {};
  for (const id of ids) if (t[id]) out[id] = prof.summarize(t[id]);
  tallyOf = t;
  return out;
}
let tallyOf = {};
const statVal = (s, k) => {
  const def = STATS.find((x) => x[0] === k);
  return def[1](s);
};

let last = null;
(async () => {
for (let round = 1; round <= ROUNDS; round++) {
  const m = await measure(round);
  last = m;
  let err = 0, cnt = 0;
  const damp = INIT ? 0.45 : round <= 3 ? 1 : round <= 8 ? 0.7 : 0.45;
  for (const id of ids) {
    if (!m[id]) continue;
    const p = params[id], t = targets[id];
    for (const [k, key, idx, dir, step, lo, hi, mode] of CTRL) {
      const x = statVal(m[id], k);
      if (x == null || t[k] == null) continue;
      const cur = idx == null ? p[key] : p[key][idx];
      let nx;
      if (mode === 'ratio') nx = cur * Math.pow(t[k] / Math.max(1e-3, x), step * damp);
      else nx = cur + dir * step * damp * (t[k] - x);
      nx = Math.max(lo, Math.min(hi, nx));
      if (idx == null) p[key] = nx; else p[key][idx] = nx;
      if (mode !== 'ratio') { err += Math.abs(t[k] - x); cnt++; }
    }
  }
  // Pool-wide: how strong river callers are at showdown sets everyone's calling softness (too few showdowns per friend).
  const simCall = Object.keys(m).filter((id) => id !== 'hero').map((id) => [m[id].sdRiverCall, m[id].sdRiverCallN]).filter((x) => x[0] != null);
  const sc = simCall.reduce((a, x) => a + x[0] * x[1], 0) / Math.max(1, simCall.reduce((a, x) => a + x[1], 0));
  if (SD_CALL != null && simCall.length) {
    const wc = Math.max(0.03, Math.min(0.25, params[ids[0]].wc * Math.exp(6 * damp * (sc - SD_CALL))));
    for (const id of ids) if (id !== 'hero') params[id].wc = wc;
  }
  // Pool-wide: the fold gap between big and small bets sets everyone's callSlope.
  const simVs = prof.mergeTallies(Object.keys(tallyOf).filter((id) => id !== 'hero').map((id) => tallyOf[id]));
  const gSim = foldGap(prof.summarize(simVs));
  if (SIZE_GAP != null && gSim != null) {
    const cs = Math.max(0, Math.min(1.5, params[ids[0]].callSlope + 2 * damp * (SIZE_GAP - gSim)));
    for (const id of ids) if (id !== 'hero') params[id].callSlope = cs;
  }
  const simPS = prof.summarize(simVs), gHu = huGap(simPS);
  if (FIT_HU && HU_GAP != null && gHu != null) {
    const cl = Math.max(-0.4, Math.min(0.2, (params[ids[0]].callHuLog || 0) + 0.5 * damp * (HU_GAP - gHu)));
    for (const id of ids) if (id !== 'hero') params[id].callHuLog = cl;
  }
  if (FIT_HU) process.stderr.write(`round ${round}: heads-up fold 50-110% minus 25-50% pot ${gHu == null ? '-' : gHu.toFixed(3)} (real ${HU_GAP == null ? '-' : HU_GAP.toFixed(3)}), callHuLog ${(params[ids[0]].callHuLog || 0).toFixed(3)}\n`);
  const gPot = potGap(simPS);
  if (FIT_POT && POT_GAP != null && gPot != null) {
    const pc = Math.max(-0.2, Math.min(0.3, (params[ids[0]].potCall || 0) + 0.4 * damp * (POT_GAP - gPot)));
    for (const id of ids) if (id !== 'hero') params[id].potCall = pc;
  }
  if (FIT_POT) process.stderr.write(`round ${round}: fold in 20bb+ pots minus under 10bb ${gPot == null ? '-' : gPot.toFixed(3)} (real ${POT_GAP == null ? '-' : POT_GAP.toFixed(3)}), potCall ${(params[ids[0]].potCall || 0).toFixed(3)}\n`);
  // Pool-wide: river bettors' strength at showdown sets the betting softness (softer: weaker hands bet, some strong ones don't).
  const simBet = Object.keys(m).filter((id) => id !== 'hero').map((id) => [m[id].sdRiverBet, m[id].sdRiverBetN]).filter((x) => x[0] != null);
  const sb = simBet.reduce((a, x) => a + x[0] * x[1], 0) / Math.max(1, simBet.reduce((a, x) => a + x[1], 0));
  if (FIT_BW && SD_BET != null && simBet.length) {
    const w = Math.max(0.03, Math.min(0.3, params[ids[0]].w * Math.exp(6 * damp * (sb - SD_BET))));
    for (const id of ids) if (id !== 'hero') params[id].w = w;
  }
  if (FIT_BW) process.stderr.write(`round ${round}: river bettors at showdown ${sb.toFixed(3)} (real ${SD_BET == null ? '-' : SD_BET.toFixed(3)}), w ${params[ids[0]].w.toFixed(3)}\n`);
  // Pool-wide sizing parameters, each toward the friends' pooled number.
  const simPoolS = prof.summarize(simVs);
  for (const [k, key, , , step, lo, hi, mode, idx] of SIZING) {
    const x = simPoolS[k], T = SIZING_T[k];
    if (x == null || T == null) continue;
    const cur = idx == null ? params[ids[0]][key] : params[ids[0]][key][idx];
    const lg = (q) => { q = Math.min(0.99, Math.max(0.01, q)); return Math.log(q / (1 - q)); };
    let nx = mode === 'ratio' ? cur * Math.pow(T / Math.max(1e-3, x), step * damp) : mode === 'logit' ? cur + step * damp * (lg(T) - lg(x)) : cur + step * damp * (T - x);
    nx = Math.max(lo, Math.min(hi, nx));
    for (const id of ids) if (id !== 'hero') { if (idx == null) params[id][key] = nx; else params[id][key][idx] = nx; }
  }
  for (const id of ids) if (id !== 'hero' && params[id].raiseMin + params[id].raiseShove > 0.95) params[id].raiseMin = 0.95 - params[id].raiseShove;
  process.stderr.write(`round ${round}: sizing ${SIZING.map(([k]) => `${k} ${simPoolS[k] == null ? '-' : simPoolS[k].toFixed(2)}/${SIZING_T[k].toFixed(2)}`).join(' ')}\n`);
  process.stderr.write(`round ${round}: fold gap big vs small bets ${gSim == null ? '-' : gSim.toFixed(3)} (real ${SIZE_GAP == null ? '-' : SIZE_GAP.toFixed(3)}), mean abs error ${(err / cnt * 100).toFixed(2)} points, river callers at showdown ${sc.toFixed(3)} (real ${SD_CALL})\n`);
}

// ---------- write ----------
const r3 = (x) => (x == null ? null : Math.round(x * 1000) / 1000);
const style = (t) => {
  const loose = t.vpip >= 0.6 ? 'very loose' : t.vpip >= 0.45 ? 'loose' : 'medium';
  const agg = t.pfr >= 0.25 ? 'aggressive' : t.pfr >= 0.13 ? 'semi-aggressive' : 'passive';
  return `${loose} ${agg} preflop (VPIP ${Math.round(t.vpip * 100)} / PFR ${Math.round(t.pfr * 100)}), folds ${Math.round(t.flopFold * 100)}/${Math.round(t.turnFold * 100)}/${Math.round(t.riverFold * 100)}% to flop/turn/river bets`;
};
const out = {};
for (const id of ids) {
  const p = params[id];
  const rp = {};
  // Nested parameters (cutShift, pfContShiftN, ... from --fixed) are written as they are; r3 would make them null.
  for (const [k, v] of Object.entries(p)) rp[k] = Array.isArray(v) ? v.map((x) => (x && typeof x === 'object' ? clone(x) : r3(x))) : v && typeof v === 'object' ? clone(v) : r3(v);
  const meas = {};
  const tgt = {};
  for (const [k] of STATS) { tgt[k] = r3(targets[id][k]); meas[k] = last[id] ? r3(statVal(last[id], k)) : null; }
  if (last[id]) { meas.wtsd = r3(last[id].wtsd); meas.sdBluffShare = r3(last[id].sdBluffShare); meas.limp = r3(last[id].limp); meas.sdRiverCall = r3(last[id].sdRiverCall); meas.sdRiverBet = r3(last[id].sdRiverBet); }
  const src = id === 'pool' ? pool : id === 'hero' ? real.__hero : real[names[ids.indexOf(id)]];
  out[id] = { style: style(targets[id]), hands: src.hands, target: tgt, simulated: meas, params: rp,
    real: { wtsd: r3(src.wtsd), sdBluffShare: r3(src.sdBluffShare), limp: r3(src.limp), sdRiverCall: r3(src.sdRiverCall), sdRiverCallN: src.sdRiverCallN, sdRiverBet: r3(src.sdRiverBet), sdRiverBetN: src.sdRiverBetN } };
  // Fold share facing a bet under 45% pot / 45-85% / over 85% (pooled numbers are the ones fitted).
  const bySize = (x) => ['small', 'medium', 'large'].map((b) => r3(x.vs[b].fold));
  out[id].real.foldBySize = bySize(src); out[id].real.foldBySizeN = ['small', 'medium', 'large'].map((b) => src.vs[b].n);
  if (last[id]) out[id].simulated.foldBySize = bySize(last[id]);
}
{
  const simPool = prof.summarize(prof.mergeTallies(Object.keys(tallyOf).filter((id) => id !== 'hero').map((id) => tallyOf[id])));
  out.pool.simulated.foldBySizeAllBots = ['small', 'medium', 'large'].map((b) => r3(simPool.vs[b].fold));
  out.pool.real.sizing = Object.fromEntries(SIZING.map(([k]) => [k, r3(pool[k])]));
  out.pool.target.sizing = Object.fromEntries(SIZING.map(([k]) => [k, r3(SIZING_T[k])]));
  out.pool.simulated.sizingAllBots = Object.fromEntries(SIZING.map(([k]) => [k, r3(simPool[k])]));
}
fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
if (NAMES_OUT) fs.writeFileSync(NAMES_OUT, JSON.stringify(Object.fromEntries(names.map((n, i) => [ids[i], n])), null, 1));
console.log(`wrote ${OUT}: ${ids.join(', ')}`);
for (const id of ids) {
  const o = out[id];
  const worst = Object.keys(o.target).map((k) => [k, o.target[k], o.simulated[k]]).filter((x) => x[2] != null && x[1] != null)
    .map((x) => [x[0], Math.abs(x[1] - x[2]) / (/Size|Pct/.test(x[0]) ? x[1] : 1)]).sort((a, b) => b[1] - a[1]).slice(0, 3)
    .map(([k, e]) => `${k} ${(e * 100).toFixed(1)}${/Size|Pct/.test(k) ? '%' : 'pt'}`);
  console.log(`${id.padEnd(5)} ${o.hands} hands: ${o.style}; worst fits: ${worst.join(', ')}; WTSD real ${o.real.wtsd} sim ${o.simulated.wtsd}`);
}
if (workers) for (const w of workers) w.terminate();
})();
