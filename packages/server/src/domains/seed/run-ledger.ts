import { eq } from "drizzle-orm";
import type { Database } from "../../drizzle";
import { seedRuns } from "./schema";

/**
 * The durable record of a seed run (SEED-02).
 *
 * A run that failed inside `commerce` used to leave nothing behind: `runSeedProfile`'s step results were discarded and
 * the id was a timestamp, so the next `full` started from "platform" with no way to know how far the last attempt got.
 * The ledger is written before the work starts and closed with the step results, which is what makes a re-run able to
 * skip what succeeded and say what did not.
 */
export type SeedRunStatus = "running" | "succeeded" | "failed";

export type SeedStepRecord = { id: string; status: string; error?: string };

export interface SeedRunLedger {
  start(input: { id: string; profile: string }): Promise<void>;
  finish(input: {
    id: string;
    status: Exclude<SeedRunStatus, "running">;
    steps: SeedStepRecord[];
  }): Promise<void>;
  /** Most recent run for a profile, so a CLI can report what the previous attempt reached. */
  last(profile: string): Promise<{ id: string; status: string; steps: SeedStepRecord[] } | null>;
}

export function createSeedRunLedger(db: Database): SeedRunLedger {
  return {
    async start({ id, profile }) {
      await db
        .insert(seedRuns)
        .values({ id, profile, status: "running", steps: [] })
        .onConflictDoNothing();
    },

    async finish({ id, status, steps }) {
      await db
        .update(seedRuns)
        .set({ status, steps, ok: status === "succeeded", finishedAt: new Date() })
        .where(eq(seedRuns.id, id));
    },

    async last(profile) {
      const rows = await db
        .select()
        .from(seedRuns)
        .where(eq(seedRuns.profile, profile))
        .orderBy(seedRuns.startedAt)
        .limit(50);
      const last = rows.at(-1);
      return last ? { id: last.id, status: last.status, steps: last.steps } : null;
    },
  };
}

/**
 * How a previous run is reported to the operator.
 *
 * A failed run's most useful fact is how far it got, and a resumed run's is that it is resuming — both come from the
 * ledger rather than from a log line somebody has to remember (SEED-02).
 */
export function describePreviousRun(
  profile: string,
  previous: { id: string; status: string; steps: readonly SeedStepRecord[] },
): string {
  const completed = previous.steps
    .filter((step) => step.status === "completed")
    .map((step) => step.id);
  const failed = previous.steps.filter((step) => step.status !== "completed");
  const reached = completed.length > 0 ? completed.join(", ") : "no steps";

  if (previous.status === "succeeded") {
    return `Previous ${profile} run ${previous.id} succeeded (${reached}).`;
  }
  const detail = failed.map((step) => `${step.id}: ${step.error ?? step.status}`).join("; ");
  return `Previous ${profile} run ${previous.id} was ${previous.status} after ${reached}${detail ? ` — ${detail}` : ""}.`;
}
