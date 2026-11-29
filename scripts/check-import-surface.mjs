#!/usr/bin/env node
/**
 * Import-surface checks for B3 step 1.
 *
 * 1. `auth/http/<file>` is private to the domain: everything outside must import
 *    `auth/http/middleware` (the single entry point). Tests may still `vi.mock` the specific module,
 *    because the entry point re-exports the same instance.
 * 2. Reports (does not fail) the remaining cross-domain imports that bypass a domain's `index.ts` /
 *    `ports.ts` surface, so the rest of step 1 can be planned from numbers.
 *
 * Exit code 1 only for rule 1.
 */
import fs from "node:fs";
import path from "node:path";

const ROOT = "packages/server/src";
const AUTH_HTTP = path.join("domains", "auth", "http");

export function findViolations(files, read = (f) => fs.readFileSync(f, "utf8")) {
  const violations = [];
  for (const file of files) {
    if (file.includes(AUTH_HTTP + path.sep)) continue;
    const lines = read(file).split("\n");
    lines.forEach((line, index) => {
      if (line.trimStart().startsWith("//")) return;
      const match = line.match(/from\s+["'][^"']*auth\/http\/([a-z0-9/._-]+)["']/);
      if (match && match[1] !== "middleware") {
        violations.push({ file, line: index + 1, specifier: match[1], text: line.trim() });
      }
    });
  }
  return violations;
}

export function findDeepCrossDomain(files) {
  const domainsDir = path.join(ROOT, "domains");
  const counts = new Map();
  for (const file of files) {
    const rel = path.relative(ROOT, file).split(path.sep);
    if (rel[0] !== "domains") continue;
    const fromDomain = rel[1];
    const text = fs.readFileSync(file, "utf8");
    for (const match of text.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
      const resolved = path.resolve(path.dirname(file), match[1]);
      const relTarget = path.relative(domainsDir, resolved);
      if (relTarget.startsWith("..")) continue;
      const parts = relTarget.split(path.sep);
      const toDomain = parts[0];
      if (!toDomain || toDomain === fromDomain) continue;
      let target = parts.slice(1).join("/");
      try {
        if (fs.statSync(resolved).isDirectory()) target = "index";
      } catch {
        if (target === "") target = "index";
      }
      if (target === "index" || target === "ports.ts" || target === "ports") continue;
      if (toDomain === "auth" && (target === "http/middleware" || target === "http/middleware.ts")) continue;
      const key = `${toDomain}/${target}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]);
}
function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (p.endsWith(".ts")) acc.push(p);
  }
  return acc;
}

function selfTest() {
  const files = ["a.ts", "b.ts"];
  const contents = {
    "a.ts": 'import { x } from "../../auth/http/guards";',
    "b.ts": 'import { x } from "../../auth/http/middleware";',
    "domains/auth/http/guards.ts": 'import { y } from "./x";',
  };
  const violations = findViolations(
    ["a.ts", "b.ts", path.join(AUTH_HTTP, "guards.ts")],
    (f) => contents[f] ?? "",
  );
  if (violations.length !== 1 || violations[0].file !== "a.ts") {
    console.error("self-test failed", violations);
    process.exit(1);
  }
  console.log("self-test ok");
}

if (process.argv.includes("--report")) {
  const rows = findDeepCrossDomain(walk(ROOT));
  for (const [key, count] of rows) console.log(`${String(count).padStart(4)}  ${key}`);
  console.log(`total: ${rows.reduce((n, [, c]) => n + c, 0)}`);
} else if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const files = walk(ROOT);
  const violations = findViolations(files);
  if (violations.length > 0) {
    for (const v of violations) console.error(`${v.file}:${v.line} imports auth/http/${v.specifier}`);
    console.error(`${violations.length} deep auth-http import(s); use auth/http/middleware`);
    process.exit(1);
  }
  console.log(`auth surface ok (${files.length} files scanned)`);
}
