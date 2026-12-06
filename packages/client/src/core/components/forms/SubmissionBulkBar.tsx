import type { FormSubmissionBulkActionDto, FormSubmissionBulkResultDto } from "@noname/contracts";
import { Button } from "../../../components/ui/button";

/**
 * The bulk action bar (RFC-FORM-003 §6 "select → mark spam / delete").
 *
 * Three actions, and the wording carries the consequence because the actions differ in exactly one way an operator
 * must not have to guess:
 *
 * - **Mark spam** — the row stays, labelled; it leaves the audience and contact-export paths.
 * - **Archive** — hidden from the working list, kept with its files until retention.
 * - **Delete permanently** — the row and its files go now; the button is destructive and confirms first.
 *
 * The bar renders the server's per-id outcome verbatim: a skipped row (a paid submission is not spam, another form's
 * row) is named with its reason instead of being folded into a count.
 */
export interface SubmissionBulkBarProps {
  selectedCount: number;
  busy?: boolean;
  /** The last call's outcome, shown until the next one. */
  result?: FormSubmissionBulkResultDto | null;
  error?: string | null;
  onAction: (action: FormSubmissionBulkActionDto) => void;
  onClear: () => void;
}

export function SubmissionBulkBar({
  selectedCount,
  busy,
  result,
  error,
  onAction,
  onClear,
}: Readonly<SubmissionBulkBarProps>) {
  if (selectedCount === 0 && !result && !error) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
      data-bulk-bar
      data-bulk-selected={selectedCount}
    >
      <span className="font-medium">
        {selectedCount === 0 ? "No rows selected" : `${selectedCount} selected`}
      </span>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || busy}
        onClick={() => onAction("spam")}
      >
        Mark spam
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={selectedCount === 0 || busy}
        onClick={() => onAction("archive")}
      >
        Archive
      </Button>
      <Button
        size="sm"
        variant="destructive"
        disabled={selectedCount === 0 || busy}
        onClick={() => {
          // Irreversible: the confirm is part of the control, not a follow-up the operator can click past.
          if (
            typeof window === "undefined" ||
            window.confirm(
              `Delete ${selectedCount} submission${selectedCount === 1 ? "" : "s"} permanently? The rows and their files are removed now; this cannot be undone.`,
            )
          ) {
            onAction("delete");
          }
        }}
      >
        Delete permanently
      </Button>
      {selectedCount > 0 ? (
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
          Clear
        </Button>
      ) : null}

      {result ? (
        <p className="basis-full text-xs" role="status" data-bulk-result={result.action}>
          {result.changed.length}{" "}
          {result.action === "delete"
            ? "deleted"
            : result.action === "spam"
              ? "marked spam"
              : "archived"}
          {result.audited < result.changed.length
            ? ` · ${result.changed.length - result.audited} without an audit row`
            : ""}
          {result.skipped.length > 0
            ? ` · skipped: ${result.skipped.map((entry) => entry.reason).join(", ")}`
            : ""}
        </p>
      ) : null}
      {error ? (
        <p className="basis-full text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
