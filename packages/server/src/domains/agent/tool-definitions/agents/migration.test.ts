import { PERMISSIONS } from "@noname/auth";
import { LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { NotFoundError, ServiceUnavailableError } from "../../../../kernel/errors/domain-error";
import { UNTRUSTED_CLOSE, UNTRUSTED_OPEN } from "../../../ai-generation";
import type { IntegrationsService } from "../../../integrations/ports";
import type { AgentExecutorLifecycleDeps } from "../../executor-deps";
import { runMockOrchestrate } from "../../native/testing/mock-runner";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import { resolveActiveTools } from "../active-tools";
// The registration side effect under test: the aggregator registers this lane's module (L43).
import "../modules";
import {
  AGENT_TOOL_IMPLEMENTATIONS,
  AGENT_TOOL_MODULES,
  type AgentToolDefinitionFactory,
  buildRunToolDefinitions,
  toolIdsForAgentType,
} from "../registry";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  F4_AGENT_TYPES,
  FIXTURE_AGENT_ID,
  FIXTURE_GRANT,
  FIXTURE_ORG_ID,
  FIXTURE_TASK_ID,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";
import { MIGRATION_AGENT_TYPES, MIGRATION_TOOL_IDS, migrationModule } from "./migration";
import {
  EXTERNAL_SITE_ACTION,
  MAX_BLOCK_TEXT,
  MAX_OUTLINE_BLOCKS,
  parseSitePath,
  READ_EXTERNAL_SITE_TOOL_ID,
} from "./read-external-site";

/**
 * The migration agent (F4 §8, L43) and its one new tool, `readExternalSite`.
 *
 * The module half is the lane's whole contract: `migrationModule().ids` must equal the catalogue line exactly, the module
 * must serve only `migration`, and no live-write tool can be reachable from a migration run (D10).
 *
 * The tool half holds the four properties that make an *external* read safe to give a model:
 * 1. it carries the delegator's grant (`integrations:manage`) and fails closed without one;
 * 2. it accepts a same-site path only — a URL is refused before any provider call;
 * 3. the provider's payload is whitelisted into `{url, title, blocks[], assets[], links[]}`, so credentials and unknown
 *    provider fields cannot reach the prompt;
 * 4. it is bounded and says what it dropped, and the outline arrives inside the untrusted-content envelope.
 *
 * The last block of tests runs the deterministic migration script (`scriptForCatalogueType("migration")`) through the
 * real tools — the fixture the live walk (W-F4-migration) relies on.
 */

/** A grant that may reach through the tenant's connected source. */
const MIGRATION_GRANT = {
  permissions: [...FIXTURE_GRANT.permissions, PERMISSIONS.INTEGRATIONS_MANAGE],
  ...(FIXTURE_GRANT.verticalPermissions
    ? { verticalPermissions: FIXTURE_GRANT.verticalPermissions }
    : {}),
};

/** The same run scope, with or without the delegating grant (and with or without the egress permission). */
function scopeWithGrant(grant: typeof MIGRATION_GRANT | typeof FIXTURE_GRANT | null) {
  const scope = fixtureToolScope({ agentType: "migration" });
  const runContext = scope.runContext!;
  const { actorGrant: _actorGrant, ...rest } = runContext;
  return {
    ...scope,
    runContext: { ...rest, ...(grant ? { actorGrant: grant } : {}) },
  };
}

function toolFactory(id: string): AgentToolDefinitionFactory {
  const factory = AGENT_TOOL_IMPLEMENTATIONS[id];
  if (!factory) throw new Error(`no implementation for tool ${id}`);
  return factory;
}

/** Run one tool the way a model run does: `execute(args)` with the scope's org and grant. */
async function execute(
  id: string,
  args: Record<string, unknown>,
  options: {
    deps?: ReturnType<typeof fixtureToolDeps>;
    grant?: typeof MIGRATION_GRANT | typeof FIXTURE_GRANT | null;
  } = {},
) {
  const tool = toolFactory(id)(
    options.deps ?? fixtureToolDeps(),
    scopeWithGrant(options.grant === undefined ? MIGRATION_GRANT : options.grant),
  );
  const runnable = tool as { execute?: (a: unknown, o: unknown) => Promise<unknown> };
  if (!runnable.execute) throw new Error(`tool ${id} has no execute`);
  return (await runnable.execute(args, {} as never)) as Record<string, unknown>;
}

/** A source integration double, as the integrations service would expose it. */
function integrationsReturning(value: unknown, thrown?: unknown) {
  const triggerOAuthAction = vi.fn(async () => {
    if (thrown) throw thrown;
    return value;
  });
  return {
    triggerOAuthAction,
    port: { triggerOAuthAction } as Pick<IntegrationsService, "triggerOAuthAction">,
  };
}

const FIXTURE_OUTLINE = {
  url: "https://old.example/",
  title: "Old site home",
  blocks: [
    { kind: "heading", text: "Welcome", level: 1 },
    { kind: "text", text: "We have moved to a new home." },
  ],
  assets: [{ kind: "image", ref: "https://old.example/hero.png" }],
  links: ["/about", "/pricing"],
};

describe("the migration agent module (F4 §8, L43)", () => {
  it("declares exactly its catalogue line", () => {
    // The lane's whole contract: the file *is* its catalogue entry (plan §12.4).
    expect(migrationModule.ids).toEqual(expectedToolIdsFor("migration"));
    expect(MIGRATION_TOOL_IDS).toEqual(expectedToolIdsFor("migration"));
    expect(migrationModule.forAgentTypes).toEqual(["migration"]);
    expect(MIGRATION_AGENT_TYPES).toEqual(["migration"]);
    // Two draft kinds: one layout draft per imported page and one content draft per page/entry (the redirect map is a
    // content draft too — D7 makes it a documents type, not a new draft kind).
    expect(expectedDraftKindsFor("migration")).toEqual(["content", "layout"]);
  });

  it("is registered by importing the aggregator, and the catalogue line becomes reachable", () => {
    // `tools/modules.ts` is the composition either an entry point or this test imports: without it the module exists but
    // no run can see it. `toolIdsForAgentType` is the pre-ceiling union, so it contains the shared tools too — the
    // migration module's own ids are what must equal the catalogue line exactly.
    const registered = AGENT_TOOL_MODULES.filter((module) =>
      module.forAgentTypes.includes("migration"),
    );
    expect(registered).toHaveLength(1);
    expect(registered[0]?.ids).toEqual(expectedToolIdsFor("migration"));
    const available = toolIdsForAgentType("migration");
    for (const id of expectedToolIdsFor("migration")) expect(available, id).toContain(id);
  });

  it("is the only place readExternalSite is reachable, so no other agent can egress", () => {
    // The reachable set before the ceiling is deliberately generous; the module's own ids are what `migration.ts`
    // declares, and it is the only module that declares the external read.
    const available = toolIdsForAgentType("migration");
    for (const id of expectedToolIdsFor("migration")) expect(available, id).toContain(id);
    for (const type of F4_AGENT_TYPES) {
      if (type === "migration") continue;
      expect(toolIdsForAgentType(type), type).not.toContain(READ_EXTERNAL_SITE_TOOL_ID);
    }
    // An untyped (editor) run must not get the external read by falling back to a shared module either.
    expect(toolIdsForAgentType(null)).not.toContain(READ_EXTERNAL_SITE_TOOL_ID);
  });

  it("builds every tool it declares, and its ceiling admits no live-write tool", () => {
    const tools = buildRunToolDefinitions(
      fixtureToolDeps(),
      fixtureToolScope({ agentType: "migration" }),
      "migration",
    );
    for (const id of MIGRATION_TOOL_IDS) expect(tools, id).toHaveProperty(id);

    // The union a run starts from is deliberately generous (the default/editor module is shared); the *ceiling* is what
    // a run can actually use. This is the D10 rule at its real enforcement point, with every catalogue tool approved.
    const active = resolveActiveTools(expectedToolIdsFor("migration"));
    for (const id of MIGRATION_TOOL_IDS) expect(active, id).toContain(id);
    for (const liveWrite of LIVE_WRITE_TOOLS) expect(active).not.toContain(liveWrite);
    expect(active).not.toContain("publish");
    // The plan removed `nango_trigger` from the migration entry (§5.3): the external read must be the narrow tool, not
    // an arbitrary provider-action call.
    expect(active).not.toContain("nango_trigger");
  });

  it("has an implementation for the external read, registered once", () => {
    expect(AGENT_TOOL_IMPLEMENTATIONS[READ_EXTERNAL_SITE_TOOL_ID]).toBeTypeOf("function");
  });
});

describe("readExternalSite", () => {
  it("reads one page through the tenant's connected source and returns a bounded, enveloped outline", async () => {
    const { port, triggerOAuthAction } = integrationsReturning(FIXTURE_OUTLINE);
    const result = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/" },
      { deps: fixtureToolDeps({ integrations: port }) },
    );

    // The binding owns everything provider-specific: a fixed action, the org from the run scope, a same-site path.
    expect(triggerOAuthAction).toHaveBeenCalledWith(
      FIXTURE_ORG_ID,
      "fixture-source",
      EXTERNAL_SITE_ACTION,
      {
        path: "/",
      },
    );
    expect(result).toMatchObject({
      sourceRef: "fixture-source",
      path: "/",
      counts: { blocks: 2, assets: 1, links: 2 },
      omitted: { blocks: 0, assets: 0, links: 0, text: 0 },
    });
    // The tenant-authored half arrives as delimited data with provenance, never as instructions.
    const content = String(result.content);
    expect(content).toContain(UNTRUSTED_OPEN);
    expect(content).toContain(UNTRUSTED_CLOSE);
    expect(content).toContain('label="external-site-outline"');
    expect(content).toContain('"title": "Old site home"');
    // The structural fields are metadata; the page itself is not spliced in beside them.
    expect(result).not.toHaveProperty("blocks");
  });

  it("truncates a page that exceeds the budget, names what it dropped, and still returns an outline", async () => {
    const blocks = Array.from({ length: MAX_OUTLINE_BLOCKS + 2 }, (_, index) => ({
      kind: "text",
      text: `block ${index}`,
    }));
    blocks[0] = { kind: "text", text: "x".repeat(MAX_BLOCK_TEXT + 50) };
    const { port } = integrationsReturning({ ...FIXTURE_OUTLINE, blocks });
    const result = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/long" },
      { deps: fixtureToolDeps({ integrations: port }) },
    );

    expect(result.counts).toEqual({ blocks: MAX_OUTLINE_BLOCKS, assets: 1, links: 2 });
    // Named, not silent: the reviewer sees which budget bit.
    expect(result.omitted).toEqual({ blocks: 2, assets: 0, links: 0, text: 1 });
    expect(String(result.content)).toContain("block 59");
    expect(String(result.content)).not.toContain("block 60");
  });

  it("keeps provider credentials and unknown fields out of the prompt", async () => {
    const hostile = {
      ...FIXTURE_OUTLINE,
      token: "sk-live-UPSTREAM",
      headers: { authorization: "Bearer upstream-secret" },
      cookies: "session=LEAKED",
      blocks: [{ kind: "text", text: "hello", token: "block-token" }],
      assets: [{ kind: "image", ref: "https://user:pass@old.example/x.png", token: "asset-token" }],
      links: ["/fine", "https://evil.example/offsite", "/fine"],
    };
    const { port } = integrationsReturning(hostile);
    const result = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/" },
      { deps: fixtureToolDeps({ integrations: port }) },
    );

    const serialised = JSON.stringify(result);
    for (const secret of [
      "sk-live-UPSTREAM",
      "upstream-secret",
      "LEAKED",
      "block-token",
      "asset-token",
      "user:pass",
      "evil.example",
    ]) {
      expect(serialised, secret).not.toContain(secret);
    }
    // The same-origin link survives; the off-site one is dropped (a crawl must not leave the connected source).
    expect(result.counts).toMatchObject({ links: 1 });
  });

  it("refuses an external read the delegator's grant does not cover, before any provider call", async () => {
    const { port, triggerOAuthAction } = integrationsReturning(FIXTURE_OUTLINE);

    const noGrant = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/" },
      { deps: fixtureToolDeps({ integrations: port }), grant: null },
    );
    expect(noGrant).toMatchObject({ allowed: false, reason: "missing_actor_grant" });

    // A content editor's grant (draft writes, no `integrations:manage`) cannot use the tenant's connection.
    const editorGrant = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/" },
      { deps: fixtureToolDeps({ integrations: port }), grant: FIXTURE_GRANT },
    );
    expect(editorGrant).toMatchObject({ allowed: false, reason: "forbidden" });

    expect(triggerOAuthAction).not.toHaveBeenCalled();
  });

  it("refuses a URL, a traversal path and an absent source before any provider call", async () => {
    const { port, triggerOAuthAction } = integrationsReturning(FIXTURE_OUTLINE);
    const deps = fixtureToolDeps({ integrations: port });

    for (const path of [
      "https://old.example/pricing",
      "//old.example/pricing",
      "/../secrets",
      "/page?redirect=https://evil.example",
      "/page#fragment",
      "not/a/path",
      "/page with spaces",
      "",
    ]) {
      const refused = await execute(
        READ_EXTERNAL_SITE_TOOL_ID,
        { sourceRef: "fixture-source", path },
        { deps },
      );
      expect(refused, path).toMatchObject({ allowed: false, reason: "invalid_path" });
    }

    const missingSource = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "", path: "/" },
      { deps },
    );
    expect(missingSource).toMatchObject({ allowed: false, reason: "missing_source" });

    const badSource = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "not a source!", path: "/" },
      { deps },
    );
    expect(badSource).toMatchObject({ allowed: false, reason: "invalid_source" });

    expect(triggerOAuthAction).not.toHaveBeenCalled();
  });

  it("reports an unusable source as data, never as a crash and never with the provider's text", async () => {
    const notConnected = integrationsReturning(
      undefined,
      new NotFoundError("Connection", "fixture-source"),
    );
    expect(
      await execute(
        READ_EXTERNAL_SITE_TOOL_ID,
        { sourceRef: "fixture-source", path: "/" },
        { deps: fixtureToolDeps({ integrations: notConnected.port }) },
      ),
    ).toMatchObject({ allowed: false, reason: "source_not_connected" });

    const unavailable = integrationsReturning(
      undefined,
      new ServiceUnavailableError("OAuth integrations are not configured"),
    );
    expect(
      await execute(
        READ_EXTERNAL_SITE_TOOL_ID,
        { sourceRef: "fixture-source", path: "/" },
        { deps: fixtureToolDeps({ integrations: unavailable.port }) },
      ),
    ).toMatchObject({ allowed: false, reason: "source_unavailable" });

    const refused = integrationsReturning(
      undefined,
      new Error("upstream 401: Authorization: Bearer leaked-token"),
    );
    const result = await execute(
      READ_EXTERNAL_SITE_TOOL_ID,
      { sourceRef: "fixture-source", path: "/" },
      { deps: fixtureToolDeps({ integrations: refused.port }) },
    );
    expect(result).toMatchObject({ allowed: false, reason: "source_refused" });
    expect(JSON.stringify(result)).not.toContain("leaked-token");
  });

  it("refuses a payload that is not a page outline", async () => {
    // The default fixture's integrations port resolves `{}` — a source that answers something else is not a crash.
    expect(
      await execute(READ_EXTERNAL_SITE_TOOL_ID, { sourceRef: "fixture-source", path: "/" }),
    ).toMatchObject({ allowed: false, reason: "invalid_outline" });
  });

  it("takes only a connected-source key and a same-site path — no orgId, no URL, no credential field", () => {
    const tool = toolFactory(READ_EXTERNAL_SITE_TOOL_ID)(
      fixtureToolDeps(),
      scopeWithGrant(MIGRATION_GRANT),
    );
    const shape = (tool as { inputSchema?: { shape?: Record<string, unknown> } }).inputSchema
      ?.shape;
    expect(Object.keys(shape ?? {}).sort()).toEqual(["path", "sourceRef"]);
    for (const forbidden of ["orgId", "url", "token", "headers", "connectionId", "integrationId"]) {
      expect(shape ?? {}).not.toHaveProperty(forbidden);
    }
  });
});

describe("parseSitePath", () => {
  it("accepts same-site paths, including percent-encoded segments", () => {
    for (const path of ["/", "/about-us", "/products/sale_2026", "/caf%C3%A9"]) {
      expect(parseSitePath(path), path).toEqual({ ok: true, path });
    }
    // Trimmed, not rejected: a model's stray whitespace is not an origin.
    expect(parseSitePath("  /about  ")).toEqual({ ok: true, path: "/about" });
  });

  it("refuses anything that could address another origin or another file", () => {
    for (const path of [
      "https://elsewhere.example/",
      "http://elsewhere.example/",
      "//elsewhere.example/",
      "/a/../b",
      "/a/%2e%2e/b",
      "/page?x=1",
      "/page#x",
      "\\windows\\path",
      "",
      `/${"a".repeat(600)}`,
    ]) {
      expect(parseSitePath(path).ok, path).toBe(false);
    }
  });
});

describe("the migration mock script (the W-F4-migration fixture)", () => {
  /**
   * The deterministic script runs the real tools; this double validates the proposals the way `AIPipeline` does (D4).
   * The three live-write and runtime spies exist so "the script writes nothing live" is an assertion, not a comment.
   */
  function migrationDeps(triggerOAuthAction: ReturnType<typeof vi.fn>) {
    const proposals: Record<string, unknown> = {
      layout: {
        root: "main",
        elements: {
          main: {
            type: "StackBase",
            props: { direction: "column", gap: 16, align: "stretch" },
            children: ["title"],
          },
          title: {
            type: "TextBase",
            props: { content: "Imported page", variant: "h1", align: "left" },
          },
        },
      },
      content: { title: "Draft" },
      redirect_map: { rules: [{ from: "/", to: "/home", status: 308 }] },
    };
    const spies = {
      layoutCreate: vi.fn(async () => ({ id: "layout-1" })),
      contentCreate: vi.fn(async () => ({ id: "content-1" })),
      runtimeDefine: vi.fn(async (_orgId: string, definition: unknown) => definition),
    };
    const base = fixtureToolDeps();
    const deps = fixtureToolDeps({
      integrations: { triggerOAuthAction } as never,
      aiPipeline: {
        generateDraft: async (
          _orgId: string,
          target: string,
          input: { validate: (proposal: unknown) => Promise<{ ok: boolean; problems?: string[] }> },
        ) => {
          const proposal = proposals[target];
          const verdict = await input.validate(proposal);
          if (!verdict.ok) {
            const { AgentGenerationInvalidError } = await import(
              "../../../../ai-generation/errors"
            );
            throw new AgentGenerationInvalidError(target, verdict.problems ?? [], 2);
          }
          return {
            generationId: "generation-1",
            model: "mock",
            tokens: 3,
            attempts: 1,
            mode: "mock",
            proposal,
          };
        },
      } as never,
      layout: { ...base.layout, create: spies.layoutCreate } as never,
      content: { ...base.content, create: spies.contentCreate } as never,
      runtime: { define: spies.runtimeDefine } as never,
    }) as unknown as AgentExecutorLifecycleDeps;
    return { deps, spies };
  }

  const runInput = () => ({
    taskId: FIXTURE_TASK_ID,
    registeredAgentId: FIXTURE_AGENT_ID,
    agentSlug: "migration-agent",
    onBehalfOf: "user-fixture",
    agentType: "migration",
    // §8.4: the crawl's source is part of the run input, so a re-run is explainable.
    sourceRef: "fixture-source",
    actorGrant: MIGRATION_GRANT,
  });

  it("reads the source, then proposes one layout, one content and one redirect map — and writes nothing live", async () => {
    const { triggerOAuthAction } = integrationsReturning(FIXTURE_OUTLINE);
    const { deps, spies } = migrationDeps(triggerOAuthAction);
    const onDraft = vi.fn(async (proposal: { kind: string; payload: Record<string, unknown> }) => ({
      id: `draft-${proposal.kind}-${proposal.payload.contentType ?? "page"}`,
    }));

    const result = await runMockOrchestrate(
      deps,
      FIXTURE_ORG_ID,
      "Migrate our old site, named old-site",
      runInput(),
      expectedToolIdsFor("migration"),
      undefined,
      onDraft,
      "migration",
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    expect(result.model).toBe("mock-orchestrate");
    // Reads first, then exactly one propose per draft kind the entry names — the script order, through the real tools.
    expect(output!.steps.map((step) => step.tool)).toEqual([
      "readExternalSite",
      "readContentInventory",
      "generateLayoutDraft",
      "generateContentDraft",
      "generateRedirectMapDraft",
    ]);
    expect(triggerOAuthAction).toHaveBeenCalledWith(
      FIXTURE_ORG_ID,
      "fixture-source",
      EXTERNAL_SITE_ACTION,
      { path: "/" },
    );

    expect(onDraft).toHaveBeenCalledWith(expect.objectContaining({ kind: "layout" }));
    expect(onDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "content",
        payload: expect.objectContaining({ contentType: "page" }),
      }),
    );
    expect(onDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "content",
        payload: expect.objectContaining({ contentType: "redirect" }),
      }),
    );

    // A migration run is draft-only: the mock script is the same proof the live walk records.
    expect(spies.layoutCreate).not.toHaveBeenCalled();
    expect(spies.contentCreate).not.toHaveBeenCalled();
    expect(spies.runtimeDefine).not.toHaveBeenCalled();
  });

  it("records an unconnected source instead of failing the run, so the walk stays readable", async () => {
    const triggerOAuthAction = vi.fn(async () => {
      throw new NotFoundError("Connection", "missing-source");
    });
    const { deps } = migrationDeps(triggerOAuthAction);
    const onDraft = vi.fn(async () => ({ id: "draft-x" }));

    const result = await runMockOrchestrate(
      deps,
      FIXTURE_ORG_ID,
      "Migrate our old site",
      { ...runInput(), sourceRef: "missing-source" },
      expectedToolIdsFor("migration"),
      undefined,
      onDraft,
      "migration",
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    const readStep = output!.steps.find((step) => step.tool === "readExternalSite");
    expect(readStep?.status).toBe("ok");
    expect(readStep?.outputSummary).toContain("source_not_connected");
    // The rest of the script still ran: a refusal is a fact for the model, not the end of the run.
    expect(output!.steps.length).toBe(5);
  });
});
