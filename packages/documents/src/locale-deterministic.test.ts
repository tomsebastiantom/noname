import { describe, expect, it } from "vitest";
import { resolveFieldLabel } from "./form-text";
import { pickLocalizedValue } from "./locale";

describe("pickLocalizedValue fallback", () => {
  it("prefers the base language over an arbitrary locale", () => {
    const map = { fr: "salut", en: "hello" };

    expect(pickLocalizedValue(map, "en-GB", "it-IT")).toBe("hello");
  });

  it("returns no value when neither the requested, parent, nor default locale exists", () => {
    const first = { zz: "z", aa: "a" };
    const second = { aa: "a", zz: "z" };

    expect(pickLocalizedValue(first, "fr", "de")).toBeUndefined();
    expect(pickLocalizedValue(second, "fr", "de")).toBeUndefined();
  });

  it("keeps exact and default matches ahead of the fallback", () => {
    expect(pickLocalizedValue({ fr: "salut", "en-US": "hi" }, "fr", "en-US")).toBe("salut");
    expect(pickLocalizedValue({ fr: "salut", "en-US": "hi" }, "es", "en-US")).toBe("hi");
  });
});

describe("resolveFieldLabel fallback", () => {
  it("falls back to the first non-empty label in sorted order", () => {
    expect(resolveFieldLabel({ zz: "  ", aa: "Adresse" }, "fr", "en")).toBe("Adresse");
    expect(resolveFieldLabel({ aa: "Adresse", zz: "Zusatz" }, "fr", "en")).toBe("Adresse");
  });
});
