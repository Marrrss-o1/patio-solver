// Loads the real extension in Chromium on a fake pokerpatio.com page and replays
// recorded hook messages into it. Usage: node test/harness-extension.js <fixture.json> [screenshotIndexes]
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const path = require('path');
  const ext = path.join(__dirname, '..', 'extension');
  const out = path.join(__dirname, 'out'); fs.mkdirSync(out, { recursive: true });
  const msgs = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
  const ctx = await chromium.launchPersistentContext(path.join(require('os').tmpdir(), 'pwprof' + Date.now()), {
    headless: false, args: ['--headless=new', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
    viewport: { width: 1280, height: 860 },
  });
  // A table URL with panels=all puts data-patio-solver-panels="all" on <html>: every panel runs, as before v1.8.63.
  await ctx.route('https://pokerpatio.com/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: `<!doctype html><html${/panels=all/.test(r.request().url()) ? ' data-patio-solver-panels="all"' : ''}><body style="background:#2d6a45;margin:0;height:100vh"><h1 style="color:#fff;font-family:sans-serif;padding:40px">fake table</h1></body></html>` }));
  const TWO = process.env.TWO;
  const tableUrl = 'https://pokerpatio.com/mp?game=test' + (TWO === 'all' ? '&panels=all' : '');
  // Playwright tells every page it is visible and has focus; the panel reads this attribute first (overlay.js).
  const focus = (p, on) => p.evaluate((v) => document.documentElement.setAttribute('data-patio-solver-focus', v), on ? '1' : '0');
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type()==='error') errs.push(m.text()); });
  await page.goto(tableUrl);
  if (TWO) await focus(page, true);
  await page.waitForTimeout(1500);
  const shots = process.argv[3] ? process.argv[3].split(',').map(Number) : [];
  // TWO=1 (v1.8.63): a second tab on the same table, as on 10 Dec. Only one panel owns the reads and the hand log at a
  // time; the other stands by. The harness moves the tab in use (focus), taps "Use this tab", and closes the owner, and
  // checks each hand is logged once, by the panel that should, with its advice, and that the reads count every hand.
  // TWO=all (v1.8.62's check, with every panel on): both log each hand, and a few seconds after the hand ends each says
  // another panel is open; then the second tab closes, the hand is played again, and the note goes.
  let page2 = null;
  if (TWO) {
    page2 = await ctx.newPage();
    page2.on('pageerror', e => errs.push('tab 2: ' + e)); page2.on('console', m => { if (m.type()==='error') errs.push('tab 2: ' + m.text()); });
    await page2.goto(tableUrl);
    await focus(page2, false);
    await page2.waitForTimeout(1500);
  }
  for (let i = 0; i < msgs.length; i++) {
    await page.evaluate(m => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, m), location.origin), msgs[i]);
    if (page2) await page2.evaluate(m => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, m), location.origin), msgs[i]);
    await page.waitForTimeout(msgs[i].ev === 'game:player_turn_started' ? +(process.env.WAIT || 3500) : 40);
    if (shots.includes(i)) await page.screenshot({ path: path.join(out, `ext_${i}.png`) });
    // PANELS=1 prints the panel after each turn (to see the advice the extension gave).
    if (process.env.PANELS && msgs[i].ev === 'game:player_turn_started') {
      console.log('--- after message ' + i + ' ---');
      console.log(await page.evaluate(() => { const h = document.getElementById('patio-solver-host'); return h ? h.shadowRoot.querySelector('.panel').innerText : 'NO PANEL'; }));
    }
  }
  const panelText = (p) => p.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
  const noted = (t) => /Another panel is on this table too/.test(t);
  if (page2 && TWO === 'all') {
    await page.waitForTimeout(5000);
    const a = await panelText(page), b = await panelText(page2);
    console.log(noted(a) && noted(b) ? 'TWO PANELS NOTED IN BOTH' : 'TWO PANELS NOT NOTED\n' + a + '\n---\n' + b);
    if (!(noted(a) && noted(b))) errs.push('two panels not noted');
    await page2.close();
    for (const m of msgs) {
      await page.evaluate(x => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? +(process.env.WAIT || 3500) : 40);
    }
    await page.waitForTimeout(5000);
    const c = await panelText(page);
    console.log(noted(c) ? 'NOTE STAYED WITH ONE PANEL' : 'NOTE GONE WITH ONE PANEL');
    if (noted(c)) errs.push('note stayed');
  } else if (page2) {
    const standing = (t) => /Patio Solver is on in another tab/.test(t);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    // The stored hands (start time, decisions with advice) and the opponents' preflop actions in the stored reads.
    const stored = () => sw.evaluate(() => new Promise((res) => chrome.storage.local.get(null, (all) => {
      const hands = Object.keys(all).filter((k) => k.startsWith('patioSolverHand:')).map((k) => ({ t: all[k].t, adv: (all[k].advice || []).length })).sort((a, b) => a.t - b.t);
      const db = all.patioSolverDb || { players: {} };
      const acts = Object.values(db.players || {}).reduce((a, r) => a + ((r.tally && (r.tally.pfFold + r.tally.pfCall + r.tally.pfRaise)) || 0), 0);
      res({ hands, acts });
    })));
    // The recording ends with the next hand's set_blinds, so the panel that owns at the end of a replay is the one the
    // gate picks for that start. `mid` runs after the first turn, while the replayed hand is being played.
    const play = async (pages, mid) => {
      let turns = 0;
      for (const m of msgs) {
        for (const p of pages) await p.evaluate(x => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m);
        await pages[0].waitForTimeout(m.ev === 'game:player_turn_started' ? +(process.env.WAIT || 3500) : 40);
        if (m.ev === 'game:player_turn_started' && !turns++ && mid) await mid();
      }
      await pages[0].waitForTimeout(1500);
    };
    const during = (label, owner, other) => async () => {
      const to = await panelText(owner), tb = await panelText(other);
      const good = !standing(to) && standing(tb);
      console.log((good ? 'OK   ' : 'FAIL ') + label + ' (during the hand): owner ' + (standing(to) ? 'STANDING BY' : 'playing') + ', other ' + (standing(tb) ? 'standing by' : 'NOT STANDING BY'));
      if (!good) { ok = false; console.log(to + '\n---\n' + tb); }
    };
    const base = await stored();
    const per = base.hands.length, perAdv = base.hands.reduce((a, h) => a + h.adv, 0), perActs = base.acts;
    console.log(`--- one panel at a time: a replay logs ${per} hands (${perAdv} decisions with advice), ${perActs.toFixed(2)} preflop actions read ---`);
    let ok = per > 0 && perAdv > 0;
    const step = async (label, owner, other, plays) => {
      const s = await stored();
      const fresh = s.hands.slice(-per);
      const adv = fresh.reduce((a, h) => a + h.adv, 0);
      const to = owner ? await panelText(owner) : '', tb = other ? await panelText(other) : '';
      const good = s.hands.length === per * plays && adv > 0 && (!owner || !standing(to)) && (!other || standing(tb)) && !noted(to) && !noted(tb);
      console.log((good ? 'OK   ' : 'FAIL ') + label + `: ${s.hands.length} hands stored (want ${per * plays}), newest with ${adv} advised decisions (a replay alone: ${perAdv}; fewer when the solve is slower than the replay's turns)` + (owner ? ', owner ' + (standing(to) ? 'STANDING BY' : 'playing') : '') + (other ? ', other ' + (standing(tb) ? 'standing by' : 'NOT STANDING BY') : ''));
      if (!good) { ok = false; console.log(to + '\n---\n' + tb); }
    };
    await step('tab 1 in use, tab 2 opened second', page, page2, 1);
    // The tab in use moves to tab 2: it takes over when the next hand starts.
    await focus(page, false); await focus(page2, true);
    // Both tabs get each event at about the same time, in either order: tab 2 hears it first here.
    await play([page2, page], during('tab 2 in use', page2, page));
    await step('tab 2 in use', page2, page, 2);
    await page.screenshot({ path: path.join(out, 'ext_two_standby.png') });
    // "Use this tab" on tab 1 while tab 2 is still the one in use: tab 1 takes the next hand.
    await page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('[data-a="useTab"]').click());
    await page.waitForTimeout(200);
    const asked = await panelText(page);
    console.log(/takes over when the next hand starts/.test(asked) ? 'OK   tapped: tab 1 waits for the next hand' : 'FAIL tapped\n' + asked);
    if (!/takes over when the next hand starts/.test(asked)) ok = false;
    await page.screenshot({ path: path.join(out, 'ext_two_tapped.png') });
    // Tab 1 plays that hand; the recording's last message (the next hand's start) goes back to tab 2, still in use.
    await play([page, page2], during('Use this tab on tab 1', page, page2));
    await step('back to tab 2, the tab in use', page2, page, 3);
    await play([page2, page], during('tab 2 in use again', page2, page));
    await step('tab 2 in use again', page2, page, 4);
    // Tab 2 closes: tab 1 takes over at once.
    await page2.close();
    page2 = null;
    await page.waitForTimeout(800);
    const freed = await panelText(page);
    console.log(!standing(freed) ? 'OK   tab 2 closed: tab 1 took over' : 'FAIL tab 2 closed\n' + freed);
    if (standing(freed)) ok = false;
    await play([page]);
    await page.waitForTimeout(4000);
    await step('tab 1 alone', page, null, 5);
    // Every hand counted once in the reads (each replay adds the same preflop actions, less the 0.3% a hand decay).
    const end = await stored();
    const want = perActs * 5;
    const near = Math.abs(end.acts - want) <= 0.04 * want;
    console.log((near ? 'OK   ' : 'FAIL ') + `reads: ${end.acts.toFixed(2)} preflop actions, about ${want.toFixed(2)} wanted`);
    if (!near) ok = false;
    console.log(ok ? 'ONE PANEL AT A TIME' : 'TWO PANELS STILL BOTH PLAY');
    if (!ok) errs.push('one panel at a time failed');
  }
  // IMPORT=<export.json> loads a hand-log export through the panel's Import button afterwards.
  if (process.env.IMPORT) {
    await page.locator('#patio-solver-host input[type=file]').setInputFiles(process.env.IMPORT.split(','));
    await page.waitForFunction(() => /Imported|Import failed/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 120000 });
  }
  // REINSTALL=1: after the replay, wipe the extension's storage as removing it does, reload, and
  // check the reads come back from the site's copy (backup.js; a save waits up to 15 s for its turn).
  if (process.env.REINSTALL) {
    await page.waitForTimeout(16000);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    await sw.evaluate(() => new Promise((res) => chrome.storage.local.clear(res)));
    await page.reload();
    await page.waitForTimeout(2500);
    // The panel stays blank until it knows the table is private: send the recording's first message.
    await page.evaluate(m => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, m), location.origin), msgs[0]);
    await page.waitForTimeout(300);
    const after = await page.evaluate(() => { const h = document.getElementById('patio-solver-host'); return h ? h.shadowRoot.querySelector('.panel').innerText : 'NO PANEL'; });
    console.log('--- after wiping the extension storage and reloading ---');
    console.log(/brought back/.test(after) ? 'RESTORED: ' + after.split('\n').find((l) => /brought back/.test(l)) : 'NOT RESTORED');
  }
  // LINK=1: the opponent comes back on a new account id under the same name. The panel asks
  // "Same player?"; the harness says yes, checks the reads are joined (also after a reload), then splits them.
  if (process.env.LINK) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    const opp = msgs.find((m) => m.snap).snap.players.find((p) => p.authUserId !== msgs.find((m) => m.snap).snap.heroAuthId).authUserId;
    const again = JSON.parse(JSON.stringify(msgs).split(`"authUserId":"${opp}"`).join('"authUserId":"NEW-ID"'));
    const upTo = again.findIndex((m) => m.ev === 'game:stage_began' && m.data && m.data.stageType === 'set_blinds');
    const send = async (list) => { for (const m of list) { await page.evaluate(x => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m); await page.waitForTimeout(40); } };
    await send(again.slice(0, upTo + 1));
    await page.waitForTimeout(300);
    const asked = await text();
    console.log('--- new account, same name ---');
    console.log(/Same player as the older read/.test(asked) ? 'ASKED: ' + asked.split('\n').find((l) => /older read/.test(l)) : 'NOT ASKED');
    await click('[data-a="linkYes"]');
    await page.waitForTimeout(300);
    const joined = await text();
    console.log(/Reads joined/.test(joined) && /Reads from 2 accounts/.test(joined) ? 'JOINED: ' + joined.split('\n').find((l) => /Reads joined/.test(l)) : 'NOT JOINED\n' + joined);
    await page.waitForTimeout(1000);
    await page.reload();
    await page.waitForTimeout(2500);
    await send(again.slice(0, upTo + 1));
    await page.waitForTimeout(300);
    const kept = await text();
    console.log(/Reads from 2 accounts/.test(kept) && !/older read/.test(kept) ? 'KEPT AFTER RELOAD' : 'LOST AFTER RELOAD\n' + kept);
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(out, 'ext_links.png') });
    await click('[data-a="unlink"]');
    await page.waitForTimeout(300);
    const split = await text();
    console.log(/Split:/.test(split) && !/Reads from 2 accounts/.test(split) ? 'SPLIT: ' + split.split('\n').find((l) => /Split:/.test(l)) : 'NOT SPLIT\n' + split);
    // The old account, now on its own read and not at the table, is listed under "Recent, not at the table" with a
    // picker; joining it there to the new account's read works like joining a seated player (v1.8.43).
    if (!/Recent, not at the table|Joined reads add/i.test(await text())) { await click('[data-a="links"]'); await page.waitForTimeout(200); }
    const recent = await page.evaluate((o) => { const r = document.getElementById('patio-solver-host').shadowRoot; return { sec: /Recent, not at the table/i.test(r.querySelector('.panel').innerText), sel: !!r.querySelector(`select[data-a="linkPick"][data-id="${o}"]`) }; }, opp);
    console.log(recent.sec && recent.sel ? 'RECENT LISTED' : 'RECENT NOT LISTED ' + JSON.stringify(recent));
    if (recent.sel) {
      await page.evaluate((o) => { const sel = document.getElementById('patio-solver-host').shadowRoot.querySelector(`select[data-a="linkPick"][data-id="${o}"]`); sel.value = 'NEW-ID'; sel.dispatchEvent(new Event('change', { bubbles: true })); }, opp);
      await page.waitForTimeout(300);
      const rj = await text();
      console.log(/Reads joined/.test(rj) ? 'RECENT JOINED: ' + rj.split('\n').find((l) => /Reads joined/.test(l)) : 'RECENT NOT JOINED\n' + rj);
    }
  }
  // WHO=1: the opponent plays 11 more hands (so their read has 10+), then a new account under another name sits in
  // their seat. The panel asks "Who is this?" with the old read to tap; the harness taps it and checks the join.
  if (process.env.WHO) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    const snap0 = msgs.find((m) => m.snap).snap;
    const oppP = snap0.players.find((p) => p.authUserId !== snap0.heroAuthId);
    const send = async (list, ms) => { for (const m of list) { await page.evaluate(x => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m); await page.waitForTimeout(ms); } };
    for (let k = 0; k < 11; k++) await send(msgs, 5);
    const again = JSON.parse(JSON.stringify(msgs).split(`"authUserId":"${oppP.authUserId}"`).join('"authUserId":"WHO-ID"').split(`"name":"${oppP.name}"`).join('"name":"Newbie77"'));
    const upTo = again.findIndex((m) => m.ev === 'game:stage_began' && m.data && m.data.stageType === 'set_blinds');
    await send(again.slice(0, upTo + 1), 40);
    await page.waitForTimeout(300);
    const asked = await text();
    console.log('--- new account, another name ---');
    const line = asked.split('\n').find((l) => /Who is this/.test(l));
    console.log(line && asked.includes(oppP.name + ' (') ? 'WHO ASKED: ' + line : 'WHO NOT ASKED\n' + asked);
    await page.screenshot({ path: path.join(out, 'ext_who.png') });
    await click('[data-a="linkYes"]');
    await page.waitForTimeout(300);
    const joined = await text();
    console.log(/Reads joined/.test(joined) && !/Who is this/.test(joined) ? 'WHO JOINED: ' + joined.split('\n').find((l) => /Reads joined/.test(l)) : 'WHO NOT JOINED\n' + joined);
  }
  // MARK=1: Mark mode (v1.8.56). In Link reads the harness taps "This is Mark" on the opponent, checks the panel says
  // Mark mode is on and badges him in the reads, replays the hand and checks the advice carries the badge, then turns
  // it off and checks the badge goes.
  if (process.env.MARK) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    const has = (sel) => page.evaluate((q) => !!document.getElementById('patio-solver-host').shadowRoot.querySelector(q), sel);
    const snap0 = msgs.find((m) => m.snap).snap;
    const opp = snap0.players.find((p) => p.authUserId !== snap0.heroAuthId).authUserId;
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    const before = await text();
    console.log('--- Mark mode ---');
    console.log(/nobody is tagged as Mark yet/.test(before) && await has(`[data-a="markSet"][data-id="${opp}"]`) ? 'MARK OFFERED' : 'MARK NOT OFFERED\n' + before);
    await click(`[data-a="markSet"][data-id="${opp}"]`);
    await page.waitForTimeout(300);
    const on = await text();
    console.log(/Mark mode on:/.test(on) && await has('[data-a="markOff"]') ? 'MARK ON: ' + on.split('\n').find((l) => /Mark mode on:/.test(l)) : 'MARK NOT ON\n' + on);
    await page.screenshot({ path: path.join(out, 'ext_mark_links.png') });
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    for (const m of msgs) {
      await page.evaluate(x => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? +(process.env.WAIT || 3500) : 40);
      if (m.ev === 'game:player_turn_started' && m.data && m.data.playerID === snap0.players.find((p) => p.authUserId === snap0.heroAuthId).id) break;
    }
    const badges = await page.evaluate(() => { const r = document.getElementById('patio-solver-host').shadowRoot; return { opp: [...r.querySelectorAll('.opp .badge')].some((b) => /Mark mode/.test(b.textContent)), act: [...r.querySelectorAll('.act .badge')].some((b) => /Mark mode/.test(b.textContent)) }; });
    console.log(badges.opp ? 'MARK BADGE IN READS' : 'NO MARK BADGE IN READS');
    console.log(badges.act ? 'MARK BADGE ON ADVICE' : 'NO MARK BADGE ON ADVICE (no fresh advice on this replay?)');
    await page.screenshot({ path: path.join(out, 'ext_mark.png') });
    await click('[data-a="links"]');
    await page.waitForTimeout(200);
    await click('[data-a="markOff"]');
    await page.waitForTimeout(300);
    const off = await text();
    const offBadge = await page.evaluate(() => [...document.getElementById('patio-solver-host').shadowRoot.querySelectorAll('.opp .badge')].some((b) => /Mark mode/.test(b.textContent)));
    console.log(/Mark mode off:/.test(off) && !offBadge ? 'MARK OFF' : 'MARK NOT OFF\n' + off);
  }
  // PICKS=1 (v1.9.0): the friend model's decisions are logged with both models' EVs and its own likely hands, and the
  // panel shows them; "Old picks" in the footer gives the advice without it, is logged as such and is kept over a reload.
  if (process.env.PICKS) {
    const sr = (body, arg) => page.evaluate(([b, a]) => new Function('r', 'a', b)(document.getElementById('patio-solver-host').shadowRoot, a), [body, arg]);
    const check = (ok, what, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + what); if (!ok) { errs.push('picks: ' + what); if (extra) console.log(extra); } };
    const worker = async () => ctx.serviceWorkers()[0] || ctx.waitForEvent('serviceworker');
    const hands = async () => (await worker()).evaluate(() => new Promise((res) => chrome.storage.local.get(null, (all) => res(Object.keys(all).filter((k) => k.startsWith('patioSolverHand:')).map((k) => all[k]).sort((a, b) => a.t - b.t)))));
    const near = (x, y) => Math.abs(x - y) < 0.02;
    await page.waitForTimeout(1200);
    const first = await hands(), now = first[first.length - 1].advice.filter((a) => a.street >= 3), on = now.filter((a) => a.solve === 'policy');
    console.log('--- friend model ---\n' + now.map((a) => `${a.street} ${a.text} ${a.ev} ${a.solve} ${JSON.stringify(a.policy)}`).join('\n'));
    check(on.length > 0, 'the friend model decided a street after the flop', JSON.stringify(now));
    check(on.every((a) => a.policy.acts.length > 1 && a.policy.acts.every((q) => q.length === 5) && a.policy.acts.some((q) => q[0] === a.kind && near(q[1], a.amount) && near(q[0] === 'fold' ? 0 : a.policy.w * q[2] + (1 - a.policy.w) * q[3], a.ev))), 'the logged EV is the two models\' EVs mixed', JSON.stringify(on));
    const ver = require('../package.json').version, one = "return [...r.querySelectorAll('.kv span:nth-child(odd)')].filter((e) => e.getClientRects().length !== 1 || e.offsetHeight > 1.6 * parseFloat(getComputedStyle(e).fontSize)).map((e) => e.textContent)";
    check(first[first.length - 1].by === 'computer ' + ver && now.every((a) => a.ms > 0 && a.wait > 0), 'the hand log names the panel, its version and the solver\'s own time', JSON.stringify([first[first.length - 1].by, now.map((a) => [a.ms, a.wait])]));
    check((await sr(one)).length === 0, 'the labels of a decision stay on one line', JSON.stringify(await sr(one)));
    check(await sr("return r.querySelector('select[data-a=\"picks\"]').value") === 'new', 'the panel starts on the friend model');
    await sr("const s = r.querySelector('select[data-a=\"picks\"]'); s.value = 'old'; s.dispatchEvent(new Event('change', { bubbles: true }))");
    for (const m of msgs) {
      await page.evaluate((x) => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, x), location.origin), m);
      await page.waitForTimeout(m.ev === 'game:player_turn_started' ? +(process.env.WAIT || 3500) : 40);
    }
    await page.waitForTimeout(1200);
    const all = await hands(), old = all[all.length - 1].advice.filter((a) => a.street >= 3);
    check(all.length === first.length + 1 && old.length === now.length && old.every((a) => a.solve !== 'policy' && a.policy && a.policy.off === 'old picks'), 'Old picks: the same decisions without it, logged as such', JSON.stringify(old));
    await page.screenshot({ path: path.join(out, 'ext_oldpicks.png') });
    await page.reload(); await page.waitForTimeout(2500);
    await page.evaluate((m) => window.postMessage(Object.assign({ source: 'patio-solver-hook' }, m), location.origin), msgs[0]);
    await page.waitForTimeout(300);
    check(await sr("return r.querySelector('select[data-a=\"picks\"]').value") === 'old', 'the choice is kept over a reload');
    await sr("const s = r.querySelector('select[data-a=\"picks\"]'); s.value = 'new'; s.dispatchEvent(new Event('change', { bubbles: true }))");
  }
  // EXPORT=1: "Hand log" opens the export list; "New hands" downloads the hands since the last
  // export (here every replayed hand), one per line; a session's button downloads that session.
  if (process.env.EXPORT) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    const grab = async (sel) => {
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click(sel)]);
      const file = path.join(out, dl.suggestedFilename());
      await dl.saveAs(file);
      const body = fs.readFileSync(file, 'utf8');
      const hands = JSON.parse(body);
      return { name: dl.suggestedFilename(), hands, lines: body.split('\n').length, bytes: body.length };
    };
    await page.waitForTimeout(1200); // the hand's save
    await click('[data-a="log"]');
    await page.waitForFunction(() => /New hands \(|No new hands/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 10000 });
    console.log('--- hand log list ---');
    console.log((await text()).split('\n').filter((l) => /stored|New hands|Everything|Sessions|·/.test(l)).join('\n'));
    await page.screenshot({ path: path.join(out, 'ext_handlog.png') });
    const a = await grab('[data-a="logNew"]');
    const ok = a.hands.length > 0 && a.hands.every((h) => h.t && h.log) && a.lines === a.hands.length + 3 && /^patio-hand-log-\d{4}-\d\d-\d\d-\d{4}-to-/.test(a.name);
    console.log((ok ? 'EXPORTED NEW: ' : 'BAD EXPORT: ') + `${a.name}, ${a.hands.length} hands, ${a.bytes} bytes`);
    await page.waitForFunction(() => /Saved patio-hand-log/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 10000 });
    // The newest hand ended under a minute ago, so it stays new for the next export.
    const after = await text();
    console.log(/New hands \(1\)/.test(after) ? 'NEWEST HAND STAYS NEW' : 'MARK WRONG\n' + after);
    const b = await grab('[data-a="logSession"]');
    console.log(b.hands.length === a.hands.length ? 'EXPORTED SESSION: ' + b.name : 'BAD SESSION EXPORT: ' + b.hands.length);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const mark = await sw.evaluate(() => new Promise((res) => chrome.storage.local.get('patioSolverLogMark', res)));
    console.log('MARK ' + JSON.stringify(mark));
  }
  // READS=1 (v1.8.51): "Export reads" downloads the reads alone; Import of a reads file (here "the phone's": the same
  // reads plus one player) asks first, and "Replace these reads" puts them in place, kept over a reload.
  if (process.env.READS) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    const check = (ok, what, extra) => { console.log((ok ? 'OK   ' : 'FAIL ') + what); if (!ok) { errs.push('reads: ' + what); if (extra) console.log(extra); } };
    await page.waitForTimeout(1200);
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), click('[data-a="exportReads"]')]);
    const file = path.join(out, dl.suggestedFilename());
    await dl.saveAs(file);
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const n = Object.keys(data.reads.players).length;
    check(data.kind === 'patio-solver-reads' && data.from === 'computer' && !data.reads.history && n >= 1 && /^patio-reads-computer-/.test(dl.suggestedFilename()), 'Export reads downloads a reads file (' + dl.suggestedFilename() + ', ' + n + ' players)');
    const phone = JSON.parse(JSON.stringify(data));
    phone.from = 'phone';
    const k0 = Object.keys(phone.reads.players)[0];
    phone.reads.players['PHONE-1'] = Object.assign({}, phone.reads.players[k0], { name: 'FromPhone' });
    const pf = path.join(out, 'patio-reads-phone-test.json');
    fs.writeFileSync(pf, JSON.stringify(phone));
    await page.locator('#patio-solver-host input[type=file]').setInputFiles(pf);
    await page.waitForFunction(() => /Replace these reads/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 10000 }).catch(() => null);
    check(/reads from the phone/.test(await text()), 'Import of a reads file asks first', await text());
    await page.screenshot({ path: path.join(out, 'ext_reads_import.png') });
    await click('[data-a="replaceReads"]');
    await page.waitForTimeout(300);
    check(new RegExp("Reads replaced with the phone's: " + (n + 1) + ' players').test(await text()), 'Replace these reads puts the phone\'s reads here', await text());
    await page.waitForTimeout(1500);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const stored = await sw.evaluate(() => new Promise((res) => chrome.storage.local.get('patioSolverDb', (o) => res(Object.keys((o.patioSolverDb || {}).players || {})))));
    check(stored.includes('PHONE-1') && stored.length === n + 1, 'the replaced reads are stored (' + stored.length + ' players)');
  }
  // LEAVEOUT=1: "Leave out" on the session (v1.8.47) takes its hands out of the reads; "Put back" puts them in again.
  if (process.env.LEAVEOUT) {
    const text = () => page.evaluate(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText);
    const click = (sel) => page.evaluate((q) => document.getElementById('patio-solver-host').shadowRoot.querySelector(q).click(), sel);
    let [sw] = ctx.serviceWorkers();
    if (!sw) sw = await ctx.waitForEvent('serviceworker');
    const reads = () => sw.evaluate(() => new Promise((res) => chrome.storage.local.get('patioSolverDb', (x) => res(x.patioSolverDb))));
    const hands = (db) => Object.values(db.players).map((r) => r.tally.pfFold + r.tally.pfCall + r.tally.pfRaise).reduce((a, b) => a + b, 0);
    await page.waitForTimeout(1200); // the hand's save
    const before = await reads();
    await click('[data-a="log"]');
    await page.waitForFunction(() => document.getElementById('patio-solver-host').shadowRoot.querySelector('[data-a="leaveOut"]'), null, { timeout: 10000 });
    await click('[data-a="leaveOut"]');
    console.log(/Sure\? Click again/.test(await text()) ? 'ASKS FIRST' : 'NO CONFIRM');
    await click('[data-a="leaveOut"]');
    await page.waitForFunction(() => /Left out|failed/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 30000 });
    await page.screenshot({ path: path.join(out, 'ext_leaveout.png') });
    const t1 = await text();
    console.log('--- after Leave out ---');
    console.log(t1.split('\n').filter((l) => /Left out|left out|failed/.test(l)).join('\n'));
    await page.waitForTimeout(500);
    const mid = await reads();
    console.log(`LEFT OUT: ranges ${JSON.stringify((mid.leftOut || []).map((r) => [r.from, r.to]))}, hands in the reads ${hands(before).toFixed(2)} -> ${hands(mid).toFixed(2)}`);
    await click('[data-a="putBack"]');
    await click('[data-a="putBack"]');
    await page.waitForFunction(() => /Put back|failed/.test(document.getElementById('patio-solver-host').shadowRoot.querySelector('.panel').innerText), null, { timeout: 30000 });
    await page.waitForTimeout(500);
    const back = await reads();
    // Entry times come back a few ms off (the replay runs on the hand's recorded clock).
    const noTimes = (x) => JSON.stringify(x, (k, v) => (k === 'at' || k === 't' ? undefined : v));
    const same = noTimes(back.players) === noTimes(before.players);
    if (process.env.DUMP) fs.writeFileSync(path.join(out, 'leaveout-reads.json'), JSON.stringify({ before: before.players, back: back.players }));
    console.log(`PUT BACK: ranges ${(back.leftOut || []).length}, hands ${hands(back).toFixed(2)}, reads ${same ? 'as before (entry times aside)' : 'DIFFERENT'}`);
  }
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(out, 'ext_end.png') });
  const panel = await page.evaluate(() => { const h = document.getElementById('patio-solver-host'); return h ? h.shadowRoot.querySelector('.panel').innerText : 'NO PANEL'; });
  console.log(panel); console.log('ERRORS', errs);
  await ctx.close();
})();
