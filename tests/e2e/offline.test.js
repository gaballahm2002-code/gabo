// End-to-end offline/sync scenarios on the real app files with the real backup data.
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const fs = require('fs');
const { createServer } = require('./mock.js');
const APP = 'http://localhost:8123';
const OUT = '/home/claude/qa/out2'; fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined ? ' — ' + JSON.stringify(detail) : '')); };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const ADMIN = { email: 'a@mg.test', role: 'admin', driverId: null, ownerId: null, grants: [], name: 'المدير' };

async function device(srv, dir, me, viewport = { width: 1366, height: 860 }) {
  fs.rmSync(dir, { recursive: true, force: true });
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], viewport });
  const net = await srv.attach(ctx, me);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(String(e)));
  await page.goto(APP + '/login');
  await page.evaluate(m => localStorage.setItem('mgCloudSession', JSON.stringify({ access_token: 't', refresh_token: 'r',
    expires_at: Math.floor(Date.now() / 1000) + 3600, email: m.email, user_id: m.email, verified_at: Date.now() })), me);
  return { ctx, page, dir, net };
}
async function reopen(srv, dev, me, viewport = { width: 1366, height: 860 }) {
  const ctx = await chromium.launchPersistentContext(dev.dir, { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], viewport });
  const net = await srv.attach(ctx, me);
  const page = ctx.pages()[0] || await ctx.newPage();
  page.errors = []; page.on('pageerror', e => page.errors.push(String(e)));
  return { ctx, page, dir: dev.dir, net };
}
async function setNet(dev, online) {
  dev.net.offline = !online; await dev.ctx.setOffline(!online);
  await dev.page.evaluate(on => dispatchEvent(new Event(on ? 'online' : 'offline')), online).catch(() => {});
}
const ready = page => page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked && window.MGSync, null, { timeout: 60000 });
const st = page => page.evaluate(() => MGSync.status());
async function until(page, fn, arg, ms = 30000) { await page.waitForFunction(fn, arg, { timeout: ms }); }

(async () => {
  const srv = createServer();
  const driverId = 'ef7a750e-ba16-40a2-b9f3-e2e12bb52671';
  const today = await (async () => { const d = new Date(); return d.toISOString().slice(0, 10); })();

  // ---------- device A: first online open (caches app + data) ----------
  let A = await device(srv, '/tmp/devA', ADMIN);
  await A.page.goto(APP + '/'); await ready(A.page);
  await A.page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 20000 }).catch(() => {});
  await sleep(2500);
  // the one-time logo shrink (first admin open) syncs before the offline part
  await until(A.page, () => db.settings.systemImage.length < 400000 && MGSync.status().pending === 0, null, 20000).catch(() => {});
  const base = await A.page.evaluate(() => ({ tx: db.transactions.length, shifts: db.shifts.length }));
  check('opens online with real data', base.shifts === 224, base);
  const balancesBefore = await A.page.evaluate(() => Object.fromEntries(db.drivers.map(d => [d.id, balance(d.id)])));

  // ---------- 1. offline: 50 entries ----------
  await setNet(A, false);
  const r50 = await A.page.evaluate(({ driverId, today }) => {
    const out = [];
    for (let i = 0; i < 50; i++) {
      db.transactions.push({ id: 'off-' + i, driver: driverId, type: 'loan', amount: 10 + i, date: today, note: 'QA offline ' + i });
      out.push(persist('QA offline loan ' + i));
    }
    return { allOk: out.every(Boolean), count: db.transactions.length };
  }, { driverId, today });
  let s1 = await st(A.page);
  check('50 entries saved while offline', r50.allOk && s1.pending === 50 && !s1.online, { ...r50, pending: s1.pending, online: s1.online });
  await A.page.screenshot({ path: OUT + '/1-offline-50.png' });

  // ---------- 2. close and reopen without internet ----------
  await A.page.reload().catch(() => {});
  await ready(A.page);
  const reopened = await A.page.evaluate(() => ({ off: db.transactions.filter(t => t.id.startsWith('off-')).length, pending: MGSync.status().pending, source: MGCloud.source }));
  check('reopens offline from the device copy, entries intact', reopened.off === 50 && reopened.pending === 50 && reopened.source === 'device', reopened);

  // ---------- 3. full restart (browser closed, new process) still offline ----------
  await A.ctx.close();
  A = await reopen(srv, A, ADMIN);
  A.net.offline = true; await A.ctx.setOffline(true);
  await A.page.goto(APP + '/').catch(() => {});
  await ready(A.page);
  const restarted = await A.page.evaluate(() => ({ off: db.transactions.filter(t => t.id.startsWith('off-')).length, pending: MGSync.status().pending }));
  check('after restarting the browser offline, data and queue are still there', restarted.off === 50 && restarted.pending === 50, restarted);
  check('no page errors so far', A.page.errors.length === 0, A.page.errors.slice(0, 3));

  // ---------- 4+5. internet back, connection drops mid-sync, then recovers ----------
  srv.S.dropNextResponse = true; // the server applies the batch but the answer never arrives
  await setNet(A, true);
  await until(A.page, () => MGSync.status().pending === 0, null, 60000);
  const onServer = [...srv.S.records.values()].filter(r => r.kind === 'transactions' && r.id.startsWith('off-'));
  check('all 50 reached the server exactly once (lost answer retried safely)', onServer.length === 50 && new Set(onServer.map(r => r.id)).size === 50, onServer.length);
  check('server assigned document numbers', onServer.every(r => /^MG-\d{7}$/.test(r.data.number10 || '')), onServer.slice(0, 2).map(r => r.data.number10));
  const replays = srv.S.calls.filter(c => c.endsWith('save_changes')).length;
  check('the retry was answered from the stored result (no second apply)', replays >= 2 && srv.S.ops.size >= 1, { calls: replays, ops: srv.S.ops.size });
  const nums = await A.page.evaluate(() => db.transactions.filter(t => t.id.startsWith('off-')).every(t => /^MG-/.test(t.number10 || '')));
  check('the app shows the server numbers', nums);

  // ---------- 6. two devices at the same time ----------
  let B = await device(srv, '/tmp/devB', Object.assign({}, ADMIN, { email: 'b@mg.test', name: 'محاسب' }));
  await B.page.goto(APP + '/'); await ready(B.page); await sleep(1500);
  await Promise.all([
    A.page.evaluate(({ driverId, today }) => { db.transactions.push({ id: 'A-1', driver: driverId, type: 'loan', amount: 111, date: today }); return persist('A'); }, { driverId, today }),
    B.page.evaluate(({ driverId, today }) => { db.transactions.push({ id: 'B-1', driver: driverId, type: 'loan', amount: 222, date: today }); return persist('B'); }, { driverId, today }),
  ]);
  await until(A.page, () => db.transactions.some(t => t.id === 'B-1'), null, 30000).catch(() => {});
  await until(B.page, () => db.transactions.some(t => t.id === 'A-1'), null, 30000).catch(() => {});
  const seenAB = { A: await A.page.evaluate(() => db.transactions.some(t => t.id === 'B-1')), B: await B.page.evaluate(() => db.transactions.some(t => t.id === 'A-1')) };
  check('each device receives the other device\'s entry automatically', seenAB.A && seenAB.B, seenAB);

  // ---------- 7. same shift edited on two devices ----------
  const shiftId = await A.page.evaluate(() => db.shifts[db.shifts.length - 1].id);
  await setNet(A, false);
  await A.page.evaluate(id => { db.shifts.find(s => s.id === id).note = 'تعديل من جهاز A'; return persist('A edit'); }, shiftId);
  await B.page.evaluate(id => { db.shifts.find(s => s.id === id).note = 'تعديل من جهاز B'; return persist('B edit'); }, shiftId);
  await until(B.page, () => MGSync.status().pending === 0, null, 30000).catch(() => {});
  await setNet(A, true);
  await until(A.page, () => MGSync.status().conflicts === 1, null, 40000).catch(() => {});
  const conf = await A.page.evaluate(() => ({ st: MGSync.status(), list: MGSync.conflicts().map(c => c.error) }));
  check('editing the same shift on two devices becomes a conflict to review (nothing overwritten)', conf.st.conflicts === 1 && srv.S.records.get('shifts|' + shiftId).data.note === 'تعديل من جهاز B', conf);
  await A.page.screenshot({ path: OUT + '/7-conflict.png' });
  await A.page.evaluate(() => MGSync.resolveConflict(0, 'retry'));
  await until(A.page, () => MGSync.status().pending === 0 && MGSync.status().conflicts === 0, null, 30000).catch(() => {});
  check('after review, the chosen version is saved', srv.S.records.get('shifts|' + shiftId).data.note === 'تعديل من جهاز A');

  // ---------- 8. no double payments / collections ----------
  await setNet(A, false); await setNet(B, false);
  for (const [P, id] of [[A.page, 'payA'], [B.page, 'payB']])
    await P.evaluate(({ driverId, today, id }) => { db.transactions.push({ id, driver: driverId, type: 'payment', amount: 500, date: today }); return persist('pay'); }, { driverId, today, id });
  await setNet(B, true);
  await until(B.page, () => MGSync.status().pending === 0, null, 30000).catch(() => {});
  await setNet(A, true);
  await until(A.page, () => MGSync.status().conflicts >= 1, null, 40000).catch(() => {});
  const pays = [...srv.S.records.values()].filter(r => r.kind === 'transactions' && r.data.type === 'payment' && ['payA', 'payB'].includes(r.id)).map(r => r.id);
  check('two offline payments to the same driver: only one is posted, the other waits for review', pays.length === 1 && (await st(A.page)).conflicts >= 1, pays);
  await A.page.evaluate(() => { while (MGSync.conflicts().length) MGSync.resolveConflict(0, 'discard'); });

  // ---------- 9. balances agree everywhere after sync ----------
  await sleep(12000);
  const balA = await A.page.evaluate(() => Object.fromEntries(db.drivers.map(d => [d.id, balance(d.id)])));
  const balB = await B.page.evaluate(() => Object.fromEntries(db.drivers.map(d => [d.id, balance(d.id)])));
  check('driver balances identical on both devices after sync', JSON.stringify(balA) === JSON.stringify(balB));
  const moved = Object.keys(balancesBefore).filter(k => JSON.stringify(balancesBefore[k]) !== JSON.stringify(balA[k]));
  check('only the test driver\'s balance changed', moved.length === 1 && moved[0] === driverId, moved);
  const treasuryA = await A.page.evaluate(() => fundBalance('cash')), treasuryB = await B.page.evaluate(() => fundBalance('cash'));
  check('treasury balance identical on both devices', treasuryA === treasuryB, { treasuryA, treasuryB });
  const statement = srv.S.statements.driver.get(driverId);
  const expectLoans = await A.page.evaluate(id => round(sum(db.transactions.filter(x => x.driver === id && x.type === 'loan'), x => x.amount)), driverId);
  check('driver statement holds only loans, deductions and cycles (no ledger or balances)', statement && statement.totals.loans === expectLoans && Array.isArray(statement.totals.cycles)
    && statement.rows.length === 0 && !('due' in statement.totals) && !('available' in statement.totals), statement && statement.totals);
  check('no page errors on device A', A.page.errors.length === 0, A.page.errors.slice(0, 3));
  check('no page errors on device B', B.page.errors.length === 0, B.page.errors.slice(0, 3));
  await A.page.screenshot({ path: OUT + '/9-synced.png' });

  // ---------- 10. driver portal: own data only, works offline ----------
  const D = await device(srv, '/tmp/devD', { email: 'd@mg.test', role: 'driver', driverId, ownerId: null, grants: [], name: 'سائق' }, { width: 390, height: 844 });
  await D.page.goto(APP + '/'); await D.page.waitForURL(/\/driver/, { timeout: 20000 });
  await D.page.waitForFunction(() => document.getElementById('loans').textContent !== '—', null, { timeout: 20000 });
  await D.page.waitForFunction(() => navigator.serviceWorker && navigator.serviceWorker.controller, null, { timeout: 20000 }).catch(() => {});
  await sleep(3000);
  await D.page.screenshot({ path: OUT + '/10-driver.png', fullPage: true });
  const dInfo = await D.page.evaluate(() => { document.getElementById('from').value = '2020-01-01'; document.getElementById('from').dispatchEvent(new Event('change'));
    document.getElementById('tabLoans').click();
    return { loans: document.getElementById('loans').textContent, cycles: document.getElementById('cyclesTotal').textContent,
      list: document.getElementById('loanList').innerText.slice(0, 120), shifts: document.querySelectorAll('#shifts .item').length,
      hidden: ['due', 'available', 'reserve', 'cardHeld', 'ledger', 'tabLedger'].filter(id => document.getElementById(id)) }; });
  await D.page.screenshot({ path: OUT + '/10b-driver-loans.png', fullPage: true });
  check('driver sees only shifts, cycle total, loans and deductions', /\d/.test(dInfo.loans) && /^\d+$/.test(dInfo.cycles) && /سلفة [\d,.]+ ج\s+يوم \d{4}-/.test(dInfo.list)
    && dInfo.shifts > 0 && dInfo.hidden.length === 0, dInfo);
  D.net.offline = true; await D.ctx.setOffline(true);
  await D.page.reload().catch(() => {});
  await D.page.waitForFunction(() => document.getElementById('loans').textContent !== '—', null, { timeout: 20000 }).catch(() => {});
  const dOff = await D.page.evaluate(() => ({ due: document.getElementById('loans').textContent, note: document.getElementById('netnote').textContent }));
  check('driver page opens offline with the last copy', /\d/.test(dOff.due) && /بدون إنترنت/.test(dOff.note), dOff);

  // ---------- 11. owner portal ----------
  const ownerId = '91e1ede5-cc84-486e-a567-f54e3fdc6ea6';
  await A.page.evaluate(o => { for (const c of db.cars.slice(0, 2)) c.owner18 = o; return persist('cars to owner'); }, ownerId);
  await sleep(2000); await A.page.evaluate(() => MGSync.publish()); // statements publish at most once a minute; force it here
  const O = await device(srv, '/tmp/devO', { email: 'o@mg.test', role: 'owner', driverId: null, ownerId, grants: [], name: 'سلامه' }, { width: 390, height: 844 });
  await O.page.goto(APP + '/'); await O.page.waitForURL(/\/owner/, { timeout: 20000 });
  await O.page.waitForFunction(() => document.getElementById('balance').textContent !== '—', null, { timeout: 20000 }).catch(() => {});
  await O.page.evaluate(() => { document.getElementById('from').value = '2026-07-01'; document.getElementById('from').dispatchEvent(new Event('change')); });
  await O.page.screenshot({ path: OUT + '/11-owner.png', fullPage: true });
  const oInfo = await O.page.evaluate(() => ({ profit: document.getElementById('profit').textContent, rows: document.querySelectorAll('#carTable tbody tr').length, received: document.getElementById('received').textContent }));
  check('owner sees his cars, profit and payouts', oInfo.rows === 3 && /\d/.test(oInfo.profit), oInfo);

  // ---------- 12. accountant with limited permissions ----------
  const ACC = await device(srv, '/tmp/devC', { email: 'c@mg.test', role: 'accountant', driverId: null, ownerId: null, grants: ['open_close', 'revenue', 'loan'], name: 'محاسب' }, { width: 390, height: 844 });
  await ACC.page.goto(APP + '/'); await ready(ACC.page); await sleep(1000);
  const accInfo = await ACC.page.evaluate(() => ({ page, navText: document.getElementById('nav').innerText }));
  await ACC.page.screenshot({ path: OUT + '/12-accountant.png' });
  check('limited accountant lands on an allowed page and sees no reports/settings', accInfo.page !== 'dashboard' && !/التقارير|الإعدادات|المالية/.test(accInfo.navText), accInfo);

  // ---------- 13. WhatsApp shift report + instant hide-numbers ----------
  await A.page.evaluate(() => { range = { from: '2026-11-01', to: '2026-12-31' }; go('shifts'); });
  await A.page.waitForTimeout(800);
  const dbg = await A.page.evaluate(() => ({ page, prev: document.querySelectorAll('[onclick*="previewShiftReportV8"]').length, any: document.querySelectorAll('#app button').length, app: !!document.getElementById('app') }));
  console.log('debug', JSON.stringify(dbg));
  const waBtns = await A.page.locator('button[data-wa]').count();
  check('shifts page has a WhatsApp button per shift', waBtns > 0, waBtns);
  if (waBtns) {
    await A.page.locator('button[data-wa]').first().click();
    await A.page.waitForFunction(() => document.querySelector('#waImg img'), null, { timeout: 20000 }).catch(() => {});
    const wa = await A.page.evaluate(() => ({ img: !!document.querySelector('#waImg img'), text: document.getElementById('waText').value, link: document.getElementById('waLink').href }));
    check('WhatsApp report: image + text with revenue, expenses, net, driver and company shares', wa.img && ['إجمالي الإيراد', 'المصاريف', 'الصافي', 'نصيب السائق', 'نصيب الشركة', 'السائق'].every(k => wa.text.includes(k)) && wa.link.startsWith('https://wa.me/'), { img: wa.img, link: wa.link.slice(0, 40) });
    await A.page.screenshot({ path: OUT + '/13-whatsapp.png' });
    await A.page.evaluate(() => modal.close());
  }
  const calls0 = srv.S.calls.filter(c => c.endsWith('save_changes')).length;
  const tg = await A.page.evaluate(() => { go('dashboard'); const before = document.getElementById('app').innerText; const a = performance.now(); toggleDashboard32(); return { ms: performance.now() - a, hidden: before !== document.getElementById('app').innerText }; });
  await sleep(1500);
  check('hide numbers is instant and sends nothing to the server', tg.hidden && tg.ms < 300 && srv.S.calls.filter(c => c.endsWith('save_changes')).length === calls0, tg);

  fs.writeFileSync(OUT + '/results.json', JSON.stringify(results, null, 1));
  console.log('\nPASSED', results.filter(r => r.ok).length, 'of', results.length);
  for (const d of [A, B, D, O, ACC]) await d.ctx.close().catch(() => {});
  process.exit(0);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
