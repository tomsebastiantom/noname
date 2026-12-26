import { z } from "zod";
import { cursorPageSchema } from "./pagination";

/** A collection or team as the scope surface lists it (CON-01's other half: these used to be casts). */
export const scopeCatalogEntrySchema = z.object({
  id: z.string().optional(),
  slug: z.string(),
  label: z.string(),
  parentId: z.string().nullable().optional(),
});

export const collectionTeamBindingSchema = z.object({
  collection: z.string(),
  team: z.string(),
  editors: z.boolean(),
  publishers: z.boolean(),
});

export const collectionAgentBindingSchema = z.object({
  collection: z.string(),
  agent: z.string(),
});

export const teamMemberEntrySchema = z.object({
  userId: z.string(),
  editors: z.boolean(),
  publishers: z.boolean(),
});

/** A person holding a slot on a document or team: the scope surface returns "User" tuples. */
export const documentEditorSchema = z.object({ type: z.literal("User"), id: z.string() });

/**
 * One entry of a person's read-only content access.
 *
 * The endpoint used to return two independent arrays, which could grow without bound. It now returns
 * one server-ordered stream of typed entries, ordered by `kind` (teams, then collections, then
 * directly granted documents) and then `slug`; direct documents carry their document `id` so two
 * documents with the same key still have a total, stable order. The cursor carries that position.
 */
export const teamUserAccessEntrySchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("team"),
    slug: z.string(),
    label: z.string(),
  }),
  z.object({
    kind: z.literal("collection"),
    id: z.string(),
    slug: z.string(),
    label: z.string(),
    parentId: z.string().nullable().optional(),
  }),
  z.object({
    kind: z.literal("document"),
    id: z.string(),
    slug: z.string(),
    label: z.string(),
  }),
]);

export const teamUserAccessPageSchema = cursorPageSchema(teamUserAccessEntrySchema);
export type TeamUserAccessEntry = z.infer<typeof teamUserAccessEntrySchema>;

/** One cursor page of each scope collection. All cursors bind the endpoint kind and normalized query. */
export const scopeCollectionsPageSchema = cursorPageSchema(scopeCatalogEntrySchema);
export const scopeTeamsPageSchema = cursorPageSchema(scopeCatalogEntrySchema);
export const collectionTeamBindingsPageSchema = cursorPageSchema(collectionTeamBindingSchema);
export const collectionAgentBindingsPageSchema = cursorPageSchema(collectionAgentBindingSchema);
export const teamMembersPageSchema = cursorPageSchema(teamMemberEntrySchema);
export const documentEditorsPageSchema = cursorPageSchema(documentEditorSchema);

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
  listCollections: scopeCollectionsPageSchema,
  listTeams: scopeTeamsPageSchema,
  listBindings: collectionTeamBindingsPageSchema,
  listAgentBindings: collectionAgentBindingsPageSchema,
  teamMembers: teamMembersPageSchema,
  userAccess: teamUserAccessPageSchema,
  documentEditors: documentEditorsPageSchema,
  documentPublishers: documentEditorsPageSchema,
} as const;

/** Build a path from the table, encoding every parameter. */
export function scopePath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
