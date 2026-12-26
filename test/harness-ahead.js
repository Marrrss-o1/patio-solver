// Solving ahead (extension/ahead.js, overlay.js SOLVE_AHEAD) in the real extension: a made-up heads-up hand played several times on a fake table
// page, with different waits before the friend acts and other actions than the guessed ones.
// Usage: node test/harness-ahead.js        (about 2 minutes; OFF=1 plays the same with it turned off)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const ext = path.join(__dirname, '..', 'extension'), out = path.join(__dirname, 'out');
const HAND = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'synth-showdown.json'), 'utf8'));
const OFF = !!process.env.OFF;
(async () => {
  fs.mkdirSync(out, { recursive: true });
  const ctx = await chromium.launchPersistentContext(path.join(require('os').tmpdir(), 'pwahead' + Date.now()), {
    headless: false, args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], viewport: { width: 1280, height: 860 },
  });
  await ctx.route('https://pokerpatio.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html${OFF ? ' data-patio-solver-ahead="off"' : ''}><body style="background:#1d5c3a"></body></html>` }));
  const page = await ctx.newPage(), errs = [];
  page.on('pageerror', (e) => errs.push(String(e))); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto('https://pokerpatio.com/mp?game=test');
  await page.waitForTimeout(1500);
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent('serviceworker');
  const state = () => sw.evaluate(() => chrome.runtime.sendMessage({ target: 'offscreen', type: 'state' }).catch(() => null));
  const send = (m) => page.evaluate((x) => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m);
  const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
  // Sends hero's turn and waits for the fresh advice: how long it took, and the panel.
  const ask = (m) => page.evaluate((x) => new Promise((res) => {
    const t0 = performance.now(), root = document.getElementById('patio-solver-host').shadowRoot;
    window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin);
    let seen = false;
    const look = () => {
      const rec = root.querySelector('.rec'), txt = root.querySelector('.panel').innerText, busy = /Working out/.test(txt);
      if (busy) seen = true;
      if (!busy && rec && !rec.classList.contains('stale') && (seen || performance.now() - t0 > 5)) { res({ ms: Math.round(performance.now() - t0), txt }); return; }
      if (performance.now() - t0 > 20000) { res({ ms: -1, txt }); return; }
      setTimeout(look, 2);
    };
    setTimeout(look, 0);
  }), m);
  const hero = 1;
  let ok = true, rows = [];
  const check = (name, good, more) => { if (!good) ok = false; console.log((good ? 'OK   ' : 'FAIL ') + name + (more ? ': ' + more : '')); };
  // Plays the hand. wait: ms before each friend's action; change(i, msg): another message in its place; stopAt: leave the hand there.
  async function play(wait, o = {}) {
    const got = [];
    for (let i = 0; i < HAND.length - 1; i++) {
      if (o.stopAt === i) return got;
      let m = HAND[i];
      if (o.change) m = o.change(i, m) || m;
      if (m.ev === 'player:game:action_taken' && m.data.playerID !== hero) await page.waitForTimeout(o.waitAt && o.waitAt[i] != null ? o.waitAt[i] : wait);
      if (m.ev === 'game:player_turn_started' && m.data.playerID === hero) { const r = await ask(m); got.push({ i, ms: r.ms, before: /before your turn/.test(r.txt), txt: r.txt }); await page.waitForTimeout(60); }
      else { await send(m); await page.waitForTimeout(o.fast ? 2 : 25); }
      if (o.after) await o.after(i, m);
    }
    await page.waitForTimeout(300);
    return got;
  }
  const show = (g) => g.map((x) => `${x.i} ${x.ms} ms${x.before ? ' (ahead)' : ''}`).join(', ');
  const last = () => sw.evaluate(() => new Promise((res) => chrome.storage.local.get(null, (all) => {
    const h = Object.keys(all).filter((k) => k.startsWith('patioSolverHand:')).map((k) => all[k]).sort((a, b) => a.t - b.t).pop();
    res(h && (h.advice || []).map((a) => ({ street: a.street, pot: a.pot, toCall: a.toCall, wait: a.wait, ahead: a.ahead, ms: a.ms, text: a.text })));
  })));
  // 1. The first two plays fill the hand log, so the friend's sizes in this hand are known ones.
  let g = await play(300); console.log('first play:', show(g));
  g = await play(300);
  // 2. Time to think: every spot is ready when the turn starts, except the first (the fixture deals the cards at once).
  g = await play(9000); console.log('slow friend:', show(g));
  const st = await state();
  if (OFF) { const log = await last(); check('turned off: nothing worked out ahead', g.every((x) => !x.before) && st && !st.ahead && !!log && log.every((a) => a.ahead === undefined && a.wait > 0)); }
  else {
    check('slow friend: the flop, turn and river are there at once', g.filter((x) => x.i > 9).every((x) => x.before && x.ms < 400), show(g));
    const log = await last(); console.log('log:', JSON.stringify(log));
    check('the hand log says so, with the time the solver took', !!log && log.filter((a) => a.street).every((a) => a.ahead && a.wait < 400 && a.ms > 0) && log.some((a) => a.street && a.ms > a.wait));
    // 3. The friend acts while his spot is being worked out: the answer comes when it is done, not after a new solve.
    g = await play(600); console.log('quick friend:', show(g));
    check('quick friend: advice for every decision', g.every((x) => x.ms > 0));
    // 4. He does something else than guessed: another size on the turn and the river, new ones each time (a size seen once is a
    // guess the next time). The spot is solved as always, and the answers worked out for the other sizes are never shown.
    for (const [w, T, R] of [[9000, 77, 41], [700, 93, 33]]) {
      // The table's stacks have to agree with the changed bets: the next snapshots move with them.
      const fix = (i, m) => {
        const add = { 24: T, 26: T, 30: R, 32: R }[i];
        const d2 = (i > 24 ? 120 - T : 0) + (i > 30 ? 60 - R : 0), d1 = (i > 26 ? 120 - T : 0) + (i > 32 ? 60 - R : 0);
        const snap = m.snap && m.snap.players ? Object.assign({}, m.snap, { players: m.snap.players.map((p) => Object.assign({}, p, { stack: p.stack + (p.id === hero ? d1 : p.id === 2 ? d2 : 0) })) }) : m.snap;
        return Object.assign({}, m, { data: add ? Object.assign({}, m.data, { makeBetValue: add }) : m.data, snap });
      };
      g = await play(w, { change: fix }); console.log('other sizes, wait ' + w + ':', show(g));
      const l = await last(), t = l && l.find((a) => a.street === 4), r = l && l.find((a) => a.street === 5);
      check('a wrong guess is never shown (wait ' + w + ')', !!t && !!r && t.toCall === T && r.toCall === R && t.ahead === false && r.ahead === false && g.filter((x) => x.i > 20).every((x) => !x.before), JSON.stringify(l && l.map((a) => [a.street, a.toCall, a.text, a.wait, a.ahead])));
    }
    // 5. The hand ends, or a new one starts, while a spot is being worked out: nothing goes on.
    await play(300, { stopAt: 24 });
    await page.waitForTimeout(150);
    const mid = await state();
    await send(HAND[1]); await page.waitForTimeout(250);
    const aft = await state();
    check('a new hand stops the running guess', mid && mid.ahead === 1 && mid.busy > 0 && aft && aft.ahead === 0 && aft.running === 0 && aft.busy <= 1, JSON.stringify([mid, aft]));
    g = await play(9000); console.log('after it:', show(g));
    check('and the next hand is guessed again', g.filter((x) => x.i > 9).every((x) => x.before));
  }
  await page.screenshot({ path: path.join(out, OFF ? 'ahead_off.png' : 'ahead_on.png') });
  if (errs.length) { console.log('page errors:', errs.slice(0, 5)); ok = false; }
  console.log(ok ? 'SOLVING AHEAD OK' : 'SOLVING AHEAD FAILED');
  await ctx.close();
  process.exit(ok ? 0 : 1);
})();
