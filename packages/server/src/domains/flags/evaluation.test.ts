import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-03`: the **only** publisher allowed to stay fire-and-forget is per-request telemetry, and the allowlist is exactly `flag.evaluated`.
 *
 * The exclusion exists because an outbox row per flag evaluation would write a row for every page view, for an event no consumer needs to survive a crash. Pinning the
 * allowlist keeps that reasoning from being stretched to a publisher it was never meant for.
 */
function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

describe("telemetry exclusion", () => {
  it("is exactly flag.evaluated, and it is the only direct publisher left in the flags domain", () => {
    const offenders = sourceFiles("packages/server/src/domains/flags").filter((file) =>
      readFileSync(file, "utf8").includes("eventBus.publish("),
    );
    // One file, one call: the telemetry event. Anything else that starts publishing here fails this test.
    expect(offenders.map((file) => file.replaceAll("\\", "/"))).toEqual([
      "packages/server/src/domains/flags/evaluation.ts",
    ]);
    const source = readFileSync("packages/server/src/domains/flags/evaluation.ts", "utf8");
    expect(source).toContain("FlagEvents.EVALUATED");
  });
});
