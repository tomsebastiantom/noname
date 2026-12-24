/**
 * Agent-eval CLI logic — the CI fixture-mode and bounded live-smoke runner (AR-E2/AR-C2).
 *
 * Entry point: `packages/server/src/composition/agent-eval-cli.ts` (`pnpm agent:eval`), which loads
 * `.env` and injects the live runtime factory (Postgres + Vault composition). This domain module
 * never imports the composition root, the database handle or env-loading code; live mode receives
 * its gateway + selection resolver through `AgentEvalCliDeps` (review round 2 P2-J).
 *
 * Usage (via `pnpm agent:eval`):
 *   pnpm agent:eval
 *   pnpm agent:eval --mode=fixture --report=.dsh/scratch/agent-eval.json
 *   pnpm agent:eval --suite=path/to/suite.json
 *   pnpm agent:eval --case=site-builder.golden --mode=live --model-provider=<providerId> \
 *     --model=<modelId> --max-output-tokens=256 --max-steps=6
 *
 * Exit codes: 0 = every case passed; 1 = a case failed/errored (including an ineligible credential
 * surfaced as a case error at model-call time); 2 = could not run (invalid suite/args, live mode
 * unavailable because DATABASE_URL or Vault env is missing, unexpected error). Fixture mode reaches
 * no network, DB, queue or shared stack. `--store=clickhouse` is opt-in and only appends results; it
 * is never needed for CI. Live mode uses the real native loop and the `llm` gateway only - no env
 * key or env model is read; the composition root injects a gateway + per-case selection resolver
 * (LLM RFC). Without them live exits 2, never a fake fixture result.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createClickHouseAgentEvalResultStorage } from "./adapters/clickhouse";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import { agentEvalError } from "./errors";
import {
  type AgentEvalLiveAdapter,
  type AgentEvalLiveRuntime,
  type AgentEvalLiveRuntimeFactory,
  createLiveEval,
} from "./live";
import type { NativeEvalTelemetry } from "./native-driver";
import { runAgentEvalSuite } from "./runner";
import type { AgentEvalMode, AgentEvalSuite } from "./suite";
import { parseAgentEvalSuiteJson } from "./suite";

/** Injected by the composition-root entry (`composition/agent-eval-cli.ts`). */
export interface AgentEvalCliDeps {
  createLiveEvalRuntime: AgentEvalLiveRuntimeFactory;
  /** Output sink; defaults to `console.log`. */
  log?: (line: string) => void;
  /** Report writer; defaults to `writeFileSync(path, JSON, "utf8")`. */
  writeReport?: (path: string, run: Awaited<ReturnType<typeof runAgentEvalSuite>>) => void;
}

interface CliArgs {
  mode: AgentEvalMode;
  suitePath: string | null;
  reportPath: string | null;
  store: "none" | "clickhouse";
  modelProvider: string | null;
  model: string | null;
  caseIds: string[];
  maxOutputTokens: number | null;
  maxSteps: number | null;
}

function parsePositiveInt(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw agentEvalError("AGENT_EVAL_INVALID_ARGUMENT", `${flag} must be a positive integer`, {
      flag,
      value,
    });
  }
  return parsed;
}

function parseArgs(argv: readonly string[]): CliArgs {
  const args: CliArgs = {
    mode: "fixture",
    suitePath: null,
    reportPath: null,
    store: "none",
    modelProvider: null,
    model: null,
    caseIds: [],
    maxOutputTokens: null,
    maxSteps: null,
  };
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
    } else if (arg.startsWith("--model=")) {
      args.model = arg.slice("--model=".length);
    } else if (arg.startsWith("--model-provider=")) {
      args.modelProvider = arg.slice("--model-provider=".length);
    } else if (arg.startsWith("--case=")) {
      args.caseIds.push(
        ...arg
          .slice("--case=".length)
          .split(",")
          .map((value) => value.trim())
          .filter(Boolean),
      );
    } else if (arg.startsWith("--max-output-tokens=")) {
      args.maxOutputTokens = parsePositiveInt(
        arg.slice("--max-output-tokens=".length),
        "--max-output-tokens",
      );
    } else if (arg.startsWith("--max-steps=")) {
      args.maxSteps = parsePositiveInt(arg.slice("--max-steps=".length), "--max-steps");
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

function filterSuite(suite: AgentEvalSuite, caseIds: readonly string[]): AgentEvalSuite {
  if (caseIds.length === 0) return suite;
  const wanted = new Set(caseIds);
  const cases = suite.cases.filter((entry) => wanted.has(entry.id));
  const chains = (suite.chains ?? []).filter((entry) => wanted.has(entry.id));
  const found = new Set([...cases.map((entry) => entry.id), ...chains.map((entry) => entry.id)]);
  const unknown = caseIds.filter((id) => !found.has(id));
  if (unknown.length > 0) {
    throw agentEvalError(
      "AGENT_EVAL_INVALID_ARGUMENT",
      `Unknown case id(s): ${unknown.join(", ")}`,
      {
        unknown,
      },
    );
  }
  return { ...suite, cases, chains };
}

/** Run the CLI for one argv; throws typed `agentEvalError`s on invalid args / unavailable live mode. */
export async function runAgentEvalCli(
  argv: readonly string[],
  deps: AgentEvalCliDeps,
): Promise<number> {
  const log = deps.log ?? ((line: string) => console.log(line));
  const writeReport =
    deps.writeReport ??
    ((path: string, run: Awaited<ReturnType<typeof runAgentEvalSuite>>) => {
      writeFileSync(path, `${JSON.stringify(run, null, 2)}\n`, "utf8");
    });
  const args = parseArgs(argv);
  const suite = filterSuite(loadSuite(args.suitePath), args.caseIds);
  const telemetry: NativeEvalTelemetry[] = [];
  let liveAdapter: AgentEvalLiveAdapter | undefined;
  let liveRuntime: AgentEvalLiveRuntime | undefined;
  if (args.mode === "live") {
    if ((args.modelProvider === null) !== (args.model === null)) {
      throw agentEvalError(
        "AGENT_EVAL_INVALID_ARGUMENT",
        "--model-provider and --model must be passed together (structured { providerId, modelId } reference)",
      );
    }
    const requestedModel =
      args.modelProvider && args.model
        ? { providerId: args.modelProvider, modelId: args.model }
        : null;
    const runtime = deps.createLiveEvalRuntime({
      ...(requestedModel ? { requestedModel } : {}),
    });
    if (!runtime.ok) {
      throw agentEvalError(
        "AGENT_EVAL_LIVE_UNAVAILABLE",
        `Agent eval live mode is not available: ${runtime.reason}`,
        { reason: runtime.reason },
        503,
      );
    }
    liveRuntime = runtime.runtime;
    liveAdapter = createLiveEval({
      gateway: liveRuntime.gateway,
      resolveRunSelection: liveRuntime.resolveRunSelection,
      // Production per-attempt admission + usage attribution hooks: the live driver must enforce
      // the same caps and record attributed rows as a worker run (review round 2 P2-3).
      ...(liveRuntime.assertAttemptAdmission
        ? { assertAttemptAdmission: liveRuntime.assertAttemptAdmission }
        : {}),
      ...(liveRuntime.recordUsage ? { recordUsage: liveRuntime.recordUsage } : {}),
      ...(args.maxOutputTokens !== null ? { maxOutputTokens: args.maxOutputTokens } : {}),
      ...(args.maxSteps !== null ? { maxSteps: args.maxSteps } : {}),
      telemetry: (entry) => telemetry.push(entry),
    });
    const availability = liveAdapter.availability();
    if (!availability.available) {
      throw agentEvalError(
        "AGENT_EVAL_LIVE_UNAVAILABLE",
        `Agent eval live mode is not available: ${availability.reason ?? "live adapter is unavailable"}`,
        { reason: availability.reason },
        503,
      );
    }
    const modelLabel = requestedModel
      ? `${requestedModel.providerId}/${requestedModel.modelId} (explicit, validated by llm selection)`
      : "selection default (llm policy)";
    log(
      `agent-eval live: model=${modelLabel} ` +
        `maxOutputTokens=${args.maxOutputTokens ?? "unset"} maxSteps=${args.maxSteps ?? "unset"}`,
    );
  }
  let run: Awaited<ReturnType<typeof runAgentEvalSuite>>;
  try {
    run = await runAgentEvalSuite({
      suite,
      mode: args.mode,
      ...(liveAdapter ? { liveAdapter } : {}),
      ...(args.store === "clickhouse"
        ? { resultStore: createClickHouseAgentEvalResultStorage() }
        : {}),
    });
  } finally {
    await liveRuntime?.close();
  }

  for (const result of run.results) {
    const failed = result.assertionResults.filter((assertion) => !assertion.passed);
    const label =
      result.outcome === "passed" ? "PASS" : result.outcome === "failed" ? "FAIL" : "ERROR";
    log(
      `${label} ${result.caseId} [${result.agentType}] assertions=${result.assertionResults.length} ` +
        `tools=${result.toolCalls.length} stopped=${result.stopReason} tokens=${result.tokens.total} ` +
        `costMicros=${result.costMicros ?? "unknown"} durationMs=${result.durationMs}`,
    );
    for (const assertion of failed) {
      log(`  - ${assertion.assertion}: ${assertion.detail}`);
    }
  }
  if (args.mode === "live") {
    for (const entry of telemetry) {
      log(
        `live telemetry case=${entry.caseId}${entry.stepId ? `:${entry.stepId}` : ""} ` +
          `model=${entry.model ?? "unknown"} provider=${entry.provider ?? "unknown"} ` +
          `attempts=${entry.attempts} requests=${entry.requests} costMicros=${entry.costMicros ?? "unknown"}`,
      );
    }
  }
  log(
    `agent-eval suite=${run.suiteId}@${run.suiteVersion} mode=${run.mode} ` +
      `passed=${run.passed} failed=${run.failed} error=${run.error} ` +
      `run=${run.runId} durationMs=${run.durationMs}`,
  );

  if (args.reportPath) {
    writeReport(args.reportPath, run);
  }
  return run.failed === 0 && run.error === 0 ? 0 : 1;
}
