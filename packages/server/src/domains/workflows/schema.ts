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
/**
 * The operator-owned workflow (identity Option A, 2026-12-15): immutable UUID id, free display name (duplicates
 * legal — never a key), one origin for generated workflows. Versions live inside it.
 */
export const workflows = pgTable(
  "workflows",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    /** A display label. Not unique by design. */
    name: text("name").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** Stable generated identity: one workflow per (org, state machine, event), across machine versions. */
    sourceStateMachine: text("source_state_machine"),
    sourceEvent: text("source_event"),
    /**
     * A stable, seed-owned key for idempotent re-seeding ("welcome-series"). Never a display label: a user may rename
     * or repeat any name, so the seeder must not find its own workflow by `name`. Null for operator-authored rows.
     */
    seedKey: text("seed_key"),
  },
  (table) => [
    index("workflows_org").on(table.orgId),
    /** Workflow management list keyset/order: `(org_id, updated_at DESC, id DESC)`. */
    index("workflows_org_updated_id_idx").on(
      table.orgId,
      table.updatedAt.desc(),
      table.id.desc(),
    ),
    // One generated workflow per event, ever: the machine version is provenance on a version, not a new workflow.
    uniqueIndex("workflows_org_source").on(
      table.orgId,
      table.sourceStateMachine,
      table.sourceEvent,
    ),
    check(
      "workflows_source_pair_check",
      sql`(${table.sourceStateMachine} IS NULL AND ${table.sourceEvent} IS NULL) OR (${table.sourceStateMachine} IS NOT NULL AND ${table.sourceEvent} IS NOT NULL)`,
    ),
    uniqueIndex("workflows_org_seed_key")
      .on(table.orgId, table.seedKey)
      .where(sql`${table.seedKey} IS NOT NULL`),
  ],
);

export const workflowDocuments = pgTable(
  "workflow_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    /** The immutable owning workflow. Every read, start, call and audit uses this id, never the display name. */
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id),
    /** The name frozen on this version row: what a run pinned and history shows. */
    name: text("name").notNull(),
    /**
     * S1: a working draft is edited in place (one per workflow), so its version number is allocated when the draft is
     * created and Publish freezes exactly that row. Published rows are immutable: every new draft is a new row with
     * `max(version)+1`.
     */
    version: integer("version").notNull(),
    /** draft | published | archived */
    status: text("status").notNull().default("draft"),
    document: jsonb("document").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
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
    uniqueIndex("workflow_documents_workflow_version").on(table.workflowId, table.version),
    index("workflow_documents_org_workflow_status").on(table.orgId, table.workflowId, table.status),
    index("workflow_documents_org_source").on(
      table.orgId,
      table.sourceStateMachine,
      table.sourceStateMachineVersion,
    ),
    // Provenance is one fact: all three columns set (compiled) or all three null (hand-authored).
    check(
      "workflow_documents_source_triple_check",
      sql`(${table.sourceStateMachine} IS NULL AND ${table.sourceStateMachineVersion} IS NULL AND ${table.sourceEvent} IS NULL) OR (${table.sourceStateMachine} IS NOT NULL AND ${table.sourceStateMachineVersion} IS NOT NULL AND ${table.sourceEvent} IS NOT NULL)`,
    ),
    // At most one working draft per workflow, enforced by the database (S1).
    uniqueIndex("workflow_documents_one_draft")
      .on(table.workflowId)
      .where(sql`${table.status} = 'draft'`),
  ],
);
export const workflowRuns = pgTable(
  "workflow_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orgId: text("org_id").notNull(),
    /** The workflow this run belongs to; its current display name is on the workflow row. */
    workflowId: uuid("workflow_id")
      .notNull()
      .references(() => workflows.id),
    definitionId: uuid("definition_id")
      .notNull()
      .references(() => workflowDocuments.id),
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
    // Keyset indexes matching the only public run-list order (`startedAt DESC, id DESC`) and its
    // two filters. The old (org,status)/(org,workflow) indexes are prefixes of these and were
    // dropped in 0006 so the list never scans/sorts outside an index.
    index("workflow_runs_org_started").on(table.orgId, table.startedAt.desc(), table.id.desc()),
    index("workflow_runs_org_workflow_started").on(
      table.orgId,
      table.workflowId,
      table.startedAt.desc(),
      table.id.desc(),
    ),
    index("workflow_runs_org_status_started").on(
      table.orgId,
      table.status,
      table.startedAt.desc(),
      table.id.desc(),
    ),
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
