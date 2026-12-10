# Audit call-site migration — decision and backlog

**Status:** decision recorded; local migrations pending, external actions intentionally post-write
**Date:** 2026-12-10
**Code head:** `aa82d204` · **RFC:** [RFC-SHARED-AUDIT-PRIMITIVE.md](RFC-SHARED-AUDIT-PRIMITIVE.md) ·
**Policy:** [AUDIT-AND-OUTBOX-POLICY.md](AUDIT-AND-OUTBOX-POLICY.md) · **Ledger:** [SHARED-AUDIT.md](../progress/SHARED-AUDIT.md)

## 1. Decision

**Do not migrate every audit call site to `auditInTransaction`.**

- **Local Postgres admin state** → `AuditWriter.auditInTransaction`. State and audit commit or roll back together.
- **External side effects** (ZITADEL, registry, email, capability execution) → **Option A now: post-write audit,
  gap documented.** A database transaction cannot roll back the external write.
- **Self-service / record-only** → log or best-effort audit. No outbox.

This is deliberate. A blanket migration would reintroduce the review finding that reverted the role “proof.”

## 2. Why “all call sites” is the wrong unit

There are 22 audit-writing files, but only three distinct problems:

| Class | What it is | Correct mechanism |
|---|---|---|
| **Local DB admin** | The authoritative state is a row in this database | `auditInTransaction` |
| **External side effect** | The authoritative state is another system | Post-write + compensation/outcome outbox; never a fake transaction |
| **Record / integration** | Audit history or a fact another system consumes | Direct audit, or Tier 2 outbox |

The migration question is per **action**, not per file.

## 3. Inventory and status

### 3.1 Local DB Tier 1 — migrate

| ID | Action / file | Current state | Next step |
|---|---|---|---|
| **AUDIT-LOCAL-1** | Agent kill switch — `domains/agent/kill-switch/service.ts`, `domains/agent/adapters/postgres.ts` | `upsertKillSwitch` then direct audit | Add tx-bound `upsertKillSwitch` + `auditInTransaction`; read previous state for before/after |
| **AUDIT-LOCAL-2** | Site domain — `domains/tenant/site-domain.ts` | settings write, then audit; cache/directory post-commit | Pass audit callback through `settings.upsert`; keep cache/directory post-commit and the existing incomplete rows |
| **AUDIT-LOCAL-3** | Forms publish/delete/retention — `domains/forms/**` | direct audit after storage write | Add tx callback to the storage write; one row per changed subject |
| **AUDIT-LOCAL-4** | Flags/admin settings — `domains/flags/**` | no audit call found | Only add if the product classifies it Tier 1; otherwise leave as log |
| **DONE** | Avatar visibility — `auth/http/routes/config.ts` | `auditInTransaction` in tenant-settings tx | Done; no outbox/subscription |

### 3.2 External side effects — Option A now

| ID | Action / file | External state | Why no `auditInTransaction` |
|---|---|---|---|
| **AUDIT-EXT-1** | Auth lifecycle — `auth/http/routes/team.ts` (`recordLifecycle`: role, deactivate/reactivate, remove role, MFA reset, password reset, invite) | ZITADEL | DB rollback cannot undo the IdP write |
| **AUDIT-EXT-2** | Tenant provisioning/purge — `routes/tenant-provisioning.ts`, `routes/tenant-purge.ts`, `tenant-registry/purge-saga.ts` | ZITADEL + storage + directory | Multi-system saga; local tx is only one participant |
| **AUDIT-EXT-3** | Release promotion/registry — `domains/release/{pointer,channel,environment,verdict}-service.ts` | Registry/artifacts | Registry is authoritative after publish |
| **AUDIT-EXT-4** | Capability/MCP execution — `domains/capabilities/**`, `mcp/**` | Tool/provider side effect | The effect may occur before the audit |
| **AUDIT-EXT-5** | Login/token issuance — `auth/http/routes/login.ts`, `platform-access/service.ts` | ZITADEL token/access | No local state transaction covers it |
| **AUDIT-EXT-6** | Outbound notifications — `notifications/**`, `forms` email paths | Email/provider | Delivery is external; audit records intent/outcome |

Current behavior for all of these: **post-write audit**. If the audit fails after the external success, the external
state stands and the API reports failure. That gap is documented here, not hidden.

### 3.3 Record / Tier 2 — do not migrate

| Area | Files | Mechanism |
|---|---|---|
| Documents publish/retire/snapshot/assets | `domains/documents/adapters/postgres.ts` (5 outbox producers) | Tier 2 outbox + idempotent consumer; unchanged |
| Preview shares/snapshots/comments | `domains/preview/**` | Direct audit for local share state; email remains post-write |
| Reports/evaluation | `domains/reports/service.ts` | Record/history; not admin state |
| Evidence/bootstrap sinks | `bootstrap.ts`, `routes/background.ts` | Wiring; no state |

### 3.4 Self-service — leave best-effort

- Avatar upload/delete: best-effort audit; failure logged; action succeeds.
- Own display name/preferences: log; no audit requirement.
- No outbox.

## 4. External-action options (pick up later)

### Option A — post-write audit, documented gap (current)

- Write external state, then `AuditWriter.audit`.
- Audit failure is logged/alerted; external state remains.
- **Pros:** no false atomicity; minimal code; works for every action.
- **Cons:** a missing audit row after a crash/failure; needs alerting/reconciliation.
- **Best for:** actions that cannot be compensated (password reset, MFA reset) and low-frequency operations.

### Option B — compensation

- Capture previous external state; after external success, if audit fails, restore previous state.
- **Pros:** stronger invariant; no outbox.
- **Cons:** compensation can fail; some actions cannot be restored (password/MFA); races with concurrent admins.
- **Feasible for:** role change, deactivate/reactivate (restore previous role/state).
- **Not feasible for:** password reset, MFA reset, sent email, provisioned tenant deletion.

### Option C — outcome outbox

- External call succeeds; write an `outbox_events` row with the outcome; worker writes audit.
- **Pros:** durable retry; audit eventually exists.
- **Cons:** crash between external success and outbox insert leaves a window; at-least-once consumer must be idempotent.
- **Best for:** release registry, provisioning completion, notification delivery.

### Option D — two-phase intent/outcome

- Write an intent row before the external call; mark `succeeded`/`failed` after; reconcile stale intents.
- **Pros:** no missing outcome; visible stuck operations.
- **Cons:** new state machine/table, reconciler, operational surface; highest complexity.
- **Best for:** tenant provisioning/purge and other multi-system sagas where a missing audit is unacceptable.

### Comparison

| | A post-write | B compensation | C outcome outbox | D intent/outcome |
|---|---|---|---|---|
| False atomic claim | no | no | no | no |
| Missing audit window | yes | small | crash window | no (but stuck intents) |
| Handles non-compensable | yes | no | yes | yes |
| New infra | none | per action | outbox + consumer | table + reconciler |
| Recommended first | **yes, now** | role/deactivate | release/provisioning | purge/provisioning |

## 5. Live verification scope

This slice is server-only. A full all-sites browser walk does not exercise audit; the meaningful acceptance is:

1. `pnpm verify` (green at `aa82d204`: 857 files / 5821 tests, 21 skipped).
2. `node scripts/verify-ui.mjs` (6/6) to prove the shell still builds/serves.
3. Admin auth config: change visibility → 200; audit row has actor, tenant, before/after; no outbox row.
4. People/role: role change still works; audit is post-write (no false atomic claim).
5. Avatar: upload/delete still works; audit failure does not fail the action.
6. Documents publish: Tier 2 outbox still passes.

A literal all-admin-pages walk is **AUDIT-WALK-1**, a separate acceptance pass. It is not required to prove this
server-only audit change, but it is recorded here so it is not lost.

## 6. Backlog (pickup IDs)

| ID | Work | Class | Depends on |
|---|---|---|---|
| **AUDIT-LOCAL-1** | Agent kill switch transactional audit | local | none |
| **AUDIT-LOCAL-2** | Site-domain transactional settings audit | local | settings callback already exists |
| **AUDIT-LOCAL-3** | Forms publish/delete transactional audit | local | forms storage tx |
| **AUDIT-EXT-1** | Auth lifecycle compensation (role/deactivate) or outcome outbox | external | product choice B/C |
| **AUDIT-EXT-2** | Provisioning/purge intent/outcome or outbox | external | Option C/D |
| **AUDIT-EXT-3** | Release registry outcome outbox | external | Option C |
| **AUDIT-EXT-4** | Capability/MCP post-write outcome | external | Option A/C |
| **AUDIT-RET-1** | Retention/export policy and enforcement | policy | product decision |
| **AUDIT-FAIL-1** | Failed-attempt auditing policy | policy | security decision |
| **AUDIT-WALK-1** | All-admin-pages live walk | verification | stack running |
| **AUDIT-CTX-1** | Request-context adapter for audit events | local API | none |

## 7. Retention / export / failed attempts (policy placeholder)

No enforced retention job exists. The decision to make before implementing one:

- **Retention:** default 365 days for tenant admin audit, 730 for platform audit? Or legal-driven per tenant.
- **Export:** the platform audit surface already supports NDJSON; tenant export needs a scoped endpoint.
- **Failed attempts:** default **not audited** (noise/DoS log channel). Opt in only for security-sensitive
  refusals (role escalation, cross-tenant access, auth policy changes), with `outcome: "refused"`.
- **Owner:** platform/security; feature teams propose actions.

Until then, audit rows are retained indefinitely and no purge job runs. That is an explicit accepted gap, not an
implicit policy.
