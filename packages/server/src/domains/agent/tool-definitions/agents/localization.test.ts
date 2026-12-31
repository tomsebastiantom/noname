import { PERMISSIONS } from "@noname/auth";
import { AGENT_CATALOGUE, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../../../ai-generation/errors";
import {
  type AgentSystemPromptContext,
  agentSystemPrompt,
} from "../../../ai-generation/prompts/agent-system";
import type { AgentExecutorLifecycleDeps } from "../../executor-deps";
import { runMockOrchestrate, scriptForCatalogueType } from "../../native/testing/mock-runner";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import { resolveActiveTools } from "../active-tools";
// The registration side effect: `modules.ts` imports the per-agent modules and calls `registerAgentModule`, which is
// what a run does at boot. Importing it here is the lane's wiring assertion.
import "../modules";
import {
  AGENT_TOOL_MODULES,
  buildRunToolDefinitions,
  moduleServes,
  toolIdsForAgentType,
} from "../registry";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  FIXTURE_ORG_ID,
  FIXTURE_TASK_ID,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";
import { localizationModule } from "./localization";

/**
 * Lane L41 — the localization agent (F4 §9, §12.4).
 *
 * L36 built the seam, `generateTranslatedContentDraft` and the locale-aware payload; this lane's contract is narrow:
 *
 * 1. the module **is** the catalogue line (`readContentInventory`, `readDocument`, `generateTranslatedContentDraft`) and
 *    holds no live-write tool;
 * 2. the per-type mock script drives a real `localization` run end to end: read the inventory, propose exactly one
 *    `content` **update** carrying the target locale, write nothing live;
 * 3. a run is refused **at proposal** — an unsupported locale, a missing locale, a document outside the tenant, or a
 *    translation payload that could not apply — and nothing is stored, so a reviewer never receives a draft that cannot
 *    apply and no refusal leaves a row behind (§9.1, D4);
 * 4. the instructions the model receives carry the plan's invariants: localizable fields only, update-never-copy, legal
 *    pages flagged for a person.
 *
 * The page schema and the live entry below are the documents domain's own shapes (the same ones `draft-tools.test.ts`
 * uses): faking anything looser would test this file instead of the tool.
 */

const LOCALIZATION_TOOLS = expectedToolIdsFor("localization");
const LOCALES = ["en-US", "fr-CA"];

const pageSchema = {
  id: "type-page",
  orgId: FIXTURE_ORG_ID,
  name: "page",
  schema: { fields: [{ key: "title", type: "text", isLocalizable: true, required: true }] },
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};

const aboutPage = {
  id: "content-1",
  orgId: FIXTURE_ORG_ID,
  type: "page",
  key: "about",
  status: "published",
  segment: null,
  collectionId: null,
  version: 2,
  baseVersion: null,
  environment: "live" as const,
  data: { title: { "en-US": "About us" } },
  createdAt: new Date("2026-12-01T00:00:00.000Z"),
  updatedAt: new Date("2026-12-01T00:00:00.000Z"),
};

/** A pipeline double that validates the candidate exactly as `AIPipeline.generateDraft` does (retry = 2 attempts). */
function pipelineReturning(proposal: unknown) {
  return vi.fn(
    async (
      _orgId: string,
      target: string,
      input: { validate: (candidate: unknown) => Promise<{ ok: boolean; problems?: string[] }> },
    ) => {
      expect(target).toBe("translation");
      const verdict = await input.validate(proposal);
      if (!verdict.ok) throw new AgentGenerationInvalidError(target, verdict.problems ?? [], 2);
      return {
        generationId: "generation-localization-1",
        model: "mock",
        tokens: 5,
        attempts: 1,
        mode: "mock" as const,
        proposal,
      };
    },
  );
}

/**
 * The deployment half of a localization run: a tenant with `en-US` + `fr-CA` enabled and one published `page` entry,
 * with the live writes spied on so "nothing was written" is checkable.
 */
function executorDeps(options: { proposal?: unknown } = {}) {
  const generateDraft = pipelineReturning(options.proposal ?? { title: "À propos" });
  const layoutCreate = vi.fn(async () => ({ id: "layout-1" }));
  const contentCreate = vi.fn(async () => ({ id: "content-created" }));
  const contentUpdate = vi.fn(async () => ({ id: "content-1" }));
  const runtimeDefine = vi.fn(async (_orgId: string, definition: unknown) => definition);
  const documentStorage = {
    ...fixtureToolDeps().documents,
    findContentTypeByName: async () => pageSchema,
    getTenantSettings: async () => ({ locales: LOCALES, defaultLocale: "en-US" }),
  };
  const content = {
    create: contentCreate,
    updateById: contentUpdate,
    // The entry the operator opened; any other id is "not in this tenant" (D9: another tenant's id is also not found).
    findById: async (_orgId: string, id: string) => (id === "content-1" ? aboutPage : null),
    findByType: async () => [],
    search: async () => [],
  };
  const deps = fixtureToolDeps({
    aiPipeline: { generateDraft } as never,
    documents: documentStorage as never,
    content: content as never,
    layout: { create: layoutCreate } as never,
    runtime: { define: runtimeDefine } as never,
  });
  return {
    deps: deps as unknown as AgentExecutorLifecycleDeps,
    generateDraft,
    layoutCreate,
    contentCreate,
    contentUpdate,
    runtimeDefine,
  };
}

/** Execute one built tool the way the mock script does (no model, no options). */
function callTool(tools: ReturnType<typeof buildRunToolDefinitions>, id: string, args: unknown) {
  const tool = tools[id] as { execute?: (a: unknown, o: unknown) => Promise<unknown> } | undefined;
  if (!tool?.execute) throw new Error(`the localization run has no tool ${id}`);
  return tool.execute(args, {} as never);
}

const RUN_INPUT = {
  taskId: FIXTURE_TASK_ID,
  registeredAgentId: "agent-localization-1",
  agentSlug: "localization-agent",
  onBehalfOf: "user-fixture",
  agentType: "localization",
  // The delegator's grant: the route records this, and `readContentInventory` checks it (least privilege).
  actorGrant: { permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
};

function runLocalization(
  deps: AgentExecutorLifecycleDeps,
  onDraft: (proposal: { kind: string }) => Promise<{ id: string }>,
  extra: Record<string, unknown> = {},
) {
  return runMockOrchestrate(
    deps,
    FIXTURE_ORG_ID,
    "Translate the about page into fr-CA",
    { ...RUN_INPUT, ...extra },
    // The ceiling a real localization run gets: its catalogue line, all approved for the run.
    LOCALIZATION_TOOLS,
    undefined,
    onDraft,
    "localization",
  );
}

describe("the localization module is its catalogue line", () => {
  it("declares exactly the tools the localization entry names", () => {
    expect(localizationModule.ids).toEqual(expectedToolIdsFor("localization"));
    // Pinned literally as well: the fixture reads the contract, and this line is what the plan says the entry is (§5.2).
    expect(localizationModule.ids).toEqual([
      "generateTranslatedContentDraft",
      "readContentInventory",
      "readDocument",
    ]);
    expect(localizationModule.forAgentTypes).toEqual(["localization"]);
    expect(
      Object.keys(localizationModule.tools(fixtureToolDeps(), fixtureToolScope())).sort(),
    ).toEqual(localizationModule.ids);
    // §5.6/G3: translation is a `content` draft carrying `locale`, not a new draft kind (D2).
    expect(expectedDraftKindsFor("localization")).toEqual(["content"]);
    // The definition the console renders makes the plan's §9.1 promise too: legal pages are flagged, not translated.
    const entry = AGENT_CATALOGUE.find((candidate) => candidate.type === "localization");
    expect(entry?.summary).toMatch(/legal pages/i);
  });

  it("serves localization runs only", () => {
    expect(moduleServes(localizationModule, "localization")).toBe(true);
    for (const other of ["analyst", "audience", "migration", "ops", "site_builder", "automation"]) {
      expect(moduleServes(localizationModule, other), other).toBe(false);
    }
    // An untyped (editor) run gets no per-agent module.
    expect(moduleServes(localizationModule, null)).toBe(false);
    for (const id of LOCALIZATION_TOOLS) expect(toolIdsForAgentType("localization")).toContain(id);
  });

  it("puts no live-write tool in the module or in the localization ceiling (D10)", () => {
    for (const tool of LIVE_WRITE_TOOLS) {
      expect(localizationModule.ids, `${tool} in the localization module`).not.toContain(tool);
    }
    // The ceiling is the second line of the same defence: even with every catalogue tool approved, a localization run
    // cannot be handed `patchLayoutDraft`, `updateDraftField` or `publish`.
    const active = resolveActiveTools([...LOCALIZATION_TOOLS]);
    expect(active.sort()).toEqual(LOCALIZATION_TOOLS);
    for (const tool of LIVE_WRITE_TOOLS) expect(active).not.toContain(tool);
    expect(active).not.toContain("publish");
    // Every step of the deterministic script names a tool this ceiling grants (no borrowed editor tool).
    for (const step of scriptForCatalogueType("localization")) {
      expect(LOCALIZATION_TOOLS).toContain(step.tool);
    }
  });

  it("keeps the agent's typed instructions aligned with that ceiling (§9.1, §5.5)", () => {
    // The prompt fragment lives where the plan puts it (`prompts/agent-system.ts`, per-agent brief) and is composed with
    // the run's real tool list; this asserts the definition the model reads matches what the seam gives it.
    const prompt = agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: FIXTURE_TASK_ID,
      agentType: "localization",
      tools: LOCALIZATION_TOOLS,
      draftKinds: expectedDraftKindsFor("localization"),
    });
    // Only the localizable fields, merged onto the existing document — an update, never a copy (§9.1).
    expect(prompt).toContain("target locale");
    expect(prompt).toContain("localizable fields");
    expect(prompt).toContain("an update, never a copy");
    // The target language maps to an enabled locale from the tenant vocabulary; it never invents one.
    expect(prompt).toMatch(/map the target language in the request to an enabled locale/i);
    expect(prompt).toMatch(/French to fr-CA/);
    expect(prompt).toMatch(/one translated update per missing entry/i);
    // The locale argument annotates `hasLocale`; it does not filter a list the model can misread as complete.
    expect(prompt).toMatch(/annotates each entry's hasLocale and does not filter the list/i);
    // The inventory takes a registered type; it does not enumerate content types. The vocabulary is conditional.
    expect(prompt).toMatch(
      /if a tenant vocabulary block is present in this prompt, it lists the registered content types/i,
    );
    expect(prompt).toMatch(
      /if it is absent or incomplete, say which names or locales could not be loaded/i,
    );
    // Legal pages are flagged for a person rather than translated (§9.1), and recorded as such in the summary (§9.4).
    expect(prompt).toMatch(/legal pages .*for a person instead of translating them/i);
    // Propose, never apply, and the tools it names are the three above.
    expect(prompt).toContain("PROPOSE exactly these kinds of draft: content");
    expect(prompt).toContain("never yours to do");
    for (const id of LOCALIZATION_TOOLS) expect(prompt).toContain(id);
    for (const tool of LIVE_WRITE_TOOLS) expect(prompt).not.toContain(tool);
  });

  function localizationPrompt(tenantVocabulary?: AgentSystemPromptContext["tenantVocabulary"]) {
    return agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: FIXTURE_TASK_ID,
      agentType: "localization",
      tools: LOCALIZATION_TOOLS,
      draftKinds: expectedDraftKindsFor("localization"),
      ...(tenantVocabulary ? { tenantVocabulary } : {}),
    });
  }

  it("handles an absent vocabulary block without asking the model to invent names", () => {
    const prompt = localizationPrompt();
    expect(prompt).not.toContain('label="tenant-vocabulary"');
    expect(prompt).toMatch(
      /if it is absent or incomplete, say which names or locales could not be loaded/i,
    );
    expect(prompt).toMatch(/ask instead of inventing one/i);
    expect(prompt).toMatch(/never invent a locale/i);
  });

  it("handles a types-only vocabulary without inventing locales", () => {
    const prompt = localizationPrompt({
      contentTypes: ["page"],
      locales: [],
      defaultLocale: null,
      truncated: false,
    });
    expect(prompt).toContain('label="tenant-vocabulary"');
    expect(prompt).toContain('"contentTypes"');
    expect(prompt).toContain('"page"');
    expect(prompt).toContain('"locales": []');
    expect(prompt).toContain('"defaultLocale": null');
    expect(prompt).toMatch(/if it is absent or incomplete/i);
  });

  it("handles a locales-only vocabulary without inventing content types", () => {
    const prompt = localizationPrompt({
      contentTypes: [],
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      truncated: false,
    });
    expect(prompt).toContain('label="tenant-vocabulary"');
    expect(prompt).toContain('"locales"');
    expect(prompt).toContain('"fr-CA"');
    expect(prompt).toContain('"contentTypes": []');
    expect(prompt).toMatch(/if it is absent or incomplete/i);
  });
});

describe("registration through tools/modules.ts (the lane's wiring regression)", () => {
  it("registers the localization module on import, with its catalogue line's ids", () => {
    // Exactly one per-agent module serves `localization`, and it is this lane's module — so a duplicate registration or
    // a forgotten `registerAgentModule(...)` call fails here rather than as a run with the wrong tools.
    const perAgent = AGENT_TOOL_MODULES.filter((candidate) =>
      candidate.forAgentTypes.includes("localization"),
    );
    expect(perAgent).toHaveLength(1);
    expect(perAgent[0]).toBe(localizationModule);
    expect(perAgent[0]?.ids).toEqual(LOCALIZATION_TOOLS);
  });

  it("makes the localization line the only per-agent contribution to a localization run", () => {
    // `toolIdsForAgentType` is the **pre-ceiling** union — the shared `*` modules serve every typed run by design — so it
    // is a superset of the catalogue line and cannot equal it. What registration adds is the per-agent subset, and that
    // equality is exact: the ids the lane's file declares and the ids the run gets from registration are one list.
    const preCeiling = toolIdsForAgentType("localization");
    for (const id of LOCALIZATION_TOOLS) expect(preCeiling).toContain(id);
    const perAgentIds = AGENT_TOOL_MODULES.filter(
      (candidate) =>
        !candidate.forAgentTypes.includes("*") && candidate.forAgentTypes.includes("localization"),
    )
      .flatMap((candidate) => candidate.ids)
      .sort();
    expect(perAgentIds).toEqual(LOCALIZATION_TOOLS);
    // The pre-ceiling union carries the editor's live writes; the ceiling drops them (D10).
    for (const tool of LIVE_WRITE_TOOLS) expect(preCeiling).toContain(tool);
  });
});

describe("the localization agent's run (per-type mock script)", () => {
  it("takes the validation type from the targeted document, so a non-page entry can be translated (DEF-WF-4)", async () => {
    // walk-f W-F4-4: the script hardcoded `contentType:"page"`, so translating the `product` entry validated product
    // data against the page schema and refused `invalid_output` naming a page field. The type is the target's.
    const product = {
      ...aboutPage,
      id: "product-1",
      type: "product",
      key: "blue-sneakers",
      data: { title: { "en-US": "Blue Sneakers" } },
    };
    const productSchema = { ...pageSchema, id: "type-product", name: "product" };
    const generateDraft = pipelineReturning({ title: "Baskets Bleues" });
    const base = fixtureToolDeps();
    const deps = {
      ...base,
      aiPipeline: { generateDraft } as never,
      documents: {
        ...base.documents,
        findContentTypeByName: async (_orgId: string, type: string) =>
          type === "product" ? productSchema : pageSchema,
        getTenantSettings: async () => ({ locales: LOCALES, defaultLocale: "en-US" }),
      } as never,
      content: {
        create: vi.fn(async () => ({ id: "content-created" })),
        updateById: vi.fn(async () => ({ id: "product-1" })),
        findById: async (_orgId: string, id: string) => (id === "product-1" ? product : null),
        findByType: async (_orgId: string, type: string) => (type === "product" ? [product] : []),
        search: async () => [],
      } as never,
    } as unknown as AgentExecutorLifecycleDeps;
    const onDraft = vi.fn(async () => ({ id: "draft-product" }));

    const result = await runLocalization(deps, onDraft, {
      targetContentDocumentId: "product-1",
      targetLocale: "fr-CA",
    });

    const output = parseOrchestrateOutput(result.output);
    expect(
      output!.steps.find((step) => step.tool === "generateTranslatedContentDraft")?.status,
    ).toBe("ok");
    expect(onDraft).toHaveBeenCalledWith({
      kind: "content",
      summary: 'Translate "blue-sneakers" into fr-CA',
      payload: {
        operation: "update",
        documentId: "product-1",
        contentType: "product",
        locale: "fr-CA",
        data: { title: "Baskets Bleues" },
      },
    });
  });

  it("reads, then proposes exactly one locale-scoped update, and writes nothing live", async () => {
    const { deps, generateDraft, layoutCreate, contentCreate, contentUpdate, runtimeDefine } =
      executorDeps();
    const onDraft = vi.fn(async (proposal: { kind: string }) => ({
      id: `draft-${proposal.kind}`,
    }));

    const result = await runLocalization(deps, onDraft, {
      targetContentDocumentId: "content-1",
      targetLocale: "fr-CA",
    });
    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();

    // The script is the plan's §5.7 shape: the inventory read, then one propose.
    expect(scriptForCatalogueType("localization").map((step) => step.tool)).toEqual([
      "readContentInventory",
      "generateTranslatedContentDraft",
    ]);
    expect(output!.steps.map((step) => step.tool)).toEqual([
      "readContentInventory",
      "generateTranslatedContentDraft",
    ]);
    expect(result.model).toBe("mock-orchestrate");

    // The proposal is a locale-scoped **update**: the review diff is `title["fr-CA"]: added`, and the source locale the
    // model never saw in its payload cannot be overwritten by applying it (§9.1/§9.3).
    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledWith({
      kind: "content",
      summary: 'Translate "about" into fr-CA',
      payload: {
        operation: "update",
        documentId: "content-1",
        contentType: "page",
        locale: "fr-CA",
        data: { title: "À propos" },
      },
    });
    expect(output!.artifacts).toEqual([
      { kind: "content", draftId: "draft-content", label: "about@fr-CA" },
    ]);

    // The generate step is the `translation` target with both locales in context — not a free-form content generation.
    expect(generateDraft).toHaveBeenCalledWith(
      FIXTURE_ORG_ID,
      "translation",
      expect.objectContaining({
        context: { sourceLocale: "en-US", targetLocale: "fr-CA", contentType: "page" },
      }),
      // Capability generations carry the run's acting user so usage is attributed to that user.
      expect.objectContaining({
        actor: expect.objectContaining({ userId: "user-fixture", taskId: "task-fixture" }),
      }),
    );

    // Nothing live: no content create/update, no layout write, no aggregate definition.
    expect(contentUpdate).not.toHaveBeenCalled();
    expect(contentCreate).not.toHaveBeenCalled();
    expect(layoutCreate).not.toHaveBeenCalled();
    expect(runtimeDefine).not.toHaveBeenCalled();
  });

  it("refuses an unsupported locale before generating or storing anything", async () => {
    const { deps, generateDraft } = executorDeps();
    const onDraft = vi.fn(async () => ({ id: "draft-content" }));
    const result = await runLocalization(deps, onDraft, {
      targetContentDocumentId: "content-1",
      targetLocale: "de-DE",
    });
    const output = parseOrchestrateOutput(result.output);
    expect(output!.artifacts).toEqual([]);
    expect(onDraft).not.toHaveBeenCalled();
    // The precondition is checked before the model is asked (§9.1: "the tool must refuse first with a clear reason").
    expect(generateDraft).not.toHaveBeenCalled();
    const step = output!.steps.find(
      (candidate) => candidate.tool === "generateTranslatedContentDraft",
    );
    // A refusal is information for the model, not a failed run: the tool answers `{proposed:false}`.
    expect(step?.status).toBe("ok");
    expect(step?.outputSummary).toContain("locale_not_enabled");
  });
});

describe("refusals happen at proposal and store nothing (§9.1, D4)", () => {
  function localizationTools(options: { proposal?: unknown } = {}) {
    const { deps, generateDraft } = executorDeps(options);
    const drafts = vi.fn(async (_proposal: { kind: string }) => ({ id: "draft-content" }));
    const tools = buildRunToolDefinitions(deps, fixtureToolScope({ drafts }), "localization");
    return { tools, drafts, generateDraft };
  }

  it("refuses an unsupported locale by name, without calling the model", async () => {
    const { tools, drafts, generateDraft } = localizationTools();
    const result = (await callTool(tools, "generateTranslatedContentDraft", {
      documentId: "content-1",
      contentType: "page",
      targetLocale: "de-DE",
    })) as Record<string, unknown>;
    expect(result).toMatchObject({
      proposed: false,
      reason: "locale_not_enabled",
      locale: "de-DE",
      enabledLocales: LOCALES,
    });
    expect(generateDraft).not.toHaveBeenCalled();
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses a translation payload the content validator would reject, and stores nothing", async () => {
    // `title` is a localizable text field: a number cannot apply, and the applier's own validator says so before a
    // reviewer sees the draft.
    const { tools, drafts } = localizationTools({ proposal: { title: 42 } });
    const result = (await callTool(tools, "generateTranslatedContentDraft", {
      documentId: "content-1",
      contentType: "page",
      targetLocale: "fr-CA",
    })) as Record<string, unknown>;
    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect((result.problems as string[]).join(" ")).toContain("title");
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses a document that is not in the run's organization", async () => {
    const { tools, drafts, generateDraft } = localizationTools();
    const result = (await callTool(tools, "generateTranslatedContentDraft", {
      documentId: "content-from-another-tenant",
      contentType: "page",
      targetLocale: "fr-CA",
    })) as Record<string, unknown>;
    expect(result).toMatchObject({ proposed: false, reason: "document_not_found" });
    expect(generateDraft).not.toHaveBeenCalled();
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses a missing target locale at the proposal boundary, storing nothing", async () => {
    const { tools, drafts } = localizationTools();
    // The capability handler validates the same Zod schema; a schema failure is a refusal at the
    // boundary, and the point is that nothing reaches the draft sink.
    await expect(
      callTool(tools, "generateTranslatedContentDraft", {
        documentId: "content-1",
        contentType: "page",
      }),
    ).rejects.toThrow(/targetLocale/);
    expect(drafts).not.toHaveBeenCalled();
  });
});
