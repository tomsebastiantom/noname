# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **184** |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| remaining rows | 6 |
| of those: work items | **4** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-C-08`** — ** stage 4's real remaining half is **`kernel/runtime` alone** — `metric-labels` plus the queue, cache, storage, identity, event-bus, metrics and lifecycle modules still living in `platform/` (`bullmq-*.ts`, `redis.ts`, `r2.ts`, `zitadel-*.ts`, `event-bus.ts`, `metrics.ts`, `lifecycle.ts`, `metric-labels.ts`); `kernel/runtime` does not exist yet. Two documentation corrections this round disproved: the earlier line in this very
- [ ] **W-002 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-003 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-004 · `EXT-02`** — ** (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the policy; (2) two `publicUrl` occurrences remain in the **pack half** (`platform/r2.ts` config field, `domains/t

## The same items grouped by area

### extensions (1)

- [ ] **W-004 · `EXT-02`** — ** (2) prod R2 must deny anonymous reads on the private bucket, which **cannot be verified from this stack** — s3rver neither validates the signature value nor enforces bucket policy, so signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the policy; (2) two `publicUrl` occurrences remain in the **pack half** (`platform/r2.ts` config field, `domains/t

### server (3)

- [ ] **W-001 · `SRV-C-08`** — ** stage 4's real remaining half is **`kernel/runtime` alone** — `metric-labels` plus the queue, cache, storage, identity, event-bus, metrics and lifecycle modules still living in `platform/` (`bullmq-*.ts`, `redis.ts`, `r2.ts`, `zitadel-*.ts`, `event-bus.ts`, `metrics.ts`, `lifecycle.ts`, `metric-labels.ts`); `kernel/runtime` does not exist yet. Two documentation corrections this round disproved: the earlier line in this very
- [ ] **W-002 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-003 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
