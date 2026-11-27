# Edge service review — login branding, editor lane, and `getSchema` structure

**Date:** 2026-11-26
**Scope:** `packages/server/src/domains/edge/service.ts` (and the login-branding contract it shares with `packages/client`)
**Type:** Review + fix batch. No behavior change for visitors; two documented decisions on the editor lane.

---

## 1. What was reviewed

`EdgeService.getSchema` resolves a route to a layout spec and returns it to the renderer. The tracked
surface is small: ~260 lines in one method, one pure overlay helper (`applyLoginBranding`), and a client
twin of that helper.

Verdict on the design: **the login-branding approach is right** — one shared product spec, tenant branding
injected as data before the response, never fetched after render. The problems are around it, not in it.

---

## 2. Findings

| ID | Severity | Location | Finding |
|---|---|---|---|
| E1 | low (trust) | `service.ts` `applyLoginBranding` docstring | Doc says "cloned only when a value actually changes"; the code clones whenever an `AuthLayout`/`LoginForm` exists. |
| E2 | medium (drift) | `service.ts` + `packages/client/src/admin/login-branding.ts` | Two implementations of "which login elements carry branding". Already divergent (empty value: skip vs clear; title: conditional vs defaulted). Client copy is unreferenced by any caller. |
| E3 | medium (silent) | `service.ts` branding block | Server hard-codes `AuthLayout` / `LoginForm` / `views.login.*`. A reshaped login spec makes branding a silent no-op — no error, no log. |
| E4 | **high** (data) | `service.ts` order of operations | Branding is applied *before* the `options.edit` early return, so the visual editor receives the branded spec. If the editor saves what it loaded, tenant branding is persisted into the layout document and overlaid again on the next read. |
| E5 | low (policy) | `service.ts` | Missing page layout → `layout: null` (soft); missing editor shell → `NotFoundError` (hard). Two policies for the same failure in one request path, undocumented. |
| E6 | low (shape) | `service.ts` | `tenantSettings.get` called up to 3× per request. Safe only because the service caches + single-flights. |
| E7 | low (test) | `surfaceFor` | `process.env.PLATFORM_ORG_ID` read on every request; the service cannot be tested without env mutation. |
| E8 | low (ops) | `service.ts` | One `console.info` per dropped block inside the request path; the no-access guard is an unnamed inline condition. |
| E9 | medium (shape) | `service.ts` `getSchema` | ~260-line procedure, a dozen mutable locals, invariants documented only in prose ("the editor branch returned above and is deliberately exempt"), and two hand-written response literals that already drifted once (`previewMode`). |

---

## 3. Fixes

Order is deliberate: smallest blast radius first, each step verified before the next.

### E2 + E1 + E3 — one branding contract, one implementation

New module `packages/documents/src/login-branding.ts` (cross-runtime pure helpers for client + server,
per `packages/documents/README.md`):

- `overlayLoginBranding(spec, patch) → { spec, matched, applied }`
- `readLoginBranding(spec) → LoginBrandingPatch`
- `LOGIN_AUTH_TYPE` / `LOGIN_FORM_TYPE` — the only place that knows the element types.

Contract, stated in the module: **absent key leaves the spec value, `null` clears it, a string sets it.**
The spec is cloned **only when at least one value actually changes** (E1), and the result reports
`matched` (did the spec contain the login elements?) separately from `applied` (did anything change).

Server: replaces its local implementation with a thin `settings → patch` adapter. Client: delegates to the
same overlay instead of keeping a second rule; its existing value policy (empty input clears) is preserved
by mapping to `null`, which is now an explicit, documented choice rather than an accident.

E3 signal: the service logs `login.branding.skipped` with the org + template when the login template
resolved a spec that has no branding elements.

### E4 — branding is a visitor overlay, not authored content

Branding now applies **only on the visitor lane**. The editor lane gets the document as stored, so the
visual editor cannot save derived branding back into the layout document. Documented at the call site and
pinned by a test. Trade-off (accepted): the login page in `?edit=true` shows the stored spec, not the
tenant overlay — the overlay is storefront runtime, authoring is not.

### E5 — the two policies are now stated, not just implemented

Kept both, because they are different objects: a missing **page** layout renders an empty shell (the
storefront must stay up), a missing **editor shell** 404s (the shell *is* the editor). Both are now
documented at the branch and pinned by tests, so a future change has to be deliberate.

### E6 — settings read once per request

Lazy per-request memo: the first consumer awaits the settings, later consumers reuse the promise.

### E7 — platform org resolved at construction

`PLATFORM_ORG_ID` is read once when the service is created; `surfaceFor` becomes a closure over that value.

### E8 — one log event per request; named guard

All dropped blocks are reported in a single `schema.blocks.dropped` event. The no-access condition becomes
`nothingVisibleAfterProjection(before, after)`, with the `before > 0` guard explained in place.

### E9 — `getSchema` becomes named phases

The method body is split into phases with explicit inputs/outputs:

`resolveRequest` → `resolveVariant` → `loadSpecs` → `applyContent` → `applyBranding` →
`projectVisibility` → `buildResponse`

with one response builder shared by the editor and visitor lanes. Behavior is preserved line-for-line;
the win is that ordering guarantees (e.g. "editor returns before projection") are now structural instead
of a comment.

---

## 4. Verification log

Each step was applied alone and verified before the next one started.

| Step | Command | Result |
|---|---|---|
| baseline | `npx vitest run packages/server/src/domains/edge` | 32 passed |
| baseline | `npx vitest run packages/client/src/admin/login-branding.test.ts` | 2 passed |
| E7 + E6 | `tsc --noEmit` (server) + edge suite | clean / 32 passed |
| E8 | (same) | clean / 32 passed |
| E1 + E2 + E3 + E4 | documents + client branding tests + edge suite | 40 passed (6 new in `@noname/documents`) |
| E9 (route phase) | server `tsc` + edge suite | clean / 33 passed |
| E9 (variant phase) | server `tsc` + edge suite | clean / 33 passed |
| E9 (visibility + builder) | server `tsc` + 8 suites | clean / 41 passed |
| E5 + E4 tests | edge suite | 38 passed (5 new in `lane-policy.test.ts`) |
| lint | `biome check` on the six changed/added files | clean |
| typecheck | `tsc --noEmit` in `contracts`, `documents`, `server`, `client` | clean (4/4) |
| shape parity | call-count diff of `getSchema` before/after the phase split | `layout.resolve` 8/8, audience calls 1/1, `filterSpecForPermissions` 3/3, `analytics` 2/2 — only the intended deltas (`console.info` 1→2, one response builder) |
| **full suite** | `npx vitest run` (whole repo) | **300 files / 1640 tests passed, 13 skipped, 0 failed** (exit 0) |
| client/runtime | `applyLoginBranding` / `extractLoginBranding` have no callers outside their own test | the delegation cannot change a rendered page |

### What the new tests pin

| Test file | Locks down |
|---|---|
| `packages/documents/src/login-branding.test.ts` | the patch contract (absent / `null` / string), clone-only-when-changed, `matched` vs `applied`, read ∘ overlay round trip |
| `packages/server/src/domains/edge/lane-policy.test.ts` | branding never on the editor lane, `login.branding.skipped` signal, empty page on missing layout, 404 on missing editor shell |
| `packages/server/src/domains/edge/branding.test.ts` | unchanged: visitor overlay still overlays, defaults survive when nothing is set |
| `packages/client/src/admin/login-branding.test.ts` | unchanged: the admin overlay still merges view chrome without dropping field labels |

---

## 5. Follow-ups (not changed here)

1. **`packages/documents/src/forms.ts` fails `biome check`** with three long-line formatting errors
   (lines ~393, ~442, ~469). Pre-existing, unrelated to this change, left untouched.
2. **A concurrent session was editing this checkout** during the review (it moved the edge wire types to
   `@noname/contracts` and rewired the client loader). Commit `f27083c` swept the in-progress `service.ts`
   edit into its own contracts commit, leaving `HEAD` importing `overlayLoginBranding` from a module that
   was not yet committed — a broken build for anyone checking out `HEAD` clean. Repaired by `e13b917`,
   which commits the `@noname/documents` module, the client delegation and the new tests together. Working
   tree and `HEAD` now agree for every code file.
3. **`strippedActions` / `removedNav` from `filterSpecForPermissions` are still dropped on the floor.** They
   are returned by the projection and never logged or returned, unlike `dropped`. If the RFC wanted that
   telemetry (decision 18), this response is the place to add it.

