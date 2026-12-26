# The friend model that picks the play after the flop, and the yardsticks made from logged hands

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Friend policy

- Friend policy (v1.9.0, `FRIEND_POLICY`; against several friends since v1.9.1; `input.policy: false` is the v1.8.81
  advice, bit for bit, an object replaces fields; the footer's "Friend model / Old picks" on both panels): one model of
  how a friend plays each hand he can hold picks hero's play after the flop against up to four opponents (`policyRuns`;
  v1.9.0 had heads-up flops, and turns and rivers against one or two: `{ "opps": { "3": 1, "4": 2, "5": 2 } }`). Before the
  flop it plays some spots since v1.9.3 (below); five or more opponents are the older solvers, unchanged. From the 22 Dec audit (Marwin: "audit our whole thing ...
  do whatever you want with development"); private files in audit-2026-12-22/, sims/2026-12-22-policy/ and
  sims/2026-12-22-mwpolicy/.
  - The fault it mends: the reads and the answers were two models. A friend's past calls were read with 45% noise
    (rangeNoise), his answers to hero's next bet by a sharp cut at the read's fold rate, so the predicted callers were
    always the top of the range: 28% of 560 shown river callers sat below the bottom tenth of the callers it predicted.
    RAISED_FOLD, RIVER_VALUE, RIVER_LINE and RIVER_ANSWER each moved one side and lost; folds, the callers' strength and
    the play after a check have to move together.
  - Model (`FP_PARAMS`, the block after analyzeSync): P(action | his two cards, the public situation, his own read) as
    logistic steps (continue, raise, bet, size class; before and after the flop) whose strength slope moves with the
    price in big blinds, the street, who bet the street before and how many are in. Fitted by maximum likelihood on every
    hand of the logs from the deal (4,425 hands to 15 Dec, hidden cards summed out, showdowns used as seen). The same
    model leaves his range after what he did and says what every hand in it does next. Predicted from earlier hands only
    it beats the engine's reads by 975 ± 60 nats (answers after the flop +263, bets +110, preflop +388, shown hands +214);
    shown hands sit at 0.530 ± 0.007 of the range it leaves them (0.5 is right).
  - Per player: every step takes the engine's own read of that player (computeStats: his counts, shrunk to the table's)
    at about full weight, and his newest 150 decisions move each step by a log-odds offset (`FP_OWN`: weight 0.99^age,
    x0.3 before the last 45-minute break, normal priors; +309 ± 24 nats in time order). The tracker keeps the lists for
    everyone (tally `fpFold`, `fpRaise`, `fpBet`, `fpPfold`, `fpPraise`, each decision with the policy's prediction before
    it; stored hands fill them in once, both panels). A player without hands gets the group's.
  - Best play (`policySolve`, `fpEval`): a friend's play depends on his cards and the public state only, so hero's EV is an
    exact walk over the public tree with each friend's range carried as weights, no equilibrium needed. Shown big bets
    get stronger with the chips in (`FP_TILT`).
  - The pick (`policyPick`): each option's EV is w x the policy's + (1 - w) x the old solver's, w 0.7 heads-up, 0.85 against
    two or more. A best reply picks whatever its model over-rates, and the two models err on different options (0.7 / 0.85 gained
    +0.21 ± 0.04bb a decision on priced simulator decisions, the policy alone +0.14). No mixing of close spots there.
  - No-bluff rule (Marwin, 3 Dec), stricter than before: with under half the pot by either model, no bet or raise the old
    advice didn't have and none bigger, on every street; `tree` applies it to hero's later turns and rivers inside the
    walk. The strict prices below put its cost at +0.48 ± 0.16bb a decision, nearly all heads-up river bets with under
    half the pot (59 bets, +6.9 ± 2.0bb each), but the bets like that he really made don't show it: 110 heads-up river bets
    with under 0.45 equity were folded 0.318 of the time (the prices' models 0.378, 0.296 needed) and came back
    +0.68 ± 1.10bb over checking (sims/2026-12-22-logprice/BLUFFS.md). On his flops against several friends it costs nothing
    to speak of (+0.274 ± 0.117bb a decision without it, +0.224 ± 0.093 with it). Marwin was shown this and keeps the rule
    (23 Dec: "keep the no bluff"); it is Marwin's to lift, not ours.
  - Panel and log: "Friend model" with the mixed EVs, their likely hands and "Bluffing here about" from its ranges, "They
    fold to this" its own fold. The hand log keeps both EVs of every option and the old pick (`advice.policy` { w, was, eq,
    acts: [kind, amount, policy EV, old EV, fold], guard }, or { off: why }), so later hands can judge the two.
  - Marwin's own hands (clause 4 of the rule; prices of his logged decisions against players learned from the friends'
    hands, sims/2026-12-22-logprice/; the policy fitted on earlier hands only; its pick minus main's): turns and rivers
    +0.271 ± 0.049bb a decision (2,641, 420 picks change), heads-up flops +0.208 ± 0.049 (1,668, 316 change). A strict
    judge whose prices and policy share no hand: turns and rivers +0.454 ± 0.134 (1,359), heads-up flops +0.380 ± 0.104 (938).
  - Simulator (22 Dec, rule set before the runs: same reads v19r above +2 SE and v16r above +1 SE, no forbidden bet, no
    cell below -2 SE; then classic on fresh seeds, each bot set not below -1 SE, together above +1 SE). Same reads
    (`--fork`, 8 rollouts, the table's stacks, live budget, weighted by Marwin's table sizes): v19r +34.9 ± 6.2 (+5.6 SE),
    v16r +19.4 ± 5.5 (+3.5 SE), 7,264 deals, 0 forbidden bets; bets and raises with under 0.45 equity 5,961 -> 4,889.
    Classic (each arm keeps its own reads, fresh seeds): v19r +21.8 ± 7.5 (+2.9 SE; heads-up +20.7, 3-handed +20.8, 4-handed
    +19.1, 5-handed +28.7), v16r +25.8 ± 8.0 (+3.2 SE; +36.9, +24.5, +34.6, +3.9), together +23.7 ± 5.5 (+4.3 SE), 12,448
    deals, 0 forbidden bets, 0 solver errors.
  - Speed: the computer's full solve is 0.2 s later on heads-up flops (0.7 s at worst; the workers share a flop's turn
    cards, `policyShare`), 0.2 s on turns against two (0.6 s at worst), nothing on heads-up turns and rivers; the phone
    about 0.3 s, 1.3 s at worst. Against several friends: below.
  - Several friends (v1.9.1, `fpWalk`): flops against two to four, turns and rivers against three or four. `fpEval`'s walk
    over every card would take a minute and more there. `fpWalk` works the same values out card by card: hands with the
    same weights and strength go as one group, the street's betting is walked once, and each line of it that reaches the
    next card is worked out on a spread of turn cards and rivers (32 x 12, in pairs from both ends of hero's strength), the
    big lines on every card, the rare ones on a few, none left out of the sum. Hero's exact share of the pot over all cards
    takes most of the sampling out (`cvT`, `cvR`). With every card and line taken it gives `fpEval`'s values
    (policy.test.js).
    - Against a clock: the workers do some of the rounds each (`policyShared`, `policyShare`) until a time (`policyMs`: the
      computer 1.5 s, the phone 3.5 s or a fifth of the clock left, the service worker's fallback 3 s), and the final pass
      adds up what is there (`policyParts`; a share that got lost is done again if there is time, else left out). With no
      round done the usual advice stands (`policy: { off: 'time' }` in the log).
    - Prices (its pick minus v1.9.0's, bb a decision; sims/2026-12-22-mwprice/): flops against v19r's bots +0.479 ± 0.137
      (3,710 decisions, 795 picks change); Marwin's flops +0.224 ± 0.093 (830, 186 change; against two +0.161 ± 0.108,
      three +0.464 ± 0.211), by the strict judge +0.207 ± 0.170 (338). Turns against three or more: bots +0.486 ± 0.303
      (682), Marwin's -0.236 ± 0.197 (48, 7 change). Mostly bets into several players that become checks (+1.12 ± 0.35bb
      each on his flops, 104) and raises that become calls (+4.33 ± 1.33, 16).
    - Simulator (22 Dec, rule set before the runs; B - A against v1.9.0, live budget, the table's stacks, weighted by
      Marwin's table sizes). Same reads (`--fork`, 8 rollouts; needed v19r above +2 SE, v16r above +1 SE, no forbidden bet,
      no flop cell below -2 SE, turns and rivers against 3+ above +1 SE of their own): v19r +11.1 ± 3.4 (+3.2 SE), v16r
      +12.9 ± 4.3 (+3.0 SE), together +11.8 ± 2.7 over 7,600 deals; 0 forbidden bets, bets and raises with under 0.45
      equity 5,559 -> 3,507. By table 3-handed -4.4 ± 5.6 / +3.1 ± 7.9, 4-handed +19.0 ± 4.0 / +15.6 ± 4.5, 5-handed
      +31.8 ± 8.1 / +29.0 ± 7.1. By spot: flops against two, first to bet +1.7 ± 1.6 and facing a bet +2.7 ± 1.7, against
      three +3.7 ± 0.7 and +1.7 ± 0.4, against four 0; turns and rivers against 3+ +1.5 ± 0.5. Bets that become checks
      +5.2 ± 1.3, raises that become calls +3.3 ± 0.9, calls that become folds +1.8 ± 0.6.
      Classic (each arm keeps its own reads, fresh seeds; needed: each bot set not below -1 SE, the two together not below 0;
      pooled once, 23 Dec): v19r +12.6 ± 7.7 (+1.6 SE; 3-handed +7.3 ± 10.8, 4-handed +32.5 ± 13.3, 5-handed -4.0 ± 18.2),
      v16r +15.6 ± 7.5 (+2.1 SE; +0.3 ± 11.1, +9.6 ± 11.8, +55.4 ± 18.2), together +14.1 ± 5.4 (+2.6 SE), 8,496 deals, 0
      forbidden bets, 0 solver errors; the policy's own spots +8.4 ± 3.1 of it, hands after the reads parted +2.9 ± 4.6.
    - Speed: 60 logged and simulated spots on 8 workers, weighted as his come up: 0.37 s later in the middle (flops against
      two 0.35, three 0.8, four 1.1 s, turns 0.4 to 0.8), 1.85 s at worst.
    - Watch: 3-handed flops, all three still in, are even by every measure (prices dealt 3-handed: bots -0.04 ± 0.14bb a
      decision over 854, Marwin's +0.08 ± 0.13 over 322, by the strict judge -0.27 ± 0.30; the classic runs 3-handed
      +3.9 ± 7.7 bb/100), so the gain is at tables of four and more. Checks that become bets on the flop: -1.8bb each with the
      same reads (104, -1.6 SE), +0.7 ± 1.0 bb/100 in the classic runs (200). Turns against three or more on Marwin's own
      hands (7 picks so far).
  - For later work: both simulator arms play the policy now, so an older switch that only moves the old solver's EVs in
    the spots it covers counts for 0.15-0.3 of what it did; `{"policy":false}` in both arms tests it alone. A change to a
    read reaches the policy through computeStats. Bots built from the policy decide nothing about it. Refit when the logs
    have grown by about a third: audit-2026-12-22/policy/README.md (spec u0, `export10.py`).
  - What is left in it on Marwin's hands (22 Dec, the strict judge of Logged-hand prices, the policy playing his later streets
    too; 1,359 turns and rivers): its own EVs are within 1bb of the prices with nothing to call, but for the check of a strong
    turn hand (0.7+ equity +2.38 ± 0.47bb too high, n 104; main's own EV +6.05 ± 0.78) and weak river bets (2.7 to 3.7bb too low;
    the no-bluff rule keeps those out). The first is Tada: he bets after Marwin's check 0.256 where the policy expects 0.559 with
    his own offsets in (n 195 since 30 Nov; turns 2 of 71 against 0.503). A group term for it fails on both halves of the logs.
  - Bluffs at the table (22 Dec): Marwin's 110 heads-up river bets with main's equity under 0.45 were folded to 0.318 of the time
    (friend models 0.378, needed 0.296) and came back +0.68 ± 1.10bb over the check's price. So the +0.48bb a decision above is a
    price, not something the logs show, and there is no case for lifting the rule.
  - Per-player habits, tried and off (22 Dec; code at c621efa on claude/project-thread-v7ehf9, taken out again): each friend's own
    small regression by situation in place of his one offset a step. It predicts all 11 regulars better in time order (+568 ± 33
    nats over 24,044 decisions) and earns nothing: -0.006 ± 0.025bb a decision over 2,294 decisions by the strict judge (rule
    set before; bar +1 SE). Turns with nothing to call +0.077 ± 0.041: a lead for hands after 15 Dec only.
  - The two modes inside it (`modes`: { tada: true, mark: false } since v1.9.2; `input.policy: { modes: false }` is v1.9.1, true both).
    The policy doesn't look at the Tada and Mark tags itself, so their parts moved only the usual 30% of each EV. `modes` hands the
    parts' own numbers to the policy in the same cells, only where the part applied, on this street only and one way as in the parts:
    his bet rate after hero's check, and T2's odds on his fold to hero's flop lead in place of his general fold offset. The hand log
    keeps what it moved (`advice.policy.modes`).
    - Why: since 30 Nov Tada bet 0.256 after Marwin's checks where the policy says 0.559, 0.420 with his own count (n 195; turns 2 of
      71). Inside the 30% the parts already earned (with them minus without, where one applied): Tada +0.415 ± 0.087bb a decision
      (n 288; turn +1.371 ± 0.283), Mark +0.095 ± 0.154 (n 139).
    - Logged hands (the pick minus v1.9.0's, rule set before any price): Tada +0.047 ± 0.019bb a decision (+2.5 SE, n 490; 30 picks
      change, 17 of them checks that become bets at +1.35 ± 0.35bb each, no weak bet); Mark +0.075 ± 0.132 (n 257), inside one SE.
    - Simulator for Tada's half (rule set before the runs, 23 Dec; the Tada bot heads-up, live budget, the table's stacks): same reads
      +11.4 ± 1.9 bb/100 (+6.0 SE, 1,920 deals; 0 checks that became bets with under 0.45 equity), classic -14.3 ± 15.5 (960 deals;
      needed not below -1 SE). Guard, f5 without the habit tagged as Tada at 3 and 4 players (not below -1 SE): the first -1.55 ± 1.51
      (-1.03 SE, 672 deals, one hand most of it) missed; a second, last one with its rule written first, twice the deals on fresh
      seeds and both parts needed: alone +0.53 ± 0.70, with the first -0.16 ± 0.69 (2,016 deals). 0 solver errors.
    - Mark's half failed its runs (23 Dec, f1 tagged as Mark; needed above +2 SE with the same reads and the classic run not below -1): same
      reads -1.7 ± 1.1 bb/100 (heads-up -0.2 ± 1.1, 1,280 deals; 3-handed -2.6 ± 1.6, 640), classic -11.1 ± 7.9 (960). Off for good: the
      policy with his own offsets already bets him close to how he plays (0.331 against 0.271 done, n 85).
      Files: sims/2026-12-22-tadamodes/ (RULE.md, CHUNKS.md, POOL.txt, POOL2.txt, POOL-MARK.txt).
  - Before the flop (v1.9.3, 23 Dec; `policyPre`, `FP_PF`, `policyLimp`; switches `preflop`, `lone`, `many`, `limp`, `big`,
    `pf`; `input.policy: { preflop: false }` is v1.9.2, bit for bit; private: sims/2026-12-23-preflop/ README.md, RULE.md): the
    same friend model walks the betting before the flop over 1,600 joint hands of the friends (fold / call / raise by hand,
    price and spot, each with his own offsets), and a flop is worth hero's share of the pots plus an edge (`pf.flop`: a line in
    how far he is above a fair share, the friends in, connected and suited hands, who raised last, position, raises; fitted on
    78,000 single flops of priced decisions before #2500). Friends with 15bb+ in read stronger there (`pf.tilt`), and facing
    under a tenth of the pot their folds shrink with the price (`pf.tiny`). No-bluff rule there (`fair`): no raise with less
    than a fair share of the pot (1 over the players in it) that the usual advice doesn't make, and none bigger.
    - What it plays: facing a raise with two or more friends left (`lone: false, many: 1.01`, w0 0.7), and just calling the big
      blind first in without a blind, two or more to act, where today's advice folds and the policy puts the limp 0.25bb or more
      above it (`limp`). Everywhere else the older advice stands. On cards its picks weren't chosen on: +0.291 ± 0.088bb a
      decision facing a raise (498 decisions; the price that reads friends with many chips in stronger; +0.416 ± 0.092 by the
      plain one), mostly suited and connected hands that call instead of folding, and +0.55 ± 0.10 / +1.16 ± 0.12bb a limp (63
      hands).
    - What it is worth, plainly: about +5 bb/100 over all his hands by the prices (the 88 changed picks since #2500 sum to 104bb
      over 1,925 hands, 4.7 bb/100 by the stricter price), +8.8 ± 1.4 bb/100 on the bots with the same reads, and no clear gain
      at three players in either simulator run (+4.0 ± 3.7 and -1.0 ± 8.2).
    - Yardstick: Logged-hand prices from the first decision on: each option of Marwin's logged decisions played out against
      friend nets, his own fresh advice in every later line (the tool's first version cut rare lines short and read raises into
      several friends 1 to 7bb too low; the after-the-flop prices with several friends of 22 Dec used it too). Designed on hands
      before #2500.
    - The judge: the 1,782 decisions since #2500, read once. 88 picks change (34 limps, 20 folds that become calls, 18 calls
      folds, 7 smaller raises): +0.058 ± 0.014bb a decision by the plain price (+4.2 SE), +0.051 ± 0.014 by the other, about
      1.2bb a changed pick; each part and each half in time above 0 on its own. Four-handed he plays 69.6% of his hands instead
      of 60.8 and raises as often as before.
    - Simulator (v19r whose bots answer limps as the friends do: `--bot-params
      '{"limpRR":[0.21,0.25],"overLimp":{"odds":{"3":0.65,"5":1.3}, "size":0.8}}'`; the table's stacks, live budget, sessions of
      110 hands; rule set before the runs: same reads above +2 SE with neither part below -1 SE, classic not below -1 SE, no
      forbidden raise; by Marwin's table sizes, two players counted as 0): same reads +8.8 ± 1.4 bb/100 (+6.1 SE, 4,340 deals;
      facing a raise +3.7 ± 1.3, limps +5.1 ± 0.7; 3 / 4 / 5 players +4.0 ± 3.7, +13.6 ± 3.3, +26.2 ± 4.2), 0 forbidden raises,
      0 solver errors; classic +8.2 ± 5.0 (+1.7 SE, 4,784 deals; 3 / 4 / 5 players -1.0 ± 8.2, +8.7 ± 13.7, +36.3 ± 18.1), no
      loss; its script first printed 2 forbidden raises, which were calls for all his chips counted as raises (found after the
      look; both blocks played again to the last digit; `pool.js` corrected since). Friends' bots raised 0.31 / 0.46 / 0.64 of
      the limps. The calls that become folds came out at -3.6 ± 2.0, -1.4 ± 1.5 and -2.5 ± 2.3 (the judge's plain price -0.73 ±
      0.66bb each): the weak part, for later hands.
    - Watch: at 40 open limps, more of them raised than 0.40 / 0.46 / 0.74 (3 / 4 / 5+ players) plus 2 SE, or their results well
      under the price: kit/newhands/limps.js counts them and lists each one's result, in every log review.
    - Tried and out, each by a rule written before its prices: the policy everywhere with two or more friends left (+0.102 ±
      0.056bb a decision over three fresh sets of cards, short of its bar; where nobody has raised it loses, mostly by bigger
      raises); opens of 7 to 12bb with good hands and several friends left (-0.05 ± 0.04); raises of 6 to 15bb at two-player
      tables (+0.06 ± 0.04, then -0.01 ± 0.03 on fresh cards; `big`, `big.one`). Other sizes on today's menu win nothing there:
      which size looks best on one set of cards says nothing on the next.
    - With one friend left the older advice is as good as any other option. It expects too many folds at two-player tables (Tada
      folds 0.17 of Marwin's opens, read 0.36, n 188; Mark 0.17 against 0.28); a fix from each friend's own answers predicts
      them better and changes 70 of 666 picks, all near ties, so it isn't built. 48% of Marwin's hands since 30 Nov were at
      two-player tables.
    - `big.option`, bigger raises (to about 10bb) from the big blind over two or more limps where the usual advice raises, **off**: a
      hint of about 1bb each on 41 hands, and the simulator says no (24 Dec, rule set before the runs, read once): -0.31 ± 0.33 bb/100 by
      his table sizes on the same reads (needed above +2 SE; 912 bigger raises, about -0.25bb each), -0.24 ± 0.54 with friends who
      call more, +0.54 ± 0.49 on v18r. No other size gets a look before new hands (sims/2026-12-23-preflop/sim-bb/).
    - Looked at on 24 Dec and left alone, all on prices made before and the friend nets (no new runs):
      - Bigger opens on the button against Tada alone. Bigger opens lost 1.1 ± 0.3bb each on hands before #2500, but only 5 of those 269
        buttons were against him, and since then he folds 0.07 / 0.17 / 0.21 to opens of 2.5 / 4 / 6bb and re-raises 3%. If the hand were
        checked down from the flop, 10bb instead of 6bb would earn 0.45bb each with the 49 of 209 hands that hold 0.55 or more against his
        calls. But what the later streets add to a hand with half the pot does not grow with the pot after an open (about +1.4bb at pots of
        8 to 30bb; after a limp it does, 1.5bb at 8bb to 4.6bb at 30bb), so each fold gives that away: about +0.25bb is left, for a hand in four.
      - Folds behind limpers: a call there is worth -0.19 ± 0.29bb behind one (54) and -0.91 ± 0.69 behind two (10) by the corrected price.
        The small blind behind limpers never folds, and the button at a two-player table doesn't either (0 of 359 against Tada and Mark).
      - The weakest first-in raises at three players and more are worth making: the lowest quarter +0.9 ± 0.3 / +0.5 ± 0.5 / +2.2 ± 0.7bb at 3 / 4 /
        5+ players against folding (corrected price).
    - Checked on the way: Marwin followed the advice at 97 to 98% of his decisions; 572 hands friends showed after he folded had
      him ahead 0.247 of the time, read 0.256, so his folds are right; neither stack depth nor any one friend stands out in his
      luck-corrected results; how long a friend thinks does tell strength out of sample but would change 41 of 2,290 picks, all
      near ties; the friends neither tilt after big pots nor answer Marwin's raising more (45 tests, nothing in both halves:
      scripts/2026-12-23-tilt/).
  - After the flop, tried on 23 Dec and out:
    - Raise sizes the menu doesn't have, facing a bet with half the pot or more by both models (0.35, 0.6, 1.5, 2.2, 3.2 pots;
      74 of 382 logged decisions, the policy fitted on earlier hands only, priced by friends it never saw;
      sims/2026-12-23-raisesizes/): -0.59 ± 0.52bb a changed pick. The big ones -2.2 ± 0.5bb each (45), though the friends'
      folds by raise size are what the model says (488 raises after a friend's bet): a best reply picks the sizes the model
      knows least about. The small ones +1.9 ± 0.9 (29), which only new hands may decide (kit/newhands Q6).
    - Friends with many chips in read stronger at a showdown (the form that helps before the flop): -2.1 ± 1.7 nats on 425 shown
      hands since #2500, so FP_TILT stays as it is (sims/2026-12-23-chiptilt/).
    - The strength number at a showdown per friend (26 Dec): one number for everybody (`FP_TILT`, c 0.3) breaks the rule that every read is a player's own, so it was checked on every hand of the logs that went to the river with the friend's cards known (1,082). What each needs on top of it: Mark +0.0 ± 0.2 (376 hands), Tada +0.3 ± 0.25
      (197), everybody 0.0 ± 0.1, by pot type, table size and what the friend did last nowhere beyond 1.2 SE; two friends who hardly play now -1.1 ± 0.4. Learned per friend in time order it predicts no better (+1.5 ± 1.7 nats, -0.3 ± 1.1 since #2500; a friend's own prior of 0.4). So the group's number stands because it is right for each.
    - First raises at tables of two are weaker than the model leaves them (26 Dec): 79 known hands sit at 0.41 ± 0.03 of its range (0.37 ± 0.04 since #2500; Mark 0.42 ± 0.04, Tada 0.34 ± 0.07), at bigger tables 0.53 ± 0.02. Only about 3 nats are in it, so nothing is built; Tada's limps there are right (0.52 ± 0.02 of 143).
    - Not gaps: the live solve of a flop against several friends picks as one several times finer does (35 of 35), and on his
      2,645 priced flops the pick is the right kind of play in nearly every group.
  - `vote`, flops with one friend left, **off** (24 Dec, sims/2026-12-24-flopvote/, 159 pieces, rule set before the runs, read once): where
    the mix bets or raises and the policy's own EVs prefer the quiet choice that ends the street's betting, play that. By Marwin's table
    sizes on the same reads:
    - Call his bet instead of raising: +0.77 ± 0.44 bb/100 on v19r (+1.74 SE, needed above +2; 170 changed hands of 34,328, about +1.7bb
      each; 2 / 3 / 4 / 5 players +0.2 / +0.9 / +1.9 / 0.0 SE), +1.43 ± 0.84 on v18r. Close, and out: it had its one try. A later test of
      anything near it has to say that it is a second one, with fresh cards and without these pieces.
    - Check behind him instead of betting, the policy's folds made 0.36 fewer in log-odds first (`vote.behind`): -0.21 ± 0.38 (987 changed
      hands), -0.65 ± 1.07 on v18r; the part that needs no correction +0.01 ± 0.17. Worth nothing: the logged-hand prices that asked for
      it had the older solver playing his turns and rivers.
    - The result's `policy.vote` and the hand log keep saying where either would act, so new hands collect its spots.
  - After the flop, looked at on 24 Dec and not built (private: scripts/2026-12-24-ownplay/README.md). All of it is the friend model made
    sharper, and none of it changes what is worth playing:
    - Each friend's own bet sizes. The size steps (`tiny`, `big`, `over`, `bigR`, `overR`, `bigO`, `hugeO`, `bigQ`, `hugeQ`) are the only
      ones without anything of the player's own, and the friends size very differently (a third of Tada's bets are a fifth of the pot or
      less, Mark bets half or the whole pot). Own offsets there (newest 150, sd 0.8) predict +422 ± 27 nats in time order, more than the
      own offsets on what they do, and are worth nothing: turns and rivers +0.047 ± 0.033bb a decision since #2500 and -0.055 ± 0.029
      before it, flops +0.022 ± 0.065; 2% of the picks change. A strength slope per player adds nothing to it.
    - Each friend's answers to Marwin's bets in pots he did not raise last before the flop (`toHero`): +0.058 ± 0.022bb a decision on 14
      and 15 Dec, nothing before. Two friends on two days, so it waits for new hands (kit/newhands Q7).
    - Tada's leads by seat: he bets 0.65 / 0.74 / 0.68 first to act alone with Marwin (0.54 / 0.51 / 0.58 said), but not with weaker
      hands; own numbers there +0.035 ± 0.050bb (556 turns and rivers) with Tada mode's part on.
    - The fit with newer hands counting more (half-lives of 500 / 1,000 / 2,000 hands: -89 ± 22, -4 ± 13, +12 ± 7 nats), with the board
      (flushes, pairs, straights, what the last card did: -5 ± 3 and -5 ± 6), with who raised before the flop in his bets (-6 to +1).
    - What a friend already called in the hand (how much, how often, on which street, with strength slopes: -5 to +0.1 nats) and the
      number of players at the table (+4.1 ± 2.1, all of it since #3500). 482 kinds of answers to his bets scanned with the shipped
      coefficients: 6% are beyond 2 SE, none beyond 3.
    - More sizes in the tree of hero's later play: at most 0.005bb a decision.
    - The ranges are on target: 1,900 hands shown at a showdown sit at 0.523 ± 0.007 of the range the model leaves, and by absolute
      strength (17 bins, the nuts apart) and by last action nothing stands out but a few too many hands of no value checked down (20.5 said,
      12 seen).
    - A trap: predictions from coefficients fitted on earlier hands only (`policy10.json`'s cuts) expect too many folds in later hands,
      because the friends fold less than they did. A check of the live solver has to use the shipped coefficients, with Tada mode in the base.
    - The simulator is kinder to calls and limps before the flop than the logs. Facing a raise with several friends left, calls the mix
      put at 0 to 0.25bb brought +2.0 ± 0.6 there (154); by the corrected price, the one closer to his real results, they are worth
      +0.2 ± 0.4 (30) and calls said -0.5 to 0 are worth 0.0 ± 0.3 (53), so the line between call and fold is where it should be. A
      looser line would win in the simulator without the logs behind it: only new hands decide that (Q2).
    - Not gaps: advice was there at 5,701 of his 5,718 decisions after the flop; a known friend on an account not linked yet was 0.6% of
      the friends' decisions, so ranking "Who is this?" by how an account plays is worth nothing.
  - The price map of 24 Dec, and what it led to (private: sims/2026-12-24-flopmap/). Every option of his logged flops and turns with one friend
    left (559 and 310 decisions since #2500, 428 and 263 before) priced once more with v1.9.3 playing his later streets; the prices of 22 Dec had the
    solver before the friend policy there, which plays them about four times worse.
    - On the flop the mix holds its bets and raises too dear, because the older solver values a check or a call by its own later play: what it bets
      behind his check it put 0.87bb above checking, worth +0.06 ± 0.12; first to act +0.88 said, +0.26 ± 0.10 worth; a raise over his bet +1.44 above the
      call, worth -0.49 ± 0.75. On the turn the same bets are worth what they say (+0.95 ± 0.37 behind, +0.96 ± 0.27 first to act).
    - `step` (`{ "3": 1 }`), flops with one friend left, **on since v1.9.4** (sims/2026-12-24-flopstep/ and flopstep2/): the policy alone weighs the best bet or raise (the size is still the
      mix's) against the check or call, both ways; the guard, the sizes and call against fold stay. The same step on the turn is worth nothing (-0.007 ± 0.057), so not there.
      - His logged flops: +0.156 ± 0.060bb a flop decision since #2500 (plain +0.150 ± 0.061; 113 of 559 picks change, 102 of them to a check or a call; behind +0.084 ± 0.062, first to
        act +0.072 ± 0.055, facing a bet +0.632 ± 0.330; Tada +0.106 ± 0.074, Mark +0.269 ± 0.156, the others +0.202 ± 0.084), +0.106 ± 0.031 before.
      - Simulator (same reads, rule set before the runs: v19r above +2.3 SE, because it is a second try at the idea behind `vote`, v18r not below -1 SE, not one change of another kind than a bet
        or raise against a check or call). First run (224 pieces, 24 Dec) +2.73 ± 0.31 bb/100 and +2.96 ± 0.79 on v18r, but a **fail by its own rule**: 3 of its 4,459 changes turned an all-in into a
        fold. The switch set a raise to the call's value plus the policy's difference, so where the call itself loses the raise could drop below the fold too.
      - Fixed (`policyStepPick`): where either pick ends as a fold today's pick stays, and where the pick stays its numbers do too (before, the near-tie rule on all-ins could end differently at the table
        from what the simulator played, 1 in 332 made-up spots). It keeps the other 4,456 changes.
      - Second run (72 pieces on fresh cards, read once on 25 Dec): **passed**, v19r +2.35 ± 0.49 bb/100 (+4.8 SE; 2 / 3 / 4 / 5 players +1.61 ± 0.64, +4.32 ± 0.94, +3.09 ± 1.01, -0.12 ± 1.59), v18r +3.69 ± 0.92
        (+4.0 SE), no forbidden bet, no wrong change, no solver error. Facing a bet +1.60 ± 0.38, behind his check +0.27 ± 0.13, first to act +0.48 ± 0.25; it is all in the bets and raises that become checks
        and calls (+2.28 ± 0.49; the other way +0.07 ± 0.10).
      - Against Tada at a table of two, on the bot built from those hands (40 more pieces, rule set before: not below -1 SE, or he keeps the old flop there): +2.27 ± 0.87 bb/100
        (+2.6 SE, 1,277 changes, +0.40 ± 0.11bb each), so it is on against everybody. Facing his bet +2.00 ± 0.71, behind his check +1.72 ± 0.34, but first to act -1.44 ± 0.42 (727 bets that became
        checks, -0.35 ± 0.07bb each). Nothing was picked out after that look; his flops first to act are a lead for a test of their own.
      - The simulator has no clock in it: the same code gives the same prices to the last digit on another machine under another load, so a price that moves after a change of code is the code.
    - Bigger flop bets with one friend left (2, 2.5 and 3 pots; sims/2026-12-24-flopover/): no, -0.88 ± 0.14bb a changed bet (107; the model said +0.87), for Tada -1.21 ±
      0.26 and the others -0.66 ± 0.14, in both halves of the logs. They fold more to them than the model says (0.66 against 0.48 to today's bet), and what they call with
      beats him. The same lesson as the raise sizes above: a best reply picks the sizes the model knows least about.
    - Bigger raises over a limp at two-player tables (`big.one` with `table: 2`: 6, 8 or 10bb in place of 4bb with 0.55 of the pot or more by both models, where the policy puts it
      0.5bb or more above), **off, closed (Marwin, 26 Dec)** (sims/2026-12-24-limpraise/ for the prices, sims/2026-12-24-limpsim/ for the bots): +0.61 ± 0.19bb a changed raise on his logged hands
      (53 of 259 such spots since #2500; plain +0.73 ± 0.20; Tada +0.50 ± 0.21 of 46, the others +1.39 ± 0.37 of 7). It hangs on how often they fold to 8 or 10bb after limping,
      which nobody has seen: 10 points more folds +0.28 ± 0.18, 10 fewer +1.18 ± 0.22, nothing left at about 0.36. `folds: [sd, n, at]` stops it for a friend whose own answers at
      tables of two say he folds more than that. Why after a limp and not after an open: what the later streets add grows with the pot there (1.5bb at 8bb, 4.6bb at 30bb).
      Its simulator test failed on exactly that number: +1.09 ± 0.20bb a raise against a Tada who folds 0.05 / 0.15 / 0.20 to 4 / 8 / 10bb after limping, -0.81 ± 0.26 against one who folds 0.05 / 0.23 / 0.35 (Mark's bot +1.63 ± 0.30, bots
      folding like everybody else -1.44 ± 0.27). Break-even is near 0.29 folds to 10bb. The logs hold five such answers of Tada's, and his own advice (4bb) will not add any.
      26 Dec: so a trial in real games, with a stop at 0.29 folds, was put to Marwin: **no**. Closed for good, the raise stays at 4bb (private: notes/2026-12-26-trial-limpraise.md).
    - Flops with two to four friends left (sims/2026-12-24-flopmulti/): **no, closed until new hands**. The policy alone in place of the mix changes too much there on bots (raises that
      become calls -15.9 ± 5.4bb each), so only the step with nothing to call was priced (rule set before, read once): the 29 picks it changes gain +0.74 ± 0.31bb each (plain +0.55 ± 0.27; the 11
      since #2500 +0.58 ± 0.31), but its 4 new bets lose (-0.84 ± 0.79bb each) and the rule asked for neither kind below -1 SE. The other 25, bets that become checks, are worth +0.99 ±
      0.31bb each. That one way alone is the first question for new hands with several friends left.
  - The size of a bet or raise by the policy alone, one friend left (26 Dec; private: scripts/2026-12-26-size/, the switch as a patch): **not worth a test**, not in the code. It would only have swapped one size for another of the same
    kind, against today's final advice: never a bigger one with under half the pot by either model, never a new all-in, nor a bet that leaves under a quarter of the pot behind.
    - Simulator, a changed pick: turns +0.35 ± 0.10bb on v19r and +0.07 ± 0.22 on v16r, flops -0.98 ± 0.33 and -1.53 ± 0.58, rivers -0.89 ± 0.30 and +2.81 ± 0.75. So only the turn was left.
    - His own turns (84 of 1,335 picks change): -0.17 ± 0.31 bb/100 by the fitted weights, +0.69 ± 0.57 by the plain prices. A fair test is about 45 pieces, for at most +0.5 in the simulator.
    - What the friends do with his bets, one of them left (1,940 bets): the policy has their folds right at every size, about 3 points too many everywhere (flop first bets 0.293 real, 0.325 said; turn 0.306 and 0.334; river 0.404 and 0.456), with no slope by size
      on top. So a size is not wrong because of their folds.
    - Any switch about sizes has to be compared with the final advice, after the near-tie rule on all-ins, or it picks bets that leave next to nothing behind.
  - Against the friends' real cards (25 Dec; private: scripts/2026-12-25-lean/, kit/newhands/ends.js). Since late November the cards are known after nearly every hand, so what the live model leaves a friend with can be held
    against what he had. It is right wherever there is enough to see: his real chance to win less the model's
    - at 389 folds with one friend left: nothing off on any street, where the older solver is too low on rivers facing a bet (by 0.105 ± 0.041) and too high at flop calls (by 0.053 ± 0.023). The friend model alone
      between call and fold would change 44 of his decisions in about 4,000 hands: too few to judge, so the mix stays;
    - at the end of 1,142 hands, by the friend's last act after the flop: a call +0.003 ± 0.018 (375), a bet or raise +0.007 ± 0.012 (722); by the pot: Marwin raised first -0.018 ± 0.014 (566), a friend did and he
      called -0.024 ± 0.031 (138), re-raised +0.015 ± 0.028 (121), limped -0.024 ± 0.019 (317).
    - with the showdown lean on (`FP_TILT`, as it plays): +0.004 ± 0.013 over the 624 hands since #2500 that ended with one friend and his cards known; limped pots -0.027 ± 0.023 (26 Dec);
    - Only the newest calls stand out: from hand 3,500 on -0.094 ± 0.030 (110, 80 of them Tada's), before it +0.044 ± 0.021. A cut in time found by looking, so a lean by the last act waits for 60 new ones (kit/newhands Q14).
    - A search for what says where the model is off (street, seat, size, what the friend did on the street before, pot, table) found nothing that holds on later hands. Closed.
  - Watch: the bots jam flops wider than the friends (18 flop all-ins that became folds lost there; the friends' shown
    flop all-ins sit at 0.56 ± 0.04 of the read's range, on target); strong heads-up turn checks still read 2.4 ± 0.5bb
    high (3.3 with v1.8.81 playing the later streets), mostly Tada's bets after Marwin's check
    (sims/2026-12-22-logprice/RULE-HABITS.md).

## Logged-hand prices

- Logged-hand prices (22 Dec; Marwin, 22 Dec: "do whatever you want with development", with no new hands to go on):
  what each option of Marwin's logged decisions was worth against every hand the friends could hold there, instead of
  what the one dealt hand paid. A second yardstick for anything after the flop, next to the simulator. Private: the
  files hold accounts. /mnt/project-files/patio-solver/sims/2026-12-22-logprice/ (README.md, run-lp.sh, run-sp.sh,
  run-p.sh).
  - How: the hand is played again as logged with the reads as they stood; at each of his decisions the friends' ranges
    follow from everything they did, and every option is played out against the whole range: friends by small nets
    fitted on their logged hands (hidden cards summed over, per player, each hand priced by nets that never saw it),
    Marwin by the solver's fresh advice at every later decision, all-ins exact.
  - Checked against what came back (luck-corrected, minus the price of what he did): turns and rivers -0.40 ± 0.65bb
    over 2,889, slope 1.03 ± 0.05. Main's own EVs run about 2bb high there.
  - The strict judge (`out3/`): the nets fitted only on hands since #2500 (30 Nov), for versions that learned from the
    friends' earlier hands, so version and judge share no hand. Turns and rivers -0.31 ± 0.91bb (1,333), flops -0.18 ±
    0.91 (1,257; the slope on heads-up flops facing a bet is low, 0.23 ± 0.32).
  - Who plays his later streets matters as much as the friends do. All prices made to 23 Dec had the solver before the friend
    policy there. Priced again with v1.9.3 (24 Dec, 455 rivers with one friend left and both options): his checks first to act, which
    those prices put 1.7 to 2.1bb below what the policy said, are right (said -1.73 and -1.68 against the bet; worth -1.76 ± 0.63 on
    hands to #2499, -1.40 ± 0.43 since), and so are his river bets (+2.50 said, +2.65 ± 0.67; +1.59 said, +1.46 ± 0.31). The mix's weight
    is right there too: 0.85 on the friend policy the same, all of it or none of it no better in either half. What an older price says
    about a check, or about a flop bet, needs a look with the live version playing on (sims/2026-12-24-flopmap/ does that for his flops
    and turns with one friend left).
  - The judge itself, checked on what the friends really did since #2500 (24 Dec; each hand by the nets that never saw it). Their answers to Marwin's bets with him alone:
    1,320, folds and raises within 1.7 SE by street, friend and size. Their 1,906 chances to open the betting: 0.446 said, 0.439 done, and over 4,606 kinds of spot (friend,
    street, seat, the street before, pot, board) one stands out: **after Marwin checks the turn Tada bet 2 of 71 times where the nets say 0.30** (-5.1 SE). They have a level per player
    for the seat and one for the street, not for the two together. So what they say about Tada's turns behind a check is wrong and the rest stands, the verdict on the habits
    package for everybody else too. Prices of anything that touches that spot need the corrected nets (`nets.strict.tada.json` in sims/2026-12-24-tadaseat/: six
    levels of his by seat and street, each hand's from the others). What came of it: docs/notes/tada-mode.md, his betting by seat.
    They are right before the flop too (2,486 answers to raises since #2500): folds to his first raises 0.328 said, 0.331 done (1,207); the first raiser facing his re-raise folds 0.174 / 0.129,
    calls 0.750 / 0.774, raises again 0.076 / 0.097 (62); the friends among themselves 0.428 / 0.428 (871). And in pots he re-raised before the flop: folds to his bets 0.332 / 0.333 (45),
    their own bets after his check 0.448 / 0.361 (36, -1.2 SE).
  - Re-dealt hands (24 Dec), a way to more evidence without new hands: at his first decision before the flop nothing that happened depended on his cards, so the spot (the friend, the stacks, the
    reads, the friend's raise) is as real with any other two cards. Dealing 40 hands into each real spot gives hundreds of a pick his own hands show twenty of. The spots stay the unit (errors by spot),
    and the friends' model gets no fresher by it, so a pass only leads to the simulator. After the flop it would need cards that explain his earlier play. First use: his re-raises before the flop with one
    friend left (sims/2026-12-24-reraise/).
  - Why it matters: v19r's bots fold 0.410 of Marwin's heads-up turn bets where the friends fold 0.283 (like for like
    in size, pot and place, z -4.3; pot-size bets 0.597 against 0.422). A simulator win on turn bets alone says little.
  - Simulator players made of the same nets (fb1 to fb3, sims/2026-12-22-friendbots/): none passed its own rule. fb3
    has 54 of 455 table-check rows off by 2 SE against v19r's 74, and folds too much to Marwin's heads-up flop bets of
    1.2 pots and more (0.63 against 0.44 at the table), so v19r stays the main check.

## A learned correction and played-out picks

- Tried and dropped (22 Dec): a learned correction of the turn EVs (`input.evFix`; code at 01e5385 on
  claude/project-thread-v7ehf9, taken out again). Boosted trees on 41,000 simulator decisions whose options had been
  played out learned how far each turn option's EV is off with nothing to call, one way (no new bet under 0.45 equity).
  - It won everything on bots: same reads v19r +28.3 ± 2.8 bb/100, v16r +13.5 ± 2.9, classic +24.1 ± 6.0 and +13.0 ±
    6.4, no weak bet added. On Marwin's 1,200 logged turns, by a rule written before the look, its picks are worth
    0.058 ± 0.054bb a decision less than main's (heads-up -0.099 ± 0.067, strong hands in 25bb+ pots worst): it had
    learned to earn from folds the bots give and the friends don't. Files: sims/2026-12-22-evfix/
    (RULE-LOGGED-TURNS.md, ab2/RESULTS.md).
  - Playing each option out against friend nets fitted on hands before #2500 and taking the best (a player that can't
    run on the panel yet), judged by the strict judge on 1,359 turns and rivers since: +0.404 ± 0.142bb a decision over
    main (+2.85 SE, its bar was +3). The audit thread's friend policy scores +0.454 ± 0.134 on the same decisions, and
    on top of it play-out adds -0.032 ± 0.090. Files: sims/2026-12-22-logprice/RULE-ROLLOUT.md.
  - The heads-up flop edge at 0.10 (`{"pfFlopEdge":0.10}`) once more, same reads on fresh seeds: +0.82 ± 0.84 bb/100 by
    the fixed table weights (5,888 deals; bar +1 SE), so it stays at 0.06. Weak hands gained (0.3-0.45 equity +0.66bb a
    forked hand), good ones lost (0.6-0.8 -1.03): one number for every hand is the wrong shape. Files:
    sims/2026-12-22-ehu/confirm/.
