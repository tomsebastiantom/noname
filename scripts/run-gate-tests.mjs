#!/usr/bin/env bun
/**
 * Gate test wrapper: forwards the Bun CLI arguments unchanged and adds the JUnit
 * reporter when LEAD_JUNIT_FILE is set by the lead service. Preserves cwd, env,
 * stdout/stderr and the exit code. Usage mirrors the Bun command after `bun`:
 *   bun scripts/run-gate-tests.mjs --no-env-file test --timeout=30000 --parallel packages
 */
import { spawnSync } from "node:child_process";
import { withJunitReporter } from "./gate-test-runner.mjs";

const BUN = process.versions.bun ? process.execPath : "bun";
const args = withJunitReporter(process.argv.slice(2), process.env);
const result = spawnSync(BUN, args, {
  cwd: process.cwd(),
  env: process.env,
  stdio: "inherit",
});
if (result.error) {
  console.error(`run-gate-tests: ${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
