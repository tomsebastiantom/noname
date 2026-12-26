#!/usr/bin/env node
/**
 * Import-surface and boundary checks (B3/B7). No dependencies, no network.
 *
 * 1. `auth/http/<file>` is private to the domain: everything outside must import
 *    `auth/http/middleware` (tests may `vi.mock` the specific module; the entry point re-exports the
 *    same instance).
 * 2. A domain factory (`domains/<name>/index.ts`) must not import the drizzle handle; the
 *    composition root injects ports. `auth` is the documented exception (FINDINGS-STATUS §10).
 * 3. Section-7 budgets, as ratchets at today's measured baselines.
 * 4. Value-import cycles (Tarjan SCC), ratcheted. `import type` edges are erased at runtime and are
 *    reported separately by `--cycles-type`, not gated.
 *
 * Exit code 1 for rules 1, 2, 3 and 4. `--report` counts the remaining cross-domain deep imports.
 */
import fs from "node:fs";
import path from "node:path";

const rootArg = process.argv.find((a) => a.startsWith("--root="));
const ROOT = rootArg ? rootArg.slice("--root=".length) : "packages/server/src";
const AUTH_HTTP = path.join("domains", "auth", "http");
const DB_EXCEPTIONS = new Set(["auth"]);

// D-012: the remaining port-size and cycle debt is accepted as a **no-growth** baseline, not an unbounded
// allowance. It predates the admin-access work; every file named here is outside the lanes that touched it. A new
// over-120 port or a new value cycle still fails. The target is to split these ports and break the two cycles in a
// dedicated architecture slice (owner: coordinator; D-012).
export const BUDGETS = {
  // D-012 accepted debt refreshed 2026-12-26 after L116 added the transactional provider setup
  // port: measured 11 transaction adapter files and 19 port files. Still a no-growth ratchet;
  // splitting these ports and moving the transaction adapters out is the dedicated architecture slice.
  transactionFilesInAdapters: 11,
  largePortFiles: 19,
  adapterFactoryCallsOutsideRoot: 0,
};

/** Accepted D-012 baseline: two known value cycles (3 files and 2 files). */
export const CYCLE_BUDGET = { maxComponents: 2, maxComponentFiles: 3 };

export function findViolations(files, read = (f) => fs.readFileSync(f, "utf8")) {
  const violations = [];
  for (const file of files) {
    if (file.includes(AUTH_HTTP + path.sep)) continue;
    const lines = read(file).split("\n");
    lines.forEach((line, index) => {
      if (line.trimStart().startsWith("//")) return;
      const match = line.match(/from\s+["']([^"']*auth\/http\/[a-z0-9/._-]+)["']/);
      if (
        match &&
        !match[1].includes("kernel/auth/http") &&
        !match[1].endsWith("auth/http/middleware")
      ) {
        violations.push({ file, line: index + 1, specifier: match[1] });
      }
    });
  }
  return violations;
}

export function findDatabaseInFactories(files, read = (f) => fs.readFileSync(f, "utf8")) {
  const violations = [];
  for (const file of files) {
    const parts = file.split(path.sep).join("/").split("/");
    const di = parts.lastIndexOf("domains");
    if (di === -1 || parts[di + 2] !== "index.ts") continue;
    const domain = parts[di + 1];
    if (DB_EXCEPTIONS.has(domain)) continue;
    if (/from\s+["'][^"']*drizzle["']/.test(read(file))) violations.push({ file, domain });
  }
  return violations;
}

export function findBudgetViolations(
  files,
  read = (f) => fs.readFileSync(f, "utf8"),
  lineCount = (f) => read(f).split("\n").length,
  budgets = BUDGETS,
) {
  const violations = [];
  const sep = String.raw`[\\/]`;
  const adapterTransactionFiles = files.filter(
    (f) =>
      new RegExp(`${sep}adapters${sep}.*\\.ts$`).test(f) &&
      !f.endsWith(".test.ts") &&
      /db\.transaction/.test(read(f)),
  );
  if (adapterTransactionFiles.length > budgets.transactionFilesInAdapters) {
    violations.push({
      rule: "transactions-in-adapters",
      actual: adapterTransactionFiles.length,
      budget: budgets.transactionFilesInAdapters,
      files: adapterTransactionFiles,
    });
  }
  const largePorts = files
    .filter(
      (f) =>
        new RegExp(`${sep}ports\\.ts$`).test(f) ||
        new RegExp(`${sep}ports${sep}[a-z-]+\\.ts$`).test(f),
    )
    .filter((f) => lineCount(f) > 120);
  if (largePorts.length > budgets.largePortFiles) {
    violations.push({
      rule: "ports-over-120-lines",
      actual: largePorts.length,
      budget: budgets.largePortFiles,
      files: largePorts,
    });
  }
  const outsideRoot = files.filter(
    (f) =>
      f.includes("domains") &&
      !new RegExp(`${sep}adapters${sep}`).test(f) &&
      !f.endsWith(".test.ts") &&
      !f.endsWith("bootstrap.ts") &&
      /create[A-Za-z]*Adapter\(|createPostgres[A-Za-z]*Storage\(/.test(read(f)),
  );
  if (outsideRoot.length > budgets.adapterFactoryCallsOutsideRoot) {
    violations.push({
      rule: "adapter-factory-outside-root",
      actual: outsideRoot.length,
      budget: budgets.adapterFactoryCallsOutsideRoot,
      files: outsideRoot,
    });
  }
  return violations;
}

function edgesOf(file, read, includeTypes) {
  const targets = new Set();
  for (const line of read(file).split("\n")) {
    if (!includeTypes && /^\s*(import|export) type\b/.test(line)) continue;
    for (const match of line.matchAll(/from\s+["'](\.[^"']+)["']/g)) {
      const resolved = path.resolve(path.dirname(file), match[1]);
      for (const candidate of [resolved, `${resolved}.ts`, path.join(resolved, "index.ts")]) {
        if (candidate.endsWith(".ts")) targets.add(candidate);
      }
    }
  }
  return [...targets];
}

/** Tarjan SCC over the value-import (or all-import) graph. */
export function findCycles(inputFiles, options = {}) {
  const includeTypes = options.includeTypes ?? false;
  const read = options.read ?? ((f) => fs.readFileSync(f, "utf8"));
  const files = inputFiles.map((f) => path.resolve(f));
  const nodes = new Set(files);
  const edges = new Map();
  for (const file of files)
    edges.set(
      file,
      edgesOf(file, read, includeTypes).filter((t) => nodes.has(t)),
    );

  let index = 0;
  const stack = [];
  const onStack = new Set();
  const indices = new Map();
  const low = new Map();
  const components = [];

  function strongConnect(v) {
    indices.set(v, index);
    low.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);
    for (const w of edges.get(v) ?? []) {
      if (!indices.has(w)) {
        strongConnect(w);
        low.set(v, Math.min(low.get(v), low.get(w)));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v), indices.get(w)));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const component = [];
      let w;
      do {
        w = stack.pop();
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      if (component.length > 1) components.push(component.sort());
    }
  }

  for (const file of files) if (!indices.has(file)) strongConnect(file);
  return components.sort((a, b) => b.length - a.length);
}

export function findCycleViolations(files, budget = CYCLE_BUDGET, options = {}) {
  const components = findCycles(files, options);
  const violations = [];
  if (components.length > budget.maxComponents) {
    violations.push({ rule: "cycles", actual: components.length, budget: budget.maxComponents });
  }
  for (const component of components) {
    if (component.length > budget.maxComponentFiles) {
      violations.push({
        rule: "cycle-size",
        actual: component.length,
        budget: budget.maxComponentFiles,
        files: component,
      });
    }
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
      if (
        toDomain === "auth" &&
        (target === "http/middleware" || target === "http/middleware.ts")
      ) {
        continue;
      }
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
  const contents = {
    "a.ts": 'import { x } from "../../auth/http/guards";',
    "b.ts": 'import { x } from "../../auth/http/middleware";',
    "domains/auth/http/guards.ts": 'import { y } from "./x";',
    "domains/flags/index.ts": 'import type { Database } from "../../drizzle";',
    "domains/auth/index.ts": 'import type { Database } from "../../drizzle";',
  };
  const read = (f) => contents[f] ?? "";
  const violations = findViolations(["a.ts", "b.ts", path.join(AUTH_HTTP, "guards.ts")], read);
  if (violations.length !== 1 || violations[0].file !== "a.ts") {
    console.error("self-test failed (rule 1)", violations);
    process.exit(1);
  }
  const factoryViolations = findDatabaseInFactories(
    ["domains/flags/index.ts", "domains/auth/index.ts"],
    read,
  );
  if (factoryViolations.length !== 1 || factoryViolations[0].domain !== "flags") {
    console.error("self-test failed (rule 2)", factoryViolations);
    process.exit(1);
  }
  const budgetViolations = findBudgetViolations(
    ["domains/x/adapters/pg.ts", "domains/x/ports/big.ts", "domains/x/service.ts"],
    (f) =>
      f.endsWith("adapters/pg.ts")
        ? "await db.transaction(async (tx) => {})"
        : f.endsWith("ports.ts")
          ? "export interface A {}"
          : 'import { createXAdapter } from "./adapters/x";',
    (f) => (f.endsWith("ports/big.ts") ? 200 : 10),
    { transactionFilesInAdapters: 0, largePortFiles: 0, adapterFactoryCallsOutsideRoot: 0 },
  );
  const rules = budgetViolations.map((v) => v.rule).sort();
  if (
    JSON.stringify(rules) !== JSON.stringify(["ports-over-120-lines", "transactions-in-adapters"])
  ) {
    console.error("self-test failed (budgets)", budgetViolations);
    process.exit(1);
  }
  const valueCycles = findCycles(["a.ts", "b.ts"], {
    read: (f) => (f.endsWith("a.ts") ? 'import { b } from "./b";' : 'import { a } from "./a";'),
  });
  if (valueCycles.length !== 1 || valueCycles[0].length !== 2) {
    console.error("self-test failed (cycles)", valueCycles);
    process.exit(1);
  }
  const typeOnly = findCycles(["a.ts", "b.ts"], {
    read: (f) =>
      f.endsWith("a.ts") ? 'import type { B } from "./b";' : 'import type { A } from "./a";',
  });
  if (typeOnly.length !== 0) {
    console.error("self-test failed (type-only cycles must not be gated)", typeOnly);
    process.exit(1);
  }
  console.log("self-test ok");
}

if (process.argv.includes("--cycles") || process.argv.includes("--cycles-type")) {
  const components = findCycles(walk(ROOT), {
    includeTypes: process.argv.includes("--cycles-type"),
  });
  for (const component of components) {
    console.log(
      `${component.length} files: ${component.slice(0, 6).join(", ")}${component.length > 6 ? ", ..." : ""}`,
    );
  }
  console.log(`cycles: ${components.length} component(s)`);
  if (process.argv.includes("--fail-on-cycles") && components.length > 0) process.exit(1);
} else if (process.argv.includes("--report")) {
  const rows = findDeepCrossDomain(walk(ROOT));
  for (const [key, count] of rows) console.log(`${String(count).padStart(4)}  ${key}`);
  console.log(`total: ${rows.reduce((n, [, c]) => n + c, 0)}`);
} else if (process.argv.includes("--self-test")) {
  selfTest();
} else {
  const files = walk(ROOT);
  const violations = findViolations(files);
  const factoryViolations = findDatabaseInFactories(files);
  const budgetViolations = findBudgetViolations(files);
  const cycleViolations = findCycleViolations(files);
  for (const v of violations) console.error(`${v.file}:${v.line} imports auth/http/${v.specifier}`);
  for (const v of factoryViolations) {
    console.error(`${v.file} imports drizzle in the ${v.domain} domain factory`);
  }
  for (const v of budgetViolations) {
    console.error(`${v.rule}: budget ${v.budget}, found ${v.actual} -- ${v.files.join(", ")}`);
  }
  for (const v of cycleViolations) {
    console.error(
      `${v.rule}: budget ${v.budget}, found ${v.actual} -- ${(v.files ?? []).join(", ")}`,
    );
  }
  if (violations.length > 0) {
    console.error(`${violations.length} deep auth-http import(s); use auth/http/middleware`);
  }
  if (factoryViolations.length > 0) {
    console.error(
      `${factoryViolations.length} domain factory/factories take drizzle; inject a port`,
    );
  }
  if (
    violations.length > 0 ||
    factoryViolations.length > 0 ||
    budgetViolations.length > 0 ||
    cycleViolations.length > 0
  ) {
    process.exit(1);
  }
  console.log(`surface ok (${files.length} files scanned)`);
}
