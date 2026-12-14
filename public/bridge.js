/* MG Fleet Cloud — replaces the Windows database bridge (window.mgDesktop) with Supabase.
 * The app keeps one JSON document `db` of record lists; on each save this bridge sends
 * only the records that changed, with their versions, in one atomic call (save_changes). */
(function () {
  'use strict';
  const C = window.MGCloud;

  // forward sign-in links (invite / password reset) that land on the app page
  if (/access_token=|error_description=/.test(location.hash)) {
    location.replace('login.html' + location.hash);
    throw Error('redirect');
  }
  if (!C.getSession()) { location.replace('login.html'); throw Error('redirect'); }

  const SKIP = new Set(['version', 'settings', 'audit', 'changeLog']);
  const OBJECT_KEYS = ['imagePool37', 'deviceConfirmations']; // stored as '$name' / 'value'
  const LOCAL_ONLY_SETTINGS = ['sequence10', 'users26'];
  const NON_OWNER_SETTINGS = ['printCounts11'];

  let state;               // result of load_state
  let me;                  // {email, role, driverId, name}
  let versions = new Map(); // kind \u0000 id -> version
  let last = {};           // kind -> Map(id -> json) as last saved to the cloud
  let lastSettings = '{}';
  let settingsVersion = 1;
  let numbered = new Set();
  let revision = 1;

  try {
    state = C.rpcSync('load_state');
    me = state.me;
    if (!me) { C.logout('هذا الحساب غير مفعّل؛ تواصل مع المالك'); throw Error('redirect'); }
    if (me.role === 'driver') { location.replace('driver.html'); throw Error('redirect'); }
    numbered = new Set(C.requestSync('GET', '/rest/v1/kind_rules?select=kind&numbered=eq.true').map(r => r.kind));
  } catch (e) {
    if (e.message === 'redirect') throw e;
    document.addEventListener('DOMContentLoaded', () => {
      document.body.innerHTML = '<div style="padding:40px;font:16px Tahoma;direction:rtl">تعذر الاتصال بالسيرفر: ' +
        String(e.message).replace(/[<>&]/g, '') + '<br><br><button onclick="location.reload()">إعادة المحاولة</button></div>';
    });
    throw e;
  }

  const key = (k, id) => k + '\u0000' + id;
  const settingsForCloud = s => { const c = Object.assign({}, s); LOCAL_ONLY_SETTINGS.forEach(k => delete c[k]); return c; };

  function remember(dbObj) {
    last = {};
    for (const [k, v] of Object.entries(dbObj)) {
      if (SKIP.has(k)) continue;
      if (Array.isArray(v)) last[k] = new Map(v.map(x => [x.id, JSON.stringify(x)]));
      else if (OBJECT_KEYS.includes(k)) last['$' + k] = new Map([['value', JSON.stringify(v)]]);
    }
    lastSettings = JSON.stringify(settingsForCloud(dbObj.settings || {}));
  }

  function buildDb() {
    const d = { version: 1, settings: Object.assign({}, state.settings ? state.settings.data : {}),
      cars: [], drivers: [], shifts: [], transactions: [], oils: [], visa: [], audit: [], changeLog: [] };
    settingsVersion = state.settings ? state.settings.version : 1;
    for (const r of state.records) {
      versions.set(key(r.kind, r.id), r.version);
      if (r.kind[0] === '$') d[r.kind.slice(1)] = r.data;
      else (d[r.kind] = d[r.kind] || []).push(r.data);
    }
    // local counter only; the server assigns the real document number
    d.settings.sequence10 = 0;
    remember(d); // baseline = cloud settings
    // personal look & feel for non-owners stays on this device
    if (me.role !== 'owner') {
      try { Object.assign(d.settings, JSON.parse(localStorage.getItem('mgCloudLocalSettings') || '{}')); } catch {}
    }
    return d;
  }

  function diff(next) {
    const changes = [];
    const kinds = new Set(Object.keys(last));
    for (const [k, v] of Object.entries(next)) {
      if (SKIP.has(k)) continue;
      if (Array.isArray(v)) kinds.add(k);
      else if (OBJECT_KEYS.includes(k)) kinds.add('$' + k);
    }
    for (const kind of kinds) {
      const prev = last[kind] || new Map();
      let rows;
      if (kind[0] === '$') rows = next[kind.slice(1)] === undefined ? [] : [{ id: 'value', data: next[kind.slice(1)] }];
      else rows = (next[kind] || []).map(x => ({ id: x.id, data: x }));
      const seen = new Set();
      for (const r of rows) {
        if (typeof r.id !== 'string') continue;
        seen.add(r.id);
        const json = JSON.stringify(r.data);
        if (prev.get(r.id) === json) continue;
        const version = versions.has(key(kind, r.id)) ? versions.get(key(kind, r.id)) : null;
        let data = r.data;
        if (version === null && numbered.has(kind) && data && typeof data === 'object' && data.number10) {
          data = Object.assign({}, data); delete data.number10; // server numbers new documents
        }
        changes.push({ op: 'upsert', kind, id: r.id, version, data });
      }
      for (const id of prev.keys())
        if (!seen.has(id) && versions.has(key(kind, id)))
          changes.push({ op: 'delete', kind, id, version: versions.get(key(kind, id)) });
    }
    return changes;
  }

  function applyResult(result) {
    for (const r of (result && result.records) || []) {
      if (r.deleted) { versions.delete(key(r.kind, r.id)); continue; }
      versions.set(key(r.kind, r.id), r.version);
      if (r.number10 && r.kind[0] !== '$') {
        // put the server's document number into the app's live data
        try {
          const row = (db[r.kind] || []).find(x => x.id === r.id); // eslint-disable-line no-undef
          if (row) row.number10 = r.number10;
        } catch {}
      }
    }
    if (result && result.settingsVersion) settingsVersion = result.settingsVersion;
  }

  function write(body) {
    const next = JSON.parse(body);
    const changes = diff(next);
    const cloudSettings = settingsForCloud(next.settings || {});
    const server = JSON.parse(lastSettings); // settings as stored in the cloud
    let pSettings = null;
    if (me.role === 'owner') {
      if (JSON.stringify(cloudSettings) !== lastSettings) pSettings = cloudSettings;
    } else {
      const shared = Object.assign({}, server), local = {};
      let changedShared = false;
      for (const k of new Set([...Object.keys(server), ...Object.keys(cloudSettings)])) {
        if (JSON.stringify(server[k]) === JSON.stringify(cloudSettings[k])) continue;
        if (NON_OWNER_SETTINGS.includes(k)) { shared[k] = cloudSettings[k]; changedShared = true; }
        else local[k] = cloudSettings[k];
      }
      if (Object.keys(local).length) localStorage.setItem('mgCloudLocalSettings', JSON.stringify(local));
      if (changedShared) pSettings = shared;
    }
    if (changes.length || pSettings) {
      for (let i = 0; i < Math.max(changes.length, 1); i += 500) {
        const res = C.rpcSync('save_changes', { p_changes: changes.slice(i, i + 500),
          p_settings: i === 0 ? pSettings : null, p_settings_version: i === 0 && pSettings ? settingsVersion : null });
        applyResult(res);
      }
    }
    // the app's data now carries the server's document numbers: use it as the new baseline
    let current = next;
    try { current = JSON.parse(JSON.stringify(db)); } catch {} // eslint-disable-line no-undef
    remember(current);
    lastSettings = JSON.stringify(me.role === 'owner' ? cloudSettings : (pSettings || server));
    schedulePublish();
    return ++revision;
  }

  // ---------- attachments ----------
  function assets(action, value) {
    const enc = encodeURIComponent;
    if (action === 'get') {
      const rows = C.requestSync('GET', '/rest/v1/assets?select=body&id=eq.' + enc(String(value)));
      return rows.length ? rows[0].body : null;
    }
    if (action === 'all') {
      const out = [];
      for (let from = 0; ; from += 50) {
        const rows = C.requestSync('GET', '/rest/v1/assets?select=body&order=id', undefined,
          { Range: from + '-' + (from + 49), 'Range-Unit': 'items' });
        out.push(...rows.map(r => r.body));
        if (rows.length < 50) break;
      }
      return out;
    }
    if (action === 'put') {
      if (!value || typeof value.id !== 'string') throw Error('Invalid attachment');
      C.requestSync('POST', '/rest/v1/assets?on_conflict=id', { id: value.id, body: value },
        { Prefer: 'resolution=merge-duplicates,return=minimal' });
      return value.id;
    }
    if (action === 'delete') { C.requestSync('DELETE', '/rest/v1/assets?id=eq.' + enc(String(value))); return true; }
    if (action === 'clear') throw Error('مسح كل المرفقات غير متاح في نسخة الكلاود');
    if (action === 'migrate') return true;
    throw Error('Invalid attachment action');
  }

  // ---------- driver statements (same numbers the app shows) ----------
  let publishTimer = null;
  function schedulePublish() {
    clearTimeout(publishTimer);
    publishTimer = setTimeout(publishStatements, 1500);
  }
  let published = new Map();
  async function publishStatements() {
    try {
      if (typeof ledger !== 'function' || typeof balance !== 'function') return; // eslint-disable-line no-undef
      const rows = [];
      for (const d of db.drivers || []) { // eslint-disable-line no-undef
        const lines = ledger(d.id).map(r => ({ date: r.date, description: r.description, // eslint-disable-line no-undef
          credit: r.credit || 0, debit: r.debit || 0, custody: r.custody || 0 }));
        const b = balance(d.id); // eslint-disable-line no-undef
        const item = { driver_id: d.id, rows: lines, totals: { due: b.due, custody: b.custody, net: b.net, name: d.name || '' } };
        const sig = JSON.stringify(item);
        if (published.get(d.id) === sig) continue;
        rows.push(item); published.set(d.id, sig);
      }
      if (rows.length) await C.request('POST', '/rest/v1/driver_statements?on_conflict=driver_id', rows.map(r =>
        Object.assign(r, { computed_at: new Date().toISOString() })), { Prefer: 'resolution=merge-duplicates,return=minimal' });
    } catch (e) { published = new Map(); console.warn('[MGCloud] statements', e); }
  }

  const ok = (x) => Object.assign({ ok: true }, x || {});
  const fail = (e) => ({ ok: false, error: e && e.message ? e.message : String(e) });
  const notInCloud = () => fail(Error('غير متاح في نسخة الكلاود'));

  window.mgDesktop = {
    databaseRead() {
      try { const d = buildDb(); return ok({ revision, body: JSON.stringify(d), assetsReady: true }); }
      catch (e) { return fail(e); }
    },
    databaseWrite(body) { try { return ok({ revision: write(body) }); } catch (e) { return fail(e); } },
    databaseAssets(action, value) { try { return ok({ value: assets(action, value) }); } catch (e) { return fail(e); } },
    databaseRestore: notInCloud,
    databaseReset: notInCloud,
    databaseReadBackup: notInCloud,
    databaseListBackups: () => ok({ items: [] }),
    databaseBackup: async () => ok({ skipped: true }),
  };
  window.MGCloud.me = me;
  window.MGCloud.publishStatements = publishStatements;
})();
