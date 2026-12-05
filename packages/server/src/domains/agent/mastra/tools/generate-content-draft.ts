import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { AIPipeline } from "../../../ai-generation/ports";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractContentData } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes a content entry; it does not create one (F1).
 *
 * A notification template is a content entry too, so the same proposal path covers `template` drafts: the kind is
 * the only difference, and apply routes it to the content service with a `notification-email` type.
 */
export function createGenerateContentDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateContent">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateContentDraft",
    description:
      "Propose a CMS content entry draft from a prompt (requires human review before it is created)",
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(4000),
      contentType: z.string().trim().min(1).max(64),
      kind: z.enum(["content", "template"]).optional(),
    }),
    execute: async ({ prompt, contentType, kind }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      const generated = await deps.aiPipeline.generateContent(orgId, contentType, prompt);
      deps.tokens.add(generated.tokens);
      const data = extractContentData(generated.response);
      const proposalKind = kind ?? "content";
      const { id } = await deps.drafts({
        kind: proposalKind,
        summary: `Create a ${contentType} ${proposalKind === "template" ? "template" : "entry"}`,
        payload: { operation: "create", contentType, data },
      });

      deps.artifacts.push({
        kind: "content",
        documentId: id,
        label: contentType,
      });

      return { draftId: id, kind: proposalKind, contentType, status: "draft" };
    },
  });
}
