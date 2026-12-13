import { useStateValue } from "@json-render/react";
import { DEFAULT_LOGIN_FORM_MESSAGES } from "@noname/catalog/login-form-labels";
import { useMemo, useState } from "react";
import { useAdminRouteState } from "../../../auth/admin-access";
import { Alert, AlertDescription } from "../../../components/ui/alert";
import { Button } from "../../../components/ui/button";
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
};

type LoginBrandingLabels = {
  title: string;
  description: string | null;
  saveLabel: string;
  savingLabel: string;
  publishLabel: string;
  publishingLabel: string;
  previewLoginLabel: string;
  draftSavedMessage: string;
  publishedMessage: string;
  loadingLabel: string;
  forbiddenLabel: string;
};

type LoginBrandingFormProps = ComponentCtx<LoginBrandingConfig & LoginBrandingLabels>;

function LoginBrandingFields({
  loaded,
  labels,
  loadError,
}: {
  loaded: LoginBrandingLoaded;
  labels: LoginBrandingLabels;
  loadError: string | null | undefined;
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
        <Label htmlFor="login-layout">Layout style</Label>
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
          <option value="centered">Centered card</option>
          <option value="split">Split (brand panel + form)</option>
        </select>
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brand-title">Brand title</Label>
        <Input
          id="brand-title"
          value={values.brandTitle}
          onChange={(e) => setValues((v) => ({ ...v, brandTitle: e.target.value }))}
          placeholder="Noname"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="brand-subtitle">Brand subtitle</Label>
        <Input
          id="brand-subtitle"
          value={values.brandSubtitle}
          onChange={(e) => setValues((v) => ({ ...v, brandSubtitle: e.target.value }))}
          placeholder="Platform demo"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="login-title">Form title</Label>
        <Input
          id="login-title"
          value={values.title}
          onChange={(e) => setValues((v) => ({ ...v, title: e.target.value }))}
          required
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="login-subtitle">Form subtitle</Label>
        <Input
          id="login-subtitle"
          value={values.subtitle}
          onChange={(e) => setValues((v) => ({ ...v, subtitle: e.target.value }))}
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="logo-url">Logo URL</Label>
        <Input
          id="logo-url"
          type="url"
          value={values.logoUrl}
          onChange={(e) => setValues((v) => ({ ...v, logoUrl: e.target.value }))}
          placeholder="https://…"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor="footer-text">Footer text</Label>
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
        <legend className="px-1 text-sm font-medium">Sign-in messages</legend>
        <p className="text-xs text-muted-foreground">
          Shown to customers when sign-in fails. Leave a field empty to keep the default wording.
        </p>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-refused">Wrong credentials</Label>
          <Input
            id="login-error-refused"
            value={values.errors.refused}
            placeholder={DEFAULT_LOGIN_FORM_MESSAGES.errors.refused}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, refused: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-session-expired">Session ended</Label>
          <Input
            id="login-error-session-expired"
            value={values.errors.sessionExpired}
            placeholder={DEFAULT_LOGIN_FORM_MESSAGES.errors.sessionExpired}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, sessionExpired: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-unreachable">Server unreachable</Label>
          <Input
            id="login-error-unreachable"
            value={values.errors.unreachable}
            placeholder={DEFAULT_LOGIN_FORM_MESSAGES.errors.unreachable}
            onChange={(e) =>
              setValues((v) => ({ ...v, errors: { ...v.errors, unreachable: e.target.value } }))
            }
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="login-error-generic">Anything else</Label>
          <Input
            id="login-error-generic"
            value={values.errors.generic}
            placeholder={DEFAULT_LOGIN_FORM_MESSAGES.errors.generic}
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
          <a href="/login" target="_blank" rel="noreferrer">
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
    <div className="max-w-lg">
      {labels.description ? (
        <p className="mb-6 text-sm text-muted-foreground">{labels.description}</p>
      ) : null}

      <LoginBrandingFields
        key={loaded.loadedAt}
        loaded={loaded}
        labels={labels}
        loadError={loadError}
      />
    </div>
  );
}

/**
 * The page opens because the projection included it; the write scope only narrows the editing surface
 * (ADMIN-ACCESS §5.1). A failed session read used to print a role message for this panel.
 */
export function LoginBrandingForm(props: LoginBrandingFormProps) {
  const write = useAdminRouteState("login");
  return (
    <AdminWriteScope state={write.state} onRetry={write.retry}>
      <LoginBrandingFormBody {...props} />
    </AdminWriteScope>
  );
}
