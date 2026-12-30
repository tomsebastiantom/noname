import assert from "node:assert/strict";
import test from "node:test";
import { selectAffectedTestTargets } from "./gate-affected.mjs";

test("affected tests: server domain narrows to its domain directory", () => {
  const result = selectAffectedTestTargets([
    "packages/server/src/domains/agent/service.ts",
    "packages/server/src/domains/agent/service.test.ts",
  ]);
  assert.equal(result.broad, false);
  assert.deepEqual(result.targets, ["packages/server/src/domains/agent"]);
});

test("affected tests: non-domain server file widens to the server package", () => {
  const result = selectAffectedTestTargets(["packages/server/src/bootstrap.ts"]);
  assert.equal(result.broad, false);
  assert.deepEqual(result.targets, ["packages/server"]);
});

test("affected tests: shared contract or lockfile change falls back to full packages", () => {
  for (const file of [
    "packages/contracts/src/index.ts",
    "packages/shared/src/index.ts",
    "package.json",
    "bun.lock",
  ]) {
    const result = selectAffectedTestTargets([file]);
    assert.equal(result.broad, true, file);
    assert.ok(result.targets.includes("packages"), file);
  }
});

test("affected tests: client package, migration files, scripts, and docs", () => {
  assert.deepEqual(selectAffectedTestTargets(["packages/client/src/foo.tsx"]).targets, [
    "packages/client",
  ]);
  assert.deepEqual(selectAffectedTestTargets(["scripts/dev.mjs"]).targets, ["scripts"]);
  const migration = selectAffectedTestTargets(["packages/server/drizzle/0042_x.sql"]);
  assert.equal(migration.broad, false);
  assert.ok(migration.targets.includes("packages/server/src/domains/release"));
  assert.ok(migration.targets.includes("packages/server/src/migration-index-safety.test.ts"));
  assert.deepEqual(selectAffectedTestTargets(["docs/foo.md", "AGENTS.md"]).targets, []);
});
