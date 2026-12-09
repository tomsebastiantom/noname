import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { AIPipeline } from "../../../ai-generation/ports";
import { assertUsableAggregateType } from "../../../runtime/aggregate-type-definition";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractAggregateTypeDefinition } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes an aggregate definition; it does not define one (F1).
 *
 * This was the RFC's named blocker: the tool called `runtime.define`, so an LLM-authored workflow was live the
 * moment the model answered. The proposal now waits for review; apply calls `define` with the reviewer's audit,
 * and until then nothing in the engine references the aggregate.
 */
export function createGenerateAggregateTypeDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateAggregateType">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateAggregateTypeDraft",
    description:
      "Propose an aggregate definition draft from a description (requires human review before it is defined)",
    inputSchema: z.object({
      aggregateType: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9_-]+$/),
      description: z.string().trim().min(1).max(4000),
    }),
    execute: async ({ aggregateType, description }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      const generated = await deps.aiPipeline.generateAggregateType(
        orgId,
        aggregateType,
        description,
      );
      deps.tokens.add(generated.tokens);
      const definition = extractAggregateTypeDefinition(generated.response, aggregateType);
      // Reject a hallucinated graph at the proposal, not at apply: a draft that cannot become an aggregate is not a
      // draft, and `define` would validate it only after a person spent the review. Same validation the engine uses.
      assertUsableAggregateType(definition);
      const { id } = await deps.drafts({
        kind: "aggregate_type",
        summary: `Define the "${definition.name}" automation`,
        payload: definition as unknown as Record<string, unknown>,
      });

      deps.artifacts.push({
        kind: "aggregate_type",
        draftId: id,
        label: definition.name,
      });

      return {
        draftId: id,
        kind: "aggregate_type",
        aggregateType: definition.name,
        stateCount: Object.keys(definition.states).length,
        status: "draft",
      };
    },
  });
}
