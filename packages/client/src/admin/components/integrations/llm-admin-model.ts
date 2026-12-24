import type {
  LlmCredentialDto,
  LlmLimits,
  LlmModelDto,
  LlmModelRef,
  LlmUsagePage,
} from "@noname/contracts";

/**
 * Pure form model for the tenant AI & LLM console and the platform LLM console.
 *
 * No fetch, no copy: the components render labels from their flat props; this module only translates
 * between the wire shapes and the string state of form inputs. `null` on the wire means "no cap";
 * a blank input is the same thing, so blank → `null` (never 0, which would deny every run).
 */

export interface LimitInputs {
  monthlyTokens: string;
  runTokens: string;
  ratePerMinute: string;
  concurrency: string;
}

export const EMPTY_LIMIT_INPUTS: LimitInputs = {
  monthlyTokens: "",
  runTokens: "",
  ratePerMinute: "",
  concurrency: "",
};

export function limitInputsFrom(
  limits: Partial<Record<keyof LlmLimits, number | null | undefined>> | null | undefined,
): LimitInputs {
  return {
    monthlyTokens: limits?.monthlyTokens == null ? "" : String(limits.monthlyTokens),
    runTokens: limits?.runTokens == null ? "" : String(limits.runTokens),
    ratePerMinute: limits?.ratePerMinute == null ? "" : String(limits.ratePerMinute),
    concurrency: limits?.concurrency == null ? "" : String(limits.concurrency),
  };
}

export type ParsedLimit = { ok: true; value: number | null } | { ok: false };

/** A blank cap is `null` (unlimited); digits are a non-negative integer; anything else is invalid. */
export function parseLimitInput(raw: string): ParsedLimit {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: true, value: null };
  if (!/^\d+$/.test(trimmed)) return { ok: false };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { ok: false };
  return { ok: true, value };
}

export type ParsedLimits = { ok: true; value: LlmLimits } | { ok: false; field: keyof LimitInputs };

export function limitsFromInputs(inputs: LimitInputs): ParsedLimits {
  const out: LlmLimits = {};
  const fields: Array<keyof LimitInputs> = [
    "monthlyTokens",
    "runTokens",
    "ratePerMinute",
    "concurrency",
  ];
  for (const field of fields) {
    const parsed = parseLimitInput(inputs[field]);
    if (!parsed.ok) return { ok: false, field };
    out[field] = parsed.value;
  }
  return { ok: true, value: out };
}

export function hasAnyCap(inputs: LimitInputs): boolean {
  return Object.values(inputs).some((value) => value.trim() !== "");
}

export type ParsedJsonObject = { ok: true; value: Record<string, unknown> } | { ok: false };

/** Blank text is an empty object (no changes); a non-object or malformed JSON is a typed form error. */
export function parseJsonObject(text: string): ParsedJsonObject {
  const trimmed = text.trim();
  if (trimmed === "") return { ok: true, value: {} };
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false };
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch {
    return { ok: false };
  }
}

export function modelKey(ref: { providerId: string; modelId: string }): string {
  return JSON.stringify([ref.providerId, ref.modelId]);
}

export function parseModelKey(key: string): LlmModelRef | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (!Array.isArray(parsed) || parsed.length !== 2) return null;
    const [providerId, modelId] = parsed;
    if (typeof providerId !== "string" || typeof modelId !== "string") return null;
    if (!providerId || !modelId) return null;
    return { providerId, modelId };
  } catch {
    return null;
  }
}

export function sameModelRef(
  left: LlmModelRef | null | undefined,
  right: LlmModelRef | null | undefined,
): boolean {
  if (!left || !right) return false;
  return left.providerId === right.providerId && left.modelId === right.modelId;
}

export function modelLabel(model: LlmModelDto, fallback: string): string {
  return model.displayName || model.modelId || fallback;
}

/**
 * Remaining monthly tokens for a BYOK credential: the smaller of the credential's own cap and the
 * org policy cap minus what that credential spent in the loaded usage summary. `null` when neither
 * layer caps the key (or usage has not loaded yet and a cap exists — then the caller shows the cap).
 */
export function credentialRemainingMonthly(
  credential: LlmCredentialDto,
  orgMonthlyCap: number | null | undefined,
  usage: LlmUsagePage | null | undefined,
): number | null {
  const credentialCap = credential.limits.monthlyTokens ?? null;
  const orgCap = orgMonthlyCap ?? null;
  const caps = [credentialCap, orgCap].filter((value): value is number => value !== null);
  if (caps.length === 0) return null;
  const cap = Math.min(...caps);
  const used =
    usage?.summary.byCredential.find((bucket) => bucket.key === credential.id)?.tokensTotal ?? 0;
  return Math.max(0, cap - used);
}

/** ISO → `datetime-local` input value (`YYYY-MM-DDTHH:mm` in local time). */
export function toDateTimeLocal(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

/** `datetime-local` input → ISO, or `null` when empty; `undefined` when unparseable. */
export function fromDateTimeLocal(value: string): string | null | undefined {
  const trimmed = value.trim();
  if (!trimmed) return null;
  const date = new Date(trimmed);
  if (Number.isNaN(date.getTime())) return undefined;
  return date.toISOString();
}

/** Human-friendly count for usage labels; a plain number string, never a locale guess. */
export function formatCount(value: number): string {
  return String(value);
}

export function providerNameFor(
  providerId: string,
  providers: ReadonlyArray<{ id: string; name: string }>,
): string {
  return providers.find((provider) => provider.id === providerId)?.name ?? providerId;
}

/** Fill `{name}` placeholders from a flat copy template held in a label prop. */
export function fillTemplate(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => vars[key] ?? "");
}
