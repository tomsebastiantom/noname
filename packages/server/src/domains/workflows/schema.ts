import { sql } from "drizzle-orm";
import {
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
import type { WorkflowDriver } from "./document";
import type { WorkflowRunStatus } from "./ports";

/**
 * WORKFLOW P1 — the run record (RFC-WORKFLOW-002 §2).
 *
 * Three tables, and the split is the design:
 *
 * - `workflow_documents` is what a tenant authored. One row per version; only `published` runs.
 * - `workflow_runs` is the durable state. It pins the document version, so a later publish cannot
 *   change a run in flight (a pinned version is the whole point of an audit trail).
 * - `workflow_run_events` is append-only and is the explanation: which step, since when, which facts,
 *   which branch, why a send was skipped. No other table needs to be read to answer those.
 */
export const workflowDocuments = pgTable(
  "workflow_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    name: text("name").notNull(),
    version: integer("version").notNull(),
    /** draft | published | archived */
    status: text("status").notNull().default("draft"),
    document: jsonb("document").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    /**
     * Provenance of a compiled document (DECISION-WORKFLOW-AUTHORING-UX 2026-12-15): all three are set by the
     * publish-compile path and are `NULL` for a hand-authored workflow. No backfill: the model is pre-production.
     */
    sourceStateMachine: text("source_state_machine"),
    sourceStateMachineVersion: integer("source_state_machine_version"),
    sourceEvent: text("source_event"),
  },
  (table) => [
    uniqueIndex("workflow_documents_org_name_version").on(table.orgId, table.name, table.version),
    index("workflow_documents_org_name_status").on(table.orgId, table.name, table.status),
    index("workflow_documents_org_source").on(
      table.orgId,
      table.sourceStateMachine,
      table.sourceStateMachineVersion,
    ),
    // Provenance is one fact: all three columns set (compiled) or all three null (hand-authored). The read path
    // refuses a partial triple, and this keeps one from ever being stored.
    check(
      "workflow_documents_source_triple_check",
      sql`(${table.sourceStateMachine} IS NULL AND ${table.sourceStateMachineVersion} IS NULL AND ${table.sourceEvent} IS NULL) OR (${table.sourceStateMachine} IS NOT NULL AND ${table.sourceStateMachineVersion} IS NOT NULL AND ${table.sourceEvent} IS NOT NULL)`,
    ),
  ],
);

export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    definitionId: uuid("definition_id").notNull(),
    name: text("name").notNull(),
    version: integer("version").notNull(),
    /** inline | durable */
    driver: text("driver").$type<WorkflowDriver>().notNull(),
    /** pending | running | waiting | done | failed | cancelled */
    status: text("status").$type<WorkflowRunStatus>().notNull().default("pending"),
    currentStep: text("current_step"),
    facts: jsonb("facts").notNull().default({}),
    input: jsonb("input").notNull().default({}),
    /** Set while waiting: the only state the resume scanner looks at. */
    nextStepAt: timestamp("next_step_at", { withTimezone: true }),
    /** `await` stores what it is waiting for, so an event can resolve the run by that pair. */
    awaitedEvent: jsonb("awaited_event"),
    attempt: integer("attempt").notNull().default(0),
    /**
     * The permissions the starting actor held (SRV-DO-05). A resumed run has no request, so an `export` step can only be authorised
     * against what was recorded at start. Empty for runs created before this column existed: those fail closed.
     */
    actorPermissions: jsonb("actor_permissions").$type<string[]>().notNull().default([]),
    stepCount: integer("step_count").notNull().default(0),
    /** A `workflow` step's child run: the parent link is also the depth guard for nesting. */
    parentRunId: uuid("parent_run_id"),
    parentStepId: text("parent_step_id"),
    /**
     * Claim/lease: a worker that takes a run owns it until its lease expires. `save_run` checks the
     * token, so a stale worker cannot overwrite a run another worker reclaimed.
     */
    leaseToken: text("lease_token"),
    leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    error: text("error"),
  },
  (table) => [
    index("workflow_runs_org_status").on(table.orgId, table.status),
    index("workflow_runs_due").on(table.status, table.nextStepAt),
    index("workflow_runs_lease").on(table.status, table.leaseExpiresAt),
    index("workflow_runs_parent").on(table.parentRunId),
  ],
);

export const workflowRunEvents = pgTable(
  "workflow_run_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull(),
    seq: integer("seq").notNull(),
    stepId: text("step_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workflow_run_events_run_seq").on(table.runId, table.seq),
    index("workflow_run_events_run").on(table.runId),
  ],
);
