import { UNITS_PER_SIZE } from '../constants.js';

const STANDARD_FLAVORS = [
  'Chocolate Chip',
  'M&M',
  'Monster',
  'Butter',
  'Peanut Butter',
  'Snickerdoodle',
  'Oatmeal',
  'Oatmeal Raisin',
  'Butterscotch',
  'Oatmeal Scotchies',
];

const SPECIAL_FLAVORS = [
  'Strawberry Cheesecake',
  'Brownie',
];

// The seasonal cookie flavors (see seasonal_cookie below), in the order the menu shows them.
const SEASONAL_COOKIE_FLAVORS = [
  'Chocolate Peppermint',
  'Sugar',
  'Gingerbread',
  'Peanut Butter Blossom',
];

// What a standard cookie costs. The seasonal cookies are priced at this same rate, so they
// are copied from here (and from the standard sale prices in SALE) rather than typed twice.
const STANDARD_PRICES = { single: 2.5, half_dozen: 12.0, full_dozen: 24.0 };

// Gluten-free/sugar-free batch prices, per dietary-restriction tier (no
// premium tier for either) — same $ regardless of which restriction.
const BATCH_PRICE_STANDARD = 80.0;
const BATCH_PRICE_SPECIAL = 95.0;

// How many cookies a batch yields: about 29 for a standard one (UNITS_PER_SIZE.batch)
// and about 19 for a special one (`cookiesPerBatch` on its type). This is what the menu's
// batch notices say, and what shipping fees and the Sales page count.
const SPECIAL_BATCH_COOKIES = 19;

const TYPES = {
  standard: {
    prices: { ...STANDARD_PRICES },
    flavors: STANDARD_FLAVORS,
    sizes: ['single', 'half_dozen', 'full_dozen'],
  },
  special: {
    prices: { single: 3.0, half_dozen: 18.0, full_dozen: 36.0 },
    flavors: SPECIAL_FLAVORS,
    sizes: ['single', 'half_dozen', 'full_dozen'],
  },
  premium: {
    prices: { single: 7.0, half_dozen: 42.0, full_dozen: 84.0 },
    flavors: ['Oatmeal Cream Pie'],
    sizes: ['single', 'half_dozen', 'full_dozen'],
  },
  // Cozy Rolls: sold only as a set of four, in the menu's own "Cozy Rolls"
  // section (see COOKIE_SIZES in frontend/src/constants.js) — rolls don't fit
  // the single/half/full-dozen sizing. Always needs refrigeration, so it's
  // pickup only.
  cozy_rolls: {
    prices: { cozy_rolls: 32.0 },
    flavors: ['Cozy Rolls'],
    sizes: ['cozy_rolls'],
    temperatureControlled: true,
    // Shows the size next to the name on the menu card: "Cozy Rolls (Set of 4)".
    showSizeOnMenu: true,
    // Shows each card's own price instead of a shared "$X each" tier heading.
    priceOnCard: true,
  },
  // Cozy Dough Bucket: one product per standard flavor (so each flavor is its
  // own cart line / order item with no special cart logic), but the menu
  // shows them as a single "Cozy Dough Bucket" card with a flavor-picker
  // popup — see BucketsGrid.jsx and BucketFlavorModal.jsx. Whole type is
  // temperature-controlled, since that's a property of a bucket rather than of
  // any one flavor.
  //
  // `pickerTitle` is what makes a type display that way: the menu shows one
  // picker card per type that has it, with this text as the card's title,
  // instead of one card per product.
  bucket: {
    prices: { bucket: 55.0 },
    flavors: STANDARD_FLAVORS,
    sizes: ['bucket'],
    temperatureControlled: true,
    pickerTitle: 'Cozy Dough Bucket',
    // Everywhere an item is named ("<flavor> (<size>)" in the cart,
    // receipts, order history, Sales...), a bucket reads as "Cozy Dough
    // Bucket (<its flavor>)" — see `flavor`/`sizeLabel` on Cookie below.
    displayName: 'Cozy Dough Bucket',
    menuSection: 'buckets',
  },
  // Gluten-free / sugar-free Cozy Dough Buckets: identical to the bucket above
  // in every way except price. Their type names start with gluten_free /
  // sugar_free on purpose, so everything keyed off that — the "GF"/"SF"
  // marker next to the name and the 48-hour notice for those orders (see
  // isDietaryRestrictedType) — applies to them automatically. They keep the
  // plain "Cozy Dough Bucket" name; the marker supplies the rest.
  gluten_free_bucket: {
    prices: { bucket: 65.0 },
    flavors: STANDARD_FLAVORS,
    sizes: ['bucket'],
    temperatureControlled: true,
    pickerTitle: 'Gluten-Free Cozy Dough Bucket',
    displayName: 'Cozy Dough Bucket',
    menuSection: 'buckets',
  },
  sugar_free_bucket: {
    prices: { bucket: 65.0 },
    flavors: STANDARD_FLAVORS,
    sizes: ['bucket'],
    temperatureControlled: true,
    pickerTitle: 'Sugar-Free Cozy Dough Bucket',
    displayName: 'Cozy Dough Bucket',
    menuSection: 'buckets',
  },
  // SEASONAL products: limited-time items on the menu's "Seasonal" tab, which sits
  // right after Regular (the default tab) while at least one of these exists. Any
  // type whose name starts with `seasonal_` lands on that tab by itself (see
  // menuCategoryOf in frontend/src/constants.js), and the tab disappears when the
  // last one is removed — so adding a seasonal product is one entry here, and ending
  // the season is deleting it and redeploying. The tab is laid out like the Regular
  // one: buttons for Singles, Half Dozens and Full Dozens (the seasonal cookies, below),
  // then one for the fixed items (size 'item', such as the Jolly Bucket) at the bottom.
  //
  // Adding one also means: its photo in frontend/src/cookie-images/ and its name in
  // cookieImages.js, a row on the Nutrition page, and, if it should be on sale, a price
  // in SALE below. The Gobble Bucket ($40) was retired on 2026-11-29 and the Jolly
  // Bucket took its place. Orders already placed keep their own saved name, size detail
  // and price, so retiring an item never changes them.
  //
  // Seasonal cookies: extra flavors sold as a single, half dozen and full dozen, at the
  // standard cookie prices (regular AND sale: see SALE below). They are ordinary cookies
  // in every other way, so they count toward shipping box sizes and can be shipped.
  seasonal_cookie: {
    prices: { ...STANDARD_PRICES },
    flavors: SEASONAL_COOKIE_FLAVORS,
    sizes: ['single', 'half_dozen', 'full_dozen'],
  },
  // A fixed seasonal item (size 'item'): `prices.item` is its price, `itemLabel` is the
  // detail shown next to its name in the cart, receipts and staff screens, and
  // `description` is the line under its name on the menu. It stays out of cookie counts
  // (no physicalCookieUnits), like a bucket.
  //
  // Jolly Bucket: a bucket with a FIXED mix of 20 mini chocolate chip, sugar and monster
  // cookies — nothing for the customer to choose, so it is an ordinary menu card (not the
  // flavor-picker card the Cozy Dough Buckets use). It does NOT need refrigeration, but the shop doesn't ship buckets, so it is
  // `pickupOnly` (an order containing it can't be shipped; the card says "Pickup Only").
  // It stays out of cookie counts (no physicalCookieUnits): it is never shipped, so no
  // box size depends on it. Its $30 is its price: it is not part of the Christmas Sale.
  seasonal_jolly_bucket: {
    prices: { item: 30.0 },
    flavors: ['Jolly Bucket'],
    sizes: ['item'],
    // Detail shown next to its name in the cart, receipts and staff screens.
    itemLabel: 'Chocolate Chip, Sugar & Monster',
    // The line under its name on the menu.
    description: 'A mix of 20 mini chocolate chip, sugar, and monster cookies.',
    pickupOnly: true,
    // Shows its own price on the card, like Cozy Rolls, instead of a tier heading.
    priceOnCard: true,
  },
  // Gluten-free/sugar-free: same flavor lineup as standard/special, no
  // premium tier, and only ever sold as a whole batch. The batch-only `sizes`
  // here is what the PRODUCTS catalog in index.js is built from, and checkout
  // only accepts products that exist in that catalog — so a gluten-free or
  // sugar-free single/half/full dozen can't be ordered even by a hand-crafted
  // request, not just hidden in the UI.
  gluten_free_standard: {
    prices: { batch: BATCH_PRICE_STANDARD },
    flavors: STANDARD_FLAVORS,
    sizes: ['batch'],
  },
  gluten_free_special: {
    prices: { batch: BATCH_PRICE_SPECIAL },
    flavors: SPECIAL_FLAVORS,
    sizes: ['batch'],
    cookiesPerBatch: SPECIAL_BATCH_COOKIES,
  },
  sugar_free_standard: {
    prices: { batch: BATCH_PRICE_STANDARD },
    flavors: STANDARD_FLAVORS,
    sizes: ['batch'],
  },
  sugar_free_special: {
    prices: { batch: BATCH_PRICE_SPECIAL },
    flavors: SPECIAL_FLAVORS,
    sizes: ['batch'],
    cookiesPerBatch: SPECIAL_BATCH_COOKIES,
  },
};

// CHRISTMAS SALE (started 2026-11-28).
//
// While `active` is true, every product listed in `prices` below is sold at its sale
// price. The regular prices stay exactly where they are in TYPES above, untouched.
//   - A customer is charged the sale price (Cookie.price). The menu shows the regular price
//     struck through, the sale price next to it, and a "Sale" marker (Cookie.regularPrice
//     and Cookie.onSale are sent to the website for that).
//   - A saved order keeps the price that was actually paid, so the sale ending later never
//     changes an old order, receipt or the Sales page.
//   - Reward point costs still come from the REGULAR prices (rewards/catalog.js reads TYPES
//     directly), so the sale does not change what a reward costs.
//   - The minimum order is the price of a standard half dozen (see minimumOrderSubtotal in
//     checkout/rules.js), so it is $10.00 during the sale and $12.00 again once it ends. The
//     1-point-per-dollar earnings work on what is paid, so they follow the sale prices too.
//   - Anything not listed here is not on sale: the Special tier (deliberately, since
//     2026-11-29), the Jolly Bucket, and any new item until a price is added.
//
// TO END THE SALE: set `active` to false (or remove entries) and redeploy the backend. To
// start a different sale later, change `label` and `prices`. Each sale price must be lower
// than the regular price, or that item is simply treated as not on sale.
//
// The seasonal cookies are priced at the standard rate in both places: if the standard prices
// change, change STANDARD_PRICES / STANDARD_SALE_PRICES and the seasonal cookies follow.
//
// TO MAKE THE SALE PRICES PERMANENT instead: copy these prices into `prices` in TYPES above
// (they become the regular prices), then set `active` to false. The strike-throughs and "Sale"
// markers disappear, and the minimum order (the standard half dozen's price) stays $10.00.
// One thing changes with them: reward point costs are worked out from the regular prices (25
// points per dollar, rewards/catalog.js), so rewards for items on sale get cheaper, e.g. a
// standard dozen 600 -> 475 points and a premium dozen 2100 -> 1800 (the standard single
// stays pinned at 50). Decide whether that is wanted BEFORE doing it, and pin the costs in
// rewards/catalog.js if it is not. The tests' regular-price expectations will need the new
// numbers too.
const STANDARD_SALE_PRICES = { single: 2.0, half_dozen: 10.0, full_dozen: 19.0 };

export const SALE = {
  active: true,
  label: 'Christmas Sale',
  prices: {
    standard: { ...STANDARD_SALE_PRICES },
    // The seasonal cookies are priced like standard cookies, so they share its sale prices.
    seasonal_cookie: { ...STANDARD_SALE_PRICES },
    premium: { single: 6.0, half_dozen: 36.0, full_dozen: 72.0 },
    cozy_rolls: { cozy_rolls: 25.0 },
    // The regular Cozy Dough Bucket (the gluten-free / sugar-free buckets are below).
    bucket: { bucket: 45.0 },
    gluten_free_bucket: { bucket: 55.0 },
    sugar_free_bucket: { bucket: 55.0 },
    gluten_free_standard: { batch: 70.0 },
    sugar_free_standard: { batch: 70.0 },
    gluten_free_special: { batch: 80.0 },
    sugar_free_special: { batch: 80.0 },
  },
};

// Used by Order.js's requiresExtendedPickupNotice and by the staff
// confirm-pickup endpoint in index.js (which works off a persisted order
// record, not a live Cookie instance) — one shared definition of "is this
// item gluten-free/sugar-free" for both.
export function isDietaryRestrictedType(type) {
  return type?.startsWith('gluten_free') || type?.startsWith('sugar_free');
}

// Same marker shown on the frontend (menu/cart/checkout — see dietaryMarker
// in frontend/src/constants.js), reused server-side for order-confirmation
// emails (see buildOrderTableHtml/buildOrderTableText in email/format.js).
export function dietaryMarker(type) {
  if (type?.startsWith('gluten_free')) return 'GF';
  if (type?.startsWith('sugar_free')) return 'SF';
  return null;
}

const SIZE_LABELS = {
  single: 'Single',
  half_dozen: 'Half Dozen',
  full_dozen: 'Full Dozen',
  batch: 'Batch',
  cozy_rolls: 'Set of 4',
  // Only a validity key — a bucket's displayed size is its flavor (see the
  // sizeLabel getter), so this text is never shown.
  bucket: 'Bucket',
  // Only a validity key too — a fixed (seasonal) item's displayed detail is its
  // type's itemLabel (see the sizeLabel getter).
  item: 'Item',
};

// These flavors contain dairy/fresh fillings that need refrigeration, so they
// can only be picked up, never shipped.
export const TEMPERATURE_CONTROLLED_FLAVORS = new Set([
  'Strawberry Cheesecake',
  'Oatmeal Cream Pie',
]);

export class Cookie {
  static TYPES = TYPES;

  // A product's id is derived from what it *is* (type + flavor + size), never
  // from where it happens to fall in the catalog. A positional counter used to
  // stand in here, which meant adding, removing or reordering any product
  // renumbered everything after it — so a cart or open browser tab holding
  // ids from before a deploy would silently resolve to different products
  // afterward. With this, an id keeps meaning the same product for as long as
  // that product exists (and simply stops resolving if it's removed).
  // URL-safe on purpose: it's used in /api/products/:id/set-sold-out.
  static idFor(type, flavor, size) {
    const slug = flavor
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return `${type}:${slug}:${size}`;
  }

  constructor(type, flavor, size) {
    const typeInfo = TYPES[type];
    if (!typeInfo) {
      throw new Error(`Unknown cookie type: ${type}`);
    }
    if (!typeInfo.flavors.includes(flavor)) {
      throw new Error(`"${flavor}" is not a valid ${type} flavor.`);
    }
    if (!SIZE_LABELS[size]) {
      throw new Error(`Unknown cookie size: ${size}`);
    }

    this.id = Cookie.idFor(type, flavor, size);
    this.type = type;
    // The size key ('single', 'half_dozen', 'batch', ...), which is also how the price
    // tables (TYPES and SALE) are keyed.
    this.size = size;
    // `flavor` is the item's display name (the real flavor for ordinary
    // cookies); `baseFlavor` always holds the actual flavor, which only
    // differs for buckets — see the bucket type's displayName above.
    this.flavor = typeInfo.displayName ?? flavor;
    this.baseFlavor = flavor;
    // True for all three bucket types. The menu's "Buckets" section then
    // shows only the regular one — the gluten-free/sugar-free buckets are
    // placed on their own tabs, by type name (see menuCategoryOf in
    // frontend/src/constants.js and MenuContent.jsx).
    this.is_in_buckets = typeInfo.menuSection === 'buckets';
    this.is_temperature_controlled =
      TEMPERATURE_CONTROLLED_FLAVORS.has(flavor) || typeInfo.temperatureControlled === true;
    // Can't be shipped, for any reason: it needs refrigeration (temperature
    // controlled, which always means pickup only) or the shop simply doesn't ship it
    // (`pickupOnly` on the type, e.g. a seasonal bucket). An order holding such an
    // item can only be a pickup order — see requiresPickup in Order.js. The menu
    // card tells the two apart: "Temperature Controlled: Pickup Required" versus
    // plain "Pickup Only".
    this.is_pickup_only = this.is_temperature_controlled || typeInfo.pickupOnly === true;
    // Staff-toggled via POST /api/products/:id/set-sold-out in index.js —
    // lives only on this in-memory catalog entry, so it resets to false
    // whenever the backend restarts.
    this.is_sold_out = false;

    this.is_single = false;
    this.is_half_dozen = false;
    this.is_full_dozen = false;
    this.is_batch = false;
    this.is_bucket = false;
    this.is_cozy_rolls = false;
    this.is_item = false;
    this.showSizeOnMenu = typeInfo.showSizeOnMenu === true;
    // The line under the product's name on the menu card, if the type has one.
    this.menuDescription = typeInfo.description ?? null;
    // How the menu draws this product (see the type definitions above): a
    // price on its own card, and/or grouped into a flavor-picker card.
    this.priceOnCard = typeInfo.priceOnCard === true;
    this.pickerTitle = typeInfo.pickerTitle ?? null;
    if (size === 'single') this.is_single = true;
    else if (size === 'half_dozen') this.is_half_dozen = true;
    else if (size === 'full_dozen') this.is_full_dozen = true;
    else if (size === 'batch') {
      this.is_batch = true;
      // Bypasses Order.js's is_single/half/full-dozen fallback chain
      // entirely — see physicalCookieCount's `physicalCookieUnits !==
      // undefined` check there (the same mechanism reward bundles use).
      this.physicalCookieUnits = typeInfo.cookiesPerBatch ?? UNITS_PER_SIZE.batch;
    } else if (size === 'cozy_rolls') {
      // No physicalCookieUnits: a set of rolls is its own item, not
      // individual cookies, so it stays out of every cookie-count tally.
      this.is_cozy_rolls = true;
    } else if (size === 'bucket') {
      // Deliberately no physicalCookieUnits: a bucket is its own item, not
      // individual cookies, so it stays out of every cookie-count tally
      // (shipping box size — moot, it's pickup-only — and the Sales page's
      // cookies-per-flavor ranking). It still counts normally as an item.
      this.is_bucket = true;
    } else if (size === 'item') {
      // A fixed seasonal product (see the seasonal_* types above): its own item,
      // not individual cookies, so — like a bucket — no physicalCookieUnits.
      this.is_item = true;
    }
  }

  // What this item costs on the regular menu: depends on both the type and which size
  // flag is set, per the per-type/per-size price table above. Rewards are priced from
  // this too (see rewards/catalog.js), whether or not a sale is on.
  get regularPrice() {
    const prices = TYPES[this.type].prices;
    if (this.is_single) return prices.single;
    if (this.is_half_dozen) return prices.half_dozen;
    if (this.is_full_dozen) return prices.full_dozen;
    if (this.is_batch) return prices.batch;
    if (this.is_bucket) return prices.bucket;
    if (this.is_cozy_rolls) return prices.cozy_rolls;
    if (this.is_item) return prices.item;
    return 0;
  }

  // This item's Christmas Sale price, or undefined when it is not part of the sale.
  get salePrice() {
    return SALE.prices[this.type]?.[this.size];
  }

  // On sale right now: the sale is switched on, this item has a sale price, and it really
  // is lower than the regular one.
  get onSale() {
    return SALE.active && this.salePrice !== undefined && this.salePrice < this.regularPrice;
  }

  // What a customer pays right now: the sale price while the sale is on, otherwise the
  // regular price. This is the price the server charges and the one saved on an order.
  get price() {
    return this.onSale ? this.salePrice : this.regularPrice;
  }

  get sizeLabel() {
    if (this.is_single) return SIZE_LABELS.single;
    if (this.is_half_dozen) return SIZE_LABELS.half_dozen;
    if (this.is_full_dozen) return SIZE_LABELS.full_dozen;
    if (this.is_batch) return SIZE_LABELS.batch;
    // A bucket's "size" detail is its flavor, so it reads "Cozy Dough Bucket
    // (Monster)" wherever flavor + sizeLabel are shown together.
    if (this.is_bucket) return this.baseFlavor;
    if (this.is_cozy_rolls) return SIZE_LABELS.cozy_rolls;
    // A fixed seasonal item reads "<its name> (<its itemLabel>)" wherever name +
    // sizeLabel are shown together.
    if (this.is_item) return TYPES[this.type].itemLabel ?? SIZE_LABELS.item;
    return null;
  }

  // price/sizeLabel are getters (not own properties), so without this they'd
  // be dropped by JSON.stringify/res.json.
  toJSON() {
    return {
      id: this.id,
      type: this.type,
      flavor: this.flavor,
      baseFlavor: this.baseFlavor,
      is_temperature_controlled: this.is_temperature_controlled,
      is_pickup_only: this.is_pickup_only,
      is_sold_out: this.is_sold_out,
      is_single: this.is_single,
      is_half_dozen: this.is_half_dozen,
      is_full_dozen: this.is_full_dozen,
      is_batch: this.is_batch,
      is_bucket: this.is_bucket,
      is_cozy_rolls: this.is_cozy_rolls,
      is_item: this.is_item,
      menuDescription: this.menuDescription,
      menuSizeNote: this.showSizeOnMenu ? this.sizeLabel : null,
      priceOnCard: this.priceOnCard,
      pickerTitle: this.pickerTitle,
      is_in_buckets: this.is_in_buckets,
      physicalCookieUnits: this.physicalCookieUnits,
      price: this.price,
      // For the menu's sale display: the regular price to strike through (null when the
      // item is not on sale) and the marker's wording.
      onSale: this.onSale,
      regularPrice: this.onSale ? this.regularPrice : null,
      saleLabel: this.onSale ? SALE.label : null,
      sizeLabel: this.sizeLabel,
    };
  }
}
