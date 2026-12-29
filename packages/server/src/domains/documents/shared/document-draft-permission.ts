import { PERMISSIONS, type PermissionKey } from "@noname/auth";

/**
 * Draft-write permission for a stored document type used by the generic trust routes. `layout` is
 * the only platform-owned draft surface there; authored content types (`page` included) go through
 * ContentEntryAdmin and its `CONTENT_DRAFT_WRITE` authority.
 */
export function draftWritePermissionForDocumentType(type: string): PermissionKey {
  switch (type) {
    case "layout":
      return PERMISSIONS.LAYOUT_DRAFT_WRITE;
    default:
      return PERMISSIONS.CONTENT_DRAFT_WRITE;
  }
}
