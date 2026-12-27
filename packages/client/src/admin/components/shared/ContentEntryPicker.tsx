import { useActions, useStateValue } from "@json-render/react";
import { useEffect, useMemo, useState } from "react";
import { Button } from "../../../components/ui/button";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type {
  ContentPickerOption,
  ContentPickerOptionsState,
} from "../../../core/actions/content-picker";
import { contentPickerStatePath } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import { formatRouteLocaleOption } from "../../../data/routing-entries";

/** Flat copy a content-entry picker renders; shared by the Routes and Layouts surfaces. */
export type ContentPickerLabels = {
  contentRefLabel: string;
  contentRefHint: string;
  contentLocaleScopeTemplate: string;
  contentLocaleEmptyTemplate: string;
  contentLocaleUnavailableLabel: string;
  contentEmptyLabel: string;
  noContentOptionLabel: string;
  clearContentLabel: string;
  optionsLoadingLabel: string;
  contentOptionsErrorLabel: string;
  contentSearchLabel: string;
  contentSearchPlaceholder: string;
  searchContentActionLabel: string;
  contentNoMatchesLabel: string;
  contentUnavailableLabel: string;
  contentPreviousLabel: string;
  contentNextLabel: string;
};

/**
 * Searchable, cursor-paged content-entry picker with a "None" option.
 *
 * The server page is fetched by the catalog's content-picker actions; this component only emits
 * actions and reads `$state`, so it stays inside the spec-driven no-fetch boundary. A value that
 * is already in use stays selectable even when it is not on the visible page. Without a locale the
 * picker renders an unavailable state instead of widening to every draft/archived entry.
 */
type ContentEntryPickerProps = {
  id: string;
  /** Fixed surface key for the action-owned pager and selection state. */
  pickerKey: string;
  value: string;
  onChange: (value: string) => void;
  /** Locale whose published entries are selectable; required for a usable picker. */
  locale?: string;
  labels: ContentPickerLabels;
  /** Reports the human label of the active selection (e.g. for the route summary). */
  onSelectedOption?: (option: ContentPickerOption | null) => void;
};

export function ContentEntryPicker(props: ContentEntryPickerProps) {
  const locale = props.locale?.trim();
  if (!locale) {
    return (
      <div className="flex min-w-0 flex-col gap-1.5" role="status">
        <p className="text-sm font-medium">{props.labels.contentRefLabel}</p>
        <p className="text-xs text-destructive">{props.labels.contentLocaleUnavailableLabel}</p>
      </div>
    );
  }
  return <ContentEntryPickerInner {...props} locale={locale} />;
}

function ContentEntryPickerInner({
  id,
  pickerKey,
  value,
  onChange,
  locale,
  labels,
  onSelectedOption,
}: ContentEntryPickerProps & { locale: string }) {
  const { execute } = useActions();
  const [queryDraft, setQueryDraft] = useState("");
  const [query, setQuery] = useState("");
  const [pickedOption, setPickedOption] = useState<ContentPickerOption | null>(null);
  const optionsState =
    useStateValue<ContentPickerOptionsState | null>(contentPickerStatePath(pickerKey, "options")) ??
    null;
  const resolvedSelection =
    useStateValue<ContentPickerOption | null>(contentPickerStatePath(pickerKey, "selected")) ??
    null;

  const loadParams = useMemo(
    () => ({
      key: pickerKey,
      ...(locale ? { locale } : {}),
      ...(query ? { q: query } : {}),
    }),
    [pickerKey, locale, query],
  );
  useMountAction("loadContentPickerOptions", loadParams);

  const selectionParams = useMemo(
    () => ({
      key: pickerKey,
      contentRef: value || null,
      ...(locale ? { locale } : {}),
    }),
    [pickerKey, value, locale],
  );
  useMountAction("resolveContentPickerSelection", selectionParams);

  const items = useMemo(() => optionsState?.items ?? [], [optionsState?.items]);
  const picked = pickedOption?.value === value ? pickedOption : null;
  const resolved = resolvedSelection?.value === value ? resolvedSelection : null;
  const selectedOption = picked ?? resolved;
  const options = useMemo(() => {
    if (selectedOption && !items.some((option) => option.value === selectedOption.value)) {
      return [selectedOption, ...items];
    }
    return items;
  }, [items, selectedOption]);

  useEffect(() => {
    onSelectedOption?.(selectedOption);
  }, [onSelectedOption, selectedOption]);

  const displayLabel = (option: ContentPickerOption): string =>
    option.unavailable ? labels.contentUnavailableLabel : option.label;
  const localeLabel = locale ? formatRouteLocaleOption(locale) : "";
  const loading = optionsState?.loading === true;
  const error = optionsState?.error ?? null;
  const previousCursors = optionsState?.previousCursors ?? [];
  const nextCursor = optionsState?.nextCursor ?? null;

  function search() {
    const next = queryDraft.trim();
    if (next === query) {
      void execute({
        action: "loadContentPickerOptions",
        params: {
          key: pickerKey,
          ...(locale ? { locale } : {}),
          ...(next ? { q: next } : {}),
        },
      });
      return;
    }
    setQuery(next);
  }

  function select(next: string) {
    const option = options.find((candidate) => candidate.value === next) ?? null;
    setPickedOption(option);
    onChange(next);
  }

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id}>{labels.contentRefLabel}</Label>
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input
          id={`${id}-search`}
          value={queryDraft}
          onChange={(event) => setQueryDraft(event.target.value)}
          placeholder={labels.contentSearchPlaceholder}
          aria-label={labels.contentSearchLabel}
          className="h-9 min-w-0 flex-1"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              search();
            }
          }}
        />
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={search}>
          {labels.searchContentActionLabel}
        </Button>
      </div>
      <div className="flex min-w-0 flex-wrap gap-2">
        <select
          id={id}
          className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
          value={value}
          onChange={(event) => select(event.target.value)}
        >
          <option value="">{labels.noContentOptionLabel}</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {displayLabel(option)}
            </option>
          ))}
        </select>
        <Button type="button" variant="outline" disabled={!value} onClick={() => select("")}>
          {labels.clearContentLabel}
        </Button>
      </div>
      {previousCursors.length > 0 || nextCursor !== null ? (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || previousCursors.length === 0}
            onClick={() =>
              void execute({
                action: "previousContentPickerOptionsPage",
                params: { key: pickerKey },
              })
            }
          >
            {labels.contentPreviousLabel}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={loading || nextCursor === null}
            onClick={() =>
              void execute({
                action: "nextContentPickerOptionsPage",
                params: { key: pickerKey },
              })
            }
          >
            {labels.contentNextLabel}
          </Button>
        </div>
      ) : null}
      <p className="text-xs text-muted-foreground">{labels.contentRefHint}</p>
      {localeLabel ? (
        <p className="text-xs text-muted-foreground">
          {labels.contentLocaleScopeTemplate.replace("{locale}", localeLabel)}
        </p>
      ) : null}
      {loading ? (
        <p className="text-xs text-muted-foreground">{labels.optionsLoadingLabel}</p>
      ) : null}
      {error ? (
        <p className="text-xs text-muted-foreground">{labels.contentOptionsErrorLabel}</p>
      ) : null}
      {!loading && !error && options.length === 0 && query ? (
        <p className="text-xs text-muted-foreground">{labels.contentNoMatchesLabel}</p>
      ) : null}
      {!loading && !error && options.length === 0 && !query ? (
        <p className="text-xs text-muted-foreground">
          {localeLabel
            ? labels.contentLocaleEmptyTemplate.replace("{locale}", localeLabel)
            : labels.contentEmptyLabel}
        </p>
      ) : null}
    </div>
  );
}
