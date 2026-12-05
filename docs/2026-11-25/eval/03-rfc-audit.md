> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# RFC status audit — the 30 RFCs of 2026-10-24 → 2026-11-25, against the code

**Date:** 2026-11-25 · **Scope:** [README-2026-11](../../README-2026-11.md) index, newest first · **Read-only on source.**
**Method:** every RFC's concrete commitments were extracted (tables, routes, types, behaviours, acceptance) and each was
searched in the repo with `grep`/`read` — routes in `packages/server/src/domains/**/routes*`, tables in
`packages/server/drizzle/*.sql` (schema is domain-local: `domains/*/schema.ts`; **there is no
`packages/server/src/drizzle`**), wiring in `bootstrap.ts`, types in `packages/*/src`. No server was started and no suite
was run. `[VERIFIED]` = read in source at `HEAD` (5e6835a); `[INFERRED]` = reasoned from adjacent files. The working tree
has uncommitted edits to `RFC-WORKFLOW-001` and `EPIC-WORKFLOW-ENGINE` plus an untracked
`RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md`; this audit reads the working tree.

## Verdict

- **The release/provenance and identity layers are real, and the docs understate them.** Edge identity assertion,
  layout catalogue, permission projection, tenant provisioning, schedules, progressive delivery V1/V2 and the release
  gate's verdict are implemented with tests [VERIFIED]. Five RFCs that say "proposal"/"draft" describe code that
  shipped (SCHEDULES, COMMS-001, TENANT-PROVISIONING, FORM-001) — a *status-drift* problem, not a truthfulness one.
- **The workflow engine is 0% built and three new RFCs design it.** No `workflows` domain, no `workflow_*` table, no
  `advance()`, no JSONata, no `/api/workflows/*` route — `grep` returns zero for every one of those tokens across
  `packages/`. Everything in WORKFLOW-001/002/003, COMMS-005 and the EPIC is **specified but not built** [VERIFIED].
- **The comms programme is the opposite**: COMMS-001…004 are implemented end to end (two lanes, gate, test mode,
  suppression, push, quiet hours, digest, broadcast, inbox) — which makes COMMUNICATION-LAYER's gap table stale by
  approximately one week [VERIFIED]. Forms are the same story for 001, and not at all for 002/003/004.
- **One RFC contradicts the repo about itself** (EPIC-WORKFLOW-ENGINE: "Active", zero code), one contradicts the
  security posture it claims (PERMISSION-PROJECTION: token forwarding, since removed), and the 2026-11-25 wave is
  entirely outside the revised 90-day scope in [DECISIONS-AND-SCOPE](../../2026-11-21/DECISIONS-AND-SCOPE.md) §D5/D7.
  **No in-scope RFC violates D6** — attestation appears only as platform-side release engineering [VERIFIED].

## Status by RFC

| RFC | Status | Built evidence | Missing pieces |
|---|---|---|---|
| `2026-11-25/RFC-WORKFLOW-001` | **SPEC-ONLY** | none: no `domains/workflows`; 0 grep hits for `WorkflowDriver`, `workflow_definitions`, `jsonata` | the whole model: 6 step executors, inline + durable drivers, `machine → workflow` translator |
| `2026-11-25/RFC-WORKFLOW-002` | **SPEC-ONLY** | none: no `workflow_runs`, no `/workflows/definitions`, no runner file | `advance()`, 3 tables, scanner query, step budget, idempotency keys |
| `2026-11-25/RFC-WORKFLOW-003` | **SPEC-ONLY** | reference document; no code commitments beyond the derived feature set | `foreach`, sub-workflows, `retry`/`catch`, `transform`, `fork`/`join` |
| `2026-11-25/RFC-COMMS-005` | **SPEC-ONLY** | reuse claims true: `notify()`, `schedules` scanner, `listActiveMemberUserIds` (`audiences/service.ts:192`), gate | every phase; phase 1 depends on an engine that does not exist |
| `2026-11-25/RFC-REPORTS-001` | **SPEC-ONLY** | **every "what exists" claim verified**: 10 000-row cap (`forms/submissions.service.ts:285,301`), route drops `truncated` (`forms/routes.ts:194`), no presign anywhere, 4 R2 adapters, `SendEmailInput` has no attachments (`notifications/ports.ts:10-14`), 4 dry-run schedules (`schedules/definitions.ts:25-52`) | `reports` domain, `report_exports`/`_downloads`, HMAC link, dataset registry, CSV writer, `/reports/download/:token` |
| `2026-11-25/EPIC-WORKFLOW-ENGINE` | **CONTRADICTED** | none — "Status: **Active**", a definition of done and a migration risk table | all six DoD items; also see contradictions §C4 |
| `2026-11-23/RFC-COMMS-000` | **PARTIAL** | 4 of 6 children shipped (`001`–`004`); sequencing held | 005/006; the operator-level pass bar is unverified |
| `2026-11-23/RFC-COMMS-001` | **IMPLEMENTED** | gate `notifications/gate.ts:1,36,79`; two lanes `queue.ts:11,27` + pools `worker.ts:67,233`; `comms_contacts/consents/suppressions/test_allowlist` in migrations; fatigue, breaker, admission | header still says "Draft — approve before 002 is written" |
| `2026-11-23/RFC-COMMS-002` | **IMPLEMENTED** | `adapters/push/apns.ts`, `fcm.ts`; `comms_device_tokens`; `/devices` routes `notifications/api.ts:196-208`; per-channel content | header accurate; nothing material found missing |
| `2026-11-23/RFC-COMMS-003` | **IMPLEMENTED** | `quiet-hours.ts`, `scheduled.ts`, `digest.ts:4`; tables `comms_scheduled`, `comms_digest_buffer`; `/scheduled` + cancel `api.ts:259,269` | — |
| `2026-11-23/RFC-COMMS-004` | **IMPLEMENTED** | `broadcast-{worker,queue,store}.ts`, `comms_broadcasts`, `/broadcast` `api.ts:280`; inbox `:302-345`; preference centre | — |
| `2026-11-23/RFC-FORM-000` | **PARTIAL** | 001 built; 002/003/004 not; slice order honoured | the ≈45–60 day programme |
| `2026-11-23/RFC-FORM-001` | **IMPLEMENTED** | 12 field types + publish gate + submission validator (`documents/src/forms.ts:16,311,341`); `form_submissions` (`forms/schema.ts:34`); `forms.render`/`forms.submit` (`forms/capabilities.ts:62,73`); fan-out; purge schedule | header says "Draft"; admin panel + `/f/<slug>` verified in the build log, not re-run here |
| `2026-11-23/RFC-FORM-002` | **SPEC-ONLY** | none — the contract explicitly defers: *"visibility itself is RFC-FORM-002"* (`documents/src/forms.ts:337-339`) | `evaluateForm`, closed AST, server re-derivation, steps/endings/piping |
| `2026-11-23/RFC-FORM-003` | **PARTIAL** | honeypot + timing (`submissions.service.ts:310`), `closeAfter` (`forms.ts:125`), tenant rate limits, spam status | signed upload ticket, `FieldPayment`, partial capture (`partial` is a filterable status with **no writer**: `ports.ts:79`, `routes.ts:87`), iframe/QR/popup, export presets, ops panels |
| `2026-11-23/RFC-FORM-004` | **SPEC-ONLY** | 3 AI targets only (`ai-generation/ports.ts:12,17,18`) | `generateForm`, draft validation + retry, field-level diff, templates fallback |
| `2026-11-23/RFC-AGENTIC-OPERATING-LAYER` | **PARTIAL** | scoped agent tokens (`agent_token_grants`), draft-only tools (`mastra/tools/generate-machine-draft.ts:21`), approve/reject `agent/routes/tasks.ts:137,160`, `agents/registry` routes | `agent_drafts`, budgets, kill switches, MCP endpoint, 6 of 8 agents (0 grep hits for `mcp`/`budget`) |
| `2026-11-23/RFC-COMMUNICATION-LAYER` | **SUPERSEDED** | its inventory is exact — 6 email adapters + Twilio verified; its planning is superseded by COMMS-000 by its own header | its three "real gaps" (push, digest, broadcast) shipped 2026-11-24/25; gap table is stale |
| `2026-11-23/RFC-FORMS-LAYER` | **SUPERSEDED** | claims verified: edge admits `POST /api/capabilities/*` (`workers/src/routes/public-routes.ts:48`), `forms.submitted` activity exists (`forms/activity.ts:10`) | re-cut into FORM-000…004 by its own header |
| `2026-11-23/WORKFLOW-BUILDER` | **SPEC-ONLY** | inventory true: `machines`, `schedules`, `notifications`, `audiences` (definitions/versions/experiences/attribution tables all exist) | the step-list builder, the 3 audience↔workflow joins, message variant |
| `2026-11-16/LAYOUT-CATALOGUE-RFC` | **IMPLEMENTED** | `@noname/layout-defaults` catalogue incl. `admin_shell`/`login`/`no_access` (`layout-defaults/src/index.ts:63-278`); provisioning never writes product docs (`tenant-registry/provisioning/service.ts:310`); `TENANT_DEFAULT_LAYOUT_ORG_ID`/`platform-layouts.sql` gone from code | nothing material; DB-state proof numbers (`productDocs=0`) not re-run here |
| `2026-11-16/PERMISSION-PROJECTION-RFC` | **IMPLEMENTED** | `edge/filter-spec.ts:91` + tests; `edge/service.ts:269,274,300`; capability tables `packages/auth/src/capabilities.ts:51`; `NoAccessPanel` (`catalog/src/admin-components.ts:605`) | its "token forwarding for `/api/edge/schema/:site`" is now **false** — see contradictions §C6 |
| `2026-11-21/RFC-EDGE-IDENTITY-ASSERTION` | **IMPLEMENTED** | `auth/src/edge-assertion.ts:32,34`; mint `workers/src/routes/proxy.ts:202`; JWKS `workers/src/index.ts:16`; origin verify `server/src/platform/org.ts:85-96`; inbound copy replaced (`proxy-identity.test.ts:128`) | — |
| `2026-11-12/TENANT-PROVISIONING-RFC` | **IMPLEMENTED** | `provisioning/api.ts:39,62,79,88,103,130`; delete + purge `tenant-registry/api.ts:116,132`; `tenant_provisioning` table | its "not built: hard delete" is stale; seed/domain steps and self-serve signup still absent |
| `2026-11-14/SCHEDULES-RFC` | **IMPLEMENTED** | `schedules`/`schedule_runs` tables, `api.ts:25-87`, `worker.ts`, 4 definitions, `SchedulesAdmin` in the catalogue | header still says "proposal" |
| `2026-10-24/RFC-EVAL-SERVICE` | **PARTIAL** | check catalogue `packages/eval/src/checks/{manifest,routes,browser}.ts`, registry, per-route assertions (`config.ts:6`), cache, `EVAL` queue, `domains/eval/api.ts:84-230`, `deploy/browser/deployment.yaml` | the container/scaling layer it specs: no Dockerfile in the repo, no KEDA/HPA in `deploy/`; §5.2 model-judged reviews |
| `2026-10-24/RFC-PROGRESSIVE-DELIVERY` | **PARTIAL** | V1 pinning: `machine_definition_versions` + `definitionVersion` on instances (`machines/schema.ts:55,84`); V2 channels `release_channels` + `release/api.ts:264-299`; pointer + rollback `:231-258` | V4 versioned bundles/pointer; KEDA/warm pool |
| `2026-10-24/RFC-DEPLOYMENT-TOPOLOGY` | **PARTIAL** | kustomize `deploy/base` (api/client/browser/infra) + `overlays/local`; blue/green selector as `release/environment-service.ts` | no repo `Dockerfile` (`glob` finds only vendored pm2 templates), no `NetworkPolicy`, no HPA |
| `2026-11-07/RFC-RELEASE-GATE` | **PARTIAL** | verdict `release/verdict.ts:16` (`pass/block/unverified`, never upgraded); server selector, client pointer, rollback; per-decision Evidence (`api.ts:132,237`) | change detection + skip keys, differential protocol (`DiffSummary`), `ContractResult`/`DataCheckResult`/`ConformanceResult` — zero grep hits; wave percentages/dwell |
| `2026-10-31/RFC-CRITICAL-REVIEW` | **SUPERSEDED** | a prior opinion, now largely acted on: `B1.structure` has its renderer marker (`client/src/platform/block-markers.tsx:17`); Evidence is per gate decision | its own open items (outcome metrics, retention) still open — see §"still true" |

**Tally of 30:** IMPLEMENTED 10 · PARTIAL 8 · SPEC-ONLY 8 · CONTRADICTED 1 · SUPERSEDED 3.

## Contradictions

**C1 — the epic numbers its own children two ways.** `EPIC-WORKFLOW-ENGINE.md:43-52` defines 003 = landscape,
004 = vocabulary, 005 = governance, 006 = migration; the order-of-work diagram at `:70-73` shows
`003 (vocabulary) → 004 (governance) → 005 (migration)`. `RFC-WORKFLOW-003` §3 then assigns "version pinning" to
**004** and "trigger types" to **005**, which is only correct under the diagram, not the table [VERIFIED].

**C2 — `call` is both v1 and a non-goal.** `RFC-WORKFLOW-001:253-255` recommends the `call` step to the tenant's own
HTTPS endpoint as the **v1 escape hatch**, and `RFC-WORKFLOW-002:47` puts `call:` in the algorithm and
`steps/call.ts` in the file list. `RFC-COMMS-005:84-85` lists "Arbitrary HTTP calls from a workflow" as a **v1
non-goal** because it "widens the trust surface". One of the two must give; as written, the first comms consumer forbids
a primitive its engine RFC requires [VERIFIED].

**C3 — "v1" means three different things.** `RFC-WORKFLOW-001:417-425`: "What v1 **must** include … sub-workflows,
`foreach`, `retry`+`catch`, `transform`". `RFC-WORKFLOW-003:81-86`: v1 = six steps, and those four are **v1.1**.
`EPIC-WORKFLOW-ENGINE:46-50`: the same four are RFC **004, "not written"**, 1 week. A reader cannot tell what ships in
v1 [VERIFIED].

**C4 — the epic is "Active" with no active work, and 007 exists while the epic says it does not.** No workflow code or
table exists (§table), yet the epic carries a definition of done, a risk register and a deletion criterion for
`domains/machines` (`EPIC:62`). It also states 007 is "**deliberately not written**" (`:52`) while
`docs/2026-11-25/RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md` sits untracked in the tree (`git status`) [VERIFIED]. If 007 is
being written, the epic's own gate ("only if a paying requirement appears") has been bypassed and nothing records that.

**C5 — status headers lag the code, in both directions.** Stale-*down*: COMMS-001 ("Draft — approve before 002 is
written" with 002/003/004 marked Implemented), SCHEDULES ("proposal" with tables, API, worker and console), FORM-001
("Draft" with a completed base), TENANT-PROVISIONING ("not built: hard delete" with `/purge` and `DELETE` live).
Stale-*up*: the EPIC. A status field nobody updates is worse than none, because it is the field a reader trusts first
[VERIFIED].

**C6 — PERMISSION-PROJECTION claims a mechanism that was deliberately removed.** It records as landed "token forwarding
for `/api/edge/schema/:site`" (`PERMISSION-PROJECTION-RFC.md`, landed list). Since EDGE-IDENTITY stage 2 the proxy
**strips** the credential on that read (`packages/workers/src/routes/proxy-identity.test.ts:67-70`), and the origin
projects from the signed assertion. The RFC's own supersession note points at EDGE-IDENTITY, but its "What landed" block
still asserts the old posture — the one sentence a security reader would quote [VERIFIED].

**C7 — COMMUNICATION-LAYER's gap table is inverted by one week of work.** It states zero APNs/FCM hits, no suppression,
no delay/digest/quiet hours, no broadcast (baseline `43d4a6e`). All four now exist (`adapters/push/{apns,fcm}.ts`,
`suppression.ts`, `quiet-hours.ts`, `digest.ts`, `broadcast-worker.ts`). The RFC is honest — it pins its baseline — but
the README index still summarises it as current, and COMMS-000 retains it as "the evidence base" [VERIFIED].

### Against DECISIONS-AND-SCOPE

- **D6 (attestation is internal) — clean.** No in-scope RFC offers attestation as a feature. RELEASE-GATE §8 keeps one
  Evidence record per gate decision, platform-side; EVAL writes tenant-scoped gate records, not release attestations
  [VERIFIED]. The repository has no customer-facing "verify" surface in any of the 30 documents.
- **D5 (commerce depth is out of scope) — strained, not violated.** `RFC-WORKFLOW-001:132-136` forbids new timed
  behaviour in `domains/machines` and makes its deletion the price of the new engine; `EPIC:62` makes "commerce runs on
  the inline driver with no p95 regression" a **definition-of-done item**. That is a commerce re-platform as a release
  blocker for an engine with no buyer-facing requirement behind it, on a decision that has not been approved.
- **D7 / revised scope — the 2026-11-25 wave is entirely outside it.** The revised order of work starts with
  *custom domains + TLS per tenant*, then one vertical end to end. None of the six 2026-11-25 documents mentions custom
  domains; all six are comms/report infrastructure. Nothing here says that is wrong — but the newest, most confident
  documents in the repo are the furthest from the decided scope [VERIFIED by reading all six].

## Still true from RFC-CRITICAL-REVIEW (a prior opinion, re-checked)

Two of its falsifications have been answered by code — the `data-block-type` marker it demanded now exists and is tested
(`client/src/platform/block-markers.tsx:17`, `block-markers.test.ts:8`), and the "per-run Evidence" flood was replaced by
per-gate-decision Evidence, exactly as recommended. Three of its findings stand: **no outcome metric** anywhere in the
eval/release path (no false-block-rate, no time-to-rollback), **no failure budget/triage owner**, and **no enforced cost
ceiling** per tenant per night. Its verdict ("the sequencing is not [sound]") also still reads correctly against the
2026-11-25 wave: another five RFCs of design before the first runner line.

## The five RFCs that most overstate what exists

1. **`EPIC-WORKFLOW-ENGINE`** — "Status: **Active**", a definition of done, a risk register and a migration gate, for a
   subsystem with **zero tables, zero routes, zero files**. Its only honest line is that 007 is unwritten, which the
   working tree contradicts. This is the one document a reader would cite as evidence that a workflow engine is underway.
2. **`RFC-WORKFLOW-001`** — written in the present indicative ("The platform runs **tenant-authored processes**", "One
   model"), and §6 issues a standing prohibition ("No new timed behaviour may be added to `domains/machines`") as if the
   replacement existed. Taken literally today, the rule stops the only timed capability the platform has (schedules
   feeding `machines`) in favour of a runner that is 0% built. The §10 admission ("we have not shipped the runner") is
   four hundred lines below the claim.
3. **`RFC-COMMS-005`** — its §4 heading, "What is reused (**nothing is rebuilt**)", is true and is exactly the problem:
   all six reused pieces exist, so the document reads as a short integration task. In fact its phase 1 depends on
   WORKFLOW-001 phase 1, which does not exist, so the comms-workflow acceptance criteria (restart survival, exactly-once
   send, facts in the run) cannot be attempted at all.
4. **`RFC-PERMISSION-PROJECTION`** — says "implemented locally", and it is; but its "What landed" list still includes
   edge token forwarding, which the edge now strips. For the one RFC whose subject is *what a session may see*, a stale
   mechanism sentence overstates the current security posture rather than merely the feature list.
5. **`RFC-EVAL-SERVICE`** — an architecture RFC whose containers, autoscaling, four sinks and two browser topologies have
   **no artefact in the repo** (no repo `Dockerfile`, only
   `localhost/noname-api:dev` image refs; no KEDA/HPA in `deploy/`), while the parts that do exist (the M/R/B/S
   check catalogue, assertions, cache, gate wiring) are undersold by the same document's framing. It is the inverse of the
   workflow epic: more built than claimed, in a document that claims a platform.

**Honourable mention — the honest one.** `RFC-REPORTS-001` is the only document in the set whose "what exists today" table
survived verification line for line (cap, dropped `truncated`, no presign, four R2 adapters, no attachment field, four
dry-run schedules). It should be the template: *inventory first, proposal second, status honest about both.*

---

**Limits of this audit.** No server was started and no suite was run, so acceptance criteria phrased as live behaviour
(COMMS-001's ten operator cases and five load tests, FORM-001's browser pass, LAYOUT-CATALOGUE's `productDocs=0`) are
`[INFERRED]` from code and tests, not observed. "Built" means the mechanism exists, is wired, and has tests — not that it
passes with real tenants.
