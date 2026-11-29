import { describe, expect, it } from "vitest";
import { specProps } from "./catalog-props";

describe("specProps", () => {
  it("flattens config and labels", () => {
    expect(specProps({ a: 1 }, { b: 2 })).toEqual({ a: 1, b: 2 });
  });

  it("rejects a key defined in both sides", () => {
    expect(() =>
      specProps({ providers: ["google"] }, { providers: { google: "Continue" } }),
    ).toThrow(/providers defined in both config and labels/);
  });
});
