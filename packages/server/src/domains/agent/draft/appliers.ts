import { PERMISSIONS, type PermissionKey, type WriteAudit } from "@noname/auth";
import type {
  ContentDocumentService,
  LayoutDocumentService,
} from "../../../kernel/documents/ports";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import type {
  AudienceDefinitionVersionInput,
  AudienceRuleService,
} from "../../audiences/activity-rules";
import type { AggregateRuntime, AggregateTypeDefinition } from "../../runtime/ports";
import type { AgentDraftDTO, AgentDraftKind } from "./ports";

/**
 * How a kind of draft becomes live (F1).
 *
 * An applier is deliberately thin: it calls the **same domain service method the human HTTP route calls**, with the
 * human's `WriteAudit`, so the agent's change lands through the existing write path rather than a parallel one. It
 * also declares the permission that human route requires; the apply route enforces it with `requireHumanPermission`
 * before the service is reached.
 */
export interface AgentDraftApplyContext {
  orgId: string;
  draft: AgentDraftDTO;
  audit: WriteAudit;
}

export interface AgentDraftApplier {
  kind: AgentDraftKind;
  /** The platform permission the human route for this kind requires. */
  permission: PermissionKey;
  /** The live value this draft replaces, or null when it creates one. */
  snapshot(orgId: string, draft: AgentDraftDTO): Promise<Record<string, unknown> | null>;
  /**
   * The value the draft proposes, without the envelope fields (`operation`, ids, content type).
   *
   * Review diffs this against the snapshot; diffing the raw payload would report `$.operation` as a change and bury
   * the actual edit under transport metadata. `base` is that same snapshot: a kind whose write is a **merge** (a
   * locale-scoped update) projects the write onto it, so review diffs the document apply would produce rather than a
   * flat fragment against a map (DEF-WF-3).
   */
  proposedValue(
    draft: AgentDraftDTO,
    base: Record<string, unknown> | null,
  ): Record<string, unknown>;
  /** The document whose Keto grant must allow `edit`, when apply edits an existing document. */
  targetDocumentId(draft: AgentDraftDTO): string | null;
  /** Write through the human path; returns what apply produced. */
  apply(context: AgentDraftApplyContext): Promise<{ appliedRef: string }>;
}

/** The domain services apply needs. Each is optional: an unwired kind is reported as unavailable, never guessed. */
export interface AgentDraftApplyServices {
  layout?: Pick<LayoutDocumentService, "create" | "update" | "get">;
  content?: Pick<ContentDocumentService, "create" | "updateById" | "findById">;
  runtime?: Pick<AggregateRuntime, "define" | "load">;
  audiences?: Pick<AudienceRuleService, "getDefinition" | "createVersionEnsuringDefinition">;
}

function stringField(payload: Record<string, unknown>, key: string): string {
  const value = payload[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ValidationError(key, `a ${key} is required in the draft payload`);
  }
  return value.trim();
}

function optionalString(payload: Record<string, unknown>, key: string): string | null {
  const value = payload[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function objectField(payload: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = payload[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ValidationError(key, `a ${key} object is required in the draft payload`);
  }
  return value as Record<string, unknown>;
}

function integerField(payload: Record<string, unknown>, key: string): number {
  const value = payload[key];
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new ValidationError(key, `a positive integer ${key} is required in the draft payload`);
  }
  return value;
}

/** The audience rule's two membership actions; anything else is not a rule the version table can hold. */
function actionField(payload: Record<string, unknown>): "assign" | "remove" {
  const value = payload.action;
  if (value !== "assign" && value !== "remove") {
    throw new ValidationError("action", "an audience rule action must be 'assign' or 'remove'");
  }
  return value;
}

/** The locale a content draft writes, if any. Absent is an ordinary write at the tenant's default locale. */
function draftLocale(draft: AgentDraftDTO): string | null {
  return optionalString(draft.payload, "locale");
}

/**
 * The document data a locale-scoped content update produces: each proposed field replaces its slot in that locale's
 * map, every other locale is untouched — the merge `buildContentData` performs on the write path.
 *
 * This exists only for the review projection. Without it the diff compared the flat candidate against the document's
 * locale maps and reported `$.title` as "changed" (map → string), hiding the fact that the draft *adds one locale*
 * (walk-f W-F4-4 / DEF-WF-3). It deliberately does not need the content-type schema: the write path rejects a
 * non-localizable field for a locale write, so a payload that reached this projection is the localizable half.
 */
function mergeLocaleWrite(
  base: Record<string, unknown>,
  locale: string,
  data: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...base };
  for (const [field, value] of Object.entries(data)) {
    const current = merged[field];
    const byLocale =
      current && typeof current === "object" && !Array.isArray(current)
        ? { ...(current as Record<string, unknown>) }
        : {};
    byLocale[locale] = value;
    merged[field] = byLocale;
  }
  return merged;
}

function operation(draft: AgentDraftDTO): string {
  return optionalString(draft.payload, "operation") ?? "create";
}

/**
 * Layout apply: `update` edits an existing spec and `create` writes a new draft document.
 *
 * Publishing is deliberately not part of apply. A layout draft is a draft document in the documents domain; making
 * it live is the existing publish gate, with its own permission and audit, and an agent apply must not bypass it.
 */
function layoutApplier(service: NonNullable<AgentDraftApplyServices["layout"]>): AgentDraftApplier {
  const target = (draft: AgentDraftDTO): string | null =>
    optionalString(draft.payload, "documentId") ?? optionalString(draft.payload, "layoutId");

  return {
    kind: "layout",
    permission: PERMISSIONS.LAYOUT_DRAFT_WRITE,
    targetDocumentId: target,
    proposedValue: (draft) => objectField(draft.payload, "spec"),
    async snapshot(orgId, draft) {
      if (operation(draft) !== "update") return null;
      const documentId = target(draft);
      if (!documentId) return null;
      const row = await service.get(orgId, documentId);
      const spec = row?.data.spec;
      return spec && typeof spec === "object" ? (spec as Record<string, unknown>) : null;
    },
    async apply({ orgId, draft, audit }) {
      const spec = objectField(draft.payload, "spec");
      if (operation(draft) === "update") {
        const documentId = target(draft);
        if (!documentId)
          throw new ValidationError("documentId", "an update draft needs a documentId");
        // The human route carries If-Match; apply re-reads the row and passes its timestamp, so the write the
        // reviewer saw is the write that lands. The draft's drift check already compared content; this closes the
        // gap between that read and this write.
        const current = await service.get(orgId, documentId);
        if (!current) throw new NotFoundError("Document", documentId);
        const updated = await service.update(
          orgId,
          documentId,
          { spec },
          { audit, ifMatchUpdatedAt: current.updatedAt.toISOString() },
        );
        return { appliedRef: updated.id };
      }
      const templateName = stringField(draft.payload, "templateName");
      const created = await service.create(orgId, { templateName, spec, audit });
      return { appliedRef: created.id };
    },
  };
}

/**
 * Content apply, and the notification-template kind on top of it.
 *
 * A template is a content entry (`notification-email` and friends), so applying one is the same write with a
 * content type carried in the payload; a second storage path would be a second source of truth.
 */
function contentApplier(
  kind: "content" | "template",
  service: NonNullable<AgentDraftApplyServices["content"]>,
): AgentDraftApplier {
  const target = (draft: AgentDraftDTO): string | null =>
    optionalString(draft.payload, "documentId");

  return {
    kind,
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    targetDocumentId: target,
    proposedValue: (draft, base) => {
      const data = objectField(draft.payload, "data");
      const locale = draftLocale(draft);
      // A translation is an update of one locale's slots, not a replacement of the whole data object.
      if (!locale || operation(draft) !== "update" || !base) return data;
      return mergeLocaleWrite(base, locale, data);
    },
    async snapshot(orgId, draft) {
      if (operation(draft) !== "update") return null;
      const documentId = target(draft);
      if (!documentId) return null;
      const row = await service.findById(orgId, documentId);
      return row?.data && typeof row.data === "object"
        ? (row.data as Record<string, unknown>)
        : null;
    },
    async apply({ orgId, draft, audit }) {
      const contentType = stringField(draft.payload, "contentType");
      const data = objectField(draft.payload, "data");
      // F4 §5.6: `locale` is part of the draft payload vocabulary. The content service already accepts it
      // (`ContentContentOpts.locale`) and merges the value into that locale's map, so a translation is a normal content
      // write at the target locale rather than a second write path. Absent means "the tenant's default locale".
      const locale = draftLocale(draft);
      const opts = { audit, ...(locale ? { locale } : {}) };
      if (operation(draft) === "update") {
        const documentId = target(draft);
        if (!documentId)
          throw new ValidationError("documentId", "an update draft needs a documentId");
        const updated = await service.updateById(orgId, contentType, documentId, data, opts);
        return { appliedRef: updated.id };
      }
      const created = await service.create(orgId, contentType, data, opts);
      return { appliedRef: created.id };
    },
  };
}

/**
 * Aggregate apply: the draft holds the full definition, and applying it defines the workflow.
 *
 * This is the blocker the RFC names ("generate-aggregate-type-draft is not wired to the builder's apply path"): the
 * generator used to call `define` directly, so an LLM-authored workflow was live before a person saw it. It now
 * proposes; `define` happens here, behind review.
 */
function aggregateTypeApplier(
  service: NonNullable<AgentDraftApplyServices["runtime"]>,
): AgentDraftApplier {
  const aggregateType = (draft: AgentDraftDTO): string => stringField(draft.payload, "name");

  return {
    kind: "aggregate_type",
    permission: PERMISSIONS.RUNTIME_DEFINE,
    targetDocumentId: () => null,
    proposedValue: (draft) => draft.payload,
    async snapshot(orgId, draft) {
      const name = aggregateType(draft);
      try {
        return (await service.load(orgId, name)) as unknown as Record<string, unknown>;
      } catch (err) {
        // An aggregate that does not exist yet is a create; every other failure must not be read as "no base".
        if (err instanceof NotFoundError) return null;
        throw err;
      }
    },
    async apply({ orgId, draft }) {
      const saved = await service.define(
        orgId,
        draft.payload as unknown as AggregateTypeDefinition,
      );
      return { appliedRef: saved.name };
    },
  };
}

/**
 * Audience apply: a tenant rule version, created as a draft version so activation stays a human decision.
 *
 * The payload carries the rule fields (`activityType`, `activityVersion`, `condition`, …); validation is the
 * audience service's own version validator, exactly as the human route's. Two things are deliberately not the human
 * route's shape:
 *
 * - the actor is carried (`createdBy: audit.actorId`) — `audience_type_versions.created_by` is NOT NULL, and the
 *   version is the reviewer's write even though the rule came from an agent;
 * - the definition and the version are one call, because apply is one unit: the two-call shape left an orphan
 *   definition with no version when the version insert failed (DEF-WF-1).
 */
function audienceApplier(
  service: NonNullable<AgentDraftApplyServices["audiences"]>,
): AgentDraftApplier {
  const keyOf = (draft: AgentDraftDTO): string => stringField(draft.payload, "audienceKey");

  return {
    kind: "audience",
    permission: PERMISSIONS.TENANT_MANAGE,
    targetDocumentId: () => null,
    proposedValue: (draft) => {
      const { operation: _operation, ...value } = draft.payload;
      return value;
    },
    async snapshot(orgId, draft) {
      const key = keyOf(draft);
      const definition = await service.getDefinition(orgId, key);
      if (!definition) return null;
      const latest = [...definition.versions].sort((a, b) => b.version - a.version)[0];
      if (!latest) return null;
      return {
        audienceKey: key,
        activityType: latest.activityType,
        activityVersion: latest.activityVersion,
        condition: latest.condition,
      };
    },
    async apply({ orgId, draft, audit }) {
      const key = keyOf(draft);
      // Envelope fields are not part of the version input, and every rule field is named explicitly: the old shape
      // spread the payload and cast it, which is how a missing NOT NULL actor reached the insert instead of the type.
      const versionInput: AudienceDefinitionVersionInput = {
        activityType: stringField(draft.payload, "activityType"),
        activityVersion: integerField(draft.payload, "activityVersion"),
        condition: objectField(
          draft.payload,
          "condition",
        ) as AudienceDefinitionVersionInput["condition"],
        action: actionField(draft.payload),
        expiry: objectField(draft.payload, "expiry") as AudienceDefinitionVersionInput["expiry"],
        createdBy: audit.actorId,
      };
      const version = await service.createVersionEnsuringDefinition(orgId, key, versionInput);
      return { appliedRef: `${key}@v${version.version}` };
    },
  };
}

export function createAgentDraftAppliers(
  services: AgentDraftApplyServices,
): Partial<Record<AgentDraftKind, AgentDraftApplier>> {
  const appliers: Partial<Record<AgentDraftKind, AgentDraftApplier>> = {};
  if (services.layout) appliers.layout = layoutApplier(services.layout);
  if (services.content) {
    appliers.content = contentApplier("content", services.content);
    appliers.template = contentApplier("template", services.content);
  }
  if (services.runtime) appliers.aggregate_type = aggregateTypeApplier(services.runtime);
  if (services.audiences) appliers.audience = audienceApplier(services.audiences);
  return appliers;
}
