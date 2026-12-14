import {
  type LayoutDto,
  layoutDtoSchema,
  layoutRouteTable,
  layoutsDtoSchema,
} from "@noname/contracts";
import { layoutDocumentLabels } from "@noname/layout-defaults";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { clientOpHeaders } from "../lib/client-op";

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

export async function listLayouts(segment = "default"): Promise<LayoutSummary[]> {
  const rows = (
    await apiFetchDataParsed(
      `${layoutRouteTable.list.path}?segment=${encodeURIComponent(segment)}`,
      layoutsDtoSchema,
    )
  ).map(layoutRowFromDto);

  const byKey = new Map<string, LayoutRow>();
  for (const row of rows) {
    const existing = byKey.get(row.key);
    if (!existing) {
      byKey.set(row.key, row);
      continue;
    }
    if (row.status === "draft" && existing.status !== "draft") {
      byKey.set(row.key, row);
    }
  }

  return [...byKey.values()]
    .map((row) => ({
      templateName: row.key,
      segment: row.segment,
      status: row.status,
      id: row.id,
      hasContentRef: Boolean(row.data.contentRef),
    }))
    .sort((a, b) => a.templateName.localeCompare(b.templateName));
}

export async function getLayoutForTemplate(
  templateName: string,
  segment = "default",
): Promise<LayoutRow | null> {
  const rows = (
    await apiFetchDataParsed(
      `${layoutRouteTable.list.path}?segment=${encodeURIComponent(segment)}&templateName=${encodeURIComponent(templateName)}`,
      layoutsDtoSchema,
    )
  ).map(layoutRowFromDto);
  const draft = rows.find((r) => r.status === "draft");
  const published = rows.find((r) => r.status === "published");
  return draft ?? published ?? rows[0] ?? null;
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
