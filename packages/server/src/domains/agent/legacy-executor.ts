import type { AIPipeline } from "../ai-generation/ports";
import type { AnalyticsService } from "../analytics/ports";
import type { AgentExecutor, AgentToolResult } from "./tools";

function pipelineTaskResult(r: {
  response: unknown;
  model: string;
  tokens: number;
}): AgentToolResult {
  return {
    output: r.response as Record<string, unknown>,
    model: r.model,
    tokens: r.tokens,
  };
}

export interface LegacyAgentExecutorDeps {
  aiPipeline: Pick<AIPipeline, "generateLayout" | "generateContent" | "generateAggregateType">;
  analytics: Pick<AnalyticsService, "query" | "aggregate">;
}

export function createLegacyAgentExecutor(deps: LegacyAgentExecutorDeps): AgentExecutor {
  const { aiPipeline, analytics } = deps;

  return {
    // Exactly the cases the switch below handles: a type added there without being declared here is a test failure, not a silent fallthrough.
    handles: (type: string) =>
      [
        "generate_layout",
        "generate_content",
        "generate_aggregate_type",
        "analyze_analytics",
      ].includes(type),
    async execute(orgId, type, prompt, input) {
      switch (type) {
        case "generate_layout":
          return pipelineTaskResult(await aiPipeline.generateLayout(orgId, prompt, input));
        case "generate_content":
          return pipelineTaskResult(await aiPipeline.generateContent(orgId, "content", prompt));
        case "generate_aggregate_type":
          return pipelineTaskResult(await aiPipeline.generateAggregateType(orgId, type, prompt));
        case "analyze_analytics": {
          const limit = typeof input.limit === "number" ? input.limit : 50;
          const [events, aggregates] = await Promise.all([
            analytics.query({ orgId, limit }),
            analytics.aggregate({ orgId, groupBy: "eventType", limit: 20 }),
          ]);
          return {
            output: {
              query: prompt,
              eventCount: events.length,
              events,
              aggregates,
            },
            model: "analytics",
            tokens: 0,
          };
        }
        default:
          return { output: {}, model: "mock", tokens: 0 };
      }
    },
  };
}
