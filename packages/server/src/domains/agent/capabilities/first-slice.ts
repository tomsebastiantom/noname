import type { ToolsInput } from "@mastra/core/agent";
import { agentCatalogueEntry } from "@noname/contracts";
import type { z } from "zod";
import { ContractError, ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import {
  type CapabilityDeclaration,
  type CapabilityHandler,
  type CapabilityRegistry,
  createCapabilityRegistry,
} from "../../capabilities";
import type { AgentToolDeps, AgentToolScope } from "../mastra/tools/registry";
import { createCapabilityDerivedTool } from "./capability-tool";
import { type AgentCapabilityMetadata, agentCapabilityDeclaration } from "./declaration";
import {
  createGenerateContentDraftCapability,
  GENERATE_CONTENT_DRAFT_CAPABILITY,
  generateContentDraftInput,
} from "./definitions/generate-content-draft";
import {
  createGenerateLayoutDraftCapability,
  GENERATE_LAYOUT_DRAFT_CAPABILITY,
  generateLayoutDraftInput,
} from "./definitions/generate-layout-draft";
import {
  createGenerateTranslatedContentDraftCapability,
  GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY,
  generateTranslatedContentDraftInput,
  translationAuthorizationRefusal,
} from "./definitions/generate-translated-content-draft";
import {
  createReadContentInventoryCapability,
  READ_CONTENT_INVENTORY_CAPABILITY,
  readContentInventoryAuthorizationRefusal,
  readContentInventoryInput,
} from "./definitions/read-content-inventory";
import {
  createReadDocumentCapability,
  READ_DOCUMENT_CAPABILITY,
  readDocumentAuthorizationRefusal,
  readDocumentInput,
} from "./definitions/read-document";

/**
 * AR-B2: the first-slice agent capability catalogue (site_builder + localization).
 *
 * These five capabilities are **internal-only**: their definitions live here and are registered
 * only in a run-local capability catalogue built from the run's per-run deps (draft sink,
 * artifact collector, token meter, agent run context). They are deliberately never registered on
 * the global HTTP/MCP registry — B1's exposure metadata is declarative, so putting them there
 * would expose them before B3 enforces connection grants and filtered `tools/list`.
 *
 * The legacy tool ids (`readDocument`, ...) are preserved because `AGENT_CATALOGUE`,
 * `AGENT_TOOL_GUARDS`, approval rows and the per-agent modules all speak them. The canonical
 * capability names follow the registry's `namespace.action` vocabulary. This table is the one
 * mapping between the two; the Mastra adapter reads the description/schema from the capability
 * definition built from the same Zod schema.
 */
export const FIRST_SLICE_AGENT_TOOL_IDS = [
  "readDocument",
  "readContentInventory",
  "generateLayoutDraft",
  "generateContentDraft",
  "generateTranslatedContentDraft",
] as const;

export type FirstSliceAgentToolId = (typeof FIRST_SLICE_AGENT_TOOL_IDS)[number];

export const FIRST_SLICE_AGENT_CAPABILITY_NAMES: Record<FirstSliceAgentToolId, string> = {
  readDocument: READ_DOCUMENT_CAPABILITY.name,
  readContentInventory: READ_CONTENT_INVENTORY_CAPABILITY.name,
  generateLayoutDraft: GENERATE_LAYOUT_DRAFT_CAPABILITY.name,
  generateContentDraft: GENERATE_CONTENT_DRAFT_CAPABILITY.name,
  generateTranslatedContentDraft: GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY.name,
};

/** The capability names for the given legacy tool ids (unknown ids contribute nothing). */
export function firstSliceCapabilityNamesForToolIds(toolIds: readonly string[]): string[] {
  const wanted = new Set(toolIds);
  return FIRST_SLICE_AGENT_TOOL_IDS.filter((id) => wanted.has(id))
    .map((id) => FIRST_SLICE_AGENT_CAPABILITY_NAMES[id])
    .sort();
}

/**
 * The internal capability ceiling for an agent run: the agent-type catalogue's tools mapped to
 * capability names. A legacy/untyped run gets all five; the tool allowlist still narrows what it
 * is offered. An unknown explicit type gets none (fail closed).
 */
export function firstSliceCapabilityNamesForAgentType(agentType: string | null): string[] {
  if (agentType === null)
    return FIRST_SLICE_AGENT_TOOL_IDS.map((id) => FIRST_SLICE_AGENT_CAPABILITY_NAMES[id]).sort();
  const entry = agentCatalogueEntry(agentType);
  return entry ? firstSliceCapabilityNamesForToolIds(entry.tools) : [];
}

const unavailableCapabilityHandler: CapabilityHandler = async () => {
  throw new ServiceUnavailableError("internal agent capability metadata registry is not invocable");
};

function authorityEntry(metadata: AgentCapabilityMetadata, schema: z.ZodType) {
  return {
    name: metadata.name,
    registration: agentCapabilityDeclaration(metadata, schema, unavailableCapabilityHandler),
  };
}

/**
 * A metadata-only registry for run-authority derivation. Composition combines it with the global
 * registry to compute agent snapshots; its handlers must never run (the run-local catalogue
 * carries the real handlers) and the registry must never be passed to a transport route.
 */
export function firstSliceAgentCapabilityAuthorityRegistry(): CapabilityRegistry {
  return createCapabilityRegistry([
    authorityEntry(READ_DOCUMENT_CAPABILITY, readDocumentInput),
    authorityEntry(READ_CONTENT_INVENTORY_CAPABILITY, readContentInventoryInput),
    authorityEntry(GENERATE_LAYOUT_DRAFT_CAPABILITY, generateLayoutDraftInput),
    authorityEntry(GENERATE_CONTENT_DRAFT_CAPABILITY, generateContentDraftInput),
    authorityEntry(
      GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY,
      generateTranslatedContentDraftInput,
    ),
  ]);
}

export interface FirstSliceCapabilityEntry {
  toolId: FirstSliceAgentToolId;
  capabilityName: string;
  schema: z.ZodType;
  declaration: CapabilityDeclaration;
  /** Map a seam authorization denial to the legacy model-visible refusal shape. */
  authorizationRefusal?: (input: unknown) => Record<string, unknown>;
}

export interface FirstSliceRunCatalogue {
  registry: CapabilityRegistry;
  entries: Record<FirstSliceAgentToolId, FirstSliceCapabilityEntry>;
}

const runCatalogues = new WeakMap<AgentToolScope, FirstSliceRunCatalogue>();

/**
 * Build (once per run scope) the run-local capability catalogue. The handlers close over the
 * run's draft sink, artifact collector, token meter and agent run context — the per-run deps
 * that cannot live in a deployment-global registry.
 */
export function firstSliceCatalogueForRun(
  deps: AgentToolDeps,
  scope: AgentToolScope,
): FirstSliceRunCatalogue {
  const cached = runCatalogues.get(scope);
  if (cached) return cached;

  const proposal = {
    aiPipeline: deps.aiPipeline,
    artifacts: scope.artifacts,
    tokens: scope.tokens,
    ...(scope.drafts ? { drafts: scope.drafts } : {}),
  };

  const entries: FirstSliceCapabilityEntry[] = [
    {
      toolId: "readDocument",
      capabilityName: READ_DOCUMENT_CAPABILITY.name,
      schema: readDocumentInput,
      authorizationRefusal: (input) => readDocumentAuthorizationRefusal(scope, input),
      declaration: createReadDocumentCapability(
        {
          storage: deps.documents,
          authorization: deps.authorization,
          runContext: scope.runContext,
        },
        scope.orgId,
      ),
    },
    {
      toolId: "readContentInventory",
      capabilityName: READ_CONTENT_INVENTORY_CAPABILITY.name,
      schema: readContentInventoryInput,
      authorizationRefusal: () => readContentInventoryAuthorizationRefusal(scope),
      declaration: createReadContentInventoryCapability(deps, scope),
    },
    {
      toolId: "generateLayoutDraft",
      capabilityName: GENERATE_LAYOUT_DRAFT_CAPABILITY.name,
      schema: generateLayoutDraftInput,
      declaration: createGenerateLayoutDraftCapability(proposal, scope.orgId),
    },
    {
      toolId: "generateContentDraft",
      capabilityName: GENERATE_CONTENT_DRAFT_CAPABILITY.name,
      schema: generateContentDraftInput,
      declaration: createGenerateContentDraftCapability(
        { ...proposal, documents: deps.documents },
        scope.orgId,
      ),
    },
    {
      toolId: "generateTranslatedContentDraft",
      capabilityName: GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY.name,
      schema: generateTranslatedContentDraftInput,
      authorizationRefusal: (input) => translationAuthorizationRefusal(scope, input),
      declaration: createGenerateTranslatedContentDraftCapability(
        {
          ...proposal,
          documents: deps.documents,
          content: deps.content,
          authorization: deps.authorization,
          runContext: scope.runContext,
        },
        scope.orgId,
      ),
    },
  ];

  const registry = createCapabilityRegistry(
    entries.map((entry) => ({ name: entry.capabilityName, registration: entry.declaration })),
  );
  const byTool = {} as Record<FirstSliceAgentToolId, FirstSliceCapabilityEntry>;
  for (const entry of entries) byTool[entry.toolId] = entry;
  const catalogue = { registry, entries: byTool };
  runCatalogues.set(scope, catalogue);
  return catalogue;
}

/** The capability-derived Mastra tool for one legacy agent tool id. */
export function agentCapabilityTool(
  toolId: FirstSliceAgentToolId,
  deps: AgentToolDeps,
  scope: AgentToolScope,
): ToolsInput[string] {
  const { registry, entries } = firstSliceCatalogueForRun(deps, scope);
  const entry = entries[toolId];
  const definition = registry.definition(entry.capabilityName);
  if (!definition) {
    throw new ContractError(`agent capability ${entry.capabilityName}`, [
      `is missing from the run-local catalogue for tool ${toolId}`,
    ]);
  }
  return createCapabilityDerivedTool({
    toolId,
    capabilityName: entry.capabilityName,
    schema: entry.schema,
    definition,
    registry,
    invocation: deps.capabilities,
    orgId: scope.orgId,
    runContext: scope.runContext,
    ...(entry.authorizationRefusal ? { authorizationRefusal: entry.authorizationRefusal } : {}),
  });
}
