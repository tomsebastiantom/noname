# L93 — Standards final delta review

**Reviewer:** review-l93-standards (signed) · **Date:** 2026-12-25
**Lane:** L93 · **Branch:** `lane/L93` · **Previous pin:** `73322fbc` · **Final pin:** `c93e87739ffcb433a9ef7bc79f7dc056caefc6b5`
**Documents read:** the earlier Standards review and delta review, [`REVIEW-L93-STANDARDS.md`](./REVIEW-L93-STANDARDS.md),
[`REVIEW-L93-STANDARDS-DELTA.md`](./REVIEW-L93-STANDARDS-DELTA.md), the `73322fbc..c93e8773` diff (source, tests, progress doc).
**Scope:** This final micro-delta only. No source or test file was modified; this file is the only file written.

## Verdict

**PASS** — the final delta closes the last two hardcoded Access URL observations and adds no new findings.

## What the delta does

- `packages/server/src/composition/admin-overview.ts:19` imports `ACCESS_ROUTE_PATHS` from `@noname/layout-defaults` and replaces the three team-data link literals at `:369`, `:419` and `:421` with `ACCESS_ROUTE_PATHS.people`. The server package already depends on `layout-defaults`, and the resolved URL is unchanged (`/admin/settings/access`).
- `packages/seeding/src/profiles/platform/index.ts:1` imports the same constant; the seed console's Access/Team URLs at `:345-346` now interpolate `ACCESS_ROUTE_PATHS.people` / `ACCESS_ROUTE_PATHS.teams` instead of duplicate literals. Resolved output is unchanged.
- `docs/progress/L93.md` records the delta outcomes, the fresh reset + seed precondition and residuals; the stated Standards delta result matches the signed delta review. No other source or test file changed in this delta.

## Verification

Reproduced at `HEAD = c93e87739ffcb433a9ef7bc79f7dc056caefc6b5`:

- `pnpm vitest run packages/server/src/composition/admin-overview.test.ts` — **1 file, 11 tests passed** (the overview's expected hrefs still resolve through the constant).
- `node_modules/.bin/biome.cmd check packages/server/src/composition/admin-overview.ts packages/seeding/src/profiles/platform/index.ts` — **Checked 2 files, no fixes applied**.
- `git status --short` before writing this file: clean working tree; no tracked source/test modified by this reviewer.
- Diff inspection: both source changes are pure constant substitutions; no logic, authority, schema, catch or cast changed. No new dead code or stale reference introduced.

Trusted/not rerun: the lane's broader scoped gates (16-file and 4-file runs, typecheck, Biome, contracts, surface) remain as recorded in `docs/progress/L93.md`; full `pnpm verify`, `pnpm -r build`, fresh reset + seed and the live 1440/375 browser walk remain coordinator-owned and were not run here. No shared stack, seed or reset was touched.

## Notes

- With this delta the Access URL literals in the product code are unified behind `ACCESS_ROUTE_PATHS`; the prior non-blocking observation about server overview literals is closed.
- The fresh-reset release precondition and the pre-existing residuals recorded in `docs/progress/L93.md` are unchanged by this micro-delta and do not block Standards.
