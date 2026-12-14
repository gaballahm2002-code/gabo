/* MG Fleet Cloud — runs after the app: cloud sign-in replaces the local password screen,
 * adds the account bar and the owner's Users page. */
(function () {
  'use strict';
  const C = window.MGCloud, me = C.me;
  if (!me) return;
  const ROLE = { owner: 'المالك', accountant: 'المحاسب', cashier: 'الكاشير', driver: 'سائق' };
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  /* eslint-disable no-undef */
  // signed in through the cloud: no local password screen
  session26 = 'admin'; // full screens; the database itself enforces each role's limits
  lockApp = function () { C.logout('تم تسجيل الخروج'); };
  gate = function () { C.logout(); };
  changePassword = function () {
    show('تغيير كلمة المرور', input('next', 'كلمة المرور الجديدة', '', 'password', 'required minlength="8" autocomplete="new-password"') +
      input('repeat', 'تأكيد كلمة المرور', '', 'password', 'required minlength="8" autocomplete="new-password"'),
      async f => {
        if (f.next !== f.repeat) throw Error('كلمتا المرور غير متطابقتين');
        await C.setPassword(f.next);
        toast('تم تغيير كلمة المرور');
        return { skipReceipt: true };
      });
  };

  // ---------- Users page (owner) ----------
  pages.cloudUsers = ['المستخدمون والصلاحيات', 'كل شخص يدخل بإيميله ويشوف المسموح لدوره فقط'];
  let membersCache = null;
  function loadMembers() {
    membersCache = C.requestSync('GET', '/rest/v1/members?select=email,role,driver_id,display_name,active,user_id&order=role,email');
    return membersCache;
  }
  views.cloudUsers = function () {
    if (me.role !== 'owner') return '<section class="panel"><p>هذه الصفحة للمالك فقط.</p></section>';
    let rows = [];
    try { rows = loadMembers(); } catch (e) { return '<section class="panel"><p>' + h(e.message) + '</p></section>'; }
    const list = rows.map(m => `<tr><td dir="ltr" style="text-align:right">${h(m.email)}</td><td>${h(ROLE[m.role] || m.role)}${m.driver_id ? ' — ' + h(driverName(m.driver_id)) : ''}</td><td>${m.active ? (m.user_id ? 'فعّال' : 'في انتظار قبول الدعوة') : 'موقوف'}</td><td><button class="secondary" onclick="cloudUserForm('${h(m.email)}')">تعديل</button></td></tr>`).join('');
    return `<section class="panel"><div class="split"><h2>المستخدمون</h2><button onclick="cloudUserForm()">+ إضافة مستخدم</button></div>
      <p class="muted">أضف إيميل الشخص واختار دوره، وهتوصله دعوة على الإيميل يعمل منها كلمة المرور.</p>
      <ul class="muted" style="line-height:2"><li><b>المالك:</b> كل الصلاحيات.</li><li><b>المحاسب:</b> يسجل ويعدّل الحركات، لا يحذف ولا يغيّر الإعدادات.</li><li><b>الكاشير:</b> حركات اليوم فقط: الورديات والسلف والتوريد.</li><li><b>السائق:</b> يشوف حسابه هو بس.</li></ul>
      <div class="tablewrap"><table><thead><tr><th>الإيميل</th><th>الدور</th><th>الحالة</th><th></th></tr></thead><tbody>${list || '<tr><td colspan="4" class="empty">لا يوجد مستخدمون</td></tr>'}</tbody></table></div></section>`;
  };
  window.cloudUserForm = function (email) {
    const m = (membersCache || []).find(x => x.email === email) || null;
    const drivers = (db.drivers || []).map(d => `<option value="${h(d.id)}" ${m && m.driver_id === d.id ? 'selected' : ''}>${h(d.name)}</option>`).join('');
    const roles = Object.entries(ROLE).map(([k, v]) => `<option value="${k}" ${m && m.role === k ? 'selected' : ''}>${v}</option>`).join('');
    show(m ? 'تعديل مستخدم' : 'إضافة مستخدم',
      input('email', 'الإيميل', m ? m.email : '', 'email', m ? 'required readonly dir="ltr"' : 'required dir="ltr"') +
      input('name', 'الاسم (اختياري)', m ? m.display_name || '' : '', 'text', 'maxlength="120"') +
      `<label>الدور<select name="role" required>${roles}</select></label>` +
      `<label>السائق المرتبط (للسائق فقط)<select name="driverId"><option value="">—</option>${drivers}</select></label>` +
      `<label class="wide"><input type="checkbox" name="active" ${!m || m.active ? 'checked' : ''}> الحساب فعّال</label>`,
      async f => {
        const token = await C.token();
        const r = await fetch(C.CFG.url + '/functions/v1/invite-member', { method: 'POST',
          headers: { apikey: C.CFG.key, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: f.email, role: f.role, driverId: f.driverId || null, name: f.name, active: !!f.active }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw Error(j.error || 'تعذر الحفظ');
        toast(j.invited ? 'تم الحفظ وإرسال دعوة إلى ' + f.email : 'تم الحفظ');
        modal.close(); render();
        return { skipReceipt: true };
      });
  };

  // ---------- account bar + nav ----------
  const renderBase = render;
  render = function () {
    const result = renderBase.apply(this, arguments);
    try {
      if (me.role === 'owner' && !document.querySelector('#nav [data-cloud-users]')) {
        const b = document.createElement('button');
        b.dataset.cloudUsers = '1'; b.textContent = 'المستخدمون والصلاحيات';
        b.onclick = () => go('cloudUsers');
        if (page === 'cloudUsers') b.classList.add('active');
        document.getElementById('nav').appendChild(b);
      }
      let bar = document.getElementById('cloudBar');
      if (!bar) {
        bar = document.createElement('div'); bar.id = 'cloudBar';
        document.querySelector('main').prepend(bar);
      }
      bar.innerHTML = `<span>☁️ ${h(me.name || me.email)} · <b>${h(ROLE[me.role] || me.role)}</b></span>
        <span><button class="secondary" onclick="changePassword()">كلمة المرور</button> <button class="secondary" onclick="MGCloud.logout('تم تسجيل الخروج')">خروج</button></span>`;
      const foot = document.querySelector('aside footer');
      if (foot && !foot.querySelector('.cloud-foot')) foot.insertAdjacentHTML('afterbegin', '<div class="cloud-foot">☁️ متصل بالكلاود · الحفظ تلقائي</div>');
    } catch (e) { console.warn(e); }
    return result;
  };

  // open the app
  unlocked = true; lastActivity = Date.now();
  const g = document.getElementById('gate'); g.hidden = true; g.innerHTML = '';
  document.body.classList.remove('locked');
  render();
  if (me.role !== 'driver') setTimeout(() => C.publishStatements(), 2500);
  /* eslint-enable no-undef */
})();
