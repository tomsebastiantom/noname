import { noteSwallowed } from "../../../platform/swallowed";
import type { AnalyticsService } from "../../analytics/ports";
import type { AgentDraftSink, AgentToolResult } from "../tools";
import { createArtifactCollector } from "./artifacts";
import { createTokenAccumulator } from "./context";
import type { MastraExecutorDeps } from "./executor";
import { assertOrchestrateOutput } from "./orchestrate-output";
import type { AgentArtifact, AgentStepRecord } from "./types";

function mockOrchestrateEnabled(): boolean {
  const flag = process.env.MASTRA_ORCHESTRATE_MOCK?.trim().toLowerCase();
  return flag === "true" || flag === "1";
}

function slugFromPrompt(prompt: string, fallback: string): string {
  const named = prompt.match(/\b(?:named|called)\s+([a-z0-9-]+)/i);
  if (named?.[1]) return named[1].toLowerCase();
  const words = prompt
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3);
  if (words.length > 0) return words.join("-").slice(0, 48);
  return fallback;
}

async function runStep(
  steps: AgentStepRecord[],
  tool: string,
  fn: () => Promise<unknown>,
  onStep?: () => Promise<void>,
): Promise<void> {
  const startedAt = new Date().toISOString();
  const t0 = Date.now();
  try {
    const result = await fn();
    const summary = typeof result === "string" ? result : JSON.stringify(result).slice(0, 160);
    steps.push({
      index: steps.length,
      tool,
      status: "ok",
      startedAt,
      durationMs: Date.now() - t0,
      outputSummary: summary,
    });
    if (onStep) await onStep();
  } catch (err) {
    steps.push({
      index: steps.length,
      tool,
      status: "error",
      startedAt,
      durationMs: Date.now() - t0,
      outputSummary: err instanceof Error ? err.message : String(err),
    });
    throw err;
  }
}

export function shouldUseMockOrchestrate(): boolean {
  return mockOrchestrateEnabled();
}

function publishProgress(
  onProgress: ((output: Record<string, unknown>) => Promise<void>) | undefined,
  steps: AgentStepRecord[],
  artifacts: AgentArtifact[],
  summary: string,
): Promise<void> {
  if (!onProgress) return Promise.resolve();
  const output = assertOrchestrateOutput({
    summary,
    steps,
    artifacts,
    stoppedReason: "completed",
  });
  return onProgress(output as unknown as Record<string, unknown>);
}

/**
 * The deterministic orchestrate script used where no model is available (tests, the live smoke walk).
 *
 * It writes **drafts**, not live state, exactly like the real tools: the point of the mock is to exercise the
 * proposal → review → apply path without a planner, so a live write here would hide the feature it proves.
 */
export async function runMockOrchestrate(
  deps: MastraExecutorDeps,
  orgId: string,
  prompt: string,
  _input: Record<string, unknown>,
  activeTools: string[],
  onProgress?: (output: Record<string, unknown>) => Promise<void>,
  onDraft?: AgentDraftSink,
): Promise<AgentToolResult> {
  const artifacts = createArtifactCollector();
  const pipelineTokens = createTokenAccumulator();
  const steps: AgentStepRecord[] = [];
  const report = (summary: string) => publishProgress(onProgress, steps, artifacts.list(), summary);

  await report("Starting mock orchestration…");

  if (activeTools.includes("readAnalytics")) {
    await runStep(
      steps,
      "readAnalytics",
      async () => {
        const analytics = deps.analytics as Pick<AnalyticsService, "query" | "aggregate">;
        const [events, aggregates] = await Promise.all([
          analytics.query({ orgId, limit: 25 }),
          analytics.aggregate({ orgId, groupBy: "eventType", limit: 20 }),
        ]);
        return { eventCount: events.length, aggregates };
      },
      () => report("Read analytics"),
    );
  }

  if (activeTools.includes("readDocument")) {
    await runStep(
      steps,
      "readDocument",
      async () => {
        const storage = deps.documents;
        try {
          const doc = await storage.findDocumentById(orgId, "mock-doc");
          if (!doc || doc.orgId !== orgId) {
            return { found: false, documentId: "mock-doc" };
          }
          return { found: true, documentId: doc.id, type: doc.type };
        } catch (cause) {
          noteSwallowed("agent.mock-orchestrate-document", cause);
          return {
            found: false,
            documentId: "mock-doc",
            reason: "not a valid document id in mock",
          };
        }
      },
      () => report("Read document"),
    );
  }

  if (activeTools.includes("listFolderDocuments")) {
    await runStep(
      steps,
      "listFolderDocuments",
      async () => {
        const storage = deps.documents;
        const collectionId = await storage.findCollectionIdBySlug(orgId, "marketing");
        if (!collectionId) {
          return { found: false, folderSlug: "marketing", count: 0 };
        }
        const rows = await storage.listDocuments(orgId, { collectionId });
        return { found: true, folderSlug: "marketing", count: rows.length };
      },
      () => report("Listed folder documents"),
    );
  }

  if (activeTools.includes("generateLayoutDraft")) {
    const baseName = slugFromPrompt(prompt, "orchestrate-hero");
    const templateName = `${baseName}-${Date.now().toString(36)}`;
    await runStep(
      steps,
      "generateLayoutDraft",
      async () => {
        if (!onDraft) return { proposed: false, reason: "draft_sink_unavailable" };
        const draft = await onDraft({
          kind: "layout",
          summary: `Create layout "${templateName}"`,
          payload: {
            operation: "create",
            templateName,
            spec: {
              root: "root",
              elements: {
                root: { type: "Container", props: {}, children: [] },
              },
            },
          },
        });
        artifacts.push({ kind: "layout", draftId: draft.id, label: templateName });
        return { draftId: draft.id, templateName, status: "draft" };
      },
      () => report("Proposed a layout draft"),
    );
  }

  if (activeTools.includes("generateContentDraft")) {
    await runStep(
      steps,
      "generateContentDraft",
      async () => ({
        skipped: true,
        reason: "mock orchestrate skips content draft (needs locale-aware CMS write)",
      }),
      () => report("Skipped content draft"),
    );
  }

  if (activeTools.includes("generateAggregateTypeDraft")) {
    const aggregateType = slugFromPrompt(prompt, "orchestrate-automation").replace(
      /[^a-z0-9_-]/g,
      "-",
    );
    await runStep(
      steps,
      "generateAggregateTypeDraft",
      async () => {
        if (!onDraft) return { proposed: false, reason: "draft_sink_unavailable" };
        const definition = {
          name: aggregateType,
          initial: "idle",
          states: {
            idle: { on: { start: { target: "active" } } },
            active: { on: { complete: { target: "done" } } },
            done: { final: true },
          },
        };
        const draft = await onDraft({
          kind: "aggregate_type",
          summary: `Define the "${aggregateType}" automation`,
          payload: definition,
        });
        artifacts.push({ kind: "aggregate_type", draftId: draft.id, label: aggregateType });
        return { draftId: draft.id, aggregateType, status: "draft" };
      },
      () => report("Proposed an aggregate draft"),
    );
  }

  if (activeTools.includes("nango_trigger")) {
    await runStep(
      steps,
      "nango_trigger",
      async () => ({
        skipped: true,
        reason: "mock orchestrate does not call live OAuth integrations",
      }),
      () => report("Skipped integration trigger"),
    );
  }

  const output = assertOrchestrateOutput({
    summary: `Mock orchestrate finished (${steps.length} steps). ${prompt.slice(0, 120)}`,
    steps,
    artifacts: artifacts.list(),
    stoppedReason: "completed",
  });

  return {
    output: output as unknown as Record<string, unknown>,
    model: "mock-orchestrate",
    tokens: pipelineTokens.total(),
  };
}
