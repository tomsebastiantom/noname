import { describe, expect, it } from "vitest";
import { suggestPageAddress } from "./page-address-suggestion";

describe("suggestPageAddress", () => {
  it.each([
    ["Build a short landing page for a community pottery studio", "/community-pottery-studio"],
    ["Create a landing page about our community pottery studio.", "/community-pottery-studio"],
    ['Please make a simple page called "Community Pottery Studio"', "/community-pottery-studio"],
    ["Build a community pottery studio landing page", "/community-pottery-studio"],
    ["A spring promo landing page for the yoga store, French and English", "/yoga-store"],
    ["Create a page for the Crème Brûlée Café", "/creme-brulee-cafe"],
    ["Create a page called Arts & Crafts Studio", "/arts-and-crafts-studio"],
    ["Create a landing page for a yoga studio with a class schedule", "/yoga-studio"],
    ["Create a page for the studio's spring schedule", "/studio-spring-schedule"],
    ["Please create a simple website for a pottery class", "/pottery-class"],
    [
      "Please help me build a landing page for a community pottery studio",
      "/community-pottery-studio",
    ],
    ["Build me a landing page for a pickleball club", "/pickleball-club"],
  ])("suggests a safe path for %j", (prompt, expected) => {
    expect(suggestPageAddress(prompt)).toBe(expected);
  });

  it.each([
    "",
    "   ",
    "Build a short landing page",
    "Create a website",
    "Landing page for",
    "A page",
    "Make me something",
  ])("returns null when the subject is not clear: %j", (prompt) => {
    expect(suggestPageAddress(prompt)).toBeNull();
  });

  it("returns null when the caller reserves the suggested path", () => {
    expect(
      suggestPageAddress("Create a checkout page", { isReserved: (path) => path === "/checkout" }),
    ).toBeNull();
  });

  it("respects the word and character bounds at hyphen boundaries", () => {
    const suggestion = suggestPageAddress(
      "Build a landing page for the extremely talented community pottery and ceramics studio collective of downtown Springfield",
    );
    expect(suggestion).not.toBeNull();
    const slug = suggestion?.slice(1) ?? "";
    expect(slug.split("-")).toHaveLength(6);
    expect(slug.length).toBeLessThanOrEqual(60);
    expect(slug.endsWith("-")).toBe(false);
  });

  it("is deterministic for the same input and options", () => {
    const prompt = "Build a landing page for a community pottery studio";
    const options = { isReserved: () => false };
    expect(suggestPageAddress(prompt, options)).toBe(suggestPageAddress(prompt, options));
  });
});
