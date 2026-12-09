# Walk — A5 cutover money path (merged `main`, 2026-12-08)

Stack: API `:3100` (merged main), edge `:8787`, client `:5173`, Postgres NodePort `:30432`, Nango `:30003`,
ZITADEL `:8080`, org `398655937176469540`, tenant host `yogastore.localhost`, publishable key
`pk_test_cG_enb68_h990j5P3RK9oDTbOYOlxbmf`.

Every request below went through the **edge** (the only public entry) except the two provider-webhook signatures, which
are checked by the API route itself.

## Result

| # | Step | Command shape | Result |
|---|---|---|---|
| 1 | guest cart starts on the document computer | `POST /api/machines/cart/start` | **201**, `active`, rev 1 |
| 2 | line item lands with server-shaped context | `POST /api/machines/cart/:id/addToCart` (`expectedRevision`, `items`) | **200**, rev 2, `context.items` set |
| 3 | **checkout capability creates a real Stripe session** | `POST /api/capabilities/commerce.checkout` with `x-publishable-key` + `Idempotency-Key` | **200** `{provider:"stripe", externalCheckoutId:"cs_test_…", redirectUrl:"https://checkout.stripe.com/c/pay/cs_test_…"}`; cart `awaiting_payment` rev 4 |
| 4 | **signed provider event marks the cart paid** (the P0 proof) | `POST /api/integrations/nango/incoming`, `x-nango-hmac-sha256` over a `checkout.session.completed` forward (`payment_status=paid`, `amount_total=9999`, `currency=cad`, `metadata.machineInstanceId`) | **200 received**; cart **`paid` rev 5** |
| 5 | mismatched amount is refused | same route, `amount_total=1` on a second cart in `awaiting_payment` | **200 received**, cart stays `awaiting_payment` rev 4, transition row `success=false` — `Event PAYMENT_SUCCEEDED was rejected in state awaiting_payment` |
| 6 | refund path | signed `REFUND_ORDER` then `REFUND_CONFIRMED` on the paid cart | **200 / 200**, cart **`refunded` rev 7** |
| 7 | invalid transition refuses with a coded 400 | `addToCart` on the `refunded` cart | **400** — `Event addToCart was rejected in state refunded` (`VALIDATION_ERROR`, `details.field: transition`) |
| 8 | UI regression | `node scripts/verify-ui.mjs` | **6/6 PASS**, `ALL PASS` |

Gates on the merged tree: `pnpm verify` **0** (see the coordinator ledger for the run after the last merge).

## Two real defects this walk found (both fixed)

1. **Cutover: the document computer handed the runner's `effect_<state>` fact object to the storage adapter.** That
   object can have a **null prototype**, and Drizzle's column detection (`getPrototypeOf(value).constructor`) threw on
   the first real Postgres commit — `addToCart` answered **500** while every in-memory test was green. Fixed at the
   computer boundary (`{ ...effect }`) + a regression assertion that the context's prototype is `Object.prototype`
   (`3b1824da`).
2. **Integrations: a provider binding that pre-encodes its body as a form string was sent without the form
   `Content-Type`.** The Nango proxy forwarded the string verbatim and Stripe parsed it as JSON, answering
   `400 "check your POST content type is application/x-www-form-urlencoded"` — checkout surfaced as a 500. Fixed
   centrally in `callOperation`: when a binding's body is a string, add
   `Content-Type: application/x-www-form-urlencoded` unless the binding declared one (`ce0daf7a`), with a test.

## What this proves, and what it does not

- Proves: the cutover's document computer drives start, cart mutation, checkout reservation/start, the guarded paid
  transition (both directions), and refund transitions over the **real** HTTP surface and database; Stripe session
  creation works through the tenant's Nango connection; the UI is intact (6/6).
- Does **not** prove: the webhook was delivered by Stripe itself (the body was signed with the shared Nango webhook key
  and posted to the same route the real forward uses — the signature verification, org resolution, mapping, guard and
  machine commit are all exercised; the only simulated part is the sender); a **real** `commerce.orders.refund`
  capability call (no order aggregate exists in this tenant — the refund machine events were driven through the same
  provider route); and the signup walk (separate, G3).

## Re-walk after L34 (hard rename, merged `0405cf07`, migration 0057 + 0058, 2026-12-09)

Same sequence on the renamed surface (`/api/runtime/*`, `aggregate*` provider metadata), after the estate was republished
by `plan:aggregate-backfill --apply` (306 documents, 306 reuse at the second plan):

| # | Step | Result |
|---|---|---|
| 1 | `POST /api/runtime/cart/start` (publishable key) | **201**, `active` rev 1 |
| 2 | `POST /api/runtime/cart/:id/addToCart` (`items`, `expectedRevision`) | **200**, rev 2 |
| 3 | `POST /api/capabilities/commerce.checkout` + `Idempotency-Key` | **200** `cs_test_a0g1…` redirect → `awaiting_payment` |
| 4 | signed `checkout.session.completed` with `aggregateInstanceId`/`aggregateEvent`/`aggregateParams`, `payment_status=paid`, `amount_total=9999` | **200 received** → **`paid` rev 5** |
| 5 | signed `REFUND_ORDER` → `REFUND_CONFIRMED` | **200 / 200** → **`refunded` rev 7** |
| 6 | `addToCart` on the refunded cart | **400** `Event addToCart was rejected in state refunded` (`details.field: transition`) |
| 7 | `node scripts/verify-ui.mjs` | **6/6 ALL PASS** (after restoring the live `home` layout that a W5 preview promotion had overwritten) |

The first 6/6 attempt failed on the storefront assertion because walk-a's W5 promotion had replaced the live home copy
with "Walk-a W5 republished after approval"; the layout was restored from walk-a's own backup and the gate re-passed.
Also found and fixed in this step: L34's code sweep renamed the **audiences** schema, but its migration 0057 renamed only
`machine_*`; every admin schema read answered 500 (`column "type_version" does not exist`). **Migration 0058** renames the
audience table/columns/indexes; applied, schema 200, 6/6.
