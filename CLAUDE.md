# Patio Solver: notes for Claude

Live solver overlay for **Poker Patio private lobbies** (pokerpatio.com/mp). The owner plays with a small group of
friends who all use helpers; everyone has agreed to it. The overlay is **read-only advice**. Keep it that way:
never add code that clicks, sends `player:game:perform_action`, or otherwise plays for the user. Keep the
`tableType === "private"` gate, so it never runs at public tables with strangers.

## Layout

```
src/engine.js            The solver (exploitative Monte Carlo + CFR solvers). Pure JS, no deps. Shared by both builds.
                         Holds the 169x169 preflop equity table (`PF_EQ_B64`, written by scripts/preflop-equity.js).
                         The river, turn, flop and preflop solvers' inner loops also run as WebAssembly SIMD kernels
                         assembled at load time (`cfrK`, `terminalK`, the turn solver's showTurn/foldTurn kernels and
                         per-card data, the flop solver's river-bet sweep; JS fallback, `useKernels(false)`),
                         bit-identical to the JS loops. Any change to CFR or leaf code in riverSolve/turnSolve/
                         flopSolve/preflopSolve (cfr loop, showAdd, foldValues, riverExtra) needs the same change
                         there; the "kernels: ... bit-identical" test catches drift for the spots it covers.
                         The manifest allows 'wasm-unsafe-eval' for this.
src/tracker.js           Socket events -> hand state, opponent tallies, solver input, linked reads, Mark and Tada modes' tags.
                         Pure JS, unit-tested.
src/userscript-core.js   iPhone/userscript UI + in-page socket hook + Web Worker solver. Since v1.8.51 the computer's full
                         solve on the phone's cores, reads and hand log in the site's IndexedDB, reads files (Known
                         gaps: Phone). The build adds extension/handlog.js and PATIO_VERSION.
extension/               Chrome MV3 extension (Load unpacked on this folder).
  hook.js                MAIN-world script: attaches socket.onAny, posts events + state snapshot via postMessage.
                         The socket is GameManager.roomConnectionManager.socket since the game's 3 Nov 2026 update
                         (GameManager.socket before; v1.8.10 and older never attach to the new game and the panel
                         stays on "Connected. Advice starts with the next hand."). Since v1.8.12 a watchdog posts
                         `hook:health`: 'nosocket' (a table on screen, no socket for 15 s) or 'silent' (the chips move
                         twice over 20 s with no socket event); both panels show a red dot and say Poker Patio may
                         have changed (advice still runs). test/harness-watchdog.js checks both builds.
  overlay.js             Isolated-world panel (shadow DOM), owns the tracker, stores reads in chrome.storage.
  handlog.js             Hand log storage: one chrome.storage key per hand (unlimitedStorage), newest 1,000 kept.
                         Exports (v1.8.21): "Hand log" opens a list: New hands (since the export mark, `nextMark`),
                         one session (45-minute breaks, `sessions`) or everything; one hand per line (`toFile`).
                         Each session can be left out of the reads there (v1.8.47, Known gaps: Left-out hands).
                         `onePanel` (v1.8.63): one panel at a time owns the reads and the log (Known gaps: One panel
                         at a time); both panels use it.
  backup.js              A copy of the reads (and the newest 150 hands, no raw events) in pokerpatio.com's IndexedDB,
                         which survives removing the extension; a fresh install loads it (v1.8.5).
  background.js          Service worker. Forwards solves to the offscreen page (falls back to analyzeSync itself).
  offscreen.js/.html     Full-power mode: pool of solver-worker.js Web Workers (cores - 2). Each runs a Monte Carlo
                         share with `partial: true` (and, heads-up on the turn, its own turn solve for `turnMs`:
                         10% of the time left on the game's clock, 1-1.5 s, 1.5 s if unknown; the clock is 23 s), with
                         its own river-card samples; one final analysis with `merge` adds the tallies, averages the
                         turn solves (`solvedMerge`) and runs the preflop and river solvers. Budget = POWER x the
                         phone's (24x MC, 8x plan samples, 16x river and 4x preflop iterations). The overlay shows
                         only the full solve: the quick read (phone budget on one more worker, shown first) was
                         dropped in v1.8.0 at Marwin's request; if hero acts before the full solve, nothing is shown
                         or logged for that decision (older logs may carry `advice.quick`). The tracker's `turn`
                         event carries `timeLeftMs` for `turnMs`. With
                         `FLOP_SOLVER` on, flops get the same treatment as turns (`flopSolver`, `flopTimeMs`).
  slim.js                Shrinks a result for the overlay (used by background and workers). It passes the per-player
                         read fields the hand log keeps (noteAdvice's chTilt, vr, hpOwn, rrTilt, act, noise, certainty,
                         br); before v1.8.45 they never reached the extension's log. src/userscript-core.js has its own
                         copy for the phone; the "survive both panels' slim" test checks both.
  engine.js, tracker.js  COPIES of src/ written by the build (blueprint.js too). Edit src/, then run the build.
  blueprint-{3,4,5}max.bin.gz  Trained self-play blueprints (150bb), loaded by the panel; not in the dist zip.
dist/patio-solver.user.js       Built userscript (Userscripts app on iOS Safari, Tampermonkey, Violentmonkey).
dist/patio-solver-extension.zip Built extension zip.
docs/protocol.md         What the game's socket sends. Read this before touching tracker.js.
docs/switches.md         One table of the engine's input switches: default, what each was decided on, what would change it.
src/blueprint.js         Blueprint lookup (history, seats, heroName, startStack from solverInput).
blueprint/               trainer.c (MCCFR self-play trainer), run.sh (chunked training that resumes), publish.sh,
                         coverage.js, README.md (training runs and numbers).
test/                    replay.test.js, policy.test.js (the friend policy) and blueprint.test.js (node), fuzz.js (random
                         spots and random socket hands for property tests), Playwright harnesses (PICKS=1: the friend
                         model and "Old picks" on the panel and in the hand log), recorded + synthetic fixtures
                         (synth-showdown.json: heads-up hand that ends with the opponent's cards shown;
                         real-multiway-flops.json: three real 3-4 way flop inputs, names removed).
                         sim/exploit.js: friend bots with one tendency pushed hard (river bluffs, light 3-bets,
                         overbets, barrels, `sticky`: punishes hero's postflop raises, or `adapt`: all pushed as far as hero over-folds) and what calling each
                         bet hero faced would have been worth.
```

## Commands

```
npm run build            # copies src/ into extension/, builds dist/ (bumps manifest version from package.json)
node scripts/preflop-equity.js   # rebuilds the preflop equity table in src/engine.js (~1 min on 4 cores)
npm test                 # node replay tests: real recorded hand + synthetic 3-handed hand
npm run test:extension   # loads the real extension in Chromium on a fake pokerpatio page, replays a hand
npm run test:mobile      # runs the userscript on an iPhone-sized fake table, replays a hand
node test/sim/run.js ...  # THE simulator for measuring changes: duplicate deals, AIVAT luck correction, paired A/B
                         # (--a-opts/--b-opts JSON or --a-ref/--b-ref), bots fitted to Marwin's friends. Read
                         # test/sim/README.md. Read aivatBB100 ± aivatSE100 (diff.* for A/B).
                         # --budget live (the computer's full solve: phone budget + turn solver at 100 iterations)
                         # and --budget phone: judge every solver change at live, and run both for any change
                         # touching flops or turns. The default (3,000 Monte Carlo, 120 river) is for quick checks.
                         # Main check for solver changes from 5 to 11 Nov: BOTPROFILES=test/sim/profiles-v12r.json,
                         # the regulars Marwin usually plays (one bot per regular account, v12 habits).
                         # profiles-v13r.json (v12r with heroRiverFloor: answers to hero's river bets by made-hand
                         # strength) is closer to the friends' heads-up folds to hero's river bets and further from
                         # their 3-4-handed ones (test/sim/README.md); a second look, not the yardstick.
                         # profiles-v14r.json (11 Nov): v12r with the answers to bets (by size, heads-up or multiway,
                         # hero's or anyone's) and to Marwin's first preflop raises (by raise-to) fitted to the logs
                         # (test/sim/fit-v14.js from BOT_DUMP decisions). Live table check: rows off 47 -> 23, hero's
                         # sim result 2.92 -> 1.89 bb a hand, the table 0.82.
                         # profiles-v15r.json (11 Nov): v14r with the answers to Marwin's first preflop raises fitted
                         # by table size too (`pfContShiftN`, fit-v14.js --by-size; friends fold to his 3.5-5bb opens
                         # 0.38 heads-up, 0.79 4-handed). Live table check by table size: rows off 92 -> 90, preflop
                         # rows 25 -> 16; heads-up opens folded 0.58 -> 0.46, the friends 0.38. The main check on
                         # 11 Nov until v16r.
                         # profiles-v16r.json (11 Nov): v15r with river bets at the friends' size (`sizeSt`
                         # [0, 0, 0.55]: the bots bet a median 33% of the pot on the river, the friends 68%). The main
                         # check 11 Nov - 10 Dec (live table check pooled: rows off 32 -> 26, bet-size rows 9 -> 2;
                         # hero's sim result 2.24 -> 2.02 bb a hand, the table 0.82); the second look since v17r.
                         # profiles-v17r.json (10 Dec): refitted on the regulars since 21 Nov (one bot per regular with
                         # 120+ hands, f1-f10, seated as often as each played at that table size: `seatWeight`), each
                         # regular's answers fitted on their own hands with the group's as the fallback, plus the small
                         # blind's play, preflop trapping, raises by bet size, first-to-act bets by initiative and the
                         # answers to each other's raises (bots.js v17r knobs). The main check on 10 Dec, the second
                         # look since v18r. Table check against the hands since 21 Nov (default budget): rows off
                         # v16r -> v17r 21 -> 12 heads-up, 61 -> 31 3-handed, 43 -> 34 4-handed, 57 -> 43 5+ handed,
                         # 72 -> 28 pooled. Hero's spots looked better against the bots (advised EV 0.96 vs 0.65 bb a
                         # hand): test/sim/README.md, v17r.
                         # profiles-v18r.json with `--stack-mix real` (10 Dec night): v17r plus the answers to
                         # re-raises before the flop by role (`pf3b`: v17r's bots continued 0.67-0.91 against hero's
                         # re-raises where the friends continue 0.17-0.46), to others' 8bb+ raises (`pfBig1`), and big
                         # opens and all-in re-raises by depth (`bigOpen`, `rrShoveDepth`); `--stack-mix real` deals
                         # every seat a stack drawn from the table's since 21 Nov (test/sim/stacks-real.json; the
                         # effective stack runs 41 / 112 / 209bb at the 10th / 50th / 90th percentile, the sim's 150
                         # was deeper than 70% of real hands). THE MAIN CHECK since 10 Dec night: pass both. Hero's
                         # rows, table / v17r / v18r with the mix (default; live): advised EV at the first decision,
                         # re-solved on the current engine, 0.75 ± 0.05 / 0.98 / 0.82 (0.86); hero's result
                         # 0.85 ± 0.60 / 2.26 / 1.28 (1.19 ± 0.36); TD of preflop raises 2.98 ± 0.60 / 4.72 / 3.22
                         # (3.32). Most of v17r's gap was depth (v18r at 150bb: 0.95, 2.01, 4.68). Rows off pooled
                         # 38 -> 38, by table size 144 -> 123; first live-budget table check 29. test/sim/README.md, v18r.
                         # The main check on 10 Dec night until v19r, the second look since.
                         # profiles-v19r.json with `--stack-mix real` (10 Dec night, late): v18r plus the answers to
                         # hero's river and turn bets by hand strength (`riverAns`: hero's first river bet is answered
                         # softly by the hand's share of all hands it beats, the line rising with the bet in big
                         # blinds, each regular's level shrunk to the group's; `turnCut`: hero's first turn bet by
                         # heads-up / multiway and size, per regular). v18r's sharp 0.55 line called hero's river bets
                         # only with strong hands (heads-up callers under 0.45 of all hands 0.07, the friends 0.17;
                         # multiway callers at 0.7+ 0.61 against 0.17) and called his multiway 85%+ turn bets far more
                         # (folds 0.52 against 0.79). THE MAIN CHECK since then: pass both. Rows off pooled v18r ->
                         # v19r 42 -> 29 (default), 22 -> 16 (live), by table size 124 -> 115. Still short: heads-up
                         # folds to 25bb+ river bets (0.48 against 0.61, z -1.5), so value bets get paid a little
                         # more than at the table. test/sim/README.md, v19r.
node test/sim/run.js ... --session N   # sessions of N hands: trackers' clocks break between them, and with
                         # BOTPROFILES=test/sim/profiles-v19r-drift.json each regular's preflop style drifts by session as
                         # the friends' does (14 Dec; test/sim/README.md, "Session drift, v19r-drift")
node test/sim/run.js ... --fork   # same-reads A/B (11 Dec; test/sim/README.md, "Same reads in both arms"): one table history.
                         # A plays every hand; B's tracker watches the same hands and B's solver is asked at each of A's
                         # decisions; a hand where B picks something else is replayed for B from that decision (a copy of
                         # B's agent as it stood there, same cards, stacks and bot random numbers). So every difference
                         # starts at a decision the change made (no drift from reads that parted), A is the classic A to
                         # the last digit, and the compute is the same. Same deals, default budget, v19r: a small river
                         # change (riverLine, heads-up, 800 deals) classic +1.1 ± 13.9, same reads +3.3 ± 2.3 (3% of the
                         # deals for the same precision); a preflop read that forks one hand in nine (raiseMix, 4-handed,
                         # 300 deals) classic +30.0 ± 29.2, same reads +18.9 ± 23.2, with --fork-rollouts 4 (each side of
                         # a forked hand over 4 futures) +1.8 ± 14.1. It leaves out what B's own play would have taught it
                         # later (other showdowns, other answers to its own bets), so a change about what hero learns from
                         # playing differently needs the classic run. --fork-check proves every copy (sum.fork.bad must be
                         # 0; selftest.js runs it). Two solver variants only. A same-reads run needs its own rule set
                         # before it, like any other. Watch (AFTER_CALL_TREE, 11 Dec): its classic run's first changed
                         # hands came out 2.1 SE under the fork's forked hands; check it on a neutral change.
                         # Since 22 Dec --fork-hands (with --fork-rollouts 24): the other futures deal the bots other
                         # cards too, drawn from what they could hold given their own policy (48 deals: as dealt +8.3 ± 17.6,
                         # with it +7.9 ± 7.1), and --fork-skip tada | mark asks B only where that mode's part acted (a
                         # switch that can act nowhere else; the same block in a little over half the time). Since 23 Dec
                         # --fork-skip post --fork-share for changes before the flop only (60% of the time), and --fork-spot option |
                         # first for a change that acts in one rare spot before the flop (only hands that reach it are played).
node test/sim/run.js ... --oracle   # the option map (11 Dec; test/sim/README.md, "The option map"): one solver plays; at a
                         # sample of its decisions (by street, `--oracle pre=..,raised=..,flop=..,turn=..,river=..`) each of
                         # its top options is played out from a copy of the agent there over the same K futures
                         # (`--oracle-rollouts` 6, `--oracle-opts` 5; the fold rides along as one more when it is not
                         # among them; a rate of 0 leaves a street out), luck-corrected. `node test/sim/oracle.js <blocks>`
                         # then says where a fixed alternative (the runner-up, the passive or aggressive option, the next
                         # size up or down) beat the pick, in bb a decision and bb/100, next to what the solver's EVs said,
                         # and facing a bet how calls and raises came back against their EVs with the fold as the anchor
                         # (SEs clustered by hand; `--by` takes hand, pos, pot, who and init too).
                         # A map of where to look against the bots, not a test: a lead needs its own rule and A/B.
                         # `--oracle-check` proves the copies (selftest.js). About 3-5 times a plain run at the default rates.
node test/sim/table-check.js --real <logs> --sim <entries.json...> [--match-seats]
                         # the rows a bot set must match (answers to bets and raises, preflop raises and re-raises, shown strength
                         # by chips in, TD by street, result, others' bet sizes), real and simulated side by side
                         # with z; the sim side is fold-cal.js --entries. Hands in test/exclude-hands.json (deliberate plays, e.g. 10 Nov #24,
                         # Marwin giving chips away) are left out of every log tool (loadHands; merge-logs.js
                         # --keep-excluded keeps them).
TRUTHDUMP=<file> node test/sim/run.js ...  # every hero decision after the flop with every seat's real cards; then
                         # node test/sim/truth.js / truth-answers.js <file> [A|B]: the read's equities and answers against
                         # the bots' real hands, with no showdown selection (test/sim/README.md, Checking the bots)
node test/bench.js       # engine speed; --ref <git ref> checks results are bit-identical (speed changes must be)
node test/merge-logs.js <out.json> <exports or folders...>  # one merged log: each hand once, fuller copy kept
                         # (exports since v1.8.21 hold only new hands; every log tool below takes several
                         # exports or folders and merges them the same way, `loadHands` in merge-logs.js)
node test/reads-bench.js <logs>  # how well reads predict actions and shown hands (see Known gaps)
node test/fit-priors.js <logs>   # refits the home-game read prior (READ_PRIORS.home) from hand-log exports
node test/replay-log.js <log> [hands] [--vs <checkout>]  # re-runs the solver at every hero decision of an export
node test/log-luck.js <logs> [--out luck.ndjson]  # luck-corrected results for the real logs: hero's result per hand and
                         # what came back from each decision (`back`, `backAdj`), less the luck of the board cards from
                         # his side (exact at all-ins) and, for results, the deal. Join with captures or decision tables
                         # by the hand's `t` and `di` (hero's own decisions in order, blinds not counted). Known gaps:
                         # Luck-corrected log results.
npm run sim              # old heads-up simulator (kept for continuity); see test/sim.js for args
node test/sim-multi.js <hands> <solver|baseline> <3-6 players> <station|typical|maniac|mixed> <seed>
                         # multiway simulator; DUP=1 (default) replays each deal from every seat, DIAG=1 logs decisions
                         # both sims: PF=0 (preflop solver off), PFIT=n, TURN=1 (turn solver on, TURNIT=n), TAG=name;
                         # sim.js DUP=1 plays every deal twice with seats and cards swapped
```
Playwright harnesses write screenshots to `test/out/` (gitignored). Always rebuild before the browser harnesses.

## Things that are true about the game (see docs/protocol.md)

- `makeBetValue` = chips added by that action. First bets on a street arrive as `actionType: "raise"`.
- `socket.onAny` fires before the game's handlers, so snapshots are pre-event. Stacks in the snapshot at
  `game:player_turn_started` are current.
- Hero's hole cards: ids from `game:cards_dealt_to_player` for hero's `posType`, values from `game:update_card_data`.
- Board: `game:cards_deal_to_stack` with `stackID: "community_stack"`.
- New hand = `game:stage_began` with `stageType: "set_blinds"`. End = `showdown` stage / `game:game_ended`.

## Known gaps / ideas

- Merge bar (Marwin, 5 Nov): a change goes in switched on when it wins in the simulator (the regulars: v19r with `--stack-mix real` since late 10 Dec night, v18r with it earlier that night, v17r on 10 Dec, v16r from 11 Nov, v15r and v14r earlier that day, v12r before) with npm test
  passing. A fix the simulator can't judge (the bots don't have the habit it reads) is decided on the logs and how the
  group plays: on if the log evidence is clear and the simulator shows no real loss (checkBetTilt, bigRaiseRange;
  mwBetFold until its later hands disagreed, v1.8.42; its replacement MW_BET_SLOPE won on bots given the habit, v1.8.52).
  Per player (Marwin, 5 Nov: "never ever generalise, everything has to be player specific, unless data is insufficient"):
  every read, fix and exploit is built per player, with the group's number only as the starting point a player moves away
  from as their own hands come in (shrunk by how much data there is: deepShoveTrust, heroPotLearned, mwBetOdds,
  checkBetLearned). A flat group rule is only for what can't be counted per player.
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
    - Open: `big.option`, bigger raises (to about 10bb) from the big blind over two or more limps where the usual advice raises:
      a hint of about 1bb each on 41 hands, its own simulator test is written (sims/2026-12-23-preflop/sim-bb/).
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
    - Not gaps: the live solve of a flop against several friends picks as one several times finer does (35 of 35), and on his
      2,645 priced flops the pick is the right kind of play in nearly every group.
  - Watch: the bots jam flops wider than the friends (18 flop all-ins that became folds lost there; the friends' shown
    flop all-ins sit at 0.56 ± 0.04 of the read's range, on target); strong heads-up turn checks still read 2.4 ± 0.5bb
    high (3.3 with v1.8.81 playing the later streets), mostly Tada's bets after Marwin's check
    (sims/2026-12-22-logprice/RULE-HABITS.md).
- Log captures (6 Nov): `solverInput()` copies each opponent's tally one level deep (Object.assign onto blankTally), so
  nested parts (st, vs, betSize, shows, jamShows, mwFolds) stay live. A script that keeps the inputs while replaying a
  log and writes them at the end gives every decision the counts of later hands. Copy with JSON at capture time
  (see Raw recorder). The scripts that kept inputs and wrote them later (in /mnt/project-files/patio-solver/scripts/:
  2026-11-02-allin, 2026-11-04-session, 2026-11-05-headsup, -session2, -session3, -evening/capture.js,
  2026-11-06-session/capture6.js, 2026-11-03-linked-reads/session.js; leakhunt-2026-11-06/scripts/capall.js) copy each
  input since 6 Nov; numbers made with them before then are in-sample for unlinked players (linked reads are fresh
  copies). The merged fixes' evidence came from shows or from captures written as they went (audit-2026-11-04,
  leakhunt-2026-11-05, river-bluffs capture-resp.js, shove20 capshove.js). Re-checked on frozen captures: v1.8.28's
  mwBetFold and checkBetTilt evidence holds, v1.8.29's per-player reads tie the flat rule instead of beating it
  (below), and the 6 Nov leak hunt's numbers move by a point or two at most (leakhunt-2026-11-06/RESULTS.md, "Clean
  re-check").
- Seat order (verified on Marwin's live 3-5 handed tables): seats run in ascending number, except `s3_v2`, which
  sits between s9 and s10 (seatKey 9.5). `seatOrder()` pins SB, BB and UTG from `game:dealer_updated`
  (`h.sbPos/bbPos/utgPos`); 111 of 111 logged hands match the server's action order.
- Chip accounting: inputs `heroBet`, `opponents[].bet` and `opponents[].heroIP` (hero acts after them). `potWin` (in
  the result) is the pot minus the part of a bigger bet hero can't match (`uncalledChips`); potOdds and every solver
  use it. Opponents with stack 0 can't fold; `realize` isn't applied when nobody can bet any more; calls and raises
  charge only what each opponent still owes on the street; `playOut` takes a `room` cap for the opponent's chips.
- Host stack changes (v1.8.31): when the host sets a stack mid-hand (game log chat line `pss`, `amt` the new stack
  behind, `ostk` the old one), the tracker moves that player's starting stack by the change (`p.start`; hand log
  `players[].adminStack`), so the chips still match the table and the hand's result leaves the change out. Before, the
  safety net stopped advice for the hand ("Lost track of the chips"): 6 Nov afternoon #1, where the host paused after a
  hand played at the old 5/10 blinds and set two stacks. All logs have 15 `pss` lines; that was the only one mid-hand
  for a player dealt in (6 Nov later: a second, #50, Mark 399 -> 199 before his first action; v1.8.29/30 lost the chips
  there, v1.8.31 replays it clean). A `pss` after a hand whose result still waits for the next hand's stacks moves the
  start the same way.
  Stack resets (v1.8.33): `admin:game:player_stacks_reset` (`newStackAmount`; chat `lss`, "All player stacks were reset
  to $200") after a hand without a payout used to land in that hand's result, which the hand log reads from the next
  hand's starting stacks: 6 Nov later #28 (hero -152bb) and #68 (+79bb, Mark -86bb), both hands the host stopped with
  only the blinds in. A hand stopped before the payout (`admin:game:game_stopped` before `game:game_ended`, `h.stopped`)
  hands every bet back (the 3 such hands in the logs without a reset: every stack the same the next hand), so with a
  reset its result is 0 for everyone; any other hand without a result keeps none (`h.noSettle`). The entry gets
  `stackReset` (the new stack). Hand-log results only; reads and advice don't change.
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
- Multiway river (2-5 opponents, no side pots): `riverSolve` against the field as one opponent whose range is the
  strongest live hand, sampled jointly; it plays like the aggressor or the stickiest caller, with `fieldStats`: the
  field folds only if every player folds (`foldAtSize` multiplies each player's own heads-up curve, see Multiway fold structure; before v1.5.0 it used one
  player's fold rate and bluffed multiway pots far too often) and bets or raises if any of them does.
- Multiway turn (computer, 2-4 opponents, no side pots): `turnSolve` against the field (`turnField`: the live hand
  with the most turn equity, sampled jointly), with `fieldStats`. Hero's showdown share is scaled by
  kappa^(0.4^bets) (`cfg.multi`, `showMulti`): kappa is hero's river share against every live hand over the share
  against the field's hand, and each bet or raise on the way leaves only part of the other players in.
- River solver (`riverSolve` in engine.js): heads-up river spots (and multiway as above). Discounted CFR over hero's range vs the
  opponent's, with hero bets of 33/66/100% pot, the opponent's usual bet size and one raise. The opponent plays
  their read's strategy with weight `exploitWeight` and an adaptive one with the rest. Hero's range comes from
  `input.heroActions` (passed by the tracker) run through `buildRange` with `HERO_STYLE` stats. When it runs, its
  frequencies and EVs replace the Monte Carlo ranking, and the Monte Carlo is cut to 6000 iterations (equity only).
- River boards that are a straight or better by themselves: hands that only play the board call any bet
  (`boardPlayers`; Monte Carlo, river solver, turn solver's river subgames). They used to fold like air, so the
  advice bluffed into players who could only chop (Marwin's log, 2d7h on Jd Qc Tc 9h 8c).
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
- Preflop ranges are soft (`topClassWeights` uses a sigmoid edge, plus a small floor for every hand). Hard top-X%
  cut-offs gave zero weight to hands people really play (KQo raises at 8% PFR), which made reads predict shown
  hands worse than a random guess in the simulator and led to bad turn/river calls.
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
- Reads model (`computeStats` in engine.js): hierarchical Bayesian. VPIP, PFR (share of VPIP), bet, fold and raise
  (share of continues) are logistic random-effects fits (`fitFamily`): rate = sigmoid(mu_context + u + v_context),
  player effect u with a Student-t(3) prior (scale `tau`), per-context effects v (`tauC`). Contexts: position, street,
  c-bet, heads-up vs multiway (fold only; tally `stMw`, older tallies keep `stOld`). Other rates are beta-shrunk
  (`betaRate`). Priors live in `READ_PRIORS`: `home` (= `typical`, fitted on Marwin's three logs, 278 hands, with
  `node test/fit-priors.js <logs>`), `tight`/`loose` (shifted home), `solid` (the old typical; `HERO_STYLE`, used for
  hero's own range). `pool` (tracker `poolTally()`, every known player's counts) adds the table's own rates to the
  prior (`POOL_K` 120 pseudo-counts, minus the player being read). With the home prior the solver reads friends'
  ranges as wider and weaker than before: it opens more, re-raises more in min-raise wars and calls wider on the river.
- Multiway pots: `computeStats(..., { multiway })` uses multiway fold rates (friends fold more with others still in);
  createAnalysis also builds `statsHU` and `planFor` (playOut) uses it once everyone else has folded.
- `ctx.reraised` (opponent 3-bet or more preflop): fold rates x0.65 in odds (`reraisedFold`).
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
- Range noise (`applyAction`): each line keeps a share `rangeNoise` (home prior 0.45, MAP per player from showdown
  likelihoods `nl` over `NOISES`) of hands that take it whatever their strength; on bets it scales with bluff share
  and bet size (`rangeNoiseAgg`). Without it shown hands scored worse than a random guess.
- Raise wars: 4-bet/5-bet ranges are the narrowed range plus ordinary hands (VPIP range); the ordinary share is
  clamp(2.2 x PFR/VPIP, 0.1, 1) x the narrow range's mass (`WAR_MIX` 2.2), so it differs per player.
- Turn and river raises keep only a quarter of the range noise, with no extra for small raises (8 of 10 shown river
  raises were strong).
  `input.flopBigRaise` (off) does the same for flop raises of pot or more: in the 31 Oct + 1 Nov logs 5 of 6 shown
  postflop raises of pot or more were top pair or better, and a 6.7x-pot flop check-raise shove (Aura Qd7d on Qs 7h 8s)
  was read as 31% no-pair hands. On that spot it only moves hero's equity 0.69 -> 0.67 (still a call). Not judged on
  the simulator: the bots pick postflop raise sizes independently of their hand (`raiseShove`), so they would score it
  against an assumption the logs contradict. On the reads benchmark (187 hands) it made shown hands after raises of
  pot or more fit worse (x1.25 -> x1.13, 6 shows; all shows x1.63 -> x1.62), so it stays off. Revisit with more
  shown big raises.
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
- `betcall` street action (bet, then called a raise): buildRange applies the call after the bet; counts as aggressor.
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
- Showdown-based reads move slowly (#60): `SHOW_VALUE_K` 30 pseudo-shows behind a player's value share of bets
  (`stats.valueShare`, was 5) and the home prior's range tilt penalty k 30 / kUp 100 (was 6 / 20). Per-player
  showdown fits overfit: shown hands were predicted worse the more a player was seen. Shown-hand likelihood on
  simulated bot hands x1.75 -> x1.80, real logs x1.69 -> x1.70 (players seen most x1.65 -> x1.70). Simulator
  +26.7 ± 14.5 (2,000 deals 4-handed). Ignoring showdowns in the reads altogether was +16.6 ± 16.5; per-bot action
  reads vs the table average came out about even over three seeds (+24 ± 20, +9 ± 21, -4 ± 21 for dropping them).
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
- Close spots return `mix` (two options with frequencies) and `best` is picked from it with the input `seed`, which
  the tracker randomizes per decision. Pass `mix: false` and a fixed `seed` for deterministic tests.
- `db.history` keeps the last 150 hands in the page; the extension stores each hand under its own key
  (extension/handlog.js, unlimitedStorage) and keeps the newest 1,000 with raw events (#59). Until v1.8.20 the "Hand
  log" export had all of them, so every export repeated every older hand (612 hands, 20 MB on 5 Nov). Since v1.8.21
  "Hand log" opens a list on the panel: "New hands" (the hands after the export mark, `patioSolverLogMark`, kept apart
  from the reads), one of the newest 6 sessions, or "Everything". The mark moves over the hands an export or an Import
  covers without a gap (`nextMark`); the newest hand counts only once it has its result and ended a minute ago, so it
  can be in two exports. With no mark yet (first export of this version), a session export counts the hands before
  it as exported. Files are named by their hands' local time range and hold one hand per line (about 40% smaller than
  the old indented JSON; a session is about 20 KB a hand). Analysis: pass the folder of exports (or several files) to
  any log tool, or merge them with `node test/merge-logs.js`. The phone's "Hand log" works the same since v1.8.51
  (its newest 1,000 hands in IndexedDB; before, its 150). Each entry has `log` (every action in order with
  `amt` added, `to`, `pot` before it, `facing`, `stack` before it, `potPct` for bets/raises, blinds as `sb`/`bb`),
  each player's starting `stack`, `advice` (pot, price, equity, hand, top 5 options with EVs, reads, hero's actual
  action in `did` and `followed`), and `net`/`heroNet`/`heroNetBB`, filled in from the next hand's starting stacks.
- Two panels on one table (v1.8.62): on 10 Dec from 22:08 two panels were open on the table (most likely two tabs), and
  each logged every hand, with its own advice, under a start time 1-3 ms from the other's (8 hands; 3 with different
  advice, and at #137 Marwin bet the other panel's size). Both solved every decision on the same computer. A copy has the
  same dealt cards' ids (`game:cards_dealt_to_player` uniqueIDs, drawn fresh each hand) within 5 s (`COPY_MS`); the
  start time + hero's cards key misses it. handlog.js `copyKey` / `dropCopies` (the first in list order stays):
  `exportAll` (Import's rebuild, Leave out, the one-time tags) leaves copies out, Import doesn't add a copy of a hand
  stored or of another one in the files, and `loadHands` (merge-logs.js) drops them (`info.copies`; `keepCopies` keeps
  them). File exports keep both, so the export mark still covers every stored time. All logs: these 8 and no others.
  Both panels check 4 s after a hand ends whether storage holds another copy of it (`copiesOf`, reading only the keys
  within 5 s; null without getKeys) and say so in red at the top until a hand comes without one (the phone's bar and the
  computer's folded header say "2 tabs open"). `TWO=all npm run test:extension` / `test:mobile` (every panel on, as
  before v1.8.63) open a second tab on the table and check both notes come and go; Import of 10 Dec's doubled export adds
  140 hands (8 already here). The live reads were never counted twice (each panel's tracker saw each hand once and the
  last save wins); a rebuild from the doubled log would have. Since v1.8.63 only one panel plays (next note), so this is
  the backstop for browsers without Web Locks.
- One panel at a time (v1.8.63, handlog.js `onePanel`; Marwin, 10 Dec: "work on this, until it is finished"): v1.8.62 kept
  the copies out of everything that reads the log, but both panels still solved every decision (on the computer they
  shared the offscreen pool, so each solve got about half of it), logged every hand, and saved their reads over each
  other's (the last save wins, so a link, Mark mode, Leave out or Reset made in one tab could be undone by the other's next
  save). Now one panel owns the reads and the hand log, holding a Web Lock (`patio-solver-panel:extension` /
  `patio-solver-panel:phone`); a panel in another tab stands by: it says "Patio Solver is on in another tab" (the phone's
  bar "On in another tab") with a "Use this tab" button, keeps no tracker, and solves and saves nothing.
  - Ownership moves only when a hand starts (`set_blinds`), never mid-hand: to the tab where "Use this tab" was tapped;
    else to the tab in use (visible and focused), unless the owner is in a hand at another table (its newest word on the
    BroadcastChannel, under 10 minutes old); else to a tab at this table if the owner didn't say it started this hand
    there within 1 s (a lobby tab, or a page that stopped). It moves at once to a waiting tab when the owner's page closes
    or reloads. At most once a start: both tabs see a start in either order, so a tab the lock was just taken from doesn't
    take it back for that start (`justLost`). The new owner loads the reads and the hand log as stored then (`boot`) and
    plays the hand from its start (events that came while it decided and loaded are kept, `pending`).
  - The phone saves a hand the moment it ends (game_ended), not 1.5 s later, so a takeover at the next start loads it.
  - No Web Locks (old browsers), or `data-patio-solver-panels="all"` on the page: every panel runs as before.
  - Limit: a hand whose result waits for the next hand's stacks (no usable payout, `settleLog`) keeps none when the other
    tab takes over at that start, since the new owner never saw that hand. The payout settles nearly every hand.
  - Tests: handlog.test.js (fake Web Locks and channel: first tab, tab in use, tap, owner away, owner at another table,
    close, three tabs, the start seen in either order); `TWO=1 npm run test:extension` / `test:mobile`: two real tabs, 5
    hands across every handover, each hand logged once with its advice, the reads counting every hand. Test pages say
    which tab is in use with `data-patio-solver-focus` "1" / "0" on <html> (Playwright tells every page it has focus).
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
- Raw recorder (`recordRaw` in tracker.js): each hand-log entry has `raw`, every game event of the hand
  (`{ t: ms since set_blinds, ev, d, s?: [id, name, stack, pos, state, authUserId] }`; the account id since
  v1.8.1), for the newest 100 hands in memory (stored for the newest 1,000 by both panels; the userscript kept 60 in
  localStorage until v1.8.50, and still does where IndexedDB fails, dropping raw first when full). Both hooks forward all
  `game:`/`player:game:`/`admin:game:` events and `game_log` chat for this; the tracker ignores unknown ones.
  Replay a raw hand by feeding `d` back through `handle`.
  When a replay script keeps solver inputs to solve later, copy each one when it is taken
  (`JSON.parse(JSON.stringify(t.solverInput(...).input))`): an unlinked player's input shares its nested read (per-street
  counts, size answers, shows, jamShows, mwFolds) with the live tally, so an input written at the end of the replay carries
  later hands (6 Nov: 15 of 136 re-solved picks changed with the copy; the 5 Nov evening and leak-hunt captures had it).
- Import (v1.8.1, panel button "Import"): removing the extension in Chrome deletes its storage, so a fresh install
  starts with no reads and no hand log (1 Nov: Marwin deletes and re-adds it for every version, so the reads started
  from zero although Jagger and PermPetch were 31 Oct's phuketdemon and MaPokerrk). Updating in place (same folder,
  reload arrow on chrome://extensions) keeps everything. Import adds the hands of hand-log exports to the stored log
  (`handLog.addHands`, newest 1,000 kept) and rebuilds the reads by replaying every stored hand with raw events
  (`PatioTracker.rebuildReads`, about 15 ms a hand). Older logs have names only: a name maps to the account id its
  chat lines carried that day, else to the id the current reads use for that name, else "name:<name>". A current
  read with clearly more hands than the rebuilt one (history beyond the stored log) is kept. The tracker takes its
  time from `now()` (`tracker.clock` if set); the rebuild replays each hand on its recorded times, so think times
  (`tt`, shows' `ms`) come out as played (they were about 0 in v1.8.1's rebuild).
  Since v1.8.5 the panel also keeps a copy of the reads in the site's own storage (extension/backup.js: IndexedDB
  "patio-solver" of pokerpatio.com, which Chrome keeps when the extension is removed), written at most every 15 s.
  A fresh install (no reads in chrome.storage) loads it and says so on the panel, so Import is only needed for a new
  computer or browser profile. A copy that couldn't be read isn't written over, nor one with far more history than
  the reads replacing it (under half, unless "Reset reads" was pressed). `REINSTALL=1 npm run test:extension` wipes
  the extension's storage after the replay and checks the reads come back.
- Left-out hands (v1.8.47; Marwin, 24 Nov: the friends played 20:07-20:38 for fun): "Leave out" on a session in the
  panel's Hand log list takes its hands out of the reads, as if they were never played; "Put back" undoes it. The
  ranges are kept with the reads (`db.leftOut`, hand start times, both ends in; `PatioTracker.leftOutTest`), so
  Import's rebuild leaves them out too (`rebuildReads` opts.leftOut), and exports mark those hands `excluded: true`,
  which `loadHands` (merge-logs.js) and calibrate.js drop like test/exclude-hands.json (now also `ranges`: 24 Nov
  20:07-20:38, 65 hands). The hand log keeps them. `PatioTracker.dropHands(db, stored, isOut, { was })`: every count
  shrinks by one factor a hand (DECAY) and what a hand adds depends only on its events, so a count before = (count now
  - the same hands replayed from zero) / the shrink they applied (a `_k` probe), exactly. Lists drop the entries those
  hands added at their end and get back the ones they pushed out of a full list from up to 400 earlier stored hands
  (a regained entry's read-dependent part, a show's fit or a chance's P(bet), as the reads then see it). The read's
  accuracy (`pred`) is matched by replaying from the state before until it ends where the reads are, and the later
  hands that stay in are replayed on top. On all logs plus that session (links from the start; scratch check): the 5
  reads it touches come back within 1e-14 of a rebuild that never saw those hands, pred too, and PrimeTada's betRecent
  (60 entries, all from that session) regains its 28 older ones; leaving out only the first 30 hands and keeping the
  rest gives the same. A link made during those hands counts from their start (Nigstar123's account was joined at its
  first hand, so the group's other ids shrink once more: 0.3%). `check` is the largest count gap between that replay
  and the reads (0 when the log has every hand the reads saw; a hand that starts and is never played shrinks counts
  without being logged); the panel says so above 0.5%. makePredictor caches the average player's read until the pool's
  preflop folds change, so in made-up hands where nobody folds preflop a replay that starts partway scores pred.pop
  differently from the table (the test uses an uncached predictor).
- Bet-size flag (v1.8.5): when hero bets or raises under 60% of the advised chips (the tracker's `sizeRatio`), the
  stale advice says so ("Smaller than advised: you put in $22 of the advised $42") and the panel counts it for the
  session. In the 31 Oct + 1 Nov logs hero's smaller bets cluster at a third of the pot and at the minimum bet, often
  with strong hands (min-bets with 94-96% equity against advised 50-150% pot); in the simulator, 4 in 10 strong bets at
  0.4x the advice cost about -87 ± 25 bb/100 (cliff bots, live, 1,000 deals).
- Raise advice reads as raise-by (v1.8.22, display only): the site's raise box adds its number on top of the call
  (raise 3 facing 2 makes the bet 5), so both panels show "Raise by $X" big with the total ("to $Y") small after it
  (`actionParts`: by = round(heroStageBet + amount) - round(heroStageBet + toCall)). Bets, calls and all-ins are
  unchanged. Hand-log `text` and `options[].a` read "Raise by $X (to $Y)" from this version on ("Raise to $Y" before);
  the log tools read `kind`/`amount`, which are unchanged.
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
- Tried and dropped (2 Nov): no raise against a bet after the flop with 2+ opponents while hero's showdown share is
  under 0.5 (`input.mwRaiseEq`, kept as a simulator option): 4-handed +2.6 ± 8.2 and -0.1 ± 7.2, 5-handed -3.1 ± 8.6
  (4-5% of hands change). The exploit.js spot table had multiway raises at about -30 bb a hand against -8 for calls,
  but that compares hands, not choices.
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
- Extra tally fields: `limpOpp/limp`, `f3betOpp/f3bet`, `donkOpp/donk`, `xrOpp/xr`, `wonSD/wonNoSD` (from stack
  changes), `tt` (think time per action kind). Shows carry `ms` per action. Not used by the engine yet.
  `node test/analyze-log.js <exports or folders...>` prints hero results by kind of spot.
- Showdown reads only see hands that were shown, so they over-sample hands that got called. Bluffs that won
  uncontested are invisible unless the player shows voluntarily.
- Tally format (tracker.js `blankTally`): flat counts plus `st` (per street), `vs` (reaction by facing-bet size),
  `betSize`, 3-bet / c-bet counters, `sawFlop`/`wtsd` and `shows` (last 40 revealed hands with their bets).
  `upgradeTally` fills in fields for reads saved by older versions.
- Joining mid-hand: tracking starts at the next `set_blinds`.
- Reads are keyed by `authUserId` (anonymous guest ids can change if a friend clears their browser), so a name
  change on the same account keeps them (PermPetch -> PermPocket, mkorn777 -> SPECTATEMK in the logs).
- Linked reads (v1.8.8): a new account id is a new read. On 2 Nov Jagger came back as rM09... after 96 hands as
  fqJt... (31 Oct phuketdemon, 1 Nov Jagger), so his read restarted; Dew666 did the same on 1 Nov (63 hands as
  fphhq..., then J4Up...). On the 77 hand (2 Nov 14:31, his 17th hand on the new id) the joined read (112 hands)
  still says maniac (VPIP 65%, PFR 32% vs 64% / 36%) and still 4-bets preflop (raise 17.4 vs call 12.8, was 21.2 vs
  11.6, live budget); the flop changes from check to bet. Over the 2 Nov session from his first hand on the new id,
  joining from that hand changes 6 of 97 hero decisions with Jagger in the hand (phone budget, mix off). Records stay per id; `db.same[id] = root` puts
  ids in one group and every reader of a player (solver input, `scorePrediction`'s read, `scorer`, `rescoreStale`,
  the panels, the log's `pred`/`accuracy`) uses `readTally(id)`: the group's counts added up (`mergeTallies`,
  oldest id first, newest 80 shows by time). An unlinked player's readTally is its own tally object, so nothing changes
  for them (sim A/B against main is identical).
  Newest by time (v1.8.46, `byTime` in tracker.js): shows, jamShows, mwFolds and vsRaise entries carry `at` (ms, when
  recorded; tag functions use the hand's time), and a linked read keeps the newest of each by it. An entry saved before
  sorts just before the next one of its own list that has a time, else before its id's `seen.last`. Shows and jamShows
  saved before get their hand's time from the stored hands once (`tagShowTimes`, `db.stTagged`). Before, the lists were
  joined in id order (first seen) and the last 80 kept, so a friend back on their oldest account lost their newest shows
  first: at 24 Nov 15:10 #7 the rebuilt Jagger read (four accounts) held 80 shows from 1-21 Nov and none of his 19 from
  23-24 Nov. The panel kept a different 80 (its accounts first seen in another order), so the same shows scored very
  differently there: on 23-24 Nov his showdowns' place in the read (`fit.top`) differed by 0.19 / 0.10 on average
  (KdKs 0.63 on the panel, 0.02 rebuilt), everyone else's by 0.01-0.04 (wineatmiapus aside, linked to another read).
  That is how #7's river raise read +2.7 on the panel and -7.1 rebuilt. All logs, each new show scored with the read
  from earlier hands (fitdrift / showll in scripts/2026-11-24-late/): +1.0 nats over the 491 shows of linked players,
  nothing else moves. 32 of the 486 hero decisions since 21 Nov change pick (17 in kind), all in hands with Jagger or
  Mark's accounts; #7's river becomes the raise the panel advised. The sim links no reads, so it is identical there. Each id keeps counting into its own record and every id of a
  player dealt in decays once a hand, so a link can be split (`unlink`) without losing hands. Links are made only
  by hand (Marwin, 3 Nov: friends change names on a whim, so he approves): at each new hand `askLinks` lists
  players dealt in whose name (now or before, `seen[id].names`) another read used (`linkMatches`; generic
  Guest/Player names never match), and the panel asks "Same player as the older read?" (`link` / `refuseLink`).
  Two ids dealt into the same hand (`db.seen[id].met`, also learned from stored hands' raw snapshots by
  `learnSeats` for reads saved before v1.8.8) can never be linked; "Different players" and splits go in
  `db.notSame` and aren't asked again. "Link reads" on both panels joins any two (Dew999 -> Dew666 style changes
  of both name and id) or splits them. Import passes the links into `rebuildReads` and takes them back
  (`absorbLinks`). `tracker.linkReads = false` turns the seat notes and questions off. On the 31 Oct - 2 Nov logs
  replayed in order it asks exactly twice: Dew666 (1 Nov) and Jagger (2 Nov).
  "Who is this?" (v1.8.41, audit 10 Nov finding 7; `askWho`, `tracker.whoAsks`, `PatioTracker.WHO` {hands 10,
  minHands 10, max 8}; `tracker.whoOpts` replaces them): a player dealt in whose own read has under 10 hands, isn't
  linked, has no same-name question open and wasn't marked new is offered up to 8 known players (10+ hands, newest
  first) who aren't at the table and were never dealt into a hand with them. Tapping one links the reads (`link`);
  "Someone new" (`markNew`, `db.newOk`) stops the question for that account. Same-name matches keep the old
  question. It asks for nothing that changes the advice without a tap, and `linkReads = false` turns it off too.
  "Link reads" also lists accounts seen in the last 3 days that aren't at the table and read on their own (v1.8.43;
  newest 5, `RECENT_MS`/`RECENT_N` in both panels), each with the same "Same player as..." picker. Before, it listed only
  seated players, so an account that played one session and left could only be joined once it sat down again (11 Nov:
  Mark played 18 hands as "Mark" on a new account, K98C..., then went back to his usual one; "Who is this?" never asked,
  since that release went in as the session started).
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
  - Files: /mnt/project-files/patio-solver/sims/2026-12-15-tada-t1t2/ (CHUNKS.md, pool.js, firstdiff.js, run-mini.sh),
    sims/2026-12-15-tada-gate/ (CHUNKS.md, pool.js, run-gate.sh, look1.txt, final.txt),
    sims/2026-12-15-tada-var/ (the variants, seeded reads), scripts/2026-12-15-tadamode/ (captures, solves, bot fit),
    scripts/2026-12-15-tada-replay/ (README.md: R1-R4, the card-pinned replay).
- Extension and userscript keep separate read databases (chrome.storage vs the site's IndexedDB "patio-solver-phone";
  page localStorage before v1.8.51). Reads files (v1.8.51, `PatioTracker.readsFile` / `readsFromFile`, kind
  "patio-solver-reads": every part of the db but `history`) copy them across by hand: "Export reads" on one panel,
  "Import" and "Replace" on the other. No sync (Marwin keeps the two apart; on 27 Nov he chose the one-tap copy).
- Phone (v1.8.51; Marwin, 27 Nov: plays on his phone the next day, up to about 10 s a decision is fine): the userscript
  runs the computer's full solve on Web Workers (src/userscript-core.js `analyze`: POWER budgets, partial Monte Carlo
  shares stopped at mcMs = 0.35 x the clock, 2.5-7 s, never under the old phone budget; the turn solve on one worker
  for turnMs = 0.25 x the clock, 2-5 s; the final pass with the river solver's 4,000 and the preflop solver's 1,200
  iterations, PREFLOP_MS 3 s). WORKERS = cores - 1, 2-3 (iOS Safari reports 2). A new decision, hero acting or the
  hand ending replace the workers still busy (`cancelRunning`), and workers that crash three times in a minute leave
  the old phone budget on the page. The bar counts the seconds while it thinks; the panel says how long it took.
  Logged decisions (frozen captures, mix off, cloud sandbox), phone against the computer's scheme (8 workers, 1.5 s
  turn solves), a second computer run on other seeds for the noise: river 30 of 30 the same pick (both), preflop 40 of
  40 (both; the old phone budget 39), flop 12 of 15 (computer 13; 0.002 bb lost a decision by the computer's EVs,
  computer 0.018), turn 39 of 40 and 29 of 30 with two turn solves, 30 of 30 with one (computer 70 of 70; the old phone
  budget 40 of 70, 0.29-0.69 bb lost a decision). Phone time on a sandbox core: turn about 5.2 s, flop median 4.2 s
  (max 7.1), river up to 1.6 s, preflop up to 0.8 s. Memory per worker: a turn solve about 250-300 MB, other spots about
  120 MB; Safari's page process limit is about 1.5 GB on most iPhones (iOS reloads the page above it), so only one
  worker solves the turn. Not measured on an iPhone: a slower core gets fewer Monte Carlo iterations and turn
  iterations in the same time (the sandbox gets about 500 turn iterations in 5 s; 100 is the target).
  Storage: reads and hand log in IndexedDB "patio-solver-phone" (store "kv") through PatioHandLog, as chrome.storage on
  the computer (newest 1,000 hands with raw events; reads saved at most every 1.5 s and when the page is hidden); the
  first start moves the localStorage reads over and frees the key; without IndexedDB it falls back to localStorage
  (`legacy`, raw for 60 hands). Hand log, export mark and sessions as on the computer (no Leave out on the phone). Files
  wait on the panel for a tap ("Save to Files" is a real <a download>, "Share…" is navigator.share), since iOS only
  downloads from a tap. Import is a <label> for a file input outside the re-rendered part. test/harness-mobile.js:
  FILES=1 checks export, import and replace, the hand-log file, a reload, and the move from localStorage; LANDSCAPE=1.
  test/harness-extension.js READS=1 checks the computer's Export reads and Import of a reads file.
- Blueprint (self-play MCCFR, 3/4/5-handed 150bb, 270-320M iterations; 4-handed exports preflop to turn, 5-handed
  preflop and flop): shown on the panel's "Blueprint (self-play)" line and in each hand-log advice as `bp`. It does
  not change the advice unless `input.blueprint === true`: blending it in lost in the friends simulator (3-handed
  -9.6 ± 18.9, 4-handed -25.5 ± 13.7 bb/100; blinds and premium hands lose; flop-to-river only, 4-handed,
  -31.5 ± 13.1 over 3,000 deals). See blueprint/README.md.
- Safety and legality (audit round 2): the private-table gate fails closed (a missing `tableType` counts as not
  private); the tracker takes the big blind from `admin:game:new_hand_started` (settingsBB), so a short-posted big
  blind doesn't shrink it; solver bets are at least the big blind. Since v1.8.78 a settings event counts only for the
  next hand and only within 10 minutes (`SETTINGS_MS`; it comes a median 7 ms before `set_blinds`, 99% within 1.5 s),
  and a full big-blind post is the big blind: 15 Dec #0 read the night before's $1.50/$3 (an announced hand nobody
  played, 13 hours earlier) over the 1/2 posted, the only such hand of 4,156 in the logs (its log said 3 where 2 was
  posted). Import's rebuild (`rebuildReads`) replays every stored hand in one tracker, so before this it gave 9 more
  hands, each the first of a session, the previous session's big blind (10 Dec 20:50: 6 for 2); now it matches the
  logs on every hand. `test/fuzz.js` property tests: random spots give
  legal advice with EVs inside what can be won or lost and a solver's check EV >= 0; random socket hands through the
  tracker report the table's pot, price, stacks and seats.
- Solver EVs: when the root EVs are read, hero plays its best action at every decision below the root (average
  strategies there stayed near uniform where hero's hand rarely goes), and turn/flop subgames no iteration sampled
  play the current strategy. Frequencies and the chosen action are unchanged; only rarely played options' EVs rise.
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
- Raised bettors fold less (v1.7.4): continueRule scales a raised bettor's fold-to-bet by 0.55 (was 0.75;
  `input.raiseAggFold`). Logs: a bettor who got raised folded 6 of 19 times (32%), called 9, re-raised 3; x0.75 gave
  about 45-50% at the usual raise sizes, so hero's raises (weak ones most) looked better than they are. Simulator
  against 0.75: 4-handed +22.6 ± 20.6 (1,000 deals), heads-up +11.7 ± 18.6 (1,500 deals). This is the cause behind
  the audit thread's flop-raise gate (pooled about +15 ± 9 on 3+ handed tables, -17 ± 13 heads-up), which is not merged:
  on top of 0.55 a multiway-only gate lost -18.6 ± 14.4.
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
- Bet sizes are capped at 1.5x pot (flop to river) and 1x pot in the river solver. 2x overbets lost real money in
  the owner's home game: friends call big bets far more than the old fold curve assumed. Against a raise, opponents
  continue only with the top of their range (`vsRaise` in `riverSolve`, `raiseCallCut` in `makePlan`).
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
- Shown-hand strength (all live hands are shown at showdown, 127 of 127 in the logs, so a called river bet's shown
  hand is a fair sample of the betting range): the shown hand's strength quantile in the predicted range on the full
  board is 0.55 ± 0.05 after a river bet (n 34; 31 Oct 0.61, 1 Nov 0.40), 0.52 ± 0.06 after a river call (n 15),
  0.53 ± 0.04 after a river check (n 53); 0.5 is on target. Script: rb-hero.js in
  /mnt/project-files/patio-solver/scripts/ (reads-bench-lines.js with these two tables).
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
- Tried and dropped (3 Dec): answers to hero's river bets by a soft edge (`RIVER_ANSWER`, edge 0.2 per player instead of
  the read's 0.04 cut, no made-hand floor). Logs: friends folded hero's heads-up river value bets 0.442 where the read said
  0.317 (z 3.0, 178 bets to 3 Dec). But on, it made the solver bluff and value-bet the river thinner (89 of 714 logged river
  picks became bets), and the simulator (rule set before the runs) said no: bots given the habit +16.4 ± 20.4 (0.8 SE),
  plain v16r -52.2 ± 29.1. Merged off in v1.8.53, then reverted at Marwin's request (3 Dec: "we are not bluffing ...
  especially on the river, we are staying on .52"); the code (and the bots' `heroRiverWc` / `heroRiverCut` knobs) is on
  the history of PR #152 (f6e1908, 8086cbf). Files: /mnt/project-files/patio-solver/sims/2026-12-03-riveranswer/
  (RESULTS.md), scripts/2026-12-03-riveranswer/.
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
- Check-line reads (#47): facing a bet after checking on that street, friends fold more (fold odds x1.25) and check-
  raise half as often as their raise rate says; facing a bet before acting on the street (a lead) they raise 1.4x as
  often (READ_PRIORS.home.line; computeStats ctx.line / ctx.street moves only that street's foldToBet and raiseFreq,
  statsHU too; predictAction and the tracker's predictor take d.checked). Facing-bet log-loss: old session 0.895 ->
  0.877, new 0.869 -> 0.857, each session alone fits about the same. Bots fold the same way (after checking 59%, old
  read 54%). Simulator -9.5 ± 14.2 and +15.0 ± 14.1 on two seeds (neutral). `input.checkLine: false` turns it off
  (simulator; red team below).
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
  - Why it matters: v19r's bots fold 0.410 of Marwin's heads-up turn bets where the friends fold 0.283 (like for like
    in size, pot and place, z -4.3; pot-size bets 0.597 against 0.422). A simulator win on turn bets alone says little.
  - Simulator players made of the same nets (fb1 to fb3, sims/2026-12-22-friendbots/): none passed its own rule. fb3
    has 54 of 455 table-check rows off by 2 SE against v19r's 74, and folds too much to Marwin's heads-up flop bets of
    1.2 pots and more (0.63 against 0.44 at the table), so v19r stays the main check.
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
- The simulator announces blinds before the chips move (22 Dec, test/sim/game.js), as the table does. It used to take
  the chips first, and the tracker calls a poster all-in when the stack it sees is no more than the blind, so a player
  with two blinds or less read as all-in while still able to act: found on two logged hands played back at their real
  stacks, where the solver errored. The panel never had it, `--stack-mix real` deals no stack under 5bb, and 12 blocks
  at 2 to 5 players come out identical. test/sim/selftest.js checks stacks of half a blind to 2.5 blinds.
- Simulator caveat (4 Nov audit): the v7 bots continue by absolute hand strength, so where their range is weak they fold
  far more than any read of their average rate. Hero's heads-up bets of 0.85 pot or more: bots fold 81% (predicted 57%,
  river 96% vs 67%, n 26), friends 49% (50%; river 55% vs 61%, n 11); small bets the other way (bots 28% vs 42%). The
  simulator flatters big bets, river bluffs and anything that wins by bots folding to raises.
- Ideas: hero's story (`credibility`) is measured against uniform random hands, so the shift is almost always
  positive (mean +3.3 points over 150 postflop decisions in Marwin's logs, 15 at the +8 cap) while the fitted fold
  rates already describe answers to typical lines. On the logs that does not double-count: over 48 hero postflop bets
  everyone folded 17 times, predicted 14.9 without the story and 16.1-16.5 with it (log-likelihood -31.4 / -30.8), so
  recentring was not supported then (thin data; the sim bots ignore hero's line). With 465 heads-up answers it was:
  recentred heads-up since v1.8.34 (Hero's story, above); multiway is still as built. Real river subgames inside the flop solver (it only has the `flopRiverBet` approximation); multiway
  flops are the biggest pots still on the Monte Carlo (about 35bb on average in Marwin's logs). (Syncing reads between
  devices is not wanted: the owner keeps phone and computer separate.)

## Testing limits in the cloud sandbox

The cloud sandbox network usually cannot reach pokerpatio.com, so live testing has to happen in the owner's
browser. Use the recorded fixtures plus the Playwright harnesses for everything else. When you add support for a
new event shape, add a fixture and a test in `test/replay.test.js`.
