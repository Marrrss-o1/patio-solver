# Answers to bets on the turn and river: what was tried there

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## All-in raises over hero's river bets

- All-in raises over hero's river bets (v1.8.55; `input.riverAllinRaise: false` is the v1.8.54 rule): in the river
  solver's fixed strategy (the read's answer to hero's bet, heads-up and against the field) the raise share went only to
  actions of kind 'raise', and the tree names a raise that takes the stack 'allin'. So whenever the read's pot-size
  raise over hero's bet was all-in (an effective stack of up to about 2 / 3 / 4 pots for hero's 33 / 66 / 100% bet), the
  call and the all-in each got the whole continuing range: the read shoved half of every hand it continued with, weak
  calls included. Now the action after the fold is the call and the one after it the raise, whatever their kinds, so an
  all-in comes at the read's raise share like any raise. The turn and flop solvers mark the call (`isCall`) and never
  had this; nothing changes where the call itself is all-in, or where hero faces a bet.
  - Found in the 8 Dec review of play against Mark (analysis/2026-12-08-mark.md: every logged hero decision, 31 Oct - 8
    Dec, frozen captures re-solved on main at the live budget). Raises over hero's heads-up river bets, as the solver
    read them, as they came, and as read with the fix: Mark 0.205 / 0.110 / 0.114 (n 118), everyone else 0.197 / 0.131 /
    0.138 (n 84). The all-in raise was in the tree at 264 of the 539 river decisions with nothing to call that the river
    solver ran on, and at 119 of the 122 in pots of 40bb+.
  - What it did to the advice: a strong hand's bet was paid by shoves that don't come, most of all a small bet, which
    nearly every hand continues against (5 Nov, QQ on 5h 6d 7c Th 2s against Mark with 117bb behind in a 67.5bb pot: a
    third of the pot rated +111.7bb; with the fix the pot-size bet at +92.5), and first to act a strong hand led where
    the fixed read prefers a check.
  - Log replay (all 830 river decisions, live budget, mix off): with the switch off every decision is byte-identical to
    main. On, EVs move at 259 of the 546 with nothing to call and at none of the 284 facing a bet; 52 picks change, 23
    in kind. First to act (33): 19 bets become checks (15 with 0.8+ equity), 10 bets get bigger, 3 smaller, 1 check a
    bet. Checked to in position (19): 15 bets get bigger, 2 checks become bets, 1 bet a check, 1 smaller. Heads-up
    against Mark 32 of 351 (bets 117 -> 108, 19 bigger). By the fixed read's own EVs main's picks give up 181.1bb over
    the 811 river decisions the solver ran on (6.0bb per 100 hands dealt), 103.3bb of it with Mark in the pot.
  - Limit: the bets it turns into checks did not lose at the table. Of the 77 heads-up river value bets made into Mark
    the fix checks 14, which made -29.5bb against a check-down; of the 61 into everyone else 18, which made +82.2bb. So
    the case is the read's calibration, not results, and the simulator decides (its bots raise hero's river bets at
    their fitted rates, so it can judge this).
  - Simulator (v16r regulars, live budget, on vs `{"riverAllinRaise":false}`, 24 cloud chunks on fresh seeds, 1,000
    deals a table; rule set before the runs: it stays on unless the six tables pooled are below -1 SE): heads-up 150bb
    +10.6 ± 18.6, 3-handed +19.8 ± 12.1, 4-handed +4.5 ± 14.6, 5-handed -19.0 ± 16.5, heads-up 60bb +11.6 ± 10.1,
    4-handed 60bb -7.3 ± 10.2; pooled +4.3 ± 5.2 (+0.8 SE, 6,000 deals; the tables weighted by their hands
    -0.1 ± 6.1), so it stays on: no loss, and no win of its own. The same deals with v1.8.54's TILT_FIT in both
    arms, which is what is merged: -0.6 ± 4.0 (by hands -4.7 ± 5.9). On by the merge bar: a bug with clear log
    evidence and no real loss in the simulator.
  - Where that comes from: in every block the first hand where the arms differ is a river decision with nothing to call
    (the arms start a block on the same reads), and everything else is reads drifting apart afterwards. Split by the
    first decision where they differ (bb/100 of all 20,000 hands, the tables by their hands), the fix's own spots add
    +2.6 ± 2.7 (243 hands: bets that become checks +4.8 ± 2.0, bets that get bigger -0.7 ± 1.0, checks that become bets
    -2.3 ± 1.4, smaller bets +0.8 ± 0.4) and hands that parted earlier -2.7 ± 5.4 (the 5-handed table's loss is there,
    mostly at flop decisions, which the fix can't touch).
  - The read against the bots: they raised 13.6% of main's heads-up river bets where the raise is all-in in the tree
    (n 471) and 11.5% where it is not (n 829), so the all-in comes like any raise. On the same spot and the same pick
    in both arms (226 heads-up bets with the all-in raise in the tree) main's EV was 24.2 ± 4.4bb above what came back
    and the fix's 16.1 ± 4.4; bets where the raise is not all-in were 1.6 ± 0.7 above in both, checks on target. Each
    arm's own bets of under 45% of the pot with the all-in raise in the tree: main's 18.5 ± 5.1bb above what came back
    (n 145), the fix's 3.9 ± 5.4 (n 84).
  - What is left (watch): pot-size river bets with the all-in raise in the tree still come back below their EV with
    the fix (17.5 ± 4.2bb, n 241; where the raise is not all-in 2.2 ± 2.5, n 144, in pots a third the size), so the
    bets the fix makes bigger earn less than the solver expects. The bots folded 60% of hero's heads-up pot-size river
    bets; the friends 0.54 (Mark, n 28) and 0.61 (the others, n 31) on the logs, where the river solver's answer folds
    0.43 with the fix and the Monte Carlo's read 0.54-0.56. That is the river solver's answer to big bets, not the
    raise share (its fold on the bots was not dumped, so the runs don't split the rest further).
  - River bluffs: the old rule's shares were normalised, so a hand continuing with probability p folded
    (1 - p) / (1 + p) of the time; the fix puts the fold back at the read's (0.301 -> 0.305 on the logged spots it
    changes). With under 0.3 equity and nothing to call (211 logged river spots) main bets 65 and the fix 65 (one new,
    one dropped, two bigger; 435bb -> 453bb in all); with 0.3-0.5 equity two new bets and one dropped. Simulator, the
    same spots in both arms: 449 -> 457 bets of 1,458 with under 0.3 equity (the chips on them +9%).
    Files: /mnt/project-files/patio-solver/sims/2026-12-08-riverallin/ (RESULTS.md, CHUNKS.md), scripts/2026-12-08-mark/
    (README.md; out/an2-riv*, an7, an16-riv-rivfix, an36; fix/).

## River raise fold

- River raise fold (`RIVER_RAISE_FOLD` 0.5, off: `input.riverRaiseFold: true` turns it on, a number sets it): in
  riverSolve's fixed strategy a bettor facing hero's root raise folds at least that share of its betting range, x
  min(1, raise / pot). The read folds only the bluffs, 0.9 x (1 - value share), about 25-35%; in the logs river bettors
  who got raised folded 14 of 28 (hero's raises 4 of 7), flop and turn bettors 3 of 38 and 3 of 17; the v7 bots fold
  32 of 46. On the bots hero's river raises with 55-80% equity were valued 10.3 bb over calling and brought -3.8 ± 9.6
  (river-check.js). It changes none of the 54 logged river decisions facing a bet; live budget on vs off: 4-handed
  -4.9 ± 15.3 and +5.5 ± 15.6, 5-handed +2.6 ± 8.6, heads-up -11.9 ± 17.3; the raises it turns into calls, valued on
  the bots' real hands, +1.1 ± 3.2 bb/100. So it stays off. The same dump has river calls overvalued against the bots
  (solver eq 0.295, real share 0.167, n 93, mostly facing bets under 0.6 pot), where friends' river bets show on
  target in the logs, so that reads as a bot artifact.

## Made hands call river bets

- Made hands call hero's river bets (v1.8.19, `RIVER_MADE_CALL` 0.55; `input.riverMadeCall: false` turns it off, a
  number sets it; `turnMadeCall: false` / `planMadeCall: false` turn off the turn solver's river subgames / the
  lookahead's river): facing hero's river bet, an opponent's hand that beats at least 55% of all hands on the board
  continues whatever its place in the read's range (the fixed strategy's fold is x sigmoid((0.55 - a) / 0.03), a = the
  hand's share of all hands it beats; the lookahead caps callCut and foldHero at that strength, `heroCallCut`). Raises
  and friends' bets are untouched. Logs (31 Oct - 4 Nov, reads replayed from earlier hands, each responder's range
  rebuilt at every river bet; scripts/2026-11-05-river-bluffs/): friends answer each other as read (heads-up n 154,
  predicted .47, folded .46; calibration slope 0.88 ± 0.20), but answer hero by absolute strength: heads-up n 30, read
  .51 vs .47 overall, .57 vs .29 where the read needed made hands to fold (n 17), .44 vs .69 where folding the weak
  hands was enough (n 13); by size (under 45% / 45-85% / 85%+ pot) .54 / .43 / .40 against a read of .37 / .54 / .67.
  Every shown heads-up caller of a hero river bet beat 59%+ of all hands. Log-likelihood of hero's heads-up spots:
  read -21.8, this -13.5; multiway (n 16) -21.3 -> -19.6; friends' own bets get worse with it (-115.5 -> -119.1), so it
  is hero-only. Pot type is not the driver (the called bluffs were mostly in limped pots; in 3-bet pots friends fold to
  each other more than read). The riverFoldCurve (size elasticity) and riverFoldShrink (fold rates pulled to the mean)
  threads aimed at the same gap: on hero's heads-up bets they scored -17.1 and -18.3, and on top of this -13.9 and
  -13.0, so only this was landed. The river solver's own fold at hero's actual size (24 heads-up bets): main .483, this
  .387, actual .458 (log-lik -17.4 -> -16.0). Log replay (every hero decision, live budget): 17 of 120 river decisions
  change (bluffs into Q8, JJ/88, Q3, A8 become checks; #369 and #475's bluffs get smaller; value bets grow, which
  lose more against QQ and AT and win more against QT), 24 of 155 turn decisions (#66's raise -> call, #189 and #479's
  semi-bluffs -> check), 39 of 243 flop decisions (mostly weak multiway stabs, equity .07-.2, become checks, most of
  which were called or raised). Simulator, live budget, all three on vs off, 1,000 deals each, v9 bots (v8 plus
  `heroRiverAbs` 0.55: facing hero's river bet a bot continues iff its made-hand percentile is 0.55+, as the friends
  do): 4-handed +48.8 ± 22.5, 5-handed +6.8 ± 23.0, 6-handed +36.8 ± 21.7 (pooled +31 ± 13); heads-up river air bets
  84 -> 44 (5-handed) and their TD -4.8 ± 4.3 -> +9.8 ± 3.9 chips, turn air bets 89 -> 55. On v8 bots, which fold far more than the friends to river bluffs and big
  bets (audit, 4 Nov), 4-handed -23.8 ± 20.7 (strong hands -17.5 ± 11.6: the bigger value bets get folded). Files:
  /mnt/project-files/patio-solver/sims/2026-11-05-rivermade/, analysis/2026-11-05-river-bluffs.md.
  On hands it was not fitted on (11 Nov switch ledger: hands after its merge to 11 Nov, frozen captures re-solved on main
  with all three on and off, live budget, mix off): hero's 77 heads-up river bets and raises got folded 0.364 of the
  time; the river solver's own fold at hero's size read 0.335 with it and 0.369 without (log-likelihood -50.5 against
  -51.6; a constant -50.5); 16 of 84 river picks change. Of 1,045 postflop decisions 122 picks change (turn 67 of 326);
  where Marwin played one side's pick, what came back minus each side's EV was -6.1 ± 2.5 (on) against -5.4 ± 2.5 (off),
  a tie. So it stays on. Files: /mnt/project-files/patio-solver/scripts/2026-11-11-ledger/ (rm-ledger.txt, rivermade/).

## Soft answers to river bets

- Tried and dropped (3 Dec): answers to hero's river bets by a soft edge (`RIVER_ANSWER`, edge 0.2 per player instead of
  the read's 0.04 cut, no made-hand floor). Logs: friends folded hero's heads-up river value bets 0.442 where the read said
  0.317 (z 3.0, 178 bets to 3 Dec). But on, it made the solver bluff and value-bet the river thinner (89 of 714 logged river
  picks became bets), and the simulator (rule set before the runs) said no: bots given the habit +16.4 ± 20.4 (0.8 SE),
  plain v16r -52.2 ± 29.1. Merged off in v1.8.53, then reverted at Marwin's request (3 Dec: "we are not bluffing ...
  especially on the river, we are staying on .52"); the code (and the bots' `heroRiverWc` / `heroRiverCut` knobs) is on
  the history of PR #152 (f6e1908, 8086cbf). Files: /mnt/project-files/patio-solver/sims/2026-12-03-riveranswer/
  (RESULTS.md), scripts/2026-12-03-riveranswer/.

## River value bets without the floor

- Tried and kept off (10-11 Dec): hero's river value bets read without RIVER_MADE_CALL's floor (`RIVER_VALUE`
  {on false, guard 0.5, turn false}; `input.riverValue: true` turns it on, `{ turn: true }` adds the turn part), and the
  read's lines in the heads-up turn solver (`TURN_LINES`, `input.turnLines: true`). Both off, bit-identical to main.
  - Why (Marwin, 10 Dec: turn -193bb, river -190bb where he followed the panel; analysis/2026-12-10-turnriver.md): every
    logged decision since 31 Oct, re-solved on main and scored against what the hand paid, runs high after the flop (flop
    -1.5, turn -2.4, river -2.1bb a decision; luck-corrected, Luck-corrected log results). Heads-up the turn solver valued
    the river after its own branches 1-4bb above the river solver (checking was "the hands below the betting cut", where
    the reads keep slow plays in every line), and on the river the floor read made hands calling hero's value bets more
    than they do (his heads-up bets with half or more of the range beaten, n 144: folded 0.44, read 0.32 with the floor,
    0.40 without; +6.8 ± 4.4 nats).
  - riverValue: heads-up river with nothing to call, with hero's hand beating at least `guard` of the opponent's range
    (`rangeShare`), the river solver reads the answer to hero's bet without the floor; behind the range it is main's advice
    bit for bit (no bluff added; Mark keeps part 1). The turn part does the same in turnSolve's river subgames on the
    cards where hero's hand beats `guard` of the opponent's reach (`cfg.madeCallGuard`, `heroAhead`). turnLines gives each
    of the opponent's turn and river lines the read's own range for that line, ranks answers to hero's river bets inside
    the range that reached the river, carries the river solver's chips-in tilt into the turn solver's river and ranks the
    answers to hero's turn bets by draws as call ranges do; only the read's fixed share of the opponent is reshaped.
  - Logs (frozen captures, live budget, mix off; luck-corrected what came back minus the EV of Marwin's action):
    riverValue changes 13 of 885 river picks (12 value bets become checks), all 458 heads-up river decisions with nothing
    to call -1.89 -> -1.44bb, value bets with 0.7+ equity where the EV moved -8.11 -> -3.96; the turn part 60 of 701 turn
    picks, all 677 -2.61 -> -1.91. turnLines closes the turn solver's gap to the river solve (in-position check-backs
    -4.25 -> -0.52bb exactly, no card luck).
  - Simulator (rules set before the runs, live budget, the table's stacks, 22 cloud chunks a run). On v19r, the main
    check: riverValue -8.0 ± 2.5 bb/100 (-3.1 SE, 13,600 deals; heads-up -9.6 ± 3.5, 3-handed -5.4 ± 5.7, 4-handed
    -6.4 ± 5.0), so off; with the turn part -2.8 ± 4.0 (over riverValue alone +5.3 ± 3.9). On v18r: riverValue
    -2.5 ± 2.2 (-1.1 SE), with the turn part +2.3 ± 3.7, with turnLines +5.3 ± 4.8 (over riverValue alone +7.5 ± 4.7).
    turnLines alone lost earlier (v16r -2.7 ± 4.5, v17r -11.6 ± 9.5). The turn part and turnLines go on only with
    riverValue, so all three stay off.
  - Why riverValue lost (v19r, `TRUTHDUMP` with every bot's cards): its own spots -4.5 ± 1.3 bb/100 (value bets that
    became checks -3.6 ± 1.2, smaller -1.2 ± 0.5). The read does under-read folds to value bets (out of position with
    0.85+ equity read 0.25, done 0.43; riverValue 0.27), but the hands that call are stronger than either model (OOP
    0.7-0.85 called bets 25.2 ± 7.4bb under their EV), and out-of-position checks with 0.85+ equity come back 3.6 ± 0.9bb
    under their EV in both arms. So it swapped over-rated bets for over-rated checks, and the bets were still better. As
    with RAISED_FOLD: a better-predicted answer is not enough; check whether the play it switches to is over-rated too.
    A river fix has to move the folds, the callers' strength and the checks together.
  - Mark mode part 1 is riverValue for Mark alone. On v19r most of riverValue's loss was against f1, the regular fitted on
    his hands (own river spots -6.1 ± 2.6); re-checked there with f1 tagged as Mark (11 Dec), part 1 lost -4.5 ± 2.1
    bb/100 (-2.2 SE) and went off in v1.8.68 (Mark mode, part 1).
  - Files: /mnt/project-files/patio-solver/sims/2026-12-10-rivervalue-v19r/, 2026-12-10-rivervalue/,
    2026-12-10-rivervalue-turn/, 2026-12-10-turnlines/ (each RESULTS.md or CHUNKS.md; rivresp.js, rivtd2.js, firstdiff2.js),
    scripts/2026-12-10-turnriver/.

## A line in hand strength for river answers

- Tried and kept off (11 Dec): answers to hero's heads-up river value bets by a line in hand strength that rises with the
  bet in big blinds (v1.8.69, `RIVER_LINE` {on false, a 0.44, b 0.1, w 0.16, bb0 8, guard 0.5, turn true, own {tau 0.2,
  g0 -0.457, g1 0.168, max 60}}; `input.riverLine: true` turns it on, an object turns it on and replaces fields). Off, it
  is bit-identical to main (bench: all same).
  - What it does: facing hero's first river bet heads-up, with hero's hand beating `guard` of the opponent's range
    (`rangeShare`), a hand beating a share s of all hands on the board continues with sigmoid((s - T) / w), T = a + b x
    ln(bet in bb / bb0), in place of the read's cut and RIVER_MADE_CALL's floor (riverSolve's fixed strategy). Behind the
    range the advice is main's bit for bit (no bluff added). `turn` does the same in the turn solver's river subgames on
    the cards where hero is ahead (`lineAt`, heroAhead per card). Per player (`riverLineOwn`, `riverLineShift`): a log-odds
    offset u on the fold from the player's own answers against the group's fold by size (sigmoid(g0 + g1 ln(b / 8))),
    normal prior sd `tau`; T moves so the fold moves by u. The result carries `riverLine` {eq, u, n}; the hand log keeps it.
  - What went in either way (data only): the tracker keeps every player's first answer to hero's heads-up river bet with
    nothing to call before it (`tally.rvAns` {y 1 fold, b the bet in big blinds, t}, newest 60, out of decay, merged over
    linked ids by time; `addRvAns`). Stored hands fill it in once (`tagRvAns`, `db.raTagged`, both panels), so a re-check
    per player can score each friend's answers by size.
  - Why (this thread's ask: the turn and river EVs run high, Luck-corrected log results): friends folded 0.401 of hero's
    212 heads-up river bets where the read said 0.344, more the bigger the bet in big blinds (under 10bb read 0.378 / done
    0.320, 10-25bb 0.363 / 0.500, 25bb+ 0.271 / 0.456). Fold log-likelihood: the read with the floor -147.1, a size curve
    alone -141.7, the line -138.6. A per-player offset adds nothing out of sample yet (sd 0.2 / 0.4 / 1: -0.3 / -0.9 / -3.9
    nats), so the prior is tight.
  - Logs (frozen captures through the v1.8.69 tracker, each with the opponent's answers from earlier hands; live budget,
    mix off; luck-corrected what came back minus the EV of Marwin's action, bb a decision): river (593) -1.59 ± 0.97 ->
    -1.13 ± 0.97 (closer by +0.46 ± 0.11), where the EV moved (146) -3.75 -> -1.86, value bets with 0.7+ equity IP
    -2.88 -> +1.76 and OOP -7.25 -> -5.26, checks unchanged (OOP with 0.7+ equity -6.93); 37 picks change. Turn (892)
    -2.06 ± 0.81 -> -1.71 ± 0.81 (+0.34 ± 0.05), bets with 0.7+ equity IP -11.04 -> -9.27 and OOP -5.95 -> -4.96; 102 of
    925 picks change. So it closes a sixth to a third of the gap, all on the bet side.
  - Simulator (v19r with the table's stacks, live budget, 44 cloud chunks on fresh seeds; rules set before the runs: on
    only above +1 SE; turnLines on top only if that passed and turnLines added +1 SE; off if any same-reads river check
    became a bet with A's equity under 0.5): heads-up +0.4 ± 4.6 (9,000 deals), 3-handed +12.5 ± 9.8 (3,000), 4-handed
    +3.8 ± 9.7 (1,600); pooled +2.8 ± 3.9 (+0.7 SE; by hands +4.3 ± 4.1), so it stays off. turnLines on top -6.1 ± 4.5
    (-1.4 SE; its own turn spots -7.6 ± 3.6, mostly turn checks that became bets), off. Its own spots on the same reads
    +0.8 ± 1.1 bb/100 (514 hands). 9 same-reads river checks became bets with A's equity under 0.5: 5 thin value bets at
    0.492-0.498 where rangeShare said hero beats half the range (a next version should guard on both numbers), 4 at
    0.01-0.22 after earlier differing hands in their blocks (main's own solve on drifted reads).
  - Oracle on the bots (every river-solver option of 3,828 heads-up river decisions priced against the v19r bots' real
    policy and cards): +0.053 ± 0.046 bb a decision, 334 picks change; the thin value bets it adds +0.4 to +0.5, the strong
    hands about 0. riverValue scored -0.044 ± 0.031 there, its simulator loss.
  - Why no win (truth dumps): the line calibrates the strong bets (OOP with 0.85+ equity -12.6 -> -1.9bb under their EV,
    IP -4.0 -> -1.9), but the strong checks stay over-rated (OOP 0.85+ -3.5 / -3.3), and the bets it adds with 0.5-0.7
    equity OOP (362 -> 624) come back 3.8bb under theirs, so it swaps over-rated checks for slightly over-rated bets. The
    checks are over-rated for different reasons on the bots and at the table: the bots bet into hero's OOP river check as
    often as read, but their check-backs are stronger than the model's checking range (hero's share 0.85 read / 0.66 real
    at 0.5-0.7 equity, 0.99 / 0.91 at 0.7+); the friends bet into his strong checks more than read (0.70 against 0.50, n
    33) and those bets are stronger than the tree's betting range (-16.6 ± 8.2bb after their bet, n 23), while their
    check-backs are weaker than read (0.51 against 0.45, n 85). The check side is the next lead.
  - Files: /mnt/project-files/patio-solver/sims/2026-12-11-riverline/ (CHUNKS.md, RESULTS.md, pool.js, firstdiff.js,
    firstdiff2.js, rivtd2.js), sims/2026-12-11-evcal/oracle/, scripts/2026-12-11-evcal/ (README.md).

## Leads and stabs after calling

- Tried and kept off (11 Dec): leads and stabs after calling, in the heads-up turn solver (v1.8.75, `AFTER_CALL_TREE`
  {lead 0.35, stab 0.75, bluff 0.5, guard 0, shown false, mw true, own null}; off: `input.afterCallTree: true` turns it
  on, an object replaces fields; the arm tested is `{ guard: 0.45, shown: true, mw: false }`). Off, the advice is
  bit-identical to main.
  - What it does: in the turn solver's river subgames, after the opponent only called hero's turn bet (no bet or raise of
    theirs on the flop or turn), their first river action bets at `lead` x the odds of their river rate when they act
    first (hero in position) and at `stab` x after hero's river check, with `bluff` of the read's bluffs. Value only with
    `guard`: where hero's turn equity against their range (over every river card) is under it, the turn is solved without
    it (main's solve, bit for bit); `shown` puts the same guard on the equity the advice shows (the final pass solves again
    under it, `input.turnRedoMs`; `afterCallShown` in the result). `mw` false: heads-up only. `own` ({ tau, max }): a
    per-player log-odds offset on both odds from `tally.acRiv` (below), normal prior sd tau; `afterCallOwn` {u, n} in the
    result.
  - What went in either way (data only): the tracker keeps each player's first river action with nothing to call after
    only calling hero's turn bet heads-up (`tally.acRiv` { s 'l' lead / 'k' after hero's check, p the read's P(bet) then,
    y 1 bet }, newest 60, out of decay, merged over linked ids by time; `T.afterCallRole`) and their first answers to
    hero's heads-up turn bets (`tally.tnAns`, with hero's equity from the advice). Stored hands fill both in once
    (`tagAcRiv` / `db.acTagged`, `tagTnAns` / `db.tnTagged`, both panels), so a later re-check can score each friend.
  - Why (the turn and river EVs run high, Luck-corrected log results): on the turn oracle's in-position turn decisions
    with 0.7+ equity the solver's bets came back 2.84 ± 0.26bb further under their EV than its checks, and given a call
    its river was over-rated by 8.1bb; the tree's caller leads the river 0.48 of the time, the v19r bots 0.17, the
    friends 0.24. Logs (all to 11 Dec, heads-up, each chance against the read's P(bet) from earlier hands): leads after
    calling hero's turn bet 0.238 where the read says 0.458 (n 101, odds 0.35; halves 0.39 / 0.31; +9.5 nats in time
    order), bets after his river check 0.406 against 0.470 (n 64, odds 0.75; -0.5 nats out of sample). A per-player
    offset scored no better than the group's odds (sd 0.3 / 0.5 / 1: -0.1 / -0.3 / -1.5 nats; nobody had 15+ chances).
    After a checked-through turn the friends probe the river a little more than read (0.500 against 0.433, n 118,
    1.5 SE): not built.
  - Turn oracle (every option of v19r heads-up and 3-handed turn decisions priced against the bots' real policy and
    cards): the tested arm +0.0485 ± 0.0238bb a decision on fresh files (+2.04 SE, 3,106 decisions, 185 picks change, none
    adding a bet under 0.45 equity). Logs: 62 of 925 heads-up turn picks change; what came back minus the EV of Marwin's
    action closer by +0.11 ± 0.02bb a decision, all of it in position.
  - Simulator (v19r with the table's stacks, live budget, 44 cloud chunks on fresh seeds; rule set before the runs: on
    only if the same-reads run pools above +2 SE with no same-reads turn or river check that became a bet with A's equity
    under 0.45, and the classic run is not below -1 SE). Same reads (`--fork`, 8 rollouts): heads-up +2.6 ± 0.9 (9,000
    deals), 3-handed +3.8 ± 1.7 (3,000), 4-handed +3.0 ± 1.7 (1,600); pooled +2.9 ± 0.7 (+4.0 SE), no weak bet added:
    passed. Classic: heads-up -5.6 ± 3.7, 3-handed -14.1 ± 7.6, 4-handed +9.1 ± 7.5; pooled -4.5 ± 3.0 (-1.5 SE; by
    hands -5.1 ± 3.2): failed, so it is off (Marwin, 12 Dec: merged off).
    - The forked hands (955 of 33,400, every one a turn decision opening the betting): bet -> check +1.6 ± 0.5 bb/100
      (416), check -> bet +1.0 ± 0.5 (278), bigger +0.4 ± 0.3 (208); by A's equity 0.7+ +1.7 ± 0.5.
    - The classic loss is mostly hands played after the reads parted, and B's reads were no worse (truth.js on its
      heads-up dumps: real minus read equity within 0.002 of A's on every street). But at the first changed hand of each
      classic block, where the reads are exactly the same, it came out -1.38 ± 1.13bb a hand against the fork's
      +1.06 ± 0.26 (2.1 SE, picked after looking). Watch: check `--fork` on a change known to be neutral before a rule
      rests on it alone.
    - A per-player version against the group's odds (same reads, 8 of 9 chunks): +0.8 ± 0.4, moot.
  - Files: /mnt/project-files/patio-solver/sims/2026-12-11-aftercall/ (RESULTS.md, CHUNKS.md, acf-firstdiff.js,
    pool-run.js, logs/, leads/), sims/2026-12-11-turnoracle/.

## Ideas judged on the oracle

- Tried and kept off (11 Dec), each judged on the turn or river oracle (a screen set, then fresh files above +1 SE, then
  the simulator), all in v1.8.75, off and bit-identical to main:
  - `RIVER_CHECK_LINE` (`input.riverCheckLine`): the opponent's bet after hero's out-of-position river check by a line in
    hand strength at the read's rate. It passed its rule (+0.044 ± 0.011 over 23,986 decisions) on an oracle that priced
    hero's reply to the bot's bet with the root tree's reply; his real advice values strong out-of-position checks
    2.5-3.9bb lower, which was the whole gain (corrected +0.001 ± 0.011). Since then the oracle prices later replies with
    his real advice. Files: sims/2026-12-11-checkline/ (RESULTS.md).
  - `RIVER_LINE.oop` (`input.riverLine: { oop: true }`): RIVER_LINE out of position only. Oracle with real replies
    -0.006 ± 0.014 (-0.45 SE, 11,054 decisions); its classic A/B +5.6 ± 2.8 was drift (own spots +1.1 ± 0.7). Main's
    river picks are close to the best fixed choice against the bots in every position and equity cell. Files:
    sims/2026-12-11-lineoop/ (RESULTS.md).
  - `EQ_FOLD` (`input.eqFold`): heads-up answers to hero's bets after the flop moved by his share against their range
    (logs: the friends call his weak bets more than read). Linear arms +0.0 to +1.0 SE on the screen; the strong side on
    the turn alone +2.27 SE on the screen, +0.30 SE on the fresh files. Files: sims/2026-12-11-eqfold/, eqsim/, eqown/,
    turnconfirm/.
  - `TURN_RAISE` (`input.turnRaise`, per player from tally.tnAns): the opponent's raise of hero's turn bet at a lower
    rate. Screen +1.6 to +2.0 SE, every arm adding bets under 0.45 but the guarded one (+1.78 SE); out of position only on
    the fresh files +0.31 SE. Files: sims/2026-12-11-turnraise/.
  - `TURN_LINES.band` (`input.turnLines: { band: [0.5, 0.7], bandOop: true }`): turnLines only out of position with
    0.5-0.7 equity. Fresh files +0.0039 ± 0.0281 (+0.14 SE): it fixes the over-rated check-backs (the check-back branch's
    real minus model -2.47 -> -0.39bb), but the bets it turns into checks lose what the new small bets win. Files:
    sims/2026-12-11-turnband/.
  - `AFTER_CALL_PLAN` (`input.afterCallPlan`, the lookahead's version of AFTER_CALL_TREE, turn 0.47, river 0.35): flop
    oracle +0.0052 ± 0.0294 (+0.18 SE, 3,512 decisions) with 16 bets added under 0.45. Files: sims/2026-12-11-aftercallplan/.

## Bets after hero's river check in the tree

- Tried and dropped (10 Nov): bets after hero's river check in the river solver's tree (v1.8.40, `CHECK_BET_TILT.tree`,
  off: `input.checkBetTilt: { tree: true }` turns it on). Audit 10 Nov (finding 6): hero's heads-up river checks first to
  act came back 1.6 ± 1.2bb below their EV (n 61), check-calls 13.1 ± 3.4 (n 9): the tree's opponent bets the read's
  range after hero's check, while the read tilts that bet stronger once hero faces it (CHECK_BET_TILT). On, the
  opponent's bluffs after hero's check are scaled by `checkBetBluffs(tau, vr)` at their own check-bet tilt (x0.29 at 0.3
  and a 0.6 value share), the betting range tilted as buildRange tilts it. Log replay (frozen captures, 129 heads-up
  first-to-act river spots, chips tilt on in both): 20 picks change, mostly thin bets becoming checks; on shown cards
  about even (scripts/2026-11-10-session/out/treecmp7.txt). Simulator, v12r regulars, live budget, 1,000 deals each, on
  vs off (rule set before the runs: on if all four pooled are above +1 SE): `xp:riverxb` heads-up +4.0 ± 15.9 (seed
  11011; the changed spots +12.0 ± 7.3, 34 hands), `xp:riverxb` + friends 3-handed -32.3 ± 19.8 (11012; the spot
  -4.4 ± 5.5, the rest drift), plain heads-up +6.4 ± 25.7 (11013; the spot -1.9 ± 3.6, 20 hands); with three of four in,
  pooled about -7 ± 11, so it stays off (the 4-handed run, seed 11014, was still running). Files: sims/2026-11-10-cbtree/.

## Draws in answers to bets

- Draw-weighted answers to hero's flop and turn bets (`RESP_DRAW` = DRAW_CALL 2, off: `input.respDraw: true` turns it
  on, a number sets the weight): the Monte Carlo's continue decision (qCont), the lookahead's current-street callers
  (`xs.resp` in drawPlan, survivors' LINE_CALL cut on ctx.street) and the turn and flop solvers' fixed strategies facing
  hero's bet (`qTurnR`, `qFlopR`) rank hands by hs + 2 x pot (`respScore`) instead of ehs (hs + pot), as buildRange's
  call ranges already do. Logs (reads from earlier hands, ranges rebuilt at every flop and turn bet, 958 first answers;
  scripts/2026-11-05-river-bluffs/ capture-street.js, ranges-street2.js, fit-draw2.js): friends float with flush draws,
  gutshots, overcards and backdoors that ehs ranks at the bottom (6 of 27 shown heads-up callers of hero's flop bets sat
  below the read's cut). Log-likelihood, ehs -> weight 2: hero's heads-up flop bets (n 62) -59.0 -> -52.3, turn (49)
  -37.3 -> -31.7, hero's multiway flop bets (69) -36.7 -> -40.4, friends' bets to each other flop -87.5 -> -81.7 (HU,
  102) and -161.2 -> -154.2 (MW, 241), turn -87.7 -> -73.8 (121) and -98.8 -> -90.6 (142); weights 3-4 fit about the
  same. A softer edge (w 0.1-0.24 instead of 0.04) fits much better still on every set but hero's multiway flops, which
  says the answer model is noisy, not that the read's fold level is off. Log replay (live budget, with riverMadeCall):
  25 of 243 flop decisions change (medium hands check or bet smaller, a few semi-bluffs grow), 6 of 155 turn decisions
  (near ties). Off is identical to before (80 flop and turn decisions checked). Simulator, v9 bots, on vs off, 1,000
  deals each: live 4-handed -41.7 ± 22.6, 5-handed +16.9 ± 25.3, 6-handed +3.0 ± 15.7 (pooled -6 ± 12), phone
  4-handed +24.2 ± 25.0. No win, so it stays off. The bots keep strong draws (drawCall) but fold weak made hands by a
  fixed strength line, so they are only partly like the friends' floats. Files:
  /mnt/project-files/patio-solver/sims/2026-11-05-respdraw/. Re-run on the v12 bots (5 Nov, 4-handed, live, 1,000
  deals each): all friends +19.2 ± 25.0, regulars (v12r) +8.6 ± 21.6 (pooled about +13 ± 16), so it stays off. Files for
  all three re-runs: /mnt/project-files/patio-solver/sims/2026-11-05-v12opts/.
