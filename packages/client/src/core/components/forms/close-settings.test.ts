import { describe, expect, it } from "vitest";
import { closeAfterFromInput, closeAtFromLocal, localFromCloseAt } from "./close-settings";

/**
 * The closed page's settings conversions (RFC-FORM-003 §5.3).
 *
 * The bug these prevent is timezone-shaped: the setting is an instant, the picker is local, and a conversion that
 * forgets one of them closes the form at the wrong hour — or, worse, stores an `Invalid Date` and fails the save
 * without naming the field.
 */
describe("closeAt conversions", () => {
  it("round-trips a local picker value through the stored instant", () => {
    const local = "2026-12-24T18:30";
    const iso = closeAtFromLocal(local);
    expect(iso).not.toBeNull();
    // The instant is the local time the operator picked, and the control renders it back unchanged.
    expect(new Date(iso ?? "").getTime()).toBe(new Date(local).getTime());
    expect(localFromCloseAt(iso)).toBe(local);
  });

  it("treats a cleared control as no date", () => {
    expect(closeAtFromLocal("")).toBeNull();
    expect(closeAtFromLocal(null)).toBeNull();
    expect(localFromCloseAt(null)).toBe("");
    expect(localFromCloseAt("")).toBe("");
  });

  it("refuses a value the picker cannot have produced instead of storing an Invalid Date", () => {
    expect(closeAtFromLocal("next tuesday")).toBeNull();
    expect(localFromCloseAt("not-an-instant")).toBe("");
  });

  it("trims seconds, which the control does not show", () => {
    const iso = "2026-12-24T18:30:45.123Z";
    expect(localFromCloseAt(iso)).toMatch(/^2026-12-2[34]T\d{2}:\d{2}$/);
    expect(localFromCloseAt(iso)).not.toContain("45");
  });
});

describe("closeAfter input", () => {
  it("reads a whole positive number, and empty as no cap", () => {
    expect(closeAfterFromInput("40")).toBe(40);
    expect(closeAfterFromInput(" 0 ")).toBeNull();
    expect(closeAfterFromInput("-3")).toBeNull();
    expect(closeAfterFromInput("2.5")).toBeNull();
    expect(closeAfterFromInput("")).toBeNull();
  });
});
