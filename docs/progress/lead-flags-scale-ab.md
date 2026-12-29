# lead-flags-scale-ab — flags at 1,000 (Slice A + Slice B)

**State:** Slice A merged; Slice B in progress
**Branch / SHA:** main @ b03c85a1 (Slice A); Slice B WIP on feat/flags-scale-ab @ 53197b15
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** flag list/count/evaluation/agent-read paths and their shared primitives
**Updated:** 2026-12-29T09:56:00Z

## Done

- Slice A server: shared flag filter normalizer/predicate builder (list, listPage, count), trimmed/escaped q, strict schemaId UUID-or-empty, q in cursor fingerprint, `GET /api/flags/count` with shared auth/filters, 1,050-row walk and cross-tenant tests.
- Slice A client: typed filter pager query with list+count in one generation, URL-owned q/status/type, debounced/immediate search, status/type/Clear toolbar, shared AdminListState empty/no-match states, First/Previous/Next pager hidden on one page, labels/catalog/seed/fr-CA parity.
- Slice A merged onto `main` at `b03c85a1` by cherry-pick; Slice B WIP was kept off `main`.
- Shared worktree was returned to `main` at `dd85346e`, admin registry re-seeded, and the stack restarted healthy at generation 19 / `dd85346e` per owner instruction. Wrangler's default registry path returned EPERM; the supervisor was started with `WRANGLER_REGISTRY_PATH=C:\Workspace\noname\.dsh\run\wrangler-registry`.
- Per-merge gate on `b03c85a1`: `bun run typecheck` exit 0; `bun run lint` exit 0; 88 focused flags tests pass across 11 files (798 expect). `bun run check:contracts` initially failed because client-local `FlagListRequest` counted as a wire-named declaration; renamed it to `FlagListFetch` (no wire contract change) and the gate now exits 0.
- Self-review note: the other uncommitted `rfc-slice-d` analysis/RFC belongs to a separate lane in this worktree and is not staged here.

## In flight

- Slice B is preserved on `feat/flags-scale-ab` @ `53197b15` (WIP, no verification yet): contract key caps, generic tenant TTL cache, active/by-key storage reads, service targeted/batch/cache paths, and agent read truncation/search. Tests are still to finish.

## Next

1. Rebase `feat/flags-scale-ab` onto current `main` (Slice A already merged), then finish and test Slice B.
2. Run full gates, self-review both axes (Standards + Spec), merge Slice B to main, restart the stack at the merged SHA with the workspace Wrangler registry path, and live-verify.

## Decisions

| Date | Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-29 | Flag list/count predicate ownership | (A) duplicate conditions in `listPage` and `count`; (B) one adapter predicate builder used by `list`, `listPage`, `count`, plus one in-memory matcher for the mock. Precedent: Django QuerySet reuse and Rails relation scopes, where count and list derive from the same relation. | **B** | Count and page totals must be the same query semantics; duplicated predicates drift when a filter is added. Rollback: revert the single commit. |
| 2026-12-29 | Client page total | (A) add `total` to the wire page (forbidden: page contract unchanged); (B) separate count request mirrored by the component; (C) extend the shared `CursorPager` with an optional `fetchTotal` executed in the same generation as the page. Precedent: Relay connections return a count separately while the cursor connection stays strict. | **C** | Keeps the page contract strict, makes stale count responses impossible by generation/abort, and lets other admin lists adopt the same primitive. Rollback: revert the commit. |
| 2026-12-29 | Per-tenant active-flag evaluation cache | (A) per-request full read; (B) process cache without invalidation; (C) generic single-flight tenant TTL cache invalidated by flag events + direct write invalidation. Precedent: LaunchDarkly/Unleash SDK flag stores with background refresh and explicit invalidation. | **C** | Removes the per-request full roster read while keeping updates promptly visible; TTL is the safety net for missed events. Rollback: revert the commit. |

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Slice A focused tests | `bun --no-env-file test packages/contracts/src/flags-routes.test.ts packages/server/src/domains/flags/http/routes/crud-list-count.test.ts packages/server/src/domains/flags/http/routes/crud-pagination.test.ts packages/server/src/domains/flags/adapters/bounded-reads.test.ts packages/client/src/data/flags-contract.test.ts packages/client/src/lib/pagination.test.ts packages/client/src/core/actions/flags.test.ts packages/client/src/admin/components/flags/FeatureFlagsAdmin.test.tsx packages/client/src/admin/components/flags/flags-admin-parity.test.ts packages/seeding/src/profiles/platform/flags-admin-language-pack.test.ts packages/seeding/src/profiles/platform/admin-registry-seed-data.test.ts` | 0 | 88 pass, 0 fail, 798 expect, 11 files |
| Merged-main typecheck | `bun run typecheck` | 0 | all workspaces clean |
| Merged-main lint | `bun run lint` | 0 | 3125 files, no problems |
| Merged-main contracts | `bun run check:contracts` | 0 after fix | wire-named declarations 0 (baseline 0); initial failure was the local FlagListRequest name |
| Client rename tests | `bun --no-env-file test packages/client/src/data/flags-contract.test.ts packages/client/src/core/actions/flags.test.ts` | 0 | 25 pass, 0 fail, 113 expect |

## Evidence

- Stack at `dd85346e`: generation 19, api/edge/client healthy, HTTP 200 for API `/ready`, edge `/health`, client `/`; admin registry seed updated/published 9 panels, routes unchanged 42.
- Full Slice B / merged-main live walk still pending.

## Blockers

- None.

## Resume here

> `main` has Slice A at `b03c85a1` plus the local-name contract fix. Rebase `feat/flags-scale-ab` onto `main`, read this ledger and the owner's Slice B specification, and continue from `53197b15` by finishing the in-progress cache/evaluation/agent-read tests. Run targeted tests, then full gates, self-review, merge, and live walk.
