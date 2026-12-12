# Lead — vocabulary + publish-compiles (RFC-WORKFLOW-008)

**Status:** **done and committed** as `ff085419` on top of the previous `HEAD`.
**Owner:** lead · **Scope:** one change set (375 files), plus the documents it produced.

## What this lane did

1. **Vocabulary** (RFC-008 §1): `aggregate*` → `state_machine*`, `workflow_definitions` →
   `workflow_documents`, `translation`/`backfill`/`estate` → `compile*`, `document-computer` →
   `document-interpreter` (`interpretDocumentTransition`). The old naming ADR is superseded for these
   tables; the reason and the precedents are in the RFC and in `CONTEXT.md` (which now states only the
   current words).
2. **Publish compiles** (D1–D6): `state_machine_versions` carries `status`/`created_by`/
   `published_at`; `POST /api/runtime/definitions/:name/publish` compiles **that version only** through
   the RFC-005 lifecycle as the caller, refuses with 409 before writing, and a re-publish is `reused`.
   The seeder calls the route; there is **no compile CLI** (`packages/server/scripts/` deleted, no npm
   entry), so recovery is re-publish.
3. **Migrations squashed** to `0000_baseline.sql` (dev-only decision): the hand-written `pg_trgm` +
   `form_submissions_search_text` are in the baseline's prelude, and the trigram index the search
   actually reads is now declared in `schema.ts` so a regenerated baseline keeps it.
4. **ClickHouse process**: `packages/server/clickhouse/migrate.ts` next to the SQL, `--status` gate,
   the pre-existing `clickhouse-migrate` Job repointed, `dev:stack` preflight, and `/health` reports
   `analytics.schema`.
5. **Fixed while resetting the DB**: `upsertPublished` awaits async body builders; the seed CLI closes
   its pool and exits 0. Deleted `compile-run.ts` and `estate-measure.ts` (dead after the CLI went);
   the retention CronJob repointed to `packages/server/tools/check-retention-triggers.mts`.
6. **Two-axis review applied**: the vocabulary gate now scans the whole tree (and the live docs it
   caught are fixed), publish parses its body, the duplicate `unchanged` field is gone, the plan's
   fields are `stateMachine`/`stateMachineVersion`, and a test pins "no compile command survives".

## Evidence (commands actually run)

| Check | Result |
|---|---|
| `pnpm test` | **856 files passed, 5810 passed / 68 skipped, exit 0** |
| `pnpm -r typecheck` | exit 0 |
| `pnpm check` (biome) | clean |
| `pnpm check:contracts` | exit 0 |
| `pnpm test:deploy` | 90 pass / 0 fail |
| fresh `db:migrate` (scratch DB, then `app`) | 76/76 tables, 0 missing columns, 1 baseline |
| `seed:demo:full` | exit 0 — `cart v1 published: 13`, `inventory_reservation v1 published: 4` |
| live re-publish over HTTP | `{stateMachine:"cart", version:1, published:0, reused:13, refused:[]}` |
| browser walk (DSH sidebar) | storefront shows **1 item · Payment successful**, admin shell renders |
| `/health` | `analytics.schema {head:"0002_safe_upgrades", applied:2, total:2, pending:[]}` |

The payment was confirmed without Stripe: the checkout capability needs a live integration, so
`.dsh/scratch/synthetic-money-path.mts` performs the capability's two transitions and then sends the
provider's `checkout.session.completed` through `processProviderEventJob` — the function the webhook
route calls — against the real database and engine. The cart ends `paid` with `paymentRef` set. A real
Stripe webhook was never involved, which is the point.

## Recorded follow-ups (not done here)

- No publisher UI exists, so the client does not yet parse the publish response (RFC §5.6 partial).
- `planCompilation` (the whole-tenant form) has no production caller left.
- The ClickHouse journal read is duplicated between the analytics adapter and `clickhouse/migrate.ts`.
- The provider-correlation keys (`aggregateInstanceId`) stay as an external format by decision.

## Resume

Nothing pending in this lane. If the stack is cold: `pnpm dev:stack` restores API/edge/client (and runs
the ClickHouse schema step); the cluster port-forwards for ZITADEL `:8080`, ClickHouse `:30124` and S3
`:30900` are what a long-running session loses first.
