import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * SRV-C-09: traces stopped at every async boundary except two, because trace carriers were injected by hand at two
 * queue producers out of thirteen. This walks domain and composition sources and requires every queue
 * `add`/`addBulk` call to carry one. Counting carriers per file let a file with two carriers and three
 * enqueues pass, which is exactly how the analytics addBulk lost its carrier.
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
  it("injects the carrier at each add and addBulk call", () => {
    const offenders: string[] = [];
    const roots = ["packages/server/src/domains", "packages/server/src/composition"];
    const enqueuePattern = /(?:\.add\(\s*["']|\.addBulk\()/g;

    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const source = readFileSync(file, "utf8");
        const starts = [...source.matchAll(enqueuePattern)].map((match) => match.index ?? 0);
        for (let index = 0; index < starts.length; index += 1) {
          const start = starts[index]!;
          const end = starts[index + 1] ?? source.length;
          const callWindow = source.slice(start, end);
          if (!callWindow.includes("injectTraceCarrier()")) {
            offenders.push(`${file}: enqueue #${index + 1} has no injectTraceCarrier()`);
          }
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("creates every BullMQ worker through the traced factory", () => {
    const offenders: string[] = [];
    const roots = ["packages/server/src/domains", "packages/server/src/composition"];
    for (const root of roots) {
      for (const file of sourceFiles(root)) {
        const source = readFileSync(file, "utf8");
        if (/new Worker</.test(source) || /registerBullmqWorker\(/.test(source)) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
