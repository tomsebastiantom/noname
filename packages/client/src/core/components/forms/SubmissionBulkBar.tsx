import type { FormSubmissionBulkActionDto, FormSubmissionBulkResultDto } from "@noname/contracts";
import { SUBMISSION_TAGS_MAX } from "@noname/contracts";
import { useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { bulkOutcomeLabel, parseTagInput } from "./bulk-tags-model";

/**
 * The bulk action bar (RFC-FORM-003 §6 "select → mark spam / delete / add tag").
 *
 * Five actions, and the wording carries the consequence because the actions differ in exactly the ways an operator
 * must not have to guess:
 *
 * - **Mark spam** — the row stays, labelled; it leaves the audience and contact-export paths.
 * - **Archive** — hidden from the working list, kept with its files until retention.
 * - **Delete permanently** — the row and its files go now; the button is destructive and confirms first.
 * - **Tag / Untag** — labels on the selection. A label is not a lifecycle change: a paid row can carry one, and
 *   tagging moves no row between the counts.
 * - The **force** checkbox is the settlement decision: a paid row's delete is refused by default, because the row is
 *   money. Ticking it states the decision, and the server records the amount and the currency in the trail.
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
  /** Apply the bar's labels to the selection. The bar parses and canonicalises; the caller makes the call. */
  onTag: (input: { action: "tag" | "untag"; tags: string[] }) => void;
  /** Delete the selection **including settled rows**, recording the settlement in the audit trail. */
  onForceDelete: () => void;
  onClear: () => void;
}

export function SubmissionBulkBar({
  selectedCount,
  busy,
  result,
  error,
  onAction,
  onTag,
  onForceDelete,
  onClear,
}: Readonly<SubmissionBulkBarProps>) {
  const [tags, setTags] = useState("");
  const [force, setForce] = useState(false);
  const parsed = parseTagInput(tags);
  // A tag the server cannot store is refused here, in the same words: sending it would 400 the whole batch and the
  // operator would have to guess which label was the problem.
  const tagProblem =
    parsed.invalid.length > 0
      ? `Not a tag: ${parsed.invalid.join(", ")} — use letters, digits and . _ -`
      : parsed.tooMany
        ? `At most ${SUBMISSION_TAGS_MAX} tags per call`
        : null;
  const canTag = parsed.tags.length > 0 && tagProblem === null && !busy;
  if (selectedCount === 0 && !result && !error) return null;
  return (
    <div
      className="space-y-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-sm"
      data-bulk-bar
      data-bulk-selected={selectedCount}
    >
      <div className="flex flex-wrap items-center gap-2">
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
            // Irreversible: the confirm is part of the control, not a follow-up the operator can click past — and a
            // forced delete says what the trail will record, because that is the part nobody can undo later.
            if (typeof window === "undefined") return;
            const extra = force
              ? " Paid responses are included: the amount and currency are recorded in the audit trail."
              : "";
            if (
              window.confirm(
                `Delete ${selectedCount} submission${selectedCount === 1 ? "" : "s"} permanently? The rows and their files are removed now; this cannot be undone.${extra}`,
              )
            ) {
              if (force) onForceDelete();
              else onAction("delete");
            }
          }}
        >
          Delete permanently
        </Button>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={force}
            disabled={busy}
            onChange={(event) => setForce(event.target.checked)}
            aria-label="Include paid responses (records amount and currency)"
          />
          include paid responses
        </label>
        {selectedCount > 0 ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
            Clear
          </Button>
        ) : null}
      </div>

      <form
        className="flex flex-wrap items-end gap-2"
        data-bulk-tags
        onSubmit={(event) => {
          event.preventDefault();
          if (!canTag) return;
          onTag({ action: "tag", tags: parsed.tags });
          setTags("");
        }}
      >
        <div className="space-y-1">
          <Label htmlFor="bulk-tags">Tag selection</Label>
          <Input
            id="bulk-tags"
            className="w-64"
            placeholder="vip, follow-up"
            value={tags}
            onChange={(event) => setTags(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={!canTag}>
          Tag
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!canTag}
          onClick={() => {
            if (!canTag) return;
            onTag({ action: "untag", tags: parsed.tags });
            setTags("");
          }}
        >
          Untag
        </Button>
        {tagProblem ? (
          <p className="basis-full text-xs text-destructive" role="alert">
            {tagProblem}
          </p>
        ) : null}
      </form>

      {result ? (
        <p className="text-xs" role="status" data-bulk-result={result.action}>
          {bulkOutcomeLabel(result.action, result.changed.length)}
          {result.audited < result.changed.length
            ? ` · ${result.changed.length - result.audited} without an audit row`
            : ""}
          {result.skipped.length > 0
            ? ` · skipped: ${result.skipped.map((entry) => entry.reason).join(", ")}`
            : ""}
        </p>
      ) : null}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
