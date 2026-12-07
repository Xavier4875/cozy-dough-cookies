import {
  SHIPPING_MEDIUM_MAX_COOKIES,
  SHIPPING_FEE_MEDIUM,
  SHIPPING_FEE_LARGE,
} from '../constants.js';

// crypto.randomUUID() only exists in secure contexts (HTTPS, or the
// special-cased localhost) — it's silently absent when the dev server is
// opened over plain HTTP via a LAN IP (e.g. testing on a phone). Falling
// back to a timestamp+random id keeps id generation working everywhere.
function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// Immutable-style: every mutation method returns a *new* Order rather than
// modifying this one, so instances can be dropped straight into React state.
export class Order {
  constructor(items = [], id = null) {
    // A module-level counter can reset (e.g. on a dev-server hot reload)
    // while existing Order objects are still sitting in React state,
    // producing duplicate ids/React keys. A random id can't collide with
    // a pre-reset one.
    this.id = id ?? generateId();
    this.items = items; // [{ cookie, qty }]
  }

  addCookie(cookie) {
    const existing = this.items.find((item) => item.cookie.id === cookie.id);
    const items = existing
      ? this.items.map((item) =>
          item.cookie.id === cookie.id ? { ...item, qty: item.qty + 1 } : item
        )
      : [...this.items, { cookie, qty: 1 }];
    return new Order(items, this.id);
  }

  removeCookie(cookieId) {
    const items = this.items
      .map((item) =>
        item.cookie.id === cookieId ? { ...item, qty: item.qty - 1 } : item
      )
      .filter((item) => item.qty > 0);
    return new Order(items, this.id);
  }

  qtyOf(cookieId) {
    return this.items.find((item) => item.cookie.id === cookieId)?.qty ?? 0;
  }

  get isEmpty() {
    return this.items.length === 0;
  }

  get total() {
    return this.items.reduce((sum, item) => sum + item.cookie.price * item.qty, 0);
  }

  // Whether this order redeems a reward — such an order is exempt from the
  // minimum-order rule. UX preview only; the server independently decides and
  // is authoritative.
  get hasReward() {
    return this.items.some((item) => item.cookie.isReward === true);
  }

  // Whether the cart should block checkout for being under the minimum. `minimum` is
  // the current minimum order (see minimumOrderSubtotal in constants.js): it is not a
  // fixed number, because it follows the standard half dozen's price.
  isBelowMinimum(minimum) {
    return !this.hasReward && this.total < minimum;
  }

  get cookieCount() {
    return this.items.reduce((sum, item) => sum + item.qty, 0);
  }

  // Shipping isn't available when any item can't be shipped: it needs
  // refrigeration, or the shop simply doesn't ship it (is_pickup_only, e.g. a
  // seasonal bucket). Redeemed rewards carry only is_temperature_controlled, which is
  // why that is checked too. UX preview only; the server decides.
  get requiresPickup() {
    return this.items.some((item) => item.cookie.is_pickup_only || item.cookie.is_temperature_controlled);
  }

  // Actual physical cookie count, weighted by box size — distinct from
  // cookieCount above (which sums line-item qty). UX preview only; the
  // server independently recomputes and is authoritative.
  // Reward items carry an explicit physicalCookieUnits instead of an
  // is_single/is_half_dozen/is_full_dozen flag, since a reward's own qty
  // (e.g. "Three Dozen" = 3 full_dozen units) is baked into its identity
  // rather than the line-item qty, which stays 1 for a single redemption.
  get physicalCookieCount() {
    return this.items.reduce((sum, item) => {
      const unitsPerBox =
        item.cookie.physicalCookieUnits !== undefined
          ? item.cookie.physicalCookieUnits
          : item.cookie.is_single ? 1 : item.cookie.is_half_dozen ? 6 : item.cookie.is_full_dozen ? 12 : 0;
      return sum + unitsPerBox * item.qty;
    }, 0);
  }

  get shippingFee() {
    return this.physicalCookieCount <= SHIPPING_MEDIUM_MAX_COOKIES ? SHIPPING_FEE_MEDIUM : SHIPPING_FEE_LARGE;
  }

  toCheckoutPayload() {
    // Reward items carry no price the server should trust — only the key and
    // chosen flavor(s) are sent, repeated once per qty (redeeming the same
    // reward twice is two occurrences, not one entry with a count), matching
    // how the backend resolves and re-adds each redemption individually.
    const items = [];
    const redemptions = [];
    for (const item of this.items) {
      if (item.cookie.isReward) {
        for (let i = 0; i < item.qty; i++) {
          redemptions.push({ key: item.cookie.rewardKey, flavors: item.cookie.flavors });
        }
      } else {
        items.push({ id: item.cookie.id, qty: item.qty });
      }
    }
    return { items, redemptions };
  }
}
