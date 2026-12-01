import { describe, expect, it } from "vitest";
import { edgeSchemaResponseSchema, layoutSpecSchema, strictEdgeSchemaResponseSchema } from "./edge";

/** A representative response: every branch server can return must satisfy this shape. */
const response = {
  siteId: "org-1",
  layout: { type: "Page", props: { title: "Home" } },
  templateName: "home",
  renderAs: "standalone",
  shell: null,
  shellRef: null,
  flags: { sale: true },
  requestContext: { pageKey: "/", locale: "en-US" },
  experience: null,
  preview: null,
  previewMode: null,
  contentRef: "product:abc",
  dropped: [{ component: "SecretBlock", reason: "permission" }],
};

describe("edge schema response contract", () => {
  it("accepts a visitor response and a preview response", () => {
    expect(edgeSchemaResponseSchema.parse(response)).toMatchObject({ siteId: "org-1" });

    const preview = {
      ...response,
      previewMode: "preview",
      preview: { audienceKey: "recent_buyer", variantId: null, pageKey: "/" },
    };
    expect(edgeSchemaResponseSchema.parse(preview).previewMode).toBe("preview");
  });

  it("rejects a drifted shape instead of letting the client cast it", () => {
    expect(() => edgeSchemaResponseSchema.parse({ ...response, renderAs: "banner" })).toThrow();
    expect(() => edgeSchemaResponseSchema.parse({ ...response, previewMode: "draft" })).toThrow();
    const { dropped: _dropped, ...missing } = response;
    expect(() => edgeSchemaResponseSchema.parse(missing)).toThrow();
  });

  it("rejects a field the server adds, through the test-only strict variant", () => {
    // Production stays lenient on purpose: it parses real client responses, so strictness there would break a page the day
    // the server adds a field. The drift check uses the strict variant, which nothing but tests parse (CON-06).
    expect(() =>
      strictEdgeSchemaResponseSchema.parse({ ...response, experimentBucket: 3 }),
    ).toThrow(/unrecognized|Unrecognized/i);
    // And the production schema tolerates it, by design.
    expect(() =>
      edgeSchemaResponseSchema.parse({ ...response, experimentBucket: 3 }),
    ).not.toThrow();
  });

  it("gives a projected layout a shape", () => {
    // The payload stays free-form per element (it belongs to the catalogue), but "is it still a spec?" is answerable now.
    expect(
      layoutSpecSchema.safeParse({ root: "r", elements: { r: { type: "TextBase" } } }).success,
    ).toBe(true);
    expect(layoutSpecSchema.safeParse({ elements: {} }).success).toBe(false);
    expect(layoutSpecSchema.safeParse({ root: 42, elements: {} }).success).toBe(false);
  });

  it("keeps the spec payload free-form on purpose", () => {
    const parsed = edgeSchemaResponseSchema.parse({
      ...response,
      layout: { anything: ["goes", { here: true }] },
    });
    expect(parsed.layout).toEqual({ anything: ["goes", { here: true }] });
  });
});
