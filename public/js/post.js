/* MG Fleet Cloud — runs after the app: sign-in, menu, roles, sync status bar, users, themes. */
(function () {
  'use strict';
  /* eslint-disable no-undef */
  const C = window.MGCloud, S = window.MGSync, me = C.me;
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const CREDIT = 'تم التطوير بواسطة المهندس محمد جاب الله 01062590053';
  const ROLE = { admin: 'الحساب الرئيسي', owner: 'مالك', accountant: 'محاسب', driver: 'سائق' };
  const GRANTS = {
    open_close: 'فتح وإغلاق الورديات والعقود', revenue: 'تسجيل الإيراد والفيزا', loan: 'تسجيل سلفة',
    remit: 'استلام توريد', expenses: 'الخزائن والمصروفات والتحويلات', payroll: 'المرتبات والصرف والخصومات',
    fleet: 'السيارات والسائقين', edit_past: 'تعديل حركات أيام سابقة', reports: 'التقارير والأرباح',
  };
  const isAdmin = me.role === 'admin';
  const grants = new Set(me.grants || []);
  const can = g => isAdmin || grants.has(g);

  // ---------- signed in through the cloud: no local password screen ----------
  session26 = 'admin'; // the app's own screens; the database enforces each role's limits
  lockApp = function () { C.logout('تم تسجيل الخروج'); };
  gate = function () { C.logout(); };
  changePassword = function () {
    show('تغيير كلمة المرور', input('next', 'كلمة المرور الجديدة', '', 'password', 'required minlength="8" autocomplete="new-password"') +
      input('repeat', 'تأكيد كلمة المرور', '', 'password', 'required minlength="8" autocomplete="new-password"'),
      async f => {
        if (f.next !== f.repeat) throw Error('كلمتا المرور غير متطابقتين');
        await C.setPassword(f.next); toast('تم تغيير كلمة المرور'); return { skipReceipt: true };
      });
  };

  // ---------- menu (shorter, grouped) ----------
  const MENU = [
    ['🏠 الرئيسية', ['dashboard']],
    ['🚘 التشغيل', ['handovers', 'shifts', 'contracts']],
    ['👥 الأسطول', ['cars', 'drivers']],
    ['💰 المالية', ['cashbox', 'treasury18', 'expenses', 'visa']],
    ['💵 المرتبات', ['payroll24', 'settle']],
    ['👑 الملاك', ['owners18']],
    ['📊 التقارير', ['reports', 'carstmt', 'profitability11', 'whatsapp']],
    ['⚙️ الإعدادات', ['settings', 'cloudUsers', 'recovery']],
  ];
  const PAGE_GRANT = {
    dashboard: 'reports', reports: 'reports', carstmt: 'reports', profitability11: 'reports', whatsapp: 'reports', owners18: 'reports',
    handovers: 'open_close', contracts: 'open_close', shifts: 'revenue',
    cars: 'fleet', drivers: 'fleet',
    cashbox: 'expenses', treasury18: 'expenses', expenses: 'expenses', visa: 'expenses',
    payroll24: 'payroll', settle: ['payroll', 'loan', 'remit'],
    settings: 'admin', cloudUsers: 'admin', recovery: null,
  };
  const allowed = p => {
    if (isAdmin) return true;
    const g = PAGE_GRANT[p];
    if (g === undefined) return false;
    if (g === null) return true;
    if (g === 'admin') return false;
    return Array.isArray(g) ? g.some(can) : can(g);
  };
  try {
    nav36.length = 0;
    for (const m of MENU) {
      const items = m[1].filter(allowed);
      nav36.push([!isAdmin && items.length === 1 && items[0] === 'recovery' ? '📝 المسودات' : m[0], items]);
    }
  } catch (e) { console.warn(e); }
  for (let i = nav36.length - 1; i >= 0; i--) if (!nav36[i][1].length) nav36.splice(i, 1);
  try { removed36.add('sync11'); } catch {}
  try { labels36 = (base => () => Object.assign(base(), { cloudUsers: 'المستخدمون والصلاحيات', settle: 'حسابات السائقين', recovery: 'المسودات' }))(labels36); } catch {}
  const goBase = go;
  go = function (p) {
    if (!allowed(p)) return toast('القسم ده مش ضمن صلاحياتك');
    return goBase(p);
  };
  const firstPage = () => MENU.flatMap(m => m[1]).find(allowed) || 'recovery';
  if (!allowed(page)) page = firstPage();

  // ---------- Users page (main account) ----------
  pages.cloudUsers = ['المستخدمون والصلاحيات', 'كل شخص يدخل بإيميله ويشوف المسموح له بس'];
  let membersCache = [];
  views.cloudUsers = function () {
    if (!isAdmin) return '<section class="panel"><p>للحساب الرئيسي فقط.</p></section>';
    try { membersCache = C.requestSync('GET', '/rest/v1/members?select=email,role,driver_id,owner_id,grants,display_name,active,user_id&order=role,email'); }
    catch (e) { return '<section class="panel"><p>' + h(e.offline ? 'إدارة المستخدمين محتاجة إنترنت.' : e.message) + '</p></section>'; }
    const who = m => m.driver_id ? ' — ' + h(driverName(m.driver_id)) : m.owner_id ? ' — ' + h(ownerName18(m.owner_id)) : '';
    const list = membersCache.map(m => `<tr><td dir="ltr" style="text-align:right">${h(m.email)}</td><td>${h(ROLE[m.role] || m.role)}${who(m)}</td>
      <td>${m.role === 'accountant' ? (m.grants || []).map(g => h(GRANTS[g] || g)).join('، ') || '—' : m.role === 'admin' ? 'كل الصلاحيات' : 'قراءة حسابه فقط'}</td>
      <td>${m.active ? (m.user_id ? '🟢 فعّال' : '🟡 في انتظار قبول الدعوة') : '⚪ موقوف'}</td>
      <td><button class="secondary" onclick="cloudUserForm('${h(m.email)}')">تعديل</button></td></tr>`).join('');
    return `<section class="panel"><div class="split"><h2>المستخدمون</h2><button onclick="cloudUserForm()">+ إضافة مستخدم</button></div>
      <p class="muted">اكتب إيميل الشخص واختار دوره، وهيوصله إيميل دعوة يعمل منه كلمة المرور.</p>
      <div class="tablewrap"><table><thead><tr><th>الإيميل</th><th>الدور</th><th>الصلاحيات</th><th>الحالة</th><th></th></tr></thead>
      <tbody>${list || '<tr><td colspan="5" class="empty">لا يوجد مستخدمون</td></tr>'}</tbody></table></div></section>`;
  };
  window.cloudUserForm = function (email) {
    const m = membersCache.find(x => x.email === email) || null;
    const opt = (list, sel) => list.map(x => `<option value="${h(x.id)}" ${sel === x.id ? 'selected' : ''}>${h(x.name || x.plate)}</option>`).join('');
    const owners = records('owners18');
    const ownerCars = id => (db.cars || []).filter(c => c.owner18 === id).map(c => c.id);
    show(m ? 'تعديل مستخدم' : 'إضافة مستخدم',
      input('email', 'الإيميل', m ? m.email : '', 'email', m ? 'required readonly dir="ltr"' : 'required dir="ltr"') +
      input('name', 'الاسم (اختياري)', m ? m.display_name || '' : '', 'text', 'maxlength="120"') +
      `<label>الدور<select name="role" id="cuRole" required>${Object.entries(ROLE).map(([k, v]) => `<option value="${k}" ${m && m.role === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>` +
      `<label class="cu-driver">السائق المرتبط<select name="driverId"><option value="">—</option>${opt(db.drivers || [], m && m.driver_id)}</select></label>` +
      `<label class="cu-owner">المالك المرتبط<select name="ownerId" id="cuOwner"><option value="">—</option>${opt(owners, m && m.owner_id)}</select></label>` +
      `<label class="cu-owner">نسبة المالك من ربح عربياته %<input name="share" type="number" min="0" max="100" step="0.01" value="${h((owners.find(o => o.id === (m && m.owner_id)) || {}).profitShare ?? 100)}"></label>` +
      `<div class="wide cu-owner"><b>عربيات المالك</b><div id="cuCars" class="rights26">${(db.cars || []).map(c => `<label><input type="checkbox" name="car_${h(c.id)}" ${m && m.owner_id && c.owner18 === m.owner_id ? 'checked' : ''}> ${h(c.plate)} ${h(c.name || '')}</label>`).join('')}</div></div>` +
      `<div class="wide cu-acc"><b>صلاحيات المحاسب</b><div class="rights26">${Object.entries(GRANTS).map(([k, v]) => `<label><input type="checkbox" name="grant_${k}" ${m && (m.grants || []).includes(k) ? 'checked' : ''}> ${v}</label>`).join('')}</div></div>` +
      `<label class="wide"><input type="checkbox" name="active" ${!m || m.active ? 'checked' : ''}> الحساب فعّال</label>`,
      async f => {
        if (!navigator.onLine) throw Error('إدارة المستخدمين محتاجة إنترنت');
        const role = f.role;
        if (role === 'owner') { // owner record: share + which cars are his (saved as normal records)
          const o = records('owners18').find(x => x.id === f.ownerId);
          if (!o) throw Error('اختر المالك');
          const share = Number(f.share);
          if (!(share >= 0 && share <= 100)) throw Error('النسبة من 0 إلى 100');
          o.profitShare = share;
          for (const c of db.cars || []) {
            const want = !!f['car_' + c.id];
            if (want) c.owner18 = o.id; else if (c.owner18 === o.id) delete c.owner18;
          }
          if (!persist('ربط عربيات المالك ' + o.name)) throw Error('تعذر حفظ عربيات المالك');
        }
        const r = await fetch(C.CFG.url + '/functions/v1/invite-member', { method: 'POST',
          headers: { apikey: C.CFG.key, Authorization: 'Bearer ' + await C.token(), 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: f.email, role, driverId: f.driverId || null, ownerId: f.ownerId || null, name: f.name,
            active: !!f.active, grants: Object.keys(GRANTS).filter(k => f['grant_' + k]) }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(j.error || 'تعذر الحفظ');
        toast(j.invited ? 'تم الحفظ وإرسال دعوة إلى ' + f.email : 'تم الحفظ');
        modal.close(); render(); S.publish();
        return { skipReceipt: true };
      });
    const sync = () => {
      const r = document.getElementById('cuRole').value;
      document.querySelectorAll('.cu-driver').forEach(e => e.hidden = r !== 'driver');
      document.querySelectorAll('.cu-owner').forEach(e => e.hidden = r !== 'owner');
      document.querySelectorAll('.cu-acc').forEach(e => e.hidden = r !== 'accountant');
    };
    document.getElementById('cuRole').onchange = sync; sync();
    document.getElementById('cuOwner').onchange = e => {
      const id = e.target.value;
      document.querySelectorAll('#cuCars input').forEach(i => { const c = (db.cars || []).find(x => 'car_' + x.id === i.name); i.checked = !!(c && c.owner18 === id); });
    };
  };

  // ---------- conflicts review ----------
  // review window. Its buttons sit in .cf-actions: the app rewrites any .actions box when a window opens,
  // which used to wipe these buttons and leave the conflict stuck.
  window.cloudConflicts = function () {
    const list = S.conflicts();
    const describe = c => {
      const d = c.change.data || {};
      const bits = [S.kindLabel(c.change.kind), d.date, d.amount != null ? money(d.amount) : '', d.driver ? driverName(d.driver) : ''].filter(Boolean);
      return h(bits.join(' · ')) + (c.change.op === 'delete' ? ' (حذف)' : '');
    };
    const all = list.length > 1 ? `<div class="cf-actions" style="margin-bottom:12px">
      <button type="button" onclick="cloudResolveAll('retry')">اعتمد كل تعديلاتي (${list.length})</button>
      <button type="button" class="secondary" onclick="cloudResolveAll('discard')">ألغِ الكل وخلّي نسخة السيرفر</button></div>` : '';
    show('حركات محتاجة مراجعة', `<div class="wide">${all}${list.length ? list.map((c, i) => `<div class="note" style="margin-bottom:10px">
      <b>${describe(c)}</b><br><span style="color:#b84242">${h(c.error.replace(/^CONFLICT:\s*/, ''))}</span><br>
      <small>${new Date(c.at).toLocaleString('en-GB')}</small>
      <div class="cf-actions"><button type="button" onclick="cloudResolve(${i},'retry')">اعتمد التعديل بتاعي</button>
      <button type="button" class="secondary" onclick="cloudResolve(${i},'discard')">ألغِ تعديلي</button></div></div>`).join('') : '<p>مفيش تعارضات.</p>'}</div>`,
      () => ({ skipReceipt: true }));
    // this window only reviews; hide the app's own save/cancel row
    setTimeout(() => { for (const b of document.querySelectorAll('dialog[open] .actions button')) if (!b.closest('.cf-actions')) b.hidden = true; }, 0);
  };
  window.cloudResolve = function (i, action) {
    S.resolveConflict(i, action);
    toast(action === 'retry' ? 'هيترفع تاني' : 'اتلغى التعديل وفضلت نسخة السيرفر');
    if (S.conflicts().length) cloudConflicts(); else modal.close();
  };
  window.cloudResolveAll = function (action) {
    while (S.conflicts().length) S.resolveConflict(0, action);
    toast(action === 'retry' ? 'كل التعديلات هتترفع تاني' : 'اتلغت كل التعديلات المتعارضة');
    modal.close();
  };

  // ---------- status bar ----------
  const bar = document.createElement('div'); bar.id = 'syncBar';
  document.body.prepend(bar);
  function drawBar() {
    const st = S.status();
    let icon, text, cls;
    if (st.conflicts) { icon = '🟣'; text = `تعارض يحتاج مراجعة (${st.conflicts})`; cls = 'conflict'; }
    else if (!st.online) { icon = '🟠'; text = 'أوفلاين — بيتحفظ على الجهاز' + (st.pending ? ` (${st.pending} حركة هتترفع لما النت يرجع)` : ''); cls = 'offline'; }
    else if (st.syncing || st.pending) { icon = '🔵'; text = `أونلاين — بيرفع (${st.pending})`; cls = 'syncing'; }
    else if (st.error) { icon = '🔴'; text = 'فشل الرفع — هنحاول تاني'; cls = 'error'; }
    else { icon = '🟢'; text = 'أونلاين — كله محفوظ على السيرفر'; cls = 'ok'; }
    const last = st.lastSync ? new Date(st.lastSync).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '—';
    bar.className = cls;
    bar.innerHTML = `<span>${icon} ${text}</span><span class="sb-meta">آخر مزامنة ${last}</span>
      <span class="sb-actions">${st.conflicts ? '<button onclick="cloudConflicts()">مراجعة</button>' : ''}<button onclick="MGSync.syncNow()">زامن دلوقتي</button></span>`;
    bar.title = st.error || '';
  }
  S.onChange(drawBar); setInterval(drawBar, 15000); drawBar();

  // ---------- themes (per device) ----------
  const THEMES = { light: 'فاتح', midnight: 'ليلي', neon: 'نيون', luxury: 'ذهبي' };
  const applyTheme = t => { document.documentElement.dataset.mgTheme = THEMES[t] ? t : 'light'; localStorage.setItem('mgTheme', document.documentElement.dataset.mgTheme); };
  applyTheme(localStorage.getItem('mgTheme') || 'light');
  window.cloudTheme = applyTheme;

  // ---------- double-submit guard ----------
  document.addEventListener('submit', e => {
    const b = e.target.querySelector('button[type=submit]');
    if (!b) return;
    if (b.dataset.busy) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    b.dataset.busy = '1'; b.disabled = true;
    setTimeout(() => { delete b.dataset.busy; b.disabled = false; }, 1500);
  }, true);



  // ---------- faster saving (same checks, only where something changed) ----------
  try {
    validate = function (data) {
      MGSync.rehydrate(data);
      validateBefore37(data);
      if (data.imagePool37) for (const [id, image] of Object.entries(data.imagePool37))
        if (!/^[a-zA-Z0-9_-]+$/.test(id) || typeof image !== 'string' || !/^data:image\/(png|jpeg|webp);base64,/.test(image)) throw Error('مخزن صور المستندات غير سليم');
    };
    persist = function (action) {
      compactImages37(db);
      const previous = JSON.parse(saved10);
      try {
        syncOwner36(db); db.audit = []; db.changeLog = []; delete db.settings.users26;
        // cash must still cover shift expenses — checked from the earliest changed date onward
        const dated = changeRows10(previous, db).map(c => (c.after && c.after.date) || (c.before && c.before.date)).filter(Boolean).sort();
        if (dated.length) {
          const from = dated[0];
          const dates = [...new Set(db.shifts.filter(s => s.date >= from && support36(s)).map(s => s.date))];
          for (const date of dates) {
            const before = withData16(previous, () => fundBalance('cash', date)), after = fundBalance('cash', date);
            if (after < Math.min(0, before) - .01) throw Error('رصيد الخزنة لا يكفي لتعويض المصروفات بتاريخ ' + date);
          }
        }
        return persistBefore36(action);
      } catch (e) { db = previous; throw e; }
    };
  } catch (e) { console.warn('[MG] fast save not applied', e); }

  // ---------- hide/show dashboard amounts: this device only, instant (no save) ----------
  // the flag lives outside the accounts data, so flipping it costs nothing but a redraw
  let hideAmounts = !!db.settings.hideDashboard32;
  const dashboardView = views.dashboard;
  views.dashboard = function () {
    const kept = db.settings.hideDashboard32;
    db.settings.hideDashboard32 = hideAmounts;
    try { return dashboardView.apply(this, arguments); } finally { db.settings.hideDashboard32 = kept; }
  };
  toggleDashboard32 = function () {
    hideAmounts = !hideAmounts;
    MGSync.setLook('hideDashboard32', hideAmounts);
    render();
  };

  // ---------- report copies are kept aside (see bridge); put them back wherever they are read ----------
  MGSync.lighten(); // the app opened with them inline; move them aside now
  for (const name of ['previewShiftReportV8', 'openSavedReportV8', 'savedReport11']) {
    const f = window[name]; if (typeof f !== 'function') continue;
    window[name] = function () { MGSync.rehydrate(); return f.apply(this, arguments); };
  }
  for (const name of ['backup', 'fullBackup', 'backupPayload11']) {
    const f = window[name]; if (typeof f !== 'function') continue;
    window[name] = function () { const a = arguments, self = this; return MGSync.withFull(() => f.apply(self, a)); };
  }

  // ---------- a 1.5 MB logo was copied into every save and report; keep a 320px copy instead ----------
  async function shrinkLogo() {
    const old = db.settings.systemImage;
    if (!isAdmin || typeof old !== 'string' || old.length < 400000) return;
    const img = new Image(); img.src = old; await img.decode();
    const s = Math.min(1, 320 / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
    const small = c.toDataURL('image/png');
    if (small.length >= old.length) return;
    db.settings.systemImage = small;
    for (const [k, v] of Object.entries(db.imagePool37 || {})) if (v === old) db.imagePool37[k] = small;
    persist('تصغير صورة الشعار لتسريع البرنامج');
  }
  // only once this device has caught up with the server (another device may have done it already)
  (function waitThenShrink(n) {
    const st = S.status();
    if (st.online && st.lastSync && !st.pending && !st.syncing) shrinkLogo().catch(e => console.warn('[MG] logo', e));
    else if (n < 40) setTimeout(() => waitThenShrink(n + 1), 3000);
  })(0);

  // ---------- send a shift to its driver on WhatsApp (image + text) ----------
  function shiftReport(id) {
    const s = db.shifts.find(x => x.id === id);
    if (!s) throw Error('الوردية مش موجودة');
    const d = db.drivers.find(x => x.id === s.driver) || {};
    const car = db.cars.find(x => x.id === s.car) || {};
    const c = calc(s);
    const revenue = round(Number(s.cash || 0) + Number(s.card || 0));
    const misc = typeof shiftMisc === 'function' ? shiftMisc(s) : 0;
    const L = [
      ['السائق', d.name || ''], ['التاريخ', s.date + (s.slot ? ' · ' + s.slot : '')], ['السيارة', [car.plate, car.name].filter(Boolean).join(' • ')],
      ['إجمالي الإيراد', money(revenue) + ' ج' + (Number(s.card) ? ` (كاش ${money(s.cash)} + فيزا ${money(s.card)})` : '')],
      ['المصاريف', money(c.costs) + ' ج' + ` (بنزين ${money(s.fuel)} + مصروف ${money(s.expense)}${misc ? ' + نثريات ' + money(misc) : ''})`],
      ['الصافي', money(c.net) + ' ج'], ['نصيب السائق', money(c.share) + ' ج' + (s.rate ? ` (${round(s.rate)}%)` : '')], ['نصيب الشركة', money(c.company) + ' ج'],
    ];
    if (Number(s.remit)) L.push(['اتورد', money(s.remit) + ' ج']);
    if (s.number10) L.push(['رقم المستند', s.number10]);
    const text = [`*${db.settings.name || 'MG Fleet'} — تقرير وردية*`, ...L.map(([k, v]) => `${k}: ${v}`), '', CREDIT].join('\n');
    return { s, d, L, text };
  }
  // a phone-sized card image (readable in WhatsApp), not an A4 page
  async function shiftImage(r) {
    try { await document.fonts.load('700 40px Cairo'); await document.fonts.load('400 30px Cairo'); } catch {}
    const W = 1080, rows = r.L, H = 330 + rows.length * 92 + 140;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const x = cv.getContext('2d'); x.direction = 'rtl';
    const F = (w, s) => `${w} ${s}px Cairo, Tahoma, Arial`;
    x.fillStyle = '#F5F7FA'; x.fillRect(0, 0, W, H);
    x.fillStyle = '#0f2d3a'; x.fillRect(0, 0, W, 230);
    let logoW = 0;
    if (db.settings.systemImage) {
      try {
        const img = new Image(); img.src = db.settings.systemImage; await img.decode();
        const s = 120 / Math.max(img.width, img.height);
        x.fillStyle = '#fff'; x.beginPath(); x.roundRect(W - 60 - 136, 46, 136, 136, 22); x.fill();
        x.drawImage(img, W - 60 - 68 - img.width * s / 2, 114 - img.height * s / 2, img.width * s, img.height * s); logoW = 160;
      } catch {}
    }
    x.textAlign = 'right'; x.fillStyle = '#fff';
    x.font = F(700, 50); x.fillText(db.settings.name || 'MG Fleet', W - 60 - logoW, 110);
    x.font = F(400, 34); x.fillStyle = '#b9d7de'; x.fillText('تقرير وردية', W - 60 - logoW, 168);
    let y = 270;
    rows.forEach(([k, v], i) => {
      const big = ['الصافي', 'نصيب السائق', 'نصيب الشركة', 'السائق'].includes(k);
      x.fillStyle = i % 2 ? '#ffffff' : '#eef3f6'; x.beginPath(); x.roundRect(40, y, W - 80, 78, 14); x.fill();
      x.textAlign = 'right'; x.fillStyle = '#5f6f7e'; x.font = F(400, 32); x.fillText(k, W - 70, y + 51);
      x.textAlign = 'left'; x.fillStyle = k === 'نصيب السائق' ? '#0a8f6a' : k === 'نصيب الشركة' ? '#0f2d3a' : '#172a3a';
      x.font = F(big ? 700 : 600, big ? 38 : 32);
      let text = String(v); while (x.measureText(text).width > W - 420 && text.length > 4) text = text.slice(0, -2);
      x.fillText(text, 70, y + 52); y += 92;
    });
    x.textAlign = 'center'; x.fillStyle = '#5f6f7e'; x.font = F(400, 26);
    x.fillText(CREDIT, W / 2, H - 50);
    return new Promise(res => cv.toBlob(res, 'image/png'));
  }
  window.cloudShiftWhatsApp = async function (id) {
    let r;
    try { r = shiftReport(id); } catch (e) { return toast(e.message); }
    let phone = '';
    try { phone = whatsappNumberV9(r.d.phone); } catch {}
    const link = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(r.text);
    show('إرسال الوردية للسائق على واتساب', `<div class="wide">
      <div id="waImg" style="text-align:center;min-height:120px;color:var(--muted)">جارٍ تجهيز الصورة…</div>
      <p style="text-align:center;margin:8px 0"><b>${h(r.d.name || '')}</b>${phone ? ' · <span dir="ltr">' + h(r.d.phone) + '</span>' : ' · <span style="color:#c0392b">مفيش رقم واتساب مسجل للسائق</span>'}</p>
      <label>النص<textarea id="waText" rows="11">${h(r.text)}</textarea></label>
      <div class="wa-actions" style="display:flex;flex-wrap:wrap;gap:8px;margin:10px 0">
        <button type="button" id="waShare">📤 مشاركة الصورة والنص</button>
        <a class="button" id="waLink" target="_blank" rel="noopener" href="${h(link)}">💬 فتح واتساب ${phone ? 'للسائق' : ''}</a>
        <button type="button" class="secondary" id="waCopy">📋 نسخ الصورة</button>
        <button type="button" class="secondary" id="waSave">⬇ تنزيل الصورة</button>
      </div><p class="muted">على الموبايل: "مشاركة" بتبعت الصورة والنص مع بعض واختار واتساب. على الكمبيوتر: انسخ الصورة، افتح واتساب للسائق، والصقها (Ctrl+V) وابعت.</p></div>`,
      () => ({ skipReceipt: true }));
    for (let i = 0; i < 20 && !document.getElementById('waText'); i++) await new Promise(r => setTimeout(r, 50));
    const t = document.getElementById('waText');
    if (!t) return toast('تعذر فتح نافذة الواتساب');
    const submit = document.querySelector('#form button[type=submit]'); if (submit) submit.hidden = true;
    t.oninput = () => { document.getElementById('waLink').href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(t.value); };
    let blob = null;
    try {
      blob = await shiftImage(r);
      const url = URL.createObjectURL(blob);
      document.getElementById('waImg').innerHTML = `<img src="${url}" alt="" style="max-width:100%;max-height:340px;border:1px solid var(--line);border-radius:10px">`;
    } catch (e) { document.getElementById('waImg').textContent = 'تعذر تجهيز الصورة؛ تقدر تبعت النص.'; }
    const name = 'وردية-' + (r.d.name || '').replace(/\s+/g, '-') + '-' + r.s.date + '.png';
    document.getElementById('waShare').onclick = async () => {
      const file = blob && new File([blob], name, { type: 'image/png' });
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file], text: t.value, title: 'تقرير وردية' }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      window.open(document.getElementById('waLink').href, '_blank', 'noopener');
      toast('الجهاز ده مش بيدعم مشاركة الصور؛ اتفتح واتساب بالنص، وانسخ الصورة والصقها');
    };
    document.getElementById('waCopy').onclick = async () => {
      try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); toast('اتنسخت الصورة؛ الصقها في محادثة السائق'); }
      catch { toast('النسخ مش مدعوم هنا؛ استخدم تنزيل الصورة'); }
    };
    document.getElementById('waSave').onclick = () => { if (blob) download(blob, name, 'image/png'); };
  };
  function addShiftButtons() {
    if (!['shifts', 'dashboard', 'settle'].includes(page)) return;
    for (const b of document.querySelectorAll('#app button[onclick*="previewShiftReportV8"], #app button[onclick^="duplicateShift"]')) {
      const m = (b.getAttribute('onclick') || '').match(/\('([^']+)'/);
      if (!m || !db.shifts.some(s => s.id === m[1]) || (b.closest('tr') || b.parentElement).querySelector('[data-wa]')) continue;
      const w = document.createElement('button');
      w.type = 'button'; w.dataset.wa = m[1]; w.className = 'secondary'; w.textContent = '💬 واتساب';
      w.style.marginInlineStart = '6px';
      w.onclick = e => { e.stopPropagation(); cloudShiftWhatsApp(m[1]); };
      b.after(w);
    }
  }

  // ---------- account bar, credit, hiding what a role can't use ----------
  const renderBase = render;
  render = function () {
    if (!allowed(page)) page = firstPage();
    MGSync.rehydrate();
    document.body.classList.remove('mg-menu'); // a page was picked: close the phone menu
    const result = renderBase.apply(this, arguments);
    try { // phone bottom bar: "المزيد" opens the full menu
      const more = [...document.querySelectorAll('#mobileNav11 button')].find(b => /المزيد|الإعدادات/.test(b.textContent));
      if (more) { more.onclick = e => { e.preventDefault(); document.body.classList.toggle('mg-menu'); }; }
    } catch {}
    try {
      if (isAdmin && !document.querySelector('#nav [data-cloud-users]')) {
        const b = document.createElement('button');
        b.dataset.cloudUsers = '1'; b.textContent = 'المستخدمون والصلاحيات';
        b.onclick = () => go('cloudUsers'); if (page === 'cloudUsers') b.classList.add('active');
        document.getElementById('nav').appendChild(b);
      }
      let acc = document.getElementById('cloudBar');
      if (!acc) { acc = document.createElement('div'); acc.id = 'cloudBar'; document.querySelector('main').prepend(acc); }
      acc.innerHTML = `<span>👤 ${h(me.name || me.email)} · <b>${h(ROLE[me.role] || me.role)}</b></span>
        <span><select aria-label="الثيم" onchange="cloudTheme(this.value)">${Object.entries(THEMES).map(([k, v]) => `<option value="${k}" ${document.documentElement.dataset.mgTheme === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <button id="mgMenuBtn" class="secondary" onclick="document.body.classList.toggle('mg-menu')">☰ القائمة</button>
        <button class="secondary" onclick="changePassword()">كلمة المرور</button> <button class="secondary" onclick="MGCloud.logout('تم تسجيل الخروج')">خروج</button></span>`;
      const main = document.querySelector('main');
      if (!document.getElementById('creditLine')) main.insertAdjacentHTML('beforeend', `<div id="creditLine">${CREDIT}</div>`);
      if (!isAdmin) {
        // the server refuses these anyway; hide them so nobody hits an error
        for (const b of document.querySelectorAll('[onclick]')) {
          if (b.closest('#syncBar,#cloudBar,dialog')) continue;
          const a = b.getAttribute('onclick') || '';
          if (/voidEntry|delete|remove\(|resetStoredSystem|importSQLite|restore/i.test(a)) b.hidden = true;
          const route = a.match(/go\(['"]([^'"]+)/);
          if (route && !allowed(route[1])) b.hidden = true;
        }
      }
      for (const b of document.querySelectorAll('#app [onclick]')) { // old Windows/fingerprint tools
        if (/capturePanel|secugen|scannerSettings|sgdx|mgBridge|syncSettings11|syncNow11|relocateStorage|moveDatabase|storageInfo14|configureExternal/i.test(b.getAttribute('onclick') || '')) b.hidden = true;
      }
      addShiftButtons();
    } catch (e) { console.warn(e); }
    return result;
  };


  // ---------- open the app ----------
  unlocked = true; lastActivity = Date.now();
  const g = document.getElementById('gate'); g.hidden = true; g.innerHTML = '';
  document.body.classList.remove('locked');
  render();
  if (C.source === 'device') toast('بتشتغل من غير إنترنت — كل حاجة هتتحفظ على الجهاز وتترفع لما النت يرجع');
  /* eslint-enable no-undef */
})();
