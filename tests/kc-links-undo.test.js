// Regression test for D-537: the Links listener kept the signature from before our
// own save, so another device undoing that save was dropped as "no change".
const fs = require('fs');
const path = require('path');

let fail = 0;
const ok = (n, c, e) => {
  if (c) console.log('  ok   ' + n);
  else { fail++; console.log('  FAIL ' + n + (e !== undefined ? '  -> ' + String(e).slice(0, 300) : '')); }
};

const src = fs.readFileSync(path.join(__dirname, '..', 'warden.html'), 'utf8').replace(/\r\n/g, '\n');
const m = src.match(/const kcDocRef = doc\(db, WCFG\.docs\.links\);[\s\S]*?window\._fbSaveKeychain = [\s\S]*?\n  \};\n/);
ok('links block found', !!m);
if (!m) process.exit(1);

let listener = null;
let rejectSave = false;
const writes = [], events = [], timers = [];
const stubs = {
  doc: () => ({}),
  db: {},
  WCFG: { docs: { links: 'x' } },
  authedSnapshot: (ref, next) => { listener = next; },
  setDoc: async (ref, payload) => { writes.push(payload); if (rejectSave) throw new Error('denied'); },
  console: { log() {}, warn() {}, error() {} },
  clean: (x) => x,
  _whenAuthed: async () => {},
  freshGet: async () => null,
  window: { dispatchEvent: (e) => events.push(e) },
  CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o && o.detail; } },
  setTimeout: (fn) => (timers.push(fn), timers.length),
  clearTimeout: () => {},
};
const names = Object.keys(stubs);
new Function(...names, m[0])(...names.map((k) => stubs[k]));

const snap = (d, pending) => ({
  exists: () => true,
  data: () => d,
  metadata: { hasPendingWrites: !!pending, fromCache: false },
});
const remote = () => events.filter((e) => e.type === 'fb-kc-remote-update');

const X = [{ id: 'a' }], Y = [{ id: 'a' }, { id: 'b' }];

(async () => {
  listener(snap({ connections: X, savedAt: 1 }));
  ok('initial remote state delivered', remote().length === 1, remote().length);

  // Rejected save: Firestore rolls back to X, which must not replace the local edit.
  rejectSave = true;
  stubs.window._fbSaveKeychain(() => ({ connections: Y }));
  await timers.pop()();
  listener(snap({ connections: X, savedAt: 1 }));
  ok('rollback of a rejected save not delivered', remote().length === 1, remote().length);

  // Successful save, then its echoes.
  rejectSave = false;
  stubs.window._fbSaveKeychain(() => ({ connections: Y }));
  const saving = timers.pop()();
  const at = writes[1].savedAt;
  listener(snap({ connections: Y, savedAt: at }, true));
  await saving;
  listener(snap({ connections: Y, savedAt: at }));
  ok('own echoes not delivered', remote().length === 1, remote().length);

  // D-537: another device undoes the save, back to X.
  listener(snap({ connections: X, savedAt: at + 1 }));
  ok('remote undo delivered', remote().length === 2, remote().length);
  ok('remote undo carries the old list', remote()[1] && remote()[1].detail.connections.length === 1);

  // Unchanged connections (e.g. a tab drag elsewhere) still don't repaint.
  listener(snap({ connections: X, savedAt: at + 1, tabOrder: ['x'] }));
  ok('unchanged connections not redelivered', remote().length === 2, remote().length);

  // D-627: a save succeeds, then the next one is rejected. The rollback to the
  // first save must not replace the local edit.
  let now = at + 1000;
  Date.now = () => ++now;
  const Z = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  stubs.window._fbSaveKeychain(() => ({ connections: Y }));
  await timers.pop()();
  const acked = writes[writes.length - 1].savedAt;
  listener(snap({ connections: Y, savedAt: acked }));
  rejectSave = true;
  stubs.window._fbSaveKeychain(() => ({ connections: Z }));
  await timers.pop()();
  ok('rejected save used a later savedAt', writes[writes.length - 1].savedAt > acked);
  listener(snap({ connections: Y, savedAt: acked }));
  ok('rollback to our last acked save not delivered', remote().length === 2, remote().length);

  // Another device's change is still delivered afterwards.
  listener(snap({ connections: X, savedAt: now + 1000 }));
  ok('remote edit after a rejected save delivered', remote().length === 3, remote().length);
  process.exit(fail ? 1 : 0);
})();
