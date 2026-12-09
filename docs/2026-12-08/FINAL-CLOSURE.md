# Final closure — backlog state, gates and walks (2026-12-09)

Merged SHA at closure: **`d289fe21`** (`main`). Stack: API `:3100`, edge `:8787`, client `:5173`, Postgres `:30432`,
S3 `:30900`, ClickHouse `:30124`, Redis `:30379`, ZITADEL `:8080`.

## Gates on the merged tree

| Gate | Result |
|---|---|
| `pnpm verify` (typecheck + biome + contracts + full vitest) | **exit 0 — 810 files, 5324 tests passed, 59 skipped** |
| `node scripts/verify-ui.mjs` | **6/6 ALL PASS** |
| **A5 money path** (re-walked on this SHA) | `/api/runtime/cart/start` **201** → addToCart **200** → checkout capability **200** with a real `cs_test_…` redirect → signed `checkout.session.completed` → **`paid`** → signed refund → **`refunded` rev 7** → invalid `addToCart` **400** |
| **G3 signup** (re-walked on this SHA) | signup **202** constant → verification link logged + mail delivered → verify **200** → status **ready** with all five steps `directory, identity, eval_account, layouts, **invite**` |

## F4 (six agents) — VERIFIED

`analyst`, `audience`, `site_builder`, `localization`, `ops`, `migration` all on one tool seam
(`mastra/tools/modules.ts` registration; `registry.ts` free of per-agent imports). Walks (`walk-f`, `walk-g`):
analyst/site_builder/migration/localization/ops **PASS**; audience apply **PASS** (`repeat-buyers-60d@v1`, `created_by`
set, no orphan, second apply 409) with its **membership tail environment-blocked** (anonymous submissions carry no
identified actor; `commerce.order.paid` cannot be emitted over HTTP) — recorded, not hidden.

Four walk-found defects fixed in L52 (+ migration **0059**: `aggregate_type`/`generate_aggregate_type` enum labels);
one more in **0060** (`audience_assignment_history.type_version`), which also closed the last L34 rename miss.

## Backlog — remaining rows are owner-only or owner-suspended

| Row | State | Exact owner action |
|---|---|---|
| **A6** | OPS | enable the scheduled sweeps on the deployment and confirm the schedule ran once |
| **C3** | OPS | supply real R2 bucket credentials, run the export, verify the object |
| **E5, E6, E7, G4** | SUSPENDED by owner (2026-12-05) | resume only if evals / enterprise / packs become business surfaces |
| **G2** | DEFERRED by owner (2026-12-08) | boot-request consolidation; client still makes three boot calls |
| **H1, H2, H4** | SKIPPED by owner (2026-12-09) | dev-only S3 policy/credentials and credential rotation; no rotation, no action |
| **W6, W11** | SKIPPED by owner (2026-12-08) | differential/promotion staging + preview-staging script runs |
| **E3 live observation, R-01/R-04** | DEFERRED by owner | re-scope if wanted |

Every other row is **VERIFIED** with its walk recorded in `docs/progress/WALKS.md` and the dated evidence files
(`WALK-A5-CUTOVER.md`, `WALK-G3-SIGNUP.md`, `walk-a.md` … `walk-g.md`).

## Recorded P2 items (not release blockers, all documented in ledgers)

- client agent-registry card posts a bare slug; a real fix needs `orgId` in `authSessionStatusSchema` (contract decision);
- `readAnalytics` has no delegator-grant check (pre-F4 editor path);
- W-F4-1 mock produces 2 site-builder drafts where the plan says 3 (mock shape, not a defect);
- `engine.define` authors no workflow document, so L52's "aggregate apply → workflow draft" premise was wrong (walk-g
  produced the workflow half through the translator + human routes);
- OBS: duplicate `layout/home/live` rows; rapid-reorder duplicate rows client-side; `forms` double-opt-in template gap;
  `init:nango:connect`/settings slug wipe (fixed by L47 + 0060 class).
