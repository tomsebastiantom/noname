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

## Known gaps

- Other local Tier 1 actions (site-domain, agent kill switch, forms publish/delete, flags) are still post-write
  or use their own audit sinks; migrate only after a transaction boundary exists.
- External actions (ZITADEL lifecycle, provisioning, release registry, capabilities) need compensation or outbox.
- Audit retention/export, failed-attempt auditing, and the action catalog beyond the policy doc are open.
- No manual browser walk for this server-only change; full gate + route tests are the evidence.

## Resume

Start from the final commit reported with this file’s handoff. Next safe migration is a **local DB Tier 1**
action with an existing transaction (`site-domain` or agent kill switch), not a ZITADEL action. Re-run:

```powershell
pnpm verify
```

DB-gated audit rollback:
```powershell
$env:DATABASE_URL='postgres://noname:noname_dev@127.0.0.1:30435/app'
npx vitest run packages/server/src/domains/evidence/adapters/audit-transaction.integration.test.ts
```
