import {
  and,
  count as rowCount,
  desc,
  eq,
  getTableColumns,
  gte,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { ConflictError, StorageError } from "../../../kernel/errors/domain-error";
import { translatePostgresError } from "../../../kernel/errors/postgres-errors";
import { containsLikePattern } from "../../../kernel/sql/like";
import { normalizeFlagFilters } from "../filtering";
import { valuesEqual } from "../canonical-value";
import { createFlagOffValue, validateTargeting } from "../flag-validation";
import type {
  EvaluationRecord,
  FlagDTO,
  FlagFilters,
  FlagRevisionAction,
  FlagRevisionRecord,
  FlagStorage,
  HistoryActor,
  HistoryChange,
  ResourceOwner,
} from "../ports";
import { flagEvaluations, flagRevisions, flags } from "../schema";

type FlagTx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type FlagSnapshot = {
  key: string;
  type: FlagDTO["type"];
  description: string;
  defaultValue: unknown;
  offValue: unknown;
  targeting: FlagDTO["targeting"];
  status: FlagDTO["status"];
  schemaId: string | null;
  variantId: string | null;
  owner: ResourceOwner | null;
};

/** Default page for evaluation history (the read had no LIMIT). */
const EVALUATION_LIST_LIMIT = 500;

/** Every list, count and search read derives its predicates from this one builder. */
function flagFilterConditions(orgId: string, filters: FlagFilters) {
  const normalized = normalizeFlagFilters(filters);
  const conditions = [eq(flags.orgId, orgId)];
  if (normalized.status) conditions.push(eq(flags.status, normalized.status));
  if (normalized.serving === true) {
    conditions.push(inArray(flags.status, ["active", "inactive"]));
  } else if (normalized.serving === false) {
    conditions.push(eq(flags.status, "archived"));
  }
  if (normalized.type) conditions.push(eq(flags.type, normalized.type));
  if (normalized.schemaId !== undefined) {
    conditions.push(
      normalized.schemaId === null
        ? isNull(flags.schemaId)
        : eq(flags.schemaId, normalized.schemaId),
    );
  }
  if (normalized.q) {
    const pattern = containsLikePattern(normalized.q);
    const search = or(
      sql`${flags.key} ILIKE ${pattern} ESCAPE '\\'`,
      sql`${flags.description} ILIKE ${pattern} ESCAPE '\\'`,
    );
    if (search) conditions.push(search);
  }
  return conditions;
}

function servingFlagConditions(orgId: string) {
  return [eq(flags.orgId, orgId), inArray(flags.status, ["active", "inactive"])];
}

function snapshotFromRow(row: typeof flags.$inferSelect): FlagSnapshot {
  const owner =
    (row.ownerType === "user" || row.ownerType === "team") && row.ownerId
      ? { type: row.ownerType as "user" | "team", id: row.ownerId }
      : null;
  return {
    key: row.key,
    type: row.type,
    description: row.description,
    defaultValue: row.defaultValue,
    offValue: row.offValue,
    targeting: row.targeting as unknown as FlagDTO["targeting"],
    status: row.status,
    schemaId: row.schemaId ?? null,
    variantId: row.variantId ?? null,
    owner,
  };
}

function changesBetween(before: FlagSnapshot | null, after: FlagSnapshot): HistoryChange[] {
  const fields: Array<keyof FlagSnapshot> = [
    "key",
    "type",
    "description",
    "defaultValue",
    "offValue",
    "targeting",
    "status",
    "schemaId",
    "variantId",
    "owner",
  ];
  return fields
    .filter((field) => !valuesEqual(before?.[field] ?? null, after[field]))
    .map((field) => ({
      field,
      before: before ? (before[field] ?? null) : null,
      after: after[field],
    }));
}

function actorOwner(actor: HistoryActor): ResourceOwner | null {
  return actor.type === "human" ? { type: "user", id: actor.id } : null;
}

async function appendFlagRevision(
  tx: FlagTx,
  input: {
    orgId: string;
    flagId: string;
    revision: number;
    action: FlagRevisionAction;
    actor: HistoryActor;
    changes: HistoryChange[];
    snapshot: FlagSnapshot;
  },
): Promise<void> {
  await tx.insert(flagRevisions).values({
    orgId: input.orgId,
    flagId: input.flagId,
    revision: input.revision,
    action: input.action,
    actorType: input.actor.type,
    actorId: input.actor.id,
    changes: input.changes,
    snapshot: input.snapshot as unknown as Record<string, unknown>,
  });
}

export function createPostgresFlagStorage(db: Database): FlagStorage {
  return {
    async create(orgId, input, actor = { type: "service", id: "system" }) {
      const owner = actorOwner(actor);
      const write = db.transaction(async (tx) => {
        const [row] = await tx
          .insert(flags)
          .values({
            orgId,
            key: input.key,
            type: input.type,
            description: input.description || "",
            defaultValue: input.defaultValue as Record<string, unknown>,
            offValue: createFlagOffValue(input.type, input.defaultValue, input.offValue),
            targeting: input.targeting as unknown as Record<string, unknown>[],
            schemaId: input.schemaId,
            variantId: input.variantId,
            ownerType: owner?.type ?? null,
            ownerId: owner?.id ?? null,
          })
          .returning();
        if (!row) throw new StorageError("Failed to create flag");
        const snapshot = snapshotFromRow(row);
        await appendFlagRevision(tx, {
          orgId,
          flagId: row.id,
          revision: row.revision,
          action: "created",
          actor,
          changes: changesBetween(null, snapshot),
          snapshot,
        });
        return mapFlag(row);
      });
      return write.catch((error: unknown) => {
        throw translatePostgresError(error, { orgId, key: input.key });
      });
    },

    async findById(orgId, id) {
      const [row] = await db
        .select()
        .from(flags)
        .where(and(eq(flags.orgId, orgId), eq(flags.id, id)));
      return row ? mapFlag(row) : null;
    },

    async findByKey(orgId, key) {
      const [row] = await db
        .select()
        .from(flags)
        .where(and(eq(flags.orgId, orgId), eq(flags.key, key)));
      return row ? mapFlag(row) : null;
    },

    async listPage(orgId, filters, page) {
      const conditions = flagFilterConditions(orgId, filters);
      if (page.position) {
        conditions.push(
          sql`(${flags.key}, ${flags.id}) > (${page.position[0]}::text, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(flags)
        .where(and(...conditions))
        .orderBy(flags.key, flags.id)
        .limit(page.limit + 1);
      return rows.map(mapFlag);
    },

    async count(orgId, filters) {
      const [row] = await db
        .select({ total: rowCount() })
        .from(flags)
        .where(and(...flagFilterConditions(orgId, filters)));
      return Number(row?.total ?? 0);
    },

    async listServing(orgId) {
      const rows = await db
        .select()
        .from(flags)
        .where(and(...servingFlagConditions(orgId)))
        .orderBy(flags.key, flags.id);
      return rows.map(mapFlag);
    },

    async listServingByKeys(orgId, keys) {
      if (keys.length === 0) return [];
      const rows = await db
        .select()
        .from(flags)
        .where(and(...servingFlagConditions(orgId), inArray(flags.key, [...new Set(keys)])))
        .orderBy(flags.key, flags.id);
      return rows.map(mapFlag);
    },

    async update(orgId, id, input, actor = { type: "service", id: "system" }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(flags)
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .for("update");
        if (!existing) throw new StorageError("Failed to update flag");
        const before = snapshotFromRow(existing);
        const after: FlagSnapshot = {
          ...before,
          description: input.description ?? before.description,
          defaultValue: input.defaultValue === undefined ? before.defaultValue : input.defaultValue,
          offValue: input.offValue === undefined ? before.offValue : input.offValue,
          targeting: input.targeting ?? before.targeting,
          status: input.status ?? before.status,
          schemaId: "schemaId" in input ? (input.schemaId ?? null) : before.schemaId,
          variantId: "variantId" in input ? (input.variantId ?? null) : before.variantId,
        };
        const changes = changesBetween(before, after);
        if (changes.length === 0) return mapFlag(existing);
        const [row] = await tx
          .update(flags)
          .set({
            description: after.description,
            defaultValue: after.defaultValue as Record<string, unknown>,
            offValue: after.offValue,
            targeting: after.targeting as unknown as Record<string, unknown>[],
            status: after.status,
            schemaId: after.schemaId,
            variantId: after.variantId,
            revision: existing.revision + 1,
            updated_at: new Date(),
          })
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .returning();
        if (!row) throw new StorageError("Failed to update flag");
        await appendFlagRevision(tx, {
          orgId,
          flagId: id,
          revision: row.revision,
          action: "updated",
          actor,
          changes,
          snapshot: snapshotFromRow(row),
        });
        return mapFlag(row);
      });
    },

    async archive(orgId, id, actor = { type: "service", id: "system" }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(flags)
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .for("update");
        if (!existing) throw new StorageError("Failed to update flag");
        if (existing.status === "archived") return mapFlag(existing);
        if (existing.status === "active") {
          throw new ConflictError("Turn the flag off before archiving it", {
            flagId: id,
            status: existing.status,
          });
        }
        const [row] = await tx
          .update(flags)
          .set({ status: "archived", revision: existing.revision + 1, updated_at: new Date() })
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .returning();
        if (!row) throw new StorageError("Failed to update flag");
        await appendFlagRevision(tx, {
          orgId,
          flagId: id,
          revision: row.revision,
          action: "archived",
          actor,
          changes: changesBetween(snapshotFromRow(existing), snapshotFromRow(row)),
          snapshot: snapshotFromRow(row),
        });
        return mapFlag(row);
      });
    },

    async unarchive(orgId, id, actor = { type: "service", id: "system" }) {
      return db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(flags)
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .for("update");
        if (!existing) throw new StorageError("Failed to update flag");
        if (existing.status !== "archived") {
          throw new ConflictError("Only an archived flag can be unarchived", {
            flagId: id,
            status: existing.status,
          });
        }
        const [row] = await tx
          .update(flags)
          .set({ status: "inactive", revision: existing.revision + 1, updated_at: new Date() })
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .returning();
        if (!row) throw new StorageError("Failed to update flag");
        await appendFlagRevision(tx, {
          orgId,
          flagId: id,
          revision: row.revision,
          action: "unarchived",
          actor,
          changes: changesBetween(snapshotFromRow(existing), snapshotFromRow(row)),
          snapshot: snapshotFromRow(row),
        });
        return mapFlag(row);
      });
    },

    async changeOwner(orgId, id, owner, actor = { type: "service", id: "system" }) {
      await db.transaction(async (tx) => {
        const [existing] = await tx
          .select()
          .from(flags)
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .for("update");
        if (!existing) throw new StorageError("Failed to update flag");
        const before = snapshotFromRow(existing);
        const after = { ...before, owner };
        const changes = changesBetween(before, after);
        if (changes.length === 0) return;
        const [row] = await tx
          .update(flags)
          .set({
            ownerType: owner?.type ?? null,
            ownerId: owner?.id ?? null,
            revision: existing.revision + 1,
            updated_at: new Date(),
          })
          .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
          .returning();
        if (!row) throw new StorageError("Failed to update flag");
        await appendFlagRevision(tx, {
          orgId,
          flagId: id,
          revision: row.revision,
          action: "owner_changed",
          actor,
          changes,
          snapshot: snapshotFromRow(row),
        });
      });
    },

    async recordEvaluation(record) {
      await this.recordEvaluations([record]);
    },

    async recordEvaluations(records) {
      if (records.length === 0) return;
      await db.insert(flagEvaluations).values(
        records.map((record) => ({
          flagId: record.flagId,
          orgId: record.orgId,
          // Preserve old rows in the archived column; new records never store subject keys or hashes.
          legacyContextHash: null,
          subjectKind: record.subjectKind,
          value: record.value as Record<string, unknown>,
          matchedRule: record.matchedRule,
          reason: record.reason,
          schemaId: record.schemaId,
          variantId: record.variantId,
          flagRevision: record.flagRevision,
          evaluated_at: record.evaluatedAt,
        })),
      );
    },

    async deleteEvaluationsOlderThan(cutoff) {
      // `.returning()` so the caller can report how many rows went; the predicate is supported by
      // the `flag_evals_evaluated_at` index rather than a sequential scan.
      const deleted = await db
        .delete(flagEvaluations)
        .where(lt(flagEvaluations.evaluated_at, cutoff))
        .returning({ id: flagEvaluations.id });
      return deleted.length;
    },

    async listEvaluations(flagId, filters = {}) {
      const conditions = [eq(flagEvaluations.flagId, flagId)];
      if (filters.from) conditions.push(gte(flagEvaluations.evaluated_at, filters.from));
      if (filters.to) conditions.push(lte(flagEvaluations.evaluated_at, filters.to));
      if (filters.subjectKind)
        conditions.push(eq(flagEvaluations.subjectKind, filters.subjectKind));
      const rows = await db
        .select()
        .from(flagEvaluations)
        .where(and(...conditions))
        .orderBy(desc(flagEvaluations.evaluated_at))
        .limit(EVALUATION_LIST_LIMIT);
      return rows.map(mapEvaluation);
    },

    async listEvaluationsPage(flagId, filters, page) {
      const conditions = [eq(flagEvaluations.flagId, flagId)];
      if (filters.from) conditions.push(gte(flagEvaluations.evaluated_at, filters.from));
      if (filters.to) conditions.push(lte(flagEvaluations.evaluated_at, filters.to));
      if (filters.subjectKind)
        conditions.push(eq(flagEvaluations.subjectKind, filters.subjectKind));
      if (page.position) {
        conditions.push(
          sql`(${flagEvaluations.evaluated_at}, ${flagEvaluations.id}) < (${page.position[0]}::timestamp, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select({
          ...getTableColumns(flagEvaluations),
          cursorEvaluatedAt: sql<string>`to_char(${flagEvaluations.evaluated_at}, 'YYYY-MM-DD"T"HH24:MI:SS.US')`,
        })
        .from(flagEvaluations)
        .where(and(...conditions))
        .orderBy(desc(flagEvaluations.evaluated_at), desc(flagEvaluations.id))
        .limit(page.limit + 1);
      return rows.map((row) => ({
        ...mapEvaluation(row),
        cursorEvaluatedAt: row.cursorEvaluatedAt,
      }));
    },

    async listRevisionsPage(orgId, flagId, filters, page) {
      const conditions = [eq(flagRevisions.orgId, orgId), eq(flagRevisions.flagId, flagId)];
      if (filters.from) conditions.push(gte(flagRevisions.created_at, filters.from));
      if (filters.to) conditions.push(lte(flagRevisions.created_at, filters.to));
      if (filters.actor) conditions.push(eq(flagRevisions.actorId, filters.actor));
      if (filters.action) conditions.push(eq(flagRevisions.action, filters.action));
      if (filters.changedField) {
        conditions.push(
          sql`EXISTS (
            SELECT 1 FROM jsonb_array_elements(${flagRevisions.changes}) AS c
            WHERE c->>'field' = ${filters.changedField}
          )`,
        );
      }
      if (page.position) {
        conditions.push(
          sql`(${flagRevisions.revision}, ${flagRevisions.id}) < (${page.position[0]}::int, ${page.position[1]}::uuid)`,
        );
      }
      const rows = await db
        .select()
        .from(flagRevisions)
        .where(and(...conditions))
        .orderBy(desc(flagRevisions.revision), desc(flagRevisions.id))
        .limit(page.limit + 1);
      return rows.map(mapFlagRevision);
    },

    async getLifecycle(orgId, flagId, now) {
      const [row] = await db
        .select({
          status: flags.status,
          ownerType: flags.ownerType,
          ownerId: flags.ownerId,
          createdAt: flags.created_at,
        })
        .from(flags)
        .where(and(eq(flags.orgId, orgId), eq(flags.id, flagId)))
        .limit(1);
      if (!row) return null;
      const windowDays = 30;
      const windowStart = new Date(now.getTime() - windowDays * 24 * 60 * 60 * 1000);
      const [recent] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(flagEvaluations)
        .where(
          and(
            eq(flagEvaluations.orgId, orgId),
            eq(flagEvaluations.flagId, flagId),
            gte(flagEvaluations.evaluated_at, windowStart),
          ),
        );
      const [latest] = await db
        .select({ at: sql<Date | null>`max(${flagEvaluations.evaluated_at})` })
        .from(flagEvaluations)
        .where(and(eq(flagEvaluations.orgId, orgId), eq(flagEvaluations.flagId, flagId)));
      const lastUsedAt = latest?.at ?? null;
      const archived = row.status === "archived";
      const owner =
        (row.ownerType === "user" || row.ownerType === "team") && row.ownerId
          ? { type: row.ownerType as "user" | "team", id: row.ownerId }
          : null;
      const reasons: Array<
        "owner_missing" | "unused_for_period" | "never_published" | "not_updated_for_period"
      > = [];
      if (!archived) {
        if (!owner) reasons.push("owner_missing");
        if (
          row.createdAt.getTime() < now.getTime() - windowDays * 24 * 60 * 60 * 1000 &&
          (!lastUsedAt || lastUsedAt.getTime() < windowStart.getTime())
        ) {
          reasons.push("unused_for_period");
        }
      }
      return {
        owner,
        archived,
        usage: {
          signal: "evaluation" as const,
          windowDays,
          count: recent?.count ?? 0,
          lastUsedAt,
        },
        stale: { isStale: reasons.length > 0, reasons },
      };
    },
  };
}

function mapFlag(row: typeof flags.$inferSelect): FlagDTO {
  validateTargeting(row.targeting);
  return {
    id: row.id,
    orgId: row.orgId,
    key: row.key,
    type: row.type,
    description: row.description,
    defaultValue: row.defaultValue,
    offValue: row.offValue,
    targeting: row.targeting as unknown as FlagDTO["targeting"],
    status: row.status,
    schemaId: row.schemaId ?? null,
    variantId: row.variantId ?? null,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapEvaluation(row: typeof flagEvaluations.$inferSelect): EvaluationRecord {
  return {
    id: row.id,
    flagId: row.flagId,
    orgId: row.orgId,
    subjectKind:
      row.subjectKind === "account" || row.subjectKind === "session" || row.subjectKind === "global"
        ? row.subjectKind
        : null,
    value: row.value,
    matchedRule: row.matchedRule as number | null,
    reason: row.reason,
    schemaId: row.schemaId ?? null,
    variantId: row.variantId ?? null,
    flagRevision: row.flagRevision ?? null,
    evaluatedAt: row.evaluated_at,
  };
}

function mapFlagRevision(row: typeof flagRevisions.$inferSelect): FlagRevisionRecord {
  return {
    id: row.id,
    orgId: row.orgId,
    flagId: row.flagId,
    revision: row.revision,
    action: row.action as FlagRevisionAction,
    actor: { type: row.actorType, id: row.actorId },
    changes: row.changes as HistoryChange[],
    snapshot: row.snapshot as Record<string, unknown>,
    createdAt: row.created_at,
  };
}
