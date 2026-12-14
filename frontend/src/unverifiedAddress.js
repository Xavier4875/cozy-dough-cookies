// Whether a shipping order's address still needs a look: the automatic check couldn't confirm it
// (see backend/shipping/addressCheck.js) and the package hasn't gone out. Once an order is marked
// Shipped (stored as 'ready') the warning has done its job.
export function isAddressUnverified(order) {
  return (
    order.fulfillment?.method === 'shipping' &&
    order.fulfillment.addressVerified === false &&
    (order.status === 'placed' || order.status === 'confirmed')
  );
}
