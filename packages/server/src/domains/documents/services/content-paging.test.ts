import { describe, expect, it, vi } from "vitest";
import { createContentService } from "./content.service";

function service(listDocuments = vi.fn(async () => [])) {
  return {
    content: createContentService({
      listDocuments,
      findContentTypeByName: vi.fn(async () => null),
    } as never),
    listDocuments,
  };
}

describe("content list paging", () => {
  it("passes an explicit page through to storage", async () => {
    const { content, listDocuments } = service();

    await content.findByType("org-1", "page", { limit: 50, offset: 10 });

    expect(listDocuments).toHaveBeenCalledWith("org-1", {
      type: "page",
      limit: 50,
      offset: 10,
    });
  });

  it("does not invent a limit when the caller gives none", async () => {
    const { content, listDocuments } = service();

    await content.findByType("org-1", "page");

    // The adapter may still cap defensively, but the service must not pretend a page was requested.
    expect(listDocuments).toHaveBeenCalledWith("org-1", { type: "page" });
  });
});
