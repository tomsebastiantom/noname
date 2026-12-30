import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

/**
 * UTF-8 read as Windows-1252 leaves tell-tale sequences. They are harmless to a computer and wrong to every
 * reader, and they accumulate one copy-paste at a time.
 *
 * The needles are built from code points so this file cannot trip its own guard; a test that genuinely needs the
 * bytes must do the same. The scan reads each tracked text file once and searches it in memory; the previous
 * version spawned two full `git grep` scans, which timed out under full-suite parallel load.
 */
const NEEDLES = [
  String.fromCodePoint(0xe2, 0x20ac), // the first two chars of the classic em-dash mojibake
  String.fromCodePoint(0xc3, 0xa2), // the "a-circumflex + cent" pair (0xC3 0xA2)
];
const NEEDLE_BYTES = NEEDLES.map((needle) => Buffer.from(needle, "utf8"));

/**
 * A UTF-8 BOM (`EF BB BF`) at the start of a source file is invisible in most editors, breaks
 * `import`/shebang handling in some tooling and trips encoding-sensitive diffs. It is tripped by
 * ordinary copy-paste too, so it gets the same no-growth guard as mojibake (review round 2 P2-C;
 * the handful of pre-existing BOMs outside L1 were stripped in the same pass so the guard can be
 * absolute for `packages/`).
 */
const TEXT_FILE = /\.(ts|tsx|mts|cts|js|mjs|cjs|json|md|css|sql|html|ya?ml)$/;

function lineNumber(data: Buffer, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i += 1) {
    if (data[i] === 0x0a) line += 1;
  }
  return line;
}

let mojibakeOffenders: string[] = [];
let bomOffenders: string[] = [];

beforeAll(() => {
  const listed = execFileSync("git", ["ls-files", "-z", "--", "packages"], { encoding: "utf8" });
  // Mojibake is checked in every tracked file under packages/ (the pre-existing `git grep`
  // scope); the BOM check keeps the text-file extension scope it had before.
  const files = listed.split("\0").filter(Boolean);
  const mojibake: string[] = [];
  const boms: string[] = [];
  for (const file of files) {
    let data: Buffer;
    try {
      data = readFileSync(file);
    } catch {
      // An unreadable or concurrently removed path is skipped by this guard.
      continue;
    }
    if (
      TEXT_FILE.test(file) &&
      data.length >= 3 &&
      data[0] === 0xef &&
      data[1] === 0xbb &&
      data[2] === 0xbf
    ) {
      boms.push(file);
    }
    for (const needle of NEEDLE_BYTES) {
      const at = data.indexOf(needle);
      if (at !== -1) {
        mojibake.push(`${file}:${lineNumber(data, at)}`);
        break;
      }
    }
  }
  mojibakeOffenders = mojibake;
  bomOffenders = boms;
});

describe("source encoding", () => {
  it("has no mojibake sequences in packages/", () => {
    expect(mojibakeOffenders).toEqual([]);
  });

  it("has no UTF-8 BOMs in tracked packages/ files", () => {
    expect(bomOffenders).toEqual([]);
  });
});
