import { describe, expect, it } from "vitest";
import { refreshContentAdminProjection } from "./content-admin";

const ID = "4f1a698b-da6a-4cc4-84eb-024fe80148b9";

function documentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: ID,
    orgId: "org-1",
    type: "product",
    key: "legacy-key",
    environment: "live",
    status: "draft",
    data: { title: { "en-US": "Blue sneakers", "fr-CA": "Baskets bleues" } },
    collectionId: "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9",
    created_at: new Date("2026-12-15T10:00:00.000Z"),
    updated_at: new Date("2026-12-16T11:00:00.000Z"),
    ...overrides,
  };
}

function fakeDb(options: {
  document?: Record<string, unknown> | null;
  schema?: Record<string, unknown> | null;
  defaultLocale?: string;
}) {
  const inserts: Array<Record<string, unknown>> = [];
  const deletes: unknown[] = [];
  const db = {
    select: (fields?: Record<string, unknown>) => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            if (fields && "schema" in fields) {
              return options.schema ? [{ schema: options.schema }] : [];
            }
            if (fields && "data" in fields) {
              return [{ data: { defaultLocale: options.defaultLocale ?? "en-US" } }];
            }
            return options.document ? [options.document] : [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (value: Record<string, unknown>) => ({
        onConflictDoUpdate: async () => {
          inserts.push(value);
        },
      }),
    }),
    delete: () => ({
      where: async (clause: unknown) => {
        deletes.push(clause);
      },
    }),
  };
  return { db: db as never, inserts, deletes };
}

const productSchema = {
  fields: [
    {
      key: "title",
      type: "text",
      required: false,
      isLocalizable: true,
      label: "Title",
    },
  ],
};

describe("content admin projection maintenance", () => {
  it("upserts a live schema-defined content entry with schema-derived label and draft search text", async () => {
    const { db, inserts, deletes } = fakeDb({
      document: documentRow(),
      schema: productSchema,
      defaultLocale: "fr-CA",
    });
    await refreshContentAdminProjection(db, "org-1", ID);
    expect(deletes).toHaveLength(0);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({
      documentId: ID,
      orgId: "org-1",
      type: "product",
      status: "draft",
      collectionId: "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9",
      label: "Baskets bleues",
      // All editable draft locales are searchable, not a published slice.
      searchText: expect.stringContaining("Blue sneakers"),
    });
    expect(inserts[0]?.searchText).toEqual(expect.stringContaining("Baskets bleues"));
  });

  it("drops the projection for a platform/routing document with no tenant schema", async () => {
    const { db, inserts, deletes } = fakeDb({
      document: documentRow({ type: "route" }),
      schema: null,
    });
    await refreshContentAdminProjection(db, "org-1", ID);
    expect(inserts).toHaveLength(0);
    expect(deletes).toHaveLength(1);
  });

  it("refuses to project a reserved platform name even if a corrupt schema row exists", async () => {
    const { db, inserts, deletes } = fakeDb({
      document: documentRow({ type: "layout" }),
      schema: productSchema,
    });
    await refreshContentAdminProjection(db, "org-1", ID);
    expect(inserts).toHaveLength(0);
    expect(deletes).toHaveLength(1);
  });

  it("projects the platform-seeded schema content types auth_provider and notification_email", async () => {
    for (const type of ["auth_provider", "notification_email"]) {
      const { db, inserts, deletes } = fakeDb({
        document: documentRow({
          type,
          data: { title: { "en-US": `A ${type} entry` }, name: "Provider" },
        }),
        schema: {
          fields: [
            { key: "title", type: "text", required: false, isLocalizable: true, label: "Title" },
            { key: "name", type: "text", required: false, isLocalizable: false, label: "Name" },
          ],
        },
      });
      await refreshContentAdminProjection(db, "org-1", ID);
      expect(deletes).toHaveLength(0);
      expect(inserts).toHaveLength(1);
      expect(inserts[0]).toMatchObject({ type, documentId: ID, orgId: "org-1" });
    }
  });

  it("drops the projection for a preview copy", async () => {
    const { db, inserts, deletes } = fakeDb({
      document: documentRow({ environment: "preview" }),
      schema: productSchema,
    });
    await refreshContentAdminProjection(db, "org-1", ID);
    expect(inserts).toHaveLength(0);
    expect(deletes).toHaveLength(1);
  });
});
