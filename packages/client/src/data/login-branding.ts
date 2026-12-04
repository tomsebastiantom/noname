/** Read/write login branding — settings data, not a layout copy. */
import { tenantSettingsRouteTable } from "@noname/contracts";
import { overlayLoginBranding, readLoginBranding } from "@noname/documents";
import { apiFetch, apiFetchVoid } from "../lib/api";

export interface LoginBrandingValues {
  layout: "centered" | "split";
  brandTitle: string;
  brandSubtitle: string;
  title: string;
  subtitle: string;
  logoUrl: string;
  footerText: string;
}

const DEFAULTS: LoginBrandingValues = {
  layout: "centered",
  brandTitle: "",
  brandSubtitle: "",
  title: "Welcome back",
  subtitle: "",
  logoUrl: "",
  footerText: "",
};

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
  };
}

interface LoginBrandingSettingsBody {
  data?: {
    branding?: {
      displayName?: string | null;
      brandSubtitle?: string | null;
      logoUrl?: string | null;
      footerText?: string | null;
    };
    auth?: {
      login?: {
        layout?: "centered" | "split";
        title?: string | null;
        subtitle?: string | null;
      };
    };
  };
}

export async function loadLoginBrandingSettings(): Promise<LoginBrandingValues> {
  const body = await apiFetch<LoginBrandingSettingsBody>(
    tenantSettingsRouteTable.tenantSettings.path,
  ).catch(() => ({}) as LoginBrandingSettingsBody);
  const branding = body.data?.branding ?? {};
  const login = body.data?.auth?.login ?? {};
  return {
    layout: login.layout === "split" ? "split" : "centered",
    brandTitle: branding.displayName ?? "",
    brandSubtitle: branding.brandSubtitle ?? "",
    title: login.title ?? DEFAULTS.title,
    subtitle: login.subtitle ?? "",
    logoUrl: branding.logoUrl ?? "",
    footerText: branding.footerText ?? "",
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
  }).spec;
}
