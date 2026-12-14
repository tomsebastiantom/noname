import type { PreviewCommentDto, PreviewDecisionTrace } from "@noname/contracts/edge";
import { visualEditorShellLabels as LABELS } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PreviewReviewPanel, type PreviewReviewPanelProps } from "./PreviewReviewPanel";

/**
 * A rendered-markup test for the review panel, in the node test environment (the repo's
 * `renderToStaticMarkup` pattern — no DOM needed).
 *
 * It pins what the product promises to the person looking at it: a thread names its anchor and author role,
 * an orphan says the section is gone but can still be resolved, the decision trace states the blocker
 * rather than leaving a promote button unexplained, and the two comment totals are labelled ("this page"
 * vs "this version").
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

function trace(overrides: Partial<PreviewDecisionTrace> = {}): PreviewDecisionTrace {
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
    comments: { open: 2, resolved: 0, carried: 3 },
    timeline: [
      {
        at: "2026-11-30T10:00:00.000Z",
        kind: "changeset_created",
        actor: "Agency member",
        detail: "Launch",
      },
      {
        at: "2026-12-01T10:00:00.000Z",
        kind: "approved",
        actor: "Client reviewer",
        detail: "Revision aaaa1111bbbb",
      },
    ],
    ...overrides,
  };
}

function render(overrides: Partial<PreviewReviewPanelProps> = {}): string {
  return renderToStaticMarkup(
    <PreviewReviewPanel
      snapshotId={SNAPSHOT}
      pageKey="home"
      locale={null}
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
      labels={LABELS}
      defaultOpen
      {...overrides}
    />,
  );
}

describe("the review panel", () => {
  it("stays collapsed by default and labels its count as page-scoped", () => {
    const html = renderToStaticMarkup(
      <PreviewReviewPanel
        snapshotId={SNAPSHOT}
        pageKey="home"
        locale={null}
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
        labels={LABELS}
      />,
    );
    expect(html).toContain("Review");
    // An orphaned thread is still open: the conversation is unfinished, even though its section is gone.
    expect(html).toContain("2 open · 0 resolved · 1 orphaned on this page");
    expect(html).not.toContain("Add comment");
  });

  it("comments on the selected element and lists the thread by anchor with a role, not a raw id", () => {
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
    expect(html).toContain("Agency member");
    expect(html).not.toContain("editor-1");
    expect(html).toContain("Orphaned — Footer › Legacy");
    expect(html).toContain("carried from 11111111");
    // Resolution records a state, not a location: the orphaned thread can be closed. The resolve control
    // must not carry `disabled` (the "Add comment" button is disabled only because the draft is empty).
    expect(html).toContain("Resolve");
    const resolveEnd = html.indexOf(">Resolve</button>");
    const resolveStart = html.lastIndexOf("<button", resolveEnd);
    expect(html.slice(resolveStart, resolveEnd)).not.toMatch(/\sdisabled(?:="")?[\s>]/);
  });

  it("shows the stale blocker and both labelled comment totals", () => {
    const html = render({ trace: trace() });
    expect(html).toContain("Decision trace");
    expect(html).toContain("stale");
    expect(html).toContain("The changeset was republished.");
    expect(html).toContain("Approved revision aaaa1111");
    expect(html).not.toContain("No blocker recorded");
    // Two totals, two labels: the toggle says "on this page", the trace says "On this version".
    expect(html).toContain(
      "On this version: 2 open · 0 resolved · 3 carried from earlier changesets",
    );
    expect(html).toContain("on this page");
  });

  it("does not print a revision on a change-request step", () => {
    const html = render({
      trace: trace({
        revision: { approvedFingerprint: null, currentFingerprint: "cccc2222", matches: false },
        verdict: {
          shareId: "share-1",
          state: "changes_requested",
          decision: "changes_requested",
          decidedAt: "2026-12-01T10:00:00.000Z",
          stale: false,
          issuedBy: "editor-1",
        },
        promotion: {
          allowed: false,
          blockers: [{ code: "changes_requested", message: "The reviewer asked for changes." }],
          promotedAt: null,
        },
        timeline: [
          {
            at: "2026-12-01T10:00:00.000Z",
            kind: "changes_requested",
            actor: "Client reviewer",
            detail: "No approval revision: the reviewer asked for changes.",
          },
        ],
      }),
    });
    expect(html).toContain("Changes requested");
    expect(html).not.toContain("rev unknown");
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
