import { ContractError } from "../../../kernel/errors/domain-error";
import type { AIPipeline } from "../../ai-generation";
import { bindGenerationActor } from "../generation-actor";
import {
  FIRST_SLICE_AGENT_TOOL_IDS,
  type FirstSliceAgentToolId,
} from "../capabilities/first-slice";
import type { AgentToolDeps, AgentToolScope } from "../tool-deps";
import {
  createGenerateAudienceDraftDefinition,
  createGenerateRedirectMapDraftDefinition,
  createGenerateTemplateDraftDefinition,
} from "./agents/draft-tools";
import { createReadExternalSiteDefinition } from "./agents/read-external-site";
import { READ_TOOLS } from "./agents/read-tools";
import { createCapabilityToolDefinition } from "./capability";
import type { AgentToolDefinition } from "./definition";
import { createGenerateStateMachineDraftDefinition } from "./generate-state-machine-draft";
import { createListFolderDocumentsDefinition } from "./list-folder-documents";
import { createNangoTriggerDefinition } from "./nango-trigger";
import { createPatchLayoutDraftDefinition } from "./patch-layout-draft";
import { createReadAnalyticsDefinition } from "./read-analytics";
import { createUpdateDraftFieldDefinition } from "./update-draft-field";

export type { AgentToolDeps, AgentToolReadPorts, AgentToolScope } from "../tool-deps";

/**
 * AR-C2a: the framework-neutral agent tool seam.
 *
 * This is the AR-C1/F4 module seam, framework-neutral since AR-C2. One implementation catalogue
 * (`LEGACY_AGENT_TOOL_IMPLEMENTATIONS`) defines each tool exactly once as an
 * `AgentToolDefinition`; modules declare which ids a run of a catalogue type gets; the union is
 * composed by `buildRunToolDefinitions`. The native loop adapts the definitions into validated
 * `LoopTool`s. The five first-slice tools remain capability-derived
 * (`capabilities/first-slice.ts`, AR-B2) and are composed alongside these.
 *
 * The ceiling is `resolveActiveTools` (registered id ∩ guard table) and, at the executor,
 * `resolveRunAuthority` (actor permissions ∩ catalogue ∩ channel ∩ parent grant ∩ snapshot):
 * no module can widen a run by being registered and no approval widens it either.
 */

export type AgentToolDefinitionFactory = (
  deps: AgentToolDeps,
  scope: AgentToolScope,
) => AgentToolDefinition;

/** The per-run half of a propose tool's deps: the sink, the artifact collector and the token meter. */
function proposalScope(scope: AgentToolScope, aiPipeline: AIPipeline) {
  return {
    aiPipeline: bindGenerationActor(aiPipeline, scope.runContext),
    artifacts: scope.artifacts,
    tokens: scope.tokens,
    ...(scope.drafts ? { drafts: scope.drafts } : {}),
    runContext: scope.runContext,
  };
}

/**
 * Every non-capability agent tool a run can be given, exactly once.
 *
 * The ids are the contract's vocabulary: `AGENT_CATALOGUE[].tools` and `AGENT_TOOL_GUARDS` name
 * these strings, and the catalogue/registration drift tests fail when the three lists disagree.
 * Capability-derived ids (`FIRST_SLICE_AGENT_TOOL_IDS`) are intentionally absent: their source is
 * the B2 capability definition, not a second tool factory.
 */
export const LEGACY_AGENT_TOOL_IMPLEMENTATIONS: Record<string, AgentToolDefinitionFactory> = {
  // ---- reads -----------------------------------------------------------------------------------------------------
  readAnalytics: (deps, scope) => createReadAnalyticsDefinition(deps.analytics, scope.orgId),
  listFolderDocuments: (deps, scope) =>
    createListFolderDocumentsDefinition(
      { storage: deps.documents, authorization: deps.authorization, runContext: scope.runContext },
      scope.orgId,
    ),
  readActivityTypes: (deps, scope) => READ_TOOLS.readActivityTypes(deps, scope),
  readReportDataset: (deps, scope) => READ_TOOLS.readReportDataset(deps, scope),
  readOrders: (deps, scope) => READ_TOOLS.readOrders(deps, scope),
  readDeliveries: (deps, scope) => READ_TOOLS.readDeliveries(deps, scope),
  readReplaySessions: (deps, scope) => READ_TOOLS.readReplaySessions(deps, scope),
  readFeatureFlags: (deps, scope) => READ_TOOLS.readFeatureFlags(deps, scope),
  // The migration agent's one external read (L43): a bounded, enveloped outline through the tenant's connected source.
  readExternalSite: createReadExternalSiteDefinition,
  // ---- proposals -------------------------------------------------------------------------------------------------
  generateStateMachineDraft: (deps, scope) =>
    createGenerateStateMachineDraftDefinition(
      { ...proposalScope(scope, deps.aiPipeline) },
      scope.orgId,
    ),
  generateAudienceDraft: (deps, scope) =>
    createGenerateAudienceDraftDefinition(
      {
        activityTypes: deps.reads?.activityTypes ?? null,
        ...proposalScope(scope, deps.aiPipeline),
      },
      scope.orgId,
    ),
  generateTemplateDraft: (deps, scope) =>
    createGenerateTemplateDraftDefinition(
      { documents: deps.documents, ...proposalScope(scope, deps.aiPipeline) },
      scope.orgId,
    ),
  generateRedirectMapDraft: (deps, scope) =>
    createGenerateRedirectMapDraftDefinition(
      { ...proposalScope(scope, deps.aiPipeline) },
      scope.orgId,
    ),
  // ---- the untyped/editor path: its two live writes and the legacy integration call -----------------------------
  updateDraftField: (deps, scope) =>
    createUpdateDraftFieldDefinition(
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
    createPatchLayoutDraftDefinition(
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
  nango_trigger: (deps, scope) => createNangoTriggerDefinition(deps.integrations, scope.orgId),
};

/**
 * Every agent tool id exactly once, as a neutral definition factory.
 *
 * Capability-derived ids are built from the B2 run-local catalogue; the five first-slice tools are
 * therefore not reimplemented here. Tests and the native mock runner use this map when they need
 * "the tool for id X" without composing a whole module.
 */
export const AGENT_TOOL_IMPLEMENTATIONS: Record<string, AgentToolDefinitionFactory> = {
  ...LEGACY_AGENT_TOOL_IMPLEMENTATIONS,
  ...Object.fromEntries(
    FIRST_SLICE_AGENT_TOOL_IDS.map((id) => [
      id,
      ((deps: AgentToolDeps, scope: AgentToolScope) =>
        createCapabilityToolDefinition(
          id as FirstSliceAgentToolId,
          deps,
          scope,
        )) satisfies AgentToolDefinitionFactory,
    ]),
  ),
};

/**
 * Every tool id the agent seam implements, capability-derived ids included.
 *
 * `NATIVE_READY` is the set the native loop can serve: first-slice ids through the capability
 * catalogue, every id in `LEGACY_AGENT_TOOL_IMPLEMENTATIONS` through its neutral definition.
 */
export const REGISTERED_AGENT_TOOL_IDS: readonly string[] = [
  ...new Set([...Object.keys(LEGACY_AGENT_TOOL_IMPLEMENTATIONS), ...FIRST_SLICE_AGENT_TOOL_IDS]),
].sort();

export function isRegisteredAgentToolId(id: string): boolean {
  return (REGISTERED_AGENT_TOOL_IDS as readonly string[]).includes(id);
}

/**
 * A tool module: the catalogue types it serves, and the tool ids a run of those types gets from it.
 *
 * `forAgentTypes: ["*"]` means "every run, typed or not" — the shared modules. A per-agent module
 * declares its own type, so its file is its catalogue line.
 */
export interface AgentToolModule {
  /** Catalogue types this module serves; `*` serves every run. */
  readonly forAgentTypes: readonly string[];
  /** The tool ids this module provides — the declaration. `tools()` is its realisation. */
  readonly ids: readonly string[];
  /** The definitions this module builds (legacy neutral factories and capability-derived tool definitions). */
  tools(
    deps: AgentToolDeps,
    scope: AgentToolScope,
    options?: { includeCapability?: boolean },
  ): Record<string, AgentToolDefinition>;
}

/**
 * Build a module from tool ids.
 *
 * The module builds its tools from the neutral definition catalogue, so "the ids a module
 * declares" and "the tools a run gets" cannot disagree. Unknown ids fail at import, where the lane
 * that made the wiring mistake sees it.
 */
export function agentModule(
  forAgentTypes: readonly string[],
  ids: readonly string[],
): AgentToolModule {
  const unknown = ids.filter((id) => !isRegisteredAgentToolId(id));
  if (unknown.length > 0) {
    // A wiring mistake, not a runtime condition: fail at import, where the lane that made it sees it.
    throw new ContractError(`agent tool module (${unknown.join(", ")})`, [
      `names unimplemented tools: ${unknown.join(", ")}`,
    ]);
  }
  return {
    forAgentTypes,
    ids: [...ids],
    tools(deps, scope, options) {
      const tools: Record<string, AgentToolDefinition> = {};
      const includeCapability = options?.includeCapability ?? true;
      for (const id of ids) {
        if (!includeCapability && (FIRST_SLICE_AGENT_TOOL_IDS as readonly string[]).includes(id)) {
          continue;
        }
        const factory = LEGACY_AGENT_TOOL_IMPLEMENTATIONS[id];
        if (factory) {
          tools[id] = factory(deps, scope);
          continue;
        }
        if ((FIRST_SLICE_AGENT_TOOL_IDS as readonly string[]).includes(id)) {
          tools[id] = createCapabilityToolDefinition(id as FirstSliceAgentToolId, deps, scope);
        }
      }
      return tools;
    },
  };
}

/**
 * The untyped/editor run's tools — the pre-F4 set, unchanged.
 *
 * This is what keeps the editor's live-patch path working: a run with no catalogue type (or an
 * unknown/legacy agent) gets exactly these, the same tools it had before the seam existed.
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
export const sharedReadModule = agentModule(
  ["*"],
  [...Object.keys(READ_TOOLS), "readContentInventory"],
);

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
 * Per-agent modules are registered through `modules.ts` (the aggregator imports this file first)
 * to keep the ESM evaluation order one-way.
 */
export const AGENT_TOOL_MODULES: readonly AgentToolModule[] = [
  agentModule(["*"], DEFAULT_TOOL_IDS),
  sharedReadModule,
  sharedProposeModule,
];

/**
 * Register a per-agent module from `agents/*.ts`.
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
 * The tool definitions a run of this catalogue type starts from, before the ceiling.
 *
 * Capability-derived definitions are included by default for the module seam/tests that need a
 * definition by id; the native loop passes `includeCapability: false` and builds the five
 * capability tools once from the B2 catalogue through its authority-failure-aware adapter.
 */
export function buildRunToolDefinitions(
  deps: AgentToolDeps,
  scope: AgentToolScope,
  agentType: string | null,
  options: { includeCapability?: boolean } = {},
): Record<string, AgentToolDefinition> {
  const tools: Record<string, AgentToolDefinition> = {};
  const includeCapability = options.includeCapability ?? true;
  for (const module of AGENT_TOOL_MODULES) {
    if (!moduleServes(module, agentType)) continue;
    Object.assign(tools, module.tools(deps, scope, { includeCapability }));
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
