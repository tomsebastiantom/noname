# Coordinator — progress

**State:** wave-3-closed (L7, L8, L9 merged; verify + build + regression green)
**Branch / SHA:** `main` @ `8e9eb1d2`; tags `l4-merged`, `l6-merged`, `l5-merged`
**Coordinator:** generation 1, round 28
**Updated:** 2026-12-05T11:40:00-05:00

## Done

- **All three lanes returned**: L1 forms-logic (30 files, 162 scoped tests), L2 reports-datasets (75 tests),
  L3 release-detection (137 tests). None pushed, none merged.
- **Reviews complete** for L2 and L3 (Standards + Spec):
  - **L3 P1s (3):** duplicate supplied results collapsed last-wins (a `fail` can become `pass`); `POST /gate`
    guarded by a read permission while writing Evidence; the decision DTO accepts `pass` with skipped gates (a
    contract test blesses it). Plus P2s (no outcomes producer, `verdict.ts` reads `eval.run` not
    `release.gate`, inert skip key, no weekly sweep).
  - **L2 P1 (1):** a workflow run can never hold a vertical permission, so `commerce.orders` is unexportable from
    the RFC's own worked example (kernel-only `actor.permissions` + `isPermissionKey` filter). Plus P2s (naive
    date-time TZ, permission root cause patched at the caller, no `expired_at`/reason, untested SQL, evidence
    counts overstated, `RangeError` leak).
  - Both reviews say the lane work is sound and the P1s are merge conditions.
- **L1 returned** (no review yet): full RFC-FORM-002 slice, one evaluator shared by server + renderer, hidden-answer
  rejection, computed/aggregate AST, steps/endings/piping, logic builder. Recorded deviation: builder is
  hand-written React inside the existing panel, not spec-driven.
- **D-001 root-caused through three layers:** (a) the ZITADEL project lacked the vertical role keys — added
  `commerce:viewer`/`commerce:operator`; (b) the demo admin had no grant — now `["admin","commerce:operator"]`,
  fresh JWT + session carry `commerce:orders_view`; (c) **remaining:** the edge assertion still carries only
  platform roles, so the origin's projection drops `OrdersAdmin` (`dropped: [{component:"OrdersAdmin",
  reason:"permission"}]`).
- **D-003 fixed:** `.gitignore`'s `data/` hid `packages/client/src/data/folder-tree.ts`; the pattern is now
  `/data/` and the file is tracked (`51c57b8d`). `pnpm -r typecheck` is green on a clean tree.
- **Fix landed:** `permissionsForAssertedRolesWithVerticals` unions kernel + vertical role expansion in the schema
  resolver, with a test that fails on the parent (`239540b4`). It is necessary but unreachable until (c) lands.

## In flight

- **Live workflow walk (A1) — done:** created and published `welcome-series` via the API; started a run with
  `{to, userId}` → **parked at `member`** (`next_step_at` +2 days) with the `hello` delivery id; resume → **done**,
  `repeatBuyer.member=false` → the `newcomer` branch, exactly one branch send. A run without `to`/`userId` fails with
  a message naming the missing input (guard, not a defect).
- **L7 merged** (`3141ea1b` + wiring `2e473406`, tag `l7-merged`): the `/admin/workflows` panel, H1 `GET /api/workflows/runs` (summary projection, paging, typed columns), and the catalogue/registry/layout/auth/nav wiring. **Live:** sidebar Workflows + list shows `welcome-series v1` (7 steps), no console errors; anonymous run-list is 401 (route exists). Regression 6/6.
- **L7 (history)** (`lane/L7`): A2 — workflow list/detail, step-list builder over the server grammar,
  audience picker, template preview, run history + "why skipped". Registry wiring is a handoff.
- **L9 live walk (partial):** `GET /api/tenants/domain` → 200 `yogastore`; `PUT` rename → **200** with the new slug; `PUT` revert → 200 `yogastore`. The edge's static shell is host-independent, so the old-host probe (200 HTML) does **not** prove tenant resolution either way; the host-level rejection/cache-purge is bounded by the documented ≤330 s cross-isolate/TTL window and remains the focused follow-up. Server-side rename/revert and the admin panel are verified.
- **L8 merged** (`ff2b5eed` + wiring `653b054d` + wave-close `623536a5`, tag `l8-merged`): drafts (0051), kill switches (0052), claim lease + CAS (0053), park→approve→apply, catalogue tool intersection, required worker deps, evidence actorType; wiring adds the four apply deps and enqueues reclaimed runs. **Live:** catalogue 8 agents/5 kinds, kill-switch list/enable/clear 200 (migration 0051–0053 applied to dev). Draft apply walk pending the mock-orchestrate env. **Wave 3 gate:** `pnpm verify` 0, `pnpm -r build` 0, regression 6/6.
- **L8 (history)** (`1f420f10`, 159 tests, 10 skipped DB): F1 `agent_drafts` (migration 0051) — generation tools now
  report proposals via `onDraft` and never write live state; structural diff + base hash + drift (409 unless force);
  apply calls the same human services with the reviewer gate, the human permission and a `WriteAudit`; 8-agent
  catalogue with per-agent draft-kind enforcement. F2 kill switches (migration 0052) — tenant and per-agent, checked
  before enqueue **and** worker claim, unreadable = stop, every flip/block audited. Handoff: four deps inside
  `createAgentDomain`. **Spec/DDD found 5 P1s:** force can steal an in-flight apply claim (two live writes); draft
  transitions are read-check-write, not CAS; the F1 walk cannot pass (a parked run is marked `failed` and resume never
  enqueues — pre-existing but on the walked path); the catalogue tool allowlist is inert (`nango_trigger` reachable
  unapproved); and four apply kinds are 503 until the wiring. **Standards adds:** the worker's `killSwitch`/`drafts`
  deps are optional by type (fail-open by construction), the draft read gate is kind-blind, the approve route has no
  contract descriptor, and draft evidence hardcodes `actorType:"user"`. **Fix round done `57225aab`** (181 scoped,
  migration **0053**): owner-scoped claim lease (live claim cannot be stolen; force needs stale+reason), CAS
  transitions with 409, park→approve→draft (worker returns on `awaiting_approval`, resume re-enqueues), catalogue
  allowlist intersected + `nango_trigger` human-approval + untyped agents denied a sink, required worker deps,
  kind-aware read/apply, `approveDraft` descriptor, `actorType` carried, artifacts `draftId`, If-Match. **Verification:
  2 P1s** — the tip is red on `error-taxonomy` (a `.catch(() => undefined)` in the claim release) and an empty tool
  intersection means "all tools" at the executor (catalogue ceiling bypass; registration does not validate the subset).
  **Round 3 in flight.** Out-of-scope defect confirmed: `agent-reclaim-stale` flips to `pending` without enqueueing.
- **L7 round 2** (`780aff16`, 205 scoped): run history now derives from the runner's real vocabulary (`parked` in four
  shapes, `timed_out`, `event_received`, `finished`, `failed`, `step_completed`), so waits/ends/failed steps are no
  longer mislabelled; conditions keep raw value+type (`{gte,lte}`, `"123"`, comma members); one implementation
  (`switchCases`, `audienceCondition`, `targetOptionsFor`), dead helpers deleted; P2 folds include schema-derived
  operators, manifest retry bounds, statuses from the contract, paging, the `userId` requirement and nested previews.
  **Review-widened:** `document.ts`/`capabilities.ts` now publish `allowsNext`. **Verification: one P1 left** — a
  retry-park still renders "fact recorded" (the `{retries}` fact wins over the parked outcome) and the table prints
  `{retries:n}`; no test covered retry/foreach park, `timed_out` or `event_received`. **Round 3 done `a5943fc1`**
  (210 scoped): retries are engine bookkeeping (never a result), all four park shapes and both failure shapes tested,
  caught failure and budget paths fixed, second-default disabled, nested resolve `userId`, `END_TARGET`. **Verification:
  one blocker** — the caught-failure fixture uses `{retries}`, but the runner writes `{error}`, so the row still renders
  `recorded`; test must use the real fact and the failure must win over it. **Round 4 done `c77173fe`** (213 scoped):
  `{error}` is attempt bookkeeping too, the failure event is authoritative over facts, the fixture is the real shape
  (proven to fail on the old ordering), plus the retry-counter-only fallback and a rendered disabled-button test.
  **Final verification running.**
- **L9 round 2** (`aec558eb`, 517 scoped): order is now assertReady → fresh read → write → audit → purge →
  directory; a directory/purge failure records `tenant.slug.change_incomplete` and 503s after the purge/audit; the
  retry re-purges both slugs from the incomplete row; the settings contract's `slug` is optional and only
  `siteDomain` passes it (one upsert, not two); platform override 404s unknown/deleted tenants; the purge response
  must cover every requested slug; purge identity is `internal`/`api` bound to the body digest. **Verification: items
  1–6 closed, but round 2 introduced an encoding ratchet** (mojibake in 4 files: assets/snapshots/tenant-settings) —
  full server suite red on `encoding-guard`. **Round 3 done `9904631e`** (full server 2277 passed): encoding restored
  (UTF-8-safe, the AUDIT-190 mechanism), purge failure now says the rename committed with both keys, the repair-path
  purge records an incomplete row, and `isReservedStoreSlug` is shared with provisioning. Two pre-existing `Â§` in
  `bootstrap.ts`/`forms` are outside the guard's needles. **Final verification running.**
- **L7 returned** (`4931769c`, 156 tests): workflow admin surface — list/detail, step-list builder derived from the
  server's `GET /capabilities` JSON Schema, inline verdict from `POST /validate` (tagged to the draft revision),
  audience picker with the runner's switch scope, template preview of the `notify()` input, and run history with
  `send_skipped` reason/kind, parked-until and the export-withdrawal outcomes. Missing server read **H1**
  (`GET /workflows/runs`) is written out exactly; until it lands the panel names it and still opens a run by id.
  **Spec found 1 P1:** "why it took a branch" is recorded by the runner but not rendered (no `step_completed` case),
  and the run list needs H1. P2s: `next` offered on kinds that reject it, add-case after the default, the userId hint
  is wrong for audience flows, nested foreach sends un-previewed, retry bounds hard-coded. **Standards adds 3 P1s:**
  run history fabricates a `step_completed` for `wait` (the runner parks instead) and mislabels end/failed steps; the
  condition editor drops a second operator and re-coerces values; the headline tests pin helpers the UI never calls.
  **Fix round in flight; H1–H6 are the integrator wiring.**
- **L9 merged** (5cab4d1b + wiring 2c025f4e, tag l9-merged): one slug writer, tenant + platform routes, edge purge of both keys with a body-bound service identity, the admin panel /admin/settings/domain, and the platform override inside PlatformTenantsAdmin. Bootstrap ratchet 861 → 886 (D-012). **Live domain walk owed** (needs EDGE_ORIGIN on the API).
- **L9 (history)** (`e8d6bb87`, 58 new tests / 486 scoped): one slug writer (validate → uniqueness → settings →
  directory projection → audit → purge), tenant `/api/tenants/domain`, platform `/api/platform/tenants/:orgId/domain`,
  and an edge purge that deletes `slug:<old>` **and** `slug:<new>` in KV + memory, failing loud (503 naming both keys).
  Legacy settings PUT delegates, so there is no un-invalidated rename path. Bootstrap + registry/catalogue/layout
  wiring is the handoff. **Spec/DDD found 2 P0s:** G1 is not delivered until A–G lands (a fresh `seed:demo` 503s at the
  slug write), and a committed rename can skip purge+audit when the directory sync throws — the no-op retry never
  repairs. P1s: audit after purge, fail-closed only at purge time, per-isolate/TTL over-claim, no repair path, platform
  override never checks the tenant exists. **Standards adds:** every other settings writer still writes `slug`, so a
  branding write can silently revert a rename (no audit/purge) — `TenantSettingsUpsert.slug` must become optional and
  only `siteDomain` may pass it; handoff G omits `AdminRouteId` and the `PlatformTenantsAdmin` binding. **Fix round in
  flight; wiring lands at merge.**

## Next

1. **Owed live walks:** workflow flow via the API (send→wait→switch), preview create→approve→stale→revoke with a real
   changeset, a real upload + provider settlement for B2, and the D5 S4 script against the stack.
2. **Wave 2 gate:** pnpm verify, pnpm -r build, regression 6/6, and the matrix over workflows, preview, forms,
   reports, release and orders.
3. **Wave 3:** L7 workflow builder (A2), L8 agent drafts + kill switches (F1/F2), L9 tenant domain admin + boot
   consolidation (G1/G2).
## Decisions

- D-001 is an architecture gap, not a projection bug: the guard is correct; the asserted facts are incomplete.
- The `schema-permissions` union stays even though D-001(c) is needed — both are required, not alternatives.
- No lane merges on the current red regression.
- **Branch retention:** merge → verify → optional tag → remove worktree → delete the merged lane branch; the
## Next

1. Collect the three handoffs; verify each ledger; dispatch Standards + Spec (+ DDD for L8) pinned to the lane SHA.
2. Re-review fixes; merge sequentially with per-merge gates, regression 6/6 and the lane's live walk.
3. Still owed from wave 2: the workflow-flow live walk, preview approve walk, a real upload + provider
   settlement, and the D5 S4 script.
4. **D-007 / D-009** extractions (`composition/reports.ts`, `composition/forms.ts`) return bootstrap to ≤765.
5. **G2** boot-call consolidation as an integrator round (hot files: `use-app-page-loader.ts`).

  ledger and commit message carry the SHA. Unmerged branches are never deleted.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| main typecheck | `pnpm -r typecheck` | 0 | all packages, clean tree |
| schema permissions | `npx vitest run .../schema-permissions.test.ts` | 0 | 6/6 |
| regression | `node scripts/verify-ui.mjs` | 1 | **4/6** — `/admin` orders nav + panel (D-001c) |
| L1 scoped | 15 paths | 0 | 162 tests |
| L2 scoped | reports + contracts | 0 | 75 tests |
| L3 scoped | release + contracts | 0 | 137 tests |

## Blockers

- **D-001 (P0):** the regression gate is red until the edge assertion carries vertical roles. No merge.

## Merge prep (known, do at the merge)

- **L3 barrel handoff:** add `type ReleaseGateChangeDto`, `type ReleaseGateDecisionDto`,
  `releaseGateChangeDtoSchema`, `releaseGateDecisionDtoSchema` to the `from "./release"` block in
  `packages/contracts/src/index.ts` (alphabetical, integrator-owned).
- **D-001c:** after merge, `pnpm install --offline` in the root (workers gain `@noname/verticals`), then restart
  the **edge** before regression. The live evidence is `verify-ui` check 4; the doc's curl now inspects
  `layout`/`shell` element types, not a non-existent `components` array.
- **Merge order:** D-001c first (turns the gate green) → L3 → L2 (C2 PARTIAL) → L1. Each: per-merge gates,
  regression `6/6`, live DSH walk.

## Resume here

> Read [discoveries](discoveries.md) D-001. Fix the edge assertion to carry vertical role keys, restart the edge,
> rerun regression to 6/6. Then send the P1 review findings to L2/L3 and dispatch L1 reviews. Merge only after
> the gate is green.
