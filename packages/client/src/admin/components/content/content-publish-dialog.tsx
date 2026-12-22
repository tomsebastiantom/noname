import { useMemo, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import type { ContentTypeSchema } from "../../content-entries";
import { fillContentTemplate, joinFieldNames, localeDisplayName } from "./content-admin-format";
import {
  buildPublishPlan,
  type ContentLocalePublication,
  type ContentPublication,
  fieldDisplayName,
  type PublishScope,
  publishLocalesForScope,
} from "./content-entry-editor-state";
import type { ContentEntryAdminLabels } from "./content-entry-types";
import { ContentModal } from "./content-modal";

export interface PublishRequest {
  locales?: string[];
  all?: boolean;
  shared?: boolean;
}

export interface ContentPublishDialogProps {
  publication: ContentPublication;
  currentLocale: string;
  schema: ContentTypeSchema;
  labels: ContentEntryAdminLabels;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onPublish: (request: PublishRequest) => void;
}

function localeOptionLabel(locale: string): string {
  const friendly = localeDisplayName(locale);
  return friendly === locale ? locale : `${friendly} (${locale})`;
}

function localeStateLabel(row: ContentLocalePublication, labels: ContentEntryAdminLabels): string {
  switch (row.state) {
    case "published":
      return labels.localeStatePublishedCurrentLabel;
    case "draft_changes":
      return labels.localeStateDraftChangesLabel;
    case "never_published":
      return labels.localeStateNeverPublishedLabel;
    case "disabled":
      return labels.localeStateDisabledLabel;
    default:
      return labels.localeStateInvalidLabel;
  }
}

/**
 * Scoped publish dialog (UX review localized-publishing D3/D5). It shows every locale's truth from
 * the server `publication` summary and never defaults to the broadest scope.
 */
export function ContentPublishDialog({
  publication,
  currentLocale,
  schema,
  labels,
  busy,
  error,
  onClose,
  onPublish,
}: ContentPublishDialogProps) {
  const plan = useMemo(
    () => buildPublishPlan(publication, currentLocale),
    [publication, currentLocale],
  );
  const [scope, setScope] = useState<PublishScope>(plan.defaultScope);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(plan.defaultSelected));
  const chosen = publishLocalesForScope(plan, scope, selected);

  const toggleSelected = (locale: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(locale);
      else next.delete(locale);
      return next;
    });
  };

  const sharedPending = plan.sharedHasDraftChanges;
  let confirmLabel: string = labels.publishLabel;
  if (chosen === "all") {
    confirmLabel = sharedPending
      ? labels.publishConfirmAllSharedLabel
      : labels.publishConfirmAllLabel;
  } else if (chosen === "shared") {
    confirmLabel = labels.publishConfirmSharedLabel;
  } else if (chosen !== null) {
    if (scope === "current" || chosen.length === 1) {
      const locale = localeOptionLabel(chosen[0] as string);
      confirmLabel = sharedPending
        ? fillContentTemplate(labels.publishConfirmCurrentSharedTemplate, { locale })
        : fillContentTemplate(labels.publishConfirmCurrentTemplate, { locale });
    } else {
      confirmLabel = sharedPending
        ? fillContentTemplate(labels.publishConfirmSelectedSharedTemplate, { count: chosen.length })
        : fillContentTemplate(labels.publishConfirmSelectedTemplate, { count: chosen.length });
    }
  }

  const noSelectable =
    plan.enabledRows.length === 0 || !plan.enabledRows.some((row) => row.selectable);

  return (
    <ContentModal
      title={labels.publishDialogTitle}
      closeLabel={labels.publishDialogCloseLabel}
      onClose={onClose}
      wide
      footer={
        <>
          <Button type="button" variant="outline" disabled={busy} onClick={onClose}>
            {labels.cancelLabel}
          </Button>
          <Button
            type="button"
            disabled={busy || chosen === null}
            onClick={() => {
              if (chosen === null) return;
              onPublish(
                chosen === "all"
                  ? { all: true }
                  : chosen === "shared"
                    ? { shared: true }
                    : { locales: chosen },
              );
            }}
          >
            {busy ? labels.publishingLabel : confirmLabel}
          </Button>
        </>
      }
    >
      <p className="mb-3 text-sm text-muted-foreground">{labels.publishDialogDescription}</p>

      {plan.sharedBlocksPublish ? (
        <Alert variant="destructive" className="mb-3">
          <AlertDescription>
            {plan.sharedMissingRequiredFields.length > 0 ? (
              <p>
                {fillContentTemplate(labels.publishSharedMissingTemplate, {
                  fields: joinFieldNames(
                    plan.sharedMissingRequiredFields.map((key) => fieldDisplayName(schema, key)),
                  ),
                })}
              </p>
            ) : null}
            {plan.sharedErrors.length > 0 ? <p>{plan.sharedErrors.join("; ")}</p> : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {sharedPending ? (
        <Alert className="mb-3">
          <AlertDescription>
            <p className="font-medium">
              {fillContentTemplate(labels.publishSharedNoticeTemplate, {
                fields: joinFieldNames(
                  plan.sharedChangedFields.map((key) => fieldDisplayName(schema, key)),
                ),
              })}
            </p>
            <p className="mt-1 text-muted-foreground">{labels.publishSharedExplanation}</p>
          </AlertDescription>
        </Alert>
      ) : null}

      {plan.nothingToPublish ? (
        <p className="mb-3 text-sm" role="status">
          {labels.publishNoChangesLabel}
        </p>
      ) : null}

      <fieldset disabled={busy} className="flex flex-col gap-3">
        <legend className="mb-1 text-sm font-medium">{labels.publishScopeLegend}</legend>

        <div className="flex flex-col gap-1.5 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="content-publish-scope"
              checked={scope === "shared"}
              disabled={!plan.sharedEligible}
              onChange={() => setScope("shared")}
            />
            <span>{labels.publishSharedScopeLabel}</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="content-publish-scope"
              checked={scope === "current"}
              disabled={!plan.currentEligible}
              onChange={() => setScope("current")}
            />
            <span>
              {fillContentTemplate(labels.publishCurrentLocaleTemplate, {
                locale: localeOptionLabel(currentLocale),
              })}
            </span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="content-publish-scope"
              checked={scope === "selected"}
              disabled={!plan.rows.some((row) => row.selectable)}
              onChange={() => setScope("selected")}
            />
            <span>{labels.publishSelectedLocalesLabel}</span>
          </label>
          <label className="flex items-center gap-2">
            <input
              type="radio"
              name="content-publish-scope"
              checked={scope === "all"}
              disabled={!plan.allEligible}
              onChange={() => setScope("all")}
            />
            <span>{labels.publishAllLocalesLabel}</span>
          </label>
        </div>

        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium">{labels.localeTabsLabel}</h3>
          {scope === "selected" ? (
            <button
              type="button"
              className="text-xs text-primary underline underline-offset-4 disabled:opacity-50"
              disabled={busy || plan.defaultSelected.length === 0}
              onClick={() => setSelected(new Set(plan.defaultSelected))}
            >
              {labels.publishSelectChangedLabel}
            </button>
          ) : null}
        </div>

        <ul className="flex flex-col gap-2">
          {plan.rows.map((row) => {
            const source = publication.locales.find((locale) => locale.locale === row.locale);
            const missing = row.missingRequiredFields.map((key) => fieldDisplayName(schema, key));
            const changed = row.changedFields.map((key) => fieldDisplayName(schema, key));
            const rowBody = (
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{localeDisplayName(row.locale)}</span>
                  <span className="font-mono text-[11px] text-muted-foreground">{row.locale}</span>
                  <span className="text-xs text-muted-foreground">
                    {source ? localeStateLabel(source, labels) : ""}
                  </span>
                </span>
                {row.hasDraftChanges ? (
                  <span className="mt-0.5 block text-xs text-muted-foreground">
                    {fillContentTemplate(labels.localeChangedFieldsTemplate, {
                      fields: joinFieldNames(changed),
                    })}
                  </span>
                ) : null}
                {missing.length > 0 ? (
                  <span className="mt-0.5 block text-xs text-destructive">
                    {fillContentTemplate(labels.localeMissingFieldsTemplate, {
                      fields: joinFieldNames(missing),
                    })}
                  </span>
                ) : null}
                {row.errors.length > 0 ? (
                  <span className="mt-0.5 block text-xs text-destructive">
                    {row.errors.join("; ")}
                  </span>
                ) : null}
              </span>
            );
            return (
              <li
                key={row.locale}
                className="rounded-md border border-border p-2 text-sm"
                data-locale={row.locale}
              >
                {scope === "selected" ? (
                  <label className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      className="mt-1"
                      checked={selected.has(row.locale)}
                      disabled={busy || !row.selectable}
                      onChange={(event) => toggleSelected(row.locale, event.target.checked)}
                    />
                    {rowBody}
                  </label>
                ) : (
                  <div className="flex items-start gap-2">{rowBody}</div>
                )}
              </li>
            );
          })}
        </ul>

        {plan.nothingToPublish || plan.sharedEligible ? null : noSelectable ? (
          <p className="text-sm text-muted-foreground">{labels.publishNoSelectableLocalesLabel}</p>
        ) : null}
      </fieldset>

      {error ? (
        <Alert variant="destructive" className="mt-3">
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
    </ContentModal>
  );
}
