# Before the flop: the solver, the reads it uses, every variant tried

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Preflop solver

- Preflop solver (`preflopSolve`): heads-up preflop spots (one opponent left, any action so far) and opens with
  2-8 players still to act (all pending; they are one "field" whose hand is the strongest continuing one,
  `fieldMax`; no open-limp option there). Discounted CFR over the 169 classes, compatible-pair counts from
  `preflopCompat`, O(169) blocker totals in `classMass`. Tree: hero's scenario sizes at the root, then pot-size
  raises and all-ins, up to 4 raises. Leaves: fold, all-in (table equity), flop (pot split by realized shares,
  `shares`: equity x 0.92 + strength, suited/connected/pair bonus, +-0.06 position, faded toward raw equity below SPR
  4, plus hero's postflop edge `PF_FLOP_EDGE` x t of the pot since v1.8.13, see Preflop flop edge). The opponent's fixed strategy uses the Monte Carlo's `sc.opp` cont rates at the first response and
  `continueRule` deeper; 3-bets from `stats.threeBet`. Phone 300 iterations, computer 1,200 / 0.8 s (4,800 / 2.5 s
  until v1.7.6: on all 103 logged preflop spots 600-2,400 iterations pick the same action as 4,800 and 300 differs on
  one near-tie, while 4,800 takes about 1.2 s against 0.33 s, so the full read now arrives before he acts).
  `vsOpenRead` reads `stats.vsOpen` ({small <=2.5bb, medium <=3.5bb, large} x {cont, threeBet}) when the tracker
  provides it, so learned defence by open size feeds both the Monte Carlo (`continueRule` via `kind.openTo`) and the
  preflop solver's first response. Without it the old size-blind rule (VPIP-based) is used.
  Every other multiway spot (limpers, a raise with callers, players behind; `fieldOther`) is solved against the field
  too: `preflopMulti` samples boards and opponents' hands once per decision and gives `kappa` per hero class (hero's
  K-way showdown share over the share against the field's strongest hand, same samples). At a flop or all-in leaf
  with k of K players in (kCall after hero's call, kRaise(amount) after hero's first raise, 1 deeper) hero's share is
  scaled by kappa^((k-1)/(K-1)) and the field's chips count k times. `preflopMultiway: false` sends those spots back
  to the Monte Carlo.
  Short and all-in players (v1.8.38, preflopMulti's `capAt` / `capCall`, `rooms` = what each can add beyond the current
  bet). Where the field calls hero's first raise, each caller adds only what they have, and hero gets back what nobody
  can match. At every field leaf the flop is played with what hero and the deepest player in still have, which is a
  showdown when that is nothing.
  - Before, every caller counted the full raise, an all-in player too. AQo shoving over a 31bb all-in with both blinds
    deep behind read +62 chips, more than with the shover 300 deep (+23), and the 8 Nov extended fuzz had two spots
    with EVs above everything at the table.
  - Spots where every player who may be in covers hero are bit-identical (bench: all same).
  - Logs: of the 736 multiway preflop decisions, 698 keep identical EVs and 1 pick changes (#412 QsAs: shove 184.5
    -> raise 211, the shove now 79.0).
  - Opens with everyone to act (`fieldOpen`) still count one caller's full raise; there all-in is only on the menu up
    to 25bb or 3 pots.
  - Simulator (no-loss check, rule set before the runs: merge above -1 SE pooled), v12r regulars, live budget, 1,000
    deals each, one or two short bot seats (`--seat-stacks`), fix vs main: 3-handed 25bb -2.0 ± 15.4 (seed 10884),
    4-handed 30/60bb +14.0 ± 14.2 (10882), 4-handed 20bb +2.8 ± 18.6 (10881), 5-handed 20bb -8.5 ± 20.0 (10883); pooled
    about +3 ± 8. The hands whose first difference is the spot the fix touches (main re-shoves or 3-bets big over a
    short player, the fix calls or raises less) +9.1 ± 7.8, +1.6 ± 8.9, +4.6 ± 7.6 and +4.5 ± 7.4 of it; the rest is
    drift. Files: /mnt/project-files/patio-solver/sims/2026-11-08-pfcap/.

## Soft preflop ranges

- Preflop ranges are soft (`topClassWeights` uses a sigmoid edge, plus a small floor for every hand). Hard top-X%
  cut-offs gave zero weight to hands people really play (KQo raises at 8% PFR), which made reads predict shown
  hands worse than a random guess in the simulator and led to bad turn/river calls.

## Call ranges by what was called

- Preflop call ranges by what was called (v1.8.65, `CALL_WIDTH`: READ_PRIORS.home.callWidth {sb 0.83, k 10, big 8}; off
  (the simulator below): `input.callWidth: true` turns it on, an object turns it on and replaces fields): a call range is
  the top VPIP of hands less the raising band (the trap rule below), whatever the call was. On, a small blind that
  completed with no raise in and called nothing after (`sizes.preSb`) reads as the top `stats.sbPlay`, their own share of
  small blinds played (call or raise; tally `sbOpp`/`sbCall`/`sbRaise`, shrunk by k 10 pseudo-chances to the table's share
  moved by their looseness, the VPIP family's offset), and a call of a raise to 8bb or more (`sizes.preCallTo`, the
  biggest raise-to they called) as the top `callBig`. Advice reads carry `sbPlay` either way (`callWidth: false` skips
  it). Stored hands fill the counts in once (`tagSbPlay`, `db.sbTagged`, both panels; the same as the live counts).
  - Why (10 Dec, scripts/2026-12-10-trap/ README.md): the 10 Dec evening review's lead was the trap rule (`trap = 0.15 +
    0.35 x (1 - PFR/VPIP)` of the raising band stays in a call range, the same for everyone). Every shown call in the
    logs (1,358), scored with the whole line at the read and shows from earlier hands: passive players (PFR/VPIP under
    0.35) do show more premium hands than read (49 against 25.6; at a showdown 36 against 21.1), but it is worth few nats
    and per player it loses out of sample: an offset on the trap per player +1.0 ± 1.8 / +1.2 ± 3.4 nats (sd 0.1 / 0.2),
    the group's +3.0 ± 3.8, by passive / active +4.9 ± 3.4, the formula's two numbers refitted in time order
    -3.2 ± 3.1. So the trap stays. The same scoring found the widths: friends play about 83% of their small blinds where
    their VPIP is 58% (a complete read as the top 58% put real holdings like 72o at almost no weight), and call raises to
    8bb+ with about the top 45% where VPIP says 63%.
  - Shows (each at the read from earlier hands, its own count taken out; trapcap5.js): showdowns (1,094) +24.1 ± 8.9
    nats (to 20 Nov +6.9, from 21 Nov +17.2): completes +16.0 ± 7.0 (n 165), 8bb+ calls +8.2 ± 5.4 (n 86), every other
    call 0. All shows (1,358) +49.1 ± 11.5. The completes' rule: own rate shrunk by k 5-40 +15.3 to +15.6, with the
    table's rate moved by looseness +16.3 (the one built); the small blind's raises taken out as a band +12.5 ± 7.8.
    8bb+ calls: from 15bb up +8.9, 8-15bb -0.7 ± 4.3. Not built: the threeBet as a band in 8bb+ calls (+2.7 ± 1.5 on top),
    cold calls of smaller raises at 0.8 VPIP (+4.4 ± 3.6, in sample).
  - Log replay (frozen captures, live budget, mix off; capcw.js, solvecw.js, anacw*.js): 1,305 of 7,584 hero decisions
    face such a call, 150 picks change (79 in kind). Against a complete, preflop 28 big-blind checks become raises and 31
    raises change size; after the flop 37 change in kind (17 checks become bets, 13 bets checks, 5 folds calls, 2 calls
    raises). Against an 8bb+ caller 11 change in kind (5 all-ins become checks, folds or a raise, 4 calls folds). Hero's equity against a complete +0.013 to +0.020, against an
    8bb+ caller -0.005 to -0.024. By its own EVs the changed picks gain 0.17 ± 0.04bb each, by the old ones they lose
    0.26 ± 0.08. Whether what came back follows the change in the EV of what Marwin did (slope of result minus the old
    EV on the change, results capped at 50bb, SEs clustered by hand; 1 is right in size, 0 adds nothing): all
    2.6 ± 0.9, 8bb+ calls 1.9 ± 0.9, completes -1.8 ± 2.9; of the cells looked at, flops after a complete with 3+
    players -10.4 ± 4.4 (watch). Friends who completed fold to hero's flop bets heads-up 0.25 where read 0.36 (n 63),
    as do big blinds who checked (0.27 against 0.42, n 30): limped pots are stickier than the read on the flop, with or
    without this (foldsb.js).
  - Simulator (v18r with `--stack-mix real`, live budget, 12 cloud chunks on fresh seeds, B on vs A `{"callWidth":false}`;
    rule set before the runs: on unless the four tables pool below -1 SE): heads-up +1.6 ± 7.5 (1,800 deals), 3-handed
    -24.0 ± 12.5, 4-handed -20.6 ± 13.5, 5-handed -4.5 ± 11.4 (1,200 each); pooled -7.3 ± 5.2 (-1.4 SE, 5,400 deals; by
    hands -11.5 ± 6.0), so it is off. The v18r bots have the habit (in the small blind with no raise in each plays its own
    top share of hands, bots.js `sbPlay`), so the test is fair: the read is closer and the play built on it is not. Split
    by the first decision where A and B differ, the loss is spread over the spots it touches (flop opening the betting
    -4.1 ± 4.1, preflop facing a raise -3.9 ± 2.2, the big blind's option -1.3 ± 1.4). The stopped v17r run (8 chunks,
    heads-up and 3-handed) had +8.7 ± 9.8. Next: the 8bb+ half alone (the replay's results backed it, the completes'
    didn't), and limped flops with 3+ players. Files: /mnt/project-files/patio-solver/sims/2026-12-10-callwidth/ (v18r/
    RESULTS.md, CHUNKS.md; the v17r chunks in chunks/).

## Preflop raises as a mix

- Preflop raises as a mix (v1.8.74, `RAISE_MIX`: READ_PRIORS.home.raiseMix {m 0.4, rr 0.3, from 5, to 8, sd 0.15};
  `input.raiseMix: false` is the v1.8.69 rule, an object replaces fields): the read took a player's first raise as the top
  PFR of their hands and a first re-raise as the top threeBet. Now a share m of a first raise (rr of a first re-raise that
  is not all-in) comes from everything they play (the top VPIP), mixed as hand distributions (preflopRange `mix`). Raises
  to more than 5bb fade to the old read at 8bb (an input without `sizes.preTo` gets the full share); all-in re-raises keep
  SHOVE_RANGE and DEEP_SHOVE; 4-bets, calls and hero's own range (the solid prior) are unchanged.
  - Per player (`raiseMixOwn`): scoreShow keeps each shown raise's log-likelihood at the shares of `RAISE_MIXES`
    (`fit.ml`), and a player's own m and rr move from the group's by their showdown raises (normal prior sd 0.15; shows
    after everyone folded don't count). Advice reads carry `rm` {m, rr, n, nrr, on} (`stats.raiseMixOwn`; both panels'
    slim pass it). Shows scored before v1.8.74 are scored again on the new read six a hand, the players at the table
    first (tracker `fillRaiseMl`; only raise and re-raise lines, and a show keeps its old fit until its turn, so no
    learned read goes blank as a FIT_VERSION bump would make it).
  - Why (11 Dec, thread "Find new solver improvement ideas"; scripts/2026-12-11-raisemix/ README.md): every shown hand
    whose preflop line was a raise or a first re-raise (584, 31 Oct - 10 Dec), scored at show time with reads and shows
    from earlier hands. First raises (414): +82.3 ± 15.9 nats over the read at a share of 0.4 (showdowns 315:
    +69.7 ± 14.0; to 20 Nov +27.7 ± 7.6, from 21 Nov +42.0 ± 11.7; the gain is flat from 0.3 to 0.5). By size: to 3bb
    +21.3 ± 7.2 (n 95), 3-4bb +41.4 ± 10.0 (114), 4-5bb +6.6 ± 4.2 (39), 5-8bb about +2 (29), 8bb and more 0 or worse
    (38), hence the fade. Players read as raising under 15% of hands gain most (+32.6 ± 7.3, n 58), those read at 30%+
    nothing (+5.3 ± 6.5, n 104): the top-PFR read is far too tight for a tight raiser. First re-raises with chips behind
    (105): +24.1 ± 7.7 at 0.3 (showdowns +18.4 ± 6.6). Per player the shares are not yet told apart (in time order the
    group's share +68.4 ± 15.4, per player around it +68.4 ± 16.3), so the prior is tight; at the end Mark's own share is
    0.5 (122 showdown raises), Mick's and Dew's 0.4.
  - Log replay (frozen captures of the 1,744 hero decisions with a raiser or re-raiser in the hand, live budget, mix
    off): 216 picks change, 156 in kind: preflop 114 of 910 (59 folds become calls, 25 calls become re-raises, 8 folds
    re-raises, 15 re-raises get bigger), flop 78 of 428 (mostly sizes), turn 20, river 4. Hero's equity against a raiser
    goes up by 0.02-0.03 on every street. What came back (luck-corrected) can't tell the reads apart: in these pots main's
    EVs already run high and the mix lifts them 0.8bb more; nearly all of the bad slope is 21 decisions where Marwin
    re-raised over a friend's re-raise (K9o, Q9o and J7s 4-bets into 18-43bb re-raises that lost). His calls of raises
    come back on main's EV (+0.3 ± 1.3, n 229). Watch: 4-bets over a friend's re-raise.
  - Simulator, first test (rm19: the classic A/B, v19r with the table's stacks, live budget, 24 cloud chunks, B on vs A
    main; rule set before the runs: on only above +1 SE): heads-up +5.0 ± 6.6 (4,500 deals), 3-handed +6.6 ± 12.5
    (3,000), 4-handed +6.3 ± 10.4 (2,400), 5-handed +11.2 ± 11.5 (1,800); pooled +6.5 ± 4.7 (+1.4 SE, 11,700 deals; by
    hands +7.3 ± 5.2). The v19r bots have the habit (their raises are a mix too, `pfTrap` 0.34-0.66 by
    regular, fitted on the friends' shows), so the simulator can judge it.
  - Second test (rmf: the same-reads A/B, `--fork --fork-rollouts 8`, same bots, stacks and budget, 24 cloud chunks on
    fresh seeds; rule set before the runs: it stays on only above +1 SE): heads-up +5.0 ± 2.7 (4,300 deals), 3-handed
    +2.2 ± 5.1 (3,000), 4-handed -4.5 ± 4.6 (2,400), 5-handed +20.8 ± 5.0 (1,800); pooled +5.3 ± 2.0 (+2.7 SE, 11,500
    deals; by hands +5.7 ± 2.2; by pfties' fixed table weights +4.4 ± 2.4), so it is on. By the decision where it
    first left main (bb/100 of all hands): before the flop facing a bet +1.8 ± 1.2 (folds that become calls
    +1.0 ± 0.5; calls that become re-raises -0.4 ± 0.9, rm19's watch item, flat), flop opening the betting +1.1 ± 1.0,
    flop facing a bet +1.5 ± 1.0, turn +0.9 ± 0.7 and -0.6 ± 0.8, river +0.5 ± 0.4 and +0.6 ± 0.6. By half of the mix
    (the forked hand's pot had a re-raiser, only a first raiser, or neither): first raises +3.0 ± 1.6 (2,118 hands),
    re-raises +2.8 ± 1.2 (537), neither -0.1 ± 1.0.
  - The shares on the bots' real cards (rm19's truth dumps: hero's equity as read against his real share, heads-up
    against the raiser, real minus read): first raises main +0.020 ± 0.004, the mix -0.018 ± 0.004 (on the flop +0.007
    and -0.032); re-raises +0.078 -> +0.039 (flop +0.062 -> +0.025); unchanged where nobody raised. So on the bots 0.4
    widens a first raise a little too far (about 0.1-0.2 would centre it) and 0.3 a re-raise not far enough (about
    0.5). The show likelihood asks for more width than the equities do: the bots' own shown raises, scored as the
    friends' were, keep gaining up to a share of 0.75 (+0.41 nats a show at 0.45; the friends +0.22 at 0.4), so part of
    what it rewards is the line after the flop. Both halves earn chips as shipped; a same-reads test of a smaller
    first-raise share and a larger re-raise share is the follow-up.
  - Watch: the tables disagree (5-handed +20.8 ± 5.0, 4-handed -4.5 ± 4.6; rm19 had 4-handed +6.3 ± 10.4), and one bot
    of ten, f4, sits at -2.0 SE (rmf -3.5 ± 3.4 with it at the table, +7.6 ± 2.1 without; its raises are a mix like
    the others', so no reading yet).
  - What it changes in hero's play (rm19, main -> mix): the first time he faces a raise he folds 45.2 -> 39.9%, calls
    39.1 -> 40.5% and re-raises 15.7 -> 19.7% (smaller: to 29.5 -> 27.5bb on average); heads-up folds 40.8 -> 28.8%,
    calls 46.1 -> 53.6%, re-raises 13.2 -> 17.6%. VPIP / PFR 65.4 / 47.4 -> 66.9 / 48.4%. After the flop a raiser's
    range holds more weak hands, so slow-playing a strong hand against a raiser and betting into one who gave up both
    look a little better than on the old read (the unit tests' spots: top set three-way on Qh 8d 3c, the check 113.7
    against the bet's 89.0 chips, 111.2 / 95.7 before; several tests built on the old read are pinned with
    `raiseMix: false`).
  - Not built: a share that falls with how often the player raises. In sample the best share is 0.8 for players read
    under 15% PFR and 0.3 from 30% up, but in time order a PFR-dependent share adds +1.5 ± 2.0 nats over one share (274
    showdown raises; scripts/2026-12-11-raisemix/ bypfr.js). Look again with twice the showdowns.
  - Files: /mnt/project-files/patio-solver/scripts/2026-12-11-raisemix/, sims/2026-12-11-raisemix/ (CHUNKS.md with the
    results, firstdiff.js, truthcal.js, pfnums.js), sims/2026-12-11-raisemix-fork/ (CHUNKS.md, bybot.js,
    byhalf.js).

## After a re-raise

- `ctx.reraised` (opponent 3-bet or more preflop): fold rates x0.65 in odds (`reraisedFold`).

## Answers to opens by size

- `stats.vsOpen` { small <=2.5bb, medium <=3.5bb, large } x { cont, threeBet, n }: counted by the tracker only for
  players who had not acted yet; prior fitted on 78 responses (cont .75/.72/.49, 3-bet .30/.25/.17).
  Since v1.8.20 the tracker counts answers to opens of 8bb or more (shoves included) in a fourth tally bucket, `huge`;
  `large` holds 3.5-8bb opens only. By default the read adds them back together (`stats.vsOpen.largeAll`,
  bit-identical to v1.8.19). `input.vsOpenSplit: true` (off: simulator neutral, below) reads 8bb+ with `callBig` and
  blends the large rate into callBig from 5bb to 8bb; `predictAction` takes `vsOpenSplit` in d, reads-bench
  `--vs-open-split`. Before, one bucket covered 4bb opens and shoves, which friends answer very differently (all logs
  to 5 Nov, first answers: 3.5-5bb fold 49%, n 205; 5-8bb 54%, n 67; 8-15bb 65%, n 17; 15-30bb 71%, n 14; 30bb+ 89%, n
  28). In the 5 Nov heads-up session the two averaged out: 4bb opens read as folded 69% (actual 51%), shoves 68%
  (actual 88%). Reads benchmark, every log: vs-open log-loss 0.932 -> 0.923 (each seen-hands bucket better), nothing
  else moves. Log replay (1-5 Nov): 21 of 942 decisions change, all preflop near-ties (short-stack shoves with strong
  aces become raises, open sizes move a step). Older reads keep their past shoves in `large`. Simulator, live budget,
  v10 bots, 1,000 deals each, on vs off: 4-handed 100bb +13.8 ± 16.7, 150bb +1.4 ± 22.1, 30bb -4.1 ± 6.2, 20bb +0.6 ±
  3.0, heads-up 20bb +4.1 ± 4.9 (pooled +1.0 ± 2.3: neutral). At 20bb it shoves less first in (heads-up small blind
  27% -> 21%, raises 49% -> 55%); at 30bb it mostly moves raise sizes (button isolation over a limper 3bb -> 6.5bb,
  -5.0 ± 2.4 bb a hand, n 22: the bots re-raise hero's iso-raises 19-36% at every size, while friends re-raise 8% of
  3.5-5bb opens, 7% at 5-8bb and 0 of 17 at 8-15bb). Files: /mnt/project-files/patio-solver/sims/2026-11-05-opensplit/
  (SHORT-STACKS.md). Off until the logs show more friends facing big opens (the simulator can't judge it: its bots
  re-raise big opens as often as small ones). Re-run on the v12 bots (5 Nov, 4-handed 150bb, live, 1,000 deals each):
  all friends +22.0 ± 26.0, regulars (v12r) +2.0 ± 18.1 (pooled about +8 ± 15), so it stays off.

## Raise wars

- Raise wars: 4-bet/5-bet ranges are the narrowed range plus ordinary hands (VPIP range); the ordinary share is
  clamp(2.2 x PFR/VPIP, 0.1, 1) x the narrow range's mass (`WAR_MIX` 2.2), so it differs per player.

## Limpers facing a raise

- Limpers facing a raise: tally `limpFaceN`/`limpFold`, `stats.limpFold` (prior 0.52, k 6; friends 29-86%);
  continueRule's preflop base for callers is 1 - limpFold (was 0.5). Simulator vs the limp-aware bots: -1.3 ± 20.7.
  By raise size (`PF_LIMP_CURVE`, `limpCurveFold`; on in v1.8.24-25, off since v1.8.26 except on two-player tables (v1.8.35, below): `input.pfLimpCurve: true` turns
  it on, an object replaces fields): the first raise a limper faces is answered from a curve in ln(raise-to), with the player's limpFold
  moving it (s 0.89 in log-odds) and re-raises at 4.5% of continues; above 30bb bigFade and from 8bb the callBig floor
  still apply. The old rule read 46-49% folds at every size; friends fold 11% to raises of 3.5bb or less (n 90), 34% at
  3.5-5bb (164), 52% at 5-8bb (60) (all logs to 5 Nov, 335 spots, reads from earlier hands). Log-likelihood -222.5
  (old rule; a constant -214.1) -> -180.1; fitted before 5 Nov and scored on it -72.4 -> -61.1. At hero's isolation
  raises over one limper the predicted all-fold goes 42% -> 26%, actual 26% (n 134). 74 of 924 logged preflop decisions
  change, mostly more and bigger isolation raises. Simulator, v12r regulars, live budget, 1,000 deals each, on vs off:
  heads-up +15.8 ± 22.5, 3-handed +31.1 ± 25.3, 4-handed +14.0 ± 20.8 (pooled +19.2 ± 13.1); with pendingTilt off as
  well, 4-handed +24.6 ± 21.6 against main. Confirmation runs on v1.8.24 (fresh seeds): 5-handed +23.2 ± 19.7, 4-handed
  -45.5 ± 22.9 (button -37.7 ± 12.5, big blind -20.4 ± 12.9; medium hands -45.2 ± 13.7, the rest flat). All five pooled
  +8.2 ± 9.8 (4-handed alone about -13 ± 15), so it went back off. The loss looks like the bigger and more frequent
  isolation raises with medium hands on the button; the bots' re-raises of hero's iso-raises (19-36% at every size, see
  vsOpenSplit) may punish them where the friends don't. Files: /mnt/project-files/patio-solver/sims/2026-11-06-leakhunt/,
  leakhunt-2026-11-06/ (RESULTS.md, scripts/).

## Two-player tables

- Two-player tables preflop (v1.8.35, `input.pfHeadsUp: false` is the v1.8.34 rule): when the hand is dealt to two
  players (`input.seats`), players yet to act keep their read untilted (pendingTilt false) and a limper facing hero's raise
  answers from the size curve (pfLimpCurve on); an explicit `input.pendingTilt` / `input.pfLimpCurve` wins. Bigger tables
  are unchanged. Clean full log (31 Oct - 6 Nov, frozen captures, re-solved on main, mix off; lh2 pfscen.js, pfsplit.js),
  hero's preflop raises with one opponent left, predicted all-fold at hero's size vs actual: two-player tables (n 229,
  Mark 215) 0.639 vs 0.380 (log-likelihood -176.1); pendingTilt off 0.530 (-157.8), limp curve 0.557 (-157.5), both 0.449
  (-139.1). Opens 0.715 -> 0.550, actual 0.477 (n 151); raises over his limp 0.499 -> 0.251, actual 0.200 (n 75); the
  other players' 14 spots -13.1 -> -9.8. On 3+ handed tables with one opponent left (n 53) both read 0.402 against 0.472
  done (main 0.542; -37.6 -> -35.2; raises over a limp 0.304 vs 0.500, n 26), and both lost 4-handed in the simulator
  (above), so they stay off there. It changes 75 of 292 logged two-player preflop decisions (52 raise sizes, 36 of them
  smaller; 11 big-blind checks over a limp become raises, 7 raises become checks; 4 opens become limps; 1 shove a raise)
  and none on bigger tables. TD audit (postflop re-solved on v1.8.34): hero's two-player preflop raises came back
  +0.66 ± 0.41 bb above their EV, +0.87 ± 0.41 with this (the reads lower raise EVs by about 0.2bb); a heads-up flop edge
  of 0.10 / 0.14 would only bring that to +0.73 / +0.58, so the edge was left alone. Simulator, v12r regulars, live
  budget, heads-up, 1,000 deals each, B - A against main: pendingTilt off -14.6 ± 20.6 (seed 9311; strong and premium
  hands lose), limp curve -1.4 ± 16.2 (9312), both +25.5 ± 23.2 (9313; medium hands +37.5 ± 15.2), +10.4 ± 30.5 (9314)
  and -45.8 ± 28.7 (9315; good and weak hands); both pooled about +1 ± 16. The simulator can't judge it: main reads the
  bots' folds to hero's heads-up raises on target (a 300-deal heads-up run with a preflop dump, 363 raises: predicted
  0.333, folded 0.344; opens 0.431 vs 0.419), where Mark folds far less than read, so the bots don't have the habit. On by
  the merge bar (clear log evidence, no real loss in the simulator). Files:
  /mnt/project-files/patio-solver/sims/2026-11-06-hupf/, analysis/2026-11-06-mark-calls.md.
  Re-checked on v15r (11 Nov), whose heads-up bots defend hero's opens nearly as widely as the friends do (folds to his
  3.5-5bb opens 0.46, friends 0.38; v14r 0.58). Main vs `{"pfHeadsUp":false}`, live budget, 1,000 deals each (rule
  set before the runs: stays on unless the pool is below -1 SE): +35.9 ± 28.8, +35.9 ± 27.3, +35.3 ± 24.7, +5.8 ± 26.8
  (seeds 11401-11404); pooled about +28 ± 13. The button gains about +18 and the big blind about +10; strong hands gain
  about +12. So with bots that have the habit, the simulator agrees with the logs. Files: sims/2026-11-11-hupf15/.

## Shoves and big raises

- Preflop shoves and big raises (8+ bb): opponents continue at least at `stats.callBig` (tally `pfBigOpp`/`pfBigCall`,
  prior 0.75 x VPIP, clamped 0.18-0.45). The old size math had them folding 85%+ to a shove, so it shoved 9-5 at 25bb.
  Players already in the pot (limpers, raisers) get a higher floor. Hand log players carry `fit` and `accuracy`
  (`accuracySummary` in tracker.js); advice `reads` carry trust, accuracy, strengthBias and callBig (since v1.8.29 also
  mwOdds and cbTilt, the player's own mwBetFold odds and checkBetTilt; since v1.8.32 hpOwn and rrTilt, their own
  hero-pot and river-raise tilts).
  Big-raise cliff (v1.8.3, `bigFade`): the first time a friend faces a raise to 8bb+ in a hand they continue
  72/69/67% at 8-12/12-20/20-35bb, then 9% at 35-60bb and 4% above (96 spots, three logs; players already in the
  pot: 0 of 24 above 35bb). The callBig floors (pending, limper/raiser, BB seat, vsOpenRead's large opens) were
  size-blind above 8bb, so a 3-bettor facing a 4-bet to 50bb was read as continuing 75% like one to 26bb. Above a
  raise-to of 30bb the floors are multiplied by (30bb / raise-to)^2.5, never below 0.25 (`input.bigCliffFloor`;
  `input.bigCliff: false` turns it off). Simulator, live budget, 2,000 deals 4-handed: +26.3 ± 19.8 and +6.0 ± 19.6
  (bots with the cliff, seeds 501/502, vs v1.8.1), +22.9 ± 17.1 and +34.3 ± 19.2 (v1.8.3 bots, seeds 511/512, vs
  v1.8.2), +27.9 ± 20.0 on the old bots; pooled over the four about +22 ± 10, mostly good and medium hands opening
  and isolating bigger (a --diag run: small blind raises medium hands 43% instead of 15%, weak hands unchanged).
  On the logs it changes 20 of 331 decisions, all preflop (KK's 4-bet 86 -> 59 chips, JJ 58 -> 41, AA's 4-bet to
  111bb into three players unchanged: with the 0.25 floor a 3-bettor still continues about 19% there).

## Raisers facing a re-raise

- Raisers facing hero's re-raise (`input.pfRaisedRead`, on since v1.8.4): the first time a raiser faces a
  re-raise in a hand the logs show fold 16%, call 42%, re-raise 42% (45 spots), and below 35bb fold 3% (n 39); the
  bots answer the same (25/32/43%). continueRule's raised branch had them folding 30-45% and re-raising about 12%
  (`0.55 x mdf / 0.5`, floor by callBig), and the reads' `foldTo3bet` / `fourBet` (home prior 13% / 50%) were
  computed but unused. Up to a raise-to of 30bb they now answer with those reads; bigger re-raises keep the old
  rule. Letting the read fade with size instead ((1 - foldTo3bet) x bigFade: 87% up to 30bb, 22% at 50bb+) scored
  +117 ± 38 against the bots but was an artifact: the preflop solver opened 93-98% of weak hands and 4-bet bluffed
  to 35bb+ into bots that fold to big raises and never adapt (--diag). The 30bb version plays like the cliff alone
  (weak hands unchanged). Simulator, live, 2,000 deals 4-handed, v1.8.3 bots, against the cliff alone: +43.7 ± 14.8
  (seed 512; premium +11.1 ± 4.6, good +17.5 ± 8.2, every seat up) and +45.5 ± 12.8 (seed 511; blinds +36, good
  +22.2 ± 7.7, weak +2.4 ± 3.4). On the old bots (no cliff: a raiser facing a re-raise above 35bb calls 64% where the
  friends folded 6 of 6) -10.1 ± 21.0 (seed 521, 1,000 deals; big blind -20.4 ± 10.3, medium -15.2 ± 10.7). Both bot
  sets answer re-raises up to 35bb alike (fold 28/25%, re-raise 46/43%), so the difference is in the tree below:
  re-raised about half the time, hero meets more 4-bets and shoves over them more (--diag, phone: good hands 9 -> 19%
  of those spots, medium 0 -> 11%), which pays only if big re-raises get folded as in the logs. Seed 513 (Mac):
  +27.0 ± 14.7 (button +12.7 ± 6.2, early +17.1 ± 9.1, weak -6.7 ± 4.1); the v1.8.3 bots without the cliff
  (BOTCLIFF=0, seed 514): +8.0 ± 15.0 (premium and strong flat). Pooled: with the cliff about +39 ± 8 (three seeds),
  without it about +2 ± 12 (two), so it costs nothing where big re-raises get called and gains where they get
  folded, as the friends do. Heads-up (seed 515, Mac): +16.1 ± 14.2.
  The 30bb step moves 4-bet EVs by up to 8bb a chip either side of it (1 Nov, multiway AKo in the big blind: a
  re-raise to 29.5bb +55.6, to 30.5bb +38.7 chips; the opener went from continuing 93% / re-raising 36% to 72% / 11%).
  `input.pfRaisedReadBB` (v1.8.17; default `PF_RAISED_READ_BB` 30, the step) above 30 fades the read into the old rule
  from 30bb, gone at that raise-to. All logs (519 hands): friends continued against all 5 re-raises
  to 30-45bb (call 3, re-raise 2) and folded to 7 of 9 above 45bb. It changes 22 of 1,017 logged decisions, all
  preflop and nearly all near-ties among open sizes (the solver's 4-bets deeper in the tree get answered more); KK's
  5-bet over Aura and Jagger (#152) 41 -> 59 chips. Simulator, live budget, v8 bots, 2,000 deals each, 45 vs 30:
  4-handed +19.9 ± 15.5, 5-handed +0.8 ± 12.2 (pooled +8.1 ± 9.6, neutral). Split by the first decision where the two
  differ, hands that part where hero faces a 3-bet gain +5.4 ± 2.2 (86 hands; A's 4-bets to 50-80bb become 4-bets to
  25-30bb or calls, mostly premium and strong hands), facing a 4-bet -0.4 ± 0.6, and the rest is drift after earlier
  hands differed. 4-bet and 5-bet shares barely move (facing a 3-bet 17.5 -> 16.3% 4-handed). Neutral overall, so it
  stays off (merge rule: a sim win); clearing the noise from hands that drift apart afterwards would take far more deals
  than a gain this size is worth. Files: /mnt/project-files/patio-solver/sims/2026-11-05-leakhunt/RR45-RESULTS.md.
  Re-raisers keep the read above 30bb (v1.8.49, `input.pfReraiserRead`; false is the v1.8.48 rule): a player whose own
  raise was a re-raise ('3bet', '4bet', '5bet') answers a further re-raise of any size with foldTo3bet / fourBet (plus
  the PF_COMMIT_RAMP lift toward 0.97 with a fifth of their stack in), where the rule above gave them the opener's 30bb
  step and bigFade. The preflop solver's tree passes the level down (`villainRaised` 're'), so a villain who 3-bets
  at the table answers hero's 4-bet the same way there (in v1.8.49 also one who 3-bets inside the tree; not since
  v1.8.50, below). All logs to 27 Nov 10:52, the first time a friend who had raised faces
  a re-raise: openers fold 10 of 115 up to 30bb, 1 of 6 at 30-45bb and 8 of 12 above 45bb (the step fits them);
  re-raisers fold 2 of 35 up to 30bb and 1 of 10 above (Mark 0 of 4 at 35, 40, 78 and 75.5bb; Dew345 0 of 2 at 131 and
  184bb; Jagger 0 of 1 at 117bb; mewbw 0 of 1, 5-bet all-in with AA over a 100bb 4-bet; the one fold Dew666 at 64bb with
  56bb). At hero's 13 re-raises to 30bb+ into a re-raiser everyone folded once; predicted 4.7 folds with the old rule, 1.1
  with this (log-likelihood -6.1 -> -3.1). 27 Nov #66 (K9o, Mark
  3-bet to 18bb): the old rule read him folding 57% to a 4-bet to 75.5bb and advised it (all-in +5.5, the 4-bet leaving
  28 behind +5.4 by allinTie); he called with AJo. Now a call. Log replay (frozen captures, all 2,095 preflop decisions,
  live budget, mix off): 56 picks change in kind and 212 in size (187 smaller). The big ones are the 4-bets into
  re-raisers (#1672, #1781, #2142 4-bet -> fold or call; #1242 AKo call -> 4-bet); the rest are near ties from the
  tree's deeper nodes, where hero's 4-bet bluffs no longer pay and his value 4-bets get called: 16 big-blind raises over
  a limp become checks, 14 calls become raises (mostly heads-up small-blind min-raises instead of limps), 11 raises
  become calls, 6 folds become raises and 6 raises folds, and opens move a step, mostly smaller (premium hands' EVs go
  up: AA's open +35.7 -> +55.7 chips, as a 3-bet now gets 4-bet and called). The simulator's bots fold to big 4-bets after 3-betting as openers do (the cliff in bots.js),
  so `--bot-params '{"rrStick":0.9}'` gives them the friends' habit (a bot whose own raise was a re-raise continues at
  least 90% facing a further raise). Simulator (v16r regulars, live budget, 15 cloud chunks, B on vs A
  `{"pfReraiserRead":false}`; rule set before the runs: stays on unless the habit bots or the plain bots pool below -1
  SE): rrStick bots (heads-up, 3-, 4-handed, 150 and 300bb, 2,000 deals) -17.1 ± 19.4, plain v16r (1,400 deals)
  +23.1 ± 26.2, so it stays on. Split by the first hero decision where A and B differ, on the rrStick bots: the spot itself
  (hero facing a re-raise after raising) +6.7 ± 3.7, the other preflop spots the tree's change reaches (smaller raises,
  big-blind checks over a limp) -27.1 ± 14.4, after the flop (reads drifted) +1.1 ± 15.6; on the plain bots -2.0 ± 3.6,
  -3.3 ± 20.8, +13.4 ± 24.8. The middle one was picked after the runs, so it is a watch item: the old read's phantom
  4-bet folds may have stood in for raise EV the flop leaves miss (PF_FLOP_EDGE), and a version that keeps the read for
  real re-raisers but not inside the tree is the thing to try if it holds up. Files: sims/2026-11-27-rrread/ (RESULTS.md).
  Only for re-raises made at the table since v1.8.50 (`input.pfReraiserTree`, default off; true is the v1.8.49 rule): a
  villain's raise inside the preflop solver's tree passes 're' down only when they re-raised at the table
  (cfg.villainRaised), so in-tree 3-bets answer hero's 4-bets as openers (v1.8.48) and real re-raisers keep the read.
  27 Nov #66 is identical either way. Log replay (frozen captures, 2,095 preflop decisions, live budget, mix off): against
  v1.8.49 47 picks change in kind and 205 in size (187 bigger), all near ties but #1594 (JcQc, call -> raise 14, 1.7
  chips); against v1.8.48 10 in kind and 9 in size, with every real re-raiser spot on v1.8.49's pick (#1242, #1595,
  #1672, #1781, #2033, #2142, #166, #259) plus allinTieLeft's two. Simulator (v16r regulars, live budget, 15 cloud chunks
  on fresh seeds, B v1.8.50 vs A v1.8.49; rule set before the runs: in only if the rrStick tables pool above +1 SE and the
  plain ones not below -1 SE): rrStick bots (heads-up, 3-, 4-handed, 150 and 300bb, 2,800 deals) +15.9 ± 15.6 (1.02 SE;
  every deal flat the same), plain v16r (1,200 deals) +61.5 ± 24.5; all tables +29.1 ± 13.1. It passed by a hair, and not
  where it was aimed: on the rrStick bots, split by the first decision where A and B differ, the other preflop spots add
  +1.7 ± 11.8 (rrread's -27.1 there did not come back, so that was likely noise), the spot itself +1.5 ± 1.5, the turn
  +14.1 ± 6.4 and the flop -3.5 ± 11.8 (reads drifted). The plain numbers don't fit rrread's: v1.8.50 and v1.8.48 differ at
  19 of 2,095 logged preflop decisions, yet the two runs together put v1.8.50 +84.6 ± 35.9 over v1.8.48 on the plain bots
  (rrStick -1.2 ± 24.9), so read the plain tables as no loss, not a win. Files: sims/2026-11-27-rrtree/ (RESULTS.md).

## The 2.6x raise with one friend left

- Bigger preflop raise heads-up (v1.8.6): with one opponent left, the preflop menu (toCall + f x (pot + toCall), f =
  0.6 / 1 / 1.6) also has f = 2.6 (`input.pfBigRaise: false` drops it), offered only while the raise-to stays at or
  under 30bb (`input.pfRaiseCapBB`), where friends stop calling raises. Logs: friends answer opens of 3.5-5bb and
  5-7bb alike (continue 55%, n 31; 50%, n 6) and limpers facing 3-5bb and 5-8bb alike (57% / 58%), so bigger value
  raises should get paid; nothing above 7bb was ever opened. Simulator, live budget, on vs off: 4-handed +3.7 ± 8.1,
  +13.5 ± 7.0, +2.7 ± 6.2 and 3-handed -10.2 ± 13.1, pooled +5.1 ± 3.9 (3-4% of hands change). Offering it multiway
  too (`input.pfRaiseHUOnly: false`) scored about the same in the first runs (4-handed +25.5, -4.5, +30.1, 3-handed
  +28.0, heads-up table 0.0; pooled +13.6 ± 9.7), but that minus unopened multiway pots (opens with 2+ players to act)
  scored -7.7, -23.6, -17.8 and -22.9 (pooled about -19 ± 9), which can't both hold, so the multiway part isn't
  trusted. Its field hand is the strongest continuing hand at the pot-size raise's continue rates for every size
  (`fieldMax` with `mid`'s conts), so it doesn't get stronger as the raise grows; a fix for that is its own thread.
  Without the 30bb cap the 2.6 size also went into 4-bets past the cliff (premiums 4-bet to 60bb+ 39% vs 9%, -13.2
  ± 4.7 premium on seed 652); uncapped 4-handed +13.2, +1.2, -14.3. Adding 4x and a 2.5x-pot option bet: -1.3 ± 20.4.
  `pfRaiseFracs` / `pfBetFracs` replace the menus for simulator runs.

## Recent preflop

- Recent preflop (v1.8.48, `PF_RECENT` {lam 0.97, sd 0.5, sdFold 0.3, max 150, gap 45 min, carry 0.1} since v1.8.77,
  by session below; off: `input.pfRecent: true` turns it on, an object turns it on and replaces fields, `false` doesn't
  compute it): BET_RECENT's idea for preflop. The tracker keeps each player's newest 150 hands (60 before v1.8.77) with the read's P(fold) and P(raise) for that hand and what they did
  (`tally.pfRecent` { f, r, y 0 fold / 1 call / 2 raise, t }, out of decay, merged over linked ids by time; stored hands
  fill it in once with the current read, `tagPfRecent`, `db.prTagged`). `pfRecentOdds` fits two log-odds offsets (raise,
  prior sd 0.5; fold, sd 0.3; weight 0.95^age), so a player with few hands keeps about the plain read, and on, the engine
  scales the player's PFR (overall and by position), threeBet and vsOpen's threeBet by the raise odds and their folds
  (1 - VPIP, 1 - vsOpen's cont) by the fold odds, on every street. Advice reads carry `pr` {raise, fold, n, on} either way.
  - Why (26 Nov review, analysis/2026-11-26-session.md): Mark raised 0.36 of his hands against a read of 0.20 and
    folded 0.16 against 0.32; the read remembers about 330 hands.
  - All logs to 26 Nov (5,281 hands, each predicted from earlier ones, 26 Nov 15:19-15:42 left out): +31.1 nats over the
    read (raise alone +27.2, fold alone +12.9; priors picked on the same logs); by period +0.5 / -0.1 / +3.9 / +7.2 /
    +5.3 / +4.6 / +9.8 (31 Oct-3 Nov ... 26 Nov); Mark +15.9, Dew +12.1, mkorn +5.7, Jagger -3.6. The read beats an
    average player's by 253.4 nats there. Log replay 21-26 Nov (live budget, mix off): 92 of 1,410 picks change (preflop
    41 of 633, flop 44 of 376), nearly all near ties.
  - Simulator (v16r regulars, live budget, 19 cloud chunks, 4,600 deals; rule set before the runs: on only if everything
    pooled is above +1 SE and the regulars not below -1 SE): regulars heads-up +19.7 ± 22.5, 3-handed +6.6 ± 33.2,
    4-handed +2.3 ± 28.8, 5-handed -54.2 ± 29.1 (pooled -3.1 ± 13.8); `xp:switchpf300` (a friend whose preflop alone
    switches looser / tighter every 300 hands) heads-up -9.2 ± 24.8, 4-handed +18.9 ± 35.6, `xp:switchpf` (every 100)
    4-handed -42.8 ± 44.2 (pooled -7.5 ± 18.5); all -4.7 ± 11.0. So it is off. Files:
    /mnt/project-files/patio-solver/sims/2026-11-26-pfrecent/ (RESULTS.md, logs/).
  - By session (v1.8.77, still off; `{ lam: 0.95, max: 60, carry: 1 }` is the v1.8.48 rule): hands before a break of 45
    minutes or more (between two of the player's hands, or before this hand: `input.handT`, the hand's start, which the
    tracker now passes) count a tenth, lam 0.97 over the newest 150. `pfRecentOdds` returns `sess` (hands this session);
    advice reads carry `pr` {raise, fold, n, sess, on} (both panels' slim pass `sess`).
    - Why (14 Dec review: Mark raised 56 of his 77 hands where his read said about 23; Marwin: "do whatever to fix this";
      scripts/2026-12-14-drift/ README.md): each friend's preflop moves between sessions and holds within one. Each
      friend's every preflop chance in time order against the read from earlier hands, one offset a session of 20+
      chances: the spread beyond sampling is 0.395 (raise) and 0.273 (fold) in log-odds for people with 5+ sessions,
      Mark 0.42 / 0.32 over 36 sessions; one session says almost nothing about the next (lag-1 correlation about 0), the
      first half of a session predicts the second (Mark: slope 0.35 raising, 0.76 folding).
    - Logs in time order (score.js; lam, carry and the sds picked on hands to 26 Nov): over the read +34.8 ± 8.4 nats to
      26 Nov, +24.2 ± 6.9 from 27 Nov to 13 Dec, +19.1 ± 4.8 on 14 Dec; over the v1.8.48 rule +1.9 ± 2.8, +3.2 ± 2.8,
      +1.3 ± 0.9 (Mark since 27 Nov +21.2 ± 6.2 over the read). A prior sd per person (k 5 / 10 / 20 sessions) did not
      beat the group's (14 Dec -3.2 to -1.2), so each player moves by their own offsets at the group's sd. The same session
      idea for BET_RECENT gains nothing (betting drift carries across sessions). On 14 Dec's 288 decisions (frozen
      captures through this tracker, live budget, mix off) 34 picks change, all near ties: against Mark six opens get
      smaller (to 11 -> 5), three calls of his raise become re-raises to 32-33, a few flop value bets grow.
    - Simulator: the v19r bots keep one style, so `run.js --session N` and profiles-v19r-drift.json give each regular a
      preflop style that drifts by session at its own measured spread (exploiters.js driftBot, bots.js `pfU`;
      test/sim/README.md "Session drift, v19r-drift"). Live budget, `--stack-mix real`, `--session 60`, B on vs A main;
      rule set before the runs: on only if the same-reads run on the drifting bots pools above +2 SE, the same reads on
      plain v19r and the classic run on the drifting bots not below -1 SE. Same reads, drifting bots: heads-up
      -1.3 ± 2.6 (6,100 deals), 3-handed +6.7 ± 5.3 (3,000), 4-handed +4.6 ± 4.4 (2,400); pooled +1.2 ± 2.0 (+0.6 SE,
      11,500 deals; by hands +2.9 ± 2.3), so it stays off. Classic +6.6 ± 6.2 (8,100), plain v19r -2.1 ± 5.9 (1,400, the
      rest stopped). Against the Mark bot (f1) heads-up -1.1 ± 3.7 and -7.4 ± 5.6 (two runs). The preflop forks themselves
      are worth +0.0 ± 1.3 bb/100; the flop decisions that follow from moved ranges go both ways (value bets that grow
      +2.5 ± 0.6, checks that become bets -1.2 ± 0.8). The v1.8.48 rule on the same heads-up deals -0.1 ± 4.5. So the read
      follows a friend's session and predicts it far better, but what it changes is near ties. Files:
      /mnt/project-files/patio-solver/sims/2026-12-14-pfsession/ (CHUNKS.md, RESULTS.md, out/), scripts/2026-12-14-drift/.

## Huge raises read tight

- Huge preflop raises read tight (v1.8.15, `BIG_RAISE_RANGE` {width 0.12, toBB 30, behind 0.25}; `input.bigRaiseRange:
  false` turns it off, a number sets the width): an open or isolation raise to 30bb+ that keeps at least a quarter of the
  raise-to behind is read as the top 12% of hands (or the raiser's range, if narrower). The tracker passes the raise-to
  and the chips behind in big blinds (`sizes.preTo`, `sizes.preBehind`); older inputs have neither, so it is off for them.
  Friends' shown preflop raises of 30bb+ (31 Oct - 4 Nov): the 9 all-ins were wide (Q2o, T9o, J8o, A2o...; best fit top
  45%, A9s 60% against them), the 5 that kept chips behind were KTo, A9s, AA, AQs, KK (best fit top 12%, A9s 36%; 2 opens,
  3 re-raises, which read narrow already). Jagger raised to 50bb+ in about 2.5% of his hands (opens to 117, 102, 51, 50
  and 131bb, a 135bb shove with A2s). 4 Nov's #390 (A9s in the big blind vs his 131bb open, half his stack; he had KK)
  goes from all-in +65bb to fold; 2 Nov's A4o vs his 102bb open from all-in to fold; 1 Nov's AJo vs Dew666's 32bb open
  from all-in to a raise (a tie); no other of 1,018 logged decisions changes. The bots never raise that big with chips
  behind, so the simulator can't judge it; Marwin chose it on the logs (4 Nov).
  With it, a preflop raiser with a third or more of their stack in continues against hero's raise at 0.97
  (`input.pfCommitCall: false` for the old rule; continueRule's `opp.behind` is the input's `stack`): #390's rule had
  Jagger folding 23% to the shove with 131 of 255bb in and needing 24%; friends with a third of their stack in called all
  3 logged spots. It changes no logged decision on its own (#390's shove +65 -> +53bb). Since v1.8.16 callers too (any
  player already in with a third of their stack): on 1 Nov Jagger called Dew666's 32bb open with 92bb and was read
  folding 56-73% to hero's re-raise (he called it with Q5o); AJo there goes from a raise to 128bb (tied with the
  shove) to all-in (+46 vs +29bb), the only one of 1,018 logged decisions that changes. The bots don't model it (their
  `pfCommit` is opt-in), so a sim would score them folding where friends call. Files: analysis/2026-11-04-session.md
  ("Your two questions"), scripts/2026-11-04-session/questions/.
  Since v1.8.18 it ramps in from a fifth of the stack in (`PF_COMMIT_RAMP` [0.2, 1/3]: continue and re-raise move
  linearly from the usual rule to 0.97 / 0.11; `input.pfCommitRamp: false` keeps the old step at a third). The step
  moved a logged re-raise's EV by 14.6bb for one chip (leak hunt). Friends with 15-20% in continued 1 of 3 times, 20-33%
  1 of 1, a third or more 3 of 3. Example, a raiser facing hero's shove: 0.43 continue at a fifth in, 0.63 at a quarter,
  0.93 just under a third, 0.97 from a third. On the 18 logged preflop spots with an opponent 15-40% in no decision
  changes (88 at #62: all-in EV 49.7 -> 40.9, still the pick).

## All-in re-raises read wide

- All-in preflop re-raises read wide (v1.8.17, `SHOVE_RANGE` {behind 0.1, vpip 0.7, min 0.15}; `input.shoveRange: false`
  turns it off, a number sets the share of VPIP): a 3-bet, 4-bet or 5-bet that leaves under a tenth of the raise-to
  behind (`sizes.preTo` / `preBehind`) is read as the narrow re-raise range plus the top 0.7 x VPIP of hands. Friends'
  shown all-in re-raises (reads from earlier hands): Jagger Q6o (25bb), Dew666 J8o (39bb) and T9o (17.5bb), etestraight
  A2s (36.5bb), jamaleatkid ATo (50bb), each at about the 0.04-0.06 quantile of the old read; log-likelihood against a
  random guess -7.1 nats over the five, +1.8 at 0.7 x VPIP (best of 0.3-1.5). Synthetic heads-up spots (hero opens
  late, a 0.65-VPIP friend shoves from the big blind): the old read folded hands that should call, about 1.0 / 1.6 /
  2.1 / 3.2 / 4.8bb a shove faced at 15 / 25 / 40 / 60 / 100bb. It changes none of the 7 logged hero decisions facing an
  all-in re-raise (equity up to +0.07: ATo heads-up 0.54 -> 0.60, A2o 3-way 0.22 -> 0.29) and no other logged decision.
  The bots re-raise by hand strength, so the simulator would score it against shoves as tight as the old read.

## Deep all-in re-raises

- Deep all-in re-raises read tight (v1.8.23, `DEEP_SHOVE` {from 40, to 100, width 0.08, prior 0.3}; on since v1.8.27,
  per player: `input.deepShove: false` turns it off, an object replaces the numbers): an all-in re-raise (as for SHOVE_RANGE) moves linearly from the usual
  read at 40bb deep to the part of it inside the top 8% of hands at 100bb. Depth is the raise-to capped by the biggest
  stack still in at the start of the hand (`sizes.preCover`, from the tracker since v1.8.23), so a big stack shoving into
  short ones counts as shallow. On 5 Nov evening MarkMaodjaoj (MarkMaxMoney's account) re-raised all-in 130-692bb deep
  four times: AKs (shown after hero folded A2o), not shown (hero folded Q7o), JJ (hero called 77, read 0.65, real 0.19)
  and AJs (hero called A9o, read 0.60, real 0.25). All logs, preflop all-ins by depth (shoves.js, place in a preflop
  ranking): under 40bb 11 shoves, 6 shown, mean top 32%; 40-100bb 12, 7 shown, 21%; 100bb+ 9, 4 shown, 8%. Mark's 40bb+
  all-ins: 5, 4 shown (AKs, KQo voluntarily; JJ, AJs at showdown), all top 2-11%. Other players' 40bb+ re-raise shoves
  are wider: Jelonte Q2o (85bb), Jagger A2s (135bb), jamaleatkid ATo (50bb), Dew666 AJo (55bb); 2 more not shown.
  On the logs (2,032 hero decisions, 12 facing an all-in re-raise) it changes three: A2o (#868 of the evening) and Q7o
  call -> fold, A9o vs AJs call -> fold (0.60 -> 0.43); 77 vs JJ still calls (0.65 -> 0.51, 0.46 needed). Simulator:
  red-team presets `xp:deepshove` (top 8% re-raise all-in 60% facing a raise 40bb+ deep, nothing else shoves there) and
  `xp:deepbluff` (plus 15% of the top half: about half bluffs). Live budget, v12r regulars, 1,000 deals each, on (every
  player tight) vs off: against deepshove heads-up +35.8 ± 10.6, 3-handed +42.4 ± 17.5; against deepbluff heads-up
  +23.0 ± 20.8, 3-handed +36.1 ± 23.0; against the plain regulars (who jam wide hands deep now and then, like most
  friends) 4-handed -4.7 ± 11.0 (-21.5 ± 10.3 at 800 deals), heads-up -5.6 ± 3.0 (good hands and the big blind fold to
  wide shoves; 9 of 2,000 hand pairs end differently).
  Files: /mnt/project-files/patio-solver/sims/2026-11-05-allin/.
  Per player since v1.8.27 (`deepShoveTrust`, `DEEP_SHOVE.prior` 0.3; `{ prior: 1 }` is the v1.8.23 rule): the blend
  is scaled by a trust that starts at the prior and moves by each of the player's own shown all-in re-raises deep
  enough to count (the newest 10 of `tally.jamShows`: the tracker records every preflop all-in re-raise whose cards are
  seen, at showdown or shown after a fold, at any board, newest 20, kept out of decay): the log-likelihood ratio of the
  shown hand under the tight read over the usual one. One AKs at 130bb takes it from 0.10 to 0.36, AKs and JJ (500bb
  into 250bb) to 0.74, a Q2o at 85bb down to 0.07. The range is then the mix of the usual and the tight read as hand
  distributions, by the trust (preflopRange `deep.t`; mixing the weights instead left 77's equity at 0.65 up to a trust
  of 0.74, since the wide part holds most of the mass). Replaying the logs with reads rebuilt in order (deepspots.js),
  Mark's trust over tonight's deep shoves is 0.10 / 0.35 / 0.35 / 0.74: A2o still calls (0.52 -> 0.51), Q7o call ->
  fold (0.51 -> 0.47), 77 vs JJ 0.65 -> 0.60 and A9o vs AJs 0.60 -> 0.50 still call (0.46 / 0.47 needed); nothing else
  of the 12 logged spots facing an all-in re-raise moves by more than 0.01 (the global version folded A2o and A9o too).
  Those trusts are for a prior of 0.1. With 0.3 (the default) they are 0.30 / 0.67 / 0.68 / 0.92: A2o calls (0.48), Q7o
  and A9o fold (0.40; 0.45 vs 0.47 needed), 77 calls (0.56 vs 0.46), and the other 8 spots move by 0.02 or less. Shows from hands
  stored before v1.8.27 are added once from the stored hands (`tagJamShows`, flag `db.jamTagged`; on all logs it finds
  the same 11 shows as replaying the raw events). Simulator, live budget, v12r regulars, 1,000 deals each, B - A:
  | opponent | table | prior 0.1 | prior 0.3 |
  | --- | --- | --- | --- |
  | xp:deepshove | heads-up | +3.3 ± 11.4; -2.2 ± 4.6 (1,200 warm-up hands) | +41.5 ± 14.0; +18.2 ± 9.7 |
  | xp:deepshove + friends | 3-handed | +17.7 ± 16.8 | +52.7 ± 21.7 |
  | xp:deepshove + friends | 4-handed | | +24.4 ± 14.6; +27.1 ± 20.8 |
  | xp:deepbluff | heads-up | +9.8 ± 8.6 | -0.2 ± 0.5 |
  | plain regulars | heads-up | 0 (all 2,000 the same); 0 (1,200 warm-up) | 0 (all 2,000 the same) |
  | plain regulars | 4-handed | +0.6 ± 11.2 | -0.1 ± 7.6; -10.9 ± 7.0; -2.8 ± 3.8; -2.5 ± 3.6 |
  Pooled at 0.3: with a tight deep shover at the table about +28 ± 6 (five runs), plain regulars 4-handed about
  -3.3 ± 2.3 (four runs, 23-110 of 4,000 hands differ: the 30% tight share folds a few good hands to their wide deep
  jams before any of them is shown). The merge (#110) was on the first five prior-0.3 runs; the 4-handed seeds 936
  and 942-945 came after it.
  With 1,200 warm-up hands the trust is 1.00 by the time hero faces the tight bot (15-18 shows), and A has learned most
  of it from the showdowns too, so B and A barely differ: the read matters while a player's read is young (Mark's
  account was new on 5 Nov). Files: /mnt/project-files/patio-solver/sims/2026-11-05-allin/ (dsl-*, dsl3-*).
  From 20bb (v1.8.30, `DEEP_SHOVE.low` 20; `{ low: false }` is the v1.8.29 rule): every shown all-in re-raise from 20bb
  deep counts toward the trust (each against the fully tight read; before, only shows past 40bb, against the ramp's
  read there), and a player whose shows lift the trust above the prior by a share x of the way to 1
  ((trust - prior) / (1 - prior)) reads at least x of the way tight at any depth from 20bb, not only along the 40-100bb
  ramp (`deepShoveBlend`). A player with no counted shows reads exactly as before; one whose shows say wider than the
  prior keeps the ramp. Found on 6 Nov #21: Mark (trust 0.98 from AKs, JJ, AJs) re-raised all-in to 47.5bb with AQo,
  the ramp gave the tight read an eighth, so QJo read 0.51 and called (real 0.27); now 0.39, a fold. Mark's preflop
  all-ins, all logs: 7 shown, every one top 14% (AKs, KQo, AQs, JJ, AJs, A9o, AQo), at 30-692bb. Shown all-in re-raises,
  all logs (11, reads and shows from earlier hands only; logcheck/jamscore.js in the files below): +1.84 nats over the v1.8.29 rule (Mark's AQo
  0.22 -> 2.00 nats over a random guess, Jagger's 135bb A2s +0.10 once his 25bb Q6o counts, Dew666's AJo -0.04); a
  floor version (log-odds of a 0.05 group prior plus the player's evidence) scored +1.66 but read players without shows
  differently. Of the 14 logged hero decisions facing an all-in re-raise only #21 changes. Simulator, live budget, v12r
  regulars, 1,000 deals each, B - A: tight shover (`xp:tightshove`: the top 8% re-raise all-in 60% from 20bb deep)
  heads-up 50bb +2.6 ± 3.0 (29 of 2,000 hands differ), 4-handed 50bb with friends +3.9 ± 8.1; a bluffier one
  (`xp:shallowbluff`, plus 15% of the top half) heads-up 50bb -5.0 ± 5.8; plain regulars 4-handed 50bb -1.6 ± 2.0 (20 of
  4,000 hands differ), 4-handed 150bb 0 (every hand the same). Pooled about -0.5 ± 1.6: no real loss. Merged on the logs
  (merge bar). Files: /mnt/project-files/patio-solver/sims/2026-11-06-shove20/ (RESULTS.md).
  By depth (25 Dec, `DEEP_SHOVE.byDepth`, **on since v1.9.5**; `input.deepShove: { byDepth: false }` is the rule by trust above, v1.9.4 bit for bit; an object replaces `DEEP_SHOVE_DEPTH`'s numbers; private:
  scripts/2026-12-25-deepshove/, sims/2026-12-25-deepjam/). The trust counts every shown all-in from 20bb on alike, so the friends' wide short ones had taken it to 0: their 100bb+ all-ins read as wide as
  25bb ones (against Mark's 150bb all-in the advice would have called with about 60% of Marwin's hands there; 15 to 20% is right against what he has shown), and a tight player's short ones
  as tight as his deep ones.
  - All 68 all-in re-raises in the hands he was dealt in, to 4,425, 51 shown. Under 45bb 29 shown, 3 of them 88+, AJ+ or KQs: the usual read is right there. 45-60bb: 6, half and half. From 60bb on 14 of 16 (Mark 8 of 8,
    the others 6 of 8), and of those shown because somebody called, a fair sample, 9 of 9. Found after the simulator test and not in these counts: three shown in hands he only watched (AKo at 102bb, AJo at 55, 76s at 49) and
    Mark's 66 at 103bb with 1bb kept behind. With them 15 of 18 from 60bb on (Mark 8 of 9) and 4 of 8 at 45-60bb; the new read and the old one come out even on the four (-0.03 nats).
  - The new read: the share of the tight kind (the top 8%) is m x sigmoid(6 ln(depth / 55bb) + 1.5 u), about 0.02 at 25bb, 0.18 at 40, 0.52 at 60, 0.83 at 100. u (at what depth he turns tight) and m (how
    many of his deepest ones are) are the player's own, learned from his shown all-ins, each at its own depth. Two weak ones at 135bb take his 150bb share from 0.87 to 0.75, six at 25bb leave it alone.
  - Every shown hand scored with the read from before it: +8.7 ± 3.2 nats over today's rule on the 21 since #2500 (45bb+ +5.6 ± 2.4, shorter +3.1 ± 1.9), +0.3 ± 4.1 on the 30 before; +17.1 ± 5.8 over the usual
    read in all. The numbers hardly matter (k 3 to 20, 45 to 70bb: within 2 nats), and leaving a player out of the fit costs 1.
  - Worth, on re-dealt hands (other cards for Marwin in the real spots before #2500, one friend left, exact). Facing one 60bb or deeper (11 spots) the usual wide read, where most friends' trust stands by now
    (0.000 to 0.005), calls 60% and the new one 17%: +10.4 ± 3.3bb a hand dealt there, +15.9 ± 4.1 with the judge's own range moved to the shown cards. Against the trust as it stood at each of those hands (32% called)
    +3.7 ± 2.6 and +5.4 ± 3.2. At 45-60bb (3 spots) +0.7 ± 0.1 and +0.2 ± 0.1 against the wide read, -1.1 ± 0.6 and +0.1 ± 0.5 against the trust as it stood; shorter nothing. With several friends left hardly any
    pick changes (the friend policy has 0.7 of the say there). He faced 20 in 4,425 hands, but only one since #2500.
  - The simulator can't judge it with its friends as they are: at the same 4,188 decisions with 60 to 200bb behind the v19r regulars go all-in over a raise 61 times where the friends did 21 times, and lighter (0.26 and 0.65
    of it 88+, AJ+ or KQs at 60-100bb and from 100bb). `jamBy` (bots.js) fits their all-ins to the logs: with it they go all-in 40 times where the friends did 25 (60bb and deeper, over any number of raises), 0.43 and
    0.73 of it that strong, so still a little too often and too light.
  - Simulator (rule set before the runs, read once, 25 Dec; live budget, the table's stacks, same reads, both picks of a changed answer priced; by Marwin's table sizes): +0.78 ± 0.16 bb/100 with the v19r regulars' all-ins
    fitted (+4.8 SE, needed above +2; 2 / 3 / 4 / 5 players +0.62 ± 0.17, +1.18 ± 0.38, +0.60 ± 0.39, +0.72 ± 0.41; 113 changed answers in 138,400 hands, about 10bb each), +0.86 ± 0.26 with v18r's (needed not below -1 SE).
    Against the v19r regulars as they are, for information: **-0.53 ± 0.20**. That is what it costs against friends who go all-in deep three times as often as the real ones and much lighter, until their shown cards have
    taught it. A win here shows the read works in play from the few cards a player gets to see; the bots' all-ins and the read come from the same logs, so the proof about the friends rests on the 51 shown hands.
  - The gain is with one friend left: +12.1 ± 1.5bb a change (97) and +13.6 ± 3.1 (32, v18r). With several still in it isn't shown to help (looked at after the verdict): -5.7 ± 4.5 (16) and -3.3 ± 1.5 (6).
  - Watch: answers to such all-ins with several friends still in, and any friend who shows weak hands in all-ins of 60bb or more (his own share follows, but slowly: two at 135bb take it from 0.87 to 0.75).
    `kit/newhands/jams.js` lists both. Not covered by the test: decisions after the flop with the all-in friend still in for the main pot (once in 3,946 hands).
  - His logged decisions, v1.9.5 against v1.9.4 from the same inputs (2,534: every one with such an all-in in the hand, and since #2500 all the others before the flop and a quarter of those after it): 55 have any other
    number, all with an all-in over a raise in the hand, and 3 another pick: Q9 into Mark's 178bb all-in with 88 (call to fold, the only one since #2500), QJ and A3 into 48bb ones (fold to call). None with several friends in.

## Thin re-raises with one friend left

- Thin re-raises (25 Dec, `input.pfReraiseEdge`, `PF_RERAISE_EDGE` 0, `firstReraise`; off, it lost in the simulator, closed until new hands): at his first decision, one friend left who has raised, a re-raise that isn't all-in has to beat the call by this many bb in the older solver's own
  numbers, else he calls. It can only turn a re-raise into a call: no new fold, no new or bigger re-raise, no all-in moves. The result carries `reraiseCut` when it acted. Private: sims/2026-12-24-reraise/ (RULE.md, RULE-B.md, VERDICT.txt),
  sims/2026-12-25-reraisesim/.
  - Why it was looked at: 24 re-raises on his own cards since #2500 can't say anything about their size. Re-dealt hands (docs/notes/friend-policy.md, Logged-hand prices) can: any other two cards are as real at his first decision.
  - Half A (hands before #2500, 93 real spots, 651 dealt hands, looked at freely): the big ones (2.6 pots) are right, the call -3.94 ± 0.82bb and every smaller size -1.1 to -2.1. A smaller re-raise is never better (closed). A call in place of the re-raise pays only where the
    older solver's own numbers have the two close: 1.5bb was taken from 14 charges, +1.13 ± 0.58bb a changed hand.
  - Half B (since #2500, 1,117 dealt hands in 93 spots, rule set before, read once): **+0.95 ± 0.31bb a changed hand**, plain price +0.48 ± 0.30; Mark +1.05 ± 0.37, Tada +0.28 ± 0.49, others +0.86 ± 0.88; #2500-3722 +0.29 ± 0.37, #3723 on +1.55 ± 0.47; friends folding 10 points less or more
    +1.13 / +0.68; two players +1.33 ± 0.40, three or more +0.26 ± 0.47. It changes 8.6% of the hands dealt into these spots, about one hand in 200 of all.
  - One number for all friends: 99 of his re-raises in all logs, 32 of them against Mark. Each friend's own fold, call and re-raise rates still make the two numbers it compares.
  - The bots' answers to a re-raise of their open had to be put right before the simulator could say anything: at tables of two they folded 0.83 (Tada's bot) and 0.15 (Mark's), the friends 0 of 14 (3 raised again); at bigger tables the friends fold 0.10 and raise again 0.08 (48). `openRR` in bots.js does it,
    `--fork-spot reraise` plays only the hands that reach the spot.
  - Simulator (61 pieces, rule set before, read once): **lost**, -0.46 ± 0.19bb a changed hand: Mark's bot -0.73 ± 0.22 (343 changed), Tada's -0.65 ± 0.70 (36), the others' -0.28 ± 0.86 (40), tables of three and more -0.04 ± 0.36.
  - So the two yardsticks disagree by 2bb at tables of two, and all of it is in what the re-raise is worth, not the call. Looked into the same evening ("The judge and the bots in re-raised pots" in audits-simulator.md): the friends' real answers to his bets there
    are the judge's, not the bots', and the bots' extra folds move the re-raise by as much as the gap. It stays closed all the same: his own 27 re-raises can't tell the two apart (±4bb). First in line when new hands come.

## Smaller opens against Tada at tables of two

- Smaller opens (25 Dec, `input.pfOpenCap: { tada: { to: 5, under: 0.64 } }`, `PF_OPEN_CAP`, `openCapOf`; **on since v1.9.6**, `false` turns it off): at a table of two, hero first in on the button against the tagged friend, with a chance under 0.64 an open to 5bb or more becomes the biggest raise under 5bb on the menu. In practice 6bb
  becomes 4bb. Nothing else moves: no new raise, none bigger, no limp, no fold, no other table, no all-in, no EV. The result carries `openCut` when it acted, and in the panels' list of options the smaller raise
  takes the big one's place and play share. Private: sims/2026-12-24-button/ (RULE.md, RULE-B.md, VERDICT-B.txt), sims/2026-12-25-opensim/.
  - Where it comes from: the button map. 648 of his spots at tables of two since #2500 with nobody having raised (397 buttons, 254 big blinds over a limp), other cards dealt into each, cut in two by the nets' folds. In half A the raise to 6bb, his usual open, lost to every smaller one under a chance of 0.64: to 4bb +0.67 ± 0.12bb a dealt hand
    (1,978), to 3bb and to the limp a little less; from 0.68 on 6bb is right. Tada +0.83 ± 0.15, Mark +0.28 ± 0.21, others +0.47 ± 0.25.
  - Half B (2,008 dealt hands in 179 spots, rule set before, read once): +0.330 ± 0.107bb a changed hand, plain +0.309 ± 0.110, but only **Tada's +0.517 ± 0.135** (115 spots); Mark -0.01 ± 0.19, others -0.20 ± 0.24. So it is Tada's own number, and Mark and the others keep today's opens until new hands. In time: up to #4050 +0.03 ± 0.14 (mostly the others),
    after it +0.51 ± 0.15. **All of Tada's hands at tables of two come from three sessions on 14 and 15 December.**
  - Why: what he wins after the flop doesn't grow with the pot. Called after an open to 4bb he gets back 0.98 of the pot, about 3.3bb more than his chance alone; after 6bb 0.79 of a pot half as big again, about 2.7bb more. The older preflop solver counts 6% of the pot on top of his chance after either, so it always gains from a bigger pot. Folds before
    the flop don't pay for the size: he wins 1.5bb when the friend folds and about 4bb when called (Tada folds 0.16 to 3.5-4.9bb, 0.21 to 5-7bb, 147 opens).
  - Not the reason, though it looked like one: friends fold 0.20 / 0.31 / 0.47 to his bets after the flop in limped pots, after a raise under 5bb and after one of 5bb or more (191 / 298 / 78 answers). The step from 0.31 comes from raises over a limp; after his button opens it is 0.41 / 0.48 / 0.47 by size, so flat.
  - The rest of the map: the big blind over a limp, a check in place of the weak raise +0.14 ± 0.26 (1,561 hands): nothing, closed until new hands. Limps in place of raises of 2 to 4.9bb: nothing. 3bb in place of a limp -1.45 ± 0.59.
  - The simulator's Tada bot answers his opens as Tada does (0.15 / 0.82 / 0.03 to 4bb, 0.23 / 0.74 / 0.03 to 6bb) once it raises hero's bets as rarely as he does (`raiseSz`, `reRaise`). `--fork-spot open2` plays only the opens at a table of two.
  - Simulator, two rules set before the runs, each read once. First (55 pieces, 25 Dec): Tada's own two-player bot +0.39 ± 0.10bb a changed hand (882, one hand in ten, +3.8 bb/100 at these tables); the usual Tada bot, given his real answers before the flop, -0.05 ± 0.14 (294), not below -1 SE as the rule asked;
    nothing changes at bigger tables or against Mark's bot.
  - Then one more bar, **added after that read** (it could only make the change harder to pass; the reason was written down before the read): his bot folded 0.39 to Marwin's bets after a small open where the real Tada folded 0.43 (44 bets), and folds cost Marwin there. With `openFold` putting that right: **+0.50 ± 0.13bb** (409, 16 pieces). There
    is no further version.
  - What it can't show: all his hands at tables of two come from three sessions, the guard is a bot made for this test, and neither his results nor his answers can confirm half a big blind.
  - **With Tada's seat numbers on (v1.9.7) little of it is left** (26 Dec, rule set before, 14 pieces, read once; private: sims/2026-12-26-openseat/): the same 1,374 dealt hands of half B, both versions with the six numbers for hero's later play and the judge at Tada's own levels: **+0.08 ± 0.12bb** a changed hand
    (plain +0.03 ± 0.13), where they said +0.52 ± 0.14 without the numbers. His own bot said the same: +0.10 ± 0.13. The numbers make the bigger pots worth more, which is what the small open had saved. It stays because it is not worse (the bar was 0), not because it is shown to be better.
  - Off again if the price on 40 or more new button spots against him (with the seat numbers on) is below 0, or if he re-raises the smaller opens over 0.25 by 2 SE. `openCut` in the hand log says which open it was and by how much the older solver had it ahead.

## Smaller opens at bigger tables

- Tried on 26 Dec at tables of three and more and **out for everybody, closed until new hands**: hero first in, today's open to 5bb or more (one dealt hand in four there) as the biggest raise under 5bb. Two halves of real spots with other cards dealt in, rules set before each. Private: sims/2026-12-26-smallopen/.
  - Half A, for the design (859 hands in 344 spots before #2500): +0.22 ± 0.13bb a hand; with Mark still to act +0.31 ± 0.15 (698), without him -0.18 ± 0.24. The candidate it gave: Mark and one or two others still to act, and the older solver has today's open under 0.25bb ahead: +0.48 ± 0.16 a changed hand on the hands it was picked from.
  - Half B, the judge (spots since #2500, fresh cards, read once): **+0.036 ± 0.126bb** (1,221 changed hands in 100 spots; plain +0.057 ± 0.129; the bar was +2 SE); friends folding 10 points more +0.09, 10 fewer -0.02; first half in time -0.08 ± 0.15, second +0.16 ± 0.20. So what half A saw was chance.
  - The form of the switch (`pfOpenCap` entries with `lead` and `left`) was tested bit-identical when off and stays out of the code.
  - Useful later: the simulator's bots fold 5 to 10 points too little to first raises at these tables. One setting a size puts that right (0.29 / 0.41 / 0.52 / 0.44 to 2.5 / 3.5 / 5 / 8bb, the friends the same; sims/2026-12-26-smallopen/bp-open.json).

## Limps in place of raises, first in

- Not built (26 Dec), and closed without a test: the gain is the friend model's own error. First in without a blind at tables of three and more the advice raises, folds, or calls the big blind where it would fold (`limp`); just calling with a hand it raises has never been an option.
  - What the friend model says: at three and four players strong hands lose by the call (-0.8 to -1.6bb) and medium ones are even. At five and more (40 dealt hands in each of his 192 first-in spots there) the call beats today's raise by 0.25bb or more for 1,169 of 2,787 raises, by 0.6 to 0.8bb each, mostly hands of the
    50th to 90th percentile opened to 2.5bb: 0.42 to 0.49 bb/100 over all his hands.
  - What the prices of 23 Dec say about the same options (sims/2026-12-23-preflop/, no new runs): for the limps the model is right (63 hands of `ol`: 0.51 said, 0.55 ± 0.10 priced corrected, 1.16 plain). For small raises first in it is too low, by 0.56 ± 0.15bb corrected and 1.61 ± 0.16 plain for raises to 2.5 or 3bb (330 hands). In
    the 52 hands where it likes the limp by 0.25bb or more over today's raise, that raise was worth 0.65 ± 0.39bb (corrected) or 1.98 ± 0.43 (plain) more than it says, and the limp's lead of 0.48 is gone: -0.1 and -0.9bb. With no margin (123 hands) -0.5 ± 0.24 and -1.0 ± 0.27.
  - By size the model's error for first raises runs from +0.56 (2.5 to 3bb) over +0.18 (3 to 4.4) and -0.23 (4.4 to 6) to -1.84 ± 0.23 (over 6), corrected. The advice doesn't use it for first raises, only for the limp where it would fold and against a raise with several friends left.

## Preflop flop edge

- Preflop flop edge (v1.8.13, `PF_FLOP_EDGE` 0.06, `input.pfFlopEdge`: false turns it off, a number replaces it): at the
  preflop solver's flop leaves hero's realized share of the pot gains 0.06 x t (t = min(1, spr / 4), floor 0.15) for
  every pair of hands. Audit thread, 4 Nov: every hero decision of all logs replayed with reads from earlier hands only
  (/mnt/project-files/patio-solver/audit-2026-11-04/, NOTES.md, scripts/). TD error = EV at hero's next decision (or
  what came back) minus chips put in minus the EV of the action taken. Main's EVs are on target overall (+0.21 ± 0.68 bb
  a decision, 1,018 decisions), but preflop raises sit below the flops they lead to: opens and isolation raises
  +4.7 ± 1.2 bb (z 3.8, n 86), median 0.25 of the flop pot. On the v7 bots (`--diag`, test/sim/td.js) about half that
  (+0.14 of the flop pot after a raise, +0.20-0.30 after a call) with the postflop side on target against what came
  back, so the leaves miss that hero's postflop play exploits the reads. Simulator, live budget, v7 bots, B - A
  (pfFlopEdge 0.06 vs 0, `raisePrice` off in both): 4-handed +68.2 ± 24.6 and +40.3 ± 27.9, 5-handed +74.7 ± 19.7,
  6-handed +45.4 ± 18.6, 3-handed +50.2 ± 25.8, heads-up +42.0 ± 24.7 (pooled +55 ± 9; mostly hands B plays that A
  folds, +63 ± 12 of the 5-handed run, button and blinds, weak to good hands; strong and premium about -3). Fresh seeds,
  v1.8.13 against main (B {} vs A `{"raisePrice":false,"pfFlopEdge":false}`): 5-handed -7.2 ± 24.3 and +28.9 ± 23.1,
  4-handed +40.1 ± 21.2, 6-handed +46.1 ± 19.7 (v7 live pooled +30 ± 11), 4-handed phone -4.4 ± 24.9, 4-handed on the
  v6 bots +81.5 ± 24.5; all twelve runs pooled about +44 ± 7. The short-raise change alone (below) changed 1 of 1,000
  simulated hands. 0.10: 4-handed +94.0 ± 30.0; 0.15: +107.0 ± 35.2 with
  hero's VPIP / PFR 45 / 33% -> 76 / 65% (0.06 at 5-handed: 35 / 25% -> 43 / 32%). The bigger sizes are not taken: bots
  never adapt to a hero who raises two hands in three, the friends might. On the logs 0.06 changes 76 of 499 preflop
  decisions (fold -> raise 25, call -> raise 11, fold -> call 10, check -> bet 8; folds 51% -> 43%), 0.10 150. Tried:
  implied odds at the leaves (`pfImplied`, simulator only; s -> s + implied x t x (s - 0.5)): 0.5 lost -55.3 ± 18.0
  (4-handed) and the preflop gap did not close. At 4-handed the edge moves hero's VPIP / PFR 44 / 33% -> 54 / 42%.
  Multiway spots take 0.10 since v1.8.32 (0.14 in v1.8.36-38, below; `PF_FLOP_EDGE_MW`, `pfFlopEdgeFor`;
  `input.pfFlopEdgeMw: false` gives them 0.06 again, a number replaces it; `pfFlopEdge: false` is no edge anywhere and
  a pfFlopEdge number with no pfFlopEdgeMw sets both): the preflop solver's field spots (opens with 2+ to act, limpers, callers). Clean full-log
  TD audit (6 Nov, 2,167 decisions, reads from earlier hands; sims/2026-11-06-ablation/ RESULTS.md section 2): with 0.06
  preflop raises still came back above their EV at the next decision, multiway +3.18 ± 0.96 bb (unopened +3.28, over
  limpers +3.83; weaker raises, equity 0.25-0.35, +3.5 ± 1.7, n 25) against heads-up +0.66 ± 0.48; multiway checks over
  limpers +1.43 ± 0.63, multiway calls +1.9 ± 1.0 (but calls under 0.25 equity +0.05 ± 0.49, n 41: on target). Simulator,
  v12r regulars, live budget, 1,000 deals each, 0.10 vs 0.06: 3-handed +61.6 ± 31.0, 4-handed +38.9 ± 29.7 (2,652 of
  4,000 hands the same), 5-handed +38.4 ± 27.8; pooled about +45 ± 16, good hands most (+12 to +31 each run), weak hands
  +3 to +17. On the logs it changes 114 of 626 multiway preflop decisions (0.09: 91, 0.12: 154): 36 folds become raises
  (first-in opens like J4o and Q2o 3-handed, 89o and T7s 5-handed, K5s and A5o 6-handed), 12 folds become calls (mostly
  small-blind completes with junk), 16 calls become raises, 38 raises change size. The edge is the same for every hand,
  where the audit's gap is in raises and medium hands, so weak hands' calls get about 0.4bb more than the logs support;
  a per-hand edge is an idea. Not per player: it is hero's edge against a field, and by opponent nobody's TD gap is
  outside 2 SE but Marker's postflop (n 15). Files: sims/2026-11-06-edgemw/, ablation/scripts/ (premw-edge replays).
  0.14 in v1.8.36-38, back to 0.10 since v1.8.39 (`pfFlopEdgeMw: 0.14` is the v1.8.36-38 rule). Simulator, v12r regulars, live budget, 1,000
  deals each, 0.14 vs 0.10 (pooling rule set before the runs: merge above +1.5 SE): 3-handed +55.6 ± 28.5 (seed 10811;
  small blind +43.7 ± 17.3) and +16.1 ± 29.3 (10814, run on the v1.8.36 branch), 4-handed +23.0 ± 30.4 (10812; big
  blind +38.6 ± 13.7), 5-handed +19.6 ± 30.3 (10813); pooled about +29 ± 15, all four up. Hero's VPIP / PFR in the
  simulator 4-handed 57 / 44% -> 67 / 55% (weak hands 29 / 10% -> 41 / 24%), 3-handed 75 / 58% -> 83 / 69% (the button
  opens 93%). Marwin's real numbers on 6-7 Nov at 0.10: 4-handed 51-56 / 37-47%, 3-handed 55 / 39%. On the logs (frozen
  captures, 736 multiway preflop decisions, mix off) 111 change, 77 in kind: 39 folds become raises (opens like 52o on
  the button 3-handed, Q2o, 96o and J2s 5-handed, K4o and K2o early 4-handed), 19 calls become raises, 10 folds become
  calls (big-blind and small-blind defends with junk like T3o, K3o, 94o), 8 big-blind checks become raises; 34 change
  size. The bots don't adapt to a hero who opens nearly every button hand; the friends might, and their reads (vsOpen,
  3-bets) would follow only as their own counts move. Whole-hand results don't confirm the TD gap on the logs (what came
  back minus the EV for multiway raises at 0.06: about -1 ± 2.5bb, n 175, far noisier than the TD's +3.2 ± 1.0), so a
  real loss would show first as friends defending and 3-betting hero's opens more. Files: sims/2026-11-08-edgemw14/.
  Against a light 3-bettor (red team, 8 Nov: `xp:3bet` + friends, re-raising a single raise with 60% of the top 45% of
  hands that would fold or call; its read follows its own counts as a friend's would), 0.14 vs 0.10, live, 1,000 deals
  each: 3-handed +67.3 ± 34.0 (seed 10861; VPIP / PFR 72 / 54% -> 81 / 66%), 4-handed -1.1 ± 34.0 (10862; 57 / 43% ->
  67 / 54%); pooled about +33 ± 24, no loss. Hero folds 3% to a re-raise after raising in both; B's extra opens that got
  re-raised (A had not raised) add +17.8 ± 16.9 (4-handed) and +9.4 ± 11.8 (3-handed). On the logs (to 6 Nov, frozen
  captures) hero's 42 continues against a re-raise after raising came back -5.9 ± 6.0bb at the next decision (#948's
  call of Mark's deep shove alone -194bb), so no fold leak shows there either. Files: sims/2026-11-08-edge3b/.
  Back to 0.10 (v1.8.39, 8 Nov night). Rule set before the last runs: pool every 0.14-vs-0.10 run and go back to 0.10
  unless the pool stays above +1 SE. Two night checks of the night's merges together (main b996174, v1.8.36-38, against
  v1.8.35; the edge is most of what changed preflop): 3-handed -34.1 ± 32.3 (seed 10891; medium hands -27.0 ± 17.5,
  premium -9.0 ± 4.4), 4-handed -14.7 ± 36.8 (10892; fold -> call -9.6 ± 5.1, junk defends from the small blind). Two
  fresh direct runs, 0.14 vs 0.10 on main: 3-handed -8.2 ± 30.9 (10911), 4-handed -2.2 ± 33.3 (10912). The four new runs
  pool about -15 ± 17, all eight about +10 ± 11 (0.9 SE; the six direct runs alone +19 ± 12). The first four were the
  ones the merge picked, so they lean high. Hero's VPIP / PFR at 0.14 in the re-tests: 3-handed 84 / 70% (button 91%,
  weak hands 71 / 48%), 4-handed 70 / 57% (weak 47 / 26%). Files: sims/2026-11-08-night/, sims/2026-11-08-edge14b/.
  v1.8.32 as a whole (this, the per-player hero-pot and river-raise tilts) against v1.8.31, v12r regulars, live budget,
  1,000 deals each: 4-handed +33.3 ± 29.2 (1,380 of 4,000 hands differ), 5-handed +116.1 ± 32.5 (1,232 of 5,000; button
  +41, every hand group but strong up); pooled about +70 ± 22. Files: sims/2026-11-06-v1832/.
  v1.8.35 against v1.8.31 (the day's merges together: v1.8.32, v1.8.34's story recentring, v1.8.35's two-player
  preflop), v12r regulars, live budget, 1,000 deals each: heads-up -31.4 ± 30.3, +13.2 ± 26.1, -3.6 ± 30.2,
  -2.8 ± 30.7 and -29.4 ± 33.9 (seeds 9361, 9365-9368; pooled about -8 ± 13, weak hands about -16 ± 7, likely v1.8.35
  against bots that fold to hero's heads-up raises as main reads them), 3-handed +37.5 ± 32.3 (9362), 4-handed
  +28.6 ± 31.7 (9363), 5-handed +81.4 ± 28.1 (9364); 3-5 handed about +52 ± 18. Files: sims/2026-11-06-day/.
  Tried and dropped (6 Nov night): the heads-up edge at 0.10 too (`{"pfFlopEdge":0.10}`), since two-player small-blind
  opens still came back +1.50 ± 0.58 bb above their EV (n 136) on v1.8.35. v12r regulars, live budget, 1,000 deals
  each, rule set before the runs: heads-up +29.2 ± 20.0 (seed 9351) and -24.9 ± 27.2 (9352), 3-handed -28.8 ± 28.1
  (9353; big blind -38.1 ± 13.6), 4-handed -5.1 ± 18.8 (9354); pooled about -1 ± 11. No win, so 0.06 stays. Files:
  sims/2026-11-06-edgehu/.
  Tried and dropped (8 Nov night): raise-or-fold, a separate edge at the flop leaves after hero's raise was called
  (`input.pfFlopEdgeAggr` at the field solves, `pfFlopEdgeAggrHU` heads-up; simulator options, off, bit-identical when
  unset), 0.18 there with 0.10 at every other multiway leaf, against 0.14 everywhere (then main). On the logs it changes 48 of 736
  multiway preflop decisions in kind (23 calls become raises, mostly small-blind completes like 42o and 73o raised to
  3.5bb 3-handed; 16 calls or raises become folds). v12r regulars, live budget, 1,000 deals each (rule set before the
  runs: merge above +1.5 SE pooled): 3-handed -30.3 ± 29.5 (seed 10901), 4-handed +10.8 ± 34.6 (10902), 5-handed
  +0.5 ± 28.3 (10903); pooled about -8 ± 18. Hero calls about 15% less preflop with the same raises (VPIP 72 -> 68%
  4-handed). Files: sims/2026-11-08-aggr/.
