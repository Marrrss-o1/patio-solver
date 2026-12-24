# Mark mode

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Mark mode

- Mark mode (v1.8.56; Marwin, 9 Dec: "a thing for specifically playing with him, so everything is custom, and it is turned
  on when it detects the same account, or when it asks me to link and I link it to this"): settings for Mark alone, each
  built from his own hands. Plan: https://claude.ai/artifact/9JHChZN6mY6JUTAfaG5iH8; the analysis it builds on:
  analysis/2026-12-08-mark.md.
  - The tag lives in the reads, never in the code (the repo is public: no account ids): `db.profiles.mark` { ids
    {id: time}, by 'auto' / 'hand', at, off }. `profileOf(id)` is 'mark' for every id in a read group (`groupOf`) that
    holds a tagged id, unless off. So linking an account to his read (the "Same player as the older read?" and "Who is
    this?" questions, or Link reads) turns it on for that account, and splitting one off turns it off for it
    (`markFollowLink`, `markFollowSplit`; splitting off the group's oldest id leaves the rest tagged). Reads files and
    the site backup carry it (every db key but history); Import's rebuild keeps it.
  - First start (`seedMark`, at panel start and each new hand while nothing is decided): the read group with the most
    hands, 100 or more, that has used one of Mark's known names (`MARK_SEED.names`, whole names now or before, case
    ignored: Primechoo, MarkMaodjaoj, MarkMaxMoney, PermPetch, PermPocket, PermPot, MaPokerrk, Mark) and doesn't hold hero
    is tagged 'auto', and the panel says so for two hands. Decided once: a profile that exists, even off or moved, is
    never seeded again. Rebuilds (rebuildReads, dropHands) never seed (`tracker.markSeed = false`).
  - Link reads: "Mark mode on / off: <his accounts>" with Turn off / Turn on (`setMarkOn`), and "This is Mark" on each
    account row (`setMark(id, 'hand')`, which moves the tag to that player's group; hero's account and accounts with no
    read are refused). "Mark mode" badges sit on his reads row and on advice made in Mark mode.
  - Engine: solverInput passes `opponents[].profile`; `markModeOf(input)` is on when an opponent is tagged
    (`input.markMode: false` ignores the tag, an object turns parts on or off over `MARK_MODE.parts`). The result
    carries `markMode` { parts, used } (null when off; `used` says what a part did on this decision) and
    `opponents[].profile`; the hand log keeps `advice.markMode` {on, parts, used}, the reads' `profile` and the player's
    `markMode`. With every part off (`input.markMode: { riverAnswer: false, checkedTo: false, riverBets: false }`) the
    advice is bit-identical with the tag on or off (test "Mark mode: with every part off, the advice is identical").
    Each part is its own switch in `MARK_MODE.parts`, fitted on Mark's hands only, in on its own simulator win (the
    Mark bot, test/sim/README.md "Mark bot, v16r-mark", tables pooled above +1 SE; plain v16r with the old Mark bot
    tagged not below -1 SE) with Marwin's OK, or, where the simulator can't judge the part, on his logged hands with
    Marwin's OK (the merge bar's exception; part 3). `MARK=1 npm run test:extension` / `test:mobile` tap "This is
    Mark", check the badges, then turn it off.
  - State (v1.8.76): part 2 is on, parts 1 and 3 are off (`MARK_MODE.parts` { riverAnswer: false, checkedTo: true,
    riverBets: false }; `input.markMode: { riverBets: true }` is the v1.8.68-75 default, `{ riverAnswer: true,
    riverBets: true }` the v1.8.61-67 one, `{ riverAnswer: true, checkedTo: false, riverBets: false }` the v1.8.60 one).
    Parts 1 to 3 went on in v1.8.61 (Marwin, 9 Dec, with all seven parts in front of him: "Both on, merge as v1.8.61");
    part 1 went off in v1.8.68 on its v19r re-check, part 3 in v1.8.76 by its own rule (below). Parts 4 to 7 were
    researched and not built. Watch, from his new hands: part 2 on the turn, where its two simulator runs disagree and his
    logs have the biggest leak; his shown big river bets turning value-heavy again (part 3's list keeps filling).
  - Part 1, his river answers (`MARK_MODE.parts.riverAnswer`, on in v1.8.57-67, off since v1.8.68 (re-check below);
    `input.markMode: { riverAnswer: true }` turns it on):
    at hero's heads-up river decisions with nothing to call against Mark, the river solver reads his answer to hero's
    bet without RIVER_MADE_CALL's floor (made hands no longer call whatever his read says). No-bluff guard
    (`MARK_RIVER.guard` 0.5; Marwin, 3 Dec: no more river bluffs): when that solve plays a bet or raise 10%+ of the time
    with hero's equity against his range under 0.5 (`rangeShare`), the advice is main's solve (`used.riverAnswer`
    'guard', else 'on', with `used.eq`). So the part can only turn bets into checks or change their size where hero is
    ahead of his range; main's own bluffs stay as they are. Multiway rivers, the turn solver's river subgames and the
    lookahead keep the floor.
    - Why (analysis/2026-12-08-mark.md; scripts/2026-12-09-markmode/p1score.js): since 21 Nov the floor made 72% of his
      range call hero's 25bb+ river bets, and 31% did (n 16). Over his 118 heads-up river bets with nothing to call
      (frozen captures re-solved on main with and without the floor) the read without the floor scores -80.6 nats
      against -84.9 (predicted fold 0.37 / 0.32, done 0.37); 1-8 Dec -21.5 against -27.0 (done 0.69); 25bb+ -18.5
      against -23.0; under 8bb -36.6 against -36.1; to 11 Nov -39.1 against -37.6 (the floor fitted him then). A bet-size
      term on top (his own fold by bet size in big blinds) added nothing (within 1 nat), so it was left out.
    - Log replay (scripts/2026-12-09-markmode/: caprv.js, solvep1.js, p1an.js; all 351 heads-up river decisions against
      him, frozen captures, computer budget, mix off): 7 of the 242 with nothing to call change pick, none of the 109
      facing a bet; the guard kept main's solve at 44. Two pot-size bets become checks (#977, trips 48bb into 48bb: he had a pair
      of kings and called Marwin's 20bb; #3294, KJo's 49bb, 8 Dec #123: he had fours full and called) and five get
      smaller (#479 60bb -> 20bb, he had two pair; #2316 32bb -> 21bb, he had a full house and raised; #997 16 -> 8bb,
      he had a flush and raised; #1288 66 -> 43.5bb; #2655 10 -> 3.5bb, he folded).
      On the shown cards those seven favour it, in hindsight: in four he held the better hand (#479 two pair over A8's
      pair of aces, #997 a flush over trips, #2316 a full house over two pair, #3294 fours full over trips), #1288 was
      the same straight, #2655 he folded, and #977 gives up a value bet a worse hand may have paid.
    - Simulator (the Mark bot; live budget, 25 cloud chunks of 250 deals on fresh seeds, B the part on vs A Mark mode
      with no part; rule set before the runs: in if the Mark-bot tables pool above +1 SE and the plain v16r tables, the
      old Mark bot tagged, are not below -1 SE; tables pooled by inverse variance): Mark bot heads-up +0.9 ± 16.8,
      3-handed with friends -8.9 ± 15.1, 4-handed +13.4 ± 6.5 (70 of 1,000 deals differ), heads-up 300bb -36.3 ± 27.9;
      pooled +7.2 ± 5.5 (+1.3 SE, 4,000 deals). Plain v16r heads-up -44.0 ± 28.0, 3-handed +3.3 ± 17.5, 4-handed
      -10.4 ± 16.9; pooled -10.2 ± 11.1 (-0.9 SE, 2,250 deals). So it is on, by a hair and not on its own spots:
      - Weighted by hands the same tables give -4.0 ± 7.6 (Mark bot) and -13.3 ± 11.4 (plain); the pass rests on the
        4-handed table's small SE.
      - The part's own spots (hands whose first difference is a river decision with nothing to call; everything else is
        reads drifting apart afterwards) add -2.2 ± 4.4 on the Mark-bot tables (95 of 11,000 hands: bets that become
        checks -2.6 ± 2.7, smaller bets +0.3 ± 3.5) and -0.9 ± 5.7 on the plain ones (67 of 6,750). The 4-handed gain is
        drift (its own spots +0.4 ± 3.0, 13 hands).
      - So the simulator can't see a part this small (about one river decision in thirty): read it as no real loss, with
        the logs for the direction. Watch his calls of big river bets with medium hands; if they come back, the floor
        fits him again and the part goes off.
      Files: /mnt/project-files/patio-solver/sims/2026-12-09-markriver/ (RESULTS.md, CHUNKS.md, pool.js, firstdiff.js,
      ownspots.js).
    - Re-checked on the v19r bots (11 Dec, after riverValue, the same idea for everyone, lost on them; coordinator's ask
      under Marwin's 24h autonomy): f1, v19r's regular fitted on his hands since 21 Nov, tagged as Mark (`--mark f1`);
      live budget, the table's stacks, 22 cloud chunks on fresh seeds, A `{"markMode":{"riverAnswer":false}}` vs B main;
      rule set before the runs: off if the tables pool below -1 SE, unless f1 pays value bets more than he does by z 2 on
      his 25bb+ river folds or his callers' strength (then a second run on a bot refitted on his river answers).
      - Table check of f1 as Mark (before any chunk reported): his heads-up folds to Marwin's 25bb+ river bets 0.667 (18),
        f1 0.439 (41), z -1.7; his callers' strength 0.71 (23), f1 0.65 (98), z -1.2. Both lean against the part, neither
        reaches z 2.
      - Result: heads-up -8.5 ± 2.9 (9,000 deals), 3-handed -1.3 ± 3.5 (3,000), 4-handed +1.8 ± 5.3 (1,600); pooled
        -4.5 ± 2.1 bb/100 (-2.2 SE, 13,600 deals; by hands -4.6 ± 2.1), so it went off. Its own spots (first difference a
        heads-up river decision with nothing to call) -3.2 ± 1.0: value bets that became checks -2.4 ± 0.8, smaller
        -0.9 ± 0.6.
      - Why (truth dumps): the part reads f1 better (folds to value bets with 0.85+ equity read 0.34 / 0.53 out of / in
        position, done 0.40 / 0.61; main 0.29 / 0.46 against 0.42 / 0.63) and its bets came back on their EV where main's
        were 3bb under, but out-of-position checks with 0.85+ equity come back 3.8-3.9bb under their EV in both arms, so
        each bet it turned into a check swapped one over-rated play for another and lost the bet's value. riverValue's
        lesson again: a river fix has to move the folds, the callers' strength and the checks together.
      - Against Mark at the table the read does over-rate value bets (Marwin's river bets against him came back 8.2 ±
        2.6bb under their EV, n 86; against f1 3.6 ± 1.5), but nothing in his logs says the checks are any better.
      Files: /mnt/project-files/patio-solver/sims/2026-12-11-markriver-v19r/ (RESULTS.md, CHUNKS.md, tc/).
  - Part 2, his bets when hero checks to him (`MARK_MODE.parts.checkedTo`, on since v1.8.61 with Marwin's OK, 9 Dec:
    its first simulator run fell just short of the bar and the value-only version's run passed it;
    `input.markMode: { checkedTo: false }` turns it off, an object sets `k` and `guard`): with hero first to act
    against Mark alone after the flop, holding a made hand ahead of his range, the rate he bets the street at after
    hero's check (the lookahead's current street, the river, turn and flop solvers' fixed strategies) is his own count
    for that street with `MARK_CHECKED.k` 10 chances at the read's rate behind it (`markCheckedRate`), and only when
    that is lower than the read's. His ranges and the rest of the read stay. The result's `markMode.used.checkedTo` is
    { rate, read, n, ahead } where it applied.
    - One way only: a lower rate takes value from checking strong hands (they bet instead) and adds none to betting
      weak ones, so the part adds value bets and no bluffs (Marwin, 3 Dec). The two-way version also added small stabs
      with weak hands where he bet more than read (11 of its new bets to 6 Nov had 0.18-0.48 equity).
    - Value only (v1.8.59, `MARK_CHECKED.guard` 0.5; `{ guard: 0 }` is the v1.8.58 rule): the part applies only when
      hero's made hand beats half or more of his range on the board (`rangeShare`, `used.ahead`). Behind his range the
      advice is main's, bit for bit, so the part can't add a bet with a weak hand. Without it a weak hand's check gained
      a little (he bets less, so it sees more free cards), which moved near ties both ways: in the first simulator run
      202 of the 1,076 checks that became bets had under 0.5 equity (94 under 0.3), and all of the gain was at 0.7+.
      On his logged hands the guard keeps every one of the 27 checks that become bets and drops 5 of the 7 bets that
      became checks (below).
    - The list: `tally.chkTo` { n street, y 1 bet / 0 check, t }, kept for every player, newest 240, out of decay,
      merged over linked ids by time: a chance to bet (nobody's bet in) after hero checked that street with only the
      two of them left. Stored hands fill it in once (`tagChkTo`, `db.ctTagged`, both panels; the phone and the
      computer keep the newest 1,000 hands). All logs: 459 chances over 29 accounts, the same from the stored hands as
      recorded live for every account; Mark 242 (flop 15 of 69, turn 27 of 96, river 33 of 77).
    - Why (analysis/2026-12-08-mark.md finding 4; scripts/2026-12-09-markmode/p2/): the read keeps one bet rate a
      street. His first-to-act turn bets went 0.17 -> 0.60 -> 0.51 -> 0.53 of his chances by period and took the read
      with them, while his bets after Marwin's check stayed low: on the flop and turn since 21 Nov he bet 17 of 78
      (0.22) against a read of 0.41 (z -3.5); to 11 Nov 25 of 90 against 0.21; the river is on target throughout (0.43
      against 0.45, n 77). So strong hands were checked to him for a bet that seldom came: after Marwin's 19 turn checks
      with 0.7+ equity he bet once.
    - In time order (each of his 242 chances from his earlier ones, p2cell.js): +4.7 ± 2.2 nats over the read (flop
      +1.8, turn +2.9, river 0.0; to 11 Nov -0.7, 21-30 Nov +1.8, December +3.6). k 5 / 20 score +4.6 / +4.6, the
      newest 60 a street +4.4, a log-odds offset on the read -1.7 to +3.1.
    - Not built: his own bet odds by street and by who bet the street before (INITIATIVE's table fitted on his hands,
      marktable.js). They predict his next chance to open the betting far better (+51.5 nats over 2,545 in time order;
      the group's fixed odds -0.6), but not in the engine: his shown hands score -1.3 ± 4.6 nats (794 shows), and of his
      1,475 heads-up decisions after the flop 206 picks change with what came back no closer to the EVs (-0.92 ± 0.83
      -> -0.83 ± 0.82 a decision) and more strong hands checked on the turn, not fewer (21 -> 26 of 50; solvem.js,
      p2an.js). The leak is the one cell, his bets after hero's check, which the role odds barely move.
    - Log replay in time order (solvec.js, p2can.js: the 632 heads-up decisions after the flop where Marwin is first to
      act against him with nothing to call, frozen captures, live budget, mix off, his list from earlier hands only):
      the part applies at 384 and 36 picks change. 27 checks become bets, every one with 0.56+ equity (flop 11, turn
      14, river 2; all since 26 Nov); 7 bets become checks (equity 0.21-0.59); 2 turn bets get bigger. By the part's
      EVs the changed picks gain 0.82 ± 0.17bb each, by main's they lose 1.01 ± 0.21. What came back against the
      check's EV, over Marwin's 245 checks there: +0.20 ± 1.57 (main) and +0.70 ± 1.53 (the part); with 0.7+ equity
      (n 50) -6.41 ± 6.49 and -3.88 ± 6.32; on the turn (n 19) -20.04 ± 10.74 and -17.21 ± 10.31. Of the turn checks
      with 0.7+ equity 9 of 21 become bets; the 7 of those Marwin checked came back 15.9 ± 5.5bb under the check's EV.
      With the guard (v1.8.59): the part applies at 201 and 30 picks change, the same 27 checks that become bets, 2
      bets that become checks and 1 bigger turn bet; Marwin's checks with 0.7+ equity against the part's check EV
      -3.88 ± 6.32 as before.
    - Limit: it closes a small part of that gap. With 0.7+ equity on the flop and turn since 21 Nov he bet 3 of 31
      after Marwin's check where his own rate says 0.30. Not card removal (blk.js: taking his cut-offs from his whole
      range and removing hero's cards afterwards moves the modelled bet rate by 0.01), and too few hands to build
      on. Watch it.
    - Simulator, first run (v1.8.58, no guard; the Mark bot, which bets less when hero checks to it heads-up as he
      does; live budget, 25 cloud chunks on fresh seeds, B the part on vs A main; rule set before the runs: on only if
      the Mark-bot tables pool above +1 SE and the plain v16r tables, the old Mark bot tagged, are not below -1 SE):
      Mark bot heads-up 150bb +7.6 ± 10.1 (6,000 deals), 3-handed with friends +0.3 ± 16.4 (2,500), 4-handed
      +11.6 ± 12.2 (1,200), heads-up 300bb +16.1 ± 37.2 (1,200), heads-up 60bb -0.3 ± 10.6 (1,500); pooled +5.4 ± 5.8
      (+0.9 SE, 12,400 deals; by hands +6.3 ± 6.9). Plain v16r heads-up +3.8 ± 8.6, 3-handed +18.1 ± 17.2; pooled
      +6.6 ± 7.7 (+0.9 SE, 2,600 deals). So it stayed off: positive everywhere, and short of the bar by a hair.
      - The part's own spots (hands whose first difference is a decision where it moved his rate) add +4.3 ± 4.7 on
        the Mark-bot tables (2,290 of 29,700 hands): checks that become bets +7.9 ± 3.9 (1,076; flop +5.3 ± 2.5, turn
        +3.5 ± 2.8, river -1.0 ± 0.8), bets that become checks -1.5 ± 1.9 (559), smaller bets -2.6 ± 1.0 (241), bigger
        +0.5 ± 1.4 (414). By main's equity: 0.7+ +4.2 ± 3.4 (766), 0.55-0.7 +0.2 ± 2.4, 0.3-0.55 -0.1 ± 2.0, under 0.3
        0.0 ± 0.8.
      - The EVs against what followed, same spots in both arms: where both check with 0.7+ equity main's EV of the
        check was 5.23 ± 0.52bb above what came back and the part's 3.66 ± 0.51 (n 980); where the part bets and main
        checks with 0.7+ equity (617) main's check came back 1.93 ± 0.65bb under its EV and the part's bet 0.84 ± 0.97
        over. So main over-rates checking strong hands to this bot as to Mark, and the part closes about a third of it.
      - The rate it used: flop read 0.312, own 0.221; turn 0.369 and 0.274; river 0.487 and 0.446. At the table since
        21 Nov the read was 0.41 on the flop and turn and he bet 0.22, so the bot's gap is about half of his.
      - A part of this size (4-5 bb/100 against him) needs about four times the deals to stand 2 SE clear.
      Files: /mnt/project-files/patio-solver/sims/2026-12-09-markchecked/ (RESULTS.md, CHUNKS.md, pool.js,
      firstdiff.js, ownspots.js, tdcheck.js, botrate.js).
    - Simulator, second run (the value-only version, v1.8.59; live budget, 50 cloud chunks on fresh seeds, twice the
      deals, B the part on vs A main; the same rule, set before the runs, these chunks alone, and whatever it says
      stands: no third version): Mark bot heads-up 150bb +13.5 ± 6.6 (12,000 deals), 3-handed with friends
      +1.3 ± 9.8 (5,000), 4-handed -2.1 ± 10.7 (2,400), heads-up 300bb +16.3 ± 24.4 (2,400), heads-up 60bb
      +4.5 ± 7.9 (3,000); pooled +6.8 ± 4.1 (+1.7 SE, 24,800 deals; by hands +7.2 ± 4.6). Plain v16r heads-up
      +7.2 ± 4.9, 3-handed +4.4 ± 7.1; pooled +6.3 ± 4.0 (+1.6 SE, 5,200 deals). So it passes the rule: a simulator
      win, on with Marwin's OK (given 9 Dec: on since v1.8.61).
      - The part's own spots add +3.3 ± 2.8 on the Mark-bot tables (2,954 of 59,400 hands; flop +5.5 ± 2.1, turn
        -1.9 ± 1.7, river -0.3 ± 0.6): checks that become bets +2.4 ± 2.3 (1,766; flop +3.9 ± 1.6, turn -1.5 ± 1.5),
        bets that become checks -0.4 ± 1.0 (432), smaller bets +0.5 ± 0.8 (333), bigger +0.8 ± 1.0 (423). The rest of
        the tables' gain is drift the same way. On the plain tables the own spots are 86 hands (-0.1 ± 1.9).
      - The guard held: of the 1,766 checks that became bets 41 had under 0.5 equity by main's number (the first run
        202 of 1,076) and none under 0.3 (94).
      - The EVs against what followed: where both check with 0.7+ equity main's EV of the check was 4.88 ± 0.38bb
        above what came back and the part's 3.18 ± 0.37 (n 1,962); where the part bets and main checks with 0.7+
        equity (1,202) main's check came back 1.59 ± 0.44bb under its EV and the part's bet 2.08 ± 0.66 over. The rate
        it used: flop read 0.318, own 0.226; turn 0.379 and 0.280; river 0.514 and 0.475.
      - Size: the own spots stand at +1.2 SE, so read it as a few bb/100 against him, probably positive, with the
        mechanism confirmed in both runs. Watch the turn: the two runs disagree there (+3.5 ± 2.8, then -1.5 ± 1.5),
        while his logs have the turn as the biggest leak.
      Files: /mnt/project-files/patio-solver/sims/2026-12-09-markchecked2/ (RESULTS.md, CHUNKS.md, out/).
  - Part 3, how weak his big river bets are (`MARK_MODE.parts.riverBets`, on in v1.8.61-75 on his logged hands with
    Marwin's OK, 9 Dec: no win in its simulator run, and the bot it ran on can't judge its folds, below; off since
    v1.8.76 by its own rule (end of this note); `input.markMode: { riverBets: true }` turns it on, an object replaces
    `MARK_RIVER_BETS` {k 10, cut 0.4, from 15, sd false, folds true} fields): facing Mark's river first bet heads-up,
    where the river solver decides, with 15bb or more of his chips in the pot (CHIP_TILT's line), the weak hands of
    his betting range (beating under 0.4 of all hands on the board) are scaled by m <= 1 so that their share is his
    own: (his weak shows + k x the read's share) / (his shows + k) over his shown river first bets with that much in
    (`markWeakBets`), and only when that is lower than the read's.
    The result's `markMode.used.riverBets` is { rate, read, n, weak } where it applied (with `guard: true` when the
    guard below kept the read's range).
    - One way, and under part 1's guard: a betting range with fewer weak hands folds hero's bluff-catchers, and it can
      make a raise look better. When the solve against it bets or raises 10%+ of the time with hero's equity against
      his range under 0.5 (`MARK_RIVER.guard`), the advice is the solve against the read's range. So the part adds
      folds and no bluffs (Marwin, 3 Dec). Not multiway, not facing his raise, not under 15bb in.
    - Folds only (v1.8.60, `MARK_RIVER_BETS.folds`; `{ folds: false }` is the v1.8.59 rule): where the solve against
      the read's range raises 10%+ of the time, the advice is that solve unless the reweighted one folds at least half
      the time (`used.riverBets.kept` where main's solve was kept). So the part turns calls and raises into folds and
      changes nothing else: a thin value raise stays main's raise. Before, fewer weak hands in his range also made a
      thin value raise look worse than a call, and in the simulator those raises that became calls each lost
      12.7 ± 2.4bb (below); his folds to river raises (part 4) say the same. Tests: over a spread of spots the pick is
      main's or a fold; a fuzz of 475 random river spots gave call -> fold 71, raise -> fold 3, the rest main's pick.
    - Every show counts, at a showdown or after everyone folded (`sd: true` counts showdowns only). Shows after a fold
      are his pick and hold more bluffs (6 of 34 against 2 of 74), so counting them keeps the read from talking itself
      into "he never bluffs" once hero stops calling.
    - The list: `tally.rvBets` { c the two cards, b the board, put the big blinds he had in, sd 1 at a showdown / 0
      shown after everyone folded, t }, kept for every player, newest 240, out of decay, merged over linked ids by
      time: every shown hand whose river action was a first bet (bet, or bet and call of a raise; `firstBet`,
      `addRvBet`). Stored hands fill it in once (`tagRvBets`, `db.rvTagged`, both panels). test/fuzz.js `randomHand`
      takes `reveal` (the players left turn their cards up at the end) for its test.
    - Why (scripts/2026-12-09-markmode/p3/README.md; every shown river first bet of the logs, read and shows from
      earlier hands): at a showdown with 15bb+ in his bet was a weak hand 2 times in 74 where the read's range says
      0.16 (z -3.2; to 11 Nov 0.05 against 0.14, n 21; 21 Nov on 0.02 against 0.16, n 53). Under 15bb in he is on
      target (0.31 against 0.30, n 36), and so is everyone else with 15bb+ in (0.10 against 0.12, n 178). From 0.55 up
      his shown strength follows the read, so the gap is the weak hands alone. Marwin's 13 heads-up decisions against
      his river bets with a bluff-catcher (equity read 0.25-0.45) where his cards were seen faced the better hand all
      13 times (thin value such as third pair).
    - In time order (each show from his earlier ones, p3own.js; cut 0.4, k 10): learning from every show, his
      showdowns score +5.1 ± 1.9 nats over the read (every period up) and his shows after a fold -1.9 ± 1.9; learning
      from showdowns only +5.6 ± 2.4 and -3.9 ± 2.8. A cut of 0.5 scores about +2.8 ± 2.8. The same form on the other
      players' shows gains +2.4 to +2.8, so a version for everyone is an idea for later, outside Mark mode.
    - Log replay in time order (p3cap.js, solve3.js, p3an3.js: the 108 decisions facing his river first bet, 95
      heads-up, 72 with 15bb+ in; frozen captures made through the tracker, so each carries his list so far; computer
      river budget, mix off): the part moved his range at 46 and 8 picks change. 7 calls become folds (#787, #844,
      #1218, #1498, #1657, #1935, #1968; his cards shown in 6, Marwin behind in all 6: +69.5bb) and #1959's raise
      becomes a call. No raise is added and the guard never had to step in; the other decisions are identical. Where
      it applied and he showed (n 36) hero's equity read 0.374 before and 0.301 with it; real 0.292. With a
      bluff-catcher (read 0.25-0.45, n 10) 0.358 -> 0.222, real 0.000; ahead of the read (0.45-0.7, n 7) 0.521 ->
      0.442, real 0.643. Learning from showdowns only changes the same 8 picks. Folds only (v1.8.60; solve3f.js,
      p3an3f.js): the same 7 calls become folds and nothing else changes (#1959 stays a raise; Marwin raised there and
      he folded).
    - Simulator (v1.8.59, before folds only; live budget, 25 cloud chunks on fresh seeds, B the part on vs A main;
      rule set before the runs: on only if the tables against Mark bot 2 pool above +1 SE and the tables without the
      habit are not below -1 SE; tables pooled by inverse variance). The first Mark bot does not have the habit (20% of
      its 15bb+ river bets are weak hands where its read says 17%), so the part was judged on a second one given it
      (test/sim/README.md "Mark bot 2, v16r-mark2"). Mark bot 2 heads-up 150bb -6.3 ± 4.6 (11,000 deals), 3-handed
      with friends +4.4 ± 10.7 (2,000), heads-up 300bb -7.7 ± 10.4 (1,400), heads-up 60bb +7.2 ± 5.7 (2,000); pooled
      -1.2 ± 3.2 (-0.4 SE, 16,400 deals; by hands -3.0 ± 3.6). Without the habit: the first Mark bot heads-up
      +5.3 ± 4.2 (3,000), plain v16r heads-up +13.7 ± 6.3 (1,600) and 3-handed -8.2 ± 6.0 (500); pooled +3.8 ± 3.0
      (+1.3 SE, 5,100 deals). So it stayed off at first: no win on the bot built for it.
      - The part's own spots on the Mark bot 2 tables (hands whose first difference is a river decision facing a bet
        where it moved his range, 235 of 34,800 hands): -1.6 ± 1.9 bb/100. Calls that become folds -2.18 ± 3.59bb a
        hand (174); raises that become calls -12.72 ± 2.36 (49, main's equity 0.69: the raise came back 55.2bb, the
        call 40.8bb); raises that become folds +39.90 ± 9.97 (11, all of them all-ins with 0.15-0.41 equity that lost
        the stack). No raise added; the guard stepped in at 12 of 3,420 decisions.
      - The bot has the number and not the habit. The part moved its range at 1,920 of 3,420 river decisions facing a
        bet (weak share read 0.152, used 0.047; 88 shows behind it, 0.034 weak; Mark: read 0.16, 2 of 74). But main's
        calls there with a bluff-catcher (equity read 0.25-0.45, n 260) won 0.408 of the time (read 0.363, the part
        0.247), 7.7 ± 3.6bb above their EV; with 0.45-0.7 (n 227) 0.656 (read 0.551, the part 0.464). Against Mark,
        where the part applied and he showed: bluff-catchers 0 of 10 (read 0.358, the part 0.222), all spots 0.292
        (read 0.374, the part 0.301, n 36). The bot has few bets under the 0.4 line and plenty between that line and
        hero's hand, where his big river bets are value from top to bottom. So this run can't say whether the folds
        are right against him: it punishes them on a bot that pays bluff-catchers off.
      - Read off the run afterwards (not a test): the own spots folds-only keeps are call -> fold (-1.1 ± 1.8 bb/100)
        and raise -> fold (+1.3 ± 0.3), about +0.2 ± 1.8.
      - What is left is the logs (merge bar's exception for what the simulator can't judge), with Marwin's OK: 2 weak
        in 74 showdowns against 0.16, +5.1 ± 1.9 nats in time order, 7 logged calls folded and all 6 with his cards
        known were losers. Against it: 6 to 13 hands, the numbers 0.4 / 15bb / 10 picked on the same hands, and bot 2
        shows a player can have that weak share and still pay bluff-catchers off. A bot with his value-heavy big river
        bets (strength by size of the pot, not only a cut at 0.4) is what a fair simulator test would need.
      - Marwin's OK came on 9 Dec with all of this in front of him, so the part is on since v1.8.61. If bluff-catchers
        it folds turn out to have been ahead (his cards shown after the fold, or weak hands in his shown big river
        bets), it goes off again.
      Files: /mnt/project-files/patio-solver/sims/2026-12-09-markbets/ (RESULTS.md, CHUNKS.md, pool.js, firstdiff.js,
      ownspots.js, botrate.js, tdcalls.js, added.js).
    - Off since v1.8.76 (14 Dec review; the coordinator's call under the project's rule for log-judged parts), by that
      rule. His shown river first bets with 15bb+ in, each against the read and part 3's rate from his earlier shows
      (scripts/2026-12-14-review/p3/: p3cal14.js, p3own.js):
      | | shown | weak | weak share | the read | part 3 |
      | --- | --- | --- | --- | --- | --- |
      | before December | 79 | 4 | 0.051 | 0.154 | 0.081 |
      | 1-12 Dec | 44 | 7 | 0.159 | 0.170 | 0.066 |
      | 14 Dec | 16 | 5 | 0.313 | 0.124 | 0.092 |
      | since 1 Dec | 60 | 12 | 0.200 | 0.157 | 0.073 |
      Since 1 Dec 12 weak where part 3 expected 4.4 (z +3.8); at showdowns alone 5 of 34 (read 0.172, part 3 0.075). In
      time order it gained 4.1 nats on the read before December and lost 2.6 since. On 14 Dec it changed one pick: #86,
      84 on Ad 2s 4d 5d 2h (two pair with the board's twos) facing his 18bb river bet into 36bb, his weak share 0.33 ->
      0.22 (55 shows, 11 weak), equity 0.235, a fold; without it a call (0.33, +6.5bb). Marwin called; he had QJ high.
      That day he showed 6 river bluffs and his cards in all 27 pots he won without a showdown. Across all logs Marwin's
      heads-up river decisions facing his bets read 0.323 and were 0.328 with his cards seen (n 90): the plain read is on
      target there. Off, the advice is bit-identical to v1.8.75 with `{ riverBets: false }`; the tracker's list
      (`tally.rvBets`) is kept, so the part can be scored again on his later shows. Files: analysis/2026-12-14-session.md,
      scripts/2026-12-14-review/.
  - Part 4, his answers to hero's river raises: researched, not built (9 Dec;
    /mnt/project-files/patio-solver/scripts/2026-12-09-markmode/p4/README.md).
    - What he does: as the river bettor he folded 10 of hero's 15 heads-up raises where the river solver's answer folds
      0.32 (frozen captures re-solved on main), on the turn 5 of 8 against 0.21; the flop is on target (5 of 24, 0.20;
      9 Dec review). In time order his own rate ((folds + 10 x read) / (n + 10), turn and river as one list) scores
      +3.2 nats over the read on 21 answers, most of it in the second half (8 of 11 folded). The others fold more than
      read on the river too (9 of 16 against 0.31, RIVER_RAISE_FOLD's finding) and not on the turn (3 of 12).
    - Value only it does next to nothing: the river solver's floor on a bettor's fold to hero's raise
      (`input.riverRaiseFold`) set to his own rate in time order, one way and under the no-bluff guard, changes 3 of the
      109 heads-up river decisions facing his bet (thin value raises with 0.62-0.77 equity become calls: #1530, #1959,
      #2719; k 5 adds #2210) and nothing in the results: Marwin raised three of them and he folded each time.
    - The results don't back raising less: hero's 14 river raises against him came back +16.5 ± 8.2bb above their EV,
      the 8 with 0.6-0.85 equity +14.1 ± 9.8 (he folded 7), and his 5 calls all lost, two with weak hands (a pair of
      fives, K2 on a paired board). The floor assumes he continues only with the top of his betting range; folded hands
      are never shown, so that can't be checked.
    - The edge his folding offers is bluff-raising, ruled out on the river (Marwin, 3 Dec). At his raw rate (0.67, in
      sample) the solver would add 38 bluff raises over those 109 decisions, most worth 1-5bb by the model (a pot-size
      raise needs 62% folds); at the shrunk rate he had at the table (0.36-0.51) none, so there is nothing to ask yet.
    - Facing his river raises the read is on target (his cards seen at 11 of 14: equity read 0.281, real 0.273).
    - Revisit with 30+ answers, or if he keeps folding tiny bets to raises (9 Dec: 3 of 3 turn raises over 3bb bets).
  - Part 5, his drift (the recent-betting and recent-preflop reads for him alone): researched, not built (9 Dec;
    /mnt/project-files/patio-solver/scripts/2026-12-09-markmode/p5/README.md). Every chance scored in time order
    through the tracker, gains in nats over the read.
    - Recent preflop (PF_RECENT) on his hands: +15.8 ± 5.8 over all 2,817, all of it in the hands its numbers were
      picked on; since 27 Nov -0.0 ± 3.2 (n 1,127), two-player tables -0.7 ± 2.4.
    - Recent betting (BET_RECENT) on his chances to open the betting after the flop: +22.9 ± 6.5 over 2,565 and
      +13.3 ± 4.5 since 27 Nov (n 1,046), but in pots Marwin is not in and in multiway pots: heads-up against Marwin
      +1.7 ± 2.4 (n 366), two-player tables +0.6 ± 1.8 (n 308), multiway with Marwin in +4.7 ± 2.0 (n 188). River -3.8.
    - His drift: over 28 sessions his bet rate against the read moves by about 0.40 in log-odds a session beyond
      sampling, and one session says little about the next (lag-1 correlation 0.27). An own offset without recency
      (by pot type, street, Marwin in or out, table size) gains -1.5 to +3.5 since 27 Nov, so it is recency, not a
      context the read misses.
    - Log replay (his 1,475 heads-up decisions after the flop, frozen captures, live budget, mix off, `betRecent: true`
      against main): 182 picks change (flop 129, turn 46, river 7), near ties (+0.39 ± 0.07bb each by its own EVs,
      -0.35 ± 0.05 by main's); 94 bets added or made bigger, 34 of them with under 0.5 equity; what came back against
      the EV of Marwin's action is no closer (-0.29 ± 0.48 against main's -0.20 ± 0.48, n 1,235).
    - So nothing for Mark mode: no gain where it plays, weak bets added (Marwin, 3 Dec), and value-only it would be a
      smaller copy of part 2. Leads: his multiway pots with Marwin in (watch), and the other players, where BET_RECENT
      gains +39.4 ± 5.5 since 27 Nov (n 1,491; mostly mkorn777), a question for the whole table.
  - Part 6, preflop heads-up against him (open sizes, flop edge, defence): researched, not built (9 Dec;
    /mnt/project-files/patio-solver/scripts/2026-12-09-markmode/p6/README.md). Every heads-up preflop decision against
    him (758; frozen captures re-solved at the live budget with the preflop solver's branch values dumped).
    - Flop edge: his hands don't ask for a bigger one. By TD (the EV at hero's next decision) Marwin's raises come back
      +2.00 ± 0.44bb above their EV (n 435) and the ones he calls +3.42 ± 0.58 (n 269; 0.370 ± 0.054 of the flop pot).
      By what the hands paid in the end: all raises +0.56 ± 0.97 (complete hands -0.04 ± 0.75, n 418), called raises
      +0.97 ± 1.42 (complete -0.44 ± 1.09, n 254). The difference is the later streets' EVs running high against him
      (called raises: later TD -3.27 ± 1.09; flop -0.06 ± 0.67, turn -0.90 ± 0.57, river -2.31 ± 0.85), not Marwin
      leaving the advice (-0.29 ± 0.07). So the TD gap is the flop's EV being too high, which parts 1 to 3 aim at, and
      a bigger edge would stack a second optimism on it.
    - The simulator would likely say yes for the wrong reason: the first Mark bot does pay more than the leaves by
      whole-hand results (heads-up, arm A of the part 2 run: all non-fold preflop decisions TD +2.22 ± 0.13, whole hand
      +1.41 ± 0.30, n 10,355; called raises +0.294 ± 0.048 of the flop pot by whole hand; small-blind raises called
      +2.35 ± 0.65, big-blind raises over a limp +3.08 ± 0.62). That is the bot, not him.
    - His answers to Marwin's preflop raises: he folds less than read, 132 of 435 (0.303) against 0.380 (z -3.5; opens
      0.397 against 0.459, n 277; raises over his limp 0.147 against 0.246, n 150; two-player opens to 3.6-5.1bb 0.366
      against 0.525, n 71, and to 8bb+ 0.692 against 0.546, n 13; re-raises on target, 0.062 against 0.060). An own
      log-odds offset on his fold in time order (one way, prior sd 0.5) scores +5.5 ± 1.7 nats over the read, every
      period up. In the engine it moves almost nothing: 23 of 758 logged picks change, all near ties (+0.021 ± 0.005bb
      each by its own EVs): 13 small-blind raises get bigger, 6 weak raises become limps, 2 raises smaller, 1 limp a
      raise, 1 big-blind raise a check. Not worth a switch.
    - Defence: facing his first raise with only him left Marwin folded 62 times, called 49, re-raised 6. The calls came
      back +0.72 ± 1.11 (two-player tables, n 29) and +1.29 ± 1.71 (bigger tables, n 20) by TD and -1.43 ± 4.49 by what
      the hands paid (n 52). No gap.
    - Lead for part 7: the read pools his answers to 3.5bb+ opens with shoves (`vsOpen.largeAll`); `vsOpenSplit` on
      his hands is the first switch to re-decide.
  - Part 7, every other switch re-decided on his hands: researched, nothing to build (9 Dec;
    /mnt/project-files/patio-solver/scripts/2026-12-09-markmode/p7/README.md). Heads-up he is the only opponent, so an
    input switch flipped at those decisions is what a Mark-only switch would do. Frozen captures of his 1,475 heads-up
    decisions after the flop and his 758 preflop, re-solved on the branch (v1.8.60, part 1 on; live budget, mix off)
    and once per switch flipped (docs/switches.md's rows: 31 after the flop, 21 preflop). Each was judged by his real
    answers against the fold it reads (log-likelihood, paired against the branch) and by what came back against the EV
    of Marwin's action (weak: outcomes are noisy, and a squared-error score likes anything that lifts EVs that run low).
    - After the flop the branch reads his folds on target: 0.347 read, 0.344 done over his 756 first answers to
      Marwin's bets and raises (log-likelihood -476.6, a constant -486.6), on every street and at every size. The one
      gap is his answers to raises (0.213 read, 0.389 done, n 54; river 10 of 15, turn 3 of 6, flop 8 of 33): part 4.
    - No switch reads him better. Nats over the branch: storyCentre 0 -5.9 ± 2.8 (0.10 -1.3 ± 2.9, -0.05 -19.2 ± 5.5),
      checkLine off +1.5 ± 1.9, commitFold off +3.1 ± 3.1, raiseAggFold 0.75 +2.0 ± 1.3 (flop raises -0.7 ± 0.8, river
      raises +1.9 ± 0.8: part 4 again) and 0.4 -1.4 ± 0.9, respDraw on +0.2 ± 0.2, chipTilt off +0.5 ± 0.2, tiltFit off
      +0.1 ± 0.3, initiative on 0.0 ± 0.2. The outcome score's two hints (storyCentre 0, aggroFold 'all') are not backed
      by his answers: at 0 the read's fold goes to 0.394 against 0.344 done, and 'all' moves one answer. The switches
      that add bets (storyCentre 0, turnMadeCall and planMadeCall off, commitFold off) add most of them with under 0.5
      equity (57 of 79, 56, 75).
    - Preflop the branch reads his folds to Marwin's raises too high (0.380 against 0.303, part 6) and no switch
      mends it in a way that changes play. vsOpenSplit on +0.6 ± 1.3 nats over 435 answers (to 11 Nov +2.5 ± 0.9,
      21-30 Nov -1.0 ± 0.7, December -0.9 ± 0.6): it fitted him then and has not since. The two-player rule is right
      for him: pfHeadsUp off -31.6 ± 4.6, pfLimpCurve off there -31.5 ± 4.6. deepShove off turns 6 folds facing his
      deep all-ins into raises and 1 into a call (his shown deep jams were all top 14%); allinTie off turns 19 near-tie
      raises back into all-ins. Nothing else moves an answer or more than a handful of picks.
    - A lead, not built: his limps at tables of three or more. When he limps and everyone else is out, Marwin's raise
      is answered from the old limper rule (`pfLimpCurve` is on only at two-player tables). He folded 4 of 28 there
      where the branch reads 0.408 and the size curve 0.176 (+4.0 ± 2.6 nats; out of sample since 6 Nov: 21-30 Nov
      +2.0 ± 0.8, December +1.4 ± 0.6). It changes 8 of his 51 such decisions (4 big-blind checks become raises, 3
      raises get bigger), 0.25bb each by its own EVs: about 2bb in five weeks, too small for a part or the simulator.
      If he keeps limp-calling at bigger tables it is the first preflop thing to build for him.
    - The small rows after the flop change next to nothing against him: raiseCallLine and nearAllIn off 0 picks,
      reraiseLines off 1, shortRaise off 1, reraiseRaiserFold off 4 (3 flop raises become calls; he folded to 2 of the
      3 Marwin made), allinTie off 6, allinTieLeft off 9 (-0.37bb each), raisePrice off 14 turn picks on EVs that move
      by a hundredth of a big blind.
    - The flop solver on his 656 flop decisions (150 iterations) changes half the picks: fewer bets with 0.3-0.5
      equity (94 -> 69 of 137), smaller ones with 0.7+ (1.17 -> 0.66 pot on average), half as many raises with 0.5-0.7
      facing his bet (28 -> 14 of 39). What came back against the EV of Marwin's action is no closer (+0.81 ± 0.57bb on
      the branch, +1.34 ± 0.60 with it; squared-error change z +1.2), and betting strong hands smaller points away
      from what parts 2 and 3 found. It stays off for him as for everyone.
    - So the group's settings are already the right ones for him, and his edge is in the parts built on his own lists
      (1 to 3). The sweeps ran as scripted shards (the last one on 12 cloud workers, 48 shards; rows solved twice came
      out identical), so a later re-check on new hands is one script (p7/run-shards.sh, CHUNKS.md).
