import { z } from "zod";

/**
 * Canonical comms provider ids (aligned with Novu's email + SMS coverage).
 *
 * This is a contract, not a kernel primitive: it is what the product accepts from a tenant and what it stores. It used to live in
 * `@noname/shared`, whose README forbids domain knowledge (SHD-01).
 *
 * The zod enums are the source; the arrays and the predicate are derived, so a call site cannot re-spell the list.
 */
export const commsEmailProviderSchema = z.enum([
  "resend",
  "ses",
  "sendgrid",
  "mailgun",
  "postmark",
  "brevo",
]);

export const commsSmsProviderSchema = z.enum(["twilio"]);

export const commsProviderSchema = z.union([commsEmailProviderSchema, commsSmsProviderSchema]);

export type CommsEmailProviderName = z.infer<typeof commsEmailProviderSchema>;
export type CommsSmsProviderName = z.infer<typeof commsSmsProviderSchema>;
export type CommsProviderName = z.infer<typeof commsProviderSchema>;

export const COMMS_EMAIL_PROVIDERS: readonly CommsEmailProviderName[] =
  commsEmailProviderSchema.options;
export const COMMS_SMS_PROVIDERS: readonly CommsSmsProviderName[] = commsSmsProviderSchema.options;
export const COMMS_PROVIDERS: readonly CommsProviderName[] = [
  ...COMMS_EMAIL_PROVIDERS,
  ...COMMS_SMS_PROVIDERS,
];

export function isCommsProviderName(value: string): value is CommsProviderName {
  return commsProviderSchema.safeParse(value).success;
}
