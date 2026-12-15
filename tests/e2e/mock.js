// In-memory stand-in for the Supabase API, with the same rules as the real database functions
// (versions, idempotent operation ids, money conflicts, numbering, incremental pull, tombstones).
const fs = require('fs');
const SB = 'https://clmvcjkhorloskgtjzet.supabase.co';
const backup = JSON.parse(fs.readFileSync('/home/claude/qa/database.json', 'utf8'));
const NUMBERED = ['cars','drivers','shifts','openings','handovers','transactions','oils','visa','cardReceipts','cardRemittances','fuelLogs','driverReserves21','offsets11','cashMoves18','fundEntries','companyExpenses','maintenance','reconciliations','contractTemplates','owners18'];

function createServer() {
  const S = { records: new Map(), deleted: new Map(), ops: new Map(), seq: 1066, settings: null, settingsVersion: 3,
    statements: { driver: new Map(), owner: new Map() }, calls: [], dropNextResponse: false, clock: Date.now() };
  const now = () => new Date(++S.clock).toISOString();
  for (const [k, v] of Object.entries(backup)) {
    if (['version', 'settings', 'audit', 'changeLog'].includes(k)) continue;
    const rows = Array.isArray(v) ? v.map(x => [k, x.id, x]) : [['$' + k, 'value', v]];
    for (const [kind, id, data] of rows) { const t = now(); S.records.set(kind + '|' + id, { kind, id, version: 1, data, created: t, updated: t }); }
  }
  S.settings = Object.assign({}, backup.settings); delete S.settings.sequence10;
  S.settingsUpdated = now();
  const visible = (me, r) => me.role !== 'driver' || (['shifts','transactions','oils','openings','handovers','cardReceipts','cardRemittances','offsets11','driverReserves21'].includes(r.kind) && r.data.driver === me.driverId) || (r.kind === 'drivers' && r.id === me.driverId);
  const pub = r => ({ kind: r.kind, id: r.id, version: r.version, data: r.data });

  function conflictFor(c, since) {
    const d = c.data || {};
    if (c.kind === 'visa' && Array.isArray(d.shiftIds) && [...S.records.values()].some(r => r.kind === 'visa' && (r.data.shiftIds || []).some(x => d.shiftIds.includes(x))))
      return 'الفيزا دي اتحصّلت قبل كده من جهاز تاني';
    if (!since) return null;
    if (c.kind === 'transactions' && d.type === 'payment' && [...S.records.values()].some(r => r.kind === 'transactions' && r.data.type === 'payment' && r.data.driver === d.driver && r.created > since))
      return 'اتسجل صرف مستحقات لنفس السائق من جهاز تاني أثناء انقطاع النت';
    return null;
  }
  function saveChanges(a, me) {
    if (a.p_op_id && S.ops.has(a.p_op_id)) return Object.assign({}, S.ops.get(a.p_op_id), { replayed: true });
    const staged = new Map(S.records), out = [];
    let sv;
    if (a.p_settings) {
      if (a.p_settings_version !== S.settingsVersion) throw 'CONFLICT: الإعدادات اتعدلت من مستخدم تاني؛ حدّث الصفحة';
      sv = S.settingsVersion + 1;
    }
    if (a.p_settings_patch || a.p_settings_remove) {
      if (me.role !== 'admin' && Object.keys(a.p_settings_patch || {}).some(k => k !== 'printCounts11')) throw 'إعدادات النظام للحساب الرئيسي فقط';
      S.settings = Object.assign({}, S.settings); for (const k of a.p_settings_remove || []) delete S.settings[k];
      Object.assign(S.settings, a.p_settings_patch || {}); sv = ++S.settingsVersion; S.settingsUpdated = now();
      S.lastPatchBytes = JSON.stringify(a.p_settings_patch || {}).length;
    }
    for (const c of a.p_changes || []) {
      const k = c.kind + '|' + c.id, cur = staged.get(k);
      if (c.op === 'delete') {
        if (me.role !== 'admin') throw 'الحذف للحساب الرئيسي فقط';
        if (!cur || cur.version !== c.version) throw `CONFLICT: السجل ${c.id} اتعدل أو اتحذف؛ حدّث الصفحة`;
        staged.delete(k); out.push({ kind: c.kind, id: c.id, deleted: true });
      } else if (c.version == null) {
        const why = conflictFor(c, a.p_since); if (why) throw 'CONFLICT: ' + why;
        if (cur) throw `CONFLICT: السجل ${c.id} موجود بالفعل؛ حدّث الصفحة`;
        const data = Object.assign({}, c.data);
        if (NUMBERED.includes(c.kind) && !data.number10) data.number10 = 'MG-' + String(S.seq++).padStart(7, '0');
        const t = now(); staged.set(k, { kind: c.kind, id: c.id, version: 1, data, created: t, updated: t });
        out.push({ kind: c.kind, id: c.id, version: 1, number10: NUMBERED.includes(c.kind) ? data.number10 : undefined });
      } else {
        if (!cur || cur.version !== c.version) throw `CONFLICT: السجل ${c.id} اتعدل من مستخدم تاني؛ حدّث الصفحة`;
        const t = now(); staged.set(k, { kind: c.kind, id: c.id, version: cur.version + 1, data: c.data, created: cur.created, updated: t });
        out.push({ kind: c.kind, id: c.id, version: cur.version + 1, number10: c.data.number10 });
      }
    }
    for (const [k] of S.records) if (!staged.has(k)) S.deleted.set(k, now());
    S.records = staged;
    if (a.p_settings) { S.settings = a.p_settings; S.settingsVersion = sv; S.settingsUpdated = now(); }
    const res = JSON.parse(JSON.stringify({ records: out, settingsVersion: sv, at: now() }));
    if (a.p_op_id) S.ops.set(a.p_op_id, res);
    return res;
  }

  async function attach(context, me) {
    const handle = { offline: false };
    await context.route(SB + '/**', async route => {
      if (handle.offline) return route.abort('internetdisconnected');
      const req = route.request(), u = new URL(req.url()), body = req.postData();
      const json = (o, s = 200) => route.fulfill({ status: s, contentType: 'application/json', body: JSON.stringify(o) });
      S.calls.push(u.pathname);
      try {
        if (u.pathname === '/rest/v1/rpc/load_state') {
          return json({ me, settings: me.role === 'driver' || me.role === 'owner' ? null : { data: S.settings, version: S.settingsVersion },
            publicSettings: { name: S.settings.name, systemImage: S.settings.systemImage },
            records: me.role === 'owner' ? [] : [...S.records.values()].filter(r => visible(me, r)).map(pub) });
        }
        if (u.pathname === '/rest/v1/rpc/sync_since') {
          const since = JSON.parse(body).p_since;
          return json({ now: now(), settings: S.settingsUpdated > since && me.role !== 'driver' ? { data: S.settings, version: S.settingsVersion } : null,
            records: [...S.records.values()].filter(r => r.updated > since && visible(me, r)).map(pub),
            deleted: me.role === 'driver' ? [] : [...S.deleted].filter(([, t]) => t > since).map(([k]) => ({ kind: k.split('|')[0], id: k.split('|').slice(1).join('|') })) });
        }
        if (u.pathname === '/rest/v1/kind_rules') return json(NUMBERED.map(kind => ({ kind, label: kind, numbered: true })));
        if (u.pathname === '/rest/v1/rpc/save_changes') {
          let res;
          try { const b = JSON.parse(body); for (const c of b.p_changes || b.changes || []) S.uploads.push(c); res = saveChanges(b, me); }
          catch (msg) { return json({ message: String(msg), code: 'P0001' }, 400); }
          if (S.dropNextResponse) { S.dropNextResponse = false; return route.abort('failed'); } // applied, but the answer is lost
          return json(res);
        }
        if (u.pathname === '/rest/v1/driver_statements' || u.pathname === '/rest/v1/owner_statements') {
          const map = u.pathname.includes('driver') ? S.statements.driver : S.statements.owner, keyName = u.pathname.includes('driver') ? 'driver_id' : 'owner_id';
          if (req.method() === 'POST') { for (const r of JSON.parse(body)) map.set(r[keyName], r); return route.fulfill({ status: 201, body: '' }); }
          const id = keyName === 'driver_id' ? me.driverId : me.ownerId; const r = map.get(id);
          return json(r ? [r] : []);
        }
        if (u.pathname === '/rest/v1/rpc/driver_cars') return json(backup.cars.map(c => ({ id: c.id, plate: c.plate, name: c.name })));
        if (u.pathname === '/rest/v1/assets') return json([]);
        if (u.pathname === '/rest/v1/members') return json([{ email: me.email, role: me.role, driver_id: me.driverId || null, owner_id: me.ownerId || null, grants: me.grants || [], display_name: me.name, active: true }]);
        if (u.pathname.startsWith('/auth/v1/')) return json({ access_token: 't', refresh_token: 'r', expires_in: 3600 });
        return json({ message: 'unmocked ' + u.pathname }, 500);
      } catch (e) { return json({ message: String(e) }, 500); }
    });
    return handle;
  }
  S.uploads = [];
  return { S, attach, uploads: () => S.uploads };
}
module.exports = { createServer, backup };
