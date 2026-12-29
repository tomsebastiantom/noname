# Walk — Flags P2 follow-ups combined live verification

**Status:** PENDING — owner deferred the live walk until all five P2 items are implemented and merged.
**Date:** 2026-12-29
**Merged head:** to be recorded after the last item; item 1 is merged at `65738b15` (contained in `c5e1602f`).
**Stack:** generation 36 at `c5e1602f`, healthy at the last check (api/edge/client). The first browser attempt failed before any product check because the client `/login` route returned 404 and Playwright `page.goto` timed out at 90s; API `/ready` and edge `/health` were 200. Resolve this environment/tooling issue before the combined walk.
**Method:** DSH sidebar browser preferred; Playwright headless Chrome fallback only if the sidebar path is unavailable (as in the earlier flags walks).
**Fresh reset:** to be decided when the combined walk runs; record `freshReset` and stack generation/SHA.

## Items that must be covered

The combined walk runs on the final merged `main` head and covers the flags surfaces touched by all five P2 items. Record pass/fail per check with URL/screenshot/snapshot evidence; do not claim any check that was not run.

### Item 1 — bounded OrgTtlCache (merged `65738b15`)

- Admin flags page loads; seeded active `show_summer_sale` row visible; status/type filters and single-page pager behave as before.
- Flags list and count requests return 200 and agree for the seeded tenant.
- Search `summer` narrows the list and writes `q` to the URL; no-match + Clear returns the list.
- `POST /api/flags/evaluate` without `flagKeys` (evaluate-all cache path) returns the seeded flag's original default.
- Toggle the seeded flag's `defaultValue` through `PUT /api/flags/:id`; an immediate evaluate-all returns the new value (write invalidation, not stale cache).
- Restore the original default; evaluate-all returns the original value again; flag remains `active` and restored.

### Item 2 — filter mapping and LIKE-escape de-duplication

- Search a flag key containing literal `_` (for example `show_summer_sale` or `summer_sale`) and confirm `_` is treated literally, not as a LIKE wildcard; verify list and count agree.
- Search literal `%` and `\` text where a fixture allows, and confirm no SQL error and exact literal semantics (at minimum the escaped LIKE tests plus a UI/API no-match or exact-match check).
- Search is case-insensitive (`SUMMER` matches `show_summer_sale`), trimmed, and over-100-character input is refused at the API boundary.
- Status/type/schemaId filter behavior is unchanged; `schemaId=""` returns unscoped flags; cursor/filter mismatch remains rejected (API probes where practical).
- Forms submissions search and runtime search still work (existing surfaces/API smoke or focused regression checks) after the shared helper replacement.

### Item 3 — remote Redis fanout invalidation test

- This item is test/documentation-only; its proof is the automated fake-fanout test (remote-origin `flag.updated` invalidates the local active-flag cache; local echo does not double-invalidate) and the documented 30s worst-case TTL bound.
- Live walk re-checks that flags list/evaluate still work after the final merged head; record the automated test command and counts under Gates/Evidence rather than inventing a UI check for a fake-fanout.

### Item 4 — real Postgres flag list/count integration fixture

- Run the new `*.integration.test.ts` through `bun run test:db <path>` with `DATABASE_URL`; record exit code, pass/fail counts and the DB URL environment source (do not print secrets).
- Live API probes on the merged stack: list/count parity for filtered searches, `schemaId=""` unscoped filter, literal wildcard/underscore searches, and cross-tenant isolation if the walk has a second seeded tenant/org available.
- Confirm cursor walk/pagination still renders correctly in the UI (one-page seeded tenant hides the pager; if a fixture with >1 page exists, exercise First/Previous/Next).

### Item 5 — narrow agent flag read port

- Run the agent read-tool tests and the flags port/adapter tests; record commands and counts.
- Live walk confirms the flags admin list/search/browse surface is unchanged after the port refactor. If the agent read surface is reachable through the existing UI/tool harness, exercise `readFeatureFlags` filters (`status`, `type`, `q`, `limit`) and confirm returned summaries/total/truncated; otherwise record the automated evidence and mark the UI path not applicable rather than claiming it ran.

## General checks

- No API errors (>=400) or browser console/page errors during the walk; expected refusal probes must be documented and excluded only after recording them.
- Sign in as the seeded admin; record final URL, stack generation, stack SHA, `freshReset` and all screenshots.
- Restore every mutated fixture (seeded flag active with original default; no stray flags).
- Final `bun run verify` on the final merged head and the wave live matrix over touched flags surfaces plus neighbours; record results in the progress ledger.

## Attempt record

| Attempt | Stack | Result | Details |
|---|---|---|---|
| 2026-12-29 item-1 individual walk attempt | generation 36, SHA `c5e1602f`, healthy | BLOCKED before checks | Playwright `page.goto(http://yogastore.localhost:5173/login)` timed out at 90s; curl showed `/login` 404 at client port while API `/ready`/edge `/health` were 200. No product assertion ran. Deferred to this combined walk by owner instruction. |

## Results

_To be filled after the combined walk; currently no combined-walk checks have been run._
