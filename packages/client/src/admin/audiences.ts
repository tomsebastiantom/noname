import {
  type AudienceDefinition,
  type AudienceDefinitionSummary,
  type AudienceDefinitionVersion,
  type AudienceVersionValidation,
  audienceRoutes,
  audienceRouteTable,
  type ExperienceBinding,
  type ExperienceBindingInput, // request shape, from the contract
  type RegisteredActivityType,
} from "@noname/contracts";
import { apiFetchDataOptional, apiFetchDataParsed } from "../lib/api";

export type {
  AudienceCondition,
  AudienceDefinition,
  AudienceDefinitionVersion,
  AudienceExpiry,
  AudienceFieldType,
  AudienceOperator,
  ExperienceBinding,
  ExperienceBindingInput,
  RegisteredActivityField,
  RegisteredActivityType,
} from "@noname/contracts";

export type AudiencePerformanceSampleStatus =
  | "insufficient_exposed_accounts"
  | "outcomes_suppressed"
  | "available";

export interface AudienceBindingPerformance {
  audienceDefinitionVersion: number | null;
  bindingId: string;
  bindingVersion: number;
  sampleStatus: AudiencePerformanceSampleStatus;
  servedDecisionCount: number | null;
  renderedDecisionCount: number | null;
  exposedAccountCount: number | null;
  outcomeAccountCount: number | null;
  outcomeRate: number | null;
}

export interface AudiencePerformanceSummary {
  audienceKey: string;
  from: string;
  to: string;
  rateLabel: "observational_not_causal";
  rateDenominator: "exposedAccountCount";
  minimumSampleSize: number;
  bindings: AudienceBindingPerformance[];
}

const _BASE = "/api/audiences";
const jsonHeaders = { "Content-Type": "application/json" };

export function listActivityTypes(): Promise<RegisteredActivityType[]> {
  return apiFetchDataParsed(
    audienceRouteTable.activityTypes.path,
    audienceRouteTable.activityTypes.response,
  );
}

export function listAudiences(): Promise<AudienceDefinition[]> {
  return apiFetchDataParsed(audienceRouteTable.list.path, audienceRouteTable.list.response);
}

export function createAudience(key: string): Promise<AudienceDefinitionSummary> {
  // The create route returns the summary (no version history), and the descriptor is what says so.
  return apiFetchDataParsed(audienceRouteTable.create.path, audienceRouteTable.create.response, {
    method: "POST",
    headers: jsonHeaders,
    body: JSON.stringify({ key }),
  });
}

export function createAudienceVersion(
  key: string,
  input: Pick<
    AudienceDefinitionVersion,
    "activityType" | "activityVersion" | "condition" | "action" | "expiry"
  >,
): Promise<AudienceDefinitionVersion> {
  return apiFetchDataParsed(
    audienceRoutes.createVersion(key),
    audienceRouteTable.createVersion.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(input) },
  );
}

export function validateAudienceVersion(
  key: string,
  version: number,
): Promise<AudienceVersionValidation> {
  return apiFetchDataParsed(
    audienceRoutes.validateVersion(key, version),
    audienceRouteTable.validateVersion.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify({}) },
  );
}

export function activateAudienceVersion(
  key: string,
  version: number,
): Promise<AudienceDefinitionVersion> {
  return apiFetchDataParsed(
    audienceRoutes.activateVersion(key, version),
    audienceRouteTable.activateVersion.response,
    { method: "POST" },
  );
}

export function archiveAudience(key: string): Promise<AudienceDefinitionSummary> {
  return apiFetchDataParsed(audienceRoutes.byKey(key), audienceRouteTable.archive.response, {
    method: "DELETE",
  });
}

export function listExperienceBindings(key: string): Promise<ExperienceBinding[]> {
  return apiFetchDataParsed(
    audienceRoutes.experienceBindings(key),
    audienceRouteTable.listExperienceBindings.response,
  );
}

export function createExperienceBinding(
  key: string,
  input: ExperienceBindingInput,
): Promise<ExperienceBinding> {
  return apiFetchDataParsed(
    audienceRoutes.experienceBindings(key),
    audienceRouteTable.createExperienceBinding.response,
    { method: "POST", headers: jsonHeaders, body: JSON.stringify(input) },
  );
}

export function activateExperienceBinding(
  key: string,
  version: number,
): Promise<ExperienceBinding> {
  return apiFetchDataParsed(
    audienceRoutes.activateExperienceBinding(key, version),
    audienceRouteTable.activateExperienceBinding.response,
    { method: "POST" },
  );
}

/** The analytics endpoint is optional until the observational aggregate is mounted. */
export async function fetchAudiencePerformance(
  key: string,
): Promise<AudiencePerformanceSummary | null> {
  const result = await apiFetchDataOptional<unknown>(
    `/api/analytics/audiences/${encodeURIComponent(key)}/performance`,
  );
  return isAggregateAudienceMetrics(result) ? result : null;
}

export async function disableAudience(key: string): Promise<void> {
  // The route answers with the summary; the caller only needs success, so the parsed value is dropped rather than cast.
  await apiFetchDataParsed(audienceRoutes.disable(key), audienceRouteTable.disable.response, {
    method: "POST",
  });
}

/** Performance summary aggregate shape (guarded; lives with the type it guards). */
export type AggregateAudiencePerformanceSummary = AudiencePerformanceSummary;

export function isAggregateAudienceMetrics(
  value: unknown,
): value is AggregateAudiencePerformanceSummary {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    "audienceKey",
    "from",
    "to",
    "rateLabel",
    "rateDenominator",
    "minimumSampleSize",
    "bindings",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return false;
  if (
    typeof value.audienceKey !== "string" ||
    !/^[a-z][a-z0-9_-]{1,63}$/.test(value.audienceKey) ||
    typeof value.from !== "string" ||
    typeof value.to !== "string" ||
    value.rateLabel !== "observational_not_causal" ||
    value.rateDenominator !== "exposedAccountCount" ||
    value.minimumSampleSize !== 10 ||
    !Array.isArray(value.bindings)
  ) {
    return false;
  }
  return value.bindings.every((binding) => isAggregateBindingMetric(binding, 10));
}

function isAggregateBindingMetric(
  value: unknown,
  minimumSampleSize: number,
): value is AggregateAudiencePerformanceSummary["bindings"][number] {
  if (!isRecord(value)) return false;
  const allowed = new Set([
    "audienceDefinitionVersion",
    "bindingId",
    "bindingVersion",
    "sampleStatus",
    "servedDecisionCount",
    "renderedDecisionCount",
    "exposedAccountCount",
    "outcomeAccountCount",
    "outcomeRate",
  ]);
  if (Object.keys(value).some((key) => !allowed.has(key))) return false;
  const { audienceDefinitionVersion, bindingId, bindingVersion } = value;
  const served = value.servedDecisionCount;
  const rendered = value.renderedDecisionCount;
  const exposed = value.exposedAccountCount;
  const outcomes = value.outcomeAccountCount;
  const rate = value.outcomeRate;
  if (
    !(
      audienceDefinitionVersion === null ||
      (Number.isSafeInteger(audienceDefinitionVersion) &&
        (audienceDefinitionVersion as number) >= 1)
    ) ||
    typeof bindingId !== "string" ||
    bindingId.length === 0 ||
    !Number.isSafeInteger(bindingVersion) ||
    (bindingVersion as number) < 1
  ) {
    return false;
  }
  if (value.sampleStatus === "insufficient_exposed_accounts") {
    return (
      served === null && rendered === null && exposed === null && outcomes === null && rate === null
    );
  }
  if (
    ![served, rendered, exposed].every(
      (count) => Number.isSafeInteger(count) && (count as number) >= minimumSampleSize,
    ) ||
    (served as number) < (rendered as number) ||
    (rendered as number) < (exposed as number)
  ) {
    return false;
  }
  if (value.sampleStatus === "outcomes_suppressed") {
    return outcomes === null && rate === null;
  }
  if (
    value.sampleStatus !== "available" ||
    !Number.isSafeInteger(outcomes) ||
    (outcomes as number) < minimumSampleSize ||
    (outcomes as number) > (exposed as number)
  ) {
    return false;
  }
  return (
    typeof rate === "number" &&
    Number.isFinite(rate) &&
    rate >= 0 &&
    rate <= 1 &&
    Math.abs(rate - (outcomes as number) / (exposed as number)) < 1e-9
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
