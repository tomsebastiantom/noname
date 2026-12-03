/**
 * Which remote extension packs a boot manifest asks the client to load (EXT-01).
 *
 * Extracted so the answer is testable without booting the loader: the loader pulls the module-federation runtime, the extension host and the registry, which is both
 * slow and impossible to exercise in a unit test. The *rule* is one line, and it is the line the decision is about — "the client registers no remote extension in the
 * default configuration" — so it lives where a test can state it cheaply.
 *
 * The server composes no `private` payload while extensions are disabled by decision; this function is what makes the consequence explicit at the client boundary.
 */
export interface RemotePack {
  name: string;
  url: string;
  hash: string;
  version: string | number;
}

/** The remote packs a manifest asks for. Empty for the default configuration, which is every manifest the server sends today. */
export function remotePacksFor(manifest: { private?: RemotePack | null }): readonly RemotePack[] {
  return manifest.private ? [manifest.private] : [];
}
