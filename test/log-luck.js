// Luck-corrected results for the real hand logs (10 Dec). The simulator takes most of the card luck out of every result
// (AIVAT, test/sim/game.js ValueFn); the logs had nothing like it, so every log check ("what came back minus the EV",
// hero's result by spot) carried the cards that fell after the decision. This takes the same correction out of the logs,
// from hero's side of the table: what he could know when each card fell.
//
// Each card dealt to the board while hero is in the hand with someone else is a chance event. Its luck is how much it moved
// hero's check-down value V (his share of the pot if nobody bet again, side pots included, minus what he put in):
//   corr = (V(board with the card) - E[V over the cards that could have come]) x (1 + future x min(behind / pot, cap))
// The second factor is fixed before the card falls (the sim's: the money still to go in moves with the card too), so the
// correction has zero mean whatever V is, and only how much noise it removes depends on V. Subtracting the corrections
// from a result leaves the same expectation with less card noise.
//
// V needs the other players' hands, which hero didn't see. Two models:
// - 'random' (default for a card dealt while betting can go on): their hands are any cards hero can't see, so a card that
//   makes hero's flush or pairs the board against him moves V as it does at the table. Unbiased up to card removal (their
//   actions say a little about which cards are left; that shifts the odds of the next card by a few hundredths at most).
// - 'known': once no more betting can happen (everyone left all-in but one), the hand goes to a showdown for sure and the
//   cards are shown: the remaining cards are corrected against the hands as they were, exactly (the all-in EV).
// An 'oracle' model (the shown cards whenever they were shown) is for measuring how much a perfect V could remove; it is
// biased (hands reach a showdown or not depending on the cards), so never use it for a result.
//
// The deal: hero's two cards are a chance event too. deal = his equity against (players - 1) random hands minus
// 1 / players (zero on average over the deals). A result corrected for it takes beta x deal off, beta fitted per table size
// over the hands read (one number each, so its in-sample bias is negligible). Leave it out when the question is about
// decisions with the cards already dealt.
//
// What it gives, per hand: { t, n players dealt, net (hero's result, bb), chance [{ nb, model, v0, v1, scale, corr }]
// (bb), luck (the sum), adj = net - luck, deal, decisions [{ di, st, act, amt, back, backAdj }] }. di counts hero's own
// decisions in the hand (blinds not counted) as the log replays number them (capall's di); back is what came back to
// hero from that decision on (net + what he had put in before it, bb) and backAdj the same minus the luck of the cards
// dealt after it.
//
//   const { handLuck, logLuck } = require('./log-luck.js');
//   node test/log-luck.js <exports or folders...> [--out luck.ndjson] [--n 4000] [--future 0.8] [--cap 1.5] [--oracle]
'use strict';
const fs = require('fs');
const E = require('../src/engine.js');

const STREETS = ['pre', 'flop', 'turn', 'river'];
const NB = { pre: 0, flop: 3, turn: 4, river: 5 };

function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const card = (s) => E.parseCard(s);

// The pots: layers of chips by the live players' contribution levels, each with the live players who can win it (side
// pots; the top layer of a bigger bet nobody matched goes back to its bettor).
function pots(put, live) {
  const n = put.length;
  const levels = [...new Set(put.filter((p, i) => live[i] && p > 0))].sort((a, b) => a - b);
  const out = []; let prev = 0;
  for (let li = 0; li < levels.length; li++) {
    const L = li === levels.length - 1 ? Infinity : levels[li];
    let chips = 0; for (let i = 0; i < n; i++) chips += Math.min(put[i], L) - Math.min(put[i], prev);
    const elig = []; for (let i = 0; i < n; i++) if (live[i] && put[i] >= levels[li]) elig.push(i);
    if (chips > 0) out.push({ chips, elig });
    prev = L;
  }
  return out;
}
// Hero's chips back from the pots, with score[i] (higher wins) for the live players.
function heroBack(layers, score, h) {
  let back = 0;
  for (const { chips, elig } of layers) {
    let best = -Infinity, ties = 0, heroIn = false;
    for (const i of elig) {
      if (score[i] > best) { best = score[i]; ties = 1; heroIn = i === h; } else if (score[i] === best) { ties++; if (i === h) heroIn = true; }
    }
    if (heroIn) back += chips / ties;
  }
  return back;
}

// The two cards of each of the 1,326 combos, in the engine's order.
const COMBO_A = new Int8Array(1326), COMBO_B = new Int8Array(1326);
for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) { const k = E.comboIndex(a, b); COMBO_A[k] = a; COMBO_B[k] = b; }
// A sampler over a range's combos (cumulative weights).
function sampler(W) {
  const cum = new Float64Array(1326); let s = 0;
  for (let k = 0; k < 1326; k++) { s += W[k] > 0 ? W[k] : 0; cum[k] = s; }
  return { cum, total: s };
}
function draw(S, r) {
  const x = r() * S.total; let lo = 0, hi = 1325;
  while (lo < hi) { const m = (lo + hi) >> 1; if (S.cum[m] > x) hi = m; else lo = m + 1; }
  return lo;
}

// Hero's check-down value on `board` (card ints): his chips back on average minus what he put in.
// opp: null (random hands for the live opponents), { i: [c1, c2] } (their cards), or { ranges: { i: sampler } } (each
// live opponent's hand drawn from their range, combos with a card already out redrawn). Exact when at most two cards are
// left to come with known hands; otherwise sampled (N draws from the stream r).
function checkDown(put, live, h, heroCards, board, opp, N, r) {
  if (opp && opp.ranges) return checkDownRanges(put, live, h, heroCards, board, opp.ranges, N, r);
  const n = put.length, liveIdx = []; for (let i = 0; i < n; i++) if (live[i]) liveIdx.push(i);
  if (liveIdx.length === 1) return put.reduce((a, b) => a + b, 0) - put[h];
  const dead = new Uint8Array(52);
  for (const c of heroCards) dead[c] = 1; for (const c of board) dead[c] = 1;
  if (opp) for (const i of liveIdx) if (i !== h) for (const c of opp[i]) dead[c] = 1;
  const rest = []; for (let c = 0; c < 52; c++) if (!dead[c]) rest.push(c);
  const layers = pots(put, live);
  const need = 5 - board.length, score = new Array(n).fill(0), buf = new Int32Array(7);
  const evalOne = (cards2, full) => { buf[0] = cards2[0]; buf[1] = cards2[1]; for (let k = 0; k < 5; k++) buf[2 + k] = full[k]; return E.evaluate(buf, 7); };
  let sum = 0, cnt = 0;
  const settle = (full, hands) => {
    for (const i of liveIdx) score[i] = evalOne(i === h ? heroCards : hands[i], full);
    sum += heroBack(layers, score, h); cnt++;
  };
  if (opp && need <= 2) {
    if (need === 0) settle(board, opp);
    else if (need === 1) for (const c of rest) settle(board.concat([c]), opp);
    else for (let a = 0; a < rest.length; a++) for (let b = a + 1; b < rest.length; b++) settle(board.concat([rest[a], rest[b]]), opp);
  } else {
    const deck = rest.slice();
    const nOpp = opp ? 0 : liveIdx.length - 1;
    for (let s = 0; s < N; s++) {
      // A partial Fisher-Yates over the cards still unseen: opponents' hands first, then the board.
      const take = 2 * nOpp + need;
      for (let k = 0; k < take; k++) { const j = k + Math.floor(r() * (deck.length - k)); const x = deck[k]; deck[k] = deck[j]; deck[j] = x; }
      const hands = opp || {}; let p = 0;
      if (!opp) for (const i of liveIdx) if (i !== h) { hands[i] = [deck[p], deck[p + 1]]; p += 2; }
      const full = board.concat(deck.slice(p, p + need));
      settle(full, hands);
    }
  }
  return sum / cnt - put[h];
}

function checkDownRanges(put, live, h, heroCards, board, ranges, N, r) {
  const n = put.length, liveIdx = []; for (let i = 0; i < n; i++) if (live[i]) liveIdx.push(i);
  if (liveIdx.length === 1) return put.reduce((a, b) => a + b, 0) - put[h];
  const layers = pots(put, live);
  const need = 5 - board.length, score = new Array(n).fill(0), buf = new Int32Array(7);
  const used = new Uint8Array(52), hands = {};
  let sum = 0, cnt = 0;
  for (let s = 0; s < N; s++) {
    used.fill(0);
    for (const c of heroCards) used[c] = 1; for (const c of board) used[c] = 1;
    let ok = true;
    for (const i of liveIdx) {
      if (i === h) continue;
      let k = -1;
      for (let tries = 0; tries < 200; tries++) { const x = draw(ranges[i], r); if (!used[COMBO_A[x]] && !used[COMBO_B[x]]) { k = x; break; } }
      if (k < 0) { ok = false; break; }
      hands[i] = [COMBO_A[k], COMBO_B[k]]; used[COMBO_A[k]] = 1; used[COMBO_B[k]] = 1;
    }
    if (!ok) continue;
    const full = board.slice();
    while (full.length < 5) { const c = Math.floor(r() * 52); if (!used[c]) { used[c] = 1; full.push(c); } }
    for (const i of liveIdx) {
      const hc = i === h ? heroCards : hands[i];
      buf[0] = hc[0]; buf[1] = hc[1]; for (let q = 0; q < 5; q++) buf[2 + q] = full[q];
      score[i] = E.evaluate(buf, 7);
    }
    sum += heroBack(layers, score, h); cnt++;
  }
  return cnt ? sum / cnt - put[h] : null;
}

// Each live opponent's range from their line this hand, read as a typical friend's (the home prior, no per-player read):
// streets up to and with the board's last one. seqs[i] = { pre: [...], flop: [...], ... } their actions in order.
const PT = (() => { try { return require('../src/tracker.js'); } catch (e) { return null; } })();
const TYPICAL = E.computeStats({}, 'typical');
function lineRanges(others, seqs, pre, board, heroCards, sizes) {
  const strengths = { 0: E.boardStrength([]) };
  if (board.length >= 3) strengths[3] = E.boardStrength(board.slice(0, 3));
  if (board.length >= 4) strengths[4] = E.boardStrength(board.slice(0, 4));
  if (board.length >= 5) strengths[5] = E.boardStrength(board.slice(0, 5));
  const out = {};
  for (const i of others) {
    const q = seqs[i], acts = { pre: pre[i] || 'call' };
    for (const [nm, len] of [['flop', 3], ['turn', 4], ['river', 5]]) if (board.length >= len) acts[nm] = PT ? PT.streetAction(q[nm], 1) : (q[nm][q[nm].length - 1] || '');
    const W = E.buildRange(TYPICAL, acts, strengths, heroCards.concat(board), sizes[i], pre.agg === i, null);
    out[i] = sampler(W);
  }
  return out;
}

// Equity of hero's two cards against k - 1 random hands (the deal's value), cached by class.
const dealCache = new Map();
function dealEq(heroCards, k, N) {
  const r0 = heroCards[0] >> 2, r1 = heroCards[1] >> 2, suited = (heroCards[0] & 3) === (heroCards[1] & 3);
  const key = `${Math.max(r0, r1)}:${Math.min(r0, r1)}:${suited ? 's' : 'o'}:${k}`;
  if (dealCache.has(key)) return dealCache.get(key);
  const put = new Array(k).fill(1), live = new Array(k).fill(true);
  const v = checkDown(put, live, 0, heroCards, [], null, N, rng(0x9e3779b1 ^ (r0 * 13 + r1) * 7 ^ (suited ? 1 : 0) ^ k * 977)) + 1;
  const eq = v / k;
  dealCache.set(key, eq);
  return eq;
}

// One hand. opts: { n: draws per value (4000), future (0.8), cap (1.5), oracle: use shown cards at every card (biased) }.
function handLuck(h, opts = {}) {
  const N = opts.n || 4000, future = opts.future != null ? opts.future : 0.8, cap = opts.cap != null ? opts.cap : 1.5;
  if (!h || !Array.isArray(h.log) || !Array.isArray(h.players) || !h.hero || h.hero.length !== 2) return null;
  const bb = h.bigBlind > 0 ? h.bigBlind : 1;
  const P = h.players, n = P.length, idx = new Map(P.map((p, i) => [p.name, i]));
  const hIdx = P.findIndex((p) => p.hero);
  if (hIdx < 0) return null;
  const heroCards = h.hero.map(card);
  const boardAll = (h.board || []).map(card);
  if (heroCards.some((c) => c < 0) || boardAll.some((c) => c < 0)) return null;
  const shown = P.map((p) => (Array.isArray(p.shown) && p.shown.length === 2 ? p.shown.map(card) : null));
  const put = new Array(n).fill(0), stack = P.map((p) => +p.stack || 0), live = new Array(n).fill(true);
  const out = { t: h.t, n, net: h.heroNet != null ? h.heroNet / bb : h.heroNetBB != null ? h.heroNetBB : null, chance: [], decisions: [] };
  const r = rng((h.t % 2147483647) ^ 0x51ed270b);
  const model0 = opts.model || 'line';
  // Each player's actions by street, their preflop raise count, and their bet sizes (for the 'line' ranges).
  const seqs = P.map(() => ({ pre: [], flop: [], turn: [], river: [] })), top = new Array(n).fill(0), sizes = P.map(() => ({}));
  let pfRaises = 0, pfAgg = -1;
  const preLines = () => {
    const o = { agg: pfAgg };
    for (let i = 0; i < n; i++) {
      let a = PT ? PT.streetAction(seqs[i].pre, 0) : 'call';
      if ((a === 'raise' || a === '3bet') && top[i] >= 2) a = top[i] >= 4 ? '5bet' : top[i] >= 3 ? '4bet' : '3bet';
      o[i] = a === 'pending' || a === 'fold' ? 'call' : a;
    }
    return o;
  };
  let nb = 0, di = 0;
  const liveN = () => live.filter(Boolean).length;
  // A chance event: the board grows from nb to nb2 cards (one street).
  const deal = (nb2) => {
    if (nb2 > boardAll.length) return false;
    const was = boardAll.slice(0, nb), now = boardAll.slice(0, nb2);
    if (live[hIdx] && liveN() >= 2) {
      // Can anyone still bet? (two or more live players with chips behind.)
      const canBet = P.filter((_, i) => live[i] && stack[i] > 0).length >= 2;
      const others = []; for (let i = 0; i < n; i++) if (live[i] && i !== hIdx) others.push(i);
      const allShown = others.every((i) => shown[i]);
      const model = opts.oracle && allShown ? 'oracle' : !canBet && allShown ? 'known' : model0;
      const opp = model === 'random' ? null : model === 'line' ? { ranges: lineRanges(others, seqs, preLines(), was, heroCards, sizes) } : Object.fromEntries(others.map((i) => [i, shown[i]]));
      const v0 = checkDown(put, live, hIdx, heroCards, was, opp, N, r);
      const v1 = checkDown(put, live, hIdx, heroCards, now, opp, N, r);
      let eff = 0; for (const i of others) eff = Math.max(eff, Math.min(stack[i], stack[hIdx]));
      const pot = put.reduce((a, b) => a + b, 0);
      const scale = canBet ? 1 + future * Math.min(eff / Math.max(1, pot), cap) : 1;
      out.chance.push({ nb: nb2, model, v0: v0 / bb, v1: v1 / bb, scale, corr: ((v1 - v0) * scale) / bb, at: di });
    }
    nb = nb2;
    return true;
  };
  for (const a of h.log) {
    const want = NB[a.st];
    if (want == null) continue;
    while (nb < want) { const nx = nb === 0 ? 3 : nb + 1; if (!deal(nx)) { nb = nx; } }
    const i = idx.get(a.who);
    if (i == null) continue;
    if (a.hero && a.act !== 'sb' && a.act !== 'bb') {
      out.decisions.push({ di, st: a.st, act: a.act, amt: (+a.amt || 0) / bb, putBefore: put[i] / bb });
      di++;
    }
    if (a.act !== 'sb' && a.act !== 'bb' && seqs[i][a.st]) {
      seqs[i][a.st].push(a.act);
      if (a.st === 'pre' && (a.act === 'raise' || a.act === '3bet')) { pfRaises++; top[i] = pfRaises; pfAgg = i; }
      if (a.st !== 'pre' && (a.act === 'bet' || a.act === 'raise') && sizes[i][a.st] == null && a.potPct != null) sizes[i][a.st] = a.potPct / 100;
    }
    const amt = +a.amt || 0;
    put[i] += amt; stack[i] -= amt;
    if (a.act === 'fold') live[i] = false;
  }
  // Cards run out after the last action (all-ins), while hero and someone else are still in.
  while (nb < boardAll.length) { const nx = nb === 0 ? 3 : nb + 1; deal(nx); }
  out.luck = out.chance.reduce((s, c) => s + c.corr, 0);
  out.adj = out.net != null ? out.net - out.luck : null;
  out.deal = dealEq(heroCards, n, opts.dealN || 20000) - 1 / n;
  for (const d of out.decisions) {
    d.back = out.net != null ? out.net + d.putBefore : null;
    // Cards dealt after this decision: chance events recorded once di had moved past it.
    const after = out.chance.filter((c) => c.at > d.di).reduce((s, c) => s + c.corr, 0);
    d.backAdj = d.back != null ? d.back - after : null;
  }
  return out;
}

// Every hand; beta per table size for the deal (least squares of adj on deal), and adjDeal = adj - beta x deal.
function logLuck(hands, opts = {}) {
  const rows = [];
  for (const h of hands) { const x = handLuck(h, opts); if (x && x.net != null) rows.push(x); }
  const beta = {};
  for (const k of [...new Set(rows.map((x) => x.n))]) {
    const R = rows.filter((x) => x.n === k);
    const mx = R.reduce((s, x) => s + x.deal, 0) / R.length, my = R.reduce((s, x) => s + x.adj, 0) / R.length;
    let sxy = 0, sxx = 0; for (const x of R) { sxy += (x.deal - mx) * (x.adj - my); sxx += (x.deal - mx) ** 2; }
    beta[k] = R.length >= 30 && sxx > 0 ? sxy / sxx : 0;
  }
  for (const x of rows) x.adjDeal = x.adj - (beta[x.n] || 0) * x.deal;
  return { rows, beta };
}

module.exports = { handLuck, logLuck, checkDown, pots, heroBack, dealEq };

if (require.main === module) {
  const args = process.argv.slice(2);
  const opt = (k, d) => { const i = args.indexOf('--' + k); return i >= 0 ? args[i + 1] : d; };
  const flags = new Set(['--oracle']);
  const valued = new Set(['--out', '--n', '--future', '--cap', '--model']);
  const inputs = args.filter((a, i) => !flags.has(a) && !valued.has(a) && !valued.has(args[i - 1]));
  if (!inputs.length) { console.log('usage: node test/log-luck.js <exports or folders...> [--out luck.ndjson] [--n 4000] [--future 0.8] [--cap 1.5] [--oracle]'); process.exit(1); }
  const { loadHands } = require('./merge-logs.js');
  const hands = loadHands(inputs, { quiet: true });
  const opts = { n: +opt('n', 4000), future: +opt('future', 0.8), cap: +opt('cap', 1.5), oracle: args.includes('--oracle'), model: opt('model', 'line') };
  const t0 = Date.now();
  const { rows, beta } = logLuck(hands, opts);
  const ms = (xs) => { const n = xs.length, m = xs.reduce((s, x) => s + x, 0) / n, v = xs.reduce((s, x) => s + (x - m) ** 2, 0) / (n - 1); return { n, m, sd: Math.sqrt(v), se: Math.sqrt(v / n) }; };
  const f = (s) => `${(s.m >= 0 ? '+' : '') + s.m.toFixed(3)} ± ${s.se.toFixed(3)} (sd ${s.sd.toFixed(2)})`;
  console.log(`${rows.length} hands with a result (of ${hands.length}), ${((Date.now() - t0) / 1000).toFixed(0)} s; deal beta by players dealt ${JSON.stringify(Object.fromEntries(Object.entries(beta).map(([k, b]) => [k, Math.round(b * 10) / 10])))}`);
  console.log('hero, bb a hand:');
  console.log('  as played           ', f(ms(rows.map((x) => x.net))));
  console.log('  less the board cards', f(ms(rows.map((x) => x.adj))));
  console.log('  and the deal        ', f(ms(rows.map((x) => x.adjDeal))));
  console.log('  the corrections     ', f(ms(rows.map((x) => x.luck))), ' (zero on average by construction)');
  const D = rows.flatMap((x) => x.decisions.filter((d) => d.back != null));
  console.log('what came back from each decision (bb), as played -> less the cards after it:');
  for (const st of STREETS) {
    const S = D.filter((d) => d.st === st);
    if (S.length) console.log(`  ${st.padEnd(5)} n ${String(S.length).padStart(5)}  sd ${ms(S.map((d) => d.back)).sd.toFixed(2)} -> ${ms(S.map((d) => d.backAdj)).sd.toFixed(2)}`);
  }
  if (opt('out')) {
    fs.writeFileSync(opt('out'), rows.map((x) => JSON.stringify(x)).join('\n') + '\n');
    console.log('wrote', opt('out'));
  }
}
