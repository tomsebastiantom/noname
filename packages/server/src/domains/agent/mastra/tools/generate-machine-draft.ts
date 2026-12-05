import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { AIPipeline } from "../../../ai-generation/ports";
import { normalizeMachineDefinition } from "../../../machines/machine-config";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractMachineDefinition } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes a machine definition; it does not define one (F1).
 *
 * This was the RFC's named blocker: the tool called `machines.define`, so an LLM-authored workflow was live the
 * moment the model answered. The proposal now waits for review; apply calls `define` with the reviewer's audit,
 * and until then nothing in the engine references the machine.
 */
export function createGenerateMachineDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateMachine">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateMachineDraft",
    description:
      "Propose an XState machine definition draft from a description (requires human review before it is defined)",
    inputSchema: z.object({
      machineName: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9_-]+$/),
      description: z.string().trim().min(1).max(4000),
    }),
    execute: async ({ machineName, description }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      const generated = await deps.aiPipeline.generateMachine(orgId, machineName, description);
      deps.tokens.add(generated.tokens);
      const definition = extractMachineDefinition(generated.response, machineName);
      // Reject a hallucinated graph at the proposal, not at apply: a draft that cannot become a machine is not a
      // draft, and `define` would validate it only after a person spent the review. Same normalizer the engine uses.
      normalizeMachineDefinition(definition);
      const { id } = await deps.drafts({
        kind: "machine",
        summary: `Define the "${definition.name}" automation`,
        payload: definition as unknown as Record<string, unknown>,
      });

      deps.artifacts.push({
        kind: "machine",
        documentId: id,
        label: definition.name,
      });

      return {
        draftId: id,
        kind: "machine",
        machineName: definition.name,
        stateCount: Object.keys(definition.states).length,
        status: "draft",
      };
    },
  });
}
