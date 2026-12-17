import { z } from "zod";
import { cursorPageSchema, pageQueryFields } from "./pagination";

/** One credential grant on the platform project (the pair is the identity). */
export const credentialGrantSchema = z.strictObject({
  accountId: z.string(),
  role: z.string(),
});
export type CredentialGrantDto = z.infer<typeof credentialGrantSchema>;

export const credentialReconcileEntryKindSchema = z.enum(["unrecorded", "stale"]);
export type CredentialReconcileEntryKind = z.infer<typeof credentialReconcileEntryKindSchema>;

/** One drift entry: present in the IdP but not recorded, or recorded but no longer in the IdP. */
export const credentialReconcileEntrySchema = z.strictObject({
  kind: credentialReconcileEntryKindSchema,
  grant: credentialGrantSchema,
});
export type CredentialReconcileEntryDto = z.infer<typeof credentialReconcileEntrySchema>;

export const CREDENTIAL_RECONCILE_DEFAULT_LIMIT = 50;
export const CREDENTIAL_RECONCILE_MAX_LIMIT = 200;

/**
 * Reconcile is a standard cursor page of drift entries (ordered by kind rank, accountId, role) with
 * the full counts beside it. Matched grants never appear in `items`; `clean` is true only when the
 * complete comparison found drift in neither direction. No side of the comparison is clipped.
 */
export const credentialReconcilePageSchema = cursorPageSchema(
  credentialReconcileEntrySchema,
).extend({
  subjectType: z.string(),
  live: z.number().int().nonnegative(),
  recorded: z.number().int().nonnegative(),
  clean: z.boolean(),
});
export type CredentialReconcilePageDto = z.infer<typeof credentialReconcilePageSchema>;

/** Only the standard page knobs are accepted; `offset`/`page` are refused by the strict object. */
export const credentialReconcileQuerySchema = z.strictObject({
  ...pageQueryFields({
    defaultLimit: CREDENTIAL_RECONCILE_DEFAULT_LIMIT,
    maxLimit: CREDENTIAL_RECONCILE_MAX_LIMIT,
  }),
});
