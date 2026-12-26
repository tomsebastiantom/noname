import { type AuthActor, PERMISSIONS } from "@noname/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({ hasDocumentEditGrant: vi.fn() }));

vi.mock("../../kernel/auth/document-edit", () => ({
  hasDocumentEditGrant: hoisted.hasDocumentEditGrant,
}));

import { canEditLayoutDocument } from "./layout-access";

const layout = {
  id: "doc-1",
  orgId: "org-1",
  type: "layout",
  collectionId: "collection-1",
};

const actor: AuthActor = {
  type: "human",
  userId: "editor-1",
  permissions: [PERMISSIONS.LAYOUT_DRAFT_WRITE],
};

function storage() {
  return {
    findDocumentById: vi.fn(async () => layout),
    findCollectionSlug: vi.fn(async () => "marketing"),
  };
}

describe("layout collab access", () => {
  beforeEach(() => {
    hoisted.hasDocumentEditGrant.mockReset();
  });

  it("uses the shared document-edit grant for a folder-backed layout", async () => {
    hoisted.hasDocumentEditGrant.mockResolvedValue(true);
    const authorization = {} as never;

    await expect(
      canEditLayoutDocument(authorization, storage() as never, "org-1", "doc-1", actor),
    ).resolves.toBe(true);

    expect(hoisted.hasDocumentEditGrant).toHaveBeenCalledWith(
      authorization,
      expect.anything(),
      { id: "doc-1", collectionSlug: "marketing" },
      "org-1",
    );
  });

  it("still requires layout draft-write permission and a layout row in the org", async () => {
    const storagePort = storage();
    await expect(
      canEditLayoutDocument({} as never, storagePort as never, "org-1", "doc-1", {
        ...actor,
        permissions: [],
      }),
    ).resolves.toBe(false);
    expect(hoisted.hasDocumentEditGrant).not.toHaveBeenCalled();
    expect(storagePort.findDocumentById).not.toHaveBeenCalled();
  });
});
