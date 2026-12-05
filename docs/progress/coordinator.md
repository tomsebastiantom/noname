# Coordinator — progress

**State:** wave-4-building
**Branch / SHA:** `main` @ `8e9eb1d2`; tags `l4-merged`, `l6-merged`, `l5-merged`
**Coordinator:** generation 1, round 29
**Updated:** 2026-12-05T11:55:00-05:00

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

- **L10 `release-differential`** (`lane/L10`): E2 — the four differential result shapes, the verdict derived from them (fails
  closed), the run/read path, and a promotion that refuses on a failing differential.
- **L11 `preview-comments`** (`lane/L11`): D3 per-section comments + D4 decision trace, with the wave's migration range
  0054–0057 and a client comment panel.
- **L12 `mcp-endpoint`** (`lane/L12`): F3 — MCP `tools/list`/`tools/call` derived from the capability registry, same
  authorization and audit; edge policy + origin mount are handoffs.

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

## Next

1. Collect the three handoffs; verify each ledger; dual review (Standards + Spec, DDD for L11) pinned to the lane SHA.
2. Re-review fixes; merge sequentially with per-merge gates, regression 6/6, and each lane's live walk.
3. Owed from earlier waves: F1 draft-apply walk, L9 host-level purge observation, D-007/D-009/D-012 composition
   extractions (bootstrap back to ≤861).
4. Wave 5 candidates: B3 forms distribution, A3 API+SDK, G2 boot consolidation (integrator), F3 if it slips.
