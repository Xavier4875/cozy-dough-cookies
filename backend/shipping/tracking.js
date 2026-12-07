// The tracking number staff enter when they mark a shipping order as shipped. It is saved on the
// order as `trackingNumber` and goes into the "your order has shipped" email.
//
// USPS labels print the number in groups ("9400 1118 9956 ..."), so spaces and dashes are dropped
// before it is checked and saved. The check is loose on purpose (USPS has several formats): letters
// and digits only, 8 to 40 of them, at least six of them digits — enough to refuse a blank box, a
// pasted sentence or half a number, without refusing a real label.
export function normalizeTrackingNumber(value) {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[A-Z0-9]{8,40}$/.test(cleaned)) return null;
  if ((cleaned.match(/\d/g) ?? []).length < 6) return null;
  return cleaned;
}

// USPS's own tracking page for a number (we ship with USPS only; see the Policy page).
export function uspsTrackingUrl(trackingNumber) {
  return `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(trackingNumber)}`;
}
