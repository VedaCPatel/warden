// Regression test for D-179: the popup's ID Attach / Fill must reach the top
// frame only, never every frame of the tab (third-party iframes included).
//
// Runs the real background.js in a vm context with stubbed chrome / vault globals.
//
//   node Warden/background-frames.test.js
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

let fresh = true, bytesCalls = 0;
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
        args[args.length - 1]({ ok: true, filled: 1 });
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
  autofillValues: () => ({ number: '123' }),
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

const send = (msg, sender) => new Promise((resolve) => {
  listeners['chrome.runtime.onMessage'](msg, sender, resolve);
});

(async () => {
  console.log('popup / page targeting');

  tabSends.length = 0;
  await send({ action: 'wardenAttachIdFile', id: 'dl', tabId: 7 }, {});
  ok('popup attach: sent to tab 7', tabSends.length === 1 && tabSends[0][0] === 7);
  ok('popup attach: frame 0 only', tabSends[0] && tabSends[0][2].frameId === 0);

  tabSends.length = 0;
  await send({ action: 'wardenFillIdDoc', id: 'dl', tabId: 7 }, {});
  ok('popup fill: sent to tab 7', tabSends.length === 1 && tabSends[0][0] === 7);
  ok('popup fill: frame 0 only', tabSends[0] && tabSends[0][2].frameId === 0);

  tabSends.length = 0;
  await send({ action: 'wardenAttachIdFile', id: 'dl' }, { tab: { id: 1 }, frameId: 3 });
  ok('page attach from iframe: targets that frame', tabSends[0] && tabSends[0][2].frameId === 3);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
