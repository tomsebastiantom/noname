> **CLOSED AUDIT — deprecated 2026-12-04.** This document belongs to the code-quality audit programme, now closed.
> Do not pick work from it, do not reopen findings, and do not treat its status as current.
> Final state and rules: `docs/AUDITS-CLOSED.md` · current backlog: `docs/2026-12-04/RFC-BACKLOG-VERIFIED.md`.

---

# Owner decisions — 14 findings waiting on a choice

Written 2026-12-01, after the dependency unblock. Each item names the finding, what is already fixed, the choice itself, my
recommendation, and what it costs. Answer in any order — "1b, 2a, …" is enough.

The dependency work that gated ten other findings is done: six workspace dependencies were declared and linked offline
(`pnpm install --offline`, 0 bytes downloaded) and the worker gained the OpenTelemetry SDK at the server's versions. Those ten rows now
wait on code, not on permission.

---

## 1. `EXT-01` — where a tenant-built bundle runs (§40) — **DECIDED 2026-12-01: disable now (c); (b) NOT decided**

**Fixed:** bundles publish and load; a registry entry can point at a tenant build.
**Not fixed:** it runs **in the platform origin** with the session cookie reachable, and there is no CSP.

- **(a) Sibling subdomain per tenant** (`tenant.example.com`), cookies scoped to the parent's API only. Cheap, no protocol work; isolation
  is still same-site.
- **(b) Sandboxed iframe + versioned `postMessage` protocol** — the row's recommendation. Real origin isolation; needs a host module, a
  message protocol, a CSP, and versioning so old bundles keep working.
- **(c) Nothing — disable tenant bundles until the host exists.** Safest today; loses the feature.

**Recommend (b), staged:** ship the iframe host with protocol v1 and one bundle, keep the current path behind a flag for one release,
then delete it. **Cost:** one focused week-equivalent (host + protocol + CSP + tests); (a) is a day but leaves the session reachable,
which is the actual finding.

## 2. `EXT-02` — revoking a published bundle (§41) — **DECIDED 2026-12-01: private bucket + short-TTL signed URLs**

**Fixed:** disabling a component removes it from the manifest at the next load.
**Not fixed:** the published object stays fetchable at its URL.

- **(a) Private bucket + short-TTL signed URLs.** The row's recommendation; revocation is expiry. Needs the bucket to be private and the
  loader to sign.
- **(b) Versioned URLs + delete on revoke.** Simple; revocation is a CDN purge, which is eventual and unverifiable.
- **(c) Keep immutable public URLs and document that revocation is manifest-only.** Honest, still leaves the bytes.

**Decided (a), implemented as the industry does it:** private bucket, **content-addressed** keys (`packs/<name>/<version>/<sha256>.js`), and a short-TTL signed URL (default 600 s) minted **after** checking the pack is enabled for that tenant — a revoked pack answers the same coded 404 as an unknown one, so there is no oracle. Client-side signature verification stays as the layer that survives URL leakage. Revocation means **no new loads**; already-running code is out of scope by design (npm cannot uninstall `node_modules`, Docker cannot stop a container). Prerequisite: the pack bucket must be separated from the public asset bucket — until then the code refuses a public configuration rather than pretending to be private, and the row stays PARTIAL. (b) delete-and-trust-the-CDN is rejected: caches keep copies and the outcome is unverifiable. Steps in `PLAN-DECIDED-WORK.md` §M.

## 3. `BSDK-02` — the six ignored `enabled` leaves (§44) — **DECIDED 2026-12-01: wire them**

**Fixed:** the options bag accepts `analytics.errors.trace.performance.flags.replay.enabled`.
**Not fixed:** nothing reads them, so "disable telemetry" does nothing.

- **(a) Wire them through** — each subsystem checks its leaf before sending; the banner's off-state becomes real.
- **(b) Remove the leaves** — the bag stops advertising a switch that never worked; breaking for anyone who set it.
- **(c) Keep and document as reserved.** Honest for one release, still a trap.

**Decided (a), all six.** Every leaf disables its own subsystem: `analytics`, `errors`, `errors.breadcrumbsEnabled`,
`performance`, `flags`, `replay`. The implementation builds the disabled stub instead of the real module, so "disable telemetry"
becomes true per subsystem, each with a test that no request is made. `sdk.enabled` stays the master switch. Correction recorded: the
finding said eight leaves; there are six, and `trace.enabled` already worked.

## 4. `VER-03` item 7 — can a vertical contribute permissions? (§47) — **DECIDED 2026-12-01: manifest + validator (RFC)**

**Fixed:** items 1–6; commerce roles live in the vertical.
**Not fixed:** the two commerce permissions and two roles still sit in `@noname/auth`.

- **(a) A vertical may contribute permissions to the vocabulary** (auth owns registration, verticals register at boot).
- **(b) Permissions stay central**; the vertical declares its needs as data and auth maps them.
- **(c) Leave as is and note the coupling.**

**Decided: manifest + validator**, specified in `RFC-VERTICAL-PERMISSIONS.md`. A vertical declares its permission keys and role
bundles statically; auth validates at boot with rules that make "declare then use" safe — the key must be namespaced to that vertical, it
cannot collide with core or another vertical, each role's permissions must come from the same vertical, every declared permission must be
granted by some role (no dead keys), and a guard test refuses any key a vertical did not declare. Declaration **registers a name**; it
never grants — grants stay roles → Keto/ZITADEL. This is neither (a) unbounded registration nor (b) a central mapping with unrecorded
ownership: it keeps the closed union and records the owner.

The row stays PARTIAL — an RFC is not a fix. Implementation is triggered by the second vertical; the one independent step
(catalog importing `PermissionKey` instead of string literals) can land immediately.

## 5. `LAY-06` — the three `home` definitions (§27) — **DECIDED 2026-12-01: one constant, narrowed**

**Fixed:** the label vocabulary is typed; one seed reads it.
**Not fixed:** `homeDefaultSpec`, `demoSpec`, `commerceSpec` and key literals outside the package still spell it three ways.

- **(a) One `home` constant in `@noname/layout-defaults`; seeds and specs reference it.**
- **(b) A registry of layout labels with per-seed aliases.**
- **(c) Leave the duplicates; they are only seed data.**

**Decided (a), narrowed.** The owner's point stands: re-seeding a profile replacing `home`, and a commerce tenant showing a commerce
home, are correct behaviour — what breaks is the *literal*: one mistyped spelling inserts a second layout instead of replacing, and the
symptom is "my changes don't appear". So the work is `HOME_LAYOUT_KEY` + a guard test + one recorded precedence line
(starter < platform demo < commerce), and **not** any mechanism that prevents overwriting. The separate question — should a re-seed be
allowed to replace an editor's published changes — is recorded as a Discovered entry rather than folded in here.

## 6. `SRV-C-08` — extract an explicit kernel? (§42) — **DECIDED 2026-12-01: extract, and move last**

**Fixed:** the structural survey, the dependency directions, `contract-compat` guards.
**Not fixed:** `platform/` still mixes five pure utilities with kernel infrastructure; the real kernel is `documents/ports` + `auth`
guards.

- **(a) Extract `kernel/`** (ports + guards + run records), leave `platform/` as pure utilities only.
- **(b) Rename `platform/` and document its mixed role.**
- **(c) Defer until `SRV-EX-01` (run-record) lands**, since that port is the kernel's first inhabitant.

**Recommend (c) then (a)** — the extraction is cheaper once `DurableRun` exists, and doing it first means moving the same files twice.
This is the one item where "not yet" is a real answer.

## 7. `SRV-C-09` — tracing preload and request ids (§29) — **DECIDED 2026-12-01: real preload + id everywhere**

**Fixed:** traces are emitted; spans exist.
**Not fixed:** `startTracing()` runs in a module body after the imports it instruments are evaluated (no preload), and request ids
reach only three call sites.

- **(a) Real preload** (`--import` entry, or `require` hook) + request id on every log line via a child logger.
- **(b) Keep as is and document that early spans may be missing.**

**Recommend (a).** **Cost:** small in code, needs a start-up order change and a test that a pre-start request id appears in the first
span; (b) leaves the "why is this span missing" question permanent.

## 8. `SRV-CM-05` — notifications service split (§32) — **DECIDED 2026-12-01: four modules, boundary untouched**

**Fixed:** the domain has ports and adapters; the message/delivery/template/broadcast logic is in one 320-line notify plus helpers.
**Not fixed:** `message/`, `delivery/`, `template/`, `broadcast/` are not separated.

- **(a) Split into the four directories + a thin orchestrator** (the row's shape).
- **(b) Split only `notify` (the 320-line file)** and leave the rest.
- **(c) Leave it; the domain is fully contracted now.**

**Decided (a), with the boundary explicitly untouched.** `broadcast/`, `message/`, `template/`, `delivery/` are directories inside
`domains/notifications` — not new domains: one `index.ts`, one `ports.ts`, the same adapters and router, the same 22 contracted
responders, no new wiring in `bootstrap.ts`. Taken in two steps: `broadcast/` first (most isolated), then `message/` + `template/` (the
trigger→template→channel policy finally gets a home) with `delivery/` last because retry and webhooks are the most entangled. A future
decision to make delivery a real bounded context is a different change with its own ports; nothing here moves a boundary. Because it is
structure-only, the browser walk is a smoke check of the preferences and inbox/deliveries surfaces and the commit says so rather than
calling it verification. See `PLAN-DECIDED-WORK.md` §G.

## 9. `SRV-CM-12` — per-integration endpoint allowlists (§28) — **DECIDED 2026-12-01: named operations (`a+`)**

**Fixed:** integrations are contracted; credentials are per-integration.
**Not fixed:** any path on a provider is reachable by any caller able to invoke the capability.

- **(a) Declarative allowlist per integration** (`methods` + path patterns), enforced in the proxy.
- **(b) Capability-scoped credentials per endpoint** (heavier, finer).
- **(c) Leave open and document the trust assumption.**

**Recommend (a)** — it is cheap, reviewable, and closes the "SSRF by capability" shape; (b) is the endgame but needs a credential model
that does not exist. **Cost:** one round + a test that a non-listed path 403s.

## 10. `SRV-DO-05` — permissions on the workflow export seam (§16) — **DECIDED 2026-12-01: dedicated WORKFLOW_EXPORT, build now**

**Fixed:** export exists, fails closed with a visible error.
**Not fixed:** it carries no actor permission.

- **(a) Reuse `PERMISSIONS.WORKFLOW_READ`** for the export.
- **(b) A dedicated `WORKFLOW_EXPORT` permission** (auditable separately).
- **(c) Leave closed until a real caller needs it.**

**Decided (b), built now regardless of cost.** The fact I checked: **nothing consumes it today** — no seeded workflow contains an export step, the admin UI has no step that authors one, and the only occurrences are schema tests — so this pre-builds the gate rather than restoring a feature, and the row says exactly that. The gate requires `WORKFLOW_EXPORT` **and** the dataset's own permission: a workflow author cannot export data their run actor could not read. Reusing `WORKFLOW_READ` was rejected because it gates reading a workflow, not extracting a file; reports already makes the same distinction with `REPORTS_EXPORT`. Steps in `PLAN-DECIDED-WORK.md` §H.

## 11. `SRV-EX-09` — spend ceilings for agent runs (§39) — **DECIDED 2026-12-01: enforce, 80 % alert, 100 % block**

**Fixed:** tokens are recorded; runs are visible.
**Not fixed:** no per-org or per-run token ceiling, and tokens are recorded *after* the call.

- **(a) Per-run ceiling enforced before enqueue + a usage aggregate per org, operator-set budget.**
- **(b) Record-only, with an operator dashboard and alarms** (no enforcement).
- **(c) Ceiling only for `orchestrate` runs** (the expensive type).

**Decided (a), with the policy set by the operator:** a warn threshold (default **80 %**) fires an audit/operator notice once per period;
at **100 %** new runs are refused with a coded error. **What happens to a task already running is the admin's choice, not ours** — per-org
`inflightOnExhaustion: "stop" | "finish"` (default `"stop"`; the other value is one switch away), because letting a run spend past the
budget is a money decision. The policy block also carries `monthlyBudget`, `runCeiling` and `warnAtPercent`, lives with the tenant
settings so the guard and the admin surface read one source, and falls back to env defaults (`150000`/run, `5000000`/month) only when an
org has none — those defaults are provisional until the implementation round sums `agent_tasks.tokens` over 30 days and the commit says
which applied. Both in-flight behaviours are asserted by tests; evidence flips the setting and shows each outcome. See
`PLAN-DECIDED-WORK.md` §F.

## 12. `SRV-ID-04` — auth-provider secret in content data and op history (§17) — **DECIDED 2026-12-01: move it, one-shot**

**Fixed:** reads redact the secret at every contracted boundary.
**Not fixed:** it is still stored in the content data column, and `GET /document/:id/ops` returns historical payloads that contain it.

- **(a) Move the secret to the encrypted integration-credentials store; migrate existing rows; op history keeps only a hash.**
- **(b) Keep in `data`, but redact op history on read and on write-forward.**
- **(c) Leave, and document that op history is a secret-bearing log.**

**Decided (a), one-shot.** One migration ends at the final shape: backup, extract the secret into the store under a new
`auth_provider` kind, rewrite the content row to hold only `secretRef`, scrub the historical op payloads, delete the inline fallback.
No dual-write and no read-flip phase — there is one demo tenant and no live users, so a failed run is re-runnable rather than an outage.
The history scrub is **not** optional: without it the final state still exposes the secret through `GET /document/:id/ops`. The secret
store turns out to be in production use for `llm`, `comms` and `webhooks`, so this adds a fourth kind to a proven path — an earlier
"looks unwired" reading was my grep error and is recorded as disproved. Steps in `PLAN-DECIDED-WORK.md` §E.

## 13. `SRV-ID-07` — what purge guarantees (§18) — **DECIDED 2026-12-01: resumable saga with recorded progress**

**Fixed:** the stale Redis-manifest half is gone; purge runs.
**Not fixed:** purge is a sequence of independent statements, so a partial purge is possible.

- **(a) One transaction** (all-or-nothing) for the purge.
- **(b) Idempotent, resumable purge** with a tombstone per table (survives restarts, eventual).
- **(c) Leave; document that purge is best-effort.**

**Decided (b).** A `purge_state` on the directory row records each step; the documents delete runs in batches with progress; the IdP
delete treats "already gone" as success (that is the scenario that currently wedges a purge); the audit event is written before the
directory row disappears; and `GET /api/platform/tenants/:orgId/purge` exposes the state so an operator can see where a purge stopped.
Reason against (a): one transaction cannot include the external IdP delete, which is the only irreversible step. Step-by-step in
`PLAN-DECIDED-WORK.md` §C.

## 14. `EVAL-08` — where eval gets its credentials (§31) — **DECIDED 2026-12-01: workload identity**

**Fixed:** eval runs, results cache, jobs are observable.
**Not fixed:** eval mints and caches machine credentials itself instead of receiving them from provisioning.

- **(a) Provisioning mints; eval receives via its port** (the row's shape).
- **(b) Eval keeps minting, but through the shared port** (no private cache).
- **(c) Leave; eval is the only caller.**

**Decided (a'), the stronger form of (a):** the eval worker authenticates with **Kubernetes service-account identity**
(`VAULT_AUTH_MODE=kubernetes`), provisioning keeps writing the tenant key, and no credential crosses a process boundary. The ordering
question disappears: a tenant without a key yields `VaultSecretNotFoundError`, a clean retryable condition. Rationale, consequences and
the accepted risk are in `ADR-EVAL-WORKLOAD-IDENTITY.md`. Remaining work: enforce the mode in production, delete the per-org AppRole
map, add `serviceAccountName: noname-eval`, three tests.

---

## What I need back

For each: the letter, plus the free-text parts I flagged in **3** (which leaves stop existing), **10** (is export used?), **11**
(default budget; block or alert), **12** (approve the additive migration), **14** (start order). Anything you skip stays PARTIAL with
"owner decision pending" and its options recorded — never silently marked fixed.

---

## 15. `AUTH-05` — outbound HTTP policy has no package (§38) — **DECIDED 2026-12-01: separate `@noname/http`**

`fetchWithTimeout` and its body caps live in `@noname/auth` and are imported by nine files outside auth (client 2, server 3, workers 4), so
importing a permission constant drags in transport policy, and each call site picks its own timeout.

**Decided (a):** a separate `@noname/http` package carrying the helper, the caps, and one documented `HTTP_BUDGETS` (default 10 s, prefetch
20 s, jwks 5 s, provider 15 s). `auth` imports from it and stops re-exporting, so a stale import fails loudly. Rejected: moving it into
`shared` (contradicts `shared/README.md`'s own placement rule) and a subpath import from auth (keeps client and workers depending on identity
just to make an HTTP call). The install that parked this is authorised, so nothing blocks it. Steps in `PLAN-DECIDED-WORK.md` §N.

---

## Open decisions (0)

| finding | question | recommendation |
|---|---|---|

## Reclassified as work, no decision needed (2026-12-01)

`CLI-09` (contracts in the client — it *is* the client half of `CON-01`), `WRK-06` (add the contracts dependency, delete the duplicated edge
payload, parse instead of cast), `SHD-01` (move the comms-provider vocabulary to contracts — the only alternatives are a standing finding or a
forbidden shim), `AUTH-05` (decided: separate `@noname/http`).

## And one more decided (2026-12-01)

`SEED-01` §34 — **option (a):** the commerce seeder stops opening its own Postgres connection; demo evidence is written by
`scripts/seed-demo-evidence.mts` after seeding, wrapped in one `seed:demo` entry point. Rejected: (b) a write endpoint that exists only for
seeding (a permanent surface explained by a comment) and (c) the status quo (a seeder carrying schema knowledge). Steps in
`PLAN-DECIDED-WORK.md` §O.

## And the last one decided (2026-12-01)

`SRV-EX-01` §53 — **option (b):** one `DurableRun` lifecycle contract (`claim / checkpoint / park / finish / cancel / reclaimStale`) over the
existing tables, with the runner's own status vocabulary borrowed rather than reinvented. Delivery home is the workflow-engine EPIC
(`docs/2026-11-25/EPIC-WORKFLOW-ENGINE.md` §5a) — the plan moves into the epic, the finding stays in the register, and the two cross-reference
each other. Machines are **out of scope**: the same epic's DoD deletes `domains/machines`, so no adapter is built for it. Rejected: one physical
table (destructive, buys only cross-kind SQL nothing needs) and vocabulary-only alignment (leaves agent tasks stuck in `running` after a worker
death). Details: `PLAN-DECIDED-WORK.md` §P.

## Open decisions (measured 2026-12-01 from the register)

The register's generated report lists **nine** rows that cannot move until the owner picks; each points at the section that sets out the
options and recommends one. `AUTH-05` is *not* here: its decision is recorded (§N) and the install it needed is authorised, so it is plain
work.

| row | decision section | what is being decided |
|---|---|---|
| `SRV-ID-02` | §13 | org-prefix Keto tuple ids + migrate, or per-tenant namespaces (the S1 cross-tenant flaw) |
| `CLI-09` | §33 | how `@noname/contracts` reaches the 203 `apiFetch` sites |
| `SRV-C-03` | §37 | transactional outbox vs the current fire-and-forget `eventBus.publish` |
| `SRV-CX-09` | §25 | whether receipts retain their basis (privacy/retention trade-off) |
| `SRV-DO-08` | §22 | ClickHouse DDL ownership — app boot vs a migration path |
| `SRV-DO-09` | §19 | retention windows for `comms_deliveries`, `schedule_runs`, `documents` |
| `SRV-DO-12` | §24 | worker startup inside domain factories vs an explicit runtime |
| `SRV-EX-08` | §23 | what `human_approval` should actually *do* (workflow, block, or reclassify) |
| `SRV-EX-12` | §20 | bounded workflow event delivery — enqueue + 202, or a waiting-run sweep |

Each of these is product-visible or touches stored data, which is why none was implemented on a guess: the earlier ledger said "still
genuinely open (0)", and it was wrong for seven rounds.
## Open (2026-12-01) — one decision, and it is a safety blocker

`SRV-ID-02` — **which fix for tenant-local Keto tuple identity?**

Keto tuples are keyed by a tenant-local slug (`objectId: collection.slug`), while `(orgId, slug)` is unique only per org, so two tenants with a
collection called `products` address the **same** Keto object and a team binding in one tenant can grant on the other's. `FINDINGS-STATUS.md`
§13 records three options:

- **(a) — recommended there, and by me:** prefix the tuple object id with the org (`${orgId}:${slug}`), normalize in the Keto adapter, snapshot
  the tuples, run a one-off rewrite, reject unprefixed ids, and add a test proving two orgs with the same slug are isolated.
- **(b)** per-tenant Keto namespaces — static config, N copies per tenant, worse.
- **(c)** declare the risk — rejected in §13 as a tenant-boundary bypass, and not offered again here.

Why it is not implemented: (a) rewrites live authorization tuples, which §13 itself calls an owner-approved data operation; choosing between
(a) and (b) is the owner's call, not an implementation detail. Everything else needed is already in place — snapshot rules, additive-before-
destructive ordering, rollback statement, and the isolation test that would prove it.

This entry replaces the earlier "still genuinely open (0)" claim, which was true when written and stopped being true when §13 was filed.

## Standing authorisation (owner, 2026-12-01)

For every decision from now on: state the root cause, analyse how established OSS projects solve the same problem, give a recommendation grounded in that analysis, then take the recommended option and record it — without interrupting the owner.

Every decision now carries: the root cause, at least one named OSS precedent per option with a link, the accepted cost of the recommended
option, and a reversal path for anything that touches stored data. The recommendation is written down before the decision, so the reasoning
is reviewable after the fact.

Four decisions were taken before this rule and differ from the recommendation; each is recorded with `ownerOverride: true` and the
recommendation it overrode (`CLI-09` big bang, `SRV-C-03` big bang, `SRV-CX-09` keep subject and facts, `SRV-DO-09` no sweep yet).
## Decisions taken 2026-12-01 (sitting 2)

Owner decisions taken after the work queue was published, before building the SRV-ID-02 fix. Each entry states the decision and what it unblocks. Register rows and OWNER-DECISIONS.md are generated from this file by scripts/apply-owner-decisions.mts.

1. **`BSDK-09`** (2026-12-01) — Do not publish `@noname/browser-sdk`. The SDK stays internal to the product it ships with, so there is no artifact to pin, and therefore no version constant and no `x-sdk-version` header — a version no consumer can reference is a string, not a contract. Closed as a decision not to act. If a consumer appears (embedded widget, third-party integrator), that is a new finding with a publishing pipeline attached.
2. **`SRV-ID-02`** (2026-12-01) — Option (a): org-prefix the Keto tuple object ids. Tuple object ids become `${orgId}:${slug}` and the Keto adapter normalises them, matching what the Zanzibar-style projects do (SpiceDB's own maintainers answer tenant isolation with "prepend the tenant name to your object IDs"; OpenFGA's guidance is one store with tenant-scoped ids). Per-tenant namespaces were rejected: Keto namespaces are static config, so organisation-per-namespace multiplies config, deploy and the permissions vocabulary. Migration: snapshot the tuples, prefix in the three scope helpers, normalise in the adapter, rewrite existing tuples, reject unprefixed ids on the write path, and prove two organisations with the same collection slug are isolated. Rollback: delete the prefixed tuples and restore from the snapshot; the old tuples remain until the rewrite is verified.
3. **`CLI-09`** (2026-12-01) — Adopt `@noname/contracts` across all 203 client call sites in one round (big bang). One consistent boundary in a single reviewed change, accepting a large diff. The round must land the whole boundary — request/response types, the fetch wrappers typed against them, and the cast/literal ratchet moved down at the same time — because a half-migrated boundary is worse than either end state. Verified live in the browser afterwards, per the owner.
4. **`EXT-01`** (2026-12-01) — Keep extensions disabled; the host stays undecided. Land the disable the audit asked for: the server omits the `private` extension payload and a test asserts the client registers no remote extension in the default configuration. No host, no sandbox, no new surface until something needs one — at which point the RFC's host decision becomes a new finding.
5. **`SRV-C-03`** (2026-12-01) — Transactional outbox, all 45 publishing sites in one round (big bang). An outbox row is written in the same transaction as the state change and relayed afterwards; every publisher migrates in the same round. This is not a new pattern for us: `machines/transition-relay.ts` already is the relay half of an outbox (row in the same transaction, publish after commit, retry unpublished), and `comms_scheduled` and the workflow claim/lease sweeps are the same family. Acceptance, per the owner: after the move the affected surfaces are walked in the real browser — a storefront checkout, an admin write that publishes, and a scheduled sweep — so a dropped or reordered event would be visible there, not only in a test.
6. **`SRV-CX-09`** (2026-12-01) — Retain the full subject and facts on an activity receipt, not a recomputed basis. Chosen for auditability: "why did this member see this?" must be answerable from the record itself. This is the most personal data of the options and was accepted as such — it makes retention the control rather than minimisation, so the receipt's window must be a named, env-overridable value and the deletion must actually run.
7. **`SRV-DO-08`** (2026-12-01) — ClickHouse DDL is owned by a deploy/CI migration step; the API never issues DDL. Versioned SQL applied by a migrate step before the API starts, with the applied version recorded in a migrations table — the SigNoz/PostHog pattern. It exists because ClickHouse has no transactional DDL: boot-time DDL races between replicas and turns a schema failure into a crash-looping pod instead of a failed deploy. Accepted consequence: a deploy now migrates before it serves.
8. **`SRV-DO-09`** (2026-12-01) — Do not add retention sweeps yet; revisit when a table crosses a stated size. Measured first, as asked: `schedule_runs` 11,632 rows / 6.0 MB across ~20 days (~580 rows/day, so ~17k rows / 9 MB at 30 days); `documents` 61 rows and `document_ops` 499 (~25 rows/day). Trigger for revisiting: `schedule_runs` > 1,000,000 rows, `comms_deliveries` > 1,000,000 rows, or either table > 5 GB. The trigger is a scheduled check that warns when crossed — that check is the work item, so the decision cannot rot silently.
9. **`SRV-DO-12`** (2026-12-01) — A replica declares its worker role explicitly, defaulted from env. The role (`api` | `worker` | `all`) is read once at the edge and is visible in code, instead of being implied by whether a domain factory happened to start a worker. Both deployments already set `RUN_WORKERS`; this names what exists and removes the need to read eleven domain factories to answer "is this pod a worker?".
10. **`SRV-EX-08`** (2026-12-01) — Implement human approval for real. An approval record (who, when, decision, reason), the run parks in an awaiting-approval state, and the admin surfaces it so a person can approve or reject; the five `human_approval` labels stop being decorative. Accepted cost: storage, a run state and UI — a label that looks like a gate but gates nothing is worse than no label.
11. **`SRV-EX-12`** (2026-12-01) — Enqueue + 202 Accepted for workflow event delivery. The route validates the event, enqueues `workflow.advance`, and answers 202 — the pattern the agent and eval routes already use. Delivery happens in the worker with retries. Accepted consequence: callers stop receiving a delivery count synchronously; the route's contract changes, which is why this was parked.
12. **`EVAL-10`** (2026-12-02) — Re-scope: the eval run record is the `platform.eval.run` evidence record; no separate `eval_runs` table. The row asked for a run table. Reading `eval/gate.ts` shows the record already exists: one Evidence record per decision, `type: platform.eval.run`, `correlationId` = the run id, idempotency key `eval:<runId>:<checksVersion>`, and a data payload with the decision, the counts, the failing error-level check ids, flakiness, reuse and check count — append-only, org-scoped and queryable. A parallel table would duplicate one fact in two places and could drift from the audit trail, which is the same reasoning recorded for machine transitions (their transition row is the registry entry) and the pattern Spring Modulith documents for its event publication registry. What the record did lack was the mode that produced it, so the payload now carries `mode: "gate"`, pinned by a test that also asserts one record per decision, keyed by run, listing only error-level failures.
