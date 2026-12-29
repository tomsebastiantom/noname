import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNull,
  lte,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError, StorageError, ValidationError } from "../../../kernel/errors/domain-error";
import { containsLikePattern } from "../../../kernel/sql/like";
import type {
  StateMachineDefinition,
  StateMachineInstanceDTO,
  StateMachineStorage,
  StateMachineVersionLifecycle,
  StateMachineVersionRecord,
  TransitionRecord,
} from "../ports";
import {
  stateMachineInstances,
  stateMachines,
  stateMachineTransitions,
  stateMachineVersions,
} from "../schema";

const CONTEXT_KEY = /^[A-Za-z][A-Za-z0-9_]{0,62}$/;

export function createPostgresStateMachineStorage(db: Database): StateMachineStorage {
  return {
    async findDefinition(orgId, name, version) {
      if (version !== undefined) {
        const [row] = await db
          .select()
          .from(stateMachineVersions)
          .where(
            and(
              eq(stateMachineVersions.orgId, orgId),
              eq(stateMachineVersions.type, name),
              eq(stateMachineVersions.version, version),
            ),
          );
        if (row) return mapDefinitionVersion(row);
        // Legacy instance pinned before version rows existed: fall back to the current definition rather
        // than refusing to transition. The pin starts holding as soon as the definition is next saved.
      }

      const [row] = await db
        .select()
        .from(stateMachines)
        .where(and(eq(stateMachines.orgId, orgId), eq(stateMachines.type, name)));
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
        .from(stateMachines)
        .where(and(eq(stateMachines.orgId, orgId), eq(stateMachines.type, definition.name)));

      // Identical writes (seed re-runs) must not create a version per run.
      if (current && JSON.stringify(current.definition) === JSON.stringify(stored)) {
        return mapDefinition(current);
      }

      const nextVersion = (current?.version ?? 0) + 1;

      await db
        .insert(stateMachineVersions)
        // `status`/`created_by`/`published_at` are omitted on purpose: the column default is `draft`, and only the
        // publish action moves the lifecycle (RFC-WORKFLOW-008 D1). A definition save is never a publish.
        .values({ orgId, type: definition.name, version: nextVersion, definition: stored })
        .onConflictDoNothing();

      const [row] = await db
        .insert(stateMachines)
        .values({ orgId, type: definition.name, definition: stored, version: nextVersion })
        .onConflictDoUpdate({
          target: [stateMachines.orgId, stateMachines.type],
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
    async listDefinitions(orgId, page) {
      const position = page.position;
      const rows = await db
        .select()
        .from(stateMachines)
        .where(
          and(
            eq(stateMachines.orgId, orgId),
            position
              ? sql`(${stateMachines.type}, ${stateMachines.version}) > (${position[0]}, ${position[1]}::int)`
              : undefined,
          ),
        )
        .orderBy(asc(stateMachines.type), asc(stateMachines.version))
        .limit(page.limit + 1);
      return rows.map(mapDefinition);
    },

    async createInstance(orgId, stateMachine, initialState, context, typeVersion) {
      const [row] = await db
        .insert(stateMachineInstances)
        .values({
          orgId,
          stateMachine,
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
        .from(stateMachineInstances)
        .where(and(eq(stateMachineInstances.orgId, orgId), eq(stateMachineInstances.id, id)));
      return row ? mapInstance(row) : null;
    },
    async commitTransition(instance, expectedRevision, event, result, params) {
      if (!result.success) throw new StorageError("Only successful transitions may be committed");
      return db.transaction(async (tx) => {
        const [row] = await tx
          .update(stateMachineInstances)
          .set({
            currentState: instance.currentState,
            context: instance.context,
            revision: expectedRevision + 1,
            updated_at: new Date(),
          })
          .where(
            and(
              eq(stateMachineInstances.orgId, instance.orgId),
              eq(stateMachineInstances.id, instance.id),
              eq(stateMachineInstances.revision, expectedRevision),
            ),
          )
          .returning();
        if (!row) {
          throw new ConflictError("Aggregate instance revision is stale", {
            expectedRevision,
          });
        }
        await tx.insert(stateMachineTransitions).values({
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
        .update(stateMachineTransitions)
        .set({ publishedAt: new Date() })
        .where(
          and(
            eq(stateMachineTransitions.instanceId, instanceId),
            eq(stateMachineTransitions.revision, revision),
            isNull(stateMachineTransitions.publishedAt),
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
        .from(stateMachineTransitions)
        .where(
          and(
            isNull(stateMachineTransitions.publishedAt),
            eq(stateMachineTransitions.success, "true"),
            lte(stateMachineTransitions.created_at, olderThan),
          ),
        )
        .orderBy(stateMachineTransitions.created_at, stateMachineTransitions.id)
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
    async listInstancePage(orgId, scope, page) {
      const position = page.position;
      const viewer = scope.viewerUserId?.trim();
      const cartType = scope.cartStateMachine;
      // The visibility predicate is the SQL form of the single-cart rule: a cart is visible only
      // to its owner, or (when unowned) to a signed-in viewer it is an unclaimed guest cart.
      const visibility = cartType
        ? viewer
          ? or(
              ne(stateMachineInstances.stateMachine, cartType),
              sql`(
                (jsonb_typeof(${stateMachineInstances.context}->'ownerUserId') = 'string'
                  AND ${stateMachineInstances.context}->>'ownerUserId' = ${viewer})
                OR (
                  (${stateMachineInstances.context}->'ownerUserId' IS NULL
                    OR ${stateMachineInstances.context}->'ownerUserId' IN
                      ('null'::jsonb, '""'::jsonb, 'false'::jsonb, '0'::jsonb))
                  AND ${stateMachineInstances.context}->'guest' = 'true'::jsonb
                )
              )`,
            )!
          : ne(stateMachineInstances.stateMachine, cartType)
        : undefined;
      const rows = await db
        .select({
          row: stateMachineInstances,
          cursorSortAt: sql<string>`((extract(epoch from (${stateMachineInstances.created_at} AT TIME ZONE 'UTC')) * 1000000)::bigint)::text`,
        })
        .from(stateMachineInstances)
        .where(
          and(
            eq(stateMachineInstances.orgId, orgId),
            visibility,
            position
              ? sql`(${stateMachineInstances.created_at}, ${stateMachineInstances.id}) < (
                  timestamp '1970-01-01 00:00:00' + (${position[0]}::bigint * interval '1 microsecond'),
                  ${position[1]}::uuid
                )`
              : undefined,
          ),
        )
        .orderBy(desc(stateMachineInstances.created_at), desc(stateMachineInstances.id))
        .limit(page.limit + 1);
      return rows.map(({ row, cursorSortAt }) => ({ ...mapInstance(row), cursorSortAt }));
    },
    async searchInstances(orgId, query, page) {
      const conditions: SQL[] = [eq(stateMachineInstances.orgId, orgId)];
      if (query.stateMachine)
        conditions.push(eq(stateMachineInstances.stateMachine, query.stateMachine));
      if (query.states?.length)
        conditions.push(inArray(stateMachineInstances.currentState, query.states));
      if (query.createdAfter)
        conditions.push(sql`${stateMachineInstances.created_at} >= ${query.createdAfter}`);
      if (query.createdBefore)
        conditions.push(sql`${stateMachineInstances.created_at} <= ${query.createdBefore}`);
      if ((query.contextDateAfter || query.contextDateBefore) && !query.contextDateField) {
        throw new ValidationError("contextDateField", "required with context date bounds");
      }
      if (query.contextDateField) validateContextKey(query.contextDateField);
      const contextDateExpression = query.contextDateField
        ? sql`CASE
            WHEN ${stateMachineInstances.context}->>${query.contextDateField} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]+)?(Z|[+-][0-9]{2}:[0-9]{2})$'
            THEN (${stateMachineInstances.context}->>${query.contextDateField})::timestamptz
            ELSE ${stateMachineInstances.created_at} AT TIME ZONE 'UTC'
          END`
        : null;
      if (query.contextDateAfter && contextDateExpression)
        conditions.push(sql`${contextDateExpression} >= ${query.contextDateAfter}`);
      if (query.contextDateBefore && contextDateExpression)
        conditions.push(sql`${contextDateExpression} <= ${query.contextDateBefore}`);

      const contextExists = query.contextExists ?? [];
      if (contextExists.length > 10) throw new ValidationError("contextExists", "too many filters");
      for (const key of contextExists) {
        validateContextKey(key);
        conditions.push(sql`${stateMachineInstances.context} ? ${key}`);
      }

      const contextEquals = query.contextEquals ?? {};
      const equalityEntries = Object.entries(contextEquals);
      if (equalityEntries.length > 10)
        throw new ValidationError("contextEquals", "too many filters");
      for (const [key, value] of equalityEntries) {
        validateContextKey(key);
        conditions.push(sql`${stateMachineInstances.context}->>${key} = ${String(value)}`);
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
              (value) => sql`${stateMachineInstances.context}->>${key} = ${String(value)}`,
            ),
          )!,
        );
      }

      const search = query.search?.trim();
      if (search) {
        if (search.length > 200)
          throw new ValidationError("search", "must be at most 200 characters");
        const pattern = containsLikePattern(search);
        const fields = (query.searchContextFields ?? []).slice(0, 8);
        for (const field of fields) validateContextKey(field);
        const searchConditions: SQL[] = [
          sql`${stateMachineInstances.id}::text ILIKE ${pattern} ESCAPE '\\'`,
        ];
        for (const field of fields) {
          searchConditions.push(
            sql`${stateMachineInstances.context}->>${field} ILIKE ${pattern} ESCAPE '\\'`,
          );
        }
        conditions.push(or(...searchConditions)!);
      }

      const position = page.position;
      if (position) {
        // Self-contained row-value keyset over the exact sort expression. The boundary values come
        // from the authenticated cursor, never from re-reading a row that may have been deleted.
        conditions.push(
          contextDateExpression
            ? sql`(${contextDateExpression}, ${stateMachineInstances.id}) < (
                timestamptz 'epoch' + (${position[0]}::bigint * interval '1 microsecond'),
                ${position[1]}::uuid
              )`
            : sql`(${stateMachineInstances.created_at}, ${stateMachineInstances.id}) < (
                timestamp '1970-01-01 00:00:00' + (${position[0]}::bigint * interval '1 microsecond'),
                ${position[1]}::uuid
              )`,
        );
      }

      const rows = await db
        .select({
          row: stateMachineInstances,
          cursorSortAt: contextDateExpression
            ? sql<string>`((extract(epoch from ${contextDateExpression}) * 1000000)::bigint)::text`
            : sql<string>`((extract(epoch from (${stateMachineInstances.created_at} AT TIME ZONE 'UTC')) * 1000000)::bigint)::text`,
        })
        .from(stateMachineInstances)
        .where(and(...conditions))
        .orderBy(
          ...(contextDateExpression
            ? [desc(contextDateExpression), desc(stateMachineInstances.id)]
            : [desc(stateMachineInstances.created_at), desc(stateMachineInstances.id)]),
        )
        .limit(page.limit + 1);
      return rows.map(({ row, cursorSortAt }) => ({ ...mapInstance(row), cursorSortAt }));
    },

    async logTransition(instanceId, event, result, params) {
      await db.insert(stateMachineTransitions).values({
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
        .from(stateMachineTransitions)
        .where(eq(stateMachineTransitions.instanceId, instanceId))
        .limit(200);
      return rows.map(mapTransition);
    },
  };
}

/**
 * Count live state machine instances pinned to one definition version (round 2, P1-3).
 *
 * The workflows domain's retirement answer needs this number and must not learn this table's name, so it satisfies the
 * structural `StateMachineInstancePinnedCounts` port and is injected by composition.
 *
 * `terminalStates` are the definition's `final` states: an instance sitting in one of them will never transition again, so
 * counting it as "stranded by a retirement" would be a false alarm on every completed order. The caller reads them from the
 * definition version it already loaded (`state-machine-version-map.ts`), which is why this function does not parse definitions
 * itself.
 */
export function createStateMachineInstancePinnedCounter(db: Database) {
  return {
    async countPinnedTo(
      orgId: string,
      stateMachine: string,
      version: number,
      terminalStates: readonly string[],
    ): Promise<number> {
      const predicates = [
        eq(stateMachineInstances.orgId, orgId),
        eq(stateMachineInstances.stateMachine, stateMachine),
        eq(stateMachineInstances.typeVersion, version),
      ];
      if (terminalStates.length > 0) {
        predicates.push(notInArray(stateMachineInstances.currentState, [...terminalStates]));
      }
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(stateMachineInstances)
        .where(and(...predicates));
      return row?.count ?? 0;
    },
  };
}

function validateContextKey(key: string): void {
  if (!CONTEXT_KEY.test(key)) throw new ValidationError("context field", "invalid field name");
}

function mapDefinition(row: typeof stateMachines.$inferSelect): StateMachineDefinition {
  const def = row.definition as StateMachineDefinition;
  return { name: row.type, initial: def.initial, states: def.states, version: row.version };
}

/**
 * One definition **version** as the RFC-006 translation needs it (RFC-WORKFLOW-006 §7 step 2).
 *
 * Structurally an `CompilationSource` (`domains/workflows/compile-plan-build.ts`) and declared here without importing that
 * module: the runtime domain owns this table, the workflows domain consumes the shape, and neither should import the
 * other's source to state a row. The workflows test asserts the assignability, which is what keeps the two spellings in
 * step without a dependency (the same arrangement `contract-compat.ts` uses for the instance DTO).
 */
export interface StateMachineVersionRowSource {
  orgId: string;
  name: string;
  version: number;
  definition: StateMachineDefinition;
}

/** How many definition versions one read may return. The translation is a dry run over a tenant's history, not a scan of the world. */
export const STATE_MACHINE_VERSION_READ_LIMIT = 1000;

/**
 * The **publish** read/write path over `state_machine_versions` (RFC-WORKFLOW-008 D1).
 *
 * Deliberately not part of `createPostgresStateMachineStorage`: the engine loads definitions and never needs a version's
 * lifecycle, so keeping the two apart means a test double that serves transitions does not have to model publish rows,
 * and the publish action depends on exactly the two columns it moves.
 *
 * `findVersion` resolves the **head** version from `state_machines.version` (the row a new instance pins), not from the
 * highest stored version: the head pointer and the history are written together by `saveDefinition`, and the pointer is
 * what "publish the current definition" means. It answers `null` when the version row does not exist — the history is the
 * only input a compile may use.
 */
export function createStateMachineVersionLifecycle(db: Database): StateMachineVersionLifecycle {
  return {
    async findVersion(orgId, name, version) {
      let target = version;
      if (target === undefined) {
        const [head] = await db
          .select({ version: stateMachines.version })
          .from(stateMachines)
          .where(and(eq(stateMachines.orgId, orgId), eq(stateMachines.type, name)));
        if (!head) return null;
        target = head.version;
      }
      const [row] = await db
        .select()
        .from(stateMachineVersions)
        .where(
          and(
            eq(stateMachineVersions.orgId, orgId),
            eq(stateMachineVersions.type, name),
            eq(stateMachineVersions.version, target),
          ),
        );
      return row ? mapVersionRecord(row) : null;
    },

    async markVersionPublished(orgId, name, version, actorId, at) {
      const [row] = await db
        .update(stateMachineVersions)
        .set({ status: "published", created_by: actorId, published_at: at })
        .where(
          and(
            eq(stateMachineVersions.orgId, orgId),
            eq(stateMachineVersions.type, name),
            eq(stateMachineVersions.version, version),
          ),
        )
        .returning();
      if (!row) {
        throw new StorageError(
          `Failed to publish state machine version ${name} v${version} for org ${orgId}`,
        );
      }
      return mapVersionRecord(row);
    },
  };
}

function mapVersionRecord(
  row: typeof stateMachineVersions.$inferSelect,
): StateMachineVersionRecord {
  return {
    orgId: row.orgId,
    name: row.type,
    version: row.version,
    definition: mapDefinitionVersion(row),
    // The column is text with a `draft` default; the only value publish writes is `published`.
    status: row.status === "published" ? "published" : "draft",
    createdBy: row.created_by ?? null,
    publishedAt: row.published_at ?? null,
  };
}

/**
 * The **real read** the estate translation plan runs over: `state_machine_versions`, every version, ordered by name and then
 * version ascending.
 *
 * The ordering is part of the contract, not a convenience: `planCompilationCompilations` is a running ledger that decides v2
 * against what it already decided for v1, and an instance pinned to v1 must be migrated before the head. The table is
 * append-only and already unique on `(org_id, name, version)`, so repeating the read is safe at any point.
 *
 * `STATE_MACHINE_VERSION_READ_LIMIT` is a bound, not a page: exceeding it means the tenant's history is larger than a single
 * dry run should summarise, and the count is returned so the caller can see it was truncated rather than silently plan
 * for part of the estate.
 */
export function createStateMachineVersionReader(db: Database) {
  return {
    async listStateMachineVersions(
      orgId: string,
      limit: number = STATE_MACHINE_VERSION_READ_LIMIT,
    ): Promise<{ rows: StateMachineVersionRowSource[]; truncated: boolean }> {
      if (!Number.isInteger(limit) || limit < 1 || limit > STATE_MACHINE_VERSION_READ_LIMIT) {
        throw new ValidationError(
          "limit",
          `must be an integer between 1 and ${STATE_MACHINE_VERSION_READ_LIMIT}`,
        );
      }
      const rows = await db
        .select()
        .from(stateMachineVersions)
        .where(eq(stateMachineVersions.orgId, orgId))
        .orderBy(stateMachineVersions.type, stateMachineVersions.version)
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
  row: typeof stateMachineVersions.$inferSelect,
): StateMachineDefinition {
  const def = row.definition as StateMachineDefinition;
  return { name: row.type, initial: def.initial, states: def.states, version: row.version };
}

function mapInstance(row: typeof stateMachineInstances.$inferSelect): StateMachineInstanceDTO {
  return {
    id: row.id,
    orgId: row.orgId,
    stateMachine: row.stateMachine,
    currentState: row.currentState,
    context: (row.context || {}) as Record<string, unknown>,
    revision: row.revision,
    typeVersion: row.typeVersion,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTransition(row: typeof stateMachineTransitions.$inferSelect): TransitionRecord {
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
