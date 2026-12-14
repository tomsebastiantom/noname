/** Read/write login branding — settings data, not a layout copy. */
import { tenantSettingsRouteTable } from "@noname/contracts";
import {
  LOGIN_ERROR_KEYS,
  type LoginErrorCopy,
  overlayLoginBranding,
  readLoginBranding,
} from "@noname/documents";
import { DEFAULT_LOGIN_FORM_VIEWS } from "../core/login-form-labels";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";

export type LoginErrorValues = Record<keyof LoginErrorCopy, string>;

export interface LoginBrandingValues {
  layout: "centered" | "split";
  brandTitle: string;
  brandSubtitle: string;
  title: string;
  subtitle: string;
  logoUrl: string;
  footerText: string;
  /** Store wording for sign-in failures; empty means "use the shipped sentence". */
  errors: LoginErrorValues;
}

const NO_ERROR_COPY: LoginErrorValues = {
  refused: "",
  sessionExpired: "",
  unreachable: "",
  generic: "",
};

const DEFAULTS: LoginBrandingValues = {
  layout: "centered",
  brandTitle: "",
  brandSubtitle: "",
  title: DEFAULT_LOGIN_FORM_VIEWS.login.title,
  subtitle: "",
  logoUrl: "",
  footerText: "",
  errors: { ...NO_ERROR_COPY },
};

/** Trim a store's failure copy to what it actually set: blanks fall back, so a cleared field restores the default. */
function errorCopy(values: LoginErrorValues): LoginErrorCopy {
  const copy: LoginErrorCopy = {};
  for (const key of LOGIN_ERROR_KEYS) {
    const value = values[key]?.trim();
    copy[key] = value ? value : null;
  }
  return copy;
}

export function extractLoginBranding(spec: Record<string, unknown>): LoginBrandingValues {
  // The element/prop mapping lives in @noname/documents, shared with the edge response path.
  const raw = readLoginBranding(spec);

  return {
    layout: raw.layout ?? DEFAULTS.layout,
    brandTitle: raw.brandTitle ?? "",
    brandSubtitle: raw.brandSubtitle ?? "",
    title: raw.title ?? DEFAULTS.title,
    subtitle: raw.subtitle ?? "",
    logoUrl: raw.logoUrl ?? "",
    footerText: raw.footerText ?? "",
    errors: {
      refused: raw.errors.refused ?? "",
      sessionExpired: raw.errors.sessionExpired ?? "",
      unreachable: raw.errors.unreachable ?? "",
      generic: raw.errors.generic ?? "",
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export async function loadLoginBrandingSettings(): Promise<LoginBrandingValues> {
  const settings = await apiFetchDataParsed(
    tenantSettingsRouteTable.tenantSettings.path,
    tenantSettingsRouteTable.tenantSettings.response,
  ).catch(() => null);
  const branding: Record<string, unknown> =
    settings && isRecord(settings.branding) ? settings.branding : {};
  const auth: Record<string, unknown> = settings && isRecord(settings.auth) ? settings.auth : {};
  const login = isRecord(auth.login) ? auth.login : {};
  const storedErrors = isRecord(login.errors) ? login.errors : {};
  return {
    layout: login.layout === "split" ? "split" : "centered",
    brandTitle: optionalString(branding.displayName) ?? "",
    brandSubtitle: optionalString(branding.brandSubtitle) ?? "",
    title: optionalString(login.title) ?? DEFAULTS.title,
    subtitle: optionalString(login.subtitle) ?? "",
    logoUrl: optionalString(branding.logoUrl) ?? "",
    footerText: optionalString(branding.footerText) ?? "",
    errors: {
      refused: optionalString(storedErrors.refused) ?? "",
      sessionExpired: optionalString(storedErrors.sessionExpired) ?? "",
      unreachable: optionalString(storedErrors.unreachable) ?? "",
      generic: optionalString(storedErrors.generic) ?? "",
    },
  };
}

export async function saveLoginBrandingSettings(values: LoginBrandingValues): Promise<void> {
  await apiFetchVoid(tenantSettingsRouteTable.updateTenantSettings.path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      branding: {
        displayName: values.brandTitle.trim() || null,
        brandSubtitle: values.brandSubtitle.trim() || null,
        logoUrl: values.logoUrl.trim() || null,
        footerText: values.footerText.trim() || null,
      },
      auth: {
        login: {
          layout: values.layout,
          title: values.title.trim() || null,
          subtitle: values.subtitle.trim() || null,
          // A cleared field is sent as `null`, which removes the store's sentence and restores the shipped one.
          errors: {
            refused: values.errors.refused.trim() || null,
            sessionExpired: values.errors.sessionExpired.trim() || null,
            unreachable: values.errors.unreachable.trim() || null,
            generic: values.errors.generic.trim() || null,
          },
        },
      },
    }),
  });
}

export function applyLoginBranding(
  spec: Record<string, unknown>,
  values: LoginBrandingValues,
): Record<string, unknown> {
  // Admin editor policy: an emptied field clears the value in the spec. The response path keeps the product
  // default instead, because a tenant that never set a title should not blank the shared one.
  return overlayLoginBranding(spec, {
    layout: values.layout,
    brandTitle: values.brandTitle.trim() || null,
    brandSubtitle: values.brandSubtitle.trim() || null,
    title: values.title.trim() || DEFAULTS.title,
    subtitle: values.subtitle.trim() || null,
    logoUrl: values.logoUrl.trim() || null,
    footerText: values.footerText.trim() || null,
    errors: errorCopy(values.errors),
  }).spec;
}
