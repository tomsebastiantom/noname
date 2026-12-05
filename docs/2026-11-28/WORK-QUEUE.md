> **CLOSED AUDIT — deprecated 2026-12-04.** This generated queue belongs to the code-quality audit programme, now closed.
> Do not pick work from it. Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Work queue — the remaining audit work, in the order it will be attacked

Generated from `AUDIT-STATUS.json` by `scripts/build-work-queue.mts`; regenerate instead of editing.

## Counts

| | count |
|---|---|
| findings in the pack | 190 |
| closed | **187** |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| skipped (decision to stop) | **2** — SRV-ID-04, WRK-01 |
| remaining rows | 3 |
| of those: work items | **1** |
| of those: owner decisions still open | **0** |

Owner decisions are taken on the recorded recommendation (standing authorisation, 2026-12-01), so nothing waits here for a person.

## Attack order — next first

The first block is the goal's specified rounds (the S1 fix and the big-bang refactors). After that the long tail runs largest area first.

- [ ] **W-001 · `EXT-02`** — ** run `check:private-bucket` against the environment that has the policy. **Measured against the dev stack on 2026-12-04, and it fails exactly where it should**: `1 passed, 2 failed` — s3rver answered an unsigned GET of a missing key with **404**, which the check reports as "the request was AUTHORISED … the private bucket is readable". That is the proof that a green dev result would mean nothing, and why this row cannot be cl

## The same items grouped by area

### extensions (1)

- [ ] **W-001 · `EXT-02`** — ** run `check:private-bucket` against the environment that has the policy. **Measured against the dev stack on 2026-12-04, and it fails exactly where it should**: `1 passed, 2 failed` — s3rver answered an unsigned GET of a missing key with **404**, which the check reports as "the request was AUTHORISED … the private bucket is readable". That is the proof that a green dev result would mean nothing, and why this row cannot be cl
