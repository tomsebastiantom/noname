import { PERMISSIONS } from "@noname/auth";
import { LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../../../kernel/errors/domain-error";
import { AgentGenerationInvalidError } from "../../../../ai-generation/errors";
import type { AgentGenerationInput, AgentGenerationTarget } from "../../../../ai-generation/ports";
import { agentSystemPrompt } from "../../../../ai-generation/prompts/agent-system";
import type { ActivityTypeRegistry } from "../../../../audiences/activity-rules";
import type { DatasetRegistry } from "../../../../reports/ports";
import type { MastraExecutorDeps } from "../../executor";
import { resolveActiveTools } from "../../guards";
import { runMockOrchestrate, scriptForCatalogueType } from "../../mock-orchestrate";
import { parseOrchestrateOutput } from "../../orchestrate-output";
import {
  AGENT_TOOL_MODULES,
  buildRunTools,
  moduleServes,
  toolIdsForAgentType,
} from "../../tools/registry";

// The registration side effect: `modules.ts` imports `./registry` first, then the per-agent modules (the seam
// correction that removed the registry→module ESM cycle). Importing it here is what a run does.
import { REGISTERED_AGENT_MODULES } from "../modules";
import { audienceModule } from "./audience";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  FIXTURE_ORG_ID,
  fixtureReadPorts,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";

/**
 * The audience agent (F4 §7, lane L39).
 *
 * L36 built the seam, the three tools and the propose-time validation; this lane's contract is narrow and precise:
 *
 * 1. the module **is** the catalogue line (`readActivityTypes`, `readReportDataset`, `generateAudienceDraft`) and holds
 *    no live-write tool;
 * 2. the per-type mock script drives a real `audience` run end to end: read the registry and the dataset, propose
 *    exactly one `audience` draft, write nothing live;
 * 3. an audience definition that the domain would refuse is refused **at proposal** — nothing is stored, so a reviewer
 *    is never handed a rule that cannot apply (D4, §7.7).
 *
 * The rule shape and the registry below are the audience domain's own (`activity-rules.ts`, `rules.ts`): a predicate
 * over registered fields with the operators those fields declare. Faking anything looser would test this file instead
 * of the tool.
 */

/** One registered activity type, the shape the live registry holds. */
const ORDER_PAID = {
  type: "commerce.order.paid",
  version: 1,
  description: "A customer paid for an order.",
  fields: {
    order_count: { type: "number", operators: ["gte", "lte", "equals"] },
    last_order_at: { type: "date", operators: ["lt", "gte"] },
    currency: { type: "string", operators: ["equals"] },
  },
};

const activityTypes = {
  register() {},
  get(type: string, version: number) {
    return type === ORDER_PAID.type && version === ORDER_PAID.version
      ? { ...ORDER_PAID, validateFacts: () => true }
      : undefined;
  },
  list: () => [ORDER_PAID],
  validate() {},
} as unknown as ActivityTypeRegistry;

/** "Bought twice, nothing in the last 60 days" — the plan's own example, in the registry's vocabulary. */
const REPEAT_BUYER_RULE = {
  activityType: ORDER_PAID.type,
  activityVersion: ORDER_PAID.version,
  condition: {
    all: [
      { field: "order_count", operator: "gte", value: 2 },
      { field: "last_order_at", operator: "lt", value: "2026-10-10T00:00:00.000Z" },
    ],
  },
  action: "assign",
  expiry: { afterMs: 60 * 24 * 60 * 60 * 1000 },
};

const AUDIENCE_KEY = "repeat-buyers-60d";

/**
 * The dataset registry, mirroring the live `audiences.members` declaration (`dataset-audience-members.ts`): the same
 * `tenant:manage` permission, the same `high` PII class, and the same closed filter set — an `audienceKey` is required,
 * because an empty file for a typo would read as "this audience has no members".
 */
function datasetRegistry(): DatasetRegistry {
  return {
    list: () => [],
    get: (key: string) =>
      key === "audiences.members"
        ? {
            key,
            title: "Audience members",
            permission: PERMISSIONS.TENANT_MANAGE,
            pii: "high",
            maxRows: 10_000,
            async resolve(_orgId: string, filters?: Record<string, unknown>) {
              const audienceKey =
                typeof filters?.audienceKey === "string" ? filters.audienceKey.trim() : "";
              if (!audienceKey) throw new ValidationError("filters.audienceKey", "is required");
              return {
                dataset: key,
                filters: { audienceKey, state: "active" },
                range: {},
                columns: [],
                timezone: "UTC",
              };
            },
            async rows() {
              return { headers: ["Member"], rows: [["user-1"], ["user-2"]] };
            },
          }
        : undefined,
  } as unknown as DatasetRegistry;
}

/** A pipeline double that validates, exactly as `AIPipeline.generateDraft` does (retry counted as 2 attempts). */
function pipelineReturning(proposal: unknown, attempts = 1) {
  return {
    generateDraft: async (
      _orgId: string,
      target: AgentGenerationTarget,
      input: AgentGenerationInput,
    ) => {
      const verdict = await input.validate(proposal);
      if (!verdict.ok) throw new AgentGenerationInvalidError(target, verdict.problems, 2);
      return {
        generationId: "generation-audience-1",
        model: "mock",
        tokens: 11,
        attempts,
        mode: "mock" as const,
        proposal,
      };
    },
  };
}

/** The deployment half of an audience run, with the live writes spied on so "nothing was written" is checkable. */
function executorDeps(proposal: unknown) {
  const layoutCreate = vi.fn(async () => ({ id: "layout-1" }));
  const contentCreate = vi.fn(async () => ({ id: "content-1" }));
  const runtimeDefine = vi.fn(async (_orgId: string, definition: unknown) => definition);
  const deps = fixtureToolDeps({
    aiPipeline: pipelineReturning(proposal) as never,
    reads: {
      ...fixtureReadPorts(),
      activityTypes,
      datasets: () => datasetRegistry(),
    },
    layout: { create: layoutCreate } as never,
    content: { create: contentCreate } as never,
    runtime: { define: runtimeDefine } as never,
  });
  return {
    deps: deps as unknown as MastraExecutorDeps,
    layoutCreate,
    contentCreate,
    runtimeDefine,
  };
}

/** Execute one built tool the way the mock script does (no model, no options). */
function callTool(tools: ReturnType<typeof buildRunTools>, id: string, args: unknown) {
  const tool = tools[id] as { execute?: (a: unknown, o: unknown) => Promise<unknown> } | undefined;
  if (!tool?.execute) throw new Error(`the audience run has no tool ${id}`);
  return tool.execute(args, {} as never);
}

describe("the audience module is its catalogue line", () => {
  it("declares exactly the tools the audience entry names", () => {
    expect(audienceModule.ids).toEqual(expectedToolIdsFor("audience"));
    // Pinned literally as well: the fixture reads the contract, and this line is what the plan says the entry is.
    expect(audienceModule.ids).toEqual([
      "generateAudienceDraft",
      "readActivityTypes",
      "readReportDataset",
    ]);
    expect(audienceModule.forAgentTypes).toEqual(["audience"]);
    expect(Object.keys(audienceModule.tools(fixtureToolDeps(), fixtureToolScope())).sort()).toEqual(
      audienceModule.ids,
    );
  });

  it("serves audience runs only", () => {
    expect(moduleServes(audienceModule, "audience")).toBe(true);
    for (const other of ["analyst", "ops", "site_builder", "localization", "migration"]) {
      expect(moduleServes(audienceModule, other), other).toBe(false);
    }
    // An untyped (editor) run gets no per-agent module.
    expect(moduleServes(audienceModule, null)).toBe(false);
    for (const id of expectedToolIdsFor("audience")) {
      expect(toolIdsForAgentType("audience")).toContain(id);
    }
  });

  it("puts no live-write tool in the module or in the audience ceiling (D10)", () => {
    for (const tool of LIVE_WRITE_TOOLS) {
      expect(audienceModule.ids, `${tool} in the audience module`).not.toContain(tool);
    }
    // The ceiling is the second line of the same defence: even with every catalogue tool approved, an audience run
    // cannot be handed `patchLayoutDraft`, `updateDraftField` or `publish`.
    const active = resolveActiveTools([...expectedToolIdsFor("audience")], {
      approved: [...expectedToolIdsFor("audience")],
    });
    expect(active.sort()).toEqual(expectedToolIdsFor("audience"));
    for (const tool of LIVE_WRITE_TOOLS) expect(active).not.toContain(tool);
    expect(active).not.toContain("publish");
    // The draft kinds the entry allows are exactly the one kind the module can propose.
    expect(expectedDraftKindsFor("audience")).toEqual(["audience"]);
  });

  it("keeps the agent's typed instructions aligned with that ceiling", () => {
    // The prompt fragment lives where the plan puts it (`prompts/agent-system.ts`, per-agent brief) and is composed with
    // the run's real tool list; this asserts the definition the model reads matches what the seam gives it.
    const prompt = agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: "task-fixture",
      agentType: "audience",
      tools: expectedToolIdsFor("audience"),
      draftKinds: expectedDraftKindsFor("audience"),
    });
    expect(prompt).toContain("validated audience rule");
    expect(prompt).toContain("activity types");
    expect(prompt).toContain("how many people it would match");
    for (const tool of expectedToolIdsFor("audience")) expect(prompt).toContain(tool);
    // Propose, never apply: the instruction states it, and the tools it names are the three above.
    expect(prompt).toContain("never yours to do");
  });
});

describe("registration through tools/modules.ts (the seam correction)", () => {
  it("registers the audience module on import, with its catalogue line's ids", () => {
    expect(REGISTERED_AGENT_MODULES).toBe(true);
    // Exactly one per-agent module serves `audience`, and it is this lane's module — so a duplicate registration or a
    // forgotten call fails here rather than as a run with the wrong tools.
    const perAgent = AGENT_TOOL_MODULES.filter((candidate) =>
      candidate.forAgentTypes.includes("audience"),
    );
    expect(perAgent).toHaveLength(1);
    expect(perAgent[0]).toBe(audienceModule);
    expect(perAgent[0]?.ids).toEqual(expectedToolIdsFor("audience"));
  });

  it("makes the audience line the only per-agent contribution to an audience run", () => {
    // `toolIdsForAgentType` is the **pre-ceiling** union — the shared `*` modules serve every typed run by design — so it
    // is a superset of the catalogue line and cannot equal it. What registration adds is the per-agent subset, and that
    // equality is exact: the ids the lane's file declares and the ids the run gets from registration are one list.
    const preCeiling = toolIdsForAgentType("audience");
    for (const id of expectedToolIdsFor("audience")) expect(preCeiling).toContain(id);

    const perAgentIds = AGENT_TOOL_MODULES.filter(
      (candidate) =>
        !candidate.forAgentTypes.includes("*") && candidate.forAgentTypes.includes("audience"),
    )
      .flatMap((candidate) => candidate.ids)
      .sort();
    expect(perAgentIds).toEqual(expectedToolIdsFor("audience"));

    // The ceiling is what a run may actually use, and it is the catalogue line even though the pre-ceiling union carries
    // the editor's live writes (D10).
    for (const tool of LIVE_WRITE_TOOLS) expect(preCeiling).toContain(tool);
    const active = resolveActiveTools([...expectedToolIdsFor("audience")], {
      approved: [...expectedToolIdsFor("audience")],
    });
    expect(active.sort()).toEqual(expectedToolIdsFor("audience"));
  });
});

describe("the audience agent's run (per-type mock script)", () => {
  it("reads, then proposes exactly one audience draft, and writes nothing live", async () => {
    const { deps, layoutCreate, contentCreate, runtimeDefine } = executorDeps(REPEAT_BUYER_RULE);
    const onDraft = vi.fn(async (proposal: { kind: string }) => ({
      id: `draft-${proposal.kind}`,
    }));

    const result = await runMockOrchestrate(
      deps,
      FIXTURE_ORG_ID,
      "People who bought twice but nothing in the last 60 days, named repeat-buyers-60d",
      {
        taskId: "task-audience-1",
        registeredAgentId: "agent-audience-1",
        agentSlug: "audience-agent",
        onBehalfOf: "user-fixture",
        agentType: "audience",
        // The delegator's grant: the route records this, and the read tools check it (least privilege).
        actorGrant: {
          permissions: [PERMISSIONS.TENANT_MANAGE, PERMISSIONS.REPORTS_READ],
        },
      },
      // The ceiling a real audience run gets: its catalogue line, all approved for the run.
      expectedToolIdsFor("audience"),
      undefined,
      onDraft,
      "audience",
    );

    const output = parseOrchestrateOutput(result.output);
    expect(output).not.toBeNull();
    // The script is the plan's §5.7 shape: the two reads, then one propose.
    expect(scriptForCatalogueType("audience").map((step) => step.tool)).toEqual([
      "readActivityTypes",
      "readReportDataset",
      "generateAudienceDraft",
    ]);
    expect(output!.steps.map((step) => step.tool)).toEqual([
      "readActivityTypes",
      "readReportDataset",
      "generateAudienceDraft",
    ]);

    // Exactly one draft, and it is the audience rule as the domain would store it.
    expect(onDraft).toHaveBeenCalledTimes(1);
    expect(onDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "audience",
        payload: expect.objectContaining({ audienceKey: AUDIENCE_KEY, ...REPEAT_BUYER_RULE }),
      }),
    );
    const artifacts = output!.artifacts;
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.draftId).toBe("draft-audience");
    expect(result.model).toBe("mock-orchestrate");

    // Recorded defect, not an accident of this fixture: the script asks for `audiences.members` with **no** filters, and
    // the live declaration's closed filter set requires an `audienceKey` (an empty file for a typo would read as "this
    // audience has no members"). For a *new* rule there is no key yet — apply creates the definition — so the step can
    // only ever be refused. The run records the refusal and continues; the membership count of W-F4-2 is verified in the
    // audiences admin after activation (see `docs/progress/L39.md`, "Findings"). `mock-orchestrate.ts` is L36's file and
    // the fix is a plan question (drop the step, or read an existing audience), so this lane records rather than edits.
    expect(output!.steps[1]?.outputSummary).toContain("dataset_refused");

    // The run read the voucher it is allowed to read and wrote no live state (the F1 invariant).
    expect(deps.reads?.activityTypes).toBe(activityTypes);
    expect(layoutCreate).not.toHaveBeenCalled();
    expect(contentCreate).not.toHaveBeenCalled();
    expect(runtimeDefine).not.toHaveBeenCalled();
  });

  it("reads the membership count through the dataset's own declaration", async () => {
    const scope = fixtureToolScope();
    const tools = buildRunTools(
      fixtureToolDeps({
        reads: { ...fixtureReadPorts(), activityTypes, datasets: () => datasetRegistry() },
      }),
      scope,
      "audience",
    );
    // The permitted read: the dataset decides the permission, the filters and the cap — the tool only asks.
    const read = (await callTool(tools, "readReportDataset", {
      dataset: "audiences.members",
      filters: { audienceKey: AUDIENCE_KEY },
      limit: 10,
    })) as Record<string, unknown>;
    expect(read).toMatchObject({ dataset: "audiences.members", count: 2 });
    expect(read.rows).toEqual([["user-1"], ["user-2"]]);
    // Without the closed filter the real declaration refuses; a refusal is a fact the model can act on, not a crash.
    const refused = (await callTool(tools, "readReportDataset", {
      dataset: "audiences.members",
    })) as Record<string, unknown>;
    expect(refused).toMatchObject({ allowed: false, reason: "dataset_refused" });

    // The registry read is the rule vocabulary: fields and the operators each field declares.
    const registry = (await callTool(tools, "readActivityTypes", {})) as {
      count: number;
      activityTypes: Array<{ type: string; fields: Array<{ key: string; operators: string[] }> }>;
    };
    expect(registry.count).toBe(1);
    expect(registry.activityTypes[0]?.type).toBe(ORDER_PAID.type);
    expect(registry.activityTypes[0]?.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: "order_count" })]),
    );
  });
});

describe("an invalid audience definition is refused at proposal (§7.7)", () => {
  function audienceTools(proposal: unknown) {
    const drafts = vi.fn(async (_proposal: { kind: string }) => ({ id: "draft-audience" }));
    const scope = fixtureToolScope({ drafts });
    const tools = buildRunTools(
      fixtureToolDeps({
        aiPipeline: pipelineReturning(proposal) as never,
        reads: { ...fixtureReadPorts(), activityTypes },
      }),
      scope,
      "audience",
    );
    return { tools, drafts };
  }

  it("refuses a condition over a field the registry does not declare, and stores nothing", async () => {
    const { tools, drafts } = audienceTools({
      ...REPEAT_BUYER_RULE,
      condition: { all: [{ field: "lifetime_value", operator: "gte", value: 100 }] },
    });
    const result = (await callTool(tools, "generateAudienceDraft", {
      audienceKey: AUDIENCE_KEY,
      description: "High value repeat buyers",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    // The applier's validator named the problem, and the model is told what to correct.
    expect((result.problems as string[]).join(" ")).toContain("lifetime_value");
    // Nothing was stored: no draft row, no artifact, nothing for a reviewer to approve.
    expect(drafts).not.toHaveBeenCalled();
  });

  it("refuses an activity type the tenant does not register", async () => {
    const { tools, drafts } = audienceTools({
      ...REPEAT_BUYER_RULE,
      activityType: "commerce.invoice.paid",
    });
    const result = (await callTool(tools, "generateAudienceDraft", {
      audienceKey: AUDIENCE_KEY,
      description: "Paid invoices",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({ proposed: false, reason: "invalid_output" });
    expect((result.problems as string[]).join(" ")).toContain("commerce.invoice.paid");
    expect(drafts).not.toHaveBeenCalled();
  });

  it("proposes exactly one validated draft for the plan's example rule", async () => {
    const { tools, drafts } = audienceTools(REPEAT_BUYER_RULE);
    const result = (await callTool(tools, "generateAudienceDraft", {
      audienceKey: AUDIENCE_KEY,
      description: "People who bought twice but nothing in the last 60 days",
    })) as Record<string, unknown>;

    expect(result).toMatchObject({
      proposed: true,
      kind: "audience",
      status: "draft",
      draftId: "draft-audience",
    });
    expect(drafts).toHaveBeenCalledTimes(1);
    expect(drafts).toHaveBeenCalledWith({
      kind: "audience",
      summary: expect.stringContaining(AUDIENCE_KEY),
      payload: { operation: "create", audienceKey: AUDIENCE_KEY, ...REPEAT_BUYER_RULE },
    });
  });
});
