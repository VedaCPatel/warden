// Regression test for D-510: the Links listener skipped every snapshot within 6s
// of a local save, dropping other devices' edits that our next save then erased.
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
const writes = [], events = [], timers = [];
const stubs = {
  doc: () => ({}),
  db: {},
  WCFG: { docs: { links: 'x' } },
  authedSnapshot: (ref, next) => { listener = next; },
  setDoc: async (ref, payload) => { writes.push(payload); },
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
const tabOrder = () => events.filter((e) => e.type === 'fb-kc-taborder');

(async () => {
  stubs.window._fbSaveKeychain(() => ({ connections: [{ id: 'a' }] }));
  await timers.pop()();
  ok('local save wrote once', writes.length === 1, writes.length);

  listener(snap({ connections: [{ id: 'a' }], savedAt: writes[0].savedAt, tabOrder: ['x'] }, true));
  ok('pending-write echo not delivered', remote().length === 0);
  ok('tabOrder still announced on echo', tabOrder().length === 1);

  listener(snap({ connections: [{ id: 'a' }], savedAt: writes[0].savedAt }));
  ok('acked echo not delivered', remote().length === 0);

  // D-510: another writer inside the old 6s window must be delivered.
  listener(snap({ connections: [{ id: 'a' }, { id: 'b' }], savedAt: writes[0].savedAt + 1 }));
  ok('remote edit inside 6s delivered once', remote().length === 1, remote().length);
  ok('remote edit carries both connections', remote()[0] && remote()[0].detail.connections.length === 2);

  ok('no time-window echo skip', !/_kcLastOwnSaveAt/.test(src));
  process.exit(fail ? 1 : 0);
})();
