import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { readJunitReport } from "./junit-report.mjs";

const BUN = process.versions.bun ? process.execPath : "bun";
const WRAPPER = resolve("scripts/gate-verify.mjs");
const PASS_XML = [
  '<testsuites name="bun test" tests="1" assertions="1" failures="0" skipped="0" time="0.01">',
  '  <testsuite name="unit"><testcase name="ok" classname="unit" file="ok.test.ts" assertions="1" /></testsuite>',
  "</testsuites>",
  "",
].join("\n");
const FAIL_XML = [
  '<testsuites name="bun test" tests="1" assertions="1" failures="1" skipped="0" time="0.01">',
  '  <testsuite name="unit"><testcase name="bad" classname="unit" file="bad.test.ts" assertions="1">',
  '    <failure type="AssertionError" message="expected 2 received 1" /></testcase></testsuite>',
  "</testsuites>",
  "",
].join("\n");

function makeProject(overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "noname-gate-verify-"));
  mkdirSync(join(dir, "steps"), { recursive: true });
  const scripts = {};
  for (const [name, file] of [
    ["check:contracts", "contracts"],
    ["lint", "lint"],
    ["format:check", "format"],
    ["typecheck", "typecheck"],
    ["test", "test"],
  ]) {
    scripts[name] = `bun steps/${file}.mjs`;
    const defaultCode = `console.log("step:${file} passed");\n`;
    writeFileSync(join(dir, "steps", `${file}.mjs`), overrides[file] ?? defaultCode);
  }
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "gate-fixture", scripts }, null, 2),
  );
  return dir;
}

const TEST_PASS = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { dirname } from "node:path";',
  "const file = process.env.LEAD_JUNIT_FILE;",
  `if (file) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, ${JSON.stringify(PASS_XML)}); }`,
  'console.log("step:test passed");',
  "",
].join("\n");
const TEST_FAIL = [
  'import { mkdirSync, writeFileSync } from "node:fs";',
  'import { dirname } from "node:path";',
  "const file = process.env.LEAD_JUNIT_FILE;",
  `if (file) { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, ${JSON.stringify(FAIL_XML)}); }`,
  'console.error("step:test failed");',
  "process.exit(1);",
  "",
].join("\n");

function runVerify(dir, envOverrides) {
  const env = { ...process.env };
  for (const key of ["LEAD_GATE_RESULT_FILE", "LEAD_JUNIT_FILE"]) delete env[key];
  return spawnSync(BUN, [WRAPPER], {
    cwd: dir,
    env: { ...env, ...envOverrides },
    encoding: "utf8",
  });
}

test(
  "gate-verify runs all verify steps, writes step JSON and keeps env unset behavior",
  { timeout: 120_000 },
  () => {
    const dir = makeProject({ test: TEST_PASS });
    try {
      const resultFile = join(dir, "out", "verify.json");
      const junitFile = join(dir, "out", "test.junit.xml");
      const passed = runVerify(dir, {
        LEAD_GATE_RESULT_FILE: resultFile,
        LEAD_JUNIT_FILE: junitFile,
      });
      assert.equal(passed.status, 0, passed.stderr);
      assert.match(passed.stdout, /step:contracts passed/);
      assert.match(passed.stdout, /step:test passed/);
      const result = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(result.protocol, 1);
      assert.equal(result.failedStep, null);
      assert.deepEqual(
        result.steps.map((step) => step.name),
        ["contracts", "lint", "format", "typecheck", "test"],
      );
      assert.equal(result.junitFile, junitFile);
      assert.equal(readJunitReport(junitFile).totals.tests, 1);

      rmSync(resultFile, { force: true });
      rmSync(junitFile, { force: true });
      const plain = runVerify(dir, {});
      assert.equal(plain.status, 0, plain.stderr);
      assert.equal(existsSync(resultFile), false);
      assert.equal(existsSync(junitFile), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "gate-verify attributes a lint failure, stops before later steps and keeps diagnostics",
  { timeout: 120_000 },
  () => {
    const dir = makeProject({
      contracts: 'console.log("step:contracts passed");\n',
      lint: 'console.error("packages/client/src/x.ts:12:3 lint error: unexpected token");\nprocess.exit(1);\n',
      test: TEST_PASS,
    });
    try {
      const resultFile = join(dir, "out", "verify.json");
      const junitFile = join(dir, "out", "test.junit.xml");
      const result = runVerify(dir, {
        LEAD_GATE_RESULT_FILE: resultFile,
        LEAD_JUNIT_FILE: junitFile,
      });
      assert.equal(result.status, 1);
      const summary = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(summary.failedStep, "lint");
      assert.equal(summary.failedExitCode, 1);
      assert.deepEqual(
        summary.steps.map((step) => step.name),
        ["contracts", "lint"],
      );
      assert.ok(summary.diagnostics.some((line) => /lint error/.test(line)));
      assert.equal(existsSync(junitFile), false);
      assert.match(result.stdout, /step:contracts passed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  "gate-verify attributes a test failure and keeps the JUnit file path",
  { timeout: 120_000 },
  () => {
    const dir = makeProject({ test: TEST_FAIL });
    try {
      const resultFile = join(dir, "out", "verify.json");
      const junitFile = join(dir, "out", "test.junit.xml");
      const result = runVerify(dir, {
        LEAD_GATE_RESULT_FILE: resultFile,
        LEAD_JUNIT_FILE: junitFile,
      });
      assert.equal(result.status, 1);
      const summary = JSON.parse(readFileSync(resultFile, "utf8"));
      assert.equal(summary.failedStep, "test");
      assert.equal(summary.failedExitCode, 1);
      assert.deepEqual(
        summary.steps.map((step) => step.name),
        ["contracts", "lint", "format", "typecheck", "test"],
      );
      assert.equal(summary.junitFile, junitFile);
      assert.equal(readJunitReport(junitFile).failedTests[0].name, "bad");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
