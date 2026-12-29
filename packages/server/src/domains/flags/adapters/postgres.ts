import {
  and,
  count as rowCount,
  desc,
  eq,
  getTableColumns,
  gte,
  ilike,
  inArray,
  lt,
  lte,
  or,
  sql,
} from "drizzle-orm";
import type { Database } from "../../../drizzle";
import { StorageError } from "../../../kernel/errors/domain-error";
import { translatePostgresError } from "../../../kernel/errors/postgres-errors";
import { flagSearchPattern, normalizeFlagFilters } from "../filtering";
import { validateTargeting } from "../flag-validation";
import type { EvaluationRecord, FlagDTO, FlagFilters, FlagStorage } from "../ports";
import { flagEvaluations, flags } from "../schema";

/** Default page for evaluation history (the read had no LIMIT). */
const EVALUATION_LIST_LIMIT = 500;

/** Every list, count and search read derives its predicates from this one builder. */
function flagFilterConditions(orgId: string, filters: FlagFilters) {
  const normalized = normalizeFlagFilters(filters);
  const conditions = [eq(flags.orgId, orgId)];
  if (normalized.status) conditions.push(eq(flags.status, normalized.status));
  if (normalized.type) conditions.push(eq(flags.type, normalized.type));
  if (normalized.schemaId !== undefined) {
    conditions.push(
      eq(
        flags.schemaId,
        normalized.schemaId === null ? (null as unknown as string) : normalized.schemaId,
      ),
    );
  }
  if (normalized.q) {
    const pattern = flagSearchPattern(normalized.q);
    const search = or(ilike(flags.key, pattern), ilike(flags.description, pattern));
    if (search) conditions.push(search);
  }
  return conditions;
}

function activeFlagConditions(orgId: string) {
  return [eq(flags.orgId, orgId), eq(flags.status, "active")];
}

export function createPostgresFlagStorage(db: Database): FlagStorage {
  return {
    async create(orgId, input) {
      const [row] = await db
        .insert(flags)
        .values({
          orgId,
          key: input.key,
          type: input.type,
          description: input.description || "",
          defaultValue: input.defaultValue as Record<string, unknown>,
          targeting: input.targeting as unknown as Record<string, unknown>[],
          schemaId: input.schemaId,
          variantId: input.variantId,
        })
        .returning()
        // (orgId, key) is unique; a duplicate key is a conflict, not a storage fault.
        .catch((error: unknown) => {
          throw translatePostgresError(error, { orgId, key: input.key });
        });
      if (!row) throw new StorageError("Failed to create flag");
      return mapFlag(row);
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

    async listActive(orgId) {
      const rows = await db
        .select()
        .from(flags)
        .where(and(...activeFlagConditions(orgId)))
        .orderBy(flags.key, flags.id);
      return rows.map(mapFlag);
    },

    async listActiveByKeys(orgId, keys) {
      if (keys.length === 0) return [];
      const rows = await db
        .select()
        .from(flags)
        .where(and(...activeFlagConditions(orgId), inArray(flags.key, [...new Set(keys)])))
        .orderBy(flags.key, flags.id);
      return rows.map(mapFlag);
    },

    async update(orgId, id, input) {
      const [row] = await db
        .update(flags)
        .set({
          description: input.description,
          defaultValue: input.defaultValue as Record<string, unknown> | undefined,
          targeting: input.targeting as unknown as Record<string, unknown>[] | undefined,
          status: input.status,
          schemaId: input.schemaId,
          variantId: input.variantId,
          updated_at: new Date(),
        })
        .where(and(eq(flags.orgId, orgId), eq(flags.id, id)))
        .returning();
      if (!row) throw new StorageError("Failed to update flag");
      return mapFlag(row);
    },

    async archive(orgId, id) {
      return this.update(orgId, id, { status: "archived" });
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
    targeting: row.targeting as unknown as FlagDTO["targeting"],
    status: row.status,
    schemaId: row.schemaId ?? null,
    variantId: row.variantId ?? null,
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
    evaluatedAt: row.evaluated_at,
  };
}
