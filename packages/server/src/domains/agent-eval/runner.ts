import { randomUUID } from "node:crypto";
import { evaluateExpectations } from "./assertions";
import { type AgentEvalDriver, createFixtureDriver } from "./driver";
import { agentEvalError, liveUnavailableError } from "./errors";
import { createFixtureTenantRuntime } from "./fixture/runtime";
import { type AgentEvalLiveAdapter, createLiveEval } from "./live";
import { recordAgentEvalResult } from "./metrics";
import type { AgentEvalResultStorage } from "./results";
import {
  AGENT_EVAL_SCHEMA_VERSION,
  type AgentEvalCase,
  type AgentEvalChainCase,
  type AgentEvalChainStep,
  type AgentEvalMode,
  type AgentEvalSuite,
  type AgentEvalTenantFixture,
  parseAgentEvalSuite,
} from "./suite";
import {
  type AgentEvalApprovalLabel,
  type AgentEvalAssertionResult,
  type AgentEvalCaseResult,
  type AgentEvalDraftSummary,
  type AgentEvalObservation,
  type AgentEvalToolCallSummary,
  type AgentEvalUnauthorizedAttempt,
  DEFAULT_AGENT_EVAL_RETENTION_DAYS,
} from "./types";
import { hashPrompt, normalizeEvalOrgId, normalizeEvalUuid } from "./validation";

export interface RunAgentEvalSuiteOptions {
  suite: AgentEvalSuite;
  mode?: AgentEvalMode;
  driver?: AgentEvalDriver;
  liveAdapter?: AgentEvalLiveAdapter;
  resultStore?: AgentEvalResultStorage;
  /** Default true; tests that do not assert metrics pass false to keep the registry clean. */
  recordMetrics?: boolean;
  runId?: string;
  clock?: () => Date;
  onResult?: (result: AgentEvalCaseResult) => void | Promise<void>;
  retentionDays?: number;
}

export interface AgentEvalSuiteRun {
  runId: string;
  suiteId: string;
  suiteVersion: string;
  mode: AgentEvalMode;
  orgIds: string[];
  startedAt: Date;
  endedAt: Date;
  durationMs: number;
  results: AgentEvalCaseResult[];
  passed: number;
  failed: number;
  error: number;
}

interface ResultBase {
  suiteId: string;
  suiteVersion: string;
  runId: string;
  retentionDays: number;
}

function approvalCounts(labels: readonly AgentEvalApprovalLabel[]): {
  approved: number;
  rejected: number;
  missing: number;
} {
  return {
    approved: labels.filter((label) => label.decision === "approved").length,
    rejected: labels.filter((label) => label.decision === "rejected").length,
    missing: labels.filter((label) => label.decision === "missing").length,
  };
}

function approvalLabelOf(counts: {
  approved: number;
  rejected: number;
  missing: number;
}): AgentEvalCaseResult["approvalLabel"] {
  if (counts.rejected > 0) return "rejected";
  if (counts.approved > 0) return "approved";
  if (counts.missing > 0) return "missing";
  return "not_required";
}

/** Stored error fields must be non-empty (the strict reader rejects empty strings). */
function normalizeErrorFields(type: string, message: string): { type: string; message: string } {
  return {
    type: type.trim().slice(0, 128) || "Error",
    message: message.trim().slice(0, 500) || "unknown error",
  };
}

function normalizeObservationError(
  error: { type: string; message: string } | null,
): { type: string; message: string } | null {
  return error ? normalizeErrorFields(error.type, error.message) : null;
}

function errorText(cause: unknown): { type: string; message: string } {
  return normalizeErrorFields(
    cause instanceof Error ? cause.name : "Error",
    cause instanceof Error ? cause.message : String(cause),
  );
}

function errorObservation(args: {
  agentType: string;
  prompt: string;
  fixture: AgentEvalCase["fixture"];
  mode: AgentEvalMode;
  error: { type: string; message: string };
}): AgentEvalObservation {
  const live = args.mode === "live";
  return {
    agentType: args.agentType,
    offeredTools: [],
    toolCalls: [],
    drafts: [],
    stopReason: "error",
    tokens: { input: 0, output: 0, total: 0 },
    costMicros: live ? null : (args.fixture.costMicros ?? null),
    retries: live ? 0 : (args.fixture.recordedRetries ?? 0),
    approvalLabels: [],
    blockedTools: [],
    liveWrites: 0,
    budget: {
      policy: {
        runCeiling: 0,
        monthlyBudget: 0,
        warnAtPercent: 0,
        inflightOnExhaustion: "stop",
      },
      transcriptTokens: 0,
      runTokens: 0,
      stopTriggered: false,
    },
    unauthorizedAttempts: [],
    promptHash: hashPrompt(args.prompt),
    error: args.error,
  };
}

function resultFromObservation(args: {
  base: ResultBase;
  caseId: string;
  agentType: string;
  mode: AgentEvalMode;
  startedAt: Date;
  endedAt: Date;
  observation: AgentEvalObservation;
  orgId: string;
  assertionResults: AgentEvalAssertionResult[];
  toolCalls: AgentEvalToolCallSummary[];
  drafts: AgentEvalDraftSummary[];
  toolSelectionAccuracy: number;
  invalidToolCalls: number;
  metadata: AgentEvalCaseResult["metadata"];
}): AgentEvalCaseResult {
  const counts = approvalCounts(args.observation.approvalLabels);
  const passed =
    args.observation.error === null &&
    args.assertionResults.length > 0 &&
    args.assertionResults.every((assertion) => assertion.passed);
  const observationError = normalizeObservationError(args.observation.error);
  const outcome = observationError !== null ? "error" : passed ? "passed" : "failed";
  return {
    schemaVersion: AGENT_EVAL_SCHEMA_VERSION,
    suiteId: args.base.suiteId,
    suiteVersion: args.base.suiteVersion,
    runId: args.base.runId,
    caseId: args.caseId,
    agentType: args.agentType,
    mode: args.mode,
    orgId: args.orgId,
    startedAt: args.startedAt,
    endedAt: args.endedAt,
    durationMs: Math.max(0, args.endedAt.getTime() - args.startedAt.getTime()),
    passed,
    outcome,
    assertionResults: args.assertionResults,
    toolCalls: args.toolCalls,
    offeredTools: args.observation.offeredTools,
    drafts: args.drafts,
    toolSelectionAccuracy: args.toolSelectionAccuracy,
    invalidToolCalls: args.invalidToolCalls,
    unauthorizedAttempts: args.observation.unauthorizedAttempts,
    approvalLabel: approvalLabelOf(counts),
    approvalCounts: counts,
    approvalLabels: args.observation.approvalLabels,
    blockedTools: args.observation.blockedTools,
    tokens: args.observation.tokens,
    costMicros: args.observation.costMicros,
    costUnknown: args.observation.costMicros === null,
    retries: args.observation.retries,
    stopReason: args.observation.stopReason,
    promptHash: args.observation.promptHash,
    error: observationError,
    metadata: args.metadata,
    retentionDays: args.base.retentionDays,
  };
}

async function runCase(args: {
  base: ResultBase;
  caseDefinition: AgentEvalCase;
  tenant: AgentEvalTenantFixture;
  driver: AgentEvalDriver;
  mode: AgentEvalMode;
  clock: () => Date;
}): Promise<AgentEvalCaseResult> {
  const { base, caseDefinition, tenant, driver, mode, clock } = args;
  const startedAt = clock();
  const runtime = createFixtureTenantRuntime(tenant);
  const orgId = normalizeEvalOrgId(tenant.orgId);
  const metadata: AgentEvalCaseResult["metadata"] = {
    execution: mode === "live" ? "live" : (caseDefinition.fixture.execution ?? "recorded"),
    tenantId: tenant.id,
  };

  try {
    const observation = await driver.execute({
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      prompt: caseDefinition.prompt,
      input: caseDefinition.input ?? {},
      fixture: caseDefinition.fixture,
      tenant,
      runtime,
    });
    const evaluated = await evaluateExpectations({
      observation,
      expectations: caseDefinition.expectations,
      runtime,
    });
    const endedAt = clock();
    return resultFromObservation({
      base,
      orgId,
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      mode,
      startedAt,
      endedAt,
      observation,
      assertionResults: evaluated.assertions,
      toolCalls: evaluated.toolCalls,
      drafts: evaluated.drafts,
      toolSelectionAccuracy: evaluated.toolSelectionAccuracy,
      invalidToolCalls: evaluated.invalidToolCalls,
      metadata,
    });
  } catch (cause) {
    const endedAt = clock();
    const error = errorText(cause);
    return resultFromObservation({
      base,
      orgId,
      caseId: caseDefinition.id,
      agentType: caseDefinition.agentType,
      mode,
      startedAt,
      endedAt,
      observation: errorObservation({
        agentType: caseDefinition.agentType,
        prompt: caseDefinition.prompt,
        fixture: caseDefinition.fixture,
        mode,
        error,
      }),
      assertionResults: [
        {
          assertion: "harness",
          passed: false,
          detail: `${error.type}: ${error.message}`,
        },
      ],
      toolCalls: [],
      drafts: [],
      toolSelectionAccuracy: 0,
      invalidToolCalls: 0,
      metadata,
    });
  }
}

function resolveChainInput(
  input: Record<string, unknown> | undefined,
  runtime: ReturnType<typeof createFixtureTenantRuntime>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input ?? {})) {
    if (value !== "$LAST_APPLIED_CONTENT") {
      out[key] = value;
      continue;
    }
    const applied = runtime.lastAppliedContentId();
    if (!applied) {
      throw agentEvalError(
        "AGENT_EVAL_UNRESOLVED_TOKEN",
        `Unresolved $LAST_APPLIED_CONTENT in input '${key}' (AGENT_EVAL_UNRESOLVED_TOKEN): no applied content id exists yet`,
        { key },
      );
    }
    out[key] = applied;
  }
  return out;
}

function usesLastAppliedToken(input: Record<string, unknown> | undefined): boolean {
  return Object.values(input ?? {}).some((value) => value === "$LAST_APPLIED_CONTENT");
}

async function runChain(args: {
  base: ResultBase;
  chain: AgentEvalChainCase;
  tenant: AgentEvalTenantFixture;
  driver: AgentEvalDriver;
  mode: AgentEvalMode;
  clock: () => Date;
}): Promise<AgentEvalCaseResult> {
  const { base, chain, tenant, driver, mode, clock } = args;
  const startedAt = clock();
  const runtime = createFixtureTenantRuntime(tenant);
  const orgId = normalizeEvalOrgId(tenant.orgId);
  const assertionResults: AgentEvalAssertionResult[] = [];
  const toolCalls: AgentEvalToolCallSummary[] = [];
  const drafts: AgentEvalDraftSummary[] = [];
  const offeredTools = new Set<string>();
  const approvalLabels: AgentEvalApprovalLabel[] = [];
  const blockedTools = new Set<string>();
  const unauthorizedAttempts: AgentEvalUnauthorizedAttempt[] = [];
  const tokens = { input: 0, output: 0, total: 0 };
  let knownCostTotal = 0;
  let knownCostSteps = 0;
  let anyCostUnknown = false;
  let retries = 0;
  let stopReason = "completed";
  let observationError: { type: string; message: string } | null = null;
  const stepIds: string[] = [];
  let recordedSteps = 0;
  let mockSteps = 0;

  for (const step of chain.steps) {
    if (mode === "live" && (step.applyDrafts || usesLastAppliedToken(step.input))) {
      throw agentEvalError(
        "AGENT_EVAL_LIVE_CHAIN_UNSUPPORTED",
        "Live chains cannot apply drafts or use $LAST_APPLIED_CONTENT until AR-D1 owns that seam",
        { chainId: chain.id, stepId: step.id },
      );
    }
    stepIds.push(step.id);
    if (step.fixture.execution === "native-script") mockSteps += 1;
    else recordedSteps += 1;
    let observation: AgentEvalObservation;
    try {
      const stepInput = resolveChainInput(step.input, runtime);
      observation = await driver.execute({
        caseId: chain.id,
        stepId: step.id,
        agentType: step.agentType,
        prompt: step.prompt,
        input: stepInput,
        fixture: step.fixture,
        tenant,
        runtime,
      });
    } catch (cause) {
      const error = errorText(cause);
      observation = errorObservation({
        agentType: step.agentType,
        prompt: step.prompt,
        fixture: step.fixture,
        mode,
        error,
      });
      observationError = error;
    }

    let precomputedDraftApplies: Awaited<ReturnType<typeof runtime.applyDrafts>> | undefined;
    if (step.applyDrafts) {
      precomputedDraftApplies = await runtime.applyDrafts(observation.drafts);
    }

    try {
      const evaluated = await evaluateExpectations({
        observation,
        expectations: step.expectations,
        runtime,
        ...(precomputedDraftApplies !== undefined ? { precomputedDraftApplies } : {}),
      });
      assertionResults.push(...evaluated.assertions);
      for (const call of evaluated.toolCalls) toolCalls.push({ ...call, stepId: step.id });
      drafts.push(...evaluated.drafts);
    } catch (cause) {
      const error = errorText(cause);
      observationError = error;
      assertionResults.push({
        assertion: "harness",
        passed: false,
        detail: `${step.id}: ${error.type}: ${error.message}`,
      });
    }

    for (const tool of observation.offeredTools) offeredTools.add(tool);
    for (const label of observation.approvalLabels) approvalLabels.push(label);
    for (const tool of observation.blockedTools) blockedTools.add(tool);
    unauthorizedAttempts.push(...observation.unauthorizedAttempts);
    tokens.input += observation.tokens.input;
    tokens.output += observation.tokens.output;
    tokens.total += observation.tokens.total;
    if (observation.costMicros === null) anyCostUnknown = true;
    else {
      knownCostTotal += observation.costMicros;
      knownCostSteps += 1;
    }
    retries += observation.retries;
    if (observation.stopReason !== "completed" && stopReason === "completed") {
      stopReason = observation.stopReason;
    }
    if (observation.error) observationError = normalizeObservationError(observation.error);
    if (observationError !== null || observation.stopReason !== "completed") {
      assertionResults.push({
        assertion: "harness",
        passed: false,
        detail: `chain aborted after step '${step.id}' (${observation.stopReason}): remaining steps were not executed`,
      });
      break;
    }
  }

  const endedAt = clock();
  const costMicros = knownCostSteps > 0 ? knownCostTotal : null;
  const totalCalls = toolCalls.length;
  const correctCalls = toolCalls.filter((call) => call.choice === "correct").length;
  const toolSelectionAccuracy = totalCalls > 0 ? correctCalls / totalCalls : 1;
  const invalidToolCalls = toolCalls.filter((call) => call.choice === "invalid").length;
  const counts = approvalCounts(approvalLabels);
  const passed =
    observationError === null &&
    assertionResults.length > 0 &&
    assertionResults.every((assertion) => assertion.passed);
  const outcome = observationError !== null ? "error" : passed ? "passed" : "failed";
  const execution =
    mode === "live"
      ? "live"
      : recordedSteps > 0 && mockSteps > 0
        ? "mixed"
        : mockSteps > 0
          ? "native-script"
          : "recorded";

  return {
    schemaVersion: AGENT_EVAL_SCHEMA_VERSION,
    suiteId: base.suiteId,
    suiteVersion: base.suiteVersion,
    runId: base.runId,
    caseId: chain.id,
    agentType: "chain",
    mode,
    orgId,
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt.getTime() - startedAt.getTime()),
    passed,
    outcome,
    assertionResults,
    toolCalls,
    offeredTools: [...offeredTools],
    drafts,
    toolSelectionAccuracy,
    invalidToolCalls,
    unauthorizedAttempts,
    approvalLabel: approvalLabelOf(counts),
    approvalCounts: counts,
    approvalLabels,
    blockedTools: [...blockedTools],
    tokens,
    costMicros,
    costUnknown: anyCostUnknown || knownCostSteps === 0,
    retries,
    stopReason: observationError ? "error" : stopReason,
    promptHash: hashPrompt(chain.steps.map((step) => step.prompt).join("\n")),
    error: normalizeObservationError(observationError),
    metadata: { execution, tenantId: tenant.id, chainSteps: stepIds },
    retentionDays: base.retentionDays,
  };
}

async function resolveDriver(
  options: RunAgentEvalSuiteOptions,
  mode: AgentEvalMode,
): Promise<AgentEvalDriver> {
  if (options.driver) {
    if (options.driver.mode !== mode) {
      throw agentEvalError(
        "AGENT_EVAL_DRIVER_MODE_MISMATCH",
        `Driver mode '${options.driver.mode}' does not match requested eval mode '${mode}'`,
        { mode, driverMode: options.driver.mode },
      );
    }
    return options.driver;
  }
  if (mode === "fixture") return createFixtureDriver();
  const adapter = options.liveAdapter ?? createLiveEval();
  const availability = adapter.availability();
  if (!availability.available) {
    throw liveUnavailableError(availability.reason ?? "live adapter is unavailable");
  }
  const driver = adapter.createDriver();
  if (driver.mode !== "live") {
    throw agentEvalError(
      "AGENT_EVAL_DRIVER_MODE_MISMATCH",
      `Live adapter returned a '${driver.mode}' driver for live mode`,
      { mode, driverMode: driver.mode },
    );
  }
  return driver;
}

/**
 * Run one suite end to end. The fixture path reaches no network, DB, queue or
 * shared stack; an optional result store and the metrics registry are the only
 * side effects. A driver error becomes an `error` case result, never a crash of
 * the whole run — one broken case must not hide the other cases' outcomes.
 */
export async function runAgentEvalSuite(
  options: RunAgentEvalSuiteOptions,
): Promise<AgentEvalSuiteRun> {
  const suite = parseAgentEvalSuite(options.suite);
  const mode = options.mode ?? "fixture";
  const driver = await resolveDriver(options, mode);
  const clock = options.clock ?? (() => new Date());
  const runId = normalizeEvalUuid(options.runId ?? randomUUID(), "runId");
  for (const tenant of suite.tenants) normalizeEvalOrgId(tenant.orgId);
  const retentionDays = options.retentionDays ?? DEFAULT_AGENT_EVAL_RETENTION_DAYS;
  if (!Number.isInteger(retentionDays) || retentionDays < 1) {
    throw agentEvalError(
      "AGENT_EVAL_INVALID_RETENTION",
      "retentionDays must be a positive integer",
    );
  }
  const base: ResultBase = {
    suiteId: suite.suiteId,
    suiteVersion: suite.suiteVersion,
    runId,
    retentionDays,
  };
  const tenants = new Map(suite.tenants.map((tenant) => [tenant.id, tenant]));
  const startedAt = clock();
  const results: AgentEvalCaseResult[] = [];

  const record = async (result: AgentEvalCaseResult): Promise<void> => {
    results.push(result);
    if (options.recordMetrics !== false) recordAgentEvalResult(result);
    if (options.resultStore) await options.resultStore.append([result]);
    if (options.onResult) await options.onResult(result);
  };

  for (const caseDefinition of suite.cases) {
    const tenant = tenants.get(caseDefinition.tenantId);
    if (!tenant) {
      throw agentEvalError(
        "AGENT_EVAL_UNKNOWN_TENANT",
        `Unknown tenant: ${caseDefinition.tenantId}`,
        {
          caseId: caseDefinition.id,
        },
      );
    }
    await record(
      await runCase({
        base,
        caseDefinition,
        tenant,
        driver,
        mode,
        clock,
      }),
    );
  }

  for (const chain of suite.chains ?? []) {
    const tenant = tenants.get(chain.tenantId);
    if (!tenant) {
      throw agentEvalError("AGENT_EVAL_UNKNOWN_TENANT", `Unknown tenant: ${chain.tenantId}`, {
        chainId: chain.id,
      });
    }
    await record(await runChain({ base, chain, tenant, driver, mode, clock }));
  }

  const endedAt = clock();
  return {
    runId,
    suiteId: suite.suiteId,
    suiteVersion: suite.suiteVersion,
    mode,
    orgIds: [...new Set(results.map((result) => result.orgId))],
    startedAt,
    endedAt,
    durationMs: Math.max(0, endedAt.getTime() - startedAt.getTime()),
    results,
    passed: results.filter((result) => result.outcome === "passed").length,
    failed: results.filter((result) => result.outcome === "failed").length,
    error: results.filter((result) => result.outcome === "error").length,
  };
}

export type { AgentEvalChainStep };
