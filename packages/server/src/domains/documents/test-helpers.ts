import type {
  ContentTypeDTO,
  DocumentDTO,
  DocumentStorage,
  TenantSettingsDTO,
} from "../../kernel/documents/ports";
import { DEFAULT_TENANT_AUTH } from "./tenant/auth-config";

export const ORG = "org-1";
// Document ids are uuid columns in Postgres; fixtures use uuid-shaped ids so reference/media
// validation is exercised the way the real store behaves (D-027).
export const ASSET_ID = "11111111-1111-4111-8111-111111111111";
export const CATEGORY_ID = "22222222-2222-4222-8222-222222222222";

export function documentRow(id: string, type: string, orgId = ORG): DocumentDTO {
  return {
    id,
    orgId,
    type,
    key: id,
    version: 1,
    revision: 1,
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
    findDocumentsPage: async (orgId, ids, page) => {
      const wanted = new Set(ids);
      return Object.values(docs)
        .filter((doc) => doc.orgId === orgId && doc.environment === "live" && wanted.has(doc.id))
        .filter((doc) => {
          if (page.afterKey === null || page.afterId === null) return true;
          if (doc.key === page.afterKey) return doc.id > page.afterId;
          return doc.key > page.afterKey;
        })
        .sort((left, right) => {
          if (left.key !== right.key) return left.key < right.key ? -1 : 1;
          if (left.id !== right.id) return left.id < right.id ? -1 : 1;
          return 0;
        })
        .slice(0, page.limit + 1)
        .map((doc) => {
          const title = doc.data.title;
          return {
            id: doc.id,
            key: doc.key,
            title: typeof title === "string" ? title : null,
          };
        });
    },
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
    listContentEntryRows: async () => [],
    countDocuments: async () => 0,
    listPublishedContent: async () => [],
    listContentPublications: async () => [],
    publishContentLocales: async () => {
      throw new Error("not used");
    },
    findDocument: async () => null,
    findPublishedRouteByPath: async (orgId, path, locale) =>
      Object.values(docs).find(
        (doc) =>
          doc.orgId === orgId &&
          doc.type === "route" &&
          doc.status === "published" &&
          doc.environment === "live" &&
          doc.data.path === path &&
          doc.data.locale === locale,
      ) ?? null,
    listRouteRows: async () => [],
    listLayoutRows: async () => [],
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
    listAssetPage: async () => [],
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

/** One recorded op, narrowed to what a test asserts. */
export interface RecordedDocumentOp {
  documentId: string;
  operation: string;
  audit?: { actorId: string; actorType: string };
  payload?: unknown;
}

/**
 * A stateful in-memory documents storage.
 *
 * `mockStorage` above answers fixed values, which is enough for a one-shot write but not for a path that reads its own
 * previous row (the redirect map is a singleton upsert, and its publish gate re-reads what it published). This one
 * keeps the rows and the op log so a test can assert *that* the second write updated the first, and *who* was audited.
 */
export function memoryDocumentStorage(orgId = ORG) {
  const rows = new Map<string, DocumentDTO>();
  const ops: RecordedDocumentOp[] = [];
  let sequence = 0;
  const now = () => new Date("2026-12-09T00:00:00.000Z");

  const storage = {
    getTenantSettings: async () => ({
      id: "ts-1",
      orgId,
      slug: "yogastore",
      locales: ["en-US"],
      defaultLocale: "en-US",
      seo: {},
      integrations: {},
      auth: { providers: [], idpIds: {}, allowPassword: true },
      branding: {},
      extensions: [],
      publishableKey: null,
    }),
    findContentTypeByName: async () => null,
    findCollectionSlug: async () => null,
    findCollectionIdBySlug: async () => null,
    createDocument: async (
      input: {
        orgId: string;
        type: string;
        key: string;
        data: Record<string, unknown>;
        segment?: string;
        status?: string;
      },
      announce?: (row: DocumentDTO) => unknown,
    ) => {
      const row: DocumentDTO = {
        id: `doc-${++sequence}`,
        orgId: input.orgId,
        type: input.type,
        key: input.key,
        version: 1,
        revision: 1,
        schemaVersion: 1,
        segment: input.segment ?? "default",
        environment: "live",
        snapshotId: null,
        status: (input.status as DocumentDTO["status"]) ?? "draft",
        baseVersion: null,
        data: input.data,
        meta: {},
        collectionId: null,
        createdAt: now(),
        updatedAt: now(),
      };
      rows.set(row.id, row);
      announce?.(row);
      return row;
    },
    findDocument: async (rowOrgId: string, type: string, key: string) =>
      [...rows.values()].find(
        (row) => row.orgId === rowOrgId && row.type === type && row.key === key,
      ) ?? null,
    findDocumentById: async (rowOrgId: string, id: string) => {
      const row = rows.get(id);
      return row && row.orgId === rowOrgId ? row : null;
    },
    findDocumentsByIds: async () => [],
    findDocumentsPage: async (
      rowOrgId: string,
      ids: readonly string[],
      page: { limit: number; afterKey: string | null; afterId: string | null },
    ) => {
      const wanted = new Set(ids);
      return [...rows.values()]
        .filter((row) => row.orgId === rowOrgId && row.environment === "live" && wanted.has(row.id))
        .filter((row) => {
          if (page.afterKey === null || page.afterId === null) return true;
          if (row.key === page.afterKey) return row.id > page.afterId;
          return row.key > page.afterKey;
        })
        .sort((left, right) => {
          if (left.key !== right.key) return left.key < right.key ? -1 : 1;
          if (left.id !== right.id) return left.id < right.id ? -1 : 1;
          return 0;
        })
        .slice(0, page.limit + 1)
        .map((row) => {
          const title = row.data.title;
          return {
            id: row.id,
            key: row.key,
            title: typeof title === "string" ? title : null,
          };
        });
    },
    listDocuments: async (rowOrgId: string, filters?: { type?: string }) =>
      [...rows.values()].filter(
        (row) => row.orgId === rowOrgId && (!filters?.type || row.type === filters.type),
      ),
    listContentEntryRows: async () => [],
    countDocuments: async (rowOrgId: string, filters?: { type?: string }) =>
      [...rows.values()].filter(
        (row) => row.orgId === rowOrgId && (!filters?.type || row.type === filters.type),
      ).length,
    updateDocument: async (_rowOrgId: string, id: string, data: Record<string, unknown>) => {
      const row = rows.get(id);
      if (!row) throw new Error(`no row ${id}`);
      const next = { ...row, data, revision: (row.revision ?? 1) + 1, updatedAt: now() };
      rows.set(id, next);
      return next;
    },
    publishDocument: async (_rowOrgId: string, id: string) => {
      const row = rows.get(id);
      if (!row) throw new Error(`no row ${id}`);
      const next = { ...row, status: "published" as const, updatedAt: now() };
      rows.set(id, next);
      return next;
    },
    recordDocumentOp: async (op: RecordedDocumentOp) => {
      ops.push(op);
      return { serverVersion: ops.length };
    },
    findDocumentsWithDataMentioning: async () => [],
    findDocumentsBySearchText: async () => [],
    listDocumentOps: async () => [],
    listVersions: async () => [],
    versionAt: async () => null,
    archiveDocument: async (_rowOrgId: string, id: string) => rows.get(id),
    deleteDocument: async () => undefined,
    createSnapshot: async () => {
      throw new Error("not used");
    },
    getSnapshot: async () => null,
    listSnapshots: async () => [],
    publishToPreview: async () => ({ published: 0 }),
    promoteSnapshot: async () => ({ promoted: 0 }),
    findSnapshotDocument: async () => null,
    findSnapshotDocuments: async () => [],
    listSnapshotDocuments: async () => [],
    listPublishedContent: async () => [],
    listContentPublications: async () => [],
    publishContentLocales: async () => {
      throw new Error("not used");
    },
    findContentTypes: async () => [],
    createContentType: async () => {
      throw new Error("not used");
    },
    updateContentType: async () => {
      throw new Error("not used");
    },
    findOrgIdByStoreSlug: async () => null,
    findOrgIdByOAuthConnectionId: async () => null,
    upsertTenantSettings: async () => null,
    findAssetByHash: async () => null,
    listAssetPage: async () => [],
  };

  return { storage: storage as unknown as DocumentStorage, rows, ops };
}
