import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  canTransitionDefinition,
  decideStartTarget,
  EDITABLE_DEFINITION_STATUSES,
  isDefinitionEditable,
  isStartableStatus,
  isTerminalDefinitionStatus,
  nextDefinitionStatuses,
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

  it("says who may perform each transition", () => {
    // An agent may author a draft (EPIC-WORKFLOW-ENGINE 005 "agent drafts") …
    expect(WORKFLOW_TRANSITIONS.author.actors).toEqual(["drafter"]);
    // … and may not publish or retire: those are the accountable, human half.
    expect(WORKFLOW_TRANSITIONS.publish.actors).toEqual(["human"]);
    expect(WORKFLOW_TRANSITIONS.retire.actors).toEqual(["human"]);
    // A scoped workflow token may start (A3); an agent session may not.
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("workflow-token");
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("human");
    expect(WORKFLOW_TRANSITIONS.start.actors).not.toContain("drafter");
  });

  it("names the refusals a caller branches on", () => {
    // Coded, not message-matched (CON-04): a retired workflow is not a missing one.
    expect(WORKFLOW_LIFECYCLE_CODES.retired).toBe("WORKFLOW_RETIRED");
    expect(WORKFLOW_LIFECYCLE_CODES.alreadyPublished).toBe("WORKFLOW_ALREADY_PUBLISHED");
  });
});

describe("which version a start pins", () => {
  const v1 = definitionRow({ id: "def-1", version: 1, status: "published" });
  const v2 = definitionRow({ id: "def-2", version: 2, status: "published" });
  const v2draft = definitionRow({ id: "def-2", version: 2, status: "draft" });
  const v1retired = definitionRow({ id: "def-1", version: 1, status: "archived" });
  const v2retired = definitionRow({ id: "def-2", version: 2, status: "archived" });

  it("pins the newest published version, whatever order the store answered in", () => {
    expect(decideStartTarget([v2, v1])).toEqual({ kind: "startable", definition: v2 });
    expect(decideStartTarget([v1, v2])).toEqual({ kind: "startable", definition: v2 });
    // A draft newer than the published head is not a candidate: starts run what was published.
    expect(decideStartTarget([v2draft, v1])).toEqual({ kind: "startable", definition: v1 });
  });

  it("falls back to the newest published, non-retired version when the head is retired", () => {
    // Retirement removes a version from the *new-start* set; it does not un-publish v1. This is the deliberate rollback
    // (RFC-WORKFLOW-005 §D3, Kubernetes CRD `served: false`).
    expect(decideStartTarget([v2retired, v1])).toEqual({ kind: "startable", definition: v1 });
  });

  it("reports a retired name as retired, never as missing", () => {
    expect(decideStartTarget([v1retired, v2retired])).toEqual({ kind: "retired", version: 2 });
    // A withdrawn draft is archived too: the name has no startable version and says why.
    expect(decideStartTarget([v1retired, v2draft])).toEqual({ kind: "retired", version: 1 });
  });

  it("distinguishes never-published from absent", () => {
    expect(decideStartTarget([v2draft])).toEqual({ kind: "unpublished" });
    expect(decideStartTarget([])).toEqual({ kind: "missing" });
  });
});
