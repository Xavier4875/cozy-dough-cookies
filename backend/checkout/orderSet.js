// A checkout can hold several orders. Each of them records which one it is and the ids
// of all of them, so staff see them as a set ("Order 1 of 2", "Order 2 of 2") however
// far along each one is. The numbering matches the receipt email. A checkout with a
// single order records nothing.
export function orderSetFields(orderIds, index) {
  return orderIds.length > 1 ? { checkout: { number: index + 1, orderIds } } : {};
}

// The ids of orders that belong to the same checkout as one in `orders`, but aren't in it.
export function missingSetMemberIds(orders) {
  const present = new Set(orders.map((order) => order.orderId));
  return [...new Set(orders.flatMap((order) => order.checkout?.orderIds ?? []))].filter((id) => !present.has(id));
}
