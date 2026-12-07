// A product's price on the menu. Normally just "$2.50" (plus an optional unit like " each"),
// exactly as it always was. While the product is on sale (the backend sends `onSale: true`
// and the `regularPrice`; see SALE in backend/models/Cookie.js) it becomes:
//
//     ~~$2.50~~  $2.00 each  [CHRISTMAS SALE]
//
// the regular price with a red line through it, the sale price next to it, and (when `badge`
// is set) a red marker naming the sale. The words "Regular price" and "Sale price" are there
// for screen readers, which would otherwise read two prices with no way to tell them apart.
//
// `unit` is appended to the current price, including its leading space (" each", " per batch").
function SalePrice({ product, unit = '', badge = false }) {
  const now = `$${product.price.toFixed(2)}`;
  if (!product.onSale) {
    return (
      <>
        {now}
        {unit}
      </>
    );
  }
  return (
    <span className="sale-price">
      <del className="sale-price-old">
        <span className="sr-only">Regular price </span>${product.regularPrice.toFixed(2)}
      </del>
      <strong className="sale-price-now">
        <span className="sr-only">Sale price </span>
        {now}
        {unit}
      </strong>
      {badge && <span className="sale-badge">{product.saleLabel || 'Sale'}</span>}
    </span>
  );
}

export default SalePrice;
