import {
  authAccountPath,
  authAccountRouteTable,
  authConfigSchema,
  contentRouteTable,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { coerceScalarString } from "@noname/shared";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { requireStoreSlug } from "./org";

export type AuthProvider = "google" | "github" | "apple";

export const ALL_AUTH_PROVIDERS: AuthProvider[] = ["google", "github", "apple"];

export interface AuthProviderEntryState {
  providerKey: AuthProvider;
  name: string;
  enabled: boolean;
}

export interface AuthSettingsState {
  allowPassword: boolean;
  allowSignUp: boolean;
  allowPasswordReset: boolean;
  requireMfaForAdmin: boolean;
  authProviders: AuthProviderEntryState[];
  googleConfigured: boolean;
  githubConfigured: boolean;
  appleConfigured: boolean;
}

function idpConfigured(
  idpIds: Record<string, string> | undefined,
  provider: AuthProvider,
): boolean {
  return Boolean(idpIds?.[provider]?.trim());
}

export async function loadAuthProviderEntries(): Promise<AuthProviderEntryState[]> {
  // The provider rows are content documents: the content table owns the path, and each row's payload is read field by field below.
  const rows = await apiFetchDataParsed(
    contentRouteTable.list.path.replace(":type", "auth_provider"),
    contentRouteTable.list.response,
  ).catch(() => []);

  const entries: AuthProviderEntryState[] = [];
  for (const row of rows) {
    const providerKey = coerceScalarString(row.data?.provider_key).trim().toLowerCase();
    if (!ALL_AUTH_PROVIDERS.includes(providerKey as AuthProvider)) continue;

    entries.push({
      providerKey: providerKey as AuthProvider,
      name: coerceScalarString(row.data?.name, providerKey).trim(),
      enabled: row.data?.enabled !== false,
    });
  }

  return entries;
}

export async function loadAuthSettings(): Promise<AuthSettingsState> {
  const storeSlug = requireStoreSlug();

  const [config, settings, authProviders] = await Promise.all([
    apiFetchDataParsed(authAccountPath(authAccountRouteTable.config, storeSlug), authConfigSchema),
    apiFetchDataParsed(
      tenantSettingsRouteTable.tenantSettings.path,
      tenantSettingsRouteTable.tenantSettings.response,
    ).catch(() => null),
    loadAuthProviderEntries(),
  ]);

  const idpIds = settings?.auth?.idpIds ?? {};

  return {
    // The contract guarantees the three booleans; only the MFA switch is optional in the document.
    allowPassword: config.allowPassword,
    allowSignUp: config.allowSignUp,
    allowPasswordReset: config.allowPasswordReset,
    requireMfaForAdmin: config.requireMfaForAdmin === true,
    authProviders,
    googleConfigured: idpConfigured(idpIds, "google"),
    githubConfigured: idpConfigured(idpIds, "github"),
    appleConfigured: idpConfigured(idpIds, "apple"),
  };
}

export async function saveAuthConfig(input: {
  allowPassword: boolean;
  allowSignUp?: boolean;
  allowPasswordReset?: boolean;
  requireMfaForAdmin?: boolean;
  googleOAuth?: { clientId: string; clientSecret: string };
  githubOAuth?: { clientId: string; clientSecret: string };
  appleOAuth?: { clientId: string; teamId: string; keyId: string; privateKey: string };
}): Promise<void> {
  const storeSlug = requireStoreSlug();

  await apiFetchVoid(authAccountPath(authAccountRouteTable.updateConfig, storeSlug), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}
