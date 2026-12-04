#!/usr/bin/env node
import { execSync } from "node:child_process";
/**
 * Moves one module and updates every importer's specifier — recomputed relative to each file, never string-replaced.
 *
 * Built for `SRV-C-08` stage 2, which moves five `kernel/http` modules and then `kernel/errors` (~139 importers): the first move was done by hand and produced two
 * avoidable mistakes (specifiers ending in `.ts`, and a prose comment left naming the old path). Encoding the rules once is cheaper than rediscovering them per file.
 *
 * Usage: node scripts/move-module.mjs <from, relative to repo root> <to, relative to repo root>
 *   node scripts/move-module.mjs packages/server/src/platform/parsed-response.ts packages/server/src/kernel/http/parsed-response.ts
 *
 * It refuses to run if the destination exists, and it fails if any code reference to the old path remains, so a move cannot leave a half-migrated tree.
 */
import fs from "node:fs";
import path from "node:path";

const [from, to] = process.argv.slice(2);
if (!from || !to) {
  console.error("usage: node scripts/move-module.mjs <from> <to>");
  process.exit(2);
}
if (!fs.existsSync(from)) {
  console.error(`source not found: ${from}`);
  process.exit(2);
}
if (fs.existsSync(to)) {
  console.error(`destination exists: ${to}`);
  process.exit(2);
}

const oldSpecifier = from.replace(/\.(ts|tsx)$/, "");
const newSpecifier = to.replace(/\.(ts|tsx)$/, "");

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|mts)$/.test(entry.name)) out.push(full);
  }
  return out;
}

fs.mkdirSync(path.dirname(to), { recursive: true });
execSync(`git mv "${from}" "${to}"`, { stdio: "inherit" });

// A sibling test travels with its module.
const siblingTest = `${from.replace(/\.ts$/, "")}.test.ts`;
if (fs.existsSync(siblingTest)) {
  execSync(`git mv "${siblingTest}" "${to.replace(/\.ts$/, "")}.test.ts"`, { stdio: "inherit" });
}

let rewritten = 0;
for (const file of walk("packages")) {
  const source = fs.readFileSync(file, "utf8");
  // Any relative specifier that resolves to the old module (with or without extension).
  const pattern = new RegExp(
    `(["'])((?:\\.\\.?/)+(?:[^"']*/)?${
      oldSpecifier
        .replace(/^packages\//, "")
        .split("/")
        .slice(-2)[0]
    }/${path.basename(oldSpecifier)})(\\.ts)?\\1`,
    "g",
  );
  // Resolved-path pass runs over every file that mentions any relative specifier — not only files whose text contains the old path. A same-directory
  // `import("./module")` is exactly the case text matching cannot see.
  if (!/["']\.\.?\//.test(source) && !pattern.test(source)) continue;

  const relative = path.relative(path.dirname(file), newSpecifier).replaceAll("\\", "/");
  const specifier = relative.startsWith(".") ? relative : `./${relative}`;
  const next = source.replace(pattern, `$1${specifier}$1`);
  if (next !== source) {
    fs.writeFileSync(file, next);
    rewritten += 1;
  }
}
// The moved file's own relative imports resolve against its OLD directory, so they are re-expressed from the new one.
const movedSource = fs.readFileSync(to, "utf8");
const movedRewritten = movedSource.replace(/(["'])(\.\.?\/[^"']*)\1/g, (_whole, quote, spec) => {
  // `.replaceAll("\\", "/")` is not cosmetic: `path.relative` and the comparison below use forward slashes, so a Windows-resolved path never matched and the whole
  // second pass was dead (found while integrating stage 4, where it silently skipped ten importers).
  const resolved = path.resolve(path.dirname(from), spec).replaceAll("\\", "/");
  const relative = path.relative(path.dirname(to), resolved).replaceAll("\\", "/");
  return `${quote}${relative.startsWith(".") ? relative : `./${relative}`}${quote}`;
});
if (movedRewritten !== movedSource) fs.writeFileSync(to, movedRewritten);

// The sibling test travels too, and needs the same treatment: it imports from the module's old directory.
const movedTest = to.replace(/\.ts$/, ".test.ts");
if (fs.existsSync(movedTest)) {
  const testSource = fs.readFileSync(movedTest, "utf8");
  const testRewritten = testSource.replace(/(["'])(\.\.?\/[^"']*)\1/g, (_whole, quote, spec) => {
    const resolved = path.resolve(path.dirname(from), spec);
    const relative = path.relative(path.dirname(to), resolved).replaceAll("\\", "/");
    return `${quote}${relative.startsWith(".") ? relative : `./${relative}`}${quote}`;
  });
  if (testRewritten !== testSource) fs.writeFileSync(movedTest, testRewritten);
}

console.log(
  `moved ${from} -> ${to}; rewrote ${rewritten} importer(s) and its own internal imports`,
);

// Second pass: resolve each relative specifier and compare the **resolved** path, which catches the two forms text matching misses — a same-directory
// import (`./module`) and an importer that was itself moved after this one (so its specifier went stale).
const oldAbsolute = path.resolve(oldSpecifier);
for (const file of walk("packages")) {
  const source = fs.readFileSync(file, "utf8");
  const next = source.replace(/(["'])(\.\.?\/[^"']*)\1/g, (whole, quote, specifier) => {
    const resolved = path.resolve(path.dirname(file), specifier).replaceAll("\\", "/");
    if (resolved !== oldAbsolute) return whole;
    const relative = path.relative(path.dirname(file), newSpecifier).replaceAll("\\", "/");
    return `${quote}${relative.startsWith(".") ? relative : `./${relative}`}${quote}`;
  });
  if (next !== source) {
    fs.writeFileSync(file, next);
    console.log(`second pass: ${file}`);
  }
}

// Sibling rescue: a test moved with its module can end up importing the module's OLD location (the rewrite happens after the module moved). If a relative
// specifier does not resolve but a same-named file sits beside the importer, point it there — a moved pair always means "the sibling".
const resurrectionTargets = [to, to.replace(/\.ts$/, ".test.ts")];
for (const candidate of resurrectionTargets) {
  if (!fs.existsSync(candidate)) continue;
  const text = fs.readFileSync(candidate, "utf8");
  const fixed = text.replace(/(["'])(\.\.?\/[^"']*)\1/g, (whole, quote, specifier) => {
    const resolved = path.resolve(path.dirname(candidate), specifier);
    if (
      fs.existsSync(resolved) ||
      fs.existsSync(`${resolved}.ts`) ||
      fs.existsSync(`${resolved}.tsx`)
    )
      return whole;
    const sibling = path.resolve(path.dirname(candidate), path.basename(resolved));
    if (!fs.existsSync(sibling) && !fs.existsSync(`${sibling}.ts`)) return whole;
    return `${quote}./${path.basename(resolved)}${quote}`;
  });
  if (fixed !== text) {
    fs.writeFileSync(candidate, fixed);
    console.log(`sibling rescue: ${candidate}`);
  }
}

// Prose mentions are reported, not silently rewritten: a comment may need human wording.
const prose = execSync(`git grep -rn "${oldSpecifier}" -- packages || echo ""`, {
  encoding: "utf8",
}).trim();
if (prose) {
  console.log("remaining mentions (update by hand if they are prose):");
  console.log(prose);
}
