const { chromium, devices } = require('/opt/node22/lib/node_modules/playwright');
const { createServer } = require('./mock.js');
(async () => {
  const srv = createServer();
  const ctx = await chromium.launchPersistentContext('/tmp/scP', { executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'], ...devices['Pixel 5'] });
  await srv.attach(ctx, { email: 'a@mg.test', role: 'admin', grants: [], name: 'x' });
  const page = ctx.pages()[0];
  await page.goto('http://localhost:8123/login');
  await page.evaluate(() => localStorage.setItem('mgCloudSession', JSON.stringify({ access_token: 't', refresh_token: 'r', expires_at: Math.floor(Date.now()/1000)+3600, email: 'a', user_id: 'a', verified_at: Date.now() })));
  await page.goto('http://localhost:8123/');
  await page.waitForFunction(() => typeof unlocked !== 'undefined' && unlocked, null, { timeout: 60000 });
  await page.waitForTimeout(3000);
  const cdp = await ctx.newCDPSession(page);
  for (const p of (process.env.PAGES || 'dashboard,shifts').split(',')) {
    await page.evaluate(p => { range = { from: '2026-11-01', to: '2026-12-31' }; go(p); }, p);
    await page.evaluate(() => scrollTo(0, 0)); await page.waitForTimeout(500);
    const before = await page.evaluate(() => ({ y: scrollY, sh: document.scrollingElement.scrollHeight, h: innerHeight, bodyH: document.body.scrollHeight, bodyTop: document.body.scrollTop,
      se: document.scrollingElement.tagName, htmlOv: getComputedStyle(document.documentElement).overflow + '/' + getComputedStyle(document.documentElement).overflowY,
      bodyOv: getComputedStyle(document.body).overflow + '/' + getComputedStyle(document.body).overflowY, bodyHeight: getComputedStyle(document.body).height, cls: document.body.className }));
    console.log(await page.evaluate(() => { const e = document.elementFromPoint(200, 600); const chain = []; for (let x = e; x; x = x.parentElement) { const s = getComputedStyle(x); chain.push((x.id || x.tagName) + '[' + s.touchAction + ',' + s.overflowY + ',' + s.position + ']'); } return chain.join(' < '); }));
    if (process.env.FIX) await page.addStyleTag({ content: process.env.FIX });
    const t0 = Date.now(); const pts = y => [{ x: 200, y }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(600) });
    for (let y = 580; y >= 100; y -= 20) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(y) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await page.waitForTimeout(600); console.log('swipe took', Date.now() - t0, 'ms');
    const after = await page.evaluate(() => {
      const sc = [...document.querySelectorAll('*')].filter(e => e.scrollTop > 0).map(e => (e.id || e.tagName) + ':' + e.scrollTop);
      return { y: scrollY, bodyTop: document.body.scrollTop, scrolled: sc.slice(0, 5) }; });
    console.log(p.padEnd(13), 'page height', before.sh, 'scrolled from', before.y, 'to', after.y, after.scrolled.join(' '));
  }
  await ctx.close();
})();
