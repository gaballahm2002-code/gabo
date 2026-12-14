/* MG Fleet — shared code for the driver and owner pages (read-only, works offline from the last copy). */
(function () {
  'use strict';
  const C = window.MGCloud;
  const $ = id => document.getElementById(id);
  const h = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = n => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: 2 });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

  async function load(kind, fetcher) {
    const s = C.getSession();
    if (!s) { location.replace('/login'); return null; }
    $('logout').onclick = () => C.logout('تم تسجيل الخروج');
    const cacheKey = 'mgPortal:' + kind + ':' + (s.user_id || s.email);
    try {
      const data = await fetcher(C);
      if (!data.state.me) { C.logout('هذا الحساب غير مفعّل؛ تواصل مع الشركة', true); return null; }
      try { localStorage.setItem(cacheKey, JSON.stringify({ at: Date.now(), data })); } catch {}
      return data;
    } catch (e) {
      let cached = null; try { cached = JSON.parse(localStorage.getItem(cacheKey)); } catch {}
      if (e.offline && cached && C.offlineAllowed()) {
        $('netnote').hidden = false;
        $('netnote').textContent = '🟠 بدون إنترنت — بتشوف آخر نسخة اتحملت ' + new Date(cached.at).toLocaleString('en-GB');
        return cached.data;
      }
      $('hello').textContent = 'تعذر التحميل';
      document.querySelector('main').insertAdjacentHTML('afterbegin', '<div class="err">' + h(e.offline ? 'مفيش اتصال بالإنترنت.' : e.message) + '</div>');
      return null;
    }
  }
  function brand(ps) {
    ps = ps || {};
    $('company').textContent = ps.systemName || ps.name || 'MG Fleet';
    if (ps.systemImage && /^data:image\//.test(ps.systemImage)) { $('logo').src = ps.systemImage; $('logo').hidden = false; }
  }
  function range() {
    const pad = n => String(n).padStart(2, '0'), d = new Date();
    const iso = x => x.getFullYear() + '-' + pad(x.getMonth() + 1) + '-' + pad(x.getDate());
    $('from').value = iso(new Date(d.getFullYear(), d.getMonth(), 1)); $('to').value = iso(d);
  }
  function tabs(map) {
    const ids = Object.keys(map);
    for (const id of ids) $(id).onclick = () => ids.forEach(x => { $(x).classList.toggle('on', x === id); $(map[x]).hidden = x !== id; });
  }
  window.MGPortal = { $, h, fmt, load, brand, range, tabs };
})();
