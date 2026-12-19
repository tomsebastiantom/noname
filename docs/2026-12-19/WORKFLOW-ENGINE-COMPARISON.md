# Our workflow engine vs big open-source workflow engines

Date: 2026-12-19. Companion to [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md).
Code facts are from `packages/server/src/domains/workflows` at the working tree of this date.
Claims about other engines are their documented model at a summary level — verify current docs
before making a decision on any one of them.

The unified delivery map — which gaps below become workstreams, which are shared with the agent
runtime (built once), and which are deferred until a real flow needs them — is
[§6 of the build plan](./AGENTIC-RUNTIME-BUILD-PLAN.md#6-unified-delivery-plan--one-workstream-per-concern).

## What our engine is

A Postgres-backed, tenant-aware, deterministic workflow engine for CMS/commerce automations. A
published JSON document (strict schema, versioned, pinned per run) is advanced by a leased runner
through a fixed set of step kinds:

| Step | What it does |
|---|---|
| `send` | comms send through notify (consent, suppression, quiet hours, caps apply) |
| `resolve` | fetch one fact (audience membership, cart, order, contact) |
| `transform` | pure JSONata mapping (non-deterministic functions refused) |
| `wait` / `await` | park until a deadline / an external event (timeout is a branch) |
| `switch`, `foreach`, `workflow`, `export`, `end` | branch, bounded sequential loop, pinned child workflow, report export, terminate |

Notable properties (verified in code): claims with lease + CAS, per-step retries that park with a
delay, stable effect idempotency keys, nested workflows with `parentRunId`, definition version
pinned on the run, run event timeline, cancel, actor permissions snapshot, workflow tokens, strict
validation and an AI-authoring capability manifest. `notYet` in `document.ts` explicitly lists
`task`, `fork`, `call`, `expr`, and retry/catch beyond a bounded attempt count. Limits:
`maxSteps` 100, `maxWaitDays` 30, `maxStepAttempts` 5, `foreach` 100 items / 10 steps /
200 nested executions. Scheduled resume (`workflows-resume`) runs every minute, bounded (500 per
sweep, concurrency 8) and is dry-run until an operator enables it.

## The other engines (summary)

| Engine | Core model | Strong at | Weak fit for us |
|---|---|---|---|
| **Temporal** | Durable execution of ordinary code; event-sourced history, activities with retries, signals, timers, versioning | Long-running code workflows, exact replay, mature worker scaling | Needs a Temporal cluster; workflow logic is code (sandbox/versioning discipline); no domain DSL/multi-tenant policy; heavy for short commerce automations |
| **Inngest** | Event-driven durable functions in TS; `step.run` memoisation, `step.sleep`, event waits, flow control (concurrency, throttle, rate limit, debounce, priority) | TS developer experience, events + fan-out + queue controls, good local cloud DX | Another runtime/SDK to embed; steps are code functions calling our domain anyway; multi-tenant policy still ours |
| **Restate** | Durable execution as journaled services / virtual objects; timers, promises, event-driven handlers | Low-latency durable services with simple single-binary deployment | Code-first RPC/journal model; not a workflow authoring/UI/DSL for tenant authors; another runtime |
| **Windmill** | Script-based workflows (Python/TS/Go), auto UI, workers, schedules, approvals | Script authoring with many integrations, internal-tool style automation | Heavy runtime; scripts as workflow steps (sandbox, dependencies, ops); licence/edition check; not tenant-policy shaped |
| **Conductor (Netflix/Orkes)** | JSON workflow definitions, distributed task workers, retries/timeouts, dynamic fork/join, event handlers | Generic task orchestration, dynamic forks, polyglot workers | JVM-based server, task worker infra; no domain safety/policy; heavy for us |
| **Camunda 8 / Zeebe** | BPMN 2.0 processes, timers, messages/signals, human tasks, job workers | Visual business processes, explicit human tasks, long-lived timers | BPMN complexity and Java/Go runtime; enterprise feature boundaries; code/UI mismatch with our JSON DSL |
| **Airflow / Prefect / Dagster** | Python DAG/data-pipeline schedulers | Batch ETL/data platforms, scheduling, backfills | Not a per-tenant interactive event engine; scheduler-heavy; wrong granularity |
| **LangGraph** | Stateful agent graphs with checkpoints and interrupts | Agent reasoning graphs, human interrupt/resume, time-travel debugging | Not a general commerce workflow engine; we only need graph patterns for future agent delegation |

## Where we are strong

- **Tenant isolation and authority are first-class.** Every run is org-scoped; a starting actor's
  permissions are snapshotted; workflow tokens are scoped to workflow/routes. General engines
  normally leave tenant policy entirely to the embedding application.
- **Domain-safe steps.** `send` goes through consent/suppression/quiet-hours/caps; `export` goes
  through the report pipeline; unknown parameters are rejected at publish; no arbitrary code
  executes in the runner.
- **Authorable and auditable by design.** Strict JSON schema, version pinning per run, AI
  authoring from the same capability manifest, run timeline and retention. This is a good fit for
  the product's governed, per-tenant automation surface.
- **Durability primitives are already real.** Leases + CAS, pinned definition versions, retries
  with parked delay, idempotency keys for effects, nested workflows with parent links — this is
  not a naive loop runner.

## Where we lack (compared with the engines above)

| Gap | What exists today | What big engines have | What to do |
|---|---|---|---|
| **Generic task / tool step** | Fixed step kinds only; `task` deliberately absent (RFC-WORKFLOW-007); `call` in `notYet` | Any activity/tool/function step, polyglot workers | Add capability-shaped `task` (invoke registered capability) and the `agent` step from the build plan |
| **Parallelism / fan-out** | `foreach` is a bounded sequential loop inside a tick; `fork` in `notYet` | Dynamic fork/join (Conductor), parallel branches (Temporal/Inngest), fan-out with concurrency controls | Build `fork/join` only when a real flow needs it; start with bounded parallel foreach or child workflows |
| **Triggers** | Workflow trigger is an event name; plus explicit start/engine start | Cron/schedules, webhooks, queues, event filters, debounce/throttle | Schedules live in a separate service today; add a real schedule trigger for workflows if needed |
| **Human tasks / approvals** | Emulated by `await` an event + timeout branch; no native human-task step with assignment/reminders/escalation | Camunda user tasks, Windmill approval steps, Conductor human tasks | Design an `approval` step that integrates with our existing agent approvals UI + `await` resume; don't build a generic BPMN task system |
| **Observability of steps** | Run event timeline + trace carrier in event queue | Rich UI/event history, per-step latency/retry dashboards, replay/time-travel (Temporal/LangGraph) | Agent step must propagate trace ids; add per-step span/records; reuse our trace store rather than an engine UI |
| **Throughput / wake latency** | Postgres lease + sweep: 500 runs/sweep, concurrency 8, every minute, dry-run by default; retries park until a sweep | Sharded persistent queues, push-based workers, sub-second wake, high-throughput scheduling | Explicit resume hook on child completion/approval; measure sweep latency; add per-org fairness; more workers if needed |
| **Long timers / long processes** | `maxWaitDays` 30, `maxSteps` 100, attempts 5 | Timers for months/years (Temporal), long sleeps (Inngest) | Fine for our bounded workflows; if a use case needs longer, raise deliberately with tests/limits — don't adopt a cluster for it |
| **Runtime model / ecosystem** | In-process Node runner, our fixed steps, no multi-language workers or connector library | Polyglot workers, hundreds of connectors, large community | Not a goal for a product engine; integration needs go through capabilities |
| **Authority / run-tree detail** | `actorPermissions: string[]` snapshot only; nested workflow parent links exist; no budget envelope | Engines assume one system tenant; they do not solve this for us | Add run-tree, grants, budget envelope from the build plan before `agent` step |
| **Expression flexibility** | JSONata pure mapping (bounded expressions; `expr` in `notYet`) | Arbitrary code/expressions | Keep pure mapping: determinism and audit matter more; `agent` step carries dynamic decisions |

## Verdict

Our engine is **not behind on durability or governance** — it is genuinely strong where general
engines leave work to the app (tenant scoping, permission snapshot, domain-safe effects, strict
validated/versioned documents). It lacks the *generic execution breadth* of Temporal/Inngest/
Conductor: arbitrary activity steps, parallel fan-out, broad triggers, native human tasks, rich
operational UI, high-throughput scheduling.

For Noname's bounded, domain-safe per-tenant automations those generic features are mostly not
what creates value. The gaps that do matter for the agentic plan are concrete additions to our
engine: capability `task`/`agent` step, approval via existing UI + await, trace propagation,
explicit resume hook, per-org fairness, authority/budget columns. Borrow ideas (Inngest flow
control, Temporal signal/timer semantics, Camunda human-task UX, Conductor fork/join) — do not
adopt a framework that would recreate our run store, tenant policy and domain steps.

## Scale: will we match Temporal / Inngest / Conductor?

Short answer: **not out of the box at their ceiling, and we probably do not need that ceiling.** They
are general-purpose execution platforms built for very high event rates, millions of concurrent
long-running executions, multi-region and managed operations. We are a Postgres-backed, per-tenant
automation engine. Whether that is enough is a product SLO question, not a framework question.

What already supports horizontal scale (verified in `service.ts` / `store.ts`):

- `resumeDue(limit, concurrency)` claims batches atomically with `FOR UPDATE SKIP LOCKED` — the
  code comment states this is what makes "add more workers" a real scaling answer; N workers take
  disjoint runs.
- Lease + reclaim of expired leases; per-run timeout/isolation; child→parent push on terminal
  state plus a stranded-parent sweep so a dead worker between child and parent writes cannot
  strand the parent.
- Defaults: 500 runs per sweep, concurrency 8, batch claiming, configurable; event delivery and
  child completion push specific runs instead of waiting for the sweep.
- Pinned definitions + immutable step facts mean worker replicas do not need shared in-memory state.

Where it hits a ceiling first:

1. **One Postgres primary holds all run state/writes.** Each step writes run row + events; the DB
   write/txn ceiling, connection pool and index bloat bound total throughput. No sharding or
   per-tenant partitioning exists.
2. **Wake latency is sweep-driven by default.** `workflows-resume` is every minute (dry-run until
   enabled). Retries and timed waits park until a tick. Sub-second and high fan-out scheduling
   would need explicit wake hooks / delayed jobs (`LISTEN/NOTIFY`/BullMQ) rather than the sweep.
3. **No per-org fairness.** The sweep is oldest-deadline-first and bounded; one tenant with many
   due runs can consume a tick. Per-org quota/fair scheduling is needed before multi-tenant scale.
4. **Long inline steps hold leases.** Steps are bounded and run inline; an agent step must
   delegate to the agent worker (planned), or it would tie up workflow executor slots.
5. **No benchmark.** Throughput and latency are unmeasured; we cannot claim a number yet.

For the agentic use case the binding constraint is later anyway: model latency and provider
TPM/RPM are seconds-to-minutes and capped, far below what a tuned Postgres engine can do — so
agent concurrency is limited by provider capacity and worker budget, not by sweep throughput.
The workflow engine becomes the bottleneck only if we push large volumes of fast deterministic
automations/events through it.

How to close the gap, in order: (1) define SLOs (peak runs/sec, concurrent parked runs, wake p95,
per-tenant burst, retention) and build a multi-tenant load test; (2) wire explicit wake on child
completion/approval, tune sweep batch/concurrency and worker replicas, add per-org fairness and
backlog metrics/alerts (oldest-due age, lease reclaims, sweep duration); (3) if measurement
demands: partition/shard runs, move timers to delayed jobs or LISTEN/NOTIFY, split agent
scheduling from workflow scheduling; (4) only at genuine platform-scale, adopt a durable
execution engine as the substrate while keeping our domain steps/capabilities/policy.

Do not claim "same scale as Temporal/Inngest". Claim "meets our measured SLOs", and prove it with
the load test.

### Is this a Node.js / Postgres stack limitation?

Not primarily. The shared **single Postgres primary for writes** is the real ceiling, and it is a
service-wide bottleneck, not workflow-specific:

- Scaling Postgres vertically + connection pooler + partitioning helps every domain, including
  workflow runs. Read replicas do not remove the write ceiling; sharding/Citus or moving to a
  partitioned execution store is real work. Indexes/vacuum/retention keep bloat down.
- The workflow engine shares that DB with interactive traffic. At high volume keep its sweep in a
  separate connection pool/workload and make sure batch queries stay indexed, so automation does
  not starve requests.
- **Node.js is not the limit for this workload.** Agent/model calls and event I/O are async and
  I/O-bound; scale horizontally with worker processes/replicas. The caveats: CPU-heavy work
  (large JSONata transforms, big JSON payload parsing) blocks one event loop at a time — if a
  profile shows it, move it to worker threads or simplify the payload. General-purpose engines
  also run on Node/Go/Java over a database or queue; their scale comes from architecture
  (partitioned queues, sharded histories, push workers), not from language.
- Engine-specific limits that remain after DB scaling: sweep cadence (wire explicit wake),
  per-org fairness, long inline steps (delegate agent steps), and unmeasured SLOs.

## Sources to check (official docs)

- Temporal: https://docs.temporal.io/ (workflows, activities, signals, timers, versioning)
- Inngest: https://www.inngest.com/docs (step tools, flow control, events)
- Restate: https://docs.restate.dev/
- Windmill: https://www.windmill.dev/docs/
- Conductor: https://conductor-oss.org/ or Orkes docs
- Camunda: https://docs.camunda.io/ (BPMN, job workers, user tasks)
- Airflow / Prefect / Dagster: their workflow/DAG documentation
- LangGraph: https://langchain-ai.github.io/langgraph/ (checkpoints, interrupts)
