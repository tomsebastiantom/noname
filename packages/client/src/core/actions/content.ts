import {
  type DocumentEditor,
  fetchDocumentEditors,
  fetchDocumentPublishers,
  fetchScopeCollections,
  grantDocumentEditor,
  grantDocumentPublisher,
  revokeDocumentEditor,
  revokeDocumentPublisher,
} from "../../auth/document-scope";
import {
  fetchAuthSessionStatus,
  fetchTeamUsers,
  PERMISSIONS,
  sessionHasPermission,
  type TeamUser,
} from "../../auth/team-users";
import type { FolderCatalogEntry } from "../../data/folder-tree";
import {
  type ContentEntryRow,
  type ContentTypeSchema,
  createContentEntry,
  deleteContentEntry,
  fetchRefBackrefs,
  getContentType,
  listContentTypes,
  listEntries,
  loadEntryFields,
  publishContentEntry,
  saveContentEntry,
} from "../../documents/content-entries";
import { formatCollectionId } from "../../lib/collection-id";
import { emptyValuesForSchema } from "../../lib/content-entry-values";
import { ADMIN_STATE, documentShareStatePath } from "../admin-state";
import { contentAssetActions } from "./content-assets";
import type { CatalogActionHandler } from "./types";

export type ReferenceFieldOptions = {
  entries: ContentEntryRow[];
  schema: ContentTypeSchema | null;
};

export type DocumentShareLoaded = {
  loadedAt: number;
  loading: boolean;
  members: DocumentEditor[];
  users: TeamUser[];
  error: string | null;
};

async function readDocumentShare(
  documentId: string,
  slot: "editor" | "publisher",
): Promise<{ members: DocumentEditor[]; users: TeamUser[] }> {
  const [members, users] = await Promise.all([
    slot === "editor" ? fetchDocumentEditors(documentId) : fetchDocumentPublishers(documentId),
    fetchTeamUsers(),
  ]);
  return { members, users };
}

export type ContentAdminLoaded =
  | {
      mode: "types";
      loadedAt: number;
      types: { name: string; fieldCount: number }[];
      canPublish: boolean;
    }
  | {
      mode: "entries";
      loadedAt: number;
      contentType: string;
      locale: string;
      schema: ContentTypeSchema | null;
      entries: ContentEntryRow[];
      folders: FolderCatalogEntry[];
      initialSelectedId: string | null;
      initialValues: Record<string, string>;
      initialFolderInput: string;
      initialStatus: string;
      canPublish: boolean;
      canManageAccess: boolean;
      referenceOptions: Record<string, ReferenceFieldOptions>;
    };

export const contentActions = {
  ...contentAssetActions,

  loadContentAdmin: (async (params, setState) => {
    const { contentType = "", locale = "en-US" } = (params ?? {}) as {
      contentType?: string;
      locale?: string;
    };

    setState(ADMIN_STATE.content.loading, true);
    setState(ADMIN_STATE.content.error, null);

    try {
      const session = await fetchAuthSessionStatus().catch(() => null);
      const canPublish = sessionHasPermission(session, PERMISSIONS.CONTENT_PUBLISH);
      const canManageAccess = sessionHasPermission(session, PERMISSIONS.SCOPE_MANAGE);

      if (!contentType) {
        const allTypes = await listContentTypes();
        const loaded: ContentAdminLoaded = {
          mode: "types",
          loadedAt: Date.now(),
          types: allTypes.map((t) => ({ name: t.name, fieldCount: t.schema.fields.length })),
          canPublish,
        };
        setState(ADMIN_STATE.content.loaded, loaded);
        return;
      }

      const typeDef = await getContentType(contentType);
      if (!typeDef) {
        const loaded: ContentAdminLoaded = {
          mode: "entries",
          loadedAt: Date.now(),
          contentType,
          locale,
          schema: null,
          entries: [],
          folders: [],
          initialSelectedId: null,
          initialValues: {},
          initialFolderInput: "",
          initialStatus: "draft",
          canPublish,
          canManageAccess,
          referenceOptions: {},
        };
        setState(ADMIN_STATE.content.loaded, loaded);
        return;
      }

      const [rows, folderRows] = await Promise.all([
        listEntries(contentType),
        fetchScopeCollections().catch(() => []),
      ]);
      const folders: FolderCatalogEntry[] = folderRows.flatMap((entry) => {
        if (!entry.id) return [];
        return [
          {
            id: entry.id,
            slug: entry.slug,
            label: entry.label,
            parentId: entry.parentId ?? null,
          },
        ];
      });
      const referenceTypes = [
        ...new Set(
          typeDef.schema.fields
            .filter((field) => field.type === "reference" && field.references)
            .map((field) => field.references as string),
        ),
      ];
      const referenceOptions: Record<string, ReferenceFieldOptions> = {};
      await Promise.all(
        referenceTypes.map(async (refType) => {
          const [refRows, refTypeDef] = await Promise.all([
            listEntries(refType),
            getContentType(refType),
          ]);
          referenceOptions[refType] = {
            entries: refRows,
            schema: refTypeDef?.schema ?? null,
          };
        }),
      );

      const first = rows[0];
      let initialSelectedId: string | null = null;
      let initialValues = emptyValuesForSchema(typeDef.schema);
      let initialFolderInput = "";
      let initialStatus = "draft";

      if (first) {
        initialSelectedId = first.id;
        initialStatus = first.status;
        initialFolderInput = formatCollectionId(first.collectionId);
        initialValues = await loadEntryFields(contentType, first.id, locale);
      }

      const loaded: ContentAdminLoaded = {
        mode: "entries",
        loadedAt: Date.now(),
        contentType,
        locale,
        schema: typeDef.schema,
        entries: rows,
        folders,
        initialSelectedId,
        initialValues,
        initialFolderInput,
        initialStatus,
        canPublish,
        canManageAccess,
        referenceOptions,
      };
      setState(ADMIN_STATE.content.loaded, loaded);
    } catch (err) {
      setState(ADMIN_STATE.content.error, err instanceof Error ? err.message : String(err));
      setState(ADMIN_STATE.content.loaded, null);
    } finally {
      setState(ADMIN_STATE.content.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveContentEntry: (async (params) => {
    const { contentType, id, schema, values, locale, collectionId } = params as {
      contentType: string;
      id: string;
      schema: ContentTypeSchema;
      values: Record<string, string>;
      locale?: string;
      collectionId?: string | null;
    };
    await saveContentEntry({ contentType, id, schema, values, locale, collectionId });
  }) satisfies CatalogActionHandler,

  publishContentEntry: (async (params) => {
    const { contentType, id, locales, all, expectedRevision } = params as {
      contentType: string;
      id: string;
      locales?: string[];
      all?: boolean;
      expectedRevision: number;
    };
    await publishContentEntry(contentType, id, { locales, all, expectedRevision });
  }) satisfies CatalogActionHandler,

  createContentEntry: (async (params) => {
    const { contentType, schema, values, locale, collectionId } = params as {
      contentType: string;
      schema: ContentTypeSchema;
      values: Record<string, string>;
      locale?: string;
      collectionId?: string | null;
    };
    await createContentEntry({ contentType, schema, values, locale, collectionId });
  }) satisfies CatalogActionHandler,

  deleteContentEntry: (async (params) => {
    const { contentType, id } = params as { contentType: string; id: string };
    await deleteContentEntry(contentType, id);
  }) satisfies CatalogActionHandler,

  listContentEntries: (async (params, setState) => {
    const { contentType } = params as { contentType: string };
    setState(ADMIN_STATE.content.entries, await listEntries(contentType));
  }) satisfies CatalogActionHandler,

  loadContentEntryFields: (async (params, setState) => {
    const {
      contentType,
      id,
      locale = "en-US",
    } = params as {
      contentType: string;
      id: string;
      locale?: string;
    };
    const values = await loadEntryFields(contentType, id, locale);
    setState(ADMIN_STATE.content.entryFields, {
      contentType,
      id,
      locale,
      loadedAt: Date.now(),
      values,
    });
  }) satisfies CatalogActionHandler,

  loadContentBackrefs: (async (params, setState) => {
    const { documentId } = params as { documentId: string };
    setState(ADMIN_STATE.content.backrefs, {
      documentId,
      loadedAt: Date.now(),
      hits: await fetchRefBackrefs(documentId),
    });
  }) satisfies CatalogActionHandler,

  loadDocumentShare: (async (params, setState) => {
    const { documentId, slot } = params as {
      documentId: string;
      slot: "editor" | "publisher";
    };
    const path = documentShareStatePath(slot, documentId);
    setState(path, {
      loadedAt: Date.now(),
      loading: true,
      members: [],
      users: [],
      error: null,
    } satisfies DocumentShareLoaded);
    try {
      const { members, users } = await readDocumentShare(documentId, slot);
      setState(path, {
        loadedAt: Date.now(),
        loading: false,
        members,
        users,
        error: null,
      } satisfies DocumentShareLoaded);
    } catch (err) {
      setState(path, {
        loadedAt: Date.now(),
        loading: false,
        members: [],
        users: [],
        error: err instanceof Error ? err.message : String(err),
      } satisfies DocumentShareLoaded);
    }
  }) satisfies CatalogActionHandler,

  grantDocumentShare: (async (params, setState) => {
    const { documentId, slot, userId } = params as {
      documentId: string;
      slot: "editor" | "publisher";
      userId: string;
    };
    if (slot === "editor") await grantDocumentEditor(documentId, userId);
    else await grantDocumentPublisher(documentId, userId);
    const { members, users } = await readDocumentShare(documentId, slot);
    setState(documentShareStatePath(slot, documentId), {
      loadedAt: Date.now(),
      loading: false,
      members,
      users,
      error: null,
    } satisfies DocumentShareLoaded);
  }) satisfies CatalogActionHandler,

  revokeDocumentShare: (async (params, setState) => {
    const { documentId, slot, userId } = params as {
      documentId: string;
      slot: "editor" | "publisher";
      userId: string;
    };
    if (slot === "editor") await revokeDocumentEditor(documentId, userId);
    else await revokeDocumentPublisher(documentId, userId);
    const { members, users } = await readDocumentShare(documentId, slot);
    setState(documentShareStatePath(slot, documentId), {
      loadedAt: Date.now(),
      loading: false,
      members,
      users,
      error: null,
    } satisfies DocumentShareLoaded);
  }) satisfies CatalogActionHandler,
};
