import { and, desc, eq, isNull, lt, or } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import type {
  ScheduleInsert,
  ScheduleRow,
  ScheduleRunInsert,
  ScheduleRunRow,
  ScheduleStore,
} from "../ports";
import { scheduleRuns, schedules } from "../schema";

/** Postgres implementation of the schedules repository port; the service owns only behaviour. */
export function createScheduleStore(db: Database): ScheduleStore {
  return {
    async findById(id: string): Promise<ScheduleRow | null> {
      const [row] = await db.select().from(schedules).where(eq(schedules.id, id));
      return row ?? null;
    },
    list: () => db.select().from(schedules).orderBy(desc(schedules.createdAt)),
    recentRuns: (limit) =>
      db.select().from(scheduleRuns).orderBy(desc(scheduleRuns.startedAt)).limit(limit),
    async insertSchedule(input: ScheduleInsert): Promise<ScheduleRow> {
      const [row] = await db.insert(schedules).values(input).returning();
      if (!row) throw new StorageError("could not create the schedule", { table: "schedules" });
      return row;
    },
    async deleteSchedule(id: string): Promise<void> {
      // Runs keep their own copy of `definition`, so history survives the schedule that produced it.
      await db.delete(schedules).where(eq(schedules.id, id));
    },
    async updateSchedule(id: string, patch: Partial<ScheduleInsert>): Promise<void> {
      await db.update(schedules).set(patch).where(eq(schedules.id, id));
    },
    runsFor: (scheduleId, limit) =>
      db
        .select()
        .from(scheduleRuns)
        .where(eq(scheduleRuns.scheduleId, scheduleId))
        .orderBy(desc(scheduleRuns.startedAt))
        .limit(limit),
    async insertRun(input: ScheduleRunInsert): Promise<ScheduleRunRow> {
      const [run] = await db.insert(scheduleRuns).values(input).returning();
      if (!run) throw new StorageError("could not record the run", { table: "schedule_runs" });
      return run;
    },
    async updateRun(id: string, patch: Partial<ScheduleRunInsert>): Promise<void> {
      await db.update(scheduleRuns).set(patch).where(eq(scheduleRuns.id, id));
    },
    async claimSchedule(id, owner, leaseMs, now) {
      const [row] = await db
        .update(schedules)
        .set({
          lockedBy: owner,
          lockedUntil: new Date(now.getTime() + leaseMs),
        })
        .where(
          and(
            eq(schedules.id, id),
            or(isNull(schedules.lockedUntil), lt(schedules.lockedUntil, now)),
          ),
        )
        .returning();
      return row ?? null;
    },
    async releaseSchedule(id, owner) {
      await db
        .update(schedules)
        .set({ lockedBy: null, lockedUntil: null })
        .where(and(eq(schedules.id, id), eq(schedules.lockedBy, owner)));
    },
    async markStaleRuns(cutoff: Date): Promise<number> {
      const rows = await db
        .update(scheduleRuns)
        .set({
          status: "failed",
          error: "run did not finish (process stopped)",
          finishedAt: new Date(),
        })
        .where(and(eq(scheduleRuns.status, "running"), lt(scheduleRuns.startedAt, cutoff)))
        .returning({ id: scheduleRuns.id });
      return rows.length;
    },
  };
}
