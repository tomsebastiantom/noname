/**
 * The last resort: words the *transport* may still produce.
 *
 * Everything a person reads belongs to the surface's own copy (for the login form that is the `messages` label
 * bundle). These strings exist only for the case where wanting a sentence is impossible — the request never got an
 * answer, or the caller has no surface at all — and they are deliberately technical so nobody mistakes them for
 * product copy.
 *
 * There is no dev/demo variant here on purpose. A dev host, a seed command or a port number is tooling guidance; it
 * belongs in the dev tooling and the docs, never in a bundle that ships to a store's visitors. Machine identity is a
 * `code`; a sentence is product copy.
 */
export const TRANSPORT_FALLBACK = {
  /** A 401 with no usable body. The UI is expected to resolve `UNAUTHORIZED` to its own copy first. */
  unauthorized: "Unauthorized",
  /** The request never reached the server (offline, DNS, refused connection). */
  unreachable: "Could not reach the server. Try again.",
  /** A lazily imported chunk failed to load. */
  editorChunkFailed: "This part of the page failed to load. Refresh to retry.",
  /** A failure with no envelope and no code the caller knows. */
  generic: "Something went wrong. Try again.",
} as const;
