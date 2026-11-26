# RFC — WORKFLOW-004: the vocabulary surface (v1)

**Status:** **Implemented — P0 only** (grammar + manifest + publish gate). Execution is RFC-WORKFLOW-002 / P1.
**Date:** 2026-11-26
**Depends on:** [RFC-WORKFLOW-001](RFC-WORKFLOW-001-EXECUTION-MODEL.md) (the model) ·
[RFC-WORKFLOW-002](RFC-WORKFLOW-002-RUNNER.md) (the runner it feeds)
**Phase:** P0 of [WORKFLOW-BUILD-SEQUENCE](WORKFLOW-BUILD-SEQUENCE.md)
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
    { "id": "wait1",  "wait":    { "hours": 1 } },
    { "id": "alive",  "resolve": { "fact": "cart", "from": "cart", "key": "$.cartId" } },
    { "id": "branch", "switch":  [
        { "when": { "cart.exists": true }, "goto": "email" },
        { "goto": "end" }
    ]},
    { "id": "email",  "send":    { "trigger": "cart.recovery", "channel": "email" } },
    { "id": "wait2",  "wait":    { "hours": 24 } },
    { "id": "pay",    "await":   { "event": "payment.succeeded", "timeout": { "days": 5 } } }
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
| `send` | `trigger` (required), `channel?` ∈ email/sms/push/inbox, `userId?`, `variables?`, `locale?` | The comms **gate** applies at execution, not at publish. A skipped send does not fail the run (COMMS-005 §3). |
| `wait` | exactly one of `seconds`/`minutes`/`hours`/`days` | Max 30 days. Parks a durable run; **rejected on the inline driver**. |
| `await` | `event` (required), `timeout` (duration, required), `onTimeout?` (target) | Parks like `wait`. An event completes the step and follows the normal continuation; a deadline goes to `onTimeout` (or the following step), recorded as `timed_out`. Inline-rejected. |
| `resolve` | `fact` (required), `from` ∈ audience/cart/order/contact, `key?` | Stores one fact. `from` is a closed set: adding a source is a contract change, which is the point of a manifest version. |
| `switch` | array of `{ when?, goto }`, 1–20 | `when` is **declarative only**: `{ "<fact.path>": value }` (equality), `value[]` (membership), or `{ equals/notEquals/in/exists/gt/gte/lt/lte }`. Every entry must hold. Exactly one default (`when` absent), and it must be last. |
| `end` | `reason?` | Terminates; the run log keeps the reason. |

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
    // … five more
  ],
  "limits": { "maxSteps": 100, "maxWaitDays": 30, "maxSwitchCases": 20, … },
  "notYet": [
    { "feature": "task", "reason": "RFC-007 sandbox …", "unlock": "the RFC-007 trigger" }
    // expr, transform, foreach, retry, sub-workflow, fork, call, schedule-trigger, manual-trigger
  ]
}
```

**Derived, not transcribed.** `steps` is generated by mapping `WORKFLOW_STEP_TYPES` through `stepParametersSchema`,
which is what the validator itself uses. The drift test asserts the manifest's list equals the schema's list and that
every step's `parameters` is generated JSON Schema.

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

## 6. Acceptance and evidence

| Test | Covers |
|---|---|
| `workflows/document.test.ts` (15) | cart-recovery accepted; minimal doc; unknown step with `closest`; misspelled parameter with allowed list; duplicate/reserved ids; unknown target; switch default ordering; inline rejects wait/await while durable accepts; duration units and max; `expr` refused; step cap; two verbs on one step; `next` misuse |
| `workflows/capabilities.test.ts` (8) | manifest lists exactly the schema's six types (drift); JSON Schema generated per step; empty params rejected except `end`; only wait/await blocking; inline forbids exactly those; limits echoed; `notYet` complete with reasons; stable across calls |
| `workflows/api.test.ts` (6) | anonymous 401 on both; manifest served; valid verdict; unknown step rejected with `closest` on the publish path; driver honoured; malformed request 400 |

## 7. What P0 does not include — the gate's second half

WORKFLOW-BUILD-SEQUENCE P0 also asks for "the manifest/executor drift test". **That half is not done, deliberately**:
there are no executors until P1, and a test asserting an empty registry matches the manifest is theatre. P0 ships the
*schema↔manifest* drift test; **P1 must add the executor↔manifest test in the same PR as the first executor**, and the
P0 row in [BUILD-STATUS](../2026-11-26/BUILD-STATUS.md) records the deviation rather than hiding it.

Also not in P0: definitions storage, drafts/publish, run history, the builder UI, and any execution. Those are P1–P4,
in that order.

---

## Appendix — files

```
domains/workflows/
  document.ts       # grammar, limits, validation, issue mapping, closest-name suggestions
  capabilities.ts   # the derived manifest + notYet (the reasons live here)
  api.ts            # GET /capabilities, POST /validate
  index.ts          # createWorkflowsDomain
  *.test.ts         # 29 tests
bootstrap.ts        # mounts /api/workflows (additive; P1 keeps the path)
```
