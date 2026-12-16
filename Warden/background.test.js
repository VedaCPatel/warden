// Regression test for D-70: attaching the scan of a sensitive ID document (an
// SSN card) needs the same fresh credential check as filling its number.
//
// Runs the real background.js in a vm context with stubbed chrome / vault globals.
//
//   node Warden/background.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, 'background.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (n, c) => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n)); };

const att = () => ({ key: 'k', name: 'scan.png', mime: 'image/png', size: 3 });
const docs = {
  ssn: { docType: 'ssn_card', att: att() },
  dl: { docType: 'drivers_license', att: att() },
};

let fresh = false, bytesCalls = 0;
const listeners = {}, tabSends = [];

function stub(p) {
  return new Proxy(function () {}, {
    get(_t, k) {
      if (k === 'then') return undefined;
      if (typeof k === 'symbol') return undefined;
      if (k === 'addListener') return (fn) => { listeners[p] = fn; };
      return stub(p + '.' + k);
    },
    apply(_t, _this, args) {
      if (p === 'chrome.tabs.sendMessage') {
        tabSends.push(args);
        args[args.length - 1]({ ok: true });
        return undefined;
      }
      return Promise.resolve(undefined);
    },
  });
}

const s = {
  importScripts: () => {}, console, setTimeout, clearTimeout, setInterval, clearInterval, URL,
  fetch: async () => ({ ok: false, json: async () => ({}) }),
  btoa: (b) => Buffer.from(b, 'binary').toString('base64'),
};
s.self = s;
s.chrome = stub('chrome');
s.WardenId = {
  isSensitive: (d) => d.docType === 'ssn_card',
  allAttachments: (d) => [{ att: d.att }],
  autofillValues: () => ({}),
};
s.WardenPWCore = {
  restoreSession: async () => true,
  isUnlocked: () => true,
  idDocById: async (id) => docs[id],
  authFresh: () => fresh,
  attachmentBytes: async () => { bytesCalls++; return new Uint8Array([1, 2, 3]); },
  touchSession: async () => {},
};
vm.createContext(s);
vm.runInContext(SRC, s);

const send = (msg) => new Promise((resolve) => {
  listeners['chrome.runtime.onMessage'](msg, { tab: { id: 1 }, frameId: 0 }, resolve);
});

(async () => {
  console.log('wardenAttachIdFile freshness');

  fresh = false; bytesCalls = 0; tabSends.length = 0;
  let r = await send({ action: 'wardenAttachIdFile', id: 'ssn' });
  ok('SSN card, stale auth: refused with stale-auth', r && r.ok === false && r.error === 'stale-auth');
  ok('SSN card, stale auth: scan never decrypted', bytesCalls === 0);
  ok('SSN card, stale auth: nothing sent to the page', tabSends.length === 0);

  fresh = true; bytesCalls = 0;
  r = await send({ action: 'wardenAttachIdFile', id: 'ssn' });
  ok('SSN card, fresh auth: attached', r && r.ok === true && bytesCalls === 1);

  fresh = false;
  r = await send({ action: 'wardenAttachIdFile', id: 'dl' });
  ok('driver licence, stale auth: still attaches', r && r.ok === true);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
