import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * UTF-8 read as Windows-1252 leaves tell-tale sequences. They are harmless to a computer and wrong to every
 * reader, and they accumulate one copy-paste at a time.
 *
 * The needles are built from code points so this file cannot trip its own guard; a test that genuinely needs the
 * bytes must do the same.
 */
const NEEDLES = [
  String.fromCodePoint(0xe2, 0x20ac), // the first two chars of the classic em-dash mojibake
  String.fromCodePoint(0xc3, 0xa2), // the "a-circumflex + cent" pair (0xC3 0xA2)
];

function offenders(): string[] {
  const found: string[] = [];
  for (const needle of NEEDLES) {
    try {
      const output = execFileSync("git", ["grep", "-n", "-F", needle, "--", "packages"], {
        encoding: "utf8",
      });
      found.push(...output.split("\n").filter(Boolean));
    } catch (cause) {
      // git grep exits 1 when there is no match — the passing case.
      if ((cause as { status?: number }).status !== 1) throw cause;
    }
  }
  return found;
}

describe("source encoding", () => {
  it("has no mojibake sequences in packages/", () => {
    expect(offenders()).toEqual([]);
  });
});
