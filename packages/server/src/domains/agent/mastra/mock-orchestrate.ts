import type { ToolsInput } from "@mastra/core/agent";
import { noteSwallowed } from "../../../platform/swallowed";
import type { AnalyticsService } from "../../analytics/ports";
import { createAgentCollabRuntime } from "../collab/agent-collab-runtime";
import type { AgentDraftSink, AgentToolResult } from "../tools";
import { createArtifactCollector } from "./artifacts";
import { createTokenAccumulator, parseAgentRunContext } from "./context";
import type { MastraExecutorDeps } from "./executor";
import { assertOrchestrateOutput } from "./orchestrate-output";
import "./tools/modules";
import { buildRunTools } from "./tools/registry";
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
 * One step of a deterministic per-type script.
 *
 * `args` is a function of the run, not a constant: a localization step needs the content entry the operator opened, and a
 * fixed document id would make the mock pass by reading a document that does not exist.
 */
export interface MockScriptStep {
  tool: string;
  args: (input: Record<string, unknown>, prompt: string, slug: string) => Record<string, unknown>;
  report: string;
}

/**
 * The deterministic script for one catalogue type (F4 gap G8, §5.7).
 *
 * It is **draft-only** and it calls the **real tools**, through the same seam a model-backed run uses: a script that
 * reimplemented the tools would prove the mock, not the tool (§14 "fixture drift"). Reads come first, then exactly one
 * propose per draft kind the entry names, then a summary — the shape the six agents' live walks record.
 *
 * An untyped (editor) run returns no script: that path has its own deterministic script below, because it exercises the
 * editor prompt and the live-patch tools rather than a catalogue entry.
 */
export function scriptForCatalogueType(agentType: string | null): MockScriptStep[] {
  switch (agentType) {
    case "analyst":
      return [
        { tool: "readAnalytics", args: () => ({ limit: 25 }), report: "Read analytics" },
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "commerce.orders", limit: 10 }),
          report: "Read the orders dataset",
        },
        { tool: "readOrders", args: () => ({ limit: 10 }), report: "Read orders" },
        { tool: "readReplaySessions", args: () => ({ limit: 5 }), report: "Read replay sessions" },
        { tool: "readFeatureFlags", args: () => ({ limit: 10 }), report: "Read feature flags" },
      ];
    case "audience":
      return [
        { tool: "readActivityTypes", args: () => ({}), report: "Read activity types" },
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "audiences.members", limit: 10 }),
          report: "Read audience members",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    case "site_builder":
      return [
        {
          tool: "readContentInventory",
          args: () => ({ type: "page", limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateLayoutDraft",
          args: (_input, prompt, slug) => ({ prompt, templateName: slug }),
          report: "Proposed a layout draft",
        },
        {
          tool: "generateContentDraft",
          args: (_input, prompt) => ({ prompt, contentType: "page" }),
          report: "Proposed a content draft",
        },
      ];
    case "localization": {
      // The content type a translation is validated against is the run's **target**, never a constant (DEF-WF-4): with
      // `contentType: "page"` hardcoded, translating a `product` entry validated product data against the page schema
      // and refused `invalid_output`, blaming a page field. `runTypedScript` resolves the type from the run input when
      // the caller names it, and from the targeted document otherwise.
      const contentType = (input: Record<string, unknown>): string => {
        const value = input.targetContentType;
        return typeof value === "string" && value.trim().length > 0 ? value.trim() : "page";
      };
      return [
        {
          tool: "readContentInventory",
          args: (input) => ({ type: contentType(input), limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateTranslatedContentDraft",
          args: (input, prompt) => ({
            documentId:
              typeof input.targetContentDocumentId === "string"
                ? input.targetContentDocumentId
                : "",
            contentType: contentType(input),
            targetLocale: typeof input.targetLocale === "string" ? input.targetLocale : "fr-CA",
            instructions: prompt.slice(0, 500),
          }),
          report: "Proposed a translated content draft",
        },
      ];
    }
    case "migration":
      return [
        {
          // L43: the migration agent's first act is reading the source it was pointed at. The run input carries the
          // connected source key (§8.4 — the crawl's source is part of the run, so a re-run is explainable); with no
          // source, the tool refuses as *data* (`missing_source`) and the script continues, which is what makes the
          // walk record "nothing connected yet" instead of failing.
          tool: "readExternalSite",
          args: (input) => ({
            sourceRef: typeof input.sourceRef === "string" ? input.sourceRef : "",
            path: "/",
          }),
          report: "Read the external site's outline",
        },
        {
          tool: "readContentInventory",
          args: () => ({ type: "page", limit: 10 }),
          report: "Read the content inventory",
        },
        {
          tool: "generateLayoutDraft",
          args: (_input, prompt, slug) => ({ prompt, templateName: slug }),
          report: "Proposed a layout draft",
        },
        {
          tool: "generateContentDraft",
          args: (_input, prompt) => ({ prompt, contentType: "page" }),
          report: "Proposed a content draft",
        },
        {
          tool: "generateRedirectMapDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a redirect map draft",
        },
      ];
    case "ops":
      return [
        {
          tool: "readReportDataset",
          args: () => ({ dataset: "comms.deliveries", limit: 10 }),
          report: "Read the deliveries dataset",
        },
        { tool: "readDeliveries", args: () => ({ limit: 10 }), report: "Read deliveries" },
        {
          tool: "generateTemplateDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a template draft",
        },
        {
          tool: "generateStateMachineDraft",
          args: (_input, prompt, slug) => ({
            stateMachineType: slug.replace(/[^a-z0-9_-]/g, "-"),
            description: prompt.slice(0, 500),
          }),
          report: "Proposed a state machine draft",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    case "automation":
      return [
        {
          tool: "generateStateMachineDraft",
          args: (_input, prompt, slug) => ({
            stateMachineType: slug.replace(/[^a-z0-9_-]/g, "-"),
            description: prompt.slice(0, 500),
          }),
          report: "Proposed a state machine draft",
        },
        {
          tool: "generateTemplateDraft",
          args: (_input, prompt) => ({ prompt }),
          report: "Proposed a template draft",
        },
        {
          tool: "generateAudienceDraft",
          args: (_input, prompt, slug) => ({
            audienceKey: slug,
            description: prompt.slice(0, 500),
          }),
          report: "Proposed an audience draft",
        },
      ];
    default:
      return [];
  }
}

/**
 * The run input a typed script is driven with, with the localization target type resolved (DEF-WF-4).
 *
 * A localization run must validate its proposal against the target entry's content type. The run input may name it
 * (`targetContentType`); otherwise it is **the type of the document the run targets**, which is the same fact
 * `generateTranslatedContentDraft` reads. Deriving it here rather than in the script's `args` keeps the script a pure
 * function of the run, and covers the editor client, which sends the document id and the locale but no type.
 *
 * A document that cannot be read is left unresolved: the tool then refuses it as `document_not_found` (data, not a
 * failed run), which is the honest outcome — the script must not invent a type for a document it could not see.
 */
async function resolveRunInput(
  deps: MastraExecutorDeps,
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
    noteSwallowed("agent.mock-orchestrate#target-content-type", cause);
    return input;
  }
}

/**
 * Run a typed agent's deterministic script against the **real** tools.
 *
 * A step whose tool is not in `activeTools` is skipped, not faked: the ceiling decided the run's tool list, and the mock
 * records what the run could actually do (the same rule the editor script follows).
 */
async function runTypedScript(input: {
  deps: MastraExecutorDeps;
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
  const scriptInput = await resolveRunInput(input.deps, input.orgId, input.agentType, input.input);
  const runContext = parseAgentRunContext(input.orgId, input.input);
  const collabRuntime = createAgentCollabRuntime();

  const tools: ToolsInput = buildRunTools(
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

  const script = scriptForCatalogueType(input.agentType).filter((step) =>
    input.activeTools.includes(step.tool),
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
        // Mastra tools expose `execute(input, options)`; a script has no model to pass options for.
        return (tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute(
          args,
          {} as never,
        );
      },
      () => report(step.report),
    );
  }

  try {
    await collabRuntime.close();
  } catch (cause) {
    noteSwallowed("agent.mock-orchestrate#collab-close", cause);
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
 * The deterministic orchestrate script used where no model is available (tests, the live smoke walk).
 *
 * It writes **drafts**, not live state, exactly like the real tools: the point of the mock is to exercise the
 * proposal → review → apply path without a planner, so a live write here would hide the feature it proves.
 *
 * F4: a **typed** run gets `scriptForCatalogueType` and the real tools; an **untyped** (editor) run keeps the original
 * script below, which exercises the editor prompt's discovery-and-patch path.
 */
export async function runMockOrchestrate(
  deps: MastraExecutorDeps,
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
