import { MAX_PAGE_LIMIT } from "@noname/contracts";
import { ConflictError, StorageError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { flushEvents } from "../../platform/aggregate-root";
import { FeatureFlag } from "./entity";
import { evaluateFlag, normalizeEvaluationContext, recordEvaluations } from "./evaluation";
import { normalizeFlagFilters } from "./filtering";
import { requireFlag } from "./flag-guards";
import { normalizeTargeting, validateFlagDefaultValue, validateFlagKey } from "./flag-validation";
import {
  FLAG_EVALUATIONS_CURSOR_KIND,
  FLAG_LIST_CURSOR_KIND,
  flagCursorCodec,
  flagEvaluationFingerprint,
  flagListFingerprint,
} from "./pagination";
import type { FlagCursorPosition, FlagDTO, FlagService, FlagStorage } from "./ports";

/**
 * Read every active flag through the adapter's internal keyset pages.
 *
 * `storage.list()` is a bounded convenience read (it stops at the adapter's page cap), which is the
 * wrong primitive for evaluation: missing a flag beyond that cap silently changes the evaluation
 * result for the whole tenant. The internal iterator walks the stable `(key, id)` keyset until a
 * short page; there is no wire cursor and the caller never sees a partial set.
 */
async function listAllActiveFlags(storage: FlagStorage, orgId: string): Promise<FlagDTO[]> {
  const pageSize = MAX_PAGE_LIMIT;
  const flags: FlagDTO[] = [];
  let position: FlagCursorPosition | null = null;
  for (;;) {
    const rows = await storage.listPage(orgId, { status: "active" }, { limit: pageSize, position });
    flags.push(...rows.slice(0, pageSize));
    if (rows.length <= pageSize) return flags;
    const boundary = rows[pageSize - 1];
    if (!boundary) return flags;
    const next: FlagCursorPosition = [boundary.key, boundary.id];
    if (position && next[0] === position[0] && next[1] === position[1]) {
      throw new StorageError("flag evaluation page did not advance past its keyset boundary");
    }
    position = next;
  }
}

export function createFlagService(
  storage: FlagStorage,
  options: { cursorCodec?: CursorCodec } = {},
): FlagService {
  const codec = () => options.cursorCodec ?? flagCursorCodec();
  return {
    async create(orgId, input) {
      validateFlagKey(input.key);
      validateFlagDefaultValue(input.type, input.defaultValue);
      normalizeTargeting(input.targeting);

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
        input.targeting || [
          { priority: 0, condition: { type: "always" }, value: input.defaultValue },
        ],
        input.schemaId ?? null,
        input.variantId ?? null,
      );

      const saved = await storage.create(orgId, {
        key: flag.key,
        type: flag.type,
        description: flag.description,
        defaultValue: flag.defaultValue,
        targeting: flag.targeting,
        schemaId: flag.schemaId,
        variantId: flag.variantId,
      });
      flushEvents(flag);
      return saved;
    },

    async list(orgId, filters) {
      return storage.list(orgId, normalizeFlagFilters(filters));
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

    async update(orgId, id, input) {
      const existing = await requireFlag(storage, orgId, id);
      if (input.defaultValue !== undefined) {
        validateFlagDefaultValue(existing.type, input.defaultValue);
      }
      if (input.targeting) normalizeTargeting(input.targeting);

      const entity = FeatureFlag.fromDTO(existing);
      entity.update(
        input.description,
        input.defaultValue,
        input.targeting,
        input.status,
        input.schemaId,
        input.variantId,
      );

      const updated = await storage.update(orgId, id, input);
      flushEvents(entity);
      return updated;
    },

    async archive(orgId, id) {
      const existing = await requireFlag(storage, orgId, id);
      const entity = FeatureFlag.fromDTO(existing);
      entity.archive();
      const archived = await storage.archive(orgId, id);
      flushEvents(entity);
      return archived;
    },

    async evaluate(orgId, context, flagKeys) {
      const ctx = normalizeEvaluationContext(orgId, context);
      const flags = await listAllActiveFlags(storage, orgId);
      const toEvaluate = flagKeys ? flags.filter((f) => flagKeys.includes(f.key)) : flags;

      const evaluated = toEvaluate.map((flag) => ({ flag, ctx, result: evaluateFlag(flag, ctx) }));
      await recordEvaluations(storage, evaluated);

      return evaluated.map((e) => e.result);
    },

    async evaluateBatch(orgId, contexts, flagKeys) {
      const batch = await Promise.all(
        contexts.map(async (rawCtx) => {
          const ctx = normalizeEvaluationContext(orgId, rawCtx);
          return {
            subjectKind: ctx.subject.kind,
            evaluations: await this.evaluate(orgId, ctx, flagKeys),
          };
        }),
      );
      return batch;
    },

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
  };
}
