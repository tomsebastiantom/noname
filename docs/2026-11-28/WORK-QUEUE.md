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

- [ ] **W-001 · `SRV-CM-05`** — ** step 2's second half — `worker.ts` still owns `attemptsMade` and the status transitions, and `service.ts` is 591 lines against the ~150 the decision calls for. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2847 passed / 19 skipped**.
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.
- [ ] **W-005 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-006 · `VER-08`** — ** implement the decided date expression in `commerce.orders.search` (the filter and the summary must read one expression), with a test that an order whose provider sent no event time is findable by its recording date.
- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.
- [ ] **W-008 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.

## The same items grouped by area

### client shell (1)

- [ ] **W-007 · `CLI-05`** — the admin **component registry** is still static (`platform/registry.ts` spreads `adminComponents`), so admin components remain in the initial graph even though the view does not; splitting that needs the registry to be composed per surface, which is the finding's larger half.

### extensions (1)

- [ ] **W-008 · `EXT-02`** — bucket separation (infra), digest-addressed keys, adapter change (remove `publicUrl`, add `signedUrl`), authorised minting, and the tests for expiry, revoked-vs-unknown 404, digest keys and the absence of a public URL constructor. Steps in `docs/2026-11-28/PLAN-DECIDED-WORK.md` §M.

### server (4)

- [ ] **W-001 · `SRV-CM-05`** — ** step 2's second half — `worker.ts` still owns `attemptsMade` and the status transitions, and `service.ts` is 591 lines against the ~150 the decision calls for. Gates: workspace typecheck 0, biome 0, contracts 0, full suite **2847 passed / 19 skipped**.
- [ ] **W-002 · `SRV-C-08`** — ** stage 4 only — `kernel/run` once §53 lands, and `kernel/runtime` after the rounds that touch it.
- [ ] **W-003 · `SRV-CX-02`** — ** split `DocumentStorage` by aggregate behind the composite type, aggregate by aggregate, with the first slice landing as its own reviewed commit and the composite shrinking as callers move.
- [ ] **W-004 · `SRV-ID-05`** — the second half of the row — splitting **identity** from **authorization** (two ports, two services) rather than only separating factory from library.

### verticals (2)

- [ ] **W-005 · `VER-03`** — RFC steps 1–2 and 4–5 are gated on the recorded trigger (the second vertical landing) and are not startable before it.
- [ ] **W-006 · `VER-08`** — ** implement the decided date expression in `commerce.orders.search` (the filter and the summary must read one expression), with a test that an order whose provider sent no event time is findable by its recording date.
