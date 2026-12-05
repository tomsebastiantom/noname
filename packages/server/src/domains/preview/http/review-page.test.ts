import { describe, expect, it } from "vitest";
import { renderReviewError, renderReviewPage } from "./review-page";

/**
 * The reviewer's page is server-rendered into HTML, so every interpolated value is an injection surface:
 * the share path comes from the editor's request, and the audience key and locale come from whichever row
 * the link names. `escapeHtml` is the only thing standing between that and stored markup.
 */
describe("review page", () => {
  const status = {
    shareId: "share-1",
    state: "pending" as const,
    stale: false,
    expiresAt: "2026-12-19T00:00:00.000Z",
    snapshotId: "7f9ecf82-e3be-4fca-a3e7-4ccae491a530",
    audienceKey: "vip",
    locale: "fr",
    decision: null,
    decidedAt: null,
  };

  function page(overrides: Partial<Parameters<typeof renderReviewPage>[0]> = {}) {
    return renderReviewPage({
      record: { snapshotId: status.snapshotId, audienceKey: "vip", locale: "fr", path: "/" },
      status,
      approvalPath: "/api/preview/share/token/approval",
      commentsPath: "/api/preview/share/token/comments",
      commentsEnabled: true,
      comments: [],
      ...overrides,
    });
  }

  it("escapes a path an editor could have typed into markup", () => {
    const html = page({
      record: {
        snapshotId: status.snapshotId,
        audienceKey: null,
        locale: null,
        path: '/<script>alert("x")</script>',
      },
    });
    expect(html).toContain("&lt;script&gt;");
    expect(html).not.toContain("<script>alert");
  });

  it("shows the state, the changeset and both decisions", () => {
    const html = page();
    expect(html).toContain("Waiting for review");
    expect(html).toContain("7f9ecf82");
    expect(html).toContain('value="approved"');
    expect(html).toContain('value="changes_requested"');
    expect(html).toContain('action="/api/preview/share/token/approval"');
    // Never indexable, never a referrer leak target.
    expect(html).toContain('name="robots" content="noindex');
  });

  it("says stale out loud when the changeset moved under the approval", () => {
    const html = page({
      status: { ...status, state: "approved", decision: "approved", stale: true },
    });
    expect(html).toContain("republished after it was approved");
  });

  it("shows the version's notes with a comment form, escaping the bodies", () => {
    const html = page({
      comments: [
        {
          id: "c1",
          body: '<img src=x onerror="alert(1)">',
          authorKind: "reviewer",
          createdAt: "2026-12-01T10:00:00.000Z",
          resolvedAt: null,
          elementPath: null,
          orphaned: false,
        },
      ],
    });
    expect(html).toContain("Comments on this version");
    expect(html).toContain("Post comment");
    expect(html).toContain('action="/api/preview/share/token/comments"');
    expect(html).toContain("&lt;img");
    expect(html).not.toContain("<img src=x");
  });

  it("shows section threads read-only with their anchor, and marks orphans", () => {
    const html = page({
      comments: [
        {
          id: "c1",
          body: "Headline is too long",
          authorKind: "member",
          createdAt: "2026-12-01T10:00:00.000Z",
          resolvedAt: null,
          elementPath: "Header › Heading",
          orphaned: false,
        },
        {
          id: "c2",
          body: "Old section",
          authorKind: "reviewer",
          createdAt: "2026-12-01T11:00:00.000Z",
          resolvedAt: null,
          elementPath: null,
          orphaned: true,
        },
      ],
    });
    // The reviewer sees what they are approving against, and cannot resolve it.
    expect(html).toContain("Header › Heading");
    expect(html).toContain("Section no longer in this version");
    expect(html).toContain("orphaned");
    expect(html).not.toContain("Resolve");
  });

  it("hides the form when the deployment has no comment store", () => {
    const html = page({ commentsEnabled: false });
    expect(html).toContain("Commenting is not available on this deployment.");
    expect(html).not.toContain("Post comment");
  });

  it("marks a resolved note so the reader knows the thread is closed", () => {
    const html = page({
      comments: [
        {
          id: "c1",
          body: "Done",
          authorKind: "member",
          createdAt: "2026-12-01T10:00:00.000Z",
          resolvedAt: "2026-12-02T10:00:00.000Z",
          elementPath: null,
          orphaned: false,
        },
      ],
    });
    expect(html).toContain('class="resolved"');
    expect(html).toContain("resolved");
    expect(html).toContain("Agency");
  });

  it("renders an error page with the status in it", () => {
    const html = renderReviewError(410, "This review link has expired", "Time-limited.");
    expect(html).toContain("410");
    expect(html).toContain("This review link has expired");
  });
});
