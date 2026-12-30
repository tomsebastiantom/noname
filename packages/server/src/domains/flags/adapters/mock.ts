import { ConflictError, NotFoundError } from "../../../kernel/errors/domain-error";
import { flagMatchesFilters } from "../filtering";
import { createFlagOffValue } from "../flag-validation";
import { valuesEqual } from "../canonical-value";
import type {
  EvaluationRecord,
  FlagDTO,
  FlagRevisionAction,
  FlagRevisionRecord,
  FlagStorage,
  HistoryChange,
  ResourceOwner,
} from "../ports";

export function createInMemoryFlagStorage(): FlagStorage {
  const flags = new Map<string, FlagDTO>();
  const evaluations = new Map<string, EvaluationRecord[]>();
  const revisions = new Map<string, FlagRevisionRecord[]>();
  const owners = new Map<string, ResourceOwner | null>();
  const createdAt = new Map<string, Date>();
  const snapshot = (flag: FlagDTO, owner: ResourceOwner | null) =>
    ({
      key: flag.key,
      type: flag.type,
      description: flag.description,
      defaultValue: flag.defaultValue,
      offValue: flag.offValue,
      targeting: flag.targeting,
      status: flag.status,
      schemaId: flag.schemaId,
      variantId: flag.variantId,
      owner,
    }) as Record<string, unknown>;
  const append = (
    flag: FlagDTO,
    action: FlagRevisionAction,
    actor: { type: string; id: string },
    before: Record<string, unknown> | null,
  ) => {
    const after = snapshot(flag, owners.get(flag.id) ?? null);
    const changes: HistoryChange[] = [];
    for (const field of new Set([...Object.keys(before ?? {}), ...Object.keys(after)])) {
      if (!valuesEqual(before?.[field] ?? null, after[field] ?? null)) {
        changes.push({
          field,
          before: before?.[field] ?? null,
          after: after[field] ?? null,
        });
      }
    }
    const list = revisions.get(flag.id) ?? [];
    list.push({
      id: crypto.randomUUID(),
      orgId: flag.orgId,
      flagId: flag.id,
      revision: flag.revision,
      action,
      actor,
      changes,
      snapshot: after,
      createdAt: new Date(),
    });
    revisions.set(flag.id, list);
  };
  const matchingFlags = (orgId: string, filters: Parameters<FlagStorage["count"]>[1] = {}) =>
    [...flags.values()].filter((flag) => flag.orgId === orgId && flagMatchesFilters(flag, filters));
  const orderByKeyAndId = (left: FlagDTO, right: FlagDTO) =>
    left.key.localeCompare(right.key) || left.id.localeCompare(right.id);

  return {
    async create(orgId, input, actor = { type: "service", id: "system" }) {
      const now = new Date();
      const flag: FlagDTO = {
        id: crypto.randomUUID(),
        orgId,
        key: input.key,
        type: input.type,
        description: input.description || "",
        defaultValue: input.defaultValue,
        offValue: createFlagOffValue(input.type, input.defaultValue, input.offValue),
        targeting: input.targeting || [],
        status: "active",
        schemaId: input.schemaId ?? null,
        variantId: input.variantId ?? null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
      };
      flags.set(flag.id, flag);
      evaluations.set(flag.id, []);
      owners.set(flag.id, actor.type === "human" ? { type: "user", id: actor.id } : null);
      createdAt.set(flag.id, now);
      append(flag, "created", actor, null);
      return flag;
    },

    async findById(orgId, id) {
      const flag = flags.get(id);
      return flag?.orgId === orgId ? flag : null;
    },

    async findByKey(orgId, key) {
      for (const flag of flags.values()) {
        if (flag.orgId === orgId && flag.key === key) return flag;
      }
      return null;
    },

    async listPage(orgId, filters, page) {
      const rows = matchingFlags(orgId, filters)
        .sort(orderByKeyAndId)
        .filter((f) => {
          if (!page.position) return true;
          const [key, id] = page.position;
          const byKey = f.key.localeCompare(key);
          return byKey > 0 || (byKey === 0 && f.id.localeCompare(id) > 0);
        });
      return rows.slice(0, page.limit + 1);
    },

    async count(orgId, filters) {
      return matchingFlags(orgId, filters).length;
    },

    async listServing(orgId) {
      return matchingFlags(orgId, { serving: true }).sort(orderByKeyAndId);
    },

    async listServingByKeys(orgId, keys) {
      const wanted = new Set(keys);
      return matchingFlags(orgId, { serving: true })
        .filter((flag) => wanted.has(flag.key))
        .sort(orderByKeyAndId);
    },

    async update(orgId, id, input, actor = { type: "service", id: "system" }) {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Flag", id);
      const before = snapshot(existing, owners.get(id) ?? null);
      const updated: FlagDTO = {
        ...existing,
        description: input.description ?? existing.description,
        defaultValue: input.defaultValue ?? existing.defaultValue,
        offValue: input.offValue === undefined ? existing.offValue : input.offValue,
        targeting: input.targeting ?? existing.targeting,
        status: input.status ?? existing.status,
        schemaId: "schemaId" in input ? input.schemaId! : existing.schemaId,
        variantId: "variantId" in input ? input.variantId! : existing.variantId,
        revision: existing.revision + 1,
        updatedAt: new Date(),
      };
      if (valuesEqual(before, snapshot(updated, owners.get(id) ?? null))) {
        return existing;
      }
      flags.set(id, updated);
      append(updated, "updated", actor, before);
      return updated;
    },

    async archive(orgId, id, actor = { type: "service", id: "system" }) {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Flag", id);
      if (existing.status === "archived") return existing;
      if (existing.status === "active") {
        throw new ConflictError("Turn the flag off before archiving it", {
          flagId: id,
          status: existing.status,
        });
      }
      const before = snapshot(existing, owners.get(id) ?? null);
      const archived: FlagDTO = {
        ...existing,
        status: "archived",
        revision: existing.revision + 1,
        updatedAt: new Date(),
      };
      flags.set(id, archived);
      append(archived, "archived", actor, before);
      return archived;
    },

    async unarchive(orgId, id, actor = { type: "service", id: "system" }) {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Flag", id);
      if (existing.status !== "archived")
        throw new ConflictError("Only archived flags can be unarchived");
      const before = snapshot(existing, owners.get(id) ?? null);
      const unarchived: FlagDTO = {
        ...existing,
        status: "inactive",
        revision: existing.revision + 1,
        updatedAt: new Date(),
      };
      flags.set(id, unarchived);
      append(unarchived, "unarchived", actor, before);
      return unarchived;
    },

    async changeOwner(orgId, id, owner, actor = { type: "service", id: "system" }) {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Flag", id);
      const before = snapshot(existing, owners.get(id) ?? null);
      if (valuesEqual(before.owner ?? null, owner)) return;
      owners.set(id, owner);
      const updated = { ...existing, revision: existing.revision + 1, updatedAt: new Date() };
      flags.set(id, updated);
      append(updated, "owner_changed", actor, before);
    },

    async listRevisionsPage(orgId, flagId, filters, page) {
      const rows = (revisions.get(flagId) ?? [])
        .filter((row) => {
          if (row.orgId !== orgId) return false;
          if (filters.from && row.createdAt < filters.from) return false;
          if (filters.to && row.createdAt > filters.to) return false;
          if (filters.actor && row.actor.id !== filters.actor) return false;
          if (filters.action && row.action !== filters.action) return false;
          if (
            filters.changedField &&
            !row.changes.some((change) => change.field === filters.changedField)
          ) {
            return false;
          }
          return true;
        })
        .sort((a, b) => b.revision - a.revision || b.id.localeCompare(a.id))
        .filter((row) => {
          if (!page.position) return true;
          return (
            row.revision < page.position[0] ||
            (row.revision === page.position[0] && row.id.localeCompare(page.position[1]) < 0)
          );
        });
      return rows.slice(0, page.limit + 1);
    },

    async getLifecycle(orgId, flagId, now) {
      const flag = await this.findById(orgId, flagId);
      if (!flag) return null;
      const owner = owners.get(flagId) ?? null;
      const rows = evaluations.get(flagId) ?? [];
      const windowDays = 30;
      const windowStart = now.getTime() - windowDays * 24 * 60 * 60 * 1000;
      const lastUsed = rows.reduce<Date | null>(
        (latest, row) => (!latest || row.evaluatedAt > latest ? row.evaluatedAt : latest),
        null,
      );
      const reasons: Array<"owner_missing" | "unused_for_period"> = [];
      if (flag.status !== "archived") {
        if (!owner) reasons.push("owner_missing");
        if (
          (createdAt.get(flagId) ?? flag.createdAt).getTime() <
            now.getTime() - windowDays * 86400000 &&
          (!lastUsed || lastUsed.getTime() < windowStart)
        ) {
          reasons.push("unused_for_period");
        }
      }
      return {
        owner,
        archived: flag.status === "archived",
        usage: {
          signal: "evaluation",
          windowDays,
          count: rows.filter((row) => row.evaluatedAt.getTime() >= windowStart).length,
          lastUsedAt: lastUsed,
        },
        stale: { isStale: reasons.length > 0, reasons },
      };
    },

    async recordEvaluation(record) {
      await this.recordEvaluations([record]);
    },

    async recordEvaluations(records) {
      for (const record of records) {
        const list = evaluations.get(record.flagId) || [];
        const withId: EvaluationRecord = {
          ...record,
          flagRevision: record.flagRevision ?? flags.get(record.flagId)?.revision ?? null,
          id: crypto.randomUUID(),
        };
        list.push(withId);
        evaluations.set(record.flagId, list);
      }
    },

    async listEvaluations(flagId, filters = {}) {
      const list = evaluations.get(flagId) || [];
      return list.filter((e) => {
        if (filters.from && e.evaluatedAt < filters.from) return false;
        if (filters.to && e.evaluatedAt > filters.to) return false;
        if (filters.subjectKind && e.subjectKind !== filters.subjectKind) return false;
        return true;
      });
    },

    async listEvaluationsPage(flagId, filters, page) {
      const rows = (evaluations.get(flagId) || [])
        .filter((e) => {
          if (filters.from && e.evaluatedAt < filters.from) return false;
          if (filters.to && e.evaluatedAt > filters.to) return false;
          if (filters.subjectKind && e.subjectKind !== filters.subjectKind) return false;
          return true;
        })
        .map((e) => ({
          ...e,
          cursorEvaluatedAt: e.evaluatedAt.toISOString().replace(/\.(\d{3})Z$/, ".$1000"),
        }))
        .sort(
          (a, b) =>
            b.cursorEvaluatedAt.localeCompare(a.cursorEvaluatedAt) || b.id.localeCompare(a.id),
        )
        .filter((e) => {
          if (!page.position) return true;
          const [at, id] = page.position;
          const byTime = e.cursorEvaluatedAt.localeCompare(at);
          return byTime < 0 || (byTime === 0 && e.id.localeCompare(id) < 0);
        });
      return rows.slice(0, page.limit + 1);
    },

    async deleteEvaluationsOlderThan(cutoff) {
      let removed = 0;
      for (const [flagId, list] of evaluations) {
        const kept = list.filter((e) => e.evaluatedAt >= cutoff);
        removed += list.length - kept.length;
        evaluations.set(flagId, kept);
      }
      return removed;
    },
  };
}
