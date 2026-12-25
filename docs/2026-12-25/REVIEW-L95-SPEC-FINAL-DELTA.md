# Final delta review — L95 clean-up (Spec / DDD)

**Reviewed delta:** `a123ea62..e65c184d` (final candidate `e65c184d`), lane `lane/L95-scope-bindings`.
**Reviewer:** review-l93-spec (Spec/DDD axis), delegated by lead.
**Verdict:** **PASS** — no new spec/DDD, authority or tenant-isolation issue. Read-only inspection; no
command was run at this request (full gates are running).

## Verified

- **Unused helper removed.** `packages/server/src/kernel/auth/scoped-id.ts` now exports only `scopedId`;
  `isScopedId` has no remaining references in `packages/` and is no longer re-exported from
  `domains/auth/scope/helpers.ts:19`. No behaviour changed.
- **Publisher bind/unbind tests added.** `authorization-service.test.ts:264-287` exercises both
  `bindCollectionTeamPublishers` and `unbindCollectionTeamPublishers` with the scoped Collection object
  and scoped Team subject for the `publishers` relation. This closes the round-2 P3 for the publisher
  write/revoke shape.
- **Adapter subject guard is pinned.** `domains/auth/scope/tenant-isolation.test.ts:103-131` asserts
  that the Keto grant path rejects an unscoped `Team` subject and an unscoped `Collection` subject
  before any fetch. This matches the adapter guard in
  `domains/auth/adapters/keto/authorization.ts:206-210` (unchanged in this delta).
- **Store wording corrected.** `docs/2026-12-25/ACCESS-SCOPE-BINDINGS-FIX.md:36-38` and
  `docs/progress/L95.md:41-43` now say that the legacy bare Store object is expanded by Keto through the
  Document Store subject set, is not a tenancy break, and bypasses the adapter write guard. This
  accurately records the previously identified residual.
- No authority, permission, route or domain-boundary change accompanies these test/doc edits.

## P3 note

The lead's summary says a `grantTeamPublisher` test was added. The tree has the existing **rejection**
case (`authorization-service.test.ts:152-157`, editor cannot join the publisher slot) and the new
publisher bind/unbind case (`:264-287`), but no positive `grantTeamPublisher` assertion. The write path
itself is unchanged from `a123ea62` and uses the same scoped construction as the tested editor and
publisher bind paths; this is a small coverage/documentation discrepancy, not a functional defect. If
the Standards delta expects that positive case, add one to close the wording claim.

## Acceptance condition remains

The real-Keto allow/deny walk (`docs/progress/L95.md:68-75`) is still the coordinator's evidence for
team-bound editor access and cross-org denial. This is the already-recorded live condition, not a new
source finding.

Signed: **review-l93-spec**, Spec/DDD reviewer — 2026-12-25.
