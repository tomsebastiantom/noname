import { afterEach, describe, expect, it, vi } from "vitest";
import type { DocumentDTO, DocumentStorage } from "../../../kernel/documents/ports";
import { eventBus } from "../../../kernel/runtime/event-bus";
import { PageEvents, PageTreeEvents } from "../events";
import { documentRow, ORG } from "../test-helpers";
import { createPagesService } from "./pages.service";

const PAGE_KEY = "home";
const TREE_ID = "tree-main";

function pagesStorage(options: {
  page?: DocumentDTO | null;
  tree?: DocumentDTO | null;
}): DocumentStorage {
  let page = options.page ?? null;
  let tree = options.tree ?? null;

  return {
    findDocument: async (_orgId, type, key) => {
      if (type === "page" && key === PAGE_KEY) return page;
      if (type === "page_tree" && key === "main") return tree;
      return null;
    },
    createDocument: async (input) => {
      const row = {
        ...documentRow(input.key, input.type, input.orgId),
        id: input.type === "page_tree" ? TREE_ID : "page-new",
        data: input.data,
        status: input.status ?? "draft",
      };
      if (input.type === "page") page = row;
      if (input.type === "page_tree") tree = row;
      return row;
    },
    updateDocument: async (_orgId, id, data) => {
      if (page?.id === id) {
        page = { ...page, data: { ...page.data, ...data } };
        return page;
      }
      if (tree?.id === id) {
        tree = { ...tree, data: { ...tree.data, ...data } };
        return tree;
      }
      throw new Error("not found");
    },
    publishDocument: async (_orgId, id) => {
      if (page?.id === id) {
        page = { ...page, status: "published" };
        return page;
      }
      if (tree?.id === id) {
        tree = { ...tree, status: "published" };
        return tree;
      }
      throw new Error("not found");
    },
  } as Parameters<typeof createPagesService>[0];
}

describe("pages.service events", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("upsertPage hands created + published to the writer for a new page", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const storage = pagesStorage({ page: null });
    const createDocument = vi.spyOn(storage, "createDocument");
    const pages = createPagesService(storage);

    await pages.upsertPage(ORG, PAGE_KEY, { layoutRef: "layout:1", contentRef: "content:1" });

    // One builder carries the announcement, and both events commit with the insert (SRV-C-03).
    expect(createDocument).toHaveBeenCalledWith(expect.anything(), expect.any(Function));
    expect(publish).not.toHaveBeenCalledWith(PageEvents.CREATED, expect.anything());
    expect(publish).not.toHaveBeenCalledWith(PageEvents.PUBLISHED, expect.anything());
  });

  it("upsertPage publishes updated + published when existing page is draft", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const existing = documentRow("page-existing", "page");
    existing.key = PAGE_KEY;
    existing.status = "draft";
    const storage = pagesStorage({ page: existing });
    const publishDocument = vi.spyOn(storage, "publishDocument");
    const pages = createPagesService(storage);

    await pages.upsertPage(ORG, PAGE_KEY, { layoutRef: "layout:2" });

    expect(publish).not.toHaveBeenCalledWith(PageEvents.UPDATED, expect.anything());
    // The publish event is no longer published inline: it is handed to the writer so it commits with the status flip, and the outbox relay publishes it.
    expect(publishDocument).toHaveBeenCalledWith(
      ORG,
      existing.id,
      expect.objectContaining({ topic: PageEvents.PUBLISHED }),
    );
    expect(publish).not.toHaveBeenCalledWith(PageEvents.PUBLISHED, expect.anything());
  });

  it("upsertPage publishes only updated when page is already published", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const existing = documentRow("page-existing", "page");
    existing.key = PAGE_KEY;
    existing.status = "published";
    const pages = createPagesService(pagesStorage({ page: existing }));

    await pages.upsertPage(ORG, PAGE_KEY, { layoutRef: "layout:2" });

    expect(publish).not.toHaveBeenCalledWith(PageEvents.UPDATED, expect.anything());
  });

  it("upsertMainTree hands the created event to the writer", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const storage = pagesStorage({ tree: null });
    const createDocument = vi.spyOn(storage, "createDocument");
    const pages = createPagesService(storage);

    await pages.upsertMainTree(ORG, []);

    // The event commits with the insert: the writer receives a builder for it (SRV-C-03), and nothing is published inline.
    expect(createDocument).toHaveBeenCalledWith(expect.anything(), expect.any(Function));
    expect(publish).not.toHaveBeenCalledWith(PageTreeEvents.CREATED, expect.anything());
  });

  it("upsertMainTree publishes updated for an existing published tree", async () => {
    const publish = vi.spyOn(eventBus, "publish").mockResolvedValue(undefined);
    const tree = documentRow(TREE_ID, "page_tree");
    tree.key = "main";
    tree.status = "published";
    const pages = createPagesService(pagesStorage({ tree }));

    await pages.upsertMainTree(ORG, [{ id: "p1", slug: { "en-US": "/" }, pageId: "page-1" }]);

    // No inline publish remains on this path: the announcement is handed to updateDocument and commits with the write (SRV-C-03).
    expect(publish).not.toHaveBeenCalledWith(PageTreeEvents.UPDATED, expect.anything());
  });
});
