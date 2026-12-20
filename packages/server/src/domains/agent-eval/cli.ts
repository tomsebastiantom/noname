#!/usr/bin/env tsx
/**
 * Agent-eval CLI — the CI fixture-mode entry point (AR-E2).
 *
 * Usage:
 *   tsx packages/server/src/domains/agent-eval/cli.ts
 *   tsx .../cli.ts --mode=fixture --report=.dsh/scratch/agent-eval.json
 *   tsx .../cli.ts --suite=path/to/suite.json
 *   tsx .../cli.ts --mode=live         # exits 2 until AR-C1 supplies the gateway adapter
 *
 * Exit codes: 0 = every case passed; 1 = a case failed/errored; 2 = could not run
 * (invalid suite/args, live unavailable, unexpected error). Fixture mode reaches
 * no network, DB, queue or shared stack. `--store=clickhouse` is opt-in and only
 * appends results; it is never needed for CI.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { DomainError } from "../../kernel/errors/domain-error";
import { createClickHouseAgentEvalResultStorage } from "./adapters/clickhouse";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { agentEvalError } from "./errors";
import { runAgentEvalSuite } from "./runner";
import type { AgentEvalMode } from "./suite";
import { type AgentEvalSuite, parseAgentEvalSuiteJson } from "./suite";

interface CliArgs {
  mode: AgentEvalMode;
  suitePath: string | null;
  reportPath: string | null;
  store: "none" | "clickhouse";
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = { mode: "fixture", suitePath: null, reportPath: null, store: "none" };
  for (const arg of argv) {
    if (arg === "--mode=fixture" || arg === "--mode=live") {
      args.mode = arg.slice("--mode=".length) as AgentEvalMode;
    } else if (arg.startsWith("--suite=")) {
      args.suitePath = arg.slice("--suite=".length);
    } else if (arg.startsWith("--report=")) {
      args.reportPath = arg.slice("--report=".length);
    } else if (arg === "--store=clickhouse") {
      args.store = "clickhouse";
    } else if (arg === "--store=none") {
      args.store = "none";
    } else {
      throw agentEvalError("AGENT_EVAL_INVALID_ARGUMENT", `Unknown argument: ${arg}`, { arg });
    }
  }
  return args;
}

function loadSuite(path: string | null): AgentEvalSuite {
  if (!path) return FIRST_SLICE_SUITE;
  return parseAgentEvalSuiteJson(readFileSync(path, "utf8"));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const suite = loadSuite(args.suitePath);
  const run = await runAgentEvalSuite({
    suite,
    mode: args.mode,
    ...(args.store === "clickhouse"
      ? { resultStore: createClickHouseAgentEvalResultStorage() }
      : {}),
  });

  for (const result of run.results) {
    const failed = result.assertionResults.filter((assertion) => !assertion.passed);
    const label =
      result.outcome === "passed" ? "PASS" : result.outcome === "failed" ? "FAIL" : "ERROR";
    console.log(
      `${label} ${result.caseId} [${result.agentType}] assertions=${result.assertionResults.length} ` +
        `tools=${result.toolCalls.length} stopped=${result.stopReason} tokens=${result.tokens.total}`,
    );
    for (const assertion of failed) {
      console.log(`  - ${assertion.assertion}: ${assertion.detail}`);
    }
  }
  console.log(
    `agent-eval suite=${run.suiteId}@${run.suiteVersion} mode=${run.mode} ` +
      `passed=${run.passed} failed=${run.failed} error=${run.error} ` +
      `run=${run.runId} durationMs=${run.durationMs}`,
  );

  if (args.reportPath) {
    writeFileSync(args.reportPath, `${JSON.stringify(run, null, 2)}\n`, "utf8");
  }
  return run.failed === 0 && run.error === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
    .then((code) => process.exit(code))
    .catch((cause: unknown) => {
      const message = cause instanceof Error ? cause.message : String(cause);
      if (cause instanceof DomainError && cause.code === "AGENT_EVAL_LIVE_UNAVAILABLE") {
        console.error(`agent-eval: ${message}`);
        process.exit(2);
      }
      console.error(`agent-eval: cannot run: ${message}`);
      process.exit(2);
    });
}
