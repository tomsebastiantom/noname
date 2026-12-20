import { PERMISSIONS } from "@noname/auth";
import { AGENT_TOOL_GUARDS, LIVE_WRITE_TOOLS } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { AgentGenerationInvalidError } from "../../../ai-generation/errors";
import type { AgentGenerationInput, AgentGenerationTarget } from "../../../ai-generation/ports";
import { agentSystemPrompt } from "../../../ai-generation/prompts/agent-system";
import type { ActivityTypeRegistry } from "../../../audiences/activity-rules";
import type { DatasetRegistry, ReportDataset } from "../../../reports/ports";
import { MAX_READ_WINDOW_DAYS } from "../../capabilities/read-policy";
import type { AgentDraftProposal } from "../../draft/ports";
import { scriptForCatalogueType } from "../../native/testing/mock-runner";
import { resolveRunAllowedTools } from "../../run-tools";
import { resolveActiveTools } from "../active-tools";
import type { AgentToolDeps, AgentToolScope } from "../registry";
import {
  expectedDraftKindsFor,
  expectedToolIdsFor,
  FIXTURE_ORG_ID,
  FIXTURE_TASK_ID,
  fixtureReadPorts,
  fixtureToolDeps,
  fixtureToolScope,
} from "./fixtures";
import { opsModule } from "./ops";

/**
 * The ops agent (F4 §10) — the follow-up loop.
 *
 * Five claims, one per section below, each mapped to a line of the plan's acceptance (§10.7) or the repo's invariant
 * ("an agent proposes; a person applies", F4 §2):
 *
 * 1. the module **is** its catalogue line (tools and the three granted draft kinds);
 * 2. the per-type mock script — the live walk's deterministic path — runs through the **real tools** and proposes
 *    exactly one draft per granted kind, reads first;
 * 3. **no live-write tool** is reachable, and a run without approval rows cannot propose at all;
 * 4. a read the run **may not perform** is reported as a refusal, not routed around (missing grant, and a window
 *    beyond the cap);
 * 5. the instruction the run receives is §10.1's loop, and it says who owns the send.
 */

const OPS_PROMPT = "chase unpaid invoices: email at day 1, day 3, day 7, stop if paid";

/** The ops catalogue line, read from `AGENT_CATALOGUE` — never hand-written here. */
const OPS_IDS = expectedToolIdsFor("ops");

// ---- fakes: fake services, no model, no network (F4 §5.7) ---------------------------------------------------------

/** A pipeline double that runs the tool's validator, exactly as `AIPipeline.generateDraft` does. */
function pipelineProposing(proposals: Partial<Record<AgentGenerationTarget, unknown>>) {
  return {
    generateDraft: async (
      _orgId: string,
      target: AgentGenerationTarget,
      input: AgentGenerationInput,
    ) => {
      const proposal = proposals[target];
      const verdict = await input.validate(proposal);
      if (!verdict.ok) throw new AgentGenerationInvalidError(target, verdict.problems, 2);
      return {
        generationId: `generation-${target}`,
        model: "mock",
        tokens: 5,
        attempts: 1,
        mode: "mock" as const,
        proposal,
      };
    },
  };
}

const activityTypes = {
  register() {},
  list: () => [],
  validate: () => undefined,
  get: (type: string, version: number) =>
    type === "forms.submitted" && version === 1
      ? {
          type,
          version,
          description: "A visitor submitted a published form.",
          fields: {
            form_version: { type: "number", operators: ["gte"] },
          },
        }
      : undefined,
} as unknown as ActivityTypeRegistry;

const validAudience = {
  activityType: "forms.submitted",
  activityVersion: 1,
  condition: { all: [{ field: "form_version", operator: "gte", value: 1 }] },
  action: "assign",
  expiry: { afterMs: 30 * 24 * 60 * 60 * 1000 },
};

const validTemplate = {
  template_key: "chase-email",
  subject: "Your invoice is still unpaid",
  category: "transactional",
  spec: { root: "root", elements: { root: { type: "Container", props: {}, children: [] } } },
};

const validAggregate = {
  name: "chase-unpaid",
  initial: "idle",
  states: {
    idle: { on: { start: { target: "chasing" } } },
    chasing: { on: { paid: { target: "done" }, escalate: { target: "chasing" } } },
    done: { final: true },
  },
};

/** The two datasets the ops script reads: commerce orders ("unpaid") and comms deliveries ("did it arrive"). */
const OPS_DATASETS = ["commerce.orders", "comms.deliveries"] as const;

function opsDatasets(
  options: { rows?: () => Promise<{ headers: string[]; rows: string[][] }> } = {},
): DatasetRegistry {
  const rows = options.rows ?? (async () => ({ headers: ["id"], rows: [["delivery-1"]] }));
  const declaration = (key: string): ReportDataset => ({
    key,
    title: key,
    permission: PERMISSIONS.ANALYTICS_VIEW as never,
    pii: "low",
    maxRows: 25_000,
    async resolve() {
      return { dataset: key, filters: {}, range: {}, columns: [], timezone: "UTC" };
    },
    async rows() {
      return rows();
    },
  });
  return {
    list: () => OPS_DATASETS.map((key) => declaration(key)),
    get: (key: string) =>
      (OPS_DATASETS as readonly string[]).includes(key) ? declaration(key) : undefined,
  };
}

/** A draft sink that records what a run proposed, in order. */
function draftSink(proposals: AgentDraftProposal[]) {
  return async (proposal: AgentDraftProposal) => {
    proposals.push(proposal);
    return { id: `draft-${proposals.length}` };
  };
}

interface OpsStepResult {
  tool: string;
  result: unknown;
  /** How many drafts the run had proposed when this step returned — what proves reads come before proposals. */
  draftsAfter: number;
}

/**
 * Run the ops mock script the way `runTypedScript` does (`native/testing/mock-runner.ts`): the real tools, no model.
 *
 * The tools come from **this module** rather than from `buildRunToolDefinitions`, which is the stronger assertion: the module the
 * lane registers is by itself enough for the script the live walk uses. If a tool the script names were missing from the
 * declaration, this throws instead of silently falling through to another module.
 */
async function runOpsScript(input: {
  deps: AgentToolDeps;
  scope: AgentToolScope;
  drafts: AgentDraftProposal[];
  only?: readonly string[];
}): Promise<OpsStepResult[]> {
  const tools = opsModule.tools(input.deps, input.scope);
  const script = scriptForCatalogueType("ops").filter(
    (step) => !input.only || input.only.includes(step.tool),
  );
  const results: OpsStepResult[] = [];
  for (const step of script) {
    const tool = tools[step.tool];
    if (!tool) throw new Error(`the ops module does not provide ${step.tool}`);
    // Neutral definitions expose `execute(args)`; a script has no model to pass options for.
    const result = await (
      tool as { execute: (args: unknown, options: unknown) => Promise<unknown> }
    ).execute(step.args({}, OPS_PROMPT, "chase-unpaid"), {} as never);
    results.push({ tool: step.tool, result, draftsAfter: input.drafts.length });
  }
  return results;
}

// ---- 1. the module is its catalogue line -------------------------------------------------------------------------

describe("the ops module", () => {
  it("is its catalogue line, read from the contract", () => {
    expect(opsModule.forAgentTypes).toEqual(["ops"]);
    // The fixture's expectation is sorted (see `expectedToolIdsFor`), the module declares its ids in the order the script
    // runs them: the comparison is over the set, and the order-sensitive read is the mock script below.
    expect([...opsModule.ids].sort()).toEqual(OPS_IDS);
    // The fixture and the module cannot disagree with the catalogue for long: this is the lane's whole contract.
    expect(OPS_IDS).toEqual([
      "generateAudienceDraft",
      "generateStateMachineDraft",
      "generateTemplateDraft",
      "readDeliveries",
      "readReportDataset",
    ]);
  });

  it("can propose exactly the three draft kinds the entry grants", () => {
    const kindOf: Record<string, string> = {
      generateStateMachineDraft: "aggregate_type",
      generateAudienceDraft: "audience",
      generateTemplateDraft: "template",
    };
    const proposed = opsModule.ids
      .filter((id) => id.startsWith("generate"))
      .map((id) => {
        const kind = kindOf[id];
        if (!kind) throw new Error(`the ops module names an unexpected propose tool: ${id}`);
        return kind;
      });
    expect(proposed.sort()).toEqual(expectedDraftKindsFor("ops"));
  });
});

// ---- 2. the mock script: reads first, one draft per granted kind -------------------------------------------------

describe("the ops mock script (W-F4-5's deterministic path)", () => {
  it("names exactly the ops ceiling, so the walk exercises the module and nothing else", () => {
    expect(
      scriptForCatalogueType("ops")
        .map((step) => step.tool)
        .sort(),
    ).toEqual([...OPS_IDS].sort());
  });

  it("reads before it proposes, and proposes one draft per granted kind", async () => {
    const proposals: AgentDraftProposal[] = [];
    const deliveriesRows = vi.fn(async () => [
      {
        id: "delivery-1",
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        channel: "email" as const,
        provider: "resend",
        purpose: "transactional",
        status: "sent",
        trigger: "invoice-unpaid",
        templateId: "receipt",
        attemptCount: 1,
        sentAt: new Date("2026-12-01T00:01:00.000Z"),
        queuedAt: new Date("2026-12-01T00:00:30.000Z"),
      },
    ]);
    const deps = fixtureToolDeps({
      aiPipeline: pipelineProposing({
        template: validTemplate,
        aggregate_type: validAggregate,
        audience: validAudience,
      }) as never,
      reads: fixtureReadPorts({
        activityTypes,
        deliveries: { rows: deliveriesRows },
        datasets: () => opsDatasets(),
      }),
    });
    const scope = fixtureToolScope({ agentType: "ops", drafts: draftSink(proposals) });

    const steps = await runOpsScript({ deps, scope, drafts: proposals });

    expect(steps.map((step) => step.tool)).toEqual([
      "readReportDataset",
      "readDeliveries",
      "generateTemplateDraft",
      "generateStateMachineDraft",
      "generateAudienceDraft",
    ]);
    // The two reads come first and propose nothing: the proposals are about what this tenant actually delivered.
    expect(steps[0]?.draftsAfter).toBe(0);
    expect(steps[1]?.draftsAfter).toBe(0);
    expect(deliveriesRows).toHaveBeenCalledTimes(1);
    expect(steps[1]?.result).toMatchObject({
      deliveries: [expect.objectContaining({ channel: "email", status: "sent" })],
    });

    // Exactly the loop: the email, the automation that schedules it, the audience it targets.
    expect(proposals.map((proposal) => proposal.kind).sort()).toEqual([
      "aggregate_type",
      "audience",
      "template",
    ]);
    const template = proposals.find((proposal) => proposal.kind === "template");
    expect(template?.payload).toMatchObject({
      operation: "create",
      data: expect.objectContaining({
        // The tool's key wins over the model's: the identity a reviewer looks the template up by is the tool's.
        template_key: "generated-template",
        subject: "Your invoice is still unpaid",
      }),
    });
    const aggregate = proposals.find((proposal) => proposal.kind === "aggregate_type");
    expect(aggregate?.payload).toMatchObject({ name: "chase-unpaid", initial: "idle" });
    const audience = proposals.find((proposal) => proposal.kind === "audience");
    expect(audience?.payload).toMatchObject({
      operation: "create",
      audienceKey: "chase-unpaid",
    });
  });

  it("proposes nothing when the generated graph cannot be defined, and still reports the read", async () => {
    const proposals: AgentDraftProposal[] = [];
    const deps = fixtureToolDeps({
      aiPipeline: pipelineProposing({
        template: validTemplate,
        // A transition target that is not a declared state: `assertUsableAggregateType` refuses it.
        aggregate_type: {
          ...validAggregate,
          states: { ...validAggregate.states, idle: { on: { start: { target: "gone" } } } },
        },
        audience: validAudience,
      }) as never,
      reads: fixtureReadPorts({
        activityTypes,
        datasets: () => opsDatasets(),
      }),
    });
    const scope = fixtureToolScope({ agentType: "ops", drafts: draftSink(proposals) });

    const steps = await runOpsScript({ deps, scope, drafts: proposals });

    // The five steps still ran: a refused proposal is a fact for the model, not a failed run (F4 D4).
    expect(steps).toHaveLength(5);
    expect(steps.find((step) => step.tool === "readDeliveries")?.result).toMatchObject({
      count: 1,
    });
    const aggregateStep = steps.find((step) => step.tool === "generateStateMachineDraft");
    expect(aggregateStep?.result).toMatchObject({ proposed: false, reason: "invalid_output" });
    // Nothing stored for the refused kind; the other two still reached the reviewer.
    expect(proposals.map((proposal) => proposal.kind).sort()).toEqual(["audience", "template"]);
  });
});

// ---- 3. no live write, and no proposal without an approval row ----------------------------------------------------

describe("no live write is reachable from an ops run", () => {
  it("keeps every live-write tool out of the declaration and the ceiling", () => {
    for (const tool of LIVE_WRITE_TOOLS) {
      expect(opsModule.ids).not.toContain(tool);
      expect(OPS_IDS).not.toContain(tool);
    }
    // The worst case: the owner registered every tool (live writes included) and every tool was approved.
    const allowed = resolveRunAllowedTools({
      registeredTools: [...OPS_IDS, ...LIVE_WRITE_TOOLS, "publish"],
      catalogueTools: OPS_IDS,
      catalogueType: "ops",
    });
    const active = resolveActiveTools(allowed, {
      approved: [...OPS_IDS, ...LIVE_WRITE_TOOLS, "publish"],
    });
    // The catalogue entry is the ceiling: nothing outside the ops line survives, however it was registered or approved.
    expect(active).toEqual([...OPS_IDS]);
    expect(active).not.toContain("publish");
  });

  it("guards the reads as auto and the proposals as human_approval", () => {
    for (const id of OPS_IDS) {
      const guard = AGENT_TOOL_GUARDS[id];
      expect(guard).not.toBe("denied");
      expect({ id, guard }).toEqual({
        id,
        guard: id.startsWith("generate") ? "human_approval" : "auto",
      });
    }
  });

  it("gives a run with no approval rows only its reads — a proposal cannot happen by omission", () => {
    const allowed = resolveRunAllowedTools({
      registeredTools: OPS_IDS,
      catalogueTools: OPS_IDS,
      catalogueType: "ops",
    });
    expect(resolveActiveTools(allowed, {})).toEqual(
      OPS_IDS.filter((id) => !id.startsWith("generate")),
    );
  });
});

// ---- 4. a read it may not perform is reported, never routed around -----------------------------------------------

describe("a refused read is reported, not routed around", () => {
  it("refuses both ops reads when the run has no delegating grant, and reads neither source", async () => {
    const proposals: AgentDraftProposal[] = [];
    const deliveriesRows = vi.fn(async () => []);
    const datasetRows = vi.fn(async () => ({ headers: ["id"], rows: [] as string[][] }));
    const deps = fixtureToolDeps({
      reads: fixtureReadPorts({
        activityTypes,
        deliveries: { rows: deliveriesRows },
        datasets: () => opsDatasets({ rows: datasetRows }),
      }),
    });
    const bare = fixtureToolScope({ agentType: "ops", drafts: draftSink(proposals) });
    const scope: AgentToolScope = {
      ...bare,
      runContext: bare.runContext ? { ...bare.runContext, actorGrant: undefined } : null,
    };

    const steps = await runOpsScript({
      deps,
      scope,
      drafts: proposals,
      only: ["readReportDataset", "readDeliveries"],
    });

    // The refusal is the whole result — nothing to mistake for "no data in this tenant".
    expect(steps[0]?.result).toEqual({
      allowed: false,
      reason: "missing_actor_grant",
      tool: "readReportDataset",
      permission: PERMISSIONS.REPORTS_READ,
    });
    expect(steps[1]?.result).toMatchObject({
      allowed: false,
      reason: "missing_actor_grant",
      tool: "readDeliveries",
    });
    // Not routed around: no source was touched to assemble the same answer another way, and nothing was proposed.
    expect(deliveriesRows).not.toHaveBeenCalled();
    expect(datasetRows).not.toHaveBeenCalled();
    expect(proposals).toHaveLength(0);
  });

  it("refuses a read the delegator's grant does not cover, naming the permission", async () => {
    const proposals: AgentDraftProposal[] = [];
    const datasetRows = vi.fn(async () => ({ headers: ["id"], rows: [] as string[][] }));
    const deps = fixtureToolDeps({
      reads: fixtureReadPorts({
        activityTypes,
        datasets: () => opsDatasets({ rows: datasetRows }),
      }),
    });
    const bare = fixtureToolScope({ agentType: "ops", drafts: draftSink(proposals) });
    const scope: AgentToolScope = {
      ...bare,
      runContext: bare.runContext ? { ...bare.runContext, actorGrant: { permissions: [] } } : null,
    };

    const steps = await runOpsScript({
      deps,
      scope,
      drafts: proposals,
      only: ["readReportDataset"],
    });

    expect(steps[0]?.result).toMatchObject({
      allowed: false,
      reason: "forbidden",
      permission: PERMISSIONS.REPORTS_READ,
    });
    expect(datasetRows).not.toHaveBeenCalled();
  });

  it("refuses a window beyond the cap instead of clamping it into a wrong answer", async () => {
    const proposals: AgentDraftProposal[] = [];
    const deliveriesRows = vi.fn(async () => []);
    const deps = fixtureToolDeps({
      reads: fixtureReadPorts({
        activityTypes,
        deliveries: { rows: deliveriesRows },
      }),
    });
    const scope = fixtureToolScope({ agentType: "ops", drafts: draftSink(proposals) });
    const tool = opsModule.tools(deps, scope).readDeliveries;
    if (!tool) throw new Error("the ops module does not provide readDeliveries");

    const result = (await (
      tool as { execute: (args: unknown, options: unknown) => Promise<unknown> }
    ).execute(
      { from: "2020-01-01T00:00:00.000Z", to: "2026-12-09T00:00:00.000Z" },
      {} as never,
    )) as Record<string, unknown>;

    expect(result).toMatchObject({ allowed: false, reason: "invalid_window" });
    // A silently narrowed window would report "nothing happened" about a period that was never read.
    expect(String(result.message)).toContain(String(MAX_READ_WINDOW_DAYS));
    expect(result).not.toHaveProperty("deliveries");
    expect(deliveriesRows).not.toHaveBeenCalled();
  });
});

// ---- 5. the instruction the run receives -------------------------------------------------------------------------

describe("the ops instruction (plan §10.1, §10.3)", () => {
  it("names the loop, the three granted kinds and the comms gate as the owner of the send", () => {
    const prompt = agentSystemPrompt({
      orgId: FIXTURE_ORG_ID,
      taskId: FIXTURE_TASK_ID,
      agentType: "ops",
      tools: OPS_IDS,
      draftKinds: expectedDraftKindsFor("ops"),
    });

    expect(prompt).toContain("follow-up loop");
    expect(prompt).toContain("chase unpaid invoices");
    // §10.3: the sends are the comms gate's decision, not the agent's.
    expect(prompt).toContain("comms gate");
    // The three kinds are named, so "propose exactly these" is not left to the model's imagination.
    for (const kind of expectedDraftKindsFor("ops")) expect(prompt).toContain(kind);
    // §2's invariant, in the run's own instructions.
    expect(prompt).toContain("a person reviews it");
    // The editor's instruction (patch the page on screen) is not what an ops run is told.
    expect(prompt).not.toMatch(/patch the (open )?page/i);
  });
});
