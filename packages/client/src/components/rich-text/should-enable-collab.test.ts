import { describe, expect, it } from "vitest";
import { shouldEnableCollab } from "./use-rich-text-collab";

/**
 * The collab scope rule (2026-12-04). Before this, the rule was `Boolean(contentDocumentId && fieldKey)` — "the field knows its address" — so the admin
 * content forms opened a WebSocket and minted a collab ticket for a form nobody collaborates in. The rule is now opt-in by the SURFACE: the visual
 * editor asks, admin does not.
 */
describe("shouldEnableCollab", () => {
  it("stays off unless the surface opted in, even when the field is fully addressable", () => {
    // This is the regression: addressable is not the same as collaborative.
    expect(shouldEnableCollab({ contentDocumentId: "doc-1", fieldKey: "description" })).toBe(false);
    expect(
      shouldEnableCollab({ collab: false, contentDocumentId: "doc-1", fieldKey: "description" }),
    ).toBe(false);
  });

  it("opens for the surface that opted in", () => {
    expect(
      shouldEnableCollab({ collab: true, contentDocumentId: "doc-1", fieldKey: "description" }),
    ).toBe(true);
  });

  it("needs a real address: a missing or blank id/field keeps it off", () => {
    expect(shouldEnableCollab({ collab: true, fieldKey: "description" })).toBe(false);
    expect(
      shouldEnableCollab({ collab: true, contentDocumentId: null, fieldKey: "description" }),
    ).toBe(false);
    // A blank string is not an address; a truthiness check on the raw strings would have said yes.
    expect(shouldEnableCollab({ collab: true, contentDocumentId: "doc-1", fieldKey: "  " })).toBe(
      false,
    );
  });
});
