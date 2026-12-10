import { describe, expect, it } from "vitest";
import { initialsFromIdentity, initialsTone } from "./initials";

/**
 * Owner decision #3 (2026-12-09): initials now, avatar upload later. The fallback must be deterministic — the same
 * person renders the same mark on every page and every reload — and must survive a null IdP name by falling back to
 * the email.
 */
describe("initialsFromIdentity", () => {
  it("takes the first letters of a display name's first and last word", () => {
    expect(initialsFromIdentity({ displayName: "Ada Lovelace", email: null })).toBe("AL");
  });

  it("handles a single-word name", () => {
    expect(initialsFromIdentity({ displayName: "Ada", email: null })).toBe("AD");
  });

  it("falls back to the email when the IdP has no name", () => {
    expect(initialsFromIdentity({ displayName: null, email: "shopper@example.com" })).toBe("SH");
  });

  it("is deterministic and safe with no identity at all", () => {
    expect(initialsFromIdentity({ displayName: null, email: null })).toBe("?");
    expect(initialsFromIdentity({ displayName: "  ", email: "" })).toBe("?");
  });
});

describe("initialsTone", () => {
  it("returns the same tone for the same seed", () => {
    expect(initialsTone("ada@example.com")).toBe(initialsTone("ada@example.com"));
  });

  it("spreads different seeds across the palette", () => {
    const tones = new Set(
      ["ada@example.com", "sam@example.com", "zoe@example.com", "kim@example.com"].map(
        initialsTone,
      ),
    );
    expect(tones.size).toBeGreaterThan(1);
  });
});
