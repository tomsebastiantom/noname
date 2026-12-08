# RFC — WORKFLOW-004: the vocabulary surface (v1)

**Status:** **Implemented — P0 (grammar + manifest + publish gate) and all four v1.1 features (`transform`,
`retry`/`catch`, `foreach`, sub-workflows).** Execution is RFC-WORKFLOW-002 / P1. The next phase is P3 (first
consumer).
**Date:** 2026-11-26
**Depends on:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) (the model) ·
[RFC-WORKFLOW-002](RFC-WORKFLOW-002-RUNNER.md) (the runner it feeds)
**Phase:** P0, P2 done in [WORKFLOW-BUILD-SEQUENCE](WORKFLOW-BUILD-SEQUENCE.md)
**Register:** [BUILD-STATUS](../2026-11-26/BUILD-STATUS.md)

---

## 1. Why this RFC is the first line of code

The epic's promise is a **published contract**: anything a tenant can describe either compiles or is rejected at
publish with a message naming the closest supported shape. That promise is only as true as the file that defines the
vocabulary. If the builder, the agent and the runner each learn the steps from somewhere else, the promise is a
slogan.

So P0 ships three things and nothing else:

1. **The grammar** — [`domains/workflows/document.ts`](../../packages/server/src/domains/workflows/document.ts). Zod,
   strict objects, one grammar for everyone.
2. **The manifest** — `GET /api/workflows/capabilities`, **derived** from that grammar
   ([`capabilities.ts`](../../packages/server/src/domains/workflows/capabilities.ts)). The step list is the schema's
   key list; each parameter schema is the validator's own JSON Schema; the summaries live beside the schema.
3. **The gate** — `POST /api/workflows/validate` runs the same function publish will run, and returns every issue
   with a path so a builder can render them inline and an agent can retry.

No tables. No `advance()`. No executor. Those are P1, and a runner built before its contract would have to be
rewritten when the contract moved.

## 2. The document

```json
{
  "name": "cart-recovery",
  "description": "optional, ≤ 500 chars",
  "trigger": { "event": "cart.abandoned" },
  "steps": [
    { "id": "wait1",  "kind": "wait",    "params": { "hours": 1 } },
    { "id": "alive",  "kind": "resolve", "params": { "fact": "cart", "from": "cart", "key": "$.cartId" } },
    { "id": "branch", "kind": "switch", "params": [
        { "when": { "cart.exists": true }, "goto": "email" },
        { "goto": "end" }
    ] },
    { "id": "email",  "kind": "send",    "params": { "trigger": "cart.recovery", "channel": "email" } },
    { "id": "wait2",  "kind": "wait",    "params": { "hours": 24 } },
    { "id": "pay",    "kind": "await",   "params": { "event": "payment.succeeded", "timeout": { "days": 5 } } }
  ]
}
```

| Field | Rule |
|---|---|
| `name` | `^[a-z][a-z0-9-]{1,63}$` |
| `trigger` | **event only** in v1 (`^[a-z][a-z0-9_.-]{1,127}$`). Schedule and manual triggers are in `notYet`. |
| `steps` | 1–100. Ids `^[a-z][a-z0-9_-]{0,63}$`, unique, and **`end` is reserved** as a target, not an id. |
| `next` | optional on a linear step; absent means "the next step in order, else finish". Forbidden on `switch` (it routes through cases) and on `end`. |
| `switch.goto` / `next` | a step id or the literal `end`. An unknown target is rejected with the known-target list. |

### The six steps

| Step | Parameters | Notes |
|---|---|---|
| `send` | `trigger` (required), `channel?` ∈ email/sms/push/inbox, `to?` (dot path into `{ input, facts }`), `userId?`, `variables?`, `locale?` | The comms **gate** applies at execution, not at publish. `to` is what makes a `foreach` send to each item; absent, the recipient comes from `input.to`/`input.email`. A skipped send does not fail the run (COMMS-005 §3). |
| `wait` | exactly one of `seconds`/`minutes`/`hours`/`days` | Max 30 days. Parks a durable run; **rejected on the inline driver**. |
| `await` | `event` (required), `timeout` (duration, required), `onTimeout?` (target), `correlationKey?` (dot path into `{ input, facts }`) | Parks like `wait`. An event completes the step and follows the normal continuation; a deadline goes to `onTimeout` (or the following step), recorded as `timed_out`. **A keyed wait is resolved only by an event carrying the same key** — without it, one event resolves every waiting run in the org. Inline-rejected. |
| `resolve` | `fact` (required), `from` ∈ audience/cart/order/contact, `key?` | Stores one fact. `from` is a closed set: adding a source is a contract change, which is the point of a manifest version. |
| `transform` | `expr` (JSONata, ≤ 2 000 chars) | A **pure** mapping over `{ facts, input }`; the result is stored as a fact under the step id. `$now`/`$millis`/`$random`/`$eval`/`$env` are refused at publish — the audit record replays facts, so a clock or a random source would make a run unreproducible. |
| `switch` | array of `{ when?, goto }`, 1–20 | `when` is **declarative only**: `{ "<fact.path>": value }` (equality), `value[]` (membership), or `{ equals/notEquals/in/exists/gt/gte/lt/lte }`. Every entry must hold. Exactly one default (`when` absent), and it must be last. |
| `foreach` | `over` (dot path into `{ input, facts }`), `as?` (default `item`), `max?` (≤ 100), `steps` (1–10, linear) | Runs the nested sequence once per item, in order, **inside one step**. Nested steps are `send`/`resolve`/`transform` only (no waits, no nesting, no `next`/`catch`); `index` is bound alongside the item. The run fails rather than truncating: over `max`, not a list, or a failing item. Validation refuses a worst case above 200 executions (items × nested steps) — the tick budget in disguise. |
| `end` | `reason?` | Terminates; the run log keeps the reason. |
| `workflow` | `name` (a published workflow), `input?` (static object) | Calls another workflow as a **linked child run**, with the callee's published version pinned at call time. If the callee parks, the **parent parks** on it (no deadline, linked by the child run) and the child's terminal state resumes, fails or cancels the parent — closed 2026-12-07, see §7. On success the parent's fact is `{ runId, status, facts }` under the step id (the child's recorded facts), so a later `send`/`switch` can read it. Refuses self-calls; nesting is capped at depth 5; one child per step. |
| `export` | `dataset` (a reports dataset key), `filters?` (the dataset's declared filters), `format?` (`csv`) | Creates a report export and puts `{ exportId, downloadUrl, rowCount, expiresAt }` in `facts`, so a later `send` can interpolate the link. **Shipped with [RFC-REPORTS-001](RFC-REPORTS-001-EXPORTS-AND-LINKS.md)** (2026-11-26): the runner does not import reports; the service injects the handler, and the idempotency key is `{runId}:{stepId}` so a resumed run reuses the export row. |

### Modifiers (any step)

| Modifier | Shape | Meaning |
|---|---|---|
| `retry` | `{ attempts: 1–5 }` | **Total** attempts including the first. Retries run immediately inside the same tick; durable backoff is deliberately not claimed. |
| `catch` | a target | Where an exhausted step goes instead of failing the run. The error is stored as a fact under the step id, and a `step_failed` event names the attempts. |

### Changes from the RFC-001 example, stated rather than implied

- **`switch.then` is `switch.goto`.** A `then` property makes every object literal that builds a switch case a
  thenable, and the repo's lint gate rejects it (`noThenProperty`). `goto` says the same thing without the footgun;
  operator-authored JSON is unaffected, but our own tests, tools and any TS caller build literals. The RFC-001 example
  keeps `then` as history; this RFC is the contract.
- **`resolve` is one fact per step**, not a map. `{ "cart": { "id": "…", "exists": true } }` becomes
  `{ "fact": "cart", "from": "cart", "key": "$.cartId" }`. One fact per step keeps the run timeline readable
  (`step "alive" produced fact "cart"`) and makes `from` a closed, checkable enum. A definition that wants two facts
  has two steps — which is also what an operator wants to see.
- **`call` is not in v1.** RFC-001 §11 recommends it as the escape hatch and RFC-002 lists it in the algorithm, but
  COMMS-005 §7 forbids arbitrary HTTP in v1. The contradiction is real; the manifest resolves it by refusing `call`
  and recording the disagreement in `notYet`, rather than shipping a step with an unclear trust story.
- **`expr` is rejected, not silently treated as a fact.** `expr` matches the fact-path pattern, so without an
  explicit check `{ "expr": "facts.total > 100" }` would be read as "the fact named expr equals this string" and
  never match — a silent no-op, the exact failure class the epic exists to prevent. It is now `feature_not_yet` with a
  pointer to the manifest.

## 3. The manifest

`GET /api/workflows/capabilities` (authenticated; no tenant data read) returns:

```jsonc
{
  "version": "1",
  "drivers": [
    { "id": "durable", "summary": "…", "forbids": [] },
    { "id": "inline",  "summary": "…", "forbids": ["wait", "await"] }
  ],
  "steps": [
    { "type": "send", "summary": "…", "blocking": false, "parameters": { /* JSON Schema */ } }
    // … seven more
  ],
  "modifiers": [
    { "name": "retry", "summary": "…", "parameters": { /* attempts: 1–5 */ } },
    { "name": "catch", "summary": "…", "parameters": { "type": "string" } }
  ],
  "limits": { "maxSteps": 100, "maxWaitDays": 30, "maxSwitchCases": 20, … },
  "notYet": [
    { "feature": "task", "reason": "RFC-007 sandbox …", "unlock": "the RFC-007 trigger" }
    // expr, sub-workflow, fork, call, schedule-trigger, manual-trigger
  ]
}
```

**Derived, not transcribed.** `steps` is generated by mapping the discriminated union's variants (`WORKFLOW_STEP_VARIANTS`) through their owema`,
and `modifiers.retry` from the same schema the validator uses. The drift tests assert the manifest's step list equals
the schema's list, that every step's `parameters` is generated JSON Schema, and that **every manifest step has an
executor and every executor is published** (the executor registry's keys are compared to the same type list).

## 4. Validation, and what "rejected at publish" means

`POST /api/workflows/validate` with `{ document, driver? }` returns **200** with a verdict:
`{ valid, issues, document }`. It is a **query** — the builder asks on every edit and an agent retries on the list.
The publish route (P1, with the definitions table) returns **422** with the same issues for a definition it refuses
to store.

Every issue has `{ code, path, message, closest? }`:

| Code | When |
|---|---|
| `unknown_step_type` | a step verb is not one of the six; **`closest`** names the likely one (`sned` → `send`) |
| `unknown_parameter` | a strict object saw a key it does not declare; names the allowed set and, when one is close, "did you mean" |
| `missing_parameter` | a required key is absent |
| `invalid_value` | wrong type/format, two verbs on one step, `next` on a switch/end, a duration with two units |
| `duplicate_step_id` / `reserved_step_id` | ids must be unique and `end` is reserved |
| `unknown_target` | `next`/`goto` points at nothing; lists known targets |
| `switch_default_not_last` / `multiple_switch_defaults` | the fallback must be single and last |
| `limit_exceeded` | > 100 steps, a duration beyond 30 days, > 20 cases or condition entries |
| `feature_not_yet` | a v1.1 feature used now (`expr`), with the manifest entry to read |
| `inline_driver_cannot_block` | `wait`/`await` under the inline driver (RFC-002 acceptance 7) |

**Why strict objects.** A typo like `chanel` is a rejected draft, not a parameter the runner ignores. Zod's
`strictObject` plus the error mapper is what turns that into "did you mean `channel`" instead of a send that silently
routes to the default channel.

## 5. Decisions

| # | Decision | Why |
|---|---|---|
| D1 | The grammar is zod, in one file, and everything derives from it | one source or the epic's promise is false |
| D2 | Strict objects everywhere; unknown key = reject | silent ignoring is the Logic Apps failure |
| D3 | `resolve` is one fact per step with a closed `from` enum | readable timeline; adding a source is a versioned contract change |
| D4 | Conditions are declarative only in v1; `expr` is refused | a half-evaluated expression is worse than a rejection |
| D5 | Validation returns 200 + verdict (query); publish returns 422 | builder/agent loop vs. a refusal to store |
| D6 | Both P0 endpoints require an authenticated caller; stored drafts, publishing and runs require `machines:define` (`machines:read` for reads) | no tenant data is touched by capabilities/validate, so an agent can draft-and-validate there. A *stored* draft is a definition write and uses the definition permission; agent-authored proposals (draft → human publish) are RFC-005's path, and `AGENT_ALLOWED_PERMISSIONS` deliberately excludes `machines:define` today |
| D7 | `end` is a reserved target **and** an explicit step | `goto: "end"` works without a ceremony step; the explicit step carries a reason |
| D8 | `call` is refused in v1 and the RFC-001/COMMS-005 contradiction is written down | shipping a step with an unresolved trust story is worse than a missing escape hatch |
| D9 | `switch` routes with `goto`, not `then` | `then` makes literals thenable; the lint gate proved it on the first commit |
| D10 | `await` carries `onTimeout` as a target, added in P1b | "the timeout is itself a branch" (001 §4) needs somewhere to branch *to*; a duration alone could only fall through, which is not a branch. Additive and optional, so no existing definition changes |
| D11 | `retry.attempts` is a **total** count, and retries run inside the tick | "attempts: 3" reading as "three retries" is how a definition surprises its author. A synchronous retry needs no run-state change; durable backoff would need a per-step attempt column and is not claimed |
| D12 | `catch` stores the error as a fact and routes, rather than failing the run | the next step usually wants to tell someone; a fact plus a `step_failed` event is the audit answer, and "no catch = fail" keeps the default honest |
| D13 | Transform expressions are JSONata with a determinism denylist (`$now`, `$millis`, `$random`, `$eval`, `$env`) | the audit contract is "replay from recorded facts"; a clock or random source breaks it, and `$eval` is refused rather than sandboxed |
| D14 | `await` takes an optional **`correlationKey`**, resolved from `{ input, facts }` at park time | the scaling analysis found that event-name matching resolves every waiting run in the org from one event. A keyed wait is resolved only by a keyed event with the same value; an unkeyed event never resolves a keyed wait. If the key resolves to nothing the run **fails** rather than parking with a null key — a null key would fan out |
| D15 | `send` takes an optional **`to`** dot path | a loop over people is the first real use of `foreach`, and the recipient is per item. A path (not an expression) keeps the send free of the expression language; absent, the old `input.to` rule applies |
| D16 | `foreach` is **one step, non-blocking, bounded**; waits inside are refused at publish | a wait inside a loop needs a per-item cursor on the run (which item, which iteration), which is a run-state design. Refusing at publish is honest; a run that silently executed the first item and parked would be the LogicApps failure the epic exists to prevent. The 200-execution ceiling keeps one foreach from becoming an unbounded tick. **Superseded 2026-12-05 for `wait`** (L4): with the per-item cursor a nested `wait` parks and resumes per item; a nested `await` is still refused. See §7 |
| D17 | A sub-workflow is a **linked child run with the callee's version pinned at call time**; a callee that parks is refused, and depth is capped at 5 | pinning is what keeps a parent's audit trail stable across a callee publish. The blocking case is refused rather than half-built: a parent that must wait on a child needs a parent-resume-on-child-finish mechanism, which is the next design. Depth and self-call checks are the two ways a composition turns into an unbounded recursion. **Superseded 2026-12-07 for the parking case** (L23): the parent parks on the linked child with no deadline and the child's terminal state settles it; pinning, self-call and depth stand. See §7 |
| D18 | `export` is a **seam step, not a reports import**, and its facts are the contract (`exportId`, `downloadUrl`, `rowCount`, `expiresAt`) | the runner must not depend on a domain that depends on data; the service injects the handler exactly as it does for `notify` and sub-workflows, and the handler is where the export row is created and the link minted. The facts are what a `send` template interpolates, so their names are the contract a template author sees. Idempotency is `{runId}:{stepId}` so a resumed run reuses the file |

## 6. Acceptance and evidence

| Test | Covers |
|---|---|
| `workflows/document.test.ts` (21) | cart-recovery accepted (now incl. `transform`, a bounded `foreach` and a sub-workflow call); minimal doc; unknown step with `closest`; misspelled parameter with allowed list; duplicate/reserved ids; unknown target; switch default ordering; inline rejects wait/await while durable accepts; duration units and max; `expr` refused; step cap; two verbs on one step; `next` misuse; `await.onTimeout` accepted and dangling rejected; **pure transform accepted, `$now()` and an unparsable expression rejected**; retry bounds and a dangling `catch`; **foreach accepted, a nested wait rejected, duplicate nested ids and a 300-execution worst case rejected**; **sub-workflow accepted and a self-call rejected**; **`export` accepted, an unknown format and a malformed dataset key rejected** |
| `workflows/capabilities.test.ts` (11) | manifest lists exactly the schema's **ten** types (drift); **every manifest step has an executor and every executor is published**; JSON Schema generated per step; empty params rejected except `end`; only wait/await blocking; inline forbids exactly those; limits echoed; modifiers published with generated schema; `notYet` no longer names any shipped v1.1 feature; stable across calls |
| `workflows/runner.test.ts` (30) | transform evaluates and branches; a throwing transform fails; retry re-attempts with the same key; exhausted retry routes to `catch` with the error fact; `catch: "end"` terminates; **foreach binds each item, sends to `facts.item.email`, keeps per-item idempotency keys distinct, and fails on a non-list or over `max`**; **sub-workflow records the child result, parks on a callee that has not finished (settle mode on resume, no deadline), and fails/cancels with the child's outcome**; send/resolve/switch/await/event/timeout/budget cases; **`export` records its facts keyed by run+step and fails honestly when unconfigured** |
| `workflows/service.test.ts` (13) | draft validation, versioning and pinning; inline rejection; keyed event isolation; one-winner claim; lease reclaim; **a published callee runs as a linked child with its version pinned, a waiting callee parks the parent, and a missing callee fails it**; cancel semantics |
| `workflows/subworkflow-park.test.ts` (22) | **the parking sub-workflow (RFC-004 §7, closed 2026-12-07):** parent parks on the child with an explicit link and no deadline; an event on the child continues the parent exactly once; a failed child fails the parent with its reason; cancelled propagates both ways **through a two-level chain**; crash between the child's terminal write and the parent advance settles once through two concurrent sweeps; a child whose first tick died after the claim is recovered (no "already has a running child" dead end); an unleased `running` row is reclaimed; reclaim restarts an `await` timeout (the documented cost); a manual resume while the child is live is refused, and settles inline once the child is terminal; self-call and depth 5 still refused; inline still refuses wait/await and a parking callee; a retried call starts a fresh child; a purged child fails the parent, a corrupt link fails **without** a second child, an absent-at-step link is not recovered, a foreign link fails; the backlog counts a parked parent without calling it due |
| `workflows/store.integration.test.ts` (7) | **DB-only (skips without `DATABASE_URL`):** the parked-parent recovery query on real Postgres — terminal child returned, missing child returned, live child not returned, absent-at-step link not returned, unreadable link returned so the executor fails it, expired lease reclaimed as due, unleased `running` row reclaimed |
| `workflows/api.test.ts` (17) | anonymous 401; manifest (incl. all ten types); valid verdict; unknown step with `closest`; driver honoured; malformed request; definitions/runs/events authorization and status mapping; the backlog projection |
| `workflows/store.test.ts` (3) | per-tenant claim cap; retention purge leaves live runs alone |

## 7. What v1.1 leaves out, and why

All four v1.1 features shipped: `transform`, `retry`/`catch`, `foreach`, sub-workflows. The executor↔manifest drift test
that P0 deferred is closed (P1b).

Two deliberate gaps were created **by** these features, and they are the honest cost of shipping the non-blocking
forms:

- **A `foreach` cannot contain a wait.** The loop runs inside one tick; a per-item cursor on the run is the missing
  piece, and it is the same piece a blocking `await` inside a loop would need.
- **A sub-workflow cannot park.** A parent that must wait on a child needs "resume the parent when the child finishes",
  which is a parent-link query on the child's terminal transition. The child link exists (`parent_run_id`,
  `parent_step_id`), so this is a follow-up on the same data model, not a redesign.

**2026-12-05 — first gap closed (L4).** The per-item cursor exists: `runner.ts` parks the loop with
`{ index, next, total, fingerprint, results, iterationFacts, collected }` in the run's `facts` (`__foreachCursor`), and a
resume re-enters the loop at the same item and nested step after checking the list's length and canonical fingerprint
(a rebuilt list fails rather than resuming into the wrong item), so an interrupted loop produces the same facts. `wait` is
in the nestable tier; the **inline** driver still refuses it at publish, with the nested path. `await` inside a loop is
still refused (a correlation key *and* per-item await identity on the run row; not a cursor). The parking sub-workflow
remains open for the reason above and is recorded as `subworkflow-park`: park representation + parent-resume on the child's
terminal transition + a lease-safe claim. Design and evidence:
[L4-A4-FOREACH-WAIT](../2026-12-05/L4-A4-FOREACH-WAIT.md).

**2026-12-07 — second gap closed (L23, `subworkflow-park`).** A `workflow` step whose callee parks now parks the
**parent**, with an explicit link to the child run and **no deadline to poll**: the parent is `waiting` with
`next_step_at = null`, the child is named in `facts.__subWorkflow[stepId]` (the mirror of the child's
`parent_run_id`/`parent_step_id`) and on the `parked` event. The child is the unit that parks — a durable parent's child
runs durably and is resumed by the existing sweep/event machinery — and its terminal state drives the parent through the
same claim CAS every other advance uses: `done` → the normal continuation, `failed` → the parent fails with the child's
reason, `cancelled` → the parent is cancelled (and cancelling a parent cancels the child it is parked on). A retried
`workflow` step still starts a fresh child; a settled link is never replayed, so there is one child per step. The crash
window between the child's terminal write and the parent's advance is covered by a bounded recovery query in `resumeDue`
(which also fails a parent whose child was purged) plus `reclaimExpiredLeases` making a reclaimed run due again; every
entry point claims before it advances, so a crash inside a first tick leaves a leased row recovery can take rather than an
unleased one nothing can see. No migration was needed. Inline parents still refuse a parking callee at call time, where the callee is known. Design and
evidence: [L23-A4-SUBWORKFLOW-PARK](../2026-12-07/L23-A4-SUBWORKFLOW-PARK.md).

`call`, `fork`, schedule/manual triggers, and `switch.expr` stay in `notYet` with their reasons.

---

## Appendix — files

```
domains/workflows/
  document.ts       # grammar, limits, validation, issue mapping, closest-name suggestions
  capabilities.ts   # the derived manifest + notYet (the reasons live here)
  api.ts            # GET /capabilities, POST /validate
  index.ts          # createWorkflowsDomain
  *.test.ts         # 36 files / 180 cases (7 DB-only ones skip without DATABASE_URL)
bootstrap.ts        # mounts /api/workflows (additive; P1 keeps the path)
```
