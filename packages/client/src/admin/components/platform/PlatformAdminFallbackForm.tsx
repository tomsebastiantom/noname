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
import type { PlatformAdminLanguageLoaded } from "../../../core/actions/user-preferences";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import {
  type CatalogSubmit,
  mergeCatalogError,
  useCatalogSubmit,
} from "../../../core/use-catalog-submit";

type PlatformAdminFallbackLabels = AdminComponentProps<"PlatformAdminFallbackForm">;
type PlatformAdminFallbackFormProps = ComponentCtx<PlatformAdminFallbackLabels>;

function filled(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

function languageLabel(loaded: PlatformAdminLanguageLoaded, locale: string): string {
  return loaded.options.find((option) => option.locale === locale)?.label ?? locale;
}

function PlatformAdminFallbackFields({
  loaded,
  labels,
  loadError,
  saveCatalog,
}: {
  loaded: PlatformAdminLanguageLoaded;
  labels: PlatformAdminFallbackLabels;
  loadError: string | null | undefined;
  saveCatalog: CatalogSubmit;
}) {
  const idPrefix = useId();
  const [draft, setDraft] = useState(() => loaded.fallbackLocale ?? "");

  const busy = saveCatalog.pending;
  const selectable = loaded.options.length >= 2;
  const dirty = (draft === "" ? null : draft) !== loaded.fallbackLocale;
  const displayError = mergeCatalogError(saveCatalog.error, loadError);
  const effective = loaded.fallbackLocale
    ? filled(labels.effectiveTemplate, {
        language: languageLabel(loaded, loaded.fallbackLocale),
      })
    : labels.effectiveNoneLabel;

  async function saveFallback(): Promise<void> {
    await saveCatalog.submit({
      action: "savePlatformAdminLanguage",
      params: { fallbackLocale: draft === "" ? null : draft },
      successMessage: labels.savedMessage,
    });
  }

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description && <CardDescription>{labels.description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">{effective}</p>

        {selectable ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveFallback();
            }}
            className="flex flex-col gap-4"
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${idPrefix}-platform-fallback`}>{labels.fallbackLabel}</Label>
              <select
                id={`${idPrefix}-platform-fallback`}
                className="h-9 w-full max-w-sm rounded-md border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                value={draft}
                disabled={busy}
                onChange={(event) => {
                  // `?? ""` guards engines/test DOMs that report no value for the "no fallback"
                  // (empty) option; a real browser always yields a string.
                  setDraft(event.target.value ?? "");
                  saveCatalog.reset();
                }}
              >
                <option value="">{labels.useBaseLabel}</option>
                {loaded.options.map((option) => (
                  <option key={option.locale} value={option.locale}>
                    {option.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground">{labels.optionsHint}</p>
            </div>

            <p className="text-xs text-muted-foreground">{labels.refreshNote}</p>

            {displayError ? (
              <Alert variant="destructive">
                <AlertDescription>{displayError}</AlertDescription>
              </Alert>
            ) : null}
            {/*
              Same rule as DisplayLanguageForm: the notice uses the CURRENT labels so a fallback
              switch to/from French never leaves the previous language's "saved" sentence on screen
              (walk finding 7). `saveCatalog.success` is only the "a save just succeeded" flag and is
              cleared on the next edit or submit.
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
 * Platform-wide admin-UI fallback language setting (M3, platform-only).
 *
 * Loads `{fallbackLocale, baseLocale, options}` through the mount action, drafts the selection and
 * saves through the catalog action. Saving refreshes the caller's own labels immediately; it never
 * changes site content, a tenant's default language or a tenant's enabled languages. When fewer than
 * two packs are seeded the selector is hidden and the effective fallback is still shown.
 */
export function PlatformAdminFallbackForm({ props }: PlatformAdminFallbackFormProps) {
  const labels = props;
  useMountAction("loadPlatformAdminLanguage");

  const loaded = useStateValue(ADMIN_STATE.platformLanguage.loaded) as
    | PlatformAdminLanguageLoaded
    | null
    | undefined;
  const loading =
    (useStateValue(ADMIN_STATE.platformLanguage.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.platformLanguage.error) as string | null | undefined;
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
    <PlatformAdminFallbackFields
      key={loaded.loadedAt}
      loaded={loaded}
      labels={labels}
      loadError={loadError}
      saveCatalog={saveCatalog}
    />
  );
}
