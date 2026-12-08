import { and, desc, eq, inArray, isNull, lte, notInArray, or, type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError, StorageError, ValidationError } from "../../../kernel/errors/domain-error";
import type {
  MachineDefinition,
  MachineInstanceDTO,
  MachineStorage,
  TransitionRecord,
} from "../ports";
import {
  machineDefinitions,
  machineDefinitionVersions,
  machineInstances,
  machineTransitions,
} from "../schema";

const MAX_SEARCH_LIMIT = 200;
const CURSOR_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

export function createPostgresMachineStorage(db: Database): MachineStorage {
  return {
    async findDefinition(orgId, name, version) {
      if (version !== undefined) {
        const [row] = await db
          .select()
          .from(machineDefinitionVersions)
          .where(
            and(
              eq(machineDefinitionVersions.orgId, orgId),
              eq(machineDefinitionVersions.name, name),
              eq(machineDefinitionVersions.version, version),
            ),
          );
        if (row) return mapDefinitionVersion(row);
        // Legacy instance pinned before version rows existed: fall back to the current definition rather
        // than refusing to transition. The pin starts holding as soon as the definition is next saved.
      }

      const [row] = await db
        .select()
        .from(machineDefinitions)
        .where(and(eq(machineDefinitions.orgId, orgId), eq(machineDefinitions.name, name)));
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
        .from(machineDefinitions)
        .where(
          and(eq(machineDefinitions.orgId, orgId), eq(machineDefinitions.name, definition.name)),
        );

      // Identical writes (seed re-runs) must not create a version per run.
      if (current && JSON.stringify(current.definition) === JSON.stringify(stored)) {
        return mapDefinition(current);
      }

      const nextVersion = (current?.version ?? 0) + 1;

      await db
        .insert(machineDefinitionVersions)
        .values({ orgId, name: definition.name, version: nextVersion, definition: stored })
        .onConflictDoNothing();

      const [row] = await db
        .insert(machineDefinitions)
        .values({ orgId, name: definition.name, definition: stored, version: nextVersion })
        .onConflictDoUpdate({
          target: [machineDefinitions.orgId, machineDefinitions.name],
          set: {
            definition: stored,
            version: nextVersion,
            updated_at: new Date(),
          },
        })
        .returning();
      if (!row) throw new StorageError("Failed to save machine definition");
      return mapDefinition(row);
    },
    async listDefinitions(orgId) {
      const rows = await db
        .select()
        .from(machineDefinitions)
        .where(eq(machineDefinitions.orgId, orgId))
        .limit(200);
      return rows.map(mapDefinition);
    },

    async createInstance(orgId, machineName, initialState, context, definitionVersion) {
      const [row] = await db
        .insert(machineInstances)
        .values({
          orgId,
          machineName,
          currentState: initialState,
          context,
          revision: 1,
          definitionVersion,
        })
        .returning();
      if (!row) throw new StorageError("Failed to create machine instance");
      return mapInstance(row);
    },
    async findInstance(orgId, id) {
      const [row] = await db
        .select()
        .from(machineInstances)
        .where(and(eq(machineInstances.orgId, orgId), eq(machineInstances.id, id)));
      return row ? mapInstance(row) : null;
    },
    async commitTransition(instance, expectedRevision, event, result, params) {
      if (!result.success) throw new StorageError("Only successful transitions may be committed");
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(machineInstances)
          .set({
            currentState: instance.currentState,
            context: instance.context,
            revision: expectedRevision + 1,
            updated_at: new Date(),
          })
          .where(
            and(
              eq(machineInstances.orgId, instance.orgId),
              eq(machineInstances.id, instance.id),
              eq(machineInstances.revision, expectedRevision),
            ),
          )
          .returning();
        if (!row) {
          throw new ConflictError("Machine instance revision is stale", {
            expectedRevision,
          });
        }
        await tx.insert(machineTransitions).values({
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
        .update(machineTransitions)
        .set({ publishedAt: new Date() })
        .where(
          and(
            eq(machineTransitions.instanceId, instanceId),
            eq(machineTransitions.revision, revision),
            isNull(machineTransitions.publishedAt),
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
        .from(machineTransitions)
        .where(
          and(
            isNull(machineTransitions.publishedAt),
            eq(machineTransitions.success, "true"),
            lte(machineTransitions.created_at, olderThan),
          ),
        )
        .orderBy(machineTransitions.created_at, machineTransitions.id)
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
        .from(machineInstances)
        .where(eq(machineInstances.orgId, orgId))
        .limit(200);
      return rows.map(mapInstance);
    },
    async searchInstances(orgId, query) {
      const limit = boundedLimit(query.limit);
      const conditions: SQL[] = [eq(machineInstances.orgId, orgId)];
      if (query.machineName) conditions.push(eq(machineInstances.machineName, query.machineName));
      if (query.states?.length)
        conditions.push(inArray(machineInstances.currentState, query.states));
      if (query.createdAfter)
        conditions.push(sql`${machineInstances.created_at} >= ${query.createdAfter}`);
      if (query.createdBefore)
        conditions.push(sql`${machineInstances.created_at} <= ${query.createdBefore}`);
      if ((query.contextDateAfter || query.contextDateBefore) && !query.contextDateField) {
        throw new ValidationError("contextDateField", "required with context date bounds");
      }
      if (query.contextDateField) validateContextKey(query.contextDateField);
      const contextDateExpression = query.contextDateField
        ? sql`CASE
            WHEN ${machineInstances.context}->>${query.contextDateField} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
            THEN (${machineInstances.context}->>${query.contextDateField})::timestamptz
            ELSE ${machineInstances.created_at} AT TIME ZONE 'UTC'
          END`
        : sql`${machineInstances.created_at} AT TIME ZONE 'UTC'`;
      if (query.contextDateAfter)
        conditions.push(sql`${contextDateExpression} >= ${query.contextDateAfter}`);
      if (query.contextDateBefore)
        conditions.push(sql`${contextDateExpression} <= ${query.contextDateBefore}`);

      const contextExists = query.contextExists ?? [];
      if (contextExists.length > 10) throw new ValidationError("contextExists", "too many filters");
      for (const key of contextExists) {
        validateContextKey(key);
        conditions.push(sql`${machineInstances.context} ? ${key}`);
      }

      const contextEquals = query.contextEquals ?? {};
      const equalityEntries = Object.entries(contextEquals);
      if (equalityEntries.length > 10)
        throw new ValidationError("contextEquals", "too many filters");
      for (const [key, value] of equalityEntries) {
        validateContextKey(key);
        conditions.push(sql`${machineInstances.context}->>${key} = ${String(value)}`);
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
            ...values.map((value) => sql`${machineInstances.context}->>${key} = ${String(value)}`),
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
        const searchConditions: SQL[] = [sql`${machineInstances.id}::text ILIKE ${pattern}`];
        for (const field of fields) {
          searchConditions.push(sql`${machineInstances.context}->>${field} ILIKE ${pattern}`);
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
        conditions.push(sql`(${contextDateExpression}, ${machineInstances.id}) < (
          SELECT ${cursorDateExpression}, cursor.id
          FROM machine_instances AS cursor
          WHERE cursor.org_id = ${orgId} AND cursor.id = ${cursor.id}::uuid
        )`);
      }

      const rows = await db
        .select()
        .from(machineInstances)
        .where(and(...conditions))
        .orderBy(desc(contextDateExpression), desc(machineInstances.id))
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
      await db.insert(machineTransitions).values({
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
        .from(machineTransitions)
        .where(eq(machineTransitions.instanceId, instanceId))
        .limit(200);
      return rows.map(mapTransition);
    },
  };
}

/**
 * Count live machine instances pinned to one definition version (round 2, P1-3).
 *
 * The workflows domain's retirement answer needs this number and must not learn this table's name, so it satisfies the
 * structural `MachineInstancePinnedCounts` port and is injected by composition.
 *
 * `terminalStates` are the definition's `final` states: an instance sitting in one of them will never transition again, so
 * counting it as "stranded by a retirement" would be a false alarm on every completed order. The caller reads them from the
 * definition version it already loaded (`machine-version-map.ts`), which is why this function does not parse definitions
 * itself.
 */
export function createMachineInstancePinnedCounter(db: Database) {
  return {
    async countPinnedTo(
      orgId: string,
      machineName: string,
      version: number,
      terminalStates: readonly string[],
    ): Promise<number> {
      const predicates = [
        eq(machineInstances.orgId, orgId),
        eq(machineInstances.machineName, machineName),
        eq(machineInstances.definitionVersion, version),
      ];
      if (terminalStates.length > 0) {
        predicates.push(notInArray(machineInstances.currentState, [...terminalStates]));
      }
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(machineInstances)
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

function mapDefinition(row: typeof machineDefinitions.$inferSelect): MachineDefinition {
  const def = row.definition as MachineDefinition;
  return { name: row.name, initial: def.initial, states: def.states, version: row.version };
}

/**
 * One definition **version** as the RFC-006 backfill needs it (RFC-WORKFLOW-006 §7 step 2).
 *
 * Structurally a `BackfillSource` (`domains/workflows/translate-backfill.ts`) and declared here without importing that
 * module: the machines domain owns this table, the workflows domain consumes the shape, and neither should import the
 * other's source to state a row. The workflows test asserts the assignability, which is what keeps the two spellings in
 * step without a dependency (the same arrangement `contract-compat.ts` uses for the instance DTO).
 */
export interface MachineDefinitionVersionRowSource {
  orgId: string;
  name: string;
  version: number;
  definition: MachineDefinition;
}

/** How many definition versions one read may return. The backfill is a dry run over a tenant's history, not a scan of the world. */
export const MACHINE_VERSION_READ_LIMIT = 1000;

/**
 * The **real read** the backfill plan runs over: `machine_definition_versions`, every version, ordered by name and then
 * version ascending.
 *
 * The ordering is part of the contract, not a convenience: `planMachineBackfill` is a running ledger that decides v2
 * against what it already decided for v1, and an instance pinned to v1 must be migrated before the head. The table is
 * append-only and already unique on `(org_id, name, version)`, so repeating the read is safe at any point.
 *
 * `MACHINE_VERSION_READ_LIMIT` is a bound, not a page: exceeding it means the tenant's history is larger than a single
 * dry run should summarise, and the count is returned so the caller can see it was truncated rather than silently plan
 * for part of the estate.
 */
export function createMachineDefinitionVersionReader(db: Database) {
  return {
    async listDefinitionVersions(
      orgId: string,
      limit: number = MACHINE_VERSION_READ_LIMIT,
    ): Promise<{ rows: MachineDefinitionVersionRowSource[]; truncated: boolean }> {
      if (!Number.isInteger(limit) || limit < 1 || limit > MACHINE_VERSION_READ_LIMIT) {
        throw new ValidationError(
          "limit",
          `must be an integer between 1 and ${MACHINE_VERSION_READ_LIMIT}`,
        );
      }
      const rows = await db
        .select()
        .from(machineDefinitionVersions)
        .where(eq(machineDefinitionVersions.orgId, orgId))
        .orderBy(machineDefinitionVersions.name, machineDefinitionVersions.version)
        .limit(limit + 1);
      const truncated = rows.length > limit;
      const page = truncated ? rows.slice(0, limit) : rows;
      return {
        rows: page.map((row) => ({
          orgId: row.orgId,
          name: row.name,
          version: row.version,
          definition: mapDefinitionVersion(row),
        })),
        truncated,
      };
    },
  };
}

function mapDefinitionVersion(
  row: typeof machineDefinitionVersions.$inferSelect,
): MachineDefinition {
  const def = row.definition as MachineDefinition;
  return { name: row.name, initial: def.initial, states: def.states, version: row.version };
}

function mapInstance(row: typeof machineInstances.$inferSelect): MachineInstanceDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    machineName: row.machineName,
    currentState: row.currentState,
    context: (row.context || {}) as Record<string, unknown>,
    revision: row.revision,
    definitionVersion: row.definitionVersion,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTransition(row: typeof machineTransitions.$inferSelect): TransitionRecord {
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
