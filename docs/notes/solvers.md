# The Monte Carlo, the river, turn and flop solvers, side pots, all-ins

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Side pots

- Side pots: modelled at showdown when the tracker passes `heroCommitted` and each opponent's `committed`/`stack`
  (`sidePotWin` in engine.js; `hasSidePots`). The multiway solvers and the multiway lookahead use `multiwayStack`:
  they still run when hero can match the bets it faces and every player with fewer total chips (committed + behind)
  has at least 1 (river), 2 (turn) or 3 (flop) pots behind, with the stack capped at what the shortest can match;
  otherwise the Monte Carlo with sidePotWin decides. (Gating on hasSidePots alone blocked every multiway turn and
  river in Marwin's 5-6 handed log: a player who had just bet counts as shorter by chips behind.)
  A capped solve's all-in is less than hero's stack: since v1.8.37 the advice names it a call, a bet of that size or a
  raise (at least 2x the call; `solvedResult`'s `atTable`). Before, the panel said "All-in" for it (an 8 Nov extended
  fuzz: 4 of 6,300 random spots; none of the 190 logged multiway turn and river decisions, so no logged pick changes).
  All-in players don't answer bets, and made hands call the Monte Carlo's river bets (v1.8.66; 10 Dec evening review,
  follow-up 4: at #114 KK shoved 22bb as a bluff into a 36bb side pot while rada was all-in for the main pot, read top
  pair folding like the rest of the checking range, and tawan called with A8). Both on; `input.sidePotHU: false` and
  `input.mcMadeCall: false` are the v1.8.65 rule.
  - `sidePotHU`: after the flop an all-in player no longer counts as someone who stayed in the Monte Carlo's answers to
    hero's bet (decide()). With one player left who can act (a side pot) that player answers with the heads-up read
    (sc.oppHU), the story shift recentred as heads-up (STORY_CENTRE) and no MW_BET_SLOPE; MW_BET_SLOPE counts only players
    who can act. Before, the all-in made every answer one after a call (multiway read, fold odds x OVERCALL_FOLD 1.3).
    Logs (all to 10 Dec, 4,872 first answers to bets after the flop, reads from earlier hands): in side pots (n 25) they
    folded 0.440; heads-up read 0.473 (log-likelihood -14.7), multiway 0.471 (-15.6), multiway x1.3 0.526 (-16.0); hero's
    bets there folded 0.375 against 0.559 (n 8).
  - `mcMadeCall` (with `mcRiverCap`): where the Monte Carlo decides the river (a player all-in with side pots, stacks the
    multiway river solver can't play, six or more opponents), hero's bets meet RIVER_MADE_CALL's floor as in the river
    solver: a hand beating 55% of all hands on the board continues. Whether a solver runs is decided from the spot
    (`riverSolverRuns`), so the workers' Monte Carlo shares count the same deals as the final pass. Hero's bets there stop
    at the pot, the river solver's biggest size (an all-in only up to that): with made hands calling every size, value
    bets drifted to 1.5x pot and shoves, sizes the floor was never fitted on (`mcRiverCap: false` keeps them). Logs: the
    floor fits the friends' answers to hero's river bets about as well as the read alone (heads-up -177.2 against -177.4,
    n 234; first multiway answers -31.8 against -33.0, n 40; since 5 Nov -22.9 against -21.8, n 28).
  - Log replay (frozen captures, every decision after the flop with an opponent all-in and every Monte Carlo river
    decision with nothing to call, 48, live budget, mix off): 8 picks change. #114's river shove and #1404's 189-chip
    overbet into 126 with AK high (equity 0.10) become checks; #3199 and #3414's checks become value bets (equity 0.49
    and 0.56, two players); #1193's trips bet 118 becomes all-in 231 (pot 235); #411's 35 into 106 a pot-size bet; on the
    flop #416 (AQ, top pair) bets all-in instead of the pot and #114's flop (KK on 9s 6s Ah) raises to 43 instead of calling.
  - Simulator (v18r regulars, `--stack-mix real`, live budget, 24 cloud chunks on commit 79c0694, B both on vs A
    `{"mcMadeCall":false,"sidePotHU":false}`; rule set before the runs: in only if the tables with short bot seats pool
    above +1 SE and the table-stack tables not below -1 SE): short seats (3-handed 20bb, 4-handed 15/40bb, 5-handed
    12/30/60bb, every other seat from the table's stacks) +0.7 ± 5.3, +7.4 ± 3.2, +5.0 ± 4.9, pooled +5.5 ± 2.4 (+2.3 SE,
    7,200 deals); table stacks 3/4/5-handed +5.4 ± 5.4, +1.5 ± 3.4, -2.5 ± 4.7, pooled +1.2 ± 2.5 (4,800); all six
    +3.4 ± 1.7. By the first decision where the arms differ (bb/100 of all hands): river bets that become checks +1.4 ± 0.5
    (floor alone) and +0.8 ± 0.9 (side pots), side-pot flop bets that get bigger +0.7 ± 0.4, drift -0.5 ± 1.1.
  - It adds value bets, not bluffs: B bets 29 rivers A checked, and the fixes only lower the folds the Monte Carlo reads.
    Solved again against the players who can act alone (the blocks rerun with a dump), hero's share against them was 0.60
    to 0.84 in the 22 side pots (mean 0.75; by the cards ahead 13 times, tied once) and 0.41 to 0.70 against two players
    in the 7 others. Those hands -84.7bb luck-corrected. Watch: thin value bets in side pots, where the player left may be
    stronger than read.
  - Overbets with the floor (`mcRiverCap: false`): +0.1 ± 0.3 (10 of 10,800 hands differ), not taken.
  Files: /mnt/project-files/patio-solver/sims/2026-12-10-sidepot/ (CHUNKS.md, RESULTS.md, pool.js, firstdiff.js, added2.js),
  scripts/2026-12-10-sidepot/.

## Lookahead

- Lookahead (`makePlan`, `playOut`, `playOutMulti` in engine.js) runs on the flop and turn. Heads-up, either side
  can raise once per street (hero raises with about 80%+ equity against the betting range). Multiway is a betting
  round in seat order (hero first OOP, last IP) with one raise per street; after hero checks with players still to
  act, the current street is played first (checking is not a free card); once one opponent is left it hands over to
  `playOut` (with `from`). Hero only bluffs the river. Preflop has no lookahead; the preflop solver (below) covers
  the spots it can, and the Monte Carlo's `realize` (position, suitedness, connectedness, pairs, opponent count and
  stack depth) the rest. An opponent's thresholds on later streets come from the hands that would have played
  their line so far in the lookahead (called, checked, or bet: `plan.at(s, m)` with 2-bit `LINE_*` masks per
  street; the current decision's callers count as called, at their actual continue rate, `lineCont`), so each
  line folds, bets and raises at about the read's rate. Callers are only half narrowed (`LINE_SOFT` 0.5: the
  survivors are the continuing share plus half of the rest), because the logs show players who called once fold
  less than their read: after calling the flop friends fold 33% to a turn bet (27 spots), 51% after a checked flop
  (41); on the river 71% after calling the turn (21), 60% after a checked turn (48). The lookahead now gives about
  30% after a call and 62-68% on the river after a check. With whole-range quantiles (v1.6.0 and before) a player
  who had called the flop folded only 14% to a turn bet, so weak multiway stabs and raises looked good (J-high bet
  12 into 24 four-way); with full narrowing (read rate after every call) hero bluffed turns and checked top sets.
  On the current street players who already checked can't open the betting again.
  On later streets of the lookahead, a player who checks and then faces hero's bet answers from the hands that
  checked (below their betting cut, less the bluffs), at the after-check read (`stats.line.checkedFold`, #47), with
  hero's value and bluff checks against those hands too (makePlan `checked()`, `input.lookaheadChecked`; v1.7.9).
  Before, the cut was a quantile of their whole range on that street, and almost all the hands under it had checked,
  so checkers folded about 80% where the read said 63-68% (stab fixtures), which overpaid hero's IP bets and river
  bluffs after a call. Live budget, on vs off: 4-handed +17.9 ± 18.7, +18.2 ± 19.7 (Mac, seeds 301/302) and
  -2.5 ± 14.9 (cloud, seed 7), pooled about +9 ± 10 over 3,000 deals; heads-up +8.0 ± 27.5 and +29.5 ± 20.3 (pooled
  about +19 ± 17).
  Tried and dropped: narrowing a player who checks a later street and then calls hero's bet from the hands that
  checked (instead of their whole range on that street) for the next street. Live budget, on vs off, 1,000 deals each:
  4-handed +23.6 ± 15.4, +20.7 ± 14.5 (Mac) and -7.7 ± 16.1 (cloud), heads-up +22.6 ± 22.7, -52.0 ± 22.1 (Mac) and
  -25.0 ± 18.5 (cloud); all six pooled +1.6 ± 7.1 (rule set before the last runs: merge at +1 SE). The bots check-call
  with capped ranges anyway; in the logs, hands shown after a check-call are polarized (19 shows, quantiles in the
  predicted range mostly under 0.25 or over 0.75), so real check-callers keep more strong hands than that model.
  Tried and dropped: hero bluffing the turn heads-up in the lookahead, with the river's rule. It broke the
  multiway-stab guard test (a weak stab came out 4.9 chips over checking, from turn bluffs after getting called).
  Building the reads' check-call ranges from the checking hands (applyAction 'check' before 'call' in buildRange)
  scored shown hands on those lines worse (x1.64 -> x1.40, 19 shows; other lines unchanged).

## Turn solver

- Turn solver (`turnSolve`, computer only: `input.turnSolver === true`, heads-up, effective stack): turn and river in
  one Discounted CFR. Turn: hero 33/66/100% pot, opponent their size, one raise; each line that reaches the river gets
  a river subgame per card (built lazily; OOP first, hero 33/66/100% (was 50/100%: +17 ± 12 bb/100 pooled over two
  seeds of 1,000 4-handed deals, about 13% fewer iterations per second), one raise); each iteration samples 6 river cards
  (`turnRiverSamples`), the final pass uses all 48. Hero and opponent hands are indexed separately and pruned
  (hero < 3% of max weight, opponent < 1%). The opponent's river fixed strategy uses their read's reach along that
  line. Sizes are `turnBets`/`turnRiverBets`/`turnRaises` in the input (at most 3 bets or 2 raises, so a node has
  at most 4 actions). A half-pot raise for hero next to the pot-size one (`turnRaises` [0.5, 1]) lost -24.2 ± 15.1
  (1,000 deals 4-handed, turn solver on in both, v1.7.4). With the kernels about 50-100 iterations in 1.5 s in the
  cloud sandbox under load (more on simple spots); each offscreen worker solves for `turnMs` and the results are
  averaged. `turnMs` was about 7 s until v1.7.5, but Marwin acts in a median 2.4 s on the turn (p90 about 4.5 s, raw
  logs), so he almost always played the quick read; the solve picks the same action as 1,600 iterations 97% of the
  time by 100 (0.003 bb per decision; speed thread), so 1-1.5 s now gets him the full read in about 2 s. On the 43
  turn-solver spots of the 128-hand log against a 1,600-iteration solve: 40 iterations pick the same 38 (0.066 bb per
  decision lost), 75 the same 41 (0.020), 150 the same 42 (0.008); averaging 8 workers' solves of 40 or 75 picks
  exactly like one solve, so the workers add river-card samples, not convergence. 1.5 s is about 75 iterations on a
  hard spot here (uncontended, one core), 1 s about 40.

## Flop solver

- Flop solver (`flopSolve`, computer only: `input.flopSolver === true`; the offscreen pool's `FLOP_SOLVER` turns it
  on, currently off): flop and turn betting in one Discounted CFR with the river checked down (leaves average the
  showdown over sampled rivers; `flopRiverBet` = beta replaces that with a crude river: the hand that is ahead bets
  beta x pot with probability b (its river strength in its range, `betCut`) and the other calls with c (opponent: the
  read's fold rate at that size, hero: pot odds), `riverExtra`). Each iteration samples 3 turn and 4
  river cards (`flopTurnSamples`, `flopRiverSamples`), turn subgames are built lazily per line and card, and the final
  pass uses every turn card with 10 rivers each. Hero bets 33/75% pot on the flop and 50/100% on the turn
  (`flopBets`, `flopTurnBets`), the opponent their size, one pot-size raise per street. Heads-up, or against the
  field (2-4 opponents, no side pots; `turnField` works on the flop too) with kappa^(0.4^bets) as on the turn.
  WebAssembly kernels (#24): in a 6 s worker budget 3-way 311-369 iterations, heads-up 303-528 (3.1-4.3x the JS
  loops), with about 50-230 MB of kernel memory per solve. Still off: on v1.7.4, 4-handed, 2,000 deals, flop solver
  with a 24,000-iteration Monte Carlo -39.4 ± 16.7 against the same Monte Carlo alone, and about -40 with the sim's
  3,000 (speed thread); heads-up (v1.7.7, 1,000 deals) +1.0 ± 28.8, so neutral there. The sim's 3,000 Monte Carlo
  iterations against 24,000: +1.4 ± 14.6 (the 64 ± 38 gap at 400 deals was noise).

## Multiway river

- Multiway river (2-5 opponents, no side pots): `riverSolve` against the field as one opponent whose range is the
  strongest live hand, sampled jointly; it plays like the aggressor or the stickiest caller, with `fieldStats`: the
  field folds only if every player folds (`foldAtSize` multiplies each player's own heads-up curve, see Multiway fold structure; before v1.5.0 it used one
  player's fold rate and bluffed multiway pots far too often) and bets or raises if any of them does.

## Multiway turn

- Multiway turn (computer, 2-4 opponents, no side pots): `turnSolve` against the field (`turnField`: the live hand
  with the most turn equity, sampled jointly), with `fieldStats`. Hero's showdown share is scaled by
  kappa^(0.4^bets) (`cfg.multi`, `showMulti`): kappa is hero's river share against every live hand over the share
  against the field's hand, and each bet or raise on the way leaves only part of the other players in.

## River solver

- River solver (`riverSolve` in engine.js): heads-up river spots (and multiway as above). Discounted CFR over hero's range vs the
  opponent's, with hero bets of 33/66/100% pot, the opponent's usual bet size and one raise. The opponent plays
  their read's strategy with weight `exploitWeight` and an adaptive one with the rest. Hero's range comes from
  `input.heroActions` (passed by the tracker) run through `buildRange` with `HERO_STYLE` stats. When it runs, its
  frequencies and EVs replace the Monte Carlo ranking, and the Monte Carlo is cut to 6000 iterations (equity only).

## Boards that play themselves

- River boards that are a straight or better by themselves: hands that only play the board call any bet
  (`boardPlayers`; Monte Carlo, river solver, turn solver's river subgames). They used to fold like air, so the
  advice bluffed into players who could only chop (Marwin's log, 2d7h on Jd Qc Tc 9h 8c).

## Mixed picks

- Close spots return `mix` (two options with frequencies) and `best` is picked from it with the input `seed`, which
  the tracker randomizes per decision. Pass `mix: false` and a fixed `seed` for deterministic tests.

## Blueprint

- Blueprint (self-play MCCFR, 3/4/5-handed 150bb, 270-320M iterations; 4-handed exports preflop to turn, 5-handed
  preflop and flop): shown on the panel's "Blueprint (self-play)" line and in each hand-log advice as `bp`. It does
  not change the advice unless `input.blueprint === true`: blending it in lost in the friends simulator (3-handed
  -9.6 ± 18.9, 4-handed -25.5 ± 13.7 bb/100; blinds and premium hands lose; flop-to-river only, 4-handed,
  -31.5 ± 13.1 over 3,000 deals). See blueprint/README.md.

## Solver EVs

- Solver EVs: when the root EVs are read, hero plays its best action at every decision below the root (average
  strategies there stayed near uniform where hero's hand rarely goes), and turn/flop subgames no iteration sampled
  play the current strategy. Frequencies and the chosen action are unchanged; only rarely played options' EVs rise.

## Re-raises in the Monte Carlo

- Re-raises in the Monte Carlo (v1.7.3, after the flop): when an opponent re-raises hero's bet, raise or call
  (`decide`'s `reraisedBy`), hero calls a pot-size re-raise (capped by both stacks) and the hand goes to showdown,
  or folds, whichever wins more over the deals that got re-raised (`rrN`/`rrCall` tallies, picked in `result()`;
  hero's hand is fixed, so it is one choice; `sc.callsReraise`). Before, hero folded everything under 0.8 strength
  (`heroStandsReraise`, still used preflop and with side pots) and played the rest as if just called, so a re-raise
  could only cost hero chips. A player who bet and gets raised re-raises at 2x their raise rate (`ctx.rrAgg`,
  `input.reraiseAgg`; logs: 3 of 11 flop bettors and 4 of 22 overall re-raised, against about 8% facing a first bet).
  Found by the audit thread: blocking flop raises with under 50% showdown share when called was +29 ± 12 on an older
  main, about +13 ± 10 pooled on d8e866e. This fix instead: 4-handed +40.5 ± 22.9 and +14.9 ± 22.2 on two seeds of
  1,000 deals (pooled about +28 ± 16), heads-up +14.2 ± 22.9 (1,500 deals; the gate was -17 ± 13 heads-up). Re-raise rate 1x instead of 2x:
  -20.8 ± 21.2 (4-handed, 1,000 deals). `input.reraiseModel: false` turns it off.
  Since v1.8.44 the 2x is RAISED_RR's per-player multiplier (below, "Answers to hero's raises").

## Bet size caps

- Bet sizes are capped at 1.5x pot (flop to river) and 1x pot in the river solver. 2x overbets lost real money in
  the owner's home game: friends call big bets far more than the old fold curve assumed. Against a raise, opponents
  continue only with the top of their range (`vsRaise` in `riverSolve`, `raiseCallCut` in `makePlan`).

## Near-tie all-ins

- Near-tie all-ins (v1.8.23, `ALLIN_TIE_BB` 1; on since v1.8.25: `input.allinTie: false` turns it off, a number sets the
  margin in big blinds): when the pick is all-in (hero's whole stack, or every opponent left is all-in once they match
  it) and an option that isn't comes within the margin of its EV, that option is played; the result's `allinTie` (kind,
  amount, label, ev, by) says what it replaced. On the logs it changes 28 of 2,032 decisions at 1bb: 22 preflop (mostly
  heads-up 8-25bb shoves on 5 Nov morning becoming raises, giving up 0.01-0.73bb by the EVs), 6 turn and river value
  shoves becoming smaller bets or calls. Asked for by Marwin (5 Nov): all-ins should be the confident spots. Simulator,
  live budget, v12r regulars, 1,000 deals each, on vs off (v1.8.23): 4-handed 25bb +8.7 ± 5.0 and +21.8 ± 5.3 (button,
  early seats, strong to medium hands), heads-up 25bb +10.6 ± 7.8 (big blind), heads-up 150bb +7.0 ± 9.2, 4-handed
  150bb -10.7 ± 11.5; pooled +11.7 ± 3.0 (25bb +14.1 ± 3.3, 150bb +0.1 ± 7.2). This fits the leak hunt's finding that
  preflop shoves come back below their EV and the raises they replace above theirs (SHOVE-GATE.md). The friends folded
  to hero's short preflop shoves more than predicted (audit below: 0.80 vs 0.58, n 25, nearly all one player heads-up),
  which points the other way, on a small sample. Files: /mnt/project-files/patio-solver/sims/2026-11-05-allin/.
  Near-all-in options count as all-in (v1.8.49, `ALLIN_TIE_LEFT` 0.25; `input.allinTieLeft: false` is the v1.8.48 rule,
  a number sets the share): a call, bet or raise that leaves under a quarter of the pot it makes behind (once the deepest
  player still in calls it) can't replace the all-in; the next option within the margin can, else the all-in stays
  (`allinTieKept` in the result names the option it passed over). 27 Nov #66 swapped K9o's shove (+5.5 chips) for a
  4-bet leaving 28 chips in a 302-chip pot (+5.4), and #68's flop shove (+8.2) for a call leaving 4 chips in 72 (+7.5):
  both stack off just the same and give up the shove's fold equity. Log replay (frozen captures, live budget, mix off,
  the re-raiser read on): 3 of 2,095 preflop picks change (88 facing a 3-bet shoves 365 instead of raising to 307; two
  short-stack opens a step smaller) and 8 of 2,575 after the flop (4 calls and 4 bets leaving 1-13% of the pot become
  all-ins, 0.0-1.4 chips better by the EVs). Simulator (v16r regulars, live budget, on vs `{"allinTieLeft":false}`; rule
  set before the runs: stays on unless below -1 SE): heads-up 25bb +10.8 ± 10.8 (162 of 400 deals differ), 4-handed 150bb
  -13.3 ± 12.7 (9 of 200); pooled +0.7 ± 8.3, so it stays on. Files: sims/2026-11-27-rrread/.
  Only all-ins that risk the margin (v1.8.62, `input.allinTieRisk`; false is the v1.8.61 rule): the swap replaces an
  all-in only when it puts at least the margin at risk (the chips it adds, up to what the deepest player still in can
  match). With less than that left to lose, the fold or check is always within the margin of it, so every such all-in was
  given up; the result's `allinTieKept` carries `small: true` there. All logs to 10 Dec: 9 swaps, 1.86bb given up by the
  EVs (10 Dec #62 folded the last chip where calling was +0.45bb; Marwin called; #57 checked a 2-chip flop shove worth
  0.31bb more and folded the river's last 2 chips; 1 Dec three folds of the last 1-2 chips). On 10 Dec's 319 decisions
  only those 3 picks change. Simulator (default budget, v16r regulars, B on vs A `{"allinTieRisk":false}`): the rule needs
  hero under the margin from all-in, so at normal depths every deal is identical; heads-up at 1.5bb +12.3 ± 0.9 (1,000
  deals), 4-handed at 2bb identical (it never came up). Files: sims/2026-12-10-night/ (allintie/),
  scripts/2026-12-10-evening/ (tie10.js, out/tie.txt).

## Monte Carlo budgets

- Monte Carlo budgets (speed thread): against a 384,000-iteration reference on 104 logged postflop spots, 24,000
  (phone) picks the same 97% of the time (0.001 bb per decision), 48,000 97%, 96,000 100%. No build needs a bigger
  budget. The sim's --iters 3000 picks differ more often, but over 2,000 deals it plays as well (+1.4 ± 14.6).
  The sim's whole default budget (3,000 Monte Carlo and 120 river iterations, no turn solver) is another matter
  (audit thread, #55): it matched the full solve on only 53-79% of flops and 36-42% of turns, and at the real budget
  the solver scored +46 ± 21 bb/100 over the default (4-handed, 1,000 deals); the turn solver at the real budget
  scored -6 ± 21. Results before #55 were measured at the default and may not hold at `--budget live`.
  Audit round 9 checked that: the night's changes together (main before #21 vs main after #67, 4-handed) came out
  about +18 ± 18 at `--budget live` over two seeds, +6 ± 20 at `--budget phone` and +50 ± 28 at the default, while
  the per-PR gains in these notes add up to about +270. Bisecting #35 to #42 found no single culprit; #42 (+30 at
  the default, -9 at phone) and #35 (+25 / -4) differ most between budgets, and #37 is the only one up at phone
  (+26 ± 21). So the single-PR gains measured before #55 are optimistic; nothing was reverted. The heads-up turn
  solver at the live budget is neutral (+3 ± 11).

## Short raises

- Short raises (v1.8.13, `input.raisePrice`: false for the old rule): an opponent facing hero's raise that costs them
  under a quarter of the pot over the call (an all-in a chip over the call) folds no more of their range than to a bet of
  that price, in the river, turn and flop solvers' fixed strategies. The 4 Nov log had QQ facing 40 into 208 with 41
  behind: the 1-chip all-in was folded to like a full raise, so it read +1.7 against -25.4 for the call and advised the
  shove (now: fold). 2 of 1,017 logged decisions change. A first version without the size limit broke the "calls a known
  bluffer more often" river test (polarized betting ranges over-continued against full raises).
  The Monte Carlo too since v1.8.48 (`SHORT_RAISE` {frac 0.25, call 0.02}; `input.shortRaise: false` is the v1.8.47 rule,
  a number sets frac): a player whose cost of answering hero's raise (all they have left, or hero's all-in a few chips
  over the call) is under a quarter of the pot folds no more than to a bet of that price after the flop (foldAtSize),
  preflop no more than price / (pot + price), and under 2% of the pot always calls (the robust versions' stress shift
  doesn't make them fold a few chips either); an all-in player can't re-raise. Before, a bettor facing any raise kept at
  most their read's value share + 0.1 (continueRule's raiseOverAggressor cap) whatever it cost them, so on 26 Nov #145
  Mark, all in but 2 chips after betting 223 into 24 on As Ks 7s, folded 18% to hero's 2-chip all-in: all-in +48.4
  against the call's +31.4 (now the call plus the 2 chips). Logs (every decision with someone under a quarter of the pot
  left, 52 of 4,558, frozen captures, live budget, mix off): 35 identical, 17 EVs move, 3 picks change, all 26 Nov (#145
  and #140 all-in -> call, #38's near tie raise -> all-in against Jagger's 35 behind). Simulator (v16r regulars, live
  budget, 19 cloud chunks; rule set before the runs: in unless below -1 SE): every one of 3,400 deals at 150bb identical,
  4-handed with two bot seats at 25bb and 40bb +2.7 ± 2.6 (24 of 800 deals differ); pooled +0.5 ± 0.5 over 4,200 deals.
  Files: /mnt/project-files/patio-solver/sims/2026-11-26-shortraise/ (RESULTS.md, replay/).
