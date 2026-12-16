// Regression test for D-68: Keychain/Links cloud helpers used buckets
// ('keychain'/'links') the files worker doesn't have, so every upload 404ed.
// They must use the worker's 'warden' bucket AND encrypt client-side, because
// the worker only stores ciphertext under a random key.

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

let pass = 0, fail = 0;
const ok = (n, c, e) => {
  if (c) { pass++; console.log('  ok   ' + n); }
  else { fail++; console.log('  FAIL ' + n + (e !== undefined ? '  -> ' + String(e).slice(0, 300) : '')); }
};

(async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'warden.html'), 'utf8');
  const m = src.match(/const KC_CLOUD_BASE[\s\S]*?window\.VdkcCloud\s*=[^\n]*\n/);
  ok('KcCloud block found in warden.html', !!m);
  if (!m) process.exit(1);

  const files = (await import(pathToFileURL(path.join(__dirname, '../Warden/workers/warden-files/worker.js')).href)).default;

  const store = new Map();
  const KV = {
    async put(k, v, o) { store.set(k, { v, m: o && o.metadata }); },
    async getWithMetadata(k) { const e = store.get(k); return e ? { value: e.v, metadata: e.m } : { value: null, metadata: null }; },
    async get(k) { const e = store.get(k); return e ? e.v : null; },
    async delete(k) { store.delete(k); },
  };
  const FENV = { WARDEN: KV };
  globalThis.fetch = (u, o = {}) => files.fetch(new Request(u, o), FENV);

  const win = new Function('window', m[0] + '\nreturn window;')({ WARDEN_CONFIG: { filesWorker: 'https://f.test' } });

  const plain = 'SECRET-PASSPORT-BYTES-123';
  const file = new File([plain], 'passport.jpg', { type: 'image/jpeg' });

  let res = null;
  try { res = await win.KcCloud.upload('kf_1_abc', file); ok('KcCloud.upload resolves', !!res); }
  catch (e) { ok('KcCloud.upload resolves', false, e.message); }

  if (res) {
    ok('url targets the warden bucket', /\/warden\/f\//.test(res.url || ''), res.url);
    ok('fileKey and fileIv returned', !!res.fileKey && !!res.fileIv);

    const entries = [...store.values()];
    const raw = entries.map(e => Buffer.from(typeof e.v === 'string' ? e.v : new Uint8Array(e.v)).toString('latin1')).join('');
    ok('stored bytes do not contain plaintext', entries.length > 0 && !raw.includes('SECRET-PASSPORT'));
    const md = (entries[0] && entries[0].m) || {};
    ok('stored name is not the real filename', md.name !== 'passport.jpg', JSON.stringify(md));
    ok('stored type is application/octet-stream', md.type === 'application/octet-stream', JSON.stringify(md));

    try {
      const blob = await win.KcCloud.read(res.url, res.fileKey, res.fileIv, 'image/jpeg');
      ok('round-trip decrypts to original', (await blob.text()) === plain);
    } catch (e) { ok('round-trip decrypts to original', false, e.message); }
  }

  try { const r2 = await win.VdkcCloud.upload('kf_2_def', file); ok('VdkcCloud.upload resolves', !!r2); }
  catch (e) { ok('VdkcCloud.upload resolves', false, e.message); }

  try {
    await win.KcCloud.remove('kf_1_abc');
    const left = [...store.keys()].filter(k => k.includes('kf_1_abc'));
    ok('remove deletes the KV entry', left.length === 0, left.join(','));
  } catch (e) { ok('remove deletes the KV entry', false, e.message); }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.log('  FAIL crash -> ' + e.message); process.exit(1); });
