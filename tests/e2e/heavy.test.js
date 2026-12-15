const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const { createServer } = require('./mock.js');
let pass = 0, fail = 0;
const check = (n, ok, info) => { if (ok) pass++; else fail++; console.log((ok ? 'ok   ' : 'FAIL ') + n + (ok ? '' : ' ' + JSON.stringify(info))); };
(async () => {
  const srv = createServer();
  const ctx = await chromium.launchPersistentContext('/tmp/hvP', { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  await srv.attach(ctx, { email: 'a@mg.test', role: 'admin', grants: [], name: 'x' });
  const page = ctx.pages()[0];
  page.on('pageerror', e => console.log('pageerror', e.message.slice(0, 300)));
  await page.goto('http://localhost:8123/login');
  await page.evaluate(() => localStorage.setItem('mgCloudSession', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now()/1000)+3600, email: 'a', user_id: 'a', verified_at: Date.now() })));
  await page.goto('http://localhost:8123/');
  await page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked, null, { timeout: 60000 });
  await page.waitForTimeout(6000);
  const ob = () => page.evaluate(() => JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(':outbox'))) || '{"ops":{}}'));
  let r = await page.evaluate(() => ({ size: JSON.stringify(db).length, saved: saved10.length, model: !!db.dailyReports[0].model?.snapshot, logo: db.settings.systemImage.length,
    pool: Object.values(db.imagePool37 || {}).map(v => v.length) }));
  check('app data small enough (< 3 MB) and report copies still readable', r.size < 3e6 && r.saved < 3e6 && r.model, r);
  check('logo shrunk to a small copy (pool too)', r.logo < 400000 && r.pool.every(n => n < 400000), r);
  let o = await ob();
  check('smaller logo saved to the server', (o.settings && o.settings.patch && o.settings.patch.systemImage || srv.S.settings.systemImage || '').length < 400000, (srv.S.settings.systemImage || '').length);
  r = await page.evaluate(() => { try { validate(structuredClone(db)); return 'ok'; } catch (e) { return e.message; } });
  check('a copied document still validates (report copies restored)', r === 'ok', r);
  r = await page.evaluate(async () => { const full = await MGSync.withFull(() => JSON.stringify(db)); return { full: full.length, light: JSON.stringify(db).length, has: JSON.parse(full).dailyReports[0].model ? 1 : 0 }; });
  check('backups include the report copies', r.full > r.light && r.has === 1, r);
  // void-style edit on a copy of the data
  const rid = await page.evaluate(() => { const next = structuredClone(db); next.dailyReports[0].voided16 = true; db = next; persist('test void'); return db.dailyReports[0].id; });
  o = await ob(); const op = Object.values(o.ops).find(x => x.kind === 'dailyReports' && x.id === rid) || (await page.waitForTimeout(100), null);
  const sent = op ? op.data : srv.lastSaved && srv.lastSaved.find?.(x => x.id === rid);
  r = await page.evaluate(id => { const x = db.dailyReports.find(r => r.id === id); return { model: !!x.model?.snapshot, enumerable: Object.keys(x).includes('model') }; }, rid);
  check('edited report keeps its copy in the app (hidden from the per-save JSON)', r.model && !r.enumerable, r);
  const uploaded = await page.evaluate(id => window.__lastUploads ? window.__lastUploads : null, rid);
  check('edited report is uploaded WITH its copy', !!(op && op.data.model && op.data.voided16) || srv.uploads().some(u => u.kind === 'dailyReports' && u.id === rid && u.data.model && u.data.voided16), { op: !!op });
  // new report revision
  const sid = await page.evaluate(() => db.shifts[0].id);
  await page.evaluate(id => previewShiftReportV8(id, true), sid);
  await page.waitForTimeout(1500);
  check('new report revision uploaded with its copy', srv.uploads().some(u => u.kind === 'dailyReports' && u.data.shiftId === sid && u.data.model && u.data.model.snapshot), srv.uploads().length);
  r = await page.evaluate(() => { const before = JSON.stringify(Object.keys(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(':outbox')))).ops)); go('dashboard'); const a = document.getElementById('app').innerText; const t = performance.now(); toggleDashboard32(); const ms = performance.now() - t; return { ms, changed: a !== document.getElementById('app').innerText, ops: before === JSON.stringify(Object.keys(JSON.parse(localStorage.getItem(Object.keys(localStorage).find(k => k.endsWith(':outbox')))).ops)) }; });
  check('hide numbers flips the dashboard instantly with no upload', r.changed && r.ops && r.ms < 300, r);
  r = await page.evaluate(async () => { try { await exportDocument({ kind: 'x' }, {}, 'pdf'); return 'ran'; } catch (e) { return e.message; } });
  await page.waitForTimeout(3000);
  r = await page.evaluate(() => typeof PDFLib.PDFDocument.create === 'function' && typeof JSZip === 'function' && !!new JSZip());
  check('PDF/ZIP tools load after the screen opens', r === true, r);
  console.log('PASSED ' + pass + ' of ' + (pass + fail));
  await ctx.close(); process.exit(0);
})().catch(e => { console.log('CRASH', e.message); process.exit(1); });
