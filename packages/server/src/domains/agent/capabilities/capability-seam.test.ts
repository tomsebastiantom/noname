import { PERMISSIONS } from "@noname/auth";
import type { CapabilityActor, CapabilityRun } from "@noname/verticals";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityCallAuditEvent } from "../../capabilities";
import { documentRow } from "../../documents/test-helpers";
import type { RunRefRow } from "../../run-tree";
import { createArtifactCollector } from "../artifacts";
import { createTokenAccumulator, parseAgentRunContext } from "../context";
import { fixtureToolDeps, fixtureToolScope } from "../tool-definitions/agents/fixtures";
import { executeCapabilityTool } from "../tool-definitions/capability";
import type { FirstSliceAgentToolId } from "./first-slice";
import {
  createMemoryCapabilityIdempotencyStore,
  createPermissiveAgentCapabilityRuntime,
} from "./fixtures";
import type { AgentCapabilityRuntime } from "./runtime";

/**
 * AR-B2: the five first-slice tools execute through `invokeCapabilityForRun` with the stored
 * run/actor, the shared audit sink and the shared idempotency store.
 *
 * The strict runtime here is a small model of `checkRunCapability`: it returns the stored run row
 * and denies against that row's snapshot. The test therefore proves the adapter passes the stored
 * actor/run (matching the row) and that a missing grant never reaches the handler.
 */

const ORG = "org-1";
function strictRuntime(input: {
  actor: CapabilityActor;
  run: CapabilityRun;
  effectiveCaps: string[] | null;
  idempotency?: ReturnType<typeof createMemoryCapabilityIdempotencyStore>;
}) {
  const audit: CapabilityCallAuditEvent[] = [];
  const runRow: RunRefRow = {
    id: input.run.runId,
    orgId: ORG,
    kind: "agent",
    rootRunId: input.run.rootRunId,
    parentRunId: input.run.parentRunId ?? null,
    depth: input.run.depth,
    agentType: "site_builder",
    registeredAgentId: null,
    actorUserId: input.actor.userId ?? null,
    actorAgentKind: input.actor.agent?.kind ?? null,
    actorAgentId: input.actor.agent?.id ?? null,
    grantId: input.actor.grantId ?? null,
    channel: input.actor.channel,
    effectiveCaps: input.effectiveCaps,
    createdAt: new Date("2026-12-20T00:00:00.000Z"),
  };
  const runtime: AgentCapabilityRuntime = {
    idempotency: input.idempotency ?? createMemoryCapabilityIdempotencyStore(),
    runAuthority: async ({ orgId, runId, capability }) => {
      if (orgId !== runRow.orgId || runId !== runRow.id)
        return { allowed: false, reason: "run_not_found" };
      if (runRow.effectiveCaps === null)
        return { allowed: false, reason: "authority_snapshot_missing", run: runRow };
      if (!runRow.effectiveCaps.includes(capability))
        return { allowed: false, reason: "capability_not_granted", run: runRow };
      return { allowed: true, run: runRow };
    },
    resolveRun: async ({ orgId, taskId }) =>
      orgId === runRow.orgId && taskId === runRow.id
        ? { actor: input.actor, run: input.run }
        : null,
    audit: (event) => {
      audit.push(event);
    },
  };
  return { runtime, audit, runRow };
}

function scopeFor(taskId: string, overrides: Parameters<typeof fixtureToolScope>[0] = {}) {
  const base = fixtureToolScope({ agentType: "site_builder", orgId: ORG, ...overrides });
  return {
    ...base,
    runContext: base.runContext ? { ...base.runContext, orgId: ORG, taskId } : null,
  };
}

/**
 * The AR-D1 workflow child shape: no `registeredAgentId` (no fake registration row), identity
 * from the catalogue `agentType` + parent grant. The parser must still yield a usable context.
 */
function workflowChildScopeFor(
  taskId: string,
  overrides: Parameters<typeof fixtureToolScope>[0] = {},
) {
  const base = fixtureToolScope({ agentType: "site_builder", orgId: ORG, ...overrides });
  const runContext = parseAgentRunContext(ORG, {
    taskId,
    agentType: "site_builder",
    onBehalfOf: "user-1",
    actorGrant: {
      permissions: [
        PERMISSIONS.STOREFRONT_VIEW,
        PERMISSIONS.LAYOUT_DRAFT_WRITE,
        PERMISSIONS.CONTENT_DRAFT_WRITE,
      ],
    },
  });
  if (!runContext) throw new Error("workflow child run context was not parsed");
  return { ...base, runContext };
}

/** Production capability policy (executeCapabilityTool) exposed with the old test shape. */
function productionTool(
  id: FirstSliceAgentToolId,
  deps: ReturnType<typeof fixtureToolDeps>,
  scope: ReturnType<typeof scopeFor>,
) {
  const outcome = (args: unknown) =>
    executeCapabilityTool({
      toolId: id,
      deps,
      scope,
      ...(deps.capabilities ? { invocation: deps.capabilities } : {}),
      args,
    });
  return {
    outcome,
    async execute(args: unknown, _options?: unknown) {
      const result = await outcome(args);
      if (result.kind === "result" || result.kind === "denied") return result.result;
      throw new Error(result.error.message);
    },
  };
}

const READ_ACTOR: CapabilityActor = {
  userId: "user-1",
  agent: { kind: "internal", id: "site_builder" },
  channel: "internal",
};

describe("readDocument through the capability seam", () => {
  it("passes the stored run actor to the handler and audits the call", async () => {
    const run: CapabilityRun = { runId: "run-read", rootRunId: "run-read", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.read"],
    });
    const base = fixtureToolDeps();
    const doc = { ...documentRow("doc-1", "page"), data: { title: "About us" } };
    const findDocumentById = vi.fn(async () => doc);
    const findCollectionSlug = vi.fn(async () => "marketing");
    const deps = fixtureToolDeps({
      documents: { ...base.documents, findDocumentById, findCollectionSlug } as never,
      capabilities: runtime,
    });
    const tool = productionTool("readDocument", deps, scopeFor("run-read"));

    const result = await tool.execute({ documentId: "doc-1" }, {});

    expect(result).toMatchObject({
      found: true,
      document: { id: "doc-1", title: "About us" },
      content: expect.stringContaining('label="content-entry"'),
    });
    // Once in the capability `authorize` hook (the seam gate) and once in the handler as defense
    // in depth; the seam never caches an authorization decision.
    expect(findDocumentById).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({
      capability: "documents.read",
      surface: "internal",
      outcome: "allowed",
      status: 200,
      actor: READ_ACTOR,
      run,
    });
  });

  it("refuses before the handler when the run snapshot does not include the capability", async () => {
    const run: CapabilityRun = { runId: "run-deny", rootRunId: "run-deny", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.content.propose"],
    });
    const base = fixtureToolDeps();
    const findDocumentById = vi.fn(async () => documentRow("doc-1", "page"));
    const deps = fixtureToolDeps({
      documents: { ...base.documents, findDocumentById } as never,
      capabilities: runtime,
    });
    const tool = productionTool("readDocument", deps, scopeFor("run-deny"));

    const result = await tool.execute({ documentId: "doc-1" }, {});

    expect(result).toEqual({
      allowed: false,
      denied: true,
      reason: "capability_not_granted",
      status: 403,
      tool: "readDocument",
    });
    expect(findDocumentById).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({
      capability: "documents.read",
      outcome: "denied",
      status: 403,
      reason: "capability_not_granted",
      actor: READ_ACTOR,
      run,
    });
  });

  it("fails closed for an old run row with no authority snapshot", async () => {
    const run: CapabilityRun = { runId: "run-old", rootRunId: "run-old", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: null,
    });
    const deps = fixtureToolDeps({ capabilities: runtime });
    const tool = productionTool("readDocument", deps, scopeFor("run-old"));

    const outcome = await tool.outcome({ documentId: "doc-1" });

    // Production authority policy: a missing snapshot is an authority failure, so the native
    // loop aborts the run fail-closed instead of feeding the model a refusal payload.
    expect(outcome).toEqual({
      kind: "abort",
      error: {
        type: "authorization",
        message: "Capability authorization failed (authority_snapshot_missing)",
      },
    });
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({ outcome: "denied", reason: "authority_snapshot_missing" });
  });

  it("refuses rather than executing when no capability runtime is wired", async () => {
    const deps = fixtureToolDeps();
    delete (deps as { capabilities?: unknown }).capabilities;
    const tool = productionTool("readDocument", deps, scopeFor("run-unwired"));

    await expect(tool.execute({ documentId: "doc-1" }, {})).resolves.toEqual({
      allowed: false,
      denied: true,
      reason: "capability_runtime_unavailable",
      tool: "readDocument",
    });
  });
});

describe("authorization stays live across command replay", () => {
  it("does not cache a translation denial and revokes a previously allowed draft on the next call", async () => {
    const actor: CapabilityActor = {
      userId: "user-1",
      agent: { kind: "internal", id: "localization" },
      channel: "internal",
    };
    const run: CapabilityRun = { runId: "run-authz", rootRunId: "run-authz", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor,
      run,
      effectiveCaps: ["documents.content.translate"],
    });
    const base = fixtureToolDeps();
    const pageSchema = {
      id: "type-page",
      orgId: ORG,
      name: "page",
      schema: { fields: [{ key: "title", type: "text", isLocalizable: true, required: true }] },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const aboutPage = {
      id: "content-1",
      orgId: ORG,
      type: "page",
      key: "about",
      status: "published",
      segment: null,
      collectionId: null,
      version: 2,
      baseVersion: null,
      environment: "live" as const,
      data: { title: { "en-US": "About us" } },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    let allowed = false;
    const check = vi.fn(async () => allowed);
    const generateDraft = vi.fn(async () => ({
      generationId: "generation-authz",
      model: "mock",
      tokens: 4,
      attempts: 1,
      mode: "mock" as const,
      proposal: { title: "À propos" },
    }));
    const drafts = vi.fn(async () => ({ id: "draft-authz" }));
    const deps = fixtureToolDeps({
      documents: {
        ...base.documents,
        findContentTypeByName: async () => pageSchema,
        getTenantSettings: async () => ({ locales: ["en-US", "fr-CA"], defaultLocale: "en-US" }),
        findCollectionSlug: async () => null,
      } as never,
      content: { ...base.content, findById: async () => aboutPage } as never,
      authorization: { ...base.authorization, check } as never,
      aiPipeline: { generateDraft } as never,
      capabilities: runtime,
    });
    const tool = productionTool(
      "generateTranslatedContentDraft",
      deps,
      scopeFor("run-authz", { drafts, agentType: "localization" }),
    );
    const args = { documentId: "content-1", contentType: "page", targetLocale: "fr-CA" };

    // 1. Forbidden: the authorize hook denies before idempotency and maps to the old refusal shape.
    const denied = await tool.execute(args, {});
    expect(denied).toEqual({ proposed: false, reason: "forbidden", documentId: "content-1" });
    expect(drafts).not.toHaveBeenCalled();
    expect(generateDraft).not.toHaveBeenCalled();

    // 2. The grant is given, same arguments: the previous denial was never cached.
    allowed = true;
    const granted = await tool.execute(args, {});
    expect(granted).toMatchObject({ kind: "content", status: "draft", draftId: "draft-authz" });
    expect(drafts).toHaveBeenCalledTimes(1);
    expect(generateDraft).toHaveBeenCalledTimes(1);

    // 3. The grant is revoked after a successful draft, same arguments: authorize runs before the
    //    idempotency replay, so the cached success is not returned.
    allowed = false;
    const revoked = await tool.execute(args, {});
    expect(revoked).toEqual({ proposed: false, reason: "forbidden", documentId: "content-1" });
    expect(drafts).toHaveBeenCalledTimes(1);
    expect(generateDraft).toHaveBeenCalledTimes(1);

    await vi.waitFor(() => expect(audit).toHaveLength(3));
    expect(audit.map((event) => event.outcome)).toEqual(["denied", "allowed", "denied"]);
    expect(audit[0]).toMatchObject({
      capability: "documents.content.translate",
      status: 403,
      actor,
      run,
    });
  });
});

describe("handler-level authorization is audited as denied, not allowed", () => {
  it("readDocument: a forbidden document denies before the handler and audits denied", async () => {
    const run: CapabilityRun = { runId: "run-read-authz", rootRunId: "run-read-authz", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.read"],
    });
    const base = fixtureToolDeps();
    const findDocumentById = vi.fn(async () => documentRow("doc-1", "page"));
    const deps = fixtureToolDeps({
      documents: {
        ...base.documents,
        findDocumentById,
        findCollectionSlug: async () => null,
      } as never,
      authorization: { ...base.authorization, check: vi.fn(async () => false) } as never,
      capabilities: runtime,
    });
    const tool = productionTool("readDocument", deps, scopeFor("run-read-authz"));

    const result = await tool.execute({ documentId: "doc-1" }, {});

    expect(result).toEqual({ allowed: false, reason: "forbidden", documentId: "doc-1" });
    // The authorize hook fetched the document once; the handler never ran.
    expect(findDocumentById).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({
      capability: "documents.read",
      outcome: "denied",
      status: 403,
      actor: READ_ACTOR,
      run,
    });
  });

  it("readContentInventory: an actor grant without content write denies before the handler and audits denied", async () => {
    const run: CapabilityRun = { runId: "run-inv-authz", rootRunId: "run-inv-authz", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.content.inventory"],
    });
    const base = fixtureToolDeps();
    const findByType = vi.fn(async () => []);
    const search = vi.fn(async () => []);
    const deps = fixtureToolDeps({
      content: { ...base.content, findByType, search } as never,
      capabilities: runtime,
    });
    const baseScope = fixtureToolScope({ agentType: "site_builder", orgId: ORG });
    const scope = {
      ...baseScope,
      runContext: baseScope.runContext
        ? {
            ...baseScope.runContext,
            orgId: ORG,
            taskId: "run-inv-authz",
            actorGrant: { permissions: [PERMISSIONS.ANALYTICS_VIEW] },
          }
        : null,
    };
    const tool = productionTool("readContentInventory", deps, scope);

    const result = await tool.execute({ type: "page" }, {});

    expect(result).toEqual({
      allowed: false,
      reason: "forbidden",
      tool: "readContentInventory",
      permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    });
    expect(findByType).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({
      capability: "documents.content.inventory",
      outcome: "denied",
      status: 403,
      actor: READ_ACTOR,
      run,
    });
  });
});

describe("capability runtime resolution fails closed", () => {
  it("aborts with authorization when resolveRun returns null", async () => {
    const deps = fixtureToolDeps({
      capabilities: {
        ...createPermissiveAgentCapabilityRuntime(),
        resolveRun: async () => null,
      },
    });
    const tool = productionTool("readDocument", deps, scopeFor("run-missing"));

    await expect(tool.outcome({ documentId: "doc-1" })).resolves.toEqual({
      kind: "abort",
      error: { type: "authorization", message: "Run authority is unavailable" },
    });
  });

  it("refuses with capability_runtime_unavailable when composition omitted resolveRun", async () => {
    const unwired = createPermissiveAgentCapabilityRuntime();
    delete (unwired as { resolveRun?: unknown }).resolveRun;
    const deps = fixtureToolDeps({ capabilities: unwired });
    const tool = productionTool("readDocument", deps, scopeFor("run-unwired-resolver"));

    await expect(tool.execute({ documentId: "doc-1" }, {})).resolves.toEqual({
      allowed: false,
      denied: true,
      reason: "capability_runtime_unavailable",
      tool: "readDocument",
    });
  });
});

describe("proposal tools through the capability seam", () => {
  it("derives a run-bound command key and does not duplicate a retried layout draft", async () => {
    const run: CapabilityRun = { runId: "run-draft", rootRunId: "run-draft", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.layout.propose"],
    });
    const generateDraft = vi.fn(async () => ({
      generationId: "generation-1",
      model: "mock",
      tokens: 5,
      attempts: 1,
      mode: "mock" as const,
      proposal: {
        root: "main",
        elements: { main: { type: "StackBase", props: {}, children: [] } },
      },
    }));
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const artifacts = createArtifactCollector();
    const tokens = createTokenAccumulator();
    const deps = fixtureToolDeps({
      aiPipeline: { generateDraft } as never,
      capabilities: runtime,
    });
    const tool = productionTool(
      "generateLayoutDraft",
      deps,
      scopeFor("run-draft", { drafts, artifacts, tokens }),
    );
    const args = { prompt: "A hero", templateName: "hero" };

    const first = await tool.execute(args, {});
    const second = await tool.execute(args, {});

    expect(first).toMatchObject({
      draftId: "draft-1",
      kind: "layout",
      templateName: "hero",
      status: "draft",
    });
    expect(second).toEqual(first);
    // One handler execution, one generation, one draft, one prompt's worth of tokens.
    expect(generateDraft).toHaveBeenCalledTimes(1);
    expect(drafts).toHaveBeenCalledTimes(1);
    expect(tokens.total()).toBe(5);
    expect(artifacts.list()).toHaveLength(1);
    await vi.waitFor(() => expect(audit).toHaveLength(2));
    expect(audit.map((event) => event.capability)).toEqual([
      "documents.layout.propose",
      "documents.layout.propose",
    ]);
    expect(audit.every((event) => event.outcome === "allowed")).toBe(true);
    expect(audit[0]).toMatchObject({ actor: READ_ACTOR, run, surface: "internal" });
  });

  it("runs generateTranslatedContentDraft through the seam with its per-document scope and draft sink", async () => {
    const actor: CapabilityActor = {
      userId: "user-1",
      agent: { kind: "internal", id: "localization" },
      channel: "internal",
    };
    const run: CapabilityRun = { runId: "run-translate", rootRunId: "run-translate", depth: 0 };
    const { runtime, audit } = strictRuntime({
      actor,
      run,
      effectiveCaps: ["documents.content.translate"],
    });
    const base = fixtureToolDeps();
    const pageSchema = {
      id: "type-page",
      orgId: ORG,
      name: "page",
      schema: { fields: [{ key: "title", type: "text", isLocalizable: true, required: true }] },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const aboutPage = {
      id: "content-1",
      orgId: ORG,
      type: "page",
      key: "about",
      status: "published",
      segment: null,
      collectionId: null,
      version: 2,
      baseVersion: null,
      environment: "live" as const,
      data: { title: { "en-US": "About us" } },
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const generateDraft = vi.fn(async () => ({
      generationId: "generation-tr",
      model: "mock",
      tokens: 4,
      attempts: 1,
      mode: "mock" as const,
      proposal: { title: "À propos" },
    }));
    const drafts = vi.fn(async () => ({ id: "draft-tr" }));
    const deps = fixtureToolDeps({
      documents: {
        ...base.documents,
        findContentTypeByName: async () => pageSchema,
        getTenantSettings: async () => ({ locales: ["en-US", "fr-CA"], defaultLocale: "en-US" }),
        findCollectionSlug: async () => null,
      } as never,
      content: { ...base.content, findById: async () => aboutPage } as never,
      aiPipeline: { generateDraft } as never,
      capabilities: runtime,
    });
    const tool = productionTool(
      "generateTranslatedContentDraft",
      deps,
      scopeFor("run-translate", { drafts }),
    );

    const result = await tool.execute(
      { documentId: "content-1", contentType: "page", targetLocale: "fr-CA" },
      {},
    );

    expect(result).toMatchObject({ kind: "content", status: "draft" });
    expect(drafts).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "content",
        payload: expect.objectContaining({
          operation: "update",
          documentId: "content-1",
          locale: "fr-CA",
          data: { title: "À propos" },
        }),
      }),
    );
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({
      capability: "documents.content.translate",
      outcome: "allowed",
      actor,
      run,
    });
  });
});

describe("workflow agent child through the capability seam", () => {
  it("readDocument executes with a catalogue-derived run context and no missing_agent_context", async () => {
    const run: CapabilityRun = {
      runId: "run-wf-read",
      rootRunId: "workflow-root",
      parentRunId: "workflow-parent",
      depth: 1,
    };
    const { runtime } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.read"],
    });
    const base = fixtureToolDeps();
    const doc = { ...documentRow("doc-wf", "page"), data: { title: "Workflow child doc" } };
    const deps = fixtureToolDeps({
      documents: {
        ...base.documents,
        findDocumentById: vi.fn(async () => doc),
        findCollectionSlug: vi.fn(async () => "marketing"),
      } as never,
      capabilities: runtime,
    });
    const tool = productionTool("readDocument", deps, workflowChildScopeFor("run-wf-read"));

    const result = await tool.execute({ documentId: "doc-wf" }, {});

    expect(result).toMatchObject({
      found: true,
      document: { id: "doc-wf", title: "Workflow child doc" },
    });
    expect(JSON.stringify(result)).not.toContain("missing_agent_context");
  });

  it("generateLayoutDraft executes for a workflow child with the run-bound command key", async () => {
    const run: CapabilityRun = {
      runId: "run-wf-draft",
      rootRunId: "workflow-root",
      parentRunId: "workflow-parent",
      depth: 1,
    };
    const { runtime, audit } = strictRuntime({
      actor: READ_ACTOR,
      run,
      effectiveCaps: ["documents.layout.propose"],
    });
    const generateDraft = vi.fn(async () => ({
      generationId: "generation-wf",
      model: "mock",
      tokens: 5,
      attempts: 1,
      mode: "mock" as const,
      proposal: {
        root: "main",
        elements: { main: { type: "StackBase", props: {}, children: [] } },
      },
    }));
    const drafts = vi.fn(async () => ({ id: "draft-wf" }));
    const artifacts = createArtifactCollector();
    const tokens = createTokenAccumulator();
    const deps = fixtureToolDeps({
      aiPipeline: { generateDraft } as never,
      capabilities: runtime,
    });
    const tool = productionTool(
      "generateLayoutDraft",
      deps,
      workflowChildScopeFor("run-wf-draft", { drafts, artifacts, tokens }),
    );

    const result = await tool.execute({ prompt: "A hero", templateName: "hero" }, {});

    expect(result).toMatchObject({
      draftId: "draft-wf",
      kind: "layout",
      templateName: "hero",
      status: "draft",
    });
    expect(JSON.stringify(result)).not.toContain("missing_agent_context");
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({ capability: "documents.layout.propose", outcome: "allowed" });
  });
});
