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

/** Build a path from the table, encoding every parameter. */
export function scopePath(route: { path: string }, params: Record<string, string>): string {
  return Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
}
