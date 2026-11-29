import { describe, expect, it } from "vitest";
import { mergeActionHandlers, mergeRegistries } from "./catalog-merge";

const component = (label: string) => ({ label }) as never;

describe("mergeRegistries", () => {
  it("keeps the platform component when an extension collides without declaring it", () => {
    const result = mergeRegistries([
      { name: "platform", registry: { Pagination: component("platform") } },
      { name: "commerce", registry: { Pagination: component("commerce") } },
    ]);

    // Last-writer-wins silently replaced the platform control.
    expect(result.registry.Pagination).toMatchObject({ label: "platform" });
    expect(result.conflicts).toEqual([
      { key: "Pagination", keptFrom: "platform", ignoredFrom: "commerce" },
    ]);
  });

  it("replaces a component when the extension declares the override", () => {
    const result = mergeRegistries([
      { name: "platform", registry: { Pagination: component("platform") } },
      {
        name: "commerce",
        registry: { Pagination: component("commerce") },
        overrides: ["Pagination"],
      },
    ]);

    expect(result.registry.Pagination).toMatchObject({ label: "commerce" });
    expect(result.conflicts).toEqual([]);
  });

  it("adds extension-only components", () => {
    const result = mergeRegistries([
      { name: "platform", registry: { Hero: component("hero") } },
      { name: "commerce", registry: { ProductGrid: component("grid") } },
    ]);

    expect(Object.keys(result.registry).sort()).toEqual(["Hero", "ProductGrid"]);
  });
});

describe("mergeActionHandlers", () => {
  it("keeps the platform handler and reports the collision", () => {
    const result = mergeActionHandlers([
      { name: "platform", handlers: { submit: "platform" } },
      { name: "extension", handlers: { submit: "extension", "commerce.addToCart": "x" } },
    ]);

    expect(result.handlers).toMatchObject({
      submit: "platform",
      "commerce.addToCart": "x",
    });
    expect(result.conflicts).toEqual([
      { key: "submit", keptFrom: "platform", ignoredFrom: "extension" },
    ]);
  });

  it("honours a declared action override", () => {
    const result = mergeActionHandlers([
      { name: "platform", handlers: { submit: "platform" } },
      { name: "extension", handlers: { submit: "extension" }, overrides: ["submit"] },
    ]);

    expect(result.handlers.submit).toBe("extension");
    expect(result.conflicts).toEqual([]);
  });
});
