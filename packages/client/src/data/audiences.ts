import {
  type CursorPage,
  type AudienceDefinition,
  type AudienceDefinitionSummary,
  type AudienceDefinitionVersion,
  type AudiencePerformanceSummary,
  type AudienceVersionValidation,
  audiencePerformanceRoutes,
  audiencePerformanceRouteTable,
  audienceRoutes,
  audienceRouteTable,
  type ExperienceBinding,
  type ExperienceBindingInput, // request shape, from the contract
  type RegisteredActivityType,
} from "@noname/contracts";
import { apiFetchDataOptionalParsed, apiFetchDataParsed } from "../lib/api";
import { buildPageUrl, type PageRequestParams } from "../lib/pagination";

export type {
  AudienceBindingPerformance,
  AudienceCondition,
  AudienceDefinition,
  AudienceDefinitionVersion,
  AudienceExpiry,
  AudienceFieldType,
  AudienceOperator,
  AudiencePerformanceSampleStatus,
  AudiencePerformanceSummary,
  ExperienceBinding,
  ExperienceBindingInput,
  RegisteredActivityField,
  RegisteredActivityType,
} from "@noname/contracts";

const jsonHeaders = { "Content-Type": "application/json" };

export function listActivityTypes(): Promise<RegisteredActivityType[]> {
  return apiFetchDataParsed(
    audienceRouteTable.activityTypes.path,
    audienceRouteTable.activityTypes.response,
  );
}

/** One page of tenant audience definitions; later pages pass the server `nextCursor` verbatim. */
export function listAudiences(
  request: PageRequestParams = {},
): Promise<CursorPage<AudienceDefinitionSummary>> {
  return apiFetchDataParsed(
    buildPageUrl(audienceRouteTable.list.path, request),
    audienceRouteTable.list.response,
  );
}

/** One page of a definition's version history (version ascending). */
export function listAudienceVersionsPage(
  key: string,
  request: PageRequestParams = {},
): Promise<CursorPage<AudienceDefinitionVersion>> {
  return apiFetchDataParsed(
    buildPageUrl(audienceRoutes.versions(key), request),
    audienceRouteTable.versions.response,
  );
}

/** Complete version history for the editor, read through factual cursor pages. */
export async function listAudienceVersions(
  key: string,
): Promise<AudienceDefinitionVersion[]> {
  const versions: AudienceDefinitionVersion[] = [];
  let cursor: string | null = null;
  do {
    const page = await listAudienceVersionsPage(key, { limit: 200, cursor });
    versions.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return versions;
}

/** Definitions on one page with their version histories attached for the admin detail panel. */
export async function listAudiencesWithVersions(
  request: PageRequestParams = {},
): Promise<CursorPage<AudienceDefinition>> {
  const page = await listAudiences(request);
  const items = await Promise.all(
    page.items.map(async (definition) => ({
      ...definition,
      versions: await listAudienceVersions(definition.key),
    })),
  );
  return { items, nextCursor: page.nextCursor };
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

export function listExperienceBindings(
  key: string,
  request: PageRequestParams = {},
): Promise<CursorPage<ExperienceBinding>> {
  return apiFetchDataParsed(
    buildPageUrl(audienceRoutes.experienceBindings(key), request),
    audienceRouteTable.listExperienceBindings.response,
  );
}

/** Complete binding list for the admin panel, read through factual cursor pages. */
export async function listAllExperienceBindings(key: string): Promise<ExperienceBinding[]> {
  const bindings: ExperienceBinding[] = [];
  let cursor: string | null = null;
  do {
    const page = await listExperienceBindings(key, { limit: 200, cursor });
    bindings.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return bindings;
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
  return apiFetchDataOptionalParsed(
    audiencePerformanceRoutes.performance(key),
    audiencePerformanceRouteTable.performance.response,
  );
}

export async function disableAudience(key: string): Promise<void> {
  // The route answers with the summary; the caller only needs success, so the parsed value is dropped rather than cast.
  await apiFetchDataParsed(audienceRoutes.disable(key), audienceRouteTable.disable.response, {
    method: "POST",
  });
}
