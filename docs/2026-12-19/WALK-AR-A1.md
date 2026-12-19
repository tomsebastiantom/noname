# W-AR-A1 — shared run tree, authority snapshot, budget envelopes

**Date:** 2026-12-19
**Row:** AR-A1 (workstream A, first slice)
**Merged revision:** `76cc0935` (`l61-merged`; lane `lane/L61` tip `86892a47`; base `80b63b0e`)
**Status:** **BUILT (walk owed — shared Postgres)** — ephemeral Postgres proof passed on the merged
revision; the shared-DB migration/walk could not run because the Debian host is unreachable.

## Evidence run by coordinator on the merged revision

| Check | Command | Result |
|---|---|---|
| Migration from scratch (embedded Postgres 17) | `node .dsh/scratch/pgtest/run.mjs` | migrate entrypoint exit 0; backfill/replay/cycle tests inside; `run-tree.integration.test.ts` **24/24 passed** |
| Scoped unit + contract-check tests | `pnpm exec vitest run packages/server/src/domains/run-tree packages/server/src/platform/silent-catch.test.ts packages/server/src/migration-journal.test.ts packages/server/src/schema-lists.test.ts packages/server/src/migration-index-safety.test.ts` | **31 passed, 24 skipped** (DB-gated integration skipped without `DATABASE_URL`) |
| Server typecheck | `pnpm --filter @noname/server typecheck` | exit 0 (lane; also `pnpm -r typecheck` exit 0 on merged main) |
| Workspace typecheck | `pnpm -r typecheck` | exit 0 |
| Drizzle schema parity | `pnpm --filter @noname/server db:check` | exit 0 (lane/reviewer) |
| Deploy checks | `pnpm check:deploy`, `pnpm test:deploy` | exit 0 |
| Full verify | `pnpm verify` | **blocked at `check:contracts`: wire-named interfaces 42 vs baseline 18** — reproduced identical on base `80b63b0e`, so pre-existing and not from AR-A1 |
| Biome | `pnpm check` | **293 pre-existing errors**; output contains no `run-tree`/`run_refs`/`budget_` match (save: `.dsh/scratch/biome-check-after-a1.txt`) |
| Full test | `pnpm test` | first run: 6526 passed / 1 failed (`silent-catch.test.ts`, caused by bare catch in `checkRunCapability`); fixed by lane commit `86892a47` (now reports cause and fails closed); scoped re-run green. Final full re-run: see result below |

**Dual review:** first standards + spec reviews FAIL (maxDepth widening, global backfill test on
shared DB, child grant override, partial agent identity, missing edge tests, tx composability,
backfill orphan/cycle loss); lane fix `363b1ec3`; both delta reviews PASS; after merge the full
test found one silent catch, fixed in `86892a47` / merged `76cc0935`.

Full re-run result on `76cc0935`: **968 passed | 23 skipped (991 files), 6527 passed | 101
skipped (6628 tests), exit 0** — re-run after the silent-catch fix.

## Not proved / environment limit

- **Shared Postgres was not migrated.** `DATABASE_URL` points at `192.168.2.16:30432`;
  `Test-NetConnection` was `False` (ping false). No Rancher fallback was started. The 24
  DB-gated integration tests therefore did not run against the shared DB; they ran against the
  embedded Postgres 17 harness on the merged main tree (scoped, disposable data). The migration
  was edited in place before merge (`0018_run_tree_budget_envelopes`); confirm no shared/staging
  DB ever applied the earlier `b47aa486` version. If one did, add a follow-up migration.
- **No production handler calls `createRunRef` yet.** A1 is a foundation helper; AR-B1 owns
  wiring pre-existing workflow start and agent-task creation. No live user-facing walk yet.
- No reservation TTL/sweeper yet (C/D/F must release on cancel/error or add one); no retention
  for `run_refs` yet (platform lifecycle/F); old/in-flight runs keep `effective_caps = NULL` and
  fail closed; no multi-process/pool stress beyond the embedded-PG concurrency tests.
- Full `pnpm verify` cannot be green until the pre-existing contract-check baseline drift
  (42 vs 18) and pre-existing biome errors are dealt with by their owners; `pnpm verify` was not
  edited to mask them.

## Next

Bring the Debian host up (owner/coordinator), run `pnpm --filter @noname/server db:migrate` with
the real `DATABASE_URL`, then run the DB-gated integration suite with `DATABASE_URL` set, and
flip this row to VERIFIED. Then proceed with wave 2 (AR-B1 + AR-E1 when contracts allow).
