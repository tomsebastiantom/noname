import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `llm` is a leaf domain (RFC boundary analysis §5.3, plan v3). It owns providers, credentials,
 * models, Vault paths, policy → effective limits/allowlists/defaults, usage and the model-call
 * runtime; it must never import `agent`, `ai-generation`, `run-tree`, `secrets`, `integrations` or
 * `documents` (the direction is always those domains → `llm`).
 *
 * The scan resolves every relative import under `packages/server/src/domains/llm/**` (non-test
 * files) to its domain directory, so a direct (`../../agent/x`) and a deep (`../../../domains/agent/x`)
 * import are both caught.
 */

const DOMAINS_ROOT = join("packages", "server", "src", "domains");
const LLM_ROOT = join(DOMAINS_ROOT, "llm");
const FORBIDDEN = new Set([
  "agent",
  "ai-generation",
  "run-tree",
  "secrets",
  "integrations",
  "documents",
]);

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

function importedDomains(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const domains: string[] = [];
  for (const match of source.matchAll(/from\s+"(\.{1,2}\/[^"]+)"/g)) {
    const specifier = match[1]!;
    const target = resolve(dirname(file), specifier);
    const fromDomains = relative(DOMAINS_ROOT, target);
    if (fromDomains.startsWith("..")) continue;
    const domain = fromDomains.split(/[\\/]/)[0];
    if (domain && domain !== "llm") domains.push(domain);
  }
  return domains;
}

describe("llm domain boundary (leaf domain)", () => {
  it("imports no agent/ai-generation/run-tree/secrets/integrations/documents module", () => {
    const files = sourceFiles(LLM_ROOT);
    expect(files.length).toBeGreaterThan(10);
    const offenders: string[] = [];
    for (const file of files) {
      for (const domain of importedDomains(file)) {
        if (FORBIDDEN.has(domain)) {
          offenders.push(`${file.replaceAll("\\", "/")} -> ${domain}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("does not reach another domain's adapters/ directory (kernel/platform/contracts only)", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(LLM_ROOT)) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/from\s+"(\.{1,2}\/[^"]*\/adapters\/[^"]*)"/g)) {
        const target = resolve(dirname(file), match[1]!);
        const fromDomains = relative(DOMAINS_ROOT, target);
        if (fromDomains.startsWith("..")) continue;
        const domain = fromDomains.split(/[\\/]/)[0];
        if (domain && domain !== "llm") {
          offenders.push(`${file.replaceAll("\\", "/")} -> ${match[1]}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the model-call runtime under llm/runtime (moved out of agent/native)", () => {
    for (const moved of [
      join(LLM_ROOT, "runtime", "types.ts"),
      join(LLM_ROOT, "runtime", "gateway.ts"),
      join(LLM_ROOT, "runtime", "usage.ts"),
      join(LLM_ROOT, "runtime", "adapters", "ai-sdk.ts"),
    ]) {
      expect(existsSync(moved), moved).toBe(true);
    }
    for (const removed of [
      join("packages", "server", "src", "domains", "agent", "native", "gateway.ts"),
      join("packages", "server", "src", "domains", "agent", "native", "usage.ts"),
      join("packages", "server", "src", "domains", "agent", "native", "adapters", "ai-sdk.ts"),
    ]) {
      expect(existsSync(removed), removed).toBe(false);
    }
  });

  it("does not depend on the ai-generation env helper", () => {
    expect(
      existsSync(join("packages", "server", "src", "domains", "ai-generation", "llm-env.ts")),
    ).toBe(false);
    for (const file of sourceFiles(LLM_ROOT)) {
      expect(readFileSync(file, "utf8"), file).not.toContain("llm-env");
    }
  });
});
