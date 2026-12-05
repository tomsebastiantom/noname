import { describe, expect, it } from "vitest";
import { specValueEqual } from "./spec-equal";

/**
 * The equality rule both the edit diff and the editor's dirty checks share (D6). It replaced
 * `JSON.stringify(a) === JSON.stringify(b)` on the server side, which serialized whole subtrees on
 * every keystroke and treated a reordered props object as an edit.
 */
describe("specValueEqual", () => {
  it("uses the reference fast path for unchanged branches", () => {
    const shared = { content: "same" };
    expect(specValueEqual({ props: shared }, { props: shared })).toBe(true);
  });

  it("treats key order as irrelevant, unlike JSON.stringify", () => {
    const a = { type: "TextBase", props: { content: "hi", variant: "h3" } };
    const b = { type: "TextBase", props: { variant: "h3", content: "hi" } };
    expect(JSON.stringify(a)).not.toBe(JSON.stringify(b));
    expect(specValueEqual(a, b)).toBe(true);
  });

  it("keeps array order significant", () => {
    expect(specValueEqual(["a", "b"], ["b", "a"])).toBe(false);
  });

  it("distinguishes a missing key from a key holding undefined", () => {
    expect(specValueEqual({ a: undefined }, {})).toBe(false);
  });

  it("is false across types and for null", () => {
    expect(specValueEqual(1, "1")).toBe(false);
    expect(specValueEqual(null, {})).toBe(false);
  });
});
