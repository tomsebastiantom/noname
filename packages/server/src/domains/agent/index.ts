import { allowProjectIdFallbackFromEnv, resolveAuthContextFromVerifiedPayload } from "@noname/auth";
import { type AgentPolicies, agentCatalogueEntry } from "@noname/contracts";
import type { AuthorizationPort } from "../../kernel/auth/ports";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import { projectIdForActingOrg } from "../../kernel/auth/role-grants";
import { verifyTokenPayload } from "../../kernel/auth/verified-token";
import { createZitadelIdentityResolver } from "../../kernel/auth/zitadel/user-directory";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../../kernel/documents/ports";
import type { TenantRuntimeLimiter } from "../../kernel/runtime/redis-limiter";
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
import type { AgentRunLlm } from "./llm-runtime";
import { createAgentPagePreviewAuthorizer } from "./page-preview-authorizer";
import { type AgentPagePublisherDeps, createAgentPagePublisher } from "./page-publish";

export { createAgentDocumentDeps } from "./page-publish";

import type { AgentProvisionerPort } from "./ports";
import { createAgentRegistryService } from "./registry-service";
import type { AgentReviewRequestedHook } from "./review-notify";
import { resolveRunAllowedTools } from "./run-tools";
import { createAgentService } from "./service";
import { resolveAgentPolicy } from "./spend";
import type { AgentExecutor } from "./tools";
import type { AgentWorkerHooks } from "./worker";
import { startAgentWorker } from "./worker";

/** The audit call the kill-switch/draft paths need; a narrow port keeps this composition honest. */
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
  /**
   * Tenant settings, for the per-agent action ceiling (`agentPolicies[type].actionsPerRun`, F4 D5)
   * and the review surface's default locale. Token/rate/concurrency/model limits are owned by `llm`.
   */
  tenantSettings?: {
    get(orgId: string): Promise<{
      agentPolicies?: AgentPolicies | null;
      defaultLocale?: string | null;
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
  /** LLM RFC: the `llm` selection/admission seam for the run path (single policy/limit authority). */
  llm?: AgentRunLlm;
  /** AR-T1: optional E1 trace store for approval spans on the human decision route. */
  traces?: TraceStore;
  /** AR-AA-NOTIFY: reviewer notification after a committed request-review (composition wires it). */
  onReviewRequested?: AgentReviewRequestedHook;
  /** The one-action page publisher's document dependencies (optional so non-page deployments still boot). */
  pagePublish?: AgentPagePublisherDeps;
  workerErrorSink?: ErrorObservationSink | null;
}

export function createAgentDomain(deps: AgentDomainDeps) {
  const registryStorage = deps.registryStorage;
  const taskStorage = deps.taskStorage;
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

  /** One resolver for a catalogue type's effective action ceiling (run start and console). */
  const policyForAgentType = async (orgId: string, agentType: string) => {
    const settings = await deps.tenantSettings?.get(orgId);
    return resolveAgentPolicy({
      agentType,
      stored: settings?.agentPolicies ?? null,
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
  // The agent mechanics that remain: per-agent action ceiling + read-only pre-enqueue rate check.
  // Token/rate/concurrency caps are enforced by `llm` admission and the limiter fed by its limits.
  const policyDeps = {
    ...(deps.tenantSettings ? { policyForAgentType } : {}),
    agentTypeOf,
    ...(deps.runtimeLimits ? { runtime: deps.runtimeLimits } : {}),
  };
  const taskService = createAgentService(taskStorage, {
    policyDeps,
    killSwitch,
    runDeps: {
      ...(deps.runTree ? { runTree: deps.runTree, runToolsOf } : {}),
      agentTypeOf,
      ...(deps.llm ? { llm: deps.llm } : {}),
    },
  });
  const registry = createAgentRegistryService({
    storage: registryStorage,
    authorization: deps.authorization,
    provisioner: deps.provisioner,
    resolveCreatorPermissions: async (orgId, _userId, userToken) => {
      const payload = await verifyTokenPayload(userToken);
      if (!payload) return [];
      const { permissions } = await resolveAuthContextFromVerifiedPayload(userToken, payload, {
        projectId: projectIdForActingOrg(orgId, zitadelProjectIdOrNull() ?? undefined),
        actingOrgId: orgId,
        issuer: zitadelIssuer(),
        allowProjectIdFallback: allowProjectIdFallbackFromEnv(process.env),
      });
      return permissions;
    },
  });
  const pagePublisher = deps.pagePublish ? createAgentPagePublisher(deps.pagePublish) : null;

  const routes = createAgentRoutes({
    service: taskService,
    taskStorage,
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
  const worker = startAgentWorker(
    taskStorage,
    deps.executor,
    {
      // Enforcement point 2 at run start is the per-agent action ceiling; the llm path enforces
      // selection/admission/usage.
      ...(deps.tenantSettings ? { budget: { policyForAgentType } } : {}),
      registryStorage,
      killSwitch,
      drafts: draftService,
      ...(deps.runtimeLimits ? { runtime: deps.runtimeLimits } : {}),
      ...(deps.llm ? { llm: deps.llm } : {}),
      ...deps.workerHooks,
    },
    deps.workerErrorSink ?? null,
  );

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
