// Answers to hero's heads-up bets after the flop in the simulator (run.js with TRUTHDUMP=<file>), against what the
// solver read: the fold it predicted at hero's size, and hero's equity when called, next to what the bot did and
// hero's real equity against the bot's real hand (every river card on the turn, both cards on the flop).
// Usage: node test/sim/truth-answers.js <dump.ndjson> [variant]
'use strict';
const fs = require('fs');
const E = require('../../src/engine.js');
const [file, vname] = process.argv.slice(2);
const rows = [];
for (const l of fs.readFileSync(file, 'utf8').split('\n')) { if (!l) continue; const x = JSON.parse(l); if (vname && x.v !== vname) continue; rows.push(x); }
const buf = new Int32Array(7);
function scoreOf(h, board) { buf[0] = h[0]; buf[1] = h[1]; for (let i = 0; i < 5; i++) buf[2 + i] = board[i]; return E.evaluate(buf, 7); }
function shareOn(hero, opps, board) { const h = scoreOf(hero, board); let best = h; const os = opps.map((o) => scoreOf(o, board)); for (const s of os) if (s > best) best = s; if (h < best) return 0; return 1 / (1 + os.filter((s) => s === best).length); }
function trueShare(x) {
  const hero = x.hands[x.names.indexOf('Hero')]; const opps = x.opps.map((o) => x.hands[x.names.indexOf(o.name)]);
  const used = new Set([...x.hands.flat(), ...x.board]); const rest = []; for (let c = 0; c < 52; c++) if (!used.has(c)) rest.push(c);
  const b = x.board.slice(); if (b.length === 5) return shareOn(hero, opps, b);
  let s = 0, n = 0;
  if (b.length === 4) { for (const c of rest) { s += shareOn(hero, opps, b.concat([c])); n++; } return s / n; }
  for (let i = 0; i < rest.length; i++) for (let j = i + 1; j < rest.length; j++) { s += shareOn(hero, opps, b.concat([rest[i], rest[j]])); n++; }
  return s / n;
}
// the bot's own absolute strength: share of all hands its hand beats on the board now
function absOf(hand, board) {
  const used = new Set([...hand, ...board]); const me = scoreOf5(hand, board); let w = 0, n = 0;
  for (let a = 0; a < 52; a++) { if (used.has(a)) continue; for (let b = a + 1; b < 52; b++) { if (used.has(b)) continue; const s = scoreOf5([a, b], board); n++; if (me > s) w++; else if (me === s) w += 0.5; } }
  return w / n;
}
const b7 = new Int32Array(7);
function scoreOf5(h, board) { b7[0] = h[0]; b7[1] = h[1]; for (let i = 0; i < board.length; i++) b7[2 + i] = board[i]; return E.evaluate(b7, 2 + board.length); }
const SN = { 3: 'flop', 4: 'turn', 5: 'river' };
// group rows by hand and find, for each hero bet, the bot's answer in the hand log
const groups = new Map();
for (const x of rows) { const k = x.v + ':' + x.d + ':' + x.rot; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
const out = [];
for (const g of groups.values()) {
  const cnt = {};
  for (const x of g) {
    const sn = SN[x.st]; const k = cnt[sn] = (cnt[sn] || 0); cnt[sn]++;
    if (!x.log || x.opps.length !== 1 || x.toCall > 0 || !x.best) continue;
    const kind = x.best.kind; if (!(kind === 'bet' || kind === 'raise' || kind === 'allin')) continue;
    const L = x.log.filter((e) => e.st === sn); let seen = -1, idx = -1;
    for (let i = 0; i < L.length; i++) if (L[i].hero && !['sb', 'bb'].includes(L[i].act)) { seen++; if (seen === k) { idx = i; break; } }
    if (idx < 0) continue;
    const ans = L.slice(idx + 1).find((e) => e.who === x.opps[0].name); if (!ans) continue;
    const sc = (x.sc || []).filter((s) => s.kind !== 'check' && s.kind !== 'fold').sort((a, b) => Math.abs(a.amount - x.best.amount) - Math.abs(b.amount - x.best.amount))[0];
    const rk = (x.ranked || []).find((o) => o.kind === x.best.kind && o.amount === x.best.amount);
    const pf = rk && rk.foldP != null ? rk.foldP : sc ? sc.fold : null; if (pf == null) continue;
    const tr = trueShare(x); const oh = x.hands[x.names.indexOf(x.opps[0].name)];
    out.push({ st: x.st, eq: x.eq, tr, pf, eqc: sc ? sc.eqc : null, act: ans.act, frac: x.best.amount / x.pot, solver: x.solver, abs: absOf(oh, x.board) });
  }
}
function tab(name, R) {
  const n = R.length; if (!n) return; const m = (f) => R.reduce((a, r) => a + f(r), 0) / n;
  const C = R.filter((r) => r.act === 'call'), F = R.filter((r) => r.act === 'fold');
  const mc = (f, A) => (A.length ? (A.reduce((a, r) => a + f(r), 0) / A.length).toFixed(3) : '  -  ');
  console.log(`${name.padEnd(28)} n ${String(n).padStart(5)} fold read ${m((r) => r.pf).toFixed(3)} done ${m((r) => (r.act === 'fold' ? 1 : 0)).toFixed(3)} raise ${m((r) => (r.act === 'raise' || r.act === 'allin' ? 1 : 0)).toFixed(3)}` +
    ` | eq read ${m((r) => r.eq).toFixed(3)} real ${m((r) => r.tr).toFixed(3)} | called n ${C.length}: eqc ${mc((r) => r.eqc == null ? r.eq : r.eqc, C)} real ${mc((r) => r.tr, C)} | folded: real ${mc((r) => r.tr, F)} bot abs ${mc((r) => r.abs, F)} vs called ${mc((r) => r.abs, C)}`);
}
for (const st of [3, 4, 5]) {
  const S = out.filter((r) => r.st === st); tab(SN[st], S);
  for (const [lo, hi] of [[0, 0.3], [0.3, 0.5], [0.5, 0.7], [0.7, 0.85], [0.85, 1.01]]) tab(`  eq ${lo}-${hi}`, S.filter((r) => r.eq >= lo && r.eq < hi));
  for (const [lo, hi] of [[0, 0.45], [0.45, 0.85], [0.85, 9]]) tab(`  size ${lo}-${hi}`, S.filter((r) => r.frac >= lo && r.frac < hi));
}
