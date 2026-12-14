/* MG Fleet Cloud — offline-first data layer.
 *
 * The app works on one in-memory JSON document (`db`, lists of records). This file:
 *   1. loads that document from the server, or from the encrypted copy on this device
 *      when there is no internet, then starts the app;
 *   2. on every save, works out which records changed and puts them in the outbox
 *      (confirmed on the device before the app reports success);
 *   3. sends the outbox to the server with an operation id, so a retry is never applied
 *      twice, and pulls changes made on other devices every few seconds;
 *   4. sets aside anything the server refuses (conflicts) for review instead of losing it.
 */
(function () {
  'use strict';
  const C = window.MGCloud;

  if (/access_token=|error_description=/.test(location.hash)) { location.replace('/login' + location.hash); return; }
  const session = C.getSession();
  if (!session) { location.replace('/login'); return; }

  const SKIP = new Set(['version', 'settings', 'audit', 'changeLog']);
  const OBJECT_KEYS = ['imagePool37', 'deviceConfirmations'];
  const LOCAL_ONLY_SETTINGS = ['sequence10', 'users26'];
  const NON_ADMIN_SETTINGS = ['printCounts11'];
  const DEVICE = localStorage.getItem('mgDeviceId') || (() => {
    const id = crypto.randomUUID(); localStorage.setItem('mgDeviceId', id); return id; })();

  const store = MGStore.create(session.user_id || session.email);
  MGStore.persist();

  // ---------------- state ----------------
  let me = null, numbered = new Set(), kindLabels = {};
  const server = new Map();   // key -> {kind,id,version,json,data}  last confirmed by the server
  let serverSettings = { data: {}, version: 1 };
  let outbox = store.readOutbox(); // {ops:{key:{kind,id,op,base,data}}, settings, inflight, conflicts}
  let lastPull = null;        // server time of the last successful pull
  let revision = 1;
  const status = { online: navigator.onLine, syncing: false, error: '', lastSync: null };
  const listeners = new Set();

  const key = (k, id) => k + '\u0000' + id;
  const canon = v => JSON.stringify(sortKeys(v));
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
    return v;
  }
  const settingsForCloud = s => { const c = Object.assign({}, s); LOCAL_ONLY_SETTINGS.forEach(k => delete c[k]); return c; };
  const pendingCount = () => Object.keys(outbox.ops).length + (outbox.settings ? 1 : 0);
  function notify() { for (const f of listeners) { try { f(); } catch {} } }

  // ---------------- view = server + outbox ----------------
  const view = new Map(); // key -> canonical json the app currently holds
  function rebuildView(dbObj) {
    view.clear();
    for (const [k, v] of Object.entries(dbObj)) {
      if (SKIP.has(k)) continue;
      if (Array.isArray(v)) for (const x of v) { if (x && typeof x.id === 'string') view.set(key(k, x.id), canon(x)); }
      else if (OBJECT_KEYS.includes(k)) view.set(key('$' + k, 'value'), canon(v));
    }
  }

  function buildDb() {
    const d = { version: 1, settings: Object.assign({}, serverSettings.data),
      cars: [], drivers: [], shifts: [], transactions: [], oils: [], visa: [], audit: [], changeLog: [] };
    const rows = new Map();
    for (const [k, r] of server) rows.set(k, { kind: r.kind, id: r.id, data: r.data });
    for (const [k, o] of Object.entries(outbox.ops)) {
      if (o.op === 'delete') rows.delete(k); else rows.set(k, { kind: o.kind, id: o.id, data: o.data });
    }
    for (const r of rows.values()) {
      if (r.kind[0] === '$') d[r.kind.slice(1)] = r.data;
      else (d[r.kind] = d[r.kind] || []).push(r.data);
    }
    if (outbox.settings) Object.assign(d.settings, outbox.settings.data);
    d.settings.sequence10 = 0;
    if (me.role !== 'admin') {
      try { Object.assign(d.settings, JSON.parse(localStorage.getItem(store.ns + ':look') || '{}')); } catch {}
    }
    rebuildView(d);
    return d;
  }

  function takeServerState(state) {
    server.clear();
    for (const r of state.records) server.set(key(r.kind, r.id), { kind: r.kind, id: r.id, version: r.version, data: r.data });
    if (state.settings) serverSettings = { data: state.settings.data, version: state.settings.version };
  }
  function snapshot() {
    return { me, numbered: [...numbered], kindLabels, lastPull, settings: serverSettings,
      records: [...server.values()].map(r => ({ kind: r.kind, id: r.id, version: r.version, data: r.data })) };
  }
  let snapTimer = null;
  function saveSnapshotSoon() {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => store.saveSnapshot(snapshot()).catch(e => console.warn('[MG] snapshot', e)), 1500);
  }

  // ---------------- local save (called synchronously by the app) ----------------
  function stage(next) {
    let changed = 0;
    const seen = new Set();
    const consider = (kind, id, data) => {
      const k = key(kind, id); seen.add(k);
      const json = canon(data);
      if (view.get(k) === json) return;
      const prev = outbox.ops[k], onServer = server.get(k);
      if (onServer && canon(onServer.data) === json) delete outbox.ops[k]; // back to the server copy
      else outbox.ops[k] = { kind, id, op: 'upsert', base: prev ? prev.base : (onServer ? onServer.version : null),
        data: JSON.parse(JSON.stringify(data)), at: Date.now() };
      view.set(k, json); changed++;
    };
    for (const [k, v] of Object.entries(next)) {
      if (SKIP.has(k)) continue;
      if (Array.isArray(v)) { for (const x of v) if (x && typeof x.id === 'string') consider(k, x.id, x); }
      else if (OBJECT_KEYS.includes(k) && v !== undefined) consider('$' + k, 'value', v);
    }
    for (const k of [...view.keys()]) {
      if (seen.has(k)) continue;
      const [kind, id] = k.split('\u0000');
      const prev = outbox.ops[k], onServer = server.get(k);
      if (onServer) outbox.ops[k] = { kind, id, op: 'delete', base: prev ? prev.base : onServer.version, at: Date.now() };
      else delete outbox.ops[k]; // created and removed before reaching the server
      view.delete(k); changed++;
    }
    // settings
    const cloud = settingsForCloud(next.settings || {});
    const current = Object.assign({}, serverSettings.data, outbox.settings ? outbox.settings.data : {});
    if (me.role === 'admin') {
      if (canon(cloud) !== canon(serverSettings.data)) { outbox.settings = { data: cloud }; changed++; }
      else if (outbox.settings) { outbox.settings = null; changed++; }
    } else {
      const shared = Object.assign({}, current), look = {};
      let sharedChanged = false;
      for (const k of new Set([...Object.keys(current), ...Object.keys(cloud)])) {
        if (canon(current[k]) === canon(cloud[k])) continue;
        if (NON_ADMIN_SETTINGS.includes(k)) { shared[k] = cloud[k]; sharedChanged = true; }
        else look[k] = cloud[k];
      }
      if (Object.keys(look).length) localStorage.setItem(store.ns + ':look', JSON.stringify(look));
      if (sharedChanged) { outbox.settings = { data: shared }; changed++; }
    }
    return changed;
  }

  // ---------------- talking to the server ----------------
  function batchFrom(keys) {
    return keys.map(k => {
      const o = outbox.ops[k];
      if (o.op === 'delete') return { op: 'delete', kind: o.kind, id: o.id, version: o.base };
      let data = o.data;
      if (o.base === null && numbered.has(o.kind) && data && typeof data === 'object' && data.number10) {
        data = Object.assign({}, data); delete data.number10; // the server numbers new documents
      }
      return { op: 'upsert', kind: o.kind, id: o.id, version: o.base, data };
    });
  }
  function settingsArgs() {
    return outbox.settings ? { p_settings: outbox.settings.data, p_settings_version: serverSettings.version } : {};
  }
  function applyResult(keys, sentOps, sentSettings, res) {
    const byKey = new Map(((res && res.records) || []).map(r => [key(r.kind, r.id), r]));
    keys.forEach((k, i) => {
      const r = byKey.get(k), sent = sentOps[i], cur = outbox.ops[k];
      if (!r) return;
      if (r.deleted) server.delete(k);
      else {
        let data = cur && cur.at === sent.at ? cur.data : sent.data;
        if (r.number10 && data && typeof data === 'object') {
          data = Object.assign({}, data, { number10: r.number10 });
          patchAppRecord(r.kind, r.id, o => { o.number10 = r.number10; });
        }
        server.set(k, { kind: r.kind, id: r.id, version: r.version, data: JSON.parse(JSON.stringify(data)) });
      }
      if (cur && cur.at === sent.at) delete outbox.ops[k];       // done
      else if (cur && !r.deleted) cur.base = r.version;          // edited again meanwhile: keep, rebased
    });
    if (sentSettings && res && res.settingsVersion) {
      serverSettings = { data: Object.assign({}, sentSettings.data), version: res.settingsVersion };
      if (outbox.settings === sentSettings) outbox.settings = null;
    }
    store.writeOutbox(outbox);
    saveSnapshotSoon();
  }
  function patchAppRecord(kind, id, fn) {
    try {
      /* global db */
      const list = kind[0] === '$' ? null : db[kind];
      const row = list && list.find(x => x.id === id);
      if (row) { fn(row); view.set(key(kind, id), canon(row)); }
    } catch {}
  }

  // synchronous path: used right after a save when online and nothing older is waiting
  function flushNowSync(keys) {
    const ops = keys.map(k => outbox.ops[k]);
    const sentSettings = outbox.settings;
    const opId = crypto.randomUUID();
    outbox.inflight = { opId, keys, ats: ops.map(o => o.at), at: Date.now() };
    store.writeOutbox(outbox);
    const res = C.rpcSync('save_changes', Object.assign({ p_changes: batchFrom(keys), p_op_id: opId,
      p_since: lastPull, p_device: DEVICE }, settingsArgs()));
    outbox.inflight = null;
    applyResult(keys, ops, sentSettings, res);
    status.lastSync = Date.now(); status.error = '';
  }

  // asynchronous queue sender with retry/backoff
  let backoff = 0, nextTry = 0;
  async function flushQueue() {
    if (status.syncing || !pendingCount() || Date.now() < nextTry) return;
    status.syncing = true; notify();
    try {
      while (pendingCount()) {
        let keys, opId, ats;
        if (outbox.inflight && outbox.inflight.keys.every(k => outbox.ops[k])) {
          // a batch that may or may not have reached the server: resend with the same id,
          // the server replays its stored result instead of applying it twice
          ({ keys, opId, ats } = outbox.inflight);
        } else {
          keys = Object.keys(outbox.ops).sort((a, b) => outbox.ops[a].at - outbox.ops[b].at).slice(0, 300);
          opId = crypto.randomUUID(); ats = keys.map(k => outbox.ops[k].at);
          outbox.inflight = { opId, keys, ats, at: Date.now() };
          store.writeOutbox(outbox);
        }
        const ops = keys.map((k, i) => Object.assign({}, outbox.ops[k], { at: ats[i] })), sentSettings = outbox.settings;
        try {
          const res = await C.rpc('save_changes', Object.assign({ p_changes: batchFrom(keys), p_op_id: opId,
            p_since: lastPull, p_device: DEVICE }, settingsArgs()));
          outbox.inflight = null;
          applyResult(keys, ops, sentSettings, res);
          status.online = true; status.error = ''; status.lastSync = Date.now(); backoff = 0;
        } catch (e) {
          if (e.offline) throw e;
          outbox.inflight = null; store.writeOutbox(outbox);
          await isolate(keys); // a refused batch: find which changes the server refuses
        }
      }
      await pull();
    } catch (e) {
      if (e.offline) { status.online = false; } else status.error = e.message;
      backoff = Math.min(backoff ? backoff * 2 : 5000, 300000); nextTry = Date.now() + backoff;
    } finally { status.syncing = false; notify(); }
  }
  async function isolate(keys) {
    for (const k of keys) {
      const o = outbox.ops[k]; if (!o) continue;
      const opId = crypto.randomUUID();
      try {
        const res = await C.rpc('save_changes', { p_changes: batchFrom([k]), p_op_id: opId, p_since: lastPull, p_device: DEVICE });
        applyResult([k], [o], null, res);
      } catch (e) {
        if (e.offline) throw e;
        outbox.conflicts.push({ key: k, change: o, error: e.message, at: Date.now() });
        delete outbox.ops[k];
        store.writeOutbox(outbox);
        // show the server's version again in the app
        const s = server.get(k);
        if (s) replaceAppRecord(s.kind, s.id, s.data); else removeAppRecord(o.kind, o.id);
      }
    }
    if (outbox.settings) {
      try {
        const sent = outbox.settings;
        const res = await C.rpc('save_changes', Object.assign({ p_changes: [], p_op_id: crypto.randomUUID() }, settingsArgs()));
        applyResult([], [], sent, res);
      } catch (e) {
        if (e.offline) throw e;
        outbox.conflicts.push({ key: 'settings', change: { kind: 'settings', id: '1', data: outbox.settings.data }, error: e.message, at: Date.now() });
        outbox.settings = null; store.writeOutbox(outbox);
      }
    }
    scheduleRender();
  }

  // ---------------- pulling other devices' changes ----------------
  let pulling = false;
  async function pull() {
    if (pulling || !me) return; pulling = true;
    try {
      const since = lastPull ? new Date(new Date(lastPull).getTime() - 10000).toISOString() : new Date(0).toISOString();
      const res = await C.rpc('sync_since', { p_since: since });
      let touched = 0;
      for (const r of res.records || []) {
        const k = key(r.kind, r.id), cur = server.get(k);
        if (cur && cur.version >= r.version) continue;
        server.set(k, { kind: r.kind, id: r.id, version: r.version, data: r.data });
        if (outbox.ops[k]) continue; // our pending change wins locally; the server will judge it
        replaceAppRecord(r.kind, r.id, r.data); touched++;
      }
      for (const d of res.deleted || []) {
        const k = key(d.kind, d.id);
        if (!server.has(k)) continue;
        server.delete(k);
        if (!outbox.ops[k]) { removeAppRecord(d.kind, d.id); touched++; }
      }
      if (res.settings && res.settings.version > serverSettings.version) {
        serverSettings = { data: res.settings.data, version: res.settings.version };
        if (!outbox.settings) { try { Object.assign(db.settings, res.settings.data); touched++; } catch {} }
      }
      lastPull = res.now; status.online = true; status.lastSync = Date.now();
      if (touched) { saveSnapshotSoon(); scheduleRender(); }
      else saveSnapshotSoon();
    } catch (e) {
      if (e.offline) status.online = false; else status.error = e.message;
    } finally { pulling = false; notify(); }
  }
  function replaceAppRecord(kind, id, data) {
    try {
      const copy = JSON.parse(JSON.stringify(data));
      if (kind[0] === '$') db[kind.slice(1)] = copy;
      else {
        const list = db[kind] = db[kind] || [];
        const i = list.findIndex(x => x.id === id);
        if (i >= 0) list[i] = copy; else list.push(copy);
      }
      view.set(key(kind, id), canon(copy));
      syncAppBaseline();
    } catch {}
  }
  function removeAppRecord(kind, id) {
    try {
      if (kind[0] !== '$' && db[kind]) db[kind] = db[kind].filter(x => x.id !== id);
      view.delete(key(kind, id));
      syncAppBaseline();
    } catch {}
  }
  function syncAppBaseline() {
    // the app compares its data with `saved10` to find what changed; keep them in step
    try { saved10 = JSON.stringify(db); previousAuditSnapshot = auditSnapshot(); } catch {}
  }
  let renderPending = false;
  function scheduleRender() {
    if (renderPending) return; renderPending = true;
    const tryRender = () => {
      const modal = document.getElementById('modal');
      if (modal && modal.open) return setTimeout(tryRender, 1500); // don't redraw under an open form
      renderPending = false;
      try { if (typeof render === 'function' && unlocked) render(); } catch (e) { console.warn(e); }
      publishSoon();
    };
    setTimeout(tryRender, 50);
  }

  // ---------------- conflicts ----------------
  function conflicts() { return outbox.conflicts.slice(); }
  function resolveConflict(i, action) {
    const c = outbox.conflicts[i]; if (!c) return;
    outbox.conflicts.splice(i, 1);
    if (action === 'retry' && c.key !== 'settings') {
      const s = server.get(c.key);
      outbox.ops[c.key] = Object.assign({}, c.change, { base: s ? s.version : null, at: Date.now() });
      if (c.change.op !== 'delete') replaceAppRecord(c.change.kind, c.change.id, c.change.data);
      else removeAppRecord(c.change.kind, c.change.id);
    }
    store.writeOutbox(outbox);
    scheduleRender(); notify(); flushQueue();
  }

  // ---------------- statements for drivers and car owners ----------------
  let publishTimer = null, published = new Map();
  function publishSoon() { clearTimeout(publishTimer); publishTimer = setTimeout(publish, 2500); }
  async function publish() {
    if (!status.online || !me || me.role === 'driver' || me.role === 'owner') return;
    try {
      const drivers = [], owners = [];
      for (const d of db.drivers || []) {
        const item = { driver_id: d.id, rows: ledger(d.id).map(r => ({ date: r.date, description: r.description,
          credit: r.credit || 0, debit: r.debit || 0, custody: r.custody || 0 })), totals: driverTotals(d) };
        const sig = canon(item);
        if (published.get('d' + d.id) !== sig) { drivers.push(item); published.set('d' + d.id, sig); }
      }
      for (const o of db.owners18 || []) {
        const item = { owner_id: o.id, data: ownerData(o) };
        const sig = canon(item);
        if (published.get('o' + o.id) !== sig) { owners.push(item); published.set('o' + o.id, sig); }
      }
      const at = new Date().toISOString();
      if (drivers.length) await C.request('POST', '/rest/v1/driver_statements?on_conflict=driver_id',
        drivers.map(r => Object.assign(r, { computed_at: at })), { Prefer: 'resolution=merge-duplicates,return=minimal' });
      if (owners.length) await C.request('POST', '/rest/v1/owner_statements?on_conflict=owner_id',
        owners.map(r => Object.assign(r, { computed_at: at })), { Prefer: 'resolution=merge-duplicates,return=minimal' });
    } catch (e) { published = new Map(); console.warn('[MG] statements', e); }
  }
  function driverTotals(d) {
    const b = balance(d.id), t = { due: b.due, custody: b.custody, net: b.net, name: d.name || '' };
    try { t.available = availableBalance(d.id).available; } catch {}
    try { t.reserve = reserve21(d.id).held; } catch {}
    try { t.cardHeld = cardTotalsV9(d.id).driverHeld; } catch {}
    try {
      const tx = (db.transactions || []).filter(x => x.driver === d.id);
      t.loans = round(sum(tx.filter(x => x.type === 'loan'), x => x.amount));
      t.deductions = round(sum(tx.filter(x => x.type === 'deduct'), x => x.amount));
      t.paid = round(sum(tx.filter(x => x.type === 'payment'), x => x.amount));
    } catch {}
    try {
      const p = payrollData24(d.id);
      t.cycles = p.cycles.map(c => ({ n: c.n, done: c.ss.length, required: c.required, complete: c.complete,
        from: c.from || '', to: c.to || '', target: c.target, paid: c.paid, offset: c.offset, remaining: c.remaining, status: c.status }));
      t.payrollDays = p.cfg.days; t.payrollHold = p.cfg.hold;
    } catch {}
    return t;
  }
  function ownerData(o) {
    const cars = (db.cars || []).filter(c => c.owner18 === o.id);
    const share = Number.isFinite(Number(o.profitShare)) ? Number(o.profitShare) : 100;
    const months = new Set();
    for (const s of db.shifts || []) if (cars.some(c => c.id === s.car)) months.add(String(s.date).slice(0, 7));
    const carRows = cars.map(c => ({ id: c.id, plate: c.plate, name: c.name,
      months: [...months].sort().map(m => {
        const p = pnl(m + '-01', m + '-31', c.id);
        return { month: m, gross: p.gross, fuel: p.fuel, allowance: p.allowance, shares: p.shares,
          maintenance: p.maintenance, overhead: p.overhead, fees: p.fees, profit: p.profit, shifts: p.shifts };
      }) }));
    const moves = (db.cashMoves18 || []).filter(x => x.owner === o.id).map(x => ({ date: x.date, time: x.time || '',
      type: x.type, amount: x.amount, gross: x.gross31 || x.amount, note: x.note || '', number: x.number10 || '' }));
    const fees = (db.companyExpenses || []).filter(e => e.ownerMove31 && moves.length &&
      (db.cashMoves18 || []).some(m => m.id === e.ownerMove31 && m.owner === o.id)).map(e => ({ date: e.date, amount: e.amount, note: e.note || '' }));
    const loans = (db.transactions || []).filter(t => t.owner32 === o.id).map(t => ({ date: t.date, amount: t.amount,
      driver: driverName(t.driver), note: t.note || '' }));
    const shifts = (db.shifts || []).filter(s => cars.some(c => c.id === s.car)).map(s => {
      const c = calc(s);
      return { date: s.date, car: s.car, slot: s.slot, driver: driverName(s.driver), gross: round(Number(s.cash) + Number(s.card)),
        fuel: s.fuel, expense: round(Number(s.expense) + sum(s.miscItems || [], x => x.amount)), net: c.net, driverShare: c.share, company: c.company };
    });
    return { name: o.name, share, cars: carRows, moves, fees, loans, shifts, netReceived: ownerBalance32(o.id) };
  }

  // ---------------- boot: get the data, then start the app ----------------
  async function boot() {
    let state = null, source = 'server';
    try {
      state = await withTimeout(C.rpc('load_state'), 15000);
      if (!state.me) { C.logout('هذا الحساب غير مفعّل؛ تواصل مع الإدارة', true); return; }
      me = state.me;
      const rules = await C.request('GET', '/rest/v1/kind_rules?select=kind,label,numbered');
      numbered = new Set(rules.filter(r => r.numbered).map(r => r.kind));
      kindLabels = Object.fromEntries(rules.map(r => [r.kind, r.label]));
      takeServerState(state);
      const pullNow = await C.rpc('sync_since', { p_since: new Date(Date.now() + 3600e3).toISOString() });
      lastPull = pullNow.now; status.online = true; status.lastSync = Date.now();
      store.saveSnapshot(snapshot()).catch(e => console.warn('[MG] snapshot', e));
    } catch (e) {
      if (!e.offline) return fatal(e.message);
      const snap = await store.loadSnapshot().catch(() => null);
      if (!snap) return fatal('مفيش اتصال بالإنترنت، ومفيش نسخة محفوظة على الجهاز ده لسه. افتح البرنامج مرة واحدة وإنت متصل.');
      if (!C.offlineAllowed()) return fatal('آخر تسجيل دخول مؤكد على الجهاز ده عدى عليه أكتر من 30 يوم. اتصل بالإنترنت وسجّل الدخول.');
      me = snap.me; numbered = new Set(snap.numbered || []); kindLabels = snap.kindLabels || {};
      lastPull = snap.lastPull;
      takeServerState({ records: snap.records, settings: snap.settings });
      status.online = false; source = 'device';
    }
    if (me.role === 'driver') { location.replace('/driver'); return; }
    if (me.role === 'owner') { location.replace('/owner'); return; }
    window.MGCloud.me = me;
    window.MGCloud.source = source;
    for (const src of ['/js/vendor-jszip.js', '/js/vendor-pdflib.js', '/js/app.js', '/js/post.js']) await loadScript(src);
    setInterval(() => { if (navigator.onLine) flushQueue(); }, 5000);
    setInterval(() => { if (navigator.onLine && !pendingCount()) pull(); }, 10000);
    addEventListener('online', () => { status.online = true; nextTry = 0; flushQueue(); pull(); notify(); });
    addEventListener('offline', () => { status.online = false; notify(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { nextTry = 0; flushQueue(); pull(); } });
    if (pendingCount()) flushQueue();
    publishSoon();
  }
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => { const e = Error('timeout'); e.offline = true; rej(e); }, ms))]);
  }
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const s = document.createElement('script'); s.src = src; s.onload = resolve;
      s.onerror = () => reject(Error('تعذر تحميل ' + src)); document.body.appendChild(s);
    });
  }
  function fatal(message) {
    const g = document.getElementById('gate');
    g.hidden = false;
    g.innerHTML = '<div class="gate-card" style="max-width:460px;margin:12vh auto;padding:28px;background:#fff;border-radius:16px;text-align:center;line-height:1.9">' +
      '<h2>تعذر فتح البرنامج</h2><p>' + String(message).replace(/[<>&]/g, '') + '</p>' +
      '<button onclick="location.reload()">إعادة المحاولة</button> <button class="secondary" onclick="MGCloud.logout(null,true)">تسجيل الخروج</button></div>';
  }

  // ---------------- the desktop API the app expects ----------------
  const ok = x => Object.assign({ ok: true }, x || {});
  const fail = e => ({ ok: false, error: e && e.message ? e.message : String(e) });
  const notInCloud = () => fail(Error('غير متاح في نسخة الكلاود'));
  let firstDb = null;

  function write(body) {
    const next = JSON.parse(body);
    const before = JSON.stringify(outbox);
    const queuedBefore = Object.keys(outbox.ops).length || !!outbox.inflight;
    const changed = stage(next);
    if (!changed) return revision;
    try { store.writeOutbox(outbox); }
    catch (e) { outbox = JSON.parse(before); rebuildView(JSON.parse(body)); throw e; }
    // online and nothing older waiting: confirm with the server right away
    if (!queuedBefore && navigator.onLine && status.online) {
      const keys = Object.keys(outbox.ops);
      try { flushNowSync(keys); }
      catch (e) {
        if (!e.offline) { // refused by the server: undo locally, the app shows the reason
          outbox = JSON.parse(before); store.writeOutbox(outbox);
          rebuildView(buildDb());
          throw e;
        }
        // no answer: it may or may not have arrived. Keep the batch and its id for a safe retry.
        status.online = false;
      }
    } else setTimeout(flushQueue, 0);
    notify(); saveSnapshotSoon(); publishSoon();
    return ++revision;
  }

  function assets(action, value) {
    const enc = encodeURIComponent;
    if (action === 'get') {
      const rows = C.requestSync('GET', '/rest/v1/assets?select=body&id=eq.' + enc(String(value)));
      return rows.length ? rows[0].body : null;
    }
    if (action === 'all') {
      const out = [];
      for (let from = 0; ; from += 50) {
        const rows = C.requestSync('GET', '/rest/v1/assets?select=body&order=id', undefined, { Range: from + '-' + (from + 49), 'Range-Unit': 'items' });
        out.push(...rows.map(r => r.body));
        if (rows.length < 50) break;
      }
      return out;
    }
    if (action === 'put') {
      if (!value || typeof value.id !== 'string') throw Error('Invalid attachment');
      C.requestSync('POST', '/rest/v1/assets?on_conflict=id', { id: value.id, body: value }, { Prefer: 'resolution=merge-duplicates,return=minimal' });
      return value.id;
    }
    if (action === 'delete') { C.requestSync('DELETE', '/rest/v1/assets?id=eq.' + enc(String(value))); return true; }
    if (action === 'clear') throw Error('مسح كل المرفقات غير متاح في نسخة الكلاود');
    if (action === 'migrate') return true;
    throw Error('Invalid attachment action');
  }

  window.mgDesktop = {
    databaseRead() {
      try { firstDb = buildDb(); return ok({ revision, body: JSON.stringify(firstDb), assetsReady: true }); }
      catch (e) { return fail(e); }
    },
    databaseWrite(body) { try { return ok({ revision: write(body) }); } catch (e) { return fail(e); } },
    databaseAssets(action, value) {
      try { return ok({ value: assets(action, value) }); }
      catch (e) { return fail(e.offline ? Error('المرفقات محتاجة إنترنت') : e); }
    },
    databaseRestore: notInCloud, databaseReset: notInCloud, databaseReadBackup: notInCloud,
    databaseListBackups: () => ok({ items: [] }),
    databaseBackup: async () => ok({ skipped: true }),
  };

  window.MGSync = {
    status: () => Object.assign({}, status, { pending: pendingCount(), conflicts: outbox.conflicts.length,
      inflight: !!outbox.inflight, online: status.online && navigator.onLine }),
    onChange: f => listeners.add(f),
    syncNow: () => { nextTry = 0; backoff = 0; return flushQueue().then(() => pull()); },
    conflicts, resolveConflict, kindLabel: k => kindLabels[k] || k,
    publish, device: DEVICE,
  };
  C.pendingCount = pendingCount;

  boot().catch(e => fatal(e.message));
})();
