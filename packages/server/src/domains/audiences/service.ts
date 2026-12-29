import { randomUUID } from "node:crypto";
import { ConflictError, NotFoundError, ValidationError } from "../../kernel/errors/domain-error";
import { type CursorCodec, pageFromRows } from "../../kernel/http/pagination";
import { createActivityTypeRegistry } from "./activity-registry";
import type { ActivityTypeRegistry, AudienceCondition, DomainActivity } from "./activity-rules";
import { isAudienceKey } from "./audience-key";
import type {
  AudienceExperienceMatch,
  ExperienceBindingInput,
  ExperienceDecisionDimensions,
  ExperienceDecisionRecord,
} from "./experience-attribution";
import {
  attributionWindowDaysToMilliseconds,
  bindingMatchesContext,
  compareBindingsForContext,
  MAX_AUDIENCE_ATTRIBUTION_WINDOW_DAYS,
  MIN_AUDIENCE_LEDGER_RETENTION_MS,
  normalizeAttributionWindowDays,
} from "./experience-attribution";
import type { AssignmentChange } from "./membership";
import {
  AUDIENCE_BINDINGS_CURSOR_KIND,
  AUDIENCE_DEFINITIONS_CURSOR_KIND,
  AUDIENCE_VERSIONS_CURSOR_KIND,
  audienceBindingListFingerprint,
  audienceCursorCodec,
  audienceDefinitionListFingerprint,
  audienceVersionListFingerprint,
} from "./pagination";
import type { AudienceEnabledLocalesReader, AudienceService, AudienceStorage } from "./ports";
import { evaluateCondition, validateDefinitionVersion } from "./rules";

export function createAudienceService(
  storage: AudienceStorage,
  activityTypes: ActivityTypeRegistry = createActivityTypeRegistry(),
  options: {
    cursorCodec?: CursorCodec;
    readEnabledLocales: AudienceEnabledLocalesReader;
  },
): AudienceService {
  async function requireEnabledLocale(orgId: string, locale: string): Promise<void> {
    if (!/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/.test(locale))
      throw new ValidationError("locale", "invalid locale");
    const enabledLocales = await options.readEnabledLocales(orgId);
    if (!enabledLocales.includes(locale))
      throw new ValidationError("locale", `locale '${locale}' is not enabled for this tenant`);
  }

  return {
    activityTypes,
    async createDefinition(orgId, key, actorId) {
      if (!isAudienceKey(key)) throw new ValidationError("audienceKey", "invalid audience key");
      if (!orgId || !actorId)
        throw new ValidationError("orgId/actorId", "tenant and actor are required");
      return storage.createDefinition(orgId, key, actorId);
    },
    async listDefinitions(orgId, page) {
      const rows = await storage.listDefinitions(orgId, page);
      return pageFromRows(rows, page.limit, (row) => [row.key, row.id] as const, {
        codec: options.cursorCodec ?? audienceCursorCodec(),
        kind: AUDIENCE_DEFINITIONS_CURSOR_KIND,
        fingerprint: audienceDefinitionListFingerprint(),
      });
    },
    async listVersions(orgId, key, page) {
      const rows = await storage.listVersions(orgId, key, page);
      return pageFromRows(rows, page.limit, (row) => [row.version] as const, {
        codec: options.cursorCodec ?? audienceCursorCodec(),
        kind: AUDIENCE_VERSIONS_CURSOR_KIND,
        fingerprint: audienceVersionListFingerprint(orgId, key),
      });
    },
    getDefinition(orgId, key) {
      return storage.getDefinition(orgId, key);
    },
    async createVersion(orgId, key, input) {
      const definition = await storage.getDefinition(orgId, key);
      if (!definition || definition.status === "archived")
        throw new NotFoundError("Audience definition", "archived or missing");
      validateDefinitionVersion(input, activityTypes);
      const version =
        (definition.versions?.reduce((max, v) => Math.max(max, v.version), 0) ?? 0) + 1;
      return storage.createVersion({
        ...input,
        orgId,
        audienceKey: key,
        version,
        status: "draft",
        createdAt: new Date(),
      });
    },
    async createVersionEnsuringDefinition(orgId, key, input) {
      // The same gates the human two-step route applies to its two calls, in the same order: a valid key, a tenant and
      // an actor, then the domain's own version validation. The insert is one transaction in the adapter.
      if (!isAudienceKey(key)) throw new ValidationError("audienceKey", "invalid audience key");
      if (!orgId || !input.createdBy)
        throw new ValidationError("orgId/createdBy", "tenant and actor are required");
      validateDefinitionVersion(input, activityTypes);
      return storage.createVersionEnsuringDefinition({
        ...input,
        orgId,
        audienceKey: key,
        status: "draft",
        createdAt: new Date(),
      });
    },
    async validateVersion(orgId, key, version, sample) {
      const definition = await storage.getDefinition(orgId, key);
      const row = definition?.versions?.find((v) => v.version === version);
      if (!row) throw new NotFoundError("Audience definition version", "missing");
      validateDefinitionVersion(row, activityTypes);
      if (sample) {
        activityTypes.validate(sample);
        if (
          sample.orgId !== orgId ||
          sample.type !== row.activityType ||
          sample.version !== row.activityVersion
        )
          throw new ValidationError("activity", "sample activity does not match the definition");
        return {
          valid: true,
          matches: evaluateCondition(
            row.condition,
            sample.facts,
            activityTypes.get(row.activityType, row.activityVersion)?.fields,
          ),
        };
      }
      return { valid: true };
    },
    async activateVersion(orgId, key, version, actorId) {
      const definition = await storage.getDefinition(orgId, key);
      const row = definition?.versions?.find((v) => v.version === version);
      if (row?.status !== "draft") throw new ConflictError("Only a draft version can be activated");
      validateDefinitionVersion(row, activityTypes);
      return storage.activateVersion(orgId, key, version, new Date(), actorId);
    },
    setStatus(orgId, key, status, actorId) {
      return storage.setStatus(orgId, key, status, actorId);
    },
    async createBinding(orgId, key, actorId, input: ExperienceBindingInput) {
      const definition = await storage.getDefinition(orgId, key);
      if (!definition || definition.status === "archived")
        throw new NotFoundError("Audience definition", "archived or missing");
      if (
        !/^\/[a-zA-Z0-9/_-]{0,255}$/.test(input.pageKey) ||
        input.pageKey.includes("//") ||
        input.pageKey.includes("..")
      )
        throw new ValidationError("pageKey", "invalid normalized page key");
      if (input.locale != null) await requireEnabledLocale(orgId, input.locale);
      if (
        !input.schemaId ||
        !input.variantId ||
        !/^[a-z][a-z0-9_.-]{1,127}$/.test(input.goalEvent) ||
        !activityTypes.list().some((activity) => activity.type === input.goalEvent) ||
        !Number.isFinite(input.attributionWindowDays) ||
        input.attributionWindowDays <= 0 ||
        input.attributionWindowDays > MAX_AUDIENCE_ATTRIBUTION_WINDOW_DAYS
      )
        throw new ValidationError("binding", "invalid experience binding");
      const attributionWindowDays = normalizeAttributionWindowDays(input.attributionWindowDays);
      if (attributionWindowDaysToMilliseconds(attributionWindowDays) < 1)
        throw new ValidationError(
          "attributionWindowDays",
          "attribution window must resolve to at least one millisecond",
        );
      return storage.createBinding({
        ...input,
        attributionWindowDays,
        orgId,
        audienceKey: key,
        createdBy: actorId,
      });
    },
    async listBindings(orgId, key, page) {
      const rows = await storage.listBindings(orgId, key, page);
      return pageFromRows(rows, page.limit, (row) => [row.version] as const, {
        codec: options.cursorCodec ?? audienceCursorCodec(),
        kind: AUDIENCE_BINDINGS_CURSOR_KIND,
        fingerprint: audienceBindingListFingerprint(orgId, key),
      });
    },
    async activateBinding(orgId, key, version, actorId) {
      const binding = await storage.getBinding(orgId, key, version);
      if (!binding) throw new NotFoundError("Audience binding", "missing");
      if (binding.status !== "draft")
        throw new ConflictError("Only a draft binding can be activated");
      if (binding.locale != null) await requireEnabledLocale(orgId, binding.locale);
      return storage.activateBinding(orgId, key, version, new Date(), actorId);
    },
    async processActivity(activity: DomainActivity) {
      activityTypes.validate(activity);
      const receipt = await storage.ensureReceipt(activity);
      if (receipt.status === "processed") return { duplicate: true, changes: [] };
      const definitions = await storage.activeVersions(activity.orgId);
      const changes: AssignmentChange[] = [];
      if (activity.subjectUserId) {
        for (const row of definitions) {
          if (
            row.activityType === activity.type &&
            row.activityVersion === activity.version &&
            evaluateCondition(
              row.condition as AudienceCondition,
              activity.facts,
              activityTypes.get(row.activityType, row.activityVersion)?.fields,
            )
          ) {
            const expiresAt =
              row.action === "assign" && "afterMs" in row.expiry
                ? new Date(activity.occurredAt.getTime() + row.expiry.afterMs)
                : null;
            changes.push({
              orgId: activity.orgId,
              userId: activity.subjectUserId,
              audienceKey: row.audienceKey,
              activityId: activity.activityId,
              typeVersion: row.version,
              action: row.action,
              occurredAt: activity.occurredAt,
              expiresAt,
            });
          }
          if (
            row.action === "assign" &&
            "untilRevoked" in row.expiry &&
            row.expiry.untilRevoked &&
            row.expiry.revokedBy.activityType === activity.type &&
            row.expiry.revokedBy.activityVersion === activity.version &&
            evaluateCondition(
              row.expiry.revokedBy.condition,
              activity.facts,
              activityTypes.get(
                row.expiry.revokedBy.activityType,
                row.expiry.revokedBy.activityVersion,
              )?.fields,
            )
          ) {
            changes.push({
              orgId: activity.orgId,
              userId: activity.subjectUserId,
              audienceKey: row.audienceKey,
              activityId: activity.activityId,
              typeVersion: row.version,
              action: "remove",
              occurredAt: activity.occurredAt,
              expiresAt: null,
            });
          }
        }
      }
      await storage.completeActivity(activity.orgId, activity.activityId, changes, new Date());
      return { duplicate: false, changes };
    },
    getActiveMemberships(orgId, userId, asOf = new Date()) {
      return storage.getActiveMemberships(orgId, userId, asOf);
    },
    listActiveMemberUserIds(orgId, audienceKey, asOf = new Date(), limit) {
      return storage.listActiveMemberUserIds(orgId, audienceKey, asOf, limit);
    },
    getExperiencePerformance(filters) {
      return storage.getExperiencePerformance(filters);
    },
    async resolveExperience(orgId, userId, context, asOf = new Date()) {
      const memberships = await storage.getActiveMemberships(orgId, userId, asOf);
      const matches = (
        await Promise.all(
          memberships.map(async (membership) => {
            const bindings = await storage.getActiveBindings(orgId, membership.audienceKey);
            return bindings
              .filter((binding) => bindingMatchesContext(binding, context))
              .map((binding) => ({ membership, binding }));
          }),
        )
      ).flat();
      matches.sort((a, b) => compareBindingsForContext(context.locale, a.binding, b.binding));
      return matches[0] ?? null;
    },
    async resolveAudienceBinding(orgId, audienceKey, context) {
      const bindings = await storage.getActiveBindings(orgId, audienceKey);
      return (
        bindings
          .filter((binding) => bindingMatchesContext(binding, context))
          .sort((a, b) => compareBindingsForContext(context.locale, a, b))[0] ?? null
      );
    },
    async createExperienceDecision(
      orgId,
      verifiedUserId,
      sessionId,
      match: AudienceExperienceMatch,
      servedAt = new Date(),
    ) {
      assertUuid(sessionId, "sessionId");
      if (!orgId || !verifiedUserId || !validDate(servedAt))
        throw new ValidationError(
          "verifiedUserId/servedAt",
          "verified user and valid serve time are required",
        );
      if (
        match.membership.orgId !== orgId ||
        match.membership.userId !== verifiedUserId ||
        match.binding.orgId !== orgId ||
        match.binding.audienceKey !== match.membership.audienceKey ||
        match.binding.status !== "active"
      )
        throw new ConflictError("Resolved experience does not match verified tenant membership");
      const [memberships, bindings] = await Promise.all([
        storage.getActiveMemberships(orgId, verifiedUserId, servedAt),
        storage.getActiveBindings(orgId, match.membership.audienceKey),
      ]);
      const currentMembership = memberships.find(
        (item) =>
          item.audienceKey === match.membership.audienceKey &&
          item.sourceActivityId === match.membership.sourceActivityId &&
          item.typeVersion === match.membership.typeVersion,
      );
      const currentBinding = bindings.find(
        (item) =>
          item.id === match.binding.id &&
          item.version === match.binding.version &&
          item.status === "active",
      );
      if (!currentMembership || !currentBinding)
        throw new ConflictError("Resolved membership or binding is no longer active");
      assertUuid(currentBinding.id, "bindingId");
      const attributionWindowMs = attributionWindowDaysToMilliseconds(
        currentBinding.attributionWindowDays,
      );
      const renderDeadlineAt = new Date(servedAt.getTime() + attributionWindowMs);
      const decision: ExperienceDecisionRecord = {
        decisionId: randomUUID(),
        orgId,
        verifiedUserId,
        sessionId,
        audienceKey: currentMembership.audienceKey,
        audienceDefinitionVersion: currentMembership.typeVersion,
        bindingId: currentBinding.id,
        bindingVersion: currentBinding.version,
        pageKey: currentBinding.pageKey,
        locale: currentBinding.locale ?? null,
        schemaId: currentBinding.schemaId,
        variantId: currentBinding.variantId,
        goalEvent: currentBinding.goalEvent,
        attributionWindowDays: currentBinding.attributionWindowDays,
        servedAt,
        renderedAt: null,
        renderDeadlineAt,
        expiresAt: new Date(
          Math.max(
            renderDeadlineAt.getTime(),
            servedAt.getTime() + MIN_AUDIENCE_LEDGER_RETENTION_MS,
          ),
        ),
      };
      await storage.insertExperienceDecision(decision);
      return decisionDimensions(decision);
    },
    async markExperienceDecisionRendered(
      orgId,
      verifiedUserId,
      sessionId,
      decisionId,
      renderedAt = new Date(),
    ) {
      assertUuid(sessionId, "sessionId");
      assertUuid(decisionId, "decisionId");
      if (!orgId || !verifiedUserId || !validDate(renderedAt))
        throw new ValidationError(
          "verifiedUserId/renderedAt",
          "verified user and valid render time are required",
        );
      const decision = await storage.markExperienceDecisionRendered({
        orgId,
        verifiedUserId,
        sessionId,
        decisionId,
        renderedAt,
      });
      return decision
        ? {
            dimensions: decisionDimensions(decision.decision),
            newlyRendered: decision.newlyRendered,
          }
        : null;
    },
    async attributeTrustedGoal(activity) {
      activityTypes.validate(activity);
      if (!activity.subjectUserId) return null;
      const now = new Date();
      if (activity.occurredAt.getTime() > now.getTime()) return null;
      return storage.attributeTrustedGoal(activity, now);
    },
    getActiveBindings(orgId, key) {
      return storage.getActiveBindings(orgId, key);
    },
  };
}

function assertUuid(value: string, field: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value))
    throw new ValidationError(field, `${field} must be a UUID`);
}
function validDate(value: Date): boolean {
  return value instanceof Date && Number.isFinite(value.getTime());
}
function decisionDimensions(decision: ExperienceDecisionRecord): ExperienceDecisionDimensions {
  return {
    decisionId: decision.decisionId,
    sessionId: decision.sessionId,
    audienceKey: decision.audienceKey,
    audienceDefinitionVersion: decision.audienceDefinitionVersion,
    bindingId: decision.bindingId,
    bindingVersion: decision.bindingVersion,
    pageKey: decision.pageKey,
    locale: decision.locale,
    schemaId: decision.schemaId,
    variantId: decision.variantId,
  };
}
