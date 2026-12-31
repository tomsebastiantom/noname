/**
 * Shared helpers for gate test invocations.
 *
 * When the lead service sets LEAD_JUNIT_FILE to an absolute unique path, Bun
 * test invocations add its native JUnit reporter writing exactly that file.
 * When the variable is unset or empty the original arguments are unchanged.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function leadJunitFile(env = process.env) {
  const value = typeof env.LEAD_JUNIT_FILE === "string" ? env.LEAD_JUNIT_FILE.trim() : "";
  return value.length > 0 ? value : null;
}

export function junitReporterArgs(env = process.env) {
  const file = leadJunitFile(env);
  if (file === null) return [];
  mkdirSync(dirname(file), { recursive: true });
  return ["--reporter=junit", `--reporter-outfile=${file}`];
}

/** Insert the reporter arguments after the `test` command token, preserving all other args. */
export function withJunitReporter(args, env = process.env) {
  const reporter = junitReporterArgs(env);
  if (reporter.length === 0) return [...args];
  const index = args.indexOf("test");
  const at = index >= 0 ? index + 1 : args.length;
  return [...args.slice(0, at), ...reporter, ...args.slice(at)];
}

const EMPTY_REPORT = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<testsuites name="bun test" tests="0" assertions="0" failures="0" skipped="0" time="0">',
  '  <testsuite name="affected-tests" tests="0" assertions="0" failures="0" skipped="0" time="0" />',
  "</testsuites>",
  "",
].join("\n");

/** Explicit valid empty report for “no tests selected” (e.g. docs-only affected diff). */
export function writeEmptyJunitReport(env = process.env) {
  const file = leadJunitFile(env);
  if (file === null) return null;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, EMPTY_REPORT);
  return file;
}
