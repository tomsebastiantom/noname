import type { AdminComponentProps } from "@noname/catalog";
import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import { canonicalLocaleTag, localeUrlPrefix, type MissingLocalePolicy } from "@noname/documents";
import { useCallback, useEffect, useId, useMemo, useState } from "react";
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
import type { ComponentCtx } from "../../../core/components/types";
import { ApiFailureError, formatApiError } from "../../../lib/api";
import { localeDisplayName } from "../content/content-admin-format";
import {
  loadSiteLocales,
  migrateDefaultLocale,
  previewDefaultLocale,
  saveSiteLocales,
} from "./site-locales-client";

type SiteLocalesFormProps = ComponentCtx<AdminComponentProps<"SiteLocalesForm">>;

type PanelState = { status: "loading" } | { status: "ready" } | { status: "failed"; error: string };

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function localeLabel(locale: string): string {
  const display = localeDisplayName(locale);
  return display === locale ? locale : `${display} (${locale})`;
}

export function SiteLocalesForm({ props }: SiteLocalesFormProps) {
  const labels = props;
  const targetOrgId = labels.orgId?.trim() || null;
  const idPrefix = useId();
  const [panel, setPanel] = useState<PanelState>({ status: "loading" });
  const [locales, setLocales] = useState<string[]>([]);
  const [defaultLocale, setDefaultLocale] = useState("");
  const [policy, setPolicy] = useState<MissingLocalePolicy>("redirect");
  const [draftLocales, setDraftLocales] = useState<string[]>([]);
  const [draftPolicy, setDraftPolicy] = useState<MissingLocalePolicy>("redirect");
  const [newLocale, setNewLocale] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [migrationTarget, setMigrationTarget] = useState("");
  const [preview, setPreview] = useState<SiteLocaleMigrationPreviewDto | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [migrating, setMigrating] = useState(false);
  const [migrationError, setMigrationError] = useState<string | null>(null);

  const acceptSettings = useCallback((settings: SiteLocaleSettingsDto): void => {
    setLocales(settings.locales);
    setDefaultLocale(settings.defaultLocale);
    setPolicy(settings.missingLocalePolicy);
    setDraftLocales(settings.locales);
    setDraftPolicy(settings.missingLocalePolicy);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setPanel({ status: "loading" });
    loadSiteLocales(targetOrgId)
      .then((settings) => {
        if (cancelled) return;
        acceptSettings(settings);
        setPanel({ status: "ready" });
      })
      .catch((cause: unknown) => {
        if (cancelled) return;
        setPanel({ status: "failed", error: formatApiError(cause) });
      });
    return () => {
      cancelled = true;
    };
  }, [targetOrgId, acceptSettings]);

  const targetOptions = useMemo(
    () => draftLocales.filter((locale) => locale !== defaultLocale),
    [draftLocales, defaultLocale],
  );

  useEffect(() => {
    if (migrationTarget && targetOptions.includes(migrationTarget)) return;
    setMigrationTarget(targetOptions[0] ?? "");
    setPreview(null);
    setMigrationError(null);
  }, [migrationTarget, targetOptions]);

  const dirty = JSON.stringify(draftLocales) !== JSON.stringify(locales) || draftPolicy !== policy;

  function addLocale(): void {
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
    setDraftLocales([...draftLocales, canonical]);
    setNewLocale("");
    setSuccess(null);
    setPreview(null);
  }

  function removeLocale(locale: string): void {
    if (locale === defaultLocale) return;
    if (!window.confirm(filled(labels.removeConfirmTemplate, { locale }))) return;
    setDraftLocales(draftLocales.filter((candidate) => candidate !== locale));
    setSuccess(null);
    setPreview(null);
  }

  async function saveLanguages(): Promise<void> {
    setSaving(true);
    setError(null);
    setSuccess(null);
    setPreview(null);
    try {
      const saved = await saveSiteLocales(
        {
          locales: draftLocales,
          missingLocalePolicy: draftPolicy,
        } satisfies SiteLocaleSettingsUpdate,
        targetOrgId,
      );
      acceptSettings(saved);
      setSuccess(labels.savedMessage);
    } catch (cause: unknown) {
      setError(formatApiError(cause));
    } finally {
      setSaving(false);
    }
  }

  async function reviewDefaultChange(): Promise<void> {
    if (dirty || !migrationTarget) return;
    setPreviewing(true);
    setMigrationError(null);
    try {
      setPreview(await previewDefaultLocale(migrationTarget, targetOrgId));
    } catch (cause: unknown) {
      setMigrationError(formatApiError(cause));
    } finally {
      setPreviewing(false);
    }
  }

  async function confirmDefaultChange(): Promise<void> {
    if (!preview || preview.conflicts.length > 0) return;
    setMigrating(true);
    setMigrationError(null);
    try {
      const saved = await migrateDefaultLocale(
        { defaultLocale: preview.targetDefaultLocale, digest: preview.digest },
        targetOrgId,
      );
      acceptSettings(saved);
      setPreview(null);
      setSuccess(filled(labels.migrationSavedTemplate, { locale: saved.defaultLocale }));
    } catch (cause: unknown) {
      setMigrationError(
        cause instanceof ApiFailureError && cause.status === 409
          ? labels.migrationStaleLabel
          : formatApiError(cause),
      );
    } finally {
      setMigrating(false);
    }
  }

  if (panel.status === "loading") {
    return <p className="text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (panel.status === "failed") {
    return (
      <Alert variant="destructive">
        <AlertDescription>{panel.error}</AlertDescription>
      </Alert>
    );
  }

  const changedRoutes = preview
    ? preview.counts.defaultRoutesPrefixed + preview.counts.targetRoutesPromoted
    : 0;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <Card>
        <CardHeader>
          <CardTitle>{labels.title}</CardTitle>
          <CardDescription>{labels.description}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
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
                  <span className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm">{localeLabel(locale)}</span>
                    {locale === defaultLocale ? (
                      <Badge variant="success">{labels.defaultBadgeLabel}</Badge>
                    ) : null}
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={locale === defaultLocale}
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
                <Button type="button" variant="outline" onClick={addLocale}>
                  {labels.addLocaleButtonLabel}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{labels.localeCodeHint}</p>
              {addError ? <p className="text-xs text-destructive">{addError}</p> : null}
            </div>
          </section>

          <fieldset className="flex flex-col gap-2">
            <legend className="text-sm font-medium">{labels.policyTitle}</legend>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="radio"
                name={`${idPrefix}-missing-policy`}
                checked={draftPolicy === "redirect"}
                onChange={() => {
                  setDraftPolicy("redirect");
                  setPreview(null);
                  setSuccess(null);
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
                onChange={() => {
                  setDraftPolicy("not_found");
                  setPreview(null);
                  setSuccess(null);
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

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
          {success ? (
            <Alert>
              <AlertDescription>{success}</AlertDescription>
            </Alert>
          ) : null}

          <div>
            <Button type="button" disabled={saving} onClick={() => void saveLanguages()}>
              {saving ? labels.savingLabel : labels.saveLabel}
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
            <Label htmlFor={`${idPrefix}-new-default`}>{labels.defaultChangeSelectLabel}</Label>
            {targetOptions.length === 0 ? (
              <p className="text-sm text-muted-foreground">{labels.defaultChangeNoTargetLabel}</p>
            ) : (
              <select
                id={`${idPrefix}-new-default`}
                className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                value={migrationTarget}
                disabled={dirty || previewing || migrating}
                onChange={(event) => {
                  setMigrationTarget(event.target.value);
                  setPreview(null);
                  setMigrationError(null);
                }}
              >
                {targetOptions.map((locale) => (
                  <option key={locale} value={locale}>
                    {localeLabel(locale)}
                  </option>
                ))}
              </select>
            )}
            {dirty ? (
              <p className="text-xs text-muted-foreground">{labels.saveBeforeMigrationLabel}</p>
            ) : null}
            {targetOptions.length > 0 ? (
              <div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={dirty || previewing || migrating || !migrationTarget}
                  onClick={() => void reviewDefaultChange()}
                >
                  {previewing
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

          {preview ? (
            <section className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3">
              <p className="text-sm">
                {filled(labels.migrationSummaryTemplate, {
                  defaultRoutes: preview.counts.defaultRoutesPrefixed,
                  targetRoutes: preview.counts.targetRoutesPromoted,
                  target: preview.targetDefaultLocale,
                  oldPrefix: localeUrlPrefix(preview.currentDefaultLocale),
                  unchanged: preview.counts.routesUnchanged,
                })}
              </p>
              {preview.counts.unprefixedUrlsReplaced > 0 ? (
                <p className="text-sm">
                  {filled(labels.migrationReplacedTemplate, {
                    count: preview.counts.unprefixedUrlsReplaced,
                    target: preview.targetDefaultLocale,
                    old: preview.currentDefaultLocale,
                  })}
                </p>
              ) : null}
              {preview.counts.unprefixedUrlsBecomingMissing > 0 ? (
                <p className="text-sm">
                  {filled(labels.migrationMissingTemplate, {
                    count: preview.counts.unprefixedUrlsBecomingMissing,
                    target: preview.targetDefaultLocale,
                  })}
                </p>
              ) : null}
              {preview.counts.conflicts > 0 ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium text-destructive">
                    {filled(labels.migrationConflictsTitleTemplate, {
                      count: preview.counts.conflicts,
                    })}
                  </p>
                  <p className="text-xs text-muted-foreground">{labels.migrationConflictsHelp}</p>
                  <ul className="list-disc pl-5 text-xs">
                    {preview.conflicts.map((conflict) => (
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
                    {preview.changes.map((change) => (
                      <li key={change.routeId} className="flex flex-wrap gap-1 font-mono">
                        <span>{change.currentUrl}</span>
                        <span aria-hidden>→</span>
                        <span>{change.nextUrl}</span>
                      </li>
                    ))}
                  </ul>
                  {preview.changesTruncated ? (
                    <p className="text-xs text-muted-foreground">
                      {filled(labels.migrationShownTemplate, {
                        shown: preview.changes.length,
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
                  disabled={migrating || preview.conflicts.length > 0}
                  onClick={() => void confirmDefaultChange()}
                >
                  {migrating ? labels.migrationConfirmingLabel : labels.migrationConfirmLabel}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  disabled={migrating}
                  onClick={() => {
                    setPreview(null);
                    setMigrationError(null);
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
