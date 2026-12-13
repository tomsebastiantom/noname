/**
 * The last resort: words the *transport* may still produce.
 *
 * Everything a person reads belongs to the store's content document (for the login surface that is the `messages`
 * document in `login-form-labels.ts`). These strings exist only for the one case where wanting a document is
 * impossible — the request never got an answer, or the caller has no document at all — and they are deliberately
 * technical so nobody mistakes them for product copy.
 *
 * Nothing here may name a demo account, a dev port or a `pnpm` command: that class of text was F11 in the
 * 2026-11-27 dev-shortcut audit, and the string doubled as the auth sentinel, so editing it silently disabled a
 * redirect. Machine identity is a `code`; a sentence is content.
 */
export const TRANSPORT_FALLBACK = {
  /** A 401 with no usable body. The UI is expected to resolve `UNAUTHORIZED` to store copy first. */
  unauthorized: "Unauthorized",
  /** The request never reached the server (offline, DNS, refused connection). */
  unreachable: "Could not reach the server. Try again.",
  /** A lazily imported chunk failed to load. */
  editorChunkFailed: "This part of the page failed to load. Refresh to retry.",
  /** A failure with no envelope and no code the caller knows. */
  generic: "Something went wrong. Try again.",
} as const;

/**
 * Dev-machine hints, kept apart on purpose: they render only on a localhost host, and they instruct a developer
 * rather than address a person using the product. Tooling guidance must never enter a store's label bundle.
 */
export const DEV_ERROR_HINTS = {
  unreachable:
    "Could not reach the API. Run `pnpm dev:stack`, then sign in on a store host like yogastore.localhost:5173.",
  editorChunkFailed: "Editor bundle failed to load — refresh the page or restart `pnpm dev:stack`.",
} as const;
