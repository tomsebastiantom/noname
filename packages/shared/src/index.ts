/**
 * @noname/shared — cross-runtime pure helpers only.
 *
 * Before adding exports, read packages/shared/README.md (AI agents: mandatory).
 * Do not use this package as a junk drawer.
 */
export { coerceScalarString } from "./coerce-scalar-string";
export {
  COMMS_EMAIL_PROVIDERS,
  COMMS_PROVIDERS,
  COMMS_SMS_PROVIDERS,
  type CommsEmailProviderName,
  type CommsProviderName,
  type CommsSmsProviderName,
  isCommsEmailProviderName,
  isCommsProviderName,
} from "./comms-providers";
export {
  assertValidStoreSlug,
  isPreviewHost,
  normalizeStoreSlug,
  storeSlugFromHost,
} from "./store-slug";
