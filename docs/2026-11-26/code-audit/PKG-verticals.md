> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# `@noname/verticals` — audit

> **Scope:** 16 tracked files, 3,076 lines of TypeScript under `src` (8 non-test source files, 1,716 lines; 7 test files, 1,360 lines; plus 2 configs). Working tree clean for this package at HEAD `5e7e950`. **Date:** 2026-11-26. **Status:** analysis only; no code changed.
> Read with: [rubric](01-SEVERITY-RUBRIC-AND-TAXONOMY.md) · root causes: `02-SYSTEMIC-ROOT-CAUSES.md` is authored separately and is not present in this checkout, so package-local causes are labelled `LRC-n` and §2 marks the ones to promote.

## 1. Contract — what this package is for

`@noname/verticals` is one vertical, commerce, published as a subpath export ([`package.json:7-10`](../../../packages/verticals/package.json:7)). It owns two things and claims a third:

1. **The capability contract** — `CapabilityContext`/`CapabilityDescriptor` are defined here; the server re-exports them as the single definition ([`types.ts:12-38`](../../../packages/verticals/src/commerce/types.ts:12), [`registry.ts:3-10`](../../../packages/server/src/domains/capabilities/registry.ts:3)).
2. **Commerce behaviour** — 8 capability handlers + descriptors, 1 machine guard, 2 projectors (transaction → evidence, transition → activity), 1 activity type, 2 provider-event mapping groups (payment, refund) ([`commerce/index.ts:1-7`](../../../packages/verticals/src/commerce/index.ts:1)).
3. **Claimed: the vertical boundary itself** — "commerce is a Phase 3 use case, not the platform identity" ([`package.json:7`](../../../package.json:7)); "each vertical is a thin layer on top of it" ([`VERTICALS-PLAYBOOK.md:20-22`](../../../docs/2026-11-21/VERTICALS-PLAYBOOK.md:20)).

Counted, the package contributes **0 machine definitions, 0 routes, 0 permissions, 0 migrations, 0 seed data**. The cart machine is in `packages/extensions/src/commerce/machines/cart.json`, the permissions in `packages/auth`, the public lane in `packages/server`, the seed in `packages/seeding`. The vertical spans five packages; `@noname/verticals` is its *capability + projection* slice.

Must never do, and does not: import `@noname/server` (deps are `@noname/auth` + `zod`, [`package.json:15-18`](../../../packages/verticals/package.json:15)); touch a provider SDK (all I/O through the injected `proxyProvider`, [`capabilities.ts:66-77`](../../../packages/verticals/src/commerce/capabilities.ts:66)).

## 2. Findings

| ID | Sev | Class | Smell | Evidence | Root cause |
|---|---|---|---|---|---|
| `VER-01` | S1 | DDD/AX | Duplicated source of truth (order lifecycle) | `capabilities.ts:615` vs `cart.json:33-42` | LRC-1 |
| `VER-02` | S1 | AX/OPS | Hidden temporal coupling (irreversible effect before commit) | `capabilities.ts:1091-1119` | LRC-2 |
| `VER-03` | S2 | AX | Loose layering (boundary is a package, not a domain) | 6 core files; `instances.ts:25` | LRC-3 |
| `VER-04` | S2 | AX | No composition contract (object literal + string joins) | `capabilities.ts:243-311`; `bootstrap.ts:906` | LRC-3 |
| `VER-05` | S2 | DX/AX | Leaky abstraction (ports declared by the consumer) | `capabilities.ts:329-345` vs `provider-events.ts:35-49` | LRC-4 |
| `VER-06` | S2 | SM | Duplicated code already diverged (3 validators, 3 DTO copies) | `capabilities.ts:561,656`; `order-projection.ts:257` | LRC-4 |
| `VER-07` | S2 | DDD | Primitive obsession (money as two bare scalars) | `order-projection.ts:158`; `capabilities.ts:524` | LRC-5 |
| `VER-08` | S3 | OPS | Event modelled as a notification after the fact | `capabilities.ts:387,459`; `order-projection.ts:104` | LRC-5 |
| `VER-09` | S3 | DX | Test-only seams prove the doubles, not the machine | `checkout-flow.test.ts:29-36`; `vitest.config.ts:18` | LRC-1 |

Severity spread: **S1 = 2, S2 = 5, S3 = 2.**

Local root causes, stated once and reused in §3:
- **LRC-1 Ownership** — the vertical does not own its machine definition, so every lifecycle fact is re-typed as a constant copy *(promote)*.
- **LRC-2 Sequencing** — no unit-of-work/outbox for irreversible external effects; handlers hand-order the provider call against the state commit.
- **LRC-3 Composition** — a vertical is factories spliced into `bootstrap.ts` and joined by string literals; no `VerticalManifest`, no registry that consumes one *(promote)*.
- **LRC-4 Port ownership** — server ports (`Guard`, `ProviderEventMapping`, `MachineInstanceDTO`, evidence input) are declared by consumers and re-typed structurally in the vertical, so drift is compile-clean *(promote)*.
- **LRC-5 Value objects absent** — money and time cross the boundary as bare primitives, so unit and provenance live in names and comments.

## 3. Findings in detail

### `VER-01` — A refunded order is invisible to every commerce capability
- **Symptom:** after a refund is confirmed, `commerce.orders.get` returns "Order not found", the order is absent from `commerce.orders.search`, and cancel/fulfil/refund refuse it. The admin table is that search ([`orders-admin-api.ts:87-95`](../../../packages/extensions/src/commerce/orders-admin-api.ts:87)), so the order leaves the only order list.
- **Evidence:** the vertical defines its own state set — [`capabilities.ts:615`](../../../packages/verticals/src/commerce/capabilities.ts:615) `const orderStates = ["paid", "cancelled", "fulfilled"] as const;` — and uses it as the search filter ([`:618`](../../../packages/verticals/src/commerce/capabilities.ts:618), [`:949`](../../../packages/verticals/src/commerce/capabilities.ts:949)) *and* as the definition of "is an order" ([`:743`](../../../packages/verticals/src/commerce/capabilities.ts:743)).
  The machine declares 9 states including `refund_pending` and `refunded` ([`cart.json:33-42`](../../../packages/extensions/src/commerce/machines/cart.json:33)). Count: **3 of 9 states readable; 2 of the 3 unreadable ones are the refund path.**
  The admin type offers `refunded`/`refund_pending` ([`orders-admin-api.ts:1-6`](../../../packages/extensions/src/commerce/orders-admin-api.ts:1)) — values the server's `z.enum(orderStates)` rejects. Symptom already recorded at [`07-commerce-scale.md:48`](../../../docs/2026-11-25/eval/07-commerce-scale.md:48); this document names the mechanism.
- **Root cause:** LRC-1 — the definition lives in another package, so the vertical hardcodes a subset and the subset silently becomes the visibility rule.
- **Impact now:** no detail, no evidence trail, no fulfilment view for refunded orders; the refund capability refuses to act on its own output state.
- **Impact at 10×:** every future state (partial refund, disputed, returned) is invisible by default, silently.
- **Fix:** move the definition into the vertical as data; derive `ORDER_STATES` and a per-state `readable` flag from it. Invariant: *a state added to the machine is reachable by reads with no second edit.* Delete `orderStates` and the duplicated enum in `orders-admin-api.ts` (type inferred from the shared schema).
- **OSS precedent:** XState — the machine object is the single authority for `states`/`final`; consumers read `machine.states` rather than restating it.
- **Effort / risk:** M / med (seeding and eval read the JSON path). **Depends on:** VER-03. **Do not:** add `"refunded"` to the literal — that fixes one state and reproduces the bug for the next.

### `VER-02` — The refund command moves money before it commits the decision
- **Symptom:** a refund with a stale `expectedRevision` calls the provider, then fails the transition with 409. The order stays `paid`, the money has left, and the confirming event is rejected because `REFUND_CONFIRMED` is only declared from `refund_pending` ([`cart.json:33-37`](../../../packages/extensions/src/commerce/machines/cart.json:33)).
- **Evidence:** provider call at [`capabilities.ts:1091-1103`](../../../packages/verticals/src/commerce/capabilities.ts:1091), state change at [`:1105-1119`](../../../packages/verticals/src/commerce/capabilities.ts:1105). The idempotency key uses a **mutable** revision — [`:1098`](../../../packages/verticals/src/commerce/capabilities.ts:1098) `` `commerce-refund:${instance.id}:${instance.revision ?? 1}` `` — so a retry after any transition is a *new* refund. Checkout, one function away, does it the right way round: reserve to `checkout_pending` at [`capabilities.ts:879-896`](../../../packages/verticals/src/commerce/capabilities.ts:879) before `createSession` at [`:910`](../../../packages/verticals/src/commerce/capabilities.ts:910). The asymmetry proves there is no shared rule.
- **Root cause:** LRC-2 — nothing models "irreversible external effect", so one of the two handlers got the order wrong.
- **Impact now:** money moved, no state change, no compensation; repair is manual. Recorded before at [`07-commerce-scale.md:44`](../../../docs/2026-11-25/eval/07-commerce-scale.md:44).
- **Impact at 10×:** a 409 from a concurrent operator edit becomes a money-loss incident; the revision-derived key makes double refunds compound.
- **Fix:** commit intent first (`refund_pending` with a `refundIntentId` minted once and stored), derive the provider key from the intent, call, then record the reference. Invariant: *no provider call is reachable unless a committed row names the operation and its idempotency key.* Apply the same shape to checkout.
- **OSS precedent:** Medusa v2 workflows with explicit compensation steps instead of inline provider calls; Stripe's own "create the record with the key, then call, then record" guidance.
- **Effort / risk:** M / high (refund path + machine states). **Depends on:** VER-01. **Do not:** retry the transition after the call, or swallow the conflict.

### `VER-03` — The delete test fails: commerce is hard-coded in six core files
- **Symptom:** deleting `packages/verticals` is cheap (4 files import it); deleting the *vertical* is not. The core still knows the cart: a public HTTP lane, a provider-event recovery, a workflow enum, a filesystem path, an env-driven backend, an evidence permission map.
- **Evidence (each read; non-test, non-comment):**
  1. [`instances.ts:25`](../../../packages/server/src/domains/machines/routes/instances.ts:25) `const CART_MACHINE = "cart";`, `:27` `CLIENT_CART_EVENTS = new Set(["addToCart", "clear"])`, `:28` `SERVER_CONTEXT_FIELDS = new Set(["ownerUserId", "guest"])`, and the `/cart/start` lane at `:72`.
  2. [`provider-event-worker.ts:105-107`](../../../packages/server/src/domains/integrations/provider-event-worker.ts:105) — `machineName !== "cart" || currentState !== "paid" || context.paymentRef !== paymentRef`.
  3. [`bootstrap.ts:326-334`](../../../packages/server/src/bootstrap.ts:326) — six commerce record/subject types mapped to `COMMERCE_ORDERS_VIEW` inside the *evidence* domain's options.
  4. [`extension-dispatcher.ts:53-57`](../../../packages/server/src/domains/integrations/extension-dispatcher.ts:53) — `COMMERCE_BACKEND_URL` → `{ extension: "commerce", events: ["stripe/checkout.session.completed"] }`.
  5. [`workflows/document.ts:145`](../../../packages/server/src/domains/workflows/document.ts:145) — `z.enum(["audience", "cart", "order", "contact"])`: a generic workflow language naming commerce nouns.
  6. [`eval/job.ts:51-53`](../../../packages/server/src/domains/eval/job.ts:51) — the server hardcodes `../../../../../extensions/src/commerce/machines`.
  7. `packages/auth` — two permissions ([`permissions.ts:31-33`](../../../packages/auth/src/permissions.ts:31)) and two roles ([`capabilities.ts:68`](../../../packages/auth/src/capabilities.ts:68)).

  Count: **6 server files + 2 auth files.** Items 1–2 were filed HIGH on 2026-10-10 ([`03-PACKAGE-CONFORMANCE.md:81-82`](../../../docs/2026-10-10/architecture-audit/03-PACKAGE-CONFORMANCE.md:81)) and re-verified "STILL" on 2026-10-15 ([`ARCHITECTURE-AUDIT-RECONCILIATION.md:110-112`](../../../docs/2026-10-15/ARCHITECTURE-AUDIT-RECONCILIATION.md:110)).
- **Root cause:** LRC-3 — the extension point is "call this factory from bootstrap", so each capability lands as hand-written code in whichever core domain is nearest.
- **Impact now:** vertical #2 cannot reuse the public lane or provider recovery without copying them; the core is edited per vertical — the debt [`VERTICALS-PLAYBOOK.md:102`](../../../docs/2026-11-21/VERTICALS-PLAYBOOK.md:102) says should trend to zero.
- **Impact at 10×:** N verticals × 6 core edits, on the code path that carries the only anonymous public route family (the security-critical one).
- **Fix:** make the vertical a declaration the core consumes: `publicRoutes` (path prefix + machine + allowed client events + protected context fields) consumed by `createMachineRoutes`; `providerRecovery` declared per vertical; `evidenceTypes: [{recordType, subjectType, permission}]` merged into `createEvidenceDomain`; workflow fact sources merged from a list. Invariant: *`git grep -iE '"(cart|commerce)|CART_MACHINE|COMMERCE_'` over `packages/server/src` hits only the manifest list.*
- **OSS precedent:** Odoo's `__manifest__.py` declares `data`/`depends`/assets and the platform loads them; Frappe/ERPNext `hooks.py` does the same for document events and scheduler entries.
- **Effort / risk:** L / med. **Depends on:** VER-04. **Do not:** move `instances.ts` into the vertical — the route needs the auth middleware and publishable-key grant, which are core. **Not verified:** that the cart lane survives `requirePublicActor` unchanged after becoming declarative (needs a runtime test).

### `VER-04` — There is no vertical contract: an object literal spliced in at six points
- **Symptom:** adding a capability means editing two hand-maintained lists joined by string literals; adding a vertical means six independent edits in `bootstrap.ts`, each in a different subsystem's constructor.
- **Evidence:** `createCommerceContribution` returns a bare object literal of 8 descriptors ([`capabilities.ts:243-311`](../../../packages/verticals/src/commerce/capabilities.ts:243)) with **no exported type**. The handlers are a second list keyed by the same strings and joined by non-null assertions — [`capabilities.ts:245`](../../../packages/verticals/src/commerce/capabilities.ts:245) plus 7 more (`:251,257,263,269,275,281,295`), 8 sites of `handlers["commerce.x"]!`. Rename one key and the descriptor ships `handler: undefined`; `Record<string, CapabilityRegistration>` accepts any key, so nothing complains ([`registry.ts:47-49`](../../../packages/server/src/domains/capabilities/registry.ts:47)).
  Bootstrap wires the vertical at six places — activity types `:310`, projector `:311`, evidence map `:326-339`, guards `:345`, provider mappings `:402`, capabilities `:406`, registry `:906` ([`bootstrap.ts:310`](../../../packages/server/src/bootstrap.ts:310)).
  Policy data repeats per descriptor: `extension: "commerce"` ×8 (`:248,254,260,266,272,278,285,300`) where a manifest states it once; and the cart-ownership rule exists twice — `authorizeCheckout` ([`:232-241`](../../../packages/verticals/src/commerce/capabilities.ts:232)) and inside the handler ([`:844-849`](../../../packages/verticals/src/commerce/capabilities.ts:844)). The other registration style already exists: `registry.register(name, definition)` ([`forms/capabilities.ts:55-65`](../../../packages/server/src/domains/forms/capabilities.ts:55)).
- **Root cause:** LRC-3 — `DECISION-GENERIC-CAPABILITY-RUNTIME.md:50` says the registry "receives handlers from vertical modules"; only forms honours it, because the only contract is a loose record argument.
- **Impact now:** nothing answers "what does commerce contribute?"; a capability with no handler can ship; policy is duplicated.
- **Impact at 10×:** 8 × N hand-joined keys; every new vertical re-derives the wiring order from bootstrap.
- **Fix:** `VerticalManifest` — one exported object per vertical `{ id, capabilities, guards, machines, activityTypes, providerMappings, evidenceTypes, publicRoutes, permissions }`; `createCapabilityRegistry(verticals: VerticalManifest[])` iterates and throws on duplicate names; `createCommerceContribution` returns a manifest. Invariant: a vertical is *one value* every consumer reads.
- **OSS precedent:** Medusa v2 modules (one module definition, cross-module work through workflows); Vendure's `VendurePlugin` metadata object declaring providers/entities/API extensions in one place.
- **Effort / risk:** M-L / med. **Depends on:** VER-03. **Do not:** ship a manifest that only wraps the capability map — machines, guards, routes and evidence types are the point.

### `VER-05` — The provider-event contract is a structural copy, and the registries overwrite silently
- **Symptom:** the vertical's mapping type and the server's can drift in either direction with no compile error; two verticals claiming the same provider event overwrite each other with no warning.
- **Evidence:** the vertical says so itself — [`capabilities.ts:329-334`](../../../packages/verticals/src/commerce/capabilities.ts:329) "Deliberately not imported from `@noname/server` … structurally compatible with … `ProviderEventMapping`" — and re-declares the type at [`capabilities.ts:341-345`](../../../packages/verticals/src/commerce/capabilities.ts:341) against the real one at [`provider-events.ts:35-49`](../../../packages/server/src/domains/integrations/provider-events.ts:35). Same choice for guards: inline `{instance: {context}; params: Record<string, unknown>}` ([`capabilities.ts:682-688`](../../../packages/verticals/src/commerce/capabilities.ts:682)) versus `(ctx: GuardContext) => GuardResult` ([`ports.ts:146-152`](../../../packages/server/src/domains/machines/ports.ts:146)). The receiving registries are plain maps: `registry.set(...)` ([`provider-events.ts:82-86`](../../../packages/server/src/domains/integrations/provider-events.ts:82)) and `guards.set(name, guard)` ([`engine.ts:17-21`](../../../packages/server/src/domains/machines/engine.ts:17)) — last write wins, no owner, no diagnostic.
- **Root cause:** LRC-4 — the port is declared by the consumer, so the vertical cannot import it without a server dependency; the workaround trades a dependency for silent drift.
- **Impact now:** a new required field on `NormalizedProviderEvent` breaks verticals at runtime, not at typecheck; guard-name collision is already possible.
- **Impact at 10×:** the guard map is process-global; N verticals with generic names (`payment.matches`) collide, and the failure mode is a silently disabled payment guard.
- **Fix:** move the ports *down* into `@noname/contracts` (already home to cross-boundary shapes, [`contracts/src/index.ts:1-15`](../../../packages/contracts/src/index.ts:1)); both sides import them. Registries throw on duplicate key and record the registering vertical id. Invariant: one declaration per port, duplicate registration is a boot error.
- **OSS precedent:** Django's app registry raises `AlreadyRegistered` for a duplicate model — a boot error, not a silent winner.
- **Effort / risk:** S-M / low (types move only). **Depends on:** VER-04 (owner field). **Do not:** add a "shape test" comparing the two types — that is a test that the duplication is duplicated.

### `VER-06` — Three checkout-snapshot validators and three machine-DTO copies, already divergent
- **Symptom:** one persisted object is validated three ways with three different rules, and one port's return type erases itself.
- **Evidence:** `readOrderSnapshot` requires `schemaVersion === 1` ([`capabilities.ts:561-587`](../../../packages/verticals/src/commerce/capabilities.ts:561)); `orderSnapshot` does not and makes `capturedAt` optional ([`:656-678`](../../../packages/verticals/src/commerce/capabilities.ts:656)); `readSnapshot` checks neither and defaults the exponent at the call site ([`order-projection.ts:257-282`](../../../packages/verticals/src/commerce/order-projection.ts:257), [`:108`](../../../packages/verticals/src/commerce/order-projection.ts:108)).
  Same for the instance: `MachineInstance` is an 8-field subset of `MachineInstanceDTO` ([`capabilities.ts:16-24`](../../../packages/verticals/src/commerce/capabilities.ts:16) vs [`ports.ts:27-39`](../../../packages/server/src/domains/machines/ports.ts:27), 10 fields, no `orgId`); `MachineSearchQuery` copies `MachineInstanceSearch` field for field ([`capabilities.ts:26-41`](../../../packages/verticals/src/commerce/capabilities.ts:26)); `CommerceTransitionComplete.instance` is a third partial copy ([`order-projection.ts:53-67`](../../../packages/verticals/src/commerce/order-projection.ts:53)).
  Count: **3 validators of one shape, 3 copies of one DTO.** The port also erases its result: `Promise<MachineInstance | unknown>` ([`capabilities.ts:51`](../../../packages/verticals/src/commerce/capabilities.ts:51)) is `unknown`, forcing hand-narrowing at [`:820-822`](../../../packages/verticals/src/commerce/capabilities.ts:820).
- **Root cause:** LRC-4 — no value object and no shared DTO, so each reader re-derives validity and each writer re-derives the port.
- **Impact now:** the three rules disagree today, so `detailCompleteness` depends on which path looked.
- **Impact at 10×:** the snapshot is the financial record; divergent validators mean the list, the detail and the projection interpret an added field differently.
- **Fix:** one `checkout-snapshot.ts` exporting a zod schema, the parser and the inferred type; all three call sites import it (delete the copies). `OrderSummary` becomes a contract in `@noname/contracts`, consumed by `extensions/orders-admin-api.ts` instead of its hand-written twin ([`orders-admin-api.ts:20-35`](../../../packages/extensions/src/commerce/orders-admin-api.ts:20)). Port returns `Promise<MachineInstanceDTO>`; `unknown` is deleted.
- **OSS precedent:** Medusa v2 publishes module DTOs once and both the API layer and integrations consume them.
- **Effort / risk:** S-M / low. **Depends on:** VER-05. **Do not:** add a fourth validator with `.passthrough()`.

### `VER-07` — Money is two bare scalars, and one minor amount is written twice under two names
- **Symptom:** a payment record carries `amount` and `amountMinor` with the same minor-unit value; a reader that trusts the name `amount` is off by 100×. `fromMinorUnits` is dead. A catalog price's unit is a convention.
- **Evidence:** [`order-projection.ts:158`](../../../packages/verticals/src/commerce/order-projection.ts:158) `amount: transition.params.amount ?? amountMinor,` beside `amountMinor` on `:159` — one of the two names lies.
  The price is converted from a float with `Number(product.price)` ([`capabilities.ts:524`](../../../packages/verticals/src/commerce/capabilities.ts:524)), so `"12.50"`, `12.5` and `12.499` enter the same path (the last throws at checkout, not at save, [`money.ts:28-39`](../../../packages/verticals/src/commerce/money.ts:28)).
  `currency` is a bare `string` in every port, record and schema here — `git grep -c currency` → `capabilities.ts:46`, `money.ts:14`, `order-projection.ts:6` (66 lines) — and each reader re-normalises it ([`money.ts:17`](../../../packages/verticals/src/commerce/money.ts:17), called from checkout, search, the guard, refund and both snapshot builders).
  `fromMinorUnits` ([`money.ts:41-49`](../../../packages/verticals/src/commerce/money.ts:41)) has no production caller: `git grep -n fromMinorUnits -- packages` → 3 hits, 2 in its own test.
- **Root cause:** LRC-5 — no `Money` value object, so the unit lives in the field name.
- **Impact now:** latent 100× misreading for the next consumer of the evidence record; the dead helper invites a major-unit assumption. Static-only: no current reader uses `amount`.
- **Impact at 10×:** vertical #2 reuses the evidence record shape and inherits the ambiguity; multi-currency arrives as a per-call argument, which is how currency bugs are made.
- **Fix:** `Money = { amountMinor: number; currency: CurrencyCode; exponent: number }` in `@noname/contracts`, parsed at every boundary; the evidence record carries one `price: Money`. Catalog price becomes `{ amount: string; currency }`, parsed by the same function. Delete or internalise `fromMinorUnits`.
- **OSS precedent:** `moneyphp/money` and JSR-354 `MonetaryAmount` — amount-in-minor-units + currency as one immutable value; no bare number crosses a boundary.
- **Effort / risk:** M / med (touches catalogue data). **Depends on:** VER-06. **Do not:** rename `amount` to `amountMajor` — the pair still exists.

### `VER-08` — Event time is the time the webhook was processed
- **Symptom:** `paidAt` is stamped with `new Date()` during normalization, and the projection *prefers* that stamp over the persisted transition timestamp, so a replayed webhook produces an order dated at processing time.
- **Evidence:** [`capabilities.ts:387`](../../../packages/verticals/src/commerce/capabilities.ts:387) `paidAt: normalizedEvent === "PAYMENT_SUCCEEDED" ? new Date().toISOString() : undefined,` and the same for `refundedAt` at `:459`; the projection prefers it — [`order-projection.ts:104`](../../../packages/verticals/src/commerce/order-projection.ts:104) `const occurredAt = readDate(context.paidAt) ?? transition.instance.updatedAt;` — and that value is what the orders UI shows as the order date ([`capabilities.ts:774`](../../../packages/verticals/src/commerce/capabilities.ts:774)). The fabrication is non-deterministic, so a mapping test can only assert "a string".
- **Root cause:** LRC-5 — time as a bare primitive produced at the point of use; no injected clock, no provider timestamp carried through.
- **Impact now:** `occurredAt` is queue time, not payment time; backfills and retries rewrite business history. Static-only.
- **Impact at 10×:** any reconciliation of "when did we get paid" is off by queue latency; after an outage a whole batch collapses to one timestamp.
- **Fix:** carry the provider event time (`payload.created` for Stripe) on `NormalizedProviderEvent`, inject a `Clock` for the fallback, and let the projection prefer the machine's persisted `updatedAt` over any context stamp. Invariant: no normalizer calls `new Date()`; `occurredAt` is reproducible from the stored event.
- **OSS precedent:** `java.time.Clock` as the injected-time seam; Temporal requires workflow time from the runtime for the same determinism reason.
- **Effort / risk:** S / low. **Depends on:** VER-05. **Do not:** delete `paidAt` and leave the fallback implicit — make it explicit and tested.

### `VER-09` — The tests prove the doubles; the machine is never loaded
- **Symptom:** 7 test files, 1,360 lines, and the order lifecycle is never exercised. The flow test re-implements the state machine inside its fake `transition` and then asserts the fake.
- **Evidence:** [`checkout-flow.test.ts:29-36`](../../../packages/verticals/src/commerce/checkout-flow.test.ts:29) maps events to states by hand (`event === "checkout_reserving" ? "checkout_pending" : …`) and asserts `expect(state).toBe("paid")` on its own variable; because the fake transitions, the payment guard never runs. Uncovered by grep: both inventory capabilities and `seedDemoOrderEvidence` (`git grep -n "inventory\.reserve|inventory\.release|seedDemoOrderEvidence" -- packages/verticals` → 6 hits, all definitions). Coverage excludes the package entirely ([`vitest.config.ts:18`](../../../vitest.config.ts:18) `include: ["./packages/server/src/**/*.ts"]`).
- **Root cause:** LRC-1 — the package cannot test its own lifecycle because the definition is not its input.
- **Impact now:** a regression in the state set (VER-01) cannot fail a test here; only the seeding package's JSON assertion notices ([`cart-definition.test.ts:89-126`](../../../packages/seeding/src/profiles/commerce/cart-definition.test.ts:89)), and that pins the JSON, not behaviour.
- **Impact at 10×:** every vertical ships tests that assert its mocks; the suite grows without covering domains.
- **Fix:** with the definition in-package (VER-01), a table-driven test drives the real machine through every state and event with the real guards, and asserts the capability surface agrees per state. Add `packages/verticals/src/**` to `coverage.include`. Invariant: *the state list under test is the shipped one.*
- **OSS precedent:** `@xstate/test` generates cases from the machine definition — only possible when the definition is the input.
- **Effort / risk:** S-M / low. **Depends on:** VER-01. **Do not:** copy `cart.json` into fixtures — that is a fourth copy of the state list.

## 4. What is already right (protect it)

- **One capability contract, actually one** — declared here, re-exported by the server with a comment naming the old duplicate ([`registry.ts:3-10`](../../../packages/server/src/domains/capabilities/registry.ts:3)), pinned by [`types.test.ts:9-42`](../../../packages/verticals/src/commerce/types.test.ts:9). No third copy while fixing VER-05.
- **No dependency on `@noname/server`** — true today ([`package.json:15-18`](../../../packages/verticals/package.json:15)); the 2026-10-15 audit recorded it PARTIAL ([`ARCHITECTURE-AUDIT-RECONCILIATION.md:109`](../../../docs/2026-10-15/ARCHITECTURE-AUDIT-RECONCILIATION.md:109)), so it was fixed. Pin it (§5).
- **Reserve-then-call in checkout** ([`capabilities.ts:879-921`](../../../packages/verticals/src/commerce/capabilities.ts:879)) — the pattern VER-02 needs already exists one function away.
- **The payment guard is pure and fails closed** on malformed snapshot and amount/currency mismatch ([`capabilities.ts:682-734`](../../../packages/verticals/src/commerce/capabilities.ts:682)): no I/O, same inputs → same result. Keep it pure when it becomes testable.
- **Idempotency derived from persisted identity, not delivery** — [`order-projection.ts:76-78`](../../../packages/verticals/src/commerce/order-projection.ts:76), stable activity id at [`activity-projection.ts:58-65`](../../../packages/verticals/src/commerce/activity-projection.ts:58), tested at [`activity-projection.test.ts:84-112`](../../../packages/verticals/src/commerce/activity-projection.test.ts:84).
- **Refund fails closed with no provider reference** ([`capabilities.ts:1061-1067`](../../../packages/verticals/src/commerce/capabilities.ts:1061)) with a comment naming the stuck state it avoids. Keep that reasoning through the VER-02 reorder.
- **Projectors take ports, not adapters** ([`order-projection.ts:1-51`](../../../packages/verticals/src/commerce/order-projection.ts:1), [`activity-types.ts:36-44`](../../../packages/verticals/src/commerce/activity-types.ts:36)) — testable with a three-method fake, and tested that way.

## 5. Enforcement (make it stay fixed)

1. **State-visibility contract test** — `packages/verticals/src/commerce/machine-contract.test.ts`: load the in-package definition; for every state, build an instance and assert `orders.get` returns it and `orders.search` includes it. Fails today for `refund_pending`/`refunded`; fails forever when a state is added without a visibility decision. One test covers VER-01 and VER-09.
2. **No commerce identifiers in the core** — a repo check wired into `pnpm verify`: a script (`scripts/check-no-vertical-in-core.ts`) or `rg -n -g '!*.test.ts' 'CART_MACHINE|COMMERCE_|"cart"|"commerce"' packages/server/src` must match nothing outside an allowlist of `bootstrap.ts`. Enforces VER-03.
3. **Package-edge test** — `packages/verticals/src/package-boundary.test.ts`: `dependencies` has no `@noname/server`, and no `src/` file imports it. Keeps the already-correct state correct.
4. **Capability bijection test** — `Object.keys(createCommerceContribution(deps))` equals `Object.keys(createCommerceCapabilities(deps))` and every value has a `handler` function. Kills the 8 `handlers["…"]!` joins (VER-04) and every vertical's future version of them.
5. **Registry duplicate test** — register two mappings for one `integrationId/eventType` (and two guards for one name) and assert a throw. Turns VER-05's silent overwrite into a boot error.
6. **Coverage floor** — add `./packages/verticals/src/**/*.ts` to [`vitest.config.ts:18`](../../../vitest.config.ts:18) so an untested capability fails CI.

## 6. Not verified

- **Nothing was executed.** No `pnpm test`, `pnpm typecheck`, no running stack; every claim is a static read at HEAD `5e7e950`, and counts are `git grep` / `Select-String` on that tree.
- **VER-01's runtime behaviour** is read from code order, not observed; it is recorded as [VERIFIED] against a running stack at [`07-commerce-scale.md:48`](../../../docs/2026-11-25/eval/07-commerce-scale.md:48) and I did not re-run it. One-step check: seed an order, refund it, `GET /api/capabilities/commerce.orders.get`.
- **VER-02's race** was not reproduced. Whether money moves depends on the provider accepting the refund (Stripe does). One-step check: two concurrent refunds with one `expectedRevision` against real Postgres.
- **Whether the admin UI renders a `refunded` filter** — only the type ([`orders-admin-api.ts:1-6`](../../../packages/extensions/src/commerce/orders-admin-api.ts:1)) was read; `orders-admin.tsx` belongs to `PKG-extensions.md`.
- **Provider payload assumptions** (`payment_status`, `client_reference_id`, `refund.updated.status`) come from the code's own fixtures, not provider documentation or traffic.
- **`packages/extensions/src/commerce`** (11 files) was read only where it is the other half of a verticals claim.
- **Prior-audit context cited, not adopted:** the 200-product checkout wall and the cart repeat-purchase dead-end ([`07-commerce-scale.md:52,64`](../../../docs/2026-11-25/eval/07-commerce-scale.md:52)) are not re-verified here.
