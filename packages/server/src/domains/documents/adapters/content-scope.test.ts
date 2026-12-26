import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { createContentTeamScope } from "./content-scope";

interface Captured {
  selected?: unknown;
  where?: unknown;
  orderBy?: unknown[];
  limit?: number;
}

/** A select-only DB double that records the clause and limit the adapter would send. */
function captureDb(rows: unknown[]) {
  const captures: Captured[] = [];
  const db = {
    select(selected?: unknown) {
      const capture: Captured = { selected, orderBy: [] };
      captures.push(capture);
      return {
        from() {
          return {
            where(condition: unknown) {
              capture.where = condition;
              return {
                orderBy(...order: unknown[]) {
                  capture.orderBy = order;
                  return {
                    limit(limit: number) {
                      capture.limit = limit;
                      return Promise.resolve(rows);
                    },
                  };
                },
              };
            },
          };
        },
      };
    },
  };
  return { port: createContentTeamScope(db as never), captures };
}

const dialect = new PgDialect();

describe("content-scope keyset catalog", () => {
  it("pages teams by slug with a candidate filter, C collation and limit+1", async () => {
    const { port, captures } = captureDb([{ slug: "éclair", label: "Éclair" }]);

    const rows = await port.listTeamsPage("org-1", {
      limit: 25,
      afterSlug: "alpha",
      slugs: ["éclair", "z"],
    });

    expect(rows).toEqual([{ slug: "éclair", label: "Éclair" }]);
    const capture = captures[0];
    if (!capture) throw new Error("adapter built no team query");
    expect(capture.limit).toBe(26);
    expect(Object.keys(capture.selected as Record<string, unknown>).sort()).toEqual([
      "label",
      "slug",
    ]);

    const where = dialect.sqlToQuery(capture.where as never);
    expect(where.sql).toContain('"content_teams"."org_id" = $1');
    expect(where.sql).toContain('"content_teams"."slug" in');
    expect(where.sql).toContain('"content_teams"."slug" COLLATE "C" >');
    expect(where.params).toContain("org-1");
    expect(where.params).toContain("éclair");
    expect(where.params).toContain("z");
    expect(where.params).toContain("alpha");

    const order = dialect.sqlToQuery(capture.orderBy?.[0] as never);
    expect(order.sql).toContain('"content_teams"."slug" COLLATE "C"');
  });

  it("does not query when the candidate team set is empty", async () => {
    const { port, captures } = captureDb([]);
    await expect(
      port.listTeamsPage("org-1", { limit: 10, afterSlug: null, slugs: [] }),
    ).resolves.toEqual([]);
    expect(captures).toHaveLength(0);
  });

  it("pages collections by (slug,id) with SQL search, candidate filter, C collation and limit+1", async () => {
    const { port, captures } = captureDb([
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "marketing",
        label: "Marketing",
        parentId: null,
      },
    ]);

    const rows = await port.listCollectionsPage("org-1", {
      limit: 25,
      afterSlug: "alpha",
      afterId: "22222222-2222-4222-8222-222222222222",
      q: "mark",
      slugs: ["alpha", "marketing"],
    });

    expect(rows).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "marketing",
        label: "Marketing",
        parentId: null,
      },
    ]);
    const capture = captures[0];
    if (!capture) throw new Error("adapter built no collection query");
    expect(capture.limit).toBe(26);
    expect(Object.keys(capture.selected as Record<string, unknown>).sort()).toEqual([
      "id",
      "label",
      "parentId",
      "slug",
    ]);

    const where = dialect.sqlToQuery(capture.where as never);
    expect(where.sql).toContain('"content_collections"."org_id" = $1');
    expect(where.sql).toContain('"content_collections"."slug" in');
    expect(where.sql).toContain("strpos(lower(");
    expect(where.sql).toContain('COLLATE "und-x-icu"');
    expect(where.sql).toContain('COLLATE "C"');
    expect(where.sql).toContain("::uuid");
    expect(where.params).toContain("org-1");
    expect(where.params).toContain("mark");
    expect(where.params).toContain("alpha");
    expect(where.params).toContain("22222222-2222-4222-8222-222222222222");

    const order = capture.orderBy ?? [];
    expect(dialect.sqlToQuery(order[0] as never).sql).toContain(
      '"content_collections"."slug" COLLATE "C"',
    );
    expect((order[1] as { name?: string }).name).toBe("id");
  });

  it("uses a slug-only bound for the summary cursor (no collection id in its position)", async () => {
    const { port, captures } = captureDb([]);
    await port.listCollectionsPage("org-1", {
      limit: 5,
      afterSlug: "alpha",
      afterId: null,
      slugs: ["beta"],
    });
    const capture = captures[0];
    if (!capture) throw new Error("adapter built no collection query");
    const where = dialect.sqlToQuery(capture.where as never);
    expect(where.sql).toContain('"content_collections"."slug" COLLATE "C" >');
    expect(where.sql).not.toContain("::uuid");
    expect(where.params.filter((value) => value === "alpha")).toHaveLength(1);
  });

  it("does not query when the candidate collection set is empty", async () => {
    const { port, captures } = captureDb([]);
    await expect(
      port.listCollectionsPage("org-1", { limit: 10, afterSlug: null, slugs: [] }),
    ).resolves.toEqual([]);
    expect(captures).toHaveLength(0);
  });
});
