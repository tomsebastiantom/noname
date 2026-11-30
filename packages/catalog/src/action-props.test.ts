import { describe, expect, it } from "vitest";
import { commerceComponentSchemas } from "./commerce";
import { catalogActionProps } from "./index";

/**
 * CAT-05: a definition had no way to say "this prop names an action", so each consumer re-guessed the convention —
 * the projector read `props.action`, the editor trusted a `…Action` suffix, and eval read `props.action`. A CTA that
 * emits through `ctaAction` was invisible to two of the three.
 */
describe("declared action props", () => {
  it("names the Hero's CTA prop", () => {
    expect(catalogActionProps("Hero")).toEqual(["ctaAction"]);
  });

  it("returns nothing for a component that declares none", () => {
    expect(catalogActionProps("ProductCard")).toEqual([]);
    expect(catalogActionProps("no-such-component")).toEqual([]);
  });

  it("declares a prop the schema actually has", () => {
    const props = commerceComponentSchemas.Hero.props;
    const shape = props.shape as Record<string, unknown>;

    for (const key of catalogActionProps("Hero")) {
      expect(shape).toHaveProperty(key);
    }
  });
});
