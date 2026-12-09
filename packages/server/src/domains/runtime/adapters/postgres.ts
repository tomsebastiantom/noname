import { and, desc, eq, inArray, isNull, lte, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError, StorageError, ValidationError } from "../../../kernel/errors/domain-error";
import type {
  AggregateInstanceDTO,
  AggregateStorage,
  AggregateTypeDefinition,
  TransitionRecord,
} from "../ports";
import {
  aggregateInstances,
  aggregateTransitions,
  aggregateTypes,
  aggregateTypeVersions,
} from "../schema";

const MAX_SEARCH_LIMIT = 200;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

export function createPostgresAggregateStorage(db: Database): AggregateStorage {
  return {
    async findDefinition(orgId, name, version) {
      if (version !== undefined) {
        const [row] = await db
          .select()
          .from(aggregateTypeVersions)
          .where(
            and(
              eq(aggregateTypeVersions.orgId, orgId),
              eq(aggregateTypeVersions.type, name),
              eq(aggregateTypeVersions.version, version),
            ),
          );
        if (row) return mapDefinitionVersion(row);
        // Legacy instance pinned before version rows existed: fall back to the current definition rather
        // than refusing to transition. The pin starts holding as soon as the definition is next saved.
      }

      const [row] = await db
        .select()
        .from(aggregateTypes)
        .where(and(eq(aggregateTypes.orgId, orgId), eq(aggregateTypes.type, name)));
      return row ? mapDefinition(row) : null;
    },
    async saveDefinition(orgId, definition) {
      const stored = {
        name: definition.name,
        initial: definition.initial,
        states: definition.states,
      } as unknown as Record<string, unknown>;

      const [current] = await db
        .select()
        .from(aggregateTypes)
        .where(and(eq(aggregateTypes.orgId, orgId), eq(aggregateTypes.type, definition.name)));

      // Identical writes (seed re-runs) must not create a version per run.
      if (current && JSON.stringify(current.definition) === JSON.stringify(stored)) {
        return mapDefinition(current);
      }

      const nextVersion = (current?.version ?? 0) + 1;

      await db
        .insert(aggregateTypeVersions)
        .values({ orgId, type: definition.name, version: nextVersion, definition: stored })
        .onConflictDoNothing();

      const [row] = await db
        .insert(aggregateTypes)
        .values({ orgId, type: definition.name, definition: stored, version: nextVersion })
        .onConflictDoUpdate({
          target: [aggregateTypes.orgId, aggregateTypes.type],
          set: {
            definition: stored,
            version: nextVersion,
            updated_at: new Date(),
          },
        })
        .returning();
      if (!row) throw new StorageError("Failed to save aggregate definition");
      return mapDefinition(row);
    },
    async listDefinitions(orgId) {
      const rows = await db
        .select()
        .from(aggregateTypes)
        .where(eq(aggregateTypes.orgId, orgId))
        .limit(200);
      return rows.map(mapDefinition);
    },

    async createInstance(orgId, aggregateType, initialState, context, typeVersion) {
      const [row] = await db
        .insert(aggregateInstances)
        .values({
          orgId,
          aggregateType,
          currentState: initialState,
          context,
          revision: 1,
          typeVersion,
        })
        .returning();
      if (!row) throw new StorageError("Failed to create aggregate instance");
      return mapInstance(row);
    },
    async findInstance(orgId, id) {
      const [row] = await db
        .select()
        .from(aggregateInstances)
        .where(and(eq(aggregateInstances.orgId, orgId), eq(aggregateInstances.id, id)));
      return row ? mapInstance(row) : null;
    },
    async commitTransition(instance, expectedRevision, event, result, params) {
      if (!result.success) throw new StorageError("Only successful transitions may be committed");
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(aggregateInstances)
          .set({
            currentState: instance.currentState,
            context: instance.context,
            revision: expectedRevision + 1,
            updated_at: new Date(),
          })
          .where(
            and(
              eq(aggregateInstances.orgId, instance.orgId),
              eq(aggregateInstances.id, instance.id),
              eq(aggregateInstances.revision, expectedRevision),
            ),
          )
          .returning();
        if (!row) {
          throw new ConflictError("Aggregate instance revision is stale", {
            expectedRevision,
          });
        }
        await tx.insert(aggregateTransitions).values({
          instanceId: instance.id,
          orgId: instance.orgId,
          revision: expectedRevision + 1,
          event,
          fromState: result.fromState,
          toState: result.toState,
          params,
          guardResult: (result.guardResult as unknown as Record<string, unknown>) || {},
          success: "true",
          error: null,
        });
        return mapInstance(row);
      });
    },

    /**
     * Marks the transition for `(instanceId, revision)` as published. Keyed on that pair rather than an
     * id so the engine can mark without changing `commitTransition`'s return type; `revision` is unique
     * per instance, which makes the pair a natural key.
     */
    async markTransitionPublished(instanceId, revision) {
      await db
        .update(aggregateTransitions)
        .set({ publishedAt: new Date() })
        .where(
          and(
            eq(aggregateTransitions.instanceId, instanceId),
            eq(aggregateTransitions.revision, revision),
            isNull(aggregateTransitions.publishedAt),
          ),
        );
    },

    /**
     * Transitions committed but not yet published, oldest first.
     *
     * No row lock: `FOR UPDATE SKIP LOCKED` only protects rows for the duration of a transaction, and
     * this runs as a single statement, so the lock would be released before the caller publishes
     * anything — it would advertise a guarantee it cannot provide. Two processes may therefore read the
     * same row and both publish it. That is why the relay is documented as **at-least-once** and why
     * consumers must be idempotent; the webhook path already is, keyed by `(subscription_id, event_id)`.
     * Making dispatch exclusive needs either a pinned session for an advisory lock or a
     * claim-then-publish protocol with a staleness reaper (what Spring Modulith's PROCESSING/FAILED
     * states do) — both are larger than this increment, and neither is needed while duplicates are
     * harmless.
     */
    async listUnpublishedTransitions(limit, olderThan) {
      const rows = await db
        .select()
        .from(aggregateTransitions)
        .where(
          and(
            isNull(aggregateTransitions.publishedAt),
            eq(aggregateTransitions.success, "true"),
            lte(aggregateTransitions.created_at, olderThan),
          ),
        )
        .orderBy(aggregateTransitions.created_at, aggregateTransitions.id)
        .limit(limit);
      return rows.map((row) => ({
        id: row.id,
        instanceId: row.instanceId,
        orgId: row.orgId,
        revision: row.revision,
        event: row.event,
        fromState: row.fromState,
        toState: row.toState,
        params: (row.params ?? {}) as Record<string, unknown>,
      }));
    },
    async listInstances(orgId) {
      const rows = await db
        .select()
        .from(aggregateInstances)
        .where(eq(aggregateInstances.orgId, orgId))
        .limit(200);
      return rows.map(mapInstance);
    },
    async searchInstances(orgId, query) {
      const limit = boundedLimit(query.limit);
      const conditions: SQL[] = [eq(aggregateInstances.orgId, orgId)];
      if (query.aggregateType)
        conditions.push(eq(aggregateInstances.aggregateType, query.aggregateType));
      if (query.states?.length)
        conditions.push(inArray(aggregateInstances.currentState, query.states));
      if (query.createdAfter)
        conditions.push(sql`${aggregateInstances.created_at} >= ${query.createdAfter}`);
      if (query.createdBefore)
        conditions.push(sql`${aggregateInstances.created_at} <= ${query.createdBefore}`);
      if ((query.contextDateAfter || query.contextDateBefore) && !query.contextDateField) {
        throw new ValidationError("contextDateField", "required with context date bounds");
      }
      if (query.contextDateField) validateContextKey(query.contextDateField);
      const contextDateExpression = query.contextDateField
        ? sql`CASE
            WHEN ${aggregateInstances.context}->>${query.contextDateField} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
            THEN (${aggregateInstances.context}->>${query.contextDateField})::timestamptz
            ELSE ${aggregateInstances.created_at} AT TIME ZONE 'UTC'
          END`
        : sql`${aggregateInstances.created_at} AT TIME ZONE 'UTC'`;
      if (query.contextDateAfter)
        conditions.push(sql`${contextDateExpression} >= ${query.contextDateAfter}`);
      if (query.contextDateBefore)
        conditions.push(sql`${contextDateExpression} <= ${query.contextDateBefore}`);

      const contextExists = query.contextExists ?? [];
      if (contextExists.length > 10) throw new ValidationError("contextExists", "too many filters");
      for (const key of contextExists) {
        validateContextKey(key);
        conditions.push(sql`${aggregateInstances.context} ? ${key}`);
      }

      const contextEquals = query.contextEquals ?? {};
      const equalityEntries = Object.entries(contextEquals);
      if (equalityEntries.length > 10)
        throw new ValidationError("contextEquals", "too many filters");
      for (const [key, value] of equalityEntries) {
        validateContextKey(key);
        conditions.push(sql`${aggregateInstances.context}->>${key} = ${String(value)}`);
      }

      const anyOfEntries = Object.entries(query.contextAnyOf ?? {});
      if (anyOfEntries.length > 10) throw new ValidationError("contextAnyOf", "too many filters");
      for (const [key, values] of anyOfEntries) {
        validateContextKey(key);
        if (values.length < 1 || values.length > 10) {
          throw new ValidationError("contextAnyOf", "each filter must contain 1 to 10 values");
        }
        conditions.push(
          or(
            ...values.map(
              (value) => sql`${aggregateInstances.context}->>${key} = ${String(value)}`,
            ),
          )!,
        );
      }

      const search = query.search?.trim();
      if (search) {
        if (search.length > 200)
          throw new ValidationError("search", "must be at most 200 characters");
        const pattern = `%${search.replace(/[\\%_]/g, "\\$&")}%`;
        const fields = (query.searchContextFields ?? []).slice(0, 8);
        for (const field of fields) validateContextKey(field);
        const searchConditions: SQL[] = [sql`${aggregateInstances.id}::text ILIKE ${pattern}`];
        for (const field of fields) {
          searchConditions.push(sql`${aggregateInstances.context}->>${field} ILIKE ${pattern}`);
        }
        conditions.push(or(...searchConditions)!);
      }

      if (query.cursor) {
        const cursor = decodeCursor(query.cursor);
        const cursorDateExpression = query.contextDateField
          ? sql`CASE
              WHEN cursor.context->>${query.contextDateField} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
              THEN (cursor.context->>${query.contextDateField})::timestamptz
              ELSE cursor.created_at AT TIME ZONE 'UTC'
            END`
          : sql`cursor.created_at AT TIME ZONE 'UTC'`;
        conditions.push(sql`(${contextDateExpression}, ${aggregateInstances.id}) < (
          SELECT ${cursorDateExpression}, cursor.id
          FROM aggregate_instances AS cursor
          WHERE cursor.org_id = ${orgId} AND cursor.id = ${cursor.id}::uuid
        )`);
      }

      const rows = await db
        .select()
        .from(aggregateInstances)
        .where(and(...conditions))
        .orderBy(desc(contextDateExpression), desc(aggregateInstances.id))
        .limit(limit + 1);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const last = pageRows[pageRows.length - 1];
      return {
        items: pageRows.map(mapInstance),
        nextCursor: hasMore && last ? encodeCursor(last.id) : null,
      };
    },

    async logTransition(instanceId, event, result, params) {
      await db.insert(aggregateTransitions).values({
        instanceId,
        event,
        fromState: result.fromState,
        toState: result.toState,
        params,
        guardResult: (result.guardResult as unknown as Record<string, unknown>) || {},
        success: String(result.success),
        error: result.error,
      });
    },
    async listTransitions(instanceId) {
      const rows = await db
        .select()
        .from(aggregateTransitions)
        .where(eq(aggregateTransitions.instanceId, instanceId))
        .limit(200);
      return rows.map(mapTransition);
    },
  };
}

/**
 * Count live aggregate instances pinned to one definition version (round 2, P1-3).
 *
 * The workflows domain's retirement answer needs this number and must not learn this table's name, so it satisfies the
 * structural `AggregateInstancePinnedCounts` port and is injected by composition.
 *
 * `terminalStates` are the definition's `final` states: an instance sitting in one of them will never transition again, so
 * counting it as "stranded by a retirement" would be a false alarm on every completed order. The caller reads them from the
 * definition version it already loaded (`aggregate-type-version-map.ts`), which is why this function does not parse definitions
 * itself.
 */
export function createAggregateInstancePinnedCounter(db: Database) {
  return {
    async countPinnedTo(
      orgId: string,
      aggregateType: string,
      version: number,
      terminalStates: readonly string[],
    ): Promise<number> {
      const predicates = [
        eq(aggregateInstances.orgId, orgId),
        eq(aggregateInstances.aggregateType, aggregateType),
        eq(aggregateInstances.typeVersion, version),
      ];
      if (terminalStates.length > 0) {
        predicates.push(notInArray(aggregateInstances.currentState, [...terminalStates]));
      }
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(aggregateInstances)
        .where(and(...predicates));
      return row?.count ?? 0;
    },
  };
}

function boundedLimit(value: number | undefined): number {
  if (value === undefined) return 50;
  if (!Number.isInteger(value) || value < 1 || value > MAX_SEARCH_LIMIT) {
    throw new ValidationError("limit", `must be an integer between 1 and ${MAX_SEARCH_LIMIT}`);
  }
  return value;
}

function validateContextKey(key: string): void {
  if (!CONTEXT_KEY.test(key)) throw new ValidationError("context field", "invalid field name");
}

function encodeCursor(id: string): string {
  return Buffer.from(JSON.stringify({ id })).toString("base64url");
}

function decodeCursor(value: string): { id: string } {
  if (value.length > 512) throw new ValidationError("cursor", "is too long");
  try {
    const decoded = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as {
      id?: unknown;
    };
    if (typeof decoded.id !== "string" || !CURSOR_ID.test(decoded.id)) {
      throw new ValidationError("cursor", "invalid cursor");
    }
    return { id: decoded.id };
  } catch {
    throw new ValidationError("cursor", "is invalid");
  }
}

function mapDefinition(row: typeof aggregateTypes.$inferSelect): AggregateTypeDefinition {
  const def = row.definition as AggregateTypeDefinition;
  return { name: row.type, initial: def.initial, states: def.states, version: row.version };
}

/**
 * One definition **version** as the RFC-006 backfill needs it (RFC-WORKFLOW-006 §7 step 2).
 *
 * Structurally a `BackfillSource` (`domains/workflows/translate-backfill.ts`) and declared here without importing that
 * module: the runtime domain owns this table, the workflows domain consumes the shape, and neither should import the
 * other's source to state a row. The workflows test asserts the assignability, which is what keeps the two spellings in
 * step without a dependency (the same arrangement `contract-compat.ts` uses for the instance DTO).
 */
export interface AggregateTypeVersionRowSource {
  orgId: string;
  name: string;
  version: number;
  definition: AggregateTypeDefinition;
}

/** How many definition versions one read may return. The backfill is a dry run over a tenant's history, not a scan of the world. */
export const AGGREGATE_TYPE_VERSION_READ_LIMIT = 1000;

/**
 * The **real read** the backfill plan runs over: `aggregate_type_versions`, every version, ordered by name and then
 * version ascending.
 *
 * The ordering is part of the contract, not a convenience: `planAggregateBackfill` is a running ledger that decides v2
 * against what it already decided for v1, and an instance pinned to v1 must be migrated before the head. The table is
 * append-only and already unique on `(org_id, name, version)`, so repeating the read is safe at any point.
 *
 * `AGGREGATE_TYPE_VERSION_READ_LIMIT` is a bound, not a page: exceeding it means the tenant's history is larger than a single
 * dry run should summarise, and the count is returned so the caller can see it was truncated rather than silently plan
 * for part of the estate.
 */
export function createAggregateTypeVersionReader(db: Database) {
  return {
    async listDefinitionVersions(
      orgId: string,
      limit: number = AGGREGATE_TYPE_VERSION_READ_LIMIT,
    ): Promise<{ rows: AggregateTypeVersionRowSource[]; truncated: boolean }> {
      if (!Number.isInteger(limit) || limit < 1 || limit > AGGREGATE_TYPE_VERSION_READ_LIMIT) {
        throw new ValidationError(
          "limit",
          `must be an integer between 1 and ${AGGREGATE_TYPE_VERSION_READ_LIMIT}`,
        );
      }
      const rows = await db
        .select()
        .from(aggregateTypeVersions)
        .where(eq(aggregateTypeVersions.orgId, orgId))
        .orderBy(aggregateTypeVersions.type, aggregateTypeVersions.version)
        .limit(limit + 1);
      const truncated = rows.length > limit;
      const page = truncated ? rows.slice(0, limit) : rows;
      return {
        rows: page.map((row) => ({
          orgId: row.orgId,
          name: row.type,
          version: row.version,
          definition: mapDefinitionVersion(row),
        })),
        truncated,
      };
    },
  };
}

function mapDefinitionVersion(
  row: typeof aggregateTypeVersions.$inferSelect,
): AggregateTypeDefinition {
  const def = row.definition as AggregateTypeDefinition;
  return { name: row.type, initial: def.initial, states: def.states, version: row.version };
}

function mapInstance(row: typeof aggregateInstances.$inferSelect): AggregateInstanceDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    aggregateType: row.aggregateType,
    currentState: row.currentState,
    context: (row.context || {}) as Record<string, unknown>,
    revision: row.revision,
    typeVersion: row.typeVersion,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTransition(row: typeof aggregateTransitions.$inferSelect): TransitionRecord {
  return {
    id: row.id,
    instanceId: row.instanceId,
    event: row.event,
    fromState: row.fromState,
    toState: row.toState,
    params: (row.params || {}) as Record<string, unknown>,
    guardResult: (row.guardResult || {}) as Record<string, unknown>,
    success: row.success === "true",
    error: row.error ?? undefined,
    createdAt: row.created_at,
  };
}
