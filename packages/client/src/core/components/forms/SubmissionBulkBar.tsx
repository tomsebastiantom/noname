import type { FormSubmissionBulkActionDto, FormSubmissionBulkResultDto } from "@noname/contracts";
import { SUBMISSION_TAGS_MAX } from "@noname/contracts";
import { useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import { bulkOutcomeKind, parseTagInput } from "./bulk-tags-model";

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
  /** Flat props from the form-builder layout document. */
  labels: SubmissionBulkBarLabels;
}

export type SubmissionBulkBarLabels = {
  bulkNoRowsSelectedLabel: string;
  bulkSelectedTemplate: string;
  bulkMarkSpamLabel: string;
  bulkArchiveLabel: string;
  bulkDeletePermanentlyLabel: string;
  bulkIncludePaidLabel: string;
  bulkIncludePaidAriaLabel: string;
  bulkClearLabel: string;
  bulkTagSelectionLabel: string;
  bulkTagPlaceholder: string;
  bulkTagActionLabel: string;
  bulkUntagActionLabel: string;
  bulkInvalidTagsTemplate: string;
  bulkTooManyTagsTemplate: string;
  bulkDeleteConfirmOneTemplate: string;
  bulkDeleteConfirmManyTemplate: string;
  bulkDeleteConfirmExtraLabel: string;
  bulkAuditMissingTemplate: string;
  bulkSkippedTemplate: string;
  bulkOutcomeDeleteTemplate: string;
  bulkOutcomeSpamTemplate: string;
  bulkOutcomeArchiveTemplate: string;
  bulkOutcomeTagTemplate: string;
  bulkOutcomeUntagTemplate: string;
  bulkOutcomeDefaultTemplate: string;
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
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
  labels,
}: Readonly<SubmissionBulkBarProps>) {
  const [tags, setTags] = useState("");
  const [force, setForce] = useState(false);
  const parsed = parseTagInput(tags);
  // A tag the server cannot store is refused here, in the same words: sending it would 400 the whole batch and the
  // operator would have to guess which label was the problem.
  const tagProblem =
    parsed.invalid.length > 0
      ? fillTemplate(labels.bulkInvalidTagsTemplate, { tags: parsed.invalid.join(", ") })
      : parsed.tooMany
        ? fillTemplate(labels.bulkTooManyTagsTemplate, { max: SUBMISSION_TAGS_MAX })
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
          {selectedCount === 0
            ? labels.bulkNoRowsSelectedLabel
            : fillTemplate(labels.bulkSelectedTemplate, { count: selectedCount })}
        </span>
        <Button
          size="sm"
          variant="outline"
          disabled={selectedCount === 0 || busy}
          onClick={() => onAction("spam")}
        >
          {labels.bulkMarkSpamLabel}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={selectedCount === 0 || busy}
          onClick={() => onAction("archive")}
        >
          {labels.bulkArchiveLabel}
        </Button>
        <Button
          size="sm"
          variant="destructive"
          disabled={selectedCount === 0 || busy}
          onClick={() => {
            // Irreversible: the confirm is part of the control, not a follow-up the operator can click past — and a
            // forced delete says what the trail will record, because that is the part nobody can undo later.
            if (typeof window === "undefined") return;
            const extra = force ? labels.bulkDeleteConfirmExtraLabel : "";
            if (
              window.confirm(
                `${fillTemplate(
                  selectedCount === 1
                    ? labels.bulkDeleteConfirmOneTemplate
                    : labels.bulkDeleteConfirmManyTemplate,
                  { count: selectedCount },
                )}${extra}`,
              )
            ) {
              if (force) onForceDelete();
              else onAction("delete");
            }
          }}
        >
          {labels.bulkDeletePermanentlyLabel}
        </Button>
        <label className="flex items-center gap-1 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={force}
            disabled={busy}
            onChange={(event) => setForce(event.target.checked)}
            aria-label={labels.bulkIncludePaidAriaLabel}
          />
          {labels.bulkIncludePaidLabel}
        </label>
        {selectedCount > 0 ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onClear}>
            {labels.bulkClearLabel}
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
          <Label htmlFor="bulk-tags">{labels.bulkTagSelectionLabel}</Label>
          <Input
            id="bulk-tags"
            className="w-64"
            placeholder={labels.bulkTagPlaceholder}
            value={tags}
            onChange={(event) => setTags(event.target.value)}
          />
        </div>
        <Button type="submit" size="sm" variant="outline" disabled={!canTag}>
          {labels.bulkTagActionLabel}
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
          {labels.bulkUntagActionLabel}
        </Button>
        {tagProblem ? (
          <p className="basis-full text-xs text-destructive" role="alert">
            {tagProblem}
          </p>
        ) : null}
      </form>

      {result ? (
        <p className="text-xs" role="status" data-bulk-result={result.action}>
          {fillTemplate(
            bulkOutcomeKind(result.action) === "delete"
              ? labels.bulkOutcomeDeleteTemplate
              : bulkOutcomeKind(result.action) === "spam"
                ? labels.bulkOutcomeSpamTemplate
                : bulkOutcomeKind(result.action) === "archive"
                  ? labels.bulkOutcomeArchiveTemplate
                  : bulkOutcomeKind(result.action) === "tag"
                    ? labels.bulkOutcomeTagTemplate
                    : bulkOutcomeKind(result.action) === "untag"
                      ? labels.bulkOutcomeUntagTemplate
                      : labels.bulkOutcomeDefaultTemplate,
            { count: result.changed.length },
          )}
          {result.audited < result.changed.length
            ? ` · ${fillTemplate(labels.bulkAuditMissingTemplate, {
                count: result.changed.length - result.audited,
              })}`
            : ""}
          {result.skipped.length > 0
            ? ` · ${fillTemplate(labels.bulkSkippedTemplate, {
                reasons: result.skipped.map((entry) => entry.reason).join(", "),
              })}`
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
