# RFC backlog — what is actually left, verified against the tree

**Date:** 2026-12-04 · **Tree:** `main` @ `e1dc1d11` · **Kind:** inventory + evidence, no source changed.
**Companions:** [LANE-PLAN](LANE-PLAN.md) (sequencing and ownership) · [rfc-lanes.json](rfc-lanes.json) (machine-readable).
**Reads:** [BUILD-STATUS](../2026-11-26/BUILD-STATUS.md) (2026-11-26) · [AUDIT-STATUS](../2026-11-28/AUDIT-STATUS.json) (live) ·
[eval/03-rfc-audit](../2026-11-25/eval/03-rfc-audit.md) (2026-11-25) · the RFCs themselves.

---

## 0. Method, and what this document is not

Every row below was checked against the tree at `e1dc1d11`, not against a document header. An anchor is named
for each state: a file, a route, a table, or a `grep` that returns zero. No row relies on a document header alone.

**Not verified this round:** no full suite, no build, no live walk. So this is a static audit of *what exists*,
which is the same bar `eval/03-rfc-audit` used. It is enough to plan lanes; it is not a release gate.

**Concurrency observed while writing this.** Another writer was active on `main` and on the collab paths:
`HEAD` moved from `e1dc1d11` to `74443891` at ~22:10, with edits in `packages/client/src/components/rich-text/`
and a new `collab-scope.ts`, plus a stray zero-byte `$null` at the repo root. Those paths are **not** part of this
plan's base and must not be swept into a lane commit. Re-read `HEAD` and `git status` before dispatching Wave 1;
the plan's ownership rules assume one integrator, and today the repository has two.

**Two backlogs exist and they are often confused:**

| backlog | state on 2026-12-04 | what it means |
|---|---|---|
| **Code-quality audit pack** (`2026-11-26`, 190 findings) | **187 FIXED · 1 PARTIAL · 2 SKIPPED · 0 OPEN** | remediation is done. The one PARTIAL is a production bucket policy, not code. The 2 SKIPPED need a human (external IdP, credential rotation). |
| **Product RFC backlog** (this document) | **28 code workstreams in 8 clubs** | the feature surface the RFCs promised and the tree does not yet have. |

So "what is left to build" is no longer the audit. It is the product programme: workflow engine → operator,
forms 002–004, reports datasets, preview/review, release engineering, agentic layer, tenant surface. The lane plan
sequences it.

---

## 1. What is already built (so it is not planned twice)

The 2026-11-25 RFC audit was accurate when written and is now **stale in the optimistic direction** — a week of
work landed the central promises. Verified at `e1dc1d11`:

| Area | What exists now | Anchor |
|---|---|---|
| Workflow **contract** (P0) | ten step types incl. `transform`/`foreach`/`workflow`/`export`, `retry`/`catch`, derived manifest, publish gate, drift test | `domains/workflows/{document,capabilities}.ts` |
| Workflow **runner** (P1) | `advance()`, inline + durable drivers, event intake with correlation key, claim/lease, parallel sweep, retention, backlog endpoint | `domains/workflows/{runner,service,store}.ts`, migrations `0023`–`0025` |
| Workflow **vocabulary v1.1** (P2) | all four deferred features; two recorded gaps (wait-in-foreach, parking sub-workflow) | `RFC-WORKFLOW-004` §7 |
| Preview **seam + host** | `environment`, `content_snapshots`, preview sessions (HttpOnly), `preview.<slug>`, admin preview bar, audience picker + SDK tag | `domains/preview/**`, `documents` migrations `0026`–`0027` |
| Reports **core** | export object + HMAC download link (row authority), audit of downloads, `ObjectStorage` port with R2/filesystem/memory, workflow `export` step, **one** dataset | `domains/reports/**`, migration `0028` |
| Comms 001–004 | gate, two lanes, contacts/consents/suppressions, push, quiet hours, digest, broadcast, inbox, preferences | `domains/notifications/**` |
| Forms 001 | 12 field types, publish gate + immutable version, `form_submissions`, `forms.render`/`forms.submit`, `/f/<slug>`, admin panel, 8/8 browser pass | `documents/src/forms.ts`, `domains/forms/**` |
| Auth / storage splits | identity vs authorization services; `DocumentStorage` partitioned into nine aggregate stores | `domains/auth/**`, `documents/adapters/**` |
| Kernel extraction | `kernel/{utils,http,errors,auth,documents,run,runtime,outbox,relay}`; outbox table `0041` | `server/src/kernel/**` |
| Contracts boundary | every client read parsed through `@noname/contracts` (CON-01 / CLI-09) | `packages/contracts` |
| Agent supervision (partial) | scoped tokens, draft-only machine tool, human-approval guards that gate real tools, token budgets + console policy | `domains/agent/**`, `SRV-EX-08/09` |
| Deployment artefacts | `deploy/{app,client,browser}/Containerfile`, kustomize base + local overlay, browser pool deployment | `deploy/**` |
| Collab surface scope | richtext collaboration is opt-in per surface | `docs/2026-12-04/COLLAB-SURFACE-SCOPE.md` |

`RFC-CLEANUP-001`, `RFC-PREVIEW-001/002` (S1–S3), `RFC-PACK`'s signing half, `SCHEDULES`, `LAYOUT-CATALOGUE`,
`EDGE-IDENTITY`, `PERMISSION-PROJECTION`, `TENANT-PROVISIONING`, `AUTH-05`, `SEED-01` are built and should not be
re-planned. `RFC-COMMS-005` is the next unbuilt child of COMMS-000, and the runner it was waiting for is green.
`COMMS-006` (agent comms) is **unwritten** — a writing task that follows F1, not a build task.

---

## 2. Backlog by club

Legend: **BUILT** / **PARTIAL** / **SPEC-ONLY** / **GATED** / **OPS** (deployment or human action, no code).
Size is the RFC's own estimate, not a fresh one.

### A — Automation (workflow engine → product)

| ID | Document | State | Evidence at `e1dc1d11` | What is actually left | Size |
|---|---|---|---|---|---|
| A1 | RFC-COMMS-005 (P3) | **BUILT (live)** | send through the real gate with the skip reason in run facts, await from the delivery-callback enqueue, resolve/switch, seeded welcome-series; live: run parked at the 2-day wait (next_step_at +2d), resume took the default branch, exactly one branch send (deliveryId), no-recipient and no-userId refusals name the missing input | — | done |
| A2 | WORKFLOW-BUILD-SEQUENCE P4 | **BUILT** | /admin/workflows: definitions list/detail, step-list builder derived from the server capabilities schema, inline validate tagged to the draft revision, audience picker with the runner switch scope, template preview, run history + why-skipped, run-list read; live: panel lists welcome-series v1 (7 steps) with no console errors | — | done |
| A3 | P5 API + SDK | **BUILT (live)** | External workflow API (session JWT **or** a scoped `nnwf_` token verified first; every request/response contract-parsed; `GET /runs/:id/events?afterSeq=&limit=`, `POST/GET/DELETE /tokens`; explicit codes) + **generated** `@noname/contracts/workflows-sdk` (pure generator, `--check` byte-exact, drift test with a positive control) + scoped HMAC token with a documents-row revocation list (row authoritative for scopes, mint validates the published name and signs before writing, evidence audit) + projections that hide leases/permissions/reserved facts. Delivery is scoped into the queue/worker/both stores. Merged `e0b1f3c6`, wiring `ee7f3460`, tag `l24-merged` | live walk 2026-12-08: mint 200, `POST /runs` with the token parked (`waiting`, step `pause`), read 200, `deliver` 202 → run `done` once, `resume` 200 → `done`, events page 200 (3 events), wrong workflow → 403 `WORKFLOW_WORKFLOW_MISMATCH`, revoke 200 → reuse 401 `WORKFLOW_TOKEN_REVOKED`; regression 6/6. Tenant-mismatch arm left to unit tests (needs a second seeded host) | — |
| A4 | RFC-WORKFLOW-004 §7 follow-ups | **BUILT (live)** | `wait` inside `foreach` (per-item cursor) and **parking sub-workflows**: a `workflow` step whose callee parks parks the parent (`waiting`, `next_step_at: null`, link in `facts.__subWorkflow`) and the child's terminal state drives it exactly once (claim CAS; done→continuation with the child's result, failed→parent fails with the child's reason, cancelled→cascade both ways); one child per step, corrupt link fails safely, unleased child reclaimable, recovery query tested against Postgres. Merged `9f3c0f6e`, tag `l23-merged` | live walk 2026-12-08 (`order-after-pay` → `pay-wait`): parent `waiting` at `call`, `parked` event carries `subWorkflow {runId,name}` + `nextStepAt:null`, backlog `waiting:2, due:0, parkedOnChild:1`; `payment.await` → child `done` (`parentRunId`/`parentStepId` set), parent events `run_started,step_started,parked,resumed,step_started,step_completed,finished` — **exactly one** finish | — |
| A5 | EPIC DoD 4 · RFC-WORKFLOW-005/006 | **VERIFIED (2026-12-09)** — cutover merged (`l31-merged`), XState + shadow deleted, start pin + retirement blast radius wired, estate gate 324/324 edges mismatch 0, money-path walk passed (`docs/2026-12-08/WALK-A5-CUTOVER.md`); A5c decided by ADR and executing as L34 | `domains/machines` still computes commerce; the translated estate is published. **A5a (L25):** RFC-005 governance. **A5b part 1 (L28):** RFC-006 translator (one document per (version,event), typed refusals) + parity + execution + backfill plan. **Part 2a (L29):** engine split (async three-way computer port, occurrence identity, contract-checked targets), engine actor + pinned start, guard equivalence in the vertical, real read + gates + map. **Part 2b (L30):** operator publish path (306 documents applied and converged on the local DB), shadow (pinned, no effects, isolated, stamped/purged), measurement (460 transitions, 18/18 edges, ratio 23.9× vs 120×, 13.8 writes/transition, mismatch 0), and the **P0 fix: the commerce guard had been unregistered since `52abc684`** (payments silently refused). Merged `da84d536` (+ `833c4833`), tag `l30-merged`, decision `DECISION-MACHINE-DOMAIN-END-STATE.md`. **A5c** is decided by the accepted ADR `docs/2026-12-08/ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT.md` (owner 2026-12-08): **single-phase hard rename, no compatibility** — `domains/machines` → `domains/runtime`, `Aggregate*`, `/api/runtime/*`, `runtime.*` events, `noname_runtime_*` metrics, one migration renaming the tables and dropping the legacy `machines` table, aggregate-type port + manifest `aggregateTypes`. Queued as **L34** after L31/L32/L33 merge and their walks | **L31:** Postgres-backed measurement + a bounded live zero-mismatch window (the only cutover evidence; the cutover is irreversible), then swap the computer, pin starts, delete in step order, live 6/6 + walk | L31 ~2 d + window |
| A6 | Ops | **VERIFIED (2026-12-09, WALK-A6-SWEEP)** — L53's scheduled `replay-retention-sweep` enabled (1-minute pattern) and observed live: dry-run said 25, the live tick removed exactly 25 (chunk rows 182→157), next tick 0; the orphan rule was exercised by deleting 6 replay blobs of an old session → next tick removed exactly its 6 rows (157→151). Enabling requires a platform-operator (the tenant admin cannot open `/admin/platform`), recorded as the operating note | sweep is dry-run by default; backlog endpoint exists | enable the sweep per tenant; alert on `waiting/due/oldest` | config |

### B — Forms (one base, three feature RFCs)

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| B1 | RFC-FORM-002 logic & compute | **BUILT** | one `evaluateForm` shared by submit + renderer; server re-derivation; hidden-answer reject/drop; required-when-visible; forward refs; frozen published revision; steps/endings/piping; computed AST; builder transition gate validating with the server's own validator; L1–L8 tests + live editor walk | — (built, merged `7f02211f`; catalogue label props remain a wiring request) | done |
| B2 | RFC-FORM-003a fields & trust | **VERIFIED (2026-12-09, W9)** | uploads (ticket row, presigned PUT, magic-byte check, deletion on reject/purge), payments (frozen price, awaiting-before-money, real commerce.checkout.paid), partial capture (same row, notice, retention, resume), spam stack, double opt-in; wired in routes/forms + bootstrap + the settlement publisher; live: a file+partial form was created, published and renders the notice + file input | live: a real bucket upload, a provider settlement, and the confirmation mail (external credentials); catalogue blocks for the builder | 0.5 d walk |
| B3 | RFC-FORM-003b distribution & ops | **VERIFIED (2026-12-09, W2)** |popup`, public-origin share/QR, `frame-ancestors 'self'` live), export presets, `partial` lifecycle, search/date filter, bounded bulk, retention panel, §5.3 close page (`closedMessage`/`closeAfter`/`closeAt`), `embed.js` served at the edge, and the five residuals: scrypt password gate (published-revision, signed cookie, redacted reads), `tags text[]` + GIN, force-delete with settlement metadata (audit **before** delete), one-key settings PATCH with `baseHash`, generated `search_text` + trigram index (0055). Merged through `1088abb9` | distribution over one published revision (`?mode=embed|popup`, public-origin share/QR URLs, `frame-ancestors 'self'` live), export presets, `partial` counts/filters, submissions search/date filter, bounded bulk (per-row auth; paid unspammable; archive tombstone vs purge), retention/quota panel over B2 usage, the §5.3 closed page with `closedMessage`/`closeAfter`/`closeAt` (frozen window), and `embed.js` (edge `/embed.js` + build copy) with the redirect receiver. Merged `bfc04791`+`50b871dc`+`30587f3f`+`6636ad73` | **named residuals:** password gate, bulk tag, force-delete with settlement, search index migration, settings PATCH; live walks owed (search/bulk/retention/close/embed) | 1 d |
| B4 | RFC-FORM-004 AI authoring | **VERIFIED (2026-12-09, W3)** | `generateForm` as the fourth target (publish-validator parity, settings/fixtures stripped, retry scoped by `ContentParseError`, semantic patches with `baseHash`); the admin surface (prompt → diff → Apply via POST/PUT, `mode: mock` labelled with no Apply, named codes); 9 starter templates (RFC band 8–12) as the 503 fallback; and server-side `baseHash` on update (409 `FORM_PATCH_STALE`) closing Handoff A. Merged `b00617bd` + `5fcca34d` + `3a9abe5e` | a live generate/apply walk with a configured provider; tenant-authored templates | 0.5 d |

### C — Reports and data out

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| C1 | RFC-REPORTS-001 datasets | **BUILT** | four datasets registered; the three read ports + the §10 audit sink wired in composition (`28299a1a`); live `POST /api/reports/exports` for `commerce.orders` → 201 and a download link | — | done |
| C2 | REPORTS §8 rules | **BUILT** | run-time permission check (kernel ∪ vertical, fail-closed); skipped sends withdraw the export they carried (≥2 exports → withdraw nothing + `undetermined`); runs record vertical permissions; `workflow_run_id` written | the live skipped-send export walk | done |
| C3 | R2 live proof | **DONE (owner-attested 2026-12-09)** — owner confirmed the real-bucket export proof; no agent evidence for the bucket itself (owner-only credentials). Adapter + production boot guard remain tested in-repo | adapter + "production without R2 fails at boot" guard are tested; no bucket credentials here | one export against a real bucket at deploy | deploy |

### D — Preview, review and collab

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| D1 | PREVIEW toolbar selectors | **BUILT** | signed view-context cookie (locale/audience/changeset/live), one precedence rule, per-request audience authority, live drops the snapshot; merged `17f908bf` | live selector walk (editor) | done |
| D2 | PREVIEW P3 share + approval | **VERIFIED (2026-12-09, W10 + D2.1–D2.4)** | durable `review_share` row, signed link, server-rendered reviewer page, approval by token+row, revoke route/UI, 10-min session, stale fingerprint; **anonymous routes reachable at the edge** (unknown share 404, session 200) | full create→open→approve→stale→revoke walk with a real changeset | ~0.5 d |
| D3 | PREVIEW P4 comments | **VERIFIED (2026-12-09, W4)** | `preview_comments` (0054) as a durable aggregate; per-section anchors with derived carry-forward/orphaning; reviewer writes by token (author derived, no resolve); resolve/reopen under `content:draft_write`; client review panel. Merged `61075c88`/`2cde27db` | comment → carry-forward → orphan → resolve walk | 0.25 d |
| D4 | PREVIEW P5 trace | **VERIFIED (2026-12-09, W5)** | derived decision trace (governing verdict, approve-vs-current fingerprint using the promote guard's own function, blockers, revoked links, comment counts, timeline); the promote route refuses on the trace's blockers (one ack flag for judgement blockers; closed/truncated always 409); promotion audit read for attribution. P5's resolution trace is explicitly re-scoped in the plan | promote → stale → ack → attributed walk | 0.25 d |
| D5 | RFC-PREVIEW-002 S4/S5 | **VERIFIED (2026-12-09, S4 via W4/W5/W10/D1.1-D2.4; S5 trigger-gated)** | `scripts/preview-staging-checks.mjs` prints the five S4 checks and runs the unauthenticated probes; S5's trigger recorded as unobserved | S4 executed against a live stack (coordinator) | 0.5 d |
| D6 | B5 duplicate seams | **VERIFIED (2026-12-09, W1)** | one `@noname/collab` automerge protocol (client + server copies deleted, `client → collab ← server`, no cycle) and one `@noname/auth/service-account` token helper (scripts, eval, kernel, management copies deleted; only auth + the FCM adapter remain); capability guard with stale-allowlist failures, all roots/extensions/specifier forms and a browser-subpath ban, mutation-proven. Merged `42694d8b` | — | done |

### E — Release, delivery and trust

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| E1 | RFC-RELEASE-GATE change detection | **BUILT (via E2)** | change detection + skip keys are live in E2 (domains/release/differential.ts) | detect changed gates, skip unchanged keys, record the skip | 2–3 d |
| E2 | Release-gate differential protocol | **BUILT (live walk owed)** | four result shapes + fail-closed verdict; changed-gate detection with E1 skip keys; `POST/GET /api/releases/:id/differential` (executor only for unskipped gates; posted envelope suppresses execution); evidence in the existing gate row; promotion refuses on block, requires an ack of the newest unverified, must-verify families, allowlist/expiry/24-sample rules, exhausted-window fail-closed; validate-before-append. Merged `ae43f822` | the platform two-release differential walk | 0.5 d walk |
| E3 | RFC-PROGRESSIVE-DELIVERY V4 | **BUILT (static); live observation + V4 extras DEFERRED by owner** | pinning, channels, pointer/rollback shipped; **warm pool** `ScaledObject/browser` on the eval queue (floor 1, max 6, no scale-to-zero), prod overlay replaces the browser HPA, worker wired (`EVAL_CDP_ENDPOINT`/`EVAL_API_BASE`) plus the missing `worker → api:3000` edge, 15 validator rules, 90 deploy tests. Merged `3b4ae525`. **Owner decision 2026-12-08:** the live KEDA scaling observation is deferred to the real cluster (installing KEDA on the laptop is an environment experiment, not product code), and the V4 extras (bundle pin at the pool boundary, warm/ready assertion at promotion) are deferred until evals are load-bearing | deferred (owner) | — |
| E4 | RFC-DEPLOYMENT-TOPOLOGY | **BUILT (static)** | 31-policy default-deny tree (54 required edges incl. 9 internet), HPA/PDB, resource limits, nightly Postgres backup + restore runbook, s3 mirror + object-store decision, `s3-data` PVC (replay durability), R2 host pinning in `overlays/prod`, and `scripts/check-deploy.mjs` (50 tests; parent = 105 violations) wired into `pnpm verify`. Merged `dd0d299b` | **owed (operator):** enforcement on a real CNI, `kubectl delete job keto-migrate s3-init` + apply, s3 copy-out, one restore rehearsal; R2 versioning/bucket policy (EXT-02) | 1 d operator |
| E5 | RFC-EVAL-SERVICE container layer | **SUSPENDED (owner decision 2026-12-05)** — evals is not a commercial surface today; resume only if evals is sold (autoscaling + model-judged reviews) | browser pool Deployment + check catalogue + cache + gate wiring exist; no autoscaling; §5.2 model-judged reviews absent | scaling/KEDA layer, model-judged review path | 1–2 wk |
| E6 | RFC-RELEASE-RECORD-VERIFIER + integrity P5 | **SUSPENDED (owner decision 2026-12-05)** — enterprise/compliance only; resume when an auditor or enterprise buyer requires an independent release verifier | — | independent verifier | ~1 wk |
| E7 | RFC-PACK-001 trust model | **SUSPENDED (owner decision 2026-12-05)** — packs/marketplace is not the current business; resume together with G4 and a signing/trust decision | decision recorded; G1 not started | G1 spec/runtime SDK (~6–8 wk for G2 packs; G3 public code) | gated |

### F — Agentic operating layer

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| F1 | `agent_drafts` + review surface | **VERIFIED (2026-12-09, W7)** | migration 0051; generation tools propose via `onDraft` (no live write); structural diff + base hash + drift 409; apply through the human services with the reviewer gate, kind permission and Keto check; one-shot claim lease (0053); 8-agent catalogue with per-agent kinds. Wired via four deps. Live: catalogue 8 agents / 5 kinds | the draft apply walk (`MASTRA_ORCHESTRATE_MOCK` park→approve→apply) | 0.5 d walk |
| F2 | Kill switches | **BUILT (live)** | migration 0052 + CHECKs; tenant/per-agent switches checked before enqueue and before worker claim, fail closed, audited; registry `paused`. Live: list 200, enable 200 (row created), clear 200 | — | done |
| F3 | MCP endpoint | **BUILT (live)** | POST /api/mcp (2025-06-18) with initialize/ping/tools list/call derived from the capability registry, one authorization path (identity resolved once + org membership), one audit sink, denial as 401/403 + JSON-RPC error, replay-safe idempotency; edge policy + proxy headers wired. Live: initialize 200, tools/list 200, anonymous tools/call 401 -32001, and an authenticated commerce.orders.search tools/call **200** with {items,nextCursor} | — | done |
| F4 | Remaining agents | **VERIFIED (2026-12-09, W-F4-1…6)** — six agents on one seam; walks: analyst, site_builder, migration, localization, ops PASS; audience apply PASS with membership environment-blocked (anonymous submissions carry no identity; provider events can't be emitted over HTTP), DEF-WG-1 column drift fixed by migration 0060 | 2 of 8 exist (machine-draft, layout collab peer) | site builder, audience, migration, localization, ops, analyst, inbox-reply | multi-week |

### G — Tenant and platform surface

| ID | Document | State | Evidence | What is actually left | Size |
|---|---|---|---|---|---|
| G1 | Domain/site admin surface | **VERIFIED (2026-12-09, W8/W12)** | one slug writer (assertReady → fresh read → write → audit → purge → directory), tenant + platform routes, edge purge of both keys with a body-bound service identity, admin panel + platform override. Live: GET/PUT rename 200, revert 200 | the host-level stop after rename is bounded by the edge cache (≤330 s) and not yet observed uncached | 0.5 d walk |
| G2 | Boot-call consolidation | **DEFERRED by owner (2026-12-08)** | client still makes three boot requests (tenant resolve, bootstrap, edge schema). A startup-latency micro-optimisation with no user-visible feature that touches a hot path; deferred rather than risked. Revisit only if boot latency becomes a measured problem | not doing (owner) | — |
| G3 | Self-serve signup | **VERIFIED (2026-12-09)** — merged (`l32-merged`): edge policies, single-use 24 h CAS, resumable retry, invite-step persistence (`l35-merged`); live walk passed all five provisioning steps (`docs/2026-12-08/WALK-G3-SIGNUP.md`) | no signup route; provisioning is operator-driven | signup → provisioning flow → first tenant | 1–2 wk |
| G4 | Marketplace | **SUSPENDED (owner decision 2026-12-05)** — depends on E7's signing/trust model and a marketplace business; not in the active plan | removed 2026-11-28 because nothing wrote it | install record + artifact pin in a release `config` artifact | ~1 wk |
| I1 | Session replay P0 — playback | **VERIFIED (2026-12-09, W13)** | recorder seals on a chunk-start timer with a full snapshot per chunk and a retried outbox; player states `loading/ready/empty/missing/unavailable/error` with counts and destroy; one S3 port; oldest-first keys. Findings: [SESSION-REPLAY-PLAYBACK-FINDINGS](../2026-12-05/SESSION-REPLAY-PLAYBACK-FINDINGS.md) | W13: record ≥70 s → ≥2 playable chunks; restart s3 → still 200; empty/missing chunk shows a reason | 2–3 d |
| I2 | Session replay P1 — usability | **VERIFIED (2026-12-09, W14 read half)** | ZITADEL identity with cache-aside and client identity dropped at ingest; visitor grouping with session expansion; date/hasChunks filters; HEAD-on-demand missing badge | W14: one visitor row with `Name <email>` expands to sessions; filters and timeline correct | 3–4 d |
| I3 | Session replay — retention budget | **VERIFIED (2026-12-09, W14 purge via API + panel re-read)** | default **30 days / 5 GiB**, admin-settable 1–3650 d / 50 MiB–1 TiB, "indefinite" refused, enforced on blobs **then** ClickHouse replay rows with whole-session cap eviction; synthetic fixture not needed | admin raises the limit and it is honoured; expiry removes rows+blobs; over-cap evicts oldest; over-max refused | 1–2 d |

**Suspended (parked) — not in the active plan, documents retained:** E5 (eval container layer), E6 (release-record verifier), E7 (pack trust model), G4 (marketplace). Each resumes only on the owner's business decision named in its row; nothing else depends on them.

### H — Ops / human-only (not lane work)

| ID | What | Why an agent cannot close it |
|---|---|---|
| H1 | `EXT-02` production bucket policy + `pnpm --filter @noname/server check:private-bucket` | the dev stack (s3rver) cannot validate signatures or policy | **SKIPPED by owner (2026-12-09): dev-only limitation, not tested, no action** |
| H2 | R2 live export verification (C3) | needs bucket credentials | **SKIPPED by owner (2026-12-09): no bucket credentials, not tested, no action** |
| H4 | `WRK-01` credential rotation | owner must rotate before literals are rewritten | **SKIPPED by owner (2026-12-09): no rotation, literals stay; not tested, no action** |

**Counts:** 34 numbered rows — **28 code workstreams** (A1–A5, B1–B4, C1–C2, D1–D6, E1–E5, F1–F3,
G1–G3), **4 gated or not scheduled** (E6, E7, F4, G4), **2 operator-config rows** (A6, C3). Separately, four
owner-only actions (H1–H4) cannot be closed by a lane at all.

---

## 3. What the documents still get wrong (status drift, both directions)

These do not change the plan, but they are why the plan is code-anchored:

| Document says | Tree says | Same class as |
|---|---|---|
| `RFC-DEPLOYMENT-TOPOLOGY`: "no repo `Dockerfile`" | three `Containerfile`s exist under `deploy/` | stale-down |
| `eval/03-rfc-audit`: workflow engine "0% built" | P0–P2 built, 86+ tests | stale-down |
| `RFC-COMMS-005`: "SPEC-ONLY" | true, but its stated blocker (runner) is green — it is **unblocked**, not blocked | stale-reason |
| `RFC-FORM-003` is called SPEC-ONLY in `BUILD-STATUS` | honeypot/timing/rate limits already exist; `closeAfter` is stored and silently ignored | partial mislabeled |
| `RFC-EVAL-SERVICE`: "no container/scaling artefact" | browser pool Deployment + Containerfiles exist; autoscaling still absent | stale-down |
| `BUILD-STATUS` (2026-11-26) predates contracts/kernel/outbox work | all closed in the audit pack | stale-date |

**Rule carried forward:** a row changes in the same commit as the code, and `BUILD-STATUS` is amended in place.

---

## 4. Deliberately not scheduled

- **RFC-WORKFLOW-007 tenant code sandbox** — decision recorded; trigger is three flows in a quarter that no
  composition gap explains. It is not a dependency of A1–A3.
- **E7 pack G2/G3, P7 compute** — bought or gated on a paying requirement.
- **F4 remaining agents, G4 marketplace** — product decisions, not engineering debt.
- **Mobile app** (`docs/2026-07-11/MOBILE_APP.md`) — design only, no RFC commitment in the current programme.

---

## 5. Limits

Static read at one commit; no suite, build or browser. A row marked BUILT can still fail live (the repo has
paid for that lesson). Sizes are the RFCs' estimates. The one uncommitted file at the time of writing
(`domains/analytics/http/routes/traces.ts`, a `c.json` → `error()` tidy-up) is **not part of this plan** and must
not be swept into a lane commit.
