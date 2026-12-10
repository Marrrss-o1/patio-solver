// The hand log in chrome.storage.local, one key per hand. A hand with its raw events is about
// 22 KB, and the old layout (reads and the whole log under one key) rewrote all of it two or three
// times a hand. Now a save writes the reads and the newest few hands, storage keeps the newest
// KEEP hands with their raw events for the "Hand log" export, and the page keeps only what the
// tracker keeps in memory (150 hands, raw events for the newest 100), so memory doesn't grow.
(function (g) {
  'use strict';
  const PREFIX = 'patioSolverHand:';
  const KEEP = 1000;
  // Hands a save rewrites even if they are already stored: shown cards and fits reach the newest
  // hand after it ends, and the one before it gets its result when the next hand starts.
  const REWRITE = 3;

  // area: chrome.storage.local wrapped in promises,
  //   get(keys | null) -> items (null if reading failed), set(items) -> { ok, error },
  //   remove(keys) -> { ok, error }, keys() -> every key without the values, null if reading
  //   failed (optional: chrome.storage.local.getKeys, Chrome 130).
  // dbKey: the key the reads are under.
  function create(area, dbKey, opts) {
    const keep = (opts && opts.keep) || KEEP;
    const keyOf = new WeakMap(); // hand-log entry -> its key
    let stored = []; // keys in storage, oldest first
    let storedSet = new Set();
    const used = new Set(); // every key handed out, stored or not
    let n = 0;
    const isHand = (k) => k.slice(0, PREFIX.length) === PREFIX;
    const baseKey = (e) => PREFIX + (e && e.t != null ? e.t : 'x' + Date.now() + '-' + n++);
    const keyTime = (k) => parseInt(k.slice(PREFIX.length), 10) || 0;
    const byTime = (a, b) => keyTime(a) - keyTime(b) || (a < b ? -1 : a > b ? 1 : 0);
    const firstError = (rs) => rs.find((r) => r && !r.ok) || { ok: true };
    const allKeys = async () => {
      if (area.keys) return area.keys();
      const all = await area.get(null);
      return all ? Object.keys(all) : null;
    };
    // If the saved reads couldn't be read at start, nothing is saved over them.
    let unreadable = false;
    const UNREADABLE = "the saved reads couldn't be read when the page opened, so nothing is saved over them. Reload the page.";

    // The reads, with the newest `memKeep` hands as their history (raw events kept on the newest
    // `rawKeep`). Only those hands are read: all 1,000 (about 22 MB) took seconds. Reads saved by
    // older versions carry the whole log; those hands are moved to their own keys here.
    async function load(memKeep, rawKeep) {
      const keys = await allKeys();
      const handKeys = keys ? keys.filter(isHand).sort(byTime) : [];
      const got = keys && (await area.get([dbKey].concat(handKeys.slice(-memKeep))));
      if (!got) { unreadable = true; return { db: { players: {}, history: [] }, error: UNREADABLE, hands: 0 }; }
      const db = got[dbKey] || { players: {} };
      const fromStore = new Set(handKeys);
      const byKey = new Map();
      for (const k of handKeys.slice(-memKeep)) if (got[k]) byKey.set(k, got[k]);
      const moved = {};
      for (const e of Array.isArray(db.history) ? db.history : []) {
        let k = baseKey(e);
        if (fromStore.has(k)) continue; // moved already
        while (byKey.has(k)) k = baseKey(e) + '-' + n++;
        byKey.set(k, e); moved[k] = e;
      }
      const list = [...byKey.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
      for (const k of handKeys) used.add(k);
      list.forEach(([k, e]) => { keyOf.set(e, k); used.add(k); });
      let error = null;
      if (Object.keys(moved).length) {
        const r = firstError([await area.set(moved)]);
        if (!r.ok) error = r.error; // they stay in the reads key; the first save that works moves them
      }
      stored = handKeys.concat(error ? [] : Object.keys(moved)).sort(byTime);
      storedSet = new Set(stored);
      const mem = list.slice(-memKeep).map((x) => x[1]);
      for (let i = 0; i < mem.length - rawKeep; i++) delete mem[i].raw;
      db.history = mem;
      return { db, error, hands: stored.length };
    }

    // Write the reads and the hands that are new or may have changed, then drop the oldest beyond
    // `keep`. A hand counts as stored only once a write with it worked, so after a failed save
    // (storage full, extension reloaded) the next one writes every hand still missing.
    function save(db) {
      if (unreadable) return Promise.resolve({ ok: false, error: UNREADABLE });
      const items = {};
      const reads = {};
      for (const k of Object.keys(db)) if (k !== 'history') reads[k] = db[k];
      items[dbKey] = reads;
      const list = db.history || [];
      const fresh = [];
      list.forEach((e, i) => {
        let k = keyOf.get(e);
        if (!k) {
          k = baseKey(e);
          while (used.has(k)) k = baseKey(e) + '-' + n++;
          keyOf.set(e, k);
          used.add(k);
        }
        if (!storedSet.has(k)) { items[k] = e; fresh.push(k); } else if (i >= list.length - REWRITE) items[k] = e;
      });
      return Promise.resolve(area.set(items)).then((r) => {
        if (!r || !r.ok) return r || { ok: false, error: 'no answer from storage' };
        for (const k of fresh) if (!storedSet.has(k)) { stored.push(k); storedSet.add(k); }
        const drop = stored.length > keep ? stored.splice(0, stored.length - keep) : [];
        for (const k of drop) storedSet.delete(k);
        return drop.length ? Promise.resolve(area.remove(drop)).then((r2) => firstError([r2])) : r;
      });
    }

    // Stored hands plus the ones in memory, oldest first. Hands still in memory come from memory
    // (newest fields), with their stored raw events where memory has dropped them.
    function withMemory(found, db, inRange) {
      const byKey = new Map();
      for (const k of Object.keys(found)) if (isHand(k) && found[k] && inRange(keyTime(k))) byKey.set(k, found[k]);
      for (const e of db.history || []) {
        if (!inRange((e && e.t) || 0)) continue;
        const k = keyOf.get(e) || baseKey(e);
        const s = byKey.get(k);
        byKey.set(k, !e.raw && s && s.raw ? Object.assign({}, e, { raw: s.raw }) : e);
      }
      return [...byKey.values()].sort((a, b) => (a.t || 0) - (b.t || 0));
    }

    // Every stored hand, oldest first. Copies from a second panel are left out (dropCopies): every caller rebuilds or
    // tags the reads from these.
    async function exportAll(db) {
      return dropCopies(withMemory((await area.get(null)) || {}, db, () => true));
    }

    // The hands with from < t <= to, oldest first. Only those keys are read (the key holds the
    // hand's time), so a session's export doesn't load all 1,000 hands. null if storage couldn't be
    // read.
    async function exportRange(db, from, to) {
      const inRange = (t) => t > from && t <= to;
      const keys = await allKeys();
      if (!keys) return null;
      const want = keys.filter((k) => isHand(k) && inRange(keyTime(k)));
      const found = want.length ? await area.get(want) : {};
      if (!found) return null;
      return withMemory(found, db, inRange);
    }

    // The time of every hand stored or in memory, oldest first (from the keys alone). null if
    // storage couldn't be read.
    async function times(db) {
      const keys = await allKeys();
      if (!keys) return null;
      const set = new Set(keys.filter(isHand).map(keyTime));
      for (const e of db.history || []) set.add((e && e.t) || 0);
      return [...set].sort((a, b) => a - b);
    }

    // Hands from an imported hand log, written under their own keys like any other. Hands already
    // stored (same start time) are left alone. Storage still keeps only the newest `keep`, so an
    // import of older hands into a full log keeps the newest of both.
    async function addHands(entries) {
      if (unreadable) return { ok: false, error: UNREADABLE, added: 0 };
      const items = {};
      const keys = [];
      for (const e of entries || []) {
        if (!e || e.t == null) continue;
        const k = baseKey(e);
        if (used.has(k) || items[k]) continue;
        items[k] = e;
        keys.push(k);
      }
      if (!keys.length) return { ok: true, added: 0 };
      const r = await area.set(items);
      if (!r || !r.ok) return Object.assign({ added: 0 }, r || { ok: false, error: 'no answer from storage' });
      for (const k of keys) { used.add(k); stored.push(k); storedSet.add(k); }
      stored.sort(byTime);
      const drop = stored.length > keep ? stored.splice(0, stored.length - keep) : [];
      for (const k of drop) storedSet.delete(k);
      const r2 = drop.length ? firstError([await area.remove(drop)]) : { ok: true };
      return Object.assign({ added: keys.length - drop.filter((k) => items[k]).length }, r2);
    }

    // How many hands stored under another key are copies of `entries` (copyKey): a second panel logging the same table.
    // Only the keys within COPY_MS of each hand are read. null if storage couldn't be read or can't list its keys
    // without reading every hand (chrome.storage.local.getKeys came in Chrome 130).
    async function copiesOf(entries) {
      const want = (entries || []).map((e) => ({ e, k: copyKey(e) })).filter((x) => x.k && x.e.t != null);
      if (!want.length) return 0;
      if (!area.keys) return null;
      const keys = await area.keys();
      if (!keys) return null;
      const own = new Set(want.map((x) => keyOf.get(x.e) || baseKey(x.e)));
      const near = keys.filter((k) => isHand(k) && !own.has(k) && want.some((x) => Math.abs(keyTime(k) - x.e.t) < COPY_MS));
      if (!near.length) return 0;
      const got = await area.get(near);
      if (!got) return null;
      const ks = new Set(want.map((x) => x.k));
      return near.filter((k) => got[k] && ks.has(copyKey(got[k]))).length;
    }

    return { load, save, exportAll, exportRange, times, addHands, copiesOf, count: () => stored.length };
  }

  // ---------- copies from a second panel ----------
  // Two panels open on one table (10 Dec from 22:08, most likely two tabs) each log every hand, with their own advice,
  // under start times 1-3 ms apart. Rebuilding the reads from such a log counts those hands twice. A copy has the same
  // dealt cards' ids (game:cards_dealt_to_player's uniqueIDs, which the game draws fresh each hand) within COPY_MS; the
  // start time + hero's cards key the log tools and Import use misses it, since the start times differ.
  const COPY_MS = 5000;
  function copyKey(e) {
    const raw = e && Array.isArray(e.raw) ? e.raw : null;
    const r = raw && raw.find((x) => x && x.ev === 'game:cards_dealt_to_player');
    const ids = r && Array.isArray(r.d) ? r.d.map((c) => c && c.cardData && c.cardData.uniqueID) : null;
    return ids && ids.length && ids.every((x) => x != null) ? JSON.stringify(ids) : null;
  }
  // The hands without the copies: of each set of copies the first in list order is kept (in a list sorted by time, the
  // earliest). Hands with no dealt cards' ids (no raw events) are all kept. `info.copies` counts what was dropped.
  function dropCopies(list, info) {
    const seen = new Map();
    const out = [];
    let dropped = 0;
    for (const e of list || []) {
      const k = copyKey(e);
      const prev = k ? seen.get(k) : null;
      if (prev && prev.some((t) => Math.abs((e.t || 0) - t) < COPY_MS)) { dropped++; continue; }
      if (k) { if (prev) prev.push(e.t || 0); else seen.set(k, [e.t || 0]); }
      out.push(e);
    }
    if (info) info.copies = (info.copies || 0) + dropped;
    return out;
  }

  // ---------- one panel at a time (v1.8.63) ----------
  // The copies above came from two panels running at once: each solved every decision (each getting about half the
  // computer), logged every hand, and saved its own reads over the other's, so a link, Mark mode or Leave out tapped in
  // one tab could be undone by the other's next save. Now one panel at a time owns the reads and the hand log: the one
  // holding a Web Lock (navigator.locks, shared by the tabs of one site in one browser profile; it goes when its page
  // goes). The others stand by, with no solving, logging or saving, and load the reads afresh when they take over.
  //
  // Ownership moves only where a hand starts (set_blinds), so every hand is logged once and whole:
  //   - to a panel whose "Use this tab" was tapped;
  //   - to the panel in the window being used (visible and focused), unless the owner is in a hand at another table;
  //   - to any panel at this table if the owner didn't start this hand here within graceMs (it is in the lobby, at
  //     another table between hands, or its page stopped getting the game's events). The owner says where it starts and
  //     ends hands on a BroadcastChannel; without one, only the first two apply.
  // and to a waiting panel when the owner's page closes (it tracks from the next hand). It moves at most once a start: the
  // tabs see a start in either order, and a panel the lock was just taken from doesn't take it back. With no Web Locks every panel is
  // an owner, as before; the copies check above still says so then.
  //
  // opts: { locks (navigator.locks), name (the lock's name), channel (a BroadcastChannel, optional), focused() -> bool,
  //   onOwner(why), onStandby(why), graceMs, now() -> ms, wait(ms) -> Promise (tests) }.
  // why: 'alone' (no Web Locks), 'free', 'freed' (the owner's page closed), 'tapped', 'focus', 'away'; standby 'busy'
  // (another panel owned it when this one started), 'moved' (another panel took it).
  const PANEL_GRACE_MS = 1000;
  const PANEL_HAND_MS = 10 * 60000; // a hand start with no end this long ago no longer counts as a hand in progress
  function onePanel(opts) {
    const o = opts || {};
    const locks = o.locks && typeof o.locks.request === 'function' ? o.locks : null;
    const name = o.name || 'patio-solver-panel';
    const grace = o.graceMs != null ? o.graceMs : PANEL_GRACE_MS;
    const now = o.now || (() => Date.now());
    const wait = o.wait || ((ms) => new Promise((res) => setTimeout(res, ms)));
    const focused = o.focused || (() => false);
    const ch = o.channel || null;
    const me = { owner: false, want: false, why: null };
    let last = null; // the owner's newest word: { kind 'hand' | 'end', table, at }
    const started = new Map(); // table -> when the owner last started a hand there
    if (ch) {
      ch.onmessage = (e) => {
        const d = e && e.data;
        if (!d || (d.kind !== 'hand' && d.kind !== 'end') || d.table == null) return;
        last = { kind: d.kind, table: String(d.table), at: +d.at || now() };
        if (d.kind === 'hand') started.set(last.table, last.at);
      };
    }
    const tell = (fn, why) => { try { if (fn) fn(why); } catch (e) { /* the panel's own trouble */ } };
    const say = (kind, table) => { if (ch) try { ch.postMessage({ kind, table: String(table), at: now() }); } catch (e) { /* closed */ } };
    let token = 0; // the newest request; an older one that is granted lets go at once
    let queued = null; // AbortController of the request waiting for the owner's page to close
    // The lock callback: held until the page goes or another panel takes it.
    const holder = (t, why) => (lock) => {
      if (!lock || t !== token) return null;
      queued = null;
      me.owner = true; me.want = false; me.why = why;
      tell(o.onOwner, why);
      return new Promise(() => {});
    };
    // A held lock that another panel took (the request's promise rejects); an aborted wait of our own is older.
    let lostAt = null; // when another panel last took the lock from this one (always at a hand's start)
    const lost = (t) => () => {
      if (t !== token || !me.owner) return;
      me.owner = false; me.why = 'moved'; lostAt = now();
      tell(o.onStandby, 'moved');
      queue();
    };
    function queue() {
      const t = ++token;
      const ac = typeof AbortController === 'function' ? new AbortController() : null;
      queued = ac;
      locks.request(name, ac ? { signal: ac.signal } : {}, holder(t, 'freed')).then(() => {}, lost(t));
    }
    // Resolves true once this panel holds the lock.
    function take(why) {
      return new Promise((res) => {
        if (queued) { try { queued.abort(); } catch (e) { /* granted already */ } queued = null; }
        const t = ++token;
        const h = holder(t, why);
        locks.request(name, { steal: true }, (lock) => { const r = h(lock); res(me.owner); return r; }).then(() => {}, lost(t));
      });
    }
    const elsewhere = (key, t0) => !!(last && last.kind === 'hand' && last.table !== key && t0 - last.at < PANEL_HAND_MS);
    const startedHere = (key, t0) => { const a = started.get(key); return a != null && Math.abs(a - t0) <= grace; };
    // Both tabs see a hand start at about the same time, in either order. A panel another one has just taken the lock
    // from (for this start) doesn't take it back, whatever its own rule says: ownership moves at most once a start.
    const justLost = (t0) => lostAt != null && Math.abs(t0 - lostAt) <= grace;
    async function reason(key, t0) {
      if (me.want) return 'tapped';
      if (justLost(t0) || elsewhere(key, t0)) return null;
      if (focused()) return 'focus';
      if (!ch || startedHere(key, t0)) return null;
      await wait(grace);
      if (me.owner) return null;
      if (me.want) return 'tapped';
      return justLost(t0) || startedHere(key, t0) || elsewhere(key, t0) ? null : 'away';
    }
    return {
      // Resolves true if this panel owns the reads (with no Web Locks, at once).
      start() {
        if (!locks) { me.owner = true; me.why = 'alone'; tell(o.onOwner, 'alone'); return Promise.resolve(true); }
        return new Promise((res) => {
          const t = ++token;
          const h = holder(t, 'free');
          locks.request(name, { ifAvailable: true }, (lock) => {
            if (lock) { const r = h(lock); res(true); return r; }
            me.why = 'busy';
            tell(o.onStandby, 'busy');
            queue();
            res(false);
            return null;
          }).then(() => {}, lost(t));
        });
      },
      // A hand starts at `table` (set_blinds at a private table). Resolves true if this panel owns it: the owner says so
      // on the channel; a panel standing by takes over if one of the rules above says so. Events from here on are this
      // hand's: a panel taking over keeps them until it has loaded.
      handStart(table) {
        const key = String(table), t0 = now();
        if (me.owner || !locks) { say('hand', key); return Promise.resolve(true); }
        // A panel that takes over plays this hand here, and says so like an owner (for a third tab deciding).
        return reason(key, t0).then((why) => (why && !me.owner ? take(why).then((own) => { if (own) say('hand', key); return own; }) : me.owner));
      },
      handEnd(table) { if (me.owner) say('end', table); },
      // "Use this tab": take over at the next hand.
      use() { if (!me.owner) me.want = true; },
      get owner() { return me.owner; },
      get want() { return me.want; },
      get why() { return me.why; },
      get shared() { return !!locks; },
    };
  }

  // ---------- exports of new hands ----------
  // Every export used to hold every stored hand (up to 1,000, about 20 MB by 5 Nov). Now "New
  // hands" holds only the hands after the export mark: the time of the newest hand that every
  // export so far has covered without a gap.
  //
  // Only the newest hand can still change after it is stored (shown cards arrive after it ends,
  // its result when the next hand starts), so it moves the mark only once it has its result and
  // ended a minute ago. Otherwise it goes into the next export too, and merging the files keeps
  // the fuller copy (test/merge-logs.js).
  const SETTLE_MS = 60000;
  // mark: the current mark (null: nothing exported since this version; hands before `from` count
  // as exported, because every older export held every hand). times: every hand's time, oldest
  // first (times()). entries: the hands just exported or imported. from: the export's lower bound.
  function nextMark(mark, times, entries, now, from) {
    const got = new Map();
    for (const e of entries || []) if (e && e.t != null) got.set(e.t, e);
    let m = mark != null ? mark : from != null ? from : -Infinity;
    const n = times.length;
    for (let i = 0; i < n; i++) {
      const t = times[i];
      if (t <= m) continue;
      const e = got.get(t);
      if (!e) break; // a hand this export didn't have: the mark stops before it
      if (i === n - 1 && (!e.net || now - t < SETTLE_MS)) break;
      m = t;
    }
    return m === -Infinity ? null : m;
  }

  // Sessions: runs of hands with no break of `gap` or more (45 minutes; hands take a minute or
  // two, and the longest break inside one of Marwin's sessions was 24 minutes). Oldest first.
  const SESSION_GAP = 45 * 60000;
  function sessions(times, gap) {
    const g = gap || SESSION_GAP;
    const out = [];
    for (const t of times) {
      const s = out[out.length - 1];
      if (s && t - s.to < g) { s.to = t; s.n++; } else out.push({ from: t, to: t, n: 1 });
    }
    return out;
  }

  // The export file: one hand per line. Still one JSON array, about 40% smaller than indenting
  // every field, and a text editor can still open it.
  function toFile(hands) {
    return '[\n' + hands.map((h) => JSON.stringify(h)).join(',\n') + '\n]\n';
  }

  // patio-hand-log-2026-11-05-1054-to-1131.json (local time; the end's date only if it differs).
  function fileName(hands) {
    const pad = (x) => String(x).padStart(2, '0');
    const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    const hm = (d) => pad(d.getHours()) + pad(d.getMinutes());
    const ts = hands.map((h) => h && h.t).filter((t) => t > 0);
    if (!ts.length) return 'patio-hand-log.json';
    const a = new Date(Math.min(...ts)), b = new Date(Math.max(...ts));
    return `patio-hand-log-${day(a)}-${hm(a)}-to-${day(a) === day(b) ? '' : day(b) + '-'}${hm(b)}.json`;
  }

  const api = { create, PREFIX, KEEP, REWRITE, SETTLE_MS, SESSION_GAP, COPY_MS, copyKey, dropCopies, onePanel, PANEL_GRACE_MS, nextMark, sessions, toFile, fileName };
  g.PatioHandLog = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
