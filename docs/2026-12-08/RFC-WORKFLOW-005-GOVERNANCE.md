# RFC — WORKFLOW-005: definition governance (draft → publish → pin → retire)

**Status:** **Implemented** in `domains/workflows` on `lane/L25` (see §10 for the test that proves each rule).
**Date:** 2026-12-08
**Depends on:** [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) (the model) ·
[RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) (the run record and the pin) ·
[RFC-WORKFLOW-004](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) (the publish gate this RFC governs)
**Backlog row:** A5a ([RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md), row A5)
**Next:** RFC-WORKFLOW-006 (the `machine → workflow` translator, which reuses this lifecycle and deletes `domains/machines`)

---

## 1. The gap this RFC closes

The engine could already *run* a published version and pin it on a run. What it could not do is **govern** a version:

| Fact on `2c59b1c4` | Evidence |
|---|---|
| `workflow_definitions.status` already declared `draft \| published \| archived` — but **nothing ever wrote `archived`**. There was no retire operation in the service, the store or the routes. | `ports.ts:8`, `service.ts` (no `retire`), `store.ts` (no archive statement) |
| A start resolved "the newest **published** row", so a retired workflow would have answered **404 "No published workflow named …"** — indistinguishable from a typo. | `service.ts:508-510`, `store.ts:103-117` |
| A `workflow` step resolved its callee the same way, so a retired callee would have failed as "not found". | `service.ts:294` |
| Publishing a non-draft answered `Definition is published` with **no code**, so a caller could not branch on "already published" versus a real conflict. | `service.ts:480` |
| Every write route required a **human** actor, so the epic's *agent drafts* half ("the agent proposes, the person publishes") was not representable: an agent's proposal had to be re-posted by the human, losing the attribution it existed for. | `http/caller.ts:83`, `http/api.ts:249` |
| Nothing defined what happens to a run **in flight** when its version changes, or is retired. The answer was implied by code (reads are by `definition_id`) and written nowhere. | `service.ts:423` (read by id) vs. the absent rule |

The mechanism, in one paragraph: **the lifecycle was a column with no transition function.** `status` existed, so a
reader could see three states; no code could move a version between them, no policy said who may, and no read path
distinguished "gone" from "never existed". Every consequence above is the same missing object — a state machine with
named transitions, capabilities, and a resolution rule — so the fix is that object, not five patches.

Why this shape and not a smaller one: a `retire` method alone would have left the 404 (because the *resolution* is what
must change), and a `retired` filter on the start query alone would have left retirement unwritable and the capability
question unanswered. The state machine is the root: `lifecycle.ts` owns the states, the transitions, the capabilities and
the resolution; the service, the routes and the store call it.

## 2. The model

```
                    author                     publish                    retire
   (nothing) ──────────────────► draft ───────────────────► published ──────────────► archived
                                   │                                                     ▲
                                   └─────────────────────────────────────────────────────┘
                                          retire (withdraw a draft)                    terminal

   pin:       published ──► run.definition_id + run.version (copied at start / at a `workflow` step)
   settle:    any lifecycle state ──► the run keeps reading the version it pinned, forever
```

| Transition | From → to | Capability | Who may perform it | Effect |
|---|---|---|---|---|
| **author** | → `draft` | `machines:define` | any session actor (`drafter`) | Inserts version `N+1`. Runs nothing. |
| **publish** | `draft` → `published` | `machines:define` | **human session only** | Re-runs the vocabulary gate; stamps `published_at`; the version becomes startable and immutable. |
| **retire** | `published` → `archived`, `draft` → `archived` | `machines:define` | **human session only** | Status-only CAS. The version stops being startable and can never be published again; the document is not touched. |
| **start** | `published` → a run | `machines:define` | human session, or a scoped workflow token (`start` scope) | Resolves the newest startable version, copies `definition_id` + `version` onto the run. |
| **call** | `published` → a child run | — (engine) | engine, inside a `workflow` step | Pins the callee's newest startable version on the child run. Refused for a retired callee. |
| **settle** | any state → a run advances | — (engine) | engine | A run that pinned a version keeps reading it; retirement never strands it. |

**The compatibility rule, stated once:** *a run keeps the version it pinned.* Precise form:

1. a run's `definition_id` is the pin; `version` is its display copy (both written at start);
2. nothing on the advance path consults `status` — publishing a newer version, or retiring this one, changes neither the
   document the run executes nor whether it may finish;
3. a `workflow` step pins the callee version **at call time** on the child run; a later callee publish/retire cannot
   retarget a child that already exists (`settle` never resolves a name). The step names the callee by **name only**
   (`document.ts:225-229`), so the pin happens when the step runs, not when the parent was published — the equivalent of
   GitHub's `uses: …@main` rather than `@sha`. The consequence is recorded as a limitation in §7, not glossed: a parent
   published against callee v1 may call v2 if v2 is published before the step executes;
4. retirement is therefore reversible in exactly one direction: a new start resolves a different version, an in-flight
   run does not move.

**The resolution rule (what a start pins), from every version of a name:**

| Candidates | Result |
|---|---|
| some `published` and not retired | the **highest** such version (retiring the head **falls back** to the previous published version — a deliberate rollback) |
| none startable, some `archived` | refusal `409 WORKFLOW_RETIRED`, naming the retired version |
| none startable, none archived | `404` "No published workflow named …" (still a draft) |
| no rows | `404` (same message; nothing exists) |

**Refusals a caller branches on** (CON-04 — a code, not a message):

| Code | Status | When |
|---|---|---|
| `WORKFLOW_RETIRED` | 409 | a start/call against a name with no startable version; a second retire; publishing a retired version |
| `WORKFLOW_ALREADY_PUBLISHED` | 409 | publishing a version that is already published (publishing is one-way) |

## 3. Decisions

Each decision lists the real options with **cost**, **blast radius** and **rollback**, the OSS precedent, and the one
taken. The summary table is §4; the argument is here.

### D1 — Where the lifecycle state lives

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Reuse `workflow_definitions.status`; retirement = `archived`** (chosen) | ~0: one store statement, one service method, one route; no migration | the workflows domain + one route-table entry | delete the method/route; no data to unwind |
| B. A second `workflow_definition_versions` table with its own lifecycle | new table + migration + a join on every definition read | migrations, storage tests, the contract, the client, the 006 translator; **two answers to "which version is published"** | down-migration cannot merge two tables' states losslessly |
| C. A name-level `workflow_lifecycle` table pointing at a head version | same as B, plus a name-level state that must be kept consistent with the version rows | as B | as B |

**Precedent.** Kubernetes CRD versions are declared **on the resource** (`spec.versions[]`), not in a second lifecycle
resource; Stripe's version is a property of the API request/response pair, not a separate registry; GitHub Actions has no
version object at all (a ref is the version). Every one of them attaches the lifecycle to the thing being versioned.

**Decision: A.** The column, its vocabulary and the client's rendering (`definitionStatusTone("archived") → muted`) already
exist; the missing piece was the transition function, and adding a table to supply it would create the second source of
truth this wave exists to remove (A5's own scope: *"do not add a second version table"*).

### D2 — How "a published version is immutable" is made true

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Application-level: no store method updates `document`; every save inserts `N+1`; publish/retire are status-only CAS** (chosen) | 0 new surface — the guarantee is the *absence* of an update path | the domain only | nothing to roll back |
| B. A `BEFORE UPDATE` trigger that raises if `document` changes | migration + trigger + a new 500 failure mode for every writer | migrations, every writer, future adapters | down-migration |
| C. A content-hash column (OCI-style digest) verified on read | migration + hashing on write + a check nobody consumes | store, DTO, adapter | down-migration; digests of old rows |

**Precedent.** Stripe API versions are immutable *by construction* (a new version is a new dated snapshot, never an edit
of an old one); OCI resolves a tag to an immutable digest precisely because tags are mutable; Git commits are immutable
because the store has no "edit commit" operation. All three are structural, not policy.

**Decision: A.** It is the strongest available guarantee *in this codebase*: the store's definition surface is
`createDefinition` (insert), `markPublished` (status), `markRetired` (status) — there is no statement that can write
`document` after insert, so "a later edit creates a new version" is not a policy to enforce but the only thing the code
can do. Recorded limitation: a database superuser can still `UPDATE` a row; application immutability is not tamper
evidence, and claiming otherwise would be the kind of overstatement the audit story cannot afford.

### D3 — Retirement granularity and what a start resolves to

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| A. Retire the **name** (archive every published version) | ~same as B, but no fallback exists | every start after a retire is refused; an operator's bad-v2 needs a new version to recover | re-publish requires a new draft |
| **B. Retire a version; a start resolves the newest published, non-retired version** (chosen) | one resolution function (`decideStartTarget`) used by both entry points | 2 call sites; a start may resolve to an older version, which is documented and visible in the run | switch the resolver to C: one-line change |
| C. Retire a version with **no fallback** (retiring the head makes the name unstartable) | simpler resolver | an operator who retires a bad v2 accidentally stops a working v1 | switch to B: one-line change |

**Precedent.** Kubernetes: switching a CRD version to `served: false` stops *new* requests for it while an older served
version takes over for clients that ask by group/kind — fallback is the intended behaviour. Stripe: clients pinned to an
old version keep working, and "upgrading" is explicit; nobody is force-migrated. npm: `deprecate` keeps a version
installable and warns, while `unpublish` removes it — the two are deliberately different verbs.

**Decision: B**, with C's refusal as the empty-set case. Retiring a bad version and rolling back to the previous good one
is the operation an operator actually needs, and B gives it without a new transition. The surprise (a start running
"older" code) is bounded by the pin being printed on the run and by the RFC stating it. A is rejected because it makes
retirement a one-way stop for the whole workflow, which is exactly the outcome an operator avoids by *not* retiring —
leaving bad versions live is the failure mode governance exists to prevent.

### D4 — Retirement semantics for in-flight and parked runs (and the compatibility rule)

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Let every pinned run settle; retirement only governs new starts** (chosen) | 0 new code — the advance path already reads by `definition_id` | resolution entry points only | → B/C is a change in one place |
| B. Cancel every in-flight run of the version | a cascade cancel on retire | the runner's terminal path, the sweep, the child chain; **destroys work in progress** | irreversible (cancelled runs cannot be revived) |
| C. Block at the next step (consult `status` on every advance) | a new check on the **hot** advance path | every advance, resume, sweep, child settle; a parked run whose version is retired is stranded forever (there is no un-retire) | irreversible for runs already stranded |

**Precedent.** Temporal: an in-flight execution keeps the code/build it started with, and worker versioning pins
executions to a deployment build id — *deploying a new version never changes a running workflow*. Kubernetes: stored
objects remain readable (and convertible) when a version stops being served. Stripe: a request pinned to a version keeps
that behaviour indefinitely.

**Decision: A.** It is also the only option consistent with §2's compatibility rule: a pin that can be invalidated from
outside is not a pin, and "retire" would become "delete the runs I forgot about". Consequence recorded: retirement
cannot be used to stop a runaway workflow — that is `cancelRun` (per run) and, later, a bulk cancel (a different
operation with a different capability).

### D5 — Capabilities per transition

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Reuse the kernel keys `machines:read` / `machines:define`, declared once in a transition table** (chosen) | 0 new keys, 0 client change | one module; `http/caller.ts` reads the constants | → B is additive |
| B. New `workflows:define` / `workflows:publish` / `workflows:retire` keys | permission catalogue + role grants + the client's capability map + a live-session problem (issued JWTs lack the new key until re-login) | `packages/auth`, every role grant, the client, every deployed session | **not** reversible: a key granted to issued tokens cannot be recalled by a rename |
| C. No capability model in the domain; each route decides | lowest code cost | drift — the bug class this repo keeps paying for ("two sources of truth") | — |

**Precedent.** GitHub Actions: authoring/committing a workflow file needs repo write, and *running* it against production
is gated by environment reviewers — the capability is coarse and the gate is the accountability, not a per-step key.
Kubernetes RBAC grants verbs on a resource (`get/list/watch/create/update/delete`), not per-field; changing a CRD's
served versions is a cluster-admin act, which is a **role**, not a new permission. Stripe gates live-mode changes by key
type, not by a granular "publish" scope.

**Decision: A**, and the mapping lives in `lifecycle.ts` (`WORKFLOW_DEFINE_CAPABILITY`, `WORKFLOW_READ_CAPABILITY`) so
that the reader/publisher distinction the routes enforce and the capability the transition declares cannot drift — a test
asserts every mutation transition uses the writer key. The rename to `workflows:*` is deliberately **deferred to the
`domains/machines` deletion** (RFC-006), because a permission rename is a client + session migration and bundling it with
a table drop makes both harder to review. Recorded trigger: when `machines:*` has no remaining code consumer.

### D6 — Attribution and timestamps of a lifecycle transition

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. No new column: `status` is the state, `created_by`/`created_at`/`published_at` are the history, and the actor is the authenticated request** (chosen) | 0 migration, 0 wire change | nothing | → B/C are additive later |
| B. `retired_at` + `retired_by` (and `published_by`) columns | migration + 3 columns + port/DTO fields (a **wire** change) + `null` back-fill semantics | migrations, the contract, the client, the translator | additive, but a published DTO field is hard to remove |
| C. A `workflow_definition_events` table (one row per transition) | new table + writes on every transition + a read API + retention | as B, plus a second write path and its retention | additive |

**Precedent.** Stripe records API-version *changes* in an account event log rather than as fields on the version object;
Kubernetes keeps change attribution in `managedFields`/Events, not on the spec; OCI keeps `created` in the manifest, not
on the tag — i.e. **the version object is not a log**.

**Decision: A for this wave**, recorded with its cost rather than dressed as complete: the operator's question the
lifecycle must answer (**"may I start this?"**) is answered by `status`, and the questions A does not answer (**"who
retired it, and when exactly?"**) belong to the platform's evidence chain (the same seam that records token mint/revoke),
not to a version row that would then be half a log. Revisit trigger, named so this is a decision and not a deferral:
**when the operator client ships a version-history view, or an evidence export needs per-transition attribution**, add C
(not B) — a table because an arbitrary number of transitions per row is exactly what a log is for, and because `retired_by`
without `published_by`/`retired_from` is a partial answer in a governance surface, which is worse than a clean one.

### D7 — Who may author a draft

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| A. Human-only authoring (the status quo) | 0 | the epic's "agent drafts" is unrepresentable and unattributed; the human re-posts the agent's JSON | — |
| **B. `drafter`: any session actor holding `machines:define` may create a draft; publish/retire stay human** (chosen) | one branch in the credential resolver, one route mode | the `POST /definitions` route only | one line |
| C. A separate agent-draft endpoint / a drafts table | a second authoring surface | a second surface that drifts from the first (the exact failure the route table exists to prevent) | migration |

**Precedent.** GitHub Actions: a bot (or anyone with write) may **author** a workflow file on a branch; running it where
secrets live is gated by environment protection rules — authoring and gating are separate decisions. Kubernetes: any
controller may propose an object; admission and privilege decide whether it takes effect. Stripe: test-mode objects are
free, live-mode is a gated key.

**Decision: B.** A draft cannot run, cannot send, and cannot be started; the accountability boundary is publish, and that
stays human. C is rejected because the route table + contract + SDK exist to make "one surface" true.

### D8 — Retention of retired versions

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Keep the row forever; retirement is a status, never a delete** (chosen) | unbounded rows (one JSON document per version — small) | nothing | → B is additive |
| B. Purge retired versions after N days unless a live run pins them | a purge job + an exclusion query + the risk of deleting a version a parked run needs | the run path, the purge job, the audit trail | purged rows cannot be restored |
| C. Tombstone: blank the document after retirement, keep metadata | a write on retire | breaks §2 rule 1 (a pinned run could no longer replay its document) and makes the run's audit a lie | irreversible |

**Precedent.** Stripe keeps old API versions indefinitely; Kubernetes keeps stored objects and requires conversion rather
than deletion; npm keeps deprecated versions installable; OCI registries garbage-collect only unreferenced manifests.

**Decision: A.** A retired version is the *evidence* of what ran; deleting it would make every historical run's
`version` an unresolvable number, which is the opposite of the audit promise. Run retention (`purgeHistory`) already has
its own rule and is unaffected.

## 4. Decision summary

| # | Decision | Chosen | Main loser, and why |
|---|---|---|---|
| D1 | lifecycle storage | reuse `workflow_definitions.status` (`archived` = retired) | a version table: a second source of truth for "published" |
| D2 | immutability | no update path exists; save = `N+1`; publish/retire are status CAS | DB trigger: cost + a 500 for writers, for a guarantee the surface already gives |
| D3 | resolution | newest published, non-retired; head retire falls back | per-name retire: no rollback, one click stops a workflow |
| D4 | in-flight runs | settle on the pinned version | cancel-on-retire: governance as data loss |
| D5 | capabilities | `machines:define` (human) / `machines:read`, one table | new `workflows:*` keys: live-session and client migration |
| D6 | attribution | status only; evidence chain owns attribution | `retired_at/by` columns: a wire change for a field nothing reads |
| D7 | draft authorship | `drafter` (agent may author; human publishes) | human-only: the epic's agent half stays unrepresentable |
| D8 | retention | retired rows are kept forever | purge: it deletes the evidence a historical run points at |

## 5. The implemented surface

`packages/server/src/domains/workflows/lifecycle.ts` — the state machine as data: `WORKFLOW_TRANSITIONS` (from/to,
capability, actors), `EDITABLE_DEFINITION_STATUSES` (**empty** — the immutability rule as a value),
`STARTABLE_DEFINITION_STATUSES`, `nextDefinitionStatuses`, `isTerminalDefinitionStatus`, `decideStartTarget`, and the
refusal codes/messages. Every other file below calls it instead of restating a rule.

`service.ts` — `retire()` (status-only CAS, refuses by state); `publish()` refuses with a code and consults the transition
table instead of an inline `status !== "draft"`; `startRun()` and the `workflow` step's `runSubWorkflow()` both resolve
through `decideStartTarget`, so a retired name is a coded 409 and a retired callee is a step failure that names the
retirement; `advanceAndView()` documents **why** it ignores `status` (the compatibility rule).

`ports.ts` / `store.ts` / `memory-store.ts` — `listDefinitionsByName` (every version, newest first) replaces
`findPublishedByName` (the old query was the 404 bug); `markRetired` is a `status <> 'archived'` CAS that never names the
`document` column.

`http/api.ts` — `POST /api/workflows/definitions/:id/retire`, and `POST /definitions` moves to the `drafter` credential
mode. `http/caller.ts` — `WorkflowSessionMode = "reader" | "drafter" | "writer"`, with the capabilities imported from
`lifecycle.ts`. `respondFailure` now preserves a refusal's own `code`.

`packages/contracts/src/workflows.ts` — the `retireDefinition` route-table entry (response = the existing definition DTO,
so **no new DTO field**); `WORKFLOW_DEFINITION_STATUSES` documented as the lifecycle (with `archived` = retired). The
generated SDK was regenerated (`pnpm generate:workflow-sdk`); no contract **barrel** change.

**The read API exposes the lifecycle without engine internals**: the definition DTO's `status` (`draft | published |
archived`) and `version`/`publishedAt`, and nothing from the store beyond it — asserted as a key-set equality with the
contract, not by eye (`http/governance.test.ts`).

## 6. Migration

**None.** The lifecycle reuses the existing `workflow_definitions` columns (`status`, `version`, `document`, `created_by`,
`created_at`, `published_at`); no column is missing for any rule in §2. Drizzle migrations present at this base:
`0000_baseline` … `0055_l19_forms_ops`, journal `packages/server/drizzle/meta/_journal.json` — **no new entry**, no
`drizzle-kit generate`, no SQL file. A column was considered and rejected in D6 (`retired_at`/`retired_by`), with the
revisit trigger recorded there.

## 7. What this RFC does not do (recorded, with triggers)

| Not done | Why | Trigger to revisit |
|---|---|---|
| `retired_at`/`retired_by`, or a transition log | D6: a wire change for a field nothing reads yet | a version-history view, or an evidence export needing per-transition attribution |
| Un-retire | retirement is terminal by design: a pin that can be silently re-armed is not governance | never — publish a new version instead |
| A bulk "retire and cancel its runs" | D4: cancel is a separate, per-run operation (`cancelRun`) | a real runaway-workflow incident |
| Version GC | D8: retired versions are evidence | storage pressure on the definitions table |
| `workflows:*` permission rename | D5: a client + session migration, not a domain change | `domains/machines` deletion (RFC-006) |
| A panel control for retire | client is out of this lane's scope; the route and the `archived` status it already renders are the handoff | the operator client's version list |
| Publishing from an agent | D7: publish is the accountability boundary | a tenant-designed agent-publish policy with a human approver of record |
| A **callee version pin** on a `workflow` step (`params.version`) | the grammar is RFC-004's published contract and the step's params are `{ name, input }` (`document.ts:225-229`); adding a field is a grammar + manifest + builder change, and the pin this RFC governs is the **run's** pin (which holds). Today the callee resolves at call time — `uses: …@main`, not `@sha` | a tenant flow that must be reproducible across a callee publish: add the optional field, validated against a startable version, and teach the builder to offer it |

## 8. Rollback of this whole RFC

Code-only, in one commit: delete `retireDefinition` from the route table (and regenerate the SDK), remove
`POST /definitions/:id/retire`, drop `retire`/`markRetired`/`listDefinitionsByName`, and restore `findPublishedByName`.
No data migration is required in **either** direction because no column and no table was added; the only persisted
difference a rollback leaves behind is rows a later deploy marked `archived`, which the old code would read as "not
published" (a start 404 rather than a coded 409). That is the deliberate reason to reuse the existing vocabulary: the
lifecycle can be un-shipped without an irreversible storage decision.

## 9. OSS precedent, collected

| System | What it does | What we took | What we did not |
|---|---|---|---|
| **GitHub Actions** | a reusable workflow is pinned by `uses: …@ref`; a SHA pin is immutable, a branch/tag is not, which is why the docs recommend SHA pinning; running where secrets live is gated by environment reviewers | pin is copied at call time; **authoring ≠ publishing**; a human gate on publish | no ref mutability: our version is a row, not a moving branch |
| **Temporal** | workflow code is versioned by deployment; in-flight executions keep the build they started on (worker versioning pins by build id); schedules pause, they do not version | an in-flight run keeps its pinned version; retirement never moves a running execution | no replay/`GetVersion` patching: our definitions are data |
| **Stripe API versions** | dated, **immutable** versions; a request pins one; old versions keep working indefinitely; upgrades are explicit | `published` is one-way; a pinned version keeps working; retirement = new requests stop, old requests keep their version | no per-request version header: the pin is on the run |
| **Kubernetes CRD versions** | `spec.versions[]` with `served`/`storage`; `served: false` stops new requests while an older served version takes over; removal is a later, separate step with a deprecation window | retirement is "not startable for new runs", **existing objects keep working**, and the head falls back to the previous published version; a second, later step would be deletion (we do not do it) | no conversion webhooks: retired versions are never rewritten |
| **OCI image digests** | tags are mutable, digests are immutable; pinning by digest is the guidance; tag immutability is a registry policy | immutability is a property of the store's *shape*, not a checked flag | no content hash column (D2 C rejected: nobody consumes it) |
| **npm** | `deprecate` keeps a version installable with a warning; `unpublish` removes it — different verbs for different intents | retire ≠ delete (D8); a retired version is kept as evidence | no un-deprecate: our retirement is terminal |

## 10. Acceptance — the tests that prove each rule

All in `packages/server/src/domains/workflows/` unless stated. Every case below is impossible on `2c59b1c4` in the
sense that the **operation does not exist** there (`retire`, `decideStartTarget`, `listDefinitionsByName`, the
`retireDefinition` route, the `drafter` mode), and the behavioural claims in §1 are the parent's code (`service.ts:480`,
`service.ts:508-510`, `http/caller.ts:83`).

| Rule (RFC section) | Test |
|---|---|
| publish → immutable; a second publish is refused with `WORKFLOW_ALREADY_PUBLISHED` (§D2) | `governance.test.ts` → "publishes exactly once and refuses a second publish with a code" |
| edit after publish → a **new draft/version**, published row byte-identical (§D2) | `governance.test.ts` → "leaves the published row byte-for-byte alone when a later edit arrives" |
| a retired version can never be published again (§D3) | `governance.test.ts` → "refuses to publish a retired version" |
| a draft is retired by withdrawal and never runs (§D3) | `governance.test.ts` → "retires a draft by withdrawal, and a withdrawn draft never runs" |
| retire is a CAS: the second retire is refused, not re-applied (§D2) | `governance.test.ts` → "refuses a second retire with the retired code" |
| start pins the resolved version, not the newest row (§2) | `governance.test.ts` → "hands the run the resolved version, not the newest row" |
| **compatibility**: a run keeps the version it pinned after a newer publish (§D4) | `governance.test.ts` → "keeps a run on the version it pinned after a newer version is published" |
| retire refuses a new start with a coded 409, not a 404 (§D3) | `governance.test.ts` → "refuses a new start with a coded conflict, not a 404" |
| **a parked run settles after retirement** (§D4) | `governance.test.ts` → "lets a parked run settle after its version is retired" |
| retiring the head falls back to the previous published version (§D3) | `governance.test.ts` → "falls back to the previous published version when the head is retired" |
| **a `workflow` step cannot pin a retired callee** (§D4) | `governance.test.ts` → "refuses a `workflow` step that would pin a retired callee" |
| the state machine, the capability table and the resolution union (§2, §D5) | `lifecycle.test.ts` (11 cases) |
| **capability refusal** on the wire; agent may author, may not publish/retire (§D5, §D7) | `http/governance.test.ts` → "refuses a retire for a caller without the capability…", "lets an agent author a draft, and refuses it the lifecycle transitions" |
| refusals keep their code through the route (§2) | `http/governance.test.ts` → "keeps a lifecycle refusal's code…", "answers a retired-workflow start with 409 and its code" |
| the read API exposes the lifecycle state and nothing else (§5) | `http/governance.test.ts` → "publishes the lifecycle state on the definition read, and nothing beyond the DTO" |
| the SQL adapter's CAS and ordering (needs `DATABASE_URL`) | `store-lifecycle.integration.test.ts` (2 cases; skipped without a database) |

## 11. Revisit triggers (one list, so this RFC can be re-opened honestly)

1. a version-history view or an evidence export needs per-transition attribution → D6: add the transition log (C), not
   columns (B);
2. `domains/machines` is deleted (RFC-006) → D5: rename the capability keys in one edit;
3. an operator needs to stop a workflow *and* its runs in one action → a new `retire-and-cancel` with its own capability,
   not a change to retire (D4);
4. definitions table storage pressure → D8: a GC that refuses to purge a version any run still pins;
5. a second consumer of "which version is startable" appears outside this domain → move `decideStartTarget`'s interface,
   not its rules;
6. a tenant flow must be reproducible across a **callee** publish → the optional `params.version` on the `workflow` step
   (§7), which is RFC-004's grammar, not this document's.
