// The site document that reproduces today's hard-coded public site. Pure ES module.
// Ids are fixed literals so the first stored revision is the same everywhere.

import { SECTION_TYPES, SYSTEM_PAGES, PAYMENT_METHODS } from './registry.js';

const IDS = {
  pageHome: 'pghome01', pageMenu: 'pgmenu01', pageWeekly: 'pgweek01', pageCheckout: 'pgchkt01', pageAccount: 'pgacct01',
  hero: 'sechero1', band: 'secband1', cats: 'seccats1', trays: 'sectray1', steps: 'secstep1', contact: 'seccont1',
  navMenu: 'nvmenu01', navWeekly: 'nvweek01', navHow: 'nvhow001', navContact: 'nvcont01',
};
const FIXED_IDS = { menu: 'secmenu1', weekly: 'secweek1', checkout: 'secchkt1', account: 'secacct1' };

const TAGLINE = 'Catering · Food Packs · Food Trays · Grazing Table · Coffee Bar';

const style = (more = {}) => ({ background: 'none', align: 'left', spacing: 'medium', width: 'normal', tone: 'light', ...more });
const seo = (title) => ({ title, description: '', image: null, noindex: false });
/** Today's checkout select order (the registry's PAYMENT_METHODS is an allowlist, not a display order). */
const CHECKOUT_ORDER = ['Cash on Delivery', 'GCash', 'Bank Transfer', 'Cash'];

function homeSections() {
  return [
    {
      id: IDS.hero, type: 'hero', hidden: false,
      settings: {
        eyebrow: TAGLINE,
        headingLine1: 'Good Foods!',
        headingLine2: 'Great Moments!',
        lead: 'Freshly cooked with quality ingredients. Party trays for 10 to 50, premium bento, and corporate meals — ordered in minutes.',
        buttons: [
          { label: 'Order now', link: { kind: 'system', key: 'menu' }, style: 'accent' },
          { label: 'How it works', link: { kind: 'anchor', sectionId: IDS.steps }, style: 'outline' },
        ],
        images: [
          { asset: '/assets/dish-inasal.jpg', alt: 'Chicken Inasal in a foil tray with calamansi' },
          { asset: '/assets/dish-spicypork.jpg', alt: 'Sweet and spicy pork with bell peppers' },
          { asset: '/assets/dish-lengua.jpg', alt: "Silab's Lengua Consetta in a foil tray" },
          { asset: '/assets/dish-teriyaki.jpg', alt: 'Chicken teriyaki bento with rice and slaw' },
        ],
      },
      style: style({ background: 'primary', tone: 'dark', spacing: 'large' }),
    },
    {
      id: IDS.band, type: 'infoBand', hidden: false,
      settings: {
        items: [
          { kind: 'text', lead: 'Plates and utensils', text: 'are free with every tray.' },
          { kind: 'text', lead: 'Order ahead:', text: 'at least {minLeadHours} hours before delivery.' },
          { kind: 'phone' },
        ],
      },
      style: style({ background: 'accent', tone: 'dark', spacing: 'small' }),
    },
    { id: IDS.cats, type: 'menuHighlight', hidden: false, settings: { heading: 'What are you feeding?', display: 'categories', count: 6 }, style: style() },
    { id: IDS.trays, type: 'menuHighlight', hidden: false, settings: { heading: 'Crowd-pleasing trays', display: 'products', categoryKind: 'tray', count: 3 }, style: style() },
    { id: IDS.steps, type: 'steps', hidden: false, settings: SECTION_TYPES.steps.defaults(), style: style({ background: 'surface' }) },
    { id: IDS.contact, type: 'contact', hidden: false, settings: { heading: 'Find us', items: [{ title: 'Facebook', text: "Search for Feliciano's Trays & Coffee Bar" }] }, style: style() },
  ];
}

function systemPage(key, id, title, seoTitle = title) {
  const fixed = SYSTEM_PAGES[key].fixed;
  return {
    id, slug: SYSTEM_PAGES[key].slug, title, kind: 'system', systemKey: key, status: 'published', seo: seo(seoTitle),
    sections: key === 'home' ? homeSections() : [{ id: FIXED_IDS[key], type: fixed, hidden: false, settings: SECTION_TYPES[fixed].defaults(), style: style({ tone: 'light' }) }],
  };
}

/** A fresh document on every call. */
export function defaultSite() {
  return {
    schemaVersion: 1,
    settings: {
      siteName: "Feliciano's Trays & Coffee Bar",
      tagline: TAGLINE,
      logo: { asset: '/assets/logo.jpg', alt: "Feliciano's Trays & Coffee Bar" },
      homepageId: IDS.pageHome,
      announcement: { enabled: false, text: '', link: null, tone: 'info' },
    },
    theme: {
      colors: { primary: '#3f5b40', primaryDark: '#2b4130', accent: '#f5a01a', background: '#fdf4e3', surface: '#fffcf6', text: '#1f2a21', muted: '#67716a' },
      fonts: { display: 'display', ui: 'ui' },
      radius: 'medium', shadow: 'soft', buttonShape: 'pill', density: 'normal',
    },
    navigation: {
      header: [
        { id: IDS.navMenu, label: 'Menu', link: { kind: 'system', key: 'menu' } },
        { id: IDS.navWeekly, label: 'Weekly meals', link: { kind: 'system', key: 'weekly' } },
        { id: IDS.navHow, label: 'How it works', link: { kind: 'anchor', sectionId: IDS.steps } },
        { id: IDS.navContact, label: 'Contact', link: { kind: 'anchor', sectionId: IDS.contact } },
      ],
      footer: { columns: [], text: TAGLINE, showContact: true },
    },
    pages: [
      systemPage('home', IDS.pageHome, 'Home'),
      systemPage('menu', IDS.pageMenu, 'Menu'),
      // The tab has always read "Weekly team meals"; the nav label stays "Weekly meals".
      systemPage('weekly', IDS.pageWeekly, 'Weekly meals', 'Weekly team meals'),
      systemPage('checkout', IDS.pageCheckout, 'Checkout'),
      systemPage('account', IDS.pageAccount, 'Your account'),
    ],
    copy: {},
    checkout: {
      methods: CHECKOUT_ORDER.filter((m) => PAYMENT_METHODS.includes(m)).map((method) => ({ method, enabled: true, instructions: '' })),
      note: 'Payment is arranged with you when we confirm. Nothing is charged online.',
    },
  };
}
