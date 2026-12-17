import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * `CLI-02`: client code must not carry permission **literals**.
 *
 * Authorization is server-projected (`docs/2026-11-16/PERMISSION-PROJECTION-RFC.md`): the shell receives a layout that already excludes what the session may not
 * use, so a component never needs to know a permission string. When this finding was written, 22 admin components passed literals; today the count is zero, and
 * this test keeps it there. Code that needs a capability check uses the `PERMISSIONS` constants against a session — an identifier, not a string copy.
 */
const SRC = path.join(process.cwd(), "packages/client/src");

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name))
      out.push(full);
  }
  return out;
}

describe("client permission literals", () => {
  it("no component passes a permission literal or prop", () => {
    const offenders: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const text = fs.readFileSync(file, "utf8");
      // A quoted permission literal in a prop/field, or the old singular prop name.
      // `requiredPermissions` is the approved platform-admin *data* field (edited by the platform-only
      // manager); referencing it is not passing an authorization prop. Keep catching the old singular form.
      if (
        /permission:\s*"/.test(text) ||
        /permission="/.test(text) ||
        /requiredPermission\s*[:=]/.test(text)
      ) {
        offenders.push(path.relative(SRC, file).replaceAll("\\", "/"));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps the route table free of a permission field nobody reads", () => {
    const table = fs.readFileSync(path.join(SRC, "platform-routes.ts"), "utf8");
    // A field is fine the day something reads it; until then it is a second source of truth that can drift.
    expect(table.includes("permission?")).toBe(false);
    expect(/permission:/.test(table)).toBe(false);
  });
});
