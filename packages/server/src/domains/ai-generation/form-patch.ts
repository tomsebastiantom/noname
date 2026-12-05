import { createHash } from "node:crypto";
import type { FormAdminFieldDto, FormDefinitionDto } from "@noname/contracts";
import type { FormPatchDto, FormPatchOperationDto } from "@noname/contracts/ai";
import { DomainError } from "../../kernel/errors/domain-error";

/**
 * Field-level regeneration (RFC-FORM-004 §3): the diff the operator applies, and the applier.
 *
 * A regeneration must never return a second document. "Replace the draft" is the thing the RFC
 * rejects, for one reason: an operator who edited a generated draft would lose those edits silently
 * on the next prompt. So the server computes the **smallest set of field-level edits** that turns the
 * operator's current draft into the proposal, and the proposal the server validates is
 * `applyFormPatch(current, patch)` — exactly what the operator will hold after applying it. The
 * invariant that makes this honest is `deriveFormPatch` → `applyFormPatch` reproducing the fields the
 * model proposed (order included, hence `reorder`), and it is pinned by a test rather than assumed.
 *
 * `settings` is intentionally absent from the operation set: a regeneration may add, remove, rename,
 * retype or re-option fields, but it may not change the operator's distribution settings (marketing,
 * captcha, partial capture, close rules) behind their back. Those are the operator's, and the
 * validated candidate keeps whatever the current draft had.
 *
 * The types are the wire types: the draft the operator holds is the one the client parsed, so the
 * patch is expressed in the same vocabulary on both sides.
 *
 * A patch carries `baseHash` and applying it refuses on a mismatch: the diff was computed against the
 * draft the operator submitted, so a draft that changed in between (another tab, a collaborator) must
 * not receive the operations silently. That is the same rule the agent-draft and promote paths apply,
 * and the reason regeneration is safe to offer at all.
 */
export class FormPatchError extends DomainError {
  constructor(
    message: string,
    code: "FORM_PATCH_INVALID" | "FORM_PATCH_STALE" = "FORM_PATCH_INVALID",
    httpStatus: 409 | 422 = 422,
  ) {
    super(message, code, httpStatus);
    this.name = "FormPatchError";
  }
}

/**
 * The digest a patch is bound to: sha256 over the canonical serialization of the draft.
 *
 * Exported because the client must compute the same digest before applying (the browser has WebCrypto,
 * the server has node:crypto; the *serialization* is the shared part, and it is canonical so key order
 * cannot change the answer). A patch whose `baseHash` no longer matches the operator's draft is refused:
 * confidence that the regeneration describes the document the operator is looking at is the whole
 * premise of a patch.
 */
export function formPatchBaseHash(definition: FormDefinitionDto): string {
  return createHash("sha256").update(stableKey(definition)).digest("hex");
}

/** A stable serialization: two locale maps with the same entries in a different order are equal. */
function stableKey(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableKey).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, entry]) => `${JSON.stringify(key)}:${stableKey(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function requireIndex(fields: FormAdminFieldDto[], key: string, op: string): number {
  const index = fields.findIndex((field) => field.key === key);
  if (index < 0) throw new FormPatchError(`'${op}' references unknown field '${key}'`);
  return index;
}

function requireField(fields: FormAdminFieldDto[], key: string, op: string): FormAdminFieldDto {
  const field = fields[requireIndex(fields, key, op)];
  if (!field) throw new FormPatchError(`'${op}' references unknown field '${key}'`);
  return field;
}

/**
 * Applies a patch to a draft, in operation order.
 *
 * Strict on purpose: an operation that cannot apply is a bug in the server's own diff, so it throws
 * `FormPatchError` instead of half-applying a definition nobody validated.
 */
export function applyFormPatch(base: FormDefinitionDto, patch: FormPatchDto): FormDefinitionDto {
  const actual = formPatchBaseHash(base);
  if (patch.baseHash !== actual) {
    throw new FormPatchError(
      `this patch was derived from a different draft (expected ${patch.baseHash.slice(0, 12)}…, this draft is ${actual.slice(0, 12)}…) — regenerate it`,
      "FORM_PATCH_STALE",
      409,
    );
  }
  const definition: FormDefinitionDto = { ...base, fields: [...base.fields] };

  for (const op of patch.operations) {
    switch (op.op) {
      case "add": {
        if (definition.fields.some((field) => field.key === op.field.key)) {
          throw new FormPatchError(`'add' duplicates field '${op.field.key}'`);
        }
        if (op.index > definition.fields.length) {
          throw new FormPatchError(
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
          throw new FormPatchError(`'rename' targets a key that already exists: '${op.to}'`);
        }
        const field = requireField(definition.fields, op.from, "rename");
        definition.fields[index] = { ...field, key: op.to };
        break;
      }
      case "retype":
      case "update": {
        const index = requireIndex(definition.fields, op.key, op.op);
        if (op.field.key !== op.key) {
          throw new FormPatchError(
            `'${op.op}' field key '${op.field.key}' does not match '${op.key}'`,
          );
        }
        definition.fields[index] = op.field;
        break;
      }
      case "options": {
        const index = requireIndex(definition.fields, op.key, "options");
        const field = requireField(definition.fields, op.key, "options");
        definition.fields[index] = { ...field, options: op.options };
        break;
      }
      case "reorder": {
        if (op.keys.length !== definition.fields.length) {
          throw new FormPatchError(
            `'reorder' lists ${op.keys.length} keys for ${definition.fields.length} fields`,
          );
        }
        const byKey = new Map(definition.fields.map((field) => [field.key, field]));
        if (new Set(op.keys).size !== op.keys.length) {
          throw new FormPatchError("'reorder' lists a key twice");
        }
        definition.fields = op.keys.map((key) => {
          const field = byKey.get(key);
          if (!field) throw new FormPatchError(`'reorder' references unknown field '${key}'`);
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
        throw new FormPatchError(
          `unknown patch operation '${String((op as { op?: unknown }).op)}'`,
        );
      }
    }
  }

  return definition;
}

/** A field minus the two properties that get their own operation (`key` by rename, `options` by options). */
function comparable(field: FormAdminFieldDto): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...field };
  delete rest.key;
  delete rest.options;
  return rest;
}

/**
 * The patch that turns `base` into `next`, in application order.
 *
 * Rename detection is by identity (a key present in one and not the other, with the same type and the
 * same label), which is what "the operator asked for one more question" looks like; anything else is a
 * remove plus an add. `settings` never appears — see the module comment.
 */
export function deriveFormPatch(base: FormDefinitionDto, next: FormDefinitionDto): FormPatchDto {
  const operations: FormPatchOperationDto[] = [];
  const nextKeys = new Set(next.fields.map((field) => field.key));
  const baseKeys = new Set(base.fields.map((field) => field.key));

  const renames = new Map<string, string>();
  const claimed = new Set<string>();
  for (const field of base.fields) {
    if (nextKeys.has(field.key)) continue;
    const match = next.fields.find(
      (candidate) =>
        !baseKeys.has(candidate.key) &&
        !claimed.has(candidate.key) &&
        candidate.type === field.type &&
        stableKey(candidate.label) === stableKey(field.label),
    );
    if (!match) continue;
    renames.set(field.key, match.key);
    claimed.add(match.key);
  }

  for (const field of base.fields) {
    if (!nextKeys.has(field.key) && !renames.has(field.key)) {
      operations.push({ op: "remove", key: field.key });
    }
  }
  for (const [from, to] of renames) operations.push({ op: "rename", from, to });

  const byKey = new Map(next.fields.map((field) => [field.key, field]));
  for (const field of base.fields) {
    const key = renames.get(field.key) ?? field.key;
    const proposed = byKey.get(key);
    if (!proposed) continue;
    if (proposed.type !== field.type) {
      operations.push({ op: "retype", key, field: proposed });
      continue;
    }
    const optionsDiffer = stableKey(proposed.options) !== stableKey(field.options);
    const restDiffer = stableKey(comparable(proposed)) !== stableKey(comparable(field));
    if (optionsDiffer && restDiffer) {
      operations.push({ op: "update", key, field: proposed });
    } else if (optionsDiffer) {
      operations.push({ op: "options", key, options: proposed.options ?? [] });
    } else if (restDiffer) {
      operations.push({ op: "update", key, field: proposed });
    }
  }

  const additions = next.fields
    .map((field, index) => ({ field, index }))
    .filter(({ field }) => !baseKeys.has(field.key) && !claimed.has(field.key));
  for (const { field, index } of additions) operations.push({ op: "add", index, field });

  // Positions decide which fields a condition may read, so a changed order is part of the change.
  const baseHash = formPatchBaseHash(base);
  const orderAfterEdits = applyFormPatch(base, { baseHash, operations }).fields.map(
    (field) => field.key,
  );
  const proposedOrder = next.fields.map((field) => field.key);
  if (orderAfterEdits.join("\u0000") !== proposedOrder.join("\u0000")) {
    operations.push({ op: "reorder", keys: proposedOrder });
  }

  const meta: Extract<FormPatchOperationDto, { op: "meta" }> = { op: "meta" };
  let metaChanged = false;
  if (next.title !== base.title) {
    meta.title = next.title;
    metaChanged = true;
  }
  if (stableKey(next.description ?? null) !== stableKey(base.description ?? null)) {
    meta.description = next.description ?? null;
    metaChanged = true;
  }
  if (metaChanged) operations.push(meta);

  const logic: Extract<FormPatchOperationDto, { op: "logic" }> = { op: "logic" };
  let logicChanged = false;
  if (stableKey(next.steps) !== stableKey(base.steps)) {
    logic.steps = next.steps ?? [];
    logicChanged = true;
  }
  if (stableKey(next.endings) !== stableKey(base.endings)) {
    logic.endings = next.endings ?? [];
    logicChanged = true;
  }
  if (stableKey(next.computed) !== stableKey(base.computed)) {
    logic.computed = next.computed ?? [];
    logicChanged = true;
  }
  if (stableKey(next.logicTests) !== stableKey(base.logicTests)) {
    logic.logicTests = next.logicTests ?? [];
    logicChanged = true;
  }
  if (logicChanged) operations.push(logic);

  return { baseHash, operations };
}
