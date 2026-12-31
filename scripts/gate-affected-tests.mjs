#!/usr/bin/env bun
/**
 * Run tests for the packages/domains affected by a candidate diff.
 *
 * Usage: bun scripts/gate-affected-tests.mjs --base <sha> --head <sha>
 * Falls back to the full package test run when a shared/core package changed.
 */
import { spawnSync } from "node:child_process";
import { selectAffectedTestTargets } from "./gate-affected.mjs";
import { withJunitReporter, writeEmptyJunitReport } from "./gate-test-runner.mjs";

const argv = process.argv.slice(2);
const value = (name) => {
  const index = argv.indexOf(name);
  return index >= 0 ? (argv[index + 1] ?? null) : null;
};
const base = value("--base");
const head = value("--head");
if (!base || !head) {
  console.error("gate-affected-tests: --base <sha> and --head <sha> are required");
  process.exit(2);
}
const diff = spawnSync("git", ["diff", "--name-only", `${base}..${head}`], { encoding: "utf8" });
if (diff.status !== 0) {
  console.error(`gate-affected-tests: git diff failed: ${diff.stderr.trim()}`);
  process.exit(2);
}
const changed = diff.stdout
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean);
const selection = selectAffectedTestTargets(changed);
console.log(
  `gate-affected-tests: ${selection.broad ? "broad fallback" : selection.reason} → ${selection.targets.join(", ") || "(none)"}`,
);
if (selection.targets.length === 0) {
  writeEmptyJunitReport(process.env);
  process.exit(0);
}
const BUN = process.versions.bun ? process.execPath : "bun";
// Match `bun run test` (full suite): every test file must run in its own isolated worker.
// Without `--parallel`, Bun reuses one process/module graph across files; mocks and process env
// written by one file then leak into the next, producing false failures in the merge gate.
const args = ["--no-env-file", "test", "--timeout=30000", "--parallel"];
args.push(...selection.targets);
const result = spawnSync(BUN, withJunitReporter(args, process.env), { stdio: "inherit" });
process.exit(result.status ?? 1);
