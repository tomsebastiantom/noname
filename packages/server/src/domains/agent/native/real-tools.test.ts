import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { normalizeProviderUsage } from "../../llm/runtime";
import { argsHashOf } from "../approval-call";
import { fixtureToolDeps, fixtureToolScope } from "../tool-definitions/agents/fixtures";
import { createNativeAgentExecutor } from "./executor";
import type { ModelCallInput, ModelGateway, ModelOutput } from "./types";

/**
 * AR-C2a integration: the native loop consumes the converted, framework-neutral tool definitions
 * end-to-end (real `readAnalytics` handler through the real executor), not fake LoopTools.
 */
function scriptedGateway(
  toolName: string | null,
  args: Record<string, unknown> = {},
): ModelGateway {
  let call = 0;
  return {
    async generate(request: ModelCallInput): Promise<ModelOutput> {
      call += 1;
      const startedAt = Date.now();
      await request.lifecycle?.beforeAttempt?.({
        attempt: 1,
        maxAttempts: 1,
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        startedAt,
      });
      const withTool = call === 1 && toolName !== null;
      const message: ModelOutput["message"] = withTool
        ? {
            role: "assistant",
            content: [{ type: "tool_call", toolCallId: "call-1", toolName: toolName ?? "", args }],
          }
        : { role: "assistant", content: [{ type: "text", text: "done" }] };
      const usage = normalizeProviderUsage({ inputTokens: 4, outputTokens: 2, totalTokens: 6 });
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        attempt: 1,
        status: "ok" as const,
        usage,
        finishReason: withTool ? "tool-calls" : "stop",
        durationMs: 1,
      } as const;
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        message,
        finishReason: withTool ? "tool-calls" : "stop",
        usage,
        attempts: [outcome],
      } satisfies ModelOutput;
    },
  };
}

describe("native loop with real converted tool definitions", () => {
  it("executes analytically converted readAnalytics through the native executor", async () => {
    const deps = fixtureToolDeps();
    const analyticsQuery = vi.spyOn(deps.analytics, "query");
    const executor = createNativeAgentExecutor({
      ...deps,
      gateway: scriptedGateway("readAnalytics", { limit: 5 }),
      model: { providerId: "prov-openai", modelId: "gpt-test" },
    });
    const scope = fixtureToolScope({ agentType: "analyst" });
    const result = await executor.execute("org-fixture", "orchestrate", "read analytics", {
      taskId: scope.runContext?.taskId ?? "task-fixture",
      registeredAgentId: "agent-fixture",
      agentType: "analyst",
      agentSlug: "analyst",
      onBehalfOf: "user-fixture",
      allowedTools: ["readAnalytics"],
      actorGrant: { permissions: [PERMISSIONS.ANALYTICS_VIEW] },
    });
    expect(analyticsQuery).toHaveBeenCalled();
    const steps = (result.output as { steps?: { tool: string; status: string }[] }).steps ?? [];
    expect(steps.map((step) => `${step.tool}:${step.status}`)).toContain("readAnalytics:ok");
  });

  it("runs an untyped editor live write through the converted patchLayoutDraft definition", async () => {
    const deps = fixtureToolDeps();
    deps.documents.findDocumentById = vi.fn(async () => ({
      id: "layout-1",
      orgId: "org-fixture",
      type: "layout",
      key: "layout",
      status: "draft",
      segment: "default",
      collectionId: null,
      data: { spec: { root: "root", elements: {} } },
      meta: {},
      createdAt: new Date("2026-12-19T00:00:00.000Z"),
      updatedAt: new Date("2026-12-19T00:00:00.000Z"),
      version: 1,
      schemaVersion: 1,
      baseVersion: null,
      environment: "live",
      snapshotId: null,
    })) as never;
    const update = vi.fn(async () => ({
      id: "layout-1",
      key: "layout",
      status: "draft",
    }));
    deps.layout.update = update as never;
    deps.layout.get = vi.fn(async () => null) as never;
    const patchArgs = {
      layoutDocumentId: "layout-1",
      spec: { root: "root", elements: {} },
    };
    const executor = createNativeAgentExecutor({
      ...deps,
      approvals: {
        claimApprovalResume: async () => ({
          requestId: "request-1",
          toolCallsUsed: 0,
          transcript: [
            {
              role: "assistant" as const,
              content: [
                {
                  type: "tool_call" as const,
                  toolCallId: "call-1",
                  toolName: "patchLayoutDraft",
                  args: patchArgs,
                },
              ],
            },
          ],
          items: [
            {
              id: "item-1",
              requestId: "request-1",
              orgId: "org-fixture",
              taskId: "task-fixture-2",
              tool: "patchLayoutDraft",
              toolCallId: "call-1",
              argsHash: argsHashOf(patchArgs),
              args: patchArgs,
              argsPreview: patchArgs,
              effect: "live_write" as const,
              decision: "approved" as const,
              decidedBy: "user-reviewer",
              decidedAt: new Date(),
              reason: null,
              createdAt: new Date(),
            },
          ],
        }),
      },
      gateway: scriptedGateway(null),
      model: { providerId: "prov-openai", modelId: "gpt-test" },
    });
    const result = await executor.execute("org-fixture", "orchestrate", "patch the layout", {
      taskId: "task-fixture-2",
      registeredAgentId: "agent-fixture",
      agentType: null,
      agentSlug: "editor",
      onBehalfOf: "user-fixture",
      allowedTools: ["patchLayoutDraft"],
      actorGrant: { permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE] },
    });
    expect(update).toHaveBeenCalled();
    const steps = (result.output as { steps?: { tool: string; status: string }[] }).steps ?? [];
    expect(steps.map((step) => `${step.tool}:${step.status}`)).toContain("patchLayoutDraft:ok");
  });
});
