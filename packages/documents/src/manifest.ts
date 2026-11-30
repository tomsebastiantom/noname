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
  /** Content hash of the built catalog; a cache key on its own, so it is signed rather than trusted (EXT-02). */
  hash: string;
  /** Campaign/build version, or the release id when the catalog is release-projected. */
  version: number | string;
  /**
   * Detached Ed25519 signature over `(name, version, hash)` by the build service.
   *
   * The client verifies this against a pinned public key **before** registering the remote: a pack not signed by a
   * trusted key cannot be registered.
   */
  signature?: CatalogPackSignature;
}

export interface CatalogPackSignature {
  /** Key id from the signing vocabulary (`ed25519:<date>-<random>`). */
  keyId: string;
  /** Base64url Ed25519 signature over the canonical tuple. */
  value: string;
}
