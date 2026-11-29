import { describe, expect, it } from "vitest";
import { evaluateChecks } from "./index";
import type { Check, CheckContext, CheckResult } from "./types";

const meta = {
  id: "T1.example",
  tier: "static" as const,
  defaultLevel: "error" as const,
  needs: [] as const,
  emits: ["T1.example.ok"],
};

function check(run: Check["run"], version?: string): Check {
  return {
    meta: version === undefined ? { ...meta } : { ...meta, version },
    run,
  };
}

async function versionOf(candidate: Check): Promise<string> {
  const result = await evaluateChecks([candidate], {} as CheckContext);
  return result.checksVersion;
}

const pass = async (): Promise<CheckResult[]> => [
  { id: "T1.example.ok", name: "ok", status: "pass", level: "error", detail: {} },
];

describe("checksVersion", () => {
  it("changes when the assertion body changes, even with identical metadata", async () => {
    const before = await versionOf(check(pass));
    const after = await versionOf(
      check(async () => [
        { id: "T1.example.ok", name: "ok", status: "pass", level: "error", detail: {} },
      ]),
    );

    expect(after).not.toBe(before);
  });

  it("is stable for the same check across runs", async () => {
    expect(await versionOf(check(pass))).toBe(await versionOf(check(pass)));
  });

  it("changes when the declared version changes, for thresholds the source hash cannot see", async () => {
    const before = await versionOf(check(pass, "1"));
    const after = await versionOf(check(pass, "2"));

    expect(after).not.toBe(before);
  });
});
