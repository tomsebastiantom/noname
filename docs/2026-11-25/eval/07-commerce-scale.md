> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# 07 — Commerce: the code that exists, and the distance to "large-scale"

> Static read-only review, 2026-11-25. Scope: `packages/verticals/src/commerce`, `packages/extensions/src/commerce`, `packages/catalog`, `packages/server/src/domains/{documents,machines,capabilities,integrations,edge}`, `packages/workers`, `packages/shared`, plus the eleven named docs. No server started, no migration run, no provider called. Code beats docs; where a doc claims verification I checked whether the artefact exists.

## Verdict

- **What exists is a single-provider hosted-checkout demo, not a commerce engine.** Orders are `cart` machine instances in `paid`/`cancelled`/`fulfilled`; there is no order table, customer, address, tax, shipping, discount, variant, or stock quantity anywhere ([VERIFIED] `packages/extensions/src/commerce/machines/cart.json:5-42`, `packages/verticals/src/commerce/capabilities.ts:615`, `grep "tax|coupon|discount|shipping" packages/server/src` → 0 hits). Money handling where it *is* implemented is genuinely good: integer minor units, CLDR-derived exponent, tolerance-checked conversion, server-side price authority, immutable snapshot, and a payment guard that reconciles provider amount and currency ([VERIFIED] `money.ts:4-49`, `capabilities.ts:487-559, 680-735`).
- **Inventory is a placeholder, and the ADR that blesses it cites verification that does not exist.** `inventory.json` has no quantity, reserve/release have no caller anywhere, and the ADR's "real-Postgres concurrency tests (commit 0970b80)" is a docs-only commit ([VERIFIED] `machines/inventory.json:1-27`, `grep "commerce.inventory"` → registrations only, `docs/2026-10-08/INVENTORY-TRANSACTIONAL-LOCK-ADR.md:5` vs `git show --stat 0970b80` → 1 doc line).
- **Two ceilings are far lower than the ambition: 200 SKUs and one purchase per browser tab.** Checkout loads *every* product through `findByType`, capped at 200 rows, so SKU #201 is unbuyable; and the client never clears the shipped cart id, so after a paid *or declined* payment that tab can never add to cart or check out again ([VERIFIED] `documents/adapters/postgres.ts:175`, `capabilities.ts:495-519, 862-864`, `cart.ts:88-113`).
- **Credible base in 12 months?** As a storefront/CMS company selling a small catalogue, yes — the surrounding platform is unusually strong. As an e-commerce platform, no, and the blocking work is architectural: the premise that an order is JSONB workflow context must be reversed (§5).

## 1. Entity / operation capability matrix

| Entity | Implementation | Operations present | Missing |
|---|---|---|---|
| **Product** | content entry of type `product` in `documents.data`; fields `productId,title,price,currency,description,image` ([VERIFIED] `packages/seeding/src/profiles/commerce/index.ts:24-75`) | create/publish/archive; listing via `/api/storefront/content/:type` | variants, SKU, stock, weight, tax class, vendor, tags, multi-image, per-market price |
| **Variant** | — | — | everything ([GAP] no `variant` reference in `packages/`) |
| **Price** | one major-unit `price` + one `currency` per product (`index.ts:44-57`) | converted to minor units at checkout (`money.ts:28-39`) | compare-at, tiered, customer-group, FX, per-locale |
| **Inventory** | `inventory_reservation` machine `available→reserved→decremented` ([VERIFIED] `machines/inventory.json:1-27`) | `commerce.inventory.reserve|release` (`capabilities.ts:280-310, 1121-1184`) | quantity on hand, per-SKU keying, expiry, decrement on payment, restock, **any caller** |
| **Cart** | `cart` instance; `items[]`, `currency` in context; guest flag or `ownerUserId` (`cart.ts:96-112`, `machines/routes/instances.ts:72-93`) | start, addToCart, clear, claim-on-login, read | TTL/abandonment, cross-device, stock-checked quantity, device merge |
| **Checkout** | reserve → snapshot → Stripe session → `awaiting_payment` ([VERIFIED] `capabilities.ts:837-939`) | hosted redirect, in-flight session resume | address, email, notes, multi-step, wallets, provider choice |
| **Order** | *the same cart instance*; `orderRef = order:<uuid>` (`capabilities.ts:748-778`) | search (cursor, ≤50/page), get, cancel, fulfil, refund | own table, human-readable number, customer, addresses, totals breakdown, line-level state |
| **Payment** | Stripe Checkout via Nango `proxyProvider` (`capabilities.ts:117-135, 589-605`) | session create, guarded `PAYMENT_SUCCEEDED/FAILED`, receipt dedupe (`provider-event-receipts.ts:34-84`) | second provider, auth/capture, partial capture, void, failure taxonomy |
| **Refund** | `POST /v1/refunds` per revision; `REFUND_ORDER→refund_pending→refunded` (`capabilities.ts:167-192, 1052-1119`) | full or single partial refund, provider-confirmed terminal state | ledger, cumulative limits, repeat refunds, evidence record, reconciliation |
| **Fulfilment** | `MARK_FULFILLED` → final; carrier/tracking in context (`cart.json:26-32`) | one-shot manual mark (`capabilities.ts:1035-1051`) | partial/line-level, shipments, labels, restock |
| **Customer** | guest carts; `ownerUserId` on claim | — | customer record, contact, addresses, order history (`commerce.orders.mine` is plan-only) |
| **Tax / Shipping / Discounts** | — | — | all of it |
| **Storefront** | Hero, ProductCard, ProductInfo, ProductGrid, CartDrawer, CartSummary, CheckoutButton, CollectionPage, SearchResults, Pagination, OrdersAdmin (`packages/catalog/src/commerce.ts:11-255`) | add/update cart, checkout redirect, listing/search, admin order ops | variant selector, facets, sort, reviews, related, estimator, account, cart page |

Ops surface is six capabilities plus one public command ([VERIFIED] `capabilities.ts:243-311`). No `/api/orders` route — deliberate and fine.

## 2. Correctness risks

### Money

Snapshots are immutable, written *before* the provider call, and the guard rejects callbacks whose amount or currency differs, failing closed on a malformed snapshot ([VERIFIED] `capabilities.ts:487-559, 680-735`). Line totals are exact integer multiples: no rounding step to get wrong. Gaps: (a) **only CAD/USD**, from a hardcoded constant supplied at contribution construction, so a third currency is a code change (`capabilities.ts:224`, `money.ts:1`); (b) the session is one line item named "Order payment" for the total, so the provider-side invoice carries no product/tax/shipping detail (`capabilities.ts:596-599`); (c) price is a float in major units in the CMS, so `19.999` saves fine and only fails at checkout.

### Stock

There is no quantity to decrement. `RESERVE_ITEM` writes `quantityReserved` into context and flips state; nothing compares it to anything (`capabilities.ts:1134-1145`). `decremented`/`released`/`expired` are unreachable from `reserved`, and no checkout, payment, cancel, or refund path calls reserve or decrement ([VERIFIED] no callers). Oversell is not "unprotected" — stock is undefined. The ADR admits the lock limitation but asserts CAS was verified by real-Postgres tests; the only CAS test uses in-memory fake storage ([VERIFIED] `machines/engine.test.ts:139-158`), and the E2E plan lists real-Postgres races as an unpassed gate. What *is* correct: the engine's transition is a real compare-and-swap (`UPDATE … WHERE revision = expected` in a transaction, appending the transition row), so two operators cannot both cancel one order (`machines/adapters/postgres.ts:111-149`). Losers get 409 and must re-read; there is no retry loop.

### Idempotency

Transport idempotency is real: commands require a key, claim by unique `(org, capability, key)` with a request hash, replay completed results, reject conflicts, reclaim failed/expired attempts, and fail closed 503 without a store ([VERIFIED] `capabilities/routes.ts:100-121`, `idempotency.ts:57-148`). Provider callbacks are claimed as receipts *before* enqueue, deduped per `(connection, eventKey)` for 30 days (`integrations/service.ts:321-331`). Two exposed seams: (1) the refund key is `commerce-refund:<instance>:<revision>` — derived from a **mutable** revision, so any intervening transition yields a new key and Stripe creates a second refund (`capabilities.ts:1098`); (2) refund submission happens **before** the CAS transition, so a stale `expectedRevision` returns 409 with money already moved and the order still `paid` — and `REFUND_CONFIRMED` is only declared from `refund_pending`, so the confirmation is rejected and the divergence is permanent (`capabilities.ts:1091-1119`, `cart.json:33-38`). Checkout orders these correctly; refund has it backwards.

### State authority

`cancel/fulfill/refund` require `commerce:orders_manage`; reads `commerce:orders_view`; `checkout` is the only public-key command and authorises guest-cart-or-owner ([VERIFIED] `capabilities.ts:243-311, 232-241`; roles `packages/auth/src/permissions.ts:127-131, 148`). Cancel does not imply refund; refund fails closed without a provider reference. But `isOrderInstance` accepts only `paid|cancelled|fulfilled`, so once an order enters `refund_pending` or `refunded` it 404s on `orders.get` and is absent from `orders.search` (status enum lacks both, default state list excludes them) — refunded orders vanish from the only order list ([VERIFIED] `capabilities.ts:615, 737-746, 940-965`). `paymentStatus` is hardcoded `"paid"` for refunded orders too (`:766`), no refunded amount is exposed, and refund events are not projected to evidence ([VERIFIED] `order-projection.ts:81-90`).

## 3. Storefront gaps

1. **Repeat purchase is broken in-tab.** The stored cart id is returned unconditionally; after payment the instance is `paid`, after a decline `payment_failed` (final), so add-to-cart throws "Cart is not editable" and checkout throws "Cart is not checkout-ready" forever. The id is cleared only on 401 ([VERIFIED] `cart.ts:88-113, 203, 222`). A declined card is a dead end.
2. **No variants.** One product, one price, one quantity stepper (`catalog-schemas` `ProductInfo`, `packages/catalog/src/commerce.ts:163-185`).
3. **No cart page** — a drawer plus a summary block.
4. **Locale is presentation-only.** Content fields localise and the content API honours `?locale=` with tenant fallbacks (`storefront-content.ts:24-31, 71-81`), but price, currency, and the session are single-market; no per-locale currency, no translated transactional UI.
5. **Multi-currency is one currency per cart with two allowed codes** — correct per plan, but not configurable (`capabilities.ts:537-546`).
6. **Guest checkout works** and is properly scoped: publishable key, unowned guest lane, claim stamps `ownerUserId`, provider payment events blocked on cart routes (`machines/routes/instances.ts:72-153`). But the cart UUID is a bearer token — possession is the only secret ([INFERRED]).
7. **No tax, shipping, or discount UI** because nothing is calculated; `CartSummary` advertises a subtotal only.
8. **Search is `%q%` ILIKE** with no relevance, facets, or typo tolerance (`documents/adapters/postgres.ts:194-203`).
9. **No post-purchase surface**: no confirmation page beyond `?checkout=success`, no receipt notification, no customer history.

## 4. Scale limits

**First wall: 200 products.** `buildCheckoutSnapshot` calls `catalog.findByType(orgId,"product")` and filters in memory; that delegates to `listDocuments`, default 200 rows, hard cap 500 ([VERIFIED] `capabilities.ts:495-504`, `content.service.ts:67-70`, `documents/adapters/postgres.ts:175-182`). Past 200 published products, checkout throws "Product is unavailable" for anything outside the arbitrary first page, and every checkout serialises that whole page.

**10k SKUs:** listing/search scans `(org,type)`, filters status and `ILIKE` over JSONB per row, then sorts by `created_at` — no GIN, no tsvector, no covering index (`postgres.ts:185-213`, `documents/schema.ts:67-91`). Tens to hundreds of ms and linear degradation; `OFFSET` pagination is unstable under writes and slower deep.

**100k SKUs:** search unusable (per-keystroke scan of 100k JSONB docs × N fields) while checkout is already broken; `MAX_OFFSET 1_000_000` invites deep-scan abuse (`storefront-content.ts:15, 99-121`).

**1k orders/day (~365k/year):** orders sit in `machine_instances` beside carts. `orders.search` sorts by a `CASE` over `context->>'paidAt'` — an expression no index serves — so every admin search sorts all matching orders before `LIMIT`; the existing `(org, machine_name, current_state, created_at, id)` index filters but cannot order (`machines/adapters/postgres.ts:224-305`, `machines/schema.ts:88-98`). Carts never expire and nothing sweeps them; retention covers only flags/idempotency/receipts (`shared/retention.ts:3-11`).

**Peak traffic:** storefront views are uncached. Each navigation calls `/api/edge/schema/:siteId`, resolving page tree, layout (×1–2), content merge, settings, flags, and audience membership sequentially (`edge/service.ts:130-232`, `edge/api.ts:14-30`); only bot HTML is KV-cached at 300 s (`workers/routes/storefront.ts:24-52`). No HTTP cache, no rate limiting on storefront/edge/capability routes (only agent tokens and forms have admission control). Hurts first, in order: checkout's full-catalogue load; edge schema per view; JSONB `ILIKE`; admin order sort; the awaited post-commit evidence hook inside the transition request (`machines/engine.ts:229-240`).

## 5. Five must-be-true conditions, ranked

1. **An order is a durable, queryable record with typed money, line, customer, and fulfilment state — not JSONB workflow context.** First, and **the hardest**. It contradicts the platform's stated architecture ("commerce is a property of the data… if relational ACID is ever required for settlements, add ONE generic primitive", `machines/schema.ts:14-30`), and orders admin, evidence projection, capability search, and the refund path are all written against `machine_instances.context`. It means building the generic records/ledger primitive that comment anticipates, migrating live orders, and narrowing the machine engine to workflow authority. Everything else is cheaper after it and more expensive before it.
2. **Inventory with quantities, atomic reservation, expiry, decrement-on-payment, and restock — wired into checkout and payment.** Needs a conditional update (`WHERE available >= qty`); CAS-on-revision does not generalise to counters, as the ADR admits. Until then the platform cannot honestly sell one physical good twice.
3. **Money movement is order-scoped, reconcilable, and refund-accounted.** Idempotency keyed by order (not revision), refund fenced by CAS *before* the side effect, a refund ledger with cumulative totals, refund evidence, and a reconciliation job. This is the failure mode most likely to lose real money.
4. **Catalog scales past a page of documents:** variants/SKUs, per-market prices, indexed search, keyset pagination — replacing "products are content entries" for transactional fields while keeping documents as the merchandising surface.
5. **The purchase flow is repeatable and recoverable:** cart lifecycle after payment/failure, cart page, variants, localised price/checkout, and tax/shipping so an order can actually be fulfilled. Cheapest, and pointless without 1–3.

Making only #1 true in 12 months is the highest-value outcome; if #1 is skipped, #2 and #3 get built twice.

## 6. Docs vs code

| Doc | Status |
|---|---|
| `2026-08-22/COMMERCE_ENGINE_GAP_ANALYSIS.md` | Historical, self-flagged stale (`:3`); its "0%" baseline and prescribed `domains/commerce` were both superseded |
| `2026-09-09/COMMERCE-VERTICAL-CREATION-AND-E2E.md` | **Implemented** as described; its 12-step E2E plan has no artefact (`packages/e2e` holds only `node_modules`) |
| `2026-09-09/COMMERCE-HARDENING-IMPLEMENTATION.md` | Matches code; WS5–8 never done (`:16-19`) |
| `2026-09-09/DECISION-GENERIC-CHECKOUT-PAYMENTS.md` | **Implemented**; self-flagged stale (`:3`) |
| `2026-09-09/GENERIC-CHECKOUT-PROVIDER-ADAPTERS.md` | **Partial** — registry exists but one adapter is hardcoded (`capabilities.ts:222-224`) |
| `2026-09-12/ORDERS-ADMIN-IMPLEMENTATION.md` | **Implemented**; deferred list (`:90-103`) still deferred, minus cancel/fulfil/refund |
| `2026-10-04/ORDER-OPERATIONS-IMPLEMENTATION-PLAN.md` | Matches code; honestly says real-Postgres races are unverified (`:28`) |
| `2026-10-08/INVENTORY-...-PLAN.md` | "Planned" — accurate, and should stay so until #2 |
| `2026-10-08/INVENTORY-TRANSACTIONAL-LOCK-ADR.md` | **False citation** (`:5`) — the commit is docs-only |
| `2026-10-08/REFUND-RECONCILIATION-IMPLEMENTATION-PLAN.md` | Accurate, including the cumulative-refund gap (`:43`) |
| `2026-07-11/SHOPIFY_ADAPTER.md` | **Document-only** — zero Shopify references in `packages/` |

## Evidence

`verticals/src/commerce/{capabilities,money,order-projection}.ts`; `extensions/src/commerce/{cart,components,catalog-schemas,orders-admin-api}` and `machines/{cart,inventory}.json`; `catalog/src/commerce.ts`; `server/src/domains/{machines/{engine,adapters/postgres,schema,routes/instances},capabilities/{routes,idempotency},documents/{adapters/postgres,schema,routes/storefront-content,services/content.service},integrations/{service,provider-event-receipts,provider-event-worker},edge/{api,service}}`; `workers/src/routes/storefront.ts`; `auth/src/permissions.ts`; `seeding/src/profiles/commerce/index.ts`; `git show --stat 0970b80`.

## Open questions

1. Is "orders are machine instances" a decision to defend or a stopgap? The schema comment anticipates a typed-records primitive "if relational ACID is ever required for settlements" — is settlement now that case?
2. Is the 200-SKU purchase ceiling acceptable until #1/#4, or is a stopgap (targeted price lookup by product id) wanted now?
3. Which provider is the real second adapter, and does the storefront need PCI scope beyond hosted redirects?
4. Who reconciles money when a refund confirmation never arrives — on-call for provider drift, or is a nightly job enough?
5. For "developers extend storefronts": may extensions own money paths, or presentation only? There is no extension seam for tax/shipping/discount providers today.
6. What is the retention/consent policy for guest carts and future customer PII, given nothing expires either?
