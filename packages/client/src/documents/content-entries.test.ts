import { plainTextToRichTextDocument, serializeRichTextFieldValue } from "@noname/documents";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isEditableField, saveContentEntry, splitSavePayload } from "../documents/content-entries";

describe("content-entries richText", () => {
  const schema = {
    fields: [
      {
        key: "description",
        type: "richText" as const,
        required: false,
        isLocalizable: true,
        label: "Description",
      },
    ],
  };

  it("includes richText in editable fields", () => {
    expect(isEditableField("richText")).toBe(true);
  });

  it("parses richText JSON in splitSavePayload", () => {
    const doc = plainTextToRichTextDocument("Hello");
    const { localizable } = splitSavePayload(
      { description: serializeRichTextFieldValue(doc) },
      schema,
    );
    expect(localizable.description).toEqual(doc);
  });
});

/**
 * DEF-WALKH-1's client half: the entry editor saves a `page` entry through the generic content contract
 * (`PUT /api/documents/:type/:id` with `type = "page"`). The route collision was server-side; this pins that the
 * caller still uses that URL, so the fix keeps the client unchanged and a future "rename the content path" cannot
 * silently move the page save onto the page-tree resource.
 */
describe("saveContentEntry for a page entry", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses PUT /api/documents/page/:id, the generic content update", async () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({
          url: String(url),
          method: (init.method ?? "GET").toUpperCase(),
          body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
        });
        return new Response(
          JSON.stringify({
            data: {
              id: "4f1a698b-da6a-4cc4-84eb-024fe80148b9",
              orgId: "org-1",
              type: "page",
              key: "4f1a698b-da6a-4cc4-84eb-024fe80148b9",
              version: 1,
              revision: 2,
              schemaVersion: 1,
              segment: "default",
              environment: "live",
              snapshotId: null,
              status: "draft",
              baseVersion: null,
              data: { title: { "en-US": "Welcome" } },
              meta: {},
              collectionId: null,
              createdAt: "2026-12-16T00:00:00.000Z",
              updatedAt: "2026-12-16T00:00:00.000Z",
            },
          }),
          { status: 200 },
        );
      }),
    );

    await saveContentEntry({
      contentType: "page",
      id: "4f1a698b-da6a-4cc4-84eb-024fe80148b9",
      schema: {
        fields: [
          { key: "title", type: "text", required: false, isLocalizable: true, label: "Title" },
        ],
      },
      values: { title: "Welcome" },
    });

    expect(calls).toEqual([
      {
        url: "/api/documents/page/4f1a698b-da6a-4cc4-84eb-024fe80148b9?locale=en-US",
        method: "PUT",
        body: { title: "Welcome" },
      },
    ]);
  });
});
