import { describe, expect, it } from "vitest";
import { NotFoundError } from "../../../kernel/errors/domain-error";
import { documentRow, ORG } from "../test-helpers";
import {
  isAdminRegistryDocumentType,
  RESERVED_CONTENT_TYPE_NAMES,
} from "../validation/document-type-rules";
import { contentValidator } from "../validation/validator";
import { createContentService } from "./content.service";

/**
 * The reserved admin registry documents are written only by the platform-admin API. The generic
 * tenant content service must not read, rewrite, publish or delete them even when a caller in the
 * platform org happens to hold a content permission.
 */
describe("generic content service excludes the platform admin registry", () => {
  const adminPanel = documentRow("admin-panel-1", "admin_panel");
  const adminRoute = documentRow("admin-route-1", "admin_route");
  const storage = {
    findDocumentById: async (_orgId: string, id: string) =>
      id === adminPanel.id ? adminPanel : id === adminRoute.id ? adminRoute : null,
    listDocuments: async () => [adminPanel, adminRoute],
  };
  const content = createContentService(storage as never, contentValidator);

  it("reserves both document types as non-tenant content types", () => {
    expect(RESERVED_CONTENT_TYPE_NAMES).toContain("admin_panel");
    expect(RESERVED_CONTENT_TYPE_NAMES).toContain("admin_route");
    expect(isAdminRegistryDocumentType("admin_panel")).toBe(true);
    expect(isAdminRegistryDocumentType("admin_route")).toBe(true);
    expect(isAdminRegistryDocumentType("content")).toBe(false);
  });

  it("does not read an admin panel/route by id or resolve it as content", async () => {
    expect(await content.findById(ORG, adminPanel.id)).toBeNull();
    expect(await content.findById(ORG, adminRoute.id)).toBeNull();
    expect(await content.resolve(ORG, "admin_route", adminRoute.id, "en")).toBeNull();
    expect(await content.findByType(ORG, "admin_route")).toEqual([]);
    expect(await content.search(ORG, "admin_route", "anything")).toEqual([]);
    expect(await content.listPublished(ORG, "admin_panel", { locale: "en" })).toEqual([]);
  });

  it("refuses create, update, publish and delete for both admin types", async () => {
    for (const type of ["admin_panel", "admin_route"] as const) {
      await expect(content.create(ORG, type, {})).rejects.toBeInstanceOf(NotFoundError);
      await expect(content.updateById(ORG, type, adminRoute.id, {})).rejects.toBeInstanceOf(
        NotFoundError,
      );
      await expect(content.publish(ORG, type, adminRoute.id)).rejects.toBeInstanceOf(NotFoundError);
      await expect(content.deleteById(ORG, type, adminRoute.id, undefined)).rejects.toBeInstanceOf(
        NotFoundError,
      );
    }
  });

  it("the generic entries page is empty for a reserved admin type", async () => {
    const page = await content.listEntriesPage(ORG, "admin_route", { limit: 10, cursor: null });
    expect(page).toEqual({ items: [], nextCursor: null });
  });
});
