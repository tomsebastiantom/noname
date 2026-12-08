import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  canTransitionDefinition,
  decideStartTarget,
  EDITABLE_DEFINITION_STATUSES,
  isDefinitionEditable,
  isPublishableStatus,
  isRetirableStatus,
  isStartableStatus,
  isTerminalDefinitionStatus,
  mayPerform,
  nextDefinitionStatuses,
  PUBLISHABLE_DEFINITION_STATUSES,
  publishedCallersOf,
  RETIRABLE_DEFINITION_STATUSES,
  STARTABLE_DEFINITION_STATUSES,
  WORKFLOW_DEFINE_CAPABILITY,
  WORKFLOW_LIFECYCLE_CODES,
  WORKFLOW_READ_CAPABILITY,
  WORKFLOW_TRANSITIONS,
} from "./lifecycle";
import type { WorkflowDefinitionStatus } from "./ports";
import { definitionRow } from "./testing/rows";

/**
 * RFC-WORKFLOW-005 §3–§5, the rules as **data**: the states, the transitions, who may perform them, which state a run
 * may pin, and what a start resolves to. The service and the routes below this test call these functions rather than
 * restating the rules, which is why this file can pin them without a store or an HTTP harness.
 */

const STATUSES: readonly WorkflowDefinitionStatus[] = ["draft", "published", "archived"];

describe("the definition lifecycle (draft → published → retired)", () => {
  it("walks draft → published → archived, and archived is terminal", () => {
    expect(nextDefinitionStatuses("draft")).toEqual(["published", "archived"]);
    expect(nextDefinitionStatuses("published")).toEqual(["archived"]);
    expect(nextDefinitionStatuses("archived")).toEqual([]);

    expect(isTerminalDefinitionStatus("archived")).toBe(true);
    expect(isTerminalDefinitionStatus("published")).toBe(false);
    expect(isTerminalDefinitionStatus("draft")).toBe(false);
  });

  it("publishing is one-way: a published version cannot return to draft", () => {
    expect(canTransitionDefinition("draft", "published")).toBe(true);
    expect(canTransitionDefinition("published", "draft")).toBe(false);
    // And a retired version cannot be revived at all — that is what makes retirement a governance act rather than a
    // flag an operator can quietly flip back.
    expect(canTransitionDefinition("archived", "draft")).toBe(false);
    expect(canTransitionDefinition("archived", "published")).toBe(false);
  });

  it("no persisted version is editable in any state", () => {
    // The rule is the empty list, not a forgotten entry: an edit is `createDraft`, which writes version N+1.
    expect(EDITABLE_DEFINITION_STATUSES).toEqual([]);
    for (const status of STATUSES) {
      expect(isDefinitionEditable(status), `${status} must not be editable`).toBe(false);
    }
  });

  it("only a published version is startable, and the start transition is the only source of that answer", () => {
    expect(STARTABLE_DEFINITION_STATUSES).toEqual(WORKFLOW_TRANSITIONS.start.from);
    expect(isStartableStatus("published")).toBe(true);
    expect(isStartableStatus("draft")).toBe(false);
    expect(isStartableStatus("archived")).toBe(false);
  });

  it("declares one capability for every lifecycle mutation, so a route cannot enforce a different one", () => {
    // `http/caller.ts` imports these two constants for its guards. If a future transition needs a *different* key, this
    // assertion fails and points at the guard, instead of the transition silently riding on `machines:define`.
    expect(WORKFLOW_DEFINE_CAPABILITY).toBe(PERMISSIONS.MACHINES_DEFINE);
    expect(WORKFLOW_READ_CAPABILITY).toBe(PERMISSIONS.MACHINES_READ);
    for (const transition of ["author", "publish", "retire", "start"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].capability, transition).toBe(
        WORKFLOW_DEFINE_CAPABILITY,
      );
    }
    // The engine's own transitions are not actor requests: no capability, and no actor may ask for them.
    for (const transition of ["call", "settle"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].capability, transition).toBeNull();
      expect(WORKFLOW_TRANSITIONS[transition].actors, transition).toEqual(["engine"]);
    }
  });

  it("says who may perform each transition, and applies it", () => {
    // Authoring, publishing and retiring are human acts in the delivered model. D7's draft-only widening ("an agent may
    // propose, a person publishes") is recorded as **not delivered**: no agent identity can hold `machines:define`, so the
    // table stays closed rather than carrying a rule no authorization path can reach.
    for (const transition of ["author", "publish", "retire"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].actors, transition).toEqual(["human"]);
    }
    // A scoped workflow token may start (A3); an agent may not.
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("workflow-token");
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("human");

    // `mayPerform` is what the **service** calls, so the rule is enforced off the HTTP edge too.
    const human = { kind: "human" as const, id: "admin-1" };
    const agent = { kind: "agent" as const, id: "review-agent" };
    const token = { kind: "workflow-token" as const, id: "tok-1" };
    for (const transition of ["author", "publish", "retire", "start"] as const) {
      expect(mayPerform(transition, human), `${transition} human`).toBe(true);
      expect(mayPerform(transition, agent), `${transition} agent`).toBe(false);
    }
    expect(mayPerform("start", token)).toBe(true);
    expect(mayPerform("publish", token)).toBe(false);
    // No credential may request what the runner does itself.
    expect(mayPerform("call", human)).toBe(false);
    expect(mayPerform("settle", human)).toBe(false);
  });

  it("names the refusals a caller branches on", () => {
    // Coded, not message-matched (CON-04): a retired workflow is not a missing one.
    expect(WORKFLOW_LIFECYCLE_CODES.retired).toBe("WORKFLOW_RETIRED");
    expect(WORKFLOW_LIFECYCLE_CODES.alreadyPublished).toBe("WORKFLOW_ALREADY_PUBLISHED");
  });
});

describe("which version a start pins", () => {
  const publishedAt = new Date("2026-12-08T10:00:00.000Z");
  const v1 = definitionRow({ id: "def-1", version: 1, status: "published" });
  const v2 = definitionRow({ id: "def-2", version: 2, status: "published" });
  const v2draft = definitionRow({ id: "def-2", version: 2, status: "draft", publishedAt: null });
  const v1retired = definitionRow({
    id: "def-1",
    version: 1,
    status: "archived",
    publishedAt,
  });
  const v2retired = definitionRow({
    id: "def-2",
    version: 2,
    status: "archived",
    publishedAt,
  });
  /** Archived without ever having been published: a withdrawn draft, which is a different reason, not a different state. */
  const v2withdrawn = definitionRow({
    id: "def-2",
    version: 2,
    status: "archived",
    publishedAt: null,
  });

  it("pins the newest published version, whatever order the store answered in", () => {
    expect(decideStartTarget([v2, v1])).toEqual({ kind: "startable", definition: v2 });
    expect(decideStartTarget([v1, v2])).toEqual({ kind: "startable", definition: v2 });
    // A draft newer than the published head is not a candidate: starts run what was published.
    expect(decideStartTarget([v2draft, v1])).toEqual({ kind: "startable", definition: v1 });
  });

  it("falls back to the newest published, non-retired version when the head is retired — and says so", () => {
    // Retirement removes a version from the *new-start* set; it does not un-publish v1. This is the deliberate rollback
    // (RFC-WORKFLOW-005 §D3, Kubernetes CRD `served: false`), and `fallbackFrom` is what makes it observable: the run
    // records it on its first tick instead of quietly executing an older version.
    expect(decideStartTarget([v2retired, v1])).toEqual({
      kind: "startable",
      definition: v1,
      fallbackFrom: 2,
    });
    // A retired version *below* the head is not a fallback: the head is simply what runs.
    expect(decideStartTarget([v1retired, v2])).toEqual({ kind: "startable", definition: v2 });
  });

  it("reports a retired name as retired, never as missing", () => {
    expect(decideStartTarget([v1retired, v2retired])).toEqual({
      kind: "retired",
      version: 2,
      withdrawn: false,
    });
    // An archived draft was never published: it was withdrawn, and the refusal says that rather than pretending a
    // version that never ran was retired.
    expect(decideStartTarget([v2withdrawn, v2draft])).toEqual({
      kind: "retired",
      version: 2,
      withdrawn: true,
    });
  });

  it("distinguishes never-published from absent", () => {
    expect(decideStartTarget([v2draft])).toEqual({ kind: "unpublished" });
    expect(decideStartTarget([])).toEqual({ kind: "missing" });
  });

  it("decides on a version without its document, so a start does not transfer every historical document", () => {
    // `listDefinitionVersions` answers `WorkflowDefinitionVersion` (no `document`); the decision must work on that shape.
    const light = {
      id: "def-2",
      orgId: "org-1",
      name: "order-thanks",
      version: 2,
      status: "published" as const,
      publishedAt,
    };
    expect(decideStartTarget([light])).toEqual({ kind: "startable", definition: light });
  });
});

describe("the store CAS predicates are derived from the table", () => {
  it("publishes only from `publish.from` and retires only from `retire.from`", () => {
    expect(PUBLISHABLE_DEFINITION_STATUSES).toBe(WORKFLOW_TRANSITIONS.publish.from);
    expect(RETIRABLE_DEFINITION_STATUSES).toBe(WORKFLOW_TRANSITIONS.retire.from);
    for (const status of STATUSES) {
      expect(isPublishableStatus(status), `${status} publishable`).toBe(
        canTransitionDefinition(status, "published"),
      );
      expect(isRetirableStatus(status), `${status} retirable`).toBe(
        canTransitionDefinition(status, "archived"),
      );
    }
  });
});

describe("a retirement's blast radius", () => {
  const caller = (name: string, callee: string, status = "published") =>
    definitionRow({
      id: `def-${name}`,
      name,
      version: 1,
      status: status as "published",
      document: {
        name,
        trigger: { event: "order.paid" },
        steps: [
          { id: "call", kind: "workflow", params: { name: callee } },
          { id: "done", kind: "end", params: {} },
        ],
      },
    });

  it("counts published callers by name, and ignores drafts and the callee itself", () => {
    const rows = [
      caller("parent-a", "callee"),
      caller("parent-b", "callee"),
      caller("parent-draft", "callee", "draft"),
      caller("parent-other", "other"),
      definitionRow({ name: "callee", status: "published" }),
    ];
    expect(publishedCallersOf(rows, "callee")).toEqual({
      published: 2,
      names: ["parent-a", "parent-b"],
    });
    expect(publishedCallersOf(rows, "nobody")).toEqual({ published: 0, names: [] });
  });

  it("finds a call nested in a `foreach` body", () => {
    const nested = definitionRow({
      id: "def-loop",
      name: "loop-parent",
      status: "published",
      document: {
        name: "loop-parent",
        trigger: { event: "order.paid" },
        steps: [
          {
            id: "each",
            kind: "foreach",
            params: {
              over: "input.people",
              steps: [{ id: "call", kind: "workflow", params: { name: "callee" } }],
            },
          },
          { id: "done", kind: "end", params: {} },
        ],
      },
    });
    expect(publishedCallersOf([nested], "callee")).toEqual({
      published: 1,
      names: ["loop-parent"],
    });
  });
});
