// Ordered registry. The shell shows only modules the signed-in role may view (the server enforces this independently).
import dashboard from './dashboard.js';
import website from './website.js';
import { pages, content, appearance, seo } from './siteScreens.js';
import timeMachine from './timeMachine.js';
import media from './media.js';
import orders from './orders.js';
import production from './production.js';
import orderCalendar from './orderCalendar.js';
import kitchenBoard from './kitchenBoard.js';
import foodVariance from './foodVariance.js';
import inventory from './inventory.js';
import units from './units.js';
import weeklyMenu from './weeklyMenu.js';
import teamOrders from './teamOrders.js';
import products from './products.js';
import recipes from './recipes.js';
import purchasing from './purchasing.js';
import reports from './reports.js';
import accounts from './accounts.js';
import settings from './settings.js';
import audit from './audit.js';
import { categories, ingredients, suppliers, supplierItems, customers, expenses } from './crud.js';

export const MODULES = [dashboard, website, pages, content, media, appearance, seo, timeMachine, orders, orderCalendar, kitchenBoard, teamOrders, weeklyMenu, production, inventory, products, categories, ingredients, units, recipes, purchasing, suppliers, supplierItems, customers, expenses, reports, foodVariance, accounts, settings, audit];
