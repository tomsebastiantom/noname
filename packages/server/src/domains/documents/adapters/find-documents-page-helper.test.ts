import { describe, expect, it } from "vitest";
import type { DocumentDTO } from "../../../kernel/documents/ports";
import { StorageError } from "../../../kernel/errors/domain-error";
import { documentRow, memoryDocumentStorage, mockStorage, ORG } from "../test-helpers";

function astralStorage() {
  const keys = ["😀", "\uE000", "éclair", "zeta"];
  const docs: Record<string, DocumentDTO> = {};
  for (const [index, key] of keys.entries()) {
    const id = `doc-${index}`;
    docs[id] = {
      ...documentRow(id, "content"),
      key,
      data: { title: `Title ${index}` },
    };
  }
  return { storage: mockStorage(docs), ids: Object.keys(docs), keys };
}

describe("findDocumentsPage in-memory helper fidelity", () => {
  it("orders astral and high-BMP keys in C byte order across a page boundary", async () => {
    const { storage, ids, keys } = astralStorage();
    const expected = keys
      .slice()
      .sort((left, right) => Buffer.compare(Buffer.from(left, "utf8"), Buffer.from(right, "utf8")));
    const seen: string[] = [];
    let afterKey: string | null = null;
    let afterId: string | null = null;
    for (let guard = 0; guard < 10; guard += 1) {
      const page = await storage.findDocumentsPage(ORG, ids, { limit: 1, afterKey, afterId });
      seen.push(...page.map((row) => row.key));
      const last = page[page.length - 1];
      if (!last || page.length <= 1) break;
      afterKey = last.key;
      afterId = last.id;
    }
    expect(seen).toEqual(expected);
  });

  it.each([
    { afterKey: "zeta", afterId: null },
    { afterKey: null, afterId: "doc-0" },
  ])("rejects the half cursor %o like the Postgres adapter", async (cursor) => {
    const { storage } = astralStorage();
    await expect(
      storage.findDocumentsPage(ORG, ["doc-0"], { limit: 5, ...cursor }),
    ).rejects.toThrow(/afterKey and afterId together/);
    await expect(
      storage.findDocumentsPage(ORG, ["doc-0"], { limit: 5, ...cursor }),
    ).rejects.toBeInstanceOf(StorageError);

    const memory = memoryDocumentStorage();
    await memory.storage.createDocument({
      orgId: ORG,
      type: "content",
      key: "zeta",
      data: {},
    });
    await expect(
      memory.storage.findDocumentsPage(ORG, ["doc-1"], { limit: 5, ...cursor }),
    ).rejects.toThrow(/afterKey and afterId together/);
  });
});
