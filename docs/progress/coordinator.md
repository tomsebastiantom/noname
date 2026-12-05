# Coordinator — progress

**State:** wave-1-closed (all four merged; verify + build + regression green)
**Branch / SHA:** `main` @ `7f02211f` + style; tags `d001c-merged`, `l3-merged`, `l2-merged`, `l1-merged`
**Coordinator:** generation 1, round 19
**Updated:** 2026-12-05T03:20:00-05:00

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

- **L2 final round done** `dcc57638`: port widened to `Promise<unknown>` (the documented wiring compiles, witness-
  proven), retry re-emits the run's whole withdrawn set (a later skip recovers an earlier lost fact), exact
  final-call limit documented, C1 leads with PARTIAL, point 5 unassigned, parent accounting 9/13/16, one cap hint
  for 413+409. **Delta verification running, including the full suite.**
- **L1 round 2 done** `c5b4ec33` (195 tests, all seven P1s): aggregates return `null` when uncomputable; render serves
  the frozen revision and refuses a missing one; one `requiredWhenVisible` predicate; the derivation is closed over
  what the visitor saw (drop cannot influence visibility/computed/ending); multi-step submit navigates to the
  first error page; builder promotions/blank rows cannot produce an unsavable draft; labels via `props.labels`;
  L7 bands (endings may read computed, field conditions may not). **Final merge-readiness review running.**
- **L3 round 3** (final review): all six round-2 fixes hold, but the **full suite** is red — the new
  `readJsonBody` added a bare catch, so the silent-catch ratchet went 0 → 1 (`release=1`); same helper swallows
  `c.req.text()` failures. Fix + run the whole suite (a scoped run cannot see a ratchet). Merge blocked until
  green.
- **L1 merged** (`7f02211f`): one `evaluateForm` for submit + renderer; frozen published revision; hidden-answer
  reject/drop closed over what the visitor saw; required-when-visible; computed AST; steps/endings/piping; builder
  transitions run through the server's own validator (valid in ⇒ valid or explicit refusal); blank comparisons
  refused. Live DSH walk: Logic editor opens, the blank-condition default is **refused with the exact message and
  Save disabled**, typing a value clears it and enables Save. Regression 6/6.
- **L2 merged** (`28299a1a`): four datasets, split authority (kernel ∪ vertical, fail-closed), UTC timestamps,
  `expired` lifecycle + audit fact, fail-closed stored bounds, per-export withdrawal, one cap ceiling. Integrator
  wiring: the three read ports and the §10 audit sink are now in composition, so **C1 is BUILT** — live
  `POST /api/reports/exports` for `commerce.orders` → **201**, link → 200. Regression **6/6**. C2 stays PARTIAL
  (workflow `workflowRunId`, expiry call site, L4's run vertical permissions). D-007: bootstrap ratchet 753→765,
  extraction owed (`composition/reports.ts`).
- **L3 merged** (`e29183b0`): change detection, skip keys, fail-fidelity, vacuous-pass rejection, read-back
  invariants, agent preview policy; 161 scoped tests. Integrator wiring: gate DTOs exported from contracts, and the
  **release HTTP surface mounted** (D-006 — it had never been mounted, so every release route was 404). Regression
  **6/6** after the mount; `/api/releases` 200, gate 403 for a tenant admin (fail-closed). Full decision walk needs
  a platform operator (named limit).
- **Wave 1 gate (green):** `pnpm verify` exit 0 — **636 files / 3257 tests passed, 19 skipped**; `pnpm -r build`
  exit 0 (client + server); regression **6/6** after an edge restart (the dev edge had exited during the build; it
  was restarted, not excused). Live matrix: forms Logic editor (blank comparison **refused with the exact message
  and Save disabled**, typing a value enables it), Orders panel, reports export **201 + link 200**, release mount
  **403 fail-closed** (a full gate-decision walk needs a platform operator — named limit). Two pre-existing
  client files were formatter-red at the gate and are fixed in `b99fd443`.
- **D-001c merged** (`e270ae43`, tag `d001c-merged`): edge assertion carries declared vertical role keys; one
  manifest list; `app.ts` wiring tested; production fallback fenced. Edge restarted; `admin_orders` `dropped: []`;
  **regression 6/6**; live DSH walk renders the Orders nav + panel; full suite **617 files / 2984 passed**. D-001
  closed. Branch/worktree retired per the branch rule (directory left with node_modules only).

## Next

1. **Wave 2 dispatch** (fresh worktrees from the wave-1 tip): **L4** workflow first consumer (A1 + A4), **L5**
   forms capture (B2), **L6** preview toolbar/share (D1 + D2 + D5). One migration lane per wave (L5), one client
   lane (L6), no catalogue lane.
2. **C2 remainder** rides L4: `workflowRunId` into the export handler, the expiry call site from `executeSend`'s
   skipped branch, and recording the run's vertical permissions (the fifth wiring point).
3. **D-007** owed: extract `composition/reports.ts` and return bootstrap to ≤753 in that commit.
4. L1's catalogue label-props handoff (B1) is a small integrator follow-up, not a blocker.

## Decisions

- D-001 is an architecture gap, not a projection bug: the guard is correct; the asserted facts are incomplete.
- The `schema-permissions` union stays even though D-001(c) is needed — both are required, not alternatives.
- No lane merges on the current red regression.
- **Branch retention:** merge → verify → optional tag → remove worktree → delete the merged lane branch; the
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
