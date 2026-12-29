# Walk — Flags P2 follow-ups combined live verification

**Status:** PASSED — 15/15 checks
**Date:** 2026-12-29
**Final merged code head:** `9474322d` (main/origin; contains flags P2 merges `65738b15`, `735478db`, `4b6cb4fc`, `f153024f`, `6d36623e` and ledger `b0376724`)
**Stack:** generation 41 at `9474322d`, healthy (api/edge/client). Leases were reacquired (generation 3) after an earlier environment-lease loss stopped generation 40; the stack was then started at `9474322d` and the final walk ran there.
**Fresh reset:** false. The seeded tenant/admin layout was already present; no labels/catalog/seed change was part of items 1–5.
**Method:** Playwright headless Chrome fallback (DSH sidebar path was unavailable earlier in the session). Signed in as `admin@zitadel.localhost`; navigated the seeded `yogastore` tenant.
**Evidence files:** `docs/2026-12-29/walk-evidence/flags-p2-combined-walk.json` (machine-readable checks/results), `flags-p2-combined-list.png`, `flags-p2-combined-search.png`, `flags-p2-combined-underscore-negative.png`.

## Attempt record

| Attempt | Stack | Result | Details |
|---|---|---|---|
| Item 1 individual walk attempt | generation 36, SHA `c5e1602f`, healthy | BLOCKED before checks | Client `/login` returned 404 and Playwright timed out at 90s; no product assertion ran. Owner then directed one combined walk after all five items. |
| Combined attempt 1 | generation 40, SHA `b0376724` | INTERRUPTED | Environment lease was lost while another lease holder was active; the stack stopped mid-walk. No product failure was recorded. Leases were reacquired and the stack restarted at latest main `9474322d` (generation 41). |
| Combined attempt 2 | generation 41, SHA `9474322d` | Reached API checks | The script toggled `defaultValue` to prove cache invalidation, but the seeded flag's `targeting_rule_0` always-match rule overrides the default (`reason: targeting_rule_0`), so the served value did not change. Test assumption corrected to deactivate/reactivate the flag (which removes/adds it from the active roster). |
| Combined final run | generation 41, SHA `9474322d`, healthy | **PASS 15/15** | All checks below passed; no API errors (>=400) or browser console/page errors; fixture restored active with default true. |

## Final checks

| # | Check | Result | Evidence |
|---|---|---|---|
| 1 | Flags admin renders the seeded active `show_summer_sale` flag | PASS | admin page loaded, row visible |
| 2 | Flags toolbar and list/count requests are healthy | PASS | `GET /api/flags` 200 and `GET /api/flags/count` 200; search/status/type controls present |
| 3 | Single-page pager hidden for seeded tenant | PASS | no “Showing …”/“Page 1 of …” footer (one flag) |
| 4 | UI search treats underscore literally | PASS | `q=show_summer_sal_` → “No flags match these filters”, zero seeded rows (`show_summer_sale` would match if `_` were a wildcard) |
| 5 | Clear resets literal-search negative | PASS | search input empty, URL search empty, seeded row visible |
| 6 | Search narrows to seeded flag and updates URL | PASS | `q=summer`, one seeded row, URL carries `q=summer` |
| 7 | Status/type filters keep seeded active boolean flag | PASS | `status=active&type=boolean`, one seeded row |
| 8 | Clear resets status and type filters | PASS | URL search empty, seeded row visible |
| 9 | API list/count agree for seeded search and active+boolean filters | PASS | search `show_summer_sale`: 1 list row / total 1; filtered: 1 / 1 |
| 10 | API search is case-insensitive and treats percent/underscore literally | PASS | `SHOW_SUMMER_SALE` → seeded row; `show_summer_sal_` → 0 list/0 count; `q=%` → 0 list/0 count |
| 11 | schemaId empty vs mismatched UUID with count parity | PASS | seeded flag `schemaId=null`: `schemaId=` → 1 list/1 count; `schemaId=00000000-0000-4000-8000-000000000099` → 0 list/0 count |
| 12 | Evaluation-all reads seeded flag; deactivation invalidates cache | PASS | before: 200, value `true`, reason `targeting_rule_0`; `PUT status=inactive` 200; next evaluate-all has no seeded flag (cache reloaded, not stale) |
| 13 | Reactivation invalidates again; fixture restored | PASS | `PUT status=active` 200; evaluate-all returns `true` again; final list flag status `active`, defaultValue `true` |
| 14 | No API errors during walk | PASS | `bad: []` |
| 15 | No console/page errors during walk | PASS | `consoleErrors: []` |

## Coverage by P2 item

- **Item 1 — bounded OrgTtlCache (`65738b15`):** live flags list/count/search/status/type and evaluate-all cache path; deactivation/reactivation proves write invalidation. The defaultValue toggle was not used because the seeded flag's targeting rule overrides the default. LRU/eviction/stale-fence behavior is covered by the 21/21 focused cache tests (13 cases fail on parent).
- **Item 2 — filter mapping and LIKE de-duplication (`735478db`):** live UI literal-underscore negative and Clear; live API case-insensitive search, literal `%`/`_` negatives, schemaId empty/UUID and list/count parity. Backslash literal behavior, SQL `ESCAPE`, document/runtime/form search, and all status/type mapping are covered by the 67/67 focused tests and the real-Postgres fixture; the seeded live description has no backslash fixture.
- **Item 3 — remote Redis fanout invalidation test (`4b6cb4fc`):** live list/evaluate surfaces remain healthy; remote-origin invalidation and own-echo suppression are proven by the automated fake-fanout test (13/13 focused; broader flags/runtime/auth 210 pass / 6 skip). No browser assertion is claimed for fake Redis delivery.
- **Item 4 — real Postgres fixture (`f153024f`):** live API filters/schemaId/literal searches and list/count parity exercised; one-page pager hidden live. `ENV_FILE=C:\Workspace\noname\.env bun run test:db packages/server/src/domains/flags/adapters/postgres.integration.test.ts` ran the real DB gate: **3 pass, 0 fail, 85 expect**; plain no-DB run skips 3. The 1,050-row walk and multi-tenant isolation are exercised in that fixture, not the one-flag seeded UI.
- **Item 5 — narrow agent flag read port (`6d36623e`):** live flags admin list/search/filter surface unchanged. The agent read tool is not reachable through this browser walk; its adapter/port and read-tool tests are the evidence: focused **66 pass / 288 expect**, broader flags+agent **852 pass / 26 skip / 0 fail / 3,525 expect**, import-surface report shows no agent→flags domain import. Marked N/A for the live UI path rather than claimed.

## Final wave gates on `9474322d`

- `bun run verify`: exit 0 — contracts, lint, format, typecheck clean; **9,507 pass, 163 skip, 0 fail, 44,303 expect, 1,283 files (355.13s)**.
- `bun run build`: exit 0 (client/server; only pre-existing client asset-size warnings).
- The merged head also passed per-item gates recorded in [the flags progress ledger](../progress/lead-flags-scale-ab.md).

## Residual limits

- The walk covers one seeded tenant and one flag; multi-page pagination and cross-tenant isolation are proven in the Postgres integration fixture and unit/route tests.
- The remote fanout test uses the documented fake-fanout seam, not a live Redis outage/restart; the at-most-once/30s bound and in-flight-load qualification are documented in RFC Slice D §12.
- Agent `readFeatureFlags` is verified by automated tests, not a browser walk.
- No fixture rows remain changed: seeded flag is active with defaultValue true; no test org rows remain (fixture cleanup ran in `afterAll`).
