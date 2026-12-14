import type { FormAdminFieldDto, FormDefinitionDto } from "@noname/contracts";
import {
  type FormPatchDto,
  type FormPatchOperationDto,
  type FormStarterTemplateDto,
  formStarterTemplateSchema,
  type GeneratedFormDto,
} from "@noname/contracts/ai";

/**
 * The client half of `POST /api/ai/generate-form` (RFC-FORM-004 A3): what a proposal means to the
 * operator, and how it becomes a draft.
 *
 * Three things live here and nowhere else on the client:
 *
 * 1. **The digest the patch is bound to.** A regeneration is applied to the draft the *operator* holds,
 *    so the surface must be able to tell whether that draft is still the one the server derived the
 *    diff from. `formPatchCanonical` is byte-for-byte the server's `stableKey`
 *    (`server/src/domains/ai-generation/form-patch.ts`): key order and locale-map insertion order must
 *    not change the answer, because the digest is compared across the two runtimes (node:crypto there,
 *    WebCrypto here). The parity fixtures in the test are literals computed by the server function, so a
 *    drift in either copy is a failing test rather than an Apply button that always says "stale".
 * 2. **The applier.** Server `applyFormPatch` refuses to run in the browser (node:crypto, a domain
 *    import) and the forms route has no "apply a patch" verb, so the client interprets the contract's
 *    own closed operation union. It is the *same* semantics, deliberately: `logic-model.ts` already
 *    mirrors `validateFormDefinition` for the same reason (the editor must know what the server will
 *    refuse before it sends it). The server's validator on `PUT /api/forms/:id` remains the gate; this
 *    module only has to reproduce the candidate the server validated.
 * 3. **The presentation model.** What the diff says, and which proposals may be applied at all. In
 *    particular `mode: "mock"` is a **sample**, not a generated draft (L14 D17): `isApplicable` is false
 *    for it, and the surface offers templates instead — the degrade path RFC-FORM-004 §6 falsifier 1
 *    asks for.
 *
 * No new grammar: every shape here is the wire contract's, and the templates are seeds of
 * `GeneratedFormDefinitionDto` (declared by `formStarterTemplateSchema`).
 */

/** A proposal that cannot be applied, reported with the code the server would have used. */
export class FormPatchApplicationError extends Error {
  readonly code = "FORM_PATCH_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "FormPatchApplicationError";
  }
}

/**
 * The canonical serialization a patch's `baseHash` is the sha256 of.
 *
 * Identical to the server's `stableKey`: arrays keep order (positions decide which fields a condition may
 * read), object keys are sorted, `undefined` members are dropped so `{a: 1}` and `{a: 1, b: undefined}`
 * hash the same (that is what a JSON round-trip through the wire does to a request body).
 */
export function formPatchCanonical(definition: FormDefinitionDto): string {
  return canonicalValue(definition);
}

function canonicalValue(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalValue).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalValue(entry)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The sha256 of the canonical draft, hex — the value `patch.baseHash` must equal.
 *
 * WebCrypto, not a bundled hash: the deployment already requires it for the OIDC PKCE verifier
 * (`auth/oauth.ts`), so this adds no new capability requirement.
 */
export async function formPatchDigest(definition: FormDefinitionDto): Promise<string> {
  const bytes = new TextEncoder().encode(formPatchCanonical(definition));
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Applies a patch's operations to a draft, in order — the candidate the server validated.
 *
 * Strict on purpose, exactly like the server: an operation that cannot apply is a bug in the server's
 * own diff, and half-applying a definition nobody validated is the one outcome worse than refusing.
 * The `baseHash` check is deliberately **not** here: it is a digest comparison and belongs to
 * `formPatchDigest`/`isStalePatch`, so this function stays synchronous and pure.
 */
export function applyFormPatchOperations(
  base: FormDefinitionDto,
  patch: Pick<FormPatchDto, "operations">,
): FormDefinitionDto {
  const definition: FormDefinitionDto = { ...base, fields: [...base.fields] };

  for (const op of patch.operations) {
    switch (op.op) {
      case "add": {
        if (definition.fields.some((field) => field.key === op.field.key)) {
          throw new FormPatchApplicationError(`'add' duplicates field '${op.field.key}'`);
        }
        if (op.index > definition.fields.length) {
          throw new FormPatchApplicationError(
            `'add' index ${op.index} is past the end of the field list (${definition.fields.length})`,
          );
        }
        definition.fields.splice(op.index, 0, op.field);
        break;
      }
      case "remove": {
        const index = requireIndex(definition.fields, op.key, "remove");
        definition.fields.splice(index, 1);
        break;
      }
      case "rename": {
        const index = requireIndex(definition.fields, op.from, "rename");
        if (definition.fields.some((field) => field.key === op.to)) {
          throw new FormPatchApplicationError(
            `'rename' targets a key that already exists: '${op.to}'`,
          );
        }
        const field = definition.fields[index];
        if (!field) throw new FormPatchApplicationError(`unknown field '${op.from}'`);
        definition.fields[index] = { ...field, key: op.to };
        break;
      }
      case "retype":
      case "update": {
        const index = requireIndex(definition.fields, op.key, op.op);
        if (op.field.key !== op.key) {
          throw new FormPatchApplicationError(
            `'${op.op}' field key '${op.field.key}' does not match '${op.key}'`,
          );
        }
        definition.fields[index] = op.field;
        break;
      }
      case "options": {
        const index = requireIndex(definition.fields, op.key, "options");
        const field = definition.fields[index];
        if (!field) throw new FormPatchApplicationError(`unknown field '${op.key}'`);
        definition.fields[index] = { ...field, options: op.options };
        break;
      }
      case "reorder": {
        if (op.keys.length !== definition.fields.length) {
          throw new FormPatchApplicationError(
            `'reorder' lists ${op.keys.length} keys for ${definition.fields.length} fields`,
          );
        }
        const byKey = new Map(definition.fields.map((field) => [field.key, field]));
        if (new Set(op.keys).size !== op.keys.length) {
          throw new FormPatchApplicationError("'reorder' lists a key twice");
        }
        definition.fields = op.keys.map((key) => {
          const field = byKey.get(key);
          if (!field)
            throw new FormPatchApplicationError(`'reorder' references unknown field '${key}'`);
          return field;
        });
        break;
      }
      case "meta": {
        if (op.title !== undefined) definition.title = op.title;
        if (op.description !== undefined) definition.description = op.description;
        break;
      }
      case "logic": {
        if (op.steps !== undefined) definition.steps = op.steps;
        if (op.endings !== undefined) definition.endings = op.endings;
        if (op.computed !== undefined) definition.computed = op.computed;
        if (op.logicTests !== undefined) definition.logicTests = op.logicTests;
        break;
      }
      default: {
        // Unreachable from the contract (`formPatchSchema` parses first), but a caller can hand this
        // function anything: an unknown operation is a bug, not a no-op.
        throw new FormPatchApplicationError(
          `unknown patch operation '${String((op as { op?: unknown }).op)}'`,
        );
      }
    }
  }

  return definition;
}

function requireIndex(fields: FormAdminFieldDto[], key: string, op: string): number {
  const index = fields.findIndex((field) => field.key === key);
  if (index < 0) throw new FormPatchApplicationError(`'${op}' references unknown field '${key}'`);
  return index;
}

/** True when the draft moved since the patch was derived. The caller refuses the apply; nothing is written. */
export async function isStalePatch(
  patch: Pick<FormPatchDto, "baseHash">,
  draft: FormDefinitionDto,
): Promise<boolean> {
  return (await formPatchDigest(draft)) !== patch.baseHash;
}

/** A field as the proposal describes it; the component owns its wording. */
export interface ProposalFieldDetail {
  label: string;
  type: FormAdminFieldDto["type"];
  required: boolean;
  consent: boolean;
}

export type ProposalChangedPart =
  | "label"
  | "helper"
  | "placeholder"
  | "required"
  | "optional"
  | "constraints"
  | "consent";

export type ProposalMetaChange =
  | { field: "title"; from: string; to: string }
  | { field: "description"; to: string | null };

export type ProposalLogicCounts = {
  steps?: number;
  endings?: number;
  computed?: number;
  logicTests?: number;
};

/**
 * One edit's facts. Every variant is data/codes — the labels and their templates live in the layout seed and are
 * rendered by `FormAiAuthoring`, so no sentence is assembled in this module.
 */
export type ProposalDetail =
  | { kind: "field"; field: ProposalFieldDetail }
  | { kind: "fieldAdded"; field: ProposalFieldDetail; position: number }
  | { kind: "fieldRemoved"; key: string; field: ProposalFieldDetail | null }
  | { kind: "fieldRenamed"; from: string; to: string; field: ProposalFieldDetail | null }
  | {
      kind: "fieldRetyped";
      key: string;
      from: string;
      to: string;
      field: ProposalFieldDetail | null;
    }
  | {
      kind: "fieldOptions";
      key: string;
      from: string[];
      to: string[];
      field: ProposalFieldDetail | null;
    }
  | { kind: "fieldUpdated"; field: ProposalFieldDetail; changed: ProposalChangedPart[] }
  | { kind: "fieldsReordered"; keys: string[] }
  | { kind: "meta"; changes: ProposalMetaChange[] }
  | { kind: "logic"; counts: ProposalLogicCounts };

/** One line of the proposal diff, as data so the component renders the labels. */
export interface ProposalDiffEntry {
  /**
   * The entry's position in the operation list. Applying a patch is ordered, so the position *is* the
   * entry's identity — and it gives the renderer a stable key without indexing the source array.
   */
  id: number;
  op: FormPatchOperationDto["op"];
  /** The field the line is about, or null for the form-level (`meta`) line. */
  key: string | null;
  detail: ProposalDetail;
}

/** What the panel renders for a proposal: a field list (creation) or the explicit edits (regeneration). */
export interface ProposalDiff {
  kind: "definition" | "patch";
  title: string;
  entries: ProposalDiffEntry[];
  /** The field set the operator would hold after applying — shown as a count, not a second preview. */
  fieldCount: number;
}

/**
 * The diff as data, so the component renders and the test asserts against the same thing.
 *
 * A definition proposal only ever adds (there is nothing to compare); a patch is the server's own
 * operations, each named with the field it touches and its before → after, which is the RFC §3 "field
 * level diff" without inventing a second comparison of two whole documents.
 */
export function describeProposal(
  proposal: GeneratedFormDto,
  base: FormDefinitionDto | null,
  locale = "en",
): ProposalDiff {
  if (proposal.proposal.kind === "definition") {
    const definition = proposal.proposal.definition;
    return {
      kind: "definition",
      title: definition.title,
      entries: definition.fields.map((field, index) => ({
        id: index,
        op: "add",
        key: field.key,
        detail: { kind: "field", field: fieldSummary(field, locale) },
      })),
      fieldCount: definition.fields.length,
    };
  }

  const patch = proposal.proposal.patch;
  const applied = base ? tryApply(base, patch) : null;
  const before = new Map((base?.fields ?? []).map((field) => [field.key, field]));
  return {
    kind: "patch",
    title: applied?.title ?? base?.title ?? "",
    entries: patch.operations.map((op, index) =>
      describeOperation(op, index, before, base, locale),
    ),
    fieldCount: applied?.fields.length ?? base?.fields.length ?? 0,
  };
}

function tryApply(base: FormDefinitionDto, patch: FormPatchDto): FormDefinitionDto | null {
  try {
    return applyFormPatchOperations(base, patch);
  } catch {
    // A patch that cannot apply is a refusal the action surfaces with its code; the diff still renders
    // the operations, because "here is what was proposed" is useful even when "apply" is not offered.
    return null;
  }
}

function describeOperation(
  op: FormPatchOperationDto,
  id: number,
  before: Map<string, FormAdminFieldDto>,
  base: FormDefinitionDto | null,
  locale: string,
): ProposalDiffEntry {
  switch (op.op) {
    case "add":
      return {
        id,
        op: "add",
        key: op.field.key,
        detail: {
          kind: "fieldAdded",
          field: fieldSummary(op.field, locale),
          position: op.index + 1,
        },
      };
    case "remove": {
      const field = before.get(op.key);
      return {
        id,
        op: "remove",
        key: op.key,
        detail: {
          kind: "fieldRemoved",
          key: op.key,
          field: field ? fieldSummary(field, locale) : null,
        },
      };
    }
    case "rename": {
      const field = before.get(op.from);
      return {
        id,
        op: "rename",
        key: op.to,
        detail: {
          kind: "fieldRenamed",
          from: op.from,
          to: op.to,
          field: field ? fieldSummary(field, locale) : null,
        },
      };
    }
    case "retype": {
      const field = before.get(op.key);
      return {
        id,
        op: "retype",
        key: op.key,
        detail: {
          kind: "fieldRetyped",
          key: op.key,
          from: field?.type ?? "?",
          to: op.field.type,
          field: field ? fieldSummary(field, locale) : null,
        },
      };
    }
    case "options": {
      const field = before.get(op.key);
      const from = (field?.options ?? []).map((option) => option.value);
      const to = op.options.map((option) => option.value);
      return {
        id,
        op: "options",
        key: op.key,
        detail: {
          kind: "fieldOptions",
          key: op.key,
          from,
          to,
          field: field ? fieldSummary(field, locale) : null,
        },
      };
    }
    case "update": {
      const field = before.get(op.key);
      const changed = field ? changedParts(field, op.field) : [];
      return {
        id,
        op: "update",
        key: op.key,
        detail: {
          kind: "fieldUpdated",
          field: fieldSummary(op.field, locale),
          changed,
        },
      };
    }
    case "reorder":
      return {
        id,
        op: "reorder",
        key: null,
        detail: { kind: "fieldsReordered", keys: op.keys },
      };
    case "meta": {
      const changes: ProposalMetaChange[] = [];
      if (op.title !== undefined) {
        changes.push({ field: "title", from: base?.title ?? "", to: op.title });
      }
      if (op.description !== undefined) {
        changes.push({ field: "description", to: op.description });
      }
      return { id, op: "meta", key: null, detail: { kind: "meta", changes } };
    }
    case "logic": {
      const counts: ProposalLogicCounts = {};
      if (op.steps !== undefined) counts.steps = op.steps.length;
      if (op.endings !== undefined) counts.endings = op.endings.length;
      if (op.computed !== undefined) counts.computed = op.computed.length;
      if (op.logicTests !== undefined) counts.logicTests = op.logicTests.length;
      return { id, op: "logic", key: null, detail: { kind: "logic", counts } };
    }
  }
}

/** The field's data: label, type, and the two properties that change what a submission stores. */
function fieldSummary(field: FormAdminFieldDto, locale: string): ProposalFieldDetail {
  return {
    label: labelText(field.label, locale),
    type: field.type,
    required: field.required === true,
    consent: field.type === "consent",
  };
}

/** Which parts of a field an `update` operation actually changed — the diff must not say "update" and stop. */
function changedParts(before: FormAdminFieldDto, after: FormAdminFieldDto): ProposalChangedPart[] {
  const parts: ProposalChangedPart[] = [];
  if (canonicalValue(before.label) !== canonicalValue(after.label)) parts.push("label");
  if (before.helper !== after.helper) parts.push("helper");
  if (before.placeholder !== after.placeholder) parts.push("placeholder");
  if (before.required !== after.required) parts.push(after.required ? "required" : "optional");
  if (canonicalValue(before.constraints) !== canonicalValue(after.constraints)) {
    parts.push("constraints");
  }
  if (canonicalValue(before.consent) !== canonicalValue(after.consent)) parts.push("consent");
  return parts;
}

/** Resolve a possibly-localized label for display. */
function labelText(label: FormAdminFieldDto["label"], locale: string): string {
  if (typeof label === "string") return label;
  return label[locale] ?? label.en ?? Object.values(label)[0] ?? "";
}

/**
 * A fabricated proposal is a sample, never a generated draft (L14 D17): it may be read, not applied.
 * The panel shows the banners from this decision, so the rule cannot live only in the copy.
 */
export function isApplicableProposal(proposal: Pick<GeneratedFormDto, "mode"> | null): boolean {
  return proposal !== null && proposal.mode === "live";
}

/** `503`/`AI_PROVIDER_UNAVAILABLE` is the one failure with a designed fallback: the templates. */
export function isProviderUnavailable(error: { code: string; status: number } | null): boolean {
  return error !== null && (error.status === 503 || error.code === "AI_PROVIDER_UNAVAILABLE");
}

/**
 * The seeded starter templates (A4). **Nine**, because RFC-FORM-004 §5 asks for 8–12: a prompt box with
 * no examples performs worse than a handful of templates, and the list is the coverage the RFC names
 * (booking, contact, feedback, application, order enquiry, waitlist, event RSVP, newsletter, plus the
 * workshop signup the study's own example uses).
 *
 * Each is parsed by the contract at module load: a seed that drifts (an unknown field type, a select
 * without options) fails the import instead of reaching an operator. Each keeps an identifying field and
 * a consent block, so applying one produces a draft the publish gate can accept after review.
 */
export const FORM_STARTER_TEMPLATES: readonly FormStarterTemplateDto[] = [
  formStarterTemplateSchema.parse({
    id: "workshop-signup",
    label: "Workshop signup",
    description:
      "Name, email, a session picker, an experience level and an email consent block — the class-booking shape.",
    definition: {
      title: "Workshop signup",
      description: "Book a place on an upcoming workshop.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "session",
          type: "select",
          label: "Which session?",
          required: true,
          options: [
            { value: "morning", label: "Morning" },
            { value: "afternoon", label: "Afternoon" },
            { value: "evening", label: "Evening" },
          ],
        },
        {
          key: "experience",
          type: "select",
          label: "Experience level",
          options: [
            { value: "beginner", label: "Beginner" },
            { value: "intermediate", label: "Intermediate" },
            { value: "advanced", label: "Advanced" },
          ],
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about future workshops.",
          consent: { purpose: "marketing", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "event-rsvp",
    label: "Event RSVP",
    description:
      "Name, email, party size, a dietary option and a consent block — the one-off event shape.",
    definition: {
      title: "Event RSVP",
      description: "Tell us you are coming and what you need.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "guests",
          type: "number",
          label: "How many people, including you?",
          required: true,
          constraints: { min: 1, max: 6 },
        },
        {
          key: "dietary",
          type: "select",
          label: "Dietary requirements",
          options: [
            { value: "none", label: "None" },
            { value: "vegetarian", label: "Vegetarian" },
            { value: "vegan", label: "Vegan" },
            { value: "gluten_free", label: "Gluten free" },
          ],
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about this event.",
          consent: { purpose: "event_updates", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "contact-request",
    label: "Contact request",
    description:
      "Name, email, company, a free-text message and a consent block — the lead-capture shape.",
    definition: {
      title: "Contact request",
      description: "Ask us anything; we will reply by email.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        { key: "company", type: "text", label: "Company" },
        {
          key: "message",
          type: "longText",
          label: "How can we help?",
          required: true,
          constraints: { rows: 4 },
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about my request.",
          consent: { purpose: "enquiry", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "class-booking",
    label: "Class booking",
    description:
      "Name, email, a date, a class time and a consent block — a recurring class with a calendar picker.",
    definition: {
      title: "Class booking",
      description: "Reserve a place in an upcoming class.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        { key: "class_date", type: "date", label: "Which date?", required: true },
        {
          key: "class_time",
          type: "select",
          label: "Which time?",
          required: true,
          options: [
            { value: "morning", label: "Morning" },
            { value: "evening", label: "Evening" },
          ],
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about this class.",
          consent: { purpose: "class_updates", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "waitlist",
    label: "Waitlist",
    description:
      "Name, email, the session wanted and a consent block — for a sold-out date or a closed intake.",
    definition: {
      title: "Join the waitlist",
      description: "Tell us which session to hold a place in if one opens.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "session",
          type: "select",
          label: "Which session?",
          required: true,
          options: [
            { value: "spring", label: "Spring" },
            { value: "summer", label: "Summer" },
            { value: "autumn", label: "Autumn" },
          ],
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email if a place opens.",
          consent: { purpose: "waitlist", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "newsletter",
    label: "Newsletter signup",
    description:
      "Email, an optional first name and a consent block — the smallest publishable form.",
    definition: {
      title: "Newsletter signup",
      description: "One email a month; unsubscribe at any time.",
      fields: [
        { key: "email", type: "email", label: "Email", required: true },
        { key: "first_name", type: "text", label: "First name" },
        {
          key: "consent",
          type: "consent",
          label: "I agree to receive the newsletter by email.",
          consent: { purpose: "newsletter", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "feedback",
    label: "Feedback",
    description:
      "A rating, an optional comment, an email for a follow-up and a consent block — post-event feedback.",
    definition: {
      title: "How did we do?",
      description: "Two minutes, and it shapes the next event.",
      fields: [
        {
          key: "rating",
          type: "rating",
          label: "How would you rate it?",
          required: true,
          constraints: { maxRating: 5 },
        },
        {
          key: "comment",
          type: "longText",
          label: "Anything we should change?",
          constraints: { rows: 4 },
        },
        { key: "email", type: "email", label: "Email (if you would like a reply)" },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about my feedback.",
          consent: { purpose: "feedback_followup", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "application",
    label: "Application",
    description:
      "Name, email, the role applied for, experience and a consent block — a job or volunteer application.",
    definition: {
      title: "Application",
      description: "Tell us what you would bring to the role.",
      fields: [
        { key: "full_name", type: "text", label: "Full name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "role",
          type: "select",
          label: "Which role?",
          required: true,
          options: [
            { value: "instructor", label: "Instructor" },
            { value: "studio_assistant", label: "Studio assistant" },
            { value: "front_of_house", label: "Front of house" },
          ],
        },
        {
          key: "experience",
          type: "longText",
          label: "Relevant experience",
          required: true,
          constraints: { rows: 5 },
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about this application.",
          consent: { purpose: "recruitment", version: "v1" },
        },
      ],
    },
  }),
  formStarterTemplateSchema.parse({
    id: "order-enquiry",
    label: "Order enquiry",
    description:
      "Order reference, email, the kind of problem and details — a support request with a consent block.",
    definition: {
      title: "Order enquiry",
      description: "Tell us what went wrong and we will fix it.",
      fields: [
        { key: "order_reference", type: "text", label: "Order reference", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        {
          key: "issue",
          type: "select",
          label: "What is the problem?",
          required: true,
          options: [
            { value: "not_received", label: "Not received" },
            { value: "damaged", label: "Damaged" },
            { value: "wrong_item", label: "Wrong item" },
            { value: "other", label: "Something else" },
          ],
        },
        {
          key: "details",
          type: "longText",
          label: "Details",
          required: true,
          constraints: { rows: 4 },
        },
        {
          key: "consent",
          type: "consent",
          label: "I agree to be contacted by email about this enquiry.",
          consent: { purpose: "order_support", version: "v1" },
        },
      ],
    },
  }),
];
