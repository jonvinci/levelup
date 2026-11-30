// SINCHRONIZACIJA tarp įrenginių per tavo Firebase (Firestore) projektą.
// Visi įrenginiai su tuo pačiu slaptu kodu dalinasi vienu dokumentu levelup/{kodas}.
// Taisyklė: pasikeitė tik viena pusė – imam ją; pasikeitė abi – laimi vėliau keista.
window.LU = window.LU || {};

LU.sync = (() => {
  const S = LU.store;
  const LS = 'lu-sync';
  const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // be painių simbolių (0/o, 1/l/i)
  const KEY_LEN = 24;

  const cfg = () => LU.config.SYNC || {};
  const ready = () => !!(cfg().projectId && cfg().apiKey);

  // vietinė informacija (ne state – kad neperrašytų sinchronizacija ar importas)
  let meta = readMeta(); // { key, rev, hash, at, err }
  function readMeta() { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch (e) { return {}; } }
  function writeMeta() { try { localStorage.setItem(LS, JSON.stringify(meta)); } catch (e) { /* privatus režimas */ } }
  const enabled = () => ready() && !!meta.key;

  // ---------- kodas ----------
  function newKey() {
    const b = new Uint8Array(KEY_LEN);
    crypto.getRandomValues(b);
    return [...b].map((x) => ALPHABET[x % ALPHABET.length]).join('');
  }
  const normalize = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const pretty = (key) => (key || '').match(/.{1,4}/g).join('-').toUpperCase();

  // ---------- turinio „pirštų atspaudas" (be laiko žymų ir kitų nereikšmingų laukų) ----------
  const SKIP = new Set(['savedAt', 'lastSeen', 'activeDays', 'notifications']);
  function hash(state) {
    const s = JSON.stringify(state, (k, v) => (SKIP.has(k) ? undefined : v));
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return `${(h >>> 0).toString(36)}:${s.length}`;
  }

  // ---------- suspaudimas (kad tilptų daug metų istorijos) ----------
  async function pack(str) {
    if (typeof CompressionStream === 'undefined') return { z: false, data: str };
    const buf = new Uint8Array(await new Response(new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return { z: true, data: btoa(bin) };
  }
  async function unpack(data, z) {
    if (!z) return data;
    const bin = atob(data);
    const b = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) b[i] = bin.charCodeAt(i);
    return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  }

  // ---------- Firestore REST ----------
  const docUrl = (key) => `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(cfg().projectId)}/databases/(default)/documents/levelup/${key}?key=${encodeURIComponent(cfg().apiKey)}`;

  async function getRemote(key) {
    const r = await fetch(docUrl(key), { cache: 'no-store' });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    const f = d.fields || {};
    const str = (x) => (x && x.stringValue) || '';
    return { rev: str(f.rev), savedAt: Number(str(f.savedAt)) || 0, z: !!(f.z && f.z.booleanValue), data: str(f.data), updateTime: d.updateTime };
  }

  async function putRemote(key, state, prevUpdateTime) {
    const p = await pack(JSON.stringify(state));
    const rev = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
    // apsauga nuo lenktynių: rašom tik jei dokumentas nepasikeitė nuo mūsų skaitymo
    const pre = prevUpdateTime ? `&currentDocument.updateTime=${encodeURIComponent(prevUpdateTime)}` : '&currentDocument.exists=false';
    const r = await fetch(docUrl(key) + pre, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: {
        rev: { stringValue: rev },
        savedAt: { stringValue: String(state.savedAt || Date.now()) },
        z: { booleanValue: p.z },
        data: { stringValue: p.data },
      } }),
    });
    if (r.status === 400 || r.status === 409 || r.status === 412) { const e = new Error('conflict'); e.conflict = true; throw e; }
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return rev;
  }

  // ---------- pagrindinis ciklas ----------
  let busy = null;
  let again = false;
  let timer = null;

  async function run(attempt = 0) {
    const key = meta.key;
    try {
      const remote = await getRemote(key);
      if (meta.key !== key) return; // kol laukėm – atjungta
      const local = S.state;
      const h = hash(local);
      const localChanged = h !== meta.hash;
      const remoteChanged = !!remote && remote.rev !== meta.rev;
      if (remoteChanged && (!localChanged || remote.savedAt > (local.savedAt || 0))) {
        S.replaceState(JSON.parse(await unpack(remote.data, remote.z)));
        meta.rev = remote.rev;
        meta.hash = hash(S.state);
        LU.ui.toast('Atnaujinta iš kito įrenginio', { icon: 'refresh-cw', ms: 1800 });
      } else if (!remote || localChanged) {
        meta.rev = await putRemote(key, local, remote && remote.updateTime);
        meta.hash = h;
      }
      meta.at = new Date().toISOString();
      meta.err = null;
    } catch (e) {
      if (e.conflict && attempt < 2) return run(attempt + 1);
      meta.err = navigator.onLine === false ? 'Nėra interneto – sinchronizuos, kai atsiras.' : 'Nepavyko sinchronizuoti. Bandys vėl.';
    }
    writeMeta();
  }

  function sync() {
    if (!enabled() || !S.state || !S.state.profile) return Promise.resolve();
    if (busy) { again = true; return busy; }
    busy = run().finally(() => {
      busy = null;
      if (again) { again = false; schedule(300); }
    });
    return busy;
  }
  function schedule(ms = 1500) {
    if (!enabled()) return;
    clearTimeout(timer);
    timer = setTimeout(sync, ms);
  }

  /** Įjungia sinchronizaciją šiame įrenginyje su nauju kodu (dabartiniai duomenys tampa bendri). */
  async function create() {
    meta = { key: newKey() };
    writeMeta();
    await sync();
    if (meta.err) throw new Error(meta.err);
    return pretty(meta.key);
  }

  /** Prisijungia prie esamo kodo: šio įrenginio duomenys pakeičiami bendrais. */
  async function join(code) {
    const key = normalize(code);
    if (key.length !== KEY_LEN) throw new Error('Kodas turi būti 24 simbolių (pvz. ABCD-EFGH-…).');
    let remote;
    try { remote = await getRemote(key); } catch (e) { throw new Error('Nepavyko prisijungti. Patikrink internetą.'); }
    if (!remote) throw new Error('Tokio kodo nėra. Patikrink, ar įvedei teisingai.');
    S.replaceState(JSON.parse(await unpack(remote.data, remote.z)));
    meta = { key, rev: remote.rev, hash: hash(S.state), at: new Date().toISOString(), err: null };
    writeMeta();
  }

  function disconnect() {
    meta = {};
    writeMeta();
  }

  function status() {
    return { ready: ready(), enabled: enabled(), code: meta.key ? pretty(meta.key) : null, at: meta.at || null, err: meta.err || null, busy: !!busy };
  }

  /** Paleidžiama vieną kartą po programėlės starto. */
  function start() {
    S.subscribe(() => schedule(1500));
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
    window.addEventListener('online', () => sync());
    setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 30000);
    sync();
  }

  return { start, sync, create, join, disconnect, status, ready };
})();
