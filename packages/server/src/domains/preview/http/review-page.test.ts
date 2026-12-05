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

  it("renders an error page with the status in it", () => {
    const html = renderReviewError(410, "This review link has expired", "Time-limited.");
    expect(html).toContain("410");
    expect(html).toContain("This review link has expired");
  });
});
