import { useState } from 'react';
import RewardTag from './RewardTag.jsx';
import { sizeLabelWithMarker, isRewardItem, itemPriceText } from '../constants.js';
import { isRefundedAfterPickup } from '../orderRefund.js';
import { uspsTrackingUrl } from '../tracking.js';
import { groupIntoOrderSets, isOpenSet, orderSetLabel } from '../orderSets.js';
import { isAddressUnverified } from '../unverifiedAddress.js';
import './OrderHistoryList.css';

function formatOrderDate(isoString) {
  return new Date(isoString).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

// pickupDate/pickupTime are plain "YYYY-MM-DD"/"HH:MM" wall-clock strings
// (no timezone info — see PickupScheduleModal), so this builds a local Date
// directly from the components rather than parsing them as an ISO instant.
function formatPickupDateTime(pickupDate, pickupTime) {
  const [year, month, day] = pickupDate.split('-').map(Number);
  const [hour, minute] = pickupTime.split(':').map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  return date.toLocaleString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function formatShippingAddress(shippingAddress) {
  // Legacy orders (placed before structured addresses existed) stored this
  // as a plain free-text string — render it as-is rather than crashing.
  if (typeof shippingAddress === 'string') return shippingAddress;
  const { line1, line2, city, state, zip } = shippingAddress;
  return [line1, line2, `${city}, ${state} ${zip}`].filter(Boolean).join(', ');
}

function formatTime12h(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  const period = h < 12 ? 'AM' : 'PM';
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  return `${hour12}:${String(m).padStart(2, '0')} ${period}`;
}

// A pickup date equal to the order's own placement date means the customer
// picked today's date at checkout — this comparison alone tells same-day
// requests apart from ordinary ones, no separate flag stored on the order,
// and it stays correct even if staff later edit the pickup time.
function isSameDayPickup(order) {
  const placed = new Date(order.createdAt);
  const placedKey = `${placed.getFullYear()}-${String(placed.getMonth() + 1).padStart(2, '0')}-${String(placed.getDate()).padStart(2, '0')}`;
  return order.fulfillment.pickupDate === placedKey;
}

// order.status is the internal placed/confirmed/ready/completed pipeline
// staff drive from Order Tracking — this maps it to wording a customer
// should actually see, split by fulfillment method for the two stages whose
// meaning differs (pickup vs. shipping).
function statusLabel(order) {
  const isShipping = order.fulfillment?.method === 'shipping';
  switch (order.status) {
    case 'placed':
      return 'Placed';
    case 'confirmed':
      return 'Confirmed';
    case 'ready':
      return isShipping ? 'Shipped' : 'Ready for pickup';
    case 'completed':
      return isShipping ? 'Delivered' : 'Picked up';
    case 'canceled':
      // An order refunded after it was picked up is stored as canceled, but the
      // customer did have it: say "Refunded".
      return isRefundedAfterPickup(order) ? 'Refunded' : 'Canceled';
    default:
      return order.status;
  }
}

// Color/checkmark treatment matching the same visual language staff see on
// Order Tracking (gray -> green checkmark -> blue checkmark, red X if
// canceled) — so a status change is something a customer actually notices,
// not just a word buried in a line of text.
function statusBadgeClass(status) {
  switch (status) {
    case 'confirmed':
      return 'order-status-badge--confirmed';
    case 'ready':
    case 'completed':
      return 'order-status-badge--ready';
    case 'canceled':
      return 'order-status-badge--canceled';
    default:
      return 'order-status-badge--placed';
  }
}

function statusBadgePrefix(status) {
  if (status === 'placed') return '';
  return status === 'canceled' ? '✕ ' : '✓ ';
}

function OrderCard({ order }) {
  // In a set the date is printed once, above the block, so each card is headed by its place instead.
  const setLabel = orderSetLabel(order);
  return (
    <div className="receipt-order">
      {setLabel ? (
        <p className="receipt-set-header">{setLabel}</p>
      ) : (
        <p className="receipt-order-date">{formatOrderDate(order.createdAt)}</p>
      )}
      <p className="receipt-order-title">
        <span className="order-id">#{order.orderId}</span> —{' '}
        <span className={'order-status-badge ' + statusBadgeClass(order.status)}>
          {statusBadgePrefix(order.status)}
          {statusLabel(order)}
        </span>
      </p>
      {order.fulfillment?.method === 'pickup' &&
        order.fulfillment.pickupDate &&
        order.fulfillment.pickupTime && (
        <p className="receipt-order-pickup">
          {/* order.confirmedAt, not order.status !== 'placed' — a canceled order can
              reach a non-'placed' status without ever having actually been confirmed. */}
          {isSameDayPickup(order) ? (
            <>
              Same Day Pickup ({order.confirmedAt ? 'Confirmed' : 'Requested'}):{' '}
              {formatTime12h(order.fulfillment.pickupTime)}
            </>
          ) : (
            <>
              Pickup Time ({order.confirmedAt ? 'Confirmed' : 'Requested'}):{' '}
              {formatPickupDateTime(order.fulfillment.pickupDate, order.fulfillment.pickupTime)}
            </>
          )}
        </p>
      )}
      {order.fulfillment?.staffNote && (
        <p className="receipt-order-pickup">Note from staff: {order.fulfillment.staffNote}</p>
      )}
      {order.fulfillment?.method === 'shipping' && order.fulfillment.shippingAddress && (
        <p className="receipt-order-pickup">
          Shipping to: {formatShippingAddress(order.fulfillment.shippingAddress)}
        </p>
      )}
      {/* Added by staff when the order ships; the same number is in the "shipped" email. */}
      {order.fulfillment?.method === 'shipping' && order.trackingNumber && (
        <p className="receipt-order-pickup receipt-order-tracking">
          Tracking number:{' '}
          <a href={uspsTrackingUrl(order.trackingNumber)} target="_blank" rel="noreferrer">
            {order.trackingNumber}
          </a>
        </p>
      )}
      {isAddressUnverified(order) && (
        <p className="receipt-order-pickup">
          {order.fulfillment.addressCheckFailed
            ? "We couldn't verify this address — please contact us before your order ships."
            : "Address not verified yet — please double-check it's correct."}
        </p>
      )}
      {order.shippingFee !== undefined && (
        <p className="receipt-order-pickup">
          Shipping &amp; handling: ${order.shippingFee.toFixed(2)}
        </p>
      )}
      <ul className="cart-list">
        {order.items.map((item) => (
          <li key={item.id}>
            <span>
              {item.flavor} ({sizeLabelWithMarker(item)}) × {item.qty}
              {isRewardItem(item) && <RewardTag />}
            </span>
            <span>{itemPriceText(item, item.qty)}</span>
          </li>
        ))}
      </ul>
      <p className="cart-total">Order total: ${order.total.toFixed(2)}</p>
      {order.status === 'canceled' && order.refund && (
        <p className="receipt-order-pickup">
          Refunded ${(order.refund.amount / 100).toFixed(2)} to your original payment method.
        </p>
      )}
      {order.status === 'canceled' && order.pointsAdjustment?.spentReturned > 0 && (
        <p className="receipt-order-pickup">
          {order.pointsAdjustment.spentReturned} reward point{order.pointsAdjustment.spentReturned === 1 ? '' : 's'}{' '}
          returned to your account.
        </p>
      )}
    </div>
  );
}

// One entry in the list: a single order, or all the orders of one checkout
// joined into one block, each with its own status.
function OrderEntry({ orders }) {
  const [first] = orders;
  if (!first.checkout) return <OrderCard order={first} />;
  return (
    <div className="receipt-set">
      <p className="receipt-order-date">
        {formatOrderDate(first.createdAt)} · {first.checkout.orderIds.length} orders from one checkout
      </p>
      <div className="receipt-set-box">
        {orders.map((order) => (
          <OrderCard key={order.orderId} order={order} />
        ))}
      </div>
    </div>
  );
}

// The order list + Active/Past tab switcher shared by the customer-facing
// My Orders page (OrderHistory.jsx) and staff's Past Orders lookup
// (OrderTracking.jsx) — same component, same look, so staff see literally
// what a customer would see on their own account.
function OrderHistoryList({ orders, loading }) {
  const [tab, setTab] = useState('active');

  // An order is "active" until staff mark it picked up/delivered or canceled it;
  // a set of orders stays active until all of them are, so it never splits across
  // the two tabs (the same rule as staff's Active Orders). Unlike Recent Orders
  // there is no 7-day window: the full history stays under Past Orders.
  const visibleSets = groupIntoOrderSets(orders).filter((set) => isOpenSet(set) === (tab === 'active'));

  return (
    <>
      <div className="order-history-tabs">
        <button
          type="button"
          className={'order-history-tab' + (tab === 'active' ? ' order-history-tab--active' : '')}
          onClick={() => setTab('active')}
        >
          Active Orders
        </button>
        <button
          type="button"
          className={'order-history-tab' + (tab === 'past' ? ' order-history-tab--active' : '')}
          onClick={() => setTab('past')}
        >
          Past Orders
        </button>
      </div>

      {loading ? (
        <p className="empty-cart">Loading...</p>
      ) : visibleSets.length === 0 ? (
        <p className="empty-cart">{tab === 'active' ? 'No active orders.' : 'No past orders yet.'}</p>
      ) : (
        visibleSets.map((set) => <OrderEntry key={set.key} orders={set.orders} />)
      )}
    </>
  );
}

export default OrderHistoryList;
