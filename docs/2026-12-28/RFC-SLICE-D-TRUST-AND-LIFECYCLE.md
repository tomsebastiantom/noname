# RFC — Slice D: domain-owned history and lifecycle for flags and content

**Status:** implemented; application verify and production build green; live walk pending  
**Date:** 2026-12-28  
**Head at implementation base:** `8e451d24`  
**Run context:** `2026-12-26-admin-ux-rollout`  
**Related:** [shared audit RFC](../2026-12-10/RFC-SHARED-AUDIT-PRIMITIVE.md),
[audit/outbox policy](../2026-12-10/AUDIT-AND-OUTBOX-POLICY.md),
[admin UX area: content/commerce](../2026-12-25/ADMIN-UX-AREA-CONTENT-AND-COMMERCE.md),
[admin UX area: observability/platform](../2026-12-25/ADMIN-UX-AREA-OBSERVABILITY-AND-PLATFORM.md)

## 1. Summary

Slice D adds trust and lifecycle to **feature flags** and **content/layout documents** without
creating a second audit system or a central history table.

The decisions are:

- **Edit history is domain-owned.** Flags keep flag revisions in the flags domain. Content keeps
  document revisions in the documents domain, using the existing `document_ops` stream.
- **The security audit writer is out of this decision.** Do not auto-write `AuditWriter` rows for
  flag edits, evaluations, or content edits. Existing security auditing remains a separate system.
- **Business events and the outbox are not history.** They are delivery mechanisms and are not
  complete, readable, before/after product history.
- **Content does not get a new revision table.** `document_ops` is already an append-only,
  per-document operation stream with actor metadata and RFC 6902 patches. Slice D makes its write
  mandatory and atomic with the state change, and exposes it as history with filters.
- **Flags get a new `flag_revisions` table** because flags have no edit history today. Flag
  evaluation records stay in the separate, retention-bounded `flag_evaluations` stream.
- **Evaluation preview is read-only.** It calls the same evaluation logic on a selected subject and
  snapshot, returns the result and eligibility, and writes no evaluation, usage, revision, or audit
  row.
- **Unarchive never silently resumes serving.** Flags return to `inactive`; documents return to
  `draft`. Activating or publishing is a separate, explicit, recorded action.
- **Owner is explicit; usage is measured; stale is derived.** None of them is inferred from the
  last editor or stored as a lifecycle state.
- **The shared layer is a contract and a UI, not storage.** Domains expose the same history/query
  shape and mount the same panel, but each owns its rows, routes, permissions, and retention.

## 2. Scope

In scope:

- per-resource edit history for flags and content/layout documents, including filters and stable
  pagination;
- flag evaluation-as-subject preview with no writes;
- archive and unarchive for flags and content/layout documents;
- explicit owner metadata, usage summaries, and derived stale indicators;
- shared read shapes and a shared admin history panel mounted through the existing spec-driven UI.

Explicitly out of scope:

- new security auditing, hash chains, or evidence retention;
- deriving history from domain events, the outbox, analytics, or request logs;
- one polymorphic history table or one cross-domain `/history` endpoint;
- arbitrary restore-from-an-old-edit (unarchive is the only restore operation in this slice);
- identifying an end user in evaluation history (see §5.2);
- automatic stale marking, automatic archiving, or automatic flag deactivation.

## 3. What exists today

### 3.1 Content and layouts

`documents` is the current working row. `documents.revision` is the optimistic draft revision and
the value a publish checks before applying. It is not a history table.

`document_ops` is the append-only per-document operation stream. It stores `serverVersion`,
operation, actor type/id, `onBehalfOf`, optional task/client information, and a JSONB payload.
Content writes store an RFC 6902 data patch and layout writes store a spec patch:

`content.service.ts` builds `patch_data`; `layouts.service.ts` builds `patch_spec`;
`document-op-payload.ts` defines replay and the patch shape.

Two current properties prevent it from being a trustworthy history today:

1. a content write updates `documents` in one call and records the operation in a later,
   conditional call (`if (audit)`); a crash or an unaudited save leaves no operation;
2. `documents.revision` and `document_ops.serverVersion` are separate counters. They answer
   different questions (draft state version versus operation sequence), but the operation does not
   explicitly say which draft revision it produced or which revision a publish applied.

Published state is split by path:

- the generic `publishDocument` path (used by layouts and other whole-document documents) writes
  an immutable full snapshot to `document_versions`, including `publishedBy` and `publishedAt`;
- localized content publishes through `publishContentLocales`; `document_publications` holds the
  current live slices per scope/locale, with `sourceVersion`, `publishedBy`, and `publishedAt`.
  Replacing a current live slice does not preserve the previous live slice by itself.

Therefore current `document_publications` rows must not be presented as historical published
versions. The edit lineage comes from `document_ops`; publish operations must identify the source
draft revision and scope so the state that was applied can be reconstructed from that lineage.

### 3.2 Feature flags

`flags` has only `created_at` and `updated_at`: it cannot say who changed a flag. Archive is
one-way (`archive()` sets `archived` and emits `flag.archived`); there is no unarchive transition.
`flag_evaluations` already records flag, result value, matched rule, reason, scope, subject kind,
and evaluated time. New rows deliberately store no subject key or hash; the stream is throttled
and has its own retention sweep. It is the evaluation/usage stream, not edit history.

### 3.3 Why a shared trust primitive is still deserved

The resource-specific history needs similar answers everywhere: who changed it, when, what
changed, what was the previous state, and how to page/filter through it. Without a shared read
contract and UI, every surface will invent different filters, ordering, and "restore" semantics.
The reusable seam is the domain history adapter behind one read shape, not one table every domain
writes into.

## 4. Decisions

| # | Decision | Alternatives considered | Why this choice | Rollback |
|---|---|---|---|---|
| D1 | Each domain owns its history rows and routes. | One polymorphic history table; per-domain tables; reconstruct from events. | Snapshots, permissions, indexes, and retention differ by domain. A shared table would couple all writes and would still need domain adapters to interpret payloads. Events and outbox are delivery, not a read model. | Remove a domain adapter; other domains are unaffected. |
| D2 | The security `AuditWriter` is not used for Slice D history. | Write everything through `AuditWriter`; treat its "audit" as history. | Its contract is a minimal, hash-chained security record with a different access and retention model. OSS flag "audit logs" are resource change logs, not comparable security chains. | None; no security-audit schema changes are proposed. |
| D3 | Content edit history uses `document_ops`, not a new revision table. | Add `document_revisions` with a full snapshot per save; use `documents.revision` alone. | The operation log already has actor metadata, an ordered per-document version, and patches that can be replayed. A second table would duplicate the same saves and create two truth paths. | Revert the read layer; state writes stay unchanged. |
| D4 | One committed draft save writes its state and one `document_ops` row in the same transaction; the operation records the resulting draft revision. Publish records its source revision and scope. | Keep the operation write conditional on `audit`; keep counters independent; snapshot each save. | This closes the gap where a save exists with no history, makes "which version" answerable, and keeps patches compact. Periodic checkpoints or existing publish snapshots can bound replay cost. | Remove the new fields/transaction wiring; the table's existing rows remain a stream. |
| D5 | Flags use a new `flag_revisions` table with a full immutable snapshot per real change. | Reuse `flag_evaluations`; add only `updated_by`; append patches. | Flag configuration is small, so a full snapshot makes comparison straightforward and leaves an explicit future restore path simple. A single `updated_by` loses previous states and who changed what. Evaluation rows are high-volume and have different retention. | Drop the table and its adapter. |
| D6 | Flag evaluations remain a separate stream and are never the edit history. The stream records the flag revision used and keeps the existing no-subject-key boundary. | Store every evaluation in the revision history; store full subject identity for "who". | Evaluation is usage, not a configuration change. Identifiable subject retention is a separate privacy decision and was deliberately removed from current evaluation rows; previews are never recorded. | Remove the added revision reference and usage fields; no subject data is added. |
| D7 | Preview uses the production evaluator and trusted subject-context resolver but has no writes. | Reuse the serving endpoint with a flag to skip writes; call the evaluator directly; accept client-supplied audience keys. | The preview must not diverge from what serving would decide. Client-supplied targeting facts would let preview lie. A pure evaluator plus a trusted context builder is the only shape that guarantees parity and read-only behavior. | Remove the preview action; no stored data exists to undo. |
| D8 | Unarchive is an explicit transition to a non-serving state: flags to `inactive`, documents to `draft`. Publishing/activation is separate. | Restore directly to `active`/`published`; soft-delete flag; let generic update set any status. | Restoring an archived flag straight to active can expose traffic immediately. Making the destination non-serving avoids that surprise and gives the action its own history entry. | Change the destination and command mapping; history stays intact. |
| D9 | Owner is explicit resource metadata; usage is a domain projection; stale is derived at read time. | Infer owner from last editor/creator; persist `stale=true`; use one universal usage count. | Ownership is accountability, not authorship. Usage semantics differ (flag evaluations versus content publication/read). Stored stale values drift. | Stop exposing the derived indicator; owner and usage facts remain. |
| D10 | The shared layer defines the read shape, filter/cursor semantics, and a spec-driven history panel. It does not define storage. | Shared persistence module or generic API endpoint. | Domain-owned routes preserve authorization, indexes, and payload validation. Shared semantics keep the UI honest without coupling domains. | Remove the shared panel and each domain keeps its own endpoint. |

## 5. Data model

### 5.1 Content and layout edit history (`documents` domain)

Keep one per-document history source: `document_ops`.

- A **draft save** (`create`, `update`, or any later content-changing operation) updates the
  document and appends exactly one operation in the same transaction.
- The operation records the actor, time, operation/action, and payload. It also has a first-class
  reference to the resulting draft revision. `serverVersion` remains the total order of
  operations on the document; `documents.revision` remains the draft version/CAS token.
- A **create** is the baseline patch from empty state. Subsequent save patches describe the
  change from the prior saved state. A saved version is reconstructed by replaying patches in
  `serverVersion` order up to that operation, optionally starting from a checkpoint.
- A **publish** operation records the source draft revision, locale/shared scope, actor, and time.
  It does not overwrite old operations. For localized content, the current rows in
  `document_publications` stay "what is live now"; the action and its source revision in
  `document_ops` are the historical record of what was applied.
- Archive and unarchive append lifecycle operations with their actor/time. Unarchive changes the
  document to `draft`; it does not republish.
- Write coverage is mandatory, not conditional on a security-audit option. The storage write and
  operation append share one transaction and one actor context. A failed operation insert must
  roll back the document write.
- Only committed saves count. Autosave/keystroke-level collaboration traffic must not create
  history noise.
- Periodic checkpoints or the existing immutable whole-document publish snapshots may be used to
  avoid replaying long histories. They are derived/read optimizations, not another source of
  truth.

`documentOps` is already exposed at `GET /api/documents/document/:id/ops` with a cursor. Slice D
extends that read path with the common filters and labels rather than creating a second history
endpoint or a second table.

### 5.2 Feature flag edit history (`flags` domain)

Add `flag_revisions` with one immutable row per real configuration change:

- tenant and flag id;
- monotonic revision number per flag, unique with the flag id;
- previous revision/base;
- action (`created`, `updated`, `archived`, `unarchived`, `owner_changed`, and future explicit
  lifecycle actions);
- actor and time;
- the complete resulting flag snapshot, including targeting and scope, because it is small.

A no-op save produces no revision. A saved edit, archive, unarchive, or owner transfer appends the
state change and revision in one transaction. History reads use revision order, newest first.
There is no update/delete operation on revisions.

Evaluation records are not merged into `flag_revisions`. `flag_evaluations` already records which
flag was evaluated, the result/reason, subject kind, and time. Add the flag revision that produced
the result so "what configuration produced this value" is answerable. Keep the current privacy
boundary: do not add a raw subject key or identity to evaluation rows in this slice. If product
later requires identifiable per-subject exposure records, that is an explicit opt-in privacy and
retention decision with a separate exposure model, not an incidental history column.

Flag usage is derived from non-preview evaluation records into a bounded per-flag usage summary
(count over a recent window and last-used time), not by scanning the whole evaluation table on
every list request. The existing evaluation retention sweep remains the owner of raw-row expiry.

### 5.3 Owner, usage, and stale

- **Owner** is a principal reference (at least user and team) on the flag or document row. Creation
  may assign the creator as initial owner; subsequent edits never change it. An explicit owner
  transfer command records a revision/history operation. Unresolvable or missing owners render as
  unowned/missing rather than silently falling back to the last editor.
- **Usage** is supplied by the owning domain. Flags use real, non-preview evaluations over a
  bounded window and the latest used time. Documents use the available live-use signal and
  publication/apply facts; current publication periods are not invented as reads. If a domain has
  no reliable signal, it reports usage unavailable, not zero.
- **Stale** is computed at read time and returned with reasons. It requires a domain/review
  policy, never a stored lifecycle flag. Candidate reasons are `owner_missing`, `unused_for_period`,
  `never_published`, and `not_updated_for_period`. The exact threshold belongs to the domain or
  tenant policy. Archived items are excluded. Reading stale never changes state, and stale never
  triggers automatic archive or deactivation.

## 6. Read API, filters, and shared UI

### 6.1 Domain-scoped endpoints

Flags (under the existing `/api/flags` namespace):

- `GET /api/flags/:id/history` with the common filters and cursor;
- `POST /api/flags/:id/preview` (or the existing equivalent name) for evaluate-as-subject;
- `POST /api/flags/:id/unarchive`;
- owner assignment through the flag command surface.

Documents (under the existing `/api/documents` namespace):

- the existing `GET /api/documents/document/:id/ops` becomes the content history read and gains the
  common filters;
- `POST /api/documents/document/:id/unarchive` (or its type-prefixed equivalent);
- owner assignment through the content command surface.

There is no `/api/history?kind=...` endpoint. Every route keeps its domain's existing read/manage
permission checks and tenant scope.

### 6.2 Common history query

The shared read contract accepts:

- `from` / `to` timestamps;
- `actor` (domain-resolved actor reference);
- `action` (domain action vocabulary; unknown values rejected);
- `changedField` (canonical field/path; for content derived from patch paths);
- opaque keyset `cursor`, `limit`, and stable descending order with an id tie-breaker.

The response contains resource identity, revision/sequence, actor, time, action, a human-readable
summary, changed field names, and whether a detail/diff is available. Detail is fetched from the
domain's own snapshot/patch machinery. Cursor fingerprints include the fixed filters, so changing
filters cannot silently reuse an old position.

### 6.3 Preview

Preview is admin-only and subject-based:

- the caller selects a subject (for example an account or session) through a trusted server-side
  resolver that uses the same audience and context sources as real serving;
- client-supplied audience keys, targeting attributes, or subject facts are rejected;
- the selected flag snapshot is passed to the pure evaluator (`evaluateFlag`) without a serving
  scan or the recording side effect;
- the response returns the value, reason, matched rule, the evaluated flag revision, and whether it
  would serve (`inactive`/`archived`/scope mismatch are explained rather than hidden);
- no `flag_evaluations` row, usage increment, revision, audit row, event publish, or evaluation
  sweep is written.

The preview must agree with the serving evaluator's result for the same snapshot and trusted
context. Tests compare preview with real evaluation while excluding the expected evaluation write.

### 6.4 Unarchive ends

- Flag: `archived` -> `inactive` only. The response makes clear it is not serving. Activation is a
  normal explicit update with its own revision.
- Document: `archived` -> `draft` only. Republish is separate. If restoring a key conflicts with a
  currently active unique key, the request fails with a typed conflict rather than overwriting.

Both actions preserve the resource id, configuration, and all history. Both append a history
operation with the actor/time. Both keep history visible for archived resources.

### 6.5 UI

One shared history panel renders the common read shape through domain-provided labels/adapters.
It is mounted as a tab or section in the existing Flags and Content/Layout surfaces; it is not a
hand-written route. Copy comes from layout props/domain labels, and rows/diffs come from domain
actions, following the spec-driven UI rules.

The flags surface also gets an evaluate-as-subject form (subject picker, result/reason,
would-serve state, evaluated revision) and an unarchive action on archived rows. Flags and content
show owner, usage, and stale status/reasons; stale is explained on hover/inline rather than
presented as a permanent lifecycle status.

## 7. Implementation sequence

The work is split at domain boundaries; no step changes shared history storage because none exists.

1. **Shared read contract and UI seam.** Define the common history page/filter/cursor shape in the
   contracts package and the shared history panel/action shape in the catalog/client. Keep the
   domain adapter/capability explicit. No storage.
2. **Flags domain.** Add `flag_revisions`, atomic append on create/update/archive/unarchive/owner
   change, history read with filters, pure preview path with trusted context resolution, unarchive
   command, owner fields, and flag usage/roll-up/stale read model. Extend evaluation records with
   the flag revision used. Add the flag routes.
3. **Documents domain.** Make `document_ops` writes mandatory and transactional on every content
   and layout save; add draft/source revision references; extend the existing ops read with common
   filters and readable action/changed-field mapping; add unarchive, owner, and stale/usage read
   model. Add no `document_revisions` table.
4. **Admin UI.** Mount the shared history panel in Flags and Content/Layout with filters, detail,
   and diff; add the flags preview and unarchive actions; add owner/usage/stale display. Use the
   spec-driven UI pipeline and existing admin permissions.
5. **Verification.** Scoped unit/integration tests, then full gates and a live browser walk of the
   merged revision. The database reset is per the pre-production rule; do not add history
   backfills.

## 8. Acceptance and invariants

1. Every committed content/layout edit produces exactly one `document_ops` row in the same
   transaction as the document write; a forced operation failure rolls the document back. Every
   committed flag create/update/archive/unarchive/owner change produces exactly one
   `flag_revisions` row; no-op saves produce none.
2. Content old revisions are reconstructable by replaying `document_ops` patches; the history
   record for a publish names its source draft revision and scope. `document_publications` is not
   described or queried as an immutable old-version store.
3. `GET` history supports the common filters, stable cursor pagination, and only the owning
   domain's authorized resources. Unknown actions and malformed cursors are typed errors.
4. Preview result equals real evaluation for the same snapshot/trusted subject; preview writes
   zero rows in revisions, evaluations, usage, and audit and leaves serving state unchanged.
5. Unarchive preserves identity and history, lands flags in `inactive` and documents in `draft`,
   and does not serve anything until a separate activate/publish.
6. Owner transfer is explicit and recorded; edits never silently change owner. Archived resources
   are not reported stale. Usage excludes previews; stale is derived and never stored.
7. No Slice D write calls the security `AuditWriter`, inserts into the outbox, or depends on
   domain events for history. No central history table or cross-domain endpoint exists.
8. UI is loaded through the existing spec-driven surface; the live walk checks history filters,
   diff/detail, preview with no new evaluation rows, unarchive + explicit activation/publish, and
   owner/usage/stale display.

## 9. OSS precedent

- **Contentful** stores immutable published entry snapshots, lets editors compare and roll back,
  and records who published and when. Its organization near-real-time audit logs are a separate
  API-request stream. This supports domain-owned versions plus separate security logging.
  [Versions](https://www.contentful.com/help/content-and-entries/versions/),
  [Versioning FAQ](https://www.contentful.com/help/faq/versioning/),
  [Audit logs](https://www.contentful.com/developers/docs/concepts/near-real-time-audit-logs/)
- **LaunchDarkly** calls its flag change history "change history"; detailed entries can include
  previous/current versions and a delta, and can roll back. Individual evaluation feature events
  go to analytics/data export when detailed tracking is enabled, not into the change history.
  [Change history](https://launchdarkly.com/docs/home/releases/change-history),
  [Entry API](https://launchdarkly.com/docs/api/audit-log/get-audit-log-entry),
  [Data export schema](https://launchdarkly.com/docs/integrations/data-export/schema-reference)
- **Flagsmith** records flag/segment admin changes with author/time, has versioned flag states
  with `published_by`, and reports SDK evaluation counts as analytics (disabled by default in
  SDKs). [Audit logs](https://docs.flagsmith.com/administration-and-security/governance-and-compliance/audit-logs),
  [Feature versioning](https://docs.flagsmith.com/managing-flags/feature-versioning),
  [Flag analytics](https://docs.flagsmith.com/managing-flags/flag-analytics)
- **Unleash** offers opt-in per-flag impression data separate from change history.
  [Impression data](https://docs.getunleash.io/concepts/impression-data)
- **Directus** stores item revisions, permits revert, and filters revision access by item
  permissions. [Revisions](https://directus.com/docs/api/revisions)

The recurring architecture is: **the resource domain owns change history; evaluation/usage is a
separate bounded stream; security audit, where present, is another system.**

## 10. Risks and mitigations

- **Replay cost or patch drift in content history.** Reconstruct only on detail requests; use
  checkpoints and immutable whole-document snapshots where present. Reject malformed patches at
  write time; test replay against every write path.
- **History gaps from missed write paths.** Put the operation write in the transactional storage
  boundary, not in optional route audit arguments. Add a coverage test over content, layout,
  publish, archive, and unarchive entry points.
- **Privacy regression in evaluation data.** Keep the established no-subject-key boundary and
  preview exclusion in the contract and tests. Do not add identifiers casually.
- **Reactivation accident.** Unarchive always lands non-serving; tests assert no active/published
  state and no serving until the separate action.
- **Stale false positives.** Expose reason and threshold; exclude archived items; do not act
  automatically. A flag or content item that has a deliberate long-lived purpose is reviewed, not
  deactivated by the indicator.
