import { useStateValue } from "@json-render/react";
import { useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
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
import type { LoginBrandingLoaded } from "../../../core/actions/layout";
import { ADMIN_STATE } from "../../../core/admin-state";
import { useMountAction } from "../../../core/components/MountAction";
import type { ComponentCtx } from "../../../core/components/types";
import { mergeCatalogError, useCatalogSubmit } from "../../../core/use-catalog-submit";
import type { LoginBrandingValues } from "../../../data/login-branding";
import { AdminWriteScope } from "../shared/AdminWriteScope";

type LoginBrandingConfig = {
  segment: string;
  previewLoginHref: string;
};

type LoginBrandingLabels = {
  title: string;
  description: string | null;
  saveLabel: string;
  savingLabel: string;
  previewLoginLabel: string;
  draftSavedMessage: string;
  loadingLabel: string;
  forbiddenLabel: string;
  layoutStyleLabel: string;
  layoutCenteredOptionLabel: string;
  layoutSplitOptionLabel: string;
  brandTitleLabel: string;
  brandSubtitleLabel: string;
  formTitleLabel: string;
  formSubtitleLabel: string;
  logoUrlLabel: string;
  logoUrlPlaceholder: string;
  footerTextLabel: string;
  signInMessagesLegend: string;
  signInMessagesHint: string;
  wrongCredentialsLabel: string;
  sessionEndedLabel: string;
  serverUnreachableLabel: string;
  anythingElseLabel: string;
  errorRefusedPlaceholder: string;
  errorSessionExpiredPlaceholder: string;
  errorUnreachablePlaceholder: string;
  errorGenericPlaceholder: string;
};

type LoginBrandingFormProps = ComponentCtx<LoginBrandingConfig & LoginBrandingLabels>;

function LoginBrandingFields({
  loaded,
  labels,
  loadError,
  previewLoginHref,
}: {
  loaded: LoginBrandingLoaded;
  labels: LoginBrandingLabels;
  loadError: string | null | undefined;
  previewLoginHref: string;
}) {
  const { run, executeAction, error, success } = useCatalogSubmit();
  const [saving, setSaving] = useState(false);
  const [values, setValues] = useState<LoginBrandingValues>(loaded.values);

  async function save() {
    await run(
      async () => {
        await executeAction("saveLoginBranding", { values });
      },
      {
        successMessage: labels.draftSavedMessage,
        onPendingChange: setSaving,
      },
    );
  }

  const displayError = mergeCatalogError(error, loadError);

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="login-layout">{labels.layoutStyleLabel}</Label>
        <select
          id="login-layout"
          value={values.layout}
          onChange={(e) =>
            setValues((v) => ({
              ...v,
              layout: e.target.value === "split" ? "split" : "centered",
            }))
          }
          className="rounded-md border border-input bg-background px-3 py-2 text-sm"
        >
          <option value="centered">{labels.layoutCenteredOptionLabel}</option>
          <option value="split">{labels.layoutSplitOptionLabel}</option>
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brand-title">{labels.brandTitleLabel}</Label>
        <Input
          id="brand-title"
          value={values.brandTitle}
          onChange={(e) => setValues((v) => ({ ...v, brandTitle: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brand-subtitle">{labels.brandSubtitleLabel}</Label>
        <Input
          id="brand-subtitle"
          value={values.brandSubtitle}
          onChange={(e) => setValues((v) => ({ ...v, brandSubtitle: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="login-title">{labels.formTitleLabel}</Label>
        <Input
          id="login-title"
          value={values.title}
          onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
          required
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="login-subtitle">{labels.formSubtitleLabel}</Label>
        <Input
          id="login-subtitle"
          value={values.subtitle}
          onChange={(e) => setValues((v) => ({ ...v, subtitle: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="logo-url">{labels.logoUrlLabel}</Label>
        <Input
          id="logo-url"
          type="url"
          value={values.logoUrl}
          onChange={(e) => setValues((v) => ({ ...v, logoUrl: e.target.value }))}
          placeholder={labels.logoUrlPlaceholder}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="footer-text">{labels.footerTextLabel}</Label>
        <Input
          id="footer-text"
          value={values.footerText}
          onChange={(e) => setValues((v) => ({ ...v, footerText: e.target.value }))}
        />
      </div>

      {/*
        Failure copy: the store edits the sentence for a failure the client already classifies. Empty means "use the
        shipped wording", which is why every placeholder shows the default — clearing a field restores it.
      */}
      <fieldset className="flex flex-col gap-3 rounded-md border border-border p-3">
        <legend className="px-1 text-sm font-medium">{labels.signInMessagesLegend}</legend>
        <p className="text-xs text-muted-foreground">{labels.signInMessagesHint}</p>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-refused">{labels.wrongCredentialsLabel}</Label>
          <Input
            id="login-error-refused"
            value={values.errors.refused}
            placeholder={labels.errorRefusedPlaceholder}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, refused: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-session-expired">{labels.sessionEndedLabel}</Label>
          <Input
            id="login-error-session-expired"
            value={values.errors.sessionExpired}
            placeholder={labels.errorSessionExpiredPlaceholder}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, sessionExpired: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-unreachable">{labels.serverUnreachableLabel}</Label>
          <Input
            id="login-error-unreachable"
            value={values.errors.unreachable}
            placeholder={labels.errorUnreachablePlaceholder}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, unreachable: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-generic">{labels.anythingElseLabel}</Label>
          <Input
            id="login-error-generic"
            value={values.errors.generic}
            placeholder={labels.errorGenericPlaceholder}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, generic: e.target.value } }))
            }
          />
        </div>
      </fieldset>

      {displayError && (
        <Alert variant="destructive">
          <AlertDescription>{displayError}</AlertDescription>
        </Alert>
      )}
      {success && (
        <Alert>
          <AlertDescription>{success}</AlertDescription>
        </Alert>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={saving}>
          {saving ? labels.savingLabel : labels.saveLabel}
        </Button>
        <Button type="button" variant="ghost" asChild>
          <a href={previewLoginHref} target="_blank" rel="noreferrer">
            {labels.previewLoginLabel}
          </a>
        </Button>
      </div>
    </form>
  );
}

function LoginBrandingFormBody({ props }: LoginBrandingFormProps) {
  const labels = props;
  const segment = props.segment || "default";
  const loadParams = useMemo(() => ({ segment }), [segment]);
  useMountAction("loadLoginBranding", loadParams);

  const loaded = useStateValue(ADMIN_STATE.loginBranding.loaded) as
    | LoginBrandingLoaded
    | null
    | undefined;
  const loading = (useStateValue(ADMIN_STATE.loginBranding.loading) as boolean | undefined) ?? true;
  const loadError = useStateValue(ADMIN_STATE.loginBranding.error) as string | null | undefined;

  if (loading) {
    return <p className="text-sm text-muted-foreground">{labels.loadingLabel}</p>;
  }

  if (!loaded) {
    return null;
  }

  return (
    <Card className="max-w-3xl">
      <CardHeader>
        <CardTitle>{labels.title}</CardTitle>
        {labels.description ? <CardDescription>{labels.description}</CardDescription> : null}
      </CardHeader>
      <CardContent>
        <LoginBrandingFields
          key={loaded.loadedAt}
          loaded={loaded}
          labels={labels}
          loadError={loadError}
          previewLoginHref={props.previewLoginHref}
        />
      </CardContent>
    </Card>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the editing surface
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function LoginBrandingForm(props: LoginBrandingFormProps) {
  const write = useAdminRouteState("auth");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <LoginBrandingFormBody {...props} />
    </AdminWriteScope>
  );
}
