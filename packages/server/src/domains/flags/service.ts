import { ConflictError, ValidationError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { OrgTtlCache } from "../../kernel/runtime/org-ttl-cache";
import { flushEvents } from "../../platform/aggregate-root";
import { FeatureFlag } from "./entity";
import { evaluateFlag, normalizeEvaluationContext, recordEvaluations } from "./evaluation";
import { normalizeFlagFilters } from "./filtering";
import { requireFlag } from "./flag-guards";
import {
  createFlagOffValue,
  normalizeTargeting,
  validateFlagDefaultValue,
  validateFlagKey,
  validateFlagOffValue,
} from "./flag-validation";
import {
  FLAG_EVALUATIONS_CURSOR_KIND,
  FLAG_LIST_CURSOR_KIND,
  FLAG_REVISIONS_CURSOR_KIND,
  flagCursorCodec,
  flagEvaluationFingerprint,
  flagListFingerprint,
  flagRevisionFingerprint,
} from "./pagination";
import type { FlagDTO, FlagService, FlagStorage, HistoryActor, ResourceOwner } from "./ports";

/**
 * Safety TTL for the per-org active-flag cache. Cross-replica invalidation uses the at-most-once
 * Redis event-bus fanout (no outbox/replay). A lost flag-change message can leave another replica
 * serving the prior active-flag roster until the cached entry expires. The TTL is anchored when
 * the roster is stored, so a lost message plus an in-flight load that began before the remote
 * write can extend observed staleness by that load's duration.
 */
const DEFAULT_ACTIVE_FLAG_CACHE_TTL_MS = 30_000;
/** Cap retained active-flag rosters per API process; hot orgs stay through LRU refresh. */
const DEFAULT_ACTIVE_FLAG_CACHE_MAX_ENTRIES = 256;
const SYSTEM_ACTOR: HistoryActor = { type: "service", id: "system" };

function historyActor(actor: HistoryActor | undefined): HistoryActor {
  return actor ?? SYSTEM_ACTOR;
}

export interface FlagServiceOptions {
  cursorCodec?: CursorCodec;
  /** Test seam for the active-flag cache safety TTL; production uses the 30s default. */
  activeFlagCacheTtlMs?: number;
  /** Test seam for the active-flag cache org bound; production uses the 256 default. */
  activeFlagCacheMaxEntries?: number;
  now?: () => number;
}

export type FlagServiceWithCache = FlagService & {
  invalidateActiveFlags(orgId: string): void;
};

export function createFlagService(
  storage: FlagStorage,
  options: FlagServiceOptions = {},
): FlagServiceWithCache {
  const codec = () => options.cursorCodec ?? flagCursorCodec();
  const servingFlags = new OrgTtlCache<FlagDTO[]>({
    load: (orgId) => storage.listServing(orgId),
    ttlMs: options.activeFlagCacheTtlMs ?? DEFAULT_ACTIVE_FLAG_CACHE_TTL_MS,
    maxEntries: options.activeFlagCacheMaxEntries ?? DEFAULT_ACTIVE_FLAG_CACHE_MAX_ENTRIES,
    ...(options.now ? { now: options.now } : {}),
  });
  async function flagsForEvaluation(
    orgId: string,
    flagKeys: string[] | undefined,
  ): Promise<FlagDTO[]> {
    if (flagKeys !== undefined) {
      return flagKeys.length === 0 ? [] : storage.listServingByKeys(orgId, flagKeys);
    }
    return servingFlags.get(orgId);
  }

  return {
    async create(orgId, input, actor) {
      validateFlagKey(input.key);
      validateFlagDefaultValue(input.type, input.defaultValue);
      if (input.offValue !== undefined) validateFlagOffValue(input.type, input.offValue);
      normalizeTargeting(input.targeting);
      const offValue = createFlagOffValue(input.type, input.defaultValue, input.offValue);

      const existing = await storage.findByKey(orgId, input.key);
      if (existing) {
        throw new ConflictError(`Flag with key '${input.key}' already exists`, { key: input.key });
      }

      const flag = FeatureFlag.create(
        orgId,
        input.key,
        input.type,
        input.description || "",
        input.defaultValue,
        offValue,
        input.targeting || [],
        input.schemaId ?? null,
        input.variantId ?? null,
      );

      const saved = await storage.create(
        orgId,
        {
          key: flag.key,
          type: flag.type,
          description: flag.description,
          defaultValue: flag.defaultValue,
          offValue: flag.offValue,
          targeting: flag.targeting,
          schemaId: flag.schemaId,
          variantId: flag.variantId,
        },
        historyActor(actor),
      );
      servingFlags.invalidate(orgId);
      flushEvents(flag);
      return saved;
    },

    async listPage(orgId, filters, page) {
      const normalized = normalizeFlagFilters(filters);
      const rows = await storage.listPage(orgId, normalized, page);
      return pageFromRows(rows, page.limit, (row) => [row.key, row.id] as const, {
        codec: codec(),
        kind: FLAG_LIST_CURSOR_KIND,
        fingerprint: flagListFingerprint(normalized),
      });
    },

    async count(orgId, filters) {
      return storage.count(orgId, normalizeFlagFilters(filters));
    },

    get: (orgId, id) => requireFlag(storage, orgId, id),

    async update(orgId, id, input, actor) {
      const existing = await requireFlag(storage, orgId, id);
      if ((input as { status?: unknown }).status === "archived") {
        throw new ValidationError(
          "status",
          "Archiving is a separate action; turn the flag off and then archive it",
        );
      }
      if (input.defaultValue !== undefined) {
        validateFlagDefaultValue(existing.type, input.defaultValue);
      }
      if (input.offValue !== undefined) {
        validateFlagOffValue(existing.type, input.offValue);
      }
      if (input.targeting) normalizeTargeting(input.targeting);

      const entity = FeatureFlag.fromDTO(existing);
      entity.update(
        input.description,
        input.defaultValue,
        input.offValue,
        input.targeting,
        input.status,
        input.schemaId,
        input.variantId,
      );

      const updated = await storage.update(orgId, id, input, historyActor(actor));
      servingFlags.invalidate(orgId);
      flushEvents(entity);
      return updated;
    },

    async archive(orgId, id, actor) {
      const existing = await requireFlag(storage, orgId, id);
      if (existing.status === "active") {
        throw new ConflictError("Turn the flag off before archiving it", {
          flagId: id,
          status: existing.status,
        });
      }
      if (existing.status === "archived") return existing;
      const entity = FeatureFlag.fromDTO(existing);
      entity.archive();
      const archived = await storage.archive(orgId, id, historyActor(actor));
      servingFlags.invalidate(orgId);
      flushEvents(entity);
      return archived;
    },

    async unarchive(orgId, id, actor) {
      const existing = await requireFlag(storage, orgId, id);
      if (existing.status !== "archived") {
        throw new ConflictError("Only an archived flag can be unarchived", {
          flagId: id,
          status: existing.status,
        });
      }
      const entity = FeatureFlag.fromDTO(existing);
      entity.unarchive();
      const unarchived = await storage.unarchive(orgId, id, historyActor(actor));
      servingFlags.invalidate(orgId);
      flushEvents(entity);
      return unarchived;
    },

    async changeOwner(orgId, id, owner: ResourceOwner | null, actor) {
      await requireFlag(storage, orgId, id);
      await storage.changeOwner(orgId, id, owner, historyActor(actor));
      return lifecycleOrThrow(storage, orgId, id);
    },

    async evaluate(orgId, context, flagKeys) {
      const ctx = normalizeEvaluationContext(orgId, context);
      const flags = await flagsForEvaluation(orgId, flagKeys);
      const evaluated = flags.map((flag) => ({ flag, ctx, result: evaluateFlag(flag, ctx) }));
      await recordEvaluations(storage, evaluated);

      return evaluated.map((e) => e.result);
    },

    async evaluateBatch(orgId, contexts, flagKeys) {
      const normalizedContexts = contexts.map((rawCtx) =>
        normalizeEvaluationContext(orgId, rawCtx),
      );
      if (normalizedContexts.length === 0) return [];

      const flags = await flagsForEvaluation(orgId, flagKeys);
      const evaluated = normalizedContexts.flatMap((ctx) =>
        flags.map((flag) => ({ flag, ctx, result: evaluateFlag(flag, ctx) })),
      );
      await recordEvaluations(storage, evaluated);

      return normalizedContexts.map((ctx, index) => ({
        subjectKind: ctx.subject.kind,
        evaluations: evaluated
          .slice(index * flags.length, (index + 1) * flags.length)
          .map(({ result }) => result),
      }));
    },

    /** Called by the flag-change event listener for cross-replica cache invalidation. */
    invalidateActiveFlags: (orgId: string) => servingFlags.invalidate(orgId),

    listEvaluations: async (orgId, flagId, filters) => {
      await requireFlag(storage, orgId, flagId);
      return storage.listEvaluations(flagId, filters);
    },

    listEvaluationsPage: async (orgId, flagId, filters, page) => {
      await requireFlag(storage, orgId, flagId);
      const rows = await storage.listEvaluationsPage(flagId, filters, page);
      const result = pageFromRows(
        rows,
        page.limit,
        (row) =>
          [
            row.cursorEvaluatedAt ?? row.evaluatedAt.toISOString().replace(/\.(\d{3})Z$/, ".$1000"),
            row.id,
          ] as const,
        {
          codec: codec(),
          kind: FLAG_EVALUATIONS_CURSOR_KIND,
          fingerprint: flagEvaluationFingerprint(flagId, filters),
        },
      );
      return {
        items: result.items.map(({ cursorEvaluatedAt: _cursor, ...row }) => row),
        nextCursor: result.nextCursor,
      };
    },

    listRevisionsPage: async (orgId, flagId, filters, page) => {
      await requireFlag(storage, orgId, flagId);
      const rows = await storage.listRevisionsPage(orgId, flagId, filters, page);
      const result = pageFromRows(rows, page.limit, (row) => [row.revision, row.id] as const, {
        codec: codec(),
        kind: FLAG_REVISIONS_CURSOR_KIND,
        fingerprint: flagRevisionFingerprint(flagId, filters),
      });
      return result;
    },

    getLifecycle: (orgId, flagId) => lifecycleOrThrow(storage, orgId, flagId),

    async preview(orgId, flagId, context) {
      const flag = await requireFlag(storage, orgId, flagId);
      const ctx = normalizeEvaluationContext(orgId, context);
      const result = evaluateFlag(flag, ctx);
      return {
        result,
        evaluatedRevision: flag.revision,
        status: flag.status,
        wouldServe: flag.status !== "archived" && result.reason !== "scope_mismatch",
      };
    },
  };
}

async function lifecycleOrThrow(storage: FlagStorage, orgId: string, flagId: string) {
  const lifecycle = await storage.getLifecycle(orgId, flagId, new Date());
  if (!lifecycle) throw new ConflictError("Flag lifecycle is unavailable", { flagId });
  return lifecycle;
}
