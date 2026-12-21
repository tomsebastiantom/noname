import { describe, expect, it } from "vitest";
import type { AgentDraftDiff } from "../../../auth/agents";
import {
  draftChangeCounts,
  draftDiffRows,
  draftDriftState,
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
