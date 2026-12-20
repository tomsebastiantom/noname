# AR-E1 — shared trace store

**Status:** implemented in lane L65, 2026-12-19. Shared foundation for workstreams C, D and E.
**Plan:** [AGENTIC-RUNTIME-BUILD-PLAN.md](./AGENTIC-RUNTIME-BUILD-PLAN.md) §4.5, §E; synthesis
trace decisions C-5 and D-5; [AGENT-RUNTIME-LANE-PLAN.md](./AGENT-RUNTIME-LANE-PLAN.md) wave 2.
**Code:** `packages/server/src/domains/traces/`.
**Migration:** `packages/server/clickhouse/migrations/0003_trace_observations.sql`.

## Scope and non-goals

- One trace model for **both** agent runs and workflow steps: `run → step → model_attempt →
  tool_call → approval`. One span is one row in the dedicated `trace_observations` ClickHouse
  table; spans are written once, when they close, with the real start/end timestamps captured
  around the execution.
- ClickHouse is an observational sink, never the source of truth for approvals, idempotency or
  running state. No Evidence/release-eval integration; no `analytics_events` change.
- AR-E1 does **not** wire the agent loop/executor/worker/tool calls or the workflow runtime and
  does not touch capabilities/workflows/agent schema or bootstrap. C/D call this module; the
  migration is applied by the existing deploy step (`pnpm clickhouse:migrate` / the
  `clickhouse-migrate` Job).
- Large payloads are never inlined as blobs: rows carry redacted JSON within a per-policy byte
  limit, or an object-store reference plus SHA-256/byte count. The offload hook is a port; the
  object-store adapter and composition wiring belong to the caller.

## Context and span identity

```ts
TraceContext { traceId, spanId, parentSpanId?, runId, rootRunId, parentRunId? }

createTraceContext({ runId, rootRunId, parentRunId?, traceId?, parentSpanId? })
createChildSpanContext(parent)                 // same run/trace, new span parented at parent.spanId
createChildRunContext(parent, childRunId)      // child run shares trace, rootRunId inherited,
                                               // parentRunId = parent.runId
```

- `traceId`/`spanId` are W3C Trace Context hex ids (32/16 lowercase chars, non-zero), so an OTel
  exporter can reuse them without a second identity. `runId`/`rootRunId`/`parentRunId` are the
  run-tree UUIDs. Uppercase input is normalised to lowercase; invalid/zero ids and self-parenting
  are rejected (`TRACE_INVALID_ID`, `TRACE_INVALID_CONTEXT`, `TRACE_INVALID_PARENT_SPAN/RUN`).
- A root run context must have `runId === rootRunId`; a context with different ids must carry a
  `parentRunId` (a non-root run without a parent is rejected).
- A span never changes trace or org. The caller supplies `orgId` to every write/read; the trace
  store does not query Postgres and cannot verify it against `run_refs`. C/D must pass the run's
  org. All reads filter by `org_id` first.
- **Park/wake support:** a span that crosses a process boundary (workflow step, approval wait) is
  started with `startSpan`, its `handle.ref()` is persisted with the run state, and another
  process calls `resumeSpan(ref)` to close it. The ref contains only org, context, kind, real
  startedAt and identity attributes (no args/results/tokens). Same `traceId` and `spanId` survive
  the park. `resumeSpan` is idempotent/adopts an existing open state whose ref matches (whether or
  not the old handle has been garbage-collected); only a genuine duplicate `startSpan` is
  rejected. A resume ref that disagrees with the open span is refused (`TRACE_SPAN_REF_CONFLICT`).
  Workflow facts/events still store only trace refs; the trace store owns the detail. A span that
  is never resumed/closed is not written (observational loss, not state loss).
- **Error text** is capped (type 128 chars, message 4000 chars) but not pattern-redacted; the
  loop/handler must pass its already fixed/redacted error message (synthesis C-3). Args/results
  are the fields the redaction policy operates on.

## Span construction API

```ts
const trace = createTraceStore({
  sink: createClickHouseTraceStorage(),
  policy: defaultPolicy,                 // or (orgId) => partial policy
  offload,                               // optional object-store port
  batchSize: 200, flushIntervalMs: 2000, maxBufferedSpans: 10_000,
  onError,                               // default noteSwallowed("traces.<operation>")
});

const run = trace.startSpan({ orgId, context: rootContext, kind: "run", name: "workflow" });
const step = trace.startSpan({ orgId, context: createChildSpanContext(run.context), kind: "step", name: stepId });
...
await step.end({ status: "ok" });
await run.end({ status: "ok" });
```

- `startSpan` captures the start timestamp through an injectable clock. `handle.end(patch)`
  captures the end timestamp, builds one observation and enqueues it. A backwards wall clock is
  clamped so `durationMs >= 0`.
- Identity fields may be supplied at start or completed at close. Kind-specific requirements are
  enforced before writing: `model_attempt` needs `provider` and `model`; `tool_call` needs
  `toolName`; `approval` needs `approvalId` (UUID) **and** the guarded `toolCallId` (the link to
  the tool call, D-5). Approval spans also carry `approvalDecision` (`approved | rejected |
  expired`); `approvalDecision` is rejected on other kinds. A missing required field rejects the
  close (programmer error) rather than writing a misleading row. **A rejected close keeps the
  handle open** (the same handle can be retried after fixing the field); only a successful close
  removes it from the store.
- `attempt` defaults to 1; `maxAttempts`, `retryOfSpanId` are optional; `maxAttempts >= attempt`.
- A handle closes once (`TRACE_SPAN_ALREADY_CLOSED`). A span from another store is rejected
  (`TRACE_SPAN_UNKNOWN_HANDLE`). A genuine duplicate `startSpan` for the same
  `(org, traceId, spanId)` in one store is rejected (`TRACE_SPAN_ALREADY_OPEN`); `resumeSpan`
  instead returns the existing open handle when the ref matches, and repeated resumes while open
  return the same handle. Across processes the row is idempotent at read (below).
  `close()` stops accepting spans, waits for in-flight closes, drains every queued/restored batch
  and clears the timer (idempotent). A write already in flight when `flush()`/`close()` arrives
  is awaited and chained; if that pre-existing write fails, `flush()`/`close()` retries the
  restored buffer. A failure of the write started by the caller itself still propagates with its
  batch restored.
- **Fail-open write path:** sink/offload/timer/overflow failures are reported through `onError`
  (default `noteSwallowed`) and never break the traced run. A failed sink batch is restored to
  the buffer (bounded by `maxBufferedSpans`) and retried by the next flush. Explicit `flush()`
  propagates its own failure to the caller; a background failure that `close()` recovers is
  reported by the background flush and does not silently disappear. There is no BullMQ queue in
  AR-E1: the in-process buffer plus batching is deliberate (no queue/worker wiring is in this
  lane's scope); a crash loses only buffered trace observations, which are not source-of-truth
  state. Parked span handles are held through a WeakMap/WeakRef index, so an abandoned handle can
  be garbage-collected instead of leaking in the store.

## Observation model (wide, mostly immutable)

Kinds: `run`, `step`, `model_attempt`, `tool_call`, `approval`. Status: `ok`, `error`, `cancelled`.

Each row carries:

- org + tree: `org_id`, `trace_id`, `span_id`, `parent_span_id`, `run_id`, `root_run_id`,
  `parent_run_id`, `kind`, `name`, `status`, `agent_type`, `registered_agent_id`;
- real timing: `started_at`, `ended_at`, `duration_ms` (both timestamps `DateTime64(3, 'UTC')`);
- model attempt: `provider`, `model`, `prompt_hash`, `prompt_version`, normalised
  `tokens_input/output/total/cache_read/cache_write/reasoning`, `tokens_unknown` array,
  `usage_cost_micros`, `usage_cost_unknown`, `usage_raw`, `finish_reason`, `stop_reason`;
- tool call: `tool_name`, `tool_version`, `tool_call_id`, redacted `args_json`/`result_json` or
  omission markers, `args_ref`/`result_ref` + `*_sha256`/`*_bytes`, `error_type`/`error_message`;
- authority/approval: `capability_id`, `grant_id`, `approval_id`, `approval_decision`,
  `idempotency_key`, `attempt`, `max_attempts`, `retry_of_span_id`;
- policy: `redaction_mode`, `retention_policy`, `retention_days`, `expires_at`, `metadata_json`;
- `schema_version = 1` and server-side `ingested_at`.

**Token usage never invents values.** A missing provider detail (input, output, total, cache
read, cache write, reasoning) is stored as NULL and listed in `tokens_unknown`; a reported `0` is
known. `total` is not derived from input+output (providers differ on cached-token inclusion).
`costUnknown` is true when no cost was supplied; `costMicros = 0` is a real zero. Invalid or
negative counts reject the close (`TRACE_INVALID_USAGE`). `usage_raw` goes through the same
redaction and `maxInlineBytes` bound as other payloads; oversized raw usage becomes an
`inline_limit` marker with SHA-256/byte count (there is no usage-offload reference column, so it
is bounded rather than offloaded), and `none` mode omits it.

## Redaction, offload and retention policy

`TracePolicy { mode, redactKeys, maxInlineBytes, retentionDays, retentionPolicy }`; defaults:
`mode = "redacted"`, `redactKeys = []`, `maxInlineBytes = 32768`, `retentionDays = 30`,
`retentionPolicy = "default"`. A store accepts a static partial policy or a per-org resolver.

- `redacted` (default): sensitive keys replaced recursively with `[REDACTED]`. Case/punctuation
  are normalised; password/secret/authorization/cookie/credential/private-key/api-key and any
  `*token` credential key match, while token counts (`max_tokens`, `prompt_tokens`) stay visible.
  Callers may add keys via `redactKeys`.
- `full`: inline unredacted content (explicit tenant choice, within the size limit).
- `reference`: always offload (redacted) content and keep only the reference; absent offloader
  keeps a hash/size marker.
- `none`: omit payload content; only trace identifiers/metrics remain.

Payloads above `maxInlineBytes` (or all payloads in `reference` mode) go through
`TracePayloadOffload`; the row keeps `{storageKey, sha256, bytes}` plus a small `_trace_omitted`
marker in `args_json`/`result_json`. Without an offloader, or when it fails, the row keeps
`sha256`/`bytes` and an `inline_limit`/`offload_unavailable`/`offload_failed` marker — never the
blob. Offload failures are reported via `onError`, not thrown. Circular references, BigInt and
non-finite numbers are made JSON-safe and depth-bounded before hashing. Metadata is inline-only,
redacted/capped the same way (`none` omits it). `usage_raw` follows the same redaction and byte
bound with a hash/size marker when too large.

Retention is per row: `expires_at = ended_at + retentionDays`; ClickHouse `TTL expires_at` plus
monthly `PARTITION BY toYYYYMM(started_at)` removes expired rows. `retention_policy` is recorded
as applied so a later policy change does not rewrite history.

## Storage adapter

`createClickHouseTraceStorage()` (or an injected client) implements `TraceStorage`:

- `append(observations)` — one `INSERT INTO trace_observations` per batch, `JSONEachRow`.
- `listTraceSpans(orgId, traceId, { limit })` — org + trace, ordered by `started_at, span_id`,
  default 1000, max 5000.
- `listRunSpans(orgId, runId, { limit })` — org + run via the `run_id` bloom-filter index.
- The adapter issues no DDL; the deploy migration step owns the schema, matching the existing
  analytics readiness/migration convention. A future readiness probe for the trace table is
  wiring, not part of AR-E1. Read mapping is strict: a missing, empty or mistyped stored field
  throws `TRACE_INVALID_STORED_ROW` instead of silently becoming `""`, `0` or `{}`.

`ORDER BY (org_id, trace_id, run_id, started_at, span_id)` makes trace reads a contiguous primary
range; the bloom index serves run reads; `PARTITION BY toYYYYMM(started_at)` + `TTL expires_at`
bound storage. The table is `ReplacingMergeTree(ingested_at)` keyed by the ORDER BY tuple: a
redelivered INSERT of the same span has the same org/trace/run/started-at/span id and collapses
to the newest copy at merge; readers use `FINAL` so a duplicate is hidden immediately. Real
attempts and retries have distinct span ids, so they never collapse into one another. Ambiguous
INSERT failures may still write a duplicate physically; that is safe because the read path is
idempotent per span id. In-process duplicate open is rejected (`TRACE_SPAN_ALREADY_OPEN`);
cross-process duplicate resume/close is handled by the same span-key dedup of the read path.

## C/D integration checklist

1. Resolve `orgId` from the run; create the root context with `createTraceContext({runId, rootRunId})`.
2. For workflow steps, start the step span under the run span; for a child run root span use
   `createChildRunContext(stepSpan.context, childRunId)`; persist `stepSpan.ref()` in run state
   before parking and `resumeSpan(ref)` on wake. Do not store args/results in facts/events.
3. Around every model attempt wrap a `model_attempt` span and pass normalised usage + finish/stop
   reasons; around every tool call wrap a `tool_call` span with capability/grant/approval/
   idempotency refs; around an approval wait wrap an `approval` span with `approvalId` and the
   guarded `toolCallId` (required for approval spans).
4. Supply an object-store `offload` hook if the deployment retains prompts/results; pass per-org
   policy from the tenant policy source when F/platform provides it.
5. Call `flush()` on graceful shutdown (and/or `close()`); do not await auto-flush inside the
   hot loop to keep tracing off the model latency path. Report the store's `onError` failures to
   the existing metrics/log channel.
6. Wrap every `await handle.end(...)` in the run path and report a rejected `end()` through the
   error/metric channel rather than replacing the model/tool result; a rejected end leaves the
   handle open so the caller can correct the field and retry.

## Decisions and alternatives

| Decision | Options considered (incl. OSS precedent) | Chosen | Why | Rollback |
|---|---|---|---|---|
| New domain module `domains/traces` | Put in analytics; put in contracts; new module | New module | Analytics owns browser/product analytics and the fixed `analytics_events` table; agent/workflow trace detail is a distinct bounded context used by C/D. Langfuse/Smith split trace storage from product analytics. | Remove module + migration; no caller wired yet |
| W3C hex trace/span ids, UUID run ids | UUIDs for all ids; OTel-compatible hex | W3C hex for trace/span, UUID for run ids | Direct OTel `traceparent` mapping (D-5 "OTel export is a layer"), while run-tree ids stay authoritative Postgres UUIDs. | Normalise/migrate ids before C/D adoption |
| Dedicated `trace_observations` table | Reuse `analytics_events`; MergeTree; ReplacingMergeTree | `ReplacingMergeTree(ingested_at)` with FINAL reads | Plan forbids the fixed 90-day analytics table; same-span redelivery collapses by ORDER BY span id, while distinct attempt/retry spans stay separate; per-row `expires_at` TTL gives tenant retention. | Drop table; no product state lost |
| In-process batching, no BullMQ | Add queue + worker; synchronous insert; in-process buffer | In-process bounded buffer + injected sink | AR-E1 scope forbids worker/bootstrap wiring; traces are observational and failure reporting/retry is bounded; a queue adapter can be swapped in later through `TraceSink`. | Swap sink/queue adapter; API unchanged |
| Handle + `ref`/`resumeSpan` | Only in-memory handles; record spans after the fact | Handles with real start + serializable ref | Workflow/approval spans survive park/wake in another process while keeping real timings; recording after the fact would lose waiting/active distinction (D-5). | Keep handles in one process only; ref optional |
| Redaction default + object-store offload port | Inline full payloads; store S3 in module | Redacted inline with hash/size marker + ref port | Matches plan §E/Langfuse style; limits PII and row bloat; no R2 coupling in this lane. Usage raw is bounded the same way; no offload ref column. | Policy mode `full` or adjust `maxInlineBytes`; offload adapter wiring later |
| Per-row `expires_at` TTL + monthly partitions | Global fixed TTL; per-org tables | Row TTL from policy | Retention is a tenant policy field and can differ per org without a table per tenant; monthly partitions still prune with TTL. | Change TTL DDL in a follow-up migration |

## Tests and evidence (lane L65)

- Unit: context/parenting/child runs/root rule, usage unknown flags and raw policy, redaction/
  offload markers, payload safety, span construction/validation, handle retry after rejected
  close, duplicate open/resume rejection, batch flush/retry/timer/close/resume/overflow,
  concurrent-failure close/retry races.
- Migration: static DDL/idempotency/columns/TTL/sort-key checks, derived writer-key coverage, the
  shared migration loader (no live ClickHouse required).
- Adapter: mocked `@clickhouse/client` insert/query mapping (typed client), FINAL read queries,
  strict row mapping and round-trip, no DDL.
- Full commands, counts and exit codes are in `docs/progress/L65.md`.

**Open items (walk/coordinator):** apply `0003_trace_observations.sql` to the shared ClickHouse
and verify the table/`TTL`/`ORDER BY` live; the module is not yet constructed in bootstrap and no
readiness probe exists for the trace table; no agent/workflow caller is wired by AR-E1. The trace
adapter duplicates the small ClickHouse client/env factory from `analytics/adapters/clickhouse.ts`;
extracting one shared kernel factory is a named follow-up (avoiding a cross-domain import now) —
until then the two factories must stay in sync on env defaults and production credential checks.
