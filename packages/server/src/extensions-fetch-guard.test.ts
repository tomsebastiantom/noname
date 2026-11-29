import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";

/**
 * The extension clients are browser code; a bare `fetch(` there is a request that can hang forever. The guard
 * lives in the server package because it needs Node's `child_process` and the browser package must not depend on
 * Node types.
 */
describe("extension clients use the bounded fetch", () => {
  it("contains no bare fetch in packages/extensions/src", () => {
    let output = "";
    try {
      output = execFileSync("git", ["grep", "-n", "fetch(", "--", "packages/extensions/src"], {
        encoding: "utf8",
      });
    } catch (cause) {
      // git grep exits 1 when there is no match — the passing case.
      if ((cause as { status?: number }).status !== 1) throw cause;
    }

    const offenders = output
      .split("\n")
      .filter(
        (line) => line && !line.includes("shared/fetch.ts") && !line.includes("extensionFetch"),
      );

    expect(offenders).toEqual([]);
  });
});
