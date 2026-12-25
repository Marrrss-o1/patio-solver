# Commands, with the history of the bot sets

Moved word for word from `CLAUDE.md` on 24 Dec 2026, where the short version is.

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
                         # Since 24 Dec --fork-spot flop for a change that acts on the flop only (a hand that reaches the turn
                         # unchanged stops there), and --fork-skip vote with it for FRIEND_POLICY.vote.
                         # Since 25 Dec --fork-spot jam for a change in how friends' all-in re-raises are read (20bb or more at risk): B is
                         # asked only where hero faces one, and a hand without a change stops at the flop. It needs bots whose
                         # all-ins look like the friends' (`jamBy`, bots.js; test/sim/README.md).
                         # Also since 25 Dec --fork-spot reraise (hero's re-raises with one friend left; bots with `openRR`) and
                         # --fork-spot open2 (his opens on the button at a table of two).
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
