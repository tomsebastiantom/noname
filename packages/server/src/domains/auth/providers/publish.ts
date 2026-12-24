import { upsertZitadelIdp } from "../../../kernel/auth/zitadel/management";
import type { DocumentStorage, TenantSettingsService } from "../../../kernel/documents/ports";
import { ValidationError } from "../../../kernel/errors/domain-error";
import {
  AUTH_PROVIDER_CONTENT_TYPE,
  type AuthProviderSecretStore,
  buildGenericOAuthPayload,
  isBuiltinLoginProvider,
  mergeAuthConfig,
  normalizeAuthConfig,
  parseAuthProviderDisplayData,
  parseAuthProviderEntryData,
  providerIdFromKey,
  resolveAuthProviderSecret,
} from "../../documents/contracts";

/** On publish: push OAuth config to ZITADEL and store the returned IdP id in tenant settings. */
export async function publishAuthProviderSideEffect(
  deps: {
    tenantSettings: TenantSettingsService;
    storage: Pick<DocumentStorage, "findDocumentById">;
    secretStore: AuthProviderSecretStore;
  },
  orgId: string,
  documentId: string,
): Promise<void> {
  const row = await deps.storage.findDocumentById(orgId, documentId);
  if (!row || row.type !== AUTH_PROVIDER_CONTENT_TYPE) return;

  const display = parseAuthProviderDisplayData(row.data);
  if (!display) return;

  // Built-in rows hold enable/label/icon only — credentials go through PUT /auth/config.
  if (isBuiltinLoginProvider(display.providerKey)) return;

  // The credentials are in the store now (SRV-ID-04): the row carries a `secretRef`, and only the payload sent to the IdP needs the value.
  const resolved = await resolveAuthProviderSecret(orgId, row.data, deps.secretStore);
  if (!resolved) {
    throw new ValidationError(
      "secretRef",
      `Provider '${display.providerKey}' has no client secret — configure it or run the migration`,
    );
  }
  const entry = {
    ...parseAuthProviderEntryData({ ...row.data, client_secret: resolved.clientSecret }),
    // The guard above proved a secret exists; the type needs to carry that proof into buildGenericOAuthPayload.
    clientSecret: resolved.clientSecret,
  };
  const providerId = providerIdFromKey(entry.providerKey);
  const settings = await deps.tenantSettings.get(orgId);
  const current = normalizeAuthConfig(settings.auth);
  const idpIds = { ...current.idpIds };

  if (entry.enabled) {
    const zitadelId = await upsertZitadelIdp(
      orgId,
      "oauth",
      entry.name,
      buildGenericOAuthPayload(entry),
      idpIds[providerId],
    );
    idpIds[providerId] = zitadelId;
  } else {
    delete idpIds[providerId];
  }

  const next = mergeAuthConfig(current, { idpIds });
  await deps.tenantSettings.upsert(orgId, {
    // No slug: only the site-domain service writes it.
    // No locales/defaultLocale: the locale service owns them (omitted fields are preserved by the store).
    seo: settings.seo,
    integrations: settings.integrations,
    auth: next,
  });
}

export function createAuthProviderPublishHandler(deps: {
  storage: Pick<DocumentStorage, "findDocumentById">;
  tenantSettings: TenantSettingsService;
  secretStore: AuthProviderSecretStore;
}) {
  return async (orgId: string, type: string, id: string): Promise<void> => {
    if (type !== AUTH_PROVIDER_CONTENT_TYPE) return;
    await publishAuthProviderSideEffect(deps, orgId, id);
  };
}
