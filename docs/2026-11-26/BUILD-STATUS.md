# BUILD STATUS — what is built, what is only written, and what is left

**Last verified:** 2026-11-26 (against the working tree; code anchors re-read, prior audit
[`eval/03-rfc-audit`](../2026-11-25/eval/03-rfc-audit.md) used where its anchors still hold)
**Kind:** living register — **amend this file in place** when a row changes; do not fork a new dated copy.
**Companions:** [EPIC-WORKFLOW-ENGINE](../2026-11-25/EPIC-WORKFLOW-ENGINE.md) ·
[WORKFLOW-BUILD-SEQUENCE](../2026-11-25/WORKFLOW-BUILD-SEQUENCE.md) ·
[PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md)

---

## 1. Why this file exists

The repo has **30+ RFCs and design notes, and their status headers do not agree with the code.** Two failures
this week came from trusting a header instead of a grep:

1. `docs/2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md` was read as the current "segment preview" design. It is a
   July note whose primitive — visitor **segments** — was replaced by **audiences/experiences**; the flags layer
   now *rejects* segment rules outright.
2. `EPIC-WORKFLOW-ENGINE` says **Active** and carries a definition of done, for a subsystem with **zero tables,
   zero routes and zero files**.

So this file is the one place that answers "is it built?". Three rules keep it true:

- **A row changes in the same commit as the code it describes.** Building without updating the row is how the
  drift started.
- **Evidence is a file, a route, a table or a test — never a claim.** If it is not verified, the row says
  `[INFERRED]`.
- **A superseded document gets a banner, not a rewrite.** The history stays; the reader is warned.

## 2. Legend

| Mark | Means |
|---|---|
| **BUILT** | the mechanism exists, is wired, and has tests. Not "passes with real tenants". |
| **PARTIAL** | some of its commitments exist, named ones do not. |
| **SPEC-ONLY** | written, zero implementation. Safe to plan against; **not** safe to assume. |
| **GATED** | deliberately not scheduled; a named trigger starts it. |
| **SUPERSEDED** | replaced by another document; kept for history. |

## 3. Status by document

### 3.1 Workflow engine — all SPEC-ONLY, in build order

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) | **SPEC-ONLY** | no `domains/workflows`, no `WorkflowDriver`, no `jsonata` anywhere in `packages/` | all six executors, inline + durable drivers, `machine → workflow` translator |
| [RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) | **SPEC-ONLY** | no `workflow_runs` / `workflow_run_events`, no `advance()`, no `/api/workflows/*` | three tables, `advance()`, scanner query, step budget, idempotency keys |
| [RFC-WORKFLOW-003](../2026-11-25/RFC-WORKFLOW-003-LANDSCAPE.md) | reference | no code commitments | `transform`, `foreach`, `retry`/`catch`, sub-workflows, `fork`/`join` |
| [RFC-WORKFLOW-007](../2026-11-25/RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) | **GATED** | decision recorded, no `executors/` | ten acceptance tests, the swappability kit, the trigger |
| [RFC-COMMS-005](../2026-11-25/RFC-COMMS-005-WORKFLOWS.md) | **SPEC-ONLY** | reuse claims true (`notify()`, scheduler, `listActiveMemberUserIds`); its phase 1 is the runner above | every phase; blocked on 002 |
| [EPIC-WORKFLOW-ENGINE](../2026-11-25/EPIC-WORKFLOW-ENGINE.md) | **SPEC-ONLY** | header said "Active" — corrected today | all six DoD items; **P0 first** |
| [WORKFLOW-BUILD-SEQUENCE](../2026-11-25/WORKFLOW-BUILD-SEQUENCE.md) | plan | — | P0 → P7, one gate each |
| [ANALYSIS-XSTATE-DEPENDENCY-MAP](./ANALYSIS-XSTATE-DEPENDENCY-MAP.md) | analysis | nine consumer sites listed and true | the CI import rule, the translator test, the load harness |

### 3.2 Comms — built, with one stale header

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-COMMS-000](../2026-11-23/RFC-COMMS-000-PROGRAM.md) | **PARTIAL** | 4 of 6 children shipped | 005 (blocked on the runner), 006 |
| [RFC-COMMS-001](../2026-11-23/RFC-COMMS-001-FOUNDATION.md) | **BUILT** | gate, two lanes, `comms_contacts/consents/suppressions/test_allowlist` — header said "Draft", corrected today | operator-level pass bar unverified |
| [RFC-COMMS-002](../2026-11-23/RFC-COMMS-002-CHANNELS.md) | **BUILT** | APNs/FCM adapters, `comms_device_tokens`, `/devices` | live push with real credentials |
| [RFC-COMMS-003](../2026-11-23/RFC-COMMS-003-TIME.md) | **BUILT** | `quiet-hours.ts`, `scheduled.ts`, `digest.ts`, `comms_scheduled` | — |
| [RFC-COMMS-004](../2026-11-23/RFC-COMMS-004-CONTROL-SURFACE.md) | **BUILT** | `broadcast-*`, `comms_broadcasts`, inbox, preference centre | broadcast UI panel |
| [RFC-COMMUNICATION-LAYER](../2026-11-23/RFC-COMMUNICATION-LAYER.md) | **SUPERSEDED** | inventory exact; planning replaced by COMMS-000 | gap table stale by one week |

### 3.3 Forms — 001 built, the rest specified

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-FORM-000](../2026-11-23/RFC-FORM-000-PROGRAM.md) | **PARTIAL** | 001 shipped | 002/003/004 |
| [RFC-FORM-001](../2026-11-23/RFC-FORM-001-BASE.md) | **BUILT** | 12 field types, publish gate, `form_submissions`, `forms.render`/`forms.submit` — header said "Draft", corrected today | browser pass re-run |
| [RFC-FORM-002](../2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md) | **SPEC-ONLY** | visibility is explicitly deferred in `documents/src/forms.ts` | `evaluateForm`, closed AST, server re-derivation |
| [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) | **PARTIAL** | honeypot, `closeAfter`, rate limits | signed uploads, `FieldPayment`, iframe/QR/popup, export presets |
| [RFC-FORM-004](../2026-11-23/RFC-FORM-004-AI-AUTHORING.md) | **SPEC-ONLY** | only 3 AI targets exist | `generateForm`, draft validation + retry, field-level diff |
| [RFC-FORMS-LAYER](../2026-11-23/RFC-FORMS-LAYER.md) | **SUPERSEDED** | re-cut into FORM-000…004 | — |

### 3.4 Preview & review — **not built**, and the July design is dead

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [ADMIN-PREVIEW-AND-FLAGS-SCOPE](../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md) | **SUPERSEDED** | its `segments` primitive no longer exists; flags reject segment rules (`flags/flag-validation.ts:34-49`); banner added today | — (kept as history) |
| [PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md) | **SPEC-ONLY** | no `content_snapshots`, no `documents.snapshot_id`, no `environment` on documents | P0 seam (≈1.5 wk) → P2 host → P1 toolbar → P3 share → P4 comments → P5 trace |
| [REVIEW-LINK-OPTIONS](../2026-11-21/REVIEW-LINK-OPTIONS.md) | **SPEC-ONLY** | design for the above | — |
| [RFC-PREVIEW-001](./RFC-PREVIEW-001-AUDIENCE-PREVIEW.md) | **BUILT** (this change) | server-side `previewAudience` on `/api/edge/schema`, permission-gated, no attribution writes | the `environment` seam (unpublished content) remains PREVIEW-IMPLEMENTATION-PLAN P0 |
| [RFC-CLEANUP-001](./RFC-CLEANUP-001-DUPLICATES.md) | **SPEC-ONLY** | none yet; the three duplicates were re-verified today | delete the dead component file and the stray `packages/e2e`; unify `CapabilityContext` + `CatalogManifestRemote` in `@noname/shared` |

### 3.5 Reports, pack, integrity

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-REPORTS-001](../2026-11-25/RFC-REPORTS-001-EXPORTS-AND-LINKS.md) | **SPEC-ONLY** | no `reports` domain; no presign anywhere; `notify()` has no attachment field | `reports` domain, export rows, HMAC link, dataset registry, CSV writer |
| [RFC-PACK-001](./RFC-PACK-001-TRUST-MODEL.md) | **GATED** | decision recorded; implementation gated on §9 | G1 (spec/runtime SDK), G2 packs, G3 public code |
| [INCIDENT-EVIDENCE-PACK-001](./INCIDENT-EVIDENCE-PACK-001.md) | evidence | not an RFC | — |
| [INTEGRITY-RECORD-DESIGN](../2026-11-20/INTEGRITY-RECORD-DESIGN.md) | **PARTIAL** | P0–P4, P6, P7 implemented | P5 → the verifier RFC below |
| [RFC-RELEASE-RECORD-VERIFIER](../2026-11-20/RFC-RELEASE-RECORD-VERIFIER.md) | **SPEC-ONLY** | deferred on purpose | independent verifier |

### 3.6 Platform — built, and the headers understate it

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [LAYOUT-CATALOGUE-RFC](../2026-11-16/LAYOUT-CATALOGUE-RFC.md) | **BUILT** | `@noname/layout-defaults` catalogue incl. `admin_shell`/`login`/`no_access` | DB-state proof re-run |
| [PERMISSION-PROJECTION-RFC](../2026-11-16/PERMISSION-PROJECTION-RFC.md) | **BUILT** | `edge/filter-spec.ts`, capability tables, `NoAccessPanel` | one stale sentence claims token forwarding, since removed |
| [RFC-EDGE-IDENTITY-ASSERTION](../2026-11-21/RFC-EDGE-IDENTITY-ASSERTION.md) | **BUILT** | mint/verify, JWKS, origin verification | — |
| [TENANT-PROVISIONING-RFC](../2026-11-12/TENANT-PROVISIONING-RFC.md) | **BUILT** | provisioning API, delete + purge, `tenant_provisioning` | self-serve signup |
| [SCHEDULES-RFC](../2026-11-14/SCHEDULES-RFC.md) | **BUILT** | `schedules`/`schedule_runs`, API, worker, console — header said "proposal", corrected today | — |
| [RFC-RELEASE-GATE](../2026-11-07/RFC-RELEASE-GATE.md) | **PARTIAL** | verdict, selector, rollback, per-decision Evidence | change detection, differential protocol, conformance results |
| [RFC-PROGRESSIVE-DELIVERY](../2026-10-24/RFC-PROGRESSIVE-DELIVERY.md) | **PARTIAL** | pinning + channels + pointer/rollback | V4 bundles, KEDA/warm pool |
| [RFC-DEPLOYMENT-TOPOLOGY](../2026-10-24/RFC-DEPLOYMENT-TOPOLOGY.md) | **PARTIAL** | kustomize base + overlays, blue/green selector | repo `Dockerfile`, `NetworkPolicy`, HPA |
| [RFC-EVAL-SERVICE](../2026-10-24/RFC-EVAL-SERVICE.md) | **PARTIAL** | check catalogue, registry, assertions, cache, gate wiring | the container/scaling layer it specs |
| [RFC-AGENTIC-OPERATING-LAYER](../2026-11-23/RFC-AGENTIC-OPERATING-LAYER.md) | **PARTIAL** | scoped tokens, draft-only tools, approve/reject | `agent_drafts`, budgets, kill switches, MCP endpoint |
| [RFC-CRITICAL-REVIEW](../2026-10-31/RFC-CRITICAL-REVIEW.md) | **SUPERSEDED** | largely acted on | outcome metric, failure budget, cost ceiling |

## 4. What is left — the literal order

1. **Workflow P0** — `document.ts` + `GET /api/workflows/capabilities` + publish-time rejection + the
   manifest/executor drift test. Everything in §3.1 hangs off it.
2. **Preview P0 seam** — `documents.environment` + `content_snapshots` (PREVIEW-IMPLEMENTATION-PLAN §3). The
   audience preview that shipped today is the *variant* half only.
3. **Duplicates cleanup** — [RFC-CLEANUP-001](./RFC-CLEANUP-001-DUPLICATES.md): dead component set,
   hand-duplicated types, the stray `packages/e2e` directory.
4. **Reports** — RFC-REPORTS-001; the workflow `export` step is one consumer of it, not the blocker.
5. **Forms 002/003/004** — logic, capture/ops, AI authoring.
6. **Comms 005** — only after the runner exists (§3.1).
7. **Gated** — 007 code step, pack G1, compute: each on its named trigger, not on enthusiasm.

## 5. Header corrections applied today

| Document | Was | Now | Why |
|---|---|---|---|
| EPIC-WORKFLOW-ENGINE | "Active" | "Active — 0% built; P0 next" | zero code exists |
| RFC-COMMS-001 | "Draft — approve before 002" | "Implemented" | gate, lanes and tables shipped |
| RFC-FORM-001 | "Draft" | "Implemented — base" | 12 field types, publish gate, submissions |
| SCHEDULES-RFC | "proposal" | "Implemented" | tables, API, worker, console |
| ADMIN-PREVIEW-AND-FLAGS-SCOPE | "Decision recorded" | "SUPERSEDED by RFC-PREVIEW-001" | segments replaced by audiences |

## 6. Known red gate (recorded, not fixed here)

`pnpm check` reports **80 pre-existing diagnostics** repo-wide at this commit. The files touched by the preview work and
the header corrections are clean; the failures are elsewhere. Do not read "lint passes" in older commits as current —
until the count is zero, run `biome check` on your own paths and say so. Fixing 80 unrelated files would bury a
reviewable change, so it belongs in its own pass (the natural home is [RFC-CLEANUP-001](./RFC-CLEANUP-001-DUPLICATES.md)).

## 7. How to update this file

- Change the row **and** the document's status header in the **same commit** as the code.
- Evidence: name the file/route/table/test. "Implemented" without one is the failure this file exists to stop.
- If a document is replaced, add a two-line banner at its top pointing at the replacement, and mark the row
  **SUPERSEDED**. Do not delete the old document.
- Re-date "Last verified" only when every row was actually re-checked — otherwise date the rows you touched.
