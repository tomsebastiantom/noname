export { iconUrlFromAsset } from "@noname/documents";
export { createR2AssetStorage } from "./assets/r2";
export {
  AUTH_PROVIDER_CONTENT_TYPE,
  type AuthProviderDisplayData,
  type AuthProviderEntryData,
  type AuthProviderSecretStore,
  buildGenericOAuthPayload,
  customProviderId,
  isBuiltinLoginProvider,
  isCustomProviderId,
  isSupportedLoginProvider,
  listPublishedAuthProviders,
  type PublishedAuthProvider,
  parseAuthProviderDisplayData,
  parseAuthProviderEntryData,
  parseIconAssetId,
  providerIdFromKey,
  resolveAuthProviderSecret,
  resolveLoginProviders,
} from "./content-types/auth-provider";
export {
  DEFAULT_TENANT_AUTH,
  enabledProviders,
  idpIdForProvider,
  mergeAuthConfig,
  normalizeAuthConfig,
} from "./tenant/auth-config";
