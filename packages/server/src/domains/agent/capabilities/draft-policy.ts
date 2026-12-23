import type { DocumentStorage } from "../../../kernel/documents/ports";
import { AgentGenerationInvalidError } from "../../ai-generation/errors";
import type { AgentProposalVerdict } from "../../ai-generation/ports";
import { contentValidator, prepareContentWrite } from "../../documents";
import type { ArtifactCollector } from "../artifacts";
import type { TokenAccumulator } from "../context";
import type { AgentDraftSink } from "../tools";

/**
 * Framework-free draft policy shared by the capability definitions and the remaining direct
 * draft tools. Extracted from the legacy wrapper module so capability definitions never import a
 * framework package.
 */

/** Turn a thrown validator message into the verdict the pipeline's retry reads. */
export function invalid(problems: string | readonly string[]): AgentProposalVerdict {
  return { ok: false, problems: typeof problems === "string" ? [problems] : [...problems] };
}

export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The model-visible refusal for a proposal that exhausted its attempts, with the spend charged to the run. */
export function refuseAgentGeneration(
  error: AgentGenerationInvalidError,
  tokens: TokenAccumulator,
) {
  tokens.add(error.tokens);
  return {
    proposed: false as const,
    reason: "invalid_output" as const,
    attempts: error.attempts,
    tokens: error.tokens,
    problems: error.problems,
  };
}

/**
 * Run the content write pipeline's validator on a proposal, without writing it.
 *
 * `existing` is what makes a translation check meaningful: the merge is against the live entry, so "would this update
 * produce a valid document" is answered about the *document*, not about the fragment the model returned.
 */
export async function validateContentProposal(input: {
  documents: DocumentStorage;
  orgId: string;
  type: string;
  data: Record<string, unknown>;
  locale?: string;
  existing?: Record<string, unknown>;
  isCreate: boolean;
}): Promise<AgentProposalVerdict> {
  try {
    await prepareContentWrite(
      input.documents,
      contentValidator,
      input.orgId,
      input.type,
      input.data,
      {
        ...(input.locale ? { locale: input.locale } : {}),
        ...(input.existing ? { existingData: input.existing } : {}),
        isCreate: input.isCreate,
      },
    );
    return { ok: true };
  } catch (error) {
    return invalid(messageOf(error));
  }
}

/** The common tail: a validated generation becomes a draft, or the tool proposes nothing. */
export async function proposeOrRefuse(input: {
  deps: { tokens: TokenAccumulator; artifacts: ArtifactCollector; drafts?: AgentDraftSink };
  run: () => Promise<{ proposal: unknown; tokens: number; attempts: number; generationId: string }>;
  kind: Parameters<AgentDraftSink>[0]["kind"];
  summary: string;
  toPayload: (proposal: unknown) => Record<string, unknown>;
  artifactKind: "layout" | "content" | "aggregate_type" | "insight";
  artifactLabel: string;
}) {
  if (!input.deps.drafts) {
    return { proposed: false as const, reason: "draft_sink_unavailable" as const };
  }
  let generated: { proposal: unknown; tokens: number; attempts: number };
  try {
    generated = await input.run();
  } catch (error) {
    // A refused proposal is a fact for the model ("your output could not apply"), not a failed run: the loop can try a
    // different shape, and nothing was stored. Every other error is a real failure and propagates.
    if (error instanceof AgentGenerationInvalidError) {
      return refuseAgentGeneration(error, input.deps.tokens);
    }
    throw error;
  }
  input.deps.tokens.add(generated.tokens);
  const payload = input.toPayload(generated.proposal);
  const { id } = await input.deps.drafts({ kind: input.kind, summary: input.summary, payload });
  input.deps.artifacts.push({
    kind: input.artifactKind,
    draftId: id,
    label: input.artifactLabel,
  });
  return {
    proposed: true as const,
    draftId: id,
    kind: input.kind,
    status: "draft" as const,
    attempts: generated.attempts,
  };
}
