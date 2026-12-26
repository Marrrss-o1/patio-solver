# The panels on the computer and the phone, storage, safety

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Two panels on one table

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

## One panel at a time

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

## Bet-size flag

- Bet-size flag (v1.8.5): when hero bets or raises under 60% of the advised chips (the tracker's `sizeRatio`), the
  stale advice says so ("Smaller than advised: you put in $22 of the advised $42") and the panel counts it for the
  session. In the 31 Oct + 1 Nov logs hero's smaller bets cluster at a third of the pot and at the minimum bet, often
  with strong hands (min-bets with 94-96% equity against advised 50-150% pot); in the simulator, 4 in 10 strong bets at
  0.4x the advice cost about -87 ± 25 bb/100 (cliff bots, live, 1,000 deals).

## Why the pick isn't the highest number

- In about one decision of eight the list of options shows one that is worth more than the pick (45 of 380 in the dress rehearsals of 26 Dec). It isn't a mistake: a rule keeps it from being the advice. Since v1.9.9 the list says which one, next to the option (`PatioTracker.whyNot`, both panels, display only):
  - "no-bluff rule": a bet or raise the friend model likes that the guard keeps out (`policy.guard` after the flop, `fair` before it).
  - "near tie, more risk": more money for less than `ALLIN_TIE_BB` (`allinTie`).
  - "smaller works better" and "about the same": Tada's smaller opens at tables of two (`PF_OPEN_CAP`): the bigger size, and one that is close.
- On his logged decisions every such option has a reason: 306 after the flop and 158 before it. If one ever shows without a note, look there first: a rule was added that `whyNot` doesn't know, or the pick is wrong.

## Raises read as raise-by

- Raise advice reads as raise-by (v1.8.22, display only): the site's raise box adds its number on top of the call
  (raise 3 facing 2 makes the bet 5), so both panels show "Raise by $X" big with the total ("to $Y") small after it
  (`actionParts`: by = round(heroStageBet + amount) - round(heroStageBet + toCall)). Bets, calls and all-ins are
  unchanged. Hand-log `text` and `options[].a` read "Raise by $X (to $Y)" from this version on ("Raise to $Y" before);
  the log tools read `kind`/`amount`, which are unchanged.

## Reads files

- Extension and userscript keep separate read databases (chrome.storage vs the site's IndexedDB "patio-solver-phone";
  page localStorage before v1.8.51). Reads files (v1.8.51, `PatioTracker.readsFile` / `readsFromFile`, kind
  "patio-solver-reads": every part of the db but `history`) copy them across by hand: "Export reads" on one panel,
  "Import" and "Replace" on the other. No sync (Marwin keeps the two apart; on 27 Nov he chose the one-tap copy).

## Solving ahead

- `SOLVE_AHEAD` in extension/overlay.js, computer only, **on** since v1.9.8 (26 Dec; a test page turns it off with `data-patio-solver-ahead="off"` on `<html>`). While the friend right before hero is on turn, the spots his likeliest actions would put hero in are worked out, so the full solve is there when hero's turn starts. An answer
  is used only when the spot hero really gets is the same in every number; any other is thrown away and the decision is solved as always.
  - extension/ahead.js (pure JS): `guesses` plays the friend's likely actions on a copy of the tracker and takes the solver input from there; `key` is that input as text without the seed, the clock, think times (`tt`, never read by the engine) and this hand's own time stamps. The likely actions are what he did in the same kind of spot
    in the stored hands (from 6 of them on, else everybody's), with his sizes as chips here: at most two, each done in 20% or more. `firstToAct`: hero under the gun, from his cards on (about a second). At a new card there is nothing to guess before the card.
  - extension/offscreen.js: `solveAhead` works them out one at a time, only while no real decision is being solved. A real decision takes the finished answer, waits for the one being worked out if it is the right one, or drops them all. A new hand, the end of the hand, hero's action, the next friend's turn and a second panel drop them too.
  - The hand log: `advice.wait` (both panels), ms from the start of hero's turn to the advice; `advice.ahead`: true when it was worked out ahead (the panel's "Thinking" line then says "before your turn"), false when other spots were and this one had to be solved, missing when nothing was guessed. Since v1.9.9
    also `advice.ms` (both panels), the solver's own time for that answer, so each decision says by itself what was saved.
  - Watch: it was switched on because the logs' own times say it helps, and only new hands show it. Off again (`SOLVE_AHEAD = false`) if it saves less than 0.25 s a hand over 200 hands played on the computer: the time saved where `ahead` is true (`ms` less `wait`), less what was lost where it is false (`wait` less the solver's usual time in such spots). Against the waits where nothing was guessed it
    looks too good: he acts first there, and those flops take longest (private: kit/newhands/waits.js, Q17).
  - Checked: all 4,425 logged hands replayed with and without guesses: 9,862 solver inputs and every read at the end the same to the last digit, so guessing leaves no trace. When the friend did what was guessed (5,642 decisions) the spot was the same in every number 5,637 times; in the other 5 the host changed a stack while the friend was
    thinking (3) or a list held hands with odd time stamps (2), and they are not used. The solver's whole answer for the guessed and the real spot (same seed, fixed iterations so that no clock decides) was the same to the last digit in all 1,756 pairs tried,
    every street, two and more players.
    test/ahead.test.js (npm test) has the same on random hands; test/harness-ahead.js plays a hand in the real extension: a slow friend, a quick one, other sizes than guessed, a new hand in the middle.
  - Worth: a guess is right for 87% / 26% / 19% / 15% of hero's decisions before the flop / flop / turn / river at tables of two and 77% / 42% / 38% / 33% at bigger ones (since #2500). With the friends' own think times he would wait 0.7 s a hand less at tables of two and 0.9 s at bigger ones on a sandbox core, about 0.5 and 0.6 s on a
    faster computer, and his own time follows by about 0.7 s a second: 1 to 2% more hands an hour. The solver works about 1.6 s more a hand.
  - Known cost: Chrome lets a worker that is stopped in the middle of a solve run on for up to 2 s, so when the friend acts while a wrong guess is being worked out (56 of 4,346 decisions) the real solve shares the processor with it and comes up to half a second later (in about 1 of 80 decisions). A stop flag in shared memory would end that and needs an isolated page (COOP / COEP in the
    manifest); not worth it for so few.
  - A long evening of it (400 guesses stopped in the middle of a solve, one after the other in the real extension): the solves stay as fast and the memory as small as at the start.
  - The phone has none of it: its userscript differs from v1.9.7 by `advice.wait` and the predictor's `fork` alone.

## Dress rehearsal

- Before a new version meets the table: his own storage as his last export left it, put into the real extension or the phone's script in Chromium, then his next real hands with the friends' real think times (private: kit/rehearsal/, `mkstate.js`, `run2.js`, `runphone.js`, `cmp2.js`). It covers what the harnesses can't: the first
  start with 1,000 stored hands, months of reads, every event of real hands in order. Passed: the hand log says the same as that day's in every action, board and result, every decision has advice, a wait and (after the flop) the friend model, and the picks are those of the solver run on its own in node.
  - 26 Dec, computer (v1.9.8, 95 hands at tables of two, 289 decisions, two workers): no error; the lists of the friend model filled from the stored hands in 22 s; advice after 1.0 s in the middle, 5.6 s at worst, 40% before his turn; no stall of the page over 0.4 s. 286 of 289 picks as in node, the other 3 near ties between two
    sizes. Values of the friend model within 0.003bb once node gets the browser's clock.
  - 26 Dec, phone (v1.9.8, 30 hands with three to five players, 91 decisions, three workers): no error; lists filled in 31 s; 0.4 / 2.5 / 5.2 / 0.4 s in the middle before the flop / flop / turn / river, 5.5 at worst. 87 picks as in node; the other 4: two calls worth 0.0bb, a bet of $16 or $24, and one all-in on the edge of the no-bluff
    guard (it goes by the older solver's own pick, which is itself a near tie there and moves with the cards it samples).
  - What it found: since v1.9.0 the text on the "Friend model" line squeezed the labels into two or three lines each. Labels stay on one line since v1.9.9, and the computer's panel fits a 900-pixel window again.

## Phone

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
  - The headline never cuts the advice (v1.9.6): the action and its amount keep their room (`.act{flex:none}`), and the mode's badge
    (`.badge.md`) is the one that shrinks. Before, "close" and "Tada mode" together left "Raise by $..." on an iPhone's width.

## Safety and legality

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
