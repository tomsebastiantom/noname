import { drizzle } from "drizzle-orm/pg-proxy";
import { describe, expect, it } from "vitest";
import { createPostgresDocumentStorage } from "./postgres";

function offlineAdapter() {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const db = drizzle(async (sql, params) => {
    queries.push({ sql, params });
    return { rows: [] };
  });
  return { storage: createPostgresDocumentStorage(db as never), queries };
}

describe("document history and mention searches keep LIKE text literal", () => {
  it("escapes the changedField path prefix and declares ESCAPE on both LIKE branches", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.listDocumentOps({
      orgId: "org-1",
      documentId: "doc-1",
      changedField: "product_name%",
    });

    const query = queries[0];
    if (!query) throw new Error("document op read built no SQL");
    expect(query.sql.split("ESCAPE '\\'").length - 1).toBe(2);
    expect(query.params).toContain("/product\\_name\\%/%");
    expect(query.params).toContain("/product\\_name\\%[%");
  });

  it("escapes the inbound-reference needle and declares ESCAPE", async () => {
    const { storage, queries } = offlineAdapter();

    await storage.findDocumentsWithDataMentioning("org-1", "doc%_\\id", {
      limit: 10,
      fromId: null,
    });

    const query = queries[0];
    if (!query) throw new Error("document mention read built no SQL");
    expect(query.sql).toContain("ESCAPE '\\'");
    expect(query.params).toContain("%doc\\%\\_\\\\id%");
  });
});
