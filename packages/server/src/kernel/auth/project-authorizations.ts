/**
 * The platform-role lookup other domains need (SRV-C-08).
 *
 * A port, not an adapter: the edge domain projects permissions from these rows, and it must be able to name that need without importing the auth domain's ZITADEL
 * client. The composition root supplies the implementation.
 */
export interface ProjectAuthorizationRow {
  user?: { id?: string };
  roles?: { key?: string }[];
}

export interface ProjectAuthorizationsPort {
  listProjectAuthorizations(orgId: string, projectId: string): Promise<ProjectAuthorizationRow[]>;
}
