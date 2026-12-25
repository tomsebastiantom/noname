import { PERMISSIONS } from "@noname/auth";
import type { ContentTypeSchema } from "@noname/documents";
import { z } from "zod";
import type { DocumentStorage } from "../../../../kernel/documents/ports";
import type { AIPipeline } from "../../../ai-generation";
import { AgentGenerationInvalidError, dataEnvelope } from "../../../ai-generation";
import type { CapabilityDeclaration } from "../../../capabilities";
import { contentValidator, prepareContentWrite } from "../../../documents";
import type { ArtifactCollector } from "../../artifacts";
import { extractContentData } from "../../artifacts";
import type { TokenAccumulator } from "../../context";
import type { AgentDraftSink } from "../../tools";
import { agentCapabilityDeclaration } from "../declaration";
import { refuseAgentGeneration } from "../draft-policy";

/**
 * Proposes a content entry; it does not create one (F1).
 *
 * A notification template is a content entry too, so the same proposal path covers `template` drafts: the kind is the
 * only difference, and apply routes it to the content service with a `notification_email` type.
 *
 * F4 §5.6: the payload gains `locale`. This tool validates a proposal with the **content write pipeline** (D4), the
 * same `prepareContentWrite` the applier runs, so "the proposal is accepted" and "apply writes it" are one rule set.
 * It used to call `contentValidator.validate` directly, i.e. it judged the *stored* representation (locale-keyed
 * maps) while apply feeds the payload to `prepareContentWrite`, which takes **flat values plus a locale** and refuses
 * a bare map ("write with ?locale="). The result was a proposal that validated and then could not apply, and with the
 * mock provider every content draft was refused instead ("field 'title' is localizable — expected a locale map",
 * OBS-WE-1). An unregistered content type is refused here, before generation. The human create path's
 * `prepareContentWrite` needs the tenant's registered schema row and rejects the same name with
 * `NotFoundError("ContentType")`, so skipping the check would only propose a draft that shows as Valid and then
 * fails on apply (D-029: a fresh-demo agent invented `page`, which no tenant had registered).
 *
 * AR-B2: the declaration is the capability contract (run-local, exposure `internal`); the old
 * hand-written tool wrapper is gone and the only production path is the capability seam.
 */
export const GENERATE_CONTENT_DRAFT_CAPABILITY = {
  name: "documents.content.propose",
  kind: "command",
  permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
  effect: "propose",
  exposure: "internal",
  approval: "none",
  description:
    "Propose a CMS content entry draft from a prompt, optionally for one locale (requires human review before it is created)",
} as const;

export const generateContentDraftInput = z.object({
  prompt: z.string().trim().min(1).max(4000),
  contentType: z.string().trim().min(1).max(64),
  kind: z.enum(["content", "template"]).optional(),
  locale: z.string().trim().min(1).max(16).optional(),
});

export interface GenerateContentDraftDeps {
  aiPipeline: Pick<AIPipeline, "generateDraft">;
  documents?: DocumentStorage;
  artifacts: ArtifactCollector;
  tokens: TokenAccumulator;
  drafts?: AgentDraftSink;
}

/**
 * The model needs the content type's field contract before its first attempt: the generic content prompt only knows
 * "common fields", so a custom type (product, auth_provider, …) used to fail validation and learn its required fields
 * only from the retry's error text. Keep the schema compact and exclude UI-only metadata (label, permissions).
 */
function contentSchemaGuidance(
  contentType: string,
  fields: ContentTypeSchema["fields"],
  locale: string | undefined,
): string {
  const compact = fields.map((field) => {
    // Keep every non-UI property (so a new schema dimension cannot be silently dropped from the prompt).
    const properties: Record<string, unknown> = { ...field };
    delete properties.label;
    delete properties.permissions;
    return properties;
  });
  const schemaJson = JSON.stringify(compact);
  return [
    `Content type "${contentType}" field schema (JSON). Return one JSON object using only these fields and include every required field.`,
    "Values are flat (plain values, not locale maps), including localizable fields.",
    // The schema itself is the contract: never clip required fields out of it (the envelope still defuses markers).
    dataEnvelope("content-type-schema", schemaJson, { budget: schemaJson.length + 1 }),
    ...(locale ? [`Write the values in locale "${locale}".`] : []),
  ].join("\n");
}

export function createGenerateContentDraftHandler(deps: GenerateContentDraftDeps, orgId: string) {
  return async (raw: unknown) => {
    const { prompt, contentType, kind, locale } = generateContentDraftInput.parse(raw);
    if (!deps.drafts) {
      return { proposed: false, reason: "draft_sink_unavailable" };
    }
    const proposalKind = kind ?? "content";
    const documents = deps.documents;
    const schemaRow = documents ? await documents.findContentTypeByName(orgId, contentType) : null;
    const settings = documents && schemaRow ? await documents.getTenantSettings(orgId) : null;
    if (documents && !schemaRow) {
      return {
        proposed: false,
        reason: "invalid_output",
        attempts: 0,
        tokens: 0,
        problems: [
          `content type '${contentType}' is not registered for this tenant; choose a registered content type from the tenant vocabulary`,
        ],
      };
    }
    // The entry is written at one locale: the caller's, else the tenant's default. A localizable field needs it (the
    // write path refuses a bare map), and a draft that names a locale is written into that locale's map on apply.
    const localizable = (schemaRow?.schema?.fields ?? []).some((field) => field.isLocalizable);
    const writeLocale = localizable ? (locale ?? settings?.defaultLocale ?? "en-US") : locale;
    const schemaGuidance = schemaRow
      ? contentSchemaGuidance(contentType, schemaRow.schema.fields, writeLocale)
      : null;
    let generated: Awaited<ReturnType<AIPipeline["generateDraft"]>>;
    try {
      generated = await deps.aiPipeline.generateDraft(orgId, "content", {
        prompt: schemaGuidance ? `${prompt}\n\n${schemaGuidance}` : prompt,
        context: { contentType, ...(writeLocale ? { locale: writeLocale } : {}) },
        validate: async (candidate) => {
          if (!documents || !schemaRow) return { ok: true };
          const data = extractContentData(candidate);
          try {
            // The applier's pipeline, run without writing: locale merge, refs, schema validation. A payload this
            // refuses is a payload apply would refuse, which is the only verdict worth giving a reviewer.
            await prepareContentWrite(documents, contentValidator, orgId, contentType, data, {
              ...(writeLocale ? { locale: writeLocale } : {}),
              isCreate: true,
            });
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
      if (error instanceof AgentGenerationInvalidError) {
        return refuseAgentGeneration(error, deps.tokens);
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
        ...(writeLocale ? { locale: writeLocale } : {}),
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
  };
}

export function createGenerateContentDraftCapability(
  deps: GenerateContentDraftDeps,
  orgId: string,
): CapabilityDeclaration {
  const handler = createGenerateContentDraftHandler(deps, orgId);
  return agentCapabilityDeclaration(
    GENERATE_CONTENT_DRAFT_CAPABILITY,
    generateContentDraftInput,
    (input) => handler(input),
  );
}
