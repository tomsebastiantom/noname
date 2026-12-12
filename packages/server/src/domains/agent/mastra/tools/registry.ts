import type { ToolsInput } from "@mastra/core/agent";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type {
  ContentDocumentService,
  DocumentStorage,
  LayoutDocumentService,
} from "../../../../kernel/documents/ports";
import { ContractError } from "../../../../kernel/errors/domain-error";
import type { AIPipeline } from "../../../ai-generation/ports";
import type { AnalyticsService } from "../../../analytics/ports";
import type { ActivityTypeRegistry } from "../../../audiences/activity-rules";
import type { LayoutCollabRoomManager } from "../../../collab";
import type { OrderRowSource } from "../../../commerce/read-order-rows";
import type { FlagService } from "../../../flags/ports";
import type { IntegrationsService } from "../../../integrations/ports";
import type { DeliveryRowSource } from "../../../notifications/read-delivery-rows";
import type { DatasetRegistry } from "../../../reports/ports";
import type { StateMachineRuntime } from "../../../runtime/ports";
import type { SecretsService } from "../../../secrets/ports";
import type { AgentCollabRuntime } from "../../collab/agent-collab-runtime";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import type { AgentRunContext, TokenAccumulator } from "../context";
import {
  createGenerateAudienceDraftTool,
  createGenerateRedirectMapDraftTool,
  createGenerateTemplateDraftTool,
  createGenerateTranslatedContentDraftTool,
} from "./agents/draft-tools";
import { createReadExternalSiteTool } from "./agents/read-external-site";
import { READ_TOOLS } from "./agents/read-tools";
import { createGenerateContentDraftTool } from "./generate-content-draft";
import { createGenerateLayoutDraftTool } from "./generate-layout-draft";
import { createGenerateStateMachineDraftTool } from "./generate-state-machine-draft";
import { createListFolderDocumentsTool } from "./list-folder-documents";
import { createNangoTriggerTool } from "./nango-trigger";
import { createPatchLayoutDraftTool } from "./patch-layout-draft";
import { createReadAnalyticsTool } from "./read-analytics";
import { createReadDocumentTool } from "./read-document";
import { createUpdateDraftFieldTool } from "./update-draft-field";

/**
 * The tool-module seam (F4 §5.1, D3).
 *
 * Before this file, "the orchestrate tool set" was one 50-line object literal in `executor.ts`: six agent lanes adding a
 * tool each would have edited the same object and conflicted on the fourth merge. The seam has three parts:
 *
 * 1. **One implementation catalogue** — {@link AGENT_TOOL_IMPLEMENTATIONS}: tool id → factory. A tool exists exactly
 *    once, and the drift test can ask "is every catalogue tool implemented?" of one map.
 * 2. **Modules** — a module declares the catalogue types it serves and the tool ids it provides. `tools()` is derived
 *    from those ids, so a module cannot drift from its own declaration.
 * 3. **One composition** — {@link buildRunTools}: the union of the modules that serve this run's catalogue type.
 *
 * The ceiling is **not** here: `resolveActiveTools` still narrows the union to the catalogue entry ∩ the registration ∩
 * the recorded approvals, so no module can widen a run by being registered (F4 §13 item 1).
 */

/** What a tool needs from the rest of the system: resolved once per executor, not once per call. */
export interface AgentToolDeps {
  secrets: Pick<SecretsService, "resolveLlmApiKey">;
  authorization: AuthorizationPort;
  /** The full storage: reads and the content write validator both go through it (org-scoped in SQL). */
  documents: DocumentStorage;
  analytics: AnalyticsService;
  integrations: Pick<IntegrationsService, "triggerOAuthAction">;
  aiPipeline: AIPipeline;
  layout: Pick<LayoutDocumentService, "create" | "update" | "get">;
  content: Pick<
    ContentDocumentService,
    "create" | "updateById" | "findById" | "findByType" | "search"
  >;
  runtime: Pick<StateMachineRuntime, "define">;
  layoutCollabRooms: Pick<
    LayoutCollabRoomManager,
    "getSpec" | "applySpec" | "flushPersist" | "broadcastAgentTask"
  >;
  /**
   * The read surface (F4 gap G2). Optional so a test can build the seam without the reports domain; a read tool whose
   * port is missing refuses with `read_port_unavailable` rather than pretending to read nothing.
   */
  reads?: AgentToolReadPorts;
}

/** Ports the shared read tools draw on. Every one is already org-scoped at the call. */
export interface AgentToolReadPorts {
  orders: OrderRowSource;
  deliveries: DeliveryRowSource;
  /**
   * The dataset registry, as a thunk.
   *
   * Reports is composed **after** the agent domain in `bootstrap.ts` (forms must exist first, and reports owns the
   * registry over the row sources and forms submissions). A thunk resolves the same instance the console reads instead
   * of building a second registry that could drift — the late-binding shape this file's neighbours already use
   * (`siteDomain` in `bootstrap.ts`, `setAgentIdentityResolver`).
   */
  datasets: () => DatasetRegistry;
  flags: Pick<FlagService, "list" | "get">;
  activityTypes: ActivityTypeRegistry;
}

/** Everything one run contributes to its tools: the sink, its artifacts, its token meter, its context. */
export interface AgentToolScope {
  orgId: string;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
  runContext: AgentRunContext | null;
  /** The worker's draft sink. Absent → a propose tool refuses (`draft_sink_unavailable`), never writes live. */
  drafts?: AgentDraftSink;
  collabRuntime: AgentCollabRuntime;
}

/** One tool's factory. `ToolsInput[string]` is Mastra's tool type, so nothing downstream needs a cast. */
export type AgentToolFactory = (deps: AgentToolDeps, scope: AgentToolScope) => ToolsInput[string];

/** The per-run half of a propose tool's deps: the sink, the artifact collector and the token meter. */
function proposalScope(scope: AgentToolScope) {
  return {
    artifacts: scope.artifacts,
    tokens: scope.tokens,
    ...(scope.drafts ? { drafts: scope.drafts } : {}),
  };
}

/**
 * Every tool a run can be given, exactly once.
 *
 * The ids are the contract's vocabulary: `AGENT_CATALOGUE[].tools` and `AGENT_TOOL_GUARDS` name these strings, and
 * `catalogue-tools-registered.test.ts` fails when the three lists disagree.
 */
export const AGENT_TOOL_IMPLEMENTATIONS: Record<string, AgentToolFactory> = {
  // ---- reads -----------------------------------------------------------------------------------------------------
  readAnalytics: (deps, scope) => createReadAnalyticsTool(deps.analytics, scope.orgId),
  readDocument: (deps, scope) =>
    createReadDocumentTool(
      { storage: deps.documents, authorization: deps.authorization, runContext: scope.runContext },
      scope.orgId,
    ),
  listFolderDocuments: (deps, scope) =>
    createListFolderDocumentsTool(
      { storage: deps.documents, authorization: deps.authorization, runContext: scope.runContext },
      scope.orgId,
    ),
  readContentInventory: (deps, scope) => READ_TOOLS.readContentInventory(deps, scope),
  readActivityTypes: (deps, scope) => READ_TOOLS.readActivityTypes(deps, scope),
  readReportDataset: (deps, scope) => READ_TOOLS.readReportDataset(deps, scope),
  readOrders: (deps, scope) => READ_TOOLS.readOrders(deps, scope),
  readDeliveries: (deps, scope) => READ_TOOLS.readDeliveries(deps, scope),
  readReplaySessions: (deps, scope) => READ_TOOLS.readReplaySessions(deps, scope),
  readFeatureFlags: (deps, scope) => READ_TOOLS.readFeatureFlags(deps, scope),
  // The migration agent's one external read (L43): a bounded, enveloped outline through the tenant's connected source.
  readExternalSite: createReadExternalSiteTool,
  // ---- proposals -------------------------------------------------------------------------------------------------
  generateLayoutDraft: (deps, scope) =>
    createGenerateLayoutDraftTool(
      { aiPipeline: deps.aiPipeline, ...proposalScope(scope) },
      scope.orgId,
    ),
  generateContentDraft: (deps, scope) =>
    createGenerateContentDraftTool(
      { aiPipeline: deps.aiPipeline, documents: deps.documents, ...proposalScope(scope) },
      scope.orgId,
    ),
  generateStateMachineDraft: (deps, scope) =>
    createGenerateStateMachineDraftTool(
      { aiPipeline: deps.aiPipeline, ...proposalScope(scope) },
      scope.orgId,
    ),
  generateAudienceDraft: (deps, scope) =>
    createGenerateAudienceDraftTool(
      {
        aiPipeline: deps.aiPipeline,
        activityTypes: deps.reads?.activityTypes ?? null,
        ...proposalScope(scope),
      },
      scope.orgId,
    ),
  generateTemplateDraft: (deps, scope) =>
    createGenerateTemplateDraftTool(
      { aiPipeline: deps.aiPipeline, documents: deps.documents, ...proposalScope(scope) },
      scope.orgId,
    ),
  generateTranslatedContentDraft: (deps, scope) =>
    createGenerateTranslatedContentDraftTool(
      {
        aiPipeline: deps.aiPipeline,
        documents: deps.documents,
        content: deps.content,
        authorization: deps.authorization,
        runContext: scope.runContext,
        ...proposalScope(scope),
      },
      scope.orgId,
    ),
  generateRedirectMapDraft: (deps, scope) =>
    createGenerateRedirectMapDraftTool(
      { aiPipeline: deps.aiPipeline, ...proposalScope(scope) },
      scope.orgId,
    ),
  // ---- the untyped/editor path: its two live writes -------------------------------------------------------------
  updateDraftField: (deps, scope) =>
    createUpdateDraftFieldTool(
      {
        storage: deps.documents,
        content: deps.content,
        authorization: deps.authorization,
        artifacts: scope.artifacts,
        runContext: scope.runContext,
        collabRuntime: scope.collabRuntime,
      },
      scope.orgId,
    ),
  patchLayoutDraft: (deps, scope) =>
    createPatchLayoutDraftTool(
      {
        storage: deps.documents,
        layout: deps.layout,
        authorization: deps.authorization,
        artifacts: scope.artifacts,
        runContext: scope.runContext,
        layoutCollabRooms: deps.layoutCollabRooms,
        collabRuntime: scope.collabRuntime,
      },
      scope.orgId,
    ),
  nango_trigger: (deps, scope) => createNangoTriggerTool(deps.integrations, scope.orgId),
};

/** Every implemented tool id. The registration drift test compares this with the contract's two lists. */
export const REGISTERED_AGENT_TOOL_IDS: readonly string[] = Object.keys(
  AGENT_TOOL_IMPLEMENTATIONS,
).sort();

/**
 * A tool module: the catalogue types it serves, and the tool ids a run of those types gets from it.
 *
 * `forAgentTypes: ["*"]` means "every run, typed or not" — the shared modules. A per-agent module (L38–L43) declares
 * its own type, so its file **is** its catalogue line: `agentModule(["analyst"], [...ids])`.
 */
export interface AgentToolModule {
  /** Catalogue types this module serves; `*` serves every run. */
  readonly forAgentTypes: readonly string[];
  /** The tool ids this module provides — the declaration. `tools()` is its realisation. */
  readonly ids: readonly string[];
  tools(deps: AgentToolDeps, scope: AgentToolScope): ToolsInput;
}

/**
 * Build a module from tool ids.
 *
 * The module builds its tools from {@link AGENT_TOOL_IMPLEMENTATIONS}, so "the ids a module declares" and "the tools a
 * run gets" cannot disagree — the alternative (each module constructing its tools inline) is how a lane's file drifts
 * from its catalogue line.
 */
export function agentModule(
  forAgentTypes: readonly string[],
  ids: readonly string[],
): AgentToolModule {
  const unknown = ids.filter((id) => !(id in AGENT_TOOL_IMPLEMENTATIONS));
  if (unknown.length > 0) {
    // A wiring mistake, not a runtime condition: fail at import, where the lane that made it sees it.
    throw new ContractError(`agent tool module (${unknown.join(", ")})`, [
      `names unimplemented tools: ${unknown.join(", ")}`,
    ]);
  }
  return {
    forAgentTypes,
    ids: [...ids],
    tools(deps, scope) {
      const tools: ToolsInput = {};
      for (const id of ids) {
        const factory = AGENT_TOOL_IMPLEMENTATIONS[id];
        // `agentModule` already refused an unknown id at construction; this guard is for the compiler under
        // `noUncheckedIndexedAccess`, and it keeps the invariant checkable in one place.
        if (!factory)
          throw new ContractError(`agent tool module (${id})`, [
            `names an unimplemented tool: ${id}`,
          ]);
        tools[id] = factory(deps, scope);
      }
      return tools;
    },
  };
}

/**
 * The untyped/editor run's tools — the pre-F4 set, unchanged.
 *
 * This is what keeps the editor's live-patch path working: a run with no catalogue type (or an unknown/legacy agent)
 * gets exactly these, the same tools it had before the seam existed.
 */
export const DEFAULT_TOOL_IDS = [
  "readAnalytics",
  "readDocument",
  "listFolderDocuments",
  "nango_trigger",
  "generateLayoutDraft",
  "generateContentDraft",
  "generateStateMachineDraft",
  "updateDraftField",
  "patchLayoutDraft",
] as const;

/** The shared read tools, in one module. */
export const sharedReadModule = agentModule(["*"], Object.keys(READ_TOOLS));

/** The shared propose tools, in one module: every draft kind the six agents propose. */
export const sharedProposeModule = agentModule(
  ["*"],
  [
    "generateLayoutDraft",
    "generateContentDraft",
    "generateStateMachineDraft",
    "generateAudienceDraft",
    "generateTemplateDraft",
    "generateTranslatedContentDraft",
    "generateRedirectMapDraft",
  ],
);

/**
 * The registry: every module a run may draw from.
 *
 * **L38–L43 add one import and one array entry each** (the wiring request in the plan's §12.4, merged by the
 * integrator). A per-agent module narrows what its runs can draw from, and `tools/agents/fixtures.ts` asserts its ids
 * equal the catalogue line exactly.
 */
export const AGENT_TOOL_MODULES: readonly AgentToolModule[] = [
  agentModule(["*"], DEFAULT_TOOL_IDS),
  sharedReadModule,
  sharedProposeModule,
];

/**
 * Register a per-agent module (L38–L43) from `tools/modules.ts`.
 *
 * Why registration instead of an import list here: a per-agent module imports `agentModule` from this file, so a static
 * import of that module from here closes the cycle `registry → analyst → registry`; ESM then evaluates the module body
 * before `AGENT_TOOL_IMPLEMENTATIONS` initialises and `agentModule()` throws a TDZ `ReferenceError` at import. The
 * aggregator (`tools/modules.ts`) imports this file **first** and the per-agent modules second, which keeps the
 * evaluation order one-way and lets a lane's file stay the one-line catalogue assertion the plan promises.
 */
export function registerAgentModule(module: AgentToolModule): void {
  const duplicate = AGENT_TOOL_MODULES.find(
    (existing) =>
      existing !== module &&
      existing.forAgentTypes.join(",") === module.forAgentTypes.join(",") &&
      existing.ids.join(",") === module.ids.join(","),
  );
  if (duplicate) {
    throw new ContractError(`agent tool module (${module.forAgentTypes.join(", ")})`, [
      "registers the same types and ids twice",
    ]);
  }
  (AGENT_TOOL_MODULES as AgentToolModule[]).push(module);
}

/** Does this module serve a run of `agentType` (null = an untyped run)? */
export function moduleServes(module: AgentToolModule, agentType: string | null): boolean {
  if (module.forAgentTypes.includes("*")) return true;
  return agentType !== null && module.forAgentTypes.includes(agentType);
}

/**
 * The tools a run of this catalogue type starts from, **before** the ceiling.
 *
 * The union is deliberately generous for a typed run: `resolveActiveTools` narrows it to the catalogue entry ∩ the
 * registration ∩ the recorded approvals in one place, so "what the run may use" has exactly one answer.
 */
export function buildRunTools(
  deps: AgentToolDeps,
  scope: AgentToolScope,
  agentType: string | null,
): ToolsInput {
  const tools: ToolsInput = {};
  for (const module of AGENT_TOOL_MODULES) {
    if (!moduleServes(module, agentType)) continue;
    Object.assign(tools, module.tools(deps, scope));
  }
  return tools;
}

/** Every tool id the modules provide for a run of this type — the fixture's and the drift test's input. */
export function toolIdsForAgentType(agentType: string | null): string[] {
  const ids = new Set<string>();
  for (const module of AGENT_TOOL_MODULES) {
    if (!moduleServes(module, agentType)) continue;
    for (const id of module.ids) ids.add(id);
  }
  return [...ids].sort();
}
