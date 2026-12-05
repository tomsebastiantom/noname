# Coordinator — progress

**State:** wave-1-fix-rounds (L1/L2/L3 second rounds; D-001c in review)
**Branch / SHA:** `main` @ `eccbee06`; L1 `ee8a0b3e`, L2 `261e05f0`, L3 `d8ee5bd0`, fix `317617f9`
**Coordinator:** generation 1, round 8
**Updated:** 2026-12-05T00:50:00-05:00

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

- **L2 round 2 done** `5249e1df` (211 tests): `audit?` on the domain deps + forwarded, idempotent
  `reports.export.revoked` re-emitted on retry, per-export withdrawal, fail-closed stored bounds, required reason,
  ±14:00 offsets, adapter table assertion, single row ceiling, corrected 409/413 advice, C1 "on merge with
  wiring 1", C2 PARTIAL with five points. **Final merge-readiness review running.**
- **L1 second fix round** (spec/DDD + standards): `sum` of no computable operand must be `null`; render must serve
  the frozen revision (publish→edit→render drift); `nextStep` honours `requiredIf`; `drop` policy re-derives
  computed/ending from the visible answers; multi-step submit navigates to the first error page; the builder's
  default-ending promotion cannot create an invalid draft; labels move to props and the deviation is recorded.
  Plus P2s (meta.logic validation, prototype keys, currency, localization, grammar parity, redirect target).
- **L3 round 2 done** `be6c8b22` (155 tests): fail-on-skipped now blocks with its failing checks, vacuous `pass`
  refused, read-back re-derives reason/counts/blockedBy and enforces skips↔gates, plan reasons kept, bodyless
  activate/prune restored, agent preview allowed / record human-only, failing-check union, digest includes checks.
  **Final merge-readiness review running.** §5 rule 3 (`mustVerify`) is a recorded gap owned by L15.
- **D-001c round 2 done** `9c361272`: one `ALL_VERTICAL_MANIFESTS` used by edge/origin/eval, `app.ts` wiring
  tested through `./app` (mutation-verified), production fallback removed, acceptance command corrected with
  preconditions + negative control, parent evidence split by failure mode. **Final merge-readiness review
  running.** New triage: D-004 service roles (P2); **D-005 per-grant org is P1** (pre-existing, not widened) —
  target before a production deploy that enables a vertical, not this merge.

## Next

1. Collect the re-reviews and L1 reviews; route findings back to the authors.
2. Verify D-001c: restart the edge once the fix is merged, then regression `6/6` and the live `/admin/orders` walk.
3. Merge queue (arrival ≠ order): **L3 → L2 → L1**, each with per-merge gates, regression, live walk.
4. L2 keeps **C2 PARTIAL** until L4 wires `workflowRunId` + the expiry seam.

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
