# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **186** |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| remaining rows | 4 |
| of those: work items | **2** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `EXT-02`** — ** run it against production once the bucket policy is in place; there is no code left in this row, only a deployment action whose outcome that command reports.
- [ ] **W-002 · `SRV-CX-02`** — ** increment 6 — declare `RefsReader` in the partition (with its ledger entry and the partition test updated), narrow `content.service.ts`/`content-write.ts`/the rich-text resolver onto it, then return to the snapshot-facing paths.

## The same items grouped by area

### extensions (1)

- [ ] **W-001 · `EXT-02`** — ** run it against production once the bucket policy is in place; there is no code left in this row, only a deployment action whose outcome that command reports.

### server (1)

- [ ] **W-002 · `SRV-CX-02`** — ** increment 6 — declare `RefsReader` in the partition (with its ledger entry and the partition test updated), narrow `content.service.ts`/`content-write.ts`/the rich-text resolver onto it, then return to the snapshot-facing paths.
