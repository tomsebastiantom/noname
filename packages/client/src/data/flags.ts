import {
  type CursorPage,
  type EvaluationRecord,
  type FlagPreviewDto,
  type FlagPreviewInput,
  type FlagRevision,
  type FlagDto,
  type FlagMutableStatus,
  type FlagStatus,
  type FlagType,
  flagsRoutes,
  flagsRouteTable,
  type ResourceLifecycle,
  type ResourceOwner,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../lib/api";
import { buildPageUrl, type PageRequestParams } from "../lib/pagination";

/**
 * A flag as the API returns it. The local copy typed `type`/`status` as `string`, so a renamed status on the
 * server compiled here and rendered an empty row.
 */
export type FlagRow = FlagDto;

/** Typed pager query for the admin flag list: the same filters the list/count endpoints accept. */
export type FlagListFilters = {
  q?: string;
  status?: FlagStatus;
  type?: FlagType;
};

/** Normalize search once for the API and for pager query identity. */
export function normalizeFlagListFilters(filters: FlagListFilters = {}): FlagListFilters {
  const q = filters.q?.trim();
  return {
    ...(filters.status !== undefined ? { status: filters.status } : {}),
    ...(filters.type !== undefined ? { type: filters.type } : {}),
    ...(q ? { q } : {}),
  };
}

/** Client-local fetch options; not a wire declaration (the wire page shape stays in @noname/contracts). */
export type FlagListFetch = PageRequestParams & { signal?: AbortSignal };

/** One page of tenant flags. The first page omits `cursor`; later pages pass the server token verbatim. */
export async function listFlags(
  request: FlagListFetch = {},
  filters: FlagListFilters = {},
): Promise<CursorPage<FlagRow>> {
  const { signal, ...page } = request;
  const normalized = normalizeFlagListFilters(filters);
  // Path and response come from one descriptor (CON-03), so the URL and the schema cannot drift apart.
  return apiFetchDataParsed(
    buildPageUrl(flagsRouteTable.list.path, page, { ...normalized }),
    flagsRouteTable.list.response,
    signal ? { signal } : {},
  );
}

/** Exact total for the same tenant and filters as the list. */
export async function countFlags(
  filters: FlagListFilters = {},
  signal?: AbortSignal,
): Promise<number> {
  const normalized = normalizeFlagListFilters(filters);
  const data = await apiFetchDataParsed(
    buildPageUrl(flagsRouteTable.count.path, {}, { ...normalized }),
    flagsRouteTable.count.response,
    signal ? { signal } : {},
  );
  return data.total;
}

const JSON_HEADERS = { "Content-Type": "application/json" };

/** The fields the admin editor may change. `type` and `key` are immutable after creation. */
export type FlagUpdateInput = {
  description?: string;
  defaultValue?: unknown;
  offValue?: unknown;
  targeting?: FlagRow["targeting"];
  schemaId?: string | null;
  variantId?: string | null;
  status?: FlagMutableStatus;
};

/** One flag by id; the detail editor always reads the current row, never a stale list copy. */
export async function getFlag(flagId: string): Promise<FlagRow> {
  return apiFetchDataParsed(flagsRoutes.byId(flagId), flagsRouteTable.byId.response);
}

/**
 * Replace the requested fields of one flag.
 *
 * The caller sends the complete intended targeting array it wants stored. Nothing here ever
 * synthesises a single `always` rule or replaces targeting implicitly.
 */
export async function updateFlag(flagId: string, input: FlagUpdateInput): Promise<FlagRow> {
  return apiFetchDataParsed(flagsRoutes.byId(flagId), flagsRouteTable.update.response, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

/** Archive (soft-delete) one flag; the resource remains and its status becomes `archived`. */
export async function archiveFlag(flagId: string): Promise<FlagRow> {
  return apiFetchDataParsed(flagsRoutes.byId(flagId), flagsRouteTable.archive.response, {
    method: "DELETE",
  });
}

/** Preview saved configuration for a chosen subject without recording an evaluation or history. */
export async function previewFlag(
  flagId: string,
  input: FlagPreviewInput,
): Promise<FlagPreviewDto> {
  return apiFetchDataParsed(flagsRoutes.preview(flagId), flagsRouteTable.preview.response, {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

/** Unarchive into the off state; a separate explicit update is required to turn it on. */
export async function unarchiveFlag(flagId: string): Promise<FlagRow> {
  return apiFetchDataParsed(flagsRoutes.unarchive(flagId), flagsRouteTable.unarchive.response, {
    method: "POST",
  });
}

/** Owner transfer is explicit. Omitting owner assigns the current user; null clears it. */
export async function setFlagOwner(
  flagId: string,
  owner?: ResourceOwner | null,
): Promise<ResourceLifecycle> {
  return apiFetchDataParsed(flagsRoutes.owner(flagId), flagsRouteTable.owner.response, {
    method: "PUT",
    headers: JSON_HEADERS,
    body: JSON.stringify(owner === undefined ? {} : { owner }),
  });
}

export async function getFlagLifecycle(flagId: string): Promise<ResourceLifecycle> {
  return apiFetchDataParsed(flagsRoutes.lifecycle(flagId), flagsRouteTable.lifecycle.response);
}

export type FlagRevisionFilters = {
  from?: string;
  to?: string;
  actor?: string;
  action?: string;
  changedField?: string;
};

/** One cursor page of immutable flag edits, newest revision first. */
export async function listFlagRevisions(
  flagId: string,
  request: PageRequestParams = {},
  filters: FlagRevisionFilters = {},
): Promise<CursorPage<FlagRevision>> {
  return apiFetchDataParsed(
    buildPageUrl(flagsRoutes.history(flagId), request, { ...filters }),
    flagsRouteTable.history.response,
  );
}

/** One cursor page of one flag's stored evaluation history, newest first. */
export async function listFlagEvaluations(
  flagId: string,
  request: PageRequestParams = {},
): Promise<CursorPage<EvaluationRecord>> {
  return apiFetchDataParsed(
    buildPageUrl(flagsRoutes.evaluations(flagId), request),
    flagsRouteTable.evaluations.response,
  );
}
