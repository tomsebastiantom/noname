import type { FormSubmissionRetentionDto, UploadUsageDto } from "@noname/contracts";
import { MAX_RETENTION_DAYS } from "@noname/documents";
import { useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";

/**
 * The retention + quota panel (RFC-FORM-003 §6).
 *
 * It answers the two questions an operator asks before a bill or a data-protection review, and nothing else:
 *
 * - **storage** — the tenant's stored bytes against the cap (`forms.upload.usage`, B2's capability) with the files
 *   counted, so "how close are we" is a number rather than a surprise;
 * - **retention** — how many rows this form holds, the oldest one, the next instant the sweep could remove a row,
 *   and the window the form declares. The window is editable **where the settings allow**: it is a form setting, so
 *   changing it saves the draft and applies to responses received after the next publish (the same rule as
 *   `closeAfter`/`closedMessage`, which are frozen with the revision).
 *
 * The partial-capture window is shown read-only here even though it is a setting: it lives in the capture editor
 * with its consent notice, and a second editable copy on this panel would be two places to change one promise.
 *
 * Presentational on purpose (no fetch, no state store) so the node test environment can render it to markup.
 */
export interface FormRetentionPanelProps {
  /** The form's retention summary, as returned with the submissions page. */
  retention: FormSubmissionRetentionDto | null;
  /** Tenant storage usage, or null while unavailable (no upload storage configured, or a failed read). */
  usage: UploadUsageDto | null;
  /** Why usage is unavailable — rendered verbatim; a silent empty box would look like zero bytes. */
  usageError?: string | null;
  /** The form's declared completed-retention days, or null when it inherits the deployment default. */
  retentionDays: number | null;
  /** Days the partial-capture window keeps half-finished rows, when capture is on for this form. */
  partialRetentionDays?: number | null;
  /** True while a save is in flight (the button is disabled, the copy says so). */
  saving?: boolean;
  /** Set after a successful save: the panel must say the change applies at the next publish. */
  saved?: boolean;
  error?: string | null;
  onSave?: (days: number | null) => void;
  /** Flat props from the form-builder layout document. */
  labels: FormRetentionPanelLabels;
}

export type FormRetentionPanelLabels = {
  retentionTitle: string;
  retentionDescription: string;
  retentionStoredBytesLabel: string;
  retentionStorageCapLabel: string;
  retentionFilesLabel: string;
  retentionRowsLabel: string;
  retentionArchivedSuffixTemplate: string;
  retentionOldestResponseLabel: string;
  retentionNextPurgeLabel: string;
  retentionNothingScheduledLabel: string;
  retentionCompletedLabel: string;
  retentionPartialLabel: string;
  retentionPartialDaysTemplate: string;
  retentionNotCapturingLabel: string;
  retentionDeploymentDefaultLabel: string;
  retentionDaysTemplate: string;
  retentionUsagePercentTemplate: string;
  retentionUsageUnavailableTemplate: string;
  retentionDaysInputLabel: string;
  retentionDaysPlaceholder: string;
  retentionSavingLabel: string;
  retentionSaveLabel: string;
  retentionEmptyHint: string;
  retentionInvalidTemplate: string;
  retentionFrozenHint: string;
  retentionSavedMessage: string;
  retentionPurgeInDaysTemplate: string;
  retentionPurgeTomorrowLabel: string;
  retentionPurgeTodayLabel: string;
  retentionPurgeOverdueTemplate: string;
  retentionMissingValueLabel: string;
};

function fillTemplate(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** Bytes to a short human figure. Binary units, because that is what the cap is expressed in. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  // One decimal below 100 so "1.4 GB" does not lose the difference between 1.4 and 1.9; whole above, so the figure
  // does not read as false precision.
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** Days between now and an instant, rounded up; negative means overdue (the sweep removes it on its next tick). */
export function daysUntil(at: string, now: Date = new Date()): number | null {
  const target = Date.parse(at);
  if (Number.isNaN(target)) return null;
  return Math.ceil((target - now.getTime()) / 86_400_000);
}

export type PurgeCountdownPart =
  | { kind: "inDays"; days: number }
  | { kind: "tomorrow" }
  | { kind: "today" }
  | { kind: "overdue"; days: number };

/** The facts behind the next-purge phrase; the layout copy turns them into words. */
export function purgeCountdownParts(
  at: string | null,
  now: Date = new Date(),
): PurgeCountdownPart | null {
  if (!at) return null;
  const days = daysUntil(at, now);
  if (days === null) return null;
  if (days > 1) return { kind: "inDays", days };
  if (days === 1) return { kind: "tomorrow" };
  if (days === 0) return { kind: "today" };
  return { kind: "overdue", days: Math.abs(days) };
}

/**
 * The input's text for a saved window. Empty is a real value — "inherit the deployment default" — not a missing one.
 */
export function retentionText(savedDays: number | null): string {
  return savedDays === null ? "" : String(savedDays);
}

/** The operator's unsaved edit, bound to the saved value the input was seeded from when they started typing. */
export interface RetentionEdit {
  /** `retentionText(savedDays)` at the moment the edit started. */
  seeded: string;
  /** What the operator typed. */
  text: string;
}

/**
 * What the input shows: the saved setting, with the operator's edit laid over it while that edit still belongs to it.
 *
 * Derived, not captured. The panel mounts as soon as the submissions view opens, while the page that carries
 * `retentionDays` is still in flight, so a `useState` initializer ran once against `null`, and the 120-day window that
 * arrived a moment later never reached the input. `changed` was then computed against the *new* prop, which made an
 * untouched Save live — and it submitted `null`, which the settings `PATCH` applies as a deleted key: a stored window
 * cleared by touching nothing (walk-b DEF-WB-1). Deriving the text from the prop means the input and the number the
 * button compares against cannot disagree.
 *
 * An edit survives only while the value it was seeded from is still the saved one. When the saved value moves — the
 * first load, or this panel's own save changing it — the input re-seeds rather than leaving a number on screen that
 * the button is no longer about.
 */
export function retentionDraft(savedDays: number | null, edit: RetentionEdit | null): string {
  const seeded = retentionText(savedDays);
  return edit !== null && edit.seeded === seeded ? edit.text : seeded;
}

/** The input's state, including the exact verdict on whether a Save may be sent. */
export interface RetentionInput {
  /** What the box shows (`retentionDraft`). */
  text: string;
  /** The parsed window: `null` when the box is empty (inherit) or when the text is not a valid number. */
  value: number | null;
  /** False for a number outside 1…`MAX_RETENTION_DAYS` or a non-integer; empty is valid (it means "inherit"). */
  valid: boolean;
  /** True only when a save would actually change something — the button is disabled on exactly this flag. */
  changed: boolean;
}

/**
 * The input's state and the save verdict, in one place.
 *
 * The disabled button and the click handler ask the same question, so "an unchanged Save is a no-op" and "never submit
 * an empty patch" cannot drift apart. The comparison is numeric, so `007` against a saved 7 is not a change; an invalid
 * entry is never `changed` (it is never submitted at all).
 */
export function retentionInput(savedDays: number | null, text: string): RetentionInput {
  const trimmed = text.trim();
  const parsed = trimmed === "" ? null : Number(trimmed);
  const valid =
    parsed === null || (Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_RETENTION_DAYS);
  return {
    text,
    value: valid ? parsed : null,
    valid,
    changed: valid && parsed !== savedDays,
  };
}

export function FormRetentionPanel({
  retention,
  usage,
  usageError,
  retentionDays,
  partialRetentionDays,
  saving,
  saved,
  error,
  onSave,
  labels,
}: Readonly<FormRetentionPanelProps>) {
  // The editor's value is derived from the saved setting (`retentionDraft`), never captured once at mount: the setting
  // arrives after the panel does. Empty means "inherit the deployment default", which is a real choice (365 days) and
  // not an error — the copy says so rather than leaving a blank box unexplained.
  const [edit, setEdit] = useState<RetentionEdit | null>(null);
  const draft = retentionDraft(retentionDays, edit);
  const input = retentionInput(retentionDays, draft);
  const savedLabel = useMemo(() => {
    if (retentionDays === null) return labels.retentionDeploymentDefaultLabel;
    return fillTemplate(labels.retentionDaysTemplate, { days: retentionDays });
  }, [retentionDays, labels.retentionDeploymentDefaultLabel, labels.retentionDaysTemplate]);
  const usedPercent =
    usage && usage.capBytes > 0 ? Math.min(100, (usage.usedBytes / usage.capBytes) * 100) : null;
  const purge = purgeCountdownParts(retention?.nextPurgeAt ?? null);
  const purgeLabel =
    purge === null
      ? null
      : purge.kind === "inDays"
        ? fillTemplate(labels.retentionPurgeInDaysTemplate, { days: purge.days })
        : purge.kind === "tomorrow"
          ? labels.retentionPurgeTomorrowLabel
          : purge.kind === "today"
            ? labels.retentionPurgeTodayLabel
            : fillTemplate(labels.retentionPurgeOverdueTemplate, { days: purge.days });

  function saveRetention(): void {
    // The button is disabled in exactly this state; the click asks the same question, so markup or a future refactor
    // cannot turn an unchanged Save into the write that clears a stored window. Nothing is submitted unless it changes
    // the stored value.
    if (saving === true || !input.valid || !input.changed) return;
    onSave?.(input.value);
  }

  return (
    <section className="space-y-3 rounded-md border border-border p-3" data-form-retention>
      <div>
        <h3 className="text-sm font-semibold">{labels.retentionTitle}</h3>
        <p className="text-xs text-muted-foreground">{labels.retentionDescription}</p>
      </div>

      <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionStoredBytesLabel}</dt>
          <dd className="font-medium" data-storage-used>
            {usage ? formatBytes(usage.usedBytes) : labels.retentionMissingValueLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionStorageCapLabel}</dt>
          <dd className="font-medium">
            {usage ? formatBytes(usage.capBytes) : labels.retentionMissingValueLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionFilesLabel}</dt>
          <dd className="font-medium">{usage ? usage.files : labels.retentionMissingValueLabel}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionRowsLabel}</dt>
          <dd className="font-medium">
            {retention ? retention.rows : labels.retentionMissingValueLabel}
            {retention && retention.archived > 0
              ? fillTemplate(labels.retentionArchivedSuffixTemplate, {
                  count: retention.archived,
                })
              : ""}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionOldestResponseLabel}</dt>
          <dd className="font-medium">
            {retention?.oldestAt
              ? new Date(retention.oldestAt).toLocaleDateString()
              : labels.retentionMissingValueLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionNextPurgeLabel}</dt>
          <dd className="font-medium" data-next-purge>
            {retention?.nextPurgeAt && purgeLabel
              ? `${new Date(retention.nextPurgeAt).toLocaleDateString()} (${purgeLabel})`
              : labels.retentionNothingScheduledLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionCompletedLabel}</dt>
          <dd className="font-medium" data-retention-days>
            {savedLabel}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted-foreground">{labels.retentionPartialLabel}</dt>
          <dd className="font-medium">
            {partialRetentionDays
              ? fillTemplate(labels.retentionPartialDaysTemplate, {
                  days: partialRetentionDays,
                })
              : labels.retentionNotCapturingLabel}
          </dd>
        </div>
      </dl>

      {usedPercent !== null ? (
        <div className="space-y-1">
          <div className="h-1.5 w-full overflow-hidden rounded bg-muted">
            <div
              className="h-full bg-foreground/70"
              style={{ width: `${usedPercent.toFixed(1)}%` }}
              data-storage-percent={usedPercent.toFixed(1)}
            />
          </div>
          <p className="text-[11px] text-muted-foreground">
            {fillTemplate(labels.retentionUsagePercentTemplate, {
              percent: usedPercent.toFixed(1),
            })}
          </p>
        </div>
      ) : null}

      {usageError ? (
        <p className="text-xs text-muted-foreground" role="note">
          {fillTemplate(labels.retentionUsageUnavailableTemplate, { error: usageError })}
        </p>
      ) : null}

      <div className="flex flex-wrap items-end gap-2 border-t border-border pt-2">
        <div className="space-y-1">
          <Label htmlFor="form-retention-days">{labels.retentionDaysInputLabel}</Label>
          <Input
            id="form-retention-days"
            className="w-28"
            inputMode="numeric"
            placeholder={labels.retentionDaysPlaceholder}
            value={draft}
            onChange={(event) => {
              const seeded = retentionText(retentionDays);
              const text = event.target.value.replace(/[^0-9]/g, "");
              // Typing the seeded value back is not an edit: drop the overlay so the input stays derived.
              setEdit(text === seeded ? null : { seeded, text });
            }}
          />
        </div>
        <Button
          variant="outline"
          disabled={saving === true || !input.valid || !input.changed}
          onClick={saveRetention}
        >
          {saving ? labels.retentionSavingLabel : labels.retentionSaveLabel}
        </Button>
        {draft.trim() === "" ? (
          <p className="text-[11px] text-muted-foreground">{labels.retentionEmptyHint}</p>
        ) : null}
        {!input.valid ? (
          <p className="text-[11px] text-destructive" role="alert">
            {fillTemplate(labels.retentionInvalidTemplate, { max: MAX_RETENTION_DAYS })}
          </p>
        ) : null}
      </div>
      <p className="text-[11px] text-muted-foreground">{labels.retentionFrozenHint}</p>
      {saved ? (
        <p className="text-xs" role="status">
          {labels.retentionSavedMessage}
        </p>
      ) : null}
      {error ? (
        <p className="text-xs text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
