import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type {
  ActorAgentKind,
  BudgetLedgerKind,
  BudgetReservationStatus,
  RunChannel,
  RunKind,
} from "./types";

/**
 * The shared run registry.
 *
 * `id` is the public run id: equal to `workflow_runs.id` for a workflow run and `agent_tasks.id`
 * for an agent run. Keeping the id equal is what lets existing history, approvals, drafts and
 * traces keep pointing at the same identity while the tree gains cross-type parent links.
 *
 * `effective_caps` is the authority snapshot: a sorted array of capability names, or NULL for a
 * run that predates the snapshot (the migration backfill) or could not be derived. NULL is a
 * deliberate fail-closed value; it is not "all capabilities".
 */
export const runRefs = pgTable(
  "run_refs",
  {
    id: uuid("id").primaryKey(),
    orgId: text("org_id").notNull(),
    kind: text("kind").$type<RunKind>().notNull(),
    rootRunId: uuid("root_run_id").notNull(),
    parentRunId: uuid("parent_run_id"),
    depth: integer("depth").notNull(),
    agentType: text("agent_type"),
    registeredAgentId: uuid("registered_agent_id"),
    actorUserId: text("actor_user_id"),
    actorAgentKind: text("actor_agent_kind").$type<ActorAgentKind>(),
    actorAgentId: text("actor_agent_id"),
    grantId: text("grant_id"),
    channel: text("channel").$type<RunChannel>().notNull(),
    effectiveCaps: jsonb("effective_caps").$type<string[] | null>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("run_refs_org_root_idx").on(table.orgId, table.rootRunId),
    index("run_refs_org_kind_idx").on(table.orgId, table.kind),
    index("run_refs_parent_idx").on(table.parentRunId),
    check("run_refs_kind_check", sql`${table.kind} IN ('workflow', 'agent', 'external_call')`),
    check("run_refs_depth_check", sql`${table.depth} >= 0`),
    check("run_refs_channel_check", sql`${table.channel} IN ('internal', 'mcp', 'http')`),
    check(
      "run_refs_actor_agent_kind_check",
      sql`${table.actorAgentKind} IS NULL OR ${table.actorAgentKind} IN ('internal', 'external')`,
    ),
    check(
      "run_refs_effective_caps_check",
      sql`${table.effectiveCaps} IS NULL OR jsonb_typeof(${table.effectiveCaps}) = 'array'`,
    ),
  ],
);

/**
 * One budget envelope per run. `parent_envelope_id` links a child run's envelope to its parent's;
 * every reservation/consume/release walks that chain, so a child can never hold or spend more than
 * the ancestors' remaining pool. The CHECKs make the never-negative and never-over-limit invariants
 * database rules rather than a convention every caller must remember.
 */
export const budgetEnvelopes = pgTable(
  "budget_envelopes",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    runId: uuid("run_id")
      .notNull()
      .references(() => runRefs.id),
    parentEnvelopeId: uuid("parent_envelope_id").references((): AnyPgColumn => budgetEnvelopes.id),
    tokenLimit: bigint("token_limit", { mode: "number" }).notNull(),
    tokenReserved: bigint("token_reserved", { mode: "number" }).notNull().default(0),
    tokenSpent: bigint("token_spent", { mode: "number" }).notNull().default(0),
    costLimitMicros: bigint("cost_limit_micros", { mode: "number" }),
    costReservedMicros: bigint("cost_reserved_micros", { mode: "number" }).notNull().default(0),
    costSpentMicros: bigint("cost_spent_micros", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("budget_envelopes_run_unique").on(table.runId),
    index("budget_envelopes_org_run_idx").on(table.orgId, table.runId),
    index("budget_envelopes_parent_idx").on(table.parentEnvelopeId),
    check("budget_envelopes_token_limit_check", sql`${table.tokenLimit} >= 0`),
    check(
      "budget_envelopes_cost_limit_check",
      sql`${table.costLimitMicros} IS NULL OR ${table.costLimitMicros} >= 0`,
    ),
    check(
      "budget_envelopes_token_totals_check",
      sql`${table.tokenReserved} >= 0 AND ${table.tokenSpent} >= 0 AND ${table.tokenReserved} + ${table.tokenSpent} <= ${table.tokenLimit}`,
    ),
    check(
      "budget_envelopes_cost_totals_check",
      sql`${table.costReservedMicros} >= 0 AND ${table.costSpentMicros} >= 0 AND (${table.costLimitMicros} IS NULL OR ${table.costReservedMicros} + ${table.costSpentMicros} <= ${table.costLimitMicros})`,
    ),
  ],
);

/**
 * A held reservation. The `(envelope_id, idempotency_key)` uniqueness is the retry guard: a caller
 * that retries a reserve with the same key receives this row instead of a second hold. Consume and
 * release are one-way state transitions; a second call replays the recorded outcome.
 */
export const budgetReservations = pgTable(
  "budget_reservations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => budgetEnvelopes.id),
    runId: uuid("run_id")
      .notNull()
      .references(() => runRefs.id),
    idempotencyKey: text("idempotency_key").notNull(),
    tokensReserved: bigint("tokens_reserved", { mode: "number" }).notNull(),
    costReservedMicros: bigint("cost_reserved_micros", { mode: "number" }).notNull().default(0),
    tokensConsumed: bigint("tokens_consumed", { mode: "number" }).notNull().default(0),
    costConsumedMicros: bigint("cost_consumed_micros", { mode: "number" }).notNull().default(0),
    tokensReleased: bigint("tokens_released", { mode: "number" }).notNull().default(0),
    costReleasedMicros: bigint("cost_released_micros", { mode: "number" }).notNull().default(0),
    status: text("status").$type<BudgetReservationStatus>().notNull().default("held"),
    provider: text("provider"),
    model: text("model"),
    ref: text("ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("budget_reservations_envelope_idempotency_unique").on(
      table.envelopeId,
      table.idempotencyKey,
    ),
    index("budget_reservations_org_run_idx").on(table.orgId, table.runId),
    index("budget_reservations_envelope_idx").on(table.envelopeId),
    check(
      "budget_reservations_status_check",
      sql`${table.status} IN ('held', 'consumed', 'released')`,
    ),
    check(
      "budget_reservations_totals_check",
      sql`${table.tokensReserved} >= 0 AND ${table.tokensConsumed} >= 0 AND ${table.tokensReleased} >= 0 AND ${table.costReservedMicros} >= 0 AND ${table.costConsumedMicros} >= 0 AND ${table.costReleasedMicros} >= 0`,
    ),
  ],
);

/**
 * Append-only explanation of every envelope movement. One operation may produce one row per
 * ancestor envelope (the same reservation id), so an operator can read why a parent's reserved
 * total changed even when the caller only acted on a child.
 */
export const budgetLedger = pgTable(
  "budget_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    envelopeId: uuid("envelope_id")
      .notNull()
      .references(() => budgetEnvelopes.id),
    runId: uuid("run_id")
      .notNull()
      .references(() => runRefs.id),
    reservationId: uuid("reservation_id").references(() => budgetReservations.id),
    kind: text("kind").$type<BudgetLedgerKind>().notNull(),
    tokens: bigint("tokens", { mode: "number" }).notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    provider: text("provider"),
    model: text("model"),
    ref: text("ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("budget_ledger_org_run_idx").on(table.orgId, table.runId),
    index("budget_ledger_envelope_idx").on(table.envelopeId),
    uniqueIndex("budget_ledger_reservation_kind_unique")
      .on(table.envelopeId, table.reservationId, table.kind)
      .where(sql`${table.reservationId} IS NOT NULL`),
    check(
      "budget_ledger_kind_check",
      sql`${table.kind} IN ('reserve', 'consume', 'release', 'adjust')`,
    ),
    check("budget_ledger_amounts_check", sql`${table.tokens} >= 0 AND ${table.costMicros} >= 0`),
  ],
);

export type RunRefRow = typeof runRefs.$inferSelect;
export type BudgetEnvelopeRow = typeof budgetEnvelopes.$inferSelect;
export type BudgetReservationRow = typeof budgetReservations.$inferSelect;
export type BudgetLedgerRow = typeof budgetLedger.$inferSelect;
