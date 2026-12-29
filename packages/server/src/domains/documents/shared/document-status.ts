import { ConflictError } from "../../../kernel/errors/domain-error";

export function isPublished(doc: { status: string }): boolean {
  return doc.status === "published";
}

/**
 * Archived documents are read-only until an explicit unarchive returns them to draft.
 * Every update/publish path calls this before touching the row so the API cannot bypass
 * the lifecycle the editor already hides.
 */
export function assertDocumentWritable(doc: { status: string }): void {
  if (doc.status === "archived") {
    throw new ConflictError(
      "Archived documents are read-only. Unarchive the document before editing or publishing it.",
      { status: "archived" },
    );
  }
}
