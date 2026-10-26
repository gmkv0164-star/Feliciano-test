'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/console/site/diffView.js');
const content = () => import('../public/js/site/content/index.js');

test('diffGroups: an empty diff has no groups', async () => {
  const { diffGroups } = await load();
  const { defaultSite, siteDiff } = await content();
  const doc = defaultSite();
  assert.deepEqual(diffGroups(siteDiff(doc, doc)), []);
  assert.deepEqual(diffGroups(null), []);
});

test('diffGroups: a changed hero heading is named with its field label', async () => {
  const { diffGroups } = await load();
  const { defaultSite, siteDiff } = await content();
  const a = defaultSite();
  const b = JSON.parse(JSON.stringify(a));
  const home = b.pages.find((p) => p.systemKey === 'home');
  home.sections.find((s) => s.type === 'hero').settings.headingLine1 = 'New';
  const groups = diffGroups(siteDiff(a, b));
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, 'Pages');
  assert.equal(groups[0].items[0].text, `Changed page “${home.title}”`);
  assert.deepEqual(groups[0].items[0].items, ['Changed Hero (Heading line 1)']);
});

test('diffGroups: pages, sections, settings, theme, navigation, wording and checkout', async () => {
  const { diffGroups } = await load();
  const diff = {
    isEmpty: false,
    pages: {
      added: [{ id: 'aaaaaaaa', title: 'About' }],
      removed: [{ id: 'bbbbbbbb', title: '' }],
      changed: [{ id: 'cccccccc', title: 'Home', meta: ['slug', 'seo'], sections: {
        added: [{ id: 'd', type: 'faq' }], removed: [{ id: 'e', type: 'banner' }], moved: [{ id: 'f', type: 'hero' }],
        changed: [{ id: 'f', type: 'hero', fields: ['lead', 'style', 'hidden'] }],
      } }],
    },
    settings: ['homepageId'], theme: ['font', 'colors.primary'], navigation: true, copy: ['menu.title'], checkout: true,
  };
  const g = diffGroups(diff);
  assert.deepEqual(g.map((x) => x.title), ['Pages', 'Site settings', 'Theme', 'Navigation', 'Wording', 'Checkout']);
  assert.deepEqual(g[0].items.map((x) => x.text), ['Added page “About”', 'Removed page “Untitled”', 'Changed page “Home”']);
  assert.deepEqual(g[0].items[2].items, ['Added Questions and answers', 'Removed Banner', 'Moved Hero', 'Changed Hero (Lead paragraph, Style, Shown or hidden)', 'Page details (Address, Search listing)']);
  assert.deepEqual(g[1].items, [{ text: 'Homepage id' }]);
  assert.deepEqual(g[2].items, [{ text: 'Font' }, { text: 'Colour: primary' }]);
  assert.deepEqual(g[4].items, [{ text: 'Menu page title' }]);
});
