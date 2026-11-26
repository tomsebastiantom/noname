# RFC — WORKFLOW-001: the execution model for long-running processes

**Status:** **Proposed — decisions in §7**
**Date:** 2026-11-25
**Consumers:** [RFC-COMMS-005](RFC-COMMS-005-WORKFLOWS.md) (first), commerce automation, 006 agent comms
**Supersedes:** the statechart model proposed in the first draft of RFC-COMMS-005

---

## 1. The decision

The platform runs **tenant-authored processes**, not developer-deployed code. Therefore:

> **One model: a workflow document of steps. Two execution drivers: inline and durable.**
> XState is retained as a *legacy execution class* for commerce's synchronous rules, with a translator
> and a deletion criterion — not as a second architecture.

The model is deliberately close to AWS Step Functions / Logic Apps / the Open Workflow DSL, because
those are the engines built for exactly this shape: JSON authored by someone who is not deploying code.

## 1.1 What "replace" means — and who writes what

There is no middle ground in the *model*: one engine, declarative steps, our runner. The only phasing is
migration, and that is not a second architecture.

| Who | Writes | Counts as |
|---|---|---|
| **Platform engineers** | the runner, the **step executors** (`send`, `resolve`, `call`, `switch`, `wait`, `await`) | code — a small, fixed set |
| **Operators / tenants** | workflow **definitions** (step list), through a builder or JSON | data |
| **Agents** | workflow **definitions** as a draft, validated at publish | data |
| **Integrations** | Nango credentials and syncs | configuration |

The dividing line is the **step type**, and it is deliberate:

- a **new step type** = engineering (a schema + an executor + tests). Six today; maybe a dozen ever.
- a **new workflow** = operator work, no deploy, no code review.

That is why "JSON, not code" is not a slogan: it is the reason a tenant can ship an automation on a
Tuesday without a release, and the reason an agent's output can be reviewed by the person accountable
for it.

### Why not FaaS (Lambda-style functions) instead

Serverless functions are the right tool for *our* step executors — and the wrong tool for tenant
workflows:

| | FaaS-first | Declarative runner |
|---|---|---|
| Tenant isolation | per-tenant code, IAM, cold starts | one runner, permission-scoped |
| What a tenant must know | a language + a deploy pipeline | a step list |
| Audit | code diff per tenant | run record per instance |
| Secrets | per-function | one credential store (Nango) |
| Failure surface | arbitrary code we must sandbox | schema-validated steps |

FaaS would move the tenant's logic back into code — exactly the property we chose this model to avoid.
We may still *run* a step executor on a serverless worker; that is an implementation detail behind the
same port.

## 2. Why not XState as the engine

XState is a statechart library for systems whose states are the system's own. Two of our needs are
outside that model, and they are structural, not fixable:

| Need | XState | Evidence |
|---|---|---|
| Branch on data that must be fetched (an audience) | guards "should be pure, synchronous functions" | [Stately guards](https://stately.ai/docs/xstate/v5/guards) |
| Wait days, then resume after a restart | `after` timers live in the actor, cancelled on state exit, lost on rehydration | [Stately `after`](https://stately.ai/docs/xstate/v5/delayed-transitions), [xstate#1334](https://github.com/statelyai/xstate/issues/1334) |

The first draft of RFC-COMMS-005 treated both as *gaps to engineer around* (an enricher for facts, a
`kind` on the scheduler for waits). That is a signal the model is wrong: every engine that does
workflows has `wait` and `switch` as **definition primitives**.

## 3. The three durability models, and why B

| Model | How durability works | Examples | Verdict |
|---|---|---|---|
| **A. Replay-based orchestrator** | code in a deterministic loop; timers and step results are stored messages; crash replays history | Temporal, Azure Durable Functions, Restate | **No** — requires deploying code. Tenants author data; we will not run their code |
| **B. Definition + engine** | definition is data; the engine owns the run record, timers, history | Step Functions, Logic Apps, Camunda, Serverless Workflow | **Yes** |
| **C. Library + our rows** | statechart in-process plus bolted-on timers and fact resolution | XState + our scheduler | works, but every primitive is a gap |

B is also what the rest of the platform already does: **tenants author data, the platform executes it
under their permissions** (layouts, content, audiences). XState is the one library-model row.

## 4. The vocabulary

```json
{
  "name": "cart-recovery",
  "trigger": { "event": "cart.abandoned" },
  "steps": [
    { "id": "wait1",   "wait":  { "hours": 1 } },
    { "id": "alive",   "resolve": { "cart": { "id": "$.cartId", "exists": true } } },
    { "id": "branch",  "switch": [
        { "when": { "cart.exists": true }, "then": "email" },
        { "then": "end" }
    ]},
    { "id": "email",   "send": { "trigger": "cart.recovery", "channel": "email" } },
    { "id": "wait2",   "wait":  { "hours": 24 } },
    { "id": "pay",     "await": { "event": "payment.succeeded", "timeout": { "days": 5 } } }
  ]
}
```

| Step | Meaning |
|---|---|
| `send` | perform a comms send (the comms layer owns what that means) |
| `wait` | time passes; nothing may arrive |
| `await` | time passes **and** an external event may arrive first; `timeout` decides what happens if not |
| `resolve` | fetch a fact into `facts` (audience membership, cart exists, order status) |
| `switch` | pure branch over `facts` — no I/O, no callbacks |
| `end` | terminate the run |

`wait` vs `await` is the distinction every durable engine draws (`Wait` state vs callback; timer vs
message-catch event), and it is not cosmetic: a cart payment is an await, a recovery mail is a wait.

## 5. Two drivers, one model

| Driver | Behaviour | Used by |
|---|---|---|
| **inline** | advance synchronously until a blocking step (`wait`, `await`, external event); return the final state in the same request | cart add/apply-discount, checkout validation |
| **durable** | advance one step, persist the run row, park on `next_step_at`; a worker resumes | recovery mail, reservation expiry, payment awaits, comms workflows |

Same steps, same validation, same audit; the second driver is a loop around the first. This mirrors
Step Functions Standard vs Express. The inline driver is a **phase-1 requirement**, not an
optimisation — it is what makes the single model true for the cart.

## 6. Migration, and how the split closes

1. Build the runner with inline mode first-class.
2. Ship a mechanical translator `machine definition → workflow document` (states → steps, guards →
   `switch`, `initial` → first step).
3. **No new timed behaviour may be added to `domains/machines`.** Abandoned-cart recovery, reservation
   expiry and payment awaits are runner features. This is what stops the debt growing while the runner
   matures.
4. Delete `domains/machines` when commerce's synchronous rules run on the inline driver and the load
   harness shows no regression.

**Exception, stated up front:** if inline mode cannot hold checkout latency (a row write per
transition at peak), commerce keeps its in-process path and the position becomes "one definition
language, two storage engines" — documented, not discovered.

## 7. Open decisions

1. **Schema:** ours now, with a one-way exporter to the Open Workflow DSL (recommended) — or the DSL
   subset immediately.
2. **Run retention:** how long a finished run is kept for audit (recommend 90 days, and a compacted
   timeline after 30).
3. **Who publishes a definition** in a tenant: `MACHINES_DEFINE`-equivalent permission only, never an
   agent's own grant.
4. **Step budget:** max steps and max wait per run (recommend 100 steps, 30 days), so a bad definition
   cannot park 100k runs forever.

## 8. Observability is part of the model

A run must answer, without querying anything else:

- which step it is on, and since when;
- the `facts` it acted on (segments, cart existence, payment result);
- why it took a branch (`switch` result);
- why a `send` was skipped (the comms gate's reason, if the consumer is comms);
- every `wait`/`await` with its deadline.

A workflow system that cannot explain a missed message will not be trusted with anything that matters.

## 9. Why not Temporal (and what the middle ground is)

**Temporal is code-first.** A workflow is a deterministic function; activities are functions; the server
persists history and timers. That is excellent when *developers* write and deploy workflows. It answers
a different question than ours: "how does my team's code survive a crash", not "how does a tenant's
authored process run safely".

| | Temporal / Inngest / Trigger.dev | Us |
|---|---|---|
| Unit of authoring | code | JSON definition |
| Who deploys | developer, CI | nobody — it is data |
| Review by an operator | not possible | diff of steps |
| Agent output | arbitrary code (needs sandboxing) | bounded, validated JSON |
| Tenant isolation | per-namespace workers, or run their code | one runner, tenant-scoped by permission |
| Ops cost | cluster + SDK versioning | Postgres rows + a worker |

So the answer to "does it take things from JSON to code": **yes, that is exactly what it does**, and
that is the direction we must not go.

### The middle ground, which is where we already are

The split that works is **data for the plan, code for the steps** — the Step Functions / Logic Apps
shape:

- **Plan** = typed JSON, authored by a tenant or an agent, validated and diffed.
- **Steps** = platform code we own (`send` → `notify`, `resolve` → audiences, `call` → Nango).
- Adding a capability means adding a step *type* to the schema, not teaching an agent a language.

Keep the door open cheaply: the runner sits behind a `WorkflowDriver` port (advance, park, resume). A
Temporal-backed driver could be added later without changing a single definition — but only if a real
constraint appears (see §10). Paying for a cluster today buys nothing we lack.

### Why typed JSON is the AI advantage

The agent story is not "the model writes code". It is:

1. **Bounded vocabulary.** Six step types with schemas. An invalid plan is *rejected at publish*, not
   discovered in production.
2. **Reviewable by the person accountable.** A diff of `wait 2 days → send sms` is reviewable by an
   operator; a TypeScript diff is not.
3. **Deterministic execution.** The same plan and facts produce the same path, so an agent's proposal
   can be replayed in a test tenant before it sends anything.
4. **Composability with the rest of the platform.** A plan references audiences and templates by key —
   the same keys the operator sees everywhere else.

That is the strongest argument against Temporal for this layer: it would trade all four for execution
guarantees we can build on infrastructure we already operate.

## 10. When we would revisit

Reopen this decision if any of these becomes true:

- runs grow past ~10 k concurrent parked instances, where a Postgres scanner stops being the right
  timer store;
- timers must be accurate to seconds rather than the scanner's minute;
- cross-region execution with data residency per tenant;
- compensating transactions (sagas) become a product requirement, where Temporal's ergonomics beat a
  hand-rolled `switch` + undo steps.

Until then the constraint is not "we lack durability" — it is "we have not shipped the runner".

## 11. Two authoring surfaces: JSON now, code as an external action

The product question is "should a tenant be able to bring code, the way FaaS allows?" The answer is
**yes to the capability, no to hosting it** — and the reason is not ideology, it is what each surface
buys.

### Why agents are faster in JSON (this part is true)

| | JSON definition | Code (FaaS / SDK) |
|---|---|---|
| Generation | constrained to 6 step types; a bad plan **fails validation** | any syntax; a bad plan **fails at runtime** |
| Feedback loop | validate endpoint → fix → validate, seconds | install deps, compile, mock, run, read a stack trace |
| Verification | deterministic replay against a test tenant | unit tests the agent must also write |
| Review | a diff of steps an operator can approve | a code review by a developer |
| Failure blast radius | a rejected draft | arbitrary code with credentials |

So yes: for this domain, an agent produces a correct workflow **faster in JSON than in code**, and the
result is reviewable by the person accountable rather than only by an engineer. That is the strongest
argument for making JSON the *native* authoring surface — not a limitation to apologise for.

### But flexibility has to exist somewhere

Real tenants will hit a case the vocabulary lacks (a pricing lookup, a warehouse call, a bespoke
approval). The question is only **who runs that code**. Three options:

| Option | Who runs it | Verdict |
|---|---|---|
| **A. `call` step → tenant's own HTTPS endpoint** (signed request, retries, timeout) | the tenant, on their infrastructure | **recommended v1 escape hatch** |
| **B. `call` step → Nango action** (their credential store, hosted actions) | Nango | **recommended**, zero new trust surface |
| C. Host tenant code in our workers (FaaS inside the platform) | **we do** | later, only with a sandbox and a business reason |

A and B give unlimited reach without us becoming a code host: we send a signed HTTP request and read a
typed response. The workflow stays data; the arbitrary part stays outside.

### What hosting tenant code would cost (so the decision is informed)

If C is ever wanted, it is a different product: per-tenant sandboxes (e.g. Workers-for-Platforms
style), egress control, secret scoping, CPU/memory limits, cold-start budget, version pinning,
per-execution billing, and an incident story where *their* code hangs our worker. Every one of those is
a platform team, not a feature. It also breaks the audit promise: "what did this workflow do" becomes
"read their code".

**Decision:** JSON is the native surface; `call` to Nango or the tenant's endpoint is the escape hatch;
hosting tenant code is explicitly out of scope until a customer with that requirement pays for the
sandbox story. That story is now priced — the sandbox choice (one host, workerd; one unit in v1, JS in
an isolate; compute named but not a value, bought not built) is
[RFC-WORKFLOW-007](RFC-WORKFLOW-007-TENANT-CODE-SANDBOX.md), and it does not schedule the feature.

### 11.1 Worked examples

**Built-in step — no code anywhere.** "After an order, wait 2 days and ask for a review":

```json
{ "steps": [
  { "id": "wait", "wait": { "days": 2 } },
  { "id": "ask",  "send": { "trigger": "review.request", "channel": "email" } }
]}
```

**Custom logic — an external action.** "Only ask if the customer is VIP in *our* CRM":

```json
{ "id": "vip", "call": {
    "endpoint": "https://acme.example/api/vip",
    "method": "POST",
    "body": { "email": "$.email" },
    "expect": { "vip": "boolean" },
    "timeout": { "seconds": 10 }
}}
```

```ts
// acme.example/api/vip — runs on the TENANT's infrastructure (Lambda, Vercel, anything)
export default async (req) => {
  const customer = await db.customer.findByEmail(req.body.email);
  return { vip: customer.tier === "gold" };
};
```

We send a signed request; they answer `{"vip": true}`; the workflow branches. Their code never enters
our runtime.

**What is refused — hosting their function.** Uploading `vipWorkflow(ctx, env)` into our workers would
mean their code runs with our environment, our on-call answers for it, and "what did this workflow do"
becomes "read their code".

| | `call` step (allowed) | hosted function (refused) |
|---|---|---|
| Who runs the code | tenant | **us** |
| Who debugs it | tenant | us, at 3am |
| Secrets | tenant's / Nango's | **our worker's env** |
| Isolation | one HTTP boundary | a sandbox per tenant |
| Audit | request + typed response in the run | unbounded |

**Guardrails the `call` step cannot ship without:** an endpoint allowlist with private-IP/metadata
blocking (otherwise it is an SSRF gadget into our network), response size limits, a timeout, and
idempotency keys so a retried call is safe on their side.

**Accountability split:** the agent proposes the plan (validated JSON), the tenant's developer owns the
endpoint (their code, their on-call), we own the runner, retries, signing and the audit trail.

## 12. Expressions: small evaluations that are not code

Most "custom logic" is not a program — it is a comparison or a format. Forcing an HTTP call for
`orderTotal > 100` would be absurd; allowing arbitrary JavaScript would reopen the problem §11 closed.

**Decision: `switch.when` accepts either a declarative condition or a small expression.**

```json
{ "switch": [
    { "when": { "audience": "repeat-buyers" },              "then": "sms" },
    { "when": { "expr": "facts.orderTotal > 100 and facts.country = 'US'" }, "then": "call" },
    { "then": "end" }
]}
```

The declarative form covers the 90% case and needs no language. The expression form covers the rest.

**Why JSONata** ([MIT](https://github.com/jsonata-js/jsonata)): it is a pure expression language for
JSON (no I/O, total, no loops over side effects), it is what AWS Step Functions adopted as its
`QueryLanguage: JSONata` ([ASL](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html)),
and it runs in our runtime without an interpreter we must secure.

| Engine | Expression language | Notes |
|---|---|---|
| AWS Step Functions | **JSONata** (plus legacy intrinsic functions `States.Format`, `States.ArrayContains`) | strongest precedent |
| Camunda 8 | **FEEL** | a DMN standard, heavier than we need |
| Open Workflow DSL / Serverless Workflow | **jq-like** (`when: .orderType == "electronic"`) | concise, but jq is a tool, not a library we would embed |
| n8n | `{{ }}` expressions plus a Code node | code node is the thing we are avoiding |
| Windmill | full scripts (Python/Bash) | a code platform, different category |

**Rules for expressions** — the audit story depends on them:

1. **Pure and total:** no network, no database, no clock, no random. Input is `facts` and the run's
   `input`; output is a value.
2. **Validated at publish:** a malformed expression is a rejected draft, not a runtime surprise.
3. **Recorded cheaply:** the expression text lives in the definition; the evaluated inputs and result
   live in the run. That is the whole audit record — **nothing extra to record, and nothing to
   execute later**: an expression is re-evaluated from recorded inputs, never re-run against live data.

That last point answers the "no need to record the eval" question directly: we record the *inputs and
result*, not a function body, because the expression is deterministic — replay is a pure function of
what we already stored.

## 13. Why a builder UI, and what it must not change

The target author is an **operator**, not a developer. JSON is the storage format, not the interface.
Without a UI:

- the only people who can ship an automation are ones who can write JSON and validate it mentally;
- every support question becomes "send me your definition";
- the audience picker, template preview and recipient estimate all live outside the product.

**What the UI adds:** a step palette (send / wait / await / resolve / switch), inline validation, an
audience picker over the live store, a template preview, a "this will message ~1,200 people" estimate
before publish, and a draft→publish diff.

**What the UI must not do** — the hard rule:

> The UI edits the **same document**. No UI-only fields, no parallel model, no server state that only
> the editor understands.

Enforced by a round-trip test: `document → render → edit → serialise` must be identity for a document
the UI did not change. If it is not, the UI has invented a second model.

**Step list first, canvas later.** A list is right up to roughly 8–10 steps with one branch; beyond
that, branches read better as a graph. A canvas is the documented json-render exception, and it still
edits the same document — the editor is a view, never the source of truth.

## 14. Extensibility: what closes the Logic Apps gap, and what never will

The fair criticism of §11–13: a six-step vocabulary plus "call another service" is exactly the Logic
Apps experience — fine until the tenant needs the thing you did not anticipate, at which point they must
build and host a connector/function, and the platform has added ceremony without adding capability.

Logic Apps solved reach with **connectors** (hundreds), and escape with **custom connectors and Azure
Functions**. The lesson is not "add a code node"; it is **where the missing capability actually lives**:

| Missing thing | Logic Apps answer | Our answer |
|---|---|---|
| Reach an external system | connector (or custom connector) | **Nango action** — already our integration layer; the catalog is the connectors |
| Arbitrary computation | Azure Function / inline code | `call` to the tenant's endpoint (§11) |
| Reuse a sequence | child workflow | **sub-workflow** (`call: workflow`) — *missing today* |
| Shape data | Liquid/JSON transforms | **`transform` (JSONata)** — *missing today* |
| Loop over items | For each | **`foreach`** with a concurrency cap — *missing today* |
| Run branches together | Parallel | **`fork` / `join`** — *missing today* |
| Recover from failure | Retry policy, scope catch | **`retry` + `catch`** — *missing today* |

The honest reading: **today's six steps are a grammar, not yet a language.** Four of the seven rows
above are control flow and composition, not code — and those are what make a workflow system feel
extensible without turning it into a code host. They are the difference between "I can automate this"
and "I can automate this *shape* of thing".

### What v1 must include for the promise to hold

1. **Sub-workflows** — the single biggest gap. A tenant must be able to name a sequence once and call it
   from five workflows. Without it, definitions duplicate and drift.
2. **`foreach` with a concurrency cap** — orders have items; approvals have approvers. Without it,
   anything list-shaped needs a custom call.
3. **`retry` + `catch`** — the first thing every real integration needs, and the first thing a workflow
   without it cannot express.
4. **`transform` (JSONata)** — the mapping step that stops "just reshape this" from becoming an HTTP call.

`fork`/`join` can follow; most operator flows are linear with one branch and a loop.

### What will never be in the vocabulary

- **Arbitrary computation** (ML scoring, PDF rendering, crypto). That is a service; call it.
- **Arbitrary protocol clients.** That is Nango's job, not the workflow's.
- **Code steps.** Every platform that added one (n8n's Code node, Logic Apps' inline code) discovered the
  same thing: it becomes the default, and the safe path rots. The escape hatch stays outside.

### The rule that keeps it honest

> **Extensibility comes from composition and control flow; reach comes from Nango; computation comes
> from `call`.** If a request needs none of those, it belongs in the vocabulary.

And a test for the roadmap: for each real customer flow we cannot express, record *which* of the four is
missing (sub-workflow / loop / retry-catch / transform). If the answer is consistently "none of them,
we need code", the model is wrong — that is the signal to revisit, not a new step type.

---

## Appendix — evidence

- Guards are pure and synchronous: [Stately guards](https://stately.ai/docs/xstate/v5/guards)
- `after` timers are actor-local and lost on rehydration: [Stately delayed transitions](https://stately.ai/docs/xstate/v5/delayed-transitions), [xstate#1334](https://github.com/statelyai/xstate/issues/1334)
- Declarative engines: [ASL `Wait`](https://docs.aws.amazon.com/step-functions/latest/dg/state-wait.html), [ASL `Choice`](https://docs.aws.amazon.com/step-functions/latest/dg/state-choice.html), [Open Workflow DSL `wait`/`switch`](https://github.com/open-workflow-specification/specification/blob/main/dsl-reference.md#wait)
- Orchestrator engines need deployed code: [Upstash comparison, 2026](https://upstash.com/blog/durable-workflow-engines-compared-every-major-option-in-2026)
