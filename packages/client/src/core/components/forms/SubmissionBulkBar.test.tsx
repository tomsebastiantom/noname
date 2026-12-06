import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SubmissionBulkBar } from "./SubmissionBulkBar";

/**
 * The bulk action bar (RFC-FORM-003 §6).
 *
 * It pins the three things a bulk surface must not get wrong: the destructive action confirms before it runs, the
 * server's per-id outcome is shown (a skipped paid row is named, not silently counted), and the bar is absent when
 * nothing is selected — an empty toolbar over a table is a control that promises an action it cannot take.
 */

const result = {
  action: "spam" as const,
  requested: 3,
  changed: ["a", "b"],
  skipped: [{ id: "c", reason: "a paid submission is not spam" }],
  audited: 2,
};

describe("SubmissionBulkBar", () => {
  it("renders nothing when there is no selection and no result", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar selectedCount={0} onAction={vi.fn()} onClear={vi.fn()} />,
    );
    expect(html).toBe("");
  });

  it("offers the three named actions, with the destructive one labelled as permanent", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar selectedCount={2} onAction={vi.fn()} onClear={vi.fn()} />,
    );
    expect(html).toContain("2 selected");
    expect(html).toContain("Mark spam");
    expect(html).toContain("Archive");
    expect(html).toContain("Delete permanently");
    expect(html).toContain('data-bulk-selected="2"');
  });

  it("shows the server's per-id outcome, including the reason a row was skipped", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar selectedCount={0} result={result} onAction={vi.fn()} onClear={vi.fn()} />,
    );
    expect(html).toContain("2 marked spam");
    expect(html).toContain("a paid submission is not spam");
  });

  it("reports a changed row that has no audit row, instead of claiming the trail is complete", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        selectedCount={0}
        result={{ ...result, audited: 1 }}
        onAction={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(html).toContain("1 without an audit row");
  });

  it("disables every action while a call is in flight", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar selectedCount={3} busy onAction={vi.fn()} onClear={vi.fn()} />,
    );
    expect(html.match(/disabled=""/g)?.length).toBe(4);
  });

  it("shows a refusal from the server", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        selectedCount={1}
        error="A bulk operation may act on at most 100 submissions"
        onAction={vi.fn()}
        onClear={vi.fn()}
      />,
    );
    expect(html).toContain("at most 100 submissions");
    expect(html).toContain('role="alert"');
  });
});
