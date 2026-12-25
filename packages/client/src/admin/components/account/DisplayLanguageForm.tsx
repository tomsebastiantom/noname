import { useStateValue } from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { useId, useState } from "react";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../../components/ui/card";
import { Label } from "../../../components/ui/label";
import type { UserPreferencesLoaded } from "../../../core/actions/user-preferences";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import {
  type CatalogSubmit,
  mergeCatalogError,
  useCatalogSubmit,
} from "../../../core/use-catalog-submit";

type DisplayLanguageLabels = AdminComponentProps<"DisplayLanguageForm">;
type DisplayLanguageFormProps = ComponentCtx<DisplayLanguageLabels>;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/** The autonym label the server shipped for one locale, or the locale tag itself. */
function languageLabel(loaded: UserPreferencesLoaded, locale: string): string {
  return loaded.displayLanguage.options.find((option) => option.locale === locale)?.label ?? locale;
}

function DisplayLanguageFields({
  loaded,
  labels,
  loadError,
  saveCatalog,
}: {
  loaded: UserPreferencesLoaded;
  labels: DisplayLanguageLabels;
  loadError: string | null | undefined;
  saveCatalog: CatalogSubmit;
}) {
  const idPrefix = useId();
  const preference = loaded.preferences.displayLocale;
  const context = loaded.displayLanguage;
  // The API reports the stored preference verbatim. A stale tag (its pack is gone) is not an
  // active preference: resolution uses the fallback/base. Keep the raw value visible as a disabled
  // option so the user can see the stored state and choose "Use platform default" to clear it.
  const stalePreference =
    preference !== null && !context.options.some((option) => option.locale === preference)
      ? preference
      : null;
  const activePreference = preference !== null && stalePreference === null ? preference : null;
  const [draft, setDraft] = useState(() => preference ?? "");

  const busy = saveCatalog.pending;
  const effectiveSource =
    activePreference !== null
      ? labels.sourcePreferenceLabel
      : context.fallbackLocale !== null
        ? labels.sourceFallbackLabel
        : labels.sourceBaseLabel;
  const fallbackNote =
    context.fallbackLocale !== null && activePreference !== null
      ? filled(labels.fallbackNoteTemplate, {
          language: languageLabel(loaded, context.fallbackLocale),
        })
      : null;
  const selectable = context.options.length >= 2;
  const dirty = (draft === "" ? null : draft) !== preference;
  const displayError = mergeCatalogError(saveCatalog.error, loadError);

  async function saveLanguage(): Promise<void> {
    // `null` clears the preference ("Use platform default"); the action treats an absent value the
    // same way (json-render drops literal null params on the way to a handler).
    await saveCatalog.submit({
      action: "saveDisplayLanguage",
      params: { displayLocale: draft === "" ? null : draft },
      successMessage: labels.savedMessage,
    });
  }

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description && <CardDescription>{labels.description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <p className="text-sm">
            {filled(labels.effectiveTemplate, {
              language: languageLabel(loaded, context.effectiveLocale),
              source: effectiveSource,
            })}
          </p>
          {fallbackNote ? <p className="text-xs text-muted-foreground">{fallbackNote}</p> : null}
        </div>

        {selectable ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveLanguage();
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${idPrefix}-display-language`}>{labels.preferenceLabel}</Label>
              <select
                id={`${idPrefix}-display-language`}
                className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                value={draft}
                disabled={busy}
                onChange={(event) => {
                  // `?? ""` guards engines/test DOMs that report no value for the "use platform
                  // default" (empty) option; a real browser always yields a string.
                  setDraft(event.target.value ?? "");
                  saveCatalog.reset();
                }}
              >
                <option value="">{labels.usePlatformDefaultLabel}</option>
                {stalePreference ? (
                  <option value={stalePreference} disabled>
                    {stalePreference}
                  </option>
                ) : null}
                {context.options.map((option) => (
                  <option key={option.locale} value={option.locale}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">{labels.optionsHint}</p>
            </div>

            {displayError ? (
              <Alert variant="destructive">
                <AlertDescription>{displayError}</AlertDescription>
              </Alert>
            ) : null}
            {/*
              Render the notice from the CURRENT labels, never from the string captured when the
              save was submitted: a preference switch re-renders this form with the new language's
              copy, so a captured pre-switch string would show yesterday's language (walk finding 7).
              `saveCatalog.success` is only the "a save just succeeded" flag; it is cleared by the
              next edit (`saveCatalog.reset`) and by the next submit (`useCatalogSubmit.run`).
            */}
            {saveCatalog.success ? (
              <Alert>
                <AlertDescription>{labels.savedMessage}</AlertDescription>
              </Alert>
            ) : null}

            <div>
              <Button type="submit" disabled={busy || !dirty}>
                {busy ? labels.savingLabel : labels.saveLabel}
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-muted-foreground">{labels.singlePackHint}</p>
            {displayError ? (
              <Alert variant="destructive">
                <AlertDescription>{displayError}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Personal display-language card (M3; placement corrected 2026-12-24).
 *
 * One spec-driven component for the tenant My account page and the platform console My account
 * page. It never calls `fetch`: the mount action loads the caller's account preferences into
 * `$state`; the inner form drafts the selection and `useCatalogSubmit` saves through the catalog
 * action, which refreshes the caller's admin labels. The option list is every seeded admin pack
 * (server-computed) — never the tenant's site languages — and there is no site-default row: this
 * preference changes only the admin interface, never the public site.
 */
export function DisplayLanguageForm({ props }: DisplayLanguageFormProps) {
  const labels = props;
  useMountAction("loadUserPreferences");

  const loaded = useStateValue(ADMIN_STATE.userPreferences.loaded) as
    | UserPreferencesLoaded
    | null
    | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.userPreferences.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.userPreferences.error) as string | null | undefined;
  const saveCatalog = useCatalogSubmit();

  if (loading) {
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
    <DisplayLanguageFields
      key={loaded.loadedAt}
      loaded={loaded}
      labels={labels}
      loadError={loadError}
      saveCatalog={saveCatalog}
    />
  );
}
