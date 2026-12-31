import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { parseJunitXml, readJunitReport } from "./junit-report.mjs";

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="2" failures="1" skipped="1" time="0.25">
  <testsuite name="sample.test.ts" file="sample.test.ts">
    <testsuite name="math" file="sample.test.ts">
      <testcase name="adds" classname="math" file="sample.test.ts" line="3" assertions="1" />
      <testcase name="fails" classname="math" file="sample.test.ts" line="4" assertions="1">
        <failure type="AssertionError" message="expected 3 &amp; got 2&#10;second line">stack</failure>
      </testcase>
      <testcase name="skips" classname="math" file="sample.test.ts" line="5">
        <skipped />
      </testcase>
    </testsuite>
  </testsuite>
</testsuites>`;

test("JUnit parser reads totals, failed identities, messages and skipped", () => {
  const parsed = parseJunitXml(SAMPLE);
  assert.equal(parsed.status, "parsed");
  assert.deepEqual(parsed.totals, {
    tests: 3,
    failures: 1,
    skipped: 1,
    assertions: 2,
    timeMs: 250,
  });
  assert.deepEqual(parsed.failedTests, [
    {
      file: "sample.test.ts",
      suite: "math",
      name: "fails",
      message: "expected 3 & got 2 second line",
    },
  ]);
});

test("JUnit parser accepts a valid empty report and nested top-level testcases", () => {
  const empty = parseJunitXml(
    '<testsuites name="bun test" tests="0" assertions="0" failures="0" skipped="0" time="0"><testsuite name="affected-tests" tests="0" /></testsuites>',
  );
  assert.equal(empty.status, "parsed");
  assert.equal(empty.totals.tests, 0);
  assert.deepEqual(empty.failedTests, []);

  const flat = parseJunitXml(
    '<testsuites tests="1" failures="0" skipped="0" assertions="1" time="0"><testsuite name="file"><testcase name="ok" file="a.test.ts" /></testsuite></testsuites>',
  );
  assert.equal(flat.status, "parsed");
  assert.equal(flat.totals.tests, 1);
});

test("JUnit parser deduplicates failed tests by file, suite and name", () => {
  const duplicate = `<testsuites tests="2" failures="2" skipped="0" assertions="2" time="0"><testsuite name="unit">
    <testcase name="same" classname="unit" file="a.test.ts"><failure message="first" /></testcase>
    <testcase name="same" classname="unit" file="a.test.ts"><failure message="second" /></testcase>
  </testsuite></testsuites>`;
  const parsed = parseJunitXml(duplicate);
  assert.equal(parsed.status, "parsed");
  assert.equal(parsed.totals.failures, 2);
  assert.equal(parsed.failedTests.length, 1);
  assert.equal(parsed.failedTests[0].name, "same");
});

test("JUnit parser marks empty, malformed and unclosed reports invalid", () => {
  assert.equal(parseJunitXml("").status, "invalid");
  assert.equal(parseJunitXml("<not-testsuites />").status, "invalid");
  assert.equal(parseJunitXml("<testsuites tests='1'><testsuite>").status, "invalid");
  assert.equal(parseJunitXml('<testsuites tests="1">').status, "invalid");
});

test("readJunitReport distinguishes missing, invalid and parsed files", () => {
  const dir = mkdtempSync(join(tmpdir(), "noname-junit-"));
  try {
    const missing = readJunitReport(join(dir, "none.xml"));
    assert.equal(missing.status, "missing");
    const invalidFile = join(dir, "invalid.xml");
    writeFileSync(invalidFile, "<testsuites>");
    assert.equal(readJunitReport(invalidFile).status, "invalid");
    const goodFile = join(dir, "good.xml");
    writeFileSync(goodFile, SAMPLE);
    const good = readJunitReport(goodFile);
    assert.equal(good.status, "parsed");
    assert.equal(good.totals.tests, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
