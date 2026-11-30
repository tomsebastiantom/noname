import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * CLI-03: the host advertised `@json-render/core` 0.19.0 while 0.20.0 was installed, so a remote's peer range could
 * resolve against a minor it was not built for. The share table must state what is actually installed.
 */
const SHARED = ["react", "react-dom", "@json-render/core", "@json-render/react"];

function installedVersion(name: string): string {
  const path = `packages/client/node_modules/${name}/package.json`;
  return (JSON.parse(readFileSync(path, "utf8")) as { version: string }).version;
}

/** The share-table key, quoted only when it must be (`react:` is a bare identifier). */
function keyPattern(name: string): string {
  const escaped = name.replace(/[/\\.^$|?*+()[\]{}]/g, "\\$&");
  return /^[A-Za-z_$][\w$]*$/.test(name) ? `(?:${escaped}|"${escaped}")` : `"${escaped}"`;
}

function declaredVersion(source: string, name: string): string | null {
  const pattern = new RegExp(`${keyPattern(name)}\\s*:\\s*\\{[\\s\\S]*?version:\\s*"([^"]+)"`);
  return pattern.exec(source)?.[1] ?? null;
}

function declaredRequiredVersion(source: string, name: string): string | null {
  const pattern = new RegExp(
    `${keyPattern(name)}\\s*:\\s*\\{[\\s\\S]*?requiredVersion:\\s*"\\^([^"]+)"`,
  );
  return pattern.exec(source)?.[1] ?? null;
}

describe("module-federation share table", () => {
  const source = readFileSync("packages/client/src/mf-init.ts", "utf8");

  it("advertises the installed version of every shared package", () => {
    const mismatches = SHARED.map((name) => ({
      name,
      installed: installedVersion(name),
      declared: declaredVersion(source, name),
    })).filter((entry) => entry.declared !== entry.installed);

    expect(mismatches).toEqual([]);
  });

  it("advertises a required range the installed version satisfies", () => {
    const mismatches = SHARED.map((name) => {
      const installed = installedVersion(name);
      const required = declaredRequiredVersion(source, name);
      const [major, minor] = installed.split(".");
      const [requiredMajor, requiredMinor] = (required ?? "").split(".");
      // A caret allows any minor within the major — except on 0.x, where it pins the minor.
      const satisfied = requiredMajor === major && (Number(major) !== 0 || requiredMinor === minor);
      return { name, installed, required, satisfied };
    }).filter((entry) => !entry.satisfied);

    expect(mismatches).toEqual([]);
  });
});
