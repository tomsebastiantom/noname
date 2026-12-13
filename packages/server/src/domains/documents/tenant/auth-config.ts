import type { MediaRef, TenantAuthConfig } from "../../../kernel/documents/ports";
import { parseDocumentRef } from "../../../kernel/documents/refs";
import { isSupportedLoginProvider } from "../content-types/auth-provider";

export type { TenantAuthConfig };

export const DEFAULT_TENANT_AUTH: TenantAuthConfig = {
  providers: [],
  idpIds: {},
  allowPassword: true,
  allowSignUp: false,
  allowPasswordReset: true,
  requireMfaForAdmin: false,
  // D11: avatars are readable only by signed-in members of the store unless a tenant admin says otherwise.
  avatarVisibility: "team",
  providerLabels: {},
  providerIconAssets: {},
  login: { layout: "centered", title: null, subtitle: null },
};

/**
 * Only the known failure codes, only trimmed non-empty strings.
 *
 * A store edits the sentence for a code the client already classifies; it never edits the vocabulary. An
 * unrecognised key is dropped here rather than stored and rendered later.
 */
function normalizeLoginErrorCopy(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const record = raw as Record<string, unknown>;
  for (const key of ["refused", "sessionExpired", "unreachable", "generic"] as const) {
    const value = record[key];
    if (typeof value === "string" && value.trim() !== "") out[key] = value.trim();
  }
  return out;
}

/** Normalize tenant settings `auth` JSON — icons use the same MediaRef shape as content fields. */ export function normalizeAuthConfig(
  raw: unknown,
): TenantAuthConfig {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ...DEFAULT_TENANT_AUTH };
  }
  const record = raw as Record<string, unknown>;
  const providers = Array.isArray(record.providers)
    ? record.providers.filter(
        (p): p is string => typeof p === "string" && isSupportedLoginProvider(p),
      )
    : [];
  const idpIds: Record<string, string> = {};
  if (record.idpIds && typeof record.idpIds === "object" && !Array.isArray(record.idpIds)) {
    for (const [key, value] of Object.entries(record.idpIds as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim() !== "") {
        idpIds[key] = value.trim();
      }
    }
  }
  const providerLabels: Record<string, string> = {};
  if (
    record.providerLabels &&
    typeof record.providerLabels === "object" &&
    !Array.isArray(record.providerLabels)
  ) {
    for (const [key, value] of Object.entries(record.providerLabels as Record<string, unknown>)) {
      if (typeof value === "string" && value.trim() !== "") {
        providerLabels[key] = value.trim();
      }
    }
  }
  const providerIconAssets: Record<string, MediaRef> = {};
  if (
    record.providerIconAssets &&
    typeof record.providerIconAssets === "object" &&
    !Array.isArray(record.providerIconAssets)
  ) {
    for (const [key, value] of Object.entries(
      record.providerIconAssets as Record<string, unknown>,
    )) {
      const ref = parseDocumentRef(value);
      if (ref) providerIconAssets[key] = ref;
    }
  }
  const loginRaw =
    record.login && typeof record.login === "object" && !Array.isArray(record.login)
      ? (record.login as Record<string, unknown>)
      : {};
  const login = {
    layout: loginRaw.layout === "split" ? ("split" as const) : ("centered" as const),
    title: typeof loginRaw.title === "string" ? loginRaw.title : null,
    subtitle: typeof loginRaw.subtitle === "string" ? loginRaw.subtitle : null,
    errors: normalizeLoginErrorCopy(loginRaw.errors),
  };
  return {
    providers,
    idpIds,
    allowPassword: record.allowPassword !== false,
    allowSignUp: record.allowSignUp === true,
    allowPasswordReset: record.allowPasswordReset !== false,
    requireMfaForAdmin: record.requireMfaForAdmin === true,
    // An unrecognised or absent value is `team`: the privacy-preserving default, and the one a typo must not widen.
    avatarVisibility: record.avatarVisibility === "public" ? "public" : "team",
    providerLabels,
    providerIconAssets,
    login,
  };
}

/** Providers that are enabled AND have a ZITADEL IdP id configured for this org. */
export function enabledProviders(auth: TenantAuthConfig): string[] {
  return auth.providers.filter((provider) => {
    const id = auth.idpIds[provider]?.trim();
    return Boolean(id);
  });
}

export function idpIdForProvider(auth: TenantAuthConfig, provider: string): string | null {
  const id = auth.idpIds[provider]?.trim();
  return id || null;
}

export function mergeAuthConfig(
  current: TenantAuthConfig,
  patch: Partial<TenantAuthConfig>,
): TenantAuthConfig {
  return {
    providers: patch.providers ?? current.providers,
    allowPassword: patch.allowPassword ?? current.allowPassword,
    allowSignUp: patch.allowSignUp ?? current.allowSignUp ?? false,
    allowPasswordReset: patch.allowPasswordReset ?? current.allowPasswordReset ?? true,
    requireMfaForAdmin: patch.requireMfaForAdmin ?? current.requireMfaForAdmin ?? false,
    avatarVisibility: patch.avatarVisibility ?? current.avatarVisibility ?? "team",
    idpIds: { ...(patch.idpIds ?? current.idpIds) },
    providerLabels: { ...(patch.providerLabels ?? current.providerLabels ?? {}) },
    providerIconAssets: { ...(patch.providerIconAssets ?? current.providerIconAssets ?? {}) },
    // Failure copy merges per key: saving one sentence must not drop the others.
    login: {
      ...(current.login ?? {}),
      ...(patch.login ?? {}),
      errors: {
        ...(current.login?.errors ?? {}),
        ...(patch.login?.errors ?? {}),
      },
    },
  };
}
