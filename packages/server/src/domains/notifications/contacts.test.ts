import { describe, expect, it } from "vitest";
import { normalizeEmail, normalizePhone } from "./contacts";

describe("normalizeEmail", () => {
  it("lowercases and trims", () => {
    expect(normalizeEmail("  Jane.Doe@Example.COM ")).toBe("jane.doe@example.com");
  });

  it("rejects implausible values", () => {
    expect(normalizeEmail("")).toBeNull();
    expect(normalizeEmail("not-an-email")).toBeNull();
    expect(normalizeEmail("a@b")).toBeNull();
    expect(normalizeEmail(null)).toBeNull();
  });
});

describe("normalizePhone", () => {
  it("keeps digits and adds a country prefix", () => {
    expect(normalizePhone("+1 (416) 555-0123")).toBe("+14165550123");
    expect(normalizePhone("44 7946 0958")).toBe("+4479460958");
  });

  it("rejects too short or too long", () => {
    expect(normalizePhone("12345")).toBeNull();
    expect(normalizePhone("1234567890123456")).toBeNull();
    expect(normalizePhone(undefined)).toBeNull();
  });
});
