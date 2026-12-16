import {
  type LayoutDto,
  type LayoutListPageDto,
  type LayoutListQuery,
  layoutDtoSchema,
  layoutRouteTable,
} from "@noname/contracts";
import { layoutDocumentLabels } from "@noname/layout-defaults";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { clientOpHeaders } from "../lib/client-op";
import { buildPageUrl, parseCursorPage } from "../lib/pagination";

export type { LayoutListQuery } from "@noname/contracts";

/** Client-side request input: every contract field is optional before the server applies defaults. */
export type LayoutListQueryInput = Partial<LayoutListQuery>;

export interface LayoutRow {
  id: string;
  key: string;
  segment: string;
  status: string;
  version: number;
  updatedAt: string;
  collectionId?: string | null;
  data: {
    spec?: Record<string, unknown>;
    contentRef?: string | null;
  };
}

export interface LayoutSummary {
  templateName: string;
  segment: string;
  status: string;
  id: string;
  hasContentRef: boolean;
  contentRef: string | null;
  updatedAt: string;
}

export function layoutTemplateFromPath(pathname: string): string {
  const match = pathname.match(/^\/admin\/layout\/?([^/]*)/);
  return match?.[1]?.trim() ?? "";
}

/** Narrow a document row to what the layout editor reads, checking the two fields it takes from `data`. */
function layoutRowFromDto(dto: LayoutDto): LayoutRow {
  const spec = dto.data.spec;
  const contentRef = dto.data.contentRef;
  return {
    id: dto.id,
    key: dto.key,
    segment: dto.segment,
    status: dto.status,
    version: dto.version,
    updatedAt: dto.updatedAt,
    collectionId: dto.collectionId,
    data: {
      spec:
        spec && typeof spec === "object" && !Array.isArray(spec)
          ? (spec as Record<string, unknown>)
          : undefined,
      contentRef: typeof contentRef === "string" ? contentRef : null,
    },
  };
}

function layoutSummaryFromDto(dto: LayoutDto): LayoutSummary {
  const contentRef = typeof dto.data.contentRef === "string" ? dto.data.contentRef : null;
  return {
    templateName: dto.key,
    segment: dto.segment,
    status: dto.status,
    id: dto.id,
    hasContentRef: Boolean(contentRef),
    contentRef,
    updatedAt: dto.updatedAt,
  };
}

/** Standard layouts-list URL: `limit` + opaque `cursor` through the shared client helper. */
export function layoutListPageUrl(query: LayoutListQueryInput = {}): string {
  return buildPageUrl(
    layoutRouteTable.list.path,
    { limit: query.limit, cursor: query.cursor },
    {
      q: query.q?.trim() || undefined,
      status: query.status,
      segment: query.segment?.trim() || undefined,
      templateName: query.templateName?.trim() || undefined,
    },
  );
}

export function parseLayoutListPage(value: unknown): LayoutListPageDto {
  return parseCursorPage(layoutDtoSchema, value);
}

/** One Layouts page: use this as the shared CursorPager `fetchPage`. */
export async function listLayoutsPage(
  query: LayoutListQueryInput = {},
  options: { signal?: AbortSignal } = {},
): Promise<LayoutListPageDto> {
  const init: RequestInit = options.signal ? { signal: options.signal } : {};
  return apiFetchDataParsed(layoutListPageUrl(query), { parse: parseLayoutListPage }, init);
}

/**
 * Gather option rows for a selector by following the server cursors. This is not filtering or
 * sorting in the browser: each page is the server's keyset page; it only collects the finite
 * option set. Admin lists use `CursorPager` directly and never call this.
 */
export async function listAllLayouts(
  query: Omit<LayoutListQuery, "limit" | "cursor"> = {},
): Promise<LayoutDto[]> {
  const rows: LayoutDto[] = [];
  let cursor: string | null = null;
  do {
    const page = await listLayoutsPage({ ...query, limit: 200, ...(cursor ? { cursor } : {}) });
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

/** One row per template (draft preferred while editing), sorted by template name for a selector. */
export async function listLayoutOptions(
  query: Omit<LayoutListQuery, "limit" | "cursor"> = {},
): Promise<LayoutSummary[]> {
  const rows = await listAllLayouts(query);
  const byKey = new Map<string, LayoutDto>();
  for (const row of rows) {
    const existing = byKey.get(row.key);
    if (!existing || (row.status === "draft" && existing.status !== "draft")) {
      byKey.set(row.key, row);
    }
  }
  return [...byKey.values()]
    .map(layoutSummaryFromDto)
    .sort((a, b) => a.templateName.localeCompare(b.templateName));
}

async function findLayoutRow(
  templateName: string,
  segment: string,
  status?: "draft" | "published",
): Promise<LayoutRow | null> {
  const page = await listLayoutsPage({
    templateName,
    segment,
    ...(status ? { status } : {}),
    limit: 1,
  });
  return page.items[0] ? layoutRowFromDto(page.items[0]) : null;
}

/**
 * Resolve the editor row for one template+segment with the paged list endpoint. Draft wins (the
 * editable row), then published, then any row; each status query asks for one row so the result
 * is independent of how many versions/segments share the template.
 */
export async function getLayoutForTemplate(
  templateName: string,
  segment = "default",
): Promise<LayoutRow | null> {
  return (
    (await findLayoutRow(templateName, segment, "draft")) ??
    (await findLayoutRow(templateName, segment, "published")) ??
    (await findLayoutRow(templateName, segment))
  );
}

export function specToJson(spec: Record<string, unknown> | undefined): string {
  return JSON.stringify(spec ?? { root: "", elements: {} }, null, 2);
}

export function parseSpecJson(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(layoutDocumentLabels.invalidSpecMessage);
  }
  return parsed as Record<string, unknown>;
}

export async function saveLayout(input: {
  id: string;
  spec: Record<string, unknown>;
  contentRef?: string | null;
  collectionId?: string | null;
  ifMatchUpdatedAt?: string;
}): Promise<LayoutRow> {
  const body: {
    spec: Record<string, unknown>;
    contentRef?: string | null;
    collectionId?: string | null;
  } = {
    spec: input.spec,
  };
  if (input.contentRef !== undefined) {
    body.contentRef = input.contentRef === "" ? null : input.contentRef;
  }
  if (input.collectionId !== undefined) {
    body.collectionId = input.collectionId;
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...clientOpHeaders(),
  };
  if (input.ifMatchUpdatedAt) {
    headers["If-Match"] = `"${input.ifMatchUpdatedAt}"`;
  }

  const saved = await apiFetchDataParsed(
    layoutRouteTable.update.path.replace(":id", encodeURIComponent(input.id)),
    layoutDtoSchema,
    { method: "PUT", headers, body: JSON.stringify(body) },
  );
  return layoutRowFromDto(saved);
}

export async function publishLayout(id: string): Promise<void> {
  await apiFetchVoid(layoutRouteTable.publish.path.replace(":id", encodeURIComponent(id)), {
    method: "PUT",
  });
}
