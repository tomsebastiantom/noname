# RFC — WORKFLOW-005: definition governance (draft → publish → pin → retire)

**Status:** **Implemented** in `domains/workflows` on `lane/L25`; **all eight decisions are now delivered** — D7 was
re-delivered by L99 on 2026-12-25 once the grant gap in D-019 closed (see §0 Round 4, §D7 and §7). §10 maps every rule
to the test that proves it.
**Date:** 2026-12-08 (round 2: review fixes; see §0)
**Depends on:** [RFC-WORKFLOW-001](../2026-11-25/RFC-WORKFLOW-001-EXECUTION-MODEL.md) (the model) ·
[RFC-WORKFLOW-002](../2026-11-25/RFC-WORKFLOW-002-RUNNER.md) (the run record and the pin) ·
[RFC-WORKFLOW-004](../2026-11-25/RFC-WORKFLOW-004-VOCABULARY.md) (the publish gate this RFC governs)
**Backlog row:** A5a ([RFC-BACKLOG-VERIFIED](../2026-12-04/RFC-BACKLOG-VERIFIED.md), row A5)
**Next:** RFC-WORKFLOW-006 (the `machine → workflow` translator, which reuses this lifecycle and deletes `domains/machines`)

---

## 0. Round 2 — what the reviews changed, and what is now *not* claimed

Three findings from Spec/DDD and Standards review are folded in. Recording them here rather than silently rewriting the
prose, because "the RFC said X and the code did Y" is the failure this document exists to prevent:

| Finding | What changed |
|---|---|
| **Attribution was claimed, not built** — §D6 said lifecycle acts "belong to the evidence chain", and the service discarded the actor | **Built**: `definition-audit.ts` (its own seam, mirroring `token-audit.ts`), called by both routes with `{orgId, action, actorId, actorKind, definitionId, workflow, version, requestId}`; a failed sink is swallowed and counted, never fails the act. §D6 now says this, and names what composition must wire. |
| **"Human only" was edge-only** — `lifecycle.ts` declared the actors and only the HTTP guard enforced them | **Built**: the service takes a `WorkflowActor` descriptor and calls `mayPerform` for author/publish/retire/start (and cancel, under the start rule). An in-process caller (a seed, the RFC-006 translator, an agent tool) is now held to the same table. §D5 says so. |
| **Retirement's blast radius was invisible** — retiring a callee silently re-resolves or fails its published callers, and D3's fallback was unobservable | **Built**: the retire response carries `callers: {published, names}`; the start resolver reports `fallbackFrom`, which the runner records on the run's first-tick event. §2 and §D3 say so. |
| **D7 ("an agent may author a draft") is unreachable in the real authorization stack** — no non-human actor can hold `machines:define` | **Reverted and declared not delivered** at that time: the route is `writer`, the transition table says `human`, and §D7 records the prerequisite (a security-reviewed draft-only capability) and the revisit trigger. The ledger's D-019 records the grant gap. **Closed by Round 4 / L99** (`workflows:draft`). |

**Round 3** (delta review of round 2) closed five precision defects in the same shape — the code said something the storage or the grammar could not make true:

| Finding | What changed |
|---|---|
| `fallbackFrom` could name a **withdrawn draft** (publish v1, draft v2, withdraw v2 → "fell back from 2" although no run ever executed v2) | only a version with `publishedAt` set can be a fallback source; the unstartable *reason* also prefers a version that actually ran over a withdrawn draft (which is merely where the archive ends) |
| the blast radius **over-reported**: a name counted if *any* published version called the callee, but a run executes the newest startable one | grouped by name; the winner resolved by `decideStartTarget`, and only its document is inspected |
| a callee with only **withdrawn** drafts was reported "retired" | the callee message carries `withdrawn`, as the start path already did |
| `retire` read the definitions **after** the CAS, so a read failure left a retired version unanswered (and unaudited) while a retry said "already retired" | the blast radius is computed before the CAS; the self-name exclusion makes the pre-image count the post-image count |
| the refusal sentence said "may not perform \"start\" on a workflow definition" — for a **cancel**, and with "A agent" | the actor rule is still the transition's; the sentence is the request's (`cancel a workflow run`), with the right article |

Also folded: publish/retire refusals now carry the **contract's** codes (`@noname/contracts/workflows`), a concurrent
retire is no longer mislabelled as "already published", a by-id definition read was added (a lifecycle change had no
direct read), the store CAS predicates are derived from the transition table, the start resolution no longer transfers
every historical document, and the settlement rule's state list matches the code.

**Round 4** (2026-12-25, L99 / `lane/L99-workflow-draft`, discoveries D-019) closed D7's prerequisite and delivered the
agent-drafting rule without widening `runtime:define`:

| Finding | What changed |
|---|---|
| **D7 was unreachable** — no non-human identity could hold the workflow-authoring capability | **Delivered**: a distinct tenant-grantable `workflows:draft` (agent-allowable; never `runtime:define`) joined the agent allowlist and admin (through `TENANT_PERMISSIONS`); editor/publisher role bundles were **not** widened, and the workflow admin route rule was aligned with the server's `definition-reader` (`runtime:read` or `workflows:draft`, not `runtime:define`). `author` now declares `workflows:draft` and actors `human`/`agent`; publish, retire and start keep `runtime:define` + a human (start also token/engine). The HTTP session modes are `reader` (runtime runs), `definition-reader` (runtime read or draft), `drafter` (draft-only; human or agent) and `writer` (runtime define + human). The capability tables use `workflows:draft` or `runtime:read` (not `runtime:define`) to open the workflow list/editor. |
| **A draft still needs an accountable author and a review gate** | Draft create/save is recorded in the evidence chain (`workflow.definition.drafted` / `.draft_saved`) with the agent id, kind and verified `onBehalfOf`; publish/retire remain human-only audited acts. The service enforces the actor rule through `mayPerform` on every entry point, not only the edge. |

The capability/route/model split is recorded in
[L99-WORKFLOW-DRAFT-CAPABILITY](../2026-12-25/L99-WORKFLOW-DRAFT-CAPABILITY.md).

---

## 1. The gap this RFC closes

The engine could already *run* a published version and pin it on a run. What it could not do is **govern** a version:

| Fact on `2c59b1c4` | Evidence |
|---|---|
| `workflow_definitions.status` already declared `draft \| published \| archived` — but **nothing ever wrote `archived`**. There was no retire operation in the service, the store or the routes. | `ports.ts:8`, `service.ts` (no `retire`), `store.ts` (no archive statement) |
| A start resolved "the newest **published** row", so a retired workflow would have answered **404 "No published workflow named …"** — indistinguishable from a typo. | `service.ts:508-510`, `store.ts:103-117` |
| A `workflow` step resolved its callee the same way, so a retired callee would have failed as "not found". | `service.ts:294` |
| Publishing a non-draft answered `Definition is published` with **no code**, so a caller could not branch on "already published" versus a real conflict. | `service.ts:480` |
| Every write route required a **human** actor and the *service* had no actor model at all, so "who may publish" lived only at the edge — any in-process caller could publish or retire as anyone. (At that base the epic's *agent drafts* half was a **grant-table** gap: no non-human identity could hold `machines:define`. D7 was delivered later by L99 — §D7, D-019.) | `http/caller.ts:83`, `http/api.ts:249`, `service.ts` (no actor anywhere) |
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
| **author** | → `draft` | `workflows:draft` | **human or agent session** holding `workflows:draft` (the issuer/minting policy and the guard intersect the grant) | Creates or saves the working draft. Runs nothing; a person holding `runtime:define` publishes it. |
| **publish** | `draft` → `published` | `runtime:define` | **human session** — enforced at the edge **and in the service** (`mayPerform`) | Re-runs the vocabulary gate; stamps `published_at`; the version becomes startable and immutable; recorded in the evidence chain. |
| **retire** | `published` → `archived`, `draft` → `archived` | `runtime:define` | **human session** — edge + service | Status-only CAS. The version stops being startable and can never be published again; the document is not touched; answered with its blast radius; recorded in the evidence chain. |
| **start** | `published` → a run | `runtime:define` | human session, a scoped workflow token (`start` scope), or the engine | Resolves the newest startable version, copies `definition_id` + `version` onto the run. |
| **call** | `published` → a child run | — (engine) | engine, inside a `workflow` step | Pins the callee's newest startable version on the child run. Refused for a retired callee. |
| **settle** | any state → a run advances | — (engine) | engine | A run that pinned a version keeps reading it; retirement never strands it. **Not a coded response**: the callee half of a refusal lands on the run as a failed step, not as an HTTP code. |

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

**Retirement's blast radius, and the fallback it can cause.** A `workflow` step names its callee by name only, so a
published caller re-resolves at call time. If the callee's head was retired, the caller's next step:

1. pins the newest **older** published callee version, and the child run records `fallbackFrom: <retired version>` on its
   `run_started` event — an invisible rollback would be a governance lie. Only a version that was **published** can be
   a fallback source: a withdrawn draft is archived too, but no run ever executed it, so naming one would invent a
   rollback; or
2. fails the step when no callee version is startable (the §2 compatibility rule still holds for runs that already
   pinned a callee version: nothing retargets a child that exists).

Because that consequence is paid by *another* workflow, the retire response answers `callers: { published, names }` — the
published workflows whose **newest startable** version calls this one (named once; the winner is resolved by the same
`decideStartTarget` a start uses, so a dropped call in a newer published version is correctly *not* counted). The count
is computed **before** the retirement CAS — a read failure must not leave a retired version unanswered while a retry says
"already retired" — from the documents the resolver already reads, on a rare operator action; no new index, no column.
The operator sees the blast radius *before* the next parent run does.

**Refusals a caller branches on** (CON-04 — a code, not a message):

| Code | Status | When |
|---|---|---|
| `WORKFLOW_RETIRED` | 409 | **an HTTP start** against a name with no startable version; a second retire; publishing a retired version. A `workflow` **step** refusal is not an HTTP answer — the parent run records a failed step whose `error` names the retirement (`run.error`), and the timeline is the observable. |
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

**D3b — who pays for a retirement: the callee's callers.** A `workflow` step names its callee by name (the grammar has
no version parameter — RFC-004), so a retirement is not paid by the version being retired; it is paid by **every published
workflow that calls it**, at its next call step. That is a second decision, and it was missing from round 1.

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| A. Refuse the retire while published callers exist | a referential query on the retire path + a "retire the callers first" workflow | the operator cannot stop a bad callee without editing its callers first — worse during an incident | drop the check |
| **B. Retire anyway, answer the callers, and record the fallback on each affected run** (chosen) | one `listDefinitions` read per retire (rare, O(definitions)); one optional `fallbackFrom` field on the first-tick event | the workflows domain only; the response grows a `callers` object (contract DTO added) | drop the field and the DTO key; retire still works |
| C. Retire silently (round 1's behaviour) | 0 | the caller's next step either runs an **older** callee version or fails; the operator learns from a customer, not from the act | — |

**Decision: B.** Retirement is a legitimate emergency action, so it must not be vetoed (A); but "I retired v2 of
`checkout`" and "four published workflows now re-resolve it" are different sentences, and the operator is entitled to
both at the moment they act. The fallback record is what makes D3's own choice honest: a rollback the timeline does not
show is indistinguishable from a bug.

**D3b amendment — machine instances are the second half of the blast radius (L29 round 2, P1-3).** D3b counted *workflow*
callers. It missed the caller that RFC-006's cutover creates: under one-run-per-transition, a **machine instance** pinned to
`cart` v1 executes the workflow document that serves `cart` v1, so retiring that document's version makes every future
transition of that instance a refusal — a live cart that cannot pay, with nothing in the retire answer naming it.

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Answer the count (machine versions served + live instances pinned), record it in the evidence chain** (chosen) | one version read per tenant (cached per process) + one `count(*)` per served machine version; a port on the service | the workflows service + the machines adapter + the audit metadata; **no wire change** (the HTTP retire projection is untouched) | drop the port: the answer becomes `null` ("not measured") and retirement behaves exactly as before |
| B. Refuse retirement while a live instance references the served machine version | an enforcement branch + an escape hatch for incidents | the operator cannot stop a bad document while carts are in flight — the same objection as D3b's option A, one layer down | remove the branch |
| C. Leave it to the shadow/L30 to notice | 0 | an instance's next transition is a 409 nobody predicted; the operator's act said nothing about it | — |

**Decision: A, with the distinction made explicit.** "How many live carts will this strand" is answered at the moment of the
act, in the same spirit as D3b — retirement is never vetoed, but it is never silent either. Three properties are part of the
answer, not implementation detail:

- **`null` is not `[]`.** No port wired means *not measured*; a measured zero means *nothing affected*. Collapsing them is how
  a blast radius becomes a lie, so the service returns `null` and the evidence chain records `"not-measured"`.
- **"Live" excludes terminal states.** The count uses the served definition version's `final` states, so a completed order
  sitting in `fulfilled` does not inflate the number an operator is asked to weigh.
- **Answered before the CAS.** Like the callers read, a failed read must not leave a retired version whose retirement was
  never answered: the read fails, the retirement does not happen, a retry can answer.

**Where the mapping comes from.** The report needs "which machine versions does this workflow version serve", which is the
RFC-006 §7 step 2 plan's identity→document mapping, derived from `machine_definition_versions` + `workflow_definitions` and
cached per tenant (`domains/workflows/machine-version-map.ts`). It is derived rather than stored for the reasons RFC-006 §12
records: a mapping row is a second source of truth beside the documents and needs a migration.

**Recorded, not silently deferred:** the HTTP retire response still projects only `definition` + `callers`. Adding
`machineInstances` to the wire is an additive **contract/SDK/client** change (the route's response is parsed against the
route table and the SDK is generated from it), which does not belong in a seams lane; until the client round takes it, the
count is visible in the evidence chain (`workflow.definition.retired` metadata) and to in-process callers of
`WorkflowService.retire`.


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
| **A. Reuse the kernel keys `runtime:read` / `runtime:define` (the renamed `machines:*` pair), declared once in a transition table** (chosen) | 0 new keys, 0 client change | one module; `http/caller.ts` reads the constants | → B is additive |
| B. New `workflows:define` / `workflows:publish` / `workflows:retire` keys | permission catalogue + role grants + the client's capability map + a live-session problem (issued JWTs lack the new key until re-login) | `packages/auth`, every role grant, the client, every deployed session | **not** reversible: a key granted to issued tokens cannot be recalled by a rename |
| C. No capability model in the domain; each route decides | lowest code cost | drift — the bug class this repo keeps paying for ("two sources of truth") | — |
| **D. Add only the distinct draft-only `workflows:draft` for `author`; keep `runtime:define` for publish/retire/start** (chosen for D7 by L99, D-019) | one tenant-grantable key, agent allowlist, admin grant and client capability map | `packages/auth` (tenant grant list, agent allowlist), workflow `author`/route modes, client editor gating | code-only: remove the key/grants; no stored format or IdP data; role names expand server-side |

**Precedent.** GitHub Actions: authoring/committing a workflow file needs repo write, and *running* it against production
is gated by environment reviewers — the capability is coarse and the gate is the accountability, not a per-step key.
Kubernetes RBAC grants verbs on a resource (`get/list/watch/create/update/delete`), not per-field; changing a CRD's
served versions is a cluster-admin act, which is a **role**, not a new permission. Stripe gates live-mode changes by key
type, not by a granular "publish" scope.

**Decision: A for publish/retire/start/read, and D for authoring (L99).** The mapping lives in `lifecycle.ts`
(`WORKFLOW_DRAFT_CAPABILITY`, `WORKFLOW_DEFINE_CAPABILITY`, `WORKFLOW_READ_CAPABILITY`) so that the mode/publisher
distinction the routes enforce and the capability a transition declares cannot drift — a test asserts `author` uses
the draft key while publish/retire/start keep the define key. The draft key was added *without* renaming the existing
keys, exactly to avoid the migration B warned about.

**Enforced in the service, not only at the edge.** Round 1 declared the actors in the table and enforced them in
`http/caller.ts`, which made "human only" a property of one transport: any in-process caller (a seed, the RFC-006
translator, an agent tool) could publish as anyone, and the RFC's "cannot drift" claim was false. The service now takes a
`WorkflowActor` (`{kind: "human" | "agent" | "workflow-token" | "engine", id, onBehalfOf?}` — `engine` added by D9 for
RFC-006's cutover seam and `onBehalfOf` added by L99 for agent attribution) on every mutating method and calls `mayPerform`
before it reads anything; the edge check stays as the first gate. What "human" means precisely, because it is not
obvious from the name: **not an agent identity**. A service account resolves through the kernel's human arm
(`guards.ts:221-227`), so it is admitted wherever a human is — that is the kernel's existing grain (the capability is
checked, not the principal's kind beyond agentness), and a narrower rule would be a new authorization model, not a
governance rule. `author` admits the explicit `agent` kind (with `onBehalfOf` attribution); publish/retire/start do not
list it, so an agent grant cannot reach them. The bulk rename of `runtime:*` to `workflows:*` is still deliberately
**deferred to the `domains/machines` deletion** (RFC-006), because a permission rename is a client + session migration
and bundling it with a table drop makes both harder to review. Recorded trigger: when `machines:*` has no remaining
code consumer for the bulk `runtime:*` → `workflows:*` rename.

### D6 — Attribution and timestamps of a lifecycle transition

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. No new column: `status` is the state, `created_by`/`created_at`/`published_at` are the history, and the actor is the authenticated request** (chosen) | 0 migration, 0 wire change | nothing | → B/C are additive later |
| B. `retired_at` + `retired_by` (and `published_by`) columns | migration + 3 columns + port/DTO fields (a **wire** change) + `null` back-fill semantics | migrations, the contract, the client, the translator | additive, but a published DTO field is hard to remove |
| C. A `workflow_definition_events` table (one row per transition) | new table + writes on every transition + a read API + retention | as B, plus a second write path and its retention | additive |

**Precedent.** Stripe records API-version *changes* in an account event log rather than as fields on the version object;
Kubernetes keeps change attribution in `managedFields`/Events, not on the spec; OCI keeps `created` in the manifest, not
on the tag — i.e. **the version object is not a log**.

**Decision: A**, and the attribution half is **built, not implied**: `definition-audit.ts` is its own seam (mirroring
`token-audit.ts`, not a wider token event: a credential and a version are different subjects), and both routes record
`workflow.definition.published` / `.retired` with `{orgId, actor: {id, kind}, definitionId, workflow, version,
requestId}` after the act succeeds. A sink failure is swallowed and counted (`noteSwallowed`), never turned into a failed
publish — the version is already live at that point. The operator's question the lifecycle itself must answer (**"may I
start this?"**) is `status`; "who retired it, and when" is answered by the evidence chain, joined on `definitionId`.

Recorded, so this is a decision and not a deferral: the row stores **no** `retired_at`/`retired_by` (B) because a version
row that records one transition and not the others is half a log, and C (an events table) is what per-transition history
wants. Revisit trigger: **when the operator client ships a version-history view, or an evidence export needs
per-transition attribution**, add C.

**Composition note (a handoff, not a gap):** the sink is injected (`definitionAudit` on `createWorkflowsRoutes` /
`createWorkflowsDomain`), and `bootstrap.ts` is outside this lane — so a deployment that does not wire
`createEvidenceWorkflowDefinitionAudit(write)` is unaudited, and says so with a production warning at route
construction (`workflows.definition.audit.missing`), exactly like the token surface's rule.

### D7 — Who may author a draft — **DELIVERED** (L99, 2026-12-25; D-019)

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. Human-only authoring** (the original delivery) | 0 | the epic's "agent drafts" stays a product intention; an agent's proposal must be re-posted by a person, so the attribution it existed for is lost | — |
| B. A `drafter` mode on `runtime:define`: any session actor holding the capability may create a draft, publish/retire stay human | one branch in the credential resolver, one route mode | **unreachable**: no non-human identity can hold `runtime:define` (agents intersect with `AGENT_ALLOWED_PERMISSIONS`, which excludes it; service-account project roles do not carry it) | one line |
| **C. A separate agent-draft endpoint (C1), or a new agent-holdable capability `workflows:draft` (C2, chosen)** | C1 adds a second authoring surface; C2 adds a permission + role grants + agent allowlist + client capability map + route/lifecycle mode | C1 drifts from the route table; C2 touches `packages/auth` and the workflow surface — the security review is D-019 | code-only: remove the key and role grants (role claims expand server-side; no stored format or IdP change) |

**Precedent.** **GitHub App draft PR authoring vs protected merge:** an installation may create and update draft pull
requests under its own identity, while merging to a protected branch requires a human with the merge capability or
required reviewers; authoring and merging are separate grants. GitHub Actions: a bot with write may **author** a workflow
file on a branch, and running it where secrets live is gated by environment protection rules. Kubernetes: any controller
may propose an object; admission decides whether it takes effect. Stripe: test-mode objects are free, live-mode is a gated
key. **In all four the capability is grantable and the human gate is separate.** Ours was not: `AGENT_ALLOWED_PERMISSIONS`
deliberately excluded `runtime:define`, and widening it would also open the legacy runtime-definition routes an agent
should not reach. `workflows:draft` is the draft-PR half; `runtime:define` remains the protected merge.

**Decision: C2, delivered by L99 (2026-12-25).** Round 1 declared B and shipped the route mode; the Standards review
found the mode could never be reached by the real authorization stack, so the honest interim delivery was A: authoring
human-only, with the widening recorded as discoveries **D-019**. L99 closed that prerequisite without widening
`runtime:define`:

- **`workflows:draft`** is a distinct **tenant-grantable** permission, added to `TENANT_GRANTABLE_PERMISSIONS` and
  `AGENT_ALLOWED_PERMISSIONS`; admin receives it through `TENANT_PERMISSIONS`. No other built-in human role bundle was
  widened (Standards review P1: editor/publisher do not open the workflow admin). `runtime:define` is unchanged: no
  agent may hold it and it still gates publish, retire, start and the legacy runtime routes. A creator without
  `workflows:draft` cannot mint it into an agent grant; the guard re-intersects the recorded grant.
- **The lifecycle table** declares `author` with capability `workflows:draft` and actors `human`/`agent`; `publish`,
  `retire` and `start` keep `runtime:define` and do **not** list `agent`. The service enforces the actor rule through
  `mayPerform` at every entry point.
- **The route modes** are `reader` (`runtime:read`), `definition-reader` (`runtime:read` **or** `workflows:draft`, for
  the list and one workflow so the editor can load) and `drafter` (`workflows:draft`, human or agent) for create/save;
  `writer` (`runtime:define` + a human) remains for publish, retire, start, resume, cancel, events and token management.
  A workflow token reaches none of them.
- **`seedKey` stays on the seeder path.** `POST /api/workflows` forwards it only when the caller is a human holding
  `runtime:define`; a drafter/agent supplying one is refused with 403 before the service runs, so draft authoring does
  not inherit the seeder's idempotency marker.
- **Accountability:** the draft's `createdBy` is the agent identity; create/save also record
  `workflow.definition.drafted` / `.draft_saved` in the evidence chain with `actorKind` and the verified `onBehalfOf`.
  Publish and retire remain the human, audited review gate; a draft never executes until a person publishes it. The
  draft audit is written by the HTTP routes (the existing seam); an in-process `WorkflowService.createWorkflow`/
  `saveDraft` call enforces `mayPerform` but does not write that seam — recorded as a named residual in §7 and the L99
  decision record.
- **The client** reads the same keys: the route/components open on `workflows:draft` **or** `runtime:read` (not
  `runtime:define`); editing/Save/copy/Restore need `workflows:draft`, while Publish/Retire/start need `runtime:define`
  independently. AI needs **both** — generation is `runtime:define`, applying the proposal is a draft edit
  (`workflows:draft`). Run history is the list capability (`runtime:read`). A `runtime:define` session can publish the
  stored draft and manage runs (Retire/Resume/Cancel) but cannot edit it; Retire stays available on generated
  workflows for a define-capable human. A read-only session sees neither Publish nor copy/AI and no Resume/Cancel.
  The server remains the authority; the UI just does not offer an action it would refuse.

The full decision record (alternatives, precedent, rollback, shape changes) is
[L99-WORKFLOW-DRAFT-CAPABILITY](../2026-12-25/L99-WORKFLOW-DRAFT-CAPABILITY.md).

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

### D9 — The engine actor and the pinned start (added by L29, RFC-006 §7 step 5)

RFC-006's cutover needs the commerce transition path to start a run, and two rules from D5/§D3 stood in the way: `start`
required a `human` or `workflow-token` actor holding `runtime:define` (then `machines:define`), and `startRun` resolves the newest startable version
by name (so a machine instance pinned to v1 would execute v2). Neither is a gap in the governance model — both are the model
working — so they are **extended by decision**, in the table, not bypassed in a caller.

| Option | Cost | Blast radius | Rollback |
|---|---|---|---|
| **A. A fourth actor kind `engine`, listed on `start` beside `human` and `workflow-token`, plus a service method that pins a `definition_id`** (chosen) | one union member, one actor-rule entry, one `startEngineRun` method, one optional `actor` on the `run_started` payload | `lifecycle.ts`, `service.ts`, `runner.ts`'s first-tick payload; no credential path, no wire contract, no migration | delete the method and the actor-kind entry; the table reverts exactly |
| B. A `workflow-token` minted for the engine | no table change | a credential that must be stored, rotated and revoked, for a caller that is *in the same process*; and it would have to be scoped to every workflow the cart may start | revoke the token |
| C. Let the caller pass a permission list / a `system: true` flag | no table change | the actor rule stops being the rule: "may start" becomes "was handed a flag", and `mayPerform` is decoration on that path | one line |
| D. A second `start-internal` transition rule with `actors: ["engine"]` | a fifth transition in the table | the table would grow a peer of `start` whose only difference is who may ask — two rules for one act, and every future actor change has to be made twice | remove the rule |

**Precedent.** Temporal and Camunda distinguish a **system/worker** principal from a user one: the workflow engine may start
an execution as itself and no external credential acquires the worker's rights. Kubernetes controllers write objects through
the same API a user writes through, but as a ServiceAccount with its own narrowly-scoped RBAC verbs — the *actor* widens, the
*credential* does not. OCI registries separate the user who pushes a tag from the GC process that deletes unreferenced
manifests. In all three the internal principal is a declared role, never a boolean a caller sets.

**Decision: A.** The engine kind is a **declared actor** — `ACTOR_KINDS_BY_RULE.engine = ["engine"]` — and it satisfies
`start`, `call` and `settle`; `author`, `publish` and `retire` list `human` only, so the engine's grant cannot reach a
lifecycle decision. It is unreachable from outside the process by construction: `http/caller.ts` derives `human`/`agent` from
the authenticated principal and `workflow-token` from a token, and `api.ts` never calls `startEngineRun`
(`engine-start.test.ts` asserts both). The run records the actor on its `run_started` payload (`{kind: "engine", id:
"engine"}`), and carries **no** `actorPermissions` — the platform is not a tenant user, so an `export` step inside an
engine-started run refuses, which is the correct authority boundary rather than a convenience.

**The pinned start is a second half of the same decision, and it is not a bypass.** `startEngineRun` names the
`workflow_definitions.id` and never resolves by name, so a later publish cannot move a pinned instance. Everything else is
unchanged: the version must be `published` (a draft is refused with 409), retirement still refuses a *new* start on an
archived version with `WORKFLOW_RETIRED` (the run that already pinned it keeps settling — D4), the driver is validated
before a run exists, and the refusal codes are the existing ones. What widens is *who may begin*, never *what may be
started*.

**Recorded consequence.** `cancelRun` reuses the `start` actor rule (pre-existing; a run's cancellation was always gated by
"may start"), so the engine kind can cancel a run. That is acceptable and intended: the engine is the runner, and a
storefront cutover cancels nothing. If a future surface needs "may start but may not cancel", that is a *new* transition
rule, not a narrower meaning smuggled into this one.

## 4. Decision summary

| # | Decision | Chosen | Main loser, and why |
|---|---|---|---|
| D1 | lifecycle storage | reuse `workflow_definitions.status` (`archived` = retired) | a version table: a second source of truth for "published" |
| D2 | immutability | no update path exists; save = `N+1`; publish/retire are status CAS | DB trigger: cost + a 500 for writers, for a guarantee the surface already gives |
| D3 | resolution | newest published, non-retired; head retire falls back | per-name retire: no rollback, one click stops a workflow |
| D3b | a retirement's callers | retire anyway, answer `callers`, record `fallbackFrom` on affected runs; **and (L29) answer the machine versions it serves + live instances pinned, in the audit metadata; `null` when not measured** | refuse-while-called: an incident cannot stop a bad callee; silent retire: the operator learns from a customer |
| D4 | in-flight runs | settle on the pinned version | cancel-on-retire: governance as data loss |
| D5 | capabilities | `runtime:define` (human: publish/retire/start) and `workflows:draft` (human/agent: author), one table, enforced **at the edge and in the service** | a bulk `workflows:*` key rename: live-session and client migration |
| D6 | attribution | status only; **draft create/save, publish and retire recorded in the evidence chain** (`definition-audit.ts`) | `retired_at/by` columns: a wire change for a field nothing reads |
| D7 | draft authorship | **delivered (L99)** — `workflows:draft` (agent-holdable), `author` admits human/agent; publish/retire/start stay human `runtime:define` | B: the unreachable `runtime:define` drafter mode; C1: a second agent-draft surface |
| D8 | retention | retired rows are kept forever | purge: it deletes the evidence a historical run points at |
| D9 | the engine actor + pinned start (L29) | an `engine` actor kind listed on `start`/`call`/`settle` only, plus `startEngineRun(definitionId)`; recorded on `run_started` | a minted engine token (B): a credential to rotate for an in-process caller; a `system` flag (C): makes `mayPerform` decoration |

## 5. The implemented surface

`packages/server/src/domains/workflows/lifecycle.ts` — the state machine as data: `WORKFLOW_TRANSITIONS` (from/to,
capability, actors; `author` uses `WORKFLOW_DRAFT_CAPABILITY` with `human`/`agent`, publish/retire/start keep
`WORKFLOW_DEFINE_CAPABILITY` and list no agent), `EDITABLE_DEFINITION_STATUSES` (**empty** — the immutability rule as a value),
`STARTABLE/PUBLISHABLE/RETIRABLE_DEFINITION_STATUSES` (the last two are what the store CAS predicates are **built from**,
so a "retirable status" cannot drift from the table), `nextDefinitionStatuses`, `isTerminalDefinitionStatus`,
`mayPerform` (the service's actor gate), `decideStartTarget` (with `fallbackFrom`), `publishedCallersOf`, and the
refusal codes/messages. Every transition *predicate* below is derived from it; the store adapters build their `where
status in (…)` from the same arrays, which is the one place the round-1 wording ("every file calls it") was too strong and
is now exact.

`service.ts` — every mutating method takes a `WorkflowActor` (an agent actor may also carry `onBehalfOf` attribution) and calls `mayPerform` first (`transitionRefusal`);
`retire()` computes its **published callers before** the status-only CAS (so a failed read cannot strand an unanswered retirement) and answers the version plus that blast radius; `publish()` refuses with a code,
consults the transition table, and re-reads the row when the CAS loses (a concurrent **retire** is no longer reported as
"already published"); `getDefinition()` serves the by-id read; `startRun()` and `runSubWorkflow()` both resolve through
`decideStartTarget`, fetch the winner's document by id (the resolution itself transfers no documents), and thread
`fallbackFrom` into the first tick; a retired name is a coded 409 and a retired callee is a step failure that names the
retirement (`withdrawn` when it never published); `advanceAndView()` documents **why** it ignores `status` (the
compatibility rule), and its options object replaced five positional parameters so the governance note has a name.

`ports.ts` / `store.ts` / `memory-store.ts` — `listDefinitionVersions` (every version, newest first, **without the
document**) replaces `findPublishedByName` (the old query was the 404 bug); `markPublished`/`markRetired` build their CAS
from `WORKFLOW_TRANSITIONS.publish/retire.from`, and `markRetired` never names the `document` column; the memory adapter
answers **copies** on definition reads, so an immutability test cannot compare an object to itself.

`http/api.ts` — `POST /api/workflows/:workflowId/versions/:versionId/retire` (answers version + callers), `GET
/api/workflows/:workflowId` (the by-id read: a lifecycle change had no direct read before). The list and by-id read use
the `definition-reader` mode (`runtime:read` **or** `workflows:draft`); `POST /api/workflows` and
`PUT /api/workflows/:workflowId/draft` use `drafter` (`workflows:draft`; human or agent) and record the draft evidence;
publish/retire stay `writer` (`runtime:define` + human) and record their audit rows; a `seedKey` on create requires a
human with `runtime:define` and is refused for a drafter/agent. `http/caller.ts` — the session arm
is named `session` (a service account resolves there too), it carries a `WorkflowActor`, and `WorkflowSessionMode` is
`"reader" | "definition-reader" | "drafter" | "writer"`; an agent actor carries its verified `onBehalfOf`. `respondFailure`
preserves a refusal's own `code`.

`packages/auth/src` — `PERMISSIONS.WORKFLOWS_DRAFT` (tenant-grantable and in `AGENT_ALLOWED_PERMISSIONS`; admin holds it
through `TENANT_PERMISSIONS`; no other built-in human role bundle was widened; never `runtime:define`);
`capabilities.ts` opens the workflow components/nav on `workflows:draft` or `runtime:read` (not `runtime:define`).
`packages/client/src/core/workflows/authoring.ts` + the workflow list/editor gate editing/save/copy on `workflows:draft`
(predicates `workflowEditorAffordances`/`workflowListAffordances`/`workflowHistoryAffordances`), keep
Publish/Retire/start on `runtime:define`, require both keys for AI, and hide copy from read-only sessions.

`packages/contracts/src/workflows.ts` — `WORKFLOW_DEFINITION_ERROR_CODES` (the wire codes, so the browser and the SDK do
not duplicate literals), the `definition` (GET by id) route-table entry, and `retireDefinition` answering
`workflowRetireResultDtoSchema` (`{definition, callers}`); `WORKFLOW_DEFINITION_STATUSES` documented as the lifecycle
(with `archived` = retired). The generated SDK was regenerated (`pnpm generate:workflow-sdk`); no contract **barrel**
change.

**The read API exposes the lifecycle without engine internals**: the definition DTO's `status` (`draft | published |
archived`), `version` and `publishedAt`, plus the retirement's `callers` — and nothing from the store beyond the DTO key
set, asserted by key-set equality rather than by eye (`http/governance.test.ts`).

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
| Agent-drafted versions (D7) | **Delivered by L99 (2026-12-25)**: `workflows:draft` is the draft-only agent capability, separate from `runtime:define`; see §D7 and the [L99 decision record](../2026-12-25/L99-WORKFLOW-DRAFT-CAPABILITY.md) | a separate publish/retire capability would be its own security-reviewed decision |
| Draft lifecycle audit for **in-process** service callers | the draft/publish/retire evidence rows are written by the HTTP routes (the existing `definition-audit` seam). `WorkflowService.createWorkflow`/`saveDraft`/`publish`/`retire` enforce `mayPerform` but do not write that seam; the production authoring/publish path is the HTTP route. Named residual owned by the coordinator/workflows owner (L99 decision record) | an in-process agent/tool authoring path appears, or the lifecycle audit is moved into the service as one seam |
| A wired audit sink | composition (`bootstrap.ts`) is outside this lane; the route warns in production when it is missing | the composition handoff: `createEvidenceWorkflowDefinitionAudit(write)` passed as `definitionAudit` |
| Mint refusing a retired name | a token is not only a `start` verb: `read`/`deliver` for a retired workflow is exactly what an operator needs after retiring one; the `start` verb is refused where the decision is (the service, `WORKFLOW_RETIRED`) | never — recorded as intended behaviour, with a test |
| A **callee version pin** on a `workflow` step (`params.version`) | the grammar is RFC-004's published contract and the step's params are `{ name, input }` (`document.ts:225-229`); adding a field is a grammar + manifest + builder change, and the pin this RFC governs is the **run's** pin (which holds). Today the callee resolves at call time — `uses: …@main`, not `@sha` | a tenant flow that must be reproducible across a callee publish: add the optional field, validated against a startable version, and teach the builder to offer it |

## 8. Rollback of this whole RFC

Code-only, in one commit: delete `retireDefinition` and `definition` from the route table (and regenerate the SDK),
remove `POST /definitions/:id/retire` and `GET /definitions/:id`, drop 
`retire`/`markRetired`/`listDefinitionVersions`/`definition-audit.ts`, restore `findPublishedByName` and the plain
string actor parameters.
No data migration is required in **either** direction because no column and no table was added; the only persisted
difference a rollback leaves behind is rows a later deploy marked `archived`, which the old code would read as "not
published" (a start 404 rather than a coded 409). That is the deliberate reason to reuse the existing vocabulary: the
lifecycle can be un-shipped without an irreversible storage decision.

## 9. OSS precedent, collected

| System | What it does | What we took | What we did not |
|---|---|---|---|
| **GitHub App draft PRs / GitHub Actions** | an App installation may create and update draft PRs under its own identity; merging to a protected branch still requires a human merge capability or required reviewers. A reusable workflow is pinned by `uses: …@ref`; running where secrets live is gated by environment reviewers | pin is copied at call time; **authoring ≠ publishing**; `workflows:draft` is the draft-PR grant and `runtime:define` is the protected merge/review gate | no ref mutability: our version is a row, not a moving branch |
| **Temporal** | workflow code is versioned by deployment; in-flight executions keep the build they started on (worker versioning pins by build id); schedules pause, they do not version | an in-flight run keeps its pinned version; retirement never moves a running execution | no replay/`GetVersion` patching: our definitions are data |
| **Stripe API versions** | dated, **immutable** versions; a request pins one; old versions keep working indefinitely; upgrades are explicit | `published` is one-way; a pinned version keeps working; retirement = new requests stop, old requests keep their version | no per-request version header: the pin is on the run |
| **Kubernetes CRD versions** | `spec.versions[]` with `served`/`storage`; `served: false` stops new requests while an older served version takes over; removal is a later, separate step with a deprecation window | retirement is "not startable for new runs", **existing objects keep working**, and the head falls back to the previous published version; a second, later step would be deletion (we do not do it) | no conversion webhooks: retired versions are never rewritten |
| **OCI image digests** | tags are mutable, digests are immutable; pinning by digest is the guidance; tag immutability is a registry policy | immutability is a property of the store's *shape*, not a checked flag | no content hash column (D2 C rejected: nobody consumes it) |
| **npm** | `deprecate` keeps a version installable with a warning; `unpublish` removes it — different verbs for different intents | retire ≠ delete (D8); a retired version is kept as evidence | no un-deprecate: our retirement is terminal |

## 10. Acceptance — the tests that prove each rule

All in `packages/server/src/domains/workflows/` unless stated. The **operation** cases cannot exist on `2c59b1c4`
(`retire`, `decideStartTarget`, `listDefinitionVersions`, the `definition`/`retireDefinition` routes, `mayPerform`,
`fallbackFrom`, `callers`, the audit seam); the **behavioural** claims in §1 are the parent's own code
(`service.ts:480`, `service.ts:508-510`, `http/caller.ts:83`).

| Rule (RFC section) | Test |
|---|---|
| publish → immutable; a second publish is refused with `WORKFLOW_ALREADY_PUBLISHED` (§D2) | `governance.test.ts` → "publishes exactly once and refuses a second publish with a code" |
| edit after publish → a **new draft/version**, the published row unchanged (snapshot, not a reference) (§D2) | `governance.test.ts` → "leaves the published row byte-for-byte alone when a later edit arrives" |
| the store CAS moves exactly the states the table allows (§D2, §D5) | `governance.test.ts` → "publishes from draft only, and retires from draft or published only"; `lifecycle.test.ts` → "publishes only from `publish.from` and retires only from `retire.from`"; SQL: `store-lifecycle.integration.test.ts` |
| a retired version can never be published again (§D3) | `governance.test.ts` → "refuses to publish a retired version" |
| a draft is retired by withdrawal, never runs, and says "withdrawn" (§D3) | `governance.test.ts` → "retires a draft by withdrawal, and a withdrawn draft never runs" |
| retire is a CAS: the second retire is refused, not re-applied (§D2) | `governance.test.ts` → "refuses a second retire with the retired code" |
| start pins the resolved version, not the newest row (§2) | `governance.test.ts` → "hands the run the resolved version, not the newest row" |
| **compatibility**: a run keeps the version it pinned after a newer publish (§D4) | `governance.test.ts` → "keeps a run on the version it pinned after a newer version is published" |
| retire refuses a new start with a coded 409, not a 404 (§D3) | `governance.test.ts` → "refuses a new start with a coded conflict, not a 404" |
| **a parked run settles after retirement** (§D4) | `governance.test.ts` → "lets a parked run settle after its version is retired" |
| the fallback cannot name a version that never ran; the unstartable reason names the version that did (§D3) | `lifecycle.test.ts` → "never claims a fallback from a version that was never published", "names the reason that actually stopped the name" |
| the settlement rule covers every state (§2) | `lifecycle.test.ts` → "settles from every lifecycle state — the rule is unconditional" |
| the head-retire fallback **and its signal** (`fallbackFrom`) (§D3) | `governance.test.ts` → "falls back to the previous published version when the head is retired — and records it"; `lifecycle.test.ts` → "falls back … — and says so" |
| a retirement answers its **published callers** (§D3b) | `governance.test.ts` → "answers a retirement with the published callers it affects"; `lifecycle.test.ts` → "counts published callers by name, and ignores drafts and the callee itself", and "counts a caller only when the version a run would execute calls the callee" (top-level steps only: the `foreach` body runs the nestable tier, which has no `workflow` kind — `FOREACH_STEP_VARIANTS`) |
| **a `workflow` step cannot pin a retired callee**, and says withdrawn vs retired (§D4) | `governance.test.ts` → "refuses a `workflow` step that would pin a retired callee", `says "withdrawn" when a callee never published, and "retired" when it did` |
| the service's refusals name the **request**, not just the transition (§D5) | `governance.test.ts` → "says what the agent actually tried to do (cancel is not start)" |
| the agent publish/retire/start refusals leave the **whole** definition set untouched (§D5) | `governance.test.ts` → "refuses an agent identity publish, retire and start, without touching the store" (compares the full `listDefinitions` set, not one row) |
| the state machine, the capability table, `mayPerform` and the resolution union (§2, §D5) | `lifecycle.test.ts` (18 cases) |
| **the service enforces the transition actors itself** — an agent may author, never publish/retire/start (§D5, §D7) | `governance.test.ts` → "lets an agent author and save a draft, attributed to the agent", "lets an agent save a human-created draft, while the human still owns publishing", "refuses an agent identity publish, retire and start, without touching the store", "admits a scoped workflow token to start but not to publish" |
| **capability refusal** on the wire; an agent with `workflows:draft` creates/saves but is refused publish/retire/start/other writer routes (§D5, §D7) | `http/governance.test.ts` → "refuses a caller without the capability…", "admits an agent holding workflows:draft to create and save drafts", "refuses an agent identity publish, retire and start", "refuses an agent on every other writer route: resume, cancel, events and token management" |
| **D-019 grant split** — the draft key is agent-holdable and tenant-grantable, admin holds it, `runtime:define` is not; no editor/publisher widening (§D7) | `packages/auth/src/actors.test.ts` → "allows workflow drafting to agents but never runtime:define", "does not mint workflows:draft from a creator without the key"; `permissions.test.ts` → "gives workflow drafting its own tenant-grantable key, separate from runtime:define"; `capabilities.test.ts` → "opens the workflow surface to workflows:draft or runtime:read — not runtime:define alone"; `packages/seeding/src/profiles/platform/admin-registry-seed.test.ts` → the seeded workflow route requires `runtime:read` or `workflows:draft`; `domains/agent/registry-service.test.ts` → "does not mint workflows:draft for a creator who does not hold it"; `packages/client/src/core/workflows/authoring.test.ts` |
| **the workflow read gate** — `runtime:read` opens the list/by-id read, `runtime:define` alone does not (§D5, §D7) | `http/governance.test.ts` → "lets a runtime:read session read definitions but refuses a runtime:define-only session" |
| **`seedKey` stays seeder-only** — a drafter/agent supplying one is refused; a human with `runtime:define` still forwards it (§D7) | `http/governance.test.ts` → "refuses a workflow seedKey unless the caller is a human holding runtime:define" |
| agent-authored drafts are **attributed and audited at the route** (§D6, §D7); the in-process residual is named in §7/L99 | `http/governance.test.ts` → "records agent-authored drafts with the agent and the person it acted for" |
| **client affordances** — draft-only hides Publish/AI, read-only hides publish/copy/AI, runtime:define-only keeps Publish but not editing/AI/copy; history Restore/Copy need draft and Retire needs define (§D7) | `packages/client/src/core/workflows/authoring.test.ts` → the `workflowEditorAffordances`/`workflowListAffordances`/`workflowHistoryAffordances` cases |
| publish and retire are **recorded in the evidence chain** (§D6) | `http/governance.test.ts` → "records a publish and a retire in the evidence chain with the actor and the version", "still answers the state change when the audit sink throws" |
| refusals keep their code through the shared responder (§2) | `http/governance.test.ts` → "keeps a retire refusal's code…", "keeps a publish refusal's code…", "answers a retired-workflow start with 409 and its code" |
| the read API exposes the lifecycle state, the by-id read, and nothing beyond the DTOs (§5) | `http/governance.test.ts` → "reads one version by id…", "publishes the lifecycle state on the definition read, and nothing beyond the DTO" |
| a token can still be minted for a retired name, and its start is refused by the service (§7) | `http/api-token.test.ts` → "mints for a fully retired name, and says what that credential can still do" |
| the SQL adapter's CAS predicate, ordering and document-free listing (needs `DATABASE_URL`) | `store-lifecycle.integration.test.ts` (3 cases, including "moves exactly the states the transition table declares"; **run by the coordinator on live Postgres** — the round-2 result was 2/2 on a suite whose call sites a later rename had broken; this commit fixes them and adds the derived-predicate case, re-run there) |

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
   (§7), which is RFC-004's grammar, not this document's;
7. **an agent-holdable draft capability** — delivered by L99 (2026-12-25) as `workflows:draft`; a future separate
   publish/retire capability is a new reviewed decision, not a widening of this key;
8. the operator client's version list needs a retire affordance → the route, the `archived` status and the `callers`
   answer already exist; this is client work (WALKS row W15);
9. composition wires the evidence sink → the production warning `workflows.definition.audit.missing` disappears; nothing
   in the domain changes.
