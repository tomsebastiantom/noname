# lead-flags-scale-ab — flags at 1,000 (Slice A + Slice B)

**State:** in flight
**Branch / SHA:** feat/flags-scale-ab @ 7f6d5fcd
**Wave:** owner-directed follow-up to admin UX rollout
**Owns:** flag list/count/evaluation/agent-read paths and their shared primitives
**Updated:** 2026-12-29T09:22:00Z

## Done

- Slice A server: shared flag filter normalizer/predicate builder (list, listPage, count), trimmed/escaped q, strict schemaId UUID-or-empty, q in cursor fingerprint, `GET /api/flags/count` with shared auth/filters, 1,050-row walk and cross-tenant tests.
- Slice A client: typed filter pager query with list+count in one generation, URL-owned q/status/type, debounced/immediate search, status/type/Clear toolbar, shared AdminListState empty/no-match states, First/Previous/Next pager hidden on one page, labels/catalog/seed/fr-CA parity.
- Self-review note: the other uncommitted `rfc-slice-d` analysis/RFC belongs to a separate lane in this worktree and is not staged here.

## In flight

- Slice B: active-flag cache/invalidation, targeted key lookup, batch-once evaluation, contract key caps, and agent read truncation/search.

## Next

1. Implement and test Slice B in the owned files.
2. Run full gates, self-review both axes (Standards + Spec), then merge to main and live-verify.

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

## Evidence

- Pending.

## Blockers

- None.

## Resume here

> Branch from `21faaa61`. Read the owner's Slice A/B specification. Start at `packages/contracts/src/flags.ts`, `packages/server/src/domains/flags/`, and `packages/client/src/core/actions/flags.ts`. Run targeted `bun --no-env-file test ...` then the repo gates.
