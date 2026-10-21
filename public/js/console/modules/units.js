import { h, num, money } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { badge, confirmDialog, toast, toastError, openDialog } from '../../core/ui.js';
import { listView, formDialog, remoteLookup, picker } from '../common.js';

/**
 * How an ingredient is bought: one row per pack size, so rice can be a 25 kg sack and a kilo at
 * the same time. Deliberately holds no price - prices live on Supplier items, one per supplier,
 * and duplicating them here would create two places that could disagree.
 *
 * Written as its own module rather than through crudModule because two of its actions are not
 * ordinary edits: choosing the default needs a transaction that clears the previous one, and
 * changing a base unit restates every quantity ever recorded against the ingredient.
 */
export default {
  id: 'ingredient-units', title: 'Purchase units', requires: ['ingredientUnits', 'view'], resource: 'ingredientUnits',
  async render(ctx) {
    const { can, forms } = ctx;
    const def = forms.ingredientUnits;
    const ingLookup = (row) => ({
      IngredientId: remoteLookup({
        endpoint: '/api/m/ingredients', label: (i) => `${i.Name} (${i.BaseUnit})`, value: (i) => i.IngredientId,
        initialLabel: row ? row.IngredientName : undefined,
      }),
    });

    const l = listView({
      load: (q) => get('/api/m/ingredientUnits', q), pageSize: 25, searchPlaceholder: 'Search ingredient or unit',
      caption: 'Purchase units', emptyText: 'No purchase units yet.',
      columns: [
        { key: 'IngredientName', label: 'Ingredient' },
        { label: 'Base unit', render: (r) => r.BaseUnit },
        { key: 'UnitLabel', label: 'Bought as' },
        { label: 'Contains', num: true, render: (r) => `${num(r.BaseQtyPerUnit, 6)} ${r.BaseUnit}` },
        { label: 'Default', render: (r) => (r.IsDefault ? badge('Default', 'green')
          : (can('ingredientUnits', 'update')
            ? h('button', { class: 'link-btn', type: 'button', onClick: async (e) => {
              e.stopPropagation();
              try { await post(`/api/m/ingredient-units/${r.IngredientUnitId}/default`, {}); toast('Default unit set'); l.reload(); } catch (x) { toastError(x); }
            } }, 'Make default')
            : '')) },
        { label: 'Active', render: (r) => (r.IsActive ? badge('Yes', 'green') : badge('No', 'gray')) },
        ...(can('ingredientUnits', 'update') || can('ingredientUnits', 'delete') ? [{ label: '', render: (r) => h('div', { class: 'row-actions' },
          can('ingredientUnits', 'update') ? h('button', { class: 'link-btn', type: 'button', onClick: (e) => { e.stopPropagation(); edit(r); } }, 'Edit') : null,
          can('ingredientUnits', 'delete') ? h('button', { class: 'link-btn danger', type: 'button', onClick: (e) => { e.stopPropagation(); remove(r); } }, 'Delete') : null) }] : []),
      ],
      extras: [
        can('ingredientUnits', 'create') ? h('button', { class: 'btn btn-primary', type: 'button', onClick: add }, 'Add purchase unit') : null,
        // Restating a base unit is an ingredient-level change, not a unit-level one, so it is
        // gated on ingredients.update: superadmin only.
        can('ingredients', 'update') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => changeBaseUnit(() => l.reload()) }, 'Change a base unit') : null,
      ].filter(Boolean),
    });

    function add() {
      formDialog({
        title: 'Add purchase unit', fields: def.fields, lookups: ingLookup(null),
        labels: { IngredientId: 'Ingredient', UnitLabel: 'Bought as', BaseQtyPerUnit: 'Base units in one' },
        hints: {
          UnitLabel: 'How the supplier sells it — kg, sack 25 kg, case of 50, gallon 3.785 L.',
          BaseQtyPerUnit: 'How many of the ingredient’s base units are inside one of these. A 25 kg sack of rice measured in grams is 25000.',
        },
        onSubmit: async (v) => { await post('/api/m/ingredientUnits', v); toast('Saved'); l.reload(); },
      });
    }
    function edit(r) {
      formDialog({
        title: `Edit ${r.UnitLabel}`, fields: def.fields.filter((f) => !f.createOnly), lookups: ingLookup(r), partial: true, values: r,
        labels: { UnitLabel: 'Bought as', BaseQtyPerUnit: 'Base units in one' },
        hints: { BaseQtyPerUnit: 'Changing this changes what every price quoted in this unit works out to per base unit. It does not touch stock already received.' },
        onSubmit: async (v) => { await patch(`/api/m/ingredientUnits/${r.IngredientUnitId}`, v); toast('Saved'); l.reload(); },
      });
    }
    async function remove(r) {
      if (!(await confirmDialog({ title: `Delete ${r.UnitLabel}?`, message: 'Supplier prices and purchase order lines quoted in this unit refer to it, so it cannot be deleted while any of them do. Deactivate it instead to keep it out of the forms.', confirmLabel: 'Delete', danger: true }))) return;
      try { await del(`/api/m/ingredientUnits/${r.IngredientUnitId}`); toast('Deleted'); l.reload(); } catch (e) { toastError(e); }
    }

    return h('div', null, l.el, h('p', { class: 'muted small' },
      'A quantity may be entered in the ingredient’s base unit or in any of its purchase units, and nothing else. That is what stops 250 ml of chicken being a thing anyone can type.'));
  },
};

/**
 * Restating an ingredient into a different base unit.
 *
 * Every quantity ever recorded against an ingredient is a bare number whose meaning comes from
 * the base unit at the time it was written, so this is never a plain edit. It needs a factor,
 * everything moves together in one transaction, and the result is checked before it commits: if
 * the value of the stock on hand moved, the factor was wrong and nothing is kept.
 */
function changeBaseUnit(reload) {
  let chosen = null;
  const target = h('select', { 'aria-label': 'New base unit' }, ['g', 'ml', 'pc'].map((u) => h('option', { value: u }, u)));
  const factor = h('input', { type: 'number', step: 'any', min: '0', inputmode: 'decimal', 'aria-label': 'Factor' });
  const preview = h('div', { class: 'hint' }, 'Choose an ingredient.');
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });

  const ingPick = picker({
    endpoint: '/api/m/ingredients', label: (i) => `${i.Name} (${i.BaseUnit})`, value: (i) => i.IngredientId,
    ariaLabel: 'Ingredient', placeholder: 'Search ingredients…',
    onChange: (id) => { chosen = id; refresh(); },
  });

  async function refresh() {
    if (!chosen) { preview.textContent = 'Choose an ingredient.'; return; }
    const f = Number(factor.value);
    try {
      const d = await get(`/api/m/ingredients/${chosen}/base-unit`, { factor: Number.isFinite(f) && f > 0 ? f : undefined });
      const i = d.ingredient;
      const lines = [
        h('div', null, `${i.Name} is measured in ${i.BaseUnit}. Restating it rewrites `
          + `${d.counts.Lots} lot(s), ${d.counts.Movements} movement(s), ${d.counts.RecipeLines} recipe line(s) `
          + `and ${d.counts.Units} purchase unit(s) — ${d.rowsAffected} rows in one transaction.`),
      ];
      if (d.after) {
        lines.push(h('div', null, `Cost ${money(i.UnitCost)} per ${i.BaseUnit} becomes ${money(d.after.UnitCost)} per ${target.value}. `
          + `Par level ${num(i.ParLevel)} becomes ${num(d.after.ParLevel)}.`));
        lines.push(h('div', null, `Stock on hand is worth ${money(d.stockValue)} and must still be worth ${money(d.stockValue)} afterwards. `
          + 'If it is not, the factor is wrong and the change is refused.'));
      } else {
        lines.push(h('div', null, 'Enter how many of the new unit fit in one of the old. For sauce going from ml to g that is its density.'));
      }
      preview.replaceChildren(...lines);
    } catch (e) { preview.textContent = e.message; }
  }
  factor.addEventListener('input', refresh);
  target.addEventListener('change', refresh);

  openDialog({
    title: 'Change a base unit', wide: true,
    body: [err,
      h('p', { class: 'muted small' }, 'Allowed, but only as a restatement. A base unit chosen wrongly when an ingredient was created has to be fixable — but every quantity recorded against it means something only in that unit, so they all move together or none of them do.'),
      h('div', { class: 'field' }, h('label', null, 'Ingredient'), ingPick.el),
      h('div', { class: 'two-col' },
        h('div', { class: 'field' }, h('label', null, 'New base unit'), target),
        h('div', { class: 'field' }, h('label', null, 'New units in one old unit'), factor, h('div', { class: 'hint' }, 'ml to g for a sauce at 1.15 g/ml is 1.15.'))),
      preview,
      h('div', { class: 'field' }, h('label', null, 'Reason'), h('input', { type: 'text', maxlength: '400', id: 'bu-reason' }))],
    actions: [
      { label: 'Cancel' },
      { label: 'Restate and change', kind: 'btn-danger', onClick: async () => {
        err.hidden = true;
        const f = Number(factor.value);
        if (!chosen) { err.textContent = 'Choose an ingredient.'; err.hidden = false; return false; }
        if (!Number.isFinite(f) || f <= 0) { err.textContent = 'Enter a conversion factor greater than zero. Without one there is nothing to multiply by.'; err.hidden = false; return false; }
        const reason = document.getElementById('bu-reason');
        try {
          const r = await post(`/api/m/ingredients/${chosen}/base-unit`, { baseUnit: target.value, factor: f, reason: reason && reason.value ? reason.value : undefined });
          toast(`Restated ${r.from} → ${r.to} across ${r.restated.lots + r.restated.movements + r.restated.recipeLines + r.restated.units + 1} rows`);
          reload();
          return true;
        } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
      } },
    ],
  });
}
