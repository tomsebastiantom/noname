import { AGENT_CATALOGUE, AGENT_TOOL_GUARDS, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import type { LLMInput, LLMProvider } from "../../../ai-generation/ports";
import {
  type AgentSystemPromptContext,
  agentSystemPrompt,
} from "../../../ai-generation/prompts/agent-system";
import { createAIPipeline } from "../../../ai-generation/service";
import { runMockOrchestrate, scriptForCatalogueType } from "../../native/testing/mock-runner";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import { resolveRunAllowedTools } from "../../run-tools";
import { resolveActiveTools } from "../active-tools";
import "../modules";
import type { AgentToolDeps, AgentToolScope } from "../registry";
import {
  AGENT_TOOL_MODULES,
  agentModule,
  buildRunToolDefinitions,
  moduleServes,
  toolIdsForAgentType,
} from "../registry";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  FIXTURE_GRANT,
  FIXTURE_ORG_ID,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";
import { siteBuilderModule } from "./site-builder";

/**
 * The site_builder agent (F4 §6, lane L40) — the onboarding job: one landing page as a layout draft plus one content
 * draft per locale, reviewed and applied by a person, published through the normal gate.
 *
 * Six properties are asserted here, in the order the plan's §6.7 asks for them:
 *
 * 1. **The module is its catalogue line** — `ids` equals `expectedToolIdsFor("site_builder")`, exactly one module serves
 *    the type, and it builds exactly those tools.
 * 2. **It is registered by `tools/modules`** — importing the aggregator registers it and the registered ids equal the
 *    catalogue line; the guard against the `registry → module` ESM cycle coming back (the defect L38 found).
 * 3. **No live write (D10)** — `patchLayoutDraft` is absent from the module, from the ceiling, and from a run even when
 *    the registration and the approvals name it. The editor keeps both live writes on its untyped path.
 * 4. **It proposes** — the real tools through the module: the layout draft, one content draft per locale, and a refusal
 *    that stores nothing when the layout spec cannot apply. `layout.create` / `content.create` are never called.
 * 5. **The per-type mock script runs the real tools** — the walk fixture, not a stub (§5.7).
 * 6. **The instructions state the job and the bounds the tools enforce** — read the inventory first, kebab-case template
 *    name, enabled locales only (§6.1/§6.5).
 */

/**
 * The four tools the site_builder catalogue line names, written out instead of read from the catalogue.
 *
 * The module declares its own ids literally (P2 S5), so this list is a **third** independent copy: the module, the
 * contract and this test. A catalogue edit that adds or drops a site-builder tool fails here and makes a person decide
 * whether the new tool belongs to a proposing, non-writing page author. The order is the catalogue's sorted order,
 * which `resolveRunAllowedTools` preserves.
 */
const SITE_BUILDER_TOOLS = [
  "generateContentDraft",
  "generateLayoutDraft",
  "readContentInventory",
  "readDocument",
];

/** A real json-render spec the create route accepts, with a declared root and child reference. */
const VALID_LAYOUT_SPEC = {
  root: "main",
  elements: {
    main: {
      type: "StackBase",
      props: { direction: "column", gap: 16, align: "stretch" },
      children: ["title"],
    },
    title: { type: "TextBase", props: { content: "Spring promo", variant: "h1", align: "left" } },
  },
};

/** The React-like tree the old layout target emitted; it has no root/elements and must never become a draft. */
const LEGACY_TREE_SPEC = {
  type: "container",
  props: { style: { padding: 20 } },
  children: [{ type: "heading", children: ["Hello"] }],
};

/** A spec the create route refuses: an unknown block type cannot render, so it must not reach a reviewer (D4). */
const INVALID_LAYOUT_SPEC = {
  root: "root",
  elements: { root: { type: "NotARealBlock", props: {} } },
};

/** A scripted provider: each call returns the next response, like `agent-generation.test.ts`'s. */
function scriptedProvider(responses: unknown[]): LLMProvider {
  let call = 0;
  return {
    kind: "live" as const,
    async generate(_req: LLMInput) {
      const next = responses[call] ?? responses[responses.length - 1];
      call += 1;
      return { response: next, model: "scripted", tokens: 5 } as never;
    },
  };
}

/** The real pipeline (L36's bounded retry + propose-time validation) over a scripted provider. */
function pipelineWith(responses: unknown[]) {
  // One scripted provider per pipeline: `resolveProvider` runs per generateDraft call, so creating a fresh
  // `scriptedProvider` there restarted its response cursor at 0 for every tool. The mock-script test passes a
  // layout response and a content response in tool order; a fresh cursor handed the layout spec to the content
  // draft too (a bug the older, skipped content validation hid).
  const provider = scriptedProvider(responses);
  return createAIPipeline({
    resolveProvider: async () => provider,
  });
}

/** Build one tool of the module, as a run of the site_builder type would receive it. */
function siteBuilderTool(
  deps: ReturnType<typeof fixtureToolDeps>,
  id: string,
  scope?: AgentToolScope,
) {
  const tools = siteBuilderModule.tools(
    deps,
    scope ?? fixtureToolScope({ agentType: "site_builder" }),
  );
  const tool = tools[id];
  if (!tool) throw new Error(`the site_builder module does not build ${id}`);
  // Neutral definitions expose `execute(args)`; a test has no model to pass options for.
  return (args: Record<string, unknown>) =>
    (tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute(args, {} as never);
}

/** The draft sink the proposal tests read: every recorded proposal, in call order. */
function recordingDrafts() {
  const proposals: Array<{ kind: string; summary: string; payload: Record<string, unknown> }> = [];
  const sink = async (proposal: {
    kind: string;
    summary: string;
    payload: Record<string, unknown>;
  }) => {
    proposals.push(proposal);
    return { id: `draft-${proposals.length}` };
  };
  return { proposals, sink };
}

/**
 * The fixture deps with the live-write services replaced by spies.
 *
 * `layout.create` / `content.create` are what *apply* calls as a human; a run reaching either would be the live write
 * D10 removed. Spying on them through the whole fixture (rather than replacing the ports) keeps every read path intact.
 */
function depsWithSpies(
  options: {
    aiPipeline?: AgentToolDeps["aiPipeline"];
    layoutCreate?: () => Promise<{ id: string }>;
    contentCreate?: () => Promise<{ id: string }>;
  } = {},
): AgentToolDeps {
  const base = fixtureToolDeps(options.aiPipeline ? { aiPipeline: options.aiPipeline } : {});
  return {
    ...base,
    layout: { ...base.layout, create: options.layoutCreate ?? base.layout.create },
    content: { ...base.content, create: options.contentCreate ?? base.content.create },
  };
}

describe("the site_builder module is its catalogue line", () => {
  it("declares exactly the site_builder catalogue line", () => {
    // The fixture contract L36 hands every agent lane: `module.ids === expectedToolIdsFor(type)`.
    expect([...siteBuilderModule.ids].sort()).toEqual(expectedToolIdsFor("site_builder"));
    // And the pinned copy, so a catalogue edit is a failing test in this lane rather than a silent widening.
    expect(expectedToolIdsFor("site_builder")).toEqual(SITE_BUILDER_TOOLS);
  });

  it("serves the site_builder type and no other run", () => {
    expect(siteBuilderModule.forAgentTypes).toEqual(["site_builder"]);
    expect(moduleServes(siteBuilderModule, "site_builder")).toBe(true);
    for (const other of ["analyst", "audience", "migration", "localization", "ops"]) {
      expect(moduleServes(siteBuilderModule, other), other).toBe(false);
    }
    // An untyped (editor) run gets only the `*` modules; the site builder's file is not the editor's.
    expect(moduleServes(siteBuilderModule, null)).toBe(false);
  });

  it("builds exactly the tools it declares", () => {
    const built = siteBuilderModule.tools(
      fixtureToolDeps(),
      fixtureToolScope({ agentType: "site_builder" }),
    );
    expect(Object.keys(built).sort()).toEqual(SITE_BUILDER_TOOLS);
    // The composition a run actually receives agrees with the module (same seam, same deps).
    const runTools = buildRunToolDefinitions(
      fixtureToolDeps(),
      fixtureToolScope({ agentType: "site_builder" }),
      "site_builder",
    );
    for (const id of SITE_BUILDER_TOOLS) expect(runTools).toHaveProperty(id);
  });
});

describe("registration through the tools/modules aggregator (the cycle guard)", () => {
  it("registers the site_builder module when the aggregator is imported", () => {
    // The `import "../modules"` at the top of this file **is** the mechanism under test: the entry point imports the
    // aggregator for its registration side effect, and `registerAgentModule` appends to `AGENT_TOOL_MODULES`.
    expect(AGENT_TOOL_MODULES).toContain(siteBuilderModule);
    // Exactly one registration serves the type: two would mean the same module was wired twice.
    expect(
      AGENT_TOOL_MODULES.filter((module) => module.forAgentTypes.includes("site_builder")),
    ).toHaveLength(1);
  });

  it("registers the catalogue line, and the seam reaches it", () => {
    const registered = AGENT_TOOL_MODULES.filter((module) =>
      module.forAgentTypes.includes("site_builder"),
    );
    // The registration line *is* the catalogue line. It is asserted on the registered modules rather than on
    // `toolIdsForAgentType`, because that function returns the **generous union** of every module serving the type — the
    // shared `*` modules included — by L36's design; the catalogue ceiling is what narrows a run afterwards. (The lane
    // brief expected `toolIdsForAgentType("site_builder")` to *equal* the catalogue line; that is not achievable
    // without changing the seam, so the seam's own two guarantees are asserted instead. See docs/progress/L40.md.)
    expect(registered.flatMap((module) => [...module.ids]).sort()).toEqual(
      expectedToolIdsFor("site_builder"),
    );
    // The seam a run is built from reaches every catalogue id...
    expect(toolIdsForAgentType("site_builder")).toEqual(
      expect.arrayContaining(expectedToolIdsFor("site_builder")),
    );
    // ...and is deliberately wider than the catalogue line: the ceiling, not the union, is the allowlist.
    expect(toolIdsForAgentType("site_builder").length).toBeGreaterThan(SITE_BUILDER_TOOLS.length);
    // ...so the run's actual tool list, through the two production steps, is exactly the catalogue line.
    const allowed = resolveRunAllowedTools({
      registeredTools: toolIdsForAgentType("site_builder"),
      catalogueTools: expectedToolIdsFor("site_builder"),
      catalogueType: "site_builder",
    });
    expect(allowed).toEqual(SITE_BUILDER_TOOLS);
  });
});

describe("no live write: the module matches D10's catalogue", () => {
  it("holds no live-write tool, and its propose tools are the approval-guarded ones", () => {
    const entry = AGENT_CATALOGUE.find((candidate) => candidate.type === "site_builder");
    expect(entry).toBeDefined();
    expect(expectedDraftKindsFor("site_builder")).toEqual(["content", "layout"]);
    for (const id of siteBuilderModule.ids) {
      expect(LIVE_WRITE_TOOLS, id).not.toContain(id);
    }
    // D10 is a property of the entry, not just of this module: the ceiling itself names no live write.
    expect(entry!.tools).not.toContain("patchLayoutDraft");
    expect(entry!.tools).not.toContain("updateDraftField");
    // The guard table agrees: reads and proposals are auto; only real effects need a per-call decision.
    expect(AGENT_TOOL_GUARDS.readContentInventory).toBe("auto");
    expect(AGENT_TOOL_GUARDS.readDocument).toBe("auto");
    expect(AGENT_TOOL_GUARDS.generateLayoutDraft).toBe("auto");
    expect(AGENT_TOOL_GUARDS.generateContentDraft).toBe("auto");
    // The editor path still has its two live writes: D10 removed them from typed ceilings, not from the product.
    for (const tool of LIVE_WRITE_TOOLS) {
      const defaultRun = resolveRunAllowedTools({
        registeredTools: [tool],
        catalogueTools: null,
        catalogueType: null,
      });
      expect(defaultRun, tool).toEqual([tool]);
    }
  });

  it("refuses a registration that names a live-write tool as outside the catalogue", () => {
    // The refusal the plan asks for: a run registered with `patchLayoutDraft` (the tool D10 removed) is narrowed to the
    // catalogue line, so the tool is dropped instead of widening the run.
    const allowed = resolveRunAllowedTools({
      registeredTools: [...SITE_BUILDER_TOOLS, "patchLayoutDraft", "updateDraftField"],
      catalogueTools: expectedToolIdsFor("site_builder"),
      catalogueType: "site_builder",
    });
    expect(allowed).toEqual(SITE_BUILDER_TOOLS);
    // An approval for the live write cannot add it back: the ceiling dropped it before approvals are read.
    // Proposals are auto within that ceiling (AR-AA1), and a live write is never part of a typed ceiling.
    const active = resolveActiveTools(allowed);
    expect(active).toEqual([...SITE_BUILDER_TOOLS]);
    for (const id of active) expect(LIVE_WRITE_TOOLS).not.toContain(id);
  });

  it("refuses a module that names a tool the seam does not implement (publish is not a registration)", () => {
    // A second way to smuggle a write is to register a tool no module implements; `agentModule` refuses at construction,
    // where the lane that made the mistake sees it, instead of at run time.
    expect(() => agentModule(["site_builder"], [...SITE_BUILDER_TOOLS, "publish"])).toThrow(
      /publish/,
    );
    // `publish` is denied for everyone, typed or not: publishing stays a separate human gate (§6.4).
    expect(AGENT_TOOL_GUARDS.publish).toBe("denied");
  });
});

describe("the site builder proposes drafts and never writes them", () => {
  it("proposes one layout draft with a spec that could apply, and never calls layout.create", async () => {
    const { proposals, sink } = recordingDrafts();
    const layoutCreate = vi.fn(async () => ({ id: "layout-live" }));
    const deps = depsWithSpies({
      aiPipeline: pipelineWith([{ spec: VALID_LAYOUT_SPEC }]),
      layoutCreate,
    });
    const scope = fixtureToolScope({ agentType: "site_builder", drafts: sink });
    const generateLayout = siteBuilderTool(deps, "generateLayoutDraft", scope);

    const result = (await generateLayout({
      prompt: "A spring promo landing page for the yoga store",
      templateName: "spring-promo",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ kind: "layout", templateName: "spring-promo", status: "draft" });
    expect(proposals).toHaveLength(1);
    expect(proposals[0]).toMatchObject({
      kind: "layout",
      payload: { operation: "create", templateName: "spring-promo", spec: VALID_LAYOUT_SPEC },
    });
    // The draft is the product of the run: the layout document is created by apply, with a person's audit.
    expect(layoutCreate).not.toHaveBeenCalled();
  });

  it("proposes one content draft per explicitly requested locale, and never calls content.create", async () => {
    const { proposals, sink } = recordingDrafts();
    const contentCreate = vi.fn(async () => ({ id: "content-live" }));
    const deps = depsWithSpies({
      aiPipeline: pipelineWith([{ title: "Spring promo" }, { title: "Promo de printemps" }]),
      contentCreate,
    });
    const scope = fixtureToolScope({ agentType: "site_builder", drafts: sink });
    const generateContent = siteBuilderTool(deps, "generateContentDraft", scope);

    for (const locale of ["en-US", "fr-CA"]) {
      const result = (await generateContent({
        prompt: "Spring promo landing page copy",
        contentType: "page",
        locale,
      })) as Record<string, unknown>;
      expect(result, locale).toMatchObject({ kind: "content", contentType: "page", locale });
    }

    // When a caller explicitly asks for two locales, the tool proposes one content draft for each; the typed
    // prompt only asks for that set when the user requests translations, otherwise for one requested/default locale.
    expect(proposals.map((proposal) => proposal.kind)).toEqual(["content", "content"]);
    expect(proposals.map((proposal) => (proposal.payload as { locale?: string }).locale)).toEqual([
      "en-US",
      "fr-CA",
    ]);
    for (const proposal of proposals) {
      expect(proposal.payload.operation).toBe("create");
      expect(proposal.payload.contentType).toBe("page");
    }
    expect(contentCreate).not.toHaveBeenCalled();
  });

  it("refuses an invalid layout spec at proposal: nothing stored, invalid_output, one bounded retry", async () => {
    // The real pipeline's validation (D4) is what refuses this: the tool validates with the create route's own
    // `validateSpec`, the pipeline retries exactly once, then the tool proposes nothing. A reviewer is never handed the
    // spec. `generateLayoutDraft`'s own tests cover the pipeline; this test is the site_builder lane's acceptance proof.
    const { proposals, sink } = recordingDrafts();
    const layoutCreate = vi.fn(async () => ({ id: "layout-live" }));
    const deps = depsWithSpies({
      aiPipeline: pipelineWith([INVALID_LAYOUT_SPEC, INVALID_LAYOUT_SPEC]),
      layoutCreate,
    });
    const scope = fixtureToolScope({ agentType: "site_builder", drafts: sink });
    const generateLayout = siteBuilderTool(deps, "generateLayoutDraft", scope);

    const result = (await generateLayout({
      prompt: "A spring promo landing page",
      templateName: "spring-promo",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(Array.isArray(result.problems)).toBe(true);
    // Nothing was stored, and the run did not fall back to a live write.
    expect(proposals).toEqual([]);
    expect(layoutCreate).not.toHaveBeenCalled();
  });

  it("refuses the legacy tree shape and returns the validation reasons to the agent", async () => {
    const { proposals, sink } = recordingDrafts();
    const layoutCreate = vi.fn(async () => ({ id: "layout-live" }));
    const deps = depsWithSpies({
      aiPipeline: pipelineWith([LEGACY_TREE_SPEC, LEGACY_TREE_SPEC]),
      layoutCreate,
    });
    const scope = fixtureToolScope({ agentType: "site_builder", drafts: sink });
    const generateLayout = siteBuilderTool(deps, "generateLayoutDraft", scope);

    const result = (await generateLayout({
      prompt: "A spring promo landing page",
      templateName: "spring-promo",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect(result.problems).toEqual(expect.arrayContaining([expect.stringContaining("spec.root")]));
    expect(proposals).toEqual([]);
    expect(layoutCreate).not.toHaveBeenCalled();
  });
});

describe("the site builder's per-type mock script runs the real tools (F4 §5.7)", () => {
  const prompt = "A spring promo landing page for the yoga store, French and English";

  it("scripts only tools inside the site_builder catalogue line, and no live write", () => {
    const script = scriptForCatalogueType("site_builder");
    expect(script.length).toBeGreaterThan(0);
    for (const step of script) {
      expect(SITE_BUILDER_TOOLS, step.tool).toContain(step.tool);
      expect(LIVE_WRITE_TOOLS, step.tool).not.toContain(step.tool);
    }
    // Reads first, then one propose per draft kind the entry names: layout and content (D2 keeps them at two kinds).
    expect(script.map((step) => step.tool)).toEqual([
      "readContentInventory",
      "generateLayoutDraft",
      "generateContentDraft",
    ]);
  });

  it("runs every step through the seam, proposes the drafts, and writes nothing live", async () => {
    const script = scriptForCatalogueType("site_builder");
    const { proposals, sink } = recordingDrafts();
    const layoutCreate = vi.fn(async () => ({ id: "layout-live" }));
    const contentCreate = vi.fn(async () => ({ id: "content-live" }));
    const deps = depsWithSpies({
      // The mock script calls the real tools, which validate through the real pipeline: two proposals, in script order.
      aiPipeline: pipelineWith([{ spec: VALID_LAYOUT_SPEC }, { title: "Spring promo" }]),
      layoutCreate,
      contentCreate,
    });

    const result = await runMockOrchestrate(
      deps,
      FIXTURE_ORG_ID,
      prompt,
      {
        taskId: "task-site-builder-1",
        registeredAgentId: "agent-site-builder-1",
        agentSlug: "site-builder-one",
        onBehalfOf: "user-fixture",
        agentType: "site_builder",
        actorGrant: FIXTURE_GRANT,
      },
      SITE_BUILDER_TOOLS,
      undefined,
      sink,
      "site_builder",
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    // Same tools, same order: the script called the real tools, not a stub (§14 "fixture drift").
    expect(output!.steps.map((step) => step.tool)).toEqual(script.map((step) => step.tool));
    expect(output!.steps.map((step) => step.status)).toEqual(script.map(() => "ok"));
    // The run's product is drafts: one layout plus the content entry, both recorded for review.
    expect(proposals.map((proposal) => proposal.kind)).toEqual(["layout", "content"]);
    expect(output!.artifacts.map((artifact) => artifact.kind)).toEqual(["layout", "content"]);
    // No step and no tool wrote live tenant state; only apply (a human) writes.
    expect(output!.steps.map((step) => step.tool)).not.toContain("patchLayoutDraft");
    expect(layoutCreate).not.toHaveBeenCalled();
    expect(contentCreate).not.toHaveBeenCalled();
  });
});

describe("the site builder's instructions state its job and the bounds the tools enforce", () => {
  function prompt(
    tools: readonly string[] = SITE_BUILDER_TOOLS,
    tenantVocabulary?: AgentSystemPromptContext["tenantVocabulary"],
  ) {
    return agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: "task-site-builder-1",
      agentType: "site_builder",
      tools,
      draftKinds: expectedDraftKindsFor("site_builder"),
      ...(tenantVocabulary ? { tenantVocabulary } : {}),
    });
  }

  it("states the job: one layout and one content draft in the requested or default locale", () => {
    expect(prompt()).toMatch(/landing page/i);
    expect(prompt()).toMatch(/one layout draft/i);
    expect(prompt()).toMatch(
      /one content draft in the requested locale or, when none is requested, the tenant default locale/i,
    );
    expect(prompt()).toMatch(/do not propose one content draft per enabled locale/i);
    // The proposal vocabulary comes from the catalogue, so prompt and ceiling cannot disagree.
    expect(prompt()).toMatch(/PROPOSE exactly these kinds of draft: content, layout/i);
  });

  it("tells it to read the inventory first for a registered type, and constrains template names and locales", () => {
    // Each sentence is an enforced rule: `validateTemplateName` accepts lowercase letters and dashes,
    // `readContentInventory` takes one registered type and reports `enabledLocales`, and `generateContentDraft`
    // validates against the tenant's locales. The type names come from the prompt's vocabulary block, not the tool.
    expect(prompt()).toMatch(/read the content inventory first/i);
    expect(prompt()).toMatch(/first tool call is readContentInventory/i);
    expect(prompt()).toMatch(/kebab-case/i);
    expect(prompt()).toMatch(/locale the inventory reports as enabled/i);
    expect(prompt()).toMatch(/never propose a locale this tenant does not enable/i);
    // The old false claim: the inventory names neither content types nor locales on its own.
    expect(prompt()).not.toMatch(/inventory[^.]*names the content types/i);
    expect(prompt()).not.toMatch(/inventory[^.]*lists the content types/i);
  });

  it("refers to the tenant vocabulary conditionally and handles an absent block", () => {
    // The block is omitted when both storage reads fail: the brief must not tell the model to use a
    // block that is not there. It names what to do instead (ask; never invent).
    expect(prompt()).toMatch(
      /if a tenant vocabulary block is present in this prompt, it lists the tenant's registered content types and enabled locales/i,
    );
    expect(prompt()).toMatch(
      /if it is absent or incomplete, say which names or locales could not be loaded/i,
    );
    expect(prompt()).toMatch(/ask instead of inventing one/i);
    expect(prompt()).not.toContain('label="tenant-vocabulary"');
  });

  it("handles a types-only vocabulary without inventing locales", () => {
    const partial = prompt(SITE_BUILDER_TOOLS, {
      contentTypes: ["page"],
      locales: [],
      defaultLocale: null,
      truncated: false,
    });
    expect(partial).toContain('label="tenant-vocabulary"');
    expect(partial).toContain('"contentTypes"');
    expect(partial).toContain('"page"');
    expect(partial).toContain('"locales": []');
    expect(partial).toContain('"defaultLocale": null');
    expect(partial).toMatch(/if it is absent or incomplete/i);
  });

  it("handles a locales-only vocabulary without inventing content types", () => {
    const partial = prompt(SITE_BUILDER_TOOLS, {
      contentTypes: [],
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      truncated: false,
    });
    expect(partial).toContain('label="tenant-vocabulary"');
    expect(partial).toContain('"locales"');
    expect(partial).toContain('"fr-CA"');
    expect(partial).toContain('"contentTypes": []');
    expect(partial).toMatch(/if it is absent or incomplete/i);
  });

  it("gives it the proposing prompt, not the editor's patch prompt", () => {
    // The editor prompt tells the model to patch the open page — the wrong job, and a live write this agent no longer
    // has (D10). A `patch` instruction here would be a contradiction in the agent's own brief.
    expect(prompt()).not.toMatch(/patch/i);
    expect(prompt()).toMatch(/a person reviews it, a person applies it/i);
  });

  it("names no live-write or unregistered tool", () => {
    for (const tool of ["patchLayoutDraft", "updateDraftField", "nango_trigger"]) {
      expect(prompt(), tool).not.toContain(tool);
    }
    // `publish` is a human gate, not a tool (the guard table denies it); the shared rules block says so in prose
    // ("applying, publishing, … are never yours to do") but the agent's tool list must not name it.
    expect(prompt()).not.toMatch(/\bpublish\b/i);
    // And the tool block is the ceiling's list, not the registry's: a tool that was not granted is not named.
    for (const tool of SITE_BUILDER_TOOLS) expect(prompt()).toContain(tool);
  });
});
