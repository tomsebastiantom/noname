import { boolean, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * A seeding run, and what it managed to do.
 *
 * Seeds were resumable only in memory: `runSeedProfile` returned `SeedStepResult[]`, `cli.ts` discarded it, and the
 * run id was `${profile}-${Date.now()}` — so a failed `full` run left nothing behind to say where it stopped, and the
 * next run redid every step (SEED-02).
 */
export const seedRuns = pgTable("seed_runs", {
  /** `${profile}-${startedAt.toISOString()}` — sortable, and unique per attempt. */
  id: text("id").primaryKey(),
  profile: text("profile").notNull(),
  status: text("status").notNull().default("running"),
  /** The step results the runner produced; the shape is the seeder's, stored opaquely. */
  steps: jsonb("steps")
    .$type<Array<{ id: string; status: string; error?: string }>>()
    .notNull()
    .default([]),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp("finished_at", { withTimezone: true }),
  ok: boolean("ok"),
});
