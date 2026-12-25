# Tada mode

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Tada mode

- Tada mode (v1.8.79; Marwin, 15 Dec: "Make a tada mode as well"): Mark mode's frame for Tada. T1 and T2 on the flop are on
  since v1.8.80 for the account tagged Tada alone (Marwin, 15 Dec, for the rematch: "Yes just for tada", "Just turn it
  on"), the version tested below, which won on the Tada bot and failed the guard; every other player's advice is unchanged.
  Since v1.8.81 each waits for 20 of his own answers and T2 reads its own list (below: the gate passed the guard).
  `input.tadaMode: { checkedTo: false, foldBefore: false }` is v1.8.79 (no part), `{ checkedTo: { min: 0 }, foldBefore:
  { streets: [3], min: 0, list: 'ans' } }` v1.8.80. Plan:
  analysis/2026-12-15-tada-plan.md (parts F1-F4 and T1-T5, the Tada bot, the card-pinned replay, the rule in 6.5).
  - The tag: `db.profiles.tada`, as Mark's (`profileOf` 'tada', links and splits carry it, Link reads "This is Tada",
    "Tada mode" badges, reads files and the site backup). First start (`seedTada`): the read group with the most hands,
    100+, that has used one of `TADA_SEED.names` (PrimeTada, Tada, Tader, PrimeKokomi, PrimePrime, 45suit; case ignored)
    more than Mark's names. A group is in one mode only; tagging it by hand moves it out of the other.
  - Engine: `tadaModeOf(input)`, `TADA_MODE.parts` { checkedTo true, foldBefore { streets: [3] }, huPre false, lines false }
    (all false in v1.8.79). With the tag on and
    every part off the advice is bit-identical (test "Tada mode: ... with no parts the advice is identical"; bench --ref
    main: all same). The result's `tadaMode` { parts, used } and the hand log's `advice.tadaMode` say what a part did.
  - Lists kept for every player (data only; stored hands fill them in once, both panels): `tally.showWin` (F2, pots won
    without a showdown and whether shown; `SHOW_WIN`, `showWinRate`: Tada showed 84 of 86; db.swTagged), `tally.open` and
    `tally.ans` (F3, every chance to open the betting after the flop, first to act or checked to, and every answer to a
    bet or raise, by where they stood on the street: not acted, checked, bet, called; each with the read's P(bet) / P(fold)
    then; db.oaTagged), `tally.ansHero` (v1.8.81: the answers of `tally.ans` given to hero's bets heads-up, kept apart,
    newest 240; db.ahTagged), `tally.lineShows` (F3, shown
    hands after the flop with their line and TILTS log-likelihoods), `tally.pf2` (F4, preflop at two-player tables;
    db.p2Tagged).
  - Parts, each its own switch (`input.tadaMode: { part: true }` or an object of its fields): T1 `checkedTo` (Mark part 2's
    code, `TADA_CHECKED` {k 10, guard 0.5, min 20}: his bet rate after hero's check from his own tally.chkTo, one way, value
    only, once he has 20 chances on the street), T2 `foldBefore` (`TADA_FOLD_BEFORE` {sd 0.5, streets [3, 4], min 20, list
    'ansHero'}: hero first to act against him alone, his fold before acting moved down by an offset from his own
    tally.ansHero cell 'u', once it holds 20 answers on those streets), T4's read `huPre` (`TADA_HU_PRE`: his preflop raise
    and fold at two-player tables from tally.pf2), T3 `lines` (`TADA_LINES`: his big third barrels at his own shown tilt,
    folds first).
  - Simulator: the Tada bot (test/sim/README.md "Tada bot, v19r-tada"; `run.js --tada ID` tags a profile's seats as
    Tada). A tagged profile sits only where the bots name it (`--bots home:tada`, `home:f5,friends`): `--bots friends`
    leaves the tagged id out of the draw.
  - T1 + T2 on the flop (B `{"tadaMode":{"checkedTo":true,"foldBefore":{"streets":[3]}}}` vs main; live budget, the
    table's stacks; 6.5's rule set before the runs): same reads on the Tada bot +16.4 ± 3.0 bb/100 (+5.5 SE, 4,000 deals;
    flop checks that become bets with both parts +10.1 ± 1.6; the rule's weak-bet clause 34, 33 of them mixed-pick flips
    and one 0.446 thin value bet: met in spirit), classic on the Tada bot +23.6 ± 7.3 (+3.2 SE, 6,000), the seeded-read
    run (his real tally before 14 Dec, his stacks) +7.3 ± 3.8, the card-pinned replay of his 40 changed picks on the Tada
    bot +146.3 ± 59.6bb (T1's 11 +91.5 ± 33.9; T2's 29 +32.1 ± 39.1). The guard failed: v19r with f5 seated and tagged,
    3-handed -4.7 ± 3.3 (2,000), 4-handed -4.3 ± 5.2 (1,216), 5-handed -4.8 ± 2.2 (960); pooled -4.7 ± 1.7 (-2.7 SE;
    235 of 4,176 deals differ). So both stayed off in v1.8.79; Marwin turned them on for Tada alone in v1.8.80.
    - Where the guard's loss is: the parts' own spots -1.7 ± 1.7 bb/100, all on f5's young lists (6-19 answers after 300
      warm-up hands; the Tada bot's 40+), and the classic run's drift after them -2.9 ± 1.3. Against a player without the
      habit, a one-way part on a short list applies whenever its noise points the part's way. At the table Tada's lists
      were young too (T1's count at his 88 replayed uses: median 17, 58 under 20; T2's median 32); they only grow.
  - The 20-answer gate (v1.8.81, `min` 20 on both parts, T2 on `tally.ansHero`; sims/2026-12-15-tada-gate/ CHUNKS.md).
    - T2's list could never fill: `tally.ans` keeps everyone's answers to everyone's bets, newest 240, so at a table of
      three or more only 10-15 of a player's answers to hero heads-up stayed in it (5-handed 3-7), however long the reads
      ran. `tally.ansHero` keeps those answers apart.
    - Guard redone with warm-ups long enough for f5's lists to reach 20 (1,200 hands 3-handed, 2,400 at 4-5 handed), B the
      gate vs A no part, live budget, the table's stacks; rule set before the runs (not below -1 SE with the parts acting
      at 100+ decisions, an early look at half): 3-handed +1.8 ± 4.7 (1,800 deals), 4-handed -0.5 ± 4.2 (1,000), 5-handed
      +1.5 ± 3.0 (800); pooled +1.0 ± 2.2 (+0.5 SE), the parts acting at 853 decisions, every one on a list of 20+. It
      passed, so the gate is on.
    - Tada's own lists were full already (last logged decision, 15 Dec 05:44 UTC: chances 23 / 35 / 34 by street, 64 flop
      answers in T2's cell), so his advice is v1.8.80's; the gate keeps a young list (a new account of his, a mis-tag) from
      acting. What the gate costs on the Tada bot while his lists are young was dropped from the test for that reason.
  - His betting by seat (24 Dec, `input.policy: { seat: { tada: true } }`, `FP_SEAT`, **off: it failed its guard**; private: sims/2026-12-24-tadaseat/ RULE.md, RULE-SIM.md): the friend
    policy has one level of opening the betting for each friend. Tada's isn't one level. Alone with Marwin since #2500 he bets first to act 0.65 / 0.73 / 0.66 of the time (flop / turn /
    river) and after Marwin's check 0.23 / 0.03 / 0.49; the policy with his own offset says 0.55 / 0.52 / 0.60 and 0.57 / 0.46 / 0.58.
    - What it costs: T1 puts his own rate in after Marwin's check on the street being played, for made hands and only downwards. Nothing did so for the later streets the policy looks
      ahead to, or for **what his check says**: he checks the turn behind with strong hands too, the policy takes them out of his range. After a turn that was checked through he folded
      to Marwin's river bet 6 of 30 times where the policy says 0.40 (-2.3 SE); after a turn that was bet 0.54 of 46 where it says 0.45.
    - The switch: six levels of his own (first to act `f3` to `f5`, after hero's check `l3` to `l5`), alone with hero only, each the fit on his remembered decisions of that kind (`tally.fpBet`, whose
      entries carry the seat and street as `s` since then; lists filled by an older version are filled once more, `db.fpTagged` 2), prior none, sd 1, on top of his general offset.
      The policy uses them wherever it asks: this street, the later ones, what his checks and bets so far leave of his range (`fpFacePost`, k 2). It says 0.63 / 0.67 / 0.66 and 0.41 / 0.20 / 0.51 then,
      +44.7 nats in time order over his decisions. For nobody else: Mark -3.6, the others -4.4 (sd 0.5: +4.1 and -0.1).
    - It changes 107 of his 1,007 logged picks against Tada since #2500: weak river bets that become checks, turn bets that become checks, strong river checks that become bets.
      Priced (rule set before, read once, the nets corrected at that spot): +0.071 ± 0.051bb a decision (plain +0.083 ± 0.055), flop +0.046 ± 0.024, turn +0.189 ± 0.097, river -0.021 ±
      0.161, no weak bet the older solver didn't make; since #3900, where both of Tada mode's parts act too, +0.030 ± 0.030. The same hands showed the habit, so that is a check. The proof has
      to come from the simulator: Tada's own two-player bot, and the plain bots, who must not lose by it (RULE-SIM.md).
    - **The first version failed** (25 Dec, 124 pieces, rule set before, read once): Tada's own two-player bot +19.1 ± 1.8 bb/100 (st), but the usual Tada bot with the tag -1.93 ± 1.29 at tables of two, three and four, -1.5 SE where not
      below -1 was needed (two players -0.5 ± 1.3, three -4.6 ± 3.5, four -0.9 ± 0.7). His bot was built with this very habit, so st shows what the numbers do where the habit is there, not that he has it.
      Reopened once, for tables of two only: `{ tada: 2 }`, private sims/2026-12-25-tadatwo/ (RULE.md); off until that is decided.
    - Not in it, a lead for new hands: what happened the street before. First to act he bets again after a bet that was called 0.89 on the turn and 0.92 on the river (45 and 49 times; the
      policy with the six levels says 0.69 and 0.68), leads the turn 0.75 after calling a bet (53; 0.41) and the river 0.28 after a turn that was checked through (18; 0.60). Three more levels for that
      add +9 nats in time order to the six (sd 0.7), and nothing for Mark or the others.
    - The nets that price the logged hands have the same blind spot (Logged-hand prices), so they had to be corrected there first. Two earlier looks at related ideas, both judged by the
      uncorrected ones: the habits package (22 Dec) and his leads by seat (24 Dec).
  - Files: /mnt/project-files/patio-solver/sims/2026-12-15-tada-t1t2/ (CHUNKS.md, pool.js, firstdiff.js, run-mini.sh),
    sims/2026-12-15-tada-gate/ (CHUNKS.md, pool.js, run-gate.sh, look1.txt, final.txt),
    sims/2026-12-15-tada-var/ (the variants, seeded reads), scripts/2026-12-15-tadamode/ (captures, solves, bot fit),
    scripts/2026-12-15-tada-replay/ (README.md: R1-R4, the card-pinned replay).
