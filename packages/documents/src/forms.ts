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

/** Field types a form input may use. A subset of content fields, plus input-only types. */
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
  | "rating";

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
];

/** Identifying field types — a publishable form must collect at least one. */
const IDENTIFYING_TYPES: readonly FormFieldType[] = ["email", "phone"];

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
  /** True when the form is used to build a marketing audience — a consent field becomes mandatory. */
  marketing?: boolean;
}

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

  for (const field of definition.fields) {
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
    default:
      return {
        ok: false,
        code: "invalid_type",
        message: `${labelOf(field)} has an unsupported type`,
      };
  }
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
  }
}
