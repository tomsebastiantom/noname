import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { childAxisOf, flowsHorizontally, propAliasesOf } from "./capabilities";

/**
 * CAT-07: the editor tested `parent.type === "GridBase"` in three places to decide the drag axis — a name the catalogue
 * knows and the editor should not have to. Renaming the block would have changed drag behaviour instead of breaking a
 * compile.
 */
describe("child axis capability", () => {
  it("is declared by the containers", () => {
    expect(childAxisOf("GridBase")).toBe("horizontal");
    // A stack's axis comes from its props, so it declares that rather than a fixed direction.
    expect(childAxisOf("StackBase")).toBe("from-props");
  });

  it("is absent for blocks that hold no children", () => {
    expect(childAxisOf("TextBase")).toBeNull();
    expect(childAxisOf("NotARealBlock")).toBeNull();
    expect(childAxisOf(null)).toBeNull();
  });

  it("reads a stack's declared direction", () => {
    expect(flowsHorizontally("StackBase", { direction: "row" })).toBe(true);
    expect(flowsHorizontally("StackBase", { direction: "column" })).toBe(false);
    expect(flowsHorizontally("GridBase", {})).toBe(true);
    expect(flowsHorizontally("TextBase", {})).toBe(false);
  });

  it("leaves no name branch in the drop logic", () => {
    const dropUtils = readFileSync(
      "packages/client/src/editor/components/canvas/drop-utils.ts",
      "utf8",
    );

    expect(dropUtils).not.toContain('"GridBase"');
    expect(dropUtils).toContain("flowsHorizontally");
  });

  it("declares a block's legacy prop names instead of letting a consumer hard-code them", () => {
    // CAT-07: a normalizer used to test `type === "TextBase"` and rename `text` itself. The knowledge moves with the block.
    expect(propAliasesOf("TextBase")).toEqual({ text: "content" });
    expect(propAliasesOf("StackBase")).toEqual({});
    expect(propAliasesOf(null)).toEqual({});
  });
});
