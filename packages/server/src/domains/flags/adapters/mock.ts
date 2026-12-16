import { NotFoundError } from "../../../kernel/errors/domain-error";
import type { EvaluationRecord, FlagDTO, FlagStorage } from "../ports";

export function createInMemoryFlagStorage(): FlagStorage {
  const flags = new Map<string, FlagDTO>();
  const evaluations = new Map<string, EvaluationRecord[]>();

  return {
    async create(orgId, input) {
      const now = new Date();
      const flag: FlagDTO = {
        id: crypto.randomUUID(),
        orgId,
        key: input.key,
        type: input.type,
        description: input.description || "",
        defaultValue: input.defaultValue,
        targeting: input.targeting || [],
        status: "active",
        schemaId: input.schemaId ?? null,
        variantId: input.variantId ?? null,
        createdAt: now,
        updatedAt: now,
      };
      flags.set(flag.id, flag);
      evaluations.set(flag.id, []);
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

    async list(orgId, filters = {}) {
      return [...flags.values()].filter((f) => {
        if (f.orgId !== orgId) return false;
        if (filters.status && f.status !== filters.status) return false;
        if (filters.type && f.type !== filters.type) return false;
        if (filters.schemaId !== undefined && f.schemaId !== filters.schemaId) return false;
        return true;
      });
    },

    async listPage(orgId, filters, page) {
      const rows = [...flags.values()]
        .filter((f) => {
          if (f.orgId !== orgId) return false;
          if (filters.status && f.status !== filters.status) return false;
          if (filters.type && f.type !== filters.type) return false;
          if (filters.schemaId !== undefined && f.schemaId !== filters.schemaId) return false;
          return true;
        })
        .sort((a, b) => a.key.localeCompare(b.key) || a.id.localeCompare(b.id))
        .filter((f) => {
          if (!page.position) return true;
          const [key, id] = page.position;
          const byKey = f.key.localeCompare(key);
          return byKey > 0 || (byKey === 0 && f.id.localeCompare(id) > 0);
        });
      return rows.slice(0, page.limit + 1);
    },

    async update(orgId, id, input) {
      const existing = await this.findById(orgId, id);
      if (!existing) throw new NotFoundError("Flag", id);
      const updated: FlagDTO = {
        ...existing,
        description: input.description ?? existing.description,
        defaultValue: input.defaultValue ?? existing.defaultValue,
        targeting: input.targeting ?? existing.targeting,
        status: input.status ?? existing.status,
        schemaId: "schemaId" in input ? input.schemaId! : existing.schemaId,
        variantId: "variantId" in input ? input.variantId! : existing.variantId,
        updatedAt: new Date(),
      };
      flags.set(id, updated);
      return updated;
    },

    async archive(orgId, id) {
      return this.update(orgId, id, { status: "archived" });
    },

    async recordEvaluation(record) {
      await this.recordEvaluations([record]);
    },

    async recordEvaluations(records) {
      for (const record of records) {
        const list = evaluations.get(record.flagId) || [];
        const withId: EvaluationRecord = { ...record, id: crypto.randomUUID() };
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
