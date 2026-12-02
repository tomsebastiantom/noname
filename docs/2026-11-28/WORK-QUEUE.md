# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **116** |
| remaining rows | 74 |
| of those: work items | **74** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-ID-02`** — Decided — Option (a): org-prefix the Keto tuple object ids.** Tuple object ids become `${orgId}:${slug}` and the Keto adapter normalises them, matching what the Zanzibar-style projects do (SpiceDB's own maintainers answer tenant isolation with "prepend the tenant name to your object IDs"; OpenFGA's guidance is one store with tenant-scoped ids). Per-tenant namespaces were rejected: Keto namespaces are static config, so organisa
- [ ] **W-002 · `SRV-C-03`** — Decided — Transactional outbox, all 45 publishing sites in one round (big bang).** An outbox row is written in the same transaction as the state change and relayed afterwards; every publisher migrates in the same round. This is not a new pattern for us: `machines/transition-relay.ts` already is the relay half of an outbox (row in the same transaction, publish after commit, retry unpublished), and `comms_scheduled` and the work
- [ ] **W-003 · `CLI-09`** — Decided — Adopt `@noname/contracts` across all 203 client call sites in one round (big bang).** One consistent boundary in a single reviewed change, accepting a large diff. The round must land the whole boundary — request/response types, the fetch wrappers typed against them, and the cast/literal ratchet moved down at the same time — because a half-migrated boundary is worse than either end state. Verified live in the browser 
- [ ] **W-004 · `SRV-EX-06`** — Verified 2026-11-29: retry is a hand-rolled loop with no delay/jitter, and BullMQ retry literals remain; no shared RetryPolicy.
- [ ] **W-005 · `SRV-DO-04`** — immutability is still convention-only — no DB roles/GRANTs restrict UPDATE/DELETE on evidence tables (deployment work, decision section 30). **Runbook ready 2026-12-01:** `docs/2026-11-28/OPS-EVIDENCE-IMMUTABILITY.md` carries the role split, the exact SQL, verification queries, rollback and a no-downtime cutover order. Why it cannot be a migration: the `migrate` Job uses the same credentials as the app, and a Postgres table ow
- [ ] **W-006 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-007 · `SRV-C-01`** — Verified 2026-11-29: `bootstrap.ts` is 1007 lines and mounts 30 route groups; the root still owns domain wiring and invariants (god module).
- [ ] **W-008 · `SRV-C-02`** — three `eventBus.subscribe` sites in bootstrap plus a separate SSE hub — event ownership is still split across the composition root.
- [ ] **W-009 · `SRV-C-04`** — cross-domain *table* imports remain (4 auth/scope files plus the tenant-registry adapter importing the documents schema); adapter imports fell 6→1.
- [ ] **W-010 · `SRV-C-05`** — the 113 raw throws themselves (converting them is a domain-by-domain sweep) and the 160 silent catch blocks, which need failure counters at the site that knows what failed.
- [ ] **W-011 · `SRV-C-06`** — Verified 2026-11-29: 44 module-scope `let` declarations in server src (up from 14); static global state has grown.
- [ ] **W-012 · `SRV-C-08`** — **Decided 2026-12-01 (owner): extract, staged and interleaved; stage 1 landed.** stages 2–4 — `kernel/http` (`respond`, `parsed-response`, `request-context`, `request-id`, `pagination`) and `kernel/errors` (~139 importers for `domain-error`), then `kernel/auth` guards and `kernel/documents` ports one at a time, then `kernel/run` once §53 lands and `kernel/runtime` after the rounds that touch it.
- [ ] **W-013 · `SRV-C-11`** — `reportsExportHandler` is still a module-level slot read behind a runtime throw (loud, but static state).
- [ ] **W-014 · `SRV-CM-03`** — Verified 2026-11-29: no outbox for comms; delivery insert + queue add remain two unreconciled steps.
- [ ] **W-015 · `SRV-CM-10`** — `resolveCommsCredentials` still performs up to five secret reads per send with no cache (the LLM path has one). Tests: secrets/adapters/vault.test.ts (404 null; 403/500/network/malformed throw 503).
- [ ] **W-016 · `SRV-CM-12`** — define the canonical operation set, write the first provider bindings, implement `integrations.call`, delete `proxyProvider`, and test the five cases (unknown operation, no path override through params, bounded `limit`, one operation across two provider paths, missing connection). Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §J. A tenant-facing **provider enable/disable toggle** is queued separately as §K: the existing `Int
- [ ] **W-017 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-018 · `SRV-CX-03`** — draft/published separation — a published row is still edited in place and the aggregate owns no lifecycle, so "what was live at time T" cannot be reconstructed.
- [ ] **W-019 · `SRV-CX-09`** — Decided — Retain the full subject and facts on an activity receipt, not a recomputed basis.** Chosen for auditability: "why did this member see this?" must be answerable from the record itself. This is the most personal data of the options and was accepted as such — it makes retention the control rather than minimisation, so the receipt's window must be a named, env-overridable value and the deletion must actually run.
- [ ] **W-020 · `SRV-DO-08`** — Decided — ClickHouse DDL is owned by a deploy/CI migration step; the API never issues DDL.** Versioned SQL applied by a migrate step before the API starts, with the applied version recorded in a migrations table — the SigNoz/PostHog pattern. It exists because ClickHouse has no transactional DDL: boot-time DDL races between replicas and turns a schema failure into a crash-looping pod instead of a failed deploy. Accepted consequ

…then 54 more, by area below.

## The same items grouped by area

### auth + identity (2)

- [ ] **W-068 · `AUTH-02`** — the model is still subtractive — a new platform-only permission is auto-granted until someone adds it to `PLATFORM_ONLY_PERMISSIONS`. Inverting it to an explicit grant list changes every seeded role, so it is its own change.
- [ ] **W-069 · `AUTH-08`** — the table still types `permission` as `string` because `@noname/catalog` does not depend on `@noname/auth` (adding it needs an install), so the compile-time half of the fix is parked (§36 addendum). @noname/auth is now a dependency of @noname/catalog. **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm install --offline` — 0 bytes downloaded, workspace

### catalog + capabilities (6)

- [ ] **W-041 · `CAT-02`** — the other 20 hand-written prop declarations (9 inline `ComponentCtx<{…}>` and 11 named `*Props`) still restate their schemas; converting them is mechanical but wide, and the guard that would catch a new hand-written copy does not exist yet. Correction (round 212): the client's hand-written Hero/ProductCard schema file that this round deleted was itself unreachable (CAT-09) — so two of the three copies the finding counted were 
- [ ] **W-042 · `CAT-03`** — `catalogComponentSchemas` still omits the 36 shadcn schemas — folding them in needs `@noname/catalog` to depend on `@json-render/shadcn` (install-blocked, §36) — and the client still merges shadcn itself instead of consuming one merged map. Two follow-ups from review: the 36-name list is a copy that a shadcn bump can stale (the equality test makes it a *visible* edit, and a generator with a `--check` mode is the better shape),
- [ ] **W-043 · `CAT-04`** — the versioning half — the tenant pack is still single-slot with `version: 1` hardcoded by the worker, `manifest.private` still holds one entry, and the compiled pack builds its own catalog with no reference to `@noname/catalog`; that is a registration/versioning contract, i.e. design work rather than a list to fix.
- [ ] **W-044 · `CAT-05`** — the server-side projection still reads `props.action` only, because `@noname/server` does not depend on `@noname/catalog` and adding that dependency is blocked by the no-install rule (decision section 43); and the two permission tables (`ACTION_PERMISSIONS` 23 keys vs catalogue `actionContracts` 6, intersection 0) are unchanged. @noname/catalog is now a dependency of @noname/server. **Unblocked 2026-12-01** (owner authorised t
- [ ] **W-045 · `CAT-06`** — only 1 of 63 components parses its props at render, so a stored block that omits a defaulted prop still renders `undefined` — closing that needs the shared renderer wrapper and the write gate calling one `parseProps`, which is the finding's larger half.
- [ ] **W-046 · `CAT-07`** — the other ten of the thirteen sites — `AdminShell` nav filtering and the `AdminHome` link case in `filter-spec.ts`, the `TextBase` rename shim in `normalize-layout-spec.ts`, the `MountAction`/`StackBase`/`AdminShell` chrome walk in `admin-layout.ts`, the `VisualEditorShell` label lookup, `Pagination` precedence in `catalog-loader.ts`, the `LoginForm`/`AuthLayout` branding keys in `login-branding.ts` and the non-draggable list 

### client shell (8)

- [ ] **W-003 · `CLI-09`** — Decided — Adopt `@noname/contracts` across all 203 client call sites in one round (big bang).** One consistent boundary in a single reviewed change, accepting a large diff. The round must land the whole boundary — request/response types, the fetch wrappers typed against them, and the cast/literal ratchet moved down at the same time — because a half-migrated boundary is worse than either end state. Verified live in the browser 
- [ ] **W-034 · `CLI-01`** — (1) add `paths?: readonly string[]` and `nav?: { id, group, order }` to `LayoutDefault` and derive `ROUTE_TABLE` from it, which needs `@noname/client` to depend on `@noname/layout-defaults` (install-blocked, §36); (2) the second drift the finding verified is still live — `/admin/settings/auth` resolves to template `admin_dashboard` while its path says `auth`, and there is no `admin_auth` layout key, so that URL renders another
- [ ] **W-035 · `CLI-02`** — `ROUTE_TABLE` still has no permission field, and 22 admin components still pass permission literals (type-checked, but not derived from the table).
- [ ] **W-036 · `CLI-03`** — the integrity and origin parts of the finding belong to the extension host: a remote still executes in the platform origin, `manifest.private.url` is still loaded as a module (now only after the pack signature check added for EXT-02), and no CSP exists on the storefront HTML.
- [ ] **W-037 · `CLI-04`** — `core/actions` still imports `../../admin`; no `src/data/` layer exists.
- [ ] **W-038 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-039 · `CLI-06`** — Module-level `editorShellStore` plus per-mount stores remain; no bridge flags.
- [ ] **W-040 · `CLI-10`** — the title is still copied up — with a shared store the panel could write it, but moving ownership of the title is a UI decision about which component renders it.

### contracts + client boundary (3)

- [ ] **W-062 · `CON-01`** — the finding is the **client** boundary — **91 cast sites and 140 `/api/` literals**, untouched again — plus the server deficits in auth (42), tenant-registry (15), forms (9), eval (8), integrations (8), tenant (7), webhooks (7), workflows (7), evidence (5), preview (4), capabilities (2), collab (2) and edge (2).
- [ ] **W-063 · `CON-02`** — `packages/layout-defaults` and `packages/eval` still declare the enum because they cannot import `@noname/contracts` without adding a dependency (install blocked this run); they are listed in the gate's allowlist. @noname/contracts is now a dependency of @noname/layout-defaults. **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm install --offline` — 0
- [ ] **W-064 · `CON-05`** — `packages/layout-defaults` and `packages/eval` still declare `LayoutRenderAs`; both need `@noname/contracts`, which needs an install (§36). @noname/contracts is now a dependency of @noname/eval. **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm install --offline` — 0 bytes downloaded, workspace typecheck green. The remainder is now plain code work, n

### documents (1)

- [ ] **W-073 · `DOC-01`** — Verified 2026-11-29: no `schemaVersion` anywhere under `domains/documents`; rows carry an optimistic `version` only.

### eval (4)

- [ ] **W-058 · `EVAL-03`** — Verified 2026-11-29: no `Observation` seam in `@noname/eval`; checks call live ports (7 visits + 14 getJson) and the browser observer still `waitForTimeout(2500)`.
- [ ] **W-059 · `EVAL-08`** — enforce `kubernetes`/`agent` in production and reject `token`/`approle`; delete the per-org AppRole env map and its cache; add `serviceAccountName: noname-eval` to the app Deployment (browser pool keeps `automountServiceAccountToken: false`); tests for a missing key (`VaultSecretNotFoundError`), the production mode guard, and the identity-based read. See `docs/2026-11-28/ADR-EVAL-WORKLOAD-IDENTITY.md`. This is now code work, n
- [ ] **W-060 · `EVAL-10`** — Verified 2026-11-29: `eval/schema.ts` has no run table; the decision is written through the evidence service.
- [ ] **W-061 · `EVAL-11`** — the surrounding orchestration (build client, load hashes, evaluate, store) is still duplicated — a shared `runEval` is a larger extraction.

### extensions (5)

- [ ] **W-053 · `EXT-01`** — Decided — option (c) only — tenant bundles stay disabled. Option (b) is NOT decided.** The only thing settled is today's state: packs are off behind `ENABLE_TENANT_BUNDLES` (default off), so `manifest.private` is not emitted and no tenant-authored code executes in the platform origin. The trade is explicit — the capability is withdrawn until a real boundary exists, and it has no verified external user today (only first-party d
- [ ] **W-054 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.
- [ ] **W-055 · `EXT-06`** — rspack still runs in-process at `CATALOG_WORKER_CONCURRENCY` (default 2).
- [ ] **W-056 · `EXT-11`** — listing state keeps one `commerceListings` entry per listing key for the page's lifetime (bounded by distinct listings rendered, but never evicted).
- [ ] **W-057 · `EXT-12`** — rendering, checkout and lifecycle wiring are still untested — the finding's rendering tests depend on the extension host (EXT-01, parked §40).

### other (1)

- [ ] **W-072 · `BSDK-10`** — the two flags handlers that conceal a real failure (`flags.ts:60` blind retry, `:126` swallowed evaluate) are BSDK-07's parked decision, and `transport.ts`/`replay-compress.ts` still have no tests.

### seeding (3)

- [ ] **W-065 · `SEED-02`** — the runner does not yet *skip* steps recorded as completed in a previous run — the ledger makes the state visible and resumable by hand, not automatic, which needs a decision on whether a step's effects are safe to assume (a partially applied step would be skipped wrongly).
- [ ] **W-066 · `SEED-05`** — nine helpers in the platform profile and the commerce profile's `publishCommerceLayout` still hand-roll the same procedure, and the second helper shape (`upsertLayout(..., { skipIfExists })`) has not been folded in — converting them is mechanical per helper but each has its own matcher to declare.
- [ ] **W-067 · `SEED-06`** — the org id is still a module constant inside the profiles for their dozens of internal uses, so the context org reaches the entry check but not every call; and the catalog hashes are still fabricated (`demo`, `commerce-demo`), which needs a decision about what a seeded release's hash should be.

### server (32)

- [ ] **W-001 · `SRV-ID-02`** — Decided — Option (a): org-prefix the Keto tuple object ids.** Tuple object ids become `${orgId}:${slug}` and the Keto adapter normalises them, matching what the Zanzibar-style projects do (SpiceDB's own maintainers answer tenant isolation with "prepend the tenant name to your object IDs"; OpenFGA's guidance is one store with tenant-scoped ids). Per-tenant namespaces were rejected: Keto namespaces are static config, so organisa
- [ ] **W-002 · `SRV-C-03`** — Decided — Transactional outbox, all 45 publishing sites in one round (big bang).** An outbox row is written in the same transaction as the state change and relayed afterwards; every publisher migrates in the same round. This is not a new pattern for us: `machines/transition-relay.ts` already is the relay half of an outbox (row in the same transaction, publish after commit, retry unpublished), and `comms_scheduled` and the work
- [ ] **W-004 · `SRV-EX-06`** — Verified 2026-11-29: retry is a hand-rolled loop with no delay/jitter, and BullMQ retry literals remain; no shared RetryPolicy.
- [ ] **W-005 · `SRV-DO-04`** — immutability is still convention-only — no DB roles/GRANTs restrict UPDATE/DELETE on evidence tables (deployment work, decision section 30). **Runbook ready 2026-12-01:** `docs/2026-11-28/OPS-EVIDENCE-IMMUTABILITY.md` carries the role split, the exact SQL, verification queries, rollback and a no-downtime cutover order. Why it cannot be a migration: the `migrate` Job uses the same credentials as the app, and a Postgres table ow
- [ ] **W-006 · `SRV-CM-05`** — **Decided 2026-11-28 (owner): option (a), split inside the domain in two steps, boundary untouched.** §G step 2 continues. **`template/` is done (2026-12-01):** `resolveTemplateId`, `resolveChannels` and `readTriggerMap` moved out of `outbound.ts` — a file named after *sending* — into `template/index.ts`, where the policy has a home, with six unit tests. Channel resolution had none, so "which channels does this trigger go out 
- [ ] **W-007 · `SRV-C-01`** — Verified 2026-11-29: `bootstrap.ts` is 1007 lines and mounts 30 route groups; the root still owns domain wiring and invariants (god module).
- [ ] **W-008 · `SRV-C-02`** — three `eventBus.subscribe` sites in bootstrap plus a separate SSE hub — event ownership is still split across the composition root.
- [ ] **W-009 · `SRV-C-04`** — cross-domain *table* imports remain (4 auth/scope files plus the tenant-registry adapter importing the documents schema); adapter imports fell 6→1.
- [ ] **W-010 · `SRV-C-05`** — the 113 raw throws themselves (converting them is a domain-by-domain sweep) and the 160 silent catch blocks, which need failure counters at the site that knows what failed.
- [ ] **W-011 · `SRV-C-06`** — Verified 2026-11-29: 44 module-scope `let` declarations in server src (up from 14); static global state has grown.
- [ ] **W-012 · `SRV-C-08`** — **Decided 2026-12-01 (owner): extract, staged and interleaved; stage 1 landed.** stages 2–4 — `kernel/http` (`respond`, `parsed-response`, `request-context`, `request-id`, `pagination`) and `kernel/errors` (~139 importers for `domain-error`), then `kernel/auth` guards and `kernel/documents` ports one at a time, then `kernel/run` once §53 lands and `kernel/runtime` after the rounds that touch it.
- [ ] **W-013 · `SRV-C-11`** — `reportsExportHandler` is still a module-level slot read behind a runtime throw (loud, but static state).
- [ ] **W-014 · `SRV-CM-03`** — Verified 2026-11-29: no outbox for comms; delivery insert + queue add remain two unreconciled steps.
- [ ] **W-015 · `SRV-CM-10`** — `resolveCommsCredentials` still performs up to five secret reads per send with no cache (the LLM path has one). Tests: secrets/adapters/vault.test.ts (404 null; 403/500/network/malformed throw 503).
- [ ] **W-016 · `SRV-CM-12`** — define the canonical operation set, write the first provider bindings, implement `integrations.call`, delete `proxyProvider`, and test the five cases (unknown operation, no path override through params, bounded `limit`, one operation across two provider paths, missing connection). Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §J. A tenant-facing **provider enable/disable toggle** is queued separately as §K: the existing `Int
- [ ] **W-017 · `SRV-CX-02`** — `DocumentStorage` is still a 30-method repository; splitting it into type-scoped repositories is parked on that decision.
- [ ] **W-018 · `SRV-CX-03`** — draft/published separation — a published row is still edited in place and the aggregate owns no lifecycle, so "what was live at time T" cannot be reconstructed.
- [ ] **W-019 · `SRV-CX-09`** — Decided — Retain the full subject and facts on an activity receipt, not a recomputed basis.** Chosen for auditability: "why did this member see this?" must be answerable from the record itself. This is the most personal data of the options and was accepted as such — it makes retention the control rather than minimisation, so the receipt's window must be a named, env-overridable value and the deletion must actually run.
- [ ] **W-020 · `SRV-DO-08`** — Decided — ClickHouse DDL is owned by a deploy/CI migration step; the API never issues DDL.** Versioned SQL applied by a migrate step before the API starts, with the applied version recorded in a migrations table — the SigNoz/PostHog pattern. It exists because ClickHouse has no transactional DDL: boot-time DDL races between replicas and turns a schema failure into a crash-looping pod instead of a failed deploy. Accepted consequ
- [ ] **W-021 · `SRV-DO-09`** — Decided — Do not add retention sweeps yet; revisit when a table crosses a stated size.** Measured first, as asked: `schedule_runs` 11,632 rows / 6.0 MB across ~20 days (~580 rows/day, so ~17k rows / 9 MB at 30 days); `documents` 61 rows and `document_ops` 499 (~25 rows/day). Trigger for revisiting: `schedule_runs` > 1,000,000 rows, `comms_deliveries` > 1,000,000 rows, or either table > 5 GB. The trigger is a scheduled check th
- [ ] **W-022 · `SRV-DO-10`** — choose each index's predicate/window from the real query shapes (comms_deliveries single-column; evidence `(org_id, recorded_at)`; the non-partial comms_scheduled due index; machine_transitions partial on id), add them as one migration, and record the planner evidence.
- [ ] **W-023 · `SRV-DO-12`** — Decided — A replica declares its worker role explicitly, defaulted from env.** The role (`api` | `worker` | `all`) is read once at the edge and is visible in code, instead of being implied by whether a domain factory happened to start a worker. Both deployments already set `RUN_WORKERS`; this names what exists and removes the need to read eleven domain factories to answer "is this pod a worker?".
- [ ] **W-024 · `SRV-EX-01`** — the port + `RunStatus` + workflow adapter (no migration), then the agent adapter with its additive columns and the backfill that makes stuck tasks reclaimable, then capability, then delivery adoption where it removes code. Acceptance: a test that kills a claim mid-run and proves `reclaimStale` recovers it exactly once, plus a browser walk of a surface showing the mapped status.
- [ ] **W-025 · `SRV-EX-04`** — the timeout still does not stop the work — `withTimeout` races a promise with no `AbortSignal`, so the loser keeps calling effects while another worker reclaims the lease, and `saveRun`'s CAS protects the row rather than the effect; closing it needs a cancellation token through the effect port (`notify` takes only an idempotency key).
- [ ] **W-026 · `SRV-EX-08`** — Decided — Implement human approval for real.** An approval record (who, when, decision, reason), the run parks in an awaiting-approval state, and the admin surfaces it so a person can approve or reject; the five `human_approval` labels stop being decorative. Accepted cost: storage, a run state and UI — a label that looks like a gate but gates nothing is worse than no label.
- [ ] **W-027 · `SRV-EX-09`** — policy fields + editor, aggregate query (index only if `EXPLAIN` asks), pre-enqueue guard, in-run ceiling guard, per-step budget check honouring `inflightOnExhaustion`, `usageBudgetState`, and the tests — including **both** in-flight behaviours asserted. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §F.
- [ ] **W-028 · `SRV-EX-11`** — the five lockstep step lists and the property-keyed step shape — a discriminated-union rewrite of a 778-line contract used by seeds and tests, taken as its own issue.
- [ ] **W-029 · `SRV-EX-12`** — Decided — Enqueue + 202 Accepted for workflow event delivery.** The route validates the event, enqueues `workflow.advance`, and answers 202 — the pattern the agent and eval routes already use. Delivery happens in the worker with retries. Accepted consequence: callers stop receiving a delivery count synchronously; the route's contract changes, which is why this was parked.
- [ ] **W-030 · `SRV-ID-04`** — add `auth_provider` to `OrgSecretKind` and a `secretRef`-aware resolver, write the extract-and-store path, run the idempotent migration, scrub `document_ops` payloads, delete the inline fallback, and prove it with a login round-trip. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §E.
- [ ] **W-031 · `SRV-ID-05`** — auth is still both a utility library and the place composition factories live — splitting identity/authorization is its own change.
- [ ] **W-032 · `SRV-ID-08`** — the compensation envelope — an IdP org created before a later step fails is still live with no way to delete it (no `deleteOrg` on the port), and retry classification is still by error text (`/already exists|409|Conflict/i`), which is the root cause the finding names: the adapter cannot express a typed outcome.
- [ ] **W-033 · `SRV-ID-10`** — the user list still pages with limit:100 offset:0 and the MFA status is fetched one user at a time.

### shared (1)

- [ ] **W-074 · `SHD-02`** — `extensions/src/commerce/cart.ts` still splits the hostname by hand; `@noname/extensions` does not depend on `@noname/shared`, and adding that workspace dependency requires an install, so it is left with the half documented rather than a shim. @noname/shared is now a dependency of @noname/extensions. **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm 

### verticals (6)

- [ ] **W-047 · `VER-03`** — implement RFC steps 1–2 and 4–5 when the second vertical lands (the trigger), and land step 3 now because it is independent: `catalog/src/action-contracts.ts` should import `PermissionKey` instead of spelling `"commerce:orders_view"`, which is the only live typo surface left in this finding and is unblocked since catalog gained the auth dependency.
- [ ] **W-048 · `VER-04`** — **no clause of the Fix is implemented.** `createCommerceContribution` returns a capability record, not a `VerticalManifest` (`{ id, capabilities, guards, machines, activityTypes, providerMappings, evidenceTypes, publicRoutes, permissions }`) read as one value by the six bootstrap sites (`:310`, `:311`, `:326–339`, `:345`, `:402`, `:406`, `:906`); `createCapabilityRegistry` (`registry.ts:47`) still takes `Record<string, Capabil
- [ ] **W-049 · `VER-05`** — the type half — the vertical still re-declares `ProviderEventMapping` structurally (it cannot import `@noname/server`) and `Guard` inline, so the two definitions can drift until the shared-contract dependency exists (§43).
- [ ] **W-050 · `VER-06`** — `OrderSummary` as a contract in `@noname/contracts` consumed by `extensions/orders-admin-api.ts` — blocked on the same dependency rule (decision section 36). @noname/contracts is now a dependency of @noname/extensions. **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm install --offline` — 0 bytes downloaded, workspace typecheck green. The remainder i
- [ ] **W-051 · `VER-07`** — the same rule still exists twice across packages — `@noname/verticals/commerce/money` on the server and this one in the UI — because the extension package may not depend on the verticals package (adding it needs an install, decision section 36 family). both packages already depend on @noname/shared, so the shared money rule belongs there rather than in a new extension→verticals edge. **Unblocked 2026-12-01** (owner authorised 
- [ ] **W-052 · `VER-08`** — (1) no injected `Clock` — the fallback is the persisted transition, so the seam the finding asks for does not exist as a type; (2) **parked (§52)**: `commerce.orders.search` still filters on `contextDateField: "paidAt"` while the summary displays `paidAt ?? instance.createdAt`, so the filter and the shown date disagree whenever a provider sends no event time. "Order date" is ambiguous between the payment instant, the persisted

### workers + edge (2)

- [ ] **W-070 · `WRK-01`** — SAFETY: Verified 2026-11-29: the literals are in the current tree (docker-compose, config, deploy overlay, seeding, init scripts, smoke) and in history (147b900). 13 docs redacted; runtime files untouched pending rotation (FINDINGS-STATUS §14).
- [ ] **W-071 · `WRK-10`** — no span is emitted (the worker has no OpenTelemetry SDK, and adding one is blocked by the no-install rule). the OpenTelemetry SDK is now a dependency of @noname/workers (SDK, trace-base and api at the server's versions). **Unblocked 2026-12-01** (owner authorised the install): the dependency was declared and linked from the local store with `pnpm install --offline` — 0 bytes downloaded, workspace typecheck green. The remainder
