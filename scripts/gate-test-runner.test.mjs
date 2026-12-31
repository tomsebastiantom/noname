import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import {
  junitReporterArgs,
  withJunitReporter,
  writeEmptyJunitReport,
} from "./gate-test-runner.mjs";
import { readJunitReport } from "./junit-report.mjs";

const BUN = process.versions.bun ? process.execPath : "bun";
const WRAPPER = resolve("scripts/run-gate-tests.mjs");

test("JUnit reporter args are added only when LEAD_JUNIT_FILE is non-empty", () => {
  const dir = mkdtempSync(join(tmpdir(), "noname-junit-args-"));
  try {
    const file = join(dir, "reports", "test.xml");
    assert.deepEqual(junitReporterArgs({}), []);
    assert.deepEqual(junitReporterArgs({ LEAD_JUNIT_FILE: "   " }), []);
    assert.deepEqual(withJunitReporter(["--no-env-file", "test", "--parallel", "packages"], {}), [
      "--no-env-file",
      "test",
      "--parallel",
      "packages",
    ]);
    assert.deepEqual(junitReporterArgs({ LEAD_JUNIT_FILE: file }), [
      "--reporter=junit",
      `--reporter-outfile=${file}`,
    ]);
    assert.deepEqual(
      withJunitReporter(["--no-env-file", "test", "--parallel", "packages"], {
        LEAD_JUNIT_FILE: file,
      }),
      [
        "--no-env-file",
        "test",
        "--reporter=junit",
        `--reporter-outfile=${file}`,
        "--parallel",
        "packages",
      ],
    );
    assert.equal(existsSync(join(dir, "reports")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "run-gate-tests preserves exit code and writes JUnit only at the exact env path",
  { timeout: 120_000 },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "noname-run-gate-tests-"));
    try {
      writeFileSync(
        join(dir, "pass.test.ts"),
        'import { test, expect } from "bun:test"; test("passes", () => expect(1).toBe(1));\n',
      );
      writeFileSync(
        join(dir, "fail.test.ts"),
        'import { test, expect } from "bun:test"; test("fails", () => expect(1).toBe(2));\n',
      );
      const baseEnv = { ...process.env };
      delete baseEnv.LEAD_JUNIT_FILE;
      const run = (args, env) =>
        spawnSync(BUN, [WRAPPER, "--no-env-file", "test", "--timeout=30000", ...args], {
          cwd: dir,
          env,
          encoding: "utf8",
        });
      const unsetPath = join(dir, "unset", "never.xml");
      delete process.env.LEAD_JUNIT_FILE;
      const withoutEnv = run(["pass.test.ts"], { ...baseEnv, LEAD_JUNIT_FILE: "" });
      assert.equal(withoutEnv.status, 0, withoutEnv.stderr);
      assert.equal(existsSync(unsetPath), false);

      const passXml = join(dir, "reports with spaces", "pass.xml");
      const pass = run(["pass.test.ts"], { ...baseEnv, LEAD_JUNIT_FILE: passXml });
      assert.equal(pass.status, 0, pass.stderr);
      assert.equal(readJunitReport(passXml).status, "parsed");
      assert.equal(readJunitReport(passXml).totals.tests, 1);

      const failXml = join(dir, "reports", "fail.xml");
      const fail = run(["fail.test.ts"], { ...baseEnv, LEAD_JUNIT_FILE: failXml });
      assert.notEqual(fail.status, 0);
      const parsed = readJunitReport(failXml);
      assert.equal(parsed.status, "parsed");
      assert.equal(parsed.totals.failures, 1);
      assert.equal(parsed.failedTests[0].name, "fails");
      assert.match(readFileSync(join(dir, "pass.test.ts"), "utf8"), /passes/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test("writeEmptyJunitReport writes a valid zero-test report only when requested", () => {
  const dir = mkdtempSync(join(tmpdir(), "noname-empty-junit-"));
  try {
    assert.equal(writeEmptyJunitReport({}), null);
    const file = join(dir, "empty.xml");
    assert.equal(writeEmptyJunitReport({ LEAD_JUNIT_FILE: file }), file);
    const parsed = readJunitReport(file);
    assert.equal(parsed.status, "parsed");
    assert.equal(parsed.totals.tests, 0);
    assert.deepEqual(parsed.failedTests, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "gate-affected-tests writes an explicit empty JUnit report for a docs-only diff",
  { timeout: 120_000 },
  () => {
    const dir = mkdtempSync(join(tmpdir(), "noname-affected-junit-"));
    const env = {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.com",
    };
    const git = (args) => spawnSync("git", ["-C", dir, ...args], { env, encoding: "utf8" });
    try {
      git(["init", "-b", "main"]);
      git(["config", "user.email", "test@example.com"]);
      git(["config", "user.name", "Test"]);
      writeFileSync(join(dir, "README.md"), "base\n");
      git(["add", "README.md"]);
      git(["commit", "-m", "base"]);
      const base = git(["rev-parse", "HEAD"]).stdout.trim();
      mkdirSync(join(dir, "docs"), { recursive: true });
      writeFileSync(join(dir, "docs", "note.md"), "docs\n");
      git(["add", "docs/note.md"]);
      git(["commit", "-m", "docs"]);
      const head = git(["rev-parse", "HEAD"]).stdout.trim();
      const xml = join(dir, "out", "affected.xml");
      const run = spawnSync(
        BUN,
        [resolve("scripts/gate-affected-tests.mjs"), "--base", base, "--head", head],
        { cwd: dir, env: { ...env, LEAD_JUNIT_FILE: xml }, encoding: "utf8" },
      );
      assert.equal(run.status, 0, run.stderr);
      const parsed = readJunitReport(xml);
      assert.equal(parsed.status, "parsed");
      assert.equal(parsed.totals.tests, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
