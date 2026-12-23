import { allowProjectIdFallbackFromEnv, resolveAuthContextFromVerifiedPayload } from "@noname/auth";
import {
  type AgentPolicies,
  type AgentRuntimePolicy,
  agentCatalogueEntry,
} from "@noname/contracts";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import { verifyTokenPayload } from "../../kernel/auth/verified-token";
import { createZitadelIdentityResolver } from "../../kernel/auth/zitadel/user-directory";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../../kernel/documents/ports";
import type { TenantRuntimeLimiter } from "../../kernel/runtime/redis-limiter";
import { enterpriseRuntimeOverridesFromEnv } from "../../kernel/runtime/runtime-policy";
import { zitadelIssuer } from "../../kernel/runtime/zitadel-issuer";
import { zitadelProjectIdOrNull } from "../../kernel/runtime/zitadel-project-id";
import type { AudienceRuleService } from "../audiences/activity-rules";
import type { LayoutCollabRoomManager } from "../collab";
import type { HandlerRunTree } from "../run-tree/handler";
import type { StateMachineRuntime } from "../runtime/ports";
import type { TraceStore } from "../traces";
import type { AgentDomainStorage } from "./adapters/postgres";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { createAgentDraftAppliers } from "./draft/appliers";
import { createAgentDraftService } from "./draft/service";
import { createAgentRoutes } from "./http/api";
import { createAgentKillSwitchService } from "./kill-switch/service";
import { createAgentPagePreviewAuthorizer } from "./page-preview-authorizer";
import { type AgentPagePublisherDeps, createAgentPagePublisher } from "./page-publish";

export { createAgentDocumentDeps } from "./page-publish";

import type { AgentProvisionerPort } from "./ports";
import { createAgentRegistryService } from "./registry-service";
import type { AgentReviewRequestedHook } from "./review-notify";
import { resolveRunAllowedTools } from "./run-tools";
import { createAgentService } from "./service";
import {
  type AgentBudgetPolicy,
  periodStart,
  resolveAgentPolicies,
  resolveAgentPolicy,
  resolveBudgetPolicy,
} from "./spend";
import type { AgentExecutor } from "./tools";
import type { AgentWorkerHooks } from "./worker";
import { startAgentWorker } from "./worker";

/** The stored policy shape; the domain only needs the four fields it resolves. */
type AgentBudgetPolicyLike = Partial<AgentBudgetPolicy>;

/** The audit call the warning needs; a narrow port keeps this composition honest about it. */
type EvidenceAuditLike = {
  orgId: string;
  action: string;
  actorType: "user" | "service" | "provider" | "system";
  subjectType: string;
  subjectId: string;
  actorId?: string;
  reason?: string;
  idempotencyKey?: string;
  metadata?: Record<string, unknown>;
};

export interface AgentDomainDeps {
  /** Both stores are built by the composition root (`bootstrap.ts`). */
  registryStorage: AgentRegistryStorage;
  /** One Postgres adapter implements the task, draft and kill-switch ports, so bootstrap wires it once. */
  taskStorage: AgentDomainStorage;
  executor: AgentExecutor;
  authorization: AuthorizationPort;
  /** Built by bootstrap.ts; required so a missing wire fails to compile. */
  provisioner: AgentProvisionerPort;
  workerHooks?: AgentWorkerHooks;
  /** The layout service a layout draft applies through — the same one the human route uses. */
  layout?: Pick<LayoutDocumentService, "create" | "update" | "get">;
  /** The remaining apply targets; each is optional and an unwired kind is refused rather than guessed (F1). */
  content?: Pick<ContentDocumentService, "create" | "updateById" | "findById">;
  runtime?: Pick<StateMachineRuntime, "define" | "load">;
  audiences?: Pick<AudienceRuleService, "getDefinition" | "createVersionEnsuringDefinition">;
  /** Folder/document lookup for the document-level half of the human edit check. */
  documentAccess?: Pick<DocumentStorage, "findDocumentById" | "findCollectionSlug">;
  /** Tenant settings, for the org's own budget policy (SRV-EX-09) and the per-agent policy (F4 D5). */
  tenantSettings?: {
    get(orgId: string): Promise<{
      agentBudget?: AgentBudgetPolicyLike | null;
      agentPolicies?: AgentPolicies | null;
      agentRuntimePolicy?: AgentRuntimePolicy | null;
      defaultLocale?: string;
    } | null>;
  };
  /** Evidence audit, for spend warnings, kill-switch decisions and draft transitions. */
  evidence?: { audit(input: EvidenceAuditLike): Promise<unknown> };
  layoutCollabRooms?: Pick<
    LayoutCollabRoomManager,
    "applySpec" | "flushPersist" | "syncFromDatabase"
  >;
  /** AR-B1: the shared run-tree writer for newly created tasks (composition wires the authority). */
  runTree?: HandlerRunTree;
  /** AR-F1: the tenant runtime limiter shared by enqueue admission, worker, sweep and MCP. */
  runtimeLimits?: TenantRuntimeLimiter;
  /** AR-F1: the deployment's configured model specs, for the tenant allowed-model gate. */
  configuredModels?: { primary: string; fallbacks?: readonly string[] };
  /** AR-T1: optional E1 trace store for approval spans on the human decision route. */
  traces?: TraceStore;
  /** AR-AA-NOTIFY: reviewer notification after a committed request-review (composition wires it). */
  onReviewRequested?: AgentReviewRequestedHook;
  /** The one-action page publisher's document dependencies (optional so non-page deployments still boot). */
  pagePublish?: AgentPagePublisherDeps;
}

export function createAgentDomain(deps: AgentDomainDeps) {
  const registryStorage = deps.registryStorage;
  const taskStorage = deps.taskStorage;
  const enterpriseRuntimeOverrides = enterpriseRuntimeOverridesFromEnv();
  const identity = createZitadelIdentityResolver();

  /**
   * The kill-switch audit: a blocked run is `system`, a human flipping a switch is that person.
   *
   * One mapping so the audit stream answers "who stopped this" without the caller branching on the action string.
   */
  const evidence = deps.evidence;
  const auditSwitch = evidence
    ? async (input: {
        orgId: string;
        action: string;
        subjectType: string;
        subjectId: string;
        actorId?: string;
        reason?: string;
        idempotencyKey?: string;
        metadata?: Record<string, unknown>;
      }) =>
        evidence.audit({
          orgId: input.orgId,
          action: input.action,
          actorType: input.action === "agent.run.blocked" ? "system" : "user",
          subjectType: input.subjectType,
          subjectId: input.subjectId,
          ...(input.action === "agent.run.blocked"
            ? {}
            : input.actorId
              ? { actorId: input.actorId }
              : {}),
          reason: input.reason,
          idempotencyKey: input.idempotencyKey,
          metadata: input.metadata,
        })
    : undefined;

  const killSwitch = createAgentKillSwitchService({
    storage: taskStorage,
    audit: auditSwitch,
  });

  // F1: one applier per mutable kind, each calling the human domain service with the reviewer's audit.
  const draftService = createAgentDraftService({
    storage: taskStorage,
    appliers: createAgentDraftAppliers({
      ...(deps.layout ? { layout: deps.layout } : {}),
      ...(deps.content ? { content: deps.content } : {}),
      ...(deps.runtime ? { runtime: deps.runtime } : {}),
      ...(deps.audiences ? { audiences: deps.audiences } : {}),
    }),
    authorization: deps.authorization,
    ...(deps.documentAccess ? { documentAccess: deps.documentAccess } : {}),
    ...(evidence
      ? {
          evidence: async (input: {
            orgId: string;
            action: string;
            actorType: "human" | "agent" | "service";
            subjectType: string;
            subjectId: string;
            actorId?: string;
            reason?: string;
            idempotencyKey?: string;
            metadata?: Record<string, unknown>;
          }) =>
            evidence.audit({
              orgId: input.orgId,
              action: input.action,
              // Evidence has no "agent" actor type; the distinction is kept in the metadata so the stream can
              // still answer "which agent proposed this" instead of flattening every writer to a person.
              actorType: input.actorType === "human" ? "user" : "service",
              subjectType: input.subjectType,
              subjectId: input.subjectId,
              ...(input.actorId ? { actorId: input.actorId } : {}),
              reason: input.reason,
              idempotencyKey: input.idempotencyKey,
              metadata: { ...input.metadata, writerActorType: input.actorType },
            }),
        }
      : {}),
  });

  /** One policy resolver for the org's agent budget (also read by the worker and console). */
  const policy = async (orgId: string) => {
    const settings = await deps.tenantSettings?.get(orgId);
    return resolveBudgetPolicy(settings?.agentBudget ?? null);
  };
  /** One resolver for a catalogue type's effective policy (pre-enqueue guard, run start, console). */
  const policyForAgentType = async (orgId: string, agentType: string) => {
    const settings = await deps.tenantSettings?.get(orgId);
    return resolveAgentPolicy({
      agentType,
      stored: settings?.agentPolicies ?? null,
      orgPolicy: resolveBudgetPolicy(settings?.agentBudget ?? null),
      agentRuntimePolicy: settings?.agentRuntimePolicy ?? null,
      enterprise: enterpriseRuntimeOverrides[orgId] ?? null,
      // Agent runs are enforced on the worker channel; the budget projection shows the same rate.
      channel: "worker",
    });
  };
  /** The catalogue type a registered agent runs as; null for a legacy/untyped agent. */
  const agentTypeOf = async (orgId: string, registeredAgentId: string | null) => {
    if (!registeredAgentId) return null;
    const row = await registryStorage.findById(orgId, registeredAgentId);
    if (!row) return null;
    return agentCatalogueEntry(row.agentType ?? row.slug)?.type ?? null;
  };
  /** AR-B2: the agent's resolved tool allowlist (registration ∩ catalogue), for run authority. */
  const runToolsOf = async (orgId: string, registeredAgentId: string | null) => {
    if (!registeredAgentId) return null;
    const row = await registryStorage.findById(orgId, registeredAgentId);
    if (!row) return null;
    const catalogue = agentCatalogueEntry(row.agentType ?? row.slug);
    return resolveRunAllowedTools({
      registeredTools: row.allowedTools,
      catalogueTools: catalogue?.tools ?? null,
      catalogueType: catalogue?.type ?? null,
    });
  };
  // The budget guard (org policy + warn) only exists when the tenant settings and audit sink are
  // wired; run identity resolves agentTypeOf separately, so a missing evidence sink never drops the
  // run's catalogue type or the per-agent envelope.
  const budgetCfg =
    deps.tenantSettings && evidence
      ? {
          policy,
          warn: async (
            orgId: string,
            { spend, policy: current }: { spend: number; policy: AgentBudgetPolicy },
          ) => {
            const period = periodStart(new Date()).toISOString().slice(0, 7);
            await evidence.audit({
              orgId,
              action: "agent.budget.warned",
              actorType: "system",
              subjectType: "org",
              subjectId: orgId,
              reason: `Agent spend reached ${spend} of ${current.monthlyBudget} tokens this period`,
              // One notice per org per period: the audit table's idempotency index rejects the duplicate.
              idempotencyKey: `agent-budget-warned:${period}`,
              metadata: {
                spend,
                monthlyBudget: current.monthlyBudget,
                warnAtPercent: current.warnAtPercent,
              },
            });
          },
          // These enable the intended per-agent pre-enqueue checks (run-start cap + per-type budget);
          // the same resolvers also feed the worker and console.
          policyForAgentType,
          agentTypeOf,
          ...(deps.runtimeLimits ? { runtime: deps.runtimeLimits } : {}),
        }
      : undefined;

  const taskService = createAgentService(
    taskStorage,
    budgetCfg,
    () => new Date(),
    killSwitch,
    undefined,
    { ...(deps.runTree ? { runTree: deps.runTree, runToolsOf } : {}), agentTypeOf },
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
        policy,
        // The step hook asks what the org has spent since the period start; the same aggregate the guard uses (SRV-EX-09).
        spendSince: (orgId: string, since: Date) => taskStorage.sumTokensSince(orgId, since),
        /**
         * F4 D5: one catalogue type's effective policy, its stored overrides over the tenant's org policy.
         *
         * The same resolver feeds the pre-enqueue guard, the run start, the per-step cap and the console projection, so
         * "analyst is capped at 50k tokens" cannot mean four things.
         */
        policyForAgentType,
        agentPolicies: async (orgId: string) => {
          const settings = await deps.tenantSettings?.get(orgId);
          return resolveAgentPolicies({
            stored: settings?.agentPolicies ?? null,
            orgPolicy: resolveBudgetPolicy(settings?.agentBudget ?? null),
            agentRuntimePolicy: settings?.agentRuntimePolicy ?? null,
            enterprise: enterpriseRuntimeOverrides[orgId] ?? null,
            channel: "worker",
          });
        },
        /** The catalogue type a registered agent runs as; null for a legacy/untyped agent. */
        agentTypeOf,
        // F4 §5.4: the per-type period spend the run-start check compares with the type's budget.
        spendForAgentType: (orgId: string, since: Date, agentType: string) =>
          taskStorage.sumTokensSinceForAgentType(orgId, since, agentType),
      }
    : undefined;

  const pagePublisher = deps.pagePublish ? createAgentPagePublisher(deps.pagePublish) : null;

  const routes = createAgentRoutes({
    service: taskService,
    taskStorage,
    budget: budgetDeps,
    registry,
    registryStorage: registryStorage,
    drafts: draftService,
    ...(pagePublisher ? { pagePublisher } : {}),
    ...(deps.tenantSettings ? { tenantSettings: deps.tenantSettings } : {}),
    ...(deps.documentAccess ? { documentAccess: deps.documentAccess } : {}),
    killSwitches: killSwitch,
    identity,
    layoutPatchRevert:
      deps.layout && deps.layoutCollabRooms
        ? { layout: deps.layout, layoutCollabRooms: deps.layoutCollabRooms }
        : undefined,
    ...(deps.evidence
      ? {
          audit: async (input: {
            orgId: string;
            action: string;
            actorType: "human" | "agent" | "service";
            subjectType: string;
            subjectId: string;
            actorId?: string;
            reason?: string;
            idempotencyKey?: string;
            metadata?: Record<string, unknown>;
          }) =>
            deps.evidence?.audit({
              orgId: input.orgId,
              action: input.action,
              actorType: input.actorType === "human" ? "user" : "service",
              subjectType: input.subjectType,
              subjectId: input.subjectId,
              ...(input.actorId ? { actorId: input.actorId } : {}),
              ...(input.reason ? { reason: input.reason } : {}),
              ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
              ...(input.metadata ? { metadata: input.metadata } : {}),
            }),
        }
      : {}),
    ...(deps.traces ? { traces: deps.traces } : {}),
    ...(deps.onReviewRequested ? { onReviewRequested: deps.onReviewRequested } : {}),
  });
  const authorizePageDraftPreview = pagePublisher
    ? createAgentPagePreviewAuthorizer({
        service: taskService,
        drafts: draftService,
        registryStorage,
        publisher: pagePublisher,
      })
    : undefined;
  const worker = startAgentWorker(taskStorage, deps.executor, {
    // The worker needs the per-type resolver and the per-type spend, because enforcement point 2 is at run start.
    budget: budgetDeps
      ? {
          policy: budgetDeps.policy,
          policyForAgentType: budgetDeps.policyForAgentType,
          spendForAgentType: budgetDeps.spendForAgentType,
        }
      : undefined,
    registryStorage,
    killSwitch,
    drafts: draftService,
    ...(deps.runtimeLimits ? { runtime: deps.runtimeLimits } : {}),
    ...(deps.configuredModels ? { configuredModels: deps.configuredModels } : {}),
    ...deps.workerHooks,
  });

  return {
    storage: registryStorage,
    taskStorage,
    taskService,
    registry,
    drafts: draftService,
    killSwitches: killSwitch,
    routes,
    worker,
    ...(authorizePageDraftPreview ? { authorizePageDraftPreview } : {}),
  };
}
