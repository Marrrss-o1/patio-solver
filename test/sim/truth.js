// Calibration of hero's equity against the bots' real hands (run.js with TRUTHDUMP=<file>). For every hero decision
// after the flop: the equity the solver read (against the opponents' ranges) next to hero's real share of the pot
// against the live opponents' real hands (exact on the river, every river card on the turn, every turn and river on the
// flop). In the simulator every hand is known, so there is no showdown selection: if the reads' ranges are right, the
// two agree on average in every group of decisions picked by what hero knew.
// Usage: node test/sim/truth.js <dump.ndjson> [variant]
'use strict';
const fs = require('fs');
const E = require('../../src/engine.js');
const [file, vname] = process.argv.slice(2);
const rows = [];
for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l) continue; const x = JSON.parse(l); if (vname && x.v !== vname) continue; rows.push(x); }

const buf = new Int32Array(7);
function scoreOf(h, board) { buf[0] = h[0]; buf[1] = h[1]; for (let i = 0; i < 5; i++) buf[2 + i] = board[i]; return E.evaluate(buf, 7); }
// hero's share of a showdown against every live opponent on a full board
function shareOn(hero, opps, board) {
  const h = scoreOf(hero, board); let best = h; const os = opps.map((o) => scoreOf(o, board));
  for (const s of os) if (s > best) best = s;
  if (h < best) return 0;
  return 1 / (1 + os.filter((s) => s === best).length);
}
function trueShare(x) {
  const heroI = x.names.indexOf('Hero');
  const hero = x.hands[heroI];
  const opps = x.opps.map((o) => x.hands[x.names.indexOf(o.name)]);
  const used = new Set([...x.hands.flat(), ...x.board]);
  const rest = []; for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  const b = x.board.slice();
  if (b.length === 5) return shareOn(hero, opps, b);
  let s = 0, n = 0;
  if (b.length === 4) { for (const c of rest) { s += shareOn(hero, opps, b.concat([c])); n++; } return s / n; }
  for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) { s += shareOn(hero, opps, b.concat([rest[i], rest[j]])); n++; }
  return s / n;
}
for (const x of rows) x.tr = trueShare(x);

const kindOf = (x) => { const k = x.best ? x.best.kind : '?'; if (k === 'fold' || k === 'check' || k === 'call') return k; return x.toCall > 0 ? 'raise' : 'bet'; };
function line(name, xs) {
  xs = xs.filter((x) => x.eq != null);
  const n = xs.length; if (!n) return;
  const me = xs.reduce((a, x) => a + x.eq, 0) / n, mt = xs.reduce((a, x) => a + x.tr, 0) / n;
  const d = xs.map((x) => x.tr - x.eq), md = mt - me; const sd = Math.sqrt(d.reduce((a, v) => a + (v - md) ** 2, 0) / Math.max(1, n - 1));
  console.log(`${name.padEnd(40)} n ${String(n).padStart(5)}  read ${me.toFixed(3)}  real ${mt.toFixed(3)}  real - read ${(md >= 0 ? '+' : '') + md.toFixed(3)} ± ${(sd / Math.sqrt(n)).toFixed(3)}`);
}
const SN = { 3: 'flop', 4: 'turn', 5: 'river' };
console.log(`${rows.length} decisions after the flop`);
for (const st of [3, 4, 5]) {
  const S = rows.filter((x) => x.st === st);
  line(SN[st], S);
  for (const [gn, g] of [['heads-up', (x) => x.opps.length === 1], ['multiway', (x) => x.opps.length > 1]]) {
    const G = S.filter(g); line(`  ${gn}`, G);
    for (const [lo, hi] of [[0, 0.3], [0.3, 0.5], [0.5, 0.7], [0.7, 0.85], [0.85, 1.01]]) line(`    eq ${lo}-${hi}`, G.filter((x) => x.eq >= lo && x.eq < hi));
    for (const k of ['check', 'bet', 'call', 'raise', 'fold']) line(`    hero ${k}s`, G.filter((x) => kindOf(x) === k));
    line('    facing a bet', G.filter((x) => x.toCall > 0));
    line('    nothing to call', G.filter((x) => !(x.toCall > 0)));
  }
}
// heads-up by the opponent's line so far (their actions on each street, as the tracker passed them)
console.log('\nheads-up turn and river, by the opponent\'s line');
const lineKey = (x) => { const a = x.opps[0].actions || {}; return ['flop', 'turn', 'river'].map((s) => a[s] || '-').join(' / '); };
for (const st of [4, 5]) {
  const S = rows.filter((x) => x.st === st && x.opps.length === 1);
  const g = {}; for (const x of S) (g[lineKey(x)] = g[lineKey(x)] || []).push(x);
  for (const [k, xs] of Object.entries(g).sort((a, b) => b[1].length - a[1].length).slice(0, 14)) line(`  ${SN[st]} ${k}`, xs);
}
