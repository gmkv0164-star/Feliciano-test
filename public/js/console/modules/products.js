import { h, mount, money } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { openDialog, confirmDialog, dataTable, badge, toast, toastError, empty } from '../../core/ui.js';
import { listView, formDialog, options, selectEl, section } from '../common.js';

/**
 * Stock availability per product, taken from the public menu so that this screen and the
 * customer's menu can never disagree: both read the same figure, derived on the server from
 * recipes and the stock ledger. Products hidden from the menu have no entry and show a dash.
 */
async function availabilityByProduct() {
  const map = new Map();
  try {
    const menu = await get('/api/public/menu');
    for (const c of menu.categories || []) {
      for (const pr of c.products || []) {
        const units = (pr.variants || []).map((v) => v.maxUnits);
        map.set(pr.id, {
          known: units.some((u) => u !== null && u !== undefined),
          available: pr.available !== false,
          best: units.reduce((m, u) => (u === null || u === undefined ? m : Math.max(m, u)), 0),
          minQuantity: pr.minQuantity || 1,
        });
      }
    }
  } catch { /* decorative column: an empty map renders a dash rather than breaking the screen */ }
  return map;
}

function availabilityCell(avail, row) {
  const a = avail.get(row.ProductId);
  if (!a) return h('span', { class: 'muted' }, '—');
  if (!a.known) return badge('No recipe', 'gray');
  if (!a.available) return badge('Sold out', 'red');
  return badge(`Up to ${a.best}`, a.best < a.minQuantity * 2 ? 'amber' : 'green');
}

export default {
  id: 'products', title: 'Products', requires: ['products', 'view'],
  async render(ctx) {
    const { can } = ctx;
    const [cats, avail] = await Promise.all([
      options('/api/m/categories', (c) => c.Name, { value: (c) => c.CategoryId }),
      availabilityByProduct(),
    ]);
    const cat = selectEl('categoryId', 'Category', cats);
    const l = listView({ load: (q) => get('/api/m/products', q), filters: [cat], searchPlaceholder: 'Search products', initialSort: { key: 'Name', dir: 'asc' }, caption: 'Products', onRow: (r) => detail(ctx, r.ProductId, () => l.reload()),
      columns: [{ key: 'Name', label: 'Product', sortKey: 'Name' }, { key: 'CategoryName', label: 'Category', sortKey: 'Category' }, { label: 'Minimum', num: true, render: (r) => r.MinQuantity }, { label: 'Can make now', render: (r) => availabilityCell(avail, r) }, { label: 'Status', render: (r) => (r.IsActive ? badge('On menu', 'green') : badge('Hidden', 'gray')) }],
      extras: can('products', 'create') ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => create(ctx, cats, () => l.reload()) }, 'Add product')] : [] });
    return l.el;
  },
};

function create(ctx, cats, reload) {
  const variants = [{ Label: '', Pax: 1, Price: '' }]; const host = h('div', { class: 'lines' });
  const draw = () => mount(host, variants.map((v, i) => h('div', { class: 'line-row line-row-3' },
    h('input', { type: 'text', placeholder: 'Label, e.g. 10 Pax', 'aria-label': 'Option label', value: v.Label, maxlength: 40, onInput: (e) => { v.Label = e.target.value; } }),
    h('input', { type: 'number', min: 1, placeholder: 'Servings', 'aria-label': 'Servings per unit', value: v.Pax, onInput: (e) => { v.Pax = e.target.value; } }),
    h('input', { type: 'number', min: 0, step: '0.01', placeholder: 'Price', 'aria-label': 'Price', value: v.Price, onInput: (e) => { v.Price = e.target.value; } }),
    variants.length > 1 ? h('button', { class: 'link-btn', type: 'button', onClick: () => { variants.splice(i, 1); draw(); } }, 'Remove') : null)));
  draw();
  formDialog({ title: 'Add product', wide: true, lookups: { CategoryId: cats }, fields: ctx.forms.products.fields, labels: { CategoryId: 'Category', MinQuantity: 'Minimum quantity', ImageUrl: 'Image path' }, hints: { ImageUrl: 'Optional, e.g. /assets/dish-inasal.jpg' },
    after: () => h('div', { class: 'panel-inline' }, h('h3', null, 'Price options'), h('p', { class: 'muted small' }, 'Trays: one option per size (servings = pax). Packed meals: one option with 1 serving.'), host, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { variants.push({ Label: '', Pax: 1, Price: '' }); draw(); } }, 'Add option')),
    onSubmit: async (v) => { await post('/api/m/products', { ...v, variants: variants.map((x) => ({ Label: x.Label, Pax: Number(x.Pax), Price: Number(x.Price) })) }); toast('Product added'); reload(); } });
}

async function detail(ctx, id, reload) {
  const { can } = ctx; const host = h('div'); const dlg = openDialog({ title: 'Product', body: host, wide: true });
  async function load() {
    const p = await get(`/api/m/products/${id}`);
    dlg.el.querySelector('#dlg-title').textContent = p.Name;
    mount(host, h('p', { class: 'muted' }, `${p.CategoryName} \u00B7 minimum ${p.MinQuantity}`), p.Description ? h('p', null, p.Description) : null,
      section('Price options', p.variants.length ? dataTable({ columns: [{ key: 'Label', label: 'Option' }, { label: 'Servings', num: true, render: (v) => v.Pax }, { label: 'Price', num: true, render: (v) => money(v.Price) }, { label: 'Status', render: (v) => (v.IsActive ? badge('Active', 'green') : badge('Hidden', 'gray')) },
        ...(can('variants', 'update') || can('variants', 'delete') ? [{ label: '', render: (v) => h('div', { class: 'row-actions' }, can('variants', 'update') ? h('button', { class: 'link-btn', type: 'button', onClick: () => editVariant(v) }, 'Edit') : null, can('variants', 'delete') ? h('button', { class: 'link-btn danger', type: 'button', onClick: () => delVariant(v) }, 'Delete') : null) }] : [])], rows: p.variants }) : empty('No price options.'),
        can('variants', 'create') ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => addVariant(p) }, 'Add price option') : null),
      h('div', { class: 'action-row' }, can('products', 'update') ? h('button', { class: 'btn btn-primary', type: 'button', onClick: () => editProduct(p) }, 'Edit product') : null, can('products', 'delete') ? h('button', { class: 'btn btn-danger', type: 'button', onClick: () => delProduct(p) }, 'Delete product') : null));
  }
  const vfields = ctx.forms.variants.fields;
  const addVariant = (p) => formDialog({ title: `Add option \u00B7 ${p.Name}`, fields: vfields, skip: ['ProductId'], onSubmit: async (v) => { await post('/api/m/variants', { ...v, ProductId: p.ProductId }); toast('Option added'); await load(); reload(); } });
  const editVariant = (v) => formDialog({ title: 'Edit price option', fields: vfields.filter((f) => !f.createOnly), partial: true, values: v, onSubmit: async (b) => { await patch(`/api/m/variants/${v.VariantId}`, b); toast('Saved'); await load(); reload(); } });
  const delVariant = async (v) => { if (!(await confirmDialog({ title: `Delete "${v.Label}"?`, message: 'Options used by past orders cannot be deleted; hide them instead.', confirmLabel: 'Delete', danger: true }))) return; try { await del(`/api/m/variants/${v.VariantId}`); toast('Deleted'); await load(); reload(); } catch (e) { toastError(e); } };
  const cats = await options('/api/m/categories', (c) => c.Name, { value: (c) => c.CategoryId });
  const editProduct = (p) => formDialog({ title: 'Edit product', fields: ctx.forms.products.fields, lookups: { CategoryId: cats }, partial: true, values: p, labels: { CategoryId: 'Category' }, onSubmit: async (b) => { await patch(`/api/m/products/${p.ProductId}`, b); toast('Saved'); await load(); reload(); } });
  const delProduct = async (p) => { if (!(await confirmDialog({ title: `Delete ${p.Name}?`, message: 'Deletes the product and its price options. Products used by past orders cannot be deleted; hide them instead.', confirmLabel: 'Delete', danger: true }))) return; try { await del(`/api/m/products/${p.ProductId}`); toast('Deleted'); dlg.close(); reload(); } catch (e) { toastError(e); } };
  try { await load(); } catch (e) { toastError(e); dlg.close(); }
}
