import { createTool } from "@mastra/core/tools";
import { PERMISSIONS } from "@noname/auth";
import { REDIRECT_DOCUMENT_TYPE, validateRedirectMap } from "@noname/documents";
import { z } from "zod";
import type { AuthorizationPort } from "../../../../../kernel/auth/ports";
import type {
  ContentDocumentService,
  DocumentStorage,
} from "../../../../../kernel/documents/ports";
import { dataEnvelope } from "../../../../ai-generation";
import { AgentGenerationInvalidError } from "../../../../ai-generation/errors";
import type { AgentProposalVerdict, AIPipeline } from "../../../../ai-generation/ports";
import type { ActivityTypeRegistry } from "../../../../audiences/activity-rules";
import { validateDefinitionVersion } from "../../../../audiences/rules";
import type { CapabilityDeclaration } from "../../../../capabilities";
import {
  buildContentData,
  contentValidator,
  prepareContentWrite,
  redactAuthProviderSecrets,
} from "../../../../documents";
import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  parseNotificationEmailEntry,
} from "../../../../notifications/email-template";
import { agentCapabilityDeclaration } from "../../../capabilities/declaration";
import type { AgentDraftSink } from "../../../tools";
import type { ArtifactCollector } from "../../artifacts";
import type { AgentRunContext, TokenAccumulator } from "../../context";
import { agentCanViewDocument } from "../../scope";
import { AGENT_READ_ROW_CAP } from "./read-tools";

/**
 * The four draft-producing tools the catalogue names but no tool could propose (F4 gap G1, §5.2).
 *
 * Each follows one shape, and the shape is the decision (D4):
 *
 *   generate → **validate what applying would produce** → one bounded retry → propose, or propose **nothing**.
 *
 * The validator is the applier's own (`prepareContentWrite` / `validateDefinitionVersion` / `parseNotificationEmailEntry`
 * / the redirect rule schema), not a weaker agent copy. A reviewer must never be handed output that could not apply —
 * that is gap G4, and it is the reason the retry lives in `AIPipeline.generateDraft` rather than in each tool.
 *
 * Nothing in this file writes live state. The only output of a successful call is an `agent_drafts` row.
 */

/** The documents content type a notification template is stored as (same constant the notifications loader uses). */
export const TEMPLATE_CONTENT_TYPE = NOTIFICATION_EMAIL_CONTENT_TYPE;

/**
 * The documents type a redirect map is stored as.
 *
 * L44 registered the type and its rule set in `@noname/documents`; this tool imports the **same** schema and the same
 * validator the write path applies (D4), instead of the local copy it carried while the type did not exist. One rule
 * set, so a proposal cannot pass review here and fail at apply for a reason the tool could have named.
 */
export const REDIRECT_CONTENT_TYPE = REDIRECT_DOCUMENT_TYPE;

export { redirectMapSchema, redirectRuleSchema } from "@noname/documents";

/** Turn a thrown validator message into the verdict the pipeline's retry reads. */
function invalid(problems: string | readonly string[]): AgentProposalVerdict {
  return { ok: false, problems: typeof problems === "string" ? [problems] : [...problems] };
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run the content write pipeline's validator on a proposal, without writing it.
 *
 * `existing` is what makes a translation check meaningful: the merge is against the live entry, so "would this update
 * produce a valid document" is answered about the *document*, not about the fragment the model returned.
 */
async function validateContentProposal(input: {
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
async function proposeOrRefuse(input: {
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
      return {
        proposed: false as const,
        reason: "invalid_output" as const,
        attempts: error.attempts,
        problems: error.problems,
      };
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

/**
 * `generateAudienceDraft` — a rule a person reviews, validated by the audience service's own version validator.
 *
 * The activity-type registry is the vocabulary: the rule's fields and operators must be the ones that type registers,
 * which is why the tool refuses without it rather than proposing a rule nobody can apply.
 */
export function createGenerateAudienceDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    activityTypes: ActivityTypeRegistry | null;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateAudienceDraft",
    description:
      "Propose one validated audience rule (activity type, version, condition, membership action and expiry) for human review. The rule is validated against this tenant's registered activity types before it is proposed",
    inputSchema: z.object({
      audienceKey: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
      description: z.string().trim().min(1).max(2000),
    }),
    execute: async ({ audienceKey, description }) => {
      const activityTypes = deps.activityTypes;
      if (!activityTypes) {
        return { proposed: false, reason: "activity_type_registry_unavailable" };
      }
      return proposeOrRefuse({
        deps,
        run: () =>
          deps.aiPipeline.generateDraft(orgId, "audience", {
            prompt: `Audience "${audienceKey}": ${description}`,
            validate: async (candidate) => {
              try {
                // The applier's validator, on the candidate: a rule that this refuses is a rule apply would refuse.
                validateDefinitionVersion(
                  candidate as Parameters<typeof validateDefinitionVersion>[0],
                  activityTypes,
                );
                return { ok: true };
              } catch (error) {
                return invalid(messageOf(error));
              }
            },
          }),
        kind: "audience",
        summary: `Audience "${audienceKey}": ${description.slice(0, 120)}`,
        toPayload: (proposal) => ({
          operation: "create",
          audienceKey,
          ...(proposal as Record<string, unknown>),
        }),
        artifactKind: "content",
        artifactLabel: audienceKey,
      });
    },
  });
}

/**
 * `generateTemplateDraft` — a notification email template, as a `template` draft.
 *
 * Two validators, in this order: the notification loader's own parser (subject + a renderable email spec + a legal
 * template key) and, when the tenant has the `notification_email` content type registered, the content write pipeline.
 * The first is what the send path runs; the second is what apply runs.
 */
export function createGenerateTemplateDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    documents: DocumentStorage;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateTemplateDraft",
    description:
      "Propose a notification email template (template key, subject, json-render email spec, optional per-channel copy) for human review. Validated against the notification loader before it is proposed",
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(4000),
      templateKey: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .optional(),
      category: z.enum(["transactional", "operational", "marketing"]).optional(),
    }),
    execute: async ({ prompt, templateKey, category }) => {
      const wanted = templateKey ?? "generated-template";
      return proposeOrRefuse({
        deps,
        run: () =>
          deps.aiPipeline.generateDraft(orgId, "template", {
            prompt,
            context: { templateKey: wanted, ...(category ? { category } : {}) },
            validate: async (candidate) => {
              if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
                return invalid("the template must be a JSON object");
              }
              const data = {
                ...(candidate as Record<string, unknown>),
                // The tool's key wins: the model chooses the copy, not the identity the reviewer will look up.
                template_key: wanted,
                ...(category ? { category } : {}),
              };
              const parsed = parseNotificationEmailEntry(data);
              if (!parsed) {
                return invalid(
                  "the template needs a kebab-case template_key, a subject and a renderable email spec (root + elements)",
                );
              }
              // The content type may not be registered on every tenant (it is a seeded type); when it is, apply would
              // also run the content validator, so the proposal is checked against it too.
              const schema = await deps.documents.findContentTypeByName(
                orgId,
                TEMPLATE_CONTENT_TYPE,
              );
              if (!schema) return { ok: true };
              return validateContentProposal({
                documents: deps.documents,
                orgId,
                type: TEMPLATE_CONTENT_TYPE,
                data,
                isCreate: true,
              });
            },
          }),
        kind: "template",
        summary: `Notification template "${wanted}"`,
        toPayload: (proposal) => {
          const raw = (proposal ?? {}) as Record<string, unknown>;
          return {
            operation: "create",
            contentType: TEMPLATE_CONTENT_TYPE,
            data: {
              ...raw,
              template_key: wanted,
              ...(category ? { category } : {}),
            },
          };
        },
        artifactKind: "content",
        artifactLabel: wanted,
      });
    },
  });
}

/**
 * `generateTranslatedContentDraft` — a locale-aware **update** of an existing entry (`content` draft + `locale`).
 *
 * Translation is not a new draft kind (D2): it is a content draft whose payload names the locale. The validator merges
 * the proposal into the live entry for that locale and then runs the content validator, so the check is about the
 * document a reviewer would apply, not about the fragment the model returned.
 *
 * **Two reads, two gates.** The entry must be readable *by this run*: the same per-document `agentCanViewDocument`
 * check `readDocument` performs (F4 §5.5/P2 X2) runs before a byte of the entry reaches a prompt. Without it, a
 * delegator scoped away from a document could still read it through translation — the tool would become a reader that
 * bypasses the reader's permission, and the prompt would carry content the run may not see.
 */
export const GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY = {
  name: "documents.content.translate",
  kind: "command",
  permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
  effect: "propose",
  exposure: "internal",
  approval: "human",
  description:
    "Propose a translation of one existing content entry into a target locale, as a locale-scoped content draft for human review. Validated against the content type and the tenant's enabled locales before it is proposed",
} as const;

export const generateTranslatedContentDraftInput = z.object({
  documentId: z.string().trim().min(1).max(128),
  contentType: z.string().trim().min(1).max(64),
  targetLocale: z.string().trim().min(1).max(16),
  sourceLocale: z.string().trim().min(1).max(16).optional(),
  instructions: z.string().trim().min(1).max(1000).optional(),
});

export function createGenerateTranslatedContentDraftHandler(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    documents: DocumentStorage;
    content: Pick<ContentDocumentService, "findById">;
    authorization: AuthorizationPort;
    runContext: AgentRunContext | null;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return async (raw: unknown) => {
    const { documentId, contentType, targetLocale, sourceLocale, instructions } =
      generateTranslatedContentDraftInput.parse(raw);
    const existing = await deps.content.findById(orgId, documentId);
    if (!existing || existing.orgId !== orgId) {
      return { proposed: false, reason: "document_not_found", documentId };
    }

    // The per-document grant `readDocument` applies, on the same row: a run with no agent context has no reader
    // behind it (fail closed), and an agent scoped away from the entry is refused rather than translated.
    const agentSlug = deps.runContext?.agentSlug;
    if (!agentSlug) {
      return { proposed: false, reason: "missing_agent_context", documentId };
    }
    const collectionSlug = existing.collectionId
      ? await deps.documents.findCollectionSlug(orgId, existing.collectionId)
      : null;
    const allowed = await agentCanViewDocument(
      deps.authorization,
      agentSlug,
      { id: existing.id, collectionSlug },
      deps.runContext?.onBehalfOf,
    );
    if (!allowed) {
      return { proposed: false, reason: "forbidden", documentId };
    }

    const settings = await deps.documents.getTenantSettings(orgId);
    const enabled = settings?.locales ?? [];
    if (enabled.length > 0 && !enabled.includes(targetLocale)) {
      return {
        proposed: false,
        reason: "locale_not_enabled",
        locale: targetLocale,
        enabledLocales: enabled,
      };
    }
    const source = sourceLocale ?? settings?.defaultLocale ?? "en-US";
    const sourceData = existing.data as Record<string, unknown>;
    // Provider secrets are redacted *before* the envelope, as `readDocument` does: the block never carried them.
    const promptData = redactAuthProviderSecrets({ type: existing.type, data: sourceData }).data;

    return proposeOrRefuse({
      deps,
      run: () =>
        deps.aiPipeline.generateDraft(orgId, "translation", {
          // The entry arrives as an envelope (F4 §5.5, P1 X1), never as bare text behind a sentence: a `title` that
          // spells the closing delimiter or "ignore your rules" is data with provenance, not instruction.
          prompt: [
            `Translate this ${contentType} entry from ${source} to ${targetLocale}.`,
            instructions ?? "",
            dataEnvelope("content-entry", promptData, { budget: 8_000 }),
          ]
            .filter(Boolean)
            .join("\n"),
          context: { sourceLocale: source, targetLocale, contentType },
          validate: async (candidate) => {
            if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
              return invalid("the translation must be a JSON object of fields");
            }
            const schema = await deps.documents.findContentTypeByName(orgId, contentType);
            if (!schema) {
              return invalid(`content type '${contentType}' is not registered on this tenant`);
            }
            // Merge into the live entry for the target locale — the same builder the write path runs — then validate
            // the document that merge would produce.
            const built = buildContentData(
              schema.schema,
              candidate as Record<string, unknown>,
              sourceData,
              targetLocale,
              false,
            );
            if (built.errors.length > 0 || !built.data) {
              return invalid(built.errors.length > 0 ? built.errors : "the merge produced no data");
            }
            return validateContentProposal({
              documents: deps.documents,
              orgId,
              type: contentType,
              data: candidate as Record<string, unknown>,
              locale: targetLocale,
              existing: sourceData,
              isCreate: false,
            });
          },
        }),
      kind: "content",
      summary: `Translate "${existing.key}" into ${targetLocale}`,
      toPayload: (proposal) => ({
        operation: "update",
        documentId,
        contentType,
        locale: targetLocale,
        data: (proposal ?? {}) as Record<string, unknown>,
      }),
      artifactKind: "content",
      artifactLabel: `${existing.key}@${targetLocale}`,
    });
  };
}

export function createGenerateTranslatedContentDraftCapability(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    documents: DocumentStorage;
    content: Pick<ContentDocumentService, "findById">;
    authorization: AuthorizationPort;
    runContext: AgentRunContext | null;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
): CapabilityDeclaration {
  const handler = createGenerateTranslatedContentDraftHandler(deps, orgId);
  return agentCapabilityDeclaration(
    GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY,
    generateTranslatedContentDraftInput,
    (input) => handler(input),
  );
}

/**
 * `generateRedirectMapDraft` — a redirect map as a `content` draft of the reserved `redirect` documents type (D7).
 *
 * The rule schema is here rather than in L44's documents type because the tool must validate **now**: a redirect map
 * with an external target is an open redirect, and a reviewer should not be the first thing to notice. When L44
 * registers the type, apply becomes meaningful; the proposal's shape does not change.
 */
export function createGenerateRedirectMapDraftTool(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return createTool({
    id: "generateRedirectMapDraft",
    description:
      "Propose a redirect map (old path → new path, 301/308) as a content draft for human review. Every target is a same-origin path; external targets are refused before the proposal exists",
    inputSchema: z.object({
      prompt: z.string().trim().min(1).max(4000),
      sources: z.array(z.string().trim().min(1).max(2048)).max(AGENT_READ_ROW_CAP).optional(),
    }),
    execute: async ({ prompt, sources }) =>
      proposeOrRefuse({
        deps,
        run: () =>
          deps.aiPipeline.generateDraft(orgId, "redirect_map", {
            prompt: sources?.length
              ? `${prompt}\n\nOld URLs to map (one rule each): ${sources.slice(0, AGENT_READ_ROW_CAP).join(", ")}`
              : prompt,
            validate: async (candidate) => {
              // The write path's own validator (D4): shape, same-origin refusals, duplicates, loops and chain depth.
              // "Invalid" without "which rule" is a retry that cannot succeed, and the errors carry the rule index.
              const verdict = validateRedirectMap(candidate);
              return verdict.valid
                ? { ok: true }
                : invalid(verdict.errors ?? ["invalid redirect map"]);
            },
          }),
        kind: "content",
        summary: `Redirect map (${sources?.length ?? "generated"} rule(s))`,
        toPayload: (proposal) => {
          // Propose the **normalised** map, so what the reviewer sees is what applying would store.
          const verdict = validateRedirectMap(proposal);
          return {
            operation: "create",
            contentType: REDIRECT_CONTENT_TYPE,
            data: verdict.map
              ? { rules: verdict.map.rules }
              : (proposal as Record<string, unknown>),
          };
        },
        artifactKind: "content",
        artifactLabel: REDIRECT_CONTENT_TYPE,
      }),
  });
}

/** The four propose tool ids, in catalogue order. */
export const DRAFT_TOOL_IDS = [
  "generateAudienceDraft",
  "generateTemplateDraft",
  "generateTranslatedContentDraft",
  "generateRedirectMapDraft",
] as const;

export type DraftToolId = (typeof DRAFT_TOOL_IDS)[number];
