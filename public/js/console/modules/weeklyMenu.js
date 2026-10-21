import { h, money } from '../../core/dom.js';
import { get, put } from '../../core/api.js';
import { badge, openDialog, spinner, errorBox, toast, toastError } from '../../core/ui.js';
import { picker } from '../common.js';

/**
 * The week, as Chef Bryan's to change.
 *
 * On the Google Form these fifteen dishes are text. Changing one means editing the form, and
 * anyone holding a half-filled copy is still looking at the old version. Here a day is a list of
 * product variants, so every dish on it carries a recipe, a cost and a place on the production
 * sheet, and the order form is only a view of this screen.
 *
 * Editing replaces a whole day rather than patching single rows. The day is what he is looking
 * at, so sending the whole day back means the list on screen is the list that gets stored - two
 * people editing Wednesday cannot leave it as a mixture of both their screens.
 */
const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WEEKDAYS = [1, 2, 3, 4, 5];
const MAX_PER_DAY = 8;

export default {
  id: 'weekly-menu', title: 'Weekly menu', requires: ['weeklyMenu', 'view'], resource: 'weeklyMenu',
  async render(ctx) {
    const { can } = ctx;
    const editable = can('weeklyMenu', 'update');
    const host = h('div', null, spinner());

    async function reload() {
      try {
        const [menu, problems] = await Promise.all([
          get('/api/m/weekly-menu'),
          get('/api/m/weekly-menu/problems').catch(() => null),
        ]);
        const byDay = new Map(menu.days.map((d) => [d.dayOfWeek, d.options]));
        // Saturday and Sunday are only shown when something has been put on them. The form offers
        // Monday to Friday; nothing stops a weekend, but an empty card for it is noise.
        const days = [...WEEKDAYS, 6, 7].filter((d) => WEEKDAYS.includes(d) || (byDay.get(d) || []).length);

        host.replaceChildren(
          problems && problems.withoutRecipe.length ? h('div', { class: 'alert alert-warn', role: 'alert' },
            h('div', null, h('b', null, `${problems.withoutRecipe.length} dish(es) on the menu have no recipe.`)),
            h('div', { class: 'small' }, 'Until each has one it deducts nothing from stock and costs nothing, so every margin that includes it reads higher than it is: ',
              problems.withoutRecipe.map((p) => p.ProductName).join(', '), '.')) : null,
          h('div', { class: 'stack' }, days.map((d) => dayCard(d, byDay.get(d) || []))),
          h('p', { class: 'muted small' },
            'Prices come from each dish’s variant, so changing one here changes what the next coordinator is quoted. ',
            'A week already submitted keeps the prices it was submitted at — order lines snapshot the name and price when the order is created.'),
        );
      } catch (e) { host.replaceChildren(errorBox(e)); }
    }

    function dayCard(day, options) {
      const live = options.filter((o) => o.IsActive && o.VariantActive && o.ProductActive);
      return h('section', { class: 'panel' },
        h('div', { class: 'toolbar' },
          h('h2', null, DAY_NAMES[day]),
          live.length ? badge(`${live.length} choice${live.length === 1 ? '' : 's'}`, 'blue') : badge('Nothing set', 'gray'),
          h('span', { class: 'spacer' }),
          editable ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => editDay(day, options) }, 'Set this day') : null),
        options.length
          ? h('ul', { class: 'notes' }, options.map((o) => h('li', null,
            h('div', null,
              h('b', null, o.ProductName),
              o.VariantLabel ? h('span', { class: 'muted small' }, ` · ${o.VariantLabel}`) : null),
            h('div', { class: 'small' },
              money(o.Price), ' per head',
              o.HasRecipe ? '' : h('span', { class: 'muted' }, ' · '),
              o.HasRecipe ? null : badge('No recipe', 'amber'),
              o.IsActive && o.VariantActive && o.ProductActive ? null : badge('Off the menu', 'gray')))))
          : h('div', { class: 'empty' }, 'No dishes offered on this day.'));
    }

    /**
     * Builds the day as a working list, so what is submitted is exactly what is on screen.
     * Nothing is saved until Save, and Save sends the whole day.
     */
    function editDay(day, current) {
      const chosen = current.map((o) => ({ variantId: o.VariantId, label: `${o.ProductName}${o.VariantLabel ? ` · ${o.VariantLabel}` : ''}`, price: o.Price, hasRecipe: o.HasRecipe }));
      const list = h('ul', { class: 'notes' });
      const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
      const count = h('div', { class: 'hint' });

      const draw = () => {
        count.textContent = `${chosen.length} of up to ${MAX_PER_DAY} choices. The form shows them in this order.`;
        list.replaceChildren(...(chosen.length ? chosen.map((c, i) => h('li', null,
          h('div', null, h('b', null, c.label), c.hasRecipe ? null : badge('No recipe', 'amber')),
          h('div', { class: 'small muted' }, money(c.price), ' per head'),
          h('div', { class: 'row-actions' },
            h('button', { class: 'link-btn', type: 'button', disabled: i === 0, onClick: () => { [chosen[i - 1], chosen[i]] = [chosen[i], chosen[i - 1]]; draw(); } }, 'Up'),
            h('button', { class: 'link-btn', type: 'button', disabled: i === chosen.length - 1, onClick: () => { [chosen[i + 1], chosen[i]] = [chosen[i], chosen[i + 1]]; draw(); } }, 'Down'),
            h('button', { class: 'link-btn danger', type: 'button', onClick: () => { chosen.splice(i, 1); draw(); } }, 'Remove')))) : [h('li', { class: 'muted' }, 'Nothing offered on this day yet.')]));
      };

      const pick = picker({
        endpoint: '/api/m/variants', label: (v) => `${v.ProductName || v.Name || ''} · ${v.Label} · ${money(v.Price)}`,
        value: (v) => v.VariantId, ariaLabel: 'Dish', placeholder: 'Search dishes…',
        onChange: async (id) => {
          if (!id) return;
          err.hidden = true;
          if (chosen.some((c) => c.variantId === Number(id))) {
            err.textContent = 'That dish is already offered on this day. The same dish twice is two identical radio buttons on the form.';
            err.hidden = false; return;
          }
          if (chosen.length >= MAX_PER_DAY) {
            err.textContent = `A day may offer at most ${MAX_PER_DAY} choices.`; err.hidden = false; return;
          }
          // The picker hands back an id and nothing else, so the dish is read back from the
          // server: its name, its real price, and whether it has a recipe at all.
          try {
            const v = await get(`/api/m/variants/${id}`);
            chosen.push({ variantId: Number(id), label: `${v.ProductName} · ${v.Label}`, price: v.Price, hasRecipe: 1 });
            draw();
          } catch (e) { err.textContent = e.message; err.hidden = false; }
        },
      });

      draw();
      openDialog({
        title: `Set ${DAY_NAMES[day]}`, wide: true,
        body: [err,
          h('p', { class: 'muted small' },
            'Saving replaces the whole day with this list. Dishes already ordered for a past week are untouched — an order keeps the dish and price it was placed with.'),
          h('div', { class: 'field' }, h('label', null, 'Add a dish'), pick.el,
            h('div', { class: 'hint' }, 'Any product variant can go on the menu. A per-head variant is what the form prices, so pick those.')),
          count, list],
        actions: [
          { label: 'Cancel' },
          { label: 'Save this day', kind: 'btn-primary', onClick: async () => {
            err.hidden = true;
            try {
              const r = await put(`/api/m/weekly-menu/${day}`, { options: chosen.map((c) => ({ variantId: c.variantId })) });
              toast(`${r.dayName}: ${r.choices} choice${r.choices === 1 ? '' : 's'}`);
              reload();
              return true;
            } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
          } },
        ],
      });
    }

    reload();
    return host;
  },
};
