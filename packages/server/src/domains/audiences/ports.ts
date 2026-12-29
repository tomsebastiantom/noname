import type { AudienceRuleService, AudienceRuleStorage } from "./activity-rules";
import type {
  AudienceExperienceService,
  AudienceExperienceStorage,
} from "./experience-attribution";
import type { AudienceMembershipService, AudienceMembershipStorage } from "./membership";

export type {
  ActivityTypeRegistry,
  AudienceCondition,
  AudienceDefinition,
  AudienceDefinitionSummary,
  AudienceDefinitionVersion,
  AudienceExpiry,
  AudienceFieldType,
  AudienceOperator,
  AudienceRuleService,
  AudienceRuleStorage,
  AudienceScalar,
  DomainActivity,
  RegisteredActivityField,
  RegisteredActivityType,
} from "./activity-rules";
export type {
  AudienceExperienceBindingService,
  AudienceExperienceDeliveryService,
  AudienceExperienceMatch,
  AudienceExperienceMeasurementService,
  AudienceExperiencePerformanceBinding,
  AudienceExperiencePerformanceFilters,
  AudienceExperienceService,
  AudienceExperienceStorage,
  ExperienceBinding,
  ExperienceBindingInput,
  ExperienceDecisionDimensions,
  ExperienceDecisionRecord,
  ExperienceDecisionRenderInput,
  ExperienceOutcomeAttribution,
  ExperienceRequestContext,
  MarkedExperienceDecision,
} from "./experience-attribution";
export {
  attributionWindowDaysToMilliseconds,
  MAX_AUDIENCE_ATTRIBUTION_WINDOW_DAYS,
  MILLISECONDS_PER_DAY,
  MIN_AUDIENCE_LEDGER_RETENTION_MS,
  normalizeAttributionWindowDays,
} from "./experience-attribution";
export type {
  AssignmentChange,
  AudienceAssignment,
  AudienceMembershipService,
  AudienceMembershipStorage,
} from "./membership";

/**
 * Reads the tenant's enabled site locales for locale-scoped binding validation.
 * The composition root supplies the documents locale registry; the audiences domain never
 * reads tenant settings storage directly.
 */
export type AudienceEnabledLocalesReader = (orgId: string) => Promise<readonly string[]>;

/** Aggregate adapter contract retained for the Audience composition root and tests. */
export interface AudienceStorage
  extends AudienceRuleStorage, AudienceMembershipStorage, AudienceExperienceStorage {}

/** Public facade composed from the focused rule, membership, and attribution capabilities. */
export interface AudienceService
  extends AudienceRuleService, AudienceMembershipService, AudienceExperienceService {}
