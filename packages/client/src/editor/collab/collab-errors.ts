/**
 * The Automerge document is known to this client but not available from the collab host yet.
 * Live collaboration is optional; callers classify this as unavailable instead of retrying forever
 * or calling `doc()` on a handle that is not ready.
 */
export class CollabDocumentUnavailableError extends Error {
  constructor() {
    super("Live collaboration is unavailable for this document.");
    this.name = "CollabDocumentUnavailableError";
  }
}
