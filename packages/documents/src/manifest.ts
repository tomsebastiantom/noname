/**
 * The tenant catalog manifest's remote-entry wire shape (RFC-CLEANUP-001).
 *
 * Used by: @noname/client (the loader), @noname/server (the manifest store and endpoint).
 * It lives here because `@noname/documents` owns the wire types both runtimes share; `@noname/shared`
 * explicitly excludes DTOs.
 */
export interface CatalogManifestRemote {
  name: string;
  url: string;
  hash: string;
  /** Campaign/build version, or the release id when the catalog is release-projected. */
  version: number | string;
}
