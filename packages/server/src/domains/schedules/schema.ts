import { index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";

/**
 * A **schedule** is an instance of a definition: "run this capability at this cadence".
 *
 * The definition (`definitions.ts`) is code and names a handler; the schedule is data and only chooses *when*.
 * Many schedules may share one definition — a daily retention sweep and a weekly one with a longer window are two
 * rows, not two code changes. Creating one is therefore safe: it cannot introduce behaviour, only timing.
 */
export const schedules = pgTable(
  "schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Must exist in `SCHEDULE_DEFINITIONS`; validated on write so a schedule can never point at nothing. */
    definition: text("definition").notNull(),
    /** Operator-facing name, so two schedules of one definition are distinguishable in the list. */
    label: text("label"),
    /** 5-field cron. */
    pattern: text("pattern").notNull(),
    paused: text("paused").notNull().default("false"),
    /** New schedules start dry: a schedule must be trusted deliberately before it can change data. */
    dryRun: text("dry_run").notNull().default("true"),
    /** Set for the schedule created automatically so a definition works out of the box. */
    isDefault: text("is_default").notNull().default("false"),
    /**
     * Execution lease. Null or past means "free to run"; a claim writes owner + deadline so two
     * replicas cannot execute the same schedule at once. The deadline (not the owner alone) is what
     * recovers a replica that died mid-run.
     */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    lockedBy: text("locked_by"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    createdBy: text("created_by"),
  },
  (table) => [
    index("schedules_definition_idx").on(table.definition),
    // Platform schedule list keyset: `(created_at DESC, id DESC)` with no other filter.
    index("schedules_created_id_idx").on(table.createdAt.desc(), table.id.desc()),
  ],
);

/**
 * One row per execution attempt — the history an operator reads.
 *
 * `definition` is copied in on purpose: deleting a schedule must not erase what it did, and the history stays
 * readable without joining a row that no longer exists.
 */
export const scheduleRuns = pgTable(
  "schedule_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scheduleId: uuid("schedule_id"),
    definition: text("definition").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    status: text("status").notNull().default("running"),
    items: integer("items"),
    dryRun: text("dry_run").notNull().default("true"),
    error: text("error"),
  },
  (table) => [
    index("schedule_runs_definition_started_idx").on(table.definition, table.startedAt),
    /**
     * The operator history read is `order by started_at desc limit 400` with **no** WHERE
     * (`domains/schedules/service.ts`), so a bare descending index serves it as an index scan and the
     * planner no longer sorts the whole table. Declared here so `db:push`/`db:generate` do not try to
     * drop it; it is created **outside** the migration with `CREATE INDEX CONCURRENTLY` (which cannot
     * run inside drizzle's migration transaction).
     *
     * `nullsFirst()` is explicit and load-bearing: `order by started_at desc` means DESC NULLS FIRST,
     * and a DESC NULLS LAST index (drizzle's default) does **not** satisfy that ordering — the planner
     * falls back to seq scan + top-N sort even with `enable_seqscan=off`.
     */
    index("schedule_runs_started_idx").on(table.startedAt.desc().nullsFirst()),
    /**
     * \`runsFor\` filters by schedule and orders by start time (newest first); without this the read falls
     * back to the definition index or a sort over every run of every schedule.
     */
    index("schedule_runs_schedule_started_idx").on(table.scheduleId, table.startedAt.desc()),
    /**
     * Per-schedule history keyset: `schedule_id = ? ORDER BY started_at DESC, id DESC`.
     * The existing `(schedule_id, started_at)` index cannot satisfy the `id` tie-breaker.
     */
    index("schedule_runs_schedule_started_id_idx").on(
      table.scheduleId,
      table.startedAt.desc(),
      table.id.desc(),
    ),
  ],
);

export const SCHEDULE_RUN_STATUSES = ["running", "ok", "failed", "skipped"] as const;
export type ScheduleRunStatus = (typeof SCHEDULE_RUN_STATUSES)[number];
