import { AGENT_CATALOGUE, AGENT_TOOL_GUARDS, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { agentSystemPrompt } from "../../../../ai-generation/prompts/agent-system";
import { resolveRunAllowedTools } from "../../../run-tools";
import { resolveActiveTools } from "../../guards";
import { runMockOrchestrate, scriptForCatalogueType } from "../../mock-orchestrate";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import type { AgentToolScope } from "../registry";
import { AGENT_TOOL_MODULES, buildRunTools, moduleServes, toolIdsForAgentType } from "../registry";
import { analystModule } from "./analyst";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  FIXTURE_GRANT,
  FIXTURE_ORG_ID,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";
import { AGENT_READ_ROW_CAP, MAX_READ_WINDOW_DAYS } from "./read-tools";

/**
 * The analyst agent (F4 §11, lane L38): the zero-risk demo, and the proof that "read-only" is structural.
 *
 * L36 built the seam, the seven shared read tools and the deterministic per-type mock script; this lane's file is its
 * catalogue line plus the instructions that make the read-only job explicit. Four properties are asserted here, in the
 * order the plan's §11.7 asks for them:
 *
 * 1. **The module is its catalogue line** — `module.ids` equals `expectedToolIdsFor("analyst")`, exactly one module
 *    serves the type, and it builds exactly those tools.
 * 2. **Read-only by construction** — no live-write tool, no propose tool, no approval-guarded tool in the module; the
 *    ceiling narrows an analyst run to the six reads even when everything is "approved".
 * 3. **The per-type mock script runs the real tools** — the walk fixture, not a stub (§5.7).
 * 4. **It refuses what it may not read** — a window beyond the tools' bound and a read the delegator's grant does not
 *    cover; a refusal is an answer, and the instructions say so.
 */

/**
 * The six tools the analyst catalogue line names, written out instead of read from the catalogue.
 *
 * The module itself is built *from* `expectedToolIdsFor` (the lane's brief), so comparing the two would only compare the
 * fixture with itself. This list is the independent copy: a catalogue edit that adds or drops an analyst tool fails
 * here and makes a person decide whether the new tool belongs to a read-only agent.
 */
const ANALYST_TOOLS = [
  "readAnalytics",
  "readDocument",
  "readFeatureFlags",
  "readOrders",
  "readReplaySessions",
  "readReportDataset",
];

/** Build one tool of the module, as a run of the analyst type would receive it. */
function analystTool(deps: ReturnType<typeof fixtureToolDeps>, id: string, scope?: AgentToolScope) {
  const tools = analystModule.tools(deps, scope ?? fixtureToolScope({ agentType: "analyst" }));
  const tool = tools[id];
  if (!tool) throw new Error(`the analyst module does not build ${id}`);
  // Mastra tools expose `execute(input, options)`; a test has no model to pass options for.
  return (args: Record<string, unknown>) =>
    (tool as { execute: (a: unknown, o: unknown) => Promise<unknown> }).execute(args, {} as never);
}

describe("the analyst module is its catalogue line", () => {
  it("declares exactly the analyst catalogue line", () => {
    // The fixture contract L36 hands every agent lane: `module.ids === expectedToolIdsFor(type)`.
    expect([...analystModule.ids].sort()).toEqual(expectedToolIdsFor("analyst"));
    // And the pinned copy, so a catalogue edit is a failing test in this lane rather than a silent widening.
    expect(expectedToolIdsFor("analyst")).toEqual(ANALYST_TOOLS);
  });

  it("serves the analyst type and no other run", () => {
    expect(analystModule.forAgentTypes).toEqual(["analyst"]);
    expect(moduleServes(analystModule, "analyst")).toBe(true);
    for (const other of ["ops", "site_builder", "audience", "migration", "localization"]) {
      expect(moduleServes(analystModule, other), other).toBe(false);
    }
    // An untyped (editor) run gets only the `*` modules; the analyst's file is not the editor's.
    expect(moduleServes(analystModule, null)).toBe(false);
  });

  it("is the single array entry that serves the analyst type", () => {
    expect(AGENT_TOOL_MODULES).toContain(analystModule);
    expect(
      AGENT_TOOL_MODULES.filter((module) => module.forAgentTypes.includes("analyst")),
    ).toHaveLength(1);
    // The module's ids reach the seam a run is built from.
    expect(toolIdsForAgentType("analyst")).toEqual(expect.arrayContaining(ANALYST_TOOLS));
  });

  it("builds exactly the tools it declares", () => {
    const built = analystModule.tools(
      fixtureToolDeps(),
      fixtureToolScope({ agentType: "analyst" }),
    );
    expect(Object.keys(built).sort()).toEqual(ANALYST_TOOLS);
    // The composition a run actually receives agrees with the module (same seam, same deps).
    const runTools = buildRunTools(
      fixtureToolDeps(),
      fixtureToolScope({ agentType: "analyst" }),
      "analyst",
    );
    for (const id of ANALYST_TOOLS) expect(runTools).toHaveProperty(id);
  });
});

describe("read-only by construction", () => {
  it("holds no live-write, no propose and no approval-guarded tool", () => {
    expect(expectedDraftKindsFor("analyst")).toEqual([]);
    for (const id of analystModule.ids) {
      expect(LIVE_WRITE_TOOLS, id).not.toContain(id);
      // A propose tool is the only route to a draft, and the analyst's job is to have none.
      expect(id.startsWith("generate"), id).toBe(false);
      // The guard table agrees the module is reads only: `auto`, never `human_approval` (a run needs no decision to
      // read) and never `denied`.
      expect(AGENT_TOOL_GUARDS[id], id).toBe("auto");
    }
  });

  it("narrows an analyst run to its six reads even when the registration lists every tool", () => {
    const entry = AGENT_CATALOGUE.find((candidate) => candidate.type === "analyst");
    expect(entry).toBeDefined();
    // The two steps the worker and the executor run, in that order: the registration ∩ the catalogue line, then the
    // executor's registered/denied/approval filter. The worst case is a registration that names everything.
    const allowed = resolveRunAllowedTools({
      registeredTools: [
        ...ANALYST_TOOLS,
        "generateContentDraft",
        "patchLayoutDraft",
        "nango_trigger",
      ],
      catalogueTools: entry!.tools,
      catalogueType: "analyst",
    });
    expect(allowed).toEqual(ANALYST_TOOLS);
    // And an approval for a propose tool cannot add it back: the ceiling dropped it before the approvals are read.
    const active = resolveActiveTools(allowed, {
      approved: ["generateContentDraft", "patchLayoutDraft", "nango_trigger"],
    });
    expect([...active].sort()).toEqual(ANALYST_TOOLS);
    for (const id of active) expect(LIVE_WRITE_TOOLS).not.toContain(id);
  });

  it("drops a registration that names a propose tool, and keeps the reads", () => {
    // §11.3: the refusal for a crafted "make me a page" prompt is the catalogue gate, not model behaviour.
    const allowed = resolveRunAllowedTools({
      registeredTools: ["readOrders", "generateContentDraft", "patchLayoutDraft"],
      catalogueTools: expectedToolIdsFor("analyst"),
      catalogueType: "analyst",
    });
    expect(allowed).toEqual(["readOrders"]);
  });
});

describe("the analyst's per-type mock script runs the real tools (F4 §5.7)", () => {
  const prompt = "Why did orders drop last week?";

  it("scripts only tools inside the analyst catalogue line", () => {
    const script = scriptForCatalogueType("analyst");
    expect(script.length).toBeGreaterThan(0);
    for (const step of script) {
      expect(ANALYST_TOOLS, step.tool).toContain(step.tool);
      // The script is reads only: one step per read, in script order, no propose step.
      expect(step.tool.startsWith("read"), step.tool).toBe(true);
    }
  });

  it("runs every step through the seam and proposes nothing", async () => {
    const script = scriptForCatalogueType("analyst");
    const deps = fixtureToolDeps();
    const onDraft = vi.fn(async (proposal: { kind: string }) => ({ id: `draft-${proposal.kind}` }));

    const result = await runMockOrchestrate(
      deps,
      FIXTURE_ORG_ID,
      prompt,
      {
        taskId: "task-analyst-1",
        registeredAgentId: "agent-analyst-1",
        agentSlug: "analyst-one",
        onBehalfOf: "user-fixture",
        agentType: "analyst",
        actorGrant: FIXTURE_GRANT,
      },
      ANALYST_TOOLS,
      undefined,
      onDraft,
      "analyst",
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    // Same tools, same order: the script called the real tools, not a stub (§14 "fixture drift").
    expect(output!.steps.map((step) => step.tool)).toEqual(script.map((step) => step.tool));
    // Every step succeeded with the fixture grant — a read refused here would mean the walk proves a refusal, not reads.
    expect(output!.steps.map((step) => step.status)).toEqual(script.map(() => "ok"));
    // A run of a read-only agent produces no draft and no live write.
    expect(onDraft).not.toHaveBeenCalled();
    expect(output!.artifacts).toEqual([]);
    for (const step of output!.steps) expect(LIVE_WRITE_TOOLS).not.toContain(step.tool);
  });

  it("records the queries the answer is based on, so the numbers are answerable (§11.4)", async () => {
    const result = await runMockOrchestrate(
      fixtureToolDeps(),
      FIXTURE_ORG_ID,
      prompt,
      {
        taskId: "task-analyst-2",
        registeredAgentId: "agent-analyst-1",
        onBehalfOf: "user-fixture",
        agentType: "analyst",
        actorGrant: FIXTURE_GRANT,
      },
      ANALYST_TOOLS,
      undefined,
      undefined,
      "analyst",
    );
    const output = parseOrchestrateOutput(result.output);
    // Each step carries what the tool returned (`outputSummary`): the per-day counts and row counts a person can check.
    for (const step of output!.steps) {
      expect(step).toMatchObject({ status: "ok", tool: expect.any(String) });
      expect(step.outputSummary.length).toBeGreaterThan(0);
    }
  });
});

describe("the analyst refuses what it may not read", () => {
  it("refuses a window beyond the read tools' bound instead of scanning a tenant's history", async () => {
    const readOrders = analystTool(fixtureToolDeps(), "readOrders");
    const refused = (await readOrders({
      from: "2019-01-01T00:00:00.000Z",
      to: "2026-12-09T00:00:00.000Z",
    })) as Record<string, unknown>;

    expect(refused).toMatchObject({ allowed: false, reason: "invalid_window" });
    // The refusal states the bound the instructions also state, so model and tool say the same number.
    expect(String(refused.message)).toContain(String(MAX_READ_WINDOW_DAYS));
  });

  it("refuses a read the delegator's grant does not cover", async () => {
    const base = fixtureToolScope({ agentType: "analyst" });
    const narrow: AgentToolScope = {
      ...base,
      runContext: {
        ...base.runContext!,
        // The person who started this run can read reports, but not session replays.
        actorGrant: { permissions: ["reports:read" as never] },
      },
    };
    const refused = (await analystTool(
      fixtureToolDeps(),
      "readReplaySessions",
      narrow,
    )({})) as Record<string, unknown>;

    expect(refused).toMatchObject({
      allowed: false,
      reason: "forbidden",
      tool: "readReplaySessions",
    });
    expect(String(refused.permission)).toContain("session");
  });

  it("refuses every grant-gated read when the run has no delegating grant (fail closed)", async () => {
    const base = fixtureToolScope({ agentType: "analyst" });
    const internal: AgentToolScope = {
      ...base,
      runContext: { ...base.runContext!, actorGrant: undefined },
    };
    // The four L36 read tools check the delegator's grant first, so an internal (grantless) run reads nothing.
    // `readDocument` is gated by the Keto relationship check instead (its own test owns that), and `readAnalytics` is
    // the pre-F4 tool that is org-scoped only — see this lane's ledger, "discoveries".
    for (const id of [
      "readReportDataset",
      "readOrders",
      "readReplaySessions",
      "readFeatureFlags",
    ]) {
      const refused = (await analystTool(fixtureToolDeps(), id, internal)({})) as Record<
        string,
        unknown
      >;
      expect(refused, id).toMatchObject({ allowed: false, reason: "missing_actor_grant" });
    }
  });
});

describe("the analyst's instructions state its job and its bounds", () => {
  function prompt() {
    return agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: "task-analyst-1",
      agentType: "analyst",
      tools: ANALYST_TOOLS,
      draftKinds: [],
    });
  }

  it("tells it to answer from reads and to propose nothing", () => {
    expect(prompt()).toMatch(/read-only/i);
    expect(prompt()).toMatch(/propose nothing/i);
    // §11.1: the answer shows the queries it ran.
    expect(prompt()).toMatch(/quer(y|ies)/i);
  });

  it("does not carry the proposing agents' rules into a read-only prompt", () => {
    // The rules block branches on `draftKinds`; an analyst told "propose one draft per thing that changes" would be
    // reading a contradiction in its own instructions.
    expect(prompt()).not.toContain("Propose one draft");
    expect(prompt()).toMatch(/show the queries/i);
  });

  it("states the row cap and the window bound the tools enforce", () => {
    // Prose drift is a real defect: a model told "up to 1 000 rows" would write plans the tools refuse. The numbers in
    // the instructions are the enforced constants, and this test is what keeps them equal.
    expect(prompt()).toContain(String(AGENT_READ_ROW_CAP));
    expect(prompt()).toContain(String(MAX_READ_WINDOW_DAYS));
  });

  it("names no tool outside the analyst line", () => {
    for (const tool of [
      "generateContentDraft",
      "generateLayoutDraft",
      "patchLayoutDraft",
      "nango_trigger",
    ]) {
      expect(prompt(), tool).not.toContain(tool);
    }
  });
});
