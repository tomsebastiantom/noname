/**
 * The folder-select value and back. A blank select means "no folder", and both directions are used by admin forms and by the action layer that seeds them,
 * so the pair lives here rather than inside the feature that renders the select.
 */
export function formatCollectionId(collectionId: string | null | undefined): string {
  return collectionId ?? "";
}

/** Parse a folder-select value — an empty string clears the folder. */
export function parseCollectionId(value: string): string | null {
  const id = value.trim();
  return id.length > 0 ? id : null;
}
