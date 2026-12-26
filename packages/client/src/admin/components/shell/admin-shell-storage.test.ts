// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { readClosedSections, readSidebarCollapsed } from "./admin-shell-storage";

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("admin shell preference storage", () => {
  it("falls back to expanded/open when reading a preference throws", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    expect(readSidebarCollapsed()).toBe(false);
    expect(readClosedSections().size).toBe(0);
  });
});
