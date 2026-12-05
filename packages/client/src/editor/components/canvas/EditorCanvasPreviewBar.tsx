import type { CanvasPreviewWidth } from "../../editor-layout-prefs";
import { useEditorSessionData } from "../../hooks/editor-session";
import { useEditorPrefs } from "../../hooks/use-editor-prefs";
import {
  audienceOptions,
  changesetOptions,
  localeOptions,
  revisionOptions,
  shareStatusSummary,
} from "../../preview/preview-context";
import { usePreviewContext } from "../../preview/use-preview-context";
import { usePreviewReview } from "../../preview/use-preview-review";
import type { EditorShellLabels } from "../../schemas/components";
import { PreviewReviewPanel } from "../comments/PreviewReviewPanel";

/**
 * The canvas toolbar: device widths **and** the preview view context.
 *
 * The three selectors (locale / audience / revision) are not URL parameters any more — each change mints
 * the signed view context and reloads, so every internal link, the preview tab and the reviewer's share
 * link keep resolving the same page. That is the D1 fix: a context, not three query strings.
 *
 * Strings are literal on purpose: the editor shell's labels are catalogue props (`@noname/catalog`), and
 * adding keys there would require the catalogue change the lane is not allowed to make. The integrator's
 * handoff names the exact props to add; until then these read the same in every tenant.
 */

const PREVIEW_WIDTHS: CanvasPreviewWidth[] = ["full", "tablet", "mobile"];

function previewLabel(width: CanvasPreviewWidth, labels: EditorShellLabels): string {
  if (width === "tablet") return labels.previewTabletLabel;
  if (width === "mobile") return labels.previewMobileLabel;
  return labels.previewFullLabel;
}

function Select({
  label,
  value,
  options,
  disabled,
  hint,
  onChange,
}: Readonly<{
  label: string;
  value: string;
  options: { value: string; label: string }[];
  disabled?: boolean;
  /** What the axis actually changes — the canvas edits the default variant, the preview tab does not. */
  hint?: string;
  onChange: (value: string) => void;
}>) {
  return (
    <label className="flex items-center gap-1 text-xs text-muted-foreground">
      <span>{label}</span>
      <select
        className="rounded-md border border-border bg-background px-1.5 py-1 text-xs text-foreground disabled:opacity-50"
        value={value}
        disabled={disabled}
        title={hint}
        onChange={(event) => onChange(event.target.value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function EditorCanvasPreviewBar({ labels }: Readonly<{ labels: EditorShellLabels }>) {
  const { layout, setLayout } = useEditorPrefs();
  const preview = usePreviewContext();
  // The review panel shares the bar's changeset selection: the thread is per page (layout template), and a
  // new comment anchors to whatever the canvas has selected.
  const session = useEditorSessionData();
  const review = usePreviewReview({
    snapshotId: preview.axes.snapshotId,
    pageKey: session.templateName,
  });

  const localeChoices = localeOptions(preview.locales, preview.defaultLocale);
  const audienceChoices = audienceOptions(preview.audienceKeys);
  const changesetChoices = changesetOptions(preview.snapshots);

  return (
    <>
      <div
        className="shrink-0 border-b border-border bg-muted/30 px-3 py-1.5"
        role="toolbar"
        aria-label={labels.previewBarAriaLabel}
      >
        <div className="flex flex-wrap items-center gap-1">
          {PREVIEW_WIDTHS.map((width) => {
            const active = layout.canvasPreview === width;
            return (
              <button
                key={width}
                type="button"
                aria-pressed={active}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  active
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-background/70 hover:text-foreground"
                }`}
                onClick={() => setLayout((current) => ({ ...current, canvasPreview: width }))}
              >
                {previewLabel(width, labels)}
              </button>
            );
          })}

          <span className="mx-2 h-4 w-px bg-border" aria-hidden />

          <div className="flex flex-wrap items-center gap-2">
            <Select
              label="Locale"
              value={preview.axes.locale ?? ""}
              options={localeChoices}
              disabled={!preview.ready || preview.busy}
              hint="Locale the page resolves in, in this editor and in the preview tab."
              onChange={(value) => void preview.setAxis({ locale: value || null })}
            />
            <Select
              label="Audience"
              value={preview.axes.audienceKey ?? ""}
              options={audienceChoices}
              disabled={!preview.ready || preview.busy || preview.audienceLocked}
              hint="Audience the preview tab renders as. The canvas always edits the default variant."
              onChange={(value) => void preview.setAxis({ audienceKey: value || null })}
            />
            <Select
              label="Revision"
              value={preview.axes.environment}
              options={revisionOptions()}
              disabled={!preview.ready || preview.busy}
              hint="Preview renders the last published changeset — edits saved after that publish are not in it. Live renders what visitors see."
              onChange={(value) =>
                void preview.setAxis({ environment: value === "live" ? "live" : "preview" })
              }
            />
            <Select
              label="Changeset"
              value={preview.axes.snapshotId ?? ""}
              options={changesetChoices}
              disabled={!preview.ready || preview.busy}
              hint="The changeset a review link approves. A link needs one; nothing is chosen for you."
              onChange={(value) => void preview.setAxis({ snapshotId: value || null })}
            />
          </div>

          <div className="ml-auto flex flex-wrap items-center gap-1">
            <button
              type="button"
              className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted"
              disabled={!preview.ready}
              onClick={preview.openPreview}
            >
              Open preview
            </button>
            <button
              type="button"
              className="rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium hover:bg-muted disabled:opacity-50"
              disabled={!preview.ready || preview.busy}
              onClick={() => void preview.createShare()}
            >
              Share for review
            </button>
            {preview.active ? (
              <button
                type="button"
                className="rounded-md px-2 py-1 text-xs text-muted-foreground hover:text-foreground"
                disabled={!preview.ready || preview.busy}
                onClick={() => void preview.leavePreview()}
              >
                Exit preview
              </button>
            ) : null}
          </div>
        </div>

        {preview.audienceLocked ? (
          <p className="mt-1 text-xs text-muted-foreground">
            Audience previews need tenant administration; the audience selector is off for this
            account.
          </p>
        ) : null}
        {preview.share ? (
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
            <input
              className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 font-mono text-xs"
              readOnly
              value={preview.share.url}
              aria-label="Review link"
              onFocus={(event) => event.currentTarget.select()}
            />
            <button
              type="button"
              className="rounded-md border border-border bg-background px-2 py-1 font-medium hover:bg-muted"
              onClick={() => void navigator.clipboard?.writeText(preview.share?.url ?? "")}
            >
              Copy
            </button>
            <button
              type="button"
              className="rounded-md px-2 py-1 text-muted-foreground hover:text-foreground"
              onClick={() => void preview.refreshShare()}
            >
              Refresh status
            </button>
            <button
              type="button"
              className="rounded-md px-2 py-1 text-muted-foreground hover:text-destructive disabled:opacity-50"
              disabled={preview.busy || preview.share.status?.state === "revoked"}
              onClick={() => void preview.revokeShare()}
            >
              Revoke link
            </button>
            <span className="text-muted-foreground">
              {shareStatusSummary(preview.share.status)}
            </span>
          </div>
        ) : null}
        {preview.error ? (
          <p className="mt-1 text-xs text-destructive" role="alert">
            {preview.error}
          </p>
        ) : null}
        {preview.notice && !preview.error ? (
          <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400" role="status">
            {preview.notice}
          </p>
        ) : null}
      </div>
      <PreviewReviewPanel
        snapshotId={preview.axes.snapshotId}
        selectedElementId={session.selection?.elementId ?? null}
        comments={review.comments}
        trace={review.trace}
        loading={review.loading}
        busy={review.busy}
        error={review.error}
        notice={review.notice}
        onAdd={(body, anchor) => void review.addComment(body, anchor)}
        onResolve={(comment, resolved) => void review.resolve(comment, resolved)}
        onRefresh={() => void review.refresh()}
      />
    </>
  );
}
