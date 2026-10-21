'use strict';
/**
 * The fifteen weekly meals, transcribed from the order form, with the prices it shows.
 *
 * This file is the transcription and nothing more. Once seeded, the menu lives in
 * dbo.WeeklyMenuOptions and Chef Bryan changes it on the Weekly menu screen - editing this file
 * afterwards changes nothing, because the seed never overwrites a dish that already exists.
 *
 * Prices are per head, in PHP, exactly as the form lists them. They are NOT all 189: Chicken
 * Parmigiana is 199, Sweet and Sour Tilapia and Pork Picadillo are 179, Beef Misono is 210, and
 * Deep Fried Fish Fillet is 199. A form cannot add up its own options, which is why its payment
 * page has to promise the total "will be confirmed by Feliciano's after we receive your order";
 * with the prices in the database the coordinator sees the week's total before submitting.
 */

// 1 = Monday, matching dbo.WeeklyMenuOptions.DayOfWeek and the form's Mon-Fri cards.
const weeklyMeals = [
  { day: 1, name: 'Chicken Nanban with Creamy Tartar Sauce and Shredded Cabbage', price: 189 },
  { day: 1, name: 'Korean Gochujang Chicken with Cucumber Salad', price: 189 },
  { day: 1, name: 'Pork Katsudon with Sweet Onion Egg Sauce and Pickled Carrots', price: 189 },

  { day: 2, name: 'Crispy Orange Chicken and Buttered Corn and Carrots', price: 189 },
  { day: 2, name: 'Chicken Torikatsu and Curry Vegetable', price: 189 },
  { day: 2, name: 'Chinese Black Pepper Pork and Stir Fried Cabbage', price: 189 },

  { day: 3, name: 'Chicken Parmigiana and Buttered Green Beans', price: 199 },
  { day: 3, name: 'Creamy Garlic Mushroom Pork and Glazed Carrots', price: 189 },
  { day: 3, name: 'Sweet and Sour Tilapia', price: 179 },

  { day: 4, name: 'Fish Fillet with Lemon Garlic Butter and Steamed Vegetable', price: 189 },
  { day: 4, name: 'Thai Basil Pork and Cucumber Salad', price: 189 },
  { day: 4, name: 'Pork Picadillo and Quail Eggs', price: 179 },

  { day: 5, name: 'Cajun Style Fish Fillet and Garlic Butter Vegetable', price: 189 },
  { day: 5, name: 'Beef Misono and Pickled Vegetable', price: 210 },
  { day: 5, name: 'Deep Fried Fish Fillet with Garlic Sauce and Onion Rings', price: 199 },
];

const WEEKLY_CATEGORY = { name: 'Weekly Team Meals', kind: 'meal', sort: 6 };
// Per head, one pack per person, like the Premium Bento line. A minimum is deliberately not
// assumed: the form states none, and a minimum of ten would turn away a team of six at the last
// step. Set a real one per dish on the Products screen if there is one.
const WEEKLY_VARIANT = { label: 'Per pack', pax: 1 };
const WEEKLY_MIN_QUANTITY = 1;

module.exports = { weeklyMeals, WEEKLY_CATEGORY, WEEKLY_VARIANT, WEEKLY_MIN_QUANTITY };
