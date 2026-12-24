# Bets into several friends

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## No raise with under half the pot

- Tried and dropped (2 Nov): no raise against a bet after the flop with 2+ opponents while hero's showdown share is
  under 0.5 (`input.mwRaiseEq`, kept as a simulator option): 4-handed +2.6 ± 8.2 and -0.1 ± 7.2, 5-handed -3.1 ± 8.6
  (4-5% of hands change). The exploit.js spot table had multiway raises at about -30 bb a hand against -8 for calls,
  but that compares hands, not choices.

## Preflop field by raise size

- Tried and dropped (2 Nov night, live budget, bots refit on 458 hands with the commitment habits, profiles-v5):
  the preflop field by raise size (`pfFieldBySize`, `pfOpenMulti`, `pfCallField`, with `pfFieldRange: false`,
  `pfMeasuredFlop: false`; each root raise meets the strongest hand that calls that size, hero's multiway share
  measured on preflopMulti's samples): 4-handed +2.1 ± 15.2, 5-handed +11.7 ± 15.6 and +20.0 ± 18.4, 6-handed
  -19.5 ± 18.5 and -7.3 ± 20.0 (pooled +1.4 ± 7.9; preflop decisions nearly unchanged in --diag). On top of it
  the 2.6x raise multiway (`pfRaiseHUOnly: false`): 6-handed -53.0 ± 24.5 and -7.1 ± 30.4, 5-handed -20.2 ± 24.2
  and -34.1 ± 26.5 (pooled about -29 ± 13; raises move from 3-8bb to 8-20bb, early seats and medium hands lose).
  An in-pot fade (`pfBigInPot`: players already in the pot continue x (30bb / raise-to)^2.5 above 30bb like players
  yet to act, fully below a twentieth of the raise-to in, not at all from a fifth; logs: under a tenth in, 4 of 53
  continued, a quarter or more 4 of 5), with `bigCliffFloor` 0.1: +192 ± 49 at 6-handed on the v4 bots, an artifact
  (weak hands first in folded 24% instead of 95%, raised 64% instead of 0): with the bots' reads players with little
  in were read as folding about 97% to big raises deeper in the tree, so raising and then shoving over a 3-bet paid
  with any hand; with real reads it changes 2 of 361 decisions (2 Nov export) and 4 of 207 (31 Oct session 2).
  Code on the heroPotTilt PR's history (f7989af to 3972560), reverted there. The night's regression checks (v1.8.1
  vs v1.8.7, v4 bots, live): 6-handed +34.7 ± 21.2 and +106.7 ± 23.1, 5-handed +61.8 ± 23.5 and +42.6 ± 23.1
  (pooled +60 ± 11). At 6-handed (exploit none) no bet hero faced would have been better folded (every
  foldsWouldWin <= 0).

## Folds to multiway bets, flat

- Hero's multiway bets (v1.8.28, `MW_BET_FOLD` {odds 2, from 0.3, to 0.45}; off since v1.8.42, below, and replaced by
  MW_BET_SLOPE in v1.8.52 (next note): `input.mwBetFold:
  true` turns it on, a number sets the odds): the first players to answer hero's bet into 2+ opponents (heads-up reads, before anyone stays) fold
  with odds x2 on the current street, ramped in from 30% to 45% of the pot (`statsHU.betOdds`, read in foldAtSize; Monte
  Carlo and the multiway turn and river solvers). All 113 of hero's postflop bets into 2+ friends in the logs to 5 Nov,
  re-solved at the live budget (251 answers): at 40%+ of the pot the first answers folded 70% where the solver said 52%
  (n 99; flop 64% vs 50%, turn 80% vs 53%, river 75% vs 60%), under 40% on target (43% vs 42%, n 136). Friends answer
  each other's multiway bets of that size as read (64% vs 64%, n 323), hero's not (73% vs 63%). Fold log-odds also rise
  0.71 ± 0.14 per ln(bet in bb) multiway against everyone (both halves of the logs agree), which isn't built in.
  Simulator, v12r regulars, live budget, 1,000 deals each, on vs off: 4-handed +48.2 ± 28.6 and -18.2 ± 28.7, 5-handed
  +6.4 ± 26.7, 3-handed -1.4 ± 31.3 (pooled +9.1 ± 14.3); phone 4-handed +9.7 ± 28.1. Neutral; the v12r bots fold to
  hero's big multiway bets only a third as much more than read as the friends do (everyone folds at 40%+ of the pot:
  bots 31% vs 25% predicted, n 214; friends 41% vs 23%, n 51), so the simulator can't show most of it. On since v1.8.28
  on the logs (merge bar above): everyone folding to hero's 40%+ multiway bets with nothing to call, predicted 0.28 ->
  0.47, actual 0.47 (n 34; log-likelihood -27.4 -> -24.1); under 40% of the pot 0.12 -> 0.15, actual 0.13 (n 62).
  Re-solving the 355 logged multiway decisions after the flop (frozen captures), 81 change: 38 checks become bets
  (mostly cheap stabs with 10-30% equity), 32 bets change size (value bets mostly smaller), 9 bets become checks (some
  strong hands check to keep callers: AA on 2c Ts 9h 3-way, T7 with the straight on 6-8-9), 2 flop raises become calls.
  Tests: the multiway product test runs with it off; top set 3-way on Qh 8d 3c now checks (the 1.5x-pot bet is
  everyone-folded 56% instead of 35%, about 77% of checking's EV); the four real stabs alone are about even (-1.0 to
  +0.16 chips; were -1.8), the flop king-high half-pot stab +0.6 over checking with the lookahead. Files: as above
  (scripts/mwsolve.js, mwfit.js, absz*.js).
  Per player since v1.8.29 (`mwBetOdds`, MW_BET_FOLD {fitOdds 2.8, tau 0.5, max 40}; `{ tau: 0 }` is the v1.8.28 rule):
  the tracker keeps each player's first answers to hero's multiway bets of 30%+ of the pot after the flop (`tally.mwFolds`,
  newest 40, { y fold, f bet/pot, n street, ck checked first, ag bet earlier, rr re-raised preflop, k opponents }; kept
  out of decay, merged over linked ids; stored hands fill it in once, `tagMwFolds`, the same 136 answers as replaying the
  raw events). Each player's answers are scored against predictAction's heads-up fold times the ramped table multiplier
  (2.8 there: predictAction folds 0.485 at 40%+ where the Monte Carlo's heads-up continue rates fold 0.52, actual 0.71),
  a log-odds offset u fitted with a normal prior (sd 0.5), and the engine uses 2 x exp(u). Rebuilt reads (all logs):
  MarkMaodjaoj 34 answers x2.45, gunner 18 x2.48, tawan 14 x1.79, mewnow 13 x2.05, imnotplaying 12 x1.54, Marker 10
  x1.65, Dew666 8 x2.25, Jagger 8 x2.30, Jelonte 7 x1.51. Marwin asked whether x2 came from Mark and mew alone: no, 17
  of 21 friends folded more than read (81 of 99 answers at 40%+), 69% vs 52% without the two; with 3 opponents x3.0, 2
  x1.8; a per-player multiplier fits no better than the shared one beyond chance (p 0.93). Out of sample (each answer
  from the player's earlier ones, Monte Carlo rates): per account tau 0.5 -114.56 nats against the shared x2 -114.67, per
  person (linked accounts) -115.51 (184 answers): no gain or loss yet; it is per player by the rule above. Log replay (all
  2,032 decisions, reads and answers from earlier hands, frozen captures): 16 decisions change, all multiway after the
  flop and near ties (bet sizes, 3 bets become checks, 1 check a bet); everyone folding to hero's multiway bets,
  predicted at hero's size: 40%+ of the pot flat 0.466 (log-likelihood -24.06), per player 0.452 (-24.11), actual 0.471
  (n 34); all sizes -50.27 both (n 96). So per player ties the flat rule on the logs; it is on by the per-player rule
  (the first replay's 24 changes and better fit came from later answers leaking into the captures, see Log captures).
  Simulator, v12r regulars, live budget, 1,000 deals each, per player (both reads) vs flat
  (`{"mwBetFold":{"tau":0},"checkBetTilt":{"learn":false}}`): 4-handed +28.3 ± 26.8, 5-handed +0.2 ± 21.2,
  `xp:riverxb` heads-up +1.0 ± 5.2 (53 of 2,000 hands differ), `xp:riverxb` + friends 3-handed -20.8 ± 21.9 (pooled
  +0.8 ± 4.8; the three multiway runs -0.6 ± 13.2): no real loss. Files: /mnt/project-files/patio-solver/sims/
  2026-11-06-perplayer/ (replay/ has the log replay and the split scripts).
  Off since v1.8.42 (11 Nov), on the hands it was not fitted on (the audit's switch ledger: hands after its merge, 5 Nov
  23:17 UTC to 11 Nov, frozen captures re-solved with it off, live budget, mix off). Hero's multiway bets of 40%+ of the
  pot with nothing to call: everyone folded 6 of 28 (0.21), read 0.38 with it and 0.20 without (log-likelihood -17.1
  against -15.0); at 30%+ 7 of 53, read 0.25 and 0.15 (-21.9 against -19.4). 6-10 Nov alone 3 of 24 (0.37 / 0.20); 11 Nov
  3 of 4 (0.44 / 0.25). The last player to answer after the others folded continued 79% there (27-44% before 6 Nov). Over
  all logs, the fitted hands included, on and off now tie (-41.2 against -42.4). A per-player version from x1
  (`{ odds: 1, fitOdds: 1.4 }`) scored in between (6-10 Nov -11.1 against -10.0 off; it ties off in sample). It changes 47
  of 191 multiway postflop decisions after the merge: with it off 20 bets become checks (mostly cheap flop stabs; 11 Nov's
  #37 river bluff into two players too), 17 bets change size, 4 calls become raises, 3 checks become bets, and 3 all-ins
  become checks or a call.
  Simulator, v15r regulars, live budget, 1,000 deals each, off vs on (rule set before the runs: off unless the pool is
  below -1 SE): 3-handed +30.1 ± 27.5 (seed 11601), 4-handed +40.0 ± 27.7 (11602) and -76.5 ± 26.6 (11603; button
  -33 ± 11, strong and good hands), 5-handed +12.3 ± 28.6 (11604); pooled about 0 ± 14. Files:
  /mnt/project-files/patio-solver/sims/2026-11-11-mwoff/, scripts/2026-11-11-ledger/ (foldll.js, out/).

## Folds to multiway bets by size

- Hero's multiway bets by size and table size (v1.8.52, `MW_BET_SLOPE` {slope 0.35, slope3 0.61, from 0.4, cap 1.5, pa 0.3,
  tau 0.6, max 40}; `input.mwBetSlope: false` is the v1.8.51 rule, an object replaces fields; `mwBetFold: true` still
  wins over it): when hero opens the betting after the flop into 2+ players, the first players to answer (heads-up reads,
  before anyone stays) fold with log-odds + (slope + slope3 with 3+ opponents) x ln(min(f, cap) / from), f = bet / pot,
  on the current street (Monte Carlo, the lookahead's current street, the multiway turn and river solvers' fold lists).
  Not when hero faces a bet (raises are COLD_RAISE's). Per player (`mwBetSlopeOwn`): the shift is x (1 + u), u from the
  player's own first answers above `from` (tally.mwFolds, scored as predictAction's heads-up fold + pa + the shift x
  (1 + u)), normal prior sd tau; advice reads carry `mwOdds` {mult, shift, n}.
  - Why (Marwin, 2 Dec: "So luck?"; friends folded 0.37 to his 40%+ multiway bets since 21 Nov, read 0.24): all 265 of
    hero's bets into 2+ friends with nothing to call (31 Oct - 2 Dec, frozen captures re-solved on main, 400 first
    answers). Under 40% of the pot the read is on target (first answers 0.35 read, 0.34 done, n 224; everyone folded 0.087
    of 161 bets, read 0.108); the gap grows with size and is far larger into 3+ players: first answers to 85%+ bets fold
    0.63 into two (n 54) and 19 of 20 into three or more; everyone folded to bets of a pot or more into 3+ players 7 of 8
    times, read about 0.19. Every period shows it. MW_BET_FOLD's flat x2 from 45% read medium bets into two players too
    high (6-11 Nov, 18 bets of 40-75% pot folded 3 times, read 5.8 with it), which is why it went off in v1.8.42.
  - Fit: on first answers relative to predictAction + 0.3 (the Monte Carlo's first answers fold 0.3 above predictAction in
    log-odds), normal prior sd 0.4 on each slope, about the 10-answer pull toward the read that the habit bots below get.
    Scored in order (fitted on the days before each day, 17 days, 226 bets), everyone-folds over main: sd 0.4 +5.6 nats,
    sd 1 (0.32 / 1.24) +7.7, the 3+ term off +4.3, MW_BET_FOLD per player +1.7; per player sd 0.5-0.8 adds about +0.1.
    In sample (log-likelihood of everyone folding, 265 bets): main -118.8, this -110.3; at 40%+ of the pot everyone
    folded 0.365, read 0.246 / 0.342 (n 104); into 3+ players 0.643, read 0.159 / 0.413 (n 14); by period 0.47 / 0.28 /
    0.37 (to 5 Nov, 34), 0.21 / 0.19 / 0.25 (6-11 Nov, 28), 0.38 / 0.25 / 0.38 (21 Nov - 2 Dec, 42).
  - The sd 1 fit (slope3 1.24) was dropped before the runs: in quick default-budget runs against the habit bots it made
    three times as many pot-and-a-half bets into 3+ players (68 against 21, nearly all air, equity 0.13), read
    everyone-folded 0.64 where they folded 0.50.
  - Log replay (frozen captures, live budget, mix off): 92 of 1,071 multiway postflop picks change (47 in kind), all where
    hero opens the betting. Into 3+ players 13 checks with air become 1-1.5 pot bets (equity 0.05-0.20) and value bets
    get smaller (2 Dec QdJd 108 -> 54 into 72); into two players 10 strong bets become checks and 18 medium bets change
    size.
  - Simulator bots: `cutFirstK` (bots.js; first answers to hero's flop and turn bets by opponents 2 / 3+ and size, on top
    of cutShift), fitted with fit-v14.js --first-k on BOT_DUMP runs: plain v16r bots fold first answers to hero's 85%+
    bets into 3+ players 0.54, fitted with the usual 10-answer shrink 0.81 (`{"2":[0.035,-0.064,0.037],
    "3":[0.098,0.129,0.317]}`), unshrunk 0.92. Live budget, B on vs A `{"mwBetSlope":false}`, 16 cloud chunks, rule set
    before the runs (on only if the habit tables pool above +1 SE and the plain ones not below -1 SE): habit bots 4-handed
    +15.4 ± 26.1 (800 deals), 5-handed +22.1 ± 24.4 (800), 6-handed +73.8 ± 40.6 (300), pooled +27.8 ± 16.3 (1.7 SE);
    plain v16r 4-handed -11.5 ± 34.6, 5-handed -24.6 ± 31.7, pooled -18.6 ± 23.4 (-0.8 SE); unshrunk bots (a second look)
    5-handed +88.5 ± 40.3. On the habit bots, split by the first decision where A and B differ: flop bets into 3+ players
    +8.9 ± 8.2 (air checks that become pot-and-a-half bets +11.2 ± 4.1, 103 hands), turn into 3+ +8.3 ± 3.9, flop into two
    -5.1 ± 7.7; on the plain bots flop into 3+ -10.5 ± 10.2. Watch: friends calling hero's big bets into 3+ players
    (the per-player multiplier follows each one's own answers). Files: /mnt/project-files/patio-solver/sims/
    2026-12-02-mwslope/ (CHUNKS.md, RESULTS.md, pool.js, k3diff.js), scripts/2026-12-02-mwfold/ (README.md).
  - Tried and kept off (10 Dec): the shift by the bet's size in chips (`MW_BET_SLOPE.chip`, null; `input.mwBetSlope:
    { chip: [5, 25] }` turns it on): the shift x clamp(ln(bet in bb / 5) / ln(25 / 5), 0, 1), none at 5bb or less, all of
    it from 25bb, one way; per player, each first answer scored with its own bet's ramp (`mwChipRamp`). What went in
    (v1.8.64, no advice change): the tracker records the bet in big blinds on every first answer (tally.mwFolds `b`;
    entries stored before fill it in once from the stored hands, `tagMwChips`, `db.mcTagged`, both panels), so a later
    re-check can score each friend's answers by chips. With `chip` null the engine is bit-identical (bench: all same).
    - Why (analysis/2026-12-10-evening.md, follow-up 1: since 2 Dec the panel's bets of 1.2 pots or more into 2+ players
      were folded to 3 times in 12 where it read about 7): the friends' extra folds come with bets big in chips, not big
      against the pot alone. First answers to 85%+ bets into 3+ players fold 0.64 under 8bb (n 14), 0.91 at 8-25bb (11),
      1.00 from 25bb (6); into two 0.53 / 0.73 / 0.67 (32 / 30 / 12). The 1.5-pot stabs that got called were small bets
      into limped pots. Everyone-folds, each day scored with slopes fitted on the days before: shipped +6.36 nats over
      the slope off, the ramp +7.77; since 3 Dec -1.62 against +1.79 (first answers -3.07 against +1.56). Every ramp
      from 3-20 to 8-30bb scores about the same.
    - Log replay (all 909 multiway decisions with nothing to call, frozen captures, live budget, mix off): 91 picks change
      (39 in kind); bets of 1.2 pots or more go to stronger hands (equity 0.37 -> 0.52; under 0.3 equity 19 -> 9); 10 Dec's
      three 1.5-pot stabs into three players in 4bb pots (#3399, #3403, #3410) become checks.
    - Simulator (v17r, live budget, 150bb, 42 cloud chunks, B the ramp vs A main; rule set before the runs: on only if
      the habit tables pool above +1 SE and the plain ones not below -1 SE). Habit bots (v17r plus the friends' first
      answers by opponents, size and chips: bots.js `cutFirstKC`, fitted with fit-v14.js --first-kc; 85%+ bets into 3+
      players fold 0.69 / 0.88 / 0.94 by chips, the friends 0.64 / 0.91 / 1.00): 3-handed -28.2 ± 15.1, 4-handed
      -16.8 ± 16.4, 5-handed +28.6 ± 15.0, 6-handed +26.0 ± 20.6; pooled +0.2 ± 8.2 (0.0 SE, 5,300 deals). Plain v17r
      3-handed -13.6 ± 15.8, 4-handed -27.8 ± 18.1, 5-handed -16.6 ± 16.8; pooled -18.7 ± 9.7 (-1.9 SE, 3,600 deals). So
      it stays off.
      - Split by the first decision where A and B differ: its own spots (hero opening the betting into 2+ players) add
        +1.2 ± 5.8 bb/100 on the habit tables (into 3+ +4.5 ± 4.0: air stabs that become checks; into two -3.3 ± 4.2:
        medium hands' 5-12bb bets) and -20.7 ± 7.2 on the plain ones (into two -16.3 ± 5.5); the rest is drift.
    - Files: /mnt/project-files/patio-solver/sims/2026-12-10-mwchip/ (CHUNKS.md, RESULTS.md, pool.js, chipdiff.js,
      profiles-v17r-chip.json, pilot-v16r/), scripts/2026-12-10-mwchip/ (README.md, rep/).
  - Tried and dropped (10 Dec night): the same fit redone on every hand to 10 Dec, `{ slope: 0.33, slope3: 0.33 }`.
    Logs: it ties the shipped slopes overall (everyone-folds +5.91 nats over off against +6.36, first answers +4.68
    against +4.24) and is 1-2 nats better since 3 Dec (-0.75 against -1.62, -1.40 against -3.07); at hero's own sizes the
    engine's Monte Carlo scores it -1.06 nats against main (since 3 Dec +0.41): into 3+ players it reads bets small in
    chips better and big ones worse. Log replay: 41 of the 909 picks change, 19 bets become checks (1.2-pot+ bets with
    equity under 0.3: 19 -> 5). Simulator (v18r, `--stack-mix real`, live budget, 28 cloud chunks; rule set before the
    runs, a no-loss check since it is the same fit with more hands: in unless below -1 SE): 4-handed +7.2 ± 7.2, 5-handed
    -27.9 ± 8.1, 6-handed -1.8 ± 12.4; pooled -7.3 ± 4.9 (-1.5 SE, 5,200 deals), so main's slopes stay. Its own spots
    (hero opening into 2+) -4.6 ± 3.8 bb/100, nearly all into 3+ players, where the air it checks gets folded to by the
    v18r bots (they fold to big multiway flop bets a little more than the friends). Files: sims/2026-12-10-mwslope3/
    (CHUNKS.md, RESULTS.md, firstdiff.js).

## Multiway fold structure

- Multiway fold structure (logs, first bets of 25-110% pot answered by 2+ friends, 128 hands): the first to answer
  folds 47%, the last 52% when the rest folded but 69% when someone stayed, and two players both fold 21% (three:
  26%). Multiplying each player's multiway fold rate gave about 38% for two. Since v1.7.2 players answer a bet in turn
  (those still to act first, then those who acted before hero): until someone stays each answers with their heads-up
  read (`sc.oppHU`, `respOrder` in `decide`), after that with the multiway one; the field solvers fold with the
  product of heads-up reads (`fieldStats(list, base, foldList)`). Against the old bots, which over-folded multiway
  the same way as the model (two fold together 38%), this lost -27 ± 20; against the refit bots (#36: 53% / 53% /
  63%, two together 31%) it gained +32.8 ± 21.2 (1,000 deals 4-handed; weak hands +30 ± 10, SB +33 ± 13).
  After someone has called, the logs fold 54% where the multiway read says 47% (37 spots; no caller yet: 52% vs 57%,
  93 spots, before #39's heads-up first answers). Since v1.7.7 players still to act fold with odds x1.3 once someone
  has called hero's bet or a bet hero called (`OVERCALL_FOLD`, `sc.oppAfter`, `input.overcallFold`; players who acted
  before hero keep the check-line read, #47). Simulator, 4-handed, 1,000 deals per seed: -8.4 ± 20.3, +26.7 ± 21.7,
  +11.2 ± 18.4, +36.9 ± 18.3 (pooled +16.6 ± 9.9). It makes the small multiway stabs a little better through the
  lookahead (fewer overcallers, so more heads-up river bluffs): the test's flop king-high stab went from 1.03 to 1.34
  chips over checking (pot 12); on the spot the stabs still lose about 1.8 chips. The same rule in the lookahead's
  multiway rounds on later streets (heads-up answers until someone calls, then the multiway read with odds x1.3;
  the plans are built from `statsHU`, so every answer there is heads-up) lost -0.8 ± 18.7 and -53.5 ± 20.4 on two
  seeds (pooled -27 ± 14), so later streets keep heads-up answers.
  Joint folds by size, exactly 2 opponents, first bets (both fold / product of heads-up rates): under 40% pot 9% / 5%
  (n 22), 40-75% 16% / 31% (n 19), 75-100% 38% / 48% (n 8), over 100% 60% / 49% (n 5); 3+ opponents at 75%+ 28% / 34%
  (n 18). So the product of heads-up rates holds overall (20% vs about 25% pooled); only mid sizes fall short, on
  thin data. Small multiway stabs that the log replay still flags on d7c8a9f (#35, #101, #112, #125 flops/turns,
  0.06-0.8 chips over check) are not from the fold curve: their immediate all-fold (7-27%) is close to the logs, and
  with `lookahead: false` each is -1.2 to -2.2 chips and checking wins. Their edge is the lookahead's river bluff after
  someone calls; the logs don't contradict it (river bets after a called turn bet took the pot 5 of 6 times
  multiway, 5 of 8 heads-up; hero's own barrels 4 of 5), but every sample is tiny. Scripts:
  /mnt/project-files/patio-solver/scripts/ (mw-stab-calibration.js, barrel-folds.js, mw-joint-folds.js).
