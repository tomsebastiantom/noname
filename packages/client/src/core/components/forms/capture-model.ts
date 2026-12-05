import type { RenderCaptureSettingsDto, SubmitFormResultDto } from "@noname/contracts";
import {
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  type FormDefinition,
  type FormField,
  type FormFileAnswer,
  MAX_FILE_BYTES,
  resolveFieldLabel,
} from "@noname/documents";
import type { UploadPolicy } from "./upload-client";

/**
 * The capture surface's derived text and decisions (RFC-FORM-003 §3.2–§5.2), kept DOM-free so the rules are
 * testable in a node environment — the components below are thin wrappers over these functions.
 *
 * Two rules are *not* cosmetic and live here rather than in JSX:
 *
 * - a form with partial capture on **must** show a notice; if the operator did not write one, the default sentence
 *   is used (a silently-capturing form is the privacy defect the RFC names);
 * - a payment field's displayed amount comes from the **pinned contract**, the same number the server charges.
 */

/** The upload policy a file field publishes, clamped to the platform maximum. */
export function uploadPolicyOf(field: FormField): UploadPolicy {
  const maxBytes = Math.min(field.file?.maxBytes ?? DEFAULT_MAX_FILE_BYTES, MAX_FILE_BYTES);
  return {
    maxBytes,
    allowedMimes: field.file?.allowedMimes ?? [
      "image/png",
      "image/jpeg",
      "image/webp",
      "image/gif",
      "application/pdf",
    ],
  };
}

export function maxFilesOf(field: FormField): number {
  return field.constraints?.maxFiles ?? DEFAULT_MAX_FILES;
}

/** The sentence the renderer prints when partial capture is on. Never empty when `enabled`. */
export function partialNoticeText(capture: RenderCaptureSettingsDto): string | null {
  if (!capture.partial.enabled) return null;
  const configured = capture.partial.notice?.trim();
  if (configured) return configured;
  return `Your answers are saved as you go (for ${capture.partial.retentionDays} days) so you can come back and finish.`;
}

/** What a payment field shows before the checkout exists: the amount, in the currency the contract pins. */
export function paymentSummary(field: FormField): string {
  const price = field.price;
  if (!price) return "";
  return `${formatMoney(price.amountMinor, price.currency)}${price.label ? ` · ${price.label}` : ""}`;
}

export function formatMoney(amountMinor: number, currency: string): string {
  const amount = amountMinor / 100;
  const formatted = Number.isInteger(amount) ? String(amount) : amount.toFixed(2).replace(/0$/, "");
  return `${formatted} ${currency.toUpperCase()}`;
}

/** Where a submit result sends the browser: the provider's page, when the form has a price. */
export function paymentRedirect(result: SubmitFormResultDto): string | null {
  return result.payment?.redirectUrl ?? null;
}

/** A submitted file answer, as the admin/detail view reads it (never bytes). */
export function fileAnswerSummary(answer: unknown): string[] {
  if (typeof answer !== "object" || answer === null) return [];
  const assets = (answer as FormFileAnswer).assets;
  if (!Array.isArray(assets)) return [];
  return assets.map((asset) =>
    typeof asset.bytes === "number" ? `${asset.fileName} (${asset.bytes} B)` : asset.fileName,
  );
}

/** The file fields of a definition, in declaration order. */
export function fileFields(definition: FormDefinition): FormField[] {
  return definition.fields.filter((field) => field.type === "file");
}

/** The label a field renders with, resolved for the visitor's locale. */
export function fieldLabel(field: FormField, locale?: string): string {
  return resolveFieldLabel(field.label, locale);
}
