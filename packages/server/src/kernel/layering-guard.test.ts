import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `SRV-C-08` stage 3's deferred guard: a domain may depend on a **kernel port**, never on another domain's **adapter**.
 *
 * The plan deferred this until the ports existed ("it needs the `kernel/` ports to name an adapter of"); `kernel/documents/ports` is that anchor. The violations it
 * found — auth constructing and importing the documents content-scope adapter — were fixed first, so this test starts green and means something.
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

describe("domains depend on kernel ports, not on each other's adapters", () => {
  it("no domain imports another domain's adapters", () => {
    const root = "packages/server/src/domains";
    // Known, named, with its follow-up: the edge domain reads platform roles through the auth ZITADEL client instead of taking a lookup port. The fix is
    // injecting that lookup into the edge domain, which is a refactor of its own; recorded here so the guard starts green and the exception cannot rot unnoticed.
    const KNOWN = new Set([
      "domains/edge/http/schema-permissions.ts -> ../../auth/adapters/zitadel/authorizations",
    ]);
    const offenders: string[] = [];

    for (const file of sourceFiles(root)) {
      const owner = relative(root, file).split(/[\\/]/)[0];
      const source = readFileSync(file, "utf8");
      // A relative import that lands in a *different* domain's adapters directory.
      for (const match of source.matchAll(/from "(\.\.[^"]*\/adapters\/[^"]*)"/g)) {
        const target = join(file, "..", match[1]);
        const relativeToRoot = relative(root, target);
        if (relativeToRoot.startsWith("..")) continue;
        const importedDomain = relativeToRoot.split(/[\\/]/)[0];
        if (importedDomain !== owner) {
          const entry = `${relative("packages/server/src", file).replaceAll("\\", "/")} -> ${match[1]}`;
          if (!KNOWN.has(entry)) offenders.push(entry);
        }
      }
    }

    expect(offenders).toEqual([]);
  });

  it("keeps every allowlisted violation real, so the list cannot rot", () => {
    // If the named violation is fixed, its entry must go: an allowlist that outlives its exception is how a guard stops guarding.
    const source = readFileSync(
      "packages/server/src/domains/edge/http/schema-permissions.ts",
      "utf8",
    );
    expect(source).toContain("auth/adapters/zitadel/authorizations");
  });

  it("keeps the rule honest by checking a known-good shape: auth imports the kernel port", () => {
    const source = readFileSync("packages/server/src/domains/auth/composition.ts", "utf8");
    expect(source).toContain("kernel/documents/ports/content-scope");
    expect(source).not.toContain("documents/adapters/content-scope");
  });
});
