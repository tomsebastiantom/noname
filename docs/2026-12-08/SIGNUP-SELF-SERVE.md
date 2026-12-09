# RFC — Self-serve signup (G3)

> **Status:** implemented (backend + provisioning reuse + spec-driven client surface) · **Date:** 2026-12-08
> **Lane:** L32 (`lane/L32`) · **Base:** `778abb05` · **Backlog:** G3, `LANE-PLAN.md` L18 `signup`
> **Migration:** `0056_fearless_hitman` (the plan reserved 0066–0069; the journal was at 0055, so the next free
> number was 0056 — see §7)
> **Not built:** billing/plans, a "set your password" invite email from provisioning (needs `domains/auth`), a
> marketing CTA on the platform home, and slug *renaming* after signup (that is the existing site-domain route).

---

## 1. Problem

A tenant used to be created by an operator: `POST /api/platform/tenants` with a slug, a ZITADEL org per tenant,
seeded layouts, an eval credential. Nothing public pointed at that pipeline, so "I want a store" meant "find a
human". The pipeline itself was already good — queued, retried, per-step recorded, idempotent — so the missing
piece was **an unauthenticated entry point with real guards**, not new machinery.

## 2. Mechanism

```
POST /api/signup { email, slug }
  → rate limit (IP, email) → validate → reserve (email, slug) → mail a single-use link
  → 202 { status: "pending_email" }        ← the same body for every accepted request

POST /api/signup/verify { token }
  → spend the token (one UPDATE … WHERE consumed_at IS NULL)
  → provisioning.start({ slug, idempotencyKey: "signup:<id>" })   ← the existing pipeline, its queue, its retries
  → provisioning.invite(orgId, email)                              ← the owner, ORG_OWNER, inside the tenant org
  → 200 { status, slug, statusToken, loginUrl }

GET  /api/signup/status?token=<statusToken>     → steps + status, reconciled from tenant_provisioning
POST /api/signup/retry { statusToken }          → resume a failed setup (idempotent, same key)
GET  /api/signup/slug?slug=<slug>               → availability (public: a slug is a hostname)
```

The tenant that results is built by the **same** `createTenantProvisioningService` the operator route uses:
directory row → ZITADEL org + project grant → eval account → tenant-owned layouts (`home`) → ready. A signup
tenant and an operator tenant are the same object, which is what makes "delete/offboard/purge" work on it with no
second code path.

## 3. Decisions

| # | Decision | Alternatives and why they lost |
|---|---|---|
| S1 | **Email verification is required before tenant creation**, proven by a single-use, 24 h, SHA-256-stored token spent by one conditional `UPDATE`. | (a) *No verification* — anyone types anyone's address and we provision a tenant for it: abuse and a support load. (b) *Verification after provisioning* — a half-built tenant per fake signup, and the queue works for strangers. (c) *Token stored in clear* — a backup or a read replica becomes a way to verify someone else's address. (d) *Redis-held token* — a cache that boots without Redis is the wrong authority for a security fact; the row is the record. |
| S2 | **Slug policy = the existing one, applied twice**: `isValidStoreSlug` + `isReservedStoreSlug` + the operator host, plus a *reservation* in `tenant_signups` with partial unique indexes `(email)`, `(slug)` over reserving statuses, and a lookup against `tenant_directory` for tenants that were never signed up. | (a) *No reservation* — the slug is free at request time and taken at verify time, so the person is stranded after proving their address. (b) *Reserve only in the directory* — the tenant does not exist yet; a `tenant_directory` row for an unprovisioned signup would make a fake tenant eligible-adjacent. (c) *Service-level "does it exist?"* — a race with itself; the partial unique index is the only atomic place. |
| S3 | **Rate limits live in Postgres** (`signup_rate_limits`, fixed window keyed by `<scope>:<sha256(subject)>:<window>`), not Redis. | The repo's `redisCounter` exists and is used for comms admission, but it is a **cache** with `maxRetriesPerRequest: 1` and callers that fail open. A limiter that opens when Redis is down is not a limiter — and Redis is not on the boot path. The cost is one indexed upsert per attempt, on a table that only ever holds current windows. |
| S4 | **Reuse the provisioning pipeline; do not grow a second one.** Signup drives a three-method port (`start`, `invite`, `get`) adapted onto `ProvisioningService` in composition. | (a) *Signup-owned provisioning* — two implementations of org + grant + eval + layouts, drifting; the RFC's whole point was one create path. (b) *Call `POST /api/platform/tenants` over HTTP from the route* — a public request path that depends on a platform-operator credential, and a second network hop for no isolation. |
| S5 | **The success response carries no fact about the email.** `POST /api/signup` is `{ status: "pending_email" }` for a new address, an address that already owns a site, and a repeat. The difference is only in which mail goes out. | (a) `{ sent: true/false }` — a one-bit existence oracle. (b) A 409 `already_registered` at request time — the same oracle with a nicer message. The "already registered" refusal **does** exist, but only at `verify`, after the mailbox is proven (that is the documented flow). |
| S6 | **Anonymous status polling is authorised by a separate bearer** (`statusToken`, hashed at rest) minted at verify, not by the verification token and not by the email. | (a) Reuse the verification token — it is single-use by definition, so polling would break after the first call. (b) Poll by email/slug — an anonymous read of anybody's tenant state. |
| S7 | **Status reconciliation is lazy, in the poll**, not a callback from the worker. | (a) A queue-completion webhook into signup — a new coupling from the queue to a public surface, and one more thing that can be missed. (b) Pushing progress from the worker into the row — the worker would need to know about signups. The poll already happens; it is the natural join point. |
| S8 | **The failure surfaced to the caller is a code** (`provisioning_failed`); provider text stays in `last_error` for operators. | Provider errors carry endpoints, key names and sometimes other tenants. The status endpoint is anonymous. |

### Precedent

- **Stripe Connect / Grafana / Vercel teams**: creation returns immediately and progress is a re-checkable list
  of outstanding requirements — that is `steps` in `tenant_provisioning` and what the poll renders.
- **GitHub / Slack signup**: the "check your email" step is mandatory and the landing page says nothing about
  whether the address exists.
- **GitLab / Supabase slug claims**: a reserved namespace with an explicit list (we already had
  `isReservedStoreSlug`; signup adds the reservation row so a claim survives between two HTTP requests).
- **Rails/Spring "unique index is the constraint"**: the reservation lives in the schema, not in a service check.

## 4. Security controls (and what each stops)

| Control | Stops |
|---|---|
| Constant 202 body | email enumeration |
| Rate limit per IP (10/10 min) and per email (3/10 min), applied **before** validation | mailbombing one inbox; probing the slug/email space cheaply; a validation oracle |
| Rate limit on verify/retry (10/10 min per IP) | token brute force (32 random bytes already makes this infeasible) |
| Single-use token, hashed at rest, 24 h expiry | replayed links; a DB read becoming a verification |
| Notification email verified before any tenant exists | provisioning for an address nobody controls |
| Slug reservation + directory lookup + platform/reserved list | taking a live store's hostname or an infrastructure label |
| Owner invite is idempotent and not fatal | a mail/IdP hiccup costing the customer their tenant |
| `Retry-After`-style `details.retryAfterSeconds` on 429 | a client hammering through the window |
| Raw IPs never stored (hashed into the rate-limit key) | the limiter becoming a log of who signed up |

## 5. Client surface

The signup page is a **catalogue layout**, not a hand-written route (the `login` pattern):

- `packages/layout-defaults/src/specs.ts` → `signupSpec` = `AuthLayout` + `SignupForm`, all copy as props.
- `packages/layout-defaults/src/index.ts` → catalogue entry `signup`, `owner: "product"`, `renderAs:
  "standalone"`, `surfaces: ["platform"]`, path `/signup`. Platform-only on purpose: a person with no tenant has
  no storefront host, and a customer's own site must not offer "create another site".
- `packages/catalog/src/core.ts` → `SignupForm` schema + `DEFAULT_SIGNUP_FORM_VIEWS`.
- `packages/client/src/signup/` → `SignupForm` (four-phase state machine: request → check email → provisioning →
  ready, plus retry), `signup-api.ts` (typed by `tenantSignupRouteTable`, so no hand-written `/api/` path).
- Registered in `client/src/core/components.tsx` — the one-line wiring the catalogue requires, and the file the
  CAT-08 parity test checks.

`surface-coverage.test.ts`, `layout-catalogue.test.ts`, `platform-routes.test.ts` and the new
`signup-spec.test.tsx` hold the wiring: the spec renders through the real registry, and the copy asserted in the
test exists only in the layout.

## 6. What is not built (named, not deferred silently)

1. **A "set your password" email at provisioning-ready.** The owner account exists as `ORG_OWNER` with no
   password; the first sign-in uses the existing `/login` → "Forgot password" flow (ZITADEL sends the code). A
   real invite email belongs to `domains/auth` (it owns `requestPasswordResetEmail` and the URL template), so it
   is a handoff, not a gap this lane could close without a second password-reset implementation.
2. **Billing/plans.** G3 is plan-free by the brief; `tenant_directory.plan` stays null.
3. **A marketing CTA on the platform home** pointing at `/signup`. Product copy and a platform-page decision,
   outside this lane's write scope.
4. **Slug rename after signup** — the existing tenant/admin `PUT /api/tenants/domain` route already does that for
   a provisioned tenant.
5. **Email delivery when the comms transport is unconfigured** — recorded as `delivered:false` and logged; a dev
   stack sets `SIGNUP_VERIFICATION_LINK_LOG=1` to read the link from the log (refused in production).

## 7. Migration

One migration, `0056_fearless_hitman.sql`, generated from `domains/tenant-registry/signup/schema.ts` with
`pnpm --filter @noname/server db:generate`:

- `tenant_signups` — the claim row (hashed verification + status tokens, verified/consumed timestamps, org id,
  failure code, operator-only `last_error`), with **partial unique indexes** for the live email and slug
  reservations (reserving statuses plus `org_id is not null`, so a tenant that failed after its org existed keeps
  both).
- `signup_rate_limits` — fixed-window counters keyed by a hashed subject, swept when a subject starts a window.

`0056` rather than the plan's `0066–0069`: the journal on `main` ended at `0055`, and the reserved numbers were
never claimed by a merged lane. Reported so the coordinator can re-baseline the plan.
