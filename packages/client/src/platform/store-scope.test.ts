import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `CLI-06` guard: a state store created at **module scope** is a singleton shared by every mount, which is how an editor inherited the previous page's
 * shell state. Every store in the client is per-mount now (`useState(() => createStateStore({}))` or `useMemo(() => createStateStore({}), [])`), and this
 * test fails if one goes back to module scope.
 *
 * It is a source ratchet rather than a runtime test because the runtime check needs two spec-driven pages, and this demo seeds one. A ratchet is the
 * stronger guarantee anyway: it fails at the moment someone reintroduces the shape, not only when a reviewer happens to mount two editors.
 */
const SRC = path.resolve(__dirname, "..");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) sourceFiles(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name))
      out.push(full);
  }
  return out;
}

/** A `createStateStore(` call whose line starts at column 0 — i.e. module scope, not inside a hook or component. */
const MODULE_SCOPE_STORE = /^(?:export )?const \w+(?:<[^>]+>)? = createStateStore\(/;

describe("client state stores are per mount", () => {
  it("creates no store at module scope", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, "utf8");
      for (const line of text.split("\n")) {
        if (MODULE_SCOPE_STORE.test(line))
          offenders.push(`${path.relative(SRC, file)}: ${line.trim()}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("has no module-scope editor store left by name", () => {
    const offenders = sourceFiles(SRC)
      .filter((file) => /^export const editorShellStore\b/m.test(fs.readFileSync(file, "utf8")))
      .map((file) => path.relative(SRC, file));
    expect(offenders).toEqual([]);
  });
});
