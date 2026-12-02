import type { Database } from "../../drizzle";

/** An event that must survive the process that produced it (SRV-C-03). */
export interface OutboxEventInput {
  orgId: string;
  topic: string;
  payload: Record<string, unknown>;
}

/** A row the relay owes. */
export interface OutboxRow {
  id: string;
  orgId: string;
  topic: string;
  payload: unknown;
  createdAt: Date;
}

/** Whatever can run a statement inside a caller's transaction: the database, or the transaction handle. */
export type OutboxExecutor = Pick<Database, "insert">;

export interface OutboxStore {
  /**
   * Writes the event **inside the caller's transaction**, so the state change and the announcement commit together — that is the whole point of the pattern, and why this
   * takes an executor rather than using the store's own handle.
   */
  enqueue(executor: OutboxExecutor, event: OutboxEventInput): Promise<void>;
  /** Unpublished rows older than the settle window, oldest first. */
  claimDue(olderThan: Date, limit: number): Promise<OutboxRow[]>;
  /** Marks one published; `false` means another relay got there first. */
  markPublished(id: string): Promise<boolean>;
}
