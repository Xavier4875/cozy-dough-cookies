// Shared source of truth for meaningful/business-rule constants used across
// backend/. Frontend has its own mirror at frontend/src/constants.js — the
// two runtimes are separate npm projects with no shared package, so values
// that must agree across both (shipping fees, pickup hours, EMAIL_RE, etc.)
// are duplicated here under the *same names* as a deliberate signal to keep
// them in sync, rather than scattered across models/components as before.

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Pickup scheduling
export const PICKUP_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export const PICKUP_TIME_RE = /^([01]\d|2[0-3]):(00|15|30|45)$/;
export const PICKUP_OPEN_MINUTES = 10 * 60; // 10:00am
export const PICKUP_CLOSE_MINUTES = 19 * 60; // 7:00pm
export const PICKUP_ADDRESS = '15003 S 21st St, Bellevue, NE 68123';

// Gluten-free/sugar-free batches need real lead time to bake — unlike
// regular pickup orders, which have no advance-notice floor at all (see
// validatePickupDateTime in backend/index.js).
export const PICKUP_EXTENDED_NOTICE_MS = 48 * 60 * 60 * 1000;

// Shipping address format
export const STATE_RE = /^[A-Za-z]{2}$/;
export const ZIP_RE = /^\d{5}(-\d{4})?$/;

// Shipping box-size pricing
export const SHIPPING_MEDIUM_MAX_COOKIES = 36;
export const SHIPPING_FEE_MEDIUM = 24;
export const SHIPPING_FEE_LARGE = 30;
export const UNITS_PER_SIZE = { single: 1, half_dozen: 6, full_dozen: 12, batch: 29 };

// The smallest subtotal (pre-shipping) an order may check out with is not a fixed number any
// more: it is the price of a standard half dozen ($12.00 normally, $10.00 during the Christmas
// Sale), worked out by minimumOrderSubtotal() in checkout/rules.js.

// Address-check limit defaults (env-overridable at each call site): a shop-wide daily cap, which
// keeps a month of checks inside Google's 5,000 free, and a per-IP hourly limit on the popup's.
export const ADDRESS_CHECK_DAILY_LIMIT_DEFAULT = 150;
export const IP_RATE_LIMIT_MAX_CALLS_DEFAULT = 10;
export const IP_RATE_LIMIT_WINDOW_MS_DEFAULT = 60 * 60 * 1000;

// Rewards
export const POINTS_PER_DOLLAR = 25;
// A redeemed reward can mix flavors, but every flavor in it must be at least
// this many cookies (so a half dozen is one flavor, a dozen at most two, two
// dozen at most four, and so on). A reward is split into portions of this size
// and each portion gets a flavor, which is what keeps the rule true — see
// flavorSlots in rewards/catalog.js. Only the server needs this number: the
// browser gets the resulting portion counts from /api/rewards/catalog.
export const MIN_COOKIES_PER_FLAVOR = 6;

// Guest checkout email verification
export const EMAIL_VERIFICATION_CODE_TTL_MS = 10 * 60 * 1000; // time allowed to enter the code
export const EMAIL_VERIFICATION_VERIFIED_TTL_MS = 30 * 60 * 1000; // window to complete checkout after verifying
export const EMAIL_VERIFICATION_MAX_ATTEMPTS = 5;
export const EMAIL_VERIFICATION_RATE_LIMIT_MAX_CALLS_DEFAULT = 5;
export const EMAIL_VERIFICATION_RATE_LIMIT_WINDOW_MS_DEFAULT = 60 * 60 * 1000;
