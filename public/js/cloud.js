/* MG Fleet Cloud — shared client: sign-in session, Supabase calls, desktop-API bridge.
 * Loaded before the app. Defines window.MGCloud and (on the staff app) window.mgDesktop,
 * so the existing app saves to the cloud instead of the Windows database. */
(function () {
  'use strict';
  const CFG = {
    url: 'https://clmvcjkhorloskgtjzet.supabase.co',
    key: 'sb_publishable_hNzb8Ae-rElqiZxlBcf7GQ_FKM3Hgtq',
  };
  const SKEY = 'mgCloudSession';
  const now = () => Math.floor(Date.now() / 1000);

  // ---------------- session ----------------
  function getSession() {
    try { return JSON.parse(localStorage.getItem(SKEY)); } catch { return null; }
  }
  function jwtClaims(t) {
    try { return JSON.parse(atob(String(t).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch { return {}; }
  }
  function setSession(s) {
    if (!s) return localStorage.removeItem(SKEY);
    const prev = getSession() || {};
    const claims = jwtClaims(s.access_token);
    localStorage.setItem(SKEY, JSON.stringify({
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_at: Number(s.expires_at) || now() + Number(s.expires_in || 3600),
      email: (s.user && s.user.email) || s.email || claims.email || prev.email || '',
      user_id: (s.user && s.user.id) || claims.sub || prev.user_id || '',
      verified_at: Date.now(), // last time the server confirmed this sign-in
    }));
  }
  const OFFLINE_DAYS = 30;
  function offlineAllowed() {
    const s = getSession();
    return !!s && Date.now() - (s.verified_at || 0) < OFFLINE_DAYS * 86400000;
  }
  function offlineError(e) { const x = Error('مفيش اتصال بالإنترنت'); x.offline = true; x.cause = e; return x; }
  function logout(message, force) {
    if (!force && window.MGCloud && MGCloud.pendingCount && MGCloud.pendingCount() > 0 &&
        !confirm('فيه حركات لسه ما اترفعتش على السيرفر. لو خرجت هتفضل محفوظة على الجهاز ده وهتترفع لما تدخل تاني. تخرج؟')) return;
    const s = getSession();
    setSession(null);
    if (s) {
      try {
        fetch(CFG.url + '/auth/v1/logout', { method: 'POST', keepalive: true,
          headers: { apikey: CFG.key, Authorization: 'Bearer ' + s.access_token } }).catch(() => {});
      } catch {}
    }
    location.replace('/login' + (message ? '#msg=' + encodeURIComponent(message) : ''));
  }

  // ---------------- HTTP ----------------
  function headers(token, extra) {
    return Object.assign({ apikey: CFG.key, 'Content-Type': 'application/json',
      Authorization: 'Bearer ' + (token || CFG.key) }, extra || {});
  }
  function errorText(status, text) {
    try {
      const j = JSON.parse(text);
      return j.message || j.msg || j.error_description || j.error || ('HTTP ' + status);
    } catch { return text || ('HTTP ' + status); }
  }
  // synchronous request: the app's save path is synchronous (it was IPC sendSync on Windows)
  function requestSync(method, path, body, extraHeaders) {
    const token = ensureTokenSync();
    const x = new XMLHttpRequest();
    x.open(method, CFG.url + path, false);
    const h = headers(token, extraHeaders);
    for (const k in h) x.setRequestHeader(k, h[k]);
    try { x.send(body === undefined ? null : JSON.stringify(body)); } catch (e) { throw offlineError(e); }
    if (x.status === 0) throw offlineError();
    if (x.status === 401) { logout('انتهت الجلسة؛ سجّل الدخول مرة أخرى', true); throw Error('انتهت الجلسة'); }
    if (x.status < 200 || x.status >= 300) throw Error(errorText(x.status, x.responseText));
    return x.responseText ? JSON.parse(x.responseText) : null;
  }
  async function request(method, path, body, extraHeaders) {
    const token = await ensureToken();
    let r;
    try {
      r = await fetch(CFG.url + path, { method, headers: headers(token, extraHeaders),
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30000) });
    } catch (e) { throw offlineError(e); }
    const text = await r.text();
    if (r.status === 401) { logout('انتهت الجلسة؛ سجّل الدخول مرة أخرى', true); throw Error('انتهت الجلسة'); }
    if (!r.ok) throw Error(errorText(r.status, text));
    return text ? JSON.parse(text) : null;
  }

  // ---------------- auth ----------------
  function refreshBody(s) { return JSON.stringify({ refresh_token: s.refresh_token }); }
  function ensureTokenSync() {
    const s = getSession();
    if (!s) { logout(null, true); throw Error('سجّل الدخول'); }
    if (s.expires_at - now() > 90) return s.access_token;
    const x = new XMLHttpRequest();
    x.open('POST', CFG.url + '/auth/v1/token?grant_type=refresh_token', false);
    x.setRequestHeader('apikey', CFG.key);
    x.setRequestHeader('Content-Type', 'application/json');
    try { x.send(refreshBody(s)); } catch (e) { if (offlineAllowed()) return s.access_token; throw offlineError(e); }
    if (x.status === 0) { if (offlineAllowed()) return s.access_token; throw offlineError(); }
    if (x.status !== 200) { logout('انتهت الجلسة؛ سجّل الدخول مرة أخرى', true); throw Error('انتهت الجلسة'); }
    setSession(JSON.parse(x.responseText));
    return getSession().access_token;
  }
  let refreshing = null;
  async function ensureToken() {
    const s = getSession();
    if (!s) { logout(null, true); throw Error('سجّل الدخول'); }
    if (s.expires_at - now() > 90) return s.access_token;
    refreshing = refreshing || fetch(CFG.url + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST', headers: { apikey: CFG.key, 'Content-Type': 'application/json' }, body: refreshBody(s),
      signal: AbortSignal.timeout(15000),
    }).then(async r => {
      if (!r.ok) { logout('انتهت الجلسة؛ سجّل الدخول مرة أخرى', true); throw Error('انتهت الجلسة'); }
      setSession(await r.json());
    }, e => { throw offlineError(e); }).finally(() => { refreshing = null; });
    try { await refreshing; } catch (e) { if (e.offline && offlineAllowed()) return s.access_token; throw e; }
    return getSession().access_token;
  }
  async function signIn(email, password) {
    const r = await fetch(CFG.url + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { apikey: CFG.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase(), password }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      if (/invalid/i.test(j.error_description || j.msg || '')) throw Error('الإيميل أو كلمة المرور غير صحيحة');
      throw Error(j.error_description || j.msg || 'تعذر تسجيل الدخول');
    }
    setSession(j);
  }
  async function sendReset(email) {
    const r = await fetch(CFG.url + '/auth/v1/recover?redirect_to=' + encodeURIComponent(location.origin + '/login'), {
      method: 'POST', headers: { apikey: CFG.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim().toLowerCase() }),
    });
    if (!r.ok) throw Error(errorText(r.status, await r.text()));
  }
  async function setPassword(password) {
    await request('PUT', '/auth/v1/user', { password });
  }
  // keep the token fresh while a page is open
  setInterval(() => { if (getSession()) ensureToken().catch(() => {}); }, 4 * 60 * 1000);

  window.MGCloud = { CFG, token: ensureToken, offlineAllowed, getSession, setSession, logout, requestSync, request, signIn, sendReset, setPassword,
    rpc: (name, args) => request('POST', '/rest/v1/rpc/' + name, args || {}),
    rpcSync: (name, args) => requestSync('POST', '/rest/v1/rpc/' + name, args || {}) };
})();
