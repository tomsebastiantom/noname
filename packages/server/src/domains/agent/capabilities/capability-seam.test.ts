import type { CapabilityActor, CapabilityRun } from "@noname/verticals";
import { describe, expect, it, vi } from "vitest";
import type { CapabilityCallAuditEvent } from "../../capabilities";
import { documentRow } from "../../documents/test-helpers";
import type { RunRefRow } from "../../run-tree";
import { createArtifactCollector } from "../mastra/artifacts";
import { createTokenAccumulator } from "../mastra/context";
import { fixtureToolDeps, fixtureToolScope } from "../mastra/tools/agents/fixtures";
import { AGENT_TOOL_IMPLEMENTATIONS } from "../mastra/tools/registry";
import { createMemoryCapabilityIdempotencyStore } from "./fixtures";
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
type Runnable = { execute: (input: unknown, options: unknown) => Promise<unknown> };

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
    const tool = AGENT_TOOL_IMPLEMENTATIONS.readDocument!(deps, scopeFor("run-read")) as Runnable;

    const result = await tool.execute({ documentId: "doc-1" }, {});

    expect(result).toMatchObject({
      found: true,
      document: { id: "doc-1", title: "About us" },
      content: expect.stringContaining('label="content-entry"'),
    });
    expect(findDocumentById).toHaveBeenCalledTimes(1);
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
    const tool = AGENT_TOOL_IMPLEMENTATIONS.readDocument!(deps, scopeFor("run-deny")) as Runnable;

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
    const tool = AGENT_TOOL_IMPLEMENTATIONS.readDocument!(deps, scopeFor("run-old")) as Runnable;

    const result = await tool.execute({ documentId: "doc-1" }, {});

    expect(result).toMatchObject({
      allowed: false,
      denied: true,
      reason: "authority_snapshot_missing",
      status: 403,
    });
    await vi.waitFor(() => expect(audit).toHaveLength(1));
    expect(audit[0]).toMatchObject({ outcome: "denied", reason: "authority_snapshot_missing" });
  });

  it("refuses rather than executing when no capability runtime is wired", async () => {
    const deps = fixtureToolDeps();
    delete (deps as { capabilities?: unknown }).capabilities;
    const tool = AGENT_TOOL_IMPLEMENTATIONS.readDocument!(
      deps,
      scopeFor("run-unwired"),
    ) as Runnable;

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
      proposal: { root: "r", elements: {} },
    }));
    const drafts = vi.fn(async () => ({ id: "draft-1" }));
    const artifacts = createArtifactCollector();
    const tokens = createTokenAccumulator();
    const deps = fixtureToolDeps({
      aiPipeline: { generateDraft } as never,
      capabilities: runtime,
    });
    const tool = AGENT_TOOL_IMPLEMENTATIONS.generateLayoutDraft!(
      deps,
      scopeFor("run-draft", { drafts, artifacts, tokens }),
    ) as Runnable;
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
    const tool = AGENT_TOOL_IMPLEMENTATIONS.generateTranslatedContentDraft!(
      deps,
      scopeFor("run-translate", { drafts }),
    ) as Runnable;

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
