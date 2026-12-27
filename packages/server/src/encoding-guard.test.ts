import { execFileSync } from "node:child_process";
import { closeSync, openSync, readSync } from "node:fs";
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

/**
 * A UTF-8 BOM (`EF BB BF`) at the start of a source file is invisible in most editors, breaks
 * `import`/shebang handling in some tooling and trips encoding-sensitive diffs. It is tripped by
 * ordinary copy-paste too, so it gets the same no-growth guard as mojibake (review round 2 P2-C;
 * the handful of pre-existing BOMs outside L1 were stripped in the same pass so the guard can be
 * absolute for `packages/`).
 */
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|md|css|sql|html|ya?ml)$/;

function bomOffenders(): string[] {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "packages"], { encoding: "utf8" });
  const files = listed
    .split("\0")
    .filter(Boolean)
    .filter((file) => TEXT_FILE.test(file));
  const found: string[] = [];
  for (const file of files) {
    let fd: number | undefined;
    try {
      fd = openSync(file, "r");
      const head = Buffer.alloc(3);
      const read = readSync(fd, head, 0, 3, 0);
      if (read === 3 && head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) found.push(file);
    } catch {
      // An unreadable or concurrently removed path is skipped by this guard.
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }
  return found;
}

describe("source encoding", () => {
  it("has no mojibake sequences in packages/", () => {
    expect(offenders()).toEqual([]);
  });

  it("has no UTF-8 BOMs in tracked packages/ files", () => {
    expect(bomOffenders()).toEqual([]);
  });
});
