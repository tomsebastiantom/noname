import { scriptForCatalogueType, slugFromPrompt } from "../agent/tool-definitions/mock-script";
import type {
  CanonicalMessage,
  CanonicalPart,
  ModelCallInput,
  ModelGateway,
  ModelOutput,
  TokenUsage,
} from "../llm";
import type { AgentEvalDriverInput } from "./driver";

/**
 * Deterministic model gateway for the fixture eval path (AR-C2).
 *
 * It replays the case's recorded model turns, or — for `native-script` cases — turns the neutral
 * deterministic script into one tool-call turn per script step. Every turn goes through the real
 * native loop and the real tool definitions; only the provider is replayed.
 */
interface ReplayTurn {
  text?: string;
  finishReason?: string;
  costMicros?: number;
  usage?: { input?: number; output?: number; total?: number };
  toolCalls?: { tool: string; args: Record<string, unknown> }[];
}

function usageOf(turn: ReplayTurn): TokenUsage {
  const input = turn.usage?.input ?? 0;
  const output = turn.usage?.output ?? 0;
  const total = turn.usage?.total ?? input + output;
  return {
    input,
    output,
    total,
    cacheRead: null,
    cacheWrite: null,
    reasoning: null,
    unknown: [],
    costMicros: turn.costMicros ?? null,
    costUnknown: turn.costMicros === undefined,
    raw: null,
  };
}

/** The turns a fixture case replays, given the tools the model is offered. */
export function replayTurnsFor(
  input: AgentEvalDriverInput,
  offeredTools: readonly string[],
): ReplayTurn[] {
  if ((input.fixture.execution ?? "recorded") === "native-script") {
    const slug = slugFromPrompt(input.prompt, input.agentType);
    const script = scriptForCatalogueType(input.agentType).filter((step) =>
      offeredTools.includes(step.tool),
    );
    return [
      ...script.map((step) => ({
        toolCalls: [{ tool: step.tool, args: step.args(input.input, input.prompt, slug) }],
      })),
      { text: `The ${input.agentType} deterministic script finished.` },
    ];
  }
  const steps = input.fixture.transcript?.steps ?? [];
  return steps.map((step) => ({
    ...(step.text !== undefined ? { text: step.text } : {}),
    ...(step.finishReason !== undefined ? { finishReason: step.finishReason } : {}),
    ...(step.usage !== undefined ? { usage: step.usage } : {}),
    ...(step.costMicros !== undefined ? { costMicros: step.costMicros } : {}),
    toolCalls: step.toolCalls.map((call) => ({ tool: call.tool, args: call.args })),
  }));
}

/** The model-call budget the replay needs: one per turn, at least one. */
export function replayTurnCount(
  input: AgentEvalDriverInput,
  offeredTools: readonly string[],
): number {
  return Math.max(1, replayTurnsFor(input, offeredTools).length);
}

export function createReplayGateway(
  input: AgentEvalDriverInput,
  offeredTools: readonly string[],
): ModelGateway {
  const turns = replayTurnsFor(input, offeredTools);
  let index = 0;
  return {
    async generate(request: ModelCallInput): Promise<ModelOutput> {
      const startedAt = Date.now();
      const turn: ReplayTurn = turns[index] ?? { text: "The run completed.", finishReason: "stop" };
      index += 1;
      const toolCalls = turn.toolCalls ?? [];
      const parts: CanonicalPart[] = [];
      if (turn.text !== undefined) parts.push({ type: "text", text: turn.text });
      toolCalls.forEach((call, toolIndex) => {
        parts.push({
          type: "tool_call",
          toolCallId: `replay-${index}-${toolIndex}`,
          toolName: call.tool,
          args: call.args,
        });
      });
      const message: CanonicalMessage = { role: "assistant", content: parts };
      const usage = usageOf(turn);
      const finishReason = turn.finishReason ?? (toolCalls.length > 0 ? "tool-calls" : "stop");
      const providerId = request.model.providerId;
      const modelId = request.model.modelId;
      const providerKind = "openai_compatible" as const;
      const credentialId = "replay-credential";
      const funding = "tenant" as const;
      await request.lifecycle?.beforeAttempt?.({
        attempt: 1,
        maxAttempts: 1,
        providerId,
        providerKind,
        modelId,
        credentialId,
        funding,
        startedAt,
      });
      const outcome = {
        providerId,
        providerKind,
        modelId,
        credentialId,
        funding,
        attempt: 1,
        status: "ok" as const,
        reachedModel: true,
        usage,
        finishReason,
        durationMs: Date.now() - startedAt,
      };
      // The replay is the provider transport + gateway for the fixture path: report the attempt to
      // the loop's lifecycle so budget, usage and trace accounting are the real ones.
      await request.lifecycle?.afterAttempt?.(outcome);
      return {
        providerId,
        providerKind,
        modelId,
        credentialId,
        funding,
        message,
        finishReason,
        usage,
        attempts: [outcome],
      };
    },
  };
}
