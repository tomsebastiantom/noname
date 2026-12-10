# Shared audit primitive — progress

**Status:** implemented (local-visibility slice); role/external migration deliberately deferred
**Date:** 2026-12-10 · **Head:** `6b93b7c3`
**Full gate:** `pnpm verify` = 857 files / 5821 tests passed, 21 skipped, exit 0.
**RFC:** [RFC-SHARED-AUDIT-PRIMITIVE.md](../2026-12-10/RFC-SHARED-AUDIT-PRIMITIVE.md)
**Policy:** [AUDIT-AND-OUTBOX-POLICY.md](../2026-12-10/AUDIT-AND-OUTBOX-POLICY.md)

## State

- `AuditWriter` port in `packages/server/src/kernel/audit/ports.ts`.
- Evidence `auditInTransaction` extracted from `audit`; same hash chain/advisory lock.
- Visibility settings + audit in one tenant-settings transaction; `auth.audit` outbox producer and worker
  subscription removed.
- Profile photo audit remains best-effort; no outbox.
- Role change was briefly migrated and then **reverted**: its state is a ZITADEL write, so a Postgres audit
  transaction cannot roll it back. The review caught this; it is now documented as external/post-write.
- `AuditInTransaction` is required on `EvidenceService` (no compatibility optionality).

## Evidence

- `audit-writer.test.ts`: envelope mapping, direct/transactional calls, late-bound sink.
- `audit-transaction.integration.test.ts` (DB-gated): audit row rolls back with caller tx; commits with it.
- `config.test.ts`: visibility audit is called on the settings transaction; no writer → 503; audit failure → 500;
  no same-policy write.
- `team-lifecycle.test.ts`: role change remains post-write (no false atomic claim).
- `bootstrap-size`: 992 ratchet preserved.

## Known gaps and deferred options

The full matrix, all four external mechanisms (A post-write, B compensation, C outcome outbox, D intent/outcome),
and pickup IDs are in [AUDIT-CALL-SITE-MIGRATION.md](../2026-12-10/AUDIT-CALL-SITE-MIGRATION.md).

- Local Tier 1 still to migrate: agent kill switch (`AUDIT-LOCAL-1`), site-domain (`AUDIT-LOCAL-2`), forms
  publish/delete (`AUDIT-LOCAL-3`); flags only if audited (`AUDIT-LOCAL-4`).
- External actions stay **Option A — post-write** now: auth lifecycle (`AUDIT-EXT-1`), provisioning/purge
  (`AUDIT-EXT-2`), release registry (`AUDIT-EXT-3`), capability/MCP (`AUDIT-EXT-4`). B/C/D are documented,
  not implemented.
- Request-context adapter (`AUDIT-CTX-1`) and full admin live walk (`AUDIT-WALK-1`) are open.
- Retention/export (`AUDIT-RET-1`) and failed-attempt policy (`AUDIT-FAIL-1`) are policy-only placeholders.
- No manual browser walk for this server-only change; full gate + route tests are the evidence.

## Resume

Start from the final commit reported with this file’s handoff. The next safe migration is a **local DB Tier 1**
action (`AUDIT-LOCAL-1` agent kill switch or `AUDIT-LOCAL-2` site-domain), not a ZITADEL action. Re-run:

```powershell
pnpm verify
```

DB-gated audit rollback:
```powershell
$env:DATABASE_URL='postgres://noname:noname_dev@127.0.0.1:30435/app'
npx vitest run packages/server/src/domains/evidence/adapters/audit-transaction.integration.test.ts
```
