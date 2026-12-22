import {
  type DocumentEditor,
  fetchDocumentEditors,
  fetchDocumentPublishers,
  grantDocumentEditor,
  grantDocumentPublisher,
  revokeDocumentEditor,
  revokeDocumentPublisher,
} from "../../auth/document-scope";
import { fetchTeamUsers, type TeamUser } from "../../auth/team-users";
import {
  type ContentTypeSchema,
  createContentEntry,
  deleteContentEntry,
  fetchRefBackrefs,
  loadEntryFields,
  publishContentEntry,
  saveContentEntry,
} from "../../documents/content-entries";
import { ADMIN_STATE, documentShareStatePath } from "../admin-state";
import { contentAssetActions } from "./content-assets";
import type { CatalogActionHandler } from "./types";

export type DocumentShareLoaded = {
  loadedAt: number;
  loading: boolean;
  members: DocumentEditor[];
  users: TeamUser[];
  membersNextCursor: string | null;
  usersNextCursor: string | null;
  membersPageCursors: Array<string | null>;
  usersPageCursors: Array<string | null>;
  error: string | null;
};

async function readDocumentShare(
  documentId: string,
  slot: "editor" | "publisher",
): Promise<
  Pick<
    DocumentShareLoaded,
    | "members"
    | "users"
    | "membersNextCursor"
    | "usersNextCursor"
    | "membersPageCursors"
    | "usersPageCursors"
  >
> {
  const [membersPage, usersPage] = await Promise.all([
    slot === "editor" ? fetchDocumentEditors(documentId) : fetchDocumentPublishers(documentId),
    fetchTeamUsers(),
  ]);
  return {
    members: membersPage.items,
    users: usersPage.items,
    membersNextCursor: membersPage.nextCursor,
    usersNextCursor: usersPage.nextCursor,
    membersPageCursors: [null],
    usersPageCursors: [null],
  };
}

export const contentActions = {
  ...contentAssetActions,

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
    const page = await fetchRefBackrefs(documentId);
    setState(ADMIN_STATE.content.backrefs, {
      documentId,
      loadedAt: Date.now(),
      hits: page.items,
      nextCursor: page.nextCursor,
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
      membersNextCursor: null,
      usersNextCursor: null,
      membersPageCursors: [null],
      usersPageCursors: [null],
      error: null,
    } satisfies DocumentShareLoaded);
    try {
      const share = await readDocumentShare(documentId, slot);
      setState(path, {
        loadedAt: Date.now(),
        loading: false,
        ...share,
        error: null,
      } satisfies DocumentShareLoaded);
    } catch (err) {
      setState(path, {
        loadedAt: Date.now(),
        loading: false,
        members: [],
        users: [],
        membersNextCursor: null,
        usersNextCursor: null,
        membersPageCursors: [null],
        usersPageCursors: [null],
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
    const share = await readDocumentShare(documentId, slot);
    setState(documentShareStatePath(slot, documentId), {
      loadedAt: Date.now(),
      loading: false,
      ...share,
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
    const share = await readDocumentShare(documentId, slot);
    setState(documentShareStatePath(slot, documentId), {
      loadedAt: Date.now(),
      loading: false,
      ...share,
      error: null,
    } satisfies DocumentShareLoaded);
  }) satisfies CatalogActionHandler,
};
