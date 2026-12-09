import { sql } from "drizzle-orm";
import {
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

/**
 * The generic **aggregate runtime** — one store for the stateful aggregates of every domain.
 *
 * What is persisted here is execution state only: an aggregate **type** (its JSON definition), the append-only
 * **type versions** a new instance may pin, the **instances** (current state, context, revision) and the
 * append-only **transitions** log the relay publishes from.
 *
 * There is deliberately NO per-domain module or table: a use case (commerce, booking, membership, SaaS, ...) is
 * data, not structure —
 *   1. a **aggregate type definition** in JSONB (states, transitions, guards), and
 *   2. its data in the aggregate instance's JSONB `context`,
 * both rendered through the json-render "canvas" (spec/layout system) plus the flags/context engines. Cart, order
 * and payment data are context data: commerce is a property of the data, not a structure in the runtime.
 *
 * Adding a domain therefore adds rows, never tables, routes or branches (ADR-RUNTIME-NAMING-AND-AGGREGATE-PORT D6).
 * A relational ledger for settlements, if it is ever needed, is ONE generic primitive — never a commerce-specific
 * table.
 *
 * The legacy table the old vocabulary gave the instance store (and its status enum) is gone: migration 0057 drops
 * it. It was never read after the cutover, and the definition/version/instance/transition tables above are the whole
 * store.
 */

export const aggregateTypes = pgTable(
  "aggregate_types",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The aggregate type, e.g. `cart` — data, never a code branch. */
    type: text("type").notNull(),
    definition: jsonb("definition").notNull(),
    /** Current version — the row a new instance pins to. */
    version: integer("version").notNull().default(1),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueType: uniqueIndex("aggregate_types_org_type").on(t.orgId, t.type),
  }),
);

/**
 * Append-only definition history.
 *
 * `aggregate_types` stays the current pointer (one row per type); this table keeps every version so an instance
 * can keep the rules it started with. Never update a row here — only insert.
 */
export const aggregateTypeVersions = pgTable(
  "aggregate_type_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The aggregate type this version belongs to. */
    type: text("type").notNull(),
    version: integer("version").notNull(),
    definition: jsonb("definition").notNull(),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueVersion: uniqueIndex("aggregate_type_versions_org_type_version").on(
      t.orgId,
      t.type,
      t.version,
    ),
  }),
);

export const aggregateInstances = pgTable(
  "aggregate_instances",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The aggregate type this instance runs (`cart`, `subscription`, ...). */
    aggregateType: text("aggregate_type").notNull(),
    currentState: text("current_state").notNull(),
    context: jsonb("context").notNull().default({}),
    revision: integer("revision").notNull().default(1),
    /** Type version this instance started on; transitions load this version, not "latest". */
    typeVersion: integer("type_version").notNull().default(1),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgTypeIdx: index("aggregate_instances_org_type_idx").on(t.orgId, t.aggregateType),
    orgIdx: index("aggregate_instances_org_idx").on(t.orgId),
    orgTypeStateCreatedIdx: index("aggregate_instances_org_type_state_created_idx").on(
      t.orgId,
      t.aggregateType,
      t.currentState,
      t.created_at,
      t.id,
    ),
  }),
);

export const aggregateTransitions = pgTable(
  "aggregate_transitions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    instanceId: uuid("instance_id").notNull(),
    /** Denormalised so the log is self-contained: the relay rebuilds an event payload without a join. */
    orgId: text("org_id"),
    /** The instance revision this transition produced. Unique per occurrence, so it also serves as the
     * idempotency key for consumers (see the webhook dedupe key). */
    revision: integer("revision"),
    event: text("event").notNull(),
    fromState: text("from_state").notNull(),
    toState: text("to_state").notNull(),
    params: jsonb("params").default({}),
    guardResult: jsonb("guard_result").default({}),
    success: text("success").notNull().default("true"),
    error: text("error"),
    created_at: timestamp("created_at").notNull().defaultNow(),
    /**
     * Set once the event for this transition has been published. `NULL` means "committed but not yet
     * delivered", which is exactly the state the relay exists to find.
     *
     * This is the same idea as Spring Modulith's event publication registry — an entry written *as part
     * of the original business transaction* and marked when dispatch succeeds — except the entry is
     * already here: `commitTransition` has always written this row inside its transaction. We only had
     * no way to tell which rows had been delivered.
     */
    publishedAt: timestamp("published_at"),
  },
  (t) => ({
    instanceIdx: index("aggregate_transitions_instance_idx").on(t.instanceId),
    /**
     * Partial, so the relay's scan touches only the backlog and stays small as history grows.
     *
     * The predicate must match the relay's query exactly, including `success = 'true'`. Rejected
     * transitions are *never* published — nothing consumes `TRANSITION_REJECTED` — so leaving them in the
     * index would grow the "backlog" forever with rows the relay deliberately skips.
     */
    unpublishedIdx: index("aggregate_transitions_unpublished_idx")
      .on(t.id)
      .where(sql`${t.publishedAt} is null and ${t.success} = 'true'`),
  }),
);

// Sentinel export to simplify schema re-export in drizzle.ts.
export const runtimeSchemasUpdated = new Date();
