import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-09: traces stopped at every async boundary except two, because trace carriers were injected by hand at two
 * queue producers out of thirteen. This walks the domain sources and requires every queue `add` to carry one.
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

describe("every queue producer carries the trace context", () => {
  it("injects the carrier at each enqueue", () => {
    const offenders: string[] = [];

    for (const file of sourceFiles("packages/server/src/domains")) {
      const source = readFileSync(file, "utf8");
      // An enqueue is a `.add(` whose first argument is a job name string.
      const enqueues = source.match(/\.add\(\s*"/g) ?? [];
      if (enqueues.length === 0) continue;
      const carriers = source.match(/injectTraceCarrier\(\)/g) ?? [];
      if (carriers.length < enqueues.length) {
        offenders.push(`${file} (${enqueues.length} enqueue(s), ${carriers.length} carrier(s))`);
      }
    }

    expect(offenders).toEqual([]);
  });
});
