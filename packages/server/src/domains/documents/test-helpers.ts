import type {
  ContentTypeDTO,
  DocumentDTO,
  DocumentStorage,
  TenantSettingsDTO,
} from "../../kernel/documents/ports";
import { DEFAULT_TENANT_AUTH } from "./tenant/auth-config";

export const ORG = "org-1";
export const ASSET_ID = "asset-row-1";
export const CATEGORY_ID = "cat-row-1";

export function documentRow(id: string, type: string, orgId = ORG): DocumentDTO {
  return {
    id,
    orgId,
    type,
    key: id,
    version: 1,
    schemaVersion: 1,
    segment: "default",
    environment: "live",
    snapshotId: null,
    status: "draft",
    baseVersion: null,
    data: {},
    meta: {},
    collectionId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

export function mockStorage(docs: Record<string, DocumentDTO>): DocumentStorage {
  const productType: ContentTypeDTO = {
    id: "ct-product",
    orgId: ORG,
    name: "product",
    schema: {
      fields: [
        { key: "title", type: "text", required: true, isLocalizable: false, label: "Title" },
        { key: "hero", type: "media", required: false, isLocalizable: false, label: "Hero" },
        {
          key: "category",
          type: "reference",
          required: false,
          isLocalizable: false,
          label: "Category",
          references: "category",
        },
        {
          key: "description",
          type: "richText",
          required: false,
          isLocalizable: false,
          label: "Description",
        },
      ],
    },
    createdAt: new Date(),
    updatedAt: new Date(),
  };

  const tenantSettings: TenantSettingsDTO = {
    id: "ts-1",
    orgId: ORG,
    slug: null,
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    auth: { ...DEFAULT_TENANT_AUTH },
    branding: {},
    extensions: [],
    publishableKey: null,
  };

  return {
    findContentTypeByName: async (_orgId, name) => (name === "product" ? productType : null),
    getTenantSettings: async () => tenantSettings,
    // Mirrors the SQL: the lookup is scoped by org, so a foreign id reads as missing.
    findDocumentById: async (orgId, id) => {
      const doc = docs[id];
      return doc && doc.orgId === orgId ? doc : null;
    },
    findDocumentsByIds: async (orgId, ids) =>
      ids
        .map((id) => docs[id])
        .filter((doc): doc is NonNullable<typeof doc> => Boolean(doc && doc.orgId === orgId)),
    findSnapshotDocument: async () => null,
    findSnapshotDocuments: async () => [],
    listSnapshotDocuments: async () => [],
    createDocument: async (input) => ({
      ...documentRow(input.key, input.type, input.orgId),
      data: input.data,
      meta: input.meta ?? {},
      status: input.status ?? "draft",
    }),
    createContentType: async () => {
      throw new Error("not used");
    },
    findContentTypes: async () => [],
    updateContentType: async () => {
      throw new Error("not used");
    },
    findOrgIdByStoreSlug: async () => null,
    findOrgIdByOAuthConnectionId: async () => null,
    upsertTenantSettings: async () => tenantSettings,
    listDocuments: async () => [],
    listPublishedContent: async () => [],
    findDocument: async () => null,
    updateDocument: async () => {
      throw new Error("not used");
    },
    publishDocument: async () => {
      throw new Error("not used");
    },
    listVersions: async () => [],
    versionAt: async () => null,
    archiveDocument: async () => {
      throw new Error("not used");
    },
    deleteDocument: async () => {},
    findAssetByHash: async () => null,
    findDocumentsWithDataMentioning: async () => [],
    findDocumentsBySearchText: async () => [],
    findCollectionSlug: async () => null,
    findCollectionIdBySlug: async () => null,
    recordDocumentOp: async () => ({ serverVersion: 1 }),
    listDocumentOps: async () => [],
    createSnapshot: async () => {
      throw new Error("not used");
    },
    getSnapshot: async () => null,
    listSnapshots: async () => [],
    publishToPreview: async () => ({ published: 0 }),
    promoteSnapshot: async () => ({ promoted: 0 }),
  };
}
