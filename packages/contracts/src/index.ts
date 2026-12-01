/**
 * `@noname/contracts` — wire contracts shared by the server and the client.
 *
 * One zod source per contract, types inferred from it. Not a domain package and not a shared-helper
 * package: everything here is a request/response shape that crosses the HTTP boundary.
 */

export {
  analyticsTracesRoutes,
  type TraceDetail,
  type TraceSpanDto,
  type TraceSummaryDto,
  traceDetailSchema,
  traceSpanDtoSchema,
  traceSummaryDtoSchema,
  traceSummaryDtosSchema,
} from "./analytics-traces";
export {
  type AudienceCondition,
  type AudienceDefinition,
  type AudienceDefinitionSummary,
  type AudienceDefinitionVersion,
  type AudienceExpiry,
  type AudienceFieldType,
  type AudienceOperator,
  audienceConditionSchema,
  audienceDefinitionSchema,
  audienceDefinitionSummarySchema,
  audienceDefinitionsSchema,
  audienceDefinitionVersionSchema,
  audienceExpirySchema,
  audienceFieldTypeSchema,
  audienceOperatorSchema,
  audienceRoutes,
  audienceRouteTable,
  createAudienceVersionInputSchema,
  type RegisteredActivityField,
  type RegisteredActivityType,
  registeredActivityFieldSchema,
  registeredActivityTypeSchema,
} from "./audiences";
export {
  type EdgeSchemaResponse,
  type ExperienceAttribution,
  type ExperiencePreview,
  edgeDroppedSchema,
  edgeSchemaResponseSchema,
  experienceAttributionSchema,
  experiencePreviewSchema,
  type LayoutRenderAs,
  layoutRenderAsSchema,
  layoutSpecSchema,
  strictEdgeSchemaResponseSchema,
} from "./edge";
export {
  type ApiError,
  apiDeletedSchema,
  apiErrorSchema,
  apiSuccessSchema,
  parseApiData,
} from "./envelope";
export {
  type EvaluationBatchEntry,
  type EvaluationRecord,
  type EvaluationResult,
  evaluationBatchDtoSchema,
  evaluationBatchEntrySchema,
  evaluationHistoryDtoSchema,
  evaluationRecordSchema,
  evaluationResultSchema,
  evaluationResultsDtoSchema,
  type FlagDto,
  type FlagStatus,
  type FlagType,
  flagDtoSchema,
  flagStatusSchema,
  flagsRoutes,
  flagsRouteTable,
  flagTypeSchema,
  type PublicFlag,
  publicFlagSchema,
  publicFlagsSchema,
  targetingRuleSchema,
} from "./flags";
