# Cozy Dough Cookies

Online ordering for Cozy Dough Cookies, a single-location cookie shop in Bellevue, Nebraska. Customers browse the menu, build one or more orders, and pay by card or Apple Pay (Stripe; the Google Pay button is hidden for now). Orders are picked up in person or shipped via USPS. Staff manage orders, sold-out items and sales from the same site.

> **Status:** not live yet. The app has run on AWS before as a test deployment (to try Apple Pay on a real HTTPS domain), but those resources were torn down. See [Deployment](#deployment).

## Contents

- [Tech stack](#tech-stack)
- [Repository layout](#repository-layout)
- [Running it locally](#running-it-locally)
- [Configuration](#configuration)
- [The menu](#the-menu)
- [Ordering rules](#ordering-rules)
- [Staff features](#staff-features)
- [Data model](#data-model)
- [API](#api)
- [Deployment](#deployment)
- [Conventions](#conventions)
- [Known limitations](#known-limitations)

## Tech stack

| Layer | What it uses |
| --- | --- |
| Frontend | React 18, React Router 7, Vite 8 (plain JS/JSX, no TypeScript) |
| Backend | Node 22+, Express 4 (ES modules) |
| Data | DynamoDB (real AWS in `us-east-2`, or DynamoDB Local for offline work) |
| Accounts | Amazon Cognito (User Pool). Staff are members of a `staff` group |
| Payments | Stripe Payment Element: card, Apple Pay (the Google Pay button is hidden for now: Stripe's Radar blocks it; see `frontend/src/stripe/paymentElementOptions.js`). No surcharge |
| Email | Amazon SES: guest verification codes, receipts, order updates, staff alerts |
| Shipping | Google Address Validation API for checking addresses. A flat fee is charged |
| Containers | Docker Compose runs the backend and an nginx-served frontend |

## Repository layout

```
cozy-dough-cookies/
├── backend/
│   ├── index.js            All HTTP routes, checkout, sales aggregation
│   ├── constants.js        Business-rule constants (mirrored in the frontend)
│   ├── models/             Cookie (menu catalog) and Order
│   ├── rewards/            Rewards catalog + retry queue for point earning
│   ├── db/                 DynamoDB client, table definitions, repositories
│   ├── auth/, middleware/  Cognito group helper; auth + async-error middleware
│   ├── email/              SES sender, receipt/status/staff emails, rate limit
│   ├── shipping/           Address check, tracking numbers, rate limiters, retry queue
│   ├── stripe/             Lazily constructed Stripe client; card/wallet summary
│   └── scripts/            Table creation, DynamoDB Local, Cognito backfill
├── frontend/
│   ├── src/pages/          Home, Menu (+Mobile), Policy, Nutrition, Rewards,
│   │                       OrderHistory, OrderTracking (staff), Sales (staff),
│   │                       SignIn, SignUp, ForgotPassword
│   ├── src/components/     Menu grids, cart/account drawers, checkout, modals
│   ├── src/context/        AuthContext (Cognito), CartContext (cart + API calls)
│   ├── src/models/         Cart, Order (client-side cart model)
│   ├── src/constants.js    Business-rule constants (mirrored from backend)
│   ├── src/cookie-images/  Menu photos, mapped in src/cookieImages.js
│   ├── src/assets/         Hero image, background, mascot poses
│   └── nginx.conf          Container web server: SPA fallback + /api proxy
├── image-originals/        Full-size originals of images that were compressed
│                           for the site (not part of either build)
└── docker-compose.yml      backend, frontend (+ optional dynamodb-local)
```

## Running it locally

**Prerequisites:** Node 22 or newer, and a real Cognito User Pool, Stripe test keys and an SES-verified sender (see [Configuration](#configuration)). Sign-in, checkout and emails all call those services even in local dev. A Google Address Validation key is optional: without it, shipping addresses are accepted as typed. Never try the real check with made-up addresses (Google's terms forbid it); the tests use a stand-in.

### 1. Database

Pick one.

**Real AWS DynamoDB (what `backend/.env` points at by default).** Make sure `DYNAMODB_ENDPOINT` is unset or blank in `backend/.env`, set `AWS_REGION`, and use credentials that can read and write the tables.

**DynamoDB Local, with persistence (via Java, not Docker)**

```
cd backend
npm run db:local
```

Starts DynamoDB Local on http://localhost:8000 and keeps its data in `dynamodb-local/data`. The first run extracts `DynamoDBLocal.jar` from the `amazon/dynamodb-local` Docker image (needs Docker installed for that one step) and needs a JDK; set `JAVA_HOME` if it isn't in a standard location. Leave it running in its own terminal and set `DYNAMODB_ENDPOINT=http://localhost:8000`.

<details>
<summary>DynamoDB Local in Docker (no persistence)</summary>

```
docker compose --profile local-dynamodb up -d
```

Data is lost whenever the container restarts (see the comment in `docker-compose.yml` for why). The `--profile` flag is required; this service is opt-in. To point the backend container at it, set `DYNAMODB_ENDPOINT=http://dynamodb-local:8000` (the container name, not `localhost`).
</details>

Then create the tables (safe to re-run; existing tables are skipped):

```
cd backend
npm run db:setup
```

### 2. Backend

```
cd backend
npm install
cp .env.example .env     # then fill in real values
npm run dev              # node --watch, restarts on file changes
```

Runs on http://localhost:4000. Check http://localhost:4000/api/health.

**Tests:** `npm test` (from `backend/`) runs both test files with Node's built-in test runner — nothing extra to install. Run it before every deploy, and add a test when you add a rule.

- `npm run test:unit` — the 99 tests in `backend/test/unit.test.js`. They check menu items and prices (including seasonal items and the Christmas Sale prices), orders and shipping rules, how orders from one checkout are kept together, how single days on the Sales page are read and stepped through, the minimum order (the standard half dozen's price), reward points, the pickup notice, the customer emails, rate limits, what each kind of address-check answer does (and its daily cap), input formats and how the payment form is set up for Stripe (the billing details it sends, and that the Google Pay button is hidden for now), using plain in-memory objects: no AWS, database, Stripe or email access.
- `npm run test:integration` — the 94 tests in `backend/test/integration.test.js`. They start the real server and drive it over HTTP: seasonal items (using a stand-in that exists only in the tests, so they don't depend on what is in season, plus the Jolly Bucket and a check that old Gobble Bucket orders still work), tracking numbers, marking a pickup order Picked Up from any stage, checking a shipping address at checkout, several orders from one checkout (including refunding just one of them), the minimum order and points-only checkout, mixed-flavor rewards, refunds after pickup, the pickup agreement and the pickup-time emails, Christmas Sale pricing (the sale is switched off for the other groups, which check regular prices, and on for its own), and sales for a single day (adding an outside sale to an earlier day, and refusing future or made-up days). They need Java and `dynamodb-local/DynamoDBLocal.jar` (the same as `npm run db:local`); without them the server tests are skipped with a message. DynamoDB Local runs in memory on a free port and stops afterwards; sign-in, email and Stripe are faked, and every setting is forced to a test value so `backend/.env` and your real AWS and Stripe accounts are never touched. Tests in a group run in order and build on each other, so fix the first failure first.

### 3. Frontend

```
cd frontend
cp .env.example .env     # then fill in real values
npm install
npm run dev
```

Runs on http://localhost:5173. The Vite dev server proxies `/api/*` to the backend, so no CORS setup is needed. To try it from a phone on the same network, run `npm run dev -- --host` and open `http://<your-computer's-IP>:5173`.

### Full stack in Docker Compose

```
docker compose up -d --build backend frontend
```

Builds both images. The backend is on http://localhost:4000 and the frontend (a production Vite build served by nginx, which proxies `/api/*` to the backend container) is on http://localhost:8080. The backend container reads `backend/.env` and talks to real AWS by default. `docker compose down` stops both.

If the build fails with `failed to execute bake`, run it with `COMPOSE_BAKE=false` set in front of the command.

There is no automated test suite. Changes are checked by running the app.

## Configuration

Backend settings live in `backend/.env` (copy `backend/.env.example`, which documents every variable). Frontend settings live in `frontend/.env`.

| Variable | Purpose |
| --- | --- |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Stripe (test-mode keys locally) |
| `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | AWS access. In ECS the task role supplies credentials instead |
| `DYNAMODB_ENDPOINT` | DynamoDB Local URL. Leave unset to use real DynamoDB |
| `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `COGNITO_REGION` | Token verification and group management |
| `SES_SENDER_EMAIL` | The address all email is sent from, shown to customers as "Cozy Dough Cookies". Use an address on your own verified SES domain (production uses `orders@cozydoughcookies.com`). Don't use a Gmail/Yahoo/Outlook address: mail that claims to be from one but is sent by Amazon fails the providers' sender checks and lands in junk. The domain also needs DKIM, a custom MAIL FROM domain and a DMARC record (all set up for cozydoughcookies.com) |
| `STAFF_NOTIFICATION_EMAIL` | Receives a message for every new order, and the payment alerts (charged with no order, chargebacks, failed refunds). One address, or several separated by commas — they all get the same message. Unset disables the emails; alerts are still written to the server log |
| `SES_REPLY_TO_EMAIL` | Optional. Where a customer's reply to a receipt or status email goes, for when the sender address has no inbox. One address or several, comma-separated |
| `GOOGLE_ADDRESS_VALIDATION_API_KEY` | Shipping address checking with Google's Address Validation API. Unset disables it. Restrict the key to that API and to the server's IP address |
| `GOOGLE_ADDRESS_DAILY_LIMIT` | Optional cap on address checks per day, 150 when unset |
| `*_RATE_LIMIT_*` | Optional per-IP and per-email limits (defaults in `backend/constants.js`) |
| `CUSTOMERS_TABLE_NAME`, `ORDERS_TABLE_NAME`, `EXTERNAL_SALES_TABLE_NAME`, `EMAIL_VERIFICATIONS_TABLE_NAME` | Optional table-name overrides |
| `VITE_COGNITO_USER_POOL_ID`, `VITE_COGNITO_CLIENT_ID`, `VITE_COGNITO_REGION` | Frontend Cognito config (not secret, baked into the build) |
| `VITE_STRIPE_PUBLISHABLE_KEY` | Frontend Stripe key (same mode as the secret key) |

`backend/.env` is excluded from git and from the Docker build context, and the backend container receives it at run time instead. `frontend/.env` is read when the frontend is built, and only the `VITE_`-prefixed values (none of them secret) end up in the shipped JavaScript. Keep real keys out of source control.

## The menu

The menu is defined in code, in `Cookie.TYPES` in `backend/models/Cookie.js`. Each type lists its flavors, the sizes it comes in and a price per size. At startup `backend/index.js` builds one product for every flavor and size combination and serves the list at `/api/products`. Changing the menu is a code change plus a redeploy; only customers, orders, sales and verification codes are stored in DynamoDB.

| Menu section | Items | Price |
| --- | --- | --- |
| **Standard** cookies | Chocolate Chip, M&M, Monster, Butter, Peanut Butter, Snickerdoodle, Oatmeal, Oatmeal Raisin, Butterscotch, Oatmeal Scotchies | $2.50 single, $12 half dozen, $24 dozen |
| **Special** cookies | Strawberry Cheesecake, Brownie | $3 single, $18 half dozen, $36 dozen |
| **Premium** cookies | Oatmeal Cream Pie | $7 single, $42 half dozen, $84 dozen |
| **Cozy Dough Bucket** | One bucket in any standard flavor | $55 |
| **Cozy Rolls** | Set of 4 | $32 |
| **Seasonal** tab: cookies | Chocolate Peppermint, Sugar, Gingerbread, Peanut Butter Blossom | Same as standard: $2.50 single, $12 half dozen, $24 dozen (on the Christmas Sale, like standard) |
| **Seasonal** tab: Jolly Bucket | A mix of 20 mini chocolate chip, sugar and monster cookies; pickup only | $30 |
| **Gluten-Free** tab | Standard and special flavors, sold by the batch (about 29 cookies standard, 19 special); plus a Cozy Dough Bucket | $80 standard batch, $95 special batch, $65 bucket |
| **Sugar-Free** tab | Same as Gluten-Free | Same as Gluten-Free |

Things worth knowing:

- **Product ids** are derived from what the product is: `` `${type}:${flavor-slug}:${size}` ``, for example `standard:m-m:single`. Adding, removing or reordering items never renumbers the others. The server refuses to start if two products produce the same id.
- **Cozy Dough Buckets** are one product per flavor behind a single menu card with a flavor-picker popup. In the cart and on receipts they read "Cozy Dough Bucket (Flavor)". Buckets and Cozy Rolls are their own items, so they're left out of cookie counts (shipping box size and the Sales page's cookies-per-flavor ranking). Buckets are made to order, so they have no sold-out toggle.
- **How the menu draws a product** comes from its type in `Cookie.TYPES`, not from names in the frontend. A type with a `pickerTitle` (the buckets) shows as one flavor-picker card with that title; a type with `priceOnCard: true` (Cozy Rolls) shows its price on each card instead of a shared "$X each" heading. The Regular tab sorts products into its sections by the flags `/api/products` sends (`is_single`, `is_half_dozen`, `is_full_dozen`, `is_in_buckets`, `is_cozy_rolls`); the Gluten-Free and Sugar-Free tabs take every `gluten_free_*` / `sugar_free_*` type. The desktop and phone menus share one body, `frontend/src/components/MenuContent.jsx`.
- **Adding to the menu:**
  - *A new type in an existing section* (for example another price tier): add it to `Cookie.TYPES` and it appears automatically, after the known tiers, titled from its name. Add a label to `DEFAULT_TYPE_LABELS` in `CookieGrid.jsx` for a nicer title or a fixed position.
  - *A new gluten-free or sugar-free tier:* name the type `gluten_free_*` / `sugar_free_*`; it appears on that tab after the standard and special batches.
  - *A new section* (its own nav button): add a flag for it on `Cookie` and an entry in `COOKIE_SIZES` in `frontend/src/constants.js`. A product that fits no section isn't shown, and a development build warns about it in the browser console.
  - *Photos:* add the file and its name in `cookieImages.js`.
- **Temperature-controlled** items (Strawberry Cheesecake, Oatmeal Cream Pie, buckets, Cozy Rolls) can only be picked up. Any order containing one can't ship.
- **Gluten-free and sugar-free** types are named `gluten_free_*` / `sugar_free_*` on purpose. The tab a product appears on, the "GF"/"SF" marker and the 48-hour notice rule all key off that prefix, so any new type with that prefix picks all three up automatically.
- **Photos** go in `frontend/src/cookie-images/` and are mapped to a product name in `frontend/src/cookieImages.js`. Keep them to about 768px square as JPEG (cards show them at roughly 140 to 200px); a full-size camera or editor export can be over 1 MB and slows every menu visit. The mascot poses in `frontend/src/assets/mascot/` are WebP, 520px tall (they display at 170px), on a transparent background. The Christmas poses are in `assets/mascot/christmas/`; `CHRISTMAS` in `frontend/src/mascot/mascotImages.js` picks which set rotates (set it to `false` after the season). Products without a photo show a placeholder. Every file in that folder is bundled whether or not it's used, which is fine for keeping seasonal photos on hand: they add a little to the build size but nothing to page load, since a photo only downloads when it's shown.
- **Seasonal products** (right now four cookie flavors and the Jolly Bucket, which replaced the Gobble Bucket) live on the menu's **Seasonal** tab, which sits right after Regular (Regular is first and is always the tab the menu opens on) whenever at least one seasonal product exists; with none, the tab disappears and the menu looks as it did before. The tab is laid out like Regular, with buttons that jump to a section for Singles, Half Dozens and Full Dozens (the seasonal cookies, type `seasonal_cookie`, priced at the standard rates through `STANDARD_PRICES` and `STANDARD_SALE_PRICES` in `Cookie.js`; a flavor is one name added to its list, and its photo is `src/cookie-images/<flavor-name>.jpg` as listed in `cookieImages.js`) and then one for the fixed items such as the Jolly Bucket, always last. A fixed seasonal item is one entry in `Cookie.TYPES` (`backend/models/Cookie.js`; the Jolly Bucket's entry shows the shape) whose name starts with `seasonal_`, with `sizes: ['item']`, `prices: { item: ... }`, `flavors: [<its name>]`, `itemLabel` (the detail shown next to its name in the cart, on receipts and on staff screens) and `description` (the line under its name on the menu); it needs nothing on the frontend. A fixed seasonal item has no choices, so it is an ordinary menu card (staff get the in-stock/out-of-stock switch on it); one the shop won't ship sets `pickupOnly: true` on its type (if it is *not* temperature controlled its card says "Pickup Only" rather than "Temperature Controlled: Pickup Required"), and it is not counted as cookies on the Sales page. Every product has `is_pickup_only` (true for temperature-controlled items too); an order holding one can't be shipped (`requiresPickup` in `models/Order.js`, enforced in `resolveCheckoutRequest`), and the error says "temperature-controlled" only when a refrigerated item is the reason. The Policy page mentions "Pickup Only" items in its Pickup and Shipping rules. **To end the season:** delete its entry (and its row on the Nutrition page, and its line in `cookieImages.js`) and redeploy; orders already placed keep their saved name, detail and price, so they are unaffected. A seasonal item's photo goes in `frontend/src/cookie-images/` under the file name listed for it in `cookieImages.js`; until then the card shows the placeholder. Four menu tabs only fit on one line on a phone because `Menu.css` tightens the tab spacing and label size below 480px/380px; a fifth tab would need a rethink.
- **Reward photos** work the same way: files go in `frontend/src/reward-images/` and are mapped to a reward's key (for example `standard-single`, from `backend/rewards/catalog.js`) in `frontend/src/rewardImages.js`. A reward can also reuse a menu photo (the Premium Single shows the Oatmeal Cream Pie photo) by naming it in `rewardImages.js`. A reward without a photo shows a placeholder.
- **The Nutrition page** is hand-written (`frontend/src/pages/Nutrition.jsx`); its allergen table is not generated from the catalog, so update it when the menu changes. The **Policy page** is also hand-written and repeats a few rules from this README (minimum order, notice periods, shipping fees).
- **Rewards** cost 25 points per $1 of what their items sell for (100 points = $4, a 4% return), with no exceptions. Costs are worked out from the menu's current price, so a price change or a sale updates them automatically.
- **Popups and phone sheets must fit the visible screen, not `vh`.** On iPhone Safari the `vh` unit is the screen height with the bottom toolbar tucked away, so a popup capped at `90vh` runs underneath the toolbar while it is showing and its last buttons (the Pay button) can't be reached; rotating the phone made it work. Every popup (`PickupScheduleModal`, `RewardFlavorModal`, `ShippingAddressModal`, `BucketFlavorModal`) and phone sheet (`MobileCartDrawer`, `MobileAccountDrawer`) is capped with `max-height: min(90vh, 100%)` (`90%` for the two sheets) instead. Their overlays are `position: fixed; inset: 0`, which Safari keeps to the visible area, so the percentage tracks the toolbar; `vh` only decides the size on tall screens. Use the same pattern for any new popup.
- **Reward flavors:** a reward's cookies are split into portions of six (a single is one cookie) and every portion gets a flavor. So every flavor in a reward has at least six cookies, and a reward has at most as many flavors as portions: half dozen 1, dozen 2, two dozen 4, three dozen 6, four dozen 8. The catalog (`backend/rewards/catalog.js`) gives each reward `cookies`, `slotCookies` and `flavorSlots`; the popup (`RewardFlavorModal.jsx`) and the server's check (`resolveCheckoutRequest` in `backend/index.js`) both work from those numbers. A checkout sends `redemptions: [{ key, flavors }]` with one flavor per portion, repeating a flavor once for each portion it takes, and anything other than exactly `flavorSlots` valid flavors is refused. The order line reads "Standard Dozen: 6 Chocolate Chip, 6 Snickerdoodle", or just the name when the whole reward is one flavor. The six comes from `MIN_COOKIES_PER_FLAVOR` in `backend/constants.js` (server only; the browser is told the result by the catalog). A type with only one flavor (Premium) is assigned automatically.

## Ordering rules

Values live in `backend/constants.js` and are mirrored under the same names in `frontend/src/constants.js`. Change them in both places.

- **Minimum order:** the price of a standard half dozen, per order, before shipping: **$12.00** normally and **$10.00** while the Christmas Sale is on (it goes back to $12.00 by itself if the sale is simply ended; the owner is keeping the sale prices, so it will stay $10.00). It is not a stored number: the server works it out in `minimumOrderSubtotal()` (`backend/checkout/rules.js`) and the website works it out the same way from the menu it is sent (`minimumOrderSubtotal()` in `frontend/src/constants.js`), so the cart, the Policy page and the server always agree. **An order that redeems a reward is exempt**, however little it costs.
- **Christmas Sale:** the sale prices, the on/off switch and the label live in `SALE` in `backend/models/Cookie.js` (regular prices stay in `TYPES`). While it is on, customers are charged the sale price and the menu shows the regular price struck through in red with a "Sale" marker; saved orders keep the price paid; reward point costs follow the sale prices. The Special tier is not part of the sale. To end it, set `active: false` there and redeploy the backend. **The owner has decided the sale prices become the regular prices after the season**: copy them into `TYPES` and set `active: false` (don't just switch the sale off). Reward point costs stay as they are during the sale. The steps are written out above `SALE`.
- **Rewards need enough points, checked before anything is charged.** The server rejects a checkout whose redeemed rewards cost more points than the customer's balance, so a reward can't be had without paying for it (an earlier version only found out after the card was charged).
- **A checkout paid for entirely in points** (every item a redeemed reward, pickup only, since shipping always has a fee) costs $0 and skips Stripe. `POST /checkout/create-payment-intent` answers `{ amount: 0, free: true }`, the browser skips the card form, and `POST /checkout` saves the orders and deducts the points in one DynamoDB transaction (`createOrdersSpendingPoints` in `backend/db/ordersRepo.js`), so it is both or neither. Order ids come from a one-time `checkoutKey` the browser sends (the role Stripe's payment id plays for paid orders), so a double-click can't place it or spend the points twice. These orders have no `payment` field; canceling one returns its points.
- **Redeemed rewards are labeled "Redeemed with points"** wherever items are listed: the cart, both checkout confirm steps, staff Order Tracking, My Orders, and every email (receipt, status updates, staff notice). Their price column shows the cost in points ("300 pts"), never "$0.00", and the emails add a "Points redeemed" line under the total. A reward item is saved on the order as `isReward: true` with its `pointsCost` (per unit), so the label stays right if reward prices change later; orders saved before that are still recognised by their `reward-` id, and say just "Points" if the cost wasn't saved. A points-only order's Payment Method reads "Paid with reward points".
- **Several orders per checkout:** the cart can hold more than one order, paid for together. Contact and fulfillment details apply to the whole checkout. Each order saves its place in the set (`checkout: { number, orderIds }`), and Order Tracking, its Past Orders search and the customer's My Orders all draw the set as one connected block headed "Order 1 of 2", "Order 2 of 2". Each keeps its own status, pickup time and tracking number, and canceling one refunds only that order. A finished order stays under Active Orders (marked done) until the whole set is finished.
- **Pickup:** 10:00am to 7:00pm in 15-minute slots. The calendar offers dates up to 3 months ahead. Today isn't selectable in the calendar; customers can send a same-day request instead, which staff confirm. Gluten-free and sugar-free orders need at least 48 hours' notice and can't use the same-day request.
- **Pickup address** is shown only in customer emails about a pickup order: the receipt, the pickup-time confirmation, and every status update (confirmed, ready, picked up, canceled). Staff emails leave it out, and the app itself never displays it. Don't add it to any page.
- **Shipping:** USPS to all 50 states, D.C. and U.S. territories. The fee is a flat $24 for up to 36 cookies and $30 above that. Addresses are checked with Google's Address Validation API (`backend/shipping/addressCheck.js`), which reports what USPS knows about them. An address that does not exist, or a missing apartment number, is turned back; on the third try the customer can order anyway, is asked (on screen, in the receipt and in My Orders) to contact the shop, and Order Tracking says the address failed the check. Anything that cannot be confirmed (an unrecognized unit number, a territory Google does not cover, an outage, the daily cap) never blocks checkout: Order Tracking shows "Address not verified yet" until the order is marked Shipped, and addresses that could not be checked at all are tried again later; if that later check turns one back, the warning says the address failed the check. The address saved is always the one the customer confirmed. At most 150 checks are made a day, which keeps a month inside Google's 5,000 free, and one connection gets 10 an hour from the address popup. Checkout itself is never refused for this: the card has already been charged by then. Google requires the "Google Maps" credit beside its version of an address and the notice on the Policy page.
- **Guests vs. accounts:** guests can check out without an account but must verify their email with a 6-digit code first. They earn no points and have no order history. Registered customers skip verification, earn 1 point per $1 spent and see their orders under My Orders.
- **Payment:** the cart is sent to the backend, which computes the total itself and creates a Stripe PaymentIntent. The browser then collects payment with Stripe's Payment Element. Only after Stripe reports success does the browser call `/api/checkout`, which re-checks the payment (status and exact amount, and that it hasn't been used before) and then saves the orders, spends reward points, and sends the receipt and staff notification. If saving the orders fails after the charge, or the address check turns a shipping address back, the payment is refunded in full and any orders already saved are marked canceled.
- **A payment becomes orders exactly once.** Order ids are derived from the payment, and saving an order refuses to overwrite an existing one, so if two requests finalize the same payment at the same moment (a double-click, a retry) DynamoDB lets only one through. The other gets a 409 and changes nothing: no refund, no reward points spent twice. Reward points are only spent after the orders are saved.
- **Refunding an order after it was picked up or delivered** (`POST /api/orders/:id/refund`, staff only). Canceling refuses a completed order, but a customer can still be owed their money back, so **Recent Orders** (and only Recent Orders) shows a "Refund order" button on a completed order that has something to give back (a card payment, or reward points it spent; see `canRefundRecentOrder` in `frontend/src/orderRefund.js`). **Only while the order is still recent:** the server refuses (HTTP 400, "picked up more than 7 days ago ... refund the payment in the Stripe Dashboard") any order that has left the Recent Orders list, using the same rule that builds that list (`isWithinRecentWindow` in `backend/index.js`, 7 days from pickup/delivery). The Past Orders lookup and customers' My Orders have no refund button, and a page left open past the cutoff gets the same refusal. It asks twice, as canceling does: a warning naming the customer, items and amount, then typing "refund order". The server then does the same as a cancel with a refund, in the same safe order: the Stripe refund first (the order's own total, shipping included; idempotent per order, so a retry or double-click can't pay twice, and if Stripe refuses, the order is left completed and staff see why), then the order is marked and the reward points move in one transaction (earned points taken back, spent points returned), then the customer gets a "Your Cozy Dough Cookies refund" email. The order is stored as `status: 'canceled'` with `refundedAfterCompletion: true` and keeps its `completedAt`, so Sales and every other place that leaves canceled orders out keep working, while screens (staff and the customer's My Orders) say "Refunded" instead of "Canceled" and the timeline shows "Refund issued". It sorts in Recent Orders by the refund time. Only a full refund is supported (no partial amounts), and it can't be undone from the app.
- **Pickup request notice.** The last pickup step before an order is placed (`PickupScheduleModal.jsx`, shown for every pickup order, same-day included) says the chosen time is a request, that the customer should wait for the confirmation email before coming, and that once the time is confirmed an order not picked up (and not discussed with the shop) within 24 hours of the scheduled time is forfeited with no refund, and that **all sales are final, with no refunds, because the products are perishable** (added in version 2026-12-02; the Policy page has the same rule in its own "Refunds" section). That is the shop's policy, not a block in the software: staff can still cancel with a refund, or refund a picked-up order, whenever the shop decides to make an exception. Under it is a required "I understand the pickup notice above" checkbox; Confirm & Place Order stays disabled until it is ticked, and it starts unticked each time that step is reached (picking a time, reopening the modal). The summary line reads "Requested pickup: ...". The same message is in two other places, which should change together with the notice: the Pickup rules on the Policy page (`Policy.jsx`) and the note in the receipt email (`backend/email/receipt.js`).
- **Proof of agreement to the pickup notice.** The browser sends `fulfillment.acknowledgedPickupNotice` (the notice's version) with every pickup order, on both the payment-intent request and the final checkout request. The server (`resolveCheckoutRequest`) refuses a pickup order without the current version, before any payment is created, and saves `pickupNotice: { version, acknowledgedAt }` on each order, paid or points-only. `acknowledgedAt` is the server time the order was saved with the agreement attached (the same instant as `createdAt`). It is stored as its own field, not inside `fulfillment`, because staff confirming a pickup time replaces that whole object. Staff see it under the pickup time in Order Tracking ("Agreed to the pickup notice on ..." or "No agreement to the pickup notice on file" for older orders); customers don't. `backend/pickup/notice.js` keeps the exact wording of every version, so an order can always be matched to what was agreed to. To change the notice: add a new version there (never edit an old one), set the same version in `backend/pickup/notice.js` and `frontend/src/constants.js`, and update the modal, the Policy page and the receipt. The server records no IP address. A browser with the old page open when the version changes is told to refresh.
- **The pickup-time confirmation email** (`buildPickupTimeEmail`, sent when staff confirm or edit a pickup time) always ends with the 24-hour reminder: an order not picked up, and not discussed with the shop (reply to the email), within 24 hours of the scheduled time is forfeited with no refund. When staff **changed** the time it also says so explicitly, with the subject "Your Cozy Dough Cookies pickup time has changed": on a first confirmation it shows "You requested" and "Your confirmed pickup time" with a "Please note" paragraph; when an already-confirmed time is edited again it shows "Previous pickup time" and "Your new pickup time". An unchanged confirmation keeps the original wording and subject.
- **Shipped orders carry a tracking number.** Picking "Shipped" for a shipping order opens a popup for the USPS tracking number; nothing changes until it is sent, and the server refuses to mark a shipping order shipped without a valid one (`backend/shipping/tracking.js`: spaces and dashes are dropped; 8 to 40 letters and digits, at least six of them digits). It is saved on the order as `trackingNumber` (beside `fulfillment`, which other writes replace), shown to staff with a link to USPS, and sent in the "Your order has shipped!" email with the same link. "Edit tracking number" corrects it: the customer is emailed the new number (not again if it hasn't changed) and the ship time stays. Moving the order back to an earlier stage removes the number. Pickup orders are unaffected. A signed-in customer also sees the number, linked to USPS, on the order in My Orders (`OrderHistoryList.jsx`, which staff's Past Orders lookup shares); guests have only the email.
- **Canceling an order refunds it.** Staff see a checked "Refund $X to the customer's card" box when canceling a paid order. The order's own total, shipping included, is refunded to the card it was paid with (a partial refund, since one checkout can hold several orders on one charge), and the customer's cancellation email says so. Unchecking the box cancels without a refund, for an order forfeited under the pickup policy. The refund is made first: if Stripe refuses it, the order stays active and staff see the reason, so an order is never shown as canceled while the customer is still charged. Refunds are idempotent, so a retry can't pay twice.
- **Reward points follow the refund.** Each order of a signed-in customer records its own share of the points the checkout earned and spent (`pointsEarned`, `pointsSpent`; a checkout with several orders splits them so the shares add up exactly). Canceling an order *with* a refund (or one that cost no money, paid entirely in points) takes back the points it earned and returns the points it spent on redeemed rewards; canceling *without* a refund leaves points alone, since the customer paid and keeps what they earned. The order status and the customer's balance change in one DynamoDB transaction, so the points move exactly once even if two cancel requests race, and an order can't end up canceled with its points unadjusted. What moved is saved on the order as `pointsAdjustment`, shown in the staff cancel dialog beforehand and on the order's timeline afterwards, and the customer's cancellation email mentions points returned. Guests have no points. If a checkout's points ultimately fail to move (the spend is refused, or awarding gives up after its retries), the orders' recorded shares are zeroed so a later cancel doesn't move points that never moved.
- **Stripe webhook and staff alerts.** The webhook endpoint (`/api/stripe/webhook`) must be subscribed to `payment_intent.succeeded`, `payment_intent.payment_failed`, `charge.dispute.created`, `charge.dispute.closed` and `refund.failed`. Staff are emailed at the `STAFF_NOTIFICATION_EMAIL` addresses (and the server logs it) when a customer was charged but no order exists 15 minutes later, when a chargeback is opened or closed, when a refund fails, and when a checkout fails and its automatic refund also fails. The links in those emails point at the test or live Dashboard to match the key in use.
- **Prices are never trusted from the browser.** The server rebuilds every cart from its own catalog; client-side totals are a preview only.
- **Order stages:** `placed` → `confirmed` → `ready` → `completed`, plus `canceled`. Staff can move an order freely among the first three; `completed` and `canceled` are one-way.
- **Emails** (all through SES): receipt, staff new-order notification, pickup-time confirmation, stage updates, guest verification code. A failed send is retried a few times and never fails the order.

## Staff features

Staff accounts are ordinary Cognito accounts that someone has moved into the `staff` group by hand in the AWS Console. Every account is added to a `customer` group automatically at sign-in; staff are left alone.

- **Order Tracking** (`/order-tracking`): active orders, recent orders (last 7 days, including canceled), and a Past Orders search across registered customers and guests. Each order shows its items, totals, how it was paid (for example "Visa ending in 4242" or "Apple Pay (Mastercard ending in 4444)") and its fulfillment details. Staff confirm or change pickup times, change status, mark orders picked up or delivered, and cancel orders. A pickup order can be marked Picked Up at any stage (from Change Order Status, or the green button once it is Ready for Pickup), after a confirmation popup; the next step is still tagged "Suggested". A shipping order must be marked Shipped before it can be marked Delivered.
- **Sales** (`/sales`): revenue plus Items Sold and Cookie Flavors rankings for today, this week (with a day-by-day breakdown), any month, any year, or all time. Staff can also record sales made outside the site (events, in person), which count toward revenue only. Each outside sale is confirmed ("Add $X as an external sale…?") before it is recorded. The **Today** tab shows its date and can look back: **Previous Day** steps one day back (and **Next Day** appears while an earlier day is showing, to step forward again), and the calendar button opens a month calendar (styled like the pickup calendar, with a year dropdown) to jump to any day since 2025 (`GET /api/sales?period=day&date=YYYY-MM-DD`). **+ Add Sale** on an earlier day adds the sale to that day, so a sale forgotten that evening can be entered later: the request carries `date`, the server stamps it at noon of that day (so the week, month, year and overall totals pick it up too) and keeps when it was really entered as `recordedAt`. A future day is refused. Pressing the Today tab returns to today.
- **Sold-out toggles:** staff see a three-dot menu on each cookie card on the menu to mark an item in or out of stock. The menu shows the result of every change: "Saving…", a green "✓ Marked out of stock" or "✓ Marked in stock", or a red "✕" with the reason if it failed (for example an expired sign-in or the server being down), which stays up until it's dismissed. Cozy Dough Buckets have no toggle on purpose: they're made to order, so they're never sold out. The switches stay set through restarts and redeploys: the server saves them in `backend/data/sold-out.json`, which on EC2 is `/opt/cozy-dough/data/` (mounted into the container by `deploy/docker-compose.yml`).

## Data model

Defined in `backend/db/schema.js`; `npm run db:setup` creates them.

| Table | Key | Holds |
| --- | --- | --- |
| `CozyDoughCustomers` | `customerId` (GSI `email-index`) | One row per registered account: profile and rewards balance. Role comes from the Cognito group, not from this table |
| `CozyDoughOrders` | `orderId` (GSIs by customer, by status, and by email, each sorted by `createdAt`) | Every order: customers, staff and guests (guest rows have no `customerId`) |
| `CozyDoughExternalSales` | `id` | Staff-recorded sales made outside the site |
| `CozyDoughEmailVerifications` | `email` | The one live verification code per guest email, with a TTL |

Each order's `payment` record holds the Stripe PaymentIntent id, the amount charged for the whole checkout (every order in a multi-order checkout shares it) and the payment method: card brand and last four digits, plus the wallet (Apple Pay, Google Pay) when one was used. Full card numbers never touch this app. A canceled order also records what happened to its money: a `refund` (Stripe id, amount in cents, status), or `refundSkipped` when staff canceled without refunding, or `cancelReason: 'checkout_failed'` for an order canceled automatically after a failed checkout. A signed-in customer's order also records `pointsEarned` and `pointsSpent` (its share of the checkout's reward points), and a canceled one a `pointsAdjustment` (`earnedTakenBack`, `spentReturned`) when points moved back.

Orders are never deleted. Deleting an account removes the customer row and the Cognito user but leaves past orders in place.

## API

Everything is under `/api`. "Staff" means a valid token in the `staff` group.

| Access | Endpoints |
| --- | --- |
| Public | `GET /health`, `GET /products`, `GET /rewards/catalog`, `POST /shipping/validate-address`, `POST /email-verification/send`, `POST /email-verification/confirm` |
| Optional sign-in (guest or customer) | `POST /checkout/create-payment-intent`, `POST /checkout` |
| Stripe | `POST /stripe/webhook` (signature-verified) |
| Signed-in customer | `GET /orders/mine`, `GET /orders/:id` (their own; staff can fetch any), `POST /customers/sync`, `GET` and `DELETE /customers/me` |
| Staff | `GET /orders/active`, `/orders/recent`, `/orders/history`, `GET /customers/search`, `POST /orders/:id/confirm-pickup`, `/set-status`, `/complete`, `/cancel`, `POST /products/:id/set-sold-out`, `GET /sales`, `POST /sales/external` |

## Deployment

The container images are built to run on AWS. This is the layout that was used for the earlier test deployment, and the one to recreate when the site goes live:

- **Frontend:** `npm run build`, upload `dist/` to a private S3 bucket behind CloudFront. CloudFront forwards `/api/*` to the backend, which is why the frontend only ever uses relative `/api/...` URLs (the Vite proxy and `nginx.conf` do the same job locally).
- **Backend:** build `backend/Dockerfile`, push it to ECR and run it on ECS Fargate behind an HTTPS load balancer. The task role grants DynamoDB, SES and Cognito access, so no static AWS keys are needed. The Stripe and Google secrets go in Secrets Manager and are injected into the task.
- **Domain and HTTPS:** Apple Pay and Google Pay need a real HTTPS domain, and Apple Pay also needs that domain registered with Stripe.
- **Before taking real orders:** create the Stripe webhook in **live mode** pointing at the live URL, subscribed to the events listed under Ordering rules, and set its signing secret; register the domain for Apple Pay in live mode too (registration is per mode); move SES out of sandbox mode (until then it can only email verified addresses); and switch the secret key and the publishable key to live mode together. Then make one small real payment and cancel it with a refund, to see the whole path work.
- **Redeploying:** for the backend, push a new image and run `aws ecs update-service --cluster <cluster> --service <service> --force-new-deployment`. For the frontend, `aws s3 sync dist/ s3://<bucket> --delete` and invalidate CloudFront if changes don't show.

The backend image sets `TZ=America/Chicago`. Pickup dates and times are plain local wall-clock values, so the server's timezone must match the shop's.

## Conventions

- **Shared constants** (shipping fees, pickup hours, batch size, and so on; the minimum order is derived from the half dozen's price, see above) exist twice, as `backend/constants.js` and `frontend/src/constants.js`, because the two projects share no package. They use identical names; keep them in sync.
- **The server is the source of truth.** The frontend recomputes totals, notice windows and so on only to give instant feedback; the backend re-validates all of it.
- **Comments explain why**, not what. When behavior changes, update or delete the comment next to it.

## Known limitations

- The Stripe webhook alerts staff when a customer was charged but has no order; it doesn't create the order itself or refund automatically. The 15-minute wait before that check is an in-memory timer, so a backend restart inside that window skips the check for that payment.
- Canceling an order with a refund takes back the points it earned even if the customer has since spent them, so their balance can go below zero (they owe the points back, and can't redeem again until they've earned them). Orders placed before points were recorded on orders carry no `pointsEarned`/`pointsSpent`, so canceling one moves no points.
- The email, points and address-check retry queues are in memory and are lost if the backend restarts, and so is the day's count of address checks.
- The 3-month limit on pickup dates is only enforced in the UI, not by the backend.
- Orders placed before the card details were recorded show "Paid through Stripe" in Order Tracking's Payment Method row, since which card was used isn't stored for them.
