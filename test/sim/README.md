# Simulator (test/sim)

Plays the real solver, driven through the real tracker exactly like the overlay, against bots on identical deals,
with as much of the luck removed as can be done without bias. Replaces `test/sim.js` and `test/sim-multi.js`
for measuring changes (those two still work and are left as they were).

```
node test/sim/run.js --hands 2000 --players 4 --bots friends                  # solver vs bots fitted to Marwin's friends
BOTPROFILES=test/sim/profiles-v19r.json node test/sim/run.js --hands 1000 --players 4 --bots friends --budget live \
     --stack-mix real --a-ref main --b-ref my-branch                          # the main check: the regulars at the table's
                                                                              # stacks, live budget
node test/sim/run.js --hands 1000 --players 4 --bots friends --budget live \
     --a-ref main --b-ref my-branch                                           # the same, with the budget Marwin plays
node test/sim/run.js --hands 2000 --players 2 --bots maniac --stack 100 \
     --a-opts '{"preflopSolver":false}' --b-opts '{}'                         # paired A/B: preflop solver off vs on
node test/sim/run.js --hands 2000 --players 4 --bots friends --a-ref main --b-ref my-branch   # two versions of src/
node test/sim/run.js --hands 2000 --players 2 --bots typical --agent baseline --b-agent solver
node test/sim/run.js --hands 400 --players 3 --bots friends --budget live --stack-mix real --oracle \
     && node test/sim/oracle.js test/out/                                     # the option map: where a fixed alternative beat the pick
node test/sim/tune.js --arms '{"base":{},"r0":{"patch":{"robust":0}}}' --set f4 --players 4 --bots friends  # tuning sweep
node test/sim/validate.js <hand-log.json> ... --names <private file> --sizes  # do the bots play like the logs?
node test/sim/selftest.js                                                      # checks the simulator itself (about 8 minutes)
node test/sim/profile.js <hand-log.json> ...                                   # a player's numbers from an export
node test/sim/calibrate.js <hand-log.json> ... --names <private file>         # refits profiles.json from logs
node test/sim/range-test.js <hand-log.json> ...                              # do they fold by absolute or range-relative strength?
node test/sim/range-test.js --bots test/sim/profiles-v8.json                 # ... the same test on bots
node test/sim/allin-test.js <hand-log.json> ...                              # preflop all-in re-raises by stack depth (--bots too)
node test/sim/lead-test.js <hand-log.json> ...                               # leads into the aggressor after the flop (--bots too)
node test/sim/fold-cal.js --hands 1000 --players 4 --bots friends --budget live   # do the bots fold to hero's bets as read?
node test/sim/v8-ref.js --out test/sim/v8-ref.json                           # the v8 bots' usual ranges (BOTPROFILES=...)
```

The summary (JSON on stdout, per-deal results in `test/out/sim-<tag>.json`) gives, for each variant, bb/100 won with
its standard error raw and after the luck correction (`aivatBB100 ± aivatSE100`, the number to read), and for A/B
runs the paired difference B - A. Progress lines on stderr show the running numbers. Every result in bb/100 is the
hero's win rate against the whole table.

## What removes the noise

1. **Duplicate deals** (`--dup 1`, default). Every deal is played once per seat: the hole cards stay with their
   position and the players rotate, so hero plays every hand of the deal from its seat, and so does every bot.
   Card luck between players cancels. (The old `sim-multi.js` rotated cards but not the button.)
2. **AIVAT luck correction** (`--aivat call`, default). Each board card and each decision of a bot (bots publish
   their action probabilities) adds `V(what happened) - E[V(what could have happened)]`, where V is hero's expected
   result if the hand were checked down from there with every hole card known (exact enumeration on the flop and
   later, 2,000 sampled boards preflop; bets not yet called are assumed called). Each correction has zero mean, so
   the corrected result is unbiased (selftest checks it); it strips out who hit the river and whether a bot happened
   to bluff this time. Hero's own decisions are not corrected (the solver's strategy isn't known in closed form).
   All-in hands become all-in equity automatically. A board card's correction is scaled by
   `1 + 0.8 * min(stack behind / pot, 1.5)` (`--future`, `--cap`), because a card that changes who is ahead also
   changes how much more money goes in; the scale is fixed before the card falls, so the mean stays zero. That
   cut the remaining variance by about 20% in bot-vs-bot tuning runs. (A hole-card control variate was tried on top
   and did not help: duplicate deals already cancel that luck.)
3. **Paired A/B on the same deals.** Both variants play the same deals with the same bot random numbers (bots draw
   from a hash of deal, seat and decision number), and the difference is taken deal by deal.
4. **Warm reads** (`--warm 300`). Each block of deals starts with 300 hands watched with a simple player in hero's
   seat, so the solver has reads like Marwin's instead of learning from scratch. Both variants get the same hands.

Measured with a fast bot in hero's seat: 4-handed vs friends the per-deal spread is 11.3 bb raw (already duplicate)
and 7.6 bb corrected; heads-up vs the old typical bot, duplicate alone cuts the hands needed for a given precision
about 3.5x and the correction another 1.6x, so about 6x in all. For A/B runs the pairing adds to that.

5. **One baseline for many arms** (`tune.js`). Every result depends only on the deals and the bots' random numbers,
   not on what else ran, so a variant played in its own run pairs with a baseline from another run exactly as it
   would inside one A/B run (checked: same difference to the last digit). `tune.js` plays each arm once and pairs it
   with one shared baseline, so a sweep of k settings costs k + 1 runs instead of 2k.

6. **Same reads in both arms** (`--fork`, 11 Dec; `playBlockFork` in run.js). In the classic A/B each arm plays its own
   history, so after the first hand they play differently their reads drift apart, and from then on the two arms differ
   at decisions the change never touched: noise that grows with the block and has nothing to do with the change. With
   `--fork` there is one history. A plays every hand; B's tracker watches the same hands (with its own read model), and
   B's solver is asked at each of A's decisions with the same seed. While B picks what A picked the hand counts for
   both, exactly. At the first decision where B picks something else, the hand is played again for B from there: a copy
   of B's agent as it stood at that decision (`agent.clone()`), the same cards, stacks and bot random numbers, A's
   actions up to that decision, B's pick, then the copy's solver. The copy is dropped; B's tracker goes on from the hand
   as A played it. So every difference between the arms starts at a decision the change itself made ("own spots" only),
   A is the classic run's A to the last digit, and the compute is the same (two solves a decision until a hand forks,
   then one each).
   - What it leaves out: what B's own play would have taught it later (other showdowns seen, other answers to its own
     bets in the per-player lists). The bots don't adapt to hero, so that is the only way a hand reaches the next ones;
     the classic run has it, under the drift. A change whose point is what hero learns from playing differently needs
     the classic run.
   - `--fork-rollouts K`: each side of a forked hand is played K times from the fork, the hand as dealt and K - 1 other
     futures (the board cards still to come dealt anew from the cards nobody holds, the bots' later draws from another
     seed; the same futures for both sides), and the hand's result is their average. Every future is a fair draw of
     what follows the fork, so the estimate keeps its mean and loses the future's luck in the hands that fork (a side
     that folds at the fork has nothing to play again). `sum.fork.asDealt` is the same run's result from the hands as
     dealt alone and `futureSD` the spread of a forked hand's B - A over its futures.
   - `--fork-hands` (22 Dec, with `--fork-rollouts`): every future but the hand as dealt also deals the bots still in the
     hand other cards, drawn from what they could hold: each two cards weighted by how likely the bot's own policy plays
     them the way it did up to the fork (game.js `handWeights`; its past is played again with `forced` actions). The cards
     it was dealt are one draw from the same weights, so the mean stays where it was, and a forked hand's result stops
     hanging on the one hand the bot happened to hold. Against one bot the draws are spread evenly over its hands ordered
     by strength; against more each bot draws in turn given the cards the others hold. Checked on 5,346 spots: the dealt
     hand's place in its weights is uniform (mean 0.504 ± 0.005 on the Tada bot heads-up, chi2(9) 9.7; 0.500 ± 0.009, 11.1
     and 0.494 ± 0.008, 8.9 on f5 3-handed and f1 heads-up). 48 deals heads-up at the live budget with K 24: as dealt
     +8.3 ± 17.6, with other boards and hands +7.9 ± 7.1. About 40 ms a fork for the weights; a pair of futures is what
     costs (3.5 s at the live budget).
   - `--fork-skip NAMES` (22 Dec): B's solver is asked only where A's result says one of these modes' parts acted (`tada`,
     `mark`: result.tadaMode.used / markMode.used), for a switch that by its own tests answers bit for bit like A
     everywhere else. The same block to the digit, in a little over half the time (selftest.js).
   - `--fork-skip post` with `--fork-share` (23 Dec): for a change that acts before the flop only. B is not asked after the
     flop, and it asks A's tracker instead of watching the table itself (refused when an option changes a read). The same
     blocks to the digit at 2, 3 and 4 players, in about 60% of the time (selftest.js).
   - `--fork-spot NAME` (23 Dec): for a B that can differ only at hero's first decision of the hand and only in one kind of spot
     (`option`: the big blind over two or more limps; `first`: first in with two or more to act; `SPOTS` in run.js). Each hand
     is dealt up to that decision; only one that reaches such a spot is played, by copies of both arms as the warm-up left them,
     and when both pick the same the hand stops there. The other hands count as no difference, which they are for such a B, so B - A
     is still per hand dealt; the arms' own results mean nothing. The reads are the warm-up's in every spot: spread the
     deals over many blocks. A block's first hand is the plain same-reads run's to the chip (selftest.js). For bigger raises from
     the big blind, 4-handed at the live budget: 60 deals of one block in 138 s on one core, 6 changed hands among 29
     spots; about 18 s of it a changed hand (K 8), 8 s the warm-up. The plain run needs about 1,800 s for the same 240 hands.
     `--fork-spot flop` (24 Dec): for a B that can differ only on the flop. Copies of both arms play every hand from the reads of the
     warm-up, B is asked on the flop alone (with `--fork-skip vote` only where A's result carries `policy.vote`, the option
     FRIEND_POLICY.vote would take), and a hand without a change stops at hero's first decision on the turn: that saves its turn
     and river solves. A changed hand is played out, the plain same-reads run's to the chip (selftest.js). At the live budget on 4
     cores with K 16: about 100 hands a minute at 2, 4 and 5 players and 60 at 3, a changed hand (one or two in 100) about 12 s.
     With `vote.behind` give A `{"policy":{"vote":{"behind":0.36}}}` too: it plays as without it and marks those spots, so that B is
     asked there (about 7, 3 and 3 changed hands in 100 at 2, 3 and 5 players).
     `--fork-spot limp2` (24 Dec): the big blind over the limp at a table of two, before the flop.
     `--fork-spot jam` (25 Dec): for a B that reads the friends' all-in re-raises (20bb or more at risk) otherwise. A plays every hand up to the flop,
     B is asked wherever hero faces one (`fork.asked`), and a hand without a change stops at the flop. With `--fork-price` both picks are priced
     exactly where the money is in: 4,800 hands in 4 to 5 minutes on 4 cores, about one in 80 with such an all-in and one in 1,000 changed. The
     regulars need `--bot-params '{"jamBy":...}'` for it (bots.js): as they are they shove deep three times as often as the friends.
     `--fork-spot reraise` (25 Dec): hero's first decision with one friend left who has raised, where A re-raises: for a B that can only turn some of those
     into something else (`pfReraiseEdge`). `--fork-spot open2` (25 Dec): hero first in on the button at a table of two, where A raises (`pfOpenCap`).
     In every spot of this kind the reads are the ones after the warm-up, so a few big blocks a piece (4 of 60 to 200 deals) save warm-up time. To check
     such a run against the plain one compare which hands change and not the results, unless a block is one hand long; for opens not even that holds,
     because today's sizes follow reads that go on growing in the plain run.
   - `--fork-skip step` (24 Dec): B is asked only where A's result says FRIEND_POLICY.step would change the pick (`policy.step`, there with the
     switch off too). `--fork-skip pre`: B is not asked before the flop, for a change that acts after it only.
   - `--fork-share` where the two versions differ in the friend policy's settings alone (24 Dec): B asks A's analysis of the same decision for its own pick
     (engine.js `again`), so the usual advice is worked out once. The same blocks to the digit (selftest.js, `PATIO_SIM_TWIN=0` works it out
     twice); at a table of two at the live budget B's half costs a third of A's.
   - `--fork-price [JSON]` (24 Dec, rprice.js; in place of `--fork-rollouts` and `--fork-hands`): both sides of a forked hand are priced at the fork
     against every hand the bots still in it could hold: their own policies for what they do next, each version's own advice for hero's later
     decisions, all-ins exact, a sample of turn and river cards (more of them in bigger pots, `byPot`) with the check-down value over all cards as control.
     B - A of the hand is the difference of the two prices. On the 16 forks of one piece priced minus rolled out +1.9 ± 1.9bb with a third of
     the variance of `--fork-rollouts 16 --fork-hands` in about the same time. `fork.priced` in the blocks file holds each fork: deal, rotation, street, A's
     action, chips (bb) and price, B's three, the time. Before the flop it takes a sample of flops shared by both sides (`alloc`, `maxFlops`).
     Never read a sum of them early: a run's few big pots make most of its noise.
   - `--fork-flops '[[0,1],[4,3],[9,6]]'` (with `--fork-price` and `--fork-spot flop`): a hand with hero and one bot left when the flop comes gets several
     flops, as many as the pot asks for (here 3 from 4bb and 6 from 9bb on), each a fair draw with the same cards in hand and the same play before it;
     the hand's B - A is their mean. 3 to 6 times less noise at 1.9 to 2.2 times the time.
   - `--fork-check`: every hand also proves the copy. A copy of B taken at hero's first decision replays the hand and
     must decide exactly as B did at every decision up to the fork, and with no fork end with A's result and B's whole
     tracker state (`sum.fork.bad` must be 0). selftest.js runs it, with a version against itself (no hand forks,
     B = A to the chip).
   - Limits: two solver variants (any `--a-*` / `--b-*`), no solver opponents. Env `BOT_DUMP` holds the hands as A
     played them only; `TRUTHDUMP` / `RIVERDUMP` hold A's decisions and B's (its answers at A's decisions up to the fork,
     then the replay's). The trackers run on a simulated clock (a minute a hand), so a copy records the same times.
   - Numbers (11 Dec; v19r regulars, the table's stacks, default budget, classic and same reads on the same deals;
     /mnt/project-files/patio-solver/sims/2026-12-11-fork/cmp.js prints them from two result files):
     - A small river change (`riverLine`, heads-up, 800 deals, seed 21051): classic +1.1 ± 13.9 bb/100 (272 of 1,600
       hands end differently), same reads +3.3 ± 2.3 (37 hands fork): the same precision from 3% of the deals. A's
       result is the classic A's in all 800 deals; 1,452 copies checked, 0 bad.
     - A preflop read that forks one hand in nine (`raiseMix`, 4-handed, 300 deals, seed 21011): classic +30.0 ± 29.2
       (241 of 1,200 hands end differently), same reads +18.9 ± 23.2 (130 fork; 63% of the deals), with
       `--fork-rollouts 4` +1.8 ± 14.1 (23% of the deals). A forked hand's B - A has an SD of 22bb over its futures;
       from these numbers K 8 would give about ± 12 and no K under ± 9. The rollouts cost little, since only forked
       hands are replayed and only from the fork (306 s with K 4, 558 s for the same deals with `--fork-check`).
     - A version against itself: B - A exactly 0 and no hand forks.
     - Live budget (`--budget live`, B with `raiseMix` and `riverLine` on, `--fork-check`): heads-up 70 of 70 copies
       exact (15 of 80 hands fork), 4-handed 79 of 79 (11 of 80).
     - So the less of the game a change touches, the more this gains: a change that forks one hand in forty is
       measured at a few percent of the classic deals, one that forks one in nine at about a quarter with rollouts.
       Whether a result is a win is still a rule set before the run; the same-reads number answers "are B's decisions
       better from the same reads", the classic one "is B better over a night, drift and all".
     - Pooling tables: by fixed weights (the shares of Marwin's hands at each table size), not by inverse variance,
       when the change touches the tables unequally. A table where almost no hand forks comes out near 0 with a tiny
       SE and would rule an inverse-variance pool. Chunk runner, pooling and comparison scripts for cloud runs:
       /mnt/project-files/patio-solver/sims/2026-12-11-fork/ (README.md).

7. **The option map** (`--oracle`, 11 Dec; `playBlockOracle` in run.js, `node test/sim/oracle.js`). An A/B says whether
   a change wins; it does not say where the solver's picks lose chips in the first place. The map asks that directly:
   one solver plays every hand, and at a sample of its decisions each of its top options is played out from a copy of
   the agent as it stood there, against the same bots, cards and futures. What an option is worth is its
   luck-corrected result averaged over K futures (the hand as dealt, then K - 1 others: the board cards still to come
   and the bots' random numbers drawn again from that decision on, the same for every option). So the options of one
   decision differ only by what hero did and what followed from it.
   - `--oracle [RATES]` turns it on; RATES is the share of decisions sampled, by street: `pre=0.02,flop=0.12,turn=0.2,
     river=0.3` by default, and `raised=x` gives preflop decisions with more than a big blind to call their own rate.
     Which decisions are sampled depends only on the deal's seed and the decision's number, never on the spot. A rate
     of 0 leaves a street out (`pre=0.3,raised=0.6,flop=0,turn=0,river=0` is a preflop-only map).
     `--oracle-rollouts K` (6) futures, `--oracle-opts N` (5) options: the solver's top N by its own order, the pick
     always one of them, and the fold as one more when it is not among them (it anchors the EVs facing a bet, and a
     strong hand's fold ranks below every raise size). A fold is played once (it is worth the same in every future),
     and so is a river option that ends the betting.
   - Rows go into the blocks file (`oracle.rows`: the spot, hero's equity as read, which solver decided, each option's
     kind, size, the EV the solver gave it and its K results, and `w`, 1 / the rate, to scale a sample to all hands).
     `node test/sim/oracle.js <blocks files or folders> [--min 40] [--by street,facing,opp,eq,ip,solver,hand,pos,pot,who,init] [--alt NAME]`
     prints, for alternatives fixed before any result is seen, the alternative minus the pick in bb a decision ± SE,
     what the solver's EVs said that difference was, and its size in bb/100 hands:
       - `runner`: the solver's next-best option by its own EV;
       - `passive`: a bet or raise becomes the check or call, a call the fold;
       - `aggro`: a check becomes the smallest bet, a call the smallest raise, a fold the call;
       - `bigger` / `smaller`: the next size up or down on the menu.
     Cells are street x facing a bet or not x heads-up or multiway x hero's equity as read by default; `--by` also
     takes `ip`, `solver` (which solver decided), `hand` (the starting hand's group, as diff.js), `pos` (seats after the
     button), `pot` (in big blinds), `who` (the bots still in) and `init` (before the flop: raised or not; after it: who
     made the last bet or raise of the street before). Facing a bet the fold anchors the EVs, so a last table gives
     (option - fold) as it came back minus the option's EV: negative means the solver rated calls or raises there too
     high. With nothing to call there is no anchor (the luck correction's terms from before the decision sit in every
     option alike), so only differences are read. Every SE is clustered by hand (two sampled decisions of one hand
     share its cards and its futures).
   - It is a map of where to look, not a test. Many cells are read at once, the bots are not the friends, and a cell
     says "this alternative did better here", not which change to the solver brings it about. A lead from it becomes a
     candidate with its own rule and its own A/B.
   - Proof (`--oracle-check`, selftest.js section 8): the pick replayed from its copy on the hand as dealt is A's hand
     to the chip, a fold is worth the same in every future, and a river option that ends the betting too; the rows are
     identical with and without the proof, and the hands A plays are the plain run's. Live budget, v19r, the table's
     stacks, default rates, K 6 (4 cores): heads-up 48 hands 161 s against 33 s plain (13 decisions sampled, 245
     decisions solved on copies), 4-handed 96 hands 131 s against 39 s (16 sampled, 329 on copies): 3 to 5 times a
     plain run, since nearly all the copies' decisions are after the flop, where a solve is slowest.
   - One solver variant, no solver opponents. Cloud runner and the first map's plan and results:
     /mnt/project-files/patio-solver/sims/2026-12-11-oracle/ (CHUNKS.md).

`node test/sim/diff.js test/out/sim-<tag>.json` splits an A/B difference by hero's position and starting hand.
`node test/sim/diff.js <file>:A <file>:B` does the same for variants from two runs of the same deals (same players,
bots, seed and block size), so a third arm can be added later without replaying the first two.

## Bots

* `friends`: bots fitted to the friends in Marwin's hand logs (`profiles.json`, ids f1..f14, most hands first; the
  names are kept out of this public repo). Each block of deals seats a different lineup. `home:f3` seats one profile,
  `home:pool` the pooled average friend, `home:hero` a bot fitted to Marwin's own play (used during calibration).
  They limp a lot, open 3-5bb, 3-bet with min-raises (raise wars), bet small and min-bet, and call with any pair or
  draw. Fitted per friend, shrunk toward the pool by sample size: VPIP, PFR, fold and 3-bet vs an open, continue vs
  8bb+ to call, a limper's fold to a raise (real limpers fold about half the time), an opener's fold to a 3-bet,
  open size, share of opens that are all-in, bet size, and bet / fold-to-bet / raise per street (average miss
  ~1.7 points over 23 stats and 278 hands from three exports, deduplicated by time stamp). Pooled over all
  friends: how much more often they fold to bigger bets (real: 36% fold facing under 45% pot, 64-67% above, flat
  from about 2/3 pot; `callSlope` up to `sizeCap`), so bet-sizing changes can be scored. Opens of 12bb or more
  count as shove-opens (one friend opens all-in about a fifth of the time), so they don't set the open size or
  count as facing an open; each bet's size is capped at 2x pot so a few huge bets don't set the mean. Pooled
  over all friends (too few showdowns each), how strong river callers are at showdown sets how loosely they call
  (they call with weaker hands than a strict threshold would, and fold some better ones). WTSD and the share of weak
  hands among shown bets come out close without being fitted. Sizing, pooled: re-raises are mostly min-raises
  (about 4 in 5, a few all-in), raises after the flop a little over half min-raises with some all-ins and the rest
  about 4.5x, and bet sizes shrink as the pot grows (about pot-size in pots under 6bb, a fifth of the pot above 25bb;
  log size on log pot slope -0.52, spread 0.63 around it), and a bettor who gets raised re-raises about 15% of
  the time (3 of 21 in the logs; the bots did 26% before this was fitted) and folds about 29% (not fitted; real 29%),
  multiway, a first bet (25-110% pot) that nobody has called yet is answered about as heads-up (first to answer
  folds 53%, last after the others folded 53-57%) and a player folds more once someone has called (63%; the bots
  before this was fitted did the opposite: 62%, 65% and 44%, so two bots folded together 40% of the time against
  the friends' 24%; now 31%), so the solver faces the cheap big-pot bets and the big
  small-pot bets the real table makes. Checked to on the turn or river, a friend who called the street before rarely
  bets (turn 10% of 68, river 26% of 57), one who bet it bets about half the time (41%, 49%) and one whose street
  was checked through stabs more (25%, 51%); `lineBet` shifts the bots' betting by that line (log-odds, pooled; each
  friend's own value threshold keeps their overall rate). Before it the bots led after calling 25% / 49% and stabbed
  checked streets 17% / 32%. Checked with `validate.js` (below): on all 278 hands every stat, fitted or
  not, is within the logs' sampling noise (RMS z 0.70 fitted, 0.94 pooled, 1.09 unfitted); fitted on half the
  hands, each friend's own bot predicts the other half better than the average friend's (+0.009 to +0.012
  log-likelihood per observation). Known gaps: the bots see a few more flops (66% vs 69%) and lead into the
  preflop raiser more often (24% vs 17%).
  Bet size against strength (not fitted in profiles.json, `sizeTell` 0.6 everywhere): in the logs (87 shown first
  bets after the flop, 31 Oct + 1 Nov) bigger bets showed weaker hands, mean made-hand percentile 0.84 under 0.45
  pot, 0.78 at 0.45-0.85, 0.70 at 0.85-1.2 and 0.61 above (log size on percentile -0.69 ± 0.33). The bots at 0.6
  come out flat (0.79, 0.77, 0.78, 0.78; slope -0.11 ± 0.10, the pot-size slope works against it); `sizeTell` -0.6
  gives 0.82, 0.78, 0.77, 0.68, slope -0.70 ± 0.07 (0 gives -0.44, -0.8 gives -0.79; 8,000 hands each).
  `--bot-params '{"sizeTell":-0.6}'` plays every friend profile that way; use it for anything that reads bet sizes.
  Since v1.8.3 profiles.json is fitted with `sizeTell` -0.6 held fixed (`calibrate.js --fixed`), so the default
  bots already bet that way (shown-bet slope -0.72 ± 0.07).
* Refit for v1.8.3 (`profiles.json`, 337 hands: the 31 Oct and 1 Nov logs, 14 friends; `calibrate.js ... --hands
  20000 --rounds 18 --fixed '{"sizeTell":-0.6}'`, cliff on): two more things the friends do.
  - Big preflop raises: facing a first raise to 8bb or more, friends continue 72/69/67% at 8-12/12-20/20-35bb and
    then 9% at 35-60bb and 4% above (96 spots; players who had raised or called before: 0 of 24 above 35bb). The
    bots' big-raise rate was size-blind apart from (8bb / to call)^0.25, so they called a 100bb raise about 14% of
    the time. Now the continue rate is also multiplied by (30bb / raise-to)^2.5 above 30bb (`BOTCLIFF=0` turns it
    off): 53/59/75/50/4% (the 35-60bb bucket is mostly players already in the pot, whose threshold is set over all
    hands; the logs' 8-12bb rate is still higher than the bots').
  - Heads-up answers: the first answer to a heads-up bet of 25-110% pot was whatever the street fold rates left
    over once multiway answers were fitted (bots 63%, friends 53%, n 75). `callHu` is a pooled threshold shift for
    heads-up answers (target `huAnsFold`): bots 52%; by size 19/32/52/60/65% at <25/25-45/45-75/75-110/110%+ pot
    against the logs' 13/37/52/61/67%. Multiway small bets are still off (bots fold 17% to bets under a quarter of
    the pot, logs 48%, n 25).
  validate.js on the 337 hands: fitted RMS z 0.70, pooled 1.04, unfitted 1.14. `profiles-v3.json` is the same
  refit with `sizeTell` left at 0.6 (the table-step runs on seeds 502/503 in CLAUDE.md used it). The old bots: `BOTCLIFF=0` with
  `BOTPROFILES=<file>` holding `git show c8d50cb:test/sim/profiles.json` (run.js and exploit.js read BOTPROFILES).
* Friend bots v5, v6 and v7 (2 Nov night; run with `BOTPROFILES=test/sim/profiles-v7.json`, the default profiles.json is
  unchanged). v5: refit on all 458 logged hands with the commitment habit (`commit`, fold odds per hand x exp(commit x
  share of the stack in)). v6: v5 with `commitCut` -1.8 (the same habit on the share that folds, so it moves the fold
  share as much as the read's commitFold; `commit` moved it about a third as much). v7: v6 with `bigCall` 0.18 (facing a
  bet in a pot of `bigPot` 15bb or more, the continue cut moves up 0.18): v6 bots folded to bets in 15bb+ pots 8-10
  points less than main's read, the friends as the read says (against each other act - pred -0.004, n 371; against hero
  +0.021, n 109); v7 -0.009 and -0.018 (seed 17), and showdowns per hand 0.87 -> 0.60 (friends 0.54). Off by default:
  `pfCommit` (preflop chips-in lifts the cliff) and the hero-pot options `hpCall`, `hpWc`, `hpDraw`, `hpBluff`, `hpPut`,
  `hpFlop`, which tried to reproduce the friends' strong hands in hero's big pots after a passive flop (0.74 of the
  read's range, n 23) and never got the bots above about 0.59.
* Friend bots v8 (4 Nov night; `BOTPROFILES=test/sim/profiles-v8.json`): refit on all 519 logged hands (31 Oct to
  4 Nov, the audit's all.json) with answers judged partly by strength within their own range, plus four pooled habits
  the v7 bots lacked. Why: on all logs the v7 bots fold too much (river 64% vs the friends' 53%, heads-up first answers
  65% vs 47%), and against the solver they folded 81% of its heads-up bets of 0.85 pot or more where the friends fold
  49% (audit-2026-11-04/NOTES.md). The pieces, all off by default (a profile without them is a v7 bot, hand for hand):
  - `rel` (v8: 0.5): each bot rebuilds its own range from its line this hand (its own policy replayed over every
    combo; game.js passes `hist` to seats with `rangeAware`), finds its hand's quantile q in that range by made-hand
    percentile, and calls and raises with hp + rel x (REF(q) - hp), where REF(q) is the percentile at quantile q of its
    usual range in that spot (`test/sim/v8-ref.json`, by street and spot: checked to, facing a bet, re-raised; measured on
    the bots' own ranges by `v8-ref.js`). rel 1 answers by the range alone; 0 by absolute strength, as in v7. `relBet`
    does the same for betting when checked to (REF by the bot's line on the street before); unused in v8.
  - `potCall` (0.08): the continue cut moves by potCall x ln(pot / 10bb). At the same fraction of the pot the friends
    fold a little more in bigger pots (25-110% pot: 43% under 10bb, 48% at 20bb+); absolute-strength bots fold less
    there (55% / 41%), because ranges in big pots are strong.
  - `callHuLog` (-0.28): heads-up from the start of the street, the cut also moves by callHuLog x ln(size / 0.5).
    Heads-up first answers to 25-50% pot bets: friends fold 37%, v7-style bots 24%; to 50-110%: 53% and 54%.
  - `w` (0.14, was 0.05): the betting softness, fitted to river bettors' strength at showdown (friends 0.74, v7 bots
    0.80): the bots' bets were too honest, so hero's river calls against them looked good (solver equity 0.27, real share
    0.16).
  - `raisedCut` (-0.06): re-raised after betting or raising on the street (friends fold 19-24%, v7 bots 33%).
  `calibrate.js --fit-raised --fit-husize --fit-betw --fit-pot --fixed '{"sizeTell":-0.6,"commitCut":-1.8,"pfCommit":1,
  "rel":0.5}' --workers 4` (bigCall back to 0), then `--init` for a polish pass. Names: sim-profile-names-v8.json in the
  project folder.
  Why half range-relative: `range-test.js` replays the logs with puppet seats and rebuilds each answerer's range with the
  pooled bot's policy at all 1,013 answers to bets after the flop, then fits fold on size, street, heads-up, re-raised,
  pot size and the range's mean percentile. Friends: range -0.25 ± 0.08 per 0.1 of mean percentile, pot +0.30 ± 0.09
  (log-odds); absolute-strength bots (v7-style refit) -0.50 ± 0.04 and +0.02; fully relative bots -0.04 ± 0.04 and
  -0.06. Without the pot term the friends fold 51/48/45% from the weakest to the strongest third of ranges (bets of
  25-110% pot), absolute bots 63/49/35%, relative 55/49/45%.
  Results. `validate.js` on all 519 hands (RMS z of the fitted / pooled / unfitted stats): v7 0.94 / 1.25 / 1.37, v7
  refit on the same logs without the new pieces 0.81 / 1.20 / 1.16, v8 0.80 / 1.17 / 1.12 (v7 on these logs: river
  fold 64% against 53%, heads-up first answers 65% against 47%, re-raised 33% against 19%). `range-test.js --bots`
  on 3,000 v8 hands: range -0.31 ± 0.04, pot +0.35 ± 0.05, terciles 52/50/42%. Against the solver (4-handed, seed 7,
  default budget; act / pred = the share of the solver's bets everyone folded / the solver's predicted all-fold, and
  the slope of a logistic recalibration of pred, 1 = calibrated; logs = the friends against Marwin's live advice):
  | | logs | v7 | v8 |
  |---|---|---|---|
  | slope, all postflop bets | 0.57 ± 0.16 | 1.05 ± 0.15 | 0.76 ± 0.13 |
  | slope, heads-up flop + turn | 0.96 ± 0.36 | 1.21 ± 0.28 | 0.79 ± 0.26 |
  | slope, heads-up river | 0.08 ± 0.48 | 0.73 ± 0.66 | 0.33 ± 0.61 |
  | slope, multiway | 0.33 ± 0.32 | 1.15 ± 0.30 | 1.36 ± 0.30 |
  | heads-up, under 0.45 pot | .39 / .35 | .25 / .42 | .24 / .35 |
  | heads-up, 0.45-0.85 pot | .40 / .49 | .52 / .62 | .32 / .49 |
  | heads-up, 0.85 pot+ | .49 / .50 | .79 / .62 | .34 / .45 |
  | heads-up river, 0.85 pot+ | .55 / .61 | .92 / .72 | .31 / .45 |
  | river raises | .57 / .32 | .83 / .34 | .42 / .32 |
  | flop raises | .16 / .15 | .38 / .31 | .19 / .20 |
  | all postflop bets | .36 / .35 | .34 / .43 | .23 / .30 |
  So v8 bots no longer over-fold to the solver's big bets, and the slope is closer to the friends'. What it does not
  reproduce: against the solver's heads-up flop and turn bets v8 bots fold 27-29% where the read says 39-43% (the
  friends fold about as read). Among themselves they fold to the same seat's heads-up flop bets 43% (the friends to
  Marwin 48%), so this is probably where the solver bets against bots (into ranges stronger than the friends', mean
  percentile 0.55-0.61 against 0.53-0.56 in the logs, river pots 65bb against 41bb), not a misfit everywhere. Read v8
  results on flop and turn bets as pessimistic and on river calls as about right (hero's heads-up river calls: solver
  equity 0.38, share won 0.26; v7 0.37 / 0.21). Scripts and tables: sims/2026-11-04-v8bots/ in the project folder.
* Friend bots v9 (5 Nov; `BOTPROFILES=test/sim/profiles-v9.json`): v8 plus one habit, `heroRiverAbs` 0.55. On the river,
  facing a bet whose last aggressor is the hero seat, a bot continues iff its hand beats `heroRiverAbs` of all hands on
  the board (`hp`, soft edge `heroRiverW` 0.02), whatever the size or its range; it raises as before among the hands that
  continue (`heroRiverHU` 1 limits the habit to heads-up answers; off by default). Other bots' river bets are answered as
  in v8. Why: on all logs the friends fold to each other's river bets as read (heads-up n 154, predicted .47, actual .46,
  calibration slope 0.88 ± 0.20), but answer hero's by absolute strength: heads-up they continued iff the hand beat
  about 55% of all hands (n 30; every shown caller had second pair or better), with no response to size (river-bluff
  thread). Plain river fold rates already matched in v8 (`range-test.js --river`: first answers to river bets, friends
  0.51, n 230, v8 bots 0.50, n 1,315; by preflop pot type and size within noise), so this is the only change.
  Against the solver (4-handed, live budget, seed 3851, 1,000 deals; act / pred = everyone folded / the solver's
  predicted all-fold): heads-up river bets 0.39 / 0.47 (n 289), calibration slope 0.06 ± 0.14 (friends against Marwin
  0.08 ± 0.48, n 29); hero's heads-up river bets with under 30% equity 0.33 / 0.61 (n 93; friends 0 of 4, 0 of 9 with
  multiway); with 60%+ equity 0.43 / 0.39 (friends 0.54 / 0.46). By size (under 45% / 45-85% / 85%+ pot) the bots fold
  0.46 / 0.36 / 0.49 where the read says 0.35 / 0.63 / 0.61.
  The same deals on v8: heads-up river bets 0.55 / 0.50 (n 299), slope 0.65 ± 0.15; bluffs under 30% equity 0.65 /
  0.63 (n 106), so on v8 the solver's river bluffs paid and on the friends they didn't. Shown river bets sit at about
  the same quantile of the solver's read in both (rb-hero.js's method: v8 0.58-0.59, v9 0.57, friends 0.55 ± 0.05),
  and hero's heads-up river calls win less than their equity in both (v9 0.23 against 0.35, v8 0.23 against 0.34).
  Scripts and tables: sims/2026-11-04-v8bots/ in the project folder (rbv8b.js, slope.js).
* Friend bots v10 (5 Nov; `BOTPROFILES=test/sim/profiles-v10.json`): v9 plus `jam` 0.0413 and `rrShove` 0. Facing one
  raise, a bot goes all-in with a share J = `jam` x (40bb / its chips)^`jamK` (1.52, at most `jamMax` 0.3) of the spots,
  from the hands between its re-raise range and `jamTop` (0.7) x VPIP; its other re-raises shrink by J, so it re-raises
  about as often in all. Why: the friends' preflop all-ins are wide and come from short stacks. `allin-test.js` on all
  logs (519 hands): 8 of 649 first raises faced were jammed, 2 of 25 under 30bb of chips, 2 of 44 at 30-60bb, 2 of 78 at
  60-100bb, 2 of 368 at 100-200bb, 0 of 134 deeper (fit: 12% at 20bb, 4.1% at 40bb, 0.6% at 150bb); the shown jams sit
  at class rank 0.24-0.64 (Q6o, T9o, J8o, A2s twice, Q2o; 0 = AA), where the other shown re-raises have a median of 0.06.
  Over two raises or more they went all-in once in 200 spots (ATo, 50bb). The v8 bots' all-ins were their top hands
  (median 0.06, `rrShove`: a share of every re-raise), as rare when short as deep (30bb: 1.8% of first raises faced).
  Bot play (`allin-test.js --bots`, 6,000 hands, stacks 150/30/60/100bb rotating), friends / v10 / v8: all-in share of
  every raise faced at 30-60bb 0.061 / 0.085 / 0.040, at 60-100bb 0.020 / 0.026 / 0.014, at 100-200bb 0.004 / 0.007 /
  0.005; jams over one raise at 150bb 0.54% / 0.69% / 0.65%; all-in hands' median class rank 0.40 (n 7) / 0.26-0.35 /
  0.06; re-raise share 0.08-0.11 / 0.11-0.125 / 0.10-0.115. The forced shoves stay (a re-raise to 40%+ of the stack is
  all-in), so short bots still shove some value hands. The sim's stacks are 150bb unless `--stack` or `--seat-stacks`
  say otherwise; jams are rare there, as with the friends.
  What it judged: v1.8.17's all-in re-raise read (`SHOVE_RANGE`) lost -10 ± 6 bb/100 on v8 (5-handed, v1.8.13 to
  v1.8.17), mostly calls against v8's tight 150bb shoves. On v10, main d9d23a3 with `{"shoveRange":false}` against
  `{}`, 5-handed, live budget, 1,000 deals each: 150bb (seed 3850) +8.4 ± 8.3, two bot seats at 40bb and 80bb
  (`--seat-stacks 40,80`, seed 3871) +5.2 ± 9.8, pooled about +7 ± 6. Hands whose first difference is calling a jam
  hero used to fold: 5 at +47bb a hand at 150bb, 31 at +7.3 ± 2.9 with the short seats. Files:
  sims/2026-11-05-v10bots/ in the project folder.
* Friend bots v11 (5 Nov; `BOTPROFILES=test/sim/profiles-v11.json`): v10 plus `heroHuCut` 0.12. The first heads-up
  answer to a flop or turn bet by the hero seat moves the continue cut up by 0.12. Why: replaying every log through
  `range-test.js` (first answers to bets, not re-raised), the friends fold to Marwin's heads-up flop and turn bets 46%
  (n 110; under 45% / 45-85% / 85%+ pot: 38 / 50 / 67%) and to each other's 41% (n 187), and they fold about as the
  solver's read says (audit, 4 Nov: slope 0.96 ± 0.36). The v10 bots facing the solver (`fold-cal.js` with
  `--entries`, then `range-test.js` on those hands; 4-handed, live budget, seed 3901, 1,000 deals) folded 33% (n 1,191;
  18 / 43 / 41%) and to each other 34%, and everyone folded to the solver's heads-up flop and turn bets 31% where it
  predicted 43% (n 974). So the sim scored hero's flop and turn bets against players who call them more than the
  friends do. The same deals with v11: first answers to hero 43% (n 1,168; 28 / 53 / 52%), everyone folded 43% against
  46% predicted (n 932, slope 1.06 ± 0.13); answers to the other bots (34%), hero's multiway bets (16 / 18%) and river
  bets (41%, the v9 habit) as before. Plain bot-against-bot play is v10's. `fold-cal.js` prints this table for any
  bot file; `range-test.js` rows now carry `cb` (the bettor raised last before the flop; it explains none of the gap).
  Files: sims/2026-11-05-v10bots/v11/ in the project folder.
* Friend bots v12 (5 Nov; `BOTPROFILES=test/sim/profiles-v12.json`): v11 plus `leadHu` [0.37, 0.49]. Heads-up on the
  flop or turn, a bot that is first to act before the street's aggressor (the preflop raiser on the flop, the flop's last
  bettor on the turn) bets 0.37 / 0.49 times as often, every hand alike. `node test/sim/lead-test.js` on every log to 5 Nov
  (786 hands) and on bots against each other (12,000 hands, 4-handed, 150bb):

  | lead into the aggressor     | friends     | v11 bots     | v12 bots     |
  |-----------------------------|-------------|--------------|--------------|
  | flop heads-up               | 0.112 (89)  | 0.306 (1183) | 0.117 (1183) |
  | flop multiway               | 0.184 (158) | 0.228 (1916) | 0.228        |
  | turn heads-up               | 0.130 (92)  | 0.257 (1233) | 0.128 (1282) |
  | turn multiway               | 0.179 (56)  | 0.143 (746)  | 0.143        |
  | river heads-up              | 0.309 (68)  | 0.309 (985)  | 0.309        |
  | flop after the raiser checked | 0.244 (90) | 0.249       | 0.249        |
  | flop as the raiser (c-bet)  | 0.420 (169) | 0.384        | 0.389        |
  | turn as the flop's bettor   | 0.617 (149) | 0.551        | 0.559        |

  Only the heads-up flop and turn leads were clearly off (z about 5 and 3); multiway and river spots are within noise
  and keep v11's play. The same scale for every hand, not a shift in log-odds: the friends' shown leads are about as
  strong as the bots' (mean made-hand percentile 0.78 vs 0.78 on the flop, 0.76 vs 0.77 on the turn, all lead spots),
  and a log-odds shift (-1.6 / -1.2 fits the same rates) leaves the strong hands leading and makes the leads stronger
  (heads-up shown flop leads at a made-hand percentile of 0.80, against 0.73 with the scale and 0.74 for the friends, n 6). This came out of a slow-play check (do the friends check strong hands
  more than the bots?): by made-hand percentile, their first actions after the flop are about as aggressive as the
  bots' when checked to and facing a bet, in hero's pots and in the rest; the one sign of trapping is strong hands
  (0.9+) on the flop in hero's pots, which bet 31% (n 55) against the bots' 43% (z about 1.7), part of what the
  checked-to-before-the-raiser habit covers. Plain bot-against-bot play is otherwise v11's; the view the bots see now
  has `prevAgg` (the street before's last bettor or raiser) and `prevAggActed`. Files: sims/2026-11-05-v10bots/v12/ in
  the project folder.
* Regulars only, v12r (5 Nov; `BOTPROFILES=test/sim/profiles-v12r.json`): the main check for solver changes from 5 to 11
  Nov (v14r since). The
  seven regulars Marwin usually plays, one bot each (v12's profiles; for a regular seen under several names, the
  profile with the most hands): f1, f2, f3, f4, f5, f11, f23, plus `pool` and `hero`. v12's 24 profiles include 8
  one-session players and several profiles for one account (one regular has five). Regulars were matched by the
  account ids in the raw events (names map in the project folder). All logs to 5 Nov, first answers to heads-up flop and
  turn bets (range-test.js rows, which now carry `who` and `t`): regulars fold to Marwin's 46% (n 74; the v11 target),
  to each other's 38% (196); the other players fold to Marwin's 36% (120), mostly one heads-up opponent on 5 Nov at 24%
  (51). Regulars lead into the aggressor heads-up 15% (48) on the flop and 13% (61) on the turn; v12r bots against each
  other 12% / 11%, multiway 19% / 14% (regulars 18% / 17%). Bot against bot (range-test.js --bots, 3,000 hands), the
  answers to the other bots' heads-up flop and turn bets fold 35% (v12: 40%).
* v13r (6 Nov; `BOTPROFILES=test/sim/profiles-v13r.json`): v12r with `heroRiverFloor` 1, so `heroRiverAbs` is a floor:
  facing hero's river bet, hands beating 55% of all hands continue and the rest answer as their read says (v12r: the rest
  all fold). Not the main check: against the friends' folds to Marwin's heads-up river bets (clean full log to 6 Nov
  morning: heads-up tables 21%, n 33; 3-4-handed 55%, n 31) neither set fits both table sizes. fold-cal.js, 1,000 deals:
  heads-up v12r 44%, v13r 36%; 4-handed v12r 35%, v13r 31% (sims/2026-11-06-v13r/). riverMadeCall on vs off on v13r:
  4-handed +23.5 ± 23.8, heads-up +58.3 ± 28.5 (pooled +37.8 ± 18.3), so it holds on both bot sets.
* v14r (11 Nov; `BOTPROFILES=test/sim/profiles-v14r.json`): v12r with the answers to bets and to Marwin's preflop
  raises fitted to the table check (`test/sim/table-check.js`, audit 10 Nov finding 1). Measured the way the logs are
  (cloud runs at the live budget, 2-5 handed, sims/2026-11-11-tablecheck/), the v12r bots fold to first bets after the
  flop by size in the wrong shape (heads-up they fold too much to medium bets and too little to big ones), call small
  multiway bets too much, re-raise Marwin's preflop raises 2-4 times too often above 2.5bb, and fold too little to his
  small opens (table below, from the fit's dumps). Knobs (bots.js, all off in v12r, bit-identical off):
  `cutShift` { hero | others: { hu | mw: [3 sizes] } } moves the continue cut facing a first bet after the flop, by who
  bet, heads-up or multiway at the bet and size; `riverAbsShift` [3 sizes] moves heroRiverAbs (hero's river bets);
  `pfContShift` { open | limp: [5 raise-to buckets: 2.5, 3.5, 5, 8bb, more] } moves the continuing share facing hero's
  first raise; `heroRR` (a number or [5 buckets]) scales the re-raise share facing it. One set for every bot (per bot
  the cells are too thin). Fitted offline by `test/sim/fit-v14.js`: `BOT_DUMP=<file>` makes the bots write one line per
  answer to a first bet after the flop and to a first raise before it, in measured hands only (game.js marks the played
  decision; warm-up hands, range replays and luck-correction passes are left out), with what decided it, and the fit
  moves each cell's shift until the bots' share over those decisions equals the friends' (shrunk by 10 answers toward
  the bots', table sizes weighted to the logs' mix). Fit on default-budget dumps (300 deals at each of 2-5 handed,
  seeds 11202-11205), all logs to 10 Nov (#24 left out), in two passes: the shifts fitted on v12r's dumps, then the
  residual on the dumps of bots playing with them (same seeds; within 0.03 in every cell but hero's river bets, -0.07
  and +0.05 at 45-85% and 85%+ on 50 and 124 decisions, and re-raises of raises to 5-8bb, x0.87) added on. The bots' shares below are v12r's; v14r's after both passes match the
  friends' column by construction on default-budget play.

  | cell (answers' fold share; re-raise share for rr) | friends | v12r bots | shift |
  | --- | --- | --- | --- |
  | Marwin's flop/turn bets, heads-up, <45% / 45-85% / 85%+ | 0.26 / 0.34 / 0.56 (208 / 131 / 86) | 0.32 / 0.46 / 0.45 | -0.076 / -0.147 / +0.101 |
  | the same, multiway | 0.37 / 0.54 / 0.67 (157 / 69 / 30) | 0.31 / 0.50 / 0.77 | +0.082 / +0.043 / -0.115 |
  | Marwin's river bets (heroRiverAbs) | 0.35 / 0.32 / 0.58 (66 / 25 / 36) | 0.47 / 0.49 / 0.42 | -0.081 / -0.160 / +0.160 |
  | everyone else's bets, heads-up | 0.21 / 0.33 / 0.56 (115 / 87 / 101) | 0.27 / 0.47 / 0.36 | -0.063 / -0.129 / +0.189 |
  | everyone else's bets, multiway | 0.41 / 0.50 / 0.69 (202 / 108 / 192) | 0.21 / 0.59 / 0.68 | +0.223 / -0.087 / +0.008 |
  | Marwin's opens, fold, to 2.5 / 3.5 / 5 / 8bb | 0.46 / 0.47 / 0.57 / 0.51 (92 / 73 / 193 / 77) | 0.32 / 0.33 / 0.51 / 0.48 | -0.149 / -0.159 / -0.078 / -0.019 |
  | his raises over limpers, fold, to 3.5 / 5 / 8bb | 0.28 / 0.33 / 0.58 (78 / 133 / 146) | 0.29 / 0.31 / 0.48 | -0.001 / -0.020 / -0.059 |
  | re-raises of his first raise, to 2.5 / 3.5 / 5 / 8bb | 0.127 / 0.060 / 0.040 / 0.022 (102 / 151 / 326 / 223) | 0.121 / 0.123 / 0.071 / 0.074 | x1.003 / 0.481 / 0.515 / 0.278 |

  The shape is the same for Marwin's bets and everyone else's (heads-up the bots fold too much to medium bets and too
  little to big ones), so it is the bots' size answer, not a hero read. Hero's river bets are one row (heads-up and
  multiway together, as heroRiverAbs answers them). Cells with under 20 real answers stay at 0 (raises over limpers to
  2.5bb or 8bb+, opens to 8bb+), and re-raises of raises to 8bb+ at 1 (0 of 21, too few to tell).
  Live-budget table check (11 Nov; cloud runs of main 4fd2e98, 2,000-5,000 hands at each of 2-5 handed, seeds
  11101-11104; `table-check.js --match-seats` against all logs to 10 Nov). Rows off by 2 SE or more: pooled 47 on v12r
  -> 23 on v14r; heads-up 28 -> 17, 3-handed 30 -> 28 (327 real hands, mostly tiny rows), 4-handed 36 -> 24, 5-handed
  24 -> 23. Hero's result in the simulator (raw, not luck-corrected; the logs are the friends) came down from 2.92 to
  1.89 bb a hand, against 0.82 ± 0.67 at the table. So the bots now give away about a third less after the flop, and
  the gap is inside 1.4 SE (it was 2.7 SE).
  Still off on v14r:
  - Hero's turn bets come back 3.56 ± 0.60 bb below their EV in the simulator, against +1.18 ± 1.15 at the table, and
    his turn checks -1.93 against +0.78. Flop checks are the other way: +1.70 against +0.28.
  - The advised EV at the first decision is 1.02 bb a hand against 0.60. The solver reads the bots as softer than the
    friends before the flop.
  - The bots raise hero's 45-85% multiway flop bets 8% of the time (friends 2%, n 60).
  - Bettors facing hero's heads-up flop raise fold 30% (friends 6%, n 17).
  - Bettors facing his river raise fold 23% (friends 60%, n 10).
  - Shown strength is flatter by chips in than the friends': 7-20bb 0.65 against 0.61, 50bb+ 0.76 against 0.80.
  - By table size, the folds to hero's 3.5-5bb opens still miss: heads-up 0.58 against 0.38 (n 58), 4-handed 0.32
    against 0.58 (n 19). 3-handed is on target (0.354 against 0.354, n 48). The shifts are one set for every table
    size. (v15r, below, fits them by table size.)
  v14r was the main check for solver changes on 11 Nov until v15r. Files:
  /mnt/project-files/patio-solver/sims/2026-11-11-tablecheck/ (cmp-v12r-*.txt; v14r/cmp-*.txt).
* v15r (11 Nov; `BOTPROFILES=test/sim/profiles-v15r.json`): v14r with the answers to Marwin's first preflop raise
  fitted by table size. The friends defend his opens far wider heads-up than 4-handed (folds to his 3.5-5bb opens,
  all logs to 10 Nov: heads-up 0.38, n 58; 3-handed 0.57, n 85; 4-handed 0.79, n 47), and v14r's one set of shifts
  averaged that out (live table check: heads-up 0.58, 4-handed 0.63). The bots' position rule doesn't give it either.
  Knob (bots.js, off in v14r, bit-identical off): `pfContShiftN` { '2' | '3' | '4' | '5': { open | limp: [5 raise-to
  buckets] } }, by the players dealt in (5 = 5 or more), added on top of pfContShift. Fitted by
  `node test/sim/fit-v14.js --by-size` on default-budget dumps of v14r (fold-cal.js, 1,400 / 1,000 / 800 / 700 hands at
  2 / 3 / 4 / 5 handed, seeds 11502-11505), in two passes as for v14r. Each cell's target is that table size's fold
  share, shrunk toward the share over every size by 20 answers; cells with under 10 real answers or 30 bot decisions
  stay at 0. The biggest shifts (continuing share): heads-up opens to 3.5-5bb +0.171 and 5-8bb +0.082, 4-handed opens
  to 3.5-5bb -0.095, raises over limpers to 2.5-3.5bb +0.126 at 5+ handed and -0.094 3-handed.
  Table check, rows off by 2 SE or more, v14r -> v15r. Default budget (the fit's dumps): heads-up 16 -> 11 (preflop
  rows 3 -> 0), 3-handed 18 -> 17, 4-handed 20 -> 20, 5-handed 22 -> 22. Live budget (cloud, the same seeds as v14r's,
  11101-11104): heads-up 17 -> 16, 3-handed 28 -> 25, 4-handed 24 -> 23, 5-handed 23 -> 26; preflop rows 5 -> 0,
  7 -> 6, 9 -> 6, 4 -> 4. The three new 5-handed rows sit at z 2.0, all after the flop, where the knob does nothing
  (folds to small multiway river bets and heads-up flop bets with 2 and 7 real answers; shown strength at 50bb+).
  Pooled over table sizes (`--match-seats`) both have 23: pooled, v14r already fit by construction. Folds to hero's
  3.5-5bb opens: heads-up 0.580 -> 0.459 (friends 0.379), 3-handed 0.571 -> 0.569 (0.565), 4-handed 0.625 -> 0.740
  (0.787). The preflop rows left are re-raises (the friends re-raised none of his 47 4-handed 3.5-5bb opens or his 41
  5+ handed raises over limpers to 5-8bb; the bots 4-5%) and cells with 3-26 real answers. Hero's simulator result
  pooled 1.89 -> 2.24 bb a hand against 0.82 ± 0.67 at the table; by table size heads-up 1.14 -> 1.29, 3-handed
  2.17 -> 2.01, 4-handed 1.97 -> 2.27, 5-handed 3.11 -> 2.97, each ± 0.5-0.6, so the same within noise.
  Heads-up runs seat one regular per 100-deal block (run.js `lineup()`), so a 2,000-deal heads-up run is 20 draws of
  the 7 regulars, and its heads-up rows move with which regulars were drawn. That, not the budget, was the gap between
  v14r's heads-up preflop rows at the live and default budgets. Judge heads-up rows on many blocks.
  Still off on v15r: the v14r list above but the table-size item. The turn TD (live, pooled): hero's turn bets come
  back -3.28 ± 0.61 bb against their EV, the table +1.18 ± 1.15. They get raised about as often as at the table (9%
  against 8%), but a raised turn bet comes back -21.7 ± 2.8 against -5.8 ± 4.1 (n 15) and a called one -1.5 ± 0.8
  against +2.6 ± 1.7 (n 105), so the bots raise and call hero's turn bets with stronger hands than the read says. Tried
  and not kept (11 Nov): the friends' postflop raise sizes. The bots raise to one of two sizes (a min-raise 36% of the
  time, else 6.58x: `raiseMin`, `raiseX`), where the friends spread 2-9x; with the friends' spread the size rows matched
  and the flop's raised-bet gap halved, but the turn TD stayed and more rows were off.
  v15r was the main check for solver changes on 11 Nov until v16r. A change whose effect runs through a row v15r
  still misses (turn betting) is still decided on the logs. Files:
  /mnt/project-files/patio-solver/sims/2026-11-11-tablecheck/v15r/ (cmp-*.txt, td-pooled.txt; fit/).
* v16r (11 Nov; `BOTPROFILES=test/sim/profiles-v16r.json`): v15r with river bets at the friends' size. The table
  check's bet-size rows (G: first bets after the flop by others than Marwin, by street and by whether the bettor called
  the street before) showed the bots betting the river small: all logs to 10 Nov, river bets of 85%+ of the pot 0.41
  at the table against 0.20 in the v15r simulator, under 45% 0.34 against 0.54 (live, pooled, n 217, z -5.9 and +5.6).
  Against v15r bots at the same pot the friends' log bet size is +0.05 on the flop, -0.04 on the turn and +0.33 on the
  river (n 285; after calling the turn +0.45, n 51): median river bet 68% of the pot against the bots' 33%. Every
  friend with 12+ river bets bets bigger there than on the flop and turn (+0.23 to +0.63, pot-adjusted), so it is one
  offset for every bot, not a per-player habit.
  Knob (bots.js, off in v15r, bit-identical off): `sizeSt` [flop, turn, river], added to the bet-size target (log of the
  pot share). v16r has [0, 0, 0.55] on every bot: the size grid is capped at 2x, so it takes 0.55 to move the bots' log
  size by about 0.3 (0.45 left the 85%+ row short).
  Table check, rows off by 2 SE or more (the G rows included), v15r -> v16r. Default budget (fold-cal.js dumps,
  1,400 / 1,000 / 800 / 700 hands at 2 / 3 / 4 / 5 handed, seeds 11502-11505): pooled 29 -> 22, G rows 7 -> 1.
  Live budget (cloud, seeds 11101-11104 as for v14r and v15r): heads-up 26 -> 21, 3-handed 29 -> 26, 4-handed 24 -> 22,
  5+ handed 33 -> 30, pooled (`--match-seats`) 32 -> 26; G rows 10 -> 8, 4 -> 1, 1 -> 0, 7 -> 4, pooled 9 -> 2; every
  other row about the same (pooled 23 -> 24, the new ones at z 2.0-2.2). River bets pooled: under 45% of the pot 0.34
  at the table, 0.54 -> 0.35 simulated; 85%+ 0.41, 0.20 -> 0.33. Hero's simulator result pooled 2.24 -> 2.02 bb a hand
  against 0.82 ± 0.67 at the table; by table size heads-up 1.29 -> 0.90, 3-handed 2.01 -> 2.20, 4-handed 2.27 -> 2.17,
  5-handed 2.97 -> 2.82. Folds to hero's bets move by a point or two at most.
  Still off on v16r: the v15r list above (the turn TD among them: pooled -3.18 ± 0.59 bb against +1.18 ± 1.15). Of the
  size rows, bets on the turn after calling the flop (friends bet under 45% of the pot 0.44, the bots 0.62, n 48) and
  the heads-up flop, turn and river rows, which have 4-15 real bets each (Mark's habits more than the bots'; see the
  lineup note above).
  v16r was the main check for solver changes from 11 Nov to 10 Dec (v17r since), with v15r as the second look. Files:
  /mnt/project-files/patio-solver/sims/2026-11-11-tablecheck/v16r/ (live-v15r-*.txt and live-v16r-*.txt: the same
  seeds on both sets).
* v17r (10 Dec; `BOTPROFILES=test/sim/profiles-v17r.json`): refitted on the regulars Marwin plays now. The table check
  of v16r against the hands since 21 Nov (1,873 hands with Marwin dealt in: 378 / 684 / 475 / 336 at 2 / 3 / 4 / 5+
  handed; default budget, seeds 17102-17105) had 21 / 61 / 43 / 57 rows off by 2 SE or more by table size, 72 pooled.
  v17r has one bot per regular with 120+ hands since 21 Nov (f1-f10, 1,580 down to 124 hands each; most hands first;
  names in /mnt/project-files/patio-solver/sim-profile-names-v17r.json, not in this repo), and `pool` (everyone else).
  How it was built (scripts in /mnt/project-files/patio-solver/scripts/2026-12-10-research/v17/):
  1. `calibrate.js` on those hands (`--rounds 8`, `--fixed-by` each regular's small blind play and preflop trapping
     below; `callBig`, `val` and `raise` have wider bounds since v17r, since several regulars sat at the old ones).
  2. Lineups (run.js): each profile carries `seatWeight` { '2' | '3' | '4' | '5': hands at that table size }, and a
     block's lineup is a weighted draw from it, so each regular sits about as often as at the real tables (without
     seatWeight every profile is equally likely, as before). `pool` has none, so it doesn't sit in `--bots friends`
     lineups; it is still the base of `home` and of the red-team presets.
  3. Group fits (fit-v14.js main, `--by-size`, `--first-k`) as for v14r-v16r, then each regular's own answers with
     `fit-v14.js --mark --group-who <all regulars>` (tag = profile id): every cell (answers to Marwin's and the others'
     first bets after the flop by size, heads-up or multiway; his river bets by big blinds; answers to his first preflop
     raise and re-raises of it; betting when checked to; answers to his raises after betting) is shrunk by 10 answers
     toward the group's real share, and a cell the regular met fewer than 8 times takes the group's (the per-player rule's
     fallback). `--profile '*'` with `--tag '*'` fits the pooled cells onto every bot (used for `pool`).
  4. Three passes of dumps and fits (fold-cal.js with `BOT_DUMP`, 4,000 / 3,000 / 2,400 / 2,100 hands at 2 / 3 / 4 / 5
     handed on cloud workers), each fitting what the last left.
  New knobs (bots.js, all off by default and bit-identical off):
  - `sbPlay` { hu | mw: [play, raise] }: the small blind in unraised pots plays and raises its own shares of hands. The
    friends play 0.87 of their small blinds 3+ handed (complete 0.66, raise 0.21) and 0.80 heads-up, where the bots
    played their VPIP (about 0.6). Fitted per regular.
  - `pfRaiseW`, `pfTrap`: a softer line between raising and calling preflop, and a share of raises drawn from the whole
    playing range (strong hands limp and call some of the time, weaker ones raise), with the raise shares unchanged.
    Fitted on the shows since 21 Nov per regular (the group's best: an edge of 0.06 and t 0.5, -701.9 nats over 1,432
    shown choices against -1,255 for the old rule).
  - `raiseSz` { hu | mw: [under 45%, 45-85%, 85%+ pot] }: the raise share over a street's first bet by its size. The
    friends raise bets of under 45% of the pot 0.14 of the time and bets of 85%+ 0.04-0.07; the bots' raises didn't
    depend on the size (about 0.09 each).
  - `openShift.fa` / `fl` / `fn`: first to act after the flop, by who had the initiative on the street before (this
    bot, someone else, nobody), on top of `openShift.first`. Heads-up the friends bet the flop 0.61 after their own raise,
    0.37 into the raiser and 0.30 in limped pots, where the bots bet 0.57 / 0.18 / 0.43; per regular it differs far more
    (into the raiser one bets 0.62, another 0 of 40). Fitted with `fit-v14.js --open-role` (dumps carry `ro`).
  - `pfOthers` { open | limp: [5 raise-to buckets], rr: [5] }: answers to anyone else's first preflop raise (as
    `pfContShift` and `heroRR` are for Marwin's). The friends re-raise each other's 3.5-5bb opens 0.085 and raises over
    limpers 0.049, about as they re-raise Marwin's, where the bots re-raised them 0.15 and 0.14. Fitted with `--pf-others`.
  - `othersRaiseCut` [flop, turn, river]: a bettor raised by someone other than Marwin continues more. The friends folded
    0.27 there (n 142), the bots about 0.5. Fitted with `--others-raise` (dumps carry those answers since v17r).
  Also changed from v16r: `reRaise` x0.7 (the friends re-raise a raise after the flop about 0.05 of the time, the bots
  0.07), `sizeSt` [0.42, 0.23, 0.55] (flop bets were a little small), `riverAbsShift` re-fitted on Marwin's river bets
  by size (the bots folded 0.80 to his heads-up river bets of 85%+ of the pot where the friends folded 0.55, n 38).
  Table check against the hands since 21 Nov, rows off by 2 SE or more, v16r -> v17r (default budget, fold-cal.js dumps,
  4,000 / 3,000 / 2,400 / 2,100 hands; v16r seeds 17102-17105, v17r fresh seeds 17702-17705, which no fit saw): heads-up
  21 -> 12, 3-handed 61 -> 31, 4-handed 43 -> 34, 5+ handed 57 -> 43, pooled (`--match-seats`) 72 -> 28; counting only
  rows with 20+ real answers 16 -> 4, 46 -> 22, 33 -> 19, 35 -> 25 and 72 -> 24. The small blind's rows, the limpers'
  and openers' answers to Marwin's raises, the re-raises of each other's opens, first-to-act betting and the bettors'
  answers to each other's raises are on target now; v16r was off on most of them.
  Still off on v17r (pooled):
  - Hero's spots still look better against the bots than against the friends: the advised EV at hero's first decision
    0.96 bb a hand against 0.65 at the table (v16r 0.97), the TD of hero's preflop raises (the EV at his next decision
    minus the raise's) +4.72bb against +2.98, hero's result 2.26 bb a hand against 0.85 ± 0.60 (v16r 1.95). The answers
    to his raises are on target, so the gap is in the flop spots those raises lead to.
  - Shown strength by chips in: the friends show weaker hands in small pots (under 7bb 0.43 of all hands against the
    bots' 0.48) and stronger ones in big pots (50bb+ 0.76 against 0.71), as on every bot set so far (they can't be made
    to trap; see v7).
  - Hero's turn checks come back -2.83bb at the table against -0.90 in the simulator (n 278).
  - Re-raises over a raise after the flop: the friends nearly never re-raise (0 of 46 bettors raised by another friend
    on a multiway flop, 0 of 27 players facing hero's multiway flop raise cold), the bots 3-7% of the time.
  - Everyone folding to hero's 2.5-3.5bb opens: 0.35 in the simulator, 0.16 at the table (n 50); each player's own
    answer to them is on target, so it is who defends (the big blind more often at the table).
  - The last pass refit hero's river bets by size for the group (`riverAbsShift`) and left each regular's river answers
    by big blinds alone, so the heads-up table calls hero's 85%+ river bets 0.33 where the regulars there called 0.09 (n
    11); pooled over table sizes it is on target (fold 0.55 at the table).
  Default budget only: hero's own rows at the live budget weren't checked.
  v17r is the main check for solver changes from 10 Dec; v16r is the second look. Files:
  /mnt/project-files/patio-solver/sims/2026-12-10-v17r/ (tc/: the table checks of v16r and the last two passes; the
  profiles of each pass; each regular's fit rows in tc/d/), scripts above.
* v18r (10 Dec night; `BOTPROFILES=test/sim/profiles-v18r.json`, played with `--stack-mix real`): v17r plus how the
  friends answer re-raises and big raises before the flop and how big they open by depth. Built to close the gap v17r left
  in hero's own rows: the advised EV at hero's first decision 0.96 bb a hand against the bots and 0.65 at the table, hero's
  result 2.26 against 0.85 ± 0.60, the TD of his preflop raises +4.72 against +2.98.
  Where that gap came from (every logged first decision since 21 Nov re-solved with the current engine at the live budget
  on frozen reads, 1,813 hands, against the simulated first decisions, table sizes weighted as at the table; scripts in
  /mnt/project-files/patio-solver/scripts/2026-12-10-research/evgap/, decomp2.js): 0.751 at the table against 0.980 on
  v17r (0.184 of the 0.229 is the EVs, the rest which hands were dealt), most of it premium hands (AA-88, AKs, AQs: 8.1 ±
  0.7bb a hand at the table, 11.2 against the bots). Two things, and the reads are neither (swapping the friends' real
  reads into simulated premium spots, and the bots' into real ones, moved the EVs by under 1bb):
  1. Depth. run.js deals 150bb to every seat; Marwin's effective stacks since 21 Nov run 41 / 112 / 209bb (10th / 50th /
     90th percentile; heads-up 25 / 78 / 145, 3-handed 69 / 136 / 208, 4-handed 25 / 110 / 214, 5+ 43 / 118 / 230), and
     the EV at hero's first decision grows with depth (at the table 0.50 / 0.54 / 0.82 / 0.80 / 0.92 bb a hand under 40 /
     40-80 / 80-125 / 125-175 / 175bb+ effective). This is most of it.
  2. Answers to re-raises. v17r's bots answered the first re-raise before the flop with their ordinary continue range,
     so nearly everyone continued against hero's re-raises (to 30bb, since 21 Nov): a limper 0.91 where the friends
     continue 0.17 (n 12), a caller of the open 0.90 against 0.46 (11), cold 0.67 against 0.21 (33); limpers facing
     others' re-raises 0.83 against 0.38 (26). And they answered others' first raises to 8bb+ as they answer small ones.
  `--stack-mix FILE|real` (run.js): every seat's stack is drawn each deal from 41 quantiles by table size (real =
  test/sim/stacks-real.json: the starting stacks at Marwin's tables since 21 Nov, his own and the others', no names), 5-
  500bb, the same for every rotation and both arms of a deal (`--seat-stacks` wins). Independent draws give back the
  table's effective stacks (bb, real / simulated: under 40 0.098 / 0.099 of hero's hands, 40-80 0.184 / 0.192, 80-125
  0.293 / 0.321, 125-175 0.234 / 0.239, 175+ 0.191 / 0.149).
  New knobs (bots.js, all null in v17r and bit-identical off; see the comments there):
  - `pf3b`: the first answer to the first re-raise by role (cold, limper, caller of the open, opener) and whose re-raise
    it is (hero's or anyone else's), above 30bb by role; `rr` [opener, others] multiplies the re-raise share there.
    Calibrated in three passes on simulated hands (cal3b.js) to the friends (all logs, 3+ handed): continue against
    hero's / others' re-raises to 30bb cold 0.23 / 0.41, limpers 0.18 / 0.44, callers 0.46 / 0.80, openers 0.87 / 0.94;
    above 30bb 0.13 / 0.17 / 0.22 / 0.48; the opener 4-bets 0.15 of the time, others 0.03.
  - `pfBig1`: the first answer to someone else's first raise to 8bb+, opens and raises over limpers, to 30bb and above,
    scaled by the bot's callBig (calbig1.js). Friends since 21 Nov continue 0.34 (n 62) / 0.23 (30) against big opens,
    0.39 (54) / 0.16 (31) over limpers; v17r's bots 0.66-0.75.
  - `bigOpen`: opens to 12bb+ by depth (the share of big opens, all-in or not, and the size), each regular's own level
    shrunk to the group's (fitbigopen.js); v17r made every 12bb+ open all-in at 150bb, 3.6% of all hands (T2s, K3o, Q4o).
  - `rrShoveDepth`: the all-in share of re-raises by depth (13 of 22 under 40bb, 6 of 147 at 125bb+; v17r a flat 0.086).
  table-check.js has rows for the answers to the first re-raise (`C hero re-raise` / `C others re-raise`, by role and to
  or above 30bb) since v18r.
  Table check against the hands since 21 Nov (default budget, `--stack-mix real`, fresh seeds 18802-18805, 4,000 / 3,000 /
  2,400 / 2,100 hands, the same sizes as v17r's; with the re-raise rows): rows off by 2 SE or more v17r -> v18r heads-up 12
  -> 10, 3-handed 37 -> 33, 4-handed 39 -> 41, 5+ handed 56 -> 39, pooled (`--match-seats`) 38 -> 38 (20+ real answers 25
  -> 26). All 9 re-raise rows off on v17r are on target. Off on v18r and not v17r: hero's re-raises folded to 0.12 against
  0.05 (n 44), the answers to others' 5-15bb raises over limpers (n 5-20), a few multiway 85%+ bet rows.
  Hero's rows (v18r at 150bb: seeds 18822-18825, 2,000 / 1,500 / 1,200 / 1,050 hands; live budget: 1,000 / 750 / 600 /
  500 hands, seeds 18812-18815):
  | row | table | v17r | v18r 150bb | v18r mix | v18r mix live |
  | --- | --- | --- | --- | --- | --- |
  | advised EV at the first decision, bb a hand (panel's EVs) | 0.65 ± 0.05 | 0.96 | 0.92 | 0.81 | 0.85 |
  | the same, re-solved on the current engine | 0.751 ± 0.053 | 0.980 | 0.948 | 0.820 | 0.855 |
  | of that gap, the EVs (the rest is which hands were dealt) | | 0.184 | 0.150 | 0.049 | 0.048 |
  | hero's result, bb a hand | 0.85 ± 0.60 | 2.26 | 2.01 | 1.28 | 1.19 ± 0.36 |
  | TD of preflop raises, bb | 2.98 ± 0.60 | 4.72 | 4.68 | 3.22 | 3.32 |
  | TD of all preflop decisions, bb | 1.01 ± 0.39 | 2.67 | 2.35 | 1.65 | 1.67 |
  So the bots' new answers fix their own rows and move hero's EVs a little; the stack mix closes most of the rest. (The
  150bb run is half the size, so its row count isn't comparable: 33 off pooled.)
  Live budget (the first live-budget table check): 29 rows off pooled (19 with 20+ real answers). Hero's TD rows are on
  target but his flop raises (-3.3 ± 1.5 against -11.3 ± 3.2, n 69) and river raises (-11.4 ± 3.9 against +7.5 ± 6.8,
  n 17); his turn checks -1.9 ± 0.4 against -2.8 ± 0.6 (v17r at the default budget -0.9).
  Still off (pooled, both budgets): the advised EV at the first decision (0.81-0.85 against 0.65 by the panel's EVs;
  re-solved, 0.82-0.86 against 0.75 ± 0.05, 1.3-1.7 SE), everyone folding to hero's 2.5-3.5bb opens (0.32 against 0.16, n
  50), shown strength by chips in, multiway answers to hero's 85%+ flop bets.
  v18r with `--stack-mix real` is the main check from 10 Dec night; v17r (150bb) is the second look. Depth moves hero's
  level; it didn't move chipTilt's A/B on 11 Nov (60 and 300bb), but a change that gains in deep pots should be judged at
  the table's depths. Files: /mnt/project-files/patio-solver/sims/2026-12-10-v18r/ (RESULTS.md, tc/, live/,
  chunk.sh, v18r.json), scripts/2026-12-10-research/evgap/.
* v19r (10 Dec night; `BOTPROFILES=test/sim/profiles-v19r.json`, played with `--stack-mix real`): v18r plus how the
  friends answer hero's river and turn bets by hand strength. The turn/river thread read the v18r bots as paying off
  hero's river value bets more than the friends, which would keep the simulator from judging riverValue. The logs since
  21 Nov say the level was close and the shape wrong: v18r answered hero's river bets with a sharp line (made-hand
  percentile 0.55 moved by size and chips, `heroRiverAbs`), so its callers were strong hands only (under 0.45 of all
  hands 7% of its heads-up callers, the friends 17%, n 48; multiway 0.7+ 61% against 17%, n 12), and multiway it called
  hero's 85%+ turn bets far more than the friends (folds 0.52 against 0.79, n 19).
  New knobs (bots.js, null in v18r, which plays bit-identically):
  - `riverAns` {a, bb, mw, mwBB, w}: hero's first river bet is answered with sigmoid((hp - T) / w), T = a + bb l +
    (multiway at the bet: mw + mwBB l), l = ln(bet in bb / 8), hp the hand's share of all hands it beats on the board.
    Hero's river raises keep heroRiverAbs. Fitted by maximum likelihood on the friends' 136 answers since 21 Nov (calls
    at the caller's shown strength, every river caller shows; folds against the strength the bots hold in the same spot,
    from BOT_DUMP; raises left out), the form chosen by time-blocked cross-validation (held-out log-likelihood over 8
    blocks: v18r's form refitted -164.2, this -86.0). Group a 0.473, bb 0.089, mw 0.071, mwBB 0.113, w 0.121; each
    regular's own a shrunk to it (sd 0.03; wider loses out of sample: the regulars' own levels don't beat the group's
    yet). On the 121 answers before 21 Nov, never fitted: v18r's rule -129.2, this -77.5.
  - `turnCut` {hu: [3], mw: [3]}: a shift on the continue cut answering hero's first turn bet, by heads-up / multiway and
    size (<45%, 45-85%, 85%+), each cell's target shrunk by 10 answers to the bots' own rate, then each regular's own.
  table-check.js has rows for hero's river answers by his equity (`A hero river ... by hero eq`) and for the strength of
  the players who call his river bets (`D callers of hero's river bet`) since v19r.
  Table check against the hands since 21 Nov (`--stack-mix real`, fresh seeds, the v18r sizes; both on the new rows):
  rows off v18r -> v19r heads-up 11 -> 10, 3-handed 35 -> 29, 4-handed 37 -> 35, 5+ handed 41 -> 41, pooled
  (`--match-seats`) 42 -> 29 (20+ real answers 32 -> 22); live budget pooled 22 -> 16. Pooled, real / v18r / v19r:
  heads-up callers of hero's river bets under 0.45 0.167 / 0.073 / 0.151, multiway callers at 0.7+ 0.167 / 0.606 / 0.319,
  heads-up folds to his river bets with 0.85+ equity 0.538 / 0.575 / 0.474, multiway folds to his 85%+ turn bets 0.789 /
  0.524 / 0.860. Still short: heads-up folds to 25bb+ river bets (0.611 against 0.480 / 0.455 live, z -1.5), and the TD
  of his river bets (-6.6 ± 2.3 at the table, -2.6 against the bots). So these bots pay value bets a little more than the
  friends, most at 25bb+: a change that reads more folds to value bets isn't flattered by them.
  v19r with `--stack-mix real` is the main check from 10 Dec night (late); v18r is the second look. Files:
  /mnt/project-files/patio-solver/sims/2026-12-10-v19r/ (RESULTS.md, tc/, live/, tc19/), scripts/2026-12-10-research/v19/.
* Session drift, v19r-drift (14 Dec; `BOTPROFILES=test/sim/profiles-v19r-drift.json`, played with `--session N`):
  v19r whose regulars change their preflop style from session to session as the friends do. `--session N` makes the
  table play sessions of N hands (the warm-up included): every tracker's clock runs a minute a hand with two hours
  between sessions, so a read that looks at session breaks (PF_RECENT since v1.8.77) sees them, and a bot whose profile
  carries `drift` { r, f, rho } draws log-odds offsets uR (sd r) and uF (sd f, correlation rho) each session from its
  seat's seed (the same in every variant; exploiters.js `driftBot`). They go on as the home bot's `pfU` (bots.js):
  raising (the open and small-blind raise cuts, the re-raise share) x e^uR in odds, folding (1 - the play cut first in,
  1 - the continuing share facing a raise, after every fitted shift) x e^uF. After the flop it plays as v19r. Without
  `--session` the profiles play exactly as v19r.
  - The friends (all logs to 14 Dec, scripts/2026-12-14-drift/ drift.js: each friend's every preflop chance in time order
    against the read from earlier hands, one MLE offset a session of 20+ chances, the spread beyond sampling by
    DerSimonian-Laird): people with 5+ sessions raise 0.395 and fold 0.273 between sessions; Mark (f1) 0.42 / 0.32 over 36
    sessions. One session says almost nothing about the next (lag-1 correlation about 0), the first half of a session
    predicts the second (slope 0.35 on raising, 0.76 on folding), and the two offsets move against each other (about
    -0.5). Each bot's `seen` [r, f] is its regular's spread shrunk to the group's by 10 sessions (mkprofiles.js).
  - Calibration (dcheck2.js: bot-only hands watched by a tracker wired as hero's, offsets measured as drift.js measures
    the friends, 150 sessions of 60 hands): the tracker measures less than the bot draws (raise 0.73-0.87, fold 0.39-0.78),
    so the drawn r and f are `seen` x 1.3 and x 1.6. Measured then, against `seen`: 4-handed raise 0.45 / 0.29 / 0.54
    (0.41 / 0.27 / 0.53), fold 0.34 / 0.33 / 0.43 (0.31 / 0.29 / 0.35); 3-handed raise 0.41 / 0.29, fold 0.30 / 0.23;
    heads-up f1 raise 0.42 (0.41), fold 0.22 (0.31). The plain v19r bots measure 0.00.
  - `--fork-check` with `--session` proves the copies (3-handed, 120 deals: 336 of 336, bad 0).
* Limpers' re-raises (23 Dec, `--bot-params '{"limpRR":[0.21,0.25]}'`; off by default and then bit-identical): after limping, the v19r
  bots re-raised hero's raise 0.10 of the time and each other's 0.066, the friends 0.020 and 0.034 (4-handed, all logs to 15 Dec).
  `limpRR` multiplies the re-raise share of a bot that limped and faces the first raise [hero's, another bot's]; the rest calls. With
  it 0.023 and 0.024. Table check 4-handed: rows off 29 of 373 without, 33 of 352 with it; the two limp rows go from z 2.9 / 1.9 to
  1.9 / -0.6 and nothing else breaks. Use it for any change to preflop play. Still off there: the bots call hero's opens of 2.5bb or
  less too often (fold 0.108 against 0.271) and fold less than the friends to his 3.5-5bb opens (0.565 against 0.679), and limpers
  fold 0.36 to his raises where the friends fold 0.28.
* Raises over a limp (23 Dec, `--bot-params '{"overLimp":{"odds":{"3":0.65,"5":1.3},"size":0.8}}'`; off by default and then
  bit-identical): with a limper in and nobody raised yet, a bot's raise share x `odds[players]` in odds (5 for five or more) and
  its raise-to x `size`. First answers over limps in all logs to 15 Dec: the friends raise 0.167 / 0.177 / 0.273 at 3 / 4 / 5+
  players (n 544 / 819 / 977) to a median 4bb (quartiles 3 / 4 / 5). The v19r bots by their own policy over one limp (small / big
  blind, and before them the later seats; seats drawn by seatWeight): 0.246 / 0.233 at 3, 0.182 / 0.175 / 0.160 at 4, 0.236 / 0.226
  / 0.206 at 5, to 5bb (quartiles 4 / 5 / 6). With it 0.179 / 0.169, unchanged, 0.281 / 0.271 / 0.248, to 4bb (quartiles 3 / 4 /
  5). Use it with `limpRR` for anything that makes hero limp more or raise over limps less, and since v1.9.3, where the advice open-limps
  itself, for every run with three or more players. Measure shares like this from the
  policy itself (all 1,326 hands), not from a short run: a block seats two to four regulars, so 300 deals said 0.31 at 3 players.
* Folds to hero's first raise at two-player tables (23 Dec, `--bot-params '{"huFold":[-2.44,-1.39,0.78]}'`; off by default and
  then bit-identical): at a table of two, facing hero's first raise with chips behind, a bot folds sigmoid(x + slope x
  ln(raise-to / 4bb)), x the first number over its own limp and the second against an open. The numbers are the friends' own
  453 answers since 30 Nov (raises to 8bb): over a limp to 4bb they fold 0.08, an open to 4bb 0.20. The v19r bots fold 0.23 /
  0.37 / 0.47 / 0.68 over a limp at 4 / 6 / 7.5 / 11bb, and to opens 0.44 at 3bb but only 0.13 at 8-10bb. With it 0.08 / 0.11 /
  0.13 / 0.16 and 0.13-0.34 (2.5 to 9bb). Use it for anything that changes first raises at two-player tables. Beyond 8bb with chips behind
  the friends have answered five raises, so a test of bigger sizes needs a second bot set with a steeper slope as well.
  Corrected on 24 Dec: `huFold`'s share is of all hands, and a bot that limped holds none of the worst third, so its 0.08 at 4bb came out as 0.001 to 0.05 of the limps. For folds after
  limping use `huLimp`.
* Folds after limping at two-player tables (24 Dec, `--bot-params '{"huLimp":[-2.94,1.7]}'`; off by default and then bit-identical): facing hero's first raise over its own limp
  with chips behind, the bot keeps the best sigmoid(-(x + slope x ln(raise-to / 4bb))) of the hands it limps, exact over all hands. Plain v19r bots fold 0.36 / 0.60 / 0.80 to 4 / 8 / 10bb.
  The friends since 30 Nov at 4bb: Tada 0.04 of 114, Mark 0 of 21 (0.11 of 98 over all logs), the others 0.39 of 31. `[-2.94, 1.7]` folds 0.05 / 0.10 / 0.15 / 0.20 to 4 / 6 / 8 / 10bb (Tada, Mark),
  `[-2.94, 2.53]` 0.05 / 0.13 / 0.23 / 0.35 (a Tada who folds more to big ones), `[-0.45, 2.07]` 0.39 / 0.60 / 0.73 / 0.81 (everybody else).
* Two-player tables, whose bots (24 Dec): 65% of Marwin's newest hands are at a table of two, 490 of 572 since 30 Nov against Tada and 70 against Mark, and the usual v19r regulars play those
  unlike either (flop folds to hero's first bet 0.41 against Tada's 0.20). For anything decided there use `home:tada` of `profiles-v19r-tada.json` with the settings in
  sims/2026-12-24-limpsim/bot-tada.json, and `home:f1` of v19r with bot-mark.json: every row compared (first in, folds by street, bets after hero's check, Tada's leads) is within 2 SE of
  the real one on 320 to 480 bot hands. `--tada tada`, `--mark f1` tag them. Known gap: after a turn that was checked through the Tada bot folds 0.38 to hero's river bet, he 0.20 (30).
* Openers facing hero's re-raise (25 Dec, `--bot-params '{"openRR":{"hu":[a,b,r],"mw":[a,b,r]}}'`; off by default and then bit-identical): the bot raised first, hero re-raised and nobody else is
  left. It folds the weakest sigmoid(a + b x ln(raise-to / 15bb)) of the hands it opens there and raises again with the best r of them, exact over all hands (`hu` a table of two, `mw` bigger ones). At tables of
  two the friends folded 0 of 14 and raised again 3, at bigger ones 0.10 and 0.08 of 48; without it the two-player bots fold 0.83 (Tada's) and 0.15 (Mark's). The settings used, for Mark's, Tada's and the others'
  bots: sims/2026-12-25-reraisesim/bot-*.json.
  `raiseSz` and `reRaise` cut a bot's raises of hero's bets after the flop: Tada's own two-player bot raised them 0.12 of the time where he does 0.04 to 0.06 (sims/2026-12-25-opensim/bot-own.json).
* Folds after a small open (25 Dec, `--bot-params '{"openFold":{"to":5,"d":0.27}}'`; off by default and then bit-identical): at a table of two, in the pots hero opened first in to under `to` big blinds and the bot just called,
  its folds to hero's bets after the flop move by `d` in log-odds, taken from its calls. Without it Tada's bot folds 0.39 there, he 0.43 (44 bets); 0.27 makes it 0.43 on those 44.
* Limpers facing a raise to 8-12bb (23 Dec, `--bot-params '{"limpBig":12}'`; off by default and then bit-identical): after limping,
  a bot answers the first raise with less than 12bb to call as it answers one of 5.5 to 8bb, not by the rule for big raises that
  starts at 8bb. Without it (`limpRR` and `overLimp` on) limpers fold 0.48 / 0.49 / 0.45 to a raise to 8bb at 3 / 4 / 5 players and
  0.59 / 0.57 / 0.62 to one of 9bb; with it 0.53 / 0.53 / 0.48 at 9bb, 0.56 / 0.56 / 0.51 at 10bb and 0.61 / 0.61 / 0.56 at 12bb. The
  friends who limped at tables of three or more fold 0.47 to hero's raises to 7-9bb (n 43), 0.53 to anyone's to 8-12bb (47) and
  0.93 to 12-20bb (15). Use it for anything that raises over limps to more than 8bb, in both arms. `[12, 0.05]`: the same with
  0.05 more of all hands staying in from a raise to 7bb on (limpers fold about 0.07 less there: 0.48 / 0.49 / 0.44 at 10bb), the
  check of how much a result leans on those few answers.
* Chip habit bots, v17r-chip (10 Dec, MW_BET_SLOPE.chip; profiles in /mnt/project-files/patio-solver/sims/
  2026-12-10-mwchip/profiles-v17r-chip.json, not in this repo): v17r whose first answers to hero's flop and turn bets
  into 2+ players also depend on the bet in big blinds (`cutFirstKC` { '2' | '3': [size bucket][under 8, 8-25, 25+ bb] },
  on top of `cutFirstK`). Fitted with `fit-v14.js --first-kc --real <logs> --dump n:file ...` on BOT_DUMP dumps of plain
  v17r bots (every log to 10 Dec, each cell shrunk 10 answers toward the bots' own share), with cutFirstK refitted in the
  same pass. First answers to 85%+ bets into 3+ players by chips: plain v17r 0.63 / 0.70 / 0.78, these bots 0.69 / 0.88 /
  0.94, the friends 0.64 / 0.91 / 1.00 (14 / 11 / 6). Files: sims/2026-12-10-mwchip/ (CHUNKS.md, RESULTS.md),
  scripts/2026-12-10-mwchip/dumps/.
* Mark bot, v16r-mark (9 Dec, Mark mode; `BOTPROFILES=test/sim/profiles-v16r-mark.json`, `--bots home:mark` or
  `home:mark,friends`, with `--mark mark`): v16r without f4 (the regular fitted on all of Mark's hands) plus `mark`,
  fitted on Mark's own hands since 21 Nov only (his game changed then: analysis/2026-12-08-mark.md), every account of
  his one player (`MARKP` in the merged log; scripts/2026-12-09-markmode/markhands.js, from the read links). Mark mode's
  parts are judged on it.
  1. `calibrate.js markall.json --only MARKP --from 2026-11-21T00:00:00Z --players 3 --hands 12000 --rounds 18
     --fit-raised --fit-husize --fit-betw --fit-pot --fixed <v16r's group shifts>`: his base parameters (1,565 hands,
     VPIP 70 / PFR 25). `--only` fits one player, `--from` drops older hands; nested `--fixed` params are kept as given.
  2. `fit-v14.js --mark --real markall.json --who MARKP --from 2026-11-21T00:00:00Z --tag mark --profile mark --dump
     n:<BOT_DUMP>:<entries> ... --base <profiles> --out <profiles>`: per-cell shifts on his hands alone (shrunk by 10
     answers toward the bot, cells with 8+ of his answers), each pass on default-budget dumps of the bots with the shifts
     so far (fold-cal.js, 800 / 500 / 400 / 300 hands at 2 / 3 / 4 / 5 handed, Mark in seat 1, tables weighted to his
     mix). Cells: answers to Marwin's flop and turn bets and to everyone else's first bets by size, heads-up or
     multiway (`cutShift`); to Marwin's river bets by bet size in big blinds, under 8 / 8-25 / 25bb+ (`riverAbsBB`, moves
     heroRiverAbs); to Marwin's first preflop raise (`pfContShift`, `heroRR`); to Marwin's raises after the flop when he
     had bet or called (`heroRaiseCut` [flop, turn, river]; the abs rule is skipped there); and his bets when nobody has
     bet yet, first to act / checked to by Marwin / checked to by someone else, heads-up or multiway, by street
     (`openShift`, log-odds on the bet rate). Three passes, then `sizeSt` [0.5, 0.45, 0.55]: he bets bigger than the base
     bot on the flop and turn.
  `--diag` decision records end with what a Mark mode part did on that decision (the result's `markMode.used`, e.g.
  `{"checkedTo":{"rate":0.31,"read":0.44,"n":63}}`), only where a part shaped the advice (9 Dec, part 2).
  Parts 1 to 3 are on by default since v1.8.61, so an A/B of one part names it in both arms (the part's run then was B
  `{"markMode":{"checkedTo":true}}` against main; now the arm without it is `{"markMode":{"checkedTo":false}}`), and a
  new part is run with the others as they are in main.
  Knobs (bots.js, off by default and bit-identical off): `tag` (names the bot's BOT_DUMP lines; the open and raised
  lines are written only for a tagged bot), `openShift`, `riverAbsBB`, `sizeTellSt` (a bet-size tell by street),
  `heroRaiseCut`, `bigWeak` (Mark bot 2, below). game.js's bot view gains `actedNow` (actions so far on the street). run.js and fold-cal.js `--mark ID`:
  ID's seats carry the Mark tag in hero's reads (`db.profiles.mark`, with a tag time of 1: before 9 Dec it was 0, which
  the tracker reads as untagged, so no Mark mode part reached the solver in the simulator) and ID stays out of the
  friends' rotation. table-check.js `--who NAME --who-sim SEAT --from ISO` checks one player's rows (Mark in seat 1 is
  `Ann`).
  Table check on default-budget dumps of the final bot (seeds 13202-13205, 6,200 simulated hands against his 1,424
  logged since 21 Nov; scripts/2026-12-09-markmode/bot/tc4.txt): his answers to Marwin's heads-up river bets by bet size
  in big blinds folded 0.42 / 0.40 / 0.67 (under 8 / 8-25 / 25bb+, n 24 / 15 / 18), the bot 0.44 / 0.47 / 0.72; by
  share of the pot every row within 1.5 SE; his bets when checked to, every H row within 1.3 SE. Rows still off by 2 SE
  or more (36): answers to other players' preflop opens (folds to 2.5-3.5bb opens 0.44, the bot 0.17; 3-bets of
  3.5-5bb opens 0.03 against 0.13), the shape of his bet sizes (his turn bets are 45-85% of the pot 0.51-0.67 of the
  time, the bot spreads them wider), his shown strength in big pots (0.80 of the read's range at 50bb+, the bot 0.68,
  as for every bot set), the TD and result rows (hero 3.9 bb a hand simulated against 0.84 at the table).
  The old Mark bot on the same hands (v16r's f4, seeds 13202-13205, bot/tcv.txt): 54 rows off. It folds 0.36 to
  Marwin's 25bb+ river bets (Mark 0.67, the new bot 0.72) and bets first to act heads-up 0.11 on the flop and 0.22 on
  the turn (Mark 0.53 and 0.53, the new bot 0.51 and 0.49).
* Mark bot 2, v16r-mark2 (9 Dec, Mark mode part 3; `BOTPROFILES=test/sim/profiles-v16r-mark2.json`, same `--bots` and
  `--mark mark`): the Mark bot with his big river bets. His river first bets with 15bb or more of his chips in were weak
  hands (beating under 0.4 of all hands) 2 times in 74 at a showdown where his read says 0.16. The first Mark bot's
  river bets barely depend on strength (`betw` 0.3): 20% of its 15bb+ river bets facing hero are weak hands (n 100, its
  read 0.17; 0.15 of those it showed), and its shown river bets of 15bb+ sit at 0.64 of all hands where his sit at 0.76
  (table check row D, z -2.7). Two changes, on the `mark` profile only:
  1. `bigWeak` { put 15, cut 0.4, mult [1, 1, 0.2] } (bots.js, off by default and bit-identical off): a first bet on
     that street that brings the bot's chips in the hand to `put` big blinds or more is made `mult` times as often with
     a hand that beats under `cut` of all hands; the rest of those bets become checks.
  2. `openShift.first.hu` river 0.036 -> 0.226, so that it still bets the river first to act as often as before (the
     thinned bets took that row from 0.417 to 0.372; Mark 0.459).
  Measured (run.js with RIVERDUMP, heads-up, 1,200 warm-up hands, 800 deals, default budget;
  scripts/2026-12-09-markmode/p3/p3botweak.js): its 15bb+ river first bets facing hero are weak hands 0.030 of the time
  (n 67) where its read says 0.143 (z -2.8), and 0.047 of those it had shown (31 shows behind a decision). Table check on default-budget dumps (seeds
  13202-13205 as for the first bot, 6,200 hands; scripts/2026-12-09-markmode/p3/bot/tc-m2b.txt): 33 rows off by 2 SE
  or more against 36. Shown strength of its river bets of 15bb+ 0.73 (Mark 0.76 ± 0.04; the first bot 0.64), hero's
  river calls against their EV -1.0 ± 4.8bb (against Mark -5.2 ± 3.5; the first bot +9.6 ± 4.7), river bets first to
  act heads-up 0.390 (Mark 0.459 ± 0.040, z -1.5). Rows it moves the wrong way: its river bets are small (under 45% of
  the pot) 0.27 of the time against his 0.17 (z 2.4; the first bot 0.25, z 1.8). The first Mark bot stays as it is:
  parts 1 and 2 were judged on it.
* Tada bot, v19r-tada (15 Dec, Tada mode; `BOTPROFILES=test/sim/profiles-v19r-tada.json --players 2 --bots home:tada
  --tada tada`): one bot fitted on Tada's 228 heads-up hands (14-15 Dec), v19r's regulars unchanged around it (f5 is his
  seat at 3-5 handed tables, fitted on his multiway hands). His game is two games by who acts first: he bets first to act
  0.73 / 0.81 / 0.69 (flop / turn / river) and after hero's check 0.35 / 0.06 / 0.55; he folds to hero's first bet before
  he has acted 0.14 / 0.06 / 0.37 and after checking first 0.56 / - / 0.83. On the home bot (`openShift`, `cutShift` and
  the rest fitted with fit-v14.js --mark on his hands, tag `tada`), with three knobs (bots.js, off by default and
  bit-identical off):
  1. `ckCut` [flop, turn, river] (and `riverAnsBB`): facing hero's first bet heads-up after the bot checked first, the
     continue cut moves by this in place of cutShift.hero.hu, so the two seats' folds can differ as his do.
  2. `clsOpen` { first | hero: [[strong, med, draw, air] by street] }: checked to heads-up, first to act or after hero's
     check, the log-odds of betting move by the hand's class (beats 0.7+ of all hands on the board, 0.4-0.7, under 0.4
     with a draw, the rest), after openShift. A level shift moves every hand alike, so the bot checked 17% of its strong
     flops first to act and led 71% of its air, where he led 29 of 30 strong hands, 10 of 10 draws and 5 of 15 air
     (shown cards); after hero's river check he bets strong hands and air and checks medium ones (7 / 1 / 7 of 15).
     Fitted in three passes (scripts/2026-12-15-tadamode/bot/fitcls.js: his rate per class over the bot's, both on hands
     whose cards end up known, shrunk to the bot's by 6), then the level kept on his rates.
  3. `pfRank` {conn 0.2, low 0.15, from 0.25}: hands below the top quarter by pfPct are ranked again with a bonus for
     ranks 1-2 apart and for both cards 8 or lower. His shown hands after the flop hold more low connectors than a 77%
     range by equity (ranks 1-2 apart 0.34 against the bot's 0.26, both 8 or lower 0.26 against 0.17, a ten or higher
     0.68 against 0.75, n 125), so the hands he folds are high-card offsuit junk, and his flop ranges hold more draws.
  Table check (fold-cal.js heads-up, 1,200 deals with `SIM_CARDS=1`, which puts the bots' cards on its entries; seed
  15109; scripts/2026-12-15-tadamode/tadacheck.js, bot/tadastr.js, bot/errrows.js, bot/eqrows.js):
  - Actions, 23 rows: all within 2 SE but one that is not a miss (big-blind raises over hero's limp 0.049 against 0 of
    20; 0 of 20 has a 37% chance at 0.049). Bets first to act 0.68 / 0.79 / 0.71, after hero's check 0.46 / 0.06 / 0.60;
    folds before acting 0.14 / 0.10 / 0.37, after checking 0.62 / 0.21 / 0.78; button limp / raise / fold 0.67 / 0.11 /
    0.22 (his 0.65 / 0.12 / 0.23).
  - Strength by line (his shown cards against the bot's cards where it did not fold later, the same selection), 56 rows
    with 8+ of his hands known: 3 outside 2 SE (11 before clsOpen and pfRank). The bot's flop calls before acting are too
    strong and hold too few draws (strong 0.34 against his 0.17, draws 0.08 against 0.25, n 36 known), and so its turn
    check-backs after hero's check are too strong (strong 0.39 against 0.14, n 29). A change whose value rests on how
    strong his flop callers are is judged on this bot with that in mind: weak hero bets lose more here than against him.
  - The solver's errors about it, as about him (plan section 3): it reads his fold before acting at 0.28 / 0.24 (flop /
    turn) where the bot folds 0.14 / 0.10 (at the table 0.34 / 0.27 against 0.14 / 0.06), after checking 0.39 where it
    folds 0.62 (0.45-0.49 against 0.56); hero's equity facing his flop bet read 0.473, real 0.425, and where hero calls
    0.416 against 0.372 (TRUTHDUMP run, 400 deals; at the table 0.43 / 0.35 and 0.40 / 0.25); facing hero's checks in
    position his checking range is weaker than read (hero's share +0.07 / +0.15 / +0.20 over the read by street). The
    same direction everywhere, about half to two thirds of the table's size, with the read learned over a 300-hand
    warm-up rather than his real one.
* `solver` (or `solver@REF` for src/ of a git ref): the solver itself in a bot seat, with its own tracker that
  watches the table from that seat (its own hole cards, reads on everyone including hero), like a friend running
  the same overlay. Mix with friends as a comma list, e.g. `--bots solver,home:f4,home:f2`. Use it to check that
  a change does not only exploit the bots. It costs a solve per decision in every solver seat, and its decisions
  get no luck correction (its strategy isn't known in closed form), so expect more noise. Each A/B variant plays
  against its own copy, since the copies learn from hero's play. With solver opponents the warm-up puts the solver
  (variant A's code) in hero's seat too, so the copies' reads of hero come from solver-like play; with a simple
  player there instead, self-play came out about +70 bb/100 for hero, because the copies read hero wrong.
* `xp:<preset>[@<base>]` (red team, 3 Nov): an exploiter seat, a friend bot (`home:pool` unless `@<base>` names
  another) with one tendency pushed hard (test/sim/exploiters.js `PRESETS`): `leadbluff`, `bigvalue`, `xraise`, `trap`,
  `jam`, `overcall`, `vraise`, `riverover` (4 Nov: checked to on the river, bets 3, 5 or 10x pot with strong hands
  half the time and air 5% of the time, like the friends' shown river overbets; the friend bots never bet over 2x),
  `riverbluff` (the same sizes with air 30% of the time), `riverxb` (6 Nov: after hero checks the river, hands at a
  made-hand percentile of 0.6+ bet 85% of the time, 0.4-0.6 check, under 0.4 bet 5%, like the friends' shown bets and
  check-backs after Marwin's checks; the plain v12r bots' bets there are 15-20% hands under 0.4, the preset's 5-7%),
  `riverxbluff` (the same with hands under 0.4 betting 35%, a third of the bets),
  `none` (the plain base, for comparisons), the older
  exploit.js presets, and
  `switch<period>` (loose and tight in turns, every `period` hands, default 100: VPIP, PFR, 3-bets, bluffs, calls and
  raises all move), `switchbet<period>` (24 Nov: only the betting when nobody has bet yet after the flop moves, as
  the friends' drift does; heads-up, over evenly spread hand strengths, it opens 0.44 / 0.47 / 0.68 of flops / turns /
  rivers in the loose part and 0.20 / 0.25 / 0.46 in the tight part, the pool base 0.30 / 0.34 / 0.54; `switch` bets
  the same). Seat it with the block's friend
  lineup: `--bots xp:trap,friends`. `--seat-stacks 20,150,...` sets the bots' stacks in big blinds. To see what an
  exploiter costs hero, run `xp:none,friends` on the same seed and pair the two A variants with
  `ANY_BOTS=1 node test/sim/diff.js none.json:A xp.json:A`; to see whether a read assumption is what it beats, run the
  A/B with that assumption turned off. `node test/sim/xp-check.js <preset>` prints the actions a preset changes.
  Solver options for these runs only: `_forget {id, every}` deletes one seat's read every `every` hands (a friend back
  on an unlinked account), `_decay` sets the tracker's per-hand decay.
* `typical`, `station`, `maniac`, `mixed`: the old simulators' bots (same decisions), for continuity.

River EV check (4 Nov): env `RIVERDUMP=<file>` on run.js appends one JSON line per heads-up river decision of hero's
facing a bet (solver input, options and EVs, every seat's hole cards, the hand's log and hero's net), and
`node test/sim/river-check.js <file> [variant]` compares the solver's call and raise EVs with what the bots' real
hands made of them: calls have an exact value once the bettor's cards are known, so the paired gap (what the raise
brought - what a call would have) - (raise EV - call EV) shows whether raise EVs are too high against calling, apart
from how good hero's hand is.
* `--agent baseline`: the old simple solid regular, as a yardstick.

Stacks default to 150bb with friend bots (like the real lobby) and 100bb otherwise; big blind 2 chips.

## Tuning sweeps

`--a-patch` / `--b-patch` change solver settings that are constants in `src/engine.js`, by exact text edits to a copy
of it (`knobs.js`, written to `test/out/tune/<hash>/src`), so a sweep needs no change to the engine until a setting
wins. Knobs: `exploit` (scales the read's weight against balanced play), `robust` (weight of the worst opponent
variant, 0.35), `betSizes` (flop/turn bet menu, x pot), `raiseSizes` / `preRaiseSizes`, `riverSizes` (river solver,
at most 3), `shovePre` ([bb, x pot] below which all-in is offered preflop), `shovePost`, `cred` (hero's-story fold
shift, x), `raiseEq` (the lookahead's raise threshold). An edit that no longer matches the engine throws, and the
selftest checks every knob, so a knob can't silently test nothing after the engine changes. Solver inputs that are
already options (iterations, solvers on or off) go in `--a-opts` / an arm's `opts`.

`tune.js` runs arms (`{ name: { patch, opts } }`, the first is the baseline; inline JSON or a file) as separate
single-variant runs tagged `tune-<set>-<arm>`, all to 400 deals, then all to the next stage, and so on
(`--stages 400,1200,2400`; resumable like any tagged run, and a stage can be raised later without replaying). After
each stage it prints every arm's paired difference from the baseline and writes `test/out/tune-<set>.json`;
`--prune Z` stops arms more than Z standard errors behind. `--report` prints the table from what's saved. Picking the
best of many noisy arms overstates it (winner's curse): confirm a winner on fresh deals (`--seed`) before trusting
its number.

## Checking the bots

`validate.js` plays the calibrated bots against each other (4-handed with the hero bot, as in calibration) and
compares every stat `profile.js` measures with the real logs, per friend, in units of the real number's sampling
error (z), fitted and unfitted stats alike. RMS z near 1 and about 5% beyond 2 SE is as good as the logs can tell.
For a held-out check, fit on half the hands and validate on the other half (`calibrate.js even.json --out p.json
--names n.json`, then `validate.js odd.json --profiles p.json --names n.json`); "per-friend bots vs the pooled bot" is
the log-likelihood gain per observation of each friend's own bot over the average friend's on hands it never saw.
`--sizes` prints the spread of open, re-raise, raise and bet sizes, real vs bots.

Hero's reads against the bots' real cards: `TRUTHDUMP=<file> node test/sim/run.js ...` writes one JSON line for every hero
decision after the flop (both arms, `v` A or B): the spot, every option's EV with the solver's `foldP`, the Monte Carlo's
scenarios, every seat's real cards, the board, the hand's log and what hero won (`net`). The file is appended, so a
chunk resumed after a restart can hold a few lines twice (count identical lines once). `node test/sim/truth.js <file>
[A|B]` puts the equity the solver read next to hero's real share (exact on the river, every card to come before it);
`node test/sim/truth-answers.js <file> [A|B]` puts the fold predicted at hero's size and his equity when called next to
what the bot did and its real hand. With all cards known there is no showdown selection, so in any group of decisions
picked by what hero knew the two should agree. On 10-11 Dec (riverValue) they showed the read under-reading folds to
hero's river value bets while the callers were stronger than read (sims/2026-12-10-rivervalue-v19r/ rivresp.js).

## Budgets: play what Marwin plays (`--budget live`)

By default the solver plays with a cheap budget (3,000 Monte Carlo iterations, river solver 120 iterations, no
turn solver). That is not the advice Marwin plays. He plays on the computer (the extension), whose full solve
(`extension/offscreen.js`: 24x the Monte Carlo, the turn solver on for 1-1.5 s per worker, river solver 16x,
preflop solver 4x) lands before he acts on nearly every decision since #51-#53. (In the logs he acts in a median
2.4 s.)
The phone, and the computer's quick read, use 24,000 Monte Carlo iterations (16,000 against 3+ opponents) and
the engine's solver defaults.

| `--budget` | Monte Carlo | Turn solver | River / preflop solver | Same action as the full solve (292 logged decisions) |
|---|---|---|---|---|
| none (default) | 3,000 | off | 120 / 300 | flop 53% heads-up, 79% multiway; turn 36-42%; preflop and river 98-100% |
| `phone` | 24,000 / 16,000 | off | 250 / 300 | flop 87% / 95%; turn 36-42%; preflop and river 98-100% |
| `live` | 24,000 / 16,000 | 100 iterations | 250 / 300 | flop 87% / 95%; turn 100% (44 of 44); preflop and river 98-100% |

The full solve's bigger preflop and river budgets changed no decisions (measured with preflop at 4,800 iterations,
before #53 cut it to 1,200 with the same picks), and 100 turn-solver iterations pick what the full solve's
averaged workers pick (8 workers at 100 iterations each, about what 1-1.5 s gives on a fast computer). With the default budget the simulator mostly measures a weaker
player on the flop and a different one on the turn. Confirm a change with `--budget live` before trusting it.
It costs about 6x the default's time per decision (781 ms against 133 ms; `phone` 348 ms), mostly the turn solves.
`--iters` and `--river-iters` override the budget's numbers, and `--a-opts` / `--b-opts` go on top. Runs without
`--budget` keep their old results and block keys.

How far apart the budgets play (4-handed friends, 150bb, 1,000 deals, seed 61, main after #53; the two runs paired
with `diff.js`):

| Budget | bb/100 (AIVAT) | Paired with the default |
|---|---|---|
| default | 216.7 ± 30.1 | |
| `phone` (`--budget live --a-opts '{"turnSolver":false}'`) | 269.0 ± 31.6 | +52 ± 20 |
| `live` | 262.7 ± 27.7 | +46 ± 21 |

So the default plays well below what Marwin plays (an earlier run on an older main had 3,000 against 24,000
Monte Carlo iterations at -4.8 ± 21; pooled about +25 ± 15), and the turn solver at the real budget is
-6.3 ± 21.1 against the same budget without it (on the default budget it measured about +12 ± 15 pooled).

## Speed

All cores by default (`--workers`). Results depend only on `--seed` and `--block`, not on the number of workers.
With the WebAssembly kernels the solver costs ~50-150 ms per decision at sim settings (`--iters 3000`,
`--river-iters 120`, preflop solver at its phone default; the preflop solver is most of it). On 4 cores a paired
A/B of 2,000 deals takes about 18 minutes 4-handed (16,000 hands) and 7 minutes heads-up. With `--tag name`, every finished block is appended to `test/out/sim-name.blocks.jsonl`; starting the same
command again (same settings, solver commit and profiles) skips those blocks, so a run cut off by a container
restart loses at most one block per worker. The old flags PF=0, PFIT=n, TURN=1, TURNIT=n work as environment variables (they apply to both variants;
`--a-opts`/`--b-opts` override).
