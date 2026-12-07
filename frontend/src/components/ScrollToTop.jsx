import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

// Takes the customer to the top of the screen whenever they go to a different page.
//
// The site is a single-page app: choosing "Menu" from the home page swaps what is drawn,
// but the browser window is still the same one, so without this it stays at whatever
// height it was scrolled to (scroll to the bottom of Home, click Menu, and you land at the
// bottom of Menu). React Router's plain <BrowserRouter> does not reset it by itself.
//
// - It reacts only to the page actually changing (a different path), so things that happen
//   on one page, like the Menu's Regular / Gluten-Free tabs, opening the cart, or the page
//   updating its own entry in the browser history, never jump the page.
// - It does nothing for the browser's Back and Forward buttons ('POP'): the browser puts
//   the customer back where they were, which is what they expect from Back.
// - useLayoutEffect runs before the new page is painted, so there is no flash of the old
//   scroll position, and `behavior: 'instant'` makes sure it jumps rather than glides even
//   if smooth scrolling is ever turned on in the CSS.
//
// Rendered once, inside the router (see App.jsx).
function ScrollToTop() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  // The path we were last on, so the effect below can tell a real page change from
  // anything else that merely re-runs it (the navigation type changing on the same page).
  const lastPath = useRef(pathname);

  useLayoutEffect(() => {
    if (lastPath.current === pathname) return;
    lastPath.current = pathname;
    if (navigationType === 'POP') return;
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, [pathname, navigationType]);

  return null;
}

export default ScrollToTop;
