import { allowProjectIdFallbackFromEnv, resolveAuthContextFromVerifiedPayload } from "@noname/auth";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { verifyTokenPayload } from "../../kernel/auth/verified-token";
import type { LayoutDocumentService } from "../../kernel/documents/ports";
import { zitadelIssuer } from "../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../kernel/runtime/zitadel-project-id";
import type { LayoutCollabRoomManager } from "../collab";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { createAgentRoutes } from "./http/api";
import type { AgentProvisionerPort, AgentTaskStorage } from "./ports";
import { createAgentRegistryService } from "./registry-service";
import { type AgentBudgetPolicy, periodStart, resolveBudgetPolicy } from "./spend";

/** The stored policy shape; the domain only needs the four fields it resolves. */
type AgentBudgetPolicyLike = Partial<AgentBudgetPolicy>;

/** The audit call the warning needs; a narrow port keeps this composition honest about it. */
type EvidenceAuditLike = {
  orgId: string;
  action: string;
  actorType: "user" | "service" | "provider" | "system";
  subjectType: string;
  subjectId: string;
  reason?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
};

import { createAgentService } from "./service";
import type { AgentExecutor } from "./tools";
import type { AgentWorkerHooks } from "./worker";
import { startAgentWorker } from "./worker";

export interface AgentDomainDeps {
  /** Both stores are built by the composition root (`bootstrap.ts`). */
  registryStorage: AgentRegistryStorage;
  taskStorage: AgentTaskStorage;
  executor: AgentExecutor;
  authorization: AuthorizationPort;
  /** Built by bootstrap.ts; required so a missing wire fails to compile. */
  provisioner: AgentProvisionerPort;
  workerHooks?: AgentWorkerHooks;
  layout?: Pick<LayoutDocumentService, "update" | "get">;
  /** Tenant settings, for the org's own budget policy (SRV-EX-09). */
  tenantSettings?: {
    get(orgId: string): Promise<{ agentBudget?: AgentBudgetPolicyLike | null } | null>;
  };
  /** Evidence audit, for the once-per-period warning. */
  evidence?: { audit(input: EvidenceAuditLike): Promise<unknown> };
  layoutCollabRooms?: Pick<
    LayoutCollabRoomManager,
    "applySpec" | "flushPersist" | "syncFromDatabase"
  >;
}

export function createAgentDomain(deps: AgentDomainDeps) {
  const registryStorage = deps.registryStorage;
  const taskStorage = deps.taskStorage;
  const taskService = createAgentService(
    taskStorage,
    deps.tenantSettings && deps.evidence
      ? {
          policy: async (orgId) => {
            const settings = await deps.tenantSettings?.get(orgId);
            return resolveBudgetPolicy(settings?.agentBudget ?? null);
          },
          warn: async (orgId, { spend, policy }) => {
            const period = periodStart(new Date()).toISOString().slice(0, 7);
            await deps.evidence?.audit({
              orgId,
              action: "agent.budget.warned",
              actorType: "system",
              subjectType: "org",
              subjectId: orgId,
              reason: `Agent spend reached ${spend} of ${policy.monthlyBudget} tokens this period`,
              // One notice per org per period: the audit table's idempotency index rejects the duplicate.
              idempotencyKey: `agent-budget-warned:${period}`,
              metadata: {
                spend,
                monthlyBudget: policy.monthlyBudget,
                warnAtPercent: policy.warnAtPercent,
              },
            });
          },
        }
      : undefined,
  );
  const registry = createAgentRegistryService({
    storage: registryStorage,
    authorization: deps.authorization,
    provisioner: deps.provisioner,
    resolveCreatorPermissions: async (_userId, userToken) => {
      const payload = await verifyTokenPayload(userToken);
      if (!payload) return [];
      const { permissions } = await resolveAuthContextFromVerifiedPayload(userToken, payload, {
        projectId: zitadelProjectIdOrNull() ?? undefined,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      });
      return permissions;
    },
  });
  // One policy resolver for the executor's ceiling, the worker's judgement, the pre-enqueue guard and the console (SRV-EX-09).
  const budgetDeps = deps.tenantSettings
    ? {
        policy: async (orgId: string) => {
          const settings = await deps.tenantSettings?.get(orgId);
          return resolveBudgetPolicy(settings?.agentBudget ?? null);
        },
        // The step hook asks what the org has spent since the period start; the same aggregate the guard uses (SRV-EX-09).
        spendSince: (orgId: string, since: Date) => taskStorage.sumTokensSince(orgId, since),
      }
    : undefined;

  const routes = createAgentRoutes({
    service: taskService,
    taskStorage,
    budget: budgetDeps,
    registry,
    registryStorage: registryStorage,
    layoutPatchRevert:
      deps.layout && deps.layoutCollabRooms
        ? { layout: deps.layout, layoutCollabRooms: deps.layoutCollabRooms }
        : undefined,
  });
  const worker = startAgentWorker(taskStorage, deps.executor, {
    budget: budgetDeps,
    registryStorage,
    ...deps.workerHooks,
  });

  return {
    storage: registryStorage,
    taskStorage,
    taskService,
    registry,
    routes,
    worker,
  };
}
