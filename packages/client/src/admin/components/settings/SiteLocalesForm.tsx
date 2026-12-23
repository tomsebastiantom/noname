import { useActions, useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import type { SiteLocaleMigrationPreviewDto } from "@noname/contracts";
import { canonicalLocaleTag, localeUrlPrefix, type MissingLocalePolicy } from "@noname/documents";
import { useId, useMemo, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Badge } from "../../../components/ui/badge";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Input } from "../../../components/ui/input";
import { Label } from "../../../components/ui/label";
import type { SiteLocalesLoaded } from "../../../core/actions/site-locales";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import {
  type CatalogSubmit,
  mergeCatalogError,
  useCatalogSubmit,
} from "../../../core/use-catalog-submit";
import { localeDisplayName } from "../content/content-admin-format";

type SiteLocalesLabels = AdminComponentProps<"SiteLocalesForm">;
type SiteLocalesFormProps = ComponentCtx<SiteLocalesLabels>;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function localeLabel(locale: string): string {
  const display = localeDisplayName(locale);
  return display === locale ? locale : `${display} (${locale})`;
}

function SiteLocalesFields({
  loaded,
  labels,
  orgId,
  loadError,
  saveCatalog,
  previewCatalog,
  migrationCatalog,
}: {
  loaded: SiteLocalesLoaded;
  labels: SiteLocalesLabels;
  orgId: string | null;
  loadError: string | null | undefined;
  saveCatalog: CatalogSubmit;
  previewCatalog: CatalogSubmit;
  migrationCatalog: CatalogSubmit;
}) {
  const idPrefix = useId();
  const { execute } = useActions();
  const preview = useStateValue(ADMIN_STATE.siteLocales.preview) as
    | SiteLocaleMigrationPreviewDto
    | null
    | undefined;
  const migrationStale =
    (useStateValue(ADMIN_STATE.siteLocales.migrationStale) as boolean | undefined) ?? false;

  const [draftLocales, setDraftLocales] = useState<string[]>(loaded.locales);
  const [draftPolicy, setDraftPolicy] = useState<MissingLocalePolicy>(loaded.missingLocalePolicy);
  const [newLocale, setNewLocale] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [migrationTarget, setMigrationTarget] = useState(
    () => loaded.locales.find((locale) => locale !== loaded.defaultLocale) ?? "",
  );

  const defaultLocale = loaded.defaultLocale;
  const targetOptions = useMemo(
    () => draftLocales.filter((locale) => locale !== defaultLocale),
    [draftLocales, defaultLocale],
  );
  const activeMigrationTarget = targetOptions.includes(migrationTarget)
    ? migrationTarget
    : (targetOptions[0] ?? "");
  const dirty =
    JSON.stringify(draftLocales) !== JSON.stringify(loaded.locales) ||
    draftPolicy !== loaded.missingLocalePolicy;

  const visiblePreview =
    preview &&
    !dirty &&
    preview.currentDefaultLocale === defaultLocale &&
    preview.targetDefaultLocale === activeMigrationTarget
      ? preview
      : null;

  const changedRoutes = visiblePreview
    ? visiblePreview.counts.defaultRoutesPrefixed + visiblePreview.counts.targetRoutesPromoted
    : 0;
  const busy = saveCatalog.pending || previewCatalog.pending || migrationCatalog.pending;
  const saveError = mergeCatalogError(saveCatalog.error, loadError);
  const migrationError = migrationStale
    ? labels.migrationStaleLabel
    : mergeCatalogError(previewCatalog.error, migrationCatalog.error);
  const success = saveCatalog.success ?? migrationCatalog.success;

  function clearPreviewState(): void {
    void execute({
      action: "setState",
      params: { statePath: ADMIN_STATE.siteLocales.preview, value: null },
    });
    void execute({
      action: "setState",
      params: { statePath: ADMIN_STATE.siteLocales.migrationStale, value: false },
    });
  }

  function markEdited(): void {
    clearPreviewState();
    saveCatalog.clearSuccess();
    previewCatalog.reset();
    migrationCatalog.reset();
  }

  function addLocale(): void {
    if (busy) return;
    setAddError(null);
    const canonical = canonicalLocaleTag(newLocale);
    if (!canonical) {
      setAddError(labels.addLocaleInvalid);
      return;
    }
    if (draftLocales.includes(canonical)) {
      setAddError(labels.addLocaleDuplicate);
      return;
    }
    markEdited();
    setDraftLocales([...draftLocales, canonical]);
    setNewLocale("");
  }

  function removeLocale(locale: string): void {
    if (locale === defaultLocale) return;
    if (busy) return;
    const usage = loaded.usage?.[locale];
    const message = usage
      ? filled(labels.removeImpactTemplate, {
          locale: localeLabel(locale),
          routes: usage.routes,
          contentEntries: usage.contentEntries,
        })
      : filled(labels.removeConfirmTemplate, { locale: localeLabel(locale) });
    if (!window.confirm(message)) return;
    markEdited();
    setDraftLocales(draftLocales.filter((candidate) => candidate !== locale));
  }

  async function saveLanguages(): Promise<void> {
    previewCatalog.reset();
    migrationCatalog.reset();
    clearPreviewState();
    await saveCatalog.submit({
      action: "saveSiteLocales",
      params: {
        ...(orgId ? { orgId } : {}),
        locales: draftLocales,
        missingLocalePolicy: draftPolicy,
      },
      successMessage: labels.savedMessage,
    });
  }

  async function reviewDefaultChange(): Promise<void> {
    if (dirty || !activeMigrationTarget) return;
    migrationCatalog.reset();
    await previewCatalog.run(
      async () => {
        await previewCatalog.executeAction("previewDefaultLocaleMigration", {
          ...(orgId ? { orgId } : {}),
          defaultLocale: activeMigrationTarget,
        });
      },
      {
        onSuccess: () => {
          saveCatalog.clearSuccess();
          migrationCatalog.clearSuccess();
        },
      },
    );
  }

  async function confirmDefaultChange(): Promise<void> {
    if (!visiblePreview || visiblePreview.conflicts.length > 0) return;
    await migrationCatalog.run(
      async () => {
        await migrationCatalog.executeAction("applyDefaultLocaleMigration", {
          ...(orgId ? { orgId } : {}),
          defaultLocale: visiblePreview.targetDefaultLocale,
          digest: visiblePreview.digest,
        });
      },
      {
        successMessage: filled(labels.migrationSavedTemplate, {
          locale: visiblePreview.targetDefaultLocale,
        }),
        onSuccess: () => {
          saveCatalog.clearSuccess();
          previewCatalog.reset();
        },
      },
    );
  }

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          <CardDescription>{labels.description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          {loaded.repairNotes && loaded.repairNotes.length > 0 ? (
            <Alert>
              <AlertDescription>
                <p className="text-sm font-medium">{labels.repairWarningTitle}</p>
                <p className="text-xs text-muted-foreground">{labels.repairWarningHelp}</p>
                <ul className="list-disc pl-5 text-xs">
                  {loaded.repairNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          <section className="flex flex-col gap-2" aria-labelledby={`${idPrefix}-enabled`}>
            <h3 id={`${idPrefix}-enabled`} className="text-sm font-medium">
              {labels.enabledLocalesLabel}
            </h3>
            <ul className="flex flex-col gap-2">
              {draftLocales.map((locale) => (
                <li
                  key={locale}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2"
                >
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="truncate text-sm">{localeLabel(locale)}</span>
                    {locale === defaultLocale ? (
                      <Badge variant="success">{labels.defaultBadgeLabel}</Badge>
                    ) : null}
                    <span className="w-full text-xs text-muted-foreground">
                      {filled(labels.usageSummaryTemplate, {
                        routes: loaded.usage?.[locale]?.routes ?? 0,
                        contentEntries: loaded.usage?.[locale]?.contentEntries ?? 0,
                      })}
                    </span>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={locale === defaultLocale || busy}
                    aria-label={
                      locale === defaultLocale
                        ? `${filled(labels.removeAriaLabelTemplate, {
                            locale: localeLabel(locale),
                          })} — ${labels.defaultLocaleCannotRemoveLabel}`
                        : filled(labels.removeAriaLabelTemplate, {
                            locale: localeLabel(locale),
                          })
                    }
                    title={
                      locale === defaultLocale ? labels.defaultLocaleCannotRemoveLabel : undefined
                    }
                    onClick={() => removeLocale(locale)}
                  >
                    {labels.removeLabel}
                  </Button>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              {labels.defaultLocaleLabel}: {localeLabel(defaultLocale)}
            </p>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}-new-locale`}>{labels.addLocaleLabel}</Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id={`${idPrefix}-new-locale`}
                  value={newLocale}
                  placeholder={labels.addLocalePlaceholder}
                  disabled={busy}
                  aria-invalid={addError ? true : undefined}
                  aria-describedby={`${idPrefix}-add-hint${
                    addError ? ` ${idPrefix}-add-error` : ""
                  }`}
                  onChange={(event) => {
                    setNewLocale(event.target.value);
                    setAddError(null);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") {
                      event.preventDefault();
                      addLocale();
                    }
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  className="max-w-xs"
                />
                <Button type="button" variant="outline" disabled={busy} onClick={addLocale}>
                  {labels.addLocaleButtonLabel}
                </Button>
              </div>
              <p id={`${idPrefix}-add-hint`} className="text-xs text-muted-foreground">
                {labels.localeCodeHint}
              </p>
              {addError ? (
                <p id={`${idPrefix}-add-error`} role="alert" className="text-xs text-destructive">
                  {addError}
                </p>
              ) : null}
            </div>
          </section>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{labels.policyTitle}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name={`${idPrefix}-missing-policy`}
                checked={draftPolicy === "redirect"}
                disabled={busy}
                onChange={() => {
                  setDraftPolicy("redirect");
                  markEdited();
                }}
                className="mt-1"
              />
              <span>
                <span className="block">{labels.policyRedirectLabel}</span>
                <span className="block text-xs text-muted-foreground">
                  {labels.policyRedirectHint}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name={`${idPrefix}-missing-policy`}
                checked={draftPolicy === "not_found"}
                disabled={busy}
                onChange={() => {
                  setDraftPolicy("not_found");
                  markEdited();
                }}
                className="mt-1"
              />
              <span>
                <span className="block">{labels.policyNotFoundLabel}</span>
                <span className="block text-xs text-muted-foreground">
                  {labels.policyNotFoundHint}
                </span>
              </span>
            </label>
          </fieldset>

          {saveError ? (
            <Alert variant="destructive">
              <AlertDescription>{saveError}</AlertDescription>
            </Alert>
          ) : null}
          {success ? (
            <Alert>
              <AlertDescription>{success}</AlertDescription>
            </Alert>
          ) : null}

          <div>
            <Button type="button" disabled={busy} onClick={() => void saveLanguages()}>
              {saveCatalog.pending ? labels.savingLabel : labels.saveLabel}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{labels.defaultChangeTitle}</CardTitle>
          <CardDescription>{labels.defaultChangeDescription}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            {targetOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.defaultChangeNoTargetLabel}</p>
            ) : (
              <>
                <Label htmlFor={`${idPrefix}-new-default`}>{labels.defaultChangeSelectLabel}</Label>
                <select
                  id={`${idPrefix}-new-default`}
                  className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  value={activeMigrationTarget}
                  disabled={dirty || busy}
                  onChange={(event) => {
                    setMigrationTarget(event.target.value);
                    markEdited();
                  }}
                >
                  {targetOptions.map((locale) => (
                    <option key={locale} value={locale}>
                      {localeLabel(locale)}
                    </option>
                  ))}
                </select>
              </>
            )}
            {dirty ? (
              <p className="text-xs text-muted-foreground">{labels.saveBeforeMigrationLabel}</p>
            ) : null}
            {targetOptions.length > 0 ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={dirty || busy || !activeMigrationTarget}
                  onClick={() => void reviewDefaultChange()}
                >
                  {previewCatalog.pending
                    ? labels.defaultChangeReviewingLabel
                    : labels.defaultChangeReviewLabel}
                </Button>
              </div>
            ) : null}
          </div>

          {migrationError ? (
            <Alert variant="destructive">
              <AlertDescription>{migrationError}</AlertDescription>
            </Alert>
          ) : null}

          {visiblePreview ? (
            <section className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3">
              <p className="text-sm">
                {filled(labels.migrationSummaryTemplate, {
                  defaultRoutes: visiblePreview.counts.defaultRoutesPrefixed,
                  targetRoutes: visiblePreview.counts.targetRoutesPromoted,
                  target: visiblePreview.targetDefaultLocale,
                  oldPrefix: localeUrlPrefix(visiblePreview.currentDefaultLocale),
                  unchanged: visiblePreview.counts.routesUnchanged,
                })}
              </p>
              {visiblePreview.counts.unprefixedUrlsReplaced > 0 ? (
                <p className="text-sm">
                  {filled(labels.migrationReplacedTemplate, {
                    count: visiblePreview.counts.unprefixedUrlsReplaced,
                    target: visiblePreview.targetDefaultLocale,
                    old: visiblePreview.currentDefaultLocale,
                  })}
                </p>
              ) : null}
              {visiblePreview.counts.unprefixedUrlsBecomingMissing > 0 ? (
                <p className="text-sm">
                  {filled(labels.migrationMissingTemplate, {
                    count: visiblePreview.counts.unprefixedUrlsBecomingMissing,
                    target: visiblePreview.targetDefaultLocale,
                  })}
                </p>
              ) : null}
              {visiblePreview.counts.conflicts > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-destructive">
                    {filled(labels.migrationConflictsTitleTemplate, {
                      count: visiblePreview.counts.conflicts,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground">{labels.migrationConflictsHelp}</p>
                  <ul className="list-disc pl-5 text-xs">
                    {visiblePreview.conflicts.map((conflict) => (
                      <li key={conflict.routeId}>
                        <span className="font-mono">{conflict.path}</span> ({conflict.locale}) —{" "}
                        {conflict.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              {changedRoutes === 0 ? (
                <p className="text-sm text-muted-foreground">{labels.migrationNoChangesLabel}</p>
              ) : (
                <div className="space-y-1">
                  <p className="text-sm font-medium">{labels.migrationChangesHeading}</p>
                  <ul className="max-h-64 space-y-0.5 overflow-y-auto text-xs">
                    {visiblePreview.changes.map((change) => (
                      <li key={change.routeId} className="flex flex-wrap gap-1 font-mono">
                        <span>{change.currentUrl}</span>
                        <span aria-hidden>→</span>
                        <span>{change.nextUrl}</span>
                      </li>
                    ))}
                  </ul>
                  {visiblePreview.changesTruncated ? (
                    <p className="text-xs text-muted-foreground">
                      {filled(labels.migrationShownTemplate, {
                        shown: visiblePreview.changes.length,
                        total: changedRoutes,
                      })}
                    </p>
                  ) : null}
                </div>
              )}
              <p className="text-xs text-muted-foreground">{labels.migrationConfirmHint}</p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  disabled={busy || visiblePreview.conflicts.length > 0}
                  onClick={() => void confirmDefaultChange()}
                >
                  {migrationCatalog.pending
                    ? labels.migrationConfirmingLabel
                    : labels.migrationConfirmLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    clearPreviewState();
                    previewCatalog.reset();
                    migrationCatalog.reset();
                  }}
                >
                  {labels.migrationCancelLabel}
                </Button>
              </div>
            </section>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

export function SiteLocalesForm({ props }: SiteLocalesFormProps) {
  const labels = props;
  const targetOrgId = labels.orgId?.trim() || null;
  const loadParams = useMemo(() => (targetOrgId ? { orgId: targetOrgId } : null), [targetOrgId]);
  useMountAction("loadSiteLocales", loadParams);

  const loaded = useStateValue(ADMIN_STATE.siteLocales.loaded) as
    | SiteLocalesLoaded
    | null
    | undefined;
  const loading = (useStateValue(ADMIN_STATE.siteLocales.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.siteLocales.error) as string | null | undefined;
  const saveCatalog = useCatalogSubmit();
  const previewCatalog = useCatalogSubmit();
  const migrationCatalog = useCatalogSubmit();

  if (loading || (loaded && loaded.orgId !== targetOrgId)) {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!loaded) {
    return loadError ? (
      <Alert variant="destructive">
        <AlertDescription>{loadError}</AlertDescription>
      </Alert>
    ) : null;
  }

  return (
    <SiteLocalesFields
      key={loaded.loadedAt}
      loaded={loaded}
      labels={labels}
      orgId={targetOrgId}
      loadError={loadError}
      saveCatalog={saveCatalog}
      previewCatalog={previewCatalog}
      migrationCatalog={migrationCatalog}
    />
  );
}
