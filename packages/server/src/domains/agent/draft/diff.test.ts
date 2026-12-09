import { describe, expect, it } from "vitest";
import {
  AGENT_DRAFT_DIFF_CAP,
  buildAgentDraftDiff,
  canonicalJson,
  diffAgentDraftValues,
  hashAgentDraftValue,
} from "./diff";

/**
 * The review diff (F1).
 *
 * These cases fail on `13b0ca44` because the module does not exist there: no agent-authored change had a review
 * surface at all. They pin the three properties the apply gate depends on — deterministic paths, a canonical hash
 * that ignores key order, and drift that is detected when the live target moves.
 */
describe("diffAgentDraftValues", () => {
  it("names every added, removed and changed leaf by path", () => {
    const before = { title: "Old", draft: true, gone: 1 };
    const after = { title: "New", draft: true, added: { deep: "x" } };

    const { entries, truncated } = diffAgentDraftValues(before, after);

    expect(truncated).toBe(false);
    expect(entries).toEqual(
      expect.arrayContaining([
        { path: "$.title", change: "changed", before: "Old", after: "New" },
        { path: "$.gone", change: "removed", before: 1, after: null },
        // A wholly new subtree is one entry at its root, not one per leaf under it.
        { path: "$.added", change: "added", before: null, after: { deep: "x" } },
      ]),
    );
    // The unchanged leaf is not noise in the review.
    expect(entries.some((entry) => entry.path === "$.draft")).toBe(false);
  });

  it("diffs arrays per index, so one edited block is one entry", () => {
    const { entries } = diffAgentDraftValues(
      { blocks: [{ text: "a" }, { text: "b" }] },
      { blocks: [{ text: "a" }, { text: "c" }, { text: "d" }] },
    );

    expect(entries).toEqual([
      { path: "$.blocks[1].text", change: "changed", before: "b", after: "c" },
      { path: "$.blocks[2]", change: "added", before: null, after: { text: "d" } },
    ]);
  });

  it("stops at the entry cap but says it did", () => {
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (let index = 0; index < AGENT_DRAFT_DIFF_CAP + 5; index += 1) after[`k${index}`] = index;

    const { entries, truncated } = diffAgentDraftValues(before, after);

    expect(entries).toHaveLength(AGENT_DRAFT_DIFF_CAP);
    expect(truncated).toBe(true);
  });
});

describe("canonical hash", () => {
  it("is stable across key order, so a stored base hash is comparable", () => {
    expect(canonicalJson({ a: 1, b: { c: 2, d: 3 } })).toBe(
      canonicalJson({ b: { d: 3, c: 2 }, a: 1 }),
    );
    expect(hashAgentDraftValue({ a: 1, b: 2 })).toBe(hashAgentDraftValue({ b: 2, a: 1 }));
  });
});

describe("buildAgentDraftDiff", () => {
  it("marks a proposal as drifted when the live value changed after it was written", () => {
    const base = { spec: { title: "A" } };
    const storedHash = hashAgentDraftValue(base);

    const fresh = buildAgentDraftDiff({
      base,
      proposed: { spec: { title: "B" } },
      baseHash: storedHash,
    });
    expect(fresh.drifted).toBe(false);
    expect(fresh.hasBase).toBe(true);
    expect(fresh.entries).toEqual([
      { path: "$.spec.title", change: "changed", before: "A", after: "B" },
    ]);

    const moved = buildAgentDraftDiff({
      base: { spec: { title: "A (edited by someone else)" } },
      proposed: { spec: { title: "B" } },
      baseHash: storedHash,
    });
    expect(moved.drifted).toBe(true);
    expect(moved.currentHash).not.toBe(storedHash);
  });

  it("treats a create whose target now exists as drift, and a missing target as drift", () => {
    // An aggregate draft had no base; someone defined it in the meantime.
    expect(
      buildAgentDraftDiff({
        base: { name: "flow" },
        proposed: { name: "flow" },
        baseHash: null,
      }).drifted,
    ).toBe(true);

    // A draft based on a document that has since been deleted.
    expect(
      buildAgentDraftDiff({
        base: null,
        proposed: { spec: {} },
        baseHash: hashAgentDraftValue({ spec: { title: "old" } }),
      }).drifted,
    ).toBe(true);
  });

  it("does not drift when a create is still new", () => {
    const diff = buildAgentDraftDiff({ base: null, proposed: { name: "new" }, baseHash: null });
    expect(diff).toMatchObject({
      hasBase: false,
      drifted: false,
      baseHash: null,
      currentHash: null,
    });
    expect(diff.entries.length).toBe(1);
  });
});
