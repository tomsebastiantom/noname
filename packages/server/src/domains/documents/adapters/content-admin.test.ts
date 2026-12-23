import fs from "node:fs";
import path from "node:path";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import type {
  ContentAdminCursorPosition,
  ContentAdminEntryFilters,
} from "../../../kernel/documents/ports";
import { contentAdminProjectionText } from "../shared/content-admin-projection";
import { createPostgresContentAdminSearchStore } from "./content-admin";

const ID = "4f1a698b-da6a-4cc4-84eb-024fe80148b9";
const FOLDER = "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9";

function filter(overrides: Partial<ContentAdminEntryFilters> = {}): ContentAdminEntryFilters {
  return {
    q: null,
    types: [],
    status: null,
    folderId: null,
    locale: null,
    sort: "updatedAt",
    direction: "desc",
    ...overrides,
  };
}

const dialect = new PgDialect();

/** Capture the Drizzle `where`/`orderBy`/`limit` chain without a live database. */
async function capture(
  filters: ContentAdminEntryFilters,
  page: { limit: number; position: ContentAdminCursorPosition | null } = {
    limit: 50,
    position: null,
  },
) {
  let whereClause: unknown;
  let joinClause: unknown;
  let orders: unknown[] = [];
  let limitValue: unknown;
  const db = {
    select: () => ({
      from: () => ({
        innerJoin: (_table: unknown, condition: unknown) => {
          joinClause = condition;
          return {
            where: (clause: unknown) => {
              whereClause = clause;
              return {
                orderBy: (...clauses: unknown[]) => {
                  orders = clauses;
                  return {
                    limit: (value: number) => {
                      limitValue = value;
                      return Promise.resolve([]);
                    },
                  };
                },
              };
            },
          };
        },
      }),
    }),
  };
  const store = createPostgresContentAdminSearchStore(db as never);
  await store.listEntries("org-1", filters, page);
  return {
    where: dialect.sqlToQuery(whereClause as never),
    join: dialect.sqlToQuery(joinClause as never),
    order: orders.map((clause) => dialect.sqlToQuery(clause as never).sql).join(", "),
    limit: limitValue,
  };
}

describe("the admin content entries Postgres query", () => {
  it("queries only the projection joined to schema-defined tenant content types", async () => {
    const query = await capture(filter());
    expect(query.where.sql).toContain('"content_admin_entries"."org_id" =');
    // Platform names are refused even if a corrupt document_types row existed; the inner join to
    // document_types is what excludes legacy routing/layout rows from real Entries results.
    expect(query.where.sql).toContain('"content_admin_entries"."type" not in');
    for (const platform of ["route", "layout", "tenant_settings", "page_tree"]) {
      expect(query.where.params).toContain(platform);
    }
    // Platform-seeded schema content types belong in Entries: only non-schema platform kinds are excluded.
    expect(query.where.params).not.toContain("auth_provider");
    expect(query.where.params).not.toContain("notification_email");
    expect(query.join.sql).toContain("document_types");
    expect(query.join.sql).toContain('"document_types"."name" = "content_admin_entries"."type"');
    expect(query.order).toContain('"updated_at" desc');
    expect(query.order).toContain('"document_id" desc');
    expect(query.limit).toBe(51);
  });

  it("applies type/status/folder/search in SQL, including recursive folder descendants", async () => {
    const query = await capture(
      filter({
        q: "50%_off shoes",
        types: ["page", "product"],
        status: "published",
        folderId: FOLDER,
      }),
    );
    expect(query.where.sql).toContain('"content_admin_entries"."type" in');
    expect(query.where.sql).toContain('"content_admin_entries"."status" =');
    expect(query.where.sql).toContain("WITH RECURSIVE content_admin_folder_tree");
    expect(query.where.sql).toContain("child.parent_id = tree.id");
    expect(query.where.sql).toContain("websearch_to_tsquery('simple'");
    expect(query.where.sql).toContain(" ILIKE ");
    expect(query.where.params).toEqual(
      expect.arrayContaining([
        "org-1",
        "page",
        "product",
        "published",
        FOLDER,
        "%50\\%\\_off shoes%",
        "50%_off shoes",
      ]),
    );
  });

  it("filters entries to a published locale slice", async () => {
    const query = await capture(filter({ locale: "fr-CA" }));

    expect(query.where.sql).toContain('"document_publications"');
    expect(query.where.sql).toContain('"scope" =');
    expect(query.where.params).toEqual(expect.arrayContaining(["org-1", "fr-CA"]));
  });

  it("mirrors DESC/ASC keyset comparisons over microsecond timestamps and the id tie-breaker", async () => {
    const micros = "9000000000000000123";
    const desc = await capture(filter({ sort: "updatedAt", direction: "desc" }), {
      limit: 10,
      position: [micros, ID],
    });
    expect(desc.where.sql).toContain("interval '1 microsecond'");
    expect(desc.where.sql).toContain(
      '("content_admin_entries"."updated_at", "content_admin_entries"."document_id") <',
    );
    expect(desc.where.params).toEqual(expect.arrayContaining([micros, ID]));
    expect(desc.limit).toBe(11);

    const asc = await capture(filter({ sort: "createdAt", direction: "asc" }), {
      limit: 10,
      position: [micros, ID],
    });
    expect(asc.where.sql).toContain(
      '("content_admin_entries"."created_at", "content_admin_entries"."document_id") >',
    );
    expect(asc.order).toContain('"created_at" asc');
    expect(asc.order).toContain('"document_id" asc');

    const byType = await capture(filter({ sort: "type", direction: "asc" }), {
      limit: 10,
      position: ["page", ID],
    });
    expect(byType.where.sql).toContain(
      '("content_admin_entries"."type", "content_admin_entries"."document_id") >',
    );
    expect(byType.order).toContain('"type" asc');
    expect(byType.order).toContain('"document_id" asc');

    const byLabel = await capture(filter({ sort: "label", direction: "asc" }), {
      limit: 10,
      position: ["Blue sneakers", ID],
    });
    expect(byLabel.where.sql).toContain(
      '("content_admin_entries"."label", "content_admin_entries"."document_id") >',
    );
    expect(byLabel.where.params).toEqual(expect.arrayContaining(["Blue sneakers", ID]));
    expect(byLabel.order).toContain('"label" asc');
    expect(byLabel.order).toContain('"document_id" asc');
  });

  it("orders relevance by ts_rank_cd and uses the same rank in its keyset comparison", async () => {
    const query = await capture(filter({ q: "shoes", sort: "relevance", direction: "desc" }), {
      limit: 25,
      position: [0.25, ID],
    });
    expect(query.where.sql).toContain("ts_rank_cd");
    expect(query.where.sql).toContain("websearch_to_tsquery('simple'");
    expect(query.where.sql).toContain('"document_id") < (');
    expect(query.order).toContain("ts_rank_cd");
    expect(query.order).toContain("desc");
    expect(query.limit).toBe(26);
  });

  it("keeps the index-bearing migration with its GIN, trigram, B-tree and FK invariants", () => {
    const migration = fs.readFileSync(
      path.join(process.cwd(), "packages/server/drizzle/0009_content_admin_search_index.sql"),
      "utf8",
    );
    expect(migration).toContain('CREATE TABLE "content_admin_entries"');
    expect(migration).toContain("GENERATED ALWAYS AS (to_tsvector('simple', search_text)) STORED");
    expect(migration).toContain('ON "content_admin_entries" USING gin ("search_vector")');
    expect(migration).toContain('USING gin ("label" gin_trgm_ops)');
    expect(migration).toContain('REFERENCES "public"."documents"("id") ON DELETE cascade');
    for (const index of [
      "content_admin_entries_org_updated_idx",
      "content_admin_entries_org_type_updated_idx",
      "content_admin_entries_org_status_updated_idx",
      "content_admin_entries_org_collection_updated_idx",
      "content_admin_entries_org_created_idx",
      "content_admin_entries_org_type_created_idx",
      "content_admin_entries_org_status_created_idx",
      "content_admin_entries_org_collection_created_idx",
      "content_admin_entries_org_type_sort_idx",
    ]) {
      expect(migration).toContain(index);
    }
    const labelMigration = fs.readFileSync(
      path.join(process.cwd(), "packages/server/drizzle/0014_content_admin_label_sort_indexes.sql"),
      "utf8",
    );
    for (const index of [
      "content_admin_entries_org_label_idx",
      "content_admin_entries_org_type_label_idx",
      "content_admin_entries_org_status_label_idx",
    ]) {
      expect(labelMigration).toContain(index);
    }
  });
});

describe("the schema-derived admin projection text", () => {
  const schema = {
    fields: [
      {
        key: "title",
        type: "text" as const,
        required: true,
        isLocalizable: true,
        label: "Title",
      },
      {
        key: "summary",
        type: "longText" as const,
        required: false,
        isLocalizable: true,
        label: "Summary",
      },
      {
        key: "price",
        type: "number" as const,
        required: false,
        isLocalizable: false,
        label: "Price",
      },
    ],
  };

  it("uses the existing label/schema helper and searches every editable draft locale", () => {
    const text = contentAdminProjectionText(
      schema,
      {
        title: { "en-US": "Blue sneakers", "fr-CA": "Baskets bleues" },
        summary: { "en-US": "Soft sole", "fr-CA": "Semelle douce" },
        price: 99,
      },
      ID,
      "en-US",
      "en-US",
    );
    expect(text.label).toBe("Blue sneakers");
    for (const value of ["Blue sneakers", "Baskets bleues", "Soft sole", "Semelle douce"]) {
      expect(text.searchText).toContain(value);
    }
    // Numbers are not schema-searchable fields, so they never enter the text.
    expect(text.searchText).not.toContain("99");
  });

  it("falls back to the entry key when the title field is empty", () => {
    const text = contentAdminProjectionText(
      schema,
      { title: { "en-US": "   " } },
      ID,
      "en-US",
      "en-US",
    );
    expect(text.label).toBe(ID);
    expect(text.searchText).toContain(ID);
  });
});
