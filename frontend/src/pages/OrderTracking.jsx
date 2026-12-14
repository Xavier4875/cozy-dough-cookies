import { useEffect, useRef, useState } from 'react';
import { useAuth } from '../context/useAuth.js';
import Mascot from '../components/Mascot.jsx';
import OrderHistoryList from '../components/OrderHistoryList.jsx';
import RewardTag from '../components/RewardTag.jsx';
import {
  PICKUP_OPEN_MINUTES,
  PICKUP_CLOSE_MINUTES,
  PICKUP_EXTENDED_NOTICE_MS,
  dietaryMarker,
  sizeLabelWithMarker,
  isRewardItem,
  itemPriceText,
} from '../constants.js';
import { describePaymentMethod } from '../paymentMethod.js';
import { uspsTrackingUrl } from '../tracking.js';
import { isFinishedOrder, groupIntoOrderSets, openOrderSets, orderSetLabel } from '../orderSets.js';
import {
  canRefundRecentOrder,
  isRefundedAfterPickup,
  requestOrderRefund,
  applyRefundToOrder,
} from '../orderRefund.js';
import { isAddressUnverified } from '../unverifiedAddress.js';
import './OrderTracking.css';

// Time-slot options for the staff pickup-time edit form — same grid-of-
// buttons approach as the customer's PickupScheduleModal, just built inline
// here rather than imported, since nothing outside this file uses this list.
const PICKUP_TIME_SLOTS = [];
for (let minutes = PICKUP_OPEN_MINUTES; minutes <= PICKUP_CLOSE_MINUTES; minutes += 15) {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  PICKUP_TIME_SLOTS.push(`${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`);
}

// pickupDate/time are plain wall-clock strings (see formatPickupDateTime
// below) — built as a local Date the same way, so this compares apples to
// apples against the real current moment. minNoticeMs is 0 for a regular
// order (just "has this already passed") or PICKUP_EXTENDED_NOTICE_MS for
// an order containing a gluten-free/sugar-free item, matching the same
// floor PickupScheduleModal and the server (validateExtendedPickupNotice in
// backend/index.js) hold a customer's own request to.
function isSlotTooSoon(pickupDate, time, minNoticeMs = 0) {
  if (!pickupDate) return false;
  const [year, month, day] = pickupDate.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return new Date(year, month - 1, day, hour, minute).getTime() - Date.now() < minNoticeMs;
}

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

// When the customer's agreement to the pickup notice was recorded: a real
// instant (ISO, from the server), shown in the viewer's own time zone and
// labelled with it, so the time can't be misread.
function formatNoticeAgreedAt(isoString) {
  return new Date(isoString).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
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
// and it stays correct even after staff edit the pickup time here.
function isSameDayPickup(order) {
  const placed = new Date(order.createdAt);
  const placedKey = `${placed.getFullYear()}-${String(placed.getMonth() + 1).padStart(2, '0')}-${String(placed.getDate()).padStart(2, '0')}`;
  return order.fulfillment.pickupDate === placedKey;
}

// order.status progresses placed -> confirmed -> ready -> completed for both
// fulfillment methods; STAGE_LABELS is the only place that method-specific
// wording lives (the backend just tracks generic stage names). Used both for
// the stage-pill button text and the "current stage" label in Recent Orders.
const STAGE_LABELS = {
  pickup: {
    placed: 'Placed',
    confirmed: 'Confirmed',
    ready: 'Ready for Pickup',
    completed: 'Picked Up',
    canceled: 'Canceled',
  },
  shipping: {
    placed: 'Placed',
    confirmed: 'Confirmed',
    ready: 'Shipped',
    completed: 'Delivered',
    canceled: 'Canceled',
  },
};

// The three stages staff can freely move an order between (in either
// direction) right up until it's completed — completion is a separate,
// one-way action, not one of these.
const ACTIVE_STAGES = ['placed', 'confirmed', 'ready'];

// Color/checkmark treatment for each stage, same across both fulfillment
// methods: gray (nothing's happened yet) -> green checkmark -> blue
// checkmark. 'completed' reuses 'ready's blue — it's the same milestone
// tier, just the final step of it. 'canceled' gets its own red/✕ treatment
// (see StatusBadge) since it isn't a "step completed successfully" the way
// the others are.
const STAGE_BADGE_CLASS = {
  placed: 'order-tracking-status-badge--placed',
  confirmed: 'order-tracking-status-badge--confirmed',
  ready: 'order-tracking-status-badge--ready',
  completed: 'order-tracking-status-badge--ready',
  canceled: 'order-tracking-status-badge--canceled',
};

// Plain colored text, not a button — this is a status indicator, not a
// control (the actual control is the "Change Order Status" button next to
// it in the active-order row).
function StatusBadge({ status, label }) {
  const prefix = status === 'placed' ? '' : status === 'canceled' ? '✕ ' : '✓ ';
  return (
    <span className={'order-tracking-status-badge ' + STAGE_BADGE_CLASS[status]}>
      {prefix}
      {label}
    </span>
  );
}

// The pickup row's own state is just the requested time (the order's overall
// stage lives in OrderStatusCell below), so Edit is always available here
// regardless of stage, right up until the order is completed (readOnly).
// Saving an edit here also bumps the order out of 'placed' server-side (see
// confirm-pickup in backend/index.js) — confirming/adjusting the pickup time
// doubles as confirming the order, so this stays a one-click action instead
// of also requiring OrderStatusCell's "Change Order Status" control.
function PickupTimeCell({
  order,
  readOnly,
  isEditing,
  editForm,
  onEditFormChange,
  isSaving,
  error,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
}) {
  // Same floor a customer's own request would be held to (see
  // PickupScheduleModal) — a staff edit shouldn't be able to move a
  // gluten-free/sugar-free order's pickup inside the 48-hour window just
  // because it's coming from the staff side.
  const requiresExtendedNotice = order.items.some((item) => dietaryMarker(item.type));
  const minNoticeMs = requiresExtendedNotice ? PICKUP_EXTENDED_NOTICE_MS : 0;

  if (!readOnly && isEditing) {
    return (
      <div className="order-tracking-edit-form">
        {requiresExtendedNotice && (
          <p className="order-tracking-notice-note">
            Gluten-free/sugar-free orders need at least 48 hours notice for pickup.
          </p>
        )}
        <label>
          Date
          <input
            type="date"
            value={editForm.pickupDate}
            onChange={(e) => onEditFormChange({ ...editForm, pickupDate: e.target.value })}
          />
        </label>
        <label>
          Time
          <div className="order-tracking-time-grid">
            {PICKUP_TIME_SLOTS.map((time) => {
              const isSelected = time === editForm.pickupTime;
              // The order's already-selected time stays clickable/visible
              // even if it's since slipped past the floor — only other
              // disallowed slots gray out, since disabling the current value
              // would make an existing edit look stuck.
              const isPast = !isSelected && isSlotTooSoon(editForm.pickupDate, time, minNoticeMs);
              return (
                <button
                  type="button"
                  key={time}
                  disabled={isPast}
                  className={
                    'order-tracking-time-slot' +
                    (isSelected ? ' order-tracking-time-slot--selected' : '') +
                    (isPast ? ' order-tracking-time-slot--disabled' : '')
                  }
                  onClick={() => onEditFormChange({ ...editForm, pickupTime: time })}
                >
                  {formatTime12h(time)}
                </button>
              );
            })}
          </div>
        </label>
        <label>
          Note to customer (optional)
          <textarea
            value={editForm.note}
            onChange={(e) => onEditFormChange({ ...editForm, note: e.target.value })}
            placeholder="e.g. We're closed at that time — moved you to 2:00 PM."
          />
        </label>
        {error && <p className="order-tracking-action-error">{error}</p>}
        <div className="order-tracking-edit-actions">
          <button type="button" onClick={onCancelEdit} disabled={isSaving}>
            Cancel
          </button>
          <button type="button" className="order-tracking-save-btn" onClick={onSaveEdit} disabled={isSaving}>
            {isSaving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      <div className="order-tracking-stage-value">
        <span>
          {order.fulfillment.pickupDate && order.fulfillment.pickupTime
            ? isSameDayPickup(order)
              ? `Same Day Pickup: ${formatTime12h(order.fulfillment.pickupTime)}`
              : formatPickupDateTime(order.fulfillment.pickupDate, order.fulfillment.pickupTime)
            : 'Not yet scheduled'}
        </span>
        {/* order.confirmedAt, not order.status !== 'placed' — a canceled
            order can reach a non-'placed' status without ever having
            actually been confirmed (e.g. canceled directly from Placed). */}
        {order.confirmedAt && <span className="order-tracking-confirmed-badge">Confirmed ✓</span>}
      </div>
      {order.fulfillment.staffNote && (
        <p className="order-tracking-staff-note">Note: {order.fulfillment.staffNote}</p>
      )}
      {/* Proof that the customer agreed to the pickup notice (request-only time,
          forfeited with no refund after 24 hours) when placing the order — worth
          checking before treating an unclaimed order as forfeited. Orders placed
          before this was recorded have none. See backend/pickup/notice.js. */}
      <p className="order-tracking-staff-note">
        {order.pickupNotice
          ? `Agreed to the pickup notice on ${formatNoticeAgreedAt(order.pickupNotice.acknowledgedAt)}`
          : 'No agreement to the pickup notice on file'}
      </p>
      {!readOnly && error && <p className="order-tracking-action-error">{error}</p>}
      {!readOnly && (
        <div className="order-tracking-stage-actions">
          <button type="button" onClick={onStartEdit} disabled={isSaving}>
            Edit
          </button>
        </div>
      )}
    </>
  );
}

// The modal behind "Change Order Status" — lists the freely-correctable stages
// (forward or backward), plus "Picked Up" for a pickup order, pre-highlighting
// whichever comes right after the order's current one as a "Suggested" default.
// Every option stays clickable regardless (staff can pick any of them, not just
// the suggestion). A stage applies immediately and closes the modal; "Picked
// Up" (and "Shipped", which needs a tracking number) opens its own popup first.
function ChangeStatusModal({ status, stages, labels, isSaving, error, onSelect, onClose }) {
  const nextStage = stages[stages.indexOf(status) + 1];

  return (
    <div className="change-status-overlay" onClick={onClose}>
      <div className="change-status-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Change Order Status</h2>
        {error && <p className="order-tracking-action-error">{error}</p>}
        <div className="change-status-options">
          {stages.map((stage) => (
            <button
              key={stage}
              type="button"
              className={
                'change-status-option' +
                (stage === status ? ' change-status-option--current' : '') +
                (stage === nextStage ? ' change-status-option--suggested' : '')
              }
              onClick={() => onSelect(stage)}
              disabled={isSaving || stage === status}
            >
              {labels[stage]}
              {stage === nextStage && <span className="change-status-suggested-tag">Suggested</span>}
            </button>
          ))}
        </div>
        <div className="change-status-actions">
          <button type="button" onClick={onClose} disabled={isSaving}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}

// Asks for the tracking number when a shipping order is marked as shipped, and
// again (prefilled) when staff correct it. The customer is emailed the number,
// so nothing is saved until the button here is pressed; the server checks the
// number (see backend/shipping/tracking.js) and its message shows here.
function TrackingNumberModal({ current, isShipped, isSaving, error, onSubmit, onClose }) {
  const [value, setValue] = useState(current ?? '');
  const editing = isShipped && Boolean(current);

  return (
    <div className="change-status-overlay" onClick={isSaving ? undefined : onClose}>
      <form
        className="change-status-modal tracking-number-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(value);
        }}
      >
        <h2>{editing ? 'Edit Tracking Number' : isShipped ? 'Add Tracking Number' : 'Mark as Shipped'}</h2>
        <p>
          {editing
            ? 'The customer will be emailed the corrected number.'
            : 'The customer will be emailed that their order has shipped, with this number.'}
        </p>
        <label>
          USPS tracking number
          <input
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
          />
        </label>
        {error && <p className="order-tracking-action-error">{error}</p>}
        <div className="tracking-number-actions">
          <button type="button" onClick={onClose} disabled={isSaving}>
            Cancel
          </button>
          <button type="submit" className="order-tracking-save-btn" disabled={isSaving || !value.trim()}>
            {isSaving ? 'Saving…' : editing ? 'Save and email customer' : 'Send to customer'}
          </button>
        </div>
      </form>
    </div>
  );
}

// The last check before a pickup order is marked Picked Up. That is one-way (the
// order leaves Active Orders and the customer is emailed), so nothing is saved
// until the button here is pressed. It names the order so the wrong one is easy
// to spot, and says so when the order was never marked Ready for Pickup.
function PickedUpModal({ order, isSaving, error, onConfirm, onClose }) {
  const setLabel = orderSetLabel(order);
  return (
    <div className="change-status-overlay" onClick={isSaving ? undefined : onClose}>
      <div className="change-status-modal tracking-number-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Mark as Picked Up?</h2>
        <p>
          <strong>
            {order.contact.firstName} {order.contact.lastName}
          </strong>
          {setLabel && ` — ${setLabel}`}
          <br />
          {order.items.map((item) => `${item.flavor} (${sizeLabelWithMarker(item)}) × ${item.qty}`).join(', ')}
          <br />${order.total.toFixed(2)}
        </p>
        {order.status !== 'ready' && (
          <p>
            This order is still marked <strong>{STAGE_LABELS.pickup[order.status]}</strong>, not{' '}
            {STAGE_LABELS.pickup.ready}.
          </p>
        )}
        <p>The customer will be emailed that it was picked up. This can&apos;t be undone.</p>
        {error && <p className="order-tracking-action-error">{error}</p>}
        <div className="tracking-number-actions">
          <button type="button" onClick={onClose} disabled={isSaving}>
            Cancel
          </button>
          <button type="button" className="order-tracking-save-btn" onClick={onConfirm} disabled={isSaving}>
            {isSaving ? 'Saving…' : 'Yes, picked up'}
          </button>
        </div>
      </div>
    </div>
  );
}

// The saved number, linked to USPS. Shown on shipped shipping orders.
function TrackingLine({ trackingNumber }) {
  return (
    <p className="order-tracking-staff-note">
      Tracking:{' '}
      <a href={uspsTrackingUrl(trackingNumber)} target="_blank" rel="noreferrer">
        {trackingNumber}
      </a>
    </p>
  );
}

// The general stage control, shared by both fulfillment methods: a badge
// showing the current stage, and a single "Change Order Status" button that
// opens ChangeStatusModal — the recovery path for misclicks (undoing an
// accidental Confirm is just picking "Placed" there). Marking an order Picked
// Up/Delivered is the one-way action that completes it and ends this
// free-editing window. A pickup order can be marked Picked Up at any time: from
// the status modal, or from the green button that appears once it is 'ready'.
// Either way PickedUpModal asks first. A shipping order can only be marked
// Delivered once it is shipped, from the green button.
// Marking a SHIPPING order as shipped goes through TrackingNumberModal first:
// picking "Shipped" only opens it, and the status changes when the number is sent.
function OrderStatusCell({ order, method, readOnly, isSaving, error, onSetStatus, onComplete, onClearError }) {
  const { status } = order;
  const labels = STAGE_LABELS[method];
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isTrackingOpen, setIsTrackingOpen] = useState(false);
  const [isPickedUpOpen, setIsPickedUpOpen] = useState(false);
  const isShipping = method === 'shipping';
  const isPickup = method === 'pickup';

  if (readOnly) {
    return (
      <div className="order-tracking-stage-value">
        {/* An order refunded after pickup is stored as canceled but reads "Refunded". */}
        <StatusBadge status={status} label={isRefundedAfterPickup(order) ? 'Refunded' : labels[status]} />
        {order.trackingNumber && <TrackingLine trackingNumber={order.trackingNumber} />}
      </div>
    );
  }

  function openTracking() {
    onClearError();
    setIsTrackingOpen(true);
  }

  function closeTracking() {
    onClearError();
    setIsTrackingOpen(false);
  }

  function openPickedUp() {
    onClearError();
    setIsPickedUpOpen(true);
  }

  function closePickedUp() {
    onClearError();
    setIsPickedUpOpen(false);
  }

  return (
    <>
      {error && !isModalOpen && !isTrackingOpen && !isPickedUpOpen && (
        <p className="order-tracking-action-error">{error}</p>
      )}
      <div className="order-tracking-status-row">
        <StatusBadge status={status} label={labels[status]} />
        <button type="button" onClick={() => setIsModalOpen(true)} disabled={isSaving}>
          Change Order Status
        </button>
      </div>
      {isShipping && order.trackingNumber && <TrackingLine trackingNumber={order.trackingNumber} />}
      {status === 'ready' && (
        <div className="order-tracking-stage-actions">
          <button
            type="button"
            className="order-tracking-confirm-btn"
            onClick={isPickup ? openPickedUp : onComplete}
            disabled={isSaving}
          >
            {isSaving ? 'Saving…' : labels.completed}
          </button>
          {isShipping && (
            <button type="button" onClick={openTracking} disabled={isSaving}>
              {order.trackingNumber ? 'Edit tracking number' : 'Add tracking number'}
            </button>
          )}
        </div>
      )}
      {isModalOpen && (
        <ChangeStatusModal
          status={status}
          stages={isPickup ? [...ACTIVE_STAGES, 'completed'] : ACTIVE_STAGES}
          labels={labels}
          isSaving={isSaving}
          error={error}
          onSelect={(stage) => {
            setIsModalOpen(false);
            if (stage === 'completed') openPickedUp();
            else if (isShipping && stage === 'ready') openTracking();
            else onSetStatus(stage);
          }}
          onClose={() => setIsModalOpen(false)}
        />
      )}
      {isPickedUpOpen && (
        <PickedUpModal
          order={order}
          isSaving={isSaving}
          error={error}
          onConfirm={async () => {
            // Stays open, showing the reason, if the server refuses it.
            if (await onComplete()) setIsPickedUpOpen(false);
          }}
          onClose={closePickedUp}
        />
      )}
      {isTrackingOpen && (
        <TrackingNumberModal
          current={order.trackingNumber}
          isShipped={status === 'ready'}
          isSaving={isSaving}
          error={error}
          onSubmit={async (trackingNumber) => {
            // Stays open, showing the reason, if the server refuses it.
            if (await onSetStatus('ready', trackingNumber)) setIsTrackingOpen(false);
          }}
          onClose={closeTracking}
        />
      )}
    </>
  );
}

// Shown only in Recent Orders (readOnly) — the placement time already has
// its own line above the table, so this only needs the later stages.
function OrderTimeline({ order }) {
  const isShipping = order.fulfillment?.method === 'shipping';
  const readyLabel = isShipping ? 'Shipped' : 'Ready for Pickup';
  const completedLabel = isShipping ? 'Delivered' : 'Picked Up';

  return (
    <ul className="order-tracking-timeline">
      {order.confirmedAt && (
        <li>
          <span>Confirmed</span>
          <span>{formatOrderDate(order.confirmedAt)}</span>
        </li>
      )}
      {order.readyAt && (
        <li>
          <span>{readyLabel}</span>
          <span>{formatOrderDate(order.readyAt)}</span>
        </li>
      )}
      {order.completedAt && (
        <li>
          <span>{completedLabel}</span>
          <span>{formatOrderDate(order.completedAt)}</span>
        </li>
      )}
      {order.canceledAt && (
        <li>
          {/* After a refund of a picked-up order the order was not "canceled": it
              was picked up (the row above), then refunded. */}
          <span>{isRefundedAfterPickup(order) ? 'Refund issued' : 'Canceled'}</span>
          <span>{formatOrderDate(order.canceledAt)}</span>
        </li>
      )}
      {order.cancelReason === 'checkout_failed' && (
        <li>
          <span>Reason</span>
          <span>Checkout failed after payment</span>
        </li>
      )}
      {order.refund && (
        <li>
          <span>Refunded</span>
          <span>${(order.refund.amount / 100).toFixed(2)}</span>
        </li>
      )}
      {order.refundSkipped && (
        <li>
          <span>Refund</span>
          <span>None issued</span>
        </li>
      )}
      {describePointsAdjustment(order.pointsAdjustment) && (
        <li>
          <span>Reward points</span>
          <span>{describePointsAdjustment(order.pointsAdjustment)}</span>
        </li>
      )}
    </ul>
  );
}

// "12 taken back, 100 returned" — what canceling an order did to the
// customer's reward points (the order's pointsAdjustment), or '' if nothing
// moved.
function describePointsAdjustment(adjustment) {
  if (!adjustment) return '';
  const parts = [];
  if (adjustment.earnedTakenBack > 0) parts.push(`${adjustment.earnedTakenBack} taken back`);
  if (adjustment.spentReturned > 0) parts.push(`${adjustment.spentReturned} returned`);
  return parts.join(', ');
}

const CANCEL_PHRASE = 'cancel order';

// Two-step confirmation before an order is actually stopped, modeled
// directly on DeleteAccountModal.jsx's warn -> type-to-confirm shape: a
// stray click on the red "✕" only ever reaches the warning step; canceling
// for real requires deliberately typing the phrase.
//
// Canceling refunds the customer's card by default. The checkbox on the
// typing step lets staff cancel *without* a refund instead — for an order
// that's forfeited under the pickup policy — so that choice is made
// deliberately, on the same screen where the cancellation is confirmed. It
// only appears for an order that was actually paid for.
function CancelOrderModal({ order, isSaving, error, onConfirm, onClose }) {
  const [step, setStep] = useState('warn');
  const [typedPhrase, setTypedPhrase] = useState('');
  const [formError, setFormError] = useState('');
  const [refund, setRefund] = useState(true);
  const canRefund = Boolean(order?.payment?.paymentIntentId) && order.total > 0;
  const refundAmount = canRefund ? `$${order.total.toFixed(2)}` : '';
  // Reward points follow the refund: canceling with a refund — or an order that
  // never cost money (paid in points, so there's nothing to refund) — takes
  // back the points it earned and returns the points it spent. Canceling
  // without a refund leaves points alone. Guests have no points account.
  const pointsEarned = order?.customerId ? order.pointsEarned || 0 : 0;
  const pointsSpent = order?.customerId ? order.pointsSpent || 0 : 0;
  const pointsMove = pointsEarned > 0 || pointsSpent > 0;
  const pointsNote = pointsMove
    ? !canRefund || refund
      ? `Reward points: ${[
          pointsEarned > 0 && `${pointsEarned} the customer earned will be taken back`,
          pointsSpent > 0 && `${pointsSpent} they spent will be returned`,
        ]
          .filter(Boolean)
          .join(' and ')}.`
      : 'Reward points will stay as they are.'
    : '';

  function handleSubmit(e) {
    e.preventDefault();
    if (typedPhrase.trim().toLowerCase() !== CANCEL_PHRASE) {
      setFormError(`Type "${CANCEL_PHRASE}" exactly to confirm.`);
      return;
    }
    setFormError('');
    // An order with nothing to refund still asks for the normal (refunding)
    // cancel — the server finds nothing to refund and just returns any points.
    onConfirm({ refund: canRefund ? refund : true });
  }

  return (
    <div className="cancel-order-overlay" onClick={onClose}>
      <div className="cancel-order-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Cancel {orderSetLabel(order) || 'Order'}</h2>
        {step === 'warn' ? (
          <>
            <p>
              Are you sure you&apos;d like to cancel this order? This can&apos;t be undone.
              {canRefund && ` The customer will be refunded ${refundAmount} unless you change that on the next step.`}
            </p>
            <div className="cancel-order-actions">
              <button type="button" className="cancel-order-cancel-btn" onClick={onClose}>
                No
              </button>
              <button type="button" className="cancel-order-confirm-btn" onClick={() => setStep('type')}>
                Yes
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            {canRefund && (
              <>
                <label className="cancel-order-refund">
                  <input
                    type="checkbox"
                    checked={refund}
                    onChange={(e) => setRefund(e.target.checked)}
                    disabled={isSaving}
                  />
                  <span>Refund {refundAmount} to the customer&apos;s card</span>
                </label>
                {!refund && (
                  <p className="cancel-order-refund-note">
                    The order will be canceled and the customer will <strong>not</strong> be refunded.
                    Use this for an order forfeited under the pickup policy.
                  </p>
                )}
              </>
            )}
            {pointsNote && <p className="cancel-order-points-note">{pointsNote}</p>}
            <p>
              Type <strong>{CANCEL_PHRASE}</strong> below and press Submit to cancel this order
              {canRefund ? (refund ? ' and refund it' : ' without a refund') : ''}.
            </p>
            <input
              type="text"
              className="cancel-order-input"
              value={typedPhrase}
              onChange={(e) => setTypedPhrase(e.target.value)}
              autoFocus
            />
            {(formError || error) && <p className="order-tracking-action-error">{formError || error}</p>}
            <div className="cancel-order-actions">
              <button type="button" className="cancel-order-cancel-btn" onClick={onClose} disabled={isSaving}>
                Close
              </button>
              <button type="submit" className="cancel-order-confirm-btn" disabled={isSaving}>
                {isSaving ? (refund && canRefund ? 'Refunding…' : 'Canceling…') : 'Submit'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

const REFUND_PHRASE = 'refund order';

// Two-step confirmation before refunding an order that was already picked up or
// delivered — the same warn -> type-to-confirm shape as CancelOrderModal, because
// this is just as final: the customer's card is refunded straight away and the
// order can't be reopened. The first step names the order (who, what, how much)
// so the wrong one is easy to spot; the second needs the phrase typed.
//
// There is no "refund or not" choice here (unlike canceling a not-yet-made order):
// refunding is the whole point of this action. What it does to the customer's
// reward points is spelled out, since the points follow the money.
function RefundOrderModal({ order, isSaving, error, onConfirm, onClose }) {
  const [step, setStep] = useState('warn');
  const [typedPhrase, setTypedPhrase] = useState('');
  const [formError, setFormError] = useState('');
  const paid = Boolean(order?.payment?.paymentIntentId) && order.total > 0;
  const refundAmount = paid ? `$${order.total.toFixed(2)}` : '';
  const pointsEarned = order?.customerId ? order.pointsEarned || 0 : 0;
  const pointsSpent = order?.customerId ? order.pointsSpent || 0 : 0;
  const pointsNote =
    pointsEarned > 0 || pointsSpent > 0
      ? `Reward points: ${[
          pointsEarned > 0 && `${pointsEarned} the customer earned will be taken back`,
          pointsSpent > 0 && `${pointsSpent} they spent will be returned`,
        ]
          .filter(Boolean)
          .join(' and ')}.`
      : '';

  function handleSubmit(e) {
    e.preventDefault();
    if (typedPhrase.trim().toLowerCase() !== REFUND_PHRASE) {
      setFormError(`Type "${REFUND_PHRASE}" exactly to confirm.`);
      return;
    }
    setFormError('');
    onConfirm();
  }

  return (
    <div className="cancel-order-overlay" onClick={onClose}>
      <div className="cancel-order-modal" onClick={(e) => e.stopPropagation()}>
        <h2>Refund {orderSetLabel(order) || 'Order'}</h2>
        {step === 'warn' ? (
          <>
            <p>
              <strong>
                {order.contact.firstName} {order.contact.lastName}
              </strong>
              {' — '}
              {order.items.map((item) => `${item.flavor} × ${item.qty}`).join(', ')}
              {' — '}
              ${order.total.toFixed(2)}
            </p>
            <p>
              This order was already {order.fulfillment?.method === 'shipping' ? 'delivered' : 'picked up'}.{' '}
              {paid
                ? `Refunding it sends ${refundAmount} back to the customer's card right away.`
                : 'It was paid for with reward points, so no money is refunded: its points are returned instead.'}{' '}
              The order will be marked <strong>Refunded</strong>, the customer will be emailed, and this can&apos;t
              be undone.
            </p>
            {pointsNote && <p className="cancel-order-points-note">{pointsNote}</p>}
            <div className="cancel-order-actions">
              <button type="button" className="cancel-order-cancel-btn" onClick={onClose}>
                No
              </button>
              <button type="button" className="cancel-order-confirm-btn" onClick={() => setStep('type')}>
                Yes, refund
              </button>
            </div>
          </>
        ) : (
          <form onSubmit={handleSubmit}>
            <p>
              Type <strong>{REFUND_PHRASE}</strong> below and press Submit to refund this order
              {paid ? ` (${refundAmount})` : ''}.
            </p>
            <input
              type="text"
              className="cancel-order-input"
              value={typedPhrase}
              onChange={(e) => setTypedPhrase(e.target.value)}
              autoFocus
            />
            {(formError || error) && <p className="order-tracking-action-error">{formError || error}</p>}
            <div className="cancel-order-actions">
              <button type="button" className="cancel-order-cancel-btn" onClick={onClose} disabled={isSaving}>
                Close
              </button>
              <button type="submit" className="cancel-order-confirm-btn" disabled={isSaving}>
                {isSaving ? 'Refunding…' : 'Submit'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// Orders from one checkout are drawn as one connected block (see OrderSet),
// each headed by its place in the set instead of its own "Placed" line.
function OrderTable({ order, pickupCellProps = {}, statusCellProps = {}, readOnly = false, onCancel, onRefund }) {
  const setLabel = orderSetLabel(order);
  return (
    <>
      <div className={'order-tracking-order-header' + (setLabel ? ' order-tracking-set-header' : '')}>
        <p className="order-tracking-placed-at">{setLabel || `Placed: ${formatOrderDate(order.createdAt)}`}</p>
        {onCancel && (
          <button
            type="button"
            className="order-tracking-cancel-btn"
            onClick={onCancel}
            aria-label={setLabel ? `Cancel ${setLabel}` : 'Cancel order'}
          >
            ✕
          </button>
        )}
        {/* Only passed for Recent Orders, and only shown for an order that is done
            (picked up/delivered) and has something to give back. Past Orders (older
            than a week) has no refund button, and the server refuses those too. */}
        {onRefund && canRefundRecentOrder(order) && (
          <button type="button" className="order-tracking-refund-btn" onClick={onRefund}>
            Refund order
          </button>
        )}
      </div>
      {readOnly && <OrderTimeline order={order} />}
      <table className="order-tracking-table">
        <tbody>
          <tr>
            <th>Customer</th>
            <td>
              {order.contact.firstName} {order.contact.lastName} ({order.email})
            </td>
          </tr>
          <tr>
            <th>Items</th>
            <td>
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
            </td>
          </tr>
          <tr>
            <th>Subtotal</th>
            <td>${order.subtotal.toFixed(2)}</td>
          </tr>
          {order.shippingFee !== undefined && (
            <tr>
              <th>Shipping &amp; handling</th>
              <td>${order.shippingFee.toFixed(2)}</td>
            </tr>
          )}
          <tr>
            <th>Total</th>
            <td>${order.total.toFixed(2)}</td>
          </tr>
          <tr>
            <th>Payment Method</th>
            <td>{describePaymentMethod(order.payment, order)}</td>
          </tr>
          {order.fulfillment?.method && (
            <tr>
              <th>Order Status</th>
              <td>
                <OrderStatusCell
                  order={order}
                  method={order.fulfillment.method}
                  readOnly={readOnly}
                  {...statusCellProps}
                />
              </td>
            </tr>
          )}
          {order.fulfillment?.method === 'pickup' && (
            <tr>
              <th>Requested Pickup Time</th>
              <td>
                <PickupTimeCell order={order} readOnly={readOnly} {...pickupCellProps} />
              </td>
            </tr>
          )}
          {order.fulfillment?.method === 'shipping' && order.fulfillment.shippingAddress && (
            <tr>
              <th>Shipping Address</th>
              <td>
                {formatShippingAddress(order.fulfillment.shippingAddress)}
                {isAddressUnverified(order) && (
                  <p className="order-tracking-unverified-note" role="status">
                    {order.fulfillment.addressCheckFailed ? (
                      <>
                        <strong>⚠ Address failed the check</strong>
                        Confirm it with the customer before shipping.
                      </>
                    ) : (
                      <>
                        <strong>⚠ Address not verified yet</strong>
                        Check it before shipping.
                      </>
                    )}
                  </p>
                )}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}

// One entry in the Active or Recent list: a single order, or all the orders of
// one checkout joined together. `renderOrder` draws one order's table, so each
// keeps its own status, buttons and pickup time.
function OrderSet({ orders, renderOrder }) {
  const [first] = orders;
  return (
    <div className="order-tracking-order">
      {first.checkout ? (
        <>
          <p className="order-tracking-placed-at">
            Placed: {formatOrderDate(first.createdAt)} · {first.checkout.orderIds.length} orders from one checkout
          </p>
          <div className="order-tracking-set">
            {orders.map((order) => (
              <div key={order.orderId} className="order-tracking-set-member">
                {renderOrder(order)}
              </div>
            ))}
          </div>
        </>
      ) : (
        renderOrder(first)
      )}
    </div>
  );
}

const SEARCH_FIELDS = [
  { value: 'firstName', label: 'First Name' },
  { value: 'lastName', label: 'Last Name' },
  { value: 'email', label: 'Email' },
];

// Staff's lookup tool: search registered customers and guest checkouts by
// one field, or (query empty) see every distinct guest by default — guests
// never get a Customers row, so this is their only way to be found again.
// Debounced 300ms so fast typing doesn't fire the search endpoint (which
// backs two full-table Scans — see backend/index.js) once per keystroke.
// Selecting a result hands its full order history to OrderHistoryList, the
// same component the customer sees on their own My Orders page.
function PastOrdersPanel({ getIdToken }) {
  const [field, setField] = useState('firstName');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [selectedAccount, setSelectedAccount] = useState(null);
  const [accountOrders, setAccountOrders] = useState([]);
  const [accountOrdersLoading, setAccountOrdersLoading] = useState(false);

  // Guards against a slow, stale account-history fetch clobbering a newer
  // one — e.g. select A, go back before it resolves, select B; without this,
  // A's response could still land after B's and overwrite B's orders while
  // the header keeps reading "B's Orders". Keyed by customerId/email rather
  // than a boolean flag since (unlike the debounced search effect above)
  // this fires from a plain event handler, not a useEffect with its own
  // cleanup — a ref holding "whichever account was selected most recently"
  // is the equivalent for that shape.
  const latestAccountKeyRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    setResultsLoading(true);
    const timer = setTimeout(async () => {
      try {
        const token = await getIdToken();
        const params = new URLSearchParams({ field, q: query });
        const res = await fetch(`/api/customers/search?${params}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!cancelled) setResults(res.ok ? data.accounts : []);
      } catch {
        if (!cancelled) setResults([]);
      } finally {
        if (!cancelled) setResultsLoading(false);
      }
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [field, query]);

  function handleSelectAccount(account) {
    const requestKey = account.customerId ?? account.email;
    latestAccountKeyRef.current = requestKey;
    setSelectedAccount(account);
    setAccountOrdersLoading(true);
    (async () => {
      try {
        const token = await getIdToken();
        const params = account.customerId
          ? new URLSearchParams({ customerId: account.customerId })
          : new URLSearchParams({ email: account.email });
        const res = await fetch(`/api/orders/history?${params}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (latestAccountKeyRef.current !== requestKey) return;
        setAccountOrders(res.ok ? data.orders : []);
      } catch {
        if (latestAccountKeyRef.current !== requestKey) return;
        setAccountOrders([]);
      } finally {
        if (latestAccountKeyRef.current === requestKey) setAccountOrdersLoading(false);
      }
    })();
  }

  if (selectedAccount) {
    return (
      <div className="order-tracking-past-orders">
        <button type="button" className="order-tracking-search-back" onClick={() => setSelectedAccount(null)}>
          ← Back to search
        </button>
        <h2>
          {selectedAccount.firstName} {selectedAccount.lastName}&apos;s Orders
        </h2>
        <OrderHistoryList orders={accountOrders} loading={accountOrdersLoading} />
      </div>
    );
  }

  const fieldLabel = SEARCH_FIELDS.find((f) => f.value === field).label;

  return (
    <div className="order-tracking-past-orders">
      <div className="order-tracking-search-row">
        <label>
          Search by
          <select value={field} onChange={(e) => setField(e.target.value)} className="order-tracking-search-select">
            {SEARCH_FIELDS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
        </label>
        <input
          type="text"
          className="order-tracking-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search by ${fieldLabel.toLowerCase()}...`}
        />
      </div>
      {resultsLoading ? (
        <p className="empty-cart">Loading...</p>
      ) : results.length === 0 ? (
        <p className="empty-cart">{query ? 'No matching accounts.' : 'No guest orders yet.'}</p>
      ) : (
        <div className="order-tracking-search-results">
          {results.map((account) => (
            <button
              key={account.customerId ?? account.email}
              type="button"
              className="order-tracking-search-result"
              onClick={() => handleSelectAccount(account)}
            >
              {account.firstName} {account.lastName} ({account.email})
              {account.type === 'guest' && <span className="order-tracking-search-guest-tag">Guest</span>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function OrderTracking() {
  const { isAuthenticated, user, getIdToken } = useAuth();
  const [tab, setTab] = useState('active');
  const [activeOrders, setActiveOrders] = useState([]);
  const [activeOrdersLoading, setActiveOrdersLoading] = useState(false);
  const [recentOrders, setRecentOrders] = useState([]);
  const [recentOrdersLoading, setRecentOrdersLoading] = useState(false);
  const [recentOrdersFetched, setRecentOrdersFetched] = useState(false);

  // Pickup edit state — only one order's row is ever mid-edit at a time, but
  // "saving" and "error" are tracked per order id since any row's status
  // pills/Complete button can be clicked independent of which (if any) row
  // is mid-edit. Shared across submitPickupConfirmation, handleSetStatus,
  // and handleComplete — only one action is ever in flight for a given
  // order at a time either way.
  const [editingOrderId, setEditingOrderId] = useState(null);
  const [editForm, setEditForm] = useState({ pickupDate: '', pickupTime: '', note: '' });
  const [savingOrderId, setSavingOrderId] = useState(null);
  const [errorsByOrderId, setErrorsByOrderId] = useState({});

  // Which order's cancel-confirmation modal is open — only one at a time,
  // same shape as editingOrderId.
  const [cancelingOrderId, setCancelingOrderId] = useState(null);

  // Same, for refunding an order that was already picked up (Recent Orders).
  const [refundingOrderId, setRefundingOrderId] = useState(null);

  const isStaff = isAuthenticated && user.role === 'staff';

  useEffect(() => {
    if (!isStaff) return;
    let cancelled = false;
    (async () => {
      setActiveOrdersLoading(true);
      try {
        const token = await getIdToken();
        const res = await fetch('/api/orders/active', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!cancelled) setActiveOrders(res.ok ? data.orders : []);
      } catch {
        if (!cancelled) setActiveOrders([]);
      } finally {
        if (!cancelled) setActiveOrdersLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isStaff]);

  // Recent Orders is fetched lazily, the first time that tab is opened —
  // there's no reason to pay for it on every Order Tracking visit.
  useEffect(() => {
    if (!isStaff || tab !== 'recent' || recentOrdersFetched) return;
    let cancelled = false;
    (async () => {
      setRecentOrdersLoading(true);
      try {
        const token = await getIdToken();
        const res = await fetch('/api/orders/recent', {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const data = await res.json();
        if (!cancelled) {
          setRecentOrders(res.ok ? data.orders : []);
          setRecentOrdersFetched(true);
        }
      } catch {
        if (!cancelled) {
          setRecentOrders([]);
          setRecentOrdersFetched(true);
        }
      } finally {
        if (!cancelled) setRecentOrdersLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isStaff, tab, recentOrdersFetched]);

  // Save handler for confirming or editing a pickup time. The backend saves
  // the new time and, for an order still at 'placed', also moves it to
  // 'confirmed' (see confirm-pickup in backend/index.js); an order already
  // past 'placed' keeps its stage, so this works in any stage.
  //
  // Re-checks the picked time against a freshly-read now before ever
  // touching the network — the grid's "grayed out" state only updates on a
  // re-render, so a slot that was valid when the edit form opened can have
  // since slipped past the floor (or into the past) if staff sat on the
  // form a while. The server independently re-validates this exact rule
  // regardless (validatePickupDateTime/validateExtendedPickupNotice in
  // backend/index.js), so this is purely about failing fast in the UI
  // instead of a doomed round trip.
  async function submitPickupConfirmation(orderId, pickupDate, pickupTime, note, requiresExtendedNotice) {
    const minNoticeMs = requiresExtendedNotice ? PICKUP_EXTENDED_NOTICE_MS : 0;
    if (isSlotTooSoon(pickupDate, pickupTime, minNoticeMs)) {
      setErrorsByOrderId((prev) => ({
        ...prev,
        [orderId]: requiresExtendedNotice
          ? 'That time no longer clears the 48-hour notice window — please pick a later one.'
          : 'That time has since passed — please pick a new one.',
      }));
      return;
    }
    setSavingOrderId(orderId);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/orders/${orderId}/confirm-pickup`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({ pickupDate, pickupTime, note }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorsByOrderId((prev) => ({ ...prev, [orderId]: data.error || 'Failed to update pickup time.' }));
        return;
      }
      // data is { fulfillment, ...status fields } — the status fields are
      // only present when this confirm/edit also bumped the order out of
      // 'placed' (see the comment on confirm-pickup in backend/index.js),
      // so spreading the whole response merges in whichever it sent.
      setActiveOrders((prev) => prev.map((o) => (o.orderId === orderId ? { ...o, ...data } : o)));
      setEditingOrderId(null);
    } catch {
      setErrorsByOrderId((prev) => ({ ...prev, [orderId]: 'Failed to update pickup time.' }));
    } finally {
      setSavingOrderId(null);
    }
  }

  // The stage-pill click handler — free correction among placed/confirmed/
  // ready, any direction, for either fulfillment method. This is the
  // recovery path for misclicks: setting status back to 'placed' undoes an
  // accidental confirm.
  // `trackingNumber` goes with 'ready' on a shipping order. Returns true if the
  // server saved the change, so the tracking-number popup knows to close.
  async function handleSetStatus(orderId, status, trackingNumber) {
    setSavingOrderId(orderId);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/orders/${orderId}/set-status`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token && { Authorization: `Bearer ${token}` }),
        },
        body: JSON.stringify({ status, trackingNumber }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorsByOrderId((prev) => ({ ...prev, [orderId]: data.error || 'Failed to update order status.' }));
        return false;
      }
      setActiveOrders((prev) => prev.map((o) => (o.orderId === orderId ? { ...o, ...data } : o)));
      return true;
    } catch {
      setErrorsByOrderId((prev) => ({ ...prev, [orderId]: 'Failed to update order status.' }));
      return false;
    } finally {
      setSavingOrderId(null);
    }
  }

  // The one remaining one-way action — marking an order picked up/delivered. It
  // leaves Active Orders immediately, unless another order from the same
  // checkout is still open: then it stays beside it, marked done (see
  // openOrderSets). It shows up under Recent Orders next time that tab is opened.
  // Returns true if the server saved it, so the Picked Up popup knows to close.
  async function handleComplete(orderId) {
    setSavingOrderId(orderId);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/orders/${orderId}/complete`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorsByOrderId((prev) => ({ ...prev, [orderId]: data.error || 'Failed to complete order.' }));
        return false;
      }
      setActiveOrders((prev) => prev.map((o) => (o.orderId === orderId ? { ...o, ...data } : o)));
      setRecentOrdersFetched(false);
      return true;
    } catch {
      setErrorsByOrderId((prev) => ({ ...prev, [orderId]: 'Failed to complete order.' }));
      return false;
    } finally {
      setSavingOrderId(null);
    }
  }

  // The other terminal action — stopping an order entirely, reachable from
  // any active stage (not gated to 'ready' the way handleComplete is). Same
  // shape as handleComplete: mark it done in the list (which drops it from
  // Active Orders unless its set is still open), and refresh the Recent Orders
  // cache next time that tab opens. `refund` says whether
  // the customer's card is refunded; the server refunds first and, if Stripe
  // refuses, leaves the order active and answers with the reason — which the
  // dialog shows, so the order stays open for a retry.
  async function handleCancelOrder(orderId, { refund }) {
    setSavingOrderId(orderId);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
    try {
      const token = await getIdToken();
      const res = await fetch(`/api/orders/${orderId}/cancel`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
        body: JSON.stringify({ refund }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorsByOrderId((prev) => ({ ...prev, [orderId]: data.error || 'Failed to cancel order.' }));
        return;
      }
      setActiveOrders((prev) => prev.map((o) => (o.orderId === orderId ? { ...o, ...data } : o)));
      setRecentOrdersFetched(false);
      setCancelingOrderId(null);
    } catch {
      setErrorsByOrderId((prev) => ({ ...prev, [orderId]: 'Failed to cancel order.' }));
    } finally {
      setSavingOrderId(null);
    }
  }

  // Refunds an order from Recent Orders that was already picked up/delivered.
  // The server refunds the card first and, if Stripe refuses, leaves the order
  // completed and says why — shown inside the dialog so staff can retry. On
  // success the row is updated in place (it reads "Refunded" and loses its button).
  async function handleRefundOrder(orderId) {
    setSavingOrderId(orderId);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
    const { data, error } = await requestOrderRefund(getIdToken, orderId);
    setSavingOrderId(null);
    if (error) {
      setErrorsByOrderId((prev) => ({ ...prev, [orderId]: error }));
      return;
    }
    setRecentOrders((prev) => prev.map((o) => (o.orderId === orderId ? applyRefundToOrder(o, data) : o)));
    setRefundingOrderId(null);
  }

  function handleStartEdit(order) {
    setEditingOrderId(order.orderId);
    setEditForm({
      pickupDate: order.fulfillment.pickupDate,
      pickupTime: order.fulfillment.pickupTime,
      note: '',
    });
    setErrorsByOrderId((prev) => ({ ...prev, [order.orderId]: '' }));
  }

  function handleCancelEdit(orderId) {
    setEditingOrderId(null);
    setErrorsByOrderId((prev) => ({ ...prev, [orderId]: '' }));
  }

  const activeSets = openOrderSets(activeOrders);

  // A finished order is only here because its set is still open: shown as done, with nothing left to click.
  function renderActiveOrder(order) {
    if (isFinishedOrder(order)) return <OrderTable order={order} readOnly />;
    return (
      <OrderTable
        order={order}
        pickupCellProps={{
          isEditing: editingOrderId === order.orderId,
          editForm,
          onEditFormChange: setEditForm,
          isSaving: savingOrderId === order.orderId,
          error: errorsByOrderId[order.orderId],
          onStartEdit: () => handleStartEdit(order),
          onCancelEdit: () => handleCancelEdit(order.orderId),
          onSaveEdit: () =>
            submitPickupConfirmation(
              order.orderId,
              editForm.pickupDate,
              editForm.pickupTime,
              editForm.note,
              order.items.some((item) => dietaryMarker(item.type))
            ),
        }}
        statusCellProps={{
          isSaving: savingOrderId === order.orderId,
          error: errorsByOrderId[order.orderId],
          onSetStatus: (status, trackingNumber) => handleSetStatus(order.orderId, status, trackingNumber),
          onClearError: () => setErrorsByOrderId((prev) => ({ ...prev, [order.orderId]: '' })),
          onComplete: () => handleComplete(order.orderId),
        }}
        onCancel={() => setCancelingOrderId(order.orderId)}
      />
    );
  }

  function renderRecentOrder(order) {
    return (
      <OrderTable
        order={order}
        readOnly
        onRefund={() => {
          setErrorsByOrderId((prev) => ({ ...prev, [order.orderId]: '' }));
          setRefundingOrderId(order.orderId);
        }}
      />
    );
  }

  if (!isStaff) {
    return (
      <div className="order-tracking-page">
        <div className="page-mascot">
          <Mascot />
        </div>
        <p className="staff-access-note">Staff access required.</p>
      </div>
    );
  }

  return (
    <div className="order-tracking-page">
      <div className="page-mascot">
        <Mascot />
      </div>
      <h1>Order Tracking</h1>

      <div className="order-tracking-tabs">
        <button
          type="button"
          className={'order-tracking-tab' + (tab === 'active' ? ' order-tracking-tab--active' : '')}
          onClick={() => setTab('active')}
        >
          Active Orders
        </button>
        <button
          type="button"
          className={'order-tracking-tab' + (tab === 'recent' ? ' order-tracking-tab--active' : '')}
          onClick={() => setTab('recent')}
        >
          Recent Orders
        </button>
        <button
          type="button"
          className={'order-tracking-tab' + (tab === 'past' ? ' order-tracking-tab--active' : '')}
          onClick={() => setTab('past')}
        >
          Past Orders
        </button>
      </div>

      {tab === 'active' &&
        (activeOrdersLoading ? (
          <p className="empty-cart">Loading...</p>
        ) : activeSets.length === 0 ? (
          <p className="empty-cart">No active orders.</p>
        ) : (
          activeSets.map((set) => <OrderSet key={set.key} orders={set.orders} renderOrder={renderActiveOrder} />)
        ))}

      {cancelingOrderId && (
        <CancelOrderModal
          order={activeOrders.find((o) => o.orderId === cancelingOrderId)}
          isSaving={savingOrderId === cancelingOrderId}
          error={errorsByOrderId[cancelingOrderId]}
          onConfirm={(options) => handleCancelOrder(cancelingOrderId, options)}
          onClose={() => setCancelingOrderId(null)}
        />
      )}

      {tab === 'recent' &&
        (recentOrdersLoading ? (
          <p className="empty-cart">Loading...</p>
        ) : recentOrders.length === 0 ? (
          <p className="empty-cart">No recent orders.</p>
        ) : (
          groupIntoOrderSets(recentOrders).map((set) => (
            <OrderSet key={set.key} orders={set.orders} renderOrder={renderRecentOrder} />
          ))
        ))}

      {refundingOrderId && recentOrders.some((o) => o.orderId === refundingOrderId) && (
        <RefundOrderModal
          order={recentOrders.find((o) => o.orderId === refundingOrderId)}
          isSaving={savingOrderId === refundingOrderId}
          error={errorsByOrderId[refundingOrderId]}
          onConfirm={() => handleRefundOrder(refundingOrderId)}
          onClose={() => setRefundingOrderId(null)}
        />
      )}

      {tab === 'past' && <PastOrdersPanel getIdToken={getIdToken} />}
    </div>
  );
}

export default OrderTracking;
