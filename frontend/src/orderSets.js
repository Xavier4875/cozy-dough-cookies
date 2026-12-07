// Orders placed together in one checkout carry `checkout: { number, orderIds }`
// (see backend/checkout/orderSet.js). These put them side by side wherever orders
// are listed: staff's Order Tracking and the order list behind My Orders.

// Picked up/delivered or canceled: nothing more for staff to do with it.
export const isFinishedOrder = (order) => order.status === 'completed' || order.status === 'canceled';

// Splits a list into sets: the orders of one checkout together, in "Order 1 of 2"
// order, and every other order on its own. A set sits where its first listed order
// was, so the list otherwise keeps the order the server sent it in.
export function groupIntoOrderSets(orders) {
  const sets = new Map();
  for (const order of orders) {
    const key = order.checkout?.orderIds[0] ?? order.orderId;
    if (!sets.has(key)) sets.set(key, []);
    sets.get(key).push(order);
  }
  return [...sets].map(([key, members]) => ({
    key,
    orders: members.sort((a, b) => (a.checkout?.number ?? 1) - (b.checkout?.number ?? 1)),
  }));
}

// "Order 1 of 2" for an order placed together with others, otherwise ''.
export function orderSetLabel(order) {
  return order?.checkout ? `Order ${order.checkout.number} of ${order.checkout.orderIds.length}` : '';
}

// A set counts as active until every order in it is finished.
export const isOpenSet = (set) => set.orders.some((order) => !isFinishedOrder(order));

export function openOrderSets(orders) {
  return groupIntoOrderSets(orders).filter(isOpenSet);
}
