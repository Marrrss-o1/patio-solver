# The tracker, hand logs, imports, linked accounts

Notes for Claude, moved word for word from `CLAUDE.md` on 24 Dec 2026; that file has the standing rules and one line on each section here. "Above", "below" and
"Known gaps: X" mean the sections of `docs/notes/`. Numbers are as measured at the time, and what was the main check then may not be now.

## Log captures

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

## Seat order

- Seat order (verified on Marwin's live 3-5 handed tables): seats run in ascending number, except `s3_v2`, which
  sits between s9 and s10 (seatKey 9.5). `seatOrder()` pins SB, BB and UTG from `game:dealer_updated`
  (`h.sbPos/bbPos/utgPos`); 111 of 111 logged hands match the server's action order.

## Chip accounting

- Chip accounting: inputs `heroBet`, `opponents[].bet` and `opponents[].heroIP` (hero acts after them). `potWin` (in
  the result) is the pot minus the part of a bigger bet hero can't match (`uncalledChips`); potOdds and every solver
  use it. Opponents with stack 0 can't fold; `realize` isn't applied when nobody can bet any more; calls and raises
  charge only what each opponent still owes on the street; `playOut` takes a `room` cap for the opponent's chips.

## Host stack changes and resets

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

## Hand log storage and exports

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
  Since v1.9.9 also `by`, the panel and its version ('computer 1.9.9', 'phone 1.9.9'); before, a version shows only in the fields it added (`policy` 1.9.0, `policy.step` 1.9.4, `policy.seat` 1.9.7, `advice.wait` 1.9.8).

## Raw recorder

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

## Import and the site backup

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

## Left-out hands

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

## Extra tally fields

- Extra tally fields: `limpOpp/limp`, `f3betOpp/f3bet`, `donkOpp/donk`, `xrOpp/xr`, `wonSD/wonNoSD` (from stack
  changes), `tt` (think time per action kind). Shows carry `ms` per action. Not used by the engine yet.
  `node test/analyze-log.js <exports or folders...>` prints hero results by kind of spot.

## Tally format

- Tally format (tracker.js `blankTally`): flat counts plus `st` (per street), `vs` (reaction by facing-bet size),
  `betSize`, 3-bet / c-bet counters, `sawFlop`/`wtsd` and `shows` (last 40 revealed hands with their bets).
  `upgradeTally` fills in fields for reads saved by older versions.

## Joining mid-hand

- Joining mid-hand: tracking starts at the next `set_blinds`.

## Reads are keyed by account

- Reads are keyed by `authUserId` (anonymous guest ids can change if a friend clears their browser), so a name
  change on the same account keeps them (PermPetch -> PermPocket, mkorn777 -> SPECTATEMK in the logs).

## Linked reads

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
