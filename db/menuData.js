'use strict';
// Menu transcribed from the supplied menu images. Prices are in PHP.
// ASSUMPTION (documented in docs/REQUIREMENTS_TRACEABILITY.md): the menu image does not state a minimum for '3 Sets Meal' and
// '100 of a Kind'; they sit under Corporate and Staff Meals, so a minimum of 30 is used. Change it in the Products screen.

const TRAY_SIZES = [10, 20, 30, 50];
const trays = [
  { name: "Silab's Lengua Consetta", description: "Silab's Creamy Ox tongue w/ Green Olives and Button Mushroom", prices: [1890, 3800, 5590, 9200], image: '/assets/dish-lengua.jpg' },
  { name: 'Teriyaki Chicken', description: 'Authentic Japanese Boneless Style Sweet and Savory Chicken', prices: [1260, 2520, 3760, 6270], image: '/assets/dish-teriyaki.jpg' },
  { name: 'Bangus Steak', description: 'Boneless Bangus with Soy Calamansi Sauce', prices: [1750, 3450, 5150, 7560] },
  { name: 'Chicken Inasal', description: 'Grilled Chicken Quarter Leg with Silab Sauce', prices: [1260, 2520, 3670, 6270], image: '/assets/dish-inasal.jpg' },
  { name: 'Pollo Guisado', description: 'Chicken braised in Tomato Sauce with Green Olives, Potato, Carrots and Bell Peppers', prices: [1680, 3400, 4990, 8200] },
  { name: 'Beef w/ Mushroom', description: 'Sirloin Beef with Button Mushroom, Green Olives and Creamy Sauce', prices: [1760, 3520, 5260, 8770] },
  { name: 'Pork Asado', description: 'Slow Cooked Pork with Asado Sauce', prices: [1260, 2520, 3670, 6270] },
];
const bento = ['Lengua Consetta', 'Chicken Teriyaki', 'Pork Asado', 'Sweet and Sour Fish Fillet', 'Beef w/ Mushroom', 'Chicken Inasal', 'Bangus Steak', 'Pork Kaldereta'];

const categories = [
  { name: 'Premium Group Tray', kind: 'tray', sort: 1 },
  { name: 'Premium Bento', kind: 'meal', sort: 2 },
  { name: 'Corporate and Staff Meals', kind: 'meal', sort: 3 },
  { name: 'Merienda on the Go', kind: 'meal', sort: 4 },
  { name: 'Add-ons', kind: 'addon', sort: 5 },
];

const products = [
  ...trays.map((t) => ({ category: 'Premium Group Tray', name: t.name, description: t.description, minQuantity: 1, imageUrl: t.image || null, variants: TRAY_SIZES.map((pax, i) => ({ label: `${pax} Pax`, pax, price: t.prices[i] })) })),
  ...bento.map((name) => ({ category: 'Premium Bento', name, minQuantity: 10, imageUrl: name === 'Chicken Teriyaki' ? '/assets/dish-teriyaki.jpg' : name === 'Chicken Inasal' ? '/assets/dish-inasal.jpg' : name === 'Lengua Consetta' ? '/assets/dish-lengua.jpg' : null, variants: [{ label: 'Per pack', pax: 1, price: 230 }] })),
  { category: 'Corporate and Staff Meals', name: 'Breakfast Combo', minQuantity: 30, variants: [{ label: 'Per pack', pax: 1, price: 120 }],
    description: "Garlic fried rice + egg + atsara with your choice of: Feliciano's Beef Tapa, Pork Tocino, Chicken Fillet with Gravy, Adobo Flakes, Chicken Balls with K-Sweet Soy Sauce, or Pandesal Burger (no rice and sides). Add \u20B120 to exchange egg for salted egg." },
  { category: 'Corporate and Staff Meals', name: 'Lunch & Dinner Combo', minQuantity: 30, variants: [{ label: 'Per pack', pax: 1, price: 140 }],
    description: "Steamed rice and atsara with your choice of: Pork and Chicken Adobo with Mushroom Sauce, Chicken Torikatsu with Curry Sauce (no atsara w/ vegetables), Pork Sisig ala Feliciano, or Poor Man's Fish Fillet in Chinese Soy Sauce." },
  { category: 'Corporate and Staff Meals', name: '3 Sets Meal', minQuantity: 30, variants: [{ label: 'Per set', pax: 1, price: 380 }],
    description: '1 Breakfast Combo + 2 Lunch & Dinner Combo per set.' },
  { category: 'Corporate and Staff Meals', name: '100 of a Kind', minQuantity: 30, variants: [{ label: 'Per set', pax: 1, price: 500 }],
    description: '2 Breakfast Combo + 2 Lunch & Dinner Combo per set.' },
  { category: 'Merienda on the Go', name: 'Combo 1 (Pasta + Sandwich)', minQuantity: 30, variants: [{ label: 'Per pack', pax: 1, price: 120 }],
    description: 'Pasta + Sandwich. Sandwich: Tuna, Bacon and Egg, Beef Burger, Ham and Egg, Chicken, or Montecristo. Pasta: Classic Pomodoro with Ground Pork and Beef, Creamy Carbonara, Mushroom and Spinach, Aglio Olio, Filipino Style Spaghetti, or Pasta alla Arrabiatta.' },
  { category: 'Merienda on the Go', name: 'Combo 2 (Pasta + Sandwich + Dessert)', minQuantity: 30, variants: [{ label: 'Per pack', pax: 1, price: 140 }],
    description: 'Pasta + Sandwich + Dessert. Dessert: Mango Panna Cotta, Coffee Jelly, Lychee, Assorted Brownies, Minatamis na Saging, Buko Pandan, or Oriental Fruit Salad.' },
  { category: 'Add-ons', name: 'Steamed Rice', description: 'Add-on, per serving.', minQuantity: 1, variants: [{ label: 'Per serving', pax: 1, price: 15 }] },
  { category: 'Add-ons', name: 'Garlic Rice', description: 'Add-on, per serving.', minQuantity: 1, variants: [{ label: 'Per serving', pax: 1, price: 25 }] },
  { category: 'Add-ons', name: 'Atsara', description: 'Add-on, per serving.', minQuantity: 1, variants: [{ label: 'Per serving', pax: 1, price: 15 }] },
  { category: 'Add-ons', name: 'Cold Brew Coffee', description: 'Add-on.', minQuantity: 1, variants: [{ label: 'Each', pax: 1, price: 50 }] },
  { category: 'Add-ons', name: 'Ham and Cheese Sandwich', description: 'Add-on.', minQuantity: 1, variants: [{ label: 'Each', pax: 1, price: 80 }] },
  { category: 'Add-ons', name: 'Tray Dessert (per pax)', description: 'Dessert for Premium Group Trays. Plates and utensils are free with trays.', minQuantity: 1, variants: [{ label: 'Per pax', pax: 1, price: 15 }] },
  { category: 'Add-ons', name: '350ml Bottled Water', description: 'For Merienda on the Go food packs.', minQuantity: 1, variants: [{ label: 'Each', pax: 1, price: 25 }] },
  { category: 'Add-ons', name: 'Salted Egg Upgrade (Breakfast Combo)', description: 'Exchange the egg for salted egg, per pack.', minQuantity: 1, variants: [{ label: 'Per pack', pax: 1, price: 20 }] },
];
module.exports = { TRAY_SIZES, categories, products };
