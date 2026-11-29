/**
 * Compatibility re-export: the issuer decision moved to `shared/zitadel-issuer` so non-auth layers
 * do not deep-import this adapter. Keep this file while auth-internal imports still point here.
 */
export { zitadelIssuer } from "../../../../shared/zitadel-issuer";
