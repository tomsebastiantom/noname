import type { WorkflowValidationIssueDto } from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import {
  addStep,
  audienceSwitchCondition,
  canSave,
  conditionFromRows,
  conditionRows,
  documentFromDefinition,
  documentIssues,
  factNameFromAudienceKey,
  issuePoint,
  issuesForField,
  issuesForStep,
  moveStep,
  nestedStepKinds,
  removeStep,
  resolveStepsForAudience,
  serializeDocument,
  setStepKind,
  setStepRetry,
  setStepTarget,
  setSwitchCases,
  switchCases,
  targetOptions,
  verdictFor,
} from "./model";

/**
 * The welcome-series flow the platform seed publishes (`packages/seeding/src/profiles/platform/workflow-flow.ts`).
 * It is the identity fixture: load → serialise with no edit must be the same document, or an operator opening a
 * published flow and pressing Save would mint a new version that differs for no reason.
 */
const WELCOME_SERIES = {
  name: "welcome-series",
  description: "Welcome a new customer, wait two days, then branch.",
  trigger: { event: "workflow.welcome.requested" },
  steps: [
    {
      id: "hello",
      kind: "send",
      params: {
        trigger: "welcome",
        channel: "email",
        variables: { name: "there", storeName: "Yoga Store" },
      },
    },
    { id: "pause", kind: "wait", params: { days: 2 } },
    {
      id: "member",
      kind: "resolve",
      params: { fact: "repeatBuyer", from: "audience", key: "repeat-buyers" },
    },
    {
      id: "route",
      kind: "switch",
      params: [{ when: { "repeatBuyer.member": true }, goto: "returning" }, { goto: "newcomer" }],
    },
    {
      id: "returning",
      kind: "send",
      next: "done",
      retry: { attempts: 3 },
      params: { trigger: "welcome", channel: "email", variables: { name: "friend" } },
    },
    { id: "newcomer", kind: "send", next: "done", catch: "failed-mail", params: {} },
    { id: "failed-mail", kind: "end", params: { reason: "mail failed" } },
    { id: "done", kind: "end", params: { reason: "welcome series complete" } },
  ],
};

const SEND_SCHEMA = {
  type: "object",
  properties: {
    trigger: { type: "string" },
    channel: { type: "string", enum: ["email", "sms"] },
    variables: { type: "object", additionalProperties: { type: "string" } },
  },
  required: ["trigger"],
  additionalProperties: false,
};

const WAIT_SCHEMA = {
  anyOf: [
    {
      type: "object",
      properties: { seconds: { type: "integer" } },
      required: ["seconds"],
      additionalProperties: false,
    },
    {
      type: "object",
      properties: { days: { type: "integer" } },
      required: ["days"],
      additionalProperties: false,
    },
  ],
};

describe("the draft round-trips a document", () => {
  it("loads and serialises the seeded flow unchanged", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    expect(serializeDocument(draft)).toEqual(WELCOME_SERIES);
  });

  it("keeps optional fields absent when the document did not carry them", () => {
    const minimal = {
      name: "minimal",
      trigger: { event: "thing.happened" },
      steps: [{ id: "done", kind: "end", params: {} }],
    };
    expect(serializeDocument(documentFromDefinition(minimal))).toEqual(minimal);
  });

  it("survives malformed input without throwing (an editable draft, not a blank panel)", () => {
    const draft = documentFromDefinition({ name: 7, trigger: null, steps: [null, { id: "x" }] });
    expect(draft.name).toBe("new-flow");
    expect(draft.trigger.event).toBe("");
    expect(draft.steps).toEqual([{ id: "x", kind: "", params: {} }]);
  });
});

describe("the step list", () => {
  it("adds a step with only its schema-required parameters, after the selected step", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const result = addStep(draft, "send", SEND_SCHEMA, 0);
    expect(result.index).toBe(1);
    expect(result.draft.steps.map((step) => step.id)).toEqual([
      "hello",
      "send",
      "pause",
      "member",
      "route",
      "returning",
      "newcomer",
      "failed-mail",
      "done",
    ]);
    expect(result.draft.steps[1]?.params).toEqual({ trigger: "" });
  });

  it("de-duplicates the generated id", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const once = addStep(draft, "send", SEND_SCHEMA);
    const twice = addStep(once.draft, "send", SEND_SCHEMA);
    expect(twice.draft.steps.map((step) => step.id)).toContain("send-2");
  });

  it("starts a wait as one legal duration unit", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const result = addStep(draft, "wait", WAIT_SCHEMA);
    expect(result.draft.steps.at(-1)?.params).toEqual({ seconds: 1 });
  });

  it("starts a switch with each case pointed at a real target (never an empty goto)", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const switchSchema = {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: { goto: { type: "string" } },
        required: ["goto"],
      },
    };
    const result = addStep(draft, "switch", switchSchema);
    expect(result.draft.steps.at(-1)?.params).toEqual([{ goto: "end" }]);
  });

  it("removes by index and leaves targets alone (the server names a dangling target)", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const next = removeStep(draft, 7); // done
    expect(next.steps.some((step) => step.id === "done")).toBe(false);
    // "returning" still points at the removed step; that is a validation issue with a path, not a silent edit.
    expect(next.steps.find((step) => step.id === "returning")?.next).toBe("done");
  });

  it("reorders without touching ids or explicit targets", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const next = moveStep(draft, 1, 1); // pause after member
    expect(next.steps.map((step) => step.id).slice(0, 4)).toEqual([
      "hello",
      "member",
      "pause",
      "route",
    ]);
    expect(next.steps.find((step) => step.id === "returning")?.next).toBe("done");
  });

  it("refuses an out-of-bounds move by returning the same draft", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    expect(moveStep(draft, 0, -1)).toBe(draft);
    expect(moveStep(draft, draft.steps.length - 1, 1)).toBe(draft);
  });

  it("resets parameters when the kind changes (the old ones belong to the old kind)", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const next = setStepKind(draft, 1, "send", SEND_SCHEMA);
    expect(next.steps[1]?.kind).toBe("send");
    expect(next.steps[1]?.params).toEqual({ trigger: "" });
    expect(next.steps[1]?.id).toBe("pause");
  });

  it("sets and clears explicit targets and retries", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const withNext = setStepTarget(draft, 0, "next", "done");
    expect(withNext.steps[0]?.next).toBe("done");
    expect(setStepTarget(withNext, 0, "next", null).steps[0]?.next).toBeUndefined();
    const withRetry = setStepRetry(draft, 0, 2);
    expect(withRetry.steps[0]?.retry).toEqual({ attempts: 2 });
    expect(setStepRetry(withRetry, 0, null).steps[0]?.retry).toBeUndefined();
  });

  it("offers every step id plus the reserved end as a target", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    expect(targetOptions(draft)).toContain("end");
    expect(targetOptions(draft)).toContain("route");
  });

  it("reads the nested kinds from the manifest's step union, not a local list", () => {
    const schema = {
      type: "array",
      items: {
        oneOf: [
          { type: "object", properties: { kind: { type: "string", const: "send" }, params: {} } },
          { type: "object", properties: { kind: { type: "string", const: "wait" }, params: {} } },
        ],
      },
    };
    expect(nestedStepKinds(schema)).toEqual(["send", "wait"]);
    expect(nestedStepKinds({ type: "object" })).toEqual([]);
  });
});

describe("server issues map back to their step and field", () => {
  const issues: WorkflowValidationIssueDto[] = [
    { code: "invalid_value", path: "steps[0].params.trigger", message: "bad trigger" },
    { code: "unknown_target", path: "steps[4]", message: "missing target" },
    { code: "invalid_document", path: "", message: "not an object" },
  ];

  it("parses the step index and the field remainder", () => {
    expect(issuePoint("steps[2].params.trigger")).toEqual({
      stepIndex: 2,
      field: "params.trigger",
    });
    expect(issuePoint("steps[7]")).toEqual({ stepIndex: 7, field: "" });
    expect(issuePoint("name")).toEqual({ stepIndex: null, field: "name" });
  });

  it("groups issues by step, by field, and document-level", () => {
    expect(issuesForStep(issues, 0).map((issue) => issue.path)).toEqual([
      "steps[0].params.trigger",
    ]);
    expect(issuesForField(issues, 0, "params.trigger")).toHaveLength(1);
    expect(issuesForField(issues, 0, "params.channel")).toHaveLength(0);
    expect(documentIssues(issues).map((issue) => issue.path)).toEqual([""]);
  });

  it("enables Save only on a valid verdict for the current revision", () => {
    expect(canSave(null, 1)).toBe(false);
    expect(canSave(verdictFor(1, { valid: true, issues: [] }), 2)).toBe(false);
    expect(canSave(verdictFor(2, { valid: false, issues }), 2)).toBe(false);
    expect(canSave(verdictFor(2, { valid: true, issues: [] }), 2)).toBe(true);
  });
});

describe("audiences", () => {
  it("turns an audience key into a fact name the grammar accepts", () => {
    expect(factNameFromAudienceKey("repeat-buyers")).toBe("repeatBuyers");
    expect(factNameFromAudienceKey("vip")).toBe("vip");
    expect(factNameFromAudienceKey("--")).toBe("member");
  });

  it("finds the resolve step that reads an audience", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    expect(resolveStepsForAudience(draft, "repeat-buyers")).toEqual([
      { index: 2, fact: "repeatBuyer" },
    ]);
    expect(resolveStepsForAudience(draft, "vip")).toEqual([]);
  });

  it("builds the switch condition over the resolve fact, in the runner's scope", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    expect(audienceSwitchCondition(draft, "repeat-buyers")).toEqual({
      condition: { "repeatBuyer.member": true },
      fact: "repeatBuyer",
      stepIndex: 2,
    });
  });

  it("refuses with the step to add when no resolve reads the audience", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const result = audienceSwitchCondition(draft, "vip");
    expect(result.condition).toBeNull();
    if (result.condition !== null) return;
    expect(result.reason).toMatch(/Add a resolve step/);
  });
});

describe("switch conditions", () => {
  it("reads a stored condition into rows", () => {
    expect(
      conditionRows({
        "repeatBuyer.member": true,
        "order.total": { gte: 100 },
        tags: ["vip", "repeat"],
        name: "Sam",
      }),
    ).toEqual([
      { path: "repeatBuyer.member", operator: "equals", value: "true" },
      { path: "order.total", operator: "gte", value: "100" },
      { path: "tags", operator: "in", value: "vip, repeat" },
      { path: "name", operator: "equals", value: "Sam" },
    ]);
  });

  it("writes rows back to the record the runner evaluates (equality stays a plain value)", () => {
    expect(
      conditionFromRows([
        { path: "repeatBuyer.member", operator: "equals", value: "true" },
        { path: "order.total", operator: "gte", value: "100" },
        { path: "tags", operator: "in", value: "vip, 2" },
        { path: "device.exists", operator: "exists", value: "false" },
        { path: "  ", operator: "equals", value: "dropped" },
      ]),
    ).toEqual({
      "repeatBuyer.member": true,
      "order.total": { gte: 100 },
      tags: ["vip", 2],
      "device.exists": { exists: false },
    });
  });

  it("round-trips a case list without losing the default case", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const cases = switchCases(draft.steps[3]?.params);
    expect(cases).toEqual([
      { when: { "repeatBuyer.member": true }, goto: "returning" },
      { when: null, goto: "newcomer" },
    ]);
    const next = setSwitchCases(draft, 3, [...cases, { when: { vip: true }, goto: "end" }]);
    expect(switchCases(next.steps[3]?.params)).toEqual([
      { when: { "repeatBuyer.member": true }, goto: "returning" },
      { when: null, goto: "newcomer" },
      { when: { vip: true }, goto: "end" },
    ]);
    // The default case (no `when`) is serialised as a bare `{ goto }`, which is what the grammar means by default.
    expect(next.steps[3]?.params).toEqual([
      { when: { "repeatBuyer.member": true }, goto: "returning" },
      { goto: "newcomer" },
      { when: { vip: true }, goto: "end" },
    ]);
  });
});
