# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **185** |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| remaining rows | 5 |
| of those: work items | **3** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-002 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-003 · `EXT-02`** — ** (1) prod R2 must deny anonymous reads on the private bucket — **not verifiable from this stack**, since s3rver neither validates the signature value nor enforces bucket policy; signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the policy. That is the only item left, and it is infrastructure, not code. Gates: workspace typecheck 0, biome 0, contra

## The same items grouped by area

### extensions (1)

- [ ] **W-003 · `EXT-02`** — ** (1) prod R2 must deny anonymous reads on the private bucket — **not verifiable from this stack**, since s3rver neither validates the signature value nor enforces bucket policy; signature correctness is proven by an independent SigV4 verifier and the private-unreachable property by a transport that models the policy. That is the only item left, and it is infrastructure, not code. Gates: workspace typecheck 0, biome 0, contra

### server (2)

- [ ] **W-001 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-002 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
