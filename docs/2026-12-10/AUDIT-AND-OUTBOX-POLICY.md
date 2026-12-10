# Policy — audit vs outbox

**Status:** accepted · **Date:** 2026-12-10 · **RFC:** [shared audit primitive](RFC-SHARED-AUDIT-PRIMITIVE.md) ·
**Call-site plan:** [AUDIT-CALL-SITE-MIGRATION.md](AUDIT-CALL-SITE-MIGRATION.md)

This is the one-page rule a feature owner applies before adding audit or an outbox.

## The rule

> **State is always transactional. Audit is a product requirement. Outbox is only for events that must cross a system boundary.**

Audit and outbox are not alternatives:
- **Audit** = “who changed what, before/after, when” — a local record.
- **Outbox** = “another system must eventually receive this fact” — delivery with retries.

## Tiers

| Tier | Definition | Examples | Mechanism |
|---|---|---|---|
| **0 — self-service** | Person changes their own non-security profile/preference | Avatar upload/delete, display name, theme | State transaction; structured log. Optional best-effort audit. No outbox. |
| **1 — admin / security / privacy** | Privileged actor changes tenant-wide security/privacy/access/identity | Avatar visibility, SSO config, MFA policy, site domain, roles, deactivation | `AuditWriter.auditInTransaction` in the **same transaction as local state**. Fail closed. No outbox. |
| **2 — integration event** | Another system/service must eventually receive a fact | Document publish/retire, order paid, tenant provisioned, webhook | Transactional outbox + idempotent consumer. |
| **3 — regulated evidence** | Legal/compliance retention/export/immutability | Financial/legal audit trail | Tier 1 audit + retention/export policy; outbox only for downstream systems. |

## Decision questions

1. Is the actor an admin/security/privacy role changing shared state? → Tier 1.
2. Is it a person changing only their own non-security data? → Tier 0.
3. Does a system **outside this database** need the fact? → Tier 2 outbox.
4. Can the local state and audit be written in one transaction? → Do that; no outbox.
5. Is the state an **external side effect** (IdP, Stripe, email, registry)? → A DB transaction cannot make it atomic. Decide compensation or post-write outbox explicitly; do not claim transactional audit.
6. Who reads the audit, and for how long? No answer → don’t build a durable audit.

## Current implementation status

- **Avatar visibility (Tier 1):** settings + audit in one tenant-settings transaction via
  `AuditWriter.auditInTransaction`. No `auth.audit` outbox producer, no worker subscription.
- **Avatar photo upload/delete (Tier 0):** best-effort direct audit; failure is logged; the action succeeds.
- **Role change (Tier 1, external):** **not migrated.** The role is written to ZITADEL; a Postgres transaction
  cannot roll it back. It keeps the post-write audit and the known gap until a compensation/outbox design exists.
- **Documents (Tier 2):** outbox unchanged; this is the real integration-event producer.

## External-side-effect rule

Do **not** use `auditInTransaction` for an action whose real state is external:

- If audit fails after the external call, the external state is already changed; the DB transaction rolls back only
  the audit.
- Current choice is **Option A: post-write audit with the gap documented**.
- Deferred options, with feasibility and pickup IDs, are in
  [AUDIT-CALL-SITE-MIGRATION.md §4](AUDIT-CALL-SITE-MIGRATION.md#4-external-action-options-pick-up-later):
  - **B — compensation** (role/deactivate only; impossible for password/MFA/email),
  - **C — outcome outbox** (release/provisioning/notifications; crash window),
  - **D — two-phase intent/outcome** (purge/provisioning sagas; new reconciler).
- Record which option was chosen; never describe it as atomic.

## Retention, export, failed attempts

- No retention/purge job is implemented; audit rows are retained indefinitely (accepted gap).
- Platform audit export already supports NDJSON; tenant-scoped export is `AUDIT-RET-1`.
- Failed attempts are **not audited by default**; opt in only for security-sensitive refusals with
  `outcome: "refused"` (`AUDIT-FAIL-1`).

## Code map

- `packages/server/src/kernel/audit/ports.ts` — `AuditEvent`, `AuditWriter`, `AuditExecutor`.
- `packages/server/src/domains/evidence/audit-writer.ts` — evidence mapping, direct and transactional writers.
- `packages/server/src/domains/evidence/adapters/postgres.ts` — `appendAudit(tx, input)` shared by both paths.
- `packages/server/src/domains/auth/http/routes/config.ts` — Tier 1 visibility example.
- `packages/server/src/kernel/outbox/*` — Tier 2 only.
