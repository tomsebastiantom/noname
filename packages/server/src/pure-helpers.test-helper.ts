import fs from "node:fs";
import path from "node:path";

/**
 * Layering guard for the kernel extraction (`SRV-C-08`, stage 1).
 *
 * One rule, and it is the one the RFC states for this folder: `platform/utils/**` is a leaf and imports nothing from `platform/` itself,
 * `domains/` or a future `kernel/`. The infrastructure→feature direction is already guarded by `platform/layer-direction.test.ts`, so
 * asserting it here would be a second implementation of one rule (the audit's own subject).
 */

const SERVER = path.resolve(__dirname, "../src");
const PURE_DIR = path.join(SERVER, "platform", "utils");

function walk(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else if (/\.(?:ts|tsx|mts)$/.test(entry.name)) found.push(full);
  }
  return found;
}

/** Every specifier form that can bind a module: static import/export, bare `import "x"`, and dynamic `import("x")`. */
function importsOf(file: string): string[] {
  const source = fs.readFileSync(file, "utf8");
  const specifiers: string[] = [];
  for (const match of source.matchAll(/(?:import|export)[^"'()]*?from\s+["']([^"']+)["']/g)) {
    specifiers.push(match[1] as string);
  }
  for (const match of source.matchAll(/^\s*import\s+["']([^"']+)["']/gm)) {
    specifiers.push(match[1] as string);
  }
  for (const match of source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)) {
    specifiers.push(match[1] as string);
  }
  return specifiers;
}

const FORBIDDEN = /(?:^|\/)(?:platform|kernel)\/(?!utils\/)|(?:^|\/)domains\//;

export interface PureHelperCheck {
  violations: string[];
  /** Files inspected — asserted by the test so an emptied folder cannot pass vacuously. */
  covers: string[];
}

export function checkPureHelpers(): PureHelperCheck {
  if (!fs.existsSync(PURE_DIR)) return { violations: ["platform/utils is missing"], covers: [] };

  const files = walk(PURE_DIR);
  const violations: string[] = [];
  for (const file of files) {
    for (const specifier of importsOf(file)) {
      if (!specifier.startsWith(".")) continue; // node builtins and packages are allowed
      const target = path.resolve(path.dirname(file), specifier);
      // Separator included: `platform/utils-legacy/x` must not count as inside `platform/utils`.
      if (target === PURE_DIR || target.startsWith(PURE_DIR + path.sep)) continue;
      if (FORBIDDEN.test(specifier.replaceAll("\\", "/"))) {
        violations.push(`${path.relative(SERVER, file)}: imports ${specifier}`);
      } else {
        violations.push(`${path.relative(SERVER, file)}: escapes utils via ${specifier}`);
      }
    }
  }
  return { violations, covers: files.map((file) => path.relative(SERVER, file)) };
}

export function pureHelperViolations(): string[] {
  return checkPureHelpers().violations;
}

/** The files the rule inspected — asserted so an emptied folder cannot pass vacuously. */
export function pureHelperCovers(): string[] {
  return checkPureHelpers().covers;
}
