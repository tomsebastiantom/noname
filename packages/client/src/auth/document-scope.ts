import { scopePath, scopeResponseSchemas, scopeRouteTable } from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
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

export async function fetchScopeCollections(): Promise<ScopeCatalogEntry[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.listCollections, { orgId: storeSlug }),
    scopeResponseSchemas.listCollections,
  );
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

export async function fetchScopeTeams(): Promise<ScopeCatalogEntry[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.listTeams, { orgId: storeSlug }),
    scopeResponseSchemas.listTeams,
  );
}

export async function fetchScopeBindings(): Promise<CollectionTeamBinding[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.listBindings, { orgId: storeSlug }),
    scopeResponseSchemas.listBindings,
  );
}

export async function fetchScopeAgentBindings(): Promise<CollectionAgentBinding[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.listAgentBindings, { orgId: storeSlug }),
    scopeResponseSchemas.listAgentBindings,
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

export async function fetchTeamMembers(team: string): Promise<TeamMemberEntry[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.teamMembers, { orgId: storeSlug, team }),
    scopeResponseSchemas.teamMembers,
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

export async function fetchDocumentEditors(documentId: string): Promise<DocumentEditor[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.documentEditors, { orgId: storeSlug, documentId }),
    scopeResponseSchemas.documentEditors,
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

export async function fetchDocumentPublishers(documentId: string): Promise<DocumentEditor[]> {
  const storeSlug = requireStoreSlug();
  return apiFetchDataParsed(
    scopePath(scopeRouteTable.documentPublishers, { orgId: storeSlug, documentId }),
    scopeResponseSchemas.documentPublishers,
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
