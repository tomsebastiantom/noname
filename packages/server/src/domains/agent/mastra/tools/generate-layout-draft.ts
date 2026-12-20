import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import type { AIPipeline } from "../../../ai-generation";
import { AgentGenerationInvalidError } from "../../../ai-generation";
import type { CapabilityDeclaration } from "../../../capabilities";
import { validateSpec, validateTemplateName } from "../../../documents";
import { agentCapabilityDeclaration } from "../../capabilities/declaration";
import type { AgentDraftSink } from "../../tools";
import type { ArtifactCollector } from "../artifacts";
import { extractLayoutSpec } from "../artifacts";
import type { TokenAccumulator } from "../context";

/**
 * Proposes a layout; it does not create one.
 *
 * Before F1 this tool called `layout.create`, so an LLM-authored page became a real document before anyone read it. The
 * draft is now the product of the run: `apply` writes the layout through the same service, with the reviewer's audit.
 *
 * F4 (D4) adds the missing half: the proposal is validated **before** it is stored, with the same `validateSpec` /
 * `validateTemplateName` pair the layout create route runs, and one bounded retry. A reviewer is never handed a spec
 * that cannot create a layout (gap G4).
 *
 * AR-B2: the declaration is the capability contract (run-local, exposure `internal`); the old
 * hand-written Mastra tool wrapper is gone and the only production path is the capability seam.
 */
export const GENERATE_LAYOUT_DRAFT_CAPABILITY = {
  name: "documents.layout.propose",
  kind: "command",
  permission: PERMISSIONS.LAYOUT_DRAFT_WRITE,
  effect: "propose",
  exposure: "internal",
  approval: "human",
  description:
    "Propose a json-render layout draft from a prompt (requires human review before it is created). The spec is validated before it is proposed",
} as const;

export const generateLayoutDraftInput = z.object({
  prompt: z.string().trim().min(1).max(4000),
  templateName: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9-]+$/),
  context: z.record(z.string(), z.unknown()).optional(),
});

export function createGenerateLayoutDraftHandler(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return async (raw: unknown) => {
    const { prompt, templateName, context } = generateLayoutDraftInput.parse(raw);
    if (!deps.drafts) {
      return { proposed: false, reason: "draft_sink_unavailable" };
    }
    let generated: Awaited<ReturnType<AIPipeline["generateDraft"]>>;
    try {
      generated = await deps.aiPipeline.generateDraft(orgId, "layout", {
        prompt,
        context: context ?? {},
        validate: async (candidate) => {
          const spec = extractLayoutSpec(candidate);
          try {
            // The create route's own checks, on the proposal: a spec this refuses would fail apply, after a person
            // had already spent the review.
            validateTemplateName(templateName);
            validateSpec(spec);
            return { ok: true };
          } catch (error) {
            return {
              ok: false,
              problems: [error instanceof Error ? error.message : String(error)],
            };
          }
        },
      });
    } catch (error) {
      // A refused proposal is a fact for the model, not a failed run: nothing was stored, and the loop can try a
      // different shape. Every other error is a real failure and propagates.
      if (error instanceof AgentGenerationInvalidError) {
        return { proposed: false, reason: "invalid_output", problems: error.problems };
      }
      throw error;
    }
    deps.tokens.add(generated.tokens);
    const spec = extractLayoutSpec(generated.proposal);
    const { id } = await deps.drafts({
      kind: "layout",
      summary: `Create layout "${templateName}"`,
      payload: { operation: "create", templateName, spec },
    });

    deps.artifacts.push({
      kind: "layout",
      draftId: id,
      label: templateName,
    });

    return {
      draftId: id,
      kind: "layout",
      templateName,
      status: "draft",
      attempts: generated.attempts,
    };
  };
}

export function createGenerateLayoutDraftCapability(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
): CapabilityDeclaration {
  const handler = createGenerateLayoutDraftHandler(deps, orgId);
  return agentCapabilityDeclaration(
    GENERATE_LAYOUT_DRAFT_CAPABILITY,
    generateLayoutDraftInput,
    (input) => handler(input),
  );
}
