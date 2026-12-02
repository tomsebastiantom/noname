import { flushEvents } from "../../platform/aggregate-root";
import { injectTraceCarrier } from "../../platform/bullmq-trace";
import {
  DEFAULT_RETRY_POLICY,
  SINGLE_ATTEMPT_POLICY,
  toBullmqRetry,
} from "../../platform/retry-policy";
import { taskAuditRecord } from "../../platform/task-audit";
import { AgentTask } from "./entity";
import type { AgentService, AgentTaskStorage } from "./ports";
import { getAgentQueue } from "./queue";
import { requireAgentTask, requireCompletedTask } from "./task-guards";

export function createAgentService(storage: AgentTaskStorage): AgentService {
  return {
    async create(orgId, input, audit) {
      const registeredAgentId = input.registeredAgentId ?? null;
      const entity = AgentTask.create(
        orgId,
        input.type,
        input.prompt,
        input.input || {},
        audit,
        registeredAgentId,
      );
      const dto = entity.toDTO();
      const saved = await storage.create(orgId, {
        ...dto,
        registeredAgentId,
        createdBy: audit ? taskAuditRecord(audit, dto.createdAt) : null,
        approvedBy: null,
        rejectedBy: null,
      });
      flushEvents(entity);

      const queue = getAgentQueue();
      await queue.add(
        entity.type,
        {
          taskId: entity.id,
          orgId,
          type: entity.type,
          prompt: entity.prompt,
          input: entity.input,
          ...injectTraceCarrier(),
        },
        {
          // An orchestrate call already has an answer; retrying it risks a duplicate generation, so it is single-attempt by policy.
          ...toBullmqRetry(
            entity.type === "orchestrate" ? SINGLE_ATTEMPT_POLICY : DEFAULT_RETRY_POLICY,
          ),
        },
      );

      return saved;
    },

    async list(orgId, filters) {
      return storage.list(orgId, filters);
    },

    get: (orgId, id) => requireAgentTask(storage, orgId, id),

    async approve(orgId, id, audit) {
      const task = await requireCompletedTask(storage, orgId, id);
      const entity = AgentTask.fromDTO(task);
      entity.approve(audit);
      const approvedBy = audit ? taskAuditRecord(audit) : null;
      const saved = await storage.update(orgId, id, {
        status: "approved",
        approvedBy,
        rejectedBy: null,
      });
      flushEvents(entity);
      return saved;
    },

    async reject(orgId, id, audit) {
      const task = await requireCompletedTask(storage, orgId, id);
      const entity = AgentTask.fromDTO(task);
      entity.reject(audit);
      const rejectedBy = audit ? taskAuditRecord(audit) : null;
      const saved = await storage.update(orgId, id, {
        status: "rejected",
        rejectedBy,
        approvedBy: null,
      });
      flushEvents(entity);
      return saved;
    },
  };
}
