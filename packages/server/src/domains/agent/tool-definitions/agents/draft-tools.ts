import { REDIRECT_DOCUMENT_TYPE, validateRedirectMap } from "@noname/documents";
import { z } from "zod";
import type { DocumentStorage } from "../../../../kernel/documents/ports";
import type { AIPipeline } from "../../../ai-generation/ports";
import type { ActivityTypeRegistry } from "../../../audiences/activity-rules";
import { validateDefinitionVersion } from "../../../audiences/rules";
import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  parseNotificationEmailEntry,
} from "../../../notifications/email-template";
import type { ArtifactCollector } from "../../artifacts";
import {
  invalid,
  messageOf,
  proposeOrRefuse,
  validateContentProposal,
} from "../../capabilities/draft-policy";
import { AGENT_READ_ROW_CAP } from "../../capabilities/read-policy";
import type { TokenAccumulator } from "../../context";
import type { AgentDraftSink } from "../../tools";
import { defineAgentTool } from "../definition";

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

/**
 * `generateAudienceDraft` — a rule a person reviews, validated by the audience service's own version validator.
 *
 * The activity-type registry is the vocabulary: the rule's fields and operators must be the ones that type registers,
 * which is why the tool refuses without it rather than proposing a rule nobody can apply.
 */
export function createGenerateAudienceDraftDefinition(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    activityTypes: ActivityTypeRegistry | null;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return defineAgentTool({
    id: "generateAudienceDraft",
    effect: "propose" as const,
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
export function createGenerateTemplateDraftDefinition(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    documents: DocumentStorage;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return defineAgentTool({
    id: "generateTemplateDraft",
    effect: "propose" as const,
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
 * `generateRedirectMapDraft` — a redirect map as a `content` draft of the reserved `redirect` documents type (D7).
 *
 * The rule schema is here rather than in L44's documents type because the tool must validate **now**: a redirect map
 * with an external target is an open redirect, and a reviewer should not be the first thing to notice. When L44
 * registers the type, apply becomes meaningful; the proposal's shape does not change.
 */
export function createGenerateRedirectMapDraftDefinition(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return defineAgentTool({
    id: "generateRedirectMapDraft",
    effect: "propose" as const,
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
