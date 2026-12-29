# Slice D trust and lifecycle — RFC + implementation

**State:** implemented, committed, application `verify` + build green, live walk completed with fixes
**Branch / base:** `main` at `4717a68c` (shared tree; other lanes also committed during this work)
**Owns:** `docs/2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md`, the 2026-12 README entry, this ledger
**Updated:** 2026-12-29T15:40:00-05:00

## Decision reached

- Edit history is domain-owned; no central polymorphic history table and no cross-domain endpoint.
- Security `AuditWriter`, outbox/business events, and request logs are not Slice D history.
- Content/layout history uses the existing `document_ops`: make its append mandatory and atomic
  with the state write, record the resulting draft revision/source publish revision, expose the
  existing ops read with common filters. Do not add a `document_revisions` table.
- Current localized `document_publications` slices are current live state, not immutable history;
  `document_versions` is the generic whole-document publish snapshot.
- Flags get `flag_revisions` with full immutable snapshots; evaluations remain a separate stream
  and keep the no-subject-key privacy boundary.
- Preview uses the production evaluator and trusted context resolver, with no writes.
- Unarchive lands flags in `inactive` and documents in `draft`; activation/publish is separate.
- Owner is explicit, usage is domain-specific, stale is derived and never triggers automatic
  lifecycle actions.

## Evidence

- Read the flags schema/entity/service/evaluation and content/layout `documents` schema,
  `document_ops` write paths, `document-op-payload`, and the publish/version publication paths.
- OSS comparison in the RFC cites Contentful, LaunchDarkly, Flagsmith, Unleash, and Directus
  primary documentation.
- Migration `0036_motionless_william_stryker.sql` applied to remote Postgres using the root
  `DATABASE_URL`: `flag_revisions`, flag/document owner columns, flag/evaluation revision columns,
  and document-op draft/source revision columns.
- Flags: immutable revisions appended in the same transaction as create/update/archive/unarchive/
  owner change; filtered history route; lifecycle/usage/stale; write-free subject preview with
  trusted server audience membership resolution; unarchive lands in `inactive`.
- Documents: content/layout create/update/publish now pass history ops into the state
  transaction; existing `document_ops` is the edit history; filters on the existing ops route;
  lifecycle/usage/stale, unarchive-to-draft, owner transfer. No `document_revisions` table.
- Shared client contracts + `ResourceHistoryPanel` mounted in FlagDetail and ContentEntryEditor;
  flags detail now uses preview instead of the write-producing evaluation endpoint.
- Focused servers: 96 flags/route tests pass; 23 document history/trust tests pass.
- Focused client: flags/content tests pass; client typecheck 0 errors.
- Host/infra CLI tests are no longer part of the application verify gate: `bun run test` covers
  `packages`, `bun run test:scripts` covers `scripts`. The `scripts/dev-cli.test.mjs` lease test
  passed alone (1.3s) but had timed out inside a parallel full run.
- Flags/content implementation commits: `a3e25480` (Slice D), `0c8b40e8` (history refresh after
  save + order-insensitive jsonb diff), `94449255` (changed-field filter), `c623aadb` (explicit
  Activate after unarchive), `2104b33e` (document lifecycle timestamp), `bd27448c` (content
  publish source revision + owner refresh), `fa9048ef` (skip data-identical content revisions),
  `05a64041` (newest-first content history + entry refresh after owner change), `00ee7b5b`
  (implicit default replay order). `3cb078f0` removed the misplaced server root-config test.
- Live walk via `internal_browser_*` in `docs/2026-12-29/WALK-SLICE-D.md`; stack generation 33
  started at `94449255`, later fixes loaded by watchers; fresh reset done. Final stack restart was
  generation 35 at `c86d5e62`; reopening the sidebar guest after that restart returned "no page
  appeared within 10 s" while API/edge/client and client proxy were 200, so no post-restart smoke.
- Final application `bun run verify` (after `00ee7b5b`): **9,446 pass / 160 skip / 0 fail** across
  1,273 files; contracts, lint (3,144 files), format (3,214 files) and all typechecks green. Log:
  `.dsh/scratch/2026-12-29-slice-d/verify-final2.log`.
- Production `bun run build` on working-tree `4717a68c`: all packages exit 0; log
  `.dsh/scratch/2026-12-29-slice-d/build-final.log`.
- The shared checkout has a concurrent writer; the lifecycle fix was recommited excluding their
  staged runtime-cache renames (`2104b33e`). Their later flags/analytics commits are in HEAD but
  were not authored or reviewed here.

## Resume

Next: owner review of the remaining gaps in `docs/2026-12-29/WALK-SLICE-D.md` (LayoutEntryAdmin
not wired to the shared panel; no content archive route/UI; publish scope not shown in the panel),
then re-run the live walk on a clean head. After a stack restart the sidebar guest failed to
attach ("no page appeared within 10 s") although `bun run env status --json` reported all services
healthy and `/health` + `/api/tenants/resolve/yogastore` returned 200; reopen the DSH Browser tab
before retrying. Start from `4717a68c`; read
`docs/2026-12-29/WALK-SLICE-D.md`.
