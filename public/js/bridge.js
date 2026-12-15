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
  const LOCAL_ONLY_SETTINGS = ['sequence10', 'users26', 'hideDashboard32'];
  const DEVICE_SETTINGS = ['hideDashboard32']; // kept per device, never uploaded
  const NON_ADMIN_SETTINGS = ['printCounts11'];
  const DEVICE = localStorage.getItem('mgDeviceId') || (() => {
    const id = crypto.randomUUID(); localStorage.setItem('mgDeviceId', id); return id; })();

  const store = MGStore.create(session.user_id || session.email);
  if (!session.user_id) { C.logout('سجّل الدخول مرة تانية', true); return; }
  MGStore.persist();

  // ---------------- state ----------------
  let me = null, numbered = new Set(), kindLabels = {};
  const server = new Map();   // key -> {kind,id,version,data}  last confirmed by the server
  let serverSettings = { data: {}, version: 1 };
  let outbox = store.readOutbox(); // {ops:{key:{kind,id,op,base,data,at}}, settings:{patch,remove}, inflight, conflicts}
  if (outbox.settings && !outbox.settings.patch) outbox.settings = null; // older format
  let lastPull = null;        // server time of the last successful pull
  let revision = 1;
  const status = { online: navigator.onLine, syncing: false, error: '', lastSync: null };
  const listeners = new Set();

  const key = (k, id) => k + '\u0000' + id;

  // Saved report copies are big (about 3 MB here) and never change after they are made.
  // They stay out of the app's JSON (which it copies on every save) and are read on demand.
  const HEAVY = { dailyReports: 'model', reportCopies11: 'model' };
  const side = new Map();
  function lighten(kind, rec) {
    const f = HEAVY[kind]; if (!f || !rec || typeof rec !== 'object') return;
    const k = key(kind, rec.id), d = Object.getOwnPropertyDescriptor(rec, f);
    if (d && !d.enumerable) return;
    if (d) side.set(k, d.value); else if (!side.has(k)) return;
    Object.defineProperty(rec, f, { configurable: true, enumerable: false,
      get() { return side.get(k); },
      set(v) { Object.defineProperty(this, f, { value: v, writable: true, enumerable: true, configurable: true }); } });
  }
  function rehydrate(obj) {
    obj = obj || (appReady() ? db : null); if (!obj) return obj;
    for (const kind in HEAVY) if (Array.isArray(obj[kind])) for (const r of obj[kind]) lighten(kind, r);
    return obj;
  }
  function withHeavy(kind, id, plain) {
    const f = HEAVY[kind], k = key(kind, id);
    if (f && plain && !(f in plain) && side.has(k)) plain[f] = side.get(k);
    return plain;
  }
  function fullJSON(d) {
    const copy = Object.assign({}, d);
    for (const kind in HEAVY) if (Array.isArray(d[kind])) copy[kind] = d[kind].map(r => withHeavy(kind, r.id, Object.assign({}, r)));
    return JSON.stringify(copy);
  }
  // make the hidden copies ordinary again while fn runs (backups, exports), then hide them again
  async function withFull(fn) {
    const list = [];
    if (appReady()) for (const kind in HEAVY) for (const r of db[kind] || []) {
      const d = Object.getOwnPropertyDescriptor(r, HEAVY[kind]);
      if (d && !d.enumerable) { Object.defineProperty(r, HEAVY[kind], { value: d.get.call(r), writable: true, enumerable: true, configurable: true }); list.push([kind, r]); }
    }
    try { return await fn(); } finally { for (const [kind, r] of list) lighten(kind, r); }
  }
  const canon = v => JSON.stringify(sortKeys(v));
  function sortKeys(v) {
    if (Array.isArray(v)) return v.map(sortKeys);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v).sort()) o[k] = sortKeys(v[k]); return o; }
    return v;
  }
  const pendingCount = () => Object.keys(outbox.ops).length + (outbox.settings ? 1 : 0);
  function notify() { for (const f of listeners) { try { f(); } catch {} } }
  const say = m => { try { toast(m); } catch { console.warn(m); } };

  // ---------------- what the app currently holds ----------------
  const view = new Map();        // key -> JSON text of the record as the app has it
  let settingsView = new Map();  // settings key -> JSON text
  function rememberView(dbObj) {
    view.clear();
    for (const [k, v] of Object.entries(dbObj)) {
      if (SKIP.has(k)) continue;
      if (Array.isArray(v)) for (const x of v) { if (x && typeof x.id === 'string') view.set(key(k, x.id), JSON.stringify(x)); }
      else if (OBJECT_KEYS.includes(k)) view.set(key('$' + k, 'value'), JSON.stringify(v));
    }
    settingsView = new Map(Object.entries(dbObj.settings || {}).map(([k, v]) => [k, JSON.stringify(v)]));
  }
  function currentSettings() {
    const d = Object.assign({}, serverSettings.data);
    if (outbox.settings) { for (const k of outbox.settings.remove) delete d[k]; Object.assign(d, outbox.settings.patch); }
    return d;
  }
  function deviceSettings() { try { return JSON.parse(localStorage.getItem(store.ns + ':look') || '{}'); } catch { return {}; } }

  function buildDb() {
    const d = { version: 1, settings: currentSettings(),
      cars: [], drivers: [], shifts: [], transactions: [], oils: [], visa: [], audit: [], changeLog: [] };
    const rows = new Map();
    for (const [k, r] of server) rows.set(k, { kind: r.kind, id: r.id, data: r.data });
    for (const [k, o] of Object.entries(outbox.ops)) {
      if (o.op === 'delete') rows.delete(k); else rows.set(k, { kind: o.kind, id: o.id, data: o.data });
    }
    for (const r of rows.values()) {
      const copy = JSON.parse(JSON.stringify(r.data));
      if (r.kind[0] === '$') d[r.kind.slice(1)] = copy;
      else (d[r.kind] = d[r.kind] || []).push(copy);
    }
    d.settings.sequence10 = 0;
    Object.assign(d.settings, deviceSettings()); // this device's own look and toggles
    rehydrate(d);
    rememberView(d);
    return d;
  }

  function takeServerState(state) {
    server.clear();
    for (const r of state.records) server.set(key(r.kind, r.id), { kind: r.kind, id: r.id, version: r.version, data: r.data });
    if (state.settings) serverSettings = { data: state.settings.data, version: state.settings.version };
  }
  function snapshot() {
    return { me, numbered: [...numbered], kindLabels, lastPull, savedAt: Date.now(), settings: serverSettings,
      records: [...server.values()].map(r => ({ kind: r.kind, id: r.id, version: r.version, data: r.data })) };
  }
  let snapTimer = null;
  function saveSnapshotSoon() {
    clearTimeout(snapTimer);
    snapTimer = setTimeout(() => idle(() => store.saveSnapshot(snapshot()).catch(e => console.warn('[MG] snapshot', e))), 4000);
  }
  const idle = f => (window.requestIdleCallback ? requestIdleCallback(f, { timeout: 5000 }) : setTimeout(f, 200));

  // ---------------- local save (called synchronously by the app; no network here) ----------------
  function stage(next) {
    let changed = 0;
    const seen = new Set();
    const consider = (kind, id, rec) => {
      const k = key(kind, id); seen.add(k);
      if (HEAVY[kind]) lighten(kind, rec);
      const json = JSON.stringify(rec);
      if (view.get(k) === json) return;               // untouched (cheap check first)
      view.set(k, json);
      const data = HEAVY[kind] ? withHeavy(kind, id, JSON.parse(json)) : rec;
      const prev = outbox.ops[k], onServer = server.get(k);
      if (onServer && canon(onServer.data) === canon(data)) { if (prev) { delete outbox.ops[k]; changed++; } return; }
      if (prev && prev.op !== 'delete' && canon(prev.data) === canon(data)) return;
      outbox.ops[k] = { kind, id, op: 'upsert', base: prev ? prev.base : (onServer ? onServer.version : null),
        data: HEAVY[kind] ? data : JSON.parse(json), at: Date.now() };
      changed++;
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
    // settings: only the keys that changed, as a patch
    const cloud = next.settings || {};
    const look = deviceSettings();
    let lookChanged = false;
    for (const k of new Set([...settingsView.keys(), ...Object.keys(cloud)])) {
      const json = k in cloud ? JSON.stringify(cloud[k]) : undefined;
      if (settingsView.get(k) === json) continue;
      if (json === undefined) settingsView.delete(k); else settingsView.set(k, json);
      const shared = me.role === 'admin' ? !LOCAL_ONLY_SETTINGS.includes(k) : NON_ADMIN_SETTINGS.includes(k);
      if (!shared) {
        if (!LOCAL_ONLY_SETTINGS.includes(k) || DEVICE_SETTINGS.includes(k)) { look[k] = cloud[k]; lookChanged = true; }
        continue;
      }
      const s = outbox.settings || { patch: {}, remove: [] };
      if (json === undefined) { delete s.patch[k]; if (k in serverSettings.data && !s.remove.includes(k)) s.remove.push(k); }
      else if (k in serverSettings.data && canon(serverSettings.data[k]) === canon(cloud[k])) { delete s.patch[k]; s.remove = s.remove.filter(x => x !== k); }
      else { s.patch[k] = JSON.parse(json); s.remove = s.remove.filter(x => x !== k); }
      outbox.settings = Object.keys(s.patch).length || s.remove.length ? s : null;
      changed++;
    }
    if (lookChanged) localStorage.setItem(store.ns + ':look', JSON.stringify(look));
    return changed;
  }

  // ---------------- talking to the server (always in the background) ----------------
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
  const settingsArgs = s => s ? { p_settings_patch: s.patch, p_settings_remove: s.remove.length ? s.remove : null } : {};
  function applyResult(keys, sentOps, sentSettings, res) {
    const byKey = new Map(((res && res.records) || []).map(r => [key(r.kind, r.id), r]));
    let renumbered = false;
    keys.forEach((k, i) => {
      const r = byKey.get(k), sent = sentOps[i], cur = outbox.ops[k];
      if (!r) return;
      if (r.deleted) server.delete(k);
      else {
        let data = sent.data;
        if (r.number10 && data && typeof data === 'object' && data.number10 !== r.number10) {
          data = Object.assign({}, data, { number10: r.number10 });
          if (patchAppRecord(r.kind, r.id, o => { o.number10 = r.number10; })) renumbered = true;
          if (cur && cur.data) cur.data.number10 = r.number10;
        }
        server.set(k, { kind: r.kind, id: r.id, version: r.version, data: JSON.parse(JSON.stringify(data)) });
      }
      if (cur && cur.at === sent.at) delete outbox.ops[k];       // done
      else if (cur && !r.deleted) cur.base = r.version;          // edited again meanwhile: keep, rebased
    });
    if (sentSettings && res && res.settingsVersion) {
      for (const k of sentSettings.remove) delete serverSettings.data[k];
      Object.assign(serverSettings.data, sentSettings.patch);
      serverSettings.version = res.settingsVersion;
      if (outbox.settings === sentSettings) outbox.settings = null;
    }
    store.writeOutbox(outbox);
    if (renumbered) syncAppBaseline();
    saveSnapshotSoon();
  }
  function patchAppRecord(kind, id, fn) {
    try {
      const list = kind[0] === '$' ? null : db[kind];
      const row = list && list.find(x => x.id === id);
      if (row) { fn(row); view.set(key(kind, id), JSON.stringify(row)); return true; }
    } catch {}
    return false;
  }

  let backoff = 0, nextTry = 0, flushing = null;
  function flushQueue() { if (!flushing) flushing = doFlush().finally(() => { flushing = null; }); return flushing; }
  async function doFlush() {
    if (!pendingCount() || Date.now() < nextTry) return;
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
            p_since: lastPull, p_device: DEVICE }, settingsArgs(sentSettings)));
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
      if (e.offline) status.online = false; else status.error = e.message;
      backoff = Math.min(backoff ? backoff * 2 : 5000, 300000); nextTry = Date.now() + backoff;
    } finally { status.syncing = false; notify(); }
  }
  async function isolate(keys) {
    for (const k of keys) {
      const o = outbox.ops[k]; if (!o) continue;
      try {
        const res = await C.rpc('save_changes', { p_changes: batchFrom([k]), p_op_id: crypto.randomUUID(), p_since: lastPull, p_device: DEVICE });
        applyResult([k], [o], null, res);
      } catch (e) {
        if (e.offline) throw e;
        delete outbox.ops[k];
        if (/^CONFLICT/.test(e.message) && !AUTO_SERVER.has(o.kind)) outbox.conflicts.push({ key: k, change: o, error: e.message, at: Date.now() });
        else if (/^CONFLICT/.test(e.message)) { /* internal record: keep the server's copy */ }
        else say('اتلغت حركة: ' + e.message); // not allowed for this account: undo it
        store.writeOutbox(outbox);
        const s = server.get(k);
        if (s) replaceAppRecord(s.kind, s.id, s.data); else removeAppRecord(o.kind, o.id);
      }
    }
    if (outbox.settings) {
      const sent = outbox.settings;
      try {
        const res = await C.rpc('save_changes', Object.assign({ p_changes: [], p_op_id: crypto.randomUUID() }, settingsArgs(sent)));
        applyResult([], [], sent, res);
      } catch (e) {
        if (e.offline) throw e;
        outbox.settings = null; store.writeOutbox(outbox);
        say('اتلغى تعديل الإعدادات: ' + e.message);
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
        replaceAppRecord(r.kind, r.id, r.data, true); touched++;
      }
      for (const d of res.deleted || []) {
        const k = key(d.kind, d.id);
        if (!server.has(k)) continue;
        server.delete(k);
        if (!outbox.ops[k]) { removeAppRecord(d.kind, d.id, true); touched++; }
      }
      if (res.settings && res.settings.version > serverSettings.version) {
        serverSettings = { data: res.settings.data, version: res.settings.version };
        if (!outbox.settings && appReady()) { Object.assign(db.settings, res.settings.data, deviceSettings()); touched++; }
      }
      lastPull = res.now; status.online = true; status.lastSync = Date.now();
      if (touched && appReady()) { syncAppBaseline(); scheduleRender(); }
      if (touched) saveSnapshotSoon();
    } catch (e) {
      if (e.offline) status.online = false; else status.error = e.message;
    } finally { pulling = false; notify(); }
  }
  const appReady = () => { try { return typeof db === 'object' && db && typeof unlocked !== 'undefined'; } catch { return false; } };
  function replaceAppRecord(kind, id, data, batch) {
    if (!appReady()) return;
    const copy = JSON.parse(JSON.stringify(data));
    if (kind[0] === '$') db[kind.slice(1)] = copy;
    else {
      const list = db[kind] = db[kind] || [];
      const i = list.findIndex(x => x.id === id);
      if (i >= 0) list[i] = copy; else list.push(copy);
      lighten(kind, copy);
    }
    view.set(key(kind, id), JSON.stringify(copy));
    if (!batch) syncAppBaseline();
  }
  function removeAppRecord(kind, id, batch) {
    if (!appReady()) return;
    if (kind[0] !== '$' && db[kind]) db[kind] = db[kind].filter(x => x.id !== id);
    view.delete(key(kind, id));
    if (!batch) syncAppBaseline();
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
  // internal bookkeeping (the shared image store) is not something a person can judge: the server copy wins
  const AUTO_SERVER = new Set(['$imagePool37']);
  function autoResolve() {
    let n = 0;
    for (let i = outbox.conflicts.length - 1; i >= 0; i--) if (AUTO_SERVER.has(outbox.conflicts[i].change.kind)) { resolveConflict(i, 'discard'); n++; }
    return n;
  }
  function resolveConflict(i, action) {
    const c = outbox.conflicts[i]; if (!c) return;
    outbox.conflicts.splice(i, 1);
    if (action === 'retry') {
      const s = server.get(c.key);
      outbox.ops[c.key] = Object.assign({}, c.change, { base: s ? s.version : null, at: Date.now() });
      if (c.change.op !== 'delete') replaceAppRecord(c.change.kind, c.change.id, c.change.data);
      else removeAppRecord(c.change.kind, c.change.id);
    }
    store.writeOutbox(outbox);
    scheduleRender(); notify(); nextTry = 0; flushQueue();
  }

  // ---------------- statements for drivers and car owners ----------------
  let publishTimer = null, published = new Map();
  // heavy on a phone (payroll per driver), so at most once a minute and only when idle
  let lastPublish = 0;
  function publishSoon() {
    clearTimeout(publishTimer);
    publishTimer = setTimeout(() => idle(publish), Math.max(4000, lastPublish + 60000 - Date.now()));
  }
  async function publish() {
    if (!status.online || !me || me.role === 'driver' || me.role === 'owner') return;
    lastPublish = Date.now();
    try {
      const drivers = [], owners = [];
      for (const d of db.drivers || []) {
        // the driver sees his shifts, loans and deductions (his own records) and his cycle count — nothing else
        const item = { driver_id: d.id, rows: [], totals: driverTotals(d) };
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
    const t = { name: d.name || '' };
    try {
      const tx = (db.transactions || []).filter(x => x.driver === d.id);
      t.loans = round(sum(tx.filter(x => x.type === 'loan'), x => x.amount));
      t.deductions = round(sum(tx.filter(x => x.type === 'deduct'), x => x.amount));
    } catch {}
    try { t.cycles = payrollData24(d.id).cycles.map(c => ({ n: c.n, done: c.ss.length, required: c.required, complete: c.complete })); } catch {}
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
    let source = 'server';
    const snap = await store.loadSnapshot().catch(() => null);
    const fresh = snap && snap.me && snap.records && snap.savedAt && Date.now() - snap.savedAt < 7 * 86400000;
    const useSnap = s => {
      me = s.me; numbered = new Set(s.numbered || []); kindLabels = s.kindLabels || {};
      lastPull = s.lastPull; takeServerState({ records: s.records, settings: s.settings });
    };
    let caughtUp = false;
    if (fresh) {
      useSnap(snap); source = 'device'; status.online = navigator.onLine;
      // online: bring the device copy up to date before showing anything (a few KB); offline or slow: open from the device
      if (navigator.onLine) {
        caughtUp = await withTimeout(catchUp(), 6000).then(ok => ok === true, () => false);
        if (caughtUp) source = 'server';
      }
    }
    else {
      try {
        const state = await withTimeout(C.rpc('load_state'), 25000);
        if (!state.me) { C.logout('هذا الحساب غير مفعّل؛ تواصل مع الإدارة', true); return; }
        me = state.me;
        await loadRules();
        takeServerState(state);
        const pullNow = await C.rpc('sync_since', { p_since: new Date(Date.now() + 3600e3).toISOString() });
        lastPull = pullNow.now; status.online = true; status.lastSync = Date.now();
        store.saveSnapshot(snapshot()).catch(e => console.warn('[MG] snapshot', e));
      } catch (e) {
        if (!e.offline) return fatal(e.message);
        if (!snap) return fatal('مفيش اتصال بالإنترنت، ومفيش نسخة محفوظة على الجهاز ده لسه. افتح البرنامج مرة واحدة وإنت متصل.');
        useSnap(snap); status.online = false; source = 'device';
      }
    }
    if (!C.offlineAllowed() && source === 'device' && !navigator.onLine)
      return fatal('آخر تسجيل دخول مؤكد على الجهاز ده عدى عليه أكتر من 30 يوم. اتصل بالإنترنت وسجّل الدخول.');
    if (me.role === 'driver') { location.replace('/driver'); return; }
    if (me.role === 'owner') { location.replace('/owner'); return; }
    window.MGCloud.me = me;
    window.MGCloud.source = source;
    vendorStubs();
    for (const src of ['/js/app.js', '/js/post.js']) await loadScript(src);
    setTimeout(() => idle(loadVendors), 1500); // PDF/ZIP tools: after the screen is up
    setInterval(() => { if (navigator.onLine) flushQueue(); }, 5000);
    setInterval(() => { if (navigator.onLine && !pendingCount() && !document.hidden) pull(); }, 15000);
    addEventListener('online', () => { status.online = true; nextTry = 0; flushQueue(); pull(); notify(); });
    addEventListener('offline', () => { status.online = false; notify(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { nextTry = 0; flushQueue(); pull(); } });
    if (!caughtUp && source === 'device' && navigator.onLine) setTimeout(catchUp, 300);
    else if (pendingCount()) flushQueue();
    publishSoon();
  }
  async function loadRules() {
    const rules = await C.request('GET', '/rest/v1/kind_rules?select=kind,label,numbered');
    numbered = new Set(rules.filter(r => r.numbered).map(r => r.kind));
    kindLabels = Object.fromEntries(rules.map(r => [r.kind, r.label]));
  }
  // opened from the device copy: confirm the account and fetch what changed meanwhile
  async function catchUp() {
    try {
      const rows = await C.request('GET', '/rest/v1/members?select=email,role,driver_id,owner_id,grants,display_name,active&user_id=eq.' + encodeURIComponent((C.getSession() || {}).user_id || ''));
      const m = rows[0];
      if (!m || !m.active) return C.logout('هذا الحساب غير مفعّل؛ تواصل مع الإدارة', true);
      const nowMe = { email: m.email, role: m.role, driverId: m.driver_id, ownerId: m.owner_id, grants: m.grants, name: m.display_name };
      if (canon(nowMe) !== canon(me)) { me = nowMe; await store.saveSnapshot(snapshot()); return location.reload(); }
      await loadRules();
      status.online = true;
      await flushQueue();
      await pull();
      autoResolve();
      return status.online && !!status.lastSync;
    } catch (e) { if (e.offline) { status.online = false; notify(); } else console.warn('[MG] catch up', e); return false; }
  }
  function withTimeout(p, ms) {
    return Promise.race([p, new Promise((_, rej) => setTimeout(() => { const e = Error('timeout'); e.offline = true; rej(e); }, ms))]);
  }
  // the PDF and ZIP libraries (~620 KB) are only needed for exports; until they arrive,
  // a click on export says to wait a moment instead of the app freezing at start
  let vendorsLoading = null;
  function loadVendors() {
    return vendorsLoading || (vendorsLoading = (async () => {
      for (const src of ['/js/vendor-jszip.js', '/js/vendor-pdflib.js']) await loadScript(src);
    })().catch(e => { vendorsLoading = null; throw e; }));
  }
  function vendorStubs() {
    const wait = () => { loadVendors().catch(() => {}); throw Error('أدوات الملفات (PDF/Excel) بتتحمل… جرّب تاني بعد ثانيتين'); };
    const deep = new Proxy(function () {}, { get: (_, p) => p === 'then' ? undefined : wait(), apply: wait, construct: wait });
    window.JSZip = new Proxy(function () {}, { get: (_, p) => p === 'then' ? undefined : wait(), construct: wait, apply: wait });
    window.PDFLib = new Proxy({}, { get: (_, p) => p === 'then' ? undefined : deep });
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
    let next;
    try { next = (typeof db === 'object' && db) ? db : JSON.parse(body); } catch { next = JSON.parse(body); }
    const before = JSON.stringify(outbox), lookBefore = localStorage.getItem(store.ns + ':look');
    const changed = stage(next);
    if (!changed) return revision;
    try { store.writeOutbox(outbox); } // confirmed on this device before the app shows success
    catch (e) {
      outbox = JSON.parse(before);
      if (lookBefore === null) localStorage.removeItem(store.ns + ':look'); else localStorage.setItem(store.ns + ':look', lookBefore);
      rememberView(buildDb());
      throw e;
    }
    nextTry = 0;
    setTimeout(flushQueue, 0); // upload in the background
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
      try { firstDb = buildDb(); return ok({ revision, body: fullJSON(firstDb), assetsReady: true }); }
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
    publish, device: DEVICE, rehydrate, withFull, loadVendors,
    lighten: () => { rehydrate(); syncAppBaseline(); },
    setLook: (k, v) => { const l = deviceSettings(); l[k] = v; try { localStorage.setItem(store.ns + ':look', JSON.stringify(l)); } catch {} },
  };
  C.pendingCount = pendingCount;

  boot().catch(e => fatal(e.message));
})();
