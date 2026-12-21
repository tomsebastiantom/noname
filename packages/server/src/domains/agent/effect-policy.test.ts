import { describe, expect, it } from "vitest";
import { argsHashOf, argsPreviewOf } from "./approval-call";
import { effectPolicyForToolCall } from "./effect-policy";

describe("AR-AA1 effect policy", () => {
  it("auto-runs reads and generate*Draft proposals", () => {
    expect(effectPolicyForToolCall({ tool: "readDocument", args: {} })).toBe("auto");
    expect(effectPolicyForToolCall({ tool: "generateLayoutDraft", args: { prompt: "x" } })).toBe(
      "auto",
    );
    expect(effectPolicyForToolCall({ tool: "generateTranslatedContentDraft", args: {} })).toBe(
      "auto",
    );
  });

  it("requires a per-call approval for every real external effect and live write", () => {
    expect(effectPolicyForToolCall({ tool: "nango_trigger", args: { integrationId: "x" } })).toBe(
      "approval",
    );
    expect(
      effectPolicyForToolCall({
        tool: "patchLayoutDraft",
        args: { layoutDocumentId: "doc-1", spec: {} },
      }),
    ).toBe("approval");
    expect(effectPolicyForToolCall({ tool: "updateDraftField", args: {} })).toBe("approval");
  });

  it("denies publishing and unknown tools, and fails closed on uninspectable args", () => {
    expect(effectPolicyForToolCall({ tool: "publish", args: {} })).toBe("deny");
    expect(effectPolicyForToolCall({ tool: "madeUpTool", args: {} })).toBe("deny");
    // A guarded effect whose args are not a plain record cannot be hashed/previewed safely.
    expect(effectPolicyForToolCall({ tool: "nango_trigger", args: null })).toBe("deny");
    expect(effectPolicyForToolCall({ tool: "nango_trigger", args: [] })).toBe("deny");
    // Reads/proposals keep their static class; their handler validates the args.
    expect(effectPolicyForToolCall({ tool: "readDocument", args: null })).toBe("auto");
  });
});

describe("AR-AA1 canonical args hash and preview", () => {
  it("is stable across object key order and distinguishes different args", () => {
    expect(argsHashOf({ b: 1, a: { d: 2, c: 3 } })).toBe(argsHashOf({ a: { c: 3, d: 2 }, b: 1 }));
    expect(argsHashOf({ a: 1 })).not.toBe(argsHashOf({ a: 2 }));
    expect(argsHashOf({ a: 1 })).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("redacts secret-like fields and bounds the preview", () => {
    const preview = argsPreviewOf({
      integrationId: "crm",
      token: "super-secret",
      nested: { authorization: "Bearer abc", note: "x".repeat(2_000) },
    });
    expect(preview.integrationId).toBe("crm");
    expect(preview.token).toBe("[redacted]");
    expect((preview.nested as Record<string, unknown>).authorization).toBe("[redacted]");
    expect(JSON.stringify(preview).length).toBeLessThanOrEqual(4_000);
    const huge = argsPreviewOf(
      Object.fromEntries(
        Array.from({ length: 40 }, (_, index) => [`field${index}`, "y".repeat(500)]),
      ),
    );
    expect(huge).toEqual({ truncated: true, preview: expect.any(String) });
  });
});
