// The option map's tables (run.js --oracle): where a fixed alternative beat the solver's pick against the bots' real
// play and cards.
//
//   node test/sim/oracle.js <sim-*.blocks.jsonl or folders...> [--min 40] [--by street,facing,opp,eq,ip] [--alt NAME]
//   --by takes any of street, facing, opp (heads-up or multiway), eq (hero's equity as read), ip, solver (which solver
//   decided), hand (the starting hand's group, as diff.js), pos (seats after the button), pot (in big blinds), who (the
//   bots still in), init (who made the last bet or raise of the street before: hero, someone else, nobody).
//
// Every sampled decision has the solver's top options, each with the EV the solver gave it and its luck-corrected result
// over the same K futures (run.js playBlockOracle). An alternative is named by a rule fixed before any result is seen:
//   runner   the solver's next-best option by its own EV
//   passive  a bet or raise -> the check or call; a call -> the fold
//   aggro    a check -> the smallest bet on the menu; a call -> the smallest raise; a fold -> the call
//   bigger   a bet or raise -> the next bigger size on the menu;  smaller: the next smaller one
// For each cell (street, facing a bet or not, heads-up or multiway, hero's equity as read, in or out of position) and
// alternative: n decisions, the alternative minus the pick in bb a decision (± SE clustered by hand; each decision's
// value is its average over the futures, paired), what the solver's EVs said that difference was, and the size of it in
// bb/100 hands (the sample scaled up by its rate). A positive, clear number is a leak with a size. It is a map of where
// to look: many cells are read at once, so a lead from it still needs its own test.
'use strict';
const fs = require('fs'), path = require('path');
const args = process.argv.slice(2), files = [], opt = { min: 40, by: 'street,facing,opp,eq', alt: null, top: 25 };
for (let i = 0; i < args.length; i++) { const a = args[i]; if (a.startsWith('--')) { opt[a.slice(2)] = args[++i]; } else files.push(a); }
opt.min = +opt.min; opt.top = +opt.top;
const list = [];
for (const f of files) {
  if (fs.statSync(f).isDirectory()) for (const g of fs.readdirSync(f)) { if (/\.blocks\.jsonl$/.test(g)) list.push(path.join(f, g)); }
  else list.push(f);
}
if (!list.length) { console.error('usage: node test/sim/oracle.js <sim-*.blocks.jsonl or folders...> [--min 40] [--by street,facing,opp,eq,ip,solver,hand,pos,pot,who,init] [--alt runner|passive|aggro|bigger|smaller]'); process.exit(1); }
const ST = (s) => (s >= 5 ? 'river' : s === 4 ? 'turn' : s === 3 ? 'flop' : 'pre');
const isBet = (k) => k === 'bet' || k === 'raise' || k === 'allin';
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
let hands = 0; const rows = [];
for (const f of list) {
  const byKey = {};
  for (const line of fs.readFileSync(f, 'utf8').split('\n')) { if (!line) continue; let r; try { r = JSON.parse(line); } catch (e) { continue; } if (r.oracle) (byKey[r.key] = byKey[r.key] || {})[r.block] = r; }
  const key = Object.keys(byKey).sort((a, b) => Object.keys(byKey[b]).length - Object.keys(byKey[a]).length)[0];
  if (!key) continue;
  for (const b of Object.values(byKey[key])) {
    hands += b.oracle.hands;
    const rt = b.oracle.rates || {};
    for (const r of b.oracle.rows) {
      // Rows written before each carried its weight: 1 / the rate of its street.
      if (!(r.w > 0)) { const x = r.st >= 5 ? rt.river : r.st === 4 ? rt.turn : r.st === 3 ? rt.flop : r.toCall > 1 && rt.raised != null ? rt.raised : rt.pre; r.w = x > 0 ? 1 / x : 1; }
      r.h = list.indexOf(f) + ':' + r.d + ':' + r.rot;   // the hand, for errors clustered by hand
      rows.push(r);
    }
  }
}
if (!rows.length) { console.log('no option-map rows in ' + list.length + ' file(s)'); process.exit(0); }
// The alternatives of a decision: { name: option index }.
function alts(r) {
  const p = r.opts[r.pick], out = {}, idx = r.opts.map((o, i) => i).filter((i) => i !== r.pick);
  if (!idx.length) return out;
  out.runner = idx.slice().sort((a, b) => r.opts[b].ev - r.opts[a].ev)[0];
  const find = (kind) => idx.find((i) => r.opts[i].kind === kind);
  const bets = idx.filter((i) => isBet(r.opts[i].kind)).sort((a, b) => r.opts[a].amt - r.opts[b].amt);
  if (isBet(p.kind)) {
    const pas = find(r.toCall > 0 ? 'call' : 'check'); if (pas != null) out.passive = pas;
    const up = bets.find((i) => r.opts[i].amt > p.amt), dn = bets.slice().reverse().find((i) => r.opts[i].amt < p.amt);
    if (up != null) out.bigger = up; if (dn != null) out.smaller = dn;
  } else if (p.kind === 'call') {
    const fo = find('fold'); if (fo != null) out.passive = fo;
    if (bets.length) out.aggro = bets[0];
  } else if (p.kind === 'check') { if (bets.length) out.aggro = bets[0]; }
  else if (p.kind === 'fold') { const c = find('call'); if (c != null) out.aggro = c; }
  return out;
}
const dims = String(opt.by).split(',').filter(Boolean);
const cellOf = (r) => dims.map((d) => (d === 'street' ? ST(r.st) : d === 'facing' ? (r.toCall > 0 ? 'facing' : 'open') : d === 'opp' ? (r.nOpp > 1 ? 'multi' : 'hu')
  : d === 'eq' ? (r.eq == null ? 'eq?' : r.eq < 0.3 ? 'eq<.3' : r.eq < 0.5 ? 'eq.3-.5' : r.eq < 0.7 ? 'eq.5-.7' : 'eq.7+') : d === 'ip' ? (r.ip ? 'ip' : 'oop') : d === 'solver' ? (r.solver || 'mc')
  : d === 'hand' ? (r.cls < 9 ? 'premium' : r.cls < 25 ? 'strong' : r.cls < 55 ? 'good' : r.cls < 100 ? 'medium' : 'weak') : d === 'pos' ? 'seat' + r.pos
  : d === 'pot' ? (r.pot < 8 ? 'pot<8' : r.pot < 25 ? 'pot8-25' : 'pot25+') : d === 'who' ? 'vs ' + (r.opp || '?')
  : d === 'init' ? (r.st < 3 ? (r.pfa ? 'raised' : 'not raised') : r.la === 1 ? 'hero bet last street' : r.la === 2 ? 'other bet last street' : 'nobody bet last street') : '?')).join(' ');
const kindOf = (o) => (isBet(o.kind) ? (o.kind === 'allin' ? 'allin' : 'bet') : o.kind);
const cells = {};
for (const r of rows) {
  const a = alts(r), p = r.opts[r.pick];
  for (const [name, i] of Object.entries(a)) {
    if (opt.alt && opt.alt !== name) continue;
    const o = r.opts[i], D = mean(o.v.map((x, j) => x - p.v[j])), P = o.ev - p.ev;
    const trans = name === 'bigger' || name === 'smaller' ? name : `${kindOf(p)} -> ${kindOf(o)}`;
    for (const key of [`${cellOf(r)} | ${name}: ${trans}`, `${ST(r.st)} (all) | ${name}`]) {
      const c = cells[key] = cells[key] || { n: 0, sD: 0, sP: 0, sW: 0, by: new Map() };
      c.n++; c.sD += D; c.sP += P; c.sW += D * r.w;
      const g = c.by.get(r.h) || c.by.set(r.h, { k: 0, d: 0, w: 0 }).get(r.h);
      g.k++; g.d += D; g.w += D * r.w;
    }
  }
}
// Facing a bet the fold anchors the EVs: an option's result minus the fold's, over the same futures, against the EV the
// solver gave it (the fold is 0). One number a decision and kind (its best option of that kind by the solver's EV).
// Negative: the solver rated that kind of play too high. With nothing to call there is no anchor; the tables above
// compare the options with each other.
const cal = {};
for (const r of rows) {
  const fi = r.opts.findIndex((o) => o.kind === 'fold');
  if (fi < 0 || !(r.toCall > 0)) continue;
  const fv = mean(r.opts[fi].v), seen = {};
  r.opts.forEach((o, i) => {
    const kind = kindOf(o);
    if (i === fi || seen[kind]) return;
    seen[kind] = 1;
    for (const key of [`${cellOf(r)} | ${kind} - fold`, `${ST(r.st)} (all) | ${kind} - fold`]) {
      const D = mean(o.v) - fv - o.ev, c = cal[key] = cal[key] || { n: 0, s: 0, ev: 0, by: new Map() };
      c.n++; c.s += D; c.ev += o.ev;
      const g = c.by.get(r.h) || c.by.set(r.h, { k: 0, d: 0 }).get(r.h);
      g.k++; g.d += D;
    }
  });
}
// The SE of a mean of n decisions whose errors are clustered by hand: by = hand -> { k decisions, d their sum }.
function seMean(by, m, n) {
  const G = by.size; if (G < 2) return 0;
  let s2 = 0; for (const g of by.values()) s2 += (g.d - g.k * m) ** 2;
  return Math.sqrt((s2 * G) / (G - 1)) / n;
}
const out = [];
for (const [key, c] of Object.entries(cells)) {
  if (c.n < opt.min && !/\(all\)/.test(key)) continue;
  // Errors clustered by hand (two sampled decisions of one hand share its cards and its futures).
  const m = c.sD / c.n, se = seMean(c.by, m, c.n);
  // bb/100 hands: the sampled decisions scaled up by their rates; a hand with no decision in the cell counts 0.
  let sx2 = 0; for (const g of c.by.values()) sx2 += g.w * g.w;
  const tot = (c.sW / hands) * 100, seTot = (Math.sqrt(Math.max(0, sx2 - (c.sW * c.sW) / hands)) / hands) * 100;
  out.push({ key, n: c.n, m, se, z: se > 0 ? m / se : 0, pred: c.sP / c.n, tot, seTot });
}
const f2 = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
const show = (r) => console.log(r.key.padEnd(58), String(r.n).padStart(5), (f2(r.m) + ' ± ' + r.se.toFixed(2)).padStart(15), ('z ' + r.z.toFixed(1)).padStart(7), ('EVs said ' + f2(r.pred)).padStart(16), (f2(r.tot) + ' ± ' + r.seTot.toFixed(2) + ' bb/100').padStart(22));
console.log(`option map: ${rows.length} decisions of ${hands} hands (${list.length} file(s)); alternative - pick, bb a decision; bb/100 = scaled to all hands`);
console.log('--- every decision of a street, by alternative');
for (const r of out.filter((x) => /\(all\)/.test(x.key)).sort((a, b) => (a.key < b.key ? -1 : 1))) show(r);
const cellsOut = out.filter((x) => !/\(all\)/.test(x.key));
console.log(`--- cells with ${opt.min}+ decisions where the alternative did best (by z), top ${opt.top}`);
for (const r of cellsOut.slice().sort((a, b) => b.z - a.z).slice(0, opt.top)) show(r);
console.log(`--- the same cells by size (bb/100), top ${opt.top}`);
for (const r of cellsOut.slice().sort((a, b) => b.tot - a.tot).slice(0, opt.top)) show(r);
console.log(`--- cells where the pick did best (by z), top ${Math.min(10, opt.top)}`);
for (const r of cellsOut.slice().sort((a, b) => a.z - b.z).slice(0, Math.min(10, opt.top))) show(r);
console.log(`--- facing a bet: (option - fold) as it came back minus the EV the solver gave the option, bb a decision (${opt.min}+ decisions in a cell)`);
for (const key of Object.keys(cal).sort((x, y) => (/\(all\)/.test(y) - /\(all\)/.test(x)) || (x < y ? -1 : 1))) {
  const c = cal[key]; if (c.n < opt.min && !/\(all\)/.test(key)) continue;
  const m = c.s / c.n, se = seMean(c.by, m, c.n);
  console.log(key.padEnd(58), String(c.n).padStart(5), (f2(m) + ' ± ' + se.toFixed(2)).padStart(15), ('z ' + (se > 0 ? m / se : 0).toFixed(1)).padStart(7), ('mean EV ' + f2(c.ev / c.n)).padStart(16));
}
