/**
 * The aggregate instance contract the commerce vertical consumes.
 *
 * The vertical must not depend on the server (see `capabilities.ts`), so it defined an 8-field subset of the
 * server's `AggregateInstanceDTO`, copied the search query field for field, and a third partial copy inside
 * `CommerceTransitionComplete` — three shapes of one thing, and a port that returned `AggregateInstance | unknown`
 * because it could not name the real type (VER-06).
 *
 * The consumer owns the contract: this is the full shape, and the server's adapter implements it.
 */
export type AggregateInstanceDTO = {
  id: string;
  aggregateType: string;
  currentState: string;
  context: Record<string, unknown>;
  /** Monotonic optimistic-concurrency revision. */
  revision?: number;
  /** Definition version this instance started on. */
  typeVersion?: number;
  /** The vertical receives `orgId` as an argument, so it does not read it off the instance. */
  orgId?: string;
  /** Written by every adapter; absent only in fixtures that predate the contract. */
  createdAt?: Date;
  updatedAt: Date;
};

/** The search query the vertical sends; the server adapter accepts it verbatim. */
export type AggregateInstanceSearch = {
  aggregateType?: string;
  states?: string[];
  contextEquals?: Record<string, string | number | boolean>;
  contextAnyOf?: Record<string, Array<string | number | boolean>>;
  contextExists?: string[];
  search?: string;
  searchContextFields?: string[];
  createdAfter?: Date;
  createdBefore?: Date;
  contextDateField?: string;
  contextDateAfter?: Date;
  contextDateBefore?: Date;
  cursor?: string;
  limit?: number;
};
