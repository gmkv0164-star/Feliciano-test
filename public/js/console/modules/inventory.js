import { h, num, money, fmtDateTime, fmtDate } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { dataTable, badge, confirmDialog, toast, toastError, openDialog } from '../../core/ui.js';
import { listView, selectEl, formDialog, picker, tabs } from '../common.js';

const MOVEMENT_KIND = { received: 'green', used: 'blue', adjustment: 'amber', waste: 'red', spoilage: 'red' };

/** How a lot's expiry reads at a glance. Expired is red because it cannot be used, not merely old. */
function expiryBadge(row) {
  if (!row.ExpiresOn) return badge('No expiry', 'gray');
  const days = Math.round((Date.parse(row.ExpiresOn) - Date.now()) / 86400000);
  if (days < 0) return badge(`Expired ${Math.abs(days)}d ago`, 'red');
  if (days <= 3) return badge(`${days}d left`, 'red');
  if (days <= 10) return badge(`${days}d left`, 'amber');
  return badge(`${days}d left`, 'green');
}

export default {
  id: 'inventory', title: 'Inventory', requires: ['inventory', 'view'],
  async render(ctx) {
    const { can, enums } = ctx;
    const seesLots = can('ingredientLots', 'view');
    const recordBtn = (reload) => can('stockMovements', 'create')
      ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => record(ctx, reload) }, 'Record stock movement')]
      : [];

    // ---- Stock levels -----------------------------------------------------
    const levels = () => {
      const cat = selectEl('category', 'Group', enums.ingredientCategories);
      const low = { name: 'low', label: 'Show', el: h('select', { 'aria-label': 'Stock filter' }, h('option', { value: '' }, 'All stock'), h('option', { value: 'true' }, 'Low stock only')) };
      const l = listView({
        load: (q) => get('/api/m/inventory', q), pageSize: 25, searchPlaceholder: 'Search ingredients',
        filters: [cat, low], extras: recordBtn(() => l.reload()), caption: 'Stock levels',
        columns: [
          { key: 'Name', label: 'Ingredient' },
          { key: 'Category', label: 'Group' },
          { label: 'On hand', num: true, render: (r) => `${num(r.OnHand)} ${r.BaseUnit}` },
          // On hand and usable stopped being the same number the moment expiry began blocking
          // consumption. Showing only the first would let the kitchen plan against stock it is
          // not allowed to touch, so both are here and the difference is called out.
          { label: 'Usable', num: true, render: (r) => (Number(r.ExpiredQty) > 0
            ? [`${num(r.Usable)} ${r.BaseUnit}`, h('div', { class: 'muted small' }, `${num(r.ExpiredQty)} expired`)]
            : `${num(r.Usable)} ${r.BaseUnit}`) },
          { label: 'Par level', num: true, render: (r) => `${num(r.ParLevel)} ${r.BaseUnit}` },
          { label: 'Status', render: (r) => [
            r.IsLow ? badge('Low', 'red') : badge('OK', 'green'),
            Number(r.ExpiredQty) > 0 ? [' ', badge('Write-off due', 'red')] : null] },
          { label: 'Next expiry', render: (r) => (r.NextExpiry ? fmtDate(r.NextExpiry) : '') },
          { label: 'Open lots', num: true, render: (r) => num(r.OpenLots) },
        ],
      });
      return h('div', null, l.el, h('p', { class: 'muted small' },
        'Stock is drawn oldest received first. Expired lots are never drawn and leave only by a write-off, so "usable" is what the kitchen can actually cook with.'));
    };

    // ---- Movements --------------------------------------------------------
    const history = () => {
      const type = selectEl('type', 'Type', enums.movementTypes);
      const l = listView({
        load: (q) => get('/api/m/stock-movements', q), searchPlaceholder: null, filters: [type],
        extras: recordBtn(() => l.reload()), caption: 'Stock movements',
        columns: [
          { label: 'When', render: (r) => fmtDateTime(r.CreatedAt) },
          { key: 'IngredientName', label: 'Ingredient' },
          { label: 'Lot', render: (r) => (r.LotCode ? h('code', null, r.LotCode) : h('span', { class: 'muted', title: 'Recorded before stock was tracked by lot' }, '—')) },
          { label: 'Type', render: (r) => badge(r.MovementType, MOVEMENT_KIND[r.MovementType]) },
          { label: 'Quantity', num: true, render: (r) => `${r.Quantity > 0 ? '+' : ''}${num(r.Quantity)} ${r.BaseUnit}` },
          { key: 'Note', label: 'Note' },
          ...(can('stockMovements', 'delete') ? [{ label: '', render: (r) => h('button', { class: 'link-btn danger', type: 'button', onClick: async (e) => {
            e.stopPropagation();
            if (!(await confirmDialog({ title: 'Delete this movement?', message: 'Removing a ledger entry changes current stock, and the lot it came from moves with it. A receipt cannot be removed once its lot has been drawn from. This is recorded in the audit log.', confirmLabel: 'Delete', danger: true }))) return;
            try { await del(`/api/m/stock-movements/${r.MovementId}`); toast('Movement deleted'); l.reload(); } catch (x) { toastError(x); }
          } }, 'Delete') }] : []),
        ],
      });
      return l.el;
    };

    // ---- Lots -------------------------------------------------------------
    const lots = () => {
      const show = { name: 'expired', label: 'Show', el: h('select', { 'aria-label': 'Lot filter' }, h('option', { value: '' }, 'All open lots'), h('option', { value: 'true' }, 'Expired only')) };
      const l = listView({
        load: (q) => get('/api/m/lots', q), pageSize: 25, searchPlaceholder: null, filters: [show], caption: 'Stock lots',
        emptyText: 'No open lots. Receiving stock opens one.',
        columns: [
          { label: 'Lot', render: (r) => h('code', null, r.LotCode) },
          { key: 'IngredientName', label: 'Ingredient' },
          { label: 'Received', render: (r) => fmtDate(r.ReceivedOn) },
          { label: 'Expires', render: (r) => [r.ExpiresOn ? fmtDate(r.ExpiresOn) : '', h('div', null, expiryBadge(r))] },
          { label: 'Remaining', num: true, render: (r) => [`${num(r.QtyRemainingBase)} ${r.BaseUnit}`, h('div', { class: 'muted small' }, `of ${num(r.QtyReceivedBase)}`)] },
          { label: 'Unit cost', num: true, render: (r) => `${money(r.UnitCostBase)} / ${r.BaseUnit}` },
          { label: 'Lot value', num: true, render: (r) => money(r.LotValue) },
          { label: '', render: (r) => h('div', { class: 'row-actions' },
            // A write-off is an append to the ledger like any other movement, so it sits behind
            // the same permission as recording one rather than inventing a new gate.
            r.IsExpired && can('stockMovements', 'create')
              ? h('button', { class: 'link-btn danger', type: 'button', onClick: (e) => { e.stopPropagation(); writeOff(r, () => l.reload()); } }, 'Write off') : null,
            // Correcting a delivery price is only honest while nothing has been costed against
            // it. Once stock has been drawn the button is gone and the reason is on the row.
            can('ingredientLots', 'update') && r.IsUntouched
              ? h('button', { class: 'link-btn', type: 'button', onClick: (e) => { e.stopPropagation(); correctCost(r, () => l.reload()); } }, 'Correct cost')
              : (can('ingredientLots', 'update') ? h('span', { class: 'muted small', title: 'Stock has already been drawn from this lot, so its cost is fixed. Record an adjustment instead.' }, 'cost locked') : null)) },
        ],
      });
      return h('div', null, l.el, h('p', { class: 'muted small' },
        'Each lot keeps the price actually paid for it, so the cost of goods on an order is what that delivery cost rather than one standing rate.'));
    };

    // ---- Use-by watchlist -------------------------------------------------
    const watch = async () => {
      const host = h('div', { class: 'list-body' });
      const reload = async () => {
        try {
          const d = await get('/api/m/lots/watchlist', { days: 10 });
          if (!d.rows.length) {
            host.replaceChildren(h('div', { class: 'empty' }, 'Nothing expiring in the next 10 days.'));
            return;
          }
          host.replaceChildren(dataTable({
            caption: 'Lots expiring within 10 days',
            rows: d.rows,
            columns: [
              { label: 'Lot', render: (r) => h('code', null, r.LotCode) },
              { key: 'IngredientName', label: 'Ingredient' },
              { label: 'Expires', render: (r) => fmtDate(r.ExpiresOn) },
              { label: 'In', num: true, render: (r) => badge(`${r.DaysLeft}d`, r.DaysLeft <= 3 ? 'red' : 'amber') },
              { label: 'Remaining', num: true, render: (r) => `${num(r.QtyRemainingBase)} ${r.BaseUnit}` },
              { label: 'At risk', num: true, render: (r) => money(r.AtRiskValue) },
              // The whole reason this screen exists: stock is drawn by receipt date, so a newer
              // lot can expire while older stock is still being used up. This column names how
              // many lots stand in front of it.
              { label: 'Pick order', render: (r) => (r.LotsAhead > 0
                ? badge(`${r.LotsAhead} older lot${r.LotsAhead > 1 ? 's' : ''} go first`, 'amber')
                : badge('Next to be drawn', 'green')) },
            ],
          }));
        } catch (e) { host.replaceChildren(h('div', { class: 'alert alert-error', role: 'alert' }, e.message)); }
      };
      await reload();
      return h('div', null, host, h('p', { class: 'muted small' },
        'Stock is drawn oldest received first, not soonest expiry first, so this is the list to check by eye. Nothing here is blocked — it is what to use up next.'));
    };

    const panes = [{ label: 'Stock levels', render: levels }];
    if (can('stockMovements', 'view')) panes.push({ label: 'Movements', render: history });
    if (seesLots) panes.push({ label: 'Lots', render: lots }, { label: 'Use-by', render: watch });
    return panes.length > 1 ? tabs(panes) : levels();
  },
};

/** Writing off what is left of an expired lot. Recorded as spoilage, never silently removed. */
async function writeOff(lot, reload) {
  const note = h('input', { type: 'text', maxlength: '400', placeholder: 'Optional — what happened to it' });
  const ok = await new Promise((resolve) => {
    openDialog({
      title: `Write off lot ${lot.LotCode}`,
      onClose: () => resolve(false),
      body: [
        h('p', null, `${num(lot.QtyRemainingBase)} ${lot.BaseUnit} of ${lot.IngredientName}, worth ${money(lot.LotValue)}, expired ${lot.ExpiresOn ? fmtDate(lot.ExpiresOn) : ''}.`),
        h('p', { class: 'muted small' }, 'This records a spoilage movement for the whole remainder, so the loss appears in the reports instead of the stock quietly disappearing. It cannot be undone except by a superadmin deleting the movement.'),
        h('div', { class: 'field' }, h('label', null, 'Note'), note),
      ],
      actions: [{ label: 'Cancel', onClick: () => { resolve(false); } }, { label: 'Write off', kind: 'btn-danger', onClick: () => { resolve(true); } }],
    });
  });
  if (!ok) return;
  try {
    const r = await post(`/api/m/lots/${lot.LotId}/write-off`, { note: note.value || undefined });
    toast(`Wrote off ${num(r.writtenOff)} ${r.unit}`);
    reload();
  } catch (e) { toastError(e); }
}

/** Correcting what a delivery cost. Allowed only while the lot is untouched. */
function correctCost(lot, reload) {
  formDialog({
    title: `Correct the cost of lot ${lot.LotCode}`,
    fields: [
      { name: 'unitCost', type: 'decimal', required: true },
      { name: 'note', type: 'text', max: 500, nullable: true },
    ],
    values: { unitCost: Number(lot.UnitCostBase) },
    labels: { unitCost: `Cost per ${lot.BaseUnit}`, note: 'Why' },
    hints: { unitCost: `Currently ${money(lot.UnitCostBase)} per ${lot.BaseUnit} for ${num(lot.QtyRemainingBase)} ${lot.BaseUnit}. Nothing has been drawn from this lot yet, so changing it affects no order that has already been costed.` },
    submitLabel: 'Correct',
    onSubmit: async (v) => { await patch(`/api/m/lots/${lot.LotId}/cost`, v); toast('Lot cost corrected'); reload(); },
  });
}

/**
 * Recording a stock movement, with the quantity entered in whichever unit the delivery came in.
 *
 * Built by hand rather than with formDialog because the unit list depends on the ingredient
 * chosen, and a schema-driven form has no way to reload one field when another changes. The
 * conversion is shown as it is typed, so nobody has to trust it blindly.
 */
async function record(ctx, reload) {
  const types = ctx.enums.movementTypes;
  let baseUnit = ''; let units = [];

  const unitSel = h('select', { 'aria-label': 'Unit' }, h('option', { value: '' }, 'base unit'));
  const typeSel = h('select', { 'aria-label': 'Movement type' }, types.map((t) => h('option', { value: t }, t)));
  const qty = h('input', { type: 'number', step: 'any', inputmode: 'decimal', 'aria-label': 'Quantity' });
  const cost = h('input', { type: 'number', step: 'any', min: '0', inputmode: 'decimal', 'aria-label': 'Cost' });
  const expiry = h('input', { type: 'date', 'aria-label': 'Expiry' });
  const note = h('input', { type: 'text', maxlength: '500', 'aria-label': 'Note' });
  const maths = h('p', { class: 'hint' });
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });

  const chosenUnit = () => units.find((u) => String(u.IngredientUnitId) === unitSel.value) || null;
  const factor = () => (chosenUnit() ? Number(chosenUnit().BaseQtyPerUnit) : 1);

  function recalc() {
    const q = Number(qty.value); const c = Number(cost.value); const f = factor();
    const label = chosenUnit() ? chosenUnit().UnitLabel : baseUnit || 'base unit';
    if (!baseUnit) { maths.textContent = 'Choose an ingredient first.'; return; }
    if (!Number.isFinite(q) || q === 0) { maths.textContent = `Quantities are stored in ${baseUnit}.`; return; }
    const parts = [`${num(Math.abs(q))} ${label} × ${num(f)} = ${num(Math.abs(q) * f)} ${baseUnit} stored`];
    if (Number.isFinite(c) && c > 0) parts.push(`${money(c)} per ${label} = ${money(c / f)} per ${baseUnit}`);
    maths.textContent = parts.join('  ·  ');
  }

  const ingPick = picker({
    endpoint: '/api/m/ingredients', label: (i) => `${i.Name} (${i.BaseUnit})`, value: (i) => i.IngredientId,
    ariaLabel: 'Ingredient', placeholder: 'Search ingredients…',
    onChange: async (id) => {
      units = []; baseUnit = '';
      unitSel.replaceChildren(h('option', { value: '' }, 'base unit'));
      if (id) {
        try {
          const d = await get(`/api/m/ingredients/${id}/units`);
          baseUnit = d.baseUnit; units = d.units || [];
          unitSel.replaceChildren(
            h('option', { value: '' }, `${d.baseUnit} (base unit)`),
            units.map((u) => h('option', { value: u.IngredientUnitId }, `${u.UnitLabel} = ${num(u.BaseQtyPerUnit)} ${d.baseUnit}`)));
          // The default purchase unit is what deliveries usually arrive in, so it is preselected.
          const def = units.find((u) => u.IsDefault);
          if (def) unitSel.value = String(def.IngredientUnitId);
        } catch { /* the ingredient may simply have no purchase units; base unit still works */ }
      }
      recalc();
    },
  });

  [qty, cost, unitSel].forEach((el) => el.addEventListener('input', recalc));
  unitSel.addEventListener('change', recalc);
  typeSel.addEventListener('change', () => { expiryRow.hidden = typeSel.value !== 'received'; costRow.hidden = typeSel.value !== 'received'; });

  const field = (label, el, hint) => h('div', { class: 'field' }, h('label', null, label), el, hint ? h('div', { class: 'hint' }, hint) : null);
  const expiryRow = field('Expiry / best-before', expiry, 'Only for received stock. Leave blank if it does not expire.');
  const costRow = field('Cost per unit above', cost, 'What this delivery cost. Leave blank to use the ingredient’s standing cost.');
  expiryRow.hidden = typeSel.value !== 'received';
  costRow.hidden = typeSel.value !== 'received';

  openDialog({
    title: 'Record stock movement', wide: true,
    body: [err,
      field('Ingredient', ingPick.el),
      field('Movement type', typeSel),
      h('div', { class: 'two-col' }, field('Quantity', qty, 'A positive amount for received, used, waste and spoilage. For an adjustment use + or − and explain it in the note.'), field('Unit', unitSel)),
      maths, costRow, expiryRow, field('Note', note)],
    actions: [
      { label: 'Cancel' },
      { label: 'Record', kind: 'btn-primary', onClick: async () => {
        err.hidden = true;
        const ingredientId = Number(ingPick.input.dataset.lookupValue || 0);
        const quantity = Number(qty.value);
        if (!ingredientId) { err.textContent = 'Choose an ingredient.'; err.hidden = false; return false; }
        if (!Number.isFinite(quantity) || quantity === 0) { err.textContent = 'Enter a quantity.'; err.hidden = false; return false; }
        const body = { ingredientId, type: typeSel.value, quantity, note: note.value || undefined };
        if (unitSel.value) body.ingredientUnitId = Number(unitSel.value);
        if (typeSel.value === 'received') {
          if (expiry.value) body.expiryDate = expiry.value;
          if (cost.value !== '' && Number.isFinite(Number(cost.value))) body.unitCost = Number(cost.value);
        }
        try {
          const r = await post('/api/m/stock-movements', body);
          toast(r.LotCode ? `Recorded — lot ${r.LotCode}` : `Recorded across ${r.lotsDrawn} lot(s)`);
          reload();
          return true;
        } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
      } },
    ],
  });
}
