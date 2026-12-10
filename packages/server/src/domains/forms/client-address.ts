/**
 * The address hash the form domain stores (RFC-FORM-001 §7).
 *
 * The implementation moved to `platform/client-address.ts` when H1's avatar read limiter needed the same per-org hash
 * without importing another domain. Re-exported here so the form call sites and their tests keep one import path.
 */
export { hashClientAddress } from "../../platform/client-address";
