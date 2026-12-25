import { describe, expect, it } from "vitest";
import { fillLabelTemplate } from "./label-template";

describe("fillLabelTemplate", () => {
  it("fills placeholders in one pass without treating values as templates or replacement syntax", () => {
    expect(
      fillLabelTemplate("Requested by {actor} · {when}", {
        actor: "A $& {when}",
        when: "today",
      }),
    ).toBe("Requested by A $& {when} · today");
  });
});
