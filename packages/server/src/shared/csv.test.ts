import { describe, expect, it } from "vitest";
import { CSV_BOM, csvCell, csvDocument, csvValue } from "./csv";

describe("CSV output (RFC-REPORTS-001 §6)", () => {
  it("quotes every cell and doubles embedded quotes", () => {
    expect(csvCell("plain")).toBe('"plain"');
    expect(csvCell('Ada, "the first"')).toBe('"Ada, ""the first"""');
    expect(csvCell("two\r\nlines")).toBe('"two\r\nlines"');
  });

  it("guards formula characters with a tab inside the quotes", () => {
    expect(csvCell("=SUM(1,1)")).toBe('"\t=SUM(1,1)"');
    expect(csvCell("+1")).toBe('"\t+1"');
    expect(csvCell("-1")).toBe('"\t-1"');
    expect(csvCell("@user")).toBe('"\t@user"');
    // A safe value is untouched.
    expect(csvCell("1")).toBe('"1"');
  });

  it("writes a BOM and CRLF rows", () => {
    const doc = csvDocument([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(doc.startsWith(CSV_BOM)).toBe(true);
    expect(doc).toBe(`${CSV_BOM}"a","b"\r\n"1","2"`);
  });

  it("stringifies stored values without losing arrays or consent objects", () => {
    expect(csvValue(null)).toBe("");
    expect(csvValue(["a", "b"])).toBe("a; b");
    expect(csvValue({ granted: true })).toBe("granted");
    expect(csvValue({ granted: false })).toBe("not granted");
    expect(csvValue({ nested: 1 })).toBe('{"nested":1}');
  });
});
