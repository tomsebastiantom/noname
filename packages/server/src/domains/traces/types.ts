/**
 * AR-E1 shared trace vocabulary.
 *
 * One wide, mostly-immutable observation model serves both runtimes: agent runs and workflow
 * steps. A span is written once, when it closes, with the real start/end timestamps captured
 * around the execution. The trace store is observational only: it is never the source of truth
 * for approvals, idempotency or running state.
 */

export const TRACE_SPAN_KINDS = ["run", "step", "model_attempt", "tool_call", "approval"] as const;
export type TraceSpanKind = (typeof TRACE_SPAN_KINDS)[number];

export const TRACE_SPAN_STATUSES = ["ok", "error", "cancelled"] as const;
export type TraceSpanStatus = (typeof TRACE_SPAN_STATUSES)[number];

/**
 * How argument/result payloads are handled.
 *
 * - `full` — inline unredacted content within the size limit (deliberate tenant policy).
 * - `redacted` — inline content with sensitive keys replaced (the default).
 * - `reference` — always offload content to the object store and keep only its reference.
 * - `none` — omit payload content entirely; only the trace identifiers and metrics remain.
 */
export const TRACE_PAYLOAD_MODES = ["full", "redacted", "reference", "none"] as const;
export type TracePayloadMode = (typeof TRACE_PAYLOAD_MODES)[number];

export const TRACE_APPROVAL_DECISIONS = ["approved", "rejected", "expired"] as const;
export type TraceApprovalDecision = (typeof TRACE_APPROVAL_DECISIONS)[number];

export const TOKEN_USAGE_FIELDS = [
  "input",
  "output",
  "total",
  "cacheRead",
  "cacheWrite",
  "reasoning",
] as const;
export type TokenUsageField = (typeof TOKEN_USAGE_FIELDS)[number];

/**
 * The shared trace carrier. `traceId` and `spanId` are W3C Trace Context identifiers
 * (32/16 lowercase hex) so an OTel exporter can map them without a second identity; run ids
 * are the run-tree UUIDs. A child run keeps the parent's `traceId` and `rootRunId` and points
 * `parentRunId` at the delegating run.
 */
export interface TraceContext {
  traceId: string;
  spanId: string;
  parentSpanId?: string | null;
  runId: string;
  rootRunId: string;
  parentRunId?: string | null;
}

/**
 * Provider usage before normalisation. Absent/null fields are recorded as unknown, never zero.
 * `costMicros` is the provider-reported or caller-supplied cost; when it is absent `costUnknown`
 * is true.
 */
export interface TokenUsageInput {
  input?: number | null;
  output?: number | null;
  total?: number | null;
  cacheRead?: number | null;
  cacheWrite?: number | null;
  reasoning?: number | null;
  costMicros?: number | null;
  costUnknown?: boolean;
  raw?: unknown;
}

export interface NormalizedTokenUsage {
  input: number | null;
  output: number | null;
  total: number | null;
  cacheRead: number | null;
  cacheWrite: number | null;
  reasoning: number | null;
  /** Fields the provider/caller did not report. A missing detail is never silently zero. */
  unknownFields: TokenUsageField[];
  costMicros: number | null;
  costUnknown: boolean;
  /** Provider usage payload as JSON; `null` when absent. */
  rawJson: string | null;
}

/** Per-tenant retention and redaction policy applied when an observation is built. */
export interface TracePolicy {
  mode: TracePayloadMode;
  /** Extra case-insensitive sensitive key names; the built-in deny list always applies. */
  redactKeys: readonly string[];
  maxInlineBytes: number;
  retentionDays: number;
  retentionPolicy: string;
}

/** The reference kept in the trace row for payload content stored outside ClickHouse. */
export interface TracePayloadRef {
  storageKey: string;
  sha256?: string;
  bytes?: number;
}

/** The payload columns as an observation carries them. Large content is replaced by a marker. */
export interface TraceContent {
  /** Inline JSON, `"null"`, or a small `_trace_omitted` marker. Never a blob. */
  inlineJson: string;
  ref: TracePayloadRef | null;
  sha256: string | null;
  bytes: number | null;
}

export interface TraceSpanError {
  type: string | null;
  message: string | null;
}

export type TraceSpanErrorInput = Error | TraceSpanError | string | null;

/** Identity attributes captured at span start (or filled in at close). No prompt/result content. */
export interface TraceSpanAttributes {
  name?: string | null;
  agentType?: string | null;
  registeredAgentId?: string | null;
  provider?: string | null;
  model?: string | null;
  promptHash?: string | null;
  promptVersion?: string | null;
  toolName?: string | null;
  toolVersion?: string | null;
  /** Provider tool-call id, required by approval spans that guard a tool call. */
  toolCallId?: string | null;
  capabilityId?: string | null;
  grantId?: string | null;
  approvalId?: string | null;
  idempotencyKey?: string | null;
  /** 1-based attempt number; defaults to 1. */
  attempt?: number | null;
  maxAttempts?: number | null;
  retryOfSpanId?: string | null;
}

/** Attributes normalised to their stored shape: every field present, absent values as null. */
export interface ResolvedTraceAttributes {
  name: string | null;
  agentType: string | null;
  registeredAgentId: string | null;
  provider: string | null;
  model: string | null;
  promptHash: string | null;
  promptVersion: string | null;
  toolName: string | null;
  toolVersion: string | null;
  toolCallId: string | null;
  capabilityId: string | null;
  grantId: string | null;
  approvalId: string | null;
  idempotencyKey: string | null;
  attempt: number;
  maxAttempts: number | null;
  retryOfSpanId: string | null;
}

export interface TraceSpanEndInput extends TraceSpanAttributes {
  status?: TraceSpanStatus;
  usage?: TokenUsageInput | null;
  finishReason?: string | null;
  stopReason?: string | null;
  args?: unknown;
  result?: unknown;
  error?: TraceSpanErrorInput;
  approvalDecision?: TraceApprovalDecision | null;
  metadata?: Record<string, unknown> | null;
}

export interface StartTraceSpanInput extends TraceSpanAttributes {
  orgId: string;
  context: TraceContext;
  kind: TraceSpanKind;
}

/** Serializable identity of an open span, safe for workflow facts/outbox carriers. */
export interface TraceSpanRef {
  orgId: string;
  context: TraceContext;
  kind: TraceSpanKind;
  /** ISO-8601 instant captured when the span really started. */
  startedAt: string;
  attributes: ResolvedTraceAttributes;
}

export interface TraceSpanHandle {
  readonly orgId: string;
  readonly context: TraceContext;
  readonly kind: TraceSpanKind;
  readonly startedAt: Date;
  /** Close the span and enqueue its observation. Resolves with the observation built. */
  end(input?: TraceSpanEndInput): Promise<TraceObservation>;
  /** Persist this to close the span after a park/wake or process restart. */
  ref(): TraceSpanRef;
}

/**
 * One wide trace row. Field names follow the build plan §4.5/§E: run/agent ids, real timing,
 * model/provider, prompt hash/version, normalised usage with unknown flags, finish/stop reason,
 * tool identity, redacted payload or reference, capability/grant/approval/idempotency refs,
 * attempt/retry details, and the retention/redaction policy that was applied.
 */
export interface TraceObservation {
  schemaVersion: 1;
  orgId: string;
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  runId: string;
  rootRunId: string;
  parentRunId: string | null;
  kind: TraceSpanKind;
  name: string | null;
  status: TraceSpanStatus;
  agentType: string | null;
  registeredAgentId: string | null;
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  provider: string | null;
  model: string | null;
  promptHash: string | null;
  promptVersion: string | null;
  usage: NormalizedTokenUsage;
  finishReason: string | null;
  stopReason: string | null;
  toolName: string | null;
  toolVersion: string | null;
  toolCallId: string | null;
  args: TraceContent;
  result: TraceContent;
  error: TraceSpanError | null;
  capabilityId: string | null;
  grantId: string | null;
  approvalId: string | null;
  approvalDecision: TraceApprovalDecision | null;
  idempotencyKey: string | null;
  attempt: number;
  maxAttempts: number | null;
  retryOfSpanId: string | null;
  redactionMode: TracePayloadMode;
  retentionPolicy: string;
  retentionDays: number;
  expiresAt: Date;
  metadataJson: string;
}

/** The write port: one batched insert per call. */
export interface TraceSink {
  append(observations: readonly TraceObservation[]): Promise<void>;
}

export interface TraceSpanListOptions {
  /** Defaults to 1000, capped at 5000. */
  limit?: number;
}

/** Storage adapter: write spans and read them back by trace or by run for the UI/evals. */
export interface TraceStorage extends TraceSink {
  listTraceSpans(
    orgId: string,
    traceId: string,
    options?: TraceSpanListOptions,
  ): Promise<TraceObservation[]>;
  listRunSpans(
    orgId: string,
    runId: string,
    options?: TraceSpanListOptions,
  ): Promise<TraceObservation[]>;
}

export interface TracePayloadOffloadInput {
  orgId: string;
  traceId: string;
  spanId: string;
  kind: TraceSpanKind;
  field: "args" | "result";
  contentType: "application/json";
  /** The (redacted per policy) JSON body to store outside ClickHouse. */
  body: string;
  sha256: string;
  bytes: number;
}

/** Object-store offload hook; the trace module keeps only the returned reference. */
export type TracePayloadOffload = (input: TracePayloadOffloadInput) => Promise<TracePayloadRef>;

export type TraceStoreErrorOperation = "flush" | "offload" | "buffer_overflow";

export interface TraceStoreError {
  operation: TraceStoreErrorOperation;
  cause?: unknown;
  orgId?: string;
  spans?: number;
}

export type TraceErrorReporter = (error: TraceStoreError) => void;

export interface TraceStoreOptions {
  sink: TraceSink;
  /** Static policy or per-org resolver; the default is {@link DEFAULT_TRACE_POLICY}. */
  policy?: Partial<TracePolicy> | ((orgId: string) => Partial<TracePolicy>);
  offload?: TracePayloadOffload | null;
  /** Flush when this many observations are buffered. Defaults to 200. */
  batchSize?: number;
  /** Periodic flush interval in ms; 0 disables the timer. Defaults to 2000. */
  flushIntervalMs?: number;
  /** In-memory buffer ceiling while the sink is failing; default 10000. */
  maxBufferedSpans?: number;
  clock?: () => Date;
  onError?: TraceErrorReporter;
}

export interface TraceStore {
  startSpan(input: StartTraceSpanInput): TraceSpanHandle;
  /**
   * Restart-safe continuation of a span that was parked/woken or moved between processes.
   * Pass the `TraceSpanRef` obtained from `handle.ref()` before parking.
   */
  resumeSpan(ref: TraceSpanRef): TraceSpanHandle;
  endSpan(handle: TraceSpanHandle, input?: TraceSpanEndInput): Promise<TraceObservation>;
  /** Write everything currently buffered. Propagates sink failures; failed spans stay buffered. */
  flush(): Promise<void>;
  /** Stop accepting spans, flush the remainder and clear the timer. Idempotent. */
  close(): Promise<void>;
  /** Number of observations waiting in memory (not counting an in-flight write). */
  pendingCount(): number;
}
