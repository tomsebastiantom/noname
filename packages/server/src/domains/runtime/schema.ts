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
 * The generic **state machine runtime** — one store for the stateful machines of every domain.
 *
 * What is persisted here is execution state only: a state machine **kind** (its JSON definition), the append-only
 * **state machine versions** a new instance may pin, the **state machine instances** (current state, context, revision)
 * and the append-only **state machine transitions** log the relay publishes from.
 *
 * There is deliberately NO per-domain module or table: a use case (commerce, booking, membership, SaaS, ...) is
 * data, not structure —
 *   1. a **state machine definition** in JSONB (states, transitions, guards), and
 *   2. its data in the state machine instance's JSONB `context`,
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

export const stateMachines = pgTable(
  "state_machines",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The state machine kind, e.g. `cart` — data, never a code branch. */
    type: text("type").notNull(),
    definition: jsonb("definition").notNull(),
    /** Current version — the row a new instance pins to. */
    version: integer("version").notNull().default(1),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueType: uniqueIndex("state_machines_org_type").on(t.orgId, t.type),
  }),
);

/**
 * Append-only definition history.
 *
 * `state_machines` stays the current pointer (one row per kind); this table keeps every version so an instance
 * can keep the rules it started with.
 *
 * The **definition** is immutable (a save mints a new version); the **lifecycle** columns are the one thing a row's
 * publish moves. `define` writes `draft` and leaves the author/time empty; `POST /definitions/:name/publish` compiles
 * this version's workflow documents and then records `published`, who published it and when (RFC-WORKFLOW-008 D1).
 */
export const stateMachineVersions = pgTable(
  "state_machine_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The state machine kind this version belongs to. */
    type: text("type").notNull(),
    version: integer("version").notNull(),
    definition: jsonb("definition").notNull(),
    /** `draft` until its workflow documents are published; never anything else (a state machine has one live version). */
    status: text("status").notNull().default("draft"),
    /** Who published this version — set by the publish action, null while draft. */
    created_by: text("created_by"),
    published_at: timestamp("published_at", { withTimezone: true }),
    created_at: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => ({
    uniqueVersion: uniqueIndex("state_machine_versions_org_type_version").on(
      t.orgId,
      t.type,
      t.version,
    ),
  }),
);

export const stateMachineInstances = pgTable(
  "state_machine_instances",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    orgId: text("org_id").notNull(),
    /** The state machine this instance runs (`cart`, `subscription`, ...). */
    stateMachine: text("state_machine").notNull(),
    currentState: text("current_state").notNull(),
    context: jsonb("context").notNull().default({}),
    revision: integer("revision").notNull().default(1),
    /** Type version this instance started on; transitions load this version, not "latest". */
    typeVersion: integer("type_version").notNull().default(1),
    created_at: timestamp("created_at").notNull().defaultNow(),
    updated_at: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    orgTypeIdx: index("state_machine_instances_org_type_idx").on(t.orgId, t.stateMachine),
    orgIdx: index("state_machine_instances_org_idx").on(t.orgId),
    // Keyset indexes for the runtime list/search orders: `created_at DESC, id DESC`, with the
    // org+stateMachine and org+stateMachine+currentState filter prefixes matching the SQL order.
    // The old ascending org/type/state/created index is replaced by the DESC variant in 0010.
    orgCreatedKeysetIdx: index("state_machine_instances_org_created_keyset_idx").on(
      t.orgId,
      t.created_at.desc(),
      t.id.desc(),
    ),
    orgTypeCreatedKeysetIdx: index("state_machine_instances_org_type_created_keyset_idx").on(
      t.orgId,
      t.stateMachine,
      t.created_at.desc(),
      t.id.desc(),
    ),
    orgTypeStateCreatedIdx: index("state_machine_instances_org_type_state_created_keyset_idx").on(
      t.orgId,
      t.stateMachine,
      t.currentState,
      t.created_at.desc(),
      t.id.desc(),
    ),
  }),
);

export const stateMachineTransitions = pgTable(
  "state_machine_transitions",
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
    instanceIdx: index("state_machine_transitions_instance_idx").on(t.instanceId),
    /**
     * Partial, so the relay's scan touches only the backlog and stays small as history grows.
     *
     * The predicate must match the relay's query exactly, including `success = 'true'`. Rejected
     * transitions are *never* published — nothing consumes `TRANSITION_REJECTED` — so leaving them in the
     * index would grow the "backlog" forever with rows the relay deliberately skips.
     */
    unpublishedIdx: index("state_machine_transitions_unpublished_idx")
      .on(t.id)
      .where(sql`${t.publishedAt} is null and ${t.success} = 'true'`),
  }),
);

// Sentinel export to simplify schema re-export in drizzle.ts.
export const runtimeSchemasUpdated = new Date();
