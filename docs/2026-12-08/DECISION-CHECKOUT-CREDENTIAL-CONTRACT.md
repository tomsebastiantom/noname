# DECISION — the checkout credential contract (E-06)

**Date:** 2026-12-08 · **Lane:** L33 (`checkout-auth`) · **Issue:** E-06 · **Base:** `d6f2aec0`
**Code:** `packages/workers/src/routes/route-manifest.ts` (policy), `packages/workers/src/routes/proxy.ts` (one rule),
`packages/server/src/domains/capabilities/http/checkout-credentials.test.ts` (contract matrix).

## The question

`POST /api/capabilities/commerce.checkout` was reported unreachable by **both** credentials: a publishable key with a
guest cart answered **403 FORBIDDEN**, a valid browser Bearer token answered **401 UNAUTHORIZED**, while
`/api/auth/yogastore/session` with the same token answered 200. Who may start a checkout?

## Decision

**Both, each for its own cart.** The descriptor and the handler already implemented both halves (`publicAccess:
"publishable-key"` plus an `authorize` gate; a handler branch for `context.actorId` and one for a guest), so the
contract that exists in the domain is the contract we make reachable:

| Caller | May reserve | Refusals |
|---|---|---|
| publishable key, no token (storefront guest) | an **unowned guest** cart (`context.guest === true`, no `ownerUserId`) | no key / other tenant's key → **401**; an owned cart → **403** |
| signed-in token (storefront owner) | a cart **it owns** (`ownerUserId === actor`) | unverifiable token and no key → **401**; another actor's cart or another tenant → **403** |

Alternatives rejected:

| Option | Why not |
|---|---|
| **(b) guest only** — drop the actor branch, require a publishable key | Contradicts the descriptor, the handler and the recorded intent ([`docs/2026-09-26/PERSONALIZATION-IMPLEMENTATION-PLAN.md`](../2026-09-26/PERSONALIZATION-IMPLEMENTATION-PLAN.md) §"Preserve publishable-key guest checkout and define optional JWT handling for signed-in `commerce.checkout`"); deletes working behavior to fit a transport. |
| **(c) signed-in owner only** — require a token, as `commerce.orders.*` does | Kills guest checkout, i.e. the storefront's whole conversion path; the edge route and the key lane exist for it. |
| **(a) make the capability public to the key in *every* case**, dropping the resource gate | A publishable key is not an identity: it would let any visitor reserve *someone else's* cart into a payment session. The gate is the rule that keeps a key from becoming an identity. |

## Root cause of the two failures

The two reports have different mechanisms, and only one of them is a code defect.

**1. Signed-in → 401 (defect).** The checkout lane was declared `public: true, optionalAuth: true`. `optionalAuth` was
carrying **two** meanings at once — *"a presented credential must validate here"* and *"the origin never gets it"* — because
the proxy derived forwarding from it: `forwardsToken = !optionalAuth` (the assertion-only lanes of
`docs/2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md`). The origin's capability gate, however, authorizes an identified actor by
re-verifying that actor's own bearer (`invoke.ts` → `denyUnless` → `requireAuthenticatedActor` → `resolveAccessToken`), so
with a signed `x-user-id` and no token it answered `401 Authentication required` — and `actorId` being set is exactly what
skips the publishable-key branch (`invoke.ts:205`). The origin could not authorize the identity it was given, and the edge
refused to give it the one it could verify.

**2. Guest key → 403 (not a credential defect).** A valid publishable key **is** admitted for a `publicAccess:
"publishable-key"` capability, and the gate then requires an unowned guest cart. An endpoint test with the real commerce
contribution proves that shape returns **200** (`checkout-credentials.test.ts`, "admits a publishable-key storefront caller
with an unowned guest cart"). So the live 403 was one of the other two 403 shapes, both of which are correct refusals:

- **the cart was not an unowned guest cart** (e.g. created while signed in, then called with the key) → the key may not take
  over an owned cart; or
- **the tenant has no `commerce` install row** → the capability gate's extension check refuses it.

What a walk can and cannot tell apart in that response:

| Refusal | Body | Audited? |
|---|---|---|
| tenant has no `commerce` install | `{"error":"Capability is unavailable","code":"FORBIDDEN"}` — **distinguishable** | counter (no identity) |
| key presented, cart owned by someone | `{"error":"Forbidden","code":"FORBIDDEN"}` — generic on purpose (it must not disclose that the row exists) | counter (no identity) |
| token presented, another tenant / another actor's cart | `{"error":"Forbidden","code":"FORBIDDEN"}` — same body | **yes**: a denial for an identified actor is a chain row (`invoke.ts` `deny`) |

So the extension/install gap is identifiable from the body alone, but the two authorization refusals are not, and a
key-only denial is **counted, not written to the audit chain** (there is no actor to attribute it to). That is the residue
E-06 could not resolve; the live commands below settle it from the cart side instead.

## The fix (and why this shape)

`optionalAuth` keeps its first meaning (*validate a presented credential*) and forwarding becomes its **own declared fact**:

```ts
// route-manifest.ts — a fourth-resolution bit on the lane, defaulted so nothing else moves
forwardCredential?: boolean;   // absent: !optionalAuth (assertion-only lanes stay assertion-only)
```

- The checkout lane declares `optionalAuth: true, forwardCredential: true` — the edge still rejects a bad credential with
  401 before the origin sees it (the audit-0.3 invariant), and hands a good one to the origin, which is the only authority
  for the permission.
- `forwardsCredential()` is the **one** resolver; the proxy and the tests call it (`forwardsToken = !optionalAuth` is gone).
- Nothing else changes policy: the schema read and the preview probe stay assertion-only (no bearer on the projection
  path), and every other capability lane (already `public: true, optionalAuth: false`) still forwards.

This is the smallest change that names the conflation instead of patching one route: the class guard
(`route-manifest.test.ts`, "leaves every capability route's credential to the origin") fails if a future capability route
repeats `public + optionalAuth` without `forwardCredential`.

Not fixed in the storefront, and not by making the origin trust edge-signed role headers: the assertion is **optional by
configuration** and is not configured in local dev (`packages/workers/src/assertion.ts` — "Optional by configuration"), so
an origin-side permission path from the assertion would leave the dev stack (and any deployment without the five env
values) broken. One credential verifier per lane stays the rule: the origin.

## Precedent

- **Google Cloud IAP / Istio RequestAuthentication**: the gateway validates and the backend authorizes from the verified
  identity — but every such design also defines whether the backend may *re-verify* the credential; where the backend is the
  authorizer (Envoy `ext_authz`, AWS API Gateway JWT authorizer with an integration that receives the token) the credential
  is forwarded. The bug here was neither: the lane was classified in the first family while the origin implements the second.
- **The repo's own precedent** for "the origin is the only authority": `/api/mcp` and the seven workflow operations are
  `public: true, optionalAuth: false` and forward the bearer (L24 decision, `docs/2026-12-05/F3-MCP-ENDPOINT.md:121`).
  Checkout was the one capability lane outside that shape.
- **Stripe/Rails storefront patterns** (guest checkout with a publishable key + an optional signed-in claim) match the
  decided contract: the key identifies the *site*, the token identifies the *person*, and the cart's ownership decides what
  may be paid for.

## What this does not change

- No change to the descriptor, the handler, the `authorize` gate, the origin gate, contracts, migrations, or the client.
- No capability is made public: `commerce.orders.*` and the rest still answer 401 to a publishable key (pinned in
  `checkout-credentials.test.ts`).
- A publishable key still cannot reserve a cart it does not own; a signed-in caller still cannot reserve another actor's
  cart or another tenant's.

## Live verification (coordinator)

Run from the repo root against the dev stack. Storefront origin **`http://yogastore.localhost:5173`** (client dev server /
proxy — what the browser and the walks use); the edge worker answers directly on **`127.0.0.1:8787`** and the API on
**`:3100`**. Nothing listens on `:3000`.

### Prerequisites (a missing one is a 500, not a 403 — the 2b ladder below does not explain it)

The handler prices the cart server-side (`buildCheckoutSnapshot`), so a checkout can fail before any authorization runs:

1. **A published `product` content row for every cart line**, whose `data.productId` matches the line, with `price > 0` and
   `currency` in `CAD | USD`. An unpublished, missing or zero-price product throws out of the handler → **500**, and
   `buildCheckoutSnapshot` rejects a cart whose lines do not share one currency. Seed it with `pnpm seed:demo:full`
   (the commerce profile publishes the demo product) — see
   [seed-a-commerce-demo](../../apps/docs/docs/operations/seed-a-commerce-demo.md).
2. **A working Stripe connector for the tenant** (`checkout.create` through the integration layer). Without it the
   capability answers `Checkout provider is not configured` (400/500 from the handler), not a credential error.

```bash
STORE=http://yogastore.localhost:5173
TOKEN=<a tenant admin session token>

# 0. What this tenant is: the commerce extension installed? the publishable key?
curl -s "$STORE/api/tenants/yogastore/bootstrap" | jq '.data | {extensions, publishableKey}'
#   extensions must contain "commerce" (else every checkout is 403 Capability is unavailable, a seed/install gap)
KEY=$(curl -s "$STORE/api/tenants/yogastore/bootstrap" | jq -r .data.publishableKey)

# 0b. Does the row the cart will point at exist, published, with a usable price? (staff/admin credential)
curl -s "$STORE/api/documents/product" -H "Authorization: Bearer $TOKEN" \
  | jq '.data[] | {status, productId: .data.productId, price: .data.price, currency: .data.currency}'
# What the storefront itself can see (publishable key; only fields marked public):
curl -s "$STORE/api/storefront/content/product?limit=5" -H "x-publishable-key: $KEY" | jq '.data.items'
```

Full flow + the callback/paid half: [verify-a-checkout](../../apps/docs/docs/operations/verify-a-checkout.md).

```bash
# 1. A real guest cart through the edge (no credential) -> 201, context.guest true
CART=$(curl -s -X POST "$STORE/api/machines/cart/start" -H 'content-type: application/json' \
  -H "x-publishable-key: $KEY" -d '{"context":{"items":[],"total":0,"currency":"CAD"}}' | jq -r .data.id)
curl -s -X POST "$STORE/api/machines/cart/$CART/addToCart" -H 'content-type: application/json' \
  -H "x-publishable-key: $KEY" -d '{"items":[{"productId":"<a real productId>","quantity":1}],"currency":"CAD","expectedRevision":1}' | jq '.data.context'

# 2. Guest checkout with the publishable key -> expect 200 {redirectUrl}  (was 403)
curl -s -o /tmp/co.json -w '%{http_code}\n' -X POST "$STORE/api/capabilities/commerce.checkout" \
  -H 'content-type: application/json' -H "x-publishable-key: $KEY" -H "Idempotency-Key: $(uuidgen)" \
  -d "{\"input\":{\"instanceId\":\"$CART\",\"integrationId\":\"stripe\",\"metadata\":{}}}"
jq '.data.redirectUrl // .error' /tmp/co.json

# 2b. If 2 is 403: the body separates the install check ("Capability is unavailable" -> step 0). For the two
#     authorization refusals, ask the cart side instead —
#     200 => the cart IS an unowned guest cart, so the refusal was not about ownership (install check, see body)
#     404 => the cart is owned, so the 403 is the correct resource refusal; make a fresh cart as in step 1
curl -s -o /dev/null -w '%{http_code}\n' "$STORE/api/machines/cart/$CART" -H "x-publishable-key: $KEY"

# 3. Signed-in path (this is an API call; see the note below — no component in this tree renders a "pay" button).
#    The A5 walk's "press pay" is POST /api/capabilities/commerce.checkout with the browser's session token.
#    Preconditions, each of which fails with a *correct* 403 if missed:
#      a) the cart must be owned by the signed-in actor: create it AFTER signing in, or claim a guest cart first
#           curl -s -X POST "$STORE/api/machines/cart/$CART/claim" -H 'content-type: application/json' \
#             -H "Authorization: Bearer $TOKEN" -d '{}'          # -> ownerUserId = the actor, guest false
#         (a returning guest cart that was never claimed is an unowned guest cart: the token path correctly 403s)
#      b) the actor must be a project-authorized member of this tenant (membership is looked up in the resolved org;
#         a tenant-A account on tenant-B's host is 403, by design)
#    Then: Network shows POST /api/capabilities/commerce.checkout with `Authorization: Bearer <session token>`,
#    the edge forwards it, and the origin answers 200 {redirectUrl}  (was 401).
```

**No `CheckoutButton` is rendered in this stack.** The component exists in source
(`packages/extensions/src/commerce/storefront-components.tsx`, catalogue schema, editor override), but extension bundles
stay disabled by decision (EXT-01, `ENABLE_TENANT_BUNDLES` default off), so nothing on the storefront renders a pay button
today. The walk's checkout step is the API call above, with the browser's own session token — not a UI click.

If step 2 still answers 403, the reason is one of the correct refusals — the body tells you which when it is the install
check, and the cart read in 2b tells you when it is not.
