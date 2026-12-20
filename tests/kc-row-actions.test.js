// Regression test for D-508: Keychain row actions were inline onclick JS built
// from stored data (stored XSS), and the modal colour dot went through innerHTML.
const fs = require('fs');
const path = require('path');

let fail = 0;
const ok = (n, c, e) => {
  if (c) console.log('  ok   ' + n);
  else { fail++; console.log('  FAIL ' + n + (e !== undefined ? '  -> ' + String(e).slice(0, 300) : '')); }
};

const src = fs.readFileSync(path.join(__dirname, '..', 'warden.html'), 'utf8').replace(/\r\n/g, '\n');
const grab = (re, name) => { const m = src.match(re); ok(name + ' found', !!m); if (!m) process.exit(1); return m[0]; };

const escSrc = grab(/function esc\([^\n]*/, 'esc');
const riSrc = grab(/function renderItem\([\s\S]*?\n\}\n/, 'renderItem');
const kiaSrc = src.match(/function kcItemAction\([\s\S]*?\n\}/);
const kdaSrc = src.match(/function kcDocAction\([\s\S]*?\n\}/);
const scSrc = src.match(/function kcSafeColor[^\n]*/);
const cdSrc = grab(/const CD=\[[^\n]*/, 'palette');
const pzSrc = grab(/window\._KC_PALETTE=[^\n]*\nwindow\._pastelize=function[\s\S]*?\n\};/, '_pastelize');

const win = {};
new Function('window', pzSrc)(win);
const CD = new Function(cdSrc + '\nreturn CD;')();

// 1. renderItem emits no inline JS
const evil = "https://a.com/?q=');alert(document.domain);//";
const items = [
  { type: 'link', name: 'L', url: evil },
  { type: 'email', value: "a'b@x.com" },
  { type: 'phone', value: '123' },
  { type: 'username', label: 'u', value: "x');alert(1);//" },
  { type: 'doc', fileName: "a'b", storageUrl: 'x" onmouseover="alert(1)', fileData: "');alert(1);//" },
];
const render = new Function('COPY_SVG', 'KCI', 'KC_TYPE_IC', 'window',
  escSrc + '\n' + riSrc + '\nreturn renderItem;')('', { download: '' }, { email: '', phone: '', user: '' }, {});
const html = items.map((it, i) => render(it, i, 0)).join('');
ok('no onclick= in rendered rows', !/onclick=/i.test(html));
ok('data-act="visit"', html.includes('data-act="visit"'));
ok('data-act="copy"', html.includes('data-act="copy"'));
ok('data-act="view"', html.includes('data-act="view"'));
ok('malicious attribute not injected', !/onmouseover="alert/.test(html));

// 2. kcItemAction passes the exact stored string
ok('kcItemAction found', !!kiaSrc && !!kdaSrc);
if (kiaSrc && kdaSrc) {
  const calls = [];
  const w = { kcVisit: u => calls.push(['visit', u]), kcCopy: v => calls.push(['copy', v]) };
  const mk = conns => new Function('conns', 'window', 'document',
    kiaSrc[0] + '\n' + kdaSrc[0] + '\nreturn {kcItemAction,kcDocAction};')(conns, w, {});
  const btn = act => ({ dataset: { act }, closest: () => ({ dataset: { ci: '0', ii: '0' } }) });
  mk([{ items: [{ type: 'link', url: evil }] }]).kcItemAction(btn('visit'));
  ok('visit gets exact URL', calls[0] && calls[0][0] === 'visit' && calls[0][1] === evil, JSON.stringify(calls));
  const apos = "https://x.com/?q=it's";
  mk([{ items: [{ type: 'link', url: apos }] }]).kcItemAction(btn('copy'));
  ok('copy gets exact URL with apostrophe', calls[1] && calls[1][1] === apos, JSON.stringify(calls));

  // 3. kcDocAction scheme check
  const run = url => {
    const made = [];
    const a = { click() {} };
    const doc = { createElement: () => { made.push(a); return a; }, body: { appendChild() {}, removeChild() {} } };
    new Function('window', 'document', kdaSrc[0] + '\nreturn kcDocAction;')({}, doc)({ storageUrl: url }, false);
    return { made, a };
  };
  ok('javascript: storageUrl creates no link', run('javascript:alert(1)').made.length === 0);
  const r = run('https://f.test/x');
  ok('https storageUrl opens link', r.made.length === 1 && r.a.href === 'https://f.test/x', r.a.href);
}

// 4. kcSafeColor
ok('kcSafeColor found', !!scSrc);
if (scSrc) {
  const sc = new Function('window', 'pal', 'defC', scSrc[0] + '\nreturn kcSafeColor;')(win, () => CD, () => CD[0]);
  ok('hostile colour -> palette entry', CD.includes(sc('"><img src=x onerror=alert(1)>')));
  ok('palette colour unchanged', sc('#a3c8ec') === '#a3c8ec');
  ok('legacy hex -> palette entry', CD.includes(sc('#FF0000')));
}

// 5. modal openers never put kcModalColor into innerHTML
for (const n of ['kcOpenAdd', 'kcOpenEdit']) {
  const m = src.match(new RegExp('window\\.' + n + '=function[\\s\\S]*?\\n\\};'));
  ok(n + ' found', !!m);
  if (m) ok(n + ' has no innerHTML with kcModalColor', !/innerHTML[^;]*kcModalColor/.test(m[0]));
}

process.exit(fail ? 1 : 0);
