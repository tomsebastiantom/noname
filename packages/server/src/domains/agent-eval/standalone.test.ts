import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * AR-E2 is standalone by contract: no release `eval` domain, no Evidence, no
 * analytics/trace module imports and no `analytics_events` table. A future
 * "it would be convenient to reuse…" edit breaks this guard first.
 */

const ROOT = "packages/server/src/domains/agent-eval";

function productionFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      out.push(...productionFiles(path));
      continue;
    }
    if (path.endsWith(".ts") && !path.endsWith(".test.ts")) out.push(path);
  }
  return out;
}

const files = productionFiles(ROOT).map((file) => ({
  file: relative(ROOT, file).replaceAll("\\", "/"),
  source: readFileSync(file, "utf8"),
}));

describe("agent-eval stays standalone", () => {
  it("has no import edge into release eval, Evidence, analytics or the trace store", () => {
    const forbidden = [
      /from "@noname\/eval"/,
      /from "\.\.\/(?:eval|evidence|analytics|traces)(?:\/|")/,
      /from "\.\.\/\.\.\/(?:eval|evidence|analytics|traces)(?:\/|")/,
    ];
    const offenders = files
      .filter((entry) => forbidden.some((pattern) => pattern.test(entry.source)))
      .map((entry) => entry.file);
    expect(offenders).toEqual([]);
  });

  it("never references analytics_events or the release eval metrics prefix", () => {
    const offenders = files
      .filter((entry) => /analytics_events|noname_eval_/.test(entry.source))
      .map((entry) => entry.file);
    expect(offenders).toEqual([]);
    expect(files.some((entry) => entry.source.includes("noname_agent_eval_"))).toBe(true);
  });

  it("has no reference to the workflow agent step or the trace module's runtime hooks", () => {
    const offenders = files
      .filter((entry) =>
        /resumeFromApproval|workflow.*agent step|createTraceStore|startSpan\(/.test(entry.source),
      )
      .map((entry) => entry.file);
    expect(offenders).toEqual([]);
  });
});
