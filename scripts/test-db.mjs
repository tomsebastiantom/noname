#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { config } from "dotenv";

/**
 * Explicit database-integration gate (D-021 residual 3).
 *
 * The repository's normal `bun run test` runs without a database, so `*.integration.test.ts` files guard themselves with
 * `describe.skipIf(!DATABASE_URL)`. That is useful locally and dangerous as the only invocation: the cross-replica
 * lock proof can pass as **0 tests**. This script refuses to run without `DATABASE_URL`, so the final gate cannot
 * silently turn the DB proof into a skip.
 *
 * Usage:
 *   DATABASE_URL=… bun run test:db <optional integration test paths>
 *   ENV_FILE=… bun run test:db <optional integration test paths>
 *
 * With no paths it runs every `*.integration.test.ts` under `packages/server/src` (Redis-backed files still gate
 * themselves on `REDIS_URL`). `bun run verify:db` is the accepted CI job form; lanes pass their scoped files explicitly.
 */

const envFile = process.env.ENV_FILE;
for (const path of [envFile, ".env", join("packages", "server", ".env")].filter(Boolean)) {
  if (existsSync(path)) config({ path, override: false });
}

if (!process.env.DATABASE_URL?.trim()) {
  console.error(
    "[test:db] DATABASE_URL is required. This gate refuses to run so DB-backed proofs cannot pass as skipped tests. " +
      "Set DATABASE_URL or ENV_FILE; in a lane worktree without .env, point ENV_FILE at the main worktree's .env.",
  );
  process.exit(1);
}

function integrationTests(dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...integrationTests(path));
    else if (entry.isFile() && entry.name.endsWith(".integration.test.ts")) found.push(path);
  }
  return found;
}

const requested = process.argv.slice(2);
const files =
  requested.length > 0
    ? requested.map((path) => resolve(path))
    : integrationTests(resolve("packages", "server", "src"));
if (files.length === 0) {
  console.error("[test:db] no integration tests were selected");
  process.exit(1);
}
for (const file of files) {
  if (!existsSync(file) || !statSync(file).isFile()) {
    console.error(`[test:db] missing test file: ${file}`);
    process.exit(1);
  }
}

const runnerPaths = files.map((file) => {
  const rel = relative(process.cwd(), file).split(sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
});
const bun = process.versions.bun
  ? process.execPath
  : process.platform === "win32"
    ? "bun.exe"
    : "bun";
const result = spawnSync(
  bun,
  ["--no-env-file", "test", "--timeout=15000", "--parallel", ...runnerPaths],
  { stdio: "inherit", env: process.env },
);
if (result.error) {
  console.error("[test:db] could not launch bun test:", result.error.message);
  process.exit(1);
}
process.exit(result.status ?? 1);
