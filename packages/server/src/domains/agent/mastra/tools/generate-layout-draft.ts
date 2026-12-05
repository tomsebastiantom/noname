import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { AIPipeline } from "../../../ai-generation/ports";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractLayoutSpec } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes a layout; it does not create one.
 *
 * Before F1 this tool called `layout.create`, so an LLM-authored page became a real document before anyone read
 * it. The draft is now the product of the run: `apply` writes the layout through the same service, with the
 * reviewer's audit.
 */
export function createGenerateLayoutDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateLayout">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateLayoutDraft",
    description:
      "Propose a json-render layout draft from a prompt (requires human review before it is created)",
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(4000),
      templateName: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9-]+$/),
      context: z.record(z.string(), z.unknown()).optional(),
    }),
    execute: async ({ prompt, templateName, context }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      const generated = await deps.aiPipeline.generateLayout(orgId, prompt, context ?? {});
      deps.tokens.add(generated.tokens);
      const spec = extractLayoutSpec(generated.response);
      const { id } = await deps.drafts({
        kind: "layout",
        summary: `Create layout "${templateName}"`,
        payload: { operation: "create", templateName, spec },
      });

      deps.artifacts.push({
        kind: "layout",
        documentId: id,
        label: templateName,
      });

      return { draftId: id, kind: "layout", templateName, status: "draft" };
    },
  });
}
