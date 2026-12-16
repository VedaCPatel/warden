// Regression test for D-65: page script must not be able to open the autofill
// dropdown for a field the user cannot see, reach into it, or click an item.
//
// Runs the real content.js in a fresh vm context per scenario against a tiny
// hand-made DOM shim (the repo has no jsdom / node_modules).
//
//   node Warden/content.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, 'content.js'), 'utf8');

let pass = 0, fail = 0;
const ok = (n, c) => { c ? (pass++, console.log('  ✓', n)) : (fail++, console.log('  ✗ FAIL:', n)); };
const tick = () => new Promise((r) => setImmediate(r));

function load() {
  const sent = [], handlers = {}, shadowModes = [];
  const env = { box: null };

  function makeEl() {
    const el = {
      style: {}, children: [], className: '', id: '',
      addEventListener() {},
      getAttribute() { return null; },
      appendChild(c) { el.children.push(c); return c; },
      attachShadow({ mode }) {
        shadowModes.push(mode);
        const root = {
          nodes: [],
          appendChild(c) { root.nodes.push(c); return c; },
          getElementById(id) { return root.nodes.filter((n) => n.id === id)[0] || null; },
        };
        el.__root = root; // test-only handle: a closed root is unreachable from a page
        el.shadowRoot = mode === 'open' ? root : null;
        return root;
      },
    };
    // The list container: parses the rendered items out of innerHTML.
    let html = '';
    Object.defineProperty(el, 'innerHTML', {
      get() { return html; },
      set(v) {
        html = v;
        el.items = [];
        const re = /class="v-item" data-i="(\d+)"/g;
        let m;
        while ((m = re.exec(v))) {
          const i = m[1];
          const item = { style: {}, getAttribute: (a) => (a === 'data-i' ? i : null), click: null, addEventListener: (t, fn) => { if (t === 'click') item.click = fn; } };
          el.items.push(item);
        }
      },
    });
    el.items = [];
    el.querySelectorAll = () => el.items;
    el.replaceChildren = () => { el.items = []; };
    return el;
  }

  const s = {
    location: { hostname: 'shop.example' },
    scrollX: 0, scrollY: 0, setTimeout, clearTimeout,
    console,
  };
  s.window = s.self = s.top = s;
  s.addEventListener = () => {};
  s.WardenCardFill = { isCardField: (e) => e.ac === 'cc-number', classify: () => 'cc-number' };
  s.chrome = {
    runtime: {
      lastError: undefined,
      onMessage: { addListener() {} },
      sendMessage(msg, cb) {
        sent.push(msg);
        if (msg.action === 'wardenGetCards') cb({ unlocked: true, cvvFresh: true, cards: [{ id: 'c1', title: 'Visa', masked: '•••• 4242', hasNumber: true }] });
        else if (msg.action === 'wardenFillCard') cb({ ok: true });
        else cb(undefined);
      },
    },
  };
  s.document = {
    activeElement: null,
    addEventListener(t, fn) { handlers[t] = fn; },
    createElement: makeEl,
    documentElement: { appendChild(el) { env.box = el; return el; } },
  };
  vm.createContext(s);
  vm.runInContext(SRC, s);

  const field = (rect) => ({
    tagName: 'INPUT', type: 'text', ac: 'cc-number', disabled: false, readOnly: false, isConnected: true,
    getBoundingClientRect: () => rect,
  });
  const focus = async (f) => {
    s.document.activeElement = f;
    handlers.focusin({ target: f, composedPath: () => [f] });
    await tick(); await tick();
  };
  return { s, env, sent, shadowModes, field, focus, handlers };
}

const VISIBLE = { left: 10, top: 10, right: 210, bottom: 30, width: 200, height: 20 };
const OFFSCREEN = { left: -9999, top: 10, right: -9799, bottom: 30, width: 200, height: 20 };
const ZERO = { left: 10, top: 10, right: 10, bottom: 10, width: 0, height: 0 };
const asked = (t) => t.sent.some((m) => m.action === 'wardenGetCards');

(async () => {
  // Visible field: dropdown opens, trusted click fills, scripted click does not.
  {
    const t = load();
    await t.focus(t.field(VISIBLE));
    ok('shadow root is closed', t.shadowModes.length === 1 && t.shadowModes[0] === 'closed');
    ok('visible field opens the dropdown', t.env.box && t.env.box.style.display === 'block');
    // reach the items through the wrapper the script created inside the shadow root
    const items = findItems(t);
    ok('dropdown shows one item', items.length === 1);
    items[0].click({ isTrusted: false });
    await tick();
    ok('scripted click sends no wardenFillCard', !t.sent.some((m) => m.action === 'wardenFillCard'));
    items[0].click({ isTrusted: true });
    await tick();
    ok('trusted click sends wardenFillCard for c1', t.sent.some((m) => m.action === 'wardenFillCard' && m.id === 'c1'));
  }

  for (const [name, rect] of [['off-screen', OFFSCREEN], ['zero-size', ZERO]]) {
    const t = load();
    await t.focus(t.field(rect));
    ok(name + ' field sends no wardenGetCards', !asked(t));
    ok(name + ' field does not show the dropdown', !t.env.box || t.env.box.style.display !== 'block');
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();

function findItems(t) {
  return t.env.box.__root ? t.env.box.__root.getElementById('wrap').items : [];
}
