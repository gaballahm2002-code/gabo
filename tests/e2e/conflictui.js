const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const { createServer } = require('./mock.js');
(async () => {
  const srv = createServer();
  const ctx = await chromium.launchPersistentContext('/tmp/cfP', { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  await srv.attach(ctx, { email: 'a@mg.test', role: 'admin', grants: [], name: 'x' });
  const page = ctx.pages()[0];
  page.on('pageerror', e => console.log('pageerror', e.message.slice(0, 200)));
  await page.goto('http://localhost:8123/login');
  await page.evaluate(() => localStorage.setItem('mgCloudSession', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now()/1000)+3600, email: 'a', user_id: 'a', verified_at: Date.now() })));
  await page.goto('http://localhost:8123/');
  await page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked, null, { timeout: 60000 });
  await page.waitForTimeout(5000);
  // make a real conflict: edit a transaction locally against an old base while the server has moved on
  const id = await page.evaluate(() => db.transactions[0].id);
  srv.S.bump && srv.S.bump('transactions', id);
  const r = await page.evaluate(async id => {
    const ob = Object.keys(localStorage).find(k => k.endsWith(':outbox'));
    const o = JSON.parse(localStorage.getItem(ob));
    const t = db.transactions.find(x => x.id === id);
    o.conflicts.push({ key: 'transactions\u0000' + id, change: { kind: 'transactions', id, op: 'upsert', base: 1, data: Object.assign({}, t, { note: 'x' }), at: Date.now() }, error: 'CONFLICT: test', at: Date.now() });
    localStorage.setItem(ob, JSON.stringify(o));
    return ob;
  }, id);
  await page.reload(); await page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked, null, { timeout: 60000 }); await page.waitForTimeout(3000);
  const st = await page.evaluate(() => MGSync.status().conflicts);
  await page.evaluate(() => cloudConflicts()); await page.waitForTimeout(300);
  const btns = await page.evaluate(() => [...document.querySelectorAll('dialog[open] button')].map(b => b.textContent.trim()));
  console.log('conflicts', st, 'buttons in dialog:', btns);
  await page.screenshot({ path: 'out2/conflict-dialog.png' });
  const clicked = await page.evaluate(() => { const b = [...document.querySelectorAll('dialog[open] button')].find(b => /ألغِ تعديلي/.test(b.textContent)); if (b) b.click(); return !!b; });
  await page.waitForTimeout(800);
  console.log('clicked discard', clicked, 'conflicts now', await page.evaluate(() => MGSync.status().conflicts));
  // pool conflict is cleared on its own at the next open
  await page.evaluate(() => { const ob = Object.keys(localStorage).find(k => k.endsWith(':outbox')); const o = JSON.parse(localStorage.getItem(ob));
    o.conflicts.push({ key: '$imagePool37\u0000value', change: { kind: '$imagePool37', id: 'value', op: 'upsert', base: 1, data: db.imagePool37, at: Date.now() }, error: 'CONFLICT: x', at: Date.now() });
    localStorage.setItem(ob, JSON.stringify(o)); });
  await page.reload(); await page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked, null, { timeout: 60000 }); await page.waitForTimeout(2000);
  console.log('image-store conflict after reopen:', await page.evaluate(() => MGSync.status().conflicts), 'opened from', await page.evaluate(() => MGCloud.source), 'bar:', await page.evaluate(() => document.getElementById('syncBar').innerText.split('\n')[0]));
  await ctx.close();
})();
