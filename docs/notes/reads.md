# How the friends are read: rates, ranges, tilts, trust

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Hero's story

- Hero's story: with `heroActions`, the engine builds hero's range as a solid regular's (`HERO_STYLE`). If that range looks
  stronger than average on the board, opponents' fold rates shift up (`credibility`, up to ±8%), on both the
  multiway and the heads-up reads (`o.statsHU`, which multiway first answers use since #39; #41 put the shift back
  there after #39 had dropped it; sim -13.3 ± 21.8, as expected with bots that ignore hero's line). The river solver
  models hero's range directly, so it does not take the shift.
  Recentred heads-up (v1.8.34, `STORY_CENTRE` 0.05; `input.storyCentre: false` is the old rule, a number sets it): with
  one opponent the shift is lowered by 0.05. It is measured against all hands, so nearly every line looks strong: on the
  465 first answers to hero's heads-up bets after the flop in the clean full log (31 Oct - 6 Nov, frozen captures,
  re-solved on main; postbets-main.json) it averaged +0.05, and the all-fold was predicted 0.414 against 0.342 done
  (z -3.2; Mark 0.395 vs 0.314, n 315; everyone else 0.452 vs 0.400, n 150), 0.362 without the shift (Mark 0.344, the
  rest 0.399; by street Mark flop 0.33 vs 0.30, turn 0.35 vs 0.37, river 0.37 vs 0.24). Mark's over-folding heads-up
  (6 Nov later session) was this shift. Its ups and downs still predict (log-odds slope 2.5 ± 0.8 on top of the read,
  1 as built; with hero's line in the bottom third answers folded 0.28 against 0.42 predicted), so it is recentred,
  not dropped. Log-likelihood as built -295.5, no shift -294.1, recentred -290.4 (re-solved); a centre fitted on one
  half of the log in time (0.055, 0.090) scores +1.5 / +1.1 nats over the old rule on the other. Not per player: on top
  of the recentred shift a per-player offset from each player's earlier answers loses out of sample (-1.2 / -3.3 /
  -8.7 nats at sd 0.3 / 0.5 / 1, Mark too; only his river +0.5 over 50 answers), and the 0.05 corrects the
  measurement, not a habit. Multiway bets keep the shift (MW_BET_FOLD was fitted on top of it). On hero's 465 bets 30
  picks change, all small flop bets (14-60% equity) becoming checks (19 of them were called, 3 raised); of all 917
  heads-up decisions after the flop 48 change kind (42 flop bets -> checks), none on the turn or river (the turn and
  river solvers don't take the shift). Simulator (the bots ignore hero's line, so no-loss check), v12r regulars, live
  budget, 1,000 deals each, on vs `{"storyCentre":false}`: heads-up -8.9 ± 23.8 and +19.3 ± 20.8, 3-handed
  -19.1 ± 19.2, 4-handed -26.2 ± 21.9 (strong and good hands); merged on the logs (merge bar) at that point. Two more
  after the merge: 3-handed -25.1 ± 26.0 (seed 9305), 4-handed +14.0 ± 21.2 (9306; big blind +27.2 ± 13.7, strong
  hands -11.8 ± 7.3). All six pooled about -7 ± 9 (heads-up +7 ± 16, 3-4 handed -13 ± 11): no real loss, so it stays
  on at every table size (it only touches heads-up spots there). Files: /mnt/project-files/patio-solver/sims/
  2026-11-06-story/. Phone budget (the 6 Nov postflop changes together: B main vs A `{"storyCentre":false,
  "heroPotTilt":{"own":0},"riverRaiseTilt":{"learn":false}}`, v12r, 1,000 deals each): heads-up -14.1 ± 24.2, 4-handed
  -3.5 ± 26.2 (pooled about -9 ± 18): no real loss there either. Files: sims/2026-11-06-phone/.
  It plays each runout against 4 opponent versions (`VARIANTS`: as read, foldier, stickier, more aggressive) and
  blends in the worst one by `robustWeight` (larger when reads are thin). Scenarios with `sc.stress` (hero all-in,
  or every caller all-in) also shift the current fold decision in those variants; other bets don't.

## Count decay

- Counts decay 0.3% per hand a player is dealt into (`DECAY` = 0.997 in tracker.js, about 330 hands of memory; it
  was 1%, which forgot everything after ~100 hands), so they are floats. Round before display. Last 80 shows kept.
  On the 1 Nov session faster decay predicts facing-bet answers better (0.9: 0.861 -> 0.840) but preflop actions
  and shown hands worse; nearly all of that gain comes through the table size step (below), which the simulator
  needs, so DECAY stays.
  Tried and dropped (6 Nov afternoon, Mark's account raising 41% of hands against a read of 9%): faster decay for a
  player while their read predicts their recent actions worse than an average player's (EWMA of the per-action
  surprise gap, window 0.93, margin 0.05 nats, decay 0.8 while above it). All logs, 7,418 friend actions:
  0.7673 -> 0.7657 nats per action (-11 total, parameters picked on the same logs); that afternoon's Mark
  1.141 -> 1.046. It changes 6 of the session's 58 decisions, all sizes and near-ties; the one fold it should
  have fixed (KTo against his 4.5bb open, a 3-bet at his real 41%) stays a fold. A global decay of 0.95-0.99
  predicts all logs no better (0.766-0.771 against 0.767), Mark included. Files:
  /mnt/project-files/patio-solver/scripts/2026-11-06-session2/ (shift-tracker.js, shift-sweep.txt, pfr41.txt).
  Out of sample (the 79 hands after, 6 Nov 13:56-14:50, same parameters): 0.7844 -> 0.7861 (+0.6 nats over 337
  actions), Mark worse (0.732 -> 0.748, +3.7 nats over 232), Jagger better (-3.1 over 105). Mark went back to his usual
  game ten minutes later (first in heads-up: limp 17 of 19, raise 2; PFR 8%), so a read that had chased the 41% was
  wrong for the rest of the day; his plain read predicted him better than an average player's (0.732 against 0.766).
  Files: scripts/2026-11-06-session3/ (shift-oos.txt, markpf.txt).

## Reads model

- Reads model (`computeStats` in engine.js): hierarchical Bayesian. VPIP, PFR (share of VPIP), bet, fold and raise
  (share of continues) are logistic random-effects fits (`fitFamily`): rate = sigmoid(mu_context + u + v_context),
  player effect u with a Student-t(3) prior (scale `tau`), per-context effects v (`tauC`). Contexts: position, street,
  c-bet, heads-up vs multiway (fold only; tally `stMw`, older tallies keep `stOld`). Other rates are beta-shrunk
  (`betaRate`). Priors live in `READ_PRIORS`: `home` (= `typical`, fitted on Marwin's three logs, 278 hands, with
  `node test/fit-priors.js <logs>`), `tight`/`loose` (shifted home), `solid` (the old typical; `HERO_STYLE`, used for
  hero's own range). `pool` (tracker `poolTally()`, every known player's counts) adds the table's own rates to the
  prior (`POOL_K` 120 pseudo-counts, minus the player being read). With the home prior the solver reads friends'
  ranges as wider and weaker than before: it opens more, re-raises more in min-raise wars and calls wider on the river.

## Multiway reads

- Multiway pots: `computeStats(..., { multiway })` uses multiway fold rates (friends fold more with others still in);
  createAnalysis also builds `statsHU` and `planFor` (playOut) uses it once everyone else has folded.

## Range noise

- Range noise (`applyAction`): each line keeps a share `rangeNoise` (home prior 0.45, MAP per player from showdown
  likelihoods `nl` over `NOISES`) of hands that take it whatever their strength; on bets it scales with bluff share
  and bet size (`rangeNoiseAgg`). Without it shown hands scored worse than a random guess.

## Turn and river raises

- Turn and river raises keep only a quarter of the range noise, with no extra for small raises (8 of 10 shown river
  raises were strong).
  `input.flopBigRaise` (off) does the same for flop raises of pot or more: in the 31 Oct + 1 Nov logs 5 of 6 shown
  postflop raises of pot or more were top pair or better, and a 6.7x-pot flop check-raise shove (Aura Qd7d on Qs 7h 8s)
  was read as 31% no-pair hands. On that spot it only moves hero's equity 0.69 -> 0.67 (still a call). Not judged on
  the simulator: the bots pick postflop raise sizes independently of their hand (`raiseShove`), so they would score it
  against an assumption the logs contradict. On the reads benchmark (187 hands) it made shown hands after raises of
  pot or more fit worse (x1.25 -> x1.13, 6 shows; all shows x1.63 -> x1.62), so it stays off. Revisit with more
  shown big raises.

## Bet, then called a raise

- `betcall` street action (bet, then called a raise): buildRange applies the call after the bet; counts as aggressor.

## Range tilt

- Tilt: home prior agg 0, pas -0.15 (betting lines fit +0.15 but showdowns over-sample value there); since v1.8.54 a
  player's own tilt is pulled to it 8x harder (TILT_FIT, below).
  The tilt also lands on players yet to act preflop, whose hands are dealt, not chosen, so the big blind's range leans
  toward weak hands (top x0.55, worst x1.8) and the Monte Carlo has them continue less than the read (5 Nov: duke read
  continuing 37% against a 6bb open, Monte Carlo 24%). `input.pendingTilt: false` (off, except on two-player tables since v1.8.35, below) drops it for them. Predicted
  folds at hero's preflop raises, all logs to 5 Nov (n 206): 41% -> 35%, actual 32% (log-likelihood -109.1 -> -102.8);
  heads-up opens 70% -> 58%, actual 54% (n 68); raises over a lone limper unchanged (55%, actual 37%: limpers acted).
  56 of 643 logged preflop decisions change, mostly tighter (23 raises become folds, 18 raises get smaller). Simulator,
  live budget, v10 bots, 4-handed, 1,000 deals, on vs off: -18.8 ± 29.0 (button -24.0 ± 14.3, good hands -19.1 ± 16.8),
  neutral, so off. Opens beat their EV by 4.7bb in the 4 Nov audit (pfFlopEdge), so the tilt may partly stand in for
  that edge. Files: /mnt/project-files/patio-solver/sims/2026-11-05-untilt/, analysis/2026-11-05-session2.md.
  Re-run on the v12 bots (5 Nov, 4-handed, live, 1,000 deals each): all friends -25.3 ± 22.3, regulars (v12r)
  -46.7 ± 26.9 (pooled about -34 ± 17; strong and good hands lose in both), so the tilt stays.
  Leak hunt, 6 Nov (all logs to 5 Nov, reads from earlier hands): the solver predicts friends fold to hero's opens 61%
  of the time, they fold 42% (224 opens, z -6.6; heads-up 73% vs 52%, 3.5-5bb opens 70% vs 42%); pendingTilt off gives
  45%. First answers to anyone's 3.5-4.5bb open fold 41% where vsOpenRead says 57% (n 143), and a size correction fitted
  on one half of the logs scores better on the other (log-loss 0.684 -> 0.668, 0.656 -> 0.645; vocurve.js). pendingTilt
  off with pfFlopEdge 0.10, v12r regulars, 4-handed, live: +22.1 ± 27.0 against main (neutral; it plays more hands). So
  the tilt still looks like a stand-in for raise EV the flop leaves miss, not a read to calibrate away.
  Re-checked 6 Nov night, with the 0.10 multiway edge (v1.8.35; clean full log, hero's preflop raises at 3+ handed
  tables, predicted all-fold at hero's size): pendingTilt off fits 10.8 nats better over 240 raises, nearly all of it
  3-handed opens (n 72: predicted 0.490, off 0.344, actual 0.347; 4-handed opens 0.330 / 0.220 / 0.259, n 27), and the
  v12r bots have the habit (main over-reads their folds to hero's 3-handed opens too: 0.278 vs 0.200, n 195), so the
  simulator can judge it. Live, v12r, 1,000 deals each, off vs on: 3-handed +34.6 ± 30.6 (seed 9321; small blind +50.7
  ± 19.8) and -49.4 ± 30.4 (9323; small blind -37.3 ± 20.5, medium hands -36.0 ± 18.2), 4-handed -11.3 ± 28.6 (9322);
  pooled about -9 ± 17. No win, so the tilt stays at 3+ handed tables. Files:
  /mnt/project-files/patio-solver/sims/2026-11-06-untilt3/.
  Third look (8 Nov, with v1.8.36's 0.14 multiway edge, at which the button opened 93% 3-handed in the simulator, so the
  tilt might now double-count the edge): on the logs (frozen captures, mix off) pendingTilt off changes 53 of 847
  preflop decisions at 3+ handed tables (40 raises become folds, mostly junk opens like J2s, K4o, 96o; 10 small-blind
  raises become completes) and 72 raise sizes (54 smaller). Live, v12r, 1,000 deals each, off vs on (rule set before the
  runs: merge above +1.5 SE pooled): 3-handed -44.8 ± 29.2 (seed 10851; button -39.2 ± 19.6) and -15.6 ± 29.1 (10853),
  4-handed -7.1 ± 31.6 (10852) and -39.2 ± 28.9 (10854); pooled about -27 ± 15. Off opens less (button 91 -> 79-81%
  3-handed, early 53-55 -> 41-42% 4-handed) and smaller (button 4.4 -> 2.9bb 3-handed, early 4.6 -> 2.8bb 4-handed); in
  two of the runs most of the loss is later drift (hands with the same preflop that part afterwards). The tilt stays.
  Files: sims/2026-11-08-untilt14/, scripts/2026-11-08-untilt14/.
  Fourth look (11 Nov, on v14r, whose bots answer hero's first preflop raise as the friends do pooled over table sizes):
  the two-player rule at every table size (B `{"pendingTilt":false,"pfLimpCurve":true}` vs main), live, 1,000 deals each,
  two-stage rule (a confirmation batch on fresh seeds only if the screening pools above +1 SE): 3-handed -9.9 ± 28.5
  (seed 11301) and -17.5 ± 35.0 (11302), 4-handed -29.3 ± 31.6 (11303) and -14.4 ± 26.4 (11304); pooled about -17 ± 15,
  so no confirmation. B opens less from early seats and the button (4-handed early 38 -> 27%, button 70 -> 63%) and
  defends the big blind more (51/30 -> 66/43 VPIP/PFR); the big blind and weak hands lose most (-33.4 ± 15.2 and
  -23.7 ± 11.4 in 11304). v14r's 4-handed bots fold to hero's 3.5-5bb opens less than the friends (0.62 against 0.79),
  which favours B, so bots that match there wouldn't turn it. Files: sims/2026-11-11-pfpkg/.
  Fifth look (11 Nov, on v16r, whose bots also answer hero's first preflop raise by table size): the same A/B and rule,
  3-handed +13.8 ± 34.0 (seed 11701) and +12.0 ± 28.1 (11702), 4-handed +26.6 ± 29.7 (11703) and -38.3 ± 25.9 (11704;
  strong and good hands -16.8 / -19.5, every seat down); pooled about 0 ± 15, so no confirmation and the tilt stays at 3+
  handed tables. No seat or hand group is outside 2 SE in any run. Files: sims/2026-11-11-pfpkg16/.

## Showdown reads move slowly

- Showdown-based reads move slowly (#60): `SHOW_VALUE_K` 30 pseudo-shows behind a player's value share of bets
  (`stats.valueShare`, was 5) and the home prior's range tilt penalty k 30 / kUp 100 (was 6 / 20). Per-player
  showdown fits overfit: shown hands were predicted worse the more a player was seen. Shown-hand likelihood on
  simulated bot hands x1.75 -> x1.80, real logs x1.69 -> x1.70 (players seen most x1.65 -> x1.70). Simulator
  +26.7 ± 14.5 (2,000 deals 4-handed). Ignoring showdowns in the reads altogether was +16.6 ± 16.5; per-bot action
  reads vs the table average came out about even over three seeds (+24 ± 20, +9 ± 21, -4 ± 21 for dropping them).

## Steadier tilt fit

- Steadier tilt fit (v1.8.54, `TILT_FIT` {scale 8}; `input.tiltFit: false` is the v1.8.52 rule, a number sets the scale):
  a player's learned range tilts (`stats.tiltPas` for check and call lines, `stats.tiltAgg` for betting lines, fitTilt in
  computeStats) are pulled to the home prior's centre (-0.15 / 0) with k 30 x 8 = 240 and kUp 100 x 8 = 800.
  - Why (8 Dec review, analysis/2026-12-08-session.md): the shows' log-likelihood is nearly flat between the grid's
    -0.15 and 0, and fitTilt's best point moved on a few tenths of a nat. The same shows scored against slightly
    different reads (on the panel, and in a rebuild) put Mark's passive tilt at -0.15 and at -0.075, and that alone
    flipped 8 Dec #123's 49bb river bet (KJo, trips against his three-street check-call; panel bet, rebuild checked; he
    had fours full). Dew's split the other way at #144. With x8 both read -0.15 and both bet #123's river, so it makes the
    pick stable; it would not have saved that hand.
  - Logs (scripts/2026-12-08-tiltfit/: tiltseq.js records every show the rebuild scores, with the read's window and each
    account's earlier shows; tiltfit.js scores rules): every show predicted from earlier shows, at the tilt the engine
    plays (the learned tilt plus CHIP_TILT's slope x ln(bb in / 15)). x8 against the old rule: passive +4.0 ± 4.2 nats
    over 767 shows, betting +10.2 ± 3.2 over 1,271. Each half of the logs in time is up (+1.0 / +1.6 and +3.0 / +8.7),
    showdowns only too (+3.9 / +3.8), and every regular (Mark +0.0 / +6.7, Dew +2.7 / +0.9, Jagger +1.1 / +1.5). x2 /
    x4 / x16 / x32: +7.6 / +11.8 / +14.6 / +15.3 in all; no learning at all (the prior's centre for everyone) +15.3; the
    posterior mean instead of the best point (the 8 Dec review's first idea) -5.1, since it moves across the flat stretch
    more, not less; reading each account's whole history instead of the 80-show window adds nothing either (with x8
    +14.5). So per-player tilts as fitted
    don't beat the group's yet; x8 is the smallest scale on the plateau, keeping a player's own tilt for strong evidence
    (offset = slope / (2 k x 8): 40 shows leaning 0.2 nats each move it about 0.11). Scored without the chips tilt the
    old rule looked better in big pots (30bb+: -2.7 / -1.9): its per-player tilts were standing in for the chips tilt,
    which the engine adds on top, so they double-counted there. The pooled best tilt is -0.15 on passive lines (0 only
    0.4 nats behind over 767) and 0 on betting lines, so the centres stay.
  - Log replay (frozen captures of all 7,090 hero decisions, live budget, mix off; captf.js, solvetf.js): 5,992 have an
    opponent whose tilt moves; 633 picks change, 342 in kind (preflop 153 of 2,830, flop 99 of 1,574, turn 61 of 940,
    river 29 of 648), 554 of them within 1bb either side's way. Reseeding alone (every 4th decision at seed 2) changes
    100 of 1,498 picks, this 138: flop and turn changes are mostly noise, preflop (59 against 13) and river (8 against 0)
    are real. The 37 call/fold flips with every opponent's cards shown come out -47bb for x8 at the shown cards' equity
    (8 that reached a showdown -73, mostly 21 Nov #1542's two pair calling Jagger's river straight; 29 shown after
    Marwin folded +26): too few to weigh against the shows.
  - Simulator (no-loss check: the bots don't trap and keep one style all night; rule set before the runs: on if every
    table pooled is not below -1 SE), v16r regulars, live budget, 18 cloud chunks, B on vs A `{"tiltFit":false}`, each
    side scoring shows its own way (agents.js passes the variant's tiltFit to scoreShow): heads-up -23.4 ± 28.5 (600
    deals), 3-handed -16.1 ± 39.0 (600), 4-handed -21.3 ± 22.6 (600), 5-handed -7.2 ± 41.8 (400), 1,200 warm-up hands
    (about a friend's 80 shows) 3-handed +23.2 ± 36.3 and 4-handed +44.9 ± 39.2 (400 each), `xp:trap` + friends
    4-handed -3.8 ± 41.7 (400), 300bb 4-handed +32.7 ± 71.9 (400); every table -5.2 ± 12.3 (-0.4 SE, 3,800 deals), so it
    is on. The plain 300-warm-up tables pooled -19.3 ± 15.0 and the 1,200 ones +33.2 ± 26.6: watch for a loss where the
    reads are young. Files: /mnt/project-files/patio-solver/sims/2026-12-08-tiltfit/ (CHUNKS.md, RESULTS.md, pool.js,
    firstdiff.js).

## Read accuracy and trust

- Read accuracy: showdowns (`scoreShow`, `FIT_VERSION` 2, stale fits rescored a few per hand by `rescoreStale`) and
  every action (`tracker.predictor` = `makePredictor`, tally `pred` {n, read, pop}: log-loss of the read vs an
  average player). Trust = showdown hit rate x action score; exploitWeight = clamp((0.5 + 0.4 n/120) x trust, 0.3,
  0.95). The opponent's fixed strategy in the solvers gets weight exploitWeight, an adaptive one the rest.
  Tried and dropped (24 Nov, Marwin: does the solver over-trust thin reads, like Ploen's 5 showdowns?): trust from the
  table's showdown hit rate instead of the player's own (`input.trustShows: false`, `TRUST_HIT` 0.9; in the engine, off).
  On all logs to 24 Nov (993 shows, each predicted from the shows before it) a player's own hit rate predicts their next
  show worse than the table's at every shrinkage (-17.5 nats at the read's +2/+4, -4.4 at +18/+40), players with 30+
  shows too. Simulator, v16r regulars, live budget, reads from nothing each block (--warm 0), 600 deals each, B vs main
  (rule set before the runs: on if pooled above -1 SE): heads-up -26.1 ± 24.1 (seed 12482), 3-handed -14.5 ± 27.1
  (12483), 4-handed -69.0 ± 20.2 (12481), 5-handed +2.1 ± 21.8 (12484); pooled about -30 ± 11, so it stays off. The bots
  keep one style all night, so there a bot's own hit rate does tell how good its read is, and the table's 0.9 trusts
  reads whose shows missed. Files: /mnt/project-files/patio-solver/sims/2026-11-24-trust/.

## Reads benchmark

- `test/reads-bench.js <logs>`: sequential prediction benchmark (log-loss by seen-hands bucket, open responses,
  shown-hand likelihood). `--engine=a,b` compares engines, `--from=<ISO>` scores only later hands. v1.4.0 vs the
  rebuild on three logs: actions 0.831 -> 0.787, seen 0-9 0.958 -> 0.879, open responses 1.31 -> 1.00, shown hands
  x0.73 -> x1.72 (on the 100 hands the priors never saw: 0.809 -> 0.776, x0.92 -> x1.45). Simulator: about +8 ± 12.
  Held-out on the 1 Nov session (59 hands, v1.7.9, read after the older logs): all actions 0.879 (v1.4.0) -> 0.851,
  facing bets 0.899 -> 0.861, shown hands x0.67 -> x1.41 (#60 alone x1.31 -> x1.41). Folds against hero's bets are
  on target there (residual +0.02 ± 0.31 log-odds heads-up). Refitting READ_PRIORS.home on all four logs moves
  nothing out of sample (vsOpen fitted on one session scores worse on the other than the hand-set prior, both
  ways: 1.026 -> 1.084, 1.011 -> 1.036); the full refit also made top set check 3-way (pfr blinds .258 -> .291).
  Not refitted. POOL_K 60/240, SIZE_K 32-512, SHOW_VALUE_K 15/60, fold tau 0.1-0.35: all within 0.003.
  Think time: slower checks show stronger hands (r -0.19 ± 0.09 per show, both sessions) but check speed does
  not predict folding to a bet afterwards (slope -0.17 ± 0.27, n 165), so it is not used.

## Folding after having bet

- `foldAfterAgg` (tally `aggVsN`/`aggVsFold`): folding to a bet after having bet or raised earlier in the hand.
  When an opponent has an aggressive line (`aggroFold` in analyzeSync), plans and the river, turn and flop solvers
  scale fold rates by foldAfterAgg / foldToBet (about x0.7). Without it the solver floated turn bets with air
  planning river bluffs. The tally mixes a bettor facing a raise (folds about 25%; continueRule's raiseAggFold
  covers that) with players who bet an earlier street, and those fold MORE than the plain read once they check
  on the current street: friend bots 63% vs 49% (n 96; river 79% vs 53%), logs 67% vs 44% (n 9), where the scale
  said about 35%. Before they act on the street the plain read fits (bots 40% vs 43%, n 174; logs 50% vs 54%, n 10).
  So now (`input.aggroFold`, default 'unacted') the scale is skipped once they checked on this street;
  'all' is the old rule, 'none' drops it. Live budget, 4-handed, 1,000 deals: 'unacted' vs 'all' +9.9 ± 17.7,
  'none' vs 'all' -0.1 ± 23.4. Sticky exploiter (600 deals): +19.5 ± 15.0 and +12.0 ± 31.9; 'none' also dropped
  the scale in the plans' later streets and brought the floats back (51 river bets after a turn call with under 30%
  equity, against 14; 'unacted' 19). In the turn solver's river subgames after an in-tree turn bet
  (`aggScaleIfAgg`) the scale still applies when they check the river: skipping it there too lost -23.1 ± 13.8
  4-handed (Mac, live, seed 311) against +16.8 ± 20.6 heads-up (seed 312), so it stays.

## Bets after calling

- Bets after calling (v1.8.7, `READ_PRIORS.home.afterCall`; `input.afterCall: false` turns it off, an object replaces
  it): a turn or river bet by a player who only called the street before (a lead into that street's bettor, or a bet
  once checked to) is read with that line's bet rate (odds x0.43 on the turn's rate, x0.48 on the river's), no range
  noise and half the bluff share (`buildRange` passes `afterCall` to `applyAction`). Friends bet the turn after
  calling 13% of the time (87 chances) and the river 26% (77), against 25% / 48% after a checked street and 43% / 55%
  after betting it (all logs, 369 hands); the read used the street's whole rate (prior 26% / 42%) with about half the
  range random. Every turn lead after a flop call in the new logs was shown (4 of 4, none unshown: Q8 and T8 two pair,
  J8 turned top pair, J9 turned straight, all made by the turn card). Shown turn bets after a call fit x2.07 -> x3.30
  of a random guess (8 shows, mean quantile 0.78 -> 0.63), river x1.51 -> x1.54 (11 shows, 0.64 -> 0.50; river leads
  after a call also include unshown pot-size bets and one fold to hero's raise). Two pair or better in leballs' range
  on 2 Nov's K3o hand (Qs Kh 2s Td, 55% lead after calling hero's flop raise; he had J9) 25% -> 53%; the advice there
  went from all-in (equity 0.48) to fold (0.38 with the first version), and JJ calls instead of raising Jelonte's two
  pair. Simulator, live budget, against v1.8.6, 1,000 deals each, this version: 4-handed -15.1 ± 13.9, +10.2 ± 14.5,
  +32.7 ± 12.1, 5-handed +0.7 ± 11.2 (pooled +8.1 ± 6.4; premium hands -4.4 / -7.2 / +2.8 / -1.0 of it). The first
  version (noise x0.25, bluffs as read) pooled -0.1 ± 5.8 over seven runs (4-handed +19.7, -6.7, -2.7, +7.1, -29.5;
  3-handed -3.7; 5-handed +12.4), phone -13.4 ± 16.6; turn only +6.1 ± 15.8, -10.1 ± 15.6. The merged version's runs
  had the first version's prior in the showdown fits (scoreShow); not run at the phone budget. The bots' bets after a
  call are value-heavy too (`lineBet` -2.6 in log-odds). Results in /mnt/project-files/patio-solver/sims/
  2026-11-02-aftercall/ (results.txt). Revisit with more shown leads, and check the phone budget.

## Shown hands are not a fair sample

- Showdown reads only see hands that were shown, so they over-sample hands that got called. Bluffs that won
  uncontested are invisible unless the player shows voluntarily.

## Raises follow preflop aggression

- Raises after the flop follow preflop aggression (v1.8.65, `RAISE_LINK`: READ_PRIORS.home.raiseLink {pfr 0.3};
  `input.raiseLink: false` is the v1.8.64 rule, a number sets pfr): the raise family's prior (computeStats, fitted after
  the others) moves in log-odds by 0.3 x the player's own PFR offset (the PFR family's u), so a player who seldom raises
  preflop starts from a lower raise rate facing a bet after the flop, and their own raises move it from there. Players
  with no preflop count and hero's own range (solid) are unchanged. makePredictor takes a ctx, so the simulator scores
  each side of an A/B with its own read (agents.js passes the variant's raiseLink).
  - Why (10 Dec research note, finding 1: passive players raise facing a bet about half as often as read; tawan 0.046
    against 0.072, n 239): every friend's answer to a bet after the flop in the logs to 10 Dec (5,619, 465 raises; read
    530.5), predicted from earlier hands (scripts/2026-12-10-trap/ raisebench*.js, anaraise2.txt). Nats over the read:
    pfr 0.2 / 0.3 / 0.4 / 0.5 / 0.8 +7.6 ± 1.9 / +9.9 ± 3.0 / +10.9 ± 4.1 / +10.7 ± 5.2 / +2.6 ± 8.6; 0.3 is the first
    half's best (to 20 Nov +3.2 ± 2.2, from 21 Nov +6.6 ± 2.0). A wider tau (0.7) +4.5 ± 3.1, the bet offset instead
    -4.5 to +3.4, a lower raise level for everyone +2.2 to +4.7 (on top of 0.3, +1.0: not built). The gain is in
    passive players with few answers (leballs, kaka, Ploen, tawan: 18 raises where the read said 38, +5.6 nats); players
    with hundreds of answers barely move (Primechoo -0.3, Jagger +0.1). Linking families was tried on the first logs
    (bet -> raise, VPIP -> fold: under 0.003 log-loss); this one is 0.0018 nats an answer, but a raise is rare.
  - Log replay (frozen captures of all 4,197 hero decisions after the flop, live budget, mix off; capraise.js,
    solveraise.js, anaraise3.js): the opponents' raise reads move by -0.003 on average (sd 0.009). 57 picks change, 25
    in kind (13 checks become bets, 8 of them flop bets into 3+ players, 4 with under 0.3 equity into passive players;
    7 bets become checks; 5 call/fold/raise swaps), 32 bet sizes; all near ties (by its own EVs +0.12 ± 0.05bb each, by
    the old -0.10 ± 0.04). What came back can't tell them apart.
  - Simulator (v18r with `--stack-mix real`, live budget, 12 cloud chunks on fresh seeds, B on vs A `{"raiseLink":false}`;
    rule set before the runs: on unless the four tables pool below -1 SE): heads-up +4.1 ± 7.3 (1,800 deals), 3-handed
    +5.1 ± 16.9, 4-handed with no warm-up (young reads, where the link matters most) +13.3 ± 16.8, 5-handed -3.2 ± 10.7
    (1,200 each); pooled +3.3 ± 5.4 (+0.6 SE, 5,400 deals; by hands +4.3 ± 6.8): no loss and no win of its own, so it is on
    for the reads (merge bar's exception). No first-difference spot outside 2 SE. The stopped v17r run had one heads-up
    chunk, -29.0 ± 20.7. Files: /mnt/project-files/patio-solver/sims/2026-12-10-callwidth/v18r/ (RESULTS.md).

## Answers to hero's raises

- Answers to hero's raises after the flop (v1.8.44, `COLD_RAISE` {odds 2, rr 0.25, tau 0.5} and `RAISED_RR` {mult 0.7,
  fitMult 0.6, tau 0.5}; `input.coldRaise: false` / `input.raisedRR: false` are the v1.8.43 rules, a number sets the
  table's odds / mult). All logs to 21 Nov (1,584 hands; every logged decision re-solved on main from frozen captures,
  every friend's answer to a raise after the flop scored with the read from earlier hands; scripts/2026-11-21-session/):
  - Players facing a bet and a raise who hadn't bet the street (checked earlier, called the bet, or not acted yet) fold
    more than read: 0.70 against predictAction's 0.54 (n 117; fold odds x2.0, +5.5 nats; fitted on either half in time,
    x2.15 / x1.85, each scores the other +2.1 / +3.1 nats), and re-raised 0 of 117 times against 7.4 predicted. Against
    hero's raises 0.83 where the Monte Carlo said 0.59 (n 41: checked 0.89 vs 0.64, called 0.75 vs 0.52, not acted 0.91
    vs 0.60), and everyone folded to hero's multiway raises 0.33 of the time against 0.12 (n 27). Fold odds x2 and
    re-raise share x0.25 for those players, in the Monte Carlo's first answers to hero's raise and, when hero only calls
    a street someone raised, for the players still to act (they skip OVERCALL_FOLD then). The multiway turn and river
    solvers play the field as one hand and don't take it.
  - A bettor facing hero's raise re-raised 5 of 76 times where the Monte Carlo said 0.205 (rrAgg 2x; at 1x about 0.10);
    over everyone's raises bettors re-raised 15 of 203 against predictAction's 25.2 (x0.60). So 0.7x their raise rate.
  - Per player: the tracker keeps every answer to a raise after the flop (`tally.vsRaise`, newest 60, out of decay,
    merged over linked ids: { y f/c/r, f price / pot, n street, role b bettor / x raiser / c called / k checked / u not
    acted, ck, ag, rr, h hero raised }; stored hands fill it in once, `tagVsRaise`, `db.vrTagged`; 29 of 30 players'
    lists the same as replaying the raw events). `vsRaiseReads` fits a log-odds offset on the player's cold answers
    against predictAction's fold (sd 0.5) and one on their answers as the bettor against its raise share x 0.6; advice
    reads carry `vr` {cold, nCold, rr, nBet}. At the end of the logs: Mark cold 12 of 17 folded (x2.43), as the bettor
    0 re-raises in 40 (x0.50); Dew345 x2.51 (25) and 3 in 17 (x1.05); Jagger x1.91 (7) and 4 in 49 (x0.59).
  - On the 76 hero raises (frozen captures with the per-player lists): all-fold predicted 0.190 -> 0.210 (0.342 done;
    log-likelihood -57.7 -> -54.9), re-raised 0.205 -> 0.085 (0.066 done; -29.2 -> -20.6). Of the 473 logged decisions
    facing a bet after the flop, 14 picks change, 8 in kind (5 flop raises become calls, mostly draws and medium hands
    that wanted the cold callers; 2 calls become raises).
  - Simulator (v16r regulars, live budget, 1,000 deals each, both on vs both off; rule set before the runs: on if pooled
    above -1 SE): 3-handed +17.6 ± 19.1 (seed 12101), 4-handed +24.4 ± 23.2 (12103) and -23.9 ± 25.6 (12102), 5-handed
    -25.2 ± 19.2 (12104); pooled about -1 ± 11. The bots fold cold to hero's raises about as the friends do (flop 0.81 vs
    0.83, table check) and re-raise them about twice as often (flop heads-up 0.18 vs 0.12), which the per-player
    multiplier learns from their answers. Files: sims/2026-11-21-vsraise/.
  - Not changed: the bettor's own fold to hero's raise (raiseAggFold 0.55): the Monte Carlo said 0.26 where 0.355
    folded (n 76), but the first half of the logs is on target (odds x1.05) and the second half x2.45. Watch it.
  - Tried and dropped (10 Dec night): that fold (`RAISED_FOLD`, code at dae3da7 on claude/project-thread-ufeo7o). To
    Marwin's raises after the flop the bettor folded 0.479 where main read 0.261 (n 169, every street, both halves of the
    logs; to friends' raises 0.325 against 0.242), so a bettor facing hero's raise was read as answering a bet of the
    raise's price (their fold curve at price / pot, x2 in fold odds multiway, per player from their own answers), one
    way (each raise valued at the lower of the two answers' EVs; the river and turn solvers only with hero ahead of the
    range). Log replay: everyone folding to his raises read 0.197 -> 0.388, done 0.418 (log-likelihood -134.5 -> -113.2);
    87 of 1,107 picks change, all raises taken away (flop raise -> call 44, smaller 25, turn and river raise -> call 18).
    Simulator (v18r with the table's stacks, live budget; rule set before the runs: on only above +1 SE): -18.5 ± 5.4
    bb/100 over the first 6,050 deals, when the chunks not yet started were cancelled; with every chunk that ran
    -12.8 ± 3.9 over 12,100 (heads-up -19.0 ± 4.5, 3-handed +1.1 ± 10.9, 4-handed +8.0 ± 10.4). Its own spots
    -6.9 ± 3.1, nearly all strong hands whose raises became calls (0.7+ equity -8.4 ± 1.7; turn and river raises, the
    turn solver's -4.3 ± 1.3 of it; flop raises that became calls +0.2 ± 1.3bb each). The logs say the same overall: what
    came back at his 157 logged raises was -1.7 ± 4.2bb against main's EV and +6.4 ± 4.2 against the fix's (8bb lower,
    12bb on 0.7+ equity); luck-corrected and with his later departures from the advice added back (Luck-corrected log
    results), -2.7 ± 4.1 and +5.3 ± 4.2. By street that is main's flop raises -9.9 ± 3.9 (the fix's -2.3 ± 3.8) and
    turn +12.3 ± 9.6: right overall, high on the flop and low on the turn. The v18r bots fold to hero's flop raises as
    the friends do (0.35-0.47 against 0.16-0.19 read), so the flat flop result was a fair test. So the friends do fold
    more to his raises than read, but the read's raise EVs are right: the hands that really continue are weaker than the
    top of the betting range. Check what came back against each arm's EV, not only the
    fold calibration, before changing an answer. Files: /mnt/project-files/patio-solver/sims/2026-12-10-raisedfold/
    (RESULTS.md), scripts/2026-12-10-research/rfold/.

## Recent betting

- Recent betting (v1.8.45, `BET_RECENT` {lam 0.95, sd 0.5, max 60}; off: `input.betRecent: true` turns it on, an object
  turns it on and replaces fields, `false` doesn't compute it): a player's bet rate when they can open the betting after
  the flop (check or bet, no bet in yet) moves with their newest such chances. The tracker keeps the newest 60 per player with the read's P(bet) before
  each (`tally.betRecent` { p, y, t }, out of decay, merged over linked ids in time order, since a friend can go back and
  forth between accounts; stored hands fill it in once with the current read's P(bet), `tagBetRecent`, `db.brTagged`:
  on all logs the same chances and answers as replaying the raw events for all 31 accounts, offsets within 0.03 for
  players with 80+ hands). The engine fits a log-odds offset u on them (`betRecentOdds`: weight lam^age, newest 1,
  normal prior sd `sd`) and scales the player's bet rates after the flop (betFreq, cbet, every street's) by exp(u) in
  odds before the range is built, so their earlier bets this hand read as wide as their betting now. Advice reads carry
  `br` {odds, n, on} whether it is on or off, so the hand log shows each player's offset either way.
  - Why (24 Nov review, analysis/2026-11-24-session.md): the read remembers about 330 hands (DECAY), and on 21-24 Nov
    Jagger bet 0.74 of those spots against a read of 0.57 (n 101, z 3.7) and Mark 0.51 against 0.35 (n 84, z 3.2), on
    every street and initiative role, after both had been on target before. Everyone else 0.44 against 0.41.
  - All logs (3,649 chances, each predicted from earlier ones, through the real tracker with the panel's links;
    scripts/2026-11-24-full/brcheck.js): +25.1 nats over the read, and better in each period (31 Oct-3 Nov +5.6, 4-5 Nov
    +2.2, 6-7 Nov +3.7, 10-11 Nov +5.8, 21-24 Nov +7.8); Mark +7.3, Jagger +8.3, everyone else +9.5. For scale, the read
    beats an average player's read by 135.8 nats there. lam 0.93-0.97 and sd 0.5-0.7 score about the same.
  - Held out (24 Nov 13:03-13:51, hands the read was never tuned on): +3.2 nats over 188 chances, every player better.
    Mark (Primechoo) bet 0.55 against a read of 0.38 (0.47 with the offset), Dew345 0.15 against 0.24 (0.20), leballs 0.19
    against 0.32 (0.30). Second held-out session (24 Nov 15:10-15:42, 7-8 handed): +2.9 over 106 (SE 1.24), 5 of 7 players
    better (leballs bet 0 of 13, read 0.30, with the offset 0.21; Ploen 0 of 18, 0.18 / 0.14); both sessions +6.1 over 294
    (2.7 SE); all logs +31.2 over 3,943. It changes 1 of that session's 48 picks (a near-tie flop bet becomes a check).
    Files: analysis/2026-11-24-session3.md, scripts/2026-11-24-late/.
  - Only betting drifts: the same offset on folds to bets loses (-7.8 nats over 2,700 answers), on raises facing a bet it
    gains +0.3 over 2,802, and faster decay of the whole read was dropped on 6 Nov (DECAY, above). Preflop raises gained
    +15.0 nats over 4,133 (Dew, mkorn and Mark; Jagger -2.8): not built.
  - Log replay (frozen captures, live budget, mix off): 185 of 1,855 postflop picks change, 96 in kind. Turn: against
    players betting less than read hero bets where it checked (11 of 21 check -> bet), against players betting more it
    checks to them (9 of 11 bet -> check). 9 calls and raises swap, 6 calls and folds; on the shown cards those are mixed
    and too few to judge. 24 Nov's 83 hands: 4 of 202 picks change, 2 in kind, both near ties.
  - Simulator (v16r regulars, live budget, 1,000 deals each, on vs `{"betRecent":false}`; rule set before the runs: on
    if the regulars pool above -1 SE): heads-up +8.6 ± 23.2 (seed 12454), 3-handed -10.1 ± 27.8 (12453), 4-handed
    +14.7 ± 23.5 (12451) and -39.2 ± 26.6 (12457), 5-handed +12.6 ± 20.7 (12456); pooled +0.4 ± 10.7, no loss. Against
    `xp:switch` (loose and tight every 100 hands), the case it was built for: heads-up -36.3 ± 30.5 (12455), 4-handed with
    friends -17.1 ± 22.3 (12452) and -34.6 ± 26.3 (12459); pooled -27.2 ± 14.9. That switcher also calls, raises and
    plays preflop looser when it bets more, where the friends' folds and raises didn't drift (above), so the read is off
    by default. Against `xp:switchbet` (only the betting when nobody has bet moves, loose and tight every 100 hands;
    rule set before the runs: on if heads-up, 3-handed and two 4-handed runs pool above -1 SE): heads-up +29.3 ± 27.1
    (seed 12462), 3-handed with friends -34.6 ± 26.3 (12464), 4-handed -57.9 ± 27.8 (12463) and +2.8 ± 24.9 (12461);
    pooled -14.1 ± 13.2 (-1.07 SE), so it stays off. The loss is in the lag after each switch: of the runs' average
    -15.1, the first half of each 100-hand phase gives -14.7 ± 8.3 and the second half -0.5 ± 10.7 (the offset weighs
    about the newest 20 chances, so it points the old way for a while after a switch). The 3-handed run split by the first decision where A and B differ
    (`--diag`): flop -21.4 ± 16.4, turn -13.5 ± 14.7, river +2.2 ± 6.6, preflop drift -1.9 ± 13.0; flop checks that
    become bets -13.3 ± 6.0 (101 hands). The friends' drift on the logs lasted sessions (Jagger and Mark, 21-24 Nov),
    not 100 hands, so a switcher on a longer period is the open question. Files: sims/2026-11-24-betrecent/ (runsb.sh,
    firstdiff.js, phase.js).

## Raised bettors fold less

- Raised bettors fold less (v1.7.4): continueRule scales a raised bettor's fold-to-bet by 0.55 (was 0.75;
  `input.raiseAggFold`). Logs: a bettor who got raised folded 6 of 19 times (32%), called 9, re-raised 3; x0.75 gave
  about 45-50% at the usual raise sizes, so hero's raises (weak ones most) looked better than they are. Simulator
  against 0.75: 4-handed +22.6 ± 20.6 (1,000 deals), heads-up +11.7 ± 18.6 (1,500 deals). This is the cause behind
  the audit thread's flop-raise gate (pooled about +15 ± 9 on 3+ handed tables, -17 ± 13 heads-up), which is not merged:
  on top of 0.55 a multiway-only gate lost -18.6 ± 14.4.

## Big bets are not stronger

- Friends' big bets are not stronger (`READ_PRIORS.home.bigBetMedium` {size 0.9, floor 1}; `input.bigBetMedium:
  false` turns it off): on bets of 0.9 pot or more every hand of medium strength or better (hs >= 0.35) bets at
  least at the player's bet rate (the `MEDIUM_BET` floor elsewhere is 0.3 of it), so a pot-size bet is no longer read
  as the top of the range plus bluffs. Logs (31 Oct + 1 Nov, 87 shown first bets after the flop): mean made-hand
  percentile 0.84 under 0.45 pot, 0.78 at 0.45-0.85, 0.70 at 0.85-1.2, 0.61 above, and 10 of 23 shown bets of
  0.85 pot or more were medium pairs. Shown hands after a pot-size or bigger bet x1.08 -> x1.26 of a random guess
  (22), all shows x1.58 -> x1.63 (both sessions up), action log-loss unchanged. Hero's own range (solid) keeps the
  old polarized rule. Less noise, a lower value share or a wider bet rate on big bets did not fit (the shown big
  bets were mostly medium pairs, not the draws and air the bluff slot picks). It changes 2 of 416 logged hero
  decisions (a pot-size flop bet called with bottom pair, a bigger preflop raise). The simulator's bots bet big
  with weaker hands only with `--bot-params '{"sizeTell":-0.6}'` (test/sim/README.md); at the default they are flat.
  Simulator, on vs off, 1,000 deals each: with sizeTell -0.6, 4-handed live +14.5 ± 13.0 (cloud) and -1.0 ± 13.4
  (Mac), phone -7.0 ± 15.6, heads-up live +20.1 ± 23.6 (Mac); default bots 4-handed live +12.6 ± 11.1. Pooled about
  +7 ± 6: neutral to slightly positive, as expected from a change that moves few decisions (v1.8.2).

## Fold-by-size curve

- Fold-by-size curve (#35): `modelFold` is log-odds linear in the bet size, logit(fold) = logit(ftb) +
  0.9 ln(min(f, 0.8) / 0.33) + 0.2 ln(f / 0.8) above 0.8 pot (`FOLD_CURVE`); `ftb` is read as the fold rate against
  a third of the pot. Fitted on the logs' first responses to postflop bets: 20% folds to min-bets, 35% at
  0.15-0.25, 44% at 0.25-0.4, 52% at 0.4-0.55, 67-74% at 0.55-0.9, about 68% above (the old curve, elasticity 0.8
  around 0.6 pot, said 33% at a third and 49-56% at 0.55-0.9). Face log-loss 0.903 -> 0.894 on three logs. Size
  buckets keep the sizes seen (`vs.<bucket>.fs`/`fn`); `stats.sizeAnchor[bucket]` = (fs + 2 x center) / (fn + 2)
  is where the bucket's rate sits in `foldAtSize` (min-bets used to pull the small bucket down). Sim vs v1.7.0:
  +16.8 ± 14.5. Tried and dropped: calls as noisy as `rangeNoise` (-42 ± 16); taking the best-EV bet size instead
  of the smallest within noise (+19 ± 14 alone, but 1.5x-pot overbets went from 4% to 9% of postflop bets, some
  with weak hands: the winner's curse of an argmax over noisy sizes); exploit-weight scaling (already at its 0.95
  cap for regulars).

## Size reads

- Size reads: table first, then the player (#37). Each size bucket's fold rate is the size curve
  (`modelFold(stats.foldToBet, anchor)`), moved in log-odds by how the rest of the table answers that size compared
  with the curve (`prior.poolRest` from `pooledPrior`: pool counts minus the player, `TABLE_SIZE_K` 20 pseudo-counts),
  then by the player's own folds (`SIZE_K` 64 pseudo-counts, was 4). On three logs a friend's answer to one size
  compared with the others was noise: facing-bet log-loss 0.894 -> 0.883 (table average alone 0.886). k 64 without the
  table step lost -34 ± 16 on the #36 bots (they call small bets more than the curve says). predictAction's raise
  share divides by the fold rate raiseFreq was built from (multiway raises predicted 12%, real 9%, now 10%). Sim
  +48.3 ± 14.6 vs v1.7.2 (2,000 deals 4-handed). Tried and dropped: linking families (bet effect -> raise prior,
  VPIP -> fold), more shrinkage on vsOpen / 3-bet / foldAfterAgg (all under 0.003 log-loss); EV - 1 SE size
  tie-break -6.2 ± 12.7. Dropping the table step predicts unseen hands better (facing-bet log-loss on the 1 Nov
  session 0.861 -> 0.848; the 31 Oct and 1 Nov sessions read after the older logs 0.858 -> 0.851; bots' hands
  0.829 -> 0.831), but it loses at the live budget (1,000 deals 4-handed each): -28.5 ± 15.9 on the #36 bots (mostly
  button, strong hands), +10.2 ± 18.8 and -31.8 ± 17.4 on the refit bots (profiles-v3, seeds 502 and 503; small blind
  and weak hands, as hero stabs more weak flops without it), pooled about -17 ± 10. It changes no preflop decision
  (preflop never reads the size buckets), and folds against hero's bets stay on target either way (all logs, heads-up:
  predicted 0.47 with it, 0.48 without, actual 0.46, n 65). So it stays: the bots answer each size the same way all
  night and answer hero like each other, the friends don't (heads-up they fold less to each other's bets than the
  read at every size, about 0.05-0.10). A level-neutral table step (shape only) scored no better (0.863).
  Fewer pseudo-counts predict the logs worse (facing hero's bets 0.912 at 64, 0.915 at 32, 0.920 at 16, 0.928 at 8).
  Tried and dropped: a Student-t prior on each bucket's shift (same curvature as 64 pseudo-counts at 0, so it learns
  only a big, steady habit): the same on the logs within 0.001, +11.8 ± 10.2 on plain friend bots (v4, 2,000 deals),
  -5.1 ± 30.6 against the elastic exploiter. That exploiter's leak (about -52 ± 17 bb/100 against `none`, v4 bots,
  600 deals) can't be learned from size reads: it is elastic only against hero, and the reads pool every bettor's
  bets (one block: it folded 17% to hero's small bets, 35% to the others', read 0.31), so SIZE_K 8 was -19.5 ± 19.3.
  Real friends would give far too few answers to hero's bets per bucket in a session for a hero-only read.
  exploit.js `--xp elasticall` gives the same size answers to every bettor, which a read can learn.
  The friends are not elastic against hero (all logs, reads replayed in order, first answers to hero's postflop
  bets): under 45% pot they fold 36% heads-up (read 35%, n 39) and 46% multiway (44%, n 37); 45-85% pot 65% (55%,
  n 17) and 86% (64%, n 14); 85%+ 56% (66%, n 9). So no hero-only size read was built.

## Shown-hand strength

- Shown-hand strength (all live hands are shown at showdown, 127 of 127 in the logs, so a called river bet's shown
  hand is a fair sample of the betting range): the shown hand's strength quantile in the predicted range on the full
  board is 0.55 ± 0.05 after a river bet (n 34; 31 Oct 0.61, 1 Nov 0.40), 0.52 ± 0.06 after a river call (n 15),
  0.53 ± 0.04 after a river check (n 53); 0.5 is on target. Script: rb-hero.js in
  /mnt/project-files/patio-solver/scripts/ (reads-bench-lines.js with these two tables).

## Hero's pots read stronger

- Hero's pots read stronger (v1.8.9; `HERO_POT_TILT`, `input.heroPotTilt`; false turns it off, a number sets a fixed tilt):
  (Since v1.8.40 the chips-in tilt below replaces it, unless `input.chipTilt: false`.)
  after the flop, an opponent in hero's pot who did not bet or raise the flop gets extra strength tilt on their range
  (`stats.tiltHero`, added to the bias in buildRange), ramped in from 10bb to 25bb of pot. The tilt is learned from
  the table's own shows (`heroPotLearned`): shows record whether hero was still in and the big blinds the player put
  in (`show.hp`); the tracker sums scoreShow's tilt log-likelihoods of flop-passive shows with 15bb+ in, in hero's
  pots and in the rest (`heroPotShows`), and the engine takes the tilt that fits hero's pots on top of the one that
  fits the rest, shrunk to the prior 0 by 15 pseudo-counts, so there is no tilt until the table's shows ask for one.
  Without `heroPotShows` it is off.
  Shown hands, all six logs (308 hands, reads from earlier hands only; quantile 0.5 = on target): in hero's pots
  with 15bb+ in after a passive flop the shown hand sits at 0.74 of the predicted range (n 23; per session 0.78 /
  0.65 / 0.76, best tilt 0.5 / 0.15 / 0.3, and 0.3 beats no tilt in every session), after a flop bet or raise 0.52
  (n 6), under 15bb 0.50 (n 15), in pots hero is not in 0.51 (n 110). Likelihood of those shows x2.30 -> x2.93 of a
  random guess. Folds to hero's bets are on target (predicted 0.47, actual 0.50, n 109) and more range noise does
  not fit, so the friends continue as often as read but with stronger hands: they check-call strong hands in hero's
  pots. Outcomes agree: hero's turn and river decisions against flop-passive opponents came back 9.8 ± 2.7 bb below
  the advised EV (16.4 ± 4.6 in 15bb+ pots), against flop aggressors 1.9 ± 12.0; in the simulator both are on
  target (+4.7 / +0.2). Rebuilding the reads from the logs' raw events, the learned tilt is 0.35 after 50 hands and
  0.3 from 150 on (23 shows in hero's pots, 61 in the rest). The bots can't be made to trap (a knob gave 0.53-0.58),
  so on them a fixed 0.3 is pure cost: v6 bots, live, on vs off, 6-handed -31.3 ± 24.9 and -55.4 ± 23.2, 5-handed
  +24.9 ± 21.7 and -44.8 ± 20.2, 4-handed +17.9 ± 26.0 and -36.0 ± 22.4, 3-handed +29.3 ± 31.1 (pooled -18 ± 9,
  6-handed -44 ± 17; premium and strong hands value-bet less). Learned (212fe7d), vs off on bots that don't trap,
  live: v6 6-handed -20.2 ± 18.9, -9.7 ± 18.9, -2.5 ± 15.8, 5-handed +2.4 ± 19.2, -4.3 ± 19.5, -22.2 ± 19.1,
  4-handed +0.4 ± 17.0, -21.2 ± 19.0, +3.3 ± 21.0, 3-handed +3.7 ± 21.8; v7 6-handed -2.4 ± 15.7, 5-handed
  +7.5 ± 14.3, 4-handed +3.0 ± 20.8 (pooled -4 ± 5). With the floor at 0 (`min`) and 1,200 warm-up hands (v7):
  6-handed +0.2 ± 10.7, 5-handed -25.2 ± 14.5 and +14.2 ± 15.3, 4-handed -6.9 ± 18.6; with the floor and the usual
  300, 5-handed -21.6 ± 15.9 (all 18 runs pooled -5 ± 4). A sim block
  sees only 7-33 tagged shows in hero's pots, so the learned tilt sits at 0 or 0.15 (TILTS nodes; the curve is
  interpolated linearly) about half the time each, never at the friends' 0.3. On the logs it learns 0.3.
  Prior 0 (the default since a3daaeb; the runs above had a prior of 0.3): rebuilding the logs' reads, the tilt is 0.15
  for the first 150 hands, 0.22 at 200 and 0.3 from 250 (13 shows in hero's pots); with the prior of 0.3 it was
  0.30-0.35 throughout. Shows recorded before v1.8.9 carry no `hp`: the panel fills them in once at start from every
  stored hand (`tagHeroPot`: the hand where the same cards were shown on a board starting with the show's; flag
  `db.hpTagged`), the userscript from its 150 at every load, so reads built from earlier sessions start at their
  learned tilt (on the 31 Oct - 2 Nov logs every one of 308 shows gets the same `hp` as a rebuild, tilt 0.3). Live budget, 1,200 warm-up hands, off vs prior 0, v7 bots:
  6-handed +4.8 ± 11.9 and -8.2 ± 11.9, 5-handed +6.9 ± 14.5 and -3.9 ± 16.6, 4-handed -15.1 ± 18.7 (pooled
  -2 ± 6); bots that tighten up in hero's big pots (`--bot-params '{"hpCall":0.3,"hpFlop":1}'`, which also makes
  them fold more than read there, and their shows only reach about 0.59) 6-handed -9.2 ± 10.5, 5-handed
  +15.7 ± 13.4, 4-handed +17.3 ± 12.6 (+5 ± 7). On those bots the prior of 0.3 lost -8.8 ± 17.9 and -31.4 ± 14.2
  (5-handed), -40.5 ± 16.1 (6-handed) and +6.5 ± 16.6 (4-handed), pooled -20 ± 8, mostly in flop bets; the fixed 0.3
  -22.8 ± 15.3. Tried and dropped: the tilt on the turn and river only (`street: 4`, prior 0.3), plain 5-handed
  -11.5 ± 11.8 and 6-handed -25.1 ± 16.2, tightening bots -17.8 ± 10.8, -0.3 ± 12.8, -7.8 ± 16.1; on the 2 Nov
  export it differs from the full tilt only on 7 flop decisions.
  On the 2 Nov hand-log export (180 hands of 1-2 Nov) the fixed tilt changes 26 of 361 decisions, all postflop in
  10bb+ pots (a 44 turn barrel into AA becomes a check, QQ stops betting and calling into AA, three losing calls
  fold; an AK river value bet halves, an A4 turn raise that won becomes a call). Fold rates don't move, so a few
  river checks become bluffs. Scripts and tables: /mnt/project-files/patio-solver/sims/2026-11-03-night/heropottilt/.
  Per player since v1.8.32 (`heroPotOwn`, HERO_POT_TILT.own 15; `{ own: 0 }` is the v1.8.31 rule): the table's learned
  tilt is where each player starts, and the player's own shows in hero's pots (flop-passive, 15bb+ in, as heroPotShows
  counts them, from `o.tally.shows`) move it, measured on the table's base and shrunk to the table's tilt by 15
  pseudo-shows, never below 0. Clean full log (31 Oct - 6 Nov, reads rebuilt in order, 68 such shows, each scored at the
  tilt from earlier shows only): no tilt 37.67 nats over a random guess, the table's tilt 37.25 (it no longer beats no
  tilt), per player own 5 / 15 / 30 / 60: 39.22 / 39.20 / 38.95 / 38.24. The table's tilt fell from 0.29 (3 Nov) to
  0-0.15 (5-6 Nov) as MarkMaodjaoj's shows came in (17; his own tilt is 0), while PermPot (3 shows) reads 0.32 and
  PermPocket (2) 0.36. Re-solving the 1,187 logged postflop decisions (frozen captures): 18 change, 7 of them in kind,
  mostly bigger flop bets and a bet for a check against Mark; #306 QQ's river bet into trips and AA becomes a check,
  #1060's losing river call a fold. Advice reads carry `hpOwn` {tilt, n}. Simulator (no-loss check; the bots don't
  trap), v12r regulars, live budget, 1,000 deals each, per player vs `{"heroPotTilt":{"own":0}}`: 4-handed -9.7 ± 22.0,
  5-handed -3.7 ± 20.5 (640 of 5,000 hands differ), `xp:trap` + friends 4-handed -12.4 ± 20.3 (677 of 4,000); pooled
  about -9 ± 12, no real loss. Files: /mnt/project-files/patio-solver/sims/2026-11-06-ablation/ (RESULTS.md section 3,
  scripts/hp/seq.js), sims/2026-11-06-hpown/.

## River overbets read stronger

- River overbets read stronger (v1.8.14, `OVERBET_TILT` {tilt 0.3, size 2.99, street 5}; `input.overbetTilt: false`
  (since v1.8.40 replaced by the chips-in tilt below, unless `input.chipTilt: false`)
  turns it off, a number sets the tilt): a river bet or raise of 3x the pot or more (the tracker caps sizes at 3, so
  `sizes.river` 3 is 3x+) adds 0.3 of strength tilt to that player's range in buildRange. It does not stack with the
  hero-pot tilt (the larger applies), because the shows it was fitted on carry both. Logs (31 Oct - 4 Nov): all 9 shown
  river bets and raises of 3x+ sat at 0.68 of the read's range (7 two pair or better, one top pair, one bluff); best
  tilt 0.3, 1.85 nats over none. Flop and turn overbets of 3x+ are on target (0.56, n 10), and so are 1.5-3x bets
  (0.42, n 20). On 4 Nov's #382 (Q7o on Jh 5s 7s 3d 5h, Jagger bets 21x the pot) it calls instead of raising to 192bb
  (call +12, raise -3 bb; he had trips); replaying every log (1,225 hero decisions) it changes no other decision. The
  friend bots never bet over 2x the pot, so plain runs are identical; red-team presets `xp:riverover` (overbets 3-10x
  with strong hands half the time, air 5%, like the shows) and `xp:riverbluff` (air 30%). Live budget, v7 bots, on vs
  off: riverover 4-handed +3.3 ± 3.3 and -4.4 ± 3.9, 5-handed +6.1 ± 6.5, heads-up +10.0 ± 14.9, 3-handed
  +9.6 ± 11.4 (pooled +1.4 ± 2.3); riverbluff 4-handed -3.3 ± 13.8, 5-handed -6.1 ± 6.8, heads-up +12.7 ± 23.1
  (pooled -4.4 ± 5.9, the cost if a friend's overbets were bluffier than the shows). So the simulator is neutral; it is on for the log evidence.
  Files: /mnt/project-files/patio-solver/sims/2026-11-04-overbet/.

## River raises read stronger

- River raises read stronger (v1.8.19, `RIVER_RAISE_TILT` {tilt 0.3, street 5}; `input.riverRaiseTilt: false` turns it
  (since v1.8.40 replaced by the chips-in tilt below, unless `input.chipTilt: false`)
  off, a number sets the tilt): a river raise of any size (raise, check-raise, re-raise lines) adds 0.3 of strength tilt
  to the raiser's range in buildRange, like `OVERBET_TILT` (the larger of the two applies; neither stacks on the
  hero-pot tilt). Shows, all logs (leak hunt's rbl.js sweep, reads from earlier hands): 21 shown river raises at 0.69
  of the read's range for plain raises (n 17), 0.64 for raises under 3x the pot (n 19); log-likelihood by tilt 0 / 0.15
  / 0.3 / 0.5: 20.4 / 23.1 / 23.5 / 21.2 nats over a random guess. River bets fit best untilted (n 220). Log replay:
  2 of the 9 river decisions facing a raise change, both calls -> folds that the shows back (31 Oct #25 QT vs mkorn777's
  AA, #126 AK vs MaPokerrk's KT full house). Too rare for the simulator to judge.
  Per player since v1.8.32 (`riverRaiseLearned`, RIVER_RAISE_TILT {learn, k 15, min 0, max 0.75}; `{ learn: false }` is
  the flat rule): 0.3 is the table's number and the player's own shown river raises (scoreShow's `fit.tl`, shows whose
  river action is a raise line) move it, shrunk to 0.3 by 15 pseudo-shows, never below 0. All logs to 6 Nov afternoon
  (33 shown river raises, 17 players, each scored at the tilt from the player's earlier raises only): no tilt 31.53
  nats, flat 0.3 33.24, per player k 5 / 15 / 30: 34.68 / 34.07 / 33.69 (MarkMaodjaoj's three on 6 Nov sat at 0.48, 0.40
  and 0.20 of the tilted read, his seven before at 0.71). Log replay (frozen captures): of the 274 river decisions one
  changes, #126 AK vs MaPokerrk's river raise back to a call (0.37 vs 0.33 needed; he had a full house, -18.5bb). Advice
  reads carry `rrTilt` {tilt, n} once a player has shows. The overbet tilt stays flat: 13 shows, per player ties
  (15.93 vs 15.88), too few to tell players apart.

## Bets into hero's river check

- Bets into hero's river check read stronger (v1.8.28, `CHECK_BET_TILT` {tilt 0.2 (0.3 since v1.8.36), street 5};
  `input.checkBetTilt: false` turns it off, a number sets the tilt): facing a river bet after hero checked the river, the
  bettor's range gets 0.2 of strength tilt in buildRange, like `RIVER_RAISE_TILT` (the larger of the three applies; none
  stacks on the hero-pot tilt). Logs (reads from earlier hands): hero's heads-up river check-calls won 0 of 11 at a
  predicted equity of 0.36 (about a 0.005 chance), costing 103bb where the solver valued them at +37bb; his river calls of bets he had
  not checked into won 0.59 against 0.39 predicted (n 11). Shown river bets after hero's check sat at 0.63 ± 0.05 of
  the read's range (n 28; every day above 0.5), after a friend's check 0.51 (n 33), leads 0.48-0.55; best tilt 0.2
  (+2.9 nats). When hero checks and the friend checks back, hero's share is 0.58 against 0.40 predicted (n 25): after
  his check friends bet good hands and check back weak ones. Turn bets after hero's check are on target (0.44, n 19).
  It changes 4 of 40 logged decisions facing such a bet: 3 losing calls become folds (+25bb) and a raise becomes a call
  (in-sample; frozen captures, see Log captures). Simulator,
  v12r regulars, live budget, 1,000 deals each, on vs off: plain regulars heads-up +4.7 ± 20.2, 4-handed +5.4 ± 15.8,
  5-handed -5.1 ± 17.5 (pooled +1.7 ± 10.1; about one hand in 200 changes); against `xp:riverxb` (after hero's river
  check, hands at a made-hand percentile 0.6+ bet 85%, 0.4-0.6 check, under 0.4 bet 5%, like the friends' shown bets
  and check-backs) heads-up +11.2 ± 12.7, 3-handed +15.1 ± 17.7, 4-handed -0.3 ± 13.4 (pooled +7.7 ± 8.2); against
  `xp:riverxbluff` (air bets 35%, a third of the bets) heads-up -12.7 ± 19.0. On by the merge bar (logs clear, no real
  loss in the simulator). Files: /mnt/project-files/patio-solver/leakhunt-2026-11-06/ (RESULTS.md round 3,
  scripts/xb/), sims/2026-11-06-cbt/.
  Per player since v1.8.29 (`checkBetLearned`, CHECK_BET_TILT {learn, k 15, min -0.3, max 0.75}; `{ learn: false }` is
  the v1.8.28 rule): shows record whether hero checked the river (`show.hck`; stored hands fill it in once,
  `tagCheckBet`, the same 583 shows as replaying the raw events), and the tilt is the one that fits the player's own shown
  river bets after hero's check (scoreShow's `fit.tl`) with a pull of k 15 pseudo-shows toward 0.2. A player whose shows
  ask for less than none reads weaker (min -0.3; that part adds to the other tilts instead of taking the larger).
  Rebuilt reads: 24 such shows from 12 players (Jagger 5: 0.25, MarkMaodjaoj 4: 0.15, Jelonte 3: 0.30, mewnow 2: 0.26,
  tawan 2: 0.11, gunner 2: 0.29); all 24 together fit best at 0.3 (0.15-0.3 within 0.4 nats), so 0.2 stays the centre.
  Out of sample (each show at the tilt from the player's earlier shows): no tilt 15.64 nats, flat 0.2 18.72, k 15 18.39,
  k 30 18.46, k 60 18.61: the shows can't tell players apart yet. Log replay on frozen captures: no decision changes
  against the flat rule (the first replay's 2 river calls becoming folds came from later hands' shows leaking into the
  captures; see Log captures). Simulator: with mwBetFold's per-player read, see "Hero's multiway bets" below.
  Showdowns only since v1.8.36 (CHECK_BET_TILT {tilt 0.3, sd}; `{ sd: false, tilt: 0.2 }` is the v1.8.35 rule): a bet
  nobody called is shown only when the bettor chooses to, and friends show their bluffs after hero folds, so those shows
  made a player's bets into hero's check look bluffier than they are. Shows record whether they reached a showdown
  (`show.sd`: the shower still in and someone else too; stored hands fill it in once, `tagShowdown`, the same sd as
  replaying the raw events for all 698 shows of the logs; shows with neither fall back to `hp.in`), and only showdowns
  count. All logs to 7 Nov (31 shown river bets after hero's check, scored at show time): the 21 that reached a showdown
  fit best at 0.30 (heads-up 9 and multiway 12 both 0.30), the 10 shown after everyone folded at -0.15, all 31 together
  0.15; scoreShow's fits on the rebuilt reads agree (19 showdowns: +4.5 nats at 0.3 over none, +3.3 at 0.15; the 8 others
  best at -0.15). So the table's number is 0.3 and the per-player tilts move from the showdowns alone (rebuilt reads:
  Jagger 0.26 from 6 shows, the gunner/chl/tyme/pitt player 0.35 from 4, everyone else at 0.3 or within 0.06 of it).
  Log replay (frozen captures, live budget, mix off), 52 river decisions facing a bet after hero's check: 6 change.
  Three losing calls fold (#476, #703, #915: +33.5bb), #1236 call -> fold (Marwin folded), two check-raises become calls
  (#722, where duke called the raise with J5: about -21bb; #1228, Jagger folded to it): about +12 to +22bb, in-sample.
  Of the 25 heads-up spots where the bettor showed, main's equity 0.258 -> 0.218. River raises keep learning from every
  show: with showdowns only the per-player tilts move by 0.0-0.14 (most river-raise shows are showdowns).
  Simulator (the bots don't show voluntarily, so this measures the centre 0.2 -> 0.3), v12r regulars, live budget, 1,000
  deals each, B main vs A `{"checkBetTilt":{"sd":false,"tilt":0.2}}`: plain heads-up +0.9 ± 5.1 (seed 10831; 1,899 of
  2,000 hands the same), plain 4-handed +15.9 ± 9.9 (10823), `xp:riverxb` heads-up -5.2 ± 11.2 (10821), `xp:riverxb` +
  friends 3-handed -23.4 ± 13.0 (10822); all four pooled about 0 ± 4: no real loss, merged on the logs (merge bar). The
  3-handed loss is drift, not the spot: replaying its two worst blocks with every heads-up river decision dumped, only 3
  decisions differ at the same spot (two losing calls become folds, +39 chips; one raise becomes a call, -52), and the
  big pots are hands that played out differently after the reads had diverged. Two more `xp:riverxb` seeds after the
  merge: heads-up +10.2 ± 10.4 (10841), 3-handed +12.6 ± 11.1 (10842); the four riverxb runs pooled about +0.5 ± 5.7,
  all six about +2.7 ± 3.5. Same-spot check without drift (`RIVERDUMP` of both riverxb setups on A's play, every
  heads-up river decision facing a bet after hero's check re-solved under both rules, 191): 8 change, the 3 calls that
  become folds all lost (+32.5bb), the 5 raises that become calls split 3 lost or tied, 2 won; hero's real share there
  0.181, predicted 0.269 (A) and 0.241 (B). Files: sims/2026-11-08-cbsd/ (samespot/), sims/2026-11-08-cbt/.

## Ranges by chips in

- Ranges read stronger with the chips in (v1.8.40, `CHIP_TILT` {slope 0.14, from 15, own 300, street 3}; `input.chipTilt:
  false` is the v1.8.39 rule, a number sets the slope, an object replaces fields): after the flop every opponent's range gets
  slope x ln(bb in / 15) of strength tilt in buildRange once they have more than 15bb in (`o.committed`), per player
  (`chipSlope`: their own shows with 15bb+ in move the group's slope, shrunk by 300; advice reads carry `chTilt`). It
  replaces the hero-pot tilt (heroPotTilt, heroPotOwn), the river overbet tilt and the river raise tilt, which stay as
  described above with chipTilt false; the check-bet tilt (bets into hero's river check) stays and adds to it. Audit 10
  Nov (finding 2): strong hands came back short in big pots, and shown hands sit higher in the read's range the more their
  player had put in (0.41-0.48 under 7bb, 0.64-0.66 at 50bb+), with hero in the pot and without, in both halves of the
  logs. All 778 scored shows to 10 Nov (each at the read and shows from earlier hands; scripts/2026-11-10-session/
  chipfit*.js, showchips.js): log-likelihood over the learned tilt alone +9.1 nats with v1.8.39's narrow tilts, +20.2
  with this; a slope fitted on the first half (0.10) scores the second half +13.2 over the narrow tilts (which were fitted
  on the first half and win it by 4.5). Showdowns only (660, the fair sample: voluntary shows are the player's pick): best
  slope 0.12, +12.5 against +8.2 (second half +11.4 over the narrow tilts); chips plus the check-bet tilt 283.9 against
  chips alone 281.5 (both halves better; the 10 river bets into hero's check shown after everyone folded go the other way,
  as when CHECK_BET_TILT went to showdowns). Every player with many shows has about the group's slope (Mark 0.14 over 274
  shows, Dew666 0.11, Jagger 0.14, mkorn777 0.12, mewnow 0.12), so per player moves little; a weaker shrink scored worse
  out of sample (own 30 / 100 / 300 / 1000: -6.2 / -3.0 / -1.5 / -0.6 nats against the group's slope). Log replay (frozen
  captures to 7 Nov plus 10 Nov, live budget, mix off): 66 of 1,432 postflop picks change (38 in kind), 13 of 135 on 10
  Nov (6); equity under 30bb pots +0.007, 30-60bb +0.023, 60-120bb -0.020, 120bb+ -0.051. The 9 changed calls and folds
  with the opponent's cards shown: +161.7bb, mostly #510 (Q7o against Jagger's 21x river overbet, call -> fold, +63; he had
  trips) and #389 (trips, fold -> call, +108.5); the other 7 -9.8bb. #306's QQ river bet into trips and AA (a check since
  v1.8.32's per-player hero-pot tilt) is a bet again (about 16bb in, so no chips tilt). Files: scripts/2026-11-10-session/
  (out/chipcmp7.txt, chipcmp10.txt). Simulator (no-loss check: the bots
  don't get stronger with chips in), v12r regulars, live budget, 1,000 deals each, B v1.8.40 vs A `{"chipTilt":false}`
  (rule set before the runs: on if all six pooled are above -1 SE): heads-up +6.3 ± 24.6 (seed 11001), 3-handed
  +10.4 ± 31.1 (11002), 4-handed -6.8 ± 27.4 (11003), 5-handed +42.4 ± 26.0 (11004), `xp:trap` + friends 4-handed
  +5.5 ± 27.3 (11005), `xp:riverxb` heads-up +12.9 ± 24.7 (11006); pooled about +12 ± 11. Hands whose first difference
  is a river decision with nothing to call -2.9 ± 2.8 bb/100 over the six (183 hands; B checking where A bet -2.9 ± 1.9,
  70 hands, mostly the 4-handed runs), the direction expected against bots that don't get stronger with chips in. The
  per-player slope learns from showdowns only (`CHIP_TILT.sd`: shows after everyone folded are the player's pick; those
  118 fit a slope of 0.23); 10 Nov reads: Dew345 0.097 (43 big-pot showdowns), mwe 0.133 (26), Mark 0.154 (23). Files:
  sims/2026-11-10-chiptilt/.
  Other depths (11 Nov, audit 10 Nov finding 5: run.js plays 150bb every hand, while Marwin's effective stack has a
  median of 111bb, 13% of hands under 40bb and 21% over 175bb). The same A/B, v12r regulars as above, live budget, 1,000
  deals each, `--stack` 60 and 300 (rule set before the runs: it stays on unless the pool is below -1 SE): heads-up 60bb
  -0.4 ± 13.2 (seed 11203), 300bb -20.2 ± 44.0 (11204); 4-handed 60bb +12.2 ± 14.3 (11201), 300bb +41.1 ± 46.0 (11202).
  Pooled about +6 ± 9 (60bb +5 ± 10, 300bb +9 ± 32), so it stays on. Main's own result grows with depth: heads-up 150 /
  238 / 306 bb/100 at 60 / 150 / 300bb, 4-handed 165 / 279 / 416. So the simulator shows none of the logs' deep-stack
  loss (-705bb over 170 hands at 200-350bb effective, about 1.4 SE below zero). No stack profile was added, because depth
  moved the level and not this A/B. For a change aimed at deep stacks or big pots, add a `--stack 300` pair. Files:
  sims/2026-11-11-depth/. Since 10 Dec night the main check deals the table's stacks (`--stack-mix real`, with v18r):
  the level at 150bb was most of why hero's spots looked better against the bots than at the table.

## A "facing hero" level

- Not built (11 Nov, audit 10 Nov finding 3): a "facing hero" level in the read's fold fits, per player and shrunk to a
  group level, to replace the hero-only fold constants. First answers after the flop to 10 Nov (1,991, 825 to hero's
  bets; predictAction from earlier hands, scored sequentially): the read is off by the same amount against hero as
  against each other (heads-up 0.357 folded vs 0.395 read, n 635; each other's 0.419 vs 0.461, n 661). On hero's
  answers the read scores -527.2 nats, plain heads-up/multiway intercepts -526.4, facing-hero terms -527.7, a per-player
  facing-hero effect -533.9 to -544.1 (tau 0.3-1). What differs is ranking: within 25-45% pot the read separates
  friends' heads-up answers to each other (-61.2 vs -71.9 for a constant, n 116), not to hero (-163.1 vs -164.8, n
  280). On 484 heads-up hero bets the solver with the constants scores -303.1, the read -308.0, a size-only curve
  -307.0 (flop and turn the solver best, river the size curve). So the constants correct the solver's own additions
  (credibility, multiway Monte Carlo, river ranking), not a habit the read misses. Files:
  /mnt/project-files/patio-solver/scripts/2026-11-11-facehero/ (README.md).

## Check-line reads

- Check-line reads (#47): facing a bet after checking on that street, friends fold more (fold odds x1.25) and check-
  raise half as often as their raise rate says; facing a bet before acting on the street (a lead) they raise 1.4x as
  often (READ_PRIORS.home.line; computeStats ctx.line / ctx.street moves only that street's foldToBet and raiseFreq,
  statsHU too; predictAction and the tracker's predictor take d.checked). Facing-bet log-loss: old session 0.895 ->
  0.877, new 0.869 -> 0.857, each session alone fits about the same. Bots fold the same way (after checking 59%, old
  read 54%). Simulator -9.5 ± 14.2 and +15.0 ± 14.1 on two seeds (neutral). `input.checkLine: false` turns it off
  (simulator; red team below).

## Initiative

- Initiative (`INITIATIVE`, `initiativeRoles`; off: `input.initiative: true` turns it on, an object replaces the odds;
  needs `input.history`): a player's bet rate on a street, with nobody's bet in yet, depends on who bet the street before,
  which the read's one rate per street pools. Roles at a player's first action on the street: `aggr` (made the last bet
  or raise of the street before), `lead` (someone else did and hasn't acted yet), `stab` (that player checked first),
  `none`. All logs to 5 Nov (2,549 spots, reads from earlier hands): turn after betting the flop 60% where the read says
  37% (n 154, odds x2.8), into the flop's bettor 13% vs 27% (187, x0.38); river 67% vs 53% (142, x1.9) and 24% vs 43%
  (113, x0.40). Each half of the logs gives the same directions; out of sample, check-or-bet log-loss 0.549 -> 0.536 and
  0.572 -> 0.561. Applied in the ranges (applyAction's betFreq for bets and checks, in place of afterCall's odds), in
  the lookahead's later streets by line (plan.at: bet -> aggr, call -> lead if hero is IP, else stab, check -> none) and
  to the current street's answer to hero's check. Shown hands +3.8 nats over 609 shows; about 15% of postflop decisions
  change, mostly flop sizes and checks through the lookahead. It does not explain the hero-pot tilt (check-call lines
  don't use check narrowing). Simulator, v12r regulars, live budget, 1,000 deals each, on vs off: 4-handed +10.1 ± 26.3,
  heads-up +13.6 ± 18.6 (pooled +12.4 ± 15.2). Neutral, so off. Files: /mnt/project-files/patio-solver/
  leakhunt-2026-11-06/ (RESULTS.md, scripts/init.js, init2.js, showinit.js), sims/2026-11-06-leakhunt/.
  The bots have the habit (turn bet after betting the flop / leading into its bettor, heads-up: friends 60% / 11%,
  v12r bots 58% / 12%), so the simulator is a fair test. Second round (6 Nov night, v1.8.35, same settings; pooling
  rule set before the runs): heads-up -18.6 ± 20.3, 3-handed -27.6 ± 28.8, 4-handed +24.5 ± 24.1, 5-handed
  -5.7 ± 23.8; all six runs pooled about +1 ± 9. No win, so it stays off. Files: sims/2026-11-06-init2/.
