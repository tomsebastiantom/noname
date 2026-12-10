# RFC — shared audit primitive and audit/outbox policy

**Status:** accepted; implementation slice shipped 2026-12-10 (transaction-bound audit + visibility migration).
**External actions remain post-write by design; see §6.3a and the policy document.**
**Date:** 2026-12-10
**Run:** `2026-12-09-admin-access`
**Related:** [avatar storage RFC](../2026-12-09/RFC-AVATAR-STORAGE-AND-DELIVERY.md),
[hardening closure](HARDENING-CLOSURE.md), `docs/2026-11-28/ADR-EVAL-WORKLOAD-IDENTITY.md`
**Implementation head:** `6b93b7c3` · **Policy:** [AUDIT-AND-OUTBOX-POLICY.md](AUDIT-AND-OUTBOX-POLICY.md) ·
**Call-site plan/backlog:** [AUDIT-CALL-SITE-MIGRATION.md](AUDIT-CALL-SITE-MIGRATION.md) ·
**Ledger:** [SHARED-AUDIT.md](../progress/SHARED-AUDIT.md)

## 1. Summary

The platform has a tamper-evident evidence audit (`EvidenceService.audit`), a transactional outbox
(`kernel/outbox`), an in-process event bus, and a worker relay. Each feature currently wires these itself.
The avatar feature proved the cost of that: a profile photo briefly acquired account-lifecycle-grade outbox
machinery, and the tenant visibility toggle still needs a **state + audit** transaction that the audit API
cannot join.

This RFC proposes one shared primitive:

> **`AuditWriter.auditInTransaction(tx, event)` — a typed audit write that joins the caller's database
> transaction — plus a policy that says which actions are audited.**

The outbox remains a separate mechanism for **integration events that must cross a system boundary**. It is
not the audit transport. Once the transaction-bound audit exists, the avatar visibility outbox and the
`auth.audit` background subscription can be removed; profile-photo uploads stay best-effort logs.

## 1a. Implementation status (2026-12-10)

Shipped:

- `AuditWriter` (`kernel/audit/ports.ts`) with `audit` and `auditInTransaction`.
- Evidence `appendAudit(tx, …)` extraction; `EvidenceService.auditInTransaction` is required.
- Visibility settings + audit in one tenant-settings transaction.
- `auth.audit` outbox producer, `auditOutbox`/`enqueueAudit` wiring and the `eventBus.subscribe("auth.audit")`
  worker subscription removed.
- Profile photo audit remains best-effort; no outbox.
- DB-gated rollback test; route tests for the transaction path and audit failure.
- Policy document and this implementation status.

Deliberately **not** shipped:

- Role/lifecycle migration. The role is a ZITADEL write; a Postgres audit transaction cannot roll it back. It was
  briefly migrated and reverted after review. It stays post-write until a compensation/outbox design exists.
- Other Tier 1 actions; they stay post-write until each has a local transaction boundary.
- Audit retention/export and failed-attempt policy.

## 2. Context

### 2.1 What exists today

| Piece | Location | What it does |
|---|---|---|
| Evidence audit | `packages/server/src/domains/evidence/ports.ts`, `adapters/postgres.ts` | Append-only audit rows with org, actor, subject, action, metadata, idempotency key, and a per-org hash chain. `audit()` opens its own transaction. |
| Transactional outbox | `packages/server/src/kernel/outbox/*` | `enqueue(tx, event)` writes an `outbox_events` row in the caller's transaction; a relay publishes it and marks it. |
| Event bus | `kernel/runtime/event-bus.ts` | In-process publish/subscribe; used by domains and the outbox relay. |
| Worker relay | `routes/background.ts` | Starts the outbox relay only when `RUN_WORKERS=true`; currently also subscribes `auth.audit` to the evidence audit. |
| Avatar visibility | `domains/auth/http/routes/config.ts`, `kernel/documents/ports/tenant-settings-store.ts` | Writes the settings row and an `auth.audit` outbox row in one tenant-settings transaction. |
| Avatar photo | `domains/auth/http/routes/team.ts` | Upload/delete audit is best-effort; no outbox. |

### 2.2 The gap

`EvidenceService.audit()` always opens its **own** transaction. A feature that has already opened a state
transaction cannot include the audit row in it. The only current way to make state + audit atomic is to write
an outbox row in the state transaction and have a worker write the audit later. That is a workaround for a
missing API, not a design requirement.

The avatar feature exposed two overreaches:

1. profile photos were treated like account-lifecycle changes (outbox, worker, idempotency),
2. visibility needed the outbox because the audit API cannot join the settings transaction.

The first is removed. The second is the reason this RFC exists.

### 2.3 The distinction this RFC fixes

- **Audit** answers: *who did what, to which subject, with what before/after, when.* It is a record. It does
  not need a consumer outside the database.
- **Outbox** answers: *how does a committed state change reliably reach another system?* It is delivery. It
  needs a relay and an idempotent consumer.

Conflating them makes every audited action look like an integration event.

### 2.4 Inventory — the shared primitive has real reuse

A source scan (`rg` over `packages/server/src`) finds audit writes in **22 files** (including tests and
composition wiring) across at least ten domains.
Only two producers write the outbox: documents (five call sites, integration events) and auth visibility
(one call site, local audit). That is the evidence for a shared audit primitive: most domains already write
audit directly and each re-implements actor/subject/before-after handling.

| Area | Representative call sites | Today | Candidate tier |
|---|---|---|---|
| Auth user lifecycle | `domains/auth/http/routes/team.ts` (`recordLifecycle`: role, deactivate/reactivate, remove role, MFA reset, password reset, invite/profile) | Direct after the org lock | Tier 1 — should join the lock transaction |
| Auth login / platform access | `domains/auth/http/routes/login.ts`, `domains/auth/platform-access/service.ts` | Direct | Tier 1 (token issuance) |
| Auth visibility | `domains/auth/http/routes/config.ts` | Settings + `auth.audit` outbox | Tier 1 — should become `auditInTransaction` |
| Auth avatar photo | `domains/auth/http/routes/team.ts` | Best-effort direct | Tier 0 |
| Tenant lifecycle | `domains/tenant/site-domain.ts`, `routes/tenant-provisioning.ts`, `routes/tenant-purge.ts`, `tenant-registry/purge-saga.ts` | Direct / saga | Tier 1 |
| Release | `domains/release/{environment,channel,verdict,pointer}-service.ts` | Direct | Tier 1 (release control) |
| Agent controls | `domains/agent/kill-switch/service.ts`, `agent/index.ts`, registry/drafts | Direct | Tier 1 (operator controls) |
| Documents | `domains/documents/adapters/postgres.ts` (five outbox producers), snapshots/asset publish | Outbox (integration) | Tier 2 |
| Forms | `domains/forms/submissions.service.ts`, forms publish/delete/retention | Direct | Tier 1 for publish/delete; Tier 0/2 per action |
| Capabilities / MCP | `domains/capabilities/invoke.ts`, `domains/mcp/http/routes.ts` | Direct | Tier 1 (security-sensitive invocation) |
| Preview / shares / snapshots | `domains/preview/**`, `documents/http/routes/snapshots.ts` | Direct | Tier 1 share/approval; Tier 2 publish |
| Reports / evaluation | `domains/reports/service.ts` | Direct | Tier 0/1 per action |

The point is not “move all 22 to an outbox.” Most are local audit records that should be written in the
caller’s transaction; documents are the genuine integration-event producer.

### 2.5 What a shared API should expose (and should not)

Minimum useful surface:

```ts
createAuditWriter(evidence): AuditWriter
auditInTransaction(tx, event): Promise<void>
audit(event): Promise<void>
```

Plus:

- `AuditEvent` (typed envelope, §6.1),
- an `AuditAction` catalog and tier map,
- a request-context adapter (`orgId`, verified actor, correlationId) so callers cannot pass a client-supplied
  actor,
- one evidence adapter. No per-domain audit tables.

It should **not** expose a generic `emit()`/outbox API to every feature. Outbox stays in `kernel/outbox` for
Tier 2 producers.

## 3. Research and prior art

### 3.1 Audit logs

Administrative audit systems generally record **security/admin-relevant changes**, not every user profile
edit. Common shape: timestamp, actor, action, target/resource, outcome, before/after or representation.
Examples in widely used systems:

- **Keycloak admin events** record admin operations with operation type, resource path, representation, and
  actor; login/user events are separate.
- **GitLab audit events** record administrative and security-relevant changes (members, settings, tokens,
  protected branches), with actor and target.
- **Nextcloud audit** and **Discourse staff action logs** similarly focus on administrative/staff actions.

The lesson for this repository: audit **tenant-admin/security/privacy actions**; log **self-service profile
changes**. Audit is not a generic “every mutation” log.

References (for review; implementations vary by version):
- <https://www.keycloak.org/docs/latest/server_admin/>
- <https://docs.gitlab.com/ee/administration/audit_events.html>
- <https://docs.nextcloud.com/server/latest/admin_manual/>

### 3.2 Transactional outbox

The transactional outbox pattern writes the state change and the event in the **same local transaction**,
then a relay publishes it; consumers must be idempotent and delivery is at-least-once. Well-known
implementations/documentation:

- Debezium outbox event router
  <https://debezium.io/documentation/reference/stable/transformations/outbox-event-router.html>
- Eventuate Tram
  <https://eventuate.io/pattern/transactional-outbox.html>
- Spring Modulith event publication registry
  <https://docs.spring.io/spring-modulith/reference/events.html>
- Wolverine / MassTransit / Watermill outbox implementations

The pattern is for **events that cross a boundary** (another service, a broker, an external system). It is
not the canonical way to write a local audit row.

### 3.3 Conclusion from research

- A local, transaction-bound **audit writer** is the right primitive for admin/privacy actions.
- An outbox is the right primitive for **integration events** with real external consumers.
- A generic “anything in the platform can emit an outbox event” layer recreates the same overengineering at
  platform scale. The reusable part is the audit contract and policy, not a mandatory event bus.

## 4. Goals

1. Any admin/security/privacy action can write its audit row **atomically with its state change**, without
   hand-rolling an outbox.
2. Audit semantics are consistent: one event shape, one action naming convention, actor/subject rules,
   before/after, idempotency.
3. Audit and outbox are clearly separated. A feature that needs audit does not automatically need an event.
4. The avatar visibility path can drop its outbox and the `auth.audit` worker subscription.
5. Existing evidence audit data, hash chain, and query surfaces remain compatible.
6. The policy is explicit enough that a new feature can decide “audit / log / outbox” without a design
   review each time.

## 5. Non-goals

- Reworking the evidence chain or its tamper-evident hash algorithm.
- Building a general event-sourcing system.
- Auditing every user action or every read.
- A new audit database or a third-party audit SaaS.
- A UI redesign of the audit query surface (the existing evidence read APIs stay).
- Per-user or role-based avatar visibility.

## 6. Proposal

### 6.1 Canonical event shape

Add a typed envelope in the server kernel. It maps to `EvidenceAuditInput`; the evidence table does not
need a migration.

```ts
export type AuditActorType = "user" | "service" | "provider" | "system";

export interface AuditEvent {
  orgId: string;
  action: string;                    // catalogued, e.g. "auth.avatar_visibility_changed"
  actor: { type: AuditActorType; id: string };
  subject: { type: string; id: string };
  outcome?: "success" | "refused";   // default "success"; refusals are opt-in
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  reason?: string;
  occurredAt?: Date;
  correlationId?: string;
  idempotencyKey?: string;           // deterministic per state transition
}
```

Rules:

- Actor and org come from the verified session/edge identity; never from a request body.
- `subject` is the thing changed (person, tenant, provider, release).
- `before`/`after` are the minimal facts needed to explain the change; no secrets, tokens, or raw images.
- `idempotencyKey` is deterministic (`<domain>:<action>:<org>:<subject>:<version-or-transition>`), so retries
  and duplicate fast-path/queued writes are safe.
- Action names are catalogued constants, not ad hoc strings. A new action is added to the catalog and its
  tier.
- The existing evidence table needs no migration: `before`/`after`/`outcome`/context map into its
  `metadata` JSON (`{ before, after, outcome, ...context }`). If typed columns are ever wanted, that is a
  separate schema decision.

### 6.2 The port

```ts
export interface AuditWriter {
  /** Own transaction; for actions whose state already committed or that have no state transaction. */
  audit(event: AuditEvent): Promise<void>;

  /** Join the caller's transaction; the audit row and the state change commit or roll back together. */
  auditInTransaction(tx: AuditExecutor, event: AuditEvent): Promise<void>;
}
```

`AuditExecutor` is the same transaction type used by the outbox (`Parameters<Database["transaction"]>[0]`).

Implementation approach in the evidence domain:

1. Extract the current `audit()` body into `appendAudit(tx, input)`.
2. `audit(input)` becomes `db.transaction(tx => appendAudit(tx, input))`.
3. `auditInTransaction(tx, input)` calls `appendAudit(tx, input)` directly.
4. The per-org advisory lock and hash-chain read/insert stay inside `appendAudit`, so the chain remains
   serialized even when the caller already holds a transaction.
5. A thin `createEvidenceAuditWriter(evidence)` maps `AuditEvent` to `EvidenceAuditInput`:
   `metadata: { before, after, reason, ...context }`.

The evidence adapter remains the only writer of the audit chain. No domain writes
`evidence_audit_events` directly.

### 6.3 Policy tiers

| Tier | Definition | Examples | Required mechanism |
|---|---|---|---|
| **0 — self-service** | The person changes their own non-security profile/preference. | Avatar upload/delete, display name, theme, notification preference | State transaction; structured log/metric. Optional best-effort `audit()` if the product wants history. **No outbox.** |
| **1 — tenant admin / security / privacy** | A privileged actor changes tenant-wide security, privacy, access, or identity policy. | Avatar visibility, SSO/provider config, site domain, MFA policy | `auditInTransaction` in the **same transaction** as local state. Fail closed if audit unavailable. **No outbox unless an external consumer exists.** External actions (role, deactivation) are Tier 1 records but remain post-write until compensation/outbox. |
| **2 — integration event** | Another system/service must eventually receive a business fact. | Order paid, tenant provisioned, webhook delivery, search index, CDN purge | Transactional outbox + idempotent consumer. Audit may also be Tier 1 if the action is admin/security. |
| **3 — regulated evidence** | Legal/compliance retention, export, or immutable evidence. | Financial/legal audit trail | Tier 1 audit plus retention/export/immutability policy; outbox only for downstream systems. |

Decision questions for a new action:

1. Is the actor a tenant admin/security/privacy role changing shared state? → Tier 1.
2. Is it the person changing only their own non-security data? → Tier 0.
3. Does a system outside this database need the event? → Tier 2 outbox.
4. Is losing the record acceptable? If no, Tier 1 must be transactional.
5. Who reads the audit, and for how long? No answer → don’t build a durable audit.

### 6.3a External side effects are not transactional

A DB audit transaction only covers DB state. If the action’s real state is external — ZITADEL role/deactivation,
Stripe, an email provider, a release registry, a capability execution — the audit cannot roll it back. For those:

- do **not** claim `auditInTransaction` atomicity;
- choose compensation (restore the previous external state), an outcome outbox after success (accepting a crash
  window), or a two-phase intent/outcome record;
- record the choice in the action’s ledger.

Role change is the concrete example: it was migrated in this slice and reverted. It remains post-write.

### 6.4 Avatar after this RFC

- **Photo upload/delete:** Tier 0. Best-effort `audit()` or structured log; no outbox. (Already simplified.)
- **Visibility:** Tier 1. `auditInTransaction` in the tenant-settings transaction.
- Remove:
  - the `auth.audit` outbox producer from the visibility route,
  - `auditOutbox`/`enqueueAudit` wiring used only for visibility,
  - the `eventBus.subscribe("auth.audit", ...)` worker subscription,
  - the avatar-specific outbox test/observability.
- Keep the generic `outbox_events` relay for Tier 2 producers (documents etc.).
- Result: no avatar-specific background machinery at all; audit is a row in the same transaction.

### 6.5 Sequence — visibility (target)

```
Admin PUT /config { avatarVisibility: public }
  └─ auth guard (auth:manage)
     └─ db.transaction
        ├─ read current tenant settings
        ├─ update settings (avatarVisibility=public)
        ├─ auditInTransaction(tx, { action, actor, before, after })
        └─ commit
     └─ 200
```

A failure in the audit insert rolls back the setting. No outbox row, no relay, no worker dependency.

### 6.6 Sequence — photo upload (target)

```
Staff POST /me/avatar
  └─ validate/re-encode
     └─ local pointer transaction (bytes -> pointer)
        └─ commit
     └─ best-effort audit/log
     └─ finalize mirror + delete old
```

A failed audit is logged; the upload still succeeds. No outbox.

## 7. Failure semantics

| Failure | Target behavior |
|---|---|
| Audit insert fails in `auditInTransaction` | Whole state transaction rolls back; the admin sees a failure; no partial privacy change. |
| Audit sink unavailable for Tier 1 | Fail closed (refuse the change), or a documented product exception. |
| Audit fails for Tier 0 | Log/record; the user action still succeeds. |
| Outbox insert fails (Tier 2) | State transaction rolls back. |
| Relay fails after commit | Row stays unpublished; retry; consumer idempotent. |
| Duplicate fast-path + queued audit | Same `idempotencyKey`; evidence adapter returns the existing row. |
| Process crash after Tier 0 state commit | Picture state is correct; audit/log may be absent (accepted). |
| Process crash after Tier 1 commit | Impossible to commit state without audit because they are one transaction. |

## 8. Security and privacy

- Actor/org are derived from the verified session and acting-org guard; never client-supplied.
- `before`/`after` are allow-listed fields; no tokens, secrets, image bytes, or full user objects.
- Audit reads must remain tenant-scoped; platform-wide audit remains platform-only.
- Retention/export policy is an open decision. A durable audit without a retention/access policy is just an
  unmanaged PII store.
- Refused attempts are opt-in (`outcome: "refused"`); auditing every denial can create noise and a DoS log
  channel. Security-sensitive refusals can opt in.
- The per-org audit advisory lock serializes chain appends. Callers that already hold the settings row lock
  must keep a consistent lock order; document “state row → audit chain” to avoid a new deadlock class.

## 9. Migration plan

**Phase 0 — policy and catalog (no behavior change)**
- Add `docs/AUDIT-AND-OUTBOX-POLICY.md` (or this RFC’s §6.3 as the policy).
- Define action names and tiers for existing admin actions.

**Phase 1 — audit primitive**
- Extract `appendAudit(tx, input)`.
- Add `AuditWriter.auditInTransaction`.
- Add tests: rollback on audit failure, idempotency, multi-tenant, chain continuity.
- No call-site changes.

**Phase 2 — visibility**
- Route uses `auditInTransaction` inside `tenantSettings.upsert`.
- Delete the `auditOutbox`/`enqueueAudit` paths from the visibility route.
- Remove the `auth.audit` subscription from `routes/background.ts`; keep the generic outbox relay.
- Remove avatar-visibility outbox tests; add “no outbox row is written” assertion.

**Phase 3 — other Tier 1 actions**
- Migrate only actions whose state is **local Postgres** and already has (or can get) a transaction:
  site-domain, agent kill switch, forms publish/delete, flags.
- Do **not** migrate ZITADEL/external actions (role, deactivation, invitations, MFA reset) without compensation
  or an outcome outbox; see §6.3a. Role change was reverted for this reason.
- First proof action after visibility should be a local one (site-domain or agent kill switch), not role change.

**Phase 4 — cleanup**
- Remove `AuthAuditEventInput`, `enqueueAudit`, and any dead avatar audit plumbing.
- Keep the generic outbox for Tier 2 producers.

## 10. Alternatives considered

| Alternative | Why rejected |
|---|---|
| Keep per-feature outboxes | Duplicates the same problem in every admin domain; worker dependency for local audit. |
| Send every audit through the event bus/outbox | Treats a local record as an integration event; adds latency, relay, and duplicate risk with no consumer. |
| A separate audit table per domain | Multiple sources of truth; the evidence chain and its hash no longer cover admin actions. |
| Audit only in application logs | No queryable before/after, no retention, no chain, no tenant-scoped read. |
| Full event sourcing | Far beyond the need; the state tables remain the authority. |
| Transaction-bound audit (chosen) | One primitive, no worker, no outbox for local audit. |

## 11. Risks / open questions

1. **Retention and access:** who may read tenant admin audit, for how long, and can it be exported? The
   evidence query API exists, but a product retention policy does not.
2. **Lock ordering:** `auditInTransaction` takes the evidence per-org lock while the caller holds a state row
   lock. Need a documented order and a test; no reverse path should take settings after the audit lock.
3. **Audit failure availability:** fail-closed for Tier 1 is correct for privacy but can block an admin when
   the evidence DB is degraded. Is that acceptable for the product?
4. **Action catalog ownership:** platform/security owns names/tiers; feature teams propose new actions.
5. **PII redaction:** metadata may include email/display name. Define an allow-list and retention.
6. **Existing audit rows:** visibility events written by the outbox have the same action/metadata; no data
   migration is needed, but the source path changes.
7. **`EvidenceService` remains the canonical sink?** If a future external SIEM is introduced, it is a Tier 2
   outbox/integration, not a reason to move local audit out of the transaction.
8. **Do failed admin attempts get audited?** Default no; opt in for security-sensitive paths.
9. **Performance:** one extra insert and advisory lock in the state transaction; measure on high-volume admin
   paths. Admin actions are low-volume compared with storefront reads.

## 12. Acceptance criteria

- [x] `AuditWriter.auditInTransaction` exists and is covered by a rollback test (DB-gated).
- [x] Visibility uses it; a forced audit failure prevents the setting write (route test; DB rollback test).
- [x] No `outbox_events` row is written for visibility (producer removed; no route dependency).
- [x] No `auth.audit` subscription remains; the generic outbox relay still passes its tests.
- [x] Profile photo upload/delete audit failure does not fail the action.
- [x] Audit event shape is typed; actor/org are never taken from the body.
- [x] Policy document lists Tier 0/1/2/3 with existing admin actions.
- [x] Full `pnpm verify` on the migration head: **857 files / 5821 tests passed, 21 skipped, exit 0**.
- [ ] Relevant live browser walk (server-only slice; route/DB tests used instead).
- [x] External action (role) is explicitly not claimed atomic and remains post-write.

## 13. Decision requested

Adopt the **shared transactional audit primitive** and the tier policy. Treat the outbox as an
**integration-event** mechanism only. Migrate the avatar visibility audit off the outbox, then migrate other
Tier 1 admin actions incrementally.

Status: the first slice is implemented (evidence `appendAudit` + `AuditWriter`, visibility migration, outbox and
subscription removal, policy doc). The next step is a **local DB** Tier 1 action (site-domain or agent kill switch),
not a ZITADEL action. External actions require compensation or outcome-outbox work first.
