import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/** Per-step outcome. `unknown` is honest for steps that predate this table. */
export type ProvisioningStepState = {
  status: "pending" | "done" | "failed" | "unknown";
  error?: string;
  at?: string;
  /** Step-specific result (e.g. layout counts). JSONB — additive, no migration. */
  detail?: unknown;
};

export type ProvisioningSteps = {
  directory?: ProvisioningStepState;
  identity?: ProvisioningStepState;
  eval_account?: ProvisioningStepState;
  /** Tenant-owned catalogue keys materialized into the new org (RFC 2026-11-16). */
  layouts?: ProvisioningStepState;
  /** The explicit site default written before the directory becomes `ready` (no implicit en-US). */
  site_locale?: ProvisioningStepState;
  /** Shared notification content type + published welcome template (D-034). */
  notification_templates?: ProvisioningStepState;
  invite?: ProvisioningStepState;
  offboard?: ProvisioningStepState;
  audit?: ProvisioningStepState;
};

/**
 * One row per provisioning request.
 *
 * `steps` is the point: it makes a partial run explainable and resumable ("directory done, eval account failed:
 * 403") instead of a 500 and a guess. It is the same idea as Stripe Connect's `requirements.currently_due` — the
 * operation is described by what is still outstanding, not by a single success/failure bit.
 */
export const tenantProvisioning = pgTable(
  "tenant_provisioning",
  {
    orgId: text("org_id").primaryKey(),
    /**
     * The tenant's slug, stored explicitly.
     *
     * It used to be parsed out of the idempotency key (`<slug>:<orgId>`), which silently produced the wrong slug for
     * any caller that chose a different key format — the e2e suite used `e2e:<slug>` and every tenant was created as
     * "e2e". A value that matters must be stored, not inferred from a string another party controls.
     */
    slug: text("slug").notNull().default(""),
    /**
     * The explicit public-site default this run writes in the `site_locale` step.
     *
     * Nullable for rows created before explicit defaults existed (legacy/backfill): the run then only
     * succeeds when an explicit default is already stored, and otherwise fails closed.
     */
    defaultLocale: text("default_locale"),
    idempotencyKey: text("idempotency_key").notNull(),
    state: text("state").notNull().default("pending"),
    steps: jsonb("steps").$type<ProvisioningSteps>().notNull().default({}),
    requestedBy: text("requested_by").notNull(),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("tenant_provisioning_idempotency_uq").on(table.idempotencyKey)],
);

export const PROVISIONING_STATES = ["pending", "in_progress", "ready", "failed"] as const;
export type ProvisioningState = (typeof PROVISIONING_STATES)[number];

/**
 * Durable asynchronous notification-template repair (D-034 residual b).
 *
 * A repair is an estate walk: one request must not own it, so the run is a row with a keyset cursor and
 * persisted counts. The worker queued for the run advances the cursor batch by batch; a crash/retry
 * resumes from the last committed cursor and re-runs that tenant idempotently. The partial unique index
 * on `active_slot` is the "one active run" invariant — a double click gets the existing run instead of
 * creating a second estate walk.
 */
export const notificationTemplateRepairRuns = pgTable(
  "notification_template_repair_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    state: text("state").notNull().default("queued"),
    /** Platform operator who started the run; also the completion audit's actor. */
    actorId: text("actor_id").notNull(),
    /** Last directory slug committed by a batch; null before the first batch. */
    cursor: text("cursor"),
    /** Directory rows consumed by committed batches, including skipped rows. */
    processed: integer("processed").notNull().default(0),
    /** Candidate tenants (active, non-platform) walked by committed batches. */
    examined: integer("examined").notNull().default(0),
    ensured: integer("ensured").notNull().default(0),
    failed: integer("failed").notNull().default(0),
    noRecord: integer("no_record").notNull().default(0),
    skipped: integer("skipped").notNull().default(0),
    /**
     * Constant while the row is queued/running and NULL semantics are avoided by the partial index:
     * the unique index covers only active states, so terminal history never blocks the next run.
     */
    activeSlot: text("active_slot").notNull().default("notification-template-repair"),
    lastError: text("last_error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("notification_template_repair_runs_active_uq")
      .on(table.activeSlot)
      .where(sql`${table.state} IN ('queued', 'running')`),
    index("notification_template_repair_runs_created_idx").on(table.createdAt, table.id),
  ],
);

export const NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES = [
  "queued",
  "running",
  "completed",
  "completed_with_failures",
  "failed",
] as const;
export type NotificationTemplateRepairRunState =
  (typeof NOTIFICATION_TEMPLATE_REPAIR_RUN_STATES)[number];

/**
 * One tenant row per run. `ok=false` carries the failure and stays queryable after the run finishes;
 * `(run_id, org_id)` is unique so a crash/resume retry of the same batch cannot duplicate it.
 */
export const notificationTemplateRepairResults = pgTable(
  "notification_template_repair_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    runId: uuid("run_id")
      .notNull()
      .references(() => notificationTemplateRepairRuns.id, { onDelete: "cascade" }),
    orgId: text("org_id").notNull(),
    slug: text("slug").notNull(),
    ok: boolean("ok").notNull(),
    stepRecorded: boolean("step_recorded").notNull().default(false),
    /** The ensurer's typed report; `null` when the tenant failed before a report was produced. */
    report: jsonb("report").$type<Record<string, unknown> | null>(),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("notification_template_repair_results_run_org_uq").on(table.runId, table.orgId),
    index("notification_template_repair_results_run_failed_idx").on(
      table.runId,
      table.ok,
      table.id,
    ),
  ],
);
