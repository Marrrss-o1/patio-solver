// Shrinks a solver result to what the overlay shows (shared by background.js and the workers).
// eslint-disable-next-line no-unused-vars
function slim(r) {
  const sc = (s) => s && {
    kind: s.kind, label: s.label, sizeLabel: s.sizeLabel || '', amount: s.amount,
    ev: s.ev, se: s.se, foldPct: s.foldPct || 0, reraisedPct: s.reraisedPct || 0,
    equityWhenCalled: s.equityWhenCalled, freq: s.freq, bpFreq: s.bpFreq,
  };
  return {
    street: r.street, pot: r.pot, toCall: r.toCall, stack: isFinite(r.stack) ? r.stack : null,
    bigBlind: r.bigBlind, inPosition: r.inPosition, lookahead: !!r.lookahead,
    best: sc(r.best), runnerUp: sc(r.runnerUp), ranked: r.ranked.map(sc),
    margin: isFinite(r.margin) ? r.margin : null, close: r.close, mix: r.mix, solver: r.solver, blueprint: r.blueprint, heroPot: r.heroPot || null,
    allinTie: r.allinTie || null,
    reraiseCut: r.reraiseCut || null, openCut: r.openCut || null,
    markMode: r.markMode || null,
    tadaMode: r.tadaMode || null,
    riverValue: r.riverValue || null,
    riverLine: r.riverLine || null,
    checkLine: r.checkLine || null,
    policy: r.policy || null,
    sidePot: r.sidePot || null, mcRiverFloor: !!r.mcRiverFloor,
    equity: r.equity, potOdds: r.potOdds, hero: r.hero, impliedOddsNeeded: r.impliedOddsNeeded,
    opponents: r.opponents.map((o) => ({
      name: o.name, pending: o.pending, aggressor: o.aggressor, profile: o.profile,
      type: { key: o.type.key, label: o.type.label, tip: o.type.tip },
      stats: {
        hands: o.stats.hands, vpip: o.stats.vpip, pfr: o.stats.pfr, af: o.stats.af,
        foldToBet: o.stats.foldToBet, confidence: o.stats.confidence,
        exploitWeight: o.stats.exploitWeight, accuracy: o.stats.accuracy, strengthBias: o.stats.strengthBias,
        callBig: o.stats.callBig, sbPlay: o.stats.sbPlay, tiltAgg: o.stats.tiltAgg, tiltPas: o.stats.tiltPas, tiltHero: o.stats.tiltHero,
        mwBet: o.stats.mwBet, tiltCheckBet: o.stats.tiltCheckBet ? { tilt: o.stats.tiltCheckBet.tilt, n: o.stats.tiltCheckBet.n } : undefined,
        // The per-player reads the hand log keeps (tracker noteAdvice); before v1.8.45 they never reached it.
        predAccuracy: o.stats.predAccuracy || undefined, rangeNoise: o.stats.rangeNoise, certainty: o.stats.certainty,
        heroPotOwn: o.stats.heroPotOwn ? { tilt: o.stats.heroPotOwn.tilt, n: o.stats.heroPotOwn.n } : undefined,
        tiltRaise: o.stats.tiltRaise ? { tilt: o.stats.tiltRaise.tilt, n: o.stats.tiltRaise.n } : undefined,
        chipTilt: o.stats.chipTilt ? { tilt: o.stats.chipTilt.tilt, slope: o.stats.chipTilt.slope, n: o.stats.chipTilt.n } : undefined,
        vsRaiseRead: o.stats.vsRaiseRead ? { odds: o.stats.vsRaiseRead.odds, nCold: o.stats.vsRaiseRead.nCold, mult: o.stats.vsRaiseRead.mult, nBet: o.stats.vsRaiseRead.nBet } : undefined,
        betRecent: o.stats.betRecent ? { odds: o.stats.betRecent.odds, n: o.stats.betRecent.n, on: !!o.stats.betRecent.on } : undefined,
        pfRecent: o.stats.pfRecent ? { raise: o.stats.pfRecent.raise, fold: o.stats.pfRecent.fold, n: o.stats.pfRecent.n, sess: o.stats.pfRecent.sess, on: !!o.stats.pfRecent.on } : undefined,
        raiseMixOwn: o.stats.raiseMixOwn ? { m: o.stats.raiseMixOwn.m, rr: o.stats.raiseMixOwn.rr, n: o.stats.raiseMixOwn.n, nrr: o.stats.raiseMixOwn.nrr, on: !!o.stats.raiseMixOwn.on } : undefined,
      },
      topClasses: o.grid.topClasses.slice(0, 8).map((c) => c.name),
      heroVs: o.heroVs, foldToBest: o.foldToBest, summary: o.summary || '', bluffChance: o.bluffChance,
    })),
  };
}
