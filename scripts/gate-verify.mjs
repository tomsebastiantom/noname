#!/usr/bin/env bun
/**
 * Canonical verify runner for humans and the wave gate.
 *
 * Runs the full verify chain in cheap-first fail-fast order, streams child
 * output unchanged, and (when the lead service sets LEAD_GATE_RESULT_FILE)
 * writes a protocol-1 JSON summary naming the failed step with compact
 * diagnostics. The test step calls `bun run test`, whose wrapper adds the
 * JUnit reporter when LEAD_JUNIT_FILE is set.
 */
import { spawn } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { leadJunitFile } from "./gate-test-runner.mjs";

const BUN = process.versions.bun ? process.execPath : "bun";
const STEPS = [
  { name: "contracts", command: ["run", "check:contracts"] },
  { name: "lint", command: ["run", "lint"] },
  { name: "format", command: ["run", "format:check"] },
  { name: "typecheck", command: ["run", "typecheck"] },
  { name: "test", command: ["run", "test"], junit: true },
];

const MAX_HEAD = 128 * 1024;
const MAX_TAIL = 8 * 1024;

function runStep(step) {
  return new Promise((resolveStep) => {
    const started = Date.now();
    const child = spawn(BUN, step.command, {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let head = "";
    let headBytes = 0;
    let tail = "";
    let spawnError = null;
    const collect = (chunk) => {
      const text = chunk.toString("utf8");
      if (headBytes < MAX_HEAD) {
        const part = text.slice(0, Math.max(0, MAX_HEAD - headBytes));
        head += part;
        headBytes += Buffer.byteLength(part);
      }
      tail = (tail + text).slice(-MAX_TAIL);
    };
    const stream = (target, chunk) => {
      try {
        target.write(chunk);
      } catch {
        /* parent output closed; keep collecting for the result file */
      }
    };
    child.stdout.on("data", (chunk) => {
      collect(chunk);
      stream(process.stdout, chunk);
    });
    child.stderr.on("data", (chunk) => {
      collect(chunk);
      stream(process.stderr, chunk);
    });
    child.on("error", (error) => {
      spawnError = error.message;
    });
    child.on("close", (code, signal) => {
      const exitCode = code ?? (signal ? 1 : 1);
      resolveStep({
        exitCode: spawnError ? 1 : exitCode,
        durationMs: Date.now() - started,
        head,
        tail,
        ...(spawnError ? { error: spawnError } : {}),
      });
    });
  });
}

function compactDiagnostics(stepName, text) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const pattern =
    stepName === "typecheck"
      ? /\berror TS\d+:|\berror\b|\.tsx?\(\d+,\d+\)|\.tsx?:\d+:\d+/i
      : stepName === "lint" || stepName === "format"
        ? /\b(error|warning)\b|\.(tsx?|jsx?|mjs|cjs|json|md|css)\b/i
        : /error|fail|missing|expected|invalid|contract/i;
  const matched = lines.filter((line) => pattern.test(line));
  const chosen = matched.length > 0 ? matched : lines.slice(-12);
  return [...new Set(chosen)].slice(0, 12).map((line) => line.slice(0, 400));
}

function writeGateResult(result, env = process.env) {
  const file =
    typeof env.LEAD_GATE_RESULT_FILE === "string" ? env.LEAD_GATE_RESULT_FILE.trim() : "";
  if (file.length === 0) return;
  mkdirSync(dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(result, null, 2)}\n`);
  renameSync(temporary, file);
}

async function main() {
  const result = {
    protocol: 1,
    steps: [],
    failedStep: null,
    failedExitCode: null,
    diagnostics: [],
    junitFile: leadJunitFile(process.env),
  };
  for (const step of STEPS) {
    const outcome = await runStep(step);
    result.steps.push({
      name: step.name,
      exitCode: outcome.exitCode,
      durationMs: outcome.durationMs,
    });
    if (outcome.exitCode !== 0) {
      result.failedStep = step.name;
      result.failedExitCode = outcome.exitCode;
      result.diagnostics =
        step.name === "test"
          ? []
          : compactDiagnostics(step.name, `${outcome.head}\n${outcome.tail}`);
      if (outcome.error) result.error = outcome.error;
      writeGateResult(result);
      process.exit(outcome.exitCode);
    }
  }
  writeGateResult(result);
  process.exit(0);
}

await main();
