import { createTool } from "@mastra/core/tools";
import { z } from "zod";
import type { DocumentStorage } from "../../../../kernel/documents/ports";
import type { AIPipeline } from "../../../ai-generation";
import { AgentGenerationInvalidError } from "../../../ai-generation";
import { contentValidator } from "../../../documents";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractContentData } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes a content entry; it does not create one (F1).
 *
 * A notification template is a content entry too, so the same proposal path covers `template` drafts: the kind is the
 * only difference, and apply routes it to the content service with a `notification_email` type.
 *
 * F4 §5.6: the payload gains `locale`. When the content type is registered, the proposal is also validated with the
 * content write pipeline (D4) — when it is not registered (a tenant-defined type this deployment has never seen), the
 * check is skipped rather than refusing a draft the human route would accept; the create path stays the authority.
 */
export function createGenerateContentDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    documents?: Pick<DocumentStorage, "findContentTypeByName" | "getTenantSettings">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateContentDraft",
    description:
      "Propose a CMS content entry draft from a prompt, optionally for one locale (requires human review before it is created)",
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(4000),
      contentType: z.string().trim().min(1).max(64),
      kind: z.enum(["content", "template"]).optional(),
      locale: z.string().trim().min(1).max(16).optional(),
    }),
    execute: async ({ prompt, contentType, kind, locale }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      const proposalKind = kind ?? "content";
      let generated: Awaited<ReturnType<AIPipeline["generateDraft"]>>;
      try {
        generated = await deps.aiPipeline.generateDraft(orgId, "content", {
          prompt,
          context: { contentType, ...(locale ? { locale } : {}) },
          validate: async (candidate) => {
            const data = extractContentData(candidate);
            const schema = await deps.documents?.findContentTypeByName(orgId, contentType);
            if (!schema) return { ok: true };
            const settings = await deps.documents?.getTenantSettings(orgId);
            const verdict = contentValidator.validate(
              schema.schema,
              data,
              settings?.locales ?? ["en-US"],
            );
            return verdict.valid
              ? { ok: true }
              : { ok: false, problems: verdict.errors ?? ["the content data did not validate"] };
          },
        });
      } catch (error) {
        if (error instanceof AgentGenerationInvalidError) {
          return { proposed: false, reason: "invalid_output", problems: error.problems };
        }
        throw error;
      }
      deps.tokens.add(generated.tokens);
      const data = extractContentData(generated.proposal);
      const { id } = await deps.drafts({
        kind: proposalKind,
        summary: `Create a ${contentType} ${proposalKind === "template" ? "template" : "entry"}${locale ? ` (${locale})` : ""}`,
        payload: {
          operation: "create",
          contentType,
          data,
          ...(locale ? { locale } : {}),
        },
      });

      deps.artifacts.push({
        kind: "content",
        draftId: id,
        label: locale ? `${contentType}@${locale}` : contentType,
      });

      return {
        draftId: id,
        kind: proposalKind,
        contentType,
        ...(locale ? { locale } : {}),
        status: "draft",
        attempts: generated.attempts,
      };
    },
  });
}
