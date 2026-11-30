import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * UTF-8 read as Windows-1252 leaves tell-tale sequences ("â€”" for "—", "Ã¢" for "â"). They are harmless to a
 * computer and wrong to every reader, and they accumulate one copy-paste at a time.
 *
 * This guard keeps the tree clean; if a test genuinely needs the bytes, write them as escapes (`\u00e2`) so the
 * literal does not appear.
 */
describe("source encoding", () => {
  it("has no mojibake sequences in packages/", () => {
    let output = "";
    try {
      output = execFileSync("git", ["grep", "-n", "â€\\|Ã¢", "--", "packages"], {
        encoding: "utf8",
      });
    } catch (cause) {
      // git grep exits 1 when there is no match — the passing case.
      if ((cause as { status?: number }).status !== 1) throw cause;
    }

    expect(output.split("\n").filter(Boolean)).toEqual([]);
  });
});
