> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# BUILD STATUS — what is built, what is only written, and what is left

**Last verified:** 2026-11-26 (session close: code anchors re-read, all gates re-run, live smokes green — see §4a)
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
2. `EPIC-WORKFLOW-ENGINE` said **Active** and carried a definition of done, for a subsystem with **zero tables,
   zero routes and zero files**. It still has no execution, but P0 (the grammar and the gate) now exists — the
   header and the row below were corrected first, and then updated when P0 shipped.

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

### 3.1 Workflow engine — contract built (P0), execution not

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-WORKFLOW-004](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) | **BUILT — P0 + all four v1.1 features + `export`** | ten step types (incl. `transform`, `foreach`, `workflow`, `export`), `retry`/`catch` modifiers, `send.to` paths, the derived manifest with `modifiers`, JSONata determinism denylist, executor↔manifest drift; 86 domain tests | the two deliberate follow-ups in RFC-004 §7 (a wait inside `foreach`; a sub-workflow that parks) |
| [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) | **PARTIAL** | its §4 vocabulary is the implemented grammar (RFC-004); no driver, no executor, no `jsonata` | six executors, inline + durable drivers, `machine → workflow` translator |
| [RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) | **BUILT — P1 + hardening** | tables + `0023`; `advance()` with both drivers; event intake with a **correlation key**; `await` deadline branch; **claim/lease** (`0024`) with CAS writes; **claim-based parallel sweep** with a **per-tenant cap**, a **30 s per-run timeout** and a **backlog endpoint**; **retention** schedule (`workflows-retention`, 90 d, dry-run); 83 domain tests; executor↔manifest drift; live smoke closes and reopens the DB between two sends | delivery-layer dedupe (real `notify()`) is COMMS-005/P3's; alerting on the backlog is operator config |
| [RFC-WORKFLOW-003](../2026-11-25/RFC-WORKFLOW-003-LANDSCAPE.md) | reference | no code commitments | `transform`, `foreach`, `retry`/`catch`, sub-workflows, `fork`/`join` |
| [RFC-WORKFLOW-007](../2026-11-25/RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md) | **GATED** | decision recorded, no `executors/`; `task` is refused by the manifest and listed in `notYet` | ten acceptance tests, the swappability kit, the trigger |
| [RFC-COMMS-005](../2026-11-25/RFC-COMMS-005-WORKFLOWS.md) | **SPEC-ONLY** | reuse claims true (`notify()`, scheduler, `listActiveMemberUserIds`); the runner it needs now exists and is green | its phase 1 (comms steps as the first consumer) is unblocked — P3 |
| [EPIC-WORKFLOW-ENGINE](../2026-11-25/EPIC-WORKFLOW-ENGINE.md) | **PARTIAL** | P0 and P1 built; header corrected twice | DoD 4 (commerce on the inline driver, delete `machines`) and 6 (one real tenant flow); **P2 next** |
| [WORKFLOW-BUILD-SEQUENCE](../2026-11-25/WORKFLOW-BUILD-SEQUENCE.md) | plan — **P0, P1 done; P2 2/4** | gates recorded per phase | P2 remainder (`foreach`, sub-workflows) |

**Scale:** [ANALYSIS-WORKFLOW-SCALE](./ANALYSIS-WORKFLOW-SCALE.md) — the runner was capped at 50 sequential
advances/minute and matched `await` events by name only. Both are fixed (correlation key, claim/lease, parallel drain
`0024`), so worker count is now the throughput dial; **fairness and retention remain**, and the sweep stays dry-run by
default until an operator enables it.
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

### 3.3 Forms — 001 built and verified, the rest specified

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-FORM-000](../2026-11-23/RFC-FORM-000-PROGRAM.md) | **PARTIAL** | 001 shipped | 002/003/004 |
| [RFC-FORM-001](../2026-11-23/RFC-FORM-001-BASE.md) | **BUILT** | 12 field types, publish gate, `form_submissions` (+4 indexes), `forms.render`/`forms.submit`, `/f/<slug>` page, localized labels, admin panel — **browser pass 8/8** (login → panel → create → publish → submissions → public submit) | no code. One acceptance case is blocked by a **comms provider credential**: confirmation/operator mail fails with `No comms credentials configured`. Retention sweep verified as a schedule, never executed live. Detail: [build log](../2026-11-23/RFC-FORM-001-BUILD-LOG.md) |
| [RFC-FORM-002](../2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md) | **SPEC-ONLY** | visibility is explicitly deferred in `documents/src/forms.ts` | `evaluateForm`, closed AST, server re-derivation |
| [RFC-FORM-003](../2026-11-23/RFC-FORM-003-FIELDS-CAPTURE-OPS.md) | **SPEC-ONLY** | honeypot + tenant/address rate limits live in 001; `closeAfter` is **stored but never enforced** (`render` always returns `closed: false`) | signed uploads, `FieldPayment`, iframe/QR/popup, partial capture, close rules, export presets |
| [RFC-FORM-004](../2026-11-23/RFC-FORM-004-AI-AUTHORING.md) | **SPEC-ONLY** | only 3 AI targets exist | `generateForm`, draft validation + retry, field-level diff |
| [RFC-FORMS-LAYER](../2026-11-23/RFC-FORMS-LAYER.md) | **SUPERSEDED** | re-cut into FORM-000…004 | — |

### 3.4 Preview & review — **not built**, and the July design is dead

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [ADMIN-PREVIEW-AND-FLAGS-SCOPE](../2026-07-30/ADMIN-PREVIEW-AND-FLAGS-SCOPE.md) | **SUPERSEDED** | its `segments` primitive no longer exists; flags reject segment rules (`flags/flag-validation.ts:34-49`); banner added today | — (kept as history) |
| [PREVIEW-IMPLEMENTATION-PLAN](../2026-11-21/PREVIEW-IMPLEMENTATION-PLAN.md) | **BUILT — P0 + P1/P2 (session-cookie form)** | `documents.environment` (`0026`), `content_snapshots` + `snapshot_id` (`0027`), publish-to-preview + promote (upsert, drafts untouched, double-promote refused), environment-aware `resolveDocumentRefs`, live-only public list, **signed preview sessions** (`POST /api/preview/sessions`, `/preview/enter`, `/preview/exit`), **preview reads of layout *and* content** behind that cookie, **`preview.<slug>` host** (reserved label, parser skips it), **storefront preview bar with exit**; live check: preview layout + preview content resolve different bytes from live; **real HTTP flow verified** (enter → HttpOnly cookie → `previewMode: "preview"` + preview layout → exit → live) | toolbar selectors (locale/segment/revision), P3 share → P4 comments → P5 trace; **browser rendering of the bar is manual** |
| [REVIEW-LINK-OPTIONS](../2026-11-21/REVIEW-LINK-OPTIONS.md) | **SPEC-ONLY** | design for the above | — |
| [RFC-PREVIEW-001](./RFC-PREVIEW-001-AUDIENCE-PREVIEW.md) | **BUILT** (this change) | server-side `previewAudience` on `/api/edge/schema`, permission-gated, no attribution writes | the `environment` seam (unpublished content) remains PREVIEW-IMPLEMENTATION-PLAN P0 |
| [RFC-PREVIEW-002](./RFC-PREVIEW-002-PICKER-AND-ATTRIBUTION.md) | **BUILT — S1–S3** | SDK tags every event from the context (caller cannot un-tag); the client feeds the server-confirmed preview field; one picker button per audience row with a pure URL helper; 6 tests | S4 is the manual staging script (needs a seeded tenant + browser); S5 report filtering stays gated |
| [RFC-CLEANUP-001](./RFC-CLEANUP-001-DUPLICATES.md) | **BUILT** | one `CapabilityContext` (`@noname/verticals`), one `CatalogManifestRemote` (`@noname/documents`), both re-exported; dead `components/index.tsx` and stray `packages/e2e` deleted; verticals no longer depends on `@noname/server`; a test proves a vertical handler receives `clientAddress`; **§9: a third contract found after the RFC (edge response) now lives in `@noname/contracts` as a zod schema, the client copy is gone, and the edge service parses a real response against it** | §8 records a correction: `@noname/shared` forbids DTOs, so the owning package is the home; §9 records the contracts package and why not codegen |

### 3.5 Reports, pack, integrity

| Document | Status | Evidence | What is left |
|---|---|---|---|
| [RFC-REPORTS-001](../2026-11-25/RFC-REPORTS-001-EXPORTS-AND-LINKS.md) | **PARTIAL — object, storage, consumer** | `report_exports` + `report_export_downloads` (`0028`), the shared CSV writer (all four §6 rules), the HMAC download link with **row authority** (delete revokes; 30-day TTL), streaming download with an IP-hash audit row, the `ObjectStorage` port with **R2**, filesystem and memory adapters (**production without R2 is a boot failure**), one dataset (`forms.submissions`), `reports:read` / `reports:export`, and the workflow `export` step; live end-to-end: run done → export row → link → CSV | three more datasets; two §8 rules (run-time permission check, gate-skip expiry shortening); **R2 not live-verified here** (no bucket credentials — a deploy must exercise one export) |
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

1. **Workflow run-hardening — done.** Correlation, claim/lease, the parallel drain, fairness, retention, the per-run
   timeout and the **backlog endpoint** all shipped ([RFC-002 §11](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md)). The only
   remaining workflow item is not runner code: delivery-layer dedupe through the real `notify()`, which is
   COMMS-005/P3's, and alerting on the backlog, which is operator configuration.
2. **Preview host + admin toolbar — done** (session-cookie form). An editor mints a one-hour session, `/preview/enter`
   sets it as an HttpOnly cookie, and `/api/edge/schema` resolves layout **and** content from the preview environment;
   `preview.<slug>` maps to the same store and the storefront shows a preview bar with exit. Remaining inside this item:
   locale/segment/revision selectors in the toolbar — they stay URL-driven for now.
3. **Preview S4 + S5** — the picker and the event tag are built (RFC-PREVIEW-002 S1–S3). Remaining: run the five-check
   staging script (S4), and default report filtering (S5) only on its trigger.
4. **Reports** — RFC-REPORTS-001; the export object, its storage and its first consumer are built (row + R2/S3 file +
   signed link + download audit, one dataset, the workflow `export` step). Remaining: three more datasets, two §8 rules
   (run-time permission check, gate-skip expiry shortening), and one **deployment verification** — exercise an export
   against a real bucket (the R2 adapter cannot be live-verified in this environment).
5. **Forms 002/003/004** — logic, capture/ops, AI authoring.
6. **Comms 005** — now fully unblocked: the runner and all four v1.1 features exist (§3.1). P3.
7. **Gated** — 007 code step, pack G1, compute: each on its named trigger, not on enthusiasm.

**Duplicates cleanup is done** ([RFC-CLEANUP-001](./RFC-CLEANUP-001-DUPLICATES.md)): both contracts have one
definition, the dead component file and stray `packages/e2e` are gone, and §8 records that the RFC's own
"move to `@noname/shared`" prescription was wrong for this repo.

**Workflow P2 is complete** (all four v1.1 features: transform, retry/catch, foreach, sub-workflows). The two gaps
those features deliberately leave — a wait inside a foreach, a sub-workflow that parks — are recorded in
[RFC-004 §7](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) as follow-ups on the existing run-state model.

## 4a. Session close — what this run built, and what it deliberately did not

An autonomous work session (11 slices, each verified and committed) moved the register from "workflow P0 exists" to
the state above. What it built, in order:

| Slice | Evidence |
|---|---|
| Runner hardening: claim/lease, parallel sweep, fairness, retention, deadline branch, **backlog endpoint** | RFC-002 §11 H1–H11; 86 workflow tests; live smoke |
| Workflow P2: `transform`, `retry`/`catch`, `foreach`, sub-workflows | RFC-004; 86 tests; live child-run link |
| Preview P0 seam: `environment`, `content_snapshots`, publish-to-preview, promote, environment-aware refs | PREVIEW-IMPLEMENTATION-PLAN §2.2; live checks at each step |
| Preview **host + toolbar**: signed sessions, preview reads of layout and content, `preview.<slug>`, storefront preview bar | PREVIEW-IMPLEMENTATION-PLAN header + §2.2; 6 session tests, 2 edge tests, live preview-vs-live check, and a **real HTTP flow** (enter → HttpOnly cookie → previewMode + preview layout → exit → live) |
| Third wire contract: edge schema response moved to `@noname/contracts` (zod schema, inferred type), client copy deleted, server re-export | RFC-CLEANUP-001 §9; 3 contract tests + the edge service parses a real response |
| PREVIEW-002 S1–S3: SDK event tag, client context field, audience picker | RFC-PREVIEW-002 §8; 6 tests |
| Duplicates cleanup: one `CapabilityContext`, one `CatalogManifestRemote`, dead component file and stray package removed; **third contract (edge response) moved to `@noname/contracts`** | RFC-CLEANUP-001 §8–§9; grep counts 1/1; 3 contract tests |
| Reports: CSV rules (shared), `report_exports` + download audit, HMAC link with row authority, `ObjectStorage` port with **R2**/filesystem/memory adapters (production without R2 fails at boot), one dataset, **workflow `export` step** | RFC-REPORTS-001 §2.2; live export lifecycle and end-to-end run→file→link; 4 storage tests |

**What is deliberately not built** (not "in progress" — not started, and why):

| Item | Why not, and what it needs |
|---|---|
| PREVIEW-002 **S4** | a manual five-check staging script; needs a seeded tenant and a browser, not code |
| Preview toolbar **selectors** (locale / segment / revision) and **P3–P5** (share link, comments, trace) | the session + host they need now exist; each is its own design slice |
| **R2 live verification** for reports | the adapter and the "production without R2 fails at boot" guard are tested, but this environment has no bucket credentials — a deploy must exercise one export |
| Reports **three more datasets** (`commerce.orders`, `audiences.members`, `comms.deliveries`) and **two §8 rules** (run-time permission check, gate-skip expiry shortening) | each is a defined slice; the rules need an actor on the run and a runner-visible skip |
| **Forms 002/003/004**, **Comms 005** | multi-week domains; nothing was started so the tree never carries a half-built domain |
| Gated: RFC-007 code step, pack G1, compute | unchanged — still waiting on their named triggers |

**Gates at close:** `pnpm typecheck` green across all packages · `pnpm test` **1640 passed / 13 skipped** (full run,
including the contract tests) · biome clean on
every changed path (the ~80 pre-existing repo-wide findings are untouched) · live Postgres smokes green (workflow
sub-run + backlog, preview changeset, preview-vs-live layout+content, report export lifecycle, run→export→link) · a
**real HTTP preview flow** against a running server (enter → HttpOnly cookie → preview mode → exit) · working tree clean.

**To resume:** read §4 top to bottom; each item's "remaining" column is its definition of done. The register rule still
applies — a row changes in the same commit as the code.

## 5. Header corrections applied today

| Document | Was | Now | Why |
|---|---|---|---|
| EPIC-WORKFLOW-ENGINE | "Active" | "Active — P0 (contract) built; execution not" | the header now says which half exists |
| RFC-COMMS-001 | "Draft — approve before 002" | "Implemented" | gate, lanes and tables shipped |
| RFC-FORM-001 | "Draft" | "Implemented — base" | 12 field types, publish gate, submissions |
| SCHEDULES-RFC | "proposal" | "Implemented" | tables, API, worker, console |
| ADMIN-PREVIEW-AND-FLAGS-SCOPE | "Decision recorded" | "SUPERSEDED by RFC-PREVIEW-001" | segments replaced by audiences |

## 6. Gate status (was red, closed 2026-11-26)

`pnpm check` was **80 pre-existing diagnostics** repo-wide. That gate is now **closed**: `pnpm check`
reports 0 diagnostics across 1327 files, and `pnpm verify` (`check` + `typecheck` + `test`) is the single
shippable-commit command. Root cause and per-file fixes: [RED-GATE-001](./RED-GATE-001.md).

Keep it closed: run `pnpm fix` before committing (or `pnpm check` on your own paths and say so), and write
files as UTF-8 without BOM — a CP1252 em dash in one comment was enough to make Biome fail with an
internal error and hide everything behind it.

## 7. How to update this file

- Change the row **and** the document's status header in the **same commit** as the code.
- Evidence: name the file/route/table/test. "Implemented" without one is the failure this file exists to stop.
- If a document is replaced, add a two-line banner at its top pointing at the replacement, and mark the row
  **SUPERSEDED**. Do not delete the old document.
- Re-date "Last verified" only when every row was actually re-checked — otherwise date the rows you touched.
