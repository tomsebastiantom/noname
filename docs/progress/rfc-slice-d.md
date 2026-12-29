# Slice D trust and lifecycle — RFC + implementation

**State:** implementation complete in working tree; application `verify` and build green; commit + live walk pending
**Branch / base:** `main` at `8e451d24` (local, includes merged L157); implementation uncommitted
**Owns:** `docs/2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md`, the 2026-12 README entry, this ledger
**Updated:** 2026-12-29T11:10:00-05:00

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
- Application `bun run verify`: 9,437 pass / 159 skip / 0 fail across 1,272 files; contracts,
  lint (3,141 files), format (3,211 files) and all package typechecks green. Log:
  `.dsh/scratch/2026-12-29-slice-d/verify-app-2.log`.
- Production `bun run build`: all packages exit 0; log
  `.dsh/scratch/2026-12-29-slice-d/build-2.log`.

## Resume

Next: commit only this task's paths, reset+migrate+seed so the seeded layouts carry the new required
labels, restart the stack on the new head, and run the live flags/content walk
(edit → filtered history → preview with zero new evaluation rows → archive/unarchive →
explicit activation/publish → owner/usage/stale). Then push and record evidence. Start from
`8e451d24` plus the working tree; read
`docs/2026-12-28/RFC-SLICE-D-TRUST-AND-LIFECYCLE.md`.
