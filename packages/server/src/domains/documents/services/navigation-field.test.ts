import { describe, expect, it } from "vitest";
import {
  ADMIN_NAVIGATION_CONTENT_TYPE,
  NAVIGATION_MENU_FIELD_CONSTRAINTS,
} from "@noname/contracts";
import type { ContentTypeSchema } from "../../../kernel/documents/ports";
import {
  DOCUMENT_TYPE_RULES,
  PLATFORM_DOCUMENT_TYPES,
  RESERVED_CONTENT_TYPE_NAMES,
} from "../validation/document-type-rules";
import { contentValidator } from "../validation/validator";
import { documentRow, memoryDocumentStorage } from "../test-helpers";
import { validateContentTypeName, validateSchema } from "./content-type-validation";
import { createContentService } from "./content.service";
import { prepareContentWrite } from "./content-write";

const ORG = "org-1";
const ROUTE_HOME = "11111111-1111-4111-8111-111111111111";
const ROUTE_SETTINGS = "22222222-2222-4222-8222-222222222222";

const navigationMenuSchema: ContentTypeSchema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: false, label: "Title" },
    { key: "menu", type: "text", required: true, isLocalizable: false, label: "Menu" },
    {
      key: "nodes",
      type: "json",
      required: true,
      isLocalizable: false,
      label: "Nodes",
      constraints: { ...NAVIGATION_MENU_FIELD_CONSTRAINTS },
    },
  ],
};

const plainJsonSchema: ContentTypeSchema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: false, label: "Title" },
    { key: "payload", type: "json", required: true, isLocalizable: false, label: "Payload" },
  ],
};

const localizableNavigationSchema: ContentTypeSchema = {
  fields: [
    { key: "title", type: "text", required: true, isLocalizable: false, label: "Title" },
    {
      key: "nodes",
      type: "json",
      required: true,
      isLocalizable: true,
      label: "Nodes",
      constraints: { ...NAVIGATION_MENU_FIELD_CONSTRAINTS },
    },
  ],
};

function storageFor(types: Record<string, ContentTypeSchema>, locales = ["en-US"]) {
  return {
    findContentTypeByName: async (_orgId: string, name: string) => {
      const schema = types[name];
      if (schema === undefined) return null;
      return {
        id: `ct-${name}`,
        orgId: ORG,
        name,
        schema,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      };
    },
    getTenantSettings: async () => ({
      id: "ts-1",
      orgId: ORG,
      slug: null,
      locales,
      defaultLocale: locales[0] ?? "en-US",
      seo: {},
      integrations: {},
      auth: {},
      branding: {},
      extensions: [],
      publishableKey: null,
    }),
  } as never;
}

const validTree = [
  {
    id: "primary",
    kind: "group",
    label: null,
    children: [
      { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
      {
        id: "settings",
        kind: "link",
        label: "  Settings  ",
        icon: "settings",
        target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
      },
    ],
  },
];

const normalizedValidTree = [
  {
    id: "primary",
    kind: "group",
    label: null,
    children: [
      { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
      {
        id: "settings",
        kind: "link",
        label: "Settings",
        icon: "settings",
        target: { kind: "adminRoute", routeId: ROUTE_SETTINGS },
      },
    ],
  },
];

const malformedTrees = [
  [
    {
      id: "docs",
      kind: "link",
      target: { kind: "url", href: "https://example.com/docs" },
    },
  ],
  [
    { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
    { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_SETTINGS } },
  ],
  [{ id: "home", kind: "link", target: { kind: "adminRoute", routeId: "not-a-uuid" } }],
  { nodes: [] },
];

describe("navigation content-field capability", () => {
  it("normalizes and accepts a valid navigation tree through an ordinary content type", async () => {
    const storage = storageFor({ [ADMIN_NAVIGATION_CONTENT_TYPE]: navigationMenuSchema });
    const { data } = await prepareContentWrite(
      storage,
      contentValidator,
      ORG,
      ADMIN_NAVIGATION_CONTENT_TYPE,
      { title: "Admin sidebar", menu: "admin.sidebar", nodes: validTree },
      { isCreate: true },
    );
    expect(data.nodes).toEqual(normalizedValidTree);
    expect(data.menu).toBe("admin.sidebar");
  });

  it("rejects malformed marked trees with INVALID_NAVIGATION on a non-reserved content type", async () => {
    expect(() => validateContentTypeName(ADMIN_NAVIGATION_CONTENT_TYPE)).not.toThrow();
    expect(RESERVED_CONTENT_TYPE_NAMES).not.toContain(ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(PLATFORM_DOCUMENT_TYPES).not.toContain(ADMIN_NAVIGATION_CONTENT_TYPE);
    expect(Object.hasOwn(DOCUMENT_TYPE_RULES, ADMIN_NAVIGATION_CONTENT_TYPE)).toBe(false);

    const storage = storageFor({ [ADMIN_NAVIGATION_CONTENT_TYPE]: navigationMenuSchema });
    for (const nodes of malformedTrees) {
      await expect(
        prepareContentWrite(
          storage,
          contentValidator,
          ORG,
          ADMIN_NAVIGATION_CONTENT_TYPE,
          { title: "Admin sidebar", menu: "admin.sidebar", nodes },
          { isCreate: true },
        ),
      ).rejects.toMatchObject({ code: "INVALID_NAVIGATION", details: { field: "nodes" } });
    }
  });

  it("keeps normal schema validation first and leaves unmarked json fields unchanged", async () => {
    const storage = storageFor({
      [ADMIN_NAVIGATION_CONTENT_TYPE]: navigationMenuSchema,
      note: plainJsonSchema,
    });

    await expect(
      prepareContentWrite(
        storage,
        contentValidator,
        ORG,
        ADMIN_NAVIGATION_CONTENT_TYPE,
        { menu: "admin.sidebar", nodes: malformedTrees[0] },
        { isCreate: true },
      ),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    const note = await prepareContentWrite(
      storage,
      contentValidator,
      ORG,
      "note",
      { title: "Note", payload: { nodes: "not a marked tree" } },
      { isCreate: true },
    );
    expect(note.data.payload).toEqual({ nodes: "not a marked tree" });

    await expect(
      prepareContentWrite(
        storage,
        contentValidator,
        ORG,
        ADMIN_NAVIGATION_CONTENT_TYPE,
        { title: "Admin sidebar", menu: "admin.sidebar", nodes: malformedTrees[1] },
        { isCreate: true },
      ),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION", details: { field: "nodes" } });
  });

  it("validates every locale tree of a localizable marked field", async () => {
    const typeName = "site_navigation";
    const storage = storageFor({ [typeName]: localizableNavigationSchema }, ["en-US", "fr-CA"]);

    const created = await prepareContentWrite(
      storage,
      contentValidator,
      ORG,
      typeName,
      {
        title: "Site header",
        nodes: [
          {
            id: "home",
            kind: "link",
            label: " Home ",
            target: { kind: "adminRoute", routeId: ROUTE_HOME },
          },
        ],
      },
      { isCreate: true, locale: "en-US" },
    );
    const updated = await prepareContentWrite(
      storage,
      contentValidator,
      ORG,
      typeName,
      {
        nodes: [
          {
            id: "home",
            kind: "link",
            label: " Accueil ",
            target: { kind: "adminRoute", routeId: ROUTE_HOME },
          },
        ],
      },
      { isCreate: false, locale: "fr-CA", existingData: created.data },
    );
    expect(updated.data.nodes).toEqual({
      "en-US": [
        {
          id: "home",
          kind: "link",
          label: "Home",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
      "fr-CA": [
        {
          id: "home",
          kind: "link",
          label: "Accueil",
          target: { kind: "adminRoute", routeId: ROUTE_HOME },
        },
      ],
    });

    await expect(
      prepareContentWrite(
        storage,
        contentValidator,
        ORG,
        typeName,
        {
          nodes: [
            { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_HOME } },
            { id: "home", kind: "link", target: { kind: "adminRoute", routeId: ROUTE_SETTINGS } },
          ],
        },
        { isCreate: false, locale: "fr-CA", existingData: updated.data },
      ),
    ).rejects.toMatchObject({
      code: "INVALID_NAVIGATION",
      details: { field: "nodes" },
      message: expect.stringContaining("locale 'fr-CA'"),
    });
  });

  it("rejects the navigation marker on non-json fields during schema validation", () => {
    expect(() =>
      validateSchema({
        fields: [
          {
            key: "nodes",
            type: "text",
            required: true,
            isLocalizable: false,
            label: "Nodes",
            constraints: { ...NAVIGATION_MENU_FIELD_CONSTRAINTS },
          },
        ],
      }),
    ).toThrow(/only valid on json fields/);
    expect(() =>
      validateSchema({
        fields: [
          {
            key: "nodes",
            type: "json",
            required: true,
            isLocalizable: false,
            label: "Nodes",
            constraints: { ...NAVIGATION_MENU_FIELD_CONSTRAINTS },
          },
        ],
      }),
    ).not.toThrow();
  });

  it("rejects publishing a malformed stored navigation tree", async () => {
    const { storage: baseStorage, rows } = memoryDocumentStorage(ORG);
    const row = {
      ...documentRow("doc-nav-malformed", ADMIN_NAVIGATION_CONTENT_TYPE),
      data: {
        title: "Admin sidebar",
        menu: "admin.sidebar",
        nodes: malformedTrees[0],
      },
    };
    rows.set(row.id, row);
    const storage = {
      ...baseStorage,
      findContentTypeByName: async (_orgId: string, name: string) =>
        name === ADMIN_NAVIGATION_CONTENT_TYPE
          ? {
              id: "ct-navigation",
              orgId: ORG,
              name,
              schema: navigationMenuSchema,
              createdAt: new Date(0),
              updatedAt: new Date(0),
            }
          : null,
    };
    const content = createContentService(storage as never);

    await expect(
      content.publish(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, row.id, {
        locales: ["en-US"],
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION", details: { field: "nodes" } });

    await expect(
      content.publish(ORG, ADMIN_NAVIGATION_CONTENT_TYPE, row.id, {
        shared: true,
        expectedRevision: 1,
      }),
    ).rejects.toMatchObject({ code: "INVALID_NAVIGATION", details: { field: "nodes" } });
  });
});
