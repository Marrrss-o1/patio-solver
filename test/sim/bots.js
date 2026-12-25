// Simulated opponents. Every bot is a `policy(view)` that returns its action probabilities, so the
// AIVAT correction in game.js knows exactly what it could have done.
//
//  - legacy bots (station, typical, maniac): the old simulators' rule bots, unchanged in distribution.
//  - home bots: amateur model calibrated to Marwin's friends (profiles.json, see calibrate.js).
//    Loose preflop, limps, min-raise wars, small and min bets, sticky calls with any pair or draw.
// Plus `baseline`, the old "simple solid regular" agent used as the comparison hero.
'use strict';
const E = require('../../src/engine.js');
const { keyed, normalizeWith } = require('./game.js');
// Big preflop raises (to more than 30bb) get the logs' cliff (see the facing-a-raise rule below); BOTCLIFF=0 turns it off.
const BOT_CLIFF = process.env.BOTCLIFF !== '0';

const RANKS = '23456789TJQKA';
const ORDER = {}; E.PREFLOP_ORDER.forEach((nm, i) => { ORDER[nm] = i; });
const className = (h) => {
  const a = Math.max(h[0] >> 2, h[1] >> 2), b = Math.min(h[0] >> 2, h[1] >> 2);
  return a === b ? RANKS[a] + RANKS[b] : RANKS[a] + RANKS[b] + ((h[0] & 3) === (h[1] & 3) ? 's' : 'o');
};
// Old simulators' preflop strength: 1 = AA, by class order.
const pfStrength = (h) => 1 - ORDER[className(h)] / 168;
// Share of all combos that rank above this hand (0 = AA), the way ranges are counted.
const pfPct = (h) => E.describeHero(h, []).topPercent / 100;
const sig = (x) => 1 / (1 + Math.exp(-x));
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
// A share x moved by odds o (x o / (1 - x + x o)), kept off 0 and 1.
const oddsS = (x, o) => { const q = Math.min(0.9999, Math.max(1e-4, x)); return (q * o) / (1 - q + q * o); };

// Postflop strength, cached per hand and board: made-hand percentile and draws.
const postCache = new Map();
function post(h, board) {
  const key = h[0] * 52 + h[1] + ':' + board.join(',');
  let r = postCache.get(key);
  if (r) return r;
  const hp = E.handPercentile(h, board);
  let outs = 0;
  if (board.length < 5) for (const d of E.describeHero(h, board).draws || []) outs += d.outs;
  r = { hp, outs, drawy: board.length < 5 && (E.describeHero(h, board).draws || []).some((x) => x.outs >= 7) };
  if (postCache.size > 50000) postCache.clear();
  postCache.set(key, r);
  return r;
}

// ---------- v8: strength within the bot's own range ----------
// The v7 bots continue, bet and raise by absolute strength (made-hand percentile against all hands), so where their
// range is weak (hero's big bets after they checked, raises of their bluffy bets) they fold far more than their usual
// rate, and where it is strong they hardly fold. The friends don't (audit 4 Nov: big heads-up bets folded 49% by the
// friends, 81% by the bots, read 50-57%). With `rel` (calling and raising) and `relBet` (betting when checked to) a
// v8 bot rebuilds its own range from its line this hand (its own policy replayed over every combo, game.js `hist`),
// finds its hand's quantile q in that range, and plays as if it held the hand at quantile q of its usual range in
// that spot (`REF`, measured on the bots' own ranges): hp + rel x (REF(q) - hp). rel 0 is the v7 bot exactly.
const NC = 1326, CA = new Uint8Array(NC), CB = new Uint8Array(NC);
{ let k = 0; for (let a = 1; a < 52; a++) for (let b = 0; b < a; b++) { CA[k] = a; CB[k] = b; k++; } }
const cidx = (x, y) => (x > y ? (x * (x - 1)) / 2 + y : (y * (y - 1)) / 2 + x);
let PCT = null;
const pctOf = (k) => { if (!PCT) { PCT = new Float64Array(NC); for (let j = 0; j < NC; j++) PCT[j] = pfPct([CA[j], CB[j]]); } return PCT[k]; };
// Tada bot (15 Dec): pfRank { conn, low, suit, from } re-ranks the hands below the top `from` share (pfPct): each gains
// conn if its ranks are 1-2 apart, low if both are 8 or lower, suit if suited, and the percentiles are counted again
// over all combos (`byClass` for a hand's class, `byCombo` by combo index). His shown hands after the flop hold more
// low connectors than a 77% range by equity (heads-up, 125 hands: ranks 1-2 apart 0.34 against the bot's 0.26, both 8
// or lower 0.26 against 0.17, a ten or higher 0.68 against 0.75), so the hands he folds are high-card offsuit junk.
const pfRankCache = new Map();
function pfRankMap(R) {
  const key = JSON.stringify(R);
  let m = pfRankCache.get(key);
  if (m) return m;
  const sc = new Float64Array(NC);
  for (let k = 0; k < NC; k++) {
    const a = CA[k] >> 2, b = CB[k] >> 2, g = Math.abs(a - b), p = pctOf(k);
    sc[k] = 1 - p + (p > (R.from || 0) ? (R.conn || 0) * (g >= 1 && g <= 2 ? 1 : 0) + (R.low || 0) * (Math.max(a, b) <= 6 ? 1 : 0) +
      (R.suit || 0) * ((CA[k] & 3) === (CB[k] & 3) ? 1 : 0) : 0);
  }
  const sorted = Float64Array.from(sc).sort();
  const byCombo = new Float64Array(NC), byClass = new Map();
  for (let k = 0; k < NC; k++) {
    let lo = 0, hi = NC; while (lo < hi) { const md = (lo + hi) >> 1; if (sorted[md] <= sc[k]) lo = md + 1; else hi = md; }
    byCombo[k] = (NC - lo) / NC;
    byClass.set(className([CA[k], CB[k]]), byCombo[k]);
  }
  m = { byCombo, byClass };
  pfRankCache.set(key, m);
  return m;
}
// Every combo's made-hand percentile (exactly handPercentile) and draw outs (as describeHero / post) on a board.
const tblCache = new Map();
function lowerBound(a, x) { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; }
function boardTable(board) {
  const key = board.join(',');
  let t = tblCache.get(key);
  if (t) return t;
  const n = board.length, dead = new Uint8Array(52);
  for (const c of board) dead[c] = 1;
  const hp = new Float64Array(NC).fill(-1), outs = new Uint8Array(NC), score = new Int32Array(NC);
  const buf = new Int32Array(8);
  for (let i = 0; i < n; i++) buf[i] = board[i];
  const live = [];
  const byCard = Array.from({ length: 52 }, () => []);
  for (let k = 0; k < NC; k++) {
    if (dead[CA[k]] || dead[CB[k]]) continue;
    buf[n] = CA[k]; buf[n + 1] = CB[k];
    score[k] = E.evaluate(buf, n + 2);
    live.push(k); byCard[CA[k]].push(k); byCard[CB[k]].push(k);
  }
  const sorted = Int32Array.from(live.map((k) => score[k])).sort();
  for (const k of live) {
    const sc = score[k];
    const lo = lowerBound(sorted, sc), hi = lowerBound(sorted, sc + 1);
    let below = lo, ties = hi - lo, total = live.length;
    for (const j of byCard[CA[k]]) { total--; if (score[j] < sc) below--; else if (score[j] === sc) ties--; }
    for (const j of byCard[CB[k]]) { if (j === k) continue; total--; if (score[j] < sc) below--; else if (score[j] === sc) ties--; }
    hp[k] = total ? (below + ties / 2) / total : 0.5;
  }
  if (n < 5) {
    const bo = new Int8Array(52);
    for (let x = 0; x < 52; x++) { if (dead[x]) continue; buf[n] = x; bo[x] = E.evaluate(buf, n + 1) >> 20; }
    for (const k of live) {
      const cat = score[k] >> 20;
      if (cat >= 5) continue;
      buf[n] = CA[k]; buf[n + 1] = CB[k];
      let fl = 0, sr = 0;
      for (let x = 0; x < 52; x++) {
        if (dead[x] || x === CA[k] || x === CB[k]) continue;
        buf[n + 2] = x;
        const c2 = E.evaluate(buf, n + 3) >> 20;
        if ((c2 === 5 || c2 === 8) && bo[x] < 5) fl++;
        else if (c2 === 4 && cat < 4 && bo[x] < 4) sr++;
      }
      outs[k] = (fl >= 7 ? fl : 0) + (sr >= 3 ? sr : 0);
    }
  }
  t = { hp, outs, live };
  if (tblCache.size > 400) tblCache.clear();
  tblCache.set(key, t);
  return t;
}
// Usual ranges: hp at quantiles 0, 0.05, ..., 1 of a bot's range, by street (flop, turn, river) and spot:
// open (checked to), face (facing a bet before betting or raising on the street), raised (re-raised after betting).
// Measured on the bots' own ranges by test/sim/v8-ref.js (test/sim/v8-ref.json; V8REF=<file> reads another).
const REF = (() => {
  try { return JSON.parse(require('fs').readFileSync(process.env.V8REF || require('path').join(__dirname, 'v8-ref.json'), 'utf8')); } catch (e) { return null; }
})();
const SPOTS = ['open', 'face', 'raised', 'openA', 'openC', 'openX'];
function refAt(st, spot, q) {
  const r = REF && REF[st] && REF[st][spot];
  if (!r) return q;
  const x = Math.max(0, Math.min(1, q)) * (r.length - 1), i = Math.min(r.length - 2, Math.floor(x)), f = x - i;
  return r[i] + f * (r[i + 1] - r[i]);
}
const spotOf = (v) => (v.toCall <= 0 ? 'open' : (v.seq[STREET_OF[v.street]] || []).some((x) => x === 'bet' || x === 'raise') ? 'raised' : 'face');
// Checked to, by the bot's own line on the street before (flop: preflop): A bet or raised, C only called, X neither.
const PREV_OF = { 3: 'pre', 4: 'flop', 5: 'turn' };
function openLine(v) {
  const pl = v.seq[PREV_OF[v.street]] || [];
  if (pl.some((x) => x === 'bet' || x === 'raise' || x === '3bet')) return 'openA';
  return pl.includes('call') ? 'openC' : 'openX';
}
// The REF entry a decision maps through: betting spots by line when the table has them (v8b), else 'open'.
const refSpot = (v) => { const s = spotOf(v); if (s !== 'open') return s; const l = openLine(v); return REF && REF[v.street - 3] && REF[v.street - 3][l] ? l : 'open'; };
// No range yet (every hand alike), and the quantiles worked out so far, by range and board (postCtx).
const ONES = new Float64Array(NC).fill(1), qCache = new WeakMap();
// Each combo's quantile in range W by made-hand percentile on this board (ties split), live combos only.
function rangeQuantiles(W, tbl) {
  const L = tbl.live.filter((k) => W[k] > 0);
  L.sort((a, b) => tbl.hp[a] - tbl.hp[b]);
  const q = new Float64Array(NC).fill(0.5);
  let tot = 0; for (const k of L) tot += W[k];
  if (!(tot > 0)) return q;
  let cum = 0;
  for (let i = 0; i < L.length;) {
    let j = i, w = 0; const h = tbl.hp[L[i]];
    while (j < L.length && tbl.hp[L[j]] === h) { w += W[L[j]]; j++; }
    const qq = (cum + w / 2) / tot;
    for (let m = i; m < j; m++) q[L[m]] = qq;
    // Combos not in the range (weight 0) at this strength get the same quantile, so any hand has one.
    cum += w; i = j;
  }
  // Hands outside the range: the quantile their strength would have.
  const hs = L.map((k) => tbl.hp[k]), cw = []; { let c = 0; for (const k of L) { c += W[k]; cw.push(c); } }
  for (const k of tbl.live) {
    if (W[k] > 0) continue;
    const i = lowerBound(hs, tbl.hp[k]);
    q[k] = i ? cw[i - 1] / tot : 0;
  }
  return q;
}
// ---------- legacy bots ----------
const LEGACY = {
  station: { vpip: 0.35, pfRaise: 0.9, threebet: 0.95, callRaise: 0.4, betHp: 0.8, bluff: 0.06, raiseHp: 0.96, callBase: 0.3, callSlope: 0.1, drawCall: true },
  typical: { vpip: 0.5, pfRaise: 0.85, threebet: 0.94, callRaise: 0.55, betHp: 0.75, bluff: 0.15, raiseHp: 0.94, callBase: 0.45, callSlope: 0.25, drawCall: true },
  maniac: { vpip: 0.3, pfRaise: 0.6, threebet: 0.85, callRaise: 0.45, betHp: 0.6, bluff: 0.35, raiseHp: 0.85, callBase: 0.4, callSlope: 0.15, drawCall: true },
};
function legacyBot(cfg) {
  return {
    policy(v) {
      const h = v.hand, toCall = v.toCall, pot = v.pot, bb = v.bb;
      if (v.street === 0) {
        const s = pfStrength(h);
        if (v.raises === 0) {
          const passive = s > cfg.vpip ? (toCall ? 'call' : 'check') : (toCall ? 'fold' : 'check');
          if (s > cfg.pfRaise) return [{ t: 'raise', to: 3 * bb + bb * v.limpers, p: 0.7 }, { t: passive, p: 0.3 }];
          return [{ t: passive, p: 1 }];
        }
        const passive = s > cfg.callRaise || (toCall <= 3 * bb && s > cfg.callRaise - 0.15) ? 'call' : 'fold';
        if (s > cfg.threebet && v.raises < 3) return [{ t: 'raise', to: v.cur * 3, p: 0.6 }, { t: passive, p: 0.4 }];
        return [{ t: passive, p: 1 }];
      }
      const { hp, drawy } = post(h, v.board);
      const tight = 0.03 * Math.max(0, v.nOpp - 1);
      if (toCall === 0) {
        const pv = hp > cfg.betHp + tight ? 0.7 : 0, pb = cfg.bluff / Math.max(1, v.nOpp);
        const pBet = 1 - (1 - pv) * (1 - pb);
        // Old bots bet (0.5 + 0.3 * uniform) x pot: four equal slices of that range.
        const out = [0.5375, 0.6125, 0.6875, 0.7625].map((f) => ({ t: 'raise', to: Math.round(f * pot), p: pBet / 4 }));
        out.push({ t: 'check', p: 1 - pBet });
        return out;
      }
      const f = toCall / Math.max(1, pot - toCall);
      const passive = hp > cfg.callBase + tight + cfg.callSlope * Math.min(f, 2) || (cfg.drawCall && drawy && f < 1.2) ? 'call' : 'fold';
      if (hp > cfg.raiseHp && v.raises < 3) return [{ t: 'raise', to: v.cur * 3, p: 0.5 }, { t: passive, p: 0.5 }];
      return [{ t: passive, p: 1 }];
    },
  };
}

// ---------- baseline: a simple solid regular (the old simulators' comparison agent) ----------
function baseline() {
  return {
    act(v) {
      const h = v.hand, toCall = v.toCall, pot = v.pot, bb = v.bb;
      const r = () => keyed(v.rk, v.seat, 991, v.nAct);
      if (v.n === 2) {
        if (v.street === 0) {
          const s = pfStrength(h);
          if (v.raises === 0) {
            if (v.isBtn) return s > 0.45 ? { t: 'raise', to: 2.5 * bb } : { t: 'fold' };
            return s > 0.75 ? { t: 'raise', to: 3.5 * bb } : { t: 'check' };
          }
          if (s > 0.92 && v.raises < 3) return { t: 'raise', to: v.cur * 3 };
          if (s > 0.55 || (toCall <= 2 * bb && s > 0.4)) return { t: 'call' };
          return { t: 'fold' };
        }
        const { hp, drawy } = post(h, v.board);
        if (toCall === 0) {
          if (hp > 0.78 || (drawy && r() < 0.5) || (v.pfAgg === v.seat && v.street === 3 && r() < 0.6)) return { t: 'raise', to: Math.round(0.66 * pot) };
          return { t: 'check' };
        }
        const f = toCall / Math.max(1, pot - toCall);
        if (hp > 0.94 && v.raises < 3) return { t: 'raise', to: v.cur * 3 };
        if (hp > 0.5 + 0.12 * Math.min(f, 2) || (drawy && f < 0.9)) return { t: 'call' };
        return { t: 'fold' };
      }
      const late = v.pos === 'late';
      if (v.street === 0) {
        const s = pfStrength(h);
        if (v.raises === 0) {
          if (s > (late ? 0.55 : 0.7)) return { t: 'raise', to: 3 * bb + bb * v.limpers };
          if (toCall === 0) return { t: 'check' };
          return s > 0.5 && v.limpers > 0 ? { t: 'call' } : { t: 'fold' };
        }
        if (s > 0.92 && v.raises < 3) return { t: 'raise', to: v.cur * 3 };
        if (s > 0.62 || (toCall <= 2 * bb && s > 0.45)) return { t: 'call' };
        return { t: 'fold' };
      }
      const { hp, drawy } = post(h, v.board);
      const tight = 0.04 * Math.max(0, v.nOpp - 1);
      if (toCall === 0) {
        if (hp > 0.8 + tight || (drawy && r() < 0.4) || (v.pfAgg === v.seat && v.street === 3 && v.nOpp === 1 && r() < 0.6)) return { t: 'raise', to: Math.round(0.66 * pot) };
        return { t: 'check' };
      }
      const f = toCall / Math.max(1, pot - toCall);
      if (hp > 0.95 && v.raises < 3) return { t: 'raise', to: v.cur * 3 };
      if (hp > 0.55 + tight + 0.12 * Math.min(f, 2) || (drawy && f < 0.8)) return { t: 'call' };
      return { t: 'fold' };
    },
  };
}

// ---------- home bots ----------
// Parameters (fractions of hands unless noted). Calibrated per friend by calibrate.js.
const HOME_DEFAULT = {
  // Preflop
  vpip: 0.62,        // plays (limps or raises) this share of hands first in
  pfr: 0.15,         // open-raises this share first in
  cont: 0.6,         // continues vs one raise of ~3bb with this share of hands
  contElast: 0.45,   // ... shrinking as (3bb / raise)^contElast
  limpCont: 0.85,    // after limping, continues vs a ~3bb raise with hands up to limpCont x VPIP (fitted to limpers' folds)
  threeBet: 0.1,     // re-raises one raise with this share of hands
  cont3b: 0,         // after open-raising, continues vs a re-raise with hands up to PFR + this (opens are soft-edged)
  rrDecay: 0.55,     // each further raise multiplies the re-raise share by this
  callBig: 0.4,      // continues vs a raise of 8bb or more (or a shove) with this share
  openBB: 4.4,       // open size in big blinds (plus one per limper)
  openShove: 0,      // share of their open-raises that are all-in instead
  rrMin: 0.5,        // share of re-raises that are min-raises (min-raise wars); the rest ~2.2x
  rrShove: 0,        // share of re-raises that are all-in (before rrMin splits the rest)
  // Postflop, per street [flop, turn, river]; thresholds are made-hand percentiles vs all hands
  val: [0.78, 0.8, 0.8],      // value-bet threshold when checked to
  bluff: [0.12, 0.1, 0.12],   // bets with nothing (heads-up; divided by opponents)
  semi: 0.45,                 // bets a strong draw (8+ outs) when checked to
  slow: 0.25,                 // checks a monster (98th percentile+) instead of betting
  call: [0.5, 0.55, 0.6],     // continue threshold facing a half-pot bet
  callSlope: 0.12,            // threshold rise per 1x pot of bet size, up to sizeCap (fitted, pooled, to folds by size)
  sizeCap: 0.65,              // bets above this share of the pot fold no more often (real friends: flat from ~2/3 pot)
  drawCall: 0.85,             // continues a strong draw facing up to a pot-size bet
  raise: [0.9, 0.92, 0.93],   // raise threshold facing a bet
  raiseProb: 0.55,            // raises this often above the threshold
  bluffRaise: 0.04,           // raises with a draw or nothing
  callMw: null,               // facing a bet multiway: threshold shift [first to answer, last after folds, after a call] (fitted, pooled)
  callHu: 0,                  // facing a bet heads-up: threshold shift (fitted, pooled; profiles without it keep 0)
  reRaise: 1,                 // after betting or raising on the street and being raised: re-raise share x this (fitted, pooled)
  lineBet: null,              // checked to on the turn / river: log-odds shift of betting by their own line on the street before,
                              // [called turn, bet turn, called river, bet river] (fitted, pooled; friends who called rarely lead)
  betSize: 0.5,               // typical bet, fraction of the pot
  sizeTell: 0.6,              // bigger bets with stronger hands (log-size per strength)
  minBet: 0.15,               // share of bets that are one big blind
  raiseX: 2.2,                // postflop raise to this multiple of the bet
  raiseMin: 0,                // share of postflop raises that are min-raises
  raiseShove: 0,              // share of postflop raises that are all-in
  sizeSd: 0.3,                // spread of bet sizes (log scale) around their usual size
  potSlope: 0,                // log bet size per log pot size (friends: about -0.5, pot-size bets in small pots, small ones in big)
  cbet: 1.8,                  // bluff multiplier on the flop as the preflop raiser
  mw: 0.035,                  // thresholds rise this much per extra opponent
  w: 0.05,                    // softness of the betting thresholds
  wc: 0.05,                   // softness of calling: larger = calls with weaker hands and folds some better ones
  commit: 0,                  // facing a bet after the flop: fold odds x exp(commit x share of their stack already in)
  commitCut: 0,               // the same habit on the share that folds: the continue cut moves so that the fold share's odds
                              // scale by exp(commitCut x share in). `commit` scales each hand's odds, which moves the fold
                              // share only for hands near the cut (about a third of the read's change at the fitted width).
  pfCommit: 0,                // 1: preflop, chips in of a quarter of a big raise-to or more lift the cliff (see above)
  rrStick: 0,                 // > 0: preflop, a bot whose own raise was a re-raise continues at least this often facing a further
                              // raise, whatever its hand and the size (logs to 27 Nov: such players folded 3 of 42, 1 of 9 above 30bb)
  // Hero's big pots after a passive flop (v7 bots; all off by default). In the logs a friend who checked or called the
  // flop against hero and then put 15bb+ in shows a hand at 0.74 of the read's range (n 23), against 0.51 in pots
  // without hero and about 0.61 for the v6 bots. When hero is still in the hand, the bot did not bet or raise the flop
  // and its chips in would reach hpPut big blinds: facing a bet the continue cut moves up by hpCall, its softness wc is
  // multiplied by hpWc and the draw floor by hpDraw; checked to, bluffs and semi-bluffs are multiplied by hpBluff.
  // hpFlop: 1 applies it on the flop too (facing hero's flop bet; there "passive" means not yet aggressive).
  hpCall: 0, hpWc: 1, hpDraw: 1, hpBluff: 1, hpPut: 15, hpFlop: 0,
  // Big pots (v7): facing a bet with the pot at bigPot big blinds or more, the continue cut moves up by bigCall. The v6
  // bots fold to bets in 15bb+ pots 8-10 points less than main's read (twin logs, n 400-1,200 per run) where the friends
  // fold as the read says (0.434 vs 0.438 against each other, n 371; 0.495 vs 0.474 against hero, n 109).
  bigCall: 0, bigPot: 15,
  // v8 (see boardTable / REF above): strength within their own range for calls and raises (rel) and bets (relBet),
  // 0 = absolute strength as in v7; raisedCut moves the continue cut of a player re-raised after betting or raising on
  // the street (fitted, pooled: friends fold 19% there, v7 bots 33%).
  rel: 0, relBet: 0, raisedCut: 0,
  // v8: heads-up from the start of the street, the continue cut also moves by callHuLog x ln(size / 0.5) (sizes 0.1 to
  // 1.5 pot; fitted, pooled): friends answer a third-pot bet heads-up about like a 2/3-pot one (fold 33-44% from 0.28
  // to 0.9 pot), the v7 bots folded 22% to third-pot and 52% to 0.7-0.9 pot bets.
  callHuLog: 0,
  // v8: the continue cut also moves by potCall x ln(pot / 10bb) (fitted, pooled). At the same fraction of the pot friends
  // fold a little more in big pots (25-110% pot bets: 44% in pots under 10bb, 50% at 20bb+); range-relative bots don't.
  potCall: 0,
  heroRiverAbs: 0, heroRiverW: 0.02, heroRiverHU: 0,   // v9: answers to hero's river bets by absolute strength (0: off)
  heroRiverFloor: 0,   // v13: 1 = heroRiverAbs is a floor only (made hands call; the rest answer as read)
  jam: 0, jamK: 1.52, jamTop: 0.7, jamMax: 0.3,        // v10: wide all-in re-raises over one raise, by stack depth (0: off)
  // jamBy { at, wide: [a, b], tight: [c, d], top } (25 Dec; null: off, bit-identical): both kinds of all-ins over a raise by curves in the
  // effective stack s in bb, in place of jam / jamK / jamMax and rrShove / rrShoveDepth. Facing one raise the wide kind (up to
  // jamTop x VPIP) in sig(a + b ln(s / at)) of the spots; of their re-raises the top `top` of hands goes all-in in sig(c + d ln(s / at)).
  // The v19r regulars shove over a raise 61 times where the friends did 21 at the same 4,188 decisions with 60 to 200bb behind, and
  // lighter (88+, AJ+ and KQs are 0.26 of it at 60-100bb and 0.65 from 100bb; 14 of the 16 hands the friends showed). Fitted on 5,796
  // decisions: { at: 50, wide: [-4.05, -2.27], tight: [-1.51, -0.35], top: 0.07 } (0.43 and 0.73).
  jamBy: null,
  // openRR { hu | mw: [a, b, r] } (25 Dec; null: off, bit-identical): the bot raised first, hero re-raised and nobody else is left. It folds
  // sig(a + b ln(raise-to / 15bb)) of the hands it opens there, the weakest, and re-raises with the share r of them, the strongest; hu at
  // tables of two, mw at bigger ones. The friends: 0 of 14 folded and 3 re-raised at tables of two, 0.10 and 0.08 at bigger ones (48), where
  // the bots of 24 Dec's two-player tables fold 0.83 (Tada's) and 0.15 (Mark's).
  openRR: null,
  heroHuCut: 0,                                       // v11: heads-up flop and turn answers to hero's bets fold more (0: off)
  leadHu: null,                                       // v12: [flop, turn] scale on heads-up leads into the aggressor (null: off)
  // v14 (table check, 11 Nov; null / 1: off). cutShift: answers to a first bet after the flop move the continue cut by
  // { hero | others: { hu | mw: [under 45%, 45-85%, 85%+ of the pot] } }, by who bet, heads-up or multiway at the bet and
  // the bet's size. riverAbsShift: the same by size for the heroRiverAbs threshold (hero's river bets). heroRR: preflop
  // re-raise share x this facing a raise by the hero seat (a number, or one per raise-to bucket: up to 2.5bb, 3.5, 5, 8,
  // more). pfContShift: { open | limp: [same buckets] } added to the continuing share facing hero's first raise.
  // Friends re-raise Marwin's raises about half as often as each other's, less the bigger he raises, fold to his
  // min-raises as often as to his big ones, and answer his bets by size in a shape the v12r bots don't have
  // (test/sim/table-check.js; fitted by test/sim/fit-v14.js).
  cutShift: null, riverAbsShift: null, heroRR: 1, pfContShift: null,
  // v15 (11 Nov): pfContShiftN { '2' | '3' | '4' | '5': { open | limp: [5 buckets] } } on top of pfContShift, by the
  // players dealt in (5 = 5 or more). The friends defend Marwin's opens wider heads-up than 4-handed (folds to his
  // 3.5-5bb opens, all logs to 10 Nov: heads-up 0.38, 3-handed 0.57, 4-handed 0.79), which the bots' position rule
  // doesn't give and v14's one set for every table size averaged out (test/sim/fit-v14.js --by-size).
  pfContShiftN: null,
  // v17 (2 Dec): cutFirstK { '2' | '3': [under 45%, 45-85%, 85%+ of the pot] }: the first answers (nobody has called or
  // raised yet) to hero's first flop or turn bet with that many opponents at the bet (3 = 3 or more) move the continue
  // cut by this on top of cutShift. Friends' first answers to Marwin's flop and turn bets of 85%+ of the pot fold 0.63
  // into two players (n 54) and 0.95 into three or more (n 20); cutShift's one multiway row pools both (MW_BET_SLOPE,
  // engine.js). Fitted by test/sim/fit-v14.js --first-k.
  cutFirstK: null,
  // 10 Dec (MW_BET_SLOPE.chip's habit bots): cutFirstKC { '2' | '3': [size bucket][bet in bb: under 8, 8-25, 25+] }, on
  // top of cutFirstK, the same first answers by the bet's size in chips. The friends fold more to big bets mostly when
  // they cost them a lot: first answers to Marwin's 85%+ bets into 3+ players fold 0.64 under 8bb (n 14), 0.91 at 8-25bb
  // (11), 6 of 6 above; into two 0.53 / 0.73 / 0.67 (32 / 30 / 12) (all logs to 10 Dec; MW_BET_SLOPE.chip, engine.js).
  // Fitted by fit-v14.js --first-kc. Off in every profile in this repo.
  cutFirstKC: null,
  // v16 (11 Nov): sizeSt [flop, turn, river] moves the bet-size target (log of the pot share) by street. The friends'
  // first bets after the flop by others than Marwin, all logs to 10 Nov, against v15r bots at the same pot (in big
  // blinds): flop +0.05, turn -0.04, river +0.33 (n 285; after calling the turn +0.45, n 51) in log size, so the bots'
  // river bets were about 0.7x the friends' (median 33% of the pot against 68%). Every friend with 12+ river bets bets
  // bigger there than on the flop and turn (+0.23 to +0.63, pot-adjusted), the bots not at all, so one river offset for
  // every bot: v16r has [0, 0, 0.55] (0.55 to move the bots' log size by about 0.3, since the size grid is capped).
  sizeSt: null,
  // Mark bot (9 Dec, Mark mode; all off by default). tag: a label written on this bot's BOT_DUMP lines, so the fit can pick
  // one player's decisions (test/sim/fit-v14.js --mark). openShift { first | hero | others: { hu | mw: [flop, turn,
  // river] } }: checked to (nobody has bet the street), the log-odds of betting move by this when nobody has acted on the
  // street yet (first), when hero has checked (hero), or when only others have (others); Mark bet the turn 10% after
  // Marwin's strong turn checks (read 42%) and 51-60% first to act. riverAbsBB [under 8bb, 8-25bb, 25bb+]: the
  // heroRiverAbs threshold also moves by the size of hero's river bet in big blinds (Mark since 21 Nov folds all but
  // strong hands to 25bb+ river bets and calls small ones light). sizeTellSt [flop, turn, river]: sizeTell by street
  // (null keeps sizeTell; his 15bb+ river bets were weak 1 time in 30 at showdown). heroRaiseCut [flop, turn, river]:
  // after betting or raising the street and getting raised by hero, the continue cut moves by this (he folded 10 of 15 to
  // Marwin's river raises, read 32%).
  tag: null, openShift: null, riverAbsBB: null, sizeTellSt: null, heroRaiseCut: null,
  // v17r (10 Dec): raiseSz, the raise share over a street's first bet by size (see facing a bet); null: off.
  raiseSz: null,
  // v17r: pfOthers { open | limp: [5 raise-to buckets], rr: [5] }: answers to a first preflop raise by anyone but hero,
  // as pfContShift (added to the continuing share) and heroRR (the re-raise share x rr) do for hero's. Since 21 Nov the
  // friends re-raise each other's 3.5-5bb opens 0.085 (n 213) and 3.5-5bb raises over limpers 0.049 (162), about as they
  // re-raise Marwin's (0.053, 0.032), where the bots re-raised them 0.152 and 0.138 (heroRR took the bots' re-raises of
  // hero's raises down to the friends', but not of each other's). othersRaiseCut [flop, turn, river]: added to the
  // continue cut of a bot that bet or raised the street and is raised by someone other than hero (heroRaiseCut is
  // hero's). Friends who bet and got raised by another friend folded 0.27 (n 142) where the bots folded about 0.5.
  // Null keeps the old rules (bit-identical).
  pfOthers: null, othersRaiseCut: null,
  // 25 Dec: openFold { to, d }: a table of two, hero opened first in to under `to` big blinds and this bot just called: its folds to
  // hero's bets after the flop move by d (log-odds), taken from the calls; raises, its own bets and every other pot stay as they are.
  // His own bot (Tada, two-player hands) asked about the 44 real bets in such pots folds 0.39 where he folded 0.43. Null: off.
  openFold: null,
  // Mark bot 2 (9 Dec, Mark mode part 3; off by default). bigWeak { put, cut, mult: [flop, turn, river] }: a first bet on
  // that street that brings the bot's chips in the hand to put big blinds or more is made mult times as often with a hand
  // that beats under cut of all hands (the rest of those bets become checks). Mark's river first bets with 15bb+ in were
  // weak hands (under 0.4) 2 times in 74 at a showdown where his read said 0.16; the plain Mark bot's 0.15-0.20 (read
  // 0.17), since its bets barely depend on strength (betw 0.3).
  bigWeak: null,
  // Tada bot (15 Dec, Tada mode; off by default and bit-identical off). ckCut [flop, turn, river]: facing hero's first bet
  // of the street heads-up after the bot checked first, the continue cut moves by this in place of cutShift.hero.hu (flop,
  // turn), and the river's answer line (riverAns or heroRiverAbs) by ckCut[2]. Tada folds to Marwin's flop and turn bets
  // 0.16 / 0.07 before he has acted (Marwin out of position) and 0.61 / 0.53 after checking first (river 0.87), so one
  // cut per size can't give both. riverAnsBB [under 8bb, 8-25bb, 25bb+]: riverAns's line also moves by the size of hero's
  // river bet in big blinds (riverAbsBB does this for heroRiverAbs only, which riverAns replaces).
  ckCut: null, riverAnsBB: null,
  // pfRank: see pfRankMap (null: the hands' order by pfPct).
  pfRank: null,
  // clsOpen { first | hero: [[strong, med, draw, air] flop, turn, river] }: heads-up and checked to, first to act (first) or
  // after hero's check (hero), the log-odds of betting move by this for the hand's class (strong: beats 0.7+ of all hands
  // on the board, med 0.4-0.7, draw: under 0.4 with a draw, air), after openShift. Tada's bets there depend on strength far
  // more than the bot's level shifts allow: first to act on the flop he bet 29 of 30 strong hands and 10 of 10 draws, 5 of
  // 15 air (the bot 0.83 / 0.73 / 0.71); after hero's river check he bets strong hands and air and checks medium ones.
  clsOpen: null,
  // v17r (10 Dec): sbPlay { hu | mw: [play, raise] }: in the small blind with nobody raised yet (heads-up the small blind
  // is the button and acts first), the bot plays (completes or raises) its top `play` share of hands and raises its top
  // `raise` share, in place of VPIP and PFR. The friends since 21 Nov play 0.87 of their small blinds 3+ handed
  // (complete 0.66, raise 0.21, n 547) and 0.80 heads-up (n 300), where the bots played their VPIP (about 0.6). Null keeps
  // the old rule (bit-identical).
  sbPlay: null,
  // pfU { r, f } (14 Dec, run.js --session; exploiters.js driftBot): log-odds offsets on this hand's preflop style. Raising
  // (the open / small-blind raise cut, the re-raise share) x e^r in odds; folding (1 - the play cut first in, 1 - the
  // continuing share facing a raise, after every shift) x e^f. Null: as before.
  pfU: null,
  // limpRR [facing hero, facing others] (23 Dec; null: off, bit-identical): a limper's re-raises of the first raise x this.
  // All logs to 15 Dec: friends who limped re-raised hero's first raise 0.020 of the time (n 833) and each other's 0.034
  // (647); the v19r bots 0.06 to 0.11, which punishes hero's raises over limpers where the friends don't.
  limpRR: null,
  // overLimp { odds: { 3, 4, 5 }, size } (23 Dec; null: off, bit-identical): with a limper in and nobody raised yet, the share
  // the bot raises x odds[players at the table, 5 for five or more] in odds, and its raise-to x size. First answers over
  // limps, all logs to 15 Dec: friends raise 0.167 / 0.177 / 0.273 of the time at 3 / 4 / 5+ players (n 544 / 819 / 977) to a
  // median 4bb; the v19r bots' own policy over one limp 0.24 / 0.17 / 0.22, to 5bb.
  overLimp: null,
  // huFold [over a limp, first in, slope] (23 Dec; null: off, bit-identical): at a two-player table, facing hero's first
  // raise with chips behind (at least half the call left after it), the bot folds sigmoid(x + slope x ln(raise-to / 4bb)) of
  // its hands, x by whether it limped, in place of its size buckets, which fold less to an open of 8 to 10bb than to one of
  // 3bb. All logs since 30 Nov (456 answers): friends fold 0.08 after limping to 3.6-5.1bb (n 159), and 0.12 / 0.26 / 0.24
  // to opens of 2.6-3.6 / 3.6-5.1 / 5.1-8.1bb (33 / 69 / 154): [-2.44, -1.39, 0.78]. The v19r bots 0.23, and 0.44 / 0.39 /
  // 0.34. Beyond 8bb nobody has been asked with chips behind but 5 times (3 called 12.5 to 25.5bb), so a test of bigger
  // raises there needs a steeper slope too.
  huFold: null,
  // huLimp [x, slope] (24 Dec; null: off, bit-identical): at a two-player table, facing hero's first raise over its own limp with
  // chips behind, the bot folds sigmoid(x + slope x ln(raise-to / 4bb)) of the hands it limps. (huFold's share is of all hands, and
  // a limper holds none of the worst third: its 0.08 at 4bb came out as 0.001 to 0.05 of the limps.) Friends since #2500: 5 folds
  // in 138 raises to 4bb; to 8-10bb nobody has been asked there, the friends learned from their logs fold 0.15 / 0.20. [-2.94, 1.7]
  // gives 0.05 / 0.15 / 0.20 at 4 / 8 / 10bb, [-2.94, 2.53] a friend who folds 0.23 / 0.35 to the big ones.
  huLimp: null,
  // limpBig n (23 Dec; null: off, bit-identical): a bot that limped and faces the first raise with less than n big blinds to
  // call answers it by the ordinary rule and its size row for 5.5 to 8bb, in place of the big-raise rule that starts at 8bb to
  // call. That rule makes a limper's folds jump from 0.49 at 8bb to 0.57-0.64 at 9 to 10bb (limpRR and overLimp on); the friends
  // who limped at tables of three or more fold 0.47 to hero's raises to 7-9bb (n 43) and 0.53 to anyone's to 8-12bb (47), 0.93
  // to 12-20bb (15). With 12: 0.48-0.53 at 9bb, 0.51-0.56 at 10bb, 0.56-0.61 at 12bb, and nothing else moves. [n, d]: the
  // same with d added to the share that continues from a raise to 7bb on, for a check of what those few answers could hide.
  limpBig: null,
  // v17r (10 Dec): pfRaiseW: how soft the line between raising and limping (or calling) is, in shares of all hands (the
  // usual edge is 0.04). Unraised the bot raises with probability sigmoid((c - pct) / pfRaiseW), capped by its playing
  // share, and facing one raise re-raises with sigmoid((c' - pct) / (0.7 pfRaiseW)), capped by its continuing share, with
  // c and c' set so that the raise and re-raise shares don't move. A wide edge makes strong hands limp and call some of
  // the time and weaker ones raise. Shown hands since 21 Nov (unraised, hands played): the most aggressive regular raised
  // 0.96 of his top 3% and 0.36 of his bottom 40%; the passive ones 1 of 47 (PFR 0.02) and 6 of 60 (0.03) with no lean to
  // their strong hands, where the bots raised exactly their top PFR share. Null keeps the old rule (bit-identical).
  pfRaiseW: null,
  // v17r: pfTrap t: a share t of those raises (and re-raises) is drawn from the whole playing (continuing) range instead,
  // so every hand played raises at least t x PFR / VPIP of the time and the strongest at most 1 - t + t x PFR / VPIP;
  // the shares don't move. Fitted with pfRaiseW on the shows: the group's best is t 0.5 with an edge of 0.06
  // (-701.9 nats over 1,432 shown choices, against -865.8 for the edge alone and -1,255 for the old rule).
  pfTrap: null,
  // v18r (10 Dec): bigOpen, opens to 12bb or more by depth. openShove is each player's share of opens to 12bb+ in the
  // logs, at the depths they played, and the bot made all of them all-in at the sim's 150bb with any hand it raises:
  // v17r bots open-shoved 150bb in 3.6% of all hands (shown T2s, K3o, Q4o...), and hero's premium hands facing a raise
  // read +27bb a hand against them, +13bb at the table. The friends make big opens all-in when short and keep chips
  // behind when deep (all logs, opens by players other than hero, effective stack: under 40bb 36 of 92 opens were 12bb+,
  // 35 all-in; 40-80bb 31 of 190, 23; 80-125bb 25 of 321, 9; 125bb+ 26 of 518, 2). With x = ln(eff / x0), eff the
  // smaller of the bot's stack and the deepest other's in big blinds: P(big) = sigmoid(a + b x), the player's own level a
  // (normal prior sd 0.6 around the group); all-in with sigmoid(c + d x) of those; otherwise raise-to ln(bb) ~ N(e + g x,
  // s) (three points), at least 12bb, all-in from 60% of the stack. Null keeps openShove (bit-identical).
  bigOpen: null,
  // v18r: rrShoveDepth [c, d, x0]: the all-in share of re-raises the size rule doesn't already make all-in is
  // sigmoid(c + d ln(eff / x0)) in place of the flat rrShove (logs, 3-bets by players other than hero not forced all-in
  // by size: under 40bb 13 of 22 all-in, 40-80bb 13 of 43, 80-125bb 5 of 64, 125bb+ 6 of 147; the flat rrShove was
  // 0.086 at every depth). Null keeps rrShove.
  rrShoveDepth: null,
  // v18r: pf3b, the first answer to the first re-raise before the flop by role, in place of callBig (the share of all
  // hands that continues against any raise to 8bb+). Friends, all logs, 3+ handed, re-raises to 30bb or less, continue
  // against hero's / everyone else's: cold (no chips in by choice) 0.23 (n 48) / 0.41 (121), limpers 0.18 (17) / 0.44
  // (77), callers of the open 0.46 (13) / 0.80 (50), the opener 0.87 (54) / 0.94 (109); above 30bb cold 0.13 (30),
  // limpers 0.17 (12), callers 0.22 (18), openers 0.48 (29). v17r bots continued against hero's re-raises 0.65 cold, 0.90
  // as limpers and 0.86 as callers (callBig's cut, up to 0.66 of all hands, covers most of a limper's range), so hero's
  // re-raises with premium hands read +27bb a hand against them and +13bb at the table. { cold, limp, call, open:
  // [against hero, against others], big: { cold, limp, call, open } above 30bb }: the share of the role's range that
  // continues (cold: of all hands; limpers: of the hands between their raise and play cuts; callers: of their playing
  // hands below their re-raise share; openers: a top cut of q x their raise share, so above 1 when pfTrap spreads their
  // raises), calibrated on simulated hands to the friends' rates (cal3b.js, research files); rr [opener, others]
  // multiplies their re-raise share there (friends 4-bet 0.15 as the opener, 0.03 otherwise). Null keeps callBig
  // (bit-identical).
  pf3b: null,
  // v18r: pfBig1 { open: [to 30bb, above], limp: [to 30bb, above], cb }, the first answer to someone else's first raise
  // to 8bb+ (a big open, or a big raise over limpers): the share of all hands that continues (a limper: of the hands
  // between their raise and play cuts), x the bot's callBig / cb (0.6-1.5), in place of callBig's cut plus pfOthers'
  // top bucket. Friends since 21 Nov, 3+ handed, continue against others' 8bb+ opens 0.34 (n 62) up to 30bb and 0.23
  // (30) above, against 8bb+ raises over limpers 0.39 (54) and 0.16 (31); the v17r bots 0.66-0.75 up to 30bb (fitted when
  // their big opens were 150bb shoves, where the cliff folds nearly everything). Null keeps the old rule (bit-identical).
  pfBig1: null,
  // v19r (10 Dec night): riverAns { a, bb, mw, mwBB, w }, the answer to hero's first river bet by the hand's strength,
  // in place of heroRiverAbs's sharp line there: continue with sigmoid((hp - T) / w), T = a + bb x l + (multiway at the
  // bet: mw + mwBB x l), l = ln(the bet in big blinds / 8), the bet capped to 1-200bb; hp the hand's share of all hands it
  // beats on the board. The friends answer by strength, but softly: since 21 Nov a fifth of their calls of Marwin's river
  // bets were hands under 0.45 (heads-up, n 49; 31 Oct - 20 Nov the same) where the v18r bots' 0.55 line let 3% through,
  // and they fold some made hands to big bets (heads-up 0.61 at 25bb+). Fitted on their answers by maximum likelihood,
  // folds against the bots' own hand distribution there (fitriver.js, research files): v18r's rule -146.1 nats over 136
  // answers, this -76.2; on 121 answers from before 21 Nov that no fit saw, -129.2 against -77.5. a is each player's own
  // (the group's 0.473 moved by their answers, shrunk). Hero's river raises keep heroRiverAbs. turnCut { hu | mw: [under
  // 45%, 45-85%, 85%+ of the pot] }: added to the continue cut answering hero's first turn bet, by heads-up or multiway
  // at the bet and size; the friends fold to Marwin's turn bets into 2+ players 0.51 (n 76) where the v18r bots folded
  // 0.38 (cutShift and cutFirstK pool the flop, which is on target, with the turn). Null keeps the old rules
  // (bit-identical).
  riverAns: null, turnCut: null,
};
// BOT_DUMP=<file>: one JSON line per bot answer to a first bet after the flop and per answer to a preflop raise, with
// what decided it, so the v14 shifts can be fitted offline (test/sim/fit-v14.js).
const BOT_DUMP = process.env.BOT_DUMP || null;
const dump = (o) => { if (BOT_DUMP) require('fs').appendFileSync(BOT_DUMP, JSON.stringify(o) + '\n'); };
const sizeBucket = (f) => (f < 0.45 ? 0 : f < 0.85 ? 1 : 2);
const bbBucket = (b) => (b < 8 ? 0 : b < 25 ? 1 : 2);
const pfBucket = (toBB) => (toBB <= 2.5 ? 0 : toBB <= 3.5 ? 1 : toBB <= 5 ? 2 : toBB <= 8 ? 3 : 4);
const SIZES = [0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5];
// With a wide spread (sizeSd above 0.45, as the real friends bet) the grid reaches tiny bets and 2x overbets too.
const SIZES_WIDE = [0.08, 0.12, 0.18, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2];

const STREET_OF = { 3: 'flop', 4: 'turn', 5: 'river' };
// v17r pfRaiseW: the cut c at which sigmoid((c - p) / ws), capped by the playing share sigmoid((play - p) / w), raises as
// many hands as the old rule (cut r, edge wOld, default w, same cap) does (p uniform on 0-1; 400-point grid, bisection), memoised.
const SOFT_CUT = new Map();
function softCut(r, play, w, ws, wOld) {
  wOld = wOld || w;
  const key = r.toFixed(4) + '|' + play.toFixed(4) + '|' + w + '|' + ws + '|' + wOld;
  let c = SOFT_CUT.get(key);
  if (c !== undefined) return c;
  const share = (x, e) => { let s = 0; for (let i = 0; i < 400; i++) { const p = (i + 0.5) / 400; s += Math.min(sig((x - p) / e), sig((play - p) / w)); } return s / 400; };
  const target = share(r, wOld);
  let lo = -4, hi = 2;
  for (let it = 0; it < 50; it++) { const m = (lo + hi) / 2; if (share(m, ws) < target) lo = m; else hi = m; }
  c = (lo + hi) / 2;
  SOFT_CUT.set(key, c);
  return c;
}
// The old rule's raise share (cut r, edge wOld, capped by the playing share) over all hands, memoised (v17r pfTrap).
const SOFT_SHARE = new Map();
function softShare(r, play, w, wOld) {
  wOld = wOld || w;
  const key = r.toFixed(4) + '|' + play.toFixed(4) + '|' + w + '|' + wOld;
  let v = SOFT_SHARE.get(key);
  if (v === undefined) { v = 0; for (let i = 0; i < 400; i++) { const p = (i + 0.5) / 400; v += Math.min(sig((r - p) / wOld), sig((play - p) / w)); } v /= 400; SOFT_SHARE.set(key, v); }
  return v;
}
function homeBot(params) {
  const P = Object.assign({}, HOME_DEFAULT, params || {});
  const pfMap = P.pfRank ? pfRankMap(P.pfRank) : null;
  const posMul = { early: 0.85, late: 1.15, blinds: 1.0 };
  // openFold: whether this hand is such a pot, from the bot's own first decision (set by policy, read by act).
  let smallOpen = false;
  const isSmallOpen = (v) => {
    const e = v.street > 0 && v.n === 2 && (v.hist || [])[0], u = e && e.v;
    return !!(u && u.street === 0 && u.raises === 1 && !u.limpers && u.pfAgg === v.heroSeat && e.did.t === 'call' && u.cur < P.openFold.to * u.bb - 1e-9);
  };
  // Nobody raised yet: how likely the bot plays a hand, and raises it. sbRow: P.sbPlay's shares in the small blind; olx: P.overLimp's.
  function unraised(pct, pm, sbRow, olx) {
    const w = 0.04;
    let rTop = sbRow ? sbRow[1] : P.pfr * pm, playTop = Math.min(0.97, sbRow ? sbRow[0] : P.vpip * pm);
    if (P.pfU) { playTop = Math.min(0.97, 1 - oddsS(1 - playTop, Math.exp(P.pfU.f))); rTop = Math.min(playTop * 0.99, oddsS(rTop, Math.exp(P.pfU.r))); }
    if (olx != null) rTop = Math.min(playTop * 0.99, oddsS(rTop, olx));
    let pR = sig((rTop - pct) / w);
    const pPlay = Math.max(pR, sig((playTop - pct) / w));
    if (P.pfRaiseW > 0) pR = Math.min(pPlay, sig((softCut(rTop, playTop, w, P.pfRaiseW) - pct) / P.pfRaiseW));
    if (P.pfTrap > 0) pR = (1 - P.pfTrap) * pR + P.pfTrap * Math.min(1, softShare(rTop, playTop, w) / Math.max(1e-6, softShare(1, playTop, w))) * pPlay;
    return [pPlay, pR];
  }
  // huLimp: the cut that keeps a share s of the hands the bot limps in the small blind of a two-player table.
  const limpCuts = new Map();
  function limpCut(s, pm) {
    const key = [Math.round(s * 2000), pm, P.pfU ? P.pfU.f : 0, P.pfU ? P.pfU.r : 0].join(); let c = limpCuts.get(key); if (c !== undefined) return c;
    const L = []; let T = 0, lo = 0, hi = 1.4; for (let j = 0; j < 200; j++) { const p = (j + 0.5) / 200, [play, raise] = unraised(p, pm, P.sbPlay ? P.sbPlay.hu : null, null); L.push([p, play - raise]); T += play - raise; }
    for (let k = 0; k < 30; k++) { c = (lo + hi) / 2; let t = 0; for (const [p, q] of L) t += q * sig((c - p) / 0.04); if (t < s * T) lo = c; else hi = c; }
    limpCuts.set(key, c); return c;
  }
  // openRR: the cut (edge w) that keeps a share s of the hands the bot opens in this seat.
  const openCuts = new Map();
  function openCut(s, w, pm, sbRow, olx) {
    const key = [Math.round(s * 2000), w, pm, sbRow ? sbRow.join('/') : '', olx, P.pfU ? P.pfU.f + '/' + P.pfU.r : ''].join(); let c = openCuts.get(key); if (c !== undefined) return c;
    const L = []; let T = 0, lo = -0.5, hi = 1.5; for (let j = 0; j < 400; j++) { const p = (j + 0.5) / 400, q = unraised(p, pm, sbRow, olx)[1]; L.push([p, q]); T += q; }
    for (let k = 0; k < 40; k++) { c = (lo + hi) / 2; let t = 0; for (const [p, q] of L) t += q * sig((c - p) / w); if (t < s * T) lo = c; else hi = c; }
    openCuts.set(key, c); return c;
  }
  // The small blind's row of sbPlay and overLimp's odds for this seat before anybody has raised.
  const sbRowOf = (v) => (P.sbPlay && v.seat === (v.n === 2 ? v.btn : (v.btn + 1) % v.n) ? P.sbPlay[v.n === 2 ? 'hu' : 'mw'] : null);
  const overLimpOf = (v) => (P.overLimp && v.limpers > 0 ? P.overLimp : null);
  const relOn = (P.rel || 0) > 0 || (P.relBet || 0) > 0;
  // The decision for a hand described by info: { pct } preflop, { hp, outs, hpC, hpB } after the flop (hpC / hpB: the
  // strength calls, raises and bets are judged by; hp itself in v7).
  function act(v, info) {
      const bb = v.bb, toCall = v.toCall;
      const allinTo = v.myBet + v.stack;
      if (v.street === 0) {
        const pct = info.pct;
        const pm = posMul[v.pos] || 1;
        const w = 0.04;
        if (v.raises === 0) {
          // First in or over limpers: raise, limp/check, or fold.
          const sbRow = sbRowOf(v);
          const OL = overLimpOf(v), olx = OL && OL.odds ? OL.odds[Math.min(5, v.n)] : null;
          const [pPlay, pR] = unraised(pct, pm, sbRow, olx);
          const out = [];
          const open = (Math.max(2, P.openBB) * bb + bb * v.limpers) * (OL && OL.size > 0 ? OL.size : 1);
          // Open sizes spread around their usual size.
          let sh = P.openShove || 0, shA = sh;
          const B = P.bigOpen;
          if (B) {
            const eff = (Math.min(v.stack, v.maxOppStack) + v.myBet) / bb, x = Math.log(Math.max(3, eff) / B.x0);
            sh = sig(B.a + B.b * x);
            shA = sh * sig(B.c + B.d * x);
            for (const [z, q] of [[-1.2, 0.25], [0, 0.5], [1.2, 0.25]]) {
              let to = Math.max(12 * bb, Math.round(Math.exp(B.e + B.g * x + B.s * z)) * bb);
              if (to >= 0.6 * allinTo) to = allinTo;
              out.push({ t: 'raise', to, p: pR * (sh - shA) * q });
            }
          }
          for (const [m, q] of [[0.6, 0.2], [1, 0.55], [1.5, 0.25]]) out.push({ t: 'raise', to: Math.max(2 * bb, Math.round(open * m / bb) * bb), p: pR * q * (1 - sh) });
          if (shA > 0) out.push({ t: 'raise', to: allinTo, p: pR * shA });
          out.push({ t: toCall > 0 ? 'call' : 'check', p: pPlay - pR });
          out.push({ t: toCall > 0 ? 'fold' : 'check', p: 1 - pPlay });
          return out;
        }
        // Facing a raise (or several).
        const raiseBB = v.cur / bb;
        // Facing 8bb or more to call (big raises, shoves): their own, fairly size-blind rate up to a raise to 30bb, then
        // a cliff (logs, first time facing a raise to 8bb+: 67-72% continue up to 35bb, 9% at 35-60bb, 4% above; the
        // bots called a raise to 100bb about half as often as one to 8bb).
        const LB = Array.isArray(P.limpBig) ? P.limpBig : [P.limpBig || 0, 0];
        const smooth = LB[0] > 0 && v.limped && v.raises === 1 && toCall < LB[0] * bb, big = toCall >= 8 * bb && !smooth;
        const cliff = BOT_CLIFF && v.cur > 30 * bb ? Math.pow(30 * bb / v.cur, 2.5) : 1;
        let cont = big ? P.callBig * Math.pow(8 * bb / toCall, 0.25) * cliff : P.cont * Math.pow(3 / Math.max(2, raiseBB), P.contElast);
        // Chips already in (pfCommit, opt-in): with a quarter of the raise-to or more in, no cliff and at least 75% of
        // their range continues (logs: chips in under 0.1 of a 30bb+ raise-to 4 of 53 continued, 0.1-0.25 2 of 3, 0.25+ 4 of 5).
        if (P.pfCommit && big && v.put > 0) {
          const wC = clamp((v.put / v.cur - 0.1) / 0.15, 0, 1);
          if (wC > 0) {
            const width = v.seq.pre.some((k) => k === 'raise' || k === '3bet') ? P.pfr : P.vpip;
            cont = Math.max(cont / cliff * (cliff + (1 - cliff) * wC), 0.75 * width * pm * wC);
          }
        }
        if (v.raises >= 2 && !big) cont *= 0.8;
        // Already in the pot: an opener facing a re-raise and a limper facing a raise have their own fitted rates
        // (real limpers fold about half the time, openers about a fifth); a caller sticks with most of its range.
        const opened = v.seq.pre.some((k) => k === 'raise' || k === '3bet');
        if (!big && opened) cont = Math.min(0.97, P.pfr * pm) + P.cont3b;
        else if (!big && v.limped) cont = P.limpCont * Math.min(0.97, P.vpip * pm) * Math.pow(3 / Math.max(2, raiseBB), P.contElast);
        else if (!big && v.put > (v.pos === 'blinds' ? bb : 0) && v.seq.pre.length) cont = Math.max(cont, 0.85 * P.vpip * pm);
        // v18r: the first answer to the first re-raise, by role (pf3b).
        if (P.pf3b && v.raises === 2) {
          const role = opened ? 'open' : v.limped ? 'limp' : v.seq.pre.length ? 'call' : 'cold';
          const q = v.cur > 30 * bb ? P.pf3b.big[role] : P.pf3b[role][v.lastAgg === v.heroSeat ? 0 : 1];
          const play = Math.min(0.97, P.vpip * pm), rTop = Math.min(play, P.pfr * pm);
          cont = role === 'cold' ? q : role === 'open' ? q * rTop : role === 'limp' ? rTop + q * (play - rTop)
            : Math.min(play, P.threeBet * pm) + q * (play - Math.min(play, P.threeBet * pm));
        }
        let big1 = false;
        if (P.pfBig1 && v.raises === 1 && big && v.lastAgg !== v.heroSeat) {
          const row = P.pfBig1[v.limpers > 0 ? 'limp' : 'open'];
          const q = Math.min(0.97, row[v.cur > 30 * bb ? 1 : 0] * clamp(P.callBig / (P.pfBig1.cb || 0.75), 0.6, 1.5));
          const play = Math.min(0.97, P.vpip * pm), rTop = Math.min(play, P.pfr * pm);
          cont = v.limped ? rTop + q * (play - rTop) : q;
          big1 = true;
        }
        cont = clamp(cont, 0.02, 0.97);
        // v14: hero's first raise (an open, or a raise over limpers) by its raise-to (pfBucket): the continuing share
        // moves by pfContShift.{open|limp}[bucket], the re-raise share x heroRR (a number, or one per bucket).
        const vsHero = v.lastAgg === v.heroSeat;
        const pb = smooth ? Math.min(3, pfBucket(raiseBB)) : pfBucket(raiseBB);
        if (P.pfContShift && vsHero && v.raises === 1) {
          const row = P.pfContShift[v.limpers > 0 ? 'limp' : 'open'];
          if (row && row[pb]) cont = clamp(cont + row[pb], 0.02, 0.97);
        }
        if (P.pfContShiftN && vsHero && v.raises === 1) {
          const bySize = P.pfContShiftN[String(Math.min(5, v.n))];
          const row = bySize && bySize[v.limpers > 0 ? 'limp' : 'open'];
          if (row && row[pb]) cont = clamp(cont + row[pb], 0.02, 0.97);
        }
        if (P.pfOthers && !vsHero && v.raises === 1 && !big1) {
          const row = P.pfOthers[v.limpers > 0 ? 'limp' : 'open'];
          if (row && row[pb]) cont = clamp(cont + row[pb], 0.02, 0.97);
        }
        if (P.huFold && v.n === 2 && vsHero && v.raises === 1 && v.stack >= 1.5 * toCall) cont = clamp(1 - sig(P.huFold[v.limped ? 0 : 1] + P.huFold[2] * Math.log(raiseBB / 4)), 0.02, 0.97);
        if (P.huLimp && v.n === 2 && vsHero && v.raises === 1 && v.limped && v.stack >= 1.5 * toCall) cont = limpCut(1 - sig(P.huLimp[0] + P.huLimp[1] * Math.log(raiseBB / 4)), pm);
        if (smooth && LB[1] && raiseBB >= 7) cont = clamp(cont + LB[1], 0.02, 0.97);
        if (P.pfU) cont = clamp(1 - oddsS(1 - cont, Math.exp(P.pfU.f)), 0.02, 0.97);
        const orr = P.pfOthers && P.pfOthers.rr && v.raises === 1 && P.pfOthers.rr[pb] != null ? P.pfOthers.rr[pb] : 1;
        const hrr = !vsHero ? orr : Array.isArray(P.heroRR) ? (P.heroRR[pb] != null ? P.heroRR[pb] : 1) : P.heroRR;
        const rr3 = P.pf3b && P.pf3b.rr && v.raises === 2 ? P.pf3b.rr[v.seq.pre.some((k) => k === 'raise' || k === '3bet') ? 0 : 1] : 1;
        const lrr = P.limpRR && v.raises === 1 && v.limped ? P.limpRR[vsHero ? 0 : 1] : 1;
        let tb = clamp(P.threeBet * Math.pow(P.rrDecay, v.raises - 1) * hrr * rr3 * lrr, lrr < 1 ? 0 : 0.003, cont);
        if (P.pfU) tb = clamp(oddsS(tb, Math.exp(P.pfU.r)), 0.003, cont);
        // v10 jams (jam > 0): facing one raise, all-in with a share J of the spots, from the hands between their re-raise
        // range and jamTop x VPIP; the usual re-raises shrink by J, so they re-raise about as often in all (logs: 8 of 649
        // first raises faced were jammed, mostly from short stacks, shown hands at class rank 0.24-0.64, while the other
        // re-raises show at a median 0.06; J = jam x (40bb / their chips)^jamK, at most jamMax, fitted by allin-test.js).
        const JB = P.jamBy, jx = JB ? Math.log(Math.max(3, (Math.min(v.stack, v.maxOppStack) + v.myBet) / bb) / JB.at) : 0;
        const J = JB ? (v.raises === 1 && allinTo > v.cur ? sig(JB.wide[0] + JB.wide[1] * jx) * lrr : 0)
          : P.jam > 0 && v.raises === 1 && allinTo > v.cur ? Math.min(P.jamMax, P.jam * Math.pow(40 / Math.max(5, (v.stack + v.put) / bb), P.jamK)) * lrr : 0;
        const tbN = J > 0 ? Math.max(0.003, tb - J) : tb;
        let pCont = sig((cont - pct) / w);
        // rrStick (off by default): re-raisers keep calling bigger raises (the cliff above would have them folding about
        // 60% to a 4-bet to 60bb; the friends who had re-raised folded 1 of 9 above 30bb).
        if (P.rrStick > 0 && v.seq.pre.includes('3bet')) pCont = Math.max(pCont, P.rrStick);
        let pRR = Math.min(pCont, sig((tbN - pct) / (w * 0.7)));
        if (P.pfRaiseW > 0 && v.raises === 1 && !(P.rrStick > 0)) pRR = Math.min(pCont, sig((softCut(tbN, cont, w, 0.7 * P.pfRaiseW, 0.7 * w) - pct) / (0.7 * P.pfRaiseW)));
        if (P.pfTrap > 0 && v.raises === 1 && !(P.rrStick > 0)) pRR = Math.min(pCont, (1 - P.pfTrap) * pRR + P.pfTrap * Math.min(1, softShare(tbN, cont, w, 0.7 * w) / Math.max(1e-6, softShare(1, cont, w))) * pCont);
        const ORR = P.openRR && opened && vsHero && v.raises === 2 && v.nOpp === 1 ? P.openRR[v.n === 2 ? 'hu' : 'mw'] : null;
        if (ORR) {
          const OL = overLimpOf(v), at = (s, e) => openCut(s, e, pm, sbRowOf(v), OL && OL.odds ? OL.odds[Math.min(5, v.n)] : null);
          pCont = sig((at(1 - sig(ORR[0] + ORR[1] * Math.log(raiseBB / 15)), w) - pct) / w);
          pRR = Math.min(pCont, sig((at(ORR[2], 0.7 * w) - pct) / (0.7 * w)));
        }
        if (BOT_DUMP && v.real && v.raises === 1) dump({ pf: 1, hero: vsHero ? 1 : 0, toBB: raiseBB, pb, limpers: v.limpers, pct, w, pCont, tb0: P.threeBet * hrr, cont, J, n: v.n, rw: P.pfRaiseW > 0 && !(P.rrStick > 0) ? P.pfRaiseW : undefined, trap: P.pfTrap > 0 && !(P.rrStick > 0) ? P.pfTrap : undefined, tag: P.tag || undefined });
        const out = [];
        if (v.raises < 8) {
          const minTo = v.cur + v.lastRaise;
          const big = Math.round(v.cur * 2.3);
          const shove = minTo >= 0.4 * allinTo || big >= 0.45 * allinTo;
          if (shove) out.push({ t: 'raise', to: allinTo, p: pRR });
          else {
            const D = P.rrShoveDepth;
            const sh = JB ? sig(JB.tight[0] + JB.tight[1] * jx) * (JB.top > 0 ? sig((JB.top - pct) / 0.02) : 1) : D ? sig(D[0] + D[1] * Math.log(Math.max(3, (Math.min(v.stack, v.maxOppStack) + v.myBet) / bb) / D[2])) : P.rrShove || 0;
            if (sh > 0) out.push({ t: 'raise', to: allinTo, p: pRR * sh });
            out.push({ t: 'raise', to: minTo, p: pRR * (1 - sh) * P.rrMin }); out.push({ t: 'raise', to: big, p: pRR * (1 - sh) * (1 - P.rrMin) });
          }
        }
        out.push({ t: 'call', p: pCont - (v.raises < 8 ? pRR : 0) });
        out.push({ t: 'fold', p: 1 - pCont });
        if (J > 0) {
          const top = clamp(P.jamTop * P.vpip * pm, tb + 0.05, 0.97);
          const pj = Math.min(1, J / (top - tb) * sig((top - pct) / w) * sig((pct - tb) / w));
          if (pj > 0) { for (const o of out) o.p *= 1 - pj; out.push({ t: 'raise', to: allinTo, p: pj }); }
        }
        return out;
      }
      const si = v.street === 3 ? 0 : v.street === 4 ? 1 : 2;
      const { hp, outs } = info, hpC = info.hpC == null ? hp : info.hpC, hpB = info.hpB == null ? hp : info.hpB;
      const strongDraw = v.street < 5 && outs >= 8, weakDraw = v.street < 5 && outs >= 4 && !strongDraw;
      const k = Math.max(0, v.nOpp - 1);
      const air = hp < 0.5 && !strongDraw && !weakDraw;
      const pot = v.pot;
      // Hero's pot after a passive flop (hp* above): flopPas when hero is in and this bot has not bet or raised the flop.
      const hpOn = (P.hpCall || P.hpWc !== 1 || P.hpDraw !== 1 || P.hpBluff !== 1) && v.heroIn && v.seat !== v.heroSeat &&
        (v.street >= 4 || (P.hpFlop && v.street === 3)) && !(v.seq.flop || []).some((x) => x === 'bet' || x === 'raise');
      if (toCall === 0) {
        const pv = sig((hpB - (P.val[si] + P.mw * k)) / P.w) * (hp > 0.98 ? 1 - P.slow : 1);
        let pb = 0;
        if (strongDraw) pb = P.semi / (1 + 0.5 * k);
        else if (weakDraw) pb = P.semi / 3 / (1 + k);
        else if (air) pb = P.bluff[si] * (si === 0 && v.pfAgg === v.seat ? P.cbet : 1) / (1 + k);
        if (hpOn && P.hpBluff !== 1 && v.put + P.betSize * pot >= P.hpPut * bb) pb *= P.hpBluff;
        let pBet = clamp(pv + (1 - pv) * pb, 0, 1);
        if (P.lineBet && si >= 1) {
          const pl = v.seq[STREET_OF[v.street - 1]] || [];
          const j = pl.some((x) => x === 'bet' || x === 'raise') ? 1 : pl.includes('call') ? 0 : -1;
          const sh = j < 0 ? 0 : P.lineBet[2 * (si - 1) + j];
          if (sh) { const q = clamp(pBet, 1e-4, 1 - 1e-4); pBet = sig(Math.log(q / (1 - q)) + sh); }
        }
        // v12: heads-up on the flop or turn, first to act before the street's aggressor (the preflop raiser, the flop's
        // last bettor): bet leadHu [flop, turn] times as often, every hand alike. Friends lead there 11% / 13% (all logs to
        // 5 Nov), v11 bots 31% / 26%.
        if (P.leadHu && si <= 1 && v.nOpp === 1 && v.prevAgg >= 0 && v.prevAgg !== v.seat && !v.prevAggActed) pBet *= P.leadHu[si];
        const spot = v.actedNow === 0 ? 'first' : v.heroChecked ? 'hero' : 'others', huO = v.nOpp === 1 ? 'hu' : 'mw';
        // v17r: first to act, by who had the initiative on the street before (ro: 'a' this bot, 'l' someone else, 'n' nobody;
        // openShift.fa / fl / fn, added to openShift.first). Since 21 Nov the friends first to act heads-up bet the flop
        // 0.61 after their own raise (n 114), 0.37 into the raiser (308; Jagger 0.62, Mark 0.44, Dew 0 of 40) and 0.30
        // in limped pots (110); the bots 0.57 / 0.18 / 0.43.
        const ro = v.prevAgg === v.seat ? 'a' : v.prevAgg >= 0 ? 'l' : 'n';
        if (P.openShift) {
          let sh = 0;
          for (const key of spot === 'first' ? ['first', 'f' + ro] : [spot]) { const row = P.openShift[key] && P.openShift[key][huO]; sh += row ? row[si] || 0 : 0; }
          if (sh) { const q = clamp(pBet, 1e-4, 1 - 1e-4); pBet = sig(Math.log(q / (1 - q)) + sh); }
        }
        if (P.clsOpen && huO === 'hu' && spot !== 'others' && P.clsOpen[spot]) {
          const row = P.clsOpen[spot][si], c = hp >= 0.7 ? 0 : hp >= 0.4 ? 1 : v.street < 5 && outs >= 3 ? 2 : 3;
          const sh = row ? row[c] || 0 : 0;
          if (sh) { const q = clamp(pBet, 1e-4, 1 - 1e-4); pBet = sig(Math.log(q / (1 - q)) + sh); }
        }
        if (BOT_DUMP && v.real && P.tag) dump({ open: 1, st: v.street, spot, ro, hu: huO === 'hu' ? 1 : 0, p: pBet, tag: P.tag });
        // Bet size: a min-bet sometimes, otherwise around their usual size, bigger when stronger.
        const tell = P.sizeTellSt && P.sizeTellSt[si] != null ? P.sizeTellSt[si] : P.sizeTell;
        const target = Math.log(P.betSize) + tell * (hp - 0.7) + (P.potSlope ? P.potSlope * (Math.log(Math.max(1, pot / bb)) - Math.log(12)) : 0) +
          (P.sizeSt ? P.sizeSt[si] || 0 : 0);
        const sd = P.sizeSd, grid = sd > 0.45 || P.potSlope ? SIZES_WIDE : SIZES;
        let ws = grid.map((s) => Math.exp(-Math.pow(Math.log(s) - target, 2) / (2 * sd * sd)));
        const tw = ws.reduce((a, b) => a + b, 0); ws = ws.map((x) => x / tw);
        const out = [{ t: 'raise', to: bb, p: pBet * P.minBet }];
        grid.forEach((s, i) => out.push({ t: 'raise', to: Math.max(bb, Math.round(s * pot)), p: pBet * (1 - P.minBet) * ws[i] }));
        out.push({ t: 'check', p: 1 - pBet });
        if (P.bigWeak && P.bigWeak.mult && P.bigWeak.mult[si] != null && P.bigWeak.mult[si] !== 1 && hp < P.bigWeak.cut) {
          const m = P.bigWeak.mult[si], chk = out[out.length - 1];
          for (const o of out) if (o.t === 'raise' && v.put + o.to >= P.bigWeak.put * bb) { chk.p += o.p * (1 - m); o.p *= m; }
        }
        return out;
      }
      const f = toCall / Math.max(1, pot - toCall);
      // Multiway: the old bots raise the threshold by mw per extra opponent. Fitted bots (callMw set) answer by the
      // spot instead, like the friends: first to answer with others behind, last after everyone else folded, or
      // after someone has already called (overcall); heads-up from the start of the street has its own shift (callHu:
      // friends fold 52% to a first heads-up bet of 25-110% pot, n 61, where bots fitted without it folded 63%).
      const mwShift = !P.callMw ? P.mw * k : v.callsNow > 0 ? P.callMw[2] : v.toAnswer > 0 ? P.callMw[0] : v.foldsNow > 0 ? P.callMw[1] : (P.callHu || 0) + (P.callHuLog ? P.callHuLog * Math.log(clamp(f, 0.1, 1.5) / 0.5) : 0);
      let tc = P.call[si] + P.callSlope * (Math.min(f, P.sizeCap) - 0.5) + mwShift + (v.raises >= 2 ? 0.06 : 0);
      if (P.commitCut && v.put > 0) {
        const c = v.put / Math.max(1e-9, v.put + v.stack), t = clamp(tc, 1e-3, 1 - 1e-3);
        tc = 1 / (1 + Math.exp(-(Math.log(t / (1 - t)) + P.commitCut * c)));
      }
      const hpNow = hpOn && v.put + toCall >= P.hpPut * bb;
      if (hpNow) tc += P.hpCall;
      if (P.bigCall && pot >= P.bigPot * bb) tc += P.bigCall;
      const ownAgg = (v.seq[STREET_OF[v.street]] || []).some((x) => x === 'bet' || x === 'raise');
      if (P.raisedCut && ownAgg) tc += P.raisedCut;
      const raisedByHero = ownAgg && v.raises >= 2 && v.lastAgg === v.heroSeat;
      if (P.heroRaiseCut && raisedByHero) tc += P.heroRaiseCut[si] || 0;
      if (P.othersRaiseCut && ownAgg && v.raises >= 2 && !raisedByHero) tc += P.othersRaiseCut[si] || 0;
      if (P.potCall) tc += P.potCall * Math.log(Math.max(2, pot / bb) / 10);
      // v11: the first heads-up answer to hero's flop or turn bet folds more (heroHuCut on the cut). Friends fold to
      // Marwin's heads-up flop and turn bets 46% (n 110), about as the read says, and to each other's 41% (n 187); v10
      // bots facing the solver's folded 33% (n 1,191) where its read said 43%; with 0.12, 43% against 46%.
      if (P.heroHuCut && (v.street === 3 || v.street === 4) && v.nOpp === 1 && v.raises === 1 && v.lastAgg === v.heroSeat) tc += P.heroHuCut;
      // v14: by who bet, heads-up or multiway when the bet was made, and its size (a first bet only)
      const first = v.raises === 1 && v.potAtStreet > 0;
      const huAtBet = v.nLive + (v.foldsNow || 0) === 2;
      const bkt = first ? sizeBucket(v.cur / v.potAtStreet) : -1;
      const byHero = v.lastAgg === v.heroSeat;
      const ckd = !!(P.ckCut && first && byHero && huAtBet && (v.seq[STREET_OF[v.street]] || []).includes('check'));
      if (ckd && v.street < 5) tc += P.ckCut[si] || 0;
      if (P.cutShift && first && !(ckd && v.street < 5)) {
        const cs = P.cutShift[byHero ? 'hero' : 'others'];
        const row = cs && cs[huAtBet ? 'hu' : 'mw'];
        if (row) tc += row[bkt] || 0;
      }
      const kAtBet = v.nLive + (v.foldsNow || 0) - 1, firstAns = first && v.callsNow === 0;
      if (P.cutFirstK && firstAns && byHero && !huAtBet && (v.street === 3 || v.street === 4)) {
        const row = P.cutFirstK[kAtBet >= 3 ? '3' : '2'];
        if (row) tc += row[bkt] || 0;
      }
      if (P.cutFirstKC && firstAns && byHero && !huAtBet && (v.street === 3 || v.street === 4) && bkt >= 0) {
        const row = P.cutFirstKC[kAtBet >= 3 ? '3' : '2'];
        if (row && row[bkt]) tc += row[bkt][bbBucket(v.cur / bb)] || 0;
      }
      if (P.turnCut && first && byHero && v.street === 4 && bkt >= 0) tc += (P.turnCut[huAtBet ? 'hu' : 'mw'] || [])[bkt] || 0;
      const wcEff = P.wc * (hpNow ? P.hpWc : 1);
      let pCont = sig((hpC - tc) / wcEff);
      const dc = P.drawCall * (hpNow ? P.hpDraw : 1);
      let floor = 0;
      if (strongDraw) floor = f <= 1 ? dc : dc / 2;
      else if (weakDraw) floor = f <= 0.5 ? dc / 2 : 0.1 * (hpNow ? P.hpDraw : 1);
      pCont = Math.max(pCont, floor);
      // Part of their stack already in: fold odds x exp(commit x share in) (friends: about -1.8, see READ_PRIORS.home.commitFold).
      if (P.commit && v.put > 0) {
        const c = v.put / Math.max(1e-9, v.put + v.stack), fo = clamp(1 - pCont, 1e-4, 1 - 1e-4), m = Math.exp(P.commit * c);
        pCont = 1 - (fo * m) / (fo * m + 1 - fo);
      }
      // Facing hero's river bet (v9): the friends answer hero's river bets by absolute strength whatever the size or the
      // read (river-bluff thread, 5 Nov: heads-up they continued iff the hand beat about 55% of all hands, n 30; against
      // each other's bets they fold as read). Continue iff hp clears heroRiverAbs (soft edge heroRiverW); heroRiverHU 1
      // limits it to heads-up answers.
      // v13 (heroRiverFloor 1): a floor only. With the pure rule the bots fold 51% to hero's heads-up river bets where the
      // friends fold 36% (n 72, all logs to 5 Nov; the made-call read says 36%): weak hands at the top of a weak range
      // fold although the friends call with them as read.
      let abs = null, absT = null, absW = null;
      if (P.riverAns && v.street === 5 && first && byHero) {
        const RA = P.riverAns, l = Math.log(clamp(v.cur / bb, 1, 200) / 8);
        absT = RA.a + RA.bb * l + (huAtBet ? 0 : RA.mw + RA.mwBB * l); absW = RA.w;
        if (P.riverAnsBB) absT += P.riverAnsBB[bbBucket(v.cur / bb)] || 0;
        if (ckd) absT += P.ckCut[2] || 0;
        abs = sig((hp - absT) / absW);
        pCont = abs;
      } else if (P.heroRiverAbs && v.street === 5 && v.lastAgg === v.heroSeat && (!P.heroRiverHU || v.nOpp === 1) && !(P.heroRaiseCut && raisedByHero)) {
        const shift = (P.riverAbsShift && bkt >= 0 ? P.riverAbsShift[bkt] || 0 : 0) + (P.riverAbsBB ? P.riverAbsBB[bbBucket(v.cur / bb)] || 0 : 0) + (ckd ? P.ckCut[2] || 0 : 0);
        absT = P.heroRiverAbs + (P.riverAbsShift && bkt >= 0 ? P.riverAbsShift[bkt] || 0 : 0) + (P.riverAbsBB ? P.riverAbsBB[bbBucket(v.cur / bb)] || 0 : 0) + (ckd ? P.ckCut[2] || 0 : 0);
        absW = P.heroRiverW || 0.02;
        abs = sig((hp - P.heroRiverAbs - shift) / absW);
        pCont = P.heroRiverFloor ? Math.max(pCont, abs) : abs;
      }
      const reR = P.reRaise !== 1 && (v.seq[STREET_OF[v.street]] || []).some((x) => x === 'bet' || x === 'raise') ? P.reRaise : 1;
      let pRv = v.raises < 4 ? Math.min(pCont, reR * P.raiseProb * sig((hpC - (P.raise[si] + P.mw * k)) / (P.w * 0.6))) : 0;
      let pRb = v.raises < 3 ? reR * P.bluffRaise * (strongDraw ? 2 : air ? 1 : 0.5) : 0;
      // v17r: raises over a street's first bet by its size (raiseSz { hu | mw: [under 45%, 45-85%, 85%+ of the pot] }, a
      // multiplier on the raise share). Since 21 Nov the friends raise a third of the pot or less 0.138 of the time (n
      // 1,192), 45-85% 0.061 (732) and 85%+ 0.051 (706); the bots' raises don't depend on the size (0.09 each).
      if (P.raiseSz && first) {
        const m = (P.raiseSz[huAtBet ? 'hu' : 'mw'] || [])[bkt];
        if (m != null && m !== 1) { pRv = Math.min(pCont, pRv * m); pRb = Math.min(1, pRb * m); }
      }
      const pRaise = pRv + (1 - pCont) * pRb;
      if (BOT_DUMP && v.real && (first || (P.tag && ownAgg && v.raises >= 2))) dump({ st: v.street, hero: byHero ? 1 : 0, hu: huAtBet ? 1 : 0, b: bkt, hpC, hp, tc, wc: wcEff, floor, commit: P.commit && v.put > 0 ? P.commit * v.put / Math.max(1e-9, v.put + v.stack) : 0,
        abs: abs != null ? 1 : 0, absT, absW: absW != null ? absW : P.heroRiverW || 0.02, absFloor: P.heroRiverFloor && !(P.riverAns && first && byHero) ? 1 : 0, ra: P.riverAns && v.street === 5 && first && byHero ? 1 : undefined,
        pRb, pRv, pCont, k: kAtBet, fa: firstAns ? 1 : 0, tag: P.tag || undefined, bbB: bbBucket(v.cur / bb), rz: first ? undefined : 1, ck: ckd ? 1 : undefined });
      const to = Math.round(v.cur * P.raiseX);
      const out = [{ t: 'call', p: pCont - pRv }, { t: 'fold', p: (1 - pCont) * (1 - pRb) }];
      // Raise sizes: min-raises, all-ins and bigger raises in the friends' mix (the old bots: always raiseX).
      const mn = P.raiseMin || 0, sh = P.raiseShove || 0, minTo = v.cur + v.lastRaise;
      if (mn > 0) out.push({ t: 'raise', to: minTo >= 0.6 * allinTo ? allinTo : minTo, p: pRaise * mn });
      if (sh > 0) out.push({ t: 'raise', to: allinTo, p: pRaise * sh });
      out.unshift({ t: 'raise', to: to >= 0.6 * allinTo ? allinTo : to, p: pRaise * (1 - mn - sh) });
      if (smallOpen && byHero) {
        const c = out.find((x) => x.t === 'call'), fo = out.find((x) => x.t === 'fold'), q = clamp(fo.p, 1e-4, 1 - 1e-4);
        const nf = clamp(sig(Math.log(q / (1 - q)) + P.openFold.d), 0, fo.p + Math.max(0, c.p)); c.p -= nf - fo.p; fo.p = nf;
      }
      return out;
  }
  // v8: the range before decision v (combo weights, max 1), from the bot's earlier decisions this hand. Each step's
  // result is kept on its history entry, so a hand's range is built once, one decision at a time.
  function rangeBefore(v) {
    const hist = v.hist || [];
    let j = hist.length - 1;
    while (j >= 0 && !hist[j].W) j--;
    let W = j >= 0 ? hist[j].W : ONES;
    for (let i = j + 1; i < hist.length; i++) { W = stepRange(W, hist[i]); hist[i].W = W; }
    return W;
  }
  // Strengths of combo k at a postflop decision: hp, outs and the range-relative hpC / hpB.
  function infoAt(v, tbl, q, k) {
    const hp = tbl.hp[k];
    if (!q) return { hp, outs: tbl.outs[k] };
    const r = refAt(v.street - 3, refSpot(v), q[k]) - hp;
    return { hp, outs: tbl.outs[k], hpC: hp + (P.rel || 0) * r, hpB: hp + (P.relBet || 0) * r };
  }
  function postCtx(v, W) {
    const tbl = boardTable(v.board);
    const lam = v.toCall > 0 ? P.rel || 0 : P.relBet || 0;
    if (!(lam > 0)) return { tbl, q: null };
    // Range prices (rprice.js) ask one node's policy for hundreds of hands: a range's quantiles on a board are kept (same numbers).
    let c = qCache.get(W); if (!c) { c = new Map(); qCache.set(W, c); }
    let q = c.get(tbl); if (!q) { q = rangeQuantiles(W, tbl); c.set(tbl, q); }
    return { tbl, q };
  }
  function stepRange(W, e) {
    const v = e.v, out = new Float64Array(NC);
    let mask = null, tot = 0, mx = 0;
    const probOf = (dist) => {
      if (!mask || mask.length !== dist.length) mask = dist.map((d) => { const x = normalizeWith(e.ns, d); return x.t === e.did.t && x.add === e.did.add; });
      let a = 0, b = 0;
      for (let i = 0; i < dist.length; i++) { const p = dist[i].p > 0 ? dist[i].p : 0; b += p; if (mask[i]) a += p; }
      return b > 0 ? a / b : 0;
    };
    if (v.street === 0) {
      const memo = new Map();
      for (let k = 0; k < NC; k++) {
        if (!(W[k] > 1e-6)) continue;
        const pc = pfMap ? pfMap.byCombo[k] : pctOf(k);
        let p = memo.get(pc);
        if (p === undefined) { p = probOf(act(v, { pct: pc })); memo.set(pc, p); }
        out[k] = W[k] * p; tot += out[k]; if (out[k] > mx) mx = out[k];
      }
    } else {
      const { tbl, q } = postCtx(v, W);
      // Combos below a millionth of the most likely one are dropped from the range (no effect on any quantile to speak of).
      for (const k of tbl.live) {
        if (!(W[k] > 1e-6)) continue;
        out[k] = W[k] * probOf(act(v, infoAt(v, tbl, q, k))); tot += out[k]; if (out[k] > mx) mx = out[k];
      }
    }
    if (!(tot > 0)) return W;
    for (let k = 0; k < NC; k++) out[k] /= mx;
    return out;
  }
  return {
    params: P,
    rangeAware: relOn,
    rangeBefore,
    policy(v) {
      smallOpen = !!P.openFold && isSmallOpen(v);
      if (v.street === 0) return act(v, { pct: pfMap ? pfMap.byClass.get(className(v.hand)) : pfPct(v.hand) });
      if (!relOn) return act(v, post(v.hand, v.board));
      const { tbl, q } = postCtx(v, rangeBefore(v));
      return act(v, infoAt(v, tbl, q, cidx(v.hand[0], v.hand[1])));
    },
  };
}

// Builds a seat from a spec: 'station' | 'typical' | 'maniac' | 'baseline' | 'home' | 'home:<profile id>' | params object.
function makeBot(spec, profiles) {
  if (spec && typeof spec === 'object') return homeBot(spec);
  if (LEGACY[spec]) return legacyBot(LEGACY[spec]);
  if (spec === 'baseline') return baseline();
  if (spec === 'home') return homeBot({});
  const m = /^home:(.+)$/.exec(spec || '');
  if (m) {
    const p = profiles && profiles[m[1]];
    if (!p) throw new Error('unknown profile ' + m[1]);
    return homeBot(p.params || p);
  }
  throw new Error('unknown bot ' + spec);
}

module.exports = { softCut, softShare, LEGACY, HOME_DEFAULT, legacyBot, baseline, homeBot, makeBot, pfStrength, pfPct, post, boardTable, rangeQuantiles, cidx, NC, CA, CB, spotOf, openLine, SPOTS };
