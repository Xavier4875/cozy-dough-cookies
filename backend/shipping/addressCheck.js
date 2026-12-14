// Checks a shipping address with Google's Address Validation API, which reports what USPS knows
// about it. Three rules shape this file:
//   - "Couldn't check" never blocks a sale. Only an address that is positively wrong does.
//   - Never test it with made-up addresses against the real service: Google's terms forbid it.
//   - Google's rewrite of an address is only ever saved after the customer has seen it and
//     confirmed it (the shipping address popup), never applied behind their back.
import { envNumber } from '../env.js';
import { ADDRESS_CHECK_DAILY_LIMIT_DEFAULT, STATE_RE, ZIP_RE } from '../constants.js';
import { notifyStaff } from '../email/staffAlert.js';

const DEFAULT_URL = 'https://addressvalidation.googleapis.com/v1:validateAddress';
const REQUEST_TIMEOUT_MS = 5000;
const DAY_MS = 24 * 60 * 60 * 1000;
// How long to wait before trying again after Google couldn't be reached or refused. Long enough
// that a standing problem (billing off, a bad key) can't use up the day's checks on retries.
const RETRY_AFTER_ERROR_MS = 6 * 60 * 60 * 1000;
// Places we ship to that Google's checker doesn't cover (it covers the 50 states, D.C. and Puerto Rico).
const NOT_COVERED = new Set(['AS', 'GU', 'MP', 'VI']);

const REJECTED_MESSAGE = "We couldn't verify that shipping address. Please double-check it and try again.";
const NEEDS_UNIT_MESSAGE =
  'That building needs an apartment, suite or unit number. Please add it in Address line 2 and try again.';

// Read on each call rather than once at load, so tests can point the check at a stand-in.
const apiKey = () => process.env.GOOGLE_ADDRESS_VALIDATION_API_KEY;
const apiUrl = () => process.env.GOOGLE_ADDRESS_VALIDATION_URL || DEFAULT_URL;
const dailyLimit = () => envNumber('GOOGLE_ADDRESS_DAILY_LIMIT', ADDRESS_CHECK_DAILY_LIMIT_DEFAULT);

// The shop's own cap on checks per day, across every customer. It keeps usage inside Google's free
// allowance without relying on a quota set in Google's console. The count is held in memory, so it
// starts over when the server restarts.
let windowStart = 0;
let used = 0;

// No lock needed: Node's single-threaded event loop means this check-then-
// increment runs atomically between await points.
function takeFromDailyLimit() {
  if (Date.now() - windowStart >= DAY_MS) {
    windowStart = Date.now();
    used = 0;
  }
  if (used >= dailyLimit()) return false;
  used++;
  return true;
}

// When a check that couldn't be made is worth trying again (see retryQueue.js).
export function getRetryAt() {
  if (used >= dailyLimit()) return windowStart + DAY_MS;
  return Date.now() + RETRY_AFTER_ERROR_MS;
}

// Failures never block a sale, but they must never be invisible either: while Google can't be
// asked, every address goes through unverified. So each failure is logged with Google's own
// reason and staff are emailed, at most once per cooldown for each kind of failure. Our own daily
// cap running out ('rate_limited') is not reported: it's a busy day, not a fault.
const ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000;
const lastAlertAt = new Map(); // failure kind -> when staff were last emailed

function reportUnavailable(kind, detail) {
  console.error(`Address check unavailable (${kind}): ${detail}`);
  const now = Date.now();
  if (now - (lastAlertAt.get(kind) ?? -Infinity) < ALERT_COOLDOWN_MS) return;
  lastAlertAt.set(kind, now);
  const lines = [
    `The shop couldn't check a shipping address with Google (${kind}). Shipping orders are still being accepted, but their addresses are not being verified: they show "Address not verified yet" in Order Tracking, so look each one over before shipping.`,
    `Google said: ${detail}`,
  ];
  if (kind === '400' || kind === '401' || kind === '403') {
    lines.push(
      'This usually means the Google Cloud setup needs attention: check that billing is active (a free trial that has ended stops it), that the Address Validation API is enabled, and that the API key allows this server.'
    );
  }
  lines.push('While the problem continues you will get this email at most once every 6 hours.');
  notifyStaff({ subject: "Address checks aren't working", lines }).catch(() => {});
}

const rejected = (problem) => ({
  verified: false,
  reason: 'rejected',
  message: problem === 'unit' ? NEEDS_UNIT_MESSAGE : REJECTED_MESSAGE,
});

const unconfirmed = (problem) => ({ verified: false, reason: 'unconfirmed', ...(problem && { problem }) });

// Google's version of the address in the shape the shop stores. Anything Google didn't send, or
// sent in a form the shop wouldn't accept, keeps what the customer typed.
function standardizedFrom(address, entered) {
  const postal = address?.postalAddress ?? {};
  const [first, ...rest] = postal.addressLines ?? [];
  // Words Google couldn't place would be dropped from its version, so keep the customer's.
  if (!first || address?.unresolvedTokens?.length) return entered;
  return {
    line1: first,
    line2: rest.join(', '),
    city: postal.locality || entered.city,
    state: STATE_RE.test(postal.administrativeArea ?? '') ? postal.administrativeArea.toUpperCase() : entered.state,
    zip: ZIP_RE.test(postal.postalCode ?? '') ? postal.postalCode : entered.zip,
  };
}

function interpret(result, entered) {
  const verdict = result.verdict ?? {};
  // dpvConfirmation is USPS's answer: Y deliverable, N no such address, D the unit number is
  // missing, S the unit number isn't one it knows.
  const dpv = result.uspsData?.dpvConfirmation;
  if (dpv === 'N') return rejected();
  if (dpv === 'D') return rejected('unit');
  // Often a real home with a unit USPS doesn't list, so the customer is asked to check it, not refused.
  if (dpv === 'S') return unconfirmed('unit');
  if (dpv !== 'Y') {
    // No answer from USPS: only turn the address back when Google itself says it is wrong.
    if (verdict.possibleNextAction === 'FIX' || verdict.validationGranularity === 'OTHER') return rejected();
    return unconfirmed(verdict.possibleNextAction === 'CONFIRM_ADD_SUBPREMISES' ? 'unit' : undefined);
  }
  return {
    verified: true,
    standardized: standardizedFrom(result.address, entered),
    // Google had to correct part of what it was given.
    changed: Boolean(verdict.hasReplacedComponents || verdict.hasSpellCorrectedComponents),
  };
}

// Never throws. The outcomes:
//   { verified: true, standardized, changed }   — USPS can deliver to it.
//   { verified: false, reason: 'rejected', message }
//                                               — positively wrong. The only outcome that blocks checkout
//                                                 (until the customer's third try: see index.js).
//   { verified: false, reason: 'unconfirmed' }  — checked, but neither confirmed nor ruled out
//                                                 (problem: 'unit' when it's the apartment number).
//   { verified: false, reason: 'error' }        — Google couldn't be reached or refused.
//   { verified: false, reason: 'rate_limited' } — today's checks are used up.
//   { verified: null }                          — no API key, so checking is switched off.
// 'error' and 'rate_limited' are queued to be tried again (see retryQueue.js).
export async function validateAddress({ line1, line2, city, state, zip }) {
  if (!apiKey()) return { verified: null };
  // Forced to text: this runs after payment, so an oddly shaped request must not be able to throw.
  const text = (value) => String(value ?? '').trim();
  const entered = {
    line1: text(line1),
    line2: text(line2),
    city: text(city),
    state: text(state).toUpperCase(),
    zip: text(zip),
  };
  if (NOT_COVERED.has(entered.state)) return unconfirmed();
  if (!takeFromDailyLimit()) return { verified: false, reason: 'rate_limited' };

  try {
    const res = await fetch(apiUrl(), {
      method: 'POST',
      // The key goes in a header rather than the URL so it can't end up in a log.
      headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey() },
      body: JSON.stringify({
        address: {
          regionCode: entered.state === 'PR' ? 'PR' : 'US',
          addressLines: [entered.line1, entered.line2].filter(Boolean),
          locality: entered.city,
          administrativeArea: entered.state,
          postalCode: entered.zip,
        },
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok || !body?.result) {
      const said = String(body?.error?.message ?? res.statusText ?? '').replace(/\s+/g, ' ').trim();
      reportUnavailable(String(res.status), said.slice(0, 300) || 'no message');
      return { verified: false, reason: 'error' };
    }
    // USPS stops answering for addresses it judges to be made up, and says so here.
    const uspsError = body.result.uspsData?.errorMessage;
    if (uspsError) {
      reportUnavailable('usps', String(uspsError).slice(0, 300));
      return unconfirmed();
    }
    return interpret(body.result, entered);
  } catch (err) {
    reportUnavailable('network', String(err?.message ?? err).slice(0, 300));
    return { verified: false, reason: 'error' };
  }
}
