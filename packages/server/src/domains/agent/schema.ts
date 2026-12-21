import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

export const agentTaskType = pgEnum("agent_task_type", [
  "generate_layout",
  "generate_content",
  "generate_aggregate_type",
  "analyze_analytics",
  "orchestrate",
]);

export const agentTaskStatus = pgEnum("agent_task_status", [
  "pending",
  "running",
  // Waiting for a human decision about a tool this run needs (SRV-EX-08).
  "awaiting_approval",
  "completed",
  "failed",
  "approved",
  "rejected",
]);

export const agentTasks = pgTable(
  "agent_tasks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    type: agentTaskType("type").notNull(),
    status: agentTaskStatus("status").notNull().default("pending"),
    prompt: text("prompt").notNull(),
    input: jsonb("input").notNull().default({}),
    output: jsonb("output"),
    error: text("error"),
    model: text("model"),
    /**
     * When the current run last reported progress (SRV-EX-01).
     *
     * Set when the task starts running, and refreshed by the worker; a `running` row whose heartbeat is older than the reclaim window is a run nobody is working on.
     * Null on rows that never started, including every row that predates this column — the backfill in the migration sets those to `updated_at`.
     */
    heartbeatAt: timestamp("heartbeat_at"),
    /**
     * How the spend policy judged this run (SRV-EX-09). Null on rows that predate the column or never ran; the admin shows the mapped state rather than
     * recomputing a period total per row.
     */
    usageBudgetState: text("usage_budget_state"),
    /**
     * The kill switch that stopped this run before it started (F2): `tenant` or `agent`.
     *
     * Null on every run that was not stopped, which is every row written before the switches existed. A run blocked
     * at enqueue never becomes a row, so this is the mid-queue flip made visible in the run state.
     */
    killSwitch: text("kill_switch"),
    tokens: integer("tokens"),
    createdActorType: text("created_actor_type"),
    createdActorId: text("created_actor_id"),
    createdOnBehalfOf: text("created_on_behalf_of"),
    approvedActorType: text("approved_actor_type"),
    approvedActorId: text("approved_actor_id"),
    approvedOnBehalfOf: text("approved_on_behalf_of"),
    approvedAt: timestamp("approved_at"),
    rejectedActorType: text("rejected_actor_type"),
    rejectedActorId: text("rejected_actor_id"),
    rejectedOnBehalfOf: text("rejected_on_behalf_of"),
    rejectedAt: timestamp("rejected_at"),
    registeredAgentId: uuid("registered_agent_id"),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    index("agent_tasks_tenant_status").on(t.orgId, t.status),
    /** "which runs have gone quiet" is the reclaim query. */
    index("agent_tasks_status_heartbeat").on(t.status, t.heartbeatAt),
    index("agent_tasks_tenant_type").on(t.orgId, t.type),
    /** The spend aggregate: sum(tokens) for one org since a period start (SRV-EX-09). */
    index("agent_tasks_org_created").on(t.orgId, t.created_at),
    // Converted agent-task list keysets: (org_id, optional filter, created_at DESC, id DESC).
    index("agent_tasks_org_created_id_idx").on(t.orgId, t.created_at.desc(), t.id.desc()),
    index("agent_tasks_org_status_created_id_idx").on(
      t.orgId,
      t.status,
      t.created_at.desc(),
      t.id.desc(),
    ),
    index("agent_tasks_org_type_created_id_idx").on(
      t.orgId,
      t.type,
      t.created_at.desc(),
      t.id.desc(),
    ),
    index("agent_tasks_org_registered_created_id_idx").on(
      t.orgId,
      t.registeredAgentId,
      t.created_at.desc(),
      t.id.desc(),
    ),
    // The column is written by the worker; the CHECK keeps a typo from becoming an unreadable stop reason.
    check(
      "agent_tasks_kill_switch_check",
      sql`${t.killSwitch} IS NULL OR ${t.killSwitch} IN ('tenant', 'agent')`,
    ),
  ],
);

export const registeredAgents = pgTable(
  "registered_agents",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    slug: text("slug").notNull(),
    label: text("label").notNull(),
    ownerUserId: text("owner_user_id").notNull(),
    /** ZITADEL machine-user id backing this agent (one service account per agent). */
    zitadelAgentUserId: text("zitadel_agent_user_id"),
    /**
     * The catalogue type this agent is built from (F1 review round). Null means a legacy agent registered before the
     * column existed: its tool allowlist falls back to the registered list, and it may not propose drafts.
     */
    agentType: text("agent_type"),
    allowedTools: jsonb("allowed_tools").notNull().default([]),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueSlug: uniqueIndex("registered_agents_org_slug").on(t.orgId, t.slug),
    uniqueZitadelIdentity: uniqueIndex("registered_agents_org_zitadel_user")
      .on(t.orgId, t.zitadelAgentUserId)
      .where(sql`${t.zitadelAgentUserId} is not null`),
    // Registry list keyset (`slug ASC, id ASC`) and the owner-scoped registry prefix.
    orgSlugId: index("registered_agents_org_slug_id_idx").on(t.orgId, t.slug, t.id),
    orgOwner: index("registered_agents_org_owner_idx").on(t.orgId, t.ownerUserId),
  }),
);

/**
 * Downscoping record for an exchanged agent token: the exact permission set the token was minted with.
 * The guard intersects the token's role-derived permissions with this row, so a token cannot exceed what the
 * mint request granted. Keyed by the ZITADEL JWT `jti`.
 */
export const agentTokenGrants = pgTable(
  "agent_token_grants",
  {
    jti: text("jti").primaryKey(),
    orgId: text("org_id").notNull(),
    agentId: uuid("agent_id").notNull(),
    /** The user the token was minted for (`sub`). Binding to it keeps admin-issued tokens valid. */
    subjectUserId: text("subject_user_id").notNull(),
    permissions: jsonb("permissions").notNull().default([]),
    expiresAt: timestamp("expires_at").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    orgIdx: index("agent_token_grants_org").on(t.orgId),
    expiresIdx: index("agent_token_grants_expires").on(t.expiresAt),
  }),
);

export const agentApprovalDecision = pgEnum("agent_approval_decision", ["approved", "rejected"]);

/**
 * A human decision about one tool on one run (SRV-EX-08).
 *
 * Historical only (AR-AA1): migration 0020 copied every row into `agent_approval_requests`/`items`
 * as a legacy one-item request, and new decisions never write here. Kept read-only so history is
 * not lost; the old `(task, tool)` grant model is no longer a policy.
 */
export const agentApprovals = pgTable(
  "agent_approvals",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    taskId: uuid("task_id").notNull(),
    tool: text("tool").notNull(),
    decision: agentApprovalDecision("decision").notNull(),
    reason: text("reason"),
    actorId: text("actor_id").notNull(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    // One decision per tool per run: approving twice is a correction, not a second grant.
    uniqueIndex("agent_approvals_task_tool").on(t.taskId, t.tool),
    index("agent_approvals_org_created").on(t.orgId, t.createdAt),
    // Per-task tool-approval history keyset.
    index("agent_approvals_org_task_created_id_idx").on(
      t.orgId,
      t.taskId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);

/**
 * Legacy `agent_approvals` is kept **read-only history**: migration 0020 copied every row into
 * the request/item model below. No new write goes here (no dual write), and the old
 * `(task_id, tool)` grant model is not a second policy.
 */

export const agentApprovalRequestStatus = pgEnum("agent_approval_request_status", [
  "pending",
  "partially_decided",
  "resolved",
  "cancelled",
  "expired",
]);

export const agentApprovalItemDecision = pgEnum("agent_approval_item_decision", [
  "pending",
  "approved",
  "rejected",
  "expired",
]);

export const agentApprovalEffect = pgEnum("agent_approval_effect", [
  "external_effect",
  "live_write",
  // Migration-only: a historical agent_approvals row that predates effect binding.
  "legacy",
]);

/**
 * One park → one approval request with one item per concrete guarded tool call
 * (RFC-APPROVAL-AUTHORITY-AND-DRAFT-REVIEW §6). The request carries the optional trace carrier
 * so the decision-time span is parented under the run that parked without a second trace model.
 */
export const agentApprovalRequests = pgTable(
  "agent_approval_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    taskId: uuid("task_id").notNull(),
    /** Task id for agent runs; the child run id for workflow children. */
    runId: uuid("run_id").notNull(),
    status: agentApprovalRequestStatus("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    traceId: text("trace_id"),
    spanId: text("span_id"),
    traceRootRunId: text("trace_root_run_id"),
    traceParentRunId: text("trace_parent_run_id"),
    createdBy: text("created_by"),
    /**
     * AR-AA1 durable resume state: the canonical transcript up to the parked model response
     * (including its tool_calls). The parked calls are executed from the item args/call ids on
     * resume, never from model re-emission; consumed_at makes that execution at-most-once.
     */
    transcript: jsonb("transcript"),
    consumedAt: timestamp("consumed_at", { withTimezone: true }),
  },
  (t) => [
    index("agent_approval_requests_org_task_created_idx").on(
      t.orgId,
      t.taskId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("agent_approval_requests_org_status_idx").on(t.orgId, t.status),
  ],
);

/** One concrete guarded call awaiting a decision: tool, real provider call id, canonical args hash. */
export const agentApprovalItems = pgTable(
  "agent_approval_items",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => agentApprovalRequests.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull(),
    taskId: uuid("task_id").notNull(),
    tool: text("tool").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    argsHash: text("args_hash").notNull(),
    /** The validated parsed arguments of the concrete call (null only on legacy migrated rows). */
    args: jsonb("args"),
    argsPreview: jsonb("args_preview").notNull().default({}),
    effect: agentApprovalEffect("effect").notNull(),
    decision: agentApprovalItemDecision("decision").notNull().default("pending"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    reason: text("reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_approval_items_request_tool_call_unique").on(t.requestId, t.toolCallId),
    index("agent_approval_items_org_task_request_idx").on(t.orgId, t.taskId, t.requestId),
  ],
);

/**
 * A request to review a run's drafts (RFC §6.1, §8.3). No assignment or quorum: the queue is a
 * read over open requests filtered by the viewer's review/apply gates.
 */
export const agentReviewRequests = pgTable(
  "agent_review_requests",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    runId: uuid("run_id").notNull(),
    draftIds: jsonb("draft_ids").notNull().default([]),
    requestedBy: text("requested_by").notNull(),
    requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("open"),
    note: text("note"),
  },
  (t) => [
    uniqueIndex("agent_review_requests_open_run_unique")
      .on(t.orgId, t.runId)
      .where(sql`${t.status} = 'open'`),
    index("agent_review_requests_org_status_requested_idx").on(
      t.orgId,
      t.status,
      t.requestedAt.desc(),
      t.id.desc(),
    ),
    index("agent_review_requests_org_run_idx").on(t.orgId, t.runId),
    check("agent_review_requests_status_check", sql`${t.status} IN ('open', 'resolved')`),
  ],
);

export const agentDraftKind = pgEnum("agent_draft_kind", [
  "layout",
  "content",
  "aggregate_type",
  "audience",
  "template",
]);

export const agentDraftStatus = pgEnum("agent_draft_status", [
  "draft",
  "approved",
  "applied",
  "rejected",
]);

/**
 * An agent-authored change, before it is live (F1, RFC-AGENTIC-OPERATING-LAYER §5).
 *
 * The table is the missing half of "agents write drafts, never live state": the generate tools used to call the
 * document/aggregate_type services directly, so an agent's output was indistinguishable from a person's edit. A row here
 * is the proposal — kind, payload, the hash of the live value it was based on, and the audit trail of who
 * proposed, approved, applied or rejected it. `applied_ref` points at what apply produced, so a rollback is an
 * ordinary domain rollback rather than a second agent mechanism.
 */
export const agentDrafts = pgTable(
  "agent_drafts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The run that proposed it; null for a draft written by a non-run producer. */
    taskId: uuid("task_id"),
    registeredAgentId: uuid("registered_agent_id"),
    /** Catalogue type (automation, site_builder, …) when the producer declared one. */
    agentType: text("agent_type"),
    kind: agentDraftKind("kind").notNull(),
    status: agentDraftStatus("status").notNull().default("draft"),
    /** What will change, in one line — the operator's first read. */
    summary: text("summary").notNull(),
    payload: jsonb("payload").notNull().default({}),
    /** Hash of the live value this draft proposes to replace; null when it creates one. */
    baseHash: text("base_hash"),
    /** What apply produced: a layout id, an aggregate name, a content id, `audienceKey@vN`. */
    appliedRef: text("applied_ref"),
    /**
     * The apply claim: who took it and when (F1 review round).
     *
     * Separate from `applied_at` because a crashed apply must be distinguishable from a completed one. The claim is
     * taken by a conditional update that also checks the status, so two callers cannot both write; `force` may only
     * reclaim a claim older than the stale window, never a live one.
     */
    applyClaimId: text("apply_claim_id"),
    applyClaimedAt: timestamp("apply_claimed_at"),
    createdActorType: text("created_actor_type"),
    createdActorId: text("created_actor_id"),
    createdOnBehalfOf: text("created_on_behalf_of"),
    approvedActorType: text("approved_actor_type"),
    approvedActorId: text("approved_actor_id"),
    approvedOnBehalfOf: text("approved_on_behalf_of"),
    approvedAt: timestamp("approved_at"),
    appliedActorType: text("applied_actor_type"),
    appliedActorId: text("applied_actor_id"),
    appliedOnBehalfOf: text("applied_on_behalf_of"),
    appliedAt: timestamp("applied_at"),
    rejectedActorType: text("rejected_actor_type"),
    rejectedActorId: text("rejected_actor_id"),
    rejectedOnBehalfOf: text("rejected_on_behalf_of"),
    rejectedAt: timestamp("rejected_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    // The operator's list: this tenant's drafts, newest first, optionally by status.
    index("agent_drafts_org_created").on(t.orgId, t.createdAt),
    index("agent_drafts_org_status").on(t.orgId, t.status),
    // "Everything this run proposed" is always asked per tenant; org_id first keeps the index usable for it.
    index("agent_drafts_task").on(t.orgId, t.taskId),
    // Converted agent-draft list keysets: (org_id, optional filter, created_at DESC, id DESC).
    index("agent_drafts_org_created_id_idx").on(t.orgId, t.createdAt.desc(), t.id.desc()),
    index("agent_drafts_org_status_created_id_idx").on(
      t.orgId,
      t.status,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index("agent_drafts_org_task_created_id_idx").on(
      t.orgId,
      t.taskId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
  ],
);

/**
 * A per-tenant or per-agent stop (F2, RFC-AGENTIC-OPERATING-LAYER §3 rule 4).
 *
 * `enabled: true` means stopped. **No row means the current behaviour** — the switch is an additional gate, not a
 * configuration every tenant must create. A tenant row (`agent_id` null) stops every agent run in the org; an agent
 * row stops only runs of that registered agent. The unique indexes are partial because Postgres treats NULLs as
 * distinct, so a plain unique on `(org_id, agent_id)` would allow two tenant rows.
 */
export const agentKillSwitches = pgTable(
  "agent_kill_switches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    scope: text("scope").notNull(),
    agentId: uuid("agent_id"),
    enabled: boolean("enabled").notNull().default(true),
    reason: text("reason"),
    actorId: text("actor_id"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("agent_kill_switches_tenant").on(t.orgId).where(sql`${t.scope} = 'tenant'`),
    uniqueIndex("agent_kill_switches_agent")
      .on(t.orgId, t.agentId)
      .where(sql`${t.scope} = 'agent'`),
    index("agent_kill_switches_org").on(t.orgId),
    // Kill-switch list keyset: scope DESC, then oldest first, with the row id tie-breaker.
    index("agent_kill_switches_org_scope_created_id_idx").on(
      t.orgId,
      t.scope.desc(),
      t.createdAt,
      t.id,
    ),
    // A tenant row has no agent; an agent row must name one. Two partial indexes already encode this for
    // uniqueness; the CHECK makes the shape a database rule rather than an application convention.
    check(
      "agent_kill_switches_scope_check",
      sql`(${t.scope} = 'tenant' AND ${t.agentId} IS NULL) OR (${t.scope} = 'agent' AND ${t.agentId} IS NOT NULL)`,
    ),
  ],
);
