# Engine switches

One line per behavioural switch in `createAnalysis`'s input (src/engine.js), so a review can see what is on, what each
was decided on, and what would change the decision. Budget and size knobs (iterations, samples, time limits, bet menus)
are left out. CLAUDE.md has the full story for each (search its name). Written 11 Nov 2026 (v1.8.41; mwBetFold off in v1.8.42; coldRaise and raisedRR in v1.8.44; betRecent in v1.8.45; shortRaise and pfRecent in v1.8.48; pfReraiserRead and allinTieLeft in v1.8.49; pfReraiserTree off in v1.8.50; mwBetSlope in v1.8.52; tiltFit in v1.8.54; riverAllinRaise in v1.8.55; markMode in v1.8.56; markMode.riverAnswer in v1.8.57; markMode.checkedTo in v1.8.58; its guard and markMode.riverBets in v1.8.59; both on in v1.8.61; allinTieRisk in v1.8.62; mwBetSlope.chip in v1.8.64, off; callWidth (off) and raiseLink in v1.8.65; sidePotHU, mcMadeCall and mcRiverCap in v1.8.66; riverValue and turnLines, off, in v1.8.67). Update a row
when its switch changes.

Columns:
- **default**: what the extension plays.
- **decided on**: the evidence it went in or stayed out on, with "logs" for hand-log evidence and "sim" for the
  simulator (live budget, B - A bb/100, pooled ± SE, unless noted).
- **would change it**: what the notes say to watch for.

Merge bar (5 Nov): a sim win, or clear log evidence with no real loss in the sim when the bots lack the habit.

## Preflop

| switch | default | since | decided on | would change it |
| --- | --- | --- | --- | --- |
| `preflopSolver` | on | | sim multiway +39 ± 18 (2,000 deals); heads-up about neutral (+2 ± 10) | |
| `preflopMultiway` | on | | sim (with the solver, above); refit bots +31 ± 18 | |
| `pfFlopEdge` | 0.06 | v1.8.13 | TD audit 4 Nov (opens +4.7 ± 1.2bb, n 86); sim 12 runs about +44 ± 7 | the flop-edge ledger (audit 10 Nov: added hands won about nothing at the table; 84 of 200 hands) |
| `pfFlopEdgeMw` | 0.10 | v1.8.32 | TD multiway raises +3.18 ± 0.96bb; sim 0.10 vs 0.06 about +45 ± 16. 0.14 (v1.8.36-38) pooled +10 ± 11 over eight runs, so back to 0.10 | measured flop values at the leaves (audit finding 8) |
| `pfFlopEdgeAggr`, `pfFlopEdgeAggrHU` | unset | sim only | raise-or-fold edge: about -8 ± 18 | |
| `pendingTilt` | on at 3+ handed, off heads-up (`pfHeadsUp`) | | off at 3+ handed: -9 ± 17 (6 Nov), -27 ± 15 (8 Nov); with pfLimpCurve on v14r -17 ± 15 (11 Nov). Off fits the logs better (10.8 nats, 240 raises) | |
| `pfLimpCurve` | off at 3+ handed, on heads-up (`pfHeadsUp`) | v1.8.24 (off v1.8.26) | logs: limpers' folds by raise size, -222.5 to -180.1; sim five runs +8.2 ± 9.8, 4-handed about -13 ± 15; with pendingTilt off on v14r -17 ± 15 (11 Nov) | |
| `pfHeadsUp` | on | v1.8.35 | logs two-player tables: -176.1 to -139.1 (n 229); sim about +1 ± 16 (bots don't have Mark's habit); on v15r, whose bots do, +28 ± 13 (11 Nov) | |
| `callWidth` (a preflop call's range by what was called: a small-blind complete at the player's own share of small blinds played, a call of a raise to 8bb+ at callBig, in place of VPIP) | off | v1.8.65 | shows (1,094 showdowns, each from earlier hands): +24.1 ± 8.9 nats, both halves up (completes +16.0 ± 7.0, n 165; 8bb+ calls +8.2 ± 5.4, n 86); per-player trap shares lost out of sample. Log replay: 150 of 1,305 picks change; results follow its EV changes for 8bb+ calls (slope 1.9 ± 0.9), not for completes (-1.8 ± 2.9). Sim (v18r, table stacks, rule: off below -1 SE): -7.3 ± 5.2 (-1.4 SE, 5,400 deals; 3-handed -24.0 ± 12.5, 4-handed -20.6 ± 13.5), on bots that have the habit | the 8bb+ half alone; limped flops with 3+ players (results against its EV changes, -10.4 ± 4.4); cold calls of smaller raises (0.8 VPIP, +4.4 nats in sample) |
| `vsOpenSplit` | off | v1.8.20 | reads-bench vs-open 0.932 to 0.923; sim neutral (+1.0 ± 2.3; v12 +8 ± 15) | more friends facing 8bb+ opens |
| `pfBigRaise` | on (heads-up only, `pfRaiseHUOnly`, up to `pfRaiseCapBB` 30) | v1.8.6 | sim +5.1 ± 3.9 heads-up; the multiway part isn't trusted | |
| `pfShoveBB` | 25 | | 40 lost: -41.8 ± 6.0 (whole table at 30bb) | |
| `bigCliff` (`bigCliffFloor` 0.25) | on | v1.8.3 | logs (96 spots: continues 67-72% to 35bb, 9% above); sim about +22 ± 10 | |
| `pfRaisedRead` | on (to 30bb, `pfRaisedReadBB`) | v1.8.4 | logs (raisers facing a re-raise fold 16%, n 45); sim with the cliff about +39 ± 8 | `pfRaisedReadBB` 45: neutral (+8.1 ± 9.6), off |
| `pfReraiserRead` (a raiser whose own raise was a re-raise keeps the read above 30bb too) | on | v1.8.49 | logs to 27 Nov: re-raisers facing 30bb+ fold 1 of 10 (openers 45bb+ 8 of 12), at hero's 13 big re-raises predicted folds 4.7 -> 1.1 (1 done); sim (no-loss rule): rrStick bots -17.1 ± 19.4, plain v16r +23.1 ± 26.2 (sims/2026-11-27-rrread) | tried: the read for real re-raisers only, not inside the tree, in since v1.8.50 (`pfReraiserTree`) |
| `pfReraiserTree` (true: in-tree re-raises read as re-raisers too, the v1.8.49 rule; off: only a re-raise made at the table) | off | v1.8.50 | sim (rule set before the runs: rrStick tables above +1 SE, plain not below -1 SE): rrStick +15.9 ± 15.6 (1.02 SE), plain v16r +61.5 ± 24.5 (sims/2026-11-27-rrtree); logs: every real re-raiser spot keeps v1.8.49's pick, 47 near-tie picks go back to v1.8.48's | more rrStick runs pooling under +1 SE (the gain sat in turn and flop drift, not the preflop spots it was aimed at) |
| `bigRaiseRange` | on | v1.8.15 | logs: 5 shown 30bb+ raises with chips behind; sim can't judge | more shown huge raises |
| `pfCommitCall`, `pfCommitRamp` | on | v1.8.15-18 | logs: players a third in called 3 of 3 | |
| `shoveRange` | on | v1.8.17 | logs: 5 shown all-in re-raises, +1.8 nats | |
| `deepShove` (`low` 20) | on, per player | v1.8.27 (low v1.8.30) | logs: Mark's 7 shown deep jams all top 14%; sim with a tight shover about +28 ± 6, plain regulars -3.3 ± 2.3 | |
| `allinTie` | 1bb | v1.8.25 | Marwin's ask; sim +11.7 ± 3.0 | |
| `allinTieRisk` (for `allinTie`, an all-in risking under the margin keeps its pick) | on | v1.8.62 | logs: all 9 such swaps to 10 Dec gave up 1.86bb by the EVs (10 Dec #62 folded the last chip, +0.45bb to call); sim: identical at normal depths, heads-up 1.5bb +12.3 ± 0.9 (sims/2026-12-10-night) | |
| `allinTieLeft` (for `allinTie`, a call or raise leaving under a quarter of the pot behind counts as all-in) | 0.25 | v1.8.49 | logs: 27 Nov #66 (a 4-bet leaving 28 into 302) and #68 (a call leaving 4 into 72); 3 of 2,095 preflop and 8 of 2,575 postflop picks change, all toward the all-in; sim (no-loss rule): +0.7 ± 8.3 (sims/2026-11-27-rrread) | |
| `pfCommit` | off | v1.8.10 | sim -24.5 ± 14.2 and -18.8 ± 18.0 | |
| `pfImplied` | unset | sim only | 0.5: -55.3 ± 18.0 | |

## After the flop: reads of ranges

| switch | default | since | decided on | would change it |
| --- | --- | --- | --- | --- |
| `tiltFit` (a player's learned passive and betting-line tilts pulled to the group's centre 8x harder) | on (`TILT_FIT` scale 8: k 240, kUp 800) | v1.8.54 | shows (2,038, each from earlier shows, at the learned plus chips tilt): passive +4.0 ± 4.2, betting +10.2 ± 3.2 nats over the old fit, both halves and every regular up; the old fit flipped 8 Dec #123's 49bb river bet on 0.06 nats; sim no-loss (rule: not below -1 SE) -5.2 ± 12.3 over 3,800 deals (sims/2026-12-08-tiltfit) | plain 300-warm-up tables pooled -19.3 ± 15.0 (1,200 warm-up +33.2 ± 26.6): a loss where reads are young; players whose shows lean one way steadily |
| `chipTilt` | on, per player (`CHIP_TILT` slope 0.14) | v1.8.40 | shows: +20.2 nats over the narrow tilts (778); sim no-loss, about +12 ± 11; at 60bb and 300bb about +6 ± 9 | shown hands in big pots; replaces the three below |
| `heroPotTilt` | replaced by chipTilt | v1.8.9 (per player v1.8.32) | logs: shows in hero's pots at 0.74 (n 23); sim -4 ± 5 on bots that don't trap | only with `chipTilt: false` |
| `overbetTilt` | replaced by chipTilt | v1.8.14 | logs: 9 shown 3x+ river bets at 0.68 | only with `chipTilt: false` |
| `riverRaiseTilt` | replaced by chipTilt | v1.8.19 (per player v1.8.32) | logs: 21 shown river raises at 0.64-0.69 | only with `chipTilt: false` |
| `checkBetTilt` | on, per player, showdowns only, 0.3 | v1.8.28 (v1.8.36) | logs: hero's heads-up river check-calls won 0 of 11; sim no-loss, about +2.7 ± 3.5 | `tree` (off): -7 ± 11 |
| `afterCall` | on | v1.8.7 | shows: turn leads after a call x2.07 to x3.30; sim +8.1 ± 6.4 | more shown leads; phone budget not run |
| `bigBetMedium` | on | v1.8.2 | shows: pot-size bets x1.08 to x1.26; sim about +7 ± 6 | |
| `flopBigRaise` | off | | shows after big flop raises fit worse | more shown big raises |
| `raiseCallLine`, `reraiseLines`, `checkersFace` | on | v1.8.10 | logs (2 Nov); sim 13 runs about -0.8 ± 3.4 | |
| `initiative` | off | | logs: check-or-bet log-loss better out of sample; sim six runs about +1 ± 9 | |

## After the flop: answers to bets

| switch | default | since | decided on | would change it |
| --- | --- | --- | --- | --- |
| `storyCentre` | 0.05 (heads-up) | v1.8.34 | logs: -295.5 to -290.4 (465 answers); sim no-loss, about -7 ± 9 | |
| `mwBetFold` | off (was odds x2, per player; replaced by mwBetSlope) | v1.8.28 (v1.8.29); off since v1.8.42 | on: logs to 5 Nov, everyone-folds at 40%+ pot 0.28 to 0.47 predicted, 0.47 done (n 34). Off: the 28 such bets after the merge (6-11 Nov) folded 0.21, read 0.38 on, 0.20 off (-17.1 against -15.0); sim on v15r, off vs on, about -0.2 ± 13.8 | friends folding to your big multiway bets as often as before 6 Nov |
| `mwBetSlope` (first answers to hero's opening bets into 2+ players fold more by size, more into 3+, per player) | on (slope 0.35, slope3 0.61, from 40% of the pot) | v1.8.52 | logs: 265 bets to 2 Dec, read on target under 40%, gap grows with size and into 3+ players (everyone folded to pot-size+ bets into 3+ 7 of 8, read 0.19); in order +5.6 nats over main; sim on bots given the habit (cutFirstK) +27.8 ± 16.3, plain v16r -18.6 ± 23.4 | friends calling your big bets into 3+ players (the per-player multiplier follows each one's answers); the refit on every hand to 10 Dec (0.33 / 0.33) lost on v18r, -7.3 ± 4.9 |
| `mwBetSlope.chip` (MW_BET_SLOPE's shift only for bets big in chips: none at 5bb, all from 25bb, per player) | off (null) | v1.8.64 (the tracker records the bet in big blinds on each first answer) | logs: the friends' extra folds come with bets big in chips (85%+ into 3+: 0.64 / 0.91 / 1.00 under 8 / 8-25 / 25+bb); since 3 Dec +1.79 nats against the shipped -1.62; sim on v17r habit bots with that habit +0.2 ± 8.2, plain v17r -18.7 ± 9.7 (its own spots into two players lose) | friends still calling small big-fraction stabs while folding big ones, on enough answers with the bet in big blinds to judge each friend |
| `raiseLink` (a player's raise read after the flop starts from their preflop aggression: the raise prior moves by 0.3 x their PFR offset) | on (0.3) | v1.8.65 | reads: 5,619 friends' answers to bets after the flop, each from earlier hands, +9.9 ± 3.0 nats (both halves up; passive players with few answers gain). Log replay: 57 of 4,197 picks change, near ties. Sim (v18r, table stacks, rule: on unless below -1 SE): +3.3 ± 5.4 (+0.6 SE, 5,400 deals; no warm-up table +13.3 ± 16.8), no loss, on for the reads | 4 new flop and turn bets with under 0.3 equity into passive players in the replay (watch weak stabs) |
| `riverMadeCall` (`turnMadeCall`, `planMadeCall`) | 0.55 | v1.8.19 | logs: hero's heads-up river bets -21.8 to -13.5 (n 30); sim on bots with the habit +31 ± 13 | |
| `mcMadeCall` (`riverMadeCall`'s floor on hero's river bets where the Monte Carlo decides: side pots, stacks the multiway river solver can't play, 6+ opponents) | on | v1.8.66 | logs: fits the answers to hero's river bets as well as the read (first multiway answers -31.8 against -33.0, n 40); #114's 22bb side-pot bluff becomes a check. Sim with sidePotHU (v18r, table stacks, rule set before): short-seat tables +5.5 ± 2.4, table stacks +1.2 ± 2.5; river bets that become checks +1.4 ± 0.5 bb/100 | river value bets into made hands coming back short |
| `riverValue` (heads-up river with nothing to call and hero's hand beating `guard` 0.5 of the range: the answer to hero's bet without riverMadeCall's floor; behind the range main's advice; `{ turn: true }` does the same in the turn solver's river subgames on the cards where hero is ahead) | off | v1.8.67 | logs: his heads-up value bets folded 0.44, read 0.32 with the floor, 0.40 without (+6.8 ± 4.4 nats, n 144); luck-corrected, value bets with 0.7+ equity come back closer to its EV (-8.11 -> -3.96bb). Sim (rules set before the runs, table stacks): v19r -8.0 ± 2.5 (-3.1 SE, 13,600 deals; its own spots -4.5 ± 1.3, value bets that became checks), v18r -2.5 ± 2.2 (-1.1 SE); the turn part over it +5.3 ± 3.9 (v19r) and +5.0 ± 3.5 (v18r), only with it. The bots' callers are stronger than read and strong checks are over-rated too, so its checks were worse than the bets | a river change that also moves the callers' strength and the check's value |
| `mcRiverCap` (where mcMadeCall applies, hero's bets stop at the pot) | on | v1.8.66 | sim: off (1.5x pot and shoves kept) +0.1 ± 0.3, 10 of 10,800 hands differ | |
| `checkLine` | on | #47 | logs: face log-loss 0.895 to 0.877; sim neutral | |
| `aggroFold` | 'unacted' | | sim +9.9 ± 17.7 against 'all' | |
| `overcallFold` | 1.3 | v1.7.7 | logs (37 spots); sim +16.6 ± 9.9 | |
| `sidePotHU` (after the flop all-in players don't answer bets: the one player left who can act answers heads-up, story recentred, no MW_BET_SLOPE; MW_BET_SLOPE counts only players who can act) | on | v1.8.66 | logs: side pots (n 25) folded 0.440, heads-up read 0.473 (-14.7), multiway x1.3 0.526 (-16.0). Sim with mcMadeCall (above): side-pot flop bets that get bigger +0.7 ± 0.4 bb/100; adds river value bets (share against the players who can act 0.60-0.84), no bluffs | thin side-pot value bets coming back short (13 of 22 ahead in the sim against 0.75 read) |
| `commitFold` (`commitHUOnly`) | on, heads-up only | v1.8.10 | logs (750 decisions); sim heads-up-only 33 runs +5.2 ± 3.0 | |
| `nearAllIn` | 0.9 | v1.8.10 | sim five runs +1.0 ± 2.7 | |
| `reraiseRaiserFold` | 0.25 | v1.8.10 | logs: 0 of 9 folded; sim nine runs -1.6 ± 2.3 | |
| `reraiseModel` (`reraiseAgg` 2x) | on | v1.7.3 | sim about +28 ± 16 (4-handed), +14 ± 23 heads-up | |
| `raisedRR` (bettor re-raises hero's raise at 0.7x, per player; replaces reraiseAgg's 2x) | on | v1.8.44 | logs: re-raised 5 of 76 of hero's raises where the solver said 0.205, bettors re-raised 15 of 203 against 25.2 read; sim with coldRaise about -1 ± 11 (four runs) | bettors re-raising hero's raises more than read again |
| `coldRaise` (players facing a bet and hero's raise fold odds x2, re-raise x0.25, per player) | on | v1.8.44 | logs: 0.70 folded against 0.54 read (n 117, both halves agree), 0 of 117 re-raised; at hero's raises 0.83 vs 0.59 (n 41); sim with raisedRR about -1 ± 11 | cold players calling hero's raises as read |
| `betRecent` (a player's bet rate when they can open the betting after the flop moves with their newest 60 such chances, per player) | off | v1.8.45 | logs: +25.1 nats over 3,649 chances (every period better), held out on 24 Nov 13:03-13:51 +3.2 over 188 and 15:10-15:42 +2.9 over 106; sim: v16r regulars +0.4 ± 10.7 (five runs), `xp:switch` -27.2 ± 14.9 (three), `xp:switchbet` (betting-only drift every 100 hands) -14.1 ± 13.2 (four, the loss in the first half of each phase) | no loss against betting-only drift on a slower period, nearer the friends' session-long drift |
| `raiseAggFold` | 0.55 | v1.7.4 | logs: raised bettors folded 6 of 19; sim +22.6 ± 20.6 4-handed | |
| `pfRecent` (a player's preflop raise and fold rates move with their newest 60 hands, per player) | off | v1.8.48 | logs: +31.1 nats over 5,281 hands (26 Nov: Mark raised 0.36 against a read of 0.20); sim: v16r regulars -3.1 ± 13.8, preflop switchers (`xp:switchpf`) -7.5 ± 18.5, all -4.7 ± 11.0 (needed +1 SE) | a sim win, or the friends' preflop drift costing chips in the logs |
| `raisePrice` | on | v1.8.13 | the 4 Nov QQ spot (a 1-chip all-in read as a full raise); 2 of 1,017 decisions change | |
| `shortRaise` (the Monte Carlo's answers to a raise that costs a player under a quarter of the pot: no more folds than to a bet of that price, always a call under 2%) | on | v1.8.48 | logs: 26 Nov #145 (a 2-chip all-in read +17 over the call) and #140; 3 of 52 short spots change; sim: no loss, +0.5 ± 0.5 over 4,200 deals (only short-stacked tables differ, +2.7 ± 2.6) | |
| `riverAllinRaise` (the river solver reads an all-in raise over hero's bet at the raise rate; false: the call and the all-in each got the whole continuing range, so half of every continuing hand shoved) | on | v1.8.55 | logs: raises over hero's heads-up river bets read 0.205, came 0.110, with it 0.114 (Mark, n 118); 0.197 / 0.131 / 0.138 for the others (n 84); 52 of 830 river picks change, 23 in kind; sim (no-loss rule set before the runs, sims/2026-12-08-riverallin): +4.3 ± 5.2 over 6,000 deals (-0.6 ± 4.0 with tiltFit in both arms), no loss and no win of its own (its own spots +2.6 ± 2.7; on the bots the same bets' EVs 24.2bb too high without it, 16.1bb with it) | the bets it turns into checks winning at the table (so far -29.5bb against a check-down into Mark, +82.2bb into the others); friends' all-in raises over hero's river bets coming more often than their other raises |
| `riverRaiseFold` | off | | sim about neutral; changes no logged decision | |
| `respDraw` | off | | logs fit better; sim pooled -6 ± 12 (v9), +13 ± 16 (v12) | |
| `mwRaiseEq` | unset | sim only | three runs about neutral | |

## Solvers and lookahead

| switch | default | since | decided on |
| --- | --- | --- | --- |
| `riverSolver` | on | | |
| `turnSolver` | computer only | | sim heads-up neutral at the live budget (+3 ± 11) |
| `turnLines` (heads-up turn solver: each of the opponent's turn and river lines gets the read's own range, answers to hero's river bets ranked inside the range that reached the river, the river solver's chips-in tilt carried in, answers to hero's turn bets ranked by draws) | off | v1.8.67 | logs: closes the turn solver's gap to the river solve (in-position check-backs -4.25 -> -0.52bb, no card luck). Sim alone: v16r -2.7 ± 4.5, v17r -11.6 ± 9.5; with riverValue on v18r +5.3 ± 4.8, over riverValue alone +7.5 ± 4.7, only with it |
| `flopSolver` | off | | sim 4-handed -39.4 ± 16.7; heads-up +1.0 ± 28.8 |
| `lookahead`, `lookaheadChecked` | on | lookaheadChecked v1.7.9 | lines by what each player did (v1.7.0) +27 ± 15 4-handed; checked lines about +9 ± 10 |
| `blueprint` | off | | sim 3-handed -9.6 ± 18.9, 4-handed -25.5 ± 13.7 |

## Per player

| switch | default | since | decided on | would change it |
| --- | --- | --- | --- | --- |
| `markMode` (Mark mode: settings for Mark alone, on when an opponent's read is tagged as his, `opponents[].profile` 'mark'; an object switches parts on or off, false ignores the tag) | on, with part 1 (`riverAnswer`) since v1.8.57 and parts 2 and 3 (`checkedTo`, `riverBets`) since v1.8.61; with every part off the advice is identical | v1.8.56 | Marwin, 9 Dec: a profile custom to Mark, on for his account and any account linked to it; each part goes in on its own sim win, or on his logged hands where the simulator can't judge it, with Marwin's OK | each part's own evidence (CLAUDE.md, Mark mode) |
| `markMode.riverAnswer` (Mark mode part 1: his answers to hero's heads-up river bets without RIVER_MADE_CALL's floor, under the no-bluff guard `MARK_RIVER.guard` 0.5) | on | v1.8.57 | logs: his 118 heads-up river bets -84.9 -> -80.6 nats (1-8 Dec -27.0 -> -21.5, 25bb+ -23.0 -> -18.5); 7 of 242 logged picks change, none adds a bet, and in 4 of them he held the better hand. Sim (rule set before the runs): Mark-bot tables +7.2 ± 5.5 (+1.3 SE), plain v16r -10.2 ± 11.1 (-0.9 SE); a pass by a hair, the part's own spots -2.2 ± 4.4 and -0.9 ± 5.7, so no real loss and no win of its own | his calls of big river bets with medium hands coming back (the floor fitted him to 11 Nov); a bigger simulator sample on its own spots |
| `markMode.checkedTo` (Mark mode part 2: with hero first to act against him alone after the flop and a made hand ahead of his range (`MARK_CHECKED.guard` 0.5, v1.8.59), his bet rate after hero's check is his own count on that street, `tally.chkTo`, with `MARK_CHECKED.k` 10 chances at the read's rate behind it; only when lower than the read's, so it adds value bets and no bluffs) | on since v1.8.61 (Marwin's OK, 9 Dec; first simulator run just short of its bar, the value-only version's run passed it); `{ checkedTo: false }` turns it off | v1.8.58, guard v1.8.59, on v1.8.61 | logs: on the flop and turn since 21 Nov he bet 17 of 78 after Marwin's check, read 0.41; in time order +4.7 ± 2.2 nats over 242 chances; with the guard 30 of 632 logged first-to-act picks change, 27 checks become bets, all with 0.56+ equity. Sim, first run (no guard; rule set before the runs: Mark-bot tables above +1 SE, plain not below -1 SE): Mark bot +5.4 ± 5.8 (+0.9 SE, 12,400 deals), plain +6.6 ± 7.7; its own spots +4.3 ± 4.7, checks that become bets +7.9 ± 3.9, all of the gain at 0.7+ equity. Second run (value-only, same rule, these chunks alone): Mark bot +6.8 ± 4.1 (+1.7 SE, 24,800 deals), plain +6.3 ± 4.0 (+1.6 SE, 5,200), so it passed; its own spots +3.3 ± 2.8 (flop +5.5 ± 2.1, turn -1.9 ± 1.7), no bet added under 0.3 equity | his bets after hero's check coming back up (the count follows, one way only); the turn, where the two runs disagree |
| `markMode.riverBets` (Mark mode part 3: facing his river first bet heads-up with 15bb+ of his chips in, the weak hands of his betting range, beating under 0.4 of all hands, are scaled so their share is his own, from his shown river first bets, `tally.rvBets`, with `MARK_RIVER_BETS.k` 10 shows at the read's share behind them; only when lower than the read's, under part 1's no-bluff guard, and folds only since v1.8.60, `MARK_RIVER_BETS.folds`: where main's solve raises, the advice is main's unless the reweighted solve folds half the time or more) | on since v1.8.61 on the log evidence (Marwin's OK, 9 Dec; no win in its simulator run, on a bot that can't judge its folds); `{ riverBets: false }` turns it off | v1.8.59, folds only v1.8.60, on v1.8.61 | logs: at a showdown his river first bets with 15bb+ in were weak hands 2 of 74 times, read 0.16 (z -3.2; under 15bb in on target, everyone else on target); in time order +5.1 ± 1.9 nats on his showdowns; folds only changes 7 of 108 logged picks facing his river bet, all calls that become folds (6 shown, Marwin behind in all 6, +69.5bb). Sim (v1.8.59, 21,500 deals): Mark bot 2 tables -1.2 ± 3.2 (-0.4 SE), tables without the habit +3.8 ± 3.0; own spots: call -> fold -2.2 ± 3.6bb a hand (174), raise -> call -12.7 ± 2.4 (49, dropped by folds only), raise -> fold +39.9 ± 10.0 (11). Bot 2 has his weak share but pays bluff-catchers off (they won 0.408 there, 0 of 10 against Mark), so the run can't judge the folds (sims/2026-12-09-markbets/) | bluff-catchers it folds turning out to have been ahead (off again); a Mark bot whose big river bets are value top to bottom, for a fair simulator test; his shown big river bets turning up weak again (the count follows, one way only) |

## Not built

- A "facing hero" level in the read's fold fits (audit finding 3, 11 Nov): no better out of sample.
  /mnt/project-files/patio-solver/scripts/2026-11-11-facehero/.
- Mark-only settings of the rows above (Mark mode part 7, 9 Dec): every row that can touch a heads-up pot against him
  flipped on his own hands (1,475 decisions after the flop, 758 preflop). None reads him better in a way that changes
  play; the one lead is `pfLimpCurve` for his limps at tables of three or more (+4.0 ± 2.6 nats over 28 answers, 8
  picks, about 2bb in five weeks). /mnt/project-files/patio-solver/scripts/2026-12-09-markmode/p7/README.md.
