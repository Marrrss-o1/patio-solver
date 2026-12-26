# Patio Solver: notes for Claude

Live solver overlay for **Poker Patio private lobbies** (pokerpatio.com/mp). The owner plays with a small group of
friends who all use helpers; everyone has agreed to it. The overlay is **read-only advice**. Keep it that way:
never add code that clicks, sends `player:game:perform_action`, or otherwise plays for the user. Keep the
`tableType === "private"` gate, so it never runs at public tables with strangers.

This file is the short version: the standing rules, how the solver decides, where things are, and one line on everything that has been
built or tried. The full notes, with the numbers behind each line, are in `docs/notes/` (one file a topic, one `##` heading a subject).

- **Before you change or test something, read its section there**, and search all of them for the switch's name:
  `grep -rn "SWITCH_NAME" docs/notes`. Print one section with
  `awk '/^## /{p=0} /^## Turn solver/{p=1} p' docs/notes/solvers.md`.
- **Before you propose an idea, look for it in the list below.** Most obvious ones have been tried, many with a clear answer.
- Add what you learn to the section it belongs to (or a new `##` section) and one line here. Keep this file under 60 KB: numbers go to
  `docs/notes/`, a new standing rule goes here.
- "CLAUDE.md" in a code comment, and "Known gaps: X" or "above / below" in the notes, mean these sections.

## Standing rules

**The overlay**
- Read-only, private tables only (above). The gate fails closed: a missing `tableType` counts as not private.
- The repo is public: no account ids, hand logs, friends' cards or priced hands in it. Tags such as Mark and Tada live in the reads
  (`db.profiles`), never in the code. Private files go to `/mnt/project-files/patio-solver/`.
- The panel shows only the full solve, no quick first answer (Marwin, v1.8.0). So it has to be there before he acts (a median 2.4 s on the
  turn): measure what a change adds to the computer's time. On the phone up to about 10 s a decision is fine (Marwin, 27 Nov).
- Two accounts are joined into one read only when Marwin taps it (3 Nov: friends change names on a whim, so he approves).
- The computer's and the phone's reads stay apart. No sync, only the copy he makes by hand (Marwin, 27 Nov).
- Hands he leaves out ("Leave out" on a session) and the hands in `test/exclude-hands.json` stay out of the reads and of every log tool.

**What goes in**
- Merge bar (Marwin, 5 Nov): a change goes in switched on when it wins in the simulator (the regulars: v19r with `--stack-mix real` since late 10 Dec night, v18r with it earlier that night, v17r on 10 Dec, v16r from 11 Nov, v15r and v14r earlier that day, v12r before) with npm test
  passing. A fix the simulator can't judge (the bots don't have the habit it reads) is decided on the logs and how the
  group plays: on if the log evidence is clear and the simulator shows no real loss (checkBetTilt, bigRaiseRange;
  mwBetFold until its later hands disagreed, v1.8.42; its replacement MW_BET_SLOPE won on bots given the habit, v1.8.52).
  Per player (Marwin, 5 Nov: "never ever generalise, everything has to be player specific, unless data is insufficient"):
  every read, fix and exploit is built per player, with the group's number only as the starting point a player moves away
  from as their own hands come in (shrunk by how much data there is: deepShoveTrust, heroPotLearned, mwBetOdds,
  checkBetLearned). A flat group rule is only for what can't be counted per player.
- **No bluffs** (Marwin, 3 Dec: "we are not bluffing ... especially on the river, we are staying on .52"; 23 Dec: "keep the no bluff").
  A change may not add a bet or raise with under half the pot that the advice before it didn't have, nor make one bigger; before the
  flop no raise with less than a fair share of the pot (1 over the players in it) that the older solver doesn't make. The friend policy
  keeps it by itself (`guard`, `fair`). Measure what it costs and report it. Lifting it is Marwin's decision, not ours.
- All-ins should be the confident spots (Marwin, 5 Nov): a near tie is not played all-in (`allinTie`).
- Mark mode and Tada mode change nothing for anybody else. Each part is its own switch, fitted on that player's hands only, and goes on
  when it wins on that player's bot without losing on the plain bots, with Marwin's OK. A part judged on the logs goes off again when his
  later hands turn against it (Mark's part 3 did).
- What is switched off must leave the advice bit-identical, and so must a change that is only for speed:
  `node test/bench.js --ref <commit>` says "all same".

**How a change is tested**
- Write the rule before the runs: what counts as a pass, the pieces, the deals and the seeds. Read it once, when every piece is in. No
  bar moves after a look, no piece is added, and no part is picked out of a failed package.
- Hands that shaped a fix can't prove it. Fit on earlier hands, judge on later ones, or on fresh cards.
- A better prediction is not a better play. Folds, the callers' strength and the play after a check move together: a fix that got one of
  them right lost or earned nothing (`RAISED_FOLD`, `RIVER_VALUE`, `RIVER_LINE`, `CALL_WIDTH`), and so did reads that predicted far better
  (`BET_RECENT`, `PF_RECENT`, habits). Check what came back against each version's EV, not only the fit.
- Both simulator arms play the friend policy now, so an older switch that only moves the old solver's EVs counts for 0.15 to 0.3 of what it
  did. `{"policy":false}` in both arms tests it alone. Bots built from the policy decide nothing about the policy.
- Copy every solver input with JSON the moment it is taken; an input written later carries the counts of later hands.
- A change to the CFR or leaf loops of a solver needs the same change in its WebAssembly kernel (Layout, engine.js).
- Refit the friend policy when the logs have grown by about a third (from 4,425 hands to 15 Dec).

**Watch with new hands** (`kit/newhands/` in the private folder checks these and scores how the friends played against what the policy expected)
- Tada's seat numbers at tables of two (v1.9.7, `policy.seat` in the log): off again if the folds to his river bets it turns into calls win less than they need by more than 1 SE over 15 new spots (or 2 SE with the old 20, which stand at
  0.150 where 0.228 is needed). His bets in pots of 8bb and less against the six numbers, at 60 chances. At bigger tables he still checks back far more after hero's check than the policy expects.
- Mark's bets after hero's check on the turn (Mark mode, part 2). His big river bets, if they turn value-heavy again (part 3).
- 3-handed flops with all three still in are the policy's weakest spot (even by every measure). Limped flops with three or more in.
- Hero's 4-bets over a friend's re-raise; friends calling his big bets into three or more; thin value bets into a side pot.
- The flop's checks and calls in place of bets and raises (v1.9.4, `policy.step` in the log): tables of five, where the simulator showed no gain, and his checks
  first to act against Tada at tables of two (-1.4 ± 0.4 bb/100 on Tada's bot, the whole change there +2.3 ± 0.9).
- Opens against Tada at tables of two (v1.9.6, `openCut` in the log): off again if the price of 4bb over 6bb is below 0 on 40 new button spots (other cards dealt in), or if he re-raises the smaller opens over 0.25 by 2 SE.
  All his hands at tables of two so far come from three sessions on 14 and 15 December.
- Deep all-ins over a raise (v1.9.5, `kit/newhands/jams.js`): any friend who shows weak hands in ones of 60bb or more, and answers with several friends still in, where the simulator showed no
  gain (-5.7 ± 4.5bb a changed answer, 16; -3.3 ± 1.5 on the other set, 6).
- Open limps (v1.9.3): at 40 of them, more raised than 0.40 / 0.46 / 0.74 (3 / 4 / 5+ players) plus 2 SE, or their results well under the
  price (`kit/newhands/limps.js`). The calls that became folds facing a raise, the weak part of v1.9.3.
- Solving ahead (v1.9.8, `advice.wait`, `advice.ahead` and `advice.ms` in the log): off again if it saves less than 0.25 s a hand over 200 hands on the computer.
- Older ones: `grep -rniE "\bwatch\b|revisit" docs/notes`.
- `--fork` on a change known to be neutral has never been checked (AFTER_CALL_TREE's first changed hands came out 2.1 SE worse in the classic run). Ready to run since 26 Dec, not run (private: sims/2026-12-26-neutral).

## How a decision is made (v1.9.7, unchanged since)

1. **Hook and tracker.** `extension/hook.js` (or the userscript's hook) forwards the game's socket events. `src/tracker.js` keeps the hand, the
   chips and every player's tally by account (linked accounts read as one, counts fade by 0.3% a hand), and builds `solverInput`.
2. **Reads** (`computeStats`): each player's rates from their own counts, pulled to the group's while the counts are small. `buildRange` turns
   what a player did this hand into a range.
3. **Before the flop**: `preflopSolve` (CFR over the 169 hands, one friend or "the field"), with fixed values for a flop
   (`PF_FLOP_EDGE`), and the Monte Carlo for the rest. Where hero faces a raise with two or more friends left the friend
   policy picks (`policyPre`, 0.7 of the mix), and first in it may just call the big blind where the older solver folds (`limp`). First in at a table of two against Tada an open of
   5bb or more with under 0.64 becomes the biggest raise below 5bb (`PF_OPEN_CAP`).
4. **After the flop, up to four friends in**: the older solver (Monte Carlo with a lookahead, turn and river solvers) gives each option an EV. The
   **friend policy** gives another: one model of how each friend plays every hand he could hold, his own numbers in it, and hero's best
   play against it. The pick is by the mix of the two, 0.7 policy heads-up and 0.85 against several, under the no-bluff guard; on the flop with one friend
   left the policy alone says whether the best bet or raise beats the check or call (`step`). Five or more friends: the older solver alone.
5. **On the computer** the offscreen page shares the work over its workers (`offscreen.js`), adds it up in one final pass, and the panel shows it about 1.6 s
   after the turn starts, 3.8 s at most, or at once where that very spot was worked out while the friend before him was on turn (`ahead.js`).
   The phone does the same with fewer cores, and nothing ahead.

EVs are in chips in the engine and in big blinds a decision in the notes; simulator results are bb/100, luck-corrected, ± one standard error.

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
  ahead.js               Solving ahead (computer only): the spots a friend's likely actions would give hero, worked out while the
                         friend is on turn, and the key that says whether the real spot is one of them (docs/notes: Solving ahead).
  handlog.js             Hand log storage: one chrome.storage key per hand (unlimitedStorage), newest 1,000 kept.
                         Exports (v1.8.21): "Hand log" opens a list: New hands (since the export mark, `nextMark`),
                         one session (45-minute breaks, `sessions`) or everything; one hand per line (`toFile`).
                         Each session can be left out of the reads there (v1.8.47, Known gaps: Left-out hands).
                         `onePanel` (v1.8.63): one panel at a time owns the reads and the log (docs/notes: One panel
                         at a time); both panels use it.
  backup.js              A copy of the reads (and the newest 150 hands, no raw events) in pokerpatio.com's IndexedDB,
                         which survives removing the extension; a fresh install loads it (v1.8.5).
  background.js          Service worker. Forwards solves to the offscreen page (falls back to analyzeSync itself).
  offscreen.js/.html     Full-power mode: pool of solver-worker.js Web Workers (cores - 2). Each runs a Monte Carlo
                         share with `partial: true` (and, heads-up on the turn, its own turn solve for `turnMs`:
                         10% of the time left on the game's clock, 1-1.5 s, 1.5 s if unknown; the clock is 13 s now, 23 s until December), with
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

The full comments, with the history of the bot sets, are in `docs/notes/commands.md`.

```
npm run build            # copies src/ into extension/, builds dist/ (bumps the manifest's version from package.json)
npm test                 # node tests: replay, policy, blueprint, hand log and the rest; must pass before a merge
npm run test:extension   # the real extension in Chromium on a fake pokerpatio page
npm run test:mobile      # the userscript on an iPhone-sized fake table
node test/bench.js --ref <git ref>   # speed, and whether the results are bit-identical
node test/sim/run.js ... # THE simulator: duplicate deals, luck-corrected, paired A/B (--a-opts/--b-opts JSON or --a-ref/--b-ref). Read
                         # test/sim/README.md first, and aivatBB100 ± aivatSE100 (diff.* for A/B). THE MAIN CHECK since 10 Dec:
                         # BOTPROFILES=test/sim/profiles-v19r.json --stack-mix real --budget live; a second look on v16r. The default
                         # budget is for quick checks only, --budget phone for changes that touch flops or turns.
    --fork --fork-rollouts 8 --fork-hands   # same reads: both versions from the same decision on, far less noise. It leaves out what a
                         # version learns from playing differently, so the classic run has to agree
    --fork-skip tada | mark | post | pre | vote | step, --fork-share   # ask B only where the switch can act: the same result for less work
    --fork-price         # with --fork: both picks of a changed hand priced against every hand the bots could hold, in place of rollouts: a third
                         # of the noise. With --fork-spot flop also --fork-flops '[[0,1],[4,3],[9,6]]': more flops for big pots
    --fork-spot option | first | limp2 | reraise | open2 | jam | flop   # play only the hands that reach one rare spot before the flop (jam: hero faces an all-in re-raise); flop: a change on flops only
    --session N          # sessions of N hands; profiles-v19r-drift.json lets the regulars drift by session
    --oracle             # the option map: what each option was worth against the bots, by spot. For leads, not a test
    --bot-params JSON    # one habit for all bots. Since v1.9.3, where the advice limps, in every run with three or more players:
                         # {"limpRR":[0.21,0.25],"overLimp":{"odds":{"3":0.65,"5":1.3},"size":0.8}} (limps answered as the friends do)
                         # Two-player tables (65% of his newest hands, most against Tada): the regulars play those unlike the friends. Use
                         # home:tada of profiles-v19r-tada.json and f1 with the settings in sims/2026-12-24-limpsim (test/sim/README.md)
node test/sim/selftest.js   # the simulator's own checks, about 10 minutes: after every change to test/sim
node test/sim/table-check.js --real <logs> --sim <entries.json...>   # does a bot set play like the friends, row by row
TRUTHDUMP=<file> node test/sim/run.js ...   # every decision with everyone's real cards (truth.js, truth-answers.js)
node test/merge-logs.js <out.json> <exports or folders...>   # one merged log, each hand once; every log tool merges the same way
node test/replay-log.js <log> [hands] [--vs <checkout>]      # the solver again at every decision of an export
node test/log-luck.js <logs> [--out luck.ndjson]             # his real results without the luck of the cards
node test/reads-bench.js <logs>      # how well the reads predict actions and shown hands
node test/fit-priors.js <logs>       # refits READ_PRIORS.home
node scripts/preflop-equity.js       # rebuilds the preflop equity table in src/engine.js
```
Playwright harnesses write screenshots to `test/out/` (gitignored). Always rebuild before the browser harnesses.

## Things that are true about the game (see docs/protocol.md)

- `makeBetValue` = chips added by that action. First bets on a street arrive as `actionType: "raise"`.
- `socket.onAny` fires before the game's handlers, so snapshots are pre-event. Stacks in the snapshot at
  `game:player_turn_started` are current.
- Hero's hole cards: ids from `game:cards_dealt_to_player` for hero's `posType`, values from `game:update_card_data`.
- Board: `game:cards_deal_to_stack` with `stackID: "community_stack"`.
- New hand = `game:stage_began` with `stageType: "set_blinds"`. End = `showdown` stage / `game:game_ended`.

## Everything built or tried, one line each

On and off are as shipped in v1.9.9; numbers are bb/100 in the simulator unless they say otherwise. The older solver's switches after the flop now
move only its share of the mix (above). `docs/switches.md` has every input switch in one table.

**`docs/notes/friend-policy.md`**, the friend model that picks the play after the flop, and the yardsticks made from logged hands
- **Friend policy**: **On** (v1.9.0; several friends v1.9.1; Tada's own numbers v1.9.2; before the flop v1.9.3; bet or check on the flop v1.9.4; Tada's betting by seat at tables of two v1.9.7). Picks hero's play after the flop against 1-4 friends, and before it where he faces a raise with two or more left, or just calls the big blind first in where the older solver folds (+8.8 ± 1.4 on the same reads). On the flop with one friend left it alone says whether the best bet or raise beats the check or call (`step`: +2.35 ± 0.49 in the simulator, nothing seen at tables of five; +0.16 ± 0.06bb a flop decision on the logs). In the section: the model (`FP_PARAMS`), each player's own offsets (`FP_OWN`), the walk over the tree (`fpEval`, `fpWalk`, its clock `policyMs`), the pick (`policyPick`), the no-bluff guard, every test, what is left in it. Off inside it: habits by situation (+568 nats, 0bb), Mark's half of `modes` (lost), bigger first raises (`big`) and bigger raises over limps from the big blind (`big.option`, -0.3 ± 0.3 in its test), a flop call instead of a raise (`vote`, +0.8 ± 0.4, just short of its bar) and a check behind instead of a bet (-0.2 ± 0.4). Tested and off: bigger raises over a limp at two-player tables (`big.one` with `table: 2`): +0.6 ± 0.2bb each on the logs, but -0.8 ± 0.3 against a friend who folds 0.35 to 10bb after limping (break-even 0.29), a number his own hands will never show; a trial of it in real games is Marwin's no (26 Dec): closed, it stays at 4bb. Tried and out on 23 Dec: raise sizes the menu doesn't have, facing a bet after the flop (-0.6 ± 0.5bb a changed pick), opens of 7-12bb with several friends left, raises of 6-15bb at two-player tables, the policy everywhere before the flop. On 24 Dec: flop bets of 2 to 3 pots (-0.9 ± 0.1bb each), `step` on the turn (0), each friend's own bet sizes (+422 nats, 0bb), his answers by who raised before the flop (waits for new hands), Tada's leads by seat, newer hands counting more in the fit, the board's texture; with two to four friends left on the flop the policy alone between a bet and a check (29 picks +0.7 ± 0.3bb each, but its four new bets lose; the one way, bets that become checks, is the first question for new hands). On 26 Dec: the policy alone for the size of a bet or raise with one friend left (turns +0.35 ± 0.10bb a changed pick on v19r, close to nothing on his own hands; flops and rivers lose), not tested further.
- **Logged-hand prices**: The second yardstick: every option of his logged decisions priced against friends learned from their hands; the strict judge. Checked on 5,700 real answers and bets, before and after the flop: right everywhere but Tada's turn after Marwin's check (2 of 71 bet, 0.30 said). Re-dealt hands (other cards for him in the same real spots) stretch it for his first decision before the flop.
- **A learned correction and played-out picks**: `evFix` dropped: it won on bots and lost on his hands. Playing each option out adds nothing to the friend policy's picks. The heads-up flop edge at 0.10 again: no.

**`docs/notes/preflop.md`**, before the flop: the solver, the reads it uses, every variant tried
- **Preflop solver**: `preflopSolve`: tree, flop leaves, raise menu, pots with several players (`fieldOther`), short stacks. Facing a raise with several friends left the friend policy picks since v1.9.3.
- **Soft preflop ranges**: No hard top-X% cuts (`topClassWeights`).
- **Call ranges by what was called**: `CALL_WIDTH`, **off**: a closer read, but -7.3 ± 5.2 bb/100.
- **Preflop raises as a mix**: `RAISE_MIX`, **on** (v1.8.74): friends raise weaker hands than the top of their range; +5.3 ± 2.0 on the same reads.
- **After a re-raise**: `reraisedFold`: they fold less after the flop.
- **Answers to opens by size**: `stats.vsOpen`; `vsOpenSplit` (shoves apart) **off**, neutral in every run.
- **Raise wars**: 4-bet and 5-bet ranges (`WAR_MIX`).
- **Limpers facing a raise**: `limpFold`; the size curve `PF_LIMP_CURVE` is on at two-player tables only.
- **Two-player tables**: `pfHeadsUp`, **on** (v1.8.35): untilted blinds and the limp curve; +28 ± 13 on v15r.
- **Shoves and big raises**: `callBig` floors, and the cliff above 30bb (`bigFade`, on).
- **Raisers facing a re-raise**: `pfRaisedRead` and `pfReraiserRead` on; the in-tree version `pfReraiserTree` off.
- **The 2.6x raise with one friend left**: **On** up to 30bb; with several left it lost.
- **Recent preflop**: `PF_RECENT`, **off**: by session it predicts far better, but changes near ties only (+1.2 ± 2.0).
- **Huge raises read tight**: `BIG_RAISE_RANGE` (30bb+ with chips behind) and `PF_COMMIT_RAMP`, on.
- **All-in re-raises read wide**: `SHOVE_RANGE`, on.
- **Deep all-in re-raises**: `DEEP_SHOVE`, on, by depth since v1.9.5 (`byDepth`): wide to 45bb, tight from 60bb, moved by each player's own shown ones; +0.78 ± 0.16 with bots that go all-in as the friends do, -0.53 ± 0.20 with bots that do it three times as often and lighter.
- **Smaller opens against Tada at tables of two**: `PF_OPEN_CAP`, **on** (v1.9.6): 6bb becomes 4bb under a chance of 0.64; +0.52 ± 0.14bb a changed hand on his real button spots, +0.50 ± 0.13 on his bot, but with his seat numbers on (v1.9.7) only +0.08 ± 0.12 and +0.10 ± 0.13: kept as not worse. For Mark and the others it earned nothing.
- **Thin re-raises with one friend left**: `PF_RERAISE_EDGE`, **off**: a call in their place, +0.95 ± 0.31bb each on the real spots, -0.46 ± 0.19 in the simulator. Closed until new hands.
- **Smaller opens at bigger tables**: Tried and out for everybody (26 Dec): +0.04 ± 0.13bb a changed hand on fresh cards. Closed until new hands.
- **Limps in place of raises, first in**: Not built, closed: the friend model likes it at tables of five and more, but the prices say its values for small first raises are 0.6bb too low, more than the whole gain.
- **Preflop flop edge**: `PF_FLOP_EDGE` 0.06 with one friend left, 0.10 with several; 0.14 for several, 0.10 heads-up and raise-or-fold earned nothing or lost.

**`docs/notes/solvers.md`**, the Monte Carlo, the river, turn and flop solvers, side pots, all-ins
- **Side pots**: When the multiway solvers still run, `sidePotHU` and `mcMadeCall` (both on, v1.8.66).
- **Lookahead**: `makePlan` / `playOut`: how the Monte Carlo plays the later streets, with three variants that lost.
- **Turn solver**: `turnSolve`, computer only: sizes, sampling, 1-1.5 s a decision.
- **Flop solver**: **Off**: lost 4-handed (-39 ± 17), neutral heads-up.
- **Multiway river**: `riverSolve` against the field as one opponent (`fieldStats`).
- **Multiway turn**: `turnSolve` against the field, hero's share scaled by kappa.
- **River solver**: `riverSolve`: sizes, the read's strategy at `exploitWeight`, hero's range from `HERO_STYLE`.
- **Boards that play themselves**: Hands that only play the board call any bet (`boardPlayers`).
- **Mixed picks**: Close spots return `mix`; pass `mix: false` and a `seed` in tests.
- **Blueprint**: Self-play strategy: shown on the panel only; blending it in lost.
- **Solver EVs**: Hero plays his best action below the root.
- **Re-raises in the Monte Carlo**: `reraiseModel`, on.
- **Bet size caps**: 1.5x pot, 1x on the river: 2x overbets lost real money.
- **Near-tie all-ins**: `ALLIN_TIE_BB` 1, `allinTieLeft`, `allinTieRisk`: a near tie is not played all-in. On.
- **Monte Carlo budgets**: How many iterations are enough; judge at `--budget live`.
- **Short raises**: `raisePrice`, `SHORT_RAISE`, on: a few chips more fold nobody.

**`docs/notes/reads.md`**, how the friends are read: rates, ranges, tilts, trust
- **Hero's story**: `credibility`: fold rates move with how strong hero's line looks; recentred heads-up by 0.05 (`STORY_CENTRE`, on).
- **Count decay**: 0.3% a hand (`DECAY`). Faster decay, for everyone or for a player who changes, was dropped.
- **Reads model**: `computeStats`: how counts become rates, with priors and the table's pool.
- **Multiway reads**: Multiway fold rates, `statsHU` once one player is left.
- **Range noise**: A share of every line is any hand (`rangeNoise`).
- **Turn and river raises**: A quarter of the noise; `flopBigRaise` **off**.
- **Bet, then called a raise**: The `betcall` action.
- **Range tilt**: Prior tilts. `pendingTilt`, the tilt on players yet to act, stays on at tables of three or more after five looks.
- **Showdown reads move slowly**: `SHOW_VALUE_K` 30, tilt penalties.
- **Steadier tilt fit**: `TILT_FIT` scale 8, **on** (v1.8.54).
- **Read accuracy and trust**: `scoreShow`, `pred`, `exploitWeight`; trust from the table's hit rate lost (-30 ± 11).
- **Reads benchmark**: `test/reads-bench.js`: what it scores, refits that didn't help, think time after checks.
- **Folding after having bet**: `foldAfterAgg`, `aggroFold` 'unacted'.
- **Bets after calling**: `afterCall`, **on**: turn and river leads after a call are strong.
- **Shown hands are not a fair sample**: Bluffs that won are invisible.
- **Raises follow preflop aggression**: `RAISE_LINK`, on (v1.8.65), neutral.
- **Answers to hero's raises**: `COLD_RAISE` and `RAISED_RR` on (v1.8.44); `RAISED_FOLD` predicted folds better and lost (-18.5 ± 5.4).
- **Recent betting**: `BET_RECENT`, **off**: predicts better (+25 nats), earns nothing.
- **Raised bettors fold less**: `raiseAggFold` 0.55.
- **Big bets are not stronger**: `bigBetMedium`, on.
- **Fold-by-size curve**: `FOLD_CURVE`, `modelFold`, size anchors.
- **Size reads**: Table first, then the player (`TABLE_SIZE_K`, `SIZE_K`); friends are not elastic against hero.
- **Shown-hand strength**: The 0.5 quantile check of ranges.
- **Hero's pots read stronger**: `HERO_POT_TILT`: replaced by the chips tilt in v1.8.40.
- **River overbets read stronger**: `OVERBET_TILT`: replaced by the chips tilt.
- **River raises read stronger**: `RIVER_RAISE_TILT`: replaced by the chips tilt.
- **Bets into hero's river check**: `CHECK_BET_TILT` 0.3, on, per player from showdowns.
- **Ranges by chips in**: `CHIP_TILT`, on (v1.8.40): friends with many chips in after the flop are stronger than the read. In the older solver only: the same lean in the friend policy failed its test (23 Dec).
- **A "facing hero" level**: Not built: it scores no better.
- **Check-line reads**: `checkLine`, on: folds x1.25 after checking.
- **Initiative**: `INITIATIVE`, **off** for the older solver (+1 ± 9); the friend policy has it.

**`docs/notes/turn-river.md`**, answers to bets on the turn and river: what was tried there
- **All-in raises over hero's river bets**: `riverAllinRaise`, on (v1.8.55): a bug fix.
- **River raise fold**: `RIVER_RAISE_FOLD`, **off**, neutral.
- **Made hands call river bets**: `RIVER_MADE_CALL` 0.55, on.
- **Soft answers to river bets**: `RIVER_ANSWER`, dropped: it bluffed the river (Marwin, 3 Dec: "we are not bluffing").
- **River value bets without the floor**: `RIVER_VALUE` (-8.0 ± 2.5) and `TURN_LINES`, **off**.
- **A line in hand strength for river answers**: `RIVER_LINE`, **off** (+2.8 ± 3.9).
- **Leads and stabs after calling**: `AFTER_CALL_TREE`, **off**: same reads +2.9 ± 0.7, classic -4.5 ± 3.0.
- **Ideas judged on the oracle**: `RIVER_CHECK_LINE`, `RIVER_LINE.oop`, `EQ_FOLD`, `TURN_RAISE`, `TURN_LINES.band`, `AFTER_CALL_PLAN`: all **off**.
- **Bets after hero's river check in the tree**: `CHECK_BET_TILT.tree`, dropped.
- **Draws in answers to bets**: `RESP_DRAW`, **off**, neutral.

**`docs/notes/multiway.md`**, bets into several friends
- **No raise with under half the pot**: `mwRaiseEq`, dropped.
- **Preflop field by raise size**: `pfFieldBySize`, the 2.6x raise multiway, `pfBigInPot`: dropped.
- **Folds to multiway bets, flat**: `MW_BET_FOLD`, **off** since v1.8.42.
- **Folds to multiway bets by size**: `MW_BET_SLOPE`, on (v1.8.52); the chips ramp and a refit lost.
- **Multiway fold structure**: Players answer in turn (`sc.oppHU`, `OVERCALL_FOLD` 1.3, on).

**`docs/notes/mark-mode.md`**, mark mode
- **Mark mode**: **On** for the read tagged Mark. Part 2 (his bets after hero's check) on. Part 1 went off on a simulator re-check, part 3 on his later hands. Parts 4 to 7 researched, not built.

**`docs/notes/tada-mode.md`**, tada mode
- **Tada mode**: **On** for the read tagged Tada: T1 and T2 on the flop, each from 20 of his own answers on. T3 (`lines`) and T4 (`huPre`) off. His betting by seat and street in the friend policy (`policy.seat`): **on** at tables of two (v1.9.7): +0.048 ± 0.016bb a decision on his real spots, about 1 SE if his calls are as strong as he showed them, +23.3 ± 4.1 bb/100 on his own bot, which was built with the habit. At every table it failed its guard (-1.9 ± 1.3).

**`docs/notes/tracker-logs.md`**, the tracker, hand logs, imports, linked accounts
- **Log captures**: Copy every solver input with JSON the moment it is taken. Inputs kept and written later carry the counts of later hands.
- **Seat order**: Ascending seat number, but `s3_v2` sits between s9 and s10.
- **Chip accounting**: `potWin`, chips nobody can match, what each player still owes.
- **Host stack changes and resets**: `pss` mid-hand and `lss` resets are left out of the hand's result.
- **Hand log storage and exports**: Where hands are kept, what an export holds, the export mark.
- **Raw recorder**: Every game event of a hand (`raw`), and how to replay it.
- **Import and the site backup**: `rebuildReads`, extension/backup.js.
- **Left-out hands**: "Leave out" a session: `leftOut`, `dropHands`.
- **Extra tally fields**: Limps, donks, check-raises, think times.
- **Tally format**: `blankTally`, `upgradeTally`.
- **Joining mid-hand**: Tracking starts at the next `set_blinds`.
- **Reads are keyed by account**: A new name on the same account keeps the read.
- **Linked reads**: `db.same`, "Same player as the older read?", "Who is this?". Links are made by hand only.

**`docs/notes/panels.md`**, the panels on the computer and the phone, storage, safety
- **Two panels on one table**: Copies of a hand (`copyKey`, `dropCopies`), the red note.
- **One panel at a time**: `onePanel` with Web Locks (v1.8.63).
- **Bet-size flag**: The panel says when he bets under 60% of the advice.
- **Why the pick isn't the highest number**: The list of options names the rule that keeps a higher one out (`whyNot`, v1.9.9).
- **Raises read as raise-by**: Display only (`actionParts`).
- **Reads files**: Copying the reads between the computer and the phone by hand.
- **Solving ahead**: `SOLVE_AHEAD`, computer only, **on** (v1.9.8): the likeliest spots are worked out while the friend before hero is on turn and used only when the real one is the same in every number. Advice bit-identical; 0.5 to 0.9 s less waiting a hand expected, up to 0.5 s more in 1 decision of 80.
- **Dress rehearsal**: His own storage and his next real hands through the real extension and the phone's script before a version meets the table (kit/rehearsal in the private folder). v1.9.8 passed on both (26 Dec: 125 hands, 380 decisions, no error).
- **Phone**: The full solve on the phone's cores, its storage and limits (v1.8.51).
- **Safety and legality**: The private-table gate fails closed; the big blind; what test/fuzz.js proves.

**`docs/notes/audits-simulator.md`**, audits of the logs, simulator results and caveats
- **The 2 November fixes**: `commitFold`, `raiseCallLine`, `reraiseLines`, `nearAllIn`, `reraiseRaiserFold` on; `pfCommit` off.
- **All-in audit**: 5 Nov: calls and shoves against the shown cards; no fix needed after the flop.
- **Leak hunt**: 5 Nov: where one chip changes the advice; the 25bb shove menu stays.
- **Older simulator results**: v1.3 to v1.8, by change.
- **Tuning sweep**: No constant worth changing; a margin from thin reads isn't either.
- **Red team**: 3 Nov: what each kind of exploiter costs. 26 Dec: v1.9.7 at tables of two has no hole, it beats the older solver against all six styles.
- **Audit findings not fixed**: 4 Nov, re-checked 8 Nov: fold calibration slopes.
- **Ablation and TD audit**: 6 Nov: every merged fix switched off in turn.
- **Luck-corrected log results**: `test/log-luck.js`: how the card luck comes out of the real results.
- **Blinds in the simulator**: Announced before the chips move, as at the table.
- **Simulator caveat**: Bots that fold too much flatter big bets and bluffs.
- **The judge and the bots in re-raised pots**: Bots fold too much to his bets there (0.45, the friends 0.37), which flatters re-raises. Ask both yardsticks about the friends' real answers in the pots a change plays in before its simulator test.
- **Where he overruled the advice**: 26 Dec: 125 of 2,656 decisions after the flop, and it cost nothing that shows.
- **River picks that another choice always beats**: 26 Dec: none in 2,368 rivers.
- **Counted a second way**: 26 Dec: all-ins with side pots, the same spots in other chips and one chip more or less, each counted independently: no bug.
- **Hands an hour**: Where the time of a hand goes: the room's showdown time (5 s, was 3), the solve, the friends.
- **Which seat to take**: Worth nothing that shows (0 ± 2.5 bb/100): no tip about seats.
- **Older ideas**: Written in November.

## Testing limits in the cloud sandbox

The cloud sandbox network usually cannot reach pokerpatio.com, so live testing has to happen in the owner's
browser. Use the recorded fixtures plus the Playwright harnesses for everything else. When you add support for a
new event shape, add a fixture and a test in `test/replay.test.js`.
