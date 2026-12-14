import type { PreviewCommentDto, PreviewDecisionTrace } from "@noname/contracts/edge";
import { visualEditorShellLabels as labels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  commentAnchorLabel,
  commentAuthorLabel,
  commentCounts,
  commentState,
  formatTraceTime,
  groupComments,
  shortRevision,
  traceBlockers,
  traceCommentSummary,
  traceHeadline,
  traceRevisionLabel,
  traceStepLabel,
} from "./review-model";

/**
 * The panel's decisions, without a DOM.
 *
 * These fail on `8083e99b` — the module does not exist — and the interesting ones are the precedence rules
 * a naive implementation gets wrong: a resolved thread is not re-opened because its element disappeared,
 * an orphan keeps its last known path, and a stale approval is never described as ready to promote.
 */

function comment(overrides: Partial<PreviewCommentDto> = {}): PreviewCommentDto {
  return {
    id: "c1",
    snapshotId: "snap-1",
    pageKey: "home",
    elementId: "hero",
    elementPath: "Header › Hero",
    locale: null,
    body: "Tighten the headline",
    authorKind: "member",
    authorId: "editor-1",
    createdAt: "2026-12-01T10:00:00.000Z",
    resolvedAt: null,
    resolvedBy: null,
    orphaned: false,
    carriedFromSnapshotId: null,
    ...overrides,
  };
}

function trace(overrides: Partial<PreviewDecisionTrace> = {}): PreviewDecisionTrace {
  return {
    changeset: {
      id: "snap-1",
      label: "Launch",
      state: "open",
      createdBy: "editor-1",
      createdAt: "2026-11-30T10:00:00.000Z",
      promotedAt: null,
    },
    revision: {
      approvedFingerprint: "abcdef0123456789",
      currentFingerprint: "abcdef0123456789",
      matches: true,
    },
    verdict: {
      shareId: "share-1",
      state: "approved",
      decision: "approved",
      decidedAt: "2026-12-01T10:00:00.000Z",
      stale: false,
      issuedBy: "editor-1",
    },
    reviews: [],
    promotion: { allowed: true, blockers: [], promotedAt: null },
    comments: { open: 1, resolved: 0, carried: 0 },
    timeline: [
      {
        at: "2026-11-30T10:00:00.000Z",
        kind: "changeset_created",
        actor: "editor-1",
        detail: "Launch",
      },
      {
        at: "2026-12-01T10:00:00.000Z",
        kind: "approved",
        actor: "Client reviewer",
        detail: "Revision abcdef012345",
      },
    ],
    ...overrides,
  };
}

describe("comment state", () => {
  it("treats a resolved thread as resolved even when its element is gone", () => {
    // Re-opening a closed thread because the page changed would undo a decision nobody reversed.
    expect(commentState(comment({ resolvedAt: "2026-12-02T00:00:00.000Z", orphaned: true }))).toBe(
      "resolved",
    );
    expect(commentState(comment({ orphaned: true }))).toBe("orphaned");
    expect(commentState(comment())).toBe("open");
  });

  it("names an anchor and never leaves a thread unlabelled", () => {
    expect(commentAnchorLabel(comment(), labels)).toBe("Header › Hero");
    expect(commentAnchorLabel(comment({ elementPath: null }), labels)).toBe("hero");
    expect(commentAnchorLabel(comment({ elementPath: null, elementId: null }), labels)).toBe(
      "Whole version",
    );
    expect(commentAuthorLabel(comment(), labels)).toBe("Agency member");
    expect(
      commentAuthorLabel(comment({ authorKind: "reviewer", authorId: "share:abc" }), labels),
    ).toBe("Client reviewer");
  });

  it("groups by anchor and puts orphans last, keeping their last known path", () => {
    const groups = groupComments(
      [
        comment({ id: "a", elementId: null, elementPath: null }),
        comment({ id: "b", elementId: "hero" }),
        comment({ id: "c", elementId: "legacy", elementPath: "Footer › Legacy", orphaned: true }),
        comment({ id: "d", elementId: "hero" }),
      ],
      labels,
    );
    expect(groups.map((group) => group.key)).toEqual(["version", "element:hero", "orphaned"]);
    expect(groups[1]?.comments.map((entry) => entry.id)).toEqual(["b", "d"]);
    expect(groups[2]?.label).toBe("Orphaned — Footer › Legacy");
  });

  it("counts open, resolved and orphaned without double counting", () => {
    const counts = commentCounts([
      comment(),
      comment({ id: "b", orphaned: true }),
      comment({ id: "c", resolvedAt: "2026-12-02T00:00:00.000Z" }),
    ]);
    expect(counts).toEqual({ open: 2, resolved: 1, orphaned: 1 });
  });
});

describe("decision trace reading", () => {
  it("describes an approval with the revision it was taken at", () => {
    expect(traceHeadline(trace(), labels)).toBe(
      "Approved at revision abcdef01 — ready to promote.",
    );
    expect(traceRevisionLabel(trace(), labels)).toContain("Approved revision abcdef01");
    expect(traceBlockers(trace())).toEqual([]);
    expect(shortRevision("abcdef0123456789", labels)).toBe("abcdef01");
    expect(shortRevision(null, labels)).toBe("unknown");
  });

  it("never calls a stale approval ready", () => {
    const stale = trace({
      revision: {
        approvedFingerprint: "aaaa1111",
        currentFingerprint: "bbbb2222",
        matches: false,
      },
      verdict: {
        shareId: "share-1",
        state: "approved",
        decision: "approved",
        decidedAt: "2026-12-01T10:00:00.000Z",
        stale: true,
        issuedBy: "editor-1",
      },
      promotion: {
        allowed: false,
        blockers: [{ code: "stale_approval", message: "The changeset was republished." }],
        promotedAt: null,
      },
    });
    expect(traceHeadline(stale, labels)).toContain("stale");
    expect(traceHeadline(stale, labels)).not.toContain("ready");
    expect(traceBlockers(stale)).toEqual(["The changeset was republished."]);
  });

  it("reports the other end states: no decision, changes requested, promoted, discarded", () => {
    expect(traceHeadline(trace({ verdict: null }), labels)).toContain("No reviewer has decided");
    expect(
      traceHeadline(
        trace({
          verdict: {
            shareId: "share-1",
            state: "changes_requested",
            decision: "changes_requested",
            decidedAt: "2026-12-01T10:00:00.000Z",
            stale: false,
            issuedBy: "editor-1",
          },
        }),
        labels,
      ),
    ).toContain("asked for changes");
    expect(
      traceHeadline(
        trace({
          changeset: {
            id: "snap-1",
            label: "Launch",
            state: "promoted",
            createdBy: "editor-1",
            createdAt: "2026-11-30T10:00:00.000Z",
            promotedAt: "2026-12-02T09:30:00.000Z",
          },
        }),
        labels,
      ),
    ).toBe("Promoted to live on 2026-12-02 09:30 UTC.");
    expect(
      traceHeadline(
        trace({
          changeset: {
            id: "snap-1",
            label: "Launch",
            state: "discarded",
            createdBy: "editor-1",
            createdAt: "2026-11-30T10:00:00.000Z",
            promotedAt: null,
          },
        }),
        labels,
      ),
    ).toContain("discarded");
  });

  it("labels every timeline kind the contract can carry, and formats a UTC instant", () => {
    const kinds = [
      "changeset_created",
      "share_issued",
      "share_viewed",
      "approved",
      "changes_requested",
      "share_revoked",
      "comment_added",
      "comment_resolved",
      "changeset_promoted",
    ] as const;
    for (const kind of kinds) {
      expect(
        traceStepLabel({ at: "2026-12-01T10:00:00.000Z", kind, actor: "x", detail: null }, labels),
      ).toBeTruthy();
    }
    expect(
      traceStepLabel(
        {
          at: "2026-12-01T10:00:00.000Z",
          kind: "changeset_promoted",
          actor: "x",
          detail: null,
        },
        labels,
      ),
    ).toBe("Promoted to live");
    expect(formatTraceTime("2026-12-01T10:00:00.000Z", labels)).toBe("2026-12-01 10:00 UTC");
  });

  it("reports the changeset-wide comment totals, including carried threads", () => {
    // The panel's toggle counts this page; the trace counts the version. The label says which is which.
    expect(traceCommentSummary(trace(), labels)).toBe("1 open · 0 resolved");
    expect(
      traceCommentSummary(trace({ comments: { open: 2, resolved: 1, carried: 3 } }), labels),
    ).toBe("2 open · 1 resolved · 3 carried from earlier changesets");
  });

  it("keeps the version-scope label distinct from the page-scope one", () => {
    // A regression here is a reader being told two totals contradict each other.
    const traceText = traceCommentSummary(
      trace({ comments: { open: 2, resolved: 0, carried: 1 } }),
      labels,
    );
    expect(traceText).toContain("carried");
    expect(traceText).not.toContain("this page");
  });
});
