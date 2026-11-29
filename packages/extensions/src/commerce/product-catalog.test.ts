import { beforeEach, describe, expect, it } from "vitest";
import {
  cachedProductCount,
  cacheProduct,
  clearProductCache,
  getCachedProduct,
} from "./product-catalog";

function product(id: string) {
  return { productId: id, title: `Product ${id}`, price: 10 };
}

beforeEach(() => {
  clearProductCache();
});

describe("product cache bounds", () => {
  it("never grows past its limit", () => {
    for (let i = 0; i < 600; i++) cacheProduct(product(`p-${i}`));

    // An unbounded Map grew with every product a long-lived tab ever saw.
    expect(cachedProductCount()).toBe(500);
  });

  it("evicts the least recently used entry, not the newest", () => {
    for (let i = 0; i < 500; i++) cacheProduct(product(`p-${i}`));
    // Touch the oldest so it becomes the most recently used.
    expect(getCachedProduct("p-0")).toBeDefined();
    cacheProduct(product("p-new"));

    expect(getCachedProduct("p-0")).toBeDefined();
    expect(getCachedProduct("p-1")).toBeUndefined();
    expect(getCachedProduct("p-new")).toBeDefined();
  });

  it("updates an existing product without growing", () => {
    cacheProduct(product("p-0"));
    cacheProduct({ ...product("p-0"), title: "Renamed" });

    expect(cachedProductCount()).toBe(1);
    expect(getCachedProduct("p-0")?.title).toBe("Renamed");
  });
});
