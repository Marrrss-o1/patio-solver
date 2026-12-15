// Fits the v14 bots' hero-facing shifts (bots.js cutShift, riverAbsShift, pfContShift, heroRR) offline, from the bots' own
// (bots.js BOT_DUMP lines from simulated hands) and the real hand logs, so that the bots answer bets and preflop raises
// the way the friends do in the table check (test/sim/table-check.js rows A and C):
//   cutShift.hero.{hu,mw}[size]    answers to hero's first flop and turn bets (fold share), by heads-up / multiway at the
//                                  bet and size (under 45%, 45-85%, 85%+ of the pot)
//   cutShift.others.{hu,mw}[size]  answers to anyone else's first bet, flop to river
//   riverAbsShift[size]            answers to hero's river bets (the heroRiverAbs rule decides those)
//   pfContShift.{open,limp}[b]     answers to hero's first raise before the flop (fold share), an open or a raise over
//                                  limpers, by raise-to (b: up to 2.5bb, 3.5, 5, 8, more)
//   heroRR[b]                      re-raises of hero's first raise before the flop (share of answers), by raise-to
// Each shift moves the bots' continue cut (or re-raise share) until the bots' fold (re-raise) share over the dumped
// decisions equals the friends' share; dumps of several table sizes are weighted to the logs' mix.
// Usage: node test/sim/fit-v14.js --real <logs...> --dump <n>:<dump.jsonl>:<entries.json> ... [--base <profiles.json>]
//        node test/sim/fit-v14.js --by-size --real <logs...> --dump <n>:<dump.jsonl> ... [--base profiles-v14r.json]
//          (v15: pfContShiftN, answers to hero's first preflop raise by table size; see fitBySize)
//   (n = the table size of that dump; entries = that run's fold-cal --entries file, for its measured hand count)
// Prints the fitted shifts, the real and simulated shares before and after, and with --out writes a profiles file
// (the base profiles with the shifts set on every bot but `hero`). Dumps hold measured hands only (game.js marks the
// played decisions of non-warm-up hands), so the bots answer the solver there, as in the runs the bots are for.
'use strict';
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..', '..');
const { loadHands } = require(path.join(ROOT, 'test/merge-logs.js'));

const args = process.argv.slice(2);
const list = (name) => { const i = args.indexOf('--' + name); if (i < 0) return []; const out = []; for (let j = i + 1; j < args.length && !args[j].startsWith('--'); j++) out.push(args[j]); return out; };
const opt = (name, def) => { const i = args.indexOf('--' + name); return i >= 0 ? args[i + 1] : def; };
const sig = (x) => 1 / (1 + Math.exp(-x));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
const BK = (f) => (f < 0.45 ? 0 : f < 0.85 ? 1 : 2);
const isRaise = (a) => a === 'raise' || a === '3bet' || a === '4bet' || a === '5bet';
const PB = (toBB) => (toBB <= 2.5 ? 0 : toBB <= 3.5 ? 1 : toBB <= 5 ? 2 : toBB <= 8 ? 3 : 4); // bots.js pfBucket

// ---------- real targets ----------
function realTargets(hands, sizes) {
  const T = {}; // key -> { n, k }
  const add = (key, yes) => { const t = T[key] || (T[key] = { n: 0, k: 0 }); t.n++; if (yes) t.k++; };
  for (const h of hands) {
    if (!h.log || !h.players || !h.players.some((p) => p.hero)) continue;
    const n = h.players.length;
    if (!sizes.includes(n)) continue;
    const log = h.log.filter((x) => x.act);
    const bb = h.bigBlind || 2;
    const folded = new Set();
    let raisedPre = false, limpers = 0;
    for (let i = 0; i < log.length; i++) {
      const x = log[i];
      if (x.act === 'sb' || x.act === 'bb') continue;
      const live = h.players.filter((p) => !folded.has(p.name)).length;
      if (x.st === 'pre' && !raisedPre && isRaise(x.act)) {
        raisedPre = true;
        if (x.hero) {
          const pb = PB((x.to != null ? x.to : x.amt) / bb), kind = limpers ? 'limp' : 'open';
          for (let j = i + 1; j < log.length && log[j].st === 'pre'; j++) {
            const y = log[j];
            if (y.who === x.who) break;
            if (!['fold', 'call'].includes(y.act) && !isRaise(y.act)) continue;
            add(`pf.${kind}.${pb}`, y.act === 'fold');
            add(`pf.${kind}.${pb}.n${Math.min(5, n)}`, y.act === 'fold'); // by table size (--by-size)
            add(`rr.${pb}`, isRaise(y.act));
            if (isRaise(y.act)) break;
          }
        }
      } else if (x.st === 'pre' && !raisedPre && x.act === 'call') limpers++;
      if (['flop', 'turn', 'river'].includes(x.st) && x.act === 'bet' && x.potPct != null) {
        const hu = live === 2 ? 'hu' : 'mw', b = BK(x.potPct / 100);
        const key = x.hero ? (x.st === 'river' ? `abs.${b}` : `hero.${hu}.${b}`) : `others.${hu}.${b}`;
        // --first-k (v17): hero's flop and turn bets into 2+ players, first answers (nobody has stayed yet) by opponents
        const fk = x.hero && x.st !== 'river' && live >= 3 ? `first.k${live >= 4 ? 3 : 2}.${b}` : null;
        // --first-kc (v18): the same by the bet in big blinds (bots.js bbBucket: under 8, 8-25, 25+)
        const fkc = fk ? `${fk}.c${x.amt / bb < 8 ? 0 : x.amt / bb < 25 ? 1 : 2}` : null;
        let stayed = false;
        for (let j = i + 1; j < log.length && log[j].st === x.st; j++) {
          const y = log[j];
          if (y.who === x.who) break;
          if (y.hero) continue;
          if (!['fold', 'call'].includes(y.act) && !isRaise(y.act)) continue;
          add(key, y.act === 'fold');
          if (fk && !stayed) { add(fk, y.act === 'fold'); add(fkc, y.act === 'fold'); }
          if (y.act !== 'fold') stayed = true;
          if (isRaise(y.act)) break;
        }
      }
      if (x.act === 'fold') folded.add(x.who);
    }
  }
  return T;
}

// ---------- dumped bot decisions ----------
function foldWith(d, shift) {
  let pc = sig((d.hpC - d.tc - shift) / d.wc);
  pc = Math.max(pc, d.floor || 0);
  if (d.commit) { const fo = clamp(1 - pc, 1e-4, 1 - 1e-4), m = Math.exp(d.commit); pc = 1 - (fo * m) / (fo * m + 1 - fo); }
  if (d.abs) pc = d.absFloor ? Math.max(pc, sig((d.hp - d.absT) / d.absW)) : sig((d.hp - d.absT) / d.absW);
  return (1 - pc) * (1 - (d.pRb || 0));
}
function foldAbs(d, shift) {
  let pc = sig((d.hpC - d.tc) / d.wc);
  pc = Math.max(pc, d.floor || 0);
  if (d.commit) { const fo = clamp(1 - pc, 1e-4, 1 - 1e-4), m = Math.exp(d.commit); pc = 1 - (fo * m) / (fo * m + 1 - fo); }
  const a = sig((d.hp - d.absT - shift) / d.absW);
  pc = d.absFloor ? Math.max(pc, a) : a;
  return (1 - pc) * (1 - (d.pRb || 0));
}
// preflop: cs = the continuing share's shift, m = the re-raise multiplier (bots.js facing a raise)
function pfCont(d, cs) { const cont = cs ? clamp(d.cont + cs, 0.02, 0.97) : d.cont; return { cont, pCont: sig((cont - d.pct) / d.w) }; }
function pfFold(d, cs) { return 1 - pfCont(d, cs).pCont; }
// v17r: a bot with pfRaiseW (rw) or pfTrap (trap) re-raises as bots.js does (dump lines carry both; RR_DEF fills them
// in for older dumps of bots that have them, e.g. --rr-def '{"rw":0.06,"trap":0.5}')
const RR_DEF = opt('rr-def', null) ? JSON.parse(opt('rr-def', null)) : {};
let BOTS = null;
function rrWith(d, m, cs) {
  const { cont, pCont } = pfCont(d, cs || 0);
  const tb = clamp(d.tb0 * m, 0.003, cont);
  const tbN = d.J > 0 ? Math.max(0.003, tb - d.J) : tb;
  let pRR = Math.min(pCont, sig((tbN - d.pct) / (d.w * 0.7)));
  const rw = d.rw != null ? d.rw : RR_DEF.rw, trap = d.trap != null ? d.trap : RR_DEF.trap;
  if (rw > 0 || trap > 0) BOTS = BOTS || require(path.join(ROOT, 'test/sim/bots.js'));
  if (rw > 0) pRR = Math.min(pCont, sig((BOTS.softCut(tbN, cont, d.w, 0.7 * rw, 0.7 * d.w) - d.pct) / (0.7 * rw)));
  if (trap > 0) pRR = Math.min(pCont, (1 - trap) * pRR + trap * Math.min(1, BOTS.softShare(tbN, cont, d.w, 0.7 * d.w) / Math.max(1e-6, BOTS.softShare(1, cont, d.w))) * pCont);
  return pRR;
}
const pbOf = (d) => (d.pb != null ? d.pb : PB(d.toBB));
function cellOf(d) {
  if (d.rz || d.open) return null; // --mark lines (raised by hero after betting, checked-to bets)
  if (d.pf) return d.hero ? `pf.${d.limpers > 0 ? 'limp' : 'open'}.${pbOf(d)}` : null;
  const hu = d.hu ? 'hu' : 'mw';
  if (d.hero) return d.abs ? `abs.${d.b}` : d.st === 5 ? null : `hero.${hu}.${d.b}`;
  return `others.${hu}.${d.b}`;
}

function solve(fn, target, lo, hi) {
  // fn increasing in x
  for (let it = 0; it < 60; it++) { const mid = (lo + hi) / 2; if (fn(mid) < target) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

// --by-size (v15): pfContShiftN, a shift per table size on top of the base profiles' pfContShift, fitted on dumps of bots
// that already play with it (each dump is one table size). A size's target is its own friends' fold share shrunk toward
// the share at every size by --k (20) answers, so a thin cell ends at the pooled share v14 was fitted to.
function fitBySize(dumps, T, K, minN) {
  const fit = {}, rows = [];
  const cells = {};
  for (const D of dumps) {
    const ns = Math.min(5, D.n);
    for (const ln of fs.readFileSync(D.dump, 'utf8').trim().split('\n')) {
      const d = JSON.parse(ln);
      if (!d.pf || !d.hero) continue;
      const key = `pf.${d.limpers > 0 ? 'limp' : 'open'}.${pbOf(d)}`;
      (cells[key + '.n' + ns] || (cells[key + '.n' + ns] = [])).push(d);
    }
  }
  for (const key of Object.keys(cells).sort()) {
    const arr = cells[key];
    const [, kind, b, nn] = key.split('.');
    const ns = nn.slice(1);
    const all = T[`pf.${kind}.${b}`], t = T[key] || { n: 0, k: 0 };
    if (!all) { rows.push(`${key.padEnd(16)} no real answers at any size, left at 0`); continue; }
    // a size the friends hardly met (or the bots hardly played) keeps v14's pooled shift: the pooled share there is
    // mostly other table sizes' answers
    if (t.n < minN || arr.length < 30) { rows.push(`${key.padEnd(16)} real ${t.k}/${t.n}, ${arr.length} bot decisions: too few, left at 0`); continue; }
    const pAll = all.k / all.n;
    const target = (t.k + K * pAll) / (t.n + K);
    const mean = (f) => arr.reduce((a, d) => a + f(d), 0) / arr.length;
    const before = mean((d) => pfFold(d, 0));
    const x = solve((c) => -mean((d) => pfFold(d, c)), -target, -0.5, 0.5);
    const xr = Math.round(x * 1000) / 1000;
    const S = fit[ns] || (fit[ns] = { open: [0, 0, 0, 0, 0], limp: [0, 0, 0, 0, 0] });
    S[kind][+b] = xr;
    rows.push(`${key.padEnd(16)} real ${t.n ? (t.k / t.n).toFixed(3) : '  -  '} (${t.n}), all sizes ${pAll.toFixed(3)} (${all.n}), target ${target.toFixed(3)}  bots ${before.toFixed(3)} (${arr.length}) -> ${mean((d) => pfFold(d, xr)).toFixed(3)}  shift ${xr >= 0 ? '+' : ''}${xr}`);
  }
  return { fit, rows };
}

// --first-k (v17): cutFirstK { '2' | '3': [3 sizes] }, the first answers to hero's flop and turn bets into 2 / 3+ players,
// fitted on dumps of bots that already play with cutShift (the shift is on top of it). The target is the friends' share
// shrunk toward the bots' own by --k (10) answers, as the main fit does.
function fitFirstK(dumps, T, K, minN) {
  const cells = {};
  for (const D of dumps) {
    for (const ln of fs.readFileSync(D.dump, 'utf8').trim().split('\n')) {
      const d = JSON.parse(ln);
      if (d.pf || !d.hero || d.hu || d.abs || !(d.st === 3 || d.st === 4) || d.k == null) continue;
      const key = (d.fa ? 'first' : 'later') + `.k${d.k >= 3 ? 3 : 2}.${d.b}`;
      (cells[key] || (cells[key] = [])).push(d);
    }
  }
  const fit = { 2: [0, 0, 0], 3: [0, 0, 0] }, rows = [];
  const mean = (arr, f) => arr.reduce((a, d) => a + f(d), 0) / Math.max(1, arr.length);
  for (const kk of [2, 3]) for (let b = 0; b < 3; b++) {
    const key = `first.k${kk}.${b}`, arr = cells[key] || [], t = T[key] || { n: 0, k: 0 };
    if (t.n < minN || arr.length < 30) { rows.push(`${key.padEnd(12)} real ${t.k}/${t.n}, ${arr.length} bot answers: too few, left at 0`); continue; }
    const before = mean(arr, (d) => foldWith(d, 0));
    const target = (t.k + K * before) / (t.n + K);
    const x = solve((c) => mean(arr, (d) => foldWith(d, c)), target, -1.5, 1.5);
    const xr = Math.round(x * 1000) / 1000;
    fit[kk][b] = xr;
    const later = cells[`later.k${kk}.${b}`] || [];
    rows.push(`${key.padEnd(12)} real ${(t.k / t.n).toFixed(3)} (${t.n}), target ${target.toFixed(3)}  bots ${before.toFixed(3)} (${arr.length}) -> ${mean(arr, (d) => foldWith(d, xr)).toFixed(3)}  shift ${xr >= 0 ? '+' : ''}${xr}` +
      `  (later answers, unshifted: bots ${later.length ? mean(later, (d) => foldWith(d, 0)).toFixed(3) : '-'} (${later.length}))`);
  }
  return { fit, rows };
}

// --first-kc (v18, 10 Dec): cutFirstK refitted and cutFirstKC { '2' | '3': [size][bet in bb: <8, 8-25, 25+] } on top, from
// dumps of bots without either (plain v16r). Two levels, each shrunk by --k (10) answers: the size cell (k, size) as
// --first-k does, toward the bots' own share; then each chip cell toward the bots' share with the size cell's shift, so a
// chip cell with few real answers keeps the size cell's habit. A chip cell with under 30 bot answers or under --min-c (3)
// real ones is left at the size cell's shift.
function fitFirstKC(dumps, T, K, minN, minC) {
  const cells = {};
  for (const D of dumps) {
    for (const ln of fs.readFileSync(D.dump, 'utf8').trim().split('\n')) {
      const d = JSON.parse(ln);
      if (d.pf || !d.hero || d.hu || d.abs || !(d.st === 3 || d.st === 4) || d.k == null || !d.fa || d.rz) continue;
      (cells[`k${d.k >= 3 ? 3 : 2}.${d.b}`] || (cells[`k${d.k >= 3 ? 3 : 2}.${d.b}`] = [])).push(d);
    }
  }
  const fit = { 2: [0, 0, 0], 3: [0, 0, 0] }, fitC = { 2: [[0, 0, 0], [0, 0, 0], [0, 0, 0]], 3: [[0, 0, 0], [0, 0, 0], [0, 0, 0]] }, rows = [];
  const mean = (arr, f) => arr.reduce((a, d) => a + f(d), 0) / Math.max(1, arr.length);
  const r3 = (x) => Math.round(x * 1000) / 1000;
  for (const kk of [2, 3]) for (let b = 0; b < 3; b++) {
    const key = `first.k${kk}.${b}`, arr = cells[`k${kk}.${b}`] || [], t = T[key] || { n: 0, k: 0 };
    let s0 = 0;
    if (t.n >= minN && arr.length >= 30) {
      const before = mean(arr, (d) => foldWith(d, 0));
      const target = (t.k + K * before) / (t.n + K);
      s0 = r3(solve((c) => mean(arr, (d) => foldWith(d, c)), target, -1.5, 1.5));
      rows.push(`${key.padEnd(12)} real ${(t.k / t.n).toFixed(3)} (${t.n}), target ${target.toFixed(3)}  bots ${before.toFixed(3)} (${arr.length}) -> ${mean(arr, (d) => foldWith(d, s0)).toFixed(3)}  shift ${s0 >= 0 ? '+' : ''}${s0}`);
    } else rows.push(`${key.padEnd(12)} real ${t.k}/${t.n}, ${arr.length} bot answers: too few, left at 0`);
    fit[kk][b] = s0;
    for (let c = 0; c < 3; c++) {
      const kc = `${key}.c${c}`, ac = arr.filter((d) => d.bbB === c), tc = T[kc] || { n: 0, k: 0 };
      const lab = `  ${['<8bb', '8-25bb', '25+bb'][c]}`.padEnd(10);
      if (ac.length < 30 || tc.n < minC) { rows.push(`${lab} real ${tc.k}/${tc.n}, ${ac.length} bot answers: kept at the size cell`); continue; }
      const before = mean(ac, (d) => foldWith(d, s0));
      const target = (tc.k + K * before) / (tc.n + K);
      const dlt = r3(solve((x) => mean(ac, (d) => foldWith(d, s0 + x)), target, -1.5, 1.5));
      fitC[kk][b][c] = dlt;
      rows.push(`${lab} real ${(tc.k / tc.n).toFixed(3)} (${tc.n}), target ${target.toFixed(3)}  bots ${mean(ac, (d) => foldWith(d, 0)).toFixed(3)} -> ${before.toFixed(3)} with the size shift -> ${mean(ac, (d) => foldWith(d, s0 + dlt)).toFixed(3)} (${ac.length})  extra ${dlt >= 0 ? '+' : ''}${dlt}`);
    }
  }
  return { fit, fitC, rows };
}

// --mark --who A,B,C --tag '*' --profile '*' (v17r): the same cells pooled over several players' answers and every
// tagged bot, and the fit moves every bot (a group pass before each player's own).
// --mark (9 Dec, Mark mode): one player's bot, fitted to that player's own answers on top of the group's shifts it starts
// with. Real answers are the player's (--who, the name in the logs, e.g. MARKP from markhands.js) from --from on; bot
// decisions are the dump lines with that bot's tag (--tag, bots.js P.tag). Cells, each shrunk toward the bot's own share
// by --k (10) answers and left alone under --min (8) real answers:
//   hero.{hu|mw}.{size}, others.{hu|mw}.{size}  answers to a first bet after the flop (cutShift, added)
//   abs.bb{0|1|2}        answers to hero's first river bets by size in big blinds: under 8, 8-25, 25+ (riverAbsBB)
//   pf.{open|limp}.{b}, rr.{b}   answers to hero's first preflop raise (pfContShift, added; heroRR, multiplied)
//   open.{first|hero|others}.{hu|mw}.{street}   betting when checked to (openShift, log-odds)
//   rz.{street}          answers to hero's raise after betting or raising the street (heroRaiseCut)
// --pf-others (v17r): also pfo.{open|limp}.{b}, rro.{b}: answers to anyone else's first preflop raise (pfOthers);
// --others-raise (v17r): also ro.{street}: answers to anyone else's raise after betting or raising (othersRaiseCut).
// --out writes --base (profiles) with that profile's parameters moved; a second pass on dumps of the moved bot fits
// what is left.
const STN3 = { 3: 'flop', 4: 'turn', 5: 'river' };
const PREV_ST = { flop: 'pre', turn: 'flop', river: 'turn' };
// --open-role (v17r): first-to-act betting cells by who had the initiative on the street before (open.fa / fl / fn: this
// player, someone else, nobody) instead of one 'first' cell; needs dumps with `ro` (bots.js since v17r).
const OPEN_ROLE = args.includes('--open-role');
// --by-check (15 Dec, Tada bot): hero's first heads-up bets answered after the player checked first on that street are
// their own cells, ck.{flop|turn|river} (bots.js ckCut), apart from hero.hu.{size} and abs.bb{b}, which then hold the
// answers made before acting (hero out of position). Needs dumps of a bot with ckCut set (the `ck` mark).
const CK = args.includes('--by-check');
// --turn-cell (Tada bot, 15 Dec): hero's heads-up turn bets the player answers before acting (not after checking first) as
// one cell, fitted onto turnCut.hu (every size), so the turn can move apart from the flop's cutShift.
const TN = args.includes('--turn-cell');
const PF_OTHERS = args.includes('--pf-others'), OTHERS_RAISE = args.includes('--others-raise');
// --skip abs,ro (v17r): cells whose key starts with one of these are left alone in this pass
const SKIP = (opt('skip', '') || '').split(',').filter(Boolean);
// --only open.hero,hero.hu (15 Dec, Tada plan 6.2): only cells whose key starts with one of these move (the rest left alone).
const ONLY = (opt('only', '') || '').split(',').filter(Boolean);
// --set open.hero.hu.turn=0.32,... (15 Dec, the adjusted Tada): these cells' targets, given outright (no shrink, no real
// count needed): the fitted bot's habit moved part of the way back to what the read expects, to price a change of habit.
const SET = Object.fromEntries((opt('set', '') || '').split(',').filter(Boolean).map((kv) => { const [k, v] = kv.split('='); return [k, +v]; }));
const BBB = (b) => (b < 8 ? 0 : b < 25 ? 1 : 2); // bots.js bbBucket
function realMark(hands, W, from, to) {
  // W: one name, or several joined by commas (v17r --group: every regular's answers pooled)
  const WS = new Set(String(W).split(',')), isW = (n) => WS.has(n);
  const T = {}, rc = {};
  const add = (key, yes) => { const t = T[key] || (T[key] = { n: 0, k: 0 }); t.n++; if (yes) t.k++; };
  for (const h of hands) {
    if (!h.log || !h.players || !h.players.some((p) => p.hero) || !h.players.some((p) => isW(p.name))) continue;
    if (from != null && !(h.t >= from)) continue;
    if (to != null && !(h.t < to)) continue;
    const n = h.players.length;
    rc[n] = (rc[n] || 0) + 1;
    const log = h.log.filter((x) => x.act);
    const bb = h.bigBlind || 2;
    const folded = new Set();
    let raisedPre = false, limpers = 0;
    const betIn = {}, checked = {}, aggW = {}, aggOf = {};
    let lastAgg = null;
    for (let i = 0; i < log.length; i++) {
      const x = log[i];
      if (x.act === 'sb' || x.act === 'bb') continue;
      const live = h.players.filter((p) => !folded.has(p.name)).length;
      const post = ['flop', 'turn', 'river'].includes(x.st);
      if (x.st === 'pre' && !raisedPre && isRaise(x.act)) {
        raisedPre = true;
        if (x.hero) {
          const pb = PB((x.to != null ? x.to : x.amt) / bb), kind = limpers ? 'limp' : 'open';
          for (let j = i + 1; j < log.length && log[j].st === 'pre'; j++) {
            const y = log[j];
            if (y.who === x.who) break;
            if (!['fold', 'call'].includes(y.act) && !isRaise(y.act)) continue;
            if (isW(y.who)) { add(`pf.${kind}.${pb}`, y.act === 'fold'); add(`rr.${pb}`, isRaise(y.act)); }
            if (isRaise(y.act)) break;
          }
        } else if (PF_OTHERS) {
          const pb = PB((x.to != null ? x.to : x.amt) / bb), kind = limpers ? 'limp' : 'open';
          for (let j = i + 1; j < log.length && log[j].st === 'pre'; j++) {
            const y = log[j];
            if (y.who === x.who) break;
            if (!['fold', 'call'].includes(y.act) && !isRaise(y.act)) continue;
            if (isW(y.who) && !y.hero) { add(`pfo.${kind}.${pb}`, y.act === 'fold'); add(`rro.${pb}`, isRaise(y.act)); }
            if (isRaise(y.act)) break;
          }
        }
      } else if (x.st === 'pre' && !raisedPre && x.act === 'call') limpers++;
      if (post && isW(x.who) && !x.hero && !betIn[x.st] && (x.act === 'bet' || x.act === 'check')) {
        const ch = checked[x.st] || [];
        let spot = !ch.length ? 'first' : ch.includes('hero') ? 'hero' : 'others';
        if (spot === 'first' && OPEN_ROLE) { const pa = aggOf[PREV_ST[x.st]]; spot = 'f' + (pa === x.who ? 'a' : pa ? 'l' : 'n'); }
        add(`open.${spot}.${live === 2 ? 'hu' : 'mw'}.${x.st}`, x.act === 'bet');
      }
      // answers to hero's raise after W bet or raised this street
      if (post && isW(x.who) && aggW[x.st] && aggW[x.st].has(x.who) && lastAgg && lastAgg.hero && lastAgg.st === x.st && lastAgg.raise && (x.act === 'fold' || x.act === 'call' || isRaise(x.act)))
        add(`rz.${x.st}`, x.act === 'fold');
      // answers to anyone else's raise after W bet or raised this street
      if (OTHERS_RAISE && post && isW(x.who) && aggW[x.st] && aggW[x.st].has(x.who) && lastAgg && !lastAgg.hero && lastAgg.who !== x.who && lastAgg.st === x.st && lastAgg.raise && (x.act === 'fold' || x.act === 'call' || isRaise(x.act)))
        add(`ro.${x.st}`, x.act === 'fold');
      if (post && x.act === 'check' && !betIn[x.st]) (checked[x.st] || (checked[x.st] = [])).push(x.hero ? 'hero' : x.who);
      if (post && x.act === 'bet' && x.potPct != null && !betIn[x.st]) {
        const hu = live === 2 ? 'hu' : 'mw', b = BK(x.potPct / 100);
        const ckW = CK && x.hero && live === 2 && (checked[x.st] || []).some((w) => isW(w));
        const tnW = TN && !ckW && x.hero && live === 2 && x.st === 'turn';
        const key = ckW ? `ck.${x.st}` : tnW ? 'tn.hu' : x.hero ? (x.st === 'river' ? `abs.bb${BBB((x.to != null ? x.to : x.amt) / bb)}` : `hero.${hu}.${b}`) : `others.${hu}.${b}`;
        for (let j = i + 1; j < log.length && log[j].st === x.st; j++) {
          const y = log[j];
          if (y.who === x.who) break;
          if (y.hero) continue;
          if (!['fold', 'call'].includes(y.act) && !isRaise(y.act)) continue;
          if (isW(y.who)) add(key, y.act === 'fold');
          if (isRaise(y.act)) break;
        }
      }
      if (post && (x.act === 'bet' || isRaise(x.act))) {
        betIn[x.st] = true;
        if (isW(x.who)) (aggW[x.st] || (aggW[x.st] = new Set())).add(x.who);
        lastAgg = { hero: !!x.hero, who: x.who, st: x.st, raise: x.act !== 'bet' };
      }
      if (x.act === 'bet' || isRaise(x.act)) aggOf[x.st] = x.who;
      if (x.act === 'fold') folded.add(x.who);
    }
  }
  return { T, rc };
}
function markCell(d) {
  if (d.pf) return d.hero ? `pf.${d.limpers > 0 ? 'limp' : 'open'}.${pbOf(d)}` : PF_OTHERS ? `pfo.${d.limpers > 0 ? 'limp' : 'open'}.${pbOf(d)}` : null;
  if (d.open) return `open.${d.spot === 'first' && OPEN_ROLE ? 'f' + d.ro : d.spot}.${d.hu ? 'hu' : 'mw'}.${STN3[d.st]}`;
  if (d.rz) return d.hero ? `rz.${STN3[d.st]}` : OTHERS_RAISE ? `ro.${STN3[d.st]}` : null;
  if (CK && d.hero && d.hu && d.ck) return `ck.${STN3[d.st]}`;
  if (TN && d.hero && d.hu && !d.ck && !d.abs && d.st === 4) return 'tn.hu';
  if (d.hero) return d.abs ? `abs.bb${d.bbB}` : d.st === 5 ? null : `hero.${d.hu ? 'hu' : 'mw'}.${d.b}`;
  return `others.${d.hu ? 'hu' : 'mw'}.${d.b}`;
}
function fitMark(dumps, T, rc, tag, K, minN, G) {
  // G (--group-who, v17r): the pooled real answers of the group; a player's share is shrunk toward the group's instead
  // of toward the bot's own, and a cell the player hardly met goes to the group's share (the per-player rule's fallback).
  const gShare = (key) => { const g = G && G[key]; return g && g.n >= minN ? g.k / g.n : null; };
  const cells = {};
  for (const D of dumps) {
    const measured = JSON.parse(fs.readFileSync(D.entries, 'utf8')).length;
    const w = (rc[D.n] || 0) / measured;
    for (const ln of fs.readFileSync(D.dump, 'utf8').trim().split('\n')) {
      const d = JSON.parse(ln);
      if (tag === '*' ? !d.tag : d.tag !== tag) continue;
      const c = markCell(d);
      if (!c) continue;
      d.wt = w;
      (cells[c] || (cells[c] = [])).push(d);
    }
  }
  const mean = (arr, f) => { let s = 0, ws = 0; for (const d of arr) { s += d.wt * f(d); ws += d.wt; } return ws > 0 ? s / ws : 0; };
  const fit = { cut: {}, absBB: {}, pf: {}, rr: {}, open: {}, rz: {}, pfo: {}, rro: {}, ro: {}, ck: {}, tn: {} }, rows = [];
  const keys = new Set([...Object.keys(cells), ...Object.keys(T).filter((k) => !k.startsWith('rr.') && !k.startsWith('rro.'))]);
  for (const key of [...keys].sort()) {
    const t = T[key] || { n: 0, k: 0 }, arr = cells[key] || [];
    const head = `${key.padEnd(22)} real ${t.n ? (t.k / t.n).toFixed(3) : '  -  '} (${t.n})`;
    if (SKIP.some((p) => key.startsWith(p + '.'))) { rows.push(`${head}, skipped (--skip)`); continue; }
    if (ONLY.length && !ONLY.some((p) => key === p || key.startsWith(p + '.'))) { rows.push(`${head}, left alone (--only)`); continue; }
    if (arr.length < 30 || (SET[key] == null && t.n < minN && gShare(key) == null)) { rows.push(`${head}, ${arr.length} bot decisions: too few, left alone`); continue; }
    let f0, lo = -1.2, hi = 1.2, dir = 1;
    if (key.startsWith('pf.') || key.startsWith('pfo.')) { f0 = (x) => mean(arr, (d) => pfFold(d, x)); dir = -1; lo = -0.5; hi = 0.5; }
    else if (key.startsWith('open.')) { f0 = (x) => mean(arr, (d) => { const q = clamp(d.p, 1e-4, 1 - 1e-4); return sig(Math.log(q / (1 - q)) + x); }); lo = -4; hi = 4; }
    else if (key.startsWith('abs.') || key === 'ck.river') f0 = (x) => mean(arr, (d) => (d.abs ? foldAbs(d, x) : foldWith(d, x)));
    else if (key.startsWith('rz.') || key.startsWith('ro.')) {
      // v17r: with heroRaiseCut set, bots.js skips the heroRiverAbs rule for answers to hero's raises, so the cut alone decides
      f0 = (x) => mean(arr, (d) => foldWith(d.abs ? Object.assign({}, d, { abs: 0 }) : d, x)); lo = -3; hi = 3;
    } else f0 = (x) => mean(arr, (d) => foldWith(d, x));
    const before = f0(0);
    const toward = gShare(key) != null ? gShare(key) : before;
    const target = SET[key] != null ? SET[key] : (t.k + K * toward) / (t.n + K);
    const x = dir > 0 ? solve(f0, target, lo, hi) : solve((c) => -f0(c), -target, lo, hi);
    const xr = Math.round(x * 1000) / 1000;
    const part = key.split('.');
    if (key.startsWith('pf.')) fit.pf[key] = xr;
    else if (key.startsWith('pfo.')) fit.pfo[key] = xr;
    else if (key.startsWith('ro.')) fit.ro[key] = xr;
    else if (key.startsWith('open.')) fit.open[key] = xr;
    else if (key.startsWith('abs.')) fit.absBB[key] = xr;
    else if (key.startsWith('ck.')) fit.ck[key] = xr;
    else if (key.startsWith('tn.')) fit.tn[key] = xr;
    else if (key.startsWith('rz.')) fit.rz[key] = xr;
    else fit.cut[key] = xr;
    rows.push(`${head}  target ${target.toFixed(3)}  bot ${before.toFixed(3)} (${arr.length}) -> ${f0(xr).toFixed(3)}  shift ${xr >= 0 ? '+' : ''}${xr}${part[0] === 'pf' || part[0] === 'pfo' ? ' (continuing share)' : ''}`);
  }
  for (const [rk, pk] of [['rr', 'pf'], ['rro', 'pfo']]) for (let b = 0; b < 5; b++) {
    const key = `${rk}.${b}`, t = T[key];
    if (ONLY.length && !ONLY.some((p) => key === p || key.startsWith(p + '.'))) continue;
    const arr = [].concat(cells[`${pk}.open.${b}`] || [], cells[`${pk}.limp.${b}`] || []);
    if (!arr.length) continue;
    const cs = (d) => fit[pk][`${pk}.${d.limpers > 0 ? 'limp' : 'open'}.${b}`] || 0;
    const tt = t || { n: 0, k: 0 }, gs = gShare(key);
    if (tt.n < minN && gs == null) { rows.push(`${key.padEnd(22)} real ${t ? t.k + '/' + t.n : '-'}: too few, left alone`); continue; }
    const before = mean(arr, (d) => rrWith(d, 1, cs(d)));
    // re-raises are rare: fitted only where the player (or, with G, the group) re-raised 5+ times or the bot would have
    const gn = G && G[key] ? G[key] : tt;
    if (before * Math.max(tt.n, gn.n) < 5 && Math.max(tt.k, gn.k) < 5) { rows.push(`${key.padEnd(22)} real ${tt.k}/${tt.n}, bot ${before.toFixed(3)}: too few expected, left alone`); continue; }
    const target = (tt.k + K * (gs != null ? gs : before)) / (tt.n + K);
    const m = solve((x) => mean(arr, (d) => rrWith(d, x, cs(d))), target, 0.02, 3);
    // a bot whose re-raises barely move with the multiplier (a tiny threeBet at the 0.003 floor) is left alone
    if (Math.abs(mean(arr, (d) => rrWith(d, m, cs(d))) - before) < 0.002 && Math.abs(target - before) > 0.002) { rows.push(`${key.padEnd(22)} real ${tt.k}/${tt.n}, bot ${before.toFixed(3)}, target ${target.toFixed(3)}: the multiplier can't reach it, left alone`); continue; }
    fit[rk][key] = Math.round(m * 1000) / 1000;
    rows.push(`${key.padEnd(22)} real ${tt.n ? (tt.k / tt.n).toFixed(3) : '  -  '} (${tt.n})  target ${target.toFixed(3)}  bot ${before.toFixed(3)} -> ${mean(arr, (d) => rrWith(d, m, cs(d))).toFixed(3)}  ${rk === 'rr' ? 'heroRR' : 'pfOthers.rr'} x${fit[rk][key]}`);
  }
  return { fit, rows };
}
// Moves profile P by a fitMark result.
function applyMark(P, fit) {
  const r3 = (x) => Math.round(x * 1000) / 1000;
  const SI = { flop: 0, turn: 1, river: 2 };
  for (const [key, x] of Object.entries(fit.cut)) {
    const [who, hu, b] = key.split('.');
    P.cutShift = P.cutShift || { hero: { hu: [0, 0, 0], mw: [0, 0, 0] }, others: { hu: [0, 0, 0], mw: [0, 0, 0] } };
    P.cutShift[who][hu][+b] = r3((P.cutShift[who][hu][+b] || 0) + x);
  }
  // a bot with riverAns answers hero's river bets by its line, which riverAbsBB doesn't move: riverAnsBB does (15 Dec)
  for (const [key, x] of Object.entries(fit.absBB)) {
    const k = P.riverAns ? 'riverAnsBB' : 'riverAbsBB';
    P[k] = P[k] || [0, 0, 0]; const b = +key.slice(6); P[k][b] = r3(P[k][b] + x);
  }
  for (const x of Object.values(fit.tn || {})) { P.turnCut = P.turnCut || { hu: [0, 0, 0], mw: [0, 0, 0] }; P.turnCut.hu = [0, 1, 2].map((b) => r3((P.turnCut.hu[b] || 0) + x)); }
  for (const [key, x] of Object.entries(fit.ck || {})) { P.ckCut = P.ckCut || [0, 0, 0]; const i = SI[key.split('.')[1]]; P.ckCut[i] = r3(P.ckCut[i] + x); }
  for (const [key, x] of Object.entries(fit.pf)) {
    const [, kind, b] = key.split('.');
    P.pfContShift = P.pfContShift || { open: [0, 0, 0, 0, 0], limp: [0, 0, 0, 0, 0] };
    P.pfContShift[kind][+b] = r3((P.pfContShift[kind][+b] || 0) + x);
  }
  for (const [key, m] of Object.entries(fit.rr)) {
    const b = +key.split('.')[1];
    const was = Array.isArray(P.heroRR) ? P.heroRR.slice() : [0, 1, 2, 3, 4].map(() => P.heroRR != null ? P.heroRR : 1);
    was[b] = r3(was[b] * m); P.heroRR = was;
  }
  for (const [key, x] of Object.entries(fit.open)) {
    const [, spot, hu, st] = key.split('.');
    P.openShift = P.openShift || {};
    const o = P.openShift[spot] || (P.openShift[spot] = {});
    const row = o[hu] || (o[hu] = [0, 0, 0]);
    row[SI[st]] = r3(row[SI[st]] + x);
  }
  for (const [key, x] of Object.entries(fit.rz)) { P.heroRaiseCut = P.heroRaiseCut || [0, 0, 0]; const i = SI[key.split('.')[1]]; P.heroRaiseCut[i] = r3(P.heroRaiseCut[i] + x); }
  const po = () => (P.pfOthers = P.pfOthers || { open: [0, 0, 0, 0, 0], limp: [0, 0, 0, 0, 0], rr: [1, 1, 1, 1, 1] });
  for (const [key, x] of Object.entries(fit.pfo || {})) { const [, kind, b] = key.split('.'); po()[kind][+b] = r3((po()[kind][+b] || 0) + x); }
  for (const [key, m] of Object.entries(fit.rro || {})) { const b = +key.split('.')[1]; po().rr[b] = r3((po().rr[b] != null ? po().rr[b] : 1) * m); }
  for (const [key, x] of Object.entries(fit.ro || {})) { P.othersRaiseCut = P.othersRaiseCut || [0, 0, 0]; const i = SI[key.split('.')[1]]; P.othersRaiseCut[i] = r3(P.othersRaiseCut[i] + x); }
  return P;
}

if (require.main === module && args.includes('--mark')) {
  const dumps = list('dump').map((s) => { const [n, d, e] = s.split(':'); return { n: +n, dump: d, entries: e }; });
  const real = loadHands(list('real'), { quiet: true });
  const W = opt('who', 'MARKP'), tag = opt('tag', 'mark'), id = opt('profile', 'mark');
  const from = opt('from', null) ? Date.parse(opt('from', null)) : null;
  // --to ISO (15 Dec, the one-day fits): real hands before this time only.
  const to = opt('to', null) ? Date.parse(opt('to', null)) : null;
  const { T, rc } = realMark(real, W, from, to);
  console.log(`${W}: real hands by table size ${JSON.stringify(rc)}; dumps: ${dumps.map((d) => d.n).join(', ')}`);
  const G = opt('group-who', null) ? realMark(real, opt('group-who', null), from, to).T : null;
  const { fit, rows } = fitMark(dumps, T, rc, tag, +opt('k', 10), +opt('min', 8), G);
  console.log(rows.join('\n'));
  const out = opt('out', null);
  if (out) {
    const base = JSON.parse(fs.readFileSync(opt('base', null), 'utf8'));
    // --profile '*' (v17r --group): the pooled fit moves every bot but hero
    const idsOut = id === '*' ? Object.keys(base).filter((k) => k !== 'hero') : [id];
    for (const k of idsOut) applyMark(base[k].params || base[k], JSON.parse(JSON.stringify(fit)));
    const P = base[idsOut[0]].params || base[idsOut[0]];
    fs.writeFileSync(out, JSON.stringify(base, null, 1));
    console.log(JSON.stringify({ cutShift: P.cutShift, ckCut: P.ckCut, riverAbsBB: P.riverAbsBB, riverAnsBB: P.riverAnsBB, turnCut: P.turnCut, pfContShift: P.pfContShift, heroRR: P.heroRR, openShift: P.openShift, heroRaiseCut: P.heroRaiseCut, pfOthers: P.pfOthers, othersRaiseCut: P.othersRaiseCut }));
    console.log('wrote ' + out);
  }
} else if (require.main === module && args.includes('--first-kc')) {
  const dumps = list('dump').map((s) => { const [n, d] = s.split(':'); return { n: +n, dump: d }; });
  const real = loadHands(list('real'), { quiet: true });
  const T = realTargets(real, [3, 4, 5, 6, 7, 8, 9]);
  const { fit, fitC, rows } = fitFirstKC(dumps, T, +opt('k', 10), +opt('min', 10), +opt('min-c', 3));
  console.log(rows.join('\n'));
  console.log(JSON.stringify({ cutFirstK: fit, cutFirstKC: fitC }));
} else if (require.main === module && args.includes('--first-k')) {
  const dumps = list('dump').map((s) => { const [n, d] = s.split(':'); return { n: +n, dump: d }; });
  const real = loadHands(list('real'), { quiet: true });
  const T = realTargets(real, [3, 4, 5, 6, 7, 8, 9]);
  const { fit, rows } = fitFirstK(dumps, T, +opt('k', 10), +opt('min', 10));
  console.log(rows.join('\n'));
  console.log(JSON.stringify({ cutFirstK: fit }));
} else if (require.main === module && args.includes('--by-size')) {
  const dumps = list('dump').map((s) => { const [n, d] = s.split(':'); return { n: +n, dump: d }; });
  const real = loadHands(list('real'), { quiet: true });
  const T = realTargets(real, [2, 3, 4, 5]);
  const prev = opt('prev', null); // add onto an earlier pfContShiftN (a second pass on dumps of bots playing with it)
  const { fit, rows } = fitBySize(dumps, T, +opt('k', 20), +opt('min', 10));
  console.log(rows.join('\n'));
  const base = JSON.parse(fs.readFileSync(opt('base', path.join(ROOT, 'test/sim/profiles-v14r.json')), 'utf8'));
  const anyP = Object.values(base).map((p) => p.params || p).find((P) => P.pfContShiftN);
  const was = prev ? JSON.parse(prev) : anyP ? anyP.pfContShiftN : null;
  if (was) for (const ns of Object.keys(fit)) for (const kind of ['open', 'limp']) for (let b = 0; b < 5; b++) {
    fit[ns][kind][b] = Math.round(((was[ns] && was[ns][kind][b]) || 0) * 1000 + fit[ns][kind][b] * 1000) / 1000;
  }
  console.log(JSON.stringify(fit));
  const out = opt('out', null);
  if (out) {
    for (const id of Object.keys(base)) { if (id === 'hero') continue; const P = base[id].params || base[id]; P.pfContShiftN = JSON.parse(JSON.stringify(fit)); }
    fs.writeFileSync(out, JSON.stringify(base, null, 1));
    console.log('wrote ' + out);
  }
} else if (require.main === module) {
  const dumps = list('dump').map((s) => { const [n, d, e] = s.split(':'); return { n: +n, dump: d, entries: e }; });
  const sizes = dumps.map((d) => d.n);
  const real = loadHands(list('real'), { quiet: true });
  const rc = {};
  for (const h of real) if (h.players && h.players.some((p) => p.hero)) rc[h.players.length] = (rc[h.players.length] || 0) + 1;
  const T = realTargets(real, sizes);
  const cells = {};
  for (const D of dumps) {
    const measured = JSON.parse(fs.readFileSync(D.entries, 'utf8')).length;
    const lines = fs.readFileSync(D.dump, 'utf8').trim().split('\n');
    const w = (rc[D.n] || 0) / measured;
    for (const ln of lines) {
      const d = JSON.parse(ln);
      const c = cellOf(d);
      if (!c) continue;
      d.wt = w;
      (cells[c] || (cells[c] = [])).push(d);
    }
  }
  const mean = (arr, f) => { let s = 0, ws = 0; for (const d of arr) { s += d.wt * f(d); ws += d.wt; } return s / ws; };
  const fit = { cutShift: { hero: { hu: [0, 0, 0], mw: [0, 0, 0] }, others: { hu: [0, 0, 0], mw: [0, 0, 0] } }, riverAbsShift: [0, 0, 0],
    pfContShift: { open: [0, 0, 0, 0, 0], limp: [0, 0, 0, 0, 0] }, heroRR: [1, 1, 1, 1, 1] };
  const rows = [];
  const minN = +opt('min', 20);
  for (const key of Object.keys(cells).sort()) {
    const t = T[key];
    const arr = cells[key];
    if (!t || t.n < minN) { rows.push(`${key.padEnd(14)} real ${t ? t.k + '/' + t.n : '-'}: too few, left at 0`); continue; }
    // shrink the target toward the bots' own share by a 10-answer prior, so thin cells move less
    const p = t.k / t.n;
    if (key.startsWith('pf.')) {
      // fold share by the continuing share's shift (fold falls as the shift grows)
      const [, kind, b] = key.split('.');
      const before = mean(arr, (d) => pfFold(d, 0));
      const target = (t.k + 10 * before) / (t.n + 10);
      const x = solve((c) => -mean(arr, (d) => pfFold(d, c)), -target, -0.5, 0.5);
      const xr = Math.round(x * 1000) / 1000;
      fit.pfContShift[kind][+b] = xr;
      rows.push(`${key.padEnd(14)} real ${p.toFixed(3)} (${t.n})  bots ${before.toFixed(3)} (${arr.length} decisions) -> ${mean(arr, (d) => pfFold(d, xr)).toFixed(3)}  shift ${xr >= 0 ? '+' : ''}${xr}`);
      continue;
    }
    const isAbs = key.startsWith('abs.');
    const f0 = (x) => mean(arr, (d) => (isAbs ? foldAbs(d, x) : foldWith(d, x)));
    const before = f0(0);
    const target = (t.k + 10 * before) / (t.n + 10);
    const x = solve(f0, target, -0.6, 0.6);
    const xr = Math.round(x * 1000) / 1000;
    if (isAbs) fit.riverAbsShift[+key.split('.')[1]] = xr;
    else { const [who, hu, b] = key.split('.'); fit.cutShift[who][hu][+b] = xr; }
    rows.push(`${key.padEnd(14)} real ${p.toFixed(3)} (${t.n})  bots ${before.toFixed(3)} (${arr.length} decisions) -> ${f0(x).toFixed(3)}  shift ${xr >= 0 ? '+' : ''}${xr}`);
  }
  // re-raises of hero's first raise by raise-to, on top of the fitted continuing shares
  for (let b = 0; b < 5; b++) {
    const key = `rr.${b}`, t = T[key];
    const arr = [].concat(cells[`pf.open.${b}`] || [], cells[`pf.limp.${b}`] || []);
    const cs = (d) => fit.pfContShift[d.limpers > 0 ? 'limp' : 'open'][b];
    if (!arr.length) continue;
    if (!t || t.n < minN) { rows.push(`${key.padEnd(14)} real ${t ? t.k + '/' + t.n : '-'}: too few, left at 1`); continue; }
    const p = t.k / t.n;
    const before = mean(arr, (d) => rrWith(d, 1, cs(d)));
    // re-raises are rare: a cell where the bots would re-raise under 5 times in the real number of answers can't tell
    if (before * t.n < 5) { rows.push(`${key.padEnd(14)} real ${t.k}/${t.n}, bots ${before.toFixed(3)}: too few expected, left at 1`); continue; }
    const target = (t.k + 10 * before) / (t.n + 10);
    const m = solve((x) => mean(arr, (d) => rrWith(d, x, cs(d))), target, 0.02, 3);
    fit.heroRR[b] = Math.round(m * 1000) / 1000;
    rows.push(`${key.padEnd(14)} real ${p.toFixed(3)} (${t.n})  bots ${mean(arr, (d) => rrWith(d, 1, 0)).toFixed(3)} -> ${mean(arr, (d) => rrWith(d, m, cs(d))).toFixed(3)}  heroRR ${fit.heroRR[b]}`);
  }
  console.log('real hands by table size: ' + JSON.stringify(rc) + '; dumps: ' + sizes.join(', '));
  console.log(rows.join('\n'));
  console.log(JSON.stringify(fit));
  const out = opt('out', null);
  if (out) {
    const base = JSON.parse(fs.readFileSync(opt('base', path.join(ROOT, 'test/sim/profiles-v12r.json')), 'utf8'));
    for (const id of Object.keys(base)) {
      if (id === 'hero') continue; // the hero profile is never seated (run.js lineup, --bot-params skip it too)
      const prof = base[id];
      const P = prof.params || prof;
      Object.assign(P, JSON.parse(JSON.stringify(fit)));
    }
    fs.writeFileSync(out, JSON.stringify(base, null, 1));
    console.log('wrote ' + out);
  }
}

module.exports = { realTargets, foldWith, foldAbs, rrWith, pfFold, realMark, fitMark, applyMark };
