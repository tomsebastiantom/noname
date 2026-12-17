import {
  type CursorPage,
  scopePath,
  scopeResponseSchemas,
  scopeRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl } from "../lib/pagination";
import { requireStoreSlug } from "./org";

export interface DocumentEditor {
  type: "User";
  id: string;
}

export interface ScopeCatalogEntry {
  id?: string;
  slug: string;
  label: string;
  parentId?: string | null;
}

export interface CollectionTeamBinding {
  collection: string;
  team: string;
  editors: boolean;
  publishers: boolean;
}

export interface CollectionAgentBinding {
  collection: string;
  agent: string;
}

export interface TeamMemberEntry {
  userId: string;
  editors: boolean;
  publishers: boolean;
}

/** Standard cursor request knobs accepted by the auth scope/team read APIs. */
export interface AuthPageOptions {
  limit?: number;
  cursor?: string | null;
  signal?: AbortSignal;
}

function pageUrl(path: string, options: AuthPageOptions): string {
  return buildPageUrl(path, {
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
    ...(options.cursor !== undefined ? { cursor: options.cursor } : {}),
  });
}

function pageInit(options: AuthPageOptions): RequestInit {
  return options.signal ? { signal: options.signal } : {};
}

export async function fetchScopeCollections(
  options: AuthPageOptions = {},
): Promise<CursorPage<ScopeCatalogEntry>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(scopePath(scopeRouteTable.listCollections, { orgId: storeSlug }), options),
    scopeResponseSchemas.listCollections,
    pageInit(options),
  );
}

/**
 * Every folder for a select/folder picker, read through the standard cursor pages.
 *
 * This is an option list, not a filtered collection view: it deliberately follows every page so a folder
 * beyond the server page cap is still selectable. The guard makes a stalled/repeating server cursor fail
 * loudly instead of looping forever.
 */
export async function fetchAllScopeCollections(): Promise<ScopeCatalogEntry[]> {
  const collected: ScopeCatalogEntry[] = [];
  const seen = new Set<string>();
  let cursor: string | null = null;
  for (;;) {
    const page = await fetchScopeCollections({ limit: 200, cursor });
    collected.push(...page.items);
    if (!page.nextCursor) return collected;
    if (seen.has(page.nextCursor)) {
      throw new Error("Scope collections cursor did not advance");
    }
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
}

export async function createScopeCollection(
  slug: string,
  label?: string,
  parentId?: string | null,
): Promise<void> {
  const storeSlug = requireStoreSlug();
  const body: { slug: string; label?: string; parentId?: string | null } = { slug, label };
  if (parentId !== undefined) body.parentId = parentId;
  await apiFetchVoid(scopePath(scopeRouteTable.listCollections, { orgId: storeSlug }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export async function fetchScopeTeams(
  options: AuthPageOptions = {},
): Promise<CursorPage<ScopeCatalogEntry>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(scopePath(scopeRouteTable.listTeams, { orgId: storeSlug }), options),
    scopeResponseSchemas.listTeams,
    pageInit(options),
  );
}

export async function fetchScopeBindings(
  options: AuthPageOptions = {},
): Promise<CursorPage<CollectionTeamBinding>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(scopePath(scopeRouteTable.listBindings, { orgId: storeSlug }), options),
    scopeResponseSchemas.listBindings,
    pageInit(options),
  );
}

export async function fetchScopeAgentBindings(
  options: AuthPageOptions = {},
): Promise<CursorPage<CollectionAgentBinding>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(scopePath(scopeRouteTable.listAgentBindings, { orgId: storeSlug }), options),
    scopeResponseSchemas.listAgentBindings,
    pageInit(options),
  );
}

export async function unbindCollectionAgentEditors(
  collection: string,
  agent: string,
): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.removeAgentEditor, { orgId: storeSlug, collection, agent }),
    { method: "DELETE" },
  );
}

export async function fetchTeamMembers(
  team: string,
  options: AuthPageOptions = {},
): Promise<CursorPage<TeamMemberEntry>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(scopePath(scopeRouteTable.teamMembers, { orgId: storeSlug, team }), options),
    scopeResponseSchemas.teamMembers,
    pageInit(options),
  );
}

export async function createScopeTeam(slug: string, label?: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.listTeams, { orgId: storeSlug }), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ slug, label }),
  });
}

export async function deleteScopeCollection(slug: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.deleteCollection, { orgId: storeSlug, slug }), {
    method: "DELETE",
  });
}

export async function deleteScopeTeam(slug: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.deleteTeam, { orgId: storeSlug, slug }), {
    method: "DELETE",
  });
}

export async function bindCollectionTeamEditors(collection: string, team: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.grantCollectionTeam, {
      orgId: storeSlug,
      collection,
      team,
      relation: "editors",
    }),
    { method: "PUT" },
  );
}

export async function bindCollectionTeamPublishers(
  collection: string,
  team: string,
): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.grantCollectionTeam, {
      orgId: storeSlug,
      collection,
      team,
      relation: "publishers",
    }),
    { method: "PUT" },
  );
}

export async function unbindCollectionTeamEditors(collection: string, team: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.revokeCollectionTeam, {
      orgId: storeSlug,
      collection,
      team,
      relation: "editors",
    }),
    { method: "DELETE" },
  );
}

export async function unbindCollectionTeamPublishers(
  collection: string,
  team: string,
): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.revokeCollectionTeam, {
      orgId: storeSlug,
      collection,
      team,
      relation: "publishers",
    }),
    { method: "DELETE" },
  );
}

export async function grantTeamEditor(team: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.teamEditor, { orgId: storeSlug, team, userId }), {
    method: "PUT",
  });
}

export async function revokeTeamEditor(team: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.teamEditor, { orgId: storeSlug, team, userId }), {
    method: "DELETE",
  });
}

export async function grantTeamPublisher(team: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.teamPublisher, { orgId: storeSlug, team, userId }), {
    method: "PUT",
  });
}

export async function revokeTeamPublisher(team: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(scopePath(scopeRouteTable.teamPublisher, { orgId: storeSlug, team, userId }), {
    method: "DELETE",
  });
}

export async function fetchDocumentEditors(
  documentId: string,
  options: AuthPageOptions = {},
): Promise<CursorPage<DocumentEditor>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(
      scopePath(scopeRouteTable.documentEditors, { orgId: storeSlug, documentId }),
      options,
    ),
    scopeResponseSchemas.documentEditors,
    pageInit(options),
  );
}

export async function grantDocumentEditor(documentId: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.documentEditor, { orgId: storeSlug, documentId, userId }),
    { method: "PUT" },
  );
}

export async function revokeDocumentEditor(documentId: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.documentEditor, { orgId: storeSlug, documentId, userId }),
    { method: "DELETE" },
  );
}

export async function fetchDocumentPublishers(
  documentId: string,
  options: AuthPageOptions = {},
): Promise<CursorPage<DocumentEditor>> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    pageUrl(
      scopePath(scopeRouteTable.documentPublishers, { orgId: storeSlug, documentId }),
      options,
    ),
    scopeResponseSchemas.documentPublishers,
    pageInit(options),
  );
}

export async function grantDocumentPublisher(documentId: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.documentPublisher, { orgId: storeSlug, documentId, userId }),
    { method: "PUT" },
  );
}

export async function revokeDocumentPublisher(documentId: string, userId: string): Promise<void> {
  const storeSlug = requireStoreSlug();
  await apiFetchVoid(
    scopePath(scopeRouteTable.documentPublisher, { orgId: storeSlug, documentId, userId }),
    { method: "DELETE" },
  );
}
