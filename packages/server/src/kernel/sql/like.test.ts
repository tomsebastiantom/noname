import { describe, expect, it } from "vitest";
import { containsLikePattern, escapeLikeLiteral } from "./like";

describe("LIKE literal escaping", () => {
  it("escapes percent, underscore and backslash so search text stays literal", () => {
    expect(escapeLikeLiteral("50%_off\\shoes")).toBe("50\\%\\_off\\\\shoes");
    expect(containsLikePattern("50%_off\\shoes")).toBe("%50\\%\\_off\\\\shoes%");
  });

  it("keeps ordinary search text as a plain contains pattern", () => {
    expect(escapeLikeLiteral("ada@example.com")).toBe("ada@example.com");
    expect(containsLikePattern("ada@example.com")).toBe("%ada@example.com%");
  });
});
