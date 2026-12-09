# RFC — Self-serve signup (G3)

> **Status:** implemented (backend + provisioning reuse + spec-driven client surface), **round 4** after the
> spec/DDD, delta and repo-guard reviews · **Date:** 2026-12-08 · **Lane:** L32 (`lane/L32`) · **Rebased onto:**
> `3b1824da` (current `main`: L31 merged + the cutover hotfix)
> **Backlog:** G3, `LANE-PLAN.md` L18 `signup`
> **Migration:** `0056_fearless_hitman` (the plan reserved 0066–0069; the journal was at 0055 — see §7)
> **Not built:** billing/plans, CAPTCHA, custom domains, deliverability ops (SPF/DKIM/bounce handling), a
> "set your password" invite email (needs `domains/auth`), a marketing CTA on the platform home, slug renaming
> (existing site-domain route does that for a provisioned tenant). See §6.

---

## 1. Problem

A tenant used to be created by an operator: `POST /api/platform/tenants` with a slug, a ZITADEL org per tenant,
seeded layouts, an eval credential. Nothing public pointed at that pipeline, so "I want a store" meant "find a
human". The pipeline itself was already good — queued, retried, per-step recorded, idempotent — so the missing
piece was **an unauthenticated entry point with real guards**, not new machinery.

## 2. Mechanism

```
POST /api/signup { email, slug }
  → limit (per edge-stamped address, or a shared bucket) → shape+policy validation
  → reserve (email, slug) → mail a single-use, 24 h link
  → 202 { status: "pending_email" }        ← the same body for every accepted request

POST /api/signup/verify { token }
  → CAS: token matches AND unspent AND unexpired → also re-establishes the reservation
  → provisioning.start({ slug, idempotencyKey: "signup:<id>" })   ← the existing pipeline, its queue, its retries
  → provisioning.invite(orgId, email)                              ← the owner, ORG_OWNER, inside the tenant org
  → 200 { status, slug, statusToken, loginUrl }                    (503 carries statusToken in details)

GET  /api/signup/status?token=<statusToken>     → steps + status, reconciled from tenant_provisioning
POST /api/signup/retry { statusToken }          → resumes a failed/stalled run, re-invites a lost owner
GET  /api/signup/slug?slug=<slug>               → availability (public: a slug is a hostname)
```

**The surface is public at the edge, and that is part of the design, not deployment detail.**
`packages/workers/src/routes/route-manifest.ts` declares all five operations `public: true`,
`orgFrom: "host"` (the platform host resolves to `PLATFORM_ORG_ID`), `stripOrg: "none"`. Round 1 shipped
without those entries: the client posts to a relative `/api` path, the dev proxy targets the worker, so every
"Create my site" click answered **401 at the edge** before the API saw it — while the lane's `curl :3100` checks
bypassed the edge and passed. A public surface is only whole when both halves are declared.

The tenant that results is built by the **same** `createTenantProvisioningService` the operator route uses:
directory row → ZITADEL org + project grant → eval account → tenant-owned layouts (`home`) → ready. A signup tenant
and an operator tenant are the same object, which is what makes delete/offboard/purge work on it with no second code
path.

**Caller identity** comes from `x-client-address` — the header the edge stamps (`packages/workers/src/routes/proxy.ts`);
the edge rebuilds request headers and forwards neither `x-forwarded-for` nor `x-real-ip`. `x-forwarded-for` and
`x-real-ip` are read only as a dev/direct-origin fallback, and "no address at all" is `null`, never a literal bucket
name (round 1 collapsed every caller behind the edge into one global bucket by keying on `"unknown"`).

## 3. Decisions

| # | Decision | Alternatives and why they lost |
|---|---|---|
| S1 | **Email verification is required before tenant creation**, proven by a single-use, **24 h**, SHA-256-stored token. The window is a CAS predicate (`verification_expires_at > now()`), not just mail copy, and expiry nulls the hash. | (a) *No verification* — anyone types anyone's address and we provision a tenant for it. (b) *Verification after provisioning* — a half-built tenant per fake signup. (c) *Token in clear* — a backup becomes a way to verify someone else's address. (d) *Redis-held token* — the cache is not the authority for a security fact. (e) *Expiry checked in the service only* (round 1) — the CAS is the only place a concurrent click and a stale link are one decision; a check-then-act let a 3-day-old link provision while the mail promised 24 h. |
| S2 | **Slug policy = the existing one, applied twice**: `isValidStoreSlug` + `isReservedStoreSlug` + the operator host, plus a *reservation* in `tenant_signups` with partial unique indexes `(email)`, `(slug)` over reserving statuses or `org_id is not null`, plus a `tenant_directory` lookup for tenants that were never signed up. | (a) *No reservation* — the slug is free at request time and taken at verify time, so the person is stranded after proving their address. (b) *Service-level "does it exist?"* — a race with itself; the partial unique index is the only atomic place. |
| S3 | **Rate limits live in Postgres**, fixed windows in the key, **per edge-stamped address** with a **separate shared bucket when there is no address**, and **polling keyed by the status token**. Subjects are hashed with a deployment secret (`SIGNUP_HASH_PEPPER`). | (a) *One global bucket* (round 1) — one stranger closes signup platform-wide. (b) *Redis* — the cache the product boots without; a limiter that opens when it is down is not a limiter. (c) *Unhashed subjects* — the IPv4 space is small enough to reverse a bare SHA-256 of an address. (d) *Address-keyed polling* — a shared/none bucket throttles every customer's progress screen at once. |
| S4 | **Reuse the provisioning pipeline; do not grow a second one.** Signup drives a four-method port (`start`, `resume`, `invite`, `get`) adapted onto `ProvisioningService` in composition. | (a) *Signup-owned provisioning* — two implementations of org + grant + eval + layouts, drifting. (b) *Call `POST /api/platform/tenants` over HTTP* — a public path that depends on a platform-operator credential. |
| S5 | **The success response carries no fact about the email.** `POST /api/signup` is `{ status: "pending_email" }` for a new address, one that already owns a site, and a repeat; the difference is only which mail goes out — and both mails obey one cooldown stamp. | (a) `{ sent: true/false }` — a one-bit existence oracle. (b) A 409 at request time — the same oracle with a nicer message. |
| S6 | **Anonymous status polling is authorised by a separate bearer** (`statusToken`, hashed at rest) minted at verify — and it survives a 503 so a proven mailbox is not pushed back to "start over". | (a) Reuse the verification token — single-use, so polling would break after the first call. (b) Poll by email/slug — an anonymous read of anybody's tenant state. (c) Drop the token on failure — the only way back would be a second claim for the same address. |
| S7 | **Status reconciliation is lazy, in the poll**, not a callback from the worker. | (a) A queue-completion webhook into signup — a new coupling from the worker to a public surface. (b) The worker pushing progress — it would have to know about signups. |
| S8 | **The failure surfaced to the caller is a code** (`provisioning_failed`); provider text stays in `last_error`. | Provider errors carry endpoints, key names and sometimes other tenants; the status endpoint is anonymous. |
| S9 | **Retry resumes; it does not re-create.** `provisioning.start` is an idempotent *create* and deliberately does nothing for a non-`pending` record, so the port has an explicit `resume` (queue when configured, inline otherwise), and the owner invite is retried when its step is not `done`. | (a) Rely on `start` — round 1's retry reported an attempt while no run happened. (b) Make `start` re-enqueue failed records — it would change the operator route's meaning ("create" would also mean "retry"). |
| S10 | **Retention is a policy, not an omission**: the request path sweeps — expire unverified claims (nulling the token hash), delete abandoned rows after 30 days, retire polling tokens of terminal rows after 7 days. A row that owns a tenant is never touched; its lifecycle is the tenant's. | (a) No sweep — unverified PII and reserved hostnames forever. (b) A schedule handler — another bootstrap composition line for a table the request path already visits; the sweep is bounded and cheap. |
| S11 | **The step map is merged, not rewritten**: `invite` is a second writer to `steps`, so the store gained `mergeStep` (`steps \|\| jsonb_build_object(key, step)`). | (a) Write back the snapshot — round 1 could erase the queue's `layouts` step (and vice versa). (b) Move `invite` inside the run — it would change operator semantics (invite is a separate, deliberate action). |
| S12 | **Deployment URLs fail closed**: `SIGNUP_BASE_URL`/`STORE_ORIGIN_TEMPLATE` are resolved at boot and throw in production instead of falling back to `localhost`. `SIGNUP_HASH_PEPPER` follows the same rule (unsalted hashes are reversible), and the unconfigured mail transport is a boot **warning** — the mount does not return a flag nobody consumes. | (a) Silent localhost fallback — every new customer of a production deploy gets a link to their own machine. (b) An empty pepper — the IPv4 space comes back out of a rate-limit key. (c) A returned-but-ignored `mailConfigured` — a claim, not a control. |
| S13 | **The edge declaration is part of the public surface.** All five operations are public, host-resolved, unstripped in `route-manifest.ts`; the declaration is per-operation (no prefix), so a future `/api/signup/admin` cannot inherit anonymity. | (a) Nothing declared (round 1) — 401 at the edge, discovered only by a browser click. (b) A `/api/signup/*` prefix — one added sub-route would become a public endpoint silently. |
| S14 | **Resume replaces a terminal queue job.** A failed run is retained (`removeOnFail: 200`) under a fixed `jobId`, and BullMQ's duplicate handling returns it instead of pushing — so `resume` reads the state, removes `failed`/`completed`, and leaves `waiting`/`active`/`delayed` alone (one run per tenant). | (a) A per-attempt job id — two live runs for one tenant. (b) `start` re-enqueueing — changes the operator route's meaning. |
| S15 | **A stalled run is a named failure.** `in_progress` with no record movement past ten minutes is reported as `failed` / `provisioning_stalled`, and `retry` resumes it. | (a) A screen that spins forever with no retry affordance (round 2). (b) Reporting it as `provisioning_failed` — inaccurate, and the retry threshold would not be justified by the code. |
| S16 | **A reservation collision is two facts, mapped.** The email and slug indexes mean different things: slug → `SIGNUP_SLUG_TAKEN`, email → `SIGNUP_SUPERSEDED` ("use the newest email"). Mapped in `verify` (the CAS) and in `retry` (the re-established reservation), never surfaced as `23505` → 500. | (a) One generic conflict code — the UI cannot point at the field. (b) Trust the CAS alone — round 2 left `retry`'s write unwrapped. |
| S17 | **The API origin must not be publicly reachable.** `x-client-address` is trusted as stamped; a forger can only buy themselves a fresh bucket (the bucket is a session, not an identity), and the shared bucket still bounds the aggregate. Verifying the edge HMAC here would be stronger and is not this lane's call — the requirement is stated so a deployment cannot quietly make it false. | (a) Verify the edge assertion on every signup request — the infrastructure exists, but it is a cross-cutting decision (and the address would still be a bucket key, not an identity). (b) Leave it implicit — the P0 was exactly an implicit assumption about what the edge does. |

### Precedent

- **Stripe Connect / Grafana / Vercel teams**: creation returns immediately and progress is a re-checkable list of
  outstanding requirements — that is `steps` in `tenant_provisioning` and what the poll renders.
- **GitHub / Slack signup**: the "check your email" step is mandatory and the landing page says nothing about whether
  the address exists.
- **GitLab / Supabase slug claims**: a reserved namespace with an explicit list; the reservation survives between two
  HTTP requests.
- **Cloudflare/`forms` in this repo**: `x-client-address` as the platform-stamped client identity, and a shared bucket
  that is deliberately looser than the per-address one (`domains/forms/submissions.service.ts`) — the pattern this
  lane follows rather than re-invents.
- **Rails/Spring "the unique index is the constraint"**: reservations and the token CAS live in the schema.

## 4. Security controls (and what each stops)

| Control | Stops |
|---|---|
| **Edge declaration** (public, host-resolved, per-operation) | the surface being unreachable — a 401 at the edge is indistinguishable from "the feature does not exist" to a customer (round-1 P0) |
| Constant 202 body | email enumeration |
| Per-address limit (10/10 min) + separate shared bucket (10/min) for unaddressed callers | mailbombing one inbox; probing the slug/email space; **and** one stranger closing signup for everyone (the round-1 P0) |
| Per-email limit (3/10 min), applied to both mail kinds, one cooldown stamp | posting to one inbox through either branch |
| Status polling limited **per status token** (120/min) | a shared bucket turning every customer's progress screen into a lockout |
| Single-use, unexpired (24 h) token, hashed at rest, hash nulled on expiry | replayed links; stale links; a DB read becoming a verification |
| Reservation re-established by the CAS | a superseded claim creating an org and then failing (round-1's orphan-org 500) |
| Notification email verified before any tenant exists | provisioning for an address nobody controls |
| Slug reservation + directory lookup + platform/reserved list | taking a live store's hostname or an infrastructure label |
| Subjects hashed with `SIGNUP_HASH_PEPPER` | reversing the IPv4 space (or a token) out of a stored key |
| `Retry-After` header **and** `details.retryAfterSeconds` on 429 | a client hammering through the window; the client also backs its poll off by it |
| `code` + no provider text on failure | leaking IdP/tenant detail from an anonymous endpoint |
| Retention sweep (expire / purge / retire) | unverified PII and reserved hostnames living forever |

## 5. Client surface

The signup page is a **catalogue layout**, not a hand-written route (the `login` pattern):

- `packages/layout-defaults/src/specs.ts` → `signupSpec` = `AuthLayout` + `SignupForm`, all copy as props.
- `packages/layout-defaults/src/index.ts` → catalogue entry `signup`, `owner: "product"`, `renderAs: "standalone"`,
  `surfaces: ["platform"]`, path `/signup`. Platform-only on purpose: a person with no tenant has no storefront host,
  and a customer's own site must not offer "create another site".
- `packages/catalog/src/core.ts` → `SignupForm` schema + `DEFAULT_SIGNUP_FORM_VIEWS` (including the rate-limit copy,
  which is its own sentence rather than the generic failure).
- `packages/client/src/signup/` → `SignupForm` (request → check email → provisioning → ready, plus retry), `signup-api.ts`
  (typed by `tenantSignupRouteTable`, so no hand-written `/api/` path). The poll backs off by the server's
  `Retry-After` instead of swallowing a 429, and a 503 on verify that carries a `statusToken` continues into the
  progress screen instead of resetting the flow.
- Registered in `client/src/core/components.tsx` — the one-line wiring the catalogue requires, and the file the CAT-08
  parity test checks.

`surface-coverage.test.ts`, `layout-catalogue.test.ts`, `platform-routes.test.ts` and `signup-spec.test.tsx` hold the
wiring: the spec renders through the real registry, and the copy asserted in the test exists only in the layout.

## 6. What is not built (named, not deferred silently)

1. **A "set your password" email at provisioning-ready.** The owner account exists as `ORG_OWNER` with no password; the
   first sign-in uses the existing `/login` → "Forgot password" flow (ZITADEL sends the code). A real invite email
   belongs to `domains/auth` (it owns `requestPasswordResetEmail` and the URL template), so it is a handoff, not a gap
   this lane could close without a second password-reset implementation.
2. **CAPTCHA / bot scoring.** The rate limits and the email-proof step are the abuse controls in v1; a CAPTCHA needs a
   provider key and a product decision about third-party scripts on the acquisition page.
3. **Custom domains at signup.** The tenant gets `<slug>.<deployment>`; connecting a customer's own domain is the
   existing site-domain surface, after provisioning.
4. **Deliverability operations.** SPF/DKIM/DMARC, bounce handling and complaint feedback live with the comms transport
   (`domains/notifications`), not with signup; an unconfigured transport is now a status the boot log names.
5. **Billing/plans.** G3 is plan-free by the brief; `tenant_directory.plan` stays null.
6. **A marketing CTA** on the platform home pointing at `/signup`. Product copy and a platform-page decision.
7. **Slug rename after signup** — the existing tenant/admin `PUT /api/tenants/domain` route already does that for a
   provisioned tenant.
8. **Email delivery when the comms transport is unconfigured.** Signups are recorded, the boot log warns, and a dev
   stack sets `SIGNUP_VERIFICATION_LINK_LOG=1` to read the link from the log (refused in production).

## 7. Migration

One migration, `0056_fearless_hitman.sql`, generated from `domains/tenant-registry/signup/schema.ts` with
`pnpm --filter @noname/server db:generate`:

- `tenant_signups` — the claim row (hashed verification + status tokens, verified/consumed timestamps, org id, failure
  code, operator-only `last_error`), with **partial unique indexes** for the live email and slug reservations
  (reserving statuses plus `org_id is not null`, so a tenant that failed after its org existed keeps both).
- `signup_rate_limits` — fixed-window counters keyed by a hashed subject, swept when a subject starts a window.

Round 2 changed no schema: the expiry predicate, the reservation re-establishment, the sweep and the step merge are all
statement-level changes over these two tables (rounds 3–4 add none either). `0056` rather than the plan's `0066–0069`:
the journal on `main` ended at `0055`, and the reserved numbers were never claimed by a merged lane.

**Applying it is `db:migrate`, not "run 0056".** The dev database was found **ten migrations behind** (47 of 57) and
`tenant_signups` did not exist. The migrator applies the journal in order, so the deployment step for this feature is
the ordinary full migrate — worth stating because "apply 0056" reads like a one-file operation and is not one.

## 8. Round 2 — the review's findings and what changed

| Finding | Fix | Test that now holds it |
|---|---|---|
| **P0** one global bucket behind the edge (`"unknown"`) | `callerAddress` reads `x-client-address` first, returns `null` (never a literal) when absent; per-address buckets with a separate shared bucket; polling keyed by the status token | `callerAddress` ×3, "limits per address…", "bounds callers with no address…", "rate limits status per token" |
| **P1-1** 24 h never enforced; stale replay 500s with an orphan org | `verification_expires_at > now()` in the CAS; expiry nulls the hash; the CAS re-establishes the reservation so a conflict is a coded refusal before any org exists; a unique violation at the CAS is caught and answered as `SIGNUP_INVALID_TOKEN` | "refuses a link past its 24 h window, and creates no org", "refuses a superseded link…", DB "refuses an expired token at the CAS" |
| **P1-2** retry a no-op for the failures it exists for | `resume(orgId)` on the port (queue or inline), re-invite when `invite !== done`, `start` untouched (it is a create) | "resumes a failed provisioning record and re-invites a lost owner", DB "…survives a failed run on retry…" ending `ready` |
| P2-1 `Retry-After` claimed, not set; rate limit showed generic copy | header set on 429; `rateLimited` label in the catalogue + client mapping | HTTP "…and a Retry-After header", client "maps each actionable code" |
| P2-2 pepper claimed, not applied | `SIGNUP_HASH_PEPPER` applied in composition; comment corrected | code + doc only (a hash of a hash is not observable behaviour) |
| P2-3 "limits before validation" claim | corrected: body shape first, then limits, then every decision that could reveal existence | comment; the ordering itself is tested by the per-email test |
| P2-4 unreachable `ALREADY_REGISTERED` | branch and code deleted (the partial unique index is the guarantee); the already-registered *mail* remains, throttled | removed test replaced by the existing-flow test |
| P2-5 no retention | `sweep()` — expire+null hash, purge abandoned after 30 d, retire status tokens after 7 d | DB "…releases them when the claim dies" (asserts the nulled hash) |
| P2-6 invite is a second writer to `steps` | `ProvisioningStore.mergeStep` (`jsonb \|\|`), used by `invite` | DB "merges a step written by the invite without losing the run's steps" |
| P2-7 walk claimed `/login` proves layouts | walk now opens the storefront root and reads `tenant_provisioning.steps->layouts->>'status'`; the DB test says explicitly that the materializer is stubbed | ledger walk step 5; flow-test comment |
| P2-8 deferral list incomplete | CAPTCHA, custom domains, deliverability, retention added (§6) | this document |
| P2-9 cooldown skipped on already-registered | one `verificationSentAt` throttle for both mail kinds | "does not re-send inside the cooldown…" |
| P2-10 localhost fallback in production | boot-time fail-closed resolution of both URLs | code + this document (throwing path is environment-dependent; the dev fallback is exercised by the walk) |
| P2-11 silent "cannot mail" 202 | the mount logs a warning once at boot; the returned `mailConfigured` flag was **dropped** in round 3 — a value nobody consumed was a claim, not a control | boot warning; ledger boot note |
| P2-12 rule-3 integrator-edited paths | declared in the ledger: `bootstrap.ts` (one statement), catalogue barrel, client registry, journal; expect merge-time review, rebase after L31 | ledger |

## 9. Round 3 — the delta review

| Finding | Fix | Test that now holds it |
|---|---|---|
| **P0-1** no `/api/signup*` policy in the edge manifest → 401 at the edge before the API; the `curl :3100` negatives bypassed the edge and hid it | five `RoutePolicy` entries: `public: true`, `optionalAuth: false`, `orgFrom: "host"`, `stripOrg: "none"`, exact per-operation patterns (no prefix); the walk's negatives now go **through the edge**; `route-manifest.ts` declared as a rule-3 integrator-edited path | `public-routes.test.ts` "allows the whole signup surface without JWT" + "keeps signup paths that are not part of the surface authenticated"; `route-manifest.test.ts` "declares the signup surface public, host-resolved and unstripped" + "keeps every signup pattern exact"; `proxy.test.ts`'s forged-credential loop now iterates them too |
| **P1-1** `resume` was a no-op against a retained failed BullMQ job (fixed `jobId` + `removeOnFail: 200` → duplicate handling returns the retained job, nothing is pushed) | `enqueueProvisioningOn` reads the job, removes it when `failed`/`completed`, returns `"already-running"` for `waiting`/`active`/`delayed`; the narrow `ProvisioningQueuePort` makes the rule testable without Redis | `provisioning/queue.test.ts` — terminal states replaced (9 tests), live states not duplicated, remove-race still enqueues |
| P2-1 `retry`'s reservation re-establishment unwrapped (raw `23505` → 500) | `reservationConflict()` maps by the violated constraint: slug → `SIGNUP_SLUG_TAKEN`, email → `SIGNUP_SUPERSEDED`; used by `retry`, by the CAS in `verify`, and by `materialize`'s update | "maps a reservation collision during retry instead of surfacing a 500" |
| P2-2 the `23505 → coded` branch was untested (both replay tests passed via the CAS-null path) | store stubs throw `{code: "23505", constraint}` for both indexes | "maps a reservation collision at verify to the fact it represents" |
| P2-3 pepper optional/silently empty while URLs failed closed | `SIGNUP_HASH_PEPPER` throws in production, warns in development | code + this document (boot-time, environment-dependent — named, not claimed as a test) |
| P2-4 `mailConfigured` returned and discarded | the flag was dropped; the boot warning is the signal | mount signature; ledger boot note |
| P2-5 a dead `in_progress` run was unresumable | `ProvisioningProgress` carries `updatedAt`/`attempts`; a run past ten minutes is reported `failed` / `provisioning_stalled` (contract enum widened) and `retry` resumes it | "reports a stalled run as a failure and resumes it on retry" |
| P2-6 `x-client-address` trusted with no edge proof | documented as a deployment requirement (API origin must not be publicly reachable) with the reasoning and the stronger alternative named (S17) | `callerAddress` doc; this document |
| P2-7 ledger gate 4 lacked `DATABASE_URL` (read 169/6 instead of 175/0) and the resume line named the round-1 commit subject | the command in the ledger includes the env var; the resume line names HEAD of `lane/L32` and the round-3 commit | the ledger's gate table |

## 10. Round 4 — repo guards and the rest

Three guard tests failed outside the lane's own gate list; one of them was introduced by this lane. The lesson worth
recording is the gate list, not the three fixes: a lane that edits `bootstrap.ts`, the drizzle schema list or any
`.catch(…)` must run `packages/server/src/{bootstrap-size,bootstrap-hygiene,schema-lists}.test.ts` and
`platform/error-taxonomy.test.ts`, because those scan the files rather than the feature.

| Finding | Fix | Test that now holds it |
|---|---|---|
| **P1-1** (introduced in round 3) `provisioning/queue.ts` discarded a rejection with `.catch(() => undefined)`, which the SRV-C-05 guard rejects | `noteSwallowed("provisioning.remove_terminal_job", cause)` — the same pattern 98 sites use, so a cleanup that stops working is counted in the metric | `platform/error-taxonomy.test.ts` |
| **P1-2** `drizzle.ts` never listed the signup schema while `drizzle.config.ts` did (runtime 23 vs config 24) | the runtime schema object spreads `tenantSignupSchema`, with a comment naming the guard | `schema-lists.test.ts` |
| **P1-3** the mount pushed `bootstrap.ts` from 992 to 1001 against a 992 ratchet | the composition moved to **`composition/signup.ts`** (`mountSignupSurface`, following `composition/machines.ts`) and the ratchet was **paid, not raised**: `deleteZitadelOrg` moved to `composition/zitadel-org.ts`. Measured **980** after the change | `bootstrap-size.test.ts`; `MAX_LINES` untouched |
| P2-1 the walk's bucket loop sent `x-client-address`, which the edge **drops** (it stamps from `cf-connecting-ip`/`x-real-ip`/`x-forwarded-for` only — that is what stops a caller choosing its own bucket) | the loop sends `cf-connecting-ip`; the walk states that a dev **browser** sends none of those and therefore lands in the 10/min shared bucket, which is correct | ledger walk step 7 |
| P2-2 `GET /api/signup/slug` was public and unbounded | its own bucket (60/min per address, 120/min shared), counted before any read | "bounds the availability probe per address"; HTTP "…and buckets it by the caller's address" |
| P2-3 `uniqueViolationConstraint` had no direct test, and the unnamed-`23505` mapping was implicit | flat / nested / absent / mismatched cases; `reservationConflict` documents and tests that an unnamed constraint → `SIGNUP_SUPERSEDED` (guessing "slug taken" would point the UI at the wrong field) | `kernel/errors/postgres-errors.test.ts`; the unnamed case in the verify test |
| P2-4 the contract enumerated neither `SIGNUP_SUPERSEDED` nor four other codes, and the `failure` enum claimed two *experiences* while the UI renders one message | the code list is complete and per-code; the enum comment says the two codes record the cause, that the action is the same, and that the shipped UI renders one message | `contracts/src/tenant.ts` |
| P2-5 a stalled row kept `failure_code` after reaching ready | the reconcile clears `failureCode` and `lastError` on `ready` (and rewrites a ready row that still carries a code) | stalled-run test |
| P2-6 `retry` on a stalled run answered `failed` until the worker's first write | after `resume` is requested, a still-`failed` record is answered as `provisioning` | stalled-run test (asserts `provisioning`) |