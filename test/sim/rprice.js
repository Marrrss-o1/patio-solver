// Range pricing (simulator only): what each option of one of hero's decisions is really worth against the bots in the hand,
// averaged over every hand they could hold there instead of the one hand they were dealt.
//
//  - The bots' policies are known functions, so the chance of every action they took in the hand is known for every hand they
//    could have: that gives the exact range each of them has here (posterior). `members` hands (joint hands with several
//    opponents) stand for it, picked evenly by hand strength.
//  - Every option is played out over the public tree with that whole population at once: a bot node splits each member's
//    probability by its own policy, a hero node is one fresh solve of his real advice (agents.js replyAt), which only sees the
//    public actions, so one solve serves the whole population.
//  - The cards to come are a sample shared by every option, with the exact check-down value as a control: the sample only has
//    to price what the betting adds to it. All-ins are exact.
//  - Branches that carry almost no weight are priced by simple rules instead of solves (htiny / ctiny below), and in them only one of a
//    bot's actions is followed, drawn at its own chance and weighted back, so the price stays right on average (btiny). Without that a
//    pot with four or five opponents has millions of lines of raises and re-raises (22 Dec: six players, limped, two pieces never ended).
// Everything is in chips, relative to hero's stack before the decision (folding is 0).
'use strict';
const A = [], B = [];
for (let a = 0; a < 52; a++) for (let b = a + 1; b < 52; b++) { A.push(a); B.push(b); }
const NC = A.length;

module.exports = function rangePricer(X) {
  const { g, cfg, hero, n, bb, view, actState, normalize, normalizeWith, snapFor, live, payouts, E, keyed, STREET_KEY, cardData, snapG, applyAct } = X;
  const O0 = Object.assign({ members: 400, cards: 4, turns: 3, rivers: 2, htiny: 0.012, ctiny: 0.01, btiny: 0.002, maxRaises: 2, oneSize: 0.2 }, cfg.rprice);
  if (O0.alloc) { O0.htiny = 0; O0.ctiny = 0; O0.btiny = O0.light || 3 / O0.alloc; O0.btiny0 = O0.light0 || 1 / O0.alloc; }
  let O = O0;
  const sbuf = new Int32Array(8);
  const score = (board, k) => { if (!board.length) { const x = A[k] >> 2, y = B[k] >> 2, hi = Math.max(x, y), lo = Math.min(x, y); return x === y ? 200 + 20 * x : 10 * hi + 5 * lo + ((A[k] & 3) === (B[k] & 3) ? 12 : 0) - 2 * Math.min(4, hi - lo - 1); } let i = 0; for (; i < board.length; i++) sbuf[i] = board[i]; sbuf[i] = A[k]; sbuf[i + 1] = B[k]; return E.evaluate(sbuf, i + 2); };
  const comboOf = (h) => { const a = Math.min(h[0], h[1]), b = Math.max(h[0], h[1]); return a * 52 - (a * (a + 1)) / 2 + (b - a - 1); };

  // ---- the range of opponent i here: P(every action it took this hand | its cards) for every pair of cards
  function posterior(i, dead) {
    const w = new Float64Array(NC), seat = cfg.seats[i];
    for (let k = 0; k < NC; k++) w[k] = dead[A[k]] || dead[B[k]] ? 0 : 1;
    for (let j = 0; j < g.hist[i].length; j++) {
      const h = g.hist[i][j], v = Object.assign({}, h.v, { hist: g.hist[i].slice(0, j) }), memo = v.street === 0 ? new Map() : null;
      for (let k = 0; k < NC; k++) {
        if (!(w[k] > 0)) continue;
        let key, l;
        if (memo) { const a = A[k] >> 2, b = B[k] >> 2; key = Math.max(a, b) * 26 + Math.min(a, b) * 2 + ((A[k] & 3) === (B[k] & 3) ? 1 : 0); l = memo.get(key); }
        if (l === undefined) {
          v.hand = [A[k], B[k]];
          const dist = seat.lik ? [] : seat.policy(v);
          let s = seat.lik ? seat.lik(v, h.did) : 0, t = seat.lik ? 1 : 0;
          for (const d of dist) {
            if (!(d.p > 0)) continue;
            t += d.p;
            const x = normalizeWith(h.ns, d);
            if (x.t === h.did.t && (x.t !== 'raise' || Math.abs(Math.log(x.add / h.did.add)) < 0.1)) s += d.p;
          }
          l = t > 0 ? s / t : 0;
          if (memo) memo.set(key, l);
        }
        w[k] *= l;
      }
    }
    let t = 0; for (let k = 0; k < NC; k++) t += w[k];
    if (t > 0) for (let k = 0; k < NC; k++) w[k] /= t;
    return { w, ok: t > 0 };
  }

  // The population: slot[seat][m] = member m's combo for that seat, W[m] its weight.
  function population(opps, dead, seedKey) {
    const post = opps.map((i) => posterior(i, dead));
    if (post.some((p) => !p.ok)) return null;
    const board = g.board, M0 = O.members, slot = {};
    if (O.actual) { for (const i of opps) slot[i] = Int32Array.of(comboOf(g.hands[i])); return { M: 1, W: Float64Array.of(1), slot, post }; }
    const order = (w) => { const L = []; for (let k = 0; k < NC; k++) if (w[k] > 0) L.push(k); const sc = new Map(L.map((k) => [k, score(board, k)])); L.sort((x, y) => sc.get(x) - sc.get(y) || x - y); return L; };
    if (opps.length === 1) {
      const w = post[0].w, L = order(w);
      if (L.length <= M0) { slot[opps[0]] = Int32Array.from(L); return { M: L.length, W: Float64Array.from(L, (k) => w[k]), slot, post }; }
      // Evenly by strength: one hand at each step of 1 / M0 of the weight, from one random start.
      const out = new Int32Array(M0); let c = 0, j = 0; const u0 = keyed(seedKey, 71, 1);
      for (let m = 0; m < M0; m++) { const x = (m + u0) / M0; while (j < L.length - 1 && c + w[L[j]] < x) { c += w[L[j]]; j++; } out[m] = L[j]; }
      slot[opps[0]] = out; return { M: M0, W: new Float64Array(M0).fill(1 / M0), slot, post };
    }
    // Several opponents: joint hands, each opponent's drawn evenly by strength and paired at random, clashes drawn again.
    const lists = post.map((p) => { const L = order(p.w), cum = new Float64Array(L.length); let c = 0; L.forEach((k, i) => { c += p.w[k]; cum[i] = c; }); return { L, cum }; });
    const pickAt = (l, x) => { let lo = 0, hi = l.L.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (l.cum[mid] < x) lo = mid + 1; else hi = mid; } return l.L[lo]; };
    const perm = opps.map((_, o) => { const p = Array.from({ length: M0 }, (_, i) => i); for (let i = M0 - 1; i > 0; i--) { const j = Math.floor(keyed(seedKey, 72 + o, i) * (i + 1)); [p[i], p[j]] = [p[j], p[i]]; } return p; });
    opps.forEach((i) => { slot[i] = new Int32Array(M0); });
    const W = new Float64Array(M0).fill(1 / M0);
    for (let m = 0; m < M0; m++) {
      let ok = false;
      for (let tr = 0; tr < 60 && !ok; tr++) {
        const used = new Set(); ok = true;
        for (let o = 0; o < opps.length; o++) {
          const x = tr === 0 ? (perm[o][m] + keyed(seedKey, 80 + o, m)) / M0 : keyed(seedKey, 90 + o, m, tr);
          const k = pickAt(lists[o], x);
          if (used.has(A[k]) || used.has(B[k])) { ok = false; break; }
          used.add(A[k]); used.add(B[k]); slot[opps[o]][m] = k;
        }
      }
      if (!ok) W[m] = 0;
    }
    let t = 0; for (const x of W) t += x; for (let m = 0; m < M0; m++) W[m] /= t;
    return { M: M0, W, slot, post };
  }

  // ---- one decision
  function price(actor, res, v, fresh, over, extra) {
    O = over ? Object.assign({}, O0, over) : O0;
    const nAct0 = g.nAct, nb = g.board.length, put0 = g.put[hero], opps = live().filter((i) => i !== hero), seedKey = (cfg.seed ^ Math.imul(g.nAct + 1 + 1000 * (O.salt || 0), 0x9e3779b1)) >>> 0;
    const dead = new Uint8Array(52); for (const c of g.board) dead[c] = 1; for (const c of g.hands[hero]) dead[c] = 1;
    const pop = population(opps, dead, seedKey);
    if (!pop) return null;
    const { M, W, slot } = pop, hk = comboOf(g.hands[hero]), deck = [];
    for (let c = 0; c < 52; c++) if (!dead[c]) deck.push(c);
    const has = (m, c) => { for (const i of opps) { const k = slot[i][m]; if (!g.folded[i] && (A[k] === c || B[k] === c)) return true; } return false; };

    // Cross-check with the old one-hand oracle: its river cards.
    function xlist(b0) {
      const used = new Uint8Array(52), list = []; for (const c of b0) used[c] = 1; for (const h of g.hands) for (const c of h) used[c] = 1;
      for (let c = 0; c < 52; c++) if (!used[c]) list.push(c);
      for (let i = 0; i < Math.min(O.xcheck, list.length); i++) { const j = i + Math.floor(keyed(cfg.seed, nAct0, 991, i) * (list.length - i)); [list[i], list[j]] = [list[j], list[i]]; }
      list.length = Math.min(O.xcheck, list.length); return list;
    }
    // Every runout of a board (all of them from the turn on, at most `runouts` from the flop): scores of hero and of every member.
    const tabs = new Map();
    function tab(board) {
      const key = board.join(','); let t = tabs.get(key); if (t) return t;
      const rest = deck.filter((c) => !board.includes(c)), add = [];
      if (board.length === 0) { const R0 = O.pre || 600; for (let i = 0; i < R0; i++) { const p = []; let j = 0; while (p.length < 5) { const c = rest[Math.floor(keyed(seedKey, 62, i, j++) * rest.length)]; if (!p.includes(c)) p.push(c); } add.push(p); } }
      else if (board.length === 5) add.push([]);
      else if (board.length === 4) for (const c of O.xcheck ? xlist(board) : rest) add.push([c]);
      else { for (let a = 0; a < rest.length; a++) for (let b = a + 1; b < rest.length; b++) add.push([rest[a], rest[b]]);
        const cap = O.runouts || 300; if (add.length > cap) { for (let i = 0; i < cap; i++) { const j = i + Math.floor(keyed(seedKey, 60, i) * (add.length - i)); [add[i], add[j]] = [add[j], add[i]]; } add.length = cap; } }
      const R = add.length, hs = new Int32Array(R), os = {}, ok = {};
      for (const i of opps) { os[i] = new Int32Array(M * R); ok[i] = new Uint8Array(M * R); }
      add.forEach((x, r) => {
        const b = board.concat(x); hs[r] = score(b, hk);
        for (const i of opps) { const memo = new Map(); for (let m = 0; m < M; m++) { const k = slot[i][m]; if (x.includes(A[k]) || x.includes(B[k])) continue; let s = memo.get(k); if (s === undefined) { s = score(b, k); memo.set(k, s); } os[i][m * R + r] = s; ok[i][m * R + r] = 1; } }
      });
      t = { R, hs, os, ok }; tabs.set(key, t); return t;
    }
    const scoresT = new Array(n), backT = new Float64Array(n);
    // Hero's net if nobody bets any more, for every member: the mean over the runouts of the board.
    function checkDown(reach) {
      const t = tab(g.board), R = t.R, lv = live().filter((i) => i !== hero), out = new Float64Array(M), paid = g.put[hero] - put0;
      const pay = (f) => { payouts(g.put, g.folded, f, backT); return backT[hero] - paid; };
      if (lv.length === 1) {
        const o = lv[0], sc = (h, x) => g.folded.map((f, i) => (i === hero ? h : i === o ? x : -1)), win = pay(sc(2, 1)), tie = pay(sc(1, 1)), lose = pay(sc(1, 2)), S = t.os[o], K = t.ok[o];
        for (let m = 0; m < M; m++) { if (reach && !(reach[m] > 0)) continue; let s = 0, c = 0; for (let r = 0, q = m * R; r < R; r++, q++) if (K[q]) { c++; s += t.hs[r] > S[q] ? win : t.hs[r] === S[q] ? tie : lose; } out[m] = c ? s / c : 0; }
        return out;
      }
      for (let m = 0; m < M; m++) {
        if (reach && !(reach[m] > 0)) continue; let s = 0, c = 0;
        for (let r = 0; r < R; r++) { let good = true; for (const i of lv) if (!t.ok[i][m * R + r]) { good = false; break; } if (!good) continue;
          for (let i = 0; i < n; i++) scoresT[i] = g.folded[i] ? -1 : i === hero ? t.hs[r] : t.os[i][m * R + r]; c++; s += pay(scoresT); }
        out[m] = c ? s / c : 0;
      }
      return out;
    }
    const share = (reach) => { let s = 0; for (let m = 0; m < M; m++) s += W[m] * reach[m]; return s; };
    // What a branch weighs: its chance, and with alloc its part of the noise of the price: its chance, shared among the cards sampled with it (pw), times the root of its
    // pot in tens of big blinds (measured 23 Dec: one board is off by about 13bb in a pot of 8bb and in one of 25bb). An option gets about `alloc` flops. A line lighter
    // than btiny (btiny0 before the flop) goes on along one drawn action of each friend and one card a street, weighted back, and hero plays his real advice in all of
    // them (no htiny or ctiny): the price stays right on average whatever the number of players.
    const weigh = (sh) => (O.alloc ? sh * pw * Math.sqrt(g.put.reduce((x, y) => x + y, 0) / (10 * bb)) : sh);
    const mean = (reach, val) => { let s = 0, t = 0; for (let m = 0; m < M; m++) { const q = W[m] * reach[m]; if (q > 0) { s += q * val[m]; t += q; } } return t > 0 ? s / t : 0; };
    const fill = (x) => new Float64Array(M).fill(x);
    // With O.tilt every value array holds two values a member: the plain one, and M further on the one with the friends' hands at a showdown leaning to the strong ones the
    // more chips they put in (pit.js, 23 Dec: 1,136 hands shown at a showdown before #2500 sat at 0.57 to 0.60 of the nets' range with 40bb+ in when three or more saw the
    // flop, 0.50 is right). Weight exp(th x (place - 0.5)), th = c x ln(put in bb / from), the line's own chance unchanged.
    const DV = O.tilt ? 2 : 1, fillV = (x) => new Float64Array(M * DV).fill(x), mean2 = (reach, val) => { let s = 0, t = 0; for (let m = 0; m < M; m++) { const q = W[m] * reach[m]; if (q > 0) { s += q * val[M + m]; t += q; } } return t > 0 ? s / t : 0; };
    const strOf = new Map();
    function strength(i) { // a member's strength on this board: its score, or before the river its mean place among the members over the runouts
      const t = tab(g.board), R = t.R, key = g.board.join(',') + '|' + i; let x = strOf.get(key); if (x) return x; x = new Float64Array(M);
      if (R === 1) { for (let m = 0; m < M; m++) x[m] = t.os[i][m]; } else { const c = new Float64Array(M), idx = new Int32Array(M), S = t.os[i], K = t.ok[i], step = Math.max(1, Math.floor(R / 100)); for (let r = 0; r < R; r += step) { let L = 0; for (let m = 0; m < M; m++) if (K[m * R + r]) idx[L++] = m; const a = idx.subarray(0, L).sort((p, q) => S[p * R + r] - S[q * R + r]); for (let j = 0; j < L;) { let e = j; const v = S[a[j] * R + r]; while (e < L && S[a[e] * R + r] === v) e++; const u = (j + e) / 2 / L; for (let q = j; q < e; q++) { x[a[q]] += u; c[a[q]]++; } j = e; } } for (let m = 0; m < M; m++) x[m] = c[m] ? x[m] / c[m] : 0.5; }
      strOf.set(key, x); return x;
    }
    function showdown(reach) {
      const cd = checkDown(reach); if (DV === 1) return cd; const out = new Float64Array(2 * M); out.set(cd); out.set(cd, M); let saw = 0; for (let i = 0; i < n; i++) { const p = g.seq[i].pre; if (p[p.length - 1] !== 'fold') saw++; }
      let tau = null; const c = saw > 2 ? O.tilt.mw : O.tilt.hu;
      for (const i of live()) { if (i === hero) continue; const th = c * Math.log(Math.max(1, g.put[i] / bb / O.tilt.from)); if (!(th > 0)) continue;
        const x = strength(i), L = []; let T = 0; for (let m = 0; m < M; m++) { const q = W[m] * reach[m]; if (q > 0) { L.push(m); T += q; } } if (!(T > 0)) return out; L.sort((p, q) => x[p] - x[q]); if (!tau) tau = fill(1);
        let c0 = 0; for (let j = 0; j < L.length;) { let e = j, w = 0; while (e < L.length && x[L[e]] === x[L[j]]) { w += W[L[e]] * reach[L[e]]; e++; } const u = (c0 + w / 2) / T; for (let q = j; q < e; q++) tau[L[q]] *= Math.exp(th * (u - 0.5)); c0 += w; j = e; } }
      if (tau) { let a = 0, b = 0; for (let m = 0; m < M; m++) { const q = W[m] * reach[m]; a += q; b += q * tau[m]; } const z = b > 0 ? a / b : 1; for (let m = 0; m < M; m++) out[M + m] = cd[m] * tau[m] * z; }
      return out;
    }
    const shuffled = (list, key) => { const a = list.slice(); for (let i = 0; i < a.length - 1; i++) { const j = i + Math.floor(keyed(seedKey, key, i) * (a.length - i)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    const stat = { solves: 0, turn: 0, river: 0, err: 0, cheap: 0, bot: 0, botMs: 0, solveMs: 0, chance: 0 };
    let events = [], draws = 0;
    // Luck terms, one sum an option: at every deal of cards, how far the check-down value of the cards that were taken lies below that of all cards, by street, players in
    // and chips behind over the pot. Each has mean zero whatever it is multiplied with, so a price may be corrected with them afterwards (ctl: [code, chips]).
    const EDGE = [0.25, 0.5, 1, 1.5, 2, 3, 4, 6, 9, 14]; const RANK = { fold: 0, check: 0, call: 1, raise: 2 }; let cw = null, ctl = null, pw = 1;

    function step(actor2, na, acted) { const sv = snapG(), ac = acted.slice(); applyAct(actor2, na); if (na.t === 'raise') ac.fill(false); ac[actor2] = true; return { sv, ac }; }
    function rec(ac0, acted, reach) {
      if (g.folded[hero]) return fillV(-(g.put[hero] - put0));
      const lv = live();
      if (lv.length < 2) { payouts(g.put, g.folded, g.folded.map((f, i) => (i === hero ? 1 : -1)), backT); return fillV(backT[hero] - (g.put[hero] - put0)); }
      let pending = false;
      for (let i = 0; i < n; i++) if (!g.folded[i] && g.stack[i] > 0 && (!acted[i] || g.bet[i] < g.cur)) pending = true;
      if (!pending) return g.board.length === 5 || lv.filter((i) => g.stack[i] > 0).length < 2 ? showdown(reach) : chance(reach);
      let a = ac0;
      for (let k = 0; k < 2 * n; k++) { if (g.folded[a] || g.stack[a] === 0 || (acted[a] && g.bet[a] >= g.cur)) { a = (a + 1) % n; continue; } break; }
      return a === hero ? heroNode(acted, reach) : botNode(a, acted, reach);
    }
    function heroNode(acted, reach) {
      const sh = share(reach), facing = g.cur > g.bet[hero];
      let na;
      const L = events.length;
      if (!O.exact && (weigh(sh) < O.htiny || (O.alloc && events.includes(null)))) { // once a line is played by the simple rule it stays there
        stat.cheap++;
        if (!facing) na = normalize(hero, { t: 'check' });
        else {
          const c = normalize(hero, { t: 'call' }), s = step(hero, c, acted), vc = mean(reach, checkDown(reach));
          Object.assign(g, s.sv);
          na = vc > -(g.put[hero] - put0) ? c : normalize(hero, { t: 'fold' });
        }
        events.push(null, null);
      } else {
        events.push({ e: 'game:player_turn_started', d: { playerID: hero + 1 }, snap: snapFor(hero) });
        const t0 = Date.now(); let r = events.includes(null) ? null : fresh(events, view(hero));
        stat.solveMs += Date.now() - t0; if (g.board.length === 4) stat.turnMs = (stat.turnMs || 0) + Date.now() - t0; stat.solves++; if (g.board.length === 5) stat.river++; else if (g.board.length === 4) stat.turn++;
        if (!r) { stat.err++; r = { t: facing ? 'call' : 'check' }; }
        na = normalize(hero, r);
        events.push({ e: 'player:game:action_taken', d: { playerID: hero + 1, actionType: na.t, makeBetValue: na.add }, snap: snapFor(hero) });
      }
      const { sv, ac } = step(hero, na, acted), val = rec((hero + 1) % n, ac, reach);
      Object.assign(g, sv); events.length = L;
      return val;
    }
    function botNode(a, acted, reach) {
      const seat = cfg.seats[a], vv = view(a), os = slot[a], memo = new Map(), groups = new Map(), sh = share(reach);
      const t0 = Date.now(), isFirst = first && !first[a]; stat.bot++;
      if (isFirst) first[a] = true;
      for (let m = 0; m < M; m++) {
        if (!(reach[m] > 0)) continue;
        const k = os[m]; let outs = memo.get(k);
        if (!outs) {
          vv.hand = [A[k], B[k]]; outs = [];
          let t = 0;
          for (const d of seat.policy(vv)) { if (!(d.p > 0)) continue; t += d.p; const x = normalize(a, d), key = x.t + ':' + x.add; let gr = groups.get(key); if (!gr) { gr = { t: x.t, add: x.add, to: x.to, P: new Float64Array(M), mass: 0 }; groups.set(key, gr); } const same = outs.find((o) => o.gr === gr); if (same) same.p += d.p; else outs.push({ gr, p: d.p }); }
          for (const o of outs) o.p /= t;
          memo.set(k, outs);
        }
        for (const o of outs) { o.gr.P[m] += o.p; o.gr.mass += W[m] * reach[m] * o.p; }
      }
      stat.botMs += Date.now() - t0;
      // Few raise sizes: the lightest joins the nearest one in size until at most maxR are left (one in light branches).
      const R = [...groups.values()].filter((x) => x.t === 'raise'), rest = [...groups.values()].filter((x) => x.t !== 'raise'), maxR = O.exact ? 99 : R.reduce((x, y) => x + y.mass, 0) < O.oneSize ? 1 : O.maxRaises;
      while (R.length > 1) {
        R.sort((x, y) => x.mass - y.mass); const s = R[0];
        if (R.length <= maxR && (O.exact || s.mass > 0.03 * sh)) break;
        let b = 1; for (let i = 2; i < R.length; i++) if (Math.abs(Math.log(R[i].add / s.add)) < Math.abs(Math.log(R[b].add / s.add))) b = i;
        for (let m = 0; m < M; m++) R[b].P[m] += s.P[m]; R[b].mass += s.mass; R.shift();
      }
      let go = rest.concat(R).filter((x) => x.mass > 0);
      if (!O.exact && weigh(sh) < (O.alloc && !g.board.length ? O.btiny0 : O.btiny) && go.length > 1) { const T = go.reduce((s, x) => s + x.mass, 0); if (O.alloc) go.sort((x, y) => RANK[x.t] - RANK[y.t] || x.add - y.add); let u = (O.alloc ? keyed(seedKey, 61 + 1000 * (O.dsalt || 0), g.board.reduce((h, c) => (h * 53 + c + 1) % 1000003, 7), a * 1000 + events.length) : keyed(seedKey, 61, ++draws)) * T, i = 0; while (i < go.length - 1 && u >= go[i].mass) { u -= go[i].mass; i++; } go = [Object.assign({ up: T / go[i].mass }, go[i])]; stat.drawn = (stat.drawn || 0) + 1; }
      const val = new Float64Array(M * DV), ns = actState(a), past = Object.assign({}, vv, { seq: { pre: vv.seq.pre.slice(), flop: vv.seq.flop.slice(), turn: vv.seq.turn.slice(), river: vv.seq.river.slice() }, hist: null });
      for (const x of go) {
        const rc = new Float64Array(M); for (let m = 0; m < M; m++) rc[m] = reach[m] * x.P[m];
        const sn = snapFor(hero), L = events.length;
        events.push({ e: 'game:player_turn_started', d: { playerID: a + 1 }, snap: sn }, { e: 'player:game:action_taken', d: { playerID: a + 1, actionType: x.t, makeBetValue: x.add }, snap: sn });
        g.hist[a].push({ v: past, ns, did: { t: x.t, add: x.add } });
        const { sv, ac } = step(a, { t: x.t, add: x.add, to: x.to }, acted), cw0 = cw, pw0 = pw; if (x.up) { pw *= x.up; if (cw) cw = cw.map((q) => q * x.up); }
        const cdx = isFirst && (x.t === 'call' || x.t === 'check') ? mean(rc, checkDown(rc)) : null; const vx = rec((a + 1) % n, ac, rc); cw = cw0; pw = pw0;
        Object.assign(g, sv); events.length = L; g.hist[a].pop();
        for (let m = 0; m < M; m++) if (rc[m] > 0) { val[m] += (x.up || 1) * x.P[m] * vx[m]; if (DV > 1) val[M + m] += (x.up || 1) * x.P[m] * vx[M + m]; }
        if (isFirst) (answers || (answers = [])).push({ a, t: x.t, add: x.add, p: x.mass / sh, v: mean(rc, vx), cd: cdx });
      }
      return val;
    }
    let first = null, answers = null; const nodes = [];
    // The friends' hands at a flop in four equal parts by how hero stands against them (check-down value, worst first): [check-down value, value] each.
    const quarters = (reach, cd, val) => {
      const L = []; let T = 0; for (let m = 0; m < M; m++) { const q = W[m] * reach[m]; if (q > 0) { L.push(m); T += q; } }
      L.sort((x, y) => cd[x] - cd[y]); const o = [0, 1, 2, 3].map(() => [0, 0, 0]); let c = 0;
      for (const m of L) { const q = W[m] * reach[m], b = o[Math.min(3, Math.floor((4 * (c + q / 2)) / T))]; c += q; b[0] += q; b[1] += q * cd[m]; b[2] += q * val[m]; }
      return o.map((b) => (b[0] > 0 ? [b[1] / b[0], b[2] / b[0]] : [0, 0]));
    };
    const cardLists = new Map();
    // Flops for the alloc mode (22-23 Dec): 1,000 random ones sorted by how well they hit hero (his place among all hands, plus his draws), and every line before the flop
    // (who is in, how many raises) takes its own, spread evenly over that order from its own start. Before, every line took the first ones of one list, so an option
    // with six light lines hung on three or four flops. Every flop is still equally likely in every line, so the price stays right on average.
    let sorted = null;
    const vdc = (i) => { let x = 0, f = 0.5; while (i > 0) { if (i & 1) x += f; i >>= 1; f /= 2; } return x; }, GOLD = 0.6180339887498949;
    function hits(f) {
      const h = [A[hk], B[hk]], mine = score(f, hk), used = new Uint8Array(52); for (const c of f) used[c] = 1; used[h[0]] = used[h[1]] = 1;
      let lo = 0, t = 0; for (let k = 0; k < NC; k++) { if (used[A[k]] || used[B[k]]) continue; const x = score(f, k); t++; lo += x < mine ? 1 : x === mine ? 0.5 : 0; }
      const hs = lo / t, all = f.concat(h); let outs = 0;
      for (let u = 0; u < 4; u++) { const m = all.filter((c) => (c & 3) === u).length, own = h.filter((c) => (c & 3) === u).length; if (own && m === 4) outs += 9; else if (own && m === 3) outs += 1.5; }
      let bits = 0, fb = 0; const add = (c, x) => { const r = c >> 2; return x | (1 << (r + 1)) | (r === 12 ? 1 : 0); }; for (const c of all) bits = add(c, bits); for (const c of f) fb = add(c, fb);
      const made = (x) => { for (let q = 0; q < 10; q++) if (((x >> q) & 31) === 31) return true; return false; };
      if (!made(bits)) for (let r = 0; r < 13; r++) { const x = 1 << (r + 1) | (r === 12 ? 1 : 0); if (!(bits & x) && made(bits | x) && !made(fb | x)) outs += 4; }
      const top = Math.max(...f.map((c) => c >> 2)); if ((h[0] >> 2) !== (h[1] >> 2) && !f.some((c) => (c >> 2) === (h[0] >> 2) || (c >> 2) === (h[1] >> 2))) for (const c of h) if ((c >> 2) > top) outs += 2;
      return hs + (1 - hs) * Math.min(0.6, 0.035 * outs);
    }
    function spreadFlops() {
      if (!sorted) {
        const rest = deck, L = []; for (let i = 0; i < (O.flopPool || 1000); i++) { const p = []; let j = 0; while (p.length < 3) { const c = rest[Math.floor(keyed(seedKey, 63, i, j++) * rest.length)]; if (!p.includes(c)) p.push(c); } L.push([p, hits(p), i]); }
        sorted = L.sort((x, y) => x[1] - y[1] || x[2] - y[2]).map((x) => x[0]);
      }
      let id = 0; opps.forEach((i, o) => { if (!g.folded[i]) id |= 1 << o; }); id += (g.raises || 0) << opps.length;
      const u = keyed(seedKey, 64, 0) + GOLD * id, F = O.maxFlops || 64;
      return Array.from({ length: F }, (_, i) => sorted[Math.floor(((u + vdc(i)) % 1) * sorted.length)]);
    }
    function chance(reach) {
      const sh = share(reach), all = checkDown(reach), b0 = g.board.slice(), k = b0.length;
      if (!O.exact && weigh(sh) < O.ctiny) { if (DV === 1) return all; const o = new Float64Array(2 * M); o.set(all); o.set(all, M); return o; }
      stat.chance++;
      const key = b0.join(','); let list = cardLists.get(key);
      if (!list && O.xcheck) { list = xlist(b0); cardLists.set(key, list); }
      if (!list && k === 0 && O.alloc && O.spread !== false) list = spreadFlops();
      if (!list && k === 0) { const F = O.alloc ? O.maxFlops || 64 : O.flops || 8; list = []; const rest = deck.slice(); for (let i = 0; i < F; i++) { const p = []; let j = 0; while (p.length < 3) { const c = rest[Math.floor(keyed(seedKey, 63, i, j++) * rest.length)]; if (!p.includes(c)) p.push(c); } list.push(p); } cardLists.set(key, list); }
      if (!list) { list = shuffled(deck.filter((c) => !b0.includes(c)), 500 + (k === nb ? 0 : 1 + b0[k - 1])); cardLists.set(key, list); }
      const full = k === 0 ? O.flops || 8 : k === 3 ? O.turns : nb === 3 || nb === 0 ? O.rivers : O.cards, 
        // alloc: flops by what the branch weighs (its chance times its pot, over a yardstick of the option), so a rare big pot isn't left to one flop.
        K = O.exact ? list.length : O.alloc ? Math.min(k === 0 ? O.maxFlops || 64 : 4, Math.max(1, Math.round(O.alloc * weigh(sh) * (k === 0 ? 1 : O.later || 0.7)))) : Math.min(list.length, sh > 0.25 ? full : sh > 0.08 ? Math.ceil(full / 2) : 1);
      const acc = new Float64Array(M), cnt = new Float64Array(M), raw = new Float64Array(M), acc2 = DV > 1 ? new Float64Array(M) : null;
      const sv = snapG(), sba = g.boardAll, sst = g.street, spa = g.potAtStreet, spv = g.prevAgg, pw0 = pw, cw0 = cw, cds = cw ? new Float64Array(M) : null;
      if (cw) { const c1 = new Float64Array(M); for (let i = 0; i < K; i++) { const cs = k === 0 ? list[i] : [list[i]]; for (let m = 0; m < M; m++) if (reach[m] > 0 && !cs.some((y) => has(m, y))) c1[m]++; } cw = cw0.map((q, m) => (c1[m] > 0 ? q / c1[m] : 0)); }
      pw /= K;
      for (let i = 0; i < K; i++) {
        const c = list[i], cs = k === 0 ? c : [c], rc = new Float64Array(M);
        for (let m = 0; m < M; m++) rc[m] = reach[m] > 0 && !cs.some((y) => has(m, y)) ? reach[m] : 0;
        g.board = b0.concat(cs); g.boardAll = g.board; g.street = g.board.length; g.prevAgg = g.lastAgg; g.bet = new Array(n).fill(0); g.cur = 0; g.raises = 0; g.lastRaise = bb; g.lastAgg = -1; g.callsNow = 0; g.foldsNow = 0;
        g.potAtStreet = g.put.reduce((x, y) => x + y, 0);
        const sn = snapFor(hero), L = events.length;
        events.push({ e: 'game:stage_began', d: { stageType: k === 0 ? 'flop' : k === 3 ? 'turn' : 'river' }, snap: sn }, { e: 'game:cards_deal_to_stack', d: cs.map((y) => ({ emitData: { stackID: 'community_stack', cardData: cardData(y, (k === 0 ? 50000 : k === 3 ? 60000 : 70000) + y) } })), snap: sn });
        const cd = checkDown(rc), val = rec((g.btn + 1) % n, new Array(n).fill(false), rc);
        for (let m = 0; m < M; m++) if (rc[m] > 0) { acc[m] += val[m] - cd[m]; raw[m] += val[m]; cnt[m]++; if (cds) cds[m] += cd[m]; if (acc2) acc2[m] += val[M + m] - cd[m]; }
        events.length = L;
        Object.assign(g, sv); g.bet = sv.bet.slice(); g.stack = sv.stack.slice(); g.put = sv.put.slice(); g.folded = sv.folded.slice();
        g.seq = sv.seq.map((q) => ({ pre: q.pre.slice(), flop: q.flop.slice(), turn: q.turn.slice(), river: q.river.slice() }));
        g.board = b0.slice(); g.boardAll = sba; g.street = sst; g.potAtStreet = spa; g.prevAgg = spv;
      }
      pw = pw0; cw = cw0;
      if (O.xcheck) return raw.map((x, m) => (cnt[m] ? x / cnt[m] : 0));
      if (cw && ctl) {
        const lv = live(), pt = g.put.reduce((x, y) => x + y, 0), spr = Math.min(g.stack[hero], Math.max(...lv.filter((i) => i !== hero).map((i) => g.stack[i]))) / pt;
        let t = 0; for (let m = 0; m < M; m++) if (cnt[m] > 0) t += W[m] * reach[m] * cw[m] * (all[m] - cds[m] / cnt[m]);
        const code = (k === 0 ? 0 : k - 2) * 1000 + (lv.length > 2 ? 100 : 0) + EDGE.filter((e) => spr >= e).length; ctl.set(code, (ctl.get(code) || 0) + t);
      }
      // What the betting adds, a member: its own mean over the sampled cards it doesn't hold, else the population's.
      let s = 0, t = 0; for (let m = 0; m < M; m++) if (cnt[m] > 0) { const q = W[m] * reach[m]; s += q * acc[m] / cnt[m]; t += q; }
      const avg = t > 0 ? s / t : 0, out = new Float64Array(M * DV);
      for (let m = 0; m < M; m++) if (reach[m] > 0) out[m] = all[m] + (cnt[m] > 0 ? acc[m] / cnt[m] : avg);
      if (acc2) { let s2 = 0; for (let m = 0; m < M; m++) if (cnt[m] > 0) s2 += W[m] * reach[m] * acc2[m] / cnt[m]; const avg2 = t > 0 ? s2 / t : 0; for (let m = 0; m < M; m++) if (reach[m] > 0) out[M + m] = all[m] + (cnt[m] > 0 ? acc2[m] / cnt[m] : avg2); }
      if (k === 0) {
        const lv = live(), r2 = (x) => Math.round(x * 1000) / 1000, ord = (i) => (i - g.btn - 1 + n) % n;
        nodes.push([opts.length, Math.round(sh * pw0 * 1e5) / 1e5, lv.length - 1, lv.filter((i) => i !== hero && ord(i) > ord(hero)).length, r2(g.put.reduce((x, y) => x + y, 0)), r2(g.put[hero] - put0), r2(mean(reach, all)), r2(mean(reach, out)),
          r2(g.stack[hero]), r2(Math.max(...lv.filter((i) => i !== hero).map((i) => g.stack[i]))), g.lastAgg === hero ? 1 : g.lastAgg >= 0 ? 2 : 0, g.raises || 0, K, quarters(reach, all, out).map((q) => q.map(r2)), ...(DV > 1 ? [r2(mean2(reach, out))] : [])]);
      }
      return out;
    }

    const opts = [], base = fill(1), vals = [], key = STREET_KEY[nb];
    const eqv = checkDown(base), potNow = g.put.reduce((x, y) => x + y, 0);
    const menu = O.menu ? O.menu(v, res) : null;
    for (const a of menu || (extra ? res.ranked.concat(extra) : res.ranked)) {
      const t = a.kind === 'fold' ? { t: 'fold' } : a.kind === 'check' ? { t: 'check' } : a.kind === 'call' ? { t: 'call' } : { t: 'raise', to: v.myBet + a.amount };
      const na = normalize(actor, t), t0 = Date.now(), s0 = Object.assign({}, stat);
      const acted = new Array(n).fill(true); for (let i = 0; i < n; i++) acted[i] = g.seq[i][key].length > 0 && g.bet[i] >= g.cur;
      events = [{ e: 'player:game:action_taken', d: { playerID: actor + 1, actionType: na.t, makeBetValue: na.add }, snap: snapFor(hero) }];
      first = {}; answers = null; cw = O.ctl === false ? null : fill(1); ctl = new Map(); pw = 1;
      const { sv, ac } = step(actor, na, acted), val = na.t === 'fold' ? fillV(0) : rec((actor + 1) % n, ac, base);
      Object.assign(g, sv); vals.push(val);
      opts.push({ kind: a.kind, amount: a.amount, add: na.add, ev: a.ev, ...(a.real ? { real: 1 } : {}), ...(a.more ? { more: a.more } : {}), O: mean(base, val), ...(DV > 1 ? { OT: mean2(base, val) } : {}), solves: stat.solves - s0.solves, ms: Date.now() - t0, answers, ...(ctl.size ? { ctl: [...ctl].map(([c, x]) => [c, Math.round(x * 1000) / 1000]) } : {}) });
    }
    // The spread over the population of each option less the first one (how much one dealt hand would have moved the price).
    opts.forEach((o, j) => { const d = Float64Array.from(vals[j], (x, m) => x - vals[0][m]), mu = mean(base, d); o.sd = Math.sqrt(mean(base, d.map((x) => (x - mu) * (x - mu)))); });
    return { opts, ...(nb === 0 ? { nodes } : {}), M, cd: mean(base, eqv), pot: potNow, stat, act: opps.map((i, o) => { if (cfg.known && !cfg.known[i]) return null; const w = pop.post[o].w, k0 = comboOf(g.hands[i]), s0 = score(g.board, k0); let q = 0; for (let k = 0; k < NC; k++) if (w[k] > 0) { const x = score(g.board, k); if (x < s0) q += w[k]; else if (x === s0) q += w[k] / 2; } return [w[k0], q]; }), hero: hk };
  }
  return { price };
};
module.exports.A = A; module.exports.B = B;
