import { describe, expect, it } from "vitest";
import { edgeSchemaResponseSchema } from "./edge";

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

  it("rejects a field the server adds but the contract does not declare", () => {
    // A non-strict object stripped unknown keys, so this class of drift never failed anywhere (CON-06).
    expect(() => edgeSchemaResponseSchema.parse({ ...response, experimentBucket: 3 })).toThrow(
      /unrecognized|Unrecognized/i,
    );
  });

  it("keeps the spec payload free-form on purpose", () => {
    const parsed = edgeSchemaResponseSchema.parse({
      ...response,
      layout: { anything: ["goes", { here: true }] },
    });
    expect(parsed.layout).toEqual({ anything: ["goes", { here: true }] });
  });
});
