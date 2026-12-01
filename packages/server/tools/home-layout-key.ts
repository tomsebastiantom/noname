import fs from "node:fs";
import path from "node:path";

/**
 * LAY-06 guard: layout keys are written from a declared key, never typed by hand.
 *
 * The rule is not "look for the literal `\"home\"`" — that catches only the correctly spelled copy, which was never the problem. The rule is:
 * wherever a layout key is written, the value must be one of the keys `@noname/layout-defaults` declares (catalogue entries and the exported
 * `*_LAYOUT_KEY` constants). A typo (`upsertLayout("hom", …)`) is then a failure, which is what the plan's acceptance criterion asks for — a
 * list of known literals could never catch it, the lesson `contract-type-homes.ts` records.
 *
 * Tenant-owned keys that the catalogue does not carry (the commerce pages) are declared in `keys.ts` for the same reason.
 */

const ROOT = path.resolve(__dirname, "../../..");

const LAYOUT_KEY_CALLS = [
  /upsertLayout\(\s*"([^"]*)"/g,
  /publishCommerceLayout\(\s*"([^"]*)"/g,
  /layoutRef:\s*"([^"]*)"/g,
  /layoutTemplate\s*\?\?\s*"([^"]*)"/g,
  /pageId:\s*"([^"]*)"/g,
];

/** Files exempt from the rule, each with the thing that must still be true for the exemption to be real. */
const ALLOWED = new Map<string, { reason: string; still: RegExp }>([
  [
    "packages/layout-defaults/src/keys.ts",
    { reason: "the one declaration", still: /HOME_LAYOUT_KEY = "home"/ },
  ],
  [
    "packages/layout-defaults/src/labels.ts",
    {
      reason: 'admin nav id `{ id: "home", href: "/admin" }` is a navigation id, not a layout key',
      still: /\{ id: "home", href: "\/admin" \}/,
    },
  ],
]);

const SCANNED = [
  "packages/seeding",
  "packages/client",
  "packages/server",
  "packages/layout-defaults",
];

/** Declared keys: catalogue entries plus every exported `*_LAYOUT_KEY` constant. */
function declaredKeys(): Set<string> {
  const keys = new Set<string>();
  const catalogue = fs.readFileSync(
    path.join(ROOT, "packages/layout-defaults/src/index.ts"),
    "utf8",
  );
  for (const match of catalogue.matchAll(/^\s*key:\s*"([^"]+)",/gm)) keys.add(match[1] as string);
  const constants = fs.readFileSync(
    path.join(ROOT, "packages/layout-defaults/src/keys.ts"),
    "utf8",
  );
  for (const match of constants.matchAll(/_LAYOUT_KEY = "([^"]+)"/g)) keys.add(match[1] as string);
  return keys;
}

function files(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files(full, found);
    else if (/\.(?:ts|tsx)$/.test(entry.name) && !/\.test\.[tj]sx?$/.test(entry.name))
      found.push(full);
  }
  return found;
}

export interface LayoutKeyViolation {
  file: string;
  literal: string;
}

export function layoutKeyViolations(): LayoutKeyViolation[] {
  const declared = declaredKeys();
  const violations: LayoutKeyViolation[] = [];
  for (const pkg of SCANNED) {
    for (const file of files(path.join(ROOT, pkg))) {
      const relative = path.relative(ROOT, file).replaceAll("\\", "/");
      if (ALLOWED.has(relative)) continue;
      // The guard's own patterns contain a mistyped example; it is not a call site.
      if (relative.startsWith("packages/server/tools/")) continue;
      const source = fs.readFileSync(file, "utf8");
      for (const pattern of LAYOUT_KEY_CALLS) {
        for (const match of source.matchAll(pattern)) {
          const literal = match[1] ?? "";
          if (literal === "" || declared.has(literal)) continue;
          violations.push({ file: relative, literal });
        }
      }
    }
  }
  return violations;
}

/** Every exemption must still describe reality, or the ratchet rots. */
export function staleAllowlistEntries(): string[] {
  const stale: string[] = [];
  for (const [file, { reason, still }] of ALLOWED) {
    const full = path.join(ROOT, file);
    if (!fs.existsSync(full)) {
      stale.push(`${file}: file is gone (${reason})`);
      continue;
    }
    if (!still.test(fs.readFileSync(full, "utf8"))) {
      stale.push(`${file}: the exempted thing is gone (${reason})`);
    }
  }
  return stale;
}
