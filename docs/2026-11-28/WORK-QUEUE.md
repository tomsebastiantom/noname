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

- [ ] **W-001 · `SRV-CM-05`** — ** (1) extract `delivery/transitions.ts` (recordSent / recordFailed / recordDeviceGone, guarded by expected states, publishing from the durable row) and update those two ratchet lists; note `adapters/webhooks/apply-event.ts:42` is a sixth status writer outside `delivery/`, so the ownership claim was already fractional. Fixed in the same pass: the late-bound `let` cycle is gone (there was no cycle — `DeliveryDeps` never needed 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-005 · `VER-03`** — ** the RFC §4 cross-check guard test (scan each vertical for permission literals, assert each is declared by that vertical and each declared key is referenced), and the product gap — `domains/auth/service.ts:334,360` accept only a `StaffRole`, so a tenant admin cannot grant a vertical role through the UI; vertical roles are assignable only in ZITADEL or by seeding. Gates: `pnpm -r typecheck` 0 across 20 packages, biome clean o
- [ ] **W-006 · `VER-08`** — ** implement the decided date expression in `commerce.orders.search` (the filter and the summary must read one expression), with a test that an order whose provider sent no event time is findable by its recording date.
- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-008 · `EXT-02`** — ** (1) the `s3-init` job must also create `<bucket>-public` — created by hand in dev, so the manifest is the gap; (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the

## The same items grouped by area

### client shell (1)

- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.

### extensions (1)

- [ ] **W-008 · `EXT-02`** — ** (1) the `s3-init` job must also create `<bucket>-public` — created by hand in dev, so the manifest is the gap; (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the

### server (4)

- [ ] **W-001 · `SRV-CM-05`** — ** (1) extract `delivery/transitions.ts` (recordSent / recordFailed / recordDeviceGone, guarded by expected states, publishing from the durable row) and update those two ratchet lists; note `adapters/webhooks/apply-event.ts:42` is a sixth status writer outside `delivery/`, so the ownership claim was already fractional. Fixed in the same pass: the late-bound `let` cycle is gone (there was no cycle — `DeliveryDeps` never needed 
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.

### verticals (2)

- [ ] **W-005 · `VER-03`** — ** the RFC §4 cross-check guard test (scan each vertical for permission literals, assert each is declared by that vertical and each declared key is referenced), and the product gap — `domains/auth/service.ts:334,360` accept only a `StaffRole`, so a tenant admin cannot grant a vertical role through the UI; vertical roles are assignable only in ZITADEL or by seeding. Gates: `pnpm -r typecheck` 0 across 20 packages, biome clean o
- [ ] **W-006 · `VER-08`** — ** implement the decided date expression in `commerce.orders.search` (the filter and the summary must read one expression), with a test that an order whose provider sent no event time is findable by its recording date.
