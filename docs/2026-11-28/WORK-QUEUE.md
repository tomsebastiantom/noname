# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **180** |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| remaining rows | 10 |
| of those: work items | **8** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-CM-05`** — ** nothing structural is left in this row; it stays PARTIAL only until the deferred items are recorded as done or dropped — the `people/service.ts` Middle Man hop (facade → people → consentOps is one hop more than before) and the broadsheet/people split being five modules where the decision named four. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2931 passed / 19 skipped**.
- [ ] **W-002 · `SRV-C-08`** — ** stage 4's real remaining half is **`kernel/runtime` alone** — `metric-labels` plus the queue, cache, storage, identity, event-bus, metrics and lifecycle modules still living in `platform/` (`bullmq-*.ts`, `redis.ts`, `r2.ts`, `zitadel-*.ts`, `event-bus.ts`, `metrics.ts`, `lifecycle.ts`, `metric-labels.ts`); `kernel/runtime` does not exist yet. Two documentation corrections this round disproved: the earlier line in this very
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-005 · `VER-03`** — ** the RFC §4 cross-check guard test (scan each vertical for permission literals, assert each is declared by that vertical and each declared key is referenced), and the product gap — `domains/auth/service.ts:334,360` accept only a `StaffRole`, so a tenant admin cannot grant a vertical role through the UI; vertical roles are assignable only in ZITADEL or by seeding. Gates: `pnpm -r typecheck` 0 across 20 packages, biome clean o
- [ ] **W-006 · `VER-08`** — ** the recorded decision phrases the fallback as `paidAt ?? transition.instance.updatedAt` while both sides use `instance.createdAt`; those are the same column today (`updatedAt` tracks the last transition, and the paid transition is what writes `paidAt`), so the expressions agree — but the decision's wording and the code's differ, and the honest close is either to amend the decision record or to prove the two columns cannot d
- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-008 · `EXT-02`** — ** (1) the `s3-init` job must also create `<bucket>-public` — created by hand in dev, so the manifest is the gap; (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the

## The same items grouped by area

### client shell (1)

- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.

### extensions (1)

- [ ] **W-008 · `EXT-02`** — ** (1) the `s3-init` job must also create `<bucket>-public` — created by hand in dev, so the manifest is the gap; (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the

### server (4)

- [ ] **W-001 · `SRV-CM-05`** — ** nothing structural is left in this row; it stays PARTIAL only until the deferred items are recorded as done or dropped — the `people/service.ts` Middle Man hop (facade → people → consentOps is one hop more than before) and the broadsheet/people split being five modules where the decision named four. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2931 passed / 19 skipped**.
- [ ] **W-002 · `SRV-C-08`** — ** stage 4's real remaining half is **`kernel/runtime` alone** — `metric-labels` plus the queue, cache, storage, identity, event-bus, metrics and lifecycle modules still living in `platform/` (`bullmq-*.ts`, `redis.ts`, `r2.ts`, `zitadel-*.ts`, `event-bus.ts`, `metrics.ts`, `lifecycle.ts`, `metric-labels.ts`); `kernel/runtime` does not exist yet. Two documentation corrections this round disproved: the earlier line in this very
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.

### verticals (2)

- [ ] **W-005 · `VER-03`** — ** the RFC §4 cross-check guard test (scan each vertical for permission literals, assert each is declared by that vertical and each declared key is referenced), and the product gap — `domains/auth/service.ts:334,360` accept only a `StaffRole`, so a tenant admin cannot grant a vertical role through the UI; vertical roles are assignable only in ZITADEL or by seeding. Gates: `pnpm -r typecheck` 0 across 20 packages, biome clean o
- [ ] **W-006 · `VER-08`** — ** the recorded decision phrases the fallback as `paidAt ?? transition.instance.updatedAt` while both sides use `instance.createdAt`; those are the same column today (`updatedAt` tracks the last transition, and the paid transition is what writes `paidAt`), so the expressions agree — but the decision's wording and the code's differ, and the honest close is either to amend the decision record or to prove the two columns cannot d
