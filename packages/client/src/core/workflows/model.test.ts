import type {
  WorkflowCapabilitiesDto,
  WorkflowValidationIssueDto,
} from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import {
  addStep,
  addSwitchCase,
  audienceCondition,
  canSave,
  conditionFromRows,
  conditionRows,
  documentFromDefinition,
  documentIssues,
  documentNeedsUserId,
  factNameFromAudienceKey,
  issuePoint,
  issuesForStep,
  moveStep,
  removeStep,
  resolveStepsForAudience,
  retryBounds,
  serializeDocument,
  setConditionOperator,
  setStepKind,
  setStepRetry,
  setStepTarget,
  stepAllowsNext,
  switchCases,
  switchCasesToParams,
  targetOptionsFor,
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
  it("falls back to the manifest's attempt limit when the retry schema has no maximum", () => {
    expect(
      retryBounds({
        version: "1",
        drivers: [],
        steps: [],
        modifiers: [{ name: "retry", summary: "", parameters: {} }],
        limits: { maxStepAttempts: 5 },
        notYet: [],
      }),
    ).toEqual({ max: 5 });
    expect(
      retryBounds({
        version: "1",
        drivers: [],
        steps: [],
        modifiers: [],
        limits: { maxStepAttempts: 5 },
        notYet: [],
      }),
    ).toEqual({ max: 5 });
  });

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
    const targets = targetOptionsFor(draft.steps.map((step) => step.id));
    expect(targets).toContain("end");
    expect(targets).toContain("route");
  });

  it("clears an explicit next when the kind routes itself (the validator would refuse it)", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const returning = draft.steps.findIndex((step) => step.id === "returning");
    const next = setStepKind(
      draft,
      returning,
      "switch",
      {
        type: "array",
        minItems: 1,
        items: { type: "object", properties: { goto: { type: "string" } }, required: ["goto"] },
      },
      false,
    );
    expect(next.steps[returning]?.kind).toBe("switch");
    expect(next.steps[returning]?.next).toBeUndefined();
  });

  it("reads allowsNext from the manifest and keeps the control when it is not published", () => {
    const capabilities: WorkflowCapabilitiesDto = {
      version: "1",
      drivers: [],
      steps: [
        { type: "send", summary: "", blocking: false, allowsNext: true, parameters: {} },
        { type: "switch", summary: "", blocking: false, allowsNext: false, parameters: {} },
      ],
      modifiers: [],
      limits: {},
      notYet: [],
    };
    expect(stepAllowsNext(capabilities, "switch")).toBe(false);
    expect(stepAllowsNext(capabilities, "send")).toBe(true);
    expect(stepAllowsNext(null, "switch")).toBe(true);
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
    expect(audienceCondition("repeatBuyer")).toEqual({ "repeatBuyer.member": true });
  });

  it("knows when a document needs a userId (an audience resolve reads input.userId)", () => {
    expect(documentNeedsUserId(WELCOME_SERIES)).toBe(true);
    expect(documentNeedsUserId({ steps: [{ kind: "send", params: {} }] })).toBe(false);
    expect(
      documentNeedsUserId({
        steps: [
          {
            kind: "foreach",
            params: {
              over: "facts.people",
              steps: [{ id: "who", kind: "resolve", params: { fact: "member", from: "audience" } }],
            },
          },
        ],
      }),
    ).toBe(true);
    expect(documentNeedsUserId({ steps: [] })).toBe(false);
  });
});

describe("switch conditions", () => {
  it("reads a stored condition into typed rows without flattening", () => {
    const when = {
      "repeatBuyer.member": true,
      "order.total": { gte: 100 },
      tags: ["vip", "a, b"],
      name: "Sam",
      age: "123",
      "device.exists": { exists: false },
    };
    expect(conditionRows(when)).toEqual([
      {
        path: "repeatBuyer.member",
        operator: "value",
        text: "true",
        valueType: "boolean",
        raw: true,
      },
      { path: "order.total", operator: "gte", text: "100", valueType: "number", raw: { gte: 100 } },
      {
        path: "tags",
        operator: "in",
        text: '["vip","a, b"]',
        valueType: "string",
        raw: ["vip", "a, b"],
      },
      { path: "name", operator: "value", text: "Sam", valueType: "string", raw: "Sam" },
      { path: "age", operator: "value", text: "123", valueType: "string", raw: "123" },
      {
        path: "device.exists",
        operator: "exists",
        text: "false",
        valueType: "boolean",
        raw: { exists: false },
      },
    ]);
  });

  it("round-trips every shape unchanged (multi-operator, numeric-looking string, comma in a list member)", () => {
    const when = {
      "order.total": { gte: 100, lte: 200 },
      age: "123",
      tags: ["vip", "a, b"],
      "repeatBuyer.member": true,
    };
    expect(conditionFromRows(conditionRows(when))).toEqual(when);
  });

  it("writes only the edited row; an untouched row keeps its type", () => {
    const rows = conditionRows({ age: "123", "order.total": { gte: 100 } });
    rows[1] = { ...rows[1]!, text: "250" };
    expect(conditionFromRows(rows)).toEqual({ age: "123", "order.total": { gte: 250 } });
  });

  it("keeps the stored value when JSON text is invalid instead of corrupting it", () => {
    const [row] = conditionRows({ tags: ["a", "b"] });
    expect(conditionFromRows([{ ...row!, text: "not json" }])).toEqual({ tags: ["a", "b"] });
  });

  it("changes an operator without dropping the value", () => {
    const [row] = conditionRows({ "order.total": { gte: 100 } });
    expect(conditionFromRows([setConditionOperator(row!, "lte")])).toEqual({
      "order.total": { lte: 100 },
    });
    const [tags] = conditionRows({ tags: ["a", "b"] });
    expect(conditionFromRows([setConditionOperator(tags!, "in")])).toEqual({ tags: ["a", "b"] });
  });

  it("keeps the default case distinct and last", () => {
    const draft = documentFromDefinition(WELCOME_SERIES);
    const cases = switchCases(draft.steps[3]?.params);
    expect(cases).toEqual([
      { when: { "repeatBuyer.member": true }, goto: "returning" },
      { when: null, goto: "newcomer" },
    ]);
    // A new conditional case goes before the trailing default; appending would fail publish.
    const next = addSwitchCase(cases, { when: { vip: true }, goto: "end" });
    expect(next.map((entry) => entry.when)).toEqual([
      { "repeatBuyer.member": true },
      { vip: true },
      null,
    ]);
    const params = switchCasesToParams(next);
    expect(params).toEqual([
      { when: { "repeatBuyer.member": true }, goto: "returning" },
      { when: { vip: true }, goto: "end" },
      { goto: "newcomer" },
    ]);
    expect(switchCases(params)).toEqual(next);
    // A second default is refused, because the validator allows at most one.
    expect(addSwitchCase(cases, { when: null, goto: "end" })).toEqual(cases);
  });
});
