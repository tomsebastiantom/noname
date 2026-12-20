import { noteSwallowed } from "../../../../platform/swallowed";
import type { AnalyticsService } from "../../../analytics/ports";
import { createArtifactCollector } from "../../artifacts";
import { createAgentCollabRuntime } from "../../collab/agent-collab-runtime";
import { createTokenAccumulator, parseAgentRunContext } from "../../context";
import { assertOrchestrateOutput } from "../../orchestrate-output";
import { scriptForCatalogueType, slugFromPrompt } from "../../tool-definitions/mock-script";
import { buildRunToolDefinitions } from "../../tool-definitions/registry";
import type { AgentToolDeps } from "../../tool-deps";
import type { AgentDraftSink, AgentToolResult } from "../../tools";
import type { AgentArtifact, AgentStepRecord } from "../../types";

export { scriptForCatalogueType } from "../../tool-definitions/mock-script";

/**
 * TEST-ONLY deterministic fixture (moved under `native/testing/` in AR-C2): production composition
 * never calls this runner; real agent runs always go through the native loop. It exercises the
 * framework-neutral tool definitions against the same fixture execution path for the agent tests.
 */

/**
 * The localization script validates against the target entry's content type (DEF-WF-4): the run
 * input may name it (`targetContentType`), otherwise it is the type of the document the run
 * targets. A document that cannot be read is left unresolved; the tool then refuses it as data.
 */
async function resolveRunInput(
  deps: AgentToolDeps,
  orgId: string,
  agentType: string,
  input: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (agentType !== "localization") return input;
  const explicit = input.targetContentType;
  if (typeof explicit === "string" && explicit.trim().length > 0) return input;
  const documentId = input.targetContentDocumentId;
  if (typeof documentId !== "string" || documentId.trim().length === 0) return input;
  try {
    const document = await deps.content.findById(orgId, documentId);
    return document ? { ...input, targetContentType: document.type } : input;
  } catch (cause) {
    noteSwallowed("agent.native.mock-runner#target-content-type", cause);
    return input;
  }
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
 * Run a typed agent's deterministic script against the **real tool definitions**.
 *
 * A step whose tool is not in `activeTools` is skipped, not faked: the ceiling decided the run's
 * tool list, and the mock records what the run could actually do.
 */
async function runTypedScript(input: {
  deps: AgentToolDeps;
  orgId: string;
  prompt: string;
  input: Record<string, unknown>;
  activeTools: string[];
  agentType: string;
  onProgress?: (output: Record<string, unknown>) => Promise<void>;
  onDraft?: AgentDraftSink;
}): Promise<AgentToolResult> {
  const artifacts = createArtifactCollector();
  const pipelineTokens = createTokenAccumulator();
  const steps: AgentStepRecord[] = [];
  const runContext = parseAgentRunContext(input.orgId, input.input);
  const scriptInput = await resolveRunInput(input.deps, input.orgId, input.agentType, input.input);
  const collabRuntime = createAgentCollabRuntime();

  const tools = buildRunToolDefinitions(
    input.deps,
    {
      orgId: input.orgId,
      artifacts,
      tokens: pipelineTokens,
      runContext,
      ...(input.onDraft ? { drafts: input.onDraft } : {}),
      collabRuntime,
    },
    input.agentType,
  );
  const report = (summary: string) =>
    publishProgress(input.onProgress, steps, artifacts.list(), summary);

  await report(`Starting the ${input.agentType} mock script…`);

  const script = scriptForCatalogueType(input.agentType).filter(
    (step) => input.activeTools.includes(step.tool) && tools[step.tool] !== undefined,
  );
  const slug = slugFromPrompt(input.prompt, input.agentType);

  for (const step of script) {
    const tool = tools[step.tool];
    if (!tool) continue;
    await runStep(
      steps,
      step.tool,
      async () => {
        const args = step.args(scriptInput, input.prompt, slug);
        return tool.execute(args);
      },
      () => report(step.report),
    );
  }

  try {
    await collabRuntime.close();
  } catch (cause) {
    noteSwallowed("agent.native.mock-runner#collab-close", cause);
  }

  const output = assertOrchestrateOutput({
    summary: `Mock ${input.agentType} script finished (${steps.length} steps). ${input.prompt.slice(0, 120)}`,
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

/**
 * The deterministic orchestrate script used where no model is available (tests, deterministic
 * fixtures). It writes **drafts**, not live state, exactly like the real tools.
 *
 * A typed run gets `scriptForCatalogueType` and the real definitions; an untyped (editor) run
 * keeps the original discovery-and-patch script below.
 */
export async function runMockOrchestrate(
  deps: AgentToolDeps,
  orgId: string,
  prompt: string,
  input: Record<string, unknown>,
  activeTools: string[],
  onProgress?: (output: Record<string, unknown>) => Promise<void>,
  onDraft?: AgentDraftSink,
  agentType: string | null = null,
): Promise<AgentToolResult> {
  if (agentType && scriptForCatalogueType(agentType).length > 0) {
    return runTypedScript({
      deps,
      orgId,
      prompt,
      input: { ...input, orgId },
      activeTools,
      agentType,
      ...(onProgress ? { onProgress } : {}),
      ...(onDraft ? { onDraft } : {}),
    });
  }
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
          noteSwallowed("agent.native.mock-runner#document", cause);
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

  if (activeTools.includes("generateStateMachineDraft")) {
    const stateMachine = slugFromPrompt(prompt, "orchestrate-automation").replace(
      /[^a-z0-9_-]/g,
      "-",
    );
    await runStep(
      steps,
      "generateStateMachineDraft",
      async () => {
        if (!onDraft) return { proposed: false, reason: "draft_sink_unavailable" };
        const definition = {
          name: stateMachine,
          initial: "idle",
          states: {
            idle: { on: { start: { target: "active" } } },
            active: { on: { complete: { target: "done" } } },
            done: { final: true },
          },
        };
        const draft = await onDraft({
          kind: "aggregate_type",
          summary: `Define the "${stateMachine}" automation`,
          payload: definition,
        });
        artifacts.push({ kind: "aggregate_type", draftId: draft.id, label: stateMachine });
        return { draftId: draft.id, stateMachine, status: "draft" };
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
