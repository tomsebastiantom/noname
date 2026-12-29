import {
  type LayoutDto,
  type LayoutListPageDto,
  type LayoutListQuery,
  layoutDtoSchema,
  layoutRouteTable,
} from "@noname/contracts";
import { layoutDocumentLabels } from "@noname/layout-defaults";
import { apiFetchDataParsed } from "../lib/api";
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
  const raw = match?.[1]?.trim() ?? "";
  if (!raw) return "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export const DEFAULT_LAYOUT_SEGMENT = "default";
const TEMPLATE_NAME_PATTERN = /^[a-z0-9_-]+$/;

/** Trim and lowercase a typed template name; spaces become dashes so "Home page" becomes "home-page". */
export function normalizeLayoutTemplateName(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "-");
}

/** The server accepts lowercase letters, numbers, dashes and underscores as a template name. */
export function isValidLayoutTemplateName(raw: string): boolean {
  return TEMPLATE_NAME_PATTERN.test(raw);
}

/** An empty segment means the normal (`default`) layout. */
export function normalizeLayoutSegment(raw: string | null | undefined): string {
  return raw?.trim() || DEFAULT_LAYOUT_SEGMENT;
}

/** The editor URL for one template/segment; the default segment omits the query parameter. */
export function layoutEditorPath(
  templateName: string,
  segment: string = DEFAULT_LAYOUT_SEGMENT,
): string {
  const base = `/admin/layout/${encodeURIComponent(templateName)}`;
  const normalized = normalizeLayoutSegment(segment);
  return normalized === DEFAULT_LAYOUT_SEGMENT
    ? base
    : `${base}?segment=${encodeURIComponent(normalized)}`;
}

/** The segment carried by an editor URL, falling back to the layout prop/default segment. */
export function layoutSegmentFromSearch(search: string, fallback?: string | null): string {
  const fromUrl = new URLSearchParams(search).get("segment");
  return normalizeLayoutSegment(fromUrl || fallback);
}

/**
 * A valid, empty starting layout. It is a catalogue `StackBase` with no children: the renderer has
 * a root to mount while the operator authors the real spec in the editor.
 */
export function createBlankLayoutSpec(): Record<string, unknown> {
  return {
    root: "main",
    elements: {
      main: {
        type: "StackBase",
        props: { direction: "column", gap: 24, align: "stretch" },
        children: [],
      },
    },
  };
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
 * One cursor page of layout selector options, preserving the server `nextCursor`. Callers page it
 * through `CursorPager`/`useCursorPager`; there is no client-side walk over every cursor. One row
 * per template name within the page (a draft wins over a published row).
 */
export async function listLayoutSummariesPage(
  query: LayoutListQueryInput = {},
  options: { signal?: AbortSignal } = {},
): Promise<{ items: LayoutSummary[]; nextCursor: string | null }> {
  const page = await listLayoutsPage(query, options);
  const rows = page.items;
  const byKey = new Map<string, LayoutDto>();
  for (const row of rows) {
    const existing = byKey.get(row.key);
    if (!existing || (row.status === "draft" && existing.status !== "draft")) {
      byKey.set(row.key, row);
    }
  }
  return {
    items: [...byKey.values()]
      .map(layoutSummaryFromDto)
      .sort((a, b) => a.templateName.localeCompare(b.templateName)),
    nextCursor: page.nextCursor,
  };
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

export async function publishLayout(id: string): Promise<LayoutRow> {
  const published = await apiFetchDataParsed(
    layoutRouteTable.publish.path.replace(":id", encodeURIComponent(id)),
    layoutDtoSchema,
    { method: "PUT" },
  );
  return layoutRowFromDto(published);
}

export async function archiveLayout(id: string): Promise<LayoutRow> {
  const archived = await apiFetchDataParsed(
    layoutRouteTable.archive.path.replace(":id", encodeURIComponent(id)),
    layoutDtoSchema,
    { method: "PUT" },
  );
  return layoutRowFromDto(archived);
}

/** Create a draft layout row and return it for the editor. */
export async function createLayoutDraft(input: {
  templateName: string;
  segment?: string | null;
  spec?: Record<string, unknown>;
}): Promise<LayoutRow> {
  const body = {
    templateName: normalizeLayoutTemplateName(input.templateName),
    segment: normalizeLayoutSegment(input.segment),
    spec: input.spec ?? createBlankLayoutSpec(),
  };
  const saved = await apiFetchDataParsed(layoutRouteTable.create.path, layoutDtoSchema, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...clientOpHeaders(),
    },
    body: JSON.stringify(body),
  });
  return layoutRowFromDto(saved);
}
