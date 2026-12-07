import { useEffect, useMemo, useRef, useState } from 'react';
import { useCart } from '../context/useCart.js';
import { useAuth } from '../context/useAuth.js';
import CookieGrid from './CookieGrid.jsx';
import FlavorPickerCards from './BucketsGrid.jsx';
import { usePublishHeight } from '../hooks/usePublishHeight.js';
import { useScrollSpy } from '../hooks/useScrollSpy.js';
import {
  COOKIE_SIZES as SIZES,
  SEASONAL_COOKIE_SIZES,
  MENU_CATEGORIES,
  DIETARY_CATEGORIES,
  menuCategoryOf,
} from '../constants.js';

// The sections of the Seasonal tab, laid out like the Regular tab: Singles, Half Dozens and
// Full Dozens (only those a seasonal cookie comes in), then the fixed items, such as the Jolly
// Bucket, last. The fixed items' button and heading are the item's own name when there is just
// one of them.
function seasonalSections(seasonalProducts) {
  const sections = SEASONAL_COOKIE_SIZES.filter((size) => seasonalProducts.some((p) => p[size.flag]));
  const items = seasonalProducts.filter((p) => p.is_item);
  if (items.length === 0) return sections;
  const names = [...new Set(items.map((p) => p.flavor))];
  return [...sections, { key: 'items', flag: 'is_item', label: names.length === 1 ? names[0] : 'Seasonal Items' }];
}

// The notice above each gluten-free/sugar-free tier. Batches don't all hold the same number
// of cookies, so each tier says its own. The number is the one the server sends with the
// product (and uses for shipping fees), so the notice can't drift from it.
function batchNote(product, tierLabel) {
  if (!product.is_batch) return null;
  const batch = tierLabel ? `${tierLabel.toLowerCase()} batch` : 'batch';
  return `One ${batch} is about ${product.physicalCookieUnits} cookies.`;
}

// Everything below the page header on the menu, shared by the desktop Menu
// and the phone MobileMenu (which differ only in the page's own layout):
// the Seasonal (when something is in season) / Regular / Gluten-Free /
// Sugar-Free tabs and, under each, the products. Regular and Seasonal share one
// layout: a row of buttons that jump to a section for each size.
// `sizeNavClassName` is the one thing that differs — the class the section
// nav bar carries in each layout.
//
// The products themselves are drawn from data the backend sends, not from
// anything named here: a type flagged with a `pickerTitle` gets a flavor-
// picker card, one flagged `priceOnCard` shows prices on its cards, and any
// other type just gets a section of cards.
function MenuContent({ sizeNavClassName = 'size-nav' }) {
  const { products } = useCart();
  // The Seasonal tab only exists while there is a seasonal product. It sits right
  // after Regular, and Regular is always the tab the menu opens on. `chosenCategory`
  // is what the customer clicked (null until they do); a choice that no longer
  // exists falls back to Regular.
  const hasSeasonal = products.some((p) => menuCategoryOf(p.type) === 'seasonal');
  const categories = MENU_CATEGORIES.filter((category) => category.key !== 'seasonal' || hasSeasonal);
  const [chosenCategory, setChosenCategory] = useState(null);
  const activeCategory = categories.some((c) => c.key === chosenCategory) ? chosenCategory : 'regular';
  const sectionRefs = useRef({});
  const sizeNavRef = useRef(null);

  // The Regular and Seasonal tabs are both laid out as sections with a row of buttons that
  // jump to them (and highlight the one on screen); the gluten-free/sugar-free tabs are not.
  const regularProducts = products.filter((p) => menuCategoryOf(p.type) === 'regular');
  const seasonalProducts = products.filter((p) => menuCategoryOf(p.type) === 'seasonal');
  const isSeasonal = activeCategory === 'seasonal';
  const sections = isSeasonal ? seasonalSections(seasonalProducts) : SIZES;
  const sectionProducts = isSeasonal ? seasonalProducts : regularProducts;
  const sectionKeyList = sections.map((section) => section.key).join(',');
  const sectionKeys = useMemo(() => (sectionKeyList ? sectionKeyList.split(',') : []), [sectionKeyList]);

  // Publishes size-nav's own height so .size-section's scroll-margin-top
  // (used by scrollIntoView to decide where to stop) reserves exactly the
  // same space the scroll-spy's "stickyBottom" threshold uses — if these
  // drift apart, a click scrolls to a resting spot the scroll-spy doesn't
  // yet consider "arrived," and the button won't highlight until you scroll
  // a little further. (The page publishes the menu header's height too.)
  usePublishHeight(sizeNavRef, '--size-nav-height');

  const { activeKey: activeSize, scrollToKey: scrollToSize } = useScrollSpy({
    sectionRefs,
    stickyBoundaryRef: sizeNavRef,
    keys: sectionKeys,
  });

  // The Regular tab lays products out by COOKIE_SIZES section, so a product
  // that matches none of them has nowhere to appear. (Gluten-free/sugar-free
  // products can't go missing this way — every one of them is drawn.) Say so
  // while developing rather than letting it quietly vanish.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const unplaced = products.filter(
      (p) => menuCategoryOf(p.type) === 'regular' && !SIZES.some((size) => p[size.flag])
    );
    if (unplaced.length > 0) {
      console.warn(
        `${unplaced.length} product(s) match no menu section and won't be shown — add a section to COOKIE_SIZES in constants.js:`,
        unplaced.map((p) => p.id)
      );
    }
  }, [products]);

  const dietary = DIETARY_CATEGORIES[activeCategory];

  return (
    <>
      <div className="menu-category-tabs">
        {categories.map((category) => (
          <button
            key={category.key}
            className={
              'menu-category-tab' +
              (activeCategory === category.key ? ' menu-category-tab--active' : '')
            }
            onClick={() => setChosenCategory(category.key)}
          >
            {category.label}
          </button>
        ))}
      </div>

      {activeCategory === 'regular' || isSeasonal ? (
        <>
          <div className={sizeNavClassName} ref={sizeNavRef}>
            {sections.map((section) => (
              <button
                key={section.key}
                className={
                  'size-nav-btn' + (activeSize === section.key ? ' size-nav-btn--active' : '')
                }
                onClick={() => scrollToSize(section.key)}
              >
                {section.label}
              </button>
            ))}
          </div>

          {sections.map((section) => (
            <section
              key={`${activeCategory}-${section.key}`}
              ref={(el) => (sectionRefs.current[section.key] = el)}
              className="size-section"
            >
              <h2 className="size-section-title">{section.label}</h2>
              <ProductArea products={sectionProducts.filter((p) => p[section.flag])} />
            </section>
          ))}
        </>
      ) : (
        <ProductArea
          products={products.filter((p) => menuCategoryOf(p.type) === activeCategory)}
          typeOrder={dietary.typeOrder}
          typeLabels={dietary.typeLabels}
          priceUnitLabel="per batch"
          tierNote={batchNote}
          pickerHeading={dietary.pickerHeading}
        />
      )}
    </>
  );
}

// One block of products: the ordinary cards first, then any flavor-picker
// cards. The optional props are CookieGrid's own, passed straight through.
function ProductArea({ products, typeOrder, typeLabels, priceUnitLabel, tierNote, pickerHeading }) {
  const {
    addCookieToActiveOrder,
    removeCookieFromActiveOrder,
    qtyInActiveOrder,
    setProductSoldOut,
  } = useCart();
  const { isAuthenticated, user } = useAuth();
  const isStaff = isAuthenticated && user.role === 'staff';

  return (
    <>
      <CookieGrid
        products={products.filter((p) => !p.pickerTitle)}
        typeOrder={typeOrder}
        typeLabels={typeLabels}
        priceUnitLabel={priceUnitLabel}
        tierNote={tierNote}
        addCookieToActiveOrder={addCookieToActiveOrder}
        removeCookieFromActiveOrder={removeCookieFromActiveOrder}
        qtyInActiveOrder={qtyInActiveOrder}
        isStaff={isStaff}
        onSetSoldOut={setProductSoldOut}
      />
      <FlavorPickerCards
        products={products}
        heading={pickerHeading}
        addCookieToActiveOrder={addCookieToActiveOrder}
        qtyInActiveOrder={qtyInActiveOrder}
      />
    </>
  );
}

export default MenuContent;
