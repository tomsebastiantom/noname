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
    // Empty on purpose: the edge domain now takes the platform-role lookup as a port, so there is no cross-domain adapter import left to excuse.
    const KNOWN = new Set<string>();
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

  it("keeps the fixed violation fixed: the edge domain takes a port, not the auth adapter", () => {
    // This assertion began as "the allowlisted violation is still real". The exception is gone, so it now guards the fix from regressing — same test, opposite sign.
    const source = readFileSync(
      "packages/server/src/domains/edge/http/schema-permissions.ts",
      "utf8",
    );
    expect(source).not.toContain("auth/adapters/zitadel/authorizations");
    expect(source).toContain("kernel/auth/project-authorizations");
  });

  it("keeps the rule honest by checking a known-good shape: auth imports the kernel port", () => {
    const source = readFileSync("packages/server/src/domains/auth/composition.ts", "utf8");
    expect(source).toContain("kernel/documents/ports/content-scope");
    expect(source).not.toContain("documents/adapters/content-scope");
  });
});
