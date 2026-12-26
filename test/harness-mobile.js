// Runs the built userscript on an iPhone-sized fake table with a fake GameManager socket
// (GameManager.roomConnectionManager.socket as the game has it since 3 Nov 2026; OLD_SOCKET=1: GameManager.socket),
// replaying recorded events. Usage: node test/harness-mobile.js <fixture.json> [screenshotIndexes]
const { chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const out = path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
// TABLE_TYPE=public (or empty for a table whose type isn't known yet) checks that the overlay stays off.
const TABLE_TYPE = process.env.TABLE_TYPE == null ? "'private'" : process.env.TABLE_TYPE ? JSON.stringify(process.env.TABLE_TYPE) : 'undefined';
(async () => {
  const msgs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const shots = (process.argv[3] || '').split(',').filter(Boolean).map(Number);
  const us = fs.readFileSync(path.join(__dirname, '..', 'dist', 'patio-solver.user.js'), 'utf8');
  const img = fs.readFileSync(path.join(__dirname, 'fixtures', 'table-mobile.jpg')).toString('base64');
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ ...devices[process.env.LANDSCAPE ? 'iPhone 13 landscape' : 'iPhone 13'] }); // LANDSCAPE=1: the phone turned sideways
  // A table URL with panels=all puts data-patio-solver-panels="all" on <html>: every panel runs, as before v1.8.63.
  await ctx.route('https://pokerpatio.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body:
    `<!doctype html><html${/panels=all/.test(r.request().url()) ? ' data-patio-solver-panels="all"' : ''}><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;height:100vh;background:#111 url(data:image/jpeg;base64,${img}) center top/cover no-repeat">
    <script>window.__L=[];window.GameManager={data:{tableType:${TABLE_TYPE}},playerData:{id:'H'},state:{players:[],settings:{blind_sizes:[{sb:5,bb:10}]}},${process.env.OLD_SOCKET ? "socket:{onAny(f){__L.push(f)}}" : "roomConnectionManager:{socket:{onAny(f){__L.push(f)}}}"}};</script></body></html>` }));
  // CORES=2: the core count iOS Safari reports (the userscript then runs 2 solver workers).
  if (process.env.CORES) await ctx.addInitScript((n) => Object.defineProperty(navigator, 'hardwareConcurrency', { get: () => n }), +process.env.CORES);
  const TWO = process.env.TWO;
  const tableUrl = 'https://pokerpatio.com/mp?game=test' + (TWO === 'all' ? '&panels=all' : '');
  // Playwright tells every page it is visible and has focus; the panel reads this attribute first (userscript-core.js).
  const focus = (p, on) => p.evaluate((v) => document.documentElement.setAttribute('data-patio-solver-focus', v), on ? '1' : '0');
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.goto(tableUrl);
  if (TWO) await focus(page, true);
  await page.addScriptTag({ content: us });
  await page.waitForTimeout(800);
  if (shots.includes(-1)) await page.screenshot({ path: path.join(out, 'mobile_start.png') });
  // TWO=1 (v1.8.63): a second tab on the same table. Only one panel owns the reads and the hand log at a time; the other
  // stands by. The harness moves the tab in use, taps "Use this tab" and closes the owner, and checks each hand is
  // logged once, by the panel that should, with its advice, and that the reads count every hand (after the other
  // harness modes, at the end).
  // TWO=all (v1.8.62's check, every panel on): both get every event; a few seconds after the hand ends each says
  // another tab is running; then the second tab closes, the hand is played again, and the note goes.
  let page2 = null;
  if (TWO) {
    page2 = await ctx.newPage();
    page2.on('pageerror', e => errs.push('tab 2: ' + e)); page2.on('console', m => { if (m.type() === 'error') errs.push('tab 2: ' + m.text()); });
    await page2.goto(tableUrl);
    await focus(page2, false);
    await page2.addScriptTag({ content: us });
    await page2.waitForTimeout(800);
  }
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m.ev === 'hook:attached') continue;
    await page.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
    if (page2) await page2.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
    await page.waitForTimeout(m.ev === 'game:player_turn_started' ? 300 : 30);
    // The full solve runs on Web Workers for up to about 10 s (v1.8.51): wait for it on hero's turns.
    if (m.ev === 'game:player_turn_started') {
      const t0 = Date.now();
      while (Date.now() - t0 < 25000 && await page.evaluate(() => /Thinking/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.bar').innerText))) await page.waitForTimeout(100);
      const ms = Date.now() - t0 + 300;
      if (ms > 20000) errs.push('a decision took over 20 s (message ' + i + ')');
    }
    // PANELS=1 opens the panel and prints it after each turn (to see the advice).
    if (process.env.PANELS && m.ev === 'game:player_turn_started') {
      console.log('--- after message ' + i + ' ---');
      console.log(await page.evaluate(() => { const r = document.getElementById('patio-solver-host').shadowRoot; if (r.querySelector('.bd').style.display === 'none') r.querySelector('[data-a="toggle"]').click(); return r.querySelector('.panel').innerText; }));
    }
    if (shots.includes(i)) { await page.screenshot({ path: path.join(out, `mobile_${i}.png`) }); const bb = await page.evaluate(() => { const r = document.getElementById("patio-solver-host").shadowRoot.querySelector(".bar").getBoundingClientRect(); return [r.left + 60, r.top + r.height/2]; }); await page.touchscreen.tap(bb[0], bb[1]); await page.waitForTimeout(300); await page.screenshot({ path: path.join(out, `mobile_${i}_open.png`) }); }
  }
  // LINK=1: the opponent comes back on a new account id under the same name; the panel asks
  // "Same player?", the harness says yes, then splits them again from "Link reads".
  if (process.env.LINK) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (q) => page.evaluate((s) => document.getElementById('patio-solver-host').shadowRoot.querySelector(s).click(), q);
    const snap0 = msgs.find((m) => m.snap).snap;
    const opp = snap0.players.find((p) => p.authUserId !== snap0.heroAuthId).authUserId;
    const again = JSON.parse(JSON.stringify(msgs).split(`"authUserId":"${opp}"`).join('"authUserId":"NEW-ID"'));
    const upTo = again.findIndex((m) => m.ev === 'game:stage_began' && m.data && m.data.stageType === 'set_blinds');
    for (const m of again.slice(0, upTo + 1)) {
      if (m.ev === 'hook:attached') continue;
      await page.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
      await page.waitForTimeout(30);
    }
    await page.waitForTimeout(300);
    const bar = await text();
    console.log('--- new account, same name ---');
    console.log(/same player\?/.test(bar) ? 'BADGE' : 'NO BADGE');
    const open = await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.bd').style.display !== 'none');
    if (!open) await click('[data-a="toggle"]');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, 'mobile_link_ask.png') });
    const asked = await text();
    console.log(/older read/.test(asked) ? 'ASKED' : 'NOT ASKED\n' + asked);
    await click('[data-a="linkYes"]');
    await page.waitForTimeout(200);
    const joined = await text();
    console.log(/Reads joined/.test(joined) && /Reads from 2 accounts/.test(joined) ? 'JOINED: ' + joined.split('\n').find((l) => /Reads joined/.test(l)) : 'NOT JOINED\n' + joined);
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    await click('[data-a="unlink"]');
    await page.waitForTimeout(200);
    const split = await text();
    console.log(/Split:/.test(split) && !/Reads from 2 accounts/.test(split) ? 'SPLIT' : 'NOT SPLIT\n' + split);
    // The old account, on its own read and not at the table, is listed under "Recent, not at the table" (v1.8.43).
    if (!/Recent, not at the table|Joined reads add/i.test(await text())) { await click('[data-a="links"]'); await page.waitForTimeout(200); }
    const recent = await page.evaluate((o) => { const r = document.getElementById('patio-solver-host').shadowRoot; return /Recent, not at the table/i.test(r.querySelector('.panel').innerText) && !!r.querySelector(`select[data-a="linkPick"][data-id="${o}"]`); }, opp);
    console.log(recent ? 'RECENT LISTED' : 'RECENT NOT LISTED\n' + (await text()));
  }
  // WHO=1: the opponent plays 11 more hands, then a new account under another name sits in their seat; the panel
  // shows the "who is this?" badge and asks with the old read to tap; the harness taps it.
  if (process.env.WHO) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (q) => page.evaluate((s) => document.getElementById('patio-solver-host').shadowRoot.querySelector(s).click(), q);
    const snap0 = msgs.find((m) => m.snap).snap;
    const oppP = snap0.players.find((p) => p.authUserId !== snap0.heroAuthId);
    const send = async (list, ms) => { for (const m of list) { if (m.ev === 'hook:attached') continue; await page.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m); await page.waitForTimeout(ms); } };
    for (let k = 0; k < 11; k++) await send(msgs, 3);
    const again = JSON.parse(JSON.stringify(msgs).split(`"authUserId":"${oppP.authUserId}"`).join('"authUserId":"WHO-ID"').split(`"name":"${oppP.name}"`).join('"name":"Newbie77"'));
    const upTo = again.findIndex((m) => m.ev === 'game:stage_began' && m.data && m.data.stageType === 'set_blinds');
    await send(again.slice(0, upTo + 1), 30);
    await page.waitForTimeout(300);
    const bar = await text();
    console.log('--- new account, another name ---');
    console.log(/who is this\?/.test(bar) ? 'WHO BADGE' : 'NO WHO BADGE');
    const open = await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.bd').style.display !== 'none');
    if (!open) await click('[data-a="toggle"]');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, 'mobile_who.png') });
    const asked = await text();
    console.log(/Who is this\?/.test(asked) && asked.includes(oppP.name + ' (') ? 'WHO ASKED' : 'WHO NOT ASKED\n' + asked);
    await click('[data-a="linkYes"]');
    await page.waitForTimeout(200);
    const joined = await text();
    console.log(/Reads joined/.test(joined) && !/Who is this/.test(joined) ? 'WHO JOINED' : 'WHO NOT JOINED\n' + joined);
  }
  // MARK=1: Mark mode (v1.8.56). "This is Mark" in Link reads, the badge in the reads and on the advice of a replayed
  // hand, then "Turn off".
  if (process.env.MARK) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (q) => page.evaluate((s) => document.getElementById('patio-solver-host').shadowRoot.querySelector(s).click(), q);
    const has = (q) => page.evaluate((s) => !!document.getElementById('patio-solver-host').shadowRoot.querySelector(s), q);
    const badge = (q) => page.evaluate((s) => [...document.getElementById('patio-solver-host').shadowRoot.querySelectorAll(s)].some((b) => /Mark mode/.test(b.textContent)), q);
    const snap0 = msgs.find((m) => m.snap).snap;
    const heroP = snap0.players.find((p) => p.authUserId === snap0.heroAuthId);
    const opp = snap0.players.find((p) => p.authUserId !== snap0.heroAuthId).authUserId;
    const open = await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.bd').style.display !== 'none');
    if (!open) await click('[data-a="toggle"]');
    await page.waitForTimeout(200);
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    console.log('--- Mark mode ---');
    console.log(/nobody is tagged as Mark yet/.test(await text()) && await has(`[data-a="markSet"][data-id="${opp}"]`) ? 'MARK OFFERED' : 'MARK NOT OFFERED\n' + await text());
    await click(`[data-a="markSet"][data-id="${opp}"]`);
    await page.waitForTimeout(200);
    const on = await text();
    console.log(/Mark mode on:/.test(on) && await has('[data-a="markOff"]') ? 'MARK ON: ' + on.split('\n').find((l) => /Mark mode on:/.test(l)) : 'MARK NOT ON\n' + on);
    await page.screenshot({ path: path.join(out, 'mobile_mark_links.png') });
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    for (const m of msgs) {
      if (m.ev === 'hook:attached') continue;
      await page.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? 300 : 30);
      if (m.ev === 'game:player_turn_started' && m.data && m.data.playerID === heroP.id) {
        const t0 = Date.now();
        while (Date.now() - t0 < 25000 && await page.evaluate(() => /Thinking/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.bar').innerText))) await page.waitForTimeout(100);
        break;
      }
    }
    if (await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.bd').style.display === 'none')) await click('[data-a="toggle"]');
    await page.waitForTimeout(200);
    console.log(await badge('.opp .badge') ? 'MARK BADGE IN READS' : 'NO MARK BADGE IN READS');
    console.log(await badge('.badge') && /Mark mode/.test(await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.bar').innerText)) ? 'MARK BADGE ON ADVICE' : 'NO MARK BADGE ON ADVICE');
    await page.screenshot({ path: path.join(out, 'mobile_mark.png') });
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    await click('[data-a="markOff"]');
    await page.waitForTimeout(200);
    console.log(/Mark mode off:/.test(await text()) && !(await badge('.opp .badge')) ? 'MARK OFF' : 'MARK NOT OFF\n' + await text());
  }
  if (page2 && TWO === 'all') {
    // On the bar (the panel is usually closed on the phone), and in the open panel.
    const text = (p) => p.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const noted = (t) => /2 tabs open/.test(t);
    await page.waitForTimeout(6500);
    const a = await text(page), b = await text(page2);
    const open = async (p) => { await p.evaluate(() => { const r = document.getElementById('patio-solver-host').shadowRoot; if (r.querySelector('.bd').style.display === 'none') r.querySelector('[data-a="toggle"]').click(); }); await p.waitForTimeout(200); return text(p); };
    const inPanel = /running in another tab on this table too/.test(await open(page2));
    console.log(noted(a) && noted(b) && inPanel ? 'TWO TABS NOTED IN BOTH' : 'TWO TABS NOT NOTED\n' + a + '\n---\n' + b);
    if (!(noted(a) && noted(b) && inPanel)) errs.push('two tabs not noted');
    await page2.close();
    for (const m of msgs) {
      if (m.ev === 'hook:attached') continue;
      await page.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? 300 : 30);
      if (m.ev === 'game:player_turn_started') {
        const t0 = Date.now();
        while (Date.now() - t0 < 25000 && await page.evaluate(() => /Thinking/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.bar').innerText))) await page.waitForTimeout(100);
      }
    }
    await page.waitForTimeout(6500);
    const c = await text(page);
    console.log(noted(c) ? 'NOTE STAYED WITH ONE TAB' : 'NOTE GONE WITH ONE TAB');
    if (noted(c)) errs.push('note stayed');
  }
  if (page2 && TWO !== 'all') {
    const text = (p) => p.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const standing = (t) => /on in another tab/i.test(t);
    const noted = (t) => /2 tabs open|running in another tab on this table too/.test(t);
    const open = async (p) => { await p.evaluate(() => { const r = document.getElementById('patio-solver-host').shadowRoot; if (r.querySelector('.bd').style.display === 'none') r.querySelector('[data-a="toggle"]').click(); }); await p.waitForTimeout(150); return text(p); };
    // The stored hands (start time, decisions with advice) and the opponents' preflop actions in the stored reads.
    const stored = () => page.evaluate(() => new Promise((res) => {
      const q = indexedDB.open('patio-solver-phone', 1);
      q.onsuccess = () => {
        const st = q.result.transaction('kv', 'readonly').objectStore('kv'), kr = st.getAllKeys(), vr = st.getAll();
        vr.onsuccess = () => {
          const hands = [], ks = kr.result, vs = vr.result;
          let acts = 0;
          ks.forEach((k, i) => {
            if (String(k).startsWith('patioSolverHand:')) hands.push({ t: vs[i].t, adv: (vs[i].advice || []).length });
            if (k === 'patioSolverDb') for (const r of Object.values(vs[i].players || {})) if (r.tally) acts += r.tally.pfFold + r.tally.pfCall + r.tally.pfRaise;
          });
          q.result.close();
          res({ hands: hands.sort((a, b) => a.t - b.t), acts });
        };
      };
      q.onerror = () => res(null);
    }));
    let ok = true;
    // The recording ends with the next hand's set_blinds, so the panel that owns at the end of a replay is the one the
    // gate picks for that start. `mid` runs after the first turn, while the replayed hand is being played.
    const play = async (pages, mid) => {
      let turns = 0;
      for (const m of msgs) {
        if (m.ev === 'hook:attached') continue;
        for (const p of pages) await p.evaluate(m => { GameManager.state.players = m.snap.players; __L.forEach(f => f(m.ev, m.data)); }, m);
        await pages[0].waitForTimeout(m.ev === 'game:player_turn_started' ? 300 : 30);
        if (m.ev === 'game:player_turn_started') {
          const t0 = Date.now();
          const busy = async () => { for (const p of pages) if (await p.evaluate(() => /Thinking/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.bar').innerText))) return true; return false; };
          while (Date.now() - t0 < 25000 && await busy()) await pages[0].waitForTimeout(100);
          if (!turns++ && mid) await mid();
        }
      }
      await pages[0].waitForTimeout(2500); // the phone saves 1.5 s after a change
    };
    await page.waitForTimeout(2500); // the phone saves 1.5 s after a change
    const base = await stored();
    const per = base.hands.length, perAdv = base.hands.reduce((a, h) => a + h.adv, 0), perActs = base.acts;
    console.log(`--- one panel at a time: a replay logs ${per} hands (${perAdv} decisions with advice), ${perActs.toFixed(2)} preflop actions read ---`);
    if (!(per > 0 && perAdv > 0)) ok = false;
    const during = (label, owner, other) => async () => {
      const to = await text(owner), tb = await text(other);
      const good = !standing(to) && standing(tb);
      console.log((good ? 'OK   ' : 'FAIL ') + label + ' (during the hand): owner ' + (standing(to) ? 'STANDING BY' : 'playing') + ', other ' + (standing(tb) ? 'standing by' : 'NOT STANDING BY'));
      if (!good) { ok = false; console.log(to + '\n---\n' + tb); }
    };
    const step = async (label, owner, other, plays) => {
      const s = await stored();
      const adv = s.hands.slice(-per).reduce((a, h) => a + h.adv, 0);
      const to = owner ? await text(owner) : '', tb = other ? await text(other) : '';
      const good = s.hands.length === per * plays && adv > 0 && (!owner || !standing(to)) && (!other || standing(tb)) && !noted(to) && !noted(tb);
      console.log((good ? 'OK   ' : 'FAIL ') + label + `: ${s.hands.length} hands stored (want ${per * plays}), newest with ${adv} advised decisions (a replay alone: ${perAdv}; fewer when the solve is slower than the replay's turns)` + (owner ? ', owner ' + (standing(to) ? 'STANDING BY' : 'playing') : '') + (other ? ', other ' + (standing(tb) ? 'standing by' : 'NOT STANDING BY') : ''));
      if (!good) { ok = false; console.log(to + '\n---\n' + tb); }
    };
    await step('tab 1 in use, tab 2 opened second', page, page2, 1);
    await focus(page, false); await focus(page2, true);
    // Both tabs get each event at about the same time, in either order: tab 2 hears it first here.
    await play([page2, page], during('tab 2 in use', page2, page));
    await step('tab 2 in use', page2, page, 2);
    // "Use this tab" on tab 1 while tab 2 is still the one in use: tab 1 takes the next hand.
    const st = await open(page);
    await page.screenshot({ path: path.join(out, 'mobile_two_standby.png') });
    await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('[data-a="useTab"]').click());
    await page.waitForTimeout(150);
    const asked = await text(page);
    const tapOk = /Patio Solver is on in another tab/.test(st) && /takes over when the next hand starts/.test(asked);
    console.log(tapOk ? 'OK   tapped: tab 1 waits for the next hand' : 'FAIL tapped\n' + st + '\n---\n' + asked);
    if (!tapOk) ok = false;
    // Tab 1 plays that hand; the recording's last message (the next hand's start) goes back to tab 2, still in use.
    await play([page, page2], during('Use this tab on tab 1', page, page2));
    await step('back to tab 2, the tab in use', page2, page, 3);
    await play([page2, page], during('tab 2 in use again', page2, page));
    await step('tab 2 in use again', page2, page, 4);
    // Tab 2 closes: tab 1 takes over at once.
    await page2.close();
    page2 = null;
    await page.waitForTimeout(800);
    const freed = await text(page);
    console.log(!standing(freed) ? 'OK   tab 2 closed: tab 1 took over' : 'FAIL tab 2 closed\n' + freed);
    if (standing(freed)) ok = false;
    await play([page]);
    await page.waitForTimeout(4000);
    await step('tab 1 alone', page, null, 5);
    const end = await stored();
    const want = perActs * 5;
    const near = Math.abs(end.acts - want) <= 0.04 * want;
    console.log((near ? 'OK   ' : 'FAIL ') + `reads: ${end.acts.toFixed(2)} preflop actions, about ${want.toFixed(2)} wanted`);
    if (!near) ok = false;
    console.log(ok ? 'ONE PANEL AT A TIME' : 'TWO PANELS STILL BOTH PLAY');
    if (!ok) errs.push('one panel at a time failed');
  }
  // PICKS=1 (v1.9.0): the friend model's decisions are logged with both models' EVs; "Old picks" in the footer gives the
  // advice without it, is logged as such and is kept over a reload.
  if (process.env.PICKS) {
    const sr = (fn, arg) => page.evaluate(([f, a]) => { const r = document.getElementById('patio-solver-host').shadowRoot; return new Function('r', 'a', f)(r, a); }, [fn, arg]);
    const check = (ok, what, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + what); if (!ok) { errs.push('picks: ' + what); if (extra) console.log(extra); } };
    const open = async () => { if (await sr("return r.querySelector('.bd').style.display === 'none'")) await sr("r.querySelector('[data-a=\"toggle\"]').click()"); await page.waitForTimeout(200); };
    const pick = (v) => sr("const s = r.querySelector('select[data-a=\"picks\"]'); s.value = a; s.dispatchEvent(new Event('change', { bubbles: true }))", v);
    const chosen = () => sr("return r.querySelector('select[data-a=\"picks\"]').value");
    const hands = () => page.evaluate(() => new Promise((res) => {
      const q = indexedDB.open('patio-solver-phone', 1);
      q.onerror = () => res([]);
      q.onsuccess = () => { const kv = q.result.transaction('kv').objectStore('kv'), k = kv.getAllKeys(), v = kv.getAll(); v.onsuccess = () => res(k.result.map((id, i) => [String(id), v.result[i]]).filter((e) => e[0].startsWith('patioSolverHand:')).map((e) => e[1]).sort((a, b) => a.t - b.t)); };
    }));
    const near = (x, y) => Math.abs(x - y) < 0.02;
    await page.waitForTimeout(2000);
    const first = await hands(), now = first[first.length - 1].advice.filter((a) => a.street >= 3), on = now.filter((a) => a.solve === 'policy');
    console.log('--- friend model ---\n' + now.map((a) => `${a.street} ${a.text} ${a.ev} ${a.solve} ${JSON.stringify(a.policy)}`).join('\n'));
    check(on.length > 0, 'the friend model decided a street after the flop', JSON.stringify(now));
    check(on.every((a) => a.policy.acts.length > 1 && a.policy.acts.some((q) => q[0] === a.kind && near(q[1], a.amount) && near(q[0] === 'fold' ? 0 : a.policy.w * q[2] + (1 - a.policy.w) * q[3], a.ev))), 'the logged EV is the two models\' EVs mixed', JSON.stringify(on));
    await open();
    const ver = require('../package.json').version, one = "return [...r.querySelectorAll('.kv span:nth-child(odd)')].filter((e) => e.getClientRects().length !== 1 || e.offsetHeight > 1.6 * parseFloat(getComputedStyle(e).fontSize)).map((e) => e.textContent)";
    check(first[first.length - 1].by === 'phone ' + ver && now.every((a) => a.ms > 0 && a.wait > 0), 'the hand log names the panel, its version and the solver\'s own time', JSON.stringify([first[first.length - 1].by, now.map((a) => [a.ms, a.wait])]));
    check((await sr(one)).length === 0, 'the labels of a decision stay on one line', JSON.stringify(await sr(one)));
    check(await chosen() === 'new', 'the panel starts on the friend model');
    check(await sr("const f = r.querySelector('.ft').getBoundingClientRect(); return [...r.querySelectorAll('.ft select, .ft button')].every((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && b.left >= f.left - 1 && b.right <= f.right + 1; })"), 'the footer fits the screen');
    await page.screenshot({ path: path.join(out, 'mobile_picks.png'), fullPage: false });
    await pick('old');
    for (const m of msgs) {
      if (m.ev === 'hook:attached') continue;
      await page.evaluate((m) => { GameManager.state.players = m.snap.players; __L.forEach((f) => f(m.ev, m.data)); }, m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? 300 : 30);
      if (m.ev === 'game:player_turn_started') { const t0 = Date.now(); while (Date.now() - t0 < 25000 && await sr("return /Thinking/.test(r.querySelector('.bar').innerText)")) await page.waitForTimeout(100); }
    }
    await page.waitForTimeout(2000);
    const all = await hands(), old = all[all.length - 1].advice.filter((a) => a.street >= 3);
    check(all.length === first.length + 1 && old.length === now.length && old.every((a) => a.solve !== 'policy' && a.policy && a.policy.off === 'old picks'), 'Old picks: the same decisions without it, logged as such', JSON.stringify(old));
    await page.reload();
    await page.addScriptTag({ content: us });
    await page.waitForTimeout(1200);
    await open();
    check(await chosen() === 'old', 'the choice is kept over a reload');
    await pick('new');
  }
  // FILES=1 (v1.8.51): Export reads and the hand log as files, Import a reads file from "the computer" (Replace), the
  // reads and log kept in IndexedDB over a reload, and an older version's reads moved over from localStorage.
  if (process.env.FILES) {
    const sr = (fn, arg) => page.evaluate(([f, a]) => { const r = document.getElementById('patio-solver-host').shadowRoot; return new Function('r', 'a', f)(r, a); }, [fn, arg]);
    const text = () => sr("return r.querySelector('.panel').innerText");
    const click = (q) => sr("const el = r.querySelector(a); if (!el) throw new Error('no ' + a); el.click(); return true", q);
    const waitFor = async (re, ms = 5000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (re.test(await text())) return true; await page.waitForTimeout(100); } return false; };
    const blobJson = () => sr("const l = r.querySelector('a[data-a=\"saveFile\"]'); return l ? fetch(l.href).then((x) => x.text()).then((t) => ({ name: l.getAttribute('download'), text: t })) : null");
    const check = (ok, what, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + what); if (!ok) { errs.push('files: ' + what); if (extra) console.log(extra); } };
    if (await sr("return r.querySelector('.bd').style.display === 'none'")) await click('[data-a="toggle"]');
    await click('[data-a="reads"]');
    await page.waitForTimeout(200);
    await click('[data-a="exportReads"]');
    await page.waitForTimeout(200);
    const ex = await blobJson();
    const file = ex && JSON.parse(ex.text);
    check(file && file.kind === 'patio-solver-reads' && file.from === 'phone' && !file.reads.history && Object.keys(file.reads.players).length >= 1 && /^patio-reads-phone-.*\.json$/.test(ex.name), 'Export reads makes a reads file (' + (ex && ex.name) + ')');
    const before = Object.keys(file.reads.players).length;
    // "The computer's" reads: the phone's plus one more player.
    const comp = JSON.parse(JSON.stringify(file));
    comp.from = 'computer';
    const someone = Object.keys(comp.reads.players)[0];
    comp.reads.players['COMP-1'] = Object.assign({}, comp.reads.players[someone], { name: 'FromComputer' });
    comp.reads.seen = Object.assign({}, comp.reads.seen, { 'COMP-1': { names: ['FromComputer'], first: Date.now() - 864e5, last: Date.now() + 1000 } });
    await page.locator('#ps-file').setInputFiles({ name: 'patio-reads-computer-test.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(comp)) });
    check(await waitFor(/Replace this phone's reads/), 'Import of a reads file asks before replacing', await text());
    await page.screenshot({ path: path.join(out, 'mobile_reads_import.png') });
    await click('[data-a="replaceReads"]');
    check(await waitFor(new RegExp('Reads replaced with the computer\'s: ' + (before + 1) + ' players')), 'Replace puts the computer\'s reads here', await text());
    check(new RegExp((before + 1) + ' players on this phone').test(await text()), 'the phone now reads ' + (before + 1) + ' players');
    // A hand-log file is not taken as reads: its hands go into the log (and the reads are rebuilt).
    await click('[data-a="log"]');
    check(await waitFor(/New hands \(\d+\)/), 'Hand log lists the new hands', await text());
    await click('[data-a="logNew"]');
    check(await waitFor(/Save to Files/), 'New hands makes a file to save');
    const lg = await blobJson();
    const hands = lg && JSON.parse(lg.text);
    check(Array.isArray(hands) && hands.length >= 1 && hands[0].raw && /^patio-hand-log-/.test(lg.name), 'the hand-log file holds the hands with raw events (' + (hands && hands.length) + ', ' + (lg && lg.name) + ')');
    const dl = page.waitForEvent('download', { timeout: 5000 }).catch(() => null);
    await click('a[data-a="saveFile"]');
    const d = await dl;
    check(d && d.suggestedFilename() === lg.name, 'Save to Files downloads it');
    check(await waitFor(/Saved: \d+ hand/), 'the panel notes the save', await text());
    await page.screenshot({ path: path.join(out, 'mobile_log_saved.png') });
    // Everything stays over a reload (IndexedDB), and nothing is left in localStorage.
    await page.waitForTimeout(1800);
    await page.reload();
    await page.addScriptTag({ content: us });
    await page.waitForTimeout(1200);
    if (await sr("return r.querySelector('.bd').style.display === 'none'")) await click('[data-a="toggle"]');
    await click('[data-a="reads"]');
    check(await waitFor(new RegExp((before + 1) + ' players on this phone')), 'the replaced reads are still there after a reload', await text());
    check(await page.evaluate(() => localStorage.getItem('patioSolverDb') == null), 'no reads in localStorage');
    await click('[data-a="log"]');
    check(await waitFor(/No new hands since the last export|New hands \(1\)/), 'the export mark is kept over a reload', await text());
    // An older version's reads in localStorage move to IndexedDB on the first start.
    const ctx2 = await browser.newContext({ ...devices['iPhone 13'] });
    await ctx2.route('https://pokerpatio.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><body></body></html>' }));
    const p2 = await ctx2.newPage();
    p2.on('pageerror', (e) => errs.push(String(e)));
    await p2.goto('https://pokerpatio.com/mp?game=test');
    await p2.evaluate((db) => localStorage.setItem('patioSolverDb', JSON.stringify(db)), Object.assign({}, file.reads, { history: hands }));
    await p2.addScriptTag({ content: us });
    await p2.waitForTimeout(2500);
    const moved = await p2.evaluate(() => new Promise((res) => {
      const q = indexedDB.open('patio-solver-phone', 1);
      q.onsuccess = () => { const g = q.result.transaction('kv').objectStore('kv').getAllKeys(); g.onsuccess = () => res({ keys: g.result.length, ls: localStorage.getItem('patioSolverDb') }); };
      q.onerror = () => res(null);
    }));
    check(moved && moved.ls == null && moved.keys >= 1 + hands.length, 'older reads move from localStorage to IndexedDB (' + JSON.stringify(moved && { keys: moved.keys, left: moved.ls != null }) + ')');
    await ctx2.close();
  }
  // expand and screenshot the last advice state
  console.log(await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText));
  console.log('ERRORS', errs);
  await browser.close();
})();
