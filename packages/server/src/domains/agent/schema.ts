import { sql } from "drizzle-orm";
import {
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
  "generate_machine",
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
  (t) => ({
    tenantStatus: index("agent_tasks_tenant_status").on(t.orgId, t.status),
    /** "which runs have gone quiet" is the reclaim query. */
    staleRuns: index("agent_tasks_status_heartbeat").on(t.status, t.heartbeatAt),
    tenantType: index("agent_tasks_tenant_type").on(t.orgId, t.type),
    /** The spend aggregate: sum(tokens) for one org since a period start (SRV-EX-09). */
    orgCreated: index("agent_tasks_org_created").on(t.orgId, t.created_at),
  }),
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
    allowedTools: jsonb("allowed_tools").notNull().default([]),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueSlug: uniqueIndex("registered_agents_org_slug").on(t.orgId, t.slug),
    uniqueZitadelIdentity: uniqueIndex("registered_agents_org_zitadel_user")
      .on(t.orgId, t.zitadelAgentUserId)
      .where(sql`${t.zitadelAgentUserId} is not null`),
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
 * The five `human_approval` tools used to run like any other: the label was declared and nothing read it. A run can now use such a tool only when a row here says
 * `approved` for that (task, tool) pair — and the row keeps who, when and why, which is what "an approval record" means.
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
  ],
);
