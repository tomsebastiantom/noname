/**
 * Focused parser for Bun's JUnit XML reporter output.
 *
 * The lead service reads the XML produced by Bun 1.5.0 and stores only compact
 * totals and failed test identities for requests/notifications. Missing or
 * malformed reports are typed outcomes, never exceptions that break a gate.
 */
import { existsSync, readFileSync } from "node:fs";

function decodeXml(value) {
  return String(value ?? "").replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (match, entity) => {
      if (entity === "amp") return "&";
      if (entity === "lt") return "<";
      if (entity === "gt") return ">";
      if (entity === "quot") return '"';
      if (entity === "apos") return "'";
      if (entity.startsWith("#x")) return String.fromCodePoint(parseInt(entity.slice(2), 16));
      return String.fromCodePoint(parseInt(entity.slice(1), 10));
    },
  );
}

function parseAttributes(raw) {
  const attributes = {};
  const source = String(raw ?? "");
  const pattern = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match;
  while ((match = pattern.exec(source)) !== null) {
    attributes[match[1]] = decodeXml(match[2] ?? match[3] ?? "");
  }
  return attributes;
}

function numberOr(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function compactMessage(value) {
  const text = decodeXml(value).replace(/\s+/g, " ").trim();
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}

/**
 * Parse one Bun JUnit XML document.
 * @param {string} xml
 * @returns {{status:"parsed"|"invalid", totals?:object, failedTests?:Array, error?:string}}
 */
export function parseJunitXml(xml) {
  if (typeof xml !== "string" || xml.trim().length === 0) {
    return { status: "invalid", error: "empty JUnit XML" };
  }
  const source = xml.trim();
  const rootTestsuites = source.match(/<testsuites\b([^>]*)>/);
  const rootTestsuite = source.match(/<testsuite\b([^>]*)>/);
  if (!rootTestsuites && !rootTestsuite) {
    return { status: "invalid", error: "missing testsuites/testsuite root element" };
  }
  const rootAttrsRaw = rootTestsuites?.[1] ?? rootTestsuite?.[1] ?? "";
  const selfClosingRoot = /\/\s*$/.test(rootAttrsRaw);
  if (!selfClosingRoot) {
    const hasClose = rootTestsuites
      ? /<\/testsuites\s*>/.test(source) || /<testsuites\b[^>]*\/\s*>/.test(source)
      : /<\/testsuite\s*>/.test(source) || /<testsuite\b[^>]*\/\s*>/.test(source);
    if (!hasClose) return { status: "invalid", error: "JUnit XML root element is not closed" };
  }
  const rootAttrs = parseAttributes(rootAttrsRaw.replace(/\/\s*$/, ""));

  const failedTests = [];
  let computedTests = 0;
  let computedFailures = 0;
  let computedSkipped = 0;
  let computedAssertions = 0;
  const testcasePattern = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
  let match;
  while ((match = testcasePattern.exec(source)) !== null) {
    const attributes = parseAttributes(match[1]);
    const inner = match[2] ?? "";
    computedTests += 1;
    computedAssertions += numberOr(attributes.assertions, 0);
    if (/<skipped\b/.test(inner)) computedSkipped += 1;
    const failure = inner.match(/<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\s*>)/);
    if (failure) {
      computedFailures += 1;
      const failureAttrs = parseAttributes(failure[2]);
      const message = failureAttrs.message ?? failure[3] ?? "";
      failedTests.push({
        file: attributes.file ?? null,
        suite: attributes.classname ?? null,
        name: attributes.name ?? "",
        message: compactMessage(message),
      });
    }
  }
  const totals = {
    tests: numberOr(rootAttrs.tests, computedTests),
    failures: numberOr(rootAttrs.failures, computedFailures),
    skipped: numberOr(rootAttrs.skipped, computedSkipped),
    assertions: numberOr(rootAttrs.assertions, computedAssertions),
    timeMs: Math.round(numberOr(rootAttrs.time, 0) * 1000),
  };
  const seen = new Set();
  const uniqueFailedTests = failedTests.filter((test) => {
    const key = `${test.file ?? ""}|${test.suite ?? ""}|${test.name ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { status: "parsed", totals, failedTests: uniqueFailedTests };
}

/**
 * Read and parse a JUnit file without throwing.
 * @param {string|null|undefined} file
 * @returns {{status:"parsed"|"missing"|"invalid", file:string|null, totals?:object, failedTests?:Array, error?:string}}
 */
export function readJunitReport(file) {
  const path = typeof file === "string" && file.trim().length > 0 ? file : null;
  if (path === null) {
    return { status: "missing", file: null, error: "no JUnit path was supplied" };
  }
  if (!existsSync(path)) {
    return { status: "missing", file: path, error: "JUnit file was not created" };
  }
  let xml;
  try {
    xml = readFileSync(path, "utf8");
  } catch (error) {
    return { status: "invalid", file: path, error: error?.message ?? String(error) };
  }
  const parsed = parseJunitXml(xml);
  if (parsed.status === "invalid") {
    return { status: "invalid", file: path, error: parsed.error };
  }
  return { status: "parsed", file: path, totals: parsed.totals, failedTests: parsed.failedTests };
}
