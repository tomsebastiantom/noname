import { z } from "zod";

/** A collection or team as the scope surface lists it (CON-01's other half: these used to be casts). */
export const scopeCatalogEntrySchema = z.object({
  id: z.string().optional(),
  slug: z.string(),
  label: z.string(),
  parentId: z.string().nullable().optional(),
});

/** The server returns everything for a collection; `id` is only present on collections, which is why it is optional above. */
export const scopeCatalogListSchema = z.array(scopeCatalogEntrySchema);

export const collectionTeamBindingSchema = z.object({
  collection: z.string(),
  team: z.string(),
  editors: z.boolean(),
  publishers: z.boolean(),
});

export const collectionTeamBindingsSchema = z.array(collectionTeamBindingSchema);

export const collectionAgentBindingSchema = z.object({
  collection: z.string(),
  agent: z.string(),
});

export const collectionAgentBindingsSchema = z.array(collectionAgentBindingSchema);

export const teamMemberEntrySchema = z.object({
  userId: z.string(),
  editors: z.boolean(),
  publishers: z.boolean(),
});

export const teamMembersSchema = z.array(teamMemberEntrySchema);

/** A person's read-only content access: the teams they belong to and the collections those teams can edit. */
export const teamUserAccessSchema = z.object({
  teams: scopeCatalogListSchema,
  collections: scopeCatalogListSchema,
});
export type TeamUserAccess = z.infer<typeof teamUserAccessSchema>;

/** A person holding a slot on a document or team: the scope surface returns "User" tuples. */
export const documentEditorSchema = z.object({ type: z.literal("User"), id: z.string() });
export const documentEditorsSchema = z.array(documentEditorSchema);

export type DocumentEditor = z.infer<typeof documentEditorSchema>;
export type ScopeCatalogEntry = z.infer<typeof scopeCatalogEntrySchema>;
export type CollectionTeamBinding = z.infer<typeof collectionTeamBindingSchema>;
export type CollectionAgentBinding = z.infer<typeof collectionAgentBindingSchema>;
export type TeamMemberEntry = z.infer<typeof teamMemberEntrySchema>;

/**
 * The tenant scope surface: collections, teams, members and the editor/publisher bindings.
 *
 * A path is not a type, but it is the thing that breaks first when a route is renamed — and here it broke with no compile error, because the client and the server each spelled
 * the string. The table is the single spelling; `scopePath` fills the parameters and encodes them.
 */
export const scopeRouteTable = {
  listCollections: { method: "GET", path: "/api/auth/:orgId/scope/collections" },
  createCollection: { method: "POST", path: "/api/auth/:orgId/scope/collections" },
  deleteCollection: { method: "DELETE", path: "/api/auth/:orgId/scope/collections/:slug" },
  listTeams: { method: "GET", path: "/api/auth/:orgId/scope/teams" },
  createTeam: { method: "POST", path: "/api/auth/:orgId/scope/teams" },
  deleteTeam: { method: "DELETE", path: "/api/auth/:orgId/scope/teams/:slug" },
  listBindings: { method: "GET", path: "/api/auth/:orgId/scope/bindings" },
  listAgentBindings: { method: "GET", path: "/api/auth/:orgId/scope/agent-bindings" },
  removeAgentEditor: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/collection/:collection/agents/:agent/editors",
  },
  teamMembers: { method: "GET", path: "/api/auth/:orgId/scope/team/:team/members" },
  userAccess: {
    method: "GET",
    path: "/api/auth/:orgId/scope/team/users/:userId/access",
  },
  teamEditors: { method: "GET", path: "/api/auth/:orgId/scope/team/:team/members" },
  teamEditor: {
    method: "PUT",
    path: "/api/auth/:orgId/scope/team/:team/editors/:userId",
  },
  removeTeamEditor: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/team/:team/editors/:userId",
  },
  teamPublisher: {
    method: "PUT",
    path: "/api/auth/:orgId/scope/team/:team/publishers/:userId",
  },
  removeTeamPublisher: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/team/:team/publishers/:userId",
  },
  documentEditors: {
    method: "GET",
    path: "/api/auth/:orgId/scope/document/:documentId/editors",
  },
  documentEditor: {
    method: "PUT",
    path: "/api/auth/:orgId/scope/document/:documentId/editors/:userId",
  },
  removeDocumentEditor: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/document/:documentId/editors/:userId",
  },
  documentPublishers: {
    method: "GET",
    path: "/api/auth/:orgId/scope/document/:documentId/publishers",
  },
  documentPublisher: {
    method: "PUT",
    path: "/api/auth/:orgId/scope/document/:documentId/publishers/:userId",
  },
  removeDocumentPublisher: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/document/:documentId/publishers/:userId",
  },
  grantCollectionTeam: {
    method: "PUT",
    path: "/api/auth/:orgId/scope/collection/:collection/teams/:team/:relation",
  },
  revokeCollectionTeam: {
    method: "DELETE",
    path: "/api/auth/:orgId/scope/collection/:collection/teams/:team/:relation",
  },
} as const;

/** What each read route answers — the half the client used to declare by cast. */
export const scopeResponseSchemas = {
  listCollections: scopeCatalogListSchema,
  listTeams: scopeCatalogListSchema,
  listBindings: collectionTeamBindingsSchema,
  listAgentBindings: collectionAgentBindingsSchema,
  teamMembers: teamMembersSchema,
  userAccess: teamUserAccessSchema,
  documentEditors: documentEditorsSchema,
  documentPublishers: documentEditorsSchema,
} as const;

/** Build a path from the table, encoding every parameter. */
export function scopePath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
