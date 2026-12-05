import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The collab scope rule, guarded at the wiring (2026-12-04).
 *
 * `should-enable-collab.test.ts` proves the predicate is right. It cannot prove the rule the owner actually cares about — *"collab must not run in admin,
 * where nobody collaborates"* — because that is a property of who passes the opt-in, and a future admin caller could add `collab` and every predicate test
 * would still pass. The rule lived only in a comment, which is the defect class this repo keeps paying for.
 *
 * So: the surfaces that may opt in are listed here, and the test fails when a surface outside the list starts passing it. Adding one is a deliberate edit
 * to this file — which is exactly the review conversation the rule deserves.
 */
const MAY_OPT_IN = new Set([
  // The visual editor is where two people edit the same field at once.
  "packages/client/src/editor/components/panel/PropsPanel.tsx",
]);

const SEARCH_ROOTS = [
  "packages/client/src/admin",
  "packages/client/src/editor",
  "packages/client/src/components",
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...sourceFiles(path));
      continue;
    }
    if (path.endsWith(".tsx") && !path.endsWith(".test.tsx")) out.push(path);
  }
  return out;
}

/**
 * An **opt-in**, not a relay and not a declaration.
 *
 * Opt-in: `collab`, `collab={true}`, and `collab={someExpression}` — the last one matters because the first version of this guard only matched a literal
 * `{true}` and therefore let `collab={canCollaborate}` (a dynamic decision) through in an admin file. A decision is a decision whatever shape it takes.
 * Relay: `collab={collab}` forwards a value it was given — the field inputs do exactly that.
 * Declaration: `collab?: boolean;` inside a props type is not a use.
 */
function optsInToCollab(source: string): boolean {
  for (const match of source.matchAll(/^\s+collab\b(.*)$/gm)) {
    const rest = (match[1] ?? "").trim();
    if (rest.startsWith("?:")) continue; // a declaration in a props type
    if (/^[,:]/.test(rest)) continue; // destructuring: `collab,` or `collab: collabRequested,`
    if (rest.startsWith("={collab}")) continue; // an explicit relay
    return true;
  }
  return false;
}

describe("collab is opt-in by surface", () => {
  it("is passed only by the surfaces allowed to opt in", () => {
    const offenders: string[] = [];
    for (const root of SEARCH_ROOTS) {
      for (const file of sourceFiles(root)) {
        if (MAY_OPT_IN.has(file.replaceAll("\\", "/"))) continue;
        if (optsInToCollab(readFileSync(file, "utf8"))) offenders.push(file);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("is passed by the visual editor, so the rule is not silently inert", () => {
    // The other direction: an allowlist entry that no longer passes it would describe a surface it does not control.
    const optedIn = [...MAY_OPT_IN].filter((file) => {
      try {
        statSync(file);
        return optsInToCollab(readFileSync(file, "utf8"));
      } catch {
        return false;
      }
    });

    expect(optedIn.sort()).toEqual([...MAY_OPT_IN].sort());
  });
});
