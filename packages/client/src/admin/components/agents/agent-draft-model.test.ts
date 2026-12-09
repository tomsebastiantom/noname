import { describe, expect, it } from "vitest";
import type { AgentDraft, AgentDraftDiff } from "../../../auth/agents";
import {
  draftActionState,
  draftAgentLabel,
  draftChangeCounts,
  draftDiffRows,
  draftDriftState,
  draftListDriftState,
  formatDiffValue,
} from "./agent-draft-model";

/**
 * F4 G7 acceptance: the reviewer's read of a draft is the diff, so the diff's shape decides what is safe to do next.
 * These cases pin the three states the panel must never blur — a new value, an unchanged base, a drifted base — and the
 * action set each one allows.
 */

function diff(overrides: Partial<AgentDraftDiff> = {}): AgentDraftDiff {
  return {
    hasBase: true,
    baseHash: "base-hash",
    currentHash: "base-hash",
    drifted: false,
    entries: [],
    truncated: false,
    ...overrides,
  };
}

function draft(overrides: Partial<AgentDraft> = {}): AgentDraft {
  return {
    id: "draft-1",
    orgId: "org-1",
    taskId: "task-1",
    registeredAgentId: "agent-1",
    agentType: "site_builder",
    kind: "content",
    status: "draft",
    summary: "Add a French hero",
    payload: {},
    baseHash: null,
    appliedRef: null,
    createdBy: null,
    approvedBy: null,
    appliedBy: null,
    rejectedBy: null,
    createdAt: "2026-12-09T00:00:00.000Z",
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("draftDriftState", () => {
  it("is unknown before the detail read (the list route carries no diff)", () => {
    expect(draftDriftState(null)).toBe("unknown");
    expect(draftDriftState(undefined)).toBe("unknown");
  });

  it("distinguishes a create from a live comparison", () => {
    expect(draftDriftState(diff({ hasBase: false, baseHash: null }))).toBe("new");
    expect(draftDriftState(diff())).toBe("current");
    expect(draftDriftState(diff({ drifted: true, currentHash: "moved" }))).toBe("drifted");
  });
});

describe("draftListDriftState (the queue row)", () => {
  it("knows a create from the list row: a null baseHash means there is no live value to drift from", () => {
    expect(draftListDriftState(draft({ baseHash: null }))).toBe("new");
  });

  it("does not claim a drift state the list read cannot compute", () => {
    // DEF-WALKH-2: the list DTO carries no diff, so a row with a base hash can only say "open to inspect".
    expect(draftListDriftState(draft({ baseHash: "base-hash" }))).toBe("unknown");
  });

  it("uses the detail diff when the row carries one, so the same function cannot contradict the review panel", () => {
    expect(draftListDriftState(draft({ baseHash: "base-hash", diff: diff() }))).toBe("current");
    expect(
      draftListDriftState(draft({ baseHash: "base-hash", diff: diff({ drifted: true }) })),
    ).toBe("drifted");
    expect(draftListDriftState(draft({ baseHash: null, diff: diff({ hasBase: false }) }))).toBe(
      "new",
    );
  });
});

describe("formatDiffValue", () => {
  it("keeps text readable and renders structure as JSON", () => {
    expect(formatDiffValue("Spring promo")).toBe("Spring promo");
    expect(formatDiffValue(42)).toBe("42");
    expect(formatDiffValue({ variant: "h1" })).toBe('{"variant":"h1"}');
    expect(formatDiffValue(["a", "b"])).toBe('["a","b"]');
  });

  it("renders the diff's own edge values instead of an empty cell", () => {
    expect(formatDiffValue(null)).toBe("null");
    expect(formatDiffValue(undefined)).toBe("undefined");
  });
});

describe("draftDiffRows", () => {
  it("maps every entry, including strings", () => {
    const rows = draftDiffRows([
      {
        path: "spec.elements.hero.props.content",
        change: "changed",
        before: "Hi",
        after: "Bonjour",
      },
      { path: "spec.elements.cta", change: "added", before: undefined, after: { type: "Button" } },
    ]);
    expect(rows).toEqual([
      {
        path: "spec.elements.hero.props.content",
        change: "changed",
        before: "Hi",
        after: "Bonjour",
      },
      {
        path: "spec.elements.cta",
        change: "added",
        before: "undefined",
        after: '{"type":"Button"}',
      },
    ]);
  });

  it("answers an empty list when there is no diff", () => {
    expect(draftDiffRows(null)).toEqual([]);
    expect(draftDiffRows(undefined)).toEqual([]);
  });
});

describe("draftChangeCounts", () => {
  it("counts each change kind", () => {
    expect(
      draftChangeCounts([
        { path: "a", change: "added", before: null, after: 1 },
        { path: "b", change: "removed", before: 1, after: null },
        { path: "c", change: "changed", before: 1, after: 2 },
        { path: "d", change: "changed", before: 2, after: 3 },
      ]),
    ).toEqual({ added: 1, removed: 1, changed: 2 });
  });
});

describe("draftActionState", () => {
  it("offers approve/reject on a pending draft, never apply", () => {
    expect(draftActionState(draft({ status: "draft", diff: diff() }))).toEqual({
      canApprove: true,
      canApply: false,
      canReject: true,
      blockedByDrift: false,
    });
  });

  it("offers apply only on an approved, undrifted draft", () => {
    expect(draftActionState(draft({ status: "approved", diff: diff() }))).toEqual({
      canApprove: false,
      canApply: true,
      canReject: true,
      blockedByDrift: false,
    });
  });

  it("names drift as the reason apply is withheld", () => {
    expect(draftActionState(draft({ status: "approved", diff: diff({ drifted: true }) }))).toEqual({
      canApprove: false,
      canApply: false,
      canReject: true,
      blockedByDrift: true,
    });
  });

  it("offers nothing on a draft that already left the queue", () => {
    for (const status of ["applied", "rejected"] as const) {
      expect(draftActionState(draft({ status }))).toEqual({
        canApprove: false,
        canApply: false,
        canReject: false,
        blockedByDrift: false,
      });
    }
  });
});

describe("draftAgentLabel", () => {
  it("uses the catalogue's label for a typed draft", () => {
    expect(draftAgentLabel(draft({ agentType: "site_builder" }))).toBe("Site builder agent");
    expect(draftAgentLabel(draft({ agentType: "analyst" }))).toBe("Analyst agent");
  });

  it("answers null for an untyped or unknown type, so the panel falls back to the raw id", () => {
    expect(draftAgentLabel(draft({ agentType: null }))).toBeNull();
    expect(draftAgentLabel(draft({ agentType: "not_a_catalogue_type" }))).toBeNull();
  });
});
