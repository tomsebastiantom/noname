import { PERMISSIONS } from "@noname/auth";
import { z } from "zod";
import type { AuthorizationPort } from "../../../../kernel/auth/ports";
import type {
  ContentDocumentService,
  ContentEntryDTO,
  DocumentStorage,
} from "../../../../kernel/documents/ports";
import { dataEnvelope } from "../../../ai-generation";
import type { AIPipeline } from "../../../ai-generation/ports";
import type { CapabilityDeclaration } from "../../../capabilities";
import { buildContentData, redactAuthProviderSecrets } from "../../../documents";
import type { ArtifactCollector } from "../../artifacts";
import type { AgentRunContext, TokenAccumulator } from "../../context";
import { agentCanViewDocument } from "../../scope";
import type { AgentDraftSink } from "../../tools";
import { agentCapabilityDeclaration } from "../declaration";
import { proposeOrRefuse, validateContentProposal } from "../draft-policy";

/**
 * `generateTranslatedContentDraft` â€” a locale-aware **update** of an existing entry (`content` draft + `locale`).
 *
 * Translation is not a new draft kind (D2): it is a content draft whose payload names the locale. The validator merges
 * the proposal into the live entry for that locale and then runs the content validator, so the check is about the
 * document a reviewer would apply, not about the fragment the model returned.
 *
 * **Two reads, two gates.** The entry must be readable *by this run*: the same per-document `agentCanViewDocument`
 * check `readDocument` performs (F4 Â§5.5/P2 X2) runs before a byte of the entry reaches a prompt. Without it, a
 * delegator scoped away from a document could still read it through translation â€” the tool would become a reader that
 * bypasses the reader's permission, and the prompt would carry content the run may not see.
 *
 * AR-B2: the per-document decision is also the capability's seam `authorize` (it runs before command idempotency),
 * so a denial is never cached and a revoked grant cannot replay a previously allowed draft; the handler keeps the
 * same check as defense in depth.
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

export interface GenerateTranslatedContentDraftDeps {
  aiPipeline: Pick<AIPipeline, "generateDraft">;
  documents: DocumentStorage;
  content: Pick<ContentDocumentService, "findById">;
  authorization: AuthorizationPort;
  runContext: AgentRunContext | null;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
  drafts?: AgentDraftSink;
}

/** The legacy refusal shape for a seam authorization denial on this capability. */
export function translationAuthorizationRefusal(
  scope: { runContext: AgentRunContext | null },
  input: unknown,
): Record<string, unknown> {
  const documentId = (input as { documentId?: unknown } | null)?.documentId;
  return {
    proposed: false,
    reason: scope.runContext?.agentSlug ? "forbidden" : "missing_agent_context",
    documentId,
  };
}

type TranslationDocumentResult =
  | { status: "document_not_found" }
  | { status: "missing_agent_context" }
  | { status: "forbidden" }
  | { status: "allowed"; existing: ContentEntryDTO };

/**
 * The per-document translation decision, shared by the handler (defense in depth) and the
 * capability `authorize` hook (the gate before idempotency). One function keeps both honest.
 */
async function resolveTranslatableDocument(
  deps: Pick<
    GenerateTranslatedContentDraftDeps,
    "content" | "documents" | "authorization" | "runContext"
  >,
  orgId: string,
  documentId: string,
): Promise<TranslationDocumentResult> {
  const existing = await deps.content.findById(orgId, documentId);
  if (!existing || existing.orgId !== orgId) return { status: "document_not_found" };

  // The per-document grant `readDocument` applies, on the same row: a run with no agent context has no reader
  // behind it (fail closed), and an agent scoped away from the entry is refused rather than translated.
  const agentSlug = deps.runContext?.agentSlug;
  if (!agentSlug) return { status: "missing_agent_context" };
  const collectionSlug = existing.collectionId
    ? await deps.documents.findCollectionSlug(orgId, existing.collectionId)
    : null;
  const allowed = await agentCanViewDocument(
    deps.authorization,
    agentSlug,
    { id: existing.id, collectionSlug },
    deps.runContext?.onBehalfOf,
  );
  if (!allowed) return { status: "forbidden" };
  return { status: "allowed", existing };
}

export function createGenerateTranslatedContentDraftHandler(
  deps: GenerateTranslatedContentDraftDeps,
  orgId: string,
) {
  return async (raw: unknown) => {
    const { documentId, contentType, targetLocale, sourceLocale, instructions } =
      generateTranslatedContentDraftInput.parse(raw);
    const resolved = await resolveTranslatableDocument(deps, orgId, documentId);
    if (resolved.status === "document_not_found") {
      return { proposed: false, reason: "document_not_found", documentId };
    }
    if (resolved.status === "missing_agent_context") {
      return { proposed: false, reason: "missing_agent_context", documentId };
    }
    if (resolved.status === "forbidden") {
      return { proposed: false, reason: "forbidden", documentId };
    }
    const existing = resolved.existing;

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
          // The entry arrives as an envelope (F4 Â§5.5, P1 X1), never as bare text behind a sentence: a `title` that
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
              return { ok: false, problems: ["the translation must be a JSON object of fields"] };
            }
            const schema = await deps.documents.findContentTypeByName(orgId, contentType);
            if (!schema) {
              return {
                ok: false,
                problems: [`content type '${contentType}' is not registered on this tenant`],
              };
            }
            // Merge into the live entry for the target locale â€” the same builder the write path runs â€” then validate
            // the document that merge would produce.
            const built = buildContentData(
              schema.schema,
              candidate as Record<string, unknown>,
              sourceData,
              targetLocale,
              false,
            );
            if (built.errors.length > 0 || !built.data) {
              return {
                ok: false,
                problems: built.errors.length > 0 ? built.errors : ["the merge produced no data"],
              };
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
  deps: GenerateTranslatedContentDraftDeps,
  orgId: string,
): CapabilityDeclaration {
  const handler = createGenerateTranslatedContentDraftHandler(deps, orgId);
  return agentCapabilityDeclaration(
    {
      ...GENERATE_TRANSLATED_CONTENT_DRAFT_CAPABILITY,
      authorize: async (raw) => {
        const parsed = generateTranslatedContentDraftInput.safeParse(raw);
        // A malformed call is the handler's validation error, not an authorization decision.
        if (!parsed.success) return true;
        const resolved = await resolveTranslatableDocument(deps, orgId, parsed.data.documentId);
        // "Not found" is the handler's answer; only a scope/permission failure is authorization.
        return resolved.status === "allowed" || resolved.status === "document_not_found";
      },
    },
    generateTranslatedContentDraftInput,
    (input) => handler(input),
  );
}
