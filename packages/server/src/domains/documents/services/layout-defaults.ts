import { createHash } from "node:crypto";
import {
  LAYOUT_CATALOGUE_VERSION,
  type LayoutSurface,
  orgMayOwnLayout,
  tenantEntriesForSurface,
} from "@noname/layout-defaults";
import type { CreateLayoutInput, LayoutDTO } from "../../../kernel/documents/ports";

export interface LayoutDefaultsReport {
  created: string[];
  /** Published and matching the catalogue. */
  present: string[];
  /** Published but seeded from an older catalogue spec: the operator decides whether to re-seed. */
  outdated: string[];
  conflicts: { key: string; status: "draft" | "archived" }[];
  missing: string[];
  /** Org rows for build-owned keys. Reads ignore them and writes refuse them; listed so a legacy row can be removed. */
  productDocs: string[];
}

export type LayoutDefaultsStore = {
  list(orgId: string): Promise<LayoutDTO[]>;
  create(orgId: string, input: CreateLayoutInput): Promise<LayoutDTO>;
  publish(orgId: string, id: string): Promise<LayoutDTO>;
};

/**
 * Materialize every tenant-owned catalogue key for an org.
 *
 * Build-owned keys (`!orgMayOwnLayout`) are never written, and the layouts service refuses create/update/publish for
 * them — an existing row for one is a legacy leftover: reads ignore it, and it is reported here (`productDocs`) so an
 * operator can archive or delete it, never deleted by this function.
 */
export async function ensureLayoutDefaults(
  layouts: LayoutDefaultsStore,
  orgId: string,
  surface: LayoutSurface,
  options: { dryRun?: boolean } = {},
): Promise<LayoutDefaultsReport> {
  const required = tenantEntriesForSurface(surface);
  const rows = await layouts.list(orgId);
  const index = new Map(rows.map((row) => [`${row.key}\u0000${row.segment}`, row]));

  const report: LayoutDefaultsReport = {
    created: [],
    present: [],
    outdated: [],
    conflicts: [],
    missing: [],
    // Archived rows are already dealt with; anything else here is a legacy leftover an operator can still archive.
    productDocs: rows
      .filter((row) => row.status !== "archived" && !orgMayOwnLayout(row.key))
      .map((row) => row.key),
  };

  for (const entry of required) {
    const row = index.get(`${entry.key}\u0000default`);

    if (!row) {
      if (options.dryRun) {
        report.created.push(entry.key);
        continue;
      }
      const created = await layouts.create(orgId, {
        templateName: entry.key,
        segment: "default",
        spec: entry.spec,
        renderAs: entry.renderAs,
        shellRef: entry.shellRef ?? null,
        meta: {
          seed: {
            catalogueVersion: LAYOUT_CATALOGUE_VERSION,
            hash: canonicalHash(entry.spec),
          },
        },
      });
      await layouts.publish(orgId, created.id);
      report.created.push(entry.key);
      continue;
    }

    if (row.status === "published") {
      // A published row is never overwritten here — but a stale seed hash is drift the operator should
      // see, not something "present" quietly hides. A row with no provenance cannot be compared and is
      // reported present (legacy rows; the draft path already treats missing provenance as a conflict).
      const storedHash = seedHash(row);
      if (storedHash && storedHash !== canonicalHash(entry.spec)) report.outdated.push(entry.key);
      else report.present.push(entry.key);
      continue;
    }

    if (row.status === "draft" && seedHash(row) === canonicalHash(entry.spec)) {
      if (!options.dryRun) await layouts.publish(orgId, row.id);
      report.created.push(entry.key);
      continue;
    }

    report.conflicts.push({
      key: entry.key,
      status: row.status === "archived" ? "archived" : "draft",
    });
  }

  if (!options.dryRun) {
    const after = await layouts.list(orgId);
    const published = new Set(
      after
        .filter((row) => row.status === "published")
        .map((row) => `${row.key}\u0000${row.segment}`),
    );
    report.missing = required
      .filter((entry) => !published.has(`${entry.key}\u0000default`))
      .map((entry) => entry.key);
  }

  return report;
}

function seedHash(row: LayoutDTO): string | null {
  const seed = row.meta?.seed;
  if (!seed || typeof seed !== "object" || Array.isArray(seed)) return null;
  const hash = (seed as Record<string, unknown>).hash;
  return typeof hash === "string" ? hash : null;
}

/** SHA-256 over canonical JSON (sorted object keys) — `jsonb` does not preserve key order. */
export function canonicalHash(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function canonicalJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(String(value));
}
