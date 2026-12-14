import { submissionBulkBarLabels } from "@noname/layout-defaults";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { SubmissionBulkBar } from "./SubmissionBulkBar";

/**
 * The bulk action bar (RFC-FORM-003 §6).
 *
 * It pins the things a bulk surface must not get wrong: the destructive action confirms before it runs and says what
 * a forced delete records, the server's per-id outcome is shown (a skipped paid row is named, not silently counted),
 * the label controls exist with their own outcome wording, and the bar is absent when nothing is selected — an empty
 * toolbar over a table is a control that promises an action it cannot take.
 */

const result = {
  action: "spam" as const,
  requested: 3,
  changed: ["a", "b"],
  skipped: [{ id: "c", reason: "a paid submission is not spam" }],
  audited: 2,
};

/** The two callbacks the bar always needs; the tests that care override them. */
const callbacks = { onTag: vi.fn(), onForceDelete: vi.fn() };

describe("SubmissionBulkBar", () => {
  it("renders nothing when there is no selection and no result", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={0}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toBe("");
  });

  it("offers the named actions, with the destructive one labelled as permanent", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={2}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("2 selected");
    expect(html).toContain("Mark spam");
    expect(html).toContain("Archive");
    expect(html).toContain("Delete permanently");
    expect(html).toContain('data-bulk-selected="2"');
  });

  it("offers tag and untag, and the forced delete as an explicit settlement decision", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={2}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("Tag selection");
    expect(html).toContain(">Tag<");
    expect(html).toContain(">Untag<");
    // The checkbox is the decision, not a hidden default: a paid row's delete is refused without it.
    expect(html).toContain("include paid responses");
    expect(html).toContain("data-bulk-tags");
  });

  it("shows the server's per-id outcome, including the reason a row was skipped", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={0}
        result={result}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("2 marked spam");
    expect(html).toContain("a paid submission is not spam");
  });

  it("names a label outcome as tagging, not as a generic change", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={0}
        result={{ action: "tag", requested: 2, changed: ["a", "b"], skipped: [], audited: 2 }}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("2 tagged");
  });

  it("reports a changed row that has no audit row, instead of claiming the trail is complete", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={0}
        result={{ ...result, audited: 1 }}
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("1 without an audit row");
  });

  it("disables every action while a call is in flight", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={3}
        busy
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    // spam + archive + delete + clear (4) and the two label buttons (2). The force checkbox is disabled too — that is
    // the input's own attribute, so it is counted here as the seventh.
    expect(html.match(/disabled=""/g)?.length).toBe(7);
  });

  it("shows a refusal from the server", () => {
    const html = renderToStaticMarkup(
      <SubmissionBulkBar
        labels={submissionBulkBarLabels}
        selectedCount={1}
        error="A bulk operation may act on at most 100 submissions"
        onAction={vi.fn()}
        onClear={vi.fn()}
        {...callbacks}
      />,
    );
    expect(html).toContain("at most 100 submissions");
    expect(html).toContain('role="alert"');
  });
});
