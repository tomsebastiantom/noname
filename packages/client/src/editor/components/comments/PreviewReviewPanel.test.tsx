import type { PreviewCommentDto, PreviewDecisionTrace } from "@noname/contracts/edge";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewReviewPanel, type PreviewReviewPanelProps } from "./PreviewReviewPanel";

/**
 * A rendered-markup test for the review panel, in the node test environment (the repo's
 * `renderToStaticMarkup` pattern — no DOM needed).
 *
 * It pins what the product promises to the person looking at it: a thread names its anchor, an orphan says
 * the section is gone, the decision trace states the blocker rather than leaving a promote button
 * unexplained, and no changeset shows instructions instead of a form.
 */

const SNAPSHOT = "7f9ecf82-e3be-4fca-a3e7-4ccae491a530";

function comment(overrides: Partial<PreviewCommentDto> = {}): PreviewCommentDto {
  return {
    id: "c1",
    snapshotId: SNAPSHOT,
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

function trace(): PreviewDecisionTrace {
  return {
    changeset: {
      id: SNAPSHOT,
      label: "Launch",
      state: "open",
      createdBy: "editor-1",
      createdAt: "2026-11-30T10:00:00.000Z",
      promotedAt: null,
    },
    revision: {
      approvedFingerprint: "aaaa1111bbbb",
      currentFingerprint: "cccc2222dddd",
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
    reviews: [],
    promotion: {
      allowed: false,
      blockers: [{ code: "stale_approval", message: "The changeset was republished." }],
      promotedAt: null,
    },
    comments: { open: 2, resolved: 0 },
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
        detail: "Revision aaaa1111bbbb",
      },
    ],
  };
}

function render(overrides: Partial<PreviewReviewPanelProps> = {}): string {
  return renderToStaticMarkup(
    <PreviewReviewPanel
      snapshotId={SNAPSHOT}
      selectedElementId="hero"
      comments={[]}
      trace={null}
      loading={false}
      busy={false}
      error={null}
      notice={null}
      onAdd={() => undefined}
      onResolve={() => undefined}
      onRefresh={() => undefined}
      defaultOpen
      {...overrides}
    />,
  );
}

describe("the review panel", () => {
  it("stays collapsed by default and states the counts in the toggle row", () => {
    const html = renderToStaticMarkup(
      <PreviewReviewPanel
        snapshotId={SNAPSHOT}
        selectedElementId={null}
        comments={[comment(), comment({ id: "c2", orphaned: true })]}
        trace={null}
        loading={false}
        busy={false}
        error={null}
        notice={null}
        onAdd={() => undefined}
        onResolve={() => undefined}
        onRefresh={() => undefined}
      />,
    );
    expect(html).toContain("Review");
    // An orphaned thread is still open: the conversation is unfinished, even though its section is gone.
    expect(html).toContain("2 open · 0 resolved · 1 orphaned");
    // Collapsed means the textarea is not rendered — the canvas keeps its height.
    expect(html).not.toContain("Add comment");
  });

  it("comments on the selected element and lists the thread by anchor", () => {
    const html = render({
      comments: [
        comment(),
        comment({
          id: "c2",
          elementId: "legacy",
          elementPath: "Footer › Legacy",
          orphaned: true,
          carriedFromSnapshotId: "11111111-1111-4111-8111-111111111111",
        }),
      ],
      trace: trace(),
    });
    expect(html).toContain("Comment on hero");
    expect(html).toContain("Add comment");
    expect(html).toContain("Header › Hero");
    expect(html).toContain("Tighten the headline");
    expect(html).toContain("Orphaned — Footer › Legacy");
    expect(html).toContain("carried from 11111111");
    expect(html).toContain("Resolve");
  });

  it("shows the stale blocker instead of a ready-to-promote claim", () => {
    const html = render({ trace: trace() });
    expect(html).toContain("Decision trace");
    expect(html).toContain("stale");
    expect(html).toContain("The changeset was republished.");
    expect(html).toContain("Approved revision aaaa1111");
    expect(html).not.toContain("No blocker recorded");
    // The timeline is readable: kind, time and who.
    expect(html).toContain("Approved");
    expect(html).toContain("Client reviewer");
  });

  it("says there is nothing to review when no changeset is selected", () => {
    const html = render({ snapshotId: null });
    expect(html).toContain("Publish to preview and choose a changeset");
    expect(html).not.toContain("Add comment");
  });

  it("surfaces a load or write error and never swallows it", () => {
    const html = render({ error: "Could not load the review" });
    expect(html).toContain('role="alert"');
    expect(html).toContain("Could not load the review");
  });
});
