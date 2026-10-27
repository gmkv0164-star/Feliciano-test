'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/site/content/schema.js');
function run(S, spec, value, path = 'p') {
  const errors = {};
  const out = S.validateValue(spec, value, path, errors);
  return { out, errors };
}

test('string rejects control characters and over-length, trims', async () => {
  const S = await load();
  assert.equal(run(S, { type: 'string', max: 5 }, ' ab ').out, 'ab');
  assert.deepEqual(run(S, { type: 'string', max: 5 }, ' ab ').errors, {});
  assert.ok(run(S, { type: 'string', max: 5 }, 'abcdefg').errors.p);
  assert.ok(run(S, { type: 'string' }, 'a\u0000b').errors.p);
  assert.ok(run(S, { type: 'string' }, 'a\nb').errors.p);
  assert.ok(run(S, { type: 'text' }, 'a\u0007b').errors.p);
  assert.deepEqual(run(S, { type: 'text' }, 'a\nb').errors, {});
  assert.ok(run(S, { type: 'string', required: true }, '   ').errors.p);
  assert.ok(run(S, { type: 'string' }, 42).errors.p);
});

test('unknown object keys are rejected', async () => {
  const S = await load();
  const spec = { type: 'object', fields: { a: { type: 'string' } } };
  const { out, errors } = run(S, spec, { a: 'x', role: 'admin' });
  assert.equal(errors['p.role'], 'Unknown field.');
  assert.equal(out.role, undefined);
  assert.deepEqual(run(S, spec, { a: ' x ' }).out, { a: 'x' });
  assert.ok(run(S, spec, [1]).errors.p);
});

test('link refuses javascript:, data:, http:', async () => {
  const S = await load();
  const spec = { type: 'link' };
  for (const href of ['javascript:alert(1)', 'data:text/html,x', 'http://x.ph', 'ftp://x.ph', '//x.ph']) {
    assert.ok(run(S, spec, { kind: 'url', href }).errors['p.href'], href);
  }
  for (const href of ['https://x.ph', 'tel:+639', 'mailto:a@b.ph']) {
    assert.deepEqual(run(S, spec, { kind: 'url', href }).errors, {}, href);
  }
  assert.ok(run(S, spec, { kind: 'url', href: 'https://x.ph/' + 'a'.repeat(500) }).errors['p.href']);
  assert.deepEqual(run(S, spec, { kind: 'system', key: 'menu' }).errors, {});
  assert.ok(run(S, spec, { kind: 'system', key: 'nope' }).errors['p.key']);
  assert.deepEqual(run(S, spec, { kind: 'page', pageId: 'abcd1234' }).errors, {});
  assert.ok(run(S, spec, { kind: 'page', pageId: 'BAD' }).errors['p.pageId']);
  assert.deepEqual(run(S, spec, { kind: 'anchor', sectionId: 'abcd1234' }).errors, {});
  assert.ok(run(S, spec, { kind: 'other' }).errors['p.kind']);
  assert.equal(run(S, spec, { kind: 'system', key: 'home', extra: 1 }).errors['p.extra'], 'Unknown field.');
});

test('color accepts only #rrggbb lowercase', async () => {
  const S = await load();
  assert.deepEqual(run(S, { type: 'color' }, '#3f5b40').errors, {});
  for (const v of ['red', '#FFF', '#3F5B40', '#3f5b40;background:url(x)']) assert.ok(run(S, { type: 'color' }, v).errors.p, v);
});

test('richtext keeps markup-looking text verbatim', async () => {
  const S = await load();
  const doc = [{ type: 'p', children: [{ text: '<img src=x onerror=alert(1)>' }] }];
  const { out, errors } = run(S, { type: 'richtext' }, doc);
  assert.deepEqual(errors, {});
  assert.deepEqual(out, doc);
  assert.ok(Object.keys(run(S, { type: 'richtext' }, [{ type: 'script', children: [{ text: 'x' }] }]).errors).length);
  const list = [{ type: 'ul', children: [[{ text: 'a', bold: true }], [{ text: 'b', link: { kind: 'url', href: 'https://x.ph' } }]] }];
  assert.deepEqual(run(S, { type: 'richtext' }, list).errors, {});
  const bad = [{ type: 'p', children: [{ text: 'x', link: { kind: 'url', href: 'javascript:alert(1)' } }] }];
  assert.ok(Object.keys(run(S, { type: 'richtext' }, bad).errors).length);
  assert.ok(Object.keys(run(S, { type: 'richtext' }, [{ type: 'p', children: [{ text: 'x', style: 'a' }] }]).errors).length);
  const big = [{ type: 'p', children: [{ text: 'a'.repeat(S.LIMITS.richtext + 1) }] }];
  assert.ok(Object.keys(run(S, { type: 'richtext' }, big).errors).length);
});

test('list enforces maxItems and validates each item with indexed paths', async () => {
  const S = await load();
  const spec = { type: 'list', maxItems: 3, of: { type: 'object', fields: { title: { type: 'string', required: true } } } };
  const items = [{ title: 'a' }, { title: 'b' }, { title: 'c' }, { title: '' }];
  assert.ok(run(S, spec, items).errors.p);
  const r2 = run(S, { ...spec, maxItems: 10 }, items);
  assert.ok(r2.errors['p.3.title']);
  assert.ok(run(S, { type: 'list', of: { type: 'int' } }, Array(S.LIMITS.listItems + 1).fill(1)).errors.p);
});

test('a mediaId above the INT range is refused, so it never reaches SQL Server', async () => {
  const S = await load();
  const spec = { type: 'media' };
  assert.deepEqual(run(S, spec, { mediaId: 2147483647 }).errors, {});
  assert.ok(run(S, spec, { mediaId: 2147483648 }).errors['p.mediaId']);
  assert.ok(run(S, spec, { mediaId: Number.MAX_SAFE_INTEGER }).errors['p.mediaId']);
});

test('media accepts mediaId or /assets path, rejects others', async () => {
  const S = await load();
  const spec = { type: 'media' };
  assert.deepEqual(run(S, spec, { mediaId: 3, alt: 'x' }).errors, {});
  assert.deepEqual(run(S, spec, { asset: '/assets/img/a.png' }).errors, {});
  assert.ok(run(S, spec, { mediaId: 0 }).errors['p.mediaId']);
  assert.ok(run(S, spec, { asset: '/etc/passwd' }).errors['p.asset']);
  assert.ok(run(S, spec, { mediaId: 1, alt: 'a'.repeat(301) }).errors['p.alt']);
  assert.ok(run(S, spec, { mediaId: 1, asset: '/assets/a.png' }).errors.p);
  assert.equal(run(S, spec, null).out, null);
  assert.ok(run(S, { type: 'media', required: true }, null).errors.p);
});

test('scalars: int, bool, enum, required and default', async () => {
  const S = await load();
  assert.equal(run(S, { type: 'int', min: 1, max: 5 }, '3').out, 3);
  assert.ok(run(S, { type: 'int', min: 1 }, 0).errors.p);
  assert.ok(run(S, { type: 'int' }, 1.5).errors.p);
  assert.ok(run(S, { type: 'bool' }, 'true').errors.p);
  assert.ok(run(S, { type: 'enum', values: ['a'] }, 'b').errors.p);
  assert.equal(run(S, { type: 'enum', values: ['a'] }, 'a').out, 'a');
  assert.ok(run(S, { type: 'string', required: true }, undefined).errors.p);
  assert.equal(run(S, { type: 'string', default: 'hi' }, undefined).out, 'hi');
  assert.ok(run(S, { type: 'string', pattern: /^a+$/ }, 'b').errors.p);
  assert.ok(run(S, { type: 'weird' }, 'b').errors.p);
});

test('never throws on hostile input', async () => {
  const S = await load();
  const spec = { type: 'object', fields: { l: { type: 'link' }, r: { type: 'richtext' }, m: { type: 'media' }, x: { type: 'list', of: { type: 'string' } } } };
  for (const v of [null, undefined, 5, 'x', [], { l: 5, r: 5, m: 5, x: 5 }, { l: null, r: [null], m: [], x: [null] }]) {
    assert.doesNotThrow(() => run(S, spec, v));
  }
});

test('newId matches ID_RE with no duplicates; constants exported', async () => {
  const S = await load();
  const seen = new Set();
  for (let i = 0; i < 100; i++) {
    const id = S.newId();
    assert.match(id, S.ID_RE);
    seen.add(id);
  }
  assert.equal(seen.size, 100);
  assert.match('a-b-c', S.SLUG_RE);
  assert.doesNotMatch('A_b', S.SLUG_RE);
  assert.match('#3f5b40', S.COLOR_RE);
  assert.equal(S.LIMITS.listItems, 24);
  assert.equal(S.LIMITS.string, 4000);
  assert.deepEqual(S.SYSTEM_LINK_KEYS, ['home', 'menu', 'weekly', 'login', 'register', 'orders', 'account', 'cart']);
});
