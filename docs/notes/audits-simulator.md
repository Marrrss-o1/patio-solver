# Audits of the logs, simulator results and caveats

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## The 2 November fixes

- 2 Nov night (v1.8.10, all from the 2 Nov log, -300 bb in 86 hands; hands where hero went against the advice at least
  once lost -188 of it, test/analyze-log.js). Every switch is a simulator option; results are live budget, B - A
  aivat bb/100, pooled with inverse variance, files in /mnt/project-files/patio-solver/sims/2026-11-02-commit/
  (RESULTS.md). None cleared the merge bar (a sim win); Marwin merged it on the log fixes (#83, 3 Nov).
  - Commitment read (`READ_PRIORS.home.commitFold` -1.8, `stats.commitOdds` in foldAtSize; `input.commitFold`): fold
    odds x exp(-1.8 x share of their stack already in), fitted on 750 friend decisions facing a bet after the flop
    (heads-up -2.3, multiway -0.9). On every decision: v6 bots 8 runs +0.7 ± 7.2, v7 2 runs -3 ± 14. On heads-up
    decisions only (`input.commitHUOnly`, default true): 33 runs +5.2 ± 3.0, by table size heads-up +35.8 ± 9.7,
    3-handed -0.8 ± 12.0, 4-handed +12.1 ± 5.4, 5-handed -2.5 ± 5.1, 6-handed -6.6 ± 7.1; weighted to Marwin's tables
    (3/4/5/6-handed 15/107/207/38 logged hands) +1.4 ± 3.4. The deep diagnosis thread's caveat: in big real pots,
    players passive on the flop hold stronger hands than the read (shown at about the 0.71 quantile), so "committed
    players fold less" may partly be "committed players are stronger", and this read keeps the range.
  - Raise then call a re-raise (`raisecall`, `checkraisecall`; `input.raiseCallLine`): the range is the raising range
    that continues, like betcall. Changed no hero decision in 5,000 hands (v5).
  - Re-raise wars after the flop (`betraise`, `reraise` from the tracker; `input.reraiseLines`) and players who checked
    and still owe the bet face hero's call (`input.checkersFace`): together 13 runs about -0.8 ± 3.4 (v6 and v7).
    2 Nov's K6 on 4-6-7 against a flop 4-bet: 0.61 -> 0.42 equity, shove -> call (Marwin folded).
  - Near-all-in bets (`input.nearAllIn` 0.9: a bet leaving under 10% of the effective stack is an all-in): 5 runs
    +1.0 ± 2.7.
  - A raiser facing hero's re-raise after the flop folds x0.25 (`input.reraiseRaiserFold`; friends folded 0 of 9): 9
    runs -1.6 ± 2.3.
  - Preflop chips-in (`input.pfCommit`, now off by default): -24.5 ± 14.2 and -18.8 ± 18.0 alone (v6), mostly the BB.
  - All of it together (pfCommit off, commitment heads-up only) against all of it off: 14 runs +1.2 ± 4.9 (4-handed
    +3.7 ± 8.3, 5-handed -0.6 ± 6.5, 6-handed +2.5 ± 17.4). Log replay against main: 17 of 361 decisions change on
    1-2 Nov, 5 of 207 on 31 Oct (replay-proposal-*.txt).
  - Friend bots v5/v6/v7 (test/sim/profiles-v5/v6/v7.json; README). v7's bigCall 0.18 makes their folds to bets in
    15bb+ pots match main's read as the friends' do (act - pred about 0; v6 bots were 8-10 points too sticky there,
    which flatters any read that lowers folds). Shown hands by the largest bet called (quantile in the read's range)
    match the friends at every size, so no v8 for call strength. What no bot setting reproduced: friends' hands in
    hero's 15bb+ pots after a passive flop show at 0.74 of the read's range (n 23), bots 0.50-0.59.

## All-in audit

- All-in audit (5 Nov, scripts/2026-11-05-evening/allin-audit.js, allin-sum.js): every hero decision of all logs that
  shoves, calls an all-in or folds to one (84), re-solved on reads rebuilt from earlier hands, against the shown cards.
  Calls of all-ins (opponents always show): preflop 4, predicted equity 0.61, real 0.30 (-0.31 ± 0.12; ATs vs AA 24bb,
  77 vs JJ, A9o vs AJs, AJo vs KTo the only one on target); after the flop 13, predicted 0.59, real 0.69 (+0.10 ± 0.10).
  Hero's shoves (40): preflop predicted all-fold 0.58, real 0.80 (n 25, mostly short-stacked heads-up on 5 Nov
  morning); after the flop 0.23 vs 0.07 (n 15: friends call hero's postflop shoves); equity when called on target (0.67
  vs 0.63, n 19). Equity of calls and called shoves by predicted bucket: 0-0.5 real +0.14, 0.5-0.65 -0.10, 0.65-0.8
  -0.11, 0.8+ on target (n 36): the read's all-in equities are too far from 0.5 in the middle.
  After the flop in full (v1.8.27, pf-allin.js, pf-sum.js; all 1,108 postflop decisions, 47 all-in spots): calls plus
  called shoves (n 27) predicted 0.67, real 0.70 (+0.03 ± 0.06); flop -0.13 ± 0.11 (n 8: AQ vs Q7, KK vs 97, AJ vs Q5
  trips), turn -0.02 ± 0.13, river +0.18 ± 0.08 (friends' river shoves weaker than read); by depth (<30 / 30-80 / 80+
  bb) +0.03 / -0.02 / +0.12, Mark +0.05, others +0.02; spots the panel advised -0.05 ± 0.08 (n 17). Of 10 calls, the real
  hand flips 3 advised calls and 3 advised folds. Hero's postflop all-ins: everyone folded 1 of 15, predicted 29%, but
  all were value shoves (equity when called 0.6-1.0), so it under-rates them; none is a low-equity shove. No group is
  clearly overconfident, so no fix. Every postflop bet (pf-bigbets.js, 494): heads-up folds on target at every share of
  the stack; multiway bets of 45%+ pot all-fold 44% vs 23% predicted (n 45), the leak hunt's mwBetFold finding.
  Files: sims/2026-11-05-allin/pf-*.

## Leak hunt

- Leak hunt (5 Nov, /mnt/project-files/patio-solver/leakhunt-2026-11-05/, REPORT.md, scripts/): every logged decision
  re-solved with 1-chip changes (pot, stack, a bet, an opponent's stack) and with bet-size, preflop-size and depth
  sweeps, against seed-to-seed noise, plus shown hands against the read by line. Steps found: pfRaisedRead at 30bb
  (above), the 1/3-committed rule (pfCommitCall: 0.55 -> 0.97 continue; a ramp since v1.8.18), the 25bb preflop shove-menu gate
  (shoveMakesSense), bigBetMedium at 0.9 pot, and the 2.6x raise dropped above pfRaiseCapBB. `pfRaisedReadBB` can
  smooth the first (above; off, neutral in the sim). `input.pfShoveBB` (25: all-in is on the preflop menu up to that stack or 3 pots) stays at 25: 15 of
  499 logged preflop decisions had 25-40bb and no all-in offered (2 Nov TT in late position with 25.5bb behind a
  limper: best raise +9.5 chips, with a chip less the shove at +23.0), and with 40 6 of the 15 shove (AA 40bb in the
  big blind over three limpers, AKs/AKo 36-40bb, A3o 28.5bb, TT), but 40 lost in the simulator: live, v8 bots,
  4-handed, 2,000 deals, the whole table at 30bb -41.8 ± 6.0, at 35bb -47.5 ± 7.0. Hero shoved 18-24% of hands instead
  of 5-6%, at every seat, good hands worst (-19 / -22); the shoves came back 2.5-2.7bb below their EV and the 4-6bb
  raises they replaced 2.5-2.6bb above theirs (premium hands +4.3bb), which is the 4 Nov audit's preflop TD gap still
  there after v1.8.13's flop edge. The bots continue against a 30bb shove 43% (35bb: 22%, their cliff). The same
  overrating may hold for shoves at 20-25bb (hero had 25bb or less in 2 of 499 logged preflop decisions). Files:
  sims/2026-11-05-leakhunt/SHOVE-GATE.md. The other steps have too few logged spots to place a ramp.

## Older simulator results

- Simulator results (`test/sim/run.js`: duplicate deals, luck-corrected bb/100 ± SE; the old `sim.js`/`sim-multi.js`
  figures were much noisier and are dropped). 4-handed vs friend bots, 150bb: solver 225 ± 32 vs the simple baseline
  bot 97 ± 26 (+128 ± 35, 1,000 deals, v1.4.0). Multiway preflop solver on vs off: +39 ± 18 (2,000 deals; the
  heads-up preflop solver alone adds +2 ± 16 there); gain mostly from the blinds (SB +23 ± 11, BB +26 ± 10), UTG
  −9 ± 8. Heads-up preflop solver on minus off: typical bot −4 ± 13 (2,000 deals), maniac +18 ± 20, friends −2 ± 22,
  so about neutral (+2 ± 10 pooled). Multiway river fixes (fieldStats, overcalls) +3.5 ± 16; turn solver on vs off
  heads-up +1.9 ± 21 and 4-handed +5 ± 20, then +20 ± 22 on the size-aware bots (1,000 deals each; pooled 4-handed
  about +12 ± 15); multiway preflop on the refit bots (limpers fold like the
  friends) +31 ± 18; v1.4.0 vs v1.5.0 main +13 ± 21 4-handed, +12 ± 22 heads-up; side-pot gate (#21) +28 ± 16; reads rebuild about +8 ± 12 over 4 runs; audit fixes (#12) -6.7 ± 12, -3.9 ± 10, +12.7 ± 10
  against three successive mains; flop solver on vs off -3 ± 25 (1,000 deals); lookahead lines (v1.7.0, LINE_SOFT 0.5) +27 ± 15
  4-handed (2,000 deals) and +19 ± 22 heads-up on the log-sized bots (1,500 deals); full narrowing was -16 ± 22; turn solver river
  sizes 33/66/100% vs 50/100% (turn solver on in both) +24.9 ± 18.7 and +12.0 ± 14.8 on two seeds; everything from
  #37, #39, #40 and #42 together (d8e866e vs 90693fb, fresh seed) +30.2 ± 22.2, well under the parts added up (they
  overlap, and the single runs that got merged are biased upward by being picked). Exploiter bots on v1.7.4 (600
  deals 4-handed, seed 7): base friend 262.5 ± 36, adapt 253.1 ± 36, sticky 236.9 ± 36; hero folds 34-38% to river
  bets and 2% to 3-bets, and the base bots answer hero's flop raises fold 37% / call 49% / raise 14% (logs: 32 / 47 /
  16). v1.3.0 (b83d5f1) vs 4ed4335 (v1.7.7 + #59/#60) at `--budget live`: 4-handed +38.3 ± 24.7 and +35.6 ± 26.2
  (seeds 31 and 41, 2,000 deals each; pooled +37 ± 18), heads-up +30.6 ± 29.8 (2,000 deals); the 4-handed gain is
  mostly the 10-25% hands (+32 to +41 of it). Bots are simple; this is a regression check, not proof
  of an edge against real players.

## Tuning sweep

- Tuning sweep (sim thread, fresh-deal confirmations vs current constants, 4-handed refit bots): robustWeight
  0.35->0.7 -13.8 ± 11.5 (2,400 deals; +21.9 in the sweep), exploitWeight x0.75 +2.8 ± 12.7, credibility off
  +18.1 ± 13.9 (not taken: bots ignore hero's line; logs fold 58% after an aggressive hero line vs 46% after a passive one,
  n 24/50), postflop raise sizes [0.6, 1] -> [0.6, 1, 1.5] +9.5 ± 11.7 on v1.7.1 but -3.1 ± 8.6 over 4,000 deals on
  v1.7.4. Bet menus, river sizes, shove thresholds and the 0.8 raise-equity cut lost or stayed flat by 1,200 deals.
  No constants changed. Knobs: test/sim/knobs.js, tune.js.
  Re-tried 24 Nov as a margin from read uncertainty (Marwin: fold marginal plays where the risk is much larger; no flat
  margin, only one that comes from how thin the reads are): robustWeight 0.35 -> 0.7 with exploitWeight x0.85 (knobs
  `robust`, `exploit`), v16r regulars, live budget, reads from nothing each block (--warm 0), 600 deals each (rule set
  before the runs: on only if pooled above +1 SE): 3-handed +5.2 ± 18.4 (seed 12491), 4-handed +10.7 ± 19.1 (12492);
  pooled about +8 ± 13, so not taken. The logs don't ask for it either: hero's small-edge risky river bets and raises
  came back above their EV. Files: sims/2026-11-24-trust/ (runrob.sh).

## Red team

- Red team (3 Nov night, v1.8.11, live budget, v7 friend bots, 1,000 deals a run; tables and files in
  /mnt/project-files/patio-solver/sims/2026-11-03-redteam/RESULTS.md): one seat played by an exploiter (`xp:<preset>`,
  test/sim/exploiters.js, test/sim/README.md), scored as hero's result against it minus against the same seat played
  by the pool bot on the same cards (`ANY_BOTS=1 diff.js`; part of that is just a different opponent). Pooled over
  4- and 5-handed runs: a player who bets 1-1.5x pot only with strong hands (`bigvalue`) -34 ± 16 bb/100 (three runs;
  premium hands pay it off), one who raises after the flop only for value (`vraise`) -26 ± 15 (three), a trapper in
  hero's pots -16 ± 17, check-raiser -16 ± 14, lead bluffer after a call -8 ± 15, overcaller +21 ± 11 (hero gains),
  loose/tight switcher every 100 hands -34 ± 35 (one run), a 20bb push/fold jammer none (exploit.js: no shove hero folded
  would have been better called). A friend's read deleted every 100 hands (back on an unlinked account): -18 ± 12.
  Turning off the read each exploiter aims at never helped: bigBetMedium off -5 ± 13, flopBigRaise on +10 ± 7, afterCall
  off +13 ± 10, checkLine off +2 ± 12, overcallFold 1 +4 ± 8, decay 0.98 +4 ± 25, and heroPotTilt off -19 ± 11 against
  the trapper (the learned tilt does its job). Tried and dropped: every flop raise at a quarter of the range noise (on
  the logs shows after a flop raise fit x1.12 -> x0.60 of a random guess, 19 shows: the friends' flop raises are not
  value-only); each friend's own rate of bets after calling (`afterCallLearn`, k 48: friend bots -0.5 ± 2.7 over four
  runs, lead bluffer +6 ± 7 over three; on the logs every k predicts the friends' leads worse than the fixed read); a
  per-player showdown tilt for raise lines and 0.9-pot bets (`lineTilt`: bigvalue +10 ± 12 and -22 ± 14, vraise
  -5 ± 12; logs x1.83 -> x1.81 and x1.35 -> x1.32). The friends bet big with medium hands and raise the flop with
  draws, so the two costly profiles are not tonight's table; they are what a friend who changes style would cost
  until something reads size or raise strength per player faster than showdowns do. Logs (419 hands, 765 hero turns):
  the tracker never lost the chips. Short stacks (12bb): hero shoves or folds almost always.

- Red team of the friend policy at tables of two (26 Dec, v1.9.7; 48 pieces, 2,688 deals, rule written first and read once; private: sims/2026-12-26-redteam/). Mark's and Tada's own two-player bots, each playing one of six styles pushed hard, and at every decision after the flop where the two differ the older solver's pick (`{"policy":false}`) priced against
  v1.9.7's, bb/100: traps -16 ± 16, big bets only with strong hands -34 ± 16, raises only for value -41 ± 10, barrels -37 ± 8, river bluffs -49 ± 15, sizes that follow strength -49 ± 9. **No hole**: against every style v1.9.7 is the better of the two (traps, big bets and value raises together -30 ± 8; a hole was +2 SE), so nothing was built. It says nothing
  about how far either is from the best play against such a friend. What was ready for a hole: `FP_TILT`'s strength number learned per friend, which costs nothing on today's friends (friend-policy.md).

## Audit findings not fixed

- Audit findings not fixed (4 Nov, NOTES.md): (1) fold predictions are too extreme against the friends: logistic
  calibration slope 0.57 ± 0.16 on hero's postflop bets (n 213), preflop 0.58 ± 0.20; heads-up flop and turn fine
  (0.96 ± 0.37), heads-up river 0.08 ± 0.48 (n 29), multiway 0.33 ± 0.32; on the bots 1.33 ± 0.14 (the other way), so
  the simulator can't judge a fix. (2) The solver's river bluffs against the friends: 5 since 2 Nov, predicted folds
  .41-.77, all called (second pair, top pair twice, ace-high on a trips board, two pair); all river bets with under 30%
  equity 0 of 9 folded, predicted .43 (z -3.0). On the bots river bluffs make 7.5 bb more than read. (3) Hero's raises
  are overvalued on the bots on every street (river -9.9 ± 2.9, turn -6.5 ± 3.3, flop -2.8 to -10.8 chips TD) because
  the bots fold to them far more than read (river 12 of 13, predicted .40; flop .47 vs .31); the friends fold to flop and
  turn raises 8-13% (n 55) and to hero's flop raises as read (.16 vs .15, n 19).
  Re-checked on v1.8.39 (8 Nov night, frozen captures to 7 Nov, all 667 of hero's bets and raises after the flop, the
  Monte Carlo's all-fold at hero's size): slope 0.77 ± 0.13 (predicted 0.334, actual 0.313); heads-up flop 1.04 ± 0.25
  (n 262), turn 1.32 ± 0.37 (158), multiway 0.64 ± 0.23 (151). Heads-up river (n 96): the Monte Carlo 0.13 ± 0.24, the
  river solver's own fold 0.41 ± 0.29 with its level on target (0.341 vs 0.375), log-likelihood -64.6 against -63.5 for
  a constant, so its ranking of river spots adds nothing yet. Heads-up river bluffs (equity under 0.3) folded 7 of 24
  against 8.9 predicted. No change (a river fold shrink was tried before; too few spots to fit one). Files:
  /mnt/project-files/patio-solver/scripts/2026-11-08-calib/.

## Ablation and TD audit

- Fix ablation and TD audit on the clean full log (6 Nov; /mnt/project-files/patio-solver/sims/2026-11-06-ablation/
  RESULTS.md, scripts/, out/, td/): 1,080 hands to 6 Nov morning, reads rebuilt in order, each input copied when taken
  (2,169 hero decisions), live budget, mix off. Each merged fix switched off in turn changes few decisions (bigRaiseRange
  3 of 981 preflop, deepShove 3, allinTie 30 of 2,168, checkBetTilt 5 of 274 river, mwBetFold 83 of 385 multiway
  postflop, riverMadeCall 199 of 1,187 postflop, heroPotTilt 44); scored on the shown cards the changed calls and folds
  mostly agree (riverRaiseTilt +33.5bb, checkBetTilt +25.0; afterCall and heroPotTilt's minus is one hand, #300's fold
  against SPECTATEMK's turn shove), so none is reverted. TD audit (what came back - main's EV): all non-fold decisions
  +0.06 ± 0.33 bb; river -2.70 ± 1.76, mostly two coolers in the value bets (the river solver's own fold prediction at
  hero's size is on target heads-up, 0.353 vs 0.371, n 70, and so is equity when called); preflop raises +1.69 ± 0.49,
  multiway +3.18 ± 0.96 (led to PF_FLOP_EDGE_MW); by opponent nobody outside 2 SE but Marker postflop (-4.5 ± 1.4, n 15).
  Hero's heads-up river calls after checking the river won 1 of 12 at 0.29 predicted (main still calls 7): thin, watch.

## Luck-corrected log results

- Luck-corrected log results (10 Dec, test/log-luck.js; Marwin, 10 Dec: "work all night ... diagnostics"): the simulator
  takes the card luck out of every result (AIVAT, test/sim/game.js ValueFn) and the logs had nothing like it, so a log
  check of what came back against the EV carried every card that fell after the decision.
  - Each board card dealt while hero is in with someone else: corr = (V with the card - V before it) x (1 + 0.8 x
    min(behind / pot, 1.5)), V hero's check-down value (his share of the pots, side pots included, minus what he put in).
    The scale is fixed before the card, so each correction has zero mean whatever V is; V only decides how much noise
    goes. The other hands are drawn from each player's line read as a typical friend's (the home prior through
    buildRange, `--model random`: any hands); when no more betting can happen and the cards were shown, from the real
    hands, exactly (the all-in EV). The deal: beta x (his equity against random hands - 1 / players), beta fitted per
    table size (adjDeal; leave it out for decisions, whose cards were dealt).
  - All logs to 10 Dec (3,111 hands with a result): his result's spread 24.1 -> 18.1 bb a hand (variance -44%; a perfect
    V, the shown cards, would give 15.8 and is biased); by line ranges 18.1, any hands 18.3. The corrections average
    -0.12 ± 0.31 (zero, every street). What came back from his decisions: preflop SE 0.50 -> 0.33, flop 0.62 -> 0.49,
    turn 0.79 -> 0.69 (the river has no cards after it). Card removal from what the others did is the only bias, a few
    hundredths of a card's odds.
  - Read with it (frozen captures re-solved on main, the turn/river thread's dec62): what came back minus the EV of his
    action, bb a decision, preflop +0.11 ± 0.33, flop -1.82 ± 0.49, turn -2.35 ± 0.69, river -1.93 ± 0.89; his postflop
    bets -2.78 ± 0.64 and checks -1.86 ± 0.57, calls -1.60 ± 1.41. The postflop EVs run about 2bb high a decision (each
    street's number holds the later streets' too). Files: /mnt/project-files/patio-solver/scripts/2026-12-10-research/
    luck/ (luck-all.ndjson: every hand, ready to join by t and di).
  - The flop (10 Dec night, scripts/2026-12-10-research/flop/ README.md): with his later departures from the advice added
    back the flop's -1.82 is -1.19 ± 0.50, and its own step (the EV at his next decision against the flop EV, less the
    cards between) is -0.06 ± 0.21: the flop EVs agree with the turn's and inherit the later streets' gap. It is the
    strong bets (heads-up, 0.7+ equity: -7.1 ± 2.3, n 135; under 0.7 on target), lost mostly at river value bets later
    in the hand (-3.1 ± 1.4 of it) and the flop's own step (-1.5 ± 1.0). Both halves in time and Mark (90 of the 135,
    -8.5 ± 2.6) the same. The lookahead's RIVER_MADE_CALL floor is not it: dropping it with hero ahead of half the range
    (the turn/river thread's riverValue idea, there for the river solver; here plan-part.patch, not merged) lowers the
    flop EVs by 0.2bb nearly flat (strong bets 0.3) and changes 67 of 1,867 flop picks. Friends fold to hero's flop bets
    by how his hand hit (+1.8 ± 0.5 in log-odds per unit of hero's equity beyond the read; the v18r bots +1.1), but the
    weak bets a fix for that would make look worse are on target as a whole.

## Blinds in the simulator

- The simulator announces blinds before the chips move (22 Dec, test/sim/game.js), as the table does. It used to take
  the chips first, and the tracker calls a poster all-in when the stack it sees is no more than the blind, so a player
  with two blinds or less read as all-in while still able to act: found on two logged hands played back at their real
  stacks, where the solver errored. The panel never had it, `--stack-mix real` deals no stack under 5bb, and 12 blocks
  at 2 to 5 players come out identical. test/sim/selftest.js checks stacks of half a blind to 2.5 blinds.

## Simulator caveat

- Simulator caveat (4 Nov audit): the v7 bots continue by absolute hand strength, so where their range is weak they fold
  far more than any read of their average rate. Hero's heads-up bets of 0.85 pot or more: bots fold 81% (predicted 57%,
  river 96% vs 67%, n 26), friends 49% (50%; river 55% vs 61%, n 11); small bets the other way (bots 28% vs 42%). The
  simulator flatters big bets, river bluffs and anything that wins by bots folding to raises.

- 26 Dec, first bets with one friend left: to 0.85 to 1.2 pots the regulars of v19r fold 0.584 on flops, 0.586 on turns and 0.495 on rivers, where the friend policy, which has the friends' folds right at every size, says 0.469, 0.504 and 0.612 for the same
  spots. To smaller bets on flops and turns they are within 0.03. So a change that bets the pot more often looks better there on flops and turns than it is, and worse on rivers (v16r: the same on flops and turns; its rivers fold 0.284 to 0.42 to 0.85
  pots, 0.494 said).

## The judge and the bots in re-raised pots

- 25 Dec. "The judge" is the friend nets on Marwin's real spots, "the bots" the simulator's friends (docs/notes/friend-policy.md, Logged-hand prices). They disagreed about the thin re-raises (docs/notes/preflop.md) by about 2bb a changed hand at tables of two. Private: sims/2026-12-25-reraisesim/GAP.md,
  scripts/2026-12-25-gap/.
  - The call is worth the same to both (3.3 and 3.0bb against Mark), the re-raise 3.7bb to the bots and 2.5bb to the judge.
  - **The friends' answers side with the judge.** Every answer in the pots he re-raised, with the friend's hand summed over: the nets, which never saw the evening, fit 262 of them better by 27 ± 11 nats, and the 158 since #2500 by 12 ± 6. Folds to his bets there: real 0.37 ± 0.07 (54), judge 0.38, **bots 0.45**.
    Bets, raises and the hands at the end fit both. With the bots' folds put into the judge the re-raise gains 0.8 ± 0.3bb and the call nothing, which is most of the gap.
  - His results can't tell: 27 re-raises brought +13.6 ± 8.2bb, the judge says +6.8.
  - Over all pots with one friend left since #2500 both are right: folds to his bets real 0.326 (1,020), judge 0.338, bots 0.335; bets 0.470 (1,299), 0.473, 0.479. So ask both about the friends' real answers **in the pots a change plays in** before its simulator test, with the very bot settings of the test.
  - More folds after the flop help him in pots he re-raised and cost him in pots he opened, where he bets for value: 6 points more folds are -0.5 ± 0.2bb for a hand opened to 4bb.
  - **The judge's level is right.** What his logged decisions really brought, the luck of the cards taken out, less the price of what he did: -0.0 ± 0.5bb on 2,338 flops, +0.0 ± 0.7 on 1,482 turns, -1.0 ± 0.8 on 987 rivers, and for his 294 button opens at tables of two since #2500 -0.3 ± 0.9 under 5bb and +0.9 ± 2.0 from 5bb.
    (Until 25 Dec this line said 1.5bb too high for the opens: the results file is in big blinds already and was divided by the big blind again.) His calls of one friend's raise came out under the price, -3.7 ± 2.9bb (109; -5.9 ± 2.3 for the 57 since #2500): something to look at with new hands.
  - In limped pots the friends end with better hands than both say: his real chance at the end is 0.063 ± 0.025 under the judge's (125 hands since #2500).

## Where he overruled the advice

- 26 Dec: of his 2,656 decisions after the flop since #2500 with a price (the strict judge, friend-policy.md), 125 went another way than the panel of that day said (v1.8.x). By the panel's own numbers they gave up 35 bb/100; by the judge they earned +2.3 ± 1.1bb each, and what really came back is +0.4 ± 4.6bb each over the judge's price of the advice.
  So overruling it cost nothing that shows. 20 river bets where the panel said check are most of the judge's gain, two big bluffs above all, and bluffs are what the judge is known to overrate (friend-policy.md, "Bluffs at the table"). Asked at the same 125, v1.9.7 plays what he did in 35 of the 100 that differ in kind.

## River picks that another choice always beats

- 26 Dec: 2,368 rivers since #2500 (his cards and three other hands in each spot) asked of v1.9.7 for plain mistakes, whatever the friends hold: checking behind with a hand nothing beats, only calling or folding one: none. One check behind with a hand 0.6% of hands beat, 0.6bb behind the bet in a pot of 56. Where the friend model's chance is 2 points or more over the
  odds and the advice still folds, the older solver's 30% puts the call a little under the fold.

## Counted a second way

- 26 Dec, a hunt for bugs in spots too rare for the logs or the simulator to show (private: scripts/2026-12-26-checks/). **None found.**
  - All-ins with side pots, two to four friends with stacks of all sizes, each option's value counted again card by card from the same ranges: the friend policy on 404 made-up spots is within 0.2% of the pot in the middle and 4% at worst (with four friends: it takes their cards as independent of each other), the older solver on 97 spots
    within 0.15% and 2.1%.
  - The same spot in other chips (everything times ten): the same picks and values, but for spots where the menu rounds a size to whole chips at a big blind of 3.
  - One small chip more or less in the bet or in a stack: the friend policy never jumps (95% within 0.02bb), the solver before the flop by 0.055bb at most; after the flop the older solver only shows its own sampling (about 0.17bb a flop call at the test's 8,000 iterations).

## Hands an hour

- 26 Dec, from the raw logs: a hand takes 27 s at tables of two and 37 / 47 / 52 s at three / four / five (mean, with the pause after it).
  - The pause after a hand is the room's `showdown_time` plus 0.8 s, hand after hand: 5.8 s at the 5 s it stands at, 3.8 s in the 308 hands of 10, 11 and 27 November at 3 s. The room's admin sets it. Back at 3 s is about 8% more hands an hour at tables of two and 4 to 6% at bigger ones, more than any change to the solve could give.
  - Marwin's own time is 7.8 s a hand at tables of two (2.4 decisions). Medians since #2500, by street (before the flop / flop / turn / river): calls 1.7 / 1.8 / 2.5 / 1.7 s, checks 1.5 / 2.3 / 2.7 / 2.1 s, bets and raises 3.4 / 4.0 / 4.3 / 3.9 s. He enters the advised amount to the chip in 98% of them, which takes about 1.7 s.
  - The solve on a sandbox core with 8 workers: before the flop 0.3 to 0.4 s, flop 0.6 (facing a bet) to 1.0 s, turn 1.6 s (its clock), river 0.3 (facing) to 0.8 s. His time follows it: about 0.7 s more for each second of solve.
  - The game's clock was 23 s a turn until December and is 13 s in the newest hands (7 and 10 s in between), so `turnMs` (a tenth of it) is 1.3 s now.

## Which seat to take

- 24 Dec: the friends pick their own seats (one of them takes the same one nearly every time, others move when they come back), so Marwin
  could choose whom he acts after. It earns nothing that shows. Hero's luck-corrected result in 61,000 different deals of the classic runs on
  v19r, by who sits on his left and right: per standard deviation of a friend's style, on his left rather than his right, raising before
  the flop -1.6 ± 2.7 bb/100, playing many hands -1.6 ± 2.4, re-raising -0.3 ± 3.1, betting flops +0.1 ± 2.2, folding turns -3.9 ± 2.6.
  One friend at a time the noise is 11 to 20 bb/100. So the panel says nothing about seats.

## Older ideas

- Ideas: hero's story (`credibility`) is measured against uniform random hands, so the shift is almost always
  positive (mean +3.3 points over 150 postflop decisions in Marwin's logs, 15 at the +8 cap) while the fitted fold
  rates already describe answers to typical lines. On the logs that does not double-count: over 48 hero postflop bets
  everyone folded 17 times, predicted 14.9 without the story and 16.1-16.5 with it (log-likelihood -31.4 / -30.8), so
  recentring was not supported then (thin data; the sim bots ignore hero's line). With 465 heads-up answers it was:
  recentred heads-up since v1.8.34 (Hero's story, above); multiway is still as built. Real river subgames inside the flop solver (it only has the `flopRiverBet` approximation); multiway
  flops are the biggest pots still on the Monte Carlo (about 35bb on average in Marwin's logs). (Syncing reads between
  devices is not wanted: the owner keeps phone and computer separate.)
