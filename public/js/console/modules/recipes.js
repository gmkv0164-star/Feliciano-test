import { h, mount, money, num } from '../../core/dom.js';
import { get, post, put, del } from '../../core/api.js';
import { openDialog, confirmDialog, dataTable, badge, toast, toastError, empty, buildForm } from '../../core/ui.js';
import { listView, formDialog, picker, row2, section, tabs } from '../common.js';

export default {
  id: 'recipes', title: 'Recipes & costing', requires: ['recipes', 'view'],
  async render(ctx) {
    const { can } = ctx;
    const costing = async () => {
      const { rows } = await get('/api/m/recipes/costing');
      if (!rows.length) return empty('No recipes yet. Add a recipe to see cost, profit and margin per item.');
      return dataTable({ caption: 'Costing per sellable option', rows, columns: [{ key: 'ProductName', label: 'Product' }, { key: 'Label', label: 'Option' }, { label: 'Price', num: true, render: (r) => money(r.price) }, { label: 'Food', num: true, render: (r) => money(r.food) }, { label: 'Packaging', num: true, render: (r) => money(r.packaging) },
        { label: 'Labor', num: true, render: (r) => money(r.labor) }, { label: 'Overhead', num: true, render: (r) => money(r.overhead) }, { label: 'Total cost', num: true, render: (r) => money(r.total) }, { label: 'Per serving', num: true, render: (r) => money(r.costPerServing) },
        { label: 'Gross profit', num: true, render: (r) => money(r.grossProfit) }, { label: 'Food cost %', num: true, render: (r) => (r.foodCostPct === null ? '' : `${num(r.foodCostPct, 1)}%`) }, { label: 'Margin', num: true, render: (r) => (r.marginPct === null ? '' : badge(`${num(r.marginPct, 1)}%`, r.marginPct < 30 ? 'red' : r.marginPct < 45 ? 'amber' : 'green')) }] });
    };
    const recipes = () => {
      const l = listView({ load: async () => { const rows = await get('/api/m/recipes'); return { rows, total: rows.length, page: 1, pageSize: 1000 }; }, searchPlaceholder: null, onRow: (r) => detail(ctx, r.RecipeId, () => l.reload()), caption: 'Recipes',
        columns: [{ key: 'ProductName', label: 'Product' }, { label: 'Yield', num: true, render: (r) => `${num(r.YieldServings)} servings` }, { label: 'Lines', num: true, render: (r) => r.LineCount }, { label: 'Labor / serving', num: true, render: (r) => money(r.LaborCostPerServing) }, { label: 'Overhead / serving', num: true, render: (r) => money(r.OverheadCostPerServing) }],
        extras: can('recipes', 'create') ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => editor(ctx, null, () => l.reload()) }, 'Add recipe')] : [] });
      return l.el;
    };
    return tabs([{ label: 'Costing & margins', render: costing }, { label: 'Recipes', render: recipes }]);
  },
};

async function detail(ctx, id, reload) {
  const r = await get(`/api/m/recipes/${id}`);
  const { can } = ctx;
  openDialog({ title: `Recipe \u00B7 ${r.ProductName}`, wide: true, body: [
    row2([['Yield', `${num(r.YieldServings)} servings`], ['Labor per serving', money(r.LaborCostPerServing)], ['Overhead per serving', money(r.OverheadCostPerServing)], ['Notes', r.Notes]]),
    section('Ingredients', dataTable({ columns: [{ key: 'IngredientName', label: 'Ingredient' }, { label: 'Quantity', num: true, render: (l) => `${num(l.Quantity, 4)} ${l.BaseUnit}` }, { label: 'Applies to', render: (l) => (l.Basis === 'batch' ? 'Whole batch' : 'Each pack / tray') }], rows: r.lines })),
    h('div', { class: 'action-row' }, can('recipes', 'update') ? h('button', { class: 'btn btn-primary', type: 'button', onClick: () => editor(ctx, r, reload) }, 'Edit recipe') : null,
      can('recipes', 'delete') ? h('button', { class: 'btn btn-danger', type: 'button', onClick: async () => { if (!(await confirmDialog({ title: 'Delete this recipe?', message: 'Costing and automatic stock deduction for this product will stop. Recorded in the audit log.', confirmLabel: 'Delete', danger: true }))) return; try { await del(`/api/m/recipes/${id}`); toast('Recipe deleted'); document.querySelectorAll('dialog').forEach((d) => d.remove()); reload(); } catch (e) { toastError(e); } } }, 'Delete recipe') : null)] });
}

async function editor(ctx, existing, reload) {
  const [products, current] = await Promise.all([get('/api/m/products', { pageSize: 100 }), get('/api/m/recipes')]);
  const used = new Set(current.map((c) => c.ProductId));
  const productOpts = products.rows.filter((p) => !used.has(p.ProductId)).map((p) => ({ value: p.ProductId, label: `${p.Name} (${p.CategoryName})` }));
  const lines = existing ? existing.lines.map((l) => ({ ingredientId: l.IngredientId, quantity: l.Quantity, basis: l.Basis })) : [{ ingredientId: null, quantity: '', basis: 'batch' }];
  const host = h('div', { class: 'lines' });
  // Ingredients are searched on the server as the person types, so the list is never truncated.
  const ingredientPicker = (l) => picker({ endpoint: '/api/m/ingredients', label: (g) => `${g.Name} (${g.BaseUnit})`, value: (g) => g.IngredientId,
    query: { durable: 'false' }, ariaLabel: 'Ingredient', placeholder: 'Search ingredients…', initialValue: l.ingredientId, onChange: (v) => { l.ingredientId = v; } }).el;
  const draw = () => mount(host, lines.map((l, i) => h('div', { class: 'line-row line-row-3' },
    ingredientPicker(l),
    h('input', { type: 'number', min: 0, step: 'any', placeholder: 'Quantity', 'aria-label': 'Quantity', value: l.quantity, onInput: (e) => { l.quantity = e.target.value; } }),
    h('select', { 'aria-label': 'Applies to', onChange: (e) => { l.basis = e.target.value; } }, h('option', { value: 'batch', selected: l.basis === 'batch' }, 'Whole batch'), h('option', { value: 'unit', selected: l.basis === 'unit' }, 'Each pack / tray')),
    lines.length > 1 ? h('button', { class: 'link-btn', type: 'button', onClick: () => { lines.splice(i, 1); draw(); } }, 'Remove') : null)));
  draw();
  const impactHost = h('div', { class: 'stack-sm' });
  const fields = [...(existing ? [] : [{ name: 'productId', type: 'int', required: true }]), { name: 'yieldServings', type: 'decimal', required: true, min: 0.01 }, { name: 'laborCostPerServing', type: 'decimal', min: 0 }, { name: 'overheadCostPerServing', type: 'decimal', min: 0 }, { name: 'notes', type: 'text', max: 600, nullable: true }];
  formDialog({ title: existing ? `Edit recipe \u00B7 ${existing.ProductName}` : 'Add recipe', wide: true, fields, lookups: existing ? {} : { productId: productOpts }, values: existing ? { yieldServings: existing.YieldServings, laborCostPerServing: existing.LaborCostPerServing, overheadCostPerServing: existing.OverheadCostPerServing, notes: existing.Notes } : { laborCostPerServing: 0, overheadCostPerServing: 0 },
    labels: { productId: 'Product', yieldServings: 'Servings the batch makes', laborCostPerServing: 'Labor allocation per serving', overheadCostPerServing: 'Gas, electricity & other overhead per serving' },
    hints: { yieldServings: 'Ingredient quantities marked "Whole batch" are for this many servings.' },
    after: (form) => h('div', { class: 'panel-inline' }, h('h3', null, 'Ingredients'), h('p', { class: 'muted small' }, 'Use "Each pack / tray" for containers, lids and other packaging. Quantities are in the ingredient\u2019s base unit (g, ml or pc).'), host,
      h('div', { class: 'action-row' },
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { lines.push({ ingredientId: null, quantity: '', basis: 'batch' }); draw(); } }, 'Add ingredient'),
        // Only when editing: the preview compares against what is already saved, so there has to
        // be something saved to compare with.
        existing && ctx.can('recipes', 'update')
          ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => previewImpact(existing, form, lines, impactHost) }, 'Preview impact')
          : null),
      impactHost),
    submitLabel: 'Save recipe', onSubmit: async (v) => {
      const body = { ...v, lines: lines.map((l) => ({ ingredientId: l.ingredientId, quantity: Number(l.quantity), basis: l.basis })) };
      if (existing) await put(`/api/m/recipes/${existing.RecipeId}`, body); else await post('/api/m/recipes', body);
      toast('Recipe saved'); document.querySelectorAll('dialog').forEach((d) => { if (d.querySelector('#dlg-title')?.textContent.startsWith('Recipe')) d.remove(); }); reload();
    } });
}

/**
 * Shows what the edit on screen would do, before it is saved.
 *
 * The server does the arithmetic against live stock and the current labour rate, so this is the
 * same calculation that will run on save rather than a second copy of it in the browser.
 */
async function previewImpact(existing, form, lines, host) {
  mount(host, h('p', { class: 'muted small' }, 'Working it out\u2026'));
  let v;
  try { v = form.read(); } catch { mount(host, h('div', { class: 'alert alert-error', role: 'alert' }, 'Fix the fields above first.')); return; }
  const body = { ...v, lines: lines.map((l) => ({ ingredientId: l.ingredientId, quantity: Number(l.quantity), basis: l.basis })) };
  let d;
  try { d = await post(`/api/m/recipes/${existing.RecipeId}/impact`, body); }
  catch (e) { mount(host, h('div', { class: 'alert alert-error', role: 'alert' }, e.message)); return; }

  const delta = (n, fmt) => (Math.abs(n) < 0.005 ? h('span', { class: 'muted' }, 'no change') : h('span', null, `${n > 0 ? '+' : '\u2212'}${fmt(Math.abs(n))}`));
  const menuCell = (r) => (r.onMenuBefore && !r.onMenuAfter ? badge('Off the menu', 'red')
    : (r.makeableAfter !== null && r.makeableBefore !== null && r.makeableAfter < r.makeableBefore ? badge('Fewer available', 'amber') : badge('Available', 'green')));

  mount(host,
    h('h3', null, 'What this change would do'),
    h('p', { class: 'muted small' }, d.note),
    dataTable({
      caption: `${d.ProductName} \u2014 every variant`,
      rows: d.variants,
      columns: [
        { key: 'Label', label: 'Variant' },
        { label: 'Price', num: true, render: (r) => money(r.Price) },
        { label: 'Cost now', num: true, render: (r) => money(r.costBefore) },
        { label: 'Cost after', num: true, render: (r) => [h('strong', null, money(r.costAfter)), h('div', { class: 'muted small' }, delta(r.costDelta, money))] },
        { label: 'Margin now', num: true, render: (r) => (r.marginBefore === null ? '' : `${r.marginBefore}%`) },
        { label: 'Margin after', num: true, render: (r) => (r.marginAfter === null ? '' : badge(`${r.marginAfter}%`, r.marginAfter < d.lowMarginThresholdPercent ? 'red' : (r.marginAfter < r.marginBefore ? 'amber' : 'green'))) },
        // The hop nobody sees coming: a recipe edit changes how many trays the kitchen can make
        // from the stock it already has, and that is what the customer menu shows.
        { label: 'Can make now', num: true, render: (r) => (r.makeableBefore === null ? '\u2014' : `${r.makeableBefore} \u2192 ${r.makeableAfter}`) },
        { label: 'Customer menu', render: menuCell },
      ],
    }),
    dataTable({
      caption: 'Ingredients per batch',
      rows: d.ingredients,
      columns: [
        { key: 'Name', label: 'Ingredient' },
        { label: 'Now', num: true, render: (r) => `${num(r.before)} ${r.BaseUnit}` },
        { label: 'After', num: true, render: (r) => h('strong', null, `${num(r.after)} ${r.BaseUnit}`) },
        { label: 'Change', render: (r) => (r.change === 'added' ? badge('Added', 'green') : r.change === 'removed' ? badge('Removed', 'red') : r.change === 'changed' ? badge(`${r.delta > 0 ? '+' : '\u2212'}${num(Math.abs(r.delta))} ${r.BaseUnit}`, 'amber') : h('span', { class: 'muted' }, 'unchanged')) },
        { label: 'Usable stock', num: true, render: (r) => `${num(r.usable)} ${r.BaseUnit}` },
      ],
    }),
    d.warnings.length
      ? h('div', { class: 'alert alert-warn', role: 'alert' }, h('strong', null, 'Worth checking before you save'), h('ul', null, d.warnings.map((w) => h('li', null, w.message))))
      : h('p', { class: 'muted small' }, 'No variant falls below the margin floor and nothing leaves the menu.'));
}
