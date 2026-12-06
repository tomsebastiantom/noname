/**
 * The form contract — one definition, understood by the builder, the renderer and the submit handler.
 *
 * A form is a document whose `fields` are the *submission contract*: the server validates every submission against
 * the exact field list of the form version the respondent saw. The browser's own `checks` are UX only — this module
 * is the authority, and it is deliberately pure (no DOM, no fetch) so the same code runs in the client bundle and in
 * the API server.
 *
 * Field types reuse the content vocabulary where it fits (`text`, `longText`, `number`, `date`, `select`) and add only
 * what an input needs and content does not: `email`, `phone`, `url`, `consent`, `rating`.
 *
 * The *logic* half (conditions, computed values, steps, endings, fixtures) lives in `form-logic.ts` and is extended
 * here: `FormField extends LogicField`, `FormDefinition extends FormLogicDefinition`. One grammar, one validator,
 * one evaluator — no parallel schema language.
 *
 * @see docs/2026-11-23/RFC-FORM-001-BASE.md
 * @see docs/2026-11-23/RFC-FORM-002-LOGIC-AND-COMPUTE.md
 */

import {
  type FormLogicDefinition,
  type FormLogicSettings,
  isSafeRedirect,
  type LogicField,
  validateFormLogic,
} from "./form-logic";
import { type LocalizedText, labelOf } from "./form-text";

/**
 * Field types a form input may use. A subset of content fields, plus input-only types.
 *
 * `file` and `payment` are **reference** types (RFC-FORM-003 §3.1–§3.3): the answer is not a value the visitor
 * typed, it is a pointer to something the form system does not own — bytes in object storage, money in commerce.
 * Their answers are therefore validated for shape only, and the server replaces the reference with what the
 * upload/commerce pipeline actually produced before the row is written. No bytes and no card data ever reach
 * `form_submissions.data`.
 */
export type FormFieldType =
  | "text"
  | "longText"
  | "email"
  | "phone"
  | "url"
  | "number"
  | "date"
  | "select"
  | "multiselect"
  | "checkbox"
  | "consent"
  | "rating"
  | "file"
  | "payment";

export const FORM_FIELD_TYPES: readonly FormFieldType[] = [
  "text",
  "longText",
  "email",
  "phone",
  "url",
  "number",
  "date",
  "select",
  "multiselect",
  "checkbox",
  "consent",
  "rating",
  "file",
  "payment",
];

/**
 * Contact field types — the fields that identify a person. One list, two readers: the publish gate (a form must
 * collect at least one) and the `contact` export preset (only these columns reach a contact list).
 */
export const CONTACT_FIELD_TYPES: readonly FormFieldType[] = ["email", "phone"];

/** Identifying field types — a publishable form must collect at least one. */
const IDENTIFYING_TYPES: readonly FormFieldType[] = CONTACT_FIELD_TYPES;

export interface FormFieldOption {
  value: string;
  label: string;
}

export interface FormFieldConstraints {
  minLength?: number;
  maxLength?: number;
  min?: number;
  max?: number;
  /** Anchored ECMAScript regex source; anchored with ^(?:…)$ at validation time. */
  pattern?: string;
  rows?: number;
  /** Rating upper bound, 3..10. */
  maxRating?: number;
  /** `file` only: at most this many uploads (default 25, RFC-FORM-003 §3.2 quota). */
  maxFiles?: number;
}

/**
 * `file` field policy. The ticket is minted from this, so it is part of the frozen contract: raising the ceiling
 * on a published form takes a republish, which is the point (a visitor's browser was told what it may send).
 */
export interface FormFieldFilePolicy {
  /** Per-file ceiling. RFC-FORM-003 §3.2 default 20 MB; the platform maximum is 25 MB. */
  maxBytes?: number;
  /** Declared MIME allowlist — a *claim* the server re-checks against the bytes (§3.2 rule 5). */
  allowedMimes?: string[];
}

/**
 * `payment` field price, in minor units of one currency, pinned in the form version.
 *
 * The amount is read from **this** frozen contract at submit time and never from the request body (§3.3): a form
 * that took its price from the payload would let a stranger decide what to pay.
 */
export interface FormFieldPrice {
  amountMinor: number;
  /** ISO-4217, uppercase. */
  currency: string;
  /** Operator-facing line item, e.g. "Deposit". */
  label?: string;
}

/**
 * Label resolution lives in `form-text.ts` (exported from the barrel) so `form-logic.ts` can describe a condition as
 * a sentence without importing this module — that import would be a runtime cycle, since this module imports the
 * evaluator.
 */

export interface FormField extends LogicField {
  /** Stable answer key. Unique within the form; referenced by submissions, audiences and exports. */
  key: string;
  type: FormFieldType;
  label: LocalizedText;
  required?: boolean;
  helper?: string;
  placeholder?: string;
  /** For `select` and `multiselect`. */
  options?: FormFieldOption[];
  constraints?: FormFieldConstraints;
  /** For `consent`: the exact text version the visitor agreed to. */
  consent?: { purpose: string; version: string; policyHref?: string };
  /** For `file`: the upload policy the ticket is minted from. */
  file?: FormFieldFilePolicy;
  /** For `payment`: the pinned price the server charges. */
  price?: FormFieldPrice;
}

/** One finalized upload, as stored on the submission. A reference, never bytes (RFC-FORM-003 §3.2). */
export interface FormFileReference {
  assetId: string;
  fileName: string;
  mimeType: string;
  bytes: number;
}

/** The stored answer of a `file` field. */
export interface FormFileAnswer {
  assets: FormFileReference[];
}

/**
 * The stored answer of a `payment` field. Written by the server from the commerce checkout it created — never
 * accepted from the request (§3.3). `checkoutId` is the only money-adjacent identifier that exists here.
 */
export interface FormPaymentAnswer {
  checkoutId: string | null;
  provider: string | null;
  amountMinor: number;
  currency: string;
  /** `awaiting_payment` → `paid` on the provider's webhook; `failed`/`refunded` are commerce's to report. */
  state: "awaiting_payment" | "paid" | "failed" | "refunded";
}

/** What a browser may send for a `file` field: the ticket keys it uploaded, nothing else. */
export interface FormFileUploadClaim {
  assets: Array<{ assetKey: string }>;
}

/**
 * Consent answer shape. Stored verbatim on the submission's `data` and mirrored into
 * `consent_at` / `consent_version` columns for querying.
 */
export interface FormConsentAnswer {
  granted: true;
  version: string;
  at: string;
}

/**
 * Partial capture (RFC-FORM-003 §5.2 / D3).
 *
 * Off unless `enabled === true`, and that default is the whole design: half-finished answers stored before submit
 * are personal data a visitor may not expect us to keep, so the tenant opts in per form and the renderer shows the
 * notice. `retentionDays` is shorter than a completed submission's by default.
 */
export interface FormPartialCaptureSettings {
  enabled?: boolean;
  /** Shown above the form when capture is on — the visitor must be able to see that it happens. */
  notice?: LocalizedText;
  /** Defaults to `DEFAULT_PARTIAL_RETENTION_DAYS` (30). */
  retentionDays?: number;
}

/** A captcha adapter, off by default and one toggle on (RFC-FORM-003 §4). */
export interface FormCaptchaSettings {
  provider: "turnstile" | "recaptcha";
  /** Public site key the widget needs; the secret is a deployment secret, never in the form. */
  siteKey?: string;
}

/**
 * The password gate's stored secret (RFC-FORM-003 §5.3 "the password is a tenant secret, not in the layout").
 *
 * **A hash, never a password.** A form document is read by every admin screen, round-tripped by the editor and frozen
 * into a published snapshot; plaintext in any of those is a credential leak with a long tail. The write path hashes
 * the operator's input with scrypt (`node:crypto`) and this is what it stores: the algorithm, its parameters, a random
 * salt and the derived key, all base64. Nothing here can be reversed, and the parameters travel with the digest so a
 * deployment that raises the cost can still verify an older row.
 *
 * Deliberately not a `LocalizedText` or a display setting: it is a credential, so it is write-only on the wire
 * (`formSettingsPatchSchema.password`) and reads expose `passwordProtected: true` instead.
 */
export interface FormPasswordSecret {
  /** Only `scrypt` today. A new algorithm is a new string, and the verifier picks by this field. */
  algorithm: "scrypt";
  /** Base64 random salt, per form. Two forms with the same password must not share a digest. */
  salt: string;
  /** Base64 derived key (`keylen` bytes). */
  hash: string;
  /** scrypt cost: CPU/memory factor. A power of two. */
  n: number;
  /** scrypt block size. */
  r: number;
  /** scrypt parallelisation. */
  p: number;
  /** Derived-key length in bytes. */
  keylen: number;
}

/** The scrypt parameters a stored secret must declare; the server's hasher writes these exact values. */
export const PASSWORD_SECRET_BOUNDS = {
  minN: 1024,
  maxN: 1_048_576,
  minR: 1,
  maxR: 32,
  minP: 1,
  maxP: 16,
  minKeylen: 16,
  maxKeylen: 64,
} as const;

/** Base64 (standard, padded) without importing `Buffer`: this module runs in the browser bundle too. */
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Is this value the **hashed** secret the API writes?
 *
 * Exported through `validateFormDefinition` rather than as a separate helper so the storage gate and the authoring
 * gate are one rule: a draft that carries `settings.password: "hunter2"` is refused where it is saved, not at the
 * first visitor. A plaintext string is refused by name, which is the whole point of the type.
 */
export function isFormPasswordSecret(value: unknown): value is FormPasswordSecret {
  if (!isRecord(value)) return false;
  if (value.algorithm !== "scrypt") return false;
  if (typeof value.salt !== "string" || !BASE64_RE.test(value.salt)) return false;
  if (typeof value.hash !== "string" || !BASE64_RE.test(value.hash)) return false;
  const { minN, maxN, minR, maxR, minP, maxP, minKeylen, maxKeylen } = PASSWORD_SECRET_BOUNDS;
  const integer = (candidate: unknown, min: number, max: number): boolean =>
    typeof candidate === "number" &&
    Number.isInteger(candidate) &&
    candidate >= min &&
    candidate <= max;
  const n = value.n;
  if (typeof n !== "number" || !integer(n, minN, maxN)) return false;
  // A power of two: scrypt's N is a table size, and a non-power-of-two is refused by the runtime rather than honoured.
  if ((n & (n - 1)) !== 0) return false;
  if (!integer(value.r, minR, maxR)) return false;
  if (!integer(value.p, minP, maxP)) return false;
  return integer(value.keylen, minKeylen, maxKeylen);
}

export interface FormSettings extends FormLogicSettings {
  /** Addresses that get the "you have a lead" notification. */
  notifyEmails?: string[];
  /** Notification template trigger for the respondent confirmation. Null disables it. */
  confirmationTrigger?: string | null;
  successMessage?: string | null;
  successRedirect?: string | null;
  /** Stop accepting submissions after N (completed) submissions. */
  closeAfter?: number | null;
  closedMessage?: string | null;
  /**
   * The date/time close condition (RFC-FORM-003 §5.3): an ISO instant after which the public page shows the closed
   * page and a submit is refused, exactly like reaching the response cap. Frozen with the revision, so a republish
   * is what changes it for a visitor.
   */
  closeAt?: string | null;
  /**
   * How long a completed submission is kept, in days (RFC-FORM-003 §5.2 rule 4, §6). Absent means the deployment
   * default (365). The window is frozen with the revision and stamped onto each row's `retentionUntil` at submit
   * time, so changing it never shortens a promise already made to a respondent.
   */
  retentionDays?: number;
  /** True when the form is used to build a marketing audience — a consent field becomes mandatory. */
  marketing?: boolean;
  /** Partial capture — absent or `enabled:false` means off (RFC-FORM-003 §5.2). */
  partialCapture?: FormPartialCaptureSettings;
  /** Captcha adapter. Absent means no captcha; the operator owns this trade-off. */
  captcha?: FormCaptchaSettings;
  /**
   * Content-heuristic mode (RFC-FORM-003 §4). `log` (the default) records the signals on the row and keeps the
   * submission; `enforce` stores it as spam. The market's false-positive risk is why the default cannot delete a lead.
   */
  spamHeuristics?: "log" | "enforce";
  /**
   * Double opt-in (RFC-FORM-003 §3.5): the confirmation email carries a signed, single-use token and the
   * submission is not marketing-eligible until it is confirmed. Requires `marketing`.
   */
  doubleOptIn?: boolean;
  /** Resume-link lifetime for partials, days. Default 7. */
  resumeTtlDays?: number;
  /**
   * Whether the form carries a password gate (RFC-FORM-003 §5.3). **A read projection, never stored**: the stored
   * credential is `password` (a hash), the API redacts it on every read, and this flag is what the admin and the
   * client see instead. A write path that accepts a whole definition strips it and re-attaches the stored hash, so a
   * draft save can neither set nor clear the gate.
   */
  passwordProtected?: boolean;
  /**
   * The password gate (RFC-FORM-003 §5.3): when present, the public page asks for the password before it renders the
   * form, and `render`/`submit`/`partial` refuse without a short-lived signed access token. **A hash** (see
   * `FormPasswordSecret`), never the password itself, and it is frozen with the published revision like every other
   * setting — so changing it is a publish, not a live edit.
   *
   * The admin never reads it back: the wire exposes `passwordProtected: true`, and the only write is
   * `PATCH /api/forms/:id/settings` with a plaintext that the server hashes before storage.
   */
  password?: FormPasswordSecret;
}

// ---------------------------------------------------------------------------
// EXPORT PRESETS — operations config stored *beside* the definition (RFC-FORM-003 §6)
// ---------------------------------------------------------------------------

/**
 * The lifecycle statuses an export preset may name.
 *
 * Deliberately the five the operator filters in the admin — not `deleted`: a soft-deleted row is a tombstone the
 * export path already hides (`deletedAt` is not null), and offering it here would be a preset that exports nothing.
 */
export type FormExportStatus = "submitted" | "partial" | "spam" | "awaiting_payment" | "paid";

export const FORM_EXPORT_STATUSES: readonly FormExportStatus[] = [
  "submitted",
  "partial",
  "spam",
  "awaiting_payment",
  "paid",
];

/**
 * What a preset exports when it names no statuses: **the responses that came back**.
 *
 * `partial` is excluded on purpose. A half-finished row is real operator data, but it is not a response, and an
 * export that silently mixes 300 abandoned halves into "this month's leads" is a data-quality defect the operator
 * cannot see in the file. A preset that wants them says so.
 */
export const DEFAULT_EXPORT_STATUSES: readonly FormExportStatus[] = [
  "submitted",
  "paid",
  "awaiting_payment",
];

/**
 * The statuses a **contact** export may touch (RFC-FORM-003 §5.2 rule 5, §4).
 *
 * "A partial … is not exportable in the contacts export", and spam is a filter, never a contact. The validation
 * refuses a preset that pairs `columns: "contact"` with them rather than filtering at export time: a preset is the
 * operator's stated intent, and silently dropping half of it would be a lie about what the file contains.
 */
export const CONTACT_EXPORT_STATUSES: readonly FormExportStatus[] = [
  "submitted",
  "paid",
  "awaiting_payment",
];

/** A form may hold this many presets; more is a UI problem, not an export capability. */
export const MAX_EXPORT_PRESETS = 10;

/** `all` = the union of the columns of every form version in the file. `contact` = the identifying fields only. */
export type FormExportColumns = "all" | "contact";

/**
 * A date window. `lastDays` is relative on purpose: a preset named "last 30 days" must still mean that next month,
 * which an absolute `from`/`to` pair cannot express without editing the preset.
 */
export interface FormExportRange {
  /** ISO 8601 instant, inclusive. */
  from?: string;
  /** ISO 8601 instant, exclusive. */
  to?: string;
  /** Rolling window in days, resolved against the export instant. Mutually exclusive with `from`/`to`. */
  lastDays?: number;
}

/**
 * A named export definition: which columns and which rows, saved once and applied server-side.
 *
 * Stored on the form document (`data.exportPresets`), **not** in the definition: an export is an operation, so
 * changing one must not freeze a new form version, and a respondent never sees it. The service still validates it
 * through the shared contract here, because two validators for one stored shape is how the shapes drift apart.
 */
export interface FormExportPreset {
  /** Stable id used in the export URL (`?preset=<key>`). */
  key: string;
  name: string;
  columns: FormExportColumns;
  /** Absent means `DEFAULT_EXPORT_STATUSES`. */
  statuses?: FormExportStatus[];
  range?: FormExportRange;
}

/** The form's stored presets, as the admin reads and writes them. */
export interface FormExportPresetList {
  presets: FormExportPreset[];
}

const PRESET_KEY_RE = /^[a-z][a-z0-9_-]{0,47}$/;
const MAX_PRESET_RANGE_DAYS = 3_650;

function isIsoInstant(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(value)) {
    return false;
  }
  return !Number.isNaN(Date.parse(value));
}

/**
 * Validates a form's export presets (the stored shape) before it is written.
 *
 * The rules that matter are the two a reviewer cannot see in a CSV: a preset must resolve to something, and a
 * contact-only preset may not name a partial or spam row.
 */
export function validateExportPresets(input: unknown): FormValidation {
  if (!Array.isArray(input)) {
    return { valid: false, errors: [err("exportPresets", "invalid", "presets must be an array")] };
  }
  if (input.length > MAX_EXPORT_PRESETS) {
    return {
      valid: false,
      errors: [
        err("exportPresets", "too_many", `a form may hold at most ${MAX_EXPORT_PRESETS} presets`),
      ],
    };
  }
  const errors: FormFieldError[] = [];
  const seen = new Set<string>();
  input.forEach((raw, index) => {
    const path = `exportPresets[${index}]`;
    if (!isRecord(raw)) {
      errors.push(err(path, "invalid", "a preset must be an object"));
      return;
    }
    const key = raw.key;
    if (typeof key !== "string" || !PRESET_KEY_RE.test(key)) {
      errors.push(
        err(
          path,
          "invalid_key",
          "preset key must start with a lowercase letter and use only letters, digits, '_' and '-'",
        ),
      );
    } else if (seen.has(key)) {
      errors.push(err(key, "duplicate_key", `duplicate preset key '${key}'`));
    } else {
      seen.add(key);
    }
    const name = raw.name;
    if (typeof name !== "string" || name.trim().length === 0 || name.length > 80) {
      errors.push(err(stringKey(raw, path), "name_required", "a preset needs a name (1–80 chars)"));
    }
    const columns = raw.columns;
    if (columns !== "all" && columns !== "contact") {
      errors.push(
        err(stringKey(raw, path), "invalid_columns", "columns must be 'all' or 'contact'"),
      );
    }
    const statuses = raw.statuses;
    if (statuses !== undefined) {
      if (!Array.isArray(statuses) || statuses.length === 0) {
        errors.push(
          err(stringKey(raw, path), "invalid_statuses", "statuses must be a non-empty array"),
        );
      } else {
        const unknown = statuses.filter(
          (status) => !FORM_EXPORT_STATUSES.includes(status as FormExportStatus),
        );
        if (unknown.length > 0) {
          errors.push(
            err(
              stringKey(raw, path),
              "invalid_statuses",
              `unsupported status '${String(unknown[0])}'`,
            ),
          );
        } else if (new Set(statuses).size !== statuses.length) {
          errors.push(err(stringKey(raw, path), "duplicate_status", "statuses must be unique"));
        } else if (columns === "contact") {
          const exposed = (statuses as FormExportStatus[]).filter(
            (status) => !CONTACT_EXPORT_STATUSES.includes(status),
          );
          if (exposed.length > 0) {
            errors.push(
              err(
                stringKey(raw, path),
                "contact_preset_restricted",
                `a contact export cannot include '${exposed[0]}' rows — partials and spam never enter a contact list`,
              ),
            );
          }
        }
      }
    }
    const range = raw.range;
    if (range !== undefined) {
      if (!isRecord(range)) {
        errors.push(err(stringKey(raw, path), "invalid_range", "range must be an object"));
      } else {
        const lastDays = range.lastDays;
        const from = range.from;
        const to = range.to;
        if (lastDays !== undefined) {
          if (
            typeof lastDays !== "number" ||
            !Number.isInteger(lastDays) ||
            lastDays < 1 ||
            lastDays > MAX_PRESET_RANGE_DAYS
          ) {
            errors.push(
              err(
                stringKey(raw, path),
                "invalid_range",
                `lastDays must be an integer between 1 and ${MAX_PRESET_RANGE_DAYS}`,
              ),
            );
          }
          if (from !== undefined || to !== undefined) {
            errors.push(
              err(
                stringKey(raw, path),
                "invalid_range",
                "lastDays and from/to are mutually exclusive",
              ),
            );
          }
        }
        if (from !== undefined && (typeof from !== "string" || !isIsoInstant(from))) {
          errors.push(err(stringKey(raw, path), "invalid_range", "from must be an ISO instant"));
        }
        if (to !== undefined && (typeof to !== "string" || !isIsoInstant(to))) {
          errors.push(err(stringKey(raw, path), "invalid_range", "to must be an ISO instant"));
        }
        if (
          typeof from === "string" &&
          typeof to === "string" &&
          isIsoInstant(from) &&
          isIsoInstant(to) &&
          Date.parse(from) >= Date.parse(to)
        ) {
          errors.push(err(stringKey(raw, path), "invalid_range", "from must be before to"));
        }
      }
    }
  });
  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}

/** The statuses a preset resolves to, with the completed set as the default. */
export function exportStatusesOf(preset: FormExportPreset | null): FormExportStatus[] {
  if (preset?.statuses && preset.statuses.length > 0) return [...preset.statuses];
  return [...DEFAULT_EXPORT_STATUSES];
}

/** Default per-file ceiling (RFC-FORM-003 §3.2): 20 MB. */
export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;
/** Platform maximum, configurable down per field, never up (§3.2). */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** 25 files per submission (§3.2 quota). */
export const DEFAULT_MAX_FILES = 25;
/** Partial retention by default: 30 days vs. 365 for a completed submission (§5.2). */
export const DEFAULT_PARTIAL_RETENTION_DAYS = 30;
/**
 * The longest retention window a form may declare (10 years).
 *
 * A bound rather than a suggestion: the purge is `retention_until < now()`, so an out-of-range value is a promise
 * the storage layer would keep for a decade on a tenant's behalf. Ten years already exceeds every sector rule the
 * RFC names; a tenant that needs longer needs a written decision, not a text input.
 */
export const MAX_RETENTION_DAYS = 3650;
/** The upload ticket's life. Five minutes is the RFC's ceiling (§3.2 rule 1). */
export const UPLOAD_TICKET_TTL_SECONDS = 300;

/**
 * One allowlist for both halves of an upload.
 *
 * The browser's picker, the ticket and the asset writer all read this: a second list is how a ticket accepts a type
 * the asset pipeline then refuses at finalize — a failure the visitor sees as "the file did not upload" after a
 * successful PUT. Deliberately images + PDF only: the text family has no magic bytes, so it cannot be verified by
 * content, and the RFC's rule is that the bytes decide.
 */
export const DEFAULT_ALLOWED_UPLOAD_MIMES: readonly string[] = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "application/pdf",
];

export interface FormDefinition extends FormLogicDefinition {
  title: string;
  description?: string | null;
  fields: FormField[];
  /** json-render tree for the visual layout. Optional: the renderer can derive one from `fields`. */
  presentation?: unknown;
  settings?: FormSettings;
}

export interface FormFieldError {
  field: string;
  code: string;
  message: string;
}

export type FormValidation = { valid: true } | { valid: false; errors: FormFieldError[] };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^\+?[0-9][0-9\s().-]{5,19}$/;
/** http(s) only, host with a dot, no whitespace. Deliberately a shape check, not a DNS lookup. */
const URL_RE = /^https?:\/\/[^\s/$.?#][^\s]*$/i;
const KEY_RE = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const MIME_RE = /^[a-z]+\/[a-zA-Z0-9.+-]+$/;
const MAX_FIELDS = 100;

function err(field: string, code: string, message: string): FormFieldError {
  return { field, code, message };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Validates a form definition (the authoring contract). Used when creating/updating a form draft and again at
 * publish time, so an invalid definition can never become the thing submissions are checked against.
 */
export function validateFormDefinition(input: unknown): FormValidation {
  if (!isRecord(input)) {
    return { valid: false, errors: [err("", "invalid_form", "form must be an object")] };
  }
  const errors: FormFieldError[] = [];
  const title = input.title;
  if (typeof title !== "string" || title.trim().length === 0) {
    errors.push(err("title", "required", "form title is required"));
  }
  const fields = input.fields;
  if (!Array.isArray(fields)) {
    return {
      valid: false,
      errors: [...errors, err("fields", "required", "form fields are required")],
    };
  }
  if (fields.length === 0) {
    errors.push(err("fields", "empty", "a form needs at least one field"));
  }
  if (fields.length > MAX_FIELDS) {
    errors.push(err("fields", "too_many", `a form may have at most ${MAX_FIELDS} fields`));
  }

  const seen = new Set<string>();
  fields.forEach((raw, index) => {
    const path = `fields[${index}]`;
    if (!isRecord(raw)) {
      errors.push(err(path, "invalid_field", "field must be an object"));
      return;
    }
    const key = raw.key;
    if (typeof key !== "string" || !KEY_RE.test(key)) {
      errors.push(
        err(
          path,
          "invalid_key",
          "field key must start with a lowercase letter and use only letters, digits and underscore",
        ),
      );
    } else if (seen.has(key)) {
      errors.push(err(key, "duplicate_key", `duplicate field key '${key}'`));
    } else {
      seen.add(key);
    }
    const type = raw.type;
    if (typeof type !== "string" || !FORM_FIELD_TYPES.includes(type as FormFieldType)) {
      errors.push(
        err(stringKey(raw, path), "invalid_type", `unsupported field type '${String(type)}'`),
      );
      return;
    }
    const label = raw.label;
    if (!isValidLabel(label)) {
      errors.push(
        err(stringKey(raw, path), "required", "field label is required (a string or a locale map)"),
      );
    }
    if ((type === "select" || type === "multiselect") && !hasOptions(raw.options)) {
      errors.push(
        err(stringKey(raw, path), "options_required", `${type} needs at least two options`),
      );
    }
    if (type === "consent") {
      const consent = raw.consent;
      if (!isRecord(consent) || typeof consent.version !== "string" || !consent.version.trim()) {
        errors.push(
          err(stringKey(raw, path), "consent_version_required", "consent needs a text version"),
        );
      }
    }
    if (type === "payment") {
      // The visitor never answers a payment field — the server writes the checkout reference — so `required` has
      // nothing to require and would make every submit fail as "missing" before the checkout could be created.
      if (raw.required === true) {
        errors.push(
          err(
            stringKey(raw, path),
            "payment_not_required",
            "a payment field is settled by the server; do not mark it required",
          ),
        );
      }
      // The price is part of the frozen contract and the server charges it, so an invalid one is refused at
      // authoring time rather than at the first checkout (RFC-FORM-003 §3.3).
      const price = raw.price;
      if (
        !isRecord(price) ||
        typeof price.amountMinor !== "number" ||
        !Number.isInteger(price.amountMinor) ||
        price.amountMinor <= 0
      ) {
        errors.push(
          err(
            stringKey(raw, path),
            "price_required",
            "a payment field needs a positive integer price in minor units",
          ),
        );
      }
      if (
        !isRecord(price) ||
        typeof price.currency !== "string" ||
        !CURRENCY_RE.test(price.currency)
      ) {
        errors.push(
          err(stringKey(raw, path), "price_currency", "a payment field needs an ISO-4217 currency"),
        );
      }
    }
    if (type === "file") {
      const policy = raw.file;
      if (policy !== undefined) {
        if (!isRecord(policy)) {
          errors.push(err(stringKey(raw, path), "invalid_file_policy", "file must be an object"));
        } else {
          const maxBytes = policy.maxBytes;
          if (
            maxBytes !== undefined &&
            (typeof maxBytes !== "number" ||
              !Number.isInteger(maxBytes) ||
              maxBytes <= 0 ||
              maxBytes > MAX_FILE_BYTES)
          ) {
            errors.push(
              err(
                stringKey(raw, path),
                "invalid_file_policy",
                `maxBytes must be a positive integer no greater than ${MAX_FILE_BYTES}`,
              ),
            );
          }
          const allowed = policy.allowedMimes;
          if (
            allowed !== undefined &&
            (!Array.isArray(allowed) ||
              allowed.length === 0 ||
              allowed.some((mime) => typeof mime !== "string" || !MIME_RE.test(mime)))
          ) {
            errors.push(
              err(
                stringKey(raw, path),
                "invalid_file_policy",
                "allowedMimes must be a non-empty list of types like image/png",
              ),
            );
          }
        }
      }
    }
    const constraints = raw.constraints;
    if (constraints !== undefined) {
      if (!isRecord(constraints)) {
        errors.push(
          err(stringKey(raw, path), "invalid_constraints", "constraints must be an object"),
        );
      } else {
        for (const numeric of [
          "minLength",
          "maxLength",
          "min",
          "max",
          "rows",
          "maxRating",
        ] as const) {
          const value = constraints[numeric];
          if (value !== undefined && (typeof value !== "number" || !Number.isFinite(value))) {
            errors.push(
              err(stringKey(raw, path), "invalid_constraints", `${numeric} must be a number`),
            );
          }
        }
        if (constraints.pattern !== undefined) {
          if (typeof constraints.pattern !== "string") {
            errors.push(
              err(stringKey(raw, path), "invalid_constraints", "pattern must be a string"),
            );
          } else {
            try {
              new RegExp(constraints.pattern);
            } catch {
              errors.push(
                err(stringKey(raw, path), "invalid_constraints", "pattern is not a valid regex"),
              );
            }
          }
        }
      }
    }
  });

  /**
   * The logic half of the same grammar: conditions (shape, limits, forward references), computed values, steps,
   * endings and the declared fixtures. Validated here — the storage gate — and again at publish, so a stored draft
   * cannot hold logic that publish will refuse. One grammar, one validator, no drift.
   */
  const logic = validateFormLogic(input as unknown as FormLogicDefinition);
  if (!logic.valid) errors.push(...logic.errors);

  // The success redirect is followed by an anonymous visitor's browser, so it is held to the same rule as an
  // ending's `redirectPath`: a same-origin path only.
  const successRedirect = isRecord(input.settings) ? input.settings.successRedirect : undefined;
  if (
    successRedirect !== undefined &&
    successRedirect !== null &&
    (typeof successRedirect !== "string" || !isSafeRedirect(successRedirect))
  ) {
    errors.push(
      err(
        "settings.successRedirect",
        "invalid_redirect",
        "successRedirect must be a same-origin path (/thanks), not an absolute or protocol-relative URL",
      ),
    );
  }

  // The date/time close is an instant, not a local wall-clock string: a tenant in another timezone and a server in
  // UTC must close the form at the same moment. A malformed value is refused where it is authored, because the
  // alternative is a form that silently never closes (or closes immediately — `Date.parse` of garbage is NaN).
  const closeAt = isRecord(input.settings) ? input.settings.closeAt : undefined;
  if (closeAt !== undefined && closeAt !== null) {
    if (typeof closeAt !== "string" || Number.isNaN(Date.parse(closeAt))) {
      errors.push(
        err(
          "settings.closeAt",
          "invalid_close_at",
          "closeAt must be an ISO date-time (e.g. 2026-12-24T18:00:00.000Z)",
        ),
      );
    }
  }

  // The retention window is a data-protection promise, so it is bounded where it is authored rather than trusted
  // from the wire: a form kept for zero days would purge its own responses, and one kept for a century is a row the
  // operator can never defend in a review (RFC-FORM-003 §5.2 rule 4).
  if (isRecord(input.settings) && input.settings.retentionDays !== undefined) {
    const days = input.settings.retentionDays;
    if (
      typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > MAX_RETENTION_DAYS
    ) {
      errors.push(
        err(
          "settings.retentionDays",
          "invalid_retention",
          `retentionDays must be a whole number of days between 1 and ${MAX_RETENTION_DAYS}`,
        ),
      );
    }
  }

  // The password gate stores a **hash**, never a password: the form document is read by every admin screen, round
  // tripped by the editor and frozen into a published snapshot. A plaintext password reaching this point is a
  // credential in a document, so it is refused where it is authored (RFC-FORM-003 §5.3).
  if (isRecord(input.settings) && input.settings.password !== undefined) {
    if (!isFormPasswordSecret(input.settings.password)) {
      errors.push(
        err(
          "settings.password",
          "invalid_password_secret",
          "settings.password must be the scrypt hash this API writes (algorithm, salt, hash, n, r, p, keylen) — a plaintext password is never stored",
        ),
      );
    }
  }

  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}

function stringKey(raw: Record<string, unknown>, path: string): string {
  return typeof raw.key === "string" && raw.key.length > 0 ? raw.key : path;
}

/** A label is a non-empty string, or a locale map with at least one non-empty entry. */
function isValidLabel(value: unknown): boolean {
  if (typeof value === "string") return value.trim().length > 0;
  if (!isRecord(value)) return false;
  const entries = Object.values(value);
  return (
    entries.length > 0 &&
    entries.every((entry) => typeof entry === "string") &&
    entries.some((entry) => (entry as string).trim().length > 0)
  );
}

function hasOptions(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.every(
      (option) =>
        isRecord(option) && typeof option.value === "string" && typeof option.label === "string",
    )
  );
}

/**
 * Publish gate — a form may not go live without a way to identify the respondent, and may not be used for marketing
 * without a consent block. Both are server-side rules; the admin only reflects them.
 */
export function validatePublishableForm(definition: FormDefinition): FormValidation {
  const errors: FormFieldError[] = [];
  const identifying = definition.fields.some((field) => IDENTIFYING_TYPES.includes(field.type));
  if (!identifying) {
    errors.push(
      err("fields", "identifying_field_required", "a published form needs an email or phone field"),
    );
  }
  if (definition.settings?.marketing === true) {
    const consent = definition.fields.some((field) => field.type === "consent");
    if (!consent) {
      errors.push(
        err(
          "fields",
          "consent_required",
          "a marketing form needs a consent field with a text version",
        ),
      );
    }
  }
  // Double opt-in is a marketing-consent mechanism: without `marketing` there is no eligibility flag for the
  // confirmation to flip, so the toggle would be a promise the system cannot keep (RFC-FORM-003 §3.5).
  if (definition.settings?.doubleOptIn === true && definition.settings.marketing !== true) {
    errors.push(
      err(
        "settings.doubleOptIn",
        "double_opt_in_requires_marketing",
        "double opt-in only applies to a marketing form",
      ),
    );
  }
  return errors.length === 0 ? { valid: true } : { valid: false, errors };
}

/**
 * Validates submitted data against a pinned form definition.
 *
 * This is the *field-value* half of validation. Which fields exist for this submission is decided first by
 * `evaluateForm` (form-logic.ts), which re-derives visibility from the submitted data and enforces
 * required-when-visible; the caller then passes the definition restricted to the visible fields, so this function
 * never has to know about conditions.
 *
 * Rules: unknown keys are rejected, options must be one of the declared values, consent must be granted with the
 * declared text version, and empty strings are treated as "not answered".
 */
export function validateFormSubmission(
  definition: FormDefinition,
  input: unknown,
): { valid: true; data: Record<string, unknown> } | { valid: false; errors: FormFieldError[] } {
  if (!isRecord(input)) {
    return { valid: false, errors: [err("", "invalid_data", "submission data must be an object")] };
  }
  const errors: FormFieldError[] = [];
  const data: Record<string, unknown> = {};
  const byKey = new Map(definition.fields.map((field) => [field.key, field]));

  for (const key of Object.keys(input)) {
    if (!byKey.has(key)) {
      errors.push(err(key, "unknown_field", `field '${key}' is not part of this form`));
    }
  }

  // A payment answer is the server's record of a checkout it created; a payload that carries one is trying to
  // decide what it paid. Refused by name rather than dropped, so the attempt is visible (RFC-FORM-003 §3.3).
  for (const field of definition.fields) {
    if (field.type !== "payment") continue;
    const supplied = input[field.key];
    if (supplied !== undefined && supplied !== null) {
      errors.push(
        err(
          field.key,
          "not_client_writable",
          `${labelOf(field)} is settled by the payment provider, not by the submission`,
        ),
      );
    }
  }

  for (const field of definition.fields) {
    if (field.type === "payment") continue;
    const raw = input[field.key];
    const absent =
      raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "");
    // A consent field is always decisive: a checkbox a visitor can skip does not record a decision.
    const required = field.required === true || field.type === "consent";
    if (absent) {
      if (required) errors.push(err(field.key, "required", `${labelOf(field)} is required`));
      continue;
    }
    const result = validateFieldValue(field, raw);
    if (result.ok) {
      data[field.key] = result.value;
    } else {
      errors.push(err(field.key, result.code, result.message));
    }
  }

  return errors.length === 0 ? { valid: true, data } : { valid: false, errors };
}

type FieldResult = { ok: true; value: unknown } | { ok: false; code: string; message: string };

function validateFieldValue(field: FormField, raw: unknown): FieldResult {
  const c = field.constraints ?? {};
  switch (field.type) {
    case "text":
    case "longText":
    case "phone":
    case "url":
    case "date":
    case "select":
      return validateStringLike(field, raw);
    case "email": {
      const text = typeof raw === "string" ? raw.trim() : "";
      if (!text)
        return { ok: false, code: "invalid_type", message: `${labelOf(field)} must be text` };
      if (!EMAIL_RE.test(text)) {
        return {
          ok: false,
          code: "invalid_email",
          message: `${labelOf(field)} must be a valid email address`,
        };
      }
      if (c.maxLength !== undefined && text.length > c.maxLength) {
        return { ok: false, code: "too_long", message: `${labelOf(field)} is too long` };
      }
      return { ok: true, value: text };
    }
    case "number": {
      const value =
        typeof raw === "number" ? raw : typeof raw === "string" ? Number(raw) : Number.NaN;
      if (!Number.isFinite(value)) {
        return { ok: false, code: "invalid_number", message: `${labelOf(field)} must be a number` };
      }
      if (c.min !== undefined && value < c.min) {
        return {
          ok: false,
          code: "out_of_range",
          message: `${labelOf(field)} must be at least ${c.min}`,
        };
      }
      if (c.max !== undefined && value > c.max) {
        return {
          ok: false,
          code: "out_of_range",
          message: `${labelOf(field)} must be at most ${c.max}`,
        };
      }
      return { ok: true, value };
    }
    case "rating": {
      const value = typeof raw === "number" ? raw : Number(raw);
      const max = c.maxRating ?? 5;
      if (!Number.isInteger(value) || value < 1 || value > max) {
        return {
          ok: false,
          code: "out_of_range",
          message: `${labelOf(field)} must be between 1 and ${max}`,
        };
      }
      return { ok: true, value };
    }
    case "checkbox": {
      if (typeof raw !== "boolean") {
        return {
          ok: false,
          code: "invalid_type",
          message: `${labelOf(field)} must be true or false`,
        };
      }
      return { ok: true, value: raw };
    }
    case "multiselect": {
      if (!Array.isArray(raw)) {
        return { ok: false, code: "invalid_type", message: `${labelOf(field)} must be a list` };
      }
      const options = field.options ?? [];
      const allowed = new Set(options.map((option) => option.value));
      const values: string[] = [];
      for (const item of raw) {
        if (typeof item !== "string" || !allowed.has(item)) {
          return {
            ok: false,
            code: "invalid_option",
            message: `${labelOf(field)} contains a value that is not an option`,
          };
        }
        if (!values.includes(item)) values.push(item);
      }
      return { ok: true, value: values };
    }
    case "consent": {
      return validateConsent(field, raw);
    }
    case "file": {
      return validateFileClaim(field, raw);
    }
    default:
      return {
        ok: false,
        code: "invalid_type",
        message: `${labelOf(field)} has an unsupported type`,
      };
  }
}

/**
 * A `file` answer as the browser sends it: the **ticket keys** it uploaded, never bytes and never an asset id it
 * made up. The submit path exchanges these for the references the upload pipeline finalized (RFC-FORM-003 §3.2).
 */
function validateFileClaim(field: FormField, raw: unknown): FieldResult {
  if (!isRecord(raw) || !Array.isArray(raw.assets)) {
    return {
      ok: false,
      code: "invalid_type",
      message: `${labelOf(field)} must be a list of uploaded files`,
    };
  }
  const max = field.constraints?.maxFiles ?? DEFAULT_MAX_FILES;
  if (raw.assets.length === 0) {
    return { ok: false, code: "required", message: `${labelOf(field)} needs at least one file` };
  }
  if (raw.assets.length > max) {
    return {
      ok: false,
      code: "too_many_files",
      message: `${labelOf(field)} accepts at most ${max} files`,
    };
  }
  const keys: string[] = [];
  for (const item of raw.assets) {
    if (!isRecord(item) || typeof item.assetKey !== "string" || item.assetKey.trim() === "") {
      return {
        ok: false,
        code: "invalid_asset",
        message: `${labelOf(field)} has an upload the server cannot resolve`,
      };
    }
    const key = item.assetKey.trim();
    if (!keys.includes(key)) keys.push(key);
  }
  return { ok: true, value: { assets: keys.map((assetKey) => ({ assetKey })) } };
}

function validateConsent(field: FormField, raw: unknown): FieldResult {
  if (!isRecord(raw) || raw.granted !== true) {
    return {
      ok: false,
      code: "consent_required",
      message: `${labelOf(field)} must be accepted to continue`,
    };
  }
  const expected = field.consent?.version;
  if (typeof raw.version !== "string" || raw.version !== expected) {
    return {
      ok: false,
      code: "consent_version_mismatch",
      message: `${labelOf(field)} was accepted against a different text version`,
    };
  }
  const at =
    typeof raw.at === "string" && !Number.isNaN(Date.parse(raw.at))
      ? raw.at
      : new Date().toISOString();
  return { ok: true, value: { granted: true, version: expected, at } satisfies FormConsentAnswer };
}

function validateStringLike(field: FormField, raw: unknown): FieldResult {
  const c = field.constraints ?? {};
  if (typeof raw !== "string") {
    return { ok: false, code: "invalid_type", message: `${labelOf(field)} must be text` };
  }
  const value = raw.trim();
  if (value.length === 0) {
    return { ok: false, code: "invalid_type", message: `${labelOf(field)} must not be empty` };
  }
  if (c.minLength !== undefined && value.length < c.minLength) {
    return {
      ok: false,
      code: "too_short",
      message: `${labelOf(field)} must be at least ${c.minLength} characters`,
    };
  }
  if (c.maxLength !== undefined && value.length > c.maxLength) {
    return {
      ok: false,
      code: "too_long",
      message: `${labelOf(field)} must be at most ${c.maxLength} characters`,
    };
  }
  if (c.pattern) {
    let re: RegExp;
    try {
      re = new RegExp(`^(?:${c.pattern})$`);
    } catch {
      return {
        ok: false,
        code: "invalid_constraints",
        message: `${labelOf(field)} has an invalid pattern`,
      };
    }
    if (!re.test(value)) {
      return { ok: false, code: "pattern", message: `${labelOf(field)} has an invalid format` };
    }
  }
  if (field.type === "phone" && !PHONE_RE.test(value)) {
    return {
      ok: false,
      code: "invalid_phone",
      message: `${labelOf(field)} must be a valid phone number`,
    };
  }
  if (field.type === "url" && !URL_RE.test(value)) {
    return { ok: false, code: "invalid_url", message: `${labelOf(field)} must be a valid URL` };
  }
  if (field.type === "date" && Number.isNaN(Date.parse(value))) {
    return { ok: false, code: "invalid_date", message: `${labelOf(field)} must be a valid date` };
  }
  if (field.type === "select") {
    const allowed = new Set((field.options ?? []).map((option) => option.value));
    if (!allowed.has(value)) {
      return {
        ok: false,
        code: "invalid_option",
        message: `${labelOf(field)} is not one of the options`,
      };
    }
  }
  return { ok: true, value };
}

/**
 * Client-side `checks` for a field, in the shape json-render's Input/Select/etc. expect.
 *
 * One source of truth: the browser's validation is derived from the same field definition the server enforces.
 * It is still only UX — `validateFormSubmission` is what decides whether a submission is accepted.
 */
export interface FormFieldCheck {
  type: string;
  message: string;
  args?: Record<string, unknown>;
}

export function fieldChecks(field: FormField): FormFieldCheck[] {
  const checks: FormFieldCheck[] = [];
  const c = field.constraints ?? {};
  if (field.required) checks.push({ type: "required", message: `${labelOf(field)} is required` });
  if (field.type === "email")
    checks.push({ type: "email", message: "Enter a valid email address" });
  if (field.type === "url") checks.push({ type: "url", message: "Enter a valid URL" });
  if (field.type === "number") checks.push({ type: "numeric", message: "Enter a number" });
  if (c.minLength !== undefined) {
    checks.push({
      type: "minLength",
      message: `At least ${c.minLength} characters`,
      args: { min: c.minLength },
    });
  }
  if (c.maxLength !== undefined) {
    checks.push({
      type: "maxLength",
      message: `At most ${c.maxLength} characters`,
      args: { max: c.maxLength },
    });
  }
  if (c.min !== undefined) {
    checks.push({ type: "min", message: `At least ${c.min}`, args: { min: c.min } });
  }
  if (c.max !== undefined) {
    checks.push({ type: "max", message: `At most ${c.max}`, args: { max: c.max } });
  }
  if (c.pattern) {
    checks.push({
      type: "pattern",
      message: "Invalid format",
      args: { pattern: `^(?:${c.pattern})$` },
    });
  }
  return checks;
}

/** The identifying answer of a submission, used by the contact join and the operator notification. */
export function identifyingAnswer(
  definition: FormDefinition,
  data: Record<string, unknown>,
): { email?: string; phone?: string } {
  const result: { email?: string; phone?: string } = {};
  for (const field of definition.fields) {
    const value = data[field.key];
    if (typeof value !== "string") continue;
    if (field.type === "email" && !result.email) result.email = value;
    if (field.type === "phone" && !result.phone) result.phone = value;
  }
  return result;
}

/** Consent answers present in a submission, newest text version first. */
export function consentAnswers(
  definition: FormDefinition,
  data: Record<string, unknown>,
): Array<{ key: string; purpose: string; version: string; at: string }> {
  const answers: Array<{ key: string; purpose: string; version: string; at: string }> = [];
  for (const field of definition.fields) {
    if (field.type !== "consent") continue;
    const value = data[field.key];
    if (!isRecord(value) || value.granted !== true) continue;
    answers.push({
      key: field.key,
      purpose: field.consent?.purpose ?? "marketing",
      version: typeof value.version === "string" ? value.version : (field.consent?.version ?? ""),
      at: typeof value.at === "string" ? value.at : "",
    });
  }
  return answers;
}

/**
 * The default presentation spec for a form: one field block per field, in declaration order, wrapped in a
 * `FormBlock`. Used when the operator has not customised the layout, and as the seed for a generated form.
 *
 * Block names are catalog component types; the mapping keeps the authoring contract (fields) and the render contract
 * (presentation) derivable from one another without a second editor.
 */
export function defaultFormPresentation(
  definition: FormDefinition,
  labels: { submitLabel: string; successMessage: string },
): Record<string, unknown> {
  const elements: Record<string, unknown> = {};
  const children: string[] = [];
  definition.fields.forEach((field, index) => {
    const id = `field-${index}-${field.key}`;
    const props: Record<string, unknown> = {
      name: field.key,
      label: labelOf(field),
      required: field.required === true,
      checks: fieldChecks(field),
      value: { $bindState: `/form/${field.key}` },
    };
    if (field.placeholder) props.placeholder = field.placeholder;
    if (field.helper) props.helper = field.helper;
    if (field.options) props.options = field.options.map((option) => option.label);
    if (field.options) props.optionValues = field.options.map((option) => option.value);
    if (field.consent) {
      props.consentVersion = field.consent.version;
      props.consentPurpose = field.consent.purpose;
    }
    elements[id] = { type: blockForFieldType(field.type), props };
    children.push(id);
  });
  elements.submit = {
    type: "ButtonBase",
    props: { label: labels.submitLabel, variant: "primary", action: "submitForm" },
  };
  children.push("submit");
  elements.form = {
    type: "FormBlock",
    props: {
      successMessage: labels.successMessage,
      submitLabel: labels.submitLabel,
      fields: definition.fields.map((field) => field.key),
    },
    children,
  };
  return { root: "form", elements };
}

/** Catalog block (component type) for a field type. */
export function blockForFieldType(type: FormFieldType): string {
  switch (type) {
    case "text":
      return "Input";
    case "longText":
      return "Textarea";
    case "email":
      return "Input";
    case "number":
      return "Input";
    case "select":
      return "Select";
    case "checkbox":
      return "Checkbox";
    case "date":
      return "FieldDate";
    case "phone":
      return "FieldPhone";
    case "url":
      return "FieldUrl";
    case "multiselect":
      return "FieldChoiceGroup";
    case "consent":
      return "FieldConsent";
    case "rating":
      return "FieldRating";
    case "file":
      return "FieldFile";
    case "payment":
      return "FieldPayment";
  }
}
