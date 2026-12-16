import type { scheduleRuns, schedules } from "./schema";

export type ScheduleRow = typeof schedules.$inferSelect;
export type ScheduleInsert = typeof schedules.$inferInsert;
export type ScheduleRunRow = typeof scheduleRuns.$inferSelect;
export type ScheduleRunInsert = typeof scheduleRuns.$inferInsert;

export interface ScheduleListPosition {
  createdAt: string;
  id: string;
}

export interface ScheduleRunPosition {
  startedAt: string;
  id: string;
}

export interface ScheduleCursorRow extends ScheduleRow {
  /** Exact microsecond `created_at` literal (UTC) used as the keyset cursor key. */
  cursorCreatedAt: string;
}

export interface ScheduleRunCursorRow extends ScheduleRunRow {
  /** Exact microsecond `started_at` literal (UTC) used as the keyset cursor key. */
  cursorStartedAt: string;
}

/**
 * Repository port for the schedules domain (B3 step 4): the service receives this from the
 * composition root and never sees a drizzle handle.
 */
export interface ScheduleStore {
  findById(id: string): Promise<ScheduleRow | null>;
  list(): Promise<ScheduleRow[]>;
  /** One keyset page ordered `created_at DESC, id DESC`; returns at most `limit + 1` rows. */
  listPage(page: {
    limit: number;
    position: ScheduleListPosition | null;
  }): Promise<ScheduleCursorRow[]>;
  recentRuns(limit: number): Promise<ScheduleRunRow[]>;
  insertSchedule(input: ScheduleInsert): Promise<ScheduleRow>;
  deleteSchedule(id: string): Promise<void>;
  updateSchedule(id: string, patch: Partial<ScheduleInsert>): Promise<void>;
  /** One keyset page ordered `started_at DESC, id DESC`; returns at most `limit + 1` rows. */
  runsPage(
    scheduleId: string,
    page: { limit: number; position: ScheduleRunPosition | null },
  ): Promise<ScheduleRunCursorRow[]>;
  insertRun(input: ScheduleRunInsert): Promise<ScheduleRunRow>;
  updateRun(id: string, patch: Partial<ScheduleRunInsert>): Promise<void>;
  /** Marks runs left in `running` so history does not claim work is still happening. */
  markStaleRuns(cutoff: Date): Promise<number>;
  /**
   * Atomically claim a schedule for execution: succeeds only when the lease is free or expired, and
   * returns null when another owner holds it. This is the guard against two replicas running the same
   * schedule.
   */
  claimSchedule(id: string, owner: string, leaseMs: number, now: Date): Promise<ScheduleRow | null>;
  /** Release the lease if this owner still holds it (a lost lease must not be revoked). */
  releaseSchedule(id: string, owner: string): Promise<void>;
}
