// Section registry: what each kind of section is made of, plus the wording of the system pages.
// Pure ES module: no DOM and no Node-only APIs. Field specs use the types of ./schema.js and
// every one carries a human `label` so the editor can build its forms from this file alone.

import { ID_RE, LIMITS } from './schema.js';

/** Mirrors server/core/constants.js (a test keeps the two equal); the browser must not import server code. */
export const PAYMENT_METHODS = Object.freeze(['Cash', 'GCash', 'Bank Transfer', 'Cash on Delivery']);

// ---------- field helpers ----------
const str = (label, max = 80, more = {}) => ({ type: 'string', label, max, ...more });
const text = (label, max = 400, more = {}) => ({ type: 'text', label, max, ...more });
const rich = (label, more = {}) => ({ type: 'richtext', label, ...more });
const media = (label, more = {}) => ({ type: 'media', label, ...more });
const link = (label, more = {}) => ({ type: 'link', label, ...more });
const choice = (label, values, more = {}) => ({ type: 'enum', label, values, ...more });
const num = (label, min, max, more = {}) => ({ type: 'int', label, min, max, ...more });
const button = (label = 'Button') => ({ type: 'object', label, fields: { label: str('Button text', 40, { required: true }), link: link('Button link', { required: true }), style: choice('Button style', ['primary', 'accent', 'outline'], { default: 'primary' }) } });
const buttons = (label, maxItems) => ({ type: 'list', label, maxItems, of: button('Button') });

const para = (t) => [{ type: 'p', children: [{ text: t }] }];
const sysLink = (key) => ({ kind: 'system', key });
const btn = (label, key, style = 'primary') => ({ label, link: sysLink(key), style });

// ---------- section styling ----------
export const STYLE_FIELDS = {
  type: 'object',
  label: 'Section style',
  fields: {
    background: choice('Background', ['none', 'surface', 'primary', 'accent', 'image'], { default: 'none' }),
    backgroundImage: media('Background image'),
    align: choice('Text alignment', ['left', 'center'], { default: 'left' }),
    spacing: choice('Spacing', ['small', 'medium', 'large'], { default: 'medium' }),
    width: choice('Width', ['narrow', 'normal', 'wide'], { default: 'normal' }),
    tone: choice('Text tone', ['light', 'dark'], { default: 'light' }),
  },
};

const COMMON_STYLE = ['background', 'backgroundImage', 'align', 'spacing', 'width', 'tone'];
const PLAIN_STYLE = ['background', 'align', 'spacing', 'width', 'tone'];

// ---------- section types ----------
const heading = (label = 'Heading') => str(label, 80);

const defs = [
  {
    type: 'hero', label: 'Hero', category: 'content', styleOptions: COMMON_STYLE,
    fields: {
      eyebrow: str('Small line above the heading', 120),
      headingLine1: str('Heading line 1', 60, { required: true }),
      headingLine2: str('Heading line 2', 60),
      lead: text('Lead paragraph', 400),
      buttons: buttons('Buttons', 2),
      images: { type: 'list', label: 'Collage images', maxItems: 4, of: media('Image') },
      backgroundImage: media('Background image'),
    },
    defaults: () => ({ eyebrow: '', headingLine1: 'Good Foods!', headingLine2: 'Great Moments!', lead: '', buttons: [btn('Order now', 'menu', 'accent')], images: [] }),
  },
  {
    type: 'banner', label: 'Banner', category: 'content', styleOptions: COMMON_STYLE,
    fields: { heading: heading(), text: text('Text'), button: button('Button') },
    defaults: () => ({ heading: 'A message for our customers', text: '' }),
  },
  {
    type: 'richText', label: 'Text block', category: 'content', styleOptions: PLAIN_STYLE,
    fields: { heading: heading(), body: rich('Body') },
    defaults: () => ({ heading: '', body: para('Write something here.') }),
  },
  {
    type: 'textImage', label: 'Text and image', category: 'media', styleOptions: PLAIN_STYLE,
    fields: { heading: heading(), body: rich('Body'), image: media('Image'), imageSide: choice('Image side', ['left', 'right'], { default: 'right' }), button: button('Button') },
    defaults: () => ({ heading: 'About us', body: para('Tell your story.'), imageSide: 'right' }),
  },
  {
    type: 'cards', label: 'Cards', category: 'content', styleOptions: PLAIN_STYLE,
    fields: { heading: heading(), intro: text('Introduction', 400) },
    items: {
      max: 12, min: 1,
      fields: { image: media('Icon image'), title: str('Title', 80, { required: true }), text: text('Text', 400), link: link('Link') },
    },
    defaults: () => ({ heading: 'What are you feeding?', intro: '', items: [{ title: 'Party trays', text: 'Trays sized for 10 to 50 people.' }, { title: 'Meal packs', text: 'Individually packed meals.' }] }),
  },
  {
    type: 'gallery', label: 'Gallery', category: 'media', styleOptions: PLAIN_STYLE,
    fields: { heading: heading(), columns: num('Columns', 2, 4, { default: 3 }) },
    items: { max: 24, fields: { image: media('Image', { required: true }), caption: str('Caption', 120) } },
    defaults: () => ({ heading: 'Gallery', columns: 3, items: [] }),
  },
  {
    type: 'testimonials', label: 'Testimonials', category: 'social', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 12, fields: { quote: text('Quote', 400, { required: true }), name: str('Name', 80, { required: true }), role: str('Role', 80) } },
    defaults: () => ({ heading: 'What customers say', items: [] }),
  },
  {
    type: 'stats', label: 'Numbers', category: 'social', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 8, fields: { value: str('Number', 20, { required: true }), label: str('Label', 80, { required: true }) } },
    defaults: () => ({ heading: '', items: [] }),
  },
  {
    type: 'faq', label: 'Questions and answers', category: 'content', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 24, fields: { question: str('Question', 200, { required: true }), answer: rich('Answer', { required: true }) } },
    defaults: () => ({ heading: 'Frequently asked questions', items: [] }),
  },
  {
    type: 'video', label: 'Video', category: 'media', styleOptions: PLAIN_STYLE,
    fields: {
      heading: heading(),
      source: {
        type: 'object', label: 'Video source', required: true,
        fields: {
          kind: choice('Source', ['media', 'youtube', 'vimeo'], { required: true }),
          media: media('MP4 file', { accept: 'video' }),
          id: str('Video id', 20),
        },
      },
    },
    defaults: () => ({ heading: '', source: { kind: 'youtube', id: 'dQw4w9WgXcQ' } }),
    refine(settings, path, errors) {
      const s = settings.source;
      if (!s) return;
      const at = (k) => `${path}.source.${k}`;
      if (s.kind === 'media') {
        if (!s.media) errors[at('media')] = 'Choose an MP4 file.';
        if (s.id !== undefined) errors[at('id')] = 'Not used for an uploaded video.';
      } else {
        const re = s.kind === 'youtube' ? /^[A-Za-z0-9_-]{11}$/ : /^\d{6,12}$/;
        if (!s.id || !re.test(s.id)) errors[at('id')] = s.kind === 'youtube' ? 'A YouTube id is 11 letters, digits, - or _.' : 'A Vimeo id is 6 to 12 digits.';
        if (s.media !== undefined) errors[at('media')] = 'Not used for an embedded video.';
      }
    },
  },
  {
    type: 'cta', label: 'Call to action', category: 'content', styleOptions: COMMON_STYLE,
    fields: { heading: heading('Heading'), text: text('Text'), buttons: buttons('Buttons', 2) },
    defaults: () => ({ heading: 'Ready to order?', text: '', buttons: [btn('Browse the menu', 'menu')] }),
  },
  {
    type: 'pricing', label: 'Price list', category: 'commerce', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: {
      max: 6,
      fields: { name: str('Name', 80, { required: true }), price: str('Price text', 40, { required: true }), features: { type: 'list', label: 'Features', maxItems: 8, of: str('Feature', 120) }, button: button('Button') },
    },
    defaults: () => ({ heading: 'Packages', items: [] }),
  },
  {
    type: 'announcement', label: 'Announcement strip', category: 'content', styleOptions: ['spacing', 'width'],
    fields: { text: str('Announcement', 200, { required: true }), link: link('Link'), tone: choice('Tone', ['info', 'promo', 'warning'], { default: 'info' }) },
    defaults: () => ({ text: 'Orders need at least 24 hours notice.', tone: 'info' }),
  },
  {
    type: 'contact', label: 'Contact', category: 'content', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 6, fields: { title: str('Title', 80, { required: true }), text: text('Text', 400) } },
    defaults: () => ({ heading: 'Find us', items: [] }),
  },
  {
    type: 'team', label: 'Team', category: 'social', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 12, fields: { photo: media('Photo'), name: str('Name', 80, { required: true }), role: str('Role', 80) } },
    defaults: () => ({ heading: 'Meet the team', items: [] }),
  },
  {
    type: 'logos', label: 'Logos', category: 'social', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 12, fields: { image: media('Logo', { required: true }), alt: str('Name of the business', 120), link: link('Link') } },
    defaults: () => ({ heading: 'Trusted by', items: [] }),
  },
  {
    type: 'steps', label: 'Steps', category: 'content', styleOptions: PLAIN_STYLE,
    fields: { heading: heading() },
    items: { max: 8, fields: { title: str('Title', 80, { required: true }), text: text('Text', 400) } },
    defaults: () => ({
      heading: 'How ordering works',
      items: [
        { title: 'Choose your menu', text: 'Pick trays, bento or meal packs and add them to your cart.' },
        { title: 'Set the date and address', text: 'Tell us when and where, plus any special instructions.' },
        { title: 'We confirm and cook', text: 'We confirm your order and price with you, cook fresh, pack and deliver.' },
      ],
    }),
  },
  {
    type: 'infoBand', label: 'Info band', category: 'content', styleOptions: ['background', 'spacing', 'tone'],
    fields: {},
    items: { max: 3, fields: { kind: choice('Item type', ['text', 'phone'], { default: 'text' }), lead: str('Bold lead-in', 60), text: str('Fact', 120) } },
    defaults: () => ({ items: [{ kind: 'text', lead: 'Plates and utensils', text: 'are free with every tray.' }] }),
  },
  {
    type: 'menuHighlight', label: 'Menu highlight', category: 'commerce', system: 'data', styleOptions: PLAIN_STYLE,
    fields: {
      heading: heading(),
      display: choice('Show', ['categories', 'products'], { default: 'categories' }),
      categoryKind: choice('Kind of menu', ['tray', 'meal', 'addon'], { help: 'Used when showing products.' }),
      count: num('How many', 1, 12, { default: 3 }),
    },
    defaults: () => ({ heading: 'Crowd-pleasing trays', display: 'products', categoryKind: 'tray', count: 3 }),
  },
  { type: 'menuFull', label: 'Full menu', category: 'system', system: 'fixed', styleOptions: ['spacing'], fields: {}, defaults: () => ({}) },
  { type: 'weeklyForm', label: 'Weekly team order form', category: 'system', system: 'fixed', styleOptions: ['spacing'], fields: {}, defaults: () => ({}) },
  { type: 'checkoutForm', label: 'Checkout form', category: 'system', system: 'fixed', styleOptions: ['spacing'], fields: {}, defaults: () => ({}) },
  { type: 'accountArea', label: 'Customer account area', category: 'system', system: 'fixed', styleOptions: ['spacing'], fields: {}, defaults: () => ({}) },
];

export const SECTION_TYPES = Object.freeze(Object.fromEntries(defs.map((d) => [d.type, Object.freeze(d)])));

const specCache = new Map();
/** The object spec for one section's `settings`: its fields plus an `items` list when the type has one. */
export function settingsSpec(typeId) {
  if (specCache.has(typeId)) return specCache.get(typeId);
  const def = SECTION_TYPES[typeId];
  if (!def) return null;
  const fields = { ...def.fields };
  if (def.items) {
    fields.items = {
      type: 'list', label: 'Items', maxItems: Math.min(def.items.max ?? LIMITS.listItems, LIMITS.listItems), min: def.items.min,
      required: false, of: { type: 'object', label: 'Item', fields: def.items.fields },
    };
  }
  const spec = { type: 'object', label: def.label, fields };
  specCache.set(typeId, spec);
  return spec;
}

export const SYSTEM_PAGES = Object.freeze({
  home: Object.freeze({ slug: '', fixed: null }),
  menu: Object.freeze({ slug: 'menu', fixed: 'menuFull' }),
  weekly: Object.freeze({ slug: 'weekly', fixed: 'weeklyForm' }),
  checkout: Object.freeze({ slug: 'checkout', fixed: 'checkoutForm' }),
  account: Object.freeze({ slug: 'account', fixed: 'accountArea' }),
});

/**
 * Placeholders a text field may contain. They are replaced from the public Settings when the page
 * is drawn: {minLeadHours} the notice period in hours, {phone} the contact number, {address} the kitchen address.
 */
export const TEXT_TOKENS = Object.freeze(['minLeadHours', 'phone', 'address']);

export const SECTION_ID_RE = ID_RE;

// ---------- wording of the system pages ----------
// Every key is { label, page, default }; `default` is exactly the text the site shows today.
// Only fixed strings are listed. Strings the views build from live values (a name, a count, a date,
// a price) stay in the views, so none of the defaults carries a placeholder.
const copyRows = [
  // menu
  ['menu.title', 'menu', 'Menu page title', 'Menu'],
  ['menu.tabAll', 'menu', 'Menu tab: all categories', 'All'],
  ['menu.trayNote', 'menu', 'Note under a tray category', 'Free plates and utensils. Add dessert for ₱15 per pax from the Add-ons.'],
  // product cards
  ['product.addToCart', 'menu', 'Add to cart button', 'Add to cart'],
  ['product.unavailable', 'menu', 'Button when a product cannot be ordered', 'Unavailable'],
  ['product.soldOut', 'menu', 'Sold out badge', 'Sold out'],
  ['product.choicesLabel', 'menu', 'Label for a meal pack note', 'Your choices (viand, pasta, dessert…)'],
  ['product.choicesPlaceholder', 'menu', 'Placeholder for a meal pack note', 'Optional'],
  // cart drawer
  ['cart.title', 'cart', 'Cart title', 'Your cart'],
  ['cart.empty', 'cart', 'Empty cart message', 'Your cart is empty.'],
  ['cart.browse', 'cart', 'Button from an empty cart', 'Browse the menu'],
  ['cart.remove', 'cart', 'Remove line button', 'Remove'],
  ['cart.estimatedTotal', 'cart', 'Total label', 'Estimated total'],
  ['cart.pricesNote', 'cart', 'Note under the cart total', 'Final prices and totals are calculated by our system when you place the order. Free plates and utensils come with trays.'],
  ['cart.keepBrowsing', 'cart', 'Keep browsing button', 'Keep browsing'],
  ['cart.checkout', 'cart', 'Checkout button in the cart', 'Checkout'],
  // sign-in guard shared by pages that need a customer
  ['guard.signedOutNote', 'account', 'Guard: text when signed out', 'Sign in or create a free account so we can keep your orders together.'],
  ['guard.signIn', 'account', 'Guard: sign in button', 'Sign in'],
  ['guard.createAccount', 'account', 'Guard: create account button', 'Create account'],
  // login
  ['login.title', 'login', 'Sign-in title', 'Sign in'],
  ['login.idLabel', 'login', 'Login ID label', 'Login ID'],
  ['login.idHint', 'login', 'Login ID hint', 'The ID we generated for you when you signed up, e.g. customer.ana1234@gmail.com.'],
  ['login.passwordLabel', 'login', 'Password label', 'Password'],
  ['login.submit', 'login', 'Sign in button', 'Sign in'],
  ['login.newHere', 'login', 'New customer prompt', 'New here?'],
  ['login.createLink', 'login', 'Create account link', 'Create an account'],
  ['login.forgot', 'login', 'Forgotten password note', 'Forgot your password? Call us and we will issue a temporary one.'],
  // register
  ['register.title', 'register', 'Create account title', 'Create your account'],
  ['register.nameLabel', 'register', 'Name label', 'Full name'],
  ['register.phoneLabel', 'register', 'Phone label', 'Mobile number'],
  ['register.addressLabel', 'register', 'Address label', 'Delivery address'],
  ['register.emailLabel', 'register', 'Email label', 'Email (optional)'],
  ['register.passwordLabel', 'register', 'Password label', 'Password'],
  ['register.passwordHint', 'register', 'Password hint', 'At least 12 characters.'],
  ['register.emailHint', 'register', 'Email hint', 'Optional. We do not use it to sign you in.'],
  ['register.submit', 'register', 'Create account button', 'Create account'],
  ['register.haveAccount', 'register', 'Existing customer prompt', 'Already registered?'],
  ['register.signInLink', 'register', 'Sign in link', 'Sign in'],
  ['register.welcomeTitle', 'register', 'Welcome dialog title', 'Welcome! Save your login ID'],
  ['register.welcomeLead', 'register', 'Welcome dialog lead', 'You will use this ID with your password to sign in:'],
  ['register.welcomeNote', 'register', 'Welcome dialog note', 'This is a system-generated login ID. It is not a verified email mailbox.'],
  ['register.welcomeDone', 'register', 'Welcome dialog button', 'I saved it'],
  // checkout
  ['checkout.title', 'checkout', 'Checkout page title', 'Checkout'],
  ['checkout.guardTitle', 'checkout', 'Heading when signed out', 'Sign in to check out'],
  ['checkout.detailsHeading', 'checkout', 'Details heading', 'Delivery details'],
  ['checkout.deliveryAtLabel', 'checkout', 'Delivery date label', 'Delivery date and time'],
  ['checkout.deliveryAddressLabel', 'checkout', 'Delivery address label', 'Delivery address'],
  ['checkout.instructionsLabel', 'checkout', 'Instructions label', 'Special instructions'],
  ['checkout.paymentLabel', 'checkout', 'Payment method label', 'Preferred payment method'],
  ['checkout.paymentHint', 'checkout', 'Payment method hint', 'Payment is arranged with you when we confirm. Nothing is charged online.'],
  ['checkout.placeOrder', 'checkout', 'Place order button', 'Place order'],
  ['checkout.summaryHeading', 'checkout', 'Summary heading', 'Order summary'],
  ['checkout.recalcNote', 'checkout', 'Note under the summary', 'We recalculate every price on our server. You will see the confirmed total on your order.'],
  // orders
  ['orders.title', 'orders', 'Orders page title', 'Your orders'],
  ['orders.guardTitle', 'orders', 'Heading when signed out', 'Sign in to see your orders'],
  ['orders.empty', 'orders', 'No orders message', 'You have not placed an order yet.'],
  // one order
  ['order.guardTitle', 'order', 'Heading when signed out', 'Sign in to see your order'],
  ['order.placedNote', 'order', 'Note after placing an order', 'We will contact you to confirm the menu, date and price. Your order is not confirmed until we do.'],
  ['order.back', 'order', 'Back link', '← All orders'],
  ['order.statusLabel', 'order', 'Status label', 'Status'],
  ['order.deliveryLabel', 'order', 'Delivery label', 'Delivery'],
  ['order.addressLabel', 'order', 'Address label', 'Address'],
  ['order.paymentLabel', 'order', 'Payment label', 'Payment'],
  ['order.instructionsLabel', 'order', 'Instructions label', 'Instructions'],
  ['order.itemsHeading', 'order', 'Items heading', 'Items'],
  ['order.totalLabel', 'order', 'Total label', 'Total'],
  ['order.paidLabel', 'order', 'Paid label', 'Paid'],
  ['order.balanceLabel', 'order', 'Balance label', 'Balance'],
  ['order.progressHeading', 'order', 'Progress heading', 'Progress'],
  // account
  ['account.title', 'account', 'Account page title', 'Your account'],
  ['account.guardTitle', 'account', 'Heading when signed out', 'Sign in to manage your account'],
  ['account.loginIdHeading', 'account', 'Login ID heading', 'Login ID'],
  ['account.loginIdNote', 'account', 'Login ID note', 'System-generated and fixed. It is not a verified email mailbox and cannot be changed here.'],
  ['account.profileHeading', 'account', 'Profile heading', 'Profile'],
  ['account.nameLabel', 'account', 'Name label', 'Full name'],
  ['account.phoneLabel', 'account', 'Phone label', 'Mobile number'],
  ['account.deliveryAddressLabel', 'account', 'Default address label', 'Default delivery address'],
  ['account.saveProfile', 'account', 'Save profile button', 'Save profile'],
  ['account.profileSaved', 'account', 'Profile saved message', 'Profile saved'],
  ['account.nothingToSave', 'account', 'Nothing to save message', 'Nothing to save.'],
  ['account.passwordHeading', 'account', 'Password heading', 'Change password'],
  ['account.currentPasswordLabel', 'account', 'Current password label', 'Current password'],
  ['account.newPasswordLabel', 'account', 'New password label', 'New password'],
  ['account.newPasswordHint', 'account', 'New password hint', 'At least 12 characters.'],
  ['account.changePassword', 'account', 'Change password button', 'Change password'],
  ['account.passwordChanged', 'account', 'Password changed message', 'Password changed. Other devices were signed out.'],
  // weekly team order form
  ['weekly.title', 'weekly', 'Weekly page title', 'Weekly team meals'],
  ['weekly.notPublished', 'weekly', 'Message when no week is published', 'This week’s meals have not been published yet. Please check back, or call us and we will take the order directly.'],
  ['weekly.lead', 'weekly', 'Lead paragraph', 'Fill in only the days you want. Prices are per head and the total is worked out as you go — nothing is charged here.'],
  ['weekly.seeOrders', 'weekly', 'Link to past weeks', 'See the weeks you have already sent →'],
  ['weekly.signInNote', 'weekly', 'Note when signed out', 'You can fill this in now; we will ask you to sign in when you submit, and your choices are kept.'],
  ['weekly.whereHeading', 'weekly', 'Where and when heading', 'Where and when'],
  ['weekly.departmentLabel', 'weekly', 'Department label', 'Department or team'],
  ['weekly.departmentHint', 'weekly', 'Department hint', 'So we know who to hand it to on arrival.'],
  ['weekly.addressLabel', 'weekly', 'Address label', 'Deliver to'],
  ['weekly.weekLabel', 'weekly', 'Week start label', 'Week starting'],
  ['weekly.weekHint', 'weekly', 'Week start hint', 'Meals are delivered on the days you chose, that week.'],
  ['weekly.timeLabel', 'weekly', 'Delivery time label', 'Delivery time'],
  ['weekly.notesLabel', 'weekly', 'Notes label', 'Anything we should know'],
  ['weekly.notesHint', 'weekly', 'Notes hint', 'Allergies, a gate code, where to leave it.'],
  ['weekly.peopleLabel', 'weekly', 'Headcount label', 'How many people'],
  ['weekly.clearDay', 'weekly', 'Clear a day button', 'Not this day'],
  ['weekly.summaryHeading', 'weekly', 'Summary heading', 'Your week'],
  ['weekly.summaryEmpty', 'weekly', 'Empty summary message', 'Choose a meal and a number of people for the days you want.'],
  ['weekly.summaryNote', 'weekly', 'Note under the summary', 'Every price is recalculated on our server when you submit. Payment is arranged with you afterwards — by cash, GCash or bank transfer — exactly as before.'],
  ['weekly.submit', 'weekly', 'Submit button', 'Submit this week'],
  ['weekly.noMealsError', 'weekly', 'Error when no day is chosen', 'Choose a meal and a number of people for at least one day. A week with no meals cannot be prepared.'],
  ['weekly.submitted', 'weekly', 'Message after submitting', 'Your week is in. We will confirm the total and payment with you.'],
  // past weekly orders and one weekly order
  ['weekly.ordersTitle', 'weekly', 'Past weeks page title', 'Your weekly orders'],
  ['weekly.ordersGuardTitle', 'weekly', 'Past weeks heading when signed out', 'Sign in to see your weekly orders'],
  ['weekly.ordersSendAnother', 'weekly', 'Send another week button', 'Send another week'],
  ['weekly.ordersEmpty', 'weekly', 'No weekly orders message', 'You have not sent a weekly order yet.'],
  ['weekly.orderGuardTitle', 'weekly', 'One week heading when signed out', 'Sign in to see your weekly order'],
  ['weekly.orderSubmittedNote', 'weekly', 'Note on a submitted week', 'We have your week. We will message you to confirm the total and arrange payment, and your meals move to confirmed once that is done.'],
  ['weekly.orderAddressLabel', 'weekly', 'Address label on one week', 'Deliver to'],
  ['weekly.orderTimeLabel', 'weekly', 'Time label on one week', 'Delivery time'],
  ['weekly.orderDepartmentLabel', 'weekly', 'Department label on one week', 'Department'],
  ['weekly.orderPaymentLabel', 'weekly', 'Payment label on one week', 'Payment'],
  ['weekly.orderPaymentFallback', 'weekly', 'Payment text before confirmation', 'Arranged with you after we confirm'],
  ['weekly.repeatHeading', 'weekly', 'Repeat heading', 'Need the same again?'],
  ['weekly.repeatNote', 'weekly', 'Repeat note', 'We send one week at a time, so you can correct the headcount before each one — it always changes.'],
  ['weekly.repeatButton', 'weekly', 'Repeat button', 'Repeat on another week'],
  ['weekly.repeatChoose', 'weekly', 'Error when no week is chosen', 'Choose the week it should start.'],
  ['weekly.repeatDone', 'weekly', 'Message after repeating', 'Sent again for that week.'],
  ['weekly.orderBack', 'weekly', 'Back link on one week', '← All your weekly orders'],
];

export const COPY_KEYS = Object.freeze(Object.fromEntries(copyRows.map(([key, page, label, def]) => [key, Object.freeze({ label, page, default: def })])));
