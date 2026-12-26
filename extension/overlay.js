// The on-screen panel. Receives table events from hook.js, keeps reads on every
// player, and asks the solver (background.js) for advice when it's your turn.
(function () {
  'use strict';
  if (window.__patioSolverOverlay) return;
  window.__patioSolverOverlay = true;

  const TEST = globalThis.__PS_TEST || null; // used only for in-page testing
  // chrome.storage.local, with failures reported (a full or broken store used to drop saves
  // without a word). TEST.area replaces it in tests.
  const settle = (res) => () => {
    const err = chrome.runtime.lastError;
    res(err ? { ok: false, error: err.message || String(err) } : { ok: true });
  };
  const call = (fn) => new Promise((res) => {
    try { fn(res); } catch (e) { res({ ok: false, error: (e && e.message) || String(e) }); }
  });
  // Reads answer null when they fail, so a failed read is never taken for empty storage.
  const read = (fn) => new Promise((res) => {
    try { fn((v) => res(chrome.runtime.lastError ? null : v)); } catch (e) { res(null); }
  });
  const local = TEST ? TEST.area : {
    get: (keys) => read((cb) => chrome.storage.local.get(keys, (v) => cb(v || {}))),
    set: (items) => call((res) => chrome.storage.local.set(items, settle(res))),
    remove: (keys) => call((res) => chrome.storage.local.remove(keys, settle(res))),
    keys: chrome.storage.local.getKeys ? () => read((cb) => chrome.storage.local.getKeys((k) => cb(k || []))) : null,
  };
  let saveError = null; // shown on the panel until a save works again
  const noteSaved = (r) => {
    const err = r && !r.ok ? r.error || 'unknown error' : null;
    if (err !== saveError) { saveError = err; render(); }
    return r;
  };
  const store = {
    get: (k) => local.get(k).then((v) => (v || {})[k]),
    set: (k, v) => local.set({ [k]: v }).then(noteSaved),
  };
  const analyze = TEST ? TEST.analyze : (input, guess) => new Promise((res) => {
    try {
      chrome.runtime.sendMessage({ type: 'analyze', input, guess }, (r) => {
        if (chrome.runtime.lastError) res({ ok: false, error: chrome.runtime.lastError.message });
        else res(r || { ok: false, error: 'No answer from the solver.' });
      });
    } catch (e) {
      res({ ok: false, error: 'Extension was reloaded. Refresh this page.' });
    }
  });

  const DB_KEY = 'patioSolverDb';
  const UI_KEY = 'patioSolverUi';
  // Reads under DB_KEY, each hand of the log under its own key (handlog.js). Made afresh each time this panel takes
  // over the reads (boot), since another panel may have saved in between.
  let handLog = PatioHandLog.create(local, DB_KEY);
  // A copy of the reads in the site's own storage, which survives removing the extension (backup.js).
  const backupArea = TEST && TEST.backupArea ? TEST.backupArea : PatioBackup.idbArea('patio-solver', 'kv');
  let backup = PatioBackup.create(backupArea, TEST && TEST.backupOpts);
  // Only the panel that owns the reads saves (one panel at a time, gate below).
  const saveDb = () => {
    if (!tracker || (gate && !gate.owner)) return null;
    backup.save(tracker.db).catch(() => null);
    return handLog.save(tracker.db).then(noteSaved);
  };

  // One panel at a time (v1.8.63, handlog.js onePanel): two tabs on the table each solved every decision on this
  // computer, logged every hand and saved their reads over each other's. The panel holding the lock owns the reads and
  // the hand log; another stands by (standbyWhy) until a hand starts with it in the window you're using, or its "Use
  // this tab" was tapped, or the owner isn't at this table; then it loads the reads afresh (boot) and plays that hand.
  // Events that come while it decides or loads wait in `pending`. Test pages: data-patio-solver-focus="1|0" on <html>
  // says whether this tab has focus (Playwright tells every page it has), data-patio-solver-panels="all" runs every
  // panel as before.
  let gate = null;
  let standbyWhy = null; // null while this panel owns the reads (or hasn't heard yet)
  let claiming = false, booting = false, pending = [], lastSnap = null, bootGen = 0;
  const htmlAttr = (k) => document.documentElement.getAttribute(k);
  const tableKey = () => { try { return new URLSearchParams(location.search).get('game') || location.pathname; } catch (e) { return location.pathname; } };
  const usingThisWindow = () => {
    const f = htmlAttr('data-patio-solver-focus');
    if (f != null) return f === '1';
    return document.visibilityState === 'visible' && document.hasFocus();
  };
  // Two panels on one table (10 Dec from 22:08, most likely two tabs) each solve every decision on this computer and log
  // every hand twice. A few seconds after a hand ends, a copy of it in storage from the other panel says so
  // (handlog.js copiesOf); the next hand without one takes the note away.
  let twoPanels = false;
  const COPY_CHECK_MS = 4000;
  function checkCopies() {
    if (!tracker) return;
    const h = tracker.db.history || [];
    handLog.copiesOf(h.slice(-1)).then((n) => {
      if (n == null || (n > 0) === twoPanels) return;
      twoPanels = n > 0;
      render();
    }).catch(() => null);
  }

  let tracker = null;
  let ui = { tableStyle: 'typical', x: null, y: 80, collapsed: false, showOptions: true, showLinks: false, showLog: false, picks: 'new' };
  let status = 'Connecting to the table…';
  let importNote = '', importing = false;
  let pendingReads = null; // a reads file picked in Import, waiting for a click on "Replace these reads"
  let linkNote = ''; // the last link answer (or why a link was refused)
  let markNote = '', markNoteHands = 0; // Mark mode's first-start pick, shown for a couple of hands (v1.8.56)
  let advice = null; // { result, ctx, forHandStreet, stale }
  let thinking = false;
  let blocked = false;
  let hookProblem = null; // hook.js watchdog: 'nosocket' | 'silent' | null
  let reqId = 0;

  // Bets and raises well under the advised size (the tracker's sizeRatio: chips hero put in over
  // the advised chips). In the simulator, betting 0.4x the advice with 4 in 10 strong hands, as on
  // 1 Nov, cost about 87 bb/100. Shown under the advice it answered, and counted for the session.
  const SMALL_SIZE = 0.6;
  const sizing = { n: 0, small: 0, note: null };
  const sizeSeen = new WeakSet();
  function checkSize() {
    const h = tracker && tracker.hand;
    if (!h || !h.advice) return;
    for (const a of h.advice) {
      if (a.sizeRatio == null || sizeSeen.has(a)) continue;
      sizeSeen.add(a);
      sizing.n++;
      if (a.sizeRatio < SMALL_SIZE && a.amount > 0) {
        sizing.small++;
        sizing.note = `Smaller than advised: you put in ${money(a.amount * a.sizeRatio)} of the advised ${money(a.amount)}.`;
      } else sizing.note = null;
    }
  }

  // ---------- formatting ----------
  const money = (x) => '$' + Math.round(x).toLocaleString('en-US');
  const pct = (x) => (x == null ? '–' : Math.round(x * 100) + '%');
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const SUITSYM = { c: '♣', d: '♦', h: '♥', s: '♠' };
  const cardHtml = (c) => `<span class="cd ${c[1] === 'h' || c[1] === 'd' ? 'red' : ''}">${c[0] === 'T' ? '10' : c[0]}${SUITSYM[c[1]]}</span>`;

  // Raises read the way the site's raise box takes them: the chips on top of the call ("raise by"),
  // with the street total after it. On Poker Patio, raise 3 facing a bet of 2 makes the bet 5.
  function actionParts(sc, heroStageBet, toCall) {
    if (!sc) return { main: '' };
    if (sc.kind === 'fold') return { main: 'Fold' };
    if (sc.kind === 'check') return { main: 'Check' };
    if (sc.kind === 'call') return { main: 'Call ' + money(sc.amount) };
    if (sc.kind === 'allin') return { main: sc.amount <= toCall + 1e-9 ? 'Call all-in ' + money(sc.amount) : 'All-in ' + money(heroStageBet + sc.amount) };
    if (sc.kind === 'bet' && heroStageBet <= 0) return { main: 'Bet ' + money(sc.amount) };
    const to = Math.round(heroStageBet + sc.amount);
    return { main: 'Raise by ' + money(to - Math.round(heroStageBet + toCall)), to: money(to) };
  }
  function actionText(sc, heroStageBet, toCall) {
    const a = actionParts(sc, heroStageBet, toCall);
    return a.to ? a.main + ' (to ' + a.to + ')' : a.main;
  }
  function actionHtml(sc, heroStageBet, toCall) {
    const a = actionParts(sc, heroStageBet, toCall);
    return esc(a.main) + (a.to ? ' <span class="to">to ' + esc(a.to) + '</span>' : '');
  }
  // A row of "All options": the action, then the raise's total, size and play share, muted.
  // `why`: the rule that keeps it from being the advice though it shows more value.
  function optionHtml(sc, heroStageBet, toCall, why) {
    const a = actionParts(sc, heroStageBet, toCall);
    const notes = [a.to && 'to ' + a.to, sc.sizeLabel && sc.sizeLabel !== 'raise' && sc.sizeLabel, why].filter(Boolean);
    if (sc.freq != null) notes.push((notes.length ? '' : '· ') + 'play ' + pct(sc.freq));
    return esc(a.main) + (notes.length ? ' <span class="muted">' + esc(notes.join(' · ')) + '</span>' : '');
  }
  function tone(sc) {
    if (!sc) return '';
    if (sc.kind === 'fold') return 'fold';
    if (sc.kind === 'check' || sc.kind === 'call') return 'passive';
    return 'aggr';
  }

  // ---------- DOM ----------
  const host = document.createElement('div');
  host.id = 'patio-solver-host';
  host.style.cssText = 'position:fixed;z-index:2147483646;top:0;left:0;width:0;height:0;';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `
  <style>
    :host { all: initial; }
    .panel { position: fixed; width: 300px; max-height: calc(100vh - 20px); overflow: auto;
      background: rgba(18,22,20,.94); color: #eef2ef; border: 1px solid rgba(255,255,255,.14);
      border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,.45);
      font: 13px/1.4 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
    .hd { display: flex; align-items: center; gap: 8px; padding: 8px 10px; cursor: move; user-select: none;
      border-bottom: 1px solid rgba(255,255,255,.08); }
    .hd b { font-size: 13px; letter-spacing: .02em; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: #777; flex: none; }
    .dot.live { background: #3fcf6e; } .dot.turn { background: #ffcc33; box-shadow: 0 0 8px #ffcc33; } .dot.bad { background: #ff6b6b; }
    .hd .sp { flex: 1; }
    .btn { background: rgba(255,255,255,.08); color: inherit; border: 0; border-radius: 6px; padding: 3px 8px;
      font: inherit; font-size: 12px; cursor: pointer; }
    .btn:hover { background: rgba(255,255,255,.16); }
    .bd { padding: 10px; display: flex; flex-direction: column; gap: 10px; }
    .status { color: #aab3ad; font-size: 12px; }
    .rec { border-radius: 10px; padding: 10px 12px; background: rgba(255,255,255,.06); }
    .rec .act { font-size: 22px; font-weight: 700; line-height: 1.15; }
    .rec .act .to { font-size: 13px; font-weight: 500; color: #95a09a; }
    .rec.aggr .act { color: #4be08a; } .rec.passive .act { color: #6cb8ff; } .rec.fold .act { color: #ff7a7a; }
    .rec .sub { color: #c4ccc6; font-size: 12px; margin-top: 3px; }
    .rec.stale { opacity: .45; }
    .badge { display: inline-block; font-size: 11px; padding: 1px 6px; border-radius: 99px; background: rgba(255,204,51,.18); color: #ffd866; margin-left: 6px; vertical-align: middle; }
    .hand { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
    .cd { display: inline-block; background: #f4f4f0; color: #111; border-radius: 4px; padding: 0 4px; font-weight: 700; font-size: 12px; }
    .cd.red { color: #c81e1e; }
    .muted { color: #95a09a; font-size: 12px; }
    .kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; font-size: 12px; }
    .kv span:nth-child(odd) { white-space: nowrap; }
    .kv span:nth-child(even) { text-align: right; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; }
    td { padding: 2px 0; font-variant-numeric: tabular-nums; }
    td:last-child { text-align: right; }
    tr.best td { color: #fff; font-weight: 700; }
    .neg { color: #ff9a9a; } .pos { color: #8ff0b4; }
    .sec { font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #8c968f; margin-bottom: 4px; }
    .opp { padding: 6px 0; border-top: 1px solid rgba(255,255,255,.06); }
    .opp:first-of-type { border-top: 0; }
    .opp .nm { font-weight: 600; }
    .opp .ty { font-size: 11px; padding: 1px 6px; border-radius: 99px; background: rgba(255,255,255,.1); margin-left: 4px; }
    .opp .tip { color: #aab3ad; font-size: 11.5px; margin-top: 2px; }
    .ft { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; padding: 8px 10px; border-top: 1px solid rgba(255,255,255,.08); }
    select { background: rgba(255,255,255,.08); color: inherit; border: 0; border-radius: 6px; padding: 3px 4px; font: inherit; font-size: 12px; }
    select option { color: #111; }
    .ask { border-radius: 10px; padding: 8px 10px; background: rgba(255,204,51,.12); border: 1px solid rgba(255,204,51,.35); font-size: 12px; }
    .ask .row { display: flex; gap: 6px; margin-top: 6px; flex-wrap: wrap; }
    .lk { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 4px 0; border-top: 1px solid rgba(255,255,255,.06); font-size: 12px; }
    .lk:first-of-type { border-top: 0; }
    .lk select { max-width: 180px; }
    .spin { display: inline-block; width: 10px; height: 10px; border: 2px solid rgba(255,255,255,.25); border-top-color: #fff; border-radius: 50%; animation: s .8s linear infinite; vertical-align: -1px; margin-right: 6px; }
    @keyframes s { to { transform: rotate(360deg); } }
  </style>
  <div class="panel">
    <div class="hd"><span class="dot"></span><b>Patio Solver</b><span class="sp"></span>
      <button class="btn" data-a="collapse">–</button></div>
    <div class="bd"></div>
    <div class="ft">
      <span class="muted">Table</span>
      <select data-a="style"><option value="tight">Tight</option><option value="typical">Typical</option><option value="loose">Loose</option></select>
      <select data-a="picks" title="Friend model: your best play against how your friends really play each hand. Old picks: the advice as it was before it."><option value="new">Friend model</option><option value="old">Old picks</option></select>
      <span class="sp" style="flex:1"></span>
      <button class="btn" data-a="log" title="Download the hands since your last export, one session, or every stored hand">Hand log</button>
      <button class="btn" data-a="links" title="Join the reads of a friend who came back on a new account, or split them again">Link reads</button>
      <button class="btn" data-a="exportReads" title="Save these reads to a file for the phone's panel (Import there)">Export reads</button>
      <button class="btn" data-a="import" title="Load a reads file (Export reads on the phone) to replace these reads, or hand-log exports to add their hands and rebuild the reads">Import</button>
      <button class="btn" data-a="reset">Reset reads</button>
      <input type="file" accept=".json,application/json" multiple style="display:none">
    </div>
  </div>`;
  const panel = root.querySelector('.panel');
  const body = root.querySelector('.bd');
  const dot = root.querySelector('.dot');
  const foot = root.querySelector('.ft');
  const styleSel = root.querySelector('select[data-a="style"]');
  const picksSel = root.querySelector('select[data-a="picks"]');
  const fileIn = root.querySelector('input[type=file]');

  function place() {
    const x = ui.x == null ? window.innerWidth - 316 : Math.min(Math.max(0, ui.x), window.innerWidth - 120);
    const y = Math.min(Math.max(0, ui.y), window.innerHeight - 40);
    panel.style.left = x + 'px';
    panel.style.top = y + 'px';
  }

  // Drag by the header.
  (function drag() {
    const hd = root.querySelector('.hd');
    let sx, sy, ox, oy, on = false;
    hd.addEventListener('pointerdown', (e) => {
      if (e.target.closest('button')) return;
      on = true; sx = e.clientX; sy = e.clientY;
      const r = panel.getBoundingClientRect(); ox = r.left; oy = r.top;
      hd.setPointerCapture(e.pointerId);
    });
    hd.addEventListener('pointermove', (e) => {
      if (!on) return;
      ui.x = ox + e.clientX - sx; ui.y = oy + e.clientY - sy; place();
    });
    hd.addEventListener('pointerup', () => { if (on) { on = false; store.set(UI_KEY, ui); } });
  })();

  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-a]');
    if (!a) return;
    const what = a.getAttribute('data-a');
    if (what === 'collapse') {
      ui.collapsed = !ui.collapsed; store.set(UI_KEY, ui); render();
    } else if (what === 'log') {
      if (!tracker) return;
      ui.showLog = !ui.showLog; logNote = ''; store.set(UI_KEY, ui);
      if (ui.showLog) { logView = null; refreshLog(); } else render();
    } else if (what === 'logNew' || what === 'logAll' || what === 'logSession') {
      exportLog(what, +a.getAttribute('data-from'), +a.getAttribute('data-to'));
    } else if (what === 'leaveOut' || what === 'putBack') {
      if (!tracker || leaving) return;
      const label = what === 'leaveOut' ? 'Leave out' : 'Put back';
      if (a.dataset.confirm !== '1') { a.dataset.confirm = '1'; a.textContent = 'Sure? Click again'; setTimeout(() => { a.dataset.confirm = ''; a.textContent = label; }, 3000); return; }
      leaveOut(+a.getAttribute('data-from'), +a.getAttribute('data-to'), what === 'putBack');
    } else if (what === 'import') {
      if (!tracker || importing) return;
      fileIn.value = '';
      fileIn.click();
    } else if (what === 'exportReads') {
      if (!tracker) return;
      // The reads alone, for the phone's panel (PatioTracker.readsFile): Import there replaces its reads with these.
      const name = PatioTracker.readsFileName('computer');
      const data = PatioTracker.readsFile(tracker.db, { from: 'computer', version: chrome.runtime.getManifest().version });
      const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url; link.download = name;
      root.appendChild(link); link.click(); link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      const info = PatioTracker.readsInfo(tracker.db);
      pendingReads = null;
      importNote = `Saved ${name}: ${info.players} player${info.players === 1 ? '' : 's'}. On the phone: Reads, then Import, and pick this file.`;
      render();
    } else if (what === 'replaceReads') {
      replaceReads();
    } else if (what === 'cancelReads') {
      pendingReads = null;
      importNote = 'Kept these reads as they were.';
      render();
    } else if (what === 'reset') {
      if (!tracker) return;
      if (a.dataset.confirm !== '1') { a.dataset.confirm = '1'; a.textContent = 'Sure? Click again'; setTimeout(() => { a.dataset.confirm = ''; a.textContent = 'Reset reads'; }, 3000); return; }
      // The reads start over; the hand log stays.
      tracker.db = { players: {}, history: tracker.db.history || [] };
      tracker.linkAsks = null; tracker.whoAsks = null;
      tracker.learnSeats(tracker.db.history);
      backup.reset();
      saveDb();
      a.dataset.confirm = ''; a.textContent = 'Reset reads';
      render();
    } else if (what === 'useTab') {
      if (gate) gate.use();
      render();
    } else if (what === 'toggleOpts') {
      ui.showOptions = !ui.showOptions; store.set(UI_KEY, ui); render();
    } else if (what === 'links') {
      ui.showLinks = !ui.showLinks; linkNote = ''; markNote = ''; store.set(UI_KEY, ui); render();
    } else if (what === 'whoNew') {
      // "Who is this?" answered "Someone new": not asked about that account again.
      if (!tracker) return;
      const id = a.getAttribute('data-id');
      const name = (tracker.namesOf(id)[0]) || 'That player';
      tracker.markNew(id);
      linkNote = `${name} reads as a new player. Link reads can still join them to an older read.`;
      render();
    } else if (what === 'tadaSet' || what === 'tadaOff' || what === 'tadaOn') {
      // Tada mode (v1.8.79): as Mark mode, for Tada.
      if (!tracker) return;
      if (what === 'tadaSet') {
        const r = tracker.setTada(a.getAttribute('data-id'), 'hand');
        linkNote = r.ok ? `Tada mode is on for ${r.info.names.slice(0, 3).join(' / ')} (${handsTxt(r.info.hands)}).` : r.error;
      } else {
        tracker.setTadaOn(what === 'tadaOn');
        linkNote = what === 'tadaOn' ? 'Tada mode is on again.' : 'Tada mode is off: Tada gets the same advice as everyone else.';
      }
      markNote = '';
      afterLink();
    } else if (what === 'markSet' || what === 'markOff' || what === 'markOn') {
      // Mark mode (v1.8.56): the tag goes on this player's whole read group, or Mark mode goes off / on again.
      if (!tracker) return;
      if (what === 'markSet') {
        const r = tracker.setMark(a.getAttribute('data-id'), 'hand');
        linkNote = r.ok ? `Mark mode is on for ${r.info.names.slice(0, 3).join(' / ')} (${handsTxt(r.info.hands)}).` : r.error;
      } else {
        tracker.setMarkOn(what === 'markOn');
        linkNote = what === 'markOn' ? 'Mark mode is on again.' : 'Mark mode is off: Mark gets the same advice as everyone else.';
      }
      markNote = '';
      afterLink();
    } else if (what === 'linkYes' || what === 'linkNo' || what === 'unlink') {
      if (!tracker) return;
      const id = a.getAttribute('data-id'), to = a.getAttribute('data-to');
      if (what === 'linkYes') {
        const r = tracker.link(id, to);
        linkNote = r.ok ? `Reads joined: ${r.info.names.join(' / ')}, ${handsTxt(r.info.hands)}.` : r.error;
      } else if (what === 'linkNo') {
        tracker.refuseLink(id, to);
        linkNote = 'Kept apart. You won\'t be asked about these two again.';
      } else {
        tracker.unlink(id);
        linkNote = `Split: ${tracker.namesOf(id)[0] || id} reads on their own again.`;
      }
      afterLink();
    }
  });
  root.addEventListener('change', (e) => {
    const sel = e.target.closest('select[data-a="linkPick"]');
    if (!sel || !tracker || !sel.value) return;
    const r = tracker.link(sel.getAttribute('data-id'), sel.value);
    linkNote = r.ok ? `Reads joined: ${r.info.names.join(' / ')}, ${handsTxt(r.info.hands)}.` : r.error;
    afterLink();
  });
  // A link changes the reads: advice on the table now was built from the old ones.
  function afterLink() {
    saveDb();
    if (advice && !advice.stale) requestAdvice();
    else render();
  }
  fileIn.addEventListener('change', () => { if (fileIn.files && fileIn.files.length) importLogs([...fileIn.files]); });

  // Reads files (v1.8.51, PatioTracker.readsFile): the phone's panel exports its reads, and Import here puts them in
  // place of these after a click on "Replace these reads". The hand log stays as it is.
  const fromTxt = (f) => (f === 'phone' ? 'the phone' : f === 'computer' ? 'a computer' : 'another device');
  function replaceReads() {
    const p = pendingReads;
    if (!p || !tracker || importing) return;
    pendingReads = null;
    const history = tracker.db.history || [];
    tracker.db = Object.assign({}, p.reads, { history });
    tracker.linkAsks = null; tracker.whoAsks = null;
    // Who sat together in the hands stored here (two accounts in one hand are never one player).
    tracker.learnSeats(history);
    // A deliberate replace: the site's copy may get smaller.
    backup.reset();
    saveDb();
    importNote = `Reads replaced with ${fromTxt(p.from)}'s: ${p.info.players} player${p.info.players === 1 ? '' : 's'}${p.info.last ? ', newest hand ' + when(p.info.last) : ''}. The hand log here stays as it was.`;
    if (advice && !advice.stale) requestAdvice();
    else render();
  }
  function pendingReadsHtml() {
    const p = pendingReads;
    if (!p) return '';
    const cur = PatioTracker.readsInfo(tracker.db);
    const pl = (n) => `${n} player${n === 1 ? '' : 's'}`;
    return `<div class="ask"><b>${esc(p.name)}</b>: reads from ${esc(fromTxt(p.from))}${p.savedAt ? ', saved ' + esc(when(p.savedAt)) : ''}: ${pl(p.info.players)}${p.info.last ? ', newest hand ' + esc(when(p.info.last)) : ''}.` +
      `<br>These reads: ${pl(cur.players)}${cur.last ? ', newest hand ' + esc(when(cur.last)) : ''}.` +
      (cur.players && cur.last > (p.info.last || 0) ? '<div class="neg">This computer has hands newer than the file. Replacing loses what they added to the reads (the hand log keeps them).</div>' : '') +
      '<div class="row"><button class="btn" data-a="replaceReads">Replace these reads</button> <button class="btn" data-a="cancelReads">Cancel</button></div></div>';
  }

  // "Import": hand-log exports (this install's or an older one's) go into the stored log, and the
  // reads are rebuilt by replaying every stored hand that has raw events, as at the table. Removing
  // the extension in Chrome deletes its storage; this brings the reads back from a backup export.
  async function importLogs(files) {
    importing = true;
    importNote = 'Importing…'; render();
    try {
      const got = [];
      const parsed = [];
      pendingReads = null;
      for (const f of files) {
        let data;
        try { data = JSON.parse(await f.text()); } catch (e) { throw new Error(f.name + " isn't a Patio Solver file (not JSON)"); }
        parsed.push({ name: f.name, data });
      }
      // A reads file (Export reads on the phone) waits for "Replace these reads".
      const readsFiles = parsed.filter((x) => PatioTracker.readsFromFile(x.data));
      if (readsFiles.length) {
        if (parsed.length > 1) throw new Error('pick the reads file on its own');
        pendingReads = Object.assign({ name: readsFiles[0].name }, PatioTracker.readsFromFile(readsFiles[0].data));
        importNote = '';
        importing = false;
        render();
        return;
      }
      for (const { name, data } of parsed) {
        const list = Array.isArray(data) ? data : data && Array.isArray(data.history) ? data.history : null;
        if (!list) throw new Error(name + ' is neither a reads file nor a hand-log export');
        got.push(...list);
      }
      const key = (e) => e.t + ':' + (e.hero || []).join('');
      const stored = await handLog.exportAll(tracker.db);
      const have = new Set(stored.map(key));
      const unseen = [];
      for (const e of got) if (e && e.t != null && !have.has(key(e))) { have.add(key(e)); unseen.push(e); }
      // Copies from a second panel (of a hand stored here, or both in the files) count as already here: the reads would
      // count those hands twice (handlog.js dropCopies).
      const keep = new Set(PatioHandLog.dropCopies(stored.concat(unseen)));
      const fresh = unseen.filter((e) => keep.has(e));
      const add = await handLog.addHands(fresh);
      if (!add.ok) throw new Error(add.error || 'storage write failed');
      // Names in logs without account ids map to the ids the reads here already use.
      const known = {};
      for (const [id, r] of Object.entries(tracker.db.players)) if (r && r.name && id.slice(0, 5) !== 'name:') known[r.name] = tracker.canon(id);
      const res = await PatioTracker.rebuildReads(stored.concat(fresh), {
        known, heroAuth: tracker.snap && tracker.snap.heroAuthId, yieldEvery: 10, leftOut: tracker.db.leftOut,
        same: tracker.db.same, notSame: tracker.db.notSame, linkLog: tracker.db.linkLog, setup: setupTracker,
        onProgress: (i, n) => { importNote = `Rebuilding reads: ${i} of ${n} hands…`; render(); },
      });
      // A read built from more hands than the log still holds (the log keeps the newest 1,000) stays.
      const handsOf = (r) => { const t = (r && r.tally) || {}; return (t.pfFold || 0) + (t.pfCall || 0) + (t.pfRaise || 0); };
      let kept = 0;
      for (const [id, r] of Object.entries(res.db.players)) {
        const cur = tracker.db.players[id];
        if (cur && handsOf(cur) > handsOf(r) * 1.1 + 2) { kept++; continue; }
        tracker.db.players[id] = r;
      }
      tracker.absorbLinks(res.db);
      await saveDb();
      // The imported hands are in files already: "New hands" starts after them (where they cover
      // every stored hand up to there).
      await moveMark(got).catch(() => null);
      if (ui.showLog) refreshLog();
      importNote = `Imported ${add.added} new hand${add.added === 1 ? '' : 's'} (${got.length - fresh.length} already here). Reads rebuilt from ${res.replayed} hands` +
        (res.skipped ? `; ${res.skipped} without raw events only went into the log` : '') + (res.leftOut ? `; ${res.leftOut} you left out stay out` : '') +
        (kept ? `; ${kept} reads with more history kept as they were` : '') + '.';
    } catch (e) {
      importNote = 'Import failed: ' + ((e && e.message) || e);
    }
    importing = false;
    render();
  }

  // ---------- hand log export ----------
  // "Hand log" opens a short list: the hands since the last export, one session, or every stored
  // hand. Each export used to be every stored hand (612 hands, 20 MB on 5 Nov). The export mark
  // (handlog.js nextMark) is kept on its own key, apart from the reads.
  const MARK_KEY = 'patioSolverLogMark';
  let logView = null; // { times, mark } while the list is open
  let logNote = '';
  let exporting = false;
  const markOf = (m) => (m && typeof m.to === 'number' ? m.to : null);
  async function refreshLog() {
    if (!tracker) return;
    const [times, m] = await Promise.all([handLog.times(tracker.db).catch(() => null), store.get(MARK_KEY)]);
    logView = times ? { times, mark: markOf(m) } : { error: true };
    render();
  }
  function download(hands) {
    const name = PatioHandLog.fileName(hands);
    const url = URL.createObjectURL(new Blob([PatioHandLog.toFile(hands)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url; link.download = name;
    root.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    return name;
  }
  // Moves the mark past the hands just exported or imported, as far as they cover every hand.
  // Returns the mark (null: none yet).
  async function moveMark(entries, from) {
    const [times, m] = await Promise.all([handLog.times(tracker.db), store.get(MARK_KEY)]);
    const cur = markOf(m);
    if (!times) return cur;
    const to = PatioHandLog.nextMark(cur, times, entries, Date.now(), from);
    if (to != null && to !== cur) await store.set(MARK_KEY, { to, at: Date.now() });
    return to;
  }
  async function exportLog(what, from, to) {
    if (!tracker || exporting) return;
    exporting = true; logNote = 'Preparing the file…'; render();
    try {
      if (what !== 'logSession') {
        const mark = what === 'logNew' ? markOf(await store.get(MARK_KEY)) : null;
        from = mark != null ? mark : -Infinity;
        to = Infinity;
      }
      let hands = await handLog.exportRange(tracker.db, from, to).catch(() => null);
      let note = '';
      if (!hands) {
        hands = (tracker.db.history || []).filter((e) => e.t > from && e.t <= to);
        note = " The stored hands couldn't be read, so this has only the page's newest 150.";
      }
      // Hands left out of the reads go out marked, so the log tools leave them out too (test/merge-logs.js).
      const isOut = PatioTracker.leftOutTest(tracker.db.leftOut);
      hands = hands.map((e) => (isOut(e) && !e.excluded ? Object.assign({}, e, { excluded: true }) : e));
      if (!hands.length) logNote = 'No hands to export.';
      else {
        const name = download(hands);
        const mark = note ? null : await moveMark(hands, from);
        // The newest hand gets its result when the next hand starts (and shown cards just after
        // it ends), so until then it goes into the next export too.
        const last = hands[hands.length - 1].t;
        const newest = logView && logView.times ? logView.times[logView.times.length - 1] : last;
        if (!note && (what !== 'logSession' || last === newest) && !(mark >= last)) {
          note = ' The last hand will be in the next export too, in case its result or shown cards still come in.';
        }
        logNote = `Saved ${name}: ${handsTxt(hands.length)}.${note}`;
      }
    } catch (e) {
      logNote = 'Export failed: ' + ((e && e.message) || e);
    }
    exporting = false;
    await refreshLog();
  }

  // "Leave out" (v1.8.47; Marwin, 24 Nov: friends who played a session for fun): a session's hands come out of the
  // reads, which come back as if those hands had never been played (PatioTracker.dropHands), and "Put back" puts them
  // in again. The ranges are kept with the reads (db.leftOut, hand start times), so Import's rebuild leaves them out
  // too, and their hands export marked `excluded`, which the log tools skip. The hand log keeps them.
  let leaving = false;
  async function leaveOut(from, to, back) {
    if (!tracker || leaving) return;
    leaving = true;
    logNote = back ? 'Putting those hands back into the reads…' : 'Taking those hands out of the reads…'; render();
    try {
      const was = tracker.db.leftOut || [];
      const next = back ? was.filter((r) => !(r.from <= to && r.to >= from)) : was.concat([{ from, to, at: Date.now() }]);
      const known = {};
      for (const [id, r] of Object.entries(tracker.db.players)) if (r && r.name && id.slice(0, 5) !== 'name:') known[r.name] = tracker.canon(id);
      const stored = await handLog.exportAll(tracker.db);
      // Hands played while this runs would be lost from the reads it returns, so it starts over if any came in.
      let res = null;
      for (let tries = 0; tries < 3; tries++) {
        const before = JSON.stringify(tracker.db.players);
        res = await PatioTracker.dropHands(tracker.db, stored, PatioTracker.leftOutTest(next), {
          was: PatioTracker.leftOutTest(was), known, heroAuth: tracker.snap && tracker.snap.heroAuthId, yieldEvery: 10, setup: setupTracker,
          onProgress: (i, n) => { logNote = `Replaying hands: ${i} of ${n}…`; render(); },
        });
        if (JSON.stringify(tracker.db.players) === before) break;
        res = undefined;
      }
      if (res === undefined) throw new Error('hands kept coming in. Try again between hands');
      tracker.db.leftOut = next;
      if (res) { tracker.db.players = res.db.players; tracker.linkAsks = null; tracker.whoAsks = null; }
      await saveDb();
      if (advice && !advice.stale) requestAdvice();
      const names = res ? [...new Set(res.ids.map((k) => tracker.namesOf(tracker.canon(k))[0] || k))] : [];
      logNote = !res ? 'None of those hands are stored with their events, so the reads stay as they were.'
        : (back ? `Put back ${handsTxt(res.back)}` : `Left out ${handsTxt(res.out)}`) + (names.length ? `. Reads changed: ${names.join(', ')}` : '') +
          (res.redone ? `; ${handsTxt(res.redone)} played after them replayed on top` : '') + '.' +
          // The reads saw hands the log doesn't have (an extension reload mid-hand and the like): close, not exact.
          (res.check > 0.005 ? ` Some counts saw hands the log doesn't have, so they come back within about ${Math.max(1, Math.round(res.check * 100))}%.` : '');
    } catch (e) {
      logNote = (back ? 'Putting back' : 'Leaving out') + ' failed: ' + ((e && e.message) || e);
    }
    leaving = false;
    await refreshLog();
  }

  styleSel.addEventListener('change', () => {
    ui.tableStyle = styleSel.value; store.set(UI_KEY, ui);
    if (advice && !advice.stale) requestAdvice();
  });
  // The friend policy (engine.js FRIEND_POLICY) off and on again: 'old' is the advice as it was before v1.9.0.
  picksSel.addEventListener('change', () => {
    ui.picks = picksSel.value; store.set(UI_KEY, ui);
    if (advice && !advice.stale) requestAdvice();
  });

  // ---------- rendering ----------
  // Linked reads (tracker.js): a friend who came back on a new account id. Same-name matches are
  // asked here and joined only on "Same player"; "Link reads" joins or splits any of them by hand.
  const day = (t) => (t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '');
  const handsTxt = (n) => `${Math.round(n)} hand${Math.round(n) === 1 ? '' : 's'}`;
  // "Link reads" also lists accounts on their own read seen in the last 3 days (newest 5) that aren't at the table.
  const RECENT_MS = 3 * 24 * 3600 * 1000, RECENT_N = 5;
  function readLabel(g) {
    const also = g.names.slice(1, 3);
    return `${g.names[0] || '?'}${also.length ? ' (also ' + also.join(', ') + ')' : ''} · ${handsTxt(g.hands)}${g.last ? ' · seen ' + day(g.last) : ''}`;
  }
  // Mark mode (v1.8.56): the panel's line about the first-start pick, and the badge.
  const markSeedTxt = (info) => `Mark mode is on for ${info.names.slice(0, 3).join(', ')} (${handsTxt(info.hands)}): advice against him uses settings built from his own hands. Link reads changes it.`;
  const MARK_BADGE = '<span class="badge" title="Mark mode: settings built from Mark\'s own hands">Mark mode</span>';
  const tadaSeedTxt = (info) => `Tada mode is on for ${info.names.slice(0, 3).join(', ')} (${handsTxt(info.hands)}): advice against him uses settings built from his own hands. Link reads changes it.`;
  const TADA_BADGE = '<span class="badge" title="Tada mode: settings built from Tada\'s own hands">Tada mode</span>';
  const profileBadge = (p) => (p === 'mark' ? MARK_BADGE : p === 'tada' ? TADA_BADGE : '');
  function authOf(name) {
    const h = tracker && tracker.hand;
    const p = h && Object.values(h.players).find((x) => x.name === name);
    return p ? p.auth : null;
  }
  function linkedTxt(auth) {
    const ids = auth ? tracker.groupOf(auth) : [];
    if (ids.length < 2) return '';
    const names = [];
    for (const k of ids) for (const n of tracker.namesOf(k)) if (!names.includes(n)) names.push(n);
    return `Reads from ${ids.length} accounts (${names.join(', ')})`;
  }
  function linkAsksHtml() {
    if (!tracker) return '';
    const asks = tracker.linkAsks || {};
    const seen = tracker.db.seen || {};
    let html = '';
    for (const a of Object.values(asks)) {
      for (const m of a.matches) {
        const last = Math.max(0, ...m.ids.map((k) => (seen[k] && seen[k].last) || 0));
        html += `<div class="ask"><b>${esc(a.name)}</b> is on an account the reads haven't seen. Same player as the older read ${esc(readLabel(Object.assign({}, m, { last })))}?
          <div class="row"><button class="btn" data-a="linkYes" data-id="${esc(a.id)}" data-to="${esc(m.id)}">Same player</button>
          <button class="btn" data-a="linkNo" data-id="${esc(a.id)}" data-to="${esc(m.id)}">Different players</button></div></div>`;
      }
    }
    // "Who is this?": a new account with no same-name read, offered the players seen most recently who aren't at the
    // table (tracker askWho). A tap joins the reads; nothing is joined before that.
    for (const a of Object.values(tracker.whoAsks || {})) {
      html += `<div class="ask"><b>${esc(a.name)}</b> is on a new account. Who is this?
        <div class="row">${a.matches.map((m) => `<button class="btn" data-a="linkYes" data-id="${esc(a.id)}" data-to="${esc(m.id)}" title="${esc(readLabel(m))}">${esc(m.names[0] || '?')} (${handsTxt(m.hands)})</button>`).join('')}
        <button class="btn" data-a="whoNew" data-id="${esc(a.id)}">Someone new</button></div></div>`;
    }
    return html;
  }
  // Older reads that could be this player, closest name first (the same name, then a shared
  // start like Dew999 / Dew666), then the most recently seen.
  function linkOptions(auth, groups) {
    const mine = tracker.groupOf(auth);
    const nm = (tracker.namesOf(auth)[0] || '').toLowerCase();
    const close = (g) => {
      let best = 0;
      for (const n of g.names.map((x) => x.toLowerCase())) {
        if (n === nm) best = Math.max(best, 3);
        let k = 0;
        while (k < n.length && k < nm.length && n[k] === nm[k]) k++;
        if (k >= 3) best = Math.max(best, 2);
      }
      return best;
    };
    return groups.filter((g) => !g.ids.some((k) => mine.includes(k)) && !tracker.groupsApart(mine, g.ids, true))
      .map((g) => ({ g, c: close(g) })).sort((a, b) => b.c - a.c || b.g.last - a.g.last).map((x) => x.g);
  }
  function linksHtml() {
    if (!tracker) return '';
    const groups = tracker.readGroups();
    const h = tracker.hand, heroId = tracker.heroId();
    let html = '<div><div class="sec">Link reads</div>';
    // Mark mode (v1.8.56): who carries the tag, and a way to turn it off or move it.
    const mk = tracker.markInfo();
    html += '<div class="lk">' + (mk ? `<span>Mark mode ${mk.off ? 'off' : 'on'}: ${esc(readLabel(mk))}</span><button class="btn" data-a="${mk.off ? 'markOn' : 'markOff'}">${mk.off ? 'Turn on' : 'Turn off'}</button>`
      : '<span class="muted">Mark mode: nobody is tagged as Mark yet. Tap “This is Mark” next to him.</span>') + '</div>';
    // Tada mode (v1.8.79), the same for Tada.
    const td = tracker.tadaInfo();
    html += '<div class="lk">' + (td ? `<span>Tada mode ${td.off ? 'off' : 'on'}: ${esc(readLabel(td))}</span><button class="btn" data-a="${td.off ? 'tadaOn' : 'tadaOff'}">${td.off ? 'Turn on' : 'Turn off'}</button>`
      : '<span class="muted">Tada mode: nobody is tagged as Tada yet. Tap “This is Tada” next to him.</span>') + '</div>';
    const markBtn = (id) => {
      const g = tracker.groupOf(id);
      if (mk && g.some((k) => tracker.markProfile().ids[k])) return mk.off ? '<span class="muted">Mark (off)</span>' : MARK_BADGE;
      if (td && g.some((k) => tracker.tadaProfile().ids[k])) return td.off ? '<span class="muted">Tada (off)</span>' : TADA_BADGE;
      return `<button class="btn" data-a="markSet" data-id="${esc(id)}" title="Mark mode for this player and every account linked to him">This is Mark</button>`
        + `<button class="btn" data-a="tadaSet" data-id="${esc(id)}" title="Tada mode for this player and every account linked to him">This is Tada</button>`;
    };
    const at = h ? Object.values(h.players).filter((p) => p.id !== heroId && p.auth) : [];
    if (!at.length) html += '<div class="muted">Players at the table show here once a hand starts.</div>';
    const pick = (id, name, label) => {
      const opts = linkOptions(id, groups);
      return `<div class="lk"><span class="nm"${label ? ` title="${esc(label)}"` : ''}>${esc(name)}</span>` + (opts.length
        ? `<select data-a="linkPick" data-id="${esc(id)}"><option value="">Same player as…</option>${opts.map((g) => `<option value="${esc(g.id)}">${esc(readLabel(g))}</option>`).join('')}</select>`
        : '<span class="muted">no other reads to join</span>') + markBtn(id) + '</div>';
    };
    for (const p of at) html += pick(p.auth, p.name);
    // Accounts on their own read seen in the last few days but not at the table now (v1.8.43), so a friend who
    // played one session on a new account can be joined afterwards (11 Nov: "Mark" on a new account for 18 hands).
    const atIds = new Set(at.flatMap((p) => tracker.groupOf(p.auth)));
    const recent = groups.filter((g) => g.ids.length === 1 && !g.ids.some((k) => atIds.has(k)) && g.last && tracker.now() - g.last < RECENT_MS).slice(0, RECENT_N);
    if (recent.length) {
      html += '<div class="sec" style="margin-top:6px">Recent, not at the table</div>';
      for (const g of recent) html += pick(g.id, `${g.names[0] || '?'} (${handsTxt(g.hands)}, ${day(g.last)})`, readLabel(g));
    }
    const linked = groups.filter((g) => g.ids.length > 1);
    if (linked.length) {
      html += '<div class="sec" style="margin-top:6px">Joined</div>';
      for (const g of linked) {
        html += `<div class="lk"><span>${esc(readLabel(g))}</span>${g.ids.map((k) => `<button class="btn" data-a="unlink" data-id="${esc(k)}" title="This account's hands read on their own again">Split off ${esc(tracker.namesOf(k)[0] || k)} (${handsTxt(handsOfTally(tracker.db.players[k]))})</button>`).join('')}</div>`;
      }
    }
    html += '<div class="muted">Joined reads add both accounts\' hands together; splitting gives each its own hands back. Two accounts that played the same hand can\'t be joined.</div></div>';
    return html;
  }
  const when = (t) => new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const hhmm = (t) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  function logHtml() {
    let html = '<div><div class="sec">Hand log</div>';
    if (!logView) return html + '<div class="muted">Reading the stored hands…</div></div>';
    if (logView.error) return html + '<div class="status neg">The stored hands couldn\'t be read. Reload the page.</div></div>';
    const { times, mark } = logView;
    const fresh = mark == null ? times.length : times.filter((t) => t > mark).length;
    html += `<div class="muted">${handsTxt(times.length)} stored on this computer (it keeps the newest ${PatioHandLog.KEEP.toLocaleString('en-US')}).` +
      (mark == null ? ' Nothing exported with this version yet, so “New hands” is every stored hand. If you already have those, export just the session you\'re missing; new hands start after it.'
        : ` Exported up to the hand at ${esc(when(mark))}.`) + '</div>';
    html += '<div class="lk">' + (fresh ? `<button class="btn" data-a="logNew">New hands (${fresh})</button>` : '<span class="muted">No new hands since the last export.</span>') +
      `<button class="btn" data-a="logAll">Everything (${times.length})</button></div>`;
    const ss = PatioHandLog.sessions(times).slice(-6).reverse();
    const isOut = PatioTracker.leftOutTest(tracker.db.leftOut);
    const out = (t) => isOut({ t });
    if (ss.length) {
      html += '<div class="sec" style="margin-top:6px">Sessions</div>';
      for (const s of ss) {
        const end = day(s.from) === day(s.to) ? hhmm(s.to) : day(s.to) + ' ' + hhmm(s.to);
        const done = mark != null && s.to <= mark ? ' · exported' : '';
        // Left out of the reads (all or some of its hands): "Put back"; else "Leave out", for hands not played for real.
        const outN = times.filter((t) => t >= s.from && t <= s.to && out(t)).length;
        const outTxt = outN ? (outN === s.n ? ' · left out of the reads' : ` · ${outN} left out of the reads`) : '';
        html += `<div class="lk"><span>${esc(day(s.from) + ' ' + hhmm(s.from) + '–' + end)} · ${handsTxt(s.n)}${done}${outTxt}</span><span style="flex:1"></span>` +
          `<button class="btn" data-a="logSession" data-from="${s.from - 1}" data-to="${s.to}">Export</button>` +
          (outN ? `<button class="btn" data-a="putBack" data-from="${s.from}" data-to="${s.to}" title="Count these hands in the reads again">Put back</button>`
            : `<button class="btn" data-a="leaveOut" data-from="${s.from}" data-to="${s.to}" title="Not played for real: the reads go back to as if these hands were never played. The hand log keeps them">Leave out</button>`) + '</div>';
      }
    }
    if (logNote) html += `<div class="status${/failed|couldn't/.test(logNote) ? ' neg' : ''}">${esc(logNote)}</div>`;
    else if (ss.length) html += '<div class="muted">“Leave out” takes a session that wasn\'t played for real out of the reads, as if it had never been played.</div>';
    return html + '</div>';
  }
  const handsOfTally = (r) => { const t = (r && r.tally) || {}; return (t.pfFold || 0) + (t.pfCall || 0) + (t.pfRaise || 0); };

  function oppReadsHtml(list) {
    if (!list.length) return '';
    return `<div><div class="sec">Reads</div>${list.map((o) => `
      <div class="opp"><span class="nm">${esc(o.name)}</span>${profileBadge(o.profile)}<span class="ty">${esc(o.type)}</span>
        <div class="muted">${Math.round(o.hands)} hand${Math.round(o.hands) === 1 ? '' : 's'} · VPIP ${pct(o.vpip)} · PFR ${pct(o.pfr)} · folds to bets ${pct(o.ftb)}${o.likely ? ' · likely ' + esc(o.likely) : ''}</div>
        ${o.summary ? `<div class="muted">${esc(o.summary)}</div>` : ''}
        ${o.linked ? `<div class="muted">${esc(o.linked)}</div>` : ''}
        ${o.bluffChance != null ? `<div class="tip">Bluffing here about ${pct(o.bluffChance)} of the time</div>` : ''}
        ${o.tip ? `<div class="tip">${esc(o.tip)}</div>` : ''}</div>`).join('')}</div>`;
  }

  function liveReads() {
    if (!tracker || !tracker.hand || !window.PokerEngine) return [];
    const heroId = tracker.heroId();
    const out = [];
    for (const p of Object.values(tracker.hand.players)) {
      if (p.id === heroId) continue;
      const tally = Object.assign(PatioTracker.blankTally(), tracker.readTally(p.auth) || {});
      const st = PokerEngine.computeStats(tally, ui.tableStyle, tracker.poolTally());
      const ty = PokerEngine.classifyPlayer(st);
      out.push({ name: p.name + (p.folded ? ' (folded)' : ''), type: ty.label, tip: '', hands: st.hands, vpip: st.raw.vpip, pfr: st.raw.pfr, ftb: st.raw.foldToBet, summary: PokerEngine.readSummary(st), linked: linkedTxt(p.auth), profile: tracker.profileOf(p.auth) });
    }
    return out;
  }

  // A panel standing by while another tab's panel owns the reads (one panel at a time, v1.8.63).
  function standbyHtml() {
    const soon = gate && gate.want;
    return '<div class="ask"><b>Patio Solver is on in another tab.</b> This one stands by, so each hand is solved once, with the whole computer, and logged once. ' +
      (soon ? 'It takes over when the next hand starts.'
        : 'It takes over when a hand starts while you\'re using this window, or tap:<div class="row"><button class="btn" data-a="useTab">Use this tab</button></div>') + '</div>';
  }

  const HOOK_MSG = {
    nosocket: 'Can’t find the game’s connection, so there is no advice. Poker Patio may have changed: Patio Solver needs an update.',
    silent: 'The table is moving but no game events arrive, so there is no advice. Poker Patio may have changed: Patio Solver needs an update.',
  };
  function render() {
    styleSel.value = ui.tableStyle;
    picksSel.value = ui.picks === 'old' ? 'old' : 'new';
    dot.className = 'dot' + (blocked || standbyWhy ? '' : hookProblem ? ' bad' : advice && !advice.stale || thinking ? ' turn' : tracker && tracker.snap ? ' live' : '');
    root.querySelector('[data-a="collapse"]').textContent = ui.collapsed ? '+' : '–';
    body.style.display = ui.collapsed ? 'none' : '';
    foot.style.display = ui.collapsed || blocked ? 'none' : '';
    if (ui.collapsed) {
      if (advice && !advice.stale) {
        const r = advice.result;
        root.querySelector('.hd b').textContent = actionText(r.best, advice.ctx.heroStageBet, r.toCall);
      } else root.querySelector('.hd b').textContent = standbyWhy && !blocked ? 'Patio Solver: in another tab' : twoPanels ? 'Patio Solver: 2 tabs open' : 'Patio Solver';
      return;
    }
    root.querySelector('.hd b').textContent = 'Patio Solver';
    if (blocked) { body.innerHTML = `<div class="status">${esc(status)}</div>`; return; }
    if (standbyWhy) {
      foot.style.display = 'none';
      body.innerHTML = (hookProblem && HOOK_MSG[hookProblem] ? `<div class="status neg">${esc(HOOK_MSG[hookProblem])}</div>` : '') + standbyHtml();
      return;
    }

    const h = tracker && tracker.hand;
    let html = '';
    if (hookProblem && HOOK_MSG[hookProblem]) html += `<div class="status neg">${esc(HOOK_MSG[hookProblem])}</div>`;
    if (twoPanels) html += '<div class="status neg">Another panel is on this table too, most likely in a second tab. Close one: both solve every decision on this computer, so each gets about half of it, and every hand is logged twice.</div>';
    const heroCards = h ? h.heroUids.map((u) => h.heroCards[u]).filter(Boolean) : [];
    if (heroCards.length || (h && h.board.length)) {
      html += `<div class="hand">${heroCards.map(cardHtml).join('')}${h.board.length ? '<span class="muted">&nbsp;board</span>' + h.board.map(cardHtml).join('') : ''}</div>`;
    }

    if (thinking && !(advice && !advice.stale)) {
      html += `<div class="rec"><div class="sub"><span class="spin"></span>Working out your best move…</div></div>`;
    }
    if (advice) {
      const r = advice.result, c = advice.ctx;
      const best = r.best;
      const evLine = best.kind === 'fold' ? 'Every other option loses chips' : (best.ev >= 0 ? '+' : '−') + money(Math.abs(best.ev)) + ' expected';
      html += `<div class="rec ${tone(best)} ${advice.stale ? 'stale' : ''}">
        <div class="act">${actionHtml(best, c.heroStageBet, r.toCall)}${r.close ? '<span class="badge">close</span>' : ''}${r.markMode ? MARK_BADGE : ''}${r.tadaMode ? TADA_BADGE : ''}</div>
        <div class="sub">${best.sizeLabel && best.sizeLabel !== 'raise' ? esc(best.sizeLabel) + ' · ' : ''}${evLine}${advice.stale ? ' · last turn' : ''}</div>
        ${r.mix ? `<div class="sub">Close spot, so mix it up: ${r.mix.map((m) => esc(m.label) + ' ' + pct(m.freq)).join(' · ')}. This time: ${esc(best.label)}.</div>` : ''}
        ${advice.stale && sizing.note ? `<div class="sub neg">${esc(sizing.note)}</div>` : ''}
      </div>`;
      const kv = [];
      if (r.hero) kv.push(['Your hand', esc(r.hero.made + (r.hero.draws && r.hero.draws.length ? ' + ' + r.hero.draws.map((d) => d.name.toLowerCase()).join(', ') : '') + (r.street === 0 && r.hero.topPercent != null ? ` (top ${Math.max(1, Math.round(r.hero.topPercent))}%)` : ''))]);
      if (r.equity) kv.push(['Equity vs their ranges', pct(r.equity.share)]);
      if (r.toCall > 0) kv.push(['Needed to call', pct(r.potOdds)]);
      if (r.street === 0 && r.solver && r.solver.kind === 'policy' && best.kind === 'call' && r.equity && r.equity.share < r.potOdds) kv.push(['Why call', 'Wins it back after the flop, when you hit']);
      kv.push(['Pot', money(r.pot)]);
      kv.push(['Position', r.inPosition ? 'In position (you act last)' : 'Out of position']);
      if (r.lookahead) kv.push(['Plans ahead', r.street === 3 ? 'Turn and river' : 'River']);
      if (r.solver) kv.push([{ preflop: 'Preflop solve', turn: 'Turn + river solve', river: 'River solve', policy: 'Friend model' }[r.solver.kind] || 'Solve', r.solver.kind === 'policy' ? 'Your best play vs them' : r.solver.field ? 'Your range vs the field' : 'Your range vs theirs']);
      if (r.blueprint && r.blueprint.actions) {
        const top = r.blueprint.actions.slice().sort((a, b) => b.p - a.p).filter((a) => a.p >= 0.1).map((a) => ({ fold: 'Fold', check: 'Check', call: 'Call', bet: 'Bet', raise: 'Raise', allin: 'All-in' }[a.kind] + ' ' + pct(a.p)));
        kv.push(['Blueprint (self-play)', esc(top.join(' · ') || '—')]);
      }
      if (advice.ms != null) kv.push(['Thinking', `${(advice.ms / 1000).toFixed(1)}s${advice.ahead ? ', before your turn' : ` on ${advice.workers || 1} core${advice.workers > 1 ? 's' : ''}`}`]);
      if (best.foldPct > 0.02 && (best.kind === 'bet' || best.kind === 'raise' || best.kind === 'allin')) kv.push(['They fold to this', pct(best.foldPct)]);
      html += `<div class="kv">${kv.map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;

      html += `<div><div class="sec" style="cursor:pointer" data-a="toggleOpts">All options ${ui.showOptions ? '▾' : '▸'}</div>`;
      if (ui.showOptions) {
        html += `<table>${r.ranked.map((s) => `<tr class="${s === r.ranked.find((x) => x.kind === best.kind && x.amount === best.amount) ? 'best' : ''}">
          <td>${optionHtml(s, c.heroStageBet, r.toCall, PatioTracker.whyNot(r, s))}</td>
          <td class="${s.ev < 0 ? 'neg' : s.ev > 0 ? 'pos' : ''}">${s.ev >= 0 ? '+' : '−'}${money(Math.abs(s.ev))}</td></tr>`).join('')}</table>`;
      }
      html += `</div>`;
      html += linkAsksHtml();
      html += oppReadsHtml(r.opponents.map((o) => ({
        name: o.name, type: o.type.label, tip: o.type.key !== 'unknown' ? o.type.tip : '', hands: o.stats.hands,
        vpip: o.stats.vpip, pfr: o.stats.pfr, ftb: o.stats.foldToBet, likely: o.topClasses.slice(0, 5).join(' '),
        summary: o.summary, bluffChance: o.bluffChance, linked: linkedTxt(authOf(o.name)),
        // The badge follows Mark mode now (Link reads can turn it off before the next solve); the advice line's badge
        // says the shown advice was made in Mark mode.
        profile: authOf(o.name) ? tracker.profileOf(authOf(o.name)) : o.profile,
      })));
    } else {
      if (!thinking) html += `<div class="status">${esc(status)}</div>`;
      html += linkAsksHtml();
      html += oppReadsHtml(liveReads());
    }
    if (linkNote) html += `<div class="status">${esc(linkNote)}</div>`;
    if (markNote) html += `<div class="status">${esc(markNote)}</div>`;
    if (ui.showLinks) html += linksHtml();
    if (ui.showLog) html += logHtml();
    const n = tracker ? tracker.readGroups().length : 0;
    html += `<div class="muted">Tracking ${n} player${n === 1 ? '' : 's'}. Reads sharpen as hands pile up.</div>`;
    if (sizing.small) html += `<div class="muted">Bets this session under ${Math.round(SMALL_SIZE * 100)}% of the advised size: ${sizing.small} of ${sizing.n}.</div>`;
    if (saveError) html += `<div class="status neg">Couldn't save reads and the hand log: ${esc(saveError)}</div>`;
    if (pendingReads) html += pendingReadsHtml();
    if (importNote) html += `<div class="status${/failed/.test(importNote) ? ' neg' : ''}">${esc(importNote)}</div>`;
    body.innerHTML = html;
  }

  // ---------- solver ----------
  // The computer shows only the full solve (every spare core). The quick read on one core that
  // used to show first was dropped (Marwin, 1 Nov): if you act before the full solve is back,
  // nothing was shown and nothing is logged for that decision.
  function note(a) {
    if (!a || a.noted) return;
    a.noted = true;
    const r = a.result, c = a.ctx;
    tracker.noteAdvice(actionText(r.best, c.heroStageBet, r.toCall), r.best.ev || 0, r, function (sc) { return actionText(sc, c.heroStageBet, r.toCall); });
  }
  async function requestAdvice(timeLeftMs) {
    const built = tracker.solverInput(ui.tableStyle);
    if (built.error) { dropGuesses(); status = built.error; render(); return; }
    const id = ++reqId;
    thinking = true;
    sizing.note = null;
    if (advice) advice.stale = true;
    render();
    const old = ui.picks === 'old', input = Object.assign({}, built.input, timeLeftMs > 0 ? { timeLeftMs } : {}, old ? { policy: false } : {});
    const sent = guessed.length, k = sent ? PatioAhead.key(input) : null, g = k && guessed.find((x) => x.key === k);
    guessed = []; guessFor = null; // the solver drops the others itself
    const res = await analyze(input, g ? g.id : undefined);
    if (id !== reqId) return;
    thinking = false;
    if (!res || !res.ok) { status = 'Solver error: ' + (res && res.error); advice = null; render(); return; }
    if (old) res.result.policy = { used: false, why: 'old picks' }; // for the hand log
    if (sent) res.result.ahead = !!res.ahead; // for the hand log: worked out ahead, or other spots were
    if (res.ms != null) res.result.ms = res.ms; // and how long the solver itself took
    advice = { result: res.result, ctx: built, stale: false, ms: res.ms, workers: res.workers, ahead: !!res.ahead };
    note(advice);
    render();
  }

  // ---------- solving ahead ----------
  // While a friend is on turn right before you, the spots his likeliest actions would put you in are sent to the solver, so
  // the full solve can be there the moment your turn starts (ahead.js; docs/notes/panels.md, "Solving ahead"). An answer is
  // used only when the spot you really get is the same in every number (its key); any other is dropped, and the decision is
  // solved as always. On since v1.9.8. A test page turns it off with data-patio-solver-ahead="off" on <html>.
  const SOLVE_AHEAD = true;
  const aheadOn = () => SOLVE_AHEAD && htmlAttr('data-patio-solver-ahead') !== 'off';
  const sendAhead = TEST ? TEST.ahead || (() => {}) : (list) => { try { chrome.runtime.sendMessage({ type: 'ahead', list }, () => void chrome.runtime.lastError); } catch (e) { /* reloaded */ } };
  let guessed = [], guessId = 0, guessFor = null; // the spots sent, their number, and the hand, who is on turn and the actions so far they are for
  function guessAhead(make) {
    let list = [];
    try { list = make(); } catch (e) { list = []; }
    const had = guessed.length > 0;
    guessed = list.map((g) => ({ id: ++guessId, key: g.key }));
    if (guessed.length || had) sendAhead(list.map((g, i) => ({ id: guessed[i].id, input: g.input })));
  }
  const dropGuesses = () => { guessFor = null; if (guessed.length) guessAhead(() => []); };
  const aheadOpts = (clockMs) => ({ clockMs, extra: ui.picks === 'old' ? { policy: false } : null });
  // A friend's turn started. The guesses are made once this event is dealt with, if the table still stands there.
  function guessFriend(p) {
    if (!aheadOn()) return;
    const t = tracker, h = t && t.hand, mark = guessFor = { h, n: h ? h.log.length : 0 };
    setTimeout(() => {
      if (guessFor !== mark || tracker !== t || !h || t.hand !== h || h.finished || h.log.length !== mark.n) return;
      guessAhead(() => PatioAhead.guesses(t, p.playerID, ui.tableStyle, aheadOpts(p.timeLeftMs)));
    }, 0);
  }
  // Your cards are in and you act first before the flop.
  function guessFirst() {
    if (aheadOn() && !guessed.length) guessAhead(() => PatioAhead.firstToAct(tracker, ui.tableStyle, aheadOpts(0)));
  }

  // ---------- wiring ----------
  // What every tracker here gets from the engine: the scorer of shown hands, the read's P(action) before each action, and
  // each friend's decisions as the friend policy sees them (engine.js FP_OWN; tally.fpFold and the others).
  function setupTracker(t) {
    t.scorer = (show, tally) => PokerEngine.scoreShow(show, tally, ui.tableStyle, t.poolTally());
    t.predictor = PokerEngine.makePredictor(() => ui.tableStyle, () => t.poolTally());
    t.fitVersion = PokerEngine.FIT_VERSION;
    t.policy = PokerEngine.makePolicyRecorder(() => ui.tableStyle, () => t.poolTally());
  }
  // Loads the reads and the hand log and starts a tracker on them: when this panel starts owning the reads (at once with
  // one tab open, or when it takes over from another tab).
  async function boot() {
    const gen = ++bootGen;
    booting = true;
    standbyWhy = null;
    // What this panel showed or held is from before another panel's saves.
    // (The status line stays: the hook's messages keep it current while standing by too.)
    dropGuesses();
    tracker = null; advice = null; thinking = false; reqId++; logView = null; twoPanels = false; pendingReads = null;
    handLog = PatioHandLog.create(local, DB_KEY);
    backup = PatioBackup.create(backupArea, TEST && TEST.backupOpts);
    render();
    const loaded = await handLog.load(PatioTracker.MAX_HISTORY, PatioTracker.RAW_KEEP);
    if (gen !== bootGen) return;
    if (loaded.error) noteSaved({ ok: false, error: loaded.error });
    // A fresh install (no reads stored): the reads come back from the site's copy, if there is one.
    const copy = await backup.load().catch(() => null);
    if (gen !== bootGen) return;
    let restored = false;
    if (!loaded.error && copy && !Object.keys(loaded.db.players || {}).length && Object.keys(copy.reads.players).length) {
      const history = loaded.db.history && loaded.db.history.length ? loaded.db.history : copy.history;
      loaded.db = Object.assign({}, copy.reads, { history });
      const np = Object.keys(copy.reads.players).length;
      importNote = `Reads brought back from this site's backup (${np} player${np === 1 ? '' : 's'}, ${history.length} hand${history.length === 1 ? '' : 's'} of log${copy.savedAt ? ', saved ' + new Date(copy.savedAt).toLocaleString() : ''}).`;
      restored = true;
    }
    const t = tracker = new PatioTracker(loaded.db);
    try { t.by = 'computer ' + chrome.runtime.getManifest().version; } catch (e) { /* test pages without one */ }
    if (lastSnap) t.snap = lastSnap;
    // Reads saved before v1.8.8 don't know who played together: learned from the stored hands.
    t.learnSeats(loaded.db.history || []);
    setupTracker(t);
    if (restored) saveDb();
    if (ui.showLog) refreshLog();
    // Shows saved before v1.8.9 don't say whether hero was in the pot, which the learned hero-pot tilt needs: they
    // are filled in once from every stored hand, so the tilt starts from the table's history instead of from 0.
    if (!t.db.hpTagged) {
      handLog.exportAll(t.db).catch(() => t.db.history || []).then((hands) => {
        if (tracker !== t) return;
        t.tagHeroPot(hands);
        t.db.hpTagged = 1;
        saveDb();
      });
    }
    // Shown all-in re-raises from hands stored before v1.8.27 don't count in the per-player deep-shove read
    // (tally.jamShows): filled in once from every stored hand.
    if (!t.db.jamTagged) {
      handLog.exportAll(t.db).catch(() => t.db.history || []).then((hands) => {
        if (tracker !== t) return;
        t.tagJamShows(hands);
        t.db.jamTagged = 1;
        saveDb();
      });
    }
    // Hands stored before v1.8.29 don't count in the per-player reads of river bets after hero's check (show `hck`) and
    // of folds to hero's multiway bets (tally.mwFolds): filled in once from every stored hand.
    // Shows saved before v1.8.36 don't say whether they reached a showdown (show `sd`): filled in once as well.
    // Answers to raises after the flop (tally.vsRaise, v1.8.44) from hands stored before: once.
    // Chances to bet after the flop (tally.betRecent, v1.8.45) from hands stored before: once.
    // Shows saved before v1.8.46 carry no time, which linked reads need to keep a player's newest shows: once.
    // Each hand's preflop (tally.pfRecent, v1.8.48) from hands stored before: once.
    // Chances to bet after hero's check heads-up (tally.chkTo, v1.8.58, Mark mode's part 2) from hands stored before: once.
    // Shown river first bets (tally.rvBets, v1.8.59, Mark mode's part 3) from hands stored before: once.
    // The bet in big blinds on stored first answers to hero's multiway bets (tally.mwFolds `b`, v1.8.64) and the small
    // blind's play with no raise in (tally sbOpp / sbCall / sbRaise, v1.8.65, CALL_WIDTH) from hands stored before: once.
    // First answers to hero's heads-up river bets (tally.rvAns, v1.8.69) and turn bets (tally.tnAns, v1.8.75): once.
    // River leads and stabs after only calling hero's turn bet (tally.acRiv, v1.8.74, AFTER_CALL_TREE): once.
    // Pots won without a showdown, shown or not (tally.showWin, v1.8.79, Tada mode F2), and chances to open the betting,
    // answers to bets and shown lines after the flop (tally.open, tally.ans, tally.lineShows, v1.8.79, F3): once.
    // Heads-up answers to hero's bets kept apart (tally.ansHero, v1.8.81, T2's list) for reads tagged by v1.8.79-80: once.
    if (!t.db.cbTagged || !t.db.mwTagged || !t.db.sdTagged || !t.db.vrTagged || !t.db.brTagged || !t.db.stTagged || !t.db.prTagged || !t.db.ctTagged || !t.db.rvTagged || !t.db.mcTagged || !t.db.sbTagged || !t.db.raTagged || !t.db.tnTagged || !t.db.acTagged || !t.db.swTagged || !t.db.oaTagged || !t.db.p2Tagged || !t.db.ahTagged) {
      handLog.exportAll(t.db).catch(() => t.db.history || []).then((hands) => {
        if (tracker !== t) return;
        if (!t.db.cbTagged) { t.tagCheckBet(hands); t.db.cbTagged = 1; }
        if (!t.db.mwTagged) { t.tagMwFolds(hands); t.db.mwTagged = 1; }
        if (!t.db.sdTagged) { t.tagShowdown(hands); t.db.sdTagged = 1; }
        if (!t.db.vrTagged) { t.tagVsRaise(hands); t.db.vrTagged = 1; }
        if (!t.db.brTagged) { t.tagBetRecent(hands); t.db.brTagged = 1; }
        if (!t.db.stTagged) { t.tagShowTimes(hands); t.db.stTagged = 1; }
        if (!t.db.prTagged) { t.tagPfRecent(hands); t.db.prTagged = 1; }
        if (!t.db.ctTagged) { t.tagChkTo(hands); t.db.ctTagged = 1; }
        if (!t.db.rvTagged) { t.tagRvBets(hands); t.db.rvTagged = 1; }
        if (!t.db.mcTagged) { t.tagMwChips(hands); t.db.mcTagged = 1; }
        if (!t.db.sbTagged) { t.tagSbPlay(hands); t.db.sbTagged = 1; }
        if (!t.db.raTagged) { t.tagRvAns(hands); t.db.raTagged = 1; }
        if (!t.db.tnTagged) { t.tagTnAns(hands); t.db.tnTagged = 1; }
        if (!t.db.acTagged) { t.tagAcRiv(hands); t.db.acTagged = 1; }
        if (!t.db.swTagged) { t.tagShowWin(hands); t.db.swTagged = 1; }
        if (!t.db.oaTagged) { t.tagOpenAns(hands); t.tagLineShows(); t.db.oaTagged = 1; t.db.ahTagged = 1; }
        if (!t.db.ahTagged) { t.tagOpenAns(hands, 'ansHero'); t.db.ahTagged = 1; }
        if (!t.db.p2Tagged) { t.tagPfRecent(hands, 'pf2'); t.db.p2Tagged = 1; }
        saveDb();
      });
    }
    // The friend policy's lists (tally.fpFold and the others, FP_OWN) from every stored hand, once: a replay of the whole
    // log, a few hands at a time so the table keeps running. A page closed before it is done starts over next time.
    if (!(t.db.fpTagged >= 2)) {
      handLog.exportAll(t.db).catch(() => t.db.history || [])
        .then((hands) => (tracker === t ? PatioTracker.fillPolicy(t, hands, { setup: setupTracker, heroAuth: t.snap && t.snap.heroAuthId }) : null))
        .then((r) => { if (r && tracker === t) { t.db.fpTagged = 2; saveDb(); } }).catch(() => { /* the lists fill from new hands */ });
    }
    t.on((type) => {
      if (tracker !== t) return;
      if (type === 'save') saveDb();
      if (type === 'hand') { dropGuesses(); advice = null; thinking = false; reqId++; sizing.note = null; status = 'New hand. Waiting for your turn…'; if (markNote && ++markNoteHands > 2) markNote = ''; render(); }
      if (type === 'turn') { /* handled below with payload */ }
      if (type === 'handEnd') { dropGuesses(); if (advice) advice.stale = true; thinking = false; reqId++; status = 'Hand over. Waiting for the next one…'; render(); }
      if (type === 'handEnd' && ui.showLog && local.keys) refreshLog();
      if (type === 'handEnd') { gate.handEnd(tableKey()); setTimeout(checkCopies, COPY_CHECK_MS); }
      if (type === 'action') checkSize();
      if (type === 'action' || type === 'street' || type === 'cards' || type === 'linkAsk' || type === 'whoAsk') render();
    });
    t.on((type, p) => {
      if (tracker !== t) return;
      if (type === 'turn' && p.isHero) requestAdvice(p.timeLeftMs);
      else if (type === 'turn' && advice && !advice.stale) { advice.stale = true; render(); }
      if (type === 'turn' && !p.isHero) { dropGuesses(); guessFriend(p); }
      if (type === 'cards') guessFirst();
      if (type === 'heroDone') { dropGuesses(); reqId++; thinking = false; if (advice) advice.stale = true; render(); }
      // Mark mode's first-start pick (tracker.seedMark): said once on the panel.
      if (type === 'markMode') { if (p && p.by === 'auto') { markNote = markSeedTxt(p); markNoteHands = 0; } render(); }
      if (type === 'tadaMode') { if (p && p.by === 'auto') { markNote = tadaSeedTxt(p); markNoteHands = 0; } render(); }
    });
    // Mark mode (v1.8.56): the first start tags the read group holding Mark's names (most hands); later starts keep the tag.
    t.seedMark();
    t.seedTada();
    // The events that came while this panel decided to take over and loaded: the hand it takes over from its start.
    booting = false;
    claiming = false;
    const q = pending;
    pending = [];
    for (const [ev, data, snap] of q) if (tracker === t) t.handle(ev, data, snap);
    render();
  }

  // Another tab's panel owns the reads (it was open first, or took over): this one stops and drops what it held.
  function standBy(why) {
    standbyWhy = why;
    bootGen++;
    booting = false; claiming = false; pending = [];
    dropGuesses();
    tracker = null; advice = null; thinking = false; reqId++; logView = null; twoPanels = false; pendingReads = null;
    backup.stop();
    render();
  }

  // A hand starts (set_blinds at a private table): the owner says so to the other tabs; a panel standing by takes over
  // if the gate says so, keeping this hand's events (pending) meanwhile.
  function handStarts() {
    if (gate.owner) { gate.handStart(tableKey()); return; }
    if (claiming || booting) return;
    claiming = true;
    pending = [];
    gate.handStart(tableKey()).then((own) => {
      if (own || gate.owner) return; // boot (onOwner) takes the events kept
      claiming = false;
      pending = [];
      render();
    });
  }

  function onMessage(e) {
    if (e.source !== window || !e.data || e.data.source !== 'patio-solver-hook') return;
    const { ev, data, snap } = e.data;
    // Private lobbies only. A table whose type isn't known yet (page still loading) is off too.
    if (!snap || snap.tableType !== 'private') {
      blocked = true;
      status = snap && snap.tableType
        ? 'Patio Solver only runs in private lobbies you play with friends. It stays off at public tables.'
        : 'Waiting to see what kind of table this is…';
      render();
      return;
    }
    blocked = false;
    if (ev === 'hook:health') {
      hookProblem = (data && data.problem) || null;
      render();
      return;
    }
    if (ev === 'hook:attached' || ev === 'hook:snapshot') {
      lastSnap = snap;
      if (tracker) tracker.snap = snap;
      if (ev === 'hook:attached') hookProblem = null;
      // An answer from a hook that has no socket yet (older hooks send no data and count as attached).
      if (ev === 'hook:snapshot' && data && data.problem !== undefined) hookProblem = data.problem || null;
      if (!(tracker && tracker.hand)) status = ev === 'hook:snapshot' && data && data.attached === false ? 'Looking for the game’s connection…' : 'Connected. Advice starts with the next hand.';
      render();
      return;
    }
    if (ev === 'game:stage_began' && data && data.stageType === 'set_blinds') handStarts();
    if (claiming || booting) { pending.push([ev, data, snap]); return; }
    lastSnap = snap;
    if (tracker && gate.owner) tracker.handle(ev, data, snap);
  }

  async function start() {
    const saved = await store.get(UI_KEY);
    if (saved) ui = Object.assign(ui, saved);
    window.addEventListener('message', onMessage);
    (document.body || document.documentElement).appendChild(host);
    place();
    window.addEventListener('resize', place);
    let channel = null;
    try { channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('patio-solver-panel:extension') : null; } catch (e) { channel = null; }
    gate = PatioHandLog.onePanel({
      locks: htmlAttr('data-patio-solver-panels') === 'all' ? null : navigator.locks,
      name: 'patio-solver-panel:extension',
      channel,
      focused: usingThisWindow,
      onOwner: () => { boot(); },
      onStandby: (why) => standBy(why),
    });
    render();
    window.postMessage({ source: 'patio-solver-overlay', type: 'snapshot' }, location.origin);
    gate.start();
  }

  start();
})();
