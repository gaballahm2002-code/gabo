/* MG Fleet — local storage on this device.
 *  - IndexedDB keeps an encrypted copy of the last data from the server (opens offline).
 *  - The outbox (changes not yet on the server) lives in localStorage so a save is
 *    confirmed synchronously before the app shows success; it survives closing the tab,
 *    a crash or a power cut.
 *  Everything is separated per signed-in user. */
(function () {
  'use strict';
  const enc = new TextEncoder(), dec = new TextDecoder();

  function hashId(s) { // short stable id for per-user names (not a security boundary)
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }

  function idb(name) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  function tx(db, mode, fn) {
    return new Promise((resolve, reject) => {
      const t = db.transaction('kv', mode), s = t.objectStore('kv');
      let out; const req = fn(s);
      if (req) req.onsuccess = () => { out = req.result; };
      t.oncomplete = () => resolve(out);
      t.onerror = t.onabort = () => reject(t.error || Error('IndexedDB error'));
    });
  }

  function create(userKey) {
    const ns = 'mgfleet-' + hashId(userKey);
    const OUTBOX = ns + ':outbox';
    let dbp = null, keyp = null;
    const open = () => (dbp = dbp || idb(ns));

    // AES-GCM key generated on this device and stored non-extractable
    async function key() {
      if (!keyp) keyp = (async () => {
        const db = await open();
        let k = await tx(db, 'readonly', s => s.get('cryptoKey'));
        if (!k) {
          k = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
          await tx(db, 'readwrite', s => s.put(k, 'cryptoKey'));
        }
        return k;
      })();
      return keyp;
    }

    async function saveSnapshot(obj) {
      const k = await key(), iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(JSON.stringify(obj)));
      const db = await open();
      await tx(db, 'readwrite', s => s.put({ iv, data, at: Date.now() }, 'snapshot'));
    }
    async function loadSnapshot() {
      const db = await open();
      const row = await tx(db, 'readonly', s => s.get('snapshot'));
      if (!row) return null;
      const k = await key();
      const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, k, row.data);
      return JSON.parse(dec.decode(plain));
    }
    async function clearSnapshot() {
      const db = await open();
      await tx(db, 'readwrite', s => s.delete('snapshot'));
    }

    // ---- outbox (synchronous, verified) ----
    function readOutbox() {
      try {
        const o = JSON.parse(localStorage.getItem(OUTBOX) || 'null');
        if (o && typeof o === 'object' && o.ops) return o;
      } catch {}
      return { ops: {}, settings: null, inflight: null, conflicts: [] };
    }
    function writeOutbox(o) {
      const text = JSON.stringify(o);
      try { localStorage.setItem(OUTBOX, text); }
      catch (e) { throw Error('مساحة التخزين على الجهاز امتلأت؛ اتصل بالإنترنت عشان الحركات تترفع'); }
      if (localStorage.getItem(OUTBOX) !== text) throw Error('تعذر تأكيد الحفظ على الجهاز');
    }

    return { ns, saveSnapshot, loadSnapshot, clearSnapshot, readOutbox, writeOutbox };
  }

  async function persist() {
    try { if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist(); } catch {}
    return false;
  }

  window.MGStore = { create, persist, hashId };
})();
