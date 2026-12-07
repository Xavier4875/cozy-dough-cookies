// USPS's tracking page for a shipped order's number (we ship with USPS only; see the Policy page).
// Used by staff Order Tracking and by the order history list. The server puts the same link in the
// "your order has shipped" email (backend/shipping/tracking.js).
export function uspsTrackingUrl(trackingNumber) {
  return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(trackingNumber)}`;
}
