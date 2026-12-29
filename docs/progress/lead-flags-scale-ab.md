# lead-flags-scale-ab — flags at 1,000 (Slice A + Slice B)

**State:** Slice A merged; Slice B implemented, final full verify + merge pending
**Branch / SHA:** feat/flags-scale-b (Slice A on main @ 4633365f); Slice B WIP replayed from 53197b15
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** flag list/count/evaluation/agent-read paths and their shared primitives
**Updated:** 2026-12-29T10:18:00Z

## Done

- Slice A server: shared flag filter normalizer/predicate builder (list, listPage, count), trimmed/escaped q, strict schemaId UUID-or-empty, q in cursor fingerprint, `GET /api/flags/count` with shared auth/filters, 1,050-row walk and cross-tenant tests.
- Slice A client: typed filter pager query with list+count in one generation, URL-owned q/status/type, debounced/immediate search, status/type/Clear toolbar, shared AdminListState empty/no-match states, First/Previous/Next pager hidden on one page, labels/catalog/seed/fr-CA parity.
- Slice A merged onto `main` at `b03c85a1` by cherry-pick; Slice B WIP was kept off `main`.
- Shared worktree was returned to `main` at `dd85346e`, admin registry re-seeded, and the stack restarted healthy at generation 19 / `dd85346e` per owner instruction. Wrangler's default registry path returned EPERM; the supervisor was started with `WRANGLER_REGISTRY_PATH=C:\Workspace\noname\.dsh\run\wrangler-registry`.
- Per-merge gate on `b03c85a1`: `bun run typecheck` exit 0; `bun run lint` exit 0; 88 focused flags tests pass across 11 files (798 expect). `bun run check:contracts` initially failed because client-local `FlagListRequest` counted as a wire-named declaration; renamed it to `FlagListFetch` (no wire contract change) and the gate now exits 0.
- Slice B implementation: contract caps on both flagKeys/keys aliases; generic `TenantTtlCache` (single-flight, TTL, generation-fenced invalidation); storage `listActive`/`listActiveByKeys`; targeted one-query evaluation, batch-once load/evaluation, write+event cache invalidation, and a 30s safety TTL; agent `readFeatureFlags` now searches and returns `{count,total,truncated,flags}` instead of a silent capped read. Removed the unused bounded `FlagStorage.list` path.
- Self-review: Slice B spec walk found and fixed the service return typing regression, stray patch markers in a replayed test, agent fixture page shape, agent q trimming, an unused cache `clear()`, and duplicated adapter active/order helpers. Full verify is the remaining gate.
- Self-review note: the other uncommitted `rfc-slice-d` analysis/RFC belongs to a separate lane in this worktree and is not staged here.

## In flight

- Slice B is implemented on `feat/flags-scale-b`; final full `bun run verify` and merge are next.

## Next

1. Commit Slice B, run full `bun run verify`, merge to main, restart the stack at the merged SHA with the workspace Wrangler registry path, and live-verify.
2. Record final evidence and push.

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

## Evidence

- Stack at `dd85346e`: generation 19, api/edge/client healthy, HTTP 200 for API `/ready`, edge `/health`, client `/`; admin registry seed updated/published 9 panels, routes unchanged 42.
- Final full `bun run verify`, merged-main per-merge gates + live walk still pending.

## Blockers

- None.

## Resume here

> `main` has Slice A at `b03c85a1` plus the local-name contract fix `4633365f`. This branch `feat/flags-scale-b` has Slice B implemented and focused gates green. Next: commit, run `bun run verify`, merge, restart the stack at the merged SHA with `$env:WRANGLER_REGISTRY_PATH='C:\Workspace\noname\.dsh\run\wrangler-registry'`, run per-merge gates and live walk, then record evidence.
