import { layoutEntry } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import type { CreateLayoutInput, LayoutDTO } from "../../../kernel/documents/ports";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { documentRow, ORG } from "../test-helpers";
import { canonicalHash, ensureLayoutDefaults } from "./layout-defaults";

const testCodec = createCursorCodec({ keys: [{ version: "k1", secret: "a".repeat(64) }] });

function fakeLayouts(initial: LayoutDTO[] = []) {
  const rows = [...initial];
  return {
    rows,
    codec: () => testCodec,
    async list(_orgId: string, _filters: unknown, page: { limit: number }) {
      return { items: rows.slice(0, page.limit), nextCursor: null };
    },
    async create(_orgId: string, input: CreateLayoutInput) {
      const row = {
        ...documentRow(`layout-${rows.length + 1}`, "layout"),
        key: input.templateName,
        segment: input.segment ?? "default",
        status: "draft" as const,
        data: {
          spec: input.spec,
          ...(input.renderAs ? { renderAs: input.renderAs } : {}),
          ...(input.shellRef ? { shellRef: input.shellRef } : {}),
        },
        meta: input.meta ?? {},
      } as LayoutDTO;
      rows.push(row);
      return row;
    },
    async publish(_orgId: string, id: string) {
      const row = rows.find((candidate) => candidate.id === id);
      if (row) row.status = "published";
      return row as LayoutDTO;
    },
  };
}

describe("ensureLayoutDefaults", () => {
  it("materializes home only and records seed provenance", async () => {
    const layouts = fakeLayouts();
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.created).toEqual(["home"]);
    expect(report.missing).toEqual([]);
    expect(layouts.rows.map((row) => row.key)).toEqual(["home"]);
    const home = layouts.rows[0];
    if (!home) throw new Error("expected home to be created");
    expect(home.status).toBe("published");
    const seed = home.meta.seed as { catalogueVersion: number; hash: string };
    expect(seed.catalogueVersion).toBe(2);
    expect(seed.hash).toBe(canonicalHash(home.data.spec));
  });

  it("is idempotent for an already-published home", async () => {
    const existing = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "published" as const,
      data: { spec: { root: "main", elements: {} } },
    };
    const layouts = fakeLayouts([existing]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.present).toEqual(["home"]);
    expect(report.created).toEqual([]);
    expect(layouts.rows).toHaveLength(1);
  });

  it("reports a published row seeded from an older catalogue spec as outdated", async () => {
    const stale = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "published" as const,
      data: { spec: { root: "main", elements: { old: { type: "Hero" } } } },
      meta: { seed: { catalogueVersion: 1, hash: "stale-hash" } },
    };
    const layouts = fakeLayouts([stale]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.outdated).toEqual(["home"]);
    expect(report.present).toEqual([]);
    expect(report.created).toEqual([]);
  });

  it("reports a published row whose provenance matches the catalogue as present", async () => {
    const entry = layoutEntry("home");
    if (!entry) throw new Error("home entry missing");
    const fresh = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "published" as const,
      data: { spec: entry.spec },
      meta: { seed: { catalogueVersion: 1, hash: canonicalHash(entry.spec) } },
    };
    const layouts = fakeLayouts([fresh]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.present).toEqual(["home"]);
    expect(report.outdated).toEqual([]);
  });
  it("reports a draft without seed provenance as a conflict", async () => {
    const draft = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "draft" as const,
      data: { spec: { root: "draft", elements: {} } },
    };
    const layouts = fakeLayouts([draft]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.conflicts).toEqual([{ key: "home", status: "draft" }]);
    expect(layouts.rows[0]?.status).toBe("draft");
  });

  it("resumes a draft created by a previous materialization", async () => {
    const homeSpec = layoutEntry("home")?.spec ?? {};
    const seed = {
      catalogueVersion: 1,
      hash: canonicalHash(homeSpec),
    };
    const draft = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "draft" as const,
      data: { spec: homeSpec },
      meta: { seed },
    };
    const layouts = fakeLayouts([draft]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.created).toEqual(["home"]);
    expect(layouts.rows[0]?.status).toBe("published");
  });

  it("reports leftover org rows for build-owned layouts (so an operator can remove them)", async () => {
    const product = {
      ...documentRow("layout-1", "layout"),
      key: "admin_shell",
      status: "published" as const,
      data: { spec: { root: "shell", elements: {} } },
    };
    const layouts = fakeLayouts([product]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.productDocs).toEqual(["admin_shell"]);
  });

  it("does not report an archived leftover again (archiving is the cleanup path)", async () => {
    const archived = {
      ...documentRow("layout-1", "layout"),
      key: "admin_shell",
      status: "archived" as const,
      data: { spec: { root: "shell", elements: {} } },
    };
    const layouts = fakeLayouts([archived]);
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant");

    expect(report.productDocs).toEqual([]);
  });

  it("writes nothing in dry-run", async () => {
    const layouts = fakeLayouts();
    const report = await ensureLayoutDefaults(layouts, ORG, "tenant", { dryRun: true });

    expect(report.created).toEqual(["home"]);
    expect(layouts.rows).toHaveLength(0);
  });
});
