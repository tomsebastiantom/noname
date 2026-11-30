import { describe, expect, it } from "vitest";
import { adminComponentSchemas } from "./admin-components";
import { commerceComponentSchemas } from "./commerce";
import type { HeroProps } from "./commerce-props";

/**
 * CAT-02: a component's prop shape existed in two or three places that could disagree — and did (`ctaLabel`/`ctaText`,
 * `AdminShell.description` optional vs required-nullable). The schema is the source of truth; these assertions hold the
 * derived types to it.
 */
describe("schema-derived component types", () => {
  it("derives the hero props from the live schema", () => {
    const parsed = commerceComponentSchemas.Hero.props.parse({
      title: "Spring",
      subtitle: null,
      image: null,
      imageAlt: null,
      ctaText: "Shop",
      ctaAction: null,
    }) as HeroProps;

    // The drift was a prop that existed in one copy and not the other.
    expect(parsed.ctaText).toBe("Shop");
    expect(Object.keys(parsed).sort()).toEqual(
      ["ctaAction", "ctaText", "image", "imageAlt", "subtitle", "title"].sort(),
    );
  });

  it("keeps the dead copy's spelling out of the contract", () => {
    const schema = commerceComponentSchemas.Hero.props;
    expect(schema.safeParse({ title: "x", ctaLabel: "Shop" }).success).toBe(false);
  });

  it("lets the compiler see the admin shell's required fields", () => {
    // `description` is required-nullable in the schema (the hand-written renderer type made it optional).
    const minimal = adminComponentSchemas.AdminShell.props.safeParse({});
    expect(minimal.success).toBe(false);
  });
});
