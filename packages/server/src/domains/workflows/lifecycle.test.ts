import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import {
  canTransitionDefinition,
  decideStartTarget,
  EDITABLE_DOCUMENT_STATUSES,
  isDocumentEditable,
  isPublishableStatus,
  isRetirableStatus,
  isStartableStatus,
  isTerminalDocumentStatus,
  mayPerform,
  nextDocumentStatuses,
  PUBLISHABLE_DOCUMENT_STATUSES,
  publishedCallersOf,
  RETIRABLE_DOCUMENT_STATUSES,
  STARTABLE_DOCUMENT_STATUSES,
  WORKFLOW_DEFINE_CAPABILITY,
  WORKFLOW_DRAFT_CAPABILITY,
  WORKFLOW_LIFECYCLE_CODES,
  WORKFLOW_READ_CAPABILITY,
  WORKFLOW_TRANSITIONS,
} from "./lifecycle";
import type { WorkflowDocumentStatus } from "./ports";
import { definitionRow } from "./testing/rows";

/**
 * RFC-WORKFLOW-005 §3–§5, the rules as **data**: the states, the transitions, who may perform them, which state a run
 * may pin, and what a start resolves to. The service and the routes below this test call these functions rather than
 * restating the rules, which is why this file can pin them without a store or an HTTP harness.
 */

const STATUSES: readonly WorkflowDocumentStatus[] = ["draft", "published", "archived"];

describe("the definition lifecycle (draft → published → retired)", () => {
  it("walks draft → published → archived, and archived is terminal", () => {
    expect(nextDocumentStatuses("draft")).toEqual(["published", "archived"]);
    expect(nextDocumentStatuses("published")).toEqual(["archived"]);
    expect(nextDocumentStatuses("archived")).toEqual([]);

    expect(isTerminalDocumentStatus("archived")).toBe(true);
    expect(isTerminalDocumentStatus("published")).toBe(false);
    expect(isTerminalDocumentStatus("draft")).toBe(false);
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
    expect(EDITABLE_DOCUMENT_STATUSES).toEqual([]);
    for (const status of STATUSES) {
      expect(isDocumentEditable(status), `${status} must not be editable`).toBe(false);
    }
  });

  it("only a published version is startable, and the start transition is the only source of that answer", () => {
    expect(STARTABLE_DOCUMENT_STATUSES).toEqual(WORKFLOW_TRANSITIONS.start.from);
    expect(isStartableStatus("published")).toBe(true);
    expect(isStartableStatus("draft")).toBe(false);
    expect(isStartableStatus("archived")).toBe(false);
  });

  it("settles from every lifecycle state — the rule is unconditional", () => {
    // A run can only pin a published version, so the draft arm is unreachable today; it is listed so "a run keeps the
    // version it pinned" reads as a rule rather than as a list of the states that happen to exist.
    expect(WORKFLOW_TRANSITIONS.settle.from).toEqual(["draft", "published", "archived"]);
    for (const status of STATUSES) expect(WORKFLOW_TRANSITIONS.settle.from).toContain(status);
  });

  it("separates the draft capability from the human publish/retire/start capability", () => {
    // D-019: authoring uses the agent-holdable `workflows:draft`; publishing, retiring and starting keep the human
    // `runtime:define`. `http/caller.ts` imports these constants, so a future transition cannot silently ride on the
    // wrong key — and a widening of `runtime:define` shows up here as a failing assertion.
    expect(WORKFLOW_DRAFT_CAPABILITY).toBe(PERMISSIONS.WORKFLOWS_DRAFT);
    expect(WORKFLOW_DEFINE_CAPABILITY).toBe(PERMISSIONS.RUNTIME_DEFINE);
    expect(WORKFLOW_READ_CAPABILITY).toBe(PERMISSIONS.RUNTIME_READ);
    expect(WORKFLOW_DRAFT_CAPABILITY).not.toBe(WORKFLOW_DEFINE_CAPABILITY);
    expect(WORKFLOW_TRANSITIONS.author.capability).toBe(WORKFLOW_DRAFT_CAPABILITY);
    for (const transition of ["publish", "retire", "start"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].capability, transition).toBe(
        WORKFLOW_DEFINE_CAPABILITY,
      );
    }
    // The runner's own transitions need no capability, and no *credential* may request them (only the engine kind can,
    // and no authentication path produces that kind — see `http/caller.ts`).
    for (const transition of ["call", "settle"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].capability, transition).toBeNull();
      expect(WORKFLOW_TRANSITIONS[transition].actors, transition).toEqual(["engine"]);
    }
  });

  it("says who may perform each transition, and applies it", () => {
    // D7 as delivered by L99: an agent may author a draft, while publishing and retiring are still human acts.
    expect(WORKFLOW_TRANSITIONS.author.actors).toEqual(["human", "agent"]);
    for (const transition of ["publish", "retire"] as const) {
      expect(WORKFLOW_TRANSITIONS[transition].actors, transition).toEqual(["human"]);
    }
    // A scoped workflow token may start (A3); an agent may not start, publish, retire or author with a token.
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("workflow-token");
    expect(WORKFLOW_TRANSITIONS.start.actors).toContain("human");
    expect(WORKFLOW_TRANSITIONS.start.actors).not.toContain("agent");
    expect(WORKFLOW_TRANSITIONS.publish.actors).not.toContain("agent");
    expect(WORKFLOW_TRANSITIONS.retire.actors).not.toContain("agent");

    // `mayPerform` is what the **service** calls, so the rule is enforced off the HTTP edge too.
    const human = { kind: "human" as const, id: "admin-1" };
    const agent = { kind: "agent" as const, id: "review-agent" };
    const token = { kind: "workflow-token" as const, id: "tok-1" };
    for (const transition of ["author", "publish", "retire", "start"] as const) {
      expect(mayPerform(transition, human), `${transition} human`).toBe(true);
    }
    expect(mayPerform("author", agent)).toBe(true);
    for (const transition of ["publish", "retire", "start"] as const) {
      expect(mayPerform(transition, agent), `${transition} agent`).toBe(false);
    }
    expect(mayPerform("author", token)).toBe(false);
    expect(mayPerform("start", token)).toBe(true);
    expect(mayPerform("publish", token)).toBe(false);

    // **The engine seam** (RFC-WORKFLOW-006 §7 step 5). The platform may begin work on a version a person already
    // published, and may never make a lifecycle decision: publish/retire list `human` only and author lists
    // `human`/`agent`, so the engine's grant cannot reach one. It also satisfies the runner's own rules (`call`,
    // `settle`), which is what that rule always meant — the engine *is* the runner.
    const engine = { kind: "engine" as const, id: "engine" };
    expect(mayPerform("start", engine)).toBe(true);
    expect(mayPerform("author", engine)).toBe(false);
    expect(mayPerform("publish", engine)).toBe(false);
    expect(mayPerform("retire", engine)).toBe(false);
    expect(mayPerform("call", engine)).toBe(true);
    expect(mayPerform("settle", engine)).toBe(true);
    // ...and the widening is one-directional: no human or token kind gained anything by the engine's grant.
    expect(mayPerform("call", token)).toBe(false);
    expect(mayPerform("settle", token)).toBe(false);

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

  it("never claims a fallback from a version that was never published", () => {
    // The reported bug: publish v1, save a draft v2, withdraw v2. v2 is archived but no run ever executed it, so the
    // start did **not** fall back from v2 — it ran the newest version that was ever published.
    const withdrawnAbove = definitionRow({
      id: "def-2",
      version: 2,
      status: "archived",
      publishedAt: null,
    });
    expect(decideStartTarget([withdrawnAbove, v1])).toEqual({ kind: "startable", definition: v1 });
    // A real retirement above the head is still a fallback, even when a withdrawn draft sits higher than both.
    const withdrawnHighest = definitionRow({
      id: "def-3",
      version: 3,
      status: "archived",
      publishedAt: null,
    });
    expect(decideStartTarget([withdrawnHighest, v2retired, v1])).toEqual({
      kind: "startable",
      definition: v1,
      fallbackFrom: 2,
    });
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

  it("names the reason that actually stopped the name", () => {
    // v1 was published and retired; v2 is a discarded draft. The archive ends at v2, but "withdrawn at v2" would be
    // the wrong story: v1's retirement is why nothing can start.
    const v1retiredPublished = definitionRow({
      id: "def-1",
      version: 1,
      status: "archived",
      publishedAt,
    });
    const v2withdrawn = definitionRow({
      id: "def-2",
      version: 2,
      status: "archived",
      publishedAt: null,
    });
    expect(decideStartTarget([v2withdrawn, v1retiredPublished])).toEqual({
      kind: "retired",
      version: 1,
      withdrawn: false,
    });
  });

  it("distinguishes never-published from absent", () => {
    expect(decideStartTarget([v2draft])).toEqual({ kind: "unpublished" });
    expect(decideStartTarget([])).toEqual({ kind: "missing" });
  });

  it("decides on a version without its document, so a start does not transfer every historical document", () => {
    // `listDefinitionVersions` answers `WorkflowDocumentVersion` (no `document`); the decision must work on that shape.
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
    expect(PUBLISHABLE_DOCUMENT_STATUSES).toBe(WORKFLOW_TRANSITIONS.publish.from);
    expect(RETIRABLE_DOCUMENT_STATUSES).toBe(WORKFLOW_TRANSITIONS.retire.from);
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
  const CALLEE_WORKFLOW = "callee-workflow";
  const caller = (name: string, callee: string, status = "published") =>
    definitionRow({
      id: `def-${name}`,
      workflowId: `workflow-${name}`,
      name,
      version: 1,
      status: status as "published",
      document: {
        name,
        trigger: { event: "order.paid" },
        steps: [
          { id: "call", kind: "workflow", params: { workflowId: callee } },
          { id: "done", kind: "end", params: {} },
        ],
      },
    });

  it("counts a caller only when the version a run would execute calls the callee", () => {
    // A workflow counts once, and only through the version a start would run (the newest startable one). Counting it
    // because an older published version called the callee would over-report: the runs execute the newer document.
    const calling = (id: string, name: string, version: number) =>
      definitionRow({
        id,
        workflowId: `workflow-${name}`,
        name,
        version,
        status: "published",
        document: {
          name,
          trigger: { event: "order.paid" },
          steps: [
            { id: "call", kind: "workflow", params: { workflowId: CALLEE_WORKFLOW } },
            { id: "done", kind: "end", params: {} },
          ],
        },
      });
    const plain = (id: string, name: string, version: number) =>
      definitionRow({
        id,
        workflowId: `workflow-${name}`,
        name,
        version,
        status: "published",
        document: {
          name,
          trigger: { event: "order.paid" },
          steps: [{ id: "done", kind: "end", params: {} }],
        },
      });

    // v1 calls the callee, v2 dropped the call: the runs execute v2, so nothing re-resolves.
    expect(
      publishedCallersOf([calling("d1", "dropped", 1), plain("d2", "dropped", 2)], CALLEE_WORKFLOW),
    ).toEqual({ published: 0, names: [] });
    // v1 was plain, v2 calls it: the runs execute v2, so this workflow is affected.
    expect(
      publishedCallersOf([plain("a1", "added", 1), calling("a2", "added", 2)], CALLEE_WORKFLOW),
    ).toEqual({ published: 1, names: ["added"] });
  });

  it("counts published callers by workflow id, and ignores drafts and the callee itself", () => {
    const rows = [
      caller("parent-a", CALLEE_WORKFLOW),
      caller("parent-b", CALLEE_WORKFLOW),
      caller("parent-draft", CALLEE_WORKFLOW, "draft"),
      caller("parent-other", "other-workflow"),
      definitionRow({
        workflowId: CALLEE_WORKFLOW,
        name: "callee",
        status: "published",
      }),
    ];
    expect(publishedCallersOf(rows, CALLEE_WORKFLOW)).toEqual({
      published: 2,
      names: ["parent-a", "parent-b"],
    });
    expect(publishedCallersOf(rows, "nobody")).toEqual({ published: 0, names: [] });
    // The callee is identified by id: a caller that happens to share its display name is still a caller.
    expect(
      publishedCallersOf([caller("same-label", CALLEE_WORKFLOW)], CALLEE_WORKFLOW).names,
    ).toEqual(["same-label"]);
  });
});
