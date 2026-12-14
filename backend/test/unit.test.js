// Unit tests for the backend's business rules: menu items, orders and carts,
// checkout rules, reward points, the pickup notice, the customer emails, rate
// limits and the small format checks.
//
// Run them with `npm test` (from backend/). They use Node's built-in test runner,
// so there is nothing to install, and they never touch the network, AWS,
// DynamoDB, Stripe or a real inbox: every test works on plain in-memory objects.
//
// Keep each `it` a single check of one rule (several assertions are fine) and
// avoid loops that create tests, so the summary's test count stays meaningful.

import { describe, it, mock, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadSoldOutIds, saveSoldOutIds } from '../menu/soldOut.js';

import { Cookie, SALE, isDietaryRestrictedType, dietaryMarker } from '../models/Cookie.js';
import { Order } from '../models/Order.js';
import { Cart } from '../models/Cart.js';
import { minimumOrderError, minimumOrderSubtotal, rewardsBalanceError } from '../checkout/rules.js';
import { REWARDS_CATALOG, getReward } from '../rewards/catalog.js';
import { allocateEarnedPoints, allocateSpentPoints, pointsToReverse } from '../rewards/points.js';
import { PICKUP_NOTICE_VERSION, PICKUP_NOTICES } from '../pickup/notice.js';
import {
  formatMoney,
  escapeHtml,
  formatAddressLines,
  pickupAddressLine,
  formatPickupDateTime,
  isRewardItem,
  rewardPointsFor,
  buildOrderTableText,
  buildOrderTableHtml,
} from '../email/format.js';
import { buildReceiptEmail } from '../email/receipt.js';
import { buildStatusChangeEmail, buildRefundEmail, buildPickupTimeEmail } from '../email/orderStatusEmail.js';
import { normalizeTrackingNumber } from '../shipping/tracking.js';
import { buildFreeOrderRecords, CHECKOUT_KEY_RE } from '../checkout/freeCheckout.js';
import { orderSetFields, missingSetMemberIds } from '../checkout/orderSet.js';
import { groupIntoOrderSets, openOrderSets, orderSetLabel } from '../../frontend/src/orderSets.js';
import { parseDay, endOfDay, startOfToday, middayOf } from '../sales/day.js';
import { toDateKey, parseDateKey, shiftDateKey, todayKey } from '../../frontend/src/dateKeys.js';
import { isAddressUnverified } from '../../frontend/src/unverifiedAddress.js';
// A plain helper from the website's code (no React, no imports), tested here with the rest.
import { buildBillingDetails } from '../../frontend/src/stripe/billingDetails.js';
import { PAYMENT_ELEMENT_OPTIONS } from '../../frontend/src/stripe/paymentElementOptions.js';
import { minimumOrderSubtotal as websiteMinimum } from '../../frontend/src/constants.js';
import {
  EMAIL_RE,
  ZIP_RE,
  STATE_RE,
  PICKUP_DATE_RE,
  PICKUP_TIME_RE,
  PICKUP_OPEN_MINUTES,
  PICKUP_CLOSE_MINUTES,
  PICKUP_ADDRESS,
  SHIPPING_FEE_MEDIUM,
  SHIPPING_FEE_LARGE,
  EMAIL_VERIFICATION_RATE_LIMIT_MAX_CALLS_DEFAULT,
  EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS_DEFAULT,
  IP_RATE_LIMIT_MAX_CALLS_DEFAULT,
  IP_RATE_LIMIT_WINDOW_MS_DEFAULT,
} from '../constants.js';

// The Christmas Sale is switched on in the real catalog (see SALE in models/Cookie.js). Nearly
// everything below is about the regular menu and the rules around it, so these tests run with
// the sale OFF; the "Christmas sale" tests further down switch it on for their own duration with
// withSale() and always put it back.
SALE.active = false;
function withSale(check) {
  SALE.active = true;
  try {
    return check();
  } finally {
    SALE.active = false;
  }
}

// These modules read their limits from the environment when they load, so make
// sure a developer's own settings can't change what the tests expect.
for (const name of [
  'EMAIL_VERIFICATION_RATE_LIMIT_MAX_CALLS',
  'EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS',
  'IP_RATE_LIMIT_MAX_CALLS',
  'IP_RATE_LIMIT_WINDOW_MS',
  'GOOGLE_ADDRESS_VALIDATION_API_KEY',
  'GOOGLE_ADDRESS_VALIDATION_URL',
  'GOOGLE_ADDRESS_DAILY_LIMIT',
]) {
  delete process.env[name];
}
const { checkEmailSendRateLimit } = await import('../email/rateLimit.js');
const { checkIpRateLimit } = await import('../shipping/ipRateLimit.js');
const { validateAddress } = await import('../shipping/addressCheck.js');
const { parseAddressList, fromHeader, staffRecipients } = await import('../email/ses.js');

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const cookie = (type, flavor, size) => new Cookie(type, flavor, size);

// A stand-in seasonal item that exists only in these tests, so the seasonal machinery stays
// tested whatever is (or is not) in season. Same shape as a real Cookie.TYPES entry.
const STAND_IN = 'seasonal_test_item';
Cookie.TYPES[STAND_IN] = {
  prices: { item: 40.0 },
  flavors: ['Test Season Bucket'],
  sizes: ['item'],
  itemLabel: 'Assorted Test Flavors',
  description: 'A seasonal item used only by the tests.',
  pickupOnly: true,
  priceOnCard: true,
};
const seasonalItem = () => cookie(STAND_IN, 'Test Season Bucket', 'item');

// A redeemed reward the way checkout folds it into an order (see backend/index.js).
function rewardItem(overrides = {}) {
  return {
    id: 'reward-standard-dozen',
    type: 'standard',
    flavor: 'Standard Dozen: Monster',
    sizeLabel: 'Dozen',
    price: 0,
    isReward: true,
    pointsCost: 600,
    is_temperature_controlled: false,
    physicalCookieUnits: 12,
    ...overrides,
  };
}

function orderOf(...entries) {
  const order = new Order();
  for (const [product, qty = 1] of entries) order.addCookie(product, qty);
  return order;
}

// An order as it is saved and handed to the email builders.
function savedOrder(overrides = {}) {
  return {
    items: [
      {
        id: 'standard:chocolate-chip:half_dozen',
        type: 'standard',
        flavor: 'Chocolate Chip',
        sizeLabel: 'Half Dozen',
        price: 12,
        qty: 1,
      },
    ],
    subtotal: 12,
    total: 12,
    status: 'placed',
    fulfillment: { method: 'pickup', pickupDate: '2026-11-20', pickupTime: '17:00' },
    ...overrides,
  };
}

const CONTACT = { firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com' };

// ---------------------------------------------------------------------------
// Menu items (models/Cookie.js)
// ---------------------------------------------------------------------------

describe('Cookie (menu items)', () => {
  it('builds a URL-safe id from what the product is, not where it sits in the catalog', () => {
    assert.equal(Cookie.idFor('standard', 'Chocolate Chip', 'half_dozen'), 'standard:chocolate-chip:half_dozen');
    assert.equal(Cookie.idFor('standard', 'M&M', 'single'), 'standard:m-m:single');
    assert.equal(Cookie.idFor('premium', 'Oatmeal Cream Pie', 'full_dozen'), 'premium:oatmeal-cream-pie:full_dozen');
    assert.equal(cookie('special', 'Brownie', 'single').id, 'special:brownie:single');
    assert.equal(cookie('special', 'Brownie', 'single').id, cookie('special', 'Brownie', 'single').id);
  });

  it('refuses an unknown type, a flavor the type does not offer, and an unknown size', () => {
    assert.throws(() => cookie('mystery', 'Chocolate Chip', 'single'), /Unknown cookie type/);
    assert.throws(() => cookie('special', 'Chocolate Chip', 'single'), /not a valid special flavor/);
    assert.throws(() => cookie('standard', 'Chocolate Chip', 'giant'), /Unknown cookie size/);
  });

  it('prices each type and size from the menu price table', () => {
    assert.equal(cookie('standard', 'Monster', 'single').price, 2.5);
    assert.equal(cookie('standard', 'Monster', 'half_dozen').price, 12);
    assert.equal(cookie('standard', 'Monster', 'full_dozen').price, 24);
    assert.equal(cookie('special', 'Brownie', 'single').price, 3);
    assert.equal(cookie('special', 'Brownie', 'half_dozen').price, 18);
    assert.equal(cookie('special', 'Brownie', 'full_dozen').price, 36);
    assert.equal(cookie('premium', 'Oatmeal Cream Pie', 'single').price, 7);
    assert.equal(cookie('cozy_rolls', 'Cozy Rolls', 'cozy_rolls').price, 32);
  });

  it('sells gluten-free and sugar-free only as a batch: 29 cookies for a standard one, 19 for a special one', () => {
    const gf = cookie('gluten_free_standard', 'Monster', 'batch');
    const gfSpecial = cookie('gluten_free_special', 'Brownie', 'batch');
    const sf = cookie('sugar_free_standard', 'Butter', 'batch');
    const sfSpecial = cookie('sugar_free_special', 'Strawberry Cheesecake', 'batch');
    assert.equal(gf.price, 80);
    assert.equal(gfSpecial.price, 95);
    assert.equal(sf.price, 80);
    assert.equal(gf.sizeLabel, 'Batch');
    assert.equal(gf.is_batch, true);
    assert.equal(gf.physicalCookieUnits, 29);
    assert.equal(sf.physicalCookieUnits, 29);
    assert.equal(gfSpecial.physicalCookieUnits, 19);
    assert.equal(sfSpecial.physicalCookieUnits, 19);
    // The website gets the count with the product, for its batch notice and shipping preview.
    assert.equal(gfSpecial.toJSON().physicalCookieUnits, 19);
  });

  it('names a Cozy Dough Bucket by its type and shows the flavor as its detail', () => {
    const bucket = cookie('bucket', 'Monster', 'bucket');
    assert.equal(bucket.flavor, 'Cozy Dough Bucket');
    assert.equal(bucket.baseFlavor, 'Monster');
    assert.equal(bucket.sizeLabel, 'Monster');
    assert.equal(bucket.price, 55);
    assert.equal(bucket.is_in_buckets, true);
    // A bucket is its own item, so it stays out of every cookie count.
    assert.equal(bucket.physicalCookieUnits, undefined);
  });

  it('no longer offers the Gobble Bucket, and has the seasonal cookies and the Jolly Bucket as its seasonal products', () => {
    assert.equal(Cookie.TYPES.seasonal_gobble_bucket, undefined);
    assert.throws(() => cookie('seasonal_gobble_bucket', 'Gobble Bucket', 'item'), /Unknown cookie type/);
    // The website shows the Seasonal tab while a seasonal_ type exists. Update this when the season changes.
    const realSeasonal = Object.keys(Cookie.TYPES).filter((type) => type.startsWith('seasonal_') && type !== STAND_IN);
    assert.deepEqual(realSeasonal, ['seasonal_cookie', 'seasonal_jolly_bucket']);
    assert.ok(!Object.values(Cookie.TYPES).some((info) => info.flavors.includes('Gobble Bucket')));
  });

  it('sells the seasonal flavors as a single, half dozen and full dozen at the standard cookie prices, sale on or off', () => {
    const flavors = ['Chocolate Peppermint', 'Sugar', 'Gingerbread', 'Peanut Butter Blossom'];
    assert.deepEqual(Cookie.TYPES.seasonal_cookie.flavors, flavors);
    assert.deepEqual(Cookie.TYPES.seasonal_cookie.sizes, ['single', 'half_dozen', 'full_dozen']);
    const priceOf = (type, flavor, size) => cookie(type, flavor, size).price;
    const same = () => {
      for (const flavor of flavors) {
        for (const size of ['single', 'half_dozen', 'full_dozen']) {
          const seasonal = cookie('seasonal_cookie', flavor, size);
          const standard = cookie('standard', 'Monster', size);
          assert.deepEqual([seasonal.price, seasonal.regularPrice, seasonal.onSale], [standard.price, standard.regularPrice, standard.onSale], `${flavor} ${size}`);
        }
      }
    };
    same(); // regular prices: $2.50 / $12 / $24
    assert.deepEqual(['single', 'half_dozen', 'full_dozen'].map((size) => priceOf('seasonal_cookie', 'Gingerbread', size)), [2.5, 12, 24]);
    withSale(() => {
      same(); // sale prices: $2 / $10 / $19
      assert.deepEqual(['single', 'half_dozen', 'full_dozen'].map((size) => priceOf('seasonal_cookie', 'Gingerbread', size)), [2, 10, 19]);
    });
    // Ordinary cookies: they count toward shipping boxes, can be shipped, and are not a fixed item.
    const half = cookie('seasonal_cookie', 'Sugar', 'half_dozen');
    assert.equal(orderOf([half, 2]).physicalCookieCount, 12);
    assert.equal(orderOf([half, 2]).requiresPickup, false);
    assert.equal(half.is_item, false);
    assert.equal(half.id, 'seasonal_cookie:sugar:half_dozen');
  });

  it('sells the Jolly Bucket at $30, pickup only, with its note about the 20 mini cookies, sale on or off', () => {
    const check = () => {
      const jolly = cookie('seasonal_jolly_bucket', 'Jolly Bucket', 'item');
      assert.equal(jolly.price, 30);
      assert.equal(jolly.onSale, false);
      assert.equal(jolly.toJSON().regularPrice, null);
      assert.equal(jolly.menuDescription, 'A mix of 20 mini chocolate chip, sugar, and monster cookies.');
      assert.equal(jolly.sizeLabel, 'Chocolate Chip, Sugar & Monster');
      assert.equal(jolly.is_pickup_only, true);
      assert.equal(jolly.is_temperature_controlled, false);
      assert.equal(jolly.priceOnCard, true);
      assert.equal(jolly.physicalCookieUnits, undefined);
    };
    check();
    withSale(check);
  });

  it('describes a seasonal item the way the menu shows it', () => {
    const item = seasonalItem();
    assert.equal(item.id, 'seasonal_test_item:test-season-bucket:item');
    assert.equal(item.price, 40);
    assert.equal(item.sizeLabel, 'Assorted Test Flavors');
    assert.equal(item.menuDescription, 'A seasonal item used only by the tests.');
    assert.equal(item.is_item, true);
    assert.equal(item.priceOnCard, true);
    assert.equal(item.is_sold_out, false);
    // Not individual cookies, so no box size depends on it.
    assert.equal(item.physicalCookieUnits, undefined);
  });

  it('marks refrigerated items and a pickup-only seasonal item as pickup only, and ordinary cookies as shippable', () => {
    const item = seasonalItem();
    // Not refrigerated, but the shop does not ship it.
    assert.equal(item.is_temperature_controlled, false);
    assert.equal(item.is_pickup_only, true);

    for (const refrigerated of [
      cookie('special', 'Strawberry Cheesecake', 'half_dozen'),
      cookie('premium', 'Oatmeal Cream Pie', 'single'),
      cookie('cozy_rolls', 'Cozy Rolls', 'cozy_rolls'),
      cookie('bucket', 'Butter', 'bucket'),
    ]) {
      assert.equal(refrigerated.is_temperature_controlled, true, refrigerated.id);
      assert.equal(refrigerated.is_pickup_only, true, refrigerated.id);
    }

    const plain = cookie('standard', 'Chocolate Chip', 'full_dozen');
    assert.equal(plain.is_temperature_controlled, false);
    assert.equal(plain.is_pickup_only, false);
  });

  it('includes its computed price and size label when sent as JSON', () => {
    const json = JSON.parse(JSON.stringify(cookie('special', 'Brownie', 'half_dozen')));
    assert.equal(json.price, 18);
    assert.equal(json.sizeLabel, 'Half Dozen');
    assert.equal(json.is_half_dozen, true);
    assert.equal(json.is_pickup_only, false);
    assert.equal(json.menuDescription, null);
  });

  it('recognises gluten-free and sugar-free types and gives them their GF / SF marker', () => {
    assert.equal(isDietaryRestrictedType('gluten_free_bucket'), true);
    assert.equal(isDietaryRestrictedType('sugar_free_special'), true);
    assert.equal(isDietaryRestrictedType('standard'), false);
    assert.ok(!isDietaryRestrictedType(undefined));
    assert.equal(dietaryMarker('gluten_free_standard'), 'GF');
    assert.equal(dietaryMarker('sugar_free_bucket'), 'SF');
    assert.equal(dietaryMarker('premium'), null);
    assert.equal(dietaryMarker(undefined), null);
  });

  it('builds every product in the catalog with a unique id and a price above zero', () => {
    const ids = new Set();
    let count = 0;
    for (const [type, info] of Object.entries(Cookie.TYPES)) {
      for (const flavor of info.flavors) {
        for (const size of info.sizes) {
          const product = cookie(type, flavor, size);
          assert.ok(product.price > 0, `${product.id} has no price`);
          ids.add(product.id);
          count++;
        }
      }
    }
    assert.equal(ids.size, count, 'two products share an id');
    assert.ok(count >= 90, `expected the full menu, found ${count} products`);
  });
});

// ---------------------------------------------------------------------------
// Orders and carts (models/Order.js, models/Cart.js)
// ---------------------------------------------------------------------------

describe('Order', () => {
  it('merges the same product into one line and totals price times quantity', () => {
    const half = cookie('standard', 'Monster', 'half_dozen');
    const single = cookie('special', 'Brownie', 'single');
    const order = new Order();
    order.addCookie(half);
    order.addCookie(half, 2);
    order.addCookie(single);
    assert.equal(order.items.length, 2);
    assert.equal(order.items[0].qty, 3);
    assert.equal(order.total, 3 * 12 + 3); // three half dozens at $12 and one special single at $3
  });

  it('counts physical cookies by box size, and leaves buckets, rolls and seasonal items out', () => {
    const order = orderOf(
      [cookie('standard', 'Monster', 'single'), 1], // 1
      [cookie('standard', 'Monster', 'half_dozen'), 2], // 12
      [cookie('standard', 'Monster', 'full_dozen'), 1], // 12
      [cookie('gluten_free_standard', 'Monster', 'batch'), 1], // 29
      [cookie('bucket', 'Monster', 'bucket'), 2], // not cookies
      [cookie('cozy_rolls', 'Cozy Rolls', 'cozy_rolls'), 1], // not cookies
      [seasonalItem(), 3] // not cookies
    );
    assert.equal(order.physicalCookieCount, 1 + 12 + 12 + 29);
  });

  it('counts a redeemed reward by its own cookie total instead of its quantity', () => {
    const order = orderOf([rewardItem({ physicalCookieUnits: 24 }), 1]);
    assert.equal(order.physicalCookieCount, 24);
  });

  it('charges the medium shipping fee up to 36 cookies and the large fee above that', () => {
    const threeDozen = cookie('standard', 'Monster', 'full_dozen');
    const order = orderOf([threeDozen, 3]); // exactly 36
    assert.equal(order.physicalCookieCount, 36);
    assert.equal(order.shippingFee, SHIPPING_FEE_MEDIUM);
    assert.equal(SHIPPING_FEE_MEDIUM, 24);

    order.addCookie(cookie('standard', 'Monster', 'single')); // 37
    assert.equal(order.physicalCookieCount, 37);
    assert.equal(order.shippingFee, SHIPPING_FEE_LARGE);
    assert.equal(SHIPPING_FEE_LARGE, 30);
  });

  it('sizes the shipping box by what a batch really holds', () => {
    const dozen = cookie('standard', 'Monster', 'full_dozen');
    const special = orderOf([cookie('gluten_free_special', 'Brownie', 'batch'), 1], [dozen, 1]);
    assert.equal(special.physicalCookieCount, 19 + 12);
    assert.equal(special.shippingFee, SHIPPING_FEE_MEDIUM);
    const standard = orderOf([cookie('gluten_free_standard', 'Monster', 'batch'), 1], [dozen, 1]);
    assert.equal(standard.physicalCookieCount, 29 + 12);
    assert.equal(standard.shippingFee, SHIPPING_FEE_LARGE);
    // Two special batches (38) are still over the medium box.
    assert.equal(orderOf([cookie('sugar_free_special', 'Brownie', 'batch'), 2]).shippingFee, SHIPPING_FEE_LARGE);
  });

  it('requires pickup when any item is refrigerated or pickup only, but not for ordinary cookies', () => {
    const plain = cookie('standard', 'Monster', 'half_dozen');
    const item = seasonalItem();
    const rolls = cookie('cozy_rolls', 'Cozy Rolls', 'cozy_rolls');
    assert.equal(orderOf([plain, 2]).requiresPickup, false);
    assert.equal(orderOf([item, 1]).requiresPickup, true);
    assert.equal(orderOf([rolls, 1]).requiresPickup, true);
    // One pickup-only item makes the whole order pickup only.
    assert.equal(orderOf([plain, 1], [item, 1]).requiresPickup, true);
    // A redeemed reward carries only the refrigeration flag, and that is enough.
    assert.equal(orderOf([rewardItem({ is_temperature_controlled: true }), 1]).requiresPickup, true);
  });

  it('asks for extended pickup notice for gluten-free and sugar-free items, and knows when it holds a reward', () => {
    assert.equal(orderOf([cookie('gluten_free_standard', 'Monster', 'batch'), 1]).requiresExtendedPickupNotice, true);
    assert.equal(orderOf([cookie('sugar_free_special', 'Brownie', 'batch'), 1]).requiresExtendedPickupNotice, true);
    assert.equal(orderOf([cookie('standard', 'Monster', 'single'), 1]).requiresExtendedPickupNotice, false);

    assert.equal(orderOf([cookie('standard', 'Monster', 'single'), 1]).hasReward, false);
    assert.equal(orderOf([rewardItem(), 1]).hasReward, true);
  });

  it('saves reward details only on reward lines when turned into JSON', () => {
    const order = orderOf([cookie('standard', 'Monster', 'half_dozen'), 2], [rewardItem(), 1]);
    const json = order.toJSON();
    assert.equal(json.orderId, order.id);
    assert.equal(json.total, 24);
    const [paid, reward] = json.items;
    assert.equal(paid.qty, 2);
    assert.equal(paid.price, 12);
    assert.equal('isReward' in paid, false);
    assert.equal(reward.isReward, true);
    assert.equal(reward.pointsCost, 600);
    assert.equal(reward.price, 0);
  });
});

describe('Cart', () => {
  it('adds up its orders and reports each order with the grand total', () => {
    const cart = new Cart();
    cart.addOrder(orderOf([cookie('standard', 'Monster', 'half_dozen'), 1])); // 12
    cart.addOrder(orderOf([cookie('special', 'Brownie', 'full_dozen'), 1])); // 36
    assert.equal(cart.grandTotal, 48);
    const json = cart.toJSON();
    assert.equal(json.grandTotal, 48);
    assert.equal(json.orders.length, 2);
    assert.notEqual(json.orders[0].orderId, json.orders[1].orderId);
  });
});

// ---------------------------------------------------------------------------
// Checkout rules (checkout/rules.js)
// ---------------------------------------------------------------------------

describe('Checkout rules', () => {
  const cartOf = (...orders) => {
    const cart = new Cart();
    for (const order of orders) cart.addOrder(order);
    return cart;
  };

  it('rejects an order under $12 with the customer-facing message, and accepts exactly $12', () => {
    const small = cartOf(orderOf([cookie('standard', 'Monster', 'single'), 1])); // $2.50
    assert.equal(minimumOrderError(small), 'Each order must total at least $12.00, unless it redeems a reward.');
    const exact = cartOf(orderOf([cookie('standard', 'Monster', 'half_dozen'), 1])); // $12
    assert.equal(minimumOrderError(exact), null);
  });

  it('lets an order that redeems a reward through even though it is worth less than $12', () => {
    const rewardOnly = cartOf(orderOf([rewardItem(), 1])); // $0
    assert.equal(minimumOrderError(rewardOnly), null);
  });

  it('checks the minimum on every order, so one small order fails the whole cart', () => {
    const big = orderOf([cookie('standard', 'Monster', 'full_dozen'), 1]);
    const small = orderOf([cookie('standard', 'Monster', 'single'), 1]);
    assert.ok(minimumOrderError(cartOf(big, small)));
    assert.equal(minimumOrderError(cartOf(big, orderOf([cookie('standard', 'Monster', 'half_dozen'), 1]))), null);
  });

  it('allows rewards the balance covers and explains a shortfall, treating a negative or missing balance as zero', () => {
    assert.equal(rewardsBalanceError(300, 300), null);
    assert.equal(rewardsBalanceError(300, 5000), null);
    assert.equal(rewardsBalanceError(300, 120), 'You need 300 points for these rewards but have 120.');
    // Nothing to redeem means nothing to check, whatever the balance.
    assert.equal(rewardsBalanceError(0, -50), null);
    // A cancel can leave the balance negative; it is never shown as less than zero.
    assert.equal(rewardsBalanceError(50, -25), 'You need 50 points for these rewards but have 0.');
    assert.equal(rewardsBalanceError(50, NaN), 'You need 50 points for these rewards but have 0.');
    assert.equal(rewardsBalanceError(50, undefined), 'You need 50 points for these rewards but have 0.');
  });
});

// ---------------------------------------------------------------------------
// Rewards catalog and points (rewards/catalog.js, rewards/points.js)
// ---------------------------------------------------------------------------

describe('Saved sold-out switches', () => {
  const folder = mkdtempSync(path.join(tmpdir(), 'cozy-sold-out-'));
  const useFile = (name) => (process.env.SOLD_OUT_FILE = path.join(folder, name, 'sold-out.json'));
  afterEach(() => delete process.env.SOLD_OUT_FILE);

  it('is empty before anything is saved, and reads back what was saved last', () => {
    useFile('fresh');
    assert.deepEqual(loadSoldOutIds(), []);
    saveSoldOutIds(['a', 'b']);
    saveSoldOutIds(['b']);
    assert.deepEqual(loadSoldOutIds(), ['b']);
  });

  it('starts empty, rather than stopping the shop, when the file is damaged', (t) => {
    t.mock.method(console, 'error', () => {});
    const file = useFile('damaged');
    saveSoldOutIds([]);
    for (const damaged of ['["a"', '{"a":1}']) {
      writeFileSync(file, damaged);
      assert.deepEqual(loadSoldOutIds(), []);
    }
  });
});

describe('Rewards catalog', () => {
  const find = (key) => REWARDS_CATALOG.find((r) => r.key === key);

  it('lets a reward mix as many flavors as it has six-cookie portions', () => {
    const expected = {
      'standard-single': [1, 1],
      'standard-half-dozen': [6, 1],
      'standard-dozen': [12, 2],
      'standard-2dozen': [24, 4],
      'standard-3dozen': [36, 6],
      'standard-4dozen': [48, 8],
    };
    for (const [key, [cookies, flavorSlots]] of Object.entries(expected)) {
      assert.equal(find(key).cookies, cookies, `${key} cookies`);
      assert.equal(find(key).flavorSlots, flavorSlots, `${key} flavor slots`);
    }
    // Every portion is whole and never smaller than six cookies (or the whole reward when it is smaller).
    for (const r of REWARDS_CATALOG) {
      assert.equal(r.slotCookies * r.flavorSlots, r.cookies, r.key);
      assert.ok(r.slotCookies <= 6, r.key);
    }
  });

  it('costs 25 points per dollar of what the items sell for, with no exceptions', () => {
    for (const r of REWARDS_CATALOG) {
      assert.equal(r.points, Math.round(Cookie.TYPES[r.type].prices[r.size] * r.qty * 25), r.key);
    }
    assert.equal(find('standard-single').points, 63); // the $2.50 regular price, rounded up from 62.5
    assert.equal(find('special-single').points, 75);
    assert.equal(find('premium-single').points, 7 * 25);
    assert.equal(find('standard-dozen').points, 24 * 25);
    assert.equal(find('special-dozen').points, 36 * 25);
    assert.equal(find('standard-2dozen').points, 48 * 25);
    assert.equal(find('premium-2dozen').points, 168 * 25);
  });

  it('has a unique key for every reward and finds rewards by key', () => {
    const keys = REWARDS_CATALOG.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length);
    assert.equal(getReward('standard-dozen').label, 'Standard Dozen');
    assert.equal(getReward('does-not-exist'), null);
    assert.equal(getReward(undefined), null);
  });

  it('flags only the standard rewards as shippable, since special and premium may need refrigeration', () => {
    assert.equal(find('standard-3dozen').is_temperature_controlled, false);
    assert.equal(find('special-dozen').is_temperature_controlled, true);
    assert.equal(find('premium-half-dozen').is_temperature_controlled, true);
  });
});

describe('Reward points', () => {
  it('splits earned points so the shares add up to exactly what the cart earned', () => {
    // $10.50 + $10.50 earns 21 points; rounding each order alone would give 22.
    const shares = allocateEarnedPoints([10.5, 10.5], 21);
    assert.deepEqual(shares, [11, 10]);
    assert.equal(shares[0] + shares[1], 21);
    assert.deepEqual(allocateEarnedPoints([40], 40), [40]);
    assert.deepEqual(allocateEarnedPoints([], 0), []);
  });

  it('keeps the shares summing to the rounded grand total for awkward amounts', () => {
    const totals = [3.3, 3.3, 3.4];
    const shares = allocateEarnedPoints(totals, 10);
    assert.deepEqual(shares, [3, 4, 3]);
    assert.equal(shares.reduce((a, b) => a + b, 0), 10);

    const oddTotals = [12.49, 7.51, 0.4, 24.0];
    const grand = oddTotals.reduce((a, b) => a + b, 0);
    assert.equal(allocateEarnedPoints(oddTotals, grand).reduce((a, b) => a + b, 0), Math.round(grand));
  });

  it('charges each order for the rewards redeemed inside it', () => {
    const redemptions = [
      { orderIndex: 0, entry: { points: 300 } },
      { orderIndex: 2, entry: { points: 50 } },
      { orderIndex: 2, entry: { points: 75 } },
    ];
    assert.deepEqual(allocateSpentPoints(redemptions, 3), [300, 0, 125]);
    assert.deepEqual(allocateSpentPoints([], 2), [0, 0]);
  });

  it('gives points back only for a signed-in customer, and only whole positive amounts', () => {
    assert.deepEqual(pointsToReverse({ customerId: 'c1', pointsEarned: 40, pointsSpent: 600 }), { earned: 40, spent: 600 });
    assert.deepEqual(pointsToReverse({ pointsEarned: 40, pointsSpent: 600 }), { earned: 0, spent: 0 }); // guest
    assert.deepEqual(pointsToReverse({ customerId: 'c1' }), { earned: 0, spent: 0 }); // older order
    assert.deepEqual(pointsToReverse({ customerId: 'c1', pointsEarned: 2.5, pointsSpent: -10 }), { earned: 0, spent: 0 });
    assert.deepEqual(pointsToReverse(null), { earned: 0, spent: 0 });
  });
});

// ---------------------------------------------------------------------------
// Pickup notice (pickup/notice.js)
// ---------------------------------------------------------------------------

describe('Pickup notice', () => {
  it('keeps a saved wording for the version the server currently requires', () => {
    assert.match(PICKUP_NOTICE_VERSION, /^\d{4}-\d{2}-\d{2}$/);
    const notice = PICKUP_NOTICES[PICKUP_NOTICE_VERSION];
    assert.ok(notice, 'the current version has no entry, so no order could match its wording');
    assert.equal(notice.heading, 'Please read before placing your order');
    assert.equal(notice.paragraphs.length, 3);
    assert.equal(notice.checkbox, 'I understand the pickup notice above.');
  });

  it('says all sales are final with no refunds because the products are perishable', () => {
    const final = PICKUP_NOTICES[PICKUP_NOTICE_VERSION].paragraphs[2];
    assert.match(final, /All sales are final/);
    assert.match(final, /perishable nature of our products/);
    assert.match(final, /no refunds/);
  });

  it('keeps the wording of the earlier version untouched, for the orders that agreed to it', () => {
    const earlier = PICKUP_NOTICES['2026-11-19'];
    assert.equal(earlier.paragraphs.length, 2);
    assert.ok(!earlier.paragraphs.join(' ').includes('All sales are final'));
    assert.notEqual(PICKUP_NOTICE_VERSION, '2026-11-19');
    // The first two paragraphs are the same words in both versions: only the third was added.
    assert.deepEqual(PICKUP_NOTICES[PICKUP_NOTICE_VERSION].paragraphs.slice(0, 2), earlier.paragraphs);
  });

  it('tells the customer the time is a request and that a missed pickup is forfeited after 24 hours', () => {
    const [request, forfeit] = PICKUP_NOTICES[PICKUP_NOTICE_VERSION].paragraphs;
    assert.match(request, /is a request/);
    assert.match(request, /wait for that confirmation/);
    assert.match(forfeit, /within 24 hours/);
    assert.match(forfeit, /forfeited with no refund/);
  });
});

// ---------------------------------------------------------------------------
// Email formatting (email/format.js)
// ---------------------------------------------------------------------------

describe('Email formatting', () => {
  it('formats money with a dollar sign and two decimals, and escapes HTML', () => {
    assert.equal(formatMoney(40), '$40.00');
    assert.equal(formatMoney(12.5), '$12.50');
    assert.equal(formatMoney(0), '$0.00');
    assert.equal(escapeHtml(`<b onclick="x">Tom & Jerry's</b>`), '&lt;b onclick=&quot;x&quot;&gt;Tom &amp; Jerry&#39;s&lt;/b&gt;');
    assert.equal(escapeHtml(42), '42');
  });

  it('lays out address lines, skipping a missing second line, and builds the pickup address line', () => {
    assert.deepEqual(formatAddressLines({ line1: '1 Main St', city: 'Omaha', state: 'NE', zip: '68102' }), [
      '1 Main St',
      'Omaha, NE 68102',
    ]);
    assert.deepEqual(formatAddressLines({ line1: '1 Main St', line2: 'Apt 4', city: 'Omaha', state: 'NE', zip: '68102' }), [
      '1 Main St',
      'Apt 4',
      'Omaha, NE 68102',
    ]);
    assert.equal(pickupAddressLine(), `Pickup address: ${PICKUP_ADDRESS}`);
  });

  it('writes pickup times on the day and hour the customer chose, whatever the server timezone', () => {
    const evening = formatPickupDateTime('2026-11-20', '17:00');
    assert.match(evening, /November 20, 2026/);
    assert.match(evening, /5:00\sPM/);
    const morning = formatPickupDateTime('2026-01-01', '09:30');
    assert.match(morning, /January 1, 2026/);
    assert.match(morning, /9:30\sAM/);
  });

  it('words reward lines as points, marks gluten-free items, and shows shipping only when there is a fee', () => {
    const order = {
      items: [
        { id: 'standard:chocolate-chip:half_dozen', type: 'standard', flavor: 'Chocolate Chip', sizeLabel: 'Half Dozen', price: 12, qty: 2 },
        { id: 'reward-standard-dozen', type: 'standard', flavor: 'Standard Dozen: Monster', sizeLabel: 'Dozen', price: 0, isReward: true, pointsCost: 600, qty: 1 },
        { id: 'gluten_free_standard:monster:batch', type: 'gluten_free_standard', flavor: 'Monster', sizeLabel: 'Batch', price: 80, qty: 1 },
      ],
      subtotal: 104,
      total: 104,
    };
    assert.deepEqual(buildOrderTableText(order), [
      '  2 x Chocolate Chip (Half Dozen) - $24.00',
      '  1 x Standard Dozen: Monster (Dozen) - Redeemed with 600 points',
      '  1 x Monster (GF, Batch) - $80.00',
      '  Subtotal: $104.00',
      '  Total: $104.00',
      '  Points redeemed: 600',
    ]);
    assert.ok(buildOrderTableText({ ...order, shippingFee: 24, total: 128 }).includes('  Shipping: $24.00'));
    assert.ok(buildOrderTableHtml(order).includes('Redeemed with points'));

    // Reward helpers, including orders saved before the reward flag existed.
    assert.equal(isRewardItem({ isReward: true }), true);
    assert.equal(isRewardItem({ id: 'reward-standard-dozen' }), true);
    assert.equal(isRewardItem({ id: 'standard:monster:single' }), false);
    assert.equal(rewardPointsFor({ pointsCost: 600, qty: 1 }), 600);
    assert.equal(rewardPointsFor({ id: 'reward-standard-dozen', qty: 2 }), 1200);
    assert.equal(rewardPointsFor({ id: 'reward-not-a-reward', qty: 1 }), null);
  });
});

// ---------------------------------------------------------------------------
// Customer emails (email/receipt.js, email/orderStatusEmail.js)
// ---------------------------------------------------------------------------

describe('Receipt email', () => {
  // An order placed while the Gobble Bucket was on the menu. It is retired now, but a saved
  // order carries its own name, detail and price, so its emails must keep reading correctly.
  const gobbleOrder = savedOrder({
    items: [
      {
        id: 'seasonal_gobble_bucket:gobble-bucket:item',
        type: 'seasonal_gobble_bucket',
        flavor: 'Gobble Bucket',
        sizeLabel: 'Chocolate Chip, Monster & Sugar',
        price: 40,
        qty: 1,
      },
    ],
    subtotal: 40,
    total: 40,
  });

  it('presents a pickup time as a request, with the pickup address, and escapes the HTML version', () => {
    const email = buildReceiptEmail({
      contact: CONTACT,
      fulfillment: { method: 'pickup', pickupDate: '2026-11-20', pickupTime: '17:00' },
      orders: [gobbleOrder],
    });
    assert.equal(email.subject, 'Your Cozy Dough Cookies receipt');
    assert.match(email.text, /Thanks for your order, Ada!/);
    assert.match(email.text, /Requested pickup: .*November 20, 2026/);
    assert.match(email.text, /Your pickup time is a request/);
    assert.ok(email.text.includes(`Pickup address: ${PICKUP_ADDRESS}`));
    assert.ok(email.text.includes('Gobble Bucket (Chocolate Chip, Monster & Sugar)'));
    assert.ok(email.html.includes('Gobble Bucket (Chocolate Chip, Monster &amp; Sugar)'));
    assert.equal(/Shipping to/.test(email.text), false);
  });

  it('asks the customer to get in touch only when their shipping address failed the check', () => {
    const shipping = { method: 'shipping', shippingAddress: { line1: '1 Main St', city: 'Omaha', state: 'NE', zip: '68102' } };
    const receipt = (fulfillment) => buildReceiptEmail({ contact: CONTACT, fulfillment, orders: [savedOrder({ fulfillment })] });
    const failed = receipt({ ...shipping, addressVerified: false, addressCheckFailed: true });
    assert.match(failed.text, /couldn't verify your shipping address\. Please contact us/);
    assert.match(failed.html, /Please contact us before your order ships/);
    // Merely unchecked (an outage, the daily limit) says nothing to the customer here.
    assert.doesNotMatch(receipt({ ...shipping, addressVerified: false }).text, /contact us/);
  });

  it('shows the shipping address and fee on a shipped order, and never lets a name inject HTML', () => {
    const email = buildReceiptEmail({
      contact: { ...CONTACT, firstName: '<script>alert(1)</script>' },
      fulfillment: {
        method: 'shipping',
        shippingAddress: { line1: '1 Main St', line2: 'Apt 4', city: 'Omaha', state: 'NE', zip: '68102' },
      },
      orders: [savedOrder({ shippingFee: 24, total: 36 })],
    });
    assert.match(email.text, /Shipping to:\n\n1 Main St\n\nApt 4\n\nOmaha, NE 68102/);
    assert.ok(email.text.includes('Shipping: $24.00'));
    assert.equal(email.text.includes(PICKUP_ADDRESS), false);
    assert.equal(email.html.includes('<script>'), false);
    assert.ok(email.html.includes('&lt;script&gt;'));
  });

  it('labels each order of a multi-order checkout and adds a grand total', () => {
    const email = buildReceiptEmail({
      contact: CONTACT,
      fulfillment: { method: 'pickup', pickupDate: '2026-11-20', pickupTime: '12:00' },
      orders: [savedOrder(), gobbleOrder],
    });
    assert.ok(email.text.includes('Order 1 of 2'));
    assert.ok(email.text.includes('Order 2 of 2'));
    assert.ok(email.text.includes('Grand total: $52.00'));
    // A single-order checkout carries none of that.
    const single = buildReceiptEmail({ contact: CONTACT, fulfillment: { method: 'pickup', pickupDate: '2026-11-20', pickupTime: '12:00' }, orders: [savedOrder()] });
    assert.equal(single.text.includes('Order 1 of 1'), false);
    assert.equal(single.text.includes('Grand total'), false);
  });
});

describe('Order status emails', () => {
  it('sends nothing for stages the customer is not told about, and words the rest for the way the order is fulfilled', () => {
    assert.equal(buildStatusChangeEmail({ contact: CONTACT, method: 'pickup', status: 'placed', order: savedOrder() }), null);
    assert.equal(buildStatusChangeEmail({ contact: CONTACT, method: 'carrier-pigeon', status: 'ready', order: savedOrder() }), null);

    const pickupDone = buildStatusChangeEmail({ contact: CONTACT, method: 'pickup', status: 'completed', order: savedOrder() });
    assert.ok(pickupDone.text.includes('Your order has been picked up. Thanks for stopping by!'));
    assert.ok(pickupDone.text.includes(`Pickup address: ${PICKUP_ADDRESS}`));

    const shipped = buildStatusChangeEmail({
      contact: CONTACT,
      method: 'shipping',
      status: 'ready',
      order: savedOrder({ fulfillment: { method: 'shipping', shippingAddress: { line1: '1 Main St', city: 'Omaha', state: 'NE', zip: '68102' } } }),
    });
    assert.ok(shipped.text.includes('Your order has shipped!'));
    assert.ok(shipped.text.includes('Shipping to:'));
    assert.equal(shipped.subject, 'Your Cozy Dough Cookies order update');
  });

  const SHIPPED_TO = { method: 'shipping', shippingAddress: { line1: '1 Main St', city: 'Omaha', state: 'NE', zip: '68102' } };
  const TRACKING = '9400111899560000123456';
  const shippingEmail = (extra) =>
    buildStatusChangeEmail({ contact: CONTACT, method: 'shipping', status: 'ready', order: savedOrder({ fulfillment: SHIPPED_TO }), ...extra });

  it('puts the tracking number and a link to USPS in the shipped email', () => {
    const email = shippingEmail({ trackingNumber: TRACKING });
    assert.ok(email.text.includes('Your order has shipped!'));
    assert.ok(email.text.includes(`Tracking number: ${TRACKING}`));
    assert.ok(email.text.includes(`https://tools.usps.com/go/TrackConfirmAction?tLabels=${TRACKING}`));
    assert.ok(email.html.includes(`<strong>${TRACKING}</strong>`));
    assert.ok(email.html.includes(`<a href="https://tools.usps.com/go/TrackConfirmAction?tLabels=${TRACKING}">`));
  });

  it('says the number was updated, not that the order shipped again, when staff correct it', () => {
    const email = shippingEmail({ trackingNumber: TRACKING, trackingUpdated: true });
    assert.ok(email.text.includes('The tracking number for your order has been updated.'));
    assert.ok(!email.text.includes('Your order has shipped!'));
    assert.ok(email.text.includes(TRACKING));
  });

  it('leaves tracking out of every other email', () => {
    const emails = [
      buildStatusChangeEmail({ contact: CONTACT, method: 'pickup', status: 'ready', order: savedOrder(), trackingNumber: TRACKING }),
      shippingEmail({ status: 'completed', trackingNumber: TRACKING }),
      shippingEmail({ status: 'canceled', trackingNumber: TRACKING }),
      shippingEmail({}),
    ];
    for (const email of emails) {
      assert.ok(!email.text.includes('Tracking number'), email.text);
      assert.ok(!email.html.includes('usps.com'));
    }
  });

  it('accepts a tracking number the way a label prints it, and refuses what is not one', () => {
    assert.equal(normalizeTrackingNumber('9400 1118 9956 0000 1234 56'), TRACKING);
    assert.equal(normalizeTrackingNumber(' 9400-1118-9956-0000-1234-56 '), TRACKING);
    assert.equal(normalizeTrackingNumber('ea123456789us'), 'EA123456789US');
    for (const bad of [undefined, null, 12345678901, '', '   ', 'abc', '1234567', 'thank you for ordering', `9400${'1'.repeat(40)}`, '9400<b>111899560000', 'http://9400111899560000']) {
      assert.equal(normalizeTrackingNumber(bad), null, String(bad));
    }
  });

  it('tells a customer about their refund and any reward points returned when an order is canceled', () => {
    const email = buildStatusChangeEmail({
      contact: CONTACT,
      method: 'pickup',
      status: 'canceled',
      order: savedOrder(),
      refund: { amount: 4000 },
      pointsReturned: 1,
    });
    assert.ok(email.text.includes('Your order has been canceled.'));
    assert.ok(email.text.includes('A refund of $40.00 has been issued to your original payment method.'));
    assert.ok(email.text.includes('5-10 business days'));
    assert.ok(email.text.includes('The 1 reward point you used on this order has been returned to your account.'));

    const many = buildStatusChangeEmail({ contact: CONTACT, method: 'pickup', status: 'canceled', order: savedOrder(), pointsReturned: 300 });
    assert.ok(many.text.includes('The 300 reward points you used on this order have been returned to your account.'));
    assert.equal(many.text.includes('A refund of'), false);
  });

  it('writes a refund email for an order already picked up, without the pickup address', () => {
    const email = buildRefundEmail({ contact: CONTACT, order: savedOrder(), refund: { amount: 1200 } });
    assert.equal(email.subject, 'Your Cozy Dough Cookies refund');
    assert.ok(email.text.includes('Hi Ada,'));
    assert.ok(email.text.includes('Your order has been refunded.'));
    assert.ok(email.text.includes('A refund of $12.00 has been issued'));
    assert.equal(email.text.includes('Pickup address'), false);
  });

  it('says plainly when a pickup time was changed, and always carries the 24-hour reminder and address', () => {
    const base = { contact: CONTACT, pickupDate: '2026-11-21', pickupTime: '11:00' };
    const unchanged = buildPickupTimeEmail({ ...base, changed: false, order: savedOrder({ fulfillment: { method: 'pickup', pickupDate: '2026-11-21', pickupTime: '11:00' } }) });
    const firstChange = buildPickupTimeEmail({ ...base, changed: true, order: savedOrder({ status: 'placed' }) });
    const laterChange = buildPickupTimeEmail({ ...base, changed: true, note: 'Back door, please.', order: savedOrder({ status: 'confirmed' }) });

    assert.equal(unchanged.subject, 'Your Cozy Dough Cookies pickup time');
    assert.match(unchanged.text, /confirmed for your requested pickup time/);
    assert.equal(unchanged.text.includes('Please note'), false);

    assert.equal(firstChange.subject, 'Your Cozy Dough Cookies pickup time has changed');
    assert.match(firstChange.text, /we had to change your pickup time/);
    assert.match(firstChange.text, /You requested: .*November 20, 2026/s);
    assert.match(firstChange.text, /Your confirmed pickup time: .*November 21, 2026/s);

    assert.match(laterChange.text, /still confirmed, but we had to change your pickup time/);
    assert.match(laterChange.text, /Previous pickup time:/);
    assert.ok(laterChange.text.includes('Note from us: Back door, please.'));

    for (const email of [unchanged, firstChange, laterChange]) {
      assert.match(email.text, /within 24 hours of that time, the order will be forfeited with no refund/);
      assert.ok(email.text.includes(`Pickup address: ${PICKUP_ADDRESS}`));
    }
  });
});

// ---------------------------------------------------------------------------
// Checkout with points only (checkout/freeCheckout.js)
// ---------------------------------------------------------------------------

describe('Points-only checkout', () => {
  const checkoutKey = 'abcdefghij0123456789';
  const now = new Date('2026-11-20T21:00:00.000Z');
  const build = (overrides = {}) => {
    const cart = new Cart();
    cart.addOrder(orderOf([rewardItem(), 1]));
    cart.addOrder(orderOf([rewardItem({ id: 'reward-special-single', pointsCost: 75, flavor: 'Special Single: Brownie', physicalCookieUnits: 1 }), 1]));
    return buildFreeOrderRecords({
      user: { customerId: 'cust-1' },
      contact: CONTACT,
      fulfillment: { method: 'pickup', pickupDate: '2026-11-22', pickupTime: '12:00' },
      cart,
      resolvedRedemptions: [
        { orderIndex: 0, entry: { points: 600 } },
        { orderIndex: 1, entry: { points: 75 } },
      ],
      checkoutKey,
      pickupNoticeVersion: PICKUP_NOTICE_VERSION,
      now,
      ...overrides,
    });
  };

  it('saves $0 orders with no payment, earning nothing and spending what each order redeemed', () => {
    const records = build();
    assert.equal(records.length, 2);
    for (const record of records) {
      assert.equal(record.status, 'placed');
      assert.equal(record.total, 0);
      assert.equal(record.subtotal, 0);
      assert.equal(record.pointsEarned, 0);
      assert.equal(record.customerId, 'cust-1');
      assert.equal(record.email, CONTACT.email);
      assert.equal(record.createdAt, now.toISOString());
      assert.equal('payment' in record, false);
      assert.deepEqual(record.pickupNotice, { version: PICKUP_NOTICE_VERSION, acknowledgedAt: now.toISOString() });
    }
    assert.deepEqual(records.map((r) => r.pointsSpent), [600, 75]);
  });

  it('derives order ids from the customer and one-time key, so a retry cannot create a second order', () => {
    const first = build().map((r) => r.orderId);
    const retry = build().map((r) => r.orderId);
    assert.deepEqual(first, retry);
    assert.equal(new Set(first).size, 2);
    for (const id of first) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);

    const otherKey = build({ checkoutKey: 'zyxwvutsrq9876543210' }).map((r) => r.orderId);
    const otherCustomer = build({ user: { customerId: 'cust-2' } }).map((r) => r.orderId);
    assert.equal(otherKey.some((id) => first.includes(id)), false);
    assert.equal(otherCustomer.some((id) => first.includes(id)), false);

    // The one-time key's accepted shape.
    assert.match('123e4567-e89b-12d3-a456-426614174000', CHECKOUT_KEY_RE);
    assert.doesNotMatch('too-short', CHECKOUT_KEY_RE);
    assert.doesNotMatch('has spaces in it, which is bad!!', CHECKOUT_KEY_RE);
  });
});

// ---------------------------------------------------------------------------
// Rate limits (email/rateLimit.js, shipping/ipRateLimit.js)
// ---------------------------------------------------------------------------

describe('Rate limits', () => {
  it('lets one email address request a few verification codes an hour, then stops, then resets', () => {
    const email = `limit-test-${Date.now()}@example.com`;
    for (let i = 0; i < EMAIL_VERIFICATION_RATE_LIMIT_MAX_CALLS_DEFAULT; i++) {
      assert.equal(checkEmailSendRateLimit(email), true, `request ${i + 1} should be allowed`);
    }
    assert.equal(checkEmailSendRateLimit(email), false);
    // Someone else's inbox has its own allowance.
    assert.equal(checkEmailSendRateLimit(`other-${email}`), true);

    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      mock.timers.tick(EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS_DEFAULT);
      assert.equal(checkEmailSendRateLimit(email), true, 'a new window should start after an hour');
    } finally {
      mock.timers.reset();
    }
  });

  it('turns away an IP address that makes too many address checks, but not other addresses', () => {
    const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
    for (let i = 0; i < IP_RATE_LIMIT_MAX_CALLS_DEFAULT; i++) {
      assert.equal(checkIpRateLimit(ip), true, `request ${i + 1} should be allowed`);
    }
    assert.equal(checkIpRateLimit(ip), false);
    assert.equal(checkIpRateLimit('198.51.100.7'), true);

    mock.timers.enable({ apis: ['Date'], now: Date.now() });
    try {
      mock.timers.tick(IP_RATE_LIMIT_WINDOW_MS_DEFAULT);
      assert.equal(checkIpRateLimit(ip), true, 'a new window should start after an hour');
    } finally {
      mock.timers.reset();
    }
  });
});

// ---------------------------------------------------------------------------
// Shipping address check (shipping/addressCheck.js), against a stand-in for Google
// ---------------------------------------------------------------------------

describe('Shipping address check', () => {
  const HOME = { line1: '1600 Main St', line2: '', city: 'Omaha', state: 'NE', zip: '68102' };
  const staffBefore = process.env.STAFF_NOTIFICATION_EMAIL;
  let calls; // what was sent to "Google"
  let reply; // what it answers next: { body, status }, or an Error to throw

  const googleSays = (body, status = 200) => {
    reply = { body, status };
  };
  // An answer in the shape Google's reference describes.
  const answer = (dpvConfirmation, { verdict = {}, unresolvedTokens } = {}) => ({
    result: {
      verdict,
      address: {
        postalAddress: { addressLines: ['1600 Main Street'], locality: 'Omaha', administrativeArea: 'NE', postalCode: '68102-1234' },
        ...(unresolvedTokens && { unresolvedTokens }),
      },
      ...(dpvConfirmation && { uspsData: { dpvConfirmation } }),
    },
  });

  beforeEach(() => {
    calls = [];
    googleSays(answer('Y'));
    process.env.GOOGLE_ADDRESS_VALIDATION_API_KEY = 'test-key';
    process.env.STAFF_NOTIFICATION_EMAIL = ''; // failures must not try to email anyone
    mock.method(console, 'error', () => {});
    mock.method(globalThis, 'fetch', async (url, options) => {
      calls.push({ url, options });
      if (reply instanceof Error) throw reply;
      return new Response(JSON.stringify(reply.body), { status: reply.status });
    });
  });
  afterEach(() => {
    mock.restoreAll();
    delete process.env.GOOGLE_ADDRESS_VALIDATION_API_KEY;
    delete process.env.GOOGLE_ADDRESS_DAILY_LIMIT;
    if (staffBefore === undefined) delete process.env.STAFF_NOTIFICATION_EMAIL;
    else process.env.STAFF_NOTIFICATION_EMAIL = staffBefore;
  });

  it('is switched off without an API key', async () => {
    delete process.env.GOOGLE_ADDRESS_VALIDATION_API_KEY;
    assert.deepEqual(await validateAddress(HOME), { verified: null });
    assert.equal(calls.length, 0);
  });

  it('sends the key in a header, never in the URL, and asks about the address as typed', async () => {
    await validateAddress(HOME);
    const [{ url, options }] = calls;
    assert.equal(url, 'https://addressvalidation.googleapis.com/v1:validateAddress');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['x-goog-api-key'], 'test-key');
    assert.deepEqual(JSON.parse(options.body), {
      address: { regionCode: 'US', addressLines: ['1600 Main St'], locality: 'Omaha', administrativeArea: 'NE', postalCode: '68102' },
    });
    await validateAddress({ ...HOME, state: 'pr', line2: 'Apt 2' });
    const second = JSON.parse(calls[1].options.body).address;
    assert.equal(second.regionCode, 'PR');
    assert.deepEqual(second.addressLines, ['1600 Main St', 'Apt 2']);
  });

  it("confirms a deliverable address in Google's form, and says when Google had to correct it", async () => {
    assert.deepEqual(await validateAddress(HOME), {
      verified: true,
      changed: false,
      standardized: { line1: '1600 Main Street', line2: '', city: 'Omaha', state: 'NE', zip: '68102-1234' },
    });
    googleSays(answer('Y', { verdict: { hasReplacedComponents: true } }));
    assert.equal((await validateAddress(HOME)).changed, true);
  });

  it('keeps what the customer typed when Google could not place some of it', async () => {
    googleSays(answer('Y', { unresolvedTokens: ['blue door'] }));
    assert.deepEqual((await validateAddress({ ...HOME, line2: 'blue door' })).standardized, { ...HOME, line2: 'blue door' });
  });

  it('turns back an address that does not exist, and asks for a missing apartment number', async () => {
    googleSays(answer('N'));
    let r = await validateAddress(HOME);
    assert.equal(r.reason, 'rejected');
    assert.match(r.message, /double-check/);
    googleSays(answer('D'));
    r = await validateAddress(HOME);
    assert.equal(r.reason, 'rejected');
    assert.match(r.message, /apartment, suite or unit number/);
  });

  it('asks the customer to check a unit number USPS does not know, without refusing it', async () => {
    googleSays(answer('S'));
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'unconfirmed', problem: 'unit' });
  });

  it('without an answer from USPS, only turns back what Google itself says is wrong', async () => {
    googleSays(answer(undefined, { verdict: { possibleNextAction: 'CONFIRM' } }));
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'unconfirmed' });
    googleSays(answer(undefined, { verdict: { possibleNextAction: 'FIX' } }));
    assert.equal((await validateAddress(HOME)).reason, 'rejected');
    googleSays(answer(undefined, { verdict: { validationGranularity: 'OTHER' } }));
    assert.equal((await validateAddress(HOME)).reason, 'rejected');
  });

  it('does not ask about territories Google does not cover', async () => {
    for (const state of ['GU', 'VI', 'AS', 'MP']) {
      assert.deepEqual(await validateAddress({ ...HOME, state }), { verified: false, reason: 'unconfirmed' });
    }
    assert.equal(calls.length, 0);
  });

  it('never blocks when Google refuses, cannot be reached, or USPS stops answering', async () => {
    googleSays({ error: { message: 'Billing has not been enabled.' } }, 403);
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'error' });
    googleSays({ error: { message: 'Quota exceeded.' } }, 429);
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'error' });
    reply = new TypeError('fetch failed');
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'error' });
    googleSays({ result: { uspsData: { errorMessage: 'artificially created address' } } });
    assert.deepEqual(await validateAddress(HOME), { verified: false, reason: 'unconfirmed' });
  });

  it('stops at the daily cap without calling Google, and starts again the next day', async () => {
    const fresh = await import('../shipping/addressCheck.js?daily-cap'); // its own count
    process.env.GOOGLE_ADDRESS_DAILY_LIMIT = '2';
    assert.equal((await fresh.validateAddress(HOME)).verified, true);
    assert.equal((await fresh.validateAddress(HOME)).verified, true);
    assert.deepEqual(await fresh.validateAddress(HOME), { verified: false, reason: 'rate_limited' });
    assert.equal(calls.length, 2);
    const wait = fresh.getRetryAt() - Date.now();
    assert.ok(wait > 23 * 3600e3 && wait <= 24 * 3600e3, `retries when the day is over: ${wait}`);
    const tomorrow = Date.now() + 24 * 3600e3;
    mock.method(Date, 'now', () => tomorrow);
    assert.equal((await fresh.validateAddress(HOME)).verified, true);
  });

});

describe('Unverified address warning (frontend/src/unverifiedAddress.js)', () => {
  const order = (status, fulfillment = { method: 'shipping', addressVerified: false }) => ({ status, fulfillment });

  it('shows until the order is marked Shipped, and not after', () => {
    assert.equal(isAddressUnverified(order('placed')), true);
    assert.equal(isAddressUnverified(order('confirmed')), true);
    // 'ready' is what "Shipped" is stored as, 'completed' is "Delivered".
    for (const status of ['ready', 'completed', 'canceled']) assert.equal(isAddressUnverified(order(status)), false, status);
  });

  it('never shows for a verified address, an unchecked one, or a pickup order', () => {
    assert.equal(isAddressUnverified(order('placed', { method: 'shipping', addressVerified: true })), false);
    assert.equal(isAddressUnverified(order('placed', { method: 'shipping' })), false);
    assert.equal(isAddressUnverified(order('placed', { method: 'pickup' })), false);
    assert.equal(isAddressUnverified({ status: 'placed' }), false);
  });
});

// ---------------------------------------------------------------------------
// Input formats (constants.js)
// ---------------------------------------------------------------------------

describe('Input formats', () => {
  it('accepts well-formed emails, ZIP codes and states and rejects malformed ones', () => {
    for (const ok of ['a@b.co', 'first.last+tag@example.com']) assert.match(ok, EMAIL_RE);
    for (const bad of ['', 'a@b', 'a b@c.d', '@c.d', 'plain']) assert.doesNotMatch(bad, EMAIL_RE);

    for (const ok of ['68123', '68123-4567']) assert.match(ok, ZIP_RE);
    for (const bad of ['6812', '681234', '68123-45', 'abcde']) assert.doesNotMatch(bad, ZIP_RE);

    for (const ok of ['NE', 'ne']) assert.match(ok, STATE_RE);
    for (const bad of ['N', 'NEB', '12']) assert.doesNotMatch(bad, STATE_RE);

    assert.match('2026-11-20', PICKUP_DATE_RE);
    assert.doesNotMatch('11/20/2026', PICKUP_DATE_RE);
  });

  it('accepts only quarter-hour pickup times, inside the 10am to 7pm hours the shop is open', () => {
    for (const ok of ['10:00', '10:15', '14:30', '18:45', '19:00']) assert.match(ok, PICKUP_TIME_RE);
    for (const bad of ['10:10', '24:00', '9:00', '10:5', '10:60', '']) assert.doesNotMatch(bad, PICKUP_TIME_RE);
    assert.equal(PICKUP_OPEN_MINUTES, 10 * 60);
    assert.equal(PICKUP_CLOSE_MINUTES, 19 * 60);
  });
});

// ---------------------------------------------------------------------------
// Christmas sale pricing (SALE in models/Cookie.js)
// ---------------------------------------------------------------------------

describe('Christmas sale', () => {
  it('sells every sale item at the Christmas sale price, keeping its regular price alongside', () => {
    // [type, a flavor of it, size, regular price, sale price]: the owner's list, item by item.
    const table = [
      ['standard', 'Monster', 'single', 2.5, 2.0],
      ['premium', 'Oatmeal Cream Pie', 'single', 7.0, 6.0],
      ['standard', 'Monster', 'half_dozen', 12.0, 10.0],
      ['premium', 'Oatmeal Cream Pie', 'half_dozen', 42.0, 36.0],
      ['standard', 'Monster', 'full_dozen', 24.0, 19.0],
      ['premium', 'Oatmeal Cream Pie', 'full_dozen', 84.0, 72.0],
      ['bucket', 'Monster', 'bucket', 55.0, 45.0],
      ['cozy_rolls', 'Cozy Rolls', 'cozy_rolls', 32.0, 25.0],
      ['gluten_free_standard', 'Monster', 'batch', 80.0, 70.0],
      ['sugar_free_standard', 'Butter', 'batch', 80.0, 70.0],
      ['gluten_free_special', 'Brownie', 'batch', 95.0, 80.0],
      ['sugar_free_special', 'Brownie', 'batch', 95.0, 80.0],
      ['gluten_free_bucket', 'Monster', 'bucket', 65.0, 55.0],
      ['sugar_free_bucket', 'Monster', 'bucket', 65.0, 55.0],
    ];
    withSale(() => {
      for (const [type, flavor, size, regular, sale] of table) {
        const product = cookie(type, flavor, size);
        assert.equal(product.price, sale, `${type} ${size} sale price`);
        assert.equal(product.regularPrice, regular, `${type} ${size} regular price`);
        assert.equal(product.onSale, true, `${type} ${size} is on sale`);
      }
    });
  });

  it('keeps the Special tier off the sale: $3, $18 and $36 with nothing to strike through', () => {
    withSale(() => {
      for (const flavor of Cookie.TYPES.special.flavors) {
        for (const [size, price] of [['single', 3], ['half_dozen', 18], ['full_dozen', 36]]) {
          const json = cookie('special', flavor, size).toJSON();
          assert.deepEqual(
            [json.price, json.onSale, json.regularPrice, json.saleLabel],
            [price, false, null, null],
            `${flavor} ${size}`
          );
        }
      }
    });
  });

  it('leaves anything not on the sale list (such as a new seasonal item) at its regular price', () => {
    withSale(() => {
      const item = seasonalItem();
      assert.equal(item.price, 40);
      assert.equal(item.onSale, false);
      assert.equal(item.toJSON().regularPrice, null);
      assert.equal(item.toJSON().saleLabel, null);
    });
  });

  it('is a real discount on a real product for every item on the sale list', () => {
    for (const [type, sizes] of Object.entries(SALE.prices)) {
      assert.ok(Cookie.TYPES[type], `sale lists a type the menu does not have: ${type}`);
      for (const [size, salePrice] of Object.entries(sizes)) {
        assert.ok(Cookie.TYPES[type].sizes.includes(size), `${type} has no size ${size}`);
        assert.ok(salePrice < Cookie.TYPES[type].prices[size], `${type} ${size}: ${salePrice} is not below the regular price`);
        assert.ok(salePrice > 0);
      }
    }
  });

  it('tells the menu what to show: the sale price, the regular price to strike through, and the marker wording', () => {
    withSale(() => {
      const json = JSON.parse(JSON.stringify(cookie('standard', 'Monster', 'single')));
      assert.equal(json.price, 2);
      assert.equal(json.regularPrice, 2.5);
      assert.equal(json.onSale, true);
      assert.equal(json.saleLabel, 'Christmas Sale');
    });
  });

  it('brings every regular price back when the sale is switched off', () => {
    const product = cookie('standard', 'Monster', 'half_dozen');
    withSale(() => assert.equal(product.price, 10));
    // Same product object, sale now off: the price follows the switch at once.
    assert.equal(product.price, 12);
    assert.equal(product.onSale, false);
    const json = product.toJSON();
    assert.equal(json.price, 12);
    assert.equal(json.regularPrice, null);
    assert.equal(json.onSale, false);
    assert.equal(json.saleLabel, null);
  });

  it('prices rewards from what the items sell for, so 100 points is always $4 of cookies', () => {
    withSale(() => {
      const costs = {
        'standard-single': 50, 'standard-half-dozen': 250, 'standard-dozen': 475, 'standard-4dozen': 1900,
        'premium-single': 150, 'premium-half-dozen': 900, 'premium-dozen': 1800, 'premium-2dozen': 3600,
        // The special cookies are not on sale.
        'special-single': 75, 'special-half-dozen': 450, 'special-dozen': 900,
      };
      for (const [key, points] of Object.entries(costs)) assert.equal(getReward(key).points, points, key);
      // What the browser is sent carries the current cost.
      assert.equal(JSON.parse(JSON.stringify(getReward('standard-dozen'))).points, 475);
    });
    assert.equal(getReward('standard-dozen').points, 600);
  });

  it('sets the minimum order to the standard half dozen price: $10.00 during the sale, $12.00 otherwise', () => {
    const cartOf = (...orders) => {
      const cart = new Cart();
      for (const order of orders) cart.addOrder(order);
      return cart;
    };
    withSale(() => {
      assert.equal(minimumOrderSubtotal(), 10);
      // A standard half dozen can be bought on its own: it is exactly the minimum.
      assert.equal(minimumOrderError(cartOf(orderOf([cookie('standard', 'Monster', 'half_dozen'), 1]))), null);
      assert.equal(minimumOrderError(cartOf(orderOf([cookie('standard', 'Monster', 'single'), 5]))), null); // $10, exactly
      const tooSmall = minimumOrderError(cartOf(orderOf([cookie('standard', 'Monster', 'single'), 4]))); // $8
      assert.equal(tooSmall, 'Each order must total at least $10.00, unless it redeems a reward.');
      // Reward orders are still exempt, however little they cost.
      assert.equal(minimumOrderError(cartOf(orderOf([rewardItem(), 1]))), null);
    });
    // The sale is over: back to the regular half dozen price.
    assert.equal(minimumOrderSubtotal(), 12);
    assert.equal(minimumOrderError(cartOf(orderOf([cookie('standard', 'Monster', 'half_dozen'), 1]))), null); // $12, exactly
    assert.equal(
      minimumOrderError(cartOf(orderOf([cookie('standard', 'Monster', 'single'), 4]))),
      'Each order must total at least $12.00, unless it redeems a reward.'
    );
  });

  it("gives the website the same minimum as the server, worked out from the menu it is sent", () => {
    const menu = () => Object.entries(Cookie.TYPES).flatMap(([type, info]) => info.flavors.flatMap((flavor) => info.sizes.map((size) => cookie(type, flavor, size).toJSON())));
    withSale(() => {
      assert.equal(websiteMinimum(menu()), minimumOrderSubtotal());
      assert.equal(websiteMinimum(menu()), 10);
    });
    assert.equal(websiteMinimum(menu()), minimumOrderSubtotal());
    assert.equal(websiteMinimum(menu()), 12);
    // Before the menu has loaded there is nothing to read it from, so the regular $12 stands in.
    assert.equal(websiteMinimum([]), 12);
    assert.equal(websiteMinimum(undefined), 12);
  });

  it('totals an order, and saves its lines, at the prices actually paid', () => {
    withSale(() => {
      const order = orderOf([cookie('standard', 'Monster', 'half_dozen'), 2]);
      assert.equal(order.total, 20);
      assert.equal(order.toJSON().items[0].price, 10);
    });
  });
});

// ---------------------------------------------------------------------------
// Orders placed together (checkout/orderSet.js and the staff screen's frontend/src/orderSets.js)
// ---------------------------------------------------------------------------

describe('Orders placed together', () => {
  const ids = ['a', 'b', 'c'];
  const member = (i, status = 'placed') => ({ orderId: ids[i], status, ...orderSetFields(ids, i) });
  const alone = (orderId, status = 'placed') => ({ orderId, status });
  const shape = (sets) => sets.map((set) => set.orders.map((o) => o.orderId));

  it('numbers each order of a set from 1, and marks a single order not at all', () => {
    assert.deepEqual(member(1).checkout, { number: 2, orderIds: ids });
    assert.deepEqual(orderSetFields(['only'], 0), {});
  });

  it('knows which orders of a set are missing from a list', () => {
    assert.deepEqual(missingSetMemberIds([member(1), alone('x')]), ['a', 'c']);
    assert.deepEqual(missingSetMemberIds([member(0), member(1), member(2), alone('x')]), []);
  });

  it('puts a set together in number order, where its first listed order was', () => {
    const sets = groupIntoOrderSets([alone('x'), member(2), alone('y'), member(0), member(1)]);
    assert.deepEqual(shape(sets), [['x'], ['a', 'b', 'c'], ['y']]);
  });

  it('names each order by its place in the set', () => {
    assert.equal(orderSetLabel(member(2)), 'Order 3 of 3');
    assert.equal(orderSetLabel(alone('x')), '');
  });

  it('keeps a set in the active queue until every order in it is finished', () => {
    const open = openOrderSets([member(0, 'completed'), member(1, 'ready'), member(2, 'canceled')]);
    assert.deepEqual(shape(open), [['a', 'b', 'c']]);
    assert.deepEqual(openOrderSets([member(0, 'completed'), member(1, 'canceled'), alone('x', 'completed')]), []);
  });
});

// ---------------------------------------------------------------------------
// Single days on the Sales page (sales/day.js on the server, frontend/src/dateKeys.js in the browser)
// ---------------------------------------------------------------------------

describe('Days on the Sales page', () => {
  it('reads a real YYYY-MM-DD day as that day\'s midnight', () => {
    const day = parseDay('2026-12-07');
    assert.deepEqual([day.getFullYear(), day.getMonth(), day.getDate(), day.getHours(), day.getMinutes()], [2026, 11, 7, 0, 0]);
    assert.ok(parseDay('2028-02-29'), 'a leap day is real');
  });

  it('refuses anything that is not a real day written that way', () => {
    for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '2026-00-10', '2026-12-00', '2026-1-5', '12/07/2026', '2026-12-07T10:00', ' 2026-12-07', 'yesterday', '', '1999-12-31', '2101-01-01']) {
      assert.equal(parseDay(bad), null, `"${bad}" should be refused`);
    }
    for (const bad of [undefined, null, 20261207, ['2026-12-07'], {}]) {
      assert.equal(parseDay(bad), null);
    }
  });

  it('knows where a day ends, including at the end of a month and a year', () => {
    assert.equal(toDateKey(endOfDay(parseDay('2026-12-07'))), '2026-12-08');
    assert.equal(toDateKey(endOfDay(parseDay('2026-02-28'))), '2026-03-01');
    assert.equal(toDateKey(endOfDay(parseDay('2026-12-31'))), '2027-01-01');
  });

  it('stamps an added sale at noon of its day, and finds today\'s midnight from any time of day', () => {
    const noon = middayOf(parseDay('2026-12-07'));
    assert.deepEqual([noon.getDate(), noon.getHours(), noon.getMinutes()], [7, 12, 0]);
    const lateTonight = new Date(2026, 11, 7, 23, 59, 30);
    assert.equal(startOfToday(lateTonight).getTime(), new Date(2026, 11, 7).getTime());
  });

  it('writes a browser date as a day key and back', () => {
    assert.equal(toDateKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
    assert.equal(toDateKey(parseDateKey('2026-12-07')), '2026-12-07');
    assert.match(todayKey(), /^\d{4}-\d{2}-\d{2}$/);
  });

  it('steps a day key back and forward across month, year and leap-day ends', () => {
    assert.equal(shiftDateKey('2026-12-01', -1), '2026-11-30');
    assert.equal(shiftDateKey('2026-01-01', -1), '2025-12-31');
    assert.equal(shiftDateKey('2028-03-01', -1), '2028-02-29');
    assert.equal(shiftDateKey('2026-03-08', -1), '2026-03-07'); // the day the clocks go forward in the US
    assert.equal(shiftDateKey('2026-11-02', -1), '2026-11-01'); // the day they go back
    assert.equal(shiftDateKey('2026-12-31', 1), '2027-01-01');
  });
});

// ---------------------------------------------------------------------------
// What the payment form tells Stripe about the customer (frontend/src/stripe/billingDetails.js)
// ---------------------------------------------------------------------------

describe('Billing details sent to Stripe', () => {
  it("sends the customer's full name and email, tidied, and nothing else", () => {
    const details = buildBillingDetails({ firstName: '  Ada ', lastName: 'Lovelace', email: ' ada@example.com ' });
    assert.deepEqual(details, { name: 'Ada Lovelace', email: 'ada@example.com' });
    // No address (the payment form collects that itself) and no receipt_email (our own receipt is the one customers get).
    assert.deepEqual(Object.keys(details).sort(), ['email', 'name']);
  });

  it('hides the Google Pay button for now, but leaves Apple Pay and the card form alone', () => {
    assert.equal(PAYMENT_ELEMENT_OPTIONS.wallets.googlePay, 'never');
    // Apple Pay (and Link) are not mentioned, so they keep Stripe's default of showing when available.
    assert.deepEqual(Object.keys(PAYMENT_ELEMENT_OPTIONS.wallets), ['googlePay']);
    // Nothing else about the form is changed here.
    assert.deepEqual(Object.keys(PAYMENT_ELEMENT_OPTIONS), ['wallets']);
  });

  it('sends only the pieces that exist, and never a blank', () => {
    assert.deepEqual(buildBillingDetails({ firstName: 'Ada', lastName: '', email: '' }), { name: 'Ada' });
    assert.deepEqual(buildBillingDetails({ firstName: '', lastName: 'Lovelace', email: 'ada@example.com' }), { name: 'Lovelace', email: 'ada@example.com' });
    assert.deepEqual(buildBillingDetails({ email: 'ada@example.com' }), { email: 'ada@example.com' });
    assert.deepEqual(buildBillingDetails({ firstName: '   ', lastName: null, email: undefined }), {});
    assert.deepEqual(buildBillingDetails({}), {});
    assert.deepEqual(buildBillingDetails(undefined), {});
    assert.deepEqual(buildBillingDetails(null), {});
  });
});

// ---------------------------------------------------------------------------
// Email addresses and senders (email/ses.js)
// ---------------------------------------------------------------------------

describe('Email senders and recipients', () => {
  it('reads address lists separated by commas, semicolons or spaces, and drops blanks and repeats', () => {
    assert.deepEqual(parseAddressList('a@x.com, b@x.com;a@x.com   c@x.com ,'), ['a@x.com', 'b@x.com', 'c@x.com']);
    assert.deepEqual(parseAddressList(''), []);
    assert.deepEqual(parseAddressList(undefined), []);

    assert.equal(fromHeader('orders@example.com'), '"Cozy Dough Cookies" <orders@example.com>');
    assert.equal(fromHeader('Cozy Dough Cookies <orders@example.com>'), 'Cozy Dough Cookies <orders@example.com>');

    const before = process.env.STAFF_NOTIFICATION_EMAIL;
    process.env.STAFF_NOTIFICATION_EMAIL = 'owner@example.com; baker@example.com';
    try {
      assert.deepEqual(staffRecipients(), ['owner@example.com', 'baker@example.com']);
    } finally {
      if (before === undefined) delete process.env.STAFF_NOTIFICATION_EMAIL;
      else process.env.STAFF_NOTIFICATION_EMAIL = before;
    }
  });
});
