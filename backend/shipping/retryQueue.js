import { validateAddress, getRetryAt } from './addressCheck.js';
import { updateOrderFulfillment } from '../db/ordersRepo.js';

// In-memory only. If the backend restarts before a queued retry fires, that
// retry is lost silently and the order just stays addressVerified: false
// permanently (the same end state as an address that simply couldn't be
// checked, just without the automatic follow-up). Acceptable for a
// single-process, low-volume shop.
let pending = []; // [{ orderIds: string[], address }]
let timer = null;

// One entry can cover multiple orderIds because a single "checkout all"
// call can persist several orders sharing the same shipping address —
// retrying once and updating every affected order avoids spending several
// of the day's checks on an identical address.
export function enqueue(orderIds, address) {
  pending.push({ orderIds, address });
  armTimer();
}

// Never more than one timer armed at once: new arrivals just append to
// `pending` and are tried on the same pass.
function armTimer() {
  if (timer) return;
  timer = setTimeout(processQueue, Math.max(getRetryAt() - Date.now(), 0));
  // unref() so a queued retry never keeps the process alive on its own (e.g. a test run).
  timer.unref();
}

// Runs the waiting re-checks now instead of at their scheduled time (the tests use this).
export async function runPendingRetries() {
  clearTimeout(timer);
  await processQueue();
}

// Records what a re-check found on each order. The saved address stays the one the
// customer confirmed; only the flags change.
async function markOrders(orderIds, address, flags) {
  for (const orderId of orderIds) {
    try {
      await updateOrderFulfillment(orderId, { method: 'shipping', shippingAddress: address, ...flags });
    } catch (err) {
      console.error(`Failed to update order ${orderId} after address re-verification:`, err);
    }
  }
}

async function processQueue() {
  timer = null;
  const batch = pending;
  pending = [];
  for (const { orderIds, address } of batch) {
    const result = await validateAddress(address);
    if (result.verified === true) {
      // Google had to correct something: leave the order marked for staff to look over.
      if (!result.changed) await markOrders(orderIds, address, { addressVerified: true });
    } else if (result.reason === 'rejected') {
      // Too late to turn the order away, so Order Tracking says the address failed.
      await markOrders(orderIds, address, { addressVerified: false, addressCheckFailed: true });
    } else if (result.reason === 'error' || result.reason === 'rate_limited') {
      // Still couldn't be checked: try again later. Any real answer ends it;
      // there's deliberately no cap on the number of retries otherwise.
      pending.push({ orderIds, address });
    }
  }
  if (pending.length > 0) armTimer();
}
