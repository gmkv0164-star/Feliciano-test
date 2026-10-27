'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MATRIX } = require('../server/core/permissions');

const ROOT = path.join(__dirname, '..', 'public', 'js');
function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p)); else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}
const files = walk(ROOT).map((f) => ({ rel: path.relative(path.join(__dirname, '..'), f).split(path.sep).join('/'), src: fs.readFileSync(f, 'utf8') }));

test('there are browser files to guard', () => { assert.ok(files.length > 10); });

test('no HTML-injection sinks in public/js', () => {
  const bad = files.filter((f) => /\.innerHTML\s*=|outerHTML|insertAdjacentHTML|document\.write/.test(f.src)).map((f) => f.rel);
  assert.deepEqual(bad, []);
});

test('no inline style attributes are set from content', () => {
  const bad = files.filter((f) => /setAttribute\(\s*['"]style/.test(f.src)).map((f) => f.rel);
  assert.deepEqual(bad, []);
});

// style.setProperty is allowed only in these files, and only for CSS custom properties.
const SET_PROPERTY_ALLOWED = [
  'public/js/site/render/theme.js',
  'public/js/site/render/parts.js',
  'public/js/console/site/canvas.js',
  'public/js/console/modules/siteScreens.js',
];

test('style.setProperty is limited to an allowlist of files and to custom properties', () => {
  const found = new Set();
  for (const f of files) {
    const calls = [...f.src.matchAll(/style\.setProperty\s*\(\s*([^,)]*)/g)];
    if (!calls.length) continue;
    found.add(f.rel);
    assert.ok(SET_PROPERTY_ALLOWED.includes(f.rel), `${f.rel} uses style.setProperty but is not on the allowlist`);
    for (const c of calls) {
      const arg = c[1].trim();
      // Either a literal starting with '--', or a variable that the file's themeVars() supplies (all '--' names).
      const literal = /^(['"`])--/.test(arg);
      const viaThemeVars = /^(prop|name)$/.test(arg) && /themeVars\s*\(/.test(f.src);
      assert.ok(literal || viaThemeVars, `${f.rel}: style.setProperty(${arg}) is not a custom property`);
    }
  }
  assert.ok(found.size > 0);
});

test('themeVars only ever yields custom property names', () => {
  const { themeVars } = require('../public/js/site/render/theme.js');
  const sample = themeVars({});
  for (const [name] of sample) assert.ok(name.startsWith('--'), name);
});

test('only superadmin holds site, siteRevisions and media', () => {
  for (const [role, grants] of Object.entries(MATRIX)) {
    for (const resource of ['site', 'siteRevisions', 'media']) {
      if (role === 'superadmin') assert.ok((grants[resource] || []).length > 0, `superadmin lacks ${resource}`);
      else assert.equal(grants[resource], undefined, `${role} must not hold ${resource}`);
    }
  }
});
