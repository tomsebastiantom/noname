import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { draftWritePermissionForDocumentType } from "./document-draft-permission";

describe("document draft permission", () => {
  it("keeps layout platform-owned and routes authored content types through content draft write", () => {
    expect(draftWritePermissionForDocumentType("layout")).toBe(PERMISSIONS.LAYOUT_DRAFT_WRITE);
    expect(draftWritePermissionForDocumentType("page")).toBe(PERMISSIONS.CONTENT_DRAFT_WRITE);
    expect(draftWritePermissionForDocumentType("product")).toBe(PERMISSIONS.CONTENT_DRAFT_WRITE);
  });
});
