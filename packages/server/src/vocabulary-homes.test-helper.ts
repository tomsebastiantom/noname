import fs from "node:fs";
import path from "node:path";

/**
 * Vocabulary homes — the general shape of `contract-type-homes`, applied to a closed vocabulary.
 *
 * A vocabulary that moved out of the kernel must have exactly one home. The names are **derived from the owner module**, not
 * hardcoded: renaming a constant, adding a sibling list or re-exporting one member all stay covered.
 */

const ROOT = path.resolve(__dirname, "../../..");

export interface VocabularyHome {
  /** The module that legitimately declares the vocabulary. */
  owner: string;
  /** Names it exports — declarations of any of these elsewhere are violations. */
  names: string[];
}

const OWNER = "packages/contracts/src/comms.ts";

/** Export names of the owner module (`export const|type|interface|function NAME`). */
export function exportedNames(owner = OWNER): string[] {
  const source = fs.readFileSync(path.join(ROOT, owner), "utf8");
  return [
    ...source.matchAll(/^export\s+(?:const|type|interface|function|enum)\s+([A-Za-z0-9_]+)/gm),
  ].map((match) => match[1] as string);
}

function walk(dir: string, found: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name.startsWith("."))
      continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, found);
    else if (/\.(?:ts|tsx|mts)$/.test(entry.name) && !/\.test-helper\.tsx?$/.test(entry.name))
      found.push(full);
  }
  return found;
}

/** A declaration of one of the names, ignoring comments (a doc line quoting a constant is not a declaration). */
/** Remove import statements (single- and multi-line), whose `type X,` members are not declarations. */
function withoutImports(source: string): string {
  return source
    .replace(/^\s*import\s[\s\S]*?from\s+"[^"]+";/gm, "")
    .replace(/^\s*import\s+"[^"]+";/gm, "");
}

function declarationFor(name: string): RegExp {
  return new RegExp(`^\\s*(?:export\\s+)?(?:const|let|var|type|interface|enum)\\s+${name}\\b`);
}

function reexportPatternFor(name: string): RegExp {
  // Anchored: a real forwarding export is a top-level statement, not text inside a test string.
  return new RegExp(`^\\s*export\\s*(?:type\\s+)?\\{[^}]*\\b${name}\\b`, "m");
}

function normalizedLines(source: string): string[] {
  return withoutImports(source)
    .split("\n")
    .filter((line) => !/^\s*(?:\*|\/\/)/.test(line));
}

function declaresNameInNormalized(lines: readonly string[], declaration: RegExp): boolean {
  return lines.some((line) => declaration.test(line));
}

function declaresName(source: string, name: string): boolean {
  return declaresNameInNormalized(normalizedLines(source), declarationFor(name));
}

export function vocabularyHomeViolations(): string[] {
  const names = exportedNames();
  const ownerAbs = path.join(ROOT, OWNER);
  const violations: string[] = [];
  const declarations = names.map((name) => [name, declarationFor(name)] as const);
  const reexports = names.map((name) => [name, reexportPatternFor(name)] as const);

  for (const file of walk(path.join(ROOT, "packages"))) {
    if (file === ownerAbs) continue;
    const relative = path.relative(ROOT, file).replaceAll("\\", "/");

    // The owner package legitimately re-exports its own vocabulary through its barrel.
    if (relative.startsWith("packages/contracts/")) continue;
    const source = fs.readFileSync(file, "utf8");

    const lines = normalizedLines(source);
    const declared = declarations
      .filter(([, declaration]) => declaresNameInNormalized(lines, declaration))
      .map(([name]) => name);
    if (declared.length > 0) {
      violations.push(`${relative}: re-declares ${declared.join(", ")}`);
      continue;
    }

    // A forwarding export recreates the second path the move removed, by name or by star.
    const reExported = reexports
      .filter(([, pattern]) => pattern.test(source))
      .map(([name]) => name);
    if (reExported.length > 0) {
      violations.push(`${relative}: re-exports ${reExported.join(", ")}`);
      continue;
    }
    if (/export\s+\*\s+from[^;]*comms/.test(source)) {
      violations.push(`${relative}: star re-exports the comms module`);
    }
  }

  return violations;
}

/** The kernel package must not carry the vocabulary at all. */
export function kernelStillCarriesVocabulary(): boolean {
  const shared = path.join(ROOT, "packages/shared/src");
  return (
    fs.existsSync(path.join(shared, "comms-providers.ts")) ||
    /COMMS_[A-Z0-9_]*PROVIDERS/.test(fs.readFileSync(path.join(shared, "index.ts"), "utf8"))
  );
}

/** Exposed for the guard's own test: does this source declare the name (imports excluded)? */
export function declaresNameForTest(source: string, name: string): boolean {
  return declaresName(source, name);
}

/** Exposed for the guard's own test: catches forwarding re-exports without scanning the tree. */
export function reExportsVocabularyForTest(source: string): string[] {
  return exportedNames().filter((name) => reexportPatternFor(name).test(source));
}
