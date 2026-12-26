import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { StorageError } from "../../../kernel/errors/domain-error";
import { createPostgresDocumentStorage } from "./postgres";

interface Captured {
  selected?: unknown;
  where?: unknown;
  orderBy?: unknown[];
  limit?: number;
}

/** A select-only DB double that records the clause, projection and limit the row store would send. */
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
  return { storage: createPostgresDocumentStorage(db as never), captures };
}

const dialect = new PgDialect();

describe("documents.findDocumentsPage — capped candidate keyset", () => {
  it("reads live rows of the org by candidate id, after (key,id), in C order, limit+1, narrow columns", async () => {
    const { storage, captures } = captureDb([
      {
        id: "11111111-1111-4111-8111-111111111111",
        key: "welcome",
        title: "Welcome",
      },
    ]);

    const rows = await storage.findDocumentsPage(
      "org-1",
      ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"],
      {
        limit: 25,
        afterKey: "guide",
        afterId: "33333333-3333-4333-8333-333333333333",
      },
    );

    expect(rows).toEqual([
      {
        id: "11111111-1111-4111-8111-111111111111",
        key: "welcome",
        title: "Welcome",
      },
    ]);
    const capture = captures[0];
    if (!capture) throw new Error("adapter built no document page query");
    expect(capture.limit).toBe(26);
    expect(Object.keys(capture.selected as Record<string, unknown>).sort()).toEqual([
      "id",
      "key",
      "title",
    ]);
    expect(
      dialect.sqlToQuery((capture.selected as { title: unknown }).title as never).sql,
    ).toContain("jsonb_typeof");
    expect(
      dialect.sqlToQuery((capture.selected as { title: unknown }).title as never).sql,
    ).toContain("->>'title'");

    const where = dialect.sqlToQuery(capture.where as never);
    expect(where.sql).toContain('"documents"."org_id" = $1');
    expect(where.sql).toContain('"documents"."environment" = $2');
    expect(where.sql).toContain('"documents"."id" in');
    expect(where.sql).toContain('"documents"."key" COLLATE "C"');
    expect(where.sql).toContain("::uuid");
    expect(where.params).toContain("org-1");
    expect(where.params).toContain("live");
    expect(where.params).toContain("guide");
    expect(where.params).toContain("33333333-3333-4333-8333-333333333333");

    const order = capture.orderBy ?? [];
    expect(dialect.sqlToQuery(order[0] as never).sql).toContain('"documents"."key" COLLATE "C"');
    expect((order[1] as { name?: string }).name).toBe("id");
  });

  it("starts at the first candidate when the cursor is null and returns a title only when it is a string", async () => {
    const { storage, captures } = captureDb([
      { id: "d1", key: "k1", title: { en: "Localized" } },
      { id: "d2", key: "k2", title: "Plain" },
    ]);
    const rows = await storage.findDocumentsPage("org-1", ["d1", "d2"], {
      limit: 2,
      afterKey: null,
      afterId: null,
    });
    expect(rows).toEqual([
      { id: "d1", key: "k1", title: null },
      { id: "d2", key: "k2", title: "Plain" },
    ]);
    expect(captures[0]?.limit).toBe(3);
    expect(dialect.sqlToQuery(captures[0]?.where as never).sql).not.toContain("COLLATE");
  });

  it("returns nothing without a query for an empty candidate batch", async () => {
    const { storage, captures } = captureDb([]);
    await expect(
      storage.findDocumentsPage("org-1", [], { limit: 10, afterKey: null, afterId: null }),
    ).resolves.toEqual([]);
    expect(captures).toHaveLength(0);
  });

  it("refuses a half cursor instead of silently restarting the page", async () => {
    const { storage } = captureDb([]);
    await expect(
      storage.findDocumentsPage("org-1", ["d1"], {
        limit: 10,
        afterKey: "welcome",
        afterId: null,
      }),
    ).rejects.toBeInstanceOf(StorageError);
  });
});
