import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `kernel/` may be depended on; it may not depend on a domain (SRV-C-08).
 *
 * The six entries below are `import type` only, so no domain code can run from the kernel. They are ports that name domain types which have not moved yet, and the
 * test fails both when one is added and when one is removed — the list can only shrink on purpose.
 */
const TYPE_ONLY_DEBT = [
  "kernel/auth/agent-registry-resolver.ts -> ../../domains/agent/adapters/registry-postgres",
  "kernel/documents/ports/common.ts -> ../../../domains/documents/refs",
  "kernel/documents/ports/facade.ts -> ../../../domains/documents/refs/inbound",
  "kernel/documents/ports/facade.ts -> ../../../domains/documents/refs/resolve",
  "kernel/documents/ports/storage.ts -> ../../../domains/documents/document-op-payload",
  "kernel/documents/ports/tenant.ts -> ../../../domains/documents/refs",
];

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

describe("the kernel does not depend on a domain", () => {
  it("has exactly the recorded type-only debt, and nothing else", () => {
    const found: string[] = [];
    const runtime: string[] = [];

    for (const file of sourceFiles("packages/server/src/kernel")) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(
        /import (type )?\{[^}]*\} from "(\.\.[^"]*\/domains\/[^"]*)"/g,
      )) {
        const entry = `${relative("packages/server/src", file).replaceAll("\\", "/")} -> ${match[2]}`;
        found.push(entry);
        if (!match[1]) runtime.push(entry);
      }
    }

    // A runtime import of a domain from the kernel would mean domain code can execute inside the kernel: never allowed, not even as debt.
    expect(runtime).toEqual([]);
    expect([...new Set(found)].sort()).toEqual([...TYPE_ONLY_DEBT].sort());
  });
});
