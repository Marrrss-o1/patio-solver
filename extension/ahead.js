// Solving ahead (docs/notes/panels.md, "Solving ahead"): the spots hero is most likely to be in once the friend on turn has
// acted, worked out while that friend is still thinking, so the full solve can be there the moment hero's turn starts.
// Pure JS over a PatioTracker: the panel (overlay.js) sends the spots to the solver, and uses an answer only when the spot
// hero really gets is the same in every number (`key`). Nothing here plays, or changes the tracker it is given.
(function (root) {
  'use strict';
  const STREET_KEY = { 0: 'pre', 3: 'flop', 4: 'turn', 5: 'river' };
  const UP = (a) => a === 'bet' || a === 'raise' || a === '3bet';

  // An input as text, without what never moves the advice: the seed (a new one every decision), the clock, how long the
  // friends took to act (`tt`, which the engine never reads), and at what time this hand's own actions were noted down.
  // Two inputs with the same key are the same spot with the same reads.
  function key(input) {
    const t0 = input.handT;
    return JSON.stringify(input, (k, v) => {
      if (k === 'seed' || k === 'timeLeftMs' || k === 'tt') return undefined;
      if ((k === 't' || k === 'at') && typeof v === 'number' && t0 != null && v >= t0) return 0;
      return v;
    });
  }

  // A copy of the tracker that can hear made-up events: this hand, and the reads of everybody dealt into it. The other
  // reads are shared (an action never writes them). No listeners, no recorder of the policy's lists (they count at the end of
  // a hand, so they are not in this hand's inputs).
  function copyOf(t) {
    const h = t.hand, players = Object.assign({}, t.db.players);
    for (const p of Object.values(h.players)) for (const id of t.groupOf(p.auth)) if (players[id]) players[id] = structuredClone(players[id]);
    const hand = structuredClone(Object.assign({}, h, { raw: [], fp: null, fpActs: null, logEntry: null }));
    const c = Object.assign(Object.create(Object.getPrototypeOf(t)), t, { db: Object.assign({}, t.db, { players, history: [] }), hand, listeners: [], policy: null, pendingRaw: null });
    c.predictor = t.predictor ? t.predictor.fork(() => c.poolTally()) : null;
    return c;
  }

  // Everyone who can still act after player id, in turn: is hero the next one?
  function heroNext(t, id) {
    const order = t.seatOrder(), n = order.length, i = order.findIndex((p) => p.id === id), me = t.heroId();
    if (i < 0) return false;
    for (let k = 1; k < n; k++) {
      const p = order[(i + k) % n];
      if (!p.folded && !p.allin) return p.id === me;
    }
    return false;
  }

  // What the friend did in the same kind of spot in the stored hands, newest hands only: how often each kind of action, and
  // his sizes as chips here. His own hands first; everybody's where he has few.
  function habits(t, p, facing, pot) {
    const h = t.hand, st = STREET_KEY[h.street], bb = h.bigBlind || 1;
    const ups = (log) => log.filter((e) => e.st === 'pre' && UP(e.act)).length;
    const level = st === 'pre' ? Math.min(3, ups(h.log)) : facing > 0 ? 1 : 0;
    const limped = st === 'pre' && !level && h.log.some((e) => e.act === 'call');
    const own = { n: 0 }, all = { n: 0 };
    const chips = (e, seen) => {
      if (st !== 'pre') return Math.round(facing + (Math.max(0, e.amt - (e.facing || 0)) / Math.max(1e-9, e.pot + (e.facing || 0))) * (pot + facing));
      const to = level ? (e.to / Math.max(1e-9, seen.top)) * h.currentBet : (e.to / seen.bb) * bb;
      return Math.round(to - p.stageBet);
    };
    const note = (b, e, seen) => {
      b.n++;
      const k = UP(e.act) ? 'up' + chips(e, seen) : e.act;
      b[k] = (b[k] || 0) + 1;
    };
    for (const x of t.db.history || []) {
      const seen = { ups: 0, calls: 0, top: x.bigBlind || 1, bb: x.bigBlind || 1 };
      for (const e of x.log || []) {
        if (e.act === 'sb' || e.act === 'bb') continue;
        if (e.st === st && !e.hero) {
          const same = st === 'pre' ? Math.min(3, seen.ups) === level && (level > 0 || !!seen.calls === limped) : (e.facing > 0 ? 1 : 0) === level;
          if (same) { note(all, e, seen); if (e.who === p.name) note(own, e, seen); }
        }
        if (e.st === 'pre') { if (UP(e.act)) { seen.ups++; seen.top = e.to; } else if (e.act === 'call' && !seen.ups) seen.calls++; }
      }
    }
    return own.n >= 6 ? own : all;
  }

  // The spots hero is likely to be in once player `id` has acted, likeliest first:
  // [{ act, add, p, input, key, heroStageBet }]. Empty when hero doesn't act next, or nothing can be told yet.
  // opts: most (2), atLeast (0.2: how likely a spot has to be), clockMs (the game's clock for a turn).
  function guesses(t, id, style, opts) {
    const o = Object.assign({ most: 2, atLeast: 0.2 }, opts), h = t.hand, snap = t.snap, me = t.heroId();
    if (!h || h.finished || h.desync || !snap || id === me) return [];
    const p = h.players[id], hero = h.players[me], key0 = STREET_KEY[h.street];
    if (!p || !hero || p.folded || p.allin || hero.folded || hero.allin || h.board.length !== h.street || !heroNext(t, id)) return [];
    if (h.heroUids.map((u) => h.heroCards[u]).filter(Boolean).length < 2) return [];
    const sp = snap.players.find((x) => x.id === id);
    if (!sp || !(sp.stack > 0)) return [];
    let pot = 0;
    for (const x of Object.values(h.players)) pot += x.total;
    const facing = Math.min(sp.stack, Math.max(0, h.currentBet - p.stageBet)), acted = hero.seq[key0].length > 0;
    const others = Object.values(h.players).filter((x) => !x.folded && x !== p && x !== hero).length;
    // Hero acts after a check, call or fold only if he still has to: he owes chips, or has not acted on this street.
    const owes = !acted || hero.stageBet < h.currentBet, b = habits(t, p, facing, pot);
    const bb = h.bigBlind || 1;
    const list = [];
    for (const [k, c] of Object.entries(b)) {
      if (k === 'n') continue;
      if (k.startsWith('up')) {
        const add = Math.min(sp.stack, +k.slice(2));
        if (add >= facing + bb || (add > facing && add === sp.stack)) list.push({ act: 'raise', add, c });
      } else if (k === 'fold') { if (facing > 0 && owes && others) list.push({ act: 'fold', add: 0, c }); }
      else if (k === 'check') { if (!(facing > 0) && owes) list.push({ act: 'check', add: 0, c }); }
      else if (k === 'call') { if (facing > 0 && owes) list.push({ act: 'call', add: facing, c }); }
    }
    const by = new Map();
    for (const x of list) { const k = x.act + x.add, y = by.get(k); if (y) y.c += x.c; else by.set(k, x); }
    const out = [...by.values()].map((x) => Object.assign(x, { p: x.c / Math.max(1, b.n) })).filter((x) => x.p >= o.atLeast).sort((x, y) => y.p - x.p).slice(0, o.most);
    return out.map((x) => spot(t, sp, x, style, o)).filter(Boolean);
  }

  // The input after one made-up action of the friend, or null.
  function spot(t, sp, x, style, o) {
    const c = copyOf(t), me = t.heroId(), heroPos = t.heroPos();
    const after = Object.assign({}, t.snap, { players: t.snap.players.map((y) => (y.id !== sp.id ? y : Object.assign({}, y, { stack: Math.round((y.stack - x.add) * 100) / 100, playState: x.act === 'fold' ? 'folded' : y.stack - x.add <= 0 ? 'all_in' : y.playState }))) });
    try {
      c.handle('player:game:action_taken', { playerID: sp.id, playerPos: sp.posType, actionType: x.act, makeBetValue: x.add, wasServerAutoAction: false }, t.snap);
      c.handle('game:player_turn_ended', { playerID: sp.id, playerPos: sp.posType }, after);
      c.handle('game:player_turn_started', { playerID: me, playerPos: heroPos, turnTimeDurationMS: o.clockMs || 0, turnTimeElapsedMS: 0 }, after);
    } catch (e) { return null; }
    return asked(c, x, style, o);
  }
  function asked(t, x, style, o) {
    const b = t.solverInput(style);
    if (b.error) return null;
    const input = Object.assign({}, b.input, o.clockMs > 0 ? { timeLeftMs: o.clockMs } : {}, o.extra || {});
    return { act: x.act, add: x.add, p: x.p, input, key: key(input) };
  }

  // Hero acts first before the flop: his spot is known as soon as his cards are, about a second before his turn starts.
  function firstToAct(t, style, opts) {
    const o = Object.assign({}, opts), h = t.hand, me = t.heroId();
    if (!h || h.finished || h.street !== 0 || h.desync || !h.utgPos) return [];
    const hero = h.players[me];
    if (!hero || hero.pos !== h.utgPos || hero.acted || hero.allin || h.log.some((e) => e.act !== 'sb' && e.act !== 'bb') || h.heroUids.map((u) => h.heroCards[u]).filter(Boolean).length < 2) return [];
    const g = asked(t, { act: 'first', add: 0, p: 1 }, style, o);
    return g ? [g] : [];
  }

  // The spot after one given action of player `id` ({ act, add: chips put in }), whatever his habits are (test/ahead.test.js).
  function after(t, id, x, style, opts) {
    const sp = t.hand && t.snap && t.snap.players.find((y) => y.id === id);
    return sp ? spot(t, sp, Object.assign({ p: 1 }, x), style, Object.assign({}, opts)) : null;
  }

  root.PatioAhead = { key, guesses, firstToAct, after };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.PatioAhead;
})(typeof self !== 'undefined' ? self : globalThis);
