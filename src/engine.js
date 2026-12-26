/*
 * Hold'em Read Solver engine (from your "Hold'em Read Solver" artifact).
 *
 * Pipeline:
 *   1. Opponent tallies -> stats (VPIP, PFR, AF, bet / fold / raise frequencies),
 *      shrunk toward table defaults when the sample is small.
 *   2. Stats + the opponent's actions this hand -> a weighted range over all
 *      1326 hole-card combos (preflop ranking, then street-by-street narrowing
 *      against hand strength on the board that was out at the time).
 *   3. Monte Carlo over opponents' ranges and the remaining board, for every
 *      candidate action, including the chance that opponents fold to a bet.
 *   4. The action with the highest expected value is recommended.
 *
 * No dependencies. Works in the browser, in a service worker and in Node.
 */
(function (global) {
  'use strict';

  const RANKS = '23456789TJQKA';
  const SUITS = 'cdhs';
  const RANK_NAMES = ['Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Jack', 'Queen', 'King', 'Ace'];
  const RANK_PLURAL = ['Twos', 'Threes', 'Fours', 'Fives', 'Sixes', 'Sevens', 'Eights', 'Nines', 'Tens', 'Jacks', 'Queens', 'Kings', 'Aces'];

  function parseCard(s) {
    if (typeof s !== 'string' || s.length !== 2) return -1;
    const r = RANKS.indexOf(s[0].toUpperCase());
    const su = SUITS.indexOf(s[1].toLowerCase());
    return r < 0 || su < 0 ? -1 : r * 4 + su;
  }

  function cardToString(c) {
    return RANKS[c >> 2] + SUITS[c & 3];
  }

  const STRAIGHT_HIGH = new Int8Array(8192);
  const TOP5 = new Int32Array(8192);
  const POPCOUNT = new Uint8Array(8192);
  const HIGHBIT = new Int8Array(8192);

  for (let m = 0; m < 8192; m++) {
    let hi = -1;
    for (let r = 12; r >= 4; r--) {
      if (((m >> (r - 4)) & 31) === 31) { hi = r; break; }
    }
    if (hi < 0 && (m & 0x100f) === 0x100f) hi = 3;
    STRAIGHT_HIGH[m] = hi;

    let v = 0, k = 0, pc = 0, hb = -1;
    for (let r = 12; r >= 0; r--) {
      if ((m >> r) & 1) {
        pc++;
        if (hb < 0) hb = r;
        if (k < 5) { v |= r << (4 * (4 - k)); k++; }
      }
    }
    TOP5[m] = v;
    POPCOUNT[m] = pc;
    HIGHBIT[m] = hb;
  }

  const CATEGORY_NAMES = ['High card', 'Pair', 'Two pair', 'Three of a kind', 'Straight', 'Flush', 'Full house', 'Four of a kind', 'Straight flush'];

  function evaluate(cards, n) {
    let m0 = 0, m1 = 0, m2 = 0, m3 = 0;
    for (let i = 0; i < n; i++) {
      const c = cards[i];
      const bit = 1 << (c >> 2);
      switch (c & 3) {
        case 0: m0 |= bit; break;
        case 1: m1 |= bit; break;
        case 2: m2 |= bit; break;
        default: m3 |= bit;
      }
    }
    let fm = -1;
    if (POPCOUNT[m0] >= 5) fm = m0;
    else if (POPCOUNT[m1] >= 5) fm = m1;
    else if (POPCOUNT[m2] >= 5) fm = m2;
    else if (POPCOUNT[m3] >= 5) fm = m3;
    if (fm >= 0) {
      const sf = STRAIGHT_HIGH[fm];
      if (sf >= 0) return (8 << 20) | (sf << 16);
    }
    const any = m0 | m1 | m2 | m3;
    const quads = m0 & m1 & m2 & m3;
    if (quads) {
      const q = HIGHBIT[quads];
      return (7 << 20) | (q << 16) | (HIGHBIT[any & ~(1 << q)] << 12);
    }
    const trips = (m0 & m1 & m2) | (m0 & m1 & m3) | (m0 & m2 & m3) | (m1 & m2 & m3);
    const pairs = ((m0 & m1) | (m0 & m2) | (m0 & m3) | (m1 & m2) | (m1 & m3) | (m2 & m3)) & ~trips;
    if (trips) {
      const t = HIGHBIT[trips];
      const rest = (trips & ~(1 << t)) | pairs;
      if (rest) return (6 << 20) | (t << 16) | (HIGHBIT[rest] << 12);
    }
    if (fm >= 0) return (5 << 20) | TOP5[fm];
    const st = STRAIGHT_HIGH[any];
    if (st >= 0) return (4 << 20) | (st << 16);
    if (trips) {
      const t = HIGHBIT[trips];
      return (3 << 20) | (t << 16) | ((TOP5[any & ~(1 << t)] >> 12) << 8);
    }
    if (pairs) {
      const p1 = HIGHBIT[pairs];
      const rest = pairs & ~(1 << p1);
      if (rest) {
        const p2 = HIGHBIT[rest];
        return (2 << 20) | (p1 << 16) | (p2 << 12) | (HIGHBIT[any & ~(1 << p1) & ~(1 << p2)] << 8);
      }
      return (1 << 20) | (p1 << 16) | ((TOP5[any & ~(1 << p1)] >> 8) << 4);
    }
    return TOP5[any];
  }

  // Scores of one board plus many two-card hands. Without a possible flush a hand's score
  // depends only on the ranks, so each pair of hole-card ranks is evaluated once per board
  // and looked up after that. Use: setBoard(cards, n), then scoreHole(a, b) for each hand.
  const SB_BUF = new Int32Array(9), SB_CNT = new Int32Array(4), SB_T = new Int32Array(169);
  let SB_N = 0, SB_ALL = false;
  function setBoard(cards, n) {
    SB_N = n;
    SB_CNT.fill(0);
    SB_T.fill(-1);
    for (let i = 0; i < n; i++) { const c = cards[i]; SB_BUF[i] = c; SB_CNT[c & 3]++; }
    SB_ALL = SB_CNT[0] >= 5 || SB_CNT[1] >= 5 || SB_CNT[2] >= 5 || SB_CNT[3] >= 5;
  }
  // The hands in `list` (ascending indices below 2048) ordered by score (scoreHole values,
  // which are below 2^24), ties in index order: the order a stable sort by score gives, as
  // one numeric sort of score * 2048 + index instead of a comparator call per step.
  function sortByScore(list, score) {
    const L = list.length, keys = new Float64Array(L), out = new Int32Array(L);
    for (let j = 0; j < L; j++) keys[j] = score[list[j]] * 2048 + list[j];
    keys.sort();
    for (let j = 0; j < L; j++) out[j] = keys[j] % 2048;
    return out;
  }
  // scoreHole's cache key (the rank pair) for a hole on the current board, or -1 when its suits
  // could make a flush there and it is scored on its own. Holes with the same key score the same.
  function holeKey(a, b) {
    const sa = a & 3, sb = b & 3;
    return !SB_ALL && (sa === sb ? SB_CNT[sa] < 3 : SB_CNT[sa] < 4 && SB_CNT[sb] < 4) ? (a >> 2) * 13 + (b >> 2) : -1;
  }
  function scoreHole(a, b) {
    const sa = a & 3, sb = b & 3;
    if (!SB_ALL && (sa === sb ? SB_CNT[sa] < 3 : SB_CNT[sa] < 4 && SB_CNT[sb] < 4)) {
      const key = (a >> 2) * 13 + (b >> 2);
      const t = SB_T[key];
      if (t >= 0) return t;
      SB_BUF[SB_N] = a; SB_BUF[SB_N + 1] = b;
      return (SB_T[key] = evaluate(SB_BUF, SB_N + 2));
    }
    SB_BUF[SB_N] = a; SB_BUF[SB_N + 1] = b;
    return evaluate(SB_BUF, SB_N + 2);
  }

  function scoreCategory(score) {
    return score >> 20;
  }

  function describeScore(score) {
    const cat = score >> 20;
    const a = (score >> 16) & 15, b = (score >> 12) & 15;
    switch (cat) {
      case 8: return a === 12 ? 'Royal flush' : 'Straight flush, ' + RANK_NAMES[a] + ' high';
      case 7: return 'Four ' + RANK_PLURAL[a];
      case 6: return 'Full house, ' + RANK_PLURAL[a] + ' full of ' + RANK_PLURAL[b];
      case 5: return 'Flush, ' + RANK_NAMES[a] + ' high';
      case 4: return 'Straight, ' + RANK_NAMES[a] + ' high';
      case 3: return 'Three ' + RANK_PLURAL[a];
      case 2: return 'Two pair, ' + RANK_PLURAL[a] + ' and ' + RANK_PLURAL[b];
      case 1: return 'Pair of ' + RANK_PLURAL[a];
      default: return RANK_NAMES[a] + ' high';
    }
  }

  const NUM_COMBOS = 1326;
  const COMBO_HI = new Uint8Array(NUM_COMBOS);
  const COMBO_LO = new Uint8Array(NUM_COMBOS);
  const COMBO_INDEX = new Int16Array(52 * 52).fill(-1);
  const COMBO_CLASS = new Uint8Array(NUM_COMBOS);
  const CLASS_NAMES = new Array(169);
  const CLASS_COMBO_COUNT = new Uint8Array(169);

  {
    let k = 0;
    for (let a = 51; a >= 1; a--) {
      for (let b = a - 1; b >= 0; b--) {
        COMBO_HI[k] = a;
        COMBO_LO[k] = b;
        COMBO_INDEX[a * 52 + b] = k;
        COMBO_INDEX[b * 52 + a] = k;
        const ra = a >> 2, rb = b >> 2;
        let row, col;
        if (ra === rb) { row = col = 12 - ra; }
        else if ((a & 3) === (b & 3)) { row = 12 - ra; col = 12 - rb; }
        else { row = 12 - rb; col = 12 - ra; }
        const cls = row * 13 + col;
        COMBO_CLASS[k] = cls;
        CLASS_COMBO_COUNT[cls]++;
        k++;
      }
    }
    for (let row = 0; row < 13; row++) {
      for (let col = 0; col < 13; col++) {
        const hi = RANKS[12 - Math.min(row, col)], lo = RANKS[12 - Math.max(row, col)];
        CLASS_NAMES[row * 13 + col] = row === col ? hi + lo : hi + lo + (row < col ? 's' : 'o');
      }
    }
  }

  const PREFLOP_ORDER = (
    'AA KK QQ JJ TT 99 AKs 88 AQs AJs AKo KQs 77 ATs AQo KJs AJo A9s 66 QJs ATo KTs A8s KQo A7s QTs KJo 55 K9s A9o JTs A5s KTo 44 A6s A8o A4s QJo Q9s K8s A7o 33 K9o A3s J9s QTo K7s A2s T9s A5o A6o 22 K6s Q8s A4o JTo K8o K5s Q9o J8s A3o K4s 98s T8s K7o Q7s K3s A2o J9o Q8o K6o Q6s J7s K2s 87s Q5s T9o K5o 97s Q4s J8o T7s K4o Q7o Q3s J6s K3o T8o 76s Q6o J5s Q2s T6s 86s J7o J4s K2o Q5o 98o 65s 96s J3s T7o Q4o 54s J6o J2s Q3o 75s T5s 97o T4s 95s 87o J5o Q2o T3s T6o 64s 85s J4o 96o T2s J3o 94s 53s 86o 93s 84s 76o T5o J2o T4o 74s 92s 95o 85o T3o 65o 75o T2o 83s 82s 73s 63s 43s 94o 93o 54o 52s 84o 64o 74o 72s 92o 62s 42s 83o 53o 32s 82o 63o 73o 43o 72o 52o 62o 42o 32o'
  ).split(' ');

  const CLASS_RANK = new Int16Array(169);
  const CLASS_STRENGTH = new Float64Array(169);
  const COMBO_PREFLOP_STRENGTH = new Float64Array(NUM_COMBOS);
  {
    const nameToClass = {};
    CLASS_NAMES.forEach((n, i) => { nameToClass[n] = i; });
    let cum = 0;
    PREFLOP_ORDER.forEach((name, i) => {
      const cls = nameToClass[name];
      CLASS_RANK[cls] = i;
      const n = CLASS_COMBO_COUNT[cls];
      CLASS_STRENGTH[cls] = 1 - (cum + n / 2) / NUM_COMBOS;
      cum += n;
    });
    for (let k = 0; k < NUM_COMBOS; k++) COMBO_PREFLOP_STRENGTH[k] = CLASS_STRENGTH[COMBO_CLASS[k]];
  }

  // All-in equity of each starting-hand class against each other one (169 x 169, upper
  // triangle with the diagonal, Uint16 / 65535), from scripts/preflop-equity.js.
  const PF_EQ_B64 = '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PrT1szWzELQntuRPPk1zht5eCbTls+i0ALmFuDa4sLhFuie7VnEDcK+8Tb5WeCWlFqd3qHWr7KzYrNutaq/hdpp0n73vvsKsU3xgo3qkc6Ycqaqryquqreh3q3aVvcy/ZK6cqDB91qG8o3Kle6mEq8+sX3lxeh+/csPPsGus36kkgbKjxaEIphapdKttekZ60767w3+zja/Gqjur6YD9npqh36XLqO13KnokvfXCYra3r42taKlwpsOB8p7xoTSlVXcZeQK/wcOotXKztK7prKWpgqZ2ghOjz6apeCR5nr/zxIS1fLOVsyKwv6xKqdGqkoTFpwh56XkfwbPFe7ggtdOzbrThr/isdK6ErryFXn/6sDOwurBZsCaxG7H2sVWzumoEaC5Qg1N1s92gtKPdpLio6qfOpwmpxKgwUM1NVoaVvgJfCbKlsim1drVxtwa5BLpauut1j3QOu1Ooz7sPenmjOKQXpzOpVawurc6ttncvd3a8casKveGqoX3rovSiU6WqqEGrp6twebl4WbygrK6/663tqBWClKCworKlJ6hXq1B59Hg5umWwiL/GrrOqOqhYgVCgbKM6pvSp/HdNetW7xa7bwyuxLK2QqoinBYMjoLijZqYeeX96arsSr13C0LTQrxytWaovp9+DfaOHpuR5o3mAvOOv28NgtCi0pbDlrOipRaqchcWn+3hre/+9kLARxdO14LIDs1mwkK4BrmSviIbrfxmsCq1srNmrf6zIrLCt3mehZRZQRVFekuuzGKAJo1Wl/KKHpBykDqUrZ/VkIlOCmMJRka9onTqgFqP/o32ktqMlpQtRI01ahvq977m+XA2uULLEsRy187c0uMO5kHIVdGC1uafJpK246Xn6odyiqaRgp56rxqvXdQd2+bY/qiqmcryVp4J7y59OoXulCKnxqu90dXWZtlmss6kzvNioDKVpfN2ePKJIpUqnBnSJdS21i6piq8i+Bay1qb+ljH/knvShlKQQddp2BrYerKWr4sEgscqs8Kj3paqB5qIdpqZ16nb4tmur4at3wySze6+mrKqo7KnSguamAHbTd0O4P61PrmXECrNWs56wBawRrtytD4REgAmnxKURphOlQKd3p8BlpGLyT2hRX4/tksOz6p+uopugd6EnoliksGXXYU9TopQDUWOQ4K+GnuSei6K7oSWjZ6MXaDxm7Fb2mNmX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';
  let PF_EQ = null;
  function preflopEquityTable() {
    if (PF_EQ) return PF_EQ;
    const bin = typeof atob === 'function' ? atob(PF_EQ_B64) : Buffer.from(PF_EQ_B64, 'base64').toString('binary');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const tri = new Uint16Array(bytes.buffer);
    const eq = new Float64Array(169 * 169);
    let k = 0;
    for (let a = 0; a < 169; a++) {
      for (let b = a; b < 169; b++) {
        const v = tri[k++] / 65535;
        eq[a * 169 + b] = a === b ? 0.5 : v;
        eq[b * 169 + a] = a === b ? 0.5 : 1 - v;
      }
    }
    PF_EQ = eq;
    return eq;
  }

  // Top `frac` of hands by preflop order, with a soft edge: real players mix in hands around
  // their cut-off (and the odd hand well outside it), so hands just past the line keep some
  // weight instead of zero. The total still comes to about `frac` of all combos.
  const CLASS_ORDER_MID = (() => {
    const mid = new Float64Array(169);
    let cum = 0;
    for (let i = 0; i < 169; i++) {
      const cls = CLASS_NAMES.indexOf(PREFLOP_ORDER[i]);
      const n = CLASS_COMBO_COUNT[cls];
      mid[cls] = (cum + n / 2) / NUM_COMBOS;
      cum += n;
    }
    return mid;
  })();
  function topClassWeights(frac, hard) {
    const w = new Float64Array(169);
    const f = Math.max(0, Math.min(1, frac));
    if (hard || f <= 0 || f >= 1) {
      const target = f * NUM_COMBOS;
      let cum = 0;
      for (let i = 0; i < 169; i++) {
        const cls = CLASS_NAMES.indexOf(PREFLOP_ORDER[i]);
        const n = CLASS_COMBO_COUNT[cls];
        if (cum + n <= target) w[cls] = 1;
        else if (cum < target) w[cls] = (target - cum) / n;
        cum += n;
        if (cum >= target) break;
      }
      return w;
    }
    const width = Math.max(0.025, 0.3 * f);
    const total = (shift) => {
      let t = 0;
      for (let c = 0; c < 169; c++) t += CLASS_COMBO_COUNT[c] * sigmoid((f + shift - CLASS_ORDER_MID[c]) / width);
      return t / NUM_COMBOS;
    };
    let lo = -1, hi = 1;
    for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if (total(m) < f) lo = m; else hi = m; }
    const sh = (lo + hi) / 2;
    for (let c = 0; c < 169; c++) w[c] = sigmoid((f + sh - CLASS_ORDER_MID[c]) / width);
    return w;
  }

  // ---------- Population priors for reads ----------
  // Each kind of decision is a family of yes/no choices, seen in a few contexts:
  //   vpip    plays the hand (calls or raises preflop), by position group
  //   pfr     raises, given that they play the hand, by position group
  //   bet     bets when nobody has bet yet: c-bet spots, other flop spots, turn, river
  //   fold    folds when facing a bet, by street
  //   raise   raises when facing a bet, given that they don't fold, by street
  // `mu` is the population's rate in each context ('all' = over every context), `tau` how far
  // a typical player sits from the population on the log-odds scale, and `tauC` how much a
  // player's rate in one context can differ from their own rate in the others.
  // `rates` are single-context stats as [population rate, prior strength in hands].
  // 'home' is fitted from the owner's hand logs (test/fit-priors.js), so a friend seen for the
  // first time is read as the home game's average player, not a generic amateur. 'solid' is
  // the old 'typical' (a sound regular); it stands for hero's own range.
  const READ_PRIORS = {
    home: {
      vpip: { mu: { all: 0.644, early: 0.667, late: 0.733, blinds: 0.584, other: 0.644 }, tau: 0.35, tauC: 0.3 },
      pfr: { mu: { all: 0.253, early: 0.243, late: 0.241, blinds: 0.258, other: 0.253 }, tau: 1.15, tauC: 0.3 },
      bet: { mu: { all: 0.272, cbet: 0.351, flop: 0.181, turn: 0.257, river: 0.422, other: 0.272 }, tau: 0.5, tauC: 0.3 },
      fold: { mu: { all: 0.46, allMW: 0.541, flop: 0.378, turn: 0.435, river: 0.575, flopMW: 0.53, turnMW: 0.482, riverMW: 0.677, flopOld: 0.49, turnOld: 0.458, riverOld: 0.632, other: 0.46 }, tau: 0.35, tauC: 0.3 },
      raise: { mu: { all: 0.19, flop: 0.21, turn: 0.14, river: 0.244, other: 0.19 }, tau: 0.35, tauC: 0.3 },
      rates: {
        threeBet: [0.165, 10], callBig: [0.51, 6], foldAfterAgg: [0.351, 8], foldCbet: [0.348, 5], wtsd: [0.277, 5],
        f3bet: [0.133, 5], fourBet: [0.5, 5], limp: [0.572, 6], limpFold: [0.52, 6],
      },
      // Response to a single open raise by its size (raise-to <= 2.5bb, <= 3.5bb, more):
      // continue (call or 3-bet) and 3-bet, as shares of their chances to respond.
      // Fitted on 78 responses: they continue against three in four opens of up to 3.5bb and 3-bet
      // a quarter of them (min-raise wars); bigger opens get about half.
      vsOpen: { small: [0.75, 0.3], medium: [0.72, 0.25], large: [0.49, 0.17], k: 6 },
      // betSize is their usual bet (the median; the mean is pulled up by shoves).
      af: 1.28, betSize: 0.5,
      // Range tilt (see buildRange) for lines with a bet or raise and for check/call lines: the
      // friends' shown hands sit a little lower than the model puts them after checking and
      // calling. After betting they fit +0.15, but showdowns over-sample value there (bluffs that
      // win uncontested are never shown), so it stays 0. k is the penalty that keeps a player near
      // it; kUp is for reading a betting line stronger than this. A player's own tilt moves slowly
      // (k 30, was 6; kUp 100, was 20): a few dozen shows are mostly noise (with the value-share
      // change, SHOW_VALUE_K: shown hands on the bots' simulated hands x1.75 -> x1.80, real logs
      // x1.69 -> x1.70, players seen most x1.65 -> x1.70).
      tilt: { agg: 0, pas: -0.15, k: 30, kUp: 100 },
      // Range noise (see applyAction): the share of each line's hands that take it whatever
      // their strength. The friends' showdowns fit about half.
      noise: { mu: 0.45, k: 6 },
      // Players who re-raised preflop (3-bet or more) fold less to bets after the flop: 38% against
      // 51% for everyone in the logs (25% on the flop and turn). Odds multiplier on their fold
      // rates (the benchmark's best; a single open raise made no difference there).
      reraisedFold: 0.65,
      // Facing a bet after checking on that street, friends fold more and check-raise about half
      // as often as their raise rate says; facing a bet before acting on the street (a lead into
      // them) they raise more. Odds multiplier on folds, multipliers on the raise share of
      // continues. Fitted on the facing-bet log-loss of both sessions in the logs (old format
      // 0.895 -> 0.877, new 0.869 -> 0.857; each session alone picks about these values).
      line: { checkedFold: 1.25, checkedRaise: 0.5, unactedRaise: 1.4 },
      // Bets of `size` x pot or more: every hand of medium strength or better makes them at least at
      // `floor` x the player's bet rate (applyAction), so a pot-size bet is no longer read as mostly
      // the top of the range plus bluffs. In both logs the friends' bigger bets showed weaker hands:
      // mean made-hand percentile 0.84 under 0.45 pot, 0.78 at 0.45-0.85, 0.70 at 0.85-1.2, 0.61 above
      // (87 shown bets; log size per percentile -0.69 +- 0.33), and 10 of 23 shown bets of 0.85 pot or
      // more were medium pairs (percentile 0.49-0.77). Shown hands after a pot-size or bigger bet
      // went from x1.08 to x1.26 of a random guess (22 shows; all shows x1.58 -> x1.63, 31 Oct and
      // 1 Nov both up; action log-loss unchanged). Hero's own range (solid) keeps the old rule.
      bigBetMedium: { size: 0.9, floor: 1 },
      // Bets on the turn (4) or river (5) by a player who only called on the street before (a lead
      // into that street's bettor, or a bet once checked to): `odds` scales the odds of their bet rate
      // on that street, `noise` their range noise on that bet, `bluff` the bluff share. Friends rarely
      // bet after calling: 13% on the turn (87 chances) and 26% on the river (77), against 25% / 48%
      // after a checked street and 43% / 55% after betting it (all logs, 369 hands). Every turn lead
      // after a flop call in the new logs was shown (4 of 4: two pair twice, a turned top pair, a turned
      // straight), all made by the turn card; read from the whole turn rate with half the range random,
      // they looked like a third bluffs and draws. No random share and half the bluffs fit the shown
      // turn bets best (x2.07 -> x3.30 of a guess, 8 shows; river x1.51 -> x1.54, 11 shows).
      afterCall: { 4: { odds: 0.43, noise: 0, bluff: 0.5 }, 5: { odds: 0.48, noise: 0, bluff: 0.5 } },
      // Players with much of their stack already in the pot fold less (v1.8.10): fold odds x exp(commitFold x c), c =
      // committed / (committed + behind) at the decision. Fitted on every friend facing a bet after the flop in all logs
      // (750 decisions, 308 hands): -1.8 +- 1.0 against the read (heads-up -2.3, multiway -0.9). Facing a bet with 30%+
      // of their stack in, friends folded 27% where the read said 44% (n 11), 15-30% in: 29% vs 36% (n 41); under 5%
      // in, on target (51% vs 52%, n 509). On 2 Nov the solver bet king-high into meww (60% of his stack in, 20% needed
      // to call) reading 51% folds; with the scale about 26%.
      commitFold: -1.8,
      // Preflop call ranges by what was called (v1.8.65, CALL_WIDTH; off: input.callWidth true turns it on, an object turns
      // it on and replaces fields): a small blind completing with no raise in reads as the top `sbPlay` of hands (their own
      // share of small blinds played, `sb` the table's share as the prior, k pseudo-chances), and a call of a raise to `big`
      // big blinds or more as the top `callBig`, in place of their VPIP (less the raising band, as every call range). See
      // computeStats and buildRange. Off on the v18r simulator (-7.3 +- 5.2 bb/100 over four tables, -1.4 SE, where the logs'
      // shows fit it +24 nats); sbPlay is still read for the hand log.
      callWidth: { sb: 0.83, k: 10, big: 8 },
      // Raises after the flop follow preflop aggression (v1.8.65, RAISE_LINK; input.raiseLink false is the v1.8.64 rule, a
      // number sets pfr): the raise family's prior moves by pfr x the player's PFR offset. Every friend's answer to a bet
      // after the flop in all logs to 10 Dec (5,619, 465 raises), predicted from earlier hands: +9.9 +- 3.0 nats over the
      // read (to 20 Nov +3.2 +- 2.2, from 21 Nov +6.6 +- 2.0; 0.3 is the first half's best of 0.2-0.8). Passive players
      // with few answers gain (leballs, kaka, Ploen, tawan raised 18 times where the read said 38); players with hundreds
      // of answers barely move. A lower raise level for everyone instead: +2.2 to +4.7.
      raiseLink: { pfr: 0.3 },
      // Preflop raises as a mix (v1.8.74, RAISE_MIX; input.raiseMix false is the v1.8.69 rule, an object replaces fields):
      // the share m of a player's first raises and rr of their first re-raises that are not all-in is read as coming from
      // everything they play; raises to more than `from` big blinds fade to the old read at `to`; each share moves from
      // the group's by the player's own showdown raises (prior sd `sd`). See RAISE_MIX below, preflopRange and scoreShow.
      raiseMix: { m: 0.4, rr: 0.3, from: 5, to: 8, sd: 0.15 },
    },
    solid: {
      vpip: { mu: { all: 0.28, early: 0.224, late: 0.35, blinds: 0.28, other: 0.28 }, tau: 0.8, tauC: 0.35 },
      pfr: { mu: { all: 0.5, early: 0.5, late: 0.5, blinds: 0.5, other: 0.5 }, tau: 0.8, tauC: 0.35 },
      bet: { mu: { all: 0.38, cbet: 0.6, flop: 0.38, turn: 0.38, river: 0.38, other: 0.38 }, tau: 0.8, tauC: 0.45 },
      fold: { mu: { all: 0.45, allMW: 0.5, flop: 0.45, turn: 0.45, river: 0.45, flopMW: 0.5, turnMW: 0.5, riverMW: 0.5, flopOld: 0.45, turnOld: 0.45, riverOld: 0.45, other: 0.45 }, tau: 0.8, tauC: 0.45 },
      raise: { mu: { all: 0.165, flop: 0.165, turn: 0.165, river: 0.165, other: 0.165 }, tau: 0.8, tauC: 0.45 },
      rates: {
        threeBet: [0.063, 10], callBig: [0.21, 6], foldAfterAgg: [0.18, 8], foldCbet: [0.45, 5], wtsd: [0.3, 5],
        f3bet: [0.5, 5], fourBet: [0.45, 5], limp: [0.3, 6],
      },
      vsOpen: { small: [0.38, 0.07], medium: [0.32, 0.06], large: [0.26, 0.05], k: 6 },
      af: 1.8, betSize: 0.6,
      tilt: { agg: 0, pas: 0, k: 6, kUp: 20 },
      noise: { mu: 0.25, k: 6 },
      reraisedFold: 1,
    },
  };
  // A table style shifts the home prior: tighter players play fewer hands and fold more.
  function shiftedPrior(base, d) {
    const out = JSON.parse(JSON.stringify(base));
    for (const fam of Object.keys(d)) {
      const f = out[fam];
      if (f && f.mu) for (const k of Object.keys(f.mu)) f.mu[k] = sigmoid(logit(f.mu[k]) + d[fam]);
    }
    return out;
  }
  READ_PRIORS.tight = shiftedPrior(READ_PRIORS.home, { vpip: -0.9, pfr: 0.2, fold: 0.3, bet: 0.1 });
  READ_PRIORS.loose = shiftedPrior(READ_PRIORS.home, { vpip: 0.5, pfr: -0.2, fold: -0.3, bet: -0.1 });
  READ_PRIORS.typical = READ_PRIORS.home;
  // Hero's own range (for hero's story and the river and turn solvers) is read as a solid
  // regular's, not as the home game's average player: hero plays the solver's advice.
  const HERO_STYLE = 'solid';
  function readPrior(style) {
    if (style && typeof style === 'object' && style.vpip && style.vpip.mu) return style;
    return READ_PRIORS[style] || READ_PRIORS.home;
  }
  // The old flat summary of each style (kept for anything that reads it).
  const TABLE_PRIORS = {};
  for (const k of Object.keys(READ_PRIORS)) {
    const p = READ_PRIORS[k];
    const ftb = p.fold.mu.all;
    TABLE_PRIORS[k] = { vpip: p.vpip.mu.all, pfr: p.vpip.mu.all * p.pfr.mu.all, af: p.af, betFreq: p.bet.mu.all, foldToBet: ftb, raiseFreq: (1 - ftb) * p.raise.mu.all };
  }

  const EMPTY_TALLY = { pfFold: 0, pfCall: 0, pfRaise: 0, check: 0, bet: 0, call: 0, raise: 0, fold: 0, pf3betOpp: 0, pf3bet: 0, pfBigOpp: 0, pfBigCall: 0, aggVsN: 0, aggVsFold: 0, cbetOpp: 0, cbet: 0, vsCbet: 0, foldCbet: 0, sawFlop: 0, wtsd: 0, limpOpp: 0, limp: 0, f3betOpp: 0, f3bet: 0, pf4bet: 0, limpFaceN: 0, limpFold: 0 };
  const STREET_KEYS = { 3: 'flop', 4: 'turn', 5: 'river' };
  // Facing-bet size buckets (bet as a fraction of the pot before it) and the size each one stands for.
  const SIZE_BUCKETS = [['small', 0.33], ['medium', 0.66], ['large', 1.1]];
  // Pseudo-counts behind the table's and each player's fold rate in a size bucket (computeStats).
  const TABLE_SIZE_K = 20, SIZE_K = 64;
  // Pseudo-shows behind each player's value share of their bets (computeStats).
  const SHOW_VALUE_K = 30;
  const BIG_BET = 0.75;

  // Balanced-play references for a bet of f x pot.
  const eqFold = (f) => f / (1 + f);
  const eqValueShare = (f) => (1 + f) / (1 + 2 * f);
  // Position groups: 'late' = button and cutoff, 'blinds' = SB and BB, 'early' = the rest.
  const POS_SCALE = { early: 0.8, late: 1.25, blinds: 1 };

  // How often a player with fold-to-bet `ftb` folds to a bet of `f` x pot, before any size-specific data.
  // Fitted on the logs' first responses to postflop bets: the fold odds grow with the bet size to the
  // power 0.9 up to about 0.8 pot (20% folds to min-bets, 44% to a third, 67-74% to 0.55-0.9 pot), then
  // barely (to the power 0.2): friends call overbets about as often as pot-size bets, and the old curve's
  // extra folds above pot made weak overbets look profitable (they lost real money). `ftb` is read as the
  // fold rate against a third of the pot, about the usual bet in the home game.
  const FOLD_CURVE = { ref: 0.33, k: 0.9, flat: 0.8, k2: 0.2 };
  function modelFold(ftb, f) {
    const C = FOLD_CURVE;
    const x = Math.max(0.05, f);
    const lf = C.k * Math.log(Math.min(x, C.flat) / C.ref) + (x > C.flat ? C.k2 * Math.log(x / C.flat) : 0);
    return clamp(sigmoid(logit(clamp(ftb, 0.02, 0.98)) + lf), 0.03, 0.97);
  }

  // Strength (percentile against every hand) of one known hand on a board, without potential.
  function handPercentile(hole, board) {
    const dead = new Uint8Array(52);
    board.forEach((c) => { dead[c] = 1; });
    setBoard(board, board.length);
    const mine = scoreHole(hole[0], hole[1]);
    let below = 0, ties = 0, total = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      const a = COMBO_HI[k], b = COMBO_LO[k];
      if (dead[a] || dead[b] || a === hole[0] || a === hole[1] || b === hole[0] || b === hole[1]) continue;
      const sc = scoreHole(a, b);
      total++;
      if (sc < mine) below++; else if (sc === mine) ties++;
    }
    return total ? (below + ties / 2) / total : 0.5;
  }

  // Shown hands -> how many of their bets and raises were value, thin value or bluffs.
  // A bet counts as value when the hand was in the top 30% of all hands on that board,
  // a bluff when it was in the bottom 45% (semi-bluffs with draws count as bluffs).
  const showCache = typeof WeakMap !== 'undefined' ? new WeakMap() : null;
  // A hand shown after its owner folded never reached the end of the line it would be scored
  // against, so it says nothing about that line's range (friends often show folded hands).
  // It still counts in classifyShows: bets made before the fold are real bluffs.
  function foldedShow(sh) {
    return !!(sh && (sh.folded || Object.values(sh.actions || {}).some((a) => a === 'fold')));
  }

  function classifyShows(shows) {
    const out = { value: 0, bluff: 0, mid: 0, bigValue: 0, bigBluff: 0, bigMid: 0, hands: 0 };
    for (const sh of shows || []) {
      if (!sh || !sh.cards || sh.cards.length !== 2 || !sh.board) continue;
      let c = showCache && showCache.get(sh);
      if (!c) {
        const hole = sh.cards.map(parseCard), board = sh.board.map(parseCard);
        if (hole.some((x) => x < 0) || board.some((x) => x < 0)) continue;
        c = (sh.agg || []).filter((a) => a.n >= 3 && a.n <= board.length).map((a) => ({
          big: a.frac >= BIG_BET, p: handPercentile(hole, board.slice(0, a.n)),
        }));
        if (showCache) showCache.set(sh, c);
      }
      if (c.length) out.hands++;
      for (const a of c) {
        const kind = a.p >= 0.7 ? 'value' : a.p < 0.45 ? 'bluff' : 'mid';
        out[kind]++;
        if (a.big) out['big' + kind[0].toUpperCase() + kind.slice(1)]++;
      }
    }
    return out;
  }

  // ---------- Per-player reads ----------
  // A player's tally split into the contexts of each decision family, as [times, chances].
  function tallyCells(t) {
    const z = (x) => Math.max(0, x || 0);
    const cell = (x, n) => [Math.min(z(x), z(n)), z(n)];
    const pos = t.pos || {};
    const vpip = {}, pfr = {};
    let hn = 0, hv = 0, hr = 0;
    for (const k of ['early', 'late', 'blinds']) {
      const x = Object.assign({ n: 0, vpip: 0, pfr: 0 }, pos[k] || {});
      vpip[k] = cell(x.vpip, x.n); pfr[k] = cell(x.pfr, x.vpip);
      hn += z(x.n); hv += z(x.vpip); hr += z(x.pfr);
    }
    const hands = z(t.pfFold) + z(t.pfCall) + z(t.pfRaise), played = z(t.pfCall) + z(t.pfRaise);
    vpip.other = cell(played - hv, hands - hn);
    pfr.other = cell(z(t.pfRaise) - hr, played - hv);
    const st = (k) => Object.assign({ check: 0, bet: 0, call: 0, raise: 0, fold: 0 }, (t.st && t.st[k]) || {});
    const f = st('flop'), tu = st('turn'), r = st('river');
    const bet = {
      cbet: cell(t.cbet, t.cbetOpp),
      flop: cell(f.bet - z(t.cbet), f.bet + f.check - z(t.cbetOpp)),
      turn: cell(tu.bet, tu.bet + tu.check),
      river: cell(r.bet, r.bet + r.check),
    };
    const fold = {}, raise = {};
    // Folds are split into heads-up and multiway spots (friends fold far more often when others
    // are still in), plus counts saved before the split was tracked, which keep the mixed rate.
    const part = (src, k) => Object.assign({ check: 0, bet: 0, call: 0, raise: 0, fold: 0 }, (src && src[k]) || {});
    for (const [k, x] of [['flop', f], ['turn', tu], ['river', r]]) {
      const mw = part(t.stMw, k), old = part(t.stOld, k);
      const facing = (y) => y.fold + y.call + y.raise;
      fold[k] = cell(x.fold - mw.fold - old.fold, facing(x) - facing(mw) - facing(old));
      fold[k + 'MW'] = cell(mw.fold, facing(mw));
      fold[k + 'Old'] = cell(old.fold, facing(old));
      raise[k] = cell(x.raise, x.call + x.raise);
    }
    // Counts from reads saved before per-street tallies existed.
    const sum = (key) => f[key] + tu[key] + r[key];
    bet.other = cell(z(t.bet) - sum('bet'), z(t.bet) + z(t.check) - sum('bet') - sum('check'));
    fold.other = cell(z(t.fold) - sum('fold'), z(t.fold) + z(t.call) + z(t.raise) - sum('fold') - sum('call') - sum('raise'));
    raise.other = cell(z(t.raise) - sum('raise'), z(t.call) + z(t.raise) - sum('call') - sum('raise'));
    return { vpip, pfr, bet, fold, raise };
  }

  // One player's rates in a decision family: rate_c = sigmoid(mu_c + u + v_c), where u (prior
  // spread tau, see T_DF) is how the player differs from the population across the whole family and v_c
  // (prior N(0, tauC^2)) a smaller difference in one context. Maximum a posteriori by Newton
  // steps. Because u is shared, a few flop decisions also inform the turn and river, and the
  // population's street and position effects apply from a player's first hand.
  // `certainty` is the share of the between-player spread that the player's data has resolved
  // (0 = nothing seen, near 1 = many hands).
  // The spread between players is a Student-t (3 degrees of freedom) on the log-odds scale:
  // like a normal with sd tau for players near the average, with heavier tails, so a real
  // outlier (a friend who plays every hand) is learned in tens of hands, not hundreds.
  const T_DF = 3;
  function fitFamily(cells, fam) {
    const keys = Object.keys(fam.mu).filter((k) => k !== 'all' && k !== 'allMW');
    const m = {};
    for (const k of keys) m[k] = logit(clamp(fam.mu[k], 0.01, 0.99));
    const t2 = fam.tau * fam.tau, ic2 = 1 / (fam.tauC * fam.tauC);
    let u = 0, H = -1 / t2;
    for (let it = 0; it < 40; it++) {
      // Prior gradient and a always-negative curvature (iteratively reweighted).
      const w = (T_DF + 1) / (T_DF * t2 + u * u);
      let g = -w * u, h = -w;
      for (const k of keys) {
        const c = cells[k];
        if (!c || !(c[1] > 0)) continue;
        const p = sigmoid(m[k] + u);
        g += c[0] - c[1] * p; h -= c[1] * p * (1 - p);
      }
      const step = clamp(g / h, -1, 1);
      u -= step; H = h;
      if (Math.abs(step) < 1e-6) break;
    }
    const rate = {}, n = {};
    for (const k of keys) {
      const c = cells[k] || [0, 0];
      let v = 0;
      if (c[1] > 0) {
        for (let it = 0; it < 12; it++) {
          const p = sigmoid(m[k] + u + v);
          const g = c[0] - c[1] * p - v * ic2, h = -c[1] * p * (1 - p) - ic2;
          const step = g / h;
          v -= step;
          if (Math.abs(step) < 1e-6) break;
        }
      }
      rate[k] = sigmoid(m[k] + u + v);
      n[k] = c[1];
    }
    const sd = Math.sqrt(-1 / H);
    return {
      u, sd, rate, n,
      all: sigmoid(logit(clamp(fam.mu.all, 0.01, 0.99)) + u),
      allMW: fam.mu.allMW != null ? sigmoid(logit(clamp(fam.mu.allMW, 0.01, 0.99)) + u) : null,
      certainty: clamp(1 - (sd * sd) / t2, 0, 1),
    };
  }

  const tallyNumbers = (t, out, sign) => {
    for (const k of Object.keys(t || {})) {
      if (k === 'shows' || k === 'pred') continue;
      const v = t[k];
      if (typeof v === 'number') out[k] = (out[k] || 0) + sign * v;
      else if (v && typeof v === 'object' && !Array.isArray(v)) tallyNumbers(v, out[k] || (out[k] = {}), sign);
    }
    return out;
  };
  // Every known player's counts added up: the table's own population, so the prior follows
  // the friends actually being played even when they differ from the logs it was fitted on.
  function poolTally(tallies) {
    const out = {};
    for (const t of tallies || []) if (t) tallyNumbers(t, out, 1);
    return out;
  }

  // Blend the fitted prior's population rates with the pooled table (minus the player
  // being read), weighted by how many decisions the table has shown in each family.
  const POOL_K = 120;
  function pooledPrior(base, pool, own) {
    if (!pool) return base;
    const rest = tallyNumbers(own || {}, tallyNumbers(pool, {}, 1), -1);
    const cells = tallyCells(Object.assign({}, EMPTY_TALLY, rest));
    const out = Object.assign({}, base);
    for (const fam of ['vpip', 'pfr', 'bet', 'fold', 'raise']) {
      const b = base[fam], c = cells[fam];
      const mu = {};
      let X = 0, N = 0;
      for (const k of Object.keys(b.mu)) {
        if (k === 'all' || k === 'allMW') { if (k === 'allMW') mu.allMW = b.mu.allMW; continue; }
        const x = c[k] ? c[k][0] : 0, nn = c[k] ? c[k][1] : 0;
        X += x; N += nn;
        // Per context, add the pooled counts to the prior's rate as pseudo-counts.
        mu[k] = (x + POOL_K * b.mu[k]) / (nn + POOL_K);
      }
      mu.all = (X + POOL_K * b.mu.all) / (N + POOL_K);
      out[fam] = Object.assign({}, b, { mu });
    }
    // The table's counts minus this player's (the size buckets' table correction uses them).
    out.poolRest = rest;
    return out;
  }

  // Beta-binomial rate: (times + k * prior) / (chances + k).
  const betaRate = (x, n, prior, k) => (Math.max(0, x || 0) + k * prior) / (Math.max(0, n || 0) + k);

  // ctx.multiway: the read is for a pot with two or more opponents, so fold rates are the
  // player's multiway ones (stats.read keeps both, for predictAction).
  // The table's showdown hit factor for read trust (input.trustShows false): shown hands sat in the likelier half of the
  // read's range 0.447 of the time over all logs to 24 Nov (993 shows), so 0.447 / 0.5.
  const TRUST_HIT = 0.9;
  // Steadier tilt fit (v1.8.54, TILT_FIT; input.tiltFit false is the v1.8.52 rule, a number sets the scale): the prior's
  // pull on a player's learned range tilts (READ_PRIORS' tilt k and kUp) x scale. The shows' likelihoods are nearly flat
  // between the grid's -0.15 and 0, so with k 30 a few tenths of a nat (the same shows scored against slightly different
  // reads on the panel and in a rebuild) moved Mark's passive tilt between -0.15 and -0.075 and flipped a 49bb river bet
  // (8 Dec #123). Every logged show predicted from earlier shows at the tilt the engine plays (learned tilt plus CHIP_TILT's;
  // 2,038 shows, 31 Oct - 8 Dec): x8 +4.0 nats over the old rule on passive lines (767) and +10.2 on betting lines (1,271),
  // both halves of the logs and every regular up. Players' own tilts don't beat the group's yet (no learning scores about
  // the same), but a player's still moves with many shows that lean the same way (40 of 0.2 nats each: about 0.11).
  const TILT_FIT = { scale: 8 };
  const tiltFitScale = (v) => (v === false ? 1 : typeof v === 'number' && v > 0 ? v : TILT_FIT.scale);
  /*
   * Preflop raises as a mix (v1.8.74, RAISE_MIX = the home prior's raiseMix; input.raiseMix false is the v1.8.69 rule,
   * an object replaces fields). Before, a raise was read as the top PFR of hands and a re-raise as the top threeBet. The
   * friends' shown raising hands fit far better as a mix: the share m of their first raises (rr of their first re-raises
   * that are not all-in) comes from everything they play. Raises to more than `from` big blinds fade to the old read at
   * `to` (big raises are as strong as read); all-in re-raises keep SHOVE_RANGE and DEEP_SHOVE. Hero's own range (the
   * solid prior) keeps the old read.
   * Per player (raiseMixOwn): each share moves from the group's by the player's own shown raises that reached a
   * showdown (scoreShow's fit.ml: the shown hand's log-likelihood at each RAISE_MIXES share), with a normal prior of
   * sd `sd` on it ({ sd: 0 } is the group's share for everyone).
   */
  const RAISE_MIX = READ_PRIORS.home.raiseMix;
  const RAISE_MIXES = [0, 0.15, 0.3, 0.45, 0.6, 0.75];
  function raiseMixOf(pre, sizes, rm, allin) {
    if (!rm) return 0;
    if (pre === 'raise') {
      const to = sizes && sizes.preTo;
      const fade = to > 0 && rm.to > rm.from ? clamp((rm.to - to) / (rm.to - rm.from), 0, 1) : 1;
      return clamp((+rm.m || 0) * fade, 0, 0.95);
    }
    if (pre === '3bet' && !allin) return clamp(+rm.rr || 0, 0, 0.95);
    return 0;
  }
  function raiseMixOwn(shows, rm) {
    const out = { m: rm.m, rr: rm.rr, n: 0, nrr: 0 };
    if (!(rm.sd > 0)) return out;
    let a = null, b = null;
    for (const s of shows || []) {
      const f = s && s.fit;
      if (!s || s.folded || !f || !Array.isArray(f.ml) || f.ml.length !== RAISE_MIXES.length || !f.ml.every(Number.isFinite)) continue;
      if (rm.showdown !== false && !shownAtShowdown(s)) continue;
      const pre = s.actions && s.actions.pre;
      if (pre === 'raise') { a = a ? a.map((x, i) => x + f.ml[i]) : f.ml.slice(); out.n++; }
      else if (pre === '3bet') { b = b ? b.map((x, i) => x + f.ml[i]) : f.ml.slice(); out.nrr++; }
    }
    const G = RAISE_MIXES, top = G[G.length - 1];
    const at = (sum, x) => { let j = 0; while (j < G.length - 2 && x > G[j + 1]) j++; return sum[j] + ((x - G[j]) / (G[j + 1] - G[j])) * (sum[j + 1] - sum[j]); };
    const best = (sum, mu) => {
      let bx = mu, bv = -Infinity;
      for (let i = 0; i <= 30; i++) { const x = (top * i) / 30, z = (x - mu) / rm.sd, v = at(sum, x) - 0.5 * z * z; if (v > bv + 1e-12) { bv = v; bx = x; } }
      return Math.round(bx * 1000) / 1000;
    };
    if (a) out.m = best(a, rm.m);
    if (b) out.rr = best(b, rm.rr);
    return out;
  }
  function computeStats(tally, tableStyle, pool, ctx) {
    const mwCtx = !!(ctx && ctx.multiway);
    const t = Object.assign({}, EMPTY_TALLY, tally || {});
    const prior = pooledPrior(readPrior(tableStyle), pool, tally);
    const R = prior.rates;
    const hands = t.pfFold + t.pfCall + t.pfRaise;
    const unopened = t.check + t.bet;
    const facing = t.fold + t.call + t.raise;
    const KA = 3;

    const cells = tallyCells(t);
    const fam = {};
    for (const k of ['vpip', 'pfr', 'bet', 'fold']) fam[k] = fitFamily(cells[k], prior[k]);
    // Raises after the flop follow preflop aggression (RAISE_LINK, the prior's raiseLink; ctx.raiseLink false is the
    // v1.8.64 rule, a number sets the slope): the raise family's prior is moved by pfr x the player's own PFR offset (the
    // PFR family's u, log-odds), so a player who seldom raises preflop starts from a lower raise rate after the flop and
    // their own raises move it from there as they come in.
    const rlOpt = ctx && ctx.raiseLink;
    const rlb = rlOpt === false || !prior.raiseLink ? 0 : typeof rlOpt === 'number' ? rlOpt : prior.raiseLink.pfr;
    let rPrior = prior.raise;
    if (rlb && fam.pfr.u) {
      const sh = rlb * fam.pfr.u, mu = {};
      for (const k of Object.keys(rPrior.mu)) mu[k] = sigmoid(logit(clamp(rPrior.mu[k], 0.01, 0.99)) + sh);
      rPrior = Object.assign({}, rPrior, { mu });
    }
    fam.raise = fitFamily(cells.raise, rPrior);
    const vpip = fam.vpip.all;
    const pfr = vpip * fam.pfr.all;
    const foldHU = fam.fold.all, foldMW = fam.fold.allMW != null ? fam.fold.allMW : foldHU;
    const foldToBet = mwCtx ? foldMW : foldHU;
    const stats = {
      hands,
      postflopActions: unopened + facing,
      vpip,
      pfr,
      af: (t.bet + t.raise + KA * prior.af) / (t.call + KA),
      betFreq: fam.bet.all,
      foldToBet,
      raiseFreq: (1 - foldToBet) * fam.raise.all,
      raw: {
        vpip: hands ? (t.pfCall + t.pfRaise) / hands : null,
        pfr: hands ? t.pfRaise / hands : null,
        af: t.call ? (t.bet + t.raise) / t.call : (t.bet + t.raise ? Infinity : null),
        betFreq: unopened ? t.bet / unopened : null,
        foldToBet: facing ? t.fold / facing : null,
        raiseFreq: facing ? t.raise / facing : null,
      },
      // How far this player sits from the population in each family (log-odds) and how sure we are.
      families: {},
    };
    for (const k of Object.keys(fam)) stats.families[k] = { u: fam[k].u, sd: fam[k].sd, certainty: fam[k].certainty };

    // Preflop 3-bet and flop c-bet frequencies.
    stats.threeBet = betaRate(t.pf3bet, t.pf3betOpp, R.threeBet[0], R.threeBet[1]);
    // 4-bet: re-raising after they raised and got 3-bet.
    stats.fourBet = clamp(betaRate(t.pf4bet, t.f3betOpp, R.fourBet[0], R.fourBet[1]), 0.15, 0.95);
    stats.foldTo3bet = betaRate(t.f3bet, t.f3betOpp, R.f3bet[0], R.f3bet[1]);
    stats.limp = betaRate(t.limp, t.limpOpp, R.limp[0], R.limp[1]);
    // Folding to a raise after limping (varies a lot: 29% to 86% among the friends).
    stats.limpFold = betaRate(t.limpFold, t.limpFaceN, R.limpFold ? R.limpFold[0] : 0.5, R.limpFold ? R.limpFold[1] : 6);
    // How often they call (or re-raise) a big preflop raise or shove. Home-game players call
    // shoves much wider than the bet-size math says, so the prior follows their looseness.
    const cbPrior = clamp(R.callBig[0] * Math.sqrt(vpip / Math.max(0.05, prior.vpip.mu.all)), 0.18, 0.6);
    stats.callBig = betaRate(t.pfBigCall, t.pfBigOpp, cbPrior, R.callBig[1]);
    stats.raw.callBig = t.pfBigOpp ? t.pfBigCall / t.pfBigOpp : null;
    // Preflop call ranges by what was called (CALL_WIDTH, the prior's callWidth; off: ctx.callWidth true or an object, which
    // also replaces fields, turns it on). sbPlay: the share of their small blinds they play (complete or raise) with no raise
    // in, shrunk by k chances to the table's share (the pool's counts less theirs, behind POOL_K chances at cfg.sb), moved by
    // how loose they are (their VPIP's log-odds offset). The read's VPIP for the blinds mixes the big blind, which checks.
    // sbPlay is read either way (advice reads carry it; false skips it), and ranges use it only with stats.callWidth.
    const cwOpt = ctx && ctx.callWidth;
    if (prior.callWidth && cwOpt !== false) {
      const cw = Object.assign({}, prior.callWidth, cwOpt && typeof cwOpt === 'object' ? cwOpt : {});
      const rest = prior.poolRest || {};
      const table = betaRate((rest.sbCall || 0) + (rest.sbRaise || 0), rest.sbOpp, cw.sb, POOL_K);
      const p0 = sigmoid(logit(clamp(table, 0.02, 0.98)) + fam.vpip.u);
      stats.sbPlay = clamp(betaRate((t.sbCall || 0) + (t.sbRaise || 0), t.sbOpp, p0, cw.k), 0.05, 0.99);
      stats.raw.sbPlay = t.sbOpp ? ((t.sbCall || 0) + (t.sbRaise || 0)) / t.sbOpp : null;
      if (cwOpt === true || (cwOpt && typeof cwOpt === 'object')) stats.callWidth = cw;
    }
    // Preflop raises as a mix (RAISE_MIX, the prior's raiseMix; ctx.raiseMix false is the v1.8.69 rule, an object replaces
    // fields, true turns it on for a prior without it), with the player's own shares from their shown raises.
    const rmOpt = ctx && ctx.raiseMix;
    if (rmOpt !== false && (prior.raiseMix || rmOpt === true || (rmOpt && typeof rmOpt === 'object'))) {
      const rm = Object.assign({}, RAISE_MIX, prior.raiseMix || {}, rmOpt && typeof rmOpt === 'object' ? rmOpt : {});
      stats.raiseMix = Object.assign({}, rm, raiseMixOwn(t.shows, rm));
    }
    // Folding to a bet after they already bet or raised this hand: their range is strong by then,
    // so this is much lower than their overall fold rate.
    const faPrior = clamp(R.foldAfterAgg[0] * foldToBet / Math.max(0.05, prior.fold.mu.all), 0.06, 0.4);
    stats.foldAfterAgg = betaRate(t.aggVsFold, t.aggVsN, faPrior, R.foldAfterAgg[1]);
    stats.raw.foldAfterAgg = t.aggVsN ? t.aggVsFold / t.aggVsN : null;
    stats.cbet = fam.bet.rate.cbet;
    stats.foldToCbet = betaRate(t.foldCbet, t.vsCbet, fam.fold.rate.flop, R.foldCbet[1]);
    stats.wtsd = betaRate(t.wtsd, t.sawFlop, R.wtsd[0], R.wtsd[1]);
    stats.raw.threeBet = t.pf3betOpp ? t.pf3bet / t.pf3betOpp : null;
    stats.raw.cbet = t.cbetOpp ? t.cbet / t.cbetOpp : null;
    stats.raw.foldToCbet = t.vsCbet ? t.foldCbet / t.vsCbet : null;
    stats.raw.wtsd = t.sawFlop ? t.wtsd / t.sawFlop : null;

    // Response to a single open raise, by its size in big blinds (for the preflop solver).
    // The prior follows the population's response to that size, moved by this player's looseness.
    stats.vsOpen = {};
    const vo = t.vsOpen || {};
    const looser = fam.vpip.u;
    const voRate = (x, key) => {
      const n = x.fold + x.call + x.raise;
      const [c0, r0] = prior.vsOpen[key];
      const cont = betaRate(x.call + x.raise, n, sigmoid(logit(c0) + looser), prior.vsOpen.k);
      const threeBet = Math.min(cont, betaRate(x.raise, n, clamp(r0 * stats.threeBet / Math.max(0.01, R.threeBet[0]), 0.01, 0.4), prior.vsOpen.k));
      return { cont, threeBet, n };
    };
    const voX = (key) => Object.assign({ fold: 0, call: 0, raise: 0 }, vo[key] || {});
    for (const key of ['small', 'medium', 'large']) stats.vsOpen[key] = voRate(voX(key), key);
    // 'large' with the 8bb+ answers added back: the bucket as it was before v1.8.20, read by default (vsOpenSplit off).
    const lg = voX('large'), hg = voX('huge');
    stats.vsOpen.largeAll = voRate({ fold: lg.fold + hg.fold, call: lg.call + hg.call, raise: lg.raise + hg.raise }, 'large');

    // Per street.
    stats.byStreet = {};
    for (const n of [3, 4, 5]) {
      const k = STREET_KEYS[n];
      const x = Object.assign({ check: 0, bet: 0, call: 0, raise: 0, fold: 0 }, (t.st && t.st[k]) || {});
      const ftb = fam.fold.rate[mwCtx && fam.fold.rate[k + 'MW'] != null ? k + 'MW' : k];
      stats.byStreet[n] = {
        betFreq: fam.bet.rate[k],
        foldToBet: ftb,
        raiseFreq: (1 - ftb) * fam.raise.rate[k],
        samples: x.check + x.bet + x.fold + x.call + x.raise,
      };
    }

    // Folds by the size of the bet they face, shrunk toward the size model. Each bucket's rate
    // sits at the average size seen in it (tally `fs`/`fn`), not at a fixed point: the small
    // bucket is full of min-bets, which friends call, and read at 1/3 pot it made a third-pot bet
    // look like it gets called as often as a min-bet (44% folds in the logs, 33% predicted).
    // The curve is first moved by how the whole table (everyone else's counts in the bucket,
    // TABLE_SIZE_K pseudo-counts) answers that size compared with what the curve gives the
    // table's fold rate, so a table that calls small bets more than the logs did is learned
    // from all of its players. A player's own folds then move it only slowly (SIZE_K
    // pseudo-counts): in the logs, how one friend answers one size compared with the others was
    // noise at home-game sample sizes (with 4 pseudo-counts, facing-bet predictions were worse
    // than reading every player off the table's average), while their fold rate by street is real.
    stats.foldBySize = {};
    stats.sizeAnchor = {};
    stats.raw.foldBySize = {};
    const rest = prior.poolRest && prior.poolRest.vs;
    for (const [key, c] of SIZE_BUCKETS) {
      const x = Object.assign({ fold: 0, call: 0, raise: 0, fs: 0, fn: 0 }, (t.vs && t.vs[key]) || {});
      const nf = x.fold + x.call + x.raise;
      const f = (x.fs + 2 * c) / (x.fn + 2);
      stats.sizeAnchor[key] = f;
      let base = modelFold(stats.foldToBet, f);
      const y = rest && rest[key];
      const ny = y ? Math.max(0, (y.fold || 0) + (y.call || 0) + (y.raise || 0)) : 0;
      if (ny > 0) {
        const ey = modelFold(prior.fold.mu.all, ((y.fs || 0) + 2 * c) / ((y.fn || 0) + 2));
        const ry = (Math.max(0, y.fold || 0) + TABLE_SIZE_K * ey) / (ny + TABLE_SIZE_K);
        base = clamp(sigmoid(logit(base) + logit(clamp(ry, 0.02, 0.98)) - logit(ey)), 0.02, 0.98);
      }
      stats.foldBySize[key] = (x.fold + SIZE_K * base) / (nf + SIZE_K);
      stats.raw.foldBySize[key] = nf ? x.fold / nf : null;
      stats.raw.foldBySize[key + 'N'] = nf;
    }

    // Their usual bet size, as a fraction of the pot.
    const bs = t.betSize || { n: 0, sum: 0 };
    stats.betSize = clamp((bs.sum + 3 * prior.betSize) / (bs.n + 3), 0.2, 2);

    // Value share of their bets: the aggression-based guess, corrected by hands they showed
    // (SHOW_VALUE_K pseudo-shows; it was 5, which let a handful of shown bluffs or value bets
    // swing the read: shown-hand likelihood got worse the more a player was seen).
    const vr0 = clamp(0.9 - 0.08 * (stats.af - 1), 0.55, 0.9);
    const sd = classifyShows(t.shows);
    const V = sd.value + sd.mid / 2, B = sd.bluff + sd.mid / 2;
    const vr = clamp((V + SHOW_VALUE_K * vr0) / (V + B + SHOW_VALUE_K), 0.3, 0.95);
    const Vb = sd.bigValue + sd.bigMid / 2, Bb = sd.bigBluff + sd.bigMid / 2;
    const Vs = V - Vb, Bs = B - Bb;
    stats.valueShare = vr;
    stats.valueShareBig = clamp((Vb + 4 * Math.min(0.95, vr + 0.04)) / (Vb + Bb + 4), 0.3, 0.97);
    stats.valueShareSmall = clamp((Vs + 4 * Math.max(0.3, vr - 0.03)) / (Vs + Bs + 4), 0.3, 0.95);
    stats.shown = { hands: sd.hands, bets: sd.value + sd.mid + sd.bluff, bluffs: sd.bluff };
    stats.raw.bluffShare = V + B ? B / (V + B) : null;
    stats.bluffShare = 1 - vr;

    // Preflop by position group.
    stats.byPos = {};
    for (const g of ['early', 'late', 'blinds']) {
      const v = fam.vpip.rate[g];
      stats.byPos[g] = { vpip: v, pfr: v * fam.pfr.rate[g], hands: fam.vpip.n[g] };
    }

    const n = hands + stats.postflopActions / 2;
    stats.confidence = n < 10 ? 'guess' : n < 40 ? 'low' : n < 120 ? 'medium' : 'solid';

    // Read accuracy: where each shown hand sat in the range we would have put them on.
    // A well-calibrated range has the shown hand in its more likely half about half the
    // time. Hands shown after folding are left out (the line we scored them on never finished).
    const fits = (t.shows || []).filter((x) => x && !x.folded && !(x.actions && Object.values(x.actions).includes('fold')))
      .map((x) => x.fit).filter((f) => f && f.top != null && f.v === FIT_VERSION);
    const hits = fits.filter((f) => f.top < 0.5).length;
    stats.accuracy = fits.length ? {
      n: fits.length, hits,
      // How many times more likely the shown hand was under our range than under a random guess.
      vsGuess: Math.pow(2, fits.reduce((a, f) => a + Math.log2(Math.max(1e-3, f.lr)), 0) / fits.length),
    } : null;
    // Average miss in strength (0 = shown hands sit in the middle of our ranges), shrunk
    // toward zero until there are several showdowns.
    const sqs = fits.filter((f) => f.sq != null);
    stats.strengthBias = clamp(sqs.reduce((a, f) => a + (f.sq - 0.5), 0) / (sqs.length + 4), -0.3, 0.3);
    // Range tilt learned from showdowns, separately for lines where they bet or raised and lines
    // where they only checked and called: maximum a posteriori around the population's tilt, with
    // a stiffer penalty for reading a betting line stronger than the population (shown hands
    // over-sample value: bluffs that win uncontested are never seen).
    const tp = prior.tilt || { agg: 0, pas: 0, k: 6, kUp: 20 };
    // TILT_FIT: the pull toward the population's tilt x scale (ctx.tiltFit from input.tiltFit; the default elsewhere).
    const tks = ctx && ctx.tiltFit != null ? ctx.tiltFit : TILT_FIT.scale;
    const fitTilt = (agg) => {
      const mu = agg ? tp.agg : tp.pas;
      const fl = fits.filter((f) => f.tl && f.tl.length === TILTS.length && !!f.agg === agg);
      if (!fl.length) return mu;
      const sum = TILTS.map((_, i) => fl.reduce((a, f) => a + f.tl[i], 0));
      let best = mu, bestV = -Infinity;
      for (let j = 0; j <= 60; j++) {
        const tau = TILTS[0] + (j / 60) * (TILTS[TILTS.length - 1] - TILTS[0]);
        let i = 0;
        while (i < TILTS.length - 2 && tau > TILTS[i + 1]) i++;
        const w = (tau - TILTS[i]) / (TILTS[i + 1] - TILTS[i]);
        const d = tau - mu;
        const v = sum[i] * (1 - w) + sum[i + 1] * w - (agg && d > 0 ? tp.kUp : tp.k) * tks * d * d;
        if (v > bestV) { bestV = v; best = tau; }
      }
      return Math.round(best * 1000) / 1000;
    };
    // How noisy their lines are (see applyAction): maximum a posteriori on the log-odds scale
    // around the population's level, from each show's likelihood at every NOISES level.
    const nz = prior.noise || { mu: 0.45, k: 3 };
    stats.rangeNoise = nz.mu;
    stats.bigBetMedium = prior.bigBetMedium || null;
    stats.afterCall = prior.afterCall || null;
    stats.commitFold = prior.commitFold || 0;
    const fn = fits.filter((f) => f.nl && f.nl.length === NOISES.length);
    if (fn.length) {
      const sum = NOISES.map((_, i) => fn.reduce((a, f) => a + f.nl[i], 0));
      const L = NOISES.map(logit), l0 = logit(nz.mu);
      let best = nz.mu, bestV = -Infinity;
      for (let j = 0; j <= 50; j++) {
        const x = L[0] + (j / 50) * (L[L.length - 1] - L[0]);
        let i = 0;
        while (i < L.length - 2 && x > L[i + 1]) i++;
        const w = (x - L[i]) / (L[i + 1] - L[i]);
        const v = sum[i] * (1 - w) + sum[i + 1] * w - nz.k * (x - l0) * (x - l0);
        if (v > bestV) { bestV = v; best = sigmoid(x); }
      }
      stats.rangeNoise = Math.round(best * 1000) / 1000;
    }
    // On bets and raises the noise hands are mostly weak or medium ones, so it scales with how
    // often their shown bets were bluffs compared with the guess from their aggression: an honest
    // bettor's bets stay value-heavy, a known bluffer's get wider.
    stats.rangeNoiseAgg = Math.round(clamp(stats.rangeNoise * clamp((1 - vr) / Math.max(0.05, 1 - vr0), 0.25, 2), 0.02, 0.85) * 1000) / 1000;
    stats.tiltAgg = fitTilt(true);
    stats.tiltPas = fitTilt(false);

    // Unblended read, for predicting what they do (predictAction) rather than for deciding.
    const fr = fam.fold.rate;
    stats.read = {
      foldToBet: stats.foldToBet,
      byStreet: { 3: stats.byStreet[3].foldToBet, 4: stats.byStreet[4].foldToBet, 5: stats.byStreet[5].foldToBet },
      foldBySize: Object.assign({}, stats.foldBySize),
      hu: { all: foldHU, 3: fr.flop, 4: fr.turn, 5: fr.river },
      mw: { all: foldMW, 3: fr.flopMW != null ? fr.flopMW : fr.flop, 4: fr.turnMW != null ? fr.turnMW : fr.turn, 5: fr.riverMW != null ? fr.riverMW : fr.river },
      multiway: mwCtx,
    };
    // How they answer a bet on this street depends on whether they already checked on it
    // (ctx.line 'checked' on street ctx.street) or have not acted yet ('unacted'); only that
    // street's rates move.
    stats.line = Object.assign({ checkedFold: 1, checkedRaise: 1, unactedRaise: 1 }, prior.line || {});
    if (ctx && ctx.line && stats.byStreet[ctx.street]) {
      const bs = stats.byStreet[ctx.street];
      const share = bs.raiseFreq / Math.max(0.02, 1 - bs.foldToBet);
      const L = stats.line;
      if (ctx.line === 'checked') bs.foldToBet = oddsScale(bs.foldToBet, L.checkedFold);
      const mul = ctx.line === 'checked' ? L.checkedRaise : ctx.line === 'unacted' ? L.unactedRaise : 1;
      bs.raiseFreq = (1 - bs.foldToBet) * clamp(share * mul, 0.005, 0.9);
    }
    // A player who re-raised preflop this hand (ctx.reraised) folds less after the flop.
    stats.reraisedFold = prior.reraisedFold != null ? prior.reraisedFold : 1;
    if (ctx && ctx.reraised && stats.reraisedFold !== 1) {
      const sc = (f) => oddsScale(f, stats.reraisedFold);
      stats.foldToBet = sc(stats.foldToBet);
      for (const k of [3, 4, 5]) stats.byStreet[k].foldToBet = sc(stats.byStreet[k].foldToBet);
      for (const [key] of SIZE_BUCKETS) stats.foldBySize[key] = sc(stats.foldBySize[key]);
      stats.foldToCbet = sc(stats.foldToCbet);
      stats.foldAfterAgg = sc(stats.foldAfterAgg);
    }

    // Confidence-pinned exploitation (restricted Nash response): trust the read with
    // weight p and fill the rest with balanced play: fold f/(1+f) to a bet of f x pot
    // (minimum defense), and bet value:bluff in the (1+f):f ratio that makes calling break even.
    // p grows from 0.5 with no hands (the home game's average player, a better guess than
    // balanced play) to 0.9 at about 120, scaled by how well the read has predicted this player:
    // where their shown hands sat in the predicted ranges (a calibrated range has about half in
    // its likelier half) and how it did on every action against an average player's read.
    const certainty = 0.4 * fam.fold.certainty + 0.3 * fam.bet.certainty + 0.3 * fam.vpip.certainty;
    stats.certainty = certainty;
    const pd = t.pred && t.pred.n > 0 ? t.pred : null;
    stats.predAccuracy = pd ? { n: pd.n, gain: (pd.pop - pd.read) / pd.n } : null;
    const actTrust = pd ? clamp(1 + (3 * (pd.pop - pd.read)) / (pd.n + 30), 0.75, 1.05) : 1;
    // ctx.hitTrust (input.trustShows false, TRUST_HIT) replaces the player's own showdown hit rate with the table's: on
    // all logs to 24 Nov (993 shows, each from the shows before it) a player's hit rate predicts their next show worse
    // than the table's rate at every shrinkage (-17.5 nats at this +2/+4, -4.4 at +18/+40), players with 30+ shows too.
    const hitF = ctx && ctx.hitTrust != null ? ctx.hitTrust : ((hits + 2) / (fits.length + 4)) / 0.5;
    const trust = clamp(hitF * actTrust, 0.5, 1.1);
    const p = clamp((0.5 + (0.4 * n) / 120) * trust, 0.3, 0.95);
    stats.exploitWeight = p;
    const mix = (read, eq) => p * read + (1 - p) * eq;
    stats.foldToBet = mix(stats.foldToBet, eqFold(0.6));
    for (const k of [3, 4, 5]) stats.byStreet[k].foldToBet = mix(stats.byStreet[k].foldToBet, eqFold(0.6));
    for (const [key] of SIZE_BUCKETS) stats.foldBySize[key] = mix(stats.foldBySize[key], eqFold(stats.sizeAnchor[key]));
    stats.valueShare = mix(stats.valueShare, eqValueShare(0.66));
    stats.valueShareBig = mix(stats.valueShareBig, eqValueShare(1.1));
    stats.valueShareSmall = mix(stats.valueShareSmall, eqValueShare(0.33));
    return stats;
  }

  // For tracker.predictor: [the read's probabilities, an average player's] for a decision.
  // style() and pool() give the current table style and pooled counts; ctx (optional) goes to computeStats (the simulator
  // passes a variant's raiseLink, so each side of an A/B scores its own read).
  // fork(pool): one that goes on from here by itself on another tracker's counts, so what it is asked never shows in this
  // one's scores (extension/ahead.js, which plays a friend's likely actions on a copy of the tracker).
  function makePredictor(style, pool, ctx) {
    const make = (cache, pool) => Object.assign((tally, d) => {
      const s = style ? style() : 'typical', pl = pool ? pool() : null;
      if (!cache || cache.s !== s || cache.n !== (pl && pl.pfFold)) cache = { s, n: pl && pl.pfFold, st: computeStats({}, s, pl, ctx) };
      return [predictAction(computeStats(tally, s, pl, ctx), d), predictAction(cache.st, d)];
    }, { fork: (p) => make(cache, p || pool) });
    return make(null, pool);
  }

  // The read's probability for each thing a player can do at a decision, from their stats.
  // d: { kind: 'pf' | 'vo' | 'open' | 'face', n: street (3, 4, 5), pos, cbet, toBB (vo), frac: bet faced as a
  // fraction of the pot before it, aggLine: they bet or raised earlier this hand }.
  // Used to score reads against what players really did (test/reads-bench.js, tracker.pred).
  function predictAction(stats, d) {
    if (d.kind === 'pf') {
      const g = d.pos && stats.byPos && stats.byPos[d.pos] ? stats.byPos[d.pos] : stats;
      return { fold: 1 - g.vpip, call: g.vpip - g.pfr, raise: g.pfr };
    }
    if (d.kind === 'vo') {
      // First response to an open raise to d.toBB big blinds, as the preflop solver reads it.
      const r = vsOpenRead(stats, d.toBB, d.vsOpenSplit) || { cont: stats.vpip, threeBet: stats.threeBet };
      return { fold: 1 - r.cont, call: r.cont - r.threeBet, raise: r.threeBet };
    }
    const bs = stats.byStreet[d.n] || stats;
    if (d.kind === 'open') {
      const b = d.cbet ? stats.cbet : bs.betFreq;
      return { check: 1 - b, bet: b };
    }
    const rd = stats.read || { foldToBet: stats.foldToBet, byStreet: {}, foldBySize: stats.foldBySize };
    // Heads-up or multiway fold rates as the decision needs (the size corrections stay as read).
    const side = d.mw != null && rd.hu ? (d.mw ? rd.mw : rd.hu) : null;
    const s2 = Object.assign({}, stats, { foldToBet: side ? side.all : rd.foldToBet, foldBySize: rd.foldBySize, foldShift: 0, byStreet: {} });
    if (side) {
      // foldBySize was built around the context's overall rate: move it with the switch.
      const shift = side.all - rd.foldToBet;
      s2.foldBySize = {};
      for (const k of Object.keys(rd.foldBySize)) s2.foldBySize[k] = clamp(rd.foldBySize[k] + shift, 0.01, 0.99);
    }
    for (const k of [3, 4, 5]) s2.byStreet[k] = Object.assign({}, stats.byStreet[k], { foldToBet: side ? side[k] : rd.byStreet[k] != null ? rd.byStreet[k] : stats.byStreet[k].foldToBet });
    let fold = d.frac != null ? foldAtSize(s2, d.frac, d.n) : s2.byStreet[d.n].foldToBet;
    if (d.aggLine && stats.foldAfterAgg != null) fold *= clamp(stats.foldAfterAgg / Math.max(0.05, s2.foldToBet), 0.15, 1);
    if (d.reraised && stats.reraisedFold != null) fold = oddsScale(fold, stats.reraisedFold);
    // d.checked: true when their first action on this street was a check, false when they have
    // not acted on it yet (see stats.line).
    const L = stats.line || {};
    let raiseMul = 1;
    if (d.checked === true) { fold = oddsScale(fold, L.checkedFold || 1); raiseMul = L.checkedRaise || 1; }
    else if (d.checked === false) raiseMul = L.unactedRaise || 1;
    const cont = 1 - fold;
    // Their raise share of continues: raiseFreq is (1 - the street's fold rate) x that share, so
    // divide by the same fold rate (dividing by the multiway one overstated multiway raises by up
    // to a third: 14% predicted on multiway flops, 12% real).
    const ftbN = bs.foldToBet != null ? bs.foldToBet : s2.byStreet[d.n].foldToBet;
    const raiseShare = clamp((bs.raiseFreq / Math.max(0.02, 1 - ftbN)) * raiseMul, 0.005, 0.9);
    return { fold, call: cont * (1 - raiseShare), raise: cont * raiseShare };
  }

  const PLAYER_TYPES = {
    unknown: { label: 'Unknown', tip: 'Not many hands yet, so table defaults fill the gaps.' },
    maniac: { label: 'Maniac', tip: 'Bets and raises with almost anything. Call down lighter, let them bluff into you, and do not bluff them.' },
    station: { label: 'Calling station', tip: 'Calls far too much. Value bet thinner and bigger, and skip the bluffs.' },
    lag: { label: 'Loose-aggressive', tip: 'Plays lots of hands and pushes. Defend wider and re-raise your strong hands for value.' },
    tag: { label: 'Tight-aggressive', tip: 'Solid and selective. Respect big bets on later streets and steal when they check.' },
    nit: { label: 'Nit', tip: 'Plays very few hands. Fold to their heavy aggression and bluff them when they show weakness.' },
    rock: { label: 'Tight-passive', tip: 'Rarely bets without a real hand. When they raise, believe them.' },
    loosePassive: { label: 'Loose-passive', tip: 'Sees lots of flops and calls more than they bet. Bet your good hands; bluff only after they check twice.' },
    regular: { label: 'Average', tip: 'No big leaks showing yet. Play straightforward, solid poker.' },
  };

  function classifyPlayer(stats) {
    let key;
    const ratio = stats.pfr / Math.max(stats.vpip, 0.01);
    if (stats.hands < 8 && stats.postflopActions < 8) key = 'unknown';
    else if (stats.vpip >= 0.45 && (stats.af >= 3 || stats.pfr >= 0.3 || (stats.raw.bluffShare != null && stats.raw.bluffShare >= 0.5))) key = 'maniac';
    else if (stats.vpip >= 0.35 && (ratio < 0.4 || stats.af < 1.2)) key = 'station';
    else if (stats.vpip >= 0.27 && stats.pfr >= 0.19) key = 'lag';
    else if (stats.vpip <= 0.16) key = ratio >= 0.55 ? 'nit' : 'rock';
    else if (stats.vpip <= 0.27 && ratio >= 0.6) key = 'tag';
    else if (ratio < 0.45) key = stats.vpip >= 0.26 ? 'loosePassive' : 'rock';
    else key = 'regular';
    return Object.assign({ key }, PLAYER_TYPES[key]);
  }

  // One line of the extra reads, from observed numbers only.
  function readSummary(stats) {
    const p = (x) => Math.round(x * 100) + '%';
    const r = stats.raw || {}, parts = [];
    const acc = stats.accuracy;
    if (acc) parts.push('range read right ' + acc.hits + ' of ' + acc.n + ' showdowns (' + acc.vsGuess.toFixed(1) + '× better than a guess)');
    const pa = stats.predAccuracy;
    if (pa && pa.n >= 20) parts.push('actions read ' + Math.round(Math.abs(pa.gain) * 100) + '% ' + (pa.gain >= 0 ? 'better' : 'worse') + ' than an average player');
    if (r.threeBet != null) parts.push('3-bet ' + p(r.threeBet));
    if (r.cbet != null) parts.push('c-bet ' + p(r.cbet));
    const fs = r.foldBySize;
    if (fs && (fs.smallN || fs.largeN)) parts.push('folds to small/big bets ' + (fs.smallN ? p(fs.small) : '–') + '/' + (fs.largeN ? p(fs.large) : '–'));
    if (stats.shown && stats.shown.bets) parts.push('bluffed ' + stats.shown.bluffs + ' of ' + stats.shown.bets + ' shown bets');
    if (r.wtsd != null) parts.push('to showdown ' + p(r.wtsd));
    return parts.join(' · ');
  }

  // Score a shown hand against the range the engine would have put that player on.
  // Returns { top, lr, sq, tl, nl, agg, v }: top = share of the range's weight on hands it rated
  // more likely than the real one (0 = our top guess), lr = the real hand's weight / the range's
  // average, sq = where the hand sat by strength inside the range. tl and nl are the shown hand's
  // log-likelihood with the range tilted by each TILTS step and with each NOISES level, so
  // computeStats can learn this player's tilt and noise from their showdowns.
  const FIT_VERSION = 2;
  const NOISES = [0.1, 0.25, 0.4, 0.55, 0.7, 0.85];
  // ctx (optional) goes to computeStats: { tiltFit } sets the tilt fit's scale for the tilted range W (top, lr, sq).
  function scoreShow(show, tally, tableStyle, pool, ctx) {
    const hole = show.cards.map(parseCard), board = show.board.map(parseCard);
    if (hole.length !== 2 || hole.some((x) => x < 0) || board.some((x) => x < 0) || board.length < 3) return null;
    if (foldedShow(show)) return null;
    const stats = computeStats(tally, tableStyle, pool, ctx);
    const strengths = { 0: boardStrength([]) };
    for (const n of [3, 4, 5]) if (board.length >= n) strengths[n] = boardStrength(board.slice(0, n));
    const args = [show.actions || {}, strengths, board, show.sizes, show.pfAggressor, show.position];
    const W0 = buildRange(stats, ...args, true);
    const W = buildRange(stats, ...args);
    const k = COMBO_INDEX[hole[0] * 52 + hole[1]];
    // Where the real hand ranked by strength (on the final board) inside our range.
    const sq = rangeQuantiles(W, strengths[board.length].hs)[k];
    const lastN = [5, 4, 3].find((n) => strengths[n] && (show.actions || {})[STREET_KEYS[n]]) || board.length;
    const qT = rangeQuantiles(W0, strengths[lastN].ehs);
    const ll = (w) => {
      let tot = 0, n = 0;
      for (let j = 0; j < NUM_COMBOS; j++) if (w(j) > 0) { tot += w(j); n++; }
      return n && tot > 0 ? Math.round(Math.log(Math.max(1e-4, (w(k) * n) / tot)) * 1000) / 1000 : 0;
    };
    const tl = TILTS.map((tau) => ll((j) => (W0[j] > 0 ? W0[j] * Math.exp(8 * tau * (qT[j] - 0.5)) : 0)));
    const nl = NOISES.map((eps) => {
      const Wn = buildRange(Object.assign({}, stats, { rangeNoise: eps }), ...args, true);
      return ll((j) => Wn[j]);
    });
    // RAISE_MIX: the shown hand's log-likelihood at each mix share, for a raise or a first re-raise the mix applies to
    // (raiseMixOwn learns the player's own shares from them).
    let ml = null;
    const pre0 = (show.actions || {}).pre;
    if (pre0 === 'raise' || pre0 === '3bet') {
      const rm0 = stats.raiseMix || RAISE_MIX;
      const probe = Object.assign({}, stats, { raiseMix: Object.assign({}, rm0, { m: 0.5, rr: 0.5 }) });
      const pre = show.position && stats.byPos && stats.byPos[show.position] ? Object.assign({}, stats, stats.byPos[show.position]) : stats;
      const allin = reraiseShove(pre0, show.sizes, stats.shoveRange || SHOVE_RANGE);
      if (raiseMixOf(pre0, show.sizes, probe.raiseMix, allin) > 0 && pre.vpip > 0) {
        ml = RAISE_MIXES.map((x) => {
          const Wm = buildRange(Object.assign({}, stats, { raiseMix: Object.assign({}, rm0, { m: x, rr: x }) }), ...args, true);
          return ll((j) => Wm[j]);
        });
      }
    }
    const agg = ['flop', 'turn', 'river'].some((nm) => { const a = STREET_ACTION_MAP[(show.actions || {})[nm]]; return a === 'bet' || a === 'raise'; });
    let total = 0, above = 0, same = 0, live = 0;
    for (let j = 0; j < NUM_COMBOS; j++) {
      if (!(W[j] >= 0) || board.includes(COMBO_HI[j]) || board.includes(COMBO_LO[j])) continue;
      live++;
      total += W[j];
      if (W[j] > W[k] + 1e-12) above += W[j];
      else if (Math.abs(W[j] - W[k]) <= 1e-12) same += W[j];
    }
    if (!(total > 0)) return null;
    return {
      top: Math.round(((above + same / 2) / total) * 1000) / 1000,
      lr: Math.round((W[k] / (total / live)) * 100) / 100,
      sq: Math.round(sq * 1000) / 1000,
      tl, nl, agg, v: FIT_VERSION, ...(ml ? { ml } : {}),
    };
  }

  // Percentile of each valid combo's score among all valid combos (ties share the middle).
  // Scores are below 2^24, so a 3-pass radix sort orders them (much faster than sorting floats).
  const RX_A = new Int32Array(NUM_COMBOS), RX_B = new Int32Array(NUM_COMBOS), RX_CNT = new Int32Array(256);
  function percentiles(scores, valid, count, out) {
    let src = RX_A, dst = RX_B;
    for (let i = 0; i < count; i++) src[i] = valid[i];
    for (let shift = 0; shift < 24; shift += 8) {
      RX_CNT.fill(0);
      for (let i = 0; i < count; i++) RX_CNT[(scores[src[i]] >> shift) & 255]++;
      let sum = 0;
      for (let b = 0; b < 256; b++) { const c = RX_CNT[b]; RX_CNT[b] = sum; sum += c; }
      for (let i = 0; i < count; i++) { const k = src[i]; dst[RX_CNT[(scores[k] >> shift) & 255]++] = k; }
      const t = src; src = dst; dst = t;
    }
    let i = 0;
    const denom = Math.max(1, count - 1);
    while (i < count) {
      const s = scores[src[i]];
      let j = i;
      while (j < count && scores[src[j]] === s) j++;
      const p = (i + (j - i - 1) / 2) / denom;
      for (let x = i; x < j; x++) out[src[x]] = p;
      i = j;
    }
  }

  // On a river board that is a straight or better by itself, the hands that only play the board
  // (they tie it) get flag 1. Those hands do not fold to a bet: calling wins back their share
  // of the pot, and a bluff into them can only lose. null when the board is weaker or no hand ties.
  function boardPlayers(board) {
    if (board.length !== 5) return null;
    const b = new Int32Array(7);
    for (let i = 0; i < 5; i++) b[i] = board[i];
    const own = evaluate(b, 5);
    if ((own >> 20) < 4) return null;
    const onBoard = new Uint8Array(52);
    for (const c of board) onBoard[c] = 1;
    const out = new Uint8Array(NUM_COMBOS);
    let any = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      const x = COMBO_HI[k], y = COMBO_LO[k];
      if (onBoard[x] || onBoard[y]) continue;
      b[5] = x; b[6] = y;
      if (evaluate(b, 7) === own) { out[k] = 1; any++; }
    }
    return any ? out : null;
  }

  function boardStrength(board) {
    const n = board.length;
    const hs = new Float64Array(NUM_COMBOS).fill(-1);
    const pot = new Float64Array(NUM_COMBOS);
    const ehs = new Float64Array(NUM_COMBOS).fill(-1);

    if (n === 0) {
      for (let k = 0; k < NUM_COMBOS; k++) { hs[k] = ehs[k] = COMBO_PREFLOP_STRENGTH[k]; }
      return { hs, pot, ehs, street: 0 };
    }

    const dead = new Uint8Array(52);
    board.forEach((c) => { dead[c] = 1; });
    const buf = new Int32Array(8);
    for (let i = 0; i < n; i++) buf[i] = board[i];

    const scores = new Int32Array(NUM_COMBOS);
    const valid = new Int16Array(NUM_COMBOS);
    let count = 0;
    setBoard(buf, n);
    for (let k = 0; k < NUM_COMBOS; k++) {
      const a = COMBO_HI[k], b = COMBO_LO[k];
      if (dead[a] || dead[b]) continue;
      scores[k] = scoreHole(a, b);
      valid[count++] = k;
    }
    percentiles(scores, valid, count, hs);

    if (n < 5) {
      const potSum = new Float64Array(NUM_COMBOS);
      const potCnt = new Uint8Array(NUM_COMBOS);
      const hs2 = new Float64Array(NUM_COMBOS);
      const valid2 = new Int16Array(NUM_COMBOS);
      buf[n] = 0;
      for (let x = 0; x < 52; x++) {
        if (dead[x]) continue;
        buf[n] = x;
        setBoard(buf, n + 1);
        let c2 = 0;
        for (let i = 0; i < count; i++) {
          const k = valid[i];
          const a = COMBO_HI[k], b = COMBO_LO[k];
          if (a === x || b === x) continue;
          scores[k] = scoreHole(a, b);
          valid2[c2++] = k;
        }
        percentiles(scores, valid2, c2, hs2);
        for (let i = 0; i < c2; i++) {
          const k = valid2[i];
          const d = hs2[k] - hs[k];
          if (d > 0) potSum[k] += d;
          potCnt[k]++;
        }
      }
      const scale = n === 3 ? 1.6 : 1;
      for (let i = 0; i < count; i++) {
        const k = valid[i];
        pot[k] = potCnt[k] ? (potSum[k] / potCnt[k]) * scale : 0;
      }
    }
    for (let i = 0; i < count; i++) {
      const k = valid[i];
      ehs[k] = Math.min(1, hs[k] + pot[k]);
    }
    return { hs, pot, ehs, street: n };
  }

  function expandClassWeights(cw) {
    const w = new Float64Array(NUM_COMBOS);
    for (let k = 0; k < NUM_COMBOS; k++) w[k] = cw[COMBO_CLASS[k]];
    return w;
  }

  const WAR_MIX = 2.2;
  // Two class-weight ranges mixed as hand distributions: `ow` gets the share m of the mass (RAISE_MIX).
  function mixClassWeights(cw, ow, m) {
    let a = 0, b = 0;
    for (let i = 0; i < 169; i++) { a += CLASS_COMBO_COUNT[i] * cw[i]; b += CLASS_COMBO_COUNT[i] * ow[i]; }
    if (!(a > 0) || !(b > 0) || !(m > 0)) return;
    const k = (m * a) / ((1 - m) * b);
    let mx = 0;
    for (let i = 0; i < 169; i++) { cw[i] += k * ow[i]; if (cw[i] > mx) mx = cw[i]; }
    if (mx > 1) for (let i = 0; i < 169; i++) cw[i] /= mx;
  }
  function preflopRange(stats, action, sizePre, bigWidth, shoveWidth, deep, mix) {
    const cw = new Float64Array(169);
    let raiseWidth = 1; // re-raising range width, for the floor below
    if (action === 'raise') {
      // A huge raise that keeps chips behind (BIG_RAISE_RANGE): the top `bigWidth` of hands at most.
      cw.set(topClassWeights(bigWidth != null ? Math.min(stats.pfr, bigWidth) : stats.pfr));
      // RAISE_MIX: the share `mix` of their raises comes from everything they play.
      if (mix > 0 && bigWidth == null) mixClassWeights(cw, topClassWeights(Math.max(stats.vpip, stats.pfr)), mix);
    } else if (action === '3bet' || action === '4bet' || action === '5bet') {
      // Each further re-raise keeps the share of the previous raising range that re-raises again
      // (`fourBet`). A min-reraise (raising by no more than the raise before, `sizePre` <= 1.25)
      // narrows half as much, once: these friends click min-raise back and forth with K4s and Q9o.
      let w = clamp(stats.threeBet != null ? stats.threeBet : stats.pfr * 0.4, 0.025, 0.25);
      // `fourBet` (share of raises that re-raise again when re-raised) comes from computeStats; 0.45 until then.
      const fb = stats.fourBet != null ? stats.fourBet : 0.45;
      const cheap = sizePre != null && sizePre <= 1.25;
      if (action === '4bet' || (action === '5bet' && cheap)) w = Math.max(0.02, w * (cheap ? Math.sqrt(fb) : fb));
      else if (action === '5bet') w = Math.max(0.015, w * fb * fb);
      cw.set(topClassWeights(w));
      raiseWidth = w;
      // RAISE_MIX: the share `mix` of their first re-raises comes from everything they play.
      if (mix > 0 && action === '3bet') mixClassWeights(cw, topClassWeights(Math.max(stats.vpip, w)), mix);
      // Raise wars (4-bets and 5-bets) mix premiums with ordinary hands: of 9 hands shown from
      // them in the logs, 4 were AA-JJ and 5 were K4s, Q9o, KTo, QJo and A8o, nearly all from the
      // players who raise a lot of what they play. So the narrow range gets up to the same mass
      // again spread over the hands they play, scaled by how aggressive their preflop play is
      // (PFR / VPIP): a passive player's raise war is mostly premiums.
      if (action === '4bet' || action === '5bet') {
        const v = Math.max(0.05, stats.vpip), ord = topClassWeights(v);
        const mix = clamp(WAR_MIX * stats.pfr / v, 0.1, 1);
        for (let i = 0; i < 169; i++) cw[i] = Math.min(1, cw[i] + mix * (w / v) * ord[i]);
      }
      // All-in re-raises (SHOVE_RANGE): the narrow range plus everything in the shove width.
      if (shoveWidth != null && shoveWidth > w) {
        const wide = topClassWeights(shoveWidth);
        for (let i = 0; i < 169; i++) cw[i] = Math.max(cw[i], wide[i]);
        raiseWidth = shoveWidth;
      }
      // Deep all-in re-raises (DEEP_SHOVE): blended by deep.g (1 by depth; by trust the depth ramp) toward the part of the
      // range inside the top deep.width of hands. deep.t (deepShoveShare at this depth, or the player's trust, deepShoveTrust)
      // is the chance that this shove is that tight kind: the range is the mix of the two reads as hand distributions (each
      // normalized), so 0.35 gives the tight read 35% of the range's mass, not 35% of its weights.
      if (deep && deep.g > 0) {
        const cap = topClassWeights(deep.width), t = deep.t != null ? clamp(deep.t, 0, 1) : 1;
        const rwT = (1 - deep.g) * raiseWidth + deep.g * Math.min(raiseWidth, deep.width);
        if (t >= 1) {
          for (let i = 0; i < 169; i++) cw[i] = (1 - deep.g) * cw[i] + deep.g * Math.min(cw[i], cap[i]);
          raiseWidth = rwT;
        } else if (t > 0) {
          const tw = new Float64Array(169);
          let mW = 0, mT = 0;
          for (let i = 0; i < 169; i++) {
            tw[i] = (1 - deep.g) * cw[i] + deep.g * Math.min(cw[i], cap[i]);
            mW += CLASS_COMBO_COUNT[i] * cw[i]; mT += CLASS_COMBO_COUNT[i] * tw[i];
          }
          const k = mT > 0 ? t * mW / mT : 0;
          let mx = 0;
          for (let i = 0; i < 169; i++) { cw[i] = (1 - t) * cw[i] + k * tw[i]; if (cw[i] > mx) mx = cw[i]; }
          if (mx > 1) for (let i = 0; i < 169; i++) cw[i] /= mx;
          raiseWidth = (1 - t) * raiseWidth + t * rwT;
        }
      }
    } else if (action === 'call') {
      // stats.callWide (CALL_WIDTH, buildRange): the width for what this call was, in place of VPIP.
      const v = topClassWeights(stats.callWide != null ? stats.callWide : stats.vpip), p = topClassWeights(stats.pfr);
      const trap = 0.15 + 0.35 * (1 - stats.pfr / Math.max(stats.vpip, 0.01));
      for (let i = 0; i < 169; i++) cw[i] = Math.max(0, v[i] - p[i] * (1 - trap));
    } else if (action === 'check') {
      const p = topClassWeights(stats.pfr);
      for (let i = 0; i < 169; i++) cw[i] = 1 - 0.85 * p[i];
    } else {
      cw.fill(1);
    }
    // Nobody's range is airtight: keep a little weight on every hand they could have played.
    // For narrow re-raising ranges the floor shrinks with the range, or junk would be a third
    // of a top-1.5% 5-bet range (KQs was told to shove into a 5-bet and a 6-bet).
    const floor = action === 'call' ? 0.02 : /raise|bet/.test(action) ? Math.min(0.008, 0.06 * raiseWidth) : 0;
    if (floor) for (let i = 0; i < 169; i++) cw[i] = Math.max(cw[i], floor);
    return expandClassWeights(cw);
  }

  // `list` (at most NUM_COMBOS entries) sorted by score[list[j]] ascending, ties kept in list
  // order: what list.sort((a, b) => score[a] - score[b]) gives (a stable sort), as an LSD radix
  // sort on the doubles' bits (8 byte passes, skipping bytes that are the same everywhere).
  // -0 counts as +0; a NaN score (no consistent order) falls back to the comparator sort.
  const SV_F = new Float64Array(1), SV_U = new Uint32Array(SV_F.buffer);
  const SV_HI = new Uint32Array(NUM_COMBOS), SV_LO = new Uint32Array(NUM_COMBOS), SV_CNT = new Int32Array(256);
  const SV_A = new Int32Array(NUM_COMBOS), SV_B = new Int32Array(NUM_COMBOS);
  function sortByValue(list, score) {
    const n = list.length;
    for (let j = 0; j < n; j++) {
      const x = score[list[j]];
      if (x !== x) return Int32Array.from(list.slice().sort((a, b) => score[a] - score[b]));
      SV_F[0] = x + 0;
      let lo = SV_U[0], hi = SV_U[1];
      if (hi & 0x80000000) { hi = ~hi; lo = ~lo; } else hi ^= 0x80000000;
      SV_HI[j] = hi; SV_LO[j] = lo; SV_A[j] = j;
    }
    let src = SV_A, dst = SV_B;
    for (let pass = 0; pass < 8; pass++) {
      const words = pass < 4 ? SV_LO : SV_HI, shift = (pass & 3) * 8;
      SV_CNT.fill(0);
      for (let j = 0; j < n; j++) SV_CNT[(words[src[j]] >>> shift) & 255]++;
      if (n && SV_CNT[(words[src[0]] >>> shift) & 255] === n) continue;
      let sum = 0;
      for (let b = 0; b < 256; b++) { const c = SV_CNT[b]; SV_CNT[b] = sum; sum += c; }
      for (let j = 0; j < n; j++) { const e = src[j]; dst[SV_CNT[(words[e] >>> shift) & 255]++] = e; }
      const t = src; src = dst; dst = t;
    }
    const out = new Int32Array(n);
    for (let j = 0; j < n; j++) out[j] = list[src[j]];
    return out;
  }
  function rangeQuantiles(W, score) {
    const q = new Float64Array(NUM_COMBOS);
    let idx = [];
    let total = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (W[k] > 0) { idx.push(k); total += W[k]; }
    }
    if (!total) return q;
    idx = sortByValue(idx, score);
    let cum = 0, i = 0;
    while (i < idx.length) {
      let j = i, gw = 0;
      const s = score[idx[i]];
      while (j < idx.length && score[idx[j]] === s) { gw += W[idx[j]]; j++; }
      const qv = (cum + gw / 2) / total;
      for (let x = i; x < j; x++) q[idx[x]] = qv;
      cum += gw;
      i = j;
    }
    return q;
  }

  // Hero's showdown share against a range W on the river: the weight of the hands hero beats plus half the ties, over
  // the weight of the hands that share no card with hero or the board (hs: strengths[5].hs, higher is stronger).
  function rangeShare(heroCombo, W, board, hs) {
    const used = new Uint8Array(52);
    for (const c of board) used[c] = 1;
    used[COMBO_HI[heroCombo]] = 1; used[COMBO_LO[heroCombo]] = 1;
    const me = hs[heroCombo];
    let tot = 0, got = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      const w = W[k];
      if (!(w > 0) || used[COMBO_HI[k]] || used[COMBO_LO[k]]) continue;
      tot += w;
      if (hs[k] < me) got += w; else if (hs[k] === me) got += w / 2;
    }
    return tot > 0 ? got / tot : 0.5;
  }

  function sigmoid(x) {
    return 1 / (1 + Math.exp(-x));
  }

  // Scales the odds of a probability: p / (1 - p) times m.
  function oddsScale(p, m) {
    const q = clamp(p, 1e-4, 1 - 1e-4);
    return (q * m) / (q * m + 1 - q);
  }

  function logit(p) {
    return Math.log(p / (1 - p));
  }

  function clamp(x, lo, hi) {
    return Math.max(lo, Math.min(hi, x));
  }

  // Share of a player's bets that are for value. `size` (fraction of pot) picks the
  // big-bet or small-bet estimate when we know how much they bet.
  function valueShare(stats, size) {
    if (stats.valueShare == null) return clamp(0.9 - 0.08 * (stats.af - 1), 0.55, 0.9);
    if (size == null || !(size > 0)) return stats.valueShare;
    return size >= BIG_BET ? stats.valueShareBig : stats.valueShareSmall;
  }

  // Street-specific view of a player's stats.
  // Stats for the field as one opponent (multiway solvers): it folds only if all of them fold,
  // and bets or raises if any of them does. The rest follows `base` (the aggressor or the
  // stickiest caller).
  // `foldList`: the reads that answer a bet before anyone has called it. The field folds only if
  // each player folds while nobody before them has stayed, and players facing a bet with no caller
  // yet fold about as often as heads-up (logs, bets of 25-110% pot into 2+ friends: the first to
  // answer folds 47%, the last 52% when the rest folded but 69% when someone stayed, and two
  // players both fold 21%, where the multiway rates multiplied gave about 38%).
  function fieldStats(list, base, foldList) {
    // Folds use foldList (heads-up reads); betting and raising keep the multiway ones.
    const folds = foldList || list;
    const prod = (f, xs = list) => xs.reduce((a, x) => a * clamp(f(x), 0, 1), 1);
    const st = Object.assign({}, base, { foldShift: 0, fieldOf: folds });
    st.foldToBet = prod((x) => x.foldToBet, folds);
    st.foldAfterAgg = prod((x) => (x.foldAfterAgg != null ? x.foldAfterAgg : x.foldToBet), folds);
    st.betFreq = 1 - prod((x) => 1 - x.betFreq);
    st.raiseFreq = 1 - prod((x) => 1 - x.raiseFreq);
    st.byStreet = {};
    for (const n of [3, 4, 5]) {
      const ss = list.map((x) => streetStats(x, n)), sf = folds.map((x) => streetStats(x, n));
      st.byStreet[n] = Object.assign({}, (base.byStreet && base.byStreet[n]) || {}, {
        foldToBet: sf.reduce((a, x) => a * clamp(x.foldToBet, 0, 1), 1),
        betFreq: 1 - ss.reduce((a, x) => a * (1 - clamp(x.betFreq, 0, 1)), 1),
        raiseFreq: 1 - ss.reduce((a, x) => a * (1 - clamp(x.raiseFreq, 0, 1)), 1),
      });
    }
    return st;
  }

  function streetStats(stats, n) {
    const b = stats.byStreet && stats.byStreet[n];
    return b ? Object.assign({}, stats, b) : stats;
  }
  // streetStats(stats, n)[key] without building the merged object (it copies every field of the
  // read, and the fold curves below ask for one field many times per decision).
  const ownEnum = (o, key) => Object.prototype.propertyIsEnumerable.call(o, key);
  function streetField(stats, n, key) {
    const b = stats.byStreet && stats.byStreet[n];
    if (!b) return stats[key];
    if (ownEnum(b, key)) return b[key];
    return ownEnum(stats, key) ? stats[key] : undefined;
  }

  // Fold probability against a bet of `f` x pot on street `n`: the size model for that
  // street, corrected by how they actually reacted to small, medium and large bets.
  function foldAtSize(stats, f, n) {
    // The field (several players as one): it folds only if every one of them folds.
    if (stats.fieldOf) return clamp(stats.fieldOf.reduce((a, x) => a * foldAtSize(Object.assign({}, x, { foldShift: 0 }), f, n), 1), 0.01, 0.98);
    let p = foldAtSizeRead(stats, f, n);
    // Hero's multiway bets of about half the pot or more, first answers (stats.betOdds, MW_BET_FOLD; this street only).
    const bo = stats.betOdds;
    // MW_BET_SLOPE (bo.shift: the log-odds per ln(min(f, cap) / from)), else MW_BET_FOLD's ramped odds.
    // MW_BET_SLOPE.chip (bo.chip, bo.potBB): the shift only for bets big in chips (mwChipRamp of the bet in big blinds).
    if (bo && n === bo.street && f > bo.from) p = bo.shift != null
      ? clamp(oddsScale(p, Math.exp(bo.shift * mwChipRamp(bo.chip, f * bo.potBB) * Math.log(Math.min(f, bo.cap) / bo.from))), 0.02, 0.98)
      : clamp(oddsScale(p, Math.pow(bo.odds, clamp((f - bo.from) / (bo.to - bo.from), 0, 1))), 0.02, 0.98);
    // Part of their stack already in the pot (stats.commitOdds, set per decision in createAnalysis): they fold less.
    if (stats.commitOdds != null && stats.commitOdds !== 1) p = clamp(oddsScale(p, stats.commitOdds), 0.02, 0.98);
    // Tada mode T2 (stats.ansOdds, set per decision in createAnalysis): his answer before acting, this street only.
    const ao = stats.ansOdds;
    if (ao && n === ao.street && ao.odds !== 1) p = clamp(oddsScale(p, ao.odds), 0.02, 0.98);
    // Hero's hand against the read (stats.eqFoldOdds, EQ_FOLD, set per decision in createAnalysis): they fold more the
    // better hero's hand is against their range.
    return stats.eqFoldOdds != null && stats.eqFoldOdds !== 1 ? clamp(oddsScale(p, stats.eqFoldOdds), 0.02, 0.98) : p;
  }
  function foldAtSizeRead(stats, f, n) {
    const ftb = streetField(stats, n, 'foldToBet');
    // Past about pot size, folds grow much more slowly than the curve says: home-game
    // players call overbets more than the pot-odds math suggests.
    const top = SIZE_BUCKETS[SIZE_BUCKETS.length - 1][1];
    const base = f <= top ? modelFold(ftb, f) : modelFold(ftb, top) + 0.3 * (modelFold(ftb, f) - modelFold(ftb, top));
    if (!stats.foldBySize) return base;
    const at = stats.sizeAnchor || {};
    const corr = SIZE_BUCKETS.map(([k, c]) => { const f = at[k] != null ? at[k] : c; return [f, stats.foldBySize[k] - modelFold(stats.foldToBet, f)]; });
    let d;
    if (f <= corr[0][0]) d = corr[0][1];
    else if (f >= corr[corr.length - 1][0]) d = corr[corr.length - 1][1];
    else {
      let i = 0;
      while (f > corr[i + 1][0]) i++;
      const w = (f - corr[i][0]) / (corr[i + 1][0] - corr[i][0]);
      d = corr[i][1] * (1 - w) + corr[i + 1][1] * w;
    }
    return clamp(base + d + (stats.foldShift || 0), 0.02, 0.98);
  }

  function aggressionProbs(W, st, freq, vr) {
    const qv = rangeQuantiles(W, st.ehs);
    const valueFrac = freq * vr;
    const bluffFrac = freq * (1 - vr);
    const bluffScore = new Float64Array(NUM_COMBOS);
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (W[k] > 0) {
        const notValue = qv[k] < 1 - valueFrac;
        bluffScore[k] = notValue ? st.pot[k] + 0.3 * Math.pow(1 - st.hs[k], 2) : -1;
      }
    }
    const Wb = new Float64Array(NUM_COMBOS);
    for (let k = 0; k < NUM_COMBOS; k++) if (bluffScore[k] >= 0) Wb[k] = W[k];
    const qb = rangeQuantiles(Wb, bluffScore);
    const bluffCut = 1 - bluffFrac / Math.max(1e-6, 1 - valueFrac);
    const P = new Float64Array(NUM_COMBOS);
    const bluff = new Float64Array(NUM_COMBOS);
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (!(W[k] > 0)) continue;
      const pv = sigmoid((qv[k] - (1 - valueFrac)) / 0.035);
      const pb = Wb[k] > 0 ? sigmoid((qb[k] - bluffCut) / 0.06) : 0;
      bluff[k] = (1 - pv) * pb;
      P[k] = pv + bluff[k];
    }
    P.bluff = bluff;
    return P;
  }

  // Who had the initiative (input.initiative, off): a player's bet rate on a street depends on who bet the street before
  // (for the flop: who raised preflop), which the read's one rate per street pools. Odds multipliers on the street's bet
  // rate by the player's role when they first acted on it: 'aggr' (they made the last bet or raise of the street before),
  // 'lead' (someone else did and had not acted yet on this street: a bet is a lead into them), 'stab' (that player checked
  // first), 'none' (nobody bet the street before, or that player folded). The flop's 'aggr' is the c-bet, which has its
  // own read. Fitted on every opponent's first action on a street with nobody's bet yet (all logs to 5 Nov, 2,549 spots,
  // reads from earlier hands only, links as on the panel), against the read's bet rate: turn after betting the flop the
  // friends bet 60% where the read said 37% (n 154, odds x2.8), into the flop's bettor 13% vs 27% (n 187, x0.38); river
  // 67% vs 53% (n 142, x1.9) and 24% vs 43% (n 113, x0.40); each half of the hands alone gives the same direction everywhere (turn aggr x3.6 /
  // x2.0, lead x0.49 / x0.30, river aggr x1.6 / x2.3, lead x0.45 / x0.35). Check-or-bet log-loss on the second half with
  // the first half's fit 0.549 -> 0.536, the other way round 0.572 -> 0.561. The ranges use it for bets and checks
  // (applyAction's betFreq); a bet after calling the street before takes these odds instead of afterCall's.
  const INITIATIVE = {
    3: { aggr: 1, lead: 0.66, stab: 1.2, none: 1.13 },
    4: { aggr: 2.8, lead: 0.38, stab: 0.88, none: 0.86 },
    5: { aggr: 1.9, lead: 0.4, stab: 0.52, none: 1.22 },
  };
  const AFTER_CALL_PLAN = { 4: { lead: 0.47 }, 5: { lead: 0.35 } };
  const AGGR_ACT = /^(bet|raise|\dbet)$/;
  // Hero's multiway bets after the flop (v1.8.28, off since v1.8.42: input.mwBetFold true turns it on, a number sets the odds): the
  // first players to answer (heads-up reads, before anyone has stayed) fold more than read to bets of about half the
  // pot or more. Every hero bet into 2+ friends in the
  // logs to 5 Nov, re-solved at the live budget with reads from earlier hands (113 bets, 251 answers): at 40%+ of the
  // pot the first answers folded 70% where the solver's heads-up reads said 52% (n 99; flop 64% vs 50%, turn 80% vs 52%,
  // river 75% vs 60%; two opponents 67% vs 53%, three 75% vs 52%), fold odds x2.2 +- 0.5; under 40% on target (43% vs
  // 42%, n 136); after someone stayed 50% vs 62% (n 16). Friends' answers to each other's multiway bets of that size are
  // on target against the multiway read (64% vs 64%, n 323), hero's are not (73% vs 63%, n 67). Ramped in from 30% to
  // 45% of the pot; it applies to the current street's answers only (Monte Carlo, the multiway turn and river solvers).
  // Per player since v1.8.29 (mwBetOdds): x2 is the table's number, each player's own first answers to hero's multiway
  // bets (tally.mwFolds) move it, a log-odds offset with a normal prior of sd `tau` (0: the table's x2 for everyone).
  // Split by player (all logs to 5 Nov, 99 first answers at 40%+): 17 of 21 friends folded more than read (81 of the
  // answers), and with Mark and mew left out it is the same (69% vs 52%); a per-player multiplier fits no better than the
  // shared one beyond chance (each friend has 1-12 answers). Out of sample (each answer from the player's earlier ones):
  // shared x2 -115.00 nats, tau 0.5 -114.80, tau 1 -115.22, tau 1.5 -116.76 (184 answers at 30%+). `max`: newest answers used.
  // `fitOdds`: the same table offset measured on predictAction (the tracker's predictor, which each player's answers are
  // scored against here): its heads-up fold at the logged answers is 0.485 at 40%+ against 0.710 done, and one ramped
  // multiplier for everyone fits x2.82 (134 answers at 30%+, log-odds 1.04 +- 0.28). The Monte Carlo's continue rates
  // were x2 off, so a player's offset u is measured from 2.8 and applied to 2: odds = 2 x exp(u).
  const MW_BET_FOLD = { odds: 2.0, fitOdds: 2.8, from: 0.3, to: 0.45, tau: 0.5, max: 40 };
  // A player's own odds for MW_BET_FOLD: the read's heads-up fold at each of their stored answers (predictAction, as
  // the first answers use it), times the ramped multiplier exp(log(cfg.fitOdds) + u); u maximizes their answers'
  // likelihood plus the normal prior (Newton steps), and the result is cfg.odds x exp(u). Returns { odds, n, u }.
  function mwBetOdds(stats, cfg, list) {
    const b0 = Math.log(cfg.fitOdds || cfg.odds);
    if (!(cfg.tau > 0) || !Array.isArray(list) || !list.length) return { odds: cfg.odds, n: 0 };
    const base = Object.assign({}, stats, { betOdds: null, commitOdds: null, eqFoldOdds: null, ansOdds: null, foldShift: 0 });
    const obs = [];
    for (const a of list.slice(-(cfg.max || 40))) {
      if (!a || !(a.f > cfg.from) || !(a.n >= 3 && a.n <= 5)) continue;
      const r = clamp((a.f - cfg.from) / (cfg.to - cfg.from), 0, 1);
      const pa = predictAction(base, { kind: 'face', n: a.n, frac: a.f, mw: false, checked: a.ck ? true : false, aggLine: !!a.ag, reraised: !!a.rr });
      const p = clamp(pa.fold / Math.max(1e-9, pa.fold + pa.call + pa.raise), 0.02, 0.98);
      obs.push({ l: Math.log(p / (1 - p)), r, y: a.y ? 1 : 0 });
    }
    if (!obs.length) return { odds: cfg.odds, n: 0 };
    const prec = 1 / (cfg.tau * cfg.tau);
    let u = 0;
    for (let it = 0; it < 8; it++) {
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = 1 / (1 + Math.exp(-(o.l + o.r * (b0 + u)))); g += o.r * (o.y - q); h -= o.r * o.r * q * (1 - q); }
      u = clamp(u - g / h, -2, 2);
    }
    return { odds: cfg.odds * Math.exp(u), n: obs.length, u };
  }
  // Hero's big multiway bets by size and table (MW_BET_SLOPE, v1.8.52; input.mwBetSlope: false is the v1.8.51 rule, an
  // object replaces fields; on, MW_BET_FOLD above is not used). The first players to answer hero's bet into 2+ opponents
  // (heads-up reads, before anyone stays) fold with log-odds + (slope + slope3 if 3+ opponents) x ln(min(f, cap) / from)
  // for a bet of f x the pot above `from`, on the current street. All 265 of hero's bets into 2+ friends with nothing to
  // call in the logs (31 Oct - 2 Dec), re-solved on main from frozen captures (400 first answers): under 40% of the pot
  // the read is on target (answers 0.35 read, 0.34 done, n 224; everyone folded 0.087 of 161 bets, read 0.108), and the
  // gap grows with the size: two opponents at 0.9-1.2 pot 0.55 read / 0.63 done (32), 1.2+ 0.58 / 0.66 (29); three or
  // more at 0.6+ 0.59 / 0.90 (30; everyone folded 9 of 11 such bets, read 0.18). MW_BET_FOLD's flat x2 from 45% read
  // medium bets into two players too high: 6-11 Nov, 18 bets of 40-75% pot folded 3 times, read 5.8 with it, 2.8 off,
  // 3.1 with this, which is why it went off in v1.8.42. Fitted on all first answers with prior sd 0.4 on each slope (0.35
  // / 0.61), about the 10-answer pull toward the read that the simulator's habit bots get (cutFirstK, fit-v14.js
  // --first-k). With prior sd 1 the 3+ term is 1.24 (sd 3: 1.64): against bots fitted that way it read hero's
  // pot-and-a-half bets into three players everyone-folded 0.64 where they folded 0.50, and made three times as many of
  // them, nearly all air. Scored in order (fitted on the days before each day, 17 days, 226 bets), everyone-folds over
  // main: sd 0.4 +5.6 nats, sd 1 +7.7, MW_BET_FOLD per player +1.7; at 40%+ of the pot by period (sd 1), everyone folded
  // / read here / main: to 5 Nov 0.47 / 0.39 / 0.28 (34), 6-11 Nov 0.21 / 0.25 / 0.19 (28), 21 Nov - 2 Dec 0.38 / 0.38 /
  // 0.25 (42). Per player: the shift is x (1 + u), u from the player's own first answers above `from` (tally.mwFolds; scored
  // as predictAction's heads-up fold + `pa`, the Monte Carlo's first answers fold 0.3 above predictAction in log-odds,
  // + the shift x (1 + u)), normal prior sd `tau`. Scored in order, sd 0.5-0.8 gains about +0.1 nats over the group's
  // shift for everyone, a constant per-player offset (sd 0.3) loses 1.0. Monte Carlo, the multiway turn and river
  // solvers (heads-up reads in fieldStats' fold list). Only when hero opens the betting. Simulator (live budget, 2 Dec):
  // bots given the friends' habit (bots.js cutFirstK) +27.8 ± 16.3 bb/100, plain v16r -18.6 ± 23.4 (CLAUDE.md).
  const MW_BET_SLOPE = { slope: 0.35, slope3: 0.61, from: 0.4, cap: 1.5, pa: 0.3, tau: 0.6, max: 40, chip: null };
  // MW_BET_SLOPE.chip [lo, hi] (big blinds): the shift x the bet's ramp in chips, 0 at lo or less, 1 at hi or more, linear in
  // ln(bet in bb) between (null: 1, the v1.8.63 rule). A stored answer without its bet in bb (tally.mwFolds `b`) counts 1.
  function mwChipRamp(chip, bb) {
    if (!chip || !(bb > 0)) return 1;
    return clamp(Math.log(bb / chip[0]) / Math.log(chip[1] / chip[0]), 0, 1);
  }
  function mwBetShift(cfg, f, k, bb) {
    return (cfg.slope + (k >= 3 ? cfg.slope3 : 0)) * Math.max(0, Math.log(Math.min(f, cfg.cap) / cfg.from)) * mwChipRamp(cfg.chip, bb);
  }
  // A player's own multiplier on MW_BET_SLOPE's shift: the read's heads-up fold at each of their stored first answers above
  // cfg.from (predictAction, as mwBetOdds), + cfg.pa + shift x (1 + u); u maximizes their answers' likelihood plus the
  // normal prior (Newton steps). Returns { mult: 1 + u, n, u }.
  function mwBetSlopeOwn(stats, cfg, list) {
    if (!(cfg.tau > 0) || !Array.isArray(list) || !list.length) return { mult: 1, n: 0, u: 0 };
    const base = Object.assign({}, stats, { betOdds: null, commitOdds: null, eqFoldOdds: null, ansOdds: null, foldShift: 0 });
    const obs = [];
    for (const a of list.slice(-(cfg.max || 40))) {
      if (!a || !(a.f > cfg.from) || !(a.n >= 3 && a.n <= 5)) continue;
      const w = mwBetShift(cfg, a.f, a.k || 2, a.b);
      if (!(w > 0)) continue;
      const pa = predictAction(base, { kind: 'face', n: a.n, frac: a.f, mw: false, checked: a.ck ? true : false, aggLine: !!a.ag, reraised: !!a.rr });
      const p = clamp(pa.fold / Math.max(1e-9, pa.fold + pa.call + pa.raise), 0.02, 0.98);
      obs.push({ z: Math.log(p / (1 - p)) + (cfg.pa || 0) + w, w, y: a.y ? 1 : 0 });
    }
    if (!obs.length) return { mult: 1, n: 0, u: 0 };
    const prec = 1 / (cfg.tau * cfg.tau);
    let u = 0;
    for (let it = 0; it < 10; it++) {
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = 1 / (1 + Math.exp(-(o.z + o.w * u))); g += o.w * (o.y - q); h -= o.w * o.w * q * (1 - q); }
      u = clamp(u - g / h, -2, 2);
    }
    return { mult: 1 + u, n: obs.length, u };
  }
  // Players facing hero's raise after the flop who did not bet or raise the street themselves (COLD_RAISE, v1.8.44): they
  // checked earlier, called the bet before hero raised, or had not acted yet, and now face a bet and a raise. Every
  // postflop answer to a raise in the logs to 21 Nov (1,584 hands, reads replayed in order): such players folded 0.70
  // where their read (predictAction at the price) said 0.54 (n 117; both halves of the logs x2.15 / x1.85, each scoring
  // the other +2.1 / +3.1 nats over the read), and re-raised 0 of 117 times against 7.4 predicted; to hero's raises
  // 0.83 against the Monte Carlo's 0.59 (n 41), the all-fold at hero's multiway raises 0.33 against 0.12 (n 27).
  // Fold odds x `odds` (per player: a log-odds offset u fitted on their own cold answers, tally.vsRaise roles k/c/u,
  // against predictAction's fold there, normal prior sd `tau`; odds x exp(u)), re-raise share x `rr`. Also the players
  // still to act when hero only calls a street someone raised. Monte Carlo answers only (the multiway turn and river
  // solvers play the field as one hand). On since v1.8.44 with RAISED_RR (input.coldRaise: false turns it off): on the
  // logs the all-fold at hero's raises read 0.190 -> 0.210 (0.342 done, +2.8 nats) and being re-raised 0.205 -> 0.085
  // (0.066 done, +8.6 nats); 14 of 473 decisions facing a bet after the flop change, 8 in kind (5 flop raises become
  // calls). Simulator, v16r regulars, live budget, 1,000 deals each, both on vs off (rule set before the runs: on if
  // pooled above -1 SE): 3-handed +17.6 +- 19.1, 4-handed +24.4 +- 23.2 and -23.9 +- 25.6, 5-handed -25.2 +- 19.2;
  // pooled about -1 +- 11. The v16r bots fold cold to hero's raises about as the friends do (flop 0.81 vs 0.83) and
  // re-raise them about twice as often (the per-player read learns that from their answers).
  const COLD_RAISE = { odds: 2, rr: 0.25, tau: 0.5, max: 40 };
  // A bettor facing hero's raise after the flop re-raises at rrAgg x their raise rate (2 since v1.7.3, from 4 of 22
  // spots). All logs to 21 Nov: bettors facing a raise re-raised 15 of 203 times where predictAction said 25.2 (x0.60),
  // and 5 of hero's 76 raises against the Monte Carlo's 0.205 (x2). RAISED_RR (v1.8.44, input.raisedRR): the table's
  // `mult` replaces 2, moved per player by a log-odds offset on their own answers as bettors (tally.vsRaise role b)
  // against predictAction's raise share times `fitMult`, sd `tau`. input.raisedRR: false is the old 2x (reraiseAgg).
  const RAISED_RR = { mult: 0.7, fitMult: 0.6, tau: 0.5, max: 40 };
  // Log-odds offset u for a player's answers: obs [{ l: log-odds as read, y }], table offset b0, normal prior sd tau.
  function fitOffset(obs, b0, tau) {
    if (!(tau > 0) || !obs.length) return 0;
    const prec = 1 / (tau * tau);
    let u = 0;
    for (let it = 0; it < 8; it++) {
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = 1 / (1 + Math.exp(-(o.l + b0 + u))); g += o.y - q; h -= q * (1 - q); }
      u = clamp(u - g / h, -2, 2);
    }
    return u;
  }
  // A player's own cold-fold odds and bettor re-raise multiplier from tally.vsRaise ({ y: 'f'|'c'|'r', f: price as a
  // share of the pot before it, n: street, role: 'b' bet or raised the street | 'k' checked | 'c' called | 'u' had not
  // acted, ck: first action on the street a check }). Returns { odds, nCold, mult, nBet }.
  function vsRaiseReads(stats, cold, rrc, list) {
    const out = { odds: cold ? cold.odds : 1, nCold: 0, mult: rrc ? rrc.mult : null, nBet: 0 };
    if (!Array.isArray(list) || !list.length) return out;
    const base = Object.assign({}, stats, { betOdds: null, commitOdds: null, eqFoldOdds: null, ansOdds: null, foldShift: 0, coldOdds: null });
    const oc = [], ob = [];
    for (const a of list.slice(-Math.max(cold ? cold.max || 40 : 0, rrc ? rrc.max || 40 : 0))) {
      if (!a || !(a.n >= 3 && a.n <= 5) || !(a.f > 0)) continue;
      if (a.role === 'x') continue;
      const pa = predictAction(base, { kind: 'face', n: a.n, frac: a.f, mw: true, checked: a.role === 'u' ? false : a.ck ? true : null, aggLine: !!a.ag, reraised: !!a.rr });
      const sum = Math.max(1e-9, pa.fold + pa.call + pa.raise);
      if (a.role === 'b') {
        const p = clamp(pa.raise / sum, 0.005, 0.95);
        ob.push({ l: Math.log(p / (1 - p)), y: a.y === 'r' ? 1 : 0 });
      } else {
        const p = clamp(pa.fold / sum, 0.02, 0.98);
        oc.push({ l: Math.log(p / (1 - p)), y: a.y === 'f' ? 1 : 0 });
      }
    }
    if (cold && oc.length) { out.nCold = oc.length; out.odds = cold.odds * Math.exp(fitOffset(oc.slice(-(cold.max || 40)), Math.log(cold.odds), cold.tau)); }
    if (rrc && ob.length) { out.nBet = ob.length; out.mult = rrc.mult * Math.exp(fitOffset(ob.slice(-(rrc.max || 40)), Math.log(rrc.fitMult || rrc.mult), rrc.tau)); }
    return out;
  }
  // Recent betting (v1.8.45, BET_RECENT; off: input.betRecent true turns it on, an object turns it on and replaces fields;
  // the offset is still computed and reported in stats.betRecent { odds, n, on } for the hand log): a player's bet
  // rate when they can open the betting after the flop (check or bet, nobody's bet in yet), moved by how their newest
  // such decisions went against the read at the time. The read remembers about 330 hands (DECAY), and on 21-24 Nov
  // Jagger bet 0.74 of those spots against a read of 0.57 (n 101, z 3.7) and Mark 0.51 against 0.35 (n 84, z 3.2),
  // where both had been on target before. The tracker keeps each player's newest `max` such decisions with the read's
  // P(bet) then (tally.betRecent { p, y, t }, out of decay, merged over linked ids by time); the offset u is the MAP
  // log-odds shift on them with weight lam^age (newest 1) and a normal prior sd `sd`, and the engine scales the player's
  // bet rates (all streets after the flop, c-bets too) by exp(u) in odds. All logs (3,649 decisions, each predicted from
  // earlier ones): +26.6 nats over the read, and better in each of the five periods (31 Oct-3 Nov +5.6, 4-5 Nov +2.2,
  // 6-7 Nov +3.5, 10-11 Nov +7.5, 21-24 Nov +7.7); Mark +8.8, Jagger +7.7, everyone else +10.1. lam 0.93-0.97 and sd
  // 0.5-0.7 score about the same. The same offset on folds to bets loses (-7.8 nats over 2,700 answers): only betting
  // drifts from session to session. Off since its simulator runs (24 Nov): no loss against the v16r regulars (+0.4 ±
  // 10.7 bb/100 over five runs), but -27.2 ± 14.9 over three runs against xp:switch, the style switcher it was built for.
  const BET_RECENT = { lam: 0.95, sd: 0.5, max: 60 };
  // Short raises in the Monte Carlo (v1.8.48; input.shortRaise: false is the v1.8.47 rule, a number sets frac): a player
  // whose cost of answering hero's raise (all they have left, or hero's all-in a few chips over the call) is under frac
  // of the pot folds no more than to a bet of that price after the flop, as in the river, turn and flop solvers'
  // raisePrice (v1.8.13), and preflop no more than price / (pot + price). Before, a bettor facing any raise kept at most
  // their read's value share + 0.1 (continueRule's raiseOverAggressor cap), whatever it cost them, so on 26 Nov #145
  // Mark, all in but 2 chips after betting 223 into 24 on As Ks 7s, folded 18% to hero's 2-chip all-in: all-in +48.4
  // against the call's +31.4 (fair about +31). With 0.36-0.47 equity that turned folds into all-ins (Kd2c there: all-in
  // -54, call -72). Preflop #140 (his raise to 204 of 206): all-in +28.8 against the call's +23.9 (fair +24.3), from a
  // continue of 0.97.
  // Under `call` of the pot they always call (cont 1: the robust versions' stress shift doesn't make them fold a few
  // chips either).
  const SHORT_RAISE = { frac: 0.25, call: 0.02 };
  // Recent preflop (v1.8.48, PF_RECENT; off: input.pfRecent true turns it on, an object turns it on and replaces fields;
  // the offsets are still computed and reported in stats.pfRecent { raise, fold, n, on } for the hand log): a player's
  // preflop raise and fold rates move with how their newest hands went against the read at the time, as BET_RECENT does
  // for betting after the flop. The tracker keeps each player's newest `max` hands with the read's P(fold) and P(raise)
  // then and what they did (tally.pfRecent { f, r, y, t }, out of decay, merged over linked ids by time). Two MAP
  // log-odds offsets, one on P(raise) (prior sd `sd`) and one on P(fold) (prior sd `sdFold`), weight lam^age (newest 1);
  // a player with few hands keeps about the plain read (the prior pulls the offsets to 0). The engine scales the
  // player's PFR (overall and by position) and 3-bet rates (threeBet, vsOpen's threeBet) by the raise odds, and their
  // folds (1 - VPIP, 1 - vsOpen's cont) by the fold odds, on every street (their range after the flop comes from them).
  // All logs to 26 Nov (5,281 hands, each predicted from earlier hands, 15:19-15:42 on 26 Nov left out): +31.1 nats over
  // the read (raise offset alone +27.2, fold alone +12.9); by period 31 Oct-3 Nov +0.5, 4-5 Nov -0.1, 6-7 Nov +3.9,
  // 10-11 Nov +7.2, 21-24 Nov +5.3, 25 Nov +4.6, 26 Nov +9.8; Mark +15.9. On 26 Nov Mark raised 0.36 of his hands
  // against a read of 0.20 (0.27 with the offsets) and folded 0.16 against 0.32 (0.28). Off since its simulator runs
  // (26 Nov, 19 chunks, 4,600 deals): v16r regulars -3.1 ± 13.8 bb/100, preflop switchers (xp:switchpf) -7.5 ± 18.5,
  // all -4.7 ± 11.0, under the +1 SE it needed.
  // By session (v1.8.77): a friend's preflop moves from session to session and holds within one. Over 36 of Mark's
  // sessions with 20+ hands his raise offset on the read spreads 0.42 in log-odds beyond sampling and his fold offset
  // 0.32, one session says nothing about the next (lag-1 correlation 0.00 and -0.11), and the first half of a session
  // predicts the second (slope 0.35 and 0.76); the other regulars the same way, less far (scripts/2026-12-14-drift/).
  // So hands from earlier sessions (a break of `gap` ms or more between two of the player's hands, or between their
  // newest hand and now, input.handT) count `carry` of their lam^age weight, and lam is 0.97 over the newest `max` 150
  // hands (the tracker keeps 150). Every friend's hand, each predicted from earlier hands (score.js there): +1.9 nats over
  // the v1.8.48 rule to 26 Nov (where lam, carry and the sds were picked), +3.2 from 27 Nov to 13 Dec, +1.3 on 14 Dec.
  // `{ lam: 0.95, max: 60, carry: 1 }` is the v1.8.48 rule; without input.handT the newest hand counts as this session.
  // Still off: on v19r bots that drift by session as the friends do (run.js --session 60, profiles-v19r-drift.json),
  // same reads, live budget, 11,500 deals, +1.2 ± 2.0 bb/100 against the +2 SE it needed (14 Dec; CLAUDE.md).
  const PF_RECENT = { lam: 0.97, sd: 0.5, sdFold: 0.3, max: 150, gap: 45 * 60 * 1000, carry: 0.1 };
  // Mark mode (v1.8.56): reads and settings built only from Mark's own hands, for the opponent the tracker tags as Mark
  // (input.opponents[i].profile 'mark': his read group carries the panel's Mark tag). Each part is its own switch in
  // `parts`, on only once his logged hands and the simulator back it (or, where the simulator can't judge a part, his
  // logged hands alone); with every part off Mark mode changes no advice.
  // input.markMode: false ignores the tag; an object replaces parts' switches ({ checkedTo: false } turns part 2 off,
  // { riverAnswer: true } part 1 on).
  // The result's markMode says when it was on and which parts shaped the advice.
  // Parts (each went on once the simulator or, where it can't judge, his logged hands backed it, with Marwin's OK;
  // input.markMode { riverBets: true } is the v1.8.68-75 default, { riverAnswer: true, riverBets: true } the v1.8.61-67 one,
  // { riverAnswer: true, checkedTo: false, riverBets: false } the v1.8.60 one):
  // - riverAnswer (part 1, on in v1.8.57-67, off since v1.8.68): his answers to hero's heads-up river bets.
  //   RIVER_MADE_CALL's floor (a hand that beats 55% of all hands never folds to hero's river bet) stops holding for him:
  //   by the rule 72% of his range had to call hero's 25bb+ river bets since 21 Nov, 31% did (n 16). Without the floor the
  //   river solver's fold at hero's bet is the read's (foldAtSize). MARK_RIVER.guard: when a solve without the floor plays
  //   a bet or raise (10%+ of the time) with hero's equity against his range under the guard, the advice is the solve with
  //   the floor, so the part can remove or shrink river bets but never add a bluff (Marwin, 3 Dec: no more river bluffs).
  //   Off since v1.8.68: re-checked on the v19r bots (f1, the regular fitted on his hands, tagged as Mark; rule set before
  //   the runs) it lost -4.5 +- 2.1 bb/100 (-2.2 SE, 13,600 deals; heads-up -8.5 +- 2.9), its own spots -3.2 +- 1.0 (value
  //   bets that became checks -2.4 +- 0.8, smaller -0.9 +- 0.6). It reads the bot's folds better (its value bets came back
  //   on their EV, main's 3bb under), but the checks it switches to are over-rated as much (riverValue's finding:
  //   sims/2026-12-11-markriver-v19r/).
  // - checkedTo (part 2, on since v1.8.61: the value-only version passed its simulator rule,
  //   sims/2026-12-09-markchecked2/; Marwin's OK, 9 Dec): how often he bets when hero checks to him heads-up. The read
  //   keeps one bet rate a street, and his went up with his first-to-act betting while his bets after hero's check did
  //   not (turn, 21 Nov on: read 0.43, he bet 0.25 of 48). With hero first to act against him alone, the rate he bets
  //   the street at after hero's check (the lookahead's current street, the river, turn and flop solvers' fixed
  //   strategies) is his own count for that street (tally.chkTo, kept by the tracker), with MARK_CHECKED.k chances at the
  //   read's rate behind it, and only when that is lower than the read's: a lower rate takes value from checking strong
  //   hands (so they bet) and adds none to betting weak ones. Since v1.8.59 only with a made hand that beats
  //   MARK_CHECKED.guard or more of his range on this board (`{ guard: 0 }` is the v1.8.58 rule): behind his range the
  //   advice is main's, so the part adds value bets and can't add a bluff (Marwin, 3 Dec). In the first simulator run
  //   202 of the 1,076 checks it turned into bets had under 0.5 equity, near ties flipped by the changed rate, and all
  //   of its gain was at 0.7+. Nothing else of the read moves, his ranges neither.
  // - riverBets (part 3, on in v1.8.61-75 on his logged hands, Marwin's OK, 9 Dec: its simulator run was no win, on a
  //   bot that pays bluff-catchers off where he doesn't, sims/2026-12-09-markbets/; off since v1.8.76 by its own rule,
  //   below): how weak his river first bets are
  //   once the pot is big. The read's betting range keeps bluffs and noise at every size, and with 15bb or more in
  //   (CHIP_TILT's line) his don't: at a showdown such a bet was a hand beating under 0.4 of all hands 2 times in 74,
  //   where the read says 0.16 (z -3.2; under 15bb in on target, 0.31 against 0.30, n 36; everyone else with 15bb+ in
  //   0.10 against 0.12, n 178), and Marwin's bluff-catcher calls of his river bets (equity read 0.25-0.45) lost 13 of
  //   13. Facing his river first bet with MARK_RIVER_BETS.from big blinds or more in, the weak hands of his range
  //   (beating under `cut` of all hands on the board) are scaled by m <= 1 so that their share is his own: the weak
  //   hands among his shown river first bets with that much in (tally.rvBets, kept by the tracker), with `k` shows at
  //   the read's share behind them, and only when that is lower than the read's. Every show counts, at a showdown or
  //   after everyone folded (`sd: true` counts showdowns only): shows after a fold are his pick and hold more bluffs (6
  //   of 34), so counting them keeps the read from talking itself into "he never bluffs" once hero stops calling.
  //   Heads-up, where the river solver decides. One way, and under part 1's no-bluff guard (MARK_RIVER.guard, with part 1
  //   on or off): a stronger betting range folds hero's bluff-catchers, and when the solve against it raises with hero's
  //   equity under the guard, the advice is the solve against the read's range, so the part adds no bluffs (Marwin, 3
  //   Dec). Folds only since v1.8.60 (`folds`; `{ folds: false }` is the v1.8.59 rule): where the solve against the read's range raises,
  //   the advice is that solve unless the reweighted one folds at least half the time, so the part never turns a raise
  //   into a call (those lost 12.7 +- 2.4bb each in its simulator run; his folds to river raises, part 4, say the
  //   same).
  //   Off since v1.8.76 (14 Dec review, analysis/2026-12-14-session.md), by the rule it went on with: bluff-catchers it
  //   folds turning out ahead, or weak hands in his shown big river bets. Since 1 Dec 12 of his 60 shown river first bets
  //   with 15bb+ in were weak, where its rate expected 4.4 (0.073; the read 0.157; z +3.8), and in time order it lost 2.6
  //   nats to the read there (it had gained 4.1 before December); on 14 Dec it folded 84 (two pair with the board's
  //   twos) to his QJ high (#86). tally.rvBets keeps filling, so it can be looked at again.
  const MARK_MODE = { parts: { riverAnswer: false, checkedTo: true, riverBets: false } };
  const MARK_RIVER = { guard: 0.5 };
  const MARK_CHECKED = { k: 10, guard: 0.5 };
  const MARK_RIVER_BETS = { k: 10, cut: 0.4, from: 15, sd: false, folds: true };
  // His shown river first bets with cfg.from big blinds or more in (list of { c cards, b board, put, sd }): how many,
  // and how many were weak (beating under cfg.cut of all hands on the board, as boardStrength ranks them).
  function markWeakBets(list, cfg) {
    const c = Object.assign({}, MARK_RIVER_BETS, cfg);
    let n = 0, weak = 0;
    for (const e of list || []) {
      if (!e || !(e.put >= c.from) || (c.sd && !e.sd) || typeof e.c !== 'string' || typeof e.b !== 'string' || e.c.length !== 4 || e.b.length !== 10) continue;
      const h = e.c.match(/../g).map(parseCard), b = e.b.match(/../g).map(parseCard);
      if (h.concat(b).some((x) => !(x >= 0 && x < 52)) || new Set(h.concat(b)).size !== 7) continue;
      const hs = boardStrength(b).hs[COMBO_INDEX[h[0] * 52 + h[1]]];
      if (!(hs >= 0)) continue;
      n++; if (hs < c.cut) weak++;
    }
    return { n, weak };
  }
  // His bet rate after hero's check on `street` from his own chances (list of { n street, y 1 bet / 0 check }), k chances
  // at the read's rate `base` behind it.
  function markCheckedRate(list, street, base, cfg) {
    let n = 0, y = 0;
    for (const e of list || []) if (e && e.n === street) { n++; if (e.y) y++; }
    const k = cfg && cfg.k > 0 ? cfg.k : MARK_CHECKED.k;
    return { rate: (y + k * base) / (n + k), n, bets: y };
  }
  // Tada mode (v1.8.79; Marwin, 15 Dec: "Make a tada mode as well"): Mark mode's frame for Tada, the opponent the tracker
  // tags as Tada (input.opponents[i].profile 'tada': his read group carries the panel's Tada tag). Each part is its own
  // switch in `parts`, built only from his own hands; with every part off Tada mode changes no advice. input.tadaMode:
  // false ignores the tag; an object replaces parts' switches. The result's tadaMode (present only when the tag is on)
  // says which parts shaped the advice (`used`).
  // On since v1.8.80 (Marwin, 15 Dec, for the rematch: "Yes just for tada"): T1 and T2 on the flop, the version the
  // simulator tested (no own-list gate; since v1.8.81 each waits for 20 of his own answers, TADA_CHECKED.min). They won on the Tada bot (same reads +16.4 ± 3.0 bb/100, classic +23.6 ± 7.3, his
  // 40 changed picks replayed +146bb) and lost on the guard (a regular without the habit tagged as Tada, -4.7 ± 1.7), so
  // they are for the account tagged Tada alone: nobody else's advice changes. { checkedTo: false, foldBefore: false } is
  // v1.8.79's (no part); { checkedTo: { min: 0 }, foldBefore: { streets: [3], min: 0, list: 'ans' } } is v1.8.80's.
  //   T1, his bets when hero checks to him (TADA_MODE.parts.checkedTo, on; input.tadaMode: { checkedTo: false } turns it
  //   off, an object sets `k`, `guard` and `min`): Mark mode part 2's code for Tada, on flop, turn and river, from his own
  //   tally.chkTo with TADA_CHECKED.k chances at the read's rate behind it, only when lower than the read's and only with
  //   hero's made hand beating TADA_CHECKED.guard of his range (value only; behind it main's advice bit for bit).
  // T2, cell 1 (`foldBefore`, on for the flop: { streets: [3] }; input.tadaMode { foldBefore: false } turns it off,
  //   true is the flop and the turn, an object replaces TADA_FOLD_BEFORE's fields): hero first to act against him alone on
  //   the flop or turn with nothing to call, so hero's bet meets him before he has acted on the street. His fold there is
  //   the read's, moved in log-odds by an offset u from
  //   his own such answers (tally.ansHero since v1.8.81, tally.ans before: cell 'u', hero the bettor, heads-up, these
  //   streets), each against the read's P(fold)
  //   when he gave it, normal prior sd TADA_FOLD_BEFORE.sd, and only down (u <= 0): it removes bets that work by folds
  //   and prices value bets on the calls he gives; it never adds a bet that needs a fold. The river is recorded, not used.
  // T4's read (`huPre`, F4, off: input.tadaMode { huPre: true } turns it on, an object replaces TADA_HU_PRE's fields): at a
  //   two-player table (input.seats) his preflop raise and fold rates move by log-odds offsets fitted on his own hands at
  //   two-player tables (tally.pf2: the read's P(fold), P(raise) then and what he did), normal priors sd / sdFold, as
  //   PF_RECENT's offsets move a read (pfRecentApply), on every street. His read is built mostly at 3-6 handed tables and
  //   his heads-up preflop differs (in time order on his 228 two-player hands +9.3 ± 3.5 nats over the read, each day up;
  //   PF_RECENT's session rule +5.2 ± 1.8, both together +9.0).
  // T3, cell 2 (`lines`, off: input.tadaMode { lines: true } turns it on, an object replaces TADA_LINES' fields): facing his
  //   river bet of TADA_LINES.size x the pot or more after he bet or raised the flop and the turn (a third barrel), heads-up,
  //   his range gets a strength tilt fitted on his own shown third barrels (tally.lineShows, each show's TILTS
  //   log-likelihoods at his learned tilt plus the chips-in tilt), shrunk to none by TADA_LINES.k, one way (stronger only):
  //   in buildRange it is the larger of it and the narrow tilts (`over`), as RIVER_RAISE_TILT was. His shows after everyone
  //   folded count where he shows nearly every pot he wins without a showdown (SHOW_WIN `on`, F2), else showdowns only.
  //   Folds first: where the solve against the tilted range raises (10%+ of the time) and the solve against the read's
  //   range doesn't, the advice is the read's solve (`used.lines.kept`), so the part turns calls and raises into folds and
  //   raises into calls, and never adds a raise. Why (15 Dec, the Tada plan's T3 and the diagnosis's bounds): his third
  //   barrels of 45%+ were strong 10 of 10 shown (11 made, 1 unknown: 0.91 with it counted as air), where Marwin's equity
  //   read 0.23 against 0.00 real. The other cells were measured and not built: his raises after the flop sit at the
  //   middle of the read's range by his shows (place 0.51-0.57, best tilt -0.15 to 0: the read already has them right),
  //   his leads fit no tilt or noise (D1), his passive lines fit about the learned tilt.
  const TADA_LINES = { cells: ['barrel'], size: 0.45, k: 15, min: 0, max: 0.75 };
  // The cells of TADA_LINES his line is in (actions and sizes as the tracker passes them; a show's `a` / `z` too).
  function tadaLineCells(actions, sizes, cfg) {
    const A = (n) => STREET_ACTION_MAP[(actions || {})[n] || ''];
    const agg = (n) => A(n) === 'bet' || A(n) === 'raise';
    const cells = [];
    if (agg('flop') && agg('turn') && A('river') === 'bet' && sizes && +sizes.river >= cfg.size) cells.push('barrel');
    if (['flop', 'turn', 'river'].some((n) => A(n) === 'raise')) cells.push('raise');
    return cells.filter((c) => (cfg.cells || []).includes(c));
  }
  // His tilt for one cell from his line shows: { tilt (>= min), n shows, gain (nats over no extra tilt) }. stats: his read
  // now (learned tilts); chip: { slope, from } of the chips-in tilt or null; showAll: count shows after everyone folded.
  function tadaLineTilt(lineShows, cell, stats, chip, cfg, showAll) {
    const obs = [];
    const one = Object.assign({}, cfg, { cells: [cell] });
    for (const s of lineShows || []) {
      if (!s || s.f || !Array.isArray(s.tl) || s.tl.length !== TILTS.length || !s.tl.every(Number.isFinite)) continue;
      if (!s.sd && !showAll) continue;
      if (!tadaLineCells(s.a, s.z, one).length) continue;
      const aggLine = ['flop', 'turn', 'river'].some((n) => { const a = STREET_ACTION_MAP[(s.a || {})[n] || '']; return a === 'bet' || a === 'raise'; });
      const learned = aggLine ? stats.tiltAgg : stats.tiltPas;
      const base = learned != null ? learned : aggLine ? Math.min(0, stats.strengthBias || 0) : stats.strengthBias || 0;
      const put = s.put != null && isFinite(+s.put) ? +s.put : 0;
      obs.push({ tl: s.tl, b: base + (chip ? chip.slope * chipGain(put, chip) : 0) });
    }
    if (!obs.length) return { tilt: 0, n: 0, gain: 0 };
    const f = (u) => obs.reduce((a, o) => a + tiltLL(o.tl, o.b + u), 0);
    const u = tiltArgmax((u) => f(u) - cfg.k * u * u, cfg.min, cfg.max);
    return { tilt: Math.round(u * 1000) / 1000, n: obs.length, gain: Math.round((f(u) - f(0)) * 1000) / 1000 };
  }
  const TADA_MODE = { parts: { checkedTo: true, foldBefore: { streets: [3] }, huPre: false, lines: false } };
  const TADA_HU_PRE = { sd: 0.5, sdFold: 0.3, lam: 1, max: 240, carry: 1 };
  // `min` (both parts, v1.8.81; 0 is v1.8.80's rule): the part acts only once his own list holds that many answers (T1:
  // chances on this street; T2: answers on TADA_FOLD_BEFORE.streets). v1.8.79's guard (a regular without the habit, v19r's
  // f5, tagged as Tada) lost -4.7 ± 1.7 bb/100 with every decision the parts moved coming from a list of 6-19 answers, where
  // a one-way part applies whenever the list's noise points its way; on the Tada bot, whose lists held 40+, they won
  // (+16.4 ± 3.0 same reads). With min 20 and T2 on ansHero the same guard, its warm-ups long enough for f5's lists to
  // reach 20, came out +1.0 ± 2.2 (3-handed +1.8 ± 4.7, 4-handed -0.5 ± 4.2, 5-handed +1.5 ± 3.0; 3,600 deals, the parts
  // acting at 853 decisions, every one on a list of 20+). Tada's own lists were full already (15 Dec: chances 23 / 35 / 34
  // by street, 64 flop answers), so his advice is v1.8.80's; the gate keeps a young list (a new account, a mis-tag) still.
  const TADA_CHECKED = { k: 10, guard: 0.5, min: 20 };
  // `list` (T2): 'ansHero' (v1.8.81) reads his answers from tally.ansHero, his answers to hero heads-up kept apart, newest
  // 240; 'ans' (v1.8.80) from tally.ans, which keeps everyone's bets, so at a table of three or more only 10-15 of his
  // answers to hero heads-up stayed in it (5-handed 3-7), however long the reads ran.
  const TADA_FOLD_BEFORE = { sd: 0.5, streets: [3, 4], min: 20, list: 'ansHero' };
  // T2's offset: { u (<= 0), odds exp(u), n answers, fold their fold share, read the read's mean P(fold) }.
  function foldBeforeOdds(list, cfg) {
    const L = [];
    let f = 0, r = 0;
    if (Array.isArray(list)) for (const a of list) {
      if (!a || a.c !== 'u' || a.h !== 1 || a.k !== 2 || !cfg.streets.includes(a.n) || !(a.p > 0 && a.p < 1)) continue;
      L.push({ p: a.p, y: a.y === 0 ? 1 : 0 }); f += a.y === 0 ? 1 : 0; r += a.p;
    }
    if (!L.length) return { u: 0, odds: 1, n: 0 };
    const u = Math.min(0, recentOffset(L, cfg.sd, 1));
    return { u, odds: Math.exp(u), n: L.length, fold: f / L.length, read: r / L.length };
  }
  // F2, how often a player shows a pot won without a showdown (tally.showWin, kept by the tracker for every player): where
  // it is SHOW_WIN.rate or more over SHOW_WIN.min pots won after the flop, that player's shows after everyone folded are
  // close to an unbiased sample of their lines (Tada showed 84 of 86 such pots), so the parts that learn from showdowns
  // only may count them like showdowns (`on`). None does yet. If the player stops showing, the rate falls and it is off.
  const SHOW_WIN = { min: 20, rate: 0.8, from: 3 };
  function showWinRate(list, cfg) {
    const c = Object.assign({}, SHOW_WIN, cfg);
    let n = 0, y = 0;
    for (const e of list || []) if (e && e.n >= c.from) { n++; if (e.y) y++; }
    const rate = n ? y / n : null;
    return { n, shown: y, rate, on: n >= c.min && rate >= c.rate };
  }
  function tadaModeOf(input) {
    if (input.tadaMode === false || !Array.isArray(input.opponents) || !input.opponents.some((o) => o && o.profile === 'tada')) return null;
    const parts = Object.assign({}, TADA_MODE.parts, input.tadaMode && typeof input.tadaMode === 'object' ? input.tadaMode : {});
    return { parts, on: Object.keys(parts).filter((k) => parts[k]) };
  }
  function markModeOf(input) {
    if (input.markMode === false || !Array.isArray(input.opponents) || !input.opponents.some((o) => o && o.profile === 'mark')) return null;
    const parts = Object.assign({}, MARK_MODE.parts, input.markMode && typeof input.markMode === 'object' ? input.markMode : {});
    return { parts, on: Object.keys(parts).filter((k) => parts[k]) };
  }
  // MAP log-odds offset u on a list of { p, y } (p the read's probability then, y 0/1), weight lam^age, normal prior sd.
  function recentOffset(L, sd, lam) {
    if (!L.length || !(sd > 0)) return 0;
    const prec = 1 / (sd * sd);
    let u = 0;
    for (let it = 0; it < 30; it++) {
      let g = -u * prec, h = -prec, w = 1;
      for (let j = L.length - 1; j >= 0; j--) {
        const p = clamp(L[j].p, 0.005, 0.995);
        const q = 1 / (1 + Math.exp(-(Math.log(p / (1 - p)) + u)));
        g += w * ((L[j].y ? 1 : 0) - q); h -= w * q * (1 - q);
        w *= lam;
        if (w < 1e-4) break;
      }
      const step = g / h;
      u = clamp(u - step, -2, 2);
      if (Math.abs(step) < 1e-7) break;
    }
    return u;
  }
  // recentOffset with each entry's own weight `w` (newest first in the walk, as recentOffset; entries under 1e-4 skipped).
  function recentOffsetW(L, sd) {
    if (!L.length || !(sd > 0)) return 0;
    const prec = 1 / (sd * sd);
    let u = 0;
    for (let it = 0; it < 30; it++) {
      let g = -u * prec, h = -prec;
      for (let j = L.length - 1; j >= 0; j--) {
        const w = L[j].w;
        if (!(w >= 1e-4)) continue;
        const p = clamp(L[j].p, 0.005, 0.995);
        const q = 1 / (1 + Math.exp(-(Math.log(p / (1 - p)) + u)));
        g += w * ((L[j].y ? 1 : 0) - q); h -= w * q * (1 - q);
      }
      const step = g / h;
      u = clamp(u - step, -2, 2);
      if (Math.abs(step) < 1e-7) break;
    }
    return u;
  }
  // { raise, fold, n, sess } (odds) for a player's pfRecent list (odds 1 with no list). `now`: the hand's start time
  // (input.handT), to tell whether their newest hand was in this session; `sess` is how many of the list's hands are.
  function pfRecentOdds(list, cfg, now) {
    const out = { raise: 1, fold: 1, n: 0 };
    if (!cfg || !Array.isArray(list) || !list.length) return out;
    const L = list.slice(-(cfg.max || 60)).filter((a) => a && a.f >= 0 && a.r >= 0 && a.f + a.r <= 1 + 1e-9);
    if (!L.length) return out;
    const lam = cfg.lam != null ? cfg.lam : 0.95;
    const sdF = cfg.sdFold != null ? cfg.sdFold : cfg.sd;
    const carry = cfg.carry != null ? cfg.carry : 1;
    if (carry === 1) {
      out.raise = Math.exp(recentOffset(L.map((a) => ({ p: a.r, y: a.y === 2 })), cfg.sd, lam));
      out.fold = Math.exp(recentOffset(L.map((a) => ({ p: a.f, y: a.y === 0 })), sdF, lam));
      out.n = L.length;
      return out;
    }
    // Weights newest first: lam^age, times carry once a break of `gap` or more lies between the entry and now.
    const gap = cfg.gap || 45 * 60 * 1000;
    const W = new Array(L.length);
    let w = 1, f = 1, sess = 0, later = now > 0 ? now : 0;
    for (let j = L.length - 1; j >= 0; j--) {
      const t = L[j].t || 0;
      if (f === 1 && t > 0 && later > 0 && later - t >= gap) f = carry;
      if (f === 1) sess++;
      W[j] = w * f;
      if (t > 0) later = t;
      w *= lam;
    }
    out.raise = Math.exp(recentOffsetW(L.map((a, j) => ({ p: a.r, y: a.y === 2, w: W[j] })), cfg.sd));
    out.fold = Math.exp(recentOffsetW(L.map((a, j) => ({ p: a.f, y: a.y === 0, w: W[j] })), sdF));
    out.n = L.length; out.sess = sess;
    return out;
  }
  // A read's preflop rates moved by PF_RECENT's odds (new objects; the rest of stats as it was).
  function pfRecentApply(S, pr) {
    const fold = (v) => 1 - oddsScale(1 - v, pr.fold);
    const raise = (x) => oddsScale(x, pr.raise);
    if (S.vpip != null && S.pfr != null) {
      const v = fold(S.vpip);
      S.pfr = Math.min(raise(S.pfr), v * 0.99); S.vpip = v;
    }
    if (S.byPos) {
      const bp = {};
      for (const [g, x] of Object.entries(S.byPos)) {
        if (!x || x.vpip == null) { bp[g] = x; continue; }
        const v = fold(x.vpip);
        bp[g] = Object.assign({}, x, { vpip: v, pfr: Math.min(raise(x.pfr), v * 0.99) });
      }
      S.byPos = bp;
    }
    if (S.threeBet != null) S.threeBet = raise(S.threeBet);
    if (S.vsOpen) {
      const vo = {};
      for (const [k, x] of Object.entries(S.vsOpen)) {
        if (!x || x.cont == null) { vo[k] = x; continue; }
        const c = fold(x.cont);
        vo[k] = Object.assign({}, x, { cont: c, threeBet: Math.min(c, raise(x.threeBet)) });
      }
      S.vsOpen = vo;
    }
  }
  // { odds, n } for a player's betRecent list (odds 1 with no list).
  function betRecentOdds(list, cfg) {
    const out = { odds: 1, n: 0 };
    if (!cfg || !Array.isArray(list) || !list.length || !(cfg.sd > 0)) return out;
    const L = list.slice(-(cfg.max || 60)).filter((a) => a && a.p > 0 && a.p < 1);
    if (!L.length) return out;
    const prec = 1 / (cfg.sd * cfg.sd), lam = cfg.lam != null ? cfg.lam : 0.95;
    let u = 0;
    for (let it = 0; it < 30; it++) {
      let g = -u * prec, h = -prec, w = 1;
      for (let j = L.length - 1; j >= 0; j--) {
        const p = clamp(L[j].p, 0.005, 0.995);
        const q = 1 / (1 + Math.exp(-(Math.log(p / (1 - p)) + u)));
        g += w * ((L[j].y ? 1 : 0) - q); h -= w * q * (1 - q);
        w *= lam;
        if (w < 1e-4) break;
      }
      const step = g / h;
      u = clamp(u - step, -2, 2);
      if (Math.abs(step) < 1e-7) break;
    }
    out.odds = Math.exp(u); out.n = L.length;
    return out;
  }
  // Roles from the hand's action history (input.history: { st, who, act } in order): roles[name][street] = the role at
  // their first action on that street; now(name, street) = their role if they acted next on `street`.
  function initiativeRoles(history) {
    const ST = { pre: 0, flop: 3, turn: 4, river: 5 };
    const roles = {};
    let street = 0, aggPrev = null, aggCur = null, acted = new Set();
    const folded = new Set();
    const roleOf = (who, agg, act) => (agg == null || folded.has(agg) ? 'none' : agg === who ? 'aggr' : act.has(agg) ? 'stab' : 'lead');
    for (const e of history || []) {
      const s = ST[e && e.st];
      if (s == null || !e.who) continue;
      if (s !== street) { aggPrev = aggCur; aggCur = null; acted = new Set(); street = s; }
      if (e.act === 'sb' || e.act === 'bb') continue;
      if (s > 0 && !acted.has(e.who)) (roles[e.who] || (roles[e.who] = {}))[s] = roleOf(e.who, aggPrev, acted);
      acted.add(e.who);
      if (e.act === 'fold') folded.add(e.who);
      if (AGGR_ACT.test(e.act || '')) aggCur = e.who;
    }
    // `also`: a player counted as having acted already (hero, for an opponent's answer to hero's check).
    const now = (who, s, also) => {
      const act = s > street ? new Set() : new Set(acted);
      if (also) act.add(also);
      return s > street ? roleOf(who, aggCur, act) : s === street ? roleOf(who, aggPrev, act) : null;
    };
    return { roles, now };
  }
  function initiativeOdds(stats, street) {
    const r = stats.initiative && stats.roles ? stats.roles[street] : null;
    const m = r && stats.initiative[street] ? stats.initiative[street][r] : null;
    return m != null && m !== 1 ? m : null;
  }

  function applyAction(W, st, action, stats, size, opts) {
    const out = new Float64Array(NUM_COMBOS);
    const im = (action === 'bet' || action === 'check') && !(opts && opts.reraise) ? initiativeOdds(stats, st.street) : null;
    stats = streetStats(stats, st.street);
    if (opts && opts.cbet && action === 'bet') stats = Object.assign({}, stats, { betFreq: stats.cbet });
    if (opts && opts.cbet && action === 'check') stats = Object.assign({}, stats, { betFreq: stats.cbet });
    if (im != null && !(opts && opts.cbet)) stats = Object.assign({}, stats, { betFreq: oddsScale(stats.betFreq, im) });
    // A bet on the turn or river after only calling the street before (READ_PRIORS.home.afterCall). With the
    // initiative read on, its odds replace afterCall's (the noise and bluff parts stay).
    const ac = opts && opts.afterCall && action === 'bet' && stats.afterCall ? stats.afterCall[st.street] : null;
    if (ac && ac.odds != null && im == null) stats = Object.assign({}, stats, { betFreq: oddsScale(stats.betFreq, ac.odds) });
    let vr = valueShare(stats, size);
    if (ac && ac.bluff != null) vr = 1 - (1 - vr) * ac.bluff;
    // Big bets come from a narrower, more polarized range; small bets from a wider one
    // that includes more medium hands. Tiny bets and min-raises (under about a third of the pot)
    // are wider still: at the owner's table they came with K4s, K8o, Q9o and draws, not the nuts.
    const sizeScale = !(size > 0) ? 1 : size >= 1 ? 0.8 : size >= BIG_BET ? 0.9 : size < 0.45 ? Math.min(1.9, 1.2 + 2 * (0.45 - size)) : 1;
    let P;
    if (action === 'bet') {
      P = aggressionProbs(W, st, clamp(stats.betFreq * sizeScale, 0.03, 0.95), vr);
      // Home players also bet medium hands (second pair, weak top pair) "to see where they are".
      // Without this slice, a friend's TT betting the flop and turn on J-J-Q was ruled out of the range.
      // Big bets at the owner's table come with medium hands too (READ_PRIORS.home.bigBetMedium).
      const bm = stats.bigBetMedium, mb = bm && size >= bm.size ? bm.floor : MEDIUM_BET;
      for (let k = 0; k < NUM_COMBOS; k++) P[k] = Math.max(0.03, P[k], st.hs[k] >= 0.35 ? mb * stats.betFreq * sizeScale : 0);
    } else if (action === 'check') {
      P = aggressionProbs(W, st, stats.betFreq, vr);
      const slow = clamp(0.5 - 0.1 * stats.af, 0.1, 0.45);
      for (let k = 0; k < NUM_COMBOS; k++) P[k] = Math.max(slow, 1 - P[k]);
    } else if (action === 'raise') {
      // Only flop min-raises get the extra width (K8o and a flush draw at the owner's table). Turn and
      // river raises stay value-heavy even when small: a turn min-raise there was a flush, a 23%
      // river raise was AA.
      const rScale = st.street === 3 ? sizeScale : Math.min(sizeScale, 1.2);
      P = aggressionProbs(W, st, clamp(stats.raiseFreq * 1.2 * rScale, 0.04, 0.5), clamp(vr + 0.05, 0.6, 0.92));
      for (let k = 0; k < NUM_COMBOS; k++) P[k] = Math.max(0.02, P[k]);
    } else if (action === 'call') {
      // Calls are ranked with draws counted at twice their one-card gain: home players chase.
      // Ranked by plain strength, open-enders and flush draws were folded out of turn calling
      // ranges, and those were exactly the hands friends showed after calling.
      const callScore = new Float64Array(NUM_COMBOS);
      for (let k = 0; k < NUM_COMBOS; k++) callScore[k] = st.hs[k] < 0 ? -1 : Math.min(1, st.hs[k] + DRAW_CALL * st.pot[k]);
      const q = rangeQuantiles(W, callScore);
      const ftb = stats.foldToBet, rf = stats.raiseFreq;
      P = new Float64Array(NUM_COMBOS);
      for (let k = 0; k < NUM_COMBOS; k++) {
        if (!(W[k] > 0)) continue;
        const cont = sigmoid((q[k] - ftb) / 0.05);
        const raisesInstead = 0.6 * sigmoid((q[k] - (1 - rf)) / 0.03);
        P[k] = Math.max(0.03, cont * (1 - raisesInstead));
      }
    } else {
      return W.slice();
    }
    // Players are noisy: with chance `rangeNoise` a hand takes this line whatever its strength,
    // at the line's average rate, so unusual (but real) lines don't wipe out the hands behind them.
    // Fitted on the owner's showdowns (computeStats): the friends' lines are about half noise.
    // Big bets are seldom made at random: on bets and raises the noise shrinks as the size grows.
    const aggr = action === 'bet' || action === 'raise';
    const noise = aggr && stats.rangeNoiseAgg != null ? stats.rangeNoiseAgg : stats.rangeNoise;
    let eps = noise > 0 ? Math.min(0.9, noise * (aggr && size > 0 ? clamp(0.6 / size, 0.4, 1.3) : 1)) : 0;
    // Turn and river raises are seldom random, even small ones: 8 of 10 shown river raises in the
    // logs were strong hands. A quarter of the noise, and no extra for a small raise.
    // Experiment (`input.flopBigRaise`, off): flop raises of pot size or more the same way. In the
    // logs (31 Oct + 1 Nov) 5 of 6 shown postflop raises of pot or more were top pair or better, both
    // flop ones (A3 on A-5-4, Q7 on Q-7-8 for 6.7x the pot); flop min-raises stay wide.
    if (action === 'raise' && (st.street >= 4 || (opts && opts.reraise) || (stats.flopBigRaise && size >= 1))) eps = noise * Math.min(1, size > 0 ? 0.6 / size : 1) * 0.25;
    if (ac && ac.noise != null) eps *= ac.noise;
    if (eps > 0) {
      let sw = 0, sp = 0;
      for (let k = 0; k < NUM_COMBOS; k++) if (W[k] > 0) { sw += W[k]; sp += W[k] * P[k]; }
      const avg = sw > 0 ? sp / sw : 0;
      for (let k = 0; k < NUM_COMBOS; k++) P[k] = (1 - eps) * P[k] + eps * avg;
    }
    let all = 0, bl = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      out[k] = W[k] * P[k];
      all += out[k];
      if (P.bluff) bl += W[k] * Math.min(P.bluff[k], P[k]);
    }
    // Share of the hands taking this line that do it as a bluff (bets and raises only).
    out.bluffShare = P.bluff && all > 0 ? bl / all : null;
    return out;
  }

  const TILTS = [-0.75, -0.5, -0.3, -0.15, 0, 0.15, 0.3, 0.5, 0.75];
  // A sum of TILTS log-likelihoods read at tilt tau (linear between the nodes), and a grid argmax (85 points).
  function tiltLL(sum, tau) {
    tau = clamp(tau, TILTS[0], TILTS[TILTS.length - 1]);
    let i = 0;
    while (i < TILTS.length - 2 && tau > TILTS[i + 1]) i++;
    const w = (tau - TILTS[i]) / (TILTS[i + 1] - TILTS[i]);
    return sum[i] * (1 - w) + sum[i + 1] * w;
  }
  function tiltArgmax(f, lo, hi) {
    let best = lo, bestV = -Infinity;
    for (let j = 0; j <= 84; j++) { const x = lo + (j / 84) * (hi - lo); const v = f(x); if (v > bestV) { bestV = v; best = x; } }
    return best;
  }
  const DRAW_CALL = 2;
  // Answers to hero's flop and turn bets rank draws the same way (off: input.respDraw true turns it on, a number sets
  // the weight): in the Monte Carlo's continue decision, the lookahead's callers on the current street and the turn and
  // flop solvers' fixed strategies facing hero's bet. They used ehs (draws at their one-card gain), so floats with
  // flush draws, gutshots and overcards were the first hands to fold. Logs (31 Oct - 4 Nov, reads from earlier hands,
  // ranges rebuilt at every flop and turn bet, 958 first answers): ordering by hs + 2 x pot instead fits better on
  // hero's heads-up bets (flop n 62 -59.0 -> -52.3, turn n 49 -37.3 -> -31.7 log-lik) and on friends' bets to each other
  // (flop heads-up -87.5 -> -81.7, multiway -161.2 -> -154.2; turn -87.7 -> -73.8, -98.8 -> -90.6); hero's multiway flop
  // bets fit a little worse (n 69, -36.7 -> -40.4). The fold rate is the read's; only which hands fold changes.
  const RESP_DRAW = DRAW_CALL;
  // An opponent's strength for answering a bet on the flop or turn: hs + lam x the one-card gain (the river: hs).
  function respScore(st, lam) {
    if (!(lam > 0) || lam === 1 || !(st.street === 3 || st.street === 4)) return st.ehs;
    const c = st.resp || (st.resp = {});
    if (c[lam]) return c[lam];
    const out = new Float64Array(NUM_COMBOS);
    for (let k = 0; k < NUM_COMBOS; k++) out[k] = st.hs[k] < 0 ? -1 : Math.min(1, st.hs[k] + lam * st.pot[k]);
    return (c[lam] = out);
  }
  const MEDIUM_BET = 0.3;
  // Preflop lines where the player raised: 'raise', '3bet', '4bet', '5bet'.
  const PRE_RAISED = /^(raise|\dbet)$/;
  const STREET_ACTION_MAP = {
    check: 'check', bet: 'bet', call: 'call', raise: 'raise',
    checkcall: 'call', checkraise: 'raise', betcall: 'bet', raisecall: 'raise', checkraisecall: 'raise',
    betraise: 'raise', betraisecall: 'raise', reraise: 'raise', reraisecall: 'raise',
  };
  // Lines that bet or raised and then called a re-raise (v1.8.10 for raises: until then a raiser who called a re-raise
  // kept the whole raising range, bluffs included).
  const CALLED_AFTER = { betcall: 1, raisecall: 1, checkraisecall: 1, betraisecall: 1, reraisecall: 1 };
  // Re-raise wars after the flop (v1.8.10): bet then re-raise a raise, or raise and raise again. Read as the first
  // action and then a raise with a quarter of the noise, like turn and river raises. Until then the tracker called
  // both 'raise', so the line was one flop raise with about half the range random: tonight's K6 on 4-6-7 had 61%
  // against a flop 4-bet. In the logs 5 of the 6 shown lines were overpairs, sets, straights or two pair (one
  // open-ender).
  const RERAISE_FIRST = { betraise: 'bet', betraisecall: 'bet', reraise: 'raise', reraisecall: 'raise' };

  function sumWeights(W) {
    let s = 0;
    for (let k = 0; k < NUM_COMBOS; k++) s += W[k];
    return s;
  }

  // A bet or raise of ob.size x the pot or more on street ob.street (OVERBET_TILT).
  function overbetLine(actions, sizes, ob) {
    const name = STREET_KEYS[ob.street], a = STREET_ACTION_MAP[actions[name]];
    return (a === 'bet' || a === 'raise') && !!sizes && sizes[name] >= ob.size;
  }

  // An open or isolation raise to `br.toBB` big blinds or more that keeps at least `br.behind` of the raise-to behind
  // (BIG_RAISE_RANGE; the tracker passes sizes.preTo / sizes.preBehind since v1.8.15).
  function bigRaiseLine(sizes, br) {
    return !!br && !!sizes && sizes.preTo >= br.toBB && sizes.preBehind != null && sizes.preBehind >= br.behind * sizes.preTo;
  }
  // A preflop re-raise that puts the player all-in, or leaves under SHOVE_RANGE.behind of the raise-to behind.
  function reraiseShove(pre, sizes, sr) {
    return !!sr && /^\dbet$/.test(pre || '') && !!sizes && sizes.preTo > 0 && sizes.preBehind != null && sizes.preBehind <= sr.behind * sizes.preTo;
  }
  // How far a deep all-in re-raise has moved toward DEEP_SHOVE's tight read: 0 up to ds.from big blinds, 1 from ds.to.
  // The depth is the raise-to, capped by the most chips any other player still in had at the start of the hand
  // (sizes.preCover, from the tracker since v1.8.23): a big stack shoving into short ones risks only theirs.
  // ds.trust (deepShoveTrust) is how likely this player's deep shoves are the tight kind (preflopRange's deep.t).
  const shoveDepth = (to, cover) => (cover != null ? Math.min(to, cover) : to);
  const deepRamp = (to, cover, ds) => clamp((shoveDepth(to, cover) - ds.from) / Math.max(1e-9, ds.to - ds.from), 0, 1);
  // Learning from `low` big blinds (ds.low, v1.8.30; ds.low false: the v1.8.29 rule). A player whose own shows lift their
  // trust above the group's prior by a share x of the way to 1 ((trust - prior) / (1 - prior)) reads at least x of the
  // way tight at any depth from ds.low, not only along the ramp: Mark's shows (AKs, JJ, AJs from 130bb up; trust 0.98)
  // left his 47.5bb shove at an eighth of the tight read. A player with no shows, or whose shows say wider than the
  // group (trust at or under the prior), reads exactly as before.
  function deepShoveBlend(sizes, ds) {
    if (ds.byDepth) {
      const t = deepShoveShare(shoveDepth(sizes.preTo, sizes.preCover), ds.byDepth, ds.own);
      return t > 1e-3 ? { g: 1, width: ds.width, t } : null;
    }
    const g = deepRamp(sizes.preTo, sizes.preCover, ds), prior = +ds.prior, t = ds.trust != null ? ds.trust : 1;
    if (ds.low == null || ds.low === false || !(prior < 1)) return g > 0 && t > 0 ? { g, width: ds.width, t } : null;
    if (!(shoveDepth(sizes.preTo, sizes.preCover) >= ds.low)) return null;
    const G = Math.max(g, clamp((t - prior) / (1 - prior), 0, 1));
    return G > 0 && t > 0 ? { g: G, width: ds.width, t } : null;
  }
  // How far a player's own shown all-in re-raises (tally.jamShows, from the tracker since v1.8.27) say their deep ones
  // are the tight kind: the prior odds (ds.prior) times, for each of the newest 10 shows deep enough to count, the
  // likelihood of the shown hand under the tight read over the usual one. ds.prior 1 skips the learning: every player's
  // deep shoves read tight (the v1.8.23 option). With ds.low (v1.8.30) every show at least ds.low deep counts, against
  // the fully tight read; without it (v1.8.29) only shows past ds.from, against the read the depth ramp gives there.
  function deepShoveTrust(stats, ds, jamShows) {
    const prior = ds.prior != null ? +ds.prior : DEEP_SHOVE.prior;
    if (prior >= 1) return 1;
    const p0 = clamp(prior, 1e-6, 1 - 1e-6);
    let lo = Math.log(p0 / (1 - p0));
    const sr = stats.shoveRange || SHOVE_RANGE;
    const shove = Math.max(stats.vpip * sr.vpip, sr.min);
    const learnLow = ds.low != null && ds.low !== false;
    for (const s of (jamShows || []).slice(-10)) {
      if (!s || !s.cards || s.cards.length !== 2 || !(s.to > 0) || !/^\dbet$/.test(s.pre || '')) continue;
      const g = learnLow ? (shoveDepth(s.to, s.cover) >= ds.low ? 1 : 0) : deepRamp(s.to, s.cover, ds);
      if (!(g > 0)) continue;
      const a = typeof s.cards[0] === 'number' ? s.cards[0] : parseCard(s.cards[0]), b = typeof s.cards[1] === 'number' ? s.cards[1] : parseCard(s.cards[1]);
      if (!(a >= 0 && b >= 0) || a === b) continue;
      const k = COMBO_INDEX[a * 52 + b];
      const W = preflopRange(stats, s.pre, null, null, shove, null), T = preflopRange(stats, s.pre, null, null, shove, { g, width: ds.width });
      const sw = sumWeights(W), st = sumWeights(T);
      if (!(W[k] > 0 && T[k] > 0 && sw > 0 && st > 0)) continue;
      lo += Math.log((T[k] / st) / (W[k] / sw));
    }
    return 1 / (1 + Math.exp(-lo));
  }

  // DEEP_SHOVE.byDepth: the share of the tight kind among a player's all-in re-raises `depth` big blinds deep:
  // m x sigmoid(k ln(depth / at) + sd u). Both numbers are the player's own: u says at what depth he turns tight (the group's
  // at 0, sd how far players differ), m how many of his deepest ones are the tight kind (top, worth topN shows). They are
  // learned from his own shown all-in re-raises, each weighed at its own depth, so a wide 25bb shove says next to nothing
  // about a 150bb one. deepShoveOwn: the odds of every (u, m) on a grid; without it (null) the group's.
  const DEEP_SHIFTS = Float64Array.from({ length: 25 }, (_, i) => -3 + i * 0.25);
  const DEEP_TOPS = Float64Array.from({ length: 20 }, (_, j) => 0.025 + j * 0.05);
  const deepTight = (depth, bd, u) => 1 / (1 + Math.exp(-(bd.k * Math.log(Math.max(1e-6, depth) / bd.at) + bd.sd * u)));
  function deepShoveOdds(bd) {
    const a = bd.top * bd.topN - 1, b = (1 - bd.top) * bd.topN - 1, lw = new Float64Array(DEEP_SHIFTS.length * DEEP_TOPS.length);
    for (let i = 0, c = 0; i < DEEP_SHIFTS.length; i++) for (const m of DEEP_TOPS) lw[c++] = -0.5 * DEEP_SHIFTS[i] * DEEP_SHIFTS[i] + a * Math.log(m) + b * Math.log(1 - m);
    return lw;
  }
  function deepShoveShare(depth, bd, own) {
    const w = own || deepShoveOdds(bd).map(Math.exp);
    let a = 0, z = 0;
    for (let i = 0, c = 0; i < DEEP_SHIFTS.length; i++) {
      const s = deepTight(depth, bd, DEEP_SHIFTS[i]);
      for (const m of DEEP_TOPS) { z += w[c]; a += w[c++] * m * s; }
    }
    return z > 0 ? clamp(a / z, 0, 1) : 0;
  }
  function deepShoveOwn(stats, ds, jamShows) {
    const bd = ds.byDepth, lw = deepShoveOdds(bd);
    const sr = stats.shoveRange || SHOVE_RANGE, shove = Math.max(stats.vpip * sr.vpip, sr.min);
    for (const s of (jamShows || []).slice(-20)) {
      if (!s || !s.cards || s.cards.length !== 2 || !(s.to > 0) || !/^\dbet$/.test(s.pre || '')) continue;
      const a = typeof s.cards[0] === 'number' ? s.cards[0] : parseCard(s.cards[0]), b = typeof s.cards[1] === 'number' ? s.cards[1] : parseCard(s.cards[1]);
      if (!(a >= 0 && b >= 0) || a === b) continue;
      const k = COMBO_INDEX[a * 52 + b];
      const W = preflopRange(stats, s.pre, null, null, shove, null), T = preflopRange(stats, s.pre, null, null, shove, { g: 1, width: ds.width });
      const sw = sumWeights(W), st = sumWeights(T);
      if (!(W[k] > 0 && T[k] > 0 && sw > 0 && st > 0)) continue;
      const lr = (T[k] / st) / (W[k] / sw), depth = shoveDepth(s.to, s.cover);
      for (let i = 0, c = 0; i < DEEP_SHIFTS.length; i++) {
        const t = deepTight(depth, bd, DEEP_SHIFTS[i]);
        for (const m of DEEP_TOPS) lw[c++] += Math.log(1 - m * t + m * t * lr);
      }
    }
    let mx = -Infinity;
    for (const v of lw) if (v > mx) mx = v;
    return lw.map((v) => Math.exp(v - mx));
  }

  // CALL_WIDTH (the read's callWidth, computeStats): how wide a preflop call range is, by what was called. A call of a raise
  // to cw.big big blinds or more (sizes.preCallTo, the biggest raise-to the player called) is the top callBig of hands; a small
  // blind that completed with no raise in and called nothing after (sizes.preSb) the top sbPlay; anything else (null) their
  // VPIP. All shown calls in the logs to 10 Dec, each scored at the read from earlier hands (2026-12-10-trap): small-blind
  // completes at VPIP read as a top-58% range where friends play about 83% of their small blinds.
  function callWide(stats, actions, sizes) {
    const cw = stats.callWidth;
    if (!cw || !sizes || (actions && actions.pre) !== 'call') return null;
    if (sizes.preCallTo >= cw.big && stats.callBig != null) return stats.callBig;
    if (sizes.preSb && !(sizes.preCallTo > 0) && stats.sbPlay != null) return stats.sbPlay;
    return null;
  }

  function buildRange(stats, actions, strengths, deadCards, sizes, pfAggressor, position, noTilt) {
    let pre = position && stats.byPos && stats.byPos[position] ? Object.assign({}, stats, stats.byPos[position]) : stats;
    const wide = callWide(stats, actions, sizes);
    if (wide != null) pre = Object.assign({}, pre, { callWide: wide });
    const shove = reraiseShove(actions.pre, sizes, stats.shoveRange) ? Math.max(pre.vpip * stats.shoveRange.vpip, stats.shoveRange.min) : null;
    const deep = stats.deepShove && reraiseShove(actions.pre, sizes, stats.shoveRange || SHOVE_RANGE) ? deepShoveBlend(sizes, stats.deepShove) : null;
    let W = preflopRange(pre, actions.pre || 'pending', sizes && sizes.pre, bigRaiseLine(sizes, stats.bigRaise) ? stats.bigRaise.width : null, shove, deep,
      stats.raiseMix ? raiseMixOf(actions.pre, sizes, stats.raiseMix, reraiseShove(actions.pre, sizes, stats.shoveRange || SHOVE_RANGE)) : 0);
    const dead = new Uint8Array(52);
    deadCards.forEach((c) => { dead[c] = 1; });
    for (let k = 0; k < NUM_COMBOS; k++) if (dead[COMBO_HI[k]] || dead[COMBO_LO[k]]) W[k] = 0;

    const streets = [['flop', 3], ['turn', 4], ['river', 5]];
    let prevAct = null;
    for (const [name, len] of streets) {
      const st = strengths[len];
      const act = STREET_ACTION_MAP[actions[name]];
      if (!st || !act) continue;
      const cbet = name === 'flop' && (pfAggressor || (pfAggressor == null && PRE_RAISED.test(actions.pre || '')));
      // Only called on the street before (a call or a check-call), now bets.
      const afterCall = len >= 4 && act === 'bet' && prevAct === 'call';
      prevAct = act;
      const rrFirst = stats.reraiseLines !== false && RERAISE_FIRST[actions[name]];
      if (rrFirst) {
        const first = applyAction(W, st, rrFirst, stats, sizes && sizes[name], { cbet });
        if (sumWeights(first) > 1e-9) W = first;
      }
      const next = applyAction(W, st, act, stats, sizes && sizes[name], rrFirst ? { reraise: true } : { cbet, afterCall });
      if (sumWeights(next) > 1e-9) W = next;
      W.bluffShare = act === 'bet' || act === 'raise' ? next.bluffShare : null;
      // Bet, then called a raise: keep the part of the betting range that continues.
      if (CALLED_AFTER[actions[name]] && (actions[name] === 'betcall' || stats.raiseCallLine !== false)) {
        const after = applyAction(W, st, 'call', stats, null, {});
        if (sumWeights(after) > 1e-9) W = after;
        W.bluffShare = null;
      }
    }
    if (sumWeights(W) <= 1e-9) {
      for (let k = 0; k < NUM_COMBOS; k++) W[k] = dead[COMBO_HI[k]] || dead[COMBO_LO[k]] ? 0 : 1;
    }
    // Learned correction: if this player's shown hands keep landing below (or above) the
    // middle of the range we predicted, tilt the range weaker (or stronger) to match.
    const aggLine = ['flop', 'turn', 'river'].some((n) => { const a = STREET_ACTION_MAP[actions[n]]; return a === 'bet' || a === 'raise'; });
    const learned = aggLine ? stats.tiltAgg : stats.tiltPas;
    // Without a learned tilt for betting lines, only a weaker-than-expected average is used:
    // showdowns after bets are the ones that got called, so they look stronger than the bets were.
    // The overbet tilt doesn't stack on the hero-pot one: the shows it was fitted on carry both.
    let over = stats.tiltOver && overbetLine(actions, sizes, stats.tiltOver) ? stats.tiltOver.tilt : 0;
    // River raises of any size read stronger (RIVER_RAISE_TILT); the larger of the two applies.
    if (stats.tiltRaise && STREET_ACTION_MAP[actions[STREET_KEYS[stats.tiltRaise.street]]] === 'raise') over = Math.max(over, stats.tiltRaise.tilt);
    // A bet made after hero checked that street reads stronger (CHECK_BET_TILT, unless input.checkBetTilt is false), by
    // the player's own tilt; a player whose shows ask for less than none reads weaker (that part adds to the rest).
    const cbTilt = stats.tiltCheckBet && STREET_ACTION_MAP[actions[STREET_KEYS[stats.tiltCheckBet.street]]] === 'bet' ? stats.tiltCheckBet.tilt : 0;
    if (cbTilt > 0) over = Math.max(over, cbTilt);
    // Tada mode T3 (stats.tiltTada, set by createAnalysis for him alone where his line is in a cell): the larger applies.
    if (stats.tiltTada > 0) over = Math.max(over, stats.tiltTada);
    // With the chips-in tilt (CHIP_TILT, v1.8.40) the hero-pot, overbet and river-raise tilts are not set on stats
    // (createAnalysis), so this is the learned tilt + the check-bet tilt + the chips-in tilt.
    const bias = (learned != null ? learned : aggLine ? Math.min(0, stats.strengthBias || 0) : stats.strengthBias || 0) + Math.max(stats.tiltHero || 0, over) + Math.min(0, cbTilt) + (stats.tiltChips || 0);
    if (!noTilt && Math.abs(bias) > 0.005) {
      const last = [5, 4, 3].find((n) => strengths[n] && actions[STREET_KEYS[n]]) || 0;
      const q = rangeQuantiles(W, strengths[last].ehs);
      const keep = W.bluffShare;
      for (let k = 0; k < NUM_COMBOS; k++) if (W[k] > 0) W[k] *= Math.exp(8 * bias * (q[k] - 0.5));
      W.bluffShare = keep;
    }
    // Mark mode's part 3 (stats.weakBet, set by createAnalysis for him alone when hero faces his river first bet): the
    // weak hands of his betting range at his own share.
    if (!noTilt && stats.weakBet && stats.weakBet.m < 1 && strengths[5] && actions.river === 'bet') {
      const hs = strengths[5].hs, cut = stats.weakBet.cut, m = stats.weakBet.m;
      for (let k = 0; k < NUM_COMBOS; k++) if (W[k] > 0 && hs[k] < cut) W[k] *= m;
    }
    return W;
  }

  function rangeGrid(W, deadCards) {
    const dead = new Uint8Array(52);
    (deadCards || []).forEach((c) => { dead[c] = 1; });
    const wsum = new Float64Array(169), live = new Float64Array(169);
    let total = 0, liveTotal = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (dead[COMBO_HI[k]] || dead[COMBO_LO[k]]) continue;
      const c = COMBO_CLASS[k];
      live[c]++;
      liveTotal++;
      wsum[c] += W[k];
      total += W[k];
    }
    let max = 0;
    const cells = new Float64Array(169);
    for (let c = 0; c < 169; c++) {
      cells[c] = live[c] ? wsum[c] / live[c] : 0;
      if (cells[c] > max) max = cells[c];
    }
    if (max > 0) for (let c = 0; c < 169; c++) cells[c] /= max;
    const top = [];
    for (let c = 0; c < 169; c++) if (wsum[c] > 0) top.push([c, wsum[c]]);
    top.sort((a, b) => cells[b[0]] - cells[a[0]] || CLASS_RANK[a[0]] - CLASS_RANK[b[0]]);
    return {
      cells,
      combos: max > 0 ? total / max : 0,
      share: liveTotal && max > 0 ? total / max / liveTotal : 0,
      topClasses: top.slice(0, 12).map(([c, w]) => ({ name: CLASS_NAMES[c], share: w / total })),
    };
  }

  function describeHero(hero, board) {
    if (hero.length < 2) return null;
    if (board.length < 3) {
      const k = COMBO_INDEX[hero[0] * 52 + hero[1]];
      const cls = COMBO_CLASS[k];
      return {
        made: CLASS_NAMES[cls],
        preflopRank: CLASS_RANK[cls] + 1,
        topPercent: (1 - CLASS_STRENGTH[cls]) * 100,
        draws: [],
      };
    }
    const cards = hero.concat(board);
    const score = evaluate(cards, cards.length);
    const cat = score >> 20;
    const draws = [];
    if (board.length < 5) {
      const dead = new Uint8Array(52);
      cards.forEach((c) => { dead[c] = 1; });
      let flushOuts = 0, straightOuts = 0;
      for (let x = 0; x < 52; x++) {
        if (dead[x]) continue;
        const s2 = evaluate(cards.concat([x]), cards.length + 1);
        const c2 = s2 >> 20;
        const boardOnly = scoreCategory(evaluate(board.concat([x]), board.length + 1));
        if ((c2 === 5 || c2 === 8) && cat < 5 && boardOnly < 5) flushOuts++;
        else if (c2 === 4 && cat < 4 && boardOnly < 4) straightOuts++;
      }
      if (flushOuts >= 7) draws.push({ name: 'Flush draw', outs: flushOuts });
      else if (flushOuts > 0 && board.length === 3) draws.push({ name: 'Backdoor flush draw', outs: 0 });
      if (straightOuts >= 7) draws.push({ name: 'Open-ended straight draw', outs: straightOuts });
      else if (straightOuts >= 3) draws.push({ name: 'Gutshot straight draw', outs: straightOuts });
    }
    return { made: describeScore(score), category: cat, draws };
  }

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Inverse-CDF sampling. `guide[j]` is the first entry whose cumulative weight reaches j/GUIDE
  // of the total, so the binary search starts from a narrow window; the checks below widen it
  // again if rounding put the answer outside, so the pick is the one the full search makes.
  const GUIDE = 512;
  function buildSampler(W) {
    const idx = [], cumL = [];
    let total = 0;
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (W[k] > 0) { total += W[k]; idx.push(k); cumL.push(total); }
    }
    const cum = Float64Array.from(cumL), n = cum.length, guide = new Int32Array(GUIDE + 1);
    for (let j = 0, i = 0; j <= GUIDE; j++) {
      const x = (j / GUIDE) * total;
      while (i < n - 1 && cum[i] < x) i++;
      guide[j] = i;
    }
    return { idx: Int16Array.from(idx), cum, total, guide };
  }

  function sampleCombo(s, r) {
    const x = r * s.total, cum = s.cum, j = (r * GUIDE) | 0;
    let lo = s.guide[j], hi = s.guide[j + 1];
    if (lo > 0 && cum[lo - 1] >= x) lo = 0;
    if (!(cum[hi] >= x)) hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (s.cum[mid] < x) lo = mid + 1; else hi = mid;
    }
    return s.idx[lo];
  }

  // Big preflop raises: in the logs friends keep calling up to about 30bb and then fold nearly everything (the first
  // time a player faces a raise to 8bb or more in a hand: 72% continue at 8-12bb, 69% at 12-20, 67% at 20-35, 9% at
  // 35-60, 4% above; facing 8bb+ to call: 53% / 50% / 50% / 8% / 4%; 96 and 74 spots). The callBig floor was
  // size-blind above 8bb, so a raise to 100bb looked as often called as one to 20bb and big hands raised far too big.
  // Above 30bb it now fades as (30bb / size)^2.5, to no less than a quarter (so junk shoves don't start to look good on
  // a few dozen logged folds; input.bigCliffFloor sets it). input.bigCliff === false keeps the old floor.
  let BIG_CLIFF = true, BIG_FLOOR = 0.25;
  function bigFade(chips, bigBlind) {
    if (!BIG_CLIFF) return 1;
    const L = chips / Math.max(1e-9, bigBlind);
    return L <= 30 ? 1 : Math.max(BIG_FLOOR, Math.pow(30 / L, 2.5));
  }

  // A player's learned response to an open raise to `toBB` big blinds (stats.vsOpen, when the
  // reads have it: { small, medium, large } by raise-to size, each { cont, threeBet }), with
  // big raises still called at least at callBig. Null when there is no such read.
  // split (input.vsOpenSplit: true, off by default, v1.8.20): opens of 8bb or more (shoves included) are read with callBig,
  // the big-raise call rate, and the 'large' bucket holds only opens under 8bb. Friends answer them very differently
  // (all logs to 5 Nov, first answers: 3.5-5bb fold 49%, n 205; 5-8bb 54%, n 67; 8-15bb 65%, n 17; 15-30bb 71%, n 14;
  // 30bb+ 89%, n 28), and with one bucket a heads-up session's shoves and 4bb opens averaged out (5 Nov: 4bb opens read
  // as folded 69%, actual 51%; shoves 68%, actual 88%). From 5bb the large rate blends into callBig, all callBig at 8bb.
  // Reads benchmark, every log: vs-open log-loss 0.932 -> 0.923; simulator neutral (pooled +1.0 ± 2.3 over five runs,
  // the bots re-raise big opens as often as small ones, the friends don't), so it is off. Off: the old single bucket
  // ('largeAll', bit-identical to v1.8.19).
  function vsOpenRead(stats, toBB, split) {
    const vo = stats && stats.vsOpen;
    if (!vo || !(toBB > 0)) return null;
    const old = split !== true;
    const b = toBB <= 2.5 ? vo.small : toBB <= 3.5 ? vo.medium : old && vo.largeAll ? vo.largeAll : vo.large;
    if (!b || b.cont == null) return null;
    const big = clamp((toBB - 4) / 4, 0, 1), callBig = stats.callBig != null ? stats.callBig : 0.25;
    // Opens above 30bb (shoves): the learned 'large' rate fades with the size too.
    const fade = bigFade(toBB, 1);
    const w = old ? 0 : clamp((toBB - 5) / 3, 0, 1);
    const base = (1 - w) * b.cont + w * callBig;
    const cont = clamp(Math.max(base * fade, big * callBig * fade), 0.02, 0.98);
    const tb = (1 - w) * (b.threeBet != null ? b.threeBet : 0.05) + w * 0.02;
    return { cont, threeBet: clamp(tb, 0.005, cont) };
  }

  function continueRule(opp, ctx, mdf, kind) {
    const s = opp.stats;
    if (ctx.street === 0) {
      // Big raises and shoves (8+ big blinds) get called at least at the player's callBig rate, faded for raises to
      // more than 30bb (bigFade; the raise-to level is hero's add plus hero's bet already in).
      const big = clamp((kind.amount / Math.max(1e-9, ctx.bigBlind) - 4) / 4, 0, 1);
      const fade = bigFade(kind.amount + (ctx.heroBet || 0), ctx.bigBlind);
      const callBig = s.callBig != null ? s.callBig : 0.25;
      if (opp.pending) {
        const learned = kind.openTo ? vsOpenRead(s, kind.openTo / Math.max(1e-9, ctx.bigBlind), ctx.vsOpenSplit) : null;
        if (learned) return { cont: learned.cont, nut: 0.965, reraise: learned.threeBet };
        const sizeFactor = Math.min(1, (6 * ctx.bigBlind) / Math.max(ctx.bigBlind, kind.amount));
        let cont = s.vpip * 0.7 * (mdf / 0.375) * Math.sqrt(sizeFactor);
        cont = Math.max(Math.min(s.vpip, cont), big * callBig * fade);
        return { cont: clamp(cont, 0.01, 0.95), nut: 0.965, reraise: clamp(s.pfr * 0.4, 0.02, 0.12) };
      }
      const raised = PRE_RAISED.test(opp.actions.pre || '');
      // Chips already in (input.pfCommit: true turns it on; off by default): a player whose chips in are a quarter or more
      // of the raise-to isn't faded by the big-raise cliff and continues with at least 75% of their range. Logs, first
      // time a player already in the pot faces a raise to 30bb+: chips in under 0.1 of the raise-to 4 of 53 continued,
      // 0.1-0.25 2 of 3, 0.25+ 4 of 5 (Diagnose thread, scripts/inpot-logs.js). It lost in the simulator: alone -24.5 ±
      // 14.2 and -18.8 ± 18.0 (v6 bots, 4- and 5-handed, live budget), mostly the big blind.
      const inW = ctx.pfCommit !== true || opp.committed == null ? 0 : clamp((opp.committed / Math.max(1e-9, kind.amount + (ctx.heroBet || 0)) - 0.1) / 0.15, 0, 1);
      // Raisers facing hero's re-raise to 30bb or less (input.pfRaisedRead): their own read. In the logs, the first time a
      // raiser faces a re-raise in a hand (45 spots), they fold 3% below 35bb (n 39) and call or re-raise about half each
      // (min-raise wars). The reads' foldTo3bet / fourBet (home prior 13% / 50%) carry that; the rule below had them
      // folding 30-45% and re-raising about 12%. Bigger re-raises keep the rule below: letting the read fade with the size
      // all the way down (to 22% at 50bb+) had the preflop solver open 95% of hands and 4-bet bluff to 35bb+ against bots
      // that never adapt.
      // input.pfRaisedReadBB (v1.8.17; PF_RAISED_READ_BB, 30 = the step at 30bb) above 30 fades the read into the rule
      // below from 30bb, gone at that raise-to. The step moves 4-bet EVs by up to 8bb a chip either side of
      // it (multiway AKo on 1 Nov: a re-raise to 29.5bb +55.6, to 30.5bb +38.7 chips, as the raiser went from continuing
      // 93% / re-raising 36% to 72% / 11%). Friends continued against all 5 re-raises to 30-45bb (2 re-raised) and folded
      // to 7 of 9 above 45bb. With 45, 22 of 1,017 logged decisions change, all preflop and nearly all near-ties among open
      // sizes (through the solver's 4-bets deeper in the tree). Simulator, live, v8 bots, 2,000 deals, 45 vs 30: 4-handed
      // +19.9 ± 15.5, 5-handed +0.8 ± 12.2 (pooled +8.1 ± 9.6); hands that first differ where hero faces a 3-bet +5.4 ± 2.2
      // (A's 4-bets to 50-80bb become 4-bets to 25-30bb or calls, mostly premium and strong hands). Neutral overall, so
      // it stays off: a gain that small can't clear the simulator's noise from hands that drift apart afterwards.
      let readR = null, wRead = 0;
      const raiseToBB = (kind.amount + (ctx.heroBet || 0)) / ctx.bigBlind;
      const readHi = ctx.raisedReadBB != null ? Math.max(30, +ctx.raisedReadBB) : PF_RAISED_READ_BB;
      // Re-raisers (their own raise was a re-raise: '3bet', '4bet', '5bet') facing a re-raise above the step keep the
      // read too (input.pfReraiserRead, v1.8.49; false is the v1.8.48 rule): the 30bb cliff is the logs' answer of
      // players who opened, not of players who 3-bet. All logs to 27 Nov, the first time a preflop raiser faces a
      // re-raise: openers facing 45bb+ fold 8 of 11, re-raisers facing 30bb+ fold 1 of 9 (Mark 0 of 4: 35, 40, 78 and
      // 75.5bb; Dew345 0 of 2 at 131 and 184bb; Jagger 0 of 1 at 117bb), where the rule below had them folding about 60%.
      const reraiserBig = !!ctx.reraiserRead && raised && /^\dbet$/.test(opp.actions.pre || '') && ctx.raisedRead && s.foldTo3bet != null && !(raiseToBB < readHi + 1e-9);
      if (raised && ctx.raisedRead && s.foldTo3bet != null && raiseToBB < readHi + 1e-9) {
        const cont = clamp(1 - s.foldTo3bet, 0.03, 0.97);
        readR = { cont, nut: 0.965, reraise: Math.min(cont, s.fourBet != null ? s.fourBet : 0.45) };
        wRead = raiseToBB <= 30 + 1e-9 || readHi <= 30 ? 1 : clamp((readHi - raiseToBB) / (readHi - 30), 0, 1);
        if (wRead >= 1) return readR;
      }
      const withRead = (r) => (readR && wRead > 0 ? { cont: wRead * readR.cont + (1 - wRead) * r.cont, nut: r.nut, reraise: wRead * readR.reraise + (1 - wRead) * r.reraise } : r);
      // A player with a third or more of their stack already in continues (input.pfCommitCall: false for the old rule):
      // raisers since v1.8.15, callers since v1.8.16. On #390 Jagger had raised to 131bb of 255bb and needed 24% to call
      // hero's shove, and the rule below had him folding 23%; on 1 Nov he had called Dew666's 32bb open with 92bb (a
      // third in) and was read folding 56-73% to hero's re-raise, then called it with Q5o. Friends with a third or more
      // of their stack in called all 3 such logged spots. Raisers change no logged decision on their own (the #390 shove
      // 65 -> 53bb); callers change one (that 1 Nov AJo: raise to 128bb, tied with the shove -> all-in +46bb vs +29bb).
      // Since v1.8.18 the rule ramps in from a fifth of the stack in (PF_COMMIT_RAMP; input.pfCommitRamp: false for the
      // old step at a third): the step moved a logged re-raise's EV by 14.6bb for one chip (leak hunt, 5 Nov). Friends
      // with 15-20% in continued 1 of 3 times, 20-33% 1 of 1, a third or more 3 of 3.
      let commitW = 0;
      if (ctx.pfCommitCall !== false && opp.committed != null && opp.behind != null && opp.committed + opp.behind > 0) {
        const c = opp.committed / (opp.committed + opp.behind);
        const lo = ctx.pfCommitRamp === false ? 1 / 3 : PF_COMMIT_RAMP[0], hi = PF_COMMIT_RAMP[1];
        commitW = c >= hi - 1e-12 ? 1 : lo < hi && c > lo ? (c - lo) / (hi - lo) : 0;
      }
      if (reraiserBig) {
        const cont = clamp(1 - s.foldTo3bet, 0.03, 0.97), c = cont + commitW * Math.max(0, 0.97 - cont);
        return { cont: c, nut: 0.965, reraise: Math.min(c, s.fourBet != null ? s.fourBet : 0.45) };
      }
      if (commitW >= 1) return withRead({ cont: 0.97, nut: 0.965, reraise: 0.11 });
      // Callers (mostly limpers) continue at their learned rate against a raise.
      const base = raised ? 0.55 : s.limpFold != null ? clamp(1 - s.limpFold, 0.15, 0.85) : 0.5;
      // Shares of the range they already continued with: limpers and raisers are part-committed.
      const fadeC = fade + (1 - fade) * inW;
      const floor = Math.max(big * fadeC * (raised ? clamp(2 * callBig, 0.35, 0.75) : clamp(1.5 * callBig, 0.25, 0.6)), 0.75 * inW);
      let cont0 = clamp(Math.max(base * (mdf / 0.5), floor), 0.03, 0.97), rr0 = 0.2 * base;
      // Limpers facing the first raise by its size (input.pfLimpCurve, PF_LIMP_CURVE; see there): the fitted curve
      // replaces base x mdf / 0.5, which had them folding 33-54% to raises of 2.5-5bb where they fold 11-34%.
      if (!raised && ctx.pfLimpCurve && kind.openTo > 0) {
        const f = limpCurveFold(kind.openTo / Math.max(1e-9, ctx.bigBlind), s.limpFold, ctx.pfLimpCurve);
        cont0 = clamp(Math.max((1 - f) * fade, floor), 0.03, 0.97);
        rr0 = (ctx.pfLimpCurve.rr != null ? ctx.pfLimpCurve.rr : PF_LIMP_CURVE.rr) * cont0;
      }
      if (commitW > 0) return withRead({ cont: Math.max(cont0, cont0 + commitW * (0.97 - cont0)), nut: 0.965, reraise: rr0 + commitW * (0.11 - rr0) });
      return withRead({ cont: cont0, nut: 0.965, reraise: rr0 });
    }
    const f = 1 / Math.max(0.05, mdf) - 1;
    let fold = foldAtSize(s, f, ctx.street);
    // A bettor who gets raised folds less than their fold-to-bet curve: in the logs 6 of 19 (32%), where
    // x0.75 said about 45-50% at the usual raise sizes (0.55: simulator +22.6 +- 20.6 4-handed, +11.7 +- 18.6
    // heads-up against 0.75).
    // A raiser facing hero's re-raise (v1.8.10, input.reraiseRaiserFold, false for the old rule): friends folded 0 of 9
    // times in all logs (read 32%; re-raised 2), so fold x 0.25 and no value-share cap. The bettor rule below had them
    // folding about 35% (1 - value share - 0.1): on 2 Nov the solver re-raised king-high into meww's flop raise.
    const rrRaiser = kind.raiseOverRaiser && ctx.reraiseRaiserFold !== false;
    if (rrRaiser) fold *= ctx.reraiseRaiserFold != null ? +ctx.reraiseRaiserFold : 0.25;
    else if (kind.raiseOverAggressor) fold *= ctx.raiseAggFold != null ? ctx.raiseAggFold : 0.55;
    let cont = 1 - fold;
    if (kind.raiseOverAggressor && !rrRaiser) cont = Math.min(cont, valueShare(s) + (ctx.street < 5 ? 0.1 : 0));
    // A player who bet and got raised re-raises more often than one facing a first bet (logs:
    // 3 of 11 flop bettors and 4 of 22 overall re-raised, against about 8% facing a first bet).
    const rrScale = kind.raiseOverAggressor && ctx.rrAgg != null ? ctx.rrAgg : 1;
    return {
      cont: clamp(cont, 0.03, 0.97),
      nut: clamp(0.86 + 0.08 * (1 - mdf), 0.86, 0.95) - (kind.raiseOverAggressor ? 0.02 : 0),
      reraise: clamp(streetStats(s, ctx.street).raiseFreq * rrScale, 0.02, 0.3 * rrScale),
    };
  }

  // ---------- Lookahead over the streets still to come ----------
  // Strength (percentile against every hand) of each combo on boards that are not out
  // yet, computed the first time a runout is needed. On the flop, a turn card's value is
  // the hand's average river percentile over every river, so draws count.
  function makeRunouts(board) {
    // Cached by card (key as below), in arrays: lookups are on the Monte Carlo's hot path.
    const rivers = new Array(52 * 52), turns = new Array(52);
    const buf = new Int32Array(7);
    // strengthOn's scratch: per entry (a rank pair whose holes all score the same, or one hole
    // scored on its own: 169 + combo) its score, live holes and percentile.
    const dead = new Uint8Array(52), entOf = new Int16Array(NUM_COMBOS), live = new Int16Array(NUM_COMBOS);
    const eScore = new Int32Array(169 + NUM_COMBOS), eCnt = new Int32Array(169 + NUM_COMBOS), eP = new Float64Array(169 + NUM_COMBOS);
    const eList = new Int32Array(169 + NUM_COMBOS), eKeys = new Float64Array(169 + NUM_COMBOS);
    // Each live hole's percentile among the live holes by score, ties sharing the middle: what
    // percentiles() gives, worked out per distinct score (most holes score as their rank pair).
    function strengthOn(b) {
      dead.fill(0);
      for (const c of b) dead[c] = 1;
      for (let i = 0; i < 5; i++) buf[i] = b[i];
      setBoard(buf, 5);
      eCnt.fill(0, 0, 169);
      let count = 0, ne = 0;
      for (let k = 0; k < NUM_COMBOS; k++) {
        const a = COMBO_HI[k], c = COMBO_LO[k];
        if (dead[a] || dead[c]) continue;
        let e = holeKey(a, c);
        if (e < 0) { e = 169 + k; eScore[e] = scoreHole(a, c); eCnt[e] = 1; eList[ne++] = e; }
        else if (eCnt[e]++ === 0) { eScore[e] = scoreHole(a, c); eList[ne++] = e; }
        entOf[count] = e; live[count++] = k;
      }
      // Entries in score order (scores are below 2^24, entries below 2048).
      for (let j = 0; j < ne; j++) eKeys[j] = eScore[eList[j]] * 2048 + eList[j];
      const sorted = eKeys.subarray(0, ne).sort();
      const denom = Math.max(1, count - 1);
      let i = 0, j = 0;
      while (j < ne) {
        const s = eScore[sorted[j] % 2048];
        let c = 0, j2 = j;
        while (j2 < ne && eScore[sorted[j2] % 2048] === s) { c += eCnt[sorted[j2] % 2048]; j2++; }
        const p = (i + (c - 1) / 2) / denom;
        for (let x = j; x < j2; x++) eP[sorted[x] % 2048] = p;
        i += c;
        j = j2;
      }
      const out = newTable();
      for (let x = 0; x < count; x++) out[live[x]] = eP[entOf[x]];
      return out;
    }
    // Tables (-1 for dead holes) come out of chunks of 64: one allocation instead of one per table.
    let chunk = null, chunkAt = 64;
    function newTable() {
      if (chunkAt === 64) { chunk = new Float32Array(64 * NUM_COMBOS).fill(-1); chunkAt = 0; }
      return chunk.subarray(NUM_COMBOS * chunkAt, NUM_COMBOS * ++chunkAt);
    }
    // River strengths for a 4-card board plus x (y < 0), or a flop plus x and y.
    function river(x, y) {
      const key = y < 0 ? x : Math.min(x, y) * 52 + Math.max(x, y);
      let a = rivers[key];
      if (!a) {
        a = strengthOn(y < 0 ? board.concat([x]) : board.concat([x, y]));
        rivers[key] = a;
      }
      return a;
    }
    function turn(t) {
      let a = turns[t];
      if (a) return a;
      const sum = new Float64Array(NUM_COMBOS), cnt = new Uint8Array(NUM_COMBOS);
      for (let r = 0; r < 52; r++) {
        if (r === t || board.includes(r)) continue;
        const R = river(t, r);
        for (let k = 0; k < NUM_COMBOS; k++) if (R[k] >= 0) { sum[k] += R[k]; cnt[k]++; }
      }
      a = new Float32Array(NUM_COMBOS).fill(-1);
      for (let k = 0; k < NUM_COMBOS; k++) if (cnt[k]) a[k] = sum[k] / cnt[k];
      turns[t] = a;
      return a;
    }
    return { river, turn };
  }

  function lowerBound(xs, v) {
    let lo = 0, hi = xs.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  }
  // lowerBound with a guide table from lbGuide: guide[j] = lowerBound(xs, j / LB_G). For
  // 0 <= v < 1, v * LB_G is exact (LB_G is a power of 2), so j / LB_G <= v < (j + 1) / LB_G and the
  // answer lies in [guide[j], guide[j + 1]]: the index the full search returns, found sooner.
  const LB_G = 512;
  function lbGuide(xs) {
    const n = xs.length, g = new Int32Array(LB_G + 1);
    for (let j = 0, i = 0; j <= LB_G; j++) {
      const v = j / LB_G;
      while (i < n && xs[i] < v) i++;
      g[j] = i;
    }
    return g;
  }
  function lowerBoundG(xs, g, v) {
    const t = v * LB_G;
    if (!(t >= 0 && t < LB_G)) return lowerBound(xs, v);
    let lo = g[t | 0], hi = g[(t | 0) + 1];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (xs[mid] < v) lo = mid + 1; else hi = mid;
    }
    return lo;
  }

  const HERO_BET = 0.66;
  // What an opponent did on a street of the lookahead (makePlan's line masks, 2 bits per street).
  const LINE_CALL = 1, LINE_CHECK = 2, LINE_BET = 3;
  const lineAt = (m, s, kind) => (m & ~(3 << (2 * (s - 3)))) | (kind << (2 * (s - 3)));
  const LINE_SOFT = 0.5;
  // Fold odds of players still to act once someone has called (see sc.oppAfter).
  const OVERCALL_FOLD = 1.3;
  // Hero's story recentred heads-up (v1.8.34, input.storyCentre: false is the old rule, a number sets the centre): the
  // story shift (createAnalysis, `credibility`) compares hero's range on his line with all hands, so nearly every line
  // looks strong and the shift averaged +0.05 on hero's heads-up bets after the flop. Clean full log (31 Oct - 6 Nov,
  // 465 first answers to hero's heads-up bets, frozen captures, re-solved on main): predicted all-fold 0.414, actual
  // 0.342 (z -3.2; Mark 0.395 vs 0.314, n 315; everyone else 0.452 vs 0.400, n 150); without the shift 0.362 (Mark
  // 0.344, the rest 0.399). The shift's ups and downs still predict (log-odds slope 2.5 +- 0.8 on top of the read, 1 as
  // built): with hero's line in the bottom third answers folded 0.28 against 0.42 predicted. Log-likelihood: as built
  // -295.5, no shift -294.1, recentred by 0.05 -292.4; split in time halves, a centre fitted on one half (0.055, 0.090)
  // scores +1.5 / +1.1 nats over the old rule on the other. Multiway bets keep the old shift: MW_BET_FOLD was fitted on
  // top of it.
  const STORY_CENTRE = 0.05;
  // Side pots: all-in players don't answer bets (v1.8.66, input.sidePotHU: false is the v1.8.65 rule): after the flop, a player
  // all-in (nothing behind) can't fold, call or raise, so the Monte Carlo's answer order (decide()) no longer counts them
  // as someone who stayed. With one player left who can act (a side pot), that player answers hero's bet with the
  // heads-up read (sc.oppHU), the story shift recentred as heads-up (STORY_CENTRE) and no MW_BET_SLOPE; before, the
  // all-in made it an answer after a call (multiway read, fold odds x OVERCALL_FOLD). MW_BET_SLOPE counts only players
  // who can act. All logs to 10 Dec (4,872 first answers to bets after the flop, reads from earlier hands; side pots
  // n 25, folded 0.440): heads-up read 0.473 (log-likelihood -14.7), multiway read 0.471 (-15.6), multiway x1.3 0.526
  // (-16.0); hero's bets there (n 8) folded 0.375, read 0.510 / 0.559. 10 Dec #114 is one of them.
  // Heads-up tables preflop (v1.8.35, input.pfHeadsUp: false is the old rule): when the hand was dealt to two players
  // (input.seats), players yet to act keep their read untilted (pendingTilt false) and a limper facing hero's raise
  // answers from the size curve (PF_LIMP_CURVE), unless input.pendingTilt / input.pfLimpCurve say otherwise. Clean full
  // log (31 Oct - 6 Nov, frozen captures, re-solved on main), hero's preflop raises with one opponent left: on two-player
  // tables (n 229, Mark 215) the predicted all-fold at hero's size was 0.639 against 0.380 done (log-likelihood -176.1),
  // both switches 0.449 (-139.1; opens 0.715 -> 0.550, actual 0.477, n 151; raises over a limp 0.499 -> 0.251, actual
  // 0.200, n 75; the other players' 14 spots -13.1 -> -9.8); on 3+ handed tables with one opponent left (n 53) 0.542 ->
  // 0.402, actual 0.472 (-37.6 -> -35.2; raises over a limp there 0.499 -> 0.304, actual 0.500, n 26). Both switches lost
  // in 4-handed simulator runs (CLAUDE.md), so they stay off on bigger tables.
  // Extra strength tilt on opponents' ranges in hero's pots after the flop, ramped in from `from` to `to` bb of pot
  // (createAnalysis, input.heroPotTilt). With `learn`, `tilt` is the prior of a tilt learned from the table's own
  // shows (heroPotLearned, input.heroPotShows), held there by `k` pseudo-counts, never below `min`: a tilt under 0
  // (hero's pots weaker than the rest) has no support in the logs and came only from a few shows on the bots.
  // The prior is 0, so there is no tilt until the table's shows ask for one: on the friends' logs it reaches 0.22
  // after 200 hands and 0.3 from 250 (13 shows in hero's pots). A prior of 0.3 cost -5 +- 4 bb/100 on bots that
  // don't trap (18 runs) and -20 +- 8 on bots that tighten up in hero's big pots (4 runs); 0 is neutral on both.
  // `street`: the first street it applies on, as a board size (3 flop, 4 turn and river only; that was no better).
  // Per player since v1.8.32 (`own`, heroPotOwn): the table's learned tilt is each player's starting point, and their own
  // shows in hero's pots move it, shrunk to it by `own` pseudo-shows (0: the table's tilt for everyone, as before).
  // Clean full log (31 Oct - 6 Nov, 68 such shows, each scored at the tilt from earlier shows only): no tilt 37.67 nats,
  // the table's tilt 37.25, per player own 5 / 15 / 30 / 60: 39.22 / 39.20 / 38.95 / 38.24. The table's tilt fell from
  // 0.29 (3 Nov) to 0-0.15 (5-6 Nov) as MarkMaodjaoj's shows came in (his own about 0); others' stay near 0.15-0.3.
  const HERO_POT_TILT = { tilt: 0, flopAgg: 0, from: 10, to: 25, learn: true, k: 15, kBase: 10, min: 0, street: 3, own: 15 };
  // River overbets read stronger (v1.8.14, input.overbetTilt): a river bet or raise of `size` x the pot or more (the
  // tracker caps sizes at 3, so 3 means 300% or more) gets an extra strength tilt (buildRange's bias). In the logs
  // (31 Oct - 4 Nov) the 9 shown river bets and raises of 3x pot or more sat at 0.68 of the read's range (0.5 = on
  // target): 7 were two pair or better (quads, full houses, a set of aces, straights), one top pair, one bluff; best
  // tilt 0.3 (+1.85 nats over none). Flop and turn overbets of 3x+ were on target (0.56, n 10, best tilt 0), and so
  // were 1.5-3x bets (0.42, n 20). On 4 Nov (#382) Q7 made sevens and fives on Jh 5s 7s 3d 5h and raised a 21x-pot
  // river bet (raise 79 vs call 53 chips): the read had 46% of that range as no pair and 37% as two pair, much of it
  // weaker than hero's, calling the raise. He had trips. With the tilt it calls (call 24, raise -6).
  const OVERBET_TILT = { tilt: 0.3, size: 2.99, street: 5 };
  // River raises read stronger (input.riverRaiseTilt: false turns it off, a number sets the tilt): a river raise of any
  // size (raise, check-raise, a re-raise) adds this strength tilt to the raiser's range, like OVERBET_TILT (the larger
  // of the two applies; neither stacks on the hero-pot tilt). Shows (31 Oct - 4 Nov, reads from earlier hands, the
  // leak hunt's rbl.js): the 21 shown river raises sat at 0.69 of the read's range for plain raises (n 17) and 0.64
  // for raises under 3x the pot (n 19); log-likelihood of the 21 by tilt 0 / 0.15 / 0.3 / 0.5: 20.4 / 23.1 / 23.5 /
  // 21.2 nats over a random guess. River bets fit best with no tilt (n 220). The read keeps a quarter of the range
  // noise on turn and river raises already; 8 of 10 shown river raises were strong in the older logs.
  // Per player since v1.8.32 (riverRaiseLearned; `{ learn: false }` is the flat rule): 0.3 is the table's number, the
  // player's own shown river raises move it, shrunk to it by k pseudo-shows, never below `min`. All logs to 6 Nov
  // afternoon (33 shown river raises, 17 players, each scored at the tilt from the player's earlier raises only): no tilt
  // 31.53 nats, flat 0.3 33.24, per player k 5 / 15 / 30: 34.68 / 34.07 / 33.69 (MarkMaodjaoj's three on 6 Nov sat at
  // 0.48, 0.40 and 0.20 of the tilted read; his seven before at 0.71). Overbets stay flat: 13 shows, per player ties.
  const RIVER_RAISE_TILT = { tilt: 0.3, street: 5, learn: true, k: 15, min: 0, max: 0.75 };
  // Bets into hero's river check read stronger (v1.8.28, CHECK_BET_TILT; input.checkBetTilt: false turns it off, a number
  // sets the tilt): facing a river bet after hero checked the river, the bettor's range gets this strength tilt, like
  // RIVER_RAISE_TILT (the larger applies; neither stacks on the hero-pot tilt). Leak hunt, 6 Nov: shown river bets after
  // hero's check sat at 0.63 of the read's range (n 28, best tilt 0.2), after a friend's check 0.51 (n 33); hero's
  // heads-up river check-calls won 0 of 11 at a predicted equity of 0.36.
  // Per player since v1.8.29 (checkBetLearned): 0.2 was the table's number (0.3 since v1.8.36), each player's own shown river bets after
  // hero's check (shows with `hck`, scoreShow's TILTS log-likelihoods) move it, shrunk to it by k (about 6 shows' worth:
  // the 28 shows' curvature is about 2.6 nats a show per unit tilt squared); from `min` (bluffier than read) to `max`.
  // learn: false gives everyone the table's tilt.
  // Showdowns only since v1.8.36 (`sd`; `{ sd: false, tilt: 0.2 }` is the v1.8.35 rule): a bet nobody called is shown
  // only when the bettor chooses to, and friends show their bluffs after hero folds. All logs to 7 Nov (31 shown river
  // bets after hero's check, each scored at show time): the 21 that reached a showdown fit best at 0.30 (heads-up 9 and
  // multiway 12 both 0.30), the 10 shown after everyone folded at -0.15, all 31 together 0.15. Learning from every show
  // pulled each player's tilt toward their bragged bluffs, so the table's number is refitted on showdowns too (0.3).
  const CHECK_BET_TILT = { tilt: 0.3, street: 5, learn: true, k: 15, min: -0.3, max: 0.75, sd: true, tree: false };
  // Whether a show reached a showdown (someone else still in when the cards were turned up, `show.sd`); shows saved
  // before v1.8.36 have no `sd` and count when hero was still in (`hp.in`, never set on a show after everyone folded).
  const shownAtShowdown = (s) => (s.sd != null ? !!s.sd : !!(s.hp && s.hp.in));
  // A player's shown river bets made after hero checked the river: their tilt log-likelihoods summed, and the tilt that
  // fits them on top of cfg.tilt's prior (cfg.k). Shows scored by another FIT_VERSION are left out. Returns { tilt, n }.
  // A player's own river-raise tilt (RIVER_RAISE_TILT): their shown river raises (any raise line), shrunk to cfg.tilt.
  function riverRaiseLearned(shows, cfg) {
    if (cfg.learn === false) return { tilt: cfg.tilt, n: 0 };
    let sum = null, n = 0;
    for (const s of shows || []) {
      const f = s && s.fit;
      if (!s || s.folded || !f || f.v !== FIT_VERSION || !Array.isArray(f.tl) || f.tl.length !== TILTS.length || !f.tl.every(Number.isFinite)) continue;
      if (STREET_ACTION_MAP[(s.actions && s.actions.river) || ''] !== 'raise') continue;
      sum = sum ? sum.map((x, i) => x + f.tl[i]) : f.tl.slice();
      n++;
    }
    if (!n) return { tilt: cfg.tilt, n: 0 };
    const x = tiltArgmax((t) => tiltLL(sum, t) - cfg.k * (t - cfg.tilt) * (t - cfg.tilt), cfg.min, cfg.max);
    return { tilt: Math.round(x * 1000) / 1000, n };
  }
  function checkBetLearned(shows, cfg) {
    if (cfg.learn === false) return { tilt: cfg.tilt, n: 0 };
    let sum = null, n = 0;
    for (const s of shows || []) {
      const f = s && s.fit;
      if (!s || !s.hck || s.folded || !f || f.v !== FIT_VERSION || !Array.isArray(f.tl) || f.tl.length !== TILTS.length || !f.tl.every(Number.isFinite)) continue;
      if (STREET_ACTION_MAP[(s.actions && s.actions.river) || ''] !== 'bet') continue;
      if (cfg.sd !== false && !shownAtShowdown(s)) continue;
      sum = sum ? sum.map((x, i) => x + f.tl[i]) : f.tl.slice();
      n++;
    }
    if (!n) return { tilt: cfg.tilt, n: 0 };
    const x = tiltArgmax((t) => tiltLL(sum, t) - cfg.k * (t - cfg.tilt) * (t - cfg.tilt), cfg.min, cfg.max);
    return { tilt: Math.round(x * 1000) / 1000, n };
  }

  // Ranges read stronger as a player puts more chips in (v1.8.40, CHIP_TILT; input.chipTilt: false is the v1.8.39 rule, a
  // number sets the slope, an object replaces fields). After the flop every opponent's range gets a strength tilt of
  // slope x ln(chips in / `from`) once they have more than `from` big blinds in the pot (buildRange's bias), in place of
  // the three narrow tilts it covers (hero-pot, river overbets, river raises), which stay as they were with chipTilt
  // false. The check-bet tilt (bets into hero's river check, CHECK_BET_TILT) stays and adds to it: on the 25 such shows
  // that reached a showdown chips alone score +0.5 nats over the learned tilt, chips plus the check-bet tilt +3.0 (the
  // 10 shown after everyone folded, which players pick, go the other way, as when CHECK_BET_TILT went to showdowns). Audit 10 Nov (finding 2): strong hands came back short in big pots, and shown
  // hands sit higher in the read's range the more their player had put in (0.41-0.48 under 7bb, 0.64-0.66 at 50bb+),
  // with hero in the pot and without, in both halves of the logs. All 778 scored shows to 10 Nov (each at the read and
  // shows from earlier hands; scripts/2026-11-10-session/chipfit*.js): log-likelihood over a random guess with the
  // learned tilt only 296.2, with today's narrow tilts 305.2, with this (slope 0.14 from 15bb) 316.3. Out of sample, a
  // slope fitted on the first half of the shows (0.10) scores the second half 13.2 nats better than the narrow tilts;
  // the narrow tilts were fitted on the first half and win it by 4.5. Every player with many shows has about the group's
  // slope (Mark 0.14 over 274 shows, Dew666 0.11, Jagger 0.14, mkorn777 0.12, mewnow 0.12), so per player (`own`
  // pseudo-weight on the player's offset from the group's slope, from their own shows) it moves little; a weaker shrink
  // scored worse out of sample (own 30 / 100 / 300 / 1000: -6.2 / -3.0 / -1.5 / -0.6 nats against the group's slope).
  // Adding the narrow tilts back on top, or taking the larger of the two, scored worse (the chips term already covers the
  // big-pot lines they were fitted on). Preflop is unchanged (street 3+).
  const CHIP_TILT = { slope: 0.14, from: 15, own: 300, street: 3, sd: true };
  const chipGain = (put, cfg) => (put > cfg.from ? Math.log(put / cfg.from) : 0);
  // A player's own chips-in slope: the group's slope moved by their own shows that reached a showdown with 15bb+ in
  // (scoreShow's TILTS log-likelihoods at their learned tilt for that kind of line, plus slope x chipGain of the big
  // blinds they had put in), shrunk to the group's by cfg.own (300: about the weight of 100 such shows, so a player with
  // few big-pot showdowns reads at about the group's slope and one with hundreds at their own). Out of sample a lighter
  // shrink did worse (players don't differ much yet), so the shrink is heavy; the read is still per player.
  function chipSlope(shows, stats, cfg) {
    if (!(cfg.own > 0)) return { slope: cfg.slope, n: 0 };
    const obs = [];
    for (const s of shows || []) {
      const f = s && s.fit;
      if (!s || s.folded || !s.hp || !(s.hp.put > cfg.from) || !f || f.v !== FIT_VERSION || !Array.isArray(f.tl) || f.tl.length !== TILTS.length || !f.tl.every(Number.isFinite)) continue;
      if (s.actions && Object.values(s.actions).includes('fold')) continue;
      // Showdowns only (cfg.sd): a hand shown after everyone folded is the player's pick (strong hands in big pots, mostly).
      if (cfg.sd !== false && !shownAtShowdown(s)) continue;
      const base = f.agg ? stats.tiltAgg : stats.tiltPas;
      obs.push({ tl: f.tl, b: base != null ? base : 0, g: chipGain(s.hp.put, cfg) });
    }
    if (!obs.length) return { slope: cfg.slope, n: 0 };
    const u = tiltArgmax((u) => obs.reduce((a, o) => a + tiltLL(o.tl, o.b + (cfg.slope + u) * o.g), 0) - cfg.own * u * u, -0.3, 0.3);
    return { slope: Math.round(Math.max(0, cfg.slope + u) * 1000) / 1000, n: obs.length };
  }

  // Huge preflop raises that keep chips behind read tight (v1.8.15, input.bigRaiseRange: false turns it off, a number
  // sets the width): an open or isolation raise to 30bb or more with at least a quarter of the raise-to still behind is
  // read as the player's top 12% of hands (or their raising range, if narrower), whatever their usual opening range.
  // Friends' shown preflop raises of 30bb+ (31 Oct - 4 Nov): the 9 all-ins were wide (Q2o, T9o, J8o, A2o...; best fit
  // top 45%), the 5 that kept chips behind were KTo, A9s, AA, AQs and KK (best fit top 12%; 2 opens, 3 re-raises, which
  // read narrow already). Jagger raised to 50bb+ in about 2.5% of his hands. On 4 Nov's #390 (A9s in the big blind
  // against his 131bb open, half his stack) the size-blind read gave A9s 60% and the advice shoved; he had KK. With
  // this it folds. Replaying every logged decision (1,018, reads rebuilt from the exports) it changes two others: 2 Nov's
  // A4o against his 102bb open (shove -> fold) and 1 Nov's AJo against Dew666's 32bb open (shove -> raise, a tie). The
  // friend bots never raise that big with chips behind, so the simulator can't judge it; Marwin chose it on the logs.
  const BIG_RAISE_RANGE = { width: 0.12, toBB: 30, behind: 0.25 };
  // All-in preflop re-raises read wide (v1.8.17, SHOVE_RANGE; input.shoveRange: false turns it off, a number sets the share
  // of the player's VPIP): a 3-bet, 4-bet or 5-bet that leaves under a tenth of the raise-to behind is read as the narrow
  // re-raise range plus the top `vpip` x VPIP of hands (at least `min`). Friends' shown all-in re-raises (31 Oct - 4 Nov,
  // reads from earlier hands): Jagger Q6o (25bb), Dew666 J8o (39bb) and T9o (17.5bb), etestraight A2s (36.5bb),
  // jamaleatkid ATo (50bb), each at about the 0.04-0.06 quantile of the re-raise read; log-likelihood against a random
  // guess -7.1 nats over the five, +1.8 at 0.7 x VPIP (the best of 0.3-1.5). Hero calls those shoves with the read's
  // equity: heads-up after a late open, with a 0.65-VPIP player shoving from the big blind, the narrow read cost about
  // 1.0 / 1.6 / 2.1 / 3.2 / 4.8bb a shove faced at 15 / 25 / 40 / 60 / 100bb (folds that should call). It changes none of
  // the 7 logged hero decisions facing an all-in re-raise. The friend bots re-raise by hand strength, so the simulator
  // would score their shoves as tight as the old read.
  const SHOVE_RANGE = { behind: 0.1, vpip: 0.7, min: 0.15 };
  // Deep all-in re-raises read tight (v1.8.23, DEEP_SHOVE; on since v1.8.27, per player: input.deepShove false turns it
  // off, an object replaces the numbers, { prior: 1 } reads every player's deep shoves tight, { low: false } learns and
  // applies only past `from` as before v1.8.30). An all-in 3-bet, 4-bet or 5-bet (as for SHOVE_RANGE) moves linearly from the usual read at
  // `from` big blinds deep to the part of it inside the top `width` of hands at `to` (depth: the raise-to, capped by
  // the biggest stack still in that could call it). SHOVE_RANGE was fitted on shoves of 17.5-50bb. On 5 Nov evening
  // MarkMaodjaoj (MarkMaxMoney's account) shoved 130-692bb deep; his shown deep shoves were AKs, JJ and AJs (and KQo
  // opening 81bb), all top-11% hands, while the read gave A2o 0.52, Q7o 0.51, 77 0.65 and A9o 0.60 against them, each
  // hand's equity against a random one (the advice called his 513bb 4-bet shove with 77; he had JJ). All logs to 5 Nov,
  // shown preflop all-ins by depth: under 40bb mean place in a preflop ranking top 32% (6 shows), 40-100bb 21% (7),
  // 100bb+ 8% (4, three of them Mark's).
  // Per player since v1.8.27 (deepShoveTrust): the tight read applies by how much that player's own shown all-in
  // re-raises fit it, from a prior of `prior`. Against the friend bots, who jam wide hands at 150bb now and then, the
  // v1.8.23 version (prior 1, everyone tight) lost (4-handed, see CLAUDE.md), as the logs say for most friends.
  // Prior 0.3 (live budget, v12r regulars, 1,000 deals each): against a bot that shoves deep only with the top 8%
  // heads-up +41.5 ± 14.0 and +18.2 ± 9.7, 3-handed +52.7 ± 21.7; against one that bluffs half its deep shoves -0.2 ± 0.5;
  // against the plain regulars heads-up 0 (every hand the same), 4-handed -0.1 ± 7.6. Prior 0.1 was safe but slow (+3.3,
  // -2.2, +17.7 against the tight shover).
  // From 20bb (v1.8.30, `low`; { low: false } is the v1.8.29 rule): shows from 20bb deep count, each against the fully
  // tight read, and a player whose trust is lifted above the prior by a share x of the way to 1 reads at least x of the
  // way tight at any depth from 20bb (deepShoveBlend). 6 Nov #21: Mark (trust 0.98 from AKs, JJ and AJs) re-raised
  // all-in to 47.5bb with AQo; the ramp gave the tight read an eighth, so QJo read 0.51 and called (real 0.27). Shown
  // all-in re-raises, all logs, each scored on the read from the player's earlier hands and shows: +1.84 nats over the
  // v1.8.29 rule (Mark's AQo 0.22 -> 2.00 nats over a random guess, Jagger's A2s +0.10 after his 25bb Q6o counted,
  // Dew666's AJo -0.04); a player with no shows reads exactly as before. Of the 14 logged decisions facing an all-in
  // re-raise only #21 changes (call -> fold, 0.51 -> 0.39).
  // By depth (`byDepth`, on since v1.9.5; { byDepth: false } is the rule by trust above, v1.9.4 bit for bit, and what `prior`, `from`,
  // `to` and `low` belong to; { byDepth: true } or an object, which replaces DEEP_SHOVE_DEPTH's numbers): in
  // place of the trust and the ramp, the share of the tight kind grows with the depth of the all-in, and every shown one
  // moves the player's own share at its own depth (deepShoveShare, deepShoveOwn). The 55 shown all-in re-raises to hand 4,425: the
  // usual read is right up to 45bb (29 of them), at 45-60bb it is half and half (8), and from 60bb on 15 of 18 were 88+, AJ+ or KQs
  // (Mark 8 of 9, the others 7 of 9). The trust counts every show from 20bb alike, so wide short ones had taken it to 0 for
  // Mark and others: their 100bb+ all-ins read as wide as 25bb ones, and a tight player's short ones as tight as his deep ones.
  // Against that rule, each hand scored before it counted: +8.7 +- 3.2 nats on the 21 shows since hand 2,500, +0.3 +- 4.1 on the 30 before.
  // Simulator (25 Dec, the bots' all-ins over a raise fitted to the logs, same reads, by Marwin's table sizes): +0.78 +- 0.16 bb/100 on v19r,
  // +0.86 +- 0.26 on v18r; -0.53 +- 0.20 against v19r's own all-ins, three times as many deep ones as the friends' and much lighter.
  const DEEP_SHOVE = { from: 40, to: 100, width: 0.08, prior: 0.3, low: 20, byDepth: true };
  const DEEP_SHOVE_DEPTH = { at: 55, k: 6, sd: 1.5, top: 0.9, topN: 5 };
  // Near-tie all-ins (v1.8.23, input.allinTie; on since v1.8.25, false turns it off): an all-in pick gives way to the
  // best option that isn't all-in when that one is within this many big blinds of it. 5 Nov evening #54: J7s shoved 73bb
  // over Mark's limp-re-raise at +2.26 chips, the call was +2.08 (bb 2 chips). Simulator, live budget, v12r regulars,
  // 1,000 deals each, on vs off: 4-handed 25bb +8.7 ± 5.0 and +21.8 ± 5.3, heads-up 25bb +10.6 ± 7.8, heads-up 150bb
  // +7.0 ± 9.2, 4-handed 150bb -10.7 ± 11.5 (pooled +11.7 ± 3.0; 25bb +14.1 ± 3.3, 150bb +0.1 ± 7.2).
  const ALLIN_TIE_BB = 1;
  // ... and a call, bet or raise that leaves less than this share of the pot it makes behind (once called by the deepest
  // player still in) counts as all-in there too (v1.8.49, input.allinTieLeft; false is the v1.8.48 rule, a number sets
  // the share): 27 Nov #66 swapped K9o's shove (+5.5) for a 4-bet leaving 28 chips behind into 302 (+5.4), and #68's
  // flop shove (+8.2) for a call leaving 4 chips into 72 (+7.5); both stack off just the same.
  const ALLIN_TIE_LEFT = 0.25;
  // ... but only for an all-in that puts at least the margin at risk (v1.8.62, input.allinTieRisk; false is the v1.8.61
  // rule): with less than the margin left to lose (a last chip or two), the fold or check was always within the margin, so
  // every such all-in was given up. All logs to 10 Dec: 9 times, 1.86bb in all (10 Dec #62: calling the last chip was
  // +0.45bb, the advice folded; #57 checked a 2-chip shove worth 0.31bb more). At risk = the chips the all-in adds, up to
  // what the deepest player still in can match.
  // Small-edge re-raises (input.pfReraiseEdge; off, 0): before the flop, with one friend left who made the only raise and hero yet to
  // put in more than a blind, a re-raise that isn't all-in has to beat the call by this many big blinds in the older solver's own
  // numbers; if it doesn't, hero calls. One way only: no new folds, no new or bigger raises, all-ins as they are. On Marwin's
  // real spots with other cards for him (24-25 Dec, 1,117 changed hands in 93 spots) the call was worth +0.95 +- 0.31bb more at 1.5.
  const PF_RERAISE_EDGE = 0;
  // Smaller opens at a table of two (input.pfOpenCap; false turns it off): { tag: { to, under } }, that tagged friend's own numbers. First in on
  // the button against them, with less than `under` of the pot (the chance the panel shows), an open to `to` big blinds or more becomes
  // the biggest raise below that on the menu. One way only: no new raise, none bigger, all-ins as they are. What hero wins after the
  // flop hardly grows with the pot there (about 3bb after a called open to 4 or to 6bb), where the older solver counts a share of it.
  // On Marwin's real spots with other cards for him (24-25 Dec) 4bb in place of 6bb with less than 0.64 was worth +0.83 +- 0.15bb and,
  // on the half nothing was picked from, +0.52 +- 0.14bb a hand against Tada; against everybody else nothing. In the simulator, 25 Dec:
  // +0.39 +- 0.10bb a changed hand on Tada's own bot, +0.50 +- 0.13bb once it folds after the flop as often as Tada did there.
  // With his betting by seat known (FRIEND_POLICY.seat, v1.9.7) hero earns more in the bigger pots, and little of that is left:
  // +0.08 +- 0.12bb on the same real spots, +0.10 +- 0.13 on his bot. Kept as not worse.
  const PF_OPEN_CAP = { tada: { to: 5, under: 0.64 } };
  // Raise-to (bb) where a raiser's own read of re-raises has faded into continueRule's old rule (see continueRule).
  const PF_RAISED_READ_BB = 30;
  // continueRule's committed-player rule (pfCommitCall) ramps in between these shares of the stack already in.
  const PF_COMMIT_RAMP = [0.2, 1 / 3];
  // Limpers facing the first raise (v1.8.24, off since v1.8.26; input.pfLimpCurve: true turns it on, an object replaces
  // fields):
  // logit(fold) = a + b1 x min(ln(R / ref), ln(hinge / ref)) + b2 x max(0, ln(R / hinge)) + s x (logit(limpFold) -
  // logit(s0)), R = the raise-to in bb, limpFold = the player's read (size-mixed). Above 30bb the cliff (bigFade)
  // scales the continue share, and the big-raise floor (callBig) still holds from 8bb. They re-raise rr x their
  // continue share. Fitted on every first raise a limper faced in the logs (31 Oct - 5 Nov, 335 up to 30bb, reads from
  // earlier hands): folds 11% at 3.5bb or less (n 90), 34% at 3.5-5bb (164), 52% at 5-8bb (60), re-raised 4.5% of
  // continues. The old rule (1 - limpFold) x mdf / 0.5 read 46-49% at every size; log-likelihood -222.5 (worse than a
  // constant, -214.1), the curve -180.1; held out on 5 Nov (fit before) -61.1 against -72.4. At hero's isolation raises
  // over one limper the solver's predicted all-fold goes 42% -> 26%, actual 26% (n 134; 3.5-5bb raises 50% -> 26%, actual
  // 21%). Simulator, v12r regulars, live budget, 1,000 deals each, on vs off: heads-up +15.8 ± 22.5, 3-handed
  // +31.1 ± 25.3, 4-handed +14.0 ± 20.8 (pooled +19.2 ± 13.1). Confirmation runs on v1.8.24: 5-handed +23.2 ± 19.7,
  // 4-handed -45.5 ± 22.9 (button -37.7 ± 12.5, medium hands -45.2 ± 13.7); all five pooled +8.2 ± 9.8, so it is off.
  const PF_LIMP_CURVE = { a: -0.7, b1: 3.0, ref: 4, hinge: 6, b2: 0.3, s: 0.89, s0: 0.52, rr: 0.045 };
  function limpCurveFold(R, limpFold, opt) {
    const C = opt && typeof opt === 'object' ? Object.assign({}, PF_LIMP_CURVE, opt) : PF_LIMP_CURVE;
    const lg = (p) => Math.log(p / (1 - p));
    const l = Math.log(Math.max(0.5, R) / C.ref), h = Math.log(C.hinge / C.ref);
    const lf = limpFold != null ? clamp(limpFold, 0.05, 0.95) : C.s0;
    const z = C.a + C.b1 * Math.min(l, h) + C.b2 * Math.max(0, l - h) + C.s * (lg(lf) - lg(C.s0));
    return 1 / (1 + Math.exp(-z));
  }
  // River bettors facing hero's raise fold at least this share of their betting range (riverSolve; off: input.riverRaiseFold
  // true turns it on, a number sets the share). The read's rule folds only the bluffs, 0.9 x (1 - value share), 25-35%.
  // In the logs (31 Oct - 4 Nov) river bettors who got raised folded 14 of 28 (raised by hero 4 of 7, by a friend 10 of
  // 21, one re-raise), where flop and turn bettors folded 3 of 38 and 3 of 17. The v7 friend bots fold 32 of 46
  // and re-raise 10. Against them hero's river raises (eq 0.55-0.8) were valued 10.3 bb over calling and brought
  // -3.8 ± 9.6 (test/sim/river-check.js). Off: it changes none of the 54 logged river decisions facing a bet, and the
  // simulator (live budget, v7 bots, on vs off) was flat: 4-handed -4.9 ± 15.3 and +5.5 ± 15.6, 5-handed +2.6 ± 8.6,
  // heads-up -11.9 ± 17.3; the raises it turns into calls, valued on the bots' real hands, +1.1 ± 3.2 bb/100.
  const RIVER_RAISE_FOLD = 0.5;
  // Made hands call hero's river bets (input.riverMadeCall: false turns it off, a number sets the strength): facing a
  // bet from hero on the river, a hand that beats at least this share of all hands on the board continues, whatever its
  // place in the read's range. Friends' river folds against each other follow the read (heads-up n 154, predicted .47,
  // folded .46; where the read needs made hands to fold, .57 vs .64), but against hero they fold by absolute strength:
  // heads-up n 30, read .51 vs .47 overall, .57 vs .29 where made hands had to fold (n 17), .44 vs .69 where folding the
  // weak hands was enough (n 13); size does not move them (under 45% pot .54, 45-85% .43, 85%+ .40; read .37/.54/.67).
  // Every heads-up caller shown had a hand beating 59%+ of all hands (second pair or better). Fit on those 30: the read's
  // rule AIC 43.5, the read with this floor at 0.55-0.6 31.7, folding exactly the hands under 0.55 26.8.
  const RIVER_MADE_CALL = 0.55;
  // Hero's river value bets read without that floor (RIVER_VALUE; off: it lost in the simulator, below. input.riverValue
  // true turns it on, an object turns it on and replaces fields, false is the rule before). At a heads-up river decision
  // with nothing to call, where the river solver decides, the answer to hero's bet is each player's own read (foldAtSize
  // at that size, their range's ranking) without RIVER_MADE_CALL's floor, as Mark mode part 1 does for Mark, but only
  // with a hand that beats `guard` or more of their range on this board (rangeShare): behind it the advice is main's,
  // bit for bit, so it adds no river bluffs (Marwin, 3 Dec). The floor is a rule for the whole table on top of each
  // player's read; it was fitted on answers to hero's bets of every strength, and it fits his bluffs (friends call them
  // with made hands) but not his value bets. Logs (31 Oct - 10 Dec, frozen captures, the read's range at each of hero's
  // 144 heads-up river bets with nothing to call where his hand beat half or more of it, scripts/2026-12-10-turnriver/
  // river/): folded 0.44, read 0.32 with the floor and 0.40 without; +6.8 +- 4.4 nats without (Mark +5.0, n 78; the
  // rest +1.8, n 66; from 21 Nov +9.2, n 75). Each player's own answers on top (a floor weight or a cut shift of their
  // own, from earlier days) scored no better out of time (+6.0 to +6.6), so the player's read is what moves it.
  // `turn` (off; { turn: true }) does the same in the heads-up turn solver's river subgames: on each river card where
  // hero's own hand beats `guard` or more of the opponent's reach at hero's river bet, that answer is read without the
  // floor, so the turn values the river as the river solver will play it.
  // Simulator (10-11 Dec, rules set before the runs, live budget, the table's stacks): v19r -8.0 +- 2.5 bb/100 (-3.1 SE,
  // 13,600 deals; its own spots -4.5 +- 1.3, value bets that became checks), v18r -2.5 +- 2.2. On the bots' real cards the
  // read under-reads folds to value bets, but the callers are stronger than read and strong checks are over-rated too,
  // so its checks were worse than the bets (CLAUDE.md, Tried and kept off 10-11 Dec).
  const RIVER_VALUE = { on: false, guard: 0.5, turn: false };
  // Answers to hero's river bets by a line in hand strength that rises with the bet in big blinds (RIVER_LINE, off:
  // input.riverLine true turns it on, an object turns it on and replaces fields). Facing hero's first river bet heads-up, a
  // hand that beats a share s of all hands on the board continues with sigmoid((s - T) / w), T = a + b ln(bet in bb / bb0),
  // in place of the read's cut by place in the range and RIVER_MADE_CALL's floor. Value only (`guard`): it applies only
  // where hero's hand beats that share of the opponent's range (rangeShare; in the turn solver's river subgames, of their
  // reach on that river card, `turn`); behind it the advice is main's. Per player (`own`): a log-odds offset u on the
  // fold, fitted on the player's own answers to hero's heads-up river bets (tally.rvAns) against the group's fold by bet
  // size (sigmoid(g0 + g1 ln(bet in bb / 8))), normal prior sd tau, moves their line so its fold over their range moves by u.
  // `oop` (v1.8.75): only where hero is first to act on the river (out of position), and the turn part only where hero is
  // out of position on the turn; in position the advice is main's.
  const RIVER_LINE = { on: false, a: 0.44, b: 0.1, w: 0.16, bb0: 8, guard: 0.5, turn: true, oop: false, own: { tau: 0.2, g0: -0.457, g1: 0.168, max: 60 } };
  function riverLineOf(input) {
    const v = input.riverLine;
    if (v === false || (v == null && !RIVER_LINE.on)) return null;
    return Object.assign({}, RIVER_LINE, v && typeof v === 'object' ? v : {});
  }
  // The player's own offset on the line's fold (RIVER_LINE.own): { u, n } from tally.rvAns entries { y 1 fold / 0 not, b bet
  // in bb }.
  function riverLineOwn(L, list) {
    const o = L && L.own;
    if (!o || !(o.tau > 0) || !Array.isArray(list) || !list.length) return { u: 0, n: 0 };
    const obs = [];
    for (const a of list.slice(-(o.max || 60))) {
      if (!a || !(a.b > 0)) continue;
      obs.push({ z: o.g0 + o.g1 * Math.log(Math.max(1, a.b) / 8), y: a.y ? 1 : 0 });
    }
    if (!obs.length) return { u: 0, n: 0 };
    const prec = 1 / (o.tau * o.tau);
    let u = 0;
    for (let it = 0; it < 12; it++) {
      let g = -u * prec, h = -prec;
      for (const x of obs) { const q = 1 / (1 + Math.exp(-(x.z + u))); g += x.y - q; h -= q * (1 - q); }
      u = clamp(u - g / h, -2, 2);
    }
    return { u, n: obs.length };
  }
  // The shift d of the line's centre T that moves its fold over range w (abs: each hand's share of all hands; skip: hands
  // left out) by u in log-odds: fold(T + d) = sigmoid(logit(fold(T)) + u).
  function riverLineShift(T, width, u, w, abs, n) {
    if (!u) return 0;
    const fold = (t) => { let W = 0, F = 0; for (let i = 0; i < n; i++) { const x = w[i]; if (!(x > 0)) continue; W += x; F += x * (1 - sigmoid((abs[i] - t) / width)); } return W > 0 ? F / W : 0.5; };
    const f0 = clamp(fold(T), 1e-4, 1 - 1e-4), target = sigmoid(Math.log(f0 / (1 - f0)) + u);
    let lo = -0.6, hi = 0.6;
    for (let it = 0; it < 30; it++) { const m = (lo + hi) / 2; if (fold(T + m) < target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  // The opponent's bet after hero's river check by a line in hand strength (RIVER_CHECK_LINE, off: input.riverCheckLine
  // true turns it on, an object turns it on and replaces fields). Heads-up, hero first to act and checking: the read's
  // fixed strategy bets the top bf x vr of the range for value and bluffs the bottom bf x (1 - vr) at a sharp edge, so the
  // middle checks and the strong hands always bet. Friends and the v19r bots bet by a soft line in the share a of all hands
  // on the board their hand beats, with few bluffs: pBet(a) = v + (1 - v) x bl x sigmoid((tb - a) / 0.05),
  // v = sigmoid((a - tv - shift) / wv). The shift keeps the read's bet rate over the range (per player, Mark mode part 2
  // included), so only which hands bet changes. Value only (`guard`): where hero's hand beats that share of the range
  // (rangeShare; in the turn solver's river subgames, of their reach on that card, `turn`); behind it main's advice.
  const RIVER_CHECK_LINE = { on: false, tv: 0.68, wv: 0.2, bl: 0.1, tb: 0.3, guard: 0.5, turn: true };
  function riverCheckLineOf(input) {
    const v = input.riverCheckLine;
    if (v === false || (v == null && !RIVER_CHECK_LINE.on)) return null;
    return Object.assign({}, RIVER_CHECK_LINE, v && typeof v === 'object' ? v : {});
  }
  // The line's bet chance at strength a with the value part moved by sh.
  function checkLineBet(L, a, sh) {
    const v = sigmoid((a - L.tv - sh) / L.wv);
    return v + (1 - v) * L.bl * sigmoid((L.tb - a) / 0.05);
  }
  // The shift that gives the line the bet rate `target` over weights w (strengths abs, n hands).
  function checkLineShift(L, w, abs, n, target) {
    const rate = (sh) => { let W = 0, B = 0; for (let i = 0; i < n; i++) { const x = w[i]; if (!(x > 0)) continue; W += x; B += x * checkLineBet(L, abs[i], sh); } return W > 0 ? B / W : 0; };
    let lo = -1.5, hi = 1.5;
    for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; if (rate(m) > target) lo = m; else hi = m; }
    return (lo + hi) / 2;
  }
  function riverValueOf(input) {
    const v = input.riverValue;
    if (v === false || (v == null && !RIVER_VALUE.on)) return null;
    return Object.assign({}, RIVER_VALUE, v && typeof v === 'object' ? v : {});
  }
  // The tilt the table's shows ask for. hps (the tracker's heroPotShows): summed TILTS log-likelihoods (scoreShow's
  // tl) of shows after a flop the player did not bet or raise, by players who put 15bb+ in: `hi` in hero's pots, `ho`
  // in pots hero had left. The tilt that fits hero's pots is measured on top of the one that fits the rest (`base`,
  // shrunk to 0), so a range model that is off everywhere doesn't count, and shrunk to cfg.tilt by cfg.k.
  function heroPotLearned(hps, cfg) {
    const ok = (v) => Array.isArray(v) && v.length === TILTS.length && v.every(Number.isFinite);
    const at = (sum, tau) => {
      tau = clamp(tau, TILTS[0], TILTS[TILTS.length - 1]);
      let i = 0;
      while (i < TILTS.length - 2 && tau > TILTS[i + 1]) i++;
      const w = (tau - TILTS[i]) / (TILTS[i + 1] - TILTS[i]);
      return sum[i] * (1 - w) + sum[i + 1] * w;
    };
    const argmax = (f, lo, hi) => {
      let best = lo, bestV = -Infinity;
      for (let j = 0; j <= 84; j++) { const x = lo + (j / 84) * (hi - lo); const v = f(x); if (v > bestV) { bestV = v; best = x; } }
      return best;
    };
    const base = hps && ok(hps.ho) && hps.hoN > 0 ? argmax((t) => at(hps.ho, t) - cfg.kBase * t * t, -0.5, 0.5) : 0;
    if (!(hps && ok(hps.hi) && hps.hiN > 0)) return { tilt: cfg.tilt, base, n: 0 };
    const d = argmax((x) => at(hps.hi, base + x) - cfg.k * (x - cfg.tilt) * (x - cfg.tilt), Number.isFinite(cfg.min) ? cfg.min : -0.3, 0.75);
    return { tilt: Math.round(d * 1000) / 1000, base: Math.round(base * 1000) / 1000, n: hps.hiN };
  }
  // A player's own hero-pot tilt (HERO_POT_TILT.own): their shows in hero's pots after a flop they did not bet or raise,
  // with 15bb+ in (as heroPotShows counts them), measured on top of the table's base like heroPotLearned and shrunk to
  // the table's learned tilt by cfg.own pseudo-shows. No such shows: the table's tilt.
  function heroPotOwn(shows, table, cfg) {
    if (!table || !(cfg.own > 0)) return { tilt: table ? table.tilt : cfg.tilt, n: 0 };
    let sum = null, n = 0;
    for (const s of shows || []) {
      const f = s && s.fit;
      if (!s || s.folded || !s.hp || !s.hp.in || !(s.hp.put >= 15) || !f || f.v !== FIT_VERSION || !Array.isArray(f.tl) || f.tl.length !== TILTS.length || !f.tl.every(Number.isFinite)) continue;
      if (/bet|raise/.test((s.actions && s.actions.flop) || '')) continue;
      sum = sum ? sum.map((x, i) => x + f.tl[i]) : f.tl.slice();
      n++;
    }
    if (!n) return { tilt: table.tilt, n: 0 };
    const base = table.base || 0;
    const x = tiltArgmax((t) => tiltLL(sum, base + t) - cfg.own * (t - table.tilt) * (t - table.tilt), Number.isFinite(cfg.min) ? cfg.min : -0.3, 0.75);
    return { tilt: Math.round(x * 1000) / 1000, n };
  }
  const lineCont = (cont) => (1 + Math.round(clamp(cont, 0, 1) * 20)) << 4;
  // Opponent versions the lookahead plays against (Pluribus-style leaves): as read, then
  // folding more, calling more, and betting and bluffing more than the read says.
  const VARIANTS = [{}, { foldShift: 0.15, betShift: -0.08 }, { foldShift: -0.15 }, { betShift: 0.15, valueShift: 0.15, raiseShift: 0.1 }];
  const PLAN_SAMPLES = 500;

  /*
   * An opponent's strategy on each street still to come, read off their stats:
   *   - bets for value with the top (betFreq x valueShare) of their range on that street,
   *     and bluffs with a slice of their weakest 35%;
   *   - folds to a bet of f x pot as often as their size-specific fold rate says.
   * Thresholds are quantiles of their strength on random runouts, so they adapt to the
   * board. The same samples tell hero how often it is ahead of their betting range.
   */
  // makePlan's samples: the opponent's strength on this street and on random later cards, for N
  // hands drawn from their range.
  function drawPlan(o, street, dead, current, runouts, seed, N, streets, resp) {
    const rng = mulberry32(seed);
    const xs = {};
    for (const s of streets) xs[s] = new Float64Array(N);
    // Each sample's answer strength on the current street (respScore), when it differs from ehs.
    if (resp && resp !== current.ehs) xs.resp = new Float64Array(N);
    const used = new Uint8Array(52);
    const draw = () => { let x; do { x = Math.floor(rng() * 52); } while (used[x]); used[x] = 1; return x; };
    for (let j = 0; j < N; j++) {
      used.fill(0);
      for (const c of dead) used[c] = 1;
      let k = -1;
      for (let tries = 0; tries < 60 && k < 0; tries++) {
        const cand = sampleCombo(o.sampler, rng());
        if (!used[COMBO_HI[cand]] && !used[COMBO_LO[cand]]) k = cand;
      }
      if (k < 0) do { k = Math.floor(rng() * NUM_COMBOS); } while (used[COMBO_HI[k]] || used[COMBO_LO[k]]);
      used[COMBO_HI[k]] = used[COMBO_LO[k]] = 1;
      xs[street][j] = current.ehs[k];
      if (xs.resp) xs.resp[j] = resp[k];
      if (street === 3) {
        const t = draw(), r = draw();
        xs[4][j] = runouts.turn(t)[k];
        xs[5][j] = runouts.river(t, r)[k];
      } else {
        xs[5][j] = runouts.river(draw(), -1)[k];
      }
    }
    return xs;
  }

  function makePlan(o, ctx) {
    const { street, dead, current, runouts, seed } = ctx;
    const N = ctx.samples || PLAN_SAMPLES;
    const streets = street === 3 ? [3, 4, 5] : [4, 5];
    // The samples depend on the range, the board and the seed but not on the stats, so the
    // versions of one opponent (VARIANTS) share them, sorted, through ctx.draws.
    const draws = ctx.draws || {};
    const xs = draws.xs || (draws.xs = drawPlan(o, street, dead, current, runouts, seed, N, streets, ctx.resp));
    const sorted = draws.sorted || (draws.sorted = {});
    // Callers of hero's bet on the current street are cut by answer strength (respScore), as in the Monte Carlo.
    const xr = xs.resp, xrSorted = xr ? (draws.xrSorted || (draws.xrSorted = Float64Array.from(xr).sort())) : null;
    // Thresholds for street s from the strengths x (sorted, n of them) of the hands that got there.
    // `role`: the opponent's initiative role on street s in this line (ctx.initiative, see INITIATIVE).
    const build = (s, x, n, role) => {
      const q = (p) => x[clamp(Math.floor(p * (n - 1)), 0, n - 1)];
      const gd = n > 128 ? lbGuide(x) : null;
      const lb = (h) => (gd ? lowerBoundG(x, gd, h) : lowerBound(x, h));
      const ss = streetStats(o.stats, s);
      const im = role && ctx.initiative && ctx.initiative[s] ? ctx.initiative[s][role] : null;
      const betFreq = clamp((im != null ? oddsScale(ss.betFreq, im) : ss.betFreq) + (o.stats.betShift || 0), 0.05, 0.9);
      const vr = clamp(valueShare(o.stats, o.stats.betSize) - (o.stats.valueShift || 0), 0.2, 0.97);
      const vCut = q(1 - betFreq * vr);
      const airCut = q(0.35);
      const pBluff = clamp((betFreq * (1 - vr)) / 0.35, 0, 0.9);
      const cum = new Float64Array(n + 1);
      for (let j = 0; j < n; j++) cum[j + 1] = cum[j] + (x[j] >= vCut ? 1 : x[j] < airCut ? pBluff : 0);
      // Fold rate by bet size on a 5%-of-pot grid, so the hot loop does no allocation.
      const grid = new Float64Array(61);
      const aggScale = ctx.aggro ? clamp(o.stats.foldAfterAgg / Math.max(0.05, o.stats.foldToBet), 0.15, 1) : 1;
      for (let g = 0; g <= 60; g++) grid[g] = q(aggScale * foldAtSize(o.stats, g * 0.05, s));
      const callCut = (f) => grid[Math.min(60, Math.round(f * 20))];
      // Made hands call hero's river bets (ctx.madeCall, RIVER_MADE_CALL): river strengths here are each hand's share
      // of all hands on the board it beats, so against hero's bet they continue from min(read's cut, madeCall).
      const madeA = s === 5 && ctx.madeCall > 0 ? ctx.madeCall : 0;
      const heroCallCut = madeA ? (f) => Math.min(callCut(f), madeA) : callCut;
      const c0 = lowerBound(x, heroCallCut(HERO_BET));
      // After they check a later street of the lookahead and face hero's bet, the answer comes from
      // the hands that checked (below vCut, less the bluffs that bet instead), at the read's
      // after-check fold rate (stats.line, #47). Cutting the whole street's range there instead made
      // checkers fold far more than their read (a 45% read gave about 55%, 55% about 70%), which
      // overpaid hero's river bluffs after a call. Built on first use.
      let chk = null;
      const checked = () => {
        if (chk) return chk;
        const V = lb(vCut), A = Math.min(lb(airCut), V), keepA = 1 - pBluff;
        const wA = keepA * A, Wc = wA + (V - A);
        const qc = (p) => {
          if (!(Wc > 0)) return q(p);
          const m = clamp(p, 0, 1) * Wc;
          const idx = m <= wA ? (keepA > 0 ? m / keepA : 0) : A + (m - wA);
          return x[clamp(Math.floor(idx), 0, n - 1)];
        };
        const kf = (o.stats.line && o.stats.line.checkedFold) || 1;
        const g2 = new Float64Array(61);
        for (let g = 0; g <= 60; g++) g2[g] = qc(oddsScale(aggScale * foldAtSize(o.stats, g * 0.05, s), kf));
        const cut0 = (f) => g2[Math.min(60, Math.round(f * 20))];
        // Only hero bets into a checked later street of the heads-up lookahead, so the made-hand floor goes in here.
        const cut = madeA ? (f) => Math.min(cut0(f), madeA) : cut0;
        const c = Math.min(lowerBound(x, cut(HERO_BET)), V);
        let fh = oddsScale(aggScale * foldAtSize(o.stats, HERO_BET, s), kf);
        if (madeA && Wc > 0) { const L = lb(madeA); fh = Math.min(fh, (keepA * Math.min(L, A) + Math.max(0, Math.min(L, V) - A)) / Wc); }
        chk = {
          callCut: cut0, heroCallCut: cut,
          foldHero: fh,
          // Hero value-bets when it beats 55% of the checked hands that would call.
          valueCut: c < V ? x[c + Math.floor(0.55 * (V - 1 - c))] : vCut,
          eqVsCall: (h) => (c < V ? clamp((lb(h) - c) / (V - c), 0, 1) : 1),
        };
        return chk;
      };
      // Raises: value raises from the top of their range, plus a few bluff-raises.
      const rf = clamp(ss.raiseFreq + (o.stats.raiseShift || 0), 0.02, 0.35);
      const rCut = q(1 - rf * 0.85);
      const pBluffR = clamp((rf * 0.15) / 0.35, 0, 0.3);
      const cumR = new Float64Array(n + 1);
      for (let j = 0; j < n; j++) cumR[j + 1] = cumR[j] + (x[j] >= rCut ? 1 : x[j] < airCut ? pBluffR : 0);
      return {
        q, rCut, pBluffR,
        // They call a raise of their bet with nearly all of their value range.
        raiseCallCut: q(1 - betFreq * vr * 0.9),
        eqVsRaise: (h) => (cumR[n] > 0 ? cumR[lb(h)] / cumR[n] : 1),
        vCut, airCut, pBluff,
        betFrac: o.stats.betSize,
        foldHero: madeA ? Math.min(aggScale * foldAtSize(o.stats, HERO_BET, s), lb(madeA) / n) : aggScale * foldAtSize(o.stats, HERO_BET, s),
        callCut, heroCallCut, checked,
        // Hero value-bets when it beats 55% of the hands that would call.
        valueCut: c0 < n ? x[c0 + Math.floor(0.55 * (n - 1 - c0))] : 2,
        eqVsCall: (h) => (c0 < n ? Math.max(0, lb(h) - c0) / (n - c0) : 1),
        eqVsBet: (h) => (cum[n] > 0 ? cum[lb(h)] / cum[n] : 1),
        eqAll: (h) => lb(h) / n,
      };
    };
    const plan = {};
    for (const s of streets) plan[s] = build(s, sorted[s] || (sorted[s] = Float64Array.from(xs[s]).sort()), N);
    // The read's rates are what a player does once they get to a street, whatever got them there.
    // So on later streets of the lookahead their thresholds are quantiles of the hands that would
    // have played the line so far, not of their whole range: a range that called a bet is stronger
    // and a range that checked is weaker, and each still folds, bets and raises as often as the read
    // says. (With quantiles of the whole range, players who had called the flop folded only 14% to a
    // turn bet when their read said 45%, which paid hero's improved hands off far too often, and
    // players who checked the turn folded to a river bet far more often than their read.)
    // `m` holds 2 bits per street b >= ctx.street (shift 2(b - 3)): LINE_CALL (continued against a
    // bet), LINE_CHECK (could bet and checked), LINE_BET (bet or raised). Bits 4+ (lineCont) hold
    // 1 + 20 x the share of their range that continued against hero's bet or raise on ctx.street, so
    // a small bet's callers are a wider range than a big bet's (otherwise the cut is a 2/3-pot bet's).
    let u = draws.u;
    if (!u) {
      u = draws.u = new Float64Array(N);
      const urng = mulberry32((seed ^ 0x9e3779b9) >>> 0);
      for (let j = 0; j < N; j++) u[j] = urng();
    }
    const below = (s) => (1 << (2 * (s - 3))) - 1;
    // Keyed s * 512 + m (below 3072); arrays filled up front so lookups stay on the fast path.
    const memo = new Array(3072).fill(undefined), sets = new Array(3072).fill(undefined);
    const canon = (s, m) => {
      const line = m & below(s);
      return line && ((line >> (2 * (street - 3))) & 3) === LINE_CALL ? line | (m & ~15) : line;
    };
    const survivors = (s, m) => {
      m = canon(s, m);
      if (!m) return null;
      const key = s * 512 + m;
      if (sets[key] !== undefined) return sets[key];
      let b = 4;
      while (b >= 3 && !((m >> (2 * (b - 3))) & 3)) b--;
      const kind = (m >> (2 * (b - 3))) & 3;
      const prev = survivors(b, m & (below(b) | ~15));
      const t = plan.at(b, m);
      // Callers: the share that continued, widened by LINE_SOFT toward the whole range, because
      // players who called once fold less to the next bet than their read (logs: 33% on the turn
      // after calling the flop, read about 45%; whole-range quantiles gave 14%).
      const share = b === street && m >> 4 ? ((m >> 4) - 1) / 20 : 1 - t.foldHero;
      const pc = 1 - (share + LINE_SOFT * (1 - share));
      const byResp = xr && kind === LINE_CALL && b === street;
      const cut = byResp ? xrSorted[clamp(Math.floor(pc * (N - 1)), 0, N - 1)] : t.q(pc), xb = byResp ? xr : xs[b];
      const keep = (j) => {
        const x = xb[j];
        if (kind === LINE_CALL) return x >= cut;
        const bets = x >= t.vCut || (x < t.airCut && u[j] < t.pBluff);
        return kind === LINE_BET ? bets : !bets;
      };
      const out = [];
      if (prev) { for (const j of prev) if (keep(j)) out.push(j); }
      else for (let j = 0; j < N; j++) if (keep(j)) out.push(j);
      return (sets[key] = out.length >= Math.max(20, 0.05 * N) ? out : prev);
    };
    plan.at = (s, m) => {
      m = canon(s, m);
      if (!m || !xs[s]) return plan[s];
      const key = s * 512 + m;
      let p = memo[key];
      if (!p) {
        const idx = survivors(s, m);
        if (!idx) p = plan[s];
        else {
          const x = new Float64Array(idx.length);
          for (let j = 0; j < idx.length; j++) x[j] = xs[s][idx[j]];
          // Their role on street s from what they did on the street before in this line: bet or raised -> 'aggr',
          // called hero's bet -> 'lead' (they act first) or 'stab' (hero checks first), checked -> 'none'.
          let role = null;
          if (ctx.initiative && s > street) {
            const k = (m >> (2 * (s - 4))) & 3;
            role = k === LINE_BET ? 'aggr' : k === LINE_CALL ? (ctx.heroIP ? 'lead' : 'stab') : k === LINE_CHECK ? 'none' : null;
          }
          p = build(s, x.sort(), idx.length, role);
        }
        memo[key] = p;
      }
      return p;
    };
    return plan;
  }

  // ---------- WebAssembly SIMD kernels ----------
  /*
   * The solvers' inner loops (regret matching, regret updates, showdown sweeps, the preflop
   * leaves' matrix-vector products) also exist as WebAssembly functions using 128-bit SIMD,
   * which runs them 2-4x faster than the JIT. They do the same IEEE double operations in the
   * same order as the JS loops (no fused multiply-add, each sum accumulated in the same
   * sequence), so results are bit-for-bit the same either way. If WebAssembly SIMD is
   * missing or blocked (a page's Content-Security-Policy can do that), the JS loops run.
   *
   * The module is assembled here from a small S-expression form, so there is no build step
   * and no binary blob. Kernel arguments are byte offsets into one shared memory; solvers
   * reserve what they need with arenaBegin() and then take views with arenaF64() etc.
   */
  const WASM_OPS = {
    block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, br_if: 0x0d,
    'local.get': 0x20, 'local.set': 0x21, 'local.tee': 0x22,
    'i32.load': 0x28, 'f32.load': 0x2a, 'f64.load': 0x2b, 'i32.load8_u': 0x2d,
    'i32.store': 0x36, 'f32.store': 0x38, 'f64.store': 0x39,
    'i32.const': 0x41, 'f64.const': 0x44,
    'i32.eqz': 0x45, 'i32.eq': 0x46, 'i32.ne': 0x47, 'i32.lt_s': 0x48, 'i32.gt_s': 0x4a, 'i32.le_s': 0x4c, 'i32.ge_s': 0x4e,
    'f64.ne': 0x62, 'f64.gt': 0x64,
    'i32.add': 0x6a, 'i32.sub': 0x6b, 'i32.mul': 0x6c, 'i32.shl': 0x74,
    'f64.add': 0xa0, 'f64.sub': 0xa1, 'f64.mul': 0xa2, 'f64.div': 0xa3,
    'f32.demote_f64': 0xb6, 'f64.promote_f32': 0xbb,
  };
  const WASM_SIMD = {
    'v128.load': 0x00, 'v128.store': 0x0b, 'f64x2.splat': 0x14, 'f64x2.gt': 0x4a, 'v128.and': 0x4e, 'v128.bitselect': 0x52,
    'v128.store64_lane': 0x5b, 'v128.load64_zero': 0x5d, 'f32x4.demote_f64x2_zero': 0x5e, 'f64x2.promote_low_f32x4': 0x5f,
    'f64x2.add': 0xf0, 'f64x2.sub': 0xf1, 'f64x2.mul': 0xf2, 'f64x2.div': 0xf3, 'f64x2.pmax': 0xf7,
  };
  const WASM_ALIGN = { 'i32.load': 2, 'f32.load': 2, 'f64.load': 3, 'i32.load8_u': 0, 'i32.store': 2, 'f32.store': 2, 'f64.store': 3,
    'v128.load': 3, 'v128.store': 3, 'v128.load64_zero': 2, 'v128.store64_lane': 2 };
  const WASM_TYPES = { i32: 0x7f, f64: 0x7c, v128: 0x7b };
  function uleb(n) { const o = []; do { let b = n & 0x7f; n >>>= 7; if (n) b |= 0x80; o.push(b); } while (n); return o; }
  function sleb(n) { const o = []; for (;;) { const b = n & 0x7f; n >>= 7; if ((n === 0 && !(b & 0x40)) || (n === -1 && (b & 0x40))) { o.push(b); return o; } o.push(b | 0x80); } }
  // Expression form: a string is a local, [op, ...operands] an instruction after its operands;
  // ['i32', n] / ['f64', x] constants; ['set', name, e]; ['for', v, from, to, step, ...body]
  // (v < to, signed); ['if', cond, [then...], [else...]]; ['while', cond, ...body].
  function wasmFunc(f) {
    const names = {}, code = [];
    f.params.forEach(([n], i) => { names[n] = i; });
    const locals = f.locals || [];
    locals.forEach(([n], i) => { names[n] = f.params.length + i; });
    const local = (n) => { if (!(n in names)) throw new Error('kernel local ' + n); return uleb(names[n]); };
    const op = (o) => { if (o in WASM_SIMD) code.push(0xfd, ...uleb(WASM_SIMD[o])); else if (o in WASM_OPS) code.push(WASM_OPS[o]); else throw new Error('kernel op ' + o); if (o in WASM_ALIGN) code.push(WASM_ALIGN[o], 0); };
    const emit = (e) => {
      if (typeof e === 'string') { code.push(0x20, ...local(e)); return; }
      const [o, ...a] = e;
      if (o === 'i32') { code.push(0x41, ...sleb(a[0])); return; }
      if (o === 'f64') { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, a[0], true); code.push(0x44, ...b); return; }
      if (o === 'set') { emit(a[1]); code.push(0x21, ...local(a[0])); return; }
      if (o === 'seq') { a.forEach(emit); return; }
      if (o === 'if') { emit(a[0]); code.push(0x04, 0x40); a[1].forEach(emit); if (a[2]) { code.push(0x05); a[2].forEach(emit); } code.push(0x0b); return; }
      if (o === 'while') { code.push(0x02, 0x40, 0x03, 0x40); emit(a[0]); code.push(0x45, 0x0d, 1); a.slice(1).forEach(emit); code.push(0x0c, 0, 0x0b, 0x0b); return; }
      if (o === 'for') {
        const [v, from, to, step, ...body] = a;
        emit(['set', v, from]);
        code.push(0x02, 0x40, 0x03, 0x40);
        emit(['i32.ge_s', v, to]); code.push(0x0d, 1);
        body.forEach(emit);
        emit(['set', v, ['i32.add', v, ['i32', step]]]);
        code.push(0x0c, 0, 0x0b, 0x0b);
        return;
      }
      if (o === 'v128.store64_lane') { emit(a[0]); emit(a[1]); op(o); code.push(0); return; }
      a.forEach(emit);
      op(o);
    };
    f.body.forEach(emit);
    code.push(0x0b);
    const decl = [...uleb(locals.length), ...locals.flatMap(([, t]) => [1, WASM_TYPES[t]])];
    return [...uleb(decl.length + code.length), ...decl, ...code];
  }
  function wasmModule(funcs) {
    const vec = (xs) => [...uleb(xs.length), ...xs.flat()];
    const str = (s) => [...uleb(s.length), ...Array.from(s, (ch) => ch.charCodeAt(0))];
    const sec = (id, b) => [id, ...uleb(b.length), ...b];
    return Uint8Array.from([0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ...sec(1, vec(funcs.map((f) => [0x60, ...vec(f.params.map(([, t]) => [WASM_TYPES[t]])), ...vec((f.results || []).map((t) => [WASM_TYPES[t]]))]))),
      ...sec(2, vec([[...str('e'), ...str('m'), 0x02, 0x00, 0x01]])),
      ...sec(3, vec(funcs.map((f, i) => uleb(i)))),
      ...sec(7, vec(funcs.map((f, i) => [...str(f.name), 0x00, ...uleb(i)]))),
      ...sec(10, vec(funcs.map(wasmFunc))),
    ]);
  }

  // Shorthands for the kernels below.
  const I = (n) => ['i32', n];
  const at = (base, i, shift) => ['i32.add', base, ['i32.shl', i, I(shift)]];
  const ld2 = (p) => ['v128.load', p], st2 = (p, v) => ['v128.store', p, v];
  const ldf = (p) => ['f64.load', p], stf = (p, v) => ['f64.store', p, v], ldf32 = (p) => ['f64.promote_f32', ['f32.load', p]];
  const ldi = (p) => ['i32.load', p], ldu8 = (p) => ['i32.load8_u', p];
  const add = (a, b) => ['f64.add', a, b], sub = (a, b) => ['f64.sub', a, b], mul = (a, b) => ['f64.mul', a, b];
  const vadd = (a, b) => ['f64x2.add', a, b], vsub = (a, b) => ['f64x2.sub', a, b], vmul = (a, b) => ['f64x2.mul', a, b];
  const ldf32x2 = (p) => ['f64x2.promote_low_f32x4', ['v128.load64_zero', p]];
  const P = (names) => names.split(' ').map((n) => [n, 'i32']);
  // T = sum of r, all[c] = sum of r over hands holding card c (each in index order). Hands come
  // grouped by their high card, so the running sum for the current high card stays in a register
  // (same additions in the same order, without waiting on memory every hand).
  const ALL_SUMS = [
    ['set', 'cur', I(-1)], ['set', 'acc', ['f64', 0]],
    ['for', 'i', I(0), 'N', 1,
      ['set', 'x', ldf(at('r', 'i', 3))], ['set', 'T', add('T', 'x')],
      ['set', 'h', ldu8(['i32.add', 'hi', 'i'])],
      ['if', ['i32.ne', 'h', 'cur'], [
        ['if', ['i32.ge_s', 'cur', I(0)], [stf(at('all', 'cur', 3), 'acc')]],
        ['set', 'cur', 'h'], ['set', 'acc', ldf(at('all', 'h', 3))]]],
      ['set', 'acc', add('acc', 'x')],
      ['set', 'l', at('all', ldu8(['i32.add', 'lo', 'i']), 3)], stf('l', add(ldf('l'), 'x'))],
    ['if', ['i32.ge_s', 'cur', I(0)], [stf(at('all', 'cur', 3), 'acc')]],
  ];
  const KERNELS = [
    // Regret matching over nA rows of Np doubles (Np even): x = t > 0 ? max(r, 0) / t : u
    // with t the sum of positive regrets; then x = pf + q * x when pf is not 0.
    { name: 'strategyDiv', params: [...P('reg out nA Np pf'), ['q', 'f64'], ['u', 'f64']],
      locals: [...P('i a p row'), ['t', 'v128'], ['x', 'v128'], ['m', 'v128'], ['z', 'v128'], ['uv', 'v128'], ['qv', 'v128']],
      body: [
        ['set', 'z', ['f64x2.splat', ['f64', 0]]], ['set', 'uv', ['f64x2.splat', 'u']], ['set', 'qv', ['f64x2.splat', 'q']],
        ['set', 'row', ['i32.shl', 'Np', I(3)]],
        ['for', 'i', I(0), 'Np', 2,
          ['set', 't', 'z'], ['set', 'p', ['i32.shl', 'i', I(3)]],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 't', vadd('t', ['f64x2.pmax', 'z', ld2(['i32.add', 'reg', 'p'])])],
            ['set', 'p', ['i32.add', 'p', 'row']]],
          ['set', 'm', ['f64x2.gt', 't', 'z']], ['set', 'p', ['i32.shl', 'i', I(3)]],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 'x', ['v128.bitselect', ['f64x2.div', ['f64x2.pmax', 'z', ld2(['i32.add', 'reg', 'p'])], 't'], 'uv', 'm']],
            ['if', 'pf', [['set', 'x', vadd(ld2(['i32.add', 'pf', 'p']), vmul('qv', 'x'))]]],
            st2(['i32.add', 'out', 'p'], 'x'),
            ['set', 'p', ['i32.add', 'p', 'row']]]]] },
    // dst = a * b, n doubles (n even)
    { name: 'mul', params: P('dst a b n'), locals: P('i p'),
      body: [['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
        st2(['i32.add', 'dst', 'p'], vmul(ld2(['i32.add', 'a', 'p']), ld2(['i32.add', 'b', 'p'])))]] },
    // v += s * x
    { name: 'addMul', params: P('v s x n'), locals: P('i p'),
      body: [['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
        st2(['i32.add', 'v', 'p'], vadd(ld2(['i32.add', 'v', 'p']), vmul(ld2(['i32.add', 's', 'p']), ld2(['i32.add', 'x', 'p']))))]] },
    // v += x
    { name: 'addTo', params: P('v x n'), locals: P('i p'),
      body: [['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
        st2(['i32.add', 'v', 'p'], vadd(ld2(['i32.add', 'v', 'p']), ld2(['i32.add', 'x', 'p'])))]] },
    // River regret update for one action: reg = max(reg, 0) * pos + va - v; sum = sum * w + reach * s
    { name: 'regretRiver', params: [...P('reg sum va v reach s n'), ['pos', 'f64'], ['w', 'f64']],
      locals: [...P('i p'), ['z', 'v128'], ['pv', 'v128'], ['wv', 'v128']],
      body: [
        ['set', 'z', ['f64x2.splat', ['f64', 0]]], ['set', 'pv', ['f64x2.splat', 'pos']], ['set', 'wv', ['f64x2.splat', 'w']],
        ['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
          st2(['i32.add', 'reg', 'p'], vsub(vadd(vmul(['f64x2.pmax', 'z', ld2(['i32.add', 'reg', 'p'])], 'pv'), ld2(['i32.add', 'va', 'p'])), ld2(['i32.add', 'v', 'p']))),
          st2(['i32.add', 'sum', 'p'], vadd(vmul(ld2(['i32.add', 'sum', 'p']), 'wv'), vmul(ld2(['i32.add', 'reach', 'p']), ld2(['i32.add', 's', 'p']))))]] },
    // River showdown values (riverSolve's showValues): v[i] = potF * (below + tie / 2) - inv * total.
    { name: 'showRiver', params: [...P('r v N'), ['potF', 'f64'], ['inv', 'f64'], ...P('hi lo order oHi oLo gEnd rs cum all grp')],
      locals: [...P('i j g e h l k cur'), ['T', 'f64'], ['cT', 'f64'], ['gT', 'f64'], ['x', 'f64'], ['acc', 'f64']],
      body: [
        ['for', 'k', I(0), I(52), 1, stf(at('cum', 'k', 3), ['f64', 0]), stf(at('all', 'k', 3), ['f64', 0])],
        ['set', 'T', ['f64', 0]], ['set', 'cT', ['f64', 0]],
        ...ALL_SUMS,
        ['for', 'j', I(0), 'N', 1, stf(at('rs', 'j', 3), ldf(at('r', ldi(at('order', 'j', 2)), 3)))],
        ['set', 'g', I(0)],
        ['while', ['i32.lt_s', 'g', 'N'],
          ['set', 'e', ldi(at('gEnd', 'g', 2))],
          ['if', ['i32.eq', 'e', ['i32.add', 'g', I(1)]], [
            ['set', 'i', ldi(at('order', 'g', 2))], ['set', 'x', ldf(at('rs', 'g', 3))],
            ['set', 'h', ldu8(['i32.add', 'oHi', 'g'])], ['set', 'l', ldu8(['i32.add', 'oLo', 'g'])],
            stf(at('v', 'i', 3), sub(
              mul('potF', add(sub(sub('cT', ldf(at('cum', 'h', 3))), ldf(at('cum', 'l', 3))), ['f64', 0])),
              mul('inv', add(sub(sub('T', ldf(at('all', 'h', 3))), ldf(at('all', 'l', 3))), 'x')))),
            ['set', 'cT', add('cT', 'x')],
            stf(at('cum', 'h', 3), add(ldf(at('cum', 'h', 3)), 'x')), stf(at('cum', 'l', 3), add(ldf(at('cum', 'l', 3)), 'x')),
          ], [
            ['set', 'gT', ['f64', 0]],
            ['for', 'j', 'g', 'e', 1,
              ['set', 'x', ldf(at('rs', 'j', 3))], ['set', 'gT', add('gT', 'x')],
              ['set', 'h', at('grp', ldu8(['i32.add', 'oHi', 'j']), 3)], stf('h', add(ldf('h'), 'x')),
              ['set', 'l', at('grp', ldu8(['i32.add', 'oLo', 'j']), 3)], stf('l', add(ldf('l'), 'x'))],
            ['for', 'j', 'g', 'e', 1,
              ['set', 'i', ldi(at('order', 'j', 2))], ['set', 'x', ldf(at('rs', 'j', 3))],
              ['set', 'h', ldu8(['i32.add', 'oHi', 'j'])], ['set', 'l', ldu8(['i32.add', 'oLo', 'j'])],
              stf(at('v', 'i', 3), sub(
                mul('potF', add(sub(sub('cT', ldf(at('cum', 'h', 3))), ldf(at('cum', 'l', 3))),
                  ['f64.div', add(sub(sub('gT', ldf(at('grp', 'h', 3))), ldf(at('grp', 'l', 3))), 'x'), ['f64', 2]])),
                mul('inv', add(sub(sub('T', ldf(at('all', 'h', 3))), ldf(at('all', 'l', 3))), 'x'))))],
            ['for', 'j', 'g', 'e', 1,
              ['set', 'x', ldf(at('rs', 'j', 3))],
              ['set', 'h', ldu8(['i32.add', 'oHi', 'j'])], ['set', 'l', ldu8(['i32.add', 'oLo', 'j'])],
              ['set', 'cT', add('cT', 'x')],
              stf(at('cum', 'h', 3), add(ldf(at('cum', 'h', 3)), 'x')), stf(at('cum', 'l', 3), add(ldf(at('cum', 'l', 3)), 'x')),
              stf(at('grp', 'h', 3), ['f64', 0]), stf(at('grp', 'l', 3), ['f64', 0])],
          ]],
          ['set', 'g', 'e']]] },
    // River fold values: v[i] = g * (T - all[hi] - all[lo] + r[i]).
    { name: 'foldRiver', params: [...P('r v N'), ['g', 'f64'], ...P('hi lo all')],
      locals: [...P('i k h l cur'), ['T', 'f64'], ['x', 'f64'], ['acc', 'f64']],
      body: [
        ['for', 'k', I(0), I(52), 1, stf(at('all', 'k', 3), ['f64', 0])],
        ['set', 'T', ['f64', 0]],
        ...ALL_SUMS,
        ['for', 'i', I(0), 'N', 1,
          stf(at('v', 'i', 3), mul('g', add(sub(sub('T', ldf(at('all', ldu8(['i32.add', 'hi', 'i']), 3))), ldf(at('all', ldu8(['i32.add', 'lo', 'i']), 3))), ldf(at('r', 'i', 3)))))]] },
    // Preflop classMass: out[a] = g * cnt[a] * (T - P[r1[a]] - P[r2[a]] + r[a]) with T the
    // combo-weighted total of r and P[rank] the weight of classes holding that rank.
    { name: 'pfMass', params: [...P('r out'), ['g', 'f64'], ...P('cnt per r1 r2 PP')],
      locals: [...P('b k x1 x2'), ['T', 'f64'], ['w', 'f64'], ['m', 'f64']],
      body: [
        ['for', 'k', I(0), I(13), 1, stf(at('PP', 'k', 3), ['f64', 0])],
        ['set', 'T', ['f64', 0]],
        ['for', 'b', I(0), I(169), 1,
          ['set', 'w', ldf(at('r', 'b', 3))],
          ['if', ['f64.ne', 'w', ['f64', 0]], [
            ['set', 'T', add('T', mul(ldf(at('cnt', 'b', 3)), 'w'))],
            ['set', 'm', mul(ldf(at('per', 'b', 3)), 'w')],
            ['set', 'x1', at('PP', ldi(at('r1', 'b', 2)), 3)], ['set', 'x2', at('PP', ldi(at('r2', 'b', 2)), 3)],
            stf('x1', add(ldf('x1'), 'm')),
            ['if', ['i32.ne', 'x2', 'x1'], [stf('x2', add(ldf('x2'), 'm'))]]]]],
        ['for', 'b', I(0), I(169), 1,
          stf(at('out', 'b', 3), mul(mul('g', ldf(at('cnt', 'b', 3))),
            add(sub(sub('T', ldf(at('PP', ldi(at('r1', 'b', 2)), 3))), ldf(at('PP', ldi(at('r2', 'b', 2)), 3))), ldf(at('r', 'b', 3)))))]] },
    // Live classes of reach r (r[b] > 1e-7 * max): their indices into live, their weights into
    // lw; returns how many.
    { name: 'pfLive', params: P('r live lw'), results: ['i32'], locals: [...P('b nz'), ['mx', 'f64'], ['x', 'f64'], ['th', 'f64']],
      body: [
        ['set', 'mx', ['f64', 0]],
        ['for', 'b', I(0), I(169), 1, ['set', 'x', ldf(at('r', 'b', 3))], ['if', ['f64.gt', 'x', 'mx'], [['set', 'mx', 'x']]]],
        ['set', 'th', mul(['f64', 1e-7], 'mx')], ['set', 'nz', I(0)],
        ['for', 'b', I(0), I(169), 1, ['set', 'x', ldf(at('r', 'b', 3))],
          ['if', ['f64.gt', 'x', 'th'], [['i32.store', at('live', 'nz', 2), 'b'], stf(at('lw', 'nz', 3), 'x'), ['set', 'nz', ['i32.add', 'nz', I(1)]]]]],
        'nz'] },
    // Preflop leaf, hero's side: out[a] = sum over j of XT[live[j]][a] * lw[j], two classes per
    // lane pair, two rows per pass (each out[a] still adds its terms in order j = 0, 1, ...).
    // XT: 170 x 170 floats (transposed, padded); out: 170 doubles.
    { name: 'pfRowsT', params: P('XT live lw nz out'), locals: [...P('a j r0 r1'), ['w0', 'v128'], ['w1', 'v128']],
      body: [
        ['for', 'a', I(0), I(170), 2, st2(at('out', 'a', 3), ['f64x2.splat', ['f64', 0]])],
        ['set', 'j', I(0)],
        ['while', ['i32.lt_s', ['i32.add', 'j', I(1)], 'nz'],
          ['set', 'r0', ['i32.add', 'XT', ['i32.mul', ldi(at('live', 'j', 2)), I(680)]]],
          ['set', 'r1', ['i32.add', 'XT', ['i32.mul', ldi(at('live', ['i32.add', 'j', I(1)], 2)), I(680)]]],
          ['set', 'w0', ['f64x2.splat', ldf(at('lw', 'j', 3))]], ['set', 'w1', ['f64x2.splat', ldf(at('lw', ['i32.add', 'j', I(1)], 3))]],
          ['for', 'a', I(0), I(170), 2,
            st2(at('out', 'a', 3), vadd(vadd(ld2(at('out', 'a', 3)), vmul(ldf32x2(at('r0', 'a', 2)), 'w0')), vmul(ldf32x2(at('r1', 'a', 2)), 'w1')))],
          ['set', 'j', ['i32.add', 'j', I(2)]]],
        ['if', ['i32.lt_s', 'j', 'nz'], [
          ['set', 'r0', ['i32.add', 'XT', ['i32.mul', ldi(at('live', 'j', 2)), I(680)]]],
          ['set', 'w0', ['f64x2.splat', ldf(at('lw', 'j', 3))]],
          ['for', 'a', I(0), I(170), 2,
            st2(at('out', 'a', 3), vadd(ld2(at('out', 'a', 3)), vmul(ldf32x2(at('r0', 'a', 2)), 'w0')))]]]] },
    // Preflop leaf, villain's side: acc[b] = sum over j of ph[j] * XP[live[j]][b] (rows padded to 170).
    { name: 'pfAcc', params: P('XP live ph nz acc'), locals: [...P('b j r0 r1'), ['p0', 'v128'], ['p1', 'v128']],
      body: [
        ['for', 'b', I(0), I(170), 2, st2(at('acc', 'b', 3), ['f64x2.splat', ['f64', 0]])],
        ['set', 'j', I(0)],
        ['while', ['i32.lt_s', ['i32.add', 'j', I(1)], 'nz'],
          ['set', 'r0', ['i32.add', 'XP', ['i32.mul', ldi(at('live', 'j', 2)), I(680)]]],
          ['set', 'r1', ['i32.add', 'XP', ['i32.mul', ldi(at('live', ['i32.add', 'j', I(1)], 2)), I(680)]]],
          ['set', 'p0', ['f64x2.splat', ldf(at('ph', 'j', 3))]], ['set', 'p1', ['f64x2.splat', ldf(at('ph', ['i32.add', 'j', I(1)], 3))]],
          ['for', 'b', I(0), I(170), 2,
            st2(at('acc', 'b', 3), vadd(vadd(ld2(at('acc', 'b', 3)), vmul('p0', ldf32x2(at('r0', 'b', 2)))), vmul('p1', ldf32x2(at('r1', 'b', 2)))))],
          ['set', 'j', ['i32.add', 'j', I(2)]]],
        ['if', ['i32.lt_s', 'j', 'nz'], [
          ['set', 'r0', ['i32.add', 'XP', ['i32.mul', ldi(at('live', 'j', 2)), I(680)]]],
          ['set', 'p0', ['f64x2.splat', ldf(at('ph', 'j', 3))]],
          ['for', 'b', I(0), I(170), 2,
            st2(at('acc', 'b', 3), vadd(ld2(at('acc', 'b', 3)), vmul('p0', ldf32x2(at('r0', 'b', 2)))))]]]] },
    // Turn solver, regret matching: float regrets in nA rows of Np (Np even); t = sum of the
    // positive ones, x = t > 0 ? max(r, 0) * (1 / t) : u, then x = p * fixed + q * x when fx
    // is not 0 (float rows like reg). s gets x (rows of Np doubles), r2 gets base * x (rows of M).
    { name: 'turnStrategy', params: [...P('reg s r2 base nA Np M fx'), ['p', 'f64'], ['q', 'f64'], ['u', 'f64']],
      locals: [...P('i a pr ps pm pf rowF rowD rowM'), ...['t', 'x', 'm', 'z', 'uv', 'pv', 'qv', 'one', 'inv', 'b'].map((n) => [n, 'v128'])],
      body: [
        ['set', 'z', ['f64x2.splat', ['f64', 0]]], ['set', 'uv', ['f64x2.splat', 'u']], ['set', 'one', ['f64x2.splat', ['f64', 1]]],
        ['set', 'pv', ['f64x2.splat', 'p']], ['set', 'qv', ['f64x2.splat', 'q']],
        ['set', 'rowF', ['i32.shl', 'Np', I(2)]], ['set', 'rowD', ['i32.shl', 'Np', I(3)]], ['set', 'rowM', ['i32.shl', 'M', I(3)]],
        ['for', 'i', I(0), 'Np', 2,
          ['set', 't', 'z'], ['set', 'pr', at('reg', 'i', 2)],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 't', vadd('t', ['f64x2.pmax', 'z', ldf32x2('pr')])], ['set', 'pr', ['i32.add', 'pr', 'rowF']]],
          ['set', 'm', ['f64x2.gt', 't', 'z']], ['set', 'inv', ['f64x2.div', 'one', 't']],
          ['set', 'b', ld2(at('base', 'i', 3))],
          ['set', 'pr', at('reg', 'i', 2)], ['set', 'pf', at('fx', 'i', 2)], ['set', 'ps', at('s', 'i', 3)], ['set', 'pm', at('r2', 'i', 3)],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 'x', ['v128.bitselect', vmul(['f64x2.pmax', 'z', ldf32x2('pr')], 'inv'), 'uv', 'm']],
            ['if', 'fx', [['set', 'x', vadd(vmul('pv', ldf32x2('pf')), vmul('qv', 'x'))]]],
            st2('ps', 'x'), st2('pm', vmul('b', 'x')),
            ['set', 'pr', ['i32.add', 'pr', 'rowF']], ['set', 'pf', ['i32.add', 'pf', 'rowF']],
            ['set', 'ps', ['i32.add', 'ps', 'rowD']], ['set', 'pm', ['i32.add', 'pm', 'rowM']]]]] },
    // Turn solver, the traverser's node: out = sum over a of s * V (V in rows of M), then each
    // float regret r becomes (r > 0 ? r * pos : r * 0.5) + V - out and each float sum
    // sum * w + base * s.
    { name: 'turnRegret', params: [...P('reg sum s V base out nA Np M'), ['pos', 'f64'], ['w', 'f64']],
      locals: [...P('i a pr pq ps pv rowF rowD rowM'), ...['v', 'r', 'z', 'posv', 'wv', 'half', 'b'].map((n) => [n, 'v128'])],
      body: [
        ['set', 'z', ['f64x2.splat', ['f64', 0]]], ['set', 'posv', ['f64x2.splat', 'pos']], ['set', 'wv', ['f64x2.splat', 'w']],
        ['set', 'half', ['f64x2.splat', ['f64', 0.5]]],
        ['set', 'rowF', ['i32.shl', 'Np', I(2)]], ['set', 'rowD', ['i32.shl', 'Np', I(3)]], ['set', 'rowM', ['i32.shl', 'M', I(3)]],
        ['for', 'i', I(0), 'Np', 2,
          ['set', 'v', 'z'], ['set', 'ps', at('s', 'i', 3)], ['set', 'pv', at('V', 'i', 3)],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 'v', vadd('v', vmul(ld2('ps'), ld2('pv')))],
            ['set', 'ps', ['i32.add', 'ps', 'rowD']], ['set', 'pv', ['i32.add', 'pv', 'rowM']]],
          st2(at('out', 'i', 3), 'v'),
          ['set', 'b', ld2(at('base', 'i', 3))],
          ['set', 'pr', at('reg', 'i', 2)], ['set', 'pq', at('sum', 'i', 2)], ['set', 'ps', at('s', 'i', 3)], ['set', 'pv', at('V', 'i', 3)],
          ['for', 'a', I(0), 'nA', 1,
            ['set', 'r', ldf32x2('pr')],
            ['v128.store64_lane', 'pr', ['f32x4.demote_f64x2_zero',
              vsub(vadd(['v128.bitselect', vmul('r', 'posv'), vmul('r', 'half'), ['f64x2.gt', 'r', 'z']], ld2('pv')), 'v')]],
            ['v128.store64_lane', 'pq', ['f32x4.demote_f64x2_zero', vadd(vmul(ldf32x2('pq'), 'wv'), vmul('b', ld2('ps')))]],
            ['set', 'pr', ['i32.add', 'pr', 'rowF']], ['set', 'pq', ['i32.add', 'pq', 'rowF']],
            ['set', 'ps', ['i32.add', 'ps', 'rowD']], ['set', 'pv', ['i32.add', 'pv', 'rowM']]]]] },
    // Turn solver showdown sweep (showAdd in turnSolve, the same operations in the same
    // order). Per river card each side's live hands come in score order: hand ids (o), scores
    // (s, ending with a sentinel above every real score), cards (h, l) and, for the side whose
    // values are written, the cross index (tc) into the other side.
    { name: 'showTurn', params: [...P('r out xo xs xh xl no xv to ts th tl tc nt cum grp all'), ['sc', 'f64'], ['potF', 'f64'], ['myIn', 'f64']],
      locals: [...P('j a b a2 i h l ci s p'), ...['x', 'tt', 'cT', 'gT', 'same'].map((n) => [n, 'f64'])],
      body: [
        ['for', 'j', I(0), I(52), 1, stf(at('cum', 'j', 3), ['f64', 0]), stf(at('all', 'j', 3), ['f64', 0])],
        ['set', 'tt', ['f64', 0]],
        ['for', 'j', I(0), 'no', 1,
          ['set', 'x', ldf(at('r', ldi(at('xo', 'j', 2)), 3))],
          ['if', ['f64.ne', 'x', ['f64', 0]], [['set', 'tt', add('tt', 'x')],
            ['set', 'p', at('all', ldu8(['i32.add', 'xh', 'j']), 3)], stf('p', add(ldf('p'), 'x')),
            ['set', 'p', at('all', ldu8(['i32.add', 'xl', 'j']), 3)], stf('p', add(ldf('p'), 'x'))]]],
        ['set', 'a', I(0)], ['set', 'b', I(0)], ['set', 'cT', ['f64', 0]],
        ['while', ['i32.lt_s', 'b', 'nt'],
          ['set', 's', ldi(at('ts', 'b', 2))],
          ['while', ['i32.lt_s', ldi(at('xs', 'a', 2)), 's'],
            ['set', 'x', ldf(at('r', ldi(at('xo', 'a', 2)), 3))],
            ['if', ['f64.ne', 'x', ['f64', 0]], [['set', 'cT', add('cT', 'x')],
              ['set', 'p', at('cum', ldu8(['i32.add', 'xh', 'a']), 3)], stf('p', add(ldf('p'), 'x')),
              ['set', 'p', at('cum', ldu8(['i32.add', 'xl', 'a']), 3)], stf('p', add(ldf('p'), 'x'))]],
            ['set', 'a', ['i32.add', 'a', I(1)]]],
          ['set', 'a2', 'a'], ['set', 'gT', ['f64', 0]],
          ['while', ['i32.eq', ldi(at('xs', 'a2', 2)), 's'],
            ['set', 'x', ldf(at('r', ldi(at('xo', 'a2', 2)), 3))],
            ['if', ['f64.ne', 'x', ['f64', 0]], [['set', 'gT', add('gT', 'x')],
              ['set', 'p', at('grp', ldu8(['i32.add', 'xh', 'a2']), 3)], stf('p', add(ldf('p'), 'x')),
              ['set', 'p', at('grp', ldu8(['i32.add', 'xl', 'a2']), 3)], stf('p', add(ldf('p'), 'x'))]],
            ['set', 'a2', ['i32.add', 'a2', I(1)]]],
          ['while', ['i32.eq', ldi(at('ts', 'b', 2)), 's'],
            ['set', 'h', ldu8(['i32.add', 'th', 'b'])], ['set', 'l', ldu8(['i32.add', 'tl', 'b'])],
            ['set', 'ci', ldi(at('tc', 'b', 2))], ['set', 'same', ['f64', 0]],
            ['if', ['i32.ge_s', 'ci', I(0)], [['if', ldu8(['i32.add', 'xv', 'ci']), [['set', 'same', ldf(at('r', 'ci', 3))]]]]],
            ['set', 'p', at('out', ldi(at('to', 'b', 2)), 3)],
            stf('p', add(ldf('p'), mul('sc', sub(
              mul('potF', add(sub(sub('cT', ldf(at('cum', 'h', 3))), ldf(at('cum', 'l', 3))),
                ['f64.div', add(sub(sub('gT', ldf(at('grp', 'h', 3))), ldf(at('grp', 'l', 3))), 'same'), ['f64', 2]])),
              mul('myIn', add(sub(sub('tt', ldf(at('all', 'h', 3))), ldf(at('all', 'l', 3))), 'same')))))),
            ['set', 'b', ['i32.add', 'b', I(1)]]],
          ['for', 'j', 'a', 'a2', 1,
            stf(at('grp', ldu8(['i32.add', 'xh', 'j']), 3), ['f64', 0]), stf(at('grp', ldu8(['i32.add', 'xl', 'j']), 3), ['f64', 0])]]] },
    // Turn solver fold values: out[i] = g * (r's total without hands sharing a card with T's hand i).
    { name: 'foldTurn', params: [...P('r out hi lo N th tl cross nt all'), ['g', 'f64']],
      locals: [...P('i k h l cur ci'), ['T', 'f64'], ['x', 'f64'], ['acc', 'f64'], ['same', 'f64']],
      body: [
        ['for', 'k', I(0), I(52), 1, stf(at('all', 'k', 3), ['f64', 0])],
        ['set', 'T', ['f64', 0]],
        ...ALL_SUMS,
        ['for', 'i', I(0), 'nt', 1,
          ['set', 'ci', ldi(at('cross', 'i', 2))], ['set', 'same', ['f64', 0]],
          ['if', ['i32.ge_s', 'ci', I(0)], [['set', 'same', ldf(at('r', 'ci', 3))]]],
          stf(at('out', 'i', 3), mul('g', add(sub(sub('T', ldf(at('all', ldu8(['i32.add', 'th', 'i']), 3))), ldf(at('all', ldu8(['i32.add', 'tl', 'i']), 3))), 'same')))]] },
    // dst = mask ? src : 0 and out += mask ? sc * tmp : 0 (mask: all-ones or zero lanes), n even.
    // Adding +0 leaves out as it is (it never holds -0: it starts at +0).
    { name: 'maskCopy', params: P('dst src mask n'), locals: P('i p'),
      body: [['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
        st2(['i32.add', 'dst', 'p'], ['v128.and', ld2(['i32.add', 'src', 'p']), ld2(['i32.add', 'mask', 'p'])])]] },
    { name: 'maskAdd', params: [...P('out tmp mask n'), ['sc', 'f64']], locals: [...P('i p'), ['sv', 'v128']],
      body: [['set', 'sv', ['f64x2.splat', 'sc']],
        ['for', 'i', I(0), 'n', 2, ['set', 'p', ['i32.shl', 'i', I(3)]],
          st2(['i32.add', 'out', 'p'], vadd(ld2(['i32.add', 'out', 'p']), ['v128.and', vmul('sv', ld2(['i32.add', 'tmp', 'p'])), ld2(['i32.add', 'mask', 'p'])]))]] },
    // out = sum over a of V (rows of M), n doubles (n even)
    { name: 'sumRows', params: P('V out nA n M'), locals: [...P('i a pv rowM'), ['v', 'v128']],
      body: [
        ['set', 'rowM', ['i32.shl', 'M', I(3)]],
        ['for', 'i', I(0), 'n', 2,
          ['set', 'v', ['f64x2.splat', ['f64', 0]]], ['set', 'pv', at('V', 'i', 3)],
          ['for', 'a', I(0), 'nA', 1, ['set', 'v', vadd('v', ld2('pv'))], ['set', 'pv', ['i32.add', 'pv', 'rowM']]],
          st2(at('out', 'i', 3), 'v')]] },
    // Multiway showdowns (showMulti in the turn solver, show in the flop solver) in one sweep.
    // Hero traversing (multi0): what showTurn into a zeroed tmp with (1, 1, 0), then
    // out += c1 * kap * tmp, then showTurn with (sc, 0, myIn) would add, per hand in that order.
    // The field traversing (multi1): showTurn of r * kap with (sc, potF, 0), of r * (1 - kap)
    // with (sc, 0, nPotF) and of r with (sc, 0, myIn), summed per hand in that order. tb: nine
    // 52-double tables (cum, grp, all for each of the three reaches).
    { name: 'showMulti0', params: [...P('r out xo xs xh xl no xv to ts th tl tc nt kap cum grp all'), ['c1', 'f64'], ['sc', 'f64'], ['myIn', 'f64']],
      locals: [...P('j a b a2 i h l ci s p'), ...['x', 'tt', 'cT', 'gT', 'same', 'W', 'A', 'o'].map((n) => [n, 'f64'])],
      body: [
        ['for', 'j', I(0), I(52), 1, stf(at('cum', 'j', 3), ['f64', 0]), stf(at('all', 'j', 3), ['f64', 0])],
        ['set', 'tt', ['f64', 0]],
        ['for', 'j', I(0), 'no', 1,
          ['set', 'x', ldf(at('r', ldi(at('xo', 'j', 2)), 3))], ['set', 'tt', add('tt', 'x')],
          ['set', 'p', at('all', ldu8(['i32.add', 'xh', 'j']), 3)], stf('p', add(ldf('p'), 'x')),
          ['set', 'p', at('all', ldu8(['i32.add', 'xl', 'j']), 3)], stf('p', add(ldf('p'), 'x'))],
        ['set', 'a', I(0)], ['set', 'b', I(0)], ['set', 'cT', ['f64', 0]],
        ['while', ['i32.lt_s', 'b', 'nt'],
          ['set', 's', ldi(at('ts', 'b', 2))],
          ['while', ['i32.lt_s', ldi(at('xs', 'a', 2)), 's'],
            ['set', 'x', ldf(at('r', ldi(at('xo', 'a', 2)), 3))], ['set', 'cT', add('cT', 'x')],
            ['set', 'p', at('cum', ldu8(['i32.add', 'xh', 'a']), 3)], stf('p', add(ldf('p'), 'x')),
            ['set', 'p', at('cum', ldu8(['i32.add', 'xl', 'a']), 3)], stf('p', add(ldf('p'), 'x')),
            ['set', 'a', ['i32.add', 'a', I(1)]]],
          ['set', 'a2', 'a'], ['set', 'gT', ['f64', 0]],
          ['while', ['i32.eq', ldi(at('xs', 'a2', 2)), 's'],
            ['set', 'x', ldf(at('r', ldi(at('xo', 'a2', 2)), 3))], ['set', 'gT', add('gT', 'x')],
            ['set', 'p', at('grp', ldu8(['i32.add', 'xh', 'a2']), 3)], stf('p', add(ldf('p'), 'x')),
            ['set', 'p', at('grp', ldu8(['i32.add', 'xl', 'a2']), 3)], stf('p', add(ldf('p'), 'x')),
            ['set', 'a2', ['i32.add', 'a2', I(1)]]],
          ['while', ['i32.eq', ldi(at('ts', 'b', 2)), 's'],
            ['set', 'h', ldu8(['i32.add', 'th', 'b'])], ['set', 'l', ldu8(['i32.add', 'tl', 'b'])],
            ['set', 'ci', ldi(at('tc', 'b', 2))], ['set', 'same', ['f64', 0]],
            ['if', ['i32.ge_s', 'ci', I(0)], [['if', ldu8(['i32.add', 'xv', 'ci']), [['set', 'same', ldf(at('r', 'ci', 3))]]]]],
            ['set', 'W', add(sub(sub('cT', ldf(at('cum', 'h', 3))), ldf(at('cum', 'l', 3))),
              ['f64.div', add(sub(sub('gT', ldf(at('grp', 'h', 3))), ldf(at('grp', 'l', 3))), 'same'), ['f64', 2]])],
            ['set', 'A', add(sub(sub('tt', ldf(at('all', 'h', 3))), ldf(at('all', 'l', 3))), 'same')],
            ['set', 'i', ldi(at('to', 'b', 2))], ['set', 'p', at('out', 'i', 3)],
            ['set', 'o', add(ldf('p'), mul(mul('c1', ldf(at('kap', 'i', 3))),
              add(['f64', 0], mul(['f64', 1], sub(mul(['f64', 1], 'W'), mul(['f64', 0], 'A'))))))],
            stf('p', add('o', mul('sc', sub(mul(['f64', 0], 'W'), mul('myIn', 'A'))))),
            ['set', 'b', ['i32.add', 'b', I(1)]]],
          ['for', 'j', 'a', 'a2', 1,
            stf(at('grp', ldu8(['i32.add', 'xh', 'j']), 3), ['f64', 0]), stf(at('grp', ldu8(['i32.add', 'xl', 'j']), 3), ['f64', 0])]]] },
    { name: 'showMulti1', params: [...P('r out xo xs xh xl no xv kap to ts th tl tc nt tb'), ['sc', 'f64'], ['potF', 'f64'], ['nPotF', 'f64'], ['myIn', 'f64']],
      locals: [...P('j a b a2 i h l ci s p xi cA gA lA cB gB lB cR gR lR'),
        ...['x', 'k', 'xa', 'xb', 'ttA', 'ttB', 'ttR', 'cTA', 'cTB', 'cTR', 'gTA', 'gTB', 'gTR', 'sA', 'sB', 'sR', 'o'].map((n) => [n, 'f64'])],
      body: [
        ['set', 'cA', 'tb'], ['set', 'gA', ['i32.add', 'tb', I(416)]], ['set', 'lA', ['i32.add', 'tb', I(832)]],
        ['set', 'cB', ['i32.add', 'tb', I(1248)]], ['set', 'gB', ['i32.add', 'tb', I(1664)]], ['set', 'lB', ['i32.add', 'tb', I(2080)]],
        ['set', 'cR', ['i32.add', 'tb', I(2496)]], ['set', 'gR', ['i32.add', 'tb', I(2912)]], ['set', 'lR', ['i32.add', 'tb', I(3328)]],
        ['for', 'j', I(0), I(52), 1,
          stf(at('cA', 'j', 3), ['f64', 0]), stf(at('lA', 'j', 3), ['f64', 0]),
          stf(at('cB', 'j', 3), ['f64', 0]), stf(at('lB', 'j', 3), ['f64', 0]),
          stf(at('cR', 'j', 3), ['f64', 0]), stf(at('lR', 'j', 3), ['f64', 0])],
        ['set', 'ttA', ['f64', 0]], ['set', 'ttB', ['f64', 0]], ['set', 'ttR', ['f64', 0]],
        // x, x * kap and x * (1 - kap) of X's hand in order slot j (into x, xa, xb), then the three adds.
        ...(() => {
          const reach = (slot) => [
            ['set', 'xi', ldi(at('xo', slot, 2))], ['set', 'x', ldf(at('r', 'xi', 3))], ['set', 'k', ldf(at('kap', 'xi', 3))],
            ['set', 'xa', mul('x', 'k')], ['set', 'xb', mul('x', sub(['f64', 1], 'k'))]];
          // A hand with no reach adds +-0 everywhere, which changes nothing: skipped.
          const add3 = (slot, tA, tB, tR, sA, sB, sR) => [['if', ['f64.ne', 'x', ['f64', 0]], [
            ['set', sA, add(sA, 'xa')], ['set', sB, add(sB, 'xb')], ['set', sR, add(sR, 'x')],
            ...[[tA, 'xa'], [tB, 'xb'], [tR, 'x']].flatMap(([t, v]) => [
              ['set', 'p', at(t, ldu8(['i32.add', 'xh', slot]), 3)], stf('p', add(ldf('p'), v)),
              ['set', 'p', at(t, ldu8(['i32.add', 'xl', slot]), 3)], stf('p', add(ldf('p'), v))])]]];
          return [
            ['for', 'j', I(0), 'no', 1, ...reach('j'), ...add3('j', 'lA', 'lB', 'lR', 'ttA', 'ttB', 'ttR')],
            ['set', 'a', I(0)], ['set', 'b', I(0)], ['set', 'cTA', ['f64', 0]], ['set', 'cTB', ['f64', 0]], ['set', 'cTR', ['f64', 0]],
            ['while', ['i32.lt_s', 'b', 'nt'],
              ['set', 's', ldi(at('ts', 'b', 2))],
              ['while', ['i32.lt_s', ldi(at('xs', 'a', 2)), 's'],
                ...reach('a'), ...add3('a', 'cA', 'cB', 'cR', 'cTA', 'cTB', 'cTR'),
                ['set', 'a', ['i32.add', 'a', I(1)]]],
              ['set', 'a2', 'a'], ['set', 'gTA', ['f64', 0]], ['set', 'gTB', ['f64', 0]], ['set', 'gTR', ['f64', 0]],
              ['while', ['i32.eq', ldi(at('xs', 'a2', 2)), 's'],
                ...reach('a2'), ...add3('a2', 'gA', 'gB', 'gR', 'gTA', 'gTB', 'gTR'),
                ['set', 'a2', ['i32.add', 'a2', I(1)]]],
              ['while', ['i32.eq', ldi(at('ts', 'b', 2)), 's'],
                ['set', 'h', ldu8(['i32.add', 'th', 'b'])], ['set', 'l', ldu8(['i32.add', 'tl', 'b'])],
                ['set', 'ci', ldi(at('tc', 'b', 2))], ['set', 'sA', ['f64', 0]], ['set', 'sB', ['f64', 0]], ['set', 'sR', ['f64', 0]],
                ['if', ['i32.ge_s', 'ci', I(0)], [['if', ldu8(['i32.add', 'xv', 'ci']), [
                  ['set', 'x', ldf(at('r', 'ci', 3))], ['set', 'k', ldf(at('kap', 'ci', 3))],
                  ['set', 'sA', mul('x', 'k')], ['set', 'sB', mul('x', sub(['f64', 1], 'k'))], ['set', 'sR', 'x']]]]],
                ['set', 'i', ldi(at('to', 'b', 2))], ['set', 'p', at('out', 'i', 3)],
                ...(() => {
                  const W = (cT, cum, gT, grp, same) => add(sub(sub(cT, ldf(at(cum, 'h', 3))), ldf(at(cum, 'l', 3))),
                    ['f64.div', add(sub(sub(gT, ldf(at(grp, 'h', 3))), ldf(at(grp, 'l', 3))), same), ['f64', 2]]);
                  const A = (tt, all, same) => add(sub(sub(tt, ldf(at(all, 'h', 3))), ldf(at(all, 'l', 3))), same);
                  return [
                    ['set', 'o', add(ldf('p'), mul('sc', sub(mul('potF', W('cTA', 'cA', 'gTA', 'gA', 'sA')), mul(['f64', 0], A('ttA', 'lA', 'sA')))))],
                    ['set', 'o', add('o', mul('sc', sub(mul(['f64', 0], W('cTB', 'cB', 'gTB', 'gB', 'sB')), mul('nPotF', A('ttB', 'lB', 'sB')))))],
                    stf('p', add('o', mul('sc', sub(mul(['f64', 0], W('cTR', 'cR', 'gTR', 'gR', 'sR')), mul('myIn', A('ttR', 'lR', 'sR')))))),
                  ];
                })(),
                ['set', 'b', ['i32.add', 'b', I(1)]]],
              ['for', 'j', 'a', 'a2', 1,
                ...['gA', 'gB', 'gR'].flatMap((g) => [stf(at(g, ldu8(['i32.add', 'xh', 'j']), 3), ['f64', 0]), stf(at(g, ldu8(['i32.add', 'xl', 'j']), 3), ['f64', 0])])]]];
        })()] },
    // Flop solver river bets (riverExtra): the showdown sweep of showTurn with each hand's call
    // and bet probabilities (floats, in score order like xh/xl). out[to[b]] += sc * (w * tb *
    // below - lose * tc * above), w = win * wk[to[b]] when wk is not 0, else win.
    { name: 'riverFlop', params: [...P('r out xo xs xh xl no xc xb to ts th tl nt tc tb wk cumC cumB grpB allB'), ['sc', 'f64'], ['win', 'f64'], ['lose', 'f64']],
      locals: [...P('j a b a2 i h l s p'), ...['x', 'y', 'z', 'tB', 'cC', 'cB', 'gB', 'w'].map((n) => [n, 'f64'])],
      body: [
        ['for', 'j', I(0), I(52), 1, stf(at('cumC', 'j', 3), ['f64', 0]), stf(at('cumB', 'j', 3), ['f64', 0]), stf(at('allB', 'j', 3), ['f64', 0])],
        ['set', 'tB', ['f64', 0]],
        ['for', 'j', I(0), 'no', 1,
          ['set', 'x', mul(ldf(at('r', ldi(at('xo', 'j', 2)), 3)), ldf32(at('xb', 'j', 2)))], ['set', 'tB', add('tB', 'x')],
          ['set', 'p', at('allB', ldu8(['i32.add', 'xh', 'j']), 3)], stf('p', add(ldf('p'), 'x')),
          ['set', 'p', at('allB', ldu8(['i32.add', 'xl', 'j']), 3)], stf('p', add(ldf('p'), 'x'))],
        ['set', 'a', I(0)], ['set', 'b', I(0)], ['set', 'cC', ['f64', 0]], ['set', 'cB', ['f64', 0]],
        ['while', ['i32.lt_s', 'b', 'nt'],
          ['set', 's', ldi(at('ts', 'b', 2))],
          ['while', ['i32.lt_s', ldi(at('xs', 'a', 2)), 's'],
            ['set', 'x', ldf(at('r', ldi(at('xo', 'a', 2)), 3))],
            ['set', 'y', mul('x', ldf32(at('xc', 'a', 2)))], ['set', 'z', mul('x', ldf32(at('xb', 'a', 2)))],
            ['set', 'cC', add('cC', 'y')],
            ['set', 'p', at('cumC', ldu8(['i32.add', 'xh', 'a']), 3)], stf('p', add(ldf('p'), 'y')),
            ['set', 'p', at('cumC', ldu8(['i32.add', 'xl', 'a']), 3)], stf('p', add(ldf('p'), 'y')),
            ['set', 'cB', add('cB', 'z')],
            ['set', 'p', at('cumB', ldu8(['i32.add', 'xh', 'a']), 3)], stf('p', add(ldf('p'), 'z')),
            ['set', 'p', at('cumB', ldu8(['i32.add', 'xl', 'a']), 3)], stf('p', add(ldf('p'), 'z')),
            ['set', 'a', ['i32.add', 'a', I(1)]]],
          ['set', 'a2', 'a'], ['set', 'gB', ['f64', 0]],
          ['while', ['i32.eq', ldi(at('xs', 'a2', 2)), 's'],
            ['set', 'z', mul(ldf(at('r', ldi(at('xo', 'a2', 2)), 3)), ldf32(at('xb', 'a2', 2)))], ['set', 'gB', add('gB', 'z')],
            ['set', 'p', at('grpB', ldu8(['i32.add', 'xh', 'a2']), 3)], stf('p', add(ldf('p'), 'z')),
            ['set', 'p', at('grpB', ldu8(['i32.add', 'xl', 'a2']), 3)], stf('p', add(ldf('p'), 'z')),
            ['set', 'a2', ['i32.add', 'a2', I(1)]]],
          ['while', ['i32.eq', ldi(at('ts', 'b', 2)), 's'],
            ['set', 'i', ldi(at('to', 'b', 2))],
            ['set', 'h', ldu8(['i32.add', 'th', 'b'])], ['set', 'l', ldu8(['i32.add', 'tl', 'b'])],
            ['set', 'w', 'win'],
            ['if', 'wk', [['set', 'w', mul('win', ldf(at('wk', 'i', 3)))]]],
            ['set', 'p', at('out', 'i', 3)],
            stf('p', add(ldf('p'), mul('sc', sub(
              mul(mul('w', ldf32(at('tb', 'b', 2))), sub(sub('cC', ldf(at('cumC', 'h', 3))), ldf(at('cumC', 'l', 3)))),
              mul(mul('lose', ldf32(at('tc', 'b', 2))),
                sub(sub(sub(sub('tB', ldf(at('allB', 'h', 3))), ldf(at('allB', 'l', 3))),
                  sub(sub('cB', ldf(at('cumB', 'h', 3))), ldf(at('cumB', 'l', 3)))),
                sub(sub('gB', ldf(at('grpB', 'h', 3))), ldf(at('grpB', 'l', 3))))))))),
            ['set', 'b', ['i32.add', 'b', I(1)]]],
          ['for', 'j', 'a', 'a2', 1,
            stf(at('grpB', ldu8(['i32.add', 'xh', 'j']), 3), ['f64', 0]), stf(at('grpB', ldu8(['i32.add', 'xl', 'j']), 3), ['f64', 0])]]] },
  ];

  // The kernels, the shared memory and a bump allocator over it (null without WebAssembly SIMD).
  let WK = null, wkTried = false, wkEnabled = true;
  function kernels() {
    if (!wkEnabled) return null;
    if (wkTried) return WK;
    wkTried = true;
    try {
      if (typeof WebAssembly !== 'object') return null;
      const bytes = wasmModule(KERNELS);
      if (!WebAssembly.validate(bytes)) return null;
      const mem = new WebAssembly.Memory({ initial: 16 });
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, { e: { m: mem } });
      WK = { k: inst.exports, mem, mod, top: 0, end: 0 };
    } catch (e) {
      WK = null;
    }
    return WK;
  }
  // Start a solve's allocations: room for `bytes` bytes (views from earlier solves become invalid).
  // False when the memory cannot grow that far; the solve then runs in plain JS.
  function arenaBegin(bytes) {
    const need = Math.ceil((bytes + 1024) / 65536);
    const have = WK.mem.buffer.byteLength / 65536;
    if (need > have) {
      try { WK.mem.grow(need - have); } catch (e) { return false; }
    }
    WK.top = 0;
    WK.end = WK.mem.buffer.byteLength;
    return true;
  }
  function arenaTake(bytes) {
    const off = WK.top;
    WK.top += Math.ceil(bytes / 16) * 16;
    if (WK.top > WK.end) throw new Error('kernel arena overflow');
    return off;
  }
  // Zeroed views (the memory is reused from solve to solve).
  const arenaF64 = (n) => new Float64Array(WK.mem.buffer, arenaTake(8 * n), n).fill(0);
  const arenaF32 = (n) => new Float32Array(WK.mem.buffer, arenaTake(4 * n), n).fill(0);
  const arenaI32 = (n) => new Int32Array(WK.mem.buffer, arenaTake(4 * n), n).fill(0);
  const arenaU8 = (n) => new Uint8Array(WK.mem.buffer, arenaTake(n), n).fill(0);
  const arenaBytes = (n, size) => Math.ceil((n * size) / 16) * 16;
  // A kernel instance with its own (zeroed) memory of `bytes` bytes, for one large solve: the
  // memory goes away with the solve instead of staying with the shared instance. Null when
  // there are no kernels or that much memory can't be had.
  function arenaOwn(bytes) {
    const K = kernels();
    if (!K) return null;
    try {
      const mem = new WebAssembly.Memory({ initial: Math.ceil((bytes + 1024) / 65536) });
      const k = new WebAssembly.Instance(K.mod, { e: { m: mem } }).exports;
      let top = 16;
      const take = (n) => {
        const o = top;
        top += Math.ceil(n / 16) * 16;
        if (top > mem.buffer.byteLength) throw new Error('kernel arena overflow');
        return o;
      };
      return {
        k, f64: (n) => new Float64Array(mem.buffer, take(8 * n), n), f32: (n) => new Float32Array(mem.buffer, take(4 * n), n),
        i32: (n) => new Int32Array(mem.buffer, take(4 * n), n), u8: (n) => new Uint8Array(mem.buffer, take(n), n),
      };
    } catch (e) {
      return null;
    }
  }

  // ---------- River solver ----------
  /*
   * Heads-up river spots get a small range-vs-range solve with Discounted CFR (the
   * real-time subgame solving behind Libratus and Pluribus), over a tree with a few bet
   * sizes and one raise. The opponent is pinned to their read: at every decision they
   * play the read's strategy with weight p (their exploitWeight) and an adaptive
   * strategy with weight 1 - p (a restricted Nash response). Hero's strategy is solved
   * for every hand in hero's range, so bluffs and bluff-catches come out balanced
   * against what the opponent could have.
   */
  const RIVER_ITERATIONS = 250;

  // The solvers' final pass reads each root option's EV for hero's hand. Below the root, hero
  // takes the best action at each decision (against the opponent's average strategy), so an
  // option is worth what it is worth if hero plays the rest of the hand well. With the average
  // strategy there instead, a line hero's hand never takes kept the strategy of the first few
  // iterations (close to uniform): a check that hero would check-fold showed up as a loss.
  function bestOf(vals, v, n) {
    for (let i = 0; i < n; i++) { let m = vals[0][i]; for (let a = 1; a < vals.length; a++) if (vals[a][i] > m) m = vals[a][i]; v[i] = m; }
  }
  function bestRows(V, M, nA, out, n) {
    for (let i = 0; i < n; i++) { let m = V[i]; for (let a = 1; a < nA; a++) if (V[a * M + i] > m) m = V[a * M + i]; out[i] = m; }
  }

  // Bets into hero's river check read stronger in the river solver's tree (CHECK_BET_TILT.tree, off: `input.checkBetTilt:
  // { tree: true }` turns it on; it lost in the simulator on 10 Nov, see CLAUDE.md): after hero checks first, the opponent
  // bets the read's betting range tilted by tau, as buildRange tilts it when hero then faces the bet (exp(8 tau (q - 0.5))
  // over the betting range, whose bottom 1 - vr are bluffs). Keeping the value bets, that is the bluffs x this factor
  // (0.29 at tau 0.3 and a 0.6 value share), so the bets after hero's check are stronger and the check-backs weaker.
  function checkBetBluffs(tau, vr) {
    if (!(Math.abs(tau) >= 1e-6)) return 1;
    const b = clamp(1 - vr, 0.02, 0.98), a = 8 * tau, b2 = (Math.exp(a * b) - 1) / (Math.exp(a) - 1);
    return (b2 / (1 - b2)) / (b / (1 - b));
  }
  function riverSolve(cfg) {
    const { board, heroCombo, heroW, oppW, oppStats, p, pot: P0, toCall, stack, heroFirst, bigBlind } = cfg;
    const strengths = cfg.strengths;
    // Hands that are possible on this board.
    const onBoard = new Uint8Array(52);
    board.forEach((c) => { onBoard[c] = 1; });
    const idx = [];
    for (let k = 0; k < NUM_COMBOS; k++) if (!onBoard[COMBO_HI[k]] && !onBoard[COMBO_LO[k]]) idx.push(k);
    const N = idx.length;
    const local = new Int32Array(NUM_COMBOS).fill(-1);
    idx.forEach((k, i) => { local[k] = i; });
    const hi = new Uint8Array(N), lo = new Uint8Array(N);
    const score = new Int32Array(N);
    setBoard(board, 5);
    for (let i = 0; i < N; i++) {
      hi[i] = COMBO_HI[idx[i]]; lo[i] = COMBO_LO[idx[i]];
      score[i] = scoreHole(hi[i], lo[i]);
    }
    const order = Array.from({ length: N }, (_, i) => i).sort((a, b) => score[a] - score[b]);
    const h0 = local[heroCombo];
    if (h0 < 0) return null;

    const rangeOf = (W) => {
      const r = new Float64Array(N);
      for (let i = 0; i < N; i++) r[i] = Math.max(0, W[idx[i]]);
      return r;
    };
    const wH = rangeOf(heroW), wO = rangeOf(oppW);
    // Keep hero's real hand in hero's range even if the range model missed it.
    let meanH = 0;
    for (let i = 0; i < N; i++) meanH += wH[i];
    meanH /= N;
    wH[h0] = Math.max(wH[h0], 0.25 * meanH, 1e-6);

    // Opponent's strength quantile inside their own range (for the read's strategy).
    const qO = rangeQuantiles(oppW, strengths.hs);
    // Share of all hands on this board that each hand beats (cfg.madeCall, RIVER_MADE_CALL).
    let qAll = null;
    if (cfg.madeCall > 0 || cfg.line || cfg.checkLine) {
      const U = new Float64Array(NUM_COMBOS);
      for (const k of idx) U[k] = 1;
      qAll = rangeQuantiles(U, strengths.hs);
    }
    const ties = boardPlayers(board);

    // Blocker-aware showdown masses: for each hand, the other side's reach that is below,
    // tied with and above it, and the total, skipping hands that share a card.
    const tot = new Float64Array(N);
    const cum = new Float64Array(52), grp = new Float64Array(52), all = new Float64Array(52);
    // Hands in showdown order (cards and tie groups precomputed), so the loop below does no searching.
    const oHi = new Uint8Array(N), oLo = new Uint8Array(N), gEnd = new Int32Array(N), rs = new Float64Array(N);
    for (let j = 0; j < N; j++) { oHi[j] = hi[order[j]]; oLo[j] = lo[order[j]]; }
    for (let g = 0; g < N;) {
      let e = g;
      const s = score[order[g]];
      while (e < N && score[order[e]] === s) e++;
      gEnd[g] = e;
      g = e;
    }
    // Showdown value of every hand against reach r (pot potF, `inv` chips put in by the side
    // being valued), written straight into v: potF * (below + tie / 2) - inv * total.
    function showValues(r, v, potF, inv) {
      cum.fill(0); all.fill(0);
      let T = 0, cT = 0;
      for (let i = 0; i < N; i++) { const x = r[i]; T += x; all[hi[i]] += x; all[lo[i]] += x; }
      for (let j = 0; j < N; j++) rs[j] = r[order[j]];
      let g = 0;
      while (g < N) {
        const e = gEnd[g];
        if (e === g + 1) {
          // A hand with no ties: the general formula's tie mass is exactly 0 here.
          const i = order[g], h = oHi[g], l = oLo[g], x = rs[g];
          const bl = cT - cum[h] - cum[l], tie = 0;
          v[i] = potF * (bl + tie / 2) - inv * (T - all[h] - all[l] + x);
          cT += x; cum[h] += x; cum[l] += x;
          g = e;
          continue;
        }
        let gT = 0;
        for (let j = g; j < e; j++) { const x = rs[j]; gT += x; grp[oHi[j]] += x; grp[oLo[j]] += x; }
        for (let j = g; j < e; j++) {
          const i = order[j], h = oHi[j], l = oLo[j], x = rs[j];
          v[i] = potF * ((cT - cum[h] - cum[l]) + (gT - grp[h] - grp[l] + x) / 2) - inv * (T - all[h] - all[l] + x);
        }
        for (let j = g; j < e; j++) { const x = rs[j], h = oHi[j], l = oLo[j]; cT += x; cum[h] += x; cum[l] += x; grp[h] = 0; grp[l] = 0; }
        g = e;
      }
    }
    // Value g * (the other side's reach not sharing a card) for every hand.
    function foldValues(r, v, g) {
      all.fill(0);
      let T = 0;
      for (let i = 0; i < N; i++) { const x = r[i]; T += x; all[hi[i]] += x; all[lo[i]] += x; }
      for (let i = 0; i < N; i++) v[i] = g * (T - all[hi[i]] - all[lo[i]] + r[i]);
    }
    function totals(r) {
      all.fill(0);
      let T = 0;
      for (let i = 0; i < N; i++) { T += r[i]; all[hi[i]] += r[i]; all[lo[i]] += r[i]; }
      for (let i = 0; i < N; i++) tot[i] = T - all[hi[i]] - all[lo[i]] + r[i];
    }

    // ----- tree -----
    const round = (x) => roundChips(x, bigBlind);
    const st5 = streetStats(oppStats, 5);
    const oppBetFrac = clamp(oppStats.betSize || 0.6, 0.33, 1.5);
    // The read's strategy for the opponent at one of their decisions, per hand.
    // vsRaise: hero raised their bet. A player who bet keeps their value hands and gives
    // up most bluffs, whatever their general fold-to-bet rate is.
    const lineShifts = new Map();
    function fixedStrategy(acts, facingFrac, vsRaise, afterCheck, facingChips) {
      const bf = clamp(st5.betFreq, 0.05, 0.9), vrB = valueShare(oppStats, oppBetFrac);
      // RIVER_LINE: the line their answer to hero's bet follows (by hand strength, rising with the bet in big blinds).
      const LN = cfg.line && facingFrac != null && !vsRaise && qAll ? cfg.line : null;
      const lineL = LN ? Math.log(Math.max(1, facingChips / Math.max(1e-9, bigBlind)) / LN.bb0) : 0;
      let lineT = LN ? LN.a + LN.b * lineL : 0;
      // The player's own offset (RIVER_LINE.own): their line moves so its fold over their range moves by u.
      if (LN && LN.u) {
        const key = Math.round(facingChips * 100);
        if (!lineShifts.has(key)) {
          const ab = new Float64Array(N), hc = COMBO_HI[heroCombo], lc = COMBO_LO[heroCombo];
          const ww = new Float64Array(N);
          for (let i = 0; i < N; i++) { ab[i] = qAll[idx[i]]; ww[i] = hi[i] === hc || hi[i] === lc || lo[i] === hc || lo[i] === lc ? 0 : wO[i]; }
          lineShifts.set(key, riverLineShift(lineT, LN.w, LN.u, ww, ab, N));
        }
        lineT += lineShifts.get(key);
      }
      const nA = acts.length, s = new Float64Array(nA * N);
      // Everything that does not depend on the hand, worked out once per decision.
      const vr = valueShare(oppStats, oppBetFrac);
      const foldCut = facingFrac != null && !vsRaise ? (cfg.aggScale || 1) * foldAtSize(oppStats, facingFrac, 5) : 0;
      // Only short raises (they owe under a quarter of the pot: an all-in a little over the call); the
      // fold-to-bet curve is not a betting range's answer to a full raise.
      const raiseCut = facingFrac != null && facingFrac < 0.25 && vsRaise && cfg.raisePrice !== false ? (cfg.aggScale || 1) * foldAtSize(oppStats, facingFrac, 5) : null;
      const raiseQ = 1 - clamp(st5.raiseFreq, 0.02, 0.3);
      const kinds = acts.map((a) => a.kind);
      // Facing a bet, the action after the fold is the call (kind 'allin' when it takes their stack) and the one after it
      // the raise, also when that raise is all-in (kind 'allin'). Until v1.8.52 only kind 'raise' counted as one
      // (cfg.allinRaise false, input.riverAllinRaise: false): whenever the pot-size raise over hero's bet was all-in (a
      // stack of up to 4 pots for a pot-size bet, 3 for two thirds, 2 for a third), the call and the all-in each got the
      // whole continuing range, so the read shoved half of every hand it continued with. The turn and flop solvers
      // mark the call (isCall) and never had this.
      const allinRaise = cfg.allinRaise !== false;
      const callIdx = allinRaise && facingFrac != null ? kinds.findIndex((k) => k !== 'fold') : -1;
      const isRaise = (j) => (allinRaise ? j > callIdx : kinds[j] === 'raise');
      const hasRaise = allinRaise ? callIdx >= 0 && nA > callIdx + 1 : kinds.includes('raise');
      const pr = new Float64Array(nA);
      const bluffM = afterCheck ? checkBetBluffs(cfg.checkBet || 0, vr) : 1;
      const readBet = (q) => { const pV = sigmoid((q - (1 - bf * vr)) / 0.035), pB = pV + (1 - pV) * sigmoid((bf * (1 - vr) - q) / 0.035) * bluffM; return bluffM > 1 ? Math.min(1, pB) : pB; };
      // RIVER_CHECK_LINE: after hero's check their bet follows the line by hand strength, at the read's rate over the range.
      const CL = cfg.checkLine && afterCheck && facingFrac == null && qAll ? cfg.checkLine : null;
      let clShift = 0;
      if (CL) {
        const hc = COMBO_HI[heroCombo], lc = COMBO_LO[heroCombo], ww = new Float64Array(N), ab = new Float64Array(N);
        let W = 0, M = 0;
        for (let i = 0; i < N; i++) {
          ab[i] = qAll[idx[i]];
          ww[i] = hi[i] === hc || hi[i] === lc || lo[i] === hc || lo[i] === lc ? 0 : wO[i];
          if (ww[i] > 0) { W += ww[i]; M += ww[i] * readBet(qO[idx[i]]); }
        }
        clShift = checkLineShift(CL, ww, ab, N, W > 0 ? M / W : 0.5);
      }
      for (let i = 0; i < N; i++) {
        const q = qO[idx[i]];
        if (facingFrac == null) {
          const pBet = CL ? checkLineBet(CL, qAll[idx[i]], clShift) : readBet(q);
          for (let j = 0; j < nA; j++) pr[j] = kinds[j] === 'check' ? 1 - pBet : pBet / Math.max(1, nA - 1);
        } else {
          let pCont;
          if (vsRaise && toCall > 0) {
            // Their range here is their betting range: fold the weakest (1 - valueShare) of it, and at least
            // cfg.raiseFold of it against a pot-size raise (RIVER_RAISE_FOLD), less for a smaller (all-in) raise.
            pCont = sigmoid((q - Math.max(0.9 * (1 - vrB), (cfg.raiseFold || 0) * Math.min(1, facingFrac))) / 0.04);
          } else if (vsRaise) {
            // They bet inside the tree: value hands continue, bluffs mostly fold.
            pCont = q >= 1 - bf * vrB ? 1 : q < bf * (1 - vrB) ? 0.1 : 0.5;
          } else if (LN) {
            // RIVER_LINE: by the hand's share of all hands on the board, the line rising with the bet in big blinds.
            pCont = sigmoid((qAll[idx[i]] - lineT) / LN.w);
          } else {
            pCont = sigmoid((q - foldCut) / 0.04);
            // Facing hero's bet, made hands call whatever the read's cut (RIVER_MADE_CALL).
            if (qAll && cfg.madeCall > 0) pCont = 1 - (1 - pCont) * sigmoid((cfg.madeCall - qAll[idx[i]]) / 0.03);
          }
          // A short raise folds no more of the range than a bet of the same price would: an all-in for a chip
          // more than the call (4 Nov log, QQ facing 40 into 208 with 41 behind) was folded to like a full raise.
          if (vsRaise && raiseCut != null) pCont = Math.max(pCont, sigmoid((q - raiseCut) / 0.04));
          if (ties && ties[idx[i]]) pCont = 1;
          const pRaise = sigmoid((q - raiseQ) / 0.03);
          for (let j = 0; j < nA; j++) {
            if (kinds[j] === 'fold') pr[j] = 1 - pCont;
            else if (isRaise(j)) pr[j] = pCont * pRaise;
            else pr[j] = pCont * (hasRaise ? 1 - pRaise : 1);
          }
        }
        let t = 0;
        for (let j = 0; j < nA; j++) t += pr[j];
        for (let j = 0; j < nA; j++) s[j * N + i] = t > 0 ? pr[j] / t : 1 / nA;
      }
      return s;
    }

    function node(player, hIn, oIn, facing, raisesLeft, lastToAct, vsRaise) {
      const potNow = P0 + hIn + oIn;
      const myIn = player === 0 ? hIn : oIn;
      const left = stack - myIn;
      const acts = [];
      const kids = [];
      const add = (a, child) => { if (!acts.some((x) => x.kind === a.kind && Math.abs(x.amount - a.amount) < 1e-9)) { acts.push(a); kids.push(child); } };
      const after = (amt) => (player === 0 ? [hIn + amt, oIn] : [hIn, oIn + amt]);
      if (facing > 0) {
        add({ kind: 'fold', amount: 0 }, { term: 'fold', winner: 1 - player, hIn, oIn });
        const c = Math.min(facing, left);
        const [h2, o2] = after(c);
        const leafS = { term: 'show', hIn: h2, oIn: o2 };
        // Multiway: when the field calls hero's bet, the other callers' chips (cfg.overcall:
        // expected callers given that someone calls) go into the pot as well.
        if (player === 1 && oIn === 0 && cfg.overcall) {
          const m = cfg.overcall(facing / Math.max(1e-9, potNow - facing));
          if (m > 1) leafS.x = (m - 1) * c;
        }
        add({ kind: c >= left ? 'allin' : 'call', amount: c }, leafS);
        if (raisesLeft > 0 && left > facing) {
          const r = Math.min(left, round(facing + (potNow + facing)));
          const [h3, o3] = after(r);
          add({ kind: r >= left ? 'allin' : 'raise', amount: r, frac: (r - facing) / (potNow + facing) }, () => node(1 - player, h3, o3, r - facing, raisesLeft - 1, true, true));
        }
      } else {
        add({ kind: 'check', amount: 0 }, lastToAct ? { term: 'show', hIn, oIn } : () => node(1 - player, hIn, oIn, 0, raisesLeft, true));
        const fracs = player === 0 ? [0.33, 0.66, 1] : [oppBetFrac];
        for (const f of fracs) {
          const b = Math.min(left, Math.max(bigBlind, round(f * potNow))); // a bet is at least the big blind
          if (b <= 0) continue;
          const [h2, o2] = after(b);
          add({ kind: b >= left ? 'allin' : 'bet', amount: b, frac: b / potNow }, () => node(1 - player, h2, o2, b, raisesLeft, true));
        }
      }
      const n = { player, acts, kids: kids.map((k) => (typeof k === 'function' ? k() : k)), hIn, oIn };
      const nA = acts.length;
      n.regret = new Float64Array(nA * N);
      n.sum = new Float64Array(nA * N);
      // Work buffers, reused on every visit (each node is visited once per traversal).
      n.s = new Float64Array(nA * N);
      n.v = new Float64Array(N);
      n.reach = n.kids.map(() => new Float64Array(N));
      if (player === 1) {
        // The opponent never opens the river in this tree, so their unopened node is always after hero's check.
        n.fixed = fixedStrategy(acts, facing > 0 ? facing / (potNow - facing) : null, !!vsRaise, facing <= 0, facing);
        n.pFixed = n.fixed.map((x) => p * x);
      }
      n.sIter = 0;
      return n;
    }
    const root = toCall > 0 ? node(0, 0, 0, toCall, 1, true) : node(0, 0, 0, 0, 1, !heroFirst);
    // Terminal nodes get their own value buffer too.
    (function addBuffers(n) {
      for (const k of n.kids) { if (k.term) k.v = new Float64Array(N); else addBuffers(k); }
    })(root);

    // ----- Discounted CFR: positive regrets discounted by t^1.5/(t^1.5+1), negative regrets
    // reset to zero (as in CFR+), average strategy weighted by (t/(t+1))^2 -----
    function strategy(n, out) {
      const nA = n.acts.length, regret = n.regret;
      for (let i = 0; i < N; i++) {
        let t = 0;
        for (let a = 0; a < nA; a++) { const r = regret[a * N + i]; if (r > 0) t += r; }
        for (let a = 0; a < nA; a++) {
          const r = regret[a * N + i];
          out[a * N + i] = t > 0 ? (r > 0 ? r / t : 0) : 1 / nA;
        }
      }
      if (n.player === 1) { const pf = n.pFixed, q = 1 - p; for (let j = 0; j < nA * N; j++) out[j] = pf[j] + q * out[j]; }
      return out;
    }
    let iter = 0;
    // Returns the node's value buffer (valid until the node is visited again).
    function cfr(n, trav, rH, rO, avg) {
      if (n.term) {
        const v = n.v;
        const potF = n.x ? P0 + n.hIn + n.oIn + n.x : P0 + n.hIn + n.oIn;
        if (n.term === 'fold') {
          const heroGain = n.winner === 0 ? P0 + n.oIn : -n.hIn;
          foldValues(trav === 0 ? rO : rH, v, trav === 0 ? heroGain : P0 - heroGain);
        } else {
          // For the opponent the same formula holds from their side: they win the pot when
          // the hero hand is below theirs. (Zero-sum up to the sunk pot.)
          showValues(trav === 0 ? rO : rH, v, potF, trav === 0 ? n.hIn : n.x ? n.oIn + n.x : n.oIn);
        }
        return v;
      }
      const nA = n.acts.length;
      const s = n.s;
      if (avg) {
        const sum = n.sum;
        for (let i = 0; i < N; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * N + i];
          for (let a = 0; a < nA; a++) s[a * N + i] = t > 0 ? sum[a * N + i] / t : 1 / nA;
        }
      } else if (n.player === 0 || n.sIter !== iter) {
        // The opponent's regrets only change in their own traversal (the second one), so the
        // strategy worked out in hero's traversal of this iteration is still current there.
        strategy(n, s);
        if (n.player === 1) n.sIter = iter;
      }
      const v = n.v;
      v.fill(0);
      const own = n.player === trav;
      const vals = own ? [] : null;
      const base = n.player === 0 ? rH : rO;
      for (let a = 0; a < nA; a++) {
        const r2 = n.reach[a];
        const off = a * N;
        for (let i = 0; i < N; i++) r2[i] = base[i] * s[off + i];
        const va = n.player === 0 ? cfr(n.kids[a], trav, r2, rO, avg) : cfr(n.kids[a], trav, rH, r2, avg);
        if (own) { vals.push(va); for (let i = 0; i < N; i++) v[i] += s[off + i] * va[i]; }
        else for (let i = 0; i < N; i++) v[i] += va[i];
      }
      if (own && avg && n.player === 0) bestOf(vals, v, N);
      if (own && !avg) {
        const pos = Math.pow(iter, 1.5) / (Math.pow(iter, 1.5) + 1);
        const w = Math.pow(iter / (iter + 1), 2);
        const reach = n.player === 0 ? rH : rO;
        const regret = n.regret, sum = n.sum;
        for (let a = 0; a < nA; a++) {
          const va = vals[a];
          for (let i = 0; i < N; i++) {
            const j = a * N + i;
            const r = regret[j];
            regret[j] = (r > 0 ? r * pos : 0) + va[i] - v[i];
            sum[j] = sum[j] * w + reach[i] * s[j];
          }
        }
      }
      if (own && avg) n.vals = vals.map((x) => x.slice());
      return v;
    }

    // ----- the same CFR with the WebAssembly kernels: every buffer moves into the kernel
    // memory with rows padded to an even length Np (the padding stays zero) -----
    let KK = kernels();
    const Np = N + (N & 1);
    let wHk = null, wOk = null, kv = null;
    if (KK) {
      const B = arenaBytes, D = 8;
      let bytes = 2 * B(Np, D) + 4 * B(N, 1) + 2 * B(N, 4) + B(N, D) + 3 * B(52, D);
      (function size(n) {
        for (const k of n.kids) {
          if (k.term) { bytes += B(Np, D); continue; }
          const nA = k.acts.length;
          bytes += 4 * B(nA * Np, D) + B(Np, D) + nA * B(Np, D);
          size(k);
        }
      })({ kids: [root] });
      if (!arenaBegin(bytes)) KK = null;
    }
    if (KK) {
      wHk = arenaF64(Np); wHk.set(wH);
      wOk = arenaF64(Np); wOk.set(wO);
      const u8 = (x) => { const a = arenaU8(N); a.set(x); return a.byteOffset; };
      const i32 = (x) => { const a = arenaI32(N); a.set(x); return a.byteOffset; };
      kv = {
        hi: u8(hi), lo: u8(lo), oHi: u8(oHi), oLo: u8(oLo), order: i32(order), gEnd: i32(gEnd),
        rs: arenaF64(N).byteOffset, cum: arenaF64(52).byteOffset, all: arenaF64(52).byteOffset, grp: arenaF64(52).byteOffset,
      };
      (function move(n) {
        for (const k of n.kids) {
          if (k.term) { k.v = arenaF64(Np); continue; }
          const nA = k.acts.length;
          k.regret = arenaF64(nA * Np); k.sum = arenaF64(nA * Np); k.s = arenaF64(nA * Np);
          const pf = arenaF64(nA * Np);
          if (k.pFixed) for (let a = 0; a < nA; a++) pf.set(k.pFixed.subarray(a * N, (a + 1) * N), a * Np);
          k.pFixed = pf;
          k.v = arenaF64(Np);
          k.reach = k.kids.map(() => arenaF64(Np));
          move(k);
        }
      })({ kids: [root] });
    }
    function cfrK(n, trav, rH, rO, avg) {
      const k = KK.k;
      if (n.term) {
        const v = n.v;
        const r = trav === 0 ? rO : rH;
        if (n.term === 'fold') {
          const heroGain = n.winner === 0 ? P0 + n.oIn : -n.hIn;
          k.foldRiver(r.byteOffset, v.byteOffset, N, trav === 0 ? heroGain : P0 - heroGain, kv.hi, kv.lo, kv.all);
        } else {
          k.showRiver(r.byteOffset, v.byteOffset, N, n.x ? P0 + n.hIn + n.oIn + n.x : P0 + n.hIn + n.oIn, trav === 0 ? n.hIn : n.x ? n.oIn + n.x : n.oIn,
            kv.hi, kv.lo, kv.order, kv.oHi, kv.oLo, kv.gEnd, kv.rs, kv.cum, kv.all, kv.grp);
        }
        return v;
      }
      const nA = n.acts.length;
      const s = n.s, so = s.byteOffset, row = 8 * Np;
      if (avg) {
        const sum = n.sum;
        for (let i = 0; i < N; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * Np + i];
          for (let a = 0; a < nA; a++) s[a * Np + i] = t > 0 ? sum[a * Np + i] / t : 1 / nA;
        }
      } else if (n.player === 0 || n.sIter !== iter) {
        k.strategyDiv(n.regret.byteOffset, so, nA, Np, n.player === 1 ? n.pFixed.byteOffset : 0, 1 - p, 1 / nA);
        if (n.player === 1) n.sIter = iter;
      }
      const v = n.v;
      v.fill(0);
      const own = n.player === trav;
      const vals = own ? [] : null;
      const base = n.player === 0 ? rH : rO;
      for (let a = 0; a < nA; a++) {
        const r2 = n.reach[a];
        k.mul(r2.byteOffset, base.byteOffset, so + a * row, Np);
        const va = n.player === 0 ? cfrK(n.kids[a], trav, r2, rO, avg) : cfrK(n.kids[a], trav, rH, r2, avg);
        if (own) { vals.push(va); k.addMul(v.byteOffset, so + a * row, va.byteOffset, Np); }
        else k.addTo(v.byteOffset, va.byteOffset, Np);
      }
      if (own && avg && n.player === 0) bestOf(vals, v, N);
      if (own && !avg) {
        const pos = Math.pow(iter, 1.5) / (Math.pow(iter, 1.5) + 1);
        const w = Math.pow(iter / (iter + 1), 2);
        const ro = n.regret.byteOffset, sm = n.sum.byteOffset;
        for (let a = 0; a < nA; a++) k.regretRiver(ro + a * row, sm + a * row, vals[a].byteOffset, v.byteOffset, base.byteOffset, so + a * row, Np, pos, w);
      }
      if (own && avg) n.vals = vals.map((x) => x.slice());
      return v;
    }

    const iterations = cfg.iterations || RIVER_ITERATIONS;
    const run = KK ? cfrK : cfr, rH0 = KK ? wHk : wH, rO0 = KK ? wOk : wO, S = KK ? Np : N;
    for (iter = 1; iter <= iterations; iter++) {
      run(root, 0, rH0, rO0, false);
      run(root, 1, rH0, rO0, false);
    }
    // Final pass with average strategies: EV of each root action for hero's real hand.
    run(root, 0, rH0, rO0, true);
    totals(wO);
    const norm = tot[h0] > 0 ? tot[h0] : 1;
    let t = 0;
    for (let a = 0; a < root.acts.length; a++) t += root.sum[a * S + h0];
    // The opponent's chance to fold to each of hero's root bets (their average strategy over
    // their range, without hands that share a card with hero's): a readout, not used by the advice.
    const foldOf = (kid) => {
      if (!kid || kid.term || kid.player !== 1) return null;
      const fi = kid.acts.findIndex((a) => a.kind === 'fold');
      if (fi < 0) return null;
      const nA = kid.acts.length, sum = kid.sum;
      let w = 0, f = 0;
      for (let i = 0; i < N; i++) {
        if (hi[i] === hi[h0] || hi[i] === lo[h0] || lo[i] === hi[h0] || lo[i] === lo[h0]) continue;
        const r = wO[i];
        if (!(r > 0)) continue;
        let tt = 0;
        for (let a = 0; a < nA; a++) tt += sum[a * S + i];
        w += r; f += r * (tt > 0 ? sum[fi * S + i] / tt : 1 / nA);
      }
      return w > 0 ? f / w : null;
    };
    return {
      iterations,
      actions: root.acts.map((a, j) => ({
        kind: a.kind, amount: a.amount, frac: a.frac,
        freq: t > 0 ? root.sum[j * S + h0] / t : 1 / root.acts.length,
        ev: root.vals[j][h0] / norm,
        foldP: foldOf(root.kids[j]),
      })),
    };
  }


  // ---------- Turn solver (computer mode) ----------
  /*
   * Heads-up turn spots on the computer: the turn and the river are solved together with
   * Discounted CFR. Every turn line that sees a river leads to a river subgame for each of
   * the 48 possible river cards (built when first needed); each iteration samples a few
   * river cards per line (chance sampling), and the final pass for the advice uses every
   * card. Turn: hero bets 50% or 100% pot, the opponent their usual size, one raise. River:
   * out of position first, hero bets 66% pot, the opponent their size, one raise. The
   * opponent plays the read's strategy with weight p, as in the river solver; on the river
   * that strategy is applied to the range the read would bring there along that line.
   * Hero's and the opponent's hands are indexed separately (each range without its
   * negligible hands), which keeps the arrays short.
   */
  const TURN_ITERATIONS = 300;
  // The read's lines in the heads-up turn solver (TURN_LINES; input.turnLines: true turns it on, an object turns it on and
  // replaces parts, false keeps it off). Without it the opponent's fixed strategy at the start of each river (and the turn)
  // splits its range by strength (bet above a cut, check below), while the read's ranges (buildRange, applyAction), which
  // the river solver plays against, keep a slow-play floor and range noise in every line and tilt each line by its learned
  // and chips-in tilts. So the turn solver's river after a check held fewer strong hands than the river solver's, and its
  // values after a check or a call were too high. On: at the opponent's first action of the river and the turn each line's
  // weights are the read's for that line, scaled to the line's frequency (line, lineTurn; lineModel), an answer to hero's
  // river bet ranks hands inside the range that reached it (rq), in position the river card retilts the range by river
  // strength with the line's tilt (retilt; out of position the turn's chips and betting tilts, tiltAhead), and answers to
  // hero's turn bets rank draws as buildRange's call ranges do (respDraw 2). Off: alone it lost in the simulator (v16r
  // -2.7 +- 4.5, v17r -11.6 +- 9.5 bb/100); with riverValue on v18r it added +7.5 +- 4.7 over riverValue alone, and
  // riverValue lost (CLAUDE.md, Tried and kept off 10-11 Dec).
  // TURN_LINES.band (null; e.g. { band: [0.5, 0.7], bandOop: true }): the read's lines only where hero's turn equity
  // against the opponent's range (over every river card, inside the turn solver) is in [lo, hi), and with bandOop only
  // where hero is first to act out of position with nothing to call; elsewhere the turn solve is main's, bit for bit.
  // From the turn oracle (11 Dec, v19r bots): main over-rates out-of-position turn checks with 0.5-0.7 equity, the turn
  // solver's river after a check-check about 5bb a decision too high (the bots' check-backs are stronger than the tree's),
  // and turnLines was +0.46 +- 0.17bb a decision there and lost with strong hands and in position.
  // TURN_RAISE (off; input.turnRaise: a number sets mul, an object replaces fields): in the heads-up turn solver, an
  // opponent facing hero's bet raises the top raiseFreq x mul of their range instead of the top raiseFreq (turn nodes, and
  // river nodes when streets has 5).
  // TURN_RAISE.own (per player; null keeps the group's mul for everyone): mul moves by exp(u), fitted on the player's own first
  // answers to hero's heads-up turn bets (tally.tnAns: { y 0 fold / 1 call / 2 raise, f, ck, eq }), with a guard only those
  // with hero's equity at or over it. Each answer's raise is read as predictAction's heads-up raise at its size and line x
  // mul x exp(u); u has a normal prior, sd own.tau (Newton steps). Returns { mul (0.1 to 1.5), u, n }.
  const TURN_RAISE = { mul: 0.5, streets: [4], guard: null, own: null };
  function turnRaiseOwn(stats, TRS, list) {
    const own = TRS.own;
    if (!own || !(own.tau > 0) || !Array.isArray(list) || !list.length) return { mul: TRS.mul, u: 0, n: 0 };
    const base = Object.assign({}, stats, { betOdds: null, commitOdds: null, eqFoldOdds: null, ansOdds: null, foldShift: 0 });
    const obs = [];
    for (const a of list.slice(-(own.max || 120))) {
      if (!a || !(a.f > 0) || (TRS.guard > 0 && !(a.eq != null && a.eq >= TRS.guard))) continue;
      const pa = predictAction(base, { kind: 'face', n: 4, frac: a.f, mw: false, checked: a.ck ? true : false });
      obs.push({ r: clamp(pa.raise / Math.max(1e-9, pa.fold + pa.call + pa.raise), 0.005, 0.6), y: a.y === 2 ? 1 : 0 });
    }
    if (!obs.length) return { mul: TRS.mul, u: 0, n: 0 };
    const prec = 1 / (own.tau * own.tau);
    let u = 0;
    for (let it = 0; it < 10; it++) {
      // q = r x m with m = mul x exp(u): dq/du = q; log-likelihood y log q + (1 - y) log(1 - q).
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = clamp(o.r * TRS.mul * Math.exp(u), 1e-4, 0.95); g += o.y - (1 - o.y) * q / (1 - q); h -= (1 - o.y) * q / ((1 - q) * (1 - q)); }
      u = clamp(u - g / h, -1.6, 1.1);
    }
    return { mul: clamp(TRS.mul * Math.exp(u), 0.1, 1.5), u, n: obs.length };
  }
  // AFTER_CALL_TREE (off; input.afterCallTree: true turns it on, an object replaces fields): in the turn solver's river
  // subgames after the opponent only called hero's turn bet (no bet of theirs on the flop or turn), their first river
  // action bets at these odds of their river rate: `lead` when they act first (hero in position), `stab` when hero
  // checked first, with `bluff` of the read's bluff share (READ_PRIORS.home.afterCall's bluff part). Logs (all to 11 Dec,
  // heads-up, every chance scored against the read's P(bet)): leads after calling hero's turn bet 0.238 where the read
  // says 0.458 (n 101, odds 0.35; halves 0.39 / 0.31), bets after his river check 0.406 against 0.470 (n 64, odds 0.75).
  // Without it the tree's caller leads and stabs the river at their whole river rate (0.48 in the tree).
  // `guard` (0 = none): value only. Where hero's turn equity against the opponent's range (over every river card) is under
  // it, the solve runs without AFTER_CALL_TREE (main's tree, bit for bit), so it can't add a bet with a weak hand.
  // `shown` (heads-up; false = off): the same guard on the equity the advice shows (the Monte Carlo's share). Where the
  // solve used AFTER_CALL_TREE and that share is under `guard`, the turn is solved again without it (main's solve). The
  // two equities differ by sampling noise, so with the first guard alone a bet could still be advised at a shown equity a
  // hair under the guard (2 of 3,106 fresh oracle decisions, at 0.444 and 0.4498); `shownGuard` sets that check's own
  // level (tests; it is `guard` when unset). `mw` false: heads-up only (the logs and
  // the oracle it was judged on are heads-up).
  // `own` (null = off; { tau, max }): per player, heads-up. A log-odds offset u on both odds from the player's own chances
  // (tally.acRiv: their first river action with nothing to call after only calling hero's turn bet; { s 'l' / 'k', p the
  // read's P(bet) then, y 1 bet }), scored against the group's odds on the read's P(bet), normal prior sd tau, the newest
  // `max`. Logs to 11 Dec: nobody had more than 15 such chances, and a per-player offset scored no better than the group's
  // odds out of sample (sd 0.3 / 0.5 / 1: -0.1 / -0.3 / -1.5 nats over 101 leads), so the prior is tight and the group's
  // odds are each player's starting point.
  const AFTER_CALL_TREE = { lead: 0.35, stab: 0.75, bluff: 0.5, guard: 0, shown: false, mw: true, own: null };
  function afterCallTreeOf(input) {
    const v = input.afterCallTree;
    if (!v) return null;
    return Object.assign({}, AFTER_CALL_TREE, typeof v === 'object' ? v : {});
  }
  // AFTER_CALL_TREE.own: the player's offset { u, n } from their tally.acRiv entries.
  function afterCallOwn(AC, list) {
    const own = AC && AC.own;
    if (!own || !Array.isArray(list) || !list.length) return { u: 0, n: 0 };
    const tau = own.tau > 0 ? own.tau : 0.3, prec = 1 / (tau * tau);
    const obs = [];
    for (const e of list.slice(-(own.max > 0 ? own.max : 60))) {
      if (!e || (e.s !== 'l' && e.s !== 'k') || !(e.p > 0 && e.p < 1)) continue;
      const odds = e.s === 'k' ? AC.stab : AC.lead;
      if (!(odds > 0)) continue;
      obs.push({ z: Math.log(e.p / (1 - e.p)) + Math.log(odds), y: e.y ? 1 : 0 });
    }
    if (!obs.length) return { u: 0, n: 0 };
    let u = 0;
    for (let it = 0; it < 12; it++) {
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = 1 / (1 + Math.exp(-(o.z + u))); g += o.y - q; h -= q * (1 - q); }
      u = clamp(u - g / h, -1.5, 1.5);
    }
    return { u, n: obs.length };
  }
  function turnRaiseOf(input) { const v = input.turnRaise; if (v == null || v === false) return null; if (typeof v === 'number') return Object.assign({}, TURN_RAISE, { mul: v }); return Object.assign({}, TURN_RAISE, typeof v === 'object' ? v : {}); }
  const TURN_LINES = { on: false, line: true, lineTurn: true, retilt: true, tiltAhead: true, respDraw: 2 };
  function turnLinesOf(input) {
    const v = input.turnLines;
    if (v === false || (v == null && !TURN_LINES.on)) return null;
    return Object.assign({}, TURN_LINES, v && typeof v === 'object' ? v : {});
  }
  // The field for the multiway flop and turn solves: W = weights of the live hand with the most
  // equity on this street (ehs) over joint samples of every opponent's hand, and kappa per hero
  // combo = hero's showdown share against all of them over the share against that hand, from
  // the same samples (plus random cards to the river).
  function turnField(opps, heroW, board, dead, ehs, samples, seed) {
    const rng = mulberry32((seed ^ 0x6a09e667) >>> 0);
    const K = opps.length, W = new Float64Array(NUM_COMBOS);
    let mx = 0;
    for (let k = 0; k < NUM_COMBOS; k++) if (heroW[k] > mx) mx = heroW[k];
    if (!(mx > 0)) return null;
    const heroList = [];
    for (let k = 0; k < NUM_COMBOS; k++) if (heroW[k] > 0.03 * mx) heroList.push(k);
    const multiS = new Float64Array(NUM_COMBOS), repS = new Float64Array(NUM_COMBOS);
    const used = new Uint8Array(52), buf = new Int32Array(7), hand = new Int32Array(K), sc = new Int32Array(K);
    const nb = board.length;
    for (let j = 0; j < nb; j++) buf[j] = board[j];
    let got = 0;
    for (let it = 0; it < samples * 3 && got < samples; it++) {
      used.fill(0);
      for (const c of dead) used[c] = 1;
      let ok = true, rep = 0;
      for (let i = 0; i < K && ok; i++) {
        let k = -1;
        for (let tries = 0; tries < 40; tries++) {
          const cand = sampleCombo(opps[i].sampler, rng());
          if (!used[COMBO_HI[cand]] && !used[COMBO_LO[cand]]) { k = cand; break; }
        }
        if (k < 0) { ok = false; break; }
        used[COMBO_HI[k]] = used[COMBO_LO[k]] = 1;
        hand[i] = k;
        if (ehs[k] > ehs[hand[rep]]) rep = i;
      }
      if (!ok) continue;
      // Hero's own cards are dead for the field but not for hero's range: free them.
      for (let i = 0; i < K; i++) { used[COMBO_HI[hand[i]]] = 2; used[COMBO_LO[hand[i]]] = 2; }
      for (let j = 0; j < nb; j++) used[board[j]] = 2;
      for (let j = nb; j < 5; j++) {
        let c;
        do { c = Math.floor(rng() * 52); } while (used[c] !== 0);
        used[c] = 3;
        buf[j] = c;
      }
      W[hand[rep]]++;
      got++;
      let best = -1;
      for (let i = 0; i < K; i++) { buf[5] = COMBO_HI[hand[i]]; buf[6] = COMBO_LO[hand[i]]; sc[i] = evaluate(buf, 7); if (sc[i] > best) best = sc[i]; }
      let ties = 0;
      for (let i = 0; i < K; i++) if (sc[i] === best) ties++;
      const repScore = sc[rep];
      for (const k of heroList) {
        const a = COMBO_HI[k], b = COMBO_LO[k];
        if (used[a] >= 2 || used[b] >= 2) continue;
        buf[5] = a; buf[6] = b;
        const h = evaluate(buf, 7);
        multiS[k] += h > best ? 1 : h === best ? 1 / (ties + 1) : 0;
        repS[k] += h > repScore ? 1 : h === repScore ? 0.5 : 0;
      }
    }
    if (got < 50) return null;
    const kappa = new Float64Array(NUM_COMBOS).fill(1);
    for (const k of heroList) kappa[k] = clamp((multiS[k] + 0.25) / (repS[k] + 0.25), 0.05, 1.05);
    return { W, kappa, samples: got };
  }

  function turnSolve(cfg) {
    const { board, heroCombo, heroW, oppW, oppStats, p, pot: P0, toCall, stack, heroFirst, heroIP, bigBlind } = cfg;
    const st4 = cfg.strengths4;
    const onBoard = new Uint8Array(52);
    board.forEach((c) => { onBoard[c] = 1; });
    const possible = (k) => !onBoard[COMBO_HI[k]] && !onBoard[COMBO_LO[k]];
    const rivers = [];
    for (let c = 0; c < 52; c++) if (!onBoard[c]) rivers.push(c);
    const buf = new Int32Array(7);
    for (let j = 0; j < 4; j++) buf[j] = board[j];

    // One side's hands: global combo ids, cards, starting weights, and per river card the
    // 7-card score and the hands sorted by it (hands holding the card are left out).
    function side(W, keepFrac, must) {
      let mx = 0;
      for (let k = 0; k < NUM_COMBOS; k++) if (possible(k) && W[k] > mx) mx = W[k];
      if (!(mx > 0)) return null;
      const idx = [];
      for (let k = 0; k < NUM_COMBOS; k++) if (possible(k) && (k === must || W[k] > keepFrac * mx)) idx.push(k);
      const n = idx.length, S = { idx, n, hi: new Uint8Array(n), lo: new Uint8Array(n), w: new Float64Array(n), local: new Int32Array(NUM_COMBOS).fill(-1), R: new Array(52) };
      idx.forEach((k, i) => { S.hi[i] = COMBO_HI[k]; S.lo[i] = COMBO_LO[k]; S.w[i] = Math.max(0, W[k]); S.local[k] = i; });
      for (const c of rivers) {
        buf[4] = c;
        setBoard(buf, 5);
        const score = new Int32Array(n), valid = new Uint8Array(n), list = [];
        for (let i = 0; i < n; i++) {
          if (S.hi[i] === c || S.lo[i] === c) continue;
          score[i] = scoreHole(S.hi[i], S.lo[i]);
          valid[i] = 1;
          list.push(i);
        }
        S.R[c] = { score, valid, order: sortByScore(list, score) };
      }
      return S;
    }
    const H = side(heroW, cfg.heroPrune != null ? cfg.heroPrune : 0.03, heroCombo), O = side(oppW, cfg.oppPrune != null ? cfg.oppPrune : 0.01, -1);
    if (!H || !O) return null;
    const h0 = H.local[heroCombo];
    if (h0 < 0) return null;
    // Hero's equity against the opponent's range over the river cards (AFTER_CALL_TREE's guard, TURN_LINES.band).
    let eqRange = null;
    const heroEq = () => {
      if (eqRange != null) return eqRange;
      let tw = 0, got = 0;
      const a = H.hi[h0], b = H.lo[h0];
      for (const c of rivers) {
        const RH = H.R[c], RO = O.R[c];
        if (!RH.valid[h0]) continue;
        const me = RH.score[h0];
        for (let i = 0; i < O.n; i++) {
          const w = O.w[i];
          if (!(w > 0) || !RO.valid[i] || O.hi[i] === a || O.hi[i] === b || O.lo[i] === a || O.lo[i] === b) continue;
          tw += w; const v = RO.score[i];
          if (v < me) got += w; else if (v === me) got += w / 2;
        }
      }
      eqRange = tw > 0 ? got / tw : 0;
      return eqRange;
    };
    let AC = cfg.afterCall || null;
    if (AC && AC.guard > 0 && !(heroEq() >= AC.guard)) AC = null;
    // TURN_LINES.band ([lo, hi]; with bandOop only where hero is first to act out of position with nothing to call): the
    // read's lines only where hero's equity against the range is inside the band; elsewhere main's tree, bit for bit.
    let RM = cfg.riverModel || null, TA = cfg.tiltAhead || null, RDR = cfg.respDraw;
    if (RM && RM.band) {
      const spot = !RM.bandOop || (heroFirst && !heroIP && !(toCall > 0));
      const e = spot ? heroEq() : -1;
      if (!(spot && e >= RM.band[0] && e < RM.band[1])) { RM = null; TA = null; RDR = cfg.respDrawOff; }
    }
    let meanH = 0;
    for (let i = 0; i < H.n; i++) meanH += H.w[i];
    meanH /= H.n;
    H.w[h0] = Math.max(H.w[h0], 0.25 * meanH, 1e-6);
    // The same hand on the other side (it can't be held by both).
    H.cross = Int32Array.from(H.idx, (k) => O.local[k]);
    O.cross = Int32Array.from(O.idx, (k) => H.local[k]);
    const NMAX = Math.max(H.n, O.n);
    const multi = cfg.multi && cfg.multi.kappa ? cfg.multi : null;
    const kapCache = {};
    let mtmp = multi ? new Float64Array(NMAX) : null, mrA = multi ? new Float64Array(H.n) : null, mrB = multi ? new Float64Array(H.n) : null;
    const sides = [H, O];
    // The WebAssembly kernels' memory for this solve, when they run (set up below).
    let KT = null, kSweep = null;

    // ----- blocker-aware showdown masses: for each hand of side T, the other side's reach
    // below, tied with and in total, skipping hands that share a card -----
    const tot = new Float64Array(NMAX);
    const cum = new Float64Array(52), grp = new Float64Array(52), all = new Float64Array(52);
    // Adds sc * (potF * (below + tie / 2) - myIn * total) to out[i] for every hand i of T that
    // is live with river card c (the showdown sweep and the value written in one pass).
    function showAdd(r, X, T, c, out, sc, potF, myIn) {
      if (KT) {
        const KX = X.K, KT2 = T.K, oX = KX.R[c], oT = KT2.R[c];
        KT.k.showTurn(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid,
          oT.o, oT.s, oT.h, oT.l, oT.c, oT.n, kSweep.cum, kSweep.grp, kSweep.all, sc, potF, myIn);
        return;
      }
      const RX = X.R[c], RT = T.R[c];
      const oo = RX.order, os = RX.score, xv = RX.valid, to = RT.order, ts = RT.score;
      const xh = X.hi, xl = X.lo, th = T.hi, tl = T.lo, cross = T.cross;
      const no = oo.length, nt = to.length;
      cum.fill(0); all.fill(0);
      let tt = 0;
      for (let j = 0; j < no; j++) { const i = oo[j], x = r[i]; tt += x; all[xh[i]] += x; all[xl[i]] += x; }
      let a = 0, b = 0, cT = 0;
      while (b < nt) {
        const s = ts[to[b]];
        while (a < no && os[oo[a]] < s) { const i = oo[a], x = r[i]; cT += x; cum[xh[i]] += x; cum[xl[i]] += x; a++; }
        let a2 = a, gT = 0;
        while (a2 < no && os[oo[a2]] === s) { const i = oo[a2], x = r[i]; gT += x; grp[xh[i]] += x; grp[xl[i]] += x; a2++; }
        while (b < nt && ts[to[b]] === s) {
          const i = to[b], h = th[i], l = tl[i], ci = cross[i], same = ci >= 0 && xv[ci] ? r[ci] : 0;
          out[i] += sc * (potF * ((cT - cum[h] - cum[l]) + (gT - grp[h] - grp[l] + same) / 2) - myIn * (tt - all[h] - all[l] + same));
          b++;
        }
        for (let j = a; j < a2; j++) { const i = oo[j]; grp[xh[i]] = 0; grp[xl[i]] = 0; }
      }
    }
    function totals(r, X, T) {
      all.fill(0);
      let tt = 0;
      for (let i = 0; i < X.n; i++) { const x = r[i]; tt += x; all[X.hi[i]] += x; all[X.lo[i]] += x; }
      for (let i = 0; i < T.n; i++) tot[i] = tt - all[T.hi[i]] - all[T.lo[i]] + (T.cross[i] >= 0 ? r[T.cross[i]] : 0);
    }
    // out[i] = g * (the other side's reach not sharing a card with hand i of T).
    function foldValues(r, X, T, out, g) {
      if (KT) {
        KT.k.foldTurn(r.byteOffset, out.byteOffset, X.K.hi, X.K.lo, X.n, T.K.hi, T.K.lo, T.K.cross, T.n, kSweep.all, g);
        return;
      }
      all.fill(0);
      let tt = 0;
      const xh = X.hi, xl = X.lo, th = T.hi, tl = T.lo, cross = T.cross, nx = X.n, nt = T.n;
      for (let i = 0; i < nx; i++) { const x = r[i]; tt += x; all[xh[i]] += x; all[xl[i]] += x; }
      for (let i = 0; i < nt; i++) { const ci = cross[i]; out[i] = g * (tt - all[th[i]] - all[tl[i]] + (ci >= 0 ? r[ci] : 0)); }
    }

    // ----- the read's strategy for the opponent -----
    const round = (x) => roundChips(x, bigBlind);
    const betFrac = clamp(oppStats.betSize || 0.6, 0.33, 1);
    const qTurn = new Float64Array(O.n);
    {
      const q = rangeQuantiles(oppW, st4.ehs);
      for (let i = 0; i < O.n; i++) qTurn[i] = q[O.idx[i]];
    }
    // Answers to hero's turn bets rank draws higher (cfg.respDraw, RESP_DRAW; RDR after TURN_LINES.band).
    const respT = respScore(st4, RDR);
    let qTurnR = null;
    if (respT !== st4.ehs) {
      const q = rangeQuantiles(oppW, respT);
      qTurnR = new Float64Array(O.n);
      for (let i = 0; i < O.n; i++) qTurnR[i] = q[O.idx[i]];
    }
    // Quantile of each opponent hand inside reach r by river score (ties share the middle).
    function riverQuantiles(r, c) {
      const ord = O.R[c].order, score = O.R[c].score, q = new Float64Array(O.n);
      let T = 0;
      for (let j = 0; j < ord.length; j++) T += r[ord[j]];
      if (!(T > 0)) { for (let j = 0; j < ord.length; j++) q[ord[j]] = (j + 0.5) / ord.length; return q; }
      let g = 0, cumW = 0;
      while (g < ord.length) {
        let e = g, w = 0;
        const s = score[ord[g]];
        while (e < ord.length && score[ord[e]] === s) { w += r[ord[e]]; e++; }
        const mid = (cumW + w / 2) / T;
        for (let j = g; j < e; j++) q[ord[j]] = mid;
        cumW += w;
        g = e;
      }
      return q;
    }
    // Per river card, the share of all hands on that board each opponent hand beats (cfg.madeCall: made hands
    // call hero's river bets, RIVER_MADE_CALL).
    const absCache = new Array(52);
    function riverAbs(c) {
      if (absCache[c] !== undefined) return absCache[c];
      const b5 = new Int32Array(7);
      for (let j = 0; j < 4; j++) b5[j] = board[j];
      b5[4] = c;
      setBoard(b5, 5);
      const all = [];
      for (let k = 0; k < NUM_COMBOS; k++) {
        const x = COMBO_HI[k], y = COMBO_LO[k];
        if (onBoard[x] || onBoard[y] || x === c || y === c) continue;
        all.push(scoreHole(x, y));
      }
      all.sort((a, b) => a - b);
      const below = (v) => { let lo = 0, hi = all.length; while (lo < hi) { const m = (lo + hi) >> 1; if (all[m] < v) lo = m + 1; else hi = m; } return lo; };
      const out = new Float64Array(O.n), RO = O.R[c];
      for (let i = 0; i < O.n; i++) {
        if (!RO.valid[i]) continue;
        const v = RO.score[i], b = below(v), e = below(v + 1);
        out[i] = (b + (e - b) / 2) / all.length;
      }
      return (absCache[c] = out);
    }
    // Value only (cfg.madeCallGuard, RIVER_VALUE.turn): hero's own hand beats that share or more of the opponent's reach r
    // on river card c (rangeShare's count), so their answer to hero's bet there is read without the made-hand floor.
    function heroAhead(r, c, guard) {
      const g = guard != null ? guard : cfg.madeCallGuard;
      if (!(g > 0)) return false;
      const RH = H.R[c];
      if (!RH.valid[h0]) return false;
      const me = RH.score[h0], a = H.hi[h0], b = H.lo[h0], RO = O.R[c];
      let tot = 0, got = 0;
      for (let i = 0; i < O.n; i++) {
        const w = r[i];
        if (!(w > 0) || !RO.valid[i] || O.hi[i] === a || O.hi[i] === b || O.lo[i] === a || O.lo[i] === b) continue;
        tot += w;
        const v = RO.score[i];
        if (v < me) got += w; else if (v === me) got += w / 2;
      }
      return tot > 0 && got / tot >= g;
    }
    // RIVER_LINE in a river subgame (cfg.line, RIVER_LINE.turn): hero's bet of `chips` on river card c, with hero's hand
    // ahead of the opponent's reach r there; their answer follows the line (the player's own offset moves it over r).
    function lineAt(r, c, chips) {
      const L = cfg.line, abs = riverAbs(c), RO = O.R[c];
      let T = L.a + L.b * Math.log(Math.max(1, chips / Math.max(1e-9, bigBlind)) / L.bb0);
      if (L.u) {
        const w = new Float64Array(O.n);
        for (let i = 0; i < O.n; i++) w[i] = RO.valid[i] ? r[i] : 0;
        T += riverLineShift(T, L.w, L.u, w, abs, O.n);
      }
      return { abs, T, w: L.w };
    }
    // River cards that make the board a straight or better: the opponent's hands that only play
    // the board call any bet (boardPlayers).
    const tieCache = new Array(52);
    function riverTies(c) {
      if (tieCache[c] !== undefined) return tieCache[c];
      const all = boardPlayers(board.concat([c]));
      let out = null;
      if (all) {
        out = new Uint8Array(O.n);
        let any = 0;
        for (let i = 0; i < O.n; i++) if (all[O.idx[i]]) { out[i] = 1; any++; }
        if (!any) out = null;
      }
      return (tieCache[c] = out);
    }
    function fixedStrategy(acts, facingFrac, vsRaise, rootRaise, q, n5, aggS, ties, abs, qr, ln, cl, ac) {
      const st = streetStats(oppStats, n5);
      let bf = clamp(st.betFreq, 0.05, 0.9), vr = valueShare(oppStats, betFrac);
      // AFTER_CALL_TREE (cfg.afterCall; ac 'lead' or 'stab'): their first river action after only calling hero's turn bet
      // in the tree bets at those odds of their river rate, with `bluff` of the bluffs.
      if (ac && facingFrac == null) {
        bf = clamp(oddsScale(st.betFreq, ac === 'stab' ? AC.stab : AC.lead), 0.03, 0.9); vr = 1 - (1 - vr) * AC.bluff;
      }
      const N = O.n, nA = acts.length, s = new Float32Array(nA * N), pr = new Float64Array(nA);
      const hasRaise = facingFrac != null && acts.some((a) => !a.isCall && a.kind !== 'fold');
      const foldQ = facingFrac == null ? 0 : aggS * foldAtSize(oppStats, facingFrac, n5);
      // TURN_RAISE (cfg.turnRaise, off): the read's raise share facing hero's bet x mul on the streets listed.
      const trm = cfg.turnRaise && facingFrac != null && !vsRaise && !rootRaise && cfg.turnRaise.streets.includes(n5) ? cfg.turnRaise.mul : 1;
      const rq = 1 - clamp(st.raiseFreq, 0.02, 0.3) * trm;
      // RIVER_CHECK_LINE on a river card after hero's check: the shift that keeps the read's rate over their reach (cl.r).
      let clShift = 0;
      if (cl && facingFrac == null) {
        let W = 0, M = 0;
        for (let i = 0; i < N; i++) { const x = cl.r[i]; if (!(x > 0)) continue; const a = sigmoid((q[i] - (1 - bf * vr)) / 0.035); W += x; M += x * (a + (1 - a) * sigmoid((bf * (1 - vr) - q[i]) / 0.035)); }
        clShift = checkLineShift(cl.L, cl.r, cl.abs, N, W > 0 ? M / W : 0.5);
      }
      for (let i = 0; i < N; i++) {
        let qi = q[i];
        if (facingFrac == null) {
          const a = sigmoid((qi - (1 - bf * vr)) / 0.035);
          const pBet = cl ? checkLineBet(cl.L, cl.abs[i], clShift) : a + (1 - a) * sigmoid((bf * (1 - vr) - qi) / 0.035);
          const nBets = Math.max(1, nA - 1);
          for (let j = 0; j < nA; j++) pr[j] = acts[j].kind === 'check' ? 1 - pBet : pBet / nBets;
        } else {
          let pCont;
          if (rootRaise) pCont = sigmoid((qi - 0.9 * (1 - vr)) / 0.04);
          else if (vsRaise) pCont = qi >= 1 - bf * vr ? 1 : qi < bf * (1 - vr) ? 0.1 : 0.5;
          else if (ln) pCont = sigmoid((ln.abs[i] - ln.T) / ln.w);
          else {
            // Facing hero's turn bet: by answer strength (qr, RESP_DRAW).
            if (qr) qi = qr[i];
            pCont = sigmoid((qi - foldQ) / 0.04);
            // Facing hero's river bet, made hands call whatever the read's cut (RIVER_MADE_CALL).
            if (abs) pCont = 1 - (1 - pCont) * sigmoid((cfg.madeCall - abs[i]) / 0.03);
          }
          // A short raise (an all-in a chip over the call) folds no more of the range than a bet of that price.
          if ((rootRaise || vsRaise) && facingFrac < 0.25 && cfg.raisePrice !== false) pCont = Math.max(pCont, sigmoid((qi - foldQ) / 0.04));
          if (ties && ties[i]) pCont = 1;
          const pRaise = sigmoid((qi - rq) / 0.03);
          for (let j = 0; j < nA; j++) {
            const a = acts[j];
            if (a.kind === 'fold') pr[j] = 1 - pCont;
            else if (a.isCall) pr[j] = pCont * (hasRaise ? 1 - pRaise : 1);
            else pr[j] = pCont * pRaise;
          }
        }
        let t = 0;
        for (let j = 0; j < nA; j++) t += pr[j];
        for (let j = 0; j < nA; j++) s[j * N + i] = t > 0 ? pr[j] / t : 1 / nA;
      }
      return s;
    }
    const aggAlways = cfg.aggScale || 1, aggIfBet = cfg.aggScaleIfAgg || 1;

    // ----- tree -----
    const maxIn = (pl) => (pl === 0 ? stack : Math.max(0, stack - toCall));
    // Hero's sizes (fractions of the pot). At most 3 bets or 2 raises, so a node has at most 4 actions.
    // River subgames get three sizes too (they had 50/100%; 33/66/100% was +17 +- 12 bb/100 in the
    // simulator, 4-handed, two seeds of 1,000 deals, for about 13% fewer iterations per second).
    const turnBets = (cfg.turnBets || [0.33, 0.66, 1]).slice(0, 3), riverBets = (cfg.riverBets || [0.33, 0.66, 1]).slice(0, 3);
    const raiseFracs = (cfg.raiseFracs || [1]).slice(0, 2);
    let nodes = 0;
    function makeNode(n5, card, player, hIn, oIn, facing, raisesLeft, lastToAct, vsRaise, fr, oppAgg, q, nb = 0, acl = false) {
      nodes++;
      const potNow = P0 + hIn + oIn;
      const myIn = player === 0 ? hIn : oIn;
      const left = maxIn(player) - myIn;
      const acts = [], kids = [];
      const add = (a, k) => { if (!acts.some((x) => x.kind === a.kind && Math.abs(x.amount - a.amount) < 1e-9)) { acts.push(a); kids.push(k); } };
      const after = (amt) => (player === 0 ? [hIn + amt, oIn] : [hIn, oIn + amt]);
      // A call or check that ends the street: river cards next, or a showdown.
      const close = (h, o, frc, agg, oc) => {
        if (n5 === 5) return { term: 'show', card, hIn: h, oIn: o, nb };
        if (h >= maxIn(0) - 1e-9 || o >= maxIn(1) - 1e-9) return { term: 'allin', hIn: h, oIn: o, nb };
        return { chance: true, hIn: h, oIn: o, fr: frc, oppAgg: agg, subs: new Array(52), nb, acl: !!oc };
      };
      if (facing > 0) {
        add({ kind: 'fold', amount: 0 }, { term: 'fold', winner: 1 - player, hIn, oIn, card });
        const c = Math.min(facing, left);
        const [h2, o2] = after(c);
        // The opponent only called hero's turn bet (no bet or raise of theirs on the turn): AFTER_CALL_TREE's river.
        add({ kind: c >= left - 1e-9 ? 'allin' : 'call', amount: c, isCall: true }, (frc) => close(h2, o2, frc, oppAgg, !!AC && n5 === 4 && player === 1 && !oppAgg && !(toCall > 0)));
        if (raisesLeft > 0 && left > facing + 1e-9) {
          for (const rf of (player === 0 ? raiseFracs : [1])) {
            const r = Math.min(left, round(facing + rf * (potNow + facing)));
            const [h3, o3] = after(r);
            add({ kind: r >= left - 1e-9 ? 'allin' : 'raise', amount: r, frac: (r - facing) / (potNow + facing) },
              (frc) => makeNode(n5, card, 1 - player, h3, o3, r - facing, raisesLeft - 1, true, true, frc, oppAgg || player === 1, q, nb + 1));
          }
        }
      } else {
        add({ kind: 'check', amount: 0 }, (frc) => (lastToAct ? close(hIn, oIn, frc, oppAgg) : makeNode(n5, card, 1 - player, hIn, oIn, 0, raisesLeft, true, false, frc, oppAgg, q, nb, acl && 'stab')));
        const fracs = player === 0 ? (n5 === 4 ? turnBets : riverBets) : [betFrac];
        for (const f of fracs) {
          const b = Math.min(left, Math.max(bigBlind, round(f * potNow))); // a bet is at least the big blind
          if (b <= 0) continue;
          const [h2, o2] = after(b);
          add({ kind: b >= left - 1e-9 ? 'allin' : 'bet', amount: b, frac: b / potNow },
            (frc) => makeNode(n5, card, 1 - player, h2, o2, b, raisesLeft, true, false, frc, oppAgg || player === 1, q, nb + 1));
        }
      }
      const N = sides[player].n;
      const n = { player, acts, hIn, oIn, n5, card, t: 0 };
      n.regret = new Float32Array(acts.length * N);
      n.sum = new Float32Array(acts.length * N);
      if (player === 1) {
        const aggS = n5 === 4 ? aggAlways : (oppAgg ? aggIfBet : aggAlways);
        // Hero raising the bet the opponent made before this decision: their range is their betting range.
        const rootRaise = !!vsRaise && n5 === 4 && toCall > 0 && oIn === 0;
        // With the line model (cfg.riverModel.rq, RM) an answer to hero's river bet ranks hands inside the range that reached it
        // (after the opponent's own river check), as the river solver does.
        const rmq = RM && RM.rq !== false && n5 === 5 && facing > 0 && !vsRaise ? riverQuantiles(fr, card) : q;
        const ln = cfg.line && n5 === 5 && facing > 0 && !vsRaise && heroAhead(fr, card, cfg.line.guard) ? lineAt(fr, card, facing) : null;
        // RIVER_CHECK_LINE (turn part): the opponent's river decision after hero's river check (lastToAct), hero ahead of
        // their reach on that card. Their reach there, valid on the card, sets the rate the line keeps.
        let cl = null;
        if (cfg.checkLine && n5 === 5 && !(facing > 0) && lastToAct && heroAhead(fr, card, cfg.checkLine.guard)) {
          const RO = O.R[card], r = new Float64Array(N), hc = H.hi[h0], lc = H.lo[h0];
          for (let i = 0; i < N; i++) r[i] = RO.valid[i] && O.hi[i] !== hc && O.hi[i] !== lc && O.lo[i] !== hc && O.lo[i] !== lc ? fr[i] : 0;
          cl = { L: cfg.checkLine, abs: riverAbs(card), r };
        }
        n.fixed = fixedStrategy(acts, facing > 0 ? facing / (potNow - facing) : null, !!vsRaise, rootRaise, rmq, n5, aggS, n5 === 5 ? riverTies(card) : null,
          !ln && n5 === 5 && cfg.madeCall > 0 && facing > 0 && !vsRaise && !heroAhead(fr, card) ? riverAbs(card) : null,
          n5 === 4 && qTurnR && facing > 0 && !vsRaise ? qTurnR : null, ln, cl, acl && n5 === 5 && !(facing > 0) ? acl : null);
        if (RM && !(facing > 0) && (n5 === 5 || RM.turn !== false) && lineModel(n.fixed, acts, fr, potNow, n5, oIn, oppAgg, card)) n.lineFixed = true;
        // Reach under the read's strategy, so river subgames know the read's range there.
        n.kids = kids.map((k, j) => {
          if (typeof k !== 'function') return k;
          const f2 = new Float64Array(N);
          for (let i = 0; i < N; i++) f2[i] = fr[i] * n.fixed[j * N + i];
          return k(f2);
        });
      } else n.kids = kids.map((k) => (typeof k === 'function' ? k(fr) : k));
      return n;
    }
    // The read's line model (applyAction) at the opponent's first action of a street (cfg.riverModel, RM): checks keep the
    // slow-play floor and the range noise, bets the noise and the strength tilt the river solver gives a bet (a betting line's
    // learned tilt in place of the passive one, the chips of the bet, a bet into hero's river check). Each hand's check and
    // bet weights are those lines' weights for it, the line frequencies stay the read's.
    function lineModel(s, acts, w0, potNow, n5, oIn, oppAgg, card) {
      const rm = RM, N = O.n, nA = acts.length, sts = streetStats(oppStats, n5);
      let ci = -1;
      for (let j = 0; j < nA; j++) if (acts[j].kind === 'check') ci = j;
      if (ci < 0 || nA < 2) return false;
      // On the river, only the hands the card leaves possible.
      let w = w0;
      if (n5 === 5) { const v = O.R[card].valid; w = new Float64Array(N); for (let i = 0; i < N; i++) w[i] = v[i] ? w0[i] : 0; }
      let W = 0;
      for (let i = 0; i < N; i++) W += w[i];
      if (!(W > 0)) return false;
      const rn = rm.noise === false ? 0 : sts.rangeNoise || 0, ra = rm.noise === false ? 0 : sts.rangeNoiseAgg != null ? sts.rangeNoiseAgg : rn;
      const slow = rm.slow === false ? 0 : clamp(0.5 - 0.1 * (sts.af || 0), 0.1, 0.45);
      // Bet tilt (river only).
      let dl = 0, qr = null;
      if (n5 === 5 && rm.tilt !== false) {
        const passive = !cfg.oppAggLine && !oppAgg;
        if (passive) {
          const sb = oppStats.strengthBias || 0;
          const la = oppStats.tiltAgg != null ? oppStats.tiltAgg : Math.min(0, sb), lp = oppStats.tiltPas != null ? oppStats.tiltPas : sb;
          dl += la - lp;
        }
        if (!heroIP && oppStats.tiltCheckBet && oppStats.tiltCheckBet.street === 5) dl += oppStats.tiltCheckBet.tilt || 0;
        qr = riverQuantiles(w, card);
      }
      const ct = oppStats.chipTilt, p0 = ct && ct.slope ? (+ct.put || 0) + oIn / bigBlind : 0;
      // Old totals and the model's weights per line.
      let F = 0, avgC = 0;
      const sb = new Float64Array(N);
      for (let i = 0; i < N; i++) { sb[i] = 1 - s[ci * N + i]; F += w[i] * sb[i]; avgC += w[i] * Math.max(slow, s[ci * N + i]); }
      F /= W; avgC /= W;
      if (!(F > 1e-6) || !(F < 1 - 1e-6)) return false;
      const pc = new Float64Array(N), pb = new Float64Array(nA * N);
      for (let i = 0; i < N; i++) pc[i] = (1 - rn) * Math.max(slow, s[ci * N + i]) + rn * avgC;
      for (let j = 0; j < nA; j++) {
        if (j === ci) continue;
        const f = acts[j].amount / potNow;
        const e = Math.min(0.9, ra * clamp(f > 0 ? 0.6 / f : 1, 0.4, 1.3));
        let avg = 0, mass = 0;
        for (let i = 0; i < N; i++) avg += w[i] * s[j * N + i];
        avg /= W;
        let d = dl;
        if (n5 === 5 && rm.tilt !== false && ct && ct.slope) d += ct.slope * (chipGain(p0 + acts[j].amount / bigBlind, CHIP_TILT) - chipGain(p0, CHIP_TILT));
        for (let i = 0; i < N; i++) {
          let x = (1 - e) * s[j * N + i] + e * avg;
          if (qr && Math.abs(d) > 0.005) x *= Math.exp(8 * d * (qr[i] - 0.5));
          pb[j * N + i] = x; mass += w[i] * x;
        }
        // Each bet line keeps its share of the read's bets.
        if (mass > 0) { const k = (avg * W) / mass; for (let i = 0; i < N; i++) pb[j * N + i] *= k; }
      }
      // Line by line (riverModel.line): each line's weights are the read's line model scaled to the line's frequency, so
      // the range after each line is the one buildRange gives (the rows need not add up to 1; the final pass keeps them).
      if (rm.line && (n5 === 5 || rm.lineTurn)) {
        let mc = 0;
        for (let i = 0; i < N; i++) mc += w[i] * pc[i];
        if (!(mc > 0)) return false;
        const kc = ((1 - F) * W) / mc;
        for (let i = 0; i < N; i++) s[ci * N + i] = kc * pc[i];
        for (let j = 0; j < nA; j++) if (j !== ci) for (let i = 0; i < N; i++) s[j * N + i] = pb[j * N + i];
        return true;
      }
      // lam scales the bets so that the total bet frequency stays the read's.
      const freq = (lam) => { let t = 0; for (let i = 0; i < N; i++) { let b = 0; for (let j = 0; j < nA; j++) if (j !== ci) b += pb[j * N + i]; b *= lam; t += w[i] * (b / (b + pc[i])); } return t / W; };
      let lo = -12, hi = 12;
      for (let it = 0; it < 40; it++) { const m = (lo + hi) / 2; if (freq(Math.exp(m)) < F) lo = m; else hi = m; }
      const lam = Math.exp((lo + hi) / 2);
      for (let i = 0; i < N; i++) {
        let b = 0;
        for (let j = 0; j < nA; j++) if (j !== ci) b += pb[j * N + i];
        const tot = lam * b + pc[i];
        if (!(tot > 0)) continue;
        for (let j = 0; j < nA; j++) s[j * N + i] = j === ci ? pc[i] / tot : (lam * pb[j * N + i]) / tot;
      }
      return false;
    }
    // In position the opponent acts first on the river, and from that action on the river solver tilts their range by
    // river strength (buildRange tilts by the last street with an action) with the tilt of their line by then: the
    // learned tilt (a betting line's once they bet or raised) plus the chips-in tilt for what they have in. The turn
    // root's range carries the root's tilt by turn strength; per river card that is swapped for the river's.
    function retilt(ch, c) {
      if (!ch.rt) ch.rt = new Array(52);
      if (ch.rt[c] !== undefined) return ch.rt[c];
      const sb = oppStats.strengthBias || 0;
      const la = oppStats.tiltAgg != null ? oppStats.tiltAgg : Math.min(0, sb), lp = oppStats.tiltPas != null ? oppStats.tiltPas : sb;
      const ct = oppStats.chipTilt, p0 = ct && ct.slope ? +ct.put || 0 : 0;
      const chips = (put) => (ct && ct.slope ? ct.slope * chipGain(put, CHIP_TILT) : 0);
      const b0 = (cfg.oppAggLine ? la : lp) + chips(p0);
      const b1 = (cfg.oppAggLine || ch.oppAgg ? la : lp) + chips(p0 + ch.oIn / bigBlind);
      const Wf = new Float64Array(NUM_COMBOS);
      for (let i = 0; i < O.n; i++) Wf[O.idx[i]] = ch.fr[i];
      const qt = rangeQuantiles(Wf, st4.ehs), qr = riverQuantiles(ch.fr, c), vO = O.R[c].valid;
      const g = new Float64Array(O.n);
      let a = 0, b = 0;
      for (let i = 0; i < O.n; i++) {
        if (!vO[i]) continue;
        g[i] = Math.exp(8 * b1 * (qr[i] - 0.5) - 8 * b0 * (qt[O.idx[i]] - 0.5));
        a += ch.fr[i]; b += ch.fr[i] * g[i];
      }
      if (!(b > 0)) return (ch.rt[c] = null);
      for (let i = 0; i < O.n; i++) g[i] *= a / b;
      return (ch.rt[c] = g);
    }
    // The strength tilt the river solver will give the opponent's range at the river and the turn root's read lacks
    // (cfg.tiltAhead, TA): the chips-in tilt for the chips added on the turn, and the betting lines' learned tilt in place of
    // the passive one once they bet or raised the turn. Ranked by turn strength inside the read's reach, as buildRange.
    function tiltAhead(ch) {
      const ta = TA;
      if (!ta) return null;
      let dl = 0;
      const ct = oppStats.chipTilt;
      if (ta.chips !== false && ct && ct.slope) {
        const p0 = +ct.put || 0, p1 = p0 + ch.oIn / bigBlind;
        dl += ct.slope * (chipGain(p1, CHIP_TILT) - chipGain(p0, CHIP_TILT));
      }
      if (ta.agg !== false && !cfg.oppAggLine && ch.oppAgg) {
        const sb = oppStats.strengthBias || 0;
        const la = oppStats.tiltAgg != null ? oppStats.tiltAgg : Math.min(0, sb), lp = oppStats.tiltPas != null ? oppStats.tiltPas : sb;
        dl += la - lp;
      }
      if (!(Math.abs(dl) > 0.005)) return null;
      const Wf = new Float64Array(NUM_COMBOS);
      for (let i = 0; i < O.n; i++) Wf[O.idx[i]] = ch.fr[i];
      const q = rangeQuantiles(Wf, st4.ehs);
      const tf = new Float64Array(O.n);
      let a = 0, b = 0;
      for (let i = 0; i < O.n; i++) { tf[i] = Math.exp(8 * dl * (q[O.idx[i]] - 0.5)); a += ch.fr[i]; b += ch.fr[i] * tf[i]; }
      if (!(b > 0)) return null;
      for (let i = 0; i < O.n; i++) tf[i] *= a / b;
      return tf;
    }
    // A tilt of the read's range at a chance node (retilt, tiltAhead) moves only the part of the opponent's reach that
    // played the read's fixed strategy all the way (p^kO of ch.fr, kO their decisions since the root), so the adaptive
    // part's hands keep their weight: tilting all of it let the adaptive part raise weak hands into a hero who reads
    // every raise as the tilted range (thin reads: raises over hero's turn bets 0.15 -> 0.40). The tilts keep ch.fr's mass.
    function tiltReach(mO, g, ch, c) {
      const kf = Math.pow(p, ch.kO || 0), v = O.R[c].valid, fr = ch.fr;
      for (let i = 0; i < O.n; i++) if (v[i]) mO[i] = Math.max(0, mO[i] + kf * fr[i] * (g[i] - 1));
    }
    function riverRoot(ch, c) {
      const q = riverQuantiles(ch.fr, c);
      return makeNode(5, c, heroIP ? 1 : 0, ch.hIn, ch.oIn, 0, 1, false, false, ch.fr, ch.oppAgg, q, ch.nb, ch.acl && 'lead');
    }
    const fr0 = Float64Array.from(O.w);
    const root = toCall > 0
      ? makeNode(4, -1, 0, 0, 0, toCall, 1, true, false, fr0, false, qTurn, 1)
      : makeNode(4, -1, 0, 0, 0, 0, 1, !heroFirst, false, fr0, false, qTurn);
    // The opponent's decisions on the way to each chance node (kO, for tiltReach).
    (function walk(n, k) {
      if (!n || n.term) return;
      if (n.chance) { n.kO = k; return; }
      for (const x of n.kids) walk(x, k + (n.player === 1 ? 1 : 0));
    })(root, 0);

    // ----- Discounted CFR with chance-sampled river cards -----
    const pools = [];
    const pool = (d) => {
      if (pools[d]) return pools[d];
      const r2f = new Float64Array(4 * NMAX), valf = new Float64Array(4 * NMAX);
      return (pools[d] = {
        s: new Float64Array(4 * NMAX), tmp: new Float64Array(NMAX), r2f, valf,
        r2: [0, 1, 2, 3].map((a) => r2f.subarray(a * NMAX, (a + 1) * NMAX)),
        vals: [0, 1, 2, 3].map((a) => valf.subarray(a * NMAX, (a + 1) * NMAX)),
        mH: new Float64Array(H.n), mO: new Float64Array(O.n),
      });
    };
    let sample = rivers, scale = 1 / 44;
    function terminal(n, trav, rH, rO, out) {
      const T = sides[trav], X = sides[1 - trav], r = trav === 0 ? rO : rH;
      const myIn = trav === 0 ? n.hIn : n.oIn;
      if (n.term === 'fold') {
        const heroGain = n.winner === 0 ? P0 + n.oIn : -n.hIn;
        foldValues(r, X, T, out, trav === 0 ? heroGain : P0 - heroGain);
        return;
      }
      const potF = P0 + n.hIn + n.oIn;
      out.fill(0, 0, T.n);
      if (multi) {
        const kap = kapAt(n.nb || 0);
        if (n.term === 'show') { showMulti(r, X, T, n.card, out, 1, potF, myIn, kap, trav); return; }
        for (let k = 0; k < sample.length; k++) showMulti(r, X, T, sample[k], out, scale, potF, myIn, kap, trav);
        return;
      }
      if (n.term === 'show') { showAdd(r, X, T, n.card, out, 1, potF, myIn); return; }
      for (let k = 0; k < sample.length; k++) showAdd(r, X, T, sample[k], out, scale, potF, myIn);
    }
    // Multiway (cfg.multi): the opponent is the field's strongest hand, and hero's share at a
    // showdown is scaled by kappa (hero's share against every live opponent over the share
    // against that hand) to the power rho^bets: each bet or raise on the way leaves only a
    // part of the other players in. The rest of the pot goes to the field.
    function kapAt(nb) {
      if (kapCache[nb]) return kapCache[nb];
      const e = Math.pow(multi.rho, nb), out = KT ? KT.f64(ev(H.n)) : new Float64Array(H.n);
      for (let i = 0; i < H.n; i++) out[i] = Math.pow(clamp(multi.kappa[H.idx[i]] || 1, 0.05, 1.05), e);
      return (kapCache[nb] = out);
    }
    function showMulti(r, X, T, c, out, sc, potF, myIn, kap, trav) {
      if (KT) {
        const oX = X.K.R[c], oT = T.K.R[c];
        if (trav === 0) {
          KT.k.showMulti0(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid, oT.o, oT.s, oT.h, oT.l, oT.c, oT.n,
            kap.byteOffset, kSweep.cum, kSweep.grp, kSweep.all, sc * potF, sc, myIn);
        } else {
          KT.k.showMulti1(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid, kap.byteOffset,
            oT.o, oT.s, oT.h, oT.l, oT.c, oT.n, kSweep.tb, sc, potF, -potF, myIn);
        }
        return;
      }
      if (trav === 0) {
        mtmp.fill(0, 0, T.n);
        showAdd(r, X, T, c, mtmp, 1, 1, 0);
        for (let i = 0; i < T.n; i++) out[i] += sc * potF * kap[i] * mtmp[i];
        showAdd(r, X, T, c, out, sc, 0, myIn);
        return;
      }
      for (let i = 0; i < X.n; i++) { mrA[i] = r[i] * kap[i]; mrB[i] = r[i] * (1 - kap[i]); }
      showAdd(mrA, X, T, c, out, sc, potF, 0);
      showAdd(mrB, X, T, c, out, sc, 0, -potF);
      showAdd(r, X, T, c, out, sc, 0, myIn);
    }
    function cfr(n, trav, rH, rO, avg, d, out) {
      if (n.term) { terminal(n, trav, rH, rO, out); return; }
      const T = sides[trav];
      const P = pool(d);
      if (n.chance) {
        out.fill(0, 0, T.n);
        for (const c of sample) {
          const vH = H.R[c].valid, vO = O.R[c].valid, mH = P.mH, mO = P.mO;
          for (let i = 0; i < H.n; i++) mH[i] = vH[i] ? rH[i] : 0;
          for (let i = 0; i < O.n; i++) mO[i] = vO[i] ? rO[i] : 0;
          if (RM && heroIP && RM.retilt !== false) {
            const g = retilt(n, c);
            if (g) tiltReach(mO, g, n, c);
          } else if (TA) {
            if (n.tf === undefined) n.tf = tiltAhead(n);
            if (n.tf) tiltReach(mO, n.tf, n, c);
          }
          if (!n.subs[c]) n.subs[c] = riverRoot(n, c);
          cfr(n.subs[c], trav, mH, mO, avg, d + 1, P.tmp);
          const vd = T.R[c].valid, tmp = P.tmp;
          for (let i = 0; i < T.n; i++) if (vd[i]) out[i] += scale * tmp[i];
        }
        return;
      }
      const nA = n.acts.length, N = sides[n.player].n, s = P.s, R2 = P.r2f, V = P.valf, M = NMAX;
      const reg = n.regret, sum = n.sum, fx = n.fixed;
      const base = n.player === 0 ? rH : rO;
      // In the final pass (avg) a hand that never reached this node (or a subgame first built
      // there) plays its current strategy, not a uniform one.
      const mix = n.player === 1, q1 = 1 - p, u = 1 / nA;
      for (let i = 0; i < N; i++) {
        if (avg) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * N + i];
          if (t > 0) {
            // A line node's fixed rows are the read's line weights and need not add up to 1 (lineModel): the average
            // keeps each hand's total, p x its fixed row's + 1 - p.
            let m = 1;
            if (n.lineFixed) { let f = 0; for (let a = 0; a < nA; a++) f += fx[a * N + i]; m = p * f + q1; }
            for (let a = 0; a < nA; a++) { const x = (sum[a * N + i] / t) * m; s[a * N + i] = x; R2[a * M + i] = base[i] * x; }
            continue;
          }
        }
        let t = 0;
        for (let a = 0; a < nA; a++) { const r = reg[a * N + i]; if (r > 0) t += r; }
        const inv = t > 0 ? 1 / t : 0;
        for (let a = 0; a < nA; a++) {
          const r = reg[a * N + i];
          let x = t > 0 ? (r > 0 ? r * inv : 0) : u;
          if (mix) x = p * fx[a * N + i] + q1 * x;
          s[a * N + i] = x;
          R2[a * M + i] = base[i] * x;
        }
      }
      for (let a = 0; a < nA; a++) {
        if (n.player === 0) cfr(n.kids[a], trav, P.r2[a], rO, avg, d + 1, P.vals[a]);
        else cfr(n.kids[a], trav, rH, P.r2[a], avg, d + 1, P.vals[a]);
      }
      const NT = T.n;
      if (n.player !== trav) {
        for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += V[a * M + i]; out[i] = v; }
        return;
      }
      // A line node's rows are reach weights, not a strategy (lineModel): for the opponent's own values and regrets each
      // hand plays them scaled to add up to 1.
      if (n.lineFixed) for (let i = 0; i < N; i++) { let m = 0; for (let a = 0; a < nA; a++) m += s[a * N + i]; if (m > 0) for (let a = 0; a < nA; a++) s[a * N + i] /= m; }
      if (avg) {
        if (n.player === 0) bestRows(V, M, nA, out, NT);
        else for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * N + i] * V[a * M + i]; out[i] = v; }
        if (d === 0) n.vals = P.vals.slice(0, nA).map((x) => Float64Array.from(x.subarray(0, NT)));
        return;
      }
      n.t++;
      const tt = n.t, pos = Math.pow(tt, 1.5) / (Math.pow(tt, 1.5) + 1), w = Math.pow(tt / (tt + 1), 2);
      for (let i = 0; i < NT; i++) {
        let v = 0;
        for (let a = 0; a < nA; a++) v += s[a * N + i] * V[a * M + i];
        out[i] = v;
        const b = base[i];
        for (let a = 0; a < nA; a++) {
          const j = a * N + i, r = reg[j];
          reg[j] = (r > 0 ? r * pos : r * 0.5) + V[a * M + i] - v;
          sum[j] = sum[j] * w + b * s[j];
        }
      }
    }

    // ----- the same CFR with the WebAssembly kernels. Every river subgame is built up front
    // (the final pass builds them all anyway, and building them doesn't depend on the order),
    // so the whole tree's buffers fit in one kernel memory of their own. Each side's rows are
    // padded to an even length; the padding lanes never feed a real hand's numbers. -----
    const tStart = Date.now();
    const ev = (x) => x + (x & 1), MK = ev(NMAX);
    let wHk = null, wOk = null, outHk = null, outOk = null;
    if (kernels()) {
      let maxD = 0, maxNb = 0, bytes = 0;
      const B = arenaBytes, Hp = ev(H.n), Op = ev(O.n);
      const walk = (n, d) => {
        if (n.term) { if ((n.nb || 0) > maxNb) maxNb = n.nb || 0; return; }
        if (d > maxD) maxD = d;
        if (n.chance) {
          for (const c of rivers) { if (!n.subs[c]) n.subs[c] = riverRoot(n, c); walk(n.subs[c], d + 1); }
          return;
        }
        bytes += (n.player === 1 ? 3 : 2) * B(n.acts.length * ev(sides[n.player].n), 4);
        for (const k of n.kids) walk(k, d + 1);
      };
      walk(root, 0);
      bytes += (maxD + 1) * (3 * B(4 * MK, 8) + B(MK, 8) + B(Hp, 8) + B(Op, 8)) + 2 * (B(Hp, 8) + B(Op, 8)) + 3 * B(52, 8);
      for (const S of sides) bytes += 2 * B(S.n, 1) + B(S.n, 4) + rivers.length * (3 * B(S.n + 1, 4) + 3 * B(S.n, 1) + B(ev(S.n), 8));
      if (multi) bytes += B(MK, 8) + 2 * B(Hp, 8) + (maxNb + 1) * B(Hp, 8) + B(9 * 52, 8);
      KT = arenaOwn(bytes);
      if (KT) {
        // The showdown sweeps' data: each side's cards and cross index, and per river card its
        // score order and scores, each ending with a sentinel hand (index n, score above all).
        const offs = (a) => a.byteOffset;
        for (const S of sides) {
          const hi = KT.u8(S.n), lo = KT.u8(S.n), cross = KT.i32(S.n);
          hi.set(S.hi); lo.set(S.lo); cross.set(S.cross);
          S.K = { hi: offs(hi), lo: offs(lo), cross: offs(cross), R: new Array(52) };
          for (const c of rivers) {
            const R = S.R[c], L = R.order.length, ord = KT.i32(L), sc = KT.i32(L + 1), h = KT.u8(L), l = KT.u8(L), cr = KT.i32(L), va = KT.u8(S.n);
            for (let j = 0; j < L; j++) { const i = R.order[j]; ord[j] = i; sc[j] = R.score[i]; h[j] = S.hi[i]; l[j] = S.lo[i]; cr[j] = S.cross[i]; }
            sc[L] = 0x7fffffff;
            va.set(R.valid);
            // valid as lane masks: all ones (two -1 words) for live hands
            const mask = KT.i32(2 * ev(S.n));
            for (let i = 0; i < S.n; i++) if (R.valid[i]) { mask[2 * i] = -1; mask[2 * i + 1] = -1; }
            S.K.R[c] = { o: offs(ord), s: offs(sc), h: offs(h), l: offs(l), c: offs(cr), n: L, valid: offs(va), mask: offs(mask) };
          }
        }
        kSweep = { cum: offs(KT.f64(52)), grp: offs(KT.f64(52)), all: offs(KT.f64(52)), tb: multi ? offs(KT.f64(9 * 52)) : 0 };
        if (multi) { mtmp = KT.f64(MK); mrA = KT.f64(Hp); mrB = KT.f64(Hp); }
        wHk = KT.f64(Hp); wHk.set(H.w); wOk = KT.f64(Op); wOk.set(O.w);
        outHk = KT.f64(Hp); outOk = KT.f64(Op);
        for (let d = 0; d <= maxD; d++) {
          const r2f = KT.f64(4 * MK), valf = KT.f64(4 * MK);
          pools[d] = {
            s: KT.f64(4 * MK), tmp: KT.f64(MK), r2f, valf,
            r2: [0, 1, 2, 3].map((a) => r2f.subarray(a * MK, (a + 1) * MK)),
            vals: [0, 1, 2, 3].map((a) => valf.subarray(a * MK, (a + 1) * MK)),
            mH: KT.f64(Hp), mO: KT.f64(Op),
          };
        }
        const move = (n) => {
          if (n.term) return;
          if (n.chance) { for (const c of rivers) move(n.subs[c]); return; }
          const nA = n.acts.length, N = sides[n.player].n, Np = ev(N);
          n.Np = Np;
          n.regret = KT.f32(nA * Np); n.sum = KT.f32(nA * Np);
          if (n.player === 1) {
            const fx = KT.f32(nA * Np);
            for (let a = 0; a < nA; a++) fx.set(n.fixed.subarray(a * N, (a + 1) * N), a * Np);
            n.fixed = fx;
          }
          for (const k of n.kids) move(k);
        };
        move(root);
      }
    }
    function cfrK(n, trav, rH, rO, avg, d, out) {
      if (n.term) { terminal(n, trav, rH, rO, out); return; }
      const T = sides[trav];
      const P = pools[d];
      if (n.chance) {
        const k = KT.k, mH = P.mH, mO = P.mO, NT = ev(T.n);
        out.fill(0, 0, NT);
        for (const c of sample) {
          k.maskCopy(mH.byteOffset, rH.byteOffset, H.K.R[c].mask, ev(H.n));
          k.maskCopy(mO.byteOffset, rO.byteOffset, O.K.R[c].mask, ev(O.n));
          if (RM && heroIP && RM.retilt !== false) {
            const g = retilt(n, c);
            if (g) tiltReach(mO, g, n, c);
          } else if (TA) {
            if (n.tf === undefined) n.tf = tiltAhead(n);
            if (n.tf) tiltReach(mO, n.tf, n, c);
          }
          cfrK(n.subs[c], trav, mH, mO, avg, d + 1, P.tmp);
          k.maskAdd(out.byteOffset, P.tmp.byteOffset, T.K.R[c].mask, NT, scale);
        }
        return;
      }
      const k = KT.k, nA = n.acts.length, Np = n.Np, s = P.s, R2 = P.r2f, V = P.valf, M = MK;
      const base = n.player === 0 ? rH : rO;
      // The current strategy; in the final pass (avg) the average replaces it for every hand that
      // reached this node.
      k.turnStrategy(n.regret.byteOffset, s.byteOffset, R2.byteOffset, base.byteOffset, nA, Np, M,
        n.player === 1 ? n.fixed.byteOffset : 0, p, 1 - p, 1 / nA);
      if (avg) {
        const N = sides[n.player].n, sum = n.sum, fx = n.lineFixed ? n.fixed : null;
        for (let i = 0; i < N; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * Np + i];
          if (!(t > 0)) continue;
          let m = 1;
          if (fx) { let f = 0; for (let a = 0; a < nA; a++) f += fx[a * Np + i]; m = p * f + 1 - p; }
          for (let a = 0; a < nA; a++) { const x = (sum[a * Np + i] / t) * m; s[a * Np + i] = x; R2[a * M + i] = base[i] * x; }
        }
      }
      for (let a = 0; a < nA; a++) {
        if (n.player === 0) cfrK(n.kids[a], trav, P.r2[a], rO, avg, d + 1, P.vals[a]);
        else cfrK(n.kids[a], trav, rH, P.r2[a], avg, d + 1, P.vals[a]);
      }
      const NT = T.n;
      if (n.player !== trav) { k.sumRows(V.byteOffset, out.byteOffset, nA, ev(NT), M); return; }
      // A line node's rows are reach weights, not a strategy (lineModel): for the opponent's own values and regrets each
      // hand plays them scaled to add up to 1.
      if (n.lineFixed) for (let i = 0, N = sides[1].n; i < N; i++) { let m = 0; for (let a = 0; a < nA; a++) m += s[a * Np + i]; if (m > 0) for (let a = 0; a < nA; a++) s[a * Np + i] /= m; }
      if (avg) {
        if (n.player === 0) bestRows(V, M, nA, out, NT);
        else for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * Np + i] * V[a * M + i]; out[i] = v; }
        if (d === 0) n.vals = P.vals.slice(0, nA).map((x) => Float64Array.from(x.subarray(0, NT)));
        return;
      }
      n.t++;
      const tt = n.t, pos = Math.pow(tt, 1.5) / (Math.pow(tt, 1.5) + 1), w = Math.pow(tt / (tt + 1), 2);
      k.turnRegret(n.regret.byteOffset, n.sum.byteOffset, s.byteOffset, V.byteOffset, base.byteOffset, out.byteOffset, nA, Np, M, pos, w);
    }

    const K = Math.min(rivers.length, cfg.riverSamples || 6);
    const rng = mulberry32((cfg.seed >>> 0) || 0x51ed270b);
    const iterations = cfg.iterations || TURN_ITERATIONS;
    const deadline = cfg.timeMs ? tStart + cfg.timeMs : Infinity;
    const outH = KT ? outHk : new Float64Array(H.n), outO = KT ? outOk : new Float64Array(O.n);
    const run = KT ? cfrK : cfr, wH0 = KT ? wHk : H.w, wO0 = KT ? wOk : O.w, SH = KT ? ev(H.n) : H.n;
    let ran = 0;
    const deck = rivers.slice();
    for (let it = 1; it <= iterations; it++) {
      for (let i = 0; i < K; i++) { const j = i + Math.floor(rng() * (deck.length - i)); const x = deck[i]; deck[i] = deck[j]; deck[j] = x; }
      sample = deck.slice(0, K);
      scale = (rivers.length / K) / 44;
      run(root, 0, wH0, wO0, false, 0, outH);
      run(root, 1, wH0, wO0, false, 0, outO);
      ran = it;
      if (Date.now() > deadline) break;
    }
    // Final pass with average strategies over every river card.
    sample = rivers;
    scale = 1 / 44;
    run(root, 0, wH0, wO0, true, 0, outH);
    totals(O.w, O, H);
    const norm = tot[h0] > 0 ? tot[h0] : 1;
    let t = 0;
    for (let a = 0; a < root.acts.length; a++) t += root.sum[a * SH + h0];
    return Object.assign({
      iterations: ran, combos: [H.n, O.n], nodes,
      actions: root.acts.map((a, j) => ({
        kind: a.kind, amount: a.amount, frac: a.frac,
        freq: t > 0 ? root.sum[j * SH + h0] / t : 1 / root.acts.length,
        ev: root.vals[j][h0] / norm,
      })),
    }, AC ? { ac: true } : {});
  }

  // ---------- Flop solver (computer only) ----------
  /*
   * The flop and the turn in one Discounted CFR, with the river checked down (no river
   * betting: the leaves after the turn's betting are showdowns averaged over sampled river
   * cards). Turn cards are chance-sampled per iteration (turn subgames built lazily, one per
   * line and card), river cards too. Hero and the opponent are indexed separately and pruned,
   * like the turn solver. Multiway (cfg.multi): the opponent is the field's hand with the most
   * flop equity and hero's showdown share is scaled by kappa^(rho^bets), as in turnSolve.
   */
  const FLOP_ITERATIONS = 400;
  function flopSolve(cfg) {
    const { board, heroCombo, heroW, oppW, oppStats, p, pot: P0, toCall, stack, heroFirst, heroIP, bigBlind } = cfg;
    const st3 = cfg.strengths3;
    const onBoard = new Uint8Array(52);
    board.forEach((c) => { onBoard[c] = 1; });
    const possible = (k) => !onBoard[COMBO_HI[k]] && !onBoard[COMBO_LO[k]];
    const turns = [];
    for (let c = 0; c < 52; c++) if (!onBoard[c]) turns.push(c);
    const buf = new Int32Array(7);
    for (let j = 0; j < 3; j++) buf[j] = board[j];

    function side(W, keepFrac, must) {
      let mx = 0;
      for (let k = 0; k < NUM_COMBOS; k++) if (possible(k) && W[k] > mx) mx = W[k];
      if (!(mx > 0)) return null;
      const idx = [];
      for (let k = 0; k < NUM_COMBOS; k++) if (possible(k) && (k === must || W[k] > keepFrac * mx)) idx.push(k);
      const n = idx.length, S = { idx, n, hi: new Uint8Array(n), lo: new Uint8Array(n), w: new Float64Array(n), local: new Int32Array(NUM_COMBOS).fill(-1), R: new Array(52 * 52), V: new Array(52) };
      idx.forEach((k, i) => { S.hi[i] = COMBO_HI[k]; S.lo[i] = COMBO_LO[k]; S.w[i] = Math.max(0, W[k]); S.local[k] = i; });
      for (const t of turns) {
        const v = new Uint8Array(n);
        for (let i = 0; i < n; i++) v[i] = S.hi[i] !== t && S.lo[i] !== t ? 1 : 0;
        S.V[t] = v;
      }
      return S;
    }
    const H = side(heroW, cfg.heroPrune != null ? cfg.heroPrune : 0.03, heroCombo), O = side(oppW, cfg.oppPrune != null ? cfg.oppPrune : 0.015, -1);
    if (!H || !O) return null;
    const h0 = H.local[heroCombo];
    if (h0 < 0) return null;
    let meanH = 0;
    for (let i = 0; i < H.n; i++) meanH += H.w[i];
    meanH /= H.n;
    H.w[h0] = Math.max(H.w[h0], 0.25 * meanH, 1e-6);
    H.cross = Int32Array.from(H.idx, (k) => O.local[k]);
    O.cross = Int32Array.from(O.idx, (k) => H.local[k]);
    const NMAX = Math.max(H.n, O.n);
    const sides = [H, O];
    const multi = cfg.multi && cfg.multi.kappa ? cfg.multi : null;
    const kapCache = {};
    // River betting at the end of the turn's lines (cfg.riverBet = bet as a share of the pot; off
    // when unset): instead of a plain check-down, the hand that is ahead bets with probability
    // b (by its river strength in its range) and the other calls with probability c, so strong
    // hands and made draws get paid. b and c per combo and board come from scoresFor.
    const RB = cfg.riverBet > 0 ? { beta: cfg.riverBet } : null;
    if (RB) {
      H.foldR = RB.beta / (1 + RB.beta);
      H.betCut = 0.6;
      O.foldR = clamp(foldAtSize(oppStats, RB.beta, 5), 0.05, 0.9);
      O.betCut = 1 - clamp(streetStats(oppStats, 5).betFreq, 0.15, 0.6);
    }
    let mtmp = multi ? new Float64Array(NMAX) : null, mrA = multi ? new Float64Array(H.n) : null, mrB = multi ? new Float64Array(H.n) : null;
    // The WebAssembly kernels' memory for this solve, when they run (set up below).
    let KM = null, kSweep = null;
    const ev = (x) => x + (x & 1);

    // Scores and showdown order on the board flop + t + r, for both sides (built when first needed).
    function scoresFor(S, key, t, r) {
      const n = S.n, score = new Int32Array(n), valid = new Uint8Array(n), list = [];
      for (let i = 0; i < n; i++) {
        const a = S.hi[i], b = S.lo[i];
        if (a === t || b === t || a === r || b === r) continue;
        score[i] = scoreHole(a, b);
        valid[i] = 1;
        list.push(i);
      }
      const order = sortByScore(list, score);
      const R = { score, valid, order };
      if (RB) {
        // Call and bet probabilities by strength in the side's range on this board (ties share).
        const c = new Float32Array(n), bt = new Float32Array(n);
        let W = 0;
        for (const i of order) W += S.w[i];
        let g = 0, cumW = 0;
        while (g < order.length) {
          let e = g, w = 0;
          const s0 = score[order[g]];
          while (e < order.length && score[order[e]] === s0) { w += S.w[order[e]]; e++; }
          const q = W > 0 ? (cumW + w / 2) / W : (g + e) / 2 / order.length;
          const cc = sigmoid((q - S.foldR) / 0.06), bb = sigmoid((q - S.betCut) / 0.06);
          for (let j = g; j < e; j++) { c[order[j]] = cc; bt[order[j]] = bb; }
          cumW += w;
          g = e;
        }
        R.c = c;
        R.b = bt;
      }
      S.R[key] = R;
    }
    function pairKey(t, r) {
      const key = t * 52 + r;
      if (!H.R[key]) {
        buf[3] = t; buf[4] = r;
        setBoard(buf, 5);
        scoresFor(H, key, t, r);
        scoresFor(O, key, t, r);
        if (KM) kPair(key);
      }
      return key;
    }

    const tot = new Float64Array(NMAX);
    const cum = new Float64Array(52), grp = new Float64Array(52), all = new Float64Array(52);
    function showAdd(r, X, T, key, out, sc, potF, myIn) {
      if (KM) {
        const oX = X.K.R[key], oT = T.K.R[key];
        KM.k.showTurn(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid,
          oT.o, oT.s, oT.h, oT.l, oT.c, oT.n, kSweep.cum, kSweep.grp, kSweep.all, sc, potF, myIn);
        return;
      }
      const RX = X.R[key], RT = T.R[key];
      const oo = RX.order, os = RX.score, xv = RX.valid, to = RT.order, ts = RT.score;
      const xh = X.hi, xl = X.lo, th = T.hi, tl = T.lo, cross = T.cross;
      const no = oo.length, nt = to.length;
      cum.fill(0); all.fill(0);
      let tt = 0;
      for (let j = 0; j < no; j++) { const i = oo[j], x = r[i]; tt += x; all[xh[i]] += x; all[xl[i]] += x; }
      let a = 0, b = 0, cT = 0;
      while (b < nt) {
        const s = ts[to[b]];
        while (a < no && os[oo[a]] < s) { const i = oo[a], x = r[i]; cT += x; cum[xh[i]] += x; cum[xl[i]] += x; a++; }
        let a2 = a, gT = 0;
        while (a2 < no && os[oo[a2]] === s) { const i = oo[a2], x = r[i]; gT += x; grp[xh[i]] += x; grp[xl[i]] += x; a2++; }
        while (b < nt && ts[to[b]] === s) {
          const i = to[b], h = th[i], l = tl[i], ci = cross[i], same = ci >= 0 && xv[ci] ? r[ci] : 0;
          out[i] += sc * (potF * ((cT - cum[h] - cum[l]) + (gT - grp[h] - grp[l] + same) / 2) - myIn * (tt - all[h] - all[l] + same));
          b++;
        }
        for (let j = a; j < a2; j++) { const i = oo[j]; grp[xh[i]] = 0; grp[xl[i]] = 0; }
      }
    }
    // River bets of size B (see RB) for traverser T: when ahead it bets with its b and X calls with
    // X's c; when behind X bets with X's b and T calls with its c. win/lose scale the two parts
    // (wk: per-combo factor on the win part, for multiway).
    const cumC = new Float64Array(52), cumB = new Float64Array(52), grpB = new Float64Array(52), allB = new Float64Array(52);
    function riverExtra(r, X, T, key, out, sc, win, lose, wk) {
      if (KM) {
        const oX = X.K.R[key], oT = T.K.R[key];
        KM.k.riverFlop(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.cc, oX.bb,
          oT.o, oT.s, oT.h, oT.l, oT.n, oT.cc, oT.bb, wk ? wk.byteOffset : 0,
          kSweep.cumC, kSweep.cumB, kSweep.grpB, kSweep.allB, sc, win, lose);
        return;
      }
      const RX = X.R[key], RT = T.R[key];
      const oo = RX.order, os = RX.score, to = RT.order, ts = RT.score;
      const xc = RX.c, xb = RX.b, tc = RT.c, tb = RT.b;
      const xh = X.hi, xl = X.lo, th = T.hi, tl = T.lo;
      const no = oo.length, nt = to.length;
      cumC.fill(0); cumB.fill(0); allB.fill(0);
      let tB = 0;
      for (let j = 0; j < no; j++) { const i = oo[j], x = r[i] * xb[i]; tB += x; allB[xh[i]] += x; allB[xl[i]] += x; }
      let a = 0, b = 0, cC = 0, cB = 0;
      while (b < nt) {
        const s0 = ts[to[b]];
        while (a < no && os[oo[a]] < s0) {
          const i = oo[a], x = r[i], y = x * xc[i], z = x * xb[i];
          cC += y; cumC[xh[i]] += y; cumC[xl[i]] += y;
          cB += z; cumB[xh[i]] += z; cumB[xl[i]] += z;
          a++;
        }
        let a2 = a, gB = 0;
        while (a2 < no && os[oo[a2]] === s0) { const i = oo[a2], z = r[i] * xb[i]; gB += z; grpB[xh[i]] += z; grpB[xl[i]] += z; a2++; }
        while (b < nt && ts[to[b]] === s0) {
          const i = to[b], h = th[i], l = tl[i];
          const below = cC - cumC[h] - cumC[l];
          const above = tB - allB[h] - allB[l] - (cB - cumB[h] - cumB[l]) - (gB - grpB[h] - grpB[l]);
          out[i] += sc * ((wk ? win * wk[i] : win) * tb[i] * below - lose * tc[i] * above);
          b++;
        }
        for (let j = a; j < a2; j++) { const i = oo[j]; grpB[xh[i]] = 0; grpB[xl[i]] = 0; }
      }
    }
    function riverBets(r, X, T, key, out, sc, B, kap, trav) {
      if (!kap) { riverExtra(r, X, T, key, out, sc, B, B, null); return; }
      // Multiway: hero only wins the bet when it also beats the others (kap); the field loses
      // it to hero only then.
      if (trav === 0) { riverExtra(r, X, T, key, out, sc, B, B, kap); return; }
      for (let i = 0; i < X.n; i++) mrA[i] = r[i] * kap[i];
      riverExtra(r, X, T, key, out, sc, B, 0, null);
      riverExtra(mrA, X, T, key, out, sc, 0, B, null);
    }
    function kapAt(nb) {
      if (kapCache[nb]) return kapCache[nb];
      const e = Math.pow(multi.rho, nb), out = KM ? KM.f64(ev(H.n)) : new Float64Array(H.n);
      for (let i = 0; i < H.n; i++) out[i] = Math.pow(clamp(multi.kappa[H.idx[i]] || 1, 0.05, 1.05), e);
      return (kapCache[nb] = out);
    }
    function show(r, X, T, key, out, sc, potF, myIn, kap, trav) {
      if (!kap) { showAdd(r, X, T, key, out, sc, potF, myIn); return; }
      if (KM) {
        const oX = X.K.R[key], oT = T.K.R[key];
        if (trav === 0) {
          KM.k.showMulti0(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid, oT.o, oT.s, oT.h, oT.l, oT.c, oT.n,
            kap.byteOffset, kSweep.cum, kSweep.grp, kSweep.all, sc * potF, sc, myIn);
        } else {
          KM.k.showMulti1(r.byteOffset, out.byteOffset, oX.o, oX.s, oX.h, oX.l, oX.n, oX.valid, kap.byteOffset,
            oT.o, oT.s, oT.h, oT.l, oT.c, oT.n, kSweep.tb, sc, potF, -potF, myIn);
        }
        return;
      }
      if (trav === 0) {
        mtmp.fill(0, 0, T.n);
        showAdd(r, X, T, key, mtmp, 1, 1, 0);
        for (let i = 0; i < T.n; i++) out[i] += sc * potF * kap[i] * mtmp[i];
        showAdd(r, X, T, key, out, sc, 0, myIn);
        return;
      }
      for (let i = 0; i < X.n; i++) { mrA[i] = r[i] * kap[i]; mrB[i] = r[i] * (1 - kap[i]); }
      showAdd(mrA, X, T, key, out, sc, potF, 0);
      showAdd(mrB, X, T, key, out, sc, 0, -potF);
      showAdd(r, X, T, key, out, sc, 0, myIn);
    }
    function totals(r, X, T) {
      all.fill(0);
      let tt = 0;
      for (let i = 0; i < X.n; i++) { const x = r[i]; tt += x; all[X.hi[i]] += x; all[X.lo[i]] += x; }
      for (let i = 0; i < T.n; i++) tot[i] = tt - all[T.hi[i]] - all[T.lo[i]] + (T.cross[i] >= 0 ? r[T.cross[i]] : 0);
    }
    function foldValues(r, X, T, out, g) {
      if (KM) {
        KM.k.foldTurn(r.byteOffset, out.byteOffset, X.K.hi, X.K.lo, X.n, T.K.hi, T.K.lo, T.K.cross, T.n, kSweep.all, g);
        return;
      }
      all.fill(0);
      let tt = 0;
      const xh = X.hi, xl = X.lo, th = T.hi, tl = T.lo, cross = T.cross, nx = X.n, nt = T.n;
      for (let i = 0; i < nx; i++) { const x = r[i]; tt += x; all[xh[i]] += x; all[xl[i]] += x; }
      for (let i = 0; i < nt; i++) { const ci = cross[i]; out[i] = g * (tt - all[th[i]] - all[tl[i]] + (ci >= 0 ? r[ci] : 0)); }
    }

    // ----- the read's strategy for the opponent -----
    const round = (x) => roundChips(x, bigBlind);
    const betFrac = clamp(oppStats.betSize || 0.6, 0.33, 1);
    const qFlop = new Float64Array(O.n);
    {
      const q = rangeQuantiles(oppW, st3.ehs);
      for (let i = 0; i < O.n; i++) qFlop[i] = q[O.idx[i]];
    }
    // Answers to hero's flop bets rank draws higher (cfg.respDraw, RESP_DRAW).
    const respF = respScore(st3, cfg.respDraw);
    let qFlopR = null;
    if (respF !== st3.ehs) {
      const q = rangeQuantiles(oppW, respF);
      qFlopR = new Float64Array(O.n);
      for (let i = 0; i < O.n; i++) qFlopR[i] = q[O.idx[i]];
    }
    // The opponent's hand strength on a turn card: its average showdown rank (among their
    // hands) over a fixed set of river cards, so draws count. Quantiles inside reach fr.
    const tStrength = new Array(52);
    function turnStrength(t) {
      if (tStrength[t]) return tStrength[t];
      const s = new Float64Array(O.n), rv = turns.filter((c) => c !== t), step = Math.max(1, Math.floor(rv.length / 12));
      let m = 0;
      for (let j = (t * 7) % step; j < rv.length; j += step) {
        const key = pairKey(t, rv[j]), ord = O.R[key].order, len = ord.length;
        for (let g = 0; g < len; g++) s[ord[g]] += (g + 0.5) / len;
        m++;
      }
      for (let i = 0; i < O.n; i++) s[i] /= Math.max(1, m);
      return (tStrength[t] = s);
    }
    function turnQuantiles(fr, t) {
      const st = turnStrength(t), v = O.V[t], ids = [], q = new Float64Array(O.n);
      let T = 0;
      for (let i = 0; i < O.n; i++) if (v[i]) { ids.push(i); T += fr[i]; }
      ids.sort((a, b) => st[a] - st[b]);
      if (!(T > 0)) { ids.forEach((i, j) => { q[i] = (j + 0.5) / ids.length; }); return q; }
      let c = 0;
      for (const i of ids) { q[i] = (c + fr[i] / 2) / T; c += fr[i]; }
      return q;
    }
    function fixedStrategy(acts, facingFrac, vsRaise, rootRaise, q, n5, aggS, qr) {
      const st = streetStats(oppStats, n5);
      const bf = clamp(st.betFreq, 0.05, 0.9), vr = valueShare(oppStats, betFrac);
      const N = O.n, nA = acts.length, s = new Float32Array(nA * N), pr = new Float64Array(nA);
      const hasRaise = facingFrac != null && acts.some((a) => !a.isCall && a.kind !== 'fold');
      const foldQ = facingFrac == null ? 0 : aggS * foldAtSize(oppStats, facingFrac, n5);
      const rq = 1 - clamp(st.raiseFreq, 0.02, 0.3);
      for (let i = 0; i < N; i++) {
        let qi = q[i];
        if (facingFrac == null) {
          const a = sigmoid((qi - (1 - bf * vr)) / 0.035);
          const pBet = a + (1 - a) * sigmoid((bf * (1 - vr) - qi) / 0.035);
          const nBets = Math.max(1, nA - 1);
          for (let j = 0; j < nA; j++) pr[j] = acts[j].kind === 'check' ? 1 - pBet : pBet / nBets;
        } else {
          let pCont;
          if (rootRaise) pCont = sigmoid((qi - 0.9 * (1 - vr)) / 0.04);
          else if (vsRaise) pCont = qi >= 1 - bf * vr ? 1 : qi < bf * (1 - vr) ? 0.1 : 0.5;
          else { if (qr) qi = qr[i]; pCont = sigmoid((qi - foldQ) / 0.04); }
          // A short raise (an all-in a chip over the call) folds no more of the range than a bet of that price.
          if ((rootRaise || vsRaise) && facingFrac < 0.25 && cfg.raisePrice !== false) pCont = Math.max(pCont, sigmoid((qi - foldQ) / 0.04));
          const pRaise = sigmoid((qi - rq) / 0.03);
          for (let j = 0; j < nA; j++) {
            const a = acts[j];
            if (a.kind === 'fold') pr[j] = 1 - pCont;
            else if (a.isCall) pr[j] = pCont * (hasRaise ? 1 - pRaise : 1);
            else pr[j] = pCont * pRaise;
          }
        }
        let t = 0;
        for (let j = 0; j < nA; j++) t += pr[j];
        for (let j = 0; j < nA; j++) s[j * N + i] = t > 0 ? pr[j] / t : 1 / nA;
      }
      return s;
    }
    const aggAlways = cfg.aggScale || 1, aggIfBet = cfg.aggScaleIfAgg || 1;

    // ----- tree -----
    const maxIn = (pl) => (pl === 0 ? stack : Math.max(0, stack - toCall));
    const flopBets = (cfg.flopBets || [0.33, 0.75]).slice(0, 3), turnBets = (cfg.turnBets || [0.5, 1]).slice(0, 3);
    let nodes = 0;
    function makeNode(n5, card, player, hIn, oIn, facing, raisesLeft, lastToAct, vsRaise, fr, oppAgg, q, nb) {
      nodes++;
      const potNow = P0 + hIn + oIn;
      const myIn = player === 0 ? hIn : oIn;
      const left = maxIn(player) - myIn;
      const acts = [], kids = [];
      const add = (a, k) => { if (!acts.some((x) => x.kind === a.kind && Math.abs(x.amount - a.amount) < 1e-9)) { acts.push(a); kids.push(k); } };
      const after = (amt) => (player === 0 ? [hIn + amt, oIn] : [hIn, oIn + amt]);
      const close = (h, o, frc, agg, nb2) => {
        if (n5 === 4) return { term: 'show', card, hIn: h, oIn: o, nb: nb2 };
        if (h >= maxIn(0) - 1e-9 || o >= maxIn(1) - 1e-9) return { term: 'allin', hIn: h, oIn: o, nb: nb2 };
        return { chance: true, hIn: h, oIn: o, fr: frc, oppAgg: agg, subs: new Array(52), nb: nb2 };
      };
      if (facing > 0) {
        add({ kind: 'fold', amount: 0 }, { term: 'fold', winner: 1 - player, hIn, oIn });
        const c = Math.min(facing, left);
        const [h2, o2] = after(c);
        add({ kind: c >= left - 1e-9 ? 'allin' : 'call', amount: c, isCall: true }, (frc) => close(h2, o2, frc, oppAgg, nb));
        if (raisesLeft > 0 && left > facing + 1e-9) {
          const r = Math.min(left, round(facing + (potNow + facing)));
          const [h3, o3] = after(r);
          add({ kind: r >= left - 1e-9 ? 'allin' : 'raise', amount: r, frac: (r - facing) / (potNow + facing) },
            (frc) => makeNode(n5, card, 1 - player, h3, o3, r - facing, raisesLeft - 1, true, true, frc, oppAgg || player === 1, q, nb + 1));
        }
      } else {
        add({ kind: 'check', amount: 0 }, (frc) => (lastToAct ? close(hIn, oIn, frc, oppAgg, nb) : makeNode(n5, card, 1 - player, hIn, oIn, 0, raisesLeft, true, false, frc, oppAgg, q, nb)));
        const fracs = player === 0 ? (n5 === 3 ? flopBets : turnBets) : [betFrac];
        for (const f of fracs) {
          const b = Math.min(left, Math.max(bigBlind, round(f * potNow))); // a bet is at least the big blind
          if (b <= 0) continue;
          const [h2, o2] = after(b);
          add({ kind: b >= left - 1e-9 ? 'allin' : 'bet', amount: b, frac: b / potNow },
            (frc) => makeNode(n5, card, 1 - player, h2, o2, b, raisesLeft, true, false, frc, oppAgg || player === 1, q, nb + 1));
        }
      }
      const N = sides[player].n;
      const n = { player, acts, hIn, oIn, n5, card, t: 0 };
      n.regret = new Float32Array(acts.length * N);
      n.sum = new Float32Array(acts.length * N);
      if (player === 1) {
        const aggS = n5 === 3 ? aggAlways : (oppAgg ? aggIfBet : aggAlways);
        const rootRaise = !!vsRaise && n5 === 3 && toCall > 0 && oIn === 0;
        n.fixed = fixedStrategy(acts, facing > 0 ? facing / (potNow - facing) : null, !!vsRaise, rootRaise, q, n5, aggS,
          n5 === 3 && qFlopR && facing > 0 && !vsRaise ? qFlopR : null);
        n.kids = kids.map((k, j) => {
          if (typeof k !== 'function') return k;
          const f2 = new Float64Array(N);
          for (let i = 0; i < N; i++) f2[i] = fr[i] * n.fixed[j * N + i];
          return k(f2);
        });
      } else n.kids = kids.map((k) => (typeof k === 'function' ? k(fr) : k));
      return n;
    }
    function turnRoot(ch, t) {
      const q = turnQuantiles(ch.fr, t);
      return makeNode(4, t, heroIP ? 1 : 0, ch.hIn, ch.oIn, 0, 1, false, false, ch.fr, ch.oppAgg, q, ch.nb);
    }
    const fr0 = Float64Array.from(O.w);
    const root = toCall > 0
      ? makeNode(3, -1, 0, 0, 0, toCall, 1, true, false, fr0, false, qFlop, 1)
      : makeNode(3, -1, 0, 0, 0, 0, 1, !heroFirst, false, fr0, false, qFlop, 0);

    // ----- Discounted CFR with chance-sampled turn and river cards -----
    const pools = [];
    const pool = (d) => {
      if (pools[d]) return pools[d];
      const r2f = new Float64Array(4 * NMAX), valf = new Float64Array(4 * NMAX);
      return (pools[d] = {
        s: new Float64Array(4 * NMAX), tmp: new Float64Array(NMAX), r2f, valf,
        r2: [0, 1, 2, 3].map((a) => r2f.subarray(a * NMAX, (a + 1) * NMAX)),
        vals: [0, 1, 2, 3].map((a) => valf.subarray(a * NMAX, (a + 1) * NMAX)),
        mH: new Float64Array(H.n), mO: new Float64Array(O.n),
      });
    };
    // Training samples a few turn and river cards per iteration (disjoint, so every river differs
    // from every turn card); the final pass uses every turn card and finalR[t] rivers for each.
    let sampleT = turns, sampleR = turns, scaleT = 1 / 45, scaleR = 1 / 44, finalR = null;
    const riversFor = (t) => (finalR ? finalR[t] : sampleR);
    function terminal(n, trav, rH, rO, out) {
      const T = sides[trav], X = sides[1 - trav], r = trav === 0 ? rO : rH;
      const myIn = trav === 0 ? n.hIn : n.oIn;
      if (n.term === 'fold') {
        const heroGain = n.winner === 0 ? P0 + n.oIn : -n.hIn;
        foldValues(r, X, T, out, trav === 0 ? heroGain : P0 - heroGain);
        return;
      }
      const potF = P0 + n.hIn + n.oIn;
      const kap = multi ? kapAt(n.nb || 0) : null;
      out.fill(0, 0, T.n);
      if (n.term === 'show') {
        const L = RB ? Math.min(maxIn(0) - n.hIn, maxIn(1) - n.oIn) : 0;
        const B = L > 0 ? Math.min(L, RB.beta * potF) : 0;
        const kap2 = B > 0 && multi ? kapAt((n.nb || 0) + 1) : null;
        for (const rc of riversFor(n.card)) {
          const key = pairKey(n.card, rc);
          show(r, X, T, key, out, scaleR, potF, myIn, kap, trav);
          if (B > 0) riverBets(r, X, T, key, out, scaleR, B, kap2, trav);
        }
        return;
      }
      // All-in on the flop: both cards to come.
      for (const t of sampleT) for (const rc of riversFor(t)) show(r, X, T, pairKey(t, rc), out, scaleT * scaleR, potF, myIn, kap, trav);
    }
    function cfr(n, trav, rH, rO, avg, d, out) {
      if (n.term) { terminal(n, trav, rH, rO, out); return; }
      const T = sides[trav];
      const P = pool(d);
      if (n.chance) {
        out.fill(0, 0, T.n);
        for (const t of sampleT) {
          const vH = H.V[t], vO = O.V[t], mH = P.mH, mO = P.mO;
          for (let i = 0; i < H.n; i++) mH[i] = vH[i] ? rH[i] : 0;
          for (let i = 0; i < O.n; i++) mO[i] = vO[i] ? rO[i] : 0;
          if (!n.subs[t]) n.subs[t] = turnRoot(n, t);
          cfr(n.subs[t], trav, mH, mO, avg, d + 1, P.tmp);
          const vd = T.V[t], tmp = P.tmp;
          for (let i = 0; i < T.n; i++) if (vd[i]) out[i] += scaleT * tmp[i];
        }
        return;
      }
      const nA = n.acts.length, N = sides[n.player].n, s = P.s, R2 = P.r2f, V = P.valf, M = NMAX;
      const reg = n.regret, sum = n.sum, fx = n.fixed;
      const base = n.player === 0 ? rH : rO;
      // In the final pass (avg) a hand that never reached this node (or a subgame first built
      // there) plays its current strategy, not a uniform one.
      const mix = n.player === 1, q1 = 1 - p, u = 1 / nA;
      for (let i = 0; i < N; i++) {
        if (avg) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * N + i];
          if (t > 0) {
            for (let a = 0; a < nA; a++) { const x = sum[a * N + i] / t; s[a * N + i] = x; R2[a * M + i] = base[i] * x; }
            continue;
          }
        }
        let t = 0;
        for (let a = 0; a < nA; a++) { const r = reg[a * N + i]; if (r > 0) t += r; }
        const inv = t > 0 ? 1 / t : 0;
        for (let a = 0; a < nA; a++) {
          const r = reg[a * N + i];
          let x = t > 0 ? (r > 0 ? r * inv : 0) : u;
          if (mix) x = p * fx[a * N + i] + q1 * x;
          s[a * N + i] = x;
          R2[a * M + i] = base[i] * x;
        }
      }
      for (let a = 0; a < nA; a++) {
        if (n.player === 0) cfr(n.kids[a], trav, P.r2[a], rO, avg, d + 1, P.vals[a]);
        else cfr(n.kids[a], trav, rH, P.r2[a], avg, d + 1, P.vals[a]);
      }
      const NT = T.n;
      if (n.player !== trav) {
        for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += V[a * M + i]; out[i] = v; }
        return;
      }
      if (avg) {
        if (n.player === 0) bestRows(V, M, nA, out, NT);
        else for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * N + i] * V[a * M + i]; out[i] = v; }
        if (d === 0) n.vals = P.vals.slice(0, nA).map((x) => Float64Array.from(x.subarray(0, NT)));
        return;
      }
      n.t++;
      const tt = n.t, pos = Math.pow(tt, 1.5) / (Math.pow(tt, 1.5) + 1), w = Math.pow(tt / (tt + 1), 2);
      for (let i = 0; i < NT; i++) {
        let v = 0;
        for (let a = 0; a < nA; a++) v += s[a * N + i] * V[a * M + i];
        out[i] = v;
        const b = base[i];
        for (let a = 0; a < nA; a++) {
          const j = a * N + i, r = reg[j];
          reg[j] = (r > 0 ? r * pos : r * 0.5) + V[a * M + i] - v;
          sum[j] = sum[j] * w + b * s[j];
        }
      }
    }

    // ----- the same CFR with the WebAssembly kernels. Every turn subgame is built up front (the
    // final pass builds them all anyway, and building them doesn't depend on the order), so the
    // tree's buffers fit in one kernel memory of their own, with room for the showdown data of
    // every turn and river pair (written when a pair is first needed, like the JS path). Each
    // side's rows are padded to an even length; the padding lanes never feed a real hand's
    // numbers. -----
    const tStart = Date.now();
    const MK = ev(NMAX);
    let wHk = null, wOk = null, outHk = null, outOk = null;
    // A pair's showdown data in kernel memory: per side the hands in score order (index, score
    // with a sentinel above all, cards, the other side's index) and which hands are live; with
    // river bets also the call and bet probabilities in score order.
    function kPair(key) {
      for (const S of sides) {
        const R = S.R[key], L = R.order.length;
        const ord = KM.i32(L), sc = KM.i32(L + 1), h = KM.u8(L), l = KM.u8(L), cr = KM.i32(L), va = KM.u8(S.n);
        for (let j = 0; j < L; j++) { const i = R.order[j]; ord[j] = i; sc[j] = R.score[i]; h[j] = S.hi[i]; l[j] = S.lo[i]; cr[j] = S.cross[i]; }
        sc[L] = 0x7fffffff;
        va.set(R.valid);
        const o = { o: ord.byteOffset, s: sc.byteOffset, h: h.byteOffset, l: l.byteOffset, c: cr.byteOffset, n: L, valid: va.byteOffset, cc: 0, bb: 0 };
        if (RB) {
          const cc = KM.f32(L), bb = KM.f32(L);
          for (let j = 0; j < L; j++) { cc[j] = R.c[R.order[j]]; bb[j] = R.b[R.order[j]]; }
          o.cc = cc.byteOffset; o.bb = bb.byteOffset;
        }
        S.K.R[key] = o;
        // Only the order is still read in JS (turn strengths); it now lives in kernel memory.
        S.R[key] = { order: ord };
      }
    }
    if (kernels()) {
      let maxD = 0, maxNb = 0, bytes = 0;
      const B = arenaBytes, Hp = ev(H.n), Op = ev(O.n);
      const walk = (n, d) => {
        if (n.term) { if ((n.nb || 0) > maxNb) maxNb = n.nb || 0; return; }
        if (d > maxD) maxD = d;
        if (n.chance) {
          for (const t of turns) { if (!n.subs[t]) n.subs[t] = turnRoot(n, t); walk(n.subs[t], d + 1); }
          return;
        }
        bytes += (n.player === 1 ? 3 : 2) * B(n.acts.length * ev(sides[n.player].n), 4);
        for (const k of n.kids) walk(k, d + 1);
      };
      walk(root, 0);
      bytes += (maxD + 1) * (3 * B(4 * MK, 8) + B(MK, 8) + B(Hp, 8) + B(Op, 8)) + 2 * (B(Hp, 8) + B(Op, 8)) + 7 * B(52, 8);
      const pairs = turns.length * (turns.length - 1);
      for (const S of sides) {
        bytes += 2 * B(S.n, 1) + B(S.n, 4) + turns.length * B(2 * ev(S.n), 4);
        bytes += pairs * (3 * B(S.n, 4) + B(S.n + 1, 4) + 3 * B(S.n, 1) + (RB ? 2 * B(S.n, 4) : 0));
      }
      if (multi) bytes += B(MK, 8) + 2 * B(Hp, 8) + (maxNb + 2) * B(Hp, 8) + B(9 * 52, 8);
      KM = arenaOwn(bytes);
      if (KM) {
        for (const S of sides) {
          const hi = KM.u8(S.n), lo = KM.u8(S.n), cross = KM.i32(S.n);
          hi.set(S.hi); lo.set(S.lo); cross.set(S.cross);
          S.K = { hi: hi.byteOffset, lo: lo.byteOffset, cross: cross.byteOffset, R: new Array(52 * 52), V: new Array(52) };
          // Which hands are live with each turn card, as lane masks (two -1 words per live hand).
          for (const t of turns) {
            const mask = KM.i32(2 * ev(S.n)), v = S.V[t];
            for (let i = 0; i < S.n; i++) if (v[i]) { mask[2 * i] = -1; mask[2 * i + 1] = -1; }
            S.K.V[t] = mask.byteOffset;
          }
        }
        for (let key = 0; key < 52 * 52; key++) if (H.R[key]) kPair(key);
        const sw = () => KM.f64(52).byteOffset;
        kSweep = { cum: sw(), grp: sw(), all: sw(), cumC: sw(), cumB: sw(), grpB: sw(), allB: sw(), tb: multi ? KM.f64(9 * 52).byteOffset : 0 };
        if (multi) { mtmp = KM.f64(MK); mrA = KM.f64(Hp); mrB = KM.f64(Hp); }
        wHk = KM.f64(Hp); wHk.set(H.w); wOk = KM.f64(Op); wOk.set(O.w);
        outHk = KM.f64(Hp); outOk = KM.f64(Op);
        for (let d = 0; d <= maxD; d++) {
          const r2f = KM.f64(4 * MK), valf = KM.f64(4 * MK);
          pools[d] = {
            s: KM.f64(4 * MK), tmp: KM.f64(MK), r2f, valf,
            r2: [0, 1, 2, 3].map((a) => r2f.subarray(a * MK, (a + 1) * MK)),
            vals: [0, 1, 2, 3].map((a) => valf.subarray(a * MK, (a + 1) * MK)),
            mH: KM.f64(Hp), mO: KM.f64(Op),
          };
        }
        const move = (n) => {
          if (n.term) return;
          if (n.chance) { for (const t of turns) move(n.subs[t]); return; }
          const nA = n.acts.length, N = sides[n.player].n, Np = ev(N);
          n.Np = Np;
          n.regret = KM.f32(nA * Np); n.sum = KM.f32(nA * Np);
          if (n.player === 1) {
            const fx = KM.f32(nA * Np);
            for (let a = 0; a < nA; a++) fx.set(n.fixed.subarray(a * N, (a + 1) * N), a * Np);
            n.fixed = fx;
          }
          for (const k of n.kids) move(k);
        };
        move(root);
      }
    }
    function cfrK(n, trav, rH, rO, avg, d, out) {
      if (n.term) { terminal(n, trav, rH, rO, out); return; }
      const T = sides[trav];
      const P = pools[d];
      if (n.chance) {
        const k = KM.k, mH = P.mH, mO = P.mO, NT = ev(T.n);
        out.fill(0, 0, NT);
        for (const t of sampleT) {
          k.maskCopy(mH.byteOffset, rH.byteOffset, H.K.V[t], ev(H.n));
          k.maskCopy(mO.byteOffset, rO.byteOffset, O.K.V[t], ev(O.n));
          cfrK(n.subs[t], trav, mH, mO, avg, d + 1, P.tmp);
          k.maskAdd(out.byteOffset, P.tmp.byteOffset, T.K.V[t], NT, scaleT);
        }
        return;
      }
      const k = KM.k, nA = n.acts.length, Np = n.Np, s = P.s, R2 = P.r2f, V = P.valf, M = MK;
      const base = n.player === 0 ? rH : rO;
      // The current strategy; in the final pass (avg) the average replaces it for every hand that
      // reached this node.
      k.turnStrategy(n.regret.byteOffset, s.byteOffset, R2.byteOffset, base.byteOffset, nA, Np, M,
        n.player === 1 ? n.fixed.byteOffset : 0, p, 1 - p, 1 / nA);
      if (avg) {
        const N = sides[n.player].n, sum = n.sum;
        for (let i = 0; i < N; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += sum[a * Np + i];
          if (t > 0) for (let a = 0; a < nA; a++) { const x = sum[a * Np + i] / t; s[a * Np + i] = x; R2[a * M + i] = base[i] * x; }
        }
      }
      for (let a = 0; a < nA; a++) {
        if (n.player === 0) cfrK(n.kids[a], trav, P.r2[a], rO, avg, d + 1, P.vals[a]);
        else cfrK(n.kids[a], trav, rH, P.r2[a], avg, d + 1, P.vals[a]);
      }
      const NT = T.n;
      if (n.player !== trav) { k.sumRows(V.byteOffset, out.byteOffset, nA, ev(NT), M); return; }
      if (avg) {
        if (n.player === 0) bestRows(V, M, nA, out, NT);
        else for (let i = 0; i < NT; i++) { let v = 0; for (let a = 0; a < nA; a++) v += s[a * Np + i] * V[a * M + i]; out[i] = v; }
        if (d === 0) n.vals = P.vals.slice(0, nA).map((x) => Float64Array.from(x.subarray(0, NT)));
        return;
      }
      n.t++;
      const tt = n.t, pos = Math.pow(tt, 1.5) / (Math.pow(tt, 1.5) + 1), w = Math.pow(tt / (tt + 1), 2);
      k.turnRegret(n.regret.byteOffset, n.sum.byteOffset, s.byteOffset, V.byteOffset, base.byteOffset, out.byteOffset, nA, Np, M, pos, w);
    }

    const KT = Math.min(turns.length - 1, cfg.turnSamples || 3), KR = Math.min(turns.length - KT, cfg.riverSamples || 4);
    const rng = mulberry32((cfg.seed >>> 0) || 0x2f6b9e41);
    const iterations = cfg.iterations || FLOP_ITERATIONS;
    const deadline = cfg.timeMs ? tStart + cfg.timeMs : Infinity;
    const outH = KM ? outHk : new Float64Array(H.n), outO = KM ? outOk : new Float64Array(O.n);
    const run = KM ? cfrK : cfr, wH0 = KM ? wHk : H.w, wO0 = KM ? wOk : O.w, SH = KM ? ev(H.n) : H.n;
    const deck = turns.slice();
    const shuffle = (k) => { for (let i = 0; i < k; i++) { const j = i + Math.floor(rng() * (deck.length - i)); const x = deck[i]; deck[i] = deck[j]; deck[j] = x; } };
    let ran = 0;
    for (let it = 1; it <= iterations; it++) {
      shuffle(KT + KR);
      sampleT = deck.slice(0, KT);
      sampleR = deck.slice(KT, KT + KR);
      scaleT = (turns.length / KT) / 45;
      scaleR = ((turns.length - 1) / KR) / 44;
      run(root, 0, wH0, wO0, false, 0, outH);
      run(root, 1, wH0, wO0, false, 0, outO);
      ran = it;
      if (Date.now() > deadline) break;
    }
    // Final pass with average strategies: every turn card, KF river cards for each.
    const KF = Math.min(turns.length - 2, cfg.finalRivers || 10);
    shuffle(KF + 1);
    finalR = new Array(52);
    for (const t of turns) finalR[t] = deck.slice(0, KF + 1).filter((c) => c !== t).slice(0, KF);
    sampleT = turns;
    scaleT = 1 / 45;
    scaleR = ((turns.length - 1) / KF) / 44;
    run(root, 0, wH0, wO0, true, 0, outH);
    totals(O.w, O, H);
    const norm = tot[h0] > 0 ? tot[h0] : 1;
    let t = 0;
    for (let a = 0; a < root.acts.length; a++) t += root.sum[a * SH + h0];
    return {
      iterations: ran, combos: [H.n, O.n], nodes,
      actions: root.acts.map((a, j) => ({
        kind: a.kind, amount: a.amount, frac: a.frac,
        freq: t > 0 ? root.sum[j * SH + h0] / t : 1 / root.acts.length,
        ev: root.vals[j][h0] / norm,
      })),
    };
  }

  // ---------- Preflop solver ----------
  /*
   * Preflop spots get a range-vs-range solve over the 169 starting-hand classes with
   * Discounted CFR, like the river solver. The tree has hero's sizes at the root, then
   * pot-size raises and all-ins (up to four raises in all). Leaves are folds, all-ins (all-in
   * equity from the table above) and calls that see a flop, where each side's equity is
   * scaled by how well its hand plays (position, suitedness, connectedness, pairs; less with
   * short stacks) and the pot is split by those realized shares. The opponent plays the
   * read's strategy with weight p and an adaptive one with the rest. When several players
   * are still to act behind an open, they are solved as one "field" whose hand is the
   * strongest of theirs (it folds only when all of them would).
   */
  const PREFLOP_ITERATIONS = 300;
  let PF_COMPAT = null;
  // Number of (combo of class a, combo of class b) pairs that don't share a card.
  function preflopCompat() {
    if (PF_COMPAT) return PF_COMPAT;
    const C = new Float64Array(169 * 169);
    for (let x = 0; x < NUM_COMBOS; x++) {
      const x1 = COMBO_HI[x], x2 = COMBO_LO[x], row = COMBO_CLASS[x] * 169;
      for (let y = 0; y < NUM_COMBOS; y++) {
        const y1 = COMBO_HI[y], y2 = COMBO_LO[y];
        if (x1 === y1 || x1 === y2 || x2 === y1 || x2 === y2) continue;
        C[row + COMBO_CLASS[y]]++;
      }
    }
    PF_COMPAT = C;
    return C;
  }
  // Ranks of each class and how many of its combos hold one given card of a rank, for
  // blocker-aware totals in O(169): mass[a] = |a| * (T - P[r1] - P[r2] + w[a]).
  const CLASS_R1 = new Uint8Array(169), CLASS_R2 = new Uint8Array(169), CLASS_PER_CARD = new Uint8Array(169);
  for (let c = 0; c < 169; c++) {
    const row = Math.floor(c / 13), col = c % 13;
    CLASS_R1[c] = 12 - Math.min(row, col); CLASS_R2[c] = 12 - Math.max(row, col);
    CLASS_PER_CARD[c] = row === col ? 3 : row < col ? 1 : 3;
  }
  const PF_P = new Float64Array(13);
  function classMass(r, out, g) {
    PF_P.fill(0);
    let T = 0;
    for (let b = 0; b < 169; b++) {
      const w = r[b];
      if (w === 0) continue;
      T += CLASS_COMBO_COUNT[b] * w;
      const m = CLASS_PER_CARD[b] * w;
      PF_P[CLASS_R1[b]] += m;
      if (CLASS_R2[b] !== CLASS_R1[b]) PF_P[CLASS_R2[b]] += m;
    }
    for (let a = 0; a < 169; a++) out[a] = g * CLASS_COMBO_COUNT[a] * (T - PF_P[CLASS_R1[a]] - PF_P[CLASS_R2[a]] + r[a]);
    return out;
  }
  let PF_MEQ = null;
  // How well each class plays after the flop, before position and stack depth.
  const CLASS_PLAY = (() => {
    const out = new Float64Array(169);
    for (let c = 0; c < 169; c++) {
      const row = Math.floor(c / 13), col = c % 13;
      const pair = row === col, suited = row < col, gap = Math.abs(row - col);
      let play = 0;
      if (suited) play += 0.04;
      if (pair) play += 0.02;
      else if (gap <= 2) play += 0.02;
      else if (gap >= 4 && !suited) play -= 0.04;
      out[c] = play;
    }
    return out;
  })();
  function classQuantiles(w) {
    const order = Array.from({ length: 169 }, (_, c) => c).sort((a, b) => CLASS_STRENGTH[a] - CLASS_STRENGTH[b]);
    let tot = 0;
    for (let c = 0; c < 169; c++) tot += w[c] * CLASS_COMBO_COUNT[c];
    const q = new Float64Array(169);
    let cum = 0;
    for (const c of order) {
      const m = w[c] * CLASS_COMBO_COUNT[c];
      q[c] = tot > 0 ? (cum + m / 2) / tot : CLASS_STRENGTH[c];
      cum += m;
    }
    return q;
  }
  // The field's hand when several players are still to act: the strongest hand among the
  // players who continue (player i continues with the top conts[i] of their range), or, when
  // nobody would, the strongest hand overall. As class weights, by preflop order.
  function fieldMax(ws, conts) {
    const order = Array.from({ length: 169 }, (_, c) => c).sort((a, b) => CLASS_STRENGTH[a] - CLASS_STRENGTH[b]);
    const tots = ws.map((w) => { let t = 0; for (let c = 0; c < 169; c++) t += w[c] * CLASS_COMBO_COUNT[c]; return t || 1; });
    const cums = ws.map(() => 0);
    const keep = ws.map((w, i) => 1 - clamp(conts ? conts[i] : 1, 0, 1));
    const foldAll = keep.reduce((a, x) => a * x, 1);
    const out = new Float64Array(169);
    let prev = 0;
    for (const c of order) {
      let all = 1, cont = 1;
      for (let i = 0; i < ws.length; i++) {
        cums[i] += ws[i][c] * CLASS_COMBO_COUNT[c];
        const F = Math.min(1, cums[i] / tots[i]);
        all *= F; cont *= Math.max(F, keep[i]);
      }
      const cdf = all < foldAll ? all : cont;
      out[c] = Math.max(0, cdf - prev) / CLASS_COMBO_COUNT[c];
      prev = Math.max(prev, cdf);
    }
    return out;
  }
  function classWeights(W) {
    const cw = new Float64Array(169);
    for (let k = 0; k < NUM_COMBOS; k++) if (W[k] > cw[COMBO_CLASS[k]]) cw[COMBO_CLASS[k]] = W[k];
    return cw;
  }

  // Multiway inputs for preflopSolve: K opponents, how many are in at the flop after hero's call
  // (kCall) or first raise (kRaise(amount)), and kappa per hero class: hero's K-way pot share at
  // showdown over hero's share against the field's strongest hand (the hand the solver plays
  // against). Both come from the same sampled boards and opponent hands, so the ratio is steady.
  function preflopMulti(opps, scenarios, raisesSc, capE, toCall, samples, seed, rooms, E) {
    const NC = 169, K = opps.length;
    const rng = mulberry32((seed ^ 0x3c6ef372) >>> 0);
    const cdfs = opps.map((o) => {
      const c = new Float64Array(NUM_COMBOS);
      let t = 0;
      for (let k = 0; k < NUM_COMBOS; k++) { t += Math.max(0, o.W[k]); c[k] = t; }
      return t > 0 ? c : null;
    });
    const pick = (c) => {
      const u = rng() * c[NUM_COMBOS - 1];
      let lo = 0, hi = NUM_COMBOS - 1;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (c[mid] < u) lo = mid + 1; else hi = mid; }
      return lo;
    };
    const byClass = Array.from({ length: NC }, () => []);
    for (let k = 0; k < NUM_COMBOS; k++) byClass[COMBO_CLASS[k]].push(k);
    const multi = new Float64Array(NC), vsMax = new Float64Array(NC);
    const used = new Uint8Array(52), buf = new Int32Array(7), oScore = new Int32Array(K), oHand = new Int32Array(K);
    let got = 0;
    for (let it = 0; it < samples * 4 && got < samples; it++) {
      used.fill(0);
      let ok = cdfs.every(Boolean);
      for (let i = 0; i < K && ok; i++) {
        const k = pick(cdfs[i]);
        if (used[COMBO_HI[k]] || used[COMBO_LO[k]]) { ok = false; break; }
        used[COMBO_HI[k]] = used[COMBO_LO[k]] = 1;
        oHand[i] = k;
      }
      if (!ok) continue;
      for (let j = 0; j < 5; j++) {
        let c;
        do { c = Math.floor(rng() * 52); } while (used[c]);
        used[c] = 2;
        buf[j] = c;
      }
      let best = -1, top = 0;
      for (let i = 0; i < K; i++) {
        buf[5] = COMBO_HI[oHand[i]]; buf[6] = COMBO_LO[oHand[i]];
        oScore[i] = evaluate(buf, 7);
        if (oScore[i] > best) best = oScore[i];
        if (CLASS_STRENGTH[COMBO_CLASS[oHand[i]]] > CLASS_STRENGTH[COMBO_CLASS[oHand[top]]]) top = i;
      }
      let ties = 0;
      for (let i = 0; i < K; i++) if (oScore[i] === best) ties++;
      got++;
      for (let a = 0; a < NC; a++) {
        const list = byClass[a];
        let k = -1;
        for (let t = 0, start = Math.floor(rng() * list.length); t < list.length; t++) {
          const x = list[(start + t) % list.length];
          if (!used[COMBO_HI[x]] && !used[COMBO_LO[x]]) { k = x; break; }
        }
        if (k < 0) continue;
        buf[5] = COMBO_HI[k]; buf[6] = COMBO_LO[k];
        const h = evaluate(buf, 7);
        multi[a] += h > best ? 1 : h === best ? 1 / (ties + 1) : 0;
        vsMax[a] += h > oScore[top] ? 1 : h === oScore[top] ? 0.5 : 0;
      }
    }
    if (got < 20) return null;
    const kappa = new Float64Array(NC);
    for (let a = 0; a < NC; a++) kappa[a] = clamp((multi[a] + 0.5) / (vsMax[a] + 0.5), 0.15, 1.05);
    const passive = scenarios.find((s) => s.kind !== 'fold' && s.amount <= toCall + 1e-9);
    let kCall = 0;
    opps.forEach((o, i) => { kCall += o.pending && passive ? clamp(passive.opp[i].cont, 0, 1) : 1; });
    const kRaise = (amt) => {
      const sc = raisesSc.find((s) => Math.abs(capE(s.amount) - amt) < 1e-9);
      if (!sc) return 1;
      let sum = 0, none = 1;
      for (const r of sc.opp) { const c = clamp(r.cont, 0, 1); sum += c; none *= 1 - c; }
      return none < 1 ? Math.max(1, sum / (1 - none)) : 1;
    };
    // Short callers (rooms[i]: what opponent i can add beyond matching the current bet; 0 when all-in). At the leaf where the
    // field calls hero's first raise of amt (it adds o = amt - toCall), each caller adds only min(o, room), hero gets back
    // what the deepest caller can't match, and the flop is played with what hero and the deepest caller have left. Before,
    // each counted o (an all-in player too), so raises and shoves over an all-in or short player read far above what can be
    // won (extended fuzz, 8 Nov). null when every player who may continue can match o (the leaf as before).
    const capAt = (amt) => {
      const o = amt - toCall;
      const sc = rooms && o > 1e-9 ? raisesSc.find((s) => Math.abs(capE(s.amount) - amt) < 1e-9) : null;
      if (!sc) return null;
      const c = [], v = [], room = [];
      let binds = false;
      sc.opp.forEach((r, i) => {
        const ci = clamp(r.cont, 0, 1);
        if (!(ci > 0)) return;
        const ri = Math.max(0, rooms[i] != null && isFinite(rooms[i]) ? rooms[i] : Infinity);
        if (ri < o - 1e-9) binds = true;
        c.push(ci); v.push(Math.min(o, ri)); room.push(ri);
      });
      if (!binds) return null;
      let none = 1, sumC = 0, chips = 0;
      for (let j = 0; j < c.length; j++) { none *= 1 - c[j]; sumC += c[j]; chips += c[j] * v[j]; }
      if (!(none < 1 - 1e-12)) return null;
      const P = 1 - none, ord = c.map((x, j) => j).sort((a, b) => v[b] - v[a]);
      let surv = 1, deep = 0, rem = 0;
      for (const j of ord) {
        const q = c[j] * surv;
        deep += q * v[j];
        rem += q * (v[j] < o - 1e-9 ? 0 : Math.max(0, Math.min(E - amt, room[j] - o)));
        surv *= 1 - c[j];
      }
      // Chips counted as the expected callers (kRaise) times the share of o they can add.
      return { m: Math.max(1, sumC / P) * (chips / (sumC * o)), excess: Math.max(0, o - deep / P), rem: rem / P };
    };
    // At the leaves where the field just calls or checks (kCall), only the flop's depth changes: what hero and the deepest
    // player in still have, so a pot against an all-in player is a showdown, not a flop with hero's edge. null when the
    // deepest player who may be in can cover hero's stack (the leaf as before).
    const wCall = opps.map((o, i) => (o.pending && passive ? clamp(passive.opp[i].cont, 0, 1) : 1));
    const capCall = (h) => {
      const left = E - h;
      if (!rooms || !(left > 1e-9)) return null;
      const ids = [];
      let binds = false;
      wCall.forEach((w, i) => {
        if (!(w > 0)) return;
        if (!(rooms[i] >= left - 1e-9)) binds = true;
        ids.push(i);
      });
      if (!binds) return null;
      const room = (i) => Math.max(0, rooms[i] != null && isFinite(rooms[i]) ? rooms[i] : Infinity);
      ids.sort((a, b) => room(b) - room(a));
      let surv = 1, rem = 0;
      for (const i of ids) { const q = wCall[i] * surv; rem += q * Math.min(left, room(i)); surv *= 1 - wCall[i]; }
      const P = 1 - surv;
      if (!(P > 1e-12) || Math.abs(rem / P - left) < 1e-9) return null;
      return { m: null, excess: 0, rem: rem / P };
    };
    return { K, kappa, kCall: Math.max(1, kCall), kRaise, capAt, capCall, samples: got };
  }

  // Hero's postflop edge at the preflop solver's flop leaves (input.pfFlopEdge: false turns it off, a number replaces
  // it): hero's realized share of the pot at a flop leaf gains this much x t (t = min(1, spr / 4), floor 0.15), for every
  // hand pair. The audit (4 Nov, all logs, reads from earlier hands only) found the postflop solver values the flops
  // hero sees above these leaves: EV at hero's first flop decision minus chips put in minus the preflop EV was
  // +4.7 +- 1.2 bb on opens and isolation raises (z 3.8, n 86), about 0.25 of the flop pot (median), and about half that
  // on the friend bots (+0.14 of the flop pot after a raise, +0.20-0.30 after a call), where the postflop side is on
  // target with what came back. The leaves split the pot by realized equity against the read's player and don't see
  // that hero's postflop play exploits the reads.
  const PF_FLOP_EDGE = 0.06;
  // Multiway spots (the field solves: opens with 2+ to act, limpers, callers) take PF_FLOP_EDGE_MW in place of it
  // (v1.8.32; input.pfFlopEdgeMw: false gives them PF_FLOP_EDGE as before, a number replaces it). Clean full-log audit
  // (6 Nov, 2,167 decisions, reads from earlier hands): with 0.06 preflop raises still came back above their EV at the
  // next decision, multiway +3.2 +- 1.0 bb (opens +3.3, over limpers +3.8; n 175) against heads-up +0.7 +- 0.5
  // (n 255). Simulator, v12r regulars, live budget, 0.10 vs 0.06: 3-, 4- and 5-handed all up, pooled about +45 +- 16.
  // 0.14 in v1.8.36-38 (0.14 vs 0.10, same settings, 3-handed +55.6 +- 28.5 and +16.1 +- 29.3, 4-handed +23.0 +- 30.4,
  // 5-handed +19.6 +- 30.3; hero's VPIP / PFR 4-handed 57 / 44% -> 67 / 55%, the button opening 93% 3-handed), back to
  // 0.10 since v1.8.39: four fresh runs (3-handed -34.1 +- 32.3 and -8.2 +- 30.9, 4-handed -14.7 +- 36.8 and
  // -2.2 +- 33.3) bring all eight to about +10 +- 11, under the +1 SE set before them. pfFlopEdgeMw: 0.14 is the old rule.
  const PF_FLOP_EDGE_MW = 0.10;
  // pfFlopEdge false: no edge anywhere; a number: that edge everywhere (unless pfFlopEdgeMw sets the multiway one).
  function pfFlopEdgeFor(input, field) {
    if (input.pfFlopEdge === false) return 0;
    if (field && input.pfFlopEdgeMw != null && input.pfFlopEdgeMw !== false) return +input.pfFlopEdgeMw;
    if (input.pfFlopEdge != null) return +input.pfFlopEdge;
    return field && input.pfFlopEdgeMw !== false ? PF_FLOP_EDGE_MW : PF_FLOP_EDGE;
  }

  // Simulator option (off): the flop after hero's raise was called (hero made the last raise) takes its own edge,
  // input.pfFlopEdgeAggr at the field solves, input.pfFlopEdgeAggrHU heads-up; null where unset (the usual edge).
  function pfFlopEdgeAggrFor(input, field) {
    if (input.pfFlopEdge === false) return null;
    const x = field ? input.pfFlopEdgeAggr : input.pfFlopEdgeAggrHU;
    return typeof x === 'number' && isFinite(x) ? x : null;
  }

  function preflopSolve(cfg) {
    const { heroW, oppW, heroClass, pot: P0, toCall, stack: E, bigBlind, heroIP, rootActs, option, p } = cfg;
    const NC = 169;
    const EQ = preflopEquityTable(), M = preflopCompat();
    // Compatible-pair counts times all-in equity, and below times realized share.
    if (!PF_MEQ) { PF_MEQ = new Float32Array(NC * NC); for (let j = 0; j < NC * NC; j++) PF_MEQ[j] = M[j] * EQ[j]; }
    const MEQ = PF_MEQ;
    const qO = classQuantiles(oppW);
    const oMax = Math.max(0, E - toCall);
    const round = (x) => roundChips(x, bigBlind);

    // Realized pot shares at a flop with stack-to-pot ratio spr (cached by depth).
    const shareCache = {};
    function shares(spr, aggr) {
      const t = clamp(spr / 4, 0.15, 1), deep = spr > 10 ? 1.4 : 1;
      const eBase = aggr && cfg.flopEdgeAggr != null ? cfg.flopEdgeAggr : cfg.flopEdge || 0;
      const key = Math.round(t * 20) + (deep > 1 ? 'd' : '') + (eBase !== (cfg.flopEdge || 0) ? 'a' : '');
      if (shareCache[key]) return shareCache[key];
      const R = (c, pos) => 1 + t * (0.92 + 0.16 * (CLASS_STRENGTH[c] - 0.5) + deep * CLASS_PLAY[c] + 0.06 * pos - 1);
      const Rh = new Float64Array(NC), Rv = new Float64Array(NC);
      for (let c = 0; c < NC; c++) { Rh[c] = R(c, heroIP ? 1 : -1); Rv[c] = R(c, heroIP ? -1 : 1); }
      const S = new Float32Array(NC * NC);
      // Hero plays the flop better than the read's player (flopEdge x t of the pot; PF_FLOP_EDGE). Simulator option
      // (off): with stacks behind, the better hand also wins chips the flop leaf doesn't see (implied odds: share
      // s -> s + implied x t x (s - 0.5), so it can pass 1 or go below 0).
      const amp = (cfg.implied || 0) * t, edge = eBase * t;
      for (let a = 0; a < NC; a++) {
        for (let b = 0; b < NC; b++) {
          const e = EQ[a * NC + b], x = e * Rh[a], y = (1 - e) * Rv[b];
          let sh = x + y > 0 ? x / (x + y) : e;
          if (amp || edge) sh += amp * (sh - 0.5) + edge;
          S[a * NC + b] = M[a * NC + b] * sh;
        }
      }
      return (shareCache[key] = S);
    }

    // ----- tree -----
    // The read's strategy at a villain node: continue with the top `cont` of the range they
    // can have here ([lo, hi] in their root-range quantiles), raise with the top `raise`.
    function villainFixed(acts, lo, hi, cont, raise, shortStack) {
      const s = new Float64Array(acts.length * NC);
      const span = Math.max(1e-6, hi - lo), w = Math.max(0.008, 0.03 * span);
      const foldEdge = lo + (1 - cont) * span, raiseEdge = hi - Math.min(raise, cont) * span;
      const iF = acts.findIndex((a) => a.kind === 'fold');
      const iC = acts.findIndex((a) => a.isCall || a.kind === 'check');
      const iR = acts.findIndex((a) => a.kind === 'raise');
      const iA = acts.findIndex((a) => a.kind === 'allin' && !a.isCall);
      for (let b = 0; b < NC; b++) {
        const q = qO[b];
        const pC = iF < 0 || cont >= 0.999 ? 1 : sigmoid((q - foldEdge) / w);
        const pR = raise > 0 && (iR >= 0 || iA >= 0) ? sigmoid((q - raiseEdge) / w) : 0;
        const pr = new Float64Array(acts.length);
        if (iF >= 0) pr[iF] = 1 - pC;
        pr[iC] = pC * (1 - pR);
        if (iR >= 0 && iA >= 0) { const sa = shortStack ? 0.85 : 0.15; pr[iA] = pC * pR * sa; pr[iR] = pC * pR * (1 - sa); }
        else if (iR >= 0) pr[iR] = pC * pR;
        else if (iA >= 0) pr[iA] = pC * pR;
        let t = 0;
        for (let j = 0; j < acts.length; j++) t += pr[j];
        for (let j = 0; j < acts.length; j++) s[j * NC + b] = t > 0 ? pr[j] / t : 1 / acts.length;
      }
      return { s, foldEdge, raiseEdge };
    }

    let terminals = 0;
    // Multiway (cfg.multi): the field is one player whose hand is its strongest one. At a leaf
    // where k of the K opponents are in, the field's chips count k times and hero's share is
    // scaled by kappa^((k - 1) / (K - 1)) (kappa = hero's K-way equity over the equity against
    // the field's strongest hand).
    const multi = cfg.multi && cfg.multi.K > 1 ? cfg.multi : null;
    const kapCache = {};
    function kapFor(k) {
      if (!multi || k <= 1 + 1e-6) return null;
      const key = Math.round(k * 20);
      if (kapCache[key]) return kapCache[key];
      const e = Math.min(1, (k - 1) / (multi.K - 1)), out = new Float64Array(NC);
      for (let a = 0; a < NC; a++) out[a] = Math.pow(multi.kappa[a], e);
      return (kapCache[key] = out);
    }
    // aggr: the flop after hero's raise was called (hero made the last raise), which takes cfg.flopEdgeAggr when set.
    function leaf(h, o, k, cap, aggr) {
      terminals++;
      const m = multi && k > 1 ? k : 1;
      const allIn = h >= E - 1e-9 || o >= oMax - 1e-9;
      if (cap) {
        // Short or all-in players (preflopMulti's capAt / capCall): the field adds cap.m x o (capCall: m as before), hero
        // puts in h less what nobody can match, and the flop is played with cap.rem behind (a showdown when nobody has
        // chips left).
        const mC = cap.m != null ? cap.m : m, hEff = h - cap.excess, potC = P0 + hEff + mC * o;
        const n = allIn || cap.rem <= 1e-9 ? { term: 'show', hIn: hEff, oIn: o } : { term: 'flop', hIn: hEff, oIn: o, S: shares(cap.rem / potC, aggr) };
        if (cap.m != null || m > 1) n.m = mC;
        if (m > 1) n.kap = kapFor(k);
        return n;
      }
      const potF = P0 + h + m * o;
      const n = allIn ? { term: 'show', hIn: h, oIn: o } : { term: 'flop', hIn: h, oIn: o, S: shares((E - h) / potF, aggr) };
      if (m > 1) { n.m = m; n.kap = kapFor(k); }
      return n;
    }
    function node(player, hIn, oIn, raises, lo, hi, vRaised, depth) {
      const potNow = P0 + hIn + oIn;
      const facing = player === 0 ? toCall + oIn - hIn : hIn - toCall - oIn;
      const myIn = player === 0 ? hIn : oIn;
      const maxAdd = Math.max(0, (player === 0 ? E : oMax) - myIn);
      const acts = [], kids = [];
      const put = (amt) => (player === 0 ? [hIn + amt, oIn] : [hIn, oIn + amt]);
      const add = (a, k) => { if (!acts.some((x) => x.kind === a.kind && Math.abs(x.amount - a.amount) < 1e-9)) { acts.push(a); kids.push(k); } };
      const isRoot = depth === 0;
      // Fixed strategy parameters for villain nodes.
      let cont = 1, raise = 0;
      if (player === 1) {
        if (facing <= 0) { raise = cfg.isoShare; }
        else if (depth === 1 && cfg.rootResp) {
          const r = cfg.rootResp(hIn);
          cont = r.cont; raise = r.raise;
        } else {
          const mdf = (potNow - facing) / potNow;
          const rule = continueRule({ stats: cfg.deepStats, pending: false, actions: { pre: vRaised === 're' ? '3bet' : vRaised ? 'raise' : 'call' } }, { street: 0, bigBlind, heroBet: cfg.heroBet || 0, raisedRead: !!cfg.raisedRead, raisedReadBB: cfg.raisedReadBB, reraiserRead: !!cfg.reraiserRead }, mdf, { amount: hIn });
          cont = rule.cont; raise = Math.min(rule.reraise, rule.cont);
        }
      }
      const raiseAmts = [];
      if (raises > 0 && maxAdd > facing + 1e-9) {
        if (isRoot) {
          for (const a of rootActs) if (a.amount > facing + 1e-9) raiseAmts.push(Math.min(a.amount, maxAdd));
        } else {
          const r = round(facing + (potNow + facing));
          if (r < 0.45 * maxAdd) raiseAmts.push(r);
          raiseAmts.push(maxAdd);
        }
      }
      const shortStack = !isRoot && raiseAmts.length === 1;
      // Players in at a leaf below this node: all of them after hero's call or check (or the
      // option checked back), the expected callers after hero's first raise, one deeper.
      const kLeaf = !multi ? 1 : depth === 0 ? multi.kCall : depth === 1 && player === 1 ? (facing > 0 ? multi.kRaise(hIn) : multi.kCall) : 1;
      const childRange = (kind) => {
        if (player === 0) return [lo, hi];
        const span = hi - lo, foldEdge = lo + (1 - cont) * span, raiseEdge = hi - Math.min(raise, cont) * span;
        if (kind === 'raise') return [raiseEdge, hi];
        return [facing > 0 ? foldEdge : lo, Math.max(facing > 0 ? foldEdge : lo, raiseEdge)];
      };
      if (facing > 0) {
        add({ kind: 'fold', amount: 0 }, { term: 'fold', loser: player, hIn, oIn });
        const c = Math.min(facing, maxAdd);
        const [h2, o2] = put(c);
        const callKind = c >= maxAdd - 1e-9 ? 'allin' : 'call';
        const callLeaf = isRoot && option && c < maxAdd - 1e-9
          ? () => { const [l2, h2r] = childRange('call'); return node(1, h2, o2, raises, l2, h2r, vRaised, depth + 1); }
          : () => leaf(h2, o2, kLeaf, !multi ? null : depth === 1 && player === 1 ? multi.capAt(hIn) : depth === 0 ? multi.capCall(h2) : null, player === 1);
        add({ kind: callKind, amount: c, isCall: true }, callLeaf);
      } else {
        add({ kind: 'check', amount: 0 }, () => leaf(hIn, oIn, kLeaf, multi && (depth === 0 || (depth === 1 && player === 1)) ? multi.capCall(hIn) : null));
      }
      for (const amt of raiseAmts) {
        const [h3, o3] = put(amt);
        const kind = amt >= maxAdd - 1e-9 ? 'allin' : 'raise';
        const [l3, hi3] = childRange('raise');
        // The villain's raise level: 'raise' for a raise made in the tree, 're' only for a re-raise made at the table
        // (cfg.villainRaised), so a villain who re-raises inside the tree answers hero's next raise as an opener (v1.8.50).
        // input.pfReraiserTree true is the v1.8.49 rule: any raise over a raise in the tree reads as a re-raiser's.
        add({ kind, amount: amt }, () => node(1 - player, h3, o3, raises - 1, l3, hi3, player === 1 ? ((facing > 0 && cfg.reraiserTree === true) || vRaised === 're' ? 're' : 'raise') : vRaised, depth + 1));
      }
      if (isRoot && cfg.noLimp) {
        const j = acts.findIndex((a) => a.kind === 'call');
        if (j >= 0 && acts.length > 2) { acts.splice(j, 1); kids.splice(j, 1); }
      }
      const n = { player, acts, hIn, oIn };
      n.kids = kids.map((k) => (typeof k === 'function' ? k() : k));
      n.regret = new Float64Array(acts.length * NC);
      n.sum = new Float64Array(acts.length * NC);
      if (player === 1) n.fixed = villainFixed(acts, lo, hi, cont, raise, shortStack).s;
      return n;
    }
    const root = node(0, 0, 0, cfg.raises || 4, 0, 1, cfg.villainRaised, 0);

    // ----- Discounted CFR over classes -----
    const acc = new Float64Array(NC), tot = new Float64Array(NC), live = new Int32Array(NC), lw = new Float64Array(NC);
    const mass = (r, v, g) => classMass(r, v, g);
    // With the WebAssembly kernels, each leaf matrix is copied into the kernel memory once per
    // solve, row-padded to 170 (XP) and transposed (XT), and the leaves' products run there.
    // The tree's buffers move there too (rows of 170, the padding stays zero), and the CFR
    // node loops use the same kernels as the river solver.
    let KK = kernels();
    const NP = 170;
    let kLive = null, kW = null, kOut = null, kH = null, kO = null, kTot = null, kc = null;
    const kMat = new Map();
    if (KK) {
      const mats = [MEQ, ...Object.values(shareCache)];
      const B = arenaBytes;
      let bytes = mats.length * 2 * B(NP * NP, 4) + B(NP, 4) + 5 * B(NP, 8) + 2 * B(NC, 8) + 2 * B(NC, 4) + B(13, 8);
      (function size(n) {
        for (const k of n.kids) {
          if (k.term) { bytes += B(NP, 8); continue; }
          const nA = k.acts.length;
          bytes += 4 * B(nA * NP, 8) + B(NP, 8) + nA * B(NP, 8);
          size(k);
        }
      })({ kids: [root] });
      if (!arenaBegin(bytes)) KK = null;
    }
    if (KK) {
      const mats = [MEQ, ...Object.values(shareCache)];
      for (const X of mats) {
        const XP = arenaF32(NP * NP), XT = arenaF32(NP * NP);
        for (let a = 0; a < NC; a++) for (let b = 0; b < NC; b++) { const x = X[a * NC + b]; XP[a * NP + b] = x; XT[b * NP + a] = x; }
        kMat.set(X, { xp: XP.byteOffset, xt: XT.byteOffset });
      }
      kLive = arenaI32(NP); kW = arenaF64(NP); kOut = arenaF64(NP); kTot = arenaF64(NP);
      kH = arenaF64(NP); kH.set(heroW); kO = arenaF64(NP); kO.set(oppW);
      const cnt = arenaF64(NC), per = arenaF64(NC), r1 = arenaI32(NC), r2 = arenaI32(NC);
      cnt.set(CLASS_COMBO_COUNT); per.set(CLASS_PER_CARD); r1.set(CLASS_R1); r2.set(CLASS_R2);
      kc = { cnt: cnt.byteOffset, per: per.byteOffset, r1: r1.byteOffset, r2: r2.byteOffset, PP: arenaF64(13).byteOffset };
      (function move(n) {
        for (const k of n.kids) {
          if (k.term) { k.v = arenaF64(NP); continue; }
          const nA = k.acts.length;
          k.regret = arenaF64(nA * NP); k.sum = arenaF64(nA * NP); k.buf = arenaF64(nA * NP);
          k.pFixed = arenaF64(nA * NP);
          if (k.fixed) for (let j = 0; j < nA * NC; j++) k.pFixed[Math.floor(j / NC) * NP + (j % NC)] = p * k.fixed[j];
          k.v = arenaF64(NP);
          k.r2 = k.acts.map(() => arenaF64(NP));
          move(k);
        }
      })({ kids: [root] });
    }
    function terminalK(n, trav, rH, rO) {
      const k = KK.k, v = n.v, T = kTot;
      const mass = (r, out, g) => k.pfMass(r.byteOffset, out.byteOffset, g, kc.cnt, kc.per, kc.r1, kc.r2, kc.PP);
      if (n.term === 'fold') {
        const heroGain = n.loser === 0 ? -n.hIn : P0 + n.oIn;
        mass(trav === 0 ? rO : rH, v, trav === 0 ? heroGain : P0 - heroGain);
        return v;
      }
      const oChips = n.m ? n.m * n.oIn : n.oIn;
      const potF = P0 + n.hIn + oChips;
      const m = kMat.get(n.term === 'show' ? MEQ : n.S);
      if (n.kap) {
        // A multiway leaf (multiTerminal): every class with weight above 0, hero's share scaled by kap.
        const kap = n.kap, L = kLive, W = kW;
        let nz = 0;
        if (trav === 0) {
          mass(rO, T, 1);
          for (let b = 0; b < NC; b++) if (rO[b] > 0) { L[nz] = b; W[nz] = rO[b]; nz++; }
          k.pfRowsT(m.xt, L.byteOffset, W.byteOffset, nz, kOut.byteOffset);
          for (let a = 0; a < NC; a++) v[a] = potF * kap[a] * kOut[a] - n.hIn * T[a];
        } else {
          mass(rH, T, 1);
          for (let a = 0; a < NC; a++) { const ph = rH[a] * kap[a]; if (ph > 0) { L[nz] = a; W[nz] = ph; nz++; } }
          k.pfAcc(m.xp, L.byteOffset, W.byteOffset, nz, kOut.byteOffset);
          for (let b = 0; b < NC; b++) v[b] = potF * (T[b] - kOut[b]) - oChips * T[b];
        }
        return v;
      }
      if (trav === 0) {
        mass(rO, T, 1);
        const nz = k.pfLive(rO.byteOffset, kLive.byteOffset, kW.byteOffset);
        k.pfRowsT(m.xt, kLive.byteOffset, kW.byteOffset, nz, kOut.byteOffset);
        for (let a = 0; a < NC; a++) v[a] = potF * kOut[a] - n.hIn * T[a];
      } else {
        mass(rH, T, 1);
        const nz = k.pfLive(rH.byteOffset, kLive.byteOffset, kW.byteOffset);
        k.pfAcc(m.xp, kLive.byteOffset, kW.byteOffset, nz, kOut.byteOffset);
        for (let b = 0; b < NC; b++) v[b] = potF * (T[b] - kOut[b]) - n.oIn * T[b];
      }
      return v;
    }
    function terminal(n, trav, rH, rO) {
      const v = n.v || (n.v = new Float64Array(NC));
      if (n.term === 'fold') {
        const heroGain = n.loser === 0 ? -n.hIn : P0 + n.oIn;
        mass(trav === 0 ? rO : rH, v, trav === 0 ? heroGain : P0 - heroGain);
        return v;
      }
      const oChips = n.m ? n.m * n.oIn : n.oIn;
      const potF = P0 + n.hIn + oChips;
      const X = n.term === 'show' ? MEQ : n.S;
      if (n.kap) return multiTerminal(n, trav, rH, rO, v, potF, oChips, X);
      if (trav === 0) {
        classMass(rO, tot, 1);
        // Only the opponent's classes that still reach this leaf.
        let mx = 0, nz = 0;
        for (let b = 0; b < NC; b++) if (rO[b] > mx) mx = rO[b];
        for (let b = 0; b < NC; b++) if (rO[b] > 1e-7 * mx) { live[nz] = b; lw[nz] = rO[b]; nz++; }
        // Four rows at a time: each row keeps its own running sum in the same order, so the
        // results are the same, but the four additions don't wait on each other.
        let a = 0;
        for (; a + 3 < NC; a += 4) {
          let s0 = 0, s1 = 0, s2 = 0, s3 = 0;
          const r0 = a * NC, r1 = r0 + NC, r2 = r1 + NC, r3 = r2 + NC;
          for (let j = 0; j < nz; j++) {
            const b = live[j], w = lw[j];
            s0 += X[r0 + b] * w; s1 += X[r1 + b] * w; s2 += X[r2 + b] * w; s3 += X[r3 + b] * w;
          }
          v[a] = potF * s0 - n.hIn * tot[a];
          v[a + 1] = potF * s1 - n.hIn * tot[a + 1];
          v[a + 2] = potF * s2 - n.hIn * tot[a + 2];
          v[a + 3] = potF * s3 - n.hIn * tot[a + 3];
        }
        for (; a < NC; a++) {
          let s2 = 0;
          const row = a * NC;
          for (let j = 0; j < nz; j++) s2 += X[row + live[j]] * lw[j];
          v[a] = potF * s2 - n.hIn * tot[a];
        }
      } else {
        classMass(rH, tot, 1);
        acc.fill(0);
        let mx = 0, nz = 0;
        for (let a = 0; a < NC; a++) if (rH[a] > mx) mx = rH[a];
        for (let a = 0; a < NC; a++) if (rH[a] > 1e-7 * mx) live[nz++] = a;
        // Four hero classes per pass over acc (added in the same order as one at a time).
        let j = 0;
        for (; j + 3 < nz; j += 4) {
          const a0 = live[j], a1 = live[j + 1], a2 = live[j + 2], a3 = live[j + 3];
          const p0 = rH[a0], p1 = rH[a1], p2 = rH[a2], p3 = rH[a3];
          const r0 = a0 * NC, r1 = a1 * NC, r2 = a2 * NC, r3 = a3 * NC;
          for (let b = 0; b < NC; b++) acc[b] = acc[b] + p0 * X[r0 + b] + p1 * X[r1 + b] + p2 * X[r2 + b] + p3 * X[r3 + b];
        }
        for (; j < nz; j++) {
          const a = live[j], ph = rH[a], row = a * NC;
          for (let b = 0; b < NC; b++) acc[b] += ph * X[row + b];
        }
        for (let b = 0; b < NC; b++) v[b] = potF * (tot[b] - acc[b]) - n.oIn * tot[b];
      }
      return v;
    }
    // A multiway leaf: hero's share of each pair is scaled by kap[hero class].
    function multiTerminal(n, trav, rH, rO, v, potF, oChips, X) {
      const kap = n.kap;
      if (trav === 0) {
        classMass(rO, tot, 1);
        for (let a = 0; a < NC; a++) {
          let s2 = 0;
          const row = a * NC;
          for (let b = 0; b < NC; b++) if (rO[b] > 0) s2 += X[row + b] * rO[b];
          v[a] = potF * kap[a] * s2 - n.hIn * tot[a];
        }
      } else {
        classMass(rH, tot, 1);
        acc.fill(0);
        for (let a = 0; a < NC; a++) {
          const ph = rH[a] * kap[a];
          if (!(ph > 0)) continue;
          const row = a * NC;
          for (let b = 0; b < NC; b++) acc[b] += ph * X[row + b];
        }
        for (let b = 0; b < NC; b++) v[b] = potF * (tot[b] - acc[b]) - oChips * tot[b];
      }
      return v;
    }
    let iter = 0;
    function cfr(n, trav, rH, rO, avg) {
      if (n.term) return terminal(n, trav, rH, rO);
      const nA = n.acts.length;
      if (!n.buf) { n.buf = new Float64Array(nA * NC); n.v = new Float64Array(NC); n.r2 = n.acts.map(() => new Float64Array(NC)); }
      const s = n.buf;
      if (avg) {
        for (let i = 0; i < NC; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += n.sum[a * NC + i];
          for (let a = 0; a < nA; a++) s[a * NC + i] = t > 0 ? n.sum[a * NC + i] / t : 1 / nA;
        }
      } else {
        for (let i = 0; i < NC; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) { const r = n.regret[a * NC + i]; if (r > 0) t += r; }
          for (let a = 0; a < nA; a++) { const r = n.regret[a * NC + i]; s[a * NC + i] = t > 0 ? (r > 0 ? r / t : 0) : 1 / nA; }
        }
        if (n.player === 1) for (let j = 0; j < nA * NC; j++) s[j] = p * n.fixed[j] + (1 - p) * s[j];
      }
      const v = n.v;
      v.fill(0);
      const own = n.player === trav;
      const vals = own ? [] : null;
      const base = n.player === 0 ? rH : rO;
      for (let a = 0; a < nA; a++) {
        const r2 = n.r2[a];
        for (let i = 0; i < NC; i++) r2[i] = base[i] * s[a * NC + i];
        const va = n.player === 0 ? cfr(n.kids[a], trav, r2, rO, avg) : cfr(n.kids[a], trav, rH, r2, avg);
        if (own) { vals.push(avg ? Float64Array.from(va) : va); for (let i = 0; i < NC; i++) v[i] += s[a * NC + i] * va[i]; }
        else for (let i = 0; i < NC; i++) v[i] += va[i];
      }
      if (own && avg && n.player === 0) bestOf(vals, v, NC);
      if (own && !avg) {
        const pos = Math.pow(iter, 1.5) / (Math.pow(iter, 1.5) + 1);
        const w = Math.pow(iter / (iter + 1), 2);
        for (let a = 0; a < nA; a++) {
          for (let i = 0; i < NC; i++) {
            const j = a * NC + i;
            const r = n.regret[j];
            n.regret[j] = (r > 0 ? r * pos : 0) + vals[a][i] - v[i];
            n.sum[j] = n.sum[j] * w + base[i] * s[j];
          }
        }
      }
      if (own && avg) n.vals = vals;
      return v;
    }
    // The same CFR on the kernel memory (rows of NP).
    function cfrK(n, trav, rH, rO, avg) {
      if (n.term) return terminalK(n, trav, rH, rO);
      const k = KK.k, nA = n.acts.length, s = n.buf, so = s.byteOffset, row = 8 * NP;
      if (avg) {
        for (let i = 0; i < NC; i++) {
          let t = 0;
          for (let a = 0; a < nA; a++) t += n.sum[a * NP + i];
          for (let a = 0; a < nA; a++) s[a * NP + i] = t > 0 ? n.sum[a * NP + i] / t : 1 / nA;
        }
      } else k.strategyDiv(n.regret.byteOffset, so, nA, NP, n.player === 1 ? n.pFixed.byteOffset : 0, 1 - p, 1 / nA);
      const v = n.v;
      v.fill(0);
      const own = n.player === trav;
      const vals = own ? [] : null;
      const base = n.player === 0 ? rH : rO;
      for (let a = 0; a < nA; a++) {
        const r2 = n.r2[a];
        k.mul(r2.byteOffset, base.byteOffset, so + a * row, NP);
        const va = n.player === 0 ? cfrK(n.kids[a], trav, r2, rO, avg) : cfrK(n.kids[a], trav, rH, r2, avg);
        if (own) { vals.push(avg ? Float64Array.from(va.subarray(0, NC)) : va); k.addMul(v.byteOffset, so + a * row, va.byteOffset, NP); }
        else k.addTo(v.byteOffset, va.byteOffset, NP);
      }
      if (own && avg && n.player === 0) bestOf(vals, v, NC);
      if (own && !avg) {
        const pos = Math.pow(iter, 1.5) / (Math.pow(iter, 1.5) + 1);
        const w = Math.pow(iter / (iter + 1), 2);
        const ro = n.regret.byteOffset, sm = n.sum.byteOffset;
        for (let a = 0; a < nA; a++) k.regretRiver(ro + a * row, sm + a * row, vals[a].byteOffset, v.byteOffset, base.byteOffset, so + a * row, NP, pos, w);
      }
      if (own && avg) n.vals = vals;
      return v;
    }
    const iterations = cfg.iterations || PREFLOP_ITERATIONS;
    const deadline = cfg.timeMs ? Date.now() + cfg.timeMs : Infinity;
    let ran = 0;
    const run = KK ? cfrK : cfr, rH0 = KK ? kH : heroW, rO0 = KK ? kO : oppW;
    for (iter = 1; iter <= iterations; iter++) {
      run(root, 0, rH0, rO0, false);
      run(root, 1, rH0, rO0, false);
      ran = iter;
      if (Date.now() > deadline) break;
    }
    run(root, 0, rH0, rO0, true);
    // Back to plain arrays of NC per action (the kernel memory is reused by the next solve).
    if (KK) {
      const nA = root.acts.length, sum = new Float64Array(nA * NC);
      for (let a = 0; a < nA; a++) for (let i = 0; i < NC; i++) sum[a * NC + i] = root.sum[a * NP + i];
      root.sum = sum;
    }
    const norm = new Float64Array(NC);
    mass(oppW, norm, 1);
    const h0 = heroClass;
    let t = 0;
    for (let a = 0; a < root.acts.length; a++) t += root.sum[a * NC + h0];
    return {
      iterations: ran, terminals,
      actions: root.acts.map((a, j) => ({
        kind: a.kind, amount: a.amount,
        freq: t > 0 ? root.sum[j * NC + h0] / t : 1 / root.acts.length,
        ev: norm[h0] > 0 ? root.vals[j][h0] / norm[h0] : 0,
      })),
      // Hero's strategy over the whole range at the root (for tests and the log).
      range: (j) => Array.from({ length: NC }, (_, c) => { let tt = 0; for (let a = 0; a < root.acts.length; a++) tt += root.sum[a * NC + c]; return tt > 0 ? root.sum[j * NC + c] / tt : 0; }),
    };
  }

  /*
   * input = {
   *   hero: [c, c], board: [..0/3/4/5 cards],
   *   pot, toCall, stack (number or null), bigBlind, inPosition (default true),
   *   tableStyle: 'tight' | 'typical' | 'loose',
   *   opponents: [{ name, tally, actions: { pre, flop, turn, river } }]   // only players still in the hand
   * }
   */
  // EQ_FOLD (off: input.eqFold: a number b turns it on, an object replaces fields): after the flop, heads-up, the
  // opponent's fold to hero's bets moves by b x (hero's showdown share - 0.5) in log-odds. The share is a quick Monte
  // Carlo (EQ_FOLD.iters, fixed seed, no solvers) unless input.eqFoldEq gives it.
  // side: 'both' (b x (share - at)), 'weak' (only lower folds, share under at) or 'strong' (only higher folds).
  const EQ_FOLD = { b: 0.75, iters: 3000, streets: [3, 4, 5], side: 'both', at: 0.5, own: null };
  // EQ_FOLD.own (per player; null keeps the group's b for everyone): on the turn b moves by u, fitted on the player's own
  // first answers to hero's heads-up turn bets with hero's equity known (tally.tnAns: { y 0 fold / 1 call / 2 raise, f,
  // ck, eq }). Each answer is scored as predictAction's heads-up fold at its size and line plus (b + u) x z, z hero's
  // equity over `at` on EQ_FOLD's side; u has a normal prior, sd own.tau (Newton steps). Returns { b (at least 0), u, n }.
  function eqFoldZ(EQF, eq) {
    const z = +eq - (EQF.at != null ? EQF.at : 0.5);
    return EQF.side === 'weak' ? Math.min(0, z) : EQF.side === 'strong' ? Math.max(0, z) : z;
  }
  function eqFoldOwn(stats, EQF, list) {
    const own = EQF.own;
    if (!own || !(own.tau > 0) || !Array.isArray(list) || !list.length) return { b: EQF.b, u: 0, n: 0 };
    const base = Object.assign({}, stats, { betOdds: null, commitOdds: null, eqFoldOdds: null, ansOdds: null, foldShift: 0 });
    const obs = [];
    for (const a of list.slice(-(own.max || 120))) {
      if (!a || a.eq == null || !(a.f > 0) || !isFinite(+a.eq)) continue;
      const z = eqFoldZ(EQF, a.eq);
      if (!z) continue;
      const pa = predictAction(base, { kind: 'face', n: 4, frac: a.f, mw: false, checked: a.ck ? true : false });
      const p = clamp(pa.fold / Math.max(1e-9, pa.fold + pa.call + pa.raise), 0.02, 0.98);
      obs.push({ l: Math.log(p / (1 - p)), z, y: a.y === 0 ? 1 : 0 });
    }
    if (!obs.length) return { b: EQF.b, u: 0, n: 0 };
    const prec = 1 / (own.tau * own.tau);
    let u = 0;
    for (let it = 0; it < 8; it++) {
      let g = -u * prec, h = -prec;
      for (const o of obs) { const q = 1 / (1 + Math.exp(-(o.l + o.z * (EQF.b + u)))); g += o.z * (o.y - q); h -= o.z * o.z * q * (1 - q); }
      u = clamp(u - g / h, -3, 3);
    }
    // Never past zero: the player's own answers can take the shift away, not turn it around (the side stays one way).
    return { b: Math.max(0, EQF.b + u), u, n: obs.length };
  }
  function eqFoldOf(input) {
    const v = input.eqFold;
    if (v == null || v === false) return null;
    if (typeof v === 'number') return Object.assign({}, EQ_FOLD, { b: v });
    return Object.assign({}, EQ_FOLD, typeof v === 'object' ? v : {});
  }
  function createAnalysis(input) {
    {
      const EQF = eqFoldOf(input);
      if (EQF && input.eqFoldEq == null && input.board && EQF.streets.includes(input.board.length) && input.opponents && input.opponents.length === 1) {
        const q = createAnalysis(Object.assign({}, input, { eqFold: false, iterations: EQF.iters, turnSolver: false, flopSolver: false,
          riverSolver: false, partial: false, merge: undefined, mix: false, seed: 0x5eed, lookahead: false, policy: undefined }));
        while (q.step(5000) < 1);
        const r = q.result();
        input = Object.assign({}, input, { eqFoldEq: r.equity ? r.equity.share : 0.5 });
      }
    }
    BIG_CLIFF = input.bigCliff !== false;
    BIG_FLOOR = input.bigCliffFloor != null ? clamp(+input.bigCliffFloor, 0, 1) : 0.25;
    const hero = input.hero.slice();
    const board = input.board.slice();
    const street = board.length;
    const pot = Math.max(0, +input.pot || 0);
    const toCall = Math.max(0, +input.toCall || 0);
    const stack = input.stack > 0 ? +input.stack : Infinity;
    const bigBlind = input.bigBlind > 0 ? +input.bigBlind : 1;
    const tableStyle = input.tableStyle || 'typical';
    const streetName = ['preflop', null, null, 'flop', 'turn', 'river'][street];
    // The pot hero can win: without the part of an opponent's bet that hero is too short to
    // match (it goes back to them, or to a side pot between the others).
    const potWin = Math.max(0, pot - uncalledChips(input, stack));
    // Chips behind for each opponent (Infinity when unknown); 0 means all-in, so they can't fold.
    const oppLeft = new Float64Array(input.opponents.length).fill(Infinity);
    input.opponents.forEach((o, i) => { if (o.stack != null && o.stack >= 0) oppLeft[i] = o.stack; });
    const allIn = (i) => oppLeft[i] <= 1e-9;
    // Players who can still act after the flop: all-in players don't answer bets (input.sidePotHU, see the note at
    // STORY_CENTRE).
    const SPHU = input.sidePotHU !== false && street >= 3;
    let nAble = 0;
    for (let i = 0; i < input.opponents.length; i++) if (!allIn(i)) nAble++;
    const sideHU = SPHU && input.opponents.length >= 2 && nAble === 1;
    // What opponent i still has to put in for hero's `amt` now to be matched, counting chips
    // they already put in this street (blinds, an earlier call). Null when the input lacks them.
    const owe = (i, amt) => (input.heroBet != null && input.opponents[i].bet != null
      ? Math.max(0, +input.heroBet + amt - input.opponents[i].bet) : null);
    const oweOr = (i, amt, fallback) => { const x = owe(i, amt); return x == null ? fallback : x; };

    const strengths = { 0: boardStrength([]) };
    if (street >= 3) strengths[3] = boardStrength(board.slice(0, 3));
    if (street >= 4) strengths[4] = boardStrength(board.slice(0, 4));
    if (street >= 5) strengths[5] = boardStrength(board);
    const current = strengths[street];
    const dead = hero.concat(board);

    // Plans and solvers fold an opponent with an aggressive line (bet or raised after the flop) less:
    // fold x foldAfterAgg / foldToBet, about x0.7. input.aggroFold: 'unacted' (default) skips that once they
    // checked on this street, 'all' always applies it (until v1.7.7), 'none' never. foldAfterAgg's tally mixes a
    // bettor facing a raise (folds about 25%; continueRule's raiseAggFold covers it) with players who bet an
    // earlier street. Those fold MORE than the plain read once they check: friend bots 63% vs 49% (n 96; river
    // 79% vs 53%), logs 67% vs 44% (n 9); the scale had them at about 35%. Before they act on the street the
    // plain read fits (bots 40% vs 43%, n 174; logs 50% vs 54%, n 10), but dropping the scale there too (and so
    // in the plans' later streets) brought back turn floats with air (sticky exploiter: 51 river bets after a
    // weak turn call against 14) for no gain: 'none' vs 'all' -0.1 +- 23.4, 'unacted' vs 'all' +9.9 +- 17.7
    // (live budget, 4-handed, 1,000 deals); sticky exploiter +12.0 +- 31.9 and +19.5 +- 15.0 (600 deals).
    const AGGRO_FOLD = input.aggroFold || 'unacted';
    // Hero's pots read stronger when they were passive on the flop (heroPotTilt): in the logs, friends' shown hands
    // in hero's pots once they put 15bb+ in sit high in the range their actions predict when they did not bet or
    // raise the flop (strength quantile 0.74, n 23; best tilt 0.5 / 0.15 / 0.3 in the three sessions), while lines
    // with flop aggression are on target (0.52, n 6), and so are their showdowns with each other at every pot size
    // and line (0.51, n 110). Their fold, raise and bet rates in hero's pots are on target too (fold 0.47 predicted /
    // 0.50 actual, n 109). It looks like trapping against hero: strong hands check or call the flop and get the money
    // in later. So the continuing part of a flop-passive range is stronger, not smaller: its range gets an extra
    // strength tilt (buildRange's bias, exp(8 x tilt x (q - 0.5))), ramped in from a pot of `from` bb to `to` bb
    // after the flop (`flopAgg` for lines that bet or raised the flop). input.heroPotTilt: false turns it off, a
    // number sets a fixed tilt, an object replaces { tilt, flopAgg, from, to, learn, k, kBase }. By default the tilt
    // is learned from the table's shows (input.heroPotShows, see heroPotLearned) with `tilt` (0) as its prior; without
    // them (older trackers, tests) it is `tilt`, so off.
    const hpt = input.heroPotTilt === false ? null : Object.assign({}, HERO_POT_TILT,
      typeof input.heroPotTilt === 'number' ? { tilt: input.heroPotTilt, learn: false } : typeof input.heroPotTilt === 'object' && input.heroPotTilt ? input.heroPotTilt : {});
    const hpLearned = hpt && hpt.learn && input.heroPotShows ? heroPotLearned(input.heroPotShows, hpt) : null;
    if (hpLearned) hpt.tilt = hpLearned.tilt;
    const heroPotRamp = hpt && street > 0 && street >= (hpt.street || 3)
      ? clamp(((+input.pot || 0) / Math.max(1e-9, bigBlind) - hpt.from) / Math.max(1e-9, hpt.to - hpt.from), 0, 1) : 0;
    const RRF = input.riverRaiseFold === true ? RIVER_RAISE_FOLD : typeof input.riverRaiseFold === 'number' ? input.riverRaiseFold : 0;
    const RMC = input.riverMadeCall === false ? 0 : typeof input.riverMadeCall === 'number' ? input.riverMadeCall : RIVER_MADE_CALL;
    // The turn solver's river subgames: the same rule unless input.turnMadeCall is false.
    const TMC = input.turnMadeCall === false ? 0 : RMC;
    // And the Monte Carlo's lookahead (plans for the flop and the turn), unless input.planMadeCall is false.
    const PMC = input.planMadeCall === false ? 0 : RMC;
    // Draw weight in answers to hero's flop and turn bets (RESP_DRAW), off until the simulator has judged it:
    // input.respDraw true turns it on, a number sets the weight (1 = ehs, as when off).
    const RD = input.respDraw === true ? RESP_DRAW : typeof input.respDraw === 'number' ? input.respDraw : 1;
    const respNow = respScore(current, RD);
    const obt = input.overbetTilt === false ? null : Object.assign({}, OVERBET_TILT, typeof input.overbetTilt === 'number' ? { tilt: input.overbetTilt } : {});
    const rrt = input.riverRaiseTilt === false ? null : Object.assign({}, RIVER_RAISE_TILT, typeof input.riverRaiseTilt === 'number' ? { tilt: input.riverRaiseTilt } : input.riverRaiseTilt && typeof input.riverRaiseTilt === 'object' ? input.riverRaiseTilt : {});
    // input.checkBetTilt: false off, a number sets the table's tilt, an object replaces fields ({ learn: false }: the same
    // tilt for everyone, as in v1.8.28).
    const cbt = input.checkBetTilt === false ? null : Object.assign({}, CHECK_BET_TILT, typeof input.checkBetTilt === 'number' ? { tilt: input.checkBetTilt } : input.checkBetTilt && typeof input.checkBetTilt === 'object' ? input.checkBetTilt : {});
    const brr = input.bigRaiseRange === false ? null : Object.assign({}, BIG_RAISE_RANGE, typeof input.bigRaiseRange === 'number' ? { width: input.bigRaiseRange } : {});
    const shr = input.shoveRange === false ? null : Object.assign({}, SHOVE_RANGE, typeof input.shoveRange === 'number' ? { vpip: input.shoveRange } : {});
    const dsh = input.deepShove === false ? null : input.deepShove && typeof input.deepShove === 'object' ? Object.assign({}, DEEP_SHOVE, input.deepShove) : Object.assign({}, DEEP_SHOVE);
    if (dsh && dsh.byDepth) dsh.byDepth = Object.assign({}, DEEP_SHOVE_DEPTH, typeof dsh.byDepth === 'object' ? dsh.byDepth : null);
    else if (dsh) delete dsh.byDepth; // off is no field at all: these settings are in the results, which stay v1.9.4's
    const aggScaleOf = (st) => (AGGRO_FOLD === 'none' ? 1 : clamp(st.foldAfterAgg / Math.max(0.05, st.foldToBet), 0.15, 1));
    // Initiative read (INITIATIVE), off until the simulator has judged it: input.initiative true turns it on, an object
    // replaces the table. Roles come from input.history (the tracker's action log for the hand).
    const INIT = street > 0 && input.initiative && Array.isArray(input.history)
      ? (typeof input.initiative === 'object' ? input.initiative : INITIATIVE) : null;
    const initR = INIT ? initiativeRoles(input.history) : null;
    // AFTER_CALL_PLAN (off; input.afterCallPlan: true turns it on, an object replaces the odds): in the lookahead's later
    // streets (makePlan), a player who only called hero's bet on the street before and acts first on the next one bets
    // ('lead') at these odds of their bet rate; the initiative read (INIT) wins where it is on. Only the plan, never the
    // ranges. Logs (all to 11 Dec, heads-up, each chance against the read's P(bet)): turn leads after calling hero's flop
    // bet 0.187 where the read says 0.318 (n 235, odds 0.47, halves 0.42 / 0.51; refitted in time order +9.2 nats), river
    // leads after calling his turn bet odds 0.35 (n 101, +9.5); bets after his check (stab) are on target on the turn
    // (odds 0.98, n 125) and not supported out of sample on the river, so they are left as read.
    const PAC = street > 0 && street < 5 && input.afterCallPlan
      ? (typeof input.afterCallPlan === 'object' ? input.afterCallPlan : AFTER_CALL_PLAN) : null;
    // Multiway bet folds (MW_BET_FOLD, v1.8.28; per player since v1.8.29; off since v1.8.42): input.mwBetFold true turns
    // it on, a number sets the table's odds, an object replaces fields ({ tau: 0 }: the table's odds for everyone, as in
    // v1.8.28). On the hands after it was merged (6-11 Nov) it read the all-fold at hero's 40%+ multiway bets 0.38 where
    // 6 of 28 folded (off 0.20; log-likelihood -17.1 against -15.0 off); the simulator found no loss from turning it off.
    // Heads-up table preflop (PF heads-up gate above): both switches default on when two players were dealt in.
    const huTable = street === 0 && input.pfHeadsUp !== false && Array.isArray(input.seats) && input.seats.length === 2;
    const pendingTilt = input.pendingTilt != null ? input.pendingTilt : huTable ? false : undefined;
    const pfLimpCurveIn = input.pfLimpCurve != null ? input.pfLimpCurve : huTable ? true : undefined;
    // Chips-in tilt (CHIP_TILT, v1.8.40): input.chipTilt false is the v1.8.39 rule (the narrow tilts), a number sets the
    // slope, an object replaces fields ({ own: 0 }: the group's slope for everyone).
    const CHT = input.chipTilt === false || street < 3 ? null : Object.assign({}, CHIP_TILT, typeof input.chipTilt === 'number' ? { slope: input.chipTilt } : input.chipTilt && typeof input.chipTilt === 'object' ? input.chipTilt : {});
    const MWBF = input.mwBetFold == null || input.mwBetFold === false ? null : Object.assign({}, MW_BET_FOLD, typeof input.mwBetFold === 'number' ? { odds: input.mwBetFold } : input.mwBetFold && typeof input.mwBetFold === 'object' ? input.mwBetFold : {});
    // Hero's big multiway bets by size and table (MW_BET_SLOPE, v1.8.52): on unless input.mwBetSlope is false or the old
    // MW_BET_FOLD is turned on; an object replaces fields ({ tau: 0 }: the group's shift for everyone).
    const MWBS = MWBF || input.mwBetSlope === false ? null : Object.assign({}, MW_BET_SLOPE, input.mwBetSlope && typeof input.mwBetSlope === 'object' ? input.mwBetSlope : {});
    // Answers to hero's raise after the flop (v1.8.44): COLD_RAISE (input.coldRaise: false is the v1.8.43 rule, a number
    // sets the table's odds, an object replaces fields) and RAISED_RR (input.raisedRR: false is the old 2x, a number sets
    // the table's mult, an object replaces fields).
    const CR = street >= 3 && toCall > 0 && input.coldRaise !== false ? Object.assign({}, COLD_RAISE, typeof input.coldRaise === 'number' ? { odds: input.coldRaise } : input.coldRaise && typeof input.coldRaise === 'object' ? input.coldRaise : {}) : null;
    const RRR = street >= 3 && toCall > 0 && input.raisedRR !== false ? Object.assign({}, RAISED_RR, typeof input.raisedRR === 'number' ? { mult: input.raisedRR } : input.raisedRR && typeof input.raisedRR === 'object' ? input.raisedRR : {}) : null;
    const BRon = input.betRecent === true || (!!input.betRecent && typeof input.betRecent === 'object');
    const BRC = input.betRecent === false ? null : Object.assign({}, BET_RECENT, input.betRecent && typeof input.betRecent === 'object' ? input.betRecent : {});
    // Mark mode (MARK_MODE): null unless an opponent carries the Mark tag and input.markMode isn't false.
    const MM = markModeOf(input);
    // Which Mark mode parts shaped this advice, and how (result.markMode.used).
    const markUse = {};
    // Tada mode (TADA_MODE): null unless an opponent carries the Tada tag and input.tadaMode isn't false; tadaUse as markUse.
    const TM = tadaModeOf(input);
    const tadaUse = {};
    // What the two modes' parts said about the one opponent at this decision, for the friend policy (FRIEND_POLICY.modes):
    // { who: 'tada' | 'mark', bet: his bet rate after hero's check, odds: the odds on his fold to hero's lead }, each only
    // where its part applied.
    let modeRates = null;
    // Hero's river value bets without the made-hand floor (RIVER_VALUE): null unless input.riverValue turns it on.
    const RV = riverValueOf(input);
    let rvUse = null;
    const RLN = riverLineOf(input);
    let rlnUse = null;
    const RCL = riverCheckLineOf(input);
    let rclUse = null;
    const PRon = input.pfRecent === true || (!!input.pfRecent && typeof input.pfRecent === 'object');
    const PRC = input.pfRecent === false ? null : Object.assign({}, PF_RECENT, input.pfRecent && typeof input.pfRecent === 'object' ? input.pfRecent : {});
    const opps = input.opponents.map((o) => {
      const now = street > 0 ? (o.actions && o.actions[STREET_KEYS[street]]) || '' : null;
      const ctx = {
        multiway: input.opponents.length >= 2,
        reraised: street > 0 && /^\dbet$/.test((o.actions && o.actions.pre) || ''),
        // Checked on this street already (hero bets into a check), or not acted on it yet.
        street, line: input.checkLine === false ? null : now === 'check' || now === 'checkcall' ? 'checked' : now === '' ? 'unacted' : null,
        // Read trust from the table's showdown hit rate instead of the player's own (off: input.trustShows false, a number
        // sets the hit factor; TRUST_HIT).
        hitTrust: input.trustShows === false ? TRUST_HIT : typeof input.trustShows === 'number' ? input.trustShows : undefined,
        // How hard a player's learned range tilts are pulled to the population's (TILT_FIT; false is the v1.8.52 rule).
        tiltFit: tiltFitScale(input.tiltFit),
        // Preflop call ranges by what was called (CALL_WIDTH; off: true turns it on, an object turns it on and replaces fields).
        callWidth: input.callWidth,
        // Raises after the flop follow preflop aggression (RAISE_LINK; false is the v1.8.64 rule, a number sets the slope).
        raiseLink: input.raiseLink,
        // Preflop raises as a mix (RAISE_MIX; false is the v1.8.69 rule, an object replaces fields).
        raiseMix: input.raiseMix,
      };
      const stats = computeStats(o.tally, tableStyle, input.pool, ctx);
      // Heads-up fold rates for the lookahead once everyone else has folded (playOut).
      const statsHU = ctx.multiway ? computeStats(o.tally, tableStyle, input.pool, Object.assign({}, ctx, { multiway: false })) : null;
      // input.checkLine: false drops the check-line read (#47) everywhere, the lookahead's after-check folds too (simulator).
      if (input.checkLine === false) { const L1 = { checkedFold: 1, checkedRaise: 1, unactedRaise: 1 }; stats.line = L1; if (statsHU) statsHU.line = L1; }
      // Recent betting (BET_RECENT): their bet rates after the flop move with their newest chances to bet, before the
      // range is built, so their past bets this hand read as wide as their betting now is. Off by default: the offset is
      // still worked out and reported (stats.betRecent.on false), so hand logs can keep checking it.
      if (BRC && street >= 3) {
        const br = betRecentOdds(o.tally && o.tally.betRecent, BRC);
        if (br.n) stats.betRecent = { odds: br.odds, n: br.n, on: BRon };
        if (BRon && br.n && br.odds !== 1) {
          for (const S of statsHU ? [stats, statsHU] : [stats]) {
            S.betFreq = oddsScale(S.betFreq, br.odds);
            if (S.cbet != null) S.cbet = oddsScale(S.cbet, br.odds);
            const bs = {};
            for (const n of [3, 4, 5]) bs[n] = Object.assign({}, S.byStreet[n], { betFreq: oddsScale(S.byStreet[n].betFreq, br.odds) });
            S.byStreet = Object.assign({}, S.byStreet, bs);
          }
          if (statsHU) statsHU.betRecent = stats.betRecent;
        }
      }
      // Recent preflop (PF_RECENT): their preflop raise and fold rates move with their newest hands, on every street.
      // Off by default: the offsets are still worked out and reported (stats.pfRecent.on false).
      if (PRC) {
        const pr = pfRecentOdds(o.tally && o.tally.pfRecent, PRC, input.handT);
        if (pr.n) {
          stats.pfRecent = { raise: pr.raise, fold: pr.fold, n: pr.n, sess: pr.sess, on: PRon };
          if (statsHU) statsHU.pfRecent = stats.pfRecent;
          if (PRon && (pr.raise !== 1 || pr.fold !== 1)) for (const S of statsHU ? [stats, statsHU] : [stats]) pfRecentApply(S, pr);
        }
      }
      // Tada mode's two-player preflop read (TADA_MODE.parts.huPre, F4): at a two-player table his own hands there move
      // his preflop raise and fold rates, on every street.
      if (TM && TM.parts.huPre && o.profile === 'tada' && Array.isArray(input.seats) && input.seats.length === 2) {
        const hp = Object.assign({}, TADA_HU_PRE, typeof TM.parts.huPre === 'object' ? TM.parts.huPre : null);
        const pr = pfRecentOdds(o.tally && o.tally.pf2, hp, input.handT);
        if (pr.n && (pr.raise !== 1 || pr.fold !== 1)) {
          for (const S of statsHU ? [stats, statsHU] : [stats]) pfRecentApply(S, pr);
          tadaUse.huPre = { raise: Math.round(pr.raise * 1000) / 1000, fold: Math.round(pr.fold * 1000) / 1000, n: pr.n };
        }
      }
      // Preflop raises as a mix (RAISE_MIX): the player's own shares from their shown raises, reported for the hand log
      // (stats.raiseMixOwn, `on` whether the read used them). input.raiseMix false skips it.
      if (input.raiseMix !== false) {
        const own = stats.raiseMix || raiseMixOwn(o.tally && o.tally.shows, RAISE_MIX);
        if (own.n || own.nrr) {
          stats.raiseMixOwn = { m: own.m, rr: own.rr, n: own.n, nrr: own.nrr, on: !!stats.raiseMix };
          if (statsHU) statsHU.raiseMixOwn = stats.raiseMixOwn;
        }
      }
      if (input.flopBigRaise) { stats.flopBigRaise = true; if (statsHU) statsHU.flopBigRaise = true; }
      // input.reraiseLines: false reads a re-raise war after the flop as one raise again (before v1.8.10).
      if (input.reraiseLines === false) { stats.reraiseLines = false; if (statsHU) statsHU.reraiseLines = false; }
      // input.raiseCallLine: false reads a raise that then called a re-raise as a plain raise (before v1.8.10).
      if (input.raiseCallLine === false) { stats.raiseCallLine = false; if (statsHU) statsHU.raiseCallLine = false; }
      // Commitment (READ_PRIORS.home.commitFold): fold odds x exp(beta x share of their stack already in). input.commitFold:
      // false turns it off, a number replaces beta.
      // Heads-up decisions only (input.commitHUOnly: false applies it multiway too): on every decision it scored about
      // -3 ± 14 on the v7 bots (4- and 5-handed); on heads-up decisions only +5.2 ± 3.0 over 33 runs, but by table size
      // heads-up +35.8 ± 9.7, 4-handed +12.1 ± 5.4, 5-handed -2.5 ± 5.1, 6-handed -6.6 ± 7.1.
      if (street > 0 && o.committed != null && o.stack != null && isFinite(o.stack) && +o.committed + +o.stack > 0 && !(input.commitHUOnly !== false && ctx.multiway)) {
        const beta = input.commitFold === false ? 0 : typeof input.commitFold === 'number' ? input.commitFold : stats.commitFold || 0;
        // input.commitFoldMw: beta for the multiway read (statsHU keeps beta), for simulator runs.
        const betaMw = ctx.multiway && typeof input.commitFoldMw === 'number' ? input.commitFoldMw : beta;
        const c = clamp(+o.committed / (+o.committed + +o.stack), 0, 1);
        if (betaMw && c > 0) stats.commitOdds = Math.exp(betaMw * c);
        if (beta && c > 0 && statsHU) statsHU.commitOdds = Math.exp(beta * c);
      }
      { const EQF = eqFoldOf(input);
        if (EQF && !ctx.multiway && input.eqFoldEq != null && EQF.streets.includes(street)) {
          // Per player on the turn (EQ_FOLD.own): their own answers to hero's turn bets move b.
          const own = EQF.own && street === 4 ? eqFoldOwn(stats, EQF, o.tally && o.tally.tnAns) : null;
          if (own && own.n) stats.eqFoldOwn = own;
          stats.eqFoldOdds = Math.exp((own ? own.b : EQF.b) * eqFoldZ(EQF, input.eqFoldEq));
        } }
      if (input.bigBetMedium === false) { stats.bigBetMedium = null; if (statsHU) statsHU.bigBetMedium = null; }
      // input.afterCall: false turns READ_PRIORS.home.afterCall off, an object replaces it (simulator).
      if (input.afterCall != null) {
        const ac = input.afterCall === false ? null : typeof input.afterCall === 'object' ? input.afterCall : stats.afterCall;
        stats.afterCall = ac; if (statsHU) statsHU.afterCall = ac;
      }
      // Chips-in tilt (CHIP_TILT) in place of the four narrow tilts below.
      if (CHT && street >= CHT.street) {
        const cs = chipSlope(o.tally && o.tally.shows, stats, CHT);
        const put = o.committed != null && isFinite(+o.committed) ? +o.committed / Math.max(1e-9, bigBlind) : 0;
        const c = { slope: cs.slope, n: cs.n, put: Math.round(put * 10) / 10, tilt: Math.round(cs.slope * chipGain(put, CHT) * 1000) / 1000 };
        stats.chipTilt = c; if (statsHU) statsHU.chipTilt = c;
        if (c.tilt) { stats.tiltChips = c.tilt; if (statsHU) statsHU.tiltChips = c.tilt; }
      }
      const hpOwn = !CHT && heroPotRamp > 0 && hpLearned ? heroPotOwn(o.tally && o.tally.shows, hpLearned, hpt) : null;
      const heroPotTilt = !CHT && heroPotRamp > 0 ? heroPotRamp * (/bet|raise/.test((o.actions && o.actions.flop) || '') ? hpt.flopAgg || 0 : hpOwn ? hpOwn.tilt : hpt.tilt || 0) : 0;
      if (hpOwn) stats.heroPotOwn = hpOwn;
      if (heroPotTilt) { stats.tiltHero = heroPotTilt; if (statsHU) statsHU.tiltHero = heroPotTilt; }
      // River overbets read stronger (OVERBET_TILT). input.overbetTilt: false turns it off, a number sets the tilt.
      if (!CHT && obt && obt.tilt) { stats.tiltOver = obt; if (statsHU) statsHU.tiltOver = obt; }
      // River raises read stronger (RIVER_RAISE_TILT). input.riverRaiseTilt: false turns it off, a number sets the tilt.
      if (!CHT && rrt && rrt.tilt) {
        const own = riverRaiseLearned(o.tally && o.tally.shows, rrt);
        const c = Object.assign({}, rrt, { tilt: own.tilt, n: own.n });
        stats.tiltRaise = c; if (statsHU) statsHU.tiltRaise = c;
      }
      // Bets after hero's check on the river read stronger (CHECK_BET_TILT), unless input.checkBetTilt is false. With the
      // chips-in tilt on it adds to it (the shows that reached a showdown ask for both; CHIP_TILT).
      if (cbt && street === cbt.street && STREET_ACTION_MAP[(input.heroActions || {})[STREET_KEYS[street]]] === 'check' && STREET_ACTION_MAP[(o.actions || {})[STREET_KEYS[street]]] === 'bet') {
        const own = checkBetLearned(o.tally && o.tally.shows, cbt);
        const c = Object.assign({}, cbt, { tilt: own.tilt, n: own.n });
        stats.tiltCheckBet = c; if (statsHU) statsHU.tiltCheckBet = c;
      }
      // Huge preflop raises that keep chips behind read tight (BIG_RAISE_RANGE).
      if (brr) { stats.bigRaise = brr; if (statsHU) statsHU.bigRaise = brr; }
      if (shr) { stats.shoveRange = shr; if (statsHU) statsHU.shoveRange = shr; }
      // Deep all-in re-raises read tight (DEEP_SHOVE) by their depth, or by the player's trust; input.deepShove false turns it off.
      if (dsh) {
        // (By depth: his own shows only count where he re-raised all-in this hand, the one place that reads them.)
        const own = dsh.byDepth && reraiseShove((o.actions || {}).pre, o.sizes, stats.shoveRange || SHOVE_RANGE);
        const ds = Object.assign({}, dsh, own ? { own: deepShoveOwn(stats, dsh, o.tally && o.tally.jamShows) } : dsh.byDepth ? null : { trust: deepShoveTrust(stats, dsh, o.tally && o.tally.jamShows) });
        stats.deepShove = ds; if (statsHU) statsHU.deepShove = ds;
      }
      const actions = Object.assign({ pre: 'call', flop: '', turn: '', river: '' }, o.actions || {});
      const currentAction = actions[streetName] || '';
      const pending = street === 0 ? (actions.pre || 'pending') === 'pending' : !currentAction;
      // A player yet to act preflop holds a dealt hand, not a chosen one, so the showdown tilt (fitted on the hands their
      // lines showed) arguably doesn't apply to it. input.pendingTilt: false drops it for them; by default it stays (the
      // simulator was neutral, see CLAUDE.md). With the home prior's passive tilt of -0.15 the big blind's range leans
      // toward weak hands (top hands x0.55, worst x1.8): the Monte Carlo had duke (5 Nov) continue 24% against a 6bb open
      // where his read said 37%, and the preflop solver meets a weaker range.
      const untilted = street === 0 && pending && pendingTilt === false;
      // Tada mode T3 (TADA_MODE.parts.lines): heads-up, his line in a cell (a third barrel) reads at his own tilt for it.
      if (TM && TM.parts.lines && o.profile === 'tada' && street >= 3 && input.opponents.length === 1) {
        const tc = Object.assign({}, TADA_LINES, typeof TM.parts.lines === 'object' ? TM.parts.lines : null);
        const cells = tadaLineCells(actions, o.sizes, tc);
        if (cells.length) {
          const chip = CHT && stats.chipTilt ? { slope: stats.chipTilt.slope, from: CHT.from } : null;
          const all = showWinRate(o.tally && o.tally.showWin).on;
          let pick = null;
          for (const c of cells) {
            const f = tadaLineTilt(o.tally && o.tally.lineShows, c, stats, chip, tc, all);
            if (f.n && f.tilt > 0 && (!pick || f.tilt > pick.tilt)) pick = Object.assign({ cell: c }, f, { all });
          }
          if (pick) { stats.tiltTada = pick.tilt; if (statsHU) statsHU.tiltTada = pick.tilt; tadaUse.lines = pick; }
        }
      }
      if (INIT) {
        const rl = initR.roles[o.name] || {};
        stats.initiative = INIT; stats.roles = rl;
        if (statsHU) { statsHU.initiative = INIT; statsHU.roles = rl; }
      }
      let W = buildRange(stats, actions, strengths, dead, o.sizes, o.pfAggressor, o.position, untilted);
      // Mark mode's part 3 (MARK_MODE.parts.riverBets): hero faces his river first bet heads-up with the pot big; the
      // weak hands of his betting range are scaled to his own share of them in such bets, when that is lower than the
      // read's. Only where the river solver decides (its no-bluff guard is there).
      if (MM && MM.parts.riverBets && o.profile === 'mark' && street === 5 && toCall > 0 && actions.river === 'bet' && strengths[5]
        && input.opponents.length === 1 && input.riverSolver !== false && stack > 0) {
        const cfg = Object.assign({}, MARK_RIVER_BETS, typeof MM.parts.riverBets === 'object' ? MM.parts.riverBets : {});
        const put = o.committed != null && isFinite(+o.committed) ? +o.committed / Math.max(1e-9, bigBlind) : 0;
        const own = put >= cfg.from ? markWeakBets(o.tally && o.tally.rvBets, cfg) : null;
        if (own && own.n > 0 && cfg.k > 0) {
          const hs = strengths[5].hs;
          let A = 0, B = 0;
          for (let k = 0; k < NUM_COMBOS; k++) if (W[k] > 0) { if (hs[k] < cfg.cut) A += W[k]; else B += W[k]; }
          const a = A + B > 0 ? A / (A + B) : 0, rate = (own.weak + cfg.k * a) / (own.n + cfg.k);
          if (A > 0 && B > 0 && rate < a - 1e-9) {
            stats.weakBet = { cut: cfg.cut, m: (rate * B) / (A * (1 - rate)) };
            if (statsHU) statsHU.weakBet = stats.weakBet;
            W = buildRange(stats, actions, strengths, dead, o.sizes, o.pfAggressor, o.position, untilted);
            markUse.riverBets = { rate: Math.round(rate * 1000) / 1000, read: Math.round(a * 1000) / 1000, n: own.n, weak: own.weak };
          }
        }
      }
      // Not acted on this street yet: what they bet after hero's check (the lookahead's current street, the river,
      // turn and flop solvers' fixed strategies) follows their role then. Past streets are in the range already.
      // Hero's multiway bets get more folds from the first answers (MW_BET_FOLD), on this street only.
      if (MWBF && statsHU && street >= 3) {
        const own = mwBetOdds(stats, MWBF, o.tally && o.tally.mwFolds);
        statsHU.betOdds = Object.assign({ street }, MWBF, { odds: own.odds });
        stats.mwBet = { odds: own.odds, n: own.n };
      }
      // MW_BET_SLOPE: only when hero opens the betting (the answers it was fitted on); raises are COLD_RAISE's.
      if (MWBS && statsHU && street >= 3 && !(toCall > 0) && !(SPHU && nAble < 2)) {
        const own = mwBetSlopeOwn(stats, MWBS, o.tally && o.tally.mwFolds);
        const k = SPHU ? nAble : input.opponents.length;
        statsHU.betOdds = { street, from: MWBS.from, cap: MWBS.cap, shift: (MWBS.slope + (k >= 3 ? MWBS.slope3 : 0)) * own.mult, chip: MWBS.chip || null, potBB: pot / bigBlind };
        stats.mwBet = { mult: own.mult, n: own.n, shift: statsHU.betOdds.shift };
      }
      if (INIT && pending) {
        const role = initR.now(o.name, street, input.heroName);
        const mult = role && INIT[street] ? INIT[street][role] : null;
        if (mult != null && mult !== 1) {
          for (const S of statsHU ? [stats, statsHU] : [stats]) {
            const b = Object.assign({}, S.byStreet && S.byStreet[street]);
            b.betFreq = oddsScale(b.betFreq != null ? b.betFreq : S.betFreq, mult);
            S.byStreet = Object.assign({}, S.byStreet, { [street]: b });
          }
        }
      }
      // Mark mode's part 2 (MARK_MODE.parts.checkedTo), and Tada mode's T1 (TADA_MODE.parts.checkedTo, the same code with
      // TADA_CHECKED): hero first to act against him alone, so a check hands him the bet; he bets at his own rate after
      // hero's checks on this street, when that is lower than the read's.
      const ckM = MM && MM.parts.checkedTo && o.profile === 'mark' ? { M: MM, def: MARK_CHECKED, use: markUse }
        : TM && TM.parts.checkedTo && o.profile === 'tada' ? { M: TM, def: TADA_CHECKED, use: tadaUse } : null;
      if (ckM && pending && street >= 3 && !(toCall > 0) && input.opponents.length === 1) {
        const cc = Object.assign({}, ckM.def, typeof ckM.M.parts.checkedTo === 'object' ? ckM.M.parts.checkedTo : null);
        const base = streetStats(stats, street).betFreq;
        const own = markCheckedRate(o.tally && o.tally.chkTo, street, base, cc);
        // Only with a made hand ahead of his range (v1.8.59, MARK_CHECKED.guard): behind it the advice is main's, so the
        // part can't add a bet with a weak hand.
        const ahead = cc.guard > 0 ? rangeShare(COMBO_INDEX[hero[0] * 52 + hero[1]], W, board, current.hs) : 1;
        if (own.n > 0 && own.n >= (cc.min > 0 ? cc.min : 0) && own.rate < base && ahead >= (cc.guard > 0 ? cc.guard : 0)) {
          for (const S of statsHU ? [stats, statsHU] : [stats]) {
            S.byStreet = Object.assign({}, S.byStreet, { [street]: Object.assign({}, S.byStreet && S.byStreet[street], { betFreq: own.rate }) });
          }
          ckM.use.checkedTo = { rate: Math.round(own.rate * 1000) / 1000, read: Math.round(base * 1000) / 1000, n: own.n };
          if (cc.guard > 0) ckM.use.checkedTo.ahead = Math.round(ahead * 1000) / 1000;
          modeRates = Object.assign({ who: o.profile }, modeRates, { bet: own.rate });
        }
      }
      // Tada mode T2, cell 1 (TADA_MODE.parts.foldBefore): hero first to act against him alone on the flop or turn,
      // nothing to call; his fold to hero's bet on this street moves by his own offset, down only.
      if (TM && TM.parts.foldBefore && o.profile === 'tada' && pending && street >= 3 && !(toCall > 0) && input.opponents.length === 1) {
        const fb = Object.assign({}, TADA_FOLD_BEFORE, typeof TM.parts.foldBefore === 'object' ? TM.parts.foldBefore : null);
        if (fb.streets.includes(street)) {
          const own = foldBeforeOdds(o.tally && (fb.list === 'ansHero' && Array.isArray(o.tally.ansHero) ? o.tally.ansHero : o.tally.ans), fb);
          if (own.n > 0 && own.n >= (fb.min > 0 ? fb.min : 0) && own.odds < 1) {
            stats.ansOdds = { street, odds: own.odds };
            if (statsHU) statsHU.ansOdds = stats.ansOdds;
            tadaUse.foldBefore = { u: Math.round(own.u * 1000) / 1000, n: own.n, fold: Math.round(own.fold * 1000) / 1000, read: Math.round(own.read * 1000) / 1000 };
            modeRates = Object.assign({ who: o.profile }, modeRates, { odds: own.odds });
          }
        }
      }
      const qCont = rangeQuantiles(W, respNow);
      const displayW = street === 0 && pending ? buildRange(stats, { pre: 'call' }, strengths, dead, null, null, o.position) : W;
      const aggressor = street === 0
        ? PRE_RAISED.test(actions.pre || '')
        : STREET_ACTION_MAP[currentAction] === 'bet' || STREET_ACTION_MAP[currentAction] === 'raise';
      return {
        name: o.name, stats, statsHU, type: classifyPlayer(stats), actions, pending, aggressor,
        // Raised on this street (after the flop): hero's raise now is a re-raise of a raise.
        raiser: street > 0 && STREET_ACTION_MAP[currentAction] === 'raise',
        committed: o.committed != null ? +o.committed : null, behind: o.stack != null && isFinite(+o.stack) ? +o.stack : null,
        // They bet or raised on some street after the flop: from here on their range is strong.
        aggroLine: street > 0 && ['flop', 'turn', 'river'].some((n) => /bet|raise/.test(actions[n] || '')),
        // Whether the plans and solvers fold them at foldAfterAgg (see AGGRO_FOLD).
        aggroFold: AGGRO_FOLD === 'none' ? false : street > 0 && ['flop', 'turn', 'river'].some((n) => /bet|raise/.test(actions[n] || '')) && !(AGGRO_FOLD === 'unacted' && now === 'check'),
        W, sampler: buildSampler(W), qCont, grid: rangeGrid(displayW, dead),
        vsRaise: CR || RRR ? (stats.vsRaiseRead = vsRaiseReads(stats, CR, RRR, o.tally && o.tally.vsRaise)) : null,
      };
    });

    // Hero's story: if hero's line this hand looks strong (as a typical player's range would
    // with the same actions), opponents fold a little more to hero's bets, and less after a
    // weak-looking line.
    let credibility = 0;
    if (street > 0 && input.heroActions) {
      const hW = buildRange(computeStats({}, HERO_STYLE), input.heroActions, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true);
      let a = 0, aw = 0, u = 0, un = 0;
      for (let k = 0; k < NUM_COMBOS; k++) {
        if (current.ehs[k] < 0) continue;
        a += hW[k] * current.ehs[k]; aw += hW[k]; u += current.ehs[k]; un++;
      }
      if (aw > 0 && un > 0) credibility = a / aw - u / un;
      // Heads-up the shift is recentred (STORY_CENTRE): measured against all hands, almost every line looks strong.
      const centre = (opps.length === 1 || sideHU) && input.storyCentre !== false ? (typeof input.storyCentre === 'number' ? input.storyCentre : STORY_CENTRE) : 0;
      const shift = clamp(0.4 * credibility, -0.08, 0.08) - centre;
      for (const o of opps) {
        o.stats = Object.assign({}, o.stats, { foldShift: shift });
        // The heads-up read answers multiway bets until someone stays (sc.oppHU): same story.
        if (o.statsHU) o.statsHU = Object.assign({}, o.statsHU, { foldShift: shift });
      }
    }

    const scenarios = [];
    // A bet or raise that would leave less than 10% of the effective stack behind is an all-in (input.nearAllIn: the
    // share, 0 turns it off). On 2 Nov a turn bet of 108 left meww 2 of 110: it skipped the all-in's stress variants
    // and came out 10 chips over shoving, the same play.
    const nearAllIn = input.nearAllIn != null ? +input.nearAllIn : 0.9;
    const cap = (x) => Math.min(x, stack);
    const capBet = (x) => (nearAllIn > 0 && isFinite(stack) && x >= nearAllIn * stack ? stack : Math.min(x, stack));
    const fmtFrac = (f) => ({ 0.33: '⅓ pot', 0.5: '½ pot', 0.75: '¾ pot', 1: 'pot', 1.5: '1½ pot', 2: '2× pot overbet' })[f] || Math.round(f * 100) + '% pot';
    const addScenario = (s) => {
      if (scenarios.some((x) => x.kind === s.kind && Math.abs(x.amount - s.amount) < 1e-9)) return;
      scenarios.push(s);
    };

    // Preflop all-in is on the menu up to input.pfShoveBB (25bb) or 3 pots (v1.8.17 option, for the simulator). The step
    // is big where it bites: 2 Nov, TT in late position with 25.5bb behind a limper, best raise +9.5 chips; with a chip less
    // the shove is offered at +23.0. 15 of 499 logged preflop decisions had 25-40bb and no all-in on the menu. But 40 lost
    // in the simulator (live, v8 bots, 4-handed, 2,000 deals; whole table at 30bb -41.8 ± 6.0, at 35bb -47.5 ± 7.0): hero
    // shoved 18-24% of hands instead of 5-6%, and those shoves came back 2.5bb below their EV while the 4-6bb raises they
    // replaced came back 2.5bb above theirs (the preflop TD gap of the 4 Nov audit). So the shove EV past 25bb is too high.
    const pfShoveBB = input.pfShoveBB != null ? +input.pfShoveBB : 25;
    const shoveMakesSense = isFinite(stack) && (street === 0
      ? stack <= pfShoveBB * bigBlind || stack <= 3 * (pot + toCall)
      : stack <= 2.5 * (pot + toCall));

    // Made hands call hero's river bets where the Monte Carlo decides the river (v1.8.66, RIVER_MADE_CALL;
    // input.mcMadeCall: false is the v1.8.65 rule, and riverMadeCall: false turns it off with the rest): another player
    // all-in with side pots, stacks the multiway river solver can't play, or six or more opponents. Facing hero's bet (not
    // a raise), a hand that beats at least that share of all hands on the board continues whatever its place in the read's
    // range, as in the river solver, the turn solver's river subgames and the lookahead (decide()). Before, 10 Dec #114's
    // side-pot river (KK on 9s 6s Ah 4s Js, a player all-in for the main pot) read top pair folding like the rest of the
    // checking range and shoved 22bb as a bluff; he called with A8. Whether a solver runs is decided from the spot alone,
    // so the offscreen and phone workers' Monte Carlo shares (riverSolver false, partial) count the same deals as the
    // final pass. Where it applies, hero's bets stop at the river solver's biggest size, the pot (an all-in only up to
    // that): with made hands calling every size, value bets would drift to the 1.5x-pot bet and shoves, sizes the logs
    // never fitted the floor on (input.mcRiverCap: false keeps them, for the simulator).
    const riverSolverRuns = (input.riverSolver !== false || input.partial === true) && stack > 0
      && (opps.length === 1 || (opps.length <= 5 && multiwayStack(input, stack, 5) != null));
    const mcRiverMade = street === 5 && !(toCall > 0) && input.mcMadeCall !== false && RMC > 0 && !riverSolverRuns;

    if (toCall <= 0) {
      addScenario({ kind: 'check', label: 'Check', amount: 0 });
      // input.pfBetFracs / pfRaiseFracs: other preflop sizes (pot fractions), for the simulator.
      const fracs = street === 0 ? (Array.isArray(input.pfBetFracs) ? input.pfBetFracs.map(Number) : [0.75, 1, 1.5]) : [0.33, 0.5, 0.75, 1, 1.5];
      for (const f of fracs) {
        const amt = capBet(Math.max(bigBlind, roundChips(f * pot, bigBlind)));
        addScenario({ kind: amt >= stack ? 'allin' : 'bet', label: amt >= stack ? 'All-in' : 'Bet', sizeLabel: fmtFrac(f), amount: amt });
      }
      if (shoveMakesSense) addScenario({ kind: 'allin', label: 'All-in', amount: stack });
    } else {
      addScenario({ kind: 'fold', label: 'Fold', amount: 0 });
      addScenario({ kind: toCall >= stack ? 'allin' : 'call', label: toCall >= stack ? 'Call all-in' : 'Call', amount: cap(toCall) });
      if (stack > toCall) {
        // Preflop raises: toCall + f x (pot + toCall). Since v1.8.6 a bigger 2.6 size (input.pfBigRaise: false drops it) with
        // one opponent left (input.pfRaiseHUOnly: false offers it multiway too, where the field solver's hand doesn't get
        // stronger as the raise grows), and only while the raise-to stays at or under input.pfRaiseCapBB (30bb), where
        // friends stop calling raises. input.pfRaiseFracs replaces the list (simulator).
        const pfFracs = Array.isArray(input.pfRaiseFracs) ? input.pfRaiseFracs.map(Number) : input.pfBigRaise === false ? [0.6, 1, 1.6] : [0.6, 1, 1.6, 2.6];
        const pfExtra = input.pfRaiseHUOnly === false || opps.length === 1;
        const pfCapBB = input.pfRaiseCapBB != null ? +input.pfRaiseCapBB : 30;
        const fracs = street === 0 ? (pfExtra ? pfFracs : [0.6, 1, 1.6]) : [0.6, 1];
        for (const f of fracs) {
          const amt = capBet(roundChips(toCall + f * (pot + toCall), bigBlind));
          if (street === 0 && f !== 0.6 && f !== 1 && f !== 1.6 && (+input.heroBet || 0) + amt > pfCapBB * bigBlind + 1e-9) continue;
          const label = street === 0 ? (f <= 0.6 ? 'small raise' : f === 1 ? 'pot-size raise' : f <= 1.6 ? 'big raise' : 'very big raise') : (f === 1 ? 'pot-size raise' : 'raise');
          addScenario({ kind: amt >= stack ? 'allin' : 'raise', label: amt >= stack ? 'All-in' : 'Raise', sizeLabel: label, amount: amt });
        }
        if (shoveMakesSense) addScenario({ kind: 'allin', label: 'All-in', amount: stack });
      }
    }

    if (mcRiverMade && input.mcRiverCap !== false) {
      const most = capBet(Math.max(bigBlind, roundChips(pot, bigBlind)));
      for (let j = scenarios.length - 1; j >= 0; j--) if (scenarios[j].amount > most + 1e-9) scenarios.splice(j, 1);
    }

    // After the flop a re-raise is played out: hero calls a pot-size re-raise and the hand goes
    // to showdown, or folds, whichever wins more over the deals that get re-raised (hero's hand
    // is fixed, so that is one choice). The old rule folded everything below 0.8 strength and
    // played the rest as if just called, so re-raises only ever cost hero chips.
    const rrModel = street >= 3 && input.reraiseModel !== false && (!hasSidePots(input, stack) || multiwayStack(input, stack, street) != null);
    const ctx = { street, bigBlind, heroBet: +input.heroBet || 0, raisedRead: input.pfRaisedRead !== false, raisedReadBB: input.pfRaisedReadBB, reraiserRead: input.pfReraiserRead !== false, raiseAggFold: input.raiseAggFold, reraiseRaiserFold: input.reraiseRaiserFold, pfCommit: input.pfCommit, pfCommitCall: input.pfCommitCall, pfCommitRamp: input.pfCommitRamp, vsOpenSplit: input.vsOpenSplit, pfLimpCurve: pfLimpCurveIn === true ? PF_LIMP_CURVE : pfLimpCurveIn && typeof pfLimpCurveIn === 'object' ? pfLimpCurveIn : null, rrAgg: rrModel ? (input.reraiseAgg != null ? +input.reraiseAgg : 2) : 1 };
    let bigBlindSeat = -1;
    if (street === 0 && toCall > 0 && toCall <= bigBlind) {
      for (let i = opps.length - 1; i >= 0; i--) if (opps[i].pending) { bigBlindSeat = i; break; }
    }
    // After the flop, players who checked and still owe the current bet (they answer it after hero) face it like the
    // players still to act (v1.8.10). Until then a call treated them as already in for free: they never folded and added
    // nothing, so hero needed to beat their whole checking range (or, with an all-in player, the main pot's).
    const facing = opps.map((o, i) => input.checkersFace !== false && street > 0 && toCall > 0 && !o.pending && !allIn(i) && (owe(i, toCall) || 0) > 1e-9);
    const unmatched = (i) => opps[i].pending || facing[i];
    // COLD_RAISE / RAISED_RR on hero's raises after the flop (see there): the bettor's re-raise rate through ctx.rrAgg,
    // the cold players' folds and re-raises on the rule.
    const rrCtx = (o) => (RRR && o.aggressor && !o.raiser && o.vsRaise && o.vsRaise.mult != null && rrModel ? Object.assign({}, ctx, { rrAgg: o.vsRaise.mult }) : ctx);
    const vsRaiseAdjust = (o, rule) => {
      if (!CR || o.aggressor || !o.vsRaise) return rule;
      const cont = clamp(1 - oddsScale(1 - rule.cont, o.vsRaise.odds), 0.03, 0.97);
      return Object.assign({}, rule, { cont, reraise: Math.min((rule.reraise || 0) * CR.rr, cont), cold: true });
    };
    // The street already has a raise (an opponent raised it): when hero only calls, the players still to act are cold too.
    const coldCall = !!CR && CR.call !== false && opps.some((o) => o.raiser);
    // Short raises (SHORT_RAISE; input.shortRaise: false is the v1.8.47 rule, a number sets frac): when hero's raise costs
    // a player under frac of the pot (all they have left, or hero's all-in a few chips over the call), they fold no more
    // than to a bet of that price after the flop (the solvers' raisePrice), and preflop no more than the price over the
    // pot they play for; under SR.call of the pot they always call.
    const SR = input.shortRaise === false ? null : Object.assign({}, SHORT_RAISE, typeof input.shortRaise === 'number' ? { frac: input.shortRaise } : {});
    const shortRaise = (st, i, sc, rule) => {
      const c = Math.min(rule.add, oppLeft[i]);
      if (!(c >= 0) || !st) return;
      const fr = c / Math.max(1e-9, pot + (unmatched(i) ? 0 : toCall));
      if (!(fr < SR.frac)) return;
      const fold = fr < SR.call ? 0 : street >= 3 ? foldAtSize(st, fr, street) : fr / (1 + fr);
      if (1 - fold > rule.cont) rule.cont = 1 - fold;
      rule.reraise = c >= oppLeft[i] - 1e-9 ? 0 : Math.min(rule.reraise || 0, rule.cont);
    };
    for (const sc of scenarios) {
      sc.opp = opps.map((o, i) => {
        const stay = { cont: 1, nut: 0, add: 0 };
        // A player who is already all-in can't fold or re-raise: their chips go to showdown.
        if (sc.kind === 'fold' || allIn(i)) return stay;
        if (sc.kind === 'check') {
          if (street === 0 && o.pending) return Object.assign(continueRule(o, ctx, 0.6, { amount: 0 }), { add: 0 });
          return stay;
        }
        const raising = sc.amount > toCall + 1e-9;
        if (!raising) {
          if (!unmatched(i)) return stay;
          if (i === bigBlindSeat) return { cont: 1, nut: 0, add: 0, reraise: clamp(o.stats.pfr * 0.6, 0.02, 0.2) };
          // Hero calls a raise: players still to act face the bet and the raise (COLD_RAISE, coldCall).
          const rule = coldCall ? vsRaiseAdjust(o, continueRule(o, ctx, pot / (pot + toCall), { amount: toCall })) : continueRule(o, ctx, pot / (pot + toCall), { amount: toCall });
          rule.add = oweOr(i, toCall, toCall);
          rule.reraise = street === 0 ? clamp(toCall <= bigBlind ? o.stats.pfr : o.stats.pfr * 0.4, 0.02, 0.3) : Math.min(rule.reraise, rule.cont);
          if (toCall >= stack) rule.reraise = 0;
          return rule;
        }
        let rule;
        // An open (nobody has raised yet): the raise-to size, for learned responses to opens.
        const openTo = street === 0 && toCall <= bigBlind + 1e-9 ? sc.amount + bigBlind - toCall : 0;
        const learned = i === bigBlindSeat && openTo ? vsOpenRead(o.stats, openTo / bigBlind, input.vsOpenSplit) : null;
        if (learned) {
          rule = { cont: learned.cont, nut: 0.965, reraise: learned.threeBet, add: sc.amount - bigBlind };
        } else if (i === bigBlindSeat) {
          const big = clamp((sc.amount / bigBlind - 4) / 4, 0, 1);
          const cont = clamp(Math.max(o.stats.vpip * 1.6 * Math.sqrt((2.5 * bigBlind) / sc.amount), big * (o.stats.callBig != null ? o.stats.callBig : 0.25) * bigFade(sc.amount + (+input.heroBet || 0), bigBlind)), 0.05, 0.9);
          rule = { cont, nut: 0.965, reraise: clamp(o.stats.pfr * 0.4, 0.02, 0.12) / Math.max(cont, 0.05), add: sc.amount - bigBlind };
        } else {
          const mdf = unmatched(i) ? pot / (pot + sc.amount) : (pot + toCall) / (pot + sc.amount);
          rule = vsRaiseAdjust(o, continueRule(o, rrCtx(o), mdf, { amount: sc.amount, raiseOverAggressor: toCall > 0 && o.aggressor, raiseOverRaiser: street > 0 && toCall > 0 && o.raiser, openTo }));
          rule.add = unmatched(i) ? sc.amount : sc.amount - toCall;
          if (!(street === 0 && o.pending)) rule.reraise = Math.min(rule.reraise, rule.cont);
        }
        if (sc.amount >= stack) rule.reraise = 0;
        // Chips they already have in on this street (blinds, an earlier call) count.
        rule.add = oweOr(i, sc.amount, rule.add);
        if (SR) shortRaise(o.stats, i, sc, rule);
        return rule;
      });
      Object.assign(sc, {
        n: 0, gainSum: 0, gainSq: 0, foldAll: 0, showdowns: 0, shareSum: 0, wins: 0, ties: 0,
        vsWins: new Float64Array(opps.length), vsTies: new Float64Array(opps.length), vsCount: new Float64Array(opps.length),
        oppFolds: new Float64Array(opps.length), reraised: 0, looked: 0, varSum: new Float64Array(VARIANTS.length),
        // Deals where hero is re-raised after the flop (reraiseModel): what calling the re-raise
        // won, kept apart; result() takes calling or folding, whichever is better over them.
        rrN: 0, rrCall: 0, rrCallSq: 0, rrVarN: new Float64Array(VARIANTS.length), rrVarCall: new Float64Array(VARIANTS.length),
        // Nothing is left to bet after this action (hero all-in, or everyone who calls is), so
        // the robust versions can only differ in who folds to it now. Other bets keep the read's
        // response now and meet the versions on later streets.
        stress: sc.kind !== 'fold' && sc.kind !== 'check' && sc.kind !== 'call' &&
          (sc.amount >= stack - 1e-9 || sc.opp.every((r, i) => oppLeft[i] - Math.min(r.add, oppLeft[i]) <= 1e-9)),
      });
    }

    // Multiway bets and raises after the flop: players answer in turn (those still to act, then
    // those who acted before hero). Until someone stays, each answers with their heads-up read
    // (a bet with no caller yet); after that with their multiway read (see fieldStats).
    const respOrder = [];
    for (let i = 0; i < opps.length; i++) if (opps[i].pending) respOrder.push(i);
    for (let i = 0; i < opps.length; i++) if (!opps[i].pending) respOrder.push(i);
    if (street >= 3 && opps.length >= 2) {
      for (const sc of scenarios) {
        if (!(sc.amount > toCall + 1e-9)) continue;
        sc.oppHU = opps.map((o, i) => {
          const r = sc.opp[i];
          if (r.cont >= 0.999 || !o.statsHU) return r;
          const mdf = unmatched(i) ? pot / (pot + sc.amount) : (pot + toCall) / (pot + sc.amount);
          const hu = vsRaiseAdjust(o, continueRule(Object.assign({}, o, { stats: o.statsHU }), rrCtx(o), mdf, { amount: sc.amount, raiseOverAggressor: toCall > 0 && o.aggressor, raiseOverRaiser: street > 0 && toCall > 0 && o.raiser }));
          hu.reraise = sc.amount >= stack ? 0 : Math.min(hu.reraise, hu.cont);
          hu.add = r.add;
          if (SR) shortRaise(o.statsHU, i, sc, hu);
          return hu;
        });
      }
      // Once someone has called hero's bet (or hero calls one), the players still to act fold more
      // than their multiway read: logs 54% where the read said 47% (37 spots; earlier counts 64-69%
      // for the last to answer after a call). Fold odds x overcallFold for them (sc.oppAfter).
      const ocf = input.overcallFold != null ? +input.overcallFold : OVERCALL_FOLD;
      if (ocf !== 1) {
        for (const sc of scenarios) {
          if (sc.kind === 'fold' || sc.kind === 'check' || (toCall > 0 && sc.amount > toCall + 1e-9)) continue;
          sc.oppAfter = opps.map((o, i) => {
            const r = sc.opp[i];
            if (!unmatched(i) || r.cont >= 0.999 || r.cold) return r;
            const cont = clamp(1 - oddsScale(1 - r.cont, ocf), 0.03, 0.97);
            return Object.assign({}, r, { cont, reraise: Math.min(r.reraise || 0, cont) });
          });
        }
      }
    }

    const heroCombo = COMBO_INDEX[hero[0] * 52 + hero[1]];
    const heroStrength = current.ehs[heroCombo];
    const heroStandsReraise = heroStrength >= (street === 0 ? 0.9 : 0.8);

    // Play out the later streets when hero ends up heads-up on the flop or turn.
    const lookahead = (street === 3 || street === 4) && input.lookahead !== false;
    const runouts = lookahead ? makeRunouts(board) : null;
    const plans = [], planDraws = [];

    const inPosition = input.inPosition !== false;
    // Hero's position against each opponent (acts after them on later streets). The tracker
    // passes it per opponent; without it, hero's position against the whole table is used.
    const heroIPvs = input.opponents.map((o) => (o.heroIP != null ? !!o.heroIP : inPosition));
    let realize = 1;
    if (street === 0) {
      // No preflop lookahead (a flop-by-flop playout is too slow for a phone), so how much of
      // its equity a hand turns into chips is estimated from what makes hands play well:
      // position, suitedness, connectedness, pairs, how many opponents and how deep stacks are.
      const ra = hero[0] >> 2, rb = hero[1] >> 2, gap = Math.abs(ra - rb);
      let play = 0;
      if ((hero[0] & 3) === (hero[1] & 3)) play += 0.04;
      if (ra === rb) play += 0.02;
      else if (gap <= 2) play += 0.02;
      else if (gap >= 4 && (hero[0] & 3) !== (hero[1] & 3)) play -= 0.04;
      const spr = isFinite(stack) ? stack / Math.max(1, pot + toCall) : 30;
      if (spr > 15) play *= 1.5;
      realize = 0.78 + 0.22 * heroStrength + (inPosition ? 0.06 : -0.04) + play - 0.04 * Math.max(0, opps.length - 1);
    }
    else if (street < 5) realize = 0.88 + 0.12 * heroStrength + (inPosition ? 0.04 : -0.04);
    realize = clamp(realize, 0.6, 1);

    const seed = (input.seed >>> 0) || 0x9e3779b9;
    const runnable = scenarios.filter((s) => s.kind !== 'fold');
    let target = input.iterations || 30000;
    const cards = new Int32Array(7);
    const used = new Uint8Array(52);
    const oppCombo = new Int16Array(opps.length);
    const oppScore = new Int32Array(opps.length);
    const oppIn = new Uint8Array(opps.length);
    const varGain = new Float64Array(VARIANTS.length), varRR = new Uint8Array(VARIANTS.length);
    const addNow = new Float64Array(opps.length);

    // Side pots. With each player's chips in the pot so far (`committed`) and behind
    // (`stack`), an all-in player can only win what they matched from each other player.
    const sidePots = hasSidePots(input, stack);
    // Stack for the multiway solves and lookahead (null: side pots matter, see multiwayStack).
    const mwStack = street >= 3 ? multiwayStack(input, stack, street) : stack;
    const mwStackF = mwStack != null && isFinite(mwStack) ? mwStack : 100 * bigBlind + pot;
    const contrib = new Float64Array(opps.length + 1);
    function sidePotWin(heroAdd, heroScore) {
      let committedSum = input.heroCommitted;
      contrib[0] = input.heroCommitted + heroAdd;
      for (let i = 0; i < opps.length; i++) {
        committedSum += input.opponents[i].committed;
        contrib[i + 1] = input.opponents[i].committed + (oppIn[i] ? addNow[i] : 0);
      }
      const deadMoney = Math.max(0, pot - committedSum);
      const levels = [];
      if (contrib[0] > 0) levels.push(contrib[0]);
      for (let i = 0; i < opps.length; i++) if (oppIn[i]) levels.push(contrib[i + 1]);
      levels.sort((a, b) => a - b);
      let prev = 0, won = 0;
      for (let li = 0; li < levels.length; li++) {
        const L = levels[li];
        if (L <= prev) continue;
        let layer = 0;
        for (let j = 0; j <= opps.length; j++) layer += Math.min(contrib[j], L) - Math.min(contrib[j], prev);
        if (li === 0) layer += deadMoney;
        // Eligible: hero (if it reached this level) and opponents still in who did.
        let best = -1, n = 0, heroIn = contrib[0] >= L;
        if (heroIn) { best = heroScore; n = 1; }
        for (let i = 0; i < opps.length; i++) {
          if (!oppIn[i] || contrib[i + 1] < L) continue;
          if (oppScore[i] > best) { best = oppScore[i]; n = 1; heroIn = false; }
          else if (oppScore[i] === best) n++;
        }
        if (heroIn && heroScore === best) won += layer / n;
        prev = L;
      }
      return won;
    }
    let done = 0;

    // The deal's turn and river strength tables are looked up once per deal (dealNo), and hero's
    // value in each table is kept in a small array by card(s) (the tables are too big to stay in
    // cache, and hero's hand is looked up on every deal).
    let turnDeal = -1, riverDeal = -1, turnTab = null, riverTab = null, turnKey = 0, riverKey = 0;
    const heroTurn = new Float32Array(52).fill(NaN), heroRiver = new Float32Array(52 * 52).fill(NaN);
    function dealTables(s) {
      if (s === 4) {
        if (turnDeal !== dealNo) { turnKey = cards[5]; turnTab = runouts.turn(turnKey); turnDeal = dealNo; }
      } else if (riverDeal !== dealNo) {
        riverKey = street === 3 ? Math.min(cards[5], cards[6]) * 52 + Math.max(cards[5], cards[6]) : cards[6];
        riverTab = street === 3 ? runouts.river(cards[5], cards[6]) : runouts.river(cards[6], -1);
        riverDeal = dealNo;
      }
    }
    function strengthAt(s, k) {
      if (s === street) return current.ehs[k];
      dealTables(s);
      return s === 4 ? turnTab[k] : riverTab[k];
    }
    function heroStrengthAt(s) {
      if (s === street) return current.ehs[heroCombo];
      dealTables(s);
      if (s === 4) {
        let x = heroTurn[turnKey];
        if (x !== x) x = heroTurn[turnKey] = turnTab[heroCombo];
        return x;
      }
      let x = heroRiver[riverKey];
      if (x !== x) x = heroRiver[riverKey] = riverTab[heroCombo];
      return x;
    }

    // Hero and opponent i are alone with `P` in the pot and hero has put in `heroIn` with
    // this decision. Bet the remaining streets with both strategies and return hero's gain.
    // Simplifications: no raises after this decision, and hero only bluffs the river.
    function planFor(i, v) {
      const key = i * VARIANTS.length + v;
      if (!plans[key]) {
        const st = Object.assign({}, opps[i].statsHU || opps[i].stats, VARIANTS[v]);
        st.foldShift = (VARIANTS[v].foldShift || 0) + (opps[i].stats.foldShift || 0);
        plans[key] = makePlan({ stats: st, sampler: opps[i].sampler },
          { street, dead, current, runouts, seed: (seed ^ (0x5bd1e995 + i * 7919)) >>> 0, samples: input.planSamples, aggro: opps[i].aggroFold,
            draws: planDraws[i] || (planDraws[i] = {}), madeCall: PMC, resp: respNow, initiative: INIT || PAC, heroIP: heroIPvs[i] });
      }
      return plans[key];
    }

    // Hero and opponent i are alone with `P` in the pot and hero has put in `heroIn` with
    // this decision. Bet the remaining streets with both strategies and return hero's gain.
    // Either side can raise once per street; hero only bluffs the river.
    // `room`: the opponent's chips behind, so bets never go past what they can put in.
    // `m`: streets on which they already continued against a bet in this lookahead (makePlan).
    // Opponents who checked a later street answer bets from their checking range (makePlan's checked()).
    const laChecked = input.lookaheadChecked !== false;
    function playOut(i, P, heroIn, share, rng, startCur, v, from, room, m) {
      const plan = planFor(i, v);
      const oc = oppCombo[i];
      let left = Math.min(stack - heroIn, room != null ? room : Infinity), extra = 0;
      m = m || 0;
      for (let s = from != null ? from : startCur ? street : street + 1; s <= 5; s++) {
        if (left <= 0) break;
        const t = m ? plan.at(s, m) : plan[s];
        const sh = heroStrengthAt(s), so = strengthAt(s, oc);
        const oppBets = () => so >= t.vCut || (so < t.airCut && rng() < t.pBluff);
        // Opponent bets; hero folds (false), calls, or raises with a monster.
        const heroFaces = () => {
          const B = Math.min(left, roundChips(t.betFrac * P, bigBlind));
          const eq = t.eqVsBet(sh);
          if (eq >= 0.8 && left > B) {
            const R = Math.min(left, roundChips(B + (P + 2 * B), bigBlind));
            if (so < t.raiseCallCut) { P += B + B; extra += B; left -= B; return 'won'; }
            P += 2 * R; extra += R; left -= R;
            return true;
          }
          if (eq < B / (P + 2 * B)) return false;
          P += 2 * B; extra += B; left -= B;
          return true;
        };
        // Hero bets for value or as a river bluff; the opponent folds, calls or raises.
        let raisedNow = false;
        // `afterCheck`: the opponent checked to hero on this (later) street (t.checked()).
        const heroBets = (afterCheck) => {
          const B = Math.min(left, roundChips(HERO_BET * P, bigBlind));
          const c = afterCheck && laChecked ? t.checked() : t;
          const value = sh >= c.valueCut;
          const bluff = !value && s === 5 && c.eqVsCall(sh) < 0.2 && c.foldHero * P - (1 - c.foldHero) * B > 0.05 * P;
          if (!value && !bluff) return 'check';
          const raises = left > B && (so >= t.rCut || (so < t.airCut && rng() < t.pBluffR));
          if (!raises && so < (c.heroCallCut || c.callCut)(B / P)) return 'won';
          if (raises) {
            raisedNow = true;
            const R = Math.min(left, roundChips(B + (P + 2 * B), bigBlind));
            const potBefore = P + B + R;
            if (t.eqVsRaise(sh) < (R - B) / (potBefore + R - B)) { P += B + R; extra += B; return 'lost'; }
            P += 2 * R; extra += R; left -= R;
            return 'called';
          }
          P += 2 * B; extra += B; left -= B;
          return 'called';
        };
        // `line`: what the opponent did on this street, for their thresholds on the next ones.
        let r, line;
        if (s === street) {
          // Hero checked; the opponent acts behind.
          if (oppBets()) { line = LINE_BET; r = heroFaces(); } else line = LINE_CHECK;
          if (r === false) return -heroIn - extra;
          if (r === 'won') return P - heroIn - extra;
        } else if (heroIPvs[i]) {
          if (oppBets()) {
            line = LINE_BET;
            r = heroFaces();
            if (r === false) return -heroIn - extra;
            if (r === 'won') return P - heroIn - extra;
          } else {
            r = heroBets(true);
            line = r === 'called' ? (raisedNow ? LINE_BET : LINE_CALL) : LINE_CHECK;
            if (r === 'won') return P - heroIn - extra;
            if (r === 'lost') return -heroIn - extra;
          }
        } else {
          r = heroBets();
          if (r === 'won') return P - heroIn - extra;
          if (r === 'lost') return -heroIn - extra;
          if (r === 'called') line = raisedNow ? LINE_BET : LINE_CALL;
          else if (oppBets()) {
            line = LINE_BET;
            r = heroFaces();
            if (r === false) return -heroIn - extra;
            if (r === 'won') return P - heroIn - extra;
          } else line = LINE_CHECK;
        }
        if (s < 5) m = lineAt(m, s, line);
      }
      return share * P - heroIn - extra;
    }

    // Two or more opponents left. Each street is a betting round in seat order (hero first
    // out of position, last in position): the first player whose plan says bet does so, then
    // everyone else calls, folds or raises (one raise per street). Opponents raise for value
    // from the top of their range; hero raises with a near-lock and calls when its estimated
    // chance against every live range beats the price. When hero checked and opponents are
    // still to act, the current street is played first, so checking isn't a free card.
    // Once a single opponent is left, the heads-up playout (with river bluffs) takes over.
    // The cut an opponent continues from against a bet: hero's bets get the made-hand floor (heroCallCut).
    const respCut = (t, chk, heroBet) => { const c = chk ? t.checked() : t; return heroBet && c.heroCallCut ? c.heroCallCut : c.callCut; };
    const multiAlive = new Uint8Array(opps.length);
    const multiState = new Uint8Array(opps.length); // 0 checked/unknown, 1 bet, 2 called, 3 raised
    const multiPut = new Float64Array(opps.length);
    const multiMask = new Uint16Array(opps.length); // each one's line so far (makePlan's masks)
    const entryMask = new Uint16Array(opps.length);
    const multiLine = new Uint8Array(opps.length); // what each did on this street
    const HERO = -1;
    const planAt = (i, v, s) => (multiMask[i] ? planFor(i, v).at(s, multiMask[i]) : planFor(i, v)[s]);
    function heroEq(list, s, sh, v) {
      let eq = 1;
      for (const i of list) {
        if (!multiAlive[i]) continue;
        const t = planAt(i, v, s);
        const st = multiState[i];
        eq *= st === 3 ? t.eqVsRaise(sh) : st === 1 ? t.eqVsBet(sh) : st === 2 ? t.eqVsCall(sh) : t.eqAll(sh);
      }
      return eq;
    }
    function playOutMulti(list, P, heroIn, heroScore, rng, v, startCur) {
      let left = stack - heroIn, extra = 0, listMask = 0;
      multiAlive.fill(0);
      for (const i of list) { multiAlive[i] = 1; listMask |= 1 << i; multiMask[i] = entryMask[i]; }
      const aliveCount = () => { let n = 0; for (const i of list) n += multiAlive[i]; return n; };
      const lastAlive = () => { for (const i of list) if (multiAlive[i]) return i; return -1; };
      for (let s = startCur ? street : street + 1; s <= 5; s++) {
        if (left <= 0) break;
        if (aliveCount() === 1) {
          const i = lastAlive();
          const share = heroScore > oppScore[i] ? 1 : heroScore === oppScore[i] ? 0.5 : 0;
          return playOut(i, P, heroIn + extra, share, rng, false, v, s, oppLeft[i] - addNow[i] - extra, multiMask[i]);
        }
        const sh = heroStrengthAt(s);
        multiState.fill(0);
        multiLine.fill(0);
        // Seat order for this street. On the current street hero has already checked, so only the
        // opponents still to act can open, and the rest respond after a bet.
        const okey = 2 * listMask + (s === street ? 1 : 0);
        let order = orderCache[okey];
        if (!order) {
          order = [];
          if (s === street) {
            for (const i of list) if (opps[i].pending) order.push(i);
            order.push(HERO);
            for (const i of list) if (!opps[i].pending) order.push(i);
          } else {
            for (const i of list) if (heroIPvs[i]) order.push(i);
            order.push(HERO);
            for (const i of list) if (!heroIPvs[i]) order.push(i);
          }
          orderCache[okey] = order;
        }
        const opensFrom = s === street ? order.indexOf(HERO) : order.length; // hero can't open after checking
        let bettor = -2, B = 0, at = -1;
        for (let k = 0; k < order.length && bettor === -2; k++) {
          const a = order[k];
          if (a === HERO) {
            if (k >= opensFrom) continue;
            let value = true;
            for (const i of list) {
              if (!multiAlive[i]) continue;
              const t = planAt(i, v, s), c = laChecked && s !== street && multiLine[i] === LINE_CHECK ? t.checked() : t;
              if (sh < c.valueCut) { value = false; break; }
            }
            if (value) { bettor = HERO; B = Math.min(left, roundChips(HERO_BET * P, bigBlind)); at = k; }
          } else if (multiAlive[a] && (s !== street || opps[a].pending)) {
            // (On the current street the others have already checked.)
            const t = planAt(a, v, s), so = strengthAt(s, oppCombo[a]);
            if (so >= t.vCut || (so < t.airCut && rng() < t.pBluff / Math.max(1, aliveCount() - 1))) {
              bettor = a; B = Math.min(left, roundChips(t.betFrac * P, bigBlind)); at = k;
            } else multiLine[a] = LINE_CHECK;
          }
        }
        if (bettor === -2) {
          if (s < 5) for (const i of list) if (multiLine[i]) multiMask[i] = lineAt(multiMask[i], s, LINE_CHECK);
          continue;
        }
        multiPut.fill(0);
        let heroPut = 0;
        const heroAdd = (x) => { P += x; extra += x; left -= x; heroPut += x; };
        if (bettor === HERO) heroAdd(B); else { multiState[bettor] = 1; multiPut[bettor] = B; P += B; }
        let raiser = -2, R = 0;
        // Everyone after the bettor, wrapping round, responds to the bet (or to a raise made
        // in the meantime). Then anyone who acted before the raiser answers the raise.
        for (let pass = 0; pass < 2; pass++) {
          const from = pass === 0 ? at : order.indexOf(raiser);
          if (pass === 1 && raiser === -2) break;
          for (let k = 1; k < order.length; k++) {
            const a = order[(from + k) % order.length];
            const target = raiser === -2 ? B : R;
            if (a === HERO) {
              if (a === raiser || heroPut >= target) continue;
              const eq = heroEq(list, s, sh, v);
              if (raiser === -2 && eq >= 0.8 && left > B) {
                R = Math.min(left + heroPut, roundChips(B + (P + B), bigBlind));
                raiser = HERO; heroAdd(R - heroPut);
                continue;
              }
              const need = Math.min(left, target - heroPut);
              if (eq < need / (P + need)) return -heroIn - extra;
              heroAdd(need);
            } else if (multiAlive[a] && a !== raiser && multiPut[a] < target) {
              const t = planAt(a, v, s), so = strengthAt(s, oppCombo[a]);
              if (raiser === -2 && so >= t.rCut && left > B) {
                R = Math.min(left + heroPut, roundChips(B + (P + B), bigBlind));
                raiser = a; multiState[a] = 3; P += R - multiPut[a]; multiPut[a] = R;
              } else if (raiser === -2 ? so >= respCut(t, laChecked && s !== street && multiLine[a] === LINE_CHECK, bettor === HERO)(B / Math.max(1, P - B)) : so >= t.raiseCallCut) {
                P += target - multiPut[a]; multiPut[a] = target; if (multiState[a] !== 1) multiState[a] = 2;
              } else multiAlive[a] = 0;
            }
          }
        }
        if (aliveCount() === 0) return P - heroIn - extra;
        if (s < 5) {
          for (const i of list) {
            if (!multiAlive[i]) continue;
            const st = multiState[i], line = st === 1 || st === 3 ? LINE_BET : st === 2 ? LINE_CALL : multiLine[i];
            if (line) multiMask[i] = lineAt(multiMask[i], s, line);
          }
        }
      }
      let best = heroScore, n = 1, heroBest = true;
      for (const i of list) {
        if (!multiAlive[i]) continue;
        if (oppScore[i] > best) { best = oppScore[i]; n = 1; heroBest = false; }
        else if (oppScore[i] === best) n++;
      }
      return (heroBest ? P / n : 0) - heroIn - extra;
    }

    // River boards that are a straight or better: hands that play the board never fold to a bet.
    const ties = street === 5 ? boardPlayers(board) : null;
    // Each hand's share of all hands it beats on the river board, for the made-hand floor where the Monte Carlo decides
    // the river (mcRiverMade, above).
    let madeQ = null;
    if (mcRiverMade) {
      const U = new Float64Array(NUM_COMBOS);
      for (let k = 0; k < NUM_COMBOS; k++) if (current.ehs[k] >= 0) U[k] = 1;
      madeQ = rangeQuantiles(U, current.hs);
    }
    // One Monte Carlo deal: each opponent's random draw and strength (for their continue
    // decision), who is still in, and whether the last settle() played later streets.
    const oppR = new Float64Array(opps.length), oppQ = new Float64Array(opps.length);
    const inBase = new Uint8Array(opps.length);
    let settledLooked = false, settledRR = false;
    // Who continues against this scenario (fills oppIn), with the read's continue rates moved
    // down by `shift` (an opponent version that folds more, or less with a negative shift).
    // Returns the index of an opponent who re-raises, or -1.
    // decide()'s chance that opponent i continues depends only on the rule, the shift and their
    // hand (oppQ is a function of the hand), so each scenario keeps it per hand once worked out:
    // contTabs(sc, shift)[i][k], NaN until hand k first comes up.
    const contCache = new Map();
    function contTabs(sc, shift) {
      let per = contCache.get(sc);
      if (!per) contCache.set(sc, (per = new Map()));
      let t = per.get(shift);
      // With heads-up rules (sc.oppHU) each opponent has a second table for them at i + opps.length,
      // and with after-a-call rules (sc.oppAfter) a third at i + 2 x opps.length.
      if (!t) per.set(shift, (t = Array.from({ length: (sc.oppAfter ? 3 : sc.oppHU ? 2 : 1) * opps.length }, () => new Float64Array(NUM_COMBOS).fill(NaN))));
      return t;
    }
    function decide(sc, shift, tabs) {
      let reraisedBy = -1;
      const hu = sc.oppHU, af = sc.oppAfter;
      // Hero's river bet where the Monte Carlo decides the river: made hands call it (mcRiverMade).
      const made = madeQ && sc.amount > 0 ? madeQ : null;
      // Someone is already in (the bettor hero calls; an all-in player only with sidePotHU false): nobody faces the bet
      // alone.
      let anyIn = 0;
      if (hu || af) for (let i = 0; i < opps.length; i++) if (sc.opp[i].cont >= 0.999 && !(SPHU && allIn(i))) anyIn = 1;
      for (const i of respOrder) {
        const alone = hu && !anyIn, after = !alone && af && anyIn;
        const rule = alone ? hu[i] : after ? af[i] : sc.opp[i];
        if (rule.cont >= 0.999 || (ties && ties[oppCombo[i]])) oppIn[i] = 1;
        else {
          const k = oppCombo[i], tab = tabs[alone ? i + opps.length : after ? i + 2 * opps.length : i];
          let p = tab[k];
          if (p !== p) {
            const cont = shift ? clamp(rule.cont - shift, 0.01, 0.99) : rule.cont;
            const pRel = sigmoid((oppQ[i] - (1 - cont)) / 0.04);
            const pNut = sigmoid((current.hs[k] - rule.nut) / 0.015);
            p = Math.max(pRel, pNut);
            if (made) p = 1 - (1 - p) * sigmoid((RMC - made[k]) / 0.03);
            tab[k] = p;
          }
          oppIn[i] = oppR[i] < p ? 1 : 0;
        }
        if (oppIn[i] && rule.reraise > 0 && oppQ[i] >= 1 - rule.reraise) reraisedBy = i;
        if (!(SPHU && allIn(i))) anyIn |= oppIn[i];
      }
      return reraisedBy;
    }

    // Hero's gain on this deal once oppIn is decided: everyone folds, someone re-raises hero
    // off the hand, or the hand goes on (later streets played out against version v, or a
    // showdown). With `rec` the scenario's tallies are updated too.
    // The opponents still in (by bit mask), and their seat order per street: built once each.
    const listCache = [], orderCache = [];
    function listFor(mask) {
      let l = listCache[mask];
      if (!l) { l = []; for (let i = 0; i < opps.length; i++) if (mask & (1 << i)) l.push(i); listCache[mask] = l; }
      return l;
    }
    let dealNo = 0, heroScoreDeal = -1, heroScore7 = 0;
    const oppScoreDeal = new Int32Array(opps.length).fill(-1), oppScore7 = new Int32Array(opps.length);
    function settle(sc, v, rng, rec, reraisedBy) {
      settledLooked = false; settledRR = false;
      let anyIn = 0;
      for (let i = 0; i < opps.length; i++) anyIn |= oppIn[i];
      if (!anyIn) { if (rec) sc.foldAll++; return pot; }
      if (reraisedBy >= 0 && !rrModel && !heroStandsReraise) { if (rec) sc.reraised++; return -sc.amount; }
      // 7-card scores, evaluated once per deal (settle runs again for the opponent versions).
      if (heroScoreDeal !== dealNo) { cards[0] = hero[0]; cards[1] = hero[1]; heroScore7 = evaluate(cards, 7); heroScoreDeal = dealNo; }
      const hs = heroScore7;
      let best = hs, nBest = 1, heroBest = true, finalPot = potWin + sc.amount;
      for (let i = 0; i < opps.length; i++) {
        if (!oppIn[i]) continue;
        addNow[i] = Math.min(sc.opp[i].add, oppLeft[i]);
        finalPot += addNow[i];
        if (oppScoreDeal[i] !== dealNo) {
          cards[0] = COMBO_HI[oppCombo[i]]; cards[1] = COMBO_LO[oppCombo[i]];
          oppScore7[i] = evaluate(cards, 7); oppScoreDeal[i] = dealNo;
        }
        const s = oppScore7[i];
        oppScore[i] = s;
        if (s > best) { best = s; nBest = 1; heroBest = false; }
        else if (s === best) nBest++;
        if (rec) {
          sc.vsCount[i]++;
          if (hs > s) sc.vsWins[i]++;
          else if (hs === s) sc.vsTies[i]++;
        }
      }
      const share = heroBest ? 1 / nBest : 0;
      if (reraisedBy >= 0 && rrModel) {
        // Hero calls a pot-size re-raise (capped by both stacks) and the hand goes to showdown;
        // the others who were in keep their chips in. runScenario keeps this apart from the
        // other deals (settledRR) and result() picks calling or folding.
        const heroLeft = stack - sc.amount, rrLeft = oppLeft[reraisedBy] - addNow[reraisedBy];
        const X = Math.min(finalPot, heroLeft, rrLeft);
        if (X > 1e-9) {
          if (rec) sc.reraised++;
          settledRR = true;
          const rz = heroLeft - X > 1e-9 && rrLeft - X > 1e-9 ? realize : 1;
          return share * rz * (finalPot + 2 * X) - sc.amount - X;
        }
      }
      let inCount = 0, lastIn = -1;
      for (let i = 0; i < opps.length; i++) if (oppIn[i]) { inCount++; lastIn = i; }
      let gain;
      // Opponents who just chose to continue against hero's bet, raise or call (their range
      // doesn't hold that choice yet) play later streets from the hands that continue.
      const lineNow = lineAt(0, street, LINE_CALL);
      if (lookahead && inCount === 1 && sc.amount < stack && oppLeft[lastIn] > addNow[lastIn]) {
        const startCur = sc.kind === 'check' && opps[lastIn].pending;
        const m = sc.opp[lastIn].cont < 0.999 ? lineNow | lineCont(sc.opp[lastIn].cont) : 0;
        gain = playOut(lastIn, finalPot, sc.amount, share, rng, startCur, v, null, oppLeft[lastIn] - addNow[lastIn], m);
        settledLooked = true;
      } else if (lookahead && inCount >= 2 && sc.amount < stack && mwStack != null) {
        let mask = 0, anyPending = false;
        for (let i = 0; i < opps.length; i++) if (oppIn[i]) { mask |= 1 << i; if (opps[i].pending) anyPending = true; entryMask[i] = sc.opp[i].cont < 0.999 ? lineNow | lineCont(sc.opp[i].cont) : 0; }
        const list = listFor(mask);
        const startCur = sc.kind === 'check' && anyPending;
        gain = playOutMulti(list, finalPot, sc.amount, hs, rng, v, startCur);
        settledLooked = true;
      } else {
        // No discount for future streets when nobody can bet any more (hero or every
        // opponent still in is all-in): the hand just runs out.
        let canBet = false;
        if (sc.amount < stack) for (let i = 0; i < opps.length; i++) if (oppIn[i] && oppLeft[i] - addNow[i] > 1e-9) canBet = true;
        const rz = canBet ? realize : 1;
        gain = sidePots ? sidePotWin(sc.amount, hs) * rz - sc.amount : share * rz * finalPot - sc.amount;
      }
      if (rec) {
        if (settledLooked) sc.looked++;
        sc.showdowns++;
        sc.shareSum += share;
        if (share === 1) sc.wins++;
        else if (share > 0) sc.ties++;
      }
      return gain;
    }

    function runScenario(sc, start, count) {
      const rng = mulberry32((seed + start * 2654435761) >>> 0);
      const tabs0 = contTabs(sc, 0);
      const tabsV = VARIANTS.map((V) => (sc.stress && V.foldShift ? contTabs(sc, V.foldShift) : null));
      for (let it = 0; it < count; it++) {
        used.fill(0);
        for (const c of dead) used[c] = 1;
        for (let i = 0; i < opps.length; i++) {
          const s = opps[i].sampler;
          let k = -1;
          for (let tries = 0; tries < 60; tries++) {
            const cand = sampleCombo(s, rng());
            if (!used[COMBO_HI[cand]] && !used[COMBO_LO[cand]]) { k = cand; break; }
          }
          if (k < 0) {
            do { k = Math.floor(rng() * NUM_COMBOS); } while (used[COMBO_HI[k]] || used[COMBO_LO[k]]);
          }
          oppCombo[i] = k;
          used[COMBO_HI[k]] = used[COMBO_LO[k]] = 1;
        }
        for (let i = 0; i < opps.length; i++) {
          oppR[i] = rng();
          oppQ[i] = street === 0 && opps[i].pending ? current.hs[oppCombo[i]] : opps[i].qCont[oppCombo[i]];
        }
        const reraisedBy = decide(sc, 0, tabs0);
        for (let i = 0; i < opps.length; i++) if (!oppIn[i]) sc.oppFolds[i]++;
        for (let i = 0; i < street; i++) cards[i + 2] = board[i];
        for (let i = street; i < 5; i++) {
          let x;
          do { x = Math.floor(rng() * 52); } while (used[x]);
          used[x] = 1;
          cards[i + 2] = x;
        }
        dealNo++;
        const gain = settle(sc, 0, rng, true, reraisedBy);
        const baseRR = settledRR;
        varRR.fill(0);
        // The robust opponent versions (only used with the look-ahead). Bets meet them on later
        // streets; shoves have none, so there a version that folds more or less changes who
        // folds to the shove itself. Without this a shove's worst case was its read EV, which
        // made it look safer than every other bet.
        varGain.fill(NaN);
        if (lookahead) {
          const looked = settledLooked;
          inBase.set(oppIn);
          for (let v = 1; v < VARIANTS.length; v++) {
            const shift = sc.stress ? VARIANTS[v].foldShift || 0 : 0;
            const rr = shift ? decide(sc, shift, tabsV[v]) : reraisedBy;
            let same = true;
            if (shift) for (let i = 0; i < opps.length; i++) if (oppIn[i] !== inBase[i]) { same = false; break; }
            if (same && !looked) { varGain[v] = gain; varRR[v] = baseRR ? 1 : 0; }
            else { varGain[v] = settle(sc, v, rng, false, rr); varRR[v] = settledRR ? 1 : 0; }
            if (shift) oppIn.set(inBase);
          }
        }
        sc.n++;
        for (let v = 1; v < VARIANTS.length; v++) {
          const nan = isNaN(varGain[v]), g = nan ? gain : varGain[v];
          if (nan ? baseRR : varRR[v]) { sc.rrVarN[v]++; sc.rrVarCall[v] += g; } else sc.varSum[v] += g;
        }
        if (baseRR) { sc.rrN++; sc.rrCall += gain; sc.rrCallSq += gain * gain; }
        else { sc.gainSum += gain; sc.gainSq += gain * gain; }
      }
    }

    function step(count) {
      const n = Math.min(count, target - done);
      if (n > 0) for (const sc of runnable) runScenario(sc, done, n);
      done += Math.max(0, n);
      return done / target;
    }

    // How likely the bet or raise an opponent just made is a bluff, given their reads.
    function bluffChance(o) {
      if (street === 0 || !o.aggressor || o.W.bluffShare == null) return null;
      return o.W.bluffShare;
    }

    // Heads-up river: solve range against range instead of trusting the Monte Carlo alone.
    // (Parallel runs can hand in solves done by the workers instead: input.solvedMerge.)
    // Analysis scripts (test/river-folds.js): input.inspect sees each opponent's read and range. Not used by the advice.
    if (typeof input.inspect === 'function') input.inspect({ opps, strengths, board, potWin, aggScaleOf, rangeQuantiles, COMBO_HI, COMBO_LO });
    let solved = mergeSolved(input.solvedMerge);
    if (solved) target = Math.min(target, 6000);
    if (!solved && street === 5 && opps.length === 1 && input.riverSolver !== false && stack > 0) {
      const o = opps[0], oi = input.opponents[0];
      const heroStats = computeStats({}, HERO_STYLE);
      const heroActs = Object.assign({ pre: 'call', flop: 'call', turn: 'call' }, input.heroActions || {});
      const oppW = buildRange(o.stats, o.actions, strengths, board, oi.sizes, oi.pfAggressor, oi.position);
      const rcfg = { raisePrice: input.raisePrice !== false, allinRaise: input.riverAllinRaise !== false,
        board, heroCombo, strengths: strengths[5], bigBlind,
        heroW: buildRange(heroStats, heroActs, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true),
        oppW,
        oppStats: Object.assign({}, o.stats, { foldShift: 0 }), p: o.stats.exploitWeight,
        aggScale: o.aggroFold ? aggScaleOf(o.stats) : 1, raiseFold: RRF, madeCall: RMC,
        pot: potWin, toCall, stack: isFinite(stack) ? stack : 100 * bigBlind + pot,
        heroFirst: toCall <= 0 && o.pending,
        // Hero checks first: the player's own check-bet tilt shapes their bets after the check (CHECK_BET_TILT.tree, off).
        checkBet: cbt && cbt.tree && toCall <= 0 && o.pending ? checkBetLearned(oi.tally && oi.tally.shows, cbt).tilt : 0,
        iterations: input.riverIterations,
      };
      // Mark mode's river answers (MARK_MODE.parts.riverAnswer): no made-hand floor for him, under the no-bluff guard.
      if (MM && MM.parts.riverAnswer && oi.profile === 'mark' && toCall <= 0 && RMC > 0) {
        solved = riverSolve(Object.assign({}, rcfg, { madeCall: 0 }));
        const eq = rangeShare(heroCombo, oppW, board, strengths[5].hs);
        const aggr = solved && solved.actions.some((a) => a.freq >= 0.1 && (a.kind === 'bet' || a.kind === 'raise' || a.kind === 'allin'));
        if (solved && aggr && eq < MARK_RIVER.guard) { solved = riverSolve(rcfg); markUse.riverAnswer = 'guard'; } else if (solved) markUse.riverAnswer = 'on';
        if (markUse.riverAnswer) markUse.eq = Math.round(eq * 1000) / 1000;
      } else if ((RLN || (RCL && rcfg.heroFirst)) && toCall <= 0) {
        // RIVER_LINE: with a hand ahead of their range, their answer to hero's bet follows the line by hand strength and
        // bet size in big blinds. RIVER_CHECK_LINE (hero first to act): their bet after hero's check follows its line.
        // Behind the range nothing changes (no bluff is added).
        const eq = rangeShare(heroCombo, oppW, board, strengths[5].hs);
        const lineOn = !!RLN && eq >= RLN.guard && (!RLN.oop || rcfg.heroFirst), clOn = !!RCL && rcfg.heroFirst && eq >= RCL.guard;
        if (lineOn || clOn) {
          const own = lineOn ? riverLineOwn(RLN, input.opponents[0].tally && input.opponents[0].tally.rvAns) : null;
          solved = riverSolve(Object.assign({}, rcfg, lineOn ? { line: Object.assign({}, RLN, { u: own.u }) } : {}, clOn ? { checkLine: RCL } : {}));
          if (solved && lineOn) rlnUse = { eq: Math.round(eq * 1000) / 1000, u: Math.round(own.u * 1000) / 1000, n: own.n };
          if (solved && clOn) rclUse = { eq: Math.round(eq * 1000) / 1000 };
        }
        if (!solved) solved = riverSolve(rcfg);
      } else if (RV && toCall <= 0 && RMC > 0) {
        // RIVER_VALUE: with a hand ahead of their range, their answer to hero's bet is their read without the floor.
        // Behind it nothing changes (no bluff is added).
        const eq = rangeShare(heroCombo, oppW, board, strengths[5].hs);
        if (eq >= RV.guard) { solved = riverSolve(Object.assign({}, rcfg, { madeCall: 0 })); if (solved) rvUse = { eq: Math.round(eq * 1000) / 1000 }; }
        if (!solved) solved = riverSolve(rcfg);
      } else if (tadaUse.lines && o.stats.tiltTada > 0) {
        // Tada mode T3, folds first: a solve against his tilted range that raises (10%+) where the read's solve doesn't
        // gives way to the read's solve, so the part adds no raise.
        const isUp = (a) => a.kind !== 'fold' && a.amount > toCall + 1e-9;
        const up = (S) => !!(S && S.actions.some((a) => a.freq >= 0.1 && isUp(a)));
        const own = riverSolve(rcfg);
        solved = own;
        if (up(own)) {
          const W0 = buildRange(Object.assign({}, o.stats, { tiltTada: 0 }), o.actions, strengths, board, oi.sizes, oi.pfAggressor, oi.position);
          const plain = riverSolve(Object.assign({}, rcfg, { oppW: W0 }));
          if (plain && !up(plain)) { solved = plain; tadaUse.lines.kept = true; }
        }
      } else if (markUse.riverBets) {
        // Mark mode's river bets (part 3), under the same no-bluff guard: when the solve against his reweighted range
        // raises (10%+ of the time) with hero's equity against it under the guard, the advice is the solve against the
        // read's range, so the part folds bluff-catchers and never turns one into a bluff raise.
        // Folds only (v1.8.60, MARK_RIVER_BETS.folds; `{ folds: false }` is the v1.8.59 rule): where the solve against
        // the read's range raises (10%+ of the time), the advice is that solve unless the reweighted one folds at least
        // half the time. A stronger betting range also made thin value raises look worse, and in the simulator the
        // raises it turned into calls lost 12.7 +- 2.4bb each (49 hands; sims/2026-12-09-markbets/), as his folds to
        // river raises say they would (part 4). So the part turns calls and raises into folds, and nothing else.
        const cfgB = Object.assign({}, MARK_RIVER_BETS, typeof MM.parts.riverBets === 'object' ? MM.parts.riverBets : {});
        const isUp = (a) => a.kind !== 'fold' && a.amount > toCall + 1e-9;
        const freqOf = (S, f) => (S ? S.actions.reduce((t, a) => t + (f(a) ? a.freq : 0), 0) : 0);
        const own = riverSolve(rcfg);
        const eq = rangeShare(heroCombo, oppW, board, strengths[5].hs);
        const aggr = own && own.actions.some((a) => a.freq >= 0.1 && isUp(a));
        const guarded = !!(own && aggr && eq < MARK_RIVER.guard);
        let plain = null;
        if (own && (guarded || cfgB.folds !== false)) {
          const W0 = buildRange(Object.assign({}, o.stats, { weakBet: null }), o.actions, strengths, board, oi.sizes, oi.pfAggressor, oi.position);
          plain = riverSolve(Object.assign({}, rcfg, { oppW: W0 }));
        }
        solved = own;
        if (guarded) { solved = plain; markUse.riverBets.guard = true; }
        else if (plain && cfgB.folds !== false && plain.actions.some((a) => a.freq >= 0.1 && isUp(a)) && freqOf(own, (a) => a.kind === 'fold') < 0.5) { solved = plain; markUse.riverBets.kept = true; }
        markUse.eq = Math.round(eq * 1000) / 1000;
      } else solved = riverSolve(rcfg);
      // The Monte Carlo then only feeds the equity readout, so it can be shorter.
      if (solved) target = Math.min(target, 6000);
    }
    // Computer mode, heads-up turn: solve the turn and the river together. huTurnCfg() is the solve's settings (also used by
    // AFTER_CALL_TREE.shown's second solve, acShownCheck).
    const huTurnCfg = () => {
      const o = opps[0], oi = input.opponents[0], TL = turnLinesOf(input);
      const heroStats = computeStats({}, HERO_STYLE);
      const heroActs = Object.assign({ pre: 'call', flop: 'call' }, input.heroActions || {});
      const aggS = aggScaleOf(o.stats);
      const oppWT = buildRange(o.stats, o.actions, strengths, board, oi.sizes, oi.pfAggressor, oi.position);
      // TURN_RAISE.guard: only with hero's hand beating that share of their range (value only).
      const TRS = turnRaiseOf(input), trOK = TRS && (!(TRS.guard > 0) || rangeShare(heroCombo, oppWT, board, strengths[4].hs) >= TRS.guard);
      // Per player (TURN_RAISE.own): their own answers to hero's turn bets move the multiplier.
      const trOwn = trOK && TRS.own ? turnRaiseOwn(o.stats, TRS, oi.tally && oi.tally.tnAns) : null;
      const trUse = trOK ? (trOwn && trOwn.n ? Object.assign({}, TRS, { mul: trOwn.mul }) : TRS) : null;
      return { raisePrice: input.raisePrice !== false,
        board, heroCombo, strengths4: strengths[4], bigBlind,
        heroW: buildRange(heroStats, heroActs, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true),
        oppW: oppWT,
        oppStats: Object.assign({}, o.stats, { foldShift: 0 }), p: o.stats.exploitWeight,
        aggScale: o.aggroFold ? aggS : 1, aggScaleIfAgg: aggS, madeCall: TMC, madeCallGuard: RV && RV.turn ? RV.guard : null, respDraw: TL && TL.respDraw ? TL.respDraw : RD, respDrawOff: RD,
        line: RLN && RLN.turn && (!RLN.oop || !inPosition) ? Object.assign({}, RLN, { u: riverLineOwn(RLN, oi.tally && oi.tally.rvAns).u }) : null,
        checkLine: RCL && RCL.turn ? RCL : null,
        pot: potWin, toCall, stack: isFinite(stack) ? stack : 100 * bigBlind + pot,
        heroFirst: toCall <= 0 && o.pending, heroIP: inPosition,
        iterations: input.turnIterations, timeMs: input.turnTimeMs, riverSamples: input.turnRiverSamples, seed,
        turnBets: input.turnBets, riverBets: input.turnRiverBets, raiseFracs: input.turnRaises,
        riverModel: TL, tiltAhead: TL && TL.tiltAhead ? {} : null, turnRaise: trUse, afterCall: acHU(oi),
        oppAggLine: ['flop', 'turn'].some((x) => /bet|raise/.test((o.actions && o.actions[x]) || '')),
      };
    };
    // AFTER_CALL_TREE heads-up, with the player's own offset (AFTER_CALL_TREE.own; acOwnUse for the result).
    let acOwnUse = null;
    function acHU(oi) {
      const AC = afterCallTreeOf(input);
      if (!AC || !AC.own) return AC;
      const own = afterCallOwn(AC, oi && oi.tally && oi.tally.acRiv);
      acOwnUse = { u: Math.round(own.u * 1000) / 1000, n: own.n };
      if (!own.n) return AC;
      const m = Math.exp(own.u);
      return Object.assign({}, AC, { lead: AC.lead * m, stab: AC.stab * m });
    }
    if (!solved && street === 4 && opps.length === 1 && input.turnSolver === true && stack > 0) {
      const ts = turnSolve(huTurnCfg());
      if (ts) { solved = Object.assign(ts, { kind: 'turn' }); target = Math.min(target, 6000); }
    }
    // Computer mode, multiway turn (2-4 opponents, no side pots): the turn solver against the
    // field as one opponent whose hand is the live hand with the most turn equity, sampled
    // jointly. Hero's showdown share is scaled by kappa (turnFieldKappa) because the other
    // players can still win on the river.
    if (!solved && street === 4 && opps.length >= 2 && opps.length <= 4 && mwStack != null && input.turnSolver === true && stack > 0) {
      const heroStats = computeStats({}, HERO_STYLE);
      const heroActs = Object.assign({ pre: 'call', flop: 'call' }, input.heroActions || {});
      const heroW = buildRange(heroStats, heroActs, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true);
      const field = turnField(opps, heroW, board, dead, strengths[4].ehs, input.turnFieldSamples || 1500, seed);
      if (field) {
        const agg = opps.findIndex((o) => o.aggressor);
        let pick = agg;
        if (pick < 0) { pick = 0; for (let i = 1; i < opps.length; i++) if (opps[i].stats.foldToBet < opps[pick].stats.foldToBet) pick = i; }
        const o = opps[pick];
        const aggS = aggScaleOf(o.stats);
        const ts = turnSolve({ raisePrice: input.raisePrice !== false,
          board, heroCombo, strengths4: strengths[4], bigBlind, heroW, oppW: field.W,
          oppStats: fieldStats(opps.map((x) => x.stats), o.stats, opps.map((x) => x.statsHU || x.stats)), p: Math.min(...opps.map((x) => x.stats.exploitWeight)),
          aggScale: opps.some((x) => x.aggroFold) ? aggS : 1, aggScaleIfAgg: aggS, madeCall: TMC, respDraw: RD,
          pot: potWin, toCall, stack: mwStackF,
          heroFirst: toCall <= 0 && opps.some((x) => x.pending), heroIP: inPosition,
          iterations: input.turnIterations, timeMs: input.turnTimeMs, riverSamples: input.turnRiverSamples, seed,
          turnBets: input.turnBets, riverBets: input.turnRiverBets, raiseFracs: input.turnRaises,
          multi: { kappa: field.kappa, K: opps.length, rho: input.turnFieldRho != null ? input.turnFieldRho : 0.4 },
          afterCall: ((AC) => (AC && AC.mw !== false ? AC : null))(afterCallTreeOf(input)),
        });
        if (ts) { solved = Object.assign(ts, { kind: 'turn', field: opps.length, multiway: opps.length }); target = Math.min(target, 6000); }
      }
    }
    // Computer mode, flop (input.flopSolver === true): the flop and the turn in one solve with the
    // river checked down, heads-up or against the field (2-4 opponents, no side pots) like the
    // multiway turn.
    if (!solved && street === 3 && opps.length >= 1 && opps.length <= 4 && !(opps.length > 1 && mwStack == null) && input.flopSolver === true && stack > 0) {
      const heroStats = computeStats({}, HERO_STYLE);
      const heroActs = Object.assign({ pre: 'call' }, input.heroActions || {});
      const heroW = buildRange(heroStats, heroActs, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true);
      let oppW, oppStats, o, p, multi = null, ok = true;
      if (opps.length === 1) {
        o = opps[0];
        const oi = input.opponents[0];
        oppW = buildRange(o.stats, o.actions, strengths, board, oi.sizes, oi.pfAggressor, oi.position);
        oppStats = Object.assign({}, o.stats, { foldShift: 0 });
        p = o.stats.exploitWeight;
      } else {
        const field = turnField(opps, heroW, board, dead, strengths[3].ehs, input.flopFieldSamples || 1500, seed);
        if (!field) ok = false;
        else {
          const agg = opps.findIndex((x) => x.aggressor);
          let pick = agg;
          if (pick < 0) { pick = 0; for (let i = 1; i < opps.length; i++) if (opps[i].stats.foldToBet < opps[pick].stats.foldToBet) pick = i; }
          o = opps[pick];
          oppW = field.W;
          oppStats = fieldStats(opps.map((x) => x.stats), o.stats, opps.map((x) => x.statsHU || x.stats));
          p = Math.min(...opps.map((x) => x.stats.exploitWeight));
          multi = { kappa: field.kappa, K: opps.length, rho: input.flopFieldRho != null ? input.flopFieldRho : 0.4 };
        }
      }
      if (ok) {
        const aggS = aggScaleOf(o.stats);
        const fs = flopSolve({ raisePrice: input.raisePrice !== false, respDraw: RD,
          board, heroCombo, strengths3: strengths[3], bigBlind, heroW, oppW, oppStats, p,
          aggScale: opps.some((x) => x.aggroFold) ? aggS : 1, aggScaleIfAgg: aggS,
          pot: potWin, toCall, stack: opps.length > 1 ? mwStackF : isFinite(stack) ? stack : 100 * bigBlind + pot,
          heroFirst: toCall <= 0 && opps.some((x) => x.pending), heroIP: inPosition,
          iterations: input.flopIterations, timeMs: input.flopTimeMs, turnSamples: input.flopTurnSamples,
          riverSamples: input.flopRiverSamples, seed, flopBets: input.flopBets, turnBets: input.flopTurnBets, multi,
          riverBet: input.flopRiverBet,
        });
        if (fs) {
          solved = Object.assign(fs, { kind: 'flop' }, opps.length > 1 ? { field: opps.length, multiway: opps.length } : {});
          target = Math.min(target, 6000);
        }
      }
    }
    // Multiway river: solve against the field as one opponent. Its range is the strongest of
    // the live opponents' hands, sampled jointly from their ranges (so card removal is right),
    // and it plays like the aggressor if there is one, otherwise like the stickiest caller.
    // Overcalls from the weaker players are ignored, so value bets come out slightly cautious.
    if (!solved && street === 5 && opps.length >= 2 && opps.length <= 5 && mwStack != null && input.riverSolver !== false && stack > 0) {
      const W = new Float64Array(NUM_COMBOS);
      const rng = mulberry32((seed ^ 0x5bd1e995) >>> 0);
      const used = new Uint8Array(52);
      const hsR = strengths[5].hs;
      let got = 0;
      for (let it = 0; it < 6000; it++) {
        used.fill(0);
        for (const c of dead) used[c] = 1;
        let best = -1, bestS = -1, ok = true;
        for (let i = 0; i < opps.length && ok; i++) {
          let k = -1;
          for (let tries = 0; tries < 40; tries++) {
            const cand = sampleCombo(opps[i].sampler, rng());
            if (!used[COMBO_HI[cand]] && !used[COMBO_LO[cand]]) { k = cand; break; }
          }
          if (k < 0) { ok = false; break; }
          used[COMBO_HI[k]] = used[COMBO_LO[k]] = 1;
          if (hsR[k] > bestS) { bestS = hsR[k]; best = k; }
        }
        if (ok && best >= 0) { W[best]++; got++; }
      }
      if (got > 500) {
        const agg = opps.findIndex((o) => o.aggressor);
        let pick = agg;
        if (pick < 0) { pick = 0; for (let i = 1; i < opps.length; i++) if (opps[i].stats.foldToBet < opps[pick].stats.foldToBet) pick = i; }
        const o = opps[pick];
        const heroStats = computeStats({}, HERO_STYLE);
        const heroActs = Object.assign({ pre: 'call', flop: 'call', turn: 'call' }, input.heroActions || {});
        solved = riverSolve({ raisePrice: input.raisePrice !== false, allinRaise: input.riverAllinRaise !== false,
          board, heroCombo, strengths: strengths[5], bigBlind,
          heroW: buildRange(heroStats, heroActs, strengths, board, input.heroSizes, input.heroPfAggressor, input.heroPosition, true),
          oppW: W,
          oppStats: fieldStats(opps.map((x) => x.stats), o.stats, opps.map((x) => x.statsHU || x.stats)),
          overcall: (frac) => {
            let sum = 0, none = 1;
            for (const x of opps) { const c = 1 - foldAtSize(Object.assign({}, x.stats, { foldShift: 0 }), frac, 5); sum += c; none *= 1 - c; }
            return none < 1 ? Math.max(1, sum / (1 - none)) : 1;
          },
          p: Math.min(...opps.map((x) => x.stats.exploitWeight)),
          aggScale: opps.some((x) => x.aggroFold) ? aggScaleOf(o.stats) : 1, raiseFold: RRF, madeCall: RMC,
          pot: potWin, toCall, stack: mwStackF,
          heroFirst: toCall <= 0 && opps.some((x) => x.pending),
          iterations: input.riverIterations,
        });
        if (solved) { solved.multiway = opps.length; target = Math.min(target, 6000); }
      }
    }

    // Preflop: solve hero's range against the opponent's (or, for an open with several
    // players still to act, against the field) instead of the Monte Carlo's one-decision model.
    const fieldOpen = opps.length >= 2 && opps.length <= 8 && opps.every((o) => o.pending) && toCall > 0 && toCall <= bigBlind + 1e-9;
    // Other multiway spots (limpers, a raise with callers, players behind) are solved against
    // the field too, with multiway equity (preflopMulti); input.preflopMultiway === false keeps
    // them on the Monte Carlo.
    const fieldOther = opps.length >= 2 && opps.length <= 8 && !fieldOpen && input.preflopMultiway !== false;
    if (!solved && street === 0 && input.preflopSolver !== false && stack > 0 && (opps.length === 1 || fieldOpen || fieldOther)) {
      const E = isFinite(stack) ? stack : 100 * bigBlind + pot;
      const field = opps.length > 1;
      const heroPre = (input.heroActions && input.heroActions.pre) || 'pending';
      const heroCw = classWeights(preflopRange(computeStats({}, HERO_STYLE), heroPre === 'check' ? 'pending' : heroPre));
      const hc = COMBO_CLASS[heroCombo];
      heroCw[hc] = Math.max(heroCw[hc], 0.05);
      const oppCws = opps.map((o) => classWeights(o.W));
      const capE = (x) => Math.min(x, E);
      const raisesSc = scenarios.filter((s) => s.kind !== 'fold' && s.amount > toCall + 1e-9);
      const mid = raisesSc.find((s) => s.sizeLabel === 'pot-size raise') || raisesSc[0];
      const oppCw = field ? fieldMax(oppCws, mid ? mid.opp.map((r) => r.cont) : null) : oppCws[0];
      const rootResp = (amt) => {
        const sc = raisesSc.find((s) => Math.abs(capE(s.amount) - amt) < 1e-9);
        let fold = 1, noRaise = 1;
        opps.forEach((o, i) => {
          const r = sc ? sc.opp[i] : continueRule(o, ctx, (pot + toCall) / (pot + amt), { amount: amt });
          const c = clamp(r.cont, 0, 1);
          const learned = o.pending && toCall <= bigBlind + 1e-9 ? vsOpenRead(o.stats, (amt + bigBlind - toCall) / bigBlind, input.vsOpenSplit) : null;
          const rr = learned ? learned.threeBet : o.pending ? clamp(o.stats.threeBet != null ? o.stats.threeBet : o.stats.pfr * 0.4, 0.02, 0.25) : clamp(r.reraise || 0, 0, c);
          fold *= 1 - c;
          noRaise *= 1 - Math.min(rr, c);
        });
        return { cont: 1 - fold, raise: 1 - noRaise };
      };
      let deep = opps.find((o) => o.aggressor) || opps[0];
      if (!deep.aggressor) for (const o of opps) if (o.stats.vpip > deep.stats.vpip) deep = o;
      // Raise wars: any re-raise label ('3bet', '4bet', ...) leaves two more raises in the tree.
      const pres = opps.map((o) => o.actions.pre || 'pending');
      const reraised = pres.some((x) => /bet/.test(x));
      const vRaised = pres.some((x) => /bet|raise/.test(x));
      const raises = /bet|raise/.test(heroPre) || reraised ? 2 : (!field || fieldOther) && vRaised ? 3 : 4;
      const pendingOpps = opps.filter((o) => o.pending);
      // What each opponent can add beyond matching the current bet (Infinity when the stack is unknown).
      const rooms = input.opponents.map((o, i) => oppLeft[i] - Math.max(0, (+input.heroBet || 0) + toCall - (+o.bet || 0)));
      const multi = fieldOther ? preflopMulti(opps, scenarios, raisesSc, capE, toCall, input.preflopMultiSamples || (input.power ? 1500 : 400), seed, rooms, E) : null;
      const pf = preflopSolve({
        heroW: heroCw, oppW: oppCw, heroClass: hc, pot: potWin, toCall, stack: E, bigBlind, heroIP: inPosition,
        rootActs: raisesSc.map((s) => ({ amount: capE(s.amount) })),
        option: field ? fieldOther && pendingOpps.length > 0 && toCall > 0 : opps[0].pending && toCall > 0,
        isoShare: 1 - (field && fieldOther ? pendingOpps : opps).reduce((a, o) => a * (1 - clamp(o.stats.pfr * 0.8, 0.03, 0.3)), 1),
        rootResp, deepStats: deep.stats, villainRaised: (!field || fieldOther) && vRaised ? (reraised ? 're' : 'raise') : false,
        raises, noLimp: fieldOpen, multi, heroBet: +input.heroBet || 0, raisedRead: input.pfRaisedRead !== false, raisedReadBB: input.pfRaisedReadBB, reraiserRead: input.pfReraiserRead !== false, reraiserTree: input.pfReraiserTree === true,
        p: Math.min(...opps.map((o) => o.stats.exploitWeight)),
        iterations: input.preflopIterations, timeMs: input.preflopTimeMs,
        implied: +input.pfImplied || 0, flopEdge: pfFlopEdgeFor(input, field), flopEdgeAggr: pfFlopEdgeAggrFor(input, field),
      });
      if (pf) {
        // Name each action as the matching option in the list.
        pf.actions = pf.actions.map((a) => {
          let sc = null;
          if (a.kind === 'fold') sc = scenarios.find((s) => s.kind === 'fold');
          else if (a.kind === 'check' || (a.kind === 'call') || (a.kind === 'allin' && a.amount <= toCall + 1e-9)) sc = scenarios.find((s) => s.amount <= toCall + 1e-9 && s.kind !== 'fold');
          else sc = raisesSc.find((s) => Math.abs(capE(s.amount) - a.amount) < 1e-9);
          return sc ? Object.assign({}, a, { kind: sc.kind, amount: sc.amount, label: sc.label, sizeLabel: sc.sizeLabel || '' }) : a;
        });
        solved = Object.assign(pf, { kind: 'preflop', field: field ? opps.length : 0, multiway: multi ? opps.length : 0 });
        target = Math.min(target, 6000);
      }
    }

    const robustWeight = lookahead ? 0.35 * (1 - opps.reduce((a, o) => a + o.stats.exploitWeight, 0) / opps.length) : 0;

    /*
     * Blueprint as the base strategy (computer mode; one blueprint per table size). The blueprint
     * gives hero's action frequencies from self-play; the reads adjust them through each
     * option's EV against this opponent: freq ~ blueprint x exp((EV - best EV) / tau). tau is a
     * share of the pot that shrinks as the reads firm up (exploitWeight 0.5 -> 0.9) and when the
     * blueprint spot saw little training, so thin reads stay close to the blueprint and solid
     * reads exploit. Off-tree lines, table sizes without a blueprint and stack depths far from
     * the trained one keep the old advice.
     *
     * The blend is opt-in (input.blueprint === true): in the friends simulator it lost, 3-handed
     * -10 +- 19 bb/100, 4-handed -26 +- 14 even with a light touch and -32 +- 13 on the flop to
     * river only (it folds the blinds too often and slow-plays big pairs against players who
     * call too much). By default the
     * blueprint's frequencies are only reported (panel line, hand log), the advice is unchanged.
     */
    function blueprintBlend(ranked, engineBest) {
      if (input.blueprint === false || !Array.isArray(input.history) || !ranked.length) return null;
      const nSeats = Array.isArray(input.seats) && input.seats.length ? input.seats.length : opps.length + 1;
      const own = input.blueprintObj ? [].concat(input.blueprintObj).find((b) => b.players === nSeats) : null;
      const BP = own || BLUEPRINTS[nSeats];
      if (!BP) return null;
      // Trained at one stack depth (150bb): full weight from 0.65x to 1.5x that, none below 0.35x or above 2.2x.
      const bpBB = BP.head.stack / BP.head.bb;
      const startBB = input.startStack > 0 ? input.startStack / bigBlind : isFinite(stack) ? (stack + (input.heroCommitted || 0)) / bigBlind : bpBB;
      const r = startBB / bpBB;
      const depth = r < 0.65 ? clamp((r - 0.35) / 0.3, 0, 1) : r > 1.5 ? clamp((2.2 - r) / 0.7, 0, 1) : 1;
      if (depth <= 0) return { used: false, info: { used: false, why: 'stack depth' } };
      // Tuning switches: blueprintStreets ('0123' = preflop..river) limits the streets it is used on,
      // blueprintOverSolver: false keeps a solver's answer (preflop, turn, river) where one ran.
      const bpStreet = board.length ? board.length - 2 : 0;
      if (input.blueprintStreets != null && String(input.blueprintStreets).indexOf(String(bpStreet)) < 0) return { used: false, info: { used: false, why: 'street' } };
      if (solved && input.blueprintOverSolver === false) return { used: false, info: { used: false, why: 'solver' } };
      const adv = BP.advise({ hero, board, history: input.history, seats: input.seats, heroName: input.heroName, bigBlind, stack: isFinite(stack) ? stack : Infinity });
      if (adv.error) return { used: false, info: { used: false, why: adv.error } };
      const shown = { used: false, why: 'shown only', visits: adv.visits, street: adv.street, bucket: adv.bucket,
        actions: adv.actions.map((a) => ({ kind: a.kind, amount: a.add, p: Math.round(a.p * 1000) / 1000 })) };
      if (input.blueprint !== true) return { used: false, info: shown };
      const K = input.blueprintTemp || {};
      const kThin = K.thin != null ? K.thin : 0.15, kSolid = K.solid != null ? K.solid : 0.03;
      const t = clamp((Math.min(...opps.map((o) => o.stats.exploitWeight)) - 0.5) / 0.4, 0, 1);
      const trustBp = clamp((adv.visits - 4) / 8, 0, 1);
      const opts = ranked.filter((o) => o && o.ev != null && isFinite(o.ev));
      if (opts.length < 2) return null;
      const aggressive = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > toCall + 1e-9);
      // Prior over the options: each blueprint action's frequency goes to the matching option
      // (nearest size for bets and raises).
      const prior = new Float64Array(opts.length);
      for (const a of adv.actions) {
        let j = -1;
        if (a.kind === 'fold') j = opts.findIndex((o) => o.kind === 'fold');
        else if (a.kind === 'check') j = opts.findIndex((o) => o.kind === 'check');
        else if (a.kind === 'call') j = opts.findIndex((o) => o.kind === 'call' || (o.kind === 'allin' && o.amount <= toCall + 1e-9));
        else {
          let bestD = Infinity;
          opts.forEach((o, i) => {
            if (!aggressive(o)) return;
            const d = a.kind === 'allin' && o.kind === 'allin' ? -1 : Math.abs(Math.log(Math.max(1e-9, o.amount)) - Math.log(Math.max(1e-9, a.add)));
            if (d < bestD) { bestD = d; j = i; }
          });
        }
        if (j >= 0) prior[j] += a.p;
      }
      let pt = 0;
      // The floor caps how far the blueprint can overrule the EVs: at most tau x ln(1 / floor).
      const floor = K.floor != null ? K.floor : 0.01;
      for (let i = 0; i < opts.length; i++) { prior[i] += floor; pt += prior[i]; }
      for (let i = 0; i < opts.length; i++) prior[i] /= pt;
      const potNow = pot + toCall;
      const seMax = Math.max(0, ...opts.map((o) => o.se || 0));
      const tau = Math.max(1e-9, depth * trustBp * potNow * (kThin * (1 - t) + kSolid * t), depth * trustBp * 2 * seMax);
      const evMax = Math.max(...opts.map((o) => o.ev));
      const w = opts.map((o, i) => prior[i] * Math.exp(Math.max(-60, (o.ev - evMax) / tau)));
      const wt = w.reduce((x, y) => x + y, 0);
      const out = opts.map((o, i) => Object.assign({}, o, { freq: w[i] / wt, bpFreq: prior[i], engineFreq: o.freq }));
      const order = out.slice().sort((a, b) => b.freq - a.freq || b.ev - a.ev);
      let best = order[0];
      const played = order.filter((a) => a.freq >= 0.1);
      const mix = played.length >= 2 ? played.map((a) => ({ kind: a.kind, amount: a.amount, label: a.label, freq: Math.round(a.freq * 20) / 20 })) : null;
      if (mix && input.mix !== false) {
        let u = mulberry32((seed ^ 0x2545f491) >>> 0)() * played.reduce((x, a) => x + a.freq, 0);
        best = played.find((a) => (u -= a.freq) <= 0) || played[0];
      }
      // Keep the scenario objects (the panel reads their fold rates) where there is one.
      const asScenario = (o) => {
        const sc = scenarios.find((x) => x.kind === o.kind && Math.abs(x.amount - o.amount) < 1e-9);
        return sc ? Object.assign(sc, { freq: o.freq, bpFreq: o.bpFreq }) : o;
      };
      const rankedOut = order.map(asScenario);
      best = rankedOut[order.indexOf(best)];
      const runnerUp = rankedOut.find((a) => a !== best) || null;
      return {
        used: true, ranked: rankedOut, best, runnerUp, margin: runnerUp ? best.ev - runnerUp.ev : Infinity, close: !!mix, mix,
        info: { used: true, visits: adv.visits, tau, depth, street: adv.street, bucket: adv.bucket, changed: engineBest ? !(engineBest.kind === best.kind && Math.abs((engineBest.amount || 0) - (best.amount || 0)) < 1e-9) : null,
          actions: adv.actions.map((a) => ({ kind: a.kind, amount: a.add, p: Math.round(a.p * 1000) / 1000 })) },
      };
    }

    // The friend policy (FRIEND_POLICY, on since v1.9.0; input.policy: false is the old advice). The usual advice is worked out exactly as without it
    // (usualResult); then each option's EV is the policy's and the usual one mixed (cfg.w) and policyPick takes one. The
    // usual pick stays in the result (policy.main, with the policy's EV for it) and so do both EVs of every option
    // (policy.acts), so later hands can judge the two against each other. Where the policy can't be used (policy.why) the
    // usual advice stands.
    let PLC = policyOf(input);
    const policyRun = (options, extra) => policySolve(input, PLC, options, Object.assign({ strengths, modes: modeRates,
      until: input.policyMs > 0 ? Date.now() + input.policyMs : 0,
      pre: PLC.pre === 'main' ? input.opponents.map((oi, i) => buildRange(opps[i].stats, { pre: opps[i].actions.pre }, strengths, [], oi.sizes, oi.pfAggressor, oi.position)) : null }, extra));
    // The options: the ones the usual advice has an EV for. Where the Monte Carlo decides they are its scenarios, in one
    // fixed order, so the workers' parts of a flop (input.policyShare) and the final pass (input.policyParts) walk the same
    // lines.
    const policyMenu = (r) => {
      const m = [], add = (x) => { if (x && isFinite(x.amount) && !m.some((y) => y.kind === x.kind && Math.abs(y.amount - x.amount) < 1e-6)) m.push({ kind: x.kind, amount: x.amount, label: x.label, sizeLabel: x.sizeLabel || '' }); };
      if (!r || r.scenarios.every((x) => r.ranked.includes(x))) scenarios.forEach(add); else r.ranked.forEach(add);
      if (r) add(r.best);
      return m;
    };
    const policyPart = () => (PLC && input.policyShare ? policyRun(policyMenu(null), { share: input.policyShare }).part || null : null);
    let policyDone = null, limpDone = null;
    function result() {
      const r = usualResult();
      if (!PLC) return r;
      const was = r.best, menu = policyMenu(r), bigs = policyBig(input, PLC, menu, was), asked = menu.concat(bigs.filter((o) => !menu.includes(o)));
      let q = policyDone || (policyDone = policyRun(asked, { parts: input.policyParts })), cfg = PLC;
      // Where the policy stays out, with one friend left (`lone`) or in the big blind over several limps (`many`, big.option):
      // only whether a bigger first raise replaces the usual one.
      const one = !street && opps.length === 1 && bigs.length ? policyOne(PLC, toCall) : null, out0 = q.why, alone = (!!one && out0 === 'lone') || (bigs.length > 0 && !!PLC.big.option && out0 === 'many');
      if (alone) { q = policyRun(asked, { alone: true }); cfg = Object.assign({}, PLC, { w0: 0 }); }
      // First in with several friends to act, where the usual advice folds: just calling the big blind (FRIEND_POLICY.limp).
      const lim = q.why === 'many' ? policyLimp(input, PLC, was) : null;
      if (lim) {
        const l = limpDone || (limpDone = policyRun([was, lim], { alone: true })), c = l.why ? null : l.acts.find((a) => a.kind === 'call');
        if (!c || !(c.ev >= PLC.limp * bigBlind)) return Object.assign(r, { policy: Object.assign({ used: false, why: 'many' }, c ? { limp: Math.round(c.ev * 1000) / 1000 } : {}) });
        q = l; cfg = Object.assign({}, PLC, { w0: 1, margin0: 0 });
      }
      if (q.why) return Object.assign(r, { policy: { used: false, why: q.why } });
      const w = policyWeight(cfg, opps.length, street), like = (a) => (y) => y.kind === a.kind && Math.abs(y.amount - a.amount) < 1e-6;
      const all = q.acts.map((a) => {
        const x = menu.find(like(a)) || bigs.find(like(a)) || lim, u = r.ranked.find(like(a)), ue = u && isFinite(u.ev) ? u.ev : null;
        return { kind: a.kind, amount: a.amount, label: x.label, sizeLabel: x.sizeLabel, big: bigs.includes(x), ev: ue == null ? (w >= 1 && !bigs.includes(x) ? a.ev : null) : w * a.ev + (1 - w) * ue, se: 0, foldP: a.foldP, foldPct: a.foldP || 0, policyEv: a.ev, usualEv: ue };
      });
      let acts = all.filter((a) => a.ev != null);
      const eqUsual = r.equity ? r.equity.share : null, eqLow = eqUsual == null ? q.eq : Math.min(q.eq, eqUsual);
      let pick = policyPick(acts, was, eqLow, street, cfg, toCall, opps.length, bigBlind), stepped = null;
      // The policy alone between a bet and a check, a raise and a call (FRIEND_POLICY.step), or with it off what it would change on the flop.
      if (opps.length === 1 && street && pick.best && w < 1) {
        const x = cfg.step && cfg.step[street], on = x != null, x2 = on ? +x : street === 3 ? 1 : null;
        if (x2 != null) {
          const to = policyStepPick(acts, pick, was, eqLow, street, cfg, toCall, 1, bigBlind, x2, (list, o) => { const t = allInTieOf(list, o); return ((t && t.safe) || o).kind === 'fold'; }), alt = to.pick;
          if (alt !== pick) stepped = { kind: alt.best.kind, amount: alt.best.amount, mix: [pick.best.kind, pick.best.amount], by: alt.best.policyEv - pick.best.policyEv, on };
          if (on) { acts = to.acts; pick = alt; }
        }
      }
      if (!pick.best) return Object.assign(r, { policy: { used: false, why: 'options' } });
      // A first raise beyond the usual menu (FRIEND_POLICY.big) in place of the pick.
      const vote = policyVote(acts, was, eqLow, street, cfg, toCall, opps.length, bigBlind, pick.best, inPosition, pot, !!(q.modes && q.modes.cont)), say = cfg.vote && cfg.vote[street], voted = !!(vote && say && (say === true || say === (toCall > 0 ? 'call' : 'check')));
      let best = voted ? vote.act : pick.best, grown = null;
      if (bigs.length && (best.kind === 'bet' || best.kind === 'raise') && !(eqLow < Math.max(policyGuard(PLC, 0, opps.length), one ? one.eq || 0 : 0))) {
        const c = all.filter((a) => a.big && a.amount > 1.03 * best.amount).sort((a, b) => b.policyEv - a.policyEv)[0], over = one ? one.over : PLC.big.over;
        if (c && (over == null || c.policyEv - best.policyEv >= Math.max(over * bigBlind, 1e-9))) { c.ev = best.ev + c.policyEv - best.policyEv; grown = best; best = c; }
      }
      if (alone && !grown) return Object.assign(r, { policy: { used: false, why: out0 } });
      const rest = lim ? r.ranked.filter((o) => !acts.some(like(o))).map((o) => ({ kind: o.kind, amount: o.amount, label: o.label, sizeLabel: o.sizeLabel, ev: o.ev, se: 0, foldPct: o.foldPct || 0 })) : [], ranked = [best].concat(acts.filter((a) => a !== best).concat(rest).sort((a, b) => b.ev - a.ev));
      const runnerUp = ranked.find((a) => a.kind !== best.kind) || ranked[1] || null, mine = all.find(like(was)), r3 = (v) => (v == null ? null : Math.round(v * 1000) / 1000);
      const out = finish(ranked, best, runnerUp, runnerUp ? best.ev - runnerUp.ev : Infinity, false, null);
      const bins = street ? fpBins(board, strengths[street]) : null, bare = (w) => { let a = 0, z = 0; for (let k = 0; k < NUM_COMBOS; k++) if (w[k] > 0 && bins[k] !== 65535) { z += w[k]; if (!(bins[k] & 1)) a += w[k]; } return z > 0 ? a / z : null; };
      const call = acts.find((a) => a.kind === 'call' || a.kind === 'check'), need = toCall > 0 && street < 5 && call && call.ev < 0 && q.eq > 0 ? toCall / q.eq - potWin - toCall : 0;
      return Object.assign(out, {
        equity: { share: clamp(q.eq, 0, 1), win: clamp(q.eq, 0, 1), tie: 0 }, impliedOddsNeeded: need > 0 && need < stack ? need : null,
        solver: { kind: 'policy', field: opps.length > 1 ? opps.length : 0, ms: q.ms, nodes: q.nodes },
        // Their likely hands, and how often a bettor has no pair of his own or better, from the policy's ranges.
        opponents: out.opponents.map((o, i) => { const g = q.R.opps.find((x) => x.j === i); return Object.assign(o, { grid: opps[i].pending && !street ? o.grid : rangeGrid(g.w), heroVs: opps.length === 1 ? q.eq : o.heroVs, bluffChance: o.bluffChance == null || !bins ? null : bare(g.w) }); }),
        policy: {
          used: true, w, guard: pick.guard ? { kind: pick.guard.kind, amount: pick.guard.amount, ev: pick.guard.ev } : null,
          main: { kind: was.kind, amount: was.amount, label: was.label, ev: mine ? mine.policyEv : null, was: was.ev, eq: eqUsual },
          acts: all.map((a) => [a.kind, r3(a.amount), r3(a.policyEv), r3(a.usualEv), r3(a.foldP)]),
          ...(q.modes ? { modes: q.modes } : {}),
          ...(q.seat ? { seat: q.seat } : {}),
          ...(grown ? { big: { kind: grown.kind, amount: grown.amount, by: r3(best.policyEv - grown.policyEv) } } : {}),
          ...(lim ? { limp: r3(best.policyEv) } : {}),
          // Where the policy alone would call or check behind and the mix bets or raises (flop), or would call and the mix folds
          // (river): that choice, what the mix picks and how much more the policy puts it at; on: it was the advice
          // (FRIEND_POLICY.vote).
          ...(stepped ? { step: Object.assign(stepped, { by: r3(stepped.by) }) } : {}),
          ...(vote ? { vote: { kind: vote.act.kind, amount: vote.act.amount, mix: [pick.best.kind, pick.best.amount], by: r3(vote.act.policyEv - pick.best.policyEv), on: voted, ...(vote.more ? { more: true } : {}) } } : {}),
        },
      });
    }

    function usualResult() {
      for (const sc of scenarios) {
        if (sc.kind === 'fold') { sc.ev = sc.evRead = sc.evWorst = 0; sc.se = 0; continue; }
        const n = Math.max(1, sc.n);
        // Re-raised deals: call the re-raise if that beats folding over them.
        const rrFold = -sc.amount * sc.rrN;
        sc.callsReraise = sc.rrN > 0 ? sc.rrCall > rrFold : null;
        const rrSum = sc.callsReraise ? sc.rrCall : rrFold, rrSq = sc.callsReraise ? sc.rrCallSq : sc.amount * sc.amount * sc.rrN;
        sc.evRead = (sc.gainSum + rrSum) / n;
        sc.se = Math.sqrt(Math.max(0, (sc.gainSq + rrSq) / n - sc.evRead * sc.evRead) / n);
        // Hold up against opponents who play differently from the read: blend in the worst
        // version, more so when the read is thin.
        sc.evWorst = sc.evRead;
        if (lookahead) {
          for (let v = 1; v < VARIANTS.length; v++) {
            const rv = sc.callsReraise ? sc.rrVarCall[v] : -sc.amount * sc.rrVarN[v];
            sc.evWorst = Math.min(sc.evWorst, (sc.varSum[v] + rv) / n);
          }
        }
        sc.ev = (1 - robustWeight) * sc.evRead + robustWeight * sc.evWorst;
        sc.foldPct = sc.foldAll / n;
        sc.reraisedPct = sc.reraised / n;
        sc.lookedPct = sc.looked / n;
        sc.equityWhenCalled = sc.showdowns ? sc.shareSum / sc.showdowns : null;
      }
      const ranked = scenarios.slice().sort((a, b) => b.ev - a.ev);
      const aggressive = (sc) => sc.kind === 'bet' || sc.kind === 'raise' || (sc.kind === 'allin' && sc.amount > toCall);
      // input.mwRaiseEq (simulator option, off by default): no raise against a bet after the flop with two or more
      // opponents in when hero's showdown share against them is under this. The raises go to the end of the list.
      raiseGated = mwRaiseGate();
      if (raiseGated) ranked.sort((a, b) => (aggressive(a) ? 1 : 0) - (aggressive(b) ? 1 : 0));
      let best = ranked[0];
      if (aggressive(best)) {
        const tol = Math.max(0.02 * (pot + toCall), 1.5 * best.se, 0.1 * bigBlind);
        const near = ranked.filter((sc) => aggressive(sc) && best.ev - sc.ev <= tol);
        best = near.sort((a, b) => a.amount - b.amount)[0];
      }
      let runnerUp = raiseGated
        ? ranked.find((sc) => !aggressive(sc) && sc.kind !== best.kind)
        : ranked.find((sc) => aggressive(sc) !== aggressive(best) || (!aggressive(best) && sc.kind !== best.kind));
      const passive = scenarios.find((s) => s.kind === 'check' || s.kind === 'call');
      const base = scenarios.find((s) => s.kind !== 'fold');
      const margin = runnerUp ? best.ev - runnerUp.ev : Infinity;
      const closeThreshold = Math.max(0.03 * (pot + toCall), 2 * best.se, 0.25 * bigBlind);
      const close = margin < closeThreshold;

      // Close spots: play a mix, so friends' helpers can't learn a fixed pattern. The better
      // option gets 50-100% depending on its edge, and the seed picks which one to show.
      let mix = null;
      if (solved) { acShownCheck(); return solvedResult(); }
      if (close && runnerUp && input.mix !== false) {
        const fb = Math.round((0.5 + 0.5 * clamp(margin / closeThreshold, 0, 1)) * 20) / 20;
        mix = [{ kind: best.kind, amount: best.amount, label: best.label, freq: fb },
          { kind: runnerUp.kind, amount: runnerUp.amount, label: runnerUp.label, freq: 1 - fb }];
        if (mulberry32((seed ^ 0x2545f491) >>> 0)() >= fb) { const b = best; best = runnerUp; runnerUp = b; }
      }

      return finish(ranked, best, runnerUp, margin, close, mix);
    }

    // Near-tie all-ins (input.allinTie, on since v1.8.25: ALLIN_TIE_BB; false turns it off, a number = that many big
    // blinds): when the pick is all-in and an option that isn't comes within the margin, that one (`safe`) is played. null where
    // the pick isn't all-in.
    function allInTieOf(ranked, best) {
      const tieBB = input.allinTie === false ? 0 : typeof input.allinTie === 'number' ? input.allinTie : ALLIN_TIE_BB;
      const tieLeft = input.allinTieLeft === false ? 0 : typeof input.allinTieLeft === 'number' ? +input.allinTieLeft : ALLIN_TIE_LEFT;
      if (!(tieBB > 0 && best && isAllInOption(best))) return null;
      const near = ranked.filter((o) => o && o !== best && o.ev != null && isFinite(o.ev) && !isAllInOption(o) && o.ev >= best.ev - tieBB * bigBlind)
        .sort((a, b) => b.ev - a.ev);
      const small = input.allinTieRisk !== false && allInRisk(best) < tieBB * bigBlind - 1e-9;
      return { near, small, safe: small ? null : near.find((o) => !(tieLeft > 0 && leavesLittle(o, tieLeft))) || null };
    }

    // An option that ends hero's betting: hero's whole stack goes in, or every opponent left is all-in once they match it
    // (a call of an all-in, or a bet that covers them all).
    function isAllInOption(o) {
      if (!o || o.kind === 'fold' || o.kind === 'check') return false;
      if (o.kind === 'allin' || o.amount >= stack - 1e-9) return true;
      const hb = +input.heroBet || 0;
      return input.opponents.length > 0 && input.opponents.every((x) => x.stack != null && isFinite(+x.stack) && hb + o.amount - (+x.bet || 0) >= +x.stack - 1e-9);
    }

    // The chips an all-in option can lose: what it adds, up to what the deepest player still in can match.
    function allInRisk(o) {
      const hb = +input.heroBet || 0;
      let cover = -Infinity;
      for (const x of input.opponents) {
        if (x.stack == null || !isFinite(+x.stack)) return +o.amount || 0;
        cover = Math.max(cover, (+x.bet || 0) + +x.stack);
      }
      return Math.max(0, Math.min(+o.amount || 0, cover - hb));
    }

    // A call, bet or raise that leaves under `share` of the pot it makes behind, once the deepest player still in calls it.
    function leavesLittle(o, share) {
      if (!o || (o.kind !== 'bet' && o.kind !== 'raise' && o.kind !== 'call')) return false;
      const hb = +input.heroBet || 0, to = hb + o.amount;
      let cover = 0, called = 0;
      for (const x of input.opponents) {
        if (x.stack == null || !isFinite(+x.stack)) return false;
        const tot = (+x.bet || 0) + +x.stack;
        if (tot > cover) { cover = tot; called = o.kind === 'call' ? 0 : Math.max(0, Math.min(to, tot) - (+x.bet || 0)); }
      }
      const left = Math.min(hb + stack, cover) - to;
      return left < share * ((+input.pot || 0) + o.amount + called);
    }

    let raiseGated = false;
    function mwRaiseGate() {
      if (input.mwRaiseEq == null || street < 3 || toCall <= 0 || opps.length < 2) return false;
      const base = scenarios.find((s) => s.kind !== 'fold');
      const share = base && base.showdowns ? base.shareSum / base.showdowns : 1;
      return share < +input.mwRaiseEq;
    }

    // AFTER_CALL_TREE.shown (heads-up): a turn solve that used the after-call tree, with the equity the advice shows (the
    // Monte Carlo's share, as finish() reports it) under the guard, is replaced by the solve without it (main's solve). In
    // the computer's and phone's final pass (solves merged from the workers) it gets input.turnRedoMs.
    let acShown = null;
    function acShownCheck() {
      const AC = afterCallTreeOf(input);
      // The player's offset for the result where the workers did the solve (the computer's and phone's final pass).
      if (AC && AC.own && !acOwnUse && solved && solved.kind === 'turn' && opps.length === 1 && street === 4) acHU(input.opponents[0]);
      if (!AC || !AC.shown || !(AC.guard > 0) || !solved || solved.kind !== 'turn' || !solved.ac || opps.length !== 1 || street !== 4) return;
      const base = scenarios.find((s) => s.kind !== 'fold');
      const share = base && base.showdowns ? base.shareSum / base.showdowns : 1;
      if (share >= (AC.shownGuard != null ? AC.shownGuard : AC.guard)) return;
      const cfg = Object.assign(huTurnCfg(), { afterCall: null });
      if (input.turnRedoMs > 0) { cfg.timeMs = input.turnRedoMs; if (!cfg.iterations) cfg.iterations = 20000; }
      const ts = turnSolve(cfg);
      if (ts) { solved = Object.assign(ts, { kind: 'turn' }); acShown = { share: Math.round(share * 1000) / 1000 }; }
    }

    // Advice from the river solve: its frequencies and EVs for hero's real hand.
    function solvedResult() {
      const name = { fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise' };
      let solvedActs = solved.actions;
      if (raiseGated) {
        // The gate (input.mwRaiseEq): the solve's raise share goes to the other actions in proportion, or all to the
        // best of them by EV if the solve only raised.
        const isRaise = (a) => a.kind === 'raise' || (a.kind === 'allin' && a.amount > toCall + 1e-9);
        const rest = solvedActs.filter((a) => !isRaise(a));
        const keep = rest.reduce((x, a) => x + a.freq, 0);
        if (rest.length) {
          const top = rest.reduce((m, a) => (a.ev > m.ev ? a : m), rest[0]);
          solvedActs = solvedActs.map((a) => Object.assign({}, a, { freq: isRaise(a) ? 0 : keep > 1e-9 ? a.freq / keep : a === top ? 1 : 0 }));
        }
      }
      // A multiway solve plays to what the shortest stack can match (multiwayStack), so its all-in can be less than hero's
      // stack: at the table that is a call, a bet of that size (at least the big blind), or a raise of it (at least a
      // min-raise, 2x the call).
      const atTable = (a) => {
        if (a.kind !== 'allin' || !(a.amount < stack - 1e-9)) return a;
        if (a.amount <= toCall + 1e-9) return Object.assign({}, a, { kind: 'call', amount: Math.min(toCall, stack) });
        const amount = Math.min(stack, Math.max(a.amount, toCall > 0 ? 2 * toCall : bigBlind));
        if (toCall <= 0) return Object.assign({}, a, { kind: amount >= stack - 1e-9 ? 'allin' : 'bet', amount });
        return Object.assign({}, a, { kind: amount >= stack - 1e-9 ? 'allin' : 'raise', amount });
      };
      const acts = solvedActs.map(atTable).map((a) => ({
        kind: a.kind, amount: a.amount, ev: a.ev, se: 0, freq: a.freq, foldP: a.foldP,
        label: a.label || (a.kind === 'allin' ? (a.amount <= toCall + 1e-9 ? 'Call all-in' : 'All-in') : name[a.kind]),
        sizeLabel: a.sizeLabel != null ? a.sizeLabel : a.frac && a.kind !== 'allin'
          ? (a.kind === 'raise' ? (a.frac < 0.8 ? 'small raise' : a.frac > 1.25 ? 'big raise' : 'pot-size raise') : Math.round(a.frac * 100) + '% pot') : '',
      }));
      const ranked = acts.slice().sort((a, b) => b.freq - a.freq || b.ev - a.ev);
      let best = ranked[0];
      const played = ranked.filter((a) => a.freq >= 0.1);
      const mix = played.length >= 2 ? played.map((a) => ({ kind: a.kind, amount: a.amount, label: a.label, freq: Math.round(a.freq * 20) / 20 })) : null;
      if (mix && input.mix !== false) {
        let u = mulberry32((seed ^ 0x2545f491) >>> 0)() * played.reduce((x, a) => x + a.freq, 0);
        best = played.find((a) => (u -= a.freq) <= 0) || played[0];
      }
      const runnerUp = ranked.find((a) => a !== best) || null;
      return finish(ranked, best, runnerUp, runnerUp ? best.ev - runnerUp.ev : Infinity, !!mix, mix);
    }

    function finish(ranked, best, runnerUp, margin, close, mix) {
      const bpOut = blueprintBlend(ranked, best);
      if (bpOut && bpOut.used) ({ ranked, best, runnerUp, margin, close, mix } = bpOut);
      let allinTie = null, allinTieKept = null;
      const tie = allInTieOf(ranked, best);
      if (tie) {
        const { near, small, safe } = tie;
        if (safe) {
          allinTie = { kind: best.kind, amount: best.amount, label: best.label, ev: best.ev, by: best.ev - safe.ev };
          runnerUp = best; best = safe; margin = best.ev - runnerUp.ev; close = true; mix = null;
        } else if (near.length) allinTieKept = Object.assign({ kind: near[0].kind, amount: near[0].amount, label: near[0].label, ev: near[0].ev }, small ? { small: true } : {});
      }
      // Small-edge re-raises over one friend's raise (PF_RERAISE_EDGE): the call instead, in the pick and in a mix.
      let reraiseCut = null;
      const edge = input.pfReraiseEdge === false ? 0 : (typeof input.pfReraiseEdge === 'number' ? input.pfReraiseEdge : PF_RERAISE_EDGE) * bigBlind;
      if (edge > 0 && firstReraise(input)) {
        const call = ranked.find((o) => o.kind === 'call'), thin = (o) => { const x = o.kind === 'raise' && call && ranked.find((y) => y.kind === 'raise' && Math.abs(y.amount - o.amount) < 1e-9); return !!x && x.ev - call.ev < edge; };
        if (mix && mix.some(thin)) {
          const n = mix.filter(thin).reduce((a, o) => a + o.freq, 0), rest = mix.filter((o) => !thin(o)), c = rest.find((o) => o.kind === 'call');
          mix = c ? rest.map((o) => (o === c ? Object.assign({}, o, { freq: o.freq + n }) : o)) : rest.concat({ kind: 'call', amount: call.amount, label: call.label, freq: n });
          if (mix.length < 2) mix = null;
        }
        if (thin(best)) {
          reraiseCut = { kind: best.kind, amount: best.amount, label: best.label, ev: best.ev, by: best.ev - call.ev };
          runnerUp = best; best = call; margin = best.ev - runnerUp.ev; close = true;
        }
      }
      // The big open against a tagged friend at a table of two (PF_OPEN_CAP): the biggest smaller raise instead, in the pick and in a mix.
      let openCut = null;
      const cap = openCapOf(input), chance = scenarios.find((o) => o.kind !== 'fold');
      if (cap && chance && chance.showdowns && chance.shareSum / chance.showdowns < cap.under) {
        const big = (o) => o.kind === 'raise' && (+input.heroBet || 0) + o.amount >= (cap.to - 0.05) * bigBlind;
        let small = ranked.filter((o) => o.kind === 'raise' && !big(o)).sort((x, y) => y.amount - x.amount)[0];
        // The list of options follows the pick and the mix (freq: how often each is played): the smaller raise takes the big one's share and its place. No EV moves.
        const often = small && (big(best) || (mix && mix.some(big))) ? ranked.filter(big).reduce((x, o) => x + (o.freq || 0), 0) : 0;
        if (often > 0) {
          const old = small, from = ranked.findIndex(big), at = (o) => (o && ranked.find((q) => q.kind === o.kind && q.amount === o.amount)) || o;
          ranked = ranked.map((o) => (big(o) ? Object.assign({}, o, { freq: 0 }) : o === old ? Object.assign({}, o, { freq: (o.freq || 0) + often }) : o));
          small = at(small);
          if (ranked.indexOf(small) > from) { ranked = ranked.filter((o) => o !== small); ranked.splice(from, 0, small); }
          best = at(best); runnerUp = at(runnerUp);
        }
        if (small && mix && mix.some(big)) {
          const n = mix.filter(big).reduce((x, o) => x + o.freq, 0), rest = mix.filter((o) => !big(o)), same = (o) => o.kind === 'raise' && Math.abs(o.amount - small.amount) < 1e-9;
          mix = rest.some(same) ? rest.map((o) => (same(o) ? Object.assign({}, o, { freq: o.freq + n }) : o)) : rest.concat({ kind: 'raise', amount: small.amount, label: small.label, freq: n });
          if (mix.length < 2) mix = null;
        }
        if (small && big(best)) {
          openCut = { kind: best.kind, amount: best.amount, label: best.label, ev: best.ev, by: best.ev - small.ev };
          runnerUp = best; best = small; margin = best.ev - runnerUp.ev; close = true;
        }
      }
      const passive = scenarios.find((s) => s.kind === 'check' || s.kind === 'call');
      const base = scenarios.find((s) => s.kind !== 'fold');
      const equity = base ? {
        share: base.showdowns ? base.shareSum / base.showdowns : 1,
        win: base.showdowns ? base.wins / base.showdowns : 1,
        tie: base.showdowns ? base.ties / base.showdowns : 0,
      } : null;
      const potOdds = toCall > 0 ? toCall / (potWin + toCall) : 0;
      const heroInfo = describeHero(hero, board);

      let impliedOddsNeeded = null;
      if (toCall > 0 && equity && street > 0 && street < 5 && passive && passive.ev < 0 && equity.share > 0) {
        const need = toCall / equity.share - potWin - toCall;
        if (need > 0 && need < stack) impliedOddsNeeded = need;
      }

      return {
        street, streetName, pot, potWin, toCall, stack, bigBlind, realize, inPosition, lookahead,
        scenarios, ranked, best, runnerUp, margin, close, mix, robustWeight, allinTie, allinTieKept,
        credibility, blueprint: bpOut ? bpOut.info : null,
        // Side pot after the flop (SIDE_POT_HU): how many opponents are all-in and how many can still act; and whether the
        // Monte Carlo's river bets met the made-hand floor (mcRiverMade). Null / false otherwise.
        sidePot: SPHU && nAble < input.opponents.length ? { allin: input.opponents.length - nAble, able: nAble } : null,
        mcRiverFloor: mcRiverMade,
        markMode: MM ? Object.assign({ parts: MM.on.slice() }, Object.keys(markUse).length ? { used: Object.assign({}, markUse) } : {}) : null,
        // Tada mode only when the tag is on (absent otherwise, so results without it are byte for byte as before).
        ...(TM ? { tadaMode: Object.assign({ parts: TM.on.slice() }, Object.keys(tadaUse).length ? { used: Object.assign({}, tadaUse) } : {}) } : {}),
        // RIVER_VALUE where it applied (absent otherwise, so results with it off are byte for byte as before).
        ...(rvUse ? { riverValue: rvUse } : {}),
        ...(rlnUse ? { riverLine: rlnUse } : {}),
        ...(reraiseCut ? { reraiseCut } : {}),
        ...(openCut ? { openCut } : {}),
        ...(rclUse ? { checkLine: rclUse } : {}),
        ...(acShown ? { afterCallShown: acShown } : {}),
        ...(acOwnUse ? { afterCallOwn: acOwnUse } : {}),
        heroPot: hpt ? { tilt: hpt.tilt, n: hpLearned ? hpLearned.n : 0, ramp: Math.round(heroPotRamp * 100) / 100, own: opps.map((o) => o.stats.heroPotOwn || null) } : null,
        solver: solved ? { kind: solved.kind || 'river', iterations: solved.iterations, runs: solved.runs || 1, exploitWeight: opps[0].stats.exploitWeight, field: solved.field || solved.multiway || 0 } : null,
        equity, potOdds, hero: heroInfo, impliedOddsNeeded,
        iterations: done,
        opponents: opps.map((o, i) => ({
          name: o.name, stats: o.stats, type: o.type, pending: o.pending, aggressor: o.aggressor,
          profile: MM && input.opponents[i].profile === 'mark' ? 'mark' : TM && input.opponents[i].profile === 'tada' ? 'tada' : undefined,
          grid: o.grid,
          summary: readSummary(o.stats),
          bluffChance: bluffChance(o),
          heroVs: base && base.vsCount[i] ? (base.vsWins[i] + base.vsTies[i] / 2) / base.vsCount[i] : null,
          foldToBest: best && best.n ? best.oppFolds[i] / best.n : null,
        })),
      };
    }

    // Parallel runs: workers return their Monte Carlo tallies with partial(), and one final
    // analysis with input.merge adds them up (and runs the solvers) instead of sampling itself.
    const ACC = ['n', 'gainSum', 'gainSq', 'foldAll', 'showdowns', 'shareSum', 'wins', 'ties', 'reraised', 'looked', 'rrN', 'rrCall', 'rrCallSq'];
    const ARR = ['vsWins', 'vsTies', 'vsCount', 'oppFolds', 'varSum', 'rrVarN', 'rrVarCall'];
    function partial() {
      return scenarios.map((sc) => {
        const o = { kind: sc.kind, amount: sc.amount };
        for (const k of ACC) o[k] = sc[k] || 0;
        for (const k of ARR) o[k] = sc[k] ? Array.from(sc[k]) : [];
        return o;
      });
    }
    if (Array.isArray(input.merge)) {
      for (const part of input.merge) {
        for (const ps of part) {
          const sc = scenarios.find((x) => x.kind === ps.kind && Math.abs(x.amount - ps.amount) < 1e-9);
          if (!sc || sc.kind === 'fold') continue;
          for (const k of ACC) sc[k] += ps[k] || 0;
          for (const k of ARR) if (sc[k]) for (let i = 0; i < sc[k].length && i < ps[k].length; i++) sc[k][i] += ps[k][i];
        }
        done += part.length ? Math.max(...part.map((x) => x.n || 0)) : 0;
      }
      target = 0;
    }

    const solvedOut = () => (solved ? Object.assign({ kind: solved.kind, iterations: solved.iterations, field: solved.field || solved.multiway || 0, actions: solved.actions.map((a) => Object.assign({}, a)) }, solved.ac ? { ac: true } : {}) : null);
    // The result under other friend policy settings, on the usual advice already worked out (simulator only: agents.js, two versions
    // that differ in nothing else).
    const again = (policy) => { const keep = [PLC, policyDone, limpDone]; PLC = policyOf(Object.assign({}, input, { policy })); policyDone = limpDone = null; try { return result(); } finally { [PLC, policyDone, limpDone] = keep; } };
    return { step, result, again, partial, solvedOut, policyPart, target, scenarios };
  }

  // Average the solves of several workers (same spot, different random river cards).
  function mergeSolved(list) {
    const got = (list || []).filter((x) => x && x.actions && x.actions.length);
    if (!got.length) return null;
    const acts = got[0].actions.map((a) => Object.assign({}, a, { freq: 0, ev: 0 }));
    let n = 0, its = 0;
    for (const g of got) {
      if (g.actions.length !== acts.length || g.actions.some((a, j) => a.kind !== acts[j].kind || Math.abs(a.amount - acts[j].amount) > 1e-9)) continue;
      g.actions.forEach((a, j) => { acts[j].freq += a.freq; acts[j].ev += a.ev; });
      n++; its += g.iterations || 0;
    }
    acts.forEach((a) => { a.freq /= n; a.ev /= n; });
    return Object.assign({ kind: got[0].kind, iterations: its, runs: n, field: got[0].field || got[0].multiway || 0, actions: acts }, got.some((g) => g.ac) ? { ac: true } : {});
  }

  // Which solver will decide this spot (keep in step with createAnalysis): 'preflop', 'flop' and
  // 'turn' (computer mode only), 'river' or null (Monte Carlo). The offscreen pool uses it to size
  // the Monte Carlo, which only feeds the equity readout when a solver decides.
  function solvableSpot(input) {
    const street = (input.board || []).length, opps = input.opponents || [], n = opps.length;
    if (!n || (input.stack != null && !(input.stack > 0))) return null;
    if (street === 0) {
      const bb = input.bigBlind > 0 ? +input.bigBlind : 1, toCall = +input.toCall || 0;
      const allPending = opps.every((o) => ((o.actions && o.actions.pre) || 'pending') === 'pending');
      if (input.preflopSolver === false) return null;
      return n === 1 || (n <= 8 && ((allPending && toCall > 0 && toCall <= bb + 1e-9) || input.preflopMultiway !== false)) ? 'preflop' : null;
    }
    const stack = input.stack > 0 ? +input.stack : Infinity;
    if (street === 3) {
      if (input.flopSolver !== true) return null;
      return n === 1 || (n <= 4 && multiwayStack(input, stack, 3) != null) ? 'flop' : null;
    }
    if (street === 4) return n === 1 || (n <= 4 && multiwayStack(input, stack, 4) != null) ? 'turn' : null;
    if (street === 5) return n === 1 || (n <= 5 && multiwayStack(input, stack, 5) != null) ? 'river' : null;
    return null;
  }

  // Blueprint strategies (src/blueprint.js) by number of players dealt in, set by whoever loads
  // them (computer mode). setBlueprint(null) clears them.
  const BLUEPRINTS = {};
  function setBlueprint(bp) {
    if (!bp) { for (const k of Object.keys(BLUEPRINTS)) delete BLUEPRINTS[k]; return; }
    for (const b of [].concat(bp)) BLUEPRINTS[b.players] = b;
  }

  // Chips opponents have put in beyond the most hero can match (hero's chips in plus `stack`):
  // a short hero facing a bigger bet can't win that part.
  function uncalledChips(input, stack) {
    if (input.heroCommitted == null || !isFinite(stack)) return 0;
    const heroMax = +input.heroCommitted + stack;
    let x = 0;
    for (const o of input.opponents || []) if (o.committed != null && o.committed > heroMax + 1e-9) x += o.committed - heroMax;
    return x;
  }
  // Side pots matter when someone has fewer chips than hero in total (in the pot plus behind:
  // a player who just bet is not short), or hero is shorter than a bet it faces.
  function hasSidePots(input, stack) {
    const opps = input.opponents || [];
    if (input.heroCommitted == null || !opps.every((o) => o.committed != null)) return false;
    const heroTotal = +input.heroCommitted + stack;
    return opps.some((o) => o.stack != null && +o.committed + o.stack < heroTotal - 1e-9) || uncalledChips(input, stack) > 0;
  }

  // The multiway solvers and the multiway lookahead treat every player as able to match every
  // bet. With side pots that is still close when hero can match the bets it faces and every
  // player with fewer chips in total (in the pot plus behind) than hero has at least k pots
  // behind (river 1, turn 2, flop 3), so the lines played rarely put anyone all-in. The stack to
  // use is then capped at what the shortest of them can match. null when side pots matter; the
  // Monte Carlo models them at showdown (sidePotWin). Before this, any opponent with fewer chips
  // behind blocked the multiway solves, including one who had just bet: in Marwin's 5-6 handed
  // log that was every multiway turn and river.
  function multiwayStack(input, stack, street) {
    if (!hasSidePots(input, stack)) return stack;
    if (uncalledChips(input, stack) > 0) return null;
    const heroTotal = +input.heroCommitted + stack;
    let shortTotal = Infinity, shortBehind = Infinity;
    for (const o of input.opponents || []) {
      if (o.stack == null) continue;
      const total = +o.committed + o.stack;
      if (total < heroTotal - 1e-9) { shortTotal = Math.min(shortTotal, total); shortBehind = Math.min(shortBehind, o.stack); }
    }
    if (!isFinite(shortTotal)) return stack;
    const k = street >= 5 ? 1 : street === 4 ? 2 : 3;
    const bb = input.bigBlind > 0 ? +input.bigBlind : 1;
    if (!(shortBehind >= k * Math.max(+input.pot || 0, bb))) return null;
    return Math.min(stack, shortTotal - +input.heroCommitted);
  }

  function roundChips(x, bb) {
    const unit = bb >= 1 ? Math.max(1, Math.round(bb / 2)) : bb / 2;
    return Math.max(unit, Math.round(x / unit) * unit);
  }

  function analyzeSync(input) {
    const a = createAnalysis(input);
    while (a.step(5000) < 1);
    return input.partial ? Object.assign({ partial: a.partial(), solved: a.solvedOut() }, input.policyShare ? { policy: a.policyPart() } : {}) : a.result();
  }

  /*
   * ---- Friend policy (FRIEND_POLICY, on since v1.9.0; input.policy: false is the old advice, an object replaces fields) ----
   *
   * One model of how a friend plays each hand he can hold: P(action | his two cards, the public situation, his own read).
   * The same model leaves his range after what he has done and says what every hand in it does next. Before, the two were
   * separate: past calls were read with 45% noise (rangeNoise) while the answers to hero's next bet came from a sharp cut
   * at the read's fold rate, so the callers were always the top of the range; 28% of 560 shown river callers sat below the
   * bottom tenth of the callers it predicted.
   *
   * The model: a logistic step for each choice (continue, raise, bet, and the size's class), its strength slope moving
   * with the price in big blinds, the street, who bet the street before, how many are in and the player's own reads
   * (computeStats), fitted by maximum likelihood on every hand of the logs from the deal (hidden hands summed out).
   * The player's own newest decisions move each step by a log-odds offset (FP_OWN).
   *
   * Hero's best play against it needs no equilibrium: a friend's play depends on his own cards and the public state only,
   * so hero's EV is an exact walk over the public tree (policySolve), each friend's range carried as weights over hands.
   * Against several friends that walk would take far too long: fpWalk works the same values out card by card, on a spread
   * of cards, against a clock.
   * Notes, numbers and what it was decided on: CLAUDE.md, Friend policy.
   */
  // Coefficients (fitted on all logs to 15 Dec; scripts in audit-2026-12-22/policy/). f: features, t: a row per feature
  // over the hand columns. After the flop: 1, hats of S (share of all hands beaten) at KN, 10 x Q (mean chance to
  // improve), S - 0.5, no pair of its own. Before: 1, hats of the starting hand's place Sp at KP, seven shape flags.
  const FP_PARAMS = {KN:[0.05,0.2,0.35,0.5,0.65,0.78,0.88,0.96],KP:[0.05,0.2,0.35,0.5,0.65,0.8,0.9,0.98],Q:[0.0,0.03433,0.06664,0.10996,0.17232,0.28671],
    Sp:[0.73529,0.00452,0.01357,0.03167,0.02262,0.04072,0.07692,0.11312,0.19759,0.26697,0.3635,0.48115,0.64706,0.08296,0.7911,0.04977,0.08899,0.06787,0.05882,0.09804,0.1644,0.22474,0.31523,0.41176,0.53544,0.68024,0.10407,0.17949,0.83484,0.15535,0.13424,0.12519,0.14329,0.17345,0.25792,0.33635,0.4359,0.55958,0.72247,0.14932,0.30618,0.42986,0.86652,0.21569,0.20664,0.23379,0.24284,0.27602,0.37255,0.4721,0.58673,0.75113,0.10709,0.1825,0.3454,0.45701,0.91327,0.28507,0.30015,0.3273,0.35143,0.42383,0.51433,0.61991,0.74208,0.11916,0.18552,0.25189,0.40573,0.52036,0.94495,0.3816,0.39668,0.44495,0.49321,0.55053,0.66214,0.79789,0.18854,0.19155,0.2911,0.34238,0.49925,0.60483,0.96757,0.46305,0.5264,0.57164,0.62896,0.70437,0.82504,0.24887,0.29412,0.3092,0.38763,0.454,0.58069,0.67119,0.97511,0.59578,0.63801,0.69231,0.78431,0.85671,0.32127,0.35747,0.39065,0.40271,0.50226,0.56561,0.66817,0.75716,0.97964,0.71342,0.76923,0.84163,0.90347,0.4178,0.45098,0.48718,0.5083,0.54148,0.61086,0.68627,0.77526,0.85068,0.98416,0.81297,0.8733,0.92308,0.50528,0.54449,0.57768,0.60181,0.61388,0.65611,0.72851,0.80694,0.87934,0.9095,0.98869,0.88839,0.93514,0.60784,0.65309,0.67421,0.69834,0.73152,0.7632,0.80392,0.86275,0.89744,0.92911,0.94872,0.99321,0.95475,0.76018,0.77828,0.819,0.84766,0.83107,0.88235,0.89442,0.91704,0.94118,0.96078,0.9638,0.97134,0.99774],
    sub:{
    cont:{f:["one","turn","river","mwF","mwA","un","chk","ra","raMW","lp","lf","rdf","uF"],t:[[0.3403,-2.7218,-1.8672,-1.2678,-0.1006,-0.0705,0.9128,2.3784,2.9636,1.7442,0,-1.2537],[0.0285,0.1766,-0.3594,-0.0917,-0.5014,0.0802,0.3139,0.2435,0.1478,0.5449,0,0.2119],[0.984,-0.0491,0.0938,0.3616,-0.2307,0.0196,0.2574,-0.276,0.1514,-0.6115,0,0.1817],[-0.7398,0,0,0,0,0,0,0,0,0,0.9439,0],[-1.0641,0,0,0,0,0,0,0,0,0,-0.4166,0],[0.1425,0,0,0,0,0,0,0,0,0,0,0],[-0.1129,0,0,0,0,0,0,0,0,0,0,0],[0.0501,0,0,0,0,0,0,0,0,0,0.2189,0],[-0.4102,0,0,0,0,0,0,0,0,0,0,0],[-0.7136,0,0,0,0,0,0,0,0,0,0.2155,0],[-0.2455,0,0,0,0,0,0,0,0,0,-1.0346,0],[-0.626,0,0,0,0,0,0,0,0,0,0,0],[1.4863,0,0,0,0,0,0,0,0,0,0,0]]},
    raise:{f:["one","turn","river","mw","un","chk","ra","lp","lf","rdr","uR"],t:[[-1.6363,-0.0921,-0.0205,-0.7956,-0.898,-0.712,-0.1849,-0.1208,1.733,-0.1173,0,-0.3157],[0.1798,-0.2431,0.1118,0.0139,-0.052,-0.1501,0.2242,-0.1739,0.3291,-0.5352,0,0.2113],[0.4144,0.4119,0.2377,-0.167,-0.1094,-0.8111,-0.3155,0.4019,0.4896,0.4159,0,0.6318],[0.2633,0,0,0,0,0,0,0,0,0,0,0],[-0.1615,0,0,0,0,0,0,0,0,0,0,0],[0.3104,0,0,0,0,0,0,0,0,0,0,0],[-0.3165,0,0,0,0,0,0,0,0,0,-0.5682,0],[-0.1159,0,0,0,0,0,0,0,0,0,-0.9257,0],[-0.054,0,0,0,0,0,0,0,0,0,0,0],[1.1851,0,0,0,0,0,0,0,0,0,0,0],[1.4491,0,0,0,0,0,0,0,0,0,0,0]]},
    bet:{f:["one","turn","river","mw","last","lpot","spr","rdo","aggr*flop","lead*flop","stab*flop","aggr*turn","lead*turn","stab*turn","aggr*river","lead*river","stab*river","uO"],t:[[-0.7767,-0.8519,-0.9694,-0.7038,-0.4604,-0.0168,0.3455,0.9276,1.2113,0.8552,0,-0.8143],[0.311,0.1384,0.1046,-0.1309,-0.0036,-0.3785,-0.0592,-0.1527,0.5856,-0.4551,0,0.4195],[0.8413,-0.026,-0.0603,0.0629,-0.6316,-0.2416,-0.2124,0.3566,1.0327,-1.3209,0,0.2736],[-0.0793,0,0,0,0,0,0,0,0,0,1.0806,0],[0.0706,0,0,0,0,0,0,0,0,0,0,0],[-0.0031,0,0,0,0,0,0,0,0,0,-0.8953,0],[0.038,0,0,0,0,0,0,0,0,0,0,0],[1.117,0,0,0,0,0,0,0,0,0,0,0],[0.0323,0,0,0,0,0,0,0,0,0,-0.2658,0],[0.2141,0,0,0,0,0,0,0,0,0,-0.059,0],[0.1297,0,0,0,0,0,0,0,0,0,0.5514,0],[0.5212,0,0,0,0,0,0,0,0,0,0.2924,0],[-0.456,0,0,0,0,0,0,0,0,0,-0.738,0],[-0.6593,0,0,0,0,0,0,0,0,0,0.4385,0],[-0.1388,0,0,0,0,0,0,0,0,0,-0.5788,0],[-1.3045,0,0,0,0,0,0,0,0,0,-0.045,0],[-0.8489,0,0,0,0,0,0,0,0,0,-0.2361,0],[1.1373,0,0,0,0,0,0,0,0,0,0,0]]},
    pcont:{f:["one","first","over","sbu","cold1","bb1","limped","cold2","called2","raised2","first*rv","over*rv","sbu*rv","first*behp","over*limps","np2","cold1*lcs","bb1*lcs","limped*lcs","cold1*lcb","bb1*lcb","limped*lcb","cold2*lcb","called2*lcb","raised2*lcb","lcx","callers","odds","short","cold1*rv","bb1*rv","limped*rcc","cold2*rv","called2*rcc","raised2*rcc","myin","uPF"],t:[[0.2171,-1.5701,-1.2968,-0.8862,0.1763,0.1977,0.922,1.0686,1.5331,1.0675,1.3375,0.8321,1.0696,0,0,0],[0.2356,-0.2915,-0.3059,-0.0768,0.1437,0.2665,0.1556,0.1891,-0.0021,0.4982,0.0447,0.3839,0.1215,0,0,0],[0.4236,-0.1107,-0.1094,-0.2365,-0.1056,0.2922,0.1904,0.124,0.0968,0.3572,0.0579,0.1601,0.1599,0,0,0],[1.1531,-0.3012,0.0362,0.2893,-0.2093,0.1685,0.2772,0.0715,0.0523,0.3868,0.0331,0.0843,0.1657,0,0,0],[-0.3341,-0.3973,-0.4104,-0.2065,0.0747,0.4201,0.4996,0.0832,-0.1747,-0.3059,-0.0175,0.2,0.147,0,0,0],[0.2006,-0.282,-0.1245,-0.0554,-0.1913,-0.2687,0.4438,0.3638,0.1812,0.5355,-0.0684,0.4643,0.2841,0,0,0],[0.0895,0.3508,0.2327,0.0198,0.2598,-0.3119,-0.1616,-0.1133,-0.2465,-0.3253,-0.2544,-0.1716,-0.1247,0,0,0],[-1.0297,0.0975,0.1431,-0.0422,-0.1433,-0.1007,0.0022,-0.2925,-0.0073,-0.108,0.2714,-0.0342,-0.3309,0,0,0],[-0.9639,-0.0549,-0.0158,-0.1102,0.1824,-0.3993,-0.6636,0.1929,0.5472,-0.4781,0.1865,-0.3361,-0.0101,0,0,0],[0.3049,0.1961,-0.1043,-0.0325,0.0717,0.0246,-0.287,-0.0864,0.3193,-0.2109,0.1919,-0.485,-0.0597,0,0,0],[0.9371,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.6826,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.3593,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0187,0,0,0,0,0,0,0,0,0,0,0,0,0.5683,0,0],[0.1703,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.3093,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-1.0945,0,0,0,0,0,0,0,0,0,0,0,0,-0.1562,0,0],[-1.2466,0,0,0,0,0,0,0,0,0,0,0,0,-0.2468,0,0],[-1.449,0,0,0,0,0,0,0,0,0,0,0,0,-0.2588,0,0],[-0.7203,0,0,0,0,0,0,0,0,0,0,0,0,-0.4846,0,0],[-0.4124,0,0,0,0,0,0,0,0,0,0,0,0,-0.1173,0,0],[-1.2323,0,0,0,0,0,0,0,0,0,0,0,0,-0.0571,0,0],[-0.8493,0,0,0,0,0,0,0,0,0,0,0,0,0.0577,0,0],[-1.0142,0,0,0,0,0,0,0,0,0,0,0,0,0.2036,0,0],[-0.9788,0,0,0,0,0,0,0,0,0,0,0,0,0.0182,0,0],[-0.7513,0,0,0,0,0,0,0,0,0,0,0,0,0.3136,0,0],[-0.5623,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-1.3332,0,0,0,0,0,0,0,0,0,0,0,0,0.0347,0,0],[-0.3516,0,0,0,0,0,0,0,0,0,0,0,0,0.1074,0,0],[0.5401,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[1.7686,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.6293,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.9492,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.6046,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.5542,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.1976,0,0,0,0,0,0,0,0,0,0,0,0,0.1379,0,0],[1.651,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]},
    praise:{f:["one","first","over","sbu","cold1","bb1","limped","cold2","called2","raised2","bbo","first*rpv","over*rpv","sbu*rpv","bbo*rpv","first*behp","over*limps","np2","cold1*rt","bb1*rt","limped*rcr","cold2*rcr","called2*rcr","raised2*rcr","cold1*lcs","bb1*lcs","limped*lcs","cold1*lcb","bb1*lcb","lcx","callers","short","myin","uPR"],t:[[-2.1631,-0.8459,-0.9232,-1.2028,-1.0014,-0.0305,-0.0789,1.0634,1.5772,0.1645,0.9427,0.5101,0.3293,0,0,0],[0.7181,0.3909,-0.1918,0.1888,-0.0643,-0.1655,-0.1049,0.2922,-0.1061,0.5093,-0.1106,0.1683,-0.0496,0,0,0],[0.5618,-0.0438,0.1802,-0.4924,-0.3968,-0.0388,0.3212,0.4804,0.1772,-0.1598,0.1993,0.0746,-0.0864,0,0,0],[0.5103,-0.4085,-0.5995,0.2569,0.636,0.1555,0.2694,0.2607,-0.4005,0.3636,0.3265,0.4247,0.4865,0,0,0],[0.5462,-0.1125,0.4742,-0.2428,-0.271,-0.0447,0.0396,-0.0667,0.4059,-0.0058,0.0457,-0.2194,0.458,0,0,0],[-0.0577,0.2985,0.1411,-0.2229,0.2194,-0.112,-0.2213,-0.253,0.131,-0.1291,-0.2137,0.4871,0.3461,0,0,0],[-1.4938,-0.1022,-0.1849,-0.1512,-0.2231,-0.074,-0.4825,0.063,0.657,-0.0776,0.3859,-0.1901,-0.2107,0,0,0],[-0.5716,0.0199,0.217,-0.0475,-0.0352,0.2383,0.0222,-0.3313,-0.274,-0.0166,-0.0332,-0.208,-0.2149,0,0,0],[-1.2373,0.0003,0.0009,-0.0111,-0.0855,0.0785,-0.0384,-0.1716,-0.1854,-0.2674,-0.2473,-0.019,-0.3077,0,0,0],[-2.0723,-0.0468,-0.0148,-0.008,-0.0562,-0.1178,-0.3759,-0.545,0.4736,-0.3963,-0.0603,-0.1513,-0.0244,0,0,0],[0.9101,-0.4188,-0.4841,0.1287,-0.2241,0.0579,0.5308,0.803,-0.0901,0.2269,0.022,-0.1968,-0.287,0,0,0],[1.2565,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.8242,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[1.2516,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.699,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0317,0,0,0,0,0,0,0,0,0,0,0,0,0.2664,0,0],[0.5455,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0049,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[1.4448,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.6605,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.6501,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.2774,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.1285,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[1.3353,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-1.0325,0,0,0,0,0,0,0,0,0,0,0,0,-0.1619,0,0],[-0.9869,0,0,0,0,0,0,0,0,0,0,0,0,0.0795,0,0],[-0.8206,0,0,0,0,0,0,0,0,0,0,0,0,-0.3971,0,0],[-0.01,0,0,0,0,0,0,0,0,0,0,0,0,-0.033,0,0],[-0.2243,0,0,0,0,0,0,0,0,0,0,0,0,-0.0745,0,0],[-0.4489,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.1505,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.3079,0,0,0,0,0,0,0,0,0,0,0,0,0.0605,0,0],[-0.01,0,0,0,0,0,0,0,0,0,0,0,0,-0.0109,0,0],[1.6544,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]},
    big:{f:["one","turn","river","mw","lpot","lroom","aggr*flop","aggr*turn","aggr*river"],t:[[-0.403,0,0,0,0,0,0,0.2634,0.433,-0.0087,-0.031,0],[-0.0677,0,0,0,0,0,0,-0.2562,0.3616,0,0,0],[0.3174,0,0,0,0,0,0,0.4817,0.9197,0,0,0],[-0.2419,0,0,0,0,0,0,0,0,0,0,0],[-0.7282,0,0,0,0,0,0,0,0,0,0,0],[0.1636,0,0,0,0,0,0,0,0,0,0,0],[-0.331,0,0,0,0,0,0,0,0,0,0,0],[-0.7005,0,0,0,0,0,0,0,0,0,0,0],[-0.4733,0,0,0,0,0,0,0,0,0,0,0]]},
    over:{f:["one","turn","river","mw","lpot","lroom","aggr*flop","aggr*turn","aggr*river"],t:[[-1.1787,0,0,0,0,0,0,0.8592,0.5299,0.0856,-0.0626,0],[-0.1012,0,0,0,0,0,0,-0.3555,0.3718,0,0,0],[0.3194,0,0,0,0,0,0,-0.158,0.3435,0,0,0],[0.1765,0,0,0,0,0,0,0,0,0,0,0],[-0.427,0,0,0,0,0,0,0,0,0,0,0],[-0.1848,0,0,0,0,0,0,0,0,0,0,0],[-0.2158,0,0,0,0,0,0,0,0,0,0,0],[-0.497,0,0,0,0,0,0,0,0,0,0,0],[-0.0644,0,0,0,0,0,0,0,0,0,0,0]]},
    tiny:{f:["one","turn","river","mw","lpot","lroom","aggr*flop","aggr*turn","aggr*river"],t:[[-0.0223,0,0,0,0,0,0,-0.2295,-0.8018,-0.1828,0.331,0],[-0.04,0,0,0,0,0,0,-0.0727,0.0823,0,0,0],[-0.0224,0,0,0,0,0,0,-0.471,-0.4492,0,0,0],[0.4323,0,0,0,0,0,0,0,0,0,0,0],[0.3599,0,0,0,0,0,0,0,0,0,0,0],[-0.3447,0,0,0,0,0,0,0,0,0,0,0],[-0.1253,0,0,0,0,0,0,0,0,0,0,0],[0.4908,0,0,0,0,0,0,0,0,0,0,0],[0.3459,0,0,0,0,0,0,0,0,0,0,0]]},
    bigR:{f:["one","turn","river","mw","lpot","lroom"],t:[[-0.5243,0,0,0,0,0,0,-0.4018,0.479,-0.4929,0.2083,0],[-0.1366,0,0,0,0,0,0,0,0,0,0,0],[0.6568,0,0,0,0,0,0,0,0,0,0,0],[-0.4579,0,0,0,0,0,0,0,0,0,0,0],[-0.2897,0,0,0,0,0,0,0,0,0,0,0],[0.0562,0,0,0,0,0,0,0,0,0,0,0]]},
    overR:{f:["one","turn","river","mw","lpot","lroom"],t:[[-0.7694,0,0,0,0,0,0,0.4665,0.1286,-0.8033,0.2028,0],[-0.5428,0,0,0,0,0,0,0,0,0,0,0],[-0.2146,0,0,0,0,0,0,0,0,0,0,0],[0.2104,0,0,0,0,0,0,0,0,0,0,0],[0.0585,0,0,0,0,0,0,0,0,0,0,0],[-0.264,0,0,0,0,0,0,0,0,0,0,0]]},
    bigO:{f:["one","over","sbu","bbo","np2","eff0","limps"],t:[[-0.9393,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.0109,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.2012,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.5398,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.1531,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.433,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.3678,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]},
    hugeO:{f:["one","over","sbu","bbo","np2","eff0","limps"],t:[[-0.5724,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.1373,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.0028,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0537,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.0196,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.5925,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.2295,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]},
    bigQ:{f:["one","lcb","np2","eff0","callers","raised2"],t:[[-0.1729,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0645,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.7055,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.6738,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.0472,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.9028,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]},
    hugeQ:{f:["one","lcb","np2","eff0","callers","raised2"],t:[[-0.384,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.1728,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.0047,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.5812,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[0.2158,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],[-0.0086,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]]}}};
  const FP_K = 480, FP_KR = 80, FP_KS = 40, FP_QCUT = [0.02, 0.05, 0.09, 0.14, 0.22];
  const fpSig = (z) => 1 / (1 + Math.exp(-z));
  const fpLg = (p) => { const x = p < 0.01 ? 0.01 : p > 0.99 ? 0.99 : p; return Math.log(x / (1 - x)); };
  const fpClip = (x, a, b) => (x < a ? a : x > b ? b : x);
  function fpHats(x, kn) {
    const o = new Array(kn.length).fill(0), n = kn.length;
    if (x <= kn[0]) { o[0] = 1; return o; }
    if (x >= kn[n - 1]) { o[n - 1] = 1; return o; }
    let j = 0; while (x > kn[j + 1]) j++;
    const w = (x - kn[j]) / (kn[j + 1] - kn[j]);
    o[j] = 1 - w; o[j + 1] = w;
    return o;
  }
  // Parameters ready to use: every step's feature names split at '*', its rows of coefficients.
  function fpModel(raw) {
    const m = { KN: raw.KN, KP: raw.KP, Q: raw.Q, sub: {} };
    for (const k of Object.keys(raw.sub)) m.sub[k] = { keys: raw.sub[k].f.map((x) => x.split('*')), t: raw.sub[k].t };
    // Each strength bin's place between two knots: the lower one and the weights of both.
    m.hj = new Uint8Array(FP_KS); m.hw = new Float64Array(FP_KS * 2);
    for (let i = 0; i < FP_KS; i++) { const h = fpHats((i + 0.5) / FP_KS, raw.KN), j = Math.min(raw.KN.length - 2, h.findIndex((x) => x > 0)); m.hj[i] = j; m.hw[i * 2] = h[j]; m.hw[i * 2 + 1] = h[j + 1]; }
    // The 16 hand columns of each of the 169 starting hands (by COMBO_CLASS).
    m.pre = [];
    for (let cl = 0; cl < 169; cl++) {
      const row = Math.floor(cl / 13), col = cl % 13, suited = row < col, pair = row === col;
      const hi = 12 - Math.min(row, col), lo = 12 - Math.max(row, col), gap = hi - lo;
      const S = raw.Sp[suited ? hi * 13 + lo : lo * 13 + hi];
      m.pre.push([1].concat(fpHats(S, raw.KP), [suited ? 1 : 0, pair ? 1 : 0, !pair && gap <= 2 && hi < 12 ? 1 : 0, hi === 12 ? 1 : 0, S - 0.5, pair && hi <= 5 ? 1 : 0, lo >= 8 && !pair ? 1 : 0]));
    }
    return m;
  }
  function fpCoef(sub, c) {
    const nb = sub.t[0].length, o = new Float64Array(nb);
    for (let i = 0; i < sub.t.length; i++) {
      let x = 1; for (const k of sub.keys[i]) { const v = c[k]; if (!v) { x = 0; break; } x *= v; }
      if (x === 0) continue;
      const r = sub.t[i]; for (let j = 0; j < nb; j++) o[j] += x * r[j];
    }
    return o;
  }
  // Probability of "yes" by table bin: 480 before the river ((strength * 6 + chance) * 2 + pair), 80 on it.
  const FP_EQ = new Float64Array(6);
  function fpPost(m, name, c, n) {
    const t = fpCoef(m.sub[name], c), river = n === 5, o = new Float64Array(river ? FP_KR : FP_K), np = Math.exp(-t[11]);
    if (!river) for (let q = 0; q < 6; q++) FP_EQ[q] = Math.exp(-10 * m.Q[q] * t[9]);
    for (let s = 0; s < FP_KS; s++) {
      const j = m.hj[s], e = Math.exp(-(t[0] + t[10] * ((s + 0.5) / FP_KS - 0.5) + m.hw[s * 2] * t[1 + j] + m.hw[s * 2 + 1] * t[2 + j]));
      if (river) { o[s * 2] = 1 / (1 + e * np); o[s * 2 + 1] = 1 / (1 + e); continue; }
      for (let q = 0; q < 6; q++) { const y = e * FP_EQ[q], b = (s * 6 + q) * 2; o[b] = 1 / (1 + y * np); o[b + 1] = 1 / (1 + y); }
    }
    return o;
  }
  function fpPre(m, name, c) {
    const t = fpCoef(m.sub[name], c), o = new Float64Array(169);
    for (let k = 0; k < 169; k++) { const b = m.pre[k]; let z = 0; for (let j = 0; j < 16; j++) if (b[j]) z += b[j] * t[j]; o[k] = fpSig(z); }
    return o;
  }

  // ---- The public state, from the hand's history ----
  // Players in the order they act after the flop (input.seats). beh: chips behind, stg: in on this street, tot: in this
  // hand, out: folded, ai: all-in, fst: first action on this street (1 a check, 2 anything else), act: actions on it.
  const FP_ST = { pre: 0, flop: 3, turn: 4, river: 5 };
  const fpAggr = (a) => a === 'bet' || a === 'raise' || /^\dbet$/.test(a);
  function fpStart(input) {
    const names = input.seats, hist = input.history, bb = input.bigBlind > 0 ? +input.bigBlind : 1;
    if (!Array.isArray(names) || !Array.isArray(hist) || !hist.length || names.length < 2) return null;
    if (new Set(names).size !== names.length) return null;
    // heroName null: the tracker's recorder, in a hand hero isn't dealt into.
    const P = names.length, hero = names.indexOf(input.heroName);
    if (hero < 0 && input.heroName != null) return null;
    const start = new Array(P).fill(null), opp = new Array(P).fill(-1);
    for (const [j, o] of (input.opponents || []).entries()) {
      const i = names.indexOf(o.name); if (i < 0 || i === hero) return null;
      opp[i] = j;
      if (o.committed != null && o.stack != null) start[i] = +o.committed + +o.stack;
    }
    if (Array.isArray(input.seatStacks) && input.seatStacks.length === P) for (let i = 0; i < P; i++) if (isFinite(+input.seatStacks[i]) && input.seatStacks[i] != null) start[i] = +input.seatStacks[i];
    if (start[hero] == null && input.heroCommitted != null && input.stack > 0) start[hero] = +input.heroCommitted + +input.stack;
    // A folded player's stack is unknown in older inputs: what they put in, at least.
    const put = new Array(P).fill(0); for (const e of hist) { const i = names.indexOf(e.who); if (i >= 0) put[i] += +e.amt || 0; }
    for (let i = 0; i < P; i++) if (start[i] == null) start[i] = Math.max(put[i], 1e-9);
    const z = () => new Array(P).fill(0);
    const S = { n: 0, bb, pot: 0, cur: 0, beh: start.slice(), stg: z(), tot: z(), out: z(), ai: z(), fst: z(), act: z(), agg: -1, rs: 0, stay: 0, nag: 0, prev: -1, pfr: -1, fbet: 0, csn: z(), // (fpCopy lists them all)
      pre: { raises: 0, limps: 0, callers: 0, seq: names.map(() => []), top: z(), blind: names.map(() => '') } };
    return { S, P, names, hero, opp, start };
  }
  const fpCopy = (S) => ({ n: S.n, bb: S.bb, pot: S.pot, cur: S.cur, beh: S.beh.slice(), stg: S.stg.slice(), tot: S.tot.slice(), out: S.out.slice(), ai: S.ai.slice(), fst: S.fst.slice(), act: S.act.slice(),
    agg: S.agg, rs: S.rs, stay: S.stay, nag: S.nag, prev: S.prev, pfr: S.pfr, fbet: S.fbet, csn: S.csn.slice(), pre: S.pre });
  function fpStreet(S, n) {
    const P = S.beh.length;
    S.prev = S.agg; S.n = n; S.cur = 0; S.agg = -1; S.rs = 0; S.stay = 0; S.nag = 0;
    for (let i = 0; i < P; i++) { S.stg[i] = 0; S.fst[i] = 0; S.act[i] = 0; }
  }
  // Player i puts `amt` more in (or folds, checks). kind: fold, check, call, bet, raise, 3bet, sb, bb.
  function fpAct(S, i, kind, amt, allin) {
    if (amt > 0) { S.beh[i] = Math.max(0, S.beh[i] - amt); S.stg[i] += amt; S.tot[i] += amt; S.pot += amt; }
    if (kind === 'sb' || kind === 'bb') {
      if (kind === 'bb' || !S.pre.blind.includes('sb')) S.pre.blind[i] = kind;
      S.cur = Math.max(S.cur, amt); if (allin || S.beh[i] <= 1e-9) S.ai[i] = 1;
      return;
    }
    if (kind === 'fold') S.out[i] = 1;
    if (allin || (amt > 0 && S.beh[i] <= 1e-9)) S.ai[i] = 1;
    const ag = fpAggr(kind);
    if (S.n === 0) {
      const p = S.pre; p.seq[i].push(kind);
      if (kind === 'call') { if (!p.raises) p.limps++; else p.callers++; }
      if (ag) { p.raises++; p.callers = 0; p.top[i] = p.raises; S.pfr = i; }
    } else if (S.n === 3) {
      if (kind === 'bet' && !S.fbet) S.fbet = i === S.pfr ? 'cbet' : 'donk';
      S.csn[i] = 1;
    }
    if (ag) { S.agg = i; S.rs = kind === 'raise' ? 1 : 0; S.stay = 0; S.nag++; }
    else if (kind === 'call') S.stay++;
    if (S.stg[i] > S.cur) S.cur = S.stg[i];
    if (!S.act[i]) S.fst[i] = kind === 'check' ? 1 : 2;
    S.act[i]++;
  }
  const fpPreAct = (S, i) => { const q = S.pre.seq[i]; if (!q.length) return 'pending'; if (q.includes('fold')) return 'fold'; const r = q.some((a) => fpAggr(a)); if (r) return S.pre.top[i] >= 4 ? '5bet' : S.pre.top[i] === 3 ? '4bet' : S.pre.top[i] === 2 ? '3bet' : 'raise'; return q.includes('call') ? 'call' : 'check'; };

  // ---- A player's own recent play: a log-odds offset on every step of the policy ----
  // The tracker keeps each player's newest `max` decisions of every step (tally.fpFold, fpRaise, fpBet, fpPfold, fpPraise:
  // { l: log-odds of the policy's prediction without offsets, y: 1 when they did it, t: the hand's start }, oldest first;
  // makePolicyRecorder). The offset is the best fit on them with a normal prior around none (sd); a decision counts
  // lam^age, and x carry before the last break of `gap` or more. In time order over all logs: +309 +- 24 nats on the
  // actions, and the shown hands, which it isn't fitted on, +31 +- 7.
  const FP_OWN = { lam: 0.99, carry: 0.3, gap: 45 * 60e3, max: 150, sd: { fold: 0.4, raise: 0.3, bet: 0.5, pfold: 0.5, praise: 0.5 } };
  const FP_OWN_F = { fold: ['uF', -1, 'fpFold'], raise: ['uR', 1, 'fpRaise'], bet: ['uO', 1, 'fpBet'], pfold: ['uPF', -1, 'fpPfold'], praise: ['uPR', 1, 'fpPraise'] };
  function fpOffset(list, now, sd) {
    if (!Array.isArray(list) || !list.length) return 0;
    const q = list.length > FP_OWN.max ? list.slice(-FP_OWN.max) : list, n = q.length, w = new Array(n);
    let x = 1, next = now;
    for (let i = n - 1; i >= 0; i--) {
      if (next != null && q[i].t != null && next - q[i].t >= FP_OWN.gap) { next = null; x = FP_OWN.carry; } else if (next != null) next = q[i].t;
      w[i] = x * Math.pow(FP_OWN.lam, n - 1 - i);
    }
    let u = 0; const v = 1 / (sd * sd);
    for (let it = 0; it < 12; it++) {
      let g = -u * v, h = v;
      for (let i = 0; i < n; i++) { const p = fpSig(q[i].l + u); g += w[i] * (q[i].y - p); h += w[i] * p * (1 - p); }
      const d = g / h; u += d; if (Math.abs(d) < 1e-6) break;
    }
    return u;
  }
  // His own level of opening the betting alone with hero after the flop, by where he sits (f: first to act, l: after hero's
  // check) and by street, on top of uO (FRIEND_POLICY.seat): the best fit on his remembered decisions of that kind (fpBet's
  // entries with `s`), the memory as FP_OWN's, prior none (sd FP_SEAT.sd). One level for all of it hides a player who leads
  // a lot and hardly ever bets when checked to. { f3, f4, f5, l3, l4, l5 }, null without such decisions.
  const FP_SEAT = { sd: 1 };
  function fpSeat(tally, now, uO) {
    const L = ((tally && tally.fpBet) || []).filter((e) => e.s); if (!L.length) return null;
    const o = {};
    for (const s of ['f3', 'f4', 'f5', 'l3', 'l4', 'l5']) o[s] = fpOffset(L.filter((e) => e.s === s).map((e) => ({ l: e.l + uO, y: e.y, t: e.t })), now, FP_SEAT.sd);
    return o;
  }
  // As the model's features: { uF, uR, uO, uPF, uPR }, all of them "does it more" (continues, raises, bets).
  function fpOwn(tally, now) {
    const o = {}; if (!tally) return o;
    for (const k of Object.keys(FP_OWN_F)) { const [f, sign, list] = FP_OWN_F[k], u = fpOffset(tally[list], now, FP_OWN.sd[k]); if (u) o[f] = sign * u; }
    return o;
  }

  // ---- A player's own reads, as the engine makes them, for the situations the policy asks about (cached) ----
  // seat (FRIEND_POLICY.seat, as policySeat leaves it): { tada: true } for the friend with that tag.
  function fpReads(o, input, own, seat) {
    const style = input.tableStyle || 'typical', pool = input.pool, cache = new Map();
    const base = computeStats(o.tally || {}, style, pool);
    const at = (n, mw, line, rr) => { const k = n + '|' + (mw ? 1 : 0) + '|' + line + '|' + (rr ? 1 : 0); let s = cache.get(k); if (!s) { s = computeStats(o.tally || {}, style, pool, { street: n, reraised: !!rr, line, multiway: !!mw }); cache.set(k, s); } return s; };
    const mine = own === false ? {} : o.fpOwn || fpOwn(o.tally, input.handT), cells = own !== false && seat && o.profile && seat[o.profile] ? fpSeat(o.tally, input.handT, mine.uO || 0) : null;
    return { base, at, pos: o.position || null, own: cells ? Object.assign({}, mine, { seat: cells }) : mine };
  }

  // ---- The situation as the policy's features ----
  function fpFacePost(S, i, rd) {
    const bb = S.bb, P = S.beh.length, n = S.n, fc = Math.max(0, S.cur - S.stg[i]);
    let k = 0, eff = 0, last = 1;
    for (let j = 0; j < P; j++) { if (S.out[j]) continue; k++; if (j !== i) eff = Math.max(eff, S.beh[j] + S.stg[j]); if (j > i && !S.ai[j]) last = 0; }
    eff = Math.min(S.beh[i] + S.stg[i], eff) / bb;
    const mw = k >= 3 ? 1 : 0, pot = S.pot / bb, sb = S.stg[i] / bb, f0 = fc / bb;
    const c = { one: 1, flop: n === 3 ? 1 : 0, turn: n === 4 ? 1 : 0, river: n === 5 ? 1 : 0, mw, last, canr: eff > S.cur / bb + 1e-6, fc: f0, pot, sb, eff };
    c.lpot = Math.log(fpClip(pot, 1, 400) / 10);
    const room = Math.max(0, eff - sb - f0) / Math.max(0.5, pot + f0);
    c.lroom = Math.log(fpClip(room, 0.1, 30) / 3);
    const pv = S.prev; c.aggr = c.lead = c.stab = 0;
    if (pv === i) c.aggr = 1; else if (pv >= 0 && !S.out[pv] && !S.ai[pv]) { if (S.act[pv] > 0) c.stab = 1; else c.lead = 1; }
    const rr = /^\dbet$/.test(S.pre.seq ? fpPreAct(S, i) : '');
    if (fc > 0) {
      const st = S.stay > 0 ? 1 : 0, f = fc / Math.max(1, S.pot - fc);
      c.mwF = mw * (1 - st); c.mwA = mw * st; c.un = S.act[i] ? 0 : 1; c.chk = S.act[i] && S.fst[i] === 1 ? 1 : 0; c.ra = S.rs ? 1 : 0; c.raMW = c.ra * mw;
      const price = eff > 0 ? Math.min(f0, eff) : f0;
      c.lp = Math.log(fpClip(price, 0.3, 300) / 6); c.lf = Math.log(fpClip(f, 0.05, 3) / 0.5);
      const line = S.act[i] ? (S.fst[i] === 1 ? 'checked' : null) : 'unacted';
      const fold = foldAtSize(rd.at(n, mw && st, line, rr), f, n), share = streetStats(rd.at(n, mw, line, rr), n).raiseFreq;
      c.uF = rd.own.uF || 0; c.uR = rd.own.uR || 0;
      c.rdf = fpLg(fpClip(fold, 0.01, 0.99)) + 0.6; c.rdr = fpLg(fpClip(share, 0.005, 0.9)) + 2.2; c.f = f;
    } else {
      c.spr = Math.log(fpClip(Math.max(0, eff - sb) / Math.max(0.5, pot), 0.05, 30) / 3);
      const cbet = n === 3 && S.pfr === i && !S.csn[i] && !S.fbet;
      c.uO = (rd.own.uO || 0) + (rd.own.seat && k === 2 ? rd.own.seat[(last ? 'l' : 'f') + n] || 0 : 0);
      c.rdo = fpLg(predictAction(rd.base, { kind: 'open', n, cbet, mw: !!mw }).bet) + 0.5;
    }
    return c;
  }
  const FP_CTX = ['first', 'over', 'sbu', 'bbo', 'cold1', 'bb1', 'limped', 'cold2', 'called2', 'raised2'];
  function fpFacePre(S, i, rd) {
    const bb = S.bb, P = S.beh.length, p = S.pre, fc = Math.max(0, S.cur - S.stg[i]) / bb, seq = p.seq[i], act = seq.length;
    let eff = 0, beh = 0;
    for (let j = 0; j < P; j++) { if (S.out[j] || j === i) continue; eff = Math.max(eff, S.beh[j] + S.stg[j]); if (!S.ai[j] && !p.seq[j].length) beh++; }
    eff = Math.min(S.beh[i] + S.stg[i], eff) / bb;
    const cb0 = S.cur / bb, cb = Math.max(cb0, 1), rs = p.raises, bl = p.blind[i], pot = S.pot / bb, sb = S.stg[i] / bb, put = S.tot[i] / bb, stk = S.beh[i] / bb;
    const raised = seq.some((a) => fpAggr(a)), c = { one: 1, fc, pot, sb, eff, cb, canr: eff > cb0 + 1e-6 };
    const x = rs === 0 ? (bl === 'bb' || (fc <= 0) ? 'bbo' : bl === 'sb' ? 'sbu' : p.limps > 0 ? 'over' : 'first')
      : rs === 1 ? (act === 0 ? (bl === 'bb' ? 'bb1' : 'cold1') : 'limped') : act === 0 ? 'cold2' : raised ? 'raised2' : 'called2';
    c[x] = 1; c.ctx = x;
    const g = rd.pos && rd.base.byPos && rd.base.byPos[rd.pos] ? rd.base.byPos[rd.pos] : rd.base, s = rd.base;
    c.lcs = rs > 0 ? Math.min(Math.log(cb / 4), Math.log(2)) : 0; c.lcb = rs > 0 ? fpClip(Math.log(cb / 8), 0, Math.log(30 / 8)) : 0; c.lcx = rs > 0 ? Math.max(0, Math.log(cb / 30)) : 0;
    c.odds = rs > 0 ? (fc / Math.max(0.1, pot + fc) - 0.33) * 3 : 0; c.callers = Math.min(3, p.callers); c.limps = Math.min(3, p.limps); c.behp = Math.min(5, beh); c.np2 = P === 2 ? 1 : 0;
    c.eff0 = Math.log(fpClip(eff, 2, 400) / 100); c.short = Math.max(0, -Math.log(fpClip(eff, 2, 400) / 40)); c.myin = rs > 0 ? fpClip(put / Math.max(1e-6, put + stk), 0, 1) : 0;
    c.uPF = rd.own.uPF || 0; c.uPR = rd.own.uPR || 0;
    c.rv = fpLg(g.vpip) - fpLg(0.6); c.rt = fpLg(s.threeBet) - fpLg(0.17); c.rpv = fpLg(fpClip(g.pfr / fpClip(g.vpip, 0.02, 1), 0.02, 0.97)) - fpLg(0.33);
    if (rs > 0) {
      let cont = 0.5, share = 0.15;
      if (fc > 0) {
        const facing = S.cur - S.stg[i], ctx = { street: 0, bigBlind: bb, heroBet: 0, raisedRead: true, reraiserRead: true, pfLimpCurve: P === 2 ? PF_LIMP_CURVE : null };
        const q = continueRule({ stats: s, pending: !act, actions: { pre: act ? fpPreAct(S, i) : 'pending' }, committed: S.tot[i], behind: S.beh[i] }, ctx, (S.pot - facing) / S.pot, { amount: S.cur, openTo: rs === 1 ? S.cur : null });
        cont = q.cont; share = fpClip(q.reraise / fpClip(q.cont, 0.02, 1), 0.01, 0.97);
      }
      c.rcc = fpLg(cont); c.rcr = fpLg(share) + 1.7;
    } else { c.rcc = 0; c.rcr = 0; }
    return c;
  }

  // ---- What a player did, as a likelihood per hand ----
  // Multiplies w (1,326 hands) by P(the action, with its size | hand). bins: the hand's table bin on the board (after the flop).
  function fpLike(m, S, i, kind, amt, rd, w, bins) {
    const N = NUM_COMBOS, ag = fpAggr(kind), bb = S.bb;
    if (S.n === 0) {
      const c = fpFacePre(S, i, rd), L = new Float64Array(169).fill(1), sz = (nm, yes) => { const q = fpPre(m, nm, c); for (let k = 0; k < 169; k++) L[k] *= yes ? q[k] : 1 - q[k]; };
      if (c.fc > 0) sz('pcont', kind !== 'fold');
      if (kind !== 'fold' && (c.canr || ag)) sz('praise', ag);
      if (ag) {
        const to = (S.stg[i] + amt) / bb;
        if (S.pre.raises === 0) { sz('bigO', to >= 4.5); if (to >= 4.5) sz('hugeO', to >= 10); }
        else { sz('bigQ', to / c.cb >= 3); if (to / c.cb >= 3) sz('hugeQ', to / c.cb >= 5); }
      }
      for (let k = 0; k < N; k++) w[k] *= L[COMBO_CLASS[k]];
      return c;
    }
    const c = fpFacePost(S, i, rd), K = S.n === 5 ? FP_KR : FP_K, L = new Float64Array(K).fill(1), sz = (nm, yes) => { const q = fpPost(m, nm, c, S.n); for (let k = 0; k < K; k++) L[k] *= yes ? q[k] : 1 - q[k]; };
    if (c.fc > 0) {
      sz('cont', kind !== 'fold');
      if (kind !== 'fold' && (c.canr || ag)) sz('raise', ag);
      if (ag) { const x = (amt / bb - c.fc) / Math.max(0.5, c.pot + c.fc); sz('bigR', x >= 0.7); if (x >= 0.7) sz('overR', x >= 1.5); }
    } else {
      sz('bet', ag);
      if (ag) { const x = amt / bb / Math.max(0.5, c.pot); sz('big', x >= 0.65); if (x >= 0.65) sz('over', x >= 1.2); else sz('tiny', x < 0.33); }
    }
    for (let k = 0; k < N; k++) if (w[k] > 0) w[k] = bins[k] === 65535 ? 0 : w[k] * L[bins[k]];
    return c;
  }
  // The table bin of every hand on a board (65535: blocked). 480 bins before the river, 80 on it.
  function fpBins(board, st0) {
    const n = board.length, st = st0 || boardStrength(board), o = new Uint16Array(NUM_COMBOS), buf = new Int32Array(8), on = new Uint8Array(13), cnt = new Uint8Array(13);
    for (let i = 0; i < n; i++) { buf[i] = board[i]; on[board[i] >> 2] = 1; cnt[board[i] >> 2]++; }
    let bc = 0;
    if (n === 5) bc = evaluate(buf, 5) >> 20; else { let a = 0, b = 0; for (const x of cnt) { if (x > a) { b = a; a = x; } else if (x > b) b = x; } bc = a === 4 ? 7 : a === 3 ? (b >= 2 ? 6 : 3) : a === 2 ? (b === 2 ? 2 : 1) : 0; }
    setBoard(buf, n);
    for (let k = 0; k < NUM_COMBOS; k++) {
      if (!(st.hs[k] >= 0)) { o[k] = 65535; continue; }
      const a = COMBO_HI[k], b = COMBO_LO[k], ra = a >> 2, rb = b >> 2;
      const s = Math.min(FP_KS - 1, Math.floor((Math.round(st.hs[k] * 60000) / 60000) * FP_KS));
      const pr = ra === rb || on[ra] || on[rb] || (scoreHole(a, b) >> 20) > bc ? 1 : 0;
      if (n === 5) { o[k] = s * 2 + pr; continue; }
      const pq = Math.min(255, Math.round(st.pot[k] * 400)) / 400; let q = 0; while (q < 5 && pq >= FP_QCUT[q]) q++;
      o[k] = (s * 6 + q) * 2 + pr;
    }
    return o;
  }
  // Every opponent's range from the deal through all they have done this hand (input.history), and the public state now.
  // { S, P, hero, opps: [{ i seat, j index in input.opponents, w, rd }] } or null when the history can't carry it.
  // opt: own false (no offsets), strengths (boardStrength by street, worked out already), pre (weights by index in
  // input.opponents that stand in for what they did before the flop), log(i, entry, features, w, S) after each action.
  function fpRanges(m, input, opt) {
    const G = fpStart(input), A = opt || {}; if (!G) return null;
    const { S, hero, opp } = G, board = input.board || [], N = NUM_COMBOS, bins = {}, opps = [], at = {};
    for (let i = 0; i < G.P; i++) {
      if (opp[i] < 0) continue;
      const from = A.pre && A.pre[opp[i]], w = from ? Float64Array.from(from) : new Float64Array(N).fill(1), o = { i, j: opp[i], w, rd: fpReads(input.opponents[opp[i]], input, A.own, A.seat) };
      for (let k = 0; k < N; k++) if (input.hero.includes(COMBO_HI[k]) || input.hero.includes(COMBO_LO[k])) w[k] = 0;
      opps.push(o); at[i] = o;
    }
    for (const e of input.history) {
      const n = FP_ST[e.st], i = G.names.indexOf(e.who); if (n == null || i < 0) return null;
      if (n !== S.n) { if (n < S.n || board.length < n) return null; fpStreet(S, n); }
      const kind = e.act, amt = +e.amt || 0;
      if (at[i] && kind !== 'sb' && kind !== 'bb' && !(n === 0 && A.pre)) {
        if (n && !bins[n]) bins[n] = fpBins(board.slice(0, n), A.strengths && A.strengths[n]);
        const c = fpLike(m, S, i, kind, amt, at[i].rd, at[i].w, bins[n]);
        if (A.log) A.log(i, e, c, at[i].w, S);
      }
      fpAct(S, i, kind, amt, e.allin);
    }
    if (board.length !== S.n) { if (board.length < S.n) return null; fpStreet(S, board.length); }
    for (const o of opps) {
      let z = 0; for (let k = 0; k < N; k++) { if (o.w[k] > 0 && (board.includes(COMBO_HI[k]) || board.includes(COMBO_LO[k]))) o.w[k] = 0; z += o.w[k]; }
      if (!(z > 0)) return null;
      for (let k = 0; k < N; k++) o.w[k] /= z;
    }
    return { S, P: G.P, hero, opps, names: G.names };
  }

  // ---- Hero's best play against the policy ----
  // The friends' play is a fixed function of their own cards and the public state, so hero needs only his own cards: walk
  // the public tree (his options, their answers, the cards to come) with each friend's range as weights over hands, and
  // take the best option at each of his decisions, exactly. A node's value is what hero gets back from it on, times the
  // weight of the live ranges there (so ranges needn't be normalised); chips he adds are charged where he adds them.
  const FP_HERO = 0, FP_OPP = 1, FP_WON = 2, FP_LOST = 3, FP_SHOW = 4, FP_DEAL = 5;
  // Hero's sizes after the current decision (bets x pot, raises: extra x pot after the call), the friends' size classes by
  // their mean in the logs, and how many bets and raises a street can have.
  const FP_TREE = {
    bets: { 3: [0.4, 1], 4: [0.5, 1], 5: [0.4, 0.8, 1.3] }, raise: [0.75], jam: 0.7,
    fine: { tiny: 0.2, mid: 0.45, big: 0.93, over: 2.3, rs: 0.32, rb: 0.98, ro: 3 },
    coarse: { small: 0.32, large: 1.25, rs: 0.38, rl: 1.6 },
    cap0: 3, cap: 2,
  };
  // Hands shown at a showdown sit a little higher than the policy's ranges leave them (all logs, 1,710 showdowns: tilt 0.32
  // +- 0.11 per unit of strength, the same with hero in or not, all-in before the river or not), a little more after a big
  // river bet. X.tilt { c, b }: at a showdown each friend's hands are weighed by exp((c + b ln(bet / 0.65 pot)) (S - 0.5)),
  // the weight in all unchanged; b for a first bet on the river of 0.65 pot or more.
  const FP_TILT = { c: 0.3, b: 0.5 };
  const fpTiltOf = (X, x) => (X.tilt ? X.tilt.c + (x > 0.65 ? X.tilt.b * Math.log(Math.min(5, x) / 0.65) : 0) : 0);
  const FP_TC = new Map();
  function fpTiltCells(t) {
    let o = FP_TC.get(t); if (o) return o;
    o = new Float64Array(FP_KR); for (let k = 0; k < FP_KR; k++) o[k] = Math.exp(t * (((k >> 1) + 0.5) / FP_KS - 0.5));
    if (FP_TC.size > 200) FP_TC.clear(); FP_TC.set(t, o); return o;
  }
  function fpNextActor(S, from) {
    const P = S.beh.length;
    let can = 0; for (let j = 0; j < P; j++) if (!S.out[j] && !S.ai[j]) can++;
    for (let k = 1; k <= P; k++) {
      const j = (from + k) % P;
      if (S.out[j] || S.ai[j]) continue;
      if (S.stg[j] < S.cur - 1e-9) return j;
      if (!S.act[j] && can > 1) return j;
    }
    return -1;
  }
  // The most player i can usefully put in now: his own chips, up to what the deepest other live player can match.
  function fpRoom(S, i) {
    let m = 0; for (let j = 0; j < S.beh.length; j++) if (j !== i && !S.out[j]) m = Math.max(m, S.beh[j] + S.stg[j]);
    return Math.max(0, Math.min(S.beh[i], m - S.stg[i]));
  }
  // Pots by who can win them: [{ amt, el: [seats] }] over the live players, `ret` what nobody else can win from hero.
  function fpPots(S, hero) {
    const P = S.beh.length, lv = [];
    for (let i = 0; i < P; i++) if (!S.out[i]) lv.push(S.tot[i]);
    const cuts = [...new Set(lv.map((x) => Math.round(x * 1e6) / 1e6))].sort((a, b) => a - b), out = []; let prev = 0, ret = 0, sum = 0;
    for (const c of cuts) {
      let amt = 0; for (let i = 0; i < P; i++) amt += Math.min(S.tot[i], c) - Math.min(S.tot[i], prev);
      const el = []; for (let i = 0; i < P; i++) if (!S.out[i] && S.tot[i] >= c - 1e-6) el.push(i);
      sum += amt; prev = c;
      if (!el.includes(hero)) continue;
      if (el.length === 1) { ret += amt; continue; }
      const q = el.filter((i) => i !== hero), last = out[out.length - 1];
      if (last && last.el.length === q.length) last.amt += amt; else out.push({ amt, el: q });
    }
    if (S.pot > sum + 1e-6 && out.length) out[out.length - 1].amt += S.pot - sum;   // folded players' chips above every live stack
    return { pots: out, ret };
  }
  // X: { m the policy, hero: his seat, rd: reads by seat, menu, cap(S): bets and raises a street can have, n0: the street
  // now, tilt, last, guard: by street, hero's share of the pot under which he doesn't bet or raise at a later decision,
  // part: the flop's work shared out (fpDeal), n: nodes }.
  function fpAfter(X, S, i) {
    if (S.out[X.hero]) return { k: FP_LOST };
    const P = S.beh.length; let live = 0; for (let j = 0; j < P; j++) if (!S.out[j]) live++;
    if (live === 1) return { k: FP_WON, pot: S.pot };
    const j = fpNextActor(S, i);
    if (j >= 0) return j === X.hero ? fpHeroNode(X, S) : fpOppNode(X, S, j);
    let can = 0; for (let q = 0; q < P; q++) if (!S.out[q] && !S.ai[q]) can++;
    if (S.n === 5 || can < 2) { const L = fpPots(S, X.hero); return { k: FP_SHOW, n: S.n, pots: L.pots, ret: L.ret, live: S.out.map((x, q) => (x || q === X.hero ? -1 : q)).filter((q) => q >= 0) }; }
    const D = fpCopy(S); fpStreet(D, S.n === 0 ? 3 : S.n + 1);
    return { k: FP_DEAL, n: S.n, live: live - 1, pot: S.pot, S: D, to: fpAfter(X, D, P - 1) };
  }
  function fpDo(X, S, i, kind, amt) { const D = fpCopy(S); fpAct(D, i, kind, amt, amt > 0 && amt >= S.beh[i] - 1e-9); return fpAfter(X, D, i); }
  // One action at a node: `add` chips, `up` a bet or raise, L a friend's likelihood of it by hand bin; `to` is the node it
  // leads to, built when it is first asked for (most lines are too rare to be walked).
  class FpStep {
    constructor(X, S, i, kind, add, L) { this.kind = kind; this.add = add; this.up = fpAggr(kind); this.L = L || null; this.f = 0; this.P = this.PT = null; this.X = X; this.S = S; this.i = i; this.at = null; }
    get to() { return this.at || (this.at = fpDo(this.X, this.S, this.i, this.kind, this.add)); }
  }
  function fpHeroNode(X, S) {
    const h = X.hero, fc = Math.max(0, S.cur - S.stg[h]), room = fpRoom(S, h), T = X.menu, o = []; X.n++;
    const put = (kind, amt) => { if (!o.some((q) => q.kind === kind && Math.abs(q.add - amt) < 1e-6)) o.push(new FpStep(X, S, h, kind, amt)); };
    if (fc > 0) {
      put('fold', 0);
      put('call', Math.min(fc, S.beh[h]));
      if (room > fc + 1e-6 && S.nag < X.cap(S)) for (const f of T.raise) { let a = Math.max(2 * fc, fc + f * (S.pot + fc)); if (a >= T.jam * room) a = room; put('raise', a); }
    } else {
      put('check', 0);
      if (room > 1e-6) for (const f of T.bets[S.n]) { let a = Math.max(S.bb, f * S.pot); if (a >= T.jam * room) a = room; put('bet', a); }
    }
    return { k: FP_HERO, o, g: (X.guard && X.guard[S.n]) || 0, s: S.pot };
  }
  // The hand checked down from here for one chip: its value over the ranges' weight is hero's share of the pot.
  const fpDown = (n, live) => ({ k: FP_SHOW, n, pots: [{ amt: 1, el: live }], ret: 0, live });
  // How often his range as it stands takes a step (p by hand bin). Q: his range at the decision (w over the live hands,
  // bin: their bins).
  function fpRate(Q, p) { let z = 0, a = 0; for (let x = 0; x < Q.w.length; x++) { const b = Q.bin[x]; if (b >= Q.K) continue; z += Q.w[x]; a += Q.w[x] * p[b]; } return z > 0 ? a / z : 0; }
  // The step moved in log-odds, the same for every hand, until that range takes it at the rate `to`; only where it takes
  // it more (dir -1) or less (dir 1) than that. What it did goes in Q.used[key]: [from, to].
  function fpToRate(Q, p, to, dir, key) {
    const from = fpRate(Q, p); if (!(from > 0) || !(to > 0 && to < 1) || (dir < 0 ? from <= to : from >= to)) return p;
    const l = Float64Array.from(p, (q) => { const x = fpClip(q, 1e-9, 1 - 1e-9); return Math.log(x / (1 - x)); }), o = new Float64Array(p.length);
    let lo = dir < 0 ? -20 : 0, hi = dir < 0 ? 0 : 20;
    for (let k = 0; k < 50; k++) { const d = (lo + hi) / 2; for (let b = 0; b < o.length; b++) o[b] = fpSig(l[b] + d); if (fpRate(Q, o) > to) hi = d; else lo = d; }
    const r3 = (x) => Math.round(x * 1000) / 1000; (Q.used[key] || (Q.used[key] = [])).push([r3(from), r3(to)]);
    return o;
  }
  // The friend's answers as edges with their likelihood by hand bin.
  function fpOppNode(X, S, i) {
    const m = X.m, rd = X.rd[i], n = S.n, c = fpFacePost(S, i, rd), K = n === 5 ? FP_KR : FP_K, fc = Math.max(0, S.cur - S.stg[i]), room = fpRoom(S, i), e = [], fine = n === X.n0; X.n++;
    const Z = fine ? X.menu.fine : X.menu.coarse, B = (nm) => fpPost(m, nm, c, n);
    // Tada mode's and Mark mode's numbers (X.md, FRIEND_POLICY.modes) at his first action on this street after hero's.
    const Q = X.md && fine && X.md.i === i && !S.act[i] ? X.md : null;
    const edge = (kind, amt, L) => { const q = e.find((x) => x.kind === kind && Math.abs(x.add - amt) < 1e-6); if (q) { for (let k = 0; k < K; k++) q.L[k] += L[k]; return; } e.push(new FpStep(X, S, i, kind, amt, L)); };
    // Takes the share q of what is left in L away from it: the hands that take one way, and those that don't stay in L.
    const part = (L, q) => { const o = new Float64Array(K); for (let k = 0; k < K; k++) { const y = L[k] * q[k]; o[k] = y; L[k] -= y; } return o; };
    if (fc > 0) {
      // T2's odds stand in for his general offset (uF), where they fold him less than it does.
      const pc = Q && Q.odds < 1 ? fpToRate(Q, B('cont'), 1 - oddsScale(1 - fpRate(Q, fpPost(m, 'cont', Object.assign({}, c, { uF: 0 }), n)), Q.odds), 1, 'cont') : B('cont');
      const can = room > fc + 1e-6 && S.nag < X.cap(S), no = new Float64Array(K); for (let k = 0; k < K; k++) no[k] = 1 - pc[k];
      const up = can ? part(pc, B('raise')) : null;
      edge('fold', 0, no); edge('call', Math.min(fc, S.beh[i]), pc);
      if (up) {
        const at = (x) => { let a = Math.max(2 * fc, fc + x * (S.pot + fc)); if (a >= X.menu.jam * room) a = room; return a; }, big = part(up, B('bigR')), over = fine ? part(big, B('overR')) : null;
        edge('raise', at(Z.rs), up); edge('raise', at(fine ? Z.rb : Z.rl), big); if (over) edge('raise', at(Z.ro), over);
      }
    } else if (room > 1e-6) {
      const bet = Q && Q.bet != null ? fpToRate(Q, B('bet'), Q.bet, -1, 'bet') : B('bet'), no = new Float64Array(K), at = (x) => { let a = Math.max(S.bb, x * S.pot); if (a >= X.menu.jam * room) a = room; return a; }; for (let k = 0; k < K; k++) no[k] = 1 - bet[k];
      const big = part(bet, B('big')); edge('check', 0, no);
      if (fine) { const over = part(big, B('over')), tiny = part(bet, B('tiny')); edge('bet', at(Z.tiny), tiny); edge('bet', at(Z.mid), bet); edge('bet', at(Z.big), big); edge('bet', at(Z.over), over); } else { edge('bet', at(Z.small), bet); edge('bet', at(Z.large), big); }
    } else edge('check', 0, new Float64Array(K).fill(1));
    if (n === 5) for (const x of e) if (x.kind === 'bet') x.f = x.add / Math.max(1e-9, S.pot);
    return { k: FP_OPP, i, e, s: S.pot };
  }

  // Plain evaluation, hand by hand and card by card: the reference the fast one is tested against.
  // W: weights over the 1,326 hands by seat (null: not in). board: cards so far. Returns the node's value.
  function fpRefEval(X, nd, W, board, H, memo) {
    const N = NUM_COMBOS, P = W.length, key = board.join(',');
    const B = memo[key] || (memo[key] = { bins: null, cmp: null });
    const mass = (w) => { let z = 0; for (let k = 0; k < N; k++) z += w[k]; return z; };
    if (nd.k === FP_LOST) return 0;
    if (nd.k === FP_WON) return nd.pot;
    if (nd.k === FP_HERO) {
      let z = 1; for (let i = 0; i < P; i++) if (W[i]) z *= mass(W[i]);
      const live = []; W.forEach((w, i) => { if (w) live.push(i); });
      const weak = nd.g > 0 && nd.o.some((o) => o.up) && fpRefEval(X, fpDown(board.length, live), W, board, H, memo) < nd.g * z;
      let v = -Infinity, b = 0; nd.o.forEach((o, x) => { if (weak && o.up) return; const q = fpRefEval(X, o.to, W, board, H, memo) - o.add * z; if (q > v) { v = q; b = x; } });
      if (memo.rec) (nd.best || (nd.best = {}))[key] = b;
      return v;
    }
    if (nd.k === FP_OPP) {
      if (!B.bins) B.bins = fpBins(board);
      let v = 0;
      for (const e of nd.e) {
        const w = new Float64Array(N), o = W[nd.i]; let z = 0;
        for (let k = 0; k < N; k++) if (o[k] > 0) { w[k] = o[k] * e.L[B.bins[k]]; z += w[k]; }
        if (!(z > 0)) continue;
        if (board.length === 5) w.tl = fpTiltOf(X, e.f);
        const V = W.slice(); if (e.kind === 'fold') { V[nd.i] = null; v += z * fpRefEval(X, e.to, V, board, H, memo); } else { V[nd.i] = w; v += fpRefEval(X, e.to, V, board, H, memo); }
      }
      return v;
    }
    const deal = (f) => {
      let J = 0, v = 0; for (let i = 0; i < P; i++) if (W[i]) J++;
      for (let c = 0; c < 52; c++) {
        if (board.includes(c) || H.includes(c)) continue;
        const V = W.map((w) => { if (!w) return null; const q = w.slice(); for (let k = 0; k < N; k++) if (COMBO_HI[k] === c || COMBO_LO[k] === c) q[k] = 0; return q; });
        v += f(V, board.concat(c));
      }
      return v / (52 - board.length - 2 - 2 * J);
    };
    if (nd.k === FP_DEAL) return deal((V, b) => fpRefEval(X, nd.to, V, b, H, memo));
    // Showdown: run the board out if it isn't.
    if (board.length < 5) return deal((V, b) => fpRefEval(X, nd, V, b, H, memo));
    if (!B.cmp) { setBoard(board, 5); const s = scoreHole(H[0], H[1]), q = new Int8Array(N); for (let k = 0; k < N; k++) { if (board.includes(COMBO_HI[k]) || board.includes(COMBO_LO[k])) continue; const x = scoreHole(COMBO_HI[k], COMBO_LO[k]); q[k] = x < s ? 1 : x === s ? 2 : 3; } B.cmp = q; }
    const M = [], A = [], Ti = [];
    if (X.tilt && !B.bins) B.bins = fpBins(board);
    for (let i = 0; i < P; i++) {
      M[i] = 0; A[i] = 0; Ti[i] = 0; if (!W[i]) continue; const w = W[i], tl = X.tilt ? (w.tl != null ? w.tl : fpTiltOf(X, X.n0 === 5 && X.last ? X.last[i] || 0 : 0)) : 0; let y = 0;
      for (let k = 0; k < N; k++) if (w[k] > 0) { const f = tl ? w[k] * Math.exp(tl * (((B.bins[k] >> 1) + 0.5) / FP_KS - 0.5)) : w[k]; M[i] += w[k]; y += f; if (B.cmp[k] === 1) A[i] += f; else if (B.cmp[k] === 2) Ti[i] += f; }
      if (y > 0) { A[i] *= M[i] / y; Ti[i] *= M[i] / y; }
    }
    return fpShare(nd, M, A, Ti);
  }
  // A showdown's value from each live friend's weight (M), the part of it hero beats (A) and ties (T).
  function fpShare(nd, M, A, T) {
    let all = 1; for (const i of nd.live) all *= M[i];
    let v = nd.ret * all;
    for (const p of nd.pots) {
      let e = [1], rest = 1;
      for (const i of nd.live) {
        if (!p.el.includes(i)) { rest *= M[i]; continue; }
        const g = new Array(e.length + 1).fill(0); for (let k = 0; k < e.length; k++) { g[k] += e[k] * A[i]; g[k + 1] += e[k] * T[i]; } e = g;
      }
      let s = 0; for (let k = 0; k < e.length; k++) s += e[k] / (k + 1);
      v += p.amt * s * rest;
    }
    return v;
  }

  // ---- The fast evaluation: live hands only, the river by strength cells ----
  // One board's cards: every hand's place among all hands (as boardStrength), and for the live hands its river cell: 80
  // bins (40 strengths x a pair of its own or not); hands in hero's own strength bin that he beats sit in 80-81, ties in
  // 82-83, blocked ones in 84.
  function fpFive(b5, H, L) {
    const N = NUM_COMBOS, dead = new Uint8Array(52), on = new Uint8Array(13), p = new Float32Array(N).fill(-1), buf = FP_BUF;
    for (let i = 0; i < 5; i++) { buf[i] = b5[i]; dead[b5[i]] = 1; on[b5[i] >> 2] = 1; }
    const bc = evaluate(buf, 5) >> 20; setBoard(buf, 5);
    const E1 = FP_E1, E2 = FP_E2, ent = FP_ENT; E2.fill(0); let ne = 0, cnt = 0;
    for (let k = 0; k < N; k++) {
      const a = COMBO_HI[k], c = COMBO_LO[k]; if (dead[a] || dead[c]) { ent[k] = -1; continue; }
      let e = holeKey(a, c); if (e < 0) e = 169 + k;
      if (E2[e]++ === 0) { E1[e] = scoreHole(a, c); FP_KEY[ne++] = E1[e] * 2048 + e; }
      ent[k] = e; cnt++;
    }
    const key = FP_KEY.subarray(0, ne).sort(), den = Math.max(1, cnt - 1); let i = 0, j = 0;
    while (j < ne) {
      const s = Math.floor(key[j] / 2048); let c = 0, j2 = j; while (j2 < ne && Math.floor(key[j2] / 2048) === s) { c += E2[key[j2] % 2048]; j2++; }
      const q = (i + (c - 1) / 2) / den; for (let x = j; x < j2; x++) FP_EP[key[x] % 2048] = q; i += c; j = j2;
    }
    for (let k = 0; k < N; k++) if (ent[k] >= 0) p[k] = FP_EP[ent[k]];
    if (!H || dead[H[0]] || dead[H[1]]) return { p, cell: null, h: 0 };
    const hk = ent[COMBO_INDEX[H[0] * 52 + H[1]]], hs = E1[hk], bin = (q) => Math.min(FP_KS - 1, Math.floor((Math.round(q * 60000) / 60000) * FP_KS)), h = bin(FP_EP[hk]);
    // A cell per scored entry, then every live hand takes its entry's.
    for (let x = 0; x < ne; x++) {
      const e = key[x] % 2048, s = bin(FP_EP[e]), sc = E1[e]; let f;
      if (e < 169) { const a = (e / 13) | 0, c = e % 13; f = a === c || on[a] || on[c] || (sc >> 20) > bc ? 1 : 0; } else { const a = COMBO_HI[e - 169] >> 2, c = COMBO_LO[e - 169] >> 2; f = a === c || on[a] || on[c] || (sc >> 20) > bc ? 1 : 0; }
      FP_CE[e] = s !== h ? s * 2 + f : sc < hs ? 80 + f : sc === hs ? 82 + f : s * 2 + f;
    }
    const cell = new Uint8Array(L.length); for (let x = 0; x < L.length; x++) { const e = ent[L[x]]; cell[x] = e < 0 ? 84 : FP_CE[e]; }
    return { p, cell, h };
  }
  const FP_BUF = new Int32Array(9), FP_E1 = new Int32Array(169 + 1326), FP_E2 = new Int32Array(169 + 1326), FP_ENT = new Int16Array(1326), FP_KEY = new Float64Array(169 + 1326), FP_EP = new Float64Array(169 + 1326), FP_CE = new Uint8Array(169 + 1326);
  function fpBoards(board, H) {
    const N = NUM_COMBOS, dead = new Uint8Array(52); for (const c of board) dead[c] = 1;
    const cards = []; for (let c = 0; c < 52; c++) if (!dead[c] && c !== H[0] && c !== H[1]) cards.push(c);
    const L = []; for (let k = 0; k < N; k++) { const a = COMBO_HI[k], b = COMBO_LO[k]; if (!dead[a] && !dead[b] && a !== H[0] && a !== H[1] && b !== H[0] && b !== H[1]) L.push(k); }
    const live = Int16Array.from(L), NL = live.length, n0 = board.length, fives = new Map(), fours = new Map(), eqs = new Map(), eqt = new Map(), hiL = live.map((k) => COMBO_HI[k]), loL = live.map((k) => COMBO_LO[k]);
    const toL = (b) => { const o = new Uint16Array(NL); for (let x = 0; x < NL; x++) { const v = b[live[x]]; o[x] = v === 65535 ? FP_K : v; } return o; };
    const base = n0 < 5 ? toL(fpBins(board)) : null;
    const five = (x, y) => { const k = x < y ? x * 52 + y : y * 52 + x; let q = fives.get(k); if (!q) { const b = board.slice(); if (x >= 0) b.push(x); if (y >= 0) b.push(y); fives.set(k, q = fpFive(b, H, live)); } return q; };
    // The bins on the board plus one card, from the river places already worked out (the same numbers as boardStrength).
    const four = (t) => {
      let o = fours.get(t); if (o) return o;
      const b = board.concat(t), st = fpFour(b), sum = new Float64Array(N), cn = new Uint8Array(N);
      for (let c = 0; c < 52; c++) { if (dead[c] || c === t) continue; const p = five(t, c).p; for (let k = 0; k < N; k++) { const v = p[k]; if (v < 0) continue; const d = v - st.hs[k]; if (d > 0) sum[k] += d; cn[k]++; } }
      const pot = st.pot; for (let k = 0; k < N; k++) pot[k] = cn[k] ? sum[k] / cn[k] : 0;
      fours.set(t, o = toL(fpBins(b, st))); return o;
    };
    // The share of the pot hero's hand has against each live hand when the board is run out from here (t: a turn card, or none).
    // tl: each runout's hands weighed by the tilt (eqz the weights' sums, in the same units).
    const eqz = new Map();
    const eq = (t, tl) => {
      const by = tl ? eqt : eqs; let o = by.get(t); if (o) return o; o = new Float64Array(NL); const g = tl ? new Float64Array(NL) : null, f0 = tl ? fpTiltCells(tl) : null;
      if (n0 === 5) { const f = five(-1, -1); fpWins(f, o, 1, f0, g); } else if (n0 === 4) { for (const r of cards) fpWins(five(r, -1), o, 1 / 44, f0, g); } else if (t >= 0) { for (const r of cards) if (r !== t) fpWins(five(t, r), o, 1 / 44, f0, g); }
      else for (const c of cards) { const q = eq(c, tl), y = tl ? eqz.get(c) : null; for (let x = 0; x < NL; x++) if (hiL[x] !== c && loL[x] !== c) { o[x] += q[x] / 45; if (y) g[x] += y[x] / 45; } }
      by.set(t, o); if (tl) eqz.set(t, g); return o;
    };
    return { board, H, cards, live, NL, n0, base, five, four, eq, eqz, hiL, loL, clearT: () => { eqt.clear(); eqz.clear(); } };
  }
  function fpWins(f, o, w, tl, g) {
    const c = f.cell, h2 = f.h * 2;
    if (tl) { for (let x = 0; x < c.length; x++) { const v = c[x]; if (v === 84) continue; const y = w * tl[v < 80 ? v : h2 + (v & 1)]; g[x] += y; if (v < h2 || v === 80 || v === 81) o[x] += y; else if (v === 82 || v === 83) o[x] += y / 2; } return; }
    for (let x = 0; x < c.length; x++) { const v = c[x]; if (v < h2 || v === 80 || v === 81) o[x] += w; else if (v === 82 || v === 83) o[x] += w / 2; }
  }
  // Places on a four-card board (boardStrength's hs, without its look at the next card).
  function fpFour(b) {
    const N = NUM_COMBOS, dead = new Uint8Array(52), sc = new Int32Array(N), va = new Int16Array(N), hs = new Float64Array(N).fill(-1); let n = 0;
    for (let i = 0; i < b.length; i++) { FP_BUF[i] = b[i]; dead[b[i]] = 1; } setBoard(FP_BUF, b.length);
    for (let k = 0; k < N; k++) { const x = COMBO_HI[k], y = COMBO_LO[k]; if (dead[x] || dead[y]) continue; sc[k] = scoreHole(x, y); va[n++] = k; }
    percentiles(sc, va, n, hs); return { hs, pot: new Float64Array(N) };
  }

  // The river part of a tree for one line, each friend's path so far as one likelihood per cell.
  function fpPrepRiver(X, nd, path) {
    if (nd.k === FP_HERO) { for (const o of nd.o) fpPrepRiver(X, o.to, path); return; }
    if (nd.k !== FP_OPP) return;
    for (const e of nd.e) {
      const p = path[nd.i], q = new Float64Array(FP_KR); for (let k = 0; k < FP_KR; k++) q[k] = (p ? p[k] : 1) * e.L[k]; e.P = q;
      if (X.tilt) { const f = fpTiltCells(fpTiltOf(X, e.f)), r = new Float64Array(FP_KR); for (let k = 0; k < FP_KR; k++) r[k] = q[k] * f[k]; e.PT = r; }
      const z = Object.assign({}, path); z[nd.i] = q; fpPrepRiver(X, e.to, z);
    }
  }
  const FP_S = new Float64Array(3);
  // The tilt of friend i's range as it reaches the tree's river: X.last[i] is the size of the river bet he made last (0: none).
  function fpRootTilt(X, i) { if (!X.tilt) return null; const q = X.rt || (X.rt = {}); return q[i] || (q[i] = fpTiltCells(fpTiltOf(X, X.last ? X.last[i] || 0 : 0))); }
  // Weight, beaten and tied weight of the cells c along a path P, hero in strength bin h.
  function fpScan(c, off, P, h, PT) {
    const h2 = h * 2; let a = 0, r = 0;
    if (PT) {
      let m = 0;
      if (P) { for (let k = 0; k < FP_KR; k++) m += c[off + k] * P[k]; m += (c[off + 80] + c[off + 82]) * P[h2] + (c[off + 81] + c[off + 83]) * P[h2 + 1]; } else for (let k = 0; k < 84; k++) m += c[off + k];
      for (let k = 0; k < h2; k++) a += c[off + k] * PT[k];
      for (let k = h2; k < FP_KR; k++) r += c[off + k] * PT[k];
      a += c[off + 80] * PT[h2] + c[off + 81] * PT[h2 + 1]; const t = c[off + 82] * PT[h2] + c[off + 83] * PT[h2 + 1], z = a + r + t > 0 ? m / (a + r + t) : 0;
      FP_S[0] = m; FP_S[1] = a * z; FP_S[2] = t * z; return;
    }
    if (P) {
      for (let k = 0; k < h2; k++) a += c[off + k] * P[k];
      for (let k = h2; k < FP_KR; k++) r += c[off + k] * P[k];
      a += c[off + 80] * P[h2] + c[off + 81] * P[h2 + 1]; const t = c[off + 82] * P[h2] + c[off + 83] * P[h2 + 1];
      FP_S[0] = a + r + t; FP_S[1] = a; FP_S[2] = t; return;
    }
    for (let k = 0; k < h2; k++) a += c[off + k]; for (let k = h2; k < FP_KR; k++) r += c[off + k];
    a += c[off + 80] + c[off + 81]; const t = c[off + 82] + c[off + 83]; FP_S[0] = a + r + t; FP_S[1] = a; FP_S[2] = t;
  }
  // River value with one friend left: m his weight here, w the weight hero beats plus half the ties.
  function fpRiver1(nd, c, h, m, w) {
    switch (nd.k) {
      case FP_LOST: return 0;
      case FP_WON: return nd.pot * m;
      case FP_SHOW: return (nd.pots.length ? nd.pots[0].amt : 0) * w + nd.ret * m;
      case FP_HERO: { let v = -Infinity; const o = nd.o, weak = nd.g > 0 && w < nd.g * m; for (let j = 0; j < o.length; j++) { if (weak && o[j].up) continue; const q = fpRiver1(o[j].to, c, h, m, w) - o[j].add * m; if (q > v) v = q; } return v; }
      default: { let v = 0; const e = nd.e; for (let j = 0; j < e.length; j++) { fpScan(c, 0, e[j].P, h, e[j].PT); const m1 = FP_S[0], w1 = FP_S[1] + FP_S[2] / 2; v += fpRiver1(e[j].to, c, h, m1, w1); } return v; }
    }
  }
  // The same with several: C each friend's cells, M / A / T their weight, beaten and tied part along the path.
  function fpRiverN(nd, C, h, M, A, T, live) {
    switch (nd.k) {
      case FP_LOST: return 0;
      case FP_WON: return nd.pot;
      case FP_SHOW: return fpShare(nd, M, A, T);
      case FP_HERO: { let z = 1; for (let i = 0; i < live.length; i++) z *= M[live[i]]; const weak = nd.g > 0 && fpShare(fpDown(5, live), M, A, T) < nd.g * z; let v = -Infinity; for (const o of nd.o) { if (weak && o.up) continue; const q = fpRiverN(o.to, C, h, M, A, T, live) - o.add * z; if (q > v) v = q; } return v; }
      default: {
        const i = nd.i, m0 = M[i], a0 = A[i], t0 = T[i]; let v = 0;
        for (const e of nd.e) { fpScan(C[i], 0, e.P, h, e.PT); const z = FP_S[0]; if (!(z > 0)) continue; M[i] = z; A[i] = FP_S[1]; T[i] = FP_S[2]; if (e.kind === 'fold') v += z * fpRiverN(e.to, C, h, M, A, T, live.filter((q) => q !== i)); else v += fpRiverN(e.to, C, h, M, A, T, live); }
        M[i] = m0; A[i] = a0; T[i] = t0; return v;
      }
    }
  }
  // Values of `nd` for weights W by seat over B's live hands. at: { t, r } cards dealt since B's board (-1: none).
  function fpEval(X, nd, W, B, t, r) {
    const NL = B.NL, n = B.n0 + (t >= 0 ? 1 : 0) + (r >= 0 ? 1 : 0);
    if (nd.k === FP_LOST) return 0;
    if (nd.k === FP_WON) return nd.pot;
    const live = []; for (let i = 0; i < W.length; i++) if (W[i]) live.push(i);
    const J = live.length;
    if (n === 5) {
      // Into cells.
      const f = B.n0 === 5 ? B.five(-1, -1) : B.n0 === 4 ? B.five(t, -1) : B.five(t, r), cell = f.cell, C = X.C || (X.C = W.map(() => new Float64Array(85))), M = X.M || (X.M = []), A = X.A || (X.A = []), T = X.T || (X.T = []);
      for (const i of live) { const c = C[i], w = W[i]; c.fill(0); for (let x = 0; x < NL; x++) c[cell[x]] += w[x]; fpScan(c, 0, null, f.h, fpRootTilt(X, i)); M[i] = FP_S[0]; A[i] = FP_S[1]; T[i] = FP_S[2]; }
      if (!nd.ready) { fpPrepRiver(X, nd, {}); nd.ready = true; }
      return J === 1 ? fpRiver1(nd, C[live[0]], f.h, M[live[0]], A[live[0]] + T[live[0]] / 2) : fpRiverN(nd, C, f.h, M, A, T, live);
    }
    const mass = (w) => { let z = 0; for (let x = 0; x < NL; x++) z += w[x]; return z; };
    if (nd.k === FP_HERO) {
      let z = 1; for (const i of live) z *= mass(W[i]);
      const weak = nd.g > 0 && nd.o.some((o) => o.up) && fpEval(X, fpDown(n, live), W, B, t, r) < nd.g * z;
      let v = -Infinity; for (const o of nd.o) { if (weak && o.up) continue; const q = fpEval(X, o.to, W, B, t, r) - o.add * z; if (q > v) v = q; }
      return v;
    }
    if (nd.k === FP_OPP) {
      const bin = B.n0 === n ? B.base : B.four(t), i = nd.i, w0 = W[i]; let v = 0;
      const V = W.slice(), w = fpVec(X, NL);
      for (const e of nd.e) {
        const L = e.L; let z = 0;
        for (let x = 0; x < NL; x++) { const b = bin[x], q = b < FP_K ? w0[x] * L[b] : 0; w[x] = q; z += q; }
        if (!(z > 0)) continue;
        if (e.kind === 'fold') { V[i] = null; v += z * fpEval(X, e.to, V, B, t, r); } else { V[i] = w; v += fpEval(X, e.to, V, B, t, r); }
      }
      X.pool.push(w); return v;
    }
    if (nd.k === FP_SHOW && J === 1) {
      // All-in with cards to come against one friend: his hands' equity.
      const w = W[live[0]]; let a = 0, z = 0;
      if (X.tilt) { const q = B.eq(t, X.tilt.c), g = B.eqz.get(t); let y = 0; for (let x = 0; x < NL; x++) { a += w[x] * q[x]; y += w[x] * g[x]; z += w[x]; } a = y > 0 ? a / y * z : 0; }
      else { const q = B.eq(t); for (let x = 0; x < NL; x++) { a += w[x] * q[x]; z += w[x]; } }
      return (nd.pots.length ? nd.pots[0].amt : 0) * a + nd.ret * z;
    }
    // The next card.
    const nx = nd.k === FP_DEAL ? nd.to : nd;
    if (X.part && n === 3) return fpDeal(X, nx, W, B, live);
    const use = B.n0 === 3 && t >= 0 && X.rivers ? X.rivers(t) : B.n0 === 3 && t < 0 && X.turns ? X.turns : null; let v = 0;
    if (n === 4) {
      // On to the river: the weights go straight into cells, no copy needed.
      const list = use ? use.list : B.cards; let k = 0;
      for (const c of list) { if (c === t) continue; v += (use ? use.w[k] : 1) * (B.n0 === 4 ? fpEval(X, nx, W, B, c, -1) : fpEval(X, nx, W, B, t, c)); k++; }
      return v / (52 - n - 2 - 2 * J);
    }
    const V = W.map((w) => (w ? fpVec(X, NL) : null)), list = use ? use.list : B.cards; let k = 0;
    for (const c of list) {
      for (const i of live) { const a = W[i], b = V[i]; for (let x = 0; x < NL; x++) b[x] = B.hiL[x] === c || B.loL[x] === c ? 0 : a[x]; }
      v += (use ? use.w[k] : 1) * fpEval(X, nx, V, B, c, -1); k++;
    }
    for (const i of live) X.pool.push(V[i]);
    return v / (52 - n - 2 - 2 * J);
  }
  function fpVec(X, n) { return (X.pool || (X.pool = [])).pop() || new Float64Array(n); }
  // A flop line's turn cards with the work shared out over workers: X.part { share: { k, of } | null, parts, out, j }. A
  // share adds up its own cards (every of-th one) into `out`, line by line in the order the tree is walked, and its
  // return value means nothing. The final pass walks the same tree, takes each line's sum from the parts and works out
  // the cards nobody sent.
  function fpDeal(X, nx, W, B, live) {
    const P = X.part, of = P.share ? P.share.of : P.parts.length ? P.parts[0].of : 1, j = P.j++, V = W.map((w) => (w ? fpVec(X, B.NL) : null));
    const sum = (mine) => {
      let v = 0;
      B.cards.forEach((c, x) => {
        if (!mine(x % of)) return;
        for (const i of live) { const a = W[i], b = V[i]; for (let q = 0; q < B.NL; q++) b[q] = B.hiL[q] === c || B.loL[q] === c ? 0 : a[q]; }
        v += fpEval(X, nx, V, B, c, -1);
      });
      return v;
    };
    let v = 0;
    if (P.share) P.out[j] = sum((q) => q === P.share.k);
    else {
      const got = new Set();
      for (const q of P.parts) if (q.of === of && q.out && j < q.out.length && !got.has(q.k)) { got.add(q.k); v += q.out[j]; }
      if (got.size < of) v += sum((q) => !got.has(q));
      v /= 52 - 3 - 2 - 2 * live.length;
    }
    for (const i of live) X.pool.push(V[i]);
    return v;
  }

  // ---- Card by card, against a clock ----
  // The same values as fpEval's, made to fit a time limit, for pots with several friends.
  // - Hands with the same weights and the same bin act alike on a street, so they go as groups (about 200, not 1,081).
  // - The street's betting is walked once; every line of it that reaches the next card is kept with its ranges. A line
  //   weighs u = its chance x the pot it makes, over the pot now.
  // - Then the lines are worked out on the next cards, a spread of them (`cards`): sorted by hero's strength with each,
  //   evenly, in pairs from both ends (a round is one pair), so any number of rounds is even too.
  // - A line is worked out on about `per` x u cards: the big ones on every card taken, the rare ones in a round now and
  //   then, spread over the list, and counted for the rounds they stand for. What a line is worth without being worked
  //   out: its pot x hero's exact share (moved by what the others came to). Thousands of rare lines cost as much as they
  //   matter, and nothing is left out of the sum.
  // - What the taken cards do to each friend's share of the pot against hero's hand is known exactly for all cards, and
  //   the difference is taken out of the line's value (cvT, cvR).
  // - An answer that is too rare to matter (its chance times the pot it makes under eps of the pot now) counts with the
  //   nearest answer, and where a whole branch is that rare (thin) hero only checks, calls or folds. Inside a line both
  //   are measured against the line's own weight (rel).
  // most: nodes the street now may have before it is walked again more coarsely; work: lines worked out in all (a line on
  // a card or a pair of them each time), `per` shrinks to it.
  // turn: the settings that differ with one card to come, where the trees are small. rivers: how many after each turn card.
  // until: a time to stop (Date.now()). fixed: the plain divisor for the cards the live friends hold, as fpEval has it (for
  // the tests).
  const FP_WALK = { cards: 32, rivers: 12, per: 64, eps0: 0.001, thin0: 0.004, eps: 0.002, thin: 0.004, rel: 0.02, fit: 0.5, ridge: 0.001, pull: 0.01, cvT: 1, cvR: 1, most: 20000, work: 4000, fixed: false, turn: { cards: 46, per: 128, work: 8000 } };
  function fpGroups(B, W, seats) {
    const NL = B.NL, of = new Int16Array(NL).fill(-1), ids = new Map(), at = [], cnt = [];
    for (let x = 0; x < NL; x++) {
      let on = false, key = '' + B.base[x]; for (const i of seats) { const v = W[i][x]; if (v > 0) on = true; key += '|' + v; }
      if (!on) continue;
      let g = ids.get(key); if (g === undefined) { ids.set(key, g = at.length); at.push(x); cnt.push(0); }
      of[x] = g; cnt[g]++;
    }
    return { n: at.length, of, bin: Uint16Array.from(at, (x) => B.base[x]), cnt: Float64Array.from(cnt), w: W.map((w) => (w ? Float64Array.from(at, (x) => w[x]) : null)) };
  }
  // Rounds of n places in pairs from both ends, in an order that keeps any beginning of it spread like the whole.
  function fpRounds(n) {
    const left = [], o = []; for (let j = 0; j < Math.ceil(n / 2); j++) left.push(j);
    let s = 0; const far = (j) => { const x = (j + 0.5) / n - 0.5; return x * x; };
    while (left.length) { let b = 0; for (let y = 1; y < left.length; y++) if (Math.abs((s + far(left[y])) / (o.length + 1) - 1 / 12) < Math.abs((s + far(left[b])) / (o.length + 1) - 1 / 12) - 1e-12) b = y; const j = left.splice(b, 1)[0]; s += far(j); o.push(j === n - 1 - j ? [j] : [j, n - 1 - j]); }
    return o;
  }
  // roots: the nodes after each of hero's options (null: none). W: weights by seat over B's live hands. opt: FP_WALK's fields,
  // pot (now), share { k, of }: only these rounds, returned as { part }; parts: what the others did. Returns { v: each
  // root's value (as fpEval's), cards: how many were taken } or null when the clock ran out before a round was done.
  function fpWalk(X, roots, W, B, opt) {
    const n0 = B.n0, O = Object.assign({}, FP_WALK, n0 === 4 ? FP_WALK.turn : null, opt), NL = B.NL, P = W.length, seats = []; for (let i = 0; i < P; i++) if (W[i]) seats.push(i);
    const G = n0 < 5 ? fpGroups(B, W, seats) : null, all = B.cards.length, nC = n0 === 5 ? 1 : Math.min(O.cards, all), nR = n0 === 5 ? 1 : n0 === 4 ? nC : Math.min(O.rivers, all - 1);
    const RT = W.map((w, i) => (w ? fpRootTilt(X, i) : null)), up = (o) => o.up; let eps = O.eps0 * O.pot, thin = O.thin0 * O.pot;
    // A friend's range at one point: weights by group, their sum z, and once it meets a river his cells on the rivers taken.
    const now = { cap: G ? G.n : 0, free: [] }, next = { cap: NL, free: [] };
    const take = (p) => { const x = p.free.pop() || { p, w: new Float64Array(p.cap), z: 0, ok: new Uint8Array(nR), C: null, S: null, ex: -1, sa: -1, on: null, tab: -3 }; return x; };
    const clean = (x, z) => { x.z = z; x.ok.fill(0); x.ex = -1; x.sa = -1; x.on = null; x.tab = -3; return x; };
    const st = new Float64Array(4096), ob = new Array(4096); let sp = 0;
    // The table in use: groups on the turn card taken (par: the flop's group, bin, cnt) and the rivers taken after it.
    const T = { id: -2, n: 0, par: new Int16Array(NL), bin: new Uint16Array(NL), cnt: new Float64Array(NL), nr: 0, all: 46, h: new Uint8Array(nR), at: new Int32Array(nR + 1), s: new Uint16Array(nR * NL), c: new Uint8Array(nR * NL), k: new Float64Array(nR * NL), a: new Float64Array(NL), g: new Float64Array(NL), e: new Float64Array(NL) };
    const sub = new Int16Array(NL), tmp = new Int32Array(NL * 84), me = COMBO_INDEX[B.H[0] * 52 + B.H[1]];
    const sums = (q, to, of, n) => { to.fill(0, 0, n); for (let x = 0; x < NL; x++) { const s = of[x]; if (s >= 0) to[s] += q[x]; } };
    const table = (t) => {
      const bins = t < 0 ? B.base : B.four(t), ids = new Map(); let n = 0; T.id = t;
      for (let x = 0; x < NL; x++) {
        const g = G.of[x], b = bins[x]; if (g < 0 || b >= FP_K) { sub[x] = -1; continue; }
        const key = g * FP_K + b; let s = ids.get(key); if (s === undefined) { ids.set(key, s = n++); T.par[s] = g; T.bin[s] = b; T.cnt[s] = 0; }
        sub[x] = s; T.cnt[s]++;
      }
      T.n = n;
      const five = (r) => (t < 0 ? B.five(r, -1) : B.five(t, r)); let R = B.cards.filter((c) => c !== t); T.all = R.length;
      R = R.map((r) => [five(r).p[me], r]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((q) => q[1]);
      if (nR < R.length) { const o = []; for (let k = 0; k < nR; k++) o.push(R[Math.floor((k + 0.5) * R.length / nR)]); R = o; }
      T.nr = R.length; let m = 0;
      for (let j = 0; j < T.nr; j++) {
        const f = five(R[j]), cell = f.cell, m0 = m; T.at[j] = m; T.h[j] = f.h;
        for (let x = 0; x < NL; x++) { const s = sub[x], q = cell[x]; if (s < 0 || q === 84) continue; const id = s * 84 + q; let y = tmp[id]; if (y === 0) { T.s[m] = s; T.c[m] = q; T.k[m] = 0; tmp[id] = y = ++m; } T.k[y - 1]++; }
        for (let y = m0; y < m; y++) tmp[T.s[y] * 84 + T.c[y]] = 0;
      }
      T.at[T.nr] = m;
      sums(B.eq(t), T.e, sub, n); if (X.tilt) { sums(B.eq(t, X.tilt.c), T.a, sub, n); sums(B.eqz.get(t), T.g, sub, n); }
    };
    // His weight by river cell on the table's river j, with the weight hero beats and ties at a showdown (S: weight, beaten,
    // tied, and the plain share for the control).
    const cell = (o, i, j) => {
      if (o.ok[j]) return; o.ok[j] = 1; if (!o.C) { o.C = new Float64Array(nR * 84); o.S = new Float64Array(nR * 4); }
      const C = o.C, S = o.S, w = o.w, off = j * 84, h2 = T.h[j] * 2; C.fill(0, off, off + 84);
      for (let e = T.at[j], e1 = T.at[j + 1]; e < e1; e++) C[off + T.c[e]] += T.k[e] * w[T.s[e]];
      fpScan(C, off, null, T.h[j], RT[i]); S[j * 4] = FP_S[0]; S[j * 4 + 1] = FP_S[1]; S[j * 4 + 2] = FP_S[2];
      let y = 0; for (let k = 0; k < h2; k++) y += C[off + k]; S[j * 4 + 3] = y + C[off + 80] + C[off + 81] + (C[off + 82] + C[off + 83]) / 2;
    };
    const cells = (o, i) => { if (o.sa >= 0) return; let y = 0, z = 0; for (let j = 0; j < T.nr; j++) { cell(o, i, j); z += o.S[j * 4]; y += o.S[j * 4 + 3]; } o.sa = z > 0 ? y / z : 0; };
    // His plain share of a pot against hero's hand over all the cards to come (e: by group).
    const exact = (o, e, n) => { if (o.ex >= 0) return o.ex; let a = 0; for (let s = 0; s < n; s++) a += o.w[s] * e[s]; return (o.ex = o.z > 0 ? a / o.z : 0); };
    const cvR = O.cvR && n0 === 3 && nR < all - 1 ? O.cvR : 0, cvT = O.fixed ? 0 : O.cvT;
    // Which answers at a friend's node are walked (bits), from their weights st[b..] and the chance q of getting here with
    // everyone else's; and the walked one that stands in for one that isn't.
    const kept = (nd, b, q) => { const e = nd.e, n = e.length; let k = 0, x = 0; for (let j = 0; j < n; j++) { const m = st[b + j]; if (m > st[b + x]) x = j; if (m > 0 && q * m * (nd.s + 2 * e[j].add) >= eps) k |= 1 << j; } return k || (st[b + x] > 0 ? 1 << x : 0); };
    const forIt = (nd, b, j, k) => {
      const e = nd.e, n = e.length; let x = -1; const most = (from) => { for (let y = from; y < n; y++) if (k >> y & 1 && (x < 0 || st[b + y] > st[b + x])) x = y; return x; };
      const first = e[0].kind === 'fold' ? 2 : 1;
      if (j >= first) { if (most(first) >= 0) return x; if (k >> (first - 1) & 1) return first - 1; } else if (first === 2 && j === 0 && k & 2) return 1;
      return most(0);
    };
    const likely = (e, p) => { const L = e.L; if (p) { const q = new Float64Array(FP_KR); for (let k = 0; k < FP_KR; k++) q[k] = p[k] * L[k]; e.P = q; } else e.P = L; if (X.tilt) { const f = fpTiltCells(fpTiltOf(X, e.f)), r = new Float64Array(FP_KR); for (let k = 0; k < FP_KR; k++) r[k] = e.P[k] * f[k]; e.PT = r; } };
    // One river, one friend left: his cells from off, hero in strength bin h, m his weight, w the part hero beats (ties
    // half), p his likelihoods on this street so far, F the chance of the folds before.
    const riv1 = (nd, C, off, h, m, w, p, F) => {
      switch (nd.k) {
        case FP_LOST: return 0;
        case FP_WON: return nd.pot * m;
        case FP_SHOW: return (nd.pots.length ? nd.pots[0].amt : 0) * w + nd.ret * m;
        case FP_HERO: {
          let v = -Infinity; const o = nd.o, few = (nd.g > 0 && w < nd.g * m) || F * m * nd.s < thin;
          for (let j = 0; j < o.length; j++) { if (few && o[j].up) continue; const q = riv1(o[j].to, C, off, h, m, w, p, F) - o[j].add * m; if (q > v) v = q; }
          return v;
        }
        default: {
          const e = nd.e, n = e.length, b = sp; sp += 2 * n;
          for (let j = 0; j < n; j++) { if (!e[j].P) likely(e[j], p); fpScan(C, off, e[j].P, h, e[j].PT); st[b + j] = FP_S[0]; st[b + n + j] = FP_S[1] + FP_S[2] / 2; }
          const k = kept(nd, b, F), every = (1 << n) - 1; let v = 0;
          if (k === every) for (let j = 0; j < n; j++) v += riv1(e[j].to, C, off, h, st[b + j], st[b + n + j], e[j].P, F);
          else if (k) {
            const f = [0, 0, 0, 0, 0, 0]; for (let j = 0; j < n; j++) if (!(k >> j & 1) && st[b + j] > 0) f[forIt(nd, b, j, k)] += st[b + j];
            for (let j = 0; j < n; j++) if (k >> j & 1) v += riv1(e[j].to, C, off, h, st[b + j], st[b + n + j], e[j].P, F) * (1 + f[j] / st[b + j]);
          }
          sp = b; return v;
        }
      }
    };
    // The same with several: M / A / Ti by seat their weight, beaten and tied part along the path, C their cells, Pa their
    // likelihoods on this street, on who is still in.
    const M = new Float64Array(P), A = new Float64Array(P), Ti = new Float64Array(P), Ce = W.map(() => null), Pa = W.map(() => null), on = new Uint8Array(P);
    const rivN = (nd, off, h, J, F) => {
      switch (nd.k) {
        case FP_LOST: return 0;
        case FP_WON: return nd.pot;
        case FP_SHOW: return fpShareN(nd, M, A, Ti);
        case FP_HERO: {
          let z = 1; for (let i = 0; i < P; i++) if (on[i]) z *= M[i];
          let v = -Infinity; const o = nd.o, few = F * z * nd.s < thin || (nd.g > 0 && fpShareN(nd.dn || (nd.dn = fpDown(5, seats.filter((i) => on[i]))), M, A, Ti) < nd.g * z);
          for (let j = 0; j < o.length; j++) { if (few && o[j].up) continue; const q = rivN(o[j].to, off, h, J, F) - o[j].add * z; if (q > v) v = q; }
          return v;
        }
        default: {
          const i = nd.i, e = nd.e, n = e.length, b = sp, m0 = M[i], a0 = A[i], t0 = Ti[i], p0 = Pa[i], C = Ce[i]; sp += 3 * n; let q = F;
          for (let j = 0; j < P; j++) if (on[j] && j !== i) q *= M[j];
          for (let j = 0; j < n; j++) { if (!e[j].P) likely(e[j], p0); fpScan(C, off, e[j].P, h, e[j].PT); st[b + j] = FP_S[0]; st[b + n + j] = FP_S[1]; st[b + 2 * n + j] = FP_S[2]; }
          const k = kept(nd, b, q); let v = 0, f = null;
          if (k !== (1 << n) - 1) { f = [0, 0, 0, 0, 0, 0]; if (k) for (let j = 0; j < n; j++) if (!(k >> j & 1) && st[b + j] > 0) f[forIt(nd, b, j, k)] += st[b + j]; }
          for (let j = 0; j < n; j++) {
            if (!(k >> j & 1) || !(st[b + j] > 0)) continue; const z = st[b + j], x = f ? 1 + f[j] / z : 1;
            if (e[j].kind === 'fold') {
              on[i] = 0;
              if (J === 2) { let y = 0; while (!on[y]) y++; v += x * z * riv1(e[j].to, Ce[y], off, h, M[y], A[y] + Ti[y] / 2, Pa[y], F * z); } else v += x * z * rivN(e[j].to, off, h, J - 1, F * z);
              on[i] = 1;
            } else { M[i] = z; A[i] = st[b + n + j]; Ti[i] = st[b + 2 * n + j]; Pa[i] = e[j].P; v += x * rivN(e[j].to, off, h, J, F); }
          }
          M[i] = m0; A[i] = a0; Ti[i] = t0; Pa[i] = p0; sp = b; return v;
        }
      }
    };
    // A line's value on the table's river j, the weight there left in RM.
    let RM = 0;
    const atRiver = (nx, V, J, F, j) => {
      const off = j * 84;
      if (J === 1) { let i = 0; while (!V[i]) i++; const o = V[i], S = o.S, m = S[j * 4]; RM = m; return m > 0 ? riv1(nx, o.C, off, T.h[j], m, S[j * 4 + 1] + S[j * 4 + 2] / 2, null, F) : 0; }
      let m = 1; for (let i = 0; i < P; i++) { on[i] = V[i] ? 1 : 0; if (V[i]) { const S = V[i].S; Ce[i] = V[i].C; Pa[i] = null; M[i] = S[j * 4]; A[i] = S[j * 4 + 1]; Ti[i] = S[j * 4 + 2]; m *= M[i]; } }
      RM = m; return m > 0 ? rivN(nx, off, T.h[j], J, F) : 0;
    };
    // A turn line's value over the rivers taken. pot: what is in the middle (cvR).
    const river = (nx, V, J, F, pot) => {
      const nr = T.nr; let sum = 0, mass = 0, z = 1, c = 0;
      for (let i = 0; i < P; i++) if (V[i]) { cells(V[i], i); z *= V[i].z; }
      for (let j = 0; j < nr; j++) { const v = atRiver(nx, V, J, F, j); if (RM > 0) { mass += RM; sum += v; } }
      if (O.fixed) return sum * T.all / nr / (T.all - 2 * J);
      if (!(mass > 0)) return 0;
      if (cvR) for (let i = 0; i < P; i++) if (V[i]) { let k = 1; for (let j = 0; j < P; j++) if (V[j] && j !== i) k *= exact(V[j], T.e, T.n); c += k * (exact(V[i], T.e, T.n) - V[i].sa); }
      return z * (sum / mass + cvR * pot * c);
    };
    const potOf = (nd) => { let a = 0; for (const p of nd.pots) a += p.amt; return a; };
    // All-in against one friend with cards to come: his groups' equity (a: beaten part, g: its weight, by group).
    const allIn = (nd, o, a, g, e, n) => { let x = 0, y = 0; if (X.tilt) { for (let s = 0; s < n; s++) { x += o.w[s] * a[s]; y += o.w[s] * g[s]; } x = y > 0 ? x / y * o.z : 0; } else for (let s = 0; s < n; s++) x += o.w[s] * e[s]; return (nd.pots.length ? nd.pots[0].amt : 0) * x + nd.ret * o.z; };
    // The turn, on the table's card.
    const turn = (nd, V, J, F) => {
      switch (nd.k) {
        case FP_LOST: return 0;
        case FP_WON: return nd.pot;
        case FP_DEAL: return river(nd.to, V, J, F, nd.pot);
        case FP_SHOW: if (J === 1) { let i = 0; while (!V[i]) i++; return allIn(nd, V[i], T.a, T.g, T.e, T.n); } return river(nd, V, J, F, potOf(nd));
        case FP_HERO: {
          let z = 1; for (let i = 0; i < P; i++) if (V[i]) z *= V[i].z;
          if (!(z > 0)) return 0;
          let v = -Infinity; const o = nd.o, few = F * z * nd.s < thin || (nd.g > 0 && o.some(up) && turn(nd.dn || (nd.dn = fpDown(4, seats.filter((i) => V[i]))), V, J, F) < nd.g * z);
          for (let j = 0; j < o.length; j++) { if (few && o[j].up) continue; const q = turn(o[j].to, V, J, F) - o[j].add * z; if (q > v) v = q; }
          return v;
        }
        default: {
          const i = nd.i, o = V[i], b = answers(next, nd, V, F, T.n, T.bin, T.cnt), e = nd.e, n = e.length; let v = 0;
          for (let j = 0; j < n; j++) { const x = ob[b + j]; if (!x || !(x.z > 0)) continue; if (e[j].kind === 'fold') { V[i] = null; v += x.z * turn(e[j].to, V, J - 1, F * x.z); } else { V[i] = x; v += turn(e[j].to, V, J, F); } }
          V[i] = o; for (let j = 0; j < n; j++) if (ob[b + j]) { next.free.push(ob[b + j]); ob[b + j] = null; } sp = b; return v;
        }
      }
    };
    // A friend's range split over his answers (ob[b..], a rare one's hands with the answer that stands in for it).
    const answers = (pl, nd, V, F, ng, bin, cnt) => {
      const i = nd.i, w0 = V[i].w, e = nd.e, n = e.length, b = sp; sp += n; let q = F; for (let j = 0; j < P; j++) if (V[j] && j !== i) q *= V[j].z;
      for (let j = 0; j < n; j++) { const x = take(pl), w = x.w, L = e[j].L; let z = 0; for (let s = 0; s < ng; s++) { const y = w0[s] * L[bin[s]]; w[s] = y; z += y * cnt[s]; } clean(x, z); ob[b + j] = x; st[b + j] = z; }
      const k = kept(nd, b, q);
      if (k !== (1 << n) - 1) for (let j = 0; j < n; j++) {
        if (k >> j & 1) continue; const x = ob[b + j]; ob[b + j] = null;
        if (k && x.z > 0) { const y = ob[b + forIt(nd, b, j, k)]; for (let s = 0; s < ng; s++) y.w[s] += x.w[s]; y.z += x.z; }
        pl.free.push(x);
      }
      return b;
    };
    if (n0 === 5) {
      const f = B.five(-1, -1), h = f.h; let one = -1; eps = O.eps * O.pot; thin = O.thin * O.pot;
      for (const i of seats) { const C = Ce[i] = new Float64Array(84), w = W[i]; for (let x = 0; x < NL; x++) if (f.cell[x] !== 84) C[f.cell[x]] += w[x]; fpScan(C, 0, null, h, RT[i]); M[i] = FP_S[0]; A[i] = FP_S[1]; Ti[i] = FP_S[2]; on[i] = 1; one = i; }
      return { v: roots.map((r) => (!r ? null : seats.length === 1 ? riv1(r, Ce[one], 0, h, M[one], A[one] + Ti[one] / 2, null, 1) : rivN(r, 0, h, seats.length, 1))), cards: 1 };
    }
    const V0 = G.w.map((w) => { if (!w) return null; const x = take(now); let z = 0; for (let s = 0; s < G.n; s++) { x.w[s] = w[s]; z += w[s] * G.cnt[s]; } return clean(x, z); });
    // The street now: every line as a sum over answers (s), the best of hero's options (o, their chips c; g his share if
    // checked down, under gz no bet or raise), a number (v), or a line to the next card (l), with all-ins against one
    // friend known exactly.
    const E3 = new Float64Array(G.n), A3 = new Float64Array(G.n), G3 = new Float64Array(G.n);
    sums(B.eq(-1), E3, G.of, G.n); if (X.tilt) { sums(B.eq(-1, X.tilt.c), A3, G.of, G.n); sums(B.eqz.get(-1), G3, G.of, G.n); }
    const lines = []; let seen = 0;
    const street = (nd, V, J, F, s0) => {
      if (nd.k === FP_LOST || ++seen > O.most) return { v: 0 };
      if (nd.k === FP_WON) return { v: nd.pot };
      let z = 1; for (let i = 0; i < P; i++) if (V[i]) z *= V[i].z;
      if (!(z > 0)) return { v: 0 };
      if (nd.k === FP_HERO) {
        const few = F * z * nd.s < thin, g = nd.g > 0 && !few && nd.o.some(up) ? street(nd.dn || (nd.dn = fpDown(n0, seats.filter((i) => V[i]))), V, J, F, nd.s) : null;
        return { g, gz: nd.g * z, o: nd.o.filter((o) => !(few && o.up)).map((o) => ({ x: street(o.to, V, J, F), c: o.add * z, up: o.up })) };
      }
      if (nd.k === FP_OPP) {
        const i = nd.i, o = V[i], b = answers(now, nd, V, F, G.n, G.bin, G.cnt), e = nd.e, n = e.length, s = [];
        for (let j = 0; j < n; j++) { const x = ob[b + j]; if (!x || !(x.z > 0)) continue; if (e[j].kind === 'fold') { V[i] = null; s.push({ f: x.z, x: street(e[j].to, V, J - 1, F * x.z) }); } else { V[i] = x; s.push({ f: 1, x: street(e[j].to, V, J, F) }); } }
        V[i] = o; sp = b; for (let j = 0; j < n; j++) ob[b + j] = null;   // the ranges stay with their lines
        return { s };
      }
      if (nd.k === FP_SHOW && J === 1) { let i = 0; while (!V[i]) i++; return { v: allIn(nd, V[i], A3, G3, E3, G.n) }; }
      const pot = nd.k === FP_DEAL ? nd.pot : potOf(nd), x = new Float64Array(11), pr = V.reduce((a, o) => (o ? a * exact(o, E3, G.n) : a), 1);
      // What its value may hang on besides the pot and hero's share: who is left, the chips behind, hero's place in the order,
      // who bet last.
      x[Math.min(J, 3) - 1] = 1; x[J === 1 ? 3 : 4] = pr;
      if (nd.k === FP_DEAL) { const D = nd.S, h = X.hero; let m = 0, y = 0; for (let i = 0; i < P; i++) if (V[i]) { m = Math.max(m, D.beh[i]); if (i < h) y++; } m = Math.min(1, Math.min(D.beh[h], m) / pot); x[5] = m; x[6] = m * pr; x[7] = y / J; if (D.prev === h) x[8] = 1; else if (D.prev >= 0 && V[D.prev]) x[9] = 1; } else x[10] = 1;
      const l = { share: pr, x, nd: nd.k === FP_DEAL ? nd.to : nd, V: V.slice(), J, F, z, pot, u: F * z * (s0 || pot) / O.pot, p: 1, at: 0, k: 0, c: 0, sv: 0 }; lines.push(l); return { l };
    };
    let tops = null; for (;;) { tops = roots.map((r) => (r ? street(r, V0.slice(), seats.length, 1) : null)); if (seen <= O.most) break; seen = 0; lines.length = 0; eps *= 3; thin *= 3; }
    const nL = lines.length;
    // How often each line is worked out: a round's chance p, and its place in a systematic sample down the list.
    let sum = 0, per = O.per, need = 0; for (const l of lines) need += Math.min(nC, per * l.u); if (need > O.work) per *= O.work / need;
    for (const l of lines) { l.p = Math.min(1, per * l.u / nC); l.at = sum - Math.floor(sum); sum = l.at + l.p; }
    const hit = (l, r) => l.p >= 1 || Math.floor(l.at + l.p * (r + 1)) > Math.floor(l.at + l.p * r);
    // The next cards taken, by hero's strength with each, and the rounds.
    const rounds = fpRounds(nC), S = O.share || null, did = []; let by = null;
    if (n0 === 4) table(-1); else by = B.cards.map((c) => { const q = B.eq(c); let a = 0, z = 0; for (const i of seats) { const w = W[i]; for (let x = 0; x < NL; x++) if (B.hiL[x] !== c && B.loL[x] !== c) { a += w[x] * q[x]; z += w[x]; } } return [z > 0 ? a / z : 0, c]; }).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((q) => q[1]);
    const cardAt = (j) => by[nC < all ? Math.floor((j + 0.5) * all / nC) : j];
    // A line's range on this turn card.
    const lift = (o) => { if (o.tab === T.id) return o.on; const x = o.on || take(next), w = o.w; let z = 0; for (let s = 0; s < T.n; s++) { const y = w[T.par[s]]; x.w[s] = y; z += y * T.cnt[s]; } clean(x, z); o.on = x; o.tab = T.id; return x; };
    const work = (l, j) => {
      let v, m = 1; const c = P;
      eps = O.pot * Math.min(O.eps, O.rel * l.u); thin = O.pot * Math.min(O.thin, 2 * O.rel * l.u);
      if (n0 === 3) { const V = l.V.map((o) => (o ? lift(o) : null)); for (let i = 0; i < c; i++) if (V[i]) { m *= V[i].z; l.tc[2 * i] += exact(V[i], T.e, T.n) * V[i].z; l.tc[2 * i + 1] += V[i].z; } v = m > 0 ? turn(l.nd, V, l.J, l.F) : 0; }
      else { for (let i = 0; i < c; i++) if (l.V[i]) { cell(l.V[i], i, j); l.tc[2 * i] += l.V[i].S[4 * j + 3]; l.tc[2 * i + 1] += l.V[i].S[4 * j]; } v = atRiver(l.nd, l.V, l.J, l.F, j); m = RM; }
      l.tv += v; l.tm += m; if (O.rec) (l.rec || (l.rec = [])).push([j, v, m]);
    };
    // One round's numbers, line by line: value, weight, and each friend's share and weight (the control).
    const late = () => O.until && Date.now() > O.until, data = [], wide = 2 + 2 * P;
    for (const q of O.parts || []) for (let y = 0; q && y < q.did.length; y++) if (q.n === nL && !did.includes(q.did[y])) { did.push(q.did[y]); data.push(q.data[y]); }
    for (let r = S ? S.k : 0; r < rounds.length; r += S ? S.of : 1) {
      if (did.includes(r)) continue; if (late() && did.length) break;
      const L = lines.filter((l) => hit(l, r)); let out = false; for (const l of L) { l.tv = l.tm = 0; l.tc = new Float64Array(2 * P); }
      for (const j of rounds[r]) { if (n0 === 3) table(cardAt(j)); for (const l of L) { if (late()) { out = true; break; } work(l, j); } if (out) break; }
      if (out) break;
      const d = new Float64Array(L.length * wide); let e = 0; for (const l of L) { d[e++] = l.tv; d[e++] = l.tm; for (let x = 0; x < 2 * P; x++) d[e++] = l.tc[x]; } did.push(r); data.push(d);
    }
    if (S) return { part: { k: S.k, of: S.of, n: nL, did, data }, lines };
    if (!did.length && nL) return null;
    let cards = 0; for (const r of did) cards += rounds[r].length;
    if (O.fixed) { did.forEach((r, y) => { let e = 0; for (const l of lines) if (hit(l, r)) { l.sv += data[y][e]; e += wide; } }); for (const l of lines) l.v = l.sv * all / cards / (all - 2 * l.J); } else {
      // Each line's value. d: what a round's cards came to over hero's share, per chip of the pot. In every round a plane
      // through the d's by the lines' features (b): a line not worked out is worth the mean of the planes, one worked out in
      // some rounds that and what it had over the planes there, steadied when they were few (fit).
      const nF = 11, w1 = nF + 1, pl = [], mean = new Float64Array(nF), all1 = new Float64Array(nF * w1), D = did.map(() => []); let tw = 0, tm = 0;
      const plus = (Q, x, w, d) => { for (let p = 0; p < nF; p++) if (x[p]) { const y = w * x[p]; for (let q = 0; q < nF; q++) Q[p * w1 + q] += y * x[q]; Q[p * w1 + nF] += y * d; } };
      did.forEach((r, y) => {
        const Q = new Float64Array(nF * w1), q = data[y]; let e = -wide, w0 = 0, ma = 0;
        for (const l of lines) {
          if (!hit(l, r)) continue; e += wide; const m = q[e + 1]; if (!(m > 0)) { D[y].push(null); continue; }
          let c = 0; if (cvT) for (let i = 0; i < P; i++) if (l.V[i]) { let k = 1; for (let j = 0; j < P; j++) if (l.V[j] && j !== i) k *= exact(l.V[j], E3, G.n); const g = q[e + 3 + 2 * i]; c += k * (exact(l.V[i], E3, G.n) - (g > 0 ? q[e + 2 + 2 * i] / g : 0)); }
          const d = q[e] / m / l.pot + cvT * c - l.share, w = l.u / l.p; D[y].push(d); plus(Q, l.x, w, d); plus(all1, l.x, w, d); w0 += w; ma += w * m / l.z;
        }
        tw += w0; pl.push({ Q, w: w0, m: w0 > 0 ? ma / w0 : 0 }); tm += w0 > 0 ? ma / w0 : 0;
      });
      const b0 = fpSolve(all1.slice(), nF, O.ridge * tw);
      for (const p of pl) { for (let a = 0; a < nF; a++) p.Q[a * w1 + nF] += O.pull * p.w * b0[a]; p.b = fpSolve(p.Q, nF, O.pull * p.w); for (let a = 0; a < nF; a++) mean[a] += p.b[a] * (tm > 0 ? p.m / tm : 1 / pl.length); }
      const dot = (b, x) => { let m = 0; for (let a = 0; a < nF; a++) m += b[a] * x[a]; return m; };
      did.forEach((r, y) => { let e = 0; for (const l of lines) if (hit(l, r)) { const d = D[y][e++]; if (d !== null) { l.sv += d - dot(pl[y].b, l.x); l.k++; l.c += rounds[r].length; } } });
      for (const l of lines) { l.m = dot(mean, l.x); l.r = l.k ? l.sv / l.k : 0; l.v = l.z * l.pot * (l.share + l.m + l.r * (l.k ? l.k / (l.k + O.fit * (1 - l.c / all)) : 0)); }
    }
    const total = (x) => { if (x.l) return x.l.v; if (x.s) { let v = 0; for (const y of x.s) v += y.f * total(y.x); return v; } if (x.o) { const weak = x.g && total(x.g) < x.gz; let v = -Infinity; for (const y of x.o) if (!(weak && y.up)) v = Math.max(v, total(y.x) - y.c); return v; } return x.v; };
    return { v: tops.map((x) => (x ? total(x) : null)), cards, lines, tops, total, G, T };
  }
  // Solves the n equations Q (rows of n + 1) with `r` added on the diagonal.
  function fpSolve(Q, n, r) {
    const w = n + 1, o = new Float64Array(n); for (let a = 0; a < n; a++) Q[a * w + a] += r + 1e-12;
    for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) { const f = Q[b * w + a] / Q[a * w + a]; if (f) for (let c = a; c <= n; c++) Q[b * w + c] -= f * Q[a * w + c]; }
    for (let a = n - 1; a >= 0; a--) { let v = Q[a * w + n]; for (let c = a + 1; c < n; c++) v -= Q[a * w + c] * o[c]; o[a] = v / Q[a * w + a]; }
    return o;
  }
  // fpShare without its lists.
  const FP_E = new Float64Array(12), FP_G = new Float64Array(12);
  function fpShareN(nd, M, A, T) {
    const live = nd.live, L = live.length; let v = 0;
    if (nd.ret) { v = nd.ret; for (let x = 0; x < L; x++) v *= M[live[x]]; }
    for (let y = 0; y < nd.pots.length; y++) {
      const p = nd.pots[y], el = p.el, n = el.length;
      if (n === 2 && L === 2) { const i = el[0], j = el[1]; v += p.amt * (A[i] * A[j] + (A[i] * T[j] + T[i] * A[j]) / 2 + T[i] * T[j] / 3); continue; }
      let rest = 1, d = 1; FP_E[0] = 1;
      for (let x = 0; x < L; x++) {
        const i = live[x]; if (n < L && !el.includes(i)) { rest *= M[i]; continue; }
        FP_G[0] = FP_E[0] * A[i]; for (let k = 1; k < d; k++) FP_G[k] = FP_E[k] * A[i] + FP_E[k - 1] * T[i]; FP_G[d] = FP_E[d - 1] * T[i]; d++; for (let k = 0; k < d; k++) FP_E[k] = FP_G[k];
      }
      let s = 0; for (let k = 0; k < d; k++) s += FP_E[k] / (k + 1);
      v += p.amt * s * rest;
    }
    return v;
  }

  // ---- Before the flop ----
  // The same model before the flop (FRIEND_POLICY.preflop). His opponents' cards are dealt from the
  // ranges the policy leaves them: against one of them every class of hands, with several `deals` joint deals (each friend's
  // draws spread evenly over his range, card removal exact) with `boards` boards each. A friend's answer depends on his own
  // cards and the public state, so a line's weight on a deal is the product of the answers along it, and hero takes his
  // best option on average at each later decision. Lines under `eps` of the whole are folded into the next one.
  // The friends' raises by the policy's size classes, at their mean in the logs (1,253 opens, 428 re-raises): opens in big
  // blinds, re-raises x the bet they face (the first class smaller from the third raise on), the biggest class all-in
  // `openJam` / `reJam` of the time, and always once the size takes `jam` of what can be put in.
  // A flop is worth the pots by hero's share if they were checked down plus what the betting brings him (fpFlopEdge; `flop`,
  // or the two flat numbers `edge` when it is null). `tilt`: friends with more than `from` big blinds in hold stronger
  // hands than the policy's ranges say (hands shown at a showdown): weighed by exp(c ln(chips in / from) (S - 0.5)) by class
  // where the pots are shared out. `later`: hero raises at a later decision only with that many fair shares of the pot.
  // `tiny`: facing less than that share of the pot (his call over the pot after it) a friend's folds shrink with the price.
  // The model knows few such spots (friends with chips in folded 1 of 11 under a tenth of the pot, 1 of 27 under 0.15) and
  // let them fold a sixth of the time to an all-in one chip over the call.
  const FP_PF = {
    deals: 1600, boards: 14, eps: 0.0015, cap: 5, open: [3.3, 5.6, 21], openJam: 0.5, re: [1.85, 3.4, 8.7], re2: 1.55, reJam: 0.62, jam: 0.6,
    raise: 1, heroJam: 0.45, later: 1.6, tiny: 0.1, tilt: { c: 1.1, from: 15 }, edge: [0.06, 0.1],
    flop: { one: 0.24, x: 0.05, xp: 0.349, n: -0.071, conn: 0.108, su: 0.064, hr: -0.145, fr: -0.171, ip: 0.044, rr: -0.066 },
  };
  const fpCopyPre = (S) => { const D = fpCopy(S), p = S.pre; D.pre = { raises: p.raises, limps: p.limps, callers: p.callers, seq: p.seq.map((q) => q.slice()), top: p.top.slice(), blind: p.blind }; return D; };
  function fpDoPre(S, i, kind, amt) { const D = fpCopyPre(S); fpAct(D, i, kind, amt, amt > 0 && amt >= S.beh[i] - 1e-9); return D; }
  // All 1,326 hands from the worst starting hand to the best: the order the draws are spread along.
  let FP_ALONG = null;
  const fpAlong = () => FP_ALONG || (FP_ALONG = Int16Array.from({ length: NUM_COMBOS }, (_, k) => k).sort((a, b) => CLASS_STRENGTH[COMBO_CLASS[a]] - CLASS_STRENGTH[COMBO_CLASS[b]] || COMBO_CLASS[a] - COMBO_CLASS[b] || a - b));
  // { M deals, w their weights (sum 1), cls: each friend's class by deal, share(mask): hero's share by deal of a pot he
  // plays for with the friends in mask (bit f: friend f of `opps`), run out from here }.
  function fpDeals(opps, H, T, seed) {
    const J = opps.length, EQ = preflopEquityTable(), hc = COMBO_CLASS[COMBO_INDEX[H[0] * 52 + H[1]]] * 169, memo = new Map();
    if (J === 1) {
      const z = new Float64Array(169); for (let k = 0; k < NUM_COMBOS; k++) z[COMBO_CLASS[k]] += opps[0].w[k];
      const cl = []; for (let c = 0; c < 169; c++) if (z[c] > 0) cl.push(c);
      const cls = [Uint8Array.from(cl)], w = Float64Array.from(cl, (c) => z[c]), s = Float64Array.from(cl, (c) => EQ[hc + c]);
      return { M: cl.length, w, cls, share: () => s };
    }
    const M = T.deals, B = T.boards, rng = mulberry32((seed ^ 0x51ed270b) >>> 0), along = fpAlong(), hand = opps.map(() => new Int16Array(M)), w = new Float64Array(M), cls = opps.map(() => new Uint8Array(M));
    const F = opps.map((o) => {
      const cum = new Float64Array(NUM_COMBOS), card = new Float64Array(52), perm = new Int32Array(M); let t = 0;
      for (let x = 0; x < NUM_COMBOS; x++) { const k = along[x], q = o.w[k]; t += q; cum[x] = t; card[COMBO_HI[k]] += q; card[COMBO_LO[k]] += q; }
      for (let m = 0; m < M; m++) perm[m] = m;
      for (let m = M - 1; m > 0; m--) { const q = Math.floor(rng() * (m + 1)), a = perm[m]; perm[m] = perm[q]; perm[q] = a; }
      return { w: o.w, cum, card, perm, u: rng(), t };
    });
    const pick = (f, u) => { const c = f.cum, x = u * f.t; let lo = 0, hi = NUM_COMBOS - 1; while (lo < hi) { const q = (lo + hi) >> 1; if (c[q] <= x) lo = q + 1; else hi = q; } return along[lo]; };
    const used = new Uint8Array(52), out = [], buf = new Int32Array(8), cmp = new Uint8Array(J * M * B); let z = 0;
    for (let m = 0; m < M; m++) {
      used.fill(0); used[H[0]] = 1; used[H[1]] = 1; out.length = 0; let p = 1;
      for (let j = 0; j < J; j++) {
        const f = F[j]; let free = f.t;
        for (let a = 0; a < out.length; a++) { free -= f.card[out[a]]; for (let b = 0; b < a; b++) free += f.w[COMBO_INDEX[out[a] * 52 + out[b]]]; }
        if (!(free > 1e-9 * f.t)) { p = 0; break; }
        let k = pick(f, (f.perm[m] + f.u) / M), q = 0;
        while ((used[COMBO_HI[k]] || used[COMBO_LO[k]] || !(f.w[k] > 0)) && q++ < 400) k = pick(f, rng());
        if (q > 400) { p = 0; break; }
        p *= free / f.t; hand[j][m] = k; cls[j][m] = COMBO_CLASS[k]; used[COMBO_HI[k]] = 1; used[COMBO_LO[k]] = 1; out.push(COMBO_HI[k], COMBO_LO[k]);
      }
      w[m] = p; z += p; if (!(p > 0)) continue;
      for (let b = 0; b < B; b++) {
        for (let x = 0; x < 5; x++) { let c; do { c = Math.floor(rng() * 52); } while (used[c]); used[c] = 1; buf[x] = c; }
        for (let x = 0; x < 5; x++) used[buf[x]] = 0;
        setBoard(buf, 5); const s = scoreHole(H[0], H[1]);
        for (let j = 0; j < J; j++) { const v = scoreHole(COMBO_HI[hand[j][m]], COMBO_LO[hand[j][m]]); cmp[(m * B + b) * J + j] = v > s ? 2 : v === s ? 1 : 0; }
      }
    }
    if (!(z > 0)) return null;
    for (let m = 0; m < M; m++) w[m] /= z;
    const share = (mask) => {
      let s = memo.get(mask); if (s) return s; s = new Float64Array(M); memo.set(mask, s);
      const q = []; for (let j = 0; j < J; j++) if (mask & (1 << j)) q.push(j);
      if (q.length === 1) { const c = cls[q[0]]; for (let m = 0; m < M; m++) s[m] = EQ[hc + c[m]]; return s; }
      for (let m = 0; m < M; m++) {
        let v = 0;
        for (let b = 0; b < B; b++) { const at = (m * B + b) * J; let t = 1; for (let x = 0; x < q.length; x++) { const c = cmp[at + q[x]]; if (c === 2) { t = 0; break; } if (c) t++; } if (t) v += 1 / t; }
        s[m] = v / B;
      }
      return s;
    };
    return { M, w, cls, share };
  }
  // What the betting after the flop brings hero over the pots checked down, as a share of the pot. q: { s his share if it
  // were checked down, spr, n friends in, after: how many of them with chips act after him, last: who raised last (0
  // nobody, 1 hero, 2 a friend still in, 3 one who folded), raises, hc his class }.
  // `flop` { one, x, xp, n, conn, su, hr, fr, ip, rr }, fitted on 78,000 single flops of Marwin's decisions priced against
  // the friends (hands before #2500; sims/2026-12-23-preflop): x how far his share is from a fair one in log-odds (xp only above it),
  // n the friends in (log2), conn and su his hand's connected and suited cards, hr / fr he or a friend raised last, ip
  // nobody with chips acts after him, rr somebody re-raised.
  function fpFlopEdge(T, q) {
    const h = clamp(q.spr / 4, 0, 1), f = T.flop; if (!f) return h * (q.n > 1 ? T.edge[1] : T.edge[0]);
    const lg = (p) => { const y = clamp(p, 0.02, 0.98); return Math.log(y / (1 - y)); }, x = lg(q.s) - lg(1 / (q.n + 1)), a = Math.floor(q.hc / 13), b = q.hc % 13, gap = Math.abs(a - b);
    return h * ((f.one || 0) + (f.x || 0) * x + (f.xp || 0) * Math.max(0, x) + (f.n || 0) * Math.log2(q.n) + (gap > 0 && gap <= 4 ? (f.conn || 0) * (5 - gap) / 4 : 0) + (a < b ? f.su || 0 : 0)
      + (q.last === 1 ? f.hr || 0 : q.last >= 2 ? f.fr || 0 : 0) + (q.after === 0 ? f.ip || 0 : 0) + (q.raises > 1 ? f.rr || 0 : 0));
  }
  // policySolve before the flop: the EV of each option (fold = 0), the chance everyone folds to a raise at once, and hero's
  // share of the pot against everyone still in if the hand were checked down from here.
  function policyPre(input, cfg, R, acts) {
    const T = Object.assign({}, FP_PF, cfg.pf || {}), m = fpParams(cfg.params), S0 = R.S, h = R.hero, P = R.P, bb = S0.bb, at = new Array(P).fill(-1);
    R.opps.forEach((o, f) => { at[o.i] = f; });
    const D = fpDeals(R.opps, input.hero, T, (input.seed || 1) >>> 0), hc = COMBO_CLASS[COMBO_INDEX[input.hero[0] * 52 + input.hero[1]]]; if (!D) return null;
    const M = D.M, pool = [], vec = () => pool.pop() || new Float64Array(M), sum = (w, s) => { let v = 0; for (let k = 0; k < M; k++) v += w[k] * s[k]; return v; };
    const maskOf = (seats) => seats.reduce((a, i) => (at[i] < 0 ? a : a | (1 << at[i])), 0); let nodes = 0;
    const liveOf = (S) => { const o = []; for (let i = 0; i < P; i++) if (i !== h && !S.out[i]) o.push(i); return o; };
    // The friends with many chips in weighed by T.tilt, the weight in all unchanged.
    const SC = m.pre.map((b) => b[b.length - 3]), lean = (S, w, z) => {
      const q = []; if (T.tilt) for (let i = 0; i < P; i++) if (i !== h && !S.out[i] && at[i] >= 0 && S.tot[i] > T.tilt.from * bb) q.push([D.cls[at[i]], T.tilt.c * Math.log(S.tot[i] / bb / T.tilt.from)]);
      if (!q.length) return w;
      const y = new Float64Array(M); let t = 0; for (let k = 0; k < M; k++) if (w[k] > 0) { let e = 0; for (const [cl, x] of q) e += x * SC[cl[k]]; y[k] = w[k] * Math.exp(e); t += y[k]; }
      if (!(t > 0)) return w; const f = z / t; for (let k = 0; k < M; k++) y[k] *= f; return y;
    };
    // The street is over: the pots by share, and the flop's betting when hero and someone else have chips left.
    const end = (S, w0, z) => {
      const L = fpPots(S, h), w = lean(S, w0, z); let cd = L.ret * z; for (const p of L.pots) cd += p.amt * sum(w, D.share(maskOf(p.el)));
      if (S.ai[h]) return cd;
      let after = 0, n = 0, deep = 0, nb = 0; for (let i = 0; i < P; i++) { if (i === h || S.out[i]) continue; n++; if (S.ai[i]) continue; nb++; deep = Math.max(deep, S.beh[i]); if (i > h) after++; }
      const spr = Math.min(S.beh[h], deep) / S.pot; if (!nb || !(spr > 0)) return cd;
      return cd + S.pot * z * fpFlopEdge(T, { s: cd / z / S.pot, spr, n, after, last: S.pfr < 0 ? 0 : S.pfr === h ? 1 : S.out[S.pfr] ? 3 : 2, raises: S.pre.raises, hc, pot: S.pot / bb });
    };
    // From here on, what hero gets back less what he still puts in, summed over the deals by weight w (z their sum).
    const after = (S, i, w, z) => {
      if (S.out[h]) return 0;
      let live = 0; for (let j = 0; j < P; j++) if (!S.out[j]) live++;
      if (live === 1) return S.pot * z;
      const j = fpNextActor(S, i);
      return j < 0 ? end(S, w, z) : j === h ? hero(S, w, z) : friend(S, j, w, z);
    };
    const hero = (S, w, z) => {
      nodes++;
      const fc = Math.max(0, S.cur - S.stg[h]), room = fpRoom(S, h), c = Math.min(fc, S.beh[h]); let v = fc > 0 ? 0 : -Infinity;
      v = Math.max(v, after(fpDoPre(S, h, fc > 0 ? 'call' : 'check', c), h, w, z) - c * z);
      if (room > fc + 1e-6 && S.pre.raises < T.cap) {
        // No bluffs at his later decisions either: a raise only with his fair share of the pot or more (T.later of it).
        const L = liveOf(S), g = Math.max(cfg.fair || 0, T.later || 0);
        if (!(g > 0) || sum(w, D.share(maskOf(L))) >= g / (L.length + 1) * z) {
          let a = Math.max(2 * fc, fc + T.raise * (S.pot + fc)); if (a >= T.heroJam * room) a = room;
          v = Math.max(v, after(fpDoPre(S, h, 'raise', a), h, w, z) - a * z);
          if (a < room) v = Math.max(v, after(fpDoPre(S, h, 'raise', room), h, w, z) - room * z);
        }
      }
      return v;
    };
    // The chance he stays in, by class; facing less than T.tiny of the pot his folds shrink with the price.
    const cont = (c) => { const p = fpPre(m, 'pcont', c), q = T.tiny > 0 ? c.fc / (c.pot + c.fc) / T.tiny : 1; return q < 1 ? p.map((x) => 1 - (1 - x) * q) : p; };
    // A friend's answers: [{ kind, amt, L: likelihood by class, z: weight }], the lines too rare to follow folded into a neighbour.
    const answers = (S, i, w) => {
      const f = at[i], cl = D.cls[f], c = fpFacePre(S, i, R.opps[f].rd), fc = Math.max(0, S.cur - S.stg[i]), room = fpRoom(S, i), rs = S.pre.raises, q = new Float64Array(169), e = [];
      for (let k = 0; k < M; k++) q[cl[k]] += w[k];
      const mass = (L) => { let v = 0; for (let x = 0; x < 169; x++) v += q[x] * L[x]; return v; }, mix = (g) => { const L = new Float64Array(169); for (let x = 0; x < 169; x++) if (q[x] > 0) L[x] = g(x); return L; };
      const pc = c.fc > 0 ? cont(c) : null, can = c.canr && room > fc + 1e-6 && rs < T.cap, pr = can ? fpPre(m, 'praise', c) : null;
      if (pc) e.push({ kind: 'fold', amt: 0, L: mix((x) => 1 - pc[x]) });
      e.push({ kind: fc > 0 ? 'call' : 'check', amt: Math.min(fc, S.beh[i]), L: mix((x) => (pc ? pc[x] : 1) * (pr ? 1 - pr[x] : 1)) });
      if (pr) {
        const g = fpPre(m, rs ? 'bigQ' : 'bigO', c), v = fpPre(m, rs ? 'hugeQ' : 'hugeO', c), up = mix((x) => (pc ? pc[x] : 1) * pr[x]), jam = rs ? T.reJam : T.openJam;
        const add = (to, y) => { let a = Math.max(to - S.stg[i], fc + Math.min(bb, room - fc)); if (a >= T.jam * room) a = room; const o = e.find((x) => x.kind === 'raise' && Math.abs(x.amt - a) < 1e-6), L = mix(y); if (o) { for (let x = 0; x < 169; x++) o.L[x] += L[x]; } else e.push({ kind: 'raise', amt: a, L }); };
        const sz = rs ? [(rs > 1 ? T.re2 : T.re[0]) * S.cur, T.re[1] * S.cur, T.re[2] * S.cur] : T.open.map((x) => x * bb);
        add(sz[0], (x) => up[x] * (1 - g[x])); add(sz[1], (x) => up[x] * g[x] * (1 - v[x])); add(sz[2], (x) => up[x] * g[x] * v[x] * (1 - jam)); add(1e12, (x) => up[x] * g[x] * v[x] * jam);
      }
      for (const x of e) x.z = mass(x.L);
      const into = (a, b) => { for (let x = 0; x < 169; x++) b.L[x] += a.L[x]; b.z += a.z; e.splice(e.indexOf(a), 1); };
      for (let x = e.length - 1; x > 0; x--) if (e[x].z < T.eps && e.length > 1) into(e[x], e[x - 1].kind === 'fold' && e[x + 1] ? e[x + 1] : e[x - 1]);
      if (e.length > 1 && e[0].z < T.eps) into(e[0], e[1]);
      return e;
    };
    const friend = (S, i, w, z) => {
      nodes++;
      const cl = D.cls[at[i]], e = answers(S, i, w); let v = 0;
      if (e.length === 1) return after(fpDoPre(S, i, e[0].kind, e[0].amt), i, w, z);
      const y = vec();
      for (const x of e) { const L = x.L; let s = 0; for (let k = 0; k < M; k++) { const q = w[k] * L[cl[k]]; y[k] = q; s += q; } if (s > 0) v += after(fpDoPre(S, i, x.kind, x.amt), i, y, s); }
      pool.push(y); return v;
    };
    const foldAll = (S, i) => {
      const w = Float64Array.from(D.w);
      for (;;) {
        const L = liveOf(S); let z = 0; if (!L.length) { for (let k = 0; k < M; k++) z += w[k]; return z; }
        const j = fpNextActor(S, i); if (j < 0 || j === h) return 0;
        const c = fpFacePre(S, j, R.opps[at[j]].rd); if (!(c.fc > 0)) return 0;
        const pc = cont(c), cl = D.cls[at[j]]; for (let k = 0; k < M; k++) w[k] *= 1 - pc[cl[k]];
        S = fpDoPre(S, j, 'fold', 0); i = j;
      }
    };
    for (const o of acts) {
      if (!o.k) continue;
      const S = fpDoPre(S0, h, o.k, o.a);
      o.ev = after(S, h, D.w, 1) - o.a; o.foldP = o.k === 'raise' || o.k === 'bet' ? foldAll(S, h) : null;
      delete o.k; delete o.a;
    }
    return { eq: sum(D.w, D.share(maskOf(liveOf(S0)))), nodes };
  }

  // ---- The policy's advice for a decision ----
  // FRIEND_POLICY: streets it decides, the most opponents by street (v1.9.0: one on the flop, two on turns and rivers; up
  // to four everywhere since v1.9.1), from how many on fpWalk takes over (`walk`; `cards` replaces its settings), the
  // showdown tilt (FP_TILT), whether each player's own recent decisions move the model (FP_OWN), and the no-bluff guard by street: with hero's share of the pot against
  // their ranges under it (by the policy's ranges or by the usual ones), a bet or raise is advised only where the usual
  // advice makes one, and no bigger (Marwin, 3 Dec: no more bluffs, on the river most of all; on the logs his weak turn
  // bets came back 5.4 +- 2.7bb under the policy's EV too).
  // `w`: the policy's weight in each option's EV, against one opponent and against more; the rest is the usual EV (1: the
  // policy alone). Choosing the option with the best EV favours the ones a model over-rates, and the two models err on
  // different ones. 36,962 simulator decisions with every option priced against the bots' real cards and play (v19r, a
  // model family the policy was not fitted on): the priced differences between options follow the policy's EVs with weight
  // 0.64 to 1.19 and the usual ones with 0.21 to 0.41 heads-up, 0.85 to 1.14 and about 0 against two; the picks gained
  // +0.21 +- 0.04bb a decision at 0.7 / 0.85, +0.14 +- 0.04 with the policy alone. On Marwin's hands (3,558 heads-up
  // decisions) what came back asks for 0.35 to 0.64. On flops against two to four every weight from 0.5 to 1 gained (3,710
  // priced simulator decisions, 830 of Marwin's); 0.85 stays there, not tuned.
  // `tree`: the same guard at hero's later decisions inside the tree, so a call or a check isn't worth more for bluffs the
  // guard won't make. `params`: other coefficients (time cuts for replays, sets refitted without one of the parts); `pre`
  // 'main': the ranges start from the usual preflop read instead of the policy's. `modes`: Tada mode's and Mark mode's own
  // numbers (their parts checkedTo and foldBefore) replace the policy's in the cell each part is about, where the part
  // applied: his bet rate after hero's check, and his fold to hero's lead (true: both of them, false: neither). The policy
  // ignores the two tags otherwise. Tada's are on (v1.9.2), Mark's failed their simulator runs.
  // `preflop` (on since v1.9.3 as `lone`, `many` and `limp` leave it: where hero faces a raise with two or more friends left,
  // and open limps): the policy before the flop too, against up to opps[0] players still in or to act; w0 its weight there,
  // `margin0` how many big blinds more its pick has to be worth than the usual one, `lone` with one opponent left: true the
  // policy plays, 'raised' only where somebody raised, false the usual advice stands, `many` with two or more left: true the
  // policy plays, a number only where a call costs more than that many big blinds, false never, `fair` the guard there (in fair shares of the pot, one over the players in it; no raise the usual advice doesn't make
  // with less, and none bigger), pf: fields that replace FP_PF's. w0 0 keeps the usual pick (what is left is `big`).
  // `big` (off): { f, to, over }: where nobody has raised, two or more friends are left and the pick is a bet or raise with
  // a fair share of the pot, raises of f x the pot, beyond the usual menu's 1.6, up to a raise-to of `to` big blinds: the
  // one the policy's EV likes best replaces the pick when it puts it `over` big blinds or more above it. `big.option`: only
  // in the big blind over limps, where the usual advice raises; where the policy stays out (`many`) it is asked for nothing
  // else there.
  // `big.one` (off): the same with one friend left: { to: raise-to sizes in big blinds, min: 1.15 x the pick's raise-to at
  // least, over (null: the size is taken whatever the policy says), eq: hero's share at least (never under the guard), table:
  // only at tables of at most this many players, folds [p, k, max]: over a limp, the usual raise again for a friend whose folds to
  // these raises so far (tally.limpBigF of limpBigN, with k more at p) are above max, limp / open: fields that hold over a limp /
  // first in }. With `lone` false the policy is asked for nothing else there.
  // `limp` (a number of big blinds, null for none): first in without a blind, with two or more friends to act, the usual advice only
  // folds or raises. Where it folds and the policy stays out (`many`), just calling the big blind replaces the fold when
  // the policy puts it that many big blinds or more above folding.
  // `vote` (off; its test on 24 Dec: the call +0.77 +- 0.44 bb/100, under its bar, the check behind -0.21 +- 0.38): with one
  // friend left, where the mix and the policy's own EVs disagree in one of these ways, the policy alone decides. { 3: true }
  // the flop, where the mix bets or raises and the policy would take the quiet choice that ends the street's betting: call
  // his bet, or check behind him ('call', 'check': only that one); { 5: true } the river, where the mix folds and the policy
  // would call.
  // `vote.behind` (with 3): for the check behind him the policy's folds to the bet are this much fewer in log-odds. Friends who
  // checked fold less to Marwin's flop bet, alone with him, than the policy says: 0.353 of 380 where it says 0.433 with their
  // own offsets on (0.36 fits hands 500 to 2,499, 0.39 the later ones, 0.27 to 0.43 by size, no friend outside the noise).
  // The result's policy.vote says where that is, on or off.
  // `step` (on for the flop since v1.9.4): with one friend left, the policy's own share in the step from the quiet choice (a check, a
  // call) to the best bet or raise, by street ({ 3: 1 }: on the flop the policy alone); null: `w`, as everywhere else. The usual
  // advice values a check or a call on the flop by its own later play, which he no longer follows, so the mix held its bets and
  // raises too dear. It only swaps the one for the other (policyStepPick): the sizes among each other stay with the mix, a fold is
  // never touched, and where the pick stays its numbers stay. With hero's share under the guard it can only take a bet away. His
  // logged flops, priced against friends learned from their hands: +0.156 +- 0.060bb a decision since #2500 (113 of 559 picks
  // change, 102 to a check or a call). Simulator, same reads, fresh cards: +2.35 +- 0.49 bb/100 (v19r; v18r +3.69 +- 0.92; 2 / 3 / 4 / 5
  // players +1.6, +4.3, +3.1, -0.1). On the turn the same step is worth 0. The result's policy.step says where it changed the pick
  // (`on`), or on the flop would.
  // `seat` (on since v1.9.7 as { tada: 2 }; null turns it off): the friend tagged Tada opens the betting alone with hero at his own level for
  // each street, first to act and after hero's check apart (FP_SEAT), wherever the policy asks: this street, the later ones, and what
  // his checks and bets so far say about his cards. `modes` gives it his own rate only after hero's check on this street, and only with
  // a made hand. The number is the biggest table it acts at (true: every table). True failed its guard, the usual Tada bot at tables of two
  // to four (-1.93 +- 1.29 bb/100). At tables of two alone, the one reopening: Tada's own bot +23.3 +- 4.1 (built with this very habit), the
  // usual one +0.3 +- 0.9, his logged spots there with other cards dealt in +0.048 +- 0.016bb a decision (+0.019 +- 0.017 if he calls with
  // hands as strong as he showed).
  const FRIEND_POLICY = { on: true, streets: [3, 4, 5], opps: { 0: 8, 3: 4, 4: 4, 5: 4 }, walk: { 3: 2, 4: 3, 5: 3 }, cards: null, w: [0.7, 0.85], guard: { 3: 0.5, 4: 0.5, 5: 0.5 }, tree: { 4: 0.5, 5: 0.5 }, tilt: FP_TILT, own: true, modes: { tada: true, mark: false }, params: null, pre: 'policy', menu: FP_TREE, preflop: true, w0: 0.7, margin0: 0, lone: false, many: 1.01, fair: 1, big: null, limp: 0.25, vote: null, step: { 3: 1 }, seat: { tada: 2 }, pf: null };
  const policyWeight = (cfg, k, n) => { const w = n === 0 ? cfg.w0 : Array.isArray(cfg.w) ? cfg.w[Math.min(cfg.w.length, k) - 1] : cfg.w; return w == null || !isFinite(w) ? 1 : clamp(+w, 0, 1); };
  const policyStreet = (cfg, n) => (n ? cfg.streets.includes(n) : !!cfg.preflop);
  const policyGuard = (cfg, n, k) => (n ? (cfg.guard && cfg.guard[n]) || 0 : (cfg.fair || 0) / (k + 1));
  // input.policy: true / false, or an object that turns it on and replaces fields; nothing: `on`.
  function policyOf(input) {
    const p = input && input.policy, q = p === undefined || p === null ? FRIEND_POLICY.on : p;
    return q === true ? FRIEND_POLICY : q && typeof q === 'object' ? Object.assign({}, FRIEND_POLICY, q) : null;
  }
  // Whether the policy will be used for a decision, from the input alone: the workers share out a flop only then.
  function policyRuns(input) {
    const q = policyOf(input), n = (input.board || []).length, k = (input.opponents || []).length;
    return !!q && policyStreet(q, n) && k > 0 && k <= (q.opps[n] || 0) && !!fpStart(input);
  }
  const fpWalks = (cfg, n, k) => !!(cfg.walk && k >= (cfg.walk[n] || Infinity));
  // FRIEND_POLICY.seat at this table: { tag: true } at every table, { tag: 2 } only where at most two players were dealt in.
  // Null where nothing is left of it, so a table it leaves out runs as if it were off.
  function policySeat(seat, input) {
    const out = {}; let any = false;
    for (const k of Object.keys(seat || {})) if (seat[k] === true || (seat[k] > 0 && Array.isArray(input.seats) && input.seats.length <= seat[k])) any = out[k] = true;
    return any ? out : null;
  }
  // PF_RERAISE_EDGE's spot: before the flop, one friend left, the only raise of the hand is theirs and hero has put in no more than a blind.
  function firstReraise(input) {
    if ((input.board || []).length || !(+input.toCall > 0) || (input.opponents || []).length !== 1 || !Array.isArray(input.history)) return false;
    const up = input.history.filter((e) => fpAggr(e.act));
    return up.length === 1 && up[0].who === input.opponents[0].name && !input.history.some((e) => e.who === input.heroName && e.act !== 'sb' && e.act !== 'bb');
  }
  // PF_OPEN_CAP's numbers for a decision, null where it doesn't apply: a table of two, hero first in, a friend with numbers of their own.
  function openCapOf(input) {
    const all = input.pfOpenCap === false ? null : input.pfOpenCap || PF_OPEN_CAP, o = (input.opponents || [])[0];
    if (!all || !o || o.profile == null || !all[o.profile] || (input.board || []).length || !(+input.toCall > 0) || input.opponents.length !== 1) return null;
    if (!Array.isArray(input.seats) || input.seats.length > 2 || !Array.isArray(input.history) || !input.history.every((e) => e.act === 'sb' || e.act === 'bb')) return null;
    return all[o.profile];
  }
  // FRIEND_POLICY.big's sizes for a decision: [{ kind, amount, label, sizeLabel }], none where it doesn't apply. With one
  // friend left (big.one) they go by the pick `was`, and one of them may be the menu's own.
  const policyOne = (cfg, tc) => { const O = cfg.big && cfg.big.one; return O ? Object.assign({ min: 1.15, over: 0, eq: 0 }, O, tc > 0 ? O.open : O.limp) : null; };
  function policyBig(input, cfg, menu, was) {
    const B = cfg.big, bb = +input.bigBlind || 1, tc = +input.toCall || 0, k = (input.opponents || []).length, hb = +input.heroBet || 0;
    if (!B || !cfg.preflop || (input.board || []).length || !k || tc > bb * (1 + 1e-9) || (input.history || []).some((e) => fpAggr(e.act))) return [];
    const up = menu.filter((o) => o.kind === 'bet' || o.kind === 'raise'), out = []; if (!up.length) return out;
    const most = Math.max(...up.map((o) => o.amount)), stack = input.stack > 0 ? +input.stack : Infinity, add = (a) => out.push({ kind: up[0].kind, amount: a, label: up[0].label, sizeLabel: up[0].kind === 'bet' ? Math.round(a / input.pot * 100) + '% pot' : 'very big raise' });
    if (k < 2) {
      const O = policyOne(cfg, tc); if (!O || !was || (was.kind !== 'bet' && was.kind !== 'raise')) return out;
      if (O.table > 0 && !(Array.isArray(input.seats) && input.seats.length <= O.table)) return out;
      // `folds` [p, k, max]: his own folds to such raises over his limp so far (tally.limpBig*), with k of them at p before the first; above max he gets the usual raise again.
      const F = tc > 1e-9 ? null : O.folds, own = F && input.opponents[0].tally || {}; if (F && ((+own.limpBigF || 0) + F[0] * F[1]) / ((+own.limpBigN || 0) + F[1]) > F[2]) return out;
      for (const t of [].concat(O.to || [])) {
        const a = roundChips(t * bb - hb, bb), have = up.find((o) => Math.abs(o.amount - a) < 1e-6);
        if (a < 0.9 * stack && hb + a > O.min * (hb + was.amount) + 1e-9 && !out.some((o) => Math.abs(o.amount - a) < 1e-6)) { if (have) out.push(have); else add(a); }
      }
      return out;
    }
    if (B.option && (tc > 1e-9 || !was || (was.kind !== 'bet' && was.kind !== 'raise'))) return out;
    for (const f of B.f || []) { const a = roundChips(tc + f * (input.pot + tc), bb); if (a > most + 1e-9 && a < 0.9 * stack && hb + a <= B.to * bb + 1e-9 && !out.some((o) => o.amount === a)) add(a); }
    return out;
  }
  // FRIEND_POLICY.limp's option for a decision, null where it doesn't apply: hero first in without a blind, two or more
  // friends to act, and the usual pick `was` is a fold.
  function policyLimp(input, cfg, was) {
    const bb = +input.bigBlind || 1, tc = +input.toCall || 0;
    if (!(cfg.limp > 0) || !cfg.preflop || !was || was.kind !== 'fold' || (input.board || []).length || (input.opponents || []).length < 2) return null;
    if (+input.heroBet > 0 || Math.abs(tc - bb) > 1e-6 * bb || !(+input.stack > tc) || (input.history || []).some((e) => e.act !== 'sb' && e.act !== 'bb' && e.act !== 'fold')) return null;
    return { kind: 'call', amount: tc, label: 'Call', sizeLabel: '' };
  }
  // Whether the workers share out the policy's work on a decision: flops, and turns the walker takes. (Elsewhere the final
  // pass does it alone in a few hundredths of a second.)
  function policyShared(input) { const n = (input.board || []).length; return (n === 3 || (n === 4 && fpWalks(policyOf(input) || {}, 4, (input.opponents || []).length))) && policyRuns(input); }
  // Coefficients ready to use, worked out once for each set.
  const FP_MODELS = new WeakMap();
  function fpParams(raw) {
    const p = raw || FP_PARAMS; let m = FP_MODELS.get(p);
    if (!m) FP_MODELS.set(p, m = fpModel(p));
    return m;
  }
  // Each friend's last river action when it was a first bet: its size as a share of the pot before it (FP_TILT.b).
  function fpLastBet(input, names) {
    const o = {}; if (input.board.length < 5) return o;
    for (const e of input.history) { if (e.st !== 'river') continue; o[names.indexOf(e.who)] = e.act === 'bet' ? e.amt / Math.max(1e-9, e.pot) : 0; }
    return o;
  }
  // The chance everyone left to answer folds at once (the first round of answers after hero's bet or raise).
  function fpFoldAll(nd, W, bin, K) {
    let p = 1;
    for (; nd && nd.k === FP_OPP; nd = nd.next) {
      const e = nd.e.find((q) => q.kind === 'fold'); if (!e) return 0;
      const w = W[nd.i]; let a = 0, z = 0; for (let x = 0; x < w.length; x++) { const b = bin[x]; if (b >= K) continue; a += w[x] * e.L[b]; z += w[x]; }
      p *= z > 0 ? a / z : 0; nd = { next: e.to };
    }
    return p;
  }
  // The EV of each of hero's options against the policy, relative to now (fold = 0): { acts: [{ kind, amount, ev, foldP }],
  // eq: hero's share of the pot if the hand were checked down from here, R: the ranges, ms }, or { why } when it can't be
  // used here. options: [{ kind, amount }] as the advice lists them.
  // On flops the work splits by turn card (aux.share { k, of }: this worker's cards, or its rounds of fpWalk's, returned as
  // { part }; aux.parts: all the workers' parts, for the final pass; aux.until: when fpWalk has to stop): what the friends do on the flop is summed over the cards to come, so each
  // line's value adds up over them, and only hero's own choices need the totals.
  function policySolve(input, cfg, options, aux) {
    const t0 = Date.now(), n = (input.board || []).length, k = (input.opponents || []).length, bb = input.bigBlind > 0 ? +input.bigBlind : 1, A = aux || {};
    if (!policyStreet(cfg, n)) return { why: 'street' };
    if (!k || k > (cfg.opps[n] || 0)) return { why: 'players' };
    if (!n && k === 1 && cfg.lone !== true && !A.alone && !(cfg.lone === 'raised' && (input.history || []).some((e) => fpAggr(e.act)))) return { why: 'lone' };
    if (!n && k > 1 && cfg.many !== true && !A.alone && !(cfg.many > 0 && +input.toCall > cfg.many * bb)) return { why: 'many' };
    const m = fpParams(cfg.params), R = fpRanges(m, input, { own: cfg.own !== false, seat: policySeat(cfg.seat, input), strengths: A.strengths, pre: cfg.pre === 'main' ? A.pre : null });
    if (!R) return { why: 'history' };
    const S = R.S, h = R.hero, toCall = +input.toCall || 0, tol = 0.01 * bb + 1e-6;
    // A player who left the table mid-hand has no logged fold.
    for (let i = 0; i < R.P; i++) if (i !== h && !S.out[i] && !R.opps.some((o) => o.i === i)) S.out[i] = 1;
    const fc = Math.max(0, S.cur - S.stg[h]), room = fpRoom(S, h);
    if (S.out[h] || Math.abs(S.pot - input.pot) > tol || (Math.abs(fc - toCall) > tol && !(fc > toCall && toCall >= S.beh[h] - tol))) return { why: 'chips' };
    // Hero's options in the policy's terms; a raise nobody can answer is not one.
    const acts = [];
    for (const o of options) {
      if (o.kind === 'fold') { acts.push({ kind: o.kind, amount: 0, ev: 0, foldP: null }); continue; }
      let kind = o.kind, amt = Math.min(+o.amount || 0, S.beh[h]);
      if (kind === 'allin') kind = fc > 0 ? (amt > fc + 1e-6 ? 'raise' : 'call') : 'bet';
      if (kind === 'bet' || kind === 'raise') { amt = Math.min(amt, room); if (!(amt > fc + 1e-6)) continue; }
      if (kind === 'call') amt = Math.min(fc, S.beh[h]);
      acts.push({ kind: o.kind, amount: o.amount, k: kind, a: amt });
    }
    if (!n) { const q = policyPre(input, cfg, R, acts); return q ? { acts, eq: q.eq, R, nodes: q.nodes, ms: Date.now() - t0 } : { why: 'deals' }; }
    const T = cfg.menu, X = { m, hero: h, rd: {}, menu: T, cap: (s) => (s.n === n ? T.cap0 : T.cap), n: 0, n0: n, tilt: cfg.tilt || null, last: fpLastBet(input, R.names), guard: cfg.tree || null };
    for (const o of R.opps) X.rd[o.i] = o.rd;
    const B = fpBoards(input.board, input.hero), W = R.names.map(() => null); for (const o of R.opps) W[o.i] = Float64Array.from(B.live, (q) => o.w[q]);
    const live = R.opps.map((o) => o.i), far = fpWalks(cfg, n, live.length), split = !far && n === 3 && (A.share || A.parts) ? (X.part = { share: A.share || null, parts: (A.parts || []).filter(Boolean), out: [], j: 0 }) : null;
    const bin = n === 5 ? (() => { const b = fpBins(input.board, A.strengths && A.strengths[5]); return Uint16Array.from(B.live, (q) => b[q]); })() : B.base, K = n === 5 ? FP_KR : FP_K;
    if (A.modes && k === 1 && (cfg.modes === true || (cfg.modes && cfg.modes[A.modes.who]))) { const i = live[0]; X.md = { i, w: W[i], bin, K, bet: A.modes.bet, odds: A.modes.odds, used: {} }; }
    if (split) X.part = null;
    const eq = A.share ? null : fpEval(X, fpDown(n, live), W, B, -1, -1);
    if (split) X.part = split;
    if (far) {
      const roots = acts.map((o) => (o.k ? fpDo(X, S, h, o.k, o.a) : null)), q = fpWalk(X, roots, W, B, Object.assign({}, cfg.cards, { pot: S.pot, share: A.share || null, parts: A.parts || null, until: A.until || 0 }));
      if (!q) return { why: 'time' };
      if (q.part) return { part: q.part };
      acts.forEach((o, j) => { if (!o.k) return; o.ev = q.v[j] - o.a; o.foldP = o.k === 'bet' || o.k === 'raise' ? fpFoldAll(roots[j], W, bin, K) : null; delete o.k; delete o.a; });
      return { acts, eq, R, nodes: X.n, cards: q.cards, ms: Date.now() - t0 };
    }
    for (const o of acts) {
      if (!o.k) continue;
      const to = fpDo(X, S, h, o.k, o.a);
      o.ev = fpEval(X, to, W, B, -1, -1) - o.a; o.foldP = o.k === 'bet' || o.k === 'raise' ? fpFoldAll(to, W, bin, K) : null;
      delete o.k; delete o.a;
    }
    if (A.share) return { part: { k: A.share.k, of: A.share.of, out: split.out } };
    const own = k === 1 ? R.opps[0].rd.own.seat : null;
    return { acts, eq, R, nodes: X.n, ms: Date.now() - t0, ...(X.md && Object.keys(X.md.used).length ? { modes: X.md.used } : {}), ...(own ? { seat: Object.fromEntries(Object.entries(own).map(([s, u]) => [s, Math.round(u * 100) / 100])) } : {}) };
  }
  // The pick: the best option by EV; with hero's share (the lower of the two models') under the street's guard, a bet or
  // raise only where the usual advice (main: { kind, amount }) makes one, and no bigger than that one. Before the flop
  // (n 0) the usual pick stands unless the other is worth more than cfg.margin0 big blinds (bb: chips in one) over it.
  // Returns { best, guard: the option the guard took away }.
  function policyPick(acts, main, eq, n, cfg, toCall, k, bb) {
    const up = (o) => !!o && (o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > (toCall || 0) + 1e-9));
    const by = acts.slice().sort((a, b) => b.ev - a.ev), top = by[0] || null, g = policyGuard(cfg, n, k), most = up(main) ? main.amount + 1e-6 : 0;
    const was = !n && (cfg.margin0 > 0 || cfg.w0 === 0) && main ? acts.find((a) => a.kind === main.kind && Math.abs(a.amount - main.amount) < 1e-6) : null, stay = (o) => (was && o.ev - was.ev <= cfg.margin0 * (bb || 1) ? was : o);
    if (was && cfg.w0 === 0) return { best: was, guard: null };
    if (g > 0 && eq < g && up(top) && top.amount > most) { const q = by.find((o) => !up(o) || o.amount <= most); if (q) return { best: stay(q), guard: top }; }
    return { best: top && stay(top), guard: null };
  }
  // FRIEND_POLICY.step: the options with the step from the quiet choice to the best bet or raise (the mix's, among those the guard
  // leaves) at the policy's share `x` instead of the mix's; every bet and raise moves by the same amount. acts as for
  // policyPick, each with policyEv and usualEv. The same list back where there is nothing to weigh.
  function policyStep(acts, main, eq, n, cfg, toCall, k, x) {
    const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > (toCall || 0) + 1e-9);
    const quiet = acts.find((o) => o.kind === 'check' || o.kind === 'call'), low = eq < policyGuard(cfg, n, k), most = main && up(main) ? main.amount + 1e-6 : 0;
    const top = acts.filter((o) => up(o) && (!low || o.amount <= most)).sort((a, b) => b.ev - a.ev)[0];
    if (!quiet || !top || quiet.usualEv == null || top.usualEv == null) return acts;
    const by = quiet.ev + x * (top.policyEv - quiet.policyEv) + (1 - x) * (top.usualEv - quiet.usualEv) - top.ev;
    return low && by > 0 ? acts : acts.map((o) => (up(o) ? Object.assign({}, o, { ev: o.ev + by }) : o));
  }
  // The pick with that step: { acts, pick }, the moved options and their pick where it swaps a bet or raise for the quiet choice or
  // the other way, and the same two back everywhere else. So it never touches a fold (where the call loses, the raise moved next to
  // it can drop below the fold as well, or rise over it: 3 of the 4,459 changes of its first run did), and where the pick stays its
  // numbers stay. folds(options, best): whether that ends as a fold, with the near-tie rule on all-ins (allInTieOf) counted.
  function policyStepPick(acts, pick, main, eq, n, cfg, toCall, k, bb, x, folds) {
    const moved = policyStep(acts, main, eq, n, cfg, toCall, k, x), alt = moved === acts ? null : policyPick(moved, main, eq, n, cfg, toCall, k, bb), a = pick.best, b = alt && alt.best;
    if (!b || (a.kind === b.kind && Math.abs(a.amount - b.amount) <= 1e-6)) return { acts, pick };
    const out = folds || ((list, o) => o.kind === 'fold');
    return out(acts, a) || out(moved, b) ? { acts, pick } : { acts: moved, pick: alt };
  }
  // FRIEND_POLICY.vote's option (a call, or a check behind him: ip) for a decision whose pick is `best`, null where the policy
  // alone agrees with the mix or the switch has no say. acts: the options with both EVs (ev the mix, policyEv the policy's), the
  // rest as policyPick; pot: before hero acts; known: his own answers to hero's flop bets are in the policy already (Tada mode's
  // T2), so vote.behind stays out. Returns { act, more: true where only vote.behind makes it }.
  function policyVote(acts, main, eq, n, cfg, toCall, k, bb, best, ip, pot, known) {
    if (k !== 1 || !best || (n !== 3 && n !== 5) || (!(toCall > 0) && !(n === 3 && ip))) return null;
    const up = (o) => o.kind === 'bet' || o.kind === 'raise' || (o.kind === 'allin' && o.amount > toCall + 1e-9);
    if (n === 3 ? !up(best) : best.kind !== 'fold') return null;
    const ask = (ev) => { const own = policyPick(acts.map((a) => Object.assign({}, a, { ev: ev(a), of: a })), main, eq, n, cfg, toCall, k, bb).best; return own && own.kind !== 'fold' && !up(own) ? own.of : null; };
    const act = ask((a) => a.policyEv), less = !(toCall > 0) && !known && cfg.vote && cfg.vote.behind > 0 ? +cfg.vote.behind : 0;
    if (act || !less) return act && { act, more: false };
    // Fewer folds to a bet behind his check: what the bet loses on them, the rest of its answers as they were.
    const q = ask((a) => {
      if (!up(a) || !(a.foldP > 0)) return a.policyEv;
      const f = Math.min(a.foldP, 0.98), g = fpSig(Math.log(f / (1 - f)) - less);
      return a.policyEv - (f - g) * (pot - a.policyEv) / (1 - f);
    });
    return q && { act: q, more: true };
  }
  // For the tracker (tracker.policy): one friend's action as the policy sees it, for his own recent offsets (FP_OWN). style
  // and pool as for makePredictor (functions). hand: an object the tracker keeps for the hand (his ranges so far, the
  // table's counts when it started); q: { seats, seatStacks, heroName, hero, board, bigBlind, history (this action last),
  // who, tally, position }. Returns [[step, log-odds of the policy's prediction without his own offsets, 1 when he did it]]
  // over the steps this decision had (opening the betting alone with hero: the seat and street too, as 'l4'), or null when the
  // hand can't be followed.
  function makePolicyRecorder(style, pool, params) {
    const m = fpParams(params), lg = (p) => { const x = p < 0.004 ? 0.004 : p > 0.996 ? 0.996 : p; return Math.log(x / (1 - x)); };
    return (hand, q) => {
      if (hand.bad) return null;
      const G = fpStart({ seats: q.seats, seatStacks: q.seatStacks, heroName: q.heroName, bigBlind: q.bigBlind, history: q.history, opponents: [] });
      if (!G) { hand.bad = true; return null; }
      const S = G.S, H = q.history, last = H.length - 1, N = NUM_COMBOS;
      if (hand.pool === undefined) hand.pool = (pool && pool()) || null;
      for (let j = 0; j < last; j++) { const e = H[j], n = FP_ST[e.st], i = G.names.indexOf(e.who); if (n == null || i < 0) { hand.bad = true; return null; } if (n !== S.n) fpStreet(S, n); fpAct(S, i, e.act, +e.amt || 0, e.allin); }
      const e = H[last], n = FP_ST[e.st], i = G.names.indexOf(q.who); if (n == null || i < 0 || e.who !== q.who || (q.board || []).length < n) { hand.bad = true; return null; }
      if (n !== S.n) fpStreet(S, n);
      if (S.out[i] || S.ai[i]) { hand.bad = true; return null; } // out of step with the table: the rest of the hand teaches nothing
      const rd = fpReads({ tally: q.tally, position: q.position, fpOwn: {} }, { tableStyle: style ? style() : 'typical', pool: hand.pool || undefined });
      if (!hand.w) { hand.w = {}; hand.bins = {}; }
      let w = hand.w[q.who];
      if (!w) { w = hand.w[q.who] = new Float64Array(N).fill(1); const hc = q.hero || []; for (let k = 0; k < N; k++) if (hc.includes(COMBO_HI[k]) || hc.includes(COMBO_LO[k])) w[k] = 0; }
      const bins = n ? hand.bins[n] || (hand.bins[n] = fpBins(q.board.slice(0, n))) : COMBO_CLASS, pre = n === 0;
      if (!pre) for (let k = 0; k < N; k++) if (bins[k] === 65535) w[k] = 0;
      const c = (pre ? fpFacePre : fpFacePost)(S, i, rd), P = pre ? fpPre : fpPost, out = [], up = fpAggr(e.act);
      const facing = c.fc > 0, a = P(m, facing ? (pre ? 'pcont' : 'cont') : pre ? 'praise' : 'bet', c, n), r = facing && c.canr ? P(m, pre ? 'praise' : 'raise', c, n) : null;
      let z = 0, y = 0, x = 0; for (let k = 0; k < N; k++) { if (!(w[k] > 0)) continue; const b = bins[k]; z += w[k]; y += w[k] * a[b]; if (r) x += w[k] * a[b] * r[b]; }
      if (z > 0) {
        if (facing) { out.push([pre ? 'pfold' : 'fold', lg(1 - y / z), e.act === 'fold' ? 1 : 0]); if (e.act !== 'fold' && x > 0) out.push([pre ? 'praise' : 'raise', lg(x / y), up ? 1 : 0]); }
        else if (!pre || e.act !== 'fold') {
          // Alone with hero: first to act (f) or after hero's check (l), and the street (FP_SEAT).
          const h = G.hero, two = !pre && h >= 0 && !S.out[h] && S.out.reduce((a, x) => a + (x ? 0 : 1), 0) === 2;
          out.push([pre ? 'praise' : 'bet', lg(y / z), up ? 1 : 0].concat(two ? [(S.act[h] > 0 ? 'l' : 'f') + n] : []));
        }
      }
      fpLike(m, S, i, e.act, +e.amt || 0, rd, w, pre ? null : bins);
      z = 0; for (let k = 0; k < N; k++) z += w[k];
      if (z > 0) for (let k = 0; k < N; k++) w[k] /= z; else hand.w[q.who] = null;
      return out;
    };
  }
  const api = {
    RANKS, SUITS, CATEGORY_NAMES, CLASS_NAMES, CLASS_COMBO_COUNT, PREFLOP_ORDER, PLAYER_TYPES, TABLE_PRIORS,
    parseCard, cardToString, evaluate, describeScore, describeHero,
    computeStats, classifyPlayer, preflopRange, boardStrength, buildRange, applyAction, rangeGrid,
    foldAtSize, valueShare, classifyShows, handPercentile, readSummary, scoreShow,
    READ_PRIORS, readPrior, FIT_VERSION, NOISES, TILTS, TILT_FIT, tiltFitScale, tallyCells, fitFamily, poolTally, predictAction, makePredictor, modelFold,
    MARK_MODE, MARK_RIVER, RIVER_VALUE, riverValueOf, RIVER_LINE, riverLineOf, riverLineOwn, riverLineShift, AFTER_CALL_TREE, afterCallTreeOf, afterCallOwn, RIVER_CHECK_LINE, riverCheckLineOf, checkLineBet, checkLineShift, RAISE_MIX, RAISE_MIXES, raiseMixOf, raiseMixOwn, MARK_CHECKED, MARK_RIVER_BETS, markCheckedRate, markWeakBets, markModeOf, TADA_MODE, TADA_CHECKED, TADA_FOLD_BEFORE, foldBeforeOdds, TADA_HU_PRE, TADA_LINES, tadaLineCells, tadaLineTilt, SHOW_WIN, showWinRate, tadaModeOf, rangeShare, INITIATIVE, initiativeRoles, MW_BET_FOLD, MW_BET_SLOPE, mwBetSlopeOwn, mwBetShift, mwChipRamp, COLD_RAISE, RAISED_RR, vsRaiseReads, BET_RECENT, betRecentOdds, PF_RECENT, pfRecentOdds, SHORT_RAISE, CHECK_BET_TILT, mwBetOdds, checkBetLearned, RIVER_RAISE_TILT, riverRaiseLearned, CHIP_TILT, chipSlope, checkBetBluffs, SHOVE_RANGE, DEEP_SHOVE, DEEP_SHOVE_DEPTH, deepShoveTrust, deepShoveOwn, deepShoveShare,
    FRIEND_POLICY, FP_OWN, FP_SEAT, policyOf, policyRuns, policyShared, policyWeight, policySolve, policyPick, policyStep, policyStepPick, policyVote, policyBig, policyLimp, makePolicyRecorder,
    createAnalysis, analyzeSync, solvableSpot, setBlueprint, comboIndex: (a, b) => COMBO_INDEX[a * 52 + b],
    // WebAssembly kernels: useKernels(false) forces the JS loops (same results); kernelsActive() tells which run.
    useKernels: (on) => { wkEnabled = on !== false; }, kernelsActive: () => !!kernels(),
    // For tests.
    _fp: { deals: fpDeals, flopEdge: fpFlopEdge, preDefaults: FP_PF, params: FP_PARAMS, model: fpModel, start: fpStart, copy: fpCopy, street: fpStreet, act: fpAct, reads: fpReads, offset: fpOffset, own: fpOwn, seat: fpSeat, facePost: fpFacePost, facePre: fpFacePre,
      post: fpPost, pre: fpPre, bins: fpBins, like: fpLike, ranges: fpRanges, boards: fpBoards, refEval: fpRefEval, eval: fpEval, walk: fpWalk, act1: fpDo, down: fpDown, tree: FP_TREE, tilt: FP_TILT },
    _pf: { classMass, preflopCompat, preflopEquityTable, fieldMax, preflopMulti, classIndex: (n) => CLASS_NAMES.indexOf(n), fieldStats, foldAtSize, computeStats, sortByValue, sortByScore },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else global.PokerEngine = api;
})(typeof window !== 'undefined' ? window : globalThis);
