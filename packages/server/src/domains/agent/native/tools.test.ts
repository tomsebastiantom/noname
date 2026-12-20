import { describe, expect, it } from "vitest";
import { createArtifactCollector } from "../artifacts";
import type { AgentCapabilityRuntime } from "../capabilities/runtime";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import { createTokenAccumulator } from "../context";
import { createNativeCapabilityTools } from "./tools";

const RUN_ID = "33333333-3333-4333-8333-333333333333";

function scope(overrides: Record<string, unknown> = {}) {
  return {
    orgId: "org-1",
    artifacts: createArtifactCollector(),
    tokens: createTokenAccumulator(),
    runContext: {
      orgId: "org-1",
      taskId: RUN_ID,
      registeredAgentId: "agent-1",
      agentSlug: "site-builder-one",
      onBehalfOf: "user-1",
    },
    collabRuntime: createAgentCollabRuntime(),
    ...overrides,
  };
}

function runtime(overrides: Partial<AgentCapabilityRuntime> = {}): AgentCapabilityRuntime {
  const storedRun = {
    id: RUN_ID,
    orgId: "org-1",
    rootRunId: RUN_ID,
    parentRunId: null,
    depth: 0,
    actorUserId: "user-1",
    actorAgentKind: null,
    actorAgentId: null,
    grantId: null,
    channel: "internal",
  };
  return {
    resolveRun: async () => ({
      actor: { userId: "user-1", channel: "internal" },
      run: { runId: RUN_ID, rootRunId: RUN_ID, depth: 0 },
    }),
    runAuthority: async () => ({ allowed: true, run: storedRun as never }),
    ...overrides,
  };
}

function deps() {
  return {
    documents: {
      findDocumentById: async () => null,
      findCollectionSlug: async () => null,
    },
    authorization: {},
  } as never;
}

function toolset(
  overrides: {
    invocation?: AgentCapabilityRuntime;
    allowedTools?: readonly string[];
    scopeOverrides?: Record<string, unknown>;
  } = {},
) {
  return createNativeCapabilityTools({
    deps: deps(),
    scope: scope(overrides.scopeOverrides ?? {}) as never,
    ...(overrides.invocation !== undefined ? { invocation: overrides.invocation } : {}),
    allowedTools: overrides.allowedTools ?? ["readDocument"],
  });
}

describe("AR-C1 capability-derived native tools", () => {
  it("exposes the capability's name, description, JSON schema and metadata without typed deps", () => {
    const result = toolset({ invocation: runtime() });
    expect(result.unsupportedTools).toEqual([]);
    expect(result.capabilityNames).toEqual(["documents.read"]);
    const tool = result.tools[0];
    expect(tool).toMatchObject({
      name: "readDocument",
      capabilityName: "documents.read",
      exposure: "internal",
      effect: "read",
      approval: "none",
    });
    expect(tool?.description).toContain("Read a CMS document");
    const schema = JSON.stringify(tool?.inputSchema);
    expect(schema).toContain("documentId");
    expect(schema).not.toContain("capabilityContext");
    expect(schema).not.toContain('"deps"');
    expect(schema).not.toContain('"runContext"');
    expect(schema).not.toContain('"actor"');
  });

  it("lists allowlist entries outside the first-slice catalogue as unsupported", () => {
    const result = toolset({ allowedTools: ["patchLayoutDraft", "readDocument"] });
    expect(result.unsupportedTools).toEqual(["patchLayoutDraft"]);
    expect(result.tools.map((tool) => tool.name)).toEqual(["readDocument"]);
  });

  it("dispatches through invokeCapabilityForRun and returns the handler result", async () => {
    const result = toolset({ invocation: runtime() });
    const outcome = await result.tools[0]?.execute({ documentId: "d1" });
    expect(outcome).toEqual({ kind: "result", result: { found: false, documentId: "d1" } });
  });

  it("turns a grant/revocation failure into an abort, not a model-visible tool error", async () => {
    const result = toolset({
      invocation: runtime({
        runAuthority: async () => ({ allowed: false, reason: "revoked" }) as never,
      }),
    });
    const outcome = await result.tools[0]?.execute({ documentId: "d1" });
    expect(outcome).toMatchObject({ kind: "abort", error: { type: "authorization" } });
  });

  it("treats a never-granted capability as a denied result but an unknown reason as fail-closed", async () => {
    const notGranted = toolset({
      invocation: runtime({
        runAuthority: async () => ({ allowed: false, reason: "capability_not_granted" }) as never,
      }),
    });
    expect(await notGranted.tools[0]?.execute({ documentId: "d1" })).toMatchObject({
      kind: "denied",
      result: { allowed: false, denied: true, reason: "capability_not_granted" },
    });

    const unknown = toolset({
      invocation: runtime({
        runAuthority: async () => ({ allowed: false, reason: "mystery_denial" }) as never,
      }),
    });
    expect(await unknown.tools[0]?.execute({ documentId: "d1" })).toMatchObject({
      kind: "abort",
      error: { type: "authorization" },
    });
  });

  it("turns a policy denial into a payload-free denied result", async () => {
    const result = toolset({
      invocation: runtime({
        resolveRun: async () => ({
          actor: {
            userId: "user-1",
            channel: "internal",
            scopes: ["x"],
          },
          run: { runId: RUN_ID, rootRunId: RUN_ID, depth: 0 },
        }),
      }),
    });
    const outcome = await result.tools[0]?.execute({ documentId: "d1" });
    expect(outcome).toMatchObject({
      kind: "denied",
      result: { allowed: false, denied: true },
    });
  });

  it("refuses when the runtime or run context is absent", async () => {
    const withoutRuntime = toolset();
    expect(await withoutRuntime.tools[0]?.execute({ documentId: "d1" })).toMatchObject({
      kind: "denied",
      result: { reason: "capability_runtime_unavailable" },
    });

    const withoutContext = toolset({
      invocation: runtime(),
      scopeOverrides: { runContext: null },
    });
    expect(await withoutContext.tools[0]?.execute({ documentId: "d1" })).toMatchObject({
      kind: "denied",
      result: { reason: "missing_agent_context" },
    });

    const missingRun = toolset({ invocation: runtime({ resolveRun: async () => null }) });
    expect(await missingRun.tools[0]?.execute({ documentId: "d1" })).toMatchObject({
      kind: "abort",
      error: { type: "authorization" },
    });
  });
});
