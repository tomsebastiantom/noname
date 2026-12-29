# lead-flags-scale-ab — flags at 1,000 (Slice A + Slice B)

**State:** DONE — Slice A and Slice B merged, full verify green, live walk passed
**Branch / SHA:** main @ 8b0c6455 (origin/main); Slice B commit `6f49d19a`; Slice A `b03c85a1`
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** flag list/count/evaluation/agent-read paths and their shared primitives
**Updated:** 2026-12-29T06:35:00Z

## Done

- Slice A server: shared flag filter normalizer/predicate builder (list, listPage, count), trimmed/escaped q, strict schemaId UUID-or-empty, q in cursor fingerprint, `GET /api/flags/count` with shared auth/filters, 1,050-row walk and cross-tenant tests.
- Slice A client: typed filter pager query with list+count in one generation, URL-owned q/status/type, debounced/immediate search, status/type/Clear toolbar, shared AdminListState empty/no-match states, First/Previous/Next pager hidden on one page, labels/catalog/seed/fr-CA parity.
- Slice A merged onto `main` at `b03c85a1` by cherry-pick; Slice B WIP was kept off `main`.
- Shared worktree was returned to `main` at `dd85346e`, admin registry re-seeded, and the stack restarted healthy at generation 19 / `dd85346e` per owner instruction. Wrangler's default registry path returned EPERM; the supervisor was started with `WRANGLER_REGISTRY_PATH=C:\Workspace\noname\.dsh\run\wrangler-registry`.
- Per-merge gate on `b03c85a1`: `bun run typecheck` exit 0; `bun run lint` exit 0; 88 focused flags tests pass across 11 files (798 expect). `bun run check:contracts` initially failed because client-local `FlagListRequest` counted as a wire-named declaration; renamed it to `FlagListFetch` (no wire contract change) and the gate now exits 0.
- Slice B implementation: contract caps on both flagKeys/keys aliases; generic `TenantTtlCache` (single-flight, TTL, generation-fenced invalidation); storage `listActive`/`listActiveByKeys`; targeted one-query evaluation, batch-once load/evaluation, write+event cache invalidation, and a 30s safety TTL; agent `readFeatureFlags` now searches and returns `{count,total,truncated,flags}` instead of a silent capped read. Removed the unused bounded `FlagStorage.list` path.
- Self-review: Slice B spec walk found and fixed the service return typing regression, stray patch markers in a replayed test, agent fixture page shape, agent q trimming, an unused cache `clear()`, and duplicated adapter active/order helpers.
- Slice B merged to `main` at `6f49d19a` (fast-forward from `4633365f`). Final `bun run verify` on that commit: contracts, lint, format and typecheck clean; 9,577 tests passed, 159 skipped, 0 failed, 43,858 expect across 1,273 files (228.34s).
- Per-merge checks on merged main: typecheck 0, contracts 0, lint 0, 139 focused flags tests 0 failed / 962 expect across 19 files.
- Live walk on current merged main/stack `8b0c6455` generation 24 passed 19/19 checks; evidence in `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md`. The DSH sidebar path was unavailable (desktop app approval timed out), so the walk used the documented Playwright fallback.
- Self-review note: the other uncommitted `rfc-slice-d` analysis/RFC belongs to a separate lane in this worktree and is not staged here.

## In flight

- None.

## Next

1. None for Slice A/B; later Slice C/D remain separate/unapproved (Slice D has a separate analysis RFC in this worktree).

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | Flag list/count predicate ownership | (A) duplicate conditions in `listPage` and `count`; (B) one adapter predicate builder used by `list`, `listPage`, `count`, plus one in-memory matcher for the mock. Precedent: Django QuerySet reuse and Rails relation scopes, where count and list derive from the same relation. | **B** | Count and page totals must be the same query semantics; duplicated predicates drift when a filter is added. Rollback: revert the single commit. |
| 2026-12-29 | Client page total | (A) add `total` to the wire page (forbidden: page contract unchanged); (B) separate count request mirrored by the component; (C) extend the shared `CursorPager` with an optional `fetchTotal` executed in the same generation as the page. Precedent: Relay connections return a count separately while the cursor connection stays strict. | **C** | Keeps the page contract strict, makes stale count responses impossible by generation/abort, and lets other admin lists adopt the same primitive. Rollback: revert the commit. |
| 2026-12-29 | Per-tenant active-flag evaluation cache | (A) per-request full read; (B) process cache without invalidation; (C) generic single-flight tenant TTL cache invalidated by flag events + direct write invalidation. Precedent: LaunchDarkly/Unleash SDK flag stores with background refresh and explicit invalidation. | **C** | Removes the per-request full roster read while keeping updates promptly visible; TTL is the safety net for missed events. Rollback: revert the commit. |
| 2026-12-29 | Targeted evaluation and batch reads | (A) load the roster and filter in memory; (B) cache targeted sets too; (C) one org-scoped active `key IN (...)` read for targeted calls, one roster/cache load for batches, and write only the evaluated rows. Precedent: LaunchDarkly/Unleash targeted flag stores and batch evaluation APIs. | **C** | Bounded work per request, keeps the cache to the evaluate-all path, and prevents unrelated flags from producing evaluation records. Rollback: revert the commit. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Slice A focused tests | `bun --no-env-file test packages/contracts/src/flags-routes.test.ts packages/server/src/domains/flags/http/routes/crud-list-count.test.ts packages/server/src/domains/flags/http/routes/crud-pagination.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts packages/client/src/data/flags-contract.test.ts packages/client/src/lib/pagination.test.ts packages/client/src/core/actions/flags.test.ts packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/flags/flags-admin-parity.test.ts packages/seeding/src/profiles/platform/flags-admin-language-pack.test.ts packages/seeding/src/profiles/platform/admin-registry-seed-data.test.ts` | 0 | 88 pass, 0 fail, 798 expect, 11 files |
| Merged-main typecheck | `bun run typecheck` | 0 | all workspaces clean |
| Merged-main lint | `bun run lint` | 0 | 3125 files, no problems |
| Merged-main contracts | `bun run check:contracts` | 0 after fix | wire-named declarations 0 (baseline 0); initial failure was the local FlagListRequest name |
| Client rename tests | `bun --no-env-file test packages/client/src/data/flags-contract.test.ts packages/client/src/core/actions/flags.test.ts` | 0 | 25 pass, 0 fail, 113 expect |
| Slice B focused (final additions) | `bun --no-env-file test` over contracts, cache, evaluation-cap/query/routes, bounded-reads, crud-list-count, and agent read-tools | 0 | 51 pass, 0 fail, 229 expect, 8 files (earlier 77 pass across 12 files before cleanup) |
| Slice B typecheck | `bun run typecheck` | 0 | all workspaces clean after explicit `FlagServiceWithCache` return type |
| Slice B lint | `bun run lint` | 0 | 3129 files, no problems |
| Slice B contracts | `bun run check:contracts` | 0 | wire-named declarations 0 |
| Slice B format | `bun run format:check` | 0 | 3199 files formatted |
| Full suite (before final cleanup) | `bun run test` | 0 | 9575 pass, 159 skip, 0 fail, 43848 expect, 1273 files |
| Final full verify on Slice B | `bun run verify` on `6f49d19a` | 0 | contracts, lint, format, typecheck clean; 9577 pass, 159 skip, 0 fail, 43858 expect, 1273 files in 228.34s |
| Merged-main per-merge gates | `bun run typecheck`; `bun run check:contracts`; `bun run lint`; focused flags tests | 0 | 139 pass, 0 fail, 962 expect, 19 files |
| Live flags walk | Playwright fallback on stack `8b0c6455` gen 24 | pass | 19/19 checks; screenshots under `docs/2026-12-29/walk-evidence/`; report `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md` |

## Evidence

- Stack at `dd85346e`: generation 19, api/edge/client healthy, HTTP 200 for API `/ready`, edge `/health`, client `/`; admin registry seed updated/published 9 panels, routes unchanged 42.
- Final live walk at `8b0c6455` generation 24: PASS 19/19 (toolbar, seeded row, hidden single-page pager, list+count, debounced/Enter search, no-match Clear, reload URL, Clear, status/type filters, Back preservation, zero API/console errors). See `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md` and three screenshots.
- Environmental notes: other sessions repeatedly ran resets/restarts/full tests in the same checkout; two earlier `bun run verify` runs had only timeout failures on unrelated repo-scan/CLI tests. A clean rerun after those jobs stopped passed. Concurrent admin-registry seeding briefly created duplicate navigation menus; the database was reset again, and the final live walk ran on a freshly seeded healthy stack.

## Blockers

- None.

## Resume here

> Round complete. `origin/main` is at `8b0c6455`, containing Slice A (`b03c85a1`), the contract-ratchet fix (`4633365f`), and Slice B (`6f49d19a`). Read `docs/2026-12-29/WALK-FLAGS-SLICE-AB.md` for live evidence. Slice C/D remain separate/unapproved; the Slice D RFC analysis in this worktree is not part of this round.
