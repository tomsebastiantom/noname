import type { RenderCaptureSettingsDto, SubmitFormResultDto } from "@noname/contracts";
import {
  DEFAULT_ALLOWED_UPLOAD_MIMES,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_FILES,
  type FormDefinition,
  type FormField,
  type FormFileAnswer,
  MAX_FILE_BYTES,
  resolveFieldLabel,
} from "@noname/documents";
import type { UploadPolicy } from "../../uploads/upload-contract";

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
    // One allowlist for the picker, the ticket and the asset writer — the same constant the server mints from, so
    // the browser can never offer a type that finalize would refuse.
    allowedMimes: field.file?.allowedMimes ?? [...DEFAULT_ALLOWED_UPLOAD_MIMES],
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

/**
 * Money, formatted the way the pinned currency actually works.
 *
 * The first version divided every amount by 100 — right for USD/EUR, wrong for JPY (0 decimals) and KWD (3). The
 * exponent comes from `Intl` for the currency, so "¥2,500" and 2500 minor units are the same number.
 */
export function formatMoney(amountMinor: number, currency: string): string {
  const code = (currency || "USD").toUpperCase();
  const fractionDigits = currencyFractionDigits(code);
  const amount = amountMinor / 10 ** fractionDigits;
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: code,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(amount);
  } catch {
    // An unknown ISO code must not crash a form: the plain number with the code beside it.
    return `${amount.toFixed(fractionDigits)} ${code}`;
  }
}

/** Minor-unit exponent for a currency (JPY 0, USD 2, KWD 3). Falls back to 2 for a code `Intl` does not know. */
export function currencyFractionDigits(currency: string): number {
  try {
    const resolved = new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
    }).resolvedOptions();
    return resolved.maximumFractionDigits ?? 2;
  } catch {
    return 2;
  }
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
