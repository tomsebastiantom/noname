# lead-ci-platform-admin-cursor — CI verify:db platform-admin cursor fix

**State:** merged
**Branch / SHA:** main @ c35e9c4b
**Wave:** CI red-gate fix
**Owns:** `packages/server/src/domains/platform-admin/service.ts`, `packages/server/src/domains/platform-admin/service.test.ts`, this ledger
**Updated:** 2026-12-26T15:38:00-05:00

## Root cause

`createPlatformAdminService` called `resolveCodec()` while building the `pageFromRows` options for
`listPanels`/`listRoutes`/`listVersions` (`platform-admin/service.ts:892,1050,1375`). That resolves
`PAGINATION_CURSOR_KEYS` eagerly even when no cursor is needed (first or final page), contrary to the
pagination contract ("a first/final page with no cursor never requires key material"). The CI
`verify-db` job sets only `DATABASE_URL`, so the three platform-admin DB tests failed with
`CursorConfigurationError`. The integration test itself was correct; the service violated the lazy-codec
design already used by integrations/extension-install/preview.

## Done

- Added a closure-scoped `lazyCodec` in `createPlatformAdminService` that resolves the injected or
  env codec only on `encode`/`decode`, and passed it to all three `pageFromRows` calls. `service.codec()`
  itself remains lazy through the same wrapper-friendly path.
- Added two `service.test.ts` regressions:
  - first/final panel, route and version pages work with `PAGINATION_CURSOR_KEYS` cleared;
  - a next-page encode with missing keys still fails loudly naming `PAGINATION_CURSOR_KEYS`.

## Gates

| Gate | Command | Exit | Counts |
|---|---|---|---|
| Platform-admin unit/route/admin-language | `pnpm exec vitest run packages/server/src/domains/platform-admin/service.test.ts packages/server/src/domains/platform-admin/http/routes.test.ts packages/server/src/domains/platform-admin/admin-language.test.ts packages/server/src/domains/platform-admin/http/admin-language-routes.test.ts` | 0 | 4 files / 77 tests passed |
| Parent failure proof (new regression only, service.ts stashed) | `pnpm exec vitest run packages/server/src/domains/platform-admin/service.test.ts -t "without cursor key material|fails loudly when a next-page cursor"` | 1 | 1 failed (first/final page), 1 passed (loud failure) — `CursorConfigurationError` at `resolveCodec` |
| Real Postgres, only `DATABASE_URL` set (no cursor env; matches CI) | `pnpm exec vitest run packages/server/src/domains/documents/adapters/platform-admin.integration.test.ts` | 0 | 1 file / 5 tests passed |
| Server typecheck | `pnpm --filter @noname/server typecheck` | 0 | clean |
| Biome | `pnpm exec biome check packages/server/src/domains/platform-admin/service.ts packages/server/src/domains/platform-admin/service.test.ts` | 0 | 2 files, no fixes |
| GitHub CI on `c35e9c4b` | `gh run watch 52006162969 --exit-status` | 0 | `verify` 7m41s ✓ and `verify-db` 1m4s ✓ (both jobs; previous failing job `verify-db` now green) |

## Decisions

| Date | Decision | Options considered | Chosen | Why | Rollback |
|---|---|---|---|---|---|
| 2026-12-26 | Lazy cursor codec in platform-admin service | (a) inject a test codec in the DB test; (b) set `PAGINATION_CURSOR_KEYS` in CI; (c) make `pageFromRows` codec lazy in service | (c) | Root cause was eager key resolution on pages needing no cursor; matches repo precedent (integrations/extension/preview) and keeps DB tests runnable with only `DATABASE_URL`. (a)/(b) hide the defect. | Revert the three `codec:` arguments to `resolveCodec()` and remove the two new tests |

## Evidence

- Reproduced parent failure locally with `PAGINATION_CURSOR_KEYS=""`: `listPanels` threw
  `CursorConfigurationError` from `service.ts:374`.
- Real Postgres integration file ran with `DATABASE_URL` loaded from `.env`, cursor env removed from the
  child process, and passed 5/5.
- No live browser walk: this is a server-internal cursor fix with no surface change.

## Blockers

- none

## Resume here

> Complete. CI run `52006162969` on `main @ c35e9c4b` is green in both jobs. No further code work is
> pending for this fix.
