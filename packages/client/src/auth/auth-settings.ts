import {
  authAccountPath,
  authAccountRouteTable,
  authConfigSchema,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { coerceScalarString } from "@noname/shared";
import { listEntriesPage } from "../documents/content-entries";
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
  /** Tenant-wide avatar exposure (L60, RFC D11). Read from `/config`; only an admin may change it. */
  avatarVisibility: AvatarVisibility;
  authProviders: AuthProviderEntryState[];
  googleConfigured: boolean;
  githubConfigured: boolean;
  appleConfigured: boolean;
}

export type AvatarVisibility = "team" | "public";

function idpConfigured(
  idpIds: Record<string, string> | undefined,
  provider: AuthProvider,
): boolean {
  return Boolean(idpIds?.[provider]?.trim());
}

export async function loadAuthProviderEntries(): Promise<AuthProviderEntryState[]> {
  // One exact lookup per built-in provider (a fixed set of three). The type itself can grow with
  // custom providers, so the client no longer walks every page to find these rows.
  try {
    const rows = (
      await Promise.all(
        ALL_AUTH_PROVIDERS.map(async (provider) => {
          const page = await listEntriesPage("auth_provider", {
            // `provider_key` identifies one provider row (the built-in providers are three), so
            // one exact match is the complete answer for this provider.
            limit: 1,
            dataField: "provider_key",
            dataValue: provider,
          });
          return page.items;
        }),
      )
    ).flat();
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
    return entries.sort(
      (left, right) =>
        ALL_AUTH_PROVIDERS.indexOf(left.providerKey) -
        ALL_AUTH_PROVIDERS.indexOf(right.providerKey),
    );
  } catch {
    return [];
  }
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
    // Absent means the server's default: avatars are visible to the team only.
    avatarVisibility: config.avatarVisibility === "public" ? "public" : "team",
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
  avatarVisibility?: AvatarVisibility;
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
