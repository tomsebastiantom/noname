import { PERMISSIONS } from "@noname/auth";
import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { normalizeProviderUsage } from "../../llm/runtime";
import { parseOrchestrateOutput } from "../orchestrate-output";
import { FIXTURE_GRANT, fixtureToolDeps } from "../tool-definitions/agents/fixtures";
import { createNativeAgentExecutor } from "./executor";
import type { ModelGateway, ModelOutput } from "./types";

/** AR-C2 smoke: every catalogue type gets its catalogue toolset offered through the real executor. */
function gatewayRecording(): ModelGateway & { requestedTools: string[][] } {
  const requestedTools: string[][] = [];
  return {
    requestedTools,
    async generate(request) {
      requestedTools.push(request.tools.map((tool) => tool.name));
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
      const usage = normalizeProviderUsage({ inputTokens: 2, outputTokens: 1, totalTokens: 3 });
      const outcome = {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        attempt: 1,
        status: "ok" as const,
        reachedModel: true,
        usage,
        finishReason: "stop",
        durationMs: 1,
      };
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        providerId: "prov-openai",
        providerKind: "openai_compatible" as const,
        modelId: "gpt-test",
        credentialId: "cred-1",
        funding: "platform" as const,
        message: { role: "assistant", content: [{ type: "text", text: "done" }] },
        finishReason: "stop",
        usage,
        attempts: [outcome],
      } satisfies ModelOutput;
    },
  };
}

describe("native executor per catalogue agent type", () => {
  for (const entry of AGENT_CATALOGUE) {
    it(`offers every ${entry.type} catalogue tool and completes`, async () => {
      const gateway = gatewayRecording();
      const executor = createNativeAgentExecutor({
        ...fixtureToolDeps(),
        approvals: { claimApprovalResume: async () => null },
        gateway,
        model: { providerId: "prov-openai", modelId: "gpt-test" },
      });
      const result = await executor.execute("org-fixture", "orchestrate", "smoke", {
        taskId: `task-catalogue-${entry.type}`,
        registeredAgentId: "agent-fixture",
        agentType: entry.type,
        agentSlug: entry.type,
        onBehalfOf: "user-fixture",
        allowedTools: [...entry.tools],
        actorGrant: {
          permissions: [
            ...FIXTURE_GRANT.permissions,
            PERMISSIONS.RUNTIME_DEFINE,
            PERMISSIONS.STOREFRONT_VIEW,
            PERMISSIONS.INTEGRATIONS_MANAGE,
          ],
          verticalPermissions: FIXTURE_GRANT.verticalPermissions ?? [],
        },
      });
      const output = parseOrchestrateOutput(result.output);
      expect(output?.stoppedReason).toBe("completed");
      expect(gateway.requestedTools[0]?.sort()).toEqual([...entry.tools].sort());
    });
  }
});
