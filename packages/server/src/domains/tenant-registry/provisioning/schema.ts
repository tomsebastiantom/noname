import { integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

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
