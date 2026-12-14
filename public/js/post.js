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
  window.cloudConflicts = function () {
    const list = S.conflicts();
    const describe = c => {
      const d = c.change.data || {};
      const bits = [S.kindLabel(c.change.kind), d.date, d.amount != null ? money(d.amount) : '', d.driver ? driverName(d.driver) : ''].filter(Boolean);
      return h(bits.join(' · ')) + (c.change.op === 'delete' ? ' (حذف)' : '');
    };
    show('حركات محتاجة مراجعة', `<div class="wide">${list.length ? list.map((c, i) => `<div class="note" style="margin-bottom:10px">
      <b>${describe(c)}</b><br><span style="color:#b84242">${h(c.error.replace(/^CONFLICT:\s*/, ''))}</span><br>
      <small>${new Date(c.at).toLocaleString('en-GB')}</small>
      <div class="actions"><button type="button" onclick="MGSync.resolveConflict(${i},'retry');modal.close();toast('هتترفع تاني')">اعتمد التعديل بتاعي</button>
      <button type="button" class="secondary" onclick="MGSync.resolveConflict(${i},'discard');modal.close();toast('اتلغى التعديل وفضلت نسخة السيرفر')">ألغِ تعديلي</button></div></div>`).join('') : '<p>مفيش تعارضات.</p>'}</div>`,
      () => ({ skipReceipt: true }));
    const submit = document.querySelector('#form button[type=submit]'); if (submit) submit.hidden = true;
  };

  // ---------- status bar ----------
  const bar = document.createElement('div'); bar.id = 'syncBar';
  document.body.prepend(bar);
  function drawBar() {
    const st = S.status();
    let icon, text, cls;
    if (st.conflicts) { icon = '🟣'; text = `تعارض يحتاج مراجعة (${st.conflicts})`; cls = 'conflict'; }
    else if (!st.online) { icon = '🟠'; text = 'بدون إنترنت — محفوظ على الجهاز' + (st.pending ? ` (${st.pending} حركة مستنية)` : ''); cls = 'offline'; }
    else if (st.syncing || st.pending) { icon = '🔵'; text = `جارٍ رفع البيانات (${st.pending})`; cls = 'syncing'; }
    else if (st.error) { icon = '🔴'; text = 'فشل المزامنة — هنحاول تاني'; cls = 'error'; }
    else { icon = '🟢'; text = 'متصل — كل البيانات متزامنة'; cls = 'ok'; }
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

  // ---------- account bar, credit, hiding what a role can't use ----------
  const renderBase = render;
  render = function () {
    if (!allowed(page)) page = firstPage();
    const result = renderBase.apply(this, arguments);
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
